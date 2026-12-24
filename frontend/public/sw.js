/* The console's one service worker: Web Push, and the browser half of the
 * encrypted channel.
 *
 * Web Push is deliberately network-only: the cockpit contains live owner data
 * and must not become a stale offline cache. The static-host console (SHELL
 * below) keeps the station's hashed script, style and theme files, never its
 * page or an API answer.
 *
 * 🔴 A joined browser (a record in IndexedDB, written by
 * src/channel/browserChannel.ts) never falls back to a direct request: when
 * the channel fails the page gets a 502 error envelope from here. Before
 * joining, requests go direct as they always did, except in the static-host
 * console (SHELL below), which refuses them.
 *
 * Debug: GET /__channel/status (answered here, never the network) or
 * postMessage {type:"status"} lists joined, server key fingerprint, counts of
 * requests sent through the channel and passed through directly, last error.
 *
 * Trap: the wasm is cached under its build hash from /channel/build.js; a
 * rebuilt wasm changes that file, which makes the browser reinstall this
 * worker. Without build.js (a frontend built without Go) push keeps working
 * and the channel reports itself unavailable. */

// True only in the copy the static-host build writes (vite.config.ts): this
// origin is then not a station, holds other sites too, and nothing may ever be
// sent to it that is meant for the station.
const SHELL = self.OC_CONSOLE_SHELL === true;
// "/" on a station; the shell can live under a path.
const BASE = new URL("./", self.location.href).pathname;
// Shared with src/channel/channelDb.ts, like the keys below.
const CHANNEL_DB = SHELL ? "officraft-console-shell" : "officraft-channel";
const SHELL_STATION = "station";
const CHANNEL_STORE = "kv";
const CHANNEL_RECORD = "browser";
// 🔴 Written only here: in a Safari tab a CryptoKey in IndexedDB reads as null
// in any context but the one that stored it (see ChannelRecord in
// browserChannel.ts). Shared with forgetThisBrowser there, which deletes them.
const CHANNEL_KEY = "browser-key";
const CHANNEL_PENDING_KEYS = "browser-keys-pending";
// Every passkey join page prepares a key now and then; only the newest few can
// still be committed.
const PENDING_KEYS_KEPT = 4;
// Shared with src/api/http.ts: a URL carrying this parameter wants the owner
// credential added here, so the page never puts the credential in a URL.
const WORKER_AUTH_PARAM = "oc_auth";
const CHANNEL_CACHE_PREFIX = SHELL ? "officraft-console-shell-channel-" : "oc-channel-";
const CHECK_TIMEOUT_MS = 20_000;
const CREDENTIAL_ASK_MS = 2000;
const CHANNEL_FAILURE_KINDS = new Set(["key_refused", "server_key_mismatch", "unreachable"]);
// The console page's own origin. 🔴 Not the station's address: see stationOrigin().
const ORIGIN = self.location.origin;
// What the shell never fills from the station, whose answers can be files anyone
// sent to it: everything a browser would run or lay out as a page.
const CODE_DESTINATIONS = new Set([
  "script", "style", "worker", "sharedworker", "serviceworker", "audioworklet", "paintworklet",
  "document", "iframe", "frame", "object", "embed", "manifest", "xslt",
]);
// The exception: the scripts and styles of the station's page, where Vite puts
// them (build.assetsDir). 🔴 An allow-list of plain names, not "all but /api/":
// the station decodes a path before it routes it, so /%61pi/ is /api/ there.
const STATION_CODE = /^\/assets\/[\w.-]+\.(?:js|css)$/;
// Shared with src/consoleShell/mode.ts: marks the station's page as running
// here, and carries the path of the shell.
const SHELL_META = "oc-console-shell";
// Shared with frontend/index.html. 🔴 A station's page that does not name it
// would take this origin for its own station, so it is not opened. Raise it
// when what the page and this worker say to each other stops being compatible.
const SHELL_CONTRACT = 1;
const CONTRACT_META = /<meta name="oc-console-shell-contract" content="(\d+)" \/>/;
// The station's own files whose names carry a hash of their content (Vite's
// build.assetsDir), kept for the version of the console now in use.
const ASSET_CACHE_PREFIX = "officraft-console-shell-assets-";
const HASHED_ASSET = /^\/assets\/[^/]+-[\w-]{8}\.\w+$/;
const SW_INSTANCE = Math.random().toString(16).slice(2, 10);

let channelBuild = null;
try {
  // Same CDN trap as the worker's own URL (see SW_URL in browserChannel.ts):
  // the page's ?rev= is a hash that covers these two files as well.
  importScripts(`${BASE}channel/build.js${self.location.search}`, `${BASE}channel/wasm_exec.js${self.location.search}`);
  channelBuild = self.OC_CHANNEL_BUILD || null;
} catch (err) {
  channelBuild = null;
}

const stats = { via_channel: 0, direct: 0, refused: 0, last_error: null, boot_ms: null, go_exits: 0 };

function noteError(msg) {
  stats.last_error = `${new Date().toISOString()} ${msg}`;
}

function messageOf(err) {
  return String((err && err.message) || err);
}

// ---- IndexedDB ------------------------------------------------------------
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(CHANNEL_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(CHANNEL_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function inStore(mode, run) {
  return openDb().then(async (db) => {
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(CHANNEL_STORE, mode);
        const result = run(tx.objectStore(CHANNEL_STORE));
        tx.oncomplete = () => resolve(result());
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  });
}

// As chosenStation() last read it, for the one question that cannot wait: whether
// to leave a request to the browser.
let knownStation = null;

async function chosenStation() {
  knownStation = await inStore("readonly", (store) => {
    const req = store.get(SHELL_STATION);
    return () => req.result || null;
  });
  return knownStation;
}

// The station every request is for. The shell's page wrote it, in the same
// transaction that dropped the join of the station before it.
async function stationOrigin() {
  if (!SHELL) return ORIGIN;
  const chosen = await chosenStation();
  if (!chosen) throw new Error("no station was chosen in this browser");
  return chosen;
}

function sameBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// The committed key, when it is the key of this record. 🔴 A key that is not
// this record's would sign as another browser; the record then has no key,
// which refuses requests.
function keyOfRecord(record, held) {
  return held && sameBytes(held.publicSpki, record.publicSpki) ? held.privateKey : null;
}

// The join record with its private key: from the record where an older join
// stored it there, otherwise the key this worker committed for that record. A
// record whose key is in neither comes back with privateKey null.
function readRecord() {
  return inStore("readonly", (store) => {
    const rec = store.get(CHANNEL_RECORD);
    const key = store.get(CHANNEL_KEY);
    return () => {
      if (!rec.result) return null;
      return { ...rec.result, privateKey: rec.result.privateKey || keyOfRecord(rec.result, key.result) || null };
    };
  });
}

function pendingKey(publicSpki) {
  return inStore("readonly", (store) => {
    const req = store.get(CHANNEL_PENDING_KEYS);
    return () => {
      const hit = (req.result || []).find((k) => sameBytes(k.publicSpki, publicSpki));
      return hit ? hit.privateKey : null;
    };
  });
}

async function keyForJoin(publicSpki) {
  const key = await pendingKey(publicSpki);
  if (!key) throw new Error("this browser holds no key for this join; start the join again");
  return key;
}

// The join page tells this refusal apart by its kind ("ask again after a
// reload"), not by these words.
function joinedWithAnotherKey() {
  return Object.assign(new Error("this browser has already joined with another key"), { kind: "key_of_another_join" });
}

// `kind` tells the page whether the browser itself cannot keep a key
// ("key_not_kept") or the storage failed, which a retry may get past.
function keyStoreFailure(detail, cannotKeepKeys) {
  return Object.assign(new Error(detail), { kind: cannotKeepKeys ? "key_not_kept" : "key_store_failed" });
}

async function addPendingKey(entry) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(CHANNEL_STORE, "readwrite");
      const store = tx.objectStore(CHANNEL_STORE);
      const req = store.get(CHANNEL_PENDING_KEYS);
      let refused = null;
      req.onsuccess = () => {
        const kept = (req.result || []).slice(-(PENDING_KEYS_KEPT - 1));
        try {
          store.put([...kept, entry], CHANNEL_PENDING_KEYS);
        } catch (err) {
          refused = err;
        }
      };
      tx.oncomplete = () => (refused ? reject(refused) : resolve());
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

// A new key for a join, kept here until the join commits it: the page never
// holds it. Refused once this browser has joined, before anything goes to the
// server. In a Safari tab a message carrying a CryptoKey never reaches this
// worker, and a CryptoKey the page stored reads as null here. 🔴 Proven before
// anything goes to the server: a key registered that this browser then cannot
// keep is an orphan on the server that nothing can use.
async function generateKey() {
  const joined = await readRecord();
  if (joined && joined.privateKey) throw joinedWithAnotherKey();
  let pair;
  try {
    pair = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
  } catch (err) {
    throw new Error(`Ed25519 keys are not available in this browser: ${messageOf(err)}`);
  }
  const publicSpki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  try {
    await addPendingKey({ privateKey: pair.privateKey, publicSpki });
  } catch (err) {
    throw keyStoreFailure(`${(err && err.name) || "Error"}: ${messageOf(err)}`, !!err && err.name === "DataCloneError");
  }
  const back = await pendingKey(publicSpki);
  if (!back) throw keyStoreFailure("the stored key could not be read back", true);
  const probe = new TextEncoder().encode("officraft channel key check");
  let matches;
  try {
    matches = await crypto.subtle.verify("Ed25519", pair.publicKey, await crypto.subtle.sign("Ed25519", back, probe), probe);
  } catch (err) {
    throw keyStoreFailure(`the key read back cannot sign: ${messageOf(err)}`, true);
  }
  if (!matches) throw keyStoreFailure("the key read back does not match the generated key", true);
  return publicSpki;
}

// Writes the join record and makes its pending key this browser's key, in one
// transaction. 🔴 Refuses to replace a record that has its key: a join page left
// open in another tab joins now and then, and would otherwise swap out the key
// of a browser that has joined since. Leaving deletes the record and the keys
// together, so a join after it is not refused.
async function commitJoin(record) {
  if (!record || !ArrayBuffer.isView(record.publicSpki) || record.publicSpki.length === 0) {
    throw new Error("the join record has no public key");
  }
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(CHANNEL_STORE, "readwrite");
      const store = tx.objectStore(CHANNEL_STORE);
      const rec = store.get(CHANNEL_RECORD);
      const held = store.get(CHANNEL_KEY);
      const pending = store.get(CHANNEL_PENDING_KEYS);
      let refused = null;
      pending.onsuccess = () => {
        const joined = rec.result;
        if (joined && !sameBytes(joined.publicSpki, record.publicSpki) && (joined.privateKey || keyOfRecord(joined, held.result))) {
          refused = joinedWithAnotherKey();
          return;
        }
        const list = pending.result || [];
        const entry = list.find((k) => sameBytes(k.publicSpki, record.publicSpki));
        const key = entry ? entry.privateKey : keyOfRecord(record, held.result);
        if (!key) {
          refused = new Error("this browser holds no key for this join; start the join again");
          return;
        }
        store.put({ privateKey: key, publicSpki: record.publicSpki }, CHANNEL_KEY);
        if (entry) store.put(list.filter((k) => k !== entry), CHANNEL_PENDING_KEYS);
        store.put(record, CHANNEL_RECORD);
      };
      tx.oncomplete = () => (refused ? reject(refused) : resolve());
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

// ---- telling the pages ----------------------------------------------------
async function tellWindows(msg, exceptId) {
  for (const c of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) {
    if (SHELL && !new URL(c.url).pathname.startsWith(BASE)) continue; // another site's page
    if (c.id !== exceptId) c.postMessage(msg);
  }
}

// One notice per failure kind until the key is reloaded: every failing request
// would otherwise post its own.
const toldBroken = new Set();
function tellBroken(reason, detail) {
  if (toldBroken.has(reason)) return;
  toldBroken.add(reason);
  void tellWindows({ type: "channel-broken", reason, detail });
}

// ---- the Go program -------------------------------------------------------
// A running Go program is {api, exited}: `exited` rejects when it ends, so a
// call into a program that dies mid-call fails instead of hanging.
let goRuntime = null;
let goBooting = null;

function cacheName() {
  return CHANNEL_CACHE_PREFIX + (channelBuild ? channelBuild.hash : "none");
}

async function wasmResponse() {
  const wasmUrl = BASE + channelBuild.wasm.slice(1);
  const cache = await caches.open(cacheName());
  let resp = await cache.match(wasmUrl);
  if (!resp) {
    resp = await fetch(wasmUrl, { cache: "no-cache" });
    if (!resp.ok) throw new Error(`channel client download failed: HTTP ${resp.status}`);
    await cache.put(wasmUrl, resp.clone());
  }
  return resp;
}

async function bootGo() {
  if (!channelBuild || typeof Go !== "function") throw new Error("this console was built without the channel client");
  const t0 = performance.now();
  const ready = new Promise((r) => {
    self.__occhannel_ready = r;
  });
  const resp = await wasmResponse();
  const go = new Go();
  const { instance } = await WebAssembly.instantiate(await resp.arrayBuffer(), go.importObject);
  let markExited;
  const exited = new Promise((_, reject) => {
    markExited = reject;
  });
  exited.catch(() => undefined);
  const rt = { api: null, exited, dead: false };
  go.run(instance).then(() => {
    // Only a runtime panic or out-of-memory ends the Go program. Its API object
    // only throws from then on, so the next request boots a fresh program.
    stats.go_exits++;
    noteError("channel client exited; the next request starts a new one");
    console.error("Encrypted channel: the channel client exited; the next request starts a new one.");
    rt.dead = true;
    markExited(new Error("the encrypted channel client exited"));
    if (goRuntime === rt) goRuntime = null;
    layerPromise = null;
    layerReady = false;
    if (self.__occhannel === rt.api) self.__occhannel = undefined;
  });
  await Promise.race([ready, exited]);
  rt.api = self.__occhannel;
  stats.boot_ms = Math.round(performance.now() - t0);
  return rt;
}

function ensureGo() {
  if (goRuntime) return Promise.resolve(goRuntime);
  if (!goBooting) {
    goBooting = bootGo()
      .then((rt) => {
        if (rt.dead) throw new Error("the encrypted channel client exited while starting");
        goRuntime = rt;
        return rt;
      })
      .finally(() => {
        goBooting = null;
      });
  }
  return goBooting;
}

function goCall(rt, call) {
  return Promise.race([call(rt.api), rt.exited]);
}

// ---- the layer: this browser's key and pin loaded into the Go program ------
let layerPromise = null; // resolves to {rt, record, station}, all null before joining
let layerReady = false;
let layerFingerprint = null;

function loadLayer() {
  if (layerPromise) return layerPromise;
  const p = (async () => {
    // A read failure rejects (requests are then refused), never "not joined":
    // that would send a joined browser's requests direct.
    const record = await readRecord().catch((err) => {
      throw new Error(`reading this browser's channel record failed: ${messageOf(err)}`);
    });
    layerFingerprint = record ? record.serverFingerprint : null;
    if (!record) {
      layerReady = false;
      return { rt: null, record: null, station: null };
    }
    if (!record.privateKey) {
      throw new Error("the channel worker found no join record for this browser, although this page has one");
    }
    const station = await stationOrigin();
    const rt = await ensureGo();
    await goCall(rt, (api) => api.load(station, record.serverSpki, record.privateKey, record.publicSpki));
    layerReady = true;
    return { rt, record, station };
  })();
  layerPromise = p;
  p.catch((err) => {
    const msg = messageOf(err);
    noteError(msg);
    console.error(`Encrypted channel: the channel client did not start: ${msg}`);
    layerReady = false;
    tellBroken("layer_failed", msg);
    // Keep the rejected promise for a while so a broken layer is not rebooted
    // on every request; a reload-key message or a fresh worker retries.
    setTimeout(() => {
      if (layerPromise === p) layerPromise = null;
    }, 5000);
  });
  return p;
}

function failureKind(err) {
  return err && CHANNEL_FAILURE_KINDS.has(err.kind) ? err.kind : "unreachable";
}

// ---- lifecycle ------------------------------------------------------------
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      if (channelBuild) {
        try {
          await wasmResponse();
        } catch (err) {
          noteError(String(err));
        }
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const k of await caches.keys()) {
        if (k.startsWith(CHANNEL_CACHE_PREFIX) && k !== cacheName()) await caches.delete(k);
      }
      await self.clients.claim();
    })(),
  );
});

// ---- request path ---------------------------------------------------------
const NULL_BODY = new Set([101, 103, 204, 205, 304]);
// Shared with CHANNEL_WORKER_CODES in src/channel/channelErrorText.ts.
const ENVELOPE_CODE = {
  key_refused: "channel_key_refused",
  server_key_mismatch: "channel_server_key_mismatch",
  unreachable: "channel_unavailable",
};

// 🔴 X-OC-Channel goes on every answer this worker gives a joined browser's
// API request, errors included (shared with src/channel/channelCredential.ts):
// the page treats an answer without it as sent past the worker and reloads.
function errorEnvelope(status, code, message) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "Content-Type": "application/json", "X-OC-Channel": "refused", "Cache-Control": "no-store" },
  });
}

function wantsChannel(url) {
  // The station's page asks for its files at the paths the station has them.
  if (SHELL && !url.pathname.startsWith(BASE)) return true;
  if (url.pathname === "/api/channel") return false;
  return url.pathname.startsWith("/api/") || url.searchParams.has("token") || url.searchParams.has(WORKER_AUTH_PARAM);
}

// The owner credential the pages hold. Kept in memory only; a restarted
// worker asks a page again.
let pageCredential = null;

function askForCredential(client) {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const timer = setTimeout(() => resolve(null), CREDENTIAL_ASK_MS);
    ch.port1.onmessage = (e) => {
      clearTimeout(timer);
      resolve((e.data && e.data.credential) || null);
    };
    client.postMessage({ type: "credential-request" }, [ch.port2]);
  });
}

async function credentialFor(clientId) {
  if (pageCredential) return pageCredential;
  const own = clientId ? await self.clients.get(clientId) : null;
  const client = own || (await self.clients.matchAll({ type: "window" }))[0];
  if (!client) return null;
  const cred = await askForCredential(client);
  if (cred) pageCredential = cred;
  return cred;
}

// 🔴 Whether a marked URL gets the owner credential: only a read the console
// itself started. Any other site can send this origin a navigation (a form
// posting to /api/...?oc_auth=worker), and the worker would make it the
// owner's. For a navigation the referrer the browser computed is the one
// origin signal a worker sees (Sec-Fetch-Site is added after the worker); a
// site can blank it or cut it to its own origin, never make it this one. A
// request that is not a navigation reaches this worker only from a page it
// controls.
function consoleRead(request) {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  if (request.mode !== "navigate") return true;
  try {
    return new URL(request.referrer).origin === ORIGIN;
  } catch {
    return false;
  }
}

async function viaChannel(request, layer, clientId) {
  const url = new URL(request.url);
  const body =
    request.method === "GET" || request.method === "HEAD" ? null : new Uint8Array(await request.arrayBuffer());
  const hdrs = [];
  request.headers.forEach((v, k) => {
    // The Go client must not ask for compression: it hands the bytes over as they arrive.
    if (k !== "accept-encoding") hdrs.push([k, v]);
  });
  if (url.searchParams.has(WORKER_AUTH_PARAM)) {
    url.searchParams.delete(WORKER_AUTH_PARAM);
    const cred = request.headers.has("authorization") || !consoleRead(request) ? null : await credentialFor(clientId);
    if (cred) hdrs.push(["authorization", `Bearer ${cred}`]);
  }
  let r;
  try {
    r = await goCall(layer.rt, (api) => api.fetch(request.method, url.pathname + url.search, hdrs, body));
  } catch (err) {
    stats.refused++;
    const msg = messageOf(err);
    const kind = failureKind(err);
    noteError(`${request.method} ${url.pathname}: ${msg}`);
    if (kind !== "unreachable") tellBroken(kind, msg);
    return errorEnvelope(502, ENVELOPE_CODE[kind], `encrypted channel failed; nothing was sent unencrypted: ${msg}`);
  }
  stats.via_channel++;
  const headers = new Headers();
  for (const [k, v] of r.headers) {
    try {
      headers.append(k, v);
    } catch {
      // A header the Response constructor refuses (e.g. Set-Cookie) is dropped.
    }
  }
  headers.set("X-OC-Channel", "1");
  if (NULL_BODY.has(r.status) || request.method === "HEAD") {
    r.body.cancel();
    return new Response(null, { status: r.status, statusText: r.statusText, headers });
  }
  const stream = new ReadableStream({
    async pull(ctl) {
      try {
        // An empty chunk is neither data nor the end: read again, or the
        // stream stalls with nothing queued.
        for (;;) {
          const chunk = await goCall(layer.rt, () => r.body.read());
          if (chunk === null) {
            ctl.close();
            return;
          }
          if (chunk.byteLength) {
            ctl.enqueue(chunk);
            return;
          }
        }
      } catch (err) {
        noteError(`stream ${url.pathname}: ${messageOf(err)}`);
        ctl.error(new Error("encrypted channel stream failed"));
      }
    },
    cancel() {
      r.body.cancel();
    },
  });
  return new Response(stream, { status: r.status, statusText: r.statusText, headers });
}

async function direct(request) {
  stats.direct++;
  const resp = await fetch(request);
  // The station marks an enforce-mode refusal with this header on any status:
  // 403, but 409 on /api/events.
  if (resp.headers.get("X-OC-Channel-Required") === "1") void tellWindows({ type: "channel-required" });
  return resp;
}

function isStationCode({ destination, url }) {
  return (destination === "script" || destination === "style") && STATION_CODE.test(new URL(url).pathname);
}

async function handleApi(event) {
  const { request, clientId } = event;
  if (SHELL && CODE_DESTINATIONS.has(request.destination) && !isStationCode(request)) {
    stats.refused++;
    return errorEnvelope(502, "channel_unavailable", "this console runs only the station's own console files; nothing was sent");
  }
  let layer;
  try {
    layer = await loadLayer();
  } catch (err) {
    stats.refused++;
    return errorEnvelope(
      502,
      "channel_unavailable",
      `the encrypted channel client did not start; nothing was sent: ${messageOf(err)}`,
    );
  }
  if (!layer.rt) {
    if (!SHELL) return direct(request);
    stats.refused++;
    return errorEnvelope(502, "channel_unavailable", "this browser has not joined a station's encrypted channel; nothing was sent");
  }
  if (SHELL && isHashedAsset(request)) return stationAsset(event, layer);
  return viaChannel(request, layer, clientId);
}

// Like portOf and atStation in src/consoleShell/links.ts.
const portOf = (url) => (url.port === "80" || url.port === "443" ? "" : url.port);
function isAtStation(url, station) {
  const own = new URL(station);
  return /^https?:$/.test(url.protocol) && url.hostname.replace(/\.$/, "") === own.hostname && portOf(url) === portOf(own);
}

// 🔴 The page asks the station for its status before joining (fetchStationStatus
// in src/consoleShell/station.ts); anything else at its address would go past the
// channel. Refused here and not by the page's policy: pictures from any other
// site are allowed, as on the station's own console, and a policy cannot name
// all sites but one.
async function fromElsewhere(request) {
  const url = new URL(request.url);
  try {
    const station = await chosenStation();
    const statusRead = request.method === "GET" && request.destination === "" && url.pathname === "/api/auth/status" && !url.search;
    if (station && isAtStation(url, station) && !statusRead) throw new Error("the station is only reached through the encrypted channel");
  } catch (err) {
    stats.refused++;
    noteError(`${request.method} ${url.origin}${url.pathname}: ${messageOf(err)}`);
    return Response.error();
  }
  return fetch(request);
}

function withTimeout(p, ms, what) {
  let timer;
  return Promise.race([
    p,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms / 1000} s`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

// ---- the station's console, run on the static host's origin ----------------
// Why the last navigation got the static host's page although this browser has
// joined; that page shows it when the channel itself is fine.
let stationPageError = null;
// "station-outdated" or "page-outdated" when the versions do not fit; the kinds
// are shared with ChannelBlockReason in src/channel/browserChannel.ts.
let stationPageMismatch = null;

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

async function sha256Base64(text) {
  return btoa(String.fromCharCode(...(await sha256(text))));
}

async function sha256Hex(text) {
  return Array.from(await sha256(text), (b) => b.toString(16).padStart(2, "0")).join("");
}

// 🔴 By address and pinned key together: neither another station nor a new one
// at the same address may run what this one sent.
async function assetCachePrefix({ station, record }) {
  return `${ASSET_CACHE_PREFIX}${await sha256Hex(`${station} ${record.serverFingerprint}`)}-`;
}

async function dropAssetCaches(except) {
  for (const name of await caches.keys()) {
    if (name.startsWith(ASSET_CACHE_PREFIX) && name !== except) await caches.delete(name);
  }
}

// One cache for each station page: the page names its scripts by their hash, so
// a new version of the console is a new page and starts empty.
async function startAssetCache(layer, html) {
  const name = (await assetCachePrefix(layer)) + (await sha256Hex(html));
  await dropAssetCaches(name);
  await caches.open(name);
}

// Looked up by name: this worker may have restarted since the page was opened.
async function currentAssetCache(layer) {
  const prefix = await assetCachePrefix(layer);
  const name = (await caches.keys()).find((k) => k.startsWith(prefix));
  return name ? caches.open(name) : null;
}

function isHashedAsset(request) {
  const url = new URL(request.url);
  return request.method === "GET" && !url.search && !request.headers.has("range") && HASHED_ASSET.test(url.pathname);
}

async function stationAsset(event, layer) {
  const path = new URL(event.request.url).pathname;
  // Storage that fails costs a download, never the console.
  const cache = await currentAssetCache(layer).catch(() => null);
  const kept = cache && (await cache.match(path, { ignoreVary: true }).catch(() => undefined));
  if (kept) return kept;
  const resp = await viaChannel(event.request, layer, event.clientId);
  if (cache && resp.status === 200) {
    // A body that breaks off rejects the put, which then keeps nothing.
    event.waitUntil(cache.put(path, resp.clone()).catch((err) => noteError(`keeping ${path}: ${messageOf(err)}`)));
  }
  return resp;
}

// Null when the page fits this worker.
function versionMismatch(html) {
  const contract = Number(CONTRACT_META.exec(html)?.[1] ?? 0);
  if (contract === SHELL_CONTRACT) return null;
  return {
    kind: contract > SHELL_CONTRACT ? "page-outdated" : "station-outdated",
    detail: `the station's console has contract ${contract || "none"}, this page has ${SHELL_CONTRACT}`,
  };
}

// 🔴 Everything this page runs must come through this worker: `worker-src` keeps
// it from replacing the worker, `connect-src` from calling the station directly.
async function stationPagePolicy(html) {
  const inline = await Promise.all(
    [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(async ([, code]) => `'sha256-${await sha256Base64(code)}'`),
  );
  return [
    `script-src 'self' ${inline.join(" ")}`,
    "connect-src 'self' data: blob:",
    "worker-src 'none'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

// Null when this browser has not joined.
async function readStationPage() {
  const layer = await loadLayer();
  if (!layer.rt) return null;
  const resp = await viaChannel(new Request(`${ORIGIN}/`), layer, null);
  if (!resp.ok) throw new Error(`the station's console page answered HTTP ${resp.status}`);
  const html = await resp.text();
  if (!html.includes("<head>")) throw new Error("the station did not answer with its console page");
  const mismatch = versionMismatch(html);
  if (mismatch) {
    stationPageMismatch = mismatch.kind;
    throw new Error(mismatch.detail);
  }
  await startAssetCache(layer, html).catch((err) => noteError(`console files are not kept: ${messageOf(err)}`));
  const page = html
    .replace("<head>", () => `<head><meta name="${SHELL_META}" content="${BASE}" />`)
    // The browser fetches these past the worker, so they are the static host's own.
    .replace(/(<link rel="(?:icon|manifest|apple-touch-icon)"[^>]* href=")\//g, (_, tag) => tag + BASE);
  return new Response(page, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": await stationPagePolicy(page),
    },
  });
}

async function stationPage(request) {
  stationPageError = null;
  stationPageMismatch = null;
  try {
    const page = await withTimeout(readStationPage(), CHECK_TIMEOUT_MS, "the station");
    if (page) return page;
  } catch (err) {
    stationPageError = messageOf(err);
    noteError(`console page: ${stationPageError}`);
  }
  // 🔴 Without the query: a link meant for the station can carry a credential.
  return fetch(ORIGIN + BASE, { cache: request.cache });
}

// Opens the channel for real: a loaded layer only means the key and pin parsed.
async function channelCheck() {
  try {
    const layer = await loadLayer();
    if (!layer.rt) return { channel: null, channel_error: null };
    await withTimeout(goCall(layer.rt, (api) => api.check()), CHECK_TIMEOUT_MS, "the station");
    return { channel: "ok", channel_error: null };
  } catch (err) {
    const msg = messageOf(err);
    noteError(`channel check: ${msg}`);
    return { channel: failureKind(err), channel_error: msg };
  }
}

async function statusBody(withCheck) {
  let joined = false;
  let recordError = null;
  try {
    const record = await readRecord();
    // Without its key the record is of no use here.
    joined = !!(record && record.privateKey);
  } catch (err) {
    recordError = `reading this browser's channel record failed: ${messageOf(err)}`;
    noteError(recordError);
  }
  if (joined) await loadLayer().catch(() => undefined);
  const check = withCheck && joined && layerReady ? await channelCheck() : { channel: null, channel_error: null };
  return {
    sw_instance: SW_INSTANCE,
    channel_build: channelBuild ? channelBuild.hash : null,
    joined,
    record_error: recordError,
    layer_ready: layerReady,
    ...check,
    server_fingerprint: layerFingerprint,
    via_channel: stats.via_channel,
    direct: stats.direct,
    refused: stats.refused,
    boot_ms: stats.boot_ms,
    go_exits: stats.go_exits,
    last_error: stats.last_error,
    ...(SHELL ? { station_page_error: stationPageError, station_page_mismatch: stationPageMismatch } : {}),
    layer: layerReady && goRuntime ? goRuntime.api.stats() : null,
  };
}

function jsonResponse(body, extra) {
  return new Response(JSON.stringify(body, null, 2), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  });
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== ORIGIN) {
    // Sent from here a picture's request says Sec-Fetch-Dest: empty, which a host
    // that guards its pictures may refuse. So the browser sends what is known not
    // to be the station's; a worker that just started has to look first.
    if (SHELL && (!knownStation || isAtStation(url, knownStation))) event.respondWith(fromElsewhere(event.request));
    return;
  }
  if (url.pathname === "/__channel/status" || url.pathname === "/__channel/probe") {
    const withCheck = url.pathname === "/__channel/probe";
    event.respondWith(statusBody(withCheck).then((b) => jsonResponse(b, { "X-OC-Channel-Probe": "1" })));
    return;
  }
  if (SHELL && event.request.mode === "navigate") {
    // The query stays in the address bar; the station is not sent it.
    if (event.request.method === "GET" && (url.pathname === BASE || url.pathname === `${BASE}index.html`)) event.respondWith(stationPage(event.request));
    return;
  }
  if (!wantsChannel(url)) return; // console page code and assets: fetched normally
  event.respondWith(handleApi(event));
});

// ---- local control (postMessage never touches the network) ----------------
self.addEventListener("message", (event) => {
  const port = event.ports && event.ports[0];
  const reply = (v) => port && port.postMessage(v);
  const d = event.data || {};
  const run = async () => {
    switch (d.type) {
      case "ping":
        if ("credential" in d) pageCredential = d.credential || null;
        return { ok: true, sw_instance: SW_INSTANCE };
      case "claim":
        await self.clients.claim();
        return { ok: true };
      case "status":
        return { ok: true, ...(await statusBody(false)) };
      case "reload-key": {
        layerPromise = null;
        layerReady = false;
        toldBroken.clear();
        if (goRuntime) await goCall(goRuntime, (api) => api.closeIdle()).catch(() => undefined);
        const layer = await loadLayer().catch(() => null);
        // Event streams the other pages opened before the join are still direct.
        if (layer && layer.rt) await tellWindows({ type: "channel-joined" }, event.source && event.source.id);
        return { ok: true, ...(await statusBody(false)) };
      }
      case "station-changed":
        knownStation = null;
        layerPromise = null;
        layerReady = false;
        layerFingerprint = null;
        pageCredential = null;
        toldBroken.clear();
        if (goRuntime) await goCall(goRuntime, (api) => api.closeIdle()).catch(() => undefined);
        await dropAssetCaches(null).catch(() => undefined);
        await tellWindows({ type: "station-changed" }, event.source && event.source.id);
        return { ok: true };
      case "generate-key":
        return { ok: true, publicSpki: await generateKey() };
      case "commit-join":
        await commitJoin(d.record);
        // The page may be gone before it sends reload-key; a "not joined" kept
        // from before would then block the console on every later load.
        layerPromise = null;
        layerReady = false;
        return { ok: true };
      case "password-join": {
        // Password join (OPAQUE) runs in the Go client: only OPAQUE messages and
        // blobs sealed under the OPAQUE session key go out; the password stays here.
        // The address before the key: a change of station drops the key, so a
        // key still here was made for this address.
        const station = await stationOrigin();
        await keyForJoin(d.publicSpki);
        const rt = await ensureGo();
        const r = await goCall(rt, (api) => api.join(station, d.password, d.code || "", d.label || "", d.publicSpki)).catch((err) => {
          // Neither end refused, so nothing answered as a station would.
          if (SHELL && !err.kind && !err.status) err.kind = "unreachable";
          throw err;
        });
        return { ok: true, ...r };
      }
      case "passkey-join-start": {
        const privateKey = await keyForJoin(d.publicSpki);
        const station = await stationOrigin();
        const rt = await ensureGo();
        const r = await goCall(rt, (api) => api.passkeyJoinStart(station, privateKey, d.publicSpki));
        return { ok: true, ...r };
      }
      case "passkey-join-finish": {
        const privateKey = await keyForJoin(d.publicSpki);
        const station = await stationOrigin();
        const rt = await ensureGo();
        const r = await goCall(rt, (api) =>
          api.passkeyJoinFinish(station, privateKey, d.publicSpki, d.serverSpki, d.joinId, d.credential, d.label || ""),
        );
        return { ok: true, ...r };
      }
      default:
        return { ok: false, error: "unknown message" };
    }
  };
  event.waitUntil(
    run().then(reply, (err) => reply({ ok: false, error: messageOf(err), status: err && err.status, kind: err && err.kind })),
  );
});

// ---- Web Push -------------------------------------------------------------
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = data.title || "OffiCraft";
  const options = {
    body: data.body || "你有新的通知。",
    icon: `${BASE}icon-192.png`,
    badge: `${BASE}icon-192.png`,
    tag: data.reply_card_id || data.chat_id || "officraft",
    data,
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const hash = data.reply_card_id
    ? `#replies/card/${encodeURIComponent(data.reply_card_id)}`
    : data.chat_id && data.chat_peer_id
      ? `#office/chat/${encodeURIComponent(data.chat_peer_id)}/msg/${encodeURIComponent(data.chat_id)}`
      : "#office";
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      const existing = windows[0];
      if (existing) {
        existing.focus();
        return existing.navigate(`${BASE}${hash}`);
      }
      return clients.openWindow(`${BASE}${hash}`);
    }),
  );
});

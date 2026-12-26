/* The console's one service worker: Web Push, and the browser half of the
 * encrypted channel.
 *
 * Web Push is deliberately network-only: the cockpit contains live owner data
 * and must not become a stale offline cache.
 *
 * This file runs in two places: as the worker of a station's own address, and,
 * in a console opened from a static host, inside that host's worker
 * (frontend/frame/sw.js), which has checked its signature and passes ocFrame.
 *
 * 🔴 A joined browser (a record in IndexedDB, written by
 * src/channel/browserChannel.ts) never falls back to a direct request: when
 * the channel fails the page gets a 502 error envelope from here, and a media
 * player asking for part of an attachment a network error. Before
 * joining, requests go direct as they always did, except in the frame, which
 * refuses them.
 *
 * Debug: GET /__channel/status (answered here, never the network) or
 * postMessage {type:"status"} lists joined, server key fingerprint, counts of
 * requests sent through the channel and passed through directly, last error.
 *
 * Trap: the wasm is cached under its build hash from /channel/build.js; a
 * rebuilt wasm changes that file, which makes the browser reinstall this
 * worker. Without build.js (a frontend built without Go) push keeps working
 * and the channel reports itself unavailable. */

// Set only in the frame, whose origin is not a station and holds other sites
// too: nothing meant for the station may ever be sent to that origin.
const FRAME = typeof ocFrame === "undefined" ? null : ocFrame;
const BASE = FRAME ? FRAME.base : "/";
// Shared with src/channel/channelDb.ts, like the keys below. One per station:
// the frame can have two of them open in two tabs.
const CHANNEL_DB = FRAME ? `officraft-console ${FRAME.station}` : "officraft-channel";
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
const CHANNEL_CACHE_PREFIX = "oc-channel-";
const CHECK_TIMEOUT_MS = 20_000;
const CREDENTIAL_ASK_MS = 2000;
const CHANNEL_FAILURE_KINDS = new Set(["key_refused", "server_key_mismatch", "unreachable"]);
// The console page's own origin. 🔴 Not the station's address in the frame: see STATION.
const ORIGIN = self.location.origin;
// The station every request is for.
const STATION = FRAME ? FRAME.station : ORIGIN;
// What the frame never fills from the station's API, whose answers can be files anyone
// sent to it: everything a browser would run or lay out as a page.
const CODE_DESTINATIONS = new Set([
  "script", "style", "worker", "sharedworker", "serviceworker", "audioworklet", "paintworklet",
  "document", "iframe", "frame", "object", "embed", "manifest", "xslt",
]);
// Shared with src/consoleShell/mode.ts: mark the page as running in the frame,
// and carry the frame's path and the station's origin.
const FRAME_META = "oc-console-shell";
const STATION_META = "oc-console-station";
const TYPES = { css: "text/css", html: "text/html", js: "text/javascript", json: "application/json", png: "image/png", svg: "image/svg+xml", wasm: "application/wasm" };
const STATUS_TIMEOUT_MS = 15_000;
// What an attachment's id names never changes, so the rest of one can be asked for later.
const ATTACHMENT_PATH = /^\/api\/chat\/attachment\/[^/]+$/;
// Before each try to carry on with a broken attachment, until one brings a new
// byte. Below 30 s each: a browser may stop a worker that is idle that long.
const RESUME_PAUSES_MS = [500, 1000, 2000, 4000, 8000, 16_000];
// No new try is planned after this long without a new byte. The last one may still
// add its pause and the 15 s a silent station takes (DialTimeout in channelpool.go).
const RESUME_LIMIT_MS = 45_000;
const SW_INSTANCE = Math.random().toString(16).slice(2, 10);

// Events come from the browser, or from the frame's worker, which hands them over.
const listen = FRAME
  ? FRAME.on
  : (type, fn) => self.addEventListener(type, (event) => fn(event, (answer) => event.respondWith(answer)));
const windows = () => (FRAME ? FRAME.clients() : self.clients.matchAll({ type: "window", includeUncontrolled: true }));

let channelBuild = null;
let GoProgram = null;
if (!FRAME) {
  try {
    // Same CDN trap as the worker's own URL (see SW_URL in browserChannel.ts):
    // the page's ?rev= is a hash that covers these two files as well.
    importScripts(`/channel/build.js${self.location.search}`, `/channel/wasm_exec.js${self.location.search}`);
    channelBuild = self.OC_CHANNEL_BUILD || null;
    GoProgram = typeof Go === "function" ? Go : null;
  } catch (err) {
    channelBuild = null;
  }
}

// A worker cannot import scripts once it is installed, so in the frame they are
// evaluated from the checked bytes.
async function loadChannelScripts() {
  if (!FRAME || GoProgram) return;
  const scripts = await Promise.all(["/channel/build.js", "/channel/wasm_exec.js"].map((path) => FRAME.file(path)));
  if (scripts.includes(null)) return;
  // Without a pause up to the last line: another station's console running in
  // this worker sets the same two globals.
  for (const bytes of scripts) (0, eval)(new TextDecoder().decode(bytes));
  channelBuild = self.OC_CHANNEL_BUILD;
  GoProgram = self.Go;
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
  for (const c of await windows()) if (c.id !== exceptId) c.postMessage(msg);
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

async function wasmBytes() {
  if (FRAME) return FRAME.file("/channel/occhannel.wasm");
  return (await wasmResponse()).arrayBuffer();
}

async function wasmResponse() {
  const wasmUrl = channelBuild.wasm;
  const cache = await caches.open(cacheName());
  let resp = await cache.match(wasmUrl);
  if (!resp) {
    resp = await fetch(wasmUrl, { cache: "no-cache" });
    if (!resp.ok) throw new Error(`channel client download failed: HTTP ${resp.status}`);
    await cache.put(wasmUrl, resp.clone());
  }
  return resp;
}

// 🔴 The Go client's WebSocket library answers an error event by closing the
// socket, and that waits, without giving the thread back, for any close already
// under way: this whole worker then stops until the browser kills it. Safari
// sends an error after close() when the station does not answer. Hiding the event
// loses nothing: a close event follows every error.
function hideSocketErrors() {
  const Socket = self.WebSocket;
  self.WebSocket = class extends Socket {
    constructor(...args) {
      super(...args);
      this.addEventListener("error", (event) => event.stopImmediatePropagation());
    }
  };
}
hideSocketErrors();

async function bootGo() {
  await loadChannelScripts();
  if (!channelBuild || !GoProgram) throw new Error("this console was built without the channel client");
  const t0 = performance.now();
  const go = new GoProgram();
  const { instance } = await WebAssembly.instantiate(await wasmBytes(), go.importObject);
  let markExited;
  const exited = new Promise((_, reject) => {
    markExited = reject;
  });
  exited.catch(() => undefined);
  const rt = { api: null, exited, dead: false };
  // Set right before the program starts, and read as it calls: in the frame
  // another station's console can be starting its own.
  const ready = new Promise((r) => {
    self.__occhannel_ready = () => r(self.__occhannel);
  });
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
  rt.api = await Promise.race([ready, exited]);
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
let layerPromise = null; // resolves to {rt, record}, both null before joining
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
      return { rt: null, record: null };
    }
    if (!record.privateKey) {
      throw new Error("the channel worker found no join record for this browser, although this page has one");
    }
    const rt = await ensureGo();
    await goCall(rt, (api) => api.load(STATION, record.serverSpki, record.privateKey, record.publicSpki));
    layerReady = true;
    return { rt, record };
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
if (!FRAME) self.addEventListener("install", (event) => {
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

if (!FRAME) self.addEventListener("activate", (event) => {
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
// API request, error envelopes included (shared with src/channel/channelCredential.ts):
// the page treats an answer without it as sent past the worker and reloads.
function errorEnvelope(status, code, message) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "Content-Type": "application/json", "X-OC-Channel": "refused", "Cache-Control": "no-store" },
  });
}

function wantsChannel(url) {
  // The page asks for its files at the paths the station has them.
  if (FRAME) return !url.pathname.startsWith(BASE);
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
  const client = own || (await (FRAME ? windows() : self.clients.matchAll({ type: "window" })))[0];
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

function headersOf(answer) {
  const headers = new Headers();
  for (const [k, v] of answer.headers) {
    try {
      headers.append(k, v);
    } catch {
      // A header the Response constructor refuses (e.g. Set-Cookie) is dropped.
    }
  }
  return headers;
}

// The bytes a 206 carries, null unless it is one plain range of a known total.
function rangeOf(status, headers) {
  const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers.get("Content-Range") || "");
  if (status !== 206 || !m || headers.has("Content-Encoding")) return null;
  return { next: Number(m[1]), end: Number(m[2]), total: Number(m[3]) };
}

// The bytes still to hand over of an answer whose rest can be asked for again,
// null for every other answer.
function resumableRange(method, pathname, status, headers) {
  if (method !== "GET" || !ATTACHMENT_PATH.test(pathname)) return null;
  if (status !== 200) return rangeOf(status, headers);
  const length = headers.get("Content-Length");
  if (!/^\d+$/.test(length || "") || headers.get("Accept-Ranges") !== "bytes" || headers.has("Content-Encoding")) return null;
  return { next: 0, end: Number(length) - 1, total: Number(length) };
}

// Calling into a Go program that has exited throws.
function release(body) {
  try {
    body.cancel();
  } catch {
    // The program is gone and the body with it.
  }
}

// The page's stream over `body`. With `left` (see resumableRange) a connection
// that breaks does not end it: the same request goes out again for the rest.
function streamOf(rt, body, left, target, hdrs) {
  const path = target.split("?")[0];
  let cancelled = false;
  let tries = 0;
  let brokeAt = 0;

  // Whether the stream goes on after `err`, with the rest of the bytes in `body`.
  async function resume(err) {
    if (!left || cancelled) return false;
    release(body);
    if (tries === 0) brokeAt = Date.now();
    for (;;) {
      const kind = failureKind(err);
      if (kind !== "unreachable") {
        tellBroken(kind, messageOf(err));
        return false;
      }
      if (tries === RESUME_PAUSES_MS.length || Date.now() - brokeAt > RESUME_LIMIT_MS) return false;
      await new Promise((r) => setTimeout(r, RESUME_PAUSES_MS[tries++]));
      let answer;
      try {
        // Not the program of before: the break may be its end.
        ({ rt } = await loadLayer());
        if (!rt || cancelled) return false;
        const rest = [...hdrs.filter(([k]) => k !== "range"), ["range", `bytes=${left.next}-${left.end}`]];
        answer = await goCall(rt, (api) => api.fetch("GET", target, rest, null));
      } catch (e) {
        noteError(`resume ${path}: ${messageOf(e)}`);
        err = e;
        continue;
      }
      stats.via_channel++;
      body = answer.body;
      const got = rangeOf(answer.status, headersOf(answer));
      const isRest = !!got && got.next === left.next && got.end === left.end && got.total === left.total;
      if (isRest && !cancelled) return true;
      if (!isRest) noteError(`resume ${path}: the station did not answer with the rest`);
      release(body);
      return false;
    }
  }

  return new ReadableStream({
    async pull(ctl) {
      // An empty chunk is neither data nor the end: read again, or the
      // stream stalls with nothing queued.
      for (;;) {
        try {
          if (left && left.next > left.end) {
            release(body);
            ctl.close();
            return;
          }
          const chunk = await goCall(rt, () => body.read());
          if (chunk === null) {
            if (left) throw new Error("the answer ended early");
            ctl.close();
            return;
          }
          if (chunk.byteLength) {
            ctl.enqueue(left ? chunk.subarray(0, left.end - left.next + 1) : chunk);
            if (left) left.next += chunk.byteLength;
            tries = 0;
            return;
          }
        } catch (err) {
          noteError(`stream ${path}: ${messageOf(err)}`);
          if (await resume(err)) continue;
          ctl.error(new Error("encrypted channel stream failed"));
          return;
        }
      }
    },
    cancel() {
      cancelled = true;
      release(body);
    },
  });
}

// The answer to a request that could not go out. A range of an attachment is asked
// for by a media player, and Safari's takes an error page's bytes for the media.
function unsent(request, code, message) {
  stats.refused++;
  if (request.headers.has("range") && ATTACHMENT_PATH.test(new URL(request.url).pathname)) return Response.error();
  return errorEnvelope(502, code, message);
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
  const target = url.pathname + url.search;
  let r;
  try {
    r = await goCall(layer.rt, (api) => api.fetch(request.method, target, hdrs, body));
  } catch (err) {
    const msg = messageOf(err);
    const kind = failureKind(err);
    noteError(`${request.method} ${url.pathname}: ${msg}`);
    if (kind !== "unreachable") tellBroken(kind, msg);
    return unsent(request, ENVELOPE_CODE[kind], `encrypted channel failed; nothing was sent unencrypted: ${msg}`);
  }
  stats.via_channel++;
  const headers = headersOf(r);
  headers.set("X-OC-Channel", "1");
  if (NULL_BODY.has(r.status) || request.method === "HEAD") {
    r.body.cancel();
    return new Response(null, { status: r.status, statusText: r.statusText, headers });
  }
  const stream = streamOf(layer.rt, r.body, resumableRange(request.method, url.pathname, r.status, headers), target, hdrs);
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

// A file of the signed console; null when the path is not one.
async function consoleFile(path) {
  const bytes = await FRAME.file(path);
  return bytes && new Response(bytes, { headers: { "Content-Type": TYPES[path.split(".").pop()] || "application/octet-stream" } });
}

// The one thing asked outside the channel in the frame, before this browser has
// joined: how it can join. Nothing in it is authenticated; the join decides.
// 🔴 Answered as this worker's own: a passed-on answer keeps the station's
// address, which the page's policy refuses.
function joinReadiness() {
  return fetch(`${STATION}/api/auth/status`, {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
  }).then(
    async (r) => new Response(await r.text(), { status: r.status, headers: { "Content-Type": "application/json" } }),
  ).catch((err) => errorEnvelope(502, "channel_unavailable", `the station did not answer: ${messageOf(err)}`));
}

async function handleApi(event) {
  const { request, clientId } = event;
  const { pathname, search } = new URL(request.url);
  if (FRAME) {
    if (request.method === "GET" && !pathname.startsWith("/api/")) {
      const file = await consoleFile(pathname).catch((err) => errorEnvelope(502, "channel_unavailable", messageOf(err)));
      if (file) return file;
    }
    if (CODE_DESTINATIONS.has(request.destination)) {
      stats.refused++;
      return errorEnvelope(502, "channel_unavailable", "this console runs only its own signed files; nothing was sent");
    }
  }
  let layer;
  try {
    layer = await loadLayer();
  } catch (err) {
    return unsent(
      request,
      "channel_unavailable",
      `the encrypted channel client did not start; nothing was sent: ${messageOf(err)}`,
    );
  }
  if (!layer.rt) {
    if (!FRAME) return direct(request);
    if (request.method === "GET" && pathname === "/api/auth/status" && !search) return joinReadiness();
    return unsent(request, "channel_unavailable", "this browser has not joined this station's encrypted channel; nothing was sent");
  }
  return viaChannel(request, layer, clientId);
}

// Like portOf and atStation in src/consoleShell/links.ts.
const portOf = (url) => (url.port === "80" || url.port === "443" ? "" : url.port);
function isAtStation(url) {
  const own = new URL(STATION);
  return /^https?:$/.test(url.protocol) && url.hostname.replace(/\.$/, "") === own.hostname && portOf(url) === portOf(own);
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

// ---- the console's page in the frame --------------------------------------
async function sha256Base64(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

// 🔴 Everything this page runs must come through this worker: `worker-src` keeps
// it from replacing the worker, `connect-src` from calling the station directly.
async function pagePolicy(html) {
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

async function consolePage() {
  const html = new TextDecoder().decode(await FRAME.file("/index.html"));
  const page = html
    .replace("<head>", () => `<head><meta name="${FRAME_META}" content="${BASE}" /><meta name="${STATION_META}" content="${STATION}" />`)
    // The browser fetches these past the worker, so they are the frame's own.
    .replace(/(<link rel="(?:icon|manifest|apple-touch-icon)"[^>]* href=")\//g, (_, tag) => tag + BASE);
  return new Response(page, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": await pagePolicy(page),
    },
  });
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
    layer: layerReady && goRuntime ? goRuntime.api.stats() : null,
  };
}

function jsonResponse(body, extra) {
  return new Response(JSON.stringify(body, null, 2), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  });
}

listen("fetch", (event, respond) => {
  const url = new URL(event.request.url);
  if (url.origin !== ORIGIN) {
    // 🔴 The station is only reached through the channel. Refused here and not by
    // the page's policy: pictures from any other site are allowed, as on the
    // station's own console, and a policy cannot name all sites but one.
    if (FRAME && isAtStation(url)) {
      stats.refused++;
      respond(Response.error());
    }
    return;
  }
  if (url.pathname === "/__channel/status" || url.pathname === "/__channel/probe") {
    const withCheck = url.pathname === "/__channel/probe";
    respond(statusBody(withCheck).then((b) => jsonResponse(b, { "X-OC-Channel-Probe": "1" })));
    return;
  }
  if (FRAME && event.request.mode === "navigate") {
    respond(consolePage());
    return;
  }
  if (!wantsChannel(url)) return; // console page code and assets: fetched normally
  respond(handleApi(event));
});

// ---- local control (postMessage never touches the network) ----------------
listen("message", (event) => {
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
        await keyForJoin(d.publicSpki);
        const rt = await ensureGo();
        const r = await goCall(rt, (api) => api.join(STATION, d.password, d.code || "", d.label || "", d.publicSpki)).catch((err) => {
          // Neither end refused, so nothing answered as a station would.
          if (FRAME && !err.kind && !err.status) err.kind = "unreachable";
          throw err;
        });
        return { ok: true, ...r };
      }
      case "passkey-join-start": {
        const privateKey = await keyForJoin(d.publicSpki);
        const rt = await ensureGo();
        const r = await goCall(rt, (api) => api.passkeyJoinStart(STATION, privateKey, d.publicSpki));
        return { ok: true, ...r };
      }
      case "passkey-join-finish": {
        const privateKey = await keyForJoin(d.publicSpki);
        const rt = await ensureGo();
        const r = await goCall(rt, (api) =>
          api.passkeyJoinFinish(STATION, privateKey, d.publicSpki, d.serverSpki, d.joinId, d.credential, d.label || ""),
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
listen("push", (event) => {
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

listen("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const hash = data.reply_card_id
    ? `#replies/card/${encodeURIComponent(data.reply_card_id)}`
    : data.chat_id && data.chat_peer_id
      ? `#office/chat/${encodeURIComponent(data.chat_peer_id)}/msg/${encodeURIComponent(data.chat_id)}`
      : "#office";
  event.waitUntil(
    windows().then(([existing]) => {
      if (existing) {
        existing.focus();
        return existing.navigate(`${BASE}${hash}`);
      }
      return clients.openWindow(`${BASE}${hash}`);
    }),
  );
});

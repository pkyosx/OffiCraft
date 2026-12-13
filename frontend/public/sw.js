/* The console's one service worker: Web Push, and the browser half of the
 * encrypted channel.
 *
 * Web Push is deliberately network-only: the cockpit contains live owner data
 * and must not become a stale offline cache.  The worker only receives push
 * payloads and routes the owner to the relevant hash view after a tap.
 *
 * Channel: once this browser has joined (a record in IndexedDB, written by
 * src/channel/browserChannel.ts), every same-origin /api/** request and every
 * request carrying ?token= goes through the Go client (/channel/occhannel.wasm):
 * a WebSocket to /api/channel carrying TLS 1.3, the server key pinned in full,
 * this browser's non-extractable Ed25519 key as client certificate.
 * 🔴 A joined browser never falls back to a direct request: when the channel
 * fails the page gets a 502 error envelope from here. Before joining, requests
 * go direct as they always did.
 *
 * Debug: GET /__channel/status (answered here, never the network) or
 * postMessage {type:"status"} lists joined, server key fingerprint, counts of
 * requests sent through the channel and passed through directly, last error.
 *
 * Trap: the wasm is cached under its build hash from /channel/build.js; a
 * rebuilt wasm changes that file, which makes the browser reinstall this
 * worker. Without build.js (a frontend built without Go) push keeps working
 * and the channel reports itself unavailable. */

const CHANNEL_DB = "officraft-channel"; // shared with src/channel/browserChannel.ts
const CHANNEL_STORE = "kv";
const CHANNEL_RECORD = "browser";
const CHANNEL_CACHE_PREFIX = "oc-channel-";
const ORIGIN = self.location.origin;
const SW_INSTANCE = Math.random().toString(16).slice(2, 10);

let channelBuild = null;
try {
  // Same CDN trap as the worker's own URL (see SW_URL in browserChannel.ts).
  importScripts(`/channel/build.js${self.location.search}`, `/channel/wasm_exec.js${self.location.search}`);
  channelBuild = self.OC_CHANNEL_BUILD || null;
} catch (err) {
  channelBuild = null;
}

const stats = { via_channel: 0, direct: 0, refused: 0, last_error: null, boot_ms: null, go_exits: 0 };

function noteError(msg) {
  stats.last_error = `${new Date().toISOString()} ${msg}`;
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
async function readRecord() {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const req = db.transaction(CHANNEL_STORE).objectStore(CHANNEL_STORE).get(CHANNEL_RECORD);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

// ---- the Go layer ---------------------------------------------------------
let layerPromise = null; // resolves to {api, record} or {api:null, record:null}
let layerReady = false;
let layerFingerprint = null;

function cacheName() {
  return CHANNEL_CACHE_PREFIX + (channelBuild ? channelBuild.hash : "none");
}

async function wasmResponse() {
  const cache = await caches.open(cacheName());
  let resp = await cache.match(channelBuild.wasm);
  if (!resp) {
    resp = await fetch(channelBuild.wasm, { cache: "no-cache" });
    if (!resp.ok) throw new Error(`channel client download failed: HTTP ${resp.status}`);
    await cache.put(channelBuild.wasm, resp.clone());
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
  go.run(instance).then(() => {
    // Only a runtime panic or out-of-memory ends the Go program; the next
    // request boots a fresh one.
    stats.go_exits++;
    noteError("channel client exited; restarting on the next request");
    layerPromise = null;
    layerReady = false;
  });
  await ready;
  stats.boot_ms = Math.round(performance.now() - t0);
  return self.__occhannel;
}

let goApi = null;

function loadLayer() {
  if (layerPromise) return layerPromise;
  layerPromise = (async () => {
    // A read failure rejects (requests are then refused), never "not joined":
    // that would send a joined browser's requests direct.
    const record = await readRecord().catch((err) => {
      throw new Error(`reading this browser's channel record failed: ${(err && err.message) || err}`);
    });
    layerFingerprint = record ? record.serverFingerprint : null;
    if (!record) {
      layerReady = false;
      return { api: null, record: null };
    }
    if (!goApi) goApi = await bootGo();
    await goApi.load(ORIGIN, record.serverSpki, record.privateKey, record.publicSpki);
    layerReady = true;
    return { api: goApi, record };
  })();
  layerPromise.catch((err) => {
    noteError(String((err && err.message) || err));
    layerReady = false;
    // Keep the rejected promise for a while so a broken layer is not rebooted
    // on every request; a reload-key message or a fresh worker retries.
    setTimeout(() => {
      layerPromise = null;
    }, 5000);
  });
  return layerPromise;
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

function errorEnvelope(status, code, message) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "Content-Type": "application/json", "X-OC-Channel": "refused", "Cache-Control": "no-store" },
  });
}

function wantsChannel(url) {
  if (url.pathname === "/api/channel") return false;
  return url.pathname.startsWith("/api/") || url.searchParams.has("token");
}

async function viaChannel(request, layer) {
  const url = new URL(request.url);
  const body =
    request.method === "GET" || request.method === "HEAD" ? null : new Uint8Array(await request.arrayBuffer());
  const hdrs = [];
  request.headers.forEach((v, k) => {
    // The Go client must not ask for compression: it hands the bytes over as they arrive.
    if (k !== "accept-encoding") hdrs.push([k, v]);
  });
  let r;
  try {
    r = await layer.api.fetch(request.method, url.pathname + url.search, hdrs, body);
  } catch (err) {
    stats.refused++;
    const msg = String((err && err.message) || err);
    noteError(`${request.method} ${url.pathname}: ${msg}`);
    return errorEnvelope(502, "channel_unavailable", `encrypted channel failed; nothing was sent unencrypted: ${msg}`);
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
        const chunk = await r.body.read();
        if (chunk === null) ctl.close();
        else if (chunk.byteLength) ctl.enqueue(chunk);
      } catch (err) {
        noteError(`stream ${url.pathname}: ${(err && err.message) || err}`);
        ctl.error(new Error("encrypted channel stream failed"));
      }
    },
    cancel() {
      r.body.cancel();
    },
  });
  return new Response(stream, { status: r.status, statusText: r.statusText, headers });
}

async function broadcastChannelRequired() {
  for (const c of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) {
    c.postMessage({ type: "channel-required" });
  }
}

async function direct(request) {
  stats.direct++;
  const resp = await fetch(request);
  if (resp.status === 403 && (resp.headers.get("content-type") || "").includes("json")) {
    resp
      .clone()
      .json()
      .then((j) => {
        if (j && j.error && j.error.code === "channel_required") void broadcastChannelRequired();
      })
      .catch(() => undefined);
  }
  return resp;
}

async function handleApi(request) {
  let layer;
  try {
    layer = await loadLayer();
  } catch (err) {
    stats.refused++;
    return errorEnvelope(
      502,
      "channel_unavailable",
      `the encrypted channel client did not start; nothing was sent: ${(err && err.message) || err}`,
    );
  }
  if (!layer.api) return direct(request);
  return viaChannel(request, layer);
}

async function statusBody() {
  let joined = false;
  try {
    joined = !!(await readRecord());
  } catch {
    joined = false;
  }
  if (joined) await loadLayer().catch(() => undefined);
  return {
    sw_instance: SW_INSTANCE,
    channel_build: channelBuild ? channelBuild.hash : null,
    joined,
    layer_ready: layerReady,
    server_fingerprint: layerFingerprint,
    via_channel: stats.via_channel,
    direct: stats.direct,
    refused: stats.refused,
    boot_ms: stats.boot_ms,
    go_exits: stats.go_exits,
    last_error: stats.last_error,
    layer: layerReady && goApi ? goApi.stats() : null,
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
  if (url.origin !== ORIGIN) return;
  if (url.pathname === "/__channel/status" || url.pathname === "/__channel/probe") {
    event.respondWith(statusBody().then((b) => jsonResponse(b, { "X-OC-Channel-Probe": "1" })));
    return;
  }
  if (!wantsChannel(url)) return; // console page code and assets: fetched normally
  event.respondWith(handleApi(event.request));
});

// ---- local control (postMessage never touches the network) ----------------
self.addEventListener("message", (event) => {
  const port = event.ports && event.ports[0];
  const reply = (v) => port && port.postMessage(v);
  const d = event.data || {};
  const run = async () => {
    switch (d.type) {
      case "ping":
        return { ok: true, sw_instance: SW_INSTANCE };
      case "claim":
        await self.clients.claim();
        return { ok: true };
      case "status":
        return { ok: true, ...(await statusBody()) };
      case "reload-key":
        layerPromise = null;
        layerReady = false;
        if (goApi) await goApi.closeIdle().catch(() => undefined);
        await loadLayer().catch(() => undefined);
        return { ok: true, ...(await statusBody()) };
      case "password-join": {
        // Password join (OPAQUE) runs in the Go client: only OPAQUE messages and
        // blobs sealed under the OPAQUE session key go out; the password stays here.
        if (!goApi) goApi = await bootGo();
        const r = await goApi.join(ORIGIN, d.password, d.code || "", d.label || "", d.publicSpki);
        return { ok: true, ...r };
      }
      default:
        return { ok: false, error: "unknown message" };
    }
  };
  event.waitUntil(
    run().then(reply, (err) => reply({ ok: false, error: String((err && err.message) || err), status: err && err.status })),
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
    icon: "/icon-192.png",
    badge: "/icon-192.png",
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
        return existing.navigate(`/${hash}`);
      }
      return clients.openWindow(`/${hash}`);
    }),
  );
});

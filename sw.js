/* The frame's worker. It knows how to get a station's console, check that it is
 * the one that was signed, keep it and run it. It knows nothing about signing
 * in, joining, encryption or what the console says to its own worker code.
 *
 * 🔴 Published once and met by every later release, so what follows is frozen:
 * - GET <station>/console-bundle/manifest: one line with the base64 signature
 *   (ECDSA P-256, SHA-256, r||s) of every byte after that line, then JSON
 *   {format:1, sequence, worker, start:[paths], files:{path: sha256 hex}}.
 * - GET <station>/console-bundle/<sha256 hex>: that file's bytes. Named by
 *   content so no cache on the way can answer with another release's file.
 * - `worker` is run as the body of a function with one argument, ocFrame:
 *     base      the frame's path
 *     station   the station's origin
 *     on(type, fn)  true: fn(event, respond) gets every event of that type,
 *                   except requests for files below base, which are the frame's,
 *                   and for a station's manifest, which go straight out (see
 *                   the fetch listener); false: this frame does not hand that
 *                   type on. It hands on those in EVENTS below.
 *                   respond(promise) answers a fetch, once, and only when
 *                   called before fn returns. fetch, message and messageerror
 *                   come from the console's own pages, the others go to the
 *                   station chosen last.
 *     file(path)    Promise of a listed file's checked bytes; null: not listed
 *     clients()     Promise of the windows that run this station's console
 *   A console cannot use web workers: the browser would ask the static host for
 *   the worker's script, and what a blob: worker requests is refused. Its pages
 *   must keep `worker-src 'none'`. A page in a sandbox, such as a preview, is
 *   not this worker's: what it loads goes to the static host, so everything it
 *   shows must be inside it.
 * - <base>?frame#station=<origin, percent-encoded> is always the frame's own
 *   page.
 * - What frame.js posts here, each with a port for the one answer. A republished
 *   frame.js talks to the worker before it until every tab is closed, and it
 *   posts the same again while it waits:
 *     {ocFrame: "status"}         {station, problem}: the chosen station or
 *                                 undefined; why it did not open, or null
 *     {ocFrame: "open", station, at}  {} once it can be loaded, or {problem};
 *                                 at: when Connect was pressed, in ms since 1970
 *   problem is {kind, detail}; frame.js shows a kind it does not know as
 *   "failed". */

importScripts("keys.js");

const BASE = new URL("./", self.location.href).pathname;
// A worker must listen for these from its start, so a type missing here can only
// be added by publishing the frame again.
const EVENTS = [
  "fetch", "message", "messageerror", "push", "notificationclick", "notificationclose", "pushsubscriptionchange", "sync", "periodicsync",
];
const BUNDLE_PATH = "/console-bundle/";
const DB = "officraft-frame";
const MANIFEST_TIMEOUT_MS = 10_000;
const FILE_TIMEOUT_MS = 120_000;
const STORAGE_ANSWER_MS = 3000;
// Far more than a slow phone needs for one answer.
const BROWSER_ANSWER_S = 30;
// How long a page the browser no longer lists may still ask for its files: one
// that is just opening is not listed yet.
const CLIENT_KEPT_MS = 10 * 60_000;

function failure(kind, detail) {
  return Object.assign(new Error(detail), { kind });
}

/** What the browser itself is asked, with a limit: an answer that never comes
 * would keep every later load waiting. Counted in seconds this worker ran, not by
 * the clock: a phone can suspend it in between, and the answer is then only late. */
function answered(work) {
  return new Promise((resolve, reject) => {
    let left = BROWSER_ANSWER_S;
    const tick = setInterval(() => {
      if (--left > 0) return;
      clearInterval(tick);
      reject(failure("failed", "this browser's storage does not answer"));
    }, 1000);
    new Promise(work).then(resolve, reject).finally(() => clearInterval(tick));
  });
}

// ---- what is remembered ---------------------------------------------------
// station              the station the next load opens
// current <origin>     the id of the bundle last run for it
// sequence <origin>    the highest sequence run for it
// bundle <id>          {station, signed}
// client <client id>   {bundle, at}
// The files are in a store of their own, by sha256. Not in Cache Storage: a
// WebKit was measured that takes what is put there and never gives it back.
function store(mode, run, name = "kv") {
  return answered((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => ["kv", "files"].forEach((n) => open.result.createObjectStore(n));
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction(name, mode);
        const result = run(tx.objectStore(name));
        tx.oncomplete = () => (db.close(), resolve(result && result.result));
        tx.onabort = tx.onerror = () => (db.close(), reject(tx.error));
      } catch (err) {
        db.close();
        reject(err);
      }
    };
  });
}
const recall = (key) => store("readonly", (s) => s.get(key));

/** Storage can stay silent (WebKit, on a first load): whoever waits for a page
 * or an answer reads this first, and is told. */
function chosenStation() {
  const silence = new Promise((_, reject) => {
    setTimeout(() => reject(failure("failed", "this browser's storage does not answer")), STORAGE_ANSWER_MS);
  });
  return Promise.race([recall("station"), silence]);
}

// ---- checking -------------------------------------------------------------
async function sha256(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function verified(signed) {
  const end = signed.indexOf(10);
  if (end < 0) throw failure("signature", "the manifest has no signature");
  const body = signed.subarray(end + 1);
  let good = false;
  try {
    const signature = Uint8Array.from(atob(new TextDecoder().decode(signed.subarray(0, end))), (c) => c.charCodeAt(0));
    for (const jwk of self.OC_FRAME_KEYS) {
      const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
      good ||= await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature, body);
    }
  } catch (err) {
    throw failure("signature", `the signature cannot be read: ${err.message}`);
  }
  if (!good) throw failure("signature", "the signature does not match");
  const m = JSON.parse(new TextDecoder().decode(body));
  if (m.format !== 1) throw failure("format", `manifest format ${m.format}`);
  // The body alone names the bundle: the line before it can be written in more
  // than one way.
  return { ...m, files: new Map(Object.entries(m.files)), hash: await sha256(body) };
}

async function get(url, timeout) {
  let resp;
  try {
    resp = await fetch(url, {
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(timeout),
    });
    if (resp.ok) return new Uint8Array(await resp.arrayBuffer());
  } catch (err) {
    throw failure("unreachable", String(err));
  }
  throw failure(resp.status >= 500 ? "unreachable" : "unsigned", `HTTP ${resp.status}`);
}

// 🔴 The only way bytes of a console get in: checked when they arrive and again
// each time they are read back.
async function fileOf(bundle, path) {
  const want = bundle.manifest.files.get(path);
  if (want === undefined) return null;
  const kept = await store("readonly", (s) => s.get(want), "files");
  if (kept instanceof Uint8Array && (await sha256(kept)) === want) return kept;
  const bytes = await get(`${bundle.station}${BUNDLE_PATH}${want}`, FILE_TIMEOUT_MS);
  if ((await sha256(bytes)) !== want) throw failure("changed", path);
  await store("readwrite", (s) => void s.put(bytes, want), "files");
  return bytes;
}

// ---- running --------------------------------------------------------------
const running = new Map(); // bundle id -> Promise of {id, station, manifest, handlers}
const ready = new Map(); // the same, once it runs

function run(id, bundle) {
  if (!running.has(id)) {
    const starting = (async () => {
      const code = new TextDecoder().decode(await fileOf(bundle, bundle.manifest.worker));
      const handlers = {};
      new Function("ocFrame", code)({
        base: BASE,
        station: bundle.station,
        on: (type, fn) => {
          if (!EVENTS.includes(type)) return false;
          handlers[type] = fn;
          return true;
        },
        file: (path) => fileOf(bundle, path),
        clients: () => windowsOf(bundle.station),
      });
      const instance = { ...bundle, id, handlers };
      ready.set(id, instance);
      return instance;
    })();
    running.set(id, starting);
    starting.catch(() => running.delete(id));
  }
  return running.get(id);
}

async function runKept(id) {
  if (running.has(id)) return running.get(id);
  const kept = await recall(`bundle ${id}`);
  if (!kept) throw failure("storage", "the kept console is gone");
  return run(id, { station: kept.station, manifest: await verified(kept.signed) });
}

const opening = new Map();
function latest(station) {
  if (!opening.has(station)) opening.set(station, openLatest(station).finally(() => opening.delete(station)));
  return opening.get(station);
}

async function openLatest(station) {
  // 🔴 There, nothing would tell the frame's own files from what a console asks
  // its station, and those requests would go to the static host.
  if (BASE === "/" || BASE.startsWith("/api/")) {
    throw failure("failed", "this page must be published in a folder, not at the top of its site or in /api/");
  }
  // It deletes the files of no kept bundle, and this one is kept only at the end.
  await tidying;
  const held = await recall(`current ${station}`);
  const allThere = (bundle) => Promise.all(bundle.manifest.start.map((path) => fileOf(bundle, path)));
  try {
    const signed = await get(`${station}${BUNDLE_PATH}manifest`, MANIFEST_TIMEOUT_MS);
    const bundle = { station, manifest: await verified(signed) };
    const id = `${station} ${bundle.manifest.hash}`;
    const highest = (await recall(`sequence ${station}`)) ?? 0;
    if (!(bundle.manifest.sequence >= highest)) throw failure("older", `${bundle.manifest.sequence} < ${highest}`);
    await allThere(bundle);
    const instance = await run(id, bundle);
    // Also when it is the one held: it can have been signed again with the key
    // that a later frame still has.
    await store("readwrite", (s) => {
      s.put({ station, signed }, `bundle ${id}`);
      s.put(bundle.manifest.sequence, `sequence ${station}`);
      s.put(id, `current ${station}`);
    });
    return instance;
  } catch (err) {
    // Only silence may be answered with what this browser already ran; anything
    // that was served and does not check out is shown as an error.
    if (err.kind !== "unreachable" || !held) throw err;
    try {
      const instance = await runKept(held);
      await allThere(instance);
      return instance;
    } catch {
      // Why the kept one does not run says nothing about the station.
      throw err;
    }
  }
}

// ---- which page runs which console ----------------------------------------
const bundleOfClient = new Map();

async function bind(clientId, id) {
  bundleOfClient.set(clientId, id);
  await store("readwrite", (s) => s.put({ bundle: id, at: Date.now() }, `client ${clientId}`));
}

async function idOfClient(clientId) {
  if (!clientId) return undefined;
  if (!bundleOfClient.has(clientId)) {
    const kept = await recall(`client ${clientId}`);
    if (kept) bundleOfClient.set(clientId, kept.bundle);
  }
  return bundleOfClient.get(clientId);
}

async function instanceOfClient(clientId) {
  const id = await idOfClient(clientId);
  return id === undefined ? null : ready.get(id) ?? runKept(id);
}

async function windowsOf(station) {
  const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const ids = await Promise.all(all.map((c) => idOfClient(c.id)));
  return all.filter((_, i) => ids[i]?.startsWith(`${station} `));
}

let tidying = null;
function tidy() {
  // The next load does it.
  if (opening.size || tidying) return tidying;
  tidying = dropUnused()
    .catch((err) => console.warn("frame: tidying failed", err))
    .finally(() => (tidying = null));
  return tidying;
}

async function dropUnused() {
  const windows = await answered((resolve, reject) => self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(resolve, reject));
  const open = new Set(windows.map((c) => c.id));
  // In one transaction, or a write between the two would shift one of them.
  const [keys, values] = await store("readonly", (s) => {
    const both = [s.getAllKeys(), s.getAll()];
    return { get result() { return both.map((r) => r.result); } };
  });
  const used = new Set();
  const drop = [];
  keys.forEach((key, i) => {
    if (key.startsWith("current ")) used.add(values[i]);
    if (!key.startsWith("client ")) return;
    if (open.has(key.slice(7)) || Date.now() - values[i].at < CLIENT_KEPT_MS) used.add(values[i].bundle);
    else drop.push(key);
  });
  const files = new Set();
  for (const [i, key] of keys.entries()) {
    if (!key.startsWith("bundle ")) continue;
    // One signed with a key this frame no longer has cannot run any more.
    const manifest = used.has(key.slice(7)) && (await verified(values[i].signed).catch(() => null));
    if (!manifest) drop.push(key);
    else for (const sha of manifest.files.values()) files.add(sha);
  }
  if (drop.length) await store("readwrite", (s) => drop.forEach((key) => s.delete(key)));
  for (const id of ready.keys()) if (!used.has(id)) ready.delete(id), running.delete(id);
  const kept = await store("readonly", (s) => s.getAllKeys(), "files");
  const unused = kept.filter((sha) => !files.has(sha));
  if (unused.length) await store("readwrite", (s) => unused.forEach((sha) => s.delete(sha)), "files");
}

// ---- events ---------------------------------------------------------------
// Why the last load got the frame's own page although a station is chosen.
let problem = null;
const described = (err) => ({ kind: err.kind ?? "failed", detail: err.message });

function hand(instance, type, event) {
  let answer;
  try {
    instance.handlers[type]?.(event, (promise) => {
      answer = Promise.resolve(promise);
    });
  } catch (err) {
    // 🔴 Not thrown on: a fetch event nobody answers goes to the static host.
    answer = Promise.reject(err);
  }
  return answer;
}

// 🔴 Without the query: a link meant for a station can carry a credential.
const framePage = () => fetch(BASE, { cache: "no-cache" });

async function openConsole(event) {
  try {
    const station = await chosenStation();
    if (station) {
      // Without it, nothing would tell which console the new page's requests are for.
      if (!event.resultingClientId) throw failure("unsupported", "this browser does not name the page it opens");
      const instance = await latest(station);
      await bind(event.resultingClientId, instance.id);
      const page = await hand(instance, "fetch", event);
      if (!page) throw failure("failed", "the console gave no page");
      // Not before: the frame's page of the load before may still be asking.
      problem = null;
      event.waitUntil(tidy());
      return page;
    }
    problem = null;
  } catch (err) {
    problem = described(err);
    console.warn("frame: the console was not opened", problem);
  }
  return framePage();
}

// 🔴 A republished frame waits until its tabs are closed: taking over ends the
// worker before it, and with it a join that is running (measured in WebKit).
self.addEventListener("install", () => {
  if (!self.registration.active) self.skipWaiting();
});
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const { request, clientId } = event;
  const url = new URL(request.url);
  if (request.mode === "navigate") {
    const page = url.pathname === BASE || url.pathname === `${BASE}index.html`;
    if (page && request.method === "GET") event.respondWith(url.searchParams.has("frame") ? framePage() : openConsole(event));
    return;
  }
  // 🔴 What a console asks of its own origin must never reach the static host:
  // it can carry the owner's credential.
  const forStation = url.origin === self.location.origin;
  // The frame's own files. Before anything is read from storage: its page has to
  // open when that stays silent.
  if (forStation && url.pathname.startsWith(BASE)) return;
  // A page asks for this itself so that the browser can ask the person whether
  // the page may reach the local network: for a request a worker sends, answering
  // a page's included, Chrome refuses without asking.
  if (!forStation && url.pathname === `${BUNDLE_PATH}manifest`) return;
  const instance = ready.get(bundleOfClient.get(clientId));
  if (instance) {
    const answer = hand(instance, "fetch", event);
    if (answer) event.respondWith(answer);
    else if (forStation) event.respondWith(Response.error());
    return;
  }
  // The worker has just started: which console this page runs is in storage.
  event.respondWith(
    (async () => {
      const kept = await instanceOfClient(clientId);
      return (kept && (await hand(kept, "fetch", event))) ?? (forStation ? Response.error() : fetch(request));
    })(),
  );
});

const handToItsConsole = (event) =>
  event.waitUntil(instanceOfClient(event.source?.id).then((instance) => instance && hand(instance, event.type, event)));
self.addEventListener("messageerror", handToItsConsole);

// The "open" of the newest press of Connect. An older one can end after it, and
// its page posts it again while it waits.
let newest = { at: 0 };
self.addEventListener("message", (event) => {
  const ask = event.data?.ocFrame;
  if (!ask) return handToItsConsole(event);
  if (ask === "open" && event.data.at >= newest.at) newest = event.data;
  const answer = async () => {
    if (ask === "status") return { station: await chosenStation().catch(() => undefined), problem };
    if (ask !== "open") return { problem: { kind: "failed", detail: "unknown request" } };
    await chosenStation();
    await latest(event.data.station);
    if (event.data.station !== newest.station) throw failure("replaced", "another station was chosen meanwhile");
    await store("readwrite", (s) => s.put(event.data.station, "station"));
    return {};
  };
  event.waitUntil(
    answer()
      .catch((err) => ({ problem: described(err) }))
      .then((a) => event.ports[0].postMessage(a)),
  );
});

for (const type of EVENTS.filter((t) => !["fetch", "message", "messageerror"].includes(t))) {
  self.addEventListener(type, (event) => {
    event.waitUntil(
      (async () => {
        const id = await recall(`current ${await recall("station")}`);
        if (id) await hand(ready.get(id) ?? (await runKept(id)), type, event);
      })(),
    );
  });
}

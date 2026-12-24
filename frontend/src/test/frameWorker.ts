// frontend/frame/sw.js run as the classic worker script it is, with real
// signatures: the worker globals it touches are in-memory doubles, and the
// network is a map of stations beside the static host that serves the frame.

import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SW_SOURCE = readFileSync(join(__dirname, "../../frame/sw.js"), "utf8");
const FRAME_ORIGIN = "https://name.github.io";
export const FRAME_BASE = "/repo/";
export const FRAME_URL = FRAME_ORIGIN + FRAME_BASE;
export const FRAME_PAGE = "the frame's own page";

export interface SigningKey {
  privateKey: KeyObject;
  jwk: JsonWebKey;
}

export function signingKey(): SigningKey {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { privateKey, jwk: publicKey.export({ format: "jwk" }) as JsonWebKey };
}

/** A console's worker: answers with its station and its release, so a test sees
 * whose code ran, and keeps what it was given in `globalThis.consoleSaw`. */
const consoleWorker = (release: string) => `
  const saw = (what) => globalThis.consoleSaw.push([ocFrame.station, "${release}", ...what]);
  const text = async (path) => new Response(await ocFrame.file(path));
  ocFrame.on("fetch", (event, respond) => {
    const { pathname, search } = new URL(event.request.url);
    if (event.request.mode === "navigate") return respond(search === "?held" ? new Promise(() => {}) : text("/index.html"));
    if (pathname === "/not-answered") return;
    if (pathname === "/throws") throw new Error("a fault in the console");
    if (pathname.startsWith("/assets/")) return respond(text(pathname));
    if (!pathname.startsWith("/api/")) return;
    saw(["request", pathname + search, event.request.headers.get("authorization")]);
    respond(Promise.resolve(new Response("${release} of " + ocFrame.station)));
  });
  ocFrame.on("message", async (event) => {
    event.ports[0].postMessage({ from: ocFrame.station, release: "${release}", windows: (await ocFrame.clients()).map((c) => c.id) });
  });
  const others = ["messageerror", "push", "notificationclick", "notificationclose", "pushsubscriptionchange", "sync", "periodicsync"].map((type) => ocFrame.on(type, () => saw([type])));
  globalThis.consoleTold = [...others, ocFrame.on("a type of a later release", () => {})];
`;

export interface Bundle {
  signed: Uint8Array;
  /** By sha256, as the station serves them. */
  files: Map<string, Uint8Array>;
  hashOf: (path: string) => string;
  /** The hash of a file whose connection is lost half way. */
  breaksOff?: string;
  /** By hash: a file is not sent before this is done. */
  fileAfter?: Record<string, Promise<unknown>>;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export function bundle(release: string, sequence: number, key: SigningKey, manifest: Record<string, unknown> = {}): Bundle {
  const files = new Map<string, Uint8Array>();
  const listed: Record<string, string> = {};
  for (const [path, text] of Object.entries({
    "/index.html": `the page of ${release}`,
    "/assets/app.js": `the script of ${release}`,
    "/assets/theme.json": `a theme of ${release}`,
    "/sw.js": consoleWorker(release),
  })) {
    const bytes = new TextEncoder().encode(text);
    listed[path] = sha256(bytes);
    files.set(listed[path], bytes);
  }
  const body = Buffer.from(
    JSON.stringify({ format: 1, sequence, worker: "/sw.js", start: ["/assets/app.js", "/index.html", "/sw.js"], files: listed, ...manifest }),
  );
  const signature = sign("sha256", body, { key: key.privateKey, dsaEncoding: "ieee-p1363" });
  return {
    signed: new Uint8Array(Buffer.concat([Buffer.from(`${signature.toString("base64")}\n`), body])),
    files,
    hashOf: (path) => listed[path],
  };
}

/** "silent": takes the request and never answers. */
type Station = Bundle | "unreachable" | "silent" | { status: number };
type Stores = Record<string, Map<string, unknown>>;
interface Storage {
  silent?: boolean;
  beforeTransaction?: () => void;
}

/** One database with the stores the frame makes; values are copied, as the real one does. */
function indexedDbOf(stores: Stores, storage: Storage) {
  const request = (run: () => unknown, tx: { pending: number; oncomplete?: () => void }) => {
    const req: { result?: unknown } = {};
    tx.pending++;
    queueMicrotask(() => {
      req.result = run();
      queueMicrotask(() => --tx.pending === 0 && tx.oncomplete?.());
    });
    return req;
  };
  const db = {
    close: () => undefined,
    createObjectStore: (name: string) => void (stores[name] ??= new Map()),
    transaction: (name: string, mode: IDBTransactionMode) => {
      const tx = { pending: 0, oncomplete: undefined, objectStore: () => store };
      storage.beforeTransaction?.();
      // A reader sees one moment, whatever is written meanwhile.
      const held = mode === "readonly" ? new Map(stores[name]) : stores[name];
      const sorted = () => [...held.keys()].sort();
      const store = {
        get: (k: string) => request(() => structuredClone(held.get(k)), tx),
        getAll: () => request(() => sorted().map((k) => structuredClone(held.get(k))), tx),
        getAllKeys: () => request(sorted, tx),
        put: (v: unknown, k: string) => request(() => void held.set(k, structuredClone(v)), tx),
        delete: (k: string) => request(() => void held.delete(k), tx),
      };
      return tx;
    },
  };
  return {
    open: () => {
      const req: { result?: unknown; onupgradeneeded?: () => void; onsuccess?: () => void } = {};
      if (!storage.silent) queueMicrotask(() => {
        req.result = db;
        if (!stores.kv) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

interface Sent {
  mode?: "navigate";
  headers?: Record<string, string>;
  method?: string;
}

export function frameBrowser(initialKeys: SigningKey[], base = FRAME_BASE) {
  let keys = initialKeys;
  const stations = new Map<string, Station>();
  /** What left the worker for the network, the static host included. */
  const network: string[] = [];
  /** How each of those was asked for. */
  const askedWith: (RequestInit | undefined)[] = [];
  const stores: Stores = {};
  const storage: Storage = {};
  /** What the worker's list of windows waits for. */
  const listing: { after?: Promise<unknown> } = {};
  /** `active`: an earlier worker of the frame still serves the open tabs. */
  const registration: { active: unknown; takeovers: number } = { active: null, takeovers: 0 };
  const windows: { id: string; postMessage: () => void }[] = [];
  let handlers: Record<string, (event: unknown) => void> = {};
  let loads = 0;

  const fetchFromNetwork = async (input: Request | string, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input, FRAME_ORIGIN);
    network.push(url.href);
    askedWith.push(init);
    if (url.origin === FRAME_ORIGIN) return new Response(url.pathname === base ? FRAME_PAGE : "a file of the static host");
    const station = stations.get(url.origin) ?? "unreachable";
    if (station === "unreachable") throw new TypeError("Failed to fetch");
    if (station === "silent") {
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    }
    if ("status" in station) return new Response("", { status: station.status });
    const asked = url.pathname.slice("/console-bundle/".length);
    await station.fileAfter?.[asked];
    if (asked === station.breaksOff) {
      const broken = new ReadableStream({
        start(controller) {
          controller.enqueue(station.files.get(asked)!.subarray(0, 4));
          controller.error(new TypeError("network error"));
        },
      });
      return new Response(broken);
    }
    const bytes = asked === "manifest" ? station.signed : station.files.get(asked);
    return bytes ? new Response(bytes as BodyInit) : new Response("", { status: 404 });
  };

  /** What stopping the worker leaves: the storage. */
  function restartWorker() {
    handlers = {};
    const self = {
      location: new URL(`${FRAME_ORIGIN}${base}sw.js`),
      registration,
      clients: { matchAll: async () => (await listing.after, [...windows]), claim: async () => undefined },
      skipWaiting: async () => void registration.takeovers++,
      addEventListener: (type: string, fn: (event: unknown) => void) => void (handlers[type] = fn),
      OC_FRAME_KEYS: [] as JsonWebKey[],
    };
    const importScripts = () => void (self.OC_FRAME_KEYS = keys.map((k) => k.jwk));
    new Function("self", "importScripts", "indexedDB", "fetch", SW_SOURCE)(self, importScripts, indexedDbOf(stores, storage), fetchFromNetwork);
  }
  restartWorker();

  /** The answer, or "browser" when the worker left the request to the browser,
   * which then sends it to where it is addressed. */
  async function request(address: string, clientId: string, sent: Sent = {}, resultingClientId = "") {
    const req = new Request(new URL(address, FRAME_ORIGIN + base), { headers: sent.headers, method: sent.method });
    if (sent.mode) Object.defineProperty(req, "mode", { value: sent.mode });
    let answer: Promise<Response> | null = null;
    const later: Promise<unknown>[] = [];
    try {
      handlers.fetch({
        request: req,
        clientId,
        resultingClientId,
        respondWith: (p: Promise<Response>) => void (answer = Promise.resolve(p)),
        waitUntil: (p: Promise<unknown>) => void later.push(p),
      });
    } catch {
      // As a browser: the event goes on as if the worker had not been there.
    }
    if (answer === null) return "browser" as const;
    const text = await (answer as Promise<Response>).then(async (r) => (r.type === "error" ? "network error" : r.text()), () => "network error");
    await Promise.all(later);
    return text;
  }

  return {
    stations,
    network,
    askedWith,
    stores,
    storage,
    listing,
    registration,
    install: () => handlers.install({ waitUntil: () => undefined }),
    restartWorker,
    request,
    republishedWith: (next: SigningKey[]) => {
      keys = next;
      restartWorker();
    },
    /** A page load at the frame's address, in a new window. */
    load: async (query = "", { named = true } = {}) => {
      const id = `window-${++loads}`;
      windows.push({ id, postMessage: () => undefined });
      return { id, text: await request(`${base}${query}`, "", { mode: "navigate" }, named ? id : "") };
    },
    closeWindow: (id: string) => void windows.splice(windows.findIndex((w) => w.id === id), 1),
    message: (data: Record<string, unknown>, from = "") =>
      new Promise<Record<string, unknown>>((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = (e) => {
          channel.port1.close();
          resolve(e.data as Record<string, unknown>);
        };
        handlers.message({ type: "message", data, source: { id: from }, ports: [channel.port2], waitUntil: () => undefined });
      }),
    event: async (type: string, from = "") => {
      let done: Promise<unknown> = Promise.resolve();
      handlers[type]({ type, source: { id: from }, waitUntil: (p: Promise<unknown>) => void (done = p) });
      await done;
    },
  };
}

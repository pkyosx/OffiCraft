// public/sw.js run as the classic worker script it is: the real file, with the
// worker globals it touches replaced by in-memory doubles and the Go program
// replaced by a scripted one. Pages in a test reach it through `controller`.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import { fakeIndexedDb, holdsCryptoKey, type FakeIndexedDb } from "./fakeIndexedDb";

const SW_SOURCE = readFileSync(join(__dirname, "../../public/sw.js"), "utf8");
export const ORIGIN = "https://station.test";
/** The shell as published: a static host's origin, under a path. */
export const SHELL_ORIGIN = "https://name.github.io";
export const SHELL_BASE = "/repo/console/";
const WASM_CACHE_PREFIX = "oc-channel-";
/** The files of the signed console the frame hands the worker. */
export const FRAME_FILES: Record<string, string> = {
  "/index.html": "<head><title>console</title></head>",
  "/assets/index-DspwtON3.js": "the script",
  "/assets/index-DspwtON3.css": "the style",
  "/channel/build.js": "",
  "/channel/wasm_exec.js": "",
  "/channel/occhannel.wasm": "wasm",
};
export const JOINED = {
  browser: {
    privateKey: { extractable: false },
    publicSpki: new Uint8Array([1]),
    serverSpki: new Uint8Array([2]),
    serverFingerprint: "3f9a1c7e5b2d4a6f",
    keyId: "ck-self",
  },
};

export type GoFetch = (method: string, path: string, headers: [string, string][], body: Uint8Array | null) => Promise<unknown>;

export interface Program {
  api: {
    load: ReturnType<typeof vi.fn>;
    fetch: ReturnType<typeof vi.fn<GoFetch>>;
    check: ReturnType<typeof vi.fn>;
    stats: () => Record<string, unknown>;
    closeIdle: () => Promise<boolean>;
    join: ReturnType<typeof vi.fn>;
    passkeyJoinStart: ReturnType<typeof vi.fn>;
    passkeyJoinFinish: ReturnType<typeof vi.fn>;
  };
  exit: () => void;
}

export function bodyOf(...chunks: string[]) {
  const queue = chunks.map((c) => new TextEncoder().encode(c));
  return { read: async () => queue.shift() ?? null, cancel: () => undefined };
}

export function channelAnswer(text: string) {
  return { status: 200, statusText: "OK", headers: [["Content-Type", "text/plain"]], body: bodyOf(text) };
}

export function failure(message: string, kind?: string) {
  return Object.assign(new Error(message), kind ? { kind } : {});
}

/** What only the browser sets on a request: a navigation and the referrer it computed. */
export interface SentAs {
  mode?: "navigate";
  referrer?: string;
  destination?: string;
}

export interface Harness {
  idb: FakeIndexedDb;
  programs: Program[];
  network: ReturnType<typeof vi.fn>;
  instantiate: ReturnType<typeof vi.fn>;
  pages: { id: string; url: string; postMessage: ReturnType<typeof vi.fn> }[];
  /** What the worker answered, or "browser" when it left the request to the browser. */
  request: (url: string, init?: RequestInit, sentAs?: SentAs) => Promise<Response | "browser">;
  message: (data: Record<string, unknown>, sourceId?: string) => Promise<Record<string, unknown>>;
  /** What a page sees as navigator.serviceWorker.controller (and `.active`). */
  controller: { postMessage: (data: Record<string, unknown>, ports?: MessagePort[]) => void };
  /** The worker's Cache Storage by cache name, then by path; the channel
   * client's own cache is not in it. */
  kept: Map<string, Map<string, Response>>;
  /** What the worker script imported, as it asked for it. */
  imported: string[];
  /** Every message a page posted to the worker, delivered or not. */
  posted: Record<string, unknown>[];
}

export type GoCall = (...args: unknown[]) => Promise<unknown>;

/** `shellStation` loads the worker as the frame on a static host runs it for
 * that station. */
export function loadWorker({
  joined = true,
  shellStation,
  stored,
  join = async () => ({}),
  passkeyJoinStart = async () => ({}),
  passkeyJoinFinish = async () => ({}),
  kept = new Map(),
}: { kept?: Map<string, Map<string, Response>>; joined?: boolean; shellStation?: string; stored?: FakeIndexedDb; join?: GoCall; passkeyJoinStart?: GoCall; passkeyJoinFinish?: GoCall } = {}): Harness {
  const shell = shellStation !== undefined;
  const pageUrl = shell ? `${SHELL_ORIGIN}${SHELL_BASE}` : `${ORIGIN}/`;
  const idb = stored ?? fakeIndexedDb({ ...(joined ? JOINED : {}) });
  const programs: Program[] = [];
  const handlers: Record<string, (event: unknown, respond?: (p: Promise<Response>) => void) => void> = {};
  const posted: Record<string, unknown>[] = [];
  // As Safari in a tab: a message carrying a CryptoKey never arrives, and its
  // sender gets neither an answer nor an error.
  const deliver = (data: Record<string, unknown>, ports: MessagePort[], sourceId: string) => {
    posted.push(data);
    if (idb.keysStayWithWriter && holdsCryptoKey(data)) return;
    handlers.message({ data, ports, source: { id: sourceId }, waitUntil: () => undefined });
  };
  const network = vi.fn(async (_request: Request | string, _init?: RequestInit) => new Response("sent directly"));
  const instantiate = vi.fn(async () => ({ instance: {} }));
  const pages = ["page-1", "page-2"].map((id) => ({
    id,
    url: pageUrl,
    postMessage: vi.fn((msg: { type?: string }, ports?: MessagePort[]) => {
      if (msg.type === "credential-request") {
        ports?.[0]?.postMessage({ credential: `credential-from-${id}` });
        ports?.[0]?.close();
      }
    }),
  }));
  const clients = {
    claim: async () => undefined,
    matchAll: async () => pages,
    get: async (id: string) => pages.find((p) => p.id === id) ?? null,
  };
  const self: Record<string, unknown> = {
    location: new URL(`${pageUrl}sw.js?rev=${__OC_SW_REV__}`),
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      handlers[type] = fn;
    },
    skipWaiting: async () => undefined,
    clients,
    registration: {},
  };
  const imported: string[] = [];
  const importScripts = (...urls: string[]) => {
    imported.push(...urls);
    self.OC_CHANNEL_BUILD = { hash: "b1", wasm: "/channel/occhannel.wasm?v=b1" };
  };
  const caches = {
    open: async (name: string) => {
      if (name.startsWith(WASM_CACHE_PREFIX)) {
        return { match: async () => new Response("wasm"), put: async () => undefined };
      }
      const held = kept.get(name) ?? new Map<string, Response>();
      kept.set(name, held);
      return {
        match: async (path: string) => held.get(path)?.clone(),
        // As the real one: the entry is there only once the whole body arrived.
        put: async (path: string, r: Response) => {
          const body = await r.arrayBuffer();
          held.set(path, new Response(body, { status: r.status, headers: r.headers }));
        },
      };
    },
    keys: async () => [...kept.keys()],
    delete: async (name: string) => kept.delete(name),
  };
  class Go {
    importObject = {};
    run() {
      let exit = () => undefined as void;
      const exited = new Promise<void>((resolve) => {
        exit = resolve;
      });
      let gone = false;
      const guard =
        <A extends unknown[], R>(fn: (...a: A) => R) =>
        (...a: A): R => {
          if (gone) throw new Error("Go program has already exited");
          return fn(...a);
        };
      const program: Program = {
        api: {
          load: vi.fn(guard(async () => true)),
          fetch: vi.fn<GoFetch>(guard(async (_m: string, path: string) => channelAnswer(`through the channel: ${path}`))),
          check: vi.fn(guard(async () => true)),
          stats: () => ({}),
          closeIdle: async () => true,
          join: vi.fn(guard(join)),
          passkeyJoinStart: vi.fn(guard(passkeyJoinStart)),
          passkeyJoinFinish: vi.fn(guard(passkeyJoinFinish)),
        },
        exit: () => {
          gone = true;
          exit();
        },
      };
      programs.push(program);
      self.__occhannel = program.api;
      queueMicrotask(() => (self.__occhannel_ready as () => void)());
      return exited;
    }
  }
  const ocFrame = shell
    ? {
        base: SHELL_BASE,
        station: shellStation,
        on: (type: string, fn: (event: unknown) => void) => {
          handlers[type] = fn;
        },
        file: async (path: string) => (path in FRAME_FILES ? new TextEncoder().encode(FRAME_FILES[path]) : null),
        clients: async () => pages,
      }
    : undefined;
  // The channel's two scripts, evaluated in the frame, are empty files above.
  if (shell) Object.assign(self, { Go, OC_CHANNEL_BUILD: { hash: "b1", wasm: "" } });
  new Function("ocFrame", "self", "importScripts", "caches", "indexedDB", "fetch", "clients", "Go", "WebAssembly", SW_SOURCE)(
    ocFrame,
    self,
    importScripts,
    caches,
    idb.asContext("worker"),
    network,
    clients,
    Go,
    { instantiate },
  );

  return {
    idb,
    programs,
    network,
    instantiate,
    pages,
    request: async (url, init, sentAs = {}) => {
      let answer: Promise<Response> | null = null;
      const request = new Request(new URL(url, pageUrl), init);
      for (const [k, v] of Object.entries(sentAs)) Object.defineProperty(request, k, { value: v });
      const respondWith = (p: Promise<Response>) => {
        answer = p;
      };
      handlers.fetch({ request, clientId: "page-1", waitUntil: () => undefined, respondWith }, respondWith);
      return answer ?? "browser";
    },
    message: (data, sourceId = "page-1") =>
      new Promise((resolve) => {
        const ch = new MessageChannel();
        ch.port1.onmessage = (e) => {
          ch.port1.close();
          resolve(e.data as Record<string, unknown>);
        };
        deliver(data, [ch.port2], sourceId);
      }),
    controller: { postMessage: (data, ports = []) => deliver(data, ports, "page-1") },
    kept,
    imported,
    posted,
  };
}

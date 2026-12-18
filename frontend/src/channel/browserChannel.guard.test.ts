import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mode = vi.hoisted(() => ({ mock: false }));
vi.mock("../api", () => ({
  get USE_MOCK() {
    return mode.mock;
  },
  api: {},
}));

import {
  forgetThisBrowser,
  pageSaysChannelOnly,
  resolveChannelRequired,
  startChannelGuard,
  subscribeChannelBroken,
  subscribeChannelRequired,
  type ChannelGuardResult,
} from "./browserChannel";
import { credentialRoute, setCredentialRoute } from "./channelCredential";
import { authedAttachmentUrl } from "../api/http";
import { client, trackWriteInFlight } from "../api/client";
import { fakeIndexedDb } from "../test/fakeIndexedDb";
import { stubChannelBrowser, unstubChannelBrowser } from "../test/channelBrowser";

function setMarker(content: string | null) {
  document.head.querySelectorAll('meta[name="oc-channel-only"]').forEach((m) => m.remove());
  if (content === null) return;
  const m = document.createElement("meta");
  m.name = "oc-channel-only";
  m.content = content;
  document.head.prepend(m);
}

// IndexedDB holding no channel record: a browser that has never joined.
function emptyIndexedDb() {
  const req = (result: unknown) => {
    const r: Record<string, unknown> = { result };
    queueMicrotask(() => (r.onsuccess as (() => void) | undefined)?.());
    return r;
  };
  const db = {
    transaction: () => {
      const tx: Record<string, unknown> = {
        objectStore: () => ({
          get: () => {
            queueMicrotask(() => (tx.oncomplete as () => void)());
            return { result: undefined };
          },
        }),
      };
      return tx;
    },
    close: () => undefined,
  };
  return { open: () => req(db) };
}

// IndexedDB that cannot be opened: the record's presence is unknown.
function failingIndexedDb() {
  return {
    open: () => {
      const r: Record<string, unknown> = { error: new Error("storage unavailable") };
      queueMicrotask(() => (r.onerror as (() => void) | undefined)?.());
      return r;
    },
  };
}

describe("startup decision from the page's channel-only marker", () => {
  afterEach(() => {
    setMarker(null);
    vi.unstubAllGlobals();
  });

  it("reads the marker the server stamped into the page", () => {
    setMarker("1");
    expect(pageSaysChannelOnly()).toBe(true);
    setMarker("0");
    expect(pageSaysChannelOnly()).toBe(false);
    setMarker(null);
    expect(pageSaysChannelOnly()).toBe(false);
  });

  describe("browser without a service worker", () => {
    it("channel-only: blocked instead of the login form", async () => {
      setMarker("1");
      expect(await startChannelGuard()).toEqual({ kind: "blocked", reason: "enforce-not-joined", detail: "" });
    });
    it("not channel-only: the console (login form) loads", async () => {
      setMarker("0");
      expect(await startChannelGuard()).toEqual({ kind: "ok" });
    });
  });

  describe("session storage that throws", () => {
    it("reads as no reload flag: the guard still decides from the marker", async () => {
      const denied = () => {
        throw new DOMException("denied", "SecurityError");
      };
      vi.stubGlobal("sessionStorage", { getItem: denied, setItem: denied, removeItem: denied });
      setMarker("0");
      expect(await startChannelGuard()).toEqual({ kind: "ok" });
      setMarker("1");
      expect(await startChannelGuard()).toEqual({ kind: "blocked", reason: "enforce-not-joined", detail: "" });
    });
  });

  describe("browser with a worker but no stored key (not joined)", () => {
    beforeEach(() => {
      vi.stubGlobal("indexedDB", emptyIndexedDb());
      Object.defineProperty(navigator, "serviceWorker", {
        configurable: true,
        value: { register: vi.fn().mockResolvedValue({}), controller: null, addEventListener: vi.fn() },
      });
    });
    afterEach(() => {
      delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    });

    it("channel-only: blocked", async () => {
      setMarker("1");
      expect(await startChannelGuard()).toEqual({ kind: "blocked", reason: "enforce-not-joined", detail: "" });
    });
    it("marker off or missing: ok", async () => {
      setMarker("0");
      expect(await startChannelGuard()).toEqual({ kind: "ok" });
      setMarker(null);
      expect(await startChannelGuard()).toEqual({ kind: "ok" });
    });
  });

  describe("browser whose stored key cannot be read", () => {
    beforeEach(() => {
      vi.stubGlobal("indexedDB", failingIndexedDb());
      Object.defineProperty(navigator, "serviceWorker", {
        configurable: true,
        value: { register: vi.fn().mockResolvedValue({}), controller: null, addEventListener: vi.fn() },
      });
    });
    afterEach(() => {
      delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    });

    it("blocked as a channel that cannot start, never treated as not joined", async () => {
      for (const marker of ["1", "0", null]) {
        setMarker(marker);
        const got = await startChannelGuard();
        expect(got).toMatchObject({ kind: "blocked", reason: "layer-failed" });
        expect(got.kind === "blocked" && got.detail).toContain("storage unavailable");
      }
    });
  });
});

describe("a session signed in before this browser was found unable to use the channel", () => {
  let statusAsked: number;

  function station(body: Record<string, unknown> | "down") {
    statusAsked = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input !== "/api/auth/status") throw new Error(`unexpected request ${input}`);
        statusAsked++;
        if (body === "down") throw new TypeError("network error");
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
  }

  beforeEach(() => {
    setMarker("0");
    localStorage.setItem("oc_token", "held-token");
  });
  afterEach(() => {
    setMarker(null);
    mode.mock = false;
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    unstubChannelBrowser();
  });

  it.each<[string, () => void]>([
    ["no service worker", () => undefined],
    ["a key it cannot store", () => {
      stubChannelBrowser().refuseKeys = true;
      vi.spyOn(console, "error").mockImplementation(() => undefined);
    }],
    ["a stored key that no longer signs", () => {
      stubChannelBrowser();
      vi.spyOn(crypto.subtle, "sign").mockRejectedValue(new DOMException("The operation failed.", "OperationError"));
      vi.spyOn(console, "error").mockImplementation(() => undefined);
    }],
  ])("%s: signed out before the console loads", async (_case, browser) => {
    browser();
    station({ password_set: true });
    expect(await startChannelGuard()).toEqual({ kind: "ok" });
    expect(localStorage.getItem("oc_token")).toBeNull();
  });

  it("the station's status cannot be read: still signed out", async () => {
    station("down");
    expect(await startChannelGuard()).toEqual({ kind: "ok" });
    expect(localStorage.getItem("oc_token")).toBeNull();
  });

  it("a station without the encrypted channel: stays signed in", async () => {
    station({ password_set: true, password_join_disabled: true });
    expect(await startChannelGuard()).toEqual({ kind: "ok" });
    expect(localStorage.getItem("oc_token")).toBe("held-token");
  });

  it.each<[string, (idb: ReturnType<typeof fakeIndexedDb>) => void]>([
    ["nothing goes wrong", () => undefined],
    ["its storage fails once while the key is checked", (idb) => {
      idb.failNthOpen = 2;
      vi.spyOn(console, "error").mockImplementation(() => undefined);
    }],
  ])("a browser that can use the channel, %s: stays signed in, and the probe key is not left behind", async (_case, hiccup) => {
    const idb = stubChannelBrowser();
    hiccup(idb);
    station({ password_set: true });
    expect(await startChannelGuard()).toEqual({ kind: "ok" });
    expect(localStorage.getItem("oc_token")).toBe("held-token");
    expect(statusAsked).toBe(1);
    expect([...idb.data.keys()]).toEqual([]);
  });

  it("mock mode: stays signed in without asking the station", async () => {
    mode.mock = true;
    station({ password_set: true });
    expect(await startChannelGuard()).toEqual({ kind: "ok" });
    expect(localStorage.getItem("oc_token")).toBe("held-token");
    expect(statusAsked).toBe(0);
  });
});

// IndexedDB holding a joined browser's record.
function joinedIndexedDb() {
  const db = {
    transaction: () => {
      const tx: Record<string, unknown> = {
        objectStore: () => ({
          get: () => {
            queueMicrotask(() => (tx.oncomplete as () => void)());
            return { result: { keyId: "k1" } };
          },
        }),
      };
      return tx;
    },
    close: () => undefined,
  };
  return {
    open: () => {
      const r: Record<string, unknown> = { result: db };
      queueMicrotask(() => (r.onsuccess as (() => void) | undefined)?.());
      return r;
    },
  };
}

describe("a joined browser's page is controlled by the worker before the console loads", () => {
  const RELOAD_FLAG = "oc.channelReloadedForControl";
  let sw: { controller: unknown; ready: Promise<unknown>; register: ReturnType<typeof vi.fn>; addEventListener: ReturnType<typeof vi.fn> };
  let active: { postMessage: ReturnType<typeof vi.fn> };
  let controllerChange: (() => void) | null;
  let reload: ReturnType<typeof vi.fn>;
  const realLocation = window.location;

  function installWorker({ controller, claimWorks }: { controller: boolean; claimWorks: boolean }) {
    controllerChange = null;
    const worker = { postMessage: vi.fn() };
    active = {
      postMessage: vi.fn((msg: { type?: string }) => {
        if (msg.type === "claim" && claimWorks) {
          queueMicrotask(() => {
            sw.controller = worker;
            controllerChange?.();
          });
        }
      }),
    };
    sw = {
      controller: controller ? worker : null,
      ready: Promise.resolve({ active }),
      register: vi.fn().mockResolvedValue({}),
      addEventListener: vi.fn((type: string, cb: () => void) => {
        if (type === "controllerchange") controllerChange = cb;
      }),
    };
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: sw });
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval"] });
    vi.stubGlobal("indexedDB", joinedIndexedDb());
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ joined: true, layer_ready: true, channel: "ok", last_error: null }), {
          headers: { "X-OC-Channel-Probe": "1" },
        }),
      ),
    );
    reload = vi.fn();
    Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
    sessionStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Object.defineProperty(window, "location", { configurable: true, value: realLocation });
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    sessionStorage.clear();
  });

  it("controller present: ok without asking the worker to claim", async () => {
    installWorker({ controller: true, claimWorks: false });
    expect(await startChannelGuard()).toEqual({ kind: "ok" });
    expect(active.postMessage).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it("active worker without controller: asks it to claim, then loads once controlled", async () => {
    installWorker({ controller: false, claimWorks: true });
    expect(await startChannelGuard()).toEqual({ kind: "ok" });
    expect(active.postMessage).toHaveBeenCalledWith({ type: "claim" });
    expect(reload).not.toHaveBeenCalled();
  });

  it("not joined yet (sign-in link page): asks the worker to claim without holding up the console", async () => {
    installWorker({ controller: false, claimWorks: true });
    vi.stubGlobal("indexedDB", emptyIndexedDb());
    expect(await startChannelGuard()).toEqual({ kind: "ok" });
    await vi.advanceTimersByTimeAsync(0);
    expect(active.postMessage).toHaveBeenCalledWith({ type: "claim" });
    expect(sw.controller).not.toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it("claim times out: reloads once", async () => {
    installWorker({ controller: false, claimWorks: false });
    let settled = false;
    void startChannelGuard().then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(active.postMessage).toHaveBeenCalledWith({ type: "claim" });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);
  });

  it("claim times out again after that reload: the blocked page, no second reload", async () => {
    installWorker({ controller: false, claimWorks: false });
    sessionStorage.setItem(RELOAD_FLAG, "1");
    const got = startChannelGuard();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await got).toEqual({ kind: "blocked", reason: "no-control", detail: "" });
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("what the worker's probe says decides whether a joined browser's console loads", () => {
  const realLocation = window.location;
  let posted: unknown[];

  function setUp(record: Record<string, unknown>, probe: Response) {
    vi.stubGlobal("indexedDB", fakeIndexedDb({ browser: record }));
    vi.stubGlobal("fetch", vi.fn(async () => probe));
    posted = [];
    const worker = { postMessage: (m: unknown) => posted.push(m) };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { controller: worker, ready: Promise.resolve({ active: worker }), register: vi.fn().mockResolvedValue({}), addEventListener: vi.fn() },
    });
    Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload: vi.fn() } });
    localStorage.setItem("oc_token", "owner-token");
  }
  function workerAnswer(body: Record<string, unknown>) {
    return new Response(JSON.stringify({ joined: true, layer_ready: true, last_error: null, ...body }), {
      headers: { "X-OC-Channel-Probe": "1" },
    });
  }
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    Object.defineProperty(window, "location", { configurable: true, value: realLocation });
    localStorage.clear();
    setCredentialRoute("direct");
  });

  const joined = { keyId: "k1", serverFingerprint: "3f9a1c7e5b2d4a6f" };

  it.each([
    ["the station answered through the channel", joined, workerAnswer({ channel: "ok" }), { kind: "ok" }],
    ["the station refused this browser's key", joined, workerAnswer({ channel: "key_refused", channel_error: "refused" }),
      { kind: "blocked", reason: "key-removed", detail: "refused" }],
    ["the station's key is not the remembered one", joined, workerAnswer({ channel: "server_key_mismatch", channel_error: "server identity mismatch" }),
      { kind: "blocked", reason: "server-key-changed", detail: "server identity mismatch" }],
    ["the channel cannot be reached", joined, workerAnswer({ channel: "unreachable", channel_error: "websocket: 503" }),
      { kind: "blocked", reason: "unreachable", detail: "websocket: 503" }],
    ["a worker that did not open the channel at all", joined, workerAnswer({}),
      { kind: "blocked", reason: "unreachable", detail: "" }],
    ["the channel client did not start", joined, workerAnswer({ layer_ready: false, last_error: "no wasm" }),
      { kind: "blocked", reason: "layer-failed", detail: "no wasm" }],
    ["the worker finds no join record while this page has one", joined, workerAnswer({ joined: false, layer_ready: false }),
      { kind: "blocked", reason: "layer-failed", detail: "the channel worker found no join record for this browser, although this page has one" }],
    ["the worker did not start and recorded no error", joined, workerAnswer({ layer_ready: false }),
      { kind: "blocked", reason: "layer-failed", detail: "the channel worker did not start and recorded no error" }],
    ["the worker cannot read the join record: its read error, not an older one", joined,
      workerAnswer({ joined: false, layer_ready: false, last_error: "older failure", record_error: "reading this browser's channel record failed: UnknownError" }),
      { kind: "blocked", reason: "layer-failed", detail: "reading this browser's channel record failed: UnknownError" }],
    ["the worker finds no join record but has an older error", joined, workerAnswer({ joined: false, layer_ready: false, last_error: "older failure" }),
      { kind: "blocked", reason: "layer-failed", detail: "the channel worker found no join record for this browser, although this page has one" }],
    ["a worker already running loses the join record", joined, workerAnswer({ joined: false, layer_ready: true }),
      { kind: "blocked", reason: "layer-failed", detail: "the channel worker found no join record for this browser, although this page has one" }],
    ["the network's SPA shell answered instead of a worker", joined, new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } }),
      { kind: "blocked", reason: "no-control", detail: "" }],
  ])("%s", async (_what, record, probe, want) => {
    setUp(record, probe);
    expect(await startChannelGuard()).toEqual(want);
  });

  it("once the console may load, the worker holds the credential and attachment URLs carry none", async () => {
    setUp(joined, workerAnswer({ channel: "ok" }));
    expect(authedAttachmentUrl("/api/chat/attachment/at-1")).toBe("/api/chat/attachment/at-1?token=owner-token");
    await startChannelGuard();
    expect(posted).toEqual([{ type: "ping", credential: "owner-token" }]);
    expect(authedAttachmentUrl("/api/chat/attachment/at-1?token=stale#x")).toBe("/api/chat/attachment/at-1?oc_auth=worker");
  });
});

describe("a record the worker cannot read, as in a Safari tab: the page hands the key to the worker", () => {
  const realLocation = window.location;
  const RECORD = { publicSpki: new Uint8Array([1]), serverSpki: new Uint8Array([2]), serverFingerprint: "3f9a1c7e5b2d4a6f", keyId: "k1", label: "Safari on iOS", joinedAt: 1 };
  let idb: ReturnType<typeof fakeIndexedDb>;
  let posted: string[];
  let probes: number;
  let reload: ReturnType<typeof vi.fn>;

  function workerReads(key: string): Promise<Record<string, unknown> | undefined> {
    return new Promise((resolve) => {
      const open = idb.asContext("worker").open() as { result?: IDBDatabase; onsuccess?: () => void };
      open.onsuccess = () => {
        const tx = open.result!.transaction("kv");
        const req = tx.objectStore("kv").get(key);
        tx.oncomplete = () => resolve(req.result as Record<string, unknown> | undefined);
      };
    });
  }

  /** `keeps`: whether the worker stores the key it is handed, as public/sw.js does. */
  async function setUp(record: Record<string, unknown>, { keeps = true, recordError = null as string | null } = {}) {
    idb = fakeIndexedDb({ browser: record });
    idb.keysStayWithWriter = true;
    vi.stubGlobal("indexedDB", idb);
    probes = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        probes++;
        const rec = await workerReads("browser");
        const key = await workerReads("browser-key");
        // As public/sw.js: the held key counts only for the record's public key.
        const keyOfRecord = !!rec && [...((key?.publicSpki as Uint8Array) ?? [])].join() === [...(rec.publicSpki as Uint8Array)].join();
        const joined = !recordError && !!rec && !!(rec.privateKey ?? (keyOfRecord ? key?.privateKey : undefined));
        return new Response(
          JSON.stringify({ joined, layer_ready: joined, channel: joined ? "ok" : null, last_error: null, record_error: recordError }),
          { headers: { "X-OC-Channel-Probe": "1" } },
        );
      }),
    );
    posted = [];
    const worker = {
      postMessage: (m: { type?: string; privateKey?: unknown; publicSpki?: unknown }, ports?: MessagePort[]) => {
        posted.push(m.type ?? "");
        if (m.type === "store-key" && keeps) {
          idb.data.set("browser-key", { privateKey: m.privateKey, publicSpki: m.publicSpki });
          idb.writers.set("browser-key", "worker");
        }
        ports?.[0]?.postMessage({ ok: true });
      },
    };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { controller: worker, ready: Promise.resolve({ active: worker }), register: vi.fn().mockResolvedValue({}), addEventListener: vi.fn() },
    });
    reload = vi.fn();
    Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
    localStorage.setItem("oc_token", "owner-token");
  }
  async function pageKey() {
    return ((await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"])) as CryptoKeyPair).privateKey;
  }
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    Object.defineProperty(window, "location", { configurable: true, value: realLocation });
    localStorage.clear();
    setCredentialRoute("direct");
  });

  it("the worker keeps it: the console loads, and the record is written again without the key", async () => {
    const key = await pageKey();
    await setUp({ ...RECORD, privateKey: key });
    expect(await startChannelGuard()).toEqual({ kind: "ok" });
    expect({
      posted,
      probes,
      record: idb.data.get("browser"),
      kept: idb.data.get("browser-key"),
      reloads: reload.mock.calls.length,
    }).toEqual({
      posted: ["store-key", "reload-key", "ping"],
      probes: 2,
      record: RECORD,
      kept: { privateKey: key, publicSpki: new Uint8Array([1]) },
      reloads: 0,
    });
  });

  it("the worker still finds nothing after that: the blocked page with the reason, handed over once, no reload", async () => {
    await setUp({ ...RECORD, privateKey: await pageKey() }, { keeps: false });
    expect(await startChannelGuard()).toEqual({
      kind: "blocked",
      reason: "layer-failed",
      detail: "the channel worker found no join record for this browser, although this page has one",
    });
    expect({ posted, probes, reloads: reload.mock.calls.length }).toEqual({ posted: ["store-key", "reload-key"], probes: 2, reloads: 0 });
  });

  it("the worker cannot read the record: its read error blocks, and nothing is handed over", async () => {
    await setUp({ ...RECORD, privateKey: await pageKey() }, { recordError: "reading this browser's channel record failed: UnknownError" });
    expect(await startChannelGuard()).toEqual({
      kind: "blocked",
      reason: "layer-failed",
      detail: "reading this browser's channel record failed: UnknownError",
    });
    expect({ posted, probes }).toEqual({ posted: [], probes: 1 });
  });

  it("the page's record has no key to hand over: the blocked page, nothing handed over", async () => {
    await setUp(RECORD);
    expect(await startChannelGuard()).toEqual({
      kind: "blocked",
      reason: "layer-failed",
      detail: "the channel worker found no join record for this browser, although this page has one",
    });
    expect({ posted, probes }).toEqual({ posted: [], probes: 1 });
  });

  it("two tabs loading at once both ask the worker before either hands the key over: one hands it over, and both load", async () => {
    const key = await pageKey();
    await setUp({ ...RECORD, privateKey: key });
    const answer = globalThis.fetch;
    let asked = 0;
    let bothAsked!: () => void;
    const both = new Promise<void>((resolve) => (bothAsked = resolve));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (...args: Parameters<typeof fetch>) => {
        if (++asked <= 2) {
          if (asked === 2) bothAsked();
          await both;
        }
        return answer(...args);
      }),
    );
    let tail: Promise<unknown> = Promise.resolve();
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: (_name: string, run: () => Promise<unknown>) => {
          const next = tail.then(run);
          tail = next.catch(() => undefined);
          return next;
        },
      },
    });
    try {
      vi.resetModules();
      const tabA = await import("./browserChannel");
      vi.resetModules();
      const tabB = await import("./browserChannel");
      expect(await Promise.all([tabA.startChannelGuard(), tabB.startChannelGuard()])).toEqual([{ kind: "ok" }, { kind: "ok" }]);
      expect({
        handedOver: posted.filter((m) => m === "store-key").length,
        probes,
        record: idb.data.get("browser"),
        keptIsTheKey: (idb.data.get("browser-key") as { privateKey?: CryptoKey } | undefined)?.privateKey === key,
        reloads: reload.mock.calls.length,
      }).toEqual({ handedOver: 1, probes: 4, record: RECORD, keptIsTheKey: true, reloads: 0 });
    } finally {
      delete (navigator as unknown as Record<string, unknown>).locks;
    }
  });

  it("a worker that reads the record with the key in it (another browser, or the home-screen app): nothing is moved", async () => {
    const key = await pageKey();
    await setUp({ ...RECORD, privateKey: key });
    idb.keysStayWithWriter = false;
    expect(await startChannelGuard()).toEqual({ kind: "ok" });
    expect({ posted, record: idb.data.get("browser"), kept: idb.data.has("browser-key") }).toEqual({
      posted: ["ping"],
      record: { ...RECORD, privateKey: key },
      kept: false,
    });
  });
});

describe("a direct request refused because the station only accepts the channel", () => {
  const realLocation = window.location;
  let reload: ReturnType<typeof vi.fn>;
  let idb: ReturnType<typeof fakeIndexedDb>;

  // A page load: the guard runs first, as main.tsx does.
  async function loadPage(record: Record<string, unknown> | null) {
    idb = fakeIndexedDb(record ? { browser: record } : {});
    vi.stubGlobal("indexedDB", idb);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ joined: true, layer_ready: true, channel: "ok", last_error: null }), {
          headers: { "X-OC-Channel-Probe": "1" },
        }),
      ),
    );
    const worker = { postMessage: vi.fn() };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { controller: worker, ready: Promise.resolve({ active: worker }), register: vi.fn().mockResolvedValue({}), addEventListener: vi.fn() },
    });
    reload = vi.fn();
    Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
    expect(await startChannelGuard()).toEqual({ kind: "ok" });
  }

  beforeEach(() => sessionStorage.clear());
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    Object.defineProperty(window, "location", { configurable: true, value: realLocation });
    sessionStorage.clear();
    setCredentialRoute("direct");
  });

  it("a browser that has not joined: the join page, no reload", async () => {
    await loadPage(null);
    expect(await resolveChannelRequired()).toEqual({ kind: "blocked", reason: "enforce-not-joined", detail: "" });
    expect(reload).not.toHaveBeenCalled();
  });

  it("a browser with a join record (its own join just turned enforce mode on): reloads once instead of the join page", async () => {
    await loadPage({ keyId: "k1" });
    expect(await resolveChannelRequired()).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("refused again on the page that reload opened: the no-control page, no second reload", async () => {
    await loadPage({ keyId: "k1" });
    await resolveChannelRequired();
    await loadPage({ keyId: "k1" });
    expect(await resolveChannelRequired()).toEqual({ kind: "blocked", reason: "no-control", detail: "" });
    expect(reload).not.toHaveBeenCalled();
  });

  it("a later page load that did not come from that reload may reload once again", async () => {
    await loadPage({ keyId: "k1" });
    await resolveChannelRequired();
    await loadPage({ keyId: "k1" });
    await loadPage({ keyId: "k1" });
    expect(await resolveChannelRequired()).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("several refusals at once reload once", async () => {
    await loadPage({ keyId: "k1" });
    await Promise.all([resolveChannelRequired(), resolveChannelRequired(), resolveChannelRequired()]);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a refusal while this browser's join holds the lock waits for its record: a reload, not the join page", async () => {
    await loadPage(null);
    let tail: Promise<unknown> = Promise.resolve();
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: (_name: string, run: () => Promise<unknown>) => {
          const next = tail.then(run);
          tail = next.catch(() => undefined);
          return next;
        },
      },
    });
    let finishJoin!: () => void;
    void (navigator as Navigator & { locks: LockManager }).locks.request(
      "oc-channel-join",
      () => new Promise<void>((resolve) => (finishJoin = resolve)),
    );
    const got = resolveChannelRequired();
    await new Promise((r) => setTimeout(r, 0));
    idb.data.set("browser", { keyId: "k1" });
    finishJoin();
    expect(await got).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
    delete (navigator as unknown as Record<string, unknown>).locks;
  });

  it("session storage that refuses the reload flag: the no-control page, no reload", async () => {
    await loadPage({ keyId: "k1" });
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      removeItem: () => undefined,
      setItem: () => {
        throw new DOMException("quota", "QuotaExceededError");
      },
    });
    expect(await resolveChannelRequired()).toEqual({ kind: "blocked", reason: "no-control", detail: "" });
    expect(reload).not.toHaveBeenCalled();
  });

  it("the record cannot be read: the channel-cannot-start page, never the join page", async () => {
    await loadPage({ keyId: "k1" });
    idb.failOpen = true;
    const got = await resolveChannelRequired();
    expect(got).toMatchObject({ kind: "blocked", reason: "layer-failed" });
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("a joined browser's answer that did not come through the worker", () => {
  const realLocation = window.location;
  let reload: ReturnType<typeof vi.fn>;
  let fetchMock: ReturnType<typeof vi.fn>;
  let shown: (ChannelGuardResult | null)[];
  let unsubscribe: () => void;
  let idb: ReturnType<typeof fakeIndexedDb>;

  // A joined browser's page, before its guard runs; a worker that does not
  // control it ignores the guard's claim.
  function openPage({ controlled }: { controlled: boolean }) {
    idb = fakeIndexedDb({ browser: { keyId: "k1" } });
    vi.stubGlobal("indexedDB", idb);
    fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ joined: true, layer_ready: true, channel: "ok", last_error: null }), {
        headers: { "Content-Type": "application/json", "X-OC-Channel-Probe": "1" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const worker = { postMessage: vi.fn() };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        controller: controlled ? worker : null,
        ready: Promise.resolve({ active: worker }),
        register: vi.fn().mockResolvedValue({}),
        addEventListener: vi.fn(),
      },
    });
    reload = vi.fn();
    Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
  }

  // A page load: the guard runs first, then the console subscribes as main.tsx does.
  async function loadPage() {
    openPage({ controlled: true });
    expect(await startChannelGuard()).toEqual({ kind: "ok" });
    unsubscribe?.();
    const offRequired = subscribeChannelRequired((joinedKnown) => {
      void resolveChannelRequired(joinedKnown).then((next) => shown.push(next));
    });
    const offBroken = subscribeChannelBroken((reason, detail) => shown.push({ kind: "blocked", reason, detail }));
    unsubscribe = () => {
      offRequired();
      offBroken();
    };
  }

  const credentialedSent = () =>
    (fetchMock.mock.calls as unknown as [Request][]).filter(([r]) => r instanceof Request && r.headers.has("Authorization")).length;

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.setItem("oc_token", "owner-token");
    shown = [];
  });
  afterEach(() => {
    unsubscribe();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    delete (navigator as unknown as Record<string, unknown>).locks;
    Object.defineProperty(window, "location", { configurable: true, value: realLocation });
    sessionStorage.clear();
    localStorage.clear();
    setCredentialRoute("direct");
  });

  it.each([
    ["an answer", 200],
    ["a refusal", 403],
  ])("%s without the worker's header: holds every later credentialed request and reloads once", async (_what, status) => {
    await loadPage();
    fetchMock.mockImplementationOnce(async () => new Response("{}", { status, headers: { "Content-Type": "application/json" } }));
    await client.GET("/api/settings").catch(() => undefined);
    const held = client.GET("/api/members").catch(() => undefined);
    await vi.waitFor(() => expect(shown).toEqual([null]));
    expect(credentialRoute()).toBe("pending");
    expect(reload).toHaveBeenCalledTimes(1);
    expect(credentialedSent()).toBe(1);
    setCredentialRoute("none");
    await held;
  });

  it("again on the page that reload opened: the no-control page, no second reload", async () => {
    await loadPage();
    await client.GET("/api/settings");
    await vi.waitFor(() => expect(shown).toEqual([null]));
    await loadPage();
    await client.GET("/api/settings");
    await vi.waitFor(() => expect(shown).toEqual([null, { kind: "blocked", reason: "no-control", detail: "" }]));
    expect(reload).not.toHaveBeenCalled();
  });

  it("again on a page that the guard reloaded for control after that reload: the no-control page, no further reload", async () => {
    await loadPage();
    await client.GET("/api/settings");
    await vi.waitFor(() => expect(shown).toEqual([null]));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    openPage({ controlled: false });
    void startChannelGuard();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reload).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    await loadPage();
    await client.GET("/api/settings");
    await vi.waitFor(() => expect(shown).toEqual([null, { kind: "blocked", reason: "no-control", detail: "" }]));
    expect(reload).not.toHaveBeenCalled();
  });

  it("this browser was removed from the channel in another tab: back to direct, the held request goes out, nothing shown, no reload", async () => {
    await loadPage();
    let joinLockFree!: () => void;
    const lockTaken = new Promise<void>((resolve) => (joinLockFree = resolve));
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: { request: (_name: string, run: () => Promise<unknown>) => lockTaken.then(run) },
    });
    idb.data.delete("browser");
    await client.GET("/api/settings");
    const afterwards = client.GET("/api/members");
    await new Promise((r) => setTimeout(r, 0));
    expect({ route: credentialRoute(), sent: credentialedSent() }).toEqual({ route: "pending", sent: 1 });
    joinLockFree();
    await afterwards;
    expect({ route: credentialRoute(), sent: credentialedSent(), shown, reloads: reload.mock.calls.length }).toEqual({
      route: "direct",
      sent: 2,
      shown: [],
      reloads: 0,
    });
  });

  it("this tab left the channel itself meanwhile: it stays without credentials, nothing shown, no reload", async () => {
    await loadPage();
    let joinLockFree!: () => void;
    const lockTaken = new Promise<void>((resolve) => (joinLockFree = resolve));
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: { request: (_name: string, run: () => Promise<unknown>) => lockTaken.then(run) },
    });
    await client.GET("/api/settings");
    void forgetThisBrowser();
    await new Promise((r) => setTimeout(r, 0));
    joinLockFree();
    await new Promise((r) => setTimeout(r, 0));
    expect({ route: credentialRoute(), sent: credentialedSent(), shown, reloads: reload.mock.calls.length }).toEqual({
      route: "none",
      sent: 1,
      shown: [],
      reloads: 0,
    });
  });

  it("the record is removed in another tab after it was read: still the one reload, never the join page", async () => {
    await loadPage();
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: async (_name: string, run: () => Promise<unknown>) => {
          const read = await run();
          idb.data.delete("browser");
          return read;
        },
      },
    });
    await client.GET("/api/settings");
    await vi.waitFor(() => expect(shown).toEqual([null]));
    expect({ route: credentialRoute(), reloads: reload.mock.calls.length }).toEqual({ route: "pending", reloads: 1 });
    setCredentialRoute("none");
  });

  it("the record cannot be read then: the channel-cannot-start page, nothing more sent, no reload", async () => {
    await loadPage();
    idb.failOpen = true;
    await client.GET("/api/settings");
    void client.GET("/api/members").catch(() => undefined);
    await vi.waitFor(() => expect(shown).toHaveLength(1));
    expect({ route: credentialRoute(), sent: credentialedSent(), shown, reloads: reload.mock.calls.length }).toEqual({
      route: "pending",
      sent: 1,
      shown: [{ kind: "blocked", reason: "layer-failed", detail: "reading this browser's channel record failed: Error: storage unavailable" }],
      reloads: 0,
    });
    setCredentialRoute("none");
  });

  it("a write still unanswered: reloads only once it is answered", async () => {
    await loadPage();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const answered = trackWriteInFlight();
    await client.GET("/api/settings");
    await vi.advanceTimersByTimeAsync(5000);
    expect(reload).not.toHaveBeenCalled();
    answered();
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it("a browser that has not joined: nothing is held and nothing reloads", async () => {
    await loadPage();
    setCredentialRoute("direct");
    await client.GET("/api/settings");
    await client.GET("/api/members");
    await new Promise((r) => setTimeout(r, 0));
    expect({ route: credentialRoute(), sent: credentialedSent(), shown, reloads: reload.mock.calls.length }).toEqual({
      route: "direct",
      sent: 2,
      shown: [],
      reloads: 0,
    });
  });
});

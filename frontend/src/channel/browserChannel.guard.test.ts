import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api", () => ({ USE_MOCK: false, api: {} }));

import { pageSaysChannelOnly, startChannelGuard } from "./browserChannel";
import { setCredentialViaWorker } from "./channelCredential";
import { authedAttachmentUrl } from "../api/http";
import { fakeIndexedDb } from "../test/fakeIndexedDb";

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

// IndexedDB holding a joined browser's record.
function joinedIndexedDb() {
  const db = {
    transaction: () => {
      const tx: Record<string, unknown> = {
        objectStore: () => ({
          get: () => {
            queueMicrotask(() => (tx.oncomplete as () => void)());
            return { result: { keyId: "k1", pending: false } };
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
    setCredentialViaWorker(false);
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
    ["the network's SPA shell answered instead of a worker", joined, new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } }),
      { kind: "blocked", reason: "no-control", detail: "" }],
    ["joined by password and still waiting for approval", { ...joined, pending: true, confirmationCode: "4821" }, workerAnswer({ channel: "ok" }),
      { kind: "blocked", reason: "join-pending", detail: "4821" }],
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

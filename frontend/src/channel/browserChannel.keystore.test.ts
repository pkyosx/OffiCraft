import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { registerBrowserChannelKey } = vi.hoisted(() => ({ registerBrowserChannelKey: vi.fn() }));
vi.mock("../api", () => ({ USE_MOCK: false, api: { registerBrowserChannelKey } }));
vi.mock("../api/auth", () => ({ AUTH_LOGIN_EVENT: "oc-login", hasToken: () => true }));
vi.mock("../api/http", () => ({ restartSseDownlink: vi.fn() }));

import { browserChannelState, ChannelKeyStoreError, joinThisBrowser } from "./browserChannel";
import { passwordJoin } from "./passwordJoin";

// IndexedDB that opens and reads (no record) but refuses to store a CryptoKey,
// as WebKit did: put() throws DataCloneError synchronously.
function indexedDbRefusingKeys() {
  const db = {
    transaction: () => {
      const tx: Record<string, unknown> = {
        objectStore: () => ({
          get: () => {
            queueMicrotask(() => (tx.oncomplete as () => void)());
            return { result: undefined };
          },
          put: () => {
            throw new DOMException("The object can not be cloned.", "DataCloneError");
          },
          delete: () => {
            queueMicrotask(() => (tx.oncomplete as () => void)());
            return { result: undefined };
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

describe("a browser that cannot store its channel key sends nothing to the server", () => {
  let workerPost: ReturnType<typeof vi.fn>;
  let fetchSpy: ReturnType<typeof vi.fn>;
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    registerBrowserChannelKey.mockReset();
    vi.stubGlobal("indexedDB", indexedDbRefusingKeys());
    workerPost = vi.fn((msg: { type?: string }, ports?: MessagePort[]) => {
      if (msg.type === "status") ports?.[0]?.postMessage({ joined: false, layer_ready: false });
    });
    const worker = { postMessage: workerPost };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        controller: worker,
        ready: Promise.resolve({ active: worker }),
        addEventListener: vi.fn(),
      },
    });
    // Only the worker's own probe answers; any other request would be a call to the server.
    fetchSpy = vi.fn(async () => new Response(JSON.stringify({ joined: false, layer_ready: false, last_error: null }), {
      headers: { "X-OC-Channel-Probe": "1" },
    }));
    vi.stubGlobal("fetch", fetchSpy);
    consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    consoleError.mockRestore();
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  });

  it("automatic join: no key registration; the state names the storage failure", async () => {
    await joinThisBrowser();
    expect(registerBrowserChannelKey).not.toHaveBeenCalled();
    for (const call of fetchSpy.mock.calls) expect(String(call[0])).toBe("/__channel/probe");
    expect(consoleError).toHaveBeenCalled();
    const st = await browserChannelState();
    expect(st).toMatchObject({ state: "not-joined", reason: "key-store" });
    expect(st.state === "not-joined" && st.detail).toContain("DataCloneError");
  });

  it("password join: the worker is never asked to join, so no key is registered for it", async () => {
    const err = await passwordJoin("pw", "", "Safari on macOS").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChannelKeyStoreError);
    expect((err as Error).message).toContain("The object can not be cloned.");
    expect(workerPost.mock.calls.some(([m]) => (m as { type?: string }).type === "password-join")).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalled();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeIndexedDb } from "../test/fakeIndexedDb";
import { loadWorker, type Harness } from "../test/channelWorker";

const { registerBrowserChannelKey } = vi.hoisted(() => ({ registerBrowserChannelKey: vi.fn() }));
vi.mock("../api", () => ({ USE_MOCK: false, api: { registerBrowserChannelKey } }));
vi.mock("../api/auth", () => ({ AUTH_LOGIN_EVENT: "oc-login", hasToken: () => true }));
vi.mock("../api/http", () => ({ restartSseDownlink: vi.fn() }));

import { browserChannelState, ChannelKeyStoreError, joinThisBrowser } from "./browserChannel";
import { passwordJoin } from "./passwordJoin";

// Storage that refuses to store a CryptoKey, as WebKit did: put() throws
// DataCloneError synchronously. The worker (public/sw.js) makes the key.
describe("a browser that cannot store its channel key sends nothing to the server", () => {
  let sw: Harness;
  let fetchSpy: ReturnType<typeof vi.fn>;
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    registerBrowserChannelKey.mockReset();
    const idb = fakeIndexedDb();
    idb.refuseKeys = true;
    vi.stubGlobal("indexedDB", idb);
    sw = loadWorker({ stored: idb });
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { controller: sw.controller, ready: Promise.resolve({ active: sw.controller }), addEventListener: vi.fn() },
    });
    // Only the worker's own probe answers; any other request would be a call to the server.
    fetchSpy = vi.fn(async (url: RequestInfo | URL) => (await sw.request(String(url))) as Response);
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
    expect(await browserChannelState()).toEqual({
      state: "not-joined",
      reason: "key-store",
      detail: "DataCloneError: The object can not be cloned.",
    });
  });

  it("password join: the worker is never asked to join, so no key is registered for it", async () => {
    const err = await passwordJoin("pw", "", "Safari on macOS").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChannelKeyStoreError);
    expect({ message: (err as Error).message, cannotKeepKeys: (err as ChannelKeyStoreError).cannotKeepKeys }).toEqual({
      message: "DataCloneError: The object can not be cloned.",
      cannotKeepKeys: true,
    });
    expect(sw.posted.map((m) => m.type)).toEqual(["generate-key"]);
    expect(sw.programs).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalled();
  });
});

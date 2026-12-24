// A new station whose first browser joined before everything had moved: the
// status reads are what make this browser present its key again.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ChannelStatusView } from "../types";
import { fakeIndexedDb } from "../test/fakeIndexedDb";
import { mockApiError } from "../api/errorCodes";

const { getChannelStatus, registerBrowserChannelKey } = vi.hoisted(() => ({
  getChannelStatus: vi.fn(),
  registerBrowserChannelKey: vi.fn(),
}));
vi.mock("../api", () => ({ USE_MOCK: false, api: { getChannelStatus, registerBrowserChannelKey } }));
vi.mock("../api/auth", () => ({ AUTH_LOGIN_EVENT: "oc-login", hasToken: () => true, ownerToken: () => "owner-token" }));
vi.mock("../api/http", () => ({ restartSseDownlink: vi.fn() }));

import { browserChannelState } from "../channel/browserChannel";
import { refreshChannelStatus, resetChannelStatusForTest, useChannelStatus } from "./useChannelStatus";

const SPKI = new Uint8Array([48, 42, 7]);
const READY: ChannelStatusView = {
  enforce: false,
  channelAvailable: true,
  migrationComplete: true,
  unmigratedMachines: [],
  unmigratedMembers: [],
  machines: {},
  legacyMemberIds: [],
  autoEnforcePending: true,
  consolePage: null,
};

let workerJoined: boolean;

beforeEach(() => {
  resetChannelStatusForTest();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-14T09:00:00Z"));
  workerJoined = true;
  getChannelStatus.mockReset().mockResolvedValue({ ...READY });
  registerBrowserChannelKey.mockReset().mockResolvedValue({ keyId: "ck-1", serverPublicKey: "", serverFingerprint: "", status: "active" });
  vi.stubGlobal("indexedDB", fakeIndexedDb({ browser: { keyId: "ck-1", publicSpki: SPKI, label: "Firefox on macOS" } }));
  const worker = {
    postMessage: (msg: { type?: string }, ports?: MessagePort[]) => {
      if (msg.type === "status") ports?.[0]?.postMessage({ joined: workerJoined, layer_ready: workerJoined, via_channel: 1 });
      else ports?.[0]?.postMessage({ ok: true });
    },
  };
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { controller: worker, ready: Promise.resolve({ active: worker }), addEventListener: vi.fn() },
  });
});
afterEach(async () => {
  vi.useRealTimers();
  // A read may have left a question to the worker open; its answer must not
  // arrive after the simulated browser is gone. This one is answered after it.
  await browserChannelState();
  vi.unstubAllGlobals();
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  resetChannelStatusForTest();
});

// Lets the read and anything it set off settle.
async function read() {
  await refreshChannelStatus();
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
}

describe("presenting this browser's key again for a new station's enforce mode", () => {
  it("once the status says it can, this joined browser presents the key it registered, and reads the status again", async () => {
    getChannelStatus.mockResolvedValueOnce({ ...READY, migrationComplete: false }).mockResolvedValueOnce({ ...READY });
    await read();
    expect(registerBrowserChannelKey).not.toHaveBeenCalled();
    getChannelStatus.mockResolvedValue({ ...READY, enforce: true, autoEnforcePending: false });
    await read();
    await waitFor(() => expect(registerBrowserChannelKey).toHaveBeenCalledTimes(1));
    expect(registerBrowserChannelKey).toHaveBeenCalledWith(btoa(String.fromCharCode(...SPKI)), "Firefox on macOS");
    await waitFor(() => expect(getChannelStatus).toHaveBeenCalledTimes(3));
  });

  it.each([
    ["enforce mode is on", { ...READY, enforce: true }],
    ["nothing is pending", { ...READY, autoEnforcePending: false }],
    ["the channel is not available", { ...READY, channelAvailable: false }],
  ])("nothing is sent when %s", async (_what, st) => {
    getChannelStatus.mockResolvedValue(st);
    await read();
    expect(registerBrowserChannelKey).not.toHaveBeenCalled();
  });

  it("a browser whose requests do not go through the channel sends nothing", async () => {
    workerJoined = false;
    await read();
    expect(registerBrowserChannelKey).not.toHaveBeenCalled();
  });

  it("a browser that has not joined sends nothing", async () => {
    vi.stubGlobal("indexedDB", fakeIndexedDb());
    await read();
    expect(registerBrowserChannelKey).not.toHaveBeenCalled();
  });

  it("a read before this browser joined does not hold back the one when its join completes", async () => {
    vi.stubGlobal("indexedDB", fakeIndexedDb());
    await read();
    expect(registerBrowserChannelKey).not.toHaveBeenCalled();
    vi.stubGlobal("indexedDB", fakeIndexedDb({ browser: { keyId: "ck-1", publicSpki: SPKI, label: "Firefox on macOS" } }));
    vi.setSystemTime(new Date("2026-12-14T09:00:05Z"));
    await read();
    expect(registerBrowserChannelKey).toHaveBeenCalledTimes(1);
  });

  it("an answer that did not turn it on is tried again on a read a minute later, not on every read", async () => {
    await read();
    expect(registerBrowserChannelKey).toHaveBeenCalledTimes(1);
    await read();
    vi.setSystemTime(new Date("2026-12-14T09:00:30Z"));
    await read();
    expect(registerBrowserChannelKey).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date("2026-12-14T09:01:01Z"));
    await read();
    expect(registerBrowserChannelKey).toHaveBeenCalledTimes(2);
  });

  it("after a refusal it waits until the status has changed", async () => {
    registerBrowserChannelKey.mockRejectedValueOnce(
      mockApiError("http 409 for POST /api/channel/browser-key", 409, "this key was revoked"),
    );
    await read();
    expect(registerBrowserChannelKey).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date("2026-12-14T09:05:00Z"));
    await read();
    expect(registerBrowserChannelKey).toHaveBeenCalledTimes(1);
    getChannelStatus.mockResolvedValueOnce({ ...READY, migrationComplete: false });
    await read();
    await read();
    expect(registerBrowserChannelKey).toHaveBeenCalledTimes(2);
  });

  it("waits for a join holding the join lock in any tab before it sends", async () => {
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
      let finishJoin!: () => void;
      void (navigator as Navigator & { locks: LockManager }).locks.request(
        "oc-channel-join",
        () => new Promise<void>((resolve) => (finishJoin = resolve)),
      );
      await read();
      expect(registerBrowserChannelKey).not.toHaveBeenCalled();
      finishJoin();
      await waitFor(() => expect(registerBrowserChannelKey).toHaveBeenCalledTimes(1));
    } finally {
      delete (navigator as unknown as Record<string, unknown>).locks;
    }
  });

  it.each([
    ["a server error", mockApiError("http 500 for POST /api/channel/browser-key", 500, "")],
    ["a 429", mockApiError("http 429 for POST /api/channel/browser-key", 429, "")],
    ["a dropped connection", new TypeError("Failed to fetch")],
  ])("after %s it tries again a minute later, with the status unchanged", async (_what, err) => {
    registerBrowserChannelKey.mockRejectedValueOnce(err);
    await read();
    expect(registerBrowserChannelKey).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date("2026-12-14T09:00:30Z"));
    await read();
    expect(registerBrowserChannelKey).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date("2026-12-14T09:01:01Z"));
    await read();
    expect(registerBrowserChannelKey).toHaveBeenCalledTimes(2);
  });
});

describe("the status poll while the page is hidden", () => {
  const setHidden = (hidden: boolean) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: hidden ? "hidden" : "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  afterEach(() => setHidden(false));

  it("goes on while a new station's enforce mode still waits on this browser, and stops once it is on", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-14T09:00:00Z") });
    // Nothing is presented, so every read here is a poll.
    workerJoined = false;
    const { unmount } = renderHook(() => useChannelStatus());
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(getChannelStatus).toHaveBeenCalledTimes(1);

    act(() => setHidden(true));
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(getChannelStatus).toHaveBeenCalledTimes(3);

    getChannelStatus.mockResolvedValue({ ...READY, enforce: true, autoEnforcePending: false });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(getChannelStatus).toHaveBeenCalledTimes(4);
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(getChannelStatus).toHaveBeenCalledTimes(4);
    unmount();
  });

  it("starts on a page mounted hidden once the first read says enforce mode waits on this browser", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-14T09:00:00Z") });
    workerJoined = false;
    setHidden(true);
    const { unmount } = renderHook(() => useChannelStatus());
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(getChannelStatus).toHaveBeenCalledTimes(2);
    unmount();
  });

  it("goes on when the page is hidden before everything has moved, so the move completing in the background turns enforce mode on", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-14T09:00:00Z") });
    getChannelStatus.mockResolvedValue({ ...READY, migrationComplete: false, unmigratedMachines: ["m-1"] });
    const { unmount } = renderHook(() => useChannelStatus());
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() => setHidden(true));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(getChannelStatus).toHaveBeenCalledTimes(2);
    expect(registerBrowserChannelKey).not.toHaveBeenCalled();

    // The move completes while hidden: the next poll sees it and presents the key.
    getChannelStatus.mockResolvedValue({ ...READY });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(registerBrowserChannelKey).toHaveBeenCalledTimes(1);

    getChannelStatus.mockResolvedValue({ ...READY, enforce: true, autoEnforcePending: false });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    const settled = getChannelStatus.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(getChannelStatus).toHaveBeenCalledTimes(settled);
    unmount();
  });

  it("stops when nothing waits on this browser", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-14T09:00:00Z") });
    getChannelStatus.mockResolvedValue({ ...READY, autoEnforcePending: false });
    const { unmount } = renderHook(() => useChannelStatus());
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() => setHidden(true));
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(getChannelStatus).toHaveBeenCalledTimes(1);
    unmount();
  });
});

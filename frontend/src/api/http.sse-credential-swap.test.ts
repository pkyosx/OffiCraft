// The event stream across the request that turns enforce mode on: every token
// issued before stops verifying, and this session receives a new one. A 401 in
// that window is not a dead session; a 401 after it is.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { httpApi, sseConnectionState, __resetSseDownlinkForTests } from "./http";
import { AUTH_EXPIRED_EVENT } from "./client";
import { TOKEN_KEY } from "./auth";
import { codeForStatus } from "./errorCodes";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener() {}
  close() {
    this.readyState = 2;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  /** The browser gave this connection up for good (a 401 among others). */
  permanentError() {
    this.readyState = 2;
    this.onerror?.();
  }
}

const latest = () => FakeEventSource.instances[FakeEventSource.instances.length - 1];

let probes: number;
let probeAnswer: () => number;
let answerKey: (r: Response) => void;
let expired: number;
const onExpired = () => (expired += 1);

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
const KEY_ANSWER = { key_id: "ck-1", server_public_key: "MCo=", server_fingerprint: "3f", status: "active" };

beforeEach(() => {
  FakeEventSource.instances = [];
  probes = 0;
  probeAnswer = () => 401;
  expired = 0;
  window.addEventListener(AUTH_EXPIRED_EVENT, onExpired);
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn((input: unknown) => {
      if (typeof input === "string" && input.startsWith("/api/events")) {
        probes += 1;
        const status = probeAnswer();
        return Promise.resolve(
          status < 400 ? new Response(": connected\n\n", { status }) : json(status, { error: { code: codeForStatus(status), message: "refused" } }),
        );
      }
      return new Promise<Response>((r) => (answerKey = r));
    }),
  );
  vi.useFakeTimers();
  localStorage.setItem(TOKEN_KEY, "old-token");
});

afterEach(() => {
  __resetSseDownlinkForTests();
  window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

/** Fires the pending reconnect and lets its probe settle. */
async function runRetry(): Promise<void> {
  await vi.runOnlyPendingTimersAsync();
  await vi.runOnlyPendingTimersAsync();
}

async function streamDropsDuringSwap() {
  const off = httpApi.subscribeEvents(() => undefined);
  latest().open();
  const swap = httpApi.registerBrowserChannelKey("c3BraQ==", "Chrome on macOS");
  await vi.advanceTimersByTimeAsync(0);
  latest().permanentError();
  await runRetry();
  return { off, swap };
}

describe("the event stream while enforce mode turns on", () => {
  it("refused while the request that hands over the new token is in flight: no sign-out; it reopens with the new token", async () => {
    const { off, swap } = await streamDropsDuringSwap();
    expect({ refused: probes > 0, expired, streams: FakeEventSource.instances.length }).toEqual({ refused: true, expired: 0, streams: 1 });
    answerKey(json(200, { ...KEY_ANSWER, enforce: true, token: "fresh-token", expires_in: 3600 }));
    await swap;
    probeAnswer = () => 200;
    await runRetry();
    expect({ expired, token: localStorage.getItem(TOKEN_KEY), url: latest().url }).toEqual({
      expired: 0, token: "fresh-token", url: "/api/events?token=fresh-token",
    });
    off();
  });

  it("refused for a token this session replaced while the probe was out: no sign-out; it reopens with the new token", async () => {
    const off = httpApi.subscribeEvents(() => undefined);
    latest().open();
    probeAnswer = () => {
      localStorage.setItem(TOKEN_KEY, "fresh-token");
      return 401;
    };
    latest().permanentError();
    await runRetry();
    expect({ expired, probes, url: latest().url }).toEqual({ expired: 0, probes: 1, url: "/api/events?token=fresh-token" });
    off();
  });

  it("the request brought no new token: the next 401 signs out and the stream stops retrying", async () => {
    const { off, swap } = await streamDropsDuringSwap();
    expect(expired).toBe(0);
    answerKey(json(200, KEY_ANSWER));
    await swap;
    await runRetry();
    expect({ expired, state: sseConnectionState(), token: localStorage.getItem(TOKEN_KEY) }).toEqual({
      expired: 1, state: "unauthorized", token: null,
    });
    const after = probes;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(probes).toBe(after);
    off();
  });
});

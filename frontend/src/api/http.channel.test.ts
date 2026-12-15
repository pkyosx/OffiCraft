// The encrypted channel's adapter methods against a stubbed fetch: what each
// sends, what it keeps from the answer, and the token it swaps in.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { httpApi } from "./http";
import { ApiError } from "./errors";
import { codeForStatus } from "./errorCodes";

let answer: () => Response;
const fetchMock = vi.fn(async () => answer());

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function conflict(message: string): Response {
  return json(409, { error: { code: codeForStatus(409), message } });
}

async function lastRequest(): Promise<{ path: string; method: string; body: string }> {
  const calls = fetchMock.mock.calls as unknown as [Request][];
  const req = calls[calls.length - 1][0];
  return { path: new URL(req.url).pathname, method: req.method, body: await req.clone().text() };
}

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  localStorage.setItem("oc_token", "old-token");
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const KEY_ANSWER = {
  key_id: "ck-1",
  server_public_key: "MCowBQYDK2VwAyEA",
  server_fingerprint: "3f9a",
  status: "active",
};

describe("registerBrowserChannelKey", () => {
  it("a registration that turned enforce mode on brings a token: the session uses it from then on", async () => {
    answer = () => json(200, { ...KEY_ANSWER, enforce: true, token: "fresh-token" });
    const got = await httpApi.registerBrowserChannelKey("c3BraQ==", "Chrome on macOS");
    expect(await lastRequest()).toEqual({
      path: "/api/channel/browser-key",
      method: "POST",
      body: JSON.stringify({ public_key: "c3BraQ==", label: "Chrome on macOS" }),
    });
    expect(got).toEqual({ keyId: "ck-1", serverPublicKey: "MCowBQYDK2VwAyEA", serverFingerprint: "3f9a", status: "active" });
    expect(localStorage.getItem("oc_token")).toBe("fresh-token");
  });

  it("a registration without a token keeps the session's token", async () => {
    answer = () => json(200, KEY_ANSWER);
    await httpApi.registerBrowserChannelKey("c3BraQ==", "Chrome on macOS");
    expect(localStorage.getItem("oc_token")).toBe("old-token");
  });

  it("a refused key (409) rejects with the server's reason and keeps the token", async () => {
    answer = () => conflict("this key cannot be registered for a browser");
    const err = await httpApi.registerBrowserChannelKey("c3BraQ==", "x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(409);
    expect((err as ApiError).serverMessage).toBe("this key cannot be registered for a browser");
    expect(localStorage.getItem("oc_token")).toBe("old-token");
  });
});

describe("enableChannelEnforce", () => {
  it("turning it on swaps in the owner token it answers", async () => {
    answer = () => json(200, { enforce: true, token: "enforce-token" });
    await httpApi.enableChannelEnforce();
    expect(await lastRequest()).toMatchObject({ path: "/api/channel/enforce", method: "POST" });
    expect(localStorage.getItem("oc_token")).toBe("enforce-token");
  });

  it("already on: the answer has no token and the session keeps its own", async () => {
    answer = () => json(200, { enforce: true });
    await httpApi.enableChannelEnforce();
    expect(localStorage.getItem("oc_token")).toBe("old-token");
  });

  it("a 409 rejects with the server's reason and keeps the token", async () => {
    answer = () => conflict("turn enforce mode on from a browser that has joined the encrypted channel");
    const err = await httpApi.enableChannelEnforce().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(409);
    expect((err as ApiError).serverMessage).toBe("turn enforce mode on from a browser that has joined the encrypted channel");
    expect(localStorage.getItem("oc_token")).toBe("old-token");
  });
});

describe("askChannelMigrationAssistant", () => {
  it.each(["sent", "already_sent", "not_needed", "something_new"])("answers the outcome the server named: %s", async (outcome) => {
    answer = () => json(200, { outcome });
    expect(await httpApi.askChannelMigrationAssistant()).toBe(outcome);
    expect(await lastRequest()).toMatchObject({ path: "/api/channel/migration/ask-assistant", method: "POST" });
  });

  it("no assistant on the roster (409) rejects with the server's reason", async () => {
    answer = () => conflict("there is no assistant (mira) on the roster to ask");
    const err = await httpApi.askChannelMigrationAssistant().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(409);
    expect((err as ApiError).serverMessage).toBe("there is no assistant (mira) on the roster to ask");
  });
});

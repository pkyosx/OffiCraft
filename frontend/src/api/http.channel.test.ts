// The encrypted channel's adapter methods against a stubbed fetch: what each
// sends, what it keeps from the answer, and the token it swaps in.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { hasWritesInFlight } from "./client";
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
  it("turning it on sends the password as typed, counts as a write in flight until answered, and swaps in the owner token it answers", async () => {
    let respond!: (r: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (respond = r)));
    const done = httpApi.enableChannelEnforce(" owner password ");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(hasWritesInFlight()).toBe(true);
    respond(json(200, { enforce: true, token: "enforce-token" }));
    await done;
    expect(hasWritesInFlight()).toBe(false);
    expect(fetchMock.mock.calls).toEqual([
      [
        "/api/channel/enforce",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer old-token" },
          body: '{"current_password":" owner password "}',
        },
      ],
    ]);
    expect(localStorage.getItem("oc_token")).toBe("enforce-token");
  });

  it("already on: the answer has no token and the session keeps its own", async () => {
    answer = () => json(200, { enforce: true });
    await httpApi.enableChannelEnforce("owner password");
    expect(localStorage.getItem("oc_token")).toBe("old-token");
  });

  it("a wrong password (401) rejects and does not sign the owner out", async () => {
    const expired = vi.fn();
    window.addEventListener("oc-auth-expired", expired);
    answer = () => json(401, { error: { code: "unauthorized", message: "invalid password" } });
    const err = await httpApi.enableChannelEnforce("wrong").catch((e: unknown) => e);
    window.removeEventListener("oc-auth-expired", expired);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(401);
    expect(localStorage.getItem("oc_token")).toBe("old-token");
    expect(expired).not.toHaveBeenCalled();
    expect(hasWritesInFlight()).toBe(false);
  });

  it("a 409 rejects with the server's reason and keeps the token", async () => {
    answer = () => conflict("turn enforce mode on from a browser that has joined the encrypted channel");
    const err = await httpApi.enableChannelEnforce("owner password").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(409);
    expect((err as ApiError).serverMessage).toBe("turn enforce mode on from a browser that has joined the encrypted channel");
    expect(localStorage.getItem("oc_token")).toBe("old-token");
  });
});

describe("setConsolePage", () => {
  it("sends the switch, and answers what the station stored", async () => {
    answer = () => json(200, { enabled: true, url: "https://pkyosx.github.io/OffiCraft/" });
    expect(await httpApi.setConsolePage(true)).toEqual({ enabled: true, url: "https://pkyosx.github.io/OffiCraft/" });
    expect(await lastRequest()).toEqual({
      path: "/api/channel/console-page",
      method: "POST",
      body: '{"enabled":true}',
    });
  });

  it("a 409 rejects with the station's reason", async () => {
    answer = () => conflict("the console page can be turned on only while enforce mode is on: turn enforce mode on first");
    const err = await httpApi.setConsolePage(true).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(409);
    expect((err as ApiError).serverMessage).toBe("the console page can be turned on only while enforce mode is on: turn enforce mode on first");
  });
});

describe("askDiskCleanupAssistant", () => {
  it.each(["sent", "already_sent", "something_new"])("asks about the named machine and answers the outcome the server named: %s", async (outcome) => {
    answer = () => json(200, { outcome });
    expect(await httpApi.askDiskCleanupAssistant("m-box")).toBe(outcome);
    expect(await lastRequest()).toMatchObject({ path: "/api/machines/m-box/disk-cleanup/ask-assistant", method: "POST" });
  });

  it("a refusal (409) rejects with the server's reason", async () => {
    answer = () => conflict("the machine is offline, so its disk cannot be cleaned up");
    const err = await httpApi.askDiskCleanupAssistant("m-box").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(409);
    expect((err as ApiError).serverMessage).toBe("the machine is offline, so its disk cannot be cleaned up");
  });
});

describe("askLoreCleanupAssistant", () => {
  it.each(["sent", "already_sent", "something_new"])("answers the outcome the server named: %s", async (outcome) => {
    answer = () => json(200, { outcome });
    expect(await httpApi.askLoreCleanupAssistant()).toBe(outcome);
    expect(await lastRequest()).toMatchObject({ path: "/api/lore/cleanup/ask-assistant", method: "POST" });
  });

  it("a refusal (409) rejects with the server's reason", async () => {
    answer = () => conflict("there is no lore to tidy up");
    const err = await httpApi.askLoreCleanupAssistant().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(409);
    expect((err as ApiError).serverMessage).toBe("there is no lore to tidy up");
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

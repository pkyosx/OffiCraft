// Pins the cross-cutting contracts of the openapi-fetch client (client.ts):
//
//   1. auth header — the owner JWT rides every request as `Authorization:
//      Bearer` (onRequest middleware); with NO token the header is absent
//      (honest 401, never fabricated auth).
//   2. the station's own 401 — handleUnauthorizedFor(): the dead token is cleared and
//      `oc-auth-expired` is dispatched (AuthGate bounces to login), and the
//      call STILL rejects (no fake empty state).
//   3. error contract — every non-2xx throws an ApiError (api/errors.ts)
//      carrying the server's unified error envelope
//      `{"error":{"code","message"}}` (docs/design/api-error-envelope.md) as
//      `.status`/`.code`/`.serverMessage`. LOAD-BEARING: SettingsPage's
//      isHttpStatus(e, 409) branches on `.status` to surface
//      「有成員在線上，無法刪除」 on deleteRole. Error.message keeps the
//      historical `http <status> for <METHOD> <path>` format verbatim.
//
// openapi-fetch drives a real `Request` through global fetch, so the stub must
// return a real `new Response(...)` (a plain {ok, json} object breaks inside
// the client) — the same rule http.global-context.test.ts follows.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { client, hasWritesInFlight } from "./client";
import { ApiError } from "./errors";
import { TOKEN_KEY } from "./auth";
import { credentialRoute, setCredentialRoute } from "../channel/channelCredential";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** The unified error envelope exactly as service.errors emits it. */
function errorResponse(status: number, code: string, message: string): Response {
  return jsonResponse({ error: { code, message } }, status);
}

const fetchMock = vi.fn(async () => jsonResponse([]));

function lastRequest(): Request {
  const calls = fetchMock.mock.calls as unknown as [Request][];
  return calls[calls.length - 1][0];
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => jsonResponse([]));
  vi.stubGlobal("fetch", fetchMock);
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("client · auth middleware", () => {
  it("attaches the owner JWT as Authorization: Bearer", async () => {
    localStorage.setItem(TOKEN_KEY, "tok-123");
    await client.GET("/api/members");
    const req = lastRequest();
    expect(req.method).toBe("GET");
    expect(new URL(req.url).pathname).toBe("/api/members");
    expect(req.headers.get("Authorization")).toBe("Bearer tok-123");
  });

  it("sends NO Authorization header without a token (honest 401 path)", async () => {
    await client.GET("/api/members");
    expect(lastRequest().headers.get("Authorization")).toBeNull();
  });

  it("401 clears the token, dispatches oc-auth-expired AND rejects", async () => {
    localStorage.setItem(TOKEN_KEY, "expired-tok");
    const onExpired = vi.fn();
    window.addEventListener("oc-auth-expired", onExpired);
    fetchMock.mockImplementation(async () =>
      errorResponse(401, "unauthorized", "missing credentials")
    );
    await expect(client.GET("/api/members")).rejects.toThrow(
      "http 401 for GET /api/members"
    );
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(onExpired).toHaveBeenCalledTimes(1);
    window.removeEventListener("oc-auth-expired", onExpired);
  });

  it("a 401 page from a proxy in front of the station rejects, and the session stays signed in", async () => {
    localStorage.setItem(TOKEN_KEY, "tok-123");
    const onExpired = vi.fn();
    window.addEventListener("oc-auth-expired", onExpired);
    fetchMock.mockImplementation(async () => new Response("<html>401 Authorization Required</html>", { status: 401 }));
    await expect(client.GET("/api/members")).rejects.toMatchObject({ status: 401, code: "" });
    window.removeEventListener("oc-auth-expired", onExpired);
    expect({ expired: onExpired.mock.calls.length, token: localStorage.getItem(TOKEN_KEY) }).toEqual({ expired: 0, token: "tok-123" });
  });

  describe("an answer on a page the channel's worker carries", () => {
    const flush = () => new Promise((r) => setTimeout(r, 0));
    const answer = (status: number, headers: Record<string, string>) =>
      new Response(JSON.stringify({}), { status, headers: { "Content-Type": "application/json", ...headers } });

    beforeEach(() => {
      localStorage.setItem(TOKEN_KEY, "tok-123");
      setCredentialRoute("worker");
    });
    afterEach(() => setCredentialRoute("direct"));

    it("without the worker's header: the route turns pending and the next credentialed request is not sent", async () => {
      fetchMock.mockImplementation(async () => answer(200, {}));
      await client.GET("/api/members");
      expect(credentialRoute()).toBe("pending");
      const held = client.GET("/api/settings").catch(() => undefined);
      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      setCredentialRoute("none");
      await held;
    });

    it.each([
      ["through the channel", answer(200, { "X-OC-Channel": "1" })],
      ["the worker's own error envelope", answer(502, { "X-OC-Channel": "refused" })],
    ])("%s: the route stays worker", async (_what, res) => {
      fetchMock.mockImplementation(async () => res);
      await client.GET("/api/members").catch(() => undefined);
      expect(credentialRoute()).toBe("worker");
    });

    it("a request that carried no credential: the route stays worker", async () => {
      localStorage.clear();
      fetchMock.mockImplementation(async () => answer(200, {}));
      await client.GET("/api/members");
      expect(credentialRoute()).toBe("worker");
    });

    it("a request that never got an answer: the route stays worker", async () => {
      fetchMock.mockImplementation(async () => {
        throw new TypeError("Failed to fetch");
      });
      await client.GET("/api/members").catch(() => undefined);
      expect(credentialRoute()).toBe("worker");
    });

    it("a request sent direct before the route turned worker: the route stays worker", async () => {
      setCredentialRoute("direct");
      let respond!: (r: Response) => void;
      fetchMock.mockImplementation(() => new Promise<Response>((r) => (respond = r)));
      const call = client.GET("/api/members");
      await flush();
      setCredentialRoute("worker");
      respond(answer(200, {}));
      await call;
      expect(credentialRoute()).toBe("worker");
    });
  });

  it("a browser that has not joined: an answer without the worker's header changes nothing", async () => {
    localStorage.setItem(TOKEN_KEY, "tok-123");
    await client.GET("/api/members");
    await client.GET("/api/settings");
    expect(credentialRoute()).toBe("direct");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("client · non-2xx error contract (unified envelope → ApiError)", () => {
  it("throws an ApiError carrying status/code/serverMessage off the envelope", async () => {
    fetchMock.mockImplementation(async () =>
      errorResponse(409, "conflict", "role 'qa' has online member(s)")
    );
    const err = await client
      .DELETE("/api/roles/{role}", { params: { path: { role: "qa" } } })
      .then(
        () => null,
        (e: unknown) => e
      );
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(409);
    expect((err as ApiError).code).toBe("conflict");
    expect((err as ApiError).serverMessage).toBe("role 'qa' has online member(s)");
    // The historical message format is kept verbatim (logs / legacy matching).
    expect((err as ApiError).message).toBe("http 409 for DELETE /api/roles/qa");
  });

  it("is honest-empty when the body carries no envelope (proxy error page)", async () => {
    fetchMock.mockImplementation(
      async () => new Response("<html>bad gateway</html>", { status: 502 })
    );
    const err = await client.GET("/api/members").then(
      () => null,
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(502);
    expect((err as ApiError).code).toBe("");
    expect((err as ApiError).serverMessage).toBe("");
    expect((err as ApiError).message).toBe("http 502 for GET /api/members");
  });

  it("includes the query string in the thrown path (listChat parity)", async () => {
    fetchMock.mockImplementation(async () =>
      errorResponse(500, "internal_error", "internal server error")
    );
    await expect(
      client.GET("/api/chat", {
        params: { query: { with: "mira", limit: 5 } },
      })
    ).rejects.toThrow("http 500 for GET /api/chat?with=mira&limit=5");
  });
});

describe("hasWritesInFlight", () => {
  it("is true while a write is unanswered and false once it is answered, rejected or fails to send; reads never count", async () => {
    let answer: (r: Response) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (answer = r)));
    const write = client.POST("/api/members/{member_id}/deactivate", {
      params: { path: { member_id: "m-a" } },
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(hasWritesInFlight()).toBe(true);
    answer(jsonResponse({}));
    await write;
    expect(hasWritesInFlight()).toBe(false);

    fetchMock.mockImplementationOnce(async () => errorResponse(409, "conflict", "busy"));
    await client.DELETE("/api/roles/{role}", { params: { path: { role: "qa" } } }).catch(() => {});
    expect(hasWritesInFlight()).toBe(false);

    fetchMock.mockImplementationOnce(async () => {
      throw new TypeError("Failed to fetch");
    });
    await client.DELETE("/api/roles/{role}", { params: { path: { role: "qa" } } }).catch(() => {});
    expect(hasWritesInFlight()).toBe(false);

    let answerRead: (r: Response) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (answerRead = r)));
    const read = client.GET("/api/members");
    await Promise.resolve();
    await Promise.resolve();
    expect(hasWritesInFlight()).toBe(false);
    answerRead(jsonResponse([]));
    await read;
  });
});

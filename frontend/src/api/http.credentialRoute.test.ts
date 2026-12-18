// A browser that has joined the encrypted channel sends no credentialed
// request past the channel's worker, and the moment enforce mode turns on
// (every earlier token stops verifying) does not sign it out.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authedAttachmentUrl, httpApi } from "./http";
import { fetchDiffPair } from "./diff";
import { AUTH_EXPIRED_EVENT, hasWritesInFlight } from "./client";
import { CredentialHeldError, setCredentialRoute } from "../channel/channelCredential";

const fetchMock = vi.fn<(req: Request, init?: RequestInit) => Promise<Response>>();
const sseOpened: string[] = [];

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const unauthorized = () => json(401, { error: { code: "unauthorized", message: "invalid token" } });

function requestsSent(): { path: string; auth: string | null }[] {
  return fetchMock.mock.calls.map(([req]) => ({ path: new URL(req.url).pathname, auth: req.headers.get("Authorization") }));
}

const flush = () => new Promise((r) => setTimeout(r, 0));

let expired: number;
const onExpired = () => (expired += 1);

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  sseOpened.length = 0;
  vi.stubGlobal(
    "EventSource",
    class {
      readyState = 0;
      constructor(url: string) {
        sseOpened.push(url);
      }
      addEventListener() {}
      close() {}
    },
  );
  localStorage.setItem("oc_token", "old-token");
  expired = 0;
  window.addEventListener(AUTH_EXPIRED_EVENT, onExpired);
});

afterEach(() => {
  window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired);
  setCredentialRoute("direct");
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("which credentialed requests leave the page", () => {
  it("joined and not yet carried by the worker: a request waits, and goes out once the worker carries the page", async () => {
    fetchMock.mockResolvedValue(json(200, { ok: true }));
    setCredentialRoute("pending");
    const call = httpApi.getChannelStatus().catch(() => undefined);
    await flush();
    expect(requestsSent()).toEqual([]);
    setCredentialRoute("worker");
    await call;
    expect(requestsSent()).toEqual([{ path: "/api/channel/status", auth: "Bearer old-token" }]);
  });

  it("on the page that replaces the console, a credentialed request is never sent", async () => {
    setCredentialRoute("none");
    await expect(httpApi.getServerSettings()).rejects.toBeInstanceOf(CredentialHeldError);
    await expect(httpApi.listThemes()).rejects.toBeInstanceOf(CredentialHeldError);
    expect(requestsSent()).toEqual([]);
  });

  it("a request held while pending is not sent when the page turns out not to load the console", async () => {
    setCredentialRoute("pending");
    const call = httpApi.getServerSettings();
    setCredentialRoute("none");
    await expect(call).rejects.toBeInstanceOf(CredentialHeldError);
    expect(requestsSent()).toEqual([]);
  });

  it("the event stream opens only once the worker carries the page, and never on the page that replaces the console", async () => {
    setCredentialRoute("pending");
    const unsubscribe = httpApi.subscribeEvents(() => undefined);
    await flush();
    expect(sseOpened).toEqual([]);
    setCredentialRoute("worker");
    await flush();
    expect(sseOpened).toEqual(["/api/events?token=old-token"]);
    unsubscribe();

    sseOpened.length = 0;
    setCredentialRoute("none");
    const again = httpApi.subscribeEvents(() => undefined);
    await flush();
    expect(sseOpened).toEqual([]);
    again();
  });

  it("joined and not carried by the worker: an attachment URL carries the worker's mark, never the token", () => {
    setCredentialRoute("pending");
    expect(authedAttachmentUrl("/api/chat/attachment/at-1")).toBe("/api/chat/attachment/at-1?oc_auth=worker");
  });

  it("a browser that has not joined sends as it always did", async () => {
    fetchMock.mockResolvedValue(json(200, { ok: true }));
    await httpApi.getChannelStatus().catch(() => undefined);
    expect(requestsSent()).toEqual([{ path: "/api/channel/status", auth: "Bearer old-token" }]);
  });
});

describe("the requests sent outside the typed client wait for the route too", () => {
  const sentBy = (input: unknown, init?: RequestInit) =>
    input instanceof Request
      ? { path: new URL(input.url).pathname, auth: input.headers.get("Authorization") }
      : { path: String(input).split("?")[0], auth: new Headers(init?.headers).get("Authorization") };
  const sentOutside = () => fetchMock.mock.calls.map(([input, init]) => sentBy(input, init));

  class FakeXhr {
    static sent: (string | null)[] = [];
    static writingAtSend: boolean[] = [];
    upload: { onprogress: unknown } = { onprogress: null };
    status = 0;
    responseText = "";
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    private auth: string | null = null;
    open() {}
    setRequestHeader(name: string, value: string) {
      if (name === "Authorization") this.auth = value;
    }
    send() {
      FakeXhr.sent.push(this.auth);
      FakeXhr.writingAtSend.push(hasWritesInFlight());
      this.status = 200;
      this.responseText = JSON.stringify({ id: "at-1" });
      queueMicrotask(() => this.onload?.());
    }
  }

  beforeEach(() => {
    FakeXhr.sent = [];
    FakeXhr.writingAtSend = [];
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    fetchMock.mockImplementation(async (input: unknown) =>
      String(input instanceof Request ? input.url : input).includes("/api/diff")
        ? json(200, { before: { address: "a", text: "x", gone: false }, after: { address: "b", text: "y", gone: false } })
        : json(200, { token: "new-token" }),
    );
  });

  const exits: [string, () => Promise<unknown>, () => unknown[]][] = [
    ["an attachment upload", () => httpApi.uploadAttachment(new Blob(["x"]), "a.txt"), () => FakeXhr.sent],
    ["a password change (it carries the current password)", () => httpApi.changePassword("current-pw", "next-password"), () => sentOutside().map((r) => r.auth)],
    ["a comparison read as the session", () => fetchDiffPair({ before: "a", after: "b" }), () => sentOutside().map((r) => r.auth)],
  ];

  it.each(exits)("%s waits while pending and goes out once the worker carries the page", async (_name, run, sent) => {
    setCredentialRoute("pending");
    const call = run();
    await flush();
    expect(sent()).toEqual([]);
    setCredentialRoute("worker");
    await call;
    expect(sent()).toEqual(["Bearer old-token"]);
  });

  it.each(exits)("%s is never sent on the page that replaces the console", async (_name, run, sent) => {
    setCredentialRoute("none");
    await expect(run()).rejects.toBeInstanceOf(CredentialHeldError);
    expect(sent()).toEqual([]);
  });

  describe("an attachment upload whose route changes while the file is read", () => {
    function routeDuringRead(route: "pending" | "none") {
      const read = FileReader.prototype.readAsArrayBuffer;
      vi.spyOn(FileReader.prototype, "readAsArrayBuffer").mockImplementation(function (this: FileReader, blob: Blob) {
        setCredentialRoute(route);
        read.call(this, blob);
      });
    }
    afterEach(() => vi.restoreAllMocks());

    it("waits for the worker before sending, without holding the reload back", async () => {
      setCredentialRoute("worker");
      routeDuringRead("pending");
      const call = httpApi.uploadAttachment(new Blob(["x"]), "a.txt");
      await vi.waitFor(() => expect(FileReader.prototype.readAsArrayBuffer).toHaveBeenCalled());
      await flush();
      await flush();
      expect({ sent: FakeXhr.sent, writing: hasWritesInFlight() }).toEqual({ sent: [], writing: false });
      setCredentialRoute("worker");
      await call;
      expect({ sent: FakeXhr.sent, writingAtSend: FakeXhr.writingAtSend }).toEqual({ sent: ["Bearer old-token"], writingAtSend: [true] });
    });

    it("is never sent once the console is replaced", async () => {
      setCredentialRoute("worker");
      routeDuringRead("none");
      await expect(httpApi.uploadAttachment(new Blob(["x"]), "a.txt")).rejects.toBeInstanceOf(CredentialHeldError);
      expect({ sent: FakeXhr.sent, writing: hasWritesInFlight() }).toEqual({ sent: [], writing: false });
    });
  });
});

describe("the request that turns enforce mode on", () => {
  it("a request refused with 401 for the token it replaces does not sign this browser out", async () => {
    const held = new Map<string, (r: Response) => void>();
    fetchMock.mockImplementation((req) => new Promise<Response>((r) => held.set(new URL(req.url).pathname, r)));
    const before = httpApi.getChannelStatus();
    const after = httpApi.getServerSettings();
    const swap = httpApi.registerBrowserChannelKey("c3BraQ==", "Chrome on macOS");
    await flush();
    expect(requestsSent().map((r) => r.auth)).toEqual(["Bearer old-token", "Bearer old-token", "Bearer old-token"]);
    // Checked after the server switched, answered before the swap's own answer.
    held.get("/api/channel/status")?.(unauthorized());
    await expect(before).rejects.toMatchObject({ status: 401 });
    held.get("/api/channel/browser-key")?.(
      json(200, { key_id: "ck-1", server_public_key: "MCo=", server_fingerprint: "3f", status: "active", enforce: true, token: "fresh-token", expires_in: 3600 }),
    );
    await swap;
    await flush();
    expect(localStorage.getItem("oc_token")).toBe("fresh-token");
    // Answered after the swap: refused for the token this session no longer holds.
    held.get("/api/settings")?.(unauthorized());
    await expect(after).rejects.toMatchObject({ status: 401 });
    await flush();
    expect(localStorage.getItem("oc_token")).toBe("fresh-token");
    expect(expired).toBe(0);
  });

  it("a 401 while a registration that brought no token was in flight still signs out once it settles", async () => {
    let answerKey!: (r: Response) => void;
    fetchMock.mockImplementation(async (req) => {
      if (new URL(req.url).pathname === "/api/channel/browser-key") return new Promise<Response>((r) => (answerKey = r));
      return unauthorized();
    });
    const swap = httpApi.registerBrowserChannelKey("c3BraQ==", "Chrome on macOS");
    await flush();
    await expect(httpApi.getChannelStatus()).rejects.toMatchObject({ status: 401 });
    expect(expired).toBe(0);
    answerKey(json(200, { key_id: "ck-1", server_public_key: "MCo=", server_fingerprint: "3f", status: "active" }));
    await swap;
    await flush();
    expect(expired).toBe(1);
    expect(localStorage.getItem("oc_token")).toBeNull();
  });

  it("with no swap in flight, a 401 for the token held signs out as before", async () => {
    fetchMock.mockImplementation(async () => unauthorized());
    await expect(httpApi.getChannelStatus()).rejects.toMatchObject({ status: 401 });
    expect(expired).toBe(1);
  });
});

describe("changePassword", () => {
  it("a request refused for the old token while the change is in flight does not sign this browser out", async () => {
    let answerChange!: (r: Response) => void;
    fetchMock.mockImplementation((req) =>
      String(req) === "/api/auth/change-password"
        ? new Promise<Response>((r) => (answerChange = r))
        : Promise.resolve(unauthorized()),
    );
    const change = httpApi.changePassword("old password", "new password");
    await flush();
    await expect(httpApi.getChannelStatus()).rejects.toMatchObject({ status: 401 });
    answerChange(json(200, { token: "fresh-token", expires_in: 3600 }));
    await change;
    await flush();
    expect({ expired, token: localStorage.getItem("oc_token") }).toEqual({ expired: 0, token: "fresh-token" });
  });
});

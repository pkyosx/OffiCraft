// @vitest-environment node
// public/sw.js is a classic worker script, so it is run here as one: the real
// file, with the worker globals it touches replaced by in-memory doubles and
// the Go program replaced by a scripted one.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { fakeIndexedDb, type FakeIndexedDb } from "../test/fakeIndexedDb";

const SW_SOURCE = readFileSync(fileURLToPath(new URL("../../public/sw.js", import.meta.url)), "utf8");
const ORIGIN = "https://station.test";
const JOINED = {
  browser: {
    privateKey: { extractable: false },
    publicSpki: new Uint8Array([1]),
    serverSpki: new Uint8Array([2]),
    serverFingerprint: "3f9a1c7e5b2d4a6f",
    keyId: "ck-self",
  },
};

type GoFetch = (method: string, path: string, headers: [string, string][], body: Uint8Array | null) => Promise<unknown>;

interface Program {
  api: {
    load: ReturnType<typeof vi.fn>;
    fetch: ReturnType<typeof vi.fn<GoFetch>>;
    check: ReturnType<typeof vi.fn>;
    stats: () => Record<string, unknown>;
    closeIdle: () => Promise<boolean>;
    join: ReturnType<typeof vi.fn>;
    passkeyJoinStart: ReturnType<typeof vi.fn>;
    passkeyJoinFinish: ReturnType<typeof vi.fn>;
  };
  exit: () => void;
}

function bodyOf(...chunks: string[]) {
  const queue = chunks.map((c) => new TextEncoder().encode(c));
  return { read: async () => queue.shift() ?? null, cancel: () => undefined };
}

function channelAnswer(text: string) {
  return { status: 200, statusText: "OK", headers: [["Content-Type", "text/plain"]], body: bodyOf(text) };
}

function failure(message: string, kind?: string) {
  return Object.assign(new Error(message), kind ? { kind } : {});
}

/** What only the browser sets on a request: a navigation and the referrer it computed. */
interface SentAs {
  mode?: "navigate";
  referrer?: string;
}

interface Harness {
  idb: FakeIndexedDb;
  programs: Program[];
  network: ReturnType<typeof vi.fn>;
  instantiate: ReturnType<typeof vi.fn>;
  pages: { id: string; postMessage: ReturnType<typeof vi.fn> }[];
  /** What the worker answered, or "browser" when it left the request to the browser. */
  request: (url: string, init?: RequestInit, sentAs?: SentAs) => Promise<Response | "browser">;
  message: (data: Record<string, unknown>, sourceId?: string) => Promise<Record<string, unknown>>;
}

type GoCall = (...args: unknown[]) => Promise<unknown>;

function loadWorker({
  joined = true,
  stored,
  join = async () => ({}),
  passkeyJoinStart = async () => ({}),
  passkeyJoinFinish = async () => ({}),
}: { joined?: boolean; stored?: FakeIndexedDb; join?: GoCall; passkeyJoinStart?: GoCall; passkeyJoinFinish?: GoCall } = {}): Harness {
  const idb = stored ?? fakeIndexedDb(joined ? JOINED : {});
  const programs: Program[] = [];
  const handlers: Record<string, (event: unknown) => void> = {};
  const network = vi.fn(async (_request: Request) => new Response("sent directly"));
  const instantiate = vi.fn(async () => ({ instance: {} }));
  const pages = ["page-1", "page-2"].map((id) => ({
    id,
    postMessage: vi.fn((msg: { type?: string }, ports?: MessagePort[]) => {
      if (msg.type === "credential-request") {
        ports?.[0]?.postMessage({ credential: `credential-from-${id}` });
        ports?.[0]?.close();
      }
    }),
  }));
  const clients = {
    claim: async () => undefined,
    matchAll: async () => pages,
    get: async (id: string) => pages.find((p) => p.id === id) ?? null,
  };
  const self: Record<string, unknown> = {
    location: new URL(`${ORIGIN}/sw.js?rev=channel-1`),
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      handlers[type] = fn;
    },
    skipWaiting: async () => undefined,
    clients,
    registration: {},
  };
  const importScripts = () => {
    self.OC_CHANNEL_BUILD = { hash: "b1", wasm: "/channel/occhannel.wasm?v=b1" };
  };
  const caches = {
    open: async () => ({ match: async () => new Response("wasm"), put: async () => undefined }),
    keys: async () => [],
  };
  class Go {
    importObject = {};
    run() {
      let exit = () => undefined as void;
      const exited = new Promise<void>((resolve) => {
        exit = resolve;
      });
      let gone = false;
      const guard =
        <A extends unknown[], R>(fn: (...a: A) => R) =>
        (...a: A): R => {
          if (gone) throw new Error("Go program has already exited");
          return fn(...a);
        };
      const program: Program = {
        api: {
          load: vi.fn(guard(async () => true)),
          fetch: vi.fn<GoFetch>(guard(async (_m: string, path: string) => channelAnswer(`through the channel: ${path}`))),
          check: vi.fn(guard(async () => true)),
          stats: () => ({}),
          closeIdle: async () => true,
          join: vi.fn(guard(join)),
          passkeyJoinStart: vi.fn(guard(passkeyJoinStart)),
          passkeyJoinFinish: vi.fn(guard(passkeyJoinFinish)),
        },
        exit: () => {
          gone = true;
          exit();
        },
      };
      programs.push(program);
      self.__occhannel = program.api;
      queueMicrotask(() => (self.__occhannel_ready as () => void)());
      return exited;
    }
  }
  new Function("self", "importScripts", "caches", "indexedDB", "fetch", "clients", "Go", "WebAssembly", SW_SOURCE)(
    self,
    importScripts,
    caches,
    idb.asContext("worker"),
    network,
    clients,
    Go,
    { instantiate },
  );

  return {
    idb,
    programs,
    network,
    instantiate,
    pages,
    request: async (url, init, sentAs = {}) => {
      let answer: Promise<Response> | null = null;
      const request = new Request(new URL(url, ORIGIN), init);
      for (const [k, v] of Object.entries(sentAs)) Object.defineProperty(request, k, { value: v });
      handlers.fetch({
        request,
        clientId: "page-1",
        respondWith: (p: Promise<Response>) => {
          answer = p;
        },
      });
      return answer ?? "browser";
    },
    message: (data, sourceId = "page-1") =>
      new Promise((resolve) => {
        const ch = new MessageChannel();
        ch.port1.onmessage = (e) => {
          ch.port1.close();
          resolve(e.data as Record<string, unknown>);
        };
        handlers.message({ data, ports: [ch.port2], source: { id: sourceId }, waitUntil: () => undefined });
      }),
  };
}

async function described(r: Response | "browser") {
  if (r === "browser") return "left to the browser";
  return { status: r.status, channel: r.headers.get("X-OC-Channel"), body: await r.text() };
}

describe("which requests the worker carries, and how", () => {
  it("before joining, an API request goes out directly as it always did", async () => {
    const sw = loadWorker({ joined: false });
    expect(await described(await sw.request("/api/tasks"))).toEqual({ status: 200, channel: null, body: "sent directly" });
  });

  it("once joined, an API request goes through the channel with its own headers", async () => {
    const sw = loadWorker();
    const r = await sw.request("/api/tasks?status=open", { headers: { Authorization: "Bearer owner-token" } });
    expect(await described(r)).toEqual({ status: 200, channel: "1", body: "through the channel: /api/tasks?status=open" });
    expect(sw.programs[0].api.fetch.mock.calls).toEqual([
      ["GET", "/api/tasks?status=open", [["authorization", "Bearer owner-token"]], null],
    ]);
  });

  it("once joined, a request carrying ?token= goes through the channel even outside /api/", async () => {
    const sw = loadWorker();
    expect(await described(await sw.request("/files/report.pdf?token=owner-token"))).toEqual({
      status: 200,
      channel: "1",
      body: "through the channel: /files/report.pdf?token=owner-token",
    });
  });

  it.each([
    ["the channel's own WebSocket entry", "/api/channel"],
    ["the console page", "/"],
    ["the console's scripts", "/assets/index-abc.js"],
    ["the channel client itself", "/channel/occhannel.wasm?v=b1"],
    ["another origin", "https://fonts.example/css?family=x"],
  ])("once joined, %s is left to the browser", async (_what, url) => {
    const sw = loadWorker();
    expect(await described(await sw.request(url))).toBe("left to the browser");
  });

  it("a URL asking for the worker's credential gets the page's credential as a header, not in the URL", async () => {
    const sw = loadWorker();
    const r = await sw.request("/api/chat/attachment/at-1?oc_auth=worker");
    expect(await described(r)).toEqual({ status: 200, channel: "1", body: "through the channel: /api/chat/attachment/at-1" });
    expect(sw.programs[0].api.fetch.mock.calls[0].slice(1, 3)).toEqual([
      "/api/chat/attachment/at-1",
      [["authorization", "Bearer credential-from-page-1"]],
    ]);

    await sw.message({ type: "ping", credential: "credential-from-ping" });
    await sw.request("/api/chat/attachment/at-2?oc_auth=worker");
    expect(sw.programs[0].api.fetch.mock.calls[1].slice(1, 3)).toEqual([
      "/api/chat/attachment/at-2",
      [["authorization", "Bearer credential-from-ping"]],
    ]);
  });

  it("the page's own Authorization header is kept, not replaced by the worker's credential", async () => {
    const sw = loadWorker();
    await sw.message({ type: "ping", credential: "credential-from-ping" });
    await sw.request("/api/chat/attachment/at-1?oc_auth=worker", { headers: { Authorization: "Bearer page-token" } });
    expect(sw.programs[0].api.fetch.mock.calls).toEqual([
      ["GET", "/api/chat/attachment/at-1", [["authorization", "Bearer page-token"]], null],
    ]);
  });

  it("a stream that hands over an empty chunk keeps going to the end", async () => {
    const sw = loadWorker();
    await sw.request("/api/warm-up");
    sw.programs[0].api.fetch.mockResolvedValueOnce({
      status: 200, statusText: "OK", headers: [], body: bodyOf("", "first ", "", "second"),
    });
    expect(await described(await sw.request("/api/events"))).toEqual({ status: 200, channel: "1", body: "first second" });
  });
});

describe("a marked URL gets the owner credential only for a read the console started", () => {
  const ATTACHMENT = "/api/chat/attachment/at-1?oc_auth=worker";

  it("a tab the console opens on a download link (Ctrl/Cmd/Shift+click) gets it", async () => {
    const sw = loadWorker();
    await sw.message({ type: "ping", credential: "credential-from-ping" });
    await sw.request(ATTACHMENT, {}, { mode: "navigate", referrer: `${ORIGIN}/#office/chat/m-1` });
    expect(sw.programs[0].api.fetch.mock.calls).toEqual([
      ["GET", "/api/chat/attachment/at-1", [["authorization", "Bearer credential-from-ping"]], null],
    ]);
  });

  it.each([
    ["a form on another site", { mode: "navigate", referrer: "https://elsewhere.example/" }],
    ["a page that sent no referrer", { mode: "navigate", referrer: "" }],
    ["the console itself", {}],
  ] as const)("a POST from %s goes without it", async (_from, sentAs) => {
    const sw = loadWorker();
    await sw.message({ type: "ping", credential: "credential-from-ping" });
    await sw.request("/api/channel/enforce?oc_auth=worker", { method: "POST", body: '{"enabled":"x=y"}' }, sentAs);
    expect(sw.programs[0].api.fetch.mock.calls).toEqual([
      [
        "POST",
        "/api/channel/enforce",
        [["content-type", "text/plain;charset=UTF-8"]],
        new TextEncoder().encode('{"enabled":"x=y"}'),
      ],
    ]);
  });

  it.each([
    ["another site", "https://elsewhere.example/"],
    ["a site whose address starts like this one", "https://station.test.elsewhere.example/"],
    ["another port on the same host", "https://station.test:8443/"],
    ["a page that sent no referrer", ""],
  ])("a GET navigation from %s goes without it", async (_from, referrer) => {
    const sw = loadWorker();
    await sw.message({ type: "ping", credential: "credential-from-ping" });
    const r = await sw.request(ATTACHMENT, {}, { mode: "navigate", referrer });
    expect(await described(r)).toEqual({ status: 200, channel: "1", body: "through the channel: /api/chat/attachment/at-1" });
    expect(sw.programs[0].api.fetch.mock.calls).toEqual([["GET", "/api/chat/attachment/at-1", [], null]]);
  });

  it("before joining it is sent directly as it came, without the credential", async () => {
    const sw = loadWorker({ joined: false });
    await sw.message({ type: "ping", credential: "credential-from-ping" });
    expect(await described(await sw.request(ATTACHMENT))).toEqual({ status: 200, channel: null, body: "sent directly" });
    const sent = sw.network.mock.calls.map(([req]) => {
      const r = req as Request;
      return { url: r.url, authorization: r.headers.get("authorization") };
    });
    expect(sent).toEqual([{ url: `${ORIGIN}${ATTACHMENT}`, authorization: null }]);
    expect(sw.pages.map((p) => p.postMessage.mock.calls)).toEqual([[], []]);
  });
});

describe("a joined browser's request is refused, never sent directly, when the channel fails", () => {
  it("the record cannot be read", async () => {
    const sw = loadWorker();
    sw.idb.failOpen = true;
    const r = await sw.request("/api/tasks", { headers: { Authorization: "Bearer owner-token" } });
    expect(await described(r)).toEqual({
      status: 502,
      channel: "refused",
      body: JSON.stringify({
        error: {
          code: "channel_unavailable",
          message:
            "the encrypted channel client did not start; nothing was sent: reading this browser's channel record failed: storage unavailable",
        },
      }),
    });
  });

  it("the key and pin do not load, and the pages are told", async () => {
    const sw = loadWorker();
    await sw.request("/api/warm-up");
    sw.programs[0].api.load.mockRejectedValueOnce(new Error("browser public key: bad"));
    await sw.message({ type: "reload-key" });
    const r = await sw.request("/api/tasks");
    expect(await described(r)).toEqual({
      status: 502,
      channel: "refused",
      body: JSON.stringify({
        error: { code: "channel_unavailable", message: "the encrypted channel client did not start; nothing was sent: browser public key: bad" },
      }),
    });
    expect(sw.pages[1].postMessage.mock.calls).toEqual([
      [{ type: "channel-broken", reason: "layer_failed", detail: "browser public key: bad" }],
    ]);
  });

  it("the station refuses this browser's key: a refusal naming it, and the pages are told once", async () => {
    const sw = loadWorker();
    await sw.request("/api/warm-up");
    sw.programs[0].api.fetch.mockRejectedValue(failure("the station refused this browser's key", "key_refused"));
    const first = await described(await sw.request("/api/tasks"));
    await sw.request("/api/members");
    expect(first).toEqual({
      status: 502,
      channel: "refused",
      body: JSON.stringify({
        error: {
          code: "channel_key_refused",
          message: "encrypted channel failed; nothing was sent unencrypted: the station refused this browser's key",
        },
      }),
    });
    expect(sw.pages[0].postMessage.mock.calls).toEqual([
      [{ type: "channel-broken", reason: "key_refused", detail: "the station refused this browser's key" }],
    ]);
  });

  it("after the key is reloaded, a new refusal is told again", async () => {
    const sw = loadWorker();
    await sw.request("/api/warm-up");
    sw.programs[0].api.fetch.mockRejectedValue(failure("the station refused this browser's key", "key_refused"));
    await sw.request("/api/tasks");
    await sw.message({ type: "reload-key" }, "page-2");
    await sw.request("/api/tasks");
    const refused = { type: "channel-broken", reason: "key_refused", detail: "the station refused this browser's key" };
    expect(sw.pages[0].postMessage.mock.calls).toEqual([[refused], [{ type: "channel-joined" }], [refused]]);
  });
});

describe("the Go program ends", () => {
  it("the next request starts a fresh program and goes through it", async () => {
    const sw = loadWorker();
    await sw.request("/api/one");
    sw.programs[0].exit();
    await new Promise((r) => setTimeout(r, 0));
    expect(await described(await sw.request("/api/two"))).toEqual({ status: 200, channel: "1", body: "through the channel: /api/two" });
    expect(sw.programs.length).toBe(2);
    expect(sw.programs[1].api.load).toHaveBeenCalledTimes(1);
  });

  it("requests arriving together after it ended share one fresh program", async () => {
    const sw = loadWorker();
    await sw.request("/api/one");
    sw.programs[0].exit();
    await new Promise((r) => setTimeout(r, 0));
    const answers = await Promise.all(["/api/a", "/api/b", "/api/c"].map(async (u) => described(await sw.request(u))));
    expect(answers.map((a) => (typeof a === "string" ? a : a.body))).toEqual([
      "through the channel: /api/a",
      "through the channel: /api/b",
      "through the channel: /api/c",
    ]);
    expect(sw.programs.length).toBe(2);
  });

  it("a key reload while a program is still starting does not start a second one", async () => {
    const sw = loadWorker();
    let compiled = () => undefined as void;
    sw.instantiate.mockImplementationOnce(
      () => new Promise((resolve) => (compiled = () => resolve({ instance: {} }))),
    );
    const first = sw.request("/api/one");
    await new Promise((r) => setTimeout(r, 0));
    const reloaded = sw.message({ type: "reload-key" });
    await new Promise((r) => setTimeout(r, 0));
    compiled();
    await reloaded;
    expect(await described(await first)).toEqual({ status: 200, channel: "1", body: "through the channel: /api/one" });
    expect(sw.programs.length).toBe(1);
  });

  it("a request in flight when it ends is refused instead of hanging", async () => {
    const sw = loadWorker();
    await sw.request("/api/one");
    sw.programs[0].api.fetch.mockImplementationOnce(() => new Promise(() => undefined));
    const pending = sw.request("/api/stuck");
    await new Promise((r) => setTimeout(r, 0));
    sw.programs[0].exit();
    const r = await pending;
    expect(await described(r)).toEqual({
      status: 502,
      channel: "refused",
      body: JSON.stringify({
        error: { code: "channel_unavailable", message: "encrypted channel failed; nothing was sent unencrypted: the encrypted channel client exited" },
      }),
    });
  });

  it("a fresh program that fails to start: refused, and the pages are told", async () => {
    const sw = loadWorker();
    await sw.request("/api/one");
    sw.instantiate.mockRejectedValueOnce(new Error("CompileError: out of memory"));
    sw.programs[0].exit();
    await new Promise((r) => setTimeout(r, 0));
    expect(await described(await sw.request("/api/two"))).toEqual({
      status: 502,
      channel: "refused",
      body: JSON.stringify({
        error: { code: "channel_unavailable", message: "the encrypted channel client did not start; nothing was sent: CompileError: out of memory" },
      }),
    });
    expect(sw.pages[0].postMessage.mock.calls).toEqual([
      [{ type: "channel-broken", reason: "layer_failed", detail: "CompileError: out of memory" }],
    ]);
  });
});

describe("the startup probe opens the channel for real", () => {
  async function probe(sw: Harness) {
    const r = await sw.request("/__channel/probe");
    if (r === "browser") throw new Error("the probe must be answered by the worker");
    const b = (await r.json()) as Record<string, unknown>;
    return { header: r.headers.get("X-OC-Channel-Probe"), joined: b.joined, layer_ready: b.layer_ready, channel: b.channel, channel_error: b.channel_error };
  }

  it("the station answers", async () => {
    expect(await probe(loadWorker())).toEqual({ header: "1", joined: true, layer_ready: true, channel: "ok", channel_error: null });
  });

  it.each([
    ["key_refused", "the station refused this browser's key"],
    ["server_key_mismatch", "server identity mismatch"],
    ["unreachable", "encrypted channel unavailable (websocket): 503"],
  ])("the channel fails with %s", async (kind, message) => {
    const sw = loadWorker();
    await sw.request("/api/warm-up");
    sw.programs[0].api.check.mockRejectedValueOnce(failure(message, kind));
    expect(await probe(sw)).toEqual({ header: "1", joined: true, layer_ready: true, channel: kind, channel_error: message });
  });

  it("a join record the worker cannot read: not joined, and the read error is kept for the page", async () => {
    const sw = loadWorker();
    sw.idb.failOpen = true;
    const r = await sw.request("/__channel/probe");
    if (r === "browser") throw new Error("the probe must be answered by the worker");
    const b = (await r.json()) as Record<string, unknown>;
    expect({ joined: b.joined, layer_ready: b.layer_ready, channel: b.channel, record_error: b.record_error }).toEqual({
      joined: false, layer_ready: false, channel: null, record_error: "reading this browser's channel record failed: storage unavailable",
    });
    expect(b.last_error).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z reading this browser's channel record failed: storage unavailable$/);
  });

  it("not joined: nothing to open", async () => {
    expect(await probe(loadWorker({ joined: false }))).toEqual({
      header: "1", joined: false, layer_ready: false, channel: null, channel_error: null,
    });
  });
});

describe("after this page joins", () => {
  it("the other pages are told, so their event streams reopen through the channel", async () => {
    const sw = loadWorker();
    await sw.message({ type: "reload-key" }, "page-1");
    expect(sw.pages.map((p) => p.postMessage.mock.calls)).toEqual([[], [[{ type: "channel-joined" }]]]);
  });
});

describe("before joining, a refusal that names the channel", () => {
  it.each([
    ["an API request refused with 403", "/api/tasks", 403],
    ["the event stream refused with 409", "/api/events", 409],
  ])("%s tells the pages, from the header", async (_what, path, status) => {
    const sw = loadWorker({ joined: false });
    sw.network.mockResolvedValueOnce(
      new Response('{"error":{"code":"channel_required","message":"this station only accepts requests through the encrypted channel"}}', {
        status,
        headers: { "Content-Type": "application/json", "X-OC-Channel-Required": "1" },
      }),
    );
    const r = await sw.request(path);
    expect(r === "browser" ? r : r.status).toBe(status);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sw.pages.map((p) => p.postMessage.mock.calls)).toEqual([
      [[{ type: "channel-required" }]],
      [[{ type: "channel-required" }]],
    ]);
  });

  it("a refusal without the header tells nobody", async () => {
    const sw = loadWorker({ joined: false });
    sw.network.mockResolvedValueOnce(new Response('{"error":{"code":"forbidden","message":"principal not permitted"}}', {
      status: 403,
      headers: { "Content-Type": "application/json" },
    }));
    await sw.request("/api/tasks");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sw.pages.map((p) => p.postMessage.mock.calls)).toEqual([[], []]);
  });
});

describe("a password join the page asks for", () => {
  it.each([
    [
      "this browser's join client refuses",
      Object.assign(new Error("the password is wrong, or the station's answer was altered on the way"), { kind: "join_auth" }),
      { ok: false, error: "the password is wrong, or the station's answer was altered on the way", status: undefined, kind: "join_auth" },
    ],
    [
      "the station refuses",
      Object.assign(new Error("the join did not complete: wrong password or code, or the exchange was altered on the way"), { status: 401 }),
      { ok: false, error: "the join did not complete: wrong password or code, or the exchange was altered on the way", status: 401, kind: undefined },
    ],
  ])("%s: the answer carries the words, the status and the kind", async (_who, refusal, answer) => {
    const sw = loadWorker({ joined: false, join: async () => Promise.reject(refusal) });
    const got = await sw.message({ type: "password-join", password: "pw", code: "", label: "Safari on macOS", publicSpki: new Uint8Array([1]) });
    expect(Object.entries(got)).toEqual(Object.entries(answer));
    expect(sw.programs[0].api.join.mock.calls).toEqual([[ORIGIN, "pw", "", "Safari on macOS", new Uint8Array([1])]]);
  });
});

describe("a passkey join the page asks for", () => {
  const KEY = { extractable: false };

  it("the start gets this page's origin and the key, and its answer comes back as the Go client gave it", async () => {
    const options = { challenge: "Y2hhbGxlbmdl", userVerification: "required" };
    const sw = loadWorker({
      joined: false,
      passkeyJoinStart: async () => ({ join_id: "pj-1", expires_in: 300, options, server_public_key: new Uint8Array([2]) }),
    });
    const got = await sw.message({ type: "passkey-join-start", privateKey: KEY, publicSpki: new Uint8Array([1]) });
    expect(got).toEqual({ ok: true, join_id: "pj-1", expires_in: 300, options, server_public_key: new Uint8Array([2]) });
    expect(sw.programs[0].api.passkeyJoinStart.mock.calls).toEqual([[ORIGIN, KEY, new Uint8Array([1])]]);
  });

  it("the finish gets the key, the server key the start saw, the join, the credential and the label, in that order", async () => {
    const sw = loadWorker({
      joined: false,
      passkeyJoinFinish: async () => ({ key_id: "ck-1", status: "active", server_public_key: new Uint8Array([2]), token: "t", expires_in: 7200 }),
    });
    const got = await sw.message({
      type: "passkey-join-finish",
      privateKey: KEY,
      publicSpki: new Uint8Array([1]),
      serverSpki: new Uint8Array([2]),
      joinId: "pj-1",
      credential: '{"id":"cred-1"}',
      label: "Safari on macOS",
    });
    expect(got).toEqual({ ok: true, key_id: "ck-1", status: "active", server_public_key: new Uint8Array([2]), token: "t", expires_in: 7200 });
    expect(sw.programs[0].api.passkeyJoinFinish.mock.calls).toEqual([
      [ORIGIN, KEY, new Uint8Array([1]), new Uint8Array([2]), "pj-1", '{"id":"cred-1"}', "Safari on macOS"],
    ]);
  });

  it.each([
    [
      "this browser's join client refuses the station's answer",
      Object.assign(new Error("the station's key changed during the join"), { kind: "join_server_key" }),
      { ok: false, error: "the station's key changed during the join", status: undefined, kind: "join_server_key" },
    ],
    [
      "the station refuses",
      Object.assign(new Error("the passkey join was refused"), { status: 401 }),
      { ok: false, error: "the passkey join was refused", status: 401, kind: undefined },
    ],
  ])("%s: the answer carries the words, the status and the kind", async (_who, refusal, answer) => {
    const sw = loadWorker({ joined: false, passkeyJoinFinish: async () => Promise.reject(refusal) });
    const got = await sw.message({ type: "passkey-join-finish", privateKey: KEY, publicSpki: new Uint8Array([1]), serverSpki: new Uint8Array([2]), joinId: "pj-1", credential: "{}", label: "" });
    expect(Object.entries(got)).toEqual(Object.entries(answer));
  });
});

describe("this browser's private key is kept by the worker", () => {
  const RECORD = { publicSpki: new Uint8Array([1]), serverSpki: new Uint8Array([2]), serverFingerprint: "3f9a1c7e5b2d4a6f", keyId: "ck-self" };

  async function ed25519Key() {
    return ((await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"])) as CryptoKeyPair).privateKey;
  }

  /** As Safari in a tab: a CryptoKey reads back only in the context that stored it. */
  function safariTab(initial: Record<string, unknown>) {
    const idb = fakeIndexedDb(initial);
    idb.keysStayWithWriter = true;
    return idb;
  }

  async function probe(sw: Harness) {
    const r = await sw.request("/__channel/probe");
    if (r === "browser") throw new Error("the probe must be answered by the worker");
    const b = (await r.json()) as Record<string, unknown>;
    return { joined: b.joined, layer_ready: b.layer_ready, channel: b.channel, record_error: b.record_error };
  }

  it("the key the page hands over is stored by the worker and read back", async () => {
    const key = await ed25519Key();
    const sw = loadWorker({ stored: safariTab({}) });
    expect(await sw.message({ type: "store-key", privateKey: key, publicSpki: new Uint8Array([1]) })).toEqual({ ok: true });
    expect({ value: sw.idb.data.get("browser-key"), writer: sw.idb.writers.get("browser-key") }).toEqual({
      value: { privateKey: key, publicSpki: new Uint8Array([1]) },
      writer: "worker",
    });
  });

  it("a key that does not read back is refused, so the page registers nothing", async () => {
    const sw = loadWorker({ stored: safariTab({}) });
    const key = await ed25519Key();
    const realGet = sw.idb.data.get.bind(sw.idb.data);
    vi.spyOn(sw.idb.data, "get").mockImplementation((k) => (k === "browser-key" ? undefined : realGet(k)));
    expect(await sw.message({ type: "store-key", privateKey: key, publicSpki: new Uint8Array([1]) })).toEqual({
      ok: false, error: "the stored key could not be read back", status: undefined, kind: undefined,
    });
  });

  it("a record the page wrote without the key, and the key the worker stored: the channel loads with that key", async () => {
    const key = await ed25519Key();
    const sw = loadWorker({ stored: safariTab({ browser: RECORD }) });
    await sw.message({ type: "store-key", privateKey: key, publicSpki: new Uint8Array([1]) });
    await sw.message({ type: "reload-key" });
    expect(await probe(sw)).toEqual({ joined: true, layer_ready: true, channel: "ok", record_error: null });
    expect(sw.programs[0].api.load.mock.calls).toEqual([[ORIGIN, new Uint8Array([2]), key, new Uint8Array([1])]]);
    expect(await described(await sw.request("/api/tasks"))).toEqual({ status: 200, channel: "1", body: "through the channel: /api/tasks" });
  });

  it("a record from before, with the key in it, still loads where the worker can read it", async () => {
    const key = await ed25519Key();
    const sw = loadWorker({ stored: fakeIndexedDb({ browser: { ...RECORD, privateKey: key } }) });
    expect(await probe(sw)).toEqual({ joined: true, layer_ready: true, channel: "ok", record_error: null });
    expect(sw.programs[0].api.load.mock.calls).toEqual([[ORIGIN, new Uint8Array([2]), key, new Uint8Array([1])]]);
  });

  it("a record from before, in a Safari tab: the worker finds no record, and no read error", async () => {
    const sw = loadWorker({ stored: safariTab({ browser: { ...RECORD, privateKey: await ed25519Key() } }) });
    expect(await probe(sw)).toEqual({ joined: false, layer_ready: false, channel: null, record_error: null });
  });

  it("a record whose key is nowhere: not joined for the page, and a request is refused, never sent directly", async () => {
    const sw = loadWorker({ stored: safariTab({ browser: RECORD }) });
    expect(await probe(sw)).toEqual({ joined: false, layer_ready: false, channel: null, record_error: null });
    expect(await described(await sw.request("/api/tasks", { headers: { Authorization: "Bearer owner-token" } }))).toEqual({
      status: 502,
      channel: "refused",
      body: JSON.stringify({
        error: {
          code: "channel_unavailable",
          message:
            "the encrypted channel client did not start; nothing was sent: the channel worker found no join record for this browser, although this page has one",
        },
      }),
    });
    expect(sw.network).not.toHaveBeenCalled();
  });
});

describe("the worker keeps one key: only the key of the record this browser joined with", () => {
  const RECORD = { publicSpki: new Uint8Array([1]), serverSpki: new Uint8Array([2]), serverFingerprint: "3f9a1c7e5b2d4a6f", keyId: "ck-self" };

  async function ed25519Pair() {
    return (await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"])) as CryptoKeyPair;
  }

  function safariTab(initial: Record<string, unknown>) {
    const idb = fakeIndexedDb(initial);
    idb.keysStayWithWriter = true;
    return idb;
  }

  async function probe(sw: Harness) {
    const r = await sw.request("/__channel/probe");
    if (r === "browser") throw new Error("the probe must be answered by the worker");
    const b = (await r.json()) as Record<string, unknown>;
    return { joined: b.joined, layer_ready: b.layer_ready, channel: b.channel, record_error: b.record_error };
  }

  it("the key held is another join attempt's, not the record's: blocked with the detail, nothing is sent", async () => {
    const other = (await ed25519Pair()).privateKey;
    const sw = loadWorker({ stored: safariTab({ browser: RECORD }) });
    expect(await sw.message({ type: "store-key", privateKey: other, publicSpki: new Uint8Array([7]) })).toEqual({ ok: true });
    await sw.message({ type: "reload-key" });
    expect(await probe(sw)).toEqual({ joined: false, layer_ready: false, channel: null, record_error: null });
    expect(await described(await sw.request("/api/tasks", { headers: { Authorization: "Bearer owner-token" } }))).toEqual({
      status: 502,
      channel: "refused",
      body: JSON.stringify({
        error: {
          code: "channel_unavailable",
          message:
            "the encrypted channel client did not start; nothing was sent: the channel worker found no join record for this browser, although this page has one",
        },
      }),
    });
    expect({ sentDirect: sw.network.mock.calls.length, loaded: sw.programs.flatMap((p) => p.api.load.mock.calls) }).toEqual({
      sentDirect: 0,
      loaded: [],
    });
  });

  it("a join page left open in another tab cannot replace the key of the record: refused, and the channel keeps working", async () => {
    const joined = (await ed25519Pair()).privateKey;
    const stale = (await ed25519Pair()).privateKey;
    const sw = loadWorker({ stored: safariTab({ browser: RECORD }) });
    expect(await sw.message({ type: "store-key", privateKey: joined, publicSpki: new Uint8Array([1]) })).toEqual({ ok: true });
    expect(await sw.message({ type: "store-key", privateKey: stale, publicSpki: new Uint8Array([7]) })).toEqual({
      ok: false,
      error: "this browser has already joined with another key",
      status: undefined,
      kind: "key_of_another_join",
    });
    expect((sw.idb.data.get("browser-key") as { privateKey: CryptoKey }).privateKey === joined).toBe(true);
    expect(await sw.message({ type: "store-key", privateKey: joined, publicSpki: new Uint8Array([1]) })).toEqual({ ok: true });
    await sw.message({ type: "reload-key" });
    expect(await probe(sw)).toEqual({ joined: true, layer_ready: true, channel: "ok", record_error: null });
    // toBe: toEqual takes any two CryptoKeys for equal.
    expect(sw.programs[0].api.load.mock.calls.map((c) => c[2] === joined)).toEqual([true]);
  });

  it("after leaving (record and key deleted), a new join stores its key", async () => {
    const joined = (await ed25519Pair()).privateKey;
    const next = (await ed25519Pair()).privateKey;
    const sw = loadWorker({ stored: safariTab({ browser: RECORD }) });
    await sw.message({ type: "store-key", privateKey: joined, publicSpki: new Uint8Array([1]) });
    sw.idb.data.delete("browser");
    sw.idb.data.delete("browser-key");
    expect(await sw.message({ type: "store-key", privateKey: next, publicSpki: new Uint8Array([7]) })).toEqual({ ok: true });
    const kept = sw.idb.data.get("browser-key") as { privateKey: CryptoKey; publicSpki: Uint8Array };
    expect({ isNext: kept.privateKey === next, publicSpki: kept.publicSpki }).toEqual({ isNext: true, publicSpki: new Uint8Array([7]) });
  });

  it("a record from before with the key in it loads that key, not the one the worker holds for the same public key", async () => {
    const inRecord = (await ed25519Pair()).privateKey;
    const held = (await ed25519Pair()).privateKey;
    const sw = loadWorker({
      stored: fakeIndexedDb({ browser: { ...RECORD, privateKey: inRecord }, "browser-key": { privateKey: held, publicSpki: new Uint8Array([1]) } }),
    });
    expect(await probe(sw)).toEqual({ joined: true, layer_ready: true, channel: "ok", record_error: null });
    expect(sw.programs[0].api.load.mock.calls.map((c) => ({ inRecord: c[2] === inRecord, held: c[2] === held }))).toEqual([
      { inRecord: true, held: false },
    ]);
  });

  it.each([
    ["not a CryptoKey", async () => ({ privateKey: { extractable: false }, publicSpki: new Uint8Array([1]) }), "the key handed over is not a CryptoKey"],
    ["the public half", async () => ({ privateKey: (await ed25519Pair()).publicKey, publicSpki: new Uint8Array([1]) }), "the key handed over is not an Ed25519 private key"],
    [
      "another algorithm",
      async () => ({
        privateKey: ((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])) as CryptoKeyPair).privateKey,
        publicSpki: new Uint8Array([1]),
      }),
      "the key handed over is not an Ed25519 private key",
    ],
    ["no public key", async () => ({ privateKey: (await ed25519Pair()).privateKey }), "the key handed over has no public key"],
    ["an empty public key", async () => ({ privateKey: (await ed25519Pair()).privateKey, publicSpki: new Uint8Array([]) }), "the key handed over has no public key"],
  ])("%s: refused, nothing stored", async (_what, handed, error) => {
    const sw = loadWorker({ stored: safariTab({}) });
    expect(await sw.message({ type: "store-key", ...(await handed()) })).toEqual({ ok: false, error, status: undefined, kind: undefined });
    expect(sw.idb.data.has("browser-key")).toBe(false);
  });
});

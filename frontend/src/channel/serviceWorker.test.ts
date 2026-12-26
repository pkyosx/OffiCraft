// @vitest-environment node
// public/sw.js run as one: see test/channelWorker.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeIndexedDb } from "../test/fakeIndexedDb";
import { bodyOf, failure, FRAME_FILES, loadWorker, ORIGIN, SHELL_BASE, SHELL_ORIGIN, type Harness } from "../test/channelWorker";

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

describe("an attachment whose connection breaks while it is being read", () => {
  const FILE = "abcdefghijklmnopqrstuvwxyz";
  const PATH = "/api/chat/attachment/at-1";
  const BROKEN = new Error("connection lost");
  type Step = string | Error | null;

  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
  afterEach(() => void vi.useRealTimers());

  /** A body that hands over `steps` one by one: text, an error, or null for its end. */
  function body(...steps: Step[]) {
    return {
      read: vi.fn(async () => {
        const step = steps.shift() ?? null;
        if (step instanceof Error) throw step;
        return step === null ? null : new TextEncoder().encode(step);
      }),
      cancel: vi.fn(),
    };
  }
  const whole = (...steps: Step[]) => ({
    status: 200, statusText: "OK", headers: [["Content-Length", "26"], ["Accept-Ranges", "bytes"]], body: body(...steps),
  });
  const part = (range: string, ...steps: Step[]) => ({
    status: 206, statusText: "Partial Content", headers: [["Content-Range", `bytes ${range}`]], body: body(...steps),
  });

  /** A joined worker whose station gives `answers` in turn, then cannot be reached. */
  async function workerWith(answers: unknown[], options: Parameters<typeof loadWorker>[0] = {}) {
    const sw = loadWorker(options);
    await sw.message({ type: "ping", credential: "owner" });
    await sw.request(options.shellStation ? shellUrl("/api/warm-up") : "/api/warm-up");
    const fetch = sw.programs[0].api.fetch;
    fetch.mockClear();
    fetch.mockImplementation(async () => {
      const next = answers.shift();
      if (next === undefined) throw failure("connection refused", "unreachable");
      if (next instanceof Error) throw next;
      return next;
    });
    return { sw, fetch };
  }
  const shellUrl = (path: string) => SHELL_ORIGIN + path;
  const answerTo = async (sw: Harness, url = PATH, init?: RequestInit) => (await sw.request(url, init)) as Response;
  /** The text the page got, or what it got before the error. */
  async function received(r: Response) {
    const reader = r.body!.getReader();
    let text = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return { text, end: "complete" };
        text += new TextDecoder().decode(value);
      }
    } catch (err) {
      return { text, end: (err as Error).message };
    }
  }
  async function afterAllPauses<T>(p: Promise<T>) {
    await vi.advanceTimersByTimeAsync(300_000);
    return p;
  }
  const rangesAsked = (fetch: Harness["programs"][0]["api"]["fetch"]) =>
    fetch.mock.calls.map(([, , headers]) => headers.find(([k]) => k === "range")?.[1] ?? null);
  const FAILED = "encrypted channel stream failed";

  it.each([
    ["on the station's own address", {}, ORIGIN],
    ["in the frame on a static host", { shellStation: "https://office.example.com" }, SHELL_ORIGIN],
  ])("%s the page gets every byte once, over as many connections as it takes", async (_where, options, origin) => {
    const { sw, fetch } = await workerWith(
      [whole("abcde", BROKEN), failure("connection refused", "unreachable"), part("5-25/26", "fghij", "k", BROKEN), part("11-25/26", "lmnopqrstuvwxyz")],
      options,
    );
    const r = await answerTo(sw, `${origin}${PATH}?oc_auth=worker`, { headers: { "If-Range": '"v1"' } });
    expect(await afterAllPauses(received(r))).toEqual({ text: FILE, end: "complete" });
    const own = [["if-range", '"v1"'], ["authorization", "Bearer owner"]];
    expect(fetch.mock.calls).toEqual([
      ["GET", PATH, own, null],
      ["GET", PATH, [...own, ["range", "bytes=5-25"]], null],
      ["GET", PATH, [...own, ["range", "bytes=5-25"]], null],
      ["GET", PATH, [...own, ["range", "bytes=11-25"]], null],
    ]);
  });

  it("a part the page asked for is carried on to the end of that part", async () => {
    const { sw, fetch } = await workerWith([part("2-9/26", "cde", BROKEN), part("5-9/26", "fghij")]);
    const r = await answerTo(sw, PATH, { headers: { Range: "bytes=2-9" } });
    expect(await afterAllPauses(received(r))).toEqual({ text: "cdefghij", end: "complete" });
    expect(rangesAsked(fetch)).toEqual(["bytes=2-9", "bytes=5-9"]);
  });

  it("an answer that ends early is carried on like one that broke", async () => {
    const { sw } = await workerWith([whole("abc", null), part("3-25/26", FILE.slice(3))]);
    expect(await afterAllPauses(received(await answerTo(sw)))).toEqual({ text: FILE, end: "complete" });
  });

  it("bytes past the end are not handed over, and the body is released", async () => {
    const answer = part("0-3/26", "abcdef");
    const { sw } = await workerWith([answer]);
    expect(await afterAllPauses(received(await answerTo(sw)))).toEqual({ text: "abcd", end: "complete" });
    expect(answer.body.cancel).toHaveBeenCalledTimes(1);
  });

  it("the Go program ending is a break too: a fresh program asks for the rest", async () => {
    const never = { read: () => new Promise(() => undefined), cancel: () => { throw new Error("Go program has already exited"); } };
    const { sw } = await workerWith([{ ...whole(), body: never }]);
    const got = received(await answerTo(sw));
    sw.programs[0].exit();
    await vi.advanceTimersByTimeAsync(499);
    await sw.request("/api/warm-up");
    sw.programs[1].api.fetch.mockResolvedValueOnce(part("0-25/26", FILE));
    expect(await afterAllPauses(got)).toEqual({ text: FILE, end: "complete" });
  });

  it.each([
    ["the whole file", whole(FILE)],
    ["another start", part("0-25/26", FILE)],
    ["another end", part("3-20/26", "d")],
    ["another total", part("3-25/27", "d")],
    ["a refusal", { ...whole("no"), status: 404 }],
    ["a compressed part", { ...part("3-25/26", "d"), headers: [["Content-Range", "bytes 3-25/26"], ["Content-Encoding", "gzip"]] }],
  ])("the stream fails when the station answers with %s instead of the rest", async (_what, answer) => {
    const first = whole("abc", BROKEN);
    const { sw, fetch } = await workerWith([first, answer]);
    expect(await afterAllPauses(received(await answerTo(sw)))).toEqual({ text: "abc", end: FAILED });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect([first.body.cancel.mock.calls.length, answer.body.cancel.mock.calls.length]).toEqual([1, 1]);
  });

  it("a station that stays away is asked six times in half a minute, then the stream fails", async () => {
    const { sw, fetch } = await workerWith([whole("abc", BROKEN)]);
    const t0 = Date.now();
    const at: number[] = [];
    const refuse = fetch.getMockImplementation()!;
    fetch.mockImplementation((...args) => {
      at.push(Date.now() - t0);
      return refuse(...args);
    });
    const got = received(await answerTo(sw)).then((r) => ({ ...r, after: Date.now() - t0 }));
    expect(await afterAllPauses(got)).toEqual({ text: "abc", end: FAILED, after: 31_500 });
    expect(at).toEqual([0, 500, 1500, 3500, 7500, 15_500, 31_500]);
  });

  it("a station that never answers a try gets no new one after 45 seconds", async () => {
    const { sw, fetch } = await workerWith([]);
    const t0 = Date.now();
    fetch.mockResolvedValueOnce(whole("abc", BROKEN));
    fetch.mockImplementation(() => new Promise((_, reject) => setTimeout(() => reject(failure("timed out", "unreachable")), 15_000)));
    const got = received(await answerTo(sw)).then((r) => ({ ...r, after: Date.now() - t0 }));
    expect(await afterAllPauses(got)).toEqual({ text: "abc", end: FAILED, after: 48_500 });
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("the tries are counted afresh after a new byte, and only then", async () => {
    const down = () => failure("connection refused", "unreachable");
    const { sw, fetch } = await workerWith([
      whole("abc", BROKEN), down(), down(), down(), down(), down(), part("3-25/26", "d", BROKEN),
      down(), down(), down(), down(), part("4-25/26", BROKEN), part("4-25/26", BROKEN), part("4-25/26", FILE.slice(4)),
    ]);
    expect(await afterAllPauses(received(await answerTo(sw)))).toEqual({ text: "abcd", end: FAILED });
    expect(fetch).toHaveBeenCalledTimes(13);
  });

  it.each([
    ["while the body is read", [whole("abc", failure("key refused", "key_refused"))], 1],
    ["when asked for the rest", [whole("abc", BROKEN), failure("key refused", "key_refused")], 2],
  ])("a refused key %s ends it at once, and the pages are told", async (_when, answers, asked) => {
    const { sw, fetch } = await workerWith(answers);
    expect(await afterAllPauses(received(await answerTo(sw)))).toEqual({ text: "abc", end: FAILED });
    expect(fetch).toHaveBeenCalledTimes(asked);
    expect(sw.pages[0].postMessage.mock.calls).toEqual([[{ type: "channel-broken", reason: "key_refused", detail: "key refused" }]]);
  });

  it("a browser that left the channel meanwhile sends nothing more", async () => {
    const { sw, fetch } = await workerWith([whole("abc", BROKEN), part("3-25/26", FILE.slice(3))]);
    const got = received(await answerTo(sw));
    await vi.advanceTimersByTimeAsync(100);
    sw.idb.data.clear();
    await sw.message({ type: "reload-key" });
    await vi.advanceTimersByTimeAsync(400);
    expect(vi.getTimerCount()).toBe(0);
    expect(await got).toEqual({ text: "abc", end: FAILED });
    expect([fetch.mock.calls.length, sw.network.mock.calls.length]).toEqual([1, 0]);
  });

  it("the page letting go during a pause stops it", async () => {
    const { sw, fetch } = await workerWith([whole("abc", BROKEN), part("3-25/26", FILE.slice(3))]);
    const reader = (await answerTo(sw)).body!.getReader();
    await reader.read();
    await vi.advanceTimersByTimeAsync(100);
    await reader.cancel();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("the page letting go while the rest is being asked for releases what then arrives", async () => {
    const rest = part("3-25/26", FILE.slice(3));
    const { sw, fetch } = await workerWith([whole("abc", BROKEN)]);
    const reader = (await answerTo(sw)).body!.getReader();
    await reader.read();
    let arrive = (_: unknown) => undefined as void;
    fetch.mockImplementationOnce(() => new Promise((resolve) => (arrive = resolve)));
    await vi.advanceTimersByTimeAsync(500);
    await reader.cancel();
    arrive(rest);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect([rest.body.read.mock.calls.length, rest.body.cancel.mock.calls.length]).toEqual([0, 1]);
  });

  it("the page letting go releases the body it is reading", async () => {
    const second = part("3-25/26", "d", "e");
    const { sw } = await workerWith([whole("abc", BROKEN), second]);
    const reader = (await answerTo(sw)).body!.getReader();
    await reader.read();
    await vi.advanceTimersByTimeAsync(500);
    await reader.read();
    await reader.cancel();
    expect(second.body.cancel).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the event stream", "/api/events", whole("abc", BROKEN)],
    ["another file", "/api/task-artifacts/at-1", whole("abc", BROKEN)],
    ["an address below the attachment", `${PATH}/x`, whole("abc", BROKEN)],
    ["an answer of unknown length", PATH, { ...whole("abc", BROKEN), headers: [["Accept-Ranges", "bytes"]] }],
    ["an answer without byte ranges", PATH, { ...whole("abc", BROKEN), headers: [["Content-Length", "26"]] }],
    ["a compressed answer", PATH, { ...whole("abc", BROKEN), headers: [...whole().headers, ["Content-Encoding", "gzip"]] }],
    ["several parts in one answer", PATH, { ...whole("abc", BROKEN), status: 206, headers: [["Content-Type", "multipart/byteranges; boundary=x"], ["Content-Length", "26"]] }],
    ["a refusal", PATH, { ...whole("abc", BROKEN), status: 404 }],
  ])("%s fails at the break as it always did", async (_what, path, answer) => {
    const { sw, fetch } = await workerWith([answer, part("3-25/26", FILE.slice(3))]);
    expect(await received(await answerTo(sw, path))).toEqual({ text: "abc", end: FAILED });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

it("the Go program sees a socket close, never its error event", () => {
  const socket = loadWorker().openSocket();
  const seen: string[] = [];
  for (const type of ["open", "message", "error", "close"]) socket.addEventListener(type, () => seen.push(type));
  for (const type of ["open", "message", "error", "close"]) socket.dispatchEvent(new Event(type));
  expect(seen).toEqual(["open", "message", "close"]);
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
  it.each([
    ["the station cannot be reached", async (sw: Harness) => {
      sw.programs[0].api.fetch.mockRejectedValue(failure("connection refused", "unreachable"));
    }],
    ["the channel client does not start", async (sw: Harness) => {
      sw.programs[0].api.load.mockRejectedValue(new Error("browser public key: bad"));
      await sw.message({ type: "reload-key" });
    }],
  ])("a media player gets a network error, not bytes it could take for the media, when %s", async (_when, breakIt) => {
    const sw = loadWorker();
    await sw.request("/api/warm-up");
    await breakIt(sw);
    const file = "/api/chat/attachment/at-1";
    const range = { headers: { Range: "bytes=5-" } };
    const answers = [await sw.request(file, range), await sw.request(file), await sw.request("/api/tasks", range)] as Response[];
    expect(answers.map((r) => [r.type, r.status])).toEqual([["error", 0], ["default", 502], ["default", 502]]);
    expect(sw.network).not.toHaveBeenCalled();
  });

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

const RECORD = { publicSpki: new Uint8Array([1]), serverSpki: new Uint8Array([2]), serverFingerprint: "3f9a1c7e5b2d4a6f", keyId: "ck-self" };

/** As Safari in a tab: a CryptoKey reads back only in the context that stored
 * it, and a message carrying one never reaches the worker. */
function safariTab(initial: Record<string, unknown> = {}) {
  const idb = fakeIndexedDb(initial);
  idb.keysStayWithWriter = true;
  return idb;
}

async function ed25519Pair() {
  return (await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"])) as CryptoKeyPair;
}

async function generated(sw: Harness): Promise<Uint8Array> {
  const r = await sw.message({ type: "generate-key" });
  if (!(r.publicSpki instanceof Uint8Array)) throw new Error(`the worker made no key: ${JSON.stringify(r)}`);
  return r.publicSpki;
}

function pendingKeys(sw: Harness) {
  return (sw.idb.data.get("browser-keys-pending") ?? []) as { privateKey: CryptoKey; publicSpki: Uint8Array }[];
}

function pendingKeyOf(sw: Harness, publicSpki: Uint8Array) {
  return pendingKeys(sw).find((k) => k.publicSpki.join() === publicSpki.join())?.privateKey;
}

function heldKey(sw: Harness) {
  return sw.idb.data.get("browser-key") as { privateKey: CryptoKey; publicSpki: Uint8Array } | undefined;
}

async function probe(sw: Harness) {
  const r = await sw.request("/__channel/probe");
  if (r === "browser") throw new Error("the probe must be answered by the worker");
  const b = (await r.json()) as Record<string, unknown>;
  return { joined: b.joined, layer_ready: b.layer_ready, channel: b.channel, record_error: b.record_error };
}

const NO_KEY_FOR_JOIN = { ok: false, error: "this browser holds no key for this join; start the join again", status: undefined, kind: undefined };

const NOT_STARTED = JSON.stringify({
  error: {
    code: "channel_unavailable",
    message:
      "the encrypted channel client did not start; nothing was sent: the channel worker found no join record for this browser, although this page has one",
  },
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
    const publicSpki = await generated(sw);
    const got = await sw.message({ type: "password-join", password: "pw", code: "", label: "Safari on macOS", publicSpki });
    expect(Object.entries(got)).toEqual(Object.entries(answer));
    expect(sw.programs[0].api.join.mock.calls).toEqual([[ORIGIN, "pw", "", "Safari on macOS", publicSpki]]);
  });

  it("a public key this worker made no key for: refused before the station is asked", async () => {
    const sw = loadWorker({ joined: false });
    expect(await sw.message({ type: "password-join", password: "pw", code: "", label: "", publicSpki: new Uint8Array([9]) })).toEqual(NO_KEY_FOR_JOIN);
    expect(sw.programs).toEqual([]);
  });
});

describe("a passkey join the page asks for", () => {
  it("the start gets this page's origin and the key the worker made for the join, and its answer comes back as the Go client gave it", async () => {
    const options = { challenge: "Y2hhbGxlbmdl", userVerification: "required" };
    const sw = loadWorker({
      stored: safariTab(),
      passkeyJoinStart: async () => ({ join_id: "pj-1", expires_in: 300, options, server_public_key: new Uint8Array([2]) }),
    });
    const publicSpki = await generated(sw);
    const got = await sw.message({ type: "passkey-join-start", publicSpki });
    expect(got).toEqual({ ok: true, join_id: "pj-1", expires_in: 300, options, server_public_key: new Uint8Array([2]) });
    const [call] = sw.programs[0].api.passkeyJoinStart.mock.calls;
    // toBe-style: toEqual takes any two CryptoKeys for equal.
    expect({ origin: call[0], isTheKey: call[1] === pendingKeyOf(sw, publicSpki), publicSpki: call[2] }).toEqual({
      origin: ORIGIN,
      isTheKey: true,
      publicSpki,
    });
  });

  it("the finish gets the key, the server key the start saw, the join, the credential and the label, in that order", async () => {
    const sw = loadWorker({
      stored: safariTab(),
      passkeyJoinFinish: async () => ({ key_id: "ck-1", status: "active", server_public_key: new Uint8Array([2]), token: "t", expires_in: 7200 }),
    });
    const publicSpki = await generated(sw);
    const got = await sw.message({
      type: "passkey-join-finish",
      publicSpki,
      serverSpki: new Uint8Array([2]),
      joinId: "pj-1",
      credential: '{"id":"cred-1"}',
      label: "Safari on macOS",
    });
    expect(got).toEqual({ ok: true, key_id: "ck-1", status: "active", server_public_key: new Uint8Array([2]), token: "t", expires_in: 7200 });
    const [call] = sw.programs[0].api.passkeyJoinFinish.mock.calls;
    expect([call[0], call[1] === pendingKeyOf(sw, publicSpki), ...call.slice(2)]).toEqual([
      ORIGIN, true, publicSpki, new Uint8Array([2]), "pj-1", '{"id":"cred-1"}', "Safari on macOS",
    ]);
  });

  it.each(["passkey-join-start", "passkey-join-finish"])("%s for a public key this worker made no key for: refused, the Go client is not asked", async (type) => {
    const sw = loadWorker({ joined: false });
    expect(await sw.message({ type, publicSpki: new Uint8Array([9]), serverSpki: new Uint8Array([2]), joinId: "pj-1", credential: "{}", label: "" })).toEqual(
      NO_KEY_FOR_JOIN,
    );
    expect(sw.programs).toEqual([]);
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
    const publicSpki = await generated(sw);
    const got = await sw.message({ type: "passkey-join-finish", publicSpki, serverSpki: new Uint8Array([2]), joinId: "pj-1", credential: "{}", label: "" });
    expect(Object.entries(got)).toEqual(Object.entries(answer));
  });
});

describe("the worker makes this browser's key and keeps it", () => {
  it("a new key: non-extractable Ed25519, written by the worker, and the public key it answers is that key's", async () => {
    const sw = loadWorker({ stored: safariTab() });
    const publicSpki = await generated(sw);
    const key = pendingKeyOf(sw, publicSpki)!;
    const probeBytes = new TextEncoder().encode("which key");
    const publicKey = await crypto.subtle.importKey("spki", publicSpki as BufferSource, { name: "Ed25519" }, true, ["verify"]);
    expect({
      type: key.type,
      algorithm: key.algorithm.name,
      extractable: key.extractable,
      writer: sw.idb.writers.get("browser-keys-pending"),
      signsForThatPublicKey: await crypto.subtle.verify("Ed25519", publicKey, await crypto.subtle.sign("Ed25519", key, probeBytes), probeBytes),
      stored: [...sw.idb.data.keys()],
    }).toEqual({
      type: "private",
      algorithm: "Ed25519",
      extractable: false,
      writer: "worker",
      signsForThatPublicKey: true,
      stored: ["browser-keys-pending"],
    });
  });

  it("in a Safari tab a message carrying a CryptoKey never arrives: no answer at all, while the same message without one is answered", async () => {
    const sw = loadWorker({ stored: safariTab() });
    const key = (await ed25519Pair()).privateKey;
    const answered = (msg: Record<string, unknown>) =>
      Promise.race([sw.message(msg).then((r) => r.ok), new Promise<"no answer">((resolve) => setTimeout(() => resolve("no answer"), 50))]);
    expect({ withKey: await answered({ type: "ping", key }), without: await answered({ type: "ping" }) }).toEqual({
      withKey: "no answer",
      without: true,
    });
  });

  it.each([
    ["the browser refuses to store a CryptoKey (DataCloneError)", (sw: Harness) => (sw.idb.refuseKeys = true), "key_not_kept", "DataCloneError: The object can not be cloned."],
    ["the storage fails", (sw: Harness) => (sw.idb.failPut = "browser-keys-pending"), "key_store_failed", "Error: QuotaExceededError"],
    [
      "the key does not read back",
      (sw: Harness) => {
        const realGet = sw.idb.data.get.bind(sw.idb.data);
        vi.spyOn(sw.idb.data, "get").mockImplementation((k) => (k === "browser-keys-pending" ? undefined : realGet(k)));
      },
      "key_not_kept",
      "the stored key could not be read back",
    ],
  ])("%s: refused with its kind, so the page registers nothing", async (_what, breakIt, kind, error) => {
    const sw = loadWorker({ stored: safariTab() });
    breakIt(sw);
    expect(await sw.message({ type: "generate-key" })).toEqual({ ok: false, error, status: undefined, kind });
  });

  it("keeps only the newest four keys made for joins", async () => {
    const sw = loadWorker({ stored: safariTab() });
    const made: Uint8Array[] = [];
    for (let i = 0; i < 6; i++) made.push(await generated(sw));
    expect(pendingKeys(sw).map((k) => k.publicSpki)).toEqual(made.slice(2));
    expect(await sw.message({ type: "commit-join", record: { ...RECORD, publicSpki: made[0] } })).toEqual(NO_KEY_FOR_JOIN);
  });

  it("a join committed: the record is written and the channel loads with the key made for it, which no longer waits", async () => {
    const sw = loadWorker({ stored: safariTab() });
    const other = await generated(sw);
    const publicSpki = await generated(sw);
    const key = pendingKeyOf(sw, publicSpki);
    expect(await sw.message({ type: "commit-join", record: { ...RECORD, publicSpki } })).toEqual({ ok: true });
    await sw.message({ type: "reload-key" });
    expect(await probe(sw)).toEqual({ joined: true, layer_ready: true, channel: "ok", record_error: null });
    expect({
      record: sw.idb.data.get("browser"),
      held: heldKey(sw)?.privateKey === key,
      loaded: sw.programs[0].api.load.mock.calls.map((c) => [c[1], c[2] === key, c[3]]),
      stillWaiting: pendingKeys(sw).map((k) => k.publicSpki),
    }).toEqual({
      record: { ...RECORD, publicSpki },
      held: true,
      loaded: [[new Uint8Array([2]), true, publicSpki]],
      stillWaiting: [other],
    });
    expect(await described(await sw.request("/api/tasks"))).toEqual({ status: 200, channel: "1", body: "through the channel: /api/tasks" });
  });

  it("a page reloaded right after its join was committed, before it asked for the key reload: its requests go through the channel", async () => {
    const sw = loadWorker({ stored: safariTab() });
    expect(await described(await sw.request("/api/tasks"))).toEqual({ status: 200, channel: null, body: "sent directly" });
    const publicSpki = await generated(sw);
    expect(await sw.message({ type: "commit-join", record: { ...RECORD, publicSpki } })).toEqual({ ok: true });

    expect(await probe(sw)).toEqual({ joined: true, layer_ready: true, channel: "ok", record_error: null });
    expect(await described(await sw.request("/api/tasks"))).toEqual({ status: 200, channel: "1", body: "through the channel: /api/tasks" });
  });

  it("a request arriving while the join is being committed does not leave the worker at not joined", async () => {
    const sw = loadWorker({ stored: safariTab() });
    const publicSpki = await generated(sw);
    const committed = sw.message({ type: "commit-join", record: { ...RECORD, publicSpki } });
    const during = sw.request("/api/tasks");
    expect(await committed).toEqual({ ok: true });
    await during;

    expect(await probe(sw)).toEqual({ joined: true, layer_ready: true, channel: "ok", record_error: null });
    expect(await described(await sw.request("/api/tasks"))).toEqual({ status: 200, channel: "1", body: "through the channel: /api/tasks" });
  });

  it("a join for a public key this worker made no key for: refused, nothing written", async () => {
    const sw = loadWorker({ stored: safariTab() });
    expect(await sw.message({ type: "commit-join", record: RECORD })).toEqual(NO_KEY_FOR_JOIN);
    expect([...sw.idb.data.keys()]).toEqual([]);
  });

  it("a record from before, with the key in it, still loads where the worker can read it", async () => {
    const key = (await ed25519Pair()).privateKey;
    const sw = loadWorker({ stored: fakeIndexedDb({ browser: { ...RECORD, privateKey: key } }) });
    expect(await probe(sw)).toEqual({ joined: true, layer_ready: true, channel: "ok", record_error: null });
    expect(sw.programs[0].api.load.mock.calls.map((c) => c[2] === key)).toEqual([true]);
  });

  it("a record from before, in a Safari tab: the worker finds no record, and no read error", async () => {
    const sw = loadWorker({ stored: safariTab({ browser: { ...RECORD, privateKey: (await ed25519Pair()).privateKey } }) });
    expect(await probe(sw)).toEqual({ joined: false, layer_ready: false, channel: null, record_error: null });
  });

  it("a record whose key is nowhere: not joined for the page, and a request is refused, never sent directly", async () => {
    const sw = loadWorker({ stored: safariTab({ browser: RECORD }) });
    expect(await probe(sw)).toEqual({ joined: false, layer_ready: false, channel: null, record_error: null });
    expect(await described(await sw.request("/api/tasks", { headers: { Authorization: "Bearer owner-token" } }))).toEqual({
      status: 502,
      channel: "refused",
      body: NOT_STARTED,
    });
    expect(sw.network).not.toHaveBeenCalled();
  });

  it("the key held is not the record's: blocked with the detail, nothing is sent, nothing loaded", async () => {
    const sw = loadWorker({ stored: safariTab({ browser: RECORD }) });
    sw.idb.data.set("browser-key", { privateKey: (await ed25519Pair()).privateKey, publicSpki: new Uint8Array([7]) });
    sw.idb.writers.set("browser-key", "worker");
    expect(await probe(sw)).toEqual({ joined: false, layer_ready: false, channel: null, record_error: null });
    expect(await described(await sw.request("/api/tasks", { headers: { Authorization: "Bearer owner-token" } }))).toEqual({
      status: 502,
      channel: "refused",
      body: NOT_STARTED,
    });
    expect({ sentDirect: sw.network.mock.calls.length, loaded: sw.programs.flatMap((p) => p.api.load.mock.calls) }).toEqual({
      sentDirect: 0,
      loaded: [],
    });
  });
});

describe("a join page left open in another tab cannot replace the key of a browser that has joined", () => {
  it("its join is refused with the kind the page shows, and the record, the key and the channel stay", async () => {
    const sw = loadWorker({ stored: safariTab() });
    const stale = await generated(sw);
    const joined = await generated(sw);
    await sw.message({ type: "commit-join", record: { ...RECORD, publicSpki: joined } });
    const key = heldKey(sw)?.privateKey;
    expect(await sw.message({ type: "commit-join", record: { ...RECORD, keyId: "ck-stale", publicSpki: stale } })).toEqual({
      ok: false,
      error: "this browser has already joined with another key",
      status: undefined,
      kind: "key_of_another_join",
    });
    await sw.message({ type: "reload-key" });
    expect(await probe(sw)).toEqual({ joined: true, layer_ready: true, channel: "ok", record_error: null });
    expect({
      record: sw.idb.data.get("browser"),
      held: heldKey(sw)?.privateKey === key,
      loaded: sw.programs[0].api.load.mock.calls.map((c) => c[2] === key),
    }).toEqual({ record: { ...RECORD, publicSpki: joined }, held: true, loaded: [true] });
  });

  it("also against a record from before with the key in it", async () => {
    const sw = loadWorker({ stored: fakeIndexedDb() });
    const stale = await generated(sw);
    const before = { ...RECORD, privateKey: (await ed25519Pair()).privateKey };
    sw.idb.data.set("browser", before);
    expect((await sw.message({ type: "commit-join", record: { ...RECORD, publicSpki: stale } })).kind).toBe("key_of_another_join");
    expect(sw.idb.data.get("browser") === before).toBe(true);
  });

  it("a join page started after this browser joined: no key is made, so nothing goes to the station", async () => {
    const sw = loadWorker({ stored: safariTab() });
    await sw.message({ type: "commit-join", record: { ...RECORD, publicSpki: await generated(sw) } });
    expect(await sw.message({ type: "generate-key" })).toEqual({
      ok: false,
      error: "this browser has already joined with another key",
      status: undefined,
      kind: "key_of_another_join",
    });
    expect(pendingKeys(sw)).toEqual([]);
  });

  it("after leaving (the record and every key deleted), a new join is kept", async () => {
    const sw = loadWorker({ stored: safariTab() });
    await sw.message({ type: "commit-join", record: { ...RECORD, publicSpki: await generated(sw) } });
    for (const k of ["browser", "browser-key", "browser-keys-pending"]) sw.idb.data.delete(k);
    const next = await generated(sw);
    const key = pendingKeyOf(sw, next);
    expect(await sw.message({ type: "commit-join", record: { ...RECORD, publicSpki: next } })).toEqual({ ok: true });
    expect({ isNext: heldKey(sw)?.privateKey === key, publicSpki: heldKey(sw)?.publicSpki }).toEqual({ isNext: true, publicSpki: next });
  });

  it("a record from before with the key in it loads that key, not one the worker holds for the same public key", async () => {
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
});

describe("in the console served from a static host", () => {
  const STATION = "https://office.example.com";
  const shellRequest = (path: string) => `${SHELL_ORIGIN}${path}`;
  const NOT_JOINED = {
    status: 502,
    channel: "refused",
    body: JSON.stringify({
      error: { code: "channel_unavailable", message: "this browser has not joined this station's encrypted channel; nothing was sent" },
    }),
  };

  it("an API request goes through the channel of the chosen station, not of the page's own origin", async () => {
    const sw = loadWorker({ shellStation: STATION });
    const r = await sw.request(shellRequest("/api/tasks?status=open"), { headers: { Authorization: "Bearer owner-token" } });
    expect(await described(r)).toEqual({ status: 200, channel: "1", body: "through the channel: /api/tasks?status=open" });
    expect(sw.programs[0].api.load.mock.calls.map(([origin]) => origin)).toEqual([STATION]);
    expect(sw.network.mock.calls).toEqual([]);
  });

  it.each([
    ["a read", "/api/tasks", undefined],
    ["a sign-in with the password", "/api/login", { method: "POST", body: '{"password":"hunter2"}' }],
    ["the station status with something added", "/api/auth/status?x=1", undefined],
    ["the channel's own entry", "/api/channel", undefined],
    ["a request carrying a token in its URL", "/files/a.png?token=owner-token", undefined],
  ])("before joining, %s is refused and nothing is sent", async (_what, path, init) => {
    const sw = loadWorker({ joined: false, shellStation: STATION });
    expect(await described(await sw.request(shellRequest(path), init))).toEqual(NOT_JOINED);
    expect(sw.network.mock.calls).toEqual([]);
  });

  it("before joining, only the station's status is read, without a credential", async () => {
    const sw = loadWorker({ joined: false, shellStation: STATION });
    await sw.request(shellRequest("/api/auth/status"), { headers: { Authorization: "Bearer owner-token" } });
    expect(sw.network.mock.calls).toEqual([
      [`${STATION}/api/auth/status`, expect.objectContaining({ credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" })],
    ]);
    expect(sw.network.mock.calls[0][1]?.headers).toBeUndefined();
  });

  it.each([
    ...["script", "style", "worker", "iframe", "object", "embed"].map((d) => [d, "/api/chat/attachment/at-1"]),
    ["script", "/%61pi/chat/attachment/at-1"],
    ["script", "//api/chat/attachment/at-1"],
    ["script", "/assets/%2e%2e%2fapi/chat/attachment/at-1.js"],
    ["style", "/assets/x%2f..%2f..%2fapi/chat/attachment/at-1.css"],
    ["script", "/assets/notes.txt"],
    ["script", "/index.js"],
    ["script", "/assets/index-AAAAAAAA.js"],
  ])(
    "a %s is never filled from %s",
    async (destination, path) => {
      const sw = loadWorker({ shellStation: STATION });
      expect(await described(await sw.request(shellRequest(path), {}, { destination }))).toEqual({
        status: 502,
        channel: "refused",
        body: JSON.stringify({
          error: {
            code: "channel_unavailable",
            message: "this console runs only its own signed files; nothing was sent",
          },
        }),
      });
      expect(sw.programs).toEqual([]);
    },
  );

  it("the credential comes from a page of the same station, also when the page that asks is not known", async () => {
    const sw = loadWorker({ shellStation: STATION });
    sw.pages.shift();
    await sw.request(shellRequest("/api/chat/attachment/at-1?oc_auth=worker"));
    expect(sw.programs[0].api.fetch.mock.calls[0][2]).toEqual([["authorization", "Bearer credential-from-page-2"]]);
  });

  it("each station has a database of its own", async () => {
    const names = [];
    for (const shellStation of [STATION, "https://two.example.com"]) {
      const sw = loadWorker({ shellStation });
      await sw.request(shellRequest("/api/tasks"));
      names.push([...sw.idb.names]);
    }
    expect(names).toEqual([[`officraft-console ${STATION}`], ["officraft-console https://two.example.com"]]);
  });

  it.each(["/assets/index-DspwtON3.js", "/assets/index-DspwtON3.css"])("%s comes from the signed files", async (path) => {
    const sw = loadWorker({ shellStation: STATION });
    expect(await described(await sw.request(shellRequest(path), {}, { destination: "script" }))).toMatchObject({ status: 200, body: FRAME_FILES[path] });
    expect(sw.programs).toEqual([]);
  });

  it("a picture sent to the station comes through the channel", async () => {
    const sw = loadWorker({ shellStation: STATION });
    const path = "/api/chat/attachment/at-1";
    expect(await described(await sw.request(shellRequest(path), {}, { destination: "image" }))).toMatchObject({ body: `through the channel: ${path}` });
  });

  describe("a request to another address", () => {
    const answered = async (sw: Harness, url: string, sentAs = {}, init: RequestInit = {}) => {
      const r = await sw.request(url, init, sentAs);
      return r === "browser" ? r : r.type === "error" ? "refused" : r.text();
    };

    it.each([
      ["a picture", `${STATION}/api/chat/attachment/at-1?sig=s`, "image"],
      ["a picture over http", "http://office.example.com/api/chat/attachment/at-1", "image"],
      ["a picture at the name with a trailing dot", "https://office.example.com./x.png", "image"],
      ["a video", `${STATION}/api/chat/attachment/at-1?sig=s`, "video"],
      ["a style", `${STATION}/assets/x.css`, "style"],
      ["a read of the page's code", `${STATION}/api/tasks`, ""],
      ["the status", `${STATION}/api/auth/status`, ""],
      ["the status as a picture", `${STATION}/api/auth/status`, "image"],
      ["the status with something added", `${STATION}/api/auth/status?x=1`, ""],
      ["a picture over http with the port of https", "http://office.example.com:443/x.png", "image"],
      ["a picture over https with the port of http", "https://office.example.com:80/x.png", "image"],
      ["a picture of a station on this computer, over https with the port of http", "https://localhost:80/x.png", "image", "http://localhost"],
    ])("is not sent when it is the station's: %s", async (_what, url, destination, shellStation = STATION) => {
      const sw = loadWorker({ shellStation });
      expect(await answered(sw, url, { destination })).toBe("refused");
      expect(sw.network.mock.calls).toEqual([]);
    });

    it("a write to the station's status address is not sent", async () => {
      const sw = loadWorker({ shellStation: STATION });
      expect(await answered(sw, `${STATION}/api/auth/status`, {}, { method: "POST", body: "x" })).toBe("refused");
      expect(sw.network.mock.calls).toEqual([]);
    });

    it.each([
      ["a picture of another site", STATION, "https://pictures.example.org/a.png?size=2", "image"],
      ["another port of the station's host", STATION, "https://office.example.com:8443/a.png", "image"],
      ["another port of a station on this computer", "http://localhost", "http://localhost:3000/a.png", "image"],
    ])("is left to the browser: %s", async (_what, shellStation, url, destination) => {
      expect(await answered(loadWorker({ joined: false, shellStation }), url, { destination })).toBe("browser");
    });

    it("is left to the browser on the station's own console", async () => {
      expect(await loadWorker().request("https://pictures.example.org/a.png")).toBe("browser");
    });
  });

  it.each([true, false])("the page is the signed one, marked and with a policy, and its address is not sent anywhere (joined: %s)", async (joined) => {
    const sw = loadWorker({ joined, shellStation: STATION });
    const page = (await sw.request("?token=x", {}, { mode: "navigate" })) as Response;
    expect(await page.text()).toBe(
      `<head><meta name="oc-console-shell" content="${SHELL_BASE}" /><meta name="oc-console-station" content="${STATION}" /><title>console</title></head>`,
    );
    expect(page.headers.get("Content-Security-Policy")).toBe(
      "script-src 'self' ; connect-src 'self' data: blob:; worker-src 'none'; frame-src 'none'; " +
        "frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
    );
    expect(sw.network.mock.calls).toEqual([]);
  });

  it("a join nobody answers is told apart from one the station refused", async () => {
    const join = vi.fn().mockRejectedValueOnce(new Error("net/http: fetch() failed: Failed to fetch"));
    join.mockRejectedValueOnce(Object.assign(new Error("server fault"), { status: 503 }));
    const sw = loadWorker({ joined: false, shellStation: STATION, join });
    const { publicSpki } = (await sw.message({ type: "generate-key" })) as { publicSpki: Uint8Array };
    const answers = [];
    for (let i = 0; i < 2; i++) answers.push(await sw.message({ type: "password-join", password: "pw", publicSpki }));
    expect(answers.map(({ kind, status }) => ({ kind, status }))).toEqual([
      { kind: "unreachable", status: undefined },
      { kind: undefined, status: 503 },
    ]);
  });

  it("the password join talks to the chosen station", async () => {
    const sw = loadWorker({ joined: false, shellStation: STATION });
    const { publicSpki } = (await sw.message({ type: "generate-key" })) as { publicSpki: Uint8Array };
    expect(await sw.message({ type: "password-join", password: "pw", code: "123456", label: "Chrome", publicSpki })).toEqual({ ok: true });
    expect(sw.programs[0].api.join.mock.calls).toEqual([[STATION, "pw", "123456", "Chrome", publicSpki]]);
  });
});

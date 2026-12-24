// The station's console opened on the static host's origin: what the real
// worker (public/sw.js) answers a navigation and that page's requests with.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bodyOf, JOINED, loadWorker, SHELL_BASE, SHELL_ORIGIN, type Harness } from "../test/channelWorker";

const STATION = "https://office.example.com";
const CONTRACT = '<meta name="oc-console-shell-contract" content="1" />';
const STATION_PAGE = `<html><head>${CONTRACT}<script>paint()</script><link rel="icon" type="image/svg+xml" href="/logo.svg?v=1" /></head></html>`;

async function navigate(sw: Harness, query = "") {
  const r = await sw.request(`${SHELL_ORIGIN}${SHELL_BASE}${query}`, {}, { mode: "navigate", destination: "document" });
  if (r === "browser") throw new Error("the worker left the navigation to the browser");
  return { text: await r.text(), policy: r.headers.get("Content-Security-Policy") };
}

async function joinedTo(html: string, status = 200) {
  const sw = loadWorker({ shellStation: STATION });
  await sw.request(`${SHELL_ORIGIN}/api/warm-up`);
  answerWith(sw, html, status);
  return sw;
}

/** Every request the station gets through the channel is answered with this. */
function answerWith(sw: Harness, text: string, status = 200) {
  sw.programs.at(-1)!.api.fetch.mockImplementation(async () => ({ status, statusText: "", headers: [["Content-Type", "text/html"]], body: bodyOf(text) }));
}

it("a joined browser gets the station's page, marked, from the channel; its query is not sent", async () => {
  const sw = await joinedTo(STATION_PAGE);
  const page = await navigate(sw, "?login=one-time-code");
  expect(page.text).toBe(
    `<html><head><meta name="oc-console-shell" content="${SHELL_BASE}" />${CONTRACT}<script>paint()</script><link rel="icon" type="image/svg+xml" href="${SHELL_BASE}logo.svg?v=1" /></head></html>`,
  );
  expect(page.policy).toMatch(/^script-src 'self' 'sha256-[A-Za-z0-9+/]{43}='; connect-src 'self' data: blob:; worker-src 'none';/);
  expect(sw.programs[0].api.fetch.mock.lastCall?.slice(0, 2)).toEqual(["GET", "/"]);
  expect(sw.network.mock.calls).toEqual([]);
});

it.each([
  ["names no contract", "<html><head></head></html>", 200, "station-outdated", "the station's console has contract none, this page has 1"],
  ["has an older contract", STATION_PAGE.replace('content="1"', 'content="0"'), 200, "station-outdated", "the station's console has contract none, this page has 1"],
  ["has a newer contract", STATION_PAGE.replace('content="1"', 'content="2"'), 200, "page-outdated", "the station's console has contract 2, this page has 1"],
  ["has a contract that only starts the same", STATION_PAGE.replace('content="1"', 'content="10"'), 200, "page-outdated", "the station's console has contract 10, this page has 1"],
  ["is no console", "nothing here", 200, null, "the station did not answer with its console page"],
  ["is an error", STATION_PAGE, 500, null, "the station's console page answered HTTP 500"],
])("a station page that %s is not opened, and the static host's page can say why", async (_what, html, status, mismatch, why) => {
  const sw = await joinedTo(html, status);
  expect((await navigate(sw)).text).toBe("sent directly");
  expect(sw.network.mock.calls.map(([url]) => url)).toEqual([`${SHELL_ORIGIN}${SHELL_BASE}`]);
  expect(await sw.message({ type: "status" })).toMatchObject({ station_page_error: why, station_page_mismatch: mismatch });
  expect([...sw.kept.keys()]).toEqual([]);
});

// The contract number has no single source (AGENTS.md); both files are the real ones.
it("the worker opens a station of its own version, whose page is index.html", async () => {
  const sw = await joinedTo(readFileSync(join(__dirname, "../../index.html"), "utf8"));
  expect((await navigate(sw)).text).toContain('<meta name="oc-console-shell"');
  expect(await sw.message({ type: "status" })).toMatchObject({ station_page_error: null, station_page_mismatch: null });
});

it("once the station was updated, the next visit opens it and the old explanation is gone", async () => {
  const sw = await joinedTo("<head>");
  await navigate(sw);
  answerWith(sw, STATION_PAGE);
  expect((await navigate(sw)).text).toContain('<meta name="oc-console-shell"');
  expect(await sw.message({ type: "status" })).toMatchObject({ station_page_error: null, station_page_mismatch: null });
});

it("the page's file name in the address opens the console as well", async () => {
  const sw = await joinedTo(STATION_PAGE);
  expect((await navigate(sw, "index.html")).text).toContain('<meta name="oc-console-shell"');
});

it("before joining, the static host's page is served and the station's files are refused", async () => {
  const sw = loadWorker({ joined: false, shellStation: STATION });
  expect((await navigate(sw)).text).toBe("sent directly");
  expect(await sw.request(`${SHELL_ORIGIN}/assets/index.js`, {}, { destination: "script" })).toMatchObject({ status: 502 });
  expect(sw.network).toHaveBeenCalledTimes(1);
});

describe("storage that fails", () => {
  /** Cache Storage that can no longer list what it holds. */
  const failing = () => Object.assign(new Map<string, Map<string, Response>>(), { keys: () => { throw new Error("storage unavailable"); } });

  it("still opens the console, whose script comes from the channel", async () => {
    const sw = loadWorker({ shellStation: STATION, kept: failing() });
    await sw.request(`${SHELL_ORIGIN}/api/warm-up`);
    answerWith(sw, STATION_PAGE);
    expect((await navigate(sw)).text).toContain('<meta name="oc-console-shell"');
    answerWith(sw, "console 1");
    const script = await sw.request(`${SHELL_ORIGIN}/assets/index-DspwtON3.js`, {}, { destination: "script" });
    expect(await (script as Response).text()).toBe("console 1");
  });
});

describe("a station that never answers", () => {
  afterEach(() => vi.useRealTimers());

  it("after 20 s leaves the static host's page, which can say why", async () => {
    const sw = await joinedTo(STATION_PAGE);
    sw.programs[0].api.fetch.mockImplementation(() => new Promise(() => undefined));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let page = "";
    const opening = navigate(sw).then(({ text }) => (page = text));
    await vi.advanceTimersByTimeAsync(19_900);
    expect(page).toBe("");
    await vi.advanceTimersByTimeAsync(200);
    await opening;
    expect(page).toBe("sent directly");
    vi.useRealTimers();
    expect(await sw.message({ type: "status" })).toMatchObject({ station_page_error: "the station did not answer within 20 s" });
  });
});

it.each([
  ["a form sent to the console's address", "", "POST"],
  ["another file under the page's path", "channel/build.js", "GET"],
  ["a folder under it", "notes/", "GET"],
])("%s is left to the static host", async (_what, path, method) => {
  const sw = await joinedTo(STATION_PAGE);
  const before = sw.programs[0].api.fetch.mock.calls.length;
  expect(await sw.request(`${SHELL_ORIGIN}${SHELL_BASE}${path}`, { method }, { mode: "navigate", destination: "document" })).toBe("browser");
  expect(sw.programs[0].api.fetch.mock.calls).toHaveLength(before);
});

it("the page's scripts come from the channel, the shell's own files from the static host", async () => {
  const sw = loadWorker({ shellStation: STATION });
  const script = await sw.request(`${SHELL_ORIGIN}/assets/index.js`, {}, { destination: "script" });
  expect(await (script as Response).text()).toBe("through the channel: /assets/index.js");
  expect(await sw.request(`${SHELL_ORIGIN}${SHELL_BASE}assets/index.js`, {}, { destination: "script" })).toBe("browser");
  expect(await sw.request(`${SHELL_ORIGIN}/assets/worker.js`, {}, { destination: "worker" })).toMatchObject({ status: 502 });
});

describe("the station's hashed files", () => {
  const SCRIPT = "/assets/index-DspwtON3.js";

  async function load(sw: Harness, path: string, init: RequestInit = {}) {
    const r = await sw.request(`${SHELL_ORIGIN}${path}`, init, { destination: path === SCRIPT ? "script" : "" });
    if (r === "browser") throw new Error("the worker left the file to the browser");
    const text = await r.text().catch((err: Error) => err.message);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return text;
  }
  /** How many requests the station got for `path`. */
  const asked = (sw: Harness, path: string) =>
    sw.programs.flatMap((p) => p.api.fetch.mock.calls).filter(([, p]) => p === path).length;

  /** A browser that opened the console and loaded its script once. */
  async function opened(page = STATION_PAGE) {
    const sw = await joinedTo(page);
    await navigate(sw);
    answerWith(sw, "console 1");
    expect(await load(sw, SCRIPT)).toBe("console 1");
    return sw;
  }

  it("are asked for once, also after the worker restarted, while the page is asked for every time", async () => {
    const sw = await opened();
    const restarted = loadWorker({ shellStation: STATION, kept: sw.kept });
    await restarted.request(`${SHELL_ORIGIN}/api/warm-up`);
    expect(await load(restarted, SCRIPT)).toBe("console 1");
    answerWith(restarted, STATION_PAGE);
    await navigate(restarted);
    expect(await load(restarted, SCRIPT)).toBe("console 1");
    expect([asked(sw, SCRIPT), asked(restarted, SCRIPT), asked(sw, "/"), asked(restarted, "/")]).toEqual([1, 0, 1, 1]);
  });

  it("of an older version are dropped once the station serves another page", async () => {
    const sw = await opened();
    answerWith(sw, STATION_PAGE.replace("paint()", "paint(2)"));
    await navigate(sw);
    expect([...sw.kept.values()].map((c) => [...c.keys()])).toEqual([[]]);
    answerWith(sw, "console 2");
    expect(await load(sw, SCRIPT)).toBe("console 2");
  });

  it.each([
    ["another station", { station: "https://new.example.com", browser: JOINED.browser }],
    ["the same address with another key", { station: STATION, browser: { ...JOINED.browser, serverFingerprint: "another" } }],
  ])("never run for %s", async (_what, now) => {
    const sw = await opened();
    // Without the message that drops them: the name alone must keep them apart.
    for (const [k, v] of Object.entries(now)) sw.idb.data.set(k, v);
    const next = loadWorker({ stored: sw.idb, shellStation: now.station, kept: sw.kept });
    await next.request(`${SHELL_ORIGIN}/api/warm-up`);
    answerWith(next, "the other console");
    expect(await load(next, SCRIPT)).toBe("the other console");
    answerWith(next, STATION_PAGE);
    await navigate(next);
    expect([...next.kept.values()].map((c) => [...c.keys()])).toEqual([[]]);
  });

  it("are dropped when the browser leaves the station", async () => {
    const sw = await opened();
    await sw.message({ type: "station-changed" });
    expect([...sw.kept.keys()]).toEqual([]);
  });

  it.each([
    ["a file without a hash in its name", "/logo.svg", {}, 200],
    ["an address that adds a query", `${SCRIPT}?v=2`, {}, 200],
    ["a part of a file", SCRIPT, { headers: { Range: "bytes=0-1" } }, 200],
    ["an error answer", "/assets/gone-DspwtON3.js", {}, 404],
  ])("%s is not kept", async (_what, path, init, status) => {
    const sw = await joinedTo(STATION_PAGE);
    await navigate(sw);
    answerWith(sw, "x", status);
    await load(sw, path, init);
    await load(sw, path, init);
    expect(asked(sw, path)).toBe(2);
  });

  it("an API answer is not kept", async () => {
    const sw = await joinedTo(STATION_PAGE);
    await navigate(sw);
    for (let i = 0; i < 2; i++) await sw.request(`${SHELL_ORIGIN}/api/assets/index-DspwtON3.js`);
    expect(asked(sw, "/api/assets/index-DspwtON3.js")).toBe(2);
  });

  it("one that broke off on the way is not kept", async () => {
    const sw = await joinedTo(STATION_PAGE);
    await navigate(sw);
    sw.programs[0].api.fetch.mockImplementationOnce(async () => ({
      status: 200, statusText: "", headers: [], body: { read: () => Promise.reject(new Error("connection lost")), cancel: () => undefined },
    }));
    expect(await load(sw, SCRIPT)).toBe("encrypted channel stream failed");
    answerWith(sw, "console 1");
    expect(await load(sw, SCRIPT)).toBe("console 1");
  });
});

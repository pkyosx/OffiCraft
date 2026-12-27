// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bundle, FRAME_PAGE, FRAME_URL, frameBrowser, signingKey, type Bundle } from "../src/test/frameWorker";

const [MAIN, SPARE, OTHER] = [signingKey(), signingKey(), signingKey()];
const STATION = "https://office.example.com";
const STATION_TWO = "https://two.example.com";
const saw: unknown[][] = [];

let browser: ReturnType<typeof frameBrowser>;

beforeEach(() => {
  saw.length = 0;
  vi.stubGlobal("consoleSaw", saw);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  browser = frameBrowser([MAIN, SPARE]);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

let presses = 0;
/** One press of Connect, later than every one before it. */
const open = (station = STATION) => browser.message({ ocFrame: "open", station, at: ++presses });
const status = () => browser.message({ ocFrame: "status" });

/** A browser that has opened release 1 (sequence 100) of the station. */
async function opened(): Promise<Bundle> {
  const release = bundle("release 1", 100, MAIN);
  browser.stations.set(STATION, release);
  expect(await open()).toEqual({});
  expect((await browser.load()).text).toBe("the page of release 1");
  browser.network.length = 0;
  return release;
}

/** The same bundle, with one file's bytes replaced on the way. */
function altered(release: Bundle, path: string): Bundle {
  return { ...release, files: new Map(release.files).set(release.hashOf(path), new TextEncoder().encode("saw(['altered code ran'])")) };
}

describe("a station's console opens only when its signature is right", () => {
  it.each([["main", MAIN], ["spare", SPARE]])("signed with the %s key: it opens", async (_which, key) => {
    browser.stations.set(STATION, bundle("release 1", 100, key));
    expect(await open()).toEqual({});
    const page = await browser.load();
    expect(page.text).toBe("the page of release 1");
    expect(await browser.request("/assets/app.js", page.id)).toBe("the script of release 1");
    expect(await status()).toEqual({ station: STATION, problem: null });
  });

  const good = () => bundle("release 1", 100, MAIN);
  const text = (b: Bundle) => new TextDecoder().decode(b.signed);
  const withSigned = (signed: string): Bundle => ({ ...good(), signed: new TextEncoder().encode(signed) });
  it.each([
    ["signed with a key the frame does not have", () => bundle("release 1", 100, OTHER), "signature", "the signature does not match"],
    ["whose manifest was altered", () => withSigned(text(good()).replace('"sequence":100', '"sequence":101')), "signature", "the signature does not match"],
    ["whose signature is not base64", () => withSigned(text(good()).replace(/^[^\n]*/, "%%%")), "signature", expect.stringMatching(/^the signature cannot be read: /)],
    ["without a signature", () => withSigned("no line end"), "signature", "the manifest has no signature"],
    ["in a manifest format the frame does not know", () => bundle("release 1", 100, MAIN, { format: 2 }), "format", "manifest format 2"],
    ["with an altered page", () => altered(good(), "/index.html"), "changed", "/index.html"],
    ["with an altered script", () => altered(good(), "/assets/app.js"), "changed", "/assets/app.js"],
    ["with an altered worker", () => altered(good(), "/sw.js"), "changed", "/sw.js"],
  ])("%s: refused, never run, and not chosen", async (_what, served, kind, detail) => {
    browser.stations.set(STATION, served());
    expect(await open()).toEqual({ problem: { kind, detail } });
    expect(await status()).toEqual({ station: undefined, problem: null });
    expect((await browser.load()).text).toBe(FRAME_PAGE);
    expect(saw).toEqual([]);
  });

  it.each([
    ["does not answer", "unreachable" as const, "unreachable", "TypeError: Failed to fetch"],
    ["fails", { status: 502 }, "unreachable", "HTTP 502"],
    ["has no signed console", { status: 404 }, "unsigned", "HTTP 404"],
  ])("a station that %s: the page can say so", async (_what, station, kind, detail) => {
    browser.stations.set(STATION, station);
    expect(await open()).toEqual({ problem: { kind, detail } });
  });
});

describe("a browser that has used the station", () => {
  it.each([
    ["an altered script", (r: Bundle) => altered(r, "/assets/app.js"), "/assets/app.js"],
    ["an altered worker", (r: Bundle) => altered(r, "/sw.js"), "/sw.js"],
  ])("an update with %s is refused, and the kept console does not stand in for it", async (_what, alter, path) => {
    await opened();
    browser.stations.set(STATION, alter(bundle("release 2", 200, MAIN)));
    expect((await browser.load()).text).toBe(FRAME_PAGE);
    expect(await status()).toEqual({ station: STATION, problem: { kind: "changed", detail: path } });
    expect(saw).toEqual([]);
  });

  it("asks only for the manifest and the frame's page when nothing changed", async () => {
    await opened();
    expect((await browser.load()).text).toBe("the page of release 1");
    expect(browser.network).toEqual([`${STATION}/console-bundle/manifest`]);
  });

  it.each(["unreachable" as const, { status: 502 }])("opens the kept console when the station is silent (%s)", async (silent) => {
    await opened();
    browser.stations.set(STATION, silent);
    expect((await browser.load()).text).toBe("the page of release 1");
    expect(await status()).toEqual({ station: STATION, problem: null });
  });

  it("does so after the worker was stopped too", async () => {
    await opened();
    browser.stations.set(STATION, "unreachable");
    browser.restartWorker();
    expect((await browser.load()).text).toBe("the page of release 1");
  });

  it.each([
    ["has no signed console any more", { status: 404 }, "unsigned", "HTTP 404"],
    ["answers with a wrong signature", bundle("release 1", 100, OTHER), "signature", "the signature does not match"],
  ])("does not open it when the station %s", async (_what, station, kind, detail) => {
    await opened();
    browser.stations.set(STATION, station);
    expect((await browser.load()).text).toBe(FRAME_PAGE);
    expect(await status()).toEqual({ station: STATION, problem: { kind, detail } });
  });

  it("replaces a kept file that was altered in the browser's storage", async () => {
    const release = await opened();
    const hash = release.hashOf("/assets/app.js");
    browser.stores.files.set(hash, new TextEncoder().encode("altered in storage"));
    const page = await browser.load();
    expect(await browser.request("/assets/app.js", page.id)).toBe("the script of release 1");
    expect(browser.stores.files.get(hash)).toEqual(release.files.get(hash));
  });

  it.each(["/index.html", "/assets/app.js"])("does not open while the station is silent when the kept %s was altered", async (path) => {
    const release = await opened();
    browser.stores.files.set(release.hashOf(path), new TextEncoder().encode("altered in storage"));
    browser.stations.set(STATION, "unreachable");
    expect((await browser.load()).text).toBe(FRAME_PAGE);
    expect(await status()).toMatchObject({ problem: { kind: "unreachable" } });
  });

  it("does not run a kept manifest that was altered in the browser's storage, and says that the station is silent", async () => {
    await opened();
    const [key, kept] = [...browser.stores.kv].find(([k]) => k.startsWith("bundle "))! as [string, { station: string; signed: Uint8Array }];
    browser.stores.kv.set(key, { ...kept, signed: bundle("release 1", 100, OTHER).signed });
    browser.stations.set(STATION, "unreachable");
    browser.restartWorker();
    expect((await browser.load()).text).toBe(FRAME_PAGE);
    expect(await status()).toMatchObject({ problem: { kind: "unreachable" } });
  });

  it("is told that a station is silent, not that it was altered, when the key of the kept console was replaced", async () => {
    await opened();
    browser.stations.set(STATION_TWO, bundle("two", 1, SPARE));
    browser.republishedWith([SPARE]);
    browser.stations.set(STATION, "unreachable");
    const problem = { kind: "unreachable", detail: "TypeError: Failed to fetch" };
    expect(await open()).toEqual({ problem });
    // Tidied, the kept console is gone.
    await open(STATION_TWO);
    await browser.load();
    expect(await open()).toEqual({ problem });
  });

  it("refuses an older release, on every load, and opens the same or a newer one", async () => {
    await opened();
    browser.stations.set(STATION, bundle("release 0", 99, MAIN));
    for (let i = 0; i < 2; i++) {
      expect((await browser.load()).text).toBe(FRAME_PAGE);
      expect(await status()).toEqual({ station: STATION, problem: { kind: "older", detail: "99 < 100" } });
    }
    browser.stations.set(STATION, bundle("release 1 again", 100, MAIN));
    expect((await browser.load()).text).toBe("the page of release 1 again");
    expect(await status()).toEqual({ station: STATION, problem: null });
    browser.stations.set(STATION, bundle("release 2", 101, MAIN));
    expect((await browser.load("index.html")).text).toBe("the page of release 2");
  });

  it("does not wait for a station that never answers: after 10 s the kept console opens", async () => {
    await opened();
    const limit = new AbortController();
    const limits: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (limits.push(ms), limit.signal));
    browser.stations.set(STATION, "silent");
    const loading = browser.load();
    await vi.waitFor(() => expect(limits).toEqual([10_000]));
    limit.abort(new DOMException("timed out", "TimeoutError"));
    expect((await loading).text).toBe("the page of release 1");
  });

  it("keeps nothing of a file that broke off on the way, and gets it whole the next time", async () => {
    await opened();
    const next = bundle("release 2", 200, MAIN);
    browser.stations.set(STATION, { ...next, breaksOff: next.hashOf("/assets/app.js") });
    expect((await browser.load()).text).toBe("the page of release 1");
    expect(browser.stores.files.has(next.hashOf("/assets/app.js"))).toBe(false);
    browser.stations.set(STATION, next);
    expect((await browser.load()).text).toBe("the page of release 2");
  });

  it("remembers the highest release per station", async () => {
    await opened();
    browser.stations.set(STATION_TWO, bundle("two", 1, MAIN));
    expect(await open(STATION_TWO)).toEqual({});
    expect((await browser.load()).text).toBe("the page of two");
  });

  it("a page keeps its release while the next load gets the new one, also after the worker was stopped", async () => {
    await opened();
    const before = await browser.load();
    browser.stations.set(STATION, bundle("release 2", 200, MAIN));
    const after = await browser.load();
    for (let i = 0; i < 2; i++) {
      expect(await browser.request("/assets/app.js", before.id)).toBe("the script of release 1");
      expect(await browser.request("/assets/app.js", after.id)).toBe("the script of release 2");
      browser.restartWorker();
    }
  });

  it("forgets a release once no window runs it", async () => {
    const first = await opened();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60_000 });
    browser.stations.set(STATION, bundle("release 2", 200, MAIN));
    await browser.load();
    expect([...browser.stores.files.keys()]).toContain(first.hashOf("/index.html"));
    browser.closeWindow("window-1");
    await browser.load();
    expect([...browser.stores.files.keys()]).not.toContain(first.hashOf("/index.html"));
    expect([...browser.stores.kv.keys()].filter((k) => k.startsWith("bundle "))).toHaveLength(1);
  });

  it("tidies up although an older frame's key, which signed one kept release, is gone", async () => {
    await opened();
    browser.stations.set(STATION_TWO, bundle("two", 1, SPARE));
    await open(STATION_TWO);
    await browser.load();
    browser.republishedWith([SPARE]);
    await browser.load();
    expect([...browser.stores.kv.keys()].filter((k) => k.startsWith("bundle "))).toEqual([expect.stringContaining(STATION_TWO)]);
  });
});

it("a stopped worker answers an open page from storage alone, and hands its messages and pushes on", async () => {
  const release = await opened();
  await browser.load();
  browser.network.length = 0;
  browser.restartWorker();
  expect(await browser.request("/api/tasks", "window-1", { headers: { authorization: "Bearer one" } })).toBe(`release 1 of ${STATION}`);
  expect(await browser.request("/assets/app.js", "window-1")).toBe("the script of release 1");
  browser.restartWorker();
  expect(await browser.message({ type: "status" }, "window-1")).toMatchObject({ from: STATION, release: "release 1" });
  browser.restartWorker();
  for (const type of ["push", "notificationclick", "notificationclose", "pushsubscriptionchange", "sync", "periodicsync"]) await browser.event(type);
  expect(saw).toEqual([
    [STATION, "release 1", "request", "/api/tasks", "Bearer one"],
    [STATION, "release 1", "push"],
    [STATION, "release 1", "notificationclick"],
    [STATION, "release 1", "notificationclose"],
    [STATION, "release 1", "pushsubscriptionchange"],
    [STATION, "release 1", "sync"],
    [STATION, "release 1", "periodicsync"],
  ]);
  expect((globalThis as unknown as { consoleTold: boolean[] }).consoleTold).toEqual([true, true, true, true, true, true, true, false]);
  expect(browser.network).toEqual([]);
  expect(release.files.size).toBe(4);
});

it("two stations open at once: each page gets its own files, and its requests and windows reach only its own console", async () => {
  await opened();
  browser.stations.set(STATION_TWO, bundle("two", 5, MAIN));
  await open(STATION_TWO);
  expect((await browser.load()).id).toBe("window-2");
  for (let i = 0; i < 2; i++) {
    saw.length = 0;
    const answers = await Promise.all(["window-1", "window-2"].flatMap((id) => [
      browser.request("/assets/app.js", id),
      browser.request("/api/tasks", id, { headers: { authorization: `Bearer ${id}` } }),
      browser.message({ type: "status" }, id),
    ]));
    expect(answers).toEqual([
      "the script of release 1", `release 1 of ${STATION}`, { from: STATION, release: "release 1", windows: ["window-1"] },
      "the script of two", `two of ${STATION_TWO}`, { from: STATION_TWO, release: "two", windows: ["window-2"] },
    ]);
    expect(saw.sort()).toEqual([
      [STATION, "release 1", "request", "/api/tasks", "Bearer window-1"],
      [STATION_TWO, "two", "request", "/api/tasks", "Bearer window-2"],
    ]);
    browser.restartWorker();
  }
});

it("a message that cannot be read goes to the console of the page that sent it", async () => {
  await opened();
  browser.stations.set(STATION_TWO, bundle("two", 5, MAIN));
  await open(STATION_TWO);
  await browser.load();
  await browser.event("messageerror", "window-1");
  await browser.event("messageerror", "window-of-nobody");
  expect(saw).toEqual([[STATION, "release 1", "messageerror"]]);
});

it("a page's own request for a station's manifest is left to the browser, which can then ask about the local network", async () => {
  const manifest = "http://localhost:7755/console-bundle/manifest";
  expect(await browser.request(manifest, "window-of-the-frame")).toBe("browser");
  await opened();
  expect(await browser.request(manifest, "window-1")).toBe("browser");
  expect(await browser.request("/console-bundle/manifest", "window-1")).toBe("network error");
});

describe("a station that was left for another before it opened", () => {
  it("does not become the one the next load opens, and its page is told", async () => {
    const slow = bundle("slow", 1, MAIN);
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    browser.stations.set(STATION, { ...slow, fileAfter: { [slow.hashOf("/sw.js")]: held } });
    browser.stations.set(STATION_TWO, bundle("two", 1, MAIN));
    const left = open();
    expect(await open(STATION_TWO)).toEqual({});
    finish();
    expect(await left).toEqual({ problem: { kind: "replaced", detail: "another station was chosen meanwhile" } });
    expect(await status()).toEqual({ station: STATION_TWO, problem: null });
    expect(await open()).toEqual({});
    expect((await browser.load()).text).toBe("the page of slow");
  });

  it("does not come back in place of the later one when its page asks again", async () => {
    const [slow, two] = [bundle("slow", 1, MAIN), bundle("two", 1, MAIN)];
    const finish: Record<string, () => void> = {};
    for (const [station, release] of [[STATION, slow], [STATION_TWO, two]] as const) {
      const held = new Promise<void>((resolve) => (finish[station] = resolve));
      browser.stations.set(station, { ...release, fileAfter: { [release.hashOf("/sw.js")]: held } });
    }
    const first = { ocFrame: "open", station: STATION, at: ++presses };
    const left = browser.message(first);
    const chosen = open(STATION_TWO);
    const again = browser.message(first);
    finish[STATION_TWO]();
    expect(await chosen).toEqual({});
    finish[STATION]();
    const refused = { problem: { kind: "replaced", detail: "another station was chosen meanwhile" } };
    expect([await left, await again]).toEqual([refused, refused]);
    expect(await status()).toEqual({ station: STATION_TWO, problem: null });
  });
});

describe("what never reaches the static host", () => {
  it.each([
    ["a request the console does not answer", "/not-answered", "window-1"],
    ["a request the console fails on", "/throws", "window-1"],
    ["a request of a page no console belongs to", "/api/tasks", "window-of-nobody"],
  ])("%s, also after the worker was stopped", async (_what, address, clientId) => {
    await opened();
    for (let i = 0; i < 2; i++) {
      expect(await browser.request(address, clientId, { headers: { authorization: "Bearer one" } })).toBe("network error");
      browser.restartWorker();
    }
    expect(browser.network).toEqual([]);
  });

  it.each(["?login=one-time-code", "?frame&login=one-time-code", "index.html?login=one-time-code"])("the query of the page's address: %s", async (query) => {
    await browser.load(query);
    expect(browser.network).toEqual([FRAME_URL]);
    await opened();
    await browser.load(query);
    expect(browser.network.join()).not.toContain("one-time-code");
  });

  it.each(["/", "/api/", "/api/console/"])("anything, from a frame published at %s, where it could not tell the two apart", async (base) => {
    browser = frameBrowser([MAIN], base);
    browser.stations.set(STATION, bundle("release 1", 100, MAIN));
    expect(await open()).toEqual({
      problem: { kind: "failed", detail: "this page must be published in a folder, not at the top of its site or in /api/" },
    });
    expect(browser.network).toEqual([]);
  });
});

it("asks a station for its files without cookies, address of the page, redirects or cached copies", async () => {
  await opened();
  const toStation = browser.askedWith.filter((init) => init?.signal);
  expect(toStation.length).toBeGreaterThan(4);
  for (const init of toStation) {
    expect(init).toEqual({ cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal: expect.anything() });
  }
});

it("a new worker takes over at once only where none serves yet: open tabs keep theirs", async () => {
  browser.install();
  expect(browser.registration.takeovers).toBe(1);
  browser.registration.active = {};
  browser.install();
  expect(browser.registration.takeovers).toBe(1);
});

it("asked twice to open a station, it opens it once and answers both", async () => {
  browser.stations.set(STATION, bundle("release 1", 100, MAIN));
  expect(await Promise.all([open(), open()])).toEqual([{}, {}]);
  expect(browser.network.filter((url) => url.endsWith("/manifest"))).toHaveLength(1);
  expect(new Set(browser.network).size).toBe(browser.network.length);
});

it("a page's requests are answered while the console is still making that page", async () => {
  await opened();
  void browser.load("?held");
  await vi.waitFor(async () => expect(await browser.request("/assets/app.js", "window-2")).toBe("the script of release 1"));
});

it("a browser that does not name the page it opens gets the reason, not a console without its files", async () => {
  await opened();
  expect((await browser.load("", { named: false })).text).toBe(FRAME_PAGE);
  expect(await status()).toEqual({ station: STATION, problem: { kind: "unsupported", detail: "this browser does not name the page it opens" } });
});

it("storage that never answers: after 3 s the frame's page opens and says so, and a station is not left waiting", async () => {
  await opened();
  browser.storage.silent = true;
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  const problem = { kind: "failed", detail: "this browser's storage does not answer" };
  for (const [asking, answer] of [
    [browser.load().then((page) => page.text), FRAME_PAGE],
    [status(), { station: undefined, problem }],
    [open(), { problem }],
  ] as const) {
    let answered: unknown = "nothing yet";
    void asking.then((a) => (answered = a));
    await vi.advanceTimersByTimeAsync(3000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(answered).toEqual(answer));
    vi.useFakeTimers({ toFake: ["setTimeout"] });
  }
});

describe("one answer of the browser that never comes", { timeout: 30_000 }, () => {
  const TIMERS = { toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] } as const;
  /** The checks of signatures and hashes end in real time, however far the timers
   * were moved on: what comes after one is waited for, not given a number of turns.
   * It gives up after 10 s, and the expectation that follows says what is missing. */
  const until = async (done: () => boolean) => {
    const giveUp = performance.now() + 10_000;
    while (!done() && performance.now() < giveUp) await new Promise((resolve) => setImmediate(resolve));
  };
  /** Loses the nth database that is opened from now on; the count so far. */
  function lose(nth: number) {
    let count = 0;
    Object.defineProperty(browser.storage, "silent", { get: () => ++count === nth, configurable: true });
    return () => count;
  }
  /** A load that has come to tidying, where the list of windows waits for `listed`. */
  async function loadTidyingUntil(listed: Promise<void>) {
    let asked = false;
    Object.defineProperty(browser.listing, "after", { get: () => ((asked = true), listed), configurable: true });
    const loading = browser.load();
    await until(() => asked);
    Object.defineProperty(browser.listing, "after", { value: undefined });
    return { loading };
  }

  it("of storage, at any step of an opening: that load ends within 30 s, and the next one opens", async () => {
    for (let nth = 1, asked = nth; nth <= asked; nth++) {
      browser = frameBrowser([MAIN, SPARE]);
      await opened();
      browser.restartWorker();
      const count = lose(nth);
      vi.useFakeTimers({ toFake: [...TIMERS.toFake] });
      let [first, second, next] = ["", "", ""];
      void browser.load().then((page) => (first = page.text));
      await until(() => count() >= nth);
      void browser.load().then((page) => (second = page.text));
      await vi.advanceTimersByTimeAsync(31_000);
      await until(() => first !== "" && second !== "");
      expect({ nth, first }).toEqual({ nth, first: expect.stringMatching(/^the (page of release 1|frame's own page)$/) });
      void browser.load().then((page) => (next = page.text));
      await until(() => next !== "");
      expect({ nth, next }).toEqual({ nth, next: "the page of release 1" });
      asked = Math.min(count(), 12);
      expect(asked).toBeGreaterThan(5);
      vi.useRealTimers();
    }
  });

  it("while tidying: a reload and another station wait 30 s at most", async () => {
    await opened();
    browser.stations.set(STATION_TWO, bundle("two", 1, MAIN));
    vi.useFakeTimers({ toFake: [...TIMERS.toFake] });
    await loadTidyingUntil(new Promise(() => {}));
    browser.network.length = 0;
    let page = "";
    let answer: unknown;
    void browser.load().then((loaded) => (page = loaded.text));
    void open(STATION_TWO).then((a) => (answer = a));
    await vi.advanceTimersByTimeAsync(29_000);
    expect({ page, answer, network: browser.network }).toEqual({ page: "", answer: undefined, network: [] });
    await vi.advanceTimersByTimeAsync(2000);
    await until(() => page !== "" && answer !== undefined);
    expect({ page, answer }).toEqual({ page: "the page of release 1", answer: {} });
  });

  it("only late, because the device was suspended for minutes in between: the station still opens", async () => {
    // As after a suspension: each timer that is due fires once.
    const due = new Set<() => void>();
    vi.stubGlobal("setInterval", (fn: () => void) => (due.add(fn), fn));
    vi.stubGlobal("clearInterval", (fn: () => void) => due.delete(fn));
    vi.stubGlobal("setTimeout", (fn: () => void) => (due.add(fn), fn));
    await opened();
    let listed = () => {};
    const { loading } = await loadTidyingUntil(new Promise<void>((resolve) => (listed = resolve)));
    expect(due.size).toBeGreaterThan(0);
    for (const fire of [...due]) fire();
    await new Promise((resolve) => setImmediate(resolve));
    expect(console.warn).not.toHaveBeenCalled();
    listed();
    expect((await loading).text).toBe("the page of release 1");
    expect(console.warn).not.toHaveBeenCalled();
  });
});

it("storage without its stores: the frame's page opens and says so", async () => {
  await opened();
  browser.storage.beforeTransaction = () => {
    throw new DOMException("no such store", "NotFoundError");
  };
  expect((await browser.load()).text).toBe(FRAME_PAGE);
  expect(await open()).toEqual({ problem: { kind: "failed", detail: "no such store" } });
});

it("before a station is chosen, storage that answers again leaves no message behind", async () => {
  browser.storage.silent = true;
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  const loading = browser.load();
  await vi.advanceTimersByTimeAsync(3000);
  vi.useRealTimers();
  expect((await loading).text).toBe(FRAME_PAGE);
  browser.storage.silent = false;
  await browser.load();
  expect(await status()).toEqual({ station: undefined, problem: null });
});

describe("tidying", () => {
  const bundlesKept = () => [...browser.stores.kv.keys()].filter((k) => k.startsWith("bundle "));

  it("keeps the last console of a station whose pages were closed long ago", async () => {
    await opened();
    browser.closeWindow("window-1");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60_000 });
    browser.stations.set(STATION_TWO, bundle("two", 1, MAIN));
    await open(STATION_TWO);
    await browser.load();
    browser.stations.set(STATION, "unreachable");
    expect(await open()).toEqual({});
    expect((await browser.load()).text).toBe("the page of release 1");
  });

  it("keeps the console of a page that is just opening, which the browser does not list yet", async () => {
    await opened();
    browser.closeWindow("window-1");
    browser.stations.set(STATION, bundle("release 2", 200, MAIN));
    await browser.load();
    browser.restartWorker();
    expect(await browser.request("/assets/app.js", "window-1")).toBe("the script of release 1");
  });

  it("does not take the files another tab is downloading", async () => {
    await opened();
    const two = bundle("two", 1, MAIN);
    let release = () => {};
    const workerHeld = new Promise<void>((resolve) => (release = resolve));
    browser.stations.set(STATION_TWO, { ...two, fileAfter: { [two.hashOf("/sw.js")]: workerHeld } });
    const opening = open(STATION_TWO);
    await vi.waitFor(() => expect(browser.stores.files.has(two.hashOf("/index.html"))).toBe(true));
    await browser.load();
    release();
    expect(await opening).toEqual({});
    browser.stations.set(STATION_TWO, "unreachable");
    expect((await browser.load()).text).toBe("the page of two");
  });

  it("is over before another station's files are fetched", async () => {
    await opened();
    browser.stations.set(STATION_TWO, bundle("two", 1, MAIN));
    let listed = () => {};
    browser.listing.after = new Promise<void>((resolve) => (listed = resolve));
    const loading = browser.load();
    await vi.waitFor(() => expect(browser.network).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const opening = open(STATION_TWO);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(browser.network.filter((url) => url.startsWith(STATION_TWO))).toEqual([]);
    listed();
    expect((await loading).text).toBe("the page of release 1");
    expect(await opening).toEqual({});
  });

  it("reads what is kept as it is at one moment", async () => {
    await opened();
    let writes = 0;
    // Something is written before each transaction, in front of what is there.
    browser.storage.beforeTransaction = () => void browser.stores.kv.set(`bundle  ${900 - writes++}`, { station: "x", signed: new Uint8Array() });
    await browser.load();
    browser.storage.beforeTransaction = undefined;
    expect(console.warn).not.toHaveBeenCalled();
    browser.stations.set(STATION, "unreachable");
    browser.restartWorker();
    expect((await browser.load()).text).toBe("the page of release 1");
  });

  it("counts a manifest whose signature line was rewritten on the way as the same console", async () => {
    const release = await opened();
    for (const before of [" ", "  "]) {
      browser.stations.set(STATION, { ...release, signed: new Uint8Array([...new TextEncoder().encode(before), ...release.signed]) });
      expect((await browser.load()).text).toBe("the page of release 1");
    }
    expect(bundlesKept()).toHaveLength(1);
  });

  it("keeps a console that was signed again with the key a later frame still has", async () => {
    await opened();
    browser.stations.set(STATION, bundle("release 1", 100, SPARE));
    await browser.load();
    browser.republishedWith([SPARE]);
    browser.stations.set(STATION, "unreachable");
    expect((await browser.load()).text).toBe("the page of release 1");
  });
});

it("`?frame` is the frame's own page although a station is chosen", async () => {
  await opened();
  expect((await browser.load("?frame")).text).toBe(FRAME_PAGE);
});

it.each([
  ["a form sent to the page's address", "/repo/", "POST"],
  ["another page of the static host", "/repo/notes/", "GET"],
])("%s is left to the browser", async (_what, address, method) => {
  await opened();
  expect(await browser.request(address, "", { mode: "navigate", method }, "window-2")).toBe("browser");
});

it("the frame's own files are left to the browser, also while storage does not answer", async () => {
  await opened();
  expect(await browser.request("/repo/logo.svg", "window-1")).toBe("browser");
  browser.restartWorker();
  browser.storage.silent = true;
  expect(await browser.request("/repo/frame.js", "window-2")).toBe("browser");
});

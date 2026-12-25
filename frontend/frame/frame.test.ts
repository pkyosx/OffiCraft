import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PAGE = readFileSync(join(__dirname, "index.html"), "utf8");
const SCRIPT = readFileSync(join(__dirname, "frame.js"), "utf8");
const STATION = "https://office.example.com";

interface Problem { kind: string; detail?: string }
interface Worker {
  status?: { station?: string; problem?: Problem | null };
  open?: { problem?: Problem };
  refusesToRegister?: string;
  silent?: boolean;
  /** The browser ends the worker while it works on this many messages. */
  endsDuring?: number;
  /** Until when the answer to "status" is held back. */
  statusAfter?: Promise<unknown>;
}

let asked: Record<string, unknown>[];
let replaced: string[];
let registered: unknown[][];
/** What the window itself asked for, and what became of it. */
let fetched: unknown[][];
let windowRequest: () => Promise<unknown>;
let page: { hash: string; pathname: string; search: string; replace: (to: string) => void };

async function openPage(address: string, worker: Worker = {}, language = "zh-TW") {
  document.body.innerHTML = PAGE.slice(PAGE.indexOf("<main"), PAGE.indexOf("<script"));
  const url = new URL(address, "https://name.github.io/repo/");
  page = { hash: url.hash, pathname: url.pathname, search: url.search, replace: () => undefined };
  // Its timers outlive a test: what they ask later must not count in the next one.
  const [askedHere, replacedHere] = [asked, replaced];
  page.replace = (to) => void replacedHere.push(to);
  const active = {
    postMessage: (message: Record<string, unknown>, [port]: MessagePort[]) => {
      askedHere.push(message);
      const lost = message.ocFrame === "open" && worker.endsDuring && worker.endsDuring-- > 0;
      if (message.ocFrame === "status" && worker.statusAfter) return void worker.statusAfter.then(() => port.postMessage({ problem: null, ...worker.status }));
      if (!worker.silent && !lost) port.postMessage(message.ocFrame === "status" ? { problem: null, ...worker.status } : (worker.open ?? {}));
    },
  };
  const serviceWorker = {
    register: async (...how: unknown[]) => {
      registered.push(how);
      if (worker.refusesToRegister) throw new TypeError(worker.refusesToRegister);
    },
    ready: Promise.resolve({ active }),
  };
  const fetchFromWindow = (...how: unknown[]) => (fetched.push(how), windowRequest());
  new Function("navigator", "location", "fetch", SCRIPT)({ language, serviceWorker }, page, fetchFromWindow);
  await settled();
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
const field = () => document.querySelector("input")!;
const button = () => document.querySelector("button")!;
const visible = (selector: string) => document.querySelector(selector)!.closest("[hidden]") === null;
/** When Connect was pressed. */
const PRESSED: number = expect.any(Number);
const problem = () => (visible("#problem") ? document.querySelector<HTMLElement>("#problem")!.dataset.kind : null);

async function connect(typed: string) {
  field().value = typed;
  field().dispatchEvent(new Event("input"));
  button().click();
  await settled();
}

beforeEach(() => {
  asked = [];
  replaced = [];
  registered = [];
  fetched = [];
  windowRequest = async () => undefined;
  sessionStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("a first visit asks for the station; the button waits for an address, and the station opens once it was checked", async () => {
  await openPage("");
  expect({ value: field().value, disabled: button().disabled, problem: problem(), shown: visible("main") }).toEqual({
    value: "", disabled: true, problem: null, shown: true,
  });
  await connect("office.example.com/anything");
  expect(asked).toEqual([{ ocFrame: "status" }, { ocFrame: "open", station: STATION, at: PRESSED }]);
  expect(replaced).toEqual(["/repo/"]);
});

describe("the browser's question about the local network", () => {
  const send = async () => {
    await openPage("");
    field().value = "http://localhost:7755";
    field().dispatchEvent(new Event("input"));
    button().click();
  };
  const OPEN = { ocFrame: "open", station: "http://localhost:7755", at: PRESSED };

  it("Connect sends the one request it is asked for, without credentials; nothing does before", async () => {
    await openPage("#station=https%3A%2F%2Fother.example.com");
    expect(fetched).toEqual([]);
    await connect(STATION);
    expect(fetched).toEqual([[
      "https://office.example.com/console-bundle/manifest",
      { cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" },
    ]]);
  });

  it("the worker opens the station once it was answered", async () => {
    let allow = (_: unknown) => {};
    windowRequest = () => new Promise((resolve) => (allow = resolve));
    await send();
    await settled();
    expect({ asked, label: button().textContent }).toEqual({ asked: [{ ocFrame: "status" }], label: "連線中…" });
    allow(new Response("whatever it says", { status: 500 }));
    await settled();
    expect(asked[1]).toEqual(OPEN);
    expect(replaced).toEqual(["/repo/"]);
  });

  it("the worker tries also when that request fails", async () => {
    windowRequest = () => Promise.reject(new TypeError("Failed to fetch"));
    await send();
    await settled();
    expect(asked[1]).toEqual(OPEN);
    expect(replaced).toEqual(["/repo/"]);
  });

  it("is waited for 20 s, and the press still counts from its own time", async () => {
    windowRequest = () => new Promise(() => {});
    await openPage("");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    field().value = STATION;
    field().dispatchEvent(new Event("input"));
    const at = Date.now();
    button().click();
    await vi.advanceTimersByTimeAsync(19_900);
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(asked.slice(1)).toEqual([{ ocFrame: "open", station: STATION, at }]);
  });

  it("the page's policy lets the request go to every address Connect accepts, and to no other plain http", () => {
    const policy = /Content-Security-Policy" content="([^"]*)"/.exec(PAGE)![1];
    expect(policy.split("; ").find((rule) => rule.startsWith("connect-src"))).toBe("connect-src https: http://localhost:* http://127.0.0.1:*");
  });
});

describe("the address a person types", () => {
  it.each([
    ["office.example.com", STATION],
    ["  https://Office.Example.com./x?a=1#b ", STATION],
    ["https://office.example.com:8443", "https://office.example.com:8443"],
    ["HTTPS:/office.example.com:443", STATION],
    ["http://localhost:7755", "http://localhost:7755"],
    ["http://127.0.0.1:7755/", "http://127.0.0.1:7755"],
    ["localhost:7755", "http://localhost:7755"],
    ["127.0.0.1:7755/#tasks", "http://127.0.0.1:7755"],
    ["https://localhost:7755", "https://localhost:7755"],
    ["localhost.example.com", "https://localhost.example.com"],
    ["localhost:443", "http://localhost:443"],
    ["localhost:80", "http://localhost"],
    ["office.example.com..", STATION],
  ])("%s", async (typed, station) => {
    await openPage("");
    await connect(typed);
    expect(asked[1]).toEqual({ ocFrame: "open", station, at: PRESSED });
    // What the field shows from then on is what is being opened.
    expect(field().value).toBe(station);
  });

  it.each([
    "http://office.example.com", "http://127.0.0.1.evil.example", "http://192.168.1.5:7755", "ftp://office.example.com", "javascript:alert(1)", "https://user:pw@office.example.com",
    "office.example.com@evil.example", "office example.com", "https://",
  ])("%s is refused, and nothing is asked", async (typed) => {
    await openPage("");
    await connect(typed);
    expect(problem()).toBe("address");
    expect(asked).toEqual([{ ocFrame: "status" }]);
  });
});

describe("a link that names a station", () => {
  const link = "#station=https%3A%2F%2Fother.example.com";

  it.each([
    ["in a new browser", {}],
    ["in a browser that uses another station", { station: STATION }],
    ["in one whose own station did not open", { station: STATION, problem: { kind: "older" } }],
  ])("%s: only fills the field and says so", async (_what, status) => {
    await openPage(link, { status });
    expect(field().value).toBe("https://other.example.com");
    expect(visible("#from-link")).toBe(true);
    expect(problem()).toBeNull();
    expect({ asked, replaced }).toEqual({ asked: [{ ocFrame: "status" }], replaced: [] });
    await connect("mine.example.com");
    expect(asked[1]).toEqual({ ocFrame: "open", station: "https://mine.example.com", at: PRESSED });
  });

  it.each([
    ["a line end", "https://evil.example\n", "https://evil.example"],
    ["control characters around it", "\r\n\thttps://evil.example\u00a0", "https://evil.example"],
    ["a path like another station", "evil.example/https://office.example.com", "https://evil.example"],
    ["a backslash before another station", "evil.example\\@office.example.com", "https://evil.example"],
    ["a query and fragment", "https://evil.example?https://office.example.com#office.example.com", "https://evil.example"],
    ["letters that look like others", "https://\u043effice.example.com", "https://xn--ffice-iye.example.com"],
    ["a full-width full stop", "https://office\uff0eexample.com.evil.example", "https://office.example.com.evil.example"],
    ["characters that are not drawn", "https://of\u00adfice.example.com", STATION],
    ["capitals, a port and a trailing dot", "HTTPS://Office.Example.com.:443/", STATION],
  ])("written with %s: shows the address that Connect opens, and says that a link filled it in", async (_what, named, station) => {
    await openPage(`#station=${encodeURIComponent(named)}`);
    expect(field().value).toBe(station);
    expect(visible("#from-link")).toBe(true);
    button().click();
    await settled();
    expect(asked[1]).toEqual({ ocFrame: "open", station, at: PRESSED });
  });

  it.each([
    "javascript:alert(1)", "http://office.example.com", "https://office.example.com@evil.example", "https://office.example.com%2F@evil.example",
    "https://\u202emoc.elpmaxe.eciffo", "https://office.example.com\u2066.evil.example", "https://office.example.com\n.evil.example", "https://office.example.com evil.example", "\u0000https://evil.example",
  ])("that names no usable address (%j) fills in nothing", async (named) => {
    await openPage(`#station=${encodeURIComponent(named)}`);
    expect({ shown: visible("main"), value: field().value, note: visible("#from-link"), disabled: button().disabled }).toEqual({
      shown: true, value: "", note: false, disabled: true,
    });
  });

  it("whose address is longer than the field: the note shows all of it", async () => {
    const long = "https://office.example.com.sign-in.of-another-site.example";
    const width = vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(500);
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(270);
    await openPage(`#station=${encodeURIComponent(long)}`);
    expect(document.querySelector("#from-link b")!.textContent).toBe(long);
    expect(visible("#from-link b")).toBe(true);
    width.mockReturnValue(270);
    window.dispatchEvent(new Event("resize"));
    expect(visible("#from-link b")).toBe(false);
  });

  it("followed while a station is being opened, does not change the address shown", async () => {
    await openPage("", { endsDuring: 1 });
    await connect(STATION);
    page.hash = link;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect({ value: field().value, label: button().textContent }).toEqual({ value: STATION, label: "連線中…" });
  });

  it("the note goes once the person changes the address", async () => {
    await openPage(link);
    field().value = "https://mine.example.com";
    field().dispatchEvent(new Event("input"));
    expect(visible("#from-link")).toBe(false);
  });

  it.each([STATION, `${STATION}/`])("naming the station that did not open (%s), still shows why", async (named) => {
    await openPage(`#station=${encodeURIComponent(named)}`, { status: { station: STATION, problem: { kind: "older" } } });
    expect(problem()).toBe("older");
  });

  it("followed while the page is open, fills the field", async () => {
    await openPage("");
    page.hash = link;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(field().value).toBe("https://other.example.com");
  });

  it.each(["#station=%", "#station=", `#station=${"a".repeat(1025)}`, "#stations=x"])("that cannot be read (%s) leaves the page usable", async (hash) => {
    await openPage(hash);
    expect({ shown: visible("main"), value: field().value }).toEqual({ shown: true, value: "" });
  });
});

describe("a station that did not open", () => {
  const KINDS = ["unreachable", "unsigned", "signature", "changed", "older", "format", "replaced", "failed"];

  it.each(KINDS.flatMap((kind) => [[kind, "zh-TW"], [kind, "en-US"]]))("%s, %s: says what happened and what to do, and another station can be entered", async (kind, language) => {
    await openPage("", { status: { station: STATION, problem: { kind, detail: "the detail" } } }, language);
    expect(problem()).toBe(kind);
    expect(document.querySelector("#problem h1")!.textContent).not.toBe("");
    expect([...document.querySelectorAll("#problem li")].map((li) => li.textContent)).not.toEqual([]);
    expect(document.querySelector("#problem small")!.textContent).toBe(language === "en-US" ? "Technical detail: the detail" : "技術細節：the detail");
    expect({ value: field().value, disabled: button().disabled }).toEqual({ value: STATION, disabled: false });
    await connect("two.example.com");
    expect(asked[1]).toEqual({ ocFrame: "open", station: "https://two.example.com", at: PRESSED });
    expect(replaced).toEqual(["/repo/"]);
  });

  it("each kind has its own title", async () => {
    const titles = new Set<string>();
    for (const kind of [...KINDS, "a kind of a later worker"]) {
      await openPage("", { status: { station: STATION, problem: { kind } } });
      titles.add(document.querySelector("#problem h1")!.textContent!);
    }
    // An altered manifest and an altered file read the same to a person, and an
    // unknown kind reads as "failed".
    expect(titles.size).toBe(KINDS.length - 1);
  });

  it("refused when connecting: stays on the page with the address, ready to try again", async () => {
    await openPage("", { open: { problem: { kind: "signature", detail: "x" } } });
    await connect(STATION);
    expect({ problem: problem(), value: field().value, disabled: button().disabled, label: button().textContent, replaced }).toEqual({
      problem: "signature", value: STATION, disabled: false, label: "連線", replaced: [],
    });
  });
});

describe("the line for a first visit", () => {
  it.each([["zh-TW", "輸入你平常打開 OffiCraft 的網址。"], ["en-US", "Enter the address you use to open your OffiCraft."]])("%s: says which address to enter", async (language, text) => {
    await openPage("", {}, language);
    expect({ text: document.querySelector("#hint")!.textContent, shown: visible("#hint") }).toEqual({ text, shown: true });
  });

  it.each([
    ["beside a message", "", { status: { problem: { kind: "unreachable" } } }],
    ["beside the note about a link", "#station=https%3A%2F%2Fother.example.com", {}],
    ["to a person who has used a station here", "?frame", { status: { station: STATION } }],
  ])("is not shown %s", async (_when, address, worker) => {
    await openPage(address, worker);
    expect(visible("#hint")).toBe(false);
  });

  it("comes back when the message goes", async () => {
    await openPage("", { open: { problem: { kind: "unreachable" } } });
    await connect(STATION);
    expect(visible("#hint")).toBe(false);
    field().dispatchEvent(new Event("input"));
    expect(visible("#hint")).toBe(true);
  });
});

it("the browser is told to look for a new worker and its keys past its own cache", async () => {
  await openPage("");
  expect(registered).toEqual([["sw.js", { updateViaCache: "none" }]]);
});

describe("while a station is being opened", () => {
  /** Presses Connect, with a clock the test moves. */
  async function connecting(worker: Worker) {
    await openPage("", worker);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    field().value = STATION;
    field().dispatchEvent(new Event("input"));
    button().click();
    await vi.advanceTimersByTimeAsync(0);
  }
  const delivered = () => new Promise((resolve) => setImmediate(() => setImmediate(resolve)));

  it("the worker is asked again when the browser ended it, and the station opens", async () => {
    await connecting({ endsDuring: 1 });
    await vi.advanceTimersByTimeAsync(3900);
    await delivered();
    expect({ asked: asked.length, replaced }).toEqual({ asked: 2, replaced: [] });
    await vi.advanceTimersByTimeAsync(100);
    await delivered();
    // Not the time it is asked again: the worker would take that for a newer press.
    const pressed = { ocFrame: "open", station: STATION, at: Date.now() - 4000 };
    expect(asked.slice(1)).toEqual([pressed, pressed]);
    expect(replaced).toEqual(["/repo/"]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(3);
  });

  it("a download longer than the worker's own limits is waited for; without any answer the page says so and can try again", async () => {
    await connecting({ endsDuring: 1000 });
    await vi.advanceTimersByTimeAsync(150_000);
    await delivered();
    expect({ problem: problem(), label: button().textContent }).toEqual({ problem: null, label: "連線中…" });
    await vi.advanceTimersByTimeAsync(30_000);
    await delivered();
    expect({ problem: problem(), label: button().textContent, disabled: button().disabled, readOnly: field().readOnly }).toEqual({
      problem: "failed", label: "連線", disabled: false, readOnly: false,
    });
    const before = asked.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(before);
  });
});

it("the worker is not asked again when its 10 s for a manifest end", async () => {
  await openPage("", { endsDuring: 1000 });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  field().value = STATION;
  field().dispatchEvent(new Event("input"));
  button().click();
  await vi.advanceTimersByTimeAsync(9000);
  const before = asked.length;
  await vi.advanceTimersByTimeAsync(2000);
  expect(asked).toHaveLength(before);
});

describe("an answer to the first question that comes late", () => {
  it.each([
    ["with the station in use", { station: STATION, problem: null }],
    ["with an old message", { station: STATION, problem: { kind: "older" } }],
  ])("%s changes nothing once the person pressed Connect", async (_what, status) => {
    let answer = (_: unknown) => {};
    await openPage("", { status, statusAfter: new Promise((resolve) => (answer = resolve)), endsDuring: 1 });
    await connect("two.example.com");
    answer(null);
    await settled();
    expect({ replaced, problem: problem(), label: button().textContent, value: field().value }).toEqual({
      replaced: [], problem: null, label: "連線中…", value: "https://two.example.com",
    });
  });

  it("nor when that station already did not open", async () => {
    let answer = (_: unknown) => {};
    await openPage("", { status: { station: STATION }, statusAfter: new Promise((resolve) => (answer = resolve)), open: { problem: { kind: "unsigned" } } });
    await connect("two.example.com");
    answer(null);
    await settled();
    expect({ replaced, problem: problem() }).toEqual({ replaced: [], problem: "unsigned" });
  });
});

describe("a browser that blocks site data", () => {
  const blocked = () => vi.stubGlobal("sessionStorage", { getItem: refuse, setItem: refuse, removeItem: refuse });
  const refuse = () => {
    throw new DOMException("Access is denied for this document.", "SecurityError");
  };
  afterEach(() => vi.unstubAllGlobals());

  it("shows why the console cannot open", async () => {
    blocked();
    await openPage("", { refusesToRegister: "blocked" });
    expect({ shown: visible("main"), problem: problem() }).toEqual({ shown: true, problem: "unsupported" });
  });

  it("does not load itself again without the mark that stops it", async () => {
    blocked();
    await openPage("", { status: { station: STATION } });
    expect({ replaced, shown: visible("main"), problem: problem() }).toEqual({ replaced: [], shown: true, problem: "failed" });
  });
});

it("a browser that cannot run the worker is told so, also when the person tries again", async () => {
  await openPage("", { refusesToRegister: "blocked" });
  expect(problem()).toBe("unsupported");
  await connect(STATION);
  expect(problem()).toBe("unsupported");
  expect(button().disabled).toBe(false);
});

it("`?frame` shows the address of the station in use and does not go back to it", async () => {
  await openPage("?frame", { status: { station: STATION } });
  expect({ value: field().value, problem: problem(), replaced }).toEqual({ value: STATION, problem: null, replaced: [] });
});

describe("loaded past the worker", () => {
  /** The load of a page that has been open for this long. */
  const load = (open: number) => {
    vi.spyOn(performance, "now").mockReturnValue(open);
    return openPage("", { status: { station: STATION } });
  };

  it("loads again once, then says that the console did not open", async () => {
    await load(0);
    expect({ replaced, problem: problem() }).toEqual({ replaced: ["/repo/"], problem: null });
    await load(0);
    expect({ replaced, problem: problem() }).toEqual({ replaced: ["/repo/"], problem: "failed" });
  });

  it("loads again each time a person does it, when the console had opened in between", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let i = 1; i <= 4; i++) {
      await load(0);
      expect({ times: replaced.length, problem: problem() }).toEqual({ times: i, problem: null });
      vi.setSystemTime(Date.now() + 1500);
    }
  });

  it("says so too when the second load was slow", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await load(0);
    vi.setSystemTime(Date.now() + 60_000);
    await load(60_000);
    expect(problem()).toBe("failed");
  });
});

it("a worker that never answers does not leave the page empty", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const opening = openPage("", { silent: true });
  await vi.advanceTimersByTimeAsync(2900);
  await opening;
  expect(visible("main")).toBe(false);
  await vi.advanceTimersByTimeAsync(200);
  expect(visible("main")).toBe(true);
});

it.each([["zh-TW", "zh-Hant", "站台網址", "連線"], ["zh", "zh-Hant", "站台網址", "連線"], ["en-US", "en", "Station address", "Connect"], ["ja", "en", "Station address", "Connect"]])(
  "a browser in %s", async (language, lang, label, action) => {
    await openPage("", {}, language);
    expect([document.documentElement.lang, document.querySelector("label")!.textContent, button().textContent]).toEqual([lang, label, action]);
  },
);

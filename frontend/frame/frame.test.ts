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
}

let asked: Record<string, unknown>[];
let replaced: string[];
let page: { hash: string; pathname: string; search: string; replace: (to: string) => void };

async function openPage(address: string, worker: Worker = {}, language = "zh-TW") {
  document.body.innerHTML = PAGE.slice(PAGE.indexOf("<main"), PAGE.indexOf("<script"));
  const url = new URL(address, "https://name.github.io/repo/");
  page = { hash: url.hash, pathname: url.pathname, search: url.search, replace: (to) => void replaced.push(to) };
  const active = {
    postMessage: (message: Record<string, unknown>, [port]: MessagePort[]) => {
      asked.push(message);
      if (!worker.silent) port.postMessage(message.ocFrame === "status" ? { problem: null, ...worker.status } : (worker.open ?? {}));
    },
  };
  const serviceWorker = {
    register: async () => {
      if (worker.refusesToRegister) throw new TypeError(worker.refusesToRegister);
    },
    ready: Promise.resolve({ active }),
  };
  new Function("navigator", "location", SCRIPT)({ language, serviceWorker }, page);
  await settled();
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
const field = () => document.querySelector("input")!;
const button = () => document.querySelector("button")!;
const visible = (selector: string) => document.querySelector(selector)!.closest("[hidden]") === null;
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
  sessionStorage.clear();
});
afterEach(() => vi.useRealTimers());

it("a first visit asks for the station; the button waits for an address, and the station opens once it was checked", async () => {
  await openPage("");
  expect({ value: field().value, disabled: button().disabled, problem: problem(), shown: visible("main") }).toEqual({
    value: "", disabled: true, problem: null, shown: true,
  });
  await connect("office.example.com/anything");
  expect(asked).toEqual([{ ocFrame: "status" }, { ocFrame: "open", station: STATION }]);
  expect(replaced).toEqual(["/repo/"]);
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
  ])("%s", async (typed, station) => {
    await openPage("");
    await connect(typed);
    expect(asked[1]).toEqual({ ocFrame: "open", station });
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
    expect(asked[1]).toEqual({ ocFrame: "open", station: "https://mine.example.com" });
  });

  it("the note goes once the person changes the address", async () => {
    await openPage(link);
    field().value = "https://mine.example.com";
    field().dispatchEvent(new Event("input"));
    expect(visible("#from-link")).toBe(false);
  });

  it("naming the station that did not open, still shows why", async () => {
    await openPage(`#station=${encodeURIComponent(STATION)}`, { status: { station: STATION, problem: { kind: "older" } } });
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

  it("with an address that cannot be used is refused when the person connects", async () => {
    await openPage("#station=javascript%3Aalert(1)");
    button().click();
    await settled();
    expect(problem()).toBe("address");
    expect(asked).toEqual([{ ocFrame: "status" }]);
  });
});

describe("a station that did not open", () => {
  const KINDS = ["unreachable", "unsigned", "signature", "changed", "older", "format", "failed"];

  it.each(KINDS.flatMap((kind) => [[kind, "zh-TW"], [kind, "en-US"]]))("%s, %s: says what happened and what to do, and another station can be entered", async (kind, language) => {
    await openPage("", { status: { station: STATION, problem: { kind, detail: "the detail" } } }, language);
    expect(problem()).toBe(kind);
    expect(document.querySelector("#problem h1")!.textContent).not.toBe("");
    expect([...document.querySelectorAll("#problem li")].map((li) => li.textContent)).not.toEqual([]);
    expect(document.querySelector("#problem small")!.textContent).toBe(language === "en-US" ? "Technical detail: the detail" : "技術細節：the detail");
    expect({ value: field().value, disabled: button().disabled }).toEqual({ value: STATION, disabled: false });
    await connect("two.example.com");
    expect(asked[1]).toEqual({ ocFrame: "open", station: "https://two.example.com" });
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

it("loaded past the worker, it loads again once, then says that the console did not open", async () => {
  await openPage("", { status: { station: STATION } });
  expect(replaced).toEqual(["/repo/"]);
  await openPage("", { status: { station: STATION } });
  expect(replaced).toEqual(["/repo/"]);
  expect(problem()).toBe("failed");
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

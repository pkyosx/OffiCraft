// The console served from a static host, from the first visit to the console:
// the pages, the startup guard and the real worker (public/sw.js) together.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";

vi.hoisted(() => vi.stubGlobal("__OC_CONSOLE_SHELL__", true));
vi.mock("../api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api")>()), USE_MOCK: false }));

import { authedAttachmentUrl, httpApi } from "../api/http";
import { TOKEN_KEY } from "../api/auth";
import { signInMustNotGoDirect, startChannelGuard, type ChannelBlockReason } from "../channel/browserChannel";
import { credentialRoute, setCredentialRoute, whenCredentialMaySend } from "../channel/channelCredential";
import { ChannelBlockedPage } from "../components/ChannelBlockedPage";
import { ConsoleShellLinkedStation } from "../components/ConsoleShellStation";
import { LoginPage } from "../components/LoginPage";
import { ProfileDropdown } from "../components/ProfileDropdown";
import { I18nProvider } from "../i18n";
import { attachmentShareLinkUrl } from "../lib/shareLink";
import { passkeysSupported } from "../lib/webauthn";
import { api } from "../api";
import { fakeIndexedDb, type FakeIndexedDb } from "../test/fakeIndexedDb";
import { failure, loadWorker, SHELL_ORIGIN, type GoCall, type Harness } from "../test/channelWorker";
import { watchStationLinks } from "./stationLink";

const STATION = "https://office.example.com";
const READY = { password_set: true, mfa_required: false, password_join_available: true, passkey_join_available: true };
const JOIN_ANSWER = { key_id: "ck-1", status: "active", server_public_key: new Uint8Array([48, 42]), token: "owner-token" };

let idb: FakeIndexedDb;
let sw: Harness;
let direct: { url: string; body: unknown }[];
let status: () => Promise<Response>;
let reload: ReturnType<typeof vi.fn>;

function openShell(join: GoCall = async () => JOIN_ANSWER) {
  idb = fakeIndexedDb();
  sw = loadWorker({ joined: false, shellStation: null, stored: idb, join });
  vi.stubGlobal("indexedDB", idb);
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      controller: sw.controller,
      ready: Promise.resolve({ active: sw.controller }),
      getRegistration: async () => ({ active: sw.controller }),
      register: async () => ({}),
      addEventListener: vi.fn(),
    },
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  direct = [];
  status = async () => new Response(JSON.stringify(READY));
  reload = vi.fn();
  const real = window.location;
  vi.stubGlobal("location", new Proxy({ reload } as unknown as Location, {
    get: (own, k) => (k === "reload" ? own.reload : Reflect.get(real, k)),
    set: (_own, k, v) => Reflect.set(real, k, v),
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith("/__channel/")) return sw.request(`${SHELL_ORIGIN}${url}`);
      direct.push({ url, body: init?.body ?? null });
      return status();
    }),
  );
  openShell();
});

afterEach(() => {
  cleanup();
  setCredentialRoute("none");
  vi.unstubAllGlobals();
  vi.stubGlobal("__OC_CONSOLE_SHELL__", true);
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  delete (navigator as unknown as Record<string, unknown>).credentials;
});

function show(reason: ChannelBlockReason) {
  return render(<I18nProvider><ChannelBlockedPage reason={reason} detail="" /></I18nProvider>);
}

async function enterStation(typed: string) {
  const utils = show("station-not-chosen");
  fireEvent.change(utils.getByLabelText("站台網址"), { target: { value: typed } });
  fireEvent.click(utils.getByRole("button", { name: "連線" }));
  return utils;
}

async function joinWithPassword() {
  const utils = show("enforce-not-joined");
  await waitFor(() => expect(utils.getByLabelText("密碼")).toHaveProperty("disabled", false));
  fireEvent.change(utils.getByLabelText("密碼"), { target: { value: "hunter2" } });
  fireEvent.click(utils.getByRole("button", { name: "登入" }));
  return utils;
}

/** Without this no page would offer a passkey, whatever its origin. */
function browserWithPasskeys() {
  vi.stubGlobal("PublicKeyCredential", class {
    static parseCreationOptionsFromJSON() {}
    static parseRequestOptionsFromJSON() {}
  });
  Object.defineProperty(navigator, "credentials", { configurable: true, value: { create: vi.fn(), get: vi.fn() } });
  expect(passkeysSupported()).toBe(true);
}

it("from the first visit to the console, only the station's status is asked outside the worker", async () => {
  expect(await startChannelGuard()).toEqual({ kind: "blocked", reason: "station-not-chosen", detail: "" });
  await enterStation("office.example.com/anything");
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(idb.data.get("station")).toBe(STATION);
  cleanup();

  expect(await startChannelGuard()).toEqual({ kind: "blocked", reason: "enforce-not-joined", detail: "" });
  browserWithPasskeys();
  const join = await joinWithPassword();
  expect(join.getByTestId("console-shell-connected").textContent).toBe("office.example.com更換");
  expect(join.queryByRole("button", { name: /通行密鑰/ })).toBeNull();
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
  expect(sw.programs[0].api.join.mock.calls.map(([origin, password]) => [origin, password])).toEqual([[STATION, "hunter2"]]);
  expect(localStorage.getItem(TOKEN_KEY)).toBe("owner-token");
  cleanup();

  expect(await startChannelGuard()).toEqual({ kind: "ok" });
  expect(credentialRoute()).toBe("worker");
  expect(authedAttachmentUrl("/api/chat/attachment/at-1")).toBe("/api/chat/attachment/at-1?oc_auth=worker");
  expect(direct).toEqual([
    { url: `${STATION}/api/auth/status`, body: null },
    { url: `${STATION}/api/auth/status`, body: null },
  ]);
  expect(sw.network.mock.calls).toEqual([]);
});

it.each([
  ["not an address", undefined, "網址格式不對請輸入像 office.example.com 這樣的網址。"],
  ["http://office.example.com", undefined, "站台網址必須是 https只有這台電腦自己的站台（localhost 或 127.0.0.1）可以用 http。"],
  [STATION, () => Promise.reject(new TypeError("Failed to fetch")), "連不上這個站台請確認網址和網路，再試一次。可能的原因"],
  [STATION, async () => new Response("<html>"), "這不是 OffiCraft 站台這個網址有回應，但不是 OffiCraft。請確認網址。"],
  [STATION, async () => new Response('{"password_set":true}'), "這個站台還不能用密碼加入新的瀏覽器（例如升級後 Owner 還沒有用密碼登入過）。先在已加入的瀏覽器用密碼登入一次，之後這裡就能用密碼加入。"],
  [STATION, async () => new Response('{"password_set":true,"password_join_disabled":true}'), "這個站台目前無法用密碼加入瀏覽器，登入也不會改變這一點。請到 server 主機查看 server 的啟動紀錄；使用說明的〈Troubleshooting and FAQ〉頁〈Encrypted channel〉一節說明該怎麼處理。"],
])("a station that cannot be used (%s) is explained and not kept: %#", async (typed, answer, text) => {
  if (answer) status = answer;
  const utils = await enterStation(typed);
  expect((await utils.findByRole("alert")).textContent).toBe(text);
  expect(idb.data.has("station")).toBe(false);
  expect(reload).not.toHaveBeenCalled();
});

it("the possible causes of an unreachable station open on request", async () => {
  status = () => Promise.reject(new TypeError("Failed to fetch"));
  const utils = await enterStation(STATION);
  fireEvent.click(await utils.findByRole("button", { name: "可能的原因" }));
  expect(utils.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "網址打錯，或站台沒有開著",
    "這台裝置的網路不通",
    "站台還沒有允許從這個網頁連線，請站長開啟",
  ]);
});

it("the profile menu names the station and offers another one after the menu closes", async () => {
  idb.data.set("station", STATION);
  await startChannelGuard();
  const menu = (open: boolean, onClose: () => void) => (
    <I18nProvider>
      <ProfileDropdown open={open} onClose={onClose} userName="Owner" setOwnerName={() => undefined} ownerAvatarUrl="" uploadOwnerAvatar={async () => undefined} removeOwnerAvatar={async () => undefined} />
    </I18nProvider>
  );
  const utils = render(menu(true, () => utils.rerender(menu(false, () => undefined))));
  fireEvent.click(utils.getByRole("button", { name: /更換站台\s*office\.example\.com/ }));
  expect(utils.queryByRole("menu")).toBeNull();
  fireEvent.click(within(utils.getByTestId("console-shell-change-confirm")).getByRole("button", { name: "更換站台" }));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(idb.data.has("station")).toBe(false);
});

it("a station without enforce mode refuses the join, and the page says what to turn on", async () => {
  openShell(() => Promise.reject(Object.assign(new Error("enforce mode is off on this station"), { status: 409 })));
  idb.data.set("station", STATION);
  await startChannelGuard();
  const utils = await joinWithPassword();
  await utils.findByText("這個站台還沒有開啟「強制加密」，所以不能從這裡加入。請先在站台自己的控制台開啟，再回來重試。");
  expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
});

async function openedConsole() {
  idb.data.set("station", STATION);
  await startChannelGuard();
  await joinWithPassword();
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  cleanup();
}

it("when the station refuses this browser's key, the person joins again at the same station", async () => {
  await openedConsole();
  sw.programs[0].api.check.mockRejectedValue(failure("the station refused this browser's key", "key_refused"));
  const guard = await startChannelGuard();
  expect(guard).toEqual({ kind: "blocked", reason: "key-removed", detail: "the station refused this browser's key" });

  const refused = render(<I18nProvider><ChannelBlockedPage reason="key-removed" detail='{"error":{"code":"forbidden"}}' /></I18nProvider>);
  expect(refused.container.textContent).not.toContain("forbidden");
  expect(refused.container.textContent).toContain("站台不再接受這個瀏覽器的加密通道金鑰。可能是站長關閉了從這個網頁開啟站台的功能、換了網頁的網址，或重設過金鑰。按「重新加入」，再輸入一次密碼；如果連不上，請問站長。");
  fireEvent.click(refused.getByRole("button", { name: "重新加入" }));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
  expect([...idb.data.keys()]).toEqual(["station"]);
  cleanup();

  sw.programs[0].api.check.mockResolvedValue(true);
  expect(await startChannelGuard()).toEqual({ kind: "blocked", reason: "enforce-not-joined", detail: "" });
  await joinWithPassword();
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(3));
  cleanup();
  expect(await startChannelGuard()).toEqual({ kind: "ok" });
});

it("joining again at a station that no longer allows this page says what may be wrong, and offers another station", async () => {
  idb.data.set("station", STATION);
  await startChannelGuard();
  status = () => Promise.reject(new TypeError("Failed to fetch"));
  const utils = show("enforce-not-joined");
  const alert = await utils.findByRole("alert");
  expect(alert.textContent).toBe("連不上這個站台請確認網址和網路，再試一次。可能的原因");
  expect(utils.getByRole("button", { name: "更換站台" })).toBeTruthy();
  status = async () => new Response(JSON.stringify(READY));
  fireEvent.click(utils.getByRole("button", { name: "重試" }));
  await waitFor(() => expect(utils.getByLabelText("密碼")).toHaveProperty("disabled", false));
});

it.each([
  ["refused for a reason the page has no words for", Object.assign(new Error("<b>call this number</b>"), { status: 503 }), "站台沒有完成這次登入。技術細節：HTTP 503"],
  ["never answered", new Error("net/http: fetch() failed: Failed to fetch"), "無法經加密通道連上站台，請確認連線後再試。"],
])("a join the station %s is explained without the station's own words", async (_what, err, text) => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  openShell(() => Promise.reject(err));
  idb.data.set("station", STATION);
  await startChannelGuard();
  const utils = await joinWithPassword();
  expect((await utils.findByRole("alert")).textContent).toBe(text);
});

it.each([
  ["zh", "station-outdated", "這個站台的版本太舊，不能從這個網頁開啟。請站長更新站台，再按「重新載入」。更新前，請用站台自己的網址開啟控制台。"],
  ["zh", "page-outdated", "這個網頁的版本比站台舊，所以打不開站台的控制台。請過幾分鐘再按「重新載入」；如果還是這樣，請發佈這個網頁的人更新它。站台不需要更新。"],
  ["zh", "console-not-opened", "這個瀏覽器已經連上站台的加密通道，但沒有取得站台的控制台。請稍後按「重新載入」再試。"],
  ["en", "station-outdated", "This station's version is too old to open from this page. Ask its owner to update the station, then press Reload. Until then, open the console at the station's own address."],
  ["en", "page-outdated", "This page is older than the station, so it can't open the station's console. Wait a few minutes and press Reload; if that does not help, ask whoever publishes this page to update it. The station needs no update."],
  ["en", "console-not-opened", "This browser reached the station's encrypted channel but did not get its console. Press Reload to try again in a moment."],
] as const)("%s, %s: the page says what to do, and no way out leads around the channel", async (language, reason, text) => {
  idb.data.set("station", STATION);
  await startChannelGuard();
  localStorage.setItem("oc.language", language);
  const utils = show(reason);
  expect(utils.getAllByText(text)).toHaveLength(1);
  expect(utils.getAllByRole("button").map((b) => b.textContent)).toEqual(language === "zh" ? ["重新載入", "更換"] : ["Reload", "Change"]);
});

const followLink = (fragment: string) => {
  window.history.replaceState(null, "", `/repo/${fragment}`);
  window.location.hash = fragment;
};

it("a link fills in the station's address and says so; only the person's click connects", async () => {
  followLink("#station=https%3A%2F%2Foffice.example.com");
  const utils = show("station-not-chosen");
  expect(utils.getByLabelText("站台網址")).toHaveProperty("value", STATION);
  const hint = "這個網址是連結帶來的。確認是你的站台，再按「連線」。";
  expect(utils.getByText(hint)).toBeTruthy();
  await new Promise((r) => setTimeout(r, 50));
  expect({ direct, station: idb.data.has("station") }).toEqual({ direct: [], station: false });

  fireEvent.change(utils.getByLabelText("站台網址"), { target: { value: "mine.example.com" } });
  expect(utils.queryByText(hint)).toBeNull();
  const replaced = vi.spyOn(window.history, "replaceState");
  fireEvent.click(utils.getByRole("button", { name: "連線" }));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(idb.data.get("station")).toBe("https://mine.example.com");
  expect(replaced.mock.lastCall?.[2]).not.toContain("station=");
});

it("a link with an address that cannot be used fills in nothing", () => {
  followLink("#station=http%3A%2F%2Foffice.example.com");
  const utils = show("station-not-chosen");
  expect(utils.getByLabelText("站台網址")).toHaveProperty("value", "");
  expect(utils.getByRole("alert").textContent).toContain("站台網址必須是 https");
});

it("a link followed while the first page is open fills in its address", () => {
  followLink("");
  const utils = show("station-not-chosen");
  followLink("#station=https%3A%2F%2Foffice.example.com");
  fireEvent(window, new HashChangeEvent("hashchange"));
  expect(utils.getByLabelText("站台網址")).toHaveProperty("value", STATION);
});

it("a link to another station asks first; the change opens the first page with that address", async () => {
  await openedConsole();
  await startChannelGuard();
  followLink("#station=https%3A%2F%2Fother.example.com");
  watchStationLinks();
  const utils = render(<I18nProvider><ConsoleShellLinkedStation /></I18nProvider>);
  const asked = () => utils.queryByTestId("console-shell-change-confirm");
  expect(asked()?.textContent).toContain("你開的連結要連到另一個站台：https://other.example.com。更換後會先填好這個網址，由你確認。");
  fireEvent.click(within(asked()!).getByRole("button", { name: "取消" }));
  expect({ asked: asked(), station: idb.data.get("station") }).toEqual({ asked: null, station: STATION });

  followLink("#station=https%3A%2F%2Fother.example.com");
  act(() => watchStationLinks());
  const replaced = vi.spyOn(window.history, "replaceState");
  fireEvent.click(within(asked()!).getByRole("button", { name: "更換站台" }));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
  expect(idb.data.has("station")).toBe(false);
  expect(replaced.mock.lastCall?.[2]).toMatch(/#station=https%3A%2F%2Fother\.example\.com$/);
});

it("a station that never answers the join page is given up after 15 s, with a way to try again", async () => {
  idb.data.set("station", STATION);
  await startChannelGuard();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    // As the browser: only the signal ends a request nobody answers.
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => new Promise((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    })));
    const utils = show("enforce-not-joined");
    await act(() => vi.advanceTimersByTimeAsync(14_900));
    expect(utils.queryByRole("alert")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(utils.getByRole("alert").textContent).toBe("連不上這個站台請確認網址和網路，再試一次。可能的原因");
    expect(utils.getByRole("button", { name: "重試" })).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

it("when the station's key changed, the page stops there and offers no way around the channel", async () => {
  idb.data.set("station", STATION);
  await startChannelGuard();
  const utils = show("server-key-changed");
  expect(utils.getAllByRole("button").map((b) => b.textContent)).toEqual(["重新載入", "更換"]);
});

it("changing the station forgets the join and the sign-in", async () => {
  idb.data.set("station", STATION);
  await startChannelGuard();
  await joinWithPassword();
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  cleanup();
  await startChannelGuard();
  const utils = show("server-key-changed");
  fireEvent.click(utils.getByRole("button", { name: "更換站台" }));
  fireEvent.click(within(utils.getByTestId("console-shell-change-confirm")).getByRole("button", { name: "更換站台" }));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
  expect({ db: [...idb.data.keys()], token: localStorage.getItem(TOKEN_KEY) }).toEqual({ db: [], token: null });
});

it("a sign-in form never sends the password past the worker", async () => {
  for (const route of ["direct", "pending", "none"] as const) {
    setCredentialRoute(route);
    expect(await signInMustNotGoDirect()).toBe(true);
  }
});

it("there is no direct route: a credentialed request without the channel is never sent", async () => {
  setCredentialRoute("direct");
  await expect(whenCredentialMaySend()).rejects.toThrow("not sent: this page's requests do not go through the encrypted channel");
});

it("the event stream's URL carries no token", () => {
  const opened: string[] = [];
  vi.stubGlobal("EventSource", class {
    constructor(url: string) {
      opened.push(url);
    }
    addEventListener() {}
    close() {}
  });
  localStorage.setItem(TOKEN_KEY, "owner-token");
  setCredentialRoute("worker");
  const stop = httpApi.subscribeEvents(() => undefined);
  stop();
  expect(opened).toEqual(["/api/events?oc_auth=worker"]);
});

it("the sign-in page offers no passkey, which belongs to the station's own address", () => {
  browserWithPasskeys();
  const utils = render(<I18nProvider><LoginPage onSuccess={() => undefined} passkeyLoginAvailable /></I18nProvider>);
  expect(utils.getAllByRole("button").map((b) => b.textContent)).toEqual(["登入"]);
});

it("a share link names the station, for people outside this page", async () => {
  idb.data.set("station", STATION);
  await startChannelGuard();
  vi.spyOn(api, "getChatAttachmentShareLink").mockResolvedValue("/api/chat/attachment/att-1?sig=s");
  expect(await attachmentShareLinkUrl("att-1")).toBe(`${STATION}/api/chat/attachment/att-1?sig=s`);
});

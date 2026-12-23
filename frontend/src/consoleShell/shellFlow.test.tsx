// The console served from a static host, from the first visit to the console:
// the pages, the startup guard and the real worker (public/sw.js) together.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";

vi.hoisted(() => vi.stubGlobal("__OC_CONSOLE_SHELL__", true));
vi.mock("../api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api")>()), USE_MOCK: false }));

import { authedAttachmentUrl, httpApi } from "../api/http";
import { TOKEN_KEY } from "../api/auth";
import { signInMustNotGoDirect, startChannelGuard } from "../channel/browserChannel";
import { credentialRoute, setCredentialRoute, whenCredentialMaySend } from "../channel/channelCredential";
import { ChannelBlockedPage } from "../components/ChannelBlockedPage";
import { LoginPage } from "../components/LoginPage";
import { ProfileDropdown } from "../components/ProfileDropdown";
import { I18nProvider } from "../i18n";
import { attachmentShareLinkUrl } from "../lib/shareLink";
import { api } from "../api";
import { fakeIndexedDb, type FakeIndexedDb } from "../test/fakeIndexedDb";
import { loadWorker, SHELL_ORIGIN, type GoCall, type Harness } from "../test/channelWorker";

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
  vi.stubGlobal("location", { ...Object.fromEntries(["href", "origin", "hostname", "host", "pathname", "protocol", "search", "hash"].map((k) => [k, Reflect.get(window.location, k)])), reload });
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
});

function show(reason: "station-not-chosen" | "enforce-not-joined" | "server-key-changed") {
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

it("from the first visit to the console, only the station's status is asked outside the worker", async () => {
  expect(await startChannelGuard()).toEqual({ kind: "blocked", reason: "station-not-chosen", detail: "" });
  await enterStation("office.example.com/anything");
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(idb.data.get("station")).toBe(STATION);
  cleanup();

  expect(await startChannelGuard()).toEqual({ kind: "blocked", reason: "enforce-not-joined", detail: "" });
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
  [STATION, async () => new Response('{"password_set":true}'), "這個站台目前不能用密碼加入請先在已經能用的瀏覽器開啟站台，用密碼登入一次，再回來重試。"],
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
  vi.stubGlobal("PublicKeyCredential", class {});
  const utils = render(<I18nProvider><LoginPage onSuccess={() => undefined} passkeyLoginAvailable /></I18nProvider>);
  expect(utils.getAllByRole("button").map((b) => b.textContent)).toEqual(["登入"]);
});

it("a share link names the station, for people outside this page", async () => {
  idb.data.set("station", STATION);
  await startChannelGuard();
  vi.spyOn(api, "getChatAttachmentShareLink").mockResolvedValue("/api/chat/attachment/att-1?sig=s");
  expect(await attachmentShareLinkUrl("att-1")).toBe(`${STATION}/api/chat/attachment/att-1?sig=s`);
});

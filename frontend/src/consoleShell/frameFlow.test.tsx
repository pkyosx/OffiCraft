// The station's console opened by the frame, from its first page to the console:
// the pages, the startup guard and the real worker (public/sw.js) together. How
// a station is chosen and its console checked is in frontend/frame/*.test.ts.
import { SHELL_STATION as STATION } from "../test/shellMarks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";

vi.mock("../api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api")>()), USE_MOCK: false }));

import { api } from "../api";
import { authedAttachmentUrl, httpApi } from "../api/http";
import { TOKEN_KEY } from "../api/auth";
import { signInMustNotGoDirect, startChannelGuard, type ChannelBlockReason } from "../channel/browserChannel";
import { credentialRoute, setCredentialRoute, whenCredentialMaySend } from "../channel/channelCredential";
import { ChannelBlockedPage } from "../components/ChannelBlockedPage";
import { ConsoleShellLinkedStation } from "../components/ConsoleShellStation";
import { LoginPage } from "../components/LoginPage";
import { I18nProvider } from "../i18n";
import { attachmentShareLinkUrl } from "../lib/shareLink";
import { passkeysSupported } from "../lib/webauthn";
import { failure, loadWorker, SHELL_ORIGIN, type GoCall, type Harness } from "../test/channelWorker";
import { fakeIndexedDb, type FakeIndexedDb } from "../test/fakeIndexedDb";
import { dismissLinkedStation, watchStationLinks } from "./stationLink";

const READY = { password_set: true, mfa_required: false, password_join_available: true, passkey_join_available: true };
const JOIN_ANSWER = { key_id: "ck-1", status: "active", server_public_key: new Uint8Array([48, 42]), token: "owner-token" };
const UNREACHABLE = "連不上這個站台請確認網址和網路，再試一次。可能的原因";

let idb: FakeIndexedDb;
let sw: Harness;
let status: (init?: RequestInit) => Promise<Response>;
let reload: ReturnType<typeof vi.fn>;
let wentTo: string[];

function openConsole(join: GoCall = async () => JOIN_ANSWER, passkey: { passkeyJoinStart?: GoCall; passkeyJoinFinish?: GoCall } = {}) {
  idb = fakeIndexedDb();
  sw = loadWorker({ joined: false, shellStation: STATION, stored: idb, join, ...passkey });
  sw.network.mockImplementation(async (_url: unknown, init?: RequestInit) => status(init));
  vi.stubGlobal("indexedDB", idb);
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      controller: sw.controller,
      ready: Promise.resolve({ active: sw.controller }),
      getRegistration: async () => ({ active: sw.controller }),
      addEventListener: vi.fn(),
    },
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  status = async () => new Response(JSON.stringify(READY));
  reload = vi.fn();
  wentTo = [];
  const real = window.location;
  const own: Record<PropertyKey, unknown> = { reload, assign: (to: string) => void wentTo.push(to) };
  vi.stubGlobal("location", new Proxy(own as unknown as Location, {
    get: (_own, k) => own[k] ?? Reflect.get(real, k),
    set: (_own, k, v) => Reflect.set(real, k, v),
  }));
  // Every request of the page meets the worker, as in a browser.
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    sw.request(new URL(String(input instanceof Request ? input.url : input), SHELL_ORIGIN).href, init)));
  openConsole();
});

afterEach(() => {
  cleanup();
  dismissLinkedStation();
  setCredentialRoute("none");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  delete (navigator as unknown as Record<string, unknown>).credentials;
});

const show = (reason: ChannelBlockReason, detail = "") =>
  render(<I18nProvider><ChannelBlockedPage reason={reason} detail={detail} /></I18nProvider>);

async function joinWithPassword() {
  const utils = show("enforce-not-joined");
  await waitFor(() => expect(utils.getByLabelText("密碼")).toHaveProperty("disabled", false));
  fireEvent.change(utils.getByLabelText("密碼"), { target: { value: "hunter2" } });
  fireEvent.click(utils.getByRole("button", { name: "登入" }));
  return utils;
}

async function openedConsole() {
  await startChannelGuard();
  await joinWithPassword();
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  cleanup();
}

/** Without this no page would offer a passkey, whatever its origin. */
function browserWithPasskeys(getClientCapabilities?: () => Promise<Record<string, boolean>>, get = vi.fn()) {
  vi.stubGlobal("PublicKeyCredential", Object.assign(class {
    static parseCreationOptionsFromJSON() {}
    static parseRequestOptionsFromJSON(json: unknown) {
      return json;
    }
  }, getClientCapabilities && { getClientCapabilities }));
  Object.defineProperty(navigator, "credentials", { configurable: true, value: { create: vi.fn(), get } });
  expect(passkeysSupported()).toBe(true);
}

it("from the join page to the console, only the station's status is asked outside the channel", async () => {
  expect(await startChannelGuard()).toEqual({ kind: "blocked", reason: "enforce-not-joined", detail: "" });
  browserWithPasskeys();
  const join = await joinWithPassword();
  expect(join.getByTestId("console-shell-connected").textContent).toBe("office.example.com更換");
  expect(join.queryByRole("button", { name: /通行密鑰/ })).toBeNull();
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(sw.programs[0].api.join.mock.calls.map(([origin, password]) => [origin, password])).toEqual([[STATION, "hunter2"]]);
  expect(localStorage.getItem(TOKEN_KEY)).toBe("owner-token");
  cleanup();

  expect(await startChannelGuard()).toEqual({ kind: "ok" });
  expect(credentialRoute()).toBe("worker");
  expect(authedAttachmentUrl("/api/chat/attachment/at-1")).toBe("/api/chat/attachment/at-1?oc_auth=worker");
  expect(new Set(sw.network.mock.calls.map(([url]) => url))).toEqual(new Set([`${STATION}/api/auth/status`]));
});

it.each([
  ["reports related origins", async () => ({ relatedOrigins: true }), true],
  ["reports that it lacks related origins", async () => ({ relatedOrigins: false }), false],
  ["does not name related origins", async () => ({ conditionalGet: true }), false],
  ["cannot report its capabilities", undefined, false],
  ["has not reported its capabilities yet", () => new Promise<Record<string, boolean>>(() => undefined), false],
  ["fails to report its capabilities", async () => Promise.reject(new Error("no")), false],
])("in a browser that %s, the join page and the sign-in page offer the passkey button or not (case %#)", async (_what, capabilities, offered) => {
  browserWithPasskeys(capabilities);
  await startChannelGuard();
  const join = show("enforce-not-joined");
  await waitFor(() => expect(join.getByLabelText("密碼")).toHaveProperty("disabled", false));
  await act(async () => undefined);
  expect(join.queryAllByRole("button", { name: "用通行密鑰登入" })).toHaveLength(offered ? 1 : 0);
  cleanup();
  const signIn = render(<I18nProvider><LoginPage onSuccess={() => undefined} passkeyLoginAvailable /></I18nProvider>);
  await act(async () => undefined);
  expect(signIn.queryAllByRole("button", { name: "用通行密鑰登入" })).toHaveLength(offered ? 1 : 0);
  expect(signIn.getByRole("button", { name: "登入" })).toBeTruthy();
});

it("the station's passkey joins from the page and opens the console signed in", async () => {
  const options = { challenge: "Y2hhbGxlbmdl", rpId: "office.example.com" };
  const get = vi.fn(async () => ({ toJSON: () => ({ id: "cred-1" }) }));
  openConsole(undefined, {
    passkeyJoinStart: async () => ({ join_id: "pj-1", expires_in: 300, options, server_public_key: new Uint8Array([48, 42]) }),
    passkeyJoinFinish: async () => ({ ...JOIN_ANSWER, token: "passkey-token" }),
  });
  browserWithPasskeys(async () => ({ relatedOrigins: true }), get);
  await startChannelGuard();
  const utils = show("enforce-not-joined");
  fireEvent.click(await utils.findByRole("button", { name: "用通行密鑰登入" }));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(get.mock.calls).toEqual([[{ publicKey: options }]]);
  expect(sw.programs[0].api.passkeyJoinFinish.mock.calls.map((c) => [c[0], c[4], c[5]])).toEqual([[STATION, "pj-1", '{"id":"cred-1"}']]);
  expect(localStorage.getItem(TOKEN_KEY)).toBe("passkey-token");
  cleanup();
  expect(await startChannelGuard()).toEqual({ kind: "ok" });
});

it.each([
  ["cannot join by password yet", { password_set: true }, "這個站台還不能用密碼加入新的瀏覽器"],
  ["has password joining disabled", { password_set: true, password_join_disabled: true }, "這個站台目前無法用密碼加入瀏覽器"],
])("a station that %s: the page says so and offers another station", async (_what, answer, text) => {
  status = async () => new Response(JSON.stringify(answer));
  await startChannelGuard();
  const utils = show("enforce-not-joined");
  await waitFor(() => expect(utils.container.textContent).toContain(text));
  expect(utils.getByRole("button", { name: "更換站台" })).toBeTruthy();
});

it("a station that cannot be reached: the page says what may be wrong, offers another station, and tries again", async () => {
  await startChannelGuard();
  status = () => Promise.reject(new TypeError("Failed to fetch"));
  const utils = show("enforce-not-joined");
  expect((await utils.findByRole("alert")).textContent).toBe(UNREACHABLE);
  expect(utils.getByRole("button", { name: "更換站台" })).toBeTruthy();
  fireEvent.click(utils.getByRole("button", { name: "可能的原因" }));
  expect(utils.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "網址打錯，或站台沒有開著",
    "這台裝置的網路不通",
    "站台還沒有允許從這個網頁連線，請站長開啟",
  ]);
  status = async () => new Response(JSON.stringify(READY));
  fireEvent.click(utils.getByRole("button", { name: "重試" }));
  await waitFor(() => expect(utils.getByLabelText("密碼")).toHaveProperty("disabled", false));
});

it("a station that never answers the join page is given up after 15 s", async () => {
  await startChannelGuard();
  const limit = new AbortController();
  const limits: number[] = [];
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (limits.push(ms), limit.signal));
  status = (init) => new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("timed out"))));
  const utils = show("enforce-not-joined");
  await waitFor(() => expect(limits).toEqual([15_000]));
  expect(utils.queryByRole("alert")).toBeNull();
  limit.abort();
  expect((await utils.findByRole("alert")).textContent).toBe(UNREACHABLE);
});

it("a station without enforce mode refuses the join, and the page says what to turn on", async () => {
  openConsole(() => Promise.reject(Object.assign(new Error("enforce mode is off on this station"), { status: 409 })));
  await startChannelGuard();
  const utils = await joinWithPassword();
  await utils.findByText("這個站台還沒有開啟「強制加密」，所以不能從這裡加入。請先在站台自己的控制台開啟，再回來重試。");
  expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
});

it.each([
  ["refused for a reason the page has no words for", Object.assign(new Error("<b>call this number</b>"), { status: 503 }), "站台沒有完成這次登入。技術細節：HTTP 503"],
  ["never answered", new Error("net/http: fetch() failed: Failed to fetch"), "無法經加密通道連上站台，請確認連線後再試。"],
])("a join the station %s is explained without the station's own words", async (_what, err, text) => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  openConsole(() => Promise.reject(err));
  await startChannelGuard();
  const utils = await joinWithPassword();
  expect((await utils.findByRole("alert")).textContent).toBe(text);
});

it("when the station refuses this browser's key, the person joins again at the same station", async () => {
  await openedConsole();
  sw.programs[0].api.check.mockRejectedValue(failure("the station refused this browser's key", "key_refused"));
  expect(await startChannelGuard()).toEqual({ kind: "blocked", reason: "key-removed", detail: "the station refused this browser's key" });

  const refused = show("key-removed", '{"error":{"code":"forbidden"}}');
  expect(refused.container.textContent).not.toContain("forbidden");
  expect(refused.container.textContent).toContain("站台不再接受這個瀏覽器的加密通道金鑰。可能是站長關閉了從這個網頁開啟站台的功能，或重設過金鑰。按「重新加入」，再登入一次；如果連不上，請問站長。");
  fireEvent.click(refused.getByRole("button", { name: "重新加入" }));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
  expect(idb.data.has("browser")).toBe(false);
  cleanup();

  sw.programs[0].api.check.mockResolvedValue(true);
  expect(await startChannelGuard()).toEqual({ kind: "blocked", reason: "enforce-not-joined", detail: "" });
  await joinWithPassword();
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(3));
  cleanup();
  expect(await startChannelGuard()).toEqual({ kind: "ok" });
});

it("when the station's key changed, the page offers no way around the channel; changing the station forgets the join and the sign-in", async () => {
  await openedConsole();
  const utils = show("server-key-changed");
  expect(utils.getAllByRole("button").map((b) => b.textContent)).toEqual(["重新載入", "更換"]);
  fireEvent.click(utils.getByRole("button", { name: "更換站台" }));
  fireEvent.click(within(utils.getByTestId("console-shell-change-confirm")).getByRole("button", { name: "更換站台" }));
  await waitFor(() => expect(wentTo).toEqual(["/repo/?frame"]));
  expect({ record: idb.data.has("browser"), key: idb.data.has("browser-key"), token: localStorage.getItem(TOKEN_KEY) }).toEqual({
    record: false, key: false, token: null,
  });
});

it("a link to another station asks first; the change opens the frame's page with that address", async () => {
  await openedConsole();
  const follow = () => window.history.replaceState(null, "", "/repo/#station=https%3A%2F%2Fother.example.com");
  follow();
  watchStationLinks();
  const utils = render(<I18nProvider><ConsoleShellLinkedStation /></I18nProvider>);
  const asked = () => utils.queryByTestId("console-shell-change-confirm");
  expect(asked()?.textContent).toContain("你開的連結要連到另一個站台：https://other.example.com。更換後會先填好這個網址，由你確認。");
  fireEvent.click(within(asked()!).getByRole("button", { name: "取消" }));
  expect({ asked: asked(), joined: idb.data.has("browser"), wentTo }).toEqual({ asked: null, joined: true, wentTo: [] });

  follow();
  act(() => watchStationLinks());
  fireEvent.click(within(asked()!).getByRole("button", { name: "更換站台" }));
  await waitFor(() => expect(wentTo).toEqual(["/repo/?frame#station=https%3A%2F%2Fother.example.com"]));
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
  httpApi.subscribeEvents(() => undefined)();
  expect(opened).toEqual(["/api/events?oc_auth=worker"]);
});

it("a share link names the station, for people outside this page", async () => {
  vi.spyOn(api, "getChatAttachmentShareLink").mockResolvedValue("/api/chat/attachment/att-1?sig=s");
  expect(await attachmentShareLinkUrl("att-1")).toBe(`${STATION}/api/chat/attachment/att-1?sig=s`);
});

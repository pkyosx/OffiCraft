// The blocked page's join: by password or passkey, each of which joins and signs in.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";

const mode = vi.hoisted(() => ({ mock: true }));
vi.mock("../api", async (importOriginal) => {
  const real = await importOriginal<typeof import("../api")>();
  return {
    ...real,
    get USE_MOCK() {
      return mode.mock;
    },
  };
});

import { fakeIndexedDb, holdsCryptoKey, type FakeIndexedDb } from "../test/fakeIndexedDb";
import { loadWorker, type Harness } from "../test/channelWorker";
import { stubChannelBrowser, stubDevice, unstubChannelBrowser, unstubDevice, USER_AGENTS } from "../test/channelBrowser";
import { I18nProvider } from "../i18n";
import { api } from "../api";
import { ChannelBlockedPage } from "./ChannelBlockedPage";
import { LoginPage } from "./LoginPage";

function authStatus(body: Record<string, unknown>) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify(body), { status: 200 }));
}

/** What the card shows, top to bottom: the wordmark by its name, the rest by its text. */
function cardLines(utils: ReturnType<typeof render>) {
  return Array.from(
    utils.getByTestId("channel-join").querySelectorAll(".login__card > *"),
    (el) => el.getAttribute("aria-label") ?? el.textContent,
  );
}

function errorLines(utils: ReturnType<typeof render>) {
  return Array.from(utils.getByTestId("channel-join").querySelectorAll(".login__error"), (el) => el.textContent);
}

/** The Go client's answer as public/sw.js passes it on: a reply with `ok:
 * false` is a refusal with its words, status and kind; any other, its fields. */
function goAnswer(reply: Record<string, unknown>): Promise<unknown> {
  if (reply.ok === false) {
    return Promise.reject(Object.assign(new Error(String(reply.error)), { status: reply.status, kind: reply.kind }));
  }
  return Promise.resolve(Object.fromEntries(Object.entries(reply).filter(([k]) => k !== "ok")));
}

type GoScript = Pick<NonNullable<Parameters<typeof loadWorker>[0]>, "join" | "passkeyJoinStart" | "passkeyJoinFinish">;

/** The page is controlled by the real worker (public/sw.js), over storage that
 * behaves as a Safari tab's (see test/fakeIndexedDb.ts). */
function realWorker(go: GoScript = {}, idb: FakeIndexedDb = fakeIndexedDb()): Harness {
  idb.keysStayWithWriter = true;
  vi.stubGlobal("indexedDB", idb);
  const sw = loadWorker({ stored: idb, ...go });
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { controller: sw.controller, ready: Promise.resolve({ active: sw.controller }), addEventListener: vi.fn() },
  });
  return sw;
}

/** This browser joined in another tab: a record the worker holds the key for. */
async function joinedInAnotherTab(sw: Harness) {
  const made = await sw.message({ type: "generate-key" });
  const record = { publicSpki: made.publicSpki, serverSpki: new Uint8Array([48, 42]), serverFingerprint: "3f9a1c7e5b2d4a6f", keyId: "ck-other-tab", label: "Safari on iOS", joinedAt: 1 };
  await sw.message({ type: "commit-join", record });
  sw.posted.length = 0;
  return record;
}

beforeEach(() => vi.restoreAllMocks());
afterEach(() => vi.restoreAllMocks());

describe("ChannelBlockedPage password join", () => {
  it("shows the login wall's form with the code field when the station has a record and two-step verification, and no explanation of the join", async () => {
    authStatus({ password_set: true, mfa_required: true, password_join_available: true });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByLabelText("6 位數驗證碼"));
    expect(cardLines(utils)).toEqual(["OffiCraft", "密碼", "6 位數驗證碼", "來自你的驗證器 App", "登入"]);
    expect(utils.getByPlaceholderText("密碼")).toBe(utils.getByLabelText("密碼"));
    expect(document.activeElement).toBe(utils.getByLabelText("密碼"));
    expect(utils.queryByRole("heading")).toBeNull();
    expect(utils.getByRole("button", { name: "登入" })).toHaveProperty("disabled", true);
  });

  it("with two-step verification, Join stays disabled until the code is filled in too", async () => {
    authStatus({ password_set: true, mfa_required: true, password_join_available: true });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByLabelText("6 位數驗證碼"));
    fireEvent.change(utils.getByLabelText("密碼"), { target: { value: "the password" } });
    fireEvent.change(utils.getByLabelText("6 位數驗證碼"), { target: { value: "   " } });
    expect(utils.getByRole("button", { name: "登入" })).toHaveProperty("disabled", true);
    fireEvent.change(utils.getByLabelText("6 位數驗證碼"), { target: { value: "123456" } });
    expect(utils.getByRole("button", { name: "登入" })).toHaveProperty("disabled", false);
  });

  it("without two-step verification there is no code field, and the password alone enables Join", async () => {
    authStatus({ password_set: true, mfa_required: false, password_join_available: true });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => expect(utils.getByLabelText("密碼")).toHaveProperty("disabled", false));
    expect(utils.queryByLabelText("6 位數驗證碼")).toBeNull();
    expect(Array.from(utils.getByTestId("channel-join").querySelectorAll("input"))).toHaveLength(1);
    fireEvent.change(utils.getByLabelText("密碼"), { target: { value: "the password" } });
    expect(utils.getByRole("button", { name: "登入" })).toHaveProperty("disabled", false);
  });

  it("the station's status cannot be read: says so, and Retry reads it again", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("down", { status: 503 }));
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => expect(errorLines(utils)).toEqual(["讀不到站台的登入狀態。技術細節：Error: HTTP 503"]));
    expect(utils.getByLabelText("密碼")).toHaveProperty("disabled", true);
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ password_set: true, mfa_required: false, password_join_available: true }), { status: 200 }));
    fireEvent.click(utils.getByRole("button", { name: "重試" }));
    await waitFor(() => expect(utils.getByLabelText("密碼")).toHaveProperty("disabled", false));
    expect(errorLines(utils)).toEqual([]);
    expect(utils.queryByRole("button", { name: "重試" })).toBeNull();
  });

  it("says password join is not ready yet and keeps the existing instructions", async () => {
    authStatus({ password_set: true, mfa_required: false, password_join_available: false });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByText(/升級後 Owner 還沒有用密碼登入過/));
    expect(Array.from(utils.getByTestId("channel-join").querySelectorAll(".login__hint")).map((el) => el.textContent)[1]).toBe(
      "這個站台只接受加密通道，而這個瀏覽器還沒有加入。請改用已加入的瀏覽器。沒有已加入的瀏覽器時：在 server 主機上用這個站台的設定執行 ocserverd channel-enforce off，在這個瀏覽器登入一次（登入時就會加入），再到「帳號安全 › 加密通道」重新按「強制加密」。",
    );
    expect(utils.queryByLabelText("密碼")).toBeNull();
  });

  it("says password join cannot be used here and points only at the server host, not at a sign-in", async () => {
    authStatus({ password_set: true, mfa_required: false, password_join_disabled: true });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByText(/啟動紀錄/));
    expect(cardLines(utils)).toEqual([
      "OffiCraft",
      "這個站台目前無法用密碼加入瀏覽器，登入也不會改變這一點。請到 server 主機查看 server 的啟動紀錄；使用說明的〈Troubleshooting and FAQ〉頁〈Encrypted channel〉一節說明該怎麼處理。",
    ]);
    expect(utils.queryByLabelText("密碼")).toBeNull();
  });

  it("under English, says password join cannot be used here", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      authStatus({ password_set: true, mfa_required: false, password_join_disabled: true });
      const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
      await waitFor(() => utils.getByText(/startup log/));
      expect(cardLines(utils)).toEqual([
        "OffiCraft",
        "This station cannot join a browser by password right now, and signing in does not change that. On the server host, look at the server's startup log; the Encrypted channel section of Troubleshooting and FAQ in the user guide says what to do.",
      ]);
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });
});

describe("ChannelBlockedPage join for a browser that cannot use the encrypted channel", () => {
  beforeEach(() => {
    mode.mock = false;
  });
  afterEach(() => {
    mode.mock = true;
    vi.unstubAllGlobals();
    unstubChannelBrowser();
    unstubDevice();
  });

  const shown = (utils: ReturnType<typeof render>) => ({
    text: cardLines(utils),
    fields: utils.getByTestId("channel-join").querySelectorAll("input").length,
    buttons: utils.getByTestId("channel-join").querySelectorAll("button").length,
  });

  it("no service worker: the sentence instead of the join form", async () => {
    authStatus({ password_set: true, mfa_required: false, password_join_available: true });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByTestId("channel-unsupported"));
    expect(shown(utils)).toEqual({
      text: ["OffiCraft", "這個瀏覽器不能使用加密通道，請改用其他瀏覽器。"],
      fields: 0,
      buttons: 0,
    });
  });

  it("a key it cannot store: the sentence and the private-window hint, also without a password record", async () => {
    stubChannelBrowser().refuseKeys = true;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    authStatus({ password_set: true, mfa_required: false, password_join_available: false });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByTestId("channel-unsupported"));
    expect(shown(utils)).toEqual({
      text: ["OffiCraft", "這個瀏覽器不能使用加密通道，請改用其他瀏覽器。", "無痕視窗通常存不了金鑰。"],
      fields: 0,
      buttons: 0,
    });
  });

  const OTHER_BROWSER = "這個瀏覽器不能使用加密通道，請改用其他瀏覽器。";
  const HOME_SCREEN = "這個瀏覽器不能使用加密通道。請把 OffiCraft 加到主畫面，再從主畫面打開。";

  it.each([
    ["an iPhone", USER_AGENTS.iPhone, 5, HOME_SCREEN],
    ["an iPad", USER_AGENTS.iPad, 5, HOME_SCREEN],
    ["an iPad asking for desktop sites (a Mac user agent with touch points)", USER_AGENTS.mac, 5, HOME_SCREEN],
    ["a Mac", USER_AGENTS.mac, 0, OTHER_BROWSER],
    ["an Android phone", USER_AGENTS.android, 5, OTHER_BROWSER],
  ])("on %s: the sentence for that device", async (_device, userAgent, touchPoints, sentence) => {
    stubDevice(userAgent, touchPoints);
    authStatus({ password_set: true, mfa_required: false, password_join_available: true });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByTestId("channel-unsupported"));
    expect(shown(utils)).toEqual({ text: ["OffiCraft", sentence], fields: 0, buttons: 0 });
  });

  it("on an iPhone, a key it cannot store: the Home Screen sentence and the private-window hint", async () => {
    stubDevice(USER_AGENTS.iPhone, 5);
    stubChannelBrowser().refuseKeys = true;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    authStatus({ password_set: true, mfa_required: false, password_join_available: true });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByTestId("channel-unsupported"));
    expect(shown(utils)).toEqual({ text: ["OffiCraft", HOME_SCREEN, "無痕視窗通常存不了金鑰。"], fields: 0, buttons: 0 });
  });

  it("a station that cannot join any browser says so, not that this browser is the problem", async () => {
    authStatus({ password_set: true, mfa_required: false, password_join_disabled: true });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByText(/啟動紀錄/));
    expect(utils.queryByTestId("channel-unsupported")).toBeNull();
  });

  it("a browser that can use the channel gets the join form", async () => {
    stubChannelBrowser();
    authStatus({ password_set: true, mfa_required: false, password_join_available: true });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => expect(utils.getByLabelText("密碼")).toHaveProperty("disabled", false));
    expect(utils.queryByTestId("channel-unsupported")).toBeNull();
  });
});

describe("ChannelBlockedPage follows the station's language", () => {
  afterEach(() => window.localStorage.removeItem("oc.language"));

  it("a browser with no language of its own shows the join page in the station's language and keeps it", async () => {
    window.localStorage.removeItem("oc.language");
    authStatus({ password_set: true, mfa_required: false, password_join_available: true, display_language: "en" });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => expect(utils.getByRole("button", { name: "Sign in" })).not.toBeNull());
    expect(utils.getByLabelText("Password")).not.toBeNull();
    expect(window.localStorage.getItem("oc.language")).toBe("en");
  });

  it("adopting the station's language sends the station no settings write, even from a browser still signed in", async () => {
    window.localStorage.removeItem("oc.language");
    window.localStorage.setItem("oc_token", "held-token");
    try {
      authStatus({ password_set: true, mfa_required: false, password_join_available: true, display_language: "en" });
      const patchSettings = vi.spyOn(api, "patchServerSettings");
      const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
      await waitFor(() => expect(utils.getByRole("button", { name: "Sign in" })).not.toBeNull());
      await new Promise((r) => setTimeout(r, 50));
      expect(patchSettings).not.toHaveBeenCalled();
    } finally {
      window.localStorage.removeItem("oc_token");
    }
  });

  it("a station that never chose a language leaves this browser's language as it was", async () => {
    window.localStorage.setItem("oc.language", "en");
    authStatus({ password_set: true, mfa_required: false, password_join_available: true, display_language: "" });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByLabelText("Password"));
    expect(utils.getByRole("button", { name: "Sign in" })).not.toBeNull();
    expect(window.localStorage.getItem("oc.language")).toBe("en");
  });
});

describe("ChannelBlockedPage password join refused", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  });

  /** Submits the form; the worker answers the join the way public/sw.js does. */
  async function refusedWith(answer: Record<string, unknown>, mfa = false) {
    authStatus({ password_set: true, mfa_required: mfa, password_join_available: true });
    const sw = realWorker({ join: () => goAnswer({ ok: false, ...answer }) });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByLabelText("密碼"));
    fireEvent.change(utils.getByLabelText("密碼"), { target: { value: "a guess" } });
    if (mfa) fireEvent.change(await utils.findByLabelText("6 位數驗證碼"), { target: { value: "123456" } });
    await waitFor(() => expect(utils.getByRole("button", { name: "登入" })).toHaveProperty("disabled", false));
    fireEvent.click(utils.getByRole("button", { name: "登入" }));
    await waitFor(() => expect(errorLines(utils)).toHaveLength(1));
    expect(sw.posted.map((m) => m.type)).toEqual(["generate-key", "password-join"]);
    return errorLines(utils)[0];
  }

  it.each([
    [
      "this browser cannot open the station's answer with the password",
      { error: "the password is wrong, or the station's answer was altered on the way", kind: "join_auth" },
      false,
      "密碼錯誤，請再試一次",
    ],
    [
      "this browser cannot open the station's answer with the password, with two-step verification",
      { error: "the password is wrong, or the station's answer was altered on the way", kind: "join_auth" },
      true,
      "密碼或驗證碼錯誤，請再試一次",
    ],
    [
      "the sealed answer names another station key",
      { error: "the station's key changed during the join", kind: "join_server_key" },
      false,
      "站台的回應沒有通過驗證，可能在途中被改過。",
    ],
    [
      "the station refuses the finish",
      { error: "the join did not complete: wrong password or code, or the exchange was altered on the way", status: 401 },
      false,
      "密碼錯誤，請再試一次",
    ],
    [
      "the station refuses the finish, with two-step verification",
      { error: "the join did not complete: wrong password or code, or the exchange was altered on the way", status: 401 },
      true,
      "密碼或驗證碼錯誤，請再試一次",
    ],
    [
      "the station's join slots are full",
      { error: "too many failed credential attempts; retry in 7s", status: 429 },
      false,
      "目前同時處理的登入太多，請於 7 秒後再試。",
    ],
    [
      "the station's join slots are full, its wait not given",
      { error: "too many joins", status: 429 },
      false,
      "目前同時處理的登入太多，請於 1 秒後再試。",
    ],
    [
      "the station cannot be reached",
      { error: "encrypted channel unavailable (websocket): failed", kind: "unreachable" },
      false,
      "無法經加密通道連上站台，請確認連線後再試。",
    ],
    [
      "the station refuses for a reason of its own",
      {
        error: "this key cannot be registered for a browser: it was revoked, or it belongs to a machine. Clear this site's data in the browser to create a new key",
        status: 409,
      },
      false,
      "站台沒有完成這次登入。技術細節：this key cannot be registered for a browser: it was revoked, or it belongs to a machine. Clear this site's data in the browser to create a new key",
    ],
  ])("%s: told in the login wall's words where it has them", async (_when, answer, mfa, shown) => {
    expect(await refusedWith(answer, mfa)).toBe(shown);
  });

  it("this browser joined in another tab: the worker makes no key, nothing goes to the station, the page says so in the console's language, and Reload reloads", async () => {
    const realLocation = window.location;
    try {
      for (const [lang, shown, field, join, reloadName] of [
        ["zh", "這個瀏覽器已經在另一個分頁登入，請重新整理這一頁。", "密碼", "登入", "重新整理"],
        ["en", "This browser is already signed in from another tab. Reload this page.", "Password", "Sign in", "Reload"],
      ]) {
        window.localStorage.setItem("oc.language", lang);
        authStatus({ password_set: true, mfa_required: false, password_join_available: true });
        const reload = vi.fn();
        Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
        const sw = realWorker({ join: () => goAnswer({ ok: true, key_id: "ck-stale", status: "active", server_public_key: new Uint8Array([48, 42]), token: "t" }) });
        const record = await joinedInAnotherTab(sw);
        const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
        await waitFor(() => expect(utils.getByLabelText(field)).toHaveProperty("disabled", false));
        fireEvent.change(utils.getByLabelText(field), { target: { value: "the password" } });
        await waitFor(() => expect(utils.getByRole("button", { name: join })).toHaveProperty("disabled", false));
        fireEvent.click(utils.getByRole("button", { name: join }));
        await waitFor(() => expect(errorLines(utils)).toEqual([shown]));
        expect({ sent: sw.posted.map((m) => m.type), toStation: sw.programs.flatMap((g) => g.api.join.mock.calls), record: sw.idb.data.get("browser") }).toEqual({
          sent: ["generate-key"],
          toStation: [],
          record,
        });
        fireEvent.click(utils.getByRole("button", { name: reloadName }));
        expect(reload).toHaveBeenCalledTimes(1);
        utils.unmount();
      }
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: realLocation });
      window.localStorage.removeItem("oc.language");
    }
  });

  it("the key cannot be stored when joining: the sentence and the private-window hint replace the form", async () => {
    authStatus({ password_set: true, mfa_required: false, password_join_available: true });
    const idb = fakeIndexedDb();
    idb.refuseKeys = true;
    const sw = realWorker({}, idb);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => expect(utils.getByLabelText("密碼")).toHaveProperty("disabled", false));
    fireEvent.change(utils.getByLabelText("密碼"), { target: { value: "the password" } });
    await waitFor(() => expect(utils.getByRole("button", { name: "登入" })).toHaveProperty("disabled", false));
    fireEvent.click(utils.getByRole("button", { name: "登入" }));
    await waitFor(() => utils.getByTestId("channel-unsupported"));
    expect(cardLines(utils)).toEqual([
      "OffiCraft",
      "這個瀏覽器不能使用加密通道，請改用其他瀏覽器。",
      "無痕視窗通常存不了金鑰。",
    ]);
    expect(sw.posted.map((m) => m.type)).toEqual(["generate-key"]);
  });
});

describe("ChannelBlockedPage password join accepted", () => {
  const realLocation = window.location;
  let idb: FakeIndexedDb;
  let reload: ReturnType<typeof vi.fn>;
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    Object.defineProperty(window, "location", { configurable: true, value: realLocation });
    window.localStorage.removeItem("oc_token");
  });

  it("stores the joined key and the token the join brought back, then reloads into the console without a second sign-in", async () => {
    authStatus({ password_set: true, mfa_required: true, password_join_available: true });
    idb = fakeIndexedDb();
    reload = vi.fn();
    Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
    const sw = realWorker(
      { join: () => goAnswer({ ok: true, key_id: "ck-new", status: "active", server_public_key: new Uint8Array([48, 42]), token: "join-token", expires_in: 7200 }) },
      idb,
    );
    const sent = sw.posted;
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByLabelText("6 位數驗證碼"));
    fireEvent.change(utils.getByLabelText("密碼"), { target: { value: "the password" } });
    fireEvent.change(utils.getByLabelText("6 位數驗證碼"), { target: { value: " 123456 " } });
    await waitFor(() => expect(utils.getByRole("button", { name: "登入" })).toHaveProperty("disabled", false));
    fireEvent.click(utils.getByRole("button", { name: "登入" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(sent.map((m) => m.type)).toEqual(["generate-key", "password-join", "commit-join", "reload-key"]);
    expect(sent[1]).toMatchObject({ password: "the password", code: "123456" });
    expect(window.localStorage.getItem("oc_token")).toBe("join-token");
    const rec = idb.data.get("browser") as Record<string, unknown>;
    expect(Object.keys(rec).sort()).toEqual(
      ["joinedAt", "keyId", "label", "publicSpki", "serverFingerprint", "serverSpki"],
    );
    const held = idb.data.get("browser-key") as { privateKey: CryptoKey; publicSpki: Uint8Array };
    expect({
      algorithm: held.privateKey.algorithm.name,
      extractable: held.privateKey.extractable,
      keptBy: idb.writers.get("browser-key"),
      heldIsTheRecords: held.publicSpki.join() === (rec.publicSpki as Uint8Array).join(),
      joinedWithIt: (sent[1].publicSpki as Uint8Array).join() === (rec.publicSpki as Uint8Array).join(),
      postedAKey: sent.some(holdsCryptoKey),
    }).toEqual({ algorithm: "Ed25519", extractable: false, keptBy: "worker", heldIsTheRecords: true, joinedWithIt: true, postedAKey: false });
    expect(rec.keyId).toBe("ck-new");
    expect(Array.from(rec.serverSpki as Uint8Array)).toEqual([48, 42]);
  });
});

describe("ChannelBlockedPage password join: the station's answer and the order of what is kept", () => {
  const realLocation = window.location;
  let idb: FakeIndexedDb;
  let reload: ReturnType<typeof vi.fn>;
  let sent: string[];
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    Object.defineProperty(window, "location", { configurable: true, value: realLocation });
    window.localStorage.removeItem("oc_token");
  });

  function setUp(joinAnswer: Record<string, unknown>) {
    idb = fakeIndexedDb();
    reload = vi.fn();
    Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
    const sw = realWorker({ join: () => goAnswer(joinAnswer) }, idb);
    sent = [];
    const deliver = sw.controller.postMessage;
    sw.controller.postMessage = (msg, ports) => {
      sent.push(String(msg.type));
      deliver(msg, ports);
    };
  }

  async function submit(utils: ReturnType<typeof render>) {
    await waitFor(() => expect(utils.getByLabelText("密碼")).toHaveProperty("disabled", false));
    fireEvent.change(utils.getByLabelText("密碼"), { target: { value: "the password" } });
    fireEvent.click(utils.getByRole("button", { name: "登入" }));
  }

  const ACCEPTED = { ok: true, key_id: "ck-new", status: "active", server_public_key: new Uint8Array([48, 42]) };

  it.each([
    ["no token", ACCEPTED],
    ["an empty token", { ...ACCEPTED, token: "" }],
    ["a token that is not a string", { ...ACCEPTED, token: 42 }],
  ])("an answer with %s is a failed join: nothing is kept and the page does not reload", async (_what, answer) => {
    authStatus({ password_set: true, mfa_required: false, password_join_available: true });
    setUp(answer);
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await submit(utils);
    await waitFor(() => expect(errorLines(utils)).toHaveLength(1));
    expect(errorLines(utils)[0]).toContain("站台沒有完成這次登入。");
    expect(idb.data.has("browser")).toBe(false);
    expect(window.localStorage.getItem("oc_token")).toBeNull();
    expect(sent).toEqual(["generate-key", "password-join"]);
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads only after the join record has been written", async () => {
    authStatus({ password_set: true, mfa_required: false, password_join_available: true });
    setUp({ ...ACCEPTED, token: "join-token" });
    let commit: () => void = () => undefined;
    idb.holdPut = { key: "browser", until: new Promise<void>((r) => (commit = r)) };
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await submit(utils);
    await waitFor(() => expect(idb.data.has("browser")).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(reload).not.toHaveBeenCalled();
    expect(sent).toEqual(["generate-key", "password-join", "commit-join"]);
    commit();
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(sent).toEqual(["generate-key", "password-join", "commit-join", "reload-key"]);
  });

  it("a 409 because the station can no longer join by password: the page reads the status again and says why, in the console's language", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(JSON.stringify({ password_set: true, mfa_required: false, password_join_available: true }), { status: 200 }));
    setUp({ ok: false, status: 409, error: "password join is not ready on this station: sign in with the password once on a browser that has already joined (or with enforce mode off) to set it up" });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => expect(utils.getByLabelText("密碼")).toHaveProperty("disabled", false));
    fetchSpy.mockImplementation(async () => new Response(JSON.stringify({ password_set: true, mfa_required: false, password_join_available: false }), { status: 200 }));
    await submit(utils);
    await waitFor(() => utils.getByText(/升級後 Owner 還沒有用密碼登入過/));
    expect(utils.getByTestId("channel-join").querySelector(".login__error")).toBeNull();
    expect(utils.queryByText(/password join is not ready/)).toBeNull();
    expect(utils.queryByLabelText("密碼")).toBeNull();
    expect(utils.getByTestId("channel-join").textContent).toContain("ocserverd channel-enforce off");
  });
  /** auth/status as JSON, and the console shell stamped the way spa.go does. */
  function station(channelOnly: "0" | "1" | null) {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
      String(input) === "/"
        ? new Response(
            `<!doctype html><html><head>${channelOnly === null ? "" : `<meta name="oc-channel-only" content="${channelOnly}" />`}<title>OffiCraft</title></head><body></body></html>`,
            { status: 200, headers: { "Content-Type": "text/html" } },
          )
        : new Response(JSON.stringify({ password_set: true, mfa_required: false, password_join_available: true }), { status: 200 }),
    );
  }

  const ENFORCE_OFF = {
    ok: false,
    status: 409,
    error: "enforce mode is off on this station: sign in with the password instead (the browser joins the encrypted channel after the sign-in)",
  };

  it.each([
    ["zh", "這個站台目前不需要加入，請重新整理後登入。", "重新整理", "登入", "密碼"],
    ["en", "This station does not need a join right now. Reload the page and sign in.", "Reload", "Sign in", "Password"],
  ])("a 409 because enforce mode was turned off meanwhile (%s): says so without the station's words, and Reload reloads", async (lang, shown, reloadLabel, joinLabel, pwLabel) => {
    window.localStorage.setItem("oc.language", lang);
    try {
      const fetchSpy = station("0");
      setUp(ENFORCE_OFF);
      const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
      await waitFor(() => expect(utils.getByLabelText(pwLabel)).toHaveProperty("disabled", false));
      fireEvent.change(utils.getByLabelText(pwLabel), { target: { value: "the password" } });
      fireEvent.click(utils.getByRole("button", { name: joinLabel }));
      await waitFor(() => utils.getByText(shown));
      expect(fetchSpy.mock.calls.some(([u]) => String(u) === "/")).toBe(true);
      expect(utils.getByTestId("channel-join").textContent).not.toMatch(/enforce mode is off/);
      expect(utils.getByTestId("channel-join").querySelector("input")).toBeNull();
      expect(reload).not.toHaveBeenCalled();
      fireEvent.click(utils.getByRole("button", { name: reloadLabel }));
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });

  it.each([
    ["the shell still says channel-only", "1" as const],
    ["the shell carries no mark", null],
  ])("a 409 when %s is not read as enforce mode off: the technical detail stays", async (_when, mark) => {
    station(mark);
    setUp({ ok: false, status: 409, error: "this key cannot be registered for a browser: it was revoked, or it belongs to a machine" });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await submit(utils);
    await waitFor(() => expect(errorLines(utils)).toHaveLength(1));
    expect(errorLines(utils)[0]).toContain("技術細節：this key cannot be registered");
    expect(utils.queryByText("這個站台目前不需要加入，請重新整理後登入。")).toBeNull();
  });
});

describe("ChannelBlockedPage passkey join", () => {
  const realLocation = window.location;
  let idb: FakeIndexedDb;
  let reload: ReturnType<typeof vi.fn>;
  let sent: Record<string, unknown>[];
  const getAssertion = vi.fn();
  const parseRequestOptionsFromJSON = vi.fn((json: unknown) => ({ parsed: json }));

  afterEach(() => {
    vi.unstubAllGlobals();
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    Reflect.deleteProperty(navigator, "credentials");
    Object.defineProperty(window, "location", { configurable: true, value: realLocation });
    window.localStorage.removeItem("oc_token");
    window.localStorage.removeItem("oc.language");
    getAssertion.mockReset();
    parseRequestOptionsFromJSON.mockClear();
  });

  const OPTIONS = { challenge: "Y2hhbGxlbmdl", rpId: "station.test", userVerification: "required" };
  const STARTED = { ok: true, join_id: "pj-1", expires_in: 300, options: OPTIONS, server_public_key: new Uint8Array([48, 42]) };
  const JOINED = { ok: true, key_id: "ck-pk", status: "active", server_public_key: new Uint8Array([48, 42]), token: "passkey-token", expires_in: 7200 };
  const CREDENTIAL = { toJSON: () => ({ id: "cred-1", type: "public-key" }) };
  const STATION = { password_set: true, mfa_required: false, password_join_available: true, passkey_join_available: true };

  let sw: Harness;

  /** The Go client answers each start with `start(n)` (n counts from 1), each
   * finish with `finish(n)` and each password join with `join()`. */
  function setUp({
    station = STATION,
    shell = "1",
    webauthn = true,
    start = () => STARTED,
    finish = () => JOINED,
    join = () => ({ ok: false, error: "no password join in this test" }),
    show = true,
  }: {
    station?: Record<string, unknown>;
    shell?: "0" | "1";
    webauthn?: boolean;
    start?: (n: number) => Record<string, unknown>;
    finish?: (n: number) => Record<string, unknown>;
    join?: () => Record<string, unknown>;
    /** false: the page is shown later, by showPage. */
    show?: boolean;
  } = {}) {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
      String(input) === "/"
        ? new Response(`<!doctype html><html><head><meta name="oc-channel-only" content="${shell}" /></head><body></body></html>`, {
            status: 200,
            headers: { "Content-Type": "text/html" },
          })
        : new Response(JSON.stringify(station), { status: 200 }),
    );
    idb = fakeIndexedDb();
    reload = vi.fn();
    Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
    let starts = 0;
    let finishes = 0;
    // Per page: a start still on its way when a test ends must not land in the next one's list.
    sw = realWorker(
      {
        passkeyJoinStart: () => goAnswer(start(++starts)),
        passkeyJoinFinish: () => goAnswer(finish(++finishes)),
        join: () => goAnswer(join()),
      },
      idb,
    );
    sent = sw.posted;
    if (webauthn) {
      vi.stubGlobal(
        "PublicKeyCredential",
        Object.assign(function PublicKeyCredential() {}, { parseCreationOptionsFromJSON: vi.fn(), parseRequestOptionsFromJSON }),
      );
      Object.defineProperty(navigator, "credentials", { configurable: true, value: { create: vi.fn(), get: getAssertion } });
    }
    return show ? showPage() : (undefined as unknown as ReturnType<typeof render>);
  }

  function showPage() {
    return render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
  }

  const types = () => sent.map((m) => m.type);
  const BUTTON = "用通行密鑰登入";

  async function pressWhenPrepared(utils: ReturnType<typeof render>, button = BUTTON) {
    await waitFor(() => expect(types()).toContain("passkey-join-start"));
    fireEvent.click(utils.getByRole("button", { name: button }));
  }

  it.each([
    ["available, and the browser has WebAuthn", true, true, true],
    ["available, but the browser lacks WebAuthn", true, false, false],
    ["not available, though the browser has WebAuthn", false, true, false],
    ["not available, and the browser lacks WebAuthn", false, false, false],
  ])("%s: the passkey button is shown only for both, and the password form stays either way", async (_when, available, webauthn, shown) => {
    const utils = setUp({ station: { ...STATION, passkey_join_available: available }, webauthn });
    await waitFor(() => expect(utils.getByLabelText("密碼")).toHaveProperty("disabled", false));
    await new Promise((r) => setTimeout(r, 20));
    expect(utils.queryByRole("button", { name: BUTTON }) !== null).toBe(shown);
    expect(utils.getByRole("button", { name: "登入" })).not.toBeNull();
    expect(types()).toEqual(shown ? ["generate-key", "passkey-join-start"] : []);
  });

  it.each([
    ["password joining is not ready yet", { password_join_available: false }, /升級後 Owner 還沒有用密碼登入過/],
    ["password joining is disabled", { password_join_available: false, password_join_disabled: true }, /啟動紀錄/],
  ])("%s: the passkey button is still offered, without the password form", async (_when, over, sentence) => {
    const utils = setUp({ station: { ...STATION, ...over } });
    await waitFor(() => utils.getByText(sentence));
    await waitFor(() => utils.getByRole("button", { name: BUTTON }));
    expect(utils.queryByLabelText("密碼")).toBeNull();
  });

  it("joins: the join is started before the press, then WebAuthn, the finish, the record and the token, and a reload into the console", async () => {
    getAssertion.mockResolvedValue(CREDENTIAL);
    const utils = setUp();
    await waitFor(() => expect(types()).toEqual(["generate-key", "passkey-join-start"]));
    fireEvent.click(utils.getByRole("button", { name: BUTTON }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(types()).toEqual(["generate-key", "passkey-join-start", "passkey-join-finish", "commit-join", "reload-key"]);
    expect(parseRequestOptionsFromJSON).toHaveBeenCalledWith(OPTIONS);
    expect(getAssertion).toHaveBeenCalledWith({ publicKey: { parsed: OPTIONS } });
    const [, start, finish] = sent;
    expect(finish).toMatchObject({
      joinId: "pj-1",
      credential: '{"id":"cred-1","type":"public-key"}',
      serverSpki: new Uint8Array([48, 42]),
      label: expect.any(String),
    });
    expect(finish.publicSpki).toEqual(start.publicSpki);
    expect(window.localStorage.getItem("oc_token")).toBe("passkey-token");
    const rec = idb.data.get("browser") as Record<string, unknown>;
    expect(rec.keyId).toBe("ck-pk");
    expect(rec.publicSpki).toEqual(start.publicSpki);
    expect(Array.from(rec.serverSpki as Uint8Array)).toEqual([48, 42]);
    // toBe-style: toEqual takes any two CryptoKeys for equal.
    const held = (idb.data.get("browser-key") as { privateKey: CryptoKey; publicSpki: Uint8Array });
    const go = sw.programs[0].api;
    expect({
      heldIsTheRecords: held.publicSpki.join() === (rec.publicSpki as Uint8Array).join(),
      startSignedWithIt: go.passkeyJoinStart.mock.calls[0][1] === held.privateKey,
      finishSignedWithIt: go.passkeyJoinFinish.mock.calls[0][1] === held.privateKey,
      postedAKey: sent.some(holdsCryptoKey),
    }).toEqual({ heldIsTheRecords: true, startSignedWithIt: true, finishSignedWithIt: true, postedAKey: false });
  });

  it("the passkey dialog closed: says it was cancelled as the login wall does, sends no finish, and the same join is used on the next press", async () => {
    getAssertion.mockRejectedValue(new DOMException("closed", "NotAllowedError"));
    const utils = setUp();
    await pressWhenPrepared(utils);
    await waitFor(() => utils.getByText("已取消通行密鑰登入，可以再試一次或改用密碼。"));
    expect(utils.getByText("已取消通行密鑰登入，可以再試一次或改用密碼。").className).toBe("login__hint");
    expect(errorLines(utils)).toEqual([]);
    expect(types()).toEqual(["generate-key", "passkey-join-start"]);
    expect(reload).not.toHaveBeenCalled();
    getAssertion.mockResolvedValue(CREDENTIAL);
    fireEvent.click(utils.getByRole("button", { name: BUTTON }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(types()).toEqual(["generate-key", "passkey-join-start", "passkey-join-finish", "commit-join", "reload-key"]);
    expect(sent[2]).toMatchObject({ joinId: "pj-1" });
  });

  it.each([
    ["the browser or an extension hands back no toJSON", () => getAssertion.mockResolvedValue({}), "這個瀏覽器或擴充功能無法使用通行密鑰，請更新後再試，或改用密碼登入。"],
    ["the browser refuses for another reason", () => getAssertion.mockRejectedValue(new DOMException("no", "SecurityError")), "通行密鑰登入失敗，請再試一次或改用密碼。"],
  ])("%s: the login wall's sentence, and no finish is sent", async (_when, browser, shown) => {
    browser();
    const utils = setUp();
    await pressWhenPrepared(utils);
    await waitFor(() => expect(errorLines(utils)).toEqual([shown]));
    expect(types()).toEqual(["generate-key", "passkey-join-start"]);
    expect(reload).not.toHaveBeenCalled();
  });

  it.each([
    [
      "zh",
      {
        fields: ["密碼", "6 位數驗證碼"],
        hints: ["來自你的驗證器 App"],
        buttons: ["登入", "用通行密鑰登入"],
        text: "來自你的驗證器 App登入用通行密鑰登入",
      },
    ],
    [
      "en",
      {
        fields: ["Password", "6-digit code"],
        hints: ["From your authenticator app"],
        buttons: ["Sign in", "Sign in with a passkey"],
        text: "From your authenticator appSign inSign in with a passkey",
      },
    ],
  ])("shows the same field labels, hint, buttons and nothing else as the login wall (%s)", async (lang, expected) => {
    window.localStorage.setItem("oc.language", lang);
    const visible = (root: HTMLElement) => ({
      fields: Array.from(root.querySelectorAll("input"), (el) => el.placeholder),
      hints: Array.from(root.querySelectorAll(".login__hint"), (el) => el.textContent),
      buttons: Array.from(root.querySelectorAll("button"), (el) => el.textContent),
      text: root.querySelector("form")?.textContent,
    });
    const join = setUp({ station: { ...STATION, mfa_required: true } });
    await waitFor(() => join.getByRole("button", { name: expected.buttons[1] }));
    expect(visible(join.getByTestId("channel-join"))).toEqual(expected);
    join.unmount();

    const wall = render(
      <I18nProvider>
        <LoginPage onSuccess={() => undefined} mfaRequired passkeyLoginAvailable />
      </I18nProvider>,
    );
    expect(visible(wall.container)).toEqual(expected);
  });

  it.each([
    [
      "the station refuses the passkey (401)",
      { ok: false, status: 401, error: "the passkey join was refused" },
      "通行密鑰登入失敗，請再試一次或改用密碼。",
      "Passkey sign-in failed. Try again, or use the password.",
    ],
    [
      "the station's join slots are full (429)",
      { ok: false, status: 429, error: "too many failed credential attempts; retry in 1s" },
      "目前同時處理的登入太多，請於 1 秒後再試。",
      "Too many logins in flight. Try again in 1s.",
    ],
    [
      "the key cannot be registered while enforce mode is still on (409)",
      { ok: false, status: 409, error: "this key cannot be registered for a browser: it was revoked, or it belongs to a machine" },
      "站台沒有完成這次登入。技術細節：this key cannot be registered for a browser: it was revoked, or it belongs to a machine",
      "The station did not complete the sign-in. Technical details: this key cannot be registered for a browser: it was revoked, or it belongs to a machine",
    ],
    [
      "the finish reached another server key",
      { ok: false, kind: "join_server_key", error: "the station's key changed during the join" },
      "站台的回應沒有通過驗證，可能在途中被改過。",
      "The station's answer failed verification; it may have been altered on the way.",
    ],
    [
      "the station cannot be reached",
      { ok: false, kind: "unreachable", error: "encrypted channel unavailable (websocket): failed" },
      "無法經加密通道連上站台，請確認連線後再試。",
      "Can't reach the station through the encrypted channel; check the connection and try again.",
    ],
  ])("the finish fails because %s: told in the console's language, nothing is kept, and a new join is prepared", async (_why, answer, zh, en) => {
    for (const [lang, shown, button] of [["zh", zh, BUTTON], ["en", en, "Sign in with a passkey"]]) {
      window.localStorage.setItem("oc.language", lang);
      getAssertion.mockResolvedValue(CREDENTIAL);
      const utils = setUp({ finish: () => answer });
      await pressWhenPrepared(utils, button);
      await waitFor(() => utils.getByText(shown));
      expect(types().slice(0, 3)).toEqual(["generate-key", "passkey-join-start", "passkey-join-finish"]);
      await waitFor(() => expect(types()).toEqual(["generate-key", "passkey-join-start", "passkey-join-finish", "generate-key", "passkey-join-start"]));
      expect(idb.data.has("browser")).toBe(false);
      expect(window.localStorage.getItem("oc_token")).toBeNull();
      expect(reload).not.toHaveBeenCalled();
      utils.unmount();
    }
  });

  it.each([
    [
      "this address cannot carry a passkey (400)",
      { ok: false, status: 400, error: "passkeys are not available on this host" },
      "這個網址不能使用通行密鑰，請改用新增通行密鑰時的網址開啟主控台，或改用密碼。",
      "Passkeys can't be used at this address; open the console at the address where the passkey was added, or use the password.",
    ],
    [
      "the station's answer names another key than the connection's",
      { ok: false, kind: "join_server_key", error: "the station's key changed during the join" },
      "站台的回應沒有通過驗證，可能在途中被改過。",
      "The station's answer failed verification; it may have been altered on the way.",
    ],
    [
      "the station's answer carries a challenge not bound to this browser's key",
      { ok: false, kind: "join_reply", error: "the station's answer is malformed" },
      "站台的回應沒有通過驗證，可能在途中被改過。",
      "The station's answer failed verification; it may have been altered on the way.",
    ],
    [
      "the station cannot be reached",
      { ok: false, kind: "unreachable", error: "encrypted channel unavailable (websocket): failed" },
      "無法經加密通道連上站台，請確認連線後再試。",
      "Can't reach the station through the encrypted channel; check the connection and try again.",
    ],
  ])("the start fails because %s: the press tries again, says why, and WebAuthn is never asked", async (_why, answer, zh, en) => {
    for (const [lang, shown, button] of [["zh", zh, BUTTON], ["en", en, "Sign in with a passkey"]]) {
      window.localStorage.setItem("oc.language", lang);
      const utils = setUp({ start: () => answer });
      await pressWhenPrepared(utils, button);
      await waitFor(() => utils.getByText(shown));
      expect(types()).toEqual(["generate-key", "passkey-join-start", "generate-key", "passkey-join-start"]);
      expect(getAssertion).not.toHaveBeenCalled();
      utils.unmount();
    }
  });

  it.each([
    ["zh", "這個站台目前不需要加入，請重新整理後登入。", BUTTON],
    ["en", "This station does not need a join right now. Reload the page and sign in.", "Sign in with a passkey"],
  ])("a 409 because enforce mode was turned off meanwhile (%s): says so, and the passkey button goes away", async (lang, shown, button) => {
    window.localStorage.setItem("oc.language", lang);
    getAssertion.mockResolvedValue(CREDENTIAL);
    const utils = setUp({ shell: "0", finish: () => ({ ok: false, status: 409, error: "enforce mode is off on this station" }) });
    await pressWhenPrepared(utils, button);
    await waitFor(() => utils.getByText(shown));
    expect(utils.queryByRole("button", { name: button })).toBeNull();
    expect(utils.getByTestId("channel-join").textContent).not.toMatch(/enforce mode is off/);
  });

  it("a prepared join too close to expiry is started again on the press, and WebAuthn gets the new one", async () => {
    getAssertion.mockResolvedValue(CREDENTIAL);
    const second = { ...OPTIONS, challenge: "c2Vjb25k" };
    const utils = setUp({ start: (n) => (n === 1 ? { ...STARTED, expires_in: 0 } : { ...STARTED, join_id: "pj-2", options: second }) });
    await pressWhenPrepared(utils);
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(types()).toEqual(["generate-key", "passkey-join-start", "generate-key", "passkey-join-start", "passkey-join-finish", "commit-join", "reload-key"]);
    expect(getAssertion).toHaveBeenCalledWith({ publicKey: { parsed: second } });
    expect(sent[4]).toMatchObject({ joinId: "pj-2" });
  });

  it("a prepared join that went stale while the page was hidden is started again when the page shows", async () => {
    const utils = setUp({ start: () => ({ ...STARTED, expires_in: 0 }) });
    await waitFor(() => utils.getByRole("button", { name: BUTTON }));
    await waitFor(() => expect(types()).toEqual(["generate-key", "passkey-join-start"]));
    await new Promise((r) => setTimeout(r, 20));
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(types()).toEqual(["generate-key", "passkey-join-start", "generate-key", "passkey-join-start"]));
  });

  it("a page left open is given a new join before the prepared one expires, and the press uses the new one", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      getAssertion.mockResolvedValue(CREDENTIAL);
      const utils = setUp({ start: (n) => ({ ...STARTED, join_id: `pj-${n}` }) });
      await vi.waitFor(() => expect(types()).toEqual(["generate-key", "passkey-join-start"]));
      await vi.advanceTimersByTimeAsync(200_000);
      expect(types()).toEqual(["generate-key", "passkey-join-start"]);
      await vi.advanceTimersByTimeAsync(50_000);
      await vi.waitFor(() => expect(types()).toEqual(["generate-key", "passkey-join-start", "generate-key", "passkey-join-start"]));

      fireEvent.click(utils.getByRole("button", { name: BUTTON }));
      await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
      expect(types()).toEqual(["generate-key", "passkey-join-start", "generate-key", "passkey-join-start", "passkey-join-finish", "commit-join", "reload-key"]);
      expect(sent[4]).toMatchObject({ joinId: "pj-2" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("while a passkey join is under way, the passkey button and the password Join are both disabled, so neither sends a second join", async () => {
    let answer: (c: unknown) => void = () => undefined;
    getAssertion.mockImplementation(() => new Promise((r) => (answer = r)));
    const utils = setUp();
    await waitFor(() => utils.getByRole("button", { name: BUTTON }));
    fireEvent.change(utils.getByLabelText("密碼"), { target: { value: "the password" } });
    const passkey = utils.getByRole("button", { name: BUTTON });
    const join = utils.getByRole("button", { name: "登入" });
    await waitFor(() => expect(join).toHaveProperty("disabled", false));

    await pressWhenPrepared(utils);
    await waitFor(() => expect(getAssertion).toHaveBeenCalledTimes(1));
    expect(passkey).toHaveProperty("disabled", true);
    expect(join).toHaveProperty("disabled", true);
    fireEvent.click(passkey);
    fireEvent.click(join);
    await new Promise((r) => setTimeout(r, 20));
    expect(getAssertion).toHaveBeenCalledTimes(1);
    expect(types()).toEqual(["generate-key", "passkey-join-start"]);

    answer(CREDENTIAL);
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(types()).toEqual(["generate-key", "passkey-join-start", "passkey-join-finish", "commit-join", "reload-key"]);
  });

  it("a refusal after the join expired says it expired, in the console's language", async () => {
    for (const [lang, shown, button] of [
      ["zh", "通行密鑰的請求在確認前就過期了，請再試一次。", BUTTON],
      ["en", "The passkey request expired before it was confirmed; try again.", "Sign in with a passkey"],
    ]) {
      window.localStorage.setItem("oc.language", lang);
      getAssertion.mockResolvedValue(CREDENTIAL);
      const utils = setUp({ start: () => ({ ...STARTED, expires_in: 0 }), finish: () => ({ ok: false, status: 401, error: "the passkey join was refused" }) });
      await pressWhenPrepared(utils, button);
      await waitFor(() => utils.getByText(shown));
      utils.unmount();
    }
  });

  it("a wrong password after the passkey join was prepared, then the passkey: the worker ends with the key of the record written", async () => {
    getAssertion.mockResolvedValue(CREDENTIAL);
    const utils = setUp({ join: () => ({ ok: false, error: "the password is wrong, or the station's answer was altered on the way", kind: "join_auth" }) });
    await waitFor(() => expect(types()).toEqual(["generate-key", "passkey-join-start"]));
    fireEvent.change(utils.getByLabelText("密碼"), { target: { value: "a guess" } });
    fireEvent.click(utils.getByRole("button", { name: "登入" }));
    await waitFor(() => expect(errorLines(utils)).toEqual(["密碼錯誤，請再試一次"]));
    fireEvent.click(utils.getByRole("button", { name: BUTTON }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(types()).toEqual(["generate-key", "passkey-join-start", "generate-key", "password-join", "passkey-join-finish", "commit-join", "reload-key"]);
    const prepared = sent[1].publicSpki as Uint8Array;
    const rec = idb.data.get("browser") as Record<string, unknown>;
    const held = idb.data.get("browser-key") as { privateKey: CryptoKey; publicSpki: Uint8Array };
    expect({
      heldIsPassKeys: held.privateKey === sw.programs[0].api.passkeyJoinFinish.mock.calls[0][1],
      heldMatchesRecord: held.publicSpki.join() === (rec.publicSpki as Uint8Array).join(),
      recordIsPassKeys: (rec.publicSpki as Uint8Array).join() === prepared.join(),
      passwordKeyWasAnother: (sent[3].publicSpki as Uint8Array).join() !== prepared.join(),
    }).toEqual({ heldIsPassKeys: true, heldMatchesRecord: true, recordIsPassKeys: true, passwordKeyWasAnother: true });
  });

  it("this browser joined in another tab: the worker makes no key, nothing goes to the station, the press says so in the console's language, and Reload reloads", async () => {
    for (const [lang, shown, button, reloadName] of [
      ["zh", "這個瀏覽器已經在另一個分頁登入，請重新整理這一頁。", BUTTON, "重新整理"],
      ["en", "This browser is already signed in from another tab. Reload this page.", "Sign in with a passkey", "Reload"],
    ]) {
      window.localStorage.setItem("oc.language", lang);
      setUp({ show: false });
      const record = await joinedInAnotherTab(sw);
      const utils = showPage();
      await waitFor(() => utils.getByRole("button", { name: button }));
      await waitFor(() => expect(types()).toEqual(["generate-key"]));
      fireEvent.click(utils.getByRole("button", { name: button }));
      await waitFor(() => expect(errorLines(utils)).toEqual([shown]));
      expect(types()).toEqual(["generate-key", "generate-key"]);
      expect({
        getAssertion: getAssertion.mock.calls.length,
        reloads: reload.mock.calls.length,
        record: idb.data.get("browser"),
        toStation: sw.programs.flatMap((g) => [...g.api.passkeyJoinStart.mock.calls, ...g.api.passkeyJoinFinish.mock.calls]),
      }).toEqual({ getAssertion: 0, reloads: 0, record, toStation: [] });
      fireEvent.click(utils.getByRole("button", { name: reloadName }));
      expect(reload).toHaveBeenCalledTimes(1);
      utils.unmount();
    }
  });

  it("the password join still works next to the passkey button, and its answer is kept", async () => {
    const utils = setUp({ join: () => ({ ...JOINED, token: "password-token" }) });
    await waitFor(() => expect(types()).toEqual(["generate-key", "passkey-join-start"]));
    utils.getByRole("button", { name: BUTTON });
    fireEvent.change(utils.getByLabelText("密碼"), { target: { value: "the password" } });
    fireEvent.click(utils.getByRole("button", { name: "登入" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(types()).toEqual(["generate-key", "passkey-join-start", "generate-key", "password-join", "commit-join", "reload-key"]);
    expect(getAssertion).not.toHaveBeenCalled();
    expect(window.localStorage.getItem("oc_token")).toBe("password-token");
  });
});

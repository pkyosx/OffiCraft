// Password join: the blocked page's join form, which joins and signs in.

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

import { fakeIndexedDb, type FakeIndexedDb } from "../test/fakeIndexedDb";
import { stubChannelBrowser, unstubChannelBrowser } from "../test/channelBrowser";
import { I18nProvider } from "../i18n";
import { api } from "../api";
import { ChannelBlockedPage } from "./ChannelBlockedPage";

function authStatus(body: Record<string, unknown>) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify(body), { status: 200 }));
}

beforeEach(() => vi.restoreAllMocks());
afterEach(() => vi.restoreAllMocks());

describe("ChannelBlockedPage password join", () => {
  it("shows a join form with the code field when the station has a record and two-step verification", async () => {
    authStatus({ password_set: true, mfa_required: true, password_join_available: true });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByLabelText("驗證碼"));
    expect(utils.getByTestId("channel-join").textContent).toContain(
      "這個站台只接受加密通道。輸入 Owner 密碼，讓這個瀏覽器加入並登入。密碼不會送出去，只用來和站台互相確認。",
    );
    expect(utils.getByLabelText("密碼")).not.toBeNull();
    expect(utils.getByRole("button", { name: "加入" })).toHaveProperty("disabled", true);
  });

  it("with two-step verification, Join stays disabled until the code is filled in too", async () => {
    authStatus({ password_set: true, mfa_required: true, password_join_available: true });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByLabelText("驗證碼"));
    fireEvent.change(utils.getByLabelText("密碼"), { target: { value: "the password" } });
    fireEvent.change(utils.getByLabelText("驗證碼"), { target: { value: "   " } });
    expect(utils.getByRole("button", { name: "加入" })).toHaveProperty("disabled", true);
    fireEvent.change(utils.getByLabelText("驗證碼"), { target: { value: "123456" } });
    expect(utils.getByRole("button", { name: "加入" })).toHaveProperty("disabled", false);
  });

  it("without two-step verification there is no code field, and the password alone enables Join", async () => {
    authStatus({ password_set: true, mfa_required: false, password_join_available: true });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => expect(utils.getByLabelText("密碼")).toHaveProperty("disabled", false));
    expect(utils.queryByLabelText("驗證碼")).toBeNull();
    expect(Array.from(utils.getByTestId("channel-join").querySelectorAll("input"))).toHaveLength(1);
    fireEvent.change(utils.getByLabelText("密碼"), { target: { value: "the password" } });
    expect(utils.getByRole("button", { name: "加入" })).toHaveProperty("disabled", false);
  });

  it("the station's status cannot be read: says so, and Retry reads it again", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("down", { status: 503 }));
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByText("沒有加入：Error: HTTP 503"));
    expect(utils.getByLabelText("密碼")).toHaveProperty("disabled", true);
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ password_set: true, mfa_required: false, password_join_available: true }), { status: 200 }));
    fireEvent.click(utils.getByRole("button", { name: "重試" }));
    await waitFor(() => expect(utils.getByLabelText("密碼")).toHaveProperty("disabled", false));
    expect(utils.queryByText(/^沒有加入：/)).toBeNull();
    expect(utils.queryByRole("button", { name: "重試" })).toBeNull();
  });

  it("says password join is not ready yet and keeps the existing instructions", async () => {
    authStatus({ password_set: true, mfa_required: false, password_join_available: false });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByText(/升級後 Owner 還沒有用密碼登入過/));
    expect(Array.from(utils.getByTestId("channel-join").querySelectorAll(".login__hint")).map((el) => el.textContent)[2]).toBe(
      "這個站台只接受加密通道，而這個瀏覽器還沒有加入。請改用已加入的瀏覽器。沒有已加入的瀏覽器時：在 server 主機上用這個站台的設定執行 ocserverd channel-enforce off，在這個瀏覽器登入一次（登入時就會加入），再到「帳號安全 › 加密通道」重新按「強制加密」。",
    );
    expect(utils.queryByLabelText("密碼")).toBeNull();
  });

  it("says password join cannot be used here and points only at the server host, not at a sign-in", async () => {
    authStatus({ password_set: true, mfa_required: false, password_join_disabled: true });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByText(/啟動紀錄/));
    expect(Array.from(utils.getByTestId("channel-join").querySelectorAll(".login__hint")).map((el) => el.textContent)).toEqual([
      "讓這個瀏覽器加入",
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
      expect(Array.from(utils.getByTestId("channel-join").querySelectorAll(".login__hint")).map((el) => el.textContent)).toEqual([
        "Join this browser",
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
  });

  const shown = (utils: ReturnType<typeof render>) => ({
    text: Array.from(utils.getByTestId("channel-join").querySelectorAll(".login__card > *"), (el) => el.textContent),
    fields: utils.getByTestId("channel-join").querySelectorAll("input").length,
    buttons: utils.getByTestId("channel-join").querySelectorAll("button").length,
  });

  it("no service worker: the sentence instead of the join form", async () => {
    authStatus({ password_set: true, mfa_required: false, password_join_available: true });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByTestId("channel-unsupported"));
    expect(shown(utils)).toEqual({
      text: ["讓這個瀏覽器加入", "這個瀏覽器不能使用加密通道，請改用其他瀏覽器。"],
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
      text: ["讓這個瀏覽器加入", "這個瀏覽器不能使用加密通道，請改用其他瀏覽器。", "無痕視窗通常存不了金鑰。"],
      fields: 0,
      buttons: 0,
    });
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
    await waitFor(() => expect(utils.getByRole("heading").textContent).toBe("Join this browser"));
    expect(utils.getByRole("button", { name: "Join" })).not.toBeNull();
    expect(window.localStorage.getItem("oc.language")).toBe("en");
  });

  it("adopting the station's language sends the station no settings write, even from a browser still signed in", async () => {
    window.localStorage.removeItem("oc.language");
    window.localStorage.setItem("oc_token", "held-token");
    try {
      authStatus({ password_set: true, mfa_required: false, password_join_available: true, display_language: "en" });
      const patchSettings = vi.spyOn(api, "patchServerSettings");
      const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
      await waitFor(() => expect(utils.getByRole("heading").textContent).toBe("Join this browser"));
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
    expect(utils.getByRole("heading").textContent).toBe("Join this browser");
    expect(window.localStorage.getItem("oc.language")).toBe("en");
  });
});

describe("ChannelBlockedPage password join refused", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  });

  /** Submits the form; the worker answers the join the way public/sw.js does. */
  async function refusedWith(answer: Record<string, unknown>) {
    authStatus({ password_set: true, mfa_required: false, password_join_available: true });
    vi.stubGlobal("indexedDB", fakeIndexedDb());
    const sent: unknown[] = [];
    const worker = {
      postMessage: (msg: { type?: string }, ports?: MessagePort[]) => {
        sent.push(msg.type);
        ports?.[0]?.postMessage(msg.type === "password-join" ? { ok: false, ...answer } : { ok: true });
      },
    };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { controller: worker, ready: Promise.resolve({ active: worker }), addEventListener: vi.fn() },
    });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByLabelText("密碼"));
    fireEvent.change(utils.getByLabelText("密碼"), { target: { value: "a guess" } });
    await waitFor(() => expect(utils.getByRole("button", { name: "加入" })).toHaveProperty("disabled", false));
    fireEvent.click(utils.getByRole("button", { name: "加入" }));
    await waitFor(() => utils.getByText(/^沒有加入：/));
    expect(sent).toEqual(["password-join"]);
    return utils.getByText(/^沒有加入：/).textContent;
  }

  it.each([
    [
      "this browser cannot open the station's answer with the password",
      { error: "the password is wrong, or the station's answer was altered on the way", kind: "join_auth" },
      "沒有加入：密碼錯誤，或站台的回應在途中被改過",
    ],
    [
      "the sealed answer names another station key",
      { error: "the station's key changed during the join", kind: "join_server_key" },
      "沒有加入：站台的回應沒有通過驗證，可能在途中被改過",
    ],
    [
      "the station refuses the finish",
      { error: "the join did not complete: wrong password or code, or the exchange was altered on the way", status: 401 },
      "沒有加入：密碼或驗證碼錯誤，或交換的內容在途中被改過",
    ],
    [
      "the station's join slots are full",
      { error: "too many failed credential attempts; retry in 1s", status: 429 },
      "沒有加入：目前同時處理的加入太多，請稍候再試",
    ],
    [
      "the station refuses for a reason of its own",
      {
        error: "this key cannot be registered for a browser: it was revoked, or it belongs to a machine. Clear this site's data in the browser to create a new key",
        status: 409,
      },
      "沒有加入：站台沒有完成這次加入。技術細節：this key cannot be registered for a browser: it was revoked, or it belongs to a machine. Clear this site's data in the browser to create a new key",
    ],
  ])("%s: told in the console's language", async (_when, answer, shown) => {
    expect(await refusedWith(answer)).toBe(shown);
  });

  it("the key cannot be stored when joining: the sentence and the private-window hint replace the form", async () => {
    authStatus({ password_set: true, mfa_required: false, password_join_available: true });
    const idb = fakeIndexedDb();
    idb.refuseKeys = true;
    vi.stubGlobal("indexedDB", idb);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sent: unknown[] = [];
    const worker = { postMessage: (msg: { type?: string }) => sent.push(msg.type) };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { controller: worker, ready: Promise.resolve({ active: worker }), addEventListener: vi.fn() },
    });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    fireEvent.change(await utils.findByLabelText("密碼"), { target: { value: "the password" } });
    await waitFor(() => expect(utils.getByRole("button", { name: "加入" })).toHaveProperty("disabled", false));
    fireEvent.click(utils.getByRole("button", { name: "加入" }));
    await waitFor(() => utils.getByTestId("channel-unsupported"));
    expect(Array.from(utils.getByTestId("channel-join").querySelectorAll(".login__card > *"), (el) => el.textContent)).toEqual([
      "讓這個瀏覽器加入",
      "這個瀏覽器不能使用加密通道，請改用其他瀏覽器。",
      "無痕視窗通常存不了金鑰。",
    ]);
    expect(sent).toEqual([]);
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
    vi.stubGlobal("indexedDB", idb);
    reload = vi.fn();
    Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
    const sent: { type?: string; password?: string; code?: string }[] = [];
    const worker = {
      postMessage: (msg: { type?: string }, ports?: MessagePort[]) => {
        sent.push(msg);
        ports?.[0]?.postMessage(
          msg.type === "password-join"
            ? { ok: true, key_id: "ck-new", status: "active", server_public_key: new Uint8Array([48, 42]), token: "join-token", expires_in: 7200 }
            : { ok: true },
        );
      },
    };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { controller: worker, ready: Promise.resolve({ active: worker }), addEventListener: vi.fn() },
    });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByLabelText("驗證碼"));
    fireEvent.change(utils.getByLabelText("密碼"), { target: { value: "the password" } });
    fireEvent.change(utils.getByLabelText("驗證碼"), { target: { value: " 123456 " } });
    await waitFor(() => expect(utils.getByRole("button", { name: "加入" })).toHaveProperty("disabled", false));
    fireEvent.click(utils.getByRole("button", { name: "加入" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(sent.map((m) => m.type)).toEqual(["password-join", "reload-key"]);
    expect(sent[0]).toMatchObject({ password: "the password", code: "123456" });
    expect(window.localStorage.getItem("oc_token")).toBe("join-token");
    const rec = idb.data.get("browser") as Record<string, unknown>;
    expect(Object.keys(rec).sort()).toEqual(
      ["joinedAt", "keyId", "label", "privateKey", "publicSpki", "serverFingerprint", "serverSpki"],
    );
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
    vi.stubGlobal("indexedDB", idb);
    reload = vi.fn();
    Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
    sent = [];
    const worker = {
      postMessage: (msg: { type?: string }, ports?: MessagePort[]) => {
        sent.push(msg.type ?? "");
        ports?.[0]?.postMessage(msg.type === "password-join" ? joinAnswer : { ok: true });
      },
    };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { controller: worker, ready: Promise.resolve({ active: worker }), addEventListener: vi.fn() },
    });
  }

  async function submit(utils: ReturnType<typeof render>) {
    await waitFor(() => expect(utils.getByLabelText("密碼")).toHaveProperty("disabled", false));
    fireEvent.change(utils.getByLabelText("密碼"), { target: { value: "the password" } });
    fireEvent.click(utils.getByRole("button", { name: "加入" }));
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
    await waitFor(() => utils.getByText(/^沒有加入：/));
    expect(utils.getByText(/^沒有加入：/).textContent).toContain("站台沒有完成這次加入。");
    expect(idb.data.has("browser")).toBe(false);
    expect(window.localStorage.getItem("oc_token")).toBeNull();
    expect(sent).toEqual(["password-join"]);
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
    expect(sent).toEqual(["password-join"]);
    commit();
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(sent).toEqual(["password-join", "reload-key"]);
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
    expect(utils.queryByText(/^沒有加入：/)).toBeNull();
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
    ["zh", "這個站台目前不需要用密碼加入，請重新整理後登入。", "重新整理", "加入", "密碼"],
    ["en", "This station does not need a password join right now. Reload the page and sign in.", "Reload", "Join", "Password"],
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
    await waitFor(() => utils.getByText(/^沒有加入：/));
    expect(utils.getByText(/^沒有加入：/).textContent).toContain("技術細節：this key cannot be registered");
    expect(utils.queryByText("這個站台目前不需要用密碼加入，請重新整理後登入。")).toBeNull();
  });
});

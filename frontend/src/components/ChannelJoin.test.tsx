// Password join: the blocked page's join form, which joins and signs in.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
import { fakeIndexedDb, type FakeIndexedDb } from "../test/fakeIndexedDb";
import { I18nProvider } from "../i18n";
import { api } from "../api";
import { ChannelBlockedPage } from "./ChannelBlockedPage";

function authStatus(body: Record<string, unknown>) {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }));
}

beforeEach(() => vi.restoreAllMocks());
afterEach(() => vi.restoreAllMocks());

describe("ChannelBlockedPage password join", () => {
  it("shows a join form with the 2FA field when the station has a record and 2FA", async () => {
    authStatus({ password_set: true, mfa_required: true, password_join_available: true });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByLabelText("2FA 驗證碼"));
    expect(utils.getByTestId("channel-join").textContent).toContain(
      "這個站台只接受加密通道。輸入 Owner 密碼，讓這個瀏覽器加入並登入。密碼不會送出去，只用來和站台互相確認。",
    );
    expect(utils.getByLabelText("密碼")).not.toBeNull();
    expect(utils.getByRole("button", { name: "加入" })).toHaveProperty("disabled", true);
  });

  it("says password join is not ready yet and keeps the existing instructions", async () => {
    authStatus({ password_set: true, mfa_required: false, password_join_available: false });
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    await waitFor(() => utils.getByText(/升級後 Owner 還沒有用密碼登入過/));
    expect(utils.getByTestId("channel-join").textContent).toContain("ocserverd channel-enforce off");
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
      "沒有加入：密碼或 2FA 驗證碼錯誤，或交換的內容在途中被改過",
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

  it("stores the joined key and the token the join brought back, then reloads into the console: no waiting, no second sign-in", async () => {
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
    await waitFor(() => utils.getByLabelText("2FA 驗證碼"));
    fireEvent.change(utils.getByLabelText("密碼"), { target: { value: "the password" } });
    fireEvent.change(utils.getByLabelText("2FA 驗證碼"), { target: { value: " 123456 " } });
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
    expect(utils.queryByTestId("channel-join-wait")).toBeNull();
  });
});

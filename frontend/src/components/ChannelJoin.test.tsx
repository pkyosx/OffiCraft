// Password join: the blocked page's join form / waiting screen, and the
// pending list with Approve / Reject on a device that has already joined.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
import { fakeIndexedDb } from "../test/fakeIndexedDb";
import { I18nProvider } from "../i18n";
import { api } from "../api";
import type { ChannelStatusView } from "../types";
import { ChannelBlockedPage } from "./ChannelBlockedPage";
import { ChannelPendingBrowsers } from "./ChannelPendingBrowsers";

const STATUS: ChannelStatusView = {
  enforce: true,
  serverFingerprint: "3f9a",
  keys: [
    { keyId: "ck-1", kind: "browser", machineId: null, label: "Eva laptop", status: "active",
      fingerprint: "aa", createdTs: 1, lastSeenTs: null },
    { keyId: "ck-new", kind: "browser", machineId: null, label: "Firefox on Linux", status: "pending",
      fingerprint: "bb", createdTs: 1, lastSeenTs: null, confirmationCode: "159135" },
  ],
  machines: {},
  legacyMemberIds: [],
};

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
    expect(utils.getByTestId("channel-join").textContent).toContain("密碼不會送出去");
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

  it("shows the confirmation code while waiting for approval", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ key_id: "ck-new", status: "pending" }), { status: 200 }),
    );
    const utils = render(<I18nProvider><ChannelBlockedPage reason="join-pending" detail="159135" /></I18nProvider>);
    expect(utils.getByTestId("channel-join-code").textContent).toBe("159 135");
    expect(Array.from(utils.getByTestId("channel-join-wait").querySelectorAll(".login__hint")).map((el) => el.textContent)).toEqual([
      "等待確認",
      "到已經加入的裝置上，打開「帳號安全 › 加密通道」。確認那裡顯示的確認碼和這裡相同，再按「核准」。",
      "確認碼",
      "核准後這個畫面會自動往下走。加入不等於登入：如果接著出現登入頁，請在那裡照常登入。",
    ]);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith("/api/channel/join/status", { cache: "no-store" }));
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

describe("ChannelBlockedPage waiting for approval, in English", () => {
  it("says a sign-in may still follow the approval", () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(JSON.stringify({ key_id: "ck-new", status: "pending" }), { status: 200 }),
      );
      const utils = render(<I18nProvider><ChannelBlockedPage reason="join-pending" detail="159135" /></I18nProvider>);
      expect(Array.from(utils.getByTestId("channel-join-wait").querySelectorAll(".login__hint")).map((el) => el.textContent)).toEqual([
        "Waiting for approval",
        "On a device that has already joined, open Account security › Encrypted channel. Check that the code shown there matches the code here, then press Approve.",
        "Confirmation code",
        "This page moves on by itself once the browser is approved. Joining does not sign you in: if the sign-in page appears, sign in there as usual.",
      ]);
    } finally {
      window.localStorage.removeItem("oc.language");
    }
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
        error: "3 browsers are already waiting for approval: approve or reject them on a device that has already joined, or wait 15 minutes",
        status: 409,
      },
      "沒有加入：站台沒有完成這次加入。技術細節：3 browsers are already waiting for approval: approve or reject them on a device that has already joined, or wait 15 minutes",
    ],
  ])("%s: told in the console's language", async (_when, answer, shown) => {
    expect(await refusedWith(answer)).toBe(shown);
  });
});

describe("ChannelPendingBrowsers", () => {
  it("lists only pending browsers with their code, and approves or rejects", async () => {
    const approve = vi.spyOn(api, "approveChannelKey").mockResolvedValue(STATUS);
    const remove = vi.spyOn(api, "removeChannelKey").mockResolvedValue(STATUS);
    const changed = vi.fn();
    const utils = render(<I18nProvider><ChannelPendingBrowsers status={STATUS} onChanged={changed} /></I18nProvider>);
    expect(utils.queryByTestId("channel-pending-ck-1")).toBeNull();
    const row = utils.getByTestId("channel-pending-ck-new");
    expect(row.textContent).toContain("Firefox on Linux");
    expect(row.textContent).toContain("確認碼 159 135");
    fireEvent.click(utils.getByRole("button", { name: "核准" }));
    await waitFor(() => expect(approve).toHaveBeenCalledWith("ck-new", "159135"));
    fireEvent.click(utils.getByRole("button", { name: "拒絕" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("ck-new"));
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("renders nothing when no browser waits", () => {
    const utils = render(
      <I18nProvider>
        <ChannelPendingBrowsers status={{ ...STATUS, keys: [STATUS.keys[0]] }} onChanged={() => undefined} />
      </I18nProvider>,
    );
    expect(utils.queryByTestId("channel-pending-browsers")).toBeNull();
  });
});

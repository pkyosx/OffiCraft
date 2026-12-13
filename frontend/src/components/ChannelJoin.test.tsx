// Password join: the blocked page's join form / waiting screen, and the
// pending list with Approve / Reject on a device that has already joined.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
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

  it("shows the confirmation code while waiting for approval", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ key_id: "ck-new", status: "pending" }), { status: 200 }),
    );
    const utils = render(<I18nProvider><ChannelBlockedPage reason="join-pending" detail="159135" /></I18nProvider>);
    expect(utils.getByTestId("channel-join-code").textContent).toBe("159 135");
    expect(utils.getByTestId("channel-join-wait").textContent).toContain("帳號安全 › 加密通道");
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith("/api/channel/join/status", { cache: "no-store" }));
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

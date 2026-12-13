// 帳號安全 › 加密通道 and the yellow/red marks, against a stubbed adapter.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, fireEvent, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { api } from "../api";
import type { ChannelStatusView, Member } from "../types";
import { ChannelPanel } from "./ChannelPanel";
import { ChannelLegacyMemberMark, ChannelMachineMark } from "./ChannelMarks";
import { ChannelStatusProvider, resetChannelStatusForTest } from "../hooks/useChannelStatus";

const STATUS: ChannelStatusView = {
  enforce: false,
  serverFingerprint: "3f9a1c7e5b2d4a6f8e0c1b3d5f7a9c2e",
  keys: [
    { keyId: "ck-1", kind: "browser", machineId: null, label: "Eva laptop", status: "active",
      fingerprint: "aa", createdTs: 1, lastSeenTs: null },
    { keyId: "ck-2", kind: "browser", machineId: null, label: "old phone", status: "revoked",
      fingerprint: "bb", createdTs: 1, lastSeenTs: null },
  ],
  machines: { "m-joined": "joined", "m-new": "not_joined", "m-dup": "conflict" },
  legacyMemberIds: ["a-legacy"],
};

beforeEach(() => {
  resetChannelStatusForTest();
  vi.restoreAllMocks();
  vi.spyOn(api, "getChannelStatus").mockResolvedValue(structuredClone(STATUS));
});

describe("ChannelPanel", () => {
  it("lists live devices, puts re-wake above the switch, and confirms with the yellow list", async () => {
    const enable = vi.spyOn(api, "enableChannelEnforce").mockResolvedValue();
    const utils = render(<I18nProvider><ChannelPanel /></I18nProvider>);
    await waitFor(() => utils.getByTestId("channel-state"));
    expect(utils.getByTestId("channel-state").textContent).toContain("已加入加密通道：1 個瀏覽器");
    expect(utils.getByTestId("channel-state").textContent).toContain("舊的直接連線仍可使用");
    expect(utils.queryByTestId("channel-key-ck-1")).not.toBeNull();
    expect(utils.queryByTestId("channel-key-ck-2")).toBeNull();
    const rewake = utils.getByTestId("channel-rewake-all");
    const on = utils.getByTestId("channel-enforce-on");
    expect(rewake.compareDocumentPosition(on) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(on.className).toContain("profile-dd__submit--danger");
    expect(rewake.className).not.toContain("profile-dd__submit--danger");
    expect(utils.queryByText("關閉強制模式")).toBeNull();

    fireEvent.click(on);
    const dialog = utils.getByTestId("channel-enforce-confirm");
    const yellow = within(dialog).getByTestId("channel-enforce-confirm-yellow");
    expect(Array.from(yellow.querySelectorAll("li")).map((li) => li.textContent)).toEqual([
      "機器 · m-new", "機器 · m-dup", "a-legacy",
    ]);
    expect(dialog.textContent).toContain("分享連結不受影響，繼續可用。");
    expect(dialog.textContent).toContain("其他已加入的瀏覽器仍在加密通道內，但要重新登入；這個瀏覽器會保持登入。");
    fireEvent.click(within(dialog).getByRole("button", { name: "開啟" }));
    await waitFor(() => expect(enable).toHaveBeenCalledTimes(1));
  });
});

describe("ChannelPanel re-wake", () => {
  it("says how many were asked to restart and keeps a neutral mark until they are back online", async () => {
    vi.spyOn(api, "rewakeLegacyMembers").mockResolvedValue([{ memberId: "a-legacy", ok: true, message: null }]);
    const stopped = { id: "a-legacy", machine: "m-joined", desiredMachineId: "m-joined", lifecycle: "stopped" } as Member;
    const utils = render(
      <I18nProvider>
        <ChannelStatusProvider>
          <ChannelPanel />
          <ChannelLegacyMemberMark member={stopped} />
        </ChannelStatusProvider>
      </I18nProvider>,
    );
    await waitFor(() => utils.getByTestId("channel-legacy-member"));
    // After the re-wake the server no longer lists the stopped member as legacy.
    vi.mocked(api.getChannelStatus).mockResolvedValue({ ...structuredClone(STATUS), legacyMemberIds: [] });
    fireEvent.click(utils.getByTestId("channel-rewake-all"));
    await waitFor(() => utils.getByText(/已請 1 位成員重新啟動。/));
    await waitFor(() => expect(utils.queryByTestId("channel-legacy-member")).toBeNull());
    expect(utils.getByTestId("channel-rewaking-member").className).toContain("runtime-login-warning--neutral");

    utils.rerender(
      <I18nProvider>
        <ChannelStatusProvider>
          <ChannelPanel />
          <ChannelLegacyMemberMark member={{ ...stopped, lifecycle: "online" }} />
        </ChannelStatusProvider>
      </I18nProvider>,
    );
    await waitFor(() => expect(utils.queryByTestId("channel-rewaking-member")).toBeNull());
  });
});

describe("channel marks", () => {
  const member = { id: "a-legacy", machine: "m-joined", desiredMachineId: "m-joined" } as Member;
  it("yellow on a legacy member, yellow/red on machines, a neutral mark on a joined machine", async () => {
    const utils = render(
      <I18nProvider>
        <ChannelStatusProvider>
          <ChannelLegacyMemberMark member={member} />
          <ChannelMachineMark machineId="m-new" online />
          <ChannelMachineMark machineId="m-dup" online />
          <ChannelMachineMark machineId="m-joined" online />
        </ChannelStatusProvider>
      </I18nProvider>,
    );
    await waitFor(() => utils.getByTestId("channel-legacy-member"));
    expect(utils.getByTestId("channel-legacy-member").getAttribute("aria-label")).toBe("重新喚醒這個成員就會改走加密通道");
    expect(utils.getByTestId("channel-legacy-member").className).toContain("runtime-login-warning--caution");
    expect(utils.getByTestId("channel-machine-not-joined").className).toContain("runtime-login-warning--caution");
    expect(utils.getByTestId("channel-machine-conflict").className).toContain("runtime-login-warning--danger");
    expect(utils.getByTestId("channel-machine-joined").className).toContain("runtime-login-warning--neutral");
    expect(utils.getAllByRole("img")).toHaveLength(4);
  });

  it("shows nothing without a provider", () => {
    const utils = render(<I18nProvider><ChannelLegacyMemberMark member={member} /></I18nProvider>);
    expect(utils.queryByTestId("channel-legacy-member")).toBeNull();
    expect(api.getChannelStatus).not.toHaveBeenCalled();
  });
});

describe("ChannelPanel machine removal", () => {
  it("explains what removing a machine means and keeps the removed machine on the page", async () => {
    const withMachine: ChannelStatusView = {
      ...structuredClone(STATUS),
      keys: [
        ...structuredClone(STATUS.keys),
        { keyId: "ck-m", kind: "machine", machineId: "m-joined", label: "box", status: "active",
          fingerprint: "cc", createdTs: 1, lastSeenTs: 5 },
      ],
    };
    vi.mocked(api.getChannelStatus).mockResolvedValue(withMachine);
    const removed: ChannelStatusView = {
      ...structuredClone(withMachine),
      keys: withMachine.keys.map((k) => (k.keyId === "ck-m" ? { ...k, status: "revoked" as const } : k)),
      machines: { ...withMachine.machines, "m-joined": "not_joined" },
    };
    const remove = vi.spyOn(api, "removeChannelKey").mockResolvedValue(removed);
    const utils = render(<I18nProvider><ChannelPanel /></I18nProvider>);
    const row = await utils.findByTestId("channel-key-ck-m");
    fireEvent.click(within(row).getByRole("button", { name: "移除" }));
    const dialog = utils.getByTestId("channel-key-remove-confirm");
    expect(dialog.textContent).toContain("warden 和在上面執行的成員都會斷線");
    expect(dialog.textContent).not.toContain("瀏覽器");
    vi.mocked(api.getChannelStatus).mockResolvedValue(removed);
    fireEvent.click(within(dialog).getByRole("button", { name: "移除" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("ck-m"));
    const kept = await utils.findByTestId("channel-removed-machine-m-joined");
    expect(kept.textContent).toContain("已移除，重新安裝後才會再加入");
    expect(utils.queryByTestId("channel-key-ck-m")).toBeNull();
  });
});

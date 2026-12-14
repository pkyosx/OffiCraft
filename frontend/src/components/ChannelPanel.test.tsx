// 帳號安全 › 加密通道 and the yellow/red marks, against a stubbed adapter.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, fireEvent, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { api } from "../api";
import type { ChannelStatusView, Member } from "../types";
import { ChannelPanel } from "./ChannelPanel";
import { ChannelMachineMark } from "./ChannelMarks";
import { PresenceBadge } from "./PresenceBadge";
import { OutsourceTaskLine } from "./OutsourcePanel";
import { OutsourceSessionRow } from "./MonitorPage";
import type { OutsourceWorkerView } from "../api/adapter";
import { ChannelStatusProvider, resetChannelStatusForTest } from "../hooks/useChannelStatus";

const STATUS: ChannelStatusView = {
  enforce: false,
  channelAvailable: true,
  migrationComplete: false,
  unmigratedMachines: [
    { machineId: "m-new", name: "m-new", reason: "not_joined" },
    { machineId: "m-dup", name: "m-dup", reason: "conflict" },
  ],
  unmigratedMembers: [{ memberId: "a-legacy", name: "a-legacy" }],
  machines: { "m-joined": "joined", "m-new": "not_joined", "m-dup": "conflict" },
  legacyMemberIds: ["a-legacy"],
  pendingBrowsers: [],
};

beforeEach(() => {
  resetChannelStatusForTest();
  vi.restoreAllMocks();
  vi.spyOn(api, "getChannelStatus").mockResolvedValue(structuredClone(STATUS));
});

describe("ChannelPanel", () => {
  it("confirms with the yellow list", async () => {
    const enable = vi.spyOn(api, "enableChannelEnforce").mockResolvedValue();
    const utils = render(<I18nProvider><ChannelPanel /></I18nProvider>);
    await waitFor(() => utils.getByTestId("channel-state"));
    expect(utils.getByTestId("channel-state").textContent).toContain("舊的直接連線仍可使用");
    const on = utils.getByTestId("channel-enforce-on");
    expect(on.className).toContain("profile-dd__submit--danger");
    expect(utils.queryByText("關閉強制模式")).toBeNull();

    fireEvent.click(on);
    const dialog = utils.getByTestId("channel-enforce-confirm");
    const yellow = within(dialog).getByTestId("channel-enforce-confirm-yellow");
    expect(Array.from(yellow.querySelectorAll("li")).map((li) => li.textContent)).toEqual([
      "機器 · m-new", "機器 · m-dup", "a-legacy",
    ]);
    expect(Array.from(within(dialog).getByTestId("channel-enforce-confirm-consequences").querySelectorAll("li")).map((li) => li.textContent)).toEqual([
      "所有舊的登入憑證立刻失效，包括外洩過的。已加入機器上的成員會經加密通道重新取得，期間短暫重新連線。",
      "其他已加入的瀏覽器仍在加密通道內，但要重新登入；這個瀏覽器會保持登入。",
      "分享連結不受影響，繼續可用。",
      "舊的安裝指令停用。新機器要用新的安裝指令。",
      "還沒加入的機器（例如關機中的）開機後會連不上，要用安裝指令重新安裝。",
      "還在走舊連線的成員會被切斷，server 會發訊息請特助把他們重新啟動。",
      "建議：開啟後在這個瀏覽器重設密碼與兩步驟驗證。",
      "建議：清除推播訂閱，再重新開啟。",
    ]);
    fireEvent.click(within(dialog).getByRole("button", { name: "開啟" }));
    await waitFor(() => expect(enable).toHaveBeenCalledTimes(1));
  });

  it("under English, the confirmation names who will be cut off", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      const utils = render(<I18nProvider><ChannelPanel /></I18nProvider>);
      fireEvent.click(await utils.findByTestId("channel-enforce-on"));
      const list = within(utils.getByTestId("channel-enforce-confirm")).getByTestId("channel-enforce-confirm-yellow");
      expect(list.previousElementSibling?.textContent).toBe(
        "Machines that have not joined and members still on the old connection (they will be cut off):",
      );
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });

  it("under English, the confirmation says what happens in English", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      const utils = render(<I18nProvider><ChannelPanel /></I18nProvider>);
      fireEvent.click(await utils.findByTestId("channel-enforce-on"));
      const dialog = utils.getByTestId("channel-enforce-confirm");
      expect(Array.from(within(dialog).getByTestId("channel-enforce-confirm-consequences").querySelectorAll("li")).map((li) => li.textContent)).toEqual([
        "Every old sign-in credential stops working at once, including leaked ones. Members on joined machines get new ones through the channel and reconnect briefly.",
        "Other browsers that already joined stay joined but will have to sign in again; this browser stays signed in.",
        "Share links keep working.",
        "The old install command stops working. New machines use the new install command.",
        "A machine that has not joined (for example one that is switched off) cannot connect afterwards; reinstall it with the install command.",
        "Members still on the old connection are cut off, and the server sends the assistant a message asking it to start them again.",
        "Recommended: afterwards, reset your password and two-step verification from this browser.",
        "Recommended: clear push subscriptions and turn them on again.",
      ]);
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });
});

describe("channel marks", () => {
  const member = { id: "a-legacy", machine: "m-joined", desiredMachineId: "m-joined", role: "dev", roleName: "Dev" } as Member;
  const worker = { id: "ow-legacy", codename: "O-7", model: "", effort: "", taskId: "t-1", desiredMachineId: "m-new" } as OutsourceWorkerView;
  const statusWithWorker: ChannelStatusView = {
    ...structuredClone(STATUS),
    legacyMemberIds: ["a-legacy", "ow-legacy"],
  };

  function marks(utils: ReturnType<typeof render>) {
    return utils
      .getAllByRole("img")
      .filter((el) => el.getAttribute("data-testid")?.startsWith("channel-"))
      .map((el) => [el.getAttribute("data-testid"), el.getAttribute("aria-label")]);
  }

  it("yellow on a staff member and an outsource worker (outsource panel and monitor row) still on the old connection, yellow/red/neutral on machines", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(statusWithWorker);
    const cells = { member: "O-7", machine: "", account: "", model: "", context: null, estCost: null };
    const utils = render(
      <I18nProvider>
        <ChannelStatusProvider>
          <PresenceBadge member={member} dot={false} />
          <OutsourceTaskLine worker={worker} mark idPrefix="outsource" onOpenTask={() => undefined} />
          <table>
            <tbody>
              <OutsourceSessionRow worker={worker} cells={cells} dash="—" onOpen={() => undefined} />
            </tbody>
          </table>
          <ChannelMachineMark machineId="m-new" online />
          <ChannelMachineMark machineId="m-new" online={false} />
          <ChannelMachineMark machineId="m-dup" online />
          <ChannelMachineMark machineId="m-joined" online />
        </ChannelStatusProvider>
      </I18nProvider>,
    );
    await waitFor(() => utils.getAllByTestId("channel-legacy-member"));
    expect(marks(utils)).toEqual([
      ["channel-legacy-member", "重新聚焦這個成員就會改走加密通道"],
      ["channel-legacy-member", "等機器加入加密通道"],
      ["channel-legacy-member", "等機器加入加密通道"],
      ["channel-machine-not-joined", "等這台機器的 warden 自動升級並加入加密通道"],
      ["channel-machine-not-joined", "開機後會自動加入加密通道"],
      ["channel-machine-conflict", "用安裝指令重新安裝這台機器"],
      ["channel-machine-joined", "這台機器已加入加密通道"],
    ]);
    expect(utils.getAllByTestId("channel-legacy-member").map((el) => el.className)).toEqual([
      "runtime-login-warning runtime-login-warning--caution",
      "runtime-login-warning runtime-login-warning--caution",
      "runtime-login-warning runtime-login-warning--caution",
    ]);
    expect(utils.getAllByTestId(/^channel-machine-/).map((el) => el.className)).toEqual([
      "runtime-login-warning runtime-login-warning--caution",
      "runtime-login-warning runtime-login-warning--caution",
      "runtime-login-warning runtime-login-warning--danger",
      "runtime-login-warning runtime-login-warning--neutral",
    ]);
  });

  it("a worker with no pinned machine reads as on a joined machine once every machine has joined", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue({ ...statusWithWorker, machines: { "m-joined": "joined" } });
    const utils = render(
      <I18nProvider>
        <ChannelStatusProvider>
          <OutsourceTaskLine worker={{ ...worker, desiredMachineId: "" }} mark idPrefix="outsource" onOpenTask={() => undefined} />
        </ChannelStatusProvider>
      </I18nProvider>,
    );
    await waitFor(() => utils.getByTestId("channel-legacy-member"));
    expect(marks(utils)).toEqual([["channel-legacy-member", "重新聚焦這個成員就會改走加密通道"]]);
  });

  it("under English, the member hint names the Refocus action", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      vi.mocked(api.getChannelStatus).mockResolvedValue(statusWithWorker);
      const utils = render(
        <I18nProvider>
          <ChannelStatusProvider>
            <PresenceBadge member={member} dot={false} />
          </ChannelStatusProvider>
        </I18nProvider>,
      );
      await waitFor(() => utils.getAllByTestId("channel-legacy-member"));
      expect(marks(utils)).toEqual([
        ["channel-legacy-member", "Refocus this member to move it to the encrypted channel"],
      ]);
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });

  it("shows no channel mark without a provider", () => {
    const utils = render(<I18nProvider><PresenceBadge member={member} dot={false} /></I18nProvider>);
    expect(utils.container.textContent).toBe("Dev");
  });
});

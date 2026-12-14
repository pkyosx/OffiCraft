// 帳號安全 › 加密通道 and the yellow/red marks, against a stubbed adapter.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, fireEvent, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { api } from "../api";
import { ApiError } from "../api/errors";
import type { ChannelStatusView, Member } from "../types";
import { ChannelPanel } from "./ChannelPanel";
import { ChannelMachineMark } from "./ChannelMarks";
import { PresenceBadge } from "./PresenceBadge";
import { OutsourceTaskLine } from "./OutsourcePanel";
import { OutsourceSessionRow } from "./MonitorPage";
import type { OutsourceWorkerView } from "../api/adapter";
import { ChannelStatusProvider, refreshChannelStatus, resetChannelStatusForTest } from "../hooks/useChannelStatus";

const { browserChannelState } = vi.hoisted(() => ({ browserChannelState: vi.fn() }));
vi.mock("../channel/browserChannel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../channel/browserChannel")>()),
  browserChannelState,
}));

const STATUS: ChannelStatusView = {
  enforce: false,
  channelAvailable: true,
  migrationComplete: false,
  unmigratedMachines: [
    { machineId: "m-new", name: "Studio Mac", reason: "not_joined" },
    { machineId: "m-dup", name: "Old Box", reason: "conflict" },
    { machineId: "m-gone", name: "Spare Mac", reason: "revoked" },
  ],
  unmigratedMembers: [{ memberId: "a-legacy", name: "Ada" }],
  machines: { "m-joined": "joined", "m-new": "not_joined", "m-dup": "conflict", "m-gone": "revoked" },
  legacyMemberIds: ["a-legacy"],
  autoEnforcePending: false,
};

beforeEach(() => {
  resetChannelStatusForTest();
  vi.restoreAllMocks();
  vi.spyOn(api, "getChannelStatus").mockResolvedValue(structuredClone(STATUS));
  vi.spyOn(api, "listMembers").mockResolvedValue([{ id: "mira", name: "Iris", kind: "staff", role: "assistant" } as Member]);
  browserChannelState.mockReset().mockResolvedValue({ state: "active", fingerprint: "", viaChannel: 3, lastError: null });
});

const COMPLETE: ChannelStatusView = { ...STATUS, migrationComplete: true, unmigratedMachines: [], unmigratedMembers: [], legacyMemberIds: [] };

function panel() {
  return render(<I18nProvider><ChannelPanel /></I18nProvider>);
}

function buttons(utils: ReturnType<typeof panel>) {
  return utils.queryAllByRole("button").map((b) => b.textContent);
}

describe("ChannelPanel", () => {
  it("not moved yet: the status line, what is left, and one button that asks the assistant by its roster name", async () => {
    const ask = vi.spyOn(api, "askChannelMigrationAssistant").mockResolvedValue("sent");
    const enable = vi.spyOn(api, "enableChannelEnforce");
    const utils = panel();
    await waitFor(() => utils.getByTestId("channel-state-browser"));
    expect(utils.getByTestId("channel-state").textContent).toBe("這個瀏覽器：經加密通道 · 強制模式：關閉");
    expect(Array.from(utils.getByTestId("channel-unmigrated-list").querySelectorAll("li")).map((li) => li.textContent)).toEqual([
      "機器 · Studio Mac（尚未加入）", "機器 · Old Box（金鑰衝突）", "機器 · Spare Mac（金鑰已撤銷，要用新的安裝指令重新安裝）", "成員 · Ada（還在用舊連線）",
    ]);
    await waitFor(() => expect(buttons(utils)).toEqual(["請 Iris 協助遷移"]));
    fireEvent.click(utils.getByRole("button", { name: "請 Iris 協助遷移" }));
    await waitFor(() => expect(utils.getByTestId("channel-ask-result").textContent).toBe("已傳訊息請 Iris 協助；改好後 Iris 會在聊天室告訴你。"));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(enable).not.toHaveBeenCalled();
  });

  it.each([
    ["already_sent", "已經請 Iris 協助過了，名單沒有變。"],
    ["not_needed", "全部都已改用加密通道，不需要協助。"],
  ] as const)("asking again: %s", async (outcome, shown) => {
    vi.spyOn(api, "askChannelMigrationAssistant").mockResolvedValue(outcome);
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["請 Iris 協助遷移"]));
    fireEvent.click(utils.getByRole("button", { name: "請 Iris 協助遷移" }));
    await waitFor(() => expect(utils.getByTestId("channel-ask-result").textContent).toBe(shown));
  });

  it("not_needed reads the status again, so the button becomes Turn on", async () => {
    vi.spyOn(api, "askChannelMigrationAssistant").mockResolvedValue("not_needed");
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["請 Iris 協助遷移"]));
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    fireEvent.click(utils.getByRole("button", { name: "請 Iris 協助遷移" }));
    await waitFor(() => expect(buttons(utils)).toEqual(["開啟"]));
  });

  it("no assistant on the roster (409): says so", async () => {
    vi.spyOn(api, "askChannelMigrationAssistant").mockRejectedValue(new ApiError("http 409", 409, "conflict", "there is no assistant (mira) on the roster to ask"));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["請 Iris 協助遷移"]));
    fireEvent.click(utils.getByRole("button", { name: "請 Iris 協助遷移" }));
    await waitFor(() => expect(utils.getByTestId("channel-ask-result").textContent).toBe("名冊上沒有特助，訊息沒有送出。"));
  });

  it("another failure on ask says it was not sent, with the server's reason", async () => {
    vi.spyOn(api, "askChannelMigrationAssistant").mockRejectedValue(new ApiError("http 500", 500, "internal_error", "disk full"));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["請 Iris 協助遷移"]));
    fireEvent.click(utils.getByRole("button", { name: "請 Iris 協助遷移" }));
    await waitFor(() => expect(utils.getByTestId("channel-ask-result").textContent).toBe("沒有送出：disk full"));
  });

  it("an outcome this console does not know is not shown as sent", async () => {
    vi.spyOn(api, "askChannelMigrationAssistant").mockResolvedValue("queued_somewhere");
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["請 Iris 協助遷移"]));
    fireEvent.click(utils.getByRole("button", { name: "請 Iris 協助遷移" }));
    await waitFor(() => expect(utils.getByTestId("channel-ask-result").textContent).toBe("沒有送出：queued_somewhere"));
  });

  it("the ask button is disabled while the ask is in flight", async () => {
    let answer: (o: string) => void = () => undefined;
    vi.spyOn(api, "askChannelMigrationAssistant").mockImplementation(() => new Promise((r) => (answer = r)));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["請 Iris 協助遷移"]));
    fireEvent.click(utils.getByRole("button", { name: "請 Iris 協助遷移" }));
    await waitFor(() => expect(utils.getByRole("button", { name: "請 Iris 協助遷移" })).toHaveProperty("disabled", true));
    answer("sent");
    await waitFor(() => expect(utils.getByRole("button", { name: "請 Iris 協助遷移" })).toHaveProperty("disabled", false));
  });

  it("no assistant on the roster: says so, and there is no button to press", async () => {
    vi.mocked(api.listMembers).mockResolvedValue([{ id: "a-legacy", name: "Ada", kind: "staff", role: "dev" } as Member]);
    const ask = vi.spyOn(api, "askChannelMigrationAssistant");
    const utils = panel();
    await waitFor(() => expect(utils.getByTestId("channel-no-assistant").textContent).toBe("名冊上沒有特助。"));
    expect(buttons(utils)).toEqual([]);
    expect(ask).not.toHaveBeenCalled();
  });

  it("while the roster loads, or when it failed to load: no button named by an id, and no claim that there is no assistant", async () => {
    vi.mocked(api.listMembers).mockImplementation(() => new Promise(() => undefined));
    const loading = panel();
    await waitFor(() => loading.getByTestId("channel-unmigrated-list"));
    expect(buttons(loading)).toEqual([]);
    expect(loading.queryByTestId("channel-no-assistant")).toBeNull();
    loading.unmount();

    vi.mocked(api.listMembers).mockRejectedValue(new Error("roster down"));
    const failed = panel();
    await waitFor(() => failed.getByTestId("channel-unmigrated-list"));
    await new Promise((r) => setTimeout(r, 20));
    expect(buttons(failed)).toEqual([]);
    expect(failed.queryByTestId("channel-no-assistant")).toBeNull();
  });

  it("everything moved, from a browser through the channel: one button, Turn on, which asks first and then turns enforce mode on", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    const enable = vi.spyOn(api, "enableChannelEnforce").mockImplementation(async () => {
      vi.mocked(api.getChannelStatus).mockResolvedValue({ ...structuredClone(COMPLETE), enforce: true });
    });
    const utils = panel();
    await waitFor(() => utils.getByTestId("channel-state-browser"));
    expect(utils.getByTestId("channel-state").textContent).toBe("這個瀏覽器：經加密通道 · 強制模式：關閉");
    expect(utils.queryByTestId("channel-unmigrated")).toBeNull();
    await waitFor(() => expect(buttons(utils)).toEqual(["開啟"]));
    fireEvent.click(utils.getByRole("button", { name: "開啟" }));
    const dialog = utils.getByTestId("channel-enforce-confirm");
    expect(within(dialog).getByText("開啟強制模式？")).not.toBeNull();
    expect(Array.from(within(dialog).getByTestId("channel-enforce-confirm-body").querySelectorAll("li")).map((li) => li.textContent)).toEqual([
      "開啟後只接受加密通道，舊的直接連線都會被拒絕。",
      "其他瀏覽器都要重新登入；這個瀏覽器會保持登入。",
      "開啟後無法在主控台關閉，只能在 server 主機上執行 ocserverd channel-enforce off。",
    ]);
    expect(enable).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "開啟" }));
    await waitFor(() => expect(enable).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(utils.getByTestId("channel-state-enforce").textContent).toBe("強制模式：開啟"));
    // On: the status only, and no way to turn it off.
    expect(buttons(utils)).toEqual([]);
    expect(utils.queryByTestId("channel-enforce-confirm")).toBeNull();
  });

  it.each([
    ["not joined", { state: "not-joined", reason: "waiting", detail: "" }],
    ["no worker", { state: "not-joined", reason: "no-worker", detail: "" }],
    ["channel failed", { state: "failed", fingerprint: "", detail: "x" }],
  ])("everything moved, from a browser not through the channel (%s): a hint instead of Turn on", async (_what, st) => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    browserChannelState.mockResolvedValue(st);
    const utils = panel();
    await waitFor(() => utils.getByTestId("channel-enforce-not-via"));
    expect(utils.getByTestId("channel-state").textContent).toBe("這個瀏覽器：沒有經加密通道 · 強制模式：關閉");
    expect(utils.getByTestId("channel-enforce-not-via").textContent).toBe(
      "這個瀏覽器沒有經加密通道，所以不能從這裡開啟。請重新整理，或改用已加入的瀏覽器。",
    );
    expect(buttons(utils)).toEqual([]);
  });

  it("everything moved, before the worker has said whether this browser goes through the channel: neither Turn on nor the hint", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    let answer!: (st: Awaited<ReturnType<typeof browserChannelState>>) => void;
    browserChannelState.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const utils = panel();
    await waitFor(() => expect(utils.getByTestId("channel-state").textContent).toBe("強制模式：關閉"));
    expect(buttons(utils)).toEqual([]);
    expect(utils.queryByTestId("channel-enforce-not-via")).toBeNull();
    answer({ state: "active", fingerprint: "", viaChannel: 1, lastError: null });
    await waitFor(() => expect(buttons(utils)).toEqual(["開啟"]));
  });

  it.each([
    ["not through the channel", "turn enforce mode on from a browser that has joined the encrypted channel"],
    [
      "the server has just started",
      "the server has just started and has not seen these members reconnect yet, so it cannot tell whether they have moved to the encrypted channel: Ada (a-ada); try again once they are online, or in 1m30s",
    ],
  ])("a 409 on Turn on that the status does not explain (still everything moved: %s) keeps the dialog with the server's reason", async (_why, reason) => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    vi.spyOn(api, "enableChannelEnforce").mockRejectedValue(new ApiError("http 409", 409, "conflict", reason));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["開啟"]));
    fireEvent.click(utils.getByRole("button", { name: "開啟" }));
    fireEvent.click(within(utils.getByTestId("channel-enforce-confirm")).getByRole("button", { name: "開啟" }));
    await waitFor(() => expect(utils.getByTestId("channel-enforce-confirm").textContent).toContain(reason));
    expect(vi.mocked(api.getChannelStatus).mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("Turn on while a poll is in flight: the status read after it is a fresh one, so it says on at once", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["開啟"]));
    // A poll sent before the POST: it answers with the old state after the POST.
    let answerPoll: (v: ChannelStatusView) => void = () => undefined;
    vi.mocked(api.getChannelStatus).mockImplementationOnce(() => new Promise((r) => (answerPoll = r)));
    void refreshChannelStatus();
    vi.spyOn(api, "enableChannelEnforce").mockImplementation(async () => {
      vi.mocked(api.getChannelStatus).mockResolvedValue({ ...structuredClone(COMPLETE), enforce: true });
      setTimeout(() => answerPoll(structuredClone(COMPLETE)), 0);
    });
    fireEvent.click(utils.getByRole("button", { name: "開啟" }));
    fireEvent.click(within(utils.getByTestId("channel-enforce-confirm")).getByRole("button", { name: "開啟" }));
    await waitFor(() => expect(utils.queryByTestId("channel-enforce-confirm")).toBeNull());
    expect(utils.getByTestId("channel-state-enforce").textContent).toBe("強制模式：開啟");
  });

  it("a 409 on Turn on (something left the channel meanwhile) closes the dialog and shows what is left", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    vi.spyOn(api, "enableChannelEnforce").mockImplementation(async () => {
      vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(STATUS));
      throw new ApiError("http 409", 409, "conflict", "enforce mode can be turned on once everything has moved");
    });
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["開啟"]));
    fireEvent.click(utils.getByRole("button", { name: "開啟" }));
    fireEvent.click(within(utils.getByTestId("channel-enforce-confirm")).getByRole("button", { name: "開啟" }));
    await waitFor(() => utils.getByTestId("channel-unmigrated-list"));
    expect(utils.queryByTestId("channel-enforce-confirm")).toBeNull();
    await waitFor(() => expect(buttons(utils)).toEqual(["請 Iris 協助遷移"]));
  });

  it("another failure on Turn on stays in the dialog with the reason", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    vi.spyOn(api, "enableChannelEnforce").mockRejectedValue(new ApiError("http 500", 500, "internal_error", "disk full"));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["開啟"]));
    fireEvent.click(utils.getByRole("button", { name: "開啟" }));
    fireEvent.click(within(utils.getByTestId("channel-enforce-confirm")).getByRole("button", { name: "開啟" }));
    await waitFor(() => expect(utils.getByTestId("channel-enforce-confirm").textContent).toContain("disk full"));
  });

  it("the status cannot be read: says so, with a retry that reads it again", async () => {
    vi.mocked(api.getChannelStatus).mockRejectedValue(new Error("down"));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["重試"]));
    expect(utils.container.textContent).toBe("讀取失敗重試");
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(STATUS));
    fireEvent.click(utils.getByRole("button", { name: "重試" }));
    await waitFor(() => utils.getByTestId("channel-unmigrated-list"));
  });

  it.each([
    ["something not moved", STATUS],
    ["everything moved", COMPLETE],
  ])("the channel is disabled on this server (%s): says so, with no list and no button", async (_what, base) => {
    vi.mocked(api.getChannelStatus).mockResolvedValue({ ...structuredClone(base), channelAvailable: false });
    const utils = panel();
    await waitFor(() => utils.getByText("這台 server 的加密通道沒有啟用（找不到身分金鑰）。"));
    await new Promise((r) => setTimeout(r, 20));
    expect(utils.queryByTestId("channel-unmigrated")).toBeNull();
    expect(buttons(utils)).toEqual([]);
  });

  it("enforce mode on: the status line only", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue({ ...structuredClone(COMPLETE), enforce: true });
    const utils = panel();
    await waitFor(() => utils.getByTestId("channel-state-browser"));
    expect(utils.getByTestId("channel-state").textContent).toBe("這個瀏覽器：經加密通道 · 強制模式：開啟");
    expect(buttons(utils)).toEqual([]);
  });

  it("enforce mode on with something still on the old connection: still no button and no list", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue({ ...structuredClone(STATUS), enforce: true });
    const utils = panel();
    await waitFor(() => utils.getByTestId("channel-state-browser"));
    expect(buttons(utils)).toEqual([]);
    expect(utils.queryByTestId("channel-unmigrated")).toBeNull();
  });

  it("under English, the same elements in English", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      vi.spyOn(api, "askChannelMigrationAssistant").mockResolvedValue("already_sent");
      const utils = panel();
      await waitFor(() => utils.getByTestId("channel-state-browser"));
      expect(utils.getByTestId("channel-state").textContent).toBe("This browser: through the encrypted channel · Enforce mode: off");
      expect(utils.getByTestId("channel-unmigrated").firstElementChild?.textContent).toBe("Not on the encrypted channel yet:");
      expect(Array.from(utils.getByTestId("channel-unmigrated-list").querySelectorAll("li")).map((li) => li.textContent)).toEqual([
        "Machine · Studio Mac (not joined)",
        "Machine · Old Box (key conflict)",
        "Machine · Spare Mac (keys revoked; reinstall with a new install command)",
        "Member · Ada (still on the old connection)",
      ]);
      await waitFor(() => expect(buttons(utils)).toEqual(["Ask Iris to help move them"]));
      fireEvent.click(utils.getByRole("button", { name: "Ask Iris to help move them" }));
      await waitFor(() => expect(utils.getByTestId("channel-ask-result").textContent).toBe("Already asked Iris about this same list."));
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });

  it("under English, the hints for a browser not through the channel and for a roster without an assistant", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
      browserChannelState.mockResolvedValue({ state: "not-joined", reason: "waiting", detail: "" });
      const notVia = panel();
      await waitFor(() =>
        expect(notVia.getByTestId("channel-enforce-not-via").textContent).toBe(
          "This browser is not using the encrypted channel, so it cannot turn this on. Reload, or use a browser that has joined.",
        ),
      );
      notVia.unmount();
      resetChannelStatusForTest();
      vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(STATUS));
      vi.mocked(api.listMembers).mockResolvedValue([]);
      vi.spyOn(api, "askChannelMigrationAssistant");
      const noAssistant = panel();
      await waitFor(() => expect(noAssistant.getByTestId("channel-no-assistant").textContent).toBe("There is no assistant on the roster."));
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });

  it("under English, sent and no assistant say who and where", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      const ask = vi.spyOn(api, "askChannelMigrationAssistant").mockResolvedValue("sent");
      const utils = panel();
      await waitFor(() => expect(buttons(utils)).toEqual(["Ask Iris to help move them"]));
      fireEvent.click(utils.getByRole("button", { name: "Ask Iris to help move them" }));
      await waitFor(() =>
        expect(utils.getByTestId("channel-ask-result").textContent).toBe(
          "Sent Iris a message asking for help; Iris will tell you in chat when everything has moved.",
        ),
      );
      ask.mockRejectedValue(new ApiError("http 409", 409, "conflict", "there is no assistant (mira) on the roster to ask"));
      fireEvent.click(utils.getByRole("button", { name: "Ask Iris to help move them" }));
      await waitFor(() =>
        expect(utils.getByTestId("channel-ask-result").textContent).toBe("There is no assistant on the roster, so nothing was sent."),
      );
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });

  it("under English, the confirmation says what happens", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
      const utils = panel();
      await waitFor(() => expect(buttons(utils)).toEqual(["Turn on"]));
      fireEvent.click(utils.getByRole("button", { name: "Turn on" }));
      const dialog = utils.getByTestId("channel-enforce-confirm");
      expect(within(dialog).getByText("Turn on enforce mode?")).not.toBeNull();
      expect(Array.from(within(dialog).getByTestId("channel-enforce-confirm-body").querySelectorAll("li")).map((li) => li.textContent)).toEqual([
        "Only the encrypted channel is accepted from then on; old direct connections are refused.",
        "Every other browser has to sign in again; this browser stays signed in.",
        "Once on, it cannot be turned off from the console, only by running ocserverd channel-enforce off on the server host.",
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
          <ChannelMachineMark machineId="m-gone" online={false} />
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
      ["channel-machine-revoked", "這台機器的金鑰已撤銷，要用新的安裝指令重新安裝"],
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
      "runtime-login-warning runtime-login-warning--danger",
      "runtime-login-warning runtime-login-warning--neutral",
    ]);
  });

  it("under enforce mode a machine that has not joined is told to install with a new install command, online or not", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue({ ...structuredClone(STATUS), enforce: true });
    const utils = render(
      <I18nProvider>
        <ChannelStatusProvider>
          <ChannelMachineMark machineId="m-new" online />
          <ChannelMachineMark machineId="m-new" online={false} />
          <ChannelMachineMark machineId="m-gone" online />
        </ChannelStatusProvider>
      </I18nProvider>,
    );
    await waitFor(() => utils.getAllByTestId("channel-machine-not-joined"));
    expect(marks(utils)).toEqual([
      ["channel-machine-not-joined", "強制模式已開啟，這台機器無法自己加入，要用新的安裝指令安裝（選單裡的「安裝」，在線時是「重新安裝」）"],
      ["channel-machine-not-joined", "強制模式已開啟，這台機器無法自己加入，要用新的安裝指令安裝（選單裡的「安裝」，在線時是「重新安裝」）"],
      ["channel-machine-revoked", "這台機器的金鑰已撤銷，要用新的安裝指令重新安裝"],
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

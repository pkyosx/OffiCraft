// 頭像選單 › 通道加密 and the yellow/red marks, against a stubbed adapter.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, fireEvent, waitFor, screen, act } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { resetAllSharedSnapshots } from "../lib/sharedSnapshot";
import { api } from "../api";
import { ApiError } from "../api/errors";
import type { AuthStatusView, ChannelStatusView, MachineView, Member } from "../types";
import { ChannelPanel } from "./ChannelPanel";
import { ChannelMachineMark } from "./ChannelMarks";
import { PresenceBadge } from "./PresenceBadge";
import { OutsourceTaskLine } from "./OutsourcePanel";
import { OutsourceSessionRow } from "./MonitorPage";
import type { OutsourceWorkerView } from "../api/adapter";
import { ChannelStatusProvider, refreshChannelStatus, resetChannelStatusForTest } from "../hooks/useChannelStatus";

const { browserChannelState, reloadReason } = vi.hoisted(() => ({
  browserChannelState: vi.fn(),
  reloadReason: { value: null as "not-carried" | null },
}));
vi.mock("../channel/browserChannel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../channel/browserChannel")>()),
  browserChannelState,
  channelReloadReason: () => reloadReason.value,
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

const AUTH: AuthStatusView = {
  passwordSet: true,
  mfaRequired: false,
  passkeyLoginAvailable: false,
  displayLanguage: "",
  passwordJoinDisabled: false,
};
const UNUSABLE_KEYS: AuthStatusView = { ...AUTH, passwordJoinDisabled: true };

beforeEach(() => {
  resetChannelStatusForTest();
  vi.restoreAllMocks();
  vi.spyOn(api, "getAuthStatus").mockResolvedValue(AUTH);
  vi.spyOn(api, "getChannelStatus").mockResolvedValue(structuredClone(STATUS));
  vi.spyOn(api, "listMembers").mockResolvedValue([{ id: "mira", name: "Iris", kind: "staff", role: "assistant" } as Member]);
  vi.spyOn(api, "listMachines").mockResolvedValue([]);
  browserChannelState.mockReset().mockResolvedValue({ state: "active", fingerprint: "", viaChannel: 3, lastError: null });
});

const COMPLETE: ChannelStatusView = { ...STATUS, migrationComplete: true, unmigratedMachines: [], unmigratedMembers: [], legacyMemberIds: [] };

const SUMMARY_ZH = "經加密通道傳送的資料，在你的裝置與 OffiCraft 站台之間全程加密，Cloudflare、Tailscale 等中繼服務無法讀取內容。";
const SUMMARY_EN = "Data sent through the encrypted channel is encrypted between your devices and the OffiCraft server. Relay services such as Cloudflare and Tailscale can't read it.";
const PROMPT_ZH = "要再次輸入密碼，才能啟動強制加密。";
const UNUSABLE_KEYS_ZH = "新的瀏覽器現在無法用密碼加入，所以還不能強制加密。要在 server 主機上修復，原因寫在 server 的啟動紀錄。";
const OWNER_PASSWORD = " owner password ";

function panel() {
  return render(<I18nProvider><ChannelPanel onBack={() => undefined} /></I18nProvider>);
}

function passwordField(utils: ReturnType<typeof panel>) {
  return utils.getByLabelText("目前密碼") as HTMLInputElement;
}

function enforceWith(utils: ReturnType<typeof panel>, password = OWNER_PASSWORD) {
  fireEvent.change(passwordField(utils), { target: { value: password } });
  fireEvent.click(utils.getByRole("button", { name: "強制加密" }));
}

/** What is drawn: the back button's description is in a `hidden` element. */
function drawnText(el: HTMLElement): string {
  const copy = el.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("[hidden]").forEach((h) => h.remove());
  return copy.textContent ?? "";
}

function buttons(utils: ReturnType<typeof panel>) {
  return utils.queryAllByRole("button").map((b) => drawnText(b));
}

function shield(utils: ReturnType<typeof panel>) {
  return utils.queryByTestId("channel-browser-protected")?.getAttribute("aria-label") ?? null;
}

function hintOf(el: HTMLElement): string {
  fireEvent.mouseEnter(el);
  const text = screen.getByRole("tooltip").textContent ?? "";
  fireEvent.mouseLeave(el);
  return text;
}

async function inEnglish(run: () => Promise<void>) {
  window.localStorage.setItem("oc.language", "en");
  try {
    await run();
  } finally {
    window.localStorage.removeItem("oc.language");
  }
}

describe("ChannelPanel", () => {
  it("everything moved, from a browser through the channel: a green shield by the title, the summary, and Enforce encryption behind an empty password field", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));
    expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}${PROMPT_ZH}強制加密`);
    expect(shield(utils)).toBe("這個瀏覽器走加密通道");
    const field = passwordField(utils);
    expect([field.type, field.placeholder, field.value]).toEqual(["password", "目前密碼", ""]);
  });

  it("Enforce encryption cannot be pressed or submitted while the password is empty", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    const enable = vi.spyOn(api, "enableChannelEnforce").mockResolvedValue(undefined);
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));
    const button = utils.getByRole("button", { name: "強制加密" });
    expect(button).toHaveProperty("disabled", true);
    fireEvent.submit(utils.getByTestId("channel-enforce-form"));
    expect(enable).not.toHaveBeenCalled();
    fireEvent.change(passwordField(utils), { target: { value: "x" } });
    expect(button).toHaveProperty("disabled", false);
    fireEvent.change(passwordField(utils), { target: { value: "" } });
    expect(button).toHaveProperty("disabled", true);
  });

  it("a wrong password says so and turns nothing on; typing again clears the message, and the right password turns it on", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    const enable = vi
      .spyOn(api, "enableChannelEnforce")
      .mockRejectedValueOnce(new ApiError("http 401", 401, "unauthorized", "invalid password"))
      .mockImplementationOnce(async () => {
        vi.mocked(api.getChannelStatus).mockResolvedValue({ ...structuredClone(COMPLETE), enforce: true });
      });
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));
    enforceWith(utils, "wrong password");
    await waitFor(() => expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}${PROMPT_ZH}目前密碼不對強制加密`));
    expect(utils.getByRole("alert").className).toBe("profile-dd__error");
    expect(passwordField(utils).value).toBe("wrong password");

    fireEvent.change(passwordField(utils), { target: { value: OWNER_PASSWORD } });
    expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}${PROMPT_ZH}強制加密`);
    fireEvent.click(utils.getByRole("button", { name: "強制加密" }));
    await waitFor(() => expect(drawnText(utils.container)).toBe(`通道加密已強制加密${SUMMARY_ZH}`));
    expect(enable.mock.calls).toEqual([["wrong password"], [OWNER_PASSWORD]]);
  });

  it("the password is cleared once it is accepted, even when the status cannot be read afterwards", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    vi.spyOn(api, "enableChannelEnforce").mockImplementation(async () => {
      vi.mocked(api.getChannelStatus).mockRejectedValue(new Error("down"));
    });
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));
    enforceWith(utils);
    await waitFor(() => expect(passwordField(utils).value).toBe(""));
  });

  it("everything moved, with unusable password-join key material: says the server host has to fix it, with no field and no button; usable again, an earlier refusal is gone", async () => {
    vi.mocked(api.getChannelStatus).mockImplementation(async () => structuredClone(COMPLETE));
    vi.spyOn(api, "enableChannelEnforce").mockImplementation(async () => {
      vi.mocked(api.getAuthStatus).mockResolvedValue(UNUSABLE_KEYS);
      throw new ApiError("http 409", 409, "conflict", "enforce mode cannot be turned on from the console");
    });
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));
    enforceWith(utils);
    await waitFor(() => expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}${UNUSABLE_KEYS_ZH}`));
    expect(buttons(utils)).toEqual(["通道加密"]);
    expect(utils.queryByLabelText("目前密碼")).toBeNull();

    vi.mocked(api.getAuthStatus).mockResolvedValue(AUTH);
    await act(() => refreshChannelStatus());
    await waitFor(() => expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}${PROMPT_ZH}強制加密`));
    expect(passwordField(utils).value).toBe("");
  });

  it("not moved yet, with unusable password-join key material: only who it waits for", async () => {
    vi.mocked(api.getAuthStatus).mockResolvedValue(UNUSABLE_KEYS);
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "協助加入"]));
    expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}還在等：Studio MacOld BoxSpare MacAda協助加入`);
  });

  it("whether password joining works cannot be read: says so, with a retry that brings the field; a later failed read keeps what is typed", async () => {
    vi.mocked(api.getChannelStatus).mockImplementation(async () => structuredClone(COMPLETE));
    vi.mocked(api.getAuthStatus).mockRejectedValue(new Error("down"));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "重試"]));
    expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}讀取失敗重試`);
    vi.mocked(api.getAuthStatus).mockResolvedValue(AUTH);
    fireEvent.click(utils.getByRole("button", { name: "重試" }));
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));

    fireEvent.change(passwordField(utils), { target: { value: "half typed" } });
    vi.mocked(api.getAuthStatus).mockRejectedValue(new Error("down"));
    const reads = vi.mocked(api.getAuthStatus).mock.calls.length;
    await act(() => refreshChannelStatus());
    await waitFor(() => expect(vi.mocked(api.getAuthStatus).mock.calls.length).toBe(reads + 1));
    await act(async () => undefined);
    expect(passwordField(utils).value).toBe("half typed");
    expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}${PROMPT_ZH}強制加密`);
  });

  it("an older answer about password joining that lands after a newer one is ignored", async () => {
    vi.mocked(api.getChannelStatus).mockImplementation(async () => structuredClone(COMPLETE));
    let answerOld!: (v: AuthStatusView) => void;
    vi.mocked(api.getAuthStatus).mockImplementationOnce(() => new Promise((r) => (answerOld = r)));
    const utils = panel();
    await waitFor(() => expect(api.getAuthStatus).toHaveBeenCalledTimes(1));
    await act(() => refreshChannelStatus());
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));
    await act(async () => answerOld(UNUSABLE_KEYS));
    expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}${PROMPT_ZH}強制加密`);
  });

  it("the ⓘ by the title explains the channel", async () => {
    const utils = panel();
    await waitFor(() => utils.getByTestId("channel-panel"));
    const about =
      "連線可能會經過 Cloudflare、Tailscale 等中繼服務。經加密通道傳送的資料，在你的裝置與 OffiCraft 站台之間全程加密，中繼服務無法讀取內容。機器上線並更新後會自動加入；成員在重新聚焦後加入。全部加入後，按「強制加密」。";
    expect(hintOf(utils.getByTestId("info-hint"))).toBe(about);
    expect(utils.getByRole("button", { name: "通道加密", description: about })).toBeTruthy();
  });

  it("Enforce encryption sends the password at once with no dialog, then says it is enforced with no button left", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    const enable = vi.spyOn(api, "enableChannelEnforce").mockImplementation(async () => {
      vi.mocked(api.getChannelStatus).mockResolvedValue({ ...structuredClone(COMPLETE), enforce: true });
    });
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));

    enforceWith(utils);
    expect(enable.mock.calls).toEqual([[OWNER_PASSWORD]]);
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(drawnText(utils.container)).toBe(`通道加密已強制加密${SUMMARY_ZH}`));
    expect(buttons(utils)).toEqual(["通道加密"]);
    expect(enable).toHaveBeenCalledTimes(1);
  });

  it("the Enforce encryption button is disabled while the request is in flight, so a second press sends nothing", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    let answer: () => void = () => undefined;
    const enable = vi.spyOn(api, "enableChannelEnforce").mockImplementation(() => new Promise<void>((r) => (answer = r)));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));
    const button = utils.getByRole("button", { name: "強制加密" });
    enforceWith(utils);
    await waitFor(() => expect(button).toHaveProperty("disabled", true));
    fireEvent.click(button);
    expect(enable).toHaveBeenCalledTimes(1);
    vi.mocked(api.getChannelStatus).mockResolvedValue({ ...structuredClone(COMPLETE), enforce: true });
    answer();
    await waitFor(() => expect(utils.getByTestId("channel-state").textContent).toBe("已強制加密"));
    expect(enable).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["everything moved", COMPLETE],
    ["something still on the old connection", STATUS],
  ])("encryption enforced (%s): says so, with no button and no list", async (_what, base) => {
    vi.mocked(api.getChannelStatus).mockResolvedValue({ ...structuredClone(base), enforce: true });
    const utils = panel();
    await waitFor(() => expect(utils.getByTestId("channel-state").textContent).toBe("已強制加密"));
    await waitFor(() => expect(shield(utils)).toBe("這個瀏覽器走加密通道"));
    expect(drawnText(utils.container)).toBe(`通道加密已強制加密${SUMMARY_ZH}`);
    expect(buttons(utils)).toEqual(["通道加密"]);
  });

  it("not moved yet: who it waits for, each with its reason on hover, and a button that asks the assistant to help them join instead of Enforce encryption", async () => {
    vi.mocked(api.listMembers).mockResolvedValue([
      { id: "mira", name: "Iris", kind: "staff", role: "assistant" } as Member,
      { id: "a-legacy", name: "Ada", kind: "staff", role: "dev", machine: "m-joined" } as Member,
    ]);
    vi.spyOn(api, "listMachines").mockResolvedValue([{ machineId: "m-new", online: false } as MachineView]);
    const ask = vi.spyOn(api, "askChannelMigrationAssistant").mockResolvedValue("sent");
    const enable = vi.spyOn(api, "enableChannelEnforce");
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "協助加入"]));
    expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}還在等：Studio MacOld BoxSpare MacAda協助加入`);
    await waitFor(() => expect(hintOf(utils.getAllByTestId("channel-waiting-machine")[0])).toBe("開機後會自動加入加密通道"));
    expect(utils.getAllByTestId("channel-waiting-machine").map(hintOf)).toEqual([
      "開機後會自動加入加密通道",
      "用安裝指令重新安裝這台機器",
      "這台機器的金鑰已撤銷，要用新的安裝指令重新安裝",
    ]);
    expect(utils.getAllByTestId("channel-waiting-member").map(hintOf)).toEqual(["重新聚焦這個成員就會改走加密通道"]);
    fireEvent.click(utils.getByRole("button", { name: "協助加入" }));
    await waitFor(() => expect(screen.getByTestId("assistant-notice-text").textContent).toBe("已交由 Iris 處理：協助加入加密通道。全部加入後，Iris 會在聊天室告訴你。"));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(enable).not.toHaveBeenCalled();
  });

  it("a machine whose online state is not known yet waits for its warden, and a member off the roster waits for the machines", async () => {
    vi.spyOn(api, "listMachines").mockImplementation(() => new Promise(() => undefined));
    const utils = panel();
    await waitFor(() => utils.getByTestId("channel-waiting-list"));
    expect(hintOf(utils.getAllByTestId("channel-waiting-machine")[0])).toBe("等這台機器的 warden 自動升級並加入加密通道");
    expect(utils.getAllByTestId("channel-waiting-member").map(hintOf)).toEqual(["等機器加入加密通道"]);
  });

  it.each([
    ["already_sent", "協助加入加密通道已經交由 Iris 處理了。名單沒有變，沒有再送一次。"],
    ["not_needed", "全部都已改用加密通道，不需要協助。"],
  ] as const)("asking again: %s", async (outcome, shown) => {
    vi.spyOn(api, "askChannelMigrationAssistant").mockResolvedValue(outcome);
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "協助加入"]));
    fireEvent.click(utils.getByRole("button", { name: "協助加入" }));
    await waitFor(() => expect(screen.getByTestId("assistant-notice-text").textContent).toBe(shown));
  });

  it("not_needed reads the status again, so the button becomes Enforce encryption", async () => {
    vi.spyOn(api, "askChannelMigrationAssistant").mockResolvedValue("not_needed");
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "協助加入"]));
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    fireEvent.click(utils.getByRole("button", { name: "協助加入" }));
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密", "知道了"]));
    fireEvent.click(screen.getByTestId("assistant-notice-close"));
    expect(buttons(utils)).toEqual(["通道加密", "強制加密"]);
  });

  it("no assistant on the roster (409): says so", async () => {
    vi.spyOn(api, "askChannelMigrationAssistant").mockRejectedValue(new ApiError("http 409", 409, "conflict", "there is no assistant (mira) on the roster to ask"));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "協助加入"]));
    fireEvent.click(utils.getByRole("button", { name: "協助加入" }));
    await waitFor(() => expect(screen.getByTestId("assistant-notice-text").textContent).toBe("名冊上沒有特助，訊息沒有送出。"));
  });

  it("another failure on ask says it was not sent, with the server's reason", async () => {
    vi.spyOn(api, "askChannelMigrationAssistant").mockRejectedValue(new ApiError("http 500", 500, "internal_error", "disk full"));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "協助加入"]));
    fireEvent.click(utils.getByRole("button", { name: "協助加入" }));
    await waitFor(() => expect(screen.getByTestId("assistant-notice-text").textContent).toBe("沒有送出：disk full"));
  });

  it("an outcome this console does not know is not shown as sent", async () => {
    vi.spyOn(api, "askChannelMigrationAssistant").mockResolvedValue("queued_somewhere");
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "協助加入"]));
    fireEvent.click(utils.getByRole("button", { name: "協助加入" }));
    await waitFor(() => expect(screen.getByTestId("assistant-notice-text").textContent).toBe("沒有送出：queued_somewhere"));
  });

  it("the ask button is disabled while the ask is in flight", async () => {
    let answer: (o: string) => void = () => undefined;
    vi.spyOn(api, "askChannelMigrationAssistant").mockImplementation(() => new Promise((r) => (answer = r)));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "協助加入"]));
    fireEvent.click(utils.getByRole("button", { name: "協助加入" }));
    await waitFor(() => expect(utils.getByRole("button", { name: "協助加入" })).toHaveProperty("disabled", true));
    answer("sent");
    await waitFor(() => expect(utils.getByRole("button", { name: "協助加入" })).toHaveProperty("disabled", false));
  });

  it("no assistant on the roster: says so, and there is no button to press", async () => {
    vi.mocked(api.listMembers).mockResolvedValue([{ id: "a-legacy", name: "Ada", kind: "staff", role: "dev" } as Member]);
    const ask = vi.spyOn(api, "askChannelMigrationAssistant");
    const utils = panel();
    await waitFor(() => utils.getByTestId("channel-no-assistant"));
    expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}還在等：Studio MacOld BoxSpare MacAda名冊上沒有特助。`);
    expect(buttons(utils)).toEqual(["通道加密"]);
    expect(ask).not.toHaveBeenCalled();
  });

  it("while the roster loads, or when it failed to load: no button named by an id, and no claim that there is no assistant", async () => {
    vi.mocked(api.listMembers).mockImplementation(() => new Promise(() => undefined));
    const loading = panel();
    await waitFor(() => loading.getByTestId("channel-waiting-list"));
    expect(buttons(loading)).toEqual(["通道加密"]);
    expect(loading.queryByTestId("channel-no-assistant")).toBeNull();
    loading.unmount();

    vi.mocked(api.listMembers).mockRejectedValue(new Error("roster down"));
    const failed = panel();
    await waitFor(() => failed.getByTestId("channel-waiting-list"));
    await new Promise((r) => setTimeout(r, 20));
    expect(buttons(failed)).toEqual(["通道加密"]);
    expect(failed.queryByTestId("channel-no-assistant")).toBeNull();
  });

  it.each([
    ["not joined yet", { state: "not-joined", reason: "waiting", detail: "" }],
    ["joining failed", { state: "not-joined", reason: "failed", detail: "x" }],
    ["no worker", { state: "not-joined", reason: "no-worker", detail: "" }],
    ["channel failed", { state: "failed", fingerprint: "", detail: "x" }],
  ])("everything moved, from a browser that needs a reload (%s): no shield, a Needs reload row with Reload, and no Enforce encryption", async (_what, st) => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    browserChannelState.mockResolvedValue(st);
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    try {
      const utils = panel();
      await waitFor(() => utils.getByTestId("channel-browser-reload"));
      expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}這個瀏覽器需要重新載入重新載入要在走加密通道的瀏覽器上才能強制加密。`);
      expect(buttons(utils)).toEqual(["通道加密", "重新載入"]);
      expect(shield(utils)).toBeNull();
      fireEvent.click(utils.getByRole("button", { name: "重新載入" }));
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("a page waiting for a reload into the channel needs a reload even while the worker says it is active", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    reloadReason.value = "not-carried";
    try {
      const utils = panel();
      await waitFor(() => utils.getByTestId("channel-browser-reload"));
      expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}這個瀏覽器需要重新載入重新載入要在走加密通道的瀏覽器上才能強制加密。`);
      expect(buttons(utils)).toEqual(["通道加密", "重新載入"]);
    } finally {
      reloadReason.value = null;
    }
  });

  it.each([
    ["no service worker support", { state: "not-joined", reason: "unsupported", detail: "" }],
    ["no key storage", { state: "not-joined", reason: "key-store", detail: "x" }],
  ])("everything moved, from a browser that cannot join (%s): no shield, no browser row, and no Enforce encryption, whatever the password-join keys", async (_what, st) => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    vi.mocked(api.getAuthStatus).mockResolvedValue(UNUSABLE_KEYS);
    browserChannelState.mockResolvedValue(st);
    const utils = panel();
    await waitFor(() => utils.getByTestId("channel-enforce-not-via"));
    await act(async () => undefined);
    expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}要在走加密通道的瀏覽器上才能強制加密。`);
    expect(buttons(utils)).toEqual(["通道加密"]);
    expect(shield(utils)).toBeNull();
  });

  it("everything moved, before the worker has said how this browser connects: neither Enforce encryption nor the hint", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    let answer!: (st: Awaited<ReturnType<typeof browserChannelState>>) => void;
    browserChannelState.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const utils = panel();
    await waitFor(() => utils.getByTestId("channel-panel"));
    expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}`);
    expect(buttons(utils)).toEqual(["通道加密"]);
    answer({ state: "active", fingerprint: "", viaChannel: 1, lastError: null });
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));
  });

  it("the back button goes back", async () => {
    const onBack = vi.fn();
    const utils = render(<I18nProvider><ChannelPanel onBack={onBack} /></I18nProvider>);
    fireEvent.click(utils.getByRole("button", { name: "通道加密" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["not through the channel", "turn enforce mode on from a browser that has joined the encrypted channel"],
    [
      "the server has just started",
      "the server has just started and has not seen these members reconnect yet, so it cannot tell whether they have moved to the encrypted channel: Ada (a-ada); try again once they are online, or in 1m30s",
    ],
  ])("a 409 on Enforce that the status does not explain (still everything moved: %s) shows the server's reason under the button", async (_why, reason) => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    vi.spyOn(api, "enableChannelEnforce").mockRejectedValue(new ApiError("http 409", 409, "conflict", reason));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));
    enforceWith(utils);
    await waitFor(() => expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}${PROMPT_ZH}強制加密${reason}`));
    expect(vi.mocked(api.getChannelStatus).mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("a refusal shown under Enforce, then something leaves the channel and comes back: the button returns without the old reason", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    vi.spyOn(api, "enableChannelEnforce").mockRejectedValue(
      new ApiError("http 409", 409, "conflict", "turn enforce mode on from a browser that has joined the encrypted channel"),
    );
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));
    enforceWith(utils);
    await waitFor(() =>
      expect(drawnText(utils.container)).toBe(
        `通道加密尚未強制加密${SUMMARY_ZH}${PROMPT_ZH}強制加密turn enforce mode on from a browser that has joined the encrypted channel`,
      ),
    );

    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(STATUS));
    await act(() => refreshChannelStatus());
    await waitFor(() => utils.getByTestId("channel-waiting-list"));

    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    await act(() => refreshChannelStatus());
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));
    expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}${PROMPT_ZH}強制加密`);
    expect(utils.queryByTestId("channel-enforce-error")).toBeNull();
  });

  it("Enforce while a poll is in flight: the status read after it is a fresh one, so it says enforced at once", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));
    // A poll sent before the POST: it answers with the old state after the POST.
    let answerPoll: (v: ChannelStatusView) => void = () => undefined;
    vi.mocked(api.getChannelStatus).mockImplementationOnce(() => new Promise((r) => (answerPoll = r)));
    void refreshChannelStatus();
    vi.spyOn(api, "enableChannelEnforce").mockImplementation(async () => {
      vi.mocked(api.getChannelStatus).mockResolvedValue({ ...structuredClone(COMPLETE), enforce: true });
      setTimeout(() => answerPoll(structuredClone(COMPLETE)), 0);
    });
    enforceWith(utils);
    await waitFor(() => expect(utils.getByTestId("channel-state").textContent).toBe("已強制加密"));
  });

  it("a 409 on Enforce (something left the channel meanwhile) shows who it waits for, with no error, and none once everything is back", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    vi.spyOn(api, "enableChannelEnforce").mockImplementation(async () => {
      vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(STATUS));
      throw new ApiError("http 409", 409, "conflict", "enforce mode can be turned on once everything has moved");
    });
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));
    enforceWith(utils);
    await waitFor(() => utils.getByTestId("channel-waiting-list"));
    expect(utils.queryByTestId("channel-enforce-error")).toBeNull();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "協助加入"]));

    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    await act(() => refreshChannelStatus());
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));
    expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}${PROMPT_ZH}強制加密`);
  });

  it("another failure on Enforce shows the reason under the button, which can be pressed again", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    const enable = vi.spyOn(api, "enableChannelEnforce").mockRejectedValue(new ApiError("http 500", 500, "internal_error", "disk full"));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));
    enforceWith(utils);
    await waitFor(() => expect(drawnText(utils.container)).toBe(`通道加密尚未強制加密${SUMMARY_ZH}${PROMPT_ZH}強制加密disk full`));
    expect(utils.getByTestId("channel-enforce-error").className).toBe("profile-dd__hint");
    const button = utils.getByRole("button", { name: "強制加密" });
    expect(button).toHaveProperty("disabled", false);

    enable.mockImplementation(async () => {
      vi.mocked(api.getChannelStatus).mockResolvedValue({ ...structuredClone(COMPLETE), enforce: true });
    });
    fireEvent.click(button);
    await waitFor(() => expect(drawnText(utils.container)).toBe(`通道加密已強制加密${SUMMARY_ZH}`));
    expect(enable).toHaveBeenCalledTimes(2);
  });

  it("the status cannot be read: says so, with a retry that reads it again", async () => {
    vi.mocked(api.getChannelStatus).mockRejectedValue(new Error("down"));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "重試"]));
    expect(drawnText(utils.container)).toBe("通道加密讀取失敗重試");
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(STATUS));
    fireEvent.click(utils.getByRole("button", { name: "重試" }));
    await waitFor(() => utils.getByTestId("channel-waiting-list"));
  });

  it("the status is read, then cannot be: says so with a retry, claims neither state and keeps what is typed; read again, the tag is back", async () => {
    vi.mocked(api.getChannelStatus).mockImplementation(async () => structuredClone(COMPLETE));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "強制加密"]));
    fireEvent.change(passwordField(utils), { target: { value: "half typed" } });

    vi.mocked(api.getChannelStatus).mockRejectedValue(new Error("down"));
    await act(() => refreshChannelStatus());
    expect(drawnText(utils.container)).toBe(`通道加密讀取失敗重試${SUMMARY_ZH}${PROMPT_ZH}強制加密`);
    expect(passwordField(utils).value).toBe("half typed");

    vi.mocked(api.getChannelStatus).mockResolvedValue({ ...structuredClone(COMPLETE), enforce: true });
    fireEvent.click(utils.getByRole("button", { name: "重試" }));
    await waitFor(() => expect(drawnText(utils.container)).toBe(`通道加密已強制加密${SUMMARY_ZH}`));

    vi.mocked(api.getChannelStatus).mockRejectedValue(new Error("down"));
    await act(() => refreshChannelStatus());
    expect(drawnText(utils.container)).toBe(`通道加密讀取失敗重試${SUMMARY_ZH}`);
  });

  it("neither the status nor whether password joining works can be read: says so once", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
    vi.mocked(api.getAuthStatus).mockRejectedValue(new Error("down"));
    const utils = panel();
    await waitFor(() => expect(buttons(utils)).toEqual(["通道加密", "重試"]));
    vi.mocked(api.getChannelStatus).mockRejectedValue(new Error("down"));
    await act(() => refreshChannelStatus());
    expect(drawnText(utils.container)).toBe(`通道加密讀取失敗重試${SUMMARY_ZH}`);
  });

  it.each([
    ["something not moved", STATUS],
    ["everything moved", COMPLETE],
  ])("the channel is disabled on this server (%s): says so, with no list and no button", async (_what, base) => {
    vi.mocked(api.getChannelStatus).mockResolvedValue({ ...structuredClone(base), channelAvailable: false });
    const utils = panel();
    await waitFor(() => utils.getByTestId("channel-panel"));
    await new Promise((r) => setTimeout(r, 20));
    expect(drawnText(utils.container)).toBe(`通道加密沒有啟用${SUMMARY_ZH}這台 server 的加密通道沒有啟用（找不到身分金鑰）。`);
    expect(buttons(utils)).toEqual(["通道加密"]);
  });

  it("under English, every state in English", async () => {
    await inEnglish(async () => {
      vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
      const ready = panel();
      await waitFor(() => expect(buttons(ready)).toEqual(["Channel encryption", "Enforce encryption"]));
      expect(drawnText(ready.container)).toBe(`Channel encryptionNot enforced${SUMMARY_EN}Enter your password again to turn on enforced encryption.Enforce encryption`);
      expect(shield(ready)).toBe("This browser uses the encrypted channel");
      expect(hintOf(ready.getByTestId("info-hint"))).toBe(
        "Your connection may pass through a relay service such as Cloudflare or Tailscale. Data sent through the encrypted channel is encrypted between your devices and the OffiCraft server, so the relay service can't read it. Machines join by themselves once they're online and up to date; members join when you refocus them. When all have joined, press Enforce encryption.",
      );
      expect(ready.getByLabelText("Current password")).toHaveProperty("placeholder", "Current password");
      vi.spyOn(api, "enableChannelEnforce").mockRejectedValue(new ApiError("http 401", 401, "unauthorized", "invalid password"));
      fireEvent.change(ready.getByLabelText("Current password"), { target: { value: "wrong password" } });
      fireEvent.click(ready.getByRole("button", { name: "Enforce encryption" }));
      await waitFor(() =>
        expect(drawnText(ready.container)).toBe(
          `Channel encryptionNot enforced${SUMMARY_EN}Enter your password again to turn on enforced encryption.That current password is wrongEnforce encryption`,
        ),
      );
      ready.unmount();

      resetChannelStatusForTest();
      vi.mocked(api.getAuthStatus).mockResolvedValue(UNUSABLE_KEYS);
      const unusable = panel();
      await waitFor(() =>
        expect(drawnText(unusable.container)).toBe(
          `Channel encryptionNot enforced${SUMMARY_EN}New browsers can't join with the password right now, so encryption can't be enforced yet. Fix it on the server host; the server's startup log says why.`,
        ),
      );
      unusable.unmount();
      vi.mocked(api.getAuthStatus).mockResolvedValue(AUTH);

      resetChannelStatusForTest();
      vi.mocked(api.getChannelStatus).mockResolvedValue({ ...structuredClone(COMPLETE), enforce: true });
      const enforced = panel();
      await waitFor(() => expect(enforced.getByTestId("channel-state").textContent).toBe("Encryption enforced"));
      expect(drawnText(enforced.container)).toBe(`Channel encryptionEncryption enforced${SUMMARY_EN}`);
      enforced.unmount();

      resetChannelStatusForTest();
      vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(COMPLETE));
      browserChannelState.mockResolvedValue({ state: "not-joined", reason: "waiting", detail: "" });
      const reload = panel();
      await waitFor(() => reload.getByTestId("channel-browser-reload"));
      expect(drawnText(reload.container)).toBe(
        `Channel encryptionNot enforced${SUMMARY_EN}This browserNeeds reloadReloadEnforce encryption from a browser that uses the encrypted channel.`,
      );
      expect(buttons(reload)).toEqual(["Channel encryption", "Reload"]);
      reload.unmount();

      resetChannelStatusForTest();
      browserChannelState.mockResolvedValue({ state: "active", fingerprint: "", viaChannel: 3, lastError: null });
      vi.mocked(api.getChannelStatus).mockResolvedValue(structuredClone(STATUS));
      vi.spyOn(api, "askChannelMigrationAssistant").mockResolvedValue("already_sent");
      const waiting = panel();
      await waitFor(() => expect(buttons(waiting)).toEqual(["Channel encryption", "Help them join"]));
      expect(drawnText(waiting.container)).toBe(`Channel encryptionNot enforced${SUMMARY_EN}Waiting for:Studio MacOld BoxSpare MacAdaHelp them join`);
      expect(waiting.getAllByTestId("channel-waiting-machine").map(hintOf)).toEqual([
        "Wait for this machine's warden to upgrade and join the encrypted channel",
        "Reinstall this machine with the install command",
        "This machine's keys were revoked; reinstall it with a new install command",
      ]);
      fireEvent.click(waiting.getByRole("button", { name: "Help them join" }));
      await waitFor(() => expect(screen.getByTestId("assistant-notice-text").textContent).toBe("Iris is already handling this: help them join the encrypted channel. The list has not changed since, so nothing more was sent."));
    });
  });

  it("under English, a roster without an assistant, and sent and no assistant say who and where", async () => {
    await inEnglish(async () => {
      vi.mocked(api.listMembers).mockResolvedValue([]);
      vi.spyOn(api, "askChannelMigrationAssistant");
      const noAssistant = panel();
      await waitFor(() => expect(noAssistant.getByTestId("channel-no-assistant").textContent).toBe("There is no assistant on the roster."));
      noAssistant.unmount();

      resetChannelStatusForTest();
      resetAllSharedSnapshots();
      vi.mocked(api.listMembers).mockResolvedValue([{ id: "mira", name: "Iris", kind: "staff", role: "assistant" } as Member]);
      const ask = vi.spyOn(api, "askChannelMigrationAssistant").mockResolvedValue("sent");
      const utils = panel();
      await waitFor(() => expect(buttons(utils)).toEqual(["Channel encryption", "Help them join"]));
      fireEvent.click(utils.getByRole("button", { name: "Help them join" }));
      await waitFor(() =>
        expect(screen.getByTestId("assistant-notice-text").textContent).toBe(
          "Handed over to Iris: help them join the encrypted channel. When all of them have joined, Iris will tell you in chat.",
        ),
      );
      ask.mockRejectedValue(new ApiError("http 409", 409, "conflict", "there is no assistant (mira) on the roster to ask"));
      fireEvent.click(utils.getByRole("button", { name: "Help them join" }));
      await waitFor(() =>
        expect(screen.getByTestId("assistant-notice-text").textContent).toBe("There is no assistant on the roster, so nothing was sent."),
      );
    });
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

  it("while encryption is enforced a machine that has not joined is told to install with a new install command, online or not", async () => {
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
      ["channel-machine-not-joined", "已強制加密，這台機器無法自己加入，要用新的安裝指令安裝（選單裡的「安裝」，在線時是「重新安裝」）"],
      ["channel-machine-not-joined", "已強制加密，這台機器無法自己加入，要用新的安裝指令安裝（選單裡的「安裝」，在線時是「重新安裝」）"],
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
    expect(drawnText(utils.container)).toBe("Dev");
  });
});

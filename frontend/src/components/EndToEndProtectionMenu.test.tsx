// 頭像選單 › 端到端防護: its rows, and the way there and back through ProfileDropdown.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import { api } from "../api";
import type { ServerSettingsView } from "../api/adapter";
import { resetChannelStatusForTest } from "../hooks/useChannelStatus";
import { I18nProvider } from "../i18n";
import { resetAllSharedSnapshots } from "../lib/sharedSnapshot";
import type { ChannelStatusView, ConsolePageView } from "../types";
import { ProfileDropdown } from "./ProfileDropdown";

const URL = "https://pkyosx.github.io/OffiCraft/";
const OFF: ConsolePageView = { enabled: false, url: URL, defaultUrl: URL };
const ON: ConsolePageView = { ...OFF, enabled: true };

function station({ enforce = true, consolePage, developerMode = false }: { enforce?: boolean; consolePage: ConsolePageView | null; developerMode?: boolean }) {
  vi.spyOn(api, "getServerSettings").mockResolvedValue({ developerMode } as ServerSettingsView);
  vi.spyOn(api, "getChannelStatus").mockResolvedValue({
    enforce,
    channelAvailable: true,
    migrationComplete: true,
    unmigratedMachines: [],
    unmigratedMembers: [],
    machines: {},
    legacyMemberIds: [],
    autoEnforcePending: false,
    consolePage,
  } satisfies ChannelStatusView);
}

beforeEach(() => {
  vi.restoreAllMocks();
  resetChannelStatusForTest();
  resetAllSharedSnapshots();
  localStorage.clear();
});

async function openPage(row = "端到端防護") {
  const view = render(
    <I18nProvider>
      <ProfileDropdown open onClose={vi.fn()} userName="使用者" setOwnerName={vi.fn()} ownerAvatarUrl="" uploadOwnerAvatar={vi.fn()} removeOwnerAvatar={vi.fn()} />
    </I18nProvider>,
  );
  fireEvent.click(view.getByText(row));
  await act(async () => undefined);
  await act(async () => undefined);
  const back = () => view.container.querySelector<HTMLElement>(".profile-dd__back");
  return {
    view,
    title: () => back()?.textContent,
    goBack: () => fireEvent.click(back()!),
    rows: () =>
      Array.from(view.container.querySelectorAll(".profile-dd__row")).map((row) => [
        row.querySelector(".profile-dd__row-title")?.textContent,
        row.querySelector(".profile-dd__row-sub")?.textContent,
      ]),
  };
}

describe("EndToEndProtectionMenu", () => {
  it.each([
    ["enforced, the page on", { consolePage: ON }, [["通道加密", "已強制加密"], ["網站簽章", "已開啟"]]],
    ["the page off, developer mode on", { consolePage: OFF, developerMode: true }, [["通道加密", "已強制加密"], ["網站簽章", "未開啟"]]],
    ["the page off, developer mode off", { consolePage: OFF }, [["通道加密", "已強制加密"]]],
    ["a station from before the page setting, developer mode on", { consolePage: null, developerMode: true }, [["通道加密", "已強制加密"]]],
    ["not enforced, developer mode on", { enforce: false, consolePage: OFF, developerMode: true }, [["通道加密", "尚未強制加密"], ["網站簽章", "未開啟"]]],
    ["not enforced although the page is stored as on", { enforce: false, consolePage: ON }, [["通道加密", "尚未強制加密"], ["網站簽章", "未開啟"]]],
  ])("%s: the rows and their state", async (_what, state, rows) => {
    station(state);
    const page = await openPage();
    expect(page.title()).toBe("端到端防護");
    expect(page.rows()).toEqual(rows);
  });

  it("the status cannot be read: the way to 通道加密 without a state", async () => {
    station({ consolePage: ON });
    vi.mocked(api.getChannelStatus).mockRejectedValue(new Error("down"));
    expect((await openPage()).rows()).toEqual([["通道加密", ""]]);
  });

  it("each row opens its page, whose Back returns here; Back from here returns to the first level", async () => {
    station({ consolePage: ON });
    const page = await openPage();
    for (const [row, panel] of [["通道加密", "channel-panel"], ["網站簽章", "signature-panel"]]) {
      fireEvent.click(page.view.getByText(row));
      expect(page.title()).toBe(row);
      expect(await page.view.findByTestId(panel)).toBeTruthy();
      page.goBack();
      expect(page.title()).toBe("端到端防護");
    }
    page.goBack();
    expect(page.title()).toBeUndefined();
    expect(page.view.getByText("帳號安全")).toBeTruthy();
  });

  it("in English", async () => {
    localStorage.setItem("oc.language", "en");
    station({ consolePage: ON });
    const page = await openPage("End-to-end protection");
    expect(page.title()).toBe("End-to-end protection");
    expect(page.rows()).toEqual([["Channel encryption", "Encryption enforced"], ["Website signature", "On"]]);
  });
});

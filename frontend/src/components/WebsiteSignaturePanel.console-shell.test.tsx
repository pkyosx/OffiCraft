// 頭像選單 › 端到端防護 › 網站簽章 in a console opened from the official page.
import "../test/shellMarks";
import { beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, within } from "@testing-library/react";
import { api } from "../api";
import { resetChannelStatusForTest } from "../hooks/useChannelStatus";
import { I18nProvider } from "../i18n";
import { fakeIndexedDb } from "../test/fakeIndexedDb";
import type { ChannelStatusView } from "../types";
import { ProfileDropdown } from "./ProfileDropdown";

const URL = "https://pkyosx.github.io/OffiCraft/";
const STATUS: ChannelStatusView = {
  enforce: true,
  channelAvailable: true,
  migrationComplete: true,
  unmigratedMachines: [],
  unmigratedMembers: [],
  machines: {},
  legacyMemberIds: [],
  autoEnforcePending: false,
  consolePage: { enabled: true, url: URL, defaultUrl: URL },
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubGlobal("indexedDB", fakeIndexedDb({ station: "https://office.example.com" }));
  resetChannelStatusForTest();
  localStorage.clear();
});

async function openPage(protection: string, signature: string) {
  const view = render(
    <I18nProvider>
      <ProfileDropdown open onClose={vi.fn()} userName="使用者" setOwnerName={vi.fn()} ownerAvatarUrl="" uploadOwnerAvatar={vi.fn()} removeOwnerAvatar={vi.fn()} />
    </I18nProvider>,
  );
  fireEvent.click(view.getByText(protection));
  fireEvent.click(await view.findByText(signature));
  await act(async () => undefined);
  return view;
}

it("under the setting, 更換站台 names the station and asks before it leaves", async () => {
  vi.spyOn(api, "getChannelStatus").mockResolvedValue(STATUS);
  const view = await openPage("端到端防護", "網站簽章");
  expect(view.container.textContent).toBe(
    "網站簽章從 OffiCraft 官方頁面打開控制台時，會先檢查網頁程式是 OffiCraft 發行的，被中繼服務換過就不執行。你現在使用的就是官方頁面。從官方頁面打開控制台頁面網址更換站台office.example.com",
  );
  expect(view.queryAllByRole("link")).toEqual([]);
  fireEvent.click(view.getByRole("button", { name: /更換站台/ }));
  const asked = within(view.getByTestId("console-shell-change-confirm"));
  fireEvent.click(asked.getByRole("button", { name: "取消" }));
  expect(view.queryByTestId("console-shell-change-confirm")).toBeNull();
});

it("更換站台 can be reached while the status cannot be read", async () => {
  vi.spyOn(api, "getChannelStatus").mockRejectedValue(new Error("down"));
  const view = await openPage("端到端防護", "網站簽章");
  expect(view.getByText("讀取失敗")).toBeTruthy();
  expect(view.getByRole("button", { name: /更換站台/ })).toBeTruthy();
});

it("in English", async () => {
  localStorage.setItem("oc.language", "en");
  vi.spyOn(api, "getChannelStatus").mockResolvedValue(STATUS);
  const view = await openPage("End-to-end protection", "Website signature");
  expect(view.container.textContent).toBe(
    "Website signatureWhen you open the console from OffiCraft's official page, its code runs only after a check that OffiCraft released it, so code replaced by a relay service doesn't run. You are using the official page now.Open the console from the official pagePage addressChange stationoffice.example.com",
  );
  fireEvent.click(view.getByRole("switch"));
  expect(view.getByTestId("console-page-confirm").textContent).toBe(
    "Stop opening the console from the official page?You are using the official page. Turning it off disconnects you at once.Every browser signed in from the official page is disconnected, and nobody can sign in from the official page anymore.CancelTurn off",
  );
});

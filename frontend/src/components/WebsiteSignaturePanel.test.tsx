// 頭像選單 › 端到端防護 › 網站簽章 on a console the station serves itself. The
// setting on it is in ConsolePageSection.test.tsx.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import { api } from "../api";
import { resetChannelStatusForTest } from "../hooks/useChannelStatus";
import { I18nProvider } from "../i18n";
import type { ChannelStatusView } from "../types";
import { WebsiteSignaturePanel } from "./WebsiteSignaturePanel";

const URL = "https://pkyosx.github.io/OffiCraft/";
const TITLE = "網站簽章";
const ABOUT =
  "從 OffiCraft 官方頁面打開控制台時，會先檢查網頁程式是 OffiCraft 發行的，被中繼服務換過就不執行。從站台網址打開時，不會檢查。";
const SETTING = "從官方頁面打開控制台";
const STATUS: ChannelStatusView = {
  enforce: true,
  channelAvailable: true,
  migrationComplete: true,
  unmigratedMachines: [],
  unmigratedMembers: [],
  machines: {},
  legacyMemberIds: [],
  autoEnforcePending: false,
  consolePage: { enabled: false, url: URL, defaultUrl: URL },
};

beforeEach(() => {
  vi.restoreAllMocks();
  resetChannelStatusForTest();
  localStorage.clear();
});

const show = () => render(<I18nProvider><WebsiteSignaturePanel onBack={() => undefined} /></I18nProvider>);

describe("WebsiteSignaturePanel", () => {
  it("while the status loads: what the signature is for; then the setting under it", async () => {
    let answer!: (status: ChannelStatusView) => void;
    vi.spyOn(api, "getChannelStatus").mockImplementation(() => new Promise((r) => (answer = r)));
    const view = show();
    await act(async () => undefined);
    expect(view.container.textContent).toBe(TITLE + ABOUT);
    await act(async () => answer(STATUS));
    expect(view.container.textContent).toBe(TITLE + ABOUT + SETTING);
  });

  it("the status cannot be read: says so, with a retry that brings the setting", async () => {
    const read = vi.spyOn(api, "getChannelStatus").mockRejectedValue(new Error("down"));
    const view = show();
    await view.findByText("讀取失敗");
    expect(view.container.textContent).toBe(`${TITLE}${ABOUT}讀取失敗重試`);
    read.mockResolvedValue(STATUS);
    fireEvent.click(view.getByRole("button", { name: "重試" }));
    await view.findByRole("switch");
    expect(view.container.textContent).toBe(TITLE + ABOUT + SETTING);
  });

  it("encryption not enforced: the setting says what comes first", async () => {
    vi.spyOn(api, "getChannelStatus").mockResolvedValue({ ...STATUS, enforce: false });
    const view = show();
    await view.findByRole("switch");
    expect(view.container.textContent).toBe(`${TITLE}${ABOUT}${SETTING}要先強制加密才能打開。`);
  });

  it("in English", async () => {
    localStorage.setItem("oc.language", "en");
    vi.spyOn(api, "getChannelStatus").mockResolvedValue(STATUS);
    const view = show();
    await view.findByRole("switch");
    expect(view.container.textContent).toBe(
      "Website signatureWhen you open the console from OffiCraft's official page, its code runs only after a check that OffiCraft released it, so code replaced by a relay service doesn't run. When you open the console at the station's address, its code isn't checked.Open the console from the official page",
    );
  });
});

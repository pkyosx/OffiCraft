// 頭像選單 › 端到端防護 › 網站簽章 › 從官方頁面打開控制台, on a console the station serves
// itself, through the panel that shows it.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { api } from "../api";
import { codeForStatus } from "../api/errorCodes";
import { ApiError } from "../api/errors";
import { refreshChannelStatus, resetChannelStatusForTest } from "../hooks/useChannelStatus";
import { I18nProvider } from "../i18n";
import type { ChannelStatusView, ConsolePageView } from "../types";
import { WebsiteSignaturePanel } from "./WebsiteSignaturePanel";

const PAGE_URL = "https://pkyosx.github.io/OffiCraft/";
const OFF: ConsolePageView = { enabled: false, url: PAGE_URL };
const ON: ConsolePageView = { ...OFF, enabled: true };

let stored: ChannelStatusView;

function station(consolePage: ConsolePageView | null, enforce = true) {
  stored = {
    enforce,
    channelAvailable: true,
    migrationComplete: false,
    unmigratedMachines: [],
    unmigratedMembers: [],
    machines: {},
    legacyMemberIds: [],
    autoEnforcePending: false,
    consolePage,
  };
}

beforeEach(() => {
  resetChannelStatusForTest();
  vi.restoreAllMocks();
  vi.spyOn(api, "getChannelStatus").mockImplementation(async () => structuredClone(stored));
});

function savingWorks() {
  return vi.spyOn(api, "setConsolePage").mockImplementation(async (enabled) => {
    stored = { ...stored, consolePage: { enabled, url: PAGE_URL } };
    return stored.consolePage!;
  });
}

function refused(status: number, message: string) {
  return new ApiError(`http ${status}`, status, codeForStatus(status), message);
}

async function section() {
  const view = render(<I18nProvider><WebsiteSignaturePanel onBack={() => undefined} /></I18nProvider>);
  await view.findByTestId("console-page");
  await act(async () => undefined);
  const el = () => view.queryByTestId("console-page");
  return {
    el,
    text: () => el()?.textContent,
    toggle: () => view.getByRole("switch") as HTMLButtonElement,
    on: () => view.getByRole("switch").getAttribute("aria-checked"),
    press: (name: string) => fireEvent.click(view.getByRole("button", { name })),
    dialog: () => view.queryByRole("dialog"),
    error: () => view.queryByTestId("console-page-error")?.textContent ?? null,
    link: () => view.queryByRole("link"),
  };
}

const TITLE = "從官方頁面打開控制台";
const NEEDS_ENFORCE = "要先強制加密才能打開。";
const OPEN_ROW = "打開 OffiCraft 官方頁面pkyosx.github.io/OffiCraft";
const OFF_CONFIRM =
  "關閉從官方頁面打開控制台？所有從官方頁面登入的瀏覽器都會斷線，也不能再從官方頁面登入。取消關閉";
describe("the console page section of WebsiteSignaturePanel", () => {
  it("encryption not enforced: the switch is disabled and says what comes first", async () => {
    station(OFF, false);
    const s = await section();
    expect(s.text()).toBe(TITLE + NEEDS_ENFORCE);
    expect([s.toggle().disabled, s.on()]).toEqual([true, "false"]);
  });

  it("encryption not enforced although the page is stored as on: shown as off, without the link", async () => {
    station(ON, false);
    const s = await section();
    expect(s.text()).toBe(TITLE + NEEDS_ENFORCE);
    expect([s.toggle().disabled, s.on()]).toEqual([true, "false"]);
  });

  it("off: the switch alone; turning it on saves without a question and shows the link", async () => {
    station(OFF);
    const save = savingWorks();
    const s = await section();
    expect(s.text()).toBe(TITLE);
    expect([s.toggle().disabled, s.on()]).toEqual([false, "false"]);
    fireEvent.click(s.toggle());
    await waitFor(() => expect(s.on()).toBe("true"));
    expect(save.mock.calls).toEqual([[true]]);
    expect(s.text()).toBe(TITLE + OPEN_ROW);
  });

  it("on: one link, which opens the page the station names in a new tab with this station filled in", async () => {
    station({ enabled: true, url: "http://localhost:4173/console/" });
    const s = await section();
    expect(s.text()).toBe(`${TITLE}打開 OffiCraft 官方頁面localhost:4173/console`);
    expect(s.link()?.textContent).toBe("打開 OffiCraft 官方頁面localhost:4173/console");
    expect(s.link()?.getAttribute("href")).toBe(`http://localhost:4173/console/#station=${encodeURIComponent(window.location.origin)}`);
    expect(s.link()?.getAttribute("target")).toBe("_blank");
    expect(s.link()?.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("turning it off asks first, saying who is cut off; cancelling sends nothing", async () => {
    station(ON);
    const save = savingWorks();
    const s = await section();
    fireEvent.click(s.toggle());
    expect(s.dialog()?.textContent).toBe(OFF_CONFIRM);
    s.press("取消");
    expect(s.dialog()).toBeNull();
    expect(save).not.toHaveBeenCalled();
    expect(s.on()).toBe("true");

    fireEvent.click(s.toggle());
    s.press("關閉");
    await waitFor(() => expect(s.on()).toBe("false"));
    expect(save.mock.calls).toEqual([[false]]);
    expect(s.dialog()).toBeNull();
    expect(s.link()).toBeNull();
  });

  it.each([
    ["a server error", () => refused(500, "disk full"), "沒有存下來，請再試一次。disk full"],
    ["a request that never got an answer", () => new TypeError("Failed to fetch"), "沒有存下來，請再試一次。"],
  ])("turning it on fails with %s: says so under the switch, which stays off", async (_what, error, shown) => {
    station(OFF);
    vi.spyOn(api, "setConsolePage").mockRejectedValue(error());
    const s = await section();
    fireEvent.click(s.toggle());
    await waitFor(() => expect(s.error()).toBe(shown));
    expect([s.toggle().disabled, s.on()]).toEqual([false, "false"]);
  });

  /** The station stores what it is sent, as it writes it, but no answer arrives. */
  function answerIsLost(storedAs: ConsolePageView, thenStatus: () => void = () => undefined) {
    vi.spyOn(api, "setConsolePage").mockImplementation(async () => {
      stored = { ...stored, consolePage: storedAs };
      thenStatus();
      throw new TypeError("Failed to fetch");
    });
  }

  it("turned on but the answer was lost: shown as on, without an error", async () => {
    station(OFF);
    answerIsLost(ON);
    const s = await section();
    fireEvent.click(s.toggle());
    await waitFor(() => expect(s.on()).toBe("true"));
    await waitFor(() => expect(s.toggle().disabled).toBe(false));
    expect(s.error()).toBeNull();
  });

  it("turned off but the answer was lost: shown as off, without an error", async () => {
    station(ON);
    answerIsLost(OFF);
    const s = await section();
    fireEvent.click(s.toggle());
    s.press("關閉");
    await waitFor(() => expect([s.on(), s.toggle().disabled]).toEqual(["false", false]));
    expect([s.dialog(), s.error()]).toEqual([null, null]);
  });

  it("the save failed and the status cannot be read: says that the result is unknown, until a later status shows it was saved", async () => {
    station(ON);
    answerIsLost(OFF, () => vi.mocked(api.getChannelStatus).mockRejectedValue(new Error("down")));
    const s = await section();
    fireEvent.click(s.toggle());
    s.press("關閉");
    await waitFor(() => expect(s.error()).toBe("不確定有沒有存下來，請稍後再回來這裡確認。"));
    expect([s.dialog(), s.on()]).toEqual([null, "true"]);
    vi.mocked(api.getChannelStatus).mockImplementation(async () => structuredClone(stored));
    await act(() => refreshChannelStatus());
    expect([s.error(), s.on()]).toEqual([null, "false"]);
  });

  it("the station finishes the save only after the status was read: the error goes once the status shows it", async () => {
    station(ON);
    vi.spyOn(api, "setConsolePage").mockRejectedValue(new TypeError("Failed to fetch"));
    const s = await section();
    fireEvent.click(s.toggle());
    s.press("關閉");
    await waitFor(() => expect(s.error()).toBe("沒有存下來，請再試一次。"));
    station(OFF);
    await act(() => refreshChannelStatus());
    expect([s.on(), s.error()]).toEqual(["false", null]);
  });

  it("encryption stopped being enforced meanwhile (409): the station's new state is on screen, once, in words", async () => {
    station(OFF);
    vi.spyOn(api, "setConsolePage").mockImplementation(async () => {
      station(OFF, false);
      throw refused(409, "the console page can be turned on only while enforce mode is on: turn enforce mode on first");
    });
    const s = await section();
    fireEvent.click(s.toggle());
    await waitFor(() => expect(s.text()).toBe(TITLE + NEEDS_ENFORCE));
    expect(s.toggle().disabled).toBe(true);
  });

  it("a slow save: nothing can be pressed twice, and the dialog stays until the answer", async () => {
    station(ON);
    let answer!: (v: ConsolePageView) => void;
    const save = vi.spyOn(api, "setConsolePage").mockImplementation(() => new Promise((r) => (answer = r)));
    const s = await section();
    fireEvent.click(s.toggle());
    s.press("關閉");
    s.press("關閉");
    s.press("取消");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(s.dialog()).not.toBeNull();
    expect(s.toggle().disabled).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    stored = { ...stored, consolePage: OFF };
    await act(async () => answer(OFF));
    expect(s.dialog()).toBeNull();
    expect(s.on()).toBe("false");
  });

  it("the answer to a save is on screen even when the status cannot be read afterwards", async () => {
    station(ON);
    vi.spyOn(api, "setConsolePage").mockImplementation(async () => {
      vi.mocked(api.getChannelStatus).mockRejectedValue(new Error("down"));
      return OFF;
    });
    const s = await section();
    fireEvent.click(s.toggle());
    s.press("關閉");
    await waitFor(() => expect(s.on()).toBe("false"));
  });

  it("a status read before the save that lands after it does not stay on screen", async () => {
    station(ON);
    const s = await section();
    let answerOld!: (v: ChannelStatusView) => void;
    const old = structuredClone(stored);
    vi.mocked(api.getChannelStatus).mockImplementationOnce(() => new Promise((r) => (answerOld = r)));
    void refreshChannelStatus();
    savingWorks();
    fireEvent.click(s.toggle());
    s.press("關閉");
    await waitFor(() => expect(s.on()).toBe("false"));
    await act(async () => answerOld(old));
    await waitFor(() => expect(s.on()).toBe("false"));
  });

  it("in English", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      station(ON);
      const view = render(<I18nProvider><WebsiteSignaturePanel onBack={() => undefined} /></I18nProvider>);
      const el = await view.findByTestId("console-page");
      expect(el.textContent).toBe("Open the console from the official pageOpen OffiCraft's official pagepkyosx.github.io/OffiCraft");
      vi.spyOn(api, "setConsolePage").mockRejectedValue(new TypeError("Failed to fetch"));
      vi.mocked(api.getChannelStatus).mockRejectedValue(new Error("down"));
      fireEvent.click(view.getByRole("switch"));
      expect(view.getByRole("dialog").textContent).toBe(
        "Stop opening the console from the official page?Every browser signed in from the official page is disconnected, and nobody can sign in from the official page anymore.CancelTurn off",
      );
      fireEvent.click(view.getByRole("button", { name: "Turn off" }));
      await waitFor(() =>
        expect(view.getByTestId("console-page-error").textContent).toBe(
          "Can't tell whether the change was saved. Look here again in a moment.",
        ),
      );
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });
});

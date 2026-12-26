// 帳號安全 › 加密通道 › 從 GitHub 頁面打開控制台, on a console the station serves
// itself, through the panel that shows it.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { api } from "../api";
import { codeForStatus } from "../api/errorCodes";
import { ApiError } from "../api/errors";
import { refreshChannelStatus, resetChannelStatusForTest } from "../hooks/useChannelStatus";
import { I18nProvider } from "../i18n";
import { resetAllSharedSnapshots } from "../lib/sharedSnapshot";
import type { ServerSettingsView } from "../api/adapter";
import type { ChannelStatusView, ConsolePageView } from "../types";
import { infoHintText } from "../test/infoHint";
import { ChannelPanel } from "./ChannelPanel";

const DEFAULT_URL = "https://pkyosx.github.io/OffiCraft/";
const FORK_URL = "https://me.example.com/oc/";
const OFF: ConsolePageView = { enabled: false, url: DEFAULT_URL, defaultUrl: DEFAULT_URL };
const ON: ConsolePageView = { ...OFF, enabled: true };
const ON_FORK: ConsolePageView = { ...ON, url: FORK_URL };

let stored: ChannelStatusView;
let developerMode: boolean;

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
  resetAllSharedSnapshots();
  vi.restoreAllMocks();
  developerMode = true;
  vi.spyOn(api, "getServerSettings").mockImplementation(async () => ({ developerMode }) as ServerSettingsView);
  vi.spyOn(api, "getChannelStatus").mockImplementation(async () => structuredClone(stored));
  vi.spyOn(api, "listMembers").mockResolvedValue([]);
  vi.spyOn(api, "listMachines").mockResolvedValue([]);
});

function savingWorks() {
  return vi.spyOn(api, "setConsolePage").mockImplementation(async (enabled, url) => {
    stored = { ...stored, consolePage: { enabled, url, defaultUrl: DEFAULT_URL } };
    return stored.consolePage!;
  });
}

function refused(status: number, message: string) {
  return new ApiError(`http ${status}`, status, codeForStatus(status), message);
}

function hintsIn(el: HTMLElement) {
  return within(el).getAllByTestId("info-hint").map((icon) => infoHintText(icon.parentElement!));
}

async function section() {
  const view = render(<I18nProvider><ChannelPanel onBack={() => undefined} /></I18nProvider>);
  await view.findByTestId("channel-panel");
  await act(async () => undefined);
  const el = () => view.queryByTestId("console-page");
  return {
    el,
    text: () => el()?.textContent,
    hints: () => hintsIn(el()!),
    toggle: () => view.getByRole("switch") as HTMLButtonElement,
    on: () => view.getByRole("switch").getAttribute("aria-checked"),
    field: () => view.queryByLabelText("頁面網址") as HTMLInputElement | null,
    type: (url: string) => fireEvent.change(view.getByLabelText("頁面網址"), { target: { value: url } }),
    press: (name: string) => fireEvent.click(view.getByRole("button", { name })),
    has: (name: string) => view.queryByRole("button", { name }) !== null,
    dialog: () => view.queryByRole("dialog"),
    error: () => view.queryByTestId("console-page-error")?.textContent ?? null,
    link: () => view.getByRole("link", { name: "打開這個頁面" }),
    links: () => view.queryAllByRole("link").length,
  };
}

const TITLE = "從 GitHub 頁面打開控制台";
const SUMMARY = "這個頁面會先檢查控制台的程式是 OffiCraft 發行的，能控制 tunnel 的人換不掉它。";
const NEEDS_ENFORCE = "要先強制加密才能打開。";
const URL_HINT = "預設是 OffiCraft 官方頁面。也可以改成你自己 fork 的頁面。";
const OFF_CONFIRM =
  "關閉從 GitHub 頁面打開控制台？從這個頁面登入的瀏覽器會全部斷線。之後要再打開這個開關，並在那些瀏覽器重新輸入密碼，才能從頁面使用。直接用站台網址開啟的瀏覽器不受影響。取消關閉";
const CHANGE_CONFIRM =
  "更換頁面網址？從原本的頁面登入的瀏覽器會全部斷線，要到新的頁面重新輸入密碼才能回來。直接用站台網址開啟的瀏覽器不受影響。取消更換";

describe("the console page section of ChannelPanel", () => {
  it("a station from before the setting: no section", async () => {
    station(null);
    expect((await section()).el()).toBeNull();
  });

  it("developer mode off and the page off: no section", async () => {
    developerMode = false;
    station(OFF);
    expect((await section()).el()).toBeNull();
  });

  it("developer mode off and the page on: shown, and gone once it is turned off", async () => {
    developerMode = false;
    station(ON);
    const save = savingWorks();
    const s = await section();
    expect(s.on()).toBe("true");
    fireEvent.click(s.toggle());
    s.press("關閉");
    await waitFor(() => expect(s.el()).toBeNull());
    expect(save.mock.calls).toEqual([[false, DEFAULT_URL]]);
  });

  it("encryption not enforced: the switch is disabled and says what comes first", async () => {
    station(OFF, false);
    const s = await section();
    expect(s.text()).toBe(TITLE + NEEDS_ENFORCE);
    expect([s.toggle().disabled, s.on()]).toEqual([true, "false"]);
  });

  it("encryption not enforced although the page is stored as on: shown as off, without the address", async () => {
    station(ON, false);
    const s = await section();
    expect(s.text()).toBe(TITLE + NEEDS_ENFORCE);
    expect([s.toggle().disabled, s.on()]).toEqual([true, "false"]);
  });

  it("off: the switch and what it is for; turning it on saves the stored address without a question and shows it", async () => {
    station({ ...OFF, url: FORK_URL });
    const save = savingWorks();
    const s = await section();
    expect(s.text()).toBe(TITLE);
    expect(s.hints()).toEqual([SUMMARY]);
    expect([s.toggle().disabled, s.on()]).toEqual([false, "false"]);
    fireEvent.click(s.toggle());
    await waitFor(() => expect(s.on()).toBe("true"));
    expect(save.mock.calls).toEqual([[true, FORK_URL]]);
    expect(s.field()?.value).toBe(FORK_URL);
  });

  it("on at the default address: the address and a link that opens the page in a new tab with this station filled in; nothing to save or restore", async () => {
    station(ON);
    const s = await section();
    expect(s.text()).toBe(`${TITLE}頁面網址`);
    expect(s.hints()).toEqual([SUMMARY, URL_HINT]);
    expect(s.field()?.value).toBe(DEFAULT_URL);
    expect(s.link().getAttribute("href")).toBe(`${DEFAULT_URL}#station=${encodeURIComponent(window.location.origin)}`);
    expect(s.link().getAttribute("target")).toBe("_blank");
    expect(s.link().getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("no link beside an address that is not saved; it returns with the saved one", async () => {
    station(ON);
    const s = await section();
    s.type(FORK_URL);
    expect(s.links()).toBe(0);
    s.type(DEFAULT_URL);
    expect(s.link().getAttribute("href")).toBe(`${DEFAULT_URL}#station=${encodeURIComponent(window.location.origin)}`);
  });

  it("turning it off asks first, saying who is cut off; cancelling sends nothing", async () => {
    station(ON_FORK);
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
    expect(save.mock.calls).toEqual([[false, FORK_URL]]);
    expect(s.dialog()).toBeNull();
    expect(s.field()).toBeNull();
  });

  it("changing the address asks first, then sends it trimmed and shows what the station stored", async () => {
    station(ON);
    const save = vi.spyOn(api, "setConsolePage").mockImplementation(async () => {
      stored = { ...stored, consolePage: ON_FORK };
      return ON_FORK;
    });
    const s = await section();
    expect(s.has("儲存")).toBe(false);
    s.type(" https://me.example.com/oc ");
    s.press("儲存");
    expect(s.dialog()?.textContent).toBe(CHANGE_CONFIRM);
    expect(save).not.toHaveBeenCalled();
    s.press("更換");
    await waitFor(() => expect(s.field()?.value).toBe(FORK_URL));
    expect(save.mock.calls).toEqual([[true, "https://me.example.com/oc"]]);
    expect(s.dialog()).toBeNull();
    expect(s.has("儲存")).toBe(false);
    expect(s.link().getAttribute("href")).toBe(`${FORK_URL}#station=${encodeURIComponent(window.location.origin)}`);
  });

  it("restoring the default fills it in, to be saved like any other address", async () => {
    station(ON_FORK);
    const save = savingWorks();
    const s = await section();
    s.press("恢復預設");
    expect(s.field()?.value).toBe(DEFAULT_URL);
    expect(s.has("恢復預設")).toBe(false);
    expect(save).not.toHaveBeenCalled();
    s.press("儲存");
    s.press("更換");
    await waitFor(() => expect(s.has("儲存")).toBe(false));
    expect(save.mock.calls).toEqual([[true, DEFAULT_URL]]);
  });

  it.each(["https://me.example.com/oc", "https://me.example.com/oc/index.html", "https://ME.example.com/oc/"])(
    "the saved address written as %s is no change: nothing to save and no question",
    async (sameAddress) => {
      station(ON_FORK);
      const s = await section();
      s.type(sameAddress);
      expect(s.has("儲存")).toBe(false);
      fireEvent.submit(s.field()!.form!);
      expect(s.dialog()).toBeNull();
    },
  );

  it("turned off elsewhere while the change waits to be confirmed: nothing is sent, it stays off and says why", async () => {
    station(ON);
    const save = savingWorks();
    const s = await section();
    s.type(FORK_URL);
    s.press("儲存");
    station(OFF);
    s.press("更換");
    await waitFor(() => expect(s.error()).toBe("這個開關已經在別的地方關閉，所以網址沒有更換。"));
    expect(save).not.toHaveBeenCalled();
    expect([s.dialog(), s.toggle().disabled, s.on()]).toEqual([null, false, "false"]);
  });

  it("the status cannot be read when the change is confirmed: nothing is sent, and it says so", async () => {
    station(ON);
    const save = savingWorks();
    const s = await section();
    s.type(FORK_URL);
    s.press("儲存");
    vi.mocked(api.getChannelStatus).mockRejectedValue(new Error("down"));
    s.press("更換");
    await waitFor(() => expect(s.error()).toBe("沒有存下來，請再試一次。"));
    expect(save).not.toHaveBeenCalled();
    expect([s.dialog(), s.field()?.value]).toEqual([null, FORK_URL]);
  });

  it("an empty address cannot be saved", async () => {
    station(ON);
    const s = await section();
    s.type("  ");
    fireEvent.submit(s.field()!.form!);
    expect(s.dialog()).toBeNull();
  });

  it.each([
    [
      "an address the station refuses (422)",
      () => refused(422, "url must use https (http only for localhost and 127.0.0.1)"),
      "這個網址不能用。請輸入 https:// 開頭的完整網址，不能包含 ?、# 或帳號密碼。技術細節：url must use https (http only for localhost and 127.0.0.1)",
    ],
    ["a server error", () => refused(500, "disk full"), "沒有存下來，請再試一次。disk full"],
    ["a request that never got an answer", () => new TypeError("Failed to fetch"), "沒有存下來，請再試一次。"],
  ])("%s: says why, keeps what was typed, and typing again clears it", async (_what, error, shown) => {
    station(ON);
    vi.spyOn(api, "setConsolePage").mockRejectedValue(error());
    const s = await section();
    s.type("http://me.example.com/");
    s.press("儲存");
    s.press("更換");
    await waitFor(() => expect(s.error()).toBe(shown));
    expect(s.dialog()).toBeNull();
    expect(s.field()?.value).toBe("http://me.example.com/");
    s.type("https://me.example.com/");
    expect(s.error()).toBeNull();
  });

  it("turning it on fails: says so under the switch, which stays off", async () => {
    station(OFF);
    vi.spyOn(api, "setConsolePage").mockRejectedValue(new TypeError("Failed to fetch"));
    const s = await section();
    fireEvent.click(s.toggle());
    await waitFor(() => expect(s.error()).toBe("沒有存下來，請再試一次。"));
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

  it("address changed but the answer was lost: shown as the station stored it, without an error", async () => {
    station(ON);
    answerIsLost(ON_FORK);
    const s = await section();
    s.type("https://me.example.com/oc");
    s.press("儲存");
    s.press("更換");
    await waitFor(() => expect([s.field()?.value, s.field()?.disabled]).toEqual([FORK_URL, false]));
    expect([s.dialog(), s.error(), s.has("儲存")]).toEqual([null, null, false]);
  });

  it("the save failed and the station has another address: says that it was not saved", async () => {
    station(OFF);
    answerIsLost(ON_FORK);
    const s = await section();
    fireEvent.click(s.toggle());
    await waitFor(() => expect(s.error()).toBe("沒有存下來，請再試一次。"));
    expect([s.on(), s.field()?.value]).toEqual(["true", FORK_URL]);
  });

  it("the save failed and the status cannot be read: says that the result is unknown, until a later status shows it was saved", async () => {
    station(ON);
    answerIsLost(ON_FORK, () => vi.mocked(api.getChannelStatus).mockRejectedValue(new Error("down")));
    const s = await section();
    s.type("https://me.example.com/oc");
    s.press("儲存");
    s.press("更換");
    await waitFor(() => expect(s.error()).toBe("不確定有沒有存下來，請稍後再回來這裡確認。"));
    expect([s.dialog(), s.field()?.value]).toEqual([null, "https://me.example.com/oc"]);
    vi.mocked(api.getChannelStatus).mockImplementation(async () => structuredClone(stored));
    await act(() => refreshChannelStatus());
    expect([s.error(), s.field()?.value]).toEqual([null, FORK_URL]);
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
    expect(s.field()?.disabled).toBe(true);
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

  it("another change of the address elsewhere does not replace what is being typed", async () => {
    station(ON);
    const s = await section();
    s.type("https://half.typed");
    station(ON_FORK);
    await act(() => refreshChannelStatus());
    expect(s.field()?.value).toBe("https://half.typed");
  });

  it("in English", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      station(ON);
      vi.spyOn(api, "setConsolePage").mockRejectedValue(refused(422, "url must not have a user name or password"));
      const view = render(<I18nProvider><ChannelPanel onBack={() => undefined} /></I18nProvider>);
      const el = await view.findByTestId("console-page");
      expect(el.textContent).toBe(
        "Open the console from a GitHub pagePage address",
      );
      expect(hintsIn(el)).toEqual([
        "The page first checks that OffiCraft released the console's code, so whoever controls the tunnel can't replace it.",
        "The default is the official OffiCraft page. You can also use the page of your own fork.",
      ]);
      fireEvent.click(view.getByRole("switch"));
      expect(view.getByRole("dialog").textContent).toBe(
        "Stop opening the console from a GitHub page?Every browser that signed in from this page is disconnected. To use the page again, this switch has to be turned on again and the password entered again in each of those browsers. Browsers that open the station's own address are not affected.CancelTurn off",
      );
      fireEvent.click(view.getByRole("button", { name: "Cancel" }));
      fireEvent.change(view.getByLabelText("Page address"), { target: { value: "https://a@b.example.com/" } });
      expect(view.getByRole("button", { name: "Restore default" })).toBeTruthy();
      fireEvent.click(view.getByRole("button", { name: "Save" }));
      expect(view.getByRole("dialog").textContent).toBe(
        "Change the page address?Every browser that signed in from the current page is disconnected and has to enter the password again on the new page. Browsers that open the station's own address are not affected.CancelChange",
      );
      fireEvent.click(view.getByRole("button", { name: "Change" }));
      await waitFor(() =>
        expect(view.getByTestId("console-page-error").textContent).toBe(
          "This address can't be used. Enter a full address that starts with https://, without ?, # or a user name and password.Technical details: url must not have a user name or password",
        ),
      );
      vi.mocked(api.getChannelStatus).mockImplementation(async () => {
        station(OFF);
        return structuredClone(stored);
      });
      fireEvent.change(view.getByLabelText("Page address"), { target: { value: FORK_URL } });
      fireEvent.click(view.getByRole("button", { name: "Save" }));
      fireEvent.click(view.getByRole("button", { name: "Change" }));
      await waitFor(() =>
        expect(view.getByTestId("console-page-error").textContent).toBe(
          "This was turned off somewhere else, so the address was not changed.",
        ),
      );
      vi.mocked(api.setConsolePage).mockRejectedValue(new TypeError("Failed to fetch"));
      vi.mocked(api.getChannelStatus).mockRejectedValue(new Error("down"));
      fireEvent.click(view.getByRole("switch"));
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

// ProfileDropdown change-password (B3): the main menu owns the account
// sub-views while preferences keeps only appearance controls.
//
// T-83ef: themes are their own resource, so the seeding below writes them ONE
// AT A TIME through api.putTheme; the status line reads `themeList` (id + name).
//
// The /api/settings parameter knobs (登入有效期 / 自動換手門檻) MOVED to the
// 設定 page's 參數調整 entry (owner 2026-07-12), and theme MANAGEMENT (import /
// export / edit / delete) MOVED to 設定/主題 (T-16a1 P3b →
// ThemeSettings.test.tsx), and so did choosing one (owner 2026-11-05): the
// dropdown only names the theme on screen.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { useState } from "react";
import { act, render, fireEvent, waitFor, within } from "@testing-library/react";
import type { LoadableSeasonalWindow } from "../lib/seasonalTheme";
import { I18nProvider } from "../i18n";
import { zh } from "../i18n/locales/zh";
import { makeMessages } from "../i18n/compose";
import { ProfileDropdown } from "./ProfileDropdown";
import { infoHintText } from "../test/infoHint";
import { __resetMock, __setMockNoAppearance } from "../api/mock";
import { api } from "../api";
import type { ChannelStatusView } from "../types";
import { ChannelStatusProvider, refreshChannelStatus, resetChannelStatusForTest } from "../hooks/useChannelStatus";

const seasonalWindows = vi.hoisted(() => [] as LoadableSeasonalWindow[]);
vi.mock("../lib/seasonalTheme", () => ({ SEASONAL_WINDOWS: seasonalWindows }));
// The shipped files embed megabyte canvas images that jsdom re-parses for every
// thumbnail showing one, which pushes the schedule case toward the 5 s timeout on CI.
vi.mock("../lib/bundledBuiltinThemes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/bundledBuiltinThemes")>()),
  loadBundledBuiltinTheme: async (id: string) => ({ id, name: id, colors: {} }),
}));
import { setToken, clearToken } from "../api/auth";

const p = zh.profile;

/** The menu with its trigger, the way App mounts it: onClose really closes it. */
function MenuWithTrigger({
  ownerAvatarUrl = "",
  uploadOwnerAvatar = vi.fn(async () => {}),
  removeOwnerAvatar = vi.fn(async () => {}),
}: {
  ownerAvatarUrl?: string;
  uploadOwnerAvatar?: (file: File) => Promise<void>;
  removeOwnerAvatar?: () => Promise<void>;
}) {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button type="button" aria-haspopup="menu" onClick={() => setOpen((o) => !o)}>
        pill
      </button>
      <ProfileDropdown
        open={open}
        onClose={() => setOpen(false)}
        userName="使用者"
        setOwnerName={vi.fn()}
        ownerAvatarUrl={ownerAvatarUrl}
        uploadOwnerAvatar={uploadOwnerAvatar}
        removeOwnerAvatar={removeOwnerAvatar}
      />
    </div>
  );
}

async function openPreferences() {
  const utils = render(
    <I18nProvider>
      <MenuWithTrigger />
    </I18nProvider>
  );
  fireEvent.click(utils.getByText(p.preferences));
  await utils.findByText(p.theme);
  return utils;
}

beforeEach(() => {
  __resetMock();
  __setMockNoAppearance();
  clearToken();
  // Some cases seed oc.theme in localStorage; clear it so a
  // later test's first paint is not tinted (and stays on the zh default dict).
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.layout;
});

describe("ProfileDropdown · preferences scope", () => {
  const languageSection = (utils: ReturnType<typeof render>) =>
    utils.getByRole("button", { name: p.langZh }).closest(".profile-dd__section") as HTMLElement;
  const themeStatus = (utils: ReturnType<typeof render>) => {
    const entry = utils.getByTestId("theme-entry");
    return [
      within(entry).getByTestId("theme-entry-name").textContent,
      within(entry).queryByTestId("theme-entry-tag")?.textContent,
    ]
      .filter(Boolean)
      .join(" · ");
  };

  it("renders the theme status and language", async () => {
    const utils = await openPreferences();
    expect(utils.getByText(p.theme)).toBeTruthy();
    expect(languageSection(utils).querySelector(".profile-dd__section-label")?.textContent).toBe(p.language);
  });

  it("says in 語言's ⓘ that members follow the choice from their next start, in either language", async () => {
    const utils = await openPreferences();
    expect(infoHintText(languageSection(utils))).toBe("成員對你使用的語言也跟著換（成員下次開機生效）。");

    fireEvent.click(utils.getByRole("button", { name: p.langEn }));
    await waitFor(() =>
      expect(infoHintText(languageSection(utils))).toBe(
        "Also the language members use with you (from their next start).",
      ),
    );
  });

  it("names the selected theme in one row; the row closes the menu and opens the dialog that sets it, and closing returns focus to the menu's trigger", async () => {
    setToken("owner-token");
    await api.putTheme({
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-bg": "#101018" },
    });
    await api.patchServerSettings({ displayTheme: "midnight" });
    const utils = await openPreferences();
    await waitFor(() => expect(themeStatus(utils)).toBe("午夜藍"));

    fireEvent.click(
      utils.getByRole("button", { name: makeMessages(zh, "zh").themeEntryLabel("午夜藍") })
    );
    expect(utils.queryByRole("menu")).toBeNull();
    const dialog = utils.getByRole("dialog", { name: zh.settings.themeDialogTitle });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(dialog);
    expect(within(dialog).getByRole("switch", { name: p.seasonalTheme })).toBeTruthy();
    expect(within(dialog).getByRole("combobox", { name: zh.settings.themeBgMotion })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: zh.settings.themeRestoreDefault })).toBeTruthy();
    const select = within(dialog).getByRole("combobox", { name: zh.settings.themePick }) as HTMLSelectElement;
    expect(select.value).toBe("midnight");

    fireEvent.change(select, { target: { value: "office-light" } });
    await waitFor(async () =>
      expect((await api.getServerSettings()).displayTheme).toBe("office-light")
    );
    fireEvent.click(within(dialog).getByRole("switch", { name: zh.settings.themeSchedule }));
    await waitFor(async () =>
      expect((await api.getServerSettings()).displayThemeSchedule).toHaveLength(4)
    );
    await within(dialog).findByLabelText(`${zh.settings.themeScheduleStart} 1`);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(utils.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(utils.getByRole("button", { name: "pill" }));

    fireEvent.click(utils.getByRole("button", { name: "pill" }));
    fireEvent.click(utils.getByText(p.preferences));
    await waitFor(() => expect(themeStatus(utils)).toContain(p.themeEntryScheduled));
    fireEvent.click(utils.getByTestId("theme-entry"));
    const firstStart = async () =>
      (await within(utils.getByRole("dialog")).findByLabelText(
        `${zh.settings.themeScheduleStart} 1`
      )) as HTMLInputElement;
    fireEvent.change(await firstStart(), { target: { value: "07:15" } });
    fireEvent.click(
      within(utils.getByRole("dialog")).getByRole("button", { name: zh.settings.themeDialogClose })
    );
    expect(utils.queryByRole("dialog")).toBeNull();

    fireEvent.click(utils.getByRole("button", { name: "pill" }));
    fireEvent.click(utils.getByText(p.preferences));
    fireEvent.click(utils.getByTestId("theme-entry"));
    expect((await firstStart()).value).toBe("06:00");
  });

  it("names a built-in theme by its own identity name", async () => {
    localStorage.setItem("oc.theme", "office-light");
    const utils = await openPreferences();
    expect(themeStatus(utils)).toBe(zh.themeIdentity.officeLight);
  });

  it("while a theme schedule is on, says so and names the theme it shows now", async () => {
    await api.patchServerSettings({
      displayThemeSchedule: [
        { start: "00:00", theme: "office-light" },
        { start: "12:00", theme: "office-light" },
      ],
    });
    setToken("owner-token");
    const utils = await openPreferences();
    await waitFor(() =>
      expect(themeStatus(utils)).toBe(`${zh.themeIdentity.officeLight} · ${p.themeEntryScheduled}`)
    );
    expect(
      utils.getByRole("button", {
        name: makeMessages(zh, "zh").themeEntryLabel(zh.themeIdentity.officeLight, p.themeEntryScheduled),
      })
    ).toBeTruthy();
  });

  describe("inside a seasonal window", () => {
    afterEach(() => {
      seasonalWindows.length = 0;
      vi.useRealTimers();
    });

    it("names the seasonal theme on screen even while a theme schedule is on", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date", "setTimeout", "clearTimeout"] });
      vi.setSystemTime(new Date(2030, 9, 28, 12, 0));
      seasonalWindows.push({
        id: "harvest",
        start: new Date(2030, 9, 24, 0, 0),
        end: new Date(2030, 10, 1, 0, 0),
        load: () => Promise.resolve({ id: "harvest", name: "豐收", colors: { "--color-bg": "#15101f" } }),
      });
      await api.patchServerSettings({
        displayThemeSchedule: [
          { start: "00:00", theme: "office-light" },
          { start: "12:00", theme: "office" },
        ],
      });
      setToken("owner-token");
      const utils = await openPreferences();
      await waitFor(() => expect(themeStatus(utils)).toBe(`豐收 · ${p.themeEntrySeasonal}`));
    });
  });

  it("offers the 版面 segmented control and flips the layout both ways (T-756f)", async () => {
    const utils = await openPreferences();
    expect(utils.getByText(p.layout)).toBeTruthy();
    // Narrow is the default, so nothing is applied to <html> yet.
    expect(document.documentElement.hasAttribute("data-layout")).toBe(false);

    fireEvent.click(utils.getByText(p.layoutWide));
    expect(document.documentElement.dataset.layout).toBe("wide");

    fireEvent.click(utils.getByText(p.layoutNarrow));
    expect(document.documentElement.hasAttribute("data-layout")).toBe(false);
  });
});

describe("ProfileDropdown · channel encryption", () => {
  beforeEach(() => resetChannelStatusForTest());
  afterEach(() => {
    resetChannelStatusForTest();
    vi.restoreAllMocks();
  });

  function renderWithStatus(language: "zh" | "en" = "zh") {
    localStorage.setItem("oc.language", language);
    return render(
      <I18nProvider>
        <ChannelStatusProvider>
          <ProfileDropdown open onClose={vi.fn()} userName="使用者" setOwnerName={vi.fn()} ownerAvatarUrl="" uploadOwnerAvatar={vi.fn()} removeOwnerAvatar={vi.fn()} />
        </ChannelStatusProvider>
      </I18nProvider>,
    );
  }
  /** The row's drawn text and the state a screen reader reads after its name. */
  const row = (utils: ReturnType<typeof render>, name = "通道加密") => {
    const el = utils.getByRole("button", { name });
    const describedBy = el.getAttribute("aria-describedby");
    return [el.textContent, describedBy && document.getElementById(describedBy)!.textContent];
  };
  const STATUS: ChannelStatusView = {
    enforce: false, channelAvailable: true, migrationComplete: true, unmigratedMachines: [], unmigratedMembers: [], machines: {}, legacyMemberIds: [], autoEnforcePending: false,
  };
  const OFF = { channelAvailable: false, migrationComplete: false };

  it.each([
    ["zh", "通道加密", { enforce: true }, "已強制加密", "set-badge set-badge--on"],
    ["zh", "通道加密", { enforce: false }, "尚未強制加密", "set-badge set-badge--blocked"],
    ["zh", "通道加密", OFF, "沒有啟用", "set-badge"],
    ["en", "Channel encryption", { enforce: true }, "Encryption enforced", "set-badge set-badge--on"],
    ["en", "Channel encryption", { enforce: false }, "Not enforced", "set-badge set-badge--blocked"],
    ["en", "Channel encryption", OFF, "Disabled", "set-badge"],
  ] as const)("in %s, %s with %o is tagged %s in the menu and on its page", async (language, title, status, text, look) => {
    vi.spyOn(api, "getChannelStatus").mockResolvedValue({ ...STATUS, ...status });
    const utils = renderWithStatus(language);
    await waitFor(() => expect(row(utils, title)).toEqual([`${title}${text}`, text]));
    expect(utils.getByTestId("channel-state").className).toBe(look);

    fireEvent.click(utils.getByTestId("profile-channel-row"));
    expect(await utils.findByTestId("channel-panel")).toBeTruthy();
    const onPage = within(utils.getByTestId("channel-head")).getByTestId("channel-state");
    expect([onPage.textContent, onPage.className]).toEqual([text, look]);
  });

  it("before the first read has answered, the row is its title alone", async () => {
    const read = vi.spyOn(api, "getChannelStatus").mockReturnValue(new Promise(() => {}));
    const utils = renderWithStatus();
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(row(utils)).toEqual(["通道加密", null]);
  });

  it.each([
    ["zh", "通道加密", "讀取失敗"],
    ["en", "Channel encryption", "Could not load"],
  ] as const)("in %s, a status that cannot be read says so in muted text, until a read succeeds, and again when a later one fails", async (language, title, text) => {
    const read = vi.spyOn(api, "getChannelStatus").mockRejectedValue(new Error("down"));
    const utils = renderWithStatus(language);
    await waitFor(() => expect(row(utils, title)).toEqual([`${title}${text}`, text]));
    expect(utils.getByText(text).className).toBe("profile-dd__row-sub");

    read.mockResolvedValue({ ...STATUS, enforce: true });
    await act(() => refreshChannelStatus());
    expect(utils.getByTestId("channel-state").className).toBe("set-badge set-badge--on");

    read.mockRejectedValue(new Error("down"));
    await act(() => refreshChannelStatus());
    expect(row(utils, title)).toEqual([`${title}${text}`, text]);
    expect(utils.getByText(text).className).toBe("profile-dd__row-sub");
  });

  it("the row opens the channel's page, whose Back returns to the first level", async () => {
    const utils = renderWithStatus();
    fireEvent.click(utils.getByTestId("profile-channel-row"));
    expect(await utils.findByTestId("channel-panel")).toBeTruthy();
    const back = utils.container.querySelector<HTMLElement>(".profile-dd__back")!;
    expect(utils.getByRole("button", { name: "通道加密" })).toBe(back);
    fireEvent.click(back);
    expect(utils.container.querySelector(".profile-dd__back")).toBeNull();
    expect(utils.getByText("偏好設定")).toBeTruthy();
  });
});

describe("ProfileDropdown · change password", () => {
  it("changes the password through the seam and confirms inline", async () => {
    const utils = render(
      <I18nProvider><ProfileDropdown open onClose={vi.fn()} userName="使用者" setOwnerName={vi.fn()} ownerAvatarUrl="" uploadOwnerAvatar={vi.fn()} removeOwnerAvatar={vi.fn()} /></I18nProvider>,
    );
    fireEvent.click(utils.getByText(p.accountSecurity));
    fireEvent.click(utils.getByText(p.changePassword));
    fireEvent.change(utils.getByLabelText(p.currentPasswordPlaceholder), {
      target: { value: "mock-password" },
    });
    fireEvent.change(utils.getByLabelText(p.newPasswordPlaceholder), {
      target: { value: "next-password" },
    });
    fireEvent.change(utils.getByLabelText(p.confirmPasswordPlaceholder), {
      target: { value: "next-password" },
    });
    fireEvent.click(utils.getByText(p.save));
    await utils.findByText(p.pwdChanged);
    // The mock credential really rotated: the old current password now fails.
    await expect(api.changePassword("mock-password", "another-pass-1")).rejects.toThrow();
    await expect(api.changePassword("next-password", "another-pass-1")).resolves.toBeUndefined();
  });

  it("keeps a wrong current password an inline error (no logout bounce)", async () => {
    const utils = render(
      <I18nProvider><ProfileDropdown open onClose={vi.fn()} userName="使用者" setOwnerName={vi.fn()} ownerAvatarUrl="" uploadOwnerAvatar={vi.fn()} removeOwnerAvatar={vi.fn()} /></I18nProvider>,
    );
    fireEvent.click(utils.getByText(p.accountSecurity));
    fireEvent.click(utils.getByText(p.changePassword));
    fireEvent.change(utils.getByLabelText(p.currentPasswordPlaceholder), {
      target: { value: "wrong-password" },
    });
    fireEvent.change(utils.getByLabelText(p.newPasswordPlaceholder), {
      target: { value: "next-password" },
    });
    fireEvent.change(utils.getByLabelText(p.confirmPasswordPlaceholder), {
      target: { value: "next-password" },
    });
    fireEvent.click(utils.getByText(p.save));
    await utils.findByText(p.pwdErrorCurrent);
  });

  it("rejects a short or mismatched new password locally", async () => {
    const utils = render(
      <I18nProvider><ProfileDropdown open onClose={vi.fn()} userName="使用者" setOwnerName={vi.fn()} ownerAvatarUrl="" uploadOwnerAvatar={vi.fn()} removeOwnerAvatar={vi.fn()} /></I18nProvider>,
    );
    fireEvent.click(utils.getByText(p.accountSecurity));
    fireEvent.click(utils.getByText(p.changePassword));
    fireEvent.change(utils.getByLabelText(p.currentPasswordPlaceholder), {
      target: { value: "mock-password" },
    });
    fireEvent.change(utils.getByLabelText(p.newPasswordPlaceholder), {
      target: { value: "short" },
    });
    fireEvent.change(utils.getByLabelText(p.confirmPasswordPlaceholder), {
      target: { value: "short" },
    });
    fireEvent.click(utils.getByText(p.save));
    await utils.findByText(p.pwdErrorTooShort);

    fireEvent.change(utils.getByLabelText(p.newPasswordPlaceholder), {
      target: { value: "long-enough-pass" },
    });
    fireEvent.change(utils.getByLabelText(p.confirmPasswordPlaceholder), {
      target: { value: "different-pass" },
    });
    fireEvent.click(utils.getByText(p.save));
    await utils.findByText(p.pwdErrorMismatch);
  });
});

describe("ProfileDropdown · notification email", () => {
  it("enables Save only for unsaved edits and disables it again after saving", async () => {
    const utils = render(
      <I18nProvider><ProfileDropdown open onClose={vi.fn()} userName="使用者" setOwnerName={vi.fn()} ownerAvatarUrl="" uploadOwnerAvatar={vi.fn()} removeOwnerAvatar={vi.fn()} /></I18nProvider>,
    );
    fireEvent.click(utils.getByText(p.pushContactEmail));
    const input = await utils.findByLabelText(p.pushContactEmail);
    const save = utils.getByRole("button", { name: p.save });
    expect((save as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(input, { target: { value: "push@example.com" } });
    expect((save as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(save);
    await vi.waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(true));
  });
});

describe("ProfileDropdown · avatar", () => {
  const renderMenu = (props: Parameters<typeof MenuWithTrigger>[0]) =>
    render(
      <I18nProvider>
        <MenuWithTrigger {...props} />
      </I18nProvider>,
    );

  const openAvatarDialog = (utils: ReturnType<typeof render>) => {
    fireEvent.click(utils.getByRole("button", { name: zh.mp.avatarsOpen }));
    return utils.getByRole("dialog", { name: zh.mp.avatarsTitle });
  };

  it("the header avatar wears the personal image, else the person glyph, and is the member editor's 設定頭像 button wrapping only the picture", () => {
    const withImage = renderMenu({ ownerAvatarUrl: "blob:owner-face" });
    const button = withImage.getByRole("button", { name: zh.mp.avatarsOpen });
    expect(button.className).toContain("avatar-settings__open");
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(button.getAttribute("data-hint")).toBe(zh.mp.avatarsOpen);
    expect(Array.from(button.children).map((c) => c.className)).toEqual(["avatar"]);
    expect(button.querySelector("img.avatar__img")?.getAttribute("src")).toBe("blob:owner-face");
    withImage.unmount();

    const without = renderMenu({});
    const glyphButton = without.getByRole("button", { name: zh.mp.avatarsOpen });
    expect(glyphButton.querySelector("img")).toBeNull();
    expect(glyphButton.querySelector("svg.avatar__glyph")).not.toBeNull();
  });

  it("clicking the avatar closes the menu and opens the 頭像 dialog with the one default slot; closing it returns focus to the menu's trigger", () => {
    const utils = renderMenu({ ownerAvatarUrl: "blob:owner-face" });
    const dialog = openAvatarDialog(utils);

    expect(utils.queryByRole("menu")).toBeNull();
    expect(dialog.contains(document.activeElement)).toBe(true);
    const slot = within(dialog).getByRole("group", { name: zh.mp.avatarSlotDefault });
    expect(slot.querySelector("img.avatar__img")?.getAttribute("src")).toBe("blob:owner-face");
    expect(
      Array.from(dialog.querySelectorAll(".avatar-editor__slot button")).map((b) => b.textContent),
    ).toEqual([zh.mp.avatarSlotReplace, zh.mp.avatarSlotRemove]);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(utils.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(utils.getByRole("button", { name: "pill" }));
  });

  it("a file picked in the dialog is uploaded as the owner's avatar, and its remove removes it", async () => {
    const upload = vi.fn(async () => {});
    const remove = vi.fn(async () => {});
    const utils = renderMenu({ ownerAvatarUrl: "blob:owner-face", uploadOwnerAvatar: upload, removeOwnerAvatar: remove });
    const dialog = openAvatarDialog(utils);
    const file = new File(["png"], "me.png", { type: "image/png" });

    fireEvent.change(within(dialog).getByLabelText(zh.mp.avatarUpload), { target: { files: [file] } });
    await waitFor(() => expect(upload).toHaveBeenCalledWith(file));

    fireEvent.click(within(dialog).getByRole("button", { name: zh.mp.avatarSlotRemove }));
    await waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
  });

  it("an upload the server refuses shows the member editor's save error in the dialog", async () => {
    const utils = renderMenu({ uploadOwnerAvatar: vi.fn(async () => Promise.reject(new Error("413"))) });
    const dialog = openAvatarDialog(utils);

    fireEvent.change(within(dialog).getByLabelText(zh.mp.avatarUpload), {
      target: { files: [new File(["png"], "me.png", { type: "image/png" })] },
    });

    expect((await within(dialog).findByRole("alert")).textContent).toBe(zh.mp.avatarSaveError);
  });
});

describe("ProfileDropdown · menu levels", () => {
  function renderMenu(language: "zh" | "en" = "zh") {
    localStorage.setItem("oc.language", language);
    return render(
      <I18nProvider><ProfileDropdown open onClose={vi.fn()} userName="使用者" setOwnerName={vi.fn()} ownerAvatarUrl="" uploadOwnerAvatar={vi.fn()} removeOwnerAvatar={vi.fn()} /></I18nProvider>,
    );
  }
  const rowTexts = (root: HTMLElement) =>
    Array.from(root.querySelectorAll<HTMLElement>(".profile-dd__row")).map((r) => [
      visibleText(r),
      r.querySelector('[data-testid="info-hint"]') ? infoHintText(r) : "",
    ]);
  const visibleText = (el: HTMLElement) => {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("[hidden]").forEach((h) => h.remove());
    return copy.textContent;
  };
  const backText = (root: HTMLElement) => root.querySelector(".profile-dd__back")?.textContent;

  it("the first level holds preferences, notification email, account security and channel encryption", () => {
    const utils = renderMenu();
    expect(rowTexts(utils.container)).toEqual([
      ["偏好設定", ""],
      ["通知信箱", "必須填寫此信箱才能寄送通知；此信箱會提供給瀏覽器的推播服務，請使用可公開的信箱。"],
      ["帳號安全", ""],
      ["通道加密", ""],
      ["登出", ""],
    ]);
    expect(utils.getByRole("button", { name: "偏好設定", description: "" })).toBeTruthy();
    expect(
      utils.getByRole("button", {
        name: "通知信箱",
        description: "必須填寫此信箱才能寄送通知；此信箱會提供給瀏覽器的推播服務，請使用可公開的信箱。",
      }),
    ).toBeTruthy();
    expect(utils.getByRole("button", { name: "帳號安全", description: "" })).toBeTruthy();
    const channel = utils.getByRole("button", { name: "通道加密", description: "" });
    expect(
      channel.querySelector(
        'svg path[d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"]',
      ),
    ).not.toBeNull();
    expect(utils.queryByRole("img", { name: "關於 偏好設定" })).toBeNull();
  });

  it("tapping a row's ⓘ pins its explanation and does not open the row", () => {
    const utils = renderMenu();
    const icon = within(utils.getByRole("button", { name: "通知信箱" })).getByTestId("info-hint");
    fireEvent.click(icon);
    expect(utils.getByRole("tooltip").textContent).toBe("必須填寫此信箱才能寄送通知；此信箱會提供給瀏覽器的推播服務，請使用可公開的信箱。");
    expect(backText(utils.container)).toBeUndefined();
    expect(utils.getByText("帳號安全")).toBeTruthy();
  });

  it("the notification email row and field explain the address requirement and sharing in both languages", () => {
    const cases = [
      {
        language: "zh" as const,
        label: "通知信箱",
        explanation: "必須填寫此信箱才能寄送通知；此信箱會提供給瀏覽器的推播服務，請使用可公開的信箱。",
      },
      {
        language: "en" as const,
        label: "Notification email",
        explanation: "A notification email is required to send notifications. The address is shared with the browser's push service, so use one that can be public.",
      },
    ];

    for (const { language, label, explanation } of cases) {
      const utils = renderMenu(language);
      const row = utils.getByRole("button", { name: label, description: explanation });
      fireEvent.click(within(row).getByTestId("info-hint"));
      expect(utils.getByRole("tooltip").textContent).toBe(explanation);

      fireEvent.click(row);
      const input = utils.getByRole("textbox", { name: label });
      const form = input.closest("form") as HTMLElement;
      const fieldLabel = form.querySelector("label") as HTMLElement;
      expect(infoHintText(fieldLabel)).toBe(explanation);
      expect(fieldLabel.nextElementSibling).toBe(input);
      utils.unmount();
    }
  });

  it("account security opens a sub-list of password, two-step verification and passkeys", () => {
    const utils = renderMenu();
    fireEvent.click(utils.getByText("帳號安全"));
    expect(backText(utils.container)).toBe("帳號安全");
    expect(rowTexts(utils.container)).toEqual([
      ["修改密碼", ""],
      ["兩步驟驗證", ""],
      ["通行密鑰", ""],
    ]);
  });

  it("each security screen's Back returns to the sub-list, and the sub-list's Back to the first level", async () => {
    const utils = renderMenu();
    fireEvent.click(utils.getByText("帳號安全"));
    for (const entry of ["修改密碼", "兩步驟驗證", "通行密鑰"]) {
      fireEvent.click(utils.getByText(entry));
      expect(backText(utils.container)).toBe(entry);
      fireEvent.click(utils.container.querySelector(".profile-dd__back")!);
      expect(backText(utils.container)).toBe("帳號安全");
    }
    fireEvent.click(utils.container.querySelector(".profile-dd__back")!);
    expect(backText(utils.container)).toBeUndefined();
    expect(utils.getByText("偏好設定")).toBeTruthy();
    await utils.findByText("帳號安全");
  });
});

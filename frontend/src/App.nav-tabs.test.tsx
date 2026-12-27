// 主導覽分頁 — the tab strip itself.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { __resetHashRouteForTests } from "./lib/hashRoute";
import { render, fireEvent, screen, waitFor, act } from "@testing-library/react";
import { I18nProvider, useI18n } from "./i18n";
import { zh } from "./i18n/locales/zh";
import { mockApi, __resetMock, __setMockNoAppearance } from "./api/mock";
import { TOKEN_KEY } from "./api/auth";

// Count hooks + heavy page bodies are irrelevant to the tab strip — stub them
// so App mounts without touching the api layer (same seam as the sibling App
// tests).
vi.mock("./hooks/useChatUnread", () => ({ useChatUnread: () => 0 }));
vi.mock("./hooks/useReplyCardCount", () => ({ useReplyCardCount: () => 0 }));
vi.mock("./hooks/useTaskCount", () => ({ useTaskCount: () => 0 }));
vi.mock("./components/OfficePage", () => ({ OfficePage: () => null }));
vi.mock("./components/RepliesPage", () => ({ RepliesPage: () => null }));
vi.mock("./components/TasksPage", () => ({ TasksPage: () => null }));
vi.mock("./components/MonitorPage", () => ({ MonitorPage: () => null }));
vi.mock("./components/SettingsPage", () => ({
  SettingsPage: () => <div data-testid="settings-page" />,
}));

import App from "./App";

const SECRETS_IMG =
  "data:image/png;base64," +
  btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1));

let ctx = null as unknown as ReturnType<typeof useI18n>;
function Capture() {
  ctx = useI18n();
  return null;
}

function renderApp() {
  return render(
    <I18nProvider>
      <Capture />
      <App />
    </I18nProvider>,
  );
}

function tabLabels(): string[] {
  return Array.from(document.querySelectorAll(".nav-tabs .nav-tab")).map((el) =>
    (el.querySelector(":scope > span:not(.nav-tab__badge):not(.nav-tab__icon-wrap)")?.textContent ?? "").trim(),
  );
}

describe("主導覽分頁", () => {
  afterEach(() => {
    __resetHashRouteForTests();
  });

  beforeEach(() => {
    history.replaceState(null, "", window.location.pathname);
    localStorage.clear();
    __resetMock();
    __setMockNoAppearance();
  });

  it("shows the active theme's secrets image in App's secrets tab", async () => {
    localStorage.setItem(TOKEN_KEY, "live-owner-token");
    await mockApi.putTheme({
      id: "secrets-icon",
      name: "密鑰圖示測試",
      colors: { "--color-bg": "#101018" },
      navIcons: { secrets: SECRETS_IMG },
    });
    renderApp();
    act(() => ctx.setTheme("secrets-icon"));
    await waitFor(() => expect(ctx.activeThemeBundle?.id).toBe("secrets-icon"));

    const tab = screen.getByText(zh.nav.secrets).closest(".nav-tab");
    expect(tab?.querySelector("img.nav-tab__icon-img")?.getAttribute("src")).toBe(
      SECRETS_IMG,
    );
    expect(tab?.querySelector("svg")).toBeNull();
  });

  it("under a custom theme with its own Owner picture, the top bar still draws the OffiCraft wordmark, the account button wears that picture at 20px, and the wordmark returns to 辦公室", async () => {
    localStorage.setItem(TOKEN_KEY, "live-owner-token");
    await mockApi.putTheme({
      id: "branded",
      name: "自訂",
      colors: { "--color-bg": "#101018" },
      avatars: { owner: SECRETS_IMG },
    });
    history.replaceState(null, "", window.location.pathname + "#secrets");
    renderApp();
    act(() => ctx.setTheme("branded"));
    await waitFor(() => expect(ctx.activeThemeBundle?.id).toBe("branded"));

    const home = screen.getByRole("button", { name: "OffiCraft" });
    expect(Array.from(document.querySelector(".topbar__brand")?.children ?? [])).toEqual([home]);
    expect(home.dataset.hint).toBe("回首頁");
    expect(Array.from(home.children, (el) => el.tagName)).toEqual(["svg"]);
    const picture = document.querySelector(".profile-pill__avatar > .avatar > img.avatar__img");
    expect(picture?.getAttribute("src")).toBe(SECRETS_IMG);
    expect([picture?.getAttribute("width"), picture?.getAttribute("height")]).toEqual(["20", "20"]);

    fireEvent.click(home);
    expect(document.querySelector(".nav-tabs .nav-tab--active")?.textContent).toBe("辦公室");
  });

  it("the account button follows a theme switch: the line icon under a theme without an Owner picture, the picture under one with it, and the line icon again after switching away", async () => {
    localStorage.setItem(TOKEN_KEY, "live-owner-token");
    await mockApi.putTheme({ id: "plain", name: "無頭像", colors: { "--color-bg": "#101018" }, avatars: { staff: SECRETS_IMG } });
    await mockApi.putTheme({ id: "ceo", name: "CEO", colors: { "--color-bg": "#101018" }, avatars: { owner: SECRETS_IMG } });
    renderApp();
    const account = () => Array.from(document.querySelector(".profile-pill__avatar")?.children ?? []);
    const isLineIcon = () => {
      const [only, ...rest] = account();
      return rest.length === 0 && only?.tagName === "svg" && only.getAttribute("stroke") === "currentColor";
    };

    expect(isLineIcon()).toBe(true);
    act(() => ctx.setTheme("plain"));
    await waitFor(() => expect(ctx.activeThemeBundle?.id).toBe("plain"));
    expect(isLineIcon()).toBe(true);

    act(() => ctx.setTheme("ceo"));
    await waitFor(() =>
      expect(account()[0]?.querySelector("img.avatar__img")?.getAttribute("src")).toBe(SECRETS_IMG),
    );

    act(() => ctx.setTheme("plain"));
    await waitFor(() => expect(isLineIcon()).toBe(true));
  });

  it("the account button and the account menu's header wear the owner's personal avatar over the theme's Owner picture, following another tab's upload and removal live", async () => {
    let n = 0;
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = vi.fn(() => `blob:owner-${++n}`);
    URL.revokeObjectURL = vi.fn();
    try {
      localStorage.setItem(TOKEN_KEY, "live-owner-token");
      await mockApi.putTheme({ id: "ceo", name: "CEO", colors: { "--color-bg": "#101018" }, avatars: { owner: SECRETS_IMG } });
      renderApp();
      act(() => ctx.setTheme("ceo"));
      const pill = () => document.querySelector(".profile-pill__avatar img.avatar__img")?.getAttribute("src");
      const header = () =>
        screen.getByRole("button", { name: zh.mp.avatarsOpen }).querySelector("img.avatar__img")?.getAttribute("src");
      await waitFor(() => expect(pill()).toBe(SECRETS_IMG));
      fireEvent.click(document.querySelector(".profile-pill")!);
      expect(header()).toBe(SECRETS_IMG);

      await act(() => mockApi.updateOwnerAvatar(new File(["png"], "me.png", { type: "image/png" })));

      await waitFor(() => expect(pill()).toBe("blob:owner-1"));
      expect(header()).toBe("blob:owner-1");

      await act(() => mockApi.removeOwnerAvatar());

      await waitFor(() => expect(pill()).toBe(SECRETS_IMG));
      expect(header()).toBe(SECRETS_IMG);
    } finally {
      URL.createObjectURL = createObjectURL;
      URL.revokeObjectURL = revokeObjectURL;
    }
  });

  it("the nav row is 辦公室 / 請示 / 任務 / 密鑰 / 收藏 / 傳承 / 監控, in that order", () => {
    renderApp();
    expect(tabLabels()).toEqual([
      "辦公室",
      "請示",
      "任務",
      "密鑰",
      "收藏",
      "傳承",
      "監控",
    ]);
  });

  it.each(["#settings/guide/why", "#guide/why"])(
    "%s opens Settings with the gear active and no nav tab active",
    (hash) => {
      history.replaceState(null, "", window.location.pathname + hash);
      renderApp();
      expect(screen.getByTestId("settings-page")).toBeTruthy();
      expect(screen.getByLabelText("settings").className).toContain(
        "icon-btn--active",
      );
      expect(document.querySelector(".nav-tabs .nav-tab--active")).toBeNull();
    },
  );

  it("a #shared-docs/<id> deep link opens that shared doc under the 收藏 tab", async () => {
    history.replaceState(null, "", window.location.pathname + "#shared-docs/sd-3f9a2c71b0e4");
    renderApp();
    expect((await screen.findByTestId("shared-doc-title")).textContent).toBe("Review Rule");
    const active = document.querySelector(".nav-tabs .nav-tab--active");
    expect(active?.textContent).toBe(zh.nav.sharedDocs);
  });

  it("selecting 收藏 routes to #shared-docs and mounts the list", async () => {
    renderApp();
    fireEvent.click(screen.getByText(zh.nav.sharedDocs));
    expect(window.location.hash).toBe("#shared-docs");
    expect(await screen.findByTestId("shared-docs-page")).toBeTruthy();
  });

  it("a #secrets deep link opens the Secret page and marks its tab active", async () => {
    history.replaceState(null, "", window.location.pathname + "#secrets");
    renderApp();
    expect(await screen.findByTestId("secrets-page")).toBeTruthy();
    const active = document.querySelector(".nav-tabs .nav-tab--active");
    expect(active?.textContent).toBe(zh.nav.secrets);
  });

  it("a #lore deep link opens the Lore directory, and Mira's section page opens to the owner's scope menu on each entry", async () => {
    history.replaceState(null, "", window.location.pathname + "#lore");
    renderApp();
    const staff = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-testid="lore-group-heading-staff"]');
      if (!el) throw new Error("no 正職成員 heading yet");
      return el;
    });
    expect(staff.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(staff);
    fireEvent.click(
      await waitFor(() => {
        const el = document.querySelector<HTMLElement>(
          '[data-testid="lore-target"][data-section="agent:mira"]',
        );
        if (!el) throw new Error("no directory row for Mira yet");
        return el;
      }),
    );
    const action = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(
        '[data-testid="lore-row"][data-entry-id="L-2"] button[data-testid="lore-scope-name"]',
      );
      if (!el) throw new Error("L-2's scope tag is not a menu trigger yet");
      return el;
    });
    expect(window.location.hash).toBe("#lore/agent/mira");
    expect(action.textContent).toBe("Mira");

    fireEvent.click(action);
    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-testid="lore-row"][data-entry-id="L-2"] [data-testid="lore-scope-options"]',
        )?.textContent,
      ).toBe("適用範圍建立者：Mira預設所有人"),
    );
  });
});

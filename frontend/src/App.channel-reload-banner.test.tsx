// A tab the worker does not control holds every request once another tab joins
// the encrypted channel; with unsent text it does not reload, and this banner
// is the only thing on screen that says why nothing goes out.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import { I18nProvider } from "./i18n";
import { en } from "./i18n/locales/en";
import { zh } from "./i18n/locales/zh";

vi.mock("./hooks/useChatUnread", () => ({ useChatUnread: () => 0 }));
vi.mock("./hooks/useReplyCardCount", () => ({ useReplyCardCount: () => 0 }));
vi.mock("./hooks/useTaskCount", () => ({ useTaskCount: () => 0 }));
vi.mock("./components/OfficePage", () => ({ OfficePage: () => null }));
vi.mock("./components/RepliesPage", () => ({ RepliesPage: () => null }));
vi.mock("./components/TasksPage", () => ({ TasksPage: () => null }));
vi.mock("./components/MonitorPage", () => ({ MonitorPage: () => null }));
vi.mock("./components/SettingsPage", () => ({ SettingsPage: () => null }));
vi.mock("./components/UserGuidePage", () => ({ GuidePage: () => null }));

const reloadNeeded = vi.hoisted(() => ({ value: false }));
vi.mock("./channel/browserChannel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./channel/browserChannel")>()),
  reloadForChannelNeeded: () => reloadNeeded.value,
}));

import App from "./App";

function renderApp() {
  return render(
    <I18nProvider>
      <App />
    </I18nProvider>,
  );
}

function banner(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>(
    `[role="status"][aria-label="${zh.channel.reloadBannerAria}"], [role="status"][aria-label="${en.channel.reloadBannerAria}"]`,
  );
}

describe("App · the banner asking for a reload after another tab joined the channel", () => {
  beforeEach(() => {
    history.replaceState(null, "", window.location.pathname);
  });

  it("shows above the tabs while this page waits for that reload", () => {
    reloadNeeded.value = true;
    const { container } = renderApp();
    const bar = banner(container);
    expect(bar, "the banner rendered").not.toBe(null);
    expect([zh.channel.reloadBannerBody, en.channel.reloadBannerBody]).toContain(
      bar?.querySelector(".status-banner__body")?.textContent,
    );
    expect(bar?.parentElement?.className).toBe("app__notices");
  });

  it("shows nothing otherwise", () => {
    reloadNeeded.value = false;
    const { container } = renderApp();
    expect(banner(container)).toBe(null);
  });
});

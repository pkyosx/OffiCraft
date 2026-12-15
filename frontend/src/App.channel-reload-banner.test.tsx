// A tab the worker does not control holds every request once another tab joins
// the encrypted channel; with unsent text it does not reload, and this banner
// is the only thing on screen that says why nothing goes out.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import { I18nProvider } from "./i18n";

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
  channelReloadReason: () => (reloadNeeded.value ? "joined-elsewhere" : null),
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
    '[role="status"][aria-label="加密通道狀態"], [role="status"][aria-label="Encrypted channel status"]',
  );
}

describe("App · the banner asking for a reload after another tab joined the channel", () => {
  beforeEach(() => {
    history.replaceState(null, "", window.location.pathname);
    localStorage.removeItem("oc.language");
  });

  it.each([
    [
      "zh",
      {
        title: "這一頁要重新載入",
        body: "這個瀏覽器剛在另一個分頁加入加密通道。這一頁在重新載入前不會送出任何操作；還沒送出的內容會在重新載入時消失，請先複製起來，再按「重新載入」。",
        button: "重新載入",
      },
    ],
    [
      "en",
      {
        title: "This page needs to reload",
        body: 'This browser just joined the encrypted channel in another tab. Nothing you do on this page is sent until it reloads; anything not yet sent is lost when it reloads, so copy it first, then press "Reload".',
        button: "Reload",
      },
    ],
  ])("shows above the tabs while this page waits for that reload (%s)", (language, want) => {
    localStorage.setItem("oc.language", language);
    reloadNeeded.value = true;
    const { container } = renderApp();
    const bar = banner(container);
    expect({
      title: bar?.querySelector(".status-banner__title")?.textContent,
      body: bar?.querySelector(".status-banner__body")?.textContent,
      button: bar?.querySelector("button")?.textContent,
      notices: bar?.parentElement?.className,
    }).toEqual({ ...want, notices: "app__notices" });
  });

  it("shows nothing otherwise", () => {
    reloadNeeded.value = false;
    const { container } = renderApp();
    expect(banner(container)).toBe(null);
  });
});

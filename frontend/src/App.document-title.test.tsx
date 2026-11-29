import { describe, it, expect, beforeEach, vi } from "vitest";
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

import App from "./App";

describe("App", () => {
  beforeEach(() => {
    window.location.hash = "";
    document.title = "";
  });

  it("sets the browser tab title to OffiCraft", () => {
    render(
      <I18nProvider>
        <App />
      </I18nProvider>
    );
    expect(document.title).toBe("OffiCraft");
  });
});

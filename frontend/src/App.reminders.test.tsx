import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "./i18n";
import { zh } from "./i18n/locales/zh";
import { mockApi, __resetMock } from "./api/mock";
import { useRemindersContext } from "./hooks/useReminders";

function RemindersProbe({ testId }: { testId: string }) {
  return <pre data-testid={testId}>{useRemindersContext()?.reminders?.map((r) => r.body).join(",")}</pre>;
}

vi.mock("./hooks/useChatUnread", () => ({ useChatUnread: () => 0 }));
vi.mock("./hooks/useReplyCardCount", () => ({ useReplyCardCount: () => 0 }));
vi.mock("./hooks/useTaskCount", () => ({ useTaskCount: () => 0 }));
vi.mock("./components/OfficePage", () => ({ OfficePage: () => <RemindersProbe testId="office" /> }));
vi.mock("./components/RepliesPage", () => ({ RepliesPage: () => null }));
vi.mock("./components/TasksPage", () => ({ TasksPage: () => <RemindersProbe testId="tasks" /> }));
vi.mock("./components/MonitorPage", () => ({ MonitorPage: () => null }));
vi.mock("./components/SettingsPage", () => ({ SettingsPage: () => null }));
vi.mock("./components/UserGuidePage", () => ({ GuidePage: () => null }));

import App from "./App";

describe("App", () => {
  beforeEach(() => {
    history.replaceState(null, "", window.location.pathname);
    localStorage.clear();
    __resetMock();
    vi.restoreAllMocks();
  });

  it("gives the office and 任務 pages the same reminders, and a new one shows without a reload", async () => {
    await mockApi.createReminder({ memberId: "mira", body: "late", remindTs: 4102444801 });
    render(
      <I18nProvider>
        <App />
      </I18nProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("office").textContent).toBe("late"));
    await mockApi.createReminder({ taskId: "T-1", body: "early", remindTs: 4102444800 });
    await waitFor(() => expect(screen.getByTestId("office").textContent).toBe("early,late"));
    fireEvent.click(screen.getByText(zh.nav.tasks));
    expect((await screen.findByTestId("tasks")).textContent).toBe("early,late");
  });
});

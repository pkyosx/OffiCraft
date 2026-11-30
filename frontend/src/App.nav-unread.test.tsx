// 辦公室 nav unread badge (T-aed5 — the office red dot, upgraded to a count).
//
// Locked here:
//   1. COUNT, NOT A DOT: the office tab renders the actual total chat unread
//      as a number (owner request), reusing the same .nav-tab__badge pill as
//      the 等我回覆 tab.
//   2. > 99 clamps to "99+" (the shared badge convention).
//   3. count 0 → NOT RENDERED at all (no empty pill).

import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "./i18n";

// The office badge rides useChatUnread; drive it per-test via a hoisted stub.
const state = vi.hoisted(() => ({
  chatUnread: 0,
  replyCount: 0,
  taskCount: { open: 0, total: 0, overdue: 0, dueSoon: 0, dueNextChangeTs: null },
}));
vi.mock("./hooks/useChatUnread", () => ({
  useChatUnread: () => state.chatUnread,
}));
// The sibling count hooks and the heavy page bodies are irrelevant to the nav
// badge under test — stub them so App mounts without touching the api layer.
vi.mock("./hooks/useReplyCardCount", () => ({ useReplyCardCount: () => state.replyCount }));
vi.mock("./hooks/useTaskCount", () => ({
  useTaskCount: () => state.taskCount,
}));
vi.mock("./components/OfficePage", () => ({ OfficePage: () => null }));
vi.mock("./components/RepliesPage", () => ({ RepliesPage: () => null }));
vi.mock("./components/TasksPage", () => ({ TasksPage: () => null }));
vi.mock("./components/MonitorPage", () => ({ MonitorPage: () => null }));
vi.mock("./components/SettingsPage", () => ({ SettingsPage: () => null }));

import App from "./App";

function renderApp() {
  return render(
    <I18nProvider>
      <App />
    </I18nProvider>,
  );
}

describe("辦公室 nav unread badge", () => {
  beforeEach(() => {
    window.location.hash = "";
    state.chatUnread = 0;
  });

  it("renders the unread total as a count pill", () => {
    state.chatUnread = 3;
    renderApp();
    const badge = screen.getByTestId("office-unread-badge");
    expect(badge.textContent).toBe("3");
    expect(badge.className).toContain("nav-tab__badge");
  });

  it("clamps counts above 99 to \"99+\"", () => {
    state.chatUnread = 250;
    renderApp();
    expect(screen.getByTestId("office-unread-badge").textContent).toBe("99+");
  });

  it("renders nothing when there is no unread", () => {
    state.chatUnread = 0;
    renderApp();
    expect(screen.queryByTestId("office-unread-badge")).toBeNull();
  });
});

describe("任務 nav badge", () => {
  beforeEach(() => {
    window.location.hash = "";
    state.chatUnread = 0;
    state.replyCount = 0;
  });

  const tasksTab = () => screen.getByRole("button", { name: /^任務/ });

  it("shows the open count in the plain red pill, labelled with all three counts, leaving the other tabs' badges alone", () => {
    state.chatUnread = 3;
    state.replyCount = 2;
    state.taskCount = { open: 12, total: 15, overdue: 2, dueSoon: 1, dueNextChangeTs: null };
    renderApp();
    const badge = screen.getByTestId("tasks-badge");
    expect(badge.textContent).toBe("12");
    expect(badge.className).toBe("nav-tab__badge");
    expect(screen.getByRole("button", { name: "任務 已逾期 2 · 即將到期 1 · 進行中 12" })).toBe(tasksTab());
    expect(screen.getByTestId("office-unread-badge").textContent).toBe("3");
    expect(screen.getByTestId("replies-badge").textContent).toBe("2");
  });

  it("paints a red dot on the icon's corner when any task is overdue, with no warning triangle", () => {
    state.taskCount = { open: 12, total: 15, overdue: 2, dueSoon: 1, dueNextChangeTs: null };
    renderApp();
    const dot = screen.getByTestId("tasks-due-dot");
    expect(dot.className).toBe("nav-tab__due-dot nav-tab__due-dot--overdue");
    expect(dot.parentElement!.className).toBe("nav-tab__icon-wrap");
    expect(dot.childElementCount).toBe(0);
    expect(tasksTab().querySelector(".nav-tab__due-warning")).toBeNull();
  });

  it("paints the dot amber when tasks are due soon but none is overdue", () => {
    state.taskCount = { open: 4, total: 4, overdue: 0, dueSoon: 3, dueNextChangeTs: null };
    renderApp();
    expect(screen.getByTestId("tasks-due-dot").className).toBe(
      "nav-tab__due-dot nav-tab__due-dot--soon",
    );
    expect(screen.getByRole("button", { name: "任務 即將到期 3 · 進行中 4" })).toBe(tasksTab());
  });

  it("shows no dot when nothing is overdue or due soon", () => {
    state.taskCount = { open: 4, total: 4, overdue: 0, dueSoon: 0, dueNextChangeTs: null };
    renderApp();
    expect(screen.getByTestId("tasks-badge").textContent).toBe("4");
    expect(screen.queryByTestId("tasks-due-dot")).toBeNull();
  });

  it("hovering the tab shows the three counts, leaving out a zero due part", () => {
    state.taskCount = { open: 4, total: 4, overdue: 3, dueSoon: 0, dueNextChangeTs: null };
    renderApp();
    fireEvent.mouseEnter(tasksTab());
    expect(screen.getByRole("tooltip").textContent).toBe("已逾期 3 · 進行中 4");
  });

  it("renders no pill, dot or tooltip when no task is open", () => {
    state.taskCount = { open: 0, total: 6, overdue: 0, dueSoon: 0, dueNextChangeTs: null };
    renderApp();
    expect(screen.queryByTestId("tasks-badge")).toBeNull();
    expect(screen.queryByTestId("tasks-due-dot")).toBeNull();
    fireEvent.mouseEnter(tasksTab());
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it.each([
    { open: 99, overdue: 40, dueSoon: 9, badge: "99", label: "任務 已逾期 40 · 即將到期 9 · 進行中 99" },
    { open: 300, overdue: 120, dueSoon: 99, badge: "99+", label: "任務 已逾期 120 · 即將到期 99 · 進行中 300" },
  ])("shows an open count of $open as \"$badge\" while the label keeps the real counts", ({ open, overdue, dueSoon, badge, label }) => {
    state.taskCount = { open, total: open, overdue, dueSoon, dueNextChangeTs: null };
    renderApp();
    expect(screen.getByTestId("tasks-badge").textContent).toBe(badge);
    expect(screen.getByRole("button", { name: label })).toBe(tasksTab());
  });

  it("clicking the tab opens the 任務 page", () => {
    state.taskCount = { open: 4, total: 4, overdue: 0, dueSoon: 0, dueNextChangeTs: null };
    renderApp();
    fireEvent.click(tasksTab());
    expect(window.location.hash).toBe("#tasks");
  });

  it("tapping the dot pins the three counts open instead of opening the 任務 page, while a mouse click on it opens the page", () => {
    window.location.hash = "#office";
    state.taskCount = { open: 4, total: 4, overdue: 3, dueSoon: 0, dueNextChangeTs: null };
    renderApp();
    const dot = screen.getByTestId("tasks-due-dot");
    // jsdom has no PointerEvent, so fireEvent.pointerDown drops pointerType.
    const pointerDown = (pointerType: string) => {
      const ev = new MouseEvent("pointerdown", { bubbles: true });
      Object.defineProperty(ev, "pointerType", { value: pointerType });
      fireEvent(dot, ev);
    };
    const tap = () => {
      pointerDown("touch");
      fireEvent.click(dot);
    };
    fireEvent.mouseEnter(tasksTab());
    tap();
    expect(window.location.hash).toBe("#office");
    fireEvent.mouseLeave(tasksTab());
    expect(screen.getByRole("tooltip").textContent).toBe("已逾期 3 · 進行中 4");
    tap();
    expect(screen.queryByRole("tooltip")).toBeNull();

    pointerDown("mouse");
    fireEvent.click(dot);
    expect(window.location.hash).toBe("#tasks");
  });
});

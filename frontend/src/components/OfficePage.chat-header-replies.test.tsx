// The chat header's 請示卡 and 任務 jumps as OfficePage wires them: the 請示卡
// badge counts the waiting cards THIS peer opened, staff and outsource alike,
// and its jump lands on the 請示 page narrowed to that peer; the 任務 badge
// counts the staff member's unfinished tasks, exactly what its jump lists.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { zh } from "../i18n/locales/zh";
import { OfficePage } from "./OfficePage";
import { RepliesPage } from "./RepliesPage";
import { TasksPage } from "./TasksPage";
import { useHashRoute } from "../lib/hashRoute";
import { ReplyCardsProvider } from "../hooks/useReplyCards";
import { __resetWorkerCodenameCache } from "../hooks/useWorkerCodenames";
import { resetAllSharedSnapshots } from "../lib/sharedSnapshot";
import {
  __injectMockOutsourceWorker,
  __injectMockReplyCard,
  __injectMockTask,
  __resetMock,
} from "../api/mock";
import type { OutsourceWorkerView, ReplyCard, TaskView } from "../api/adapter";

const worker = {
  id: "ow-a",
  codename: "O-1",
  model: "opus",
  effort: "medium",
  taskId: "T-1",
  taskTypeKey: "",
  taskTitle: "",
  taskStatus: "in_progress",
  createdTs: 0,
} as OutsourceWorkerView;

let seq = 0;
function card(from: string, over: Partial<ReplyCard> = {}): ReplyCard {
  seq += 1;
  return {
    id: `rc-hdr${String(seq).padStart(9, "0")}`,
    from,
    kind: "decision",
    summary: `請示 ${seq}`,
    body: "",
    options: [],
    selectMode: "single",
    status: "waiting",
    attachments: [],
    createdTs: Date.now() / 1000 - 60 * seq,
    answeredTs: null,
    chatMessageId: `msg-hdr-${seq}`,
    answer: null,
    ...over,
  };
}

function task(executorId: string, over: Partial<TaskView> = {}): TaskView {
  seq += 1;
  return {
    id: `task-hdr-${seq}`,
    taskNo: `T-${9000 + seq}`,
    title: `任務 ${seq}`,
    typeKey: "",
    description: "",
    status: "in_progress",
    priority: "mid",
    executorKind: "staff",
    executorId,
    creatorId: "",
    dedupeKey: "",
    deps: [],
    waitingReason: "",
    duplicateOf: "",
    createdTs: Date.now() / 1000 - 3600,
    updatedTs: Date.now() / 1000 - 60,
    closedTs: null,
    progressDone: 0,
    progressTotal: 0,
    steps: [],
    ...over,
  };
}

function RepliesWhenRouted() {
  const [route] = useHashRoute();
  if (route.page === "replies") return <RepliesPage openerId={route.openerId} />;
  if (route.page === "tasks") return <TasksPage />;
  return null;
}

function openRoom(id: string) {
  window.location.hash = `#office/chat/${id}`;
  return render(
    <I18nProvider>
      <ReplyCardsProvider>
        <OfficePage />
        <RepliesWhenRouted />
      </ReplyCardsProvider>
    </I18nProvider>,
  );
}
const button = () => screen.findByRole("button", { name: "這位成員還沒回的請示卡" });
const badge = () => screen.queryByTestId("chat-header-replies-badge")?.textContent ?? null;

beforeEach(() => {
  vi.restoreAllMocks();
  __resetMock();
  resetAllSharedSnapshots();
  __resetWorkerCodenameCache();
  window.location.hash = "";
  Element.prototype.scrollIntoView = vi.fn();
  __injectMockOutsourceWorker(worker);
  const now = Date.now() / 1000;
  __injectMockReplyCard(card("mira"));
  __injectMockReplyCard(card("mira"));
  __injectMockReplyCard(card("mira", { snoozedUntilTs: now + 3600 }));
  __injectMockReplyCard(card("kyle"));
  __injectMockReplyCard(card("ow-a"));
});

describe("OfficePage chat header 請示卡 jump", () => {
  it.each([
    ["mira", "2"],
    ["ow-a", "1"],
  ])("the %s room's badge counts only that peer's waiting cards, snoozed ones left out", async (id, count) => {
    openRoom(id);
    await button();
    await waitFor(() => expect(badge()).toBe(count));
  });

  it("the badge follows a card that arrives while the room is open", async () => {
    openRoom("mira");
    await waitFor(() => expect(badge()).toBe("2"));
    act(() => __injectMockReplyCard(card("mira")));
    await waitFor(() => expect(badge()).toBe("3"));
    act(() => __injectMockReplyCard(card("kyle")));
    await waitFor(() => expect(badge()).toBe("3"));
  });

  it("a peer with no waiting card still has the button, with no number on it", async () => {
    __injectMockOutsourceWorker({ ...worker, id: "ow-b", codename: "O-2" });
    openRoom("ow-b");
    await button();
    await waitFor(() => expect(screen.getByTestId("chat-header-search")).toBeTruthy());
    expect(badge()).toBeNull();
  });

  it.each([
    ["mira", 2],
    ["ow-a", 1],
  ])("clicking it in the %s room opens #replies/opener/<that peer> on 等待回覆 with exactly the cards its badge counted", async (id, count) => {
    openRoom(id);
    fireEvent.click(await button());
    expect(window.location.hash).toBe(`#replies/opener/${id}`);
    const cards = () => [...document.querySelectorAll(".replies [data-reply-card-id][aria-expanded]")];
    await waitFor(() => expect(cards()).toHaveLength(count));
    expect(cards().every((c) => c.getAttribute("data-testid") === "waiting-card")).toBe(true);
    expect(screen.getByTestId("replies-tab-waiting").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("replies-count").textContent).toBe(`${count} 張請示卡`);
    expect(screen.getByTestId("replies-filter-count").textContent).toBe("1");
  });
});

describe("OfficePage chat header 任務 jump", () => {
  const tasksBadge = () => screen.queryByTestId("chat-header-tasks-badge")?.textContent ?? null;

  it("the badge counts the member's unfinished tasks, follows a new one, and the jump lists exactly those", async () => {
    __injectMockTask(task("mira"));
    __injectMockTask(task("mira", { status: "waiting_owner" }));
    __injectMockTask(task("mira", { status: "done", closedTs: Date.now() / 1000 - 60 }));
    __injectMockTask(task("kyle"));
    openRoom("mira");
    await waitFor(() => expect(tasksBadge()).toBe("2"));
    expect(screen.getByTestId("chat-header-tasks").getAttribute("aria-label")).toBe(
      "查看這位成員未完成的任務 · 2 個任務",
    );
    act(() => __injectMockTask(task("mira")));
    await waitFor(() => expect(tasksBadge()).toBe("3"));
    act(() => __injectMockTask(task("kyle")));
    await waitFor(() => expect(tasksBadge()).toBe("3"));

    fireEvent.click(screen.getByTestId("chat-header-tasks"));
    await waitFor(() => expect(screen.getByTestId("tasks-count").textContent).toBe("3 個任務"));
  });

  it("an outsource room's header has 請示卡, reminders, gallery and search", async () => {
    openRoom("ow-a");
    await button();
    await waitFor(() =>
      expect(
        [...document.querySelectorAll(".chat__header-actions button")].map((b) => b.getAttribute("aria-label")),
      ).toEqual([zh.chat.waitingRepliesLink, zh.reminders.openLabel, zh.chat.galleryLabel, zh.chat.searchOpen]),
    );
  });
});

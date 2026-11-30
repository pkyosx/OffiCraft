// TaskCard — whole-card expand/collapse (owner mobile refactor 2026-07-17).
// Locked here:
//   1. The chevron button is GONE (no task-expand testid); clicking anywhere
//      on the card body toggles the workflow, with aria-expanded + role=button
//      semantics on the card itself.
//   2. INTERACTIVE elements never flip the card: the 狀態 / 優先權 dropdowns,
//      the meta chips (assignee chat / type settings / 識別鍵 link), the 更多
//      toggle, the message composer (paperclip / textarea / 送出), and in-card links —
//      their clicks do their own job only (closest() filter, not
//      stopPropagation sprinkled per child). (The ⋮ owner menu was one of
//      these until v5 deleted it; see TaskCard.status-menu.test.tsx.)
//   3. An active text selection (drag ending on the card) is not a toggle.
//   4. The badge row reads 狀態 icon · ☑ #<task id> · 優先權, label-free; the
//      id badge is not on the title line or in the meta stack.

import { describe, it, expect, beforeEach } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { TasksPage } from "./TasksPage";
import {
  __resetMock,
  __injectMockTask,
  __injectMockTaskType,
  __injectMockReplyCard,
} from "../api/mock";
import type { TaskView, TaskStepView, ReplyCard } from "../api/adapter";

let seq = 0;

function mkStep(over: Partial<TaskStepView>): TaskStepView {
  seq += 1;
  return {
    id: `step-${seq}`,
    name: `step-${seq}`,
    dod: "",
    status: "pending",
    isGate: false,
    replyCardId: "",
    parallelGroup: "",
    orderIdx: seq,
    startedTs: 0,
    finishedTs: 0,
    ...over,
  };
}

function mkTask(over: Partial<TaskView>): TaskView {
  seq += 1;
  return {
    id: `task-${seq}`,
    taskNo: `T-${1000 + seq}`,
    title: `任務 ${seq}`,
    typeKey: "",
    description: "",
    status: "in_progress",
    priority: "mid",
    executorKind: "staff",
    executorId: "mira",
    creatorId: "",
    dedupeKey: "",
    deps: [],
    waitingReason: "",
    duplicateOf: "",
    createdTs: Date.now() / 1000 - 3600,
    updatedTs: Date.now() / 1000 - 60,
    closedTs: null,
    progressDone: 0,
    progressTotal: 1,
    steps: [mkStep({ name: "build", status: "in_progress", orderIdx: 0 })],
    ...over,
  };
}

function mkCard(over: Partial<ReplyCard>): ReplyCard {
  return {
    id: "rc-1",
    from: "mira",
    kind: "decision",
    summary: "要現在同步到 Jira 嗎？",
    body: "",
    options: [{ text: "核可，直接同步上去", aiPick: true }, { text: "先不要", aiPick: false }],
    selectMode: "single",
    status: "waiting",
    attachments: [],
    createdTs: Date.now() / 1000 - 600,
    answeredTs: null,
    chatMessageId: "msg-1",
    answer: null,
    ...over,
  };
}

function renderPage() {
  return render(
    <I18nProvider>
      <TasksPage />
    </I18nProvider>
  );
}

beforeEach(() => {
  __resetMock();
  window.location.hash = "";
});

describe("TaskCard whole-card toggle (mobile refactor)", () => {
  it("the card itself carries the toggle semantics", async () => {
    __injectMockTask(mkTask({ title: "整張卡切換" }));
    const { findByTestId } = renderPage();
    const card = await findByTestId("task-card");
    expect(card.getAttribute("role")).toBe("button");
    expect(card.getAttribute("tabindex")).toBe("0");
    expect(card.getAttribute("aria-expanded")).toBe("false");
    expect(card.getAttribute("aria-label")).toBe("展開工作流程");
  });

  it("clicking the card body expands the workflow; clicking again collapses", async () => {
    __injectMockTask(mkTask({ title: "整卡切換" }));
    const { findByTestId, queryByTestId } = renderPage();
    const card = await findByTestId("task-card");
    expect(queryByTestId("task-step")).toBeNull();

    fireEvent.click(card);
    expect(card.getAttribute("aria-expanded")).toBe("true");
    expect(card.getAttribute("aria-label")).toBe("收合工作流程");
    expect(await findByTestId("task-step")).not.toBeNull();

    fireEvent.click(card);
    expect(card.getAttribute("aria-expanded")).toBe("false");
    expect(queryByTestId("task-step")).toBeNull();
  });

  it("clicking a NON-interactive inner region (the title) still toggles", async () => {
    __injectMockTask(mkTask({ title: "點標題也展開" }));
    const { findByTestId } = renderPage();
    const card = await findByTestId("task-card");
    fireEvent.click(card.querySelector(".task-card__title")!);
    expect(card.getAttribute("aria-expanded")).toBe("true");
  });

  it("keyboard: Enter / Space on the card itself toggles; keys inside the composer do not", async () => {
    __injectMockTask(mkTask({ title: "鍵盤切換" }));
    const { findByTestId } = renderPage();
    const card = await findByTestId("task-card");
    fireEvent.keyDown(card, { key: "Enter" });
    expect(card.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(card, { key: " " });
    expect(card.getAttribute("aria-expanded")).toBe("false");
    // An Enter bubbling out of the message textarea (send) never flips.
    fireEvent.keyDown(await findByTestId("task-msg-input"), { key: "Enter" });
    expect(card.getAttribute("aria-expanded")).toBe("false");
  });

  it("the 狀態 badge and its dropdown items never toggle the card", async () => {
    __injectMockTask(mkTask({ title: "狀態選單不切換" }));
    const { findByTestId } = renderPage();
    const card = await findByTestId("task-card");
    fireEvent.click(await findByTestId("task-status"));
    expect(card.getAttribute("aria-expanded")).toBe("false");
    // A click inside the open dropdown stays a menu action only (the dup-picker
    // modal opens; the card must not flip).
    fireEvent.click(await findByTestId("task-mark-duplicate"));
    expect(card.getAttribute("aria-expanded")).toBe("false");
  });

  it("the priority chip and its in-place options never toggle the card", async () => {
    __injectMockTask(mkTask({ title: "優先權不切換" }));
    const { findByTestId } = renderPage();
    const card = await findByTestId("task-card");
    fireEvent.click(await findByTestId("task-priority"));
    expect(card.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(await findByTestId("priority-high"));
    expect(card.getAttribute("aria-expanded")).toBe("false");
  });

  it("the message composer (paperclip / textarea / 送出) never toggles the card", async () => {
    __injectMockTask(mkTask({ title: "留言不切換" }));
    const { findByTestId } = renderPage();
    const card = await findByTestId("task-card");
    fireEvent.click(await findByTestId("task-msg-attach"));
    expect(card.getAttribute("aria-expanded")).toBe("false");
    const input = await findByTestId("task-msg-input");
    fireEvent.click(input);
    expect(card.getAttribute("aria-expanded")).toBe("false");
    fireEvent.change(input, { target: { value: "hi" } });
    fireEvent.click(await findByTestId("task-msg-send"));
    expect(card.getAttribute("aria-expanded")).toBe("false");
  });

  it("meta chips (assignee chat / type settings) never toggle the card", async () => {
    __injectMockTaskType({ typeKey: "review-pr", displayName: "", purpose: "" });
    __injectMockTask(
      mkTask({ title: "連結不切換", typeKey: "review-pr", executorId: "mira" })
    );
    const { findByTestId, findAllByTestId } = renderPage();
    const cards = await findAllByTestId("task-card");
    const card = cards[0];

    fireEvent.click(await findByTestId("task-assignee-link"));
    expect(card.getAttribute("aria-expanded")).toBe("false");
    expect(window.location.hash).toContain("#office/chat/mira");

    fireEvent.click(card);
    window.location.hash = "";
    fireEvent.click(await findByTestId("task-type-link"));
    expect(card.getAttribute("aria-expanded")).toBe("true");
    expect(window.location.hash).toBe("#settings/manuals/review-pr");
  });

  it("clicking a question-attachment image thumbnail never collapses the card, and the Lightbox opens (review fix on c891881)", async () => {
    // The thumbnail is an <img role="button"> (AttachmentStrip) — no tag
    // selector matches it, so the closest() filter must carry [role='button']
    // (excluding the card itself, which also carries role=button). Regression:
    // the unfixed filter let the click bubble → the card collapsed → the
    // workflow (and the Lightbox inside TaskReplyCard) unmounted, so the
    // T-5e8a 點圖預覽 could never open on the task card.
    __injectMockReplyCard(
      mkCard({
        id: "rc-att",
        attachments: [
          {
            id: "att-1",
            // Mock cards carry data-URI urls — AttachmentStrip serves them
            // verbatim (authedAttachmentUrl only decorates server paths).
            url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
            filename: "shot.png",
            mime: "image/png",
            isImage: true,
          },
        ],
      })
    );
    __injectMockTask(
      mkTask({
        title: "附件縮圖不收卡",
        steps: [
          mkStep({
            name: "approve",
            status: "waiting_owner",
            isGate: true,
            replyCardId: "rc-att",
            orderIdx: 0,
          }),
        ],
      })
    );
    const { findByTestId } = renderPage();
    const card = await findByTestId("task-card");
    fireEvent.click(card); // expand
    expect(card.getAttribute("aria-expanded")).toBe("true");

    // The waiting card hydrates inside its step row; open it and wait for the thumbnail.
    const embedded = await findByTestId("task-reply-card");
    fireEvent.click(embedded);
    const thumb = await waitFor(() => {
      const el = embedded.querySelector('img[role="button"]');
      expect(el).toBeTruthy();
      return el!;
    });

    fireEvent.click(thumb);
    // The card STAYS expanded, and the attachment modal is up.
    expect(card.getAttribute("aria-expanded")).toBe("true");
    const modal = document.body.querySelector(".md-preview");
    expect(modal).toBeTruthy();
    expect(modal!.getAttribute("role")).toBe("dialog");
  });

  it("an active text selection suppresses the toggle", async () => {
    __injectMockTask(mkTask({ title: "選字不切換" }));
    const { findByTestId } = renderPage();
    const card = await findByTestId("task-card");

    // Simulate a real drag-selection over the card title (jsdom carries a
    // live Selection API): the click that ends the drag must not toggle.
    const title = card.querySelector(".task-card__title")!;
    const range = document.createRange();
    range.selectNodeContents(title);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    fireEvent.click(card);
    expect(card.getAttribute("aria-expanded")).toBe("false");

    // Selection cleared → the same click toggles again.
    sel.removeAllRanges();
    fireEvent.click(card);
    expect(card.getAttribute("aria-expanded")).toBe("true");
  });

  it("the badge row reads 狀態 icon · ☑ #<task id> · 優先權, and the id badge is not on the title line", async () => {
    const task = mkTask({ title: "編號居首" });
    __injectMockTask(task);
    const { findByTestId } = renderPage();
    const card = await findByTestId("task-card");
    const badge = card.querySelector('[data-testid="task-no"]')!;
    expect(badge.closest(".task-card__badge-row")).toBeTruthy();
    expect(badge.closest(".task-card__title-line")).toBeNull();
    expect(badge.closest(".card-meta")).toBeNull();
    expect(badge.textContent).toContain(`#${task.taskNo}`);
    const row = badge.closest(".task-card__badge-row")!;
    const prio = row.querySelector('[data-testid="task-priority"]')!;
    const status = row.querySelector('[data-testid="task-status"]')!;
    const follows = (a: Element, b: Element) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;
    expect(follows(status, badge)).toBeTruthy();
    expect(follows(badge, prio)).toBeTruthy();
  });
});

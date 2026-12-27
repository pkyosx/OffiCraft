// TaskCard — 轉派 (T-160e). Locked here:
//   1. the 負責人 row carries a 轉派 icon button (owner 2026-07-18: NOT the
//      deleted ⋮ menu, NOT the 狀態 dropdown), and it opens the
//      TaskReassignDialog;
//   2. the dialog is a member/外包 segmented pair — the member face lists the
//      roster's assistants, the 外包 face shows the SAME 模型/投入程度/機器
//      knobs the task type's 負責成員 carries (ModelEffortEditor's vocabulary);
//   3. confirming a member target re-points the executor and lands the task in
//      轉派中 (the FE never flips it back — that is the new executor's report);
//   4. confirming an 外包 target mints a worker and the card shows its codename;
//   5. the CURRENT executor is never offered (the server 409s a no-op);
//   6. 轉派中 is an orthogonal LOCK (T-9ca5), not a status: the task keeps its
//      derived status (in_progress), stays in 未結案, and renders the lock badge.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, fireEvent, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { TasksPage } from "./TasksPage";
import { __resetMock, __injectMockTask, mockApi } from "../api/mock";
import { ApiError } from "../api/errors";
import type { TaskView } from "../api/adapter";
// 篩選 moved into the FilterPanel and only bites on 套用篩選 (T-93 round 3).
import { toggleFilter, waitForListedCards } from "../test/tasksFilter";

let seq = 0;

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
    // Outsource-executed by default so Mira (the mock roster's only assistant)
    // is a legal reassign target — a task she already owns could not be
    // reassigned to her.
    executorKind: "outsource",
    executorId: "",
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

function renderPage() {
  return render(
    <I18nProvider>
      <TasksPage />
    </I18nProvider>
  );
}

/** Click the 負責人 row's 轉派 icon and return the dialog. */
async function openDialog(findByTestId: (id: string) => Promise<HTMLElement>) {
  fireEvent.click(await findByTestId("task-reassign"));
  return findByTestId("reassign");
}

beforeEach(() => {
  __resetMock();
  window.location.hash = "";
  seq = 0;
});

describe("TaskCard 轉派 entry + dialog", () => {
  it("opens the reassign dialog from the 負責人 row icon with both target faces", async () => {
    __injectMockTask(mkTask({ title: "要轉派的任務" }));
    const { findByTestId } = renderPage();

    // The 轉派 icon sits next to 負責人 and is present without any menu (owner
    // 2026-07-18): a plain icon button, labelled 轉派, one click opens the
    // dialog.
    const item = await findByTestId("task-reassign");
    expect(item.tagName).toBe("BUTTON");
    expect(item.getAttribute("aria-label")).toContain("轉派");

    fireEvent.click(item);
    const dialog = await findByTestId("reassign");
    expect(dialog.getAttribute("role")).toBe("dialog");
    // 成員 face is the default; the 外包 knobs are not mounted yet.
    expect(within(dialog).getByTestId("reassign-member-mira")).toBeTruthy();
    expect(within(dialog).queryByTestId("reassign-model")).toBeNull();

    // Switching to 外包 swaps in the model / effort / machine knobs — the same
    // vocabulary ModelEffortEditor publishes.
    fireEvent.click(within(dialog).getByTestId("reassign-kind-outsource"));
    expect(within(dialog).getByTestId("reassign-model-opus")).toBeTruthy();
    expect(within(dialog).getByTestId("reassign-effort")).toBeTruthy();
    expect(within(dialog).getByText("機器")).toBeTruthy();
    // The member list is gone with its face.
    expect(within(dialog).queryByTestId("reassign-member-mira")).toBeNull();
  });

  it("puts the 轉派 icon at the end of the card's first line, just before the expand mark, and clicking it opens the dialog without toggling the card; Esc or a tap on the backdrop closes it without reassigning", async () => {
    __injectMockTask(mkTask({ title: "入口鎖" }));
    const { findByTestId } = renderPage();

    const reassign = await findByTestId("task-reassign");
    const card = await findByTestId("task-card");
    expect(reassign.parentElement!.className).toBe("task-card__head-end");
    expect(reassign.parentElement!.parentElement!.className).toBe("task-card__head-top");
    expect(reassign.nextElementSibling!.getAttribute("data-testid")).toBe("task-expand-mark");
    expect(reassign.classList.contains("card-head__icon-btn")).toBe(true);
    expect(within(await findByTestId("task-assignee-row")).queryByTestId("task-reassign")).toBeNull();

    const before = card.getAttribute("aria-expanded");
    fireEvent.click(reassign);
    const dialog = await findByTestId("reassign");
    expect(card.getAttribute("aria-expanded")).toBe(before);

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(document.querySelector('[data-testid="reassign"]')).toBeNull());
    expect(dialog.isConnected).toBe(false);
    expect(card.getAttribute("aria-expanded")).toBe(before);

    const reassignTask = vi.spyOn(mockApi, "reassignTask");
    fireEvent.click(reassign);
    const reopened = await findByTestId("reassign");
    const member = within(reopened).getByTestId("reassign-member-mira");
    fireEvent.pointerDown(member);
    fireEvent.click(member);
    const box = reopened.querySelector(".confirm-modal__box")!;
    fireEvent.pointerDown(box);
    fireEvent.click(box);
    fireEvent.pointerDown(box);
    fireEvent.click(reopened);
    expect(reopened.isConnected).toBe(true);
    fireEvent.pointerDown(reopened);
    fireEvent.pointerUp(box);
    fireEvent.click(reopened);
    expect(reopened.isConnected).toBe(true);

    fireEvent.pointerDown(reopened);
    fireEvent.click(reopened);
    await waitFor(() => expect(document.querySelector('[data-testid="reassign"]')).toBeNull());
    expect(reassignTask).not.toHaveBeenCalled();
    expect(card.getAttribute("aria-expanded")).toBe(before);

    // And it is NOT smuggled back into the 狀態 badge dropdown: opening that
    // menu shows only 標記重複 / 終止, never 轉派.
    fireEvent.click(await findByTestId("task-status"));
    const menu = await findByTestId("task-status-options");
    expect(within(menu).queryByTestId("task-reassign")).toBeNull();
    expect(within(menu).getByTestId("task-mark-duplicate")).toBeTruthy();
  });

  it("hides the 轉派 icon on a terminal task (the server 409s a reassign)", async () => {
    __injectMockTask(
      mkTask({
        title: "已終止",
        status: "terminated",
        closedTs: Date.now() / 1000 - 60,
      })
    );
    const { findByTestId } = renderPage();
    // Terminals are filtered out of the default view — reveal via the status
    // filter (same path as the status-menu suite).
    toggleFilter("filter-status", "terminated");
    await waitForListedCards(1);

    const card = await findByTestId("task-card");
    // The card renders (its status badge is there) but the 轉派 icon is gone.
    expect(within(card).getByTestId("task-status")).toBeTruthy();
    expect(within(card).queryByTestId("task-reassign")).toBeNull();
  });

  it("never offers the task's CURRENT executor as a target", async () => {
    __injectMockTask(
      mkTask({ title: "Mira 的任務", executorKind: "staff", executorId: "mira" })
    );
    const { findByTestId, queryByTestId } = renderPage();
    const dialog = await openDialog(findByTestId);

    // Mira is the executor → not a candidate; she is the only assistant on the
    // mock roster, so the picker is honestly empty rather than a 409 trap.
    expect(queryByTestId("reassign-member-mira")).toBeNull();
    expect(within(dialog).getByText("沒有可轉派的成員")).toBeTruthy();
  });
});

describe("TaskCard 轉派 commit", () => {
  it("reassigns to a member: the task re-points and enters 轉派中", async () => {
    const task = mkTask({ title: "轉給 Mira" });
    __injectMockTask(task);
    const { findByTestId } = renderPage();
    const dialog = await openDialog(findByTestId);

    fireEvent.click(within(dialog).getByTestId("reassign-member-mira"));
    fireEvent.change(within(dialog).getByTestId("reassign-note"), {
      target: { value: "交接備註" },
    });
    fireEvent.click(within(dialog).getByTestId("reassign-confirm"));

    // The dialog closes on success and the card reconciles by refetch.
    await waitFor(() => {
      expect(document.querySelector('[data-testid="reassign"]')).toBeNull();
    });
    const card = await findByTestId("task-card");
    // T-9ca5: 轉派中 is the orthogonal LOCK overlay badge now, beside the honest
    // derived status (in_progress), not the status badge itself.
    expect(within(card).getByTestId("task-lock").textContent).toContain(
      "轉派中"
    );
    expect(within(card).getByTestId("task-status").getAttribute("aria-label")).toContain(
      "進行中"
    );
    // 轉派中 is NOT terminal — the card stays in the live list.
    expect(within(await findByTestId("task-list")).getByText("轉給 Mira")).toBeTruthy();
    // The new executor is on the card.
    expect(card.textContent).toContain("Mira");
  });

  it("reassigns to 外包: a fresh worker is minted and shown on the card", async () => {
    __injectMockTask(mkTask({ id: "T-1002", title: "轉外包" }));
    const { findByTestId } = renderPage();
    const dialog = await openDialog(findByTestId);

    fireEvent.click(within(dialog).getByTestId("reassign-kind-outsource"));
    fireEvent.click(within(dialog).getByTestId("reassign-model-sonnet"));
    fireEvent.change(within(dialog).getByTestId("reassign-effort"), {
      target: { value: "low" },
    });
    // A reassign must name a machine now (no 自動分配 default) — pick the first
    // machine row the registry offers so commit() isn't blocked by the guard.
    const machineRow = await waitFor(() => {
      const row = dialog.querySelector<HTMLElement>(
        '[data-testid^="reassign-machine-"]'
      );
      if (!row) throw new Error("no machine row yet");
      return row;
    });
    fireEvent.click(machineRow);
    fireEvent.click(within(dialog).getByTestId("reassign-confirm"));

    await waitFor(() => {
      expect(document.querySelector('[data-testid="reassign"]')).toBeNull();
    });
    const card = await findByTestId("task-card");
    // T-9ca5: the 轉派中 LOCK overlay badge rides beside the derived status.
    expect(within(card).getByTestId("task-lock").textContent).toContain(
      "轉派中"
    );
    await waitFor(() => {
      expect(
        document.querySelector('[data-testid="task-executor"]')?.textContent
      ).toBe("T-1002");
    });
  });

  it("keeps the dialog open and shows the SERVER's reason when it refuses", async () => {
    // 🔴 This used to drive the refusal through a frozen task (a 400 back then)
    // and assert the fixed string 「轉派失敗」. Both halves changed on
    // 2026-08-11 (T-b9f6): frozen is reassignable now, and the reason the
    // server already knew must reach the screen — owner hit the silent version
    // and had to ask someone to read the code to learn it was 凍結 blocking him.
    // The refusal is injected at the api seam because after the frozen guard
    // came out, no refusal is reachable through the mock from this dialog.
    vi.spyOn(mockApi, "reassignTask").mockRejectedValueOnce(
      new ApiError(
        "http 409 for POST /api/tasks/task-x/reassign",
        409,
        "conflict",
        "task 'task-x' is already closed (terminated)"
      )
    );
    __injectMockTask(mkTask({ title: "會被拒的" }));
    const { findByTestId } = renderPage();
    const dialog = await openDialog(findByTestId);

    fireEvent.click(within(dialog).getByTestId("reassign-member-mira"));
    fireEvent.click(within(dialog).getByTestId("reassign-confirm"));

    expect(await findByTestId("reassign")).toBeTruthy();
    await waitFor(() => {
      expect(
        document.querySelector('[data-testid="reassign"]')?.textContent
      ).toContain("already closed (terminated)");
    });
    // The generic copy is the FALLBACK, not the answer: if it shows up while
    // the server did say why, the reason died at the seam again.
    expect(
      document.querySelector('[data-testid="reassign"]')?.textContent
    ).not.toContain("轉派失敗");
  });
});

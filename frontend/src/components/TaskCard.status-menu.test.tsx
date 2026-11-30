// TaskCard — spec ② 狀態 badge 下拉 + spec ④ 右上三角指示器 (owner 2026-07-17).
// Locked here:
//   ② Clicking the 狀態 icon ALWAYS opens a dropdown — whatever the status is,
//     LIVE or CLOSED (owner's informed ruling). It carries 標記重複 + 終止.
//   ② On a CLOSED card (已完成 / 已終止 / 已標為重複) the menu still opens and
//     those two items render GREYED + disabled — owner ruling 2026-07-17
//     (rc-12d552eed7ce), taken knowing the server 409s both on a closed task.
//   ② 標記重複 / 終止 live on that dropdown and nowhere else on the card.
//   ④ The card's top-right carries a chevron pointing RIGHT (collapsed) / DOWN
//     (expanded). v6/T-17be swapped the ▸/▾ TEXT GLYPHS for the ChevronRight/
//     ChevronDown ICONS at size 18 (the settings page's drill-in size) — so
//     these assertions now read the rendered svg, not textContent. It
//     is a pure STATE INDICATOR, not a control: it must not veto the whole-card
//     toggle (T-70fb behaviour 3), so a click on it still expands the card.
//   ④ The triangle OWNS the card's top-right corner (T-70fb behaviour 1: a
//     STABLE top-right anchor): it sits last in the head row, in every state.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, fireEvent, waitFor, within, screen } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { zh } from "../i18n/locales/zh";
import { TasksPage } from "./TasksPage";
import { __resetMock, __injectMockTask, mockApi } from "../api/mock";
import type { TaskView } from "../api/adapter";
// 篩選 now lives inside the FilterPanel and only bites on 套用篩選 (T-93
// round 3) — the shared driver does open → tick → apply.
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

beforeEach(() => {
  __resetMock();
  vi.restoreAllMocks();
  window.location.hash = "";
});

describe("spec ② 狀態 badge → 下拉選單", () => {
  it("opens the dropdown for EVERY live status, not just 等我回覆", async () => {
    // One card per live status — each badge must drop the menu.
    const statuses = [
      "in_progress",
      "waiting_owner",
      "waiting_external",
      "ready_for_done",
    ];
    for (const status of statuses) {
      __injectMockTask(mkTask({ title: `狀態-${status}`, status }));
    }
    const { findAllByTestId } = renderPage();
    const cards = await findAllByTestId("task-card");
    expect(cards).toHaveLength(statuses.length);

    for (const card of cards) {
      // Closed before the click…
      expect(
        card.querySelector('[data-testid="task-status-options"]')
      ).toBeNull();
      const badge = within(card).getByTestId("task-status");
      expect(badge.getAttribute("aria-haspopup")).toBe("menu");
      expect(badge.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(badge);
      // …open after it, whatever this card's status is.
      const menu = card.querySelector('[data-testid="task-status-options"]')!;
      expect(menu).toBeTruthy();
      expect(menu.getAttribute("role")).toBe("menu");
      expect(badge.getAttribute("aria-expanded")).toBe("true");
      // A second click closes it again.
      fireEvent.click(badge);
      expect(
        card.querySelector('[data-testid="task-status-options"]')
      ).toBeNull();
    }
  });

  it("carries 標記重複, 終止 and 標記完成, and 標記重複 opens the dup picker", async () => {
    __injectMockTask(mkTask({ title: "下拉有兩項" }));
    const { findByTestId } = renderPage();
    fireEvent.click(await findByTestId("task-status"));
    const menu = await findByTestId("task-status-options");
    expect(
      within(menu).getAllByRole("menuitem").map((el) => el.getAttribute("data-testid"))
    ).toEqual(["task-mark-duplicate", "task-terminate", "task-force-done"]);
    const dup = within(menu).getByTestId("task-mark-duplicate");
    const term = within(menu).getByTestId("task-terminate");
    expect(dup.textContent).toContain("標記重複");
    expect(term.textContent).toContain("放棄");
    // The item really wires the action through (not a dead label).
    fireEvent.click(dup);
    expect(await findByTestId("mark-duplicate")).toBeTruthy();
  });

  it("終止 in the dropdown opens the double-confirm modal", async () => {
    __injectMockTask(mkTask({ title: "下拉終止" }));
    const { findByTestId } = renderPage();
    fireEvent.click(await findByTestId("task-status"));
    fireEvent.click(await findByTestId("task-terminate"));
    const modal = await findByTestId("terminate-confirm");
    expect(modal.textContent).toBe("放棄「下拉終止」？無法復原。取消確認放棄");
    expect(screen.getByRole("dialog", { name: "放棄「下拉終止」？" })).toBe(modal);
  });

  it("the card carries exactly ONE 標記重複 / 終止, on the status menu", async () => {
    __injectMockTask(mkTask({ title: "只有一份" }));
    const { findByTestId } = renderPage();
    const card = await findByTestId("task-card");
    fireEvent.click(within(card).getByTestId("task-status"));
    // Exactly one of each on the whole card.
    expect(
      card.querySelectorAll('[data-testid="task-mark-duplicate"]')
    ).toHaveLength(1);
    expect(card.querySelectorAll('[data-testid="task-terminate"]')).toHaveLength(
      1
    );
    // …and the one that exists hangs off the status dropdown, nowhere else.
    for (const id of ["task-mark-duplicate", "task-terminate"]) {
      expect(
        card
          .querySelector(`[data-testid="${id}"]`)!
          .closest('[data-testid="task-status-options"]')
      ).toBeTruthy();
    }
  });

  // ready_for_done is DERIVED and NOT terminal (T-182). The name comes from
  // `t.tasks.status[task.status] ?? task.status`, so a missing dictionary entry
  // would print the raw identifier rather than throw — refused outright here.
  it("every live status renders as its own coloured icon named by the translated status, shown on hover and absent from its headerless menu", async () => {
    const statuses = [
      "not_started",
      "in_progress",
      "waiting_owner",
      "waiting_external",
      "ready_for_done",
    ];
    for (const status of statuses) {
      __injectMockTask(mkTask({ title: `狀態字-${status}`, status }));
    }
    const { findAllByTestId } = renderPage();
    const cards = await findAllByTestId("task-card");
    expect(cards).toHaveLength(statuses.length);

    const iconPaths = new Set<string>();
    for (const status of statuses) {
      const card = cards.find((c) =>
        c.querySelector(".task-card__title")?.textContent?.includes(
          `狀態字-${status}`
        )
      )!;
      const icon = within(card).getByRole("button", { name: zh.tasks.status[status] });
      expect(icon).toBe(within(card).getByTestId("task-status"));
      expect(icon.hasAttribute("title")).toBe(false);
      expect(icon.getAttribute("aria-label")).not.toMatch(/^[a-z_]+$/);
      expect(icon.textContent).toBe("");
      expect(
        icon.classList.contains(`task-card__status-icon--${status}`),
        `${status} lost its own colour class`
      ).toBe(true);
      iconPaths.add(icon.querySelector("svg")!.innerHTML);

      fireEvent.mouseEnter(icon);
      expect(screen.getByRole("tooltip").textContent).toBe(zh.tasks.status[status]);

      fireEvent.click(icon);
      expect(screen.queryByRole("tooltip")).toBeNull();
      const menu = within(card).getByTestId("task-status-options");
      expect(menu.getAttribute("aria-label")).toBe(zh.tasks.statusMenuLabel);
      expect(within(menu).queryByText(zh.tasks.status[status])).toBeNull();
      for (const child of Array.from(menu.children)) {
        expect(child.getAttribute("role")).toBe("menuitem");
      }
      expect(menu.firstElementChild).toBe(
        within(menu).getAllByRole("menuitem", { hidden: true })[0]
      );
      expect(
        within(menu).getAllByRole("menuitem").map((el) => el.getAttribute("data-testid"))
      ).toEqual(["task-mark-duplicate", "task-terminate", "task-force-done"]);
      fireEvent.mouseLeave(icon);
      fireEvent.mouseEnter(icon);
      expect(screen.queryByRole("tooltip")).toBeNull();
      fireEvent.click(icon);
      fireEvent.mouseLeave(icon);
    }
    expect(iconPaths.size).toBe(statuses.length);
  });

  // ── owner ruling 2026-07-17 (rc-12d552eed7ce), spec ② follow-up ──────────
  // "照字面永遠出，已結案時兩項變灰不可點". The badge of a CLOSED card
  // (已完成 / 已終止 / 已標為重複 — all three shapes, not just 已終止) still
  // drops the menu; 標記重複 + 終止 render greyed and MUST NOT be able to fire.
  // The two assertions that actually bite are the disabled-attr check and the
  // modal-negative ("the click opens NO modal"); they are independent — either
  // one alone kills a mutant that greys the items with `aria-disabled` but
  // leaves the real gate off. The seam-level spy negatives further down are
  // NOT the guard: they are structurally vacuous on a closed card, because
  // clicking 終止/標記重複 only ever OPENS a modal/picker — `terminateTask` /
  // `markTaskDuplicate` are reached only by a SECOND click on the confirm
  // button. So an unlocked item would still leave both spies uncalled. They
  // are kept as a cheap backstop; do NOT read them as coverage, and do NOT
  // drop the disabled-attr or modal-negative assertions on their strength.
  // The spies do earn their keep in the LIVE positive control at the end,
  // which proves the click path can reach the seam at all.
  it("a CLOSED card: the dropdown still opens, 標記重複/終止 greyed and firing nothing", async () => {
    const termSpy = vi.spyOn(mockApi, "terminateTask");
    const dupSpy = vi.spyOn(mockApi, "markTaskDuplicate");

    // All THREE closed shapes — done / terminated / duplicated.
    const closedStatuses = ["done", "terminated", "duplicated"];
    for (const status of closedStatuses) {
      __injectMockTask(
        mkTask({
          title: `已結案-${status}`,
          status,
          closedTs: Date.now() / 1000 - 60,
        })
      );
    }
    // …plus one LIVE card, the positive control for the whole click path.
    __injectMockTask(mkTask({ title: "活的對照組", status: "in_progress" }));

    const { findAllByTestId, findByTestId } = renderPage();
    for (const s of closedStatuses) toggleFilter("filter-status", s);
    await waitForListedCards(closedStatuses.length + 1);
    const cards = await findAllByTestId("task-card");
    expect(cards).toHaveLength(closedStatuses.length + 1);
    const byTitle = (s: string) =>
      cards.find((c) =>
        c.querySelector(".task-card__title")?.textContent?.includes(s)
      )!;

    for (const status of closedStatuses) {
      const card = byTitle(`已結案-${status}`);
      const badge = within(card).getByTestId("task-status");
      expect(badge.getAttribute("aria-label")).toBe(zh.tasks.status[status]);
      expect(badge.getAttribute("aria-haspopup")).toBe("menu");
      fireEvent.click(badge);

      const menu = card.querySelector('[data-testid="task-status-options"]')!;
      // Positive control INSIDE this scope: the menu really rendered here, and
      // really carries both items — so the negatives below are about their
      // disabled-ness, not about a scope that is silently empty.
      expect(menu).toBeTruthy();
      expect(badge.getAttribute("aria-expanded")).toBe("true");
      for (const child of Array.from(menu.children)) {
        expect(child.getAttribute("role")).toBe("menuitem");
      }
      const dup = within(menu as HTMLElement).getByTestId("task-mark-duplicate");
      const term = within(menu as HTMLElement).getByTestId("task-terminate");
      expect(dup.textContent).toContain("標記重複");
      expect(term.textContent).toContain("放棄");

      // Greyed + genuinely disabled.
      for (const el of [dup, term]) {
        expect((el as HTMLButtonElement).disabled).toBe(true);
        expect(el.getAttribute("aria-disabled")).toBe("true");
        expect(
          el.classList.contains("task-card__menu-item--disabled")
        ).toBe(true);
      }

      // …and the click is DEAD: no modal opens, so nothing can reach the seam.
      fireEvent.click(dup);
      fireEvent.click(term);
      expect(document.querySelector('[data-testid="mark-duplicate"]')).toBeNull();
      expect(
        document.querySelector('[data-testid="terminate-confirm"]')
      ).toBeNull();
      // The menu did not even close on the dead clicks.
      expect(
        card.querySelector('[data-testid="task-status-options"]')
      ).toBeTruthy();
    }

    // No 409-bound request left the UI for any of the three. NOTE: vacuous on
    // its own — see the header comment. Nothing above can reach these seams
    // even with the gate removed, since that needs a second confirm click.
    // The real guards are the disabled-attr and modal-negative checks above.
    expect(termSpy).not.toHaveBeenCalled();
    expect(dupSpy).not.toHaveBeenCalled();

    // POSITIVE CONTROL for the spy + the path: the same two clicks on the LIVE
    // card DO open the modals, and confirming DOES reach the seam. If this
    // half fails, the negatives above prove nothing.
    const live = byTitle("活的對照組");
    fireEvent.click(within(live).getByTestId("task-status"));
    const liveTerm = within(live).getByTestId("task-terminate");
    expect((liveTerm as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(liveTerm);
    expect(await findByTestId("terminate-confirm")).toBeTruthy();
    fireEvent.click(await findByTestId("terminate-confirm-btn"));
    await waitFor(() => expect(termSpy).toHaveBeenCalledTimes(1));
  });
});

/** Which way the expand indicator's chevron ICON points, read off the svg path
 * the icon component renders ("down" = ChevronDownIcon, "right" =
 * ChevronRightIcon). Returns the raw `d` on an unrecognised path and null when
 * there is no icon at all, so a failure names what it actually found instead of
 * collapsing every wrong state into one anonymous falsy. */
function chevronDir(mark: Element): string | null {
  const d = mark.querySelector("svg path")?.getAttribute("d");
  if (!d) return null;
  if (d === "m6 9 6 6 6-6") return "down";
  if (d === "m9 18 6-6-6-6") return "right";
  return d;
}

describe("spec ④ 右上三角展開指示器", () => {
  it("points right while collapsed and down while expanded, tracking the card", async () => {
    __injectMockTask(mkTask({ title: "三角跟著展開" }));
    const { findByTestId } = renderPage();
    const card = await findByTestId("task-card");
    const mark = await findByTestId("task-expand-mark");

    expect(card.getAttribute("aria-expanded")).toBe("false");
    expect(chevronDir(mark)).toBe("right");

    // Expand via the card body (the toggle surface) — the chevron follows.
    fireEvent.click(card.querySelector(".task-card__title")!);
    expect(card.getAttribute("aria-expanded")).toBe("true");
    expect(chevronDir(mark)).toBe("down");

    // …and back.
    fireEvent.click(card.querySelector(".task-card__title")!);
    expect(card.getAttribute("aria-expanded")).toBe("false");
    expect(chevronDir(mark)).toBe("right");
  });

  it("is an indicator, not a button: clicking it still expands through the whole-card toggle", async () => {
    __injectMockTask(mkTask({ title: "三角不是按鈕" }));
    const { findByTestId } = renderPage();
    const card = await findByTestId("task-card");
    const mark = await findByTestId("task-expand-mark");
    // No control semantics — nothing for the closest() interaction filter to
    // catch, so the click falls through to the card toggle (T-70fb behaviour 3).
    expect(mark.closest("button, [role='button']")).toBe(card);
    fireEvent.click(mark);
    expect(card.getAttribute("aria-expanded")).toBe("true");
    expect(chevronDir(mark)).toBe("down");
    fireEvent.click(mark);
    expect(card.getAttribute("aria-expanded")).toBe("false");
  });

  // T-70fb behaviour 1: a STABLE top-right anchor — the corner must never go
  // empty or wander.
  it("owns the card's top-right anchor: last in the head row's end group, after the badge row", async () => {
    __injectMockTask(mkTask({ title: "三角釘右上" }));
    const { findByTestId } = renderPage();
    const card = await findByTestId("task-card");
    const mark = await findByTestId("task-expand-mark");
    const headTop = card.querySelector(".task-card__head-top")!;
    const badgeRow = card.querySelector(".task-card__badge-row")!;

    // Anchored in the head-top row (the card's top-right corner)…
    expect(headTop.contains(mark)).toBe(true);
    // …as the LAST element of the row's last child — in a flex row that IS the right edge.
    expect(headTop.lastElementChild!.lastElementChild).toBe(mark);
    // …with the badge row leading and taking the slack (flex:1) that pushes the
    // indicator to the edge — the v4 swap survives.
    expect(headTop.firstElementChild).toBe(badgeRow);
    expect(
      badgeRow.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    // It is not buried inside the badge row / any dropdown.
    expect(mark.parentElement!.className).toBe("task-card__head-end");
    expect(mark.parentElement!.parentElement).toBe(headTop);
  });

  it("the anchor is STABLE: the indicator stays put across expand, collapse, and closed cards", async () => {
    __injectMockTask(mkTask({ title: "活的卡" }));
    __injectMockTask(
      mkTask({
        title: "結束的卡",
        status: "terminated",
        closedTs: Date.now() / 1000 - 60,
      })
    );
    const { findAllByTestId } = renderPage();
    toggleFilter("filter-status", "terminated");
    await waitForListedCards(2);
    const cards = await findAllByTestId("task-card");
    expect(cards).toHaveLength(2);

    // Live AND closed, collapsed AND expanded: the corner always holds the
    // indicator as the head row's last child.
    for (const card of cards) {
      const headTop = card.querySelector(".task-card__head-top")!;
      for (const _pass of [0, 1]) {
        const mark = card.querySelector('[data-testid="task-expand-mark"]')!;
        expect(mark).toBeTruthy();
        expect(headTop.lastElementChild!.lastElementChild).toBe(mark);
        expect([...headTop.children]).toHaveLength(2);
        fireEvent.click(card.querySelector(".task-card__title")!);
      }
    }
  });

  it("a closed task still shows the indicator and still expands", async () => {
    __injectMockTask(
      mkTask({
        title: "已結案仍有三角",
        status: "terminated",
        closedTs: Date.now() / 1000 - 60,
      })
    );
    const { findByTestId } = renderPage();
    toggleFilter("filter-status", "terminated");
    await waitForListedCards(1);
    const card = (await findByTestId("task-list")).querySelector(
      '[data-testid="task-card"]'
    )!;
    const mark = card.querySelector('[data-testid="task-expand-mark"]')!;
    expect(chevronDir(mark)).toBe("right");
    fireEvent.click(card.querySelector(".task-card__title")!);
    expect(card.getAttribute("aria-expanded")).toBe("true");
    expect(chevronDir(mark)).toBe("down");
  });
});

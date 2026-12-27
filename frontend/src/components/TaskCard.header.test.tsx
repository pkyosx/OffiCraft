// TaskCard — 卡頭對齊 owner spec (T-705e, supersedes T-e987's layout). Locked:
//   1. No standalone card avatar; stable member identity chips may carry the
//      shared 18px Avatar.
//   2. task id is a bordered mono badge "☑ #<task id>" (checkbox glyph + #no).
//   3. 負責人 / 建立者 chat-bubble icon rides INSIDE the value chip, after the
//      name — never in front of the row label.
//   4. the executor/creator/type/key VALUES are chips (pill), not flat text; a
//      member is the bare name (no "· 成員" — the 負責人 label already says it).
//   5. every value row is preceded by its field label in a shared max-content
//      label column (the .card-meta grid) so the chips line up; 產物 /
//      建立者 appear right under 手冊 only while the card is expanded.
//   Jump behaviour is unchanged from T-e987 (verified below): 手冊 chip →
//   #settings/manuals/<typeKey>; 負責人/建立者 chip → that peer's chat compose.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { TasksPage } from "./TasksPage";
import {
  __resetMock,
  __injectMockTask,
  __injectMockTaskType,
  __injectMockOutsourceWorker,
  __updateMockMember,
} from "../api/mock";
import type { TaskArtifactView } from "../api/adapter";
import type { MockTaskRow } from "../api/mock";
import { api } from "../api";

// Unlisted-identity cache: the REAL hook lazily fetches GET /api/members/{id}
// (which serves released workers and dismissed staff); here it is a fixed map
// (the hook has its own tests) — only "ow-rel" and "m-left" resolve, so the
// unresolvable-raw-id cases below stay honest.
const UNLISTED_NAMES: Record<string, string> = { "ow-rel": "R-2", "m-left": "阿哲" };
const UNLISTED_AVATARS: Record<string, string> = {
  "ow-rel": "/api/chat/attachment/ava-released",
  "m-left": "/api/chat/attachment/ava-left",
};
// Every id the card asks the per-id read about, across both accessors.
const lookedUp = new Set<string>();
vi.mock("../hooks/useWorkerCodenames", () => ({
  useWorkerCodenames: (ids: readonly string[]) => {
    ids.forEach((id) => lookedUp.add(id));
    return new Map(
      ids.filter((id) => id in UNLISTED_NAMES).map((id) => [id, UNLISTED_NAMES[id]]),
    );
  },
  useWorkerAvatarUrls: (ids: readonly string[]) => {
    ids.forEach((id) => lookedUp.add(id));
    return new Map(
      ids.filter((id) => id in UNLISTED_AVATARS).map((id) => [id, UNLISTED_AVATARS[id]]),
    );
  },
}));

let seq = 0;

function mkTask(over: Partial<MockTaskRow>): MockTaskRow {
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

function expandCards(scope: ParentNode = document) {
  const cards =
    scope instanceof HTMLElement && scope.dataset.testid === "task-card"
      ? [scope]
      : Array.from(scope.querySelectorAll<HTMLElement>('[data-testid="task-card"]'));
  cards.forEach((c) => fireEvent.click(c));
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
  lookedUp.clear();
});

describe("TaskCard 卡頭對齊 owner spec (T-705e)", () => {
  it("shows identity-chip avatars", async () => {
    __injectMockTask(mkTask({ title: "無頭像" }));
    __injectMockTask(
      mkTask({ title: "外包無頭像", executorKind: "outsource", executorId: "" })
    );
    const { findAllByTestId } = renderPage();
    const cards = await findAllByTestId("task-card");
    const staff = cards.find(
      (card) =>
        card.querySelector(".task-card__title")?.textContent?.trim() === "無頭像",
    )!;
    expect(
      staff.querySelector('[data-testid="task-assignee-link"] .avatar')
    ).toBeTruthy();
  });

  it("renders the task id as a #<task id> badge with the checkbox glyph, on the badge row", async () => {
    const task = mkTask({ title: "識別碼徽章" });
    __injectMockTask(task);
    const { findByTestId } = renderPage();
    const badge = await findByTestId("task-no");
    expect(badge.textContent).toContain(`#${task.taskNo}`);
    expect(badge.className).toBe("id-chip");
    // the ☑ glyph is an inline svg inside the badge.
    expect(badge.querySelector("svg")).toBeTruthy();
    // v2 (owner 2026-07-17): the badge lives on the fixed badge row between
    // the priority chip and the status badge — no field label, not on the
    // title line, not in the meta stack.
    expect(badge.closest(".task-card__badge-row")).toBeTruthy();
    expect(badge.closest(".task-card__title-line")).toBeNull();
    expect(badge.closest(".card-meta")).toBeNull();
  });

  it("#no and 識別鍵 live in the head; the dep marker keeps its own block", async () => {
    const blocker = mkTask({ title: "擋路的", taskNo: "T-7d40" });
    __injectMockTask(blocker);
    const task = mkTask({ title: "有識別鍵的", dedupeKey: "PO-42", deps: [blocker.id] });
    __injectMockTask(task);

    const { findAllByTestId } = renderPage();
    const cards = await findAllByTestId("task-card");
    const card = cards.find((c) =>
      c.querySelector(".task-card__title")?.textContent?.includes("有識別鍵的")
    )!;

    // 識別鍵 value shown in the head (non-URL → plain span chip).
    expect(card.querySelector('[data-testid="task-key"]')?.textContent).toBe(
      "PO-42"
    );
    // The dep marker still says who is blocking (v6 restyled it, T-1d82 added
    // the title + jump — see TaskCard.t17be.test.tsx — but the 編號 is
    // unchanged, and that is what this header test is about).
    expect(
      card.querySelector('[data-testid="task-dep"] .task-card__dep-no')
        ?.textContent
    ).toBe("等 #T-7d40");
  });

  it("shows 到期日 / 手冊 / 識別鍵 under their labels on the collapsed card (the assignee is the block above the title), and adds 產物 / 建立者 right under 手冊 only while the card is expanded", async () => {
    __injectMockTaskType({ typeKey: "sync-jira", displayName: "", purpose: "" });
    const link = (id: string) =>
      ({ id, kind: "link", url: `https://x.test/${id}`, name: id }) as unknown as TaskArtifactView;
    __injectMockTask(
      mkTask({
        artifacts: [link("ta-1"), link("ta-2")],
        title: "四欄齊全",
        typeKey: "sync-jira",
        // A creator different from the executor keeps the 建立者 row (T-17be).
        creatorId: "owner",
        dedupeKey: "PROJ-1421",
      })
    );
    const { findByTestId } = renderPage();
    const card = await findByTestId("task-card");
    const meta = card.querySelector(".card-meta")!;
    const labels = () =>
      Array.from(meta.querySelectorAll(".card-meta__label")).map(
        (n) => n.textContent
      );
    expect(labels()).toEqual(["到期日", "手冊", "識別鍵"]);
    expect(meta.querySelector('[data-testid="task-type-link"]')).toBeTruthy();

    expect(meta.querySelector('[data-testid="task-meta-more"]')).toBeNull();
    expect(card.querySelector('[data-testid="task-meta-more-toggle"]')).toBeNull();
    expect(card.textContent).not.toContain("更多");

    fireEvent.click(card);
    expect(card.getAttribute("aria-expanded")).toBe("true");
    expect(labels()).toEqual(["到期日", "手冊", "產物", "建立者", "識別鍵"]);
    const region = meta.querySelector('[data-testid="task-meta-more"]')!;
    const typeValue = meta.querySelector('[data-testid="task-type-link"]')!;
    expect(meta.querySelector(".task-card__due-row")!.nextElementSibling!.textContent).toBe("手冊");
    expect(typeValue.nextElementSibling).toBe(region);
    expect(
      region.querySelector('[data-testid="task-artifacts-badge"]')?.textContent
    ).toBe("2 個");
    expect(region.querySelector('[data-testid="task-creator"]')?.textContent).toBe(
      "owner"
    );

    fireEvent.click(card);
    expect(labels()).toEqual(["到期日", "手冊", "識別鍵"]);
  });

  it("the expanded card leaves out the 產物 row when the task has no artifacts", async () => {
    __injectMockTask(mkTask({ title: "沒有產物", creatorId: "owner" }));
    const { findByTestId } = renderPage();
    const card = await findByTestId("task-card");
    expandCards(card);
    const labels = Array.from(card.querySelectorAll(".card-meta__label")).map(
      (n) => n.textContent
    );
    expect(labels).toEqual(["到期日", "手冊", "建立者"]);
    expect(card.querySelector('[data-testid="task-artifacts-badge"]')).toBeNull();
  });

  it("renders a URL 識別鍵 as an external-link chip in the head", async () => {
    __injectMockTask(
      mkTask({ title: "連結鍵", dedupeKey: "https://github.com/x/y/pull/9" })
    );
    const { findByTestId } = renderPage();
    const link = await findByTestId("task-key-link");
    expect(link.getAttribute("href")).toBe("https://github.com/x/y/pull/9");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.classList.contains("card-meta__chip")).toBe(true);
  });

  it("the 手冊 value is a chip with the gear inside on the collapsed card; clicking jumps to the type's settings hub without expanding the card; ad-hoc is plain", async () => {
    __injectMockTaskType({ typeKey: "review-pr", displayName: "", purpose: "" });
    __injectMockTask(mkTask({ title: "有類型", typeKey: "review-pr" }));
    __injectMockTask(mkTask({ title: "自由代辦", typeKey: "" }));

    const { findAllByTestId } = renderPage();
    const cards = await findAllByTestId("task-card");
    const byTitle = (title: string) =>
      cards.find((c) =>
        c.querySelector(".task-card__title")?.textContent?.includes(title)
      )!;

    // ad-hoc: plain chip, not a link.
    const adhoc = byTitle("自由代辦");
    const adhocRow = adhoc.querySelector('[data-testid="task-type-row"]')!;
    expect(adhocRow).toBeTruthy();
    expect(adhoc.querySelector('[data-testid="task-type-link"]')).toBeNull();
    // No settings page to jump to → no gear; otherwise the chip advertises a
    // click that does nothing (T-0f7c).
    expect(adhocRow.tagName).not.toBe("BUTTON");
    expect(adhocRow.querySelector("svg")).toBeNull();

    // typed: a chip carrying the gear icon that deep-links into settings.
    const typed = byTitle("有類型");
    const link = typed.querySelector<HTMLButtonElement>(
      '[data-testid="task-type-link"]'
    )!;
    expect(link.classList.contains("card-meta__chip")).toBe(true);
    expect(link.querySelector("svg")).toBeTruthy();
    fireEvent.click(link);
    expect(window.location.hash).toBe("#settings/manuals/review-pr");
    expect(typed.getAttribute("aria-expanded")).toBe("false");
  });

  it("the 手冊 chip shows the manual's DISPLAY name; a keyless manual / deleted manual falls back to the raw key (T-fa76)", async () => {
    __injectMockTaskType({
      typeKey: "tm-aaaabbbbcccc",
      displayName: "審查 PR",
      purpose: "",
    });
    __injectMockTask(mkTask({ title: "有顯示名", typeKey: "tm-aaaabbbbcccc" }));
    __injectMockTask(mkTask({ title: "手冊已刪", typeKey: "gone-type" }));

    const { findAllByTestId } = renderPage();
    const cards = await findAllByTestId("task-card");
    expandCards();
    const byTitle = (title: string) =>
      cards.find((c) =>
        c.querySelector(".task-card__title")?.textContent?.includes(title)
      )!;

    // Display name in the chip text; the system key stays out of the UI.
    const named = byTitle("有顯示名").querySelector(
      '[data-testid="task-type"]'
    )!;
    expect(named.textContent).toBe("審查 PR");
    expect(named.getAttribute("data-hint")).toBeNull();

    // No manual to resolve → honest raw-key fallback (jump still works).
    const gone = byTitle("手冊已刪").querySelector(
      '[data-testid="task-type"]'
    )!;
    expect(gone.textContent).toBe("gone-type");
  });

  it("the assignee block under the first line shows the bare member name in bold and the role under it, and its avatar opens the assignee's chat seeded with the task prefix", async () => {
    const task = mkTask({ title: "傳給負責人", executorId: "mira" });
    __injectMockTask(task);
    const { findByTestId } = renderPage();
    const block = await findByTestId("task-assignee-row");
    const card = await findByTestId("task-card");
    expect(block.className).toBe("person-block");
    expect(block.previousElementSibling!.className).toBe("task-card__head-top");
    expect(block.nextElementSibling!.className).toBe("task-card__title-line");
    expect(block.querySelector('[data-testid="task-executor"]')?.textContent).toBe("Mira");
    expect(block.querySelector('[data-testid="task-executor"]')?.className).toBe("person-block__name");
    expect(block.querySelector(".person-block__sub")?.textContent).not.toBe("");
    expect(card.querySelector(".card-meta")?.textContent ?? "").not.toContain("負責人");
    const link = await findByTestId("task-assignee-link");
    expect([link.tagName, link.getAttribute("aria-label")]).toEqual(["BUTTON", "傳訊息給負責人"]);
    fireEvent.click(link);
    expect(window.location.hash).toBe(
      `#office/chat/mira/compose/${encodeURIComponent(task.taskNo)}`
    );
  });

  it("the assignee's avatar is their default one while they are online and busy", async () => {
    __updateMockMember("mira", {
      presence: "online",
      activity: { state: "busy", busy_since: null, main_state: "idle", subagents: [], waits: [], ts: 1 },
      avatar_url: "/api/chat/attachment/mira",
      avatar_state_urls: { idle: "/api/chat/attachment/mira-idle", waiting: "", busy: "/api/chat/attachment/mira-busy" },
    });
    __injectMockTask(mkTask({ title: "看狀態", executorId: "mira" }));
    const { findByTestId } = renderPage();
    const link = await findByTestId("task-assignee-link");
    const shown = () => link.querySelector(".avatar__img")?.getAttribute("src");
    await waitFor(() => expect(shown()).toBe("/api/chat/attachment/mira"));
  });

  it("外包 executor chip shows the bare 代號 — no 外包 prefix, model or effort — and so does the message box", async () => {
    const task = mkTask({
      title: "外包負責",
      executorKind: "outsource",
      executorId: "ow-7",
    });
    __injectMockTask(task);
    __injectMockOutsourceWorker({
      id: "ow-7",
      codename: "O-7",
      model: "Opus 4.6",
      effort: "high",
      taskId: task.id,
    });
    const { findByTestId } = renderPage();
    expect((await findByTestId("task-executor")).textContent).toBe("O-7");
    expect((await findByTestId("task-assignee-link")).getAttribute("aria-label")).toBe("傳訊息給負責人");
    expect((await findByTestId("task-msg-input")).getAttribute("placeholder")).toBe(
      "傳訊息給 O-7…"
    );
  });

  it("a task handed over to another 外包 names the new one while the previous one is still listed", async () => {
    const task = mkTask({
      title: "外包轉派中",
      executorKind: "outsource",
      executorId: "ow-new",
      reassignedFrom: "ow-old",
      reassignedFromKind: "outsource",
    });
    __injectMockTask(task);
    for (const [id, codename] of [["ow-old", "T-5-2"], ["ow-new", "T-5-3"]]) {
      __injectMockOutsourceWorker({ id, codename, model: "", effort: "", taskId: task.id });
    }
    const { findByTestId } = renderPage();
    expect((await findByTestId("task-executor")).textContent).toBe("T-5-3");
    expect((await findByTestId("task-previous-assignee")).textContent).toBe("T-5-2");
    expect((await findByTestId("task-msg-input")).getAttribute("placeholder")).toBe(
      "傳訊息給 T-5-3…"
    );
  });

  it("an executor missing from the live lists shows its name from the lazy cache, the raw id only when unresolvable, and opens its chat", async () => {
    __injectMockTask(
      mkTask({
        title: "外包已釋出",
        executorKind: "outsource",
        executorId: "ow-rel",
      })
    );
    const dismissed = mkTask({ title: "正職已離開", executorId: "m-left" });
    __injectMockTask(dismissed);
    __injectMockTask(mkTask({ title: "查無負責人", executorId: "m-unknown" }));

    const { findAllByTestId } = renderPage();
    const cards = await findAllByTestId("task-card");
    const byTitle = (title: string) =>
      cards.find((c) =>
        c.querySelector(".task-card__title")?.textContent?.includes(title)
      )!;
    const executorOf = (title: string) =>
      byTitle(title).querySelector('[data-testid="task-assignee-link"]') &&
      byTitle(title).querySelector('[data-testid="task-executor"]')?.textContent;

    expect(executorOf("外包已釋出")).toBe("R-2");
    expect(executorOf("正職已離開")).toBe("阿哲");
    expect(executorOf("查無負責人")).toBe("m-unknown");
    expect(
      byTitle("正職已離開")
        .querySelector('[data-testid="task-assignee-link"] .avatar__img')
        ?.getAttribute("src")
    ).toBe("/api/chat/attachment/ava-left");

    fireEvent.click(byTitle("正職已離開").querySelector(".task-card__title")!);
    expect(
      (await findAllByTestId("task-transition")).map((n) => n.textContent)
    ).toEqual(["等待 阿哲 建立 Steps"]);

    fireEvent.click(
      byTitle("正職已離開").querySelector('[data-testid="task-assignee-link"]')!
    );
    expect(window.location.hash).toBe(
      `#office/chat/m-left/compose/${encodeURIComponent(dismissed.taskNo)}`
    );
  });

  it("under an executor that has left (released 外包, dismissed 正職, or unresolvable) the card renders no message box, while a listed executor keeps it", async () => {
    __injectMockTask(
      mkTask({ title: "外包已釋出", executorKind: "outsource", executorId: "ow-rel" })
    );
    __injectMockTask(mkTask({ title: "正職已離開", executorId: "m-left" }));
    __injectMockTask(mkTask({ title: "查無負責人", executorId: "m-unknown" }));
    __injectMockTask(mkTask({ title: "正職在職", executorId: "mira" }));

    const { findAllByTestId } = renderPage();
    const cards = await findAllByTestId("task-card");
    const boxOf = (title: string) => {
      const card = cards.find((c) =>
        c.querySelector(".task-card__title")?.textContent?.includes(title)
      )!;
      return ["task-msg-attach", "task-msg-input", "task-msg-send"].filter(
        (id) => card.querySelector(`[data-testid="${id}"]`) !== null
      );
    };

    await waitFor(() => expect(boxOf("正職已離開")).toEqual([]));
    expect(boxOf("外包已釋出")).toEqual([]);
    expect(boxOf("查無負責人")).toEqual([]);
    expect(boxOf("正職在職")).toEqual([
      "task-msg-attach",
      "task-msg-input",
      "task-msg-send",
    ]);
  });

  it("while the roster has not loaded yet an executor missing from it keeps the message box", async () => {
    const roster = vi.spyOn(api, "listMembers").mockReturnValue(new Promise(() => {}));
    try {
      __injectMockTask(mkTask({ title: "名冊未到", executorId: "mira" }));
      const { findByTestId } = renderPage();
      await findByTestId("task-card");
      expect(await findByTestId("task-msg-input")).toBeTruthy();
      expect(roster).toHaveBeenCalled();
    } finally {
      roster.mockRestore();
    }
  });

  it("when the roster read fails an executor missing from it keeps the message box", async () => {
    const roster = vi
      .spyOn(api, "listMembers")
      .mockRejectedValue(new Error("roster unavailable"));
    try {
      __injectMockTask(mkTask({ title: "名冊讀不到", executorId: "mira" }));
      const { findByTestId } = renderPage();
      await findByTestId("task-card");
      await waitFor(() => expect(roster).toHaveBeenCalled());
      // Let the rejection settle into useMembers' error state before judging.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(await findByTestId("task-msg-input")).toBeTruthy();
    } finally {
      roster.mockRestore();
    }
  });

  it("a released 外包 or dismissed 正職 前任 shows its name from the lazy cache, not the raw id", async () => {
    __injectMockTask(
      mkTask({
        title: "外包轉派後",
        reassignedFrom: "ow-rel",
        reassignedFromKind: "outsource",
      })
    );
    __injectMockTask(
      mkTask({
        title: "正職轉派後",
        reassignedFrom: "m-left",
        reassignedFromKind: "staff",
      })
    );
    const { findAllByTestId } = renderPage();
    const cards = await findAllByTestId("task-card");
    const previousOf = (title: string) =>
      cards
        .find((c) =>
          c.querySelector(".task-card__title")?.textContent?.includes(title)
        )!
        .querySelector('[data-testid="task-previous-assignee"]')?.textContent;
    expect(previousOf("外包轉派後")).toBe("R-2");
    expect(previousOf("正職轉派後")).toBe("阿哲");
  });

  it("未指派 assignee block is plain text (no avatar, no chat to open, no button), and 轉派 stays on the first line", async () => {
    __injectMockTask(
      mkTask({ title: "未指派", executorKind: "outsource", executorId: "" })
    );
    const { findByTestId } = renderPage();
    const row = await findByTestId("task-assignee-row");
    expect(row.querySelector(".person-block__avatar")).toBeNull();
    expect(row.querySelectorAll("button")).toHaveLength(0);
    expect((await findByTestId("task-reassign")).closest(".task-card__head-top")).not.toBeNull();
    expect(
      row.querySelector('[data-testid="task-executor"]')?.textContent
    ).toBe("未指派");
  });

  // ── spec ① 兩排對調 (owner 2026-07-17「這兩排應該要對調」) ───────────────
  // Owner picked the A version off the A/B proposal, OVERRULING the B version a
  // previous round had recommended — and "B was recommended" is written down in
  // the history, so a later reader is one plausible-looking edit away from
  // putting the title back on top. Everything else about the head was already
  // pinned, but NOTHING asserted the one thing spec ① actually is: the badge row
  // comes FIRST, the title SECOND.
  //
  // The existing anchor pins (status-menu.test.tsx) only compare siblings INSIDE
  // .task-card__head-top — so hoisting .task-card__title-line back above
  // .task-card__head-top (i.e. restoring the v2 order: title on top, badges
  // under it) leaves head-top's children untouched and every one of them green.
  // These assertions therefore compare at the .task-card__head level, which is
  // the level the swap happens on.
  describe("spec ① 兩排對調: badge 列第一排、標題第二排", () => {
    const assertBadgeRowLeadsTitle = (card: Element) => {
      const head = card.querySelector(".task-card__head")!;
      const badgeRow = card.querySelector(".task-card__badge-row")!;
      const title = card.querySelector(".task-card__title")!;

      // Positive control — an order assertion over an empty/mis-scoped
      // selection is vacuously true forever. Prove the scope is real BEFORE
      // reading anything into the ordering below.
      expect(head).toBeTruthy();
      expect(badgeRow).toBeTruthy();
      expect(title).toBeTruthy();
      expect(head.contains(badgeRow)).toBe(true);
      expect(head.contains(title)).toBe(true);
      // …and that they are genuinely two separate rows. Nesting the title
      // inside the badge row would also satisfy DOCUMENT_POSITION_FOLLOWING,
      // so exclude containment explicitly rather than trusting the bitmask.
      expect(badgeRow.contains(title)).toBe(false);
      expect(title.closest(".task-card__badge-row")).toBeNull();

      // THE spec: badge row precedes the title in the head. Compare the head's
      // own children (the rows), not the leaves — that is the axis the v2→v4
      // swap moved.
      const rowOf = (n: Element) =>
        [...head.children].find((c) => c === n || c.contains(n))!;
      const rows = [...head.children];
      expect(rows.indexOf(rowOf(badgeRow))).toBeGreaterThanOrEqual(0);
      expect(rows.indexOf(rowOf(badgeRow))).toBeLessThan(
        rows.indexOf(rowOf(title))
      );
      expect(
        badgeRow.compareDocumentPosition(title) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    };

    it("a live card leads with the badge row and drops the title to row 2", async () => {
      __injectMockTask(mkTask({ title: "對調的活卡" }));
      const { findByTestId } = renderPage();
      assertBadgeRowLeadsTitle(await findByTestId("task-card"));
    });

    it("holds the swapped order while expanded", async () => {
      __injectMockTask(mkTask({ title: "展開仍對調" }));
      const { findByTestId } = renderPage();
      const card = await findByTestId("task-card");
      fireEvent.click(card.querySelector(".task-card__title")!);
      expect(card.getAttribute("aria-expanded")).toBe("true");
      assertBadgeRowLeadsTitle(card);
    });

    it("the ☑ #<task id> badge — the row's leader — sits above the title, not under it", async () => {
      const task = mkTask({ title: "編號在標題上面" });
      __injectMockTask(task);
      const { findByTestId } = renderPage();
      const card = await findByTestId("task-card");
      const badge = card.querySelector('[data-testid="task-no"]')!;
      const title = card.querySelector(".task-card__title")!;
      expect(badge).toBeTruthy();
      expect(title).toBeTruthy();
      expect(badge.contains(title)).toBe(false);
      expect(
        badge.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      // The whole badge row — 編號 · 優先權 · 狀態 — is above the title, not
      // just its first chip.
      for (const id of ["task-no", "task-priority", "task-status"]) {
        const chip = card.querySelector(`[data-testid="${id}"]`)!;
        expect(chip).toBeTruthy();
        expect(
          chip.compareDocumentPosition(title) &
            Node.DOCUMENT_POSITION_FOLLOWING
        ).toBeTruthy();
      }
    });
  });

  describe("建立者 resolution + fallback", () => {
    it('empty creator (old task) renders "-", not clickable', async () => {
      __injectMockTask(mkTask({ title: "老任務", creatorId: "" }));
      const { findByTestId } = renderPage();
      expandCards(await findByTestId("task-card"));
      const row = await findByTestId("task-creator-row");
      expect(row.tagName).not.toBe("BUTTON");
      expect(
        row.querySelector('[data-testid="task-creator"]')?.textContent
      ).toBe("-");
    });

    it("a roster-member creator shows the name and opens their chat", async () => {
      // executorId must differ from creatorId or T-17be hides the row (that
      // rule has its own test); "Mira 建立" is about resolution + the jump.
      const task = mkTask({
        title: "Mira 建立",
        creatorId: "mira",
        executorId: "someone-else",
      });
      __injectMockTask(task);
      const { findByTestId } = renderPage();
      expandCards(await findByTestId("task-card"));
      const link = await findByTestId("task-creator-link");
      expect(
        link.querySelector('[data-testid="task-creator"]')?.textContent
      ).toBe("Mira");
      fireEvent.click(link);
      expect(window.location.hash).toBe(
        `#office/chat/mira/compose/${encodeURIComponent(task.taskNo)}`
      );
    });

    it("a live outsource-worker creator shows its bare 代號 and is clickable", async () => {
      const task = mkTask({ title: "外包建立", creatorId: "ow-3" });
      __injectMockTask(task);
      __injectMockOutsourceWorker({
        id: "ow-3",
        codename: "O-3",
        model: "Opus 4.6",
        effort: "high",
        taskId: "some-other-task",
      });
      const { findByTestId } = renderPage();
      expandCards(await findByTestId("task-card"));
      const link = await findByTestId("task-creator-link");
      expect(
        link.querySelector('[data-testid="task-creator"]')?.textContent
      ).toBe("O-3");
      fireEvent.click(link);
      expect(window.location.hash).toBe("#office/chat/ow-3/compose/" +
        encodeURIComponent(task.taskNo));
    });

    it("a released 外包 or dismissed 正職 creator shows its name from the lazy cache and opens its chat", async () => {
      __injectMockTask(mkTask({ title: "已釋出建立", creatorId: "ow-rel" }));
      const dismissed = mkTask({ title: "已離開建立", creatorId: "m-left" });
      __injectMockTask(dismissed);
      const { findAllByTestId } = renderPage();
      const cards = await findAllByTestId("task-card");
      expandCards();
      const creatorLinkOf = (title: string) =>
        cards
          .find((c) =>
            c.querySelector(".task-card__title")?.textContent?.includes(title)
          )!
          .querySelector('[data-testid="task-creator-link"]')!;

      expect(creatorLinkOf("已釋出建立").textContent).toBe("R-2");
      expect(creatorLinkOf("已離開建立").textContent).toBe("阿哲");
      expect(
        creatorLinkOf("已離開建立").querySelector(".avatar__img")?.getAttribute("src")
      ).toBe("/api/chat/attachment/ava-left");
      fireEvent.click(creatorLinkOf("已離開建立"));
      expect(window.location.hash).toBe(
        `#office/chat/m-left/compose/${encodeURIComponent(dismissed.taskNo)}`
      );
    });

    it("an UNRESOLVABLE outsource creator falls back to the raw id, still clickable", async () => {
      const task = mkTask({ title: "查無建立者", creatorId: "ow-9" });
      __injectMockTask(task); // neither live nor cache-resolvable → raw id
      const { findByTestId } = renderPage();
      expandCards(await findByTestId("task-card"));
      const link = await findByTestId("task-creator-link");
      expect(
        link.querySelector('[data-testid="task-creator"]')?.textContent
      ).toBe("ow-9");
    });

    it('a non-member/non-worker creator ("owner", an unresolvable staff id) is plain text, not clickable', async () => {
      __injectMockTask(mkTask({ title: "老闆建立", creatorId: "owner" }));
      __injectMockTask(mkTask({ title: "查無正職建立", creatorId: "m-unknown" }));
      const { findAllByTestId } = renderPage();
      const cards = await findAllByTestId("task-card");
      expandCards();
      const creatorOf = (title: string) =>
        cards.find((c) =>
          c.querySelector(".task-card__title")?.textContent?.includes(title)
        )!;

      for (const [title, text] of [
        ["老闆建立", "owner"],
        ["查無正職建立", "m-unknown"],
      ]) {
        const card = creatorOf(title);
        expect(card.querySelector('[data-testid="task-creator-link"]')).toBeNull();
        expect(
          card.querySelector(
            '[data-testid="task-creator-row"] [data-testid="task-creator"]'
          )?.textContent
        ).toBe(text);
      }
      // Executor "mira" is listed, "owner" is never a member and 前任 is "":
      // only the one id no list could answer is read.
      expect([...lookedUp]).toEqual(["m-unknown"]);
    });
  });
});

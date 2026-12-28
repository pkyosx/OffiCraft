// 外包 panel (M3 SPEC §4). Locked here — the acceptance behaviors:
//   1. A row is three lines: the name with the unread badge at the right end /
//      the warning marks and the task type / the task title. A worker named
//      after its task has the open-task icon beside its name; an O- 代號 has the
//      clickable task-id chip before the type. NO model name, NO 識別鍵, NO
//      status word.
//   2. Ordering 依任務建立時間新→舊 (the bound TASK's created_ts, not the
//      worker's own mint stamp).
//   3. T-66a8: the 外包 content lives behind the top 外包 tab (the sidebar
//      switches 正職/外包). The 「N 人 · 上限 M」 count moved to that tab's
//      sub-line; there is no more per-panel head/collapse toggle.
//   4. Clicking a row opens a CHAT CHANNEL with that worker: the worker id
//      rides the SAME chatId hash slot (#office/chat/<ow-id>) and the chat
//      header shows the codename (the member ChatArea, reused) over the
//      shared OutsourceTaskLine (no dot); the task-id chip or the open-task
//      icon (row or header) instead jumps to the task card (#tasks/<taskId>).
//   5. The 招攬新成員 button (sidebar bottom) opens the cap popover on the
//      外包 tab (PATCH /api/settings); 0 annotates 已暫停指派. (No gear on the
//      task line — the 任務類型 ⚙ was deleted 2026-07-17.)
//   6. A worker with unread owner-bound chat carries the member-card unread
//      badge (owner report 2026-07-14: 外包也要有未讀紅點).
//
// Rendered through OfficePage so the row-click → hash route → ChatArea chain
// is the REAL wiring, not a stub.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, render, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { zh } from "../i18n/locales/zh";
import { OfficePage } from "./OfficePage";
import { ReplyCardsProvider } from "../hooks/useReplyCards";
import {
  __resetMock,
  __injectMockTask,
  __injectMockTaskType,
  __injectMockChat,
  __injectMockOutsourceWorker,
} from "../api/mock";
import { api } from "../api";
import type { TaskView, OutsourceWorkerView } from "../api/adapter";
import { clearLocale, useEnglishLocale } from "../test/effortOptions";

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
    executorKind: "outsource",
    executorId: `ow-${seq}`,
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

function mkWorker(over: Partial<OutsourceWorkerView>): OutsourceWorkerView {
  seq += 1;
  return {
    id: `ow-${seq}`,
    codename: `O-${seq}`,
    model: "Opus 4.6",
    effort: "high",
    taskId: `task-${seq}`,
    taskTitle: "",
    taskStatus: "in_progress",
    createdTs: Date.now() / 1000 - 600,
    ...over,
  };
}

function renderOffice() {
  return render(
    <I18nProvider>
      <ReplyCardsProvider><OfficePage /></ReplyCardsProvider>
    </I18nProvider>
  );
}

// T-66a8: the 外包 worker list now lives behind the 外包 tab (the sidebar
// switches 正職/外包 by a top tab). Every worker-list assertion first switches
// to that tab. The tab button renders synchronously (not gated on the fetch),
// so this is safe before the rows load in.
function renderOutsource() {
  const utils = renderOffice();
  fireEvent.click(utils.getByTestId("office-tab-outsource"));
  return utils;
}

beforeEach(() => {
  __resetMock();
  clearLocale();
  window.location.hash = "";
  // jsdom has no scrollIntoView; ChatArea's entry positioning calls it once a
  // thread renders (the worker-chat tests) — stub like the ChatArea suites.
  Element.prototype.scrollIntoView = vi.fn();
});

describe("OutsourcePanel", () => {
  it("renders the avatar with its corner presence 點, 代號 / [task-id chip → task type] one line + the task TITLE line (T-3451) — NO model·識別鍵·狀態字; a built-in type reads in English in the English UI", async () => {
    const now = Date.now() / 1000;
    const task = mkTask({
      id: "t-a",
      taskNo: "T-9c21",
      title: "修 PR 回饋",
      typeKey: "review-pr",
      dedupeKey: "https://github.com/x/y/pull/482",
      createdTs: now,
    });
    __injectMockTask(task);
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-a",
        codename: "O-7",
        model: "Opus 4.6",
        taskId: "t-a",
        taskTitle: "修 PR 回饋",
        taskStatus: "in_progress",
        presence: "online",
      })
    );

    const { findByTestId, unmount } = renderOutsource();
    const row = await findByTestId("outsource-row-ow-a");
    expect(row.querySelector(".outsource-row__codename")!.textContent).toBe("O-7");
    // The PRESENCE dot is on the avatar's corner (PresenceAvatar, the same on
    // every identity surface), beside the detail button rather than inside it;
    // line 2 is the task-id chip then the bound task's TYPE.
    const taskLine = await findByTestId("outsource-task-line-ow-a");
    const chip = within(taskLine).getByTestId("outsource-task-ow-a");
    const typeLine = within(taskLine).getByTestId("outsource-type-ow-a");
    const dot = within(row).getByTestId("outsource-presence-ow-a");
    expect(dot.className).toContain("lifecycle-dot--online-awake");
    expect(dot.getAttribute("aria-label")).toBe(zh.office.presence["online-awake"]);
    expect(dot.getAttribute("style")).toBeNull();
    expect(dot.closest(".presence-avatar")!.querySelector(":scope > .outsource-row__avatar-btn")).not.toBeNull();
    expect(dot.closest("button")).toBeNull();
    expect(taskLine.querySelector(".lifecycle-dot")).toBeNull();
    expect(taskLine.firstElementChild).toBe(chip);
    expect(typeLine.parentElement).toBe(taskLine);
    expect(
      chip.compareDocumentPosition(typeLine) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(chip.textContent).toBe("#T-9c21");
    expect(typeLine.textContent).toBe("review-pr");
    expect(typeLine.querySelector(".lifecycle-dot")).toBeNull();
    // line 3 (T-3451, owner 2026-07-23 REVERSES the 2026-07-16 "no title" rule):
    // the bound task's real TITLE now rides its own line, with the full text on
    // its hint (hover). The TYPE line stays the type — the title is a
    // SEPARATE element, not folded into it.
    const titleLine = within(row).getByTestId("outsource-task-title-ow-a");
    expect(titleLine.textContent).toBe("修 PR 回饋");
    expect(titleLine.getAttribute("data-hint")).toBe("修 PR 回饋");
    expect(typeLine.textContent).not.toContain("修 PR 回饋");
    // …and never the model / 識別鍵 / status word (those stay off the row).
    expect(row.textContent).not.toContain("Opus");
    expect(row.textContent).not.toContain("github.com");
    expect(row.textContent).not.toContain("進行中");

    unmount();
    useEnglishLocale();
    __injectMockTask(mkTask({ id: "t-b", typeKey: "builtin-role-design" }));
    __injectMockOutsourceWorker(mkWorker({ id: "ow-b", taskId: "t-b" }));
    renderOutsource();
    expect((await screen.findByTestId("outsource-type-ow-b")).textContent).toBe("Create / edit role");
  });

  it.each([
    ["the task's first worker", "T-1002"],
    ["the task's second worker", "T-1002-2"],
  ])("%s: name, open-task icon and 99+ on line 1, warning mark and type on line 2, title on line 3; the icon opens the task, the row the chat", async (_case, codename) => {
    __injectMockTaskType({ typeKey: "tm-dev", displayName: "OffiCraft · 開發", purpose: "" });
    __injectMockTask(mkTask({ id: "T-1002", taskNo: "T-1002", title: "新增外部請示卡", typeKey: "tm-dev" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-named",
        codename,
        taskId: "T-1002",
        taskTitle: "新增外部請示卡",
        presence: "online",
        runtimeLoginWarnings: [
          { machineId: "mac-1", machineName: "Mac Studio", runtime: "codex", pending: false },
        ],
      }),
    );
    for (let i = 0; i < 100; i += 1) {
      __injectMockChat({
        id: `named-${i}`,
        from: "ow-named",
        to: "owner",
        body: "回報",
        ts: Date.now() / 1000 - 30,
        attachments: [],
        replyCardId: null,
      });
    }

    const { findByTestId } = renderOutsource();
    const row = await findByTestId("outsource-row-ow-named");
    await findByTestId("outsource-unread-ow-named");
    const lines = Array.from(row.querySelector(".outsource-row__body")!.children);
    expect(lines.map((line) => line.textContent)).toEqual([
      `${codename}99+`,
      "OffiCraft · 開發",
      "新增外部請示卡",
    ]);
    const open = within(lines[0] as HTMLElement).getByTestId("outsource-task-ow-named");
    expect(open.previousElementSibling!.textContent).toBe(codename);
    expect(open.nextElementSibling!.textContent).toBe("99+");
    expect(open.getAttribute("aria-label")).toBe("開啟任務詳情");
    expect(open.querySelector("svg")).not.toBeNull();
    expect(within(lines[1] as HTMLElement).queryAllByRole("button")).toEqual([]);
    expect(lines[1].firstElementChild).toBe(within(row).getByTestId("runtime-login-warning"));

    // A cancelled key press would not press the button.
    for (const key of ["Enter", " "]) expect(fireEvent.keyDown(open, { key })).toBe(true);
    expect(window.location.hash).not.toContain("#office/chat/");
    fireEvent.click(open);
    expect(window.location.hash).toBe("#tasks/T-1002");
    fireEvent.click(row);
    expect(window.location.hash).toBe("#office/chat/ow-named");
  });

  it("a row with nothing unread keeps the badge's place, so the name does not move when a message arrives", async () => {
    __injectMockTask(mkTask({ id: "T-1002", taskNo: "T-1002" }));
    __injectMockOutsourceWorker(mkWorker({ id: "ow-named", codename: "T-1002", taskId: "T-1002" }));

    const { findByTestId } = renderOutsource();
    const line = (await findByTestId("outsource-row-ow-named")).querySelector(".outsource-row__line")!;
    expect(line.lastElementChild!.className).toBe("member-card__unread-slot");
    expect(line.lastElementChild!.textContent).toBe("");
  });

  it("the chat header of a worker named after its task shows the open-task icon right after the name and only the task type under it, and the icon opens the task", async () => {
    __injectMockTask(mkTask({ id: "T-1002", taskNo: "T-1002", typeKey: "review-pr" }));
    __injectMockOutsourceWorker(mkWorker({ id: "ow-named", codename: "T-1002", taskId: "T-1002" }));

    const { findByTestId } = renderOutsource();
    fireEvent.click(await findByTestId("outsource-row-ow-named"));
    const sub = await findByTestId("outsource-chat-sub");
    expect(sub.textContent).toBe("review-pr");
    const open = await findByTestId("outsource-chat-task-ow-named");
    expect(open.parentElement!.className).toBe("chat__header-name");
    expect(open.previousElementSibling!.textContent).toBe("T-1002");
    expect(open.getAttribute("aria-label")).toBe("開啟任務詳情");
    expect(open.querySelector("svg")).not.toBeNull();
    fireEvent.click(open);
    expect(window.location.hash).toBe("#tasks/T-1002");
  });

  // ── presence dot (T-59d6) ────────────────────────────────────────────────
  // The rail row's dot is the worker's REAL presence, painted by the shared
  // LifecycleDot. Locked per state, on BOTH channels:
  //   · the VISUAL channel = the lifecycle-dot--<state> class (which is what
  //     picks the --color-dot-* token). Asserting the class is what makes a
  //     mutant that paints a non-online state green go RED — an aria-label-only
  //     assertion would let「四態同色」 pass, which is the exact defect the
  //     reviewer found.
  //   · the A11Y channel = the roster's own presence label (colour is invisible
  //     to a screen reader).
  // Every state is covered, including the two transition states — an untested
  // state is a state a mutant can repaint for free.
  const PRESENCE_CASES: ReadonlyArray<{
    presence: OutsourceWorkerView["presence"];
    visual: keyof typeof zh.office.presence;
  }> = [
    { presence: "online", visual: "online-awake" },
    { presence: "waking", visual: "waking" },
    { presence: "stopping", visual: "stopping" },
    { presence: "stopped", visual: "stopped" },
    { presence: "offline", visual: "offline" },
    // No presence at all (released / older server): honest offline, never green.
    { presence: undefined, visual: "offline" },
  ];

  it.each(PRESENCE_CASES)(
    "paints presence $presence as the $visual dot — distinct colour class + label",
    async ({ presence, visual }) => {
      const task = mkTask({ id: "t-p", taskNo: "T-p" });
      __injectMockTask(task);
      __injectMockOutsourceWorker(
        mkWorker({ id: "ow-p", codename: "P-1", taskId: task.id, presence }),
      );

      const { findByTestId } = renderOutsource();
      const dot = await findByTestId("outsource-presence-ow-p");
      expect(dot.className).toBe(`lifecycle-dot lifecycle-dot--${visual}`);
      expect(dot.getAttribute("aria-label")).toBe(zh.office.presence[visual]);
      // Colour lives in the token layer; a JS inline style would both bypass
      // `lint:tokens` and collapse the states into one grey.
      expect(dot.getAttribute("style")).toBeNull();
      // …and only the ONE live state may wear the online green.
      if (presence !== "online") {
        expect(dot.className).not.toContain("online-awake");
      }
    },
  );

  it("shows the activity icon right before the codename with its summary hint, a still moon hinting 離線 for an offline worker or one without presence, and a still unknown mark hinting 狀態未知 for an online worker without activity", async () => {
    const task = mkTask({ id: "t-i", taskNo: "T-i" });
    __injectMockTask(task);
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-busy",
        codename: "B-1",
        taskId: task.id,
        presence: "online",
        activity: {
          state: "waiting",
          busySince: null,
          subagents: [],
          waits: [{ kind: "schedule", description: "", nextTs: null, recurring: false }],
        },
      }),
    );
    __injectMockOutsourceWorker(mkWorker({ id: "ow-off", codename: "C-1", taskId: task.id, presence: "offline" }));
    __injectMockOutsourceWorker(mkWorker({ id: "ow-none", codename: "E-1", taskId: task.id }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-quiet", codename: "D-1", taskId: task.id, presence: "online", activity: null }),
    );

    const { findByTestId, queryByTestId } = renderOutsource();
    const icon = await findByTestId("activity-icon-ow-busy");
    expect(icon.nextElementSibling!.textContent).toBe("B-1");
    expect(icon.getAttribute("aria-label")).toBe("等待中，查看運行狀況");
    fireEvent.mouseEnter(icon);
    expect(screen.getByRole("tooltip").textContent).toBe(
      "正在等 1 個背景檢查或排程",
    );
    await findByTestId("outsource-row-ow-off");
    expect(queryByTestId("activity-icon-ow-off")).toBeNull();
    expect(queryByTestId("activity-icon-ow-off-unknown")).toBeNull();
    const moon = await findByTestId("activity-icon-ow-off-offline");
    expect(moon.tagName).toBe("SPAN");
    expect(moon.hasAttribute("tabindex")).toBe(false);
    expect(moon.querySelector(".activity-icon__glyph--offline svg")).not.toBeNull();
    expect(moon.nextElementSibling!.textContent).toBe("C-1");
    fireEvent.mouseEnter(moon);
    expect(screen.getByRole("tooltip").textContent).toBe("離線");
    fireEvent.mouseLeave(moon);
    expect(queryByTestId("activity-icon-ow-none")).toBeNull();
    const noPresenceMoon = await findByTestId("activity-icon-ow-none-offline");
    expect(noPresenceMoon.querySelector(".activity-icon__glyph--offline svg")).not.toBeNull();
    expect(noPresenceMoon.nextElementSibling!.textContent).toBe("E-1");
    fireEvent.mouseEnter(noPresenceMoon);
    expect(screen.getByRole("tooltip").textContent).toBe("離線");
    expect(queryByTestId("activity-icon-ow-quiet")).toBeNull();
    expect(queryByTestId("activity-icon-ow-quiet-offline")).toBeNull();
    const unknown = await findByTestId("activity-icon-ow-quiet-unknown");
    expect(unknown.getAttribute("aria-hidden")).toBe("true");
    expect(unknown.tagName).toBe("SPAN");
    expect(unknown.hasAttribute("tabindex")).toBe(false);
    expect(unknown.querySelector(".activity-icon__glyph--unknown svg")).not.toBeNull();
    expect(unknown.nextElementSibling!.textContent).toBe("D-1");
    fireEvent.mouseEnter(unknown);
    expect(screen.getByRole("tooltip").textContent).toBe("狀態未知");
  });

  it("tapping a worker's activity icon opens its 運行狀況 dialog, not its chat; the backdrop closes it", async () => {
    const task = mkTask({ id: "t-d", taskNo: "T-d" });
    __injectMockTask(task);
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-dlg",
        codename: "D-1",
        taskId: task.id,
        presence: "online",
        activity: {
          state: "waiting",
          busySince: null,
          subagents: [],
          waits: [{ kind: "shell", description: "npm test", nextTs: null, recurring: false }],
        },
      }),
    );
    const before = window.location.hash;
    const { findByTestId } = renderOutsource();
    const icon = await findByTestId("activity-icon-ow-dlg");
    fireEvent.click(icon);
    expect(window.location.hash).toBe(before);
    const dialog = screen.getByRole("dialog", { name: "D-1 · 運行狀況" });
    expect(dialog.querySelector(".activity-dialog__head > .mp-activity__state-icon")!.getAttribute("aria-label")).toBe("等待中");
    expect(dialog.querySelector(".mp-activity__head")).toBeNull();
    expect(dialog.querySelector(".mp-activity__summary")).toBeNull();
    expect(Array.from(dialog.querySelectorAll(".mp-activity__row")).map((r) => r.textContent)).toEqual([
      "主代理",
      "shellnpm test",
    ]);
    expect(dialog.querySelector(".mp-activity__row--main .activity-icon__glyph")!.className).toBe(
      "activity-icon__glyph activity-icon__glyph--idle",
    );
    fireEvent.click(dialog);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(icon);
    expect(window.location.hash).toBe(before);
  });

  it("does not paint an assigned but offline worker as live (owner screenshot: X-46)", async () => {
    const task = mkTask({ id: "t-offline", taskNo: "T-offline" });
    __injectMockTask(task);
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-offline",
        codename: "X-46",
        taskId: task.id,
        taskTitle: "尚未啟動的任務",
        // server presence=offline, task not_started, no machine — the exact row
        // the owner screenshotted rendering green.
        presence: "offline",
      }),
    );

    const { findByTestId } = renderOutsource();
    const dot = await findByTestId("outsource-presence-ow-offline");
    expect(dot.className).toContain("lifecycle-dot--offline");
    expect(dot.className).not.toContain("online-awake");
    expect(dot.getAttribute("aria-label")).toBe(zh.office.presence.offline);
  });

  it("under runtime login warnings, the row's task line leads with one exclamation whose hover hint lists each pair on its own line, and a clean row has none", async () => {
    const warned = mkTask({ id: "t-warned", taskNo: "T-warned" });
    const clean = mkTask({ id: "t-clean", taskNo: "T-clean" });
    __injectMockTask(warned);
    __injectMockTask(clean);
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-warned",
        taskId: warned.id,
        presence: "online",
        runtimeLoginWarnings: [
          { machineId: "mac-1", machineName: "Mac Studio", runtime: "codex", pending: false },
          { machineId: "mac-2", machineName: "Mac Mini", runtime: "claude", pending: true },
        ],
      }),
    );
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-clean", taskId: clean.id, presence: "online", runtimeLoginWarnings: [] }),
    );

    const { findByTestId } = renderOutsource();
    const warnedLine = await findByTestId("outsource-task-line-ow-warned");
    const cleanLine = await findByTestId("outsource-task-line-ow-clean");
    const marks = within(warnedLine).getAllByTestId("runtime-login-warning");
    expect(marks).toHaveLength(1);
    expect(marks[0].hasAttribute("title")).toBe(false);
    fireEvent.mouseEnter(marks[0]);
    expect(
      Array.from(screen.getByRole("tooltip").children).map((line) => line.textContent),
    ).toEqual([
      "Mac Studio 未登入 Codex",
      "Mac Mini 未登入 Claude",
      "可到「監控」頁的機器資訊，在 Codex 欄按版本號 →「登入」",
      "可到「監控」頁的機器資訊，在 Claude 欄按版本號 →「登入」",
    ]);
    expect(marks[0].previousElementSibling).toBeNull();
    expect(within(cleanLine).queryByTestId("runtime-login-warning")).toBeNull();
  });

  it("under only a model-call warning, the row's task line leads with the exclamation naming that reason, and a clean row has none", async () => {
    const warned = mkTask({ id: "t-warned", taskNo: "T-warned" });
    const clean = mkTask({ id: "t-clean", taskNo: "T-clean" });
    __injectMockTask(warned);
    __injectMockTask(clean);
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-warned",
        taskId: warned.id,
        presence: "online",
        runtimeLoginWarnings: [],
        modelCallWarnings: [
          {
            runtime: "codex",
            kind: "other",
            code: "contextWindowExceeded",
            resetsAt: null,
            sinceTs: 1_790_000_000,
            accountWide: false,
          },
        ],
      }),
    );
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-clean", taskId: clean.id, presence: "online", modelCallWarnings: [] }),
    );

    const { findByTestId } = renderOutsource();
    const warnedLine = await findByTestId("outsource-task-line-ow-warned");
    const cleanLine = await findByTestId("outsource-task-line-ow-clean");
    const marks = within(warnedLine).getAllByTestId("runtime-login-warning");
    expect(marks).toHaveLength(1);
    fireEvent.mouseEnter(marks[0]);
    expect(screen.getByRole("tooltip").textContent).toBe("Codex 模型呼叫失敗（contextWindowExceeded）");
    expect(marks[0].previousElementSibling).toBeNull();
    expect(within(cleanLine).queryByTestId("runtime-login-warning")).toBeNull();
  });

  it("under Enter or Space on the row's focused login mark, the row does not open the chat, while Enter on the row itself does", async () => {
    const task = mkTask({ id: "t-keys", taskNo: "T-keys" });
    __injectMockTask(task);
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-keys",
        taskId: task.id,
        presence: "online",
        runtimeLoginWarnings: [
          { machineId: "mac-1", machineName: "Mac Studio", runtime: "codex", pending: false },
        ],
      }),
    );

    const { findByTestId } = renderOutsource();
    const row = await findByTestId("outsource-row-ow-keys");
    const mark = within(row).getByTestId("runtime-login-warning");
    const before = window.location.hash;

    act(() => mark.focus());
    expect(document.activeElement).toBe(mark);
    fireEvent.keyDown(mark, { key: "Enter" });
    fireEvent.keyDown(mark, { key: " " });
    expect(window.location.hash).toBe(before);

    fireEvent.keyDown(row, { key: "Enter" });
    expect(window.location.hash).toBe("#office/chat/ow-keys");
  });

  it("under a click on the row's presence dot, its state shows and the row does not open; a click on the row itself still does", async () => {
    const task = mkTask({ id: "t-dot", taskNo: "T-dot" });
    __injectMockTask(task);
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-dot", taskId: task.id, presence: "waking" }),
    );

    const { findByTestId } = renderOutsource();
    const row = await findByTestId("outsource-row-ow-dot");
    const dot = within(row).getByTestId("outsource-presence-ow-dot");
    const before = window.location.hash;

    fireEvent.click(dot);
    expect(
      screen.getAllByRole("tooltip").map((h) => h.textContent),
    ).toEqual(["喚醒中"]);
    expect(window.location.hash).toBe(before);

    fireEvent.click(row);
    expect(window.location.hash).toBe("#office/chat/ow-dot");
  });

  it("the type line shows the manual's DISPLAY name — the raw key stays out of the UI (T-fa76)", async () => {
    __injectMockTaskType({
      typeKey: "tm-aaaabbbbcccc",
      displayName: "審查 PR",
      purpose: "",
    });
    __injectMockTask(
      mkTask({ id: "t-named", typeKey: "tm-aaaabbbbcccc", createdTs: 60 })
    );
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-named", taskId: "t-named" })
    );

    const { findByTestId } = renderOutsource();
    const typeLine = await findByTestId("outsource-type-ow-named");
    expect(typeLine.textContent).toBe("審查 PR");
    // Whole on hover when the line is cut, and still the display name there.
    expect(typeLine.getAttribute("data-hint")).toBe("審查 PR");
  });

  it("an ad-hoc task (typeKey '') reads 自由代辦 on the type line", async () => {
    __injectMockTask(mkTask({ id: "t-adhoc", typeKey: "", createdTs: 50 }));
    __injectMockOutsourceWorker(mkWorker({ id: "ow-adhoc", taskId: "t-adhoc" }));

    const { findByTestId } = renderOutsource();
    const typeLine = await findByTestId("outsource-type-ow-adhoc");
    expect(typeLine.textContent).toBe("自由代辦");
  });

  it("clicking the task-id chip jumps to the task page — not the chat", async () => {
    __injectMockTask(
      mkTask({ id: "t-jump", taskNo: "T-950f", typeKey: "review-pr", createdTs: 70 })
    );
    __injectMockOutsourceWorker(mkWorker({ id: "ow-jump", taskId: "t-jump" }));

    const { findByTestId } = renderOutsource();
    const chip = await findByTestId("outsource-task-ow-jump");
    expect(chip.textContent).toBe("#T-950f");
    fireEvent.click(chip);
    // The chip routes to the task card's locate anchor (owner 2026-07-14:
    // 點 task id 連到該任務頁) and must NOT also open the worker chat.
    expect(window.location.hash).toBe("#tasks/t-jump");
  });

  it("unread worker→owner chat shows the member-card unread badge", async () => {
    __injectMockTask(mkTask({ id: "t-u", createdTs: 90 }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-u", codename: "O-5", taskId: "t-u" })
    );
    // Two INBOUND worker→owner messages past the (absent) watermark — the
    // same unread rule the member roster badge counts (mock unreadCountOf).
    for (const [id, body] of [
      ["m-1", "回報 1"],
      ["m-2", "回報 2"],
    ]) {
      __injectMockChat({
        id,
        from: "ow-u",
        to: "owner",
        body,
        ts: Date.now() / 1000 - 30,
        attachments: [],
        replyCardId: null,
      });
    }

    // "Watched" = window focused (jsdom's hasFocus() is false by default) —
    // pin it true so the SELECTED row's suppression is what's under test.
    const spy = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    try {
      const { findByTestId, queryByTestId } = renderOutsource();
      const badge = await findByTestId("outsource-unread-ow-u");
      expect(badge.textContent).toBe("2");

      // Opening the worker's chat suppresses the badge on the open, watched
      // row (member-card parity — the open, focused thread marks arrivals read,
      // so the badge must never accumulate there).
      fireEvent.click(await findByTestId("outsource-row-ow-u"));
      await waitFor(() =>
        expect(queryByTestId("outsource-unread-ow-u")).toBeNull()
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("worker chat uses the same entry rules as a member chat: unread lands at its divider, read lands at the last message", async () => {
    const now = Date.now() / 1000;
    __injectMockTask(mkTask({ id: "t-entry", createdTs: 91 }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-entry", codename: "O-entry", taskId: "t-entry" }),
    );
    __injectMockChat({
      id: "entry-read",
      from: "ow-entry",
      to: "owner",
      body: "已讀內容",
      ts: now - 31,
      attachments: [],
      replyCardId: null,
    });
    __injectMockChat({
      id: "entry-unread",
      from: "ow-entry",
      to: "owner",
      body: "未讀內容",
      ts: now - 30,
      attachments: [],
      replyCardId: null,
    });
    await api.markChatRead({ peer: "ow-entry", lastReadTs: now - 31 });

    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const unread = renderOutsource();
    fireEvent.click(await unread.findByTestId("outsource-row-ow-entry"));
    await unread.findByText("未讀內容");
    const divider = unread.container.querySelector(".chat__unread-divider");
    expect(divider?.nextElementSibling?.getAttribute("data-msg-id")).toBe(
      "entry-unread",
    );
    // The scroll is one React boundary LATER than the divider: entry
    // positioning only sets firstUnreadId, and ChatArea scrolls in the effect
    // that fires after the divider (its scroll target) has committed. The DOM
    // of that commit is queryable the moment findByText resolves; the commit's
    // passive effect is not — so the call must be awaited, not read.
    await waitFor(() =>
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" }),
    );

    unread.unmount();
    __resetMock();
    window.location.hash = "";
    scrollIntoView.mockClear();
    __injectMockTask(mkTask({ id: "t-read-entry", createdTs: 92 }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-read-entry", codename: "O-read", taskId: "t-read-entry" }),
    );
    __injectMockChat({
      id: "read-last",
      from: "ow-read-entry",
      to: "owner",
      body: "最後一筆",
      ts: now - 20,
      attachments: [],
      replyCardId: null,
    });
    await api.markChatRead({ peer: "ow-read-entry", lastReadTs: now - 20 });
    const read = renderOutsource();
    fireEvent.click(await read.findByTestId("outsource-row-ow-read-entry"));
    await read.findByText("最後一筆");
    // Same boundary as above: the land-at-bottom scroll is the entry-positioning
    // effect of the commit that rendered the thread, so it lands after the DOM
    // findByText observed. Awaiting it also makes the no-divider assertion below
    // meaningful — checked once positioning has actually run, not before.
    await waitFor(() =>
      expect(
        scrollIntoView.mock.instances.some((el) =>
          (el as Element).classList.contains("chat__scroll-anchor"),
        ),
      ).toBe(true),
    );
    expect(read.container.querySelector(".chat__unread-divider")).toBeNull();
  });

  it("switching from a populated staff room to an unread worker room keeps the worker entry snapshot", async () => {
    const now = Date.now() / 1000;
    __injectMockChat({
      id: "staff-old",
      from: "mira",
      to: "owner",
      body: "正職既有訊息",
      ts: now - 50,
      attachments: [],
      replyCardId: null,
    });
    __injectMockTask(mkTask({ id: "t-switch", createdTs: 93 }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-switch", codename: "O-switch", taskId: "t-switch" }),
    );
    __injectMockChat({
      id: "worker-switch-read",
      from: "ow-switch",
      to: "owner",
      body: "外包已讀",
      ts: now - 31,
      attachments: [],
      replyCardId: null,
    });
    __injectMockChat({
      id: "worker-switch-unread",
      from: "ow-switch",
      to: "owner",
      body: "外包未讀",
      ts: now - 30,
      attachments: [],
      replyCardId: null,
    });
    await api.markChatRead({ peer: "ow-switch", lastReadTs: now - 31 });

    const office = renderOffice();
    await office.findByText("正職既有訊息");
    await act(async () => {
      window.location.hash = "#office/chat/ow-switch";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await office.findByText("外包未讀");
    const divider = office.container.querySelector(".chat__unread-divider");
    expect(divider?.nextElementSibling?.getAttribute("data-msg-id")).toBe(
      "worker-switch-unread",
    );
  });

  it("orders rows by the bound TASK's created_ts, newest first", async () => {
    const now = Date.now() / 1000;
    // Worker mint order is the REVERSE of the task creation order on purpose:
    // the sort key must be the task's stamp, not the worker's.
    __injectMockTask(mkTask({ id: "t-old", title: "舊任務", createdTs: now - 9000 }));
    __injectMockTask(mkTask({ id: "t-new", title: "新任務", createdTs: now - 10 }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-old", codename: "S-1", taskId: "t-old", createdTs: now })
    );
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-new", codename: "O-2", taskId: "t-new", createdTs: now - 5000 })
    );

    const { findByTestId } = renderOutsource();
    const list = await findByTestId("outsource-list");
    await waitFor(() => {
      const rows = within(list).getAllByTestId(/^outsource-row-/);
      expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual([
        "outsource-row-ow-new",
        "outsource-row-ow-old",
      ]);
    });
  });

  it("the 外包 tab carries the count sub-line 「N 人 · 上限 M」; the tab switch shows/hides the list", async () => {
    // T-66a8: the old head 「N / 上限」 + collapse toggle are gone. The count
    // moved to the tab sub-line, and the 正職/外包 tab IS the switcher.
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(mkWorker({ id: "ow-1", taskId: "t-1" }));

    const { findByTestId, getByTestId, queryByTestId } = renderOutsource();
    // The mock cap default mirrors the server default (3).
    await waitFor(() =>
      expect(getByTestId("outsource-tab-sub").textContent).toBe("1 人 · 上限 3")
    );

    // On the 外包 tab the worker list shows; switching to 正職 hides it (and
    // shows the roster instead).
    await findByTestId("outsource-row-ow-1");
    fireEvent.click(getByTestId("office-tab-staff"));
    expect(queryByTestId("outsource-list")).toBeNull();
    fireEvent.click(getByTestId("office-tab-outsource"));
    expect(queryByTestId("outsource-list")).not.toBeNull();
  });

  it("clicking a row opens the worker chat channel (hash chatId + 外包 header)", async () => {
    __injectMockTask(
      mkTask({
        id: "t-1",
        taskNo: "T-50c6",
        title: "查帳單",
        typeKey: "review-pr",
        createdTs: 100,
      })
    );
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        codename: "H-3",
        taskId: "t-1",
        taskTitle: "查帳單",
        taskStatus: "waiting_external",
        presence: "online",
        activity: { state: "idle", busySince: null, subagents: [], waits: [] },
      })
    );

    const { findByTestId, findByText } = renderOutsource();
    fireEvent.click(await findByTestId("outsource-row-ow-1"));

    // The worker id rides the SAME chatId hash slot as a member chat.
    expect(window.location.hash).toBe("#office/chat/ow-1");
    // ChatArea header: the codename + the SAME task line the rail row shows
    // (owner 2026-07-16: 兩邊顯示一樣的東西 — [task-id chip → type]), and NO dot
    // (presence lives only in the rail row).
    await findByText("H-3");
    const sub = await findByTestId("outsource-chat-sub");
    const chip = within(sub).getByTestId("outsource-chat-task-ow-1");
    const typeLine = within(sub).getByTestId("outsource-chat-type-ow-1");
    expect(chip.textContent).toBe("#T-50c6");
    expect(typeLine.textContent).toBe("review-pr");
    expect(
      chip.compareDocumentPosition(typeLine) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(sub.querySelector(".lifecycle-dot")).toBeNull();
    expect(screen.getByTestId("chat-header-activity").getAttribute("aria-label")).toBe("閒置，查看運行狀況");
    expect(screen.getByTestId("chat-header-presence").closest(".presence-avatar")).not.toBeNull();
    // The chat header's task jump is wired ONLY for roster members: an
    // outsource peer's tasks are not separable from every other worker's (all
    // collapse to the single "outsource" executor key), so it must stay absent
    // here rather than lie. Keyed off the live label the member header renders.
    expect(within(sub).queryByLabelText(zh.chat.tasksLink)).toBeNull();
    // The row carries the open-chat highlight.
    const row = await findByTestId("outsource-row-ow-1");
    expect(row.className).toContain("outsource-row--selected");
  });

  it("the header's task-id chip jumps to the task page — not the worker detail", async () => {
    __injectMockTask(
      mkTask({ id: "t-hdr", taskNo: "T-77aa", typeKey: "review-pr", createdTs: 80 })
    );
    __injectMockOutsourceWorker(mkWorker({ id: "ow-hdr", taskId: "t-hdr" }));

    const { findByTestId } = renderOutsource();
    fireEvent.click(await findByTestId("outsource-row-ow-hdr"));
    const chip = await findByTestId("outsource-chat-task-ow-hdr");
    fireEvent.click(chip);
    // Same locate-anchor route as the rail chip; stopPropagation keeps the
    // header's open-detail click from also firing.
    expect(window.location.hash).toBe("#tasks/t-hdr");
  });

  it("clicking the avatar opens the worker detail panel (not the chat)", async () => {
    __injectMockTask(mkTask({ id: "t-1", createdTs: 100 }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", codename: "O-4", taskId: "t-1" })
    );

    const { findByTestId, queryByTestId } = renderOutsource();
    fireEvent.click(await findByTestId("outsource-detail-ow-1"));

    // The avatar routes to the worker detail hash, NOT the chat slot.
    expect(window.location.hash).toBe("#office/worker/ow-1");
    await findByTestId("worker-detail-task-line-ow-1");
    // The chat pane is not what opened.
    expect(queryByTestId("outsource-chat-sub")).toBeNull();
  });

  it("owner messages a worker by codename through the reused chat composer", async () => {
    __injectMockTask(mkTask({ id: "t-1", createdTs: 100 }));
    __injectMockOutsourceWorker(mkWorker({ id: "ow-1", codename: "O-9", taskId: "t-1" }));

    const { container, findByTestId, findByPlaceholderText } = renderOutsource();
    fireEvent.click(await findByTestId("outsource-row-ow-1"));

    const input = await findByPlaceholderText("回覆 O-9…");
    fireEvent.change(input, { target: { value: "進度如何？" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(async () => {
      const thread = await api.listChat("ow-1");
      expect(thread.map((m) => [m.to, m.body])).toEqual([
        ["ow-1", "進度如何？"],
      ]);
    });

    const sent = await waitFor(() => {
      const row = container.querySelector<HTMLElement>(".chat__msg--me .chat__msg-reply");
      expect(row).not.toBeNull();
      return row!;
    });
    fireEvent.click(sent);
    expect(
      (await findByTestId("chat-reply-banner")).querySelector(".chat__reply-banner__who")
        ?.textContent,
    ).toBe(`正在回覆 ${zh.user} → O-9`);
  });

  it("招攬新成員 popover steppers the cap down to 0 → 已暫停指派", async () => {
    // T-66a8: on the 外包 tab the 招攬新成員 button (sidebar bottom) opens the
    // 外包上限設定 popover — the same stepper the head gear used to host.
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(mkWorker({ id: "ow-1", taskId: "t-1" }));

    const { findByTestId, getByTestId, queryByTestId } = renderOutsource();
    await waitFor(() =>
      expect(getByTestId("outsource-tab-sub").textContent).toBe("1 人 · 上限 3")
    );
    expect(queryByTestId("outsource-paused")).toBeNull();

    // 外包上限設定 popover (mockup): −/＋ stepper + 無限 + 完成.
    fireEvent.click(await findByTestId("office-recruit"));
    expect(getByTestId("outsource-cap-pop").textContent).toContain(
      "外包上限設定"
    );
    expect(getByTestId("outsource-cap-value").textContent).toBe("3");
    fireEvent.click(getByTestId("outsource-cap-dec"));
    fireEvent.click(getByTestId("outsource-cap-dec"));
    fireEvent.click(getByTestId("outsource-cap-dec"));
    expect(getByTestId("outsource-cap-value").textContent).toBe("0");
    // − bottoms out at 0 (disabled — no negative finite caps).
    expect(
      (getByTestId("outsource-cap-dec") as HTMLButtonElement).disabled
    ).toBe(true);
    fireEvent.click(getByTestId("outsource-cap-save"));

    await waitFor(() =>
      expect(getByTestId("outsource-tab-sub").textContent).toBe("1 人 · 上限 0")
    );
    // 0 = assignment paused — annotated explicitly (Seth ruling).
    expect(getByTestId("outsource-paused").textContent).toBe("已暫停指派");
    // The PATCH really landed server-side (mock parity with /api/settings).
    expect((await api.getServerSettings()).outsourceMaxParallel).toBe(0);
  });

  it("無限 sets the cap to -1 (wire) and the tab sub-line shows 上限 ∞", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(mkWorker({ id: "ow-1", taskId: "t-1" }));

    const { findByTestId, getByTestId, queryByTestId } = renderOutsource();
    fireEvent.click(await findByTestId("office-recruit"));
    fireEvent.click(getByTestId("outsource-cap-unlimited"));
    expect(getByTestId("outsource-cap-value").textContent).toBe("∞");
    fireEvent.click(getByTestId("outsource-cap-save"));

    await waitFor(() =>
      expect(getByTestId("outsource-tab-sub").textContent).toBe("1 人 · 上限 ∞")
    );
    // Unlimited is NOT paused.
    expect(queryByTestId("outsource-paused")).toBeNull();
    // The wire value is -1 (spec SettingsDTO: -1 = 無限).
    expect((await api.getServerSettings()).outsourceMaxParallel).toBe(-1);
  });
});

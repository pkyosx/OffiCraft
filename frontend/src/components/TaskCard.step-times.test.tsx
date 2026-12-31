// The two times on a step: the gap before it started (coffee cup) and
// the time spent on it (star), as pills in the list and as a bar on the
// timeline. Both figures come from the server.
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { render, fireEvent, act, screen, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { TaskCard } from "./TaskCard";
import type { TaskView, TaskStepView } from "../api/adapter";

const NOW = 1_800_000_000;
const HOURGLASS = 'svg path[d="M5 22h14"]';

function mkStep(over: Partial<TaskStepView>): TaskStepView {
  return {
    id: over.name ?? "step", name: "step", dod: "", status: "done", isGate: false, replyCardId: "",
    parallelGroup: "", orderIdx: 0, startedTs: 1100, finishedTs: 1200,
    waitedBeforeStartSecs: null, workedSecs: null, ...over,
  };
}

function mkTask(over: Partial<TaskView>): TaskView {
  return {
    id: "T-1", taskNo: "T-1", title: "t", typeKey: "", description: "", status: "in_progress",
    priority: "mid", executorKind: "staff", executorId: "mira", creatorId: "", dedupeKey: "",
    deps: [], waitingReason: "", duplicateOf: "", createdTs: NOW - 7200, updatedTs: 2000,
    closedTs: null, progressDone: 0, progressTotal: 1, steps: [], ...over,
  };
}

const noop = (async () => {}) as never;

function card(task: TaskView, nowTs: number, onHydrate: () => Promise<TaskView>) {
  return (
    <I18nProvider>
      <TaskCard
        task={task} members={[]} workers={[]} nowTs={nowTs} onTerminate={noop}
        onMarkDuplicate={noop} onSetPriority={noop} onReassign={noop} onSendMessage={noop}
        onHydrate={onHydrate}
      />
    </I18nProvider>
  );
}

/** Opens the card on `steps`; `tick` re-renders it as the page's clock does. */
async function openCard(steps: TaskStepView[], over: Partial<TaskView> = {}) {
  const row = mkTask(over);
  const onHydrate = async () => ({ ...row, steps });
  const { rerender } = render(card(row, NOW, onHydrate));
  fireEvent.click(screen.getByTestId("task-card"));
  await act(async () => {});
  return {
    tick: (nowTs: number, rowOver: Partial<TaskView> = {}) =>
      rerender(card({ ...row, ...rowOver }, nowTs, onHydrate)),
  };
}

const step = () => screen.getByTestId("task-step");
const pills = () =>
  [...step().querySelectorAll<HTMLElement>(".reply-card__waited-pill")].map((p) => [
    p.dataset.testid,
    p.textContent,
    p.getAttribute("aria-label"),
  ]);

describe("TaskCard step times", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 });
  });
  afterEach(() => {
    vi.useRealTimers();
    window.localStorage.removeItem("oc.language");
  });

  it("shows the wait on the left and the work on the right when the step has both", async () => {
    await openCard([mkStep({ waitedBeforeStartSecs: 720, workedSecs: 11100 })]);
    expect(pills()).toEqual([
      ["step-waited", "空檔 12m", "開始前，有 12 分鐘沒有任何步驟在進行"],
      ["step-worked", "3h", "工作了 3 小時 5 分鐘"],
    ]);
  });

  it("shows only the work when the wait is under a minute, down to a work time of 0", async () => {
    await openCard([mkStep({ waitedBeforeStartSecs: 59.9, workedSecs: 0 })]);
    expect(pills()).toEqual([["step-worked", "1m", "工作了 1 分鐘"]]);
  });

  it("shows the wait from exactly 60 seconds", async () => {
    await openCard([mkStep({ waitedBeforeStartSecs: 60, workedSecs: 60 })]);
    expect(pills()[0]).toEqual(["step-waited", "空檔 1m", "開始前，有 1 分鐘沒有任何步驟在進行"]);
  });

  for (const [language, text, timeline] of [
    ["zh", "沒有記錄開始時間", "時間軸"],
    ["en", "Start time not recorded", "Timeline"],
  ] as const) {
    it(`says in both views that a step marked done was never marked started, with no figure and no bar (${language})`, async () => {
      window.localStorage.setItem("oc.language", language);
      await openCard([mkStep({ startedTs: 0 })]);
      expect(step().querySelector(".task-step__row")!.textContent).toBe(`step${text}`);
      expect(pills()).toEqual([]);

      fireEvent.click(screen.getByRole("radio", { name: timeline }));
      const row = screen.getByTestId("step-span");
      expect(row.textContent).toBe(`step${text}`);
      expect(row.querySelector("svg")).toBeNull();
      expect(within(row).queryByTestId("step-span-track")).toBeNull();
    });
  }

  it.each([
    ["has not started", { status: "pending", startedTs: 0, finishedTs: 0 }],
    ["was replaced before it started", { status: "superseded", startedTs: 0 }],
  ])("shows nothing beside the name of a step that %s", async (_, over) => {
    await openCard([mkStep(over)]);
    expect(step().querySelector(".task-step__row")!.children).toHaveLength(1);
  });

  it("draws a cup and a star with no hourglass, and keeps the hourglass on the task's own pill", async () => {
    await openCard([mkStep({ waitedBeforeStartSecs: 720, workedSecs: 600 })]);
    expect(within(step()).getByTestId("step-waited").querySelector(".coffee-icon__steam")).not.toBeNull();
    expect(within(step()).getByTestId("step-worked").querySelector(".sparkle-icon__star")).not.toBeNull();
    expect(step().querySelector(HOURGLASS)).toBeNull();
    const task = screen.getByTestId("task-elapsed");
    expect(task.querySelector(HOURGLASS)).not.toBeNull();
    expect(task.getAttribute("data-hint")).toBe("已歷時 2h");
  });

  it("keeps a running step's work time ticking from the server's figure, not from its start stamp", async () => {
    const { tick } = await openCard([
      mkStep({ status: "in_progress", startedTs: NOW - 50_000, finishedTs: 0, waitedBeforeStartSecs: 600, workedSecs: 600 }),
    ]);
    expect(pills()[1]).toEqual(["step-worked", "10m", "工作了 10 分鐘"]);
    tick(NOW + 300);
    expect(pills()).toEqual([
      ["step-waited", "空檔 10m", "開始前，有 10 分鐘沒有任何步驟在進行"],
      ["step-worked", "15m", "工作了 15 分鐘"],
    ]);
  });

  it("ticks from the latest read when the card reads the task again", async () => {
    const running = (workedSecs: number) => [mkStep({ status: "in_progress", finishedTs: 0, workedSecs })];
    const steps = running(600);
    const { tick } = await openCard(steps);
    steps.splice(0, 1, ...running(1200));
    vi.setSystemTime((NOW + 600) * 1000);
    tick(NOW + 600, { updatedTs: 2001 });
    await act(async () => {});
    expect(pills()).toEqual([["step-worked", "20m", "工作了 20 分鐘"]]);
  });

  it("does not go below the server's figure when the page's clock is behind the read", async () => {
    const { tick } = await openCard([mkStep({ status: "in_progress", finishedTs: 0, workedSecs: 600 })]);
    tick(NOW - 300);
    expect(pills()).toEqual([["step-worked", "10m", "工作了 10 分鐘"]]);
  });

  it("stops ticking once the task's row says it is closed", async () => {
    const { tick } = await openCard([mkStep({ status: "in_progress", finishedTs: 0, workedSecs: 600 })]);
    tick(NOW + 3000, { closedTs: NOW + 120 });
    expect(pills()).toEqual([["step-worked", "12m", "工作了 12 分鐘"]]);
  });

  it("does not tick a finished step", async () => {
    const { tick } = await openCard([mkStep({ workedSecs: 600 })]);
    tick(NOW + 3000);
    expect(pills()).toEqual([["step-worked", "10m", "工作了 10 分鐘"]]);
  });

  it("does not tick a step left running on a task that was already closed when read", async () => {
    const { tick } = await openCard(
      [mkStep({ status: "in_progress", finishedTs: 0, workedSecs: 600 })],
      { status: "done", closedTs: NOW + 60 }
    );
    tick(NOW + 3000);
    expect(pills()).toEqual([["step-worked", "10m", "工作了 10 分鐘"]]);
  });

  for (const [language, waited, worked] of [
    ["zh", "開始前，有 12 分鐘沒有任何步驟在進行", "工作了 3 小時 5 分鐘"],
    ["en", "No step was in progress for 12 minutes before this one started", "Worked 3 hours 5 minutes"],
  ] as const) {
    it(`explains each pill at once on hover, and on a tap without folding the card (${language})`, async () => {
      window.localStorage.setItem("oc.language", language);
      await openCard([mkStep({ waitedBeforeStartSecs: 720, workedSecs: 11100 })]);
      for (const [id, text] of [["step-waited", waited], ["step-worked", worked]] as const) {
        const pill = screen.getByTestId(id);
        expect(pill.hasAttribute("title")).toBe(false);
        expect(pill.getAttribute("aria-label")).toBe(text);
        fireEvent.mouseEnter(pill);
        expect(screen.getByRole("tooltip").textContent).toBe(text);
        fireEvent.mouseLeave(pill);
        expect(screen.queryByRole("tooltip")).toBeNull();
        fireEvent.click(pill);
        expect(screen.getByRole("tooltip").textContent).toBe(text);
        expect(screen.getByTestId("task-card").getAttribute("aria-expanded")).toBe("true");
      }
    });
  }
});

const radio = (name: string) => screen.getByRole("radio", { name });
const showTimeline = () => fireEvent.click(radio("時間軸"));
const checkedView = () => screen.getByRole("radio", { checked: true }).textContent;
const cardOpen = () => screen.getByTestId("task-card").getAttribute("aria-expanded");

/** Every figure on screen by step, with its full-length explanation. */
const figures = (rowTestId: string) =>
  screen.getAllByTestId(rowTestId).map((row) => [
    row.dataset.stepId,
    ...[...row.querySelectorAll<HTMLElement>(".task-step__time")].map((f) => [
      f.textContent,
      f.getAttribute("aria-label"),
    ]),
  ]);

/** What each timeline row draws: the bar's left edge and width in percent of
 * the axis, the gap's share of it and whether it has a work part, or the status
 * text in place of a bar. */
const spans = () =>
  screen.getAllByTestId("step-span").map((row) => {
    const bar = within(row).queryByTestId("step-span-bar");
    if (!bar) return [row.dataset.stepId, within(row).getByTestId("step-span-status").textContent];
    return [
      row.dataset.stepId,
      {
        left: bar.style.getPropertyValue("--bar-left"),
        width: bar.style.width,
        gap: within(bar).queryByTestId("step-span-gap")?.style.flexBasis ?? null,
        work: within(bar).queryByTestId("step-span-work") !== null,
      },
    ];
  });

describe("TaskCard workflow views", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // 100 seconds are 1% of this task's axis.
  const CREATED = NOW - 10_000;
  const mixed = () => [
    mkStep({ name: "running", status: "in_progress", dod: "the DoD", startedTs: NOW - 1000, finishedTs: 0, waitedBeforeStartSecs: 1000, workedSecs: 1000 }),
    mkStep({ name: "first", startedTs: NOW - 9000, finishedTs: NOW - 5000, waitedBeforeStartSecs: 1000, workedSecs: 4000 }),
    mkStep({ name: "overlapping", startedTs: NOW - 7000, finishedTs: NOW - 2000, waitedBeforeStartSecs: 0, workedSecs: 5000 }),
    mkStep({ name: "replaced after starting", status: "superseded", startedTs: NOW - 6000, finishedTs: NOW - 5500, waitedBeforeStartSecs: 0, workedSecs: 500 }),
    mkStep({ name: "replaced before starting", status: "superseded", startedTs: 0, finishedTs: NOW - 5500 }),
    mkStep({ name: "not started", status: "pending", startedTs: 0, finishedTs: 0 }),
  ];

  it("opens on the list, and on the list again after the card was closed on the timeline", async () => {
    await openCard(mixed(), { createdTs: CREATED });
    expect(checkedView()).toBe("清單");
    expect(screen.getAllByTestId("task-step")).toHaveLength(6);
    showTimeline();
    expect(checkedView()).toBe("時間軸");
    expect(screen.queryByTestId("task-step")).toBeNull();
    expect(cardOpen()).toBe("true");

    fireEvent.click(screen.getByTestId("task-card"));
    expect(cardOpen()).toBe("false");
    fireEvent.click(screen.getByTestId("task-card"));
    await act(async () => {});
    expect(checkedView()).toBe("清單");
    expect(screen.getAllByTestId("task-step")).toHaveLength(6);
  });

  it("switches both ways from the keyboard without folding the card", async () => {
    await openCard(mixed(), { createdTs: CREATED });
    fireEvent.keyDown(radio("清單"), { key: "ArrowRight" });
    expect(screen.getAllByTestId("step-span")).toHaveLength(6);
    expect(document.activeElement).toBe(radio("時間軸"));
    fireEvent.keyDown(radio("時間軸"), { key: "ArrowLeft" });
    expect(screen.getAllByTestId("task-step")).toHaveLength(6);
    expect(cardOpen()).toBe("true");
  });

  it("keeps the card open on a click beside the tabs", async () => {
    await openCard(mixed(), { createdTs: CREATED });
    fireEvent.click(screen.getByRole("radiogroup", { name: "工作流程的顯示方式" }));
    expect(cardOpen()).toBe("true");
  });

  it("offers the tabs only while the workflow is unfolded and has steps", async () => {
    await openCard(mixed(), { createdTs: CREATED });
    fireEvent.click(screen.getByTestId("task-workflow-section-head"));
    expect(screen.queryByRole("radiogroup")).toBeNull();
    fireEvent.click(screen.getByTestId("task-workflow-section-head"));
    expect(screen.queryByRole("radiogroup")).not.toBeNull();
  });

  it("offers no tabs on a task without steps", async () => {
    await openCard([], { progressTotal: 0 });
    expect(screen.getByTestId("task-transition")).not.toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("shows the same figures in both views, before and after the clock ticks", async () => {
    const { tick } = await openCard(mixed(), { createdTs: CREATED });
    const expected = (running: string, runningText: string) => [
      ["running", ["空檔 16m", "開始前，有 16 分鐘沒有任何步驟在進行"], [running, runningText]],
      ["first", ["空檔 16m", "開始前，有 16 分鐘沒有任何步驟在進行"], ["1h", "工作了 1 小時 6 分鐘"]],
      ["overlapping", ["1h", "工作了 1 小時 23 分鐘"]],
      ["replaced after starting", ["8m", "工作了 8 分鐘"]],
      ["replaced before starting"],
      ["not started"],
    ];
    expect(figures("task-step")).toEqual(expected("16m", "工作了 16 分鐘"));
    showTimeline();
    expect(figures("step-span")).toEqual(expected("16m", "工作了 16 分鐘"));
    tick(NOW + 600);
    expect(figures("step-span")).toEqual(expected("26m", "工作了 26 分鐘"));
    fireEvent.click(radio("清單"));
    expect(figures("task-step")).toEqual(expected("26m", "工作了 26 分鐘"));
  });

  it("places each step on the axis in the list's order, and names the status where there is no bar", async () => {
    await openCard(mixed(), { createdTs: CREATED });
    showTimeline();
    expect(spans()).toEqual([
      ["running", { left: "80%", width: "20%", gap: "50%", work: true }],
      ["first", { left: "0%", width: "50%", gap: "20%", work: true }],
      ["overlapping", { left: "30%", width: "50%", gap: null, work: true }],
      ["replaced after starting", { left: "40%", width: "5%", gap: null, work: true }],
      ["replaced before starting", "已取代"],
      ["not started", "待辦"],
    ]);
    expect(within(screen.getAllByTestId("step-span")[0]).getByRole("img", { name: "進行中" })).toBe(
      within(screen.getAllByTestId("step-span")[0]).getByTestId("step-span-track")
    );
  });

  it("keeps the figures out of the name's line, and readable by name beside the bar's own", async () => {
    await openCard(mixed().slice(0, 1), { createdTs: CREATED });
    showTimeline();
    const row = screen.getByTestId("step-span");
    expect(row.querySelector(".step-spans__head")!.textContent).toBe("running");
    for (const id of ["step-waited", "step-worked"]) {
      // A role="img" hides the names of everything inside it.
      expect(within(row).getByTestId(id).parentElement!.closest('[role="img"]')).toBeNull();
    }
  });

  it("names the status beside the name of a step whose bar has no figure", async () => {
    await openCard([mkStep({ startedTs: NOW - 5000, finishedTs: NOW - 4000, workedSecs: undefined })], { createdTs: CREATED });
    showTimeline();
    expect(screen.getByTestId("step-span-status").textContent).toBe("完成");
    expect(screen.queryByTestId("step-span-bar")).not.toBeNull();
  });

  it("lengthens a running step's bar as the clock ticks", async () => {
    const { tick } = await openCard(mixed().slice(0, 1), { createdTs: CREATED });
    showTimeline();
    expect(spans()).toEqual([["running", { left: "80%", width: "20%", gap: "50%", work: true }]]);
    tick(NOW + 6000);
    expect(spans()).toEqual([["running", { left: "50%", width: "50%", gap: "12.5%", work: true }]]);
  });

  it.each([
    ["the task was created this very moment", NOW],
    ["the device's clock is behind the task's creation", NOW + 60],
  ])("draws each step at the start of the axis when %s", async (_, createdTs) => {
    await openCard(
      [mkStep({ status: "in_progress", startedTs: createdTs + 90, finishedTs: 0, waitedBeforeStartSecs: 90, workedSecs: 0 })],
      { createdTs }
    );
    showTimeline();
    expect(spans()).toEqual([["step", { left: "0%", width: "0%", gap: "0%", work: true }]]);
    expect(figures("step-span")).toEqual([
      ["step", ["空檔 1m", "開始前，有 1 分鐘沒有任何步驟在進行"], ["1m", "工作了 1 分鐘"]],
    ]);
    expect(screen.getByTestId("step-spans-ticks").lastElementChild!.textContent).toBe("現在");
  });

  it("draws the gap from exactly 60 seconds, like the list's pill", async () => {
    await openCard(
      [
        mkStep({ name: "59", startedTs: NOW - 5000, finishedTs: NOW - 4000, waitedBeforeStartSecs: 59, workedSecs: 1000 }),
        mkStep({ name: "60", startedTs: NOW - 5000, finishedTs: NOW - 4060, waitedBeforeStartSecs: 60, workedSecs: 940 }),
      ],
      { createdTs: CREATED }
    );
    showTimeline();
    expect(figures("step-span")).toEqual([
      ["59", ["16m", "工作了 16 分鐘"]],
      ["60", ["空檔 1m", "開始前，有 1 分鐘沒有任何步驟在進行"], ["15m", "工作了 15 分鐘"]],
    ]);
    const [below, at] = screen.getAllByTestId("step-span");
    expect(within(below).queryByTestId("step-span-gap")).toBeNull();
    expect(parseFloat(within(at).getByTestId("step-span-gap").style.flexBasis)).toBeCloseTo(6, 3);
  });

  it("keeps a bar inside the axis when a step's stamps fall outside it or run backwards", async () => {
    await openCard(
      [
        mkStep({ name: "around", startedTs: CREATED - 500, finishedTs: NOW + 500, waitedBeforeStartSecs: 0, workedSecs: 11_000 }),
        mkStep({ name: "after", startedTs: NOW + 300, finishedTs: NOW + 600, waitedBeforeStartSecs: 0, workedSecs: 300 }),
        mkStep({ name: "backwards", startedTs: NOW - 4000, finishedTs: NOW - 5000, waitedBeforeStartSecs: 0, workedSecs: 0 }),
      ],
      { createdTs: CREATED }
    );
    showTimeline();
    expect(spans()).toEqual([
      ["around", { left: "0%", width: "100%", gap: null, work: true }],
      ["after", { left: "100%", width: "0%", gap: null, work: true }],
      ["backwards", { left: "60%", width: "0%", gap: null, work: true }],
    ]);
  });

  it("ends the axis and a step left running at the task's close", async () => {
    const { tick } = await openCard(
      [mkStep({ status: "in_progress", startedTs: NOW - 5000, finishedTs: 0, waitedBeforeStartSecs: 0, workedSecs: 3000 })],
      { createdTs: CREATED, status: "terminated", closedTs: NOW - 2000 }
    );
    showTimeline();
    const closed = [["step", { left: "62.5%", width: "37.5%", gap: null, work: true }]];
    expect(spans()).toEqual(closed);
    tick(NOW + 5000);
    expect(spans()).toEqual(closed);
    expect(figures("step-span")).toEqual([["step", ["50m", "工作了 50 分鐘"]]]);
  });

  const at = (day: number, hour: number, minute = 0) =>
    new Date(2027, 0, day, hour, minute).getTime() / 1000;
  it.each([
    ["times and 現在 for an open task created today", at(20, 9), null, at(20, 17), ["09:00", "13:00", "現在"]],
    ["dates and 現在 for an open task from an earlier day", at(17, 9), null, at(20, 9), ["1/17 09:00", "1/18 21:00", "現在"]],
    ["times up to the close for a task closed today", at(20, 9), at(20, 11), at(20, 17), ["09:00", "10:00", "11:00"]],
    ["dates for a task that opened and closed on one earlier day", at(17, 9), at(17, 11), at(20, 17), ["1/17 09:00", "1/17 10:00", "1/17 11:00"]],
  ])("labels the axis with %s", async (_, createdTs, closedTs, now, labels) => {
    const { tick } = await openCard(mixed(), { createdTs, closedTs });
    tick(now);
    showTimeline();
    expect([...screen.getByTestId("step-spans-ticks").children].map((c) => c.textContent)).toEqual(labels);
  });

  it.each([
    ["the gap", "step-span-gap", "開始前，有 1 小時沒有任何步驟在進行"],
    ["the work", "step-span-work", "完成"],
  ])("explains %s part of a bar on hover, and on a click without folding the card", async (_, part, text) => {
    await openCard([mkStep({ waitedBeforeStartSecs: 3600, workedSecs: 600 })]);
    showTimeline();
    const el = screen.getByTestId(part);
    fireEvent.mouseEnter(el);
    expect(screen.getByRole("tooltip").textContent).toBe(text);
    fireEvent.mouseLeave(el);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.click(el);
    expect(screen.getByRole("tooltip").textContent).toBe(text);
    expect(cardOpen()).toBe("true");
    expect(checkedView()).toBe("時間軸");
  });

  it("explains a figure on the timeline on hover, and on a tap without folding the card", async () => {
    await openCard([mkStep({ waitedBeforeStartSecs: 3600, workedSecs: 600 })]);
    showTimeline();
    const gap = screen.getByTestId("step-waited");
    fireEvent.mouseEnter(gap);
    expect(screen.getByRole("tooltip").textContent).toBe("開始前，有 1 小時沒有任何步驟在進行");
    fireEvent.mouseLeave(gap);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.click(gap);
    expect(screen.getByRole("tooltip").textContent).toBe("開始前，有 1 小時沒有任何步驟在進行");
    expect(cardOpen()).toBe("true");
  });
});

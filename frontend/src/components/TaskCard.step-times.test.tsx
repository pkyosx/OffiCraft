// The two time pills on a step: the wait before it started (coffee cup) and the
// time spent on it (star). Both figures come from the server.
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
      ["step-waited", "12m", "開始前等了 12 分鐘"],
      ["step-worked", "3h", "工作了 3 小時 5 分鐘"],
    ]);
  });

  it("shows only the work when the wait is under a minute, down to a work time of 0", async () => {
    await openCard([mkStep({ waitedBeforeStartSecs: 59.9, workedSecs: 0 })]);
    expect(pills()).toEqual([["step-worked", "1m", "工作了 1 分鐘"]]);
  });

  it("shows the wait from exactly 60 seconds", async () => {
    await openCard([mkStep({ waitedBeforeStartSecs: 60, workedSecs: 60 })]);
    expect(pills()[0]).toEqual(["step-waited", "1m", "開始前等了 1 分鐘"]);
  });

  it("shows only the wait when the step was never marked started", async () => {
    await openCard([mkStep({ startedTs: 0, waitedBeforeStartSecs: 840, workedSecs: null })]);
    expect(pills()).toEqual([["step-waited", "14m", "開始前等了 14 分鐘"]]);
  });

  it("shows nothing beside the name of a step that has not started", async () => {
    await openCard([mkStep({ status: "pending", startedTs: 0, finishedTs: 0 })]);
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
      ["step-waited", "10m", "開始前等了 10 分鐘"],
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
    ["zh", "開始前等了 12 分鐘", "工作了 3 小時 5 分鐘"],
    ["en", "Waited 12 minutes before starting", "Worked 3 hours 5 minutes"],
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

import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { mockApi, __resetMock, __injectMockTask } from "./mock";
import type { TaskStepView, TaskView } from "./adapter";

const NOW = 1_800_000_000;

function step(id: string, status: string, startedTs: number, finishedTs: number): TaskStepView {
  return {
    id, name: id, dod: "", status, isGate: false, replyCardId: "", parallelGroup: "",
    orderIdx: 0, startedTs, finishedTs,
  };
}

function injectTask(steps: TaskStepView[], closedTs: number | null = null) {
  __injectMockTask({
    id: "T-1", taskNo: "T-1", title: "t", typeKey: "", description: "", status: "in_progress",
    priority: "mid", executorKind: "staff", executorId: "mira", creatorId: "owner", dedupeKey: "",
    deps: [], waitingReason: "", duplicateOf: "", createdTs: 1000, updatedTs: 1000, closedTs,
    progressDone: 0, progressTotal: steps.length, steps,
  } as TaskView);
}

/** Each step's [waited, worked] from the task read, after checking that the
 * single-step read says the same. */
async function readTimes() {
  const task = await mockApi.getTask("T-1");
  const out: Record<string, [unknown, unknown]> = {};
  for (const s of task.steps) {
    const one = await mockApi.getTaskStep("T-1", s.id);
    expect([one.waitedBeforeStartSecs, one.workedSecs]).toEqual([s.waitedBeforeStartSecs, s.workedSecs]);
    out[s.id] = [s.waitedBeforeStartSecs, s.workedSecs];
  }
  return out;
}

describe("mock step times", () => {
  beforeEach(() => {
    __resetMock();
    vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts the wait from the task's creation, then from the last end, and 0 while another step runs", async () => {
    injectTask([
      step("first", "done", 1100, 1400),
      step("inside", "done", 1200, 1300),
      step("later", "done", 1450, 1500),
      step("left", "done", 1600, 1700),
      step("right", "done", 1600, 1650),
    ]);
    expect(await readTimes()).toEqual({
      first: [100, 300], inside: [0, 100], later: [50, 50], left: [100, 100], right: [100, 50],
    });
  });

  it("gives neither time without a recorded start, and counts the next wait from when an unstarted step was marked done", async () => {
    injectTask([
      step("unmarked", "done", 0, 1060),
      step("replaced", "superseded", 0, 1500),
      step("pending", "pending", 0, 0),
      step("next", "done", 1160, 1200),
    ]);
    expect(await readTimes()).toEqual({
      unmarked: [null, null], replaced: [null, null], pending: [null, null], next: [100, 40],
    });
  });

  it("counts a running step up to now, or to the task's close", async () => {
    injectTask([step("running", "in_progress", NOW - 600, 0)]);
    expect((await readTimes()).running[1]).toBe(600);

    __resetMock();
    injectTask([step("running", "in_progress", 1100, 0)], 1700);
    expect(await readTimes()).toEqual({ running: [100, 600] });
  });
});

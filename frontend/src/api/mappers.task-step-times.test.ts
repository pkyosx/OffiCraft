import { describe, it, expect } from "vitest";
import { toTaskStep, toTaskStepDetail } from "./mappers";
import type { WireTaskStep, WireTaskStepDetail } from "./wire";

const step = (over: Partial<WireTaskStepDetail>) =>
  ({ id: "s-1", task_id: "T-1", order_idx: 0, status: "done", note: "", ...over }) as WireTaskStepDetail;

describe.each([
  ["toTaskStep", (w: WireTaskStepDetail) => toTaskStep(w as WireTaskStep)],
  ["toTaskStepDetail", toTaskStepDetail],
] as const)("%s", (_name, map) => {
  it("carries both step times, 0 and under a minute included", () => {
    const view = map(step({ waited_before_start_secs: 0, worked_secs: 30.5 }));
    expect(view.waitedBeforeStartSecs).toBe(0);
    expect(view.workedSecs).toBe(30.5);
    expect(map(step({ worked_secs: 0 })).workedSecs).toBe(0);
  });

  it("reads null and absent times as null", () => {
    for (const w of [step({ waited_before_start_secs: null, worked_secs: null }), step({})]) {
      expect(map(w).waitedBeforeStartSecs).toBeNull();
      expect(map(w).workedSecs).toBeNull();
    }
  });
});

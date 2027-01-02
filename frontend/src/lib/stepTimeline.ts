// Where a task's steps sit on its timeline: positions are percentages of the
// time from the task's creation to its close (or now).

import type { TaskStepView } from "../api/adapter";
import { dayStartOf, formatAbsolute, formatClock } from "./dateFormat";

/** A shorter gap is not drawn: most steps start seconds after the last one. */
const STEP_GAP_SHOWN_FROM_SECS = 60;

export interface TimeRange {
  from: number;
  to: number;
}

/** The two figures a step shows; null is one it does not show. */
export interface ShownStepTimes {
  gapSecs: number | null;
  workedSecs: number | null;
}

/** A step can be marked done without ever being marked started. */
export function startNotRecorded(step: TaskStepView): boolean {
  return step.status === "done" && step.startedTs === 0;
}

/** `secsSinceRead` is what a running step has worked since the server
 * computed its figure; the rule for the figures themselves is the server's. */
export function shownStepTimes(step: TaskStepView, secsSinceRead: number): ShownStepTimes {
  const gap = step.waitedBeforeStartSecs ?? 0;
  const worked = step.workedSecs ?? null;
  return {
    gapSecs: gap >= STEP_GAP_SHOWN_FROM_SECS ? gap : null,
    workedSecs: worked === null || step.finishedTs > 0 ? worked : worked + secsSinceRead,
  };
}

export interface StepBar {
  leftPct: number;
  widthPct: number;
  /** The gap's share of the bar. */
  gapSharePct: number;
}

/** Null for a step without a recorded start. */
export function stepBar(
  step: TaskStepView,
  times: ShownStepTimes,
  range: TimeRange
): StepBar | null {
  if (step.startedTs === 0) return null;
  const gapFrom = positionPct(step.startedTs - (times.gapSecs ?? 0), range);
  const start = positionPct(step.startedTs, range);
  const end = Math.max(start, positionPct(step.finishedTs || range.to, range));
  const widthPct = end - gapFrom;
  return {
    leftPct: gapFrom,
    widthPct,
    gapSharePct: widthPct > 0 ? ((start - gapFrom) / widthPct) * 100 : 0,
  };
}

function positionPct(ts: number, { from, to }: TimeRange): number {
  if (to <= from) return 0;
  return Math.min(100, Math.max(0, ((ts - from) / (to - from)) * 100));
}

/** Labels for the start, the middle and the end of the range. `endLabel`
 * replaces the end's time. Dates are left out only when it all happened today. */
export function timelineTicks(
  { from, to }: TimeRange,
  nowTs: number,
  endLabel: string | null
): [start: string, middle: string, end: string] {
  const today = dayStartOf(nowTs);
  const allToday = dayStartOf(from) === today && dayStartOf(to) === today;
  const label = (ts: number) => (allToday ? formatClock(ts) : formatAbsolute(ts, nowTs));
  return [label(from), label((from + to) / 2), endLabel ?? label(to)];
}

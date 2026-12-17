// hooks/useTaskCount.ts — the 任務 nav badge's open-task count, kept live, plus
// the unfiltered task TOTAL (T-a3e4).
// Mirrors useReplyCardCount one-for-one: the badge mounts app-wide (App's nav
// bar) and must stay cheap — it rides the dedicated count endpoint
// (GET /api/tasks/count) and refetches after "task" SSE deltas (one read per
// burst; deltas heard while a read is in flight share one read after it),
// without ever pulling the full task list. `open` is the NON-TERMINAL total (尚未執行/進行中/
// 等我回覆/等待外部; 已完成/終止 never count — spec §1).
//
// `total` (every task, terminal included) exists for the 任務頁's empty state:
// its list fetch asks for the ticked STATUS SET, so an empty list cannot by
// itself justify 「目前沒有任務」 — that is a claim about the whole workshop.
// This is the cheap way to know it, and it is deliberately not a list fetch:
// widening the list just to word a screen is the thing T-a3e4 removed.
//
// `overdue` / `dueSoon` also change with no task event, just because time
// passes: the server says when (`dueNextChangeTs`) and a timer refetches then.


import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { whenReadMaySend } from "../api/client";
import { createDeltaSink } from "../lib/deltaSink";
import type { TaskCountView } from "../api/adapter";
import { MAX_TIMEOUT_MS } from "./useNowSeconds";
import { createFreshRead } from "../lib/freshRead";
import { OPEN_TASK_STATUS_FILTER } from "../lib/taskStatus";
import { createSessionStore } from "./sessionStore";

// A client clock ahead of the server's sees the change moment as already past
// while the server still answers the same moment; without a floor that is a
// refetch loop.
const MIN_TIMEOUT_MS = 1_000;

const COUNT = "count";

const EMPTY: TaskCountView = {
  open: 0,
  total: 0,
  overdue: 0,
  dueSoon: 0,
  dueNextChangeTs: null,
};

export function useTaskCount(): TaskCountView {
  const [counts, setCounts] = useState<TaskCountView>(EMPTY);
  const refetchRef = useRef<() => void>(() => {});

  useEffect(() => {
    let alive = true;
    let issued = 0;
    const read = createFreshRead<typeof COUNT, TaskCountView>({
      request: () => api.getTaskCount(),
      begin: () => ++issued,
      maySend: whenReadMaySend,
      onAnswer: (c) => {
        if (alive) setCounts(c);
      },
      onFailed: (e) => console.warn("useTaskCount: fetch failed", e),
      // Unmounted, nothing needs it: a failed read must not be sent again on
      // the next return to the page.
      needs: () => (alive ? [COUNT] : []),
    });
    const changed = (interrupted?: boolean) => {
      read.changed(COUNT);
      read.ensure([COUNT], { interrupted });
    };
    refetchRef.current = () => changed();

    read.ensure([COUNT]);
    const unsubscribe = api.subscribeEvents(
      createDeltaSink((batch) => {
        if (batch.topics.has("task")) changed(batch.resync);
      }),
    );

    return () => {
      alive = false;
      read.reset();
      unsubscribe();
    };
  }, []);

  // Keyed on the whole answer, not just the timestamp: a clamped timer that
  // fires early gets the same timestamp back and must arm again.
  useEffect(() => {
    if (counts.dueNextChangeTs == null) return;
    const delay = Math.min(
      Math.max(MIN_TIMEOUT_MS, counts.dueNextChangeTs * 1000 - Date.now()),
      MAX_TIMEOUT_MS
    );
    const timer = setTimeout(() => refetchRef.current(), delay);
    return () => clearTimeout(timer);
  }, [counts]);

  return counts;
}

type ExecutorCounts = Readonly<Record<string, number>>;
const NO_COUNTS: ExecutorCounts = {};
const COUNTS = "counts";

let countRequests = 0;

const executorCounts = createSessionStore<ExecutorCounts, typeof COUNTS>({
  initial: NO_COUNTS,
  start: () =>
    api.subscribeEvents((topic, delta) => {
      if (topic !== "task") return;
      countsRead.changed(COUNTS);
      forgetOutdatedCounts();
      countsRead.ensure(executorCounts.interests(), { interrupted: delta?.resync });
    }),
  onEnter: (interest) => countsRead.ensure([interest]),
  onEmpty: forgetOutdatedCounts,
  onDrop: () => countsRead.reset(),
});

const countsRead = createFreshRead<typeof COUNTS, ExecutorCounts>({
  request: async () =>
    (await api.getTaskPageCount({ statuses: [...OPEN_TASK_STATUS_FILTER] })).executorCounts,
  begin: () => ++countRequests,
  maySend: whenReadMaySend,
  onAnswer: (counts) => executorCounts.publish(counts),
  onFailed(e) {
    console.warn("useOpenTaskCountsByExecutor: fetch failed", e);
    executorCounts.publish(NO_COUNTS);
  },
  needs() {
    forgetOutdatedCounts();
    return executorCounts.interests();
  },
});

/** With no view mounted nothing re-reads them, so the next page must not start
 * from counts known to be out of date. */
function forgetOutdatedCounts(): void {
  if (executorCounts.interests().length === 0 && !countsRead.isFresh(COUNTS)) {
    executorCounts.publish(NO_COUNTS);
  }
}

/** Each staff member's open-task count, keyed by member id — the chat header's
 * 任務 badge. It is the 任務頁 executor filter's own count asked with the
 * default 未結案 status set, so the badge counts exactly the tasks the button
 * opens. One request for everyone, kept across page switches and read again only
 * after a "task" delta. A failed read shows no counts. */
export function useOpenTaskCountsByExecutor(): ExecutorCounts {
  return executorCounts.use(COUNTS);
}

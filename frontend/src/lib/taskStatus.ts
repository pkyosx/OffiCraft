/** Terminal statuses (已完成/終止/重複) — owner actions and due-date ticking stop here. */
export const TERMINAL_TASK_STATUSES: ReadonlySet<string> = new Set(["done", "terminated", "duplicated"]);

/** The 任務頁 狀態 filter rows, in display order. */
export const TASK_STATUS_FILTER_OPTIONS: readonly string[] = [
  "not_started",
  "in_progress",
  "waiting_owner",
  "waiting_external",
  // 可結案 — DERIVED and NOT terminal, so it sits with the other work states and
  // is checked by OPEN_TASK_STATUS_FILTER below: a task nobody has closed yet is exactly
  // what the page opens on.
  "ready_for_done",
  // "reassigning" is NO LONGER a status (T-9ca5) — it moved to the orthogonal
  // `task.lock`. It stays a 狀態-filter row for continuity, but its predicate
  // keys off task.lock (on the server) and its label off lockReassigning.
  "reassigning",
  "done",
  "terminated",
  "duplicated",
];

/** Every non-terminal status: what the 任務頁 狀態 filter opens on, and what the
 * chat header's 任務 badge counts — the two must stay the same set. */
export const OPEN_TASK_STATUS_FILTER: readonly string[] = TASK_STATUS_FILTER_OPTIONS.filter(
  (s) => !TERMINAL_TASK_STATUSES.has(s)
);

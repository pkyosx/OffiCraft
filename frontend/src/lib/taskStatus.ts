/** Terminal statuses (已完成/終止/重複) — owner actions and due-date ticking stop here. */
export const TERMINAL_TASK_STATUSES: ReadonlySet<string> = new Set(["done", "terminated", "duplicated"]);

// The one copy of the roster: staff and outsource members are the same rows of
// the same `GET /api/members`, and every view is a projection of them.
//
// Topics and what they can change (spec/sse.md §3.1):
//   member / role_def  any row, and who is listed;
//   task / task_manual the bound-task fields of an outsource row, the task
//                      type's name among them. A row's binding (`taskId`) is set
//                      when the worker is made and changes only with a `member`
//                      event, so a `task` event that names none of the bound
//                      tasks changes no row; `task_manual` names a type, not a
//                      task, and counts whenever an outsource row is listed;
//   context / monitoring  the usage fields: context, compactions, cost, account
//                      and the last successful model call. Every member sends
//                      these all day, so only an open detail panel follows them
//                      (`useRosterUsage`);
//   chat / chat_read   one row's unread count, and only when the owner's own
//                      count can move (lib/ownerUnread.ts).
// Renaming a machine or an account sends no event, though an outsource row names
// both: the tab that renames reads the rows again (MonitorPage), and in another
// tab an open panel has the new name with the next telemetry report.
// A change no mounted view shows is only remembered, and read when a view that
// shows it mounts.

import { api } from "../api";
import { whenReadMaySend } from "../api/client";
import type { OutsourceWorkerView } from "../api/adapter";
import type { Member } from "../types";
import {
  createDeltaSink,
  MEMBER_EVENT_SPACING_MS,
  narrowToHeld,
  type DeltaBatch,
} from "../lib/deltaSink";
import { createFreshRead } from "../lib/freshRead";
import { burstMovesNoOwnerUnread, UNREAD_ONLY_TOPICS } from "../lib/ownerUnread";
import { createRosterReadOrder } from "../lib/rosterReadOrder";
import { createSessionStore } from "./sessionStore";
import { followRosterList } from "./unlistedMembers";

export interface Roster {
  members: Member[];
  /** True until the first read settles. */
  loading: boolean;
  /** The first read failed and nothing has landed since — never an empty roster. */
  error: boolean;
}

const ASPECTS = ["rows", "unread", "task", "usage"] as const;
type Aspect = (typeof ASPECTS)[number];

export interface RosterInterest {
  /** Kept up to date while the view is mounted. `rows` always is. */
  live: readonly Aspect[];
  /** Brought up to date once, when the view mounts. */
  onEnter?: readonly Aspect[];
}

const LOADING: Roster = { members: [], loading: true, error: false };

let order = createRosterReadOrder<Member>();

const store = createSessionStore<Roster, RosterInterest>({
  initial: LOADING,
  start: () => api.subscribeEvents(createDeltaSink(onDeltas)),
  onEnter(interest) {
    if (store.get().error) store.publish(LOADING);
    list.ensure(["rows", ...interest.live, ...(interest.onEnter ?? [])], { atOnce: true });
  },
  onEmpty: forgetOutdatedRows,
  onDrop() {
    order = createRosterReadOrder<Member>();
    list.reset();
  },
});

const list = createFreshRead<Aspect, Member[]>({
  request: async () => api.listMembers(),
  maySend: whenReadMaySend,
  begin: () => order.begin(),
  onAnswer(rows, issued) {
    const update = order.landList(issued, rows);
    if (update === null) return;
    const before = store.get().members;
    const members = update(before);
    followRosterList(members, before);
    store.publish({ members, loading: false, error: false });
  },
  onFailed(error) {
    console.warn("sharedRoster: list read failed", error);
    if (store.get().loading) store.publish({ members: [], loading: false, error: true });
  },
  needs() {
    forgetOutdatedRows();
    return shownAspects();
  },
  spacingMs: MEMBER_EVENT_SPACING_MS,
});

function shownAspects(): Aspect[] {
  const views = store.interests();
  return views.length === 0 ? [] : ["rows", ...views.flatMap((v) => v.live)];
}

/** With no view mounted nothing re-reads the rows, so the next page must load
 * them rather than start from a copy known to be out of date. */
function forgetOutdatedRows(): void {
  if (store.interests().length === 0 && !list.isFresh("rows")) store.publish(LOADING);
}

async function readRow(id: string): Promise<void> {
  const mine = order;
  const issued = order.begin();
  try {
    const row = await api.getMember(id);
    if (mine !== order) return;
    const update = order.landRows(issued, [row]);
    const now = store.get();
    store.publish({ ...now, members: update(now.members) });
  } catch (error) {
    if (mine !== order) return;
    console.warn("sharedRoster: member read failed", error);
    list.changed("unread");
    list.ensure(shownAspects());
  }
}

function onDeltas(batch: DeltaBatch): void {
  if (batch.resync) {
    for (const aspect of ASPECTS) list.changed(aspect);
    forgetOutdatedRows();
    list.ensure(shownAspects(), { interrupted: true });
    return;
  }
  const rolesChanged = batch.topics.has("role_def");
  const rowsChanged = batch.topics.has("member") || rolesChanged;
  // Only an outsource row carries task fields, and a row comes, goes or is bound
  // to another task only with a `member` event, which the stream delivers before
  // any event of the task it binds. So the rows on hand decide it unless a
  // `member` event or a failed read has left them unread.
  const taskChanged =
    (batch.topics.has("task") || batch.topics.has("task_manual")) &&
    (!list.isFresh("rows") || namesBoundTask(batch));
  const usageChanged = batch.topics.has("context") || batch.topics.has("monitoring");
  const chatTopics = [...batch.topics].filter((t) => UNREAD_ONLY_TOPICS.has(t));

  if (usageChanged) list.changed("usage", { spaced: true });
  if (rowsChanged) list.changed("rows", { spaced: !rolesChanged });
  if (taskChanged) list.changed("task");
  forgetOutdatedRows();
  const shown = shownAspects();
  const usageShown = usageChanged && shown.includes("usage");
  if (!rowsChanged && !taskChanged && !usageShown && chatTopics.length === 0) return;

  if (chatTopics.length > 0 && !burstMovesNoOwnerUnread(batch, chatTopics)) {
    const named = narrowToHeld(batch, (id) => store.get().members.some((m) => m.id === id));
    const listWillBeRead =
      shown.length > 0 && (rowsChanged || (taskChanged && shown.includes("task")));
    const onlyOneRow = named?.length === 1 && !listWillBeRead && shown.includes("unread");
    if (onlyOneRow) {
      void readRow(named[0]);
    } else if (
      // A chat with somebody off the roster changes no row — unless the list
      // that would have shown them is still on its way.
      named?.length !== 0 ||
      rowsChanged ||
      list.inFlight() ||
      !list.hasLanded()
    ) {
      // From two rows up, one list costs the server less than a read per row:
      // each request scans the whole chat once.
      list.changed("unread");
    }
  }
  list.ensure(shown);
}

function namesBoundTask(batch: DeltaBatch): boolean {
  const bound = new Set<string>();
  for (const m of store.get().members) if (m.outsource) bound.add(m.outsource.taskId);
  if (bound.size === 0) return false;
  if (batch.topics.has("task_manual")) return true;
  // The due-soon lead change rides `task` with no payload: it names nothing.
  const tasks = batch.deltas.filter((d) => d.topic === "task");
  if (tasks.length === 0 || tasks.some((d) => d.ids.length === 0)) return true;
  return tasks.some((d) => d.ids.some((id) => bound.has(id)));
}

/** The roster, read once for the whole console. Declare what the view shows in a
 * module-level constant. */
export function useRoster(interest: RosterInterest): Roster {
  return store.use(interest);
}

const USAGE: RosterInterest = { live: ["usage"] };

/** Keeps the usage fields of the rows up to date while the caller is mounted. */
export function useRosterUsage(): void {
  useRoster(USAGE);
}

/** Re-read after an action of this tab; settles with an answer sent after the
 * call. */
export function refreshRoster(): Promise<void> {
  return list.refresh("rows");
}

const workersOf = new WeakMap<Member[], OutsourceWorkerView[]>();

/** The outsource rows, newest bound task first; a task the server could not
 * resolve sorts by when the member was made. */
export function outsourceWorkersOf(members: Member[]): OutsourceWorkerView[] {
  let workers = workersOf.get(members);
  if (workers === undefined) {
    const key = (w: OutsourceWorkerView) => w.taskCreatedTs || w.createdTs || 0;
    workers = members.flatMap((m) => m.outsource ?? []).sort((a, b) => key(b) - key(a));
    workersOf.set(members, workers);
  }
  return workers;
}

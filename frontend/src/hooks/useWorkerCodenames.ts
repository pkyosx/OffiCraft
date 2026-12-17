// Names, avatars and current tasks of members by id, including the ones the
// roster list leaves out (see unlistedMembers.ts).

import { useEffect, useMemo, useState } from "react";
import type { OutsourceWorkerView } from "../api/adapter";
import { useRoster, type RosterInterest } from "./sharedRoster";
import {
  forgetUnlistedMembers,
  listenUnlisted,
  readUnlistedMember,
  unlistedMember,
} from "./unlistedMembers";

export { updateCachedWorkerAvatar } from "./unlistedMembers";
export { forgetUnlistedMembers as __resetWorkerCodenameCache };

/** The rows of `ids`, each read by id once. Pass ONLY ids that are not on the
 * roster: every non-empty id passed is read. Entries appear as reads land; an id
 * that cannot be resolved stays absent. */
function useUnlistedRows(ids: readonly string[]): Map<string, OutsourceWorkerView> {
  const [tick, setTick] = useState(0);
  const key = [...new Set(ids.filter((id) => id !== ""))].sort().join("|");

  useEffect(
    () => listenUnlisted(key ? key.split("|") : [], () => setTick((n) => n + 1)),
    [key],
  );
  useEffect(() => {
    for (const id of ids) if (id !== "") readUnlistedMember(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);

  return useMemo(() => {
    const out = new Map<string, OutsourceWorkerView>();
    for (const id of ids) {
      const row = unlistedMember(id);
      if (row) out.set(id, row);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);
}

/** id → name, for ids not on the roster (a released worker's codename, a departed
 * staff member's name). */
export function useWorkerCodenames(ids: readonly string[]): Map<string, string> {
  const rows = useUnlistedRows(ids);
  return useMemo(
    () => new Map([...rows].filter(([, r]) => r.codename).map(([id, r]) => [id, r.codename])),
    [rows],
  );
}

/** id → personal avatar URL, for ids not on the roster. */
export function useWorkerAvatarUrls(ids: readonly string[]): Map<string, string> {
  const rows = useUnlistedRows(ids);
  return useMemo(
    () => new Map([...rows].flatMap(([id, r]) => (r.avatarUrl ? [[id, r.avatarUrl] as const] : []))),
    [rows],
  );
}

const CURRENT_TASK: RosterInterest = { live: ["task"] };
const NO_WORKER: RosterInterest = { live: [] };

/**
 * The outsource rows behind `ids`, for display points that draw a worker's
 * CURRENT TASK. A listed worker comes from the shared roster and stays live; a
 * released one is read by id once and carries the task it FINISHED, so the
 * display point must look at `status` before calling it current.
 */
export function useWorkerCurrentTasks(
  ids: readonly string[],
): Map<string, OutsourceWorkerView> {
  // With no worker to show, a task event must not cost a roster read.
  const { members, loading } = useRoster(ids.length > 0 ? CURRENT_TASK : NO_WORKER);
  const listed = useMemo(
    () => new Map(members.flatMap((m) => (m.outsource ? [[m.id, m.outsource] as const] : []))),
    [members],
  );
  const unlisted = useUnlistedRows(loading ? [] : ids.filter((id) => !listed.has(id)));
  return useMemo(() => new Map([...unlisted, ...listed]), [unlisted, listed]);
}

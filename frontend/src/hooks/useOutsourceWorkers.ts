// The 外包 panel's data: the outsource rows of the shared roster, newest bound
// task first, plus the global parallel cap behind the panel's 「N / 上限」 + 齒輪.
//
// Do NOT add a task-list fetch here: the roster row already carries the bound
// task's number, title, status, type and created stamp.

import { useCallback, useEffect, useState } from "react";
import type { OutsourceWorkerView } from "../api/adapter";
import { api } from "../api";
import { watchFailedReads } from "../lib/failedReads";
import {
  adoptServerSettings,
  loadServerSettings,
  refreshServerSettings,
} from "./sharedServerSettings";
import { outsourceWorkersOf, useRoster, type RosterInterest } from "./sharedRoster";

interface UseOutsourceWorkers {
  /** LIVE workers, sorted by the bound task's created_ts DESC (新→舊). */
  workers: OutsourceWorkerView[];
  /** A caller resolving a chat peer from a worker id must wait for this: an
   * `ow-` chatId that is simply not-yet-loaded is NOT a released worker. */
  loading: boolean;
  /** True when the first load REJECTED — a failed load must never read as
   * "no outsource workers". */
  error: boolean;
  /** The global cap (0 ⇒ assignment paused); null until the settings load
   * (or when it failed) — the panel then omits the cap display honestly. */
  maxParallel: number | null;
  /** PATCH outsource_max_parallel (0..20); adopts the server echo. Rejects
   * (422/network) propagate to the caller for inline error surfacing. */
  saveMaxParallel: (n: number) => Promise<void>;
}

const WITH_UNREAD: RosterInterest = { live: ["task", "unread"] };
const WITHOUT_UNREAD: RosterInterest = { live: ["task"] };

/** `showsUnread: false` has the same meaning as in useMembers. */
export function useOutsourceWorkers(opts?: { showsUnread?: boolean }): UseOutsourceWorkers {
  const { members, loading, error } = useRoster(
    opts?.showsUnread === false ? WITHOUT_UNREAD : WITH_UNREAD,
  );
  const [maxParallel, setMaxParallel] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    const reads = watchFailedReads(() => void land(refreshServerSettings()));
    const land = (read: ReturnType<typeof loadServerSettings>) =>
      reads
        .land(read, (s) => {
          if (alive) setMaxParallel(s.outsourceMaxParallel);
        })
        .catch((e) => console.warn("useOutsourceWorkers: settings load failed", e));
    void land(loadServerSettings());
    const unsubscribe = api.subscribeEvents((topic) => {
      if (topic === "settings") void land(refreshServerSettings());
    });
    return () => {
      alive = false;
      reads.stop();
      unsubscribe();
    };
  }, []);

  const saveMaxParallel = useCallback(async (n: number) => {
    const next = await api.patchServerSettings({ outsourceMaxParallel: n });
    adoptServerSettings(next);
    setMaxParallel(next.outsourceMaxParallel);
  }, []);

  return { workers: outsourceWorkersOf(members), loading, error, maxParallel, saveMaxParallel };
}

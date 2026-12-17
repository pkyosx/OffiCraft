// hooks/useTaskManuals.ts — 設定 › 任務手冊 (SPEC §5): the full manuals list
// + owner CRUD. Reconcile-by-refetch on the "task_manual" SSE topic; every
// owner mutation ALSO refetches directly so the mock behaves identically.
//
// 🔴 T-91: an owner mutation is a WRITE FOLLOWED BY A RE-READ, and nothing
// renders off the write's own answer any more. `update` used to hand its echo
// back so the 任務定義 sub-page could adopt it; the update receipt
// reports only the sizes of the documents that call actually wrote, so adopting
// it would blank a 16,000-character SOP the moment somebody saved it.
//
// Error split mirrors the other resource hooks: `error` is the honest
// load-failure flag (never render a dead fetch as "no manuals"); mutation
// rejections PROPAGATE to the caller — the pages surface them inline
// (duplicate 409 on create, open-tasks 409 on delete, 422s).

// T-1170: `GET /api/task-manuals` answers a DIRECTORY — `sop_md` is not on it,
// only its size. So `manuals` is `TaskManualSummaryView[]`, a type that cannot
// carry the document, and the sub-page that renders it reads its manual through
// `useTaskManual` below. Everything else (the list page, the hub's 用途/欄位/負責成員 cards, the
// crumb labels, the delete confirm) is served by the directory unchanged.

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  TaskManualSummaryView,
  TaskManualView,
  TaskManualPatch,
} from "../api/adapter";
import { api } from "../api";
import { watchFailedReads } from "../lib/failedReads";
import { useFailedReads } from "./useFailedReadWatch";

interface UseTaskManuals {
  manuals: TaskManualSummaryView[];
  loading: boolean;
  error: boolean;
  /** Re-read the list — used by 版本紀錄 restore (T-7d33), whose write lands
   * server-side and must not be assumed into local state. */
  refetch: () => Promise<void>;
  /** Create by DISPLAY NAME (T-fa76) — the server mints the tm- type_key. */
  /** Create, then refetch. Resolves with the `tm-` type_key the SERVER minted
   * — T-91: the write answers a receipt, not the manual, so the manual itself
   * comes from the refetch this awaits (`manuals`), never from the write. */
  create: (displayName: string) => Promise<{ typeKey: string }>;
  /** Partial update. RE-READS the list; the sub-page that renders the SOP
   * re-reads its own manual (useTaskManual.refetch). Returns
   * nothing on purpose (T-91): the update receipt reports only the documents
   * THIS call wrote, as sizes — never their text. */
  update: (typeKey: string, patch: TaskManualPatch) => Promise<void>;
  remove: (typeKey: string) => Promise<void>;
  /** Put a built-in manual back to its shipped version, then re-read the list. */
  reset: (typeKey: string) => Promise<void>;
}

export function useTaskManuals(): UseTaskManuals {
  const [manuals, setManuals] = useState<TaskManualSummaryView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const reads = useFailedReads(() => void refetch().catch(() => {}));
  const refetch = useCallback(
    () =>
      reads.land(api.listTaskManuals(), (next) => {
        setManuals(next);
        setError(false);
      }),
    [reads],
  );

  useEffect(() => {
    let alive = true;

    refetch()
      .catch((e) => {
        console.warn("useTaskManuals: initial load failed", e);
        if (alive) setError(true);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    const unsubscribe = api.subscribeEvents((topic) => {
      if (topic !== "task_manual") return;
      refetch().catch((e) =>
        console.warn("useTaskManuals: SSE refetch failed", e)
      );
    });

    return () => {
      alive = false;
      unsubscribe();
    };
  }, [refetch]);

  const create = useCallback(
    async (displayName: string) => {
      const created = await api.createTaskManual(displayName);
      // The manual EXISTS from here on — the directory refresh only decides how
      // soon the new row shows. Rejecting on it would tell the caller the create
      // failed, and the retry collides with the manual it just made.
      try {
        await refetch();
      } catch (e) {
        console.warn(
          "useTaskManuals: post-create refetch failed (the manual was created)",
          e
        );
      }
      return created;
    },
    [refetch]
  );

  const update = useCallback(
    async (typeKey: string, patch: TaskManualPatch) => {
      await api.updateTaskManual(typeKey, patch);
      // The patch has landed; the list re-read is the separate step. Letting it
      // reject here is what puts 儲存失敗 on TaskManualsPage over a saved edit.
      try {
        await refetch();
      } catch (e) {
        console.warn(
          "useTaskManuals: post-update refetch failed (the manual was updated)",
          e
        );
      }
    },
    [refetch]
  );

  const remove = useCallback(
    async (typeKey: string) => {
      await api.deleteTaskManual(typeKey);
      // The manual is deleted whatever the directory read does next.
      try {
        await refetch();
      } catch (e) {
        console.warn(
          "useTaskManuals: post-delete refetch failed (the manual was deleted)",
          e
        );
      }
    },
    [refetch]
  );

  const reset = useCallback(
    async (typeKey: string) => {
      await api.resetTaskManual(typeKey);
      try {
        await refetch();
      } catch (e) {
        console.warn(
          "useTaskManuals: post-reset refetch failed (the manual was reset)",
          e
        );
      }
    },
    [refetch]
  );

  return { manuals, loading, error, refetch, create, update, remove, reset };
}

interface UseTaskManual {
  /** The manual in full, or `null` while it has not been read (loading,
   * failed, or an unknown type_key). Never a fabricated blank manual: an
   * editor seeded from one would let 完成編輯 write an empty SOP over a real
   * one. */
  manual: TaskManualView | null;
  loading: boolean;
  /** The read REJECTED — a state the list could not have reported, since the
   * list row can be present and this read still fail. */
  error: boolean;
  refetch: () => Promise<void>;
}

/**
 * ONE task manual in full (`GET /api/task-manuals/{type_key}`) — what the
 * 任務定義 sub-page reads since T-1170 took `sop_md` off the list answer.
 *
 * Reconciles on the same "task_manual" topic the list listens on, so a
 * 版本紀錄 restore and another tab's edit both land here.
 *
 * `typeKey` is `""` for "no manual on screen": nothing is requested and nothing
 * is subscribed.
 */
export function useTaskManual(typeKey: string): UseTaskManual {
  const [manual, setManual] = useState<TaskManualView | null>(null);
  const [loading, setLoading] = useState(typeKey !== "");
  const [error, setError] = useState(false);

  const loadRef = useRef<() => Promise<void>>(async () => {});
  const refetch = useCallback(() => loadRef.current(), []);

  useEffect(() => {
    if (typeKey === "") {
      loadRef.current = async () => {};
      setManual(null);
      setLoading(false);
      setError(false);
      return;
    }
    let alive = true;
    // Drop the previous manual's documents at once — otherwise switching types
    // shows the previous SOP under the new heading until the fetch lands.
    setManual(null);
    setLoading(true);

    const reads = watchFailedReads(() => void load().catch(() => {}));
    const load = () =>
      reads.land(api.getTaskManual(typeKey), (next) => {
        if (!alive) return;
        setManual(next);
        setError(false);
      });
    loadRef.current = load;

    load().catch((e) => {
      console.warn("useTaskManual: initial load failed", e);
      if (alive) setError(true);
    }).finally(() => {
      if (alive) setLoading(false);
    });

    const unsubscribe = api.subscribeEvents((topic) => {
      if (topic !== "task_manual") return;
      load().catch((e) => console.warn("useTaskManual: SSE refetch failed", e));
    });

    return () => {
      alive = false;
      reads.stop();
      unsubscribe();
    };
  }, [typeKey]);

  return { manual, loading, error, refetch };
}

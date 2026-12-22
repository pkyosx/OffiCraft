// The external cards that were answered or expired, of all time, newest first —
// what 近期已回覆 lists when 回答者 is only 外部. The server pages each status by
// itself, so two lists are read and merged here.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { ReplyCardRow } from "../api/adapter";
import { isHttpStatus } from "../api/errors";
import { createDeltaSink } from "../lib/deltaSink";
import { useFailedReads } from "./useFailedReadWatch";

export const EXTERNAL_HISTORY_PAGE = 30;

type Status = "answered" | "expired";
interface Stream {
  rows: ReplyCardRow[];
  done: boolean;
}
type Streams = Record<Status, Stream>;

const STATUSES: readonly Status[] = ["answered", "expired"];
const stampOf = (c: ReplyCardRow) => (c.status === "expired" ? c.expiredTs : c.answeredTs) ?? 0;
const oldestOf = (s: Stream) => (s.rows.length ? stampOf(s.rows[s.rows.length - 1]) : Infinity);

/** The merged rows down to where both lists are known: below the oldest row of a
 * list that has more, the other list's rows could have a row missing between
 * them, and it would appear above ones already on screen. */
function mergeStreams(streams: Streams): ReplyCardRow[] {
  const knownFrom = Math.max(-Infinity, ...STATUSES.filter((s) => !streams[s].done).map((s) => oldestOf(streams[s])));
  return STATUSES.flatMap((s) => streams[s].rows)
    .filter((c) => stampOf(c) >= knownFrom)
    .sort((a, b) => stampOf(b) - stampOf(a));
}

export interface ExternalReplyHistory {
  rows: ReplyCardRow[];
  /** The first page is in. */
  loaded: boolean;
  /** Older cards exist that `rows` does not hold. */
  hasMore: boolean;
  /** The last read failed; it is retried by itself. */
  error: boolean;
  /** Read the next page. Nothing happens while a read is on its way. */
  loadMore: () => void;
}

export function useExternalReplyHistory(enabled: boolean): ExternalReplyHistory {
  const [streams, setStreams] = useState<Streams | null>(null);
  const [error, setError] = useState(false);
  const streamsRef = useRef<Streams | null>(null);
  const genRef = useRef(0);
  const busyRef = useRef(false);
  const retryRef = useRef<() => void>(() => {});
  const reads = useFailedReads(() => retryRef.current());

  const run = useCallback(
    (read: () => Promise<Streams>, retry: () => void) => {
      const gen = ++genRef.current;
      busyRef.current = true;
      retryRef.current = retry;
      reads.watch(read()).then(
        (next) => {
          if (gen !== genRef.current) return;
          busyRef.current = false;
          streamsRef.current = next;
          setStreams(next);
          setError(false);
        },
        (e: unknown) => {
          if (gen !== genRef.current) return;
          busyRef.current = false;
          // The row this page was to follow has left the list: start over.
          if (isHttpStatus(e, 404)) {
            retry();
            return;
          }
          console.warn("useExternalReplyHistory: read failed", e);
          setError(true);
        },
      );
    },
    [reads],
  );

  /** Read again as many rows as are held, so a change shows without folding the
   * list back to its first page. */
  const reload = useCallback(() => {
    run(async () => {
      const [answered, expired] = await Promise.all(
        STATUSES.map(async (status): Promise<Stream> => {
          const limit = Math.max(EXTERNAL_HISTORY_PAGE, streamsRef.current?.[status].rows.length ?? 0);
          const rows = await api.listExternalReplyCards(status, { limit });
          return { rows, done: rows.length < limit };
        }),
      );
      return { answered, expired };
    }, reload);
  }, [run]);

  const loadMore = useCallback(() => {
    const held = streamsRef.current;
    if (!held || busyRef.current) return;
    const open = STATUSES.filter((s) => !held[s].done);
    if (open.length === 0) return;
    // The list that ends first is the one that holds the merged list back.
    const status = open.reduce((a, b) => (oldestOf(held[a]) >= oldestOf(held[b]) ? a : b));
    const { rows } = held[status];
    run(async () => {
      const page = await api.listExternalReplyCards(status, {
        limit: EXTERNAL_HISTORY_PAGE,
        beforeId: rows[rows.length - 1]?.id,
      });
      return {
        ...held,
        [status]: { rows: [...rows, ...page], done: page.length < EXTERNAL_HISTORY_PAGE },
      };
    }, reload);
  }, [run, reload]);

  useEffect(() => {
    if (!enabled) return;
    reads.start();
    reload();
    const unsubscribe = api.subscribeEvents(
      createDeltaSink((batch) => {
        const held = STATUSES.flatMap((s) => streamsRef.current?.[s].rows ?? []);
        const editsHeldTask =
          batch.topics.has("task") &&
          (batch.unnamed || held.some((c) => c.task != null && batch.ids.has(c.task.id)));
        if (batch.topics.has("reply_card") || editsHeldTask) reload();
      }),
    );
    return () => {
      unsubscribe();
      reads.stop();
      genRef.current += 1;
      busyRef.current = false;
      streamsRef.current = null;
      setStreams(null);
      setError(false);
    };
  }, [enabled, reload, reads]);

  const rows = useMemo(() => (streams ? mergeStreams(streams) : []), [streams]);
  return {
    rows,
    loaded: streams !== null,
    hasMore: streams !== null && STATUSES.some((s) => !streams[s].done),
    error,
    loadMore,
  };
}

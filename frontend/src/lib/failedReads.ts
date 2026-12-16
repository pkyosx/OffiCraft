// Reads that failed while the event stream stayed healthy. No event will ask for
// them again, so the next return to the page does — for those reads only.

import { isHttpStatus } from "../api/errors";
import { registerSharedReset } from "./sharedSnapshot";

export interface FailedReadWatch {
  /** Watch one attempt; returns `read` itself. */
  watch<T>(read: Promise<T>): Promise<T>;
  /** Watch one attempt and hand its answer to `onAnswer`, unless an attempt sent
   * after it has already answered: the older answer may predate what the newer
   * one shows. An attempt overtaken this way settles quietly, failed or not. */
  land<T>(read: Promise<T>, onAnswer: (answer: T) => void): Promise<void>;
  /** Nobody needs the answer any more. */
  stop(): void;
  start(): void;
}

const owed = new Set<() => void>();

/** `again` sends the read once more; it must handle its own rejection. */
export function watchFailedReads(again: () => void): FailedReadWatch {
  let issued = 0;
  let landed = 0;
  let failed = 0;
  let stopped = false;
  const reread = () => again();
  const watch = <T>(read: Promise<T>): Promise<T> => {
    const order = ++issued;
    read.then(
      () => {
        landed = Math.max(landed, order);
        // An answer sent before the failed read may lack what that one was for.
        if (order > failed) owed.delete(reread);
      },
      (e) => {
        if (order < landed) return;
        // "No such thing" is an answer, not a failure.
        if (isHttpStatus(e, 404)) {
          landed = order;
          if (order > failed) owed.delete(reread);
          return;
        }
        if (stopped) return;
        failed = Math.max(failed, order);
        owed.add(reread);
      },
    );
    return read;
  };
  return {
    watch,
    land(read, onAnswer) {
      const attempt = watch(read);
      const order = issued;
      return attempt.then(
        (answer) => {
          if (order >= landed) onAnswer(answer);
        },
        (e) => {
          if (order >= landed) throw e;
        },
      );
    },
    stop() {
      stopped = true;
      owed.delete(reread);
    },
    start() {
      stopped = false;
    },
  };
}

export function rereadFailed(): void {
  const due = [...owed];
  owed.clear();
  for (const reread of due) {
    try {
      reread();
    } catch (e) {
      console.error("failedReads: re-read threw", e);
    }
  }
}

registerSharedReset(() => owed.clear());

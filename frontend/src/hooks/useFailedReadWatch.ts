import { useEffect, useRef, useState } from "react";
import { watchFailedReads, type FailedReadWatch } from "../lib/failedReads";

/** `watchFailedReads` for a read that lives in a callback rather than an effect.
 * The returned object is stable. */
export function useFailedReads(again: () => void): FailedReadWatch {
  const latest = useRef(again);
  latest.current = again;
  const [reads] = useState(() => watchFailedReads(() => latest.current()));
  useEffect(() => {
    reads.start();
    return reads.stop;
  }, [reads]);
  return reads;
}

export function useFailedReadWatch(again: () => void): FailedReadWatch["watch"] {
  return useFailedReads(again).watch;
}

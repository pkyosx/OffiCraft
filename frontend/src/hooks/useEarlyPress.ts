import { useEffect, useRef } from "react";

/** Long enough for the second press of a double click. */
const EARLY_PRESS_MS = 500;

/** Whether the click being handled belongs to the press that swapped the controls under
 * the pointer at `swappedAt` (`performance.now()`; null: no swap to guard). 🔴 The
 * second press of a double click would land on whatever took that button's place: an
 * option nobody meant to pick, or a send button that is already armed. A true reading
 * uses that press up. */
export function useEarlyPress(swappedAt: number | null): () => boolean {
  // A pointer pressed that early stays too early however late it is let go. Not every
  // press ends in a click (a scroll, a disabled button), so a key ends it too.
  const early = useRef(false);
  const swapping = () => swappedAt !== null && performance.now() - swappedAt < EARLY_PRESS_MS;
  useEffect(() => {
    if (swappedAt === null) return;
    const press = () => void (early.current = swapping());
    const pressDone = () => void (early.current = false);
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("click", pressDone);
    document.addEventListener("keydown", pressDone, true);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("click", pressDone);
      document.removeEventListener("keydown", pressDone, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `swapping` reads only `swappedAt`
  }, [swappedAt]);
  return () => {
    const tooEarly = swapping() || early.current;
    early.current = false;
    return tooEarly;
  };
}

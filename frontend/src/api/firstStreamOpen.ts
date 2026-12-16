// Holds the reads of a page that is loading until its event stream is open, so
// that no change falls between the two. Without it every read sent before the
// open has to be sent again after it.

/** A page whose stream does not open still loads, this much later. */
export const FIRST_OPEN_LIMIT_MS = 2_000;

/** `opening`: the session's first stream has been asked for and has neither
 * opened nor failed. `lost`: a stream failed, or took longer than the limit. */
let state: "none" | "opening" | "open" | "lost" = "none";
/** Something on screen may be older than what the next open will deliver. */
let mayHaveMissed = false;
let released: (() => void)[] = [];
let limit: ReturnType<typeof setTimeout> | null = null;

function become(next: typeof state): void {
  state = next;
  if (next === "opening") return;
  if (limit !== null) clearTimeout(limit);
  limit = null;
  const held = released;
  released = [];
  held.forEach((release) => release());
}

export function streamAskedFor(): void {
  if (state === "none") become("opening");
}

/** Returns whether everything has to be read again. */
export function streamOpened(): boolean {
  const resync = mayHaveMissed || state === "open";
  mayHaveMissed = false;
  become("open");
  return resync;
}

export function streamLost(): void {
  mayHaveMissed = true;
  become("lost");
}

/** Nobody listens any more: the next subscriber is a page loading again. */
export function streamDropped(): void {
  mayHaveMissed = false;
  become("none");
}

/** True while the reads of the loading page are still held. */
export function firstStreamOpening(): boolean {
  return state === "opening";
}

/** Resolves when a read may go out. The limit runs from the first read held. */
export async function untilReadMaySend(): Promise<void> {
  while (state === "opening") {
    limit ??= setTimeout(() => become("lost"), FIRST_OPEN_LIMIT_MS);
    await new Promise<void>((resolve) => released.push(resolve));
  }
  if (state !== "open") mayHaveMissed = true;
}

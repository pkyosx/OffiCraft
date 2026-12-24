import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from "react";
import type { ChannelStatusView, ConsolePageView } from "../types";
import { api } from "../api";
import { ApiError } from "../api/errors";
import { CHANNEL_STATE_EVENT, presentKeyAgain } from "../channel/browserChannel";

// One shared read for every mark on screen: PresenceBadge renders once per
// member, and a fetch per badge would multiply the load by the roster size.
// Polled because nothing pushes it: which connection a member last used is an
// in-memory observation on the server with no SSE delta.
const POLL_MS = 30_000;

let current: ChannelStatusView | null = null;
let failed = false;
let inflight: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let subscribers = 0;
const listeners = new Set<() => void>();

// A read already in flight may predate what the caller just did (the first
// browser's join turns enforce mode on; Enforce encryption; a 409): wait it out and read
// again.
function freshChannelStatus(): Promise<ChannelStatusView | null> {
  return (inflight ?? Promise.resolve())
    .then(() => refreshChannelStatus())
    .then(() => (failed ? null : current));
}

function refreshAfterJoin() {
  void freshChannelStatus();
}

// A new station turns enforce mode on by itself only on a browser key
// registration that comes through the channel, never on the direct one that
// joins: this browser presents its key again once its join has completed and
// the status says it can (the join's end reads the status again); a 200 that
// did not turn it on (the server waits for members after a restart), a server
// error or a dropped connection is tried again on a later read, at most once a
// minute, and a refusal only after the status has changed.
const PRESENT_KEY_AGAIN_MS = 60_000;
let presentedAt = 0;
let presentRefused = false;
let presenting = false;

function waitsForAutoEnforce(st: ChannelStatusView): boolean {
  return st.autoEnforcePending && !st.enforce && st.channelAvailable && st.migrationComplete;
}

function maybePresentKeyAgain(st: ChannelStatusView) {
  if (!waitsForAutoEnforce(st)) {
    presentedAt = 0;
    presentRefused = false;
    return;
  }
  if (presenting || presentRefused || (presentedAt && Date.now() - presentedAt < PRESENT_KEY_AGAIN_MS)) return;
  presenting = true;
  presentedAt = Date.now();
  void presentKeyAgain()
    .then((sent) => {
      if (sent) void freshChannelStatus();
      // Nothing went out: the read when this browser's join completes must not
      // wait out the minute a read before the join started.
      else presentedAt = 0;
    })
    .catch((e) => {
      console.warn("useChannelStatus: presenting this browser's key again failed", e);
      presentRefused = isRefusal(e);
    })
    .finally(() => {
      presenting = false;
    });
}

// Any 4xx but 429 is the server saying no (a revoked key, one held by a
// machine, a sign-in that ran out); a 429 only says not now.
function isRefusal(e: unknown): boolean {
  return e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 429;
}

function emit() {
  for (const l of listeners) l();
}

export function refreshChannelStatus(): Promise<void> {
  if (inflight) return inflight;
  lastReadAt = Date.now();
  // Deferred so an api double without this method fails as a rejected read,
  // not as a throw inside a render effect.
  inflight = Promise.resolve()
    .then(() => api.getChannelStatus())
    .then((next) => {
      current = next;
      failed = false;
      maybePresentKeyAgain(next);
      if (document.visibilityState === "hidden") pollWhileHidden();
    })
    .catch((e) => {
      console.warn("useChannelStatus: load failed", e);
      failed = true;
    })
    .finally(() => {
      inflight = null;
      emit();
    });
  return inflight;
}

/** What saving the console page answered, on screen at once. The caller still
 * reads the status again: a read sent before the save can land after this. */
export function adoptConsolePage(consolePage: ConsolePageView): void {
  if (current) current = { ...current, consolePage };
  emit();
}

/** Test seam: forget the shared state between tests. */
export function resetChannelStatusForTest() {
  current = null;
  failed = false;
  inflight = null;
  presentedAt = 0;
  presentRefused = false;
  presenting = false;
  lastReadAt = 0;
  stopPolling();
  window.removeEventListener(CHANNEL_STATE_EVENT, refreshAfterJoin);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  subscribers = 0;
  listeners.clear();
}

// A hidden page shows no mark, so it is not polled. Coming back reads at once
// only if a poll fell due meanwhile; otherwise the poll resumes when it would
// have come, so leaving for a moment costs nothing.
let lastReadAt = 0;

// Except while a new station's enforce mode still waits on this browser: the
// poll is what presents the key again, and the only tab may sit in the
// background for hours. Not gated on the move being complete: it can complete
// while the tab is hidden, and only a read will notice.
function pollWhileHidden() {
  if (subscribers === 0) return;
  if (current !== null && current.autoEnforcePending && !current.enforce) {
    if (timer === null) pollAfter(POLL_MS);
  } else {
    stopPolling();
  }
}

function pollAfter(ms: number) {
  stopPolling();
  timer = setTimeout(() => {
    timer = null;
    void refreshChannelStatus();
    pollAfter(POLL_MS);
  }, ms);
}

function stopPolling() {
  if (timer) clearTimeout(timer);
  timer = null;
}

function onVisibilityChange() {
  if (document.visibilityState === "hidden") {
    pollWhileHidden();
  } else if (timer === null) {
    const since = Date.now() - lastReadAt;
    // A clock that went back cannot say how long it has been.
    if (since < 0 || since >= POLL_MS) {
      void refreshChannelStatus();
      pollAfter(POLL_MS);
    } else {
      pollAfter(POLL_MS - since);
    }
  }
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export interface UseChannelStatus {
  /** null while loading or when the read failed. */
  status: ChannelStatusView | null;
  error: boolean;
  /** Reads the status again, after any read already in flight; resolves with
   * null when that read failed (the last good one stays on screen). */
  refresh: () => Promise<ChannelStatusView | null>;
}

export function useChannelStatus(): UseChannelStatus {
  const status = useSyncExternalStore(subscribe, () => current);
  const error = useSyncExternalStore(subscribe, () => failed);
  useEffect(() => {
    subscribers += 1;
    if (subscribers === 1) {
      void refreshChannelStatus();
      if (document.visibilityState !== "hidden") pollAfter(POLL_MS);
      window.addEventListener(CHANNEL_STATE_EVENT, refreshAfterJoin);
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    return () => {
      subscribers -= 1;
      if (subscribers === 0) {
        window.removeEventListener(CHANNEL_STATE_EVENT, refreshAfterJoin);
        document.removeEventListener("visibilitychange", onVisibilityChange);
        stopPolling();
      }
    };
  }, []);
  return { status, error, refresh: freshChannelStatus };
}

const ChannelStatusContext = createContext<ChannelStatusView | null>(null);

/** Mounted once in App. The marks read the context instead of the hook so a
 * surface that must not touch the api while painting (ChatArea) stays quiet;
 * without a provider they show nothing. */
export function ChannelStatusProvider({ children }: { children: ReactNode }) {
  const { status } = useChannelStatus();
  return <ChannelStatusContext.Provider value={status}>{children}</ChannelStatusContext.Provider>;
}

export function useChannelStatusContext(): ChannelStatusView | null {
  return useContext(ChannelStatusContext);
}

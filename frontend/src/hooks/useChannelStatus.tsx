import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from "react";
import type { ChannelStatusView } from "../types";
import { api } from "../api";
import { CHANNEL_STATE_EVENT } from "../channel/browserChannel";

// One shared read for every mark on screen: PresenceBadge renders once per
// member, and a fetch per badge would multiply the load by the roster size.
// Polled because nothing pushes it: which connection a member last used is an
// in-memory observation on the server with no SSE delta.
const POLL_MS = 30_000;

let current: ChannelStatusView | null = null;
let failed = false;
let inflight: Promise<void> | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let subscribers = 0;
const listeners = new Set<() => void>();

// This browser's own join lands after the console's first read (the join
// follows the login), so without this re-read its key stays off the joined list
// until the next poll. A read already in flight may predate the join.
function refreshAfterJoin() {
  void (inflight ?? Promise.resolve()).then(() => refreshChannelStatus());
}

function emit() {
  for (const l of listeners) l();
}

export function refreshChannelStatus(): Promise<void> {
  if (inflight) return inflight;
  // Deferred so an api double without this method fails as a rejected read,
  // not as a throw inside a render effect.
  inflight = Promise.resolve()
    .then(() => api.getChannelStatus())
    .then((next) => {
      current = next;
      failed = false;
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

/** Joined = an active (not pending, not removed) key, counted per kind. */
export function channelJoinedCounts(status: ChannelStatusView): { machines: number; browsers: number } {
  const active = status.keys.filter((k) => k.status === "active");
  return {
    machines: active.filter((k) => k.kind === "machine").length,
    browsers: active.filter((k) => k.kind !== "machine").length,
  };
}

// Members sent a re-wake that have not come back yet. The legacy list only
// counts online members, so a stopped member drops off it the moment it stops;
// without this the yellow mark vanishes before the member is actually on the
// channel. Client-side only: lost on reload, which is acceptable for a hint.
let rewaking: ReadonlySet<string> = new Set();

export function markRewaking(ids: string[]) {
  if (ids.length === 0) return;
  rewaking = new Set([...rewaking, ...ids]);
  emit();
}

export function clearRewaking(id: string) {
  if (!rewaking.has(id)) return;
  const next = new Set(rewaking);
  next.delete(id);
  rewaking = next;
  emit();
}

export function useChannelRewaking(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => rewaking);
}

/** Test seam: forget the shared state between tests. */
export function resetChannelStatusForTest() {
  rewaking = new Set();
  current = null;
  failed = false;
  inflight = null;
  if (timer) clearInterval(timer);
  timer = null;
  window.removeEventListener(CHANNEL_STATE_EVENT, refreshAfterJoin);
  subscribers = 0;
  listeners.clear();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export interface UseChannelStatus {
  /** null while loading or when the read failed. */
  status: ChannelStatusView | null;
  error: boolean;
  refresh: () => Promise<void>;
}

export function useChannelStatus(): UseChannelStatus {
  const status = useSyncExternalStore(subscribe, () => current);
  const error = useSyncExternalStore(subscribe, () => failed);
  useEffect(() => {
    subscribers += 1;
    if (subscribers === 1) {
      void refreshChannelStatus();
      timer = setInterval(() => void refreshChannelStatus(), POLL_MS);
      window.addEventListener(CHANNEL_STATE_EVENT, refreshAfterJoin);
    }
    return () => {
      subscribers -= 1;
      if (subscribers === 0) {
        window.removeEventListener(CHANNEL_STATE_EVENT, refreshAfterJoin);
        if (timer) clearInterval(timer);
        timer = null;
      }
    };
  }, []);
  return { status, error, refresh: refreshChannelStatus };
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

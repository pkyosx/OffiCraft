// Members the roster list leaves out: released outsource members and staff who
// have left. `GET /api/members/{id}` still serves both. Each id is read once and
// shared by every display point.

import { api } from "../api";
import type { OutsourceWorkerView } from "../api/adapter";
import { AUTH_LOGIN_EVENT } from "../api/auth";
import { AUTH_EXPIRED_EVENT } from "../api/client";
import { watchFailedReads, type FailedReadWatch } from "../lib/failedReads";
import { registerSharedReset } from "../lib/sharedSnapshot";
import type { AvatarState } from "../lib/themeBundle";
import type { Member } from "../types";

// null = read and not resolvable; asked again only on a return to the page, and
// only if the read failed rather than answered "no such member".
const cache = new Map<string, OutsourceWorkerView | null>();
/** Held rows from before the member left the list: shown for the name, to be
 * read again. */
const outdated = new Set<string>();
/** A re-read that failed; tried again after the next list, not at once. */
const retryAfterNextList = new Set<string>();
const inflight = new Set<string>();
const failedReads = new Map<string, FailedReadWatch>();
// id → the mounted callers holding it. A settle wakes only those: a page of
// hundreds of cards would otherwise re-render every card once per answer.
const listeners = new Map<string, Set<() => void>>();
let session = 0;

function notify(id: string): void {
  for (const l of [...(listeners.get(id) ?? [])]) l();
}

export function listenUnlisted(ids: readonly string[], l: () => void): () => void {
  for (const id of ids) {
    let set = listeners.get(id);
    if (!set) listeners.set(id, (set = new Set()));
    set.add(l);
  }
  return () => {
    for (const id of ids) {
      const set = listeners.get(id);
      set?.delete(l);
      if (set?.size === 0) listeners.delete(id);
    }
  };
}

export function unlistedMember(id: string): OutsourceWorkerView | undefined {
  return cache.get(id) ?? undefined;
}

function watchOf(id: string): FailedReadWatch {
  let reads = failedReads.get(id);
  if (!reads) {
    reads = watchFailedReads(() => {
      if (!listeners.has(id)) return;
      outdated.add(id);
      readUnlistedMember(id);
    });
    failedReads.set(id, reads);
  }
  return reads;
}

/** Read `id` unless its row is held or on its way. */
export function readUnlistedMember(id: string): void {
  if (inflight.has(id) || (cache.has(id) && !outdated.has(id))) return;
  const mine = session;
  inflight.add(id);
  outdated.delete(id);
  watchOf(id)
    .watch(api.getOutsourceWorker(id))
    .then(
      (row) => {
        if (mine !== session) return;
        // Sent before the member left the list: it may still name their task.
        if (outdated.has(id) && cache.get(id)) return;
        cache.set(id, row);
      },
      () => {
        if (mine !== session) return;
        if (cache.get(id)) retryAfterNextList.add(id);
        else cache.set(id, null);
      },
    )
    .then(() => {
      if (mine !== session) return;
      inflight.delete(id);
      notify(id);
    });
}

function nameOnlyRow(m: Member): OutsourceWorkerView {
  return {
    id: m.id,
    codename: m.name,
    avatarUrl: m.avatarUrl,
    avatarStateUrls: m.avatarStateUrls,
    model: m.model,
    effort: m.effort,
    taskId: "",
  };
}

/** A roster list landed: whoever it no longer holds may have been released, and a
 * row read before that still says which task they were on. */
export function followRosterList(listed: readonly Member[], before: readonly Member[]): void {
  const onRoster = new Set(listed.map((m) => m.id));
  const stale = new Set<string>();
  for (const m of before) {
    if (onRoster.has(m.id)) continue;
    cache.set(m.id, m.outsource ?? nameOnlyRow(m));
    stale.add(m.id);
  }
  for (const [id, row] of cache) {
    if (!onRoster.has(id) && (row?.status === "assigned" || row?.status === "active")) {
      stale.add(id);
    }
  }
  for (const id of retryAfterNextList) if (!onRoster.has(id)) stale.add(id);
  retryAfterNextList.clear();
  for (const id of stale) {
    const row = cache.get(id);
    // No status until the read answers: the display draws a task only for a
    // member known to be on the job.
    if (row) cache.set(id, { ...row, status: "" });
    outdated.add(id);
    notify(id);
  }
}

/** Keep the held rows in step with an avatar changed from a detail panel that may
 * be open beside them. */
export function updateCachedWorkerAvatar(id: string, avatarUrl: string, state?: AvatarState): void {
  const current = cache.get(id);
  if (!current) return;
  if (state) {
    const avatarStateUrls = { ...current.avatarStateUrls, [state]: avatarUrl || undefined };
    cache.set(id, { ...current, avatarStateUrls });
  } else {
    cache.set(id, { ...current, avatarUrl });
  }
  notify(id);
}

export function forgetUnlistedMembers(): void {
  session += 1;
  cache.clear();
  outdated.clear();
  retryAfterNextList.clear();
  inflight.clear();
  for (const reads of failedReads.values()) reads.stop();
  failedReads.clear();
}

registerSharedReset(forgetUnlistedMembers);
if (typeof window !== "undefined") {
  window.addEventListener(AUTH_LOGIN_EVENT, () => {
    forgetUnlistedMembers();
    for (const id of [...listeners.keys()]) notify(id);
  });
  window.addEventListener(AUTH_EXPIRED_EVENT, forgetUnlistedMembers);
}

// hooks/useReplyCards.tsx — the 待我回覆 page's data AND the nav badge's waiting
// count, from ONE shared source (T-e862 同源化). The WAITING list is the
// always-live pane (mount + every "reply_card" SSE delta), fetched alongside
// the cheap counts. The HANDLED list (answered + expired, merged newest-first
// by their handled stamp) is DEFERRED (owner 已回覆卡預設不載): the lists are
// pulled only once the page selects 已回覆 (loadHandled). Reconcile-by-refetch (contract B): a
// delta REFETCHES — the waiting list + counts always, and the handled lists
// only once loaded — never merges an event payload. The
// answer/re-answer/expire actions do NOT refetch directly — see T-a3e4 step 8
// below.
//
// T-e862 (狀態競態修復):
//  ① REQUEST SEQUENCING. refetchWaiting/refetchHandled are fired concurrently
//     and out of order (a resolve + its own reply_card fan-out + a peer's new
//     card each kick one), each ending in a bare setWaiting(w). With no
//     ordering guard the LAST promise to resolve won — a late-arriving STALE
//     snapshot could clobber a newer, fuller one and silently drop a card
//     (badge said 2, list showed 1, until refresh). Each refetch now stamps a
//     monotonic generation id and only commits if it is still the latest —
//     late stale responses are dropped, killing the last-write-wins.
//  ② SAME SOURCE for badge + list + title. The nav badge (useReplyCardCount)
//     used to ride a SEPARATE count-endpoint fetch on a SEPARATE hook with its
//     OWN SSE subscription, so it and the list sat on two different snapshots
//     from two different instants — the structural crack behind "badge 2 /
//     list 1". The waiting list now lives in ONE app-wide provider; the badge
//     is literally waiting.length off that same authoritative array, and the
//     page title 「待我回覆 · N」 reads the same length. One source, one
//     subscription — they cannot disagree.
//
// T-a3e4 step 8 (一次動作只重抓一輪):
//   ONE owner action used to cost TWO complete refetch rounds. The action path
//   (answer/reanswer/expire → refetchAfterAction) and the SSE handler each
//   fired their own refetch for the SAME write, because the server publishes
//   its `reply_card` delta for the owner's own write too. ①'s generation guard
//   dedupes the COMMIT, not the REQUEST — the loser's response was downloaded
//   in full and then thrown away. Measured against a real ocserverd over a
//   25-card waiting pane: one answered card = 48 per-card GETs (24 cards × 2)
//   and 100,952 B, against 25 GETs / 51,599 B for the same pane on mount.
//   An isolation control pinned the cause: a delta the cockpit did NOT cause
//   (someone else opening a card) produced exactly ONE round, so the second
//   round belonged to the local action path, not to a doubled stream.
//
//   ⇒ The actions no longer refetch. 🔴 But they DO reconcile: each action
//   folds the transition its own write returned into the card this pane had
//   already read (`adoptWrite` below), which costs zero requests. T-91 changed
//   that fold from a REPLACE to a MERGE, and did NOT rename the function: it is
//   still called `adoptWrite`, but it no longer adopts the answer wholesale —
//   see `mergeReplyCardRowWrite`. The rename is deliberately out of this package's
//   scope, so read the name as history, not as a description of what it does.
//   The earlier version of this note said the delta was "the
//   single reconcile trigger" for the action path too — that made the pane's
//   correctness depend on an OPTIONAL live event, and with the EventSource down
//   or one frame missed the server had accepted the answer while the pane (and
//   therefore the nav badge) still showed the card as waiting, sending the owner
//   back into it for a 409. Do NOT re-derive that as "the accepted trade": the
//   trade step 8 actually bought was one fewer ROUND, not a lost fallback.
//   The delta remains the reconcile trigger for every write this cockpit did NOT
//   make, and it is sufficient in BOTH adapters — this is the load-bearing fact, so
//   check it before touching either: the http adapter gets the delta from the
//   server (`publishReplyCard` runs AFTER the row is committed and BEFORE the
//   response is flushed, so a delta-triggered read can never precede the
//   write), and the mock fans its OWN `reply_card` topic from inside
//   answer/reanswer/expire (`emitTopic`, called synchronously after it mutates
//   the in-memory card). The old comment here claimed the direct refetch
//   existed "so the mock behaves identically" — that stopped being true when
//   the mock grew emitTopic, and the stale justification is what kept the
//   duplicate alive.
//   ⚠️ `refresh()` is NOT part of this and still refetches unconditionally: its
//   caller (a 409 answer — the card was already handled elsewhere) learned its
//   snapshot is stale from a write it did not make, so there is no delta of its
//   own on the way.
//
// THE PANES HOLD LIGHT ROWS, NOT CARDS (owner ruling 2026-09-07). `?view=full`
// — the projection that once let this provider pull whole panes of full cards in
// one request — is gone from the wire, and with it the choice between "one
// request per pane" and "one request per card". `api.listReplyCards` answers
// with `ReplyCardRow[]`: the ask's title, who opened it, its status and stamps,
// its task ref. That is everything a COLLAPSED row draws.
//
// A card's interior is read ONE CARD AT A TIME, by the row the owner actually
// opens (RepliesPage's expand → `api.getReplyCard`), which is the posture the
// inline chat card has always had. So an unopened card costs nothing at all,
// where the old full pane paid for every card whether or not anybody looked at
// it — and the N+1 the projection existed to kill cannot come back, because
// nothing here walks the pane hydrating rows.
//
// 🔴 IT IS A FIXED NUMBER OF REQUESTS PER PANE, NOT "one request for the whole
// screen". This provider still makes its own count/status reads, and once
// 已回覆 has been selected it is three list requests (waiting + answered +
// expired), not one.
// On top of that sits one `getReplyCard` per card the OWNER opens — a number the
// owner controls, not the pane size.

// A single pane snapshot is also no longer an internally skewed slice: it is
// one response, not an index plus N later reads. The three panes are still
// three separate requests, so the skew between PANES is unchanged.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  ReplyCardRow,
  ReplyCardWriteReceipt,
  ReplyCardAdditionInput,
  ReplyCardAnswerInput,
  ReplyCardExternalPatch,
  ReplyCardExternalReceipt,
  ReplyCardExternalWrite,
} from "../api/adapter";
import { api } from "../api";
import { useFailedReadWatch, useFailedReads } from "./useFailedReadWatch";
import { createDeltaSink, type DeltaBatch } from "../lib/deltaSink";
import {
  mergeReplyCardExternal,
  mergeReplyCardRowWrite,
  withoutExternalLink,
  withoutExternalSide,
} from "../lib/replyCardReceipt";
import { dropAnswerDraftsExceptOf } from "../lib/chatDraftStore";
import { awaitsConfirmation, awaitsExternal } from "../lib/externalCard";
import { turnReplyCardExternal } from "../lib/turnReplyCardExternal";
import { MAX_TIMEOUT_MS } from "./useNowSeconds";

/** A handled card's pane stamp: answeredTs on an answered card, expiredTs on
 * an expired one (each null on the other kind). */
function handledTs(c: ReplyCardRow): number {
  return c.status === "expired" ? (c.expiredTs ?? 0) : (c.answeredTs ?? 0);
}

interface UseReplyCards {
  /** Cards still waiting for the owner (an external answer he has yet to confirm
   * included) and not snoozed — server-ordered
   * LONGEST-WAITING FIRST. This IS the single authoritative waiting source: the
   * nav badge counts its length, the page renders it, the title reads its
   * length. */
  waiting: ReplyCardRow[];
  /** External cards waiting for the person outside, newest first, and not
   * snoozed. */
  awaitingExternal: ReplyCardRow[];
  /** Hand a waiting card to someone outside. Like the other external writes it
   * resolves once the write landed and is shown. */
  makeExternal: (id: string, write: ReplyCardExternalWrite) => Promise<ReplyCardExternalReceipt>;
  /** Change the settings of an external card. */
  updateExternal: (id: string, change: ReplyCardExternalPatch) => Promise<ReplyCardExternalReceipt>;
  turnBackExternal: (id: string) => Promise<void>;
  /** Stop the link of a card that has been answered, settled or not. */
  revokeExternalLink: (id: string) => Promise<void>;
  /** Pass an external person's answer on to the member. */
  confirmExternal: (id: string, answeredTs: number, addition?: ReplyCardAdditionInput) => Promise<void>;
  /** Waiting cards the owner put aside with 延後, soonest back first. A card
   * moves back into `waiting` by itself at its `snoozedUntilTs`. */
  snoozed: ReplyCardRow[];
  /** Snooze a waiting card until `untilTs` (epoch seconds), or bring it back
   * now with null. Resolves once the write landed and is shown. */
  snooze: (id: string, untilTs: number | null) => Promise<void>;
  /** Cards answered OR expired within the last 24h — merged, newest handled
   * first. EMPTY until `loadHandled()` is called (the page does not list
   * them by default). */
  handled: ReplyCardRow[];
  /** True once the handled lists have actually been fetched. */
  handledLoaded: boolean;
  /** answered + expired within the same 24h window, from the count endpoint
   * the waiting fetch already reads — known before `handled` is loaded. Null
   * until the first count arrives. Unfiltered. */
  handledCount: number | null;
  loading: boolean;
  /** True when the mount fetch REJECTED (500/network; 401 already bounced to
   * login) — so a failed load never masquerades as the ✓ empty state. */
  error: boolean;
  /** Pull the handled lists on demand (the owner expanded the pane). Idempotent
   * and safe to call repeatedly; a repeat just refreshes them. */
  loadHandled: () => Promise<void>;
  /** Nothing shows the handled lists any more: stop following them and forget
   * them, so the next `loadHandled()` reads them afresh. */
  releaseHandled: () => void;
  /** Re-pull the panes on demand — the caller learned the local snapshot is
   * stale (T-4166: a 409 answer means the card is already handled or orphaned,
   * so it must stop rendering as if it still waits). */
  refresh: () => Promise<void>;
  /** Answer a WAITING card (the positive close). Resolving means the WRITE
   * landed AND its own response has been adopted — the card has left the waiting
   * pane by then, with or without the `reply_card` delta (see `adoptWrite`). The
   * other panes' full re-read still rides that delta (T-a3e4 step 8). */
  answer: (id: string, input: ReplyCardAnswerInput) => Promise<void>;
  /** Revise an ANSWERED card's answer (重新決定). Same resolve semantics as
   * `answer`. */
  reanswer: (id: string, input: ReplyCardAnswerInput) => Promise<void>;
  /** Mark a WAITING card expired (作廢 — terminal, not an answer). Same
   * resolve semantics as `answer`. */
  expire: (id: string) => Promise<void>;
  /** Provide a WAITING `secret` card's value. Same resolve semantics as `answer`;
   * the value is not kept anywhere here. */
  provideSecret: (id: string, value: string) => Promise<void>;
}

/** The one shared reply-cards state, driven by the app-wide provider. Both the
 * page (useReplyCards) and the nav badge (useReplyCardCount) read it, so they
 * are the SAME source and can never diverge. */
const ReplyCardsContext = createContext<UseReplyCards | null>(null);

/** The provider that owns the always-live waiting fetch (with request
 * sequencing) and the deferred handled fetch. Mounted app-wide (above the nav
 * badge AND the page) so both share one snapshot and one SSE subscription. */
export function ReplyCardsProvider({ children }: { children: ReactNode }) {
  const value = useReplyCardsState();
  return (
    <ReplyCardsContext.Provider value={value}>
      {children}
    </ReplyCardsContext.Provider>
  );
}

function useReplyCardsState(): UseReplyCards {
  // Every waiting row the server listed, snoozed ones included; the split into
  // `waiting` / `snoozed` is made against `clock` on the way out.
  const [waiting, setWaiting] = useState<ReplyCardRow[]>([]);
  const [clock, setClock] = useState(() => Date.now() / 1000);
  const [nextChangeTs, setNextChangeTs] = useState<number | null>(null);
  const [handled, setHandled] = useState<ReplyCardRow[]>([]);
  const [handledLoaded, setHandledLoaded] = useState(false);
  const [handledCount, setHandledCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  // Live "is the handled pane loaded" flag for the SSE closure (which depends
  // only on the stable refetchers and must not re-subscribe on each load).
  const handledLoadedRef = useRef(false);
  // ① Monotonic generation ids: every refetch takes a ticket on entry and only
  // commits its result if the ticket is still current. A late stale response
  // (an older refetch resolving AFTER a newer one) fails the check and is
  // dropped — this is what kills the last-write-wins that dropped cards.
  const waitingGenRef = useRef(0);
  const handledGenRef = useRef(0);
  // The refetch whose answer each pane holds; behind the one above while a newer
  // one is in flight, and after it failed.
  const waitingLandedRef = useRef(0);
  const handledLandedRef = useRef(0);
  // Live mirror of `waiting`, so adoptWrite below can compute the next array
  // WITHOUT taking `waiting` as a dependency (the action callbacks it feeds are
  // handed to the cards as props; a new identity on every snapshot is churn we
  // do not need). Written wherever `setWaiting` is.
  const waitingRef = useRef<ReplyCardRow[]>([]);
  // ③ Cards THIS cockpit closed with its own write, held until a server snapshot
  // agrees. See `adoptWrite` — without this, a refetch that was already in flight
  // when the owner clicked resolves with a PRE-WRITE snapshot and undoes the
  // adoption. TWO holds, because the two panes are confirmed by OPPOSITE
  // evidence and one release rule cannot serve both:
  //  • waiting — confirmed when a snapshot NO LONGER lists the id.
  //  • handled — confirmed when a snapshot DOES list it with a handled stamp at
  //    least as new as ours (a 重新決定 re-stamps, so mere presence is not
  //    confirmation: a pre-write snapshot lists that card with its OLD stamp).
  const heldFromWaitingRef = useRef<Set<string>>(new Set());
  // The same in-flight hazard for 延後 / 取消延後: a snapshot read before
  // the write lists the card with its OLD snooze and would put a just-snoozed
  // card back in the waiting list. Held per id until a snapshot carries the
  // value the write stored (or the card leaves the waiting pane).
  const heldSnoozeRef = useRef<Map<string, number | null>>(new Map());
  const adoptedHandledRef = useRef<Map<string, ReplyCardRow>>(new Map());
  // Live mirror of `handled`, for the same reason `waitingRef` mirrors
  // `waiting`: adoptWrite has to read the row it is folding a write onto (a
  // 重新決定 revises a card this pane READ, not one it adopted) without taking
  // `handled` as a dependency. Written wherever `setHandled` is.
  const handledRef = useRef<ReplyCardRow[]>([]);

  // The always-live cheap fetch: the waiting list + the counts. Runs on mount
  // and on every reply_card delta.
  const watchWaiting = useFailedReadWatch(() => void refetchWaiting().catch(() => {}));
  const refetchWaiting = useCallback(async () => {
    const gen = ++waitingGenRef.current;
    try {
      const [w, counts] = await watchWaiting(
        Promise.all([api.listReplyCards("waiting"), api.getReplyCardCount()]),
      );
      // Superseded by a newer refetch while we were in flight → drop this
      // (possibly stale) snapshot rather than clobber the fresher one.
      if (gen !== waitingGenRef.current) return;
      // ③ Filter out cards we have already closed ourselves but this snapshot
      // still lists — it was read BEFORE our write landed. Everything ELSE in
      // it is adopted as usual (a card a peer just opened arrives normally),
      // which is the whole reason this is a per-id hold and not "drop the
      // snapshot": dropping it would trade a resurrected card for a new card
      // that never shows up, and with the stream down nothing would correct
      // either.
      const adopted = heldFromWaitingRef.current;
      const heldBack = adopted.size ? w.filter((c) => adopted.has(c.id)) : [];
      // A snapshot that no longer lists one of our closed cards IS the server
      // confirming it — stop holding that id, so nothing is suppressed forever
      // (and a future card reusing the id could never be hidden).
      if (adopted.size) {
        for (const id of [...adopted]) {
          if (!w.some((c) => c.id === id)) adopted.delete(id);
        }
      }
      let next = heldBack.length ? w.filter((c) => !adopted.has(c.id)) : w;
      const snoozeHolds = heldSnoozeRef.current;
      if (snoozeHolds.size) {
        const nowTs = Date.now() / 1000;
        for (const id of [...snoozeHolds.keys()]) {
          const held = snoozeHolds.get(id) ?? null;
          const row = next.find((c) => c.id === id);
          const listed = row?.snoozedUntilTs ?? null;
          // A held snooze that has run out says the same as no snooze.
          // An external answer ends a snooze on the server.
          if (
            !row ||
            listed === held ||
            (held !== null && held <= nowTs) ||
            awaitsConfirmation(row)
          ) {
            snoozeHolds.delete(id);
          }
        }
        if (snoozeHolds.size) {
          next = next.map((c) =>
            snoozeHolds.has(c.id)
              ? { ...c, snoozedUntilTs: snoozeHolds.get(c.id) ?? null }
              : c
          );
        }
      }
      dropAnswerDraftsExceptOf(new Set(w.map((c) => c.id)));
      setWaiting(next);
      setClock(Date.now() / 1000);
      setNextChangeTs(counts.waitingNextChangeTs ?? null);
      // A held-back card was read before our write, so this count predates it too.
      setHandledCount(counts.answered + counts.expired + heldBack.length);
      waitingRef.current = next;
      waitingLandedRef.current = gen;
      setError(false);
    } catch (e) {
      // Only the latest attempt owns the error surface — a stale rejection must
      // not flip the page into its error state after a newer fetch succeeded.
      if (gen === waitingGenRef.current) setError(true);
      throw e;
    }
  }, [watchWaiting]);

  // The deferred handled fetch: only ever runs once 已回覆 is selected
  // (loadHandled), then re-runs on deltas while it stays loaded.
  const handledReads = useFailedReads(() => void refetchHandled().catch(() => {}));
  const watchHandled = handledReads.watch;
  const refetchHandled = useCallback(async () => {
    const gen = ++handledGenRef.current;
    const [answered, expired] = await watchHandled(
      Promise.all([api.listReplyCards("answered"), api.listReplyCards("expired")]),
    );
    // Same generation guard as the waiting list — drop a superseded snapshot.
    if (gen !== handledGenRef.current) return;
    const merged = [...answered, ...expired];
    // ③ The handled half of the same hazard. Once the owner has selected
    // 已回覆, EVERY delta refetches it until the page unmounts
    // (`handledLoadedRef` is not reset when he switches label) — so a read can
    // be in flight when the owner answers, and a pre-write snapshot would take
    // the card they just handled back OUT of 已回覆.
    //
    // ⚠️ Confirmation here is the OPPOSITE evidence to the waiting pane's, and
    // mere presence is not enough: a 重新決定 re-stamps answeredTs, so a
    // pre-write snapshot lists that same card with its OLD stamp. Take the
    // snapshot's row only once its stamp is at least as new as the one we
    // adopted; until then substitute (or insert) ours.
    //
    // 🔴 THE TWO SIDES ARE NOT SYMMETRIC — do not "tidy" them into one rule.
    // On the waiting side ABSENCE is the confirmation; here absence means the
    // snapshot predates the write, so the row is pushed back and the hold STAYS.
    // ⚠️ Known consequence, measured: once a card ages out of the server's 24h
    // handled window every later snapshot omits it, so its entry in
    // adoptedHandledRef is NEVER released and `handled` keeps one ghost row per
    // such card for the rest of the visit. It is invisible on screen (RepliesPage
    // filters by the same 24h window), so this is memory hygiene, not a
    // correctness bug — but it is why the `delete` below is hygiene ONLY:
    // `merged[i] = mine` fires only when OUR stamp is strictly newer, so
    // correctness never depends on the delete having run.
    const adoptedH = adoptedHandledRef.current;
    if (adoptedH.size) {
      for (const [id, mine] of [...adoptedH]) {
        const i = merged.findIndex((c) => c.id === id);
        if (i < 0) {
          merged.push(mine); // snapshot predates the write entirely
        } else if (handledTs(merged[i]) >= handledTs(mine)) {
          adoptedH.delete(id); // the server has caught up — stop overriding
        } else {
          merged[i] = mine; // same card, older stamp: ours is the newer truth
        }
      }
    }
    const sorted = merged.sort((a, b) => handledTs(b) - handledTs(a));
    handledRef.current = sorted;
    setHandled(sorted);
    setHandledLoaded(true);
    handledLoadedRef.current = true;
    handledLandedRef.current = gen;
  }, [watchHandled]);

  /** A card never changes its task, so an edit of a task no listed card names
   * changes no row. Only an answer that is complete and current can say so. */
  const changesNoCard = useCallback((batch: DeltaBatch): boolean => {
    if (batch.topics.has("reply_card")) return false;
    if (!batch.topics.has("task")) return true;
    if (waitingLandedRef.current !== waitingGenRef.current) return false;
    if (handledLandedRef.current !== handledGenRef.current) return false;
    const tasks = batch.deltas.filter((d) => d.topic === "task").map((d) => d.ids);
    if (tasks.length === 0 || tasks.some((ids) => ids.length === 0)) return false;
    const edited = new Set(tasks.flat());
    return ![...waitingRef.current, ...handledRef.current].some(
      (c) => c.task != null && edited.has(c.task.id),
    );
  }, []);

  const loadHandled = useCallback(() => {
    handledReads.start();
    return refetchHandled();
  }, [handledReads, refetchHandled]);

  const releaseHandled = useCallback(() => {
    // Neither a read still in flight nor the re-read of a failed one may mark
    // the lists loaded again: either would bring back the reads on every event.
    handledReads.stop();
    handledGenRef.current += 1;
    handledLandedRef.current = handledGenRef.current;
    handledLoadedRef.current = false;
    adoptedHandledRef.current.clear();
    handledRef.current = [];
    setHandled([]);
    setHandledLoaded(false);
  }, [handledReads]);

  useEffect(() => {
    let alive = true;

    refetchWaiting()
      // refetchWaiting owns its own (generation-guarded) error state; here we
      // only swallow the rejection to avoid an unhandled promise and clear the
      // initial loading flag.
      .catch((e) => console.warn("useReplyCards: initial load failed", e))
      .finally(() => {
        if (alive) setLoading(false);
      });

    const unsubscribe = api.subscribeEvents(createDeltaSink((batch) => {
      // `task`: the rows carry their task's title, status, priority and due date, read
      // when the list is built, so an edit of a listed card's task has to re-read the
      // panes.
      if (changesNoCard(batch)) return;
      refetchWaiting().catch((e) =>
        console.warn("useReplyCards: SSE refetch failed", e)
      );
      // Keep the handled pane fresh only while it is actually loaded — a
      // collapsed (never-expanded) pane stays unfetched on deltas too.
      if (handledLoadedRef.current) {
        refetchHandled().catch((e) =>
          console.warn("useReplyCards: SSE handled refetch failed", e)
        );
      }
    }));

    return () => {
      alive = false;
      unsubscribe();
    };
  }, [refetchWaiting, refetchHandled, changesNoCard]);

  // The UNCONDITIONAL re-read, for a caller that learned its snapshot is stale
  // from a write it did not make (the 409 path). NOT used by the actions below
  // — see T-a3e4 step 8 in the header for why they must not re-read.
  // ADOPT-FROM-RESPONSE: the action path's own reconciliation, so correctness
  // never depends on an optional live event (T-a3e4 step 8 follow-up). Step 8
  // was right that the action must not spend a SECOND refetch round; it was
  // wrong to leave the `reply_card` delta as the ONLY reconciler. With the
  // EventSource down or one frame missed, the server had ACCEPTED the answer
  // while the pane kept rendering the card as waiting — the owner clicks it
  // again and eats a 409, and the nav badge (this array's length) stays wrong
  // until reconnect / foreground resync / reload.
  //
  // The write already answers with the transition (`answerReplyCard` /
  // `reanswerReplyCard` / `expireReplyCard` all return
  // `Promise<ReplyCardWriteReceipt>`), so this costs ZERO extra requests.
  // ⚠️ This used to say they "all return `ReplyCard`", which was true before
  // T-91 bounded the three receipts; `:414` below was corrected in the same
  // package and this sentence was missed. That is why the fold at `:414` is a
  // MERGE and not a replacement — step 8's one-round budget is untouched, and the
  // delta still drives the pane for everyone ELSE's writes.
  // ⚠️ This is an adoption of the SERVER's own response for ONE identified card,
  // not a merge of an SSE payload (contract B still holds: deltas refetch, never
  // merge). It never re-orders the WAITING pane and never adds a row to it — a
  // card it does not already hold there is left to the delta / next refetch. (It
  // DOES append to the HANDLED list when that pane is loaded, including a card
  // that was not in it before: a 重新決定 on a card whose 24h window had lapsed
  // re-enters that window, and the sort below puts it where its stamp says.)
  //
  // ③ THE IN-FLIGHT SNAPSHOT. Adopting is not enough on its own: a refetch that
  // was already in flight when the owner clicked (a peer's delta a moment before
  // the stream died is exactly how that happens) resolves with a snapshot read
  // BEFORE the write and paints the card back into the pane — same wrong screen
  // as the original defect, and with the stream down nothing comes to correct
  // it. T-e862's generation guard does not cover this: it only drops a snapshot
  // once a NEWER refetch exists, and when the stream is down there is no newer
  // one. So the id is HELD until a snapshot agrees — one hold per pane, because
  // the two panes are confirmed by opposite evidence (see the two refs above and
  // each refetch's release rule).
  //
  // ⚠️ WHY THE HOLD CANNOT LEAK A CARD FOREVER — the honest reason, not the one
  // this comment used to give. It is NOT "a future card reusing this id could
  // never be hidden": the waiting hold releases only on an id the snapshot has
  // stopped listing, so an id that keeps appearing as waiting would keep being
  // filtered (measured). What makes that harmless is two facts OUTSIDE this
  // function: card ids are `rc-` + 12 hex from crypto/rand (server
  // api_replycards.go) so they are not reused, and the card state machine has no
  // answered/expired → waiting edge, so the card we just closed cannot come back
  // as waiting. Both are server properties: if either changes, this hold needs a
  // TTL or a stamp comparison like the handled side's.
  const adoptWrite = useCallback((receipt: ReplyCardWriteReceipt) => {
    // Every one of the three writes settles the card (answer/re-answer → answered,
    // expire → expired), so `receipt.status !== "waiting"` always holds here.
    // There is deliberately no "still waiting" branch: the one that used to sit
    // here was unreachable, and an unreachable branch reads like a supported case.
    //
    // 🔴 T-91: MERGE, DO NOT REPLACE. This used to store the write's answer as
    // the card. The write no longer echoes the question, its options, its
    // attachments or its task ref (they are not what it decided), so a
    // replacement would blank those — silently, since nothing here would throw.
    // This read "is about to" while the frontend half of T-91 went in first on
    // purpose; the server half is in the same package, so it has already
    // happened. `mergeReplyCardRowWrite` folds only the transition
    // in and keeps the rest of the card THIS pane already read. Still zero extra
    // requests, so the reason adoption exists at all — the pane converges from
    // the write instead of waiting for a `reply_card` frame that may never
    // arrive, which is what once left an answered card showing 待我回覆 until the
    // next click hit a 409 — is untouched.
    const prev = waitingRef.current;
    heldFromWaitingRef.current.add(receipt.id);
    const wasWaiting = prev.find((c) => c.id === receipt.id);
    if (wasWaiting) {
      const next = prev.filter((c) => c.id !== receipt.id);
      waitingRef.current = next;
      setWaiting(next);
      if (!handledLoadedRef.current) setHandledCount((n) => (n === null ? n : n + 1));
    }
    // Keep the handled lists coherent too, but only while they are actually
    // loaded — a collapsed, never-expanded pane stays unfetched (the same gate
    // the SSE path respects), and a later expand reads POST-write anyway.
    if (handledLoadedRef.current) {
      // The card to merge onto: the waiting row it just left, else the handled
      // row already on screen (the 重新決定 path reads it from there), else our
      // own earlier adoption.
      //
      // 🔴 With NONE of those, this pane never held the card and there is
      // nothing to merge the transition into. The receipt is NOT a card — it
      // carries no question, no options, no attachments and no task ref — so
      // the handled list is left alone rather than gaining a blank row. The
      // pane converges the ordinary way instead (the `reply_card` delta, or the
      // read a later expand issues); what is given up is only the zero-request
      // shortcut, and only for a card this pane was not showing anyway.
      const before =
        wasWaiting ??
        handledRef.current.find((c) => c.id === receipt.id) ??
        adoptedHandledRef.current.get(receipt.id);
      if (before) {
        const card = mergeReplyCardRowWrite(before, receipt);
        adoptedHandledRef.current.set(receipt.id, card);
        const next = [
          ...handledRef.current.filter((c) => c.id !== receipt.id),
          card,
        ].sort((a, b) => handledTs(b) - handledTs(a));
        handledRef.current = next;
        setHandled(next);
      }
    }
  }, []);

  const refresh = useCallback(async () => {
    await refetchWaiting();
    if (handledLoadedRef.current) await refetchHandled();
  }, [refetchWaiting, refetchHandled]);

  const answer = useCallback(
    async (id: string, input: ReplyCardAnswerInput) => {
      adoptWrite(await api.answerReplyCard(id, input));
    },
    [adoptWrite]
  );

  const reanswer = useCallback(
    async (id: string, input: ReplyCardAnswerInput) => {
      adoptWrite(await api.reanswerReplyCard(id, input));
    },
    [adoptWrite]
  );

  const expire = useCallback(
    async (id: string) => {
      adoptWrite(await api.expireReplyCard(id));
    },
    [adoptWrite]
  );

  const provideSecret = useCallback(
    async (id: string, value: string) => {
      adoptWrite(await api.provideReplyCardSecret(id, value));
    },
    [adoptWrite]
  );

  const snooze = useCallback(async (id: string, untilTs: number | null) => {
    const receipt = await api.snoozeReplyCard(id, untilTs);
    heldSnoozeRef.current.set(receipt.id, receipt.snoozedUntilTs);
    const next = waitingRef.current.map((c) =>
      c.id === receipt.id ? { ...c, snoozedUntilTs: receipt.snoozedUntilTs } : c
    );
    waitingRef.current = next;
    setWaiting(next);
    setClock(Date.now() / 1000);
  }, []);

  const confirmExternal = useCallback(
    async (id: string, answeredTs: number, addition?: ReplyCardAdditionInput) => {
      adoptWrite(await api.confirmExternalAnswer(id, answeredTs, addition));
    },
    [adoptWrite]
  );

  /** Fold a write that leaves the card waiting. Not held like the writes above:
   * nothing in a snapshot tells a list read before this write from one read after
   * another window's. A new read supersedes whatever was in flight; its failure
   * retries itself. */
  const foldWaiting = useCallback(
    (id: string, fold: (row: ReplyCardRow) => ReplyCardRow) => {
      const next = waitingRef.current.map((c) => (c.id === id ? fold(c) : c));
      waitingRef.current = next;
      setWaiting(next);
      void refetchWaiting().catch((e) =>
        console.warn("useReplyCards: refetch after an external write failed", e)
      );
    },
    [refetchWaiting]
  );

  const makeExternal = useCallback(
    async (id: string, write: ReplyCardExternalWrite) => {
      const receipt = await turnReplyCardExternal(id, write);
      heldSnoozeRef.current.delete(id);
      foldWaiting(id, (c) => ({ ...mergeReplyCardExternal(c, receipt, write), snoozedUntilTs: null }));
      return receipt;
    },
    [foldWaiting]
  );

  /** Fold a write that leaves a card settled as it is. */
  const foldHandled = useCallback(
    (id: string, fold: (row: ReplyCardRow) => ReplyCardRow) => {
      const held = adoptedHandledRef.current.get(id);
      if (held) adoptedHandledRef.current.set(id, fold(held));
      const next = handledRef.current.map((c) => (c.id === id ? fold(c) : c));
      handledRef.current = next;
      setHandled(next);
      if (handledLoadedRef.current) {
        void refetchHandled().catch((e) =>
          console.warn("useReplyCards: refetch after an external write failed", e)
        );
      }
    },
    [refetchHandled]
  );

  /** Fold a write that a waiting and a settled card both take. */
  const foldEither = useCallback(
    (id: string, fold: (row: ReplyCardRow) => ReplyCardRow) =>
      (waitingRef.current.some((c) => c.id === id) ? foldWaiting : foldHandled)(id, fold),
    [foldWaiting, foldHandled]
  );

  const updateExternal = useCallback(
    async (id: string, change: ReplyCardExternalPatch) => {
      const receipt = await api.updateReplyCardExternal(id, change);
      foldEither(id, (c) => mergeReplyCardExternal(c, receipt, change));
      return receipt;
    },
    [foldEither]
  );

  const turnBackExternal = useCallback(
    async (id: string) => {
      await api.turnBackExternalReplyCard(id);
      heldSnoozeRef.current.delete(id);
      foldWaiting(id, (c) => ({ ...withoutExternalSide(c), snoozedUntilTs: null }));
    },
    [foldWaiting]
  );

  const revokeExternalLink = useCallback(
    async (id: string) => {
      await api.revokeExternalLink(id);
      foldEither(id, withoutExternalLink);
    },
    [foldEither]
  );

  const { visibleWaiting, snoozed, awaitingExternal } = useMemo(() => {
    const isSnoozed = (c: ReplyCardRow) => (c.snoozedUntilTs ?? 0) > clock;
    const inView = waiting.filter((c) => !isSnoozed(c));
    return {
      visibleWaiting: inView.filter((c) => !awaitsExternal(c)),
      snoozed: waiting
        .filter(isSnoozed)
        .sort((a, b) => (a.snoozedUntilTs ?? 0) - (b.snoozedUntilTs ?? 0)),
      awaitingExternal: inView
        .filter(awaitsExternal)
        .sort((a, b) => b.createdTs - a.createdTs),
    };
  }, [waiting, clock]);

  // A snoozed card comes back at its time with no event to say so (the server
  // writes nothing when a snooze runs out), so the split re-runs exactly then.
  const nextReturn = snoozed[0]?.snoozedUntilTs ?? null;
  useEffect(() => {
    if (nextReturn === null) return;
    const ms = Math.min(Math.max(0, nextReturn * 1000 - Date.now()), MAX_TIMEOUT_MS);
    const timer = window.setTimeout(() => setClock(Date.now() / 1000), ms);
    return () => window.clearTimeout(timer);
  }, [nextReturn, clock]);

  // …and the server's own word on it is re-read at the moment the count says
  // `waiting` changes; the margin keeps a read landing on the boundary second
  // from re-arming this at zero against a server that has not crossed it yet.
  useEffect(() => {
    if (nextChangeTs === null) return;
    const ms = Math.min(Math.max(0, nextChangeTs * 1000 - Date.now()) + 250, MAX_TIMEOUT_MS);
    const timer = window.setTimeout(() => {
      refetchWaiting().catch((e) =>
        console.warn("useReplyCards: snooze-return refetch failed", e)
      );
    }, ms);
    return () => window.clearTimeout(timer);
  }, [nextChangeTs, refetchWaiting]);

  return {
    waiting: visibleWaiting,
    awaitingExternal,
    makeExternal,
    updateExternal,
    turnBackExternal,
    revokeExternalLink,
    confirmExternal,
    snoozed,
    snooze,
    handled,
    refresh,
    handledLoaded,
    handledCount,
    loading,
    error,
    loadHandled,
    releaseHandled,
    answer,
    reanswer,
    expire,
    provideSecret,
  };
}

/** The 待我回覆 page's data — the shared waiting/handled source. MUST be used
 * under a <ReplyCardsProvider>. */
export function useReplyCards(): UseReplyCards {
  const ctx = useContext(ReplyCardsContext);
  if (!ctx) {
    throw new Error("useReplyCards must be used within a <ReplyCardsProvider>");
  }
  return ctx;
}

/** The nav badge's waiting count — literally the length of the SAME
 * authoritative waiting array the page renders (T-e862 同源化), so the badge
 * and the list can never show different numbers. MUST be used under a
 * <ReplyCardsProvider>. */
export function useReplyCardWaitingCount(): number {
  // Snoozed cards and those waiting for someone outside are not in `waiting`, matching the
  // server's badge count.
  return useReplyCards().waiting.length;
}

/** The waiting cards one member opened — the 聊天 header's 請示卡 badge. Read
 * from the same waiting array as the nav badge. MUST be used under a
 * <ReplyCardsProvider>. */
export function useReplyCardWaitingCountFrom(openerId: string): number {
  return useReplyCards().waiting.filter((c) => c.from === openerId).length;
}

/** Whether this waiting card is snoozed right now — it flips back when the
 * provider's own return timer moves the card into `waiting`. Unlike its
 * siblings it answers false without a provider: the inline cards are mounted
 * bare by many suites that stub or count api reads, which a provider would add. */
export function useReplyCardSnoozed(id: string): boolean {
  const ctx = useContext(ReplyCardsContext);
  return ctx ? ctx.snoozed.some((c) => c.id === id) : false;
}

/** The list's row of a card still waiting, for a card face that has not read the
 * card. Undefined without a provider, like its sibling above. */
export function useWaitingReplyCardRow(id: string): ReplyCardRow | undefined {
  const ctx = useContext(ReplyCardsContext);
  const isIt = (c: ReplyCardRow) => c.id === id;
  return ctx?.waiting.find(isIt) ?? ctx?.awaitingExternal.find(isIt) ?? ctx?.snoozed.find(isIt);
}

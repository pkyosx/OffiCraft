// ChatReplyCard — a reply card (待我回覆卡) rendered INLINE in the chat thread
// (SPEC §3, B3 聊天整合). The carrying message only holds `replyCardId`
// (meta.reply_card_id), so this component fetches the SINGLE card for its full
// shape (options / status / answer). Two things have since carved exceptions
// out of that "always fetches on mount", and both are load-bearing:
//   · EVERY card mounts COLLAPSED and fetches only on expand (owner
//     2026-09-04 `c-6f054c1cb481`: 待我回覆的卡也跟已回覆一樣先不展開). The stub
//     needs nothing this component has to go and get — the summary is the
//     carrying message's own body and the status is its hint — so the row's
//     first painted frame is already its final height, for every card, and a
//     chat history of dozens of cards fires zero `getReplyCard`s.
// Every `reply_card` SSE delta still refetches a non-terminal card, and that
// refetch IS the two-way sync: answering on the 待我回覆 page (or another
// window) flips this card to answered in place, and answering here fans the
// same topic so the page's lists + nav badge update.
//
// The card interiors are the SHARED ReplyCardBody blocks (same chips / tags /
// composer / 重新決定 flow as RepliesPage — one implementation, zero drift).
// No extra banner: the card IS the message bubble (spec: 直接出現在訊息串中).
// Answering never touches the chat unread red dot — that clears only by being
// IN the conversation (ChatArea's explicit mark-read, which fires while the
// owner is actually looking at the thread), which is exactly where this card
// lives. Until T-48 the clearer was a side effect of the listing itself; the
// dot's rule did not change when the mechanism did.

import { useCallback, useEffect, useId, useRef, useState, type MutableRefObject } from "react";
import { useI18n } from "../i18n";
import type {
  ReplyCard,
  ReplyCardWriteReceipt,
  ReplyCardAnswerInput,
} from "../api/adapter";
import { api } from "../api";
import { useFailedReadWatch } from "../hooks/useFailedReadWatch";
import { useHashRoute } from "../lib/hashRoute";
import { useReplyCardSnoozed, useWaitingReplyCardRow } from "../hooks/useReplyCards";
import {
  mergeReplyCardWrite,
  secretLapsed,
  settledCardMayStillChange,
} from "../lib/replyCardReceipt";
import { awaitsExternal } from "../lib/externalCard";
import { ReplyCardExternalNoteTile } from "./ReplyCardExternal";
import { useInlineReplyCardActions } from "./InlineReplyCardActions";
import type { PressMenuItem } from "./ChatMessagePressMenu";
import { Markdown } from "./Markdown";
import {
  ReplyCardAnsweredBody,
  ReplyCardExpiredBody,
  ReplyCardLinkComments,
  ReplyCardHandledRow,
  ReplyCardHead,
  ReplyCardQuestionAttachments,
  ReplyCardStatusIcon,
  replyCardClass,
  type ReplyCardState,
  ReplyCardTaskRow,
  ReplyCardWaitingBody,
} from "./ReplyCardBody";
import { useDueSoonLeadMinutes } from "../hooks/useDueSoonLeadMinutes";
import { formatAbsolute } from "../lib/dateFormat";
import type { DocCommentRecipient } from "../lib/docComments";
import { ChevronRightIcon } from "./icons";
import { TERMINAL_TASK_STATUSES } from "../lib/taskStatus";
import "./replies.css";
import "./card-head.css";
import "./card-meta.css";

export function ChatReplyCard({
  replyCardId,
  fallbackSummary,
  initialStatus,
  initialExternal = false,
  commentRecipientFor,
  expandWhen = false,
  selecting = false,
  keepOpenAfterSelecting = false,
  pressItemsRef,
}: {
  replyCardId: string;
  /** The carrying message's body (the server posts the card's summary as the
   * message text) — shown while the card is still loading / if the card fetch
   * fails, so the ask is never a blank bubble; also the collapsed-stub label
   * for a not-yet-expanded answered card (no card fetched yet). */
  fallbackSummary: string;
  /** The carrying message's read-time `reply_card_status` hint — what the
   * collapsed stub labels itself with (待我回覆 / 已回覆 / 已作廢) before any card
   * has been fetched. Null/undefined (unknown) is treated as 待我回覆; the first
   * expand replaces it with the card's own status. */
  initialStatus?: ReplyCard["status"] | null;
  /** The same hint for whether the card is an external one. */
  initialExternal?: boolean;
  /** Who a document linked from the card is commented to, by author id;
   * absent ⇒ such documents open read-only. */
  commentRecipientFor?: (id: string) => DocCommentRecipient | null;
  /** Opens the card each time this turns true (the current search match), the
   * same as a click on the collapsed row. It never collapses it again. */
  expandWhen?: boolean;
  /** The carrying message is in selection mode: the card is open and a click
   * on it does not fold it. When this turns false the card goes back to how
   * it was before, unless `keepOpenAfterSelecting`. */
  selecting?: boolean;
  /** The mode ended with 回覆 into this card's answer box, which needs it open. */
  keepOpenAfterSelecting?: boolean;
  /** Where the card leaves, by its id, what it offers in the long-press menu of
   * the message it rides in: a touch-only screen draws no buttons on the card. */
  pressItemsRef?: MutableRefObject<Map<string, PressMenuItem[]>>;
}) {
  const { t } = useI18n();
  const [, setRoute] = useHashRoute();
  const [card, setCard] = useState<ReplyCard | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // 🔴 EVERY CARD MOUNTS COLLAPSED, AND THAT IS WHAT REMOVED THE SHIFT (T-48,
  // owner 2026-09-04). It used to be only the terminal-hinted ones: a waiting
  // card mounted EXPANDED and empty, painted at its collapsed height, fetched,
  // and then GREW — pushing everything below it down after the scroll had
  // already landed (measured +254px at 1280 wide, +200px at 390). The fix used
  // to be a prefill cache the thread had to await before any message could
  // reach the view; collapsing the row instead makes the first painted frame
  // its final height WITHOUT fetching anything, so the cache, the await and the
  // module that enforced the await are all gone.
  const [expanded, setExpanded] = useState(false);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  useEffect(() => {
    if (expandWhen) setExpanded(true);
  }, [expandWhen]);
  const [wasSelecting, setWasSelecting] = useState(false);
  const [expandedBeforeSelecting, setExpandedBeforeSelecting] = useState(false);
  if (selecting !== wasSelecting) {
    setWasSelecting(selecting);
    if (selecting) {
      setExpandedBeforeSelecting(expanded);
      setExpanded(true);
    } else if (!keepOpenAfterSelecting) {
      setExpanded(expandedBeforeSelecting);
    }
  }
  // Latest known status, read inside the SSE callback WITHOUT re-subscribing.
  // SEEDED from the message hint so a collapsed, never-fetched TERMINAL card
  // satisfies the T-cdf4 guard below — an unrelated reply_card fan-out must NOT
  // wake it into a fetch, or lazy-load is defeated on the first SSE delta. A
  // collapsed WAITING card deliberately does not carry that immunity: it still
  // refetches on a delta, which is how its stub flips 待我回覆 → 已回覆 in place
  // when the card is answered from another surface.
  const statusRef = useRef<ReplyCard["status"] | null>(initialStatus ?? null);
  const snoozed = useReplyCardSnoozed(replyCardId);
  const waitingRow = useWaitingReplyCardRow(replyCardId);
  const stubIconId = useId();
  const cardRef = useRef(card);
  cardRef.current = card;

  // 🔴 READ GENERATION. Every read of this card takes a ticket and only commits
  // if the ticket is still current; adopting a write takes one too (`adopt`
  // below). Without it, a read that was ALREADY IN FLIGHT when the owner
  // answered — a peer's `reply_card` delta a moment before the stream died is
  // exactly how one gets there, and this card fetches on every such delta while
  // it is still waiting — resolves with a PRE-WRITE card and puts the option
  // chips back. Trigger and consequence are identical to the blocker this file
  // already fixed once: the server has the answer, the card says otherwise, and
  // with the stream down nothing comes to correct it.
  //
  // ⚠️ Dropping a superseded read is the WHOLE fix here, and that is a property
  // of this surface, not a general licence: this read carries ONE card — the very
  // card the newer commit already describes — so nothing else is lost with it.
  // The 待我回覆 pane cannot do this (its snapshot carries OTHER cards, including
  // ones a peer just opened), which is why useReplyCards holds ids instead.
  const readGenRef = useRef(0);

  /** Fold OUR OWN write's answer into the card on screen — same generation
   * bump, but a MERGE rather than a replacement (T-91).
   *
   * 🔴 The write no longer echoes the card. answer/re-answer/expire act
   * on a card somebody else opened; the question, its options, its attachments
   * and its task ref are not what these writes decide, so the receipt drops
   * them — and this component RENDERS them (ReplyCardBody reads
   * `card.task.title`). Replacing the card with the write's answer would blank
   * that, with nothing thrown and nothing on screen saying so. So only the
   * transition is taken from the write; the rest stays as this card read it.
   * Under the OLD whole-card answer the two were the same value, which is why
   * this half could land BEFORE the server change — that ordering is history
   * now, both halves are in the same package. */
  const mergeWrite = useCallback((receipt: ReplyCardWriteReceipt) => {
    ++readGenRef.current;
    statusRef.current = receipt.status;
    // No card on screen ⇒ NOTHING TO MERGE ONTO, and the receipt is not a card:
    // it carries no question, no options, no attachments and no task ref, so
    // storing it would paint a blank card. Keep null rather than fabricate one.
    //
    // 🔴 DO NOT WRITE "the read already on its way will supply it" HERE — an
    // earlier version of this comment did, and it was wrong: the `++readGenRef`
    // on the first line of this callback is exactly what makes `refetch` drop
    // its in-flight result (it compares gen against readGenRef and returns).
    // So on this branch there is no recovery read; the card simply stays null
    // until something mounts a new one.
    // That costs nothing today because the branch is unreachable — the buttons
    // that call this only exist once the card has rendered — but if it ever
    // becomes reachable, the fix is to start a read here, not to trust one that
    // this line has already invalidated.
    setCard((prev) => (prev ? mergeReplyCardWrite(prev, receipt) : prev));
    setLoadError(false);
  }, []);

  const watch = useFailedReadWatch(() => void refetch().catch(() => {}));
  const refetch = useCallback(async () => {
    const gen = ++readGenRef.current;
    const fresh = await watch(api.getReplyCard(replyCardId));
    // Superseded while we were in flight (a newer read, or our own write's
    // adopted response) → drop this now-stale card rather than un-answer it.
    if (gen !== readGenRef.current) return;
    statusRef.current = fresh.status;
    setCard(fresh);
    setLoadError(false);
  }, [replyCardId, watch]);

  useEffect(() => {
    // The card is fetched on EXPAND and only on expand — a collapsed row shows
    // what the carrying message already said, so there is nothing to load until
    // somebody opens it.
    if (!expanded) return;
    let alive = true;
    refetch().catch((e) => {
      console.warn("ChatReplyCard: card load failed", e);
      if (alive) setLoadError(true);
    });
    return () => {
      alive = false;
    };
  }, [expanded, refetch]);

  useEffect(() => {
    // Reconcile-by-refetch (contract B): a reply_card delta — an answer from
    // the 待我回覆 page or another window — re-pulls THIS card so a still-waiting
    // card flips to answered in place. But the reply_card topic is NOT
    // per-card: any card being opened/answered fans it to every mounted card.
    // Once THIS card is answered or expired (both terminal) the only thing
    // that changes it is a local 重新決定 (answered only), which refetches
    // itself (doReanswer) — so an already-settled card (incl. a collapsed,
    // never-fetched one via the seeded statusRef) ignores the SSE delta and
    // stops the broadcast storm (70+ historical cards no longer each refetch
    // on one unrelated answer).
    const unsubscribe = api.subscribeEvents((topic) => {
      if (topic === "task") {
        // The task row is read live from the task, so an open card follows a
        // task edit or close; a closed task cannot change again.
        const task = cardRef.current?.task;
        if (!expandedRef.current || !task || TERMINAL_TASK_STATUSES.has(task.status ?? "")) return;
        refetch().catch((e) => console.warn("ChatReplyCard: SSE refetch failed", e));
        return;
      }
      if (topic !== "reply_card") return;
      if (
        (statusRef.current === "answered" || statusRef.current === "expired") &&
        !settledCardMayStillChange(cardRef.current)
      )
        return;
      refetch().catch((e) =>
        console.warn("ChatReplyCard: SSE refetch failed", e)
      );
    });
    return unsubscribe;
  }, [refetch]);

  // 🔴 One owner action = one round of refetching (T-a3e4 step 8), and the two
  // actions are NOT symmetric. Do not "tidy" them into the same shape — the
  // asymmetry is forced by the T-cdf4 guard in the SSE effect above:
  //
  //   answer  — this card is still WAITING, so the guard lets the reply_card
  //             delta through, and that delta ALSO arrives for the owner's own
  //             write (http: publishReplyCard fires after the row commits and
  //             before the response flushes; mock: emitTopic is called
  //             synchronously inside answerReplyCard). So the delta refetches
  //             this card on its own — an action-path refetch here would be a
  //             SECOND full GET whose result is downloaded and thrown away, and
  //             NOTHING on screen would show it. It ADOPTS the write's own
  //             response instead (zero requests), so the flip does not depend on
  //             that delta arriving.
  //   reanswer— this card is already ANSWERED, and the guard deliberately drops
  //             the delta for terminal cards (that is what stops 70+ historical
  //             cards each refetching on one unrelated answer). So the SSE path
  //             will NOT fire, and this refetch is the ONLY thing that updates
  //             the card. Removing it leaves 重新決定 showing the OLD answer:
  //             ReplyCardAnsweredBody closes edit mode as soon as onReanswer
  //             resolves, so the stale value is what the owner is left looking
  //             at. It stays.
  //
  // ⚠️ The old cost of dropping the answer-path refetch — "with the SSE stream
  // down the card no longer flips in place" — no longer applies: doAnswer adopts
  // the write's own response (via mergeWrite). What stayed dropped is the second
  // GET, which is all step 8 was ever about. refresh() remains the unconditional
  // path for a 409, where somebody ELSE's write means no delta of ours is coming.
  //
  // 🔴 STATE THE CONDITION, DO NOT GENERALISE. The previous version of this note
  // said the flip is "a property of the write, not of the stream" — full stop —
  // and that was FALSE while `refetch` had no generation guard: a read left in
  // flight by the stream's last frame landed afterwards and put these chips back.
  // The flip holds because of TWO things together: (a) doAnswer adopts the write's
  // response, and (b) that adoption invalidates every read still in flight
  // (readGenRef). Remove either and the claim is false again — and it is only a
  // claim about THIS card in THIS component; the 待我回覆 panes need their own
  // mechanism (useReplyCards' per-id holds), which is why they have one.
  async function doAnswer(input: ReplyCardAnswerInput) {
    try {
      // ADOPT-FROM-RESPONSE, not a second GET: the write already answers with
      // the fresh card, so this card flips in place even with the stream down —
      // and it still costs ZERO extra requests, so the one-round budget above is
      // untouched (the delta's refetch remains the only round).
      mergeWrite(await api.answerReplyCard(replyCardId, input));
      setActionError(null);
    } catch (e) {
      console.warn("ChatReplyCard: answer failed", e);
      setActionError(t.replies.answerError);
      throw e;
    }
  }

  async function doReanswer(input: ReplyCardAnswerInput) {
    try {
      // Adopt first (so a read in flight can no longer un-revise this card),
      // then still refetch — see the asymmetry note above: the SSE path does not
      // fire for a terminal card, and the one-round budget is spent HERE.
      mergeWrite(await api.reanswerReplyCard(replyCardId, input));
      setActionError(null);
      // The revision is recorded; this refetch exists only because the terminal
      // delta may be dropped. Its failure costs a stale card, not a lost answer —
      // so it must not reach answerError, which claims the write did not happen.
      try {
        await refetch();
      } catch (e) {
        console.warn(
          "ChatReplyCard: post-re-answer refetch failed (the answer was recorded)",
          e
        );
      }
    } catch (e) {
      console.warn("ChatReplyCard: re-answer failed", e);
      setActionError(t.replies.answerError);
      throw e;
    }
  }

  // The receipt has no `secret` block, so the deadline only comes with a re-read.
  async function refetchAfterWrite() {
    try {
      await refetch();
    } catch (e) {
      console.warn("ChatReplyCard: refetch after a write failed", e);
    }
  }

  async function doProvideSecret(value: string) {
    try {
      mergeWrite(await api.provideReplyCardSecret(replyCardId, value));
      setActionError(null);
    } catch (e) {
      console.warn("ChatReplyCard: secret provide failed");
      setActionError(t.replies.secretProvideError);
      throw e;
    }
    await refetchAfterWrite();
  }

  const actions = useInlineReplyCardActions({
    cardId: replyCardId,
    card: card ?? waitingRow,
    expireTestId: "chat-reply-card-expire",
    onWrite: (fold) => {
      ++readGenRef.current;
      const next = cardRef.current ? fold(cardRef.current) : null;
      if (!next) return;
      cardRef.current = next;
      statusRef.current = next.status;
      setCard(next);
    },
    reread: refetchAfterWrite,
    onError: setActionError,
  });
  useEffect(() => {
    const items = pressItemsRef?.current;
    if (!items) return;
    items.set(replyCardId, actions.pressItems);
    return () => void items.delete(replyCardId);
  });

  const facts = card ?? waitingRow;
  const isExternal = facts ? facts.external != null : initialExternal;
  const stateOf = (status: ReplyCard["status"]): ReplyCardState => {
    if (status !== "waiting") return status;
    if (snoozed) return "snoozed";
    return facts && awaitsExternal(facts) ? "external" : "waiting";
  };

  // Collapsed stub — what EVERY card shows until it is opened (owner
  // 2026-09-04): the ask's summary (the carrying message's own body) + the
  // card's status icon on one clickable row. Nothing here is fetched, so the
  // row is its final height on the first frame. A waiting card that gets
  // answered elsewhere refetches on the SSE delta, which is why the icon reads
  // `card` first and the message hint only until then.
  if (!expanded) {
    const stubStatus = card?.status ?? initialStatus ?? "waiting";
    const stubState = stateOf(stubStatus);
    return (
      <div
        className={`${replyCardClass(isExternal)} reply-card--chat reply-card--collapsed`}
        data-testid="chat-reply-card"
        data-reply-card-id={replyCardId}
        data-reply-card-status={stubStatus}
      >
        <button
          type="button"
          className="reply-card__collapsed-row"
          aria-expanded={false}
          aria-label={t.tasks.expandReply}
          aria-describedby={stubIconId}
          title={t.tasks.expandReply}
          data-testid="chat-reply-card-expand"
          onClick={() => setExpanded(true)}
        >
          <ChevronRightIcon size={12} className="reply-card__caret" />
          <ReplyCardStatusIcon external={isExternal} state={stubState} id={stubIconId} />
          <span className="reply-card__collapsed-summary">
            {fallbackSummary}
          </span>
        </button>
        {actionError && <div className="reply-card__error">{actionError}</div>}
        {actions.dialogs}
      </div>
    );
  }

  const shownStatus = card?.status ?? initialStatus ?? "waiting";
  const headState = stateOf(shownStatus);
  // A secret card shows no time (owner).
  const handledTs =
    card && card.status !== "waiting" && card.kind !== "secret"
      ? (card.status === "expired" ? card.expiredTs : card.answeredTs) ?? null
      : null;

  // The summary is agent-authored free text (markdown), like body.
  const summaryNode = (
    <Markdown
      source={card?.summary || fallbackSummary}
      className="reply-card__summary doc-md"
    />
  );

  return (
    <ReplyCardLinkComments
      from={card?.from}
      recipientFor={commentRecipientFor}
      chatMessageId={card?.chatMessageId}
    >
      <>
        <div
          className={`${replyCardClass(isExternal)} reply-card--chat`}
          data-testid="chat-reply-card"
          data-reply-card-id={replyCardId}
          role="button"
          tabIndex={0}
          aria-expanded={true}
          aria-label={t.tasks.collapseReply}
          onClick={(e) => {
            if (selecting) return;
            const target = e.target as HTMLElement;
            const hit = target.closest(
              "button, a, textarea, input, select, [role='button'], [role='menu'], [role='dialog'], .reply-composer",
            );
            if (hit && hit !== e.currentTarget) return;
            const selection = window.getSelection();
            if (selection && selection.rangeCount > 0 && !selection.isCollapsed)
              return;
            setExpanded(false);
          }}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              if (!selecting) setExpanded(false);
            }
          }}
        >
        {/* The same first line, title and meta rows as the 請示 page's card
         * (shared components). No 開卡人 row: the room is the asker's. */}
          <ReplyCardHead
            id={replyCardId}
            external={isExternal}
            state={headState}
            lapsed={secretLapsed(card)}
          >
            <div className="reply-card__head-end">
              <div className="reply-card__actions">
                {actions.buttons}
              </div>
              <span className="reply-card__fold reply-card__fold--open" aria-hidden="true">
                <ChevronRightIcon size={14} />
              </span>
            </div>
          </ReplyCardHead>
          {summaryNode}
          {card && (card.task || card.external || handledTs !== null) && (
            <div className="card-meta">
              {card.external && (
                <ReplyCardExternalNoteTile
                  key={actions.noteKey}
                  cardId={card.id}
                  note={card.external.externalNote}
                  onChange={actions.updateNote}
                />
              )}
              {card.task && (
                <ChatReplyCardTaskRow
                  task={card.task}
                  onJump={() => setRoute({ page: "tasks", taskId: card.task!.id })}
                />
              )}
              {handledTs !== null && (
                <ReplyCardHandledRow time={formatAbsolute(handledTs, Date.now() / 1000)} />
              )}
            </div>
          )}
          <hr className="reply-card__divider" />
          {card?.body && (
            <Markdown source={card.body} className="reply-card__body doc-md" />
          )}
        {/* QUESTION-side attachments (T-5e8a): thumbnails/chips under the body,
         * on every status — click an image to preview in the lightbox. */}
          {card && <ReplyCardQuestionAttachments card={card} />}

          {loadError && (
            <div className="reply-card__error">{t.replies.loadError}</div>
          )}
          {actionError && (
            <div className="reply-card__error">{actionError}</div>
          )}

          {card && (
            <div className="reply-card__answer-side">
              {card.status === "waiting" ? (
                <ReplyCardWaitingBody
                  card={card}
                  onAnswer={doAnswer}
                  onProvideSecret={doProvideSecret}
                  onConfirmExternal={actions.confirmExternal}
                  // This body only exists after the owner pressed the row open.
                  autoFocusSecret
                />
              ) : card.status === "expired" ? (
                <ReplyCardExpiredBody card={card} />
              ) : (
                <ReplyCardAnsweredBody
                  card={card}
                  onReanswer={doReanswer}
                />
              )}
            </div>
          )}
        </div>
        {actions.dialogs}
      </>
    </ReplyCardLinkComments>
  );
}

/** The 相關任務 row, holding its own read of the workspace's due-soon lead so a
 * card with no task, or a folded one, subscribes to nothing. */
function ChatReplyCardTaskRow({
  task,
  onJump,
}: {
  task: NonNullable<ReplyCard["task"]>;
  onJump: () => void;
}) {
  const workspaceLeadMinutes = useDueSoonLeadMinutes();
  return <ReplyCardTaskRow task={task} onJump={onJump} workspaceLeadMinutes={workspaceLeadMinutes} />;
}

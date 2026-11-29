// TaskReplyCard — a reply card (等我回覆卡) rendered INLINE on a task card
// (SPEC §3.2 內嵌等我回覆卡, M3). A task step's ARMED gate carries
// `replyCardId`; this component refetches the SINGLE card for its full shape
// (options / status / answer) and again on every `reply_card` SSE delta —
// exactly the ChatReplyCard pattern, so answering HERE fans the same topic the
// 等我回覆 page's lists + nav badge reconcile on (回覆同步反映到等我回覆頁),
// and answering THERE flips this card in place. One task card may embed
// MULTIPLE of these (一問一卡), each answered/closed independently.
//
// The card interiors are the SHARED ReplyCardBody blocks (ReplyCardBody.tsx) —
// the same chips / AI 建議 tag / composer / 重新決定 flow as RepliesPage and
// the chat inline card. NEVER a re-implementation (spec: gate 即任務版的等我
// 回覆卡, 與 M2 打通、不是另一套).
//
// ANSWERED cards COLLAPSE to a one-line summary (owner 2026-07-14: 已回覆的卡
// 收合成一行摘要、可展開) — the summary + the standing answer + 已回覆 tag on
// one row, the chevron expands the full shared interior (重新決定 included).
// Answering IN this card keeps it expanded (you just acted — you see the
// result); a card that ARRIVES answered (or is answered elsewhere) collapses.

import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import type { OutsourceWorkerView, ReplyCard, ReplyCardAnswerInput } from "../api/adapter";
import type { Member } from "../types";
import { api } from "../api";
import { useHashRoute } from "../lib/hashRoute";
import { secretCardMayStillChange } from "../lib/replyCardReceipt";
import { formatAbsolute } from "../lib/dateFormat";
import { avatarKindForMember } from "../lib/avatarKind";
import { OWNER_ID } from "../lib/ownerUnread";
import { useReplyCardSnoozed } from "../hooks/useReplyCards";
import { useWorkerAvatarUrls, useWorkerCodenames } from "../hooks/useWorkerCodenames";
import { Markdown } from "./Markdown";
import {
  ReplyCardAnsweredBody,
  ReplyCardExpiredBody,
  ReplyCardHandledRow,
  ReplyCardIdChip,
  ReplyCardLinkComments,
  ReplyCardQuestionAttachments,
  ReplyCardStatusIcon,
  ReplyCardWaitingBody,
  replyCardAskerTask,
} from "./ReplyCardBody";
import { PersonBlock } from "./PersonBlock";
import { roleLabel } from "./PresenceBadge";
import type { DocCommentRecipient } from "../lib/docComments";
import { unlinkMentions } from "../lib/mentionLinks";
import { ChevronRightIcon } from "./icons";
import { isCardToggleClick, isCardToggleKey } from "../lib/cardToggle";
import { JumpToMessageIcon } from "./replyCardActionIcons";
import "./replies.css";
import "./card-head.css";
import "./card-meta.css";

export function TaskReplyCard({
  replyCardId,
  initialStatus,
  fallbackSummary,
  commentRecipientFor,
  members = [],
  workers = [],
  openNonce = 0,
}: {
  replyCardId: string;
  /** The bound step's read-time `reply_card_status` hint. ANSWERED or EXPIRED
   * (both terminal) → the card mounts COLLAPSED and does NOT fetch (owner
   * 已回覆卡預設不載); it loads only on expand. WAITING (the live ask) or
   * null/undefined loads eagerly, as before. */
  initialStatus?: ReplyCard["status"] | null;
  /** Shown in the collapsed stub of a lazy answered card BEFORE it is fetched
   * (the step name — the only summary available without the card). Once the
   * card loads, its own summary + answer replace it. */
  fallbackSummary?: string;
  /** Who a document linked from the card is commented to, by author id;
   * absent ⇒ such documents open read-only. */
  commentRecipientFor?: (id: string) => DocCommentRecipient | null;
  /** The rosters the asker block names the asker from; an asker in neither is
   * read by id. */
  members?: Member[];
  workers?: OutsourceWorkerView[];
  /** Changing it opens the card (a jump to it). */
  openNonce?: number;
}) {
  const { t, msg } = useI18n();
  const [, setRoute] = useHashRoute();
  const [card, setCard] = useState<ReplyCard | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // Every card starts collapsed (owner: 任務中的請示卡預設收合); an answered
  // or expired one is a one-line summary, a waiting one the 請示 page's
  // collapsed card. Answering here, or a jump to this card, opens it.
  const [open, setOpen] = useState(false);
  // A card that mounts after a jump already happened (its step folded and
  // reopened) keeps the nonce it was born with and stays shut.
  const seenNonceRef = useRef(openNonce);
  useEffect(() => {
    if (openNonce === seenNonceRef.current) return;
    seenNonceRef.current = openNonce;
    setOpen(true);
  }, [openNonce]);
  // Lazy-load gate: an answered-hinted card does NOT fetch on mount (owner
  // 已回覆卡預設不載) — it loads only once expanded. A waiting/unknown card loads
  // eagerly, as before. Separating the fetch gate from `open` keeps the
  // pre-existing "an eagerly-loaded answered card still collapses by default"
  // behaviour for the no-hint path (fixtures / a stale hint).
  const lazyTerminal =
    initialStatus === "answered" || initialStatus === "expired";
  const shouldLoad = !lazyTerminal || open;
  // Loaded-once guard so re-expanding never re-fires the load (answered cards
  // are terminal; the SSE effect + local re-answer keep a live card fresh).
  const loadedRef = useRef(false);
  // Latest card status for the SSE guard. SEEDED from the hint so a collapsed
  // answered card (not yet fetched) also ignores the reply_card fan-out — else
  // an unrelated delta would wake it into a fetch and defeat lazy-load (this is
  // the T-cdf4 guard extended to the never-fetched case).
  const statusRef = useRef<ReplyCard["status"] | null>(
    lazyTerminal ? initialStatus : null
  );
  const cardRef = useRef(card);
  cardRef.current = card;
  const snoozed = useReplyCardSnoozed(replyCardId);

  const askerId = card?.from ?? "";
  const askerMember = members.find((m) => m.id === askerId);
  const askerWorker = workers.find((w) => w.id === askerId);
  const askerUnlisted =
    askerId !== "" && askerId !== OWNER_ID && !askerMember && !askerWorker ? [askerId] : [];
  const unlistedNames = useWorkerCodenames(askerUnlisted);
  const unlistedAvatars = useWorkerAvatarUrls(askerUnlisted);

  // 🔴 READ GENERATION — the same hazard as ChatReplyCard (see the long note
  // there), found by sweeping for it rather than by a report. This card ALSO
  // fetches on every `reply_card` delta while it is still waiting, so a read can
  // be in flight when the owner answers; without a ticket, that pre-write card
  // resolves last and puts the option chips back.
  //
  // ⚠️ The exposure here is NARROWER than ChatReplyCard's was, and the reason
  // matters: this card's `doAnswer` DOES refetch (T-a3e4 step 8 never touched
  // this surface), so it never depended on the stream in the first place. What it
  // lacked was ORDERING between that post-write read and an older one — the
  // guard supplies exactly that, and nothing else here changes.
  const readGenRef = useRef(0);

  const refetch = useCallback(async () => {
    const gen = ++readGenRef.current;
    const fresh = await api.getReplyCard(replyCardId);
    if (gen !== readGenRef.current) return;
    statusRef.current = fresh.status;
    setCard(fresh);
    setLoadError(false);
  }, [replyCardId]);

  // Load the card once it should be shown — eager on mount for a waiting/unknown
  // card, deferred to the first expand for an answered one; exactly once.
  useEffect(() => {
    if (!shouldLoad || loadedRef.current) return;
    let alive = true;
    refetch()
      .then(() => {
        loadedRef.current = true;
      })
      .catch((e) => {
        console.warn("TaskReplyCard: card load failed", e);
        if (alive) setLoadError(true);
      });
    return () => {
      alive = false;
    };
  }, [shouldLoad, refetch]);

  useEffect(() => {
    // Reconcile-by-refetch (contract B): a reply_card delta — an answer from
    // the 等我回覆 page, the chat card, another window — re-pulls THIS card so a
    // still-waiting card flips to answered in place. But the reply_card topic
    // is NOT per-card: any card being opened/answered fans it to every mounted
    // card. Once THIS card is answered (a terminal state) the only thing that
    // changes it is a local 重新決定, which refetches itself (doReanswer) — so
    // an already-answered card (incl. a collapsed, never-fetched one via the
    // seeded statusRef) ignores the SSE delta and stops the broadcast storm
    // (70+ historical cards no longer each refetch on one unrelated answer).
    const unsubscribe = api.subscribeEvents((topic) => {
      if (topic !== "reply_card") return;
      if (
        (statusRef.current === "answered" || statusRef.current === "expired") &&
        !secretCardMayStillChange(cardRef.current)
      )
        return;
      refetch().catch((e) =>
        console.warn("TaskReplyCard: SSE refetch failed", e)
      );
    });
    return unsubscribe;
  }, [refetch]);

  async function doAnswer(input: ReplyCardAnswerInput) {
    try {
      await api.answerReplyCard(replyCardId, input);
      setActionError(null);
      setOpen(true); // you just answered — show the result, not a stub
      // The answer is IN — the card is one-shot, so a rejection here would show
      // answerError next to an ask that can never be answered again.
      try {
        await refetch();
      } catch (e) {
        console.warn(
          "TaskReplyCard: post-answer refetch failed (the answer was recorded)",
          e
        );
      }
    } catch (e) {
      console.warn("TaskReplyCard: answer failed", e);
      setActionError(t.replies.answerError);
      throw e;
    }
  }

  async function doReanswer(input: ReplyCardAnswerInput) {
    try {
      await api.reanswerReplyCard(replyCardId, input);
      setActionError(null);
      // Same for the revision: it is recorded before this read is sent.
      try {
        await refetch();
      } catch (e) {
        console.warn(
          "TaskReplyCard: post-re-answer refetch failed (the answer was recorded)",
          e
        );
      }
    } catch (e) {
      console.warn("TaskReplyCard: re-answer failed", e);
      setActionError(t.replies.answerError);
      throw e;
    }
  }

  async function doProvideSecret(value: string) {
    try {
      await api.provideReplyCardSecret(replyCardId, value);
      setActionError(null);
      setOpen(true);
    } catch (e) {
      console.warn("TaskReplyCard: secret provide failed");
      setActionError(t.replies.secretProvideError);
      throw e;
    }
    try {
      await refetch();
    } catch (e) {
      console.warn("TaskReplyCard: post-provide refetch failed (the value was recorded)", e);
    }
  }

  // The ask ALWAYS rides a chat message (card.chatMessageId) — the header's
  // 跳到原訊息 button opens that member's chat located on the ask (same
  // hashRoute contract as RepliesPage's 跳到原訊息).
  function jumpToChat() {
    if (!card) return;
    setRoute({
      page: "office",
      chatId: card.from,
      msgId: card.chatMessageId || undefined,
    });
  }

  // ── collapsed one-line summary (answered + not expanded) ───────────────────
  // Collapsed when the card is answered-ish and not expanded: either the card
  // is loaded and answered, or it mounted with an answered hint and was never
  // expanded (lazy-load, not yet fetched). Two shapes: once fetched, the rich
  // one-line summary + standing answer; before that, a generic stub that
  // fetches the full card on expand.
  const terminal =
    card?.status === "answered" || card?.status === "expired";
  if ((lazyTerminal || terminal) && !open) {
    const expiredStub =
      card?.status === "expired" || statusRef.current === "expired";
    // The collapsed line prints EVERY circled option, joined by the locale's
    // list separator — a multi-select answer reduced to its first option reads
    // as a narrower decision than the owner made. Free text is the fallback
    // only when no option was circled at all.
    const pickedOptions = (card?.answer?.optionIdxs ?? []).map(
      (i) => card?.options[i]?.text ?? "",
    );
    const answerText = card
      ? pickedOptions.length > 0
        ? msg.replyPickedOptions(pickedOptions)
        : unlinkMentions(card.answer?.text ?? "")
      : "";
    return (
      <div
        className="reply-card task-reply-card task-reply-card--collapsed"
        data-testid="task-reply-card"
        data-reply-card-id={replyCardId}
      >
        <button
          type="button"
          className="task-reply-card__collapsed-row"
          aria-expanded={false}
          aria-label={t.tasks.expandReply}
          title={t.tasks.expandReply}
          data-testid="task-reply-card-expand"
          onClick={() => setOpen(true)}
        >
          <ChevronRightIcon size={12} className="reply-card__caret" />
          <span
            className={
              expiredStub
                ? "reply-tag reply-tag--expired"
                : "reply-tag reply-tag--answered"
            }
          >
            {expiredStub ? t.replies.expiredTag : t.tasks.replyAnsweredTag}
          </span>
          {card ? (
            <>
              <span className="task-reply-card__collapsed-summary">
                {card.summary}
              </span>
              {answerText && (
                <span className="task-reply-card__collapsed-answer">
                  {answerText}
                </span>
              )}
            </>
          ) : (
            <span className="task-reply-card__collapsed-summary">
              {fallbackSummary || t.tasks.expandReply}
            </span>
          )}
        </button>
      </div>
    );
  }

  const headState =
    card?.status === "answered" || card?.status === "expired"
      ? card.status
      : snoozed
        ? "snoozed"
        : "waiting";
  // A secret card shows no time (owner).
  const handledTs =
    card && card.status !== "waiting" && card.kind !== "secret"
      ? (card.status === "expired" ? card.expiredTs : card.answeredTs) ?? null
      : null;

  // The same first line, asker, title, meta rows and divider as the 請示 page's card.
  // No 相關任務 row: the card already sits inside its task.
  return (
    <ReplyCardLinkComments from={card?.from} recipientFor={commentRecipientFor}>
      <div
        className="reply-card task-reply-card"
        data-testid="task-reply-card"
        data-reply-card-id={replyCardId}
        role="button"
        tabIndex={0}
        aria-expanded={open}
        aria-label={open ? t.tasks.collapseReply : t.tasks.expandReply}
        onClick={(e) => {
          if (isCardToggleClick(e, ".reply-composer")) setOpen(!open);
        }}
        onKeyDown={(e) => {
          if (isCardToggleKey(e)) setOpen(!open);
        }}
      >
        <header className="reply-card__head">
          <ReplyCardStatusIcon state={headState} />
          <ReplyCardIdChip id={replyCardId} />
          <div className="reply-card__head-end">
            <div className="reply-card__actions">
              {card && (
                <button
                  type="button"
                  className="card-head__icon-btn"
                  aria-label={t.replies.jumpToChat}
                  title={t.replies.jumpToChat}
                  onClick={jumpToChat}
                >
                  <JumpToMessageIcon size={14} />
                </button>
              )}
            </div>
            {terminal ? (
              <button
                type="button"
                className="reply-card__fold reply-card__fold--open task-reply-card__collapse"
                aria-label={t.tasks.collapseReply}
                title={t.tasks.collapseReply}
                data-testid="task-reply-card-collapse"
                onClick={() => setOpen(false)}
              >
                <ChevronRightIcon size={14} />
              </button>
            ) : (
              <span className={`reply-card__fold${open ? " reply-card__fold--open" : ""}`} aria-hidden="true">
                <ChevronRightIcon size={14} />
              </span>
            )}
          </div>
        </header>

        {card && (
          <PersonBlock
            name={askerMember?.name ?? askerWorker?.codename ?? unlistedNames.get(askerId) ?? askerId}
            avatar={{
              kind: askerWorker ? "outsource" : avatarKindForMember(askerMember ?? { id: askerId }),
              src:
                (askerMember?.kind === "outsource" ? undefined : askerMember?.avatarUrl) ??
                askerWorker?.avatarUrl ??
                unlistedAvatars.get(askerId),
            }}
            openLabel={t.replies.messageOpener}
            onOpen={() => setRoute({ page: "office", chatId: askerId })}
            sub={
              askerMember && askerMember.kind !== "outsource"
                ? roleLabel(t, askerMember)
                : replyCardAskerTask({
                    t,
                    worker: askerWorker,
                    cardTask: card.task,
                    cardId: replyCardId,
                    onOpenTask: (taskId) => setRoute({ page: "tasks", taskId }),
                  })
            }
            testId="reply-card-asker"
            avatarTestId="reply-card-opener"
            nameTestId="reply-card-asker-name"
          />
        )}
        {/* T-a20b: summary is agent-authored free text (markdown), like body. */}
        {card?.summary && (
          <Markdown source={card.summary} className="reply-card__summary doc-md" />
        )}
        {handledTs !== null && (
          <div className="card-meta">
            <ReplyCardHandledRow time={formatAbsolute(handledTs, Date.now() / 1000)} />
          </div>
        )}
        {open && card && <hr className="reply-card__divider" />}
        {open && card?.body && (
          <Markdown source={card.body} className="reply-card__body doc-md" />
        )}
        {/* QUESTION-side attachments (T-5e8a): thumbnails/chips under the body,
         * on every status — click an image to preview in the lightbox. */}
        {open && card && (
          <ReplyCardQuestionAttachments card={card} />
        )}

        {loadError && (
          <div className="reply-card__error">{t.replies.loadError}</div>
        )}
        {actionError && <div className="reply-card__error">{actionError}</div>}

        {open && card &&
          (card.status === "waiting" ? (
            // No autoFocusSecret: the card may have been opened by a jump, not
            // by the owner pressing it.
            <ReplyCardWaitingBody card={card} onAnswer={doAnswer} onProvideSecret={doProvideSecret} />
          ) : card.status === "expired" ? (
            <ReplyCardExpiredBody card={card} />
          ) : (
            <ReplyCardAnsweredBody
              card={card}
              onReanswer={doReanswer}
            />
          ))}
      </div>
    </ReplyCardLinkComments>
  );
}

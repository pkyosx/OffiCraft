// ReplyCardBody — the SHARED interior of a reply card (等我回覆卡), extracted
// from RepliesPage for B3 so the two render surfaces can never drift:
//
//   • RepliesPage (§2)   — wraps these in its own article shell (identity row,
//                          跳到原訊息, 已等你 {t}).
//   • ChatReplyCard (§3) — wraps the SAME bodies in the chat-thread card.
//
// Three bodies, one per card state:
//   ReplyCardWaitingBody  — the quick-reply chips (each tagged AI 建議 iff it
//                           carries its OWN aiPick) + the typed ReplyComposer.
//                           On a SINGLE card a click on a chip IS the answer
//                           and sends it at once, with the typed text and files
//                           (owner). On a MULTI card a click only STAGES: the
//                           send button submits the ticks, the text and the
//                           files as a single answer, and the card OPENS with
//                           the ai_pick options already ticked (owner), which
//                           the owner un-ticks or adds to.
//                           Answering is the only POSITIVE way out
//                           (no close/skip control exists —
//                           spec; 標為過期 (owner/admin agent, and since T-1b88
//                           the card's own author) lives in the card
//                           HEAD, outside this shared interior).
//   ReplyCardAnsweredBody — the final answer tagged 你選的 (+ AI 建議 when any
//                           circled option carries aiPick), 查看當初選項 expand, and 重新決定
//                           at the expansion's bottom (options re-arm + the
//                           same composer; cancel keeps the original answer).
//   ReplyCardExpiredBody  — the terminal 已過期 state (T-1aa4): a grey static
//                           note + the original options as a static review; no
//                           pick, no composer, no 重新決定 — an expiry is not
//                           an answer and never reopens.
//
// A `secret` card has no options. Its waiting body swaps the chips for the masked
// box and keeps the composer as is; its answered body is the value's state unless
// the owner replied in words instead, which reads as any other answer.
//
// A typed answer goes through the outbox (lib/outbox): the box closes at once
// and the answer shows where the answered card shows its answer until the card
// carries it; a failed one stays there with its resend. onAnswer/onReanswer
// rejecting is what marks it failed, and the caller still shows its own error
// notice.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode } from "react";
import { useI18n } from "../i18n";
import type { ReplyCard, ReplyCardAnswerInput } from "../api/adapter";
import {
  AttachmentLinkCommentsContext,
  useAttachmentLinkComments,
} from "../hooks/useAttachmentOpener";
import type { DocCommentRecipient } from "../lib/docComments";
import { AttachmentStrip } from "./AttachmentStrip";
import { ReplyComposer, type ReplyComposerSendNow } from "./ReplyComposer";
import { ViaMcpMark } from "./ViaMcpMark";
import { ComposerAttachmentPreview } from "./ComposerAttachmentPreview";
import { useReplyCardQuoteTarget } from "./ChatSelectionReply";
import { MentionText } from "./MentionText";
import { useMentionRosterContext } from "../hooks/useMentionComposer";
import { ChevronRightIcon, CircleCheckIcon, UserClockIcon } from "./icons";
import { ExpireActionIcon, SnoozeActionIcon } from "./replyCardActionIcons";
import { CopyIdChip } from "./IdChips";
import { TaskDueChip, TaskIdChip, TaskPriorityBadge } from "./TaskChips";
import { effectiveLeadMinutes } from "../lib/dueDate";
import { TERMINAL_TASK_STATUSES } from "../lib/taskStatus";
import { CurrentTaskTitle } from "./CurrentTaskTitle";
import { OpenTaskIcon, OutsourceTaskLine } from "./OutsourcePanel";
import type { PersonTaskProps } from "./PersonBlock";
import { taskTypeLabel } from "../lib/taskTypeLabel";
import type { Dict } from "../i18n/locales/zh";
import type { OutsourceWorkerView } from "../api/adapter";
import "./replies.css";
import "./card-meta.css";
import { autosizeTextarea } from "../lib/autosize";
import { SecretValueInput } from "./SecretValueInput";
import {
  clearChatDraft,
  getChatDraft,
  replyCardAnswerDraftKey,
  replyCardReanswerDraftKey,
  restoreChatDraft,
  saveChatDraftPicks,
  saveChatDraftQuote,
  subscribeChatDraft,
} from "../lib/chatDraftStore";
import { api } from "../api";
import { isHttpStatus } from "../api/errors";
import {
  discardOutgoing,
  getOutgoing,
  retryOutgoing,
  sendOutgoing,
  takeOutgoing,
  useOutgoing,
  type OutgoingMessage,
  type OutgoingTransport,
} from "../lib/outbox";
import { unlinkMentions } from "../lib/mentionLinks";
import type { PendingAttachment } from "../hooks/useAttachmentStaging";
import { OutgoingFileChips, OutgoingSendState } from "./OutgoingAttachments";

/** The ticks of a MULTI card after a click on `idx`, SORTED ASCENDING so that the
 * set says WHICH chips are ticked and not in what order. A second click takes the
 * option back. */
function toggleSelection(selected: number[], idx: number): number[] {
  if (selected.includes(idx)) return selected.filter((i) => i !== idx);
  return [...selected, idx].sort((a, b) => a - b);
}

/** What a WAITING card starts with ticked: on a MULTI card, every option
 * carrying `ai_pick` — owner 2026-08-31: 「多選的時候，UI 應該要預設就先把我勾好
 * AI 建議的」. Nothing is sent by this: the owner un-ticks or adds to it before
 * pressing send.
 *
 * 🔴 SINGLE cards never hold a tick, here or in a draft: their click answers, so a
 * tick could only be sent unseen, along with a reply the owner typed instead.
 *
 * A multi card with no ai_pick anywhere starts empty, as it always did.
 *
 * Not used by 重新決定, which never starts from the AI's picks: see
 * `redecideSelection`. */
function initialSelection(card: ReplyCard): number[] {
  if (card.selectMode !== "multi") return [];
  return card.options.reduce<number[]>(
    (acc, opt, idx) => (opt.aiPick ? [...acc, idx] : acc),
    [],
  );
}

/** What 重新決定 starts with picked: on a MULTI card the options of the standing
 * answer, so that changing one of three does not start from nothing. A SINGLE card
 * holds no tick, for the reason `initialSelection` gives. The standing option is
 * marked 目前 either way. */
function redecideSelection(card: ReplyCard): number[] {
  return card.selectMode === "multi" ? (card.answer?.optionIdxs ?? []) : [];
}

/** Build the answer body a card face submits: the ticked options AND the typed
 * text/attachments as ONE answer (the two used to be two separate POSTs, which
 * a multi-select answer cannot express). `optionIdxs` is OMITTED when nothing
 * is ticked — an empty list is a 400 server-side, deliberately, and sending it
 * would turn "I typed a reply and circled nothing" into an error. */
function answerInput(
  selected: number[],
  text: string,
  attachmentIds: string[],
  replyExcerpt: string,
): ReplyCardAnswerInput {
  return {
    ...(selected.length > 0 ? { optionIdxs: selected } : {}),
    text,
    ...(replyExcerpt ? { replyExcerpt } : {}),
    attachments: attachmentIds.map((id) => ({ id })),
  };
}

/** What an answer in the outbox carries besides its text and files. */
interface OutgoingAnswer {
  optionIdxs: number[];
  replyExcerpt: string;
}

function answerTransport(
  draftKey: string,
  cardId: string,
  submit: (input: ReplyCardAnswerInput) => Promise<void>,
): OutgoingTransport<OutgoingAnswer> {
  return {
    // A 409 card can never take this answer, and on the replies page it leaves
    // the pane that would draw the failed row: kept, it is invisible,
    // undeletable and holds off the reload to a new build.
    deliver: async (m, ids) => {
      try {
        await submit(answerInput(m.payload.optionIdxs, m.text, ids, m.payload.replyExcerpt));
      } catch (e) {
        if (isHttpStatus(e, 409)) discardOutgoing(draftKey, m.id);
        throw e;
      }
    },
    alreadyDelivered: async (ids) =>
      ((await api.getReplyCard(cardId)).answer?.attachments ?? []).some((a) => ids.includes(a.id)),
  };
}

/** Queue the answer a card face is sending; the face shows it from the outbox
 * (`ReplyCardOutgoingAnswer`) until the card itself carries it. */
function sendAnswer(
  draftKey: string,
  cardId: string,
  answer: { selected: number[]; text: string; files: PendingAttachment[]; replyExcerpt: string },
  submit: (input: ReplyCardAnswerInput) => Promise<void>,
): boolean {
  const queued = sendOutgoing(
    draftKey,
    {
      text: answer.text,
      files: answer.files,
      payload: { optionIdxs: answer.selected, replyExcerpt: answer.replyExcerpt },
    },
    answerTransport(draftKey, cardId, submit),
  );
  return queued !== null;
}

/** Take a failed answer out of the outbox and back into the box it was typed
 * in. `initial` is what that box opens with ticked. A SINGLE card gets its text and
 * files back and its option is clicked again. */
function reopenAnswer(card: ReplyCard, draftKey: string, id: string, initial: number[]): void {
  const back = takeOutgoing<OutgoingAnswer>(draftKey, id);
  if (!back) return;
  restoreChatDraft(draftKey, {
    text: unlinkMentions(back.text),
    attachments: back.files,
    quote: back.payload.replyExcerpt,
    optionIdxs:
      card.selectMode === "multi" ? changedPicks(initial, back.payload.optionIdxs) : undefined,
  });
}

/** 你選的 (+ AI 建議 when a circled option carries aiPick), the circled
 * options and the typed text: the answer a card stores, and the one still on
 * its way in the same place. */
function ReplyAnswerRow({
  card,
  optionIdxs,
  text,
  testId,
  state,
  via,
}: {
  card: ReplyCard;
  optionIdxs: number[];
  text: string;
  testId: string;
  state?: string;
  via?: string;
}) {
  const { t } = useI18n();
  const mentionRoster = useMentionRosterContext();
  const isAiPick = optionIdxs.some((i) => card.options[i]?.aiPick);
  return (
    <div className="reply-card__answer" data-testid={testId} data-state={state}>
      {via && <ViaMcpMark tool={via} />}
      <span className="reply-tag reply-tag--pick">{t.replies.yourPick}</span>
      {isAiPick && <span className="reply-tag reply-tag--ai">{t.replies.aiPick}</span>}
      <span className="reply-card__answer-text">
        {optionIdxs.map((i) => (
          <span className="reply-card__answer-option" data-testid="reply-answer-option" key={i}>
            {card.options[i]?.text ?? ""}
          </span>
        ))}
        {text && (
          <span className="reply-card__answer-free">
            <MentionText text={text} opener={mentionRoster?.opener ?? null} />
          </span>
        )}
      </span>
    </div>
  );
}

/** The quoted passage under an answer. */
function ReplyAnswerQuote({ quote, testId }: { quote: string | undefined; testId?: string }) {
  const { t } = useI18n();
  if (!quote) return null;
  return (
    <div className="reply-card__quote" data-testid={testId}>
      <span className="reply-card__quote-label">{t.replies.quoteLabel}</span>
      <span className="reply-card__quote-text">{quote}</span>
    </div>
  );
}

function ReplyOptionsToggle({ expanded, onToggle }: { expanded: boolean; onToggle: () => void }) {
  const { t } = useI18n();
  return (
    <button type="button" className="reply-card__toggle" aria-expanded={expanded} onClick={onToggle}>
      <ChevronRightIcon
        size={13}
        className={`reply-card__caret${expanded ? " reply-card__caret--open" : ""}`}
      />
      <span>{expanded ? t.replies.collapseOptions : t.replies.viewOptions}</span>
    </button>
  );
}

/** An answer the owner sent that the server has not taken yet, drawn where the
 * answered card shows its answer. Once it failed, 查看當初選項 → 重新決定 takes
 * it back into the box to change it. */
function ReplyCardOutgoingAnswer({
  card,
  message,
  onResend,
  onRedecide,
}: {
  card: ReplyCard;
  message: OutgoingMessage<OutgoingAnswer>;
  /** False: the answer was not sent again (see `retryOutgoing`). */
  onResend: () => boolean;
  onRedecide: () => void;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [resendHeld, setResendHeld] = useState(false);
  const noOptionsToReview = card.kind === "secret";
  const failed = message.state === "failed";
  return (
    <>
      <ReplyAnswerRow
        card={card}
        optionIdxs={message.payload.optionIdxs}
        text={message.text}
        testId="outgoing-answer"
        state={message.state}
      />
      <ReplyAnswerQuote quote={message.payload.replyExcerpt} />
      <div className="reply-card__outgoing">
        <OutgoingFileChips
          message={message}
          className="reply-card__answer-atts"
          imageClassName="reply-card__answer-image"
        />
        <div className="chat__msg-sidemeta">
          <OutgoingSendState message={message} onResend={() => setResendHeld(!onResend())} />
        </div>
      </div>
      {resendHeld && (
        <ComposerAttachmentPreview pendingAttachments={[]} attachError={t.channel.sendHeldForReload} onRemove={() => {}} />
      )}
      {failed && !noOptionsToReview && (
        <ReplyOptionsToggle expanded={expanded} onToggle={() => setExpanded((v) => !v)} />
      )}
      {failed && (expanded || noOptionsToReview) && (
        <div className="reply-card__past">
          {!noOptionsToReview && <ReplyOptionChips card={card} pickable={false} />}
          <button type="button" className="reply-card__redecide" onClick={onRedecide}>
            {t.replies.redecide}
          </button>
        </div>
      )}
    </>
  );
}

/** A card that is no longer waiting cannot take the answer that was in its box or
 * on its way to it: answered elsewhere, expired, or this very answer landed with
 * its reply lost. Kept, it would be drawn nowhere and would hold off the reload to
 * a new build. */
function useDropUnsentAnswer(cardId: string) {
  useEffect(() => {
    const key = replyCardAnswerDraftKey(cardId);
    for (const m of getOutgoing(key)) discardOutgoing(key, m.id);
    clearChatDraft(key);
  }, [cardId]);
}

/** The quick-reply option chips. `pickable: false` renders them as a static
 * review (當初選項 before 重新決定 re-arms them); `currentIdxs` marks the
 * STANDING answer on an answered card (the 「目前」 tag), `selectedIdxs` marks
 * what is STAGED but not yet sent.
 *
 * 🔴 The AI 建議 tag reads each option's OWN `aiPick`. It is NOT `idx === 0`:
 * position stopped carrying that meaning, so a card whose recommendation is the
 * third option tags the third option. */
export function ReplyOptionChips({
  card,
  pickable,
  selectedIdxs = [],
  currentIdxs = [],
  onToggle,
}: {
  card: ReplyCard;
  pickable: boolean;
  selectedIdxs?: number[];
  currentIdxs?: number[];
  onToggle?: (idx: number) => void;
}) {
  const { t } = useI18n();
  const multi = card.selectMode === "multi";
  return (
    <div className="reply-card__options">
      {card.options.map((opt, idx) => {
        const isCurrent = currentIdxs.includes(idx);
        const isSelected = selectedIdxs.includes(idx);
        // A pickable mark shows what is TICKED; a review mark shows what was
        // CIRCLED. Both are "this one", read at the right moment.
        const markOn = pickable ? isSelected : isCurrent;
        return (
          <button
            key={idx}
            type="button"
            className={
              "reply-option" +
              (opt.aiPick ? " reply-option--ai" : "") +
              (isSelected ? " reply-option--selected" : "") +
              (isCurrent ? " reply-option--current" : "") +
              (pickable ? "" : " reply-option--static")
            }
            data-testid="reply-option"
            data-option-idx={idx}
            data-selected={isSelected ? "true" : "false"}
            // MULTI chips are checkboxes. SINGLE chips are plain buttons and not
            // radios: a click answers the card, so there is no picked state to
            // report.
            role={pickable && multi ? "checkbox" : undefined}
            aria-checked={pickable && multi ? isSelected : undefined}
            disabled={!pickable}
            onClick={() => onToggle?.(idx)}
          >
            {multi ? (
              <span
                className={
                  "reply-option__mark" +
                  (markOn ? " reply-option__mark--on" : "") +
                  (pickable ? "" : " reply-option__mark--static")
                }
                data-testid="reply-option-mark"
                aria-hidden="true"
              />
            ) : (
              <span className="reply-option__num">{idx + 1}</span>
            )}
            <span className="reply-option__text">{opt.text}</span>
            {isCurrent && (
              <span className="reply-tag reply-tag--current">
                {t.replies.currentTag}
              </span>
            )}
            {opt.aiPick && (
              <span className="reply-tag reply-tag--ai">
                {t.replies.aiPick}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** How many options are ticked, on a MULTI card only, with 全選 / 清除 beside
 * the count. "Nothing ticked" and "everything ticked" differ only by which
 * chips are lit — so the count is written out. Both buttons only
 * restage the ticks; nothing is sent until the composer's send. */
function ReplySelectionBar({
  card,
  selected,
  onChange,
}: {
  card: ReplyCard;
  selected: number[];
  onChange: (next: number[]) => void;
}) {
  const { t, msg } = useI18n();
  if (card.selectMode !== "multi") return null;
  return (
    <div className="reply-card__selbar">
      <span className="reply-card__selcount" data-testid="reply-selected-count">
        {msg.replySelectedCount(selected.length)}
      </span>
      <span className="reply-card__selactions">
        <button
          type="button"
          className="reply-card__selaction"
          onClick={() => onChange(card.options.map((_, idx) => idx))}
          data-testid="reply-select-all"
        >
          {t.replies.selectAll}
        </button>
        <button
          type="button"
          className="reply-card__selaction"
          onClick={() => onChange([])}
          data-testid="reply-select-clear"
        >
          {t.replies.clearSelection}
        </button>
      </span>
    </div>
  );
}

/** The stored answer's attachments (served refs — token-authed like chat
 * blobs): images inline, files as download chips — the SHARED AttachmentStrip
 * under this card face's existing classes. Renders nothing when the answer
 * carries none. */
function ReplyAnswerAttachments({ card }: { card: ReplyCard }) {
  const docComments = useAttachmentLinkComments();
  return (
    <AttachmentStrip
      attachments={card.answer?.attachments ?? []}
      docCommentsFor={docComments === null ? undefined : () => docComments}
      className="reply-card__answer-atts"
      imageClassName="reply-card__answer-image"
    />
  );
}

/** A document linked from the card, or attached to its question or answer, is
 * commented back to the card's author, as a reply to the chat message the card
 * rides in when that is known; read-only while the card is unread or when
 * `recipientFor` names nobody. */
export function ReplyCardLinkComments({
  from,
  recipientFor,
  chatMessageId,
  children,
}: {
  from: string | undefined;
  recipientFor: ((id: string) => DocCommentRecipient | null) | undefined;
  chatMessageId?: string;
  children: ReactNode;
}) {
  const recipient = from === undefined ? null : (recipientFor?.(from) ?? null);
  const target = recipient === null ? null : chatMessageId ? { recipient, replyTo: chatMessageId } : { recipient };
  return (
    <AttachmentLinkCommentsContext.Provider value={target}>
      {children}
    </AttachmentLinkCommentsContext.Provider>
  );
}

/** The QUESTION-side attachments the initiator opened the card with (T-5e8a):
 * the same strip the answer side renders, but images are CLICKABLE — the strip
 * opens them in the shared preview overlay (點開預覽 on every card face).
 * Renders nothing when the card carries none; shown on every status
 * (waiting / answered / expired) — the question's context never expires. */
export function ReplyCardQuestionAttachments({
  card,
}: {
  card: ReplyCard;
}) {
  const docComments = useAttachmentLinkComments();
  return (
    <AttachmentStrip
      attachments={card.attachments}
      docCommentsFor={docComments === null ? undefined : () => docComments}
      className="reply-card__answer-atts reply-card__question-atts"
      imageClassName="reply-card__answer-image chat__msg-image--clickable"
    />
  );
}

/** The card's own id as its first-line chip: six characters after `rc-`, a
 * click copies the whole id. */
export function ReplyCardIdChip({ id }: { id: string }) {
  const { t, msg } = useI18n();
  return (
    <CopyIdChip
      value={id}
      text={id.startsWith("rc-") ? id.slice(0, 9) : id}
      label={msg.replyCopyId(id)}
      copiedLabel={t.replies.idCopied}
      className="reply-card__id"
      testId="reply-card-id"
      copiedTestId="reply-card-id-copied"
    />
  );
}

/** 處理時間, as a label/value row of `.card-meta`. Whether the card was
 * answered or expired is the first line's status icon (owner). A secret card
 * shows no time (owner), so it has no such row. */
export function ReplyCardHandledRow({ time }: { time: string }) {
  const { t } = useI18n();
  return (
    <div className="card-meta__row reply-card__handled-at" data-testid="reply-card-handled-at">
      <span className="card-meta__label">{t.replies.handledAtLabel}</span>{" "}
      <span className="reply-card__meta-time">{time}</span>
    </div>
  );
}

export type ReplyCardState = "waiting" | "snoozed" | "answered" | "expired";

/** The icon that leads the first line and says where the card stands. */
export function ReplyCardStatusIcon({ state, id }: { state: ReplyCardState; id?: string }) {
  const { t } = useI18n();
  const label = {
    waiting: t.tasks.replyWaitingTag,
    snoozed: t.tasks.replySnoozedTag,
    answered: t.tasks.replyAnsweredTag,
    expired: t.replies.expiredTag,
  }[state];
  return (
    <span
      id={id}
      className={`reply-card__status-icon reply-card__status-icon--${state}`}
      role="img"
      aria-label={label}
      data-hint={label}
      data-testid="reply-status-icon"
      data-state={state}
    >
      {state === "waiting" ? (
        <UserClockIcon size={16} />
      ) : state === "snoozed" ? (
        <SnoozeActionIcon size={16} />
      ) : state === "answered" ? (
        <CircleCheckIcon size={16} />
      ) : (
        <ExpireActionIcon size={16} />
      )}
    </span>
  );
}

/** 相關任務, as one label/value row of `.card-meta`: the task's id chip (the
 * row's only control, it jumps to the task), priority, title and due date.
 * The title takes what the first line leaves and ends in 「…」; the due date
 * is always on the second line. */
export function ReplyCardTaskRow({
  task,
  onJump,
  workspaceLeadMinutes,
}: {
  task: NonNullable<ReplyCard["task"]>;
  onJump: () => void;
  workspaceLeadMinutes: number;
}) {
  const { t } = useI18n();
  return (
    <div className="card-meta__row">
      <span className="card-meta__label reply-card__task-label">{t.replies.taskLabel}</span>
      <div className="reply-card__task" data-testid="reply-task-ref">
        <TaskIdChip taskNo={task.id} label={t.replies.openTask} onOpen={onJump} testId="reply-task-no" />
        {task.priority && <TaskPriorityBadge priority={task.priority} testId="reply-task-priority" />}
        {task.title && (
          <span className="reply-card__task-title" data-hint={task.title} data-testid="reply-task-title">
            {task.title}
          </span>
        )}
        {task.dueTs != null && (
          <span className="reply-card__task-due">
            <TaskDueChip
              dueTs={task.dueTs}
              leadMinutes={effectiveLeadMinutes(task.dueSoonLeadMinutes, workspaceLeadMinutes)}
              closed={TERMINAL_TASK_STATUSES.has(task.status ?? "")}
              testId="reply-task-due"
            />
          </span>
        )}
      </div>
    </div>
  );
}

/** The asking OUTSOURCE worker's current task for the asker block: the icon
 * beside its 代號 and the lines under it. When it is the card's own 相關任務
 * only its type is drawn: the task itself is already on the card. Built from
 * the office rail's own `OpenTaskIcon`, `OutsourceTaskLine` and
 * `CurrentTaskTitle`, without the presence dot (presence lives in the rail).
 *
 * 🔴 NOT `cardTask`: that is the task the CARD is bound to (null on a plain
 * chat ask). This line is the WORKER's, so it shows even on a card bound to
 * nothing, and it shows the same task the rail does.
 *
 * A staff asker renders nothing (`MemberDTO` carries no task). A worker whose
 * id never resolved renders nothing either: a placeholder would assert "no
 * task" on evidence we do not have. Once resolved, an empty task shows the
 * placeholder. */
export function replyCardAskerTask({
  t,
  worker,
  cardTask,
  cardId,
  onOpenTask,
}: {
  t: Dict;
  worker: OutsourceWorkerView | undefined;
  cardTask: ReplyCard["task"] | undefined;
  cardId: string;
  onOpenTask: (taskId: string) => void;
}): PersonTaskProps {
  if (!worker) return {};
  // 🔴 A RELEASED worker has no current task, and its row still CARRIES the
  // old one: release flips the status and leaves task_id alone
  // (`dal_tasks.go` ReleaseWorkerByID), while the per-id read serves released
  // rows in full — which is the very reason this page can resolve them at
  // all. So the row is not evidence of current work, and drawing it would
  // say "O-9 is on T-42" about a worker that finished and left, with a live
  // chip beside it. The rail can't make this mistake because the LIST skips
  // released workers outright (`api_outsource.go`); this surface has to say
  // so itself or the two drift in meaning while sharing the components.
  // Silence, not 「無當前任務」: the placeholder is for a worker we know holds
  // no task, and neither is this page a place to announce 已釋出 — that
  // sentence already has one home (the chat header banner) and the repo's own
  // i18n note forbids a second copy of it.
  // An ALLOWLIST, not a denylist: only the two statuses that mean "this
  // worker is on the job" draw the line. Naming the terminal one instead
  // would be a prediction — the next terminal status added server-side would
  // reach this surface as a live-looking row, which is precisely the defect
  // this check exists for. An absent status (an older server) falls on the
  // silent side too: not knowing is not evidence of current work.
  if (worker.status !== "assigned" && worker.status !== "active") return {};
  // An empty taskId is the other honest nothing: the worker holds no task, or
  // the server could not resolve the one it holds. `OutsourceTaskLine` always
  // draws its type slot, falling back to 自由代辦 — true on the rail, where a
  // listed worker always HAS a task and the fallback means "a task with no
  // type", but a plain lie here, where it would sit above 無當前任務 and the
  // same row would claim both.
  // Keyed on `taskNo`, NOT `taskId`: the server writes task_id
  // unconditionally but fills task_no / task_title / task_type_* only when it
  // could RESOLVE the task, so a task_id whose task is gone would pass a
  // taskId test and then render 自由代辦 over 無當前任務 — the contradiction
  // above, one field later.
  const bound = Boolean(worker.taskNo);
  if (bound && cardTask && (cardTask.id === worker.taskId || cardTask.id === worker.taskNo))
    return {
      sub: taskTypeLabel(t, worker.taskTypeKey ?? "", worker.taskTypeName ?? "") || t.tasks.adhoc,
    };
  const idPrefix = `reply-card-${cardId}`;
  return {
    nameIcon: <OpenTaskIcon worker={worker} onOpenTask={onOpenTask} idPrefix={idPrefix} />,
    sub: (
      <div className="reply-card__worker-task">
        {bound && <OutsourceTaskLine worker={worker} onOpenTask={onOpenTask} idPrefix={idPrefix} />}
        <CurrentTaskTitle
          title={worker.taskTitle ?? ""}
          clamp
          testid={`reply-card-task-title-${cardId}`}
        />
      </div>
    ),
  };
}

function useDraftQuote(draftKey: string): [string, (quote: string) => void] {
  const quote = useSyncExternalStore(
    useCallback((cb: () => void) => subscribeChatDraft(draftKey, cb), [draftKey]),
    useCallback(() => getChatDraft(draftKey)?.quote ?? "", [draftKey]),
  );
  return [quote, (next) => saveChatDraftQuote(draftKey, next)];
}

/** What a draft stores of the picks: nothing while they are the `initial` ones,
 * so that a card put back as it was does not hold off the reload to a new build.
 * Taking every initial pick back is a change, and is stored as `[]`. */
function changedPicks(initial: number[], picks: number[]): number[] | undefined {
  const same = picks.length === initial.length && picks.every((i) => initial.includes(i));
  return same ? undefined : picks;
}

/** The options ticked in an answer box, which opens with the `initial` ones. */
function useDraftPicks(
  draftKey: string,
  initial: number[],
): [number[], (picks: number[]) => void] {
  const changed = useSyncExternalStore(
    useCallback((cb: () => void) => subscribeChatDraft(draftKey, cb), [draftKey]),
    useCallback(() => getChatDraft(draftKey)?.optionIdxs, [draftKey]),
  );
  return [changed ?? initial, (next) => saveChatDraftPicks(draftKey, changedPicks(initial, next))];
}

/** Whether 重新決定 was left with something the owner wrote or picked. Opening
 * edit mode stores the standing answer's quote on its own, and that alone must
 * not make the card reopen in edit mode. */
function hasComposedReanswer(draftKey: string): boolean {
  const draft = getChatDraft(draftKey);
  return (
    !!draft &&
    (draft.text.length > 0 || draft.attachments.length > 0 || draft.optionIdxs !== undefined)
  );
}

/** What a click on a chip does, the same on both pickable faces: a MULTI card
 * stages the tick, a SINGLE card answers. The answer goes out through the composer,
 * which holds the typed text and the files that go with it. */
function useChipPick(
  card: ReplyCard,
  selected: number[],
  setSelected: (picks: number[]) => void,
  answer: (optionIdxs: number[], text: string, files: PendingAttachment[]) => boolean,
) {
  const sendNowRef: ReplyComposerSendNow = useRef(null);
  const pick = (idx: number) => {
    if (card.selectMode === "multi") setSelected(toggleSelection(selected, idx));
    else sendNowRef.current?.((text, files) => answer([idx], text, files));
  };
  return { pick, sendNowRef };
}

/** The masked box a WAITING secret card shows where option chips would be.
 *
 * 🔴 The value lives in this component's state and nowhere else: no draft, no
 * store, no log, no error text. Success clears it; a failure keeps it so the
 * owner can send again, and the caller's error line never quotes it.
 *
 * `autoFocus` is the caller saying the owner just opened this card. A card that
 * merely arrives or re-renders must never pull focus away from what they are
 * typing elsewhere. */
function ReplyCardSecretBox({
  autoFocus,
  onAutoFocused,
  onProvide,
}: {
  autoFocus: boolean;
  onAutoFocused?: () => void;
  onProvide: (value: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!autoFocus) return;
    inputRef.current?.focus({ preventScroll: true });
    onAutoFocused?.();
    // Only the moment the owner opens the card; a new callback identity on a
    // re-render is not that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFocus]);

  useEffect(() => {
    if (inputRef.current) autosizeTextarea(inputRef.current);
  }, [value]);

  async function send() {
    if (!value || busy) return;
    setBusy(true);
    try {
      await onProvide(value);
      setValue("");
    } catch {
      // The caller already said what went wrong; the box keeps the value.
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="reply-secret"
      data-testid="reply-secret-box"
      // The box is one control: a click on its frame must not flip the card.
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="reply-secret__frame"
        onClick={(e) => {
          if (e.target === e.currentTarget) inputRef.current?.focus();
        }}
      >
        <SecretValueInput
          ref={inputRef}
          className="reply-secret__input"
          data-testid="reply-secret-input"
          aria-label={t.replies.secretInputLabel}
          rows={3}
          value={value}
          placeholder={t.replies.secretPlaceholder}
          onChange={(e) => setValue(e.target.value)}
        />
      </div>
      <button
        type="button"
        className="reply-secret__send"
        data-testid="reply-secret-send"
        disabled={!value || busy}
        onClick={() => void send()}
      >
        {t.replies.secretSend}
      </button>
    </div>
  );
}

/** A WAITING card's interior: pickable chips + the typed composer. `onAnswer`
 * rejecting must be surfaced by the caller (重新決定 brings the failed answer
 * back into the box). A secret card shows the masked box in
 * the chips' place, sending through `onProvideSecret`. */
export function ReplyCardWaitingBody({
  card,
  onAnswer,
  onProvideSecret,
  autoFocusSecret = false,
  onSecretAutoFocused,
}: {
  card: ReplyCard;
  onAnswer: (input: ReplyCardAnswerInput) => Promise<void>;
  onProvideSecret?: (value: string) => Promise<void>;
  autoFocusSecret?: boolean;
  onSecretAutoFocused?: () => void;
}) {
  const { t } = useI18n();
  const draftKey = replyCardAnswerDraftKey(card.id);
  const initial = initialSelection(card);
  const [selected, setSelected] = useDraftPicks(draftKey, initial);
  const [excerpt, setExcerpt] = useDraftQuote(draftKey);
  const { pick, sendNowRef } = useChipPick(card, selected, setSelected, answer);
  const focusRef = useRef<(() => void) | null>(null);
  useReplyCardQuoteTarget(card.id, (quoted) => {
    setExcerpt(quoted);
    focusRef.current?.();
  });
  const outgoing = useOutgoing<OutgoingAnswer>(draftKey);
  const pending = outgoing[outgoing.length - 1];

  function answer(picks: number[], text: string, files: PendingAttachment[]): boolean {
    return sendAnswer(draftKey, card.id, { selected: picks, text, files, replyExcerpt: excerpt }, onAnswer);
  }

  if (pending) {
    return (
      <ReplyCardOutgoingAnswer
        card={card}
        message={pending}
        onResend={() => retryOutgoing(draftKey, pending.id, answerTransport(draftKey, card.id, onAnswer))}
        onRedecide={() => reopenAnswer(card, draftKey, pending.id, initial)}
      />
    );
  }
  return (
    <>
      {card.kind === "secret" ? (
        onProvideSecret && (
          <ReplyCardSecretBox
            autoFocus={autoFocusSecret}
            onAutoFocused={onSecretAutoFocused}
            onProvide={onProvideSecret}
          />
        )
      ) : (
        <>
          <ReplyOptionChips
            card={card}
            pickable
            selectedIdxs={selected}
            onToggle={pick}
          />
          <ReplySelectionBar
            card={card}
            selected={selected}
            onChange={setSelected}
          />
        </>
      )}
      <ReplyComposer
        draftKey={draftKey}
        authorId={card.from}
        taskTypeKey={card.task?.typeKey}
        placeholder={t.replies.inputPlaceholder}
        hasSelection={selected.length > 0}
        sendNowRef={sendNowRef}
        focusRef={focusRef}
        quote={excerpt}
        onClearQuote={() => setExcerpt("")}
        onSend={(text, files) => answer(selected, text, files)}
      />
    </>
  );
}

/** An EXPIRED card's interior (T-1aa4): a grey terminal note + the original
 * options as a static, unpickable review. No composer, no 重新決定 — the
 * expiry is final; the agent reopens a fresh card if the question still
 * matters. */
export function ReplyCardExpiredBody({ card }: { card: ReplyCard }) {
  const { t } = useI18n();
  useDropUnsentAnswer(card.id);
  if (card.kind === "secret") {
    return (
      <div className="reply-card__answer" data-testid="secret-face" data-secret-state="expired">
        <span className="reply-tag reply-tag--expired">{t.replies.secretExpiredTag}</span>
        <span className="reply-card__expired-note">{t.replies.secretExpiredNote}</span>
      </div>
    );
  }
  return (
    <>
      <div className="reply-card__answer" data-testid="expired-note">
        <span className="reply-tag reply-tag--expired">
          {t.replies.expiredTag}
        </span>
        <span className="reply-card__expired-note">
          {t.replies.expiredNote}
        </span>
      </div>
      <ReplyOptionChips card={card} pickable={false} />
    </>
  );
}

/** A secret card holding (or having held) the owner's value, opened: its state only,
 * no timestamp, by owner ruling. Collapsed it reads as any answered card. */
function ReplyCardSecretValueFace({ card }: { card: ReplyCard }) {
  const { t } = useI18n();
  return (
    <div className="reply-card__answer" data-testid="secret-face" data-secret-state={card.secret!.state}>
      <span className="reply-tag reply-tag--answered" data-testid="secret-tag">
        {card.secret!.state === "retrieved" ? t.replies.secretRetrievedTag : t.replies.secretProvidedTag}
      </span>
    </div>
  );
}

/** An ANSWERED card's interior. A secret card holding a value shows where that
 * value stands; everything else is the answer the owner gave. */
export function ReplyCardAnsweredBody({
  card,
  onReanswer,
}: {
  card: ReplyCard;
  onReanswer: (input: ReplyCardAnswerInput) => Promise<void>;
}) {
  useDropUnsentAnswer(card.id);
  const state = card.kind === "secret" ? card.secret?.state : undefined;
  if (state === "provided" || state === "retrieved") {
    return <ReplyCardSecretValueFace card={card} />;
  }
  return <ReplyCardStandingAnswer card={card} onReanswer={onReanswer} />;
}

/** The final answer row (你選的 / AI 建議), its attachments, the 查看當初選項
 * expansion and the 重新決定 edit mode. The expand/edit state lives HERE (per
 * card instance); a successful `onReanswer` exits edit mode, a rejection stays
 * in it (the caller surfaces the error). A secret card has no options to review,
 * so 重新決定 sits directly under the answer. */
function ReplyCardStandingAnswer({
  card,
  onReanswer,
}: {
  card: ReplyCard;
  onReanswer: (input: ReplyCardAnswerInput) => Promise<void>;
}) {
  const { t } = useI18n();
  const noOptionsToReview = card.kind === "secret";
  const draftKey = replyCardReanswerDraftKey(card.id);
  // A 重新決定 left half-written reopens in edit mode, so a collapse or a page
  // switch hands the draft straight back.
  const [expanded, setExpanded] = useState(() => hasComposedReanswer(draftKey));
  const [editing, setEditing] = useState(() => hasComposedReanswer(draftKey));

  const ans = card.answer;
  const optionIdxs = ans?.optionIdxs ?? [];
  const initial = redecideSelection(card);
  const [selected, setSelected] = useDraftPicks(draftKey, initial);
  // 重新決定 replaces the whole answer, so the standing quote rides along
  // unless the owner removes it.
  const [excerpt, setExcerpt] = useDraftQuote(draftKey);
  const { pick, sendNowRef } = useChipPick(card, selected, setSelected, answer);

  const outgoing = useOutgoing<OutgoingAnswer>(draftKey);
  const pending = outgoing[outgoing.length - 1];

  function answer(picks: number[], text: string, files: PendingAttachment[]): boolean {
    const queued = sendAnswer(
      draftKey,
      card.id,
      { selected: picks, text, files, replyExcerpt: excerpt },
      onReanswer,
    );
    if (queued) setEditing(false);
    return queued;
  }

  function startEditing() {
    const draft = getChatDraft(draftKey);
    setExcerpt(draft ? (draft.quote ?? "") : (ans?.replyExcerpt ?? ""));
    setEditing(true);
  }

  function toggleExpanded() {
    if (expanded) {
      // Collapsing leaves edit mode but keeps the 重新決定 draft.
      setExpanded(false);
      setEditing(false);
      return;
    }
    setExpanded(true);
    if (hasComposedReanswer(draftKey)) startEditing();
  }

  function cancelEditing() {
    clearChatDraft(draftKey);
    setEditing(false);
  }

  if (pending) {
    return (
      <ReplyCardOutgoingAnswer
        card={card}
        message={pending}
        onResend={() => retryOutgoing(draftKey, pending.id, answerTransport(draftKey, card.id, onReanswer))}
        onRedecide={() => {
          setExpanded(true);
          reopenAnswer(card, draftKey, pending.id, initial);
          setExcerpt(getChatDraft(draftKey)?.quote ?? "");
          setEditing(true);
        }}
      />
    );
  }

  return (
    <>
      {/* An answer may carry SEVERAL options AND typed text — all of them
       * render; showing only the first would silently drop the rest of the
       * decision. */}
      <ReplyAnswerRow
        card={card}
        optionIdxs={optionIdxs}
        text={ans?.text ?? ""}
        testId="final-answer"
        via={ans?.answeredVia}
      />
      <ReplyAnswerQuote quote={ans?.replyExcerpt} testId="final-answer-quote" />
      <ReplyAnswerAttachments card={card} />

      {!noOptionsToReview && (
        <ReplyOptionsToggle expanded={expanded} onToggle={toggleExpanded} />
      )}

      {(expanded || noOptionsToReview) && (
        <div className="reply-card__past">
          {editing && !noOptionsToReview && (
            <div className="reply-card__hint">{t.replies.redecideHint}</div>
          )}
          {!noOptionsToReview && (
            <ReplyOptionChips
              card={card}
              pickable={editing}
              selectedIdxs={editing ? selected : []}
              currentIdxs={optionIdxs}
              onToggle={pick}
            />
          )}
          {editing && (
            <ReplySelectionBar
              card={card}
              selected={selected}
              onChange={setSelected}
            />
          )}
          {editing ? (
            <ReplyComposer
              draftKey={draftKey}
              authorId={card.from}
              taskTypeKey={card.task?.typeKey}
              placeholder={t.replies.redecidePlaceholder}
              hasSelection={selected.length > 0}
              sendNowRef={sendNowRef}
              quote={excerpt}
              onClearQuote={() => setExcerpt("")}
              onSend={(text, files) => answer(selected, text, files)}
              onCancel={cancelEditing}
            />
          ) : (
            // 重新決定 lives at the BOTTOM of the expanded 當初選項 block
            // (spec §3) — entering edit mode re-opens the options + composer;
            // cancel above keeps the original answer untouched.
            <button
              type="button"
              className="reply-card__redecide"
              onClick={startEditing}
            >
              {t.replies.redecide}
            </button>
          )}
        </div>
      )}
    </>
  );
}

// ReplyCardBody — the SHARED interior of a reply card (待我回覆卡), extracted
// from RepliesPage for B3 so the two render surfaces can never drift:
//
//   • RepliesPage (§2)   — wraps these in its own article shell (identity row,
//                          跳到原訊息, 已等你 {t}).
//   • ChatReplyCard (§3) — wraps the SAME bodies in the chat-thread card.
//
// Three bodies, one per card state:
//   ReplyCardWaitingBody  — the quick-reply chips (each tagged AI 建議 iff it
//                           carries its OWN aiPick) + the typed ReplyComposer.
//                           A MULTI card stages: ticking accumulates and ONE
//                           send button submits the ticked options AND the
//                           typed text as a single answer — and it OPENS with
//                           the ai_pick options already ticked (owner
//                           2026-08-31), which the owner un-ticks or adds to.
//                           A SINGLE card does
//                           NOT stage — one click on a chip IS the answer and
//                           sends immediately (owner, card rc-06bc715358c2),
//                           carrying whatever is already typed alongside it.
//                           Answering is the only POSITIVE way out
//                           (no close/skip control exists —
//                           spec; 作廢 (owner/admin agent, and since T-1b88
//                           the card's own author) lives in the card
//                           HEAD, outside this shared interior).
//   ReplyCardAnsweredBody — the final answer tagged 你選的 (+ AI 建議 when any
//                           circled option carries aiPick), 查看當初選項 expand, and 重新決定
//                           at the expansion's bottom (options re-arm + the
//                           same composer; cancel keeps the original answer).
//   ReplyCardExpiredBody  — the terminal 已作廢 state (T-1aa4): a grey static
//                           note + the original options as a static review; no
//                           pick, no composer, no 重新決定 — an expiry is not
//                           an answer and never reopens.
//
// An EXTERNAL card (one that someone without an account answers through a link)
// waits with the same box as any other: the owner may answer it himself. Once
// that person has answered, the waiting body asks the owner to confirm it, adding
// something or not, or to answer instead, and every later body shows it above what
// the owner added or answered.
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
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode } from "react";
import { useI18n } from "../i18n";
import type {
  ReplyCard,
  ReplyCardAdditionInput,
  ReplyCardAnswer,
  ReplyCardAnswerInput,
  ReplyCardExternalAnswerView,
  ReplyCardSecretView,
} from "../api/adapter";
import {
  AttachmentLinkCommentsContext,
  useAttachmentLinkComments,
} from "../hooks/useAttachmentOpener";
import type { DocCommentRecipient } from "../lib/docComments";
import { AttachmentStrip } from "./AttachmentStrip";
import { ReplyComposer } from "./ReplyComposer";
import { ViaMcpIcon } from "./ViaMcpIcon";
import { ComposerAttachmentPreview } from "./ComposerAttachmentPreview";
import { useReplyCardQuoteTarget } from "./ChatSelectionReply";
import { MentionText } from "./MentionText";
import { useMentionRosterContext } from "../hooks/useMentionComposer";
import { useEarlyPress } from "../hooks/useEarlyPress";
import {
  ChevronRightIcon,
  GlyphWithGlobe,
  UserIcon,
} from "./icons";
import { ExternalAnswerRow } from "./ReplyCardExternal";
import { ExpireActionIcon } from "./replyCardActionIcons";
import { CopyIdChip } from "./IdChips";
import { TaskDueChip, TaskIdChip, TaskPriorityBadge } from "./TaskChips";
import { ownerAdditionOf, ownerAnswerOf } from "../lib/externalCard";
import { effectiveLeadMinutes } from "../lib/dueDate";
import { TERMINAL_TASK_STATUSES } from "../lib/taskStatus";
import { CurrentTaskTitle } from "./CurrentTaskTitle";
import { OutsourceTaskLine } from "./OutsourcePanel";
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
  moveChatDraft,
  replyCardAdditionDraftKey,
  replyCardAnswerDraftKey,
  replyCardReanswerDraftKey,
  restoreChatDraft,
  saveChatDraftQuote,
  setChatAttachError,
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

/** Add or remove `idx` from a MULTI card's staged selection. The result is kept
 * SORTED ASCENDING so the staged set is a function of WHICH chips are ticked and
 * not of the order they were ticked in.
 *
 * Multi only, by construction: a single card does not stage — its click answers
 * — so there is no single branch here to go stale.
 *
 * Un-ticking must stay reachable: "nothing circled" is the state the send button
 * refuses to send. */
export function toggleSelection(selected: number[], idx: number): number[] {
  if (selected.includes(idx)) return selected.filter((i) => i !== idx);
  return [...selected, idx].sort((a, b) => a - b);
}

/** What a WAITING card starts with ticked: on a MULTI card, every option
 * carrying `ai_pick` — owner 2026-08-31: 「多選的時候，UI 應該要預設就先把我勾好
 * AI 建議的」. Nothing is sent by this; a tick on a multi card only stages, and
 * the owner un-ticks or adds to it before pressing send.
 *
 * 🔴 SINGLE cards get an EMPTY set, unconditionally. A single card answers on
 * the click, so on that kind "pre-ticked" would have to mean "pre-sent" — the
 * ticked state is not something a single card can sit in at all. The `multi`
 * test below is the whole safety of that, which is why a test pins it.
 *
 * A multi card with no ai_pick anywhere starts empty, as it always did.
 *
 * Not used by 重新決定: edit mode seeds from the answer ALREADY STANDING, so
 * re-opening a decision never quietly rewrites it into the AI's. */
export function initialSelection(card: Pick<ReplyCard, "options" | "selectMode">): number[] {
  if (card.selectMode !== "multi") return [];
  return card.options.reduce<number[]>(
    (acc, opt, idx) => (opt.aiPick ? [...acc, idx] : acc),
    [],
  );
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
 * in; answers the options it had circled. */
function reopenAnswer(draftKey: string, id: string): number[] {
  const back = takeOutgoing<OutgoingAnswer>(draftKey, id);
  if (!back) return [];
  restoreChatDraft(draftKey, {
    text: unlinkMentions(back.text),
    attachments: back.files,
    quote: back.payload.replyExcerpt,
  });
  return back.payload.optionIdxs;
}

/** `tag` (+ AI 建議 when a circled option carries aiPick), the circled
 * options and the typed text: what the owner stored on a card, and what is still
 * on its way in the same place. */
function ReplyAnswerRow({
  card,
  tag,
  optionIdxs,
  text,
  testId,
  state,
  via,
}: {
  card: ReplyCard;
  tag: string;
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
      {via && <ViaMcpIcon tool={via} on="answer" />}
      <span className="reply-tag reply-tag--pick">{tag}</span>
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

export function ReplyOptionsToggle({ expanded, onToggle }: { expanded: boolean; onToggle: () => void }) {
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

/** What the owner sent and the server has not taken yet. */
function OutgoingOwnerWords({
  card,
  message,
  tag,
  optionIdxs = [],
  testId,
  onResend,
}: {
  card: ReplyCard;
  message: OutgoingMessage<{ replyExcerpt: string }>;
  tag: string;
  optionIdxs?: number[];
  testId: string;
  onResend: () => void;
}) {
  return (
    <>
      <ReplyAnswerRow
        card={card}
        tag={tag}
        optionIdxs={optionIdxs}
        text={message.text}
        testId={testId}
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
          <OutgoingSendState message={message} onResend={onResend} />
        </div>
      </div>
    </>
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
      <OutgoingOwnerWords
        card={card}
        message={message}
        tag={t.replies.yourPick}
        optionIdxs={message.payload.optionIdxs}
        testId="outgoing-answer"
        onResend={() => setResendHeld(!onResend())}
      />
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

/** A card that is no longer waiting cannot take the answer or addition that was on
 * its way to it: answered elsewhere, expired, or this very one landed with its reply
 * lost. Kept, they would be drawn nowhere and would hold off the reload to a new
 * build. (An addition still in the box: `dropAdditionsExceptOf`.) */
function useDropUnsentAnswer(cardId: string) {
  useEffect(() => {
    for (const key of [replyCardAnswerDraftKey(cardId), replyCardAdditionDraftKey(cardId)]) {
      for (const m of getOutgoing(key)) discardOutgoing(key, m.id);
    }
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
  tagCurrent = true,
  onToggle,
}: {
  card: Pick<ReplyCard, "options" | "selectMode">;
  pickable: boolean;
  selectedIdxs?: number[];
  currentIdxs?: number[];
  /** False marks `currentIdxs` without calling it the standing answer. */
  tagCurrent?: boolean;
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
            // MULTI chips are checkboxes: ticking accumulates and the state
            // persists on screen until the send, so `aria-checked` has
            // something true to report. NEVER `aria-pressed` alongside — a
            // toggle-button role and a checked role are two different promises
            // about one widget.
            //
            // SINGLE chips are plain buttons. They used to be `role="radio"`
            // inside a `radiogroup`, and that was a promise the card cannot
            // keep: a single card ANSWERS on the click, so there is no
            // "checked and not yet submitted" state for a radio to sit in —
            // `aria-checked` would have read "false" for the whole life of the
            // chip. A button that does something when pressed is what it is.
            role={pickable && multi ? "checkbox" : undefined}
            aria-checked={pickable && multi ? isSelected : undefined}
            disabled={!pickable}
            onClick={() => onToggle?.(idx)}
          >
            {multi ? (
              <span
                className={
                  "reply-option__mark reply-option__mark--check" +
                  (markOn ? " reply-option__mark--on" : "") +
                  (pickable ? "" : " reply-option__mark--static")
                }
                data-testid="reply-option-mark"
                aria-hidden="true"
              />
            ) : (
              // 1/2/3/4 — owner 2026-08-31: 「單選可以跟之前一樣顯示 1, 2, 3, 4
              // 就好嘛?」. The radio that briefly sat here was decoration: a
              // single card sends on the click, so its "selected" ring was a
              // state nobody could ever see it in.
              <span className="reply-option__num">{idx + 1}</span>
            )}
            <span className="reply-option__text">{opt.text}</span>
            {isCurrent && tagCurrent && (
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
 * the count. On a single-select card the chips already say it (exactly one can
 * be lit), but on a multi card "nothing ticked" and "everything ticked" differ
 * only by which chips are lit — so the count is written out. Both buttons only
 * restage the ticks; nothing is sent until the composer's send. */
export function ReplySelectionBar({
  card,
  selected,
  onChange,
}: {
  card: Pick<ReplyCard, "options" | "selectMode">;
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
function ReplyAnswerAttachments({ answer }: { answer: ReplyCardAnswer | null }) {
  const docComments = useAttachmentLinkComments();
  return (
    <AttachmentStrip
      attachments={answer?.attachments ?? []}
      docCommentsFor={docComments === null ? undefined : () => docComments}
      className="reply-card__answer-atts"
      imageClassName="reply-card__answer-image"
    />
  );
}

/** What the owner added to the external answer above it. */
function ReplyCardOwnerAddition({ card }: { card: ReplyCard }) {
  const { t } = useI18n();
  const addition = ownerAdditionOf(card);
  if (!addition) return null;
  return (
    <>
      <ReplyAnswerRow
        card={card}
        tag={t.replies.additionTag}
        optionIdxs={[]}
        text={addition.text}
        testId="owner-addition"
      />
      <ReplyAnswerQuote quote={addition.replyExcerpt} testId="owner-addition-quote" />
      <ReplyAnswerAttachments answer={addition} />
    </>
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

/** `external`: waiting for someone outside instead of the owner. */
export type ReplyCardState = "waiting" | "external" | "snoozed" | "answered" | "expired";

function replyCardStateLabel(t: Dict, state: ReplyCardState, external: boolean, lapsed: boolean): string {
  return {
    waiting: external ? t.replies.externalToConfirm : t.tasks.replyWaitingTag,
    external: t.replies.tabExternal,
    snoozed: t.tasks.replySnoozedTag,
    answered: t.tasks.replyAnsweredTag,
    expired: lapsed ? t.replies.secretLapsedTag : t.replies.expiredTag,
  }[state];
}

/** Whose colour the icon and the tag take: an external answer waiting for the owner's review
 * has the external one, told apart from a card that waits for the owner's own (owner). */
function stateColour(state: ReplyCardState, external: boolean): ReplyCardState {
  return state === "waiting" && external ? "external" : state;
}

const STATE_GLYPHS = {
  waiting: UserIcon,
  external: UserIcon,
  snoozed: UserIcon,
  answered: UserIcon,
  expired: ExpireActionIcon,
} satisfies Record<ReplyCardState, unknown>;

/** The icon that leads the first line, or the row of a folded card, and says
 * where the card stands. 🔴 An external card's has a small globe in the icon's
 * own colour, and nothing else sets it apart (owner). */
export function ReplyCardStatusIcon({
  state,
  external,
  id,
  lapsed = false,
}: {
  state: ReplyCardState;
  external: boolean;
  id?: string;
  /** `secretLapsed` of an expired card. */
  lapsed?: boolean;
}) {
  const { t, msg } = useI18n();
  const name = replyCardStateLabel(t, state, external, lapsed);
  const label = external ? msg.replyExternalCardState(name) : name;
  return (
    <span
      id={id}
      className={`reply-card__status-icon reply-card__status-icon--${stateColour(state, external)}`}
      role="img"
      aria-label={label}
      data-hint={label}
      data-testid="reply-status-icon"
      data-state={state}
    >
      <GlyphWithGlobe Glyph={STATE_GLYPHS[state]} size={18} external={external} />
    </span>
  );
}

/** The state in words. It stands beside the status icon, whose name already says it to a
 * screen reader. */
export function ReplyCardStateTag({
  state,
  external,
  lapsed = false,
}: {
  state: ReplyCardState;
  external: boolean;
  /** `secretLapsed` of an expired card. */
  lapsed?: boolean;
}) {
  const { t } = useI18n();
  return (
    <span
      className={`task-badge reply-card__state reply-card__state--${stateColour(state, external)}`}
      aria-hidden="true"
      data-testid="reply-card-state"
    >
      {replyCardStateLabel(t, state, external, lapsed)}
    </span>
  );
}

/** The first line: the state's icon, the card's id and the state in words, which a
 * phone has no hover for. The words are the icon's own name, so a screen reader hears
 * them once. `children` is the right end. */
export function ReplyCardHead({
  id,
  external,
  state,
  lapsed,
  children,
}: {
  id: string;
  external: boolean;
  state: ReplyCardState;
  lapsed: boolean;
  children: ReactNode;
}) {
  return (
    <header className="reply-card__head">
      <ReplyCardStatusIcon state={state} external={external} lapsed={lapsed} />
      <ReplyCardIdChip id={id} />
      <ReplyCardStateTag state={state} external={external} lapsed={lapsed} />
      {children}
    </header>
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

/** The asking OUTSOURCE worker's current task, the second line of the asker
 * block under its 代號. When it is the card's own 相關任務 only its type is
 * drawn: the task itself is already on the card. Built from the office rail's
 * own `OutsourceTaskLine` and `CurrentTaskTitle`, without the presence dot
 * (presence lives in the rail).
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
}): ReactNode {
  if (!worker) return null;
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
  if (worker.status !== "assigned" && worker.status !== "active") return null;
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
    return taskTypeLabel(t, worker.taskTypeKey ?? "", worker.taskTypeName ?? "") || t.tasks.adhoc;
  return (
    <div className="reply-card__worker-task">
      {bound && (
        <OutsourceTaskLine
          worker={worker}
          onOpenTask={onOpenTask}
          idPrefix={`reply-card-${cardId}`}
        />
      )}
      <CurrentTaskTitle
        title={worker.taskTitle ?? ""}
        clamp
        testid={`reply-card-task-title-${cardId}`}
      />
    </div>
  );
}

function useDraftQuote(draftKey: string): [string, (quote: string) => void] {
  const quote = useSyncExternalStore(
    useCallback((cb: () => void) => subscribeChatDraft(draftKey, cb), [draftKey]),
    useCallback(() => getChatDraft(draftKey)?.quote ?? "", [draftKey]),
  );
  return [quote, (next) => saveChatDraftQuote(draftKey, next)];
}

/** Whether an answer box was left with something the owner wrote. Opening
 * 重新決定 stores the standing answer's quote on its own, and that alone must
 * not make the card reopen in edit mode. */
function hasComposedAnswer(draftKey: string): boolean {
  const draft = getChatDraft(draftKey);
  return !!draft && (draft.text.length > 0 || draft.attachments.length > 0);
}

/** The chip-click behaviour BOTH pickable faces share, which is not the same
 * behaviour on the two card kinds:
 *
 *   • multi  — a click STAGES. Nothing leaves the browser until the send.
 *   • single — a click IS the answer and fires it on the spot (owner,
 *     rc-06bc715358c2: 「單選卡點一下就送出，多選卡才要按送出」).
 *
 * The single click sends through the COMPOSER (`sendNowRef`) rather than
 * calling the answer callback directly, so the text the owner has already
 * typed rides along instead of being thrown away — 「點了就送」 must not be
 * paid for with the words he typed.
 *
 * The clicked index travels in a ref, not in `selected`: a state write is not
 * readable until the next render, which is one turn too late for the send this
 * very click fires. `takeClicked()` reads it once and disarms it, so the next
 * send (a typed answer, say) falls back to the staged set. */
function useChipPick(
  card: ReplyCard,
  setSelected: React.Dispatch<React.SetStateAction<number[]>>,
) {
  const sendNowRef = useRef<(() => void) | null>(null);
  const clicked = useRef<number[] | null>(null);
  return {
    sendNowRef,
    takeClicked: () => {
      const v = clicked.current;
      clicked.current = null;
      return v;
    },
    pick: (i: number) => {
      if (card.selectMode === "multi") {
        setSelected((prev) => toggleSelection(prev, i));
        return;
      }
      clicked.current = [i];
      sendNowRef.current?.();
    },
  };
}

/** The masked box a WAITING secret card shows where option chips would be.
 *
 * 🔴 The value lives in this component's state and nowhere else: no draft, no
 * store, no log, no error text. Success clears it; a failure keeps it so the
 * owner can send again, and the caller's error line never quotes it. The external
 * answer page alone keeps, as long as this box is mounted, the values whose reply
 * was lost, to tell which one the station may hold.
 *
 * `autoFocus` is the caller saying the owner just opened this card. A card that
 * merely arrives or re-renders must never pull focus away from what they are
 * typing elsewhere. */
export function ReplyCardSecretBox({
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

interface WaitingBodyProps {
  card: ReplyCard;
  onAnswer: (input: ReplyCardAnswerInput) => Promise<void>;
  onProvideSecret?: (value: string) => Promise<void>;
  autoFocusSecret?: boolean;
  onSecretAutoFocused?: () => void;
}

/** Pass on the external answer of that version, the one on screen, with what the owner
 * adds to it. False: it had changed, so nothing was passed on. */
type ConfirmExternal = (answeredTs: number, addition?: ReplyCardAdditionInput) => Promise<boolean>;

/** A WAITING card's interior: pickable chips + the typed composer. `onAnswer`
 * rejecting must be surfaced by the caller (the chips can simply be clicked
 * again; the composer keeps its content). A secret card shows the masked box in
 * the chips' place, sending through `onProvideSecret`. Once someone outside has
 * answered, it shows that answer for the owner to confirm. */
export function ReplyCardWaitingBody({
  onConfirmExternal,
  ...box
}: WaitingBodyProps & {
  /** Every surface that shows real cards gives it. */
  onConfirmExternal?: ConfirmExternal;
}) {
  // Held here because the box below is another one once someone outside answers.
  const [touched, onTouched] = useState<number[] | null>(null);
  const picks: OwnerPicks = { touched, onTouched };
  const answer = box.card.externalAnswer;
  if (!answer) return <ReplyCardAnswerBox {...box} {...picks} />;
  return <ReplyCardExternalReview {...box} {...picks} answer={answer} onConfirm={onConfirmExternal} />;
}

/** The options the owner has set on a multi card; null while they stand as the
 * card proposes. */
interface OwnerPicks {
  touched: number[] | null;
  onTouched: React.Dispatch<React.SetStateAction<number[] | null>>;
}

/** Longer than a press already on its way when the answer on screen changes. */
const CHANGED_ANSWER_PAUSE_MS = 1000;

/** The answer of someone outside that the owner has not passed on yet, with a box
 * for what he adds to it. 另行決定 opens the ordinary answer box in its place and
 * takes along what is in the box, 取消 brings it back; an answer the owner had
 * already begun or sent opens that box by itself, so nothing he wrote goes out of
 * sight. */
function ReplyCardExternalReview({
  answer,
  onConfirm,
  ...box
}: WaitingBodyProps & OwnerPicks & {
  answer: ReplyCardExternalAnswerView;
  onConfirm?: ConfirmExternal;
}) {
  const { t } = useI18n();
  const { card } = box;
  const answerKey = replyCardAnswerDraftKey(card.id);
  const additionKey = replyCardAdditionDraftKey(card.id);
  const sendingAnswer = useOutgoing<OutgoingAnswer>(answerKey).length > 0;
  const [overriding, setOverriding] = useState(
    () => sendingAnswer || box.touched !== null || getChatDraft(answerKey) !== undefined,
  );
  const [swappedAt, setSwappedAt] = useState<number | null>(null);
  const tooEarly = useEarlyPress(swappedAt);
  /** The one move of what is written between the two boxes. */
  function swap(toOverride: boolean) {
    if (toOverride) moveChatDraft(additionKey, answerKey);
    else moveChatDraft(answerKey, additionKey);
    setOverriding(toOverride);
    setSwappedAt(performance.now());
  }
  useFailedAdditionBack(additionKey);
  const answeredTs = card.external?.answeredTs ?? 0;
  const [firstShownTs] = useState(answeredTs);
  // 🔴 同意 names the answer on screen, so the server takes it: a press aimed at
  // the one before would approve what the owner has not read.
  const [approvableTs, setApprovableTs] = useState(answeredTs);
  useEffect(() => {
    if (approvableTs === answeredTs) return;
    const pause = window.setTimeout(() => setApprovableTs(answeredTs), CHANGED_ANSWER_PAUSE_MS);
    return () => window.clearTimeout(pause);
  }, [approvableTs, answeredTs]);

  return (
    <>
      <ExternalAnswerRow card={card} answer={answer} underReview />
      {/* That person changed it while the owner had the card open. */}
      {answeredTs !== firstShownTs && (
        <div className="reply-card__error" role="status" data-testid="external-answer-changed">
          {t.replies.externalAnswerChanged}
        </div>
      )}
      <div
        className="reply-external__swap"
        onClickCapture={(e) => {
          if (!tooEarly()) return;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        {overriding ? (
          <>
            <ReplyCardAnswerBox {...box} revising={answer} />
            {!sendingAnswer && (
              <button
                type="button"
                className="reply-card__cancel"
                onClick={() => {
                  box.onTouched(null);
                  swap(false);
                }}
              >
                {t.common.cancel}
              </button>
            )}
          </>
        ) : (
          <ReplyCardExternalApproval
            card={card}
            answeredTs={answeredTs}
            paused={approvableTs !== answeredTs}
            onConfirm={onConfirm}
            onOverride={() => swap(true)}
          />
        )}
      </div>
    </>
  );
}

/** What an addition in the outbox carries besides its text and files. */
interface OutgoingAddition {
  /** The version of the external answer it was written for. */
  answeredTs: number;
  replyExcerpt: string;
}

function additionTransport(
  draftKey: string,
  cardId: string,
  confirm: ConfirmExternal,
): OutgoingTransport<OutgoingAddition> {
  return {
    deliver: async (m, ids) => {
      const { answeredTs, replyExcerpt } = m.payload;
      try {
        const confirmed = await confirm(answeredTs, {
          text: m.text,
          ...(replyExcerpt ? { replyExcerpt } : {}),
          attachments: ids.map((id) => ({ id })),
        });
        if (!confirmed) throw new Error("the external answer changed meanwhile");
      } catch (e) {
        // A settled card can never take it (see `answerTransport`); one whose
        // answer only changed still can.
        if (isHttpStatus(e, 409) && (await isSettled(cardId))) discardOutgoing(draftKey, m.id);
        throw e;
      }
    },
  };
}

async function isSettled(cardId: string): Promise<boolean> {
  return api.getReplyCard(cardId).then(
    (card) => card.status !== "waiting",
    () => false,
  );
}

/** An addition that could not be sent goes back into its box, also when it failed
 * while the card was folded or another page was open. */
function useFailedAdditionBack(draftKey: string) {
  const { t } = useI18n();
  const failed = useOutgoing<OutgoingAddition>(draftKey).find((m) => m.state === "failed");
  useLayoutEffect(() => {
    if (!failed) return;
    const back = takeOutgoing<OutgoingAddition>(draftKey, failed.id);
    if (!back) return;
    restoreChatDraft(draftKey, {
      text: unlinkMentions(back.text),
      attachments: back.files,
      quote: back.payload.replyExcerpt,
    });
    // The caller only says what went wrong with the confirmation itself.
    if (!failed.deliverAttempted) setChatAttachError(draftKey, t.replies.confirmExternalError);
  }, [draftKey, failed, t]);
}

/** Whether a draft can be sent. A quote alone cannot. */
function isSendable(draftKey: string): boolean {
  const draft = getChatDraft(draftKey);
  return !!draft && (draft.text.trim() !== "" || draft.attachments.length > 0);
}

/** 同意, with what the owner adds when the box holds something, and 另行決定. The
 * two never change their words. */
function ReplyCardExternalApproval({
  card,
  answeredTs,
  paused,
  onConfirm,
  onOverride,
}: {
  card: ReplyCard;
  answeredTs: number;
  /** The answer on screen has only just changed. */
  paused: boolean;
  onConfirm?: ConfirmExternal;
  onOverride: () => void;
}) {
  const { t } = useI18n();
  const draftKey = replyCardAdditionDraftKey(card.id);
  const [excerpt, setExcerpt] = useDraftQuote(draftKey);
  const sendNowRef = useRef<(() => void) | null>(null);
  const focusRef = useRef<(() => void) | null>(null);
  useReplyCardQuoteTarget(card.id, (quoted) => {
    setExcerpt(quoted);
    focusRef.current?.();
  });
  const [confirming, setConfirming] = useState(false);
  const sending = useOutgoing<OutgoingAddition>(draftKey).find((m) => m.state === "sending");
  const busy = confirming || sending !== undefined;
  const blocked = busy || paused || !onConfirm;

  async function approve() {
    if (isSendable(draftKey)) {
      sendNowRef.current?.();
      return;
    }
    if (blocked || !onConfirm) return;
    setConfirming(true);
    try {
      if (await onConfirm(answeredTs)) clearChatDraft(draftKey);
    } catch {
      // The caller says what went wrong.
    } finally {
      setConfirming(false);
    }
  }

  return (
    <>
      {sending ? (
        <OutgoingOwnerWords
          card={card}
          message={sending}
          tag={t.replies.additionTag}
          testId="outgoing-addition"
          onResend={() => {}}
        />
      ) : (
        <ReplyComposer
          draftKey={draftKey}
          authorId={card.from}
          taskTypeKey={card.task?.typeKey}
          placeholder={t.replies.additionPlaceholder}
          sendButton={false}
          sendBlocked={blocked}
          sendNowRef={sendNowRef}
          focusRef={focusRef}
          quote={excerpt}
          onClearQuote={() => setExcerpt("")}
          onSend={(text, files) =>
            onConfirm !== undefined &&
            sendOutgoing<OutgoingAddition>(
              draftKey,
              { text, files, payload: { answeredTs, replyExcerpt: excerpt } },
              additionTransport(draftKey, card.id, onConfirm),
            ) !== null
          }
        />
      )}
      <div className="reply-external__decide">
        <button
          type="button"
          className="reply-card__redecide reply-card__redecide--primary"
          disabled={blocked}
          onClick={() => void approve()}
          data-testid="external-confirm"
        >
          {t.replies.confirmExternal}
        </button>
        <button
          type="button"
          className="reply-card__redecide"
          disabled={busy}
          onClick={onOverride}
          data-testid="external-override"
        >
          {t.replies.overrideExternal}
        </button>
      </div>
    </>
  );
}

function ReplyCardAnswerBox({
  card,
  onAnswer,
  onProvideSecret,
  autoFocusSecret = false,
  onSecretAutoFocused,
  revising,
  touched,
  onTouched,
}: WaitingBodyProps & OwnerPicks & {
  /** The external answer the owner is replacing. */
  revising?: ReplyCardExternalAnswerView;
}) {
  const { t } = useI18n();
  const proposed =
    revising && card.selectMode === "multi" ? (revising.optionIdxs ?? []) : initialSelection(card);
  const selected = touched ?? proposed;
  const setSelected = (next: React.SetStateAction<number[]>) =>
    onTouched((prev) => (typeof next === "function" ? next(prev ?? proposed) : next));
  const draftKey = replyCardAnswerDraftKey(card.id);
  const [excerpt, setExcerpt] = useDraftQuote(draftKey);
  const focusRef = useRef<(() => void) | null>(null);
  const { pick, sendNowRef, takeClicked } = useChipPick(card, setSelected);
  useReplyCardQuoteTarget(card.id, (quoted) => {
    setExcerpt(quoted);
    focusRef.current?.();
  });
  const outgoing = useOutgoing<OutgoingAnswer>(draftKey);
  const pending = outgoing[outgoing.length - 1];
  if (pending) {
    return (
      <ReplyCardOutgoingAnswer
        card={card}
        message={pending}
        onResend={() => retryOutgoing(draftKey, pending.id, answerTransport(draftKey, card.id, onAnswer))}
        onRedecide={() => {
          const idxs = reopenAnswer(draftKey, pending.id);
          setSelected(card.selectMode === "multi" ? idxs : []);
        }}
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
            currentIdxs={revising?.optionIdxs ?? []}
            tagCurrent={false}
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
        placeholder={revising ? t.replies.redecidePlaceholder : t.replies.inputPlaceholder}
        hasSelection={selected.length > 0}
        sendNowRef={sendNowRef}
        focusRef={focusRef}
        quote={excerpt}
        onClearQuote={() => setExcerpt("")}
        onSend={(body, files) => {
          const queued = sendAnswer(
            draftKey,
            card.id,
            { selected: takeClicked() ?? selected, text: body, files, replyExcerpt: excerpt },
            onAnswer,
          );
          if (!queued) return false;
          setSelected([]);
          setExcerpt("");
          return true;
        }}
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
        {!card.externalAnswer && (
          <span className="reply-card__expired-note">{t.replies.expiredNote}</span>
        )}
      </div>
      {card.externalAnswer && <ExternalAnswerRow card={card} answer={card.externalAnswer} />}
      <ReplyOptionChips card={card} pickable={false} />
    </>
  );
}

/** A secret card holding (or having held) a value, opened: its state only,
 * no timestamp, by owner ruling. Collapsed it reads as any answered card. A value
 * from outside wears that person's tag, with what the owner added under it; one the
 * owner gave instead stands under their answer, tagged as the owner's. */
function ReplyCardSecretValueFace({ card, secret }: { card: ReplyCard; secret: ReplyCardSecretView }) {
  const { t } = useI18n();
  const external = card.externalAnswer;
  const ownersValue = ownerAnswerOf(card) !== null;
  return (
    <>
      {external && ownersValue && <ExternalAnswerRow card={card} answer={external} />}
      <div className="reply-card__answer" data-testid="secret-face" data-secret-state={secret.state}>
        {external && (
          <span className="reply-tag reply-tag--pick">
            {ownersValue ? t.replies.ownSecretTag : t.replies.externalAnswerTag}
          </span>
        )}
        <span className="reply-tag reply-tag--answered" data-testid="secret-tag">
          {secret.state === "retrieved" ? t.replies.secretRetrievedTag : t.replies.secretProvidedTag}
        </span>
      </div>
      <ReplyCardOwnerAddition card={card} />
    </>
  );
}

/** An ANSWERED card's interior. A secret card holding a value shows where that
 * value stands; everything else is the answer that was given. */
export function ReplyCardAnsweredBody({
  card,
  onReanswer,
}: {
  card: ReplyCard;
  onReanswer: (input: ReplyCardAnswerInput) => Promise<void>;
}) {
  useDropUnsentAnswer(card.id);
  const secret = card.kind === "secret" ? card.secret : null;
  if (secret && (secret.state === "provided" || secret.state === "retrieved")) {
    return <ReplyCardSecretValueFace card={card} secret={secret} />;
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
  const [expanded, setExpanded] = useState(() => hasComposedAnswer(draftKey));
  const [editing, setEditing] = useState(() => hasComposedAnswer(draftKey));

  const ans = ownerAnswerOf(card);
  const externalAnswer = card.externalAnswer;
  // A confirmed external answer stands until the owner gives his own.
  const optionIdxs = (ans ?? externalAnswer)?.optionIdxs ?? [];
  // What 重新決定 has staged. Seeded from the standing answer when edit mode
  // opens, so "change one of my three picks" does not start from nothing.
  const [selected, setSelected] = useState<number[]>(() =>
    editing ? seededSelection() : [],
  );
  // 重新決定 replaces the whole answer, so the standing quote rides along
  // unless the owner removes it.
  const [excerpt, setExcerpt] = useDraftQuote(draftKey);
  const { pick, sendNowRef, takeClicked } = useChipPick(card, setSelected);

  const outgoing = useOutgoing<OutgoingAnswer>(draftKey);
  const pending = outgoing[outgoing.length - 1];

  // Seed edit mode from the standing answer so 「改掉三個裡的一個」 does not
  // start from nothing — MULTI only. A single card stages nothing (its click
  // sends), and a seeded set there would arm the send button to re-submit the
  // answer that is already standing.
  function seededSelection(): number[] {
    return card.selectMode === "multi" ? optionIdxs : [];
  }

  function startEditing() {
    setSelected(seededSelection());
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
    if (hasComposedAnswer(draftKey)) startEditing();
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
          const idxs = reopenAnswer(draftKey, pending.id);
          setExpanded(true);
          setSelected(card.selectMode === "multi" ? idxs : []);
          setExcerpt(getChatDraft(draftKey)?.quote ?? "");
          setEditing(true);
        }}
      />
    );
  }

  return (
    <>
      {externalAnswer && <ExternalAnswerRow card={card} answer={externalAnswer} />}
      <ReplyCardOwnerAddition card={card} />
      {/* An answer may carry SEVERAL options AND typed text — all of them
       * render; showing only the first would silently drop the rest of the
       * decision. */}
      {(ans || !externalAnswer) && (
        <ReplyAnswerRow
          card={card}
          tag={t.replies.yourPick}
          optionIdxs={optionIdxs}
          text={ans?.text ?? ""}
          testId="final-answer"
          via={ans?.answeredVia}
        />
      )}
      <ReplyAnswerQuote quote={ans?.replyExcerpt} testId="final-answer-quote" />
      <ReplyAnswerAttachments answer={ans} />

      {!noOptionsToReview && (
        <ReplyOptionsToggle expanded={expanded} onToggle={toggleExpanded} />
      )}

      {(expanded || noOptionsToReview) && (
        <div className="reply-card__past">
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
            <>
              <ReplyComposer
                draftKey={draftKey}
                authorId={card.from}
                taskTypeKey={card.task?.typeKey}
                placeholder={t.replies.redecidePlaceholder}
                hasSelection={selected.length > 0}
                sendNowRef={sendNowRef}
                quote={excerpt}
                onClearQuote={() => setExcerpt("")}
                onSend={(body, files) => {
                  const queued = sendAnswer(
                    draftKey,
                    card.id,
                    {
                      selected: takeClicked() ?? selected,
                      text: body,
                      files,
                      replyExcerpt: excerpt,
                    },
                    onReanswer,
                  );
                  if (queued) setEditing(false);
                  return queued;
                }}
              />
              <button
                type="button"
                className="reply-card__cancel"
                onClick={cancelEditing}
              >
                {t.common.cancel}
              </button>
            </>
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

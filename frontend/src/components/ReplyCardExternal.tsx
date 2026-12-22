// The parts of an EXTERNAL reply card (one that someone without an account
// answers through a link) that the 請示 page, the inline chat card and the
// task's card share.

import { useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import type {
  ReplyCard,
  ReplyCardAnswerPartsView,
  ReplyCardExternalAnswerView,
  ReplyCardRow,
} from "../api/adapter";
import { isHttpStatus } from "../api/errors";
import { awaitsExternal } from "../lib/externalCard";
import { NoPublicAddressError } from "../lib/turnReplyCardExternal";
import { ReplyCardActionPopover } from "./ReplyCardActionPopover";
import { MakeExternalActionIcon } from "./replyCardActionIcons";
import { PencilIcon } from "./icons";
import "./replies.css";
import "./card-meta.css";
import "./office.css"; // .chat__input
import "./reply-card-external.css";

/** The recipient's limit on the server. */
const RECIPIENT_MAX_CHARS = 80;

/** Asks who will answer: before a card is handed to someone outside, or to
 * correct the name on one that was. `onSubmit` rejecting keeps the box open with
 * the reason, unless the card itself has changed (409): the host says that. */
export function ExternalRecipientMenu({
  purpose,
  cardId,
  recipient = "",
  onSubmit,
  withoutTrigger,
  openRequested,
}: {
  purpose: "make" | "rename";
  cardId: string;
  recipient?: string;
  onSubmit: (recipient: string) => Promise<void>;
  /** Both as in ReplyCardActionPopover. */
  withoutTrigger?: boolean;
  openRequested?: boolean;
}) {
  const { t } = useI18n();
  const make = purpose === "make";
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const value = typed ?? recipient;

  async function submit(close: () => void) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value.trim());
      close();
    } catch (e) {
      if (isHttpStatus(e, 409)) close();
      else if (e instanceof NoPublicAddressError) setError(t.replies.makeExternalNeedsAddress);
      else setError(make ? t.replies.makeExternalError : t.replies.externalRecipientError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ReplyCardActionPopover
      name={make ? "make-external" : "external-recipient"}
      cardId={cardId}
      label={make ? t.replies.makeExternal : t.replies.externalRecipientEdit}
      title={make ? t.replies.makeExternalTitle : t.replies.externalRecipientEdit}
      icon={make ? <MakeExternalActionIcon size={14} /> : <PencilIcon size={14} />}
      triggerClassName={make ? undefined : "card-head__icon-btn reply-external__edit"}
      withoutTrigger={withoutTrigger}
      openRequested={openRequested}
      onClose={() => {
        setTyped(null);
        setError(null);
      }}
    >
      {(close) => (
        <form
          className="reply-external__form"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(close);
          }}
        >
          <label className="reply-external__form-label" htmlFor={`external-recipient-${cardId}`}>
            {t.replies.externalRecipientOptional}
          </label>
          <div className="reply-external__form-row">
            <input
              id={`external-recipient-${cardId}`}
              className="chat__input"
              value={value}
              maxLength={RECIPIENT_MAX_CHARS}
              autoComplete="off"
              autoFocus
              onChange={(e) => setTyped(e.target.value)}
              data-testid="external-recipient-input"
            />
            <button
              type="submit"
              className="reply-card__redecide reply-card__redecide--primary"
              disabled={busy}
              data-testid="external-recipient-apply"
            >
              {make ? t.replies.makeExternalApply : t.replies.externalRecipientSave}
            </button>
          </div>
          {error && (
            <div className="reply-snooze__error" role="alert" data-testid="external-recipient-error">
              {error}
            </div>
          )}
        </form>
      )}
    </ReplyCardActionPopover>
  );
}

/** 由誰回覆, as a `.card-meta` row: only while the card waits for that person. */
export function ReplyCardRecipientRow({
  card,
  onRename,
}: {
  card: Pick<ReplyCardRow, "id" | "status" | "external">;
  onRename: (recipient: string) => Promise<void>;
}) {
  const { t } = useI18n();
  if (!awaitsExternal(card)) return null;
  const { recipient } = card.external!;
  return (
    <div className="card-meta__row" data-testid="reply-card-recipient">
      <span className="card-meta__label">{t.replies.externalRecipientLabel}</span>
      <div className="reply-external__who">
        <span className="reply-external__recipient">{recipient || t.common.emptyValue}</span>
        <ExternalRecipientMenu
          purpose="rename"
          cardId={card.id}
          recipient={recipient}
          onSubmit={onRename}
        />
      </div>
    </div>
  );
}

/** One answer in a box: `tags` say whose it is. 🔴 Text by the external person is
 * untrusted: it is drawn here as plain text, never through Markdown or mentions. */
export function PlainAnswerRow({
  tags,
  options,
  answer,
  testId,
}: {
  tags: ReactNode;
  options: ReplyCard["options"];
  answer: ReplyCardAnswerPartsView;
  testId: string;
}) {
  const { t } = useI18n();
  const picked = answer.optionIdxs ?? [];
  return (
    <div className="reply-card__answer" data-testid={testId}>
      {tags}
      {answer.secretProvided && (
        <span className="reply-tag reply-tag--answered">{t.replies.secretProvidedTag}</span>
      )}
      {(picked.length > 0 || answer.text) && (
        <span className="reply-card__answer-text">
          {picked.map((i) => (
            <span className="reply-card__answer-option" key={i}>
              {options[i]?.text ?? ""}
            </span>
          ))}
          {answer.text && <span className="reply-card__answer-free">{answer.text}</span>}
        </span>
      )}
    </div>
  );
}

/** 🔴 The owner ruled that it says 外部回覆 only, never who answered: nobody
 * checks who opened the link. */
export function ExternalAnswerRow({
  card,
  answer,
}: {
  card: Pick<ReplyCard, "options">;
  answer: ReplyCardExternalAnswerView;
}) {
  const { t } = useI18n();
  return (
    <PlainAnswerRow
      tags={<span className="reply-tag reply-tag--pick">{t.replies.externalAnswerTag}</span>}
      options={card.options}
      answer={answer}
      testId="external-answer"
    />
  );
}

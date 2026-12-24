// The parts of an EXTERNAL reply card (one that someone without an account
// answers through a link) that the 請示 page, the inline chat card and the
// task's card share.

import { useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import type {
  ReplyCard,
  ReplyCardExternalAnswerView,
  ReplyCardExternalTexts,
  ReplyCardRow,
} from "../api/adapter";
import { isHttpStatus } from "../api/errors";
import { awaitsExternal } from "../lib/externalCard";
import { NoPublicAddressError } from "../lib/turnReplyCardExternal";
import { ClampedText } from "./ClampedText";
import { Markdown } from "./Markdown";
import { ReplyCardActionPopover } from "./ReplyCardActionPopover";
import { MakeExternalActionIcon } from "./replyCardActionIcons";
import { ChatBubbleIcon, FileTextIcon, PencilIcon } from "./icons";
import "./replies.css";
import "./card-meta.css";
import "./office.css"; // .chat__input
import "./reply-card-external.css";

type TextKey = keyof ReplyCardExternalTexts;
const TEXT_KEYS: readonly TextKey[] = ["message", "externalNote"];
const TEXT_ICONS = { message: ChatBubbleIcon, externalNote: FileTextIcon } satisfies Record<TextKey, unknown>;
/** The server's limits. */
const TEXT_MAX_CHARS: Record<TextKey, number> = { message: 500, externalNote: 1000 };

function useTextWords(): Record<TextKey, { label: string; hint: string; edit: string; add: string }> {
  const { t } = useI18n();
  return {
    message: {
      label: t.replies.externalMessageLabel,
      hint: t.replies.externalMessageHint,
      edit: t.replies.externalMessageEdit,
      add: t.replies.externalMessageAdd,
    },
    externalNote: {
      label: t.replies.externalNoteLabel,
      hint: t.replies.externalNoteHint,
      edit: t.replies.externalNoteEdit,
      add: t.replies.externalNoteAdd,
    },
  };
}

/** `onSubmit` rejecting keeps the box open with the reason, unless the card itself
 * has changed (409): the host says that. */
function ExternalTextsForm({
  cardId,
  fields,
  initial = {},
  applyLabel,
  failedMessage,
  onSubmit,
  onDone,
}: {
  cardId: string;
  fields: readonly TextKey[];
  initial?: ReplyCardExternalTexts;
  applyLabel: string;
  failedMessage: string;
  onSubmit: (texts: ReplyCardExternalTexts) => Promise<void>;
  onDone: (saved: boolean) => void;
}) {
  const { t } = useI18n();
  const words = useTextWords();
  const [texts, setTexts] = useState<ReplyCardExternalTexts>(() =>
    Object.fromEntries(fields.map((key) => [key, initial[key] ?? ""])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(Object.fromEntries(fields.map((key) => [key, texts[key]?.trim() ?? ""])));
      onDone(true);
    } catch (e) {
      if (isHttpStatus(e, 409)) onDone(false);
      else if (e instanceof NoPublicAddressError) setError(t.replies.makeExternalNeedsAddress);
      else setError(failedMessage);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="reply-external__form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {fields.map((key, i) => {
        const id = `${key}-${cardId}`;
        return (
          <div className="reply-external__field" key={key}>
            <div className="reply-external__field-head">
              <label htmlFor={id}>{words[key].label}</label>
              <span className="reply-external__field-hint" id={`${id}-hint`}>
                {words[key].hint}
              </span>
            </div>
            <textarea
              id={id}
              className="chat__input"
              rows={3}
              value={texts[key]}
              maxLength={TEXT_MAX_CHARS[key]}
              aria-describedby={`${id}-hint`}
              autoFocus={i === 0}
              onChange={(e) => setTexts((prev) => ({ ...prev, [key]: e.target.value }))}
            />
          </div>
        );
      })}
      {error && (
        <div className="reply-snooze__error" role="alert" data-testid="external-texts-error">
          {error}
        </div>
      )}
      <button
        type="submit"
        className="reply-card__redecide reply-card__redecide--primary"
        disabled={busy}
        data-testid="external-texts-apply"
      >
        {applyLabel}
      </button>
    </form>
  );
}

/** 分享: hands a card to someone outside, with the two texts it may carry. */
export function MakeExternalMenu({
  cardId,
  onSubmit,
  onHandedOutFromPressMenu,
  withoutTrigger,
  openRequested,
}: {
  cardId: string;
  onSubmit: (texts: ReplyCardExternalTexts) => Promise<void>;
  /** The long-press menu led here: it comes back with the card's new actions. */
  onHandedOutFromPressMenu: () => void;
  /** Both as in ReplyCardActionPopover. */
  withoutTrigger?: boolean;
  openRequested?: boolean;
}) {
  const { t } = useI18n();
  return (
    <ReplyCardActionPopover
      name="make-external"
      cardId={cardId}
      label={t.replies.makeExternal}
      title={t.replies.makeExternalTitle}
      icon={<MakeExternalActionIcon size={14} />}
      withoutTrigger={withoutTrigger}
      openRequested={openRequested}
    >
      {(close, requested) => (
        <ExternalTextsForm
          cardId={cardId}
          fields={TEXT_KEYS}
          applyLabel={t.replies.makeExternal}
          failedMessage={t.replies.makeExternalError}
          onSubmit={onSubmit}
          onDone={(handedOut) => {
            close();
            if (handedOut && requested) onHandedOutFromPressMenu();
          }}
        />
      )}
    </ReplyCardActionPopover>
  );
}

/** The pencil beside a text, or the button that adds one that is empty. */
function ExternalTextMenu({
  cardId,
  field,
  value,
  onSubmit,
}: {
  cardId: string;
  field: TextKey;
  value: string;
  onSubmit: (texts: ReplyCardExternalTexts) => Promise<void>;
}) {
  const { t } = useI18n();
  const words = useTextWords()[field];
  const label = value ? words.edit : words.add;
  const Icon = TEXT_ICONS[field];
  return (
    <ReplyCardActionPopover
      name={field === "message" ? "external-message" : "external-note"}
      cardId={cardId}
      label={label}
      icon={
        value ? (
          <PencilIcon size={14} />
        ) : (
          <>
            <Icon size={14} />
            {words.add}
          </>
        )
      }
      triggerClassName={value ? "card-head__icon-btn reply-external__edit" : "reply-external__add"}
    >
      {(close) => (
        <ExternalTextsForm
          cardId={cardId}
          fields={[field]}
          initial={{ [field]: value }}
          applyLabel={t.replies.externalTextSave}
          failedMessage={t.replies.externalTextError}
          onSubmit={onSubmit}
          onDone={() => close()}
        />
      )}
    </ReplyCardActionPopover>
  );
}

/** 給對方的話 and 外部備註 of an external card, a tile each at the top of its
 * `.card-meta`; what is empty and can still be filled in is a button under them. */
export function ReplyCardExternalTextTiles({
  card,
  onChange,
}: {
  card: Pick<ReplyCardRow, "id" | "status" | "external">;
  onChange: (texts: ReplyCardExternalTexts) => Promise<void>;
}) {
  const words = useTextWords();
  if (!card.external) return null;
  const { external } = card;
  const editable: Record<TextKey, boolean> = { message: awaitsExternal(card), externalNote: true };
  const menuOf = (field: TextKey) =>
    editable[field] && (
      <ExternalTextMenu
        key={field}
        cardId={card.id}
        field={field}
        value={external[field]}
        onSubmit={onChange}
      />
    );
  const tileOf = (field: TextKey, testId: string, text: ReactNode) => {
    const Icon = TEXT_ICONS[field];
    return (
      <div className="reply-external__tile" data-testid={testId}>
        <div className="reply-external__tile-head">
          <Icon size={14} />
          <span>{words[field].label}</span>
          {menuOf(field)}
        </div>
        {text}
      </div>
    );
  };
  const addable = TEXT_KEYS.filter((field) => !external[field] && editable[field]);
  return (
    <>
      {(external.message || external.externalNote) && (
        <div className="reply-external__tiles">
          {external.message &&
            tileOf(
              "message",
              "external-message",
              <ClampedText text={external.message} testId="external-message-text" />,
            )}
          {external.externalNote &&
            tileOf(
              "externalNote",
              "external-note",
              <ClampedText testId="external-note-text">
                <Markdown source={external.externalNote} breaks className="reply-external__note doc-md" />
              </ClampedText>,
            )}
        </div>
      )}
      {addable.length > 0 && <div className="reply-external__adds">{addable.map(menuOf)}</div>}
    </>
  );
}

/** 🔴 The owner ruled that it says 外部回覆 only, never who answered: nobody
 * checks who opened the link. 🔴 The person's text is untrusted: it is drawn here
 * as plain text, never through Markdown or mentions. */
export function ExternalAnswerRow({
  card,
  answer,
}: {
  card: Pick<ReplyCard, "options">;
  answer: ReplyCardExternalAnswerView;
}) {
  const { t } = useI18n();
  const picked = answer.optionIdxs ?? [];
  return (
    <div className="reply-card__answer" data-testid="external-answer">
      <span className="reply-tag reply-tag--pick">{t.replies.externalAnswerTag}</span>
      {answer.secretProvided && (
        <span className="reply-tag reply-tag--answered">{t.replies.secretProvidedTag}</span>
      )}
      {(picked.length > 0 || answer.text) && (
        <span className="reply-card__answer-text">
          {picked.map((i) => (
            <span className="reply-card__answer-option" key={i}>
              {card.options[i]?.text ?? ""}
            </span>
          ))}
          {answer.text && <span className="reply-card__answer-free">{answer.text}</span>}
        </span>
      )}
    </div>
  );
}

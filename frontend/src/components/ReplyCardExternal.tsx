// The parts of an EXTERNAL reply card (one that someone without an account
// answers through a link) that the 請示 page, the inline chat card and the
// task's card share.

import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import type {
  ReplyCard,
  ReplyCardExternalAnswerView,
  ReplyCardExternalTexts,
  ReplyCardRow,
} from "../api/adapter";
import { isHttpStatus } from "../api/errors";
import { isImeComposingKey } from "../lib/composerKeys";
import {
  clearChatDraft,
  EXTERNAL_TEXT_FIELDS,
  getChatDraft,
  replyCardExternalTextDraftKey,
  saveChatDraftText,
} from "../lib/chatDraftStore";
import { ClampedText } from "./ClampedText";
import { Markdown } from "./Markdown";
import { focusReplyCard } from "./ReplyCardActionPopover";
import { ShareLinkDialog } from "./ShareLinkButton";
import { ChatBubbleIcon, FileTextIcon, PencilIcon } from "./icons";
import "./replies.css";
import "./card-head.css"; // .card-head__icon-btn
import "./card-meta.css";
import "./office.css"; // .chat__input
import "./reply-card-external.css";

type TextKey = keyof ReplyCardExternalTexts;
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
 * has changed (409): the host says that. `onCancel` is for a form drawn in the
 * card itself, which has no popover to close: it adds 取消, Esc and the field's icon. */
function ExternalTextsForm({
  cardId,
  fields,
  initial = {},
  autoFocus = true,
  applyLabel,
  applyDisabled = false,
  failedMessage,
  onType,
  onSubmit,
  onDone,
  onCancel,
}: {
  cardId: string;
  fields: readonly TextKey[];
  initial?: ReplyCardExternalTexts;
  autoFocus?: boolean;
  applyLabel: string;
  applyDisabled?: boolean;
  failedMessage: string;
  onType: (text: string, field: TextKey) => void;
  onSubmit: (texts: ReplyCardExternalTexts) => Promise<void>;
  onDone: (saved: boolean) => void;
  onCancel?: () => void;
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
      onKeyDown={(e) => {
        if (!onCancel || e.key !== "Escape" || isImeComposingKey(e, false) || busy) return;
        e.preventDefault(); // spent here: the page's Esc layers leave it alone
        onCancel();
      }}
    >
      {fields.map((key, i) => {
        const id = `${key}-${cardId}`;
        const Icon = TEXT_ICONS[key];
        return (
          <div className="reply-external__field" key={key}>
            <div className="reply-external__field-head">
              {onCancel && <Icon size={14} />}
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
              readOnly={busy}
              autoFocus={autoFocus && i === 0}
              onChange={(e) => {
                setTexts((prev) => ({ ...prev, [key]: e.target.value }));
                onType(e.target.value, key);
              }}
            />
          </div>
        );
      })}
      {error && (
        <div className="reply-snooze__error" role="alert" data-testid="external-texts-error">
          {error}
        </div>
      )}
      <div className="reply-external__form-buttons">
        {onCancel && (
          <button type="button" className="reply-card__cancel" disabled={busy} onClick={onCancel}>
            {t.common.cancel}
          </button>
        )}
        <button
          type="submit"
          className="reply-card__redecide reply-card__redecide--primary"
          disabled={busy || applyDisabled}
          data-testid="external-texts-apply"
        >
          {applyLabel}
        </button>
      </div>
    </form>
  );
}

/** The window with an external card's link: how the owner gets it, after making
 * the card external and any time later. */
export interface ExternalLinkWindow {
  cardId: string;
  link: string;
  /** Whether the person who opens the link can still answer. */
  answerable: boolean;
  /** The card has just been made external: the window asks for its two texts too. */
  fresh: boolean;
  /** Opened from the long-press menu: the card's own button is not on screen. */
  fromMenu: boolean;
}

/** The tiles read what was typed only when they mount: a key for them that changes
 * when the window that has the same texts closes. */
export const externalTextsKey = (shown: ExternalLinkWindow | null): string =>
  shown?.fresh ? `asked-${shown.cardId}` : "in-card";

export function ReplyCardExternalLinkWindow({
  shown,
  onSave,
  onClose,
}: {
  shown: ExternalLinkWindow;
  onSave: (texts: ReplyCardExternalTexts) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { cardId, link, answerable, fresh, fromMenu } = shown;
  const [saved, setSaved] = useState(false);
  const draftKey = (field: TextKey) => replyCardExternalTextDraftKey(cardId, field);
  function close() {
    onClose();
    focusReplyCard(cardId, fromMenu ? null : "external-link-card");
  }
  return (
    <ShareLinkDialog
      title={t.replies.externalLink}
      hint={answerable ? t.replies.externalLinkHint : t.replies.externalLinkHintSettled}
      link={link}
      onClose={close}
    >
      {fresh && (
        <div className="reply-external__link-texts">
          <ExternalTextsForm
            cardId={cardId}
            fields={EXTERNAL_TEXT_FIELDS}
            autoFocus={false}
            applyLabel={saved ? t.replies.externalTextSaved : t.replies.externalTextSave}
            applyDisabled={saved}
            failedMessage={t.replies.externalTextError}
            // Closed before saving, what was typed waits in the card's own tiles.
            onType={(text, field) => {
              setSaved(false);
              saveChatDraftText(draftKey(field), text);
            }}
            onSubmit={onSave}
            onDone={(done) => {
              for (const field of EXTERNAL_TEXT_FIELDS) clearChatDraft(draftKey(field));
              if (done) setSaved(true);
              else close();
            }}
          />
        </div>
      )}
    </ShareLinkDialog>
  );
}

/** One of the two texts in a tile; the pencil turns the tile into the box that changes it. */
function ExternalTextTile({
  cardId,
  field,
  value,
  editable,
  onSubmit,
}: {
  cardId: string;
  field: TextKey;
  value: string;
  editable: boolean;
  onSubmit: (texts: ReplyCardExternalTexts) => Promise<void>;
}) {
  const { t } = useI18n();
  const words = useTextWords()[field];
  const draftKey = replyCardExternalTextDraftKey(cardId, field);
  // Folding the card unmounts the tile: what was typed is still there on opening it.
  const [editing, setEditing] = useState(() => getChatDraft(draftKey) !== undefined);
  const pencilRef = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  // A box that is back with the card takes no focus: on a phone that opens the keyboard.
  const pressed = useRef(false);

  useEffect(() => {
    if (editing || !refocus.current) return;
    refocus.current = false;
    pencilRef.current?.focus();
  }, [editing]);

  function close() {
    clearChatDraft(draftKey);
    refocus.current = true;
    setEditing(false);
  }

  const testId = field === "message" ? "external-message" : "external-note";
  const Icon = TEXT_ICONS[field];
  if (editing && editable)
    return (
      // .reply-composer: no press in here folds the card or opens its menu.
      <div className="reply-external__tile reply-composer" data-testid={testId}>
        <ExternalTextsForm
          cardId={cardId}
          fields={[field]}
          initial={{ [field]: getChatDraft(draftKey)?.text ?? value }}
          autoFocus={pressed.current}
          applyLabel={t.replies.externalTextSave}
          failedMessage={t.replies.externalTextError}
          onType={(text) => saveChatDraftText(draftKey, text)}
          onSubmit={onSubmit}
          onDone={close}
          onCancel={close}
        />
      </div>
    );
  return (
    <div className="reply-external__tile" data-testid={testId}>
      <div className="reply-external__tile-head">
        <Icon size={14} />
        <span>{words.label}</span>
      </div>
      <div className="reply-external__tile-body">
        {!value ? (
          <span className="reply-external__empty">{t.replies.externalTextEmpty}</span>
        ) : field === "message" ? (
          <ClampedText text={value} testId="external-message-text" />
        ) : (
          <ClampedText testId="external-note-text">
            <Markdown source={value} breaks className="reply-external__note doc-md" />
          </ClampedText>
        )}
        {editable && (
          <button
            ref={pencilRef}
            type="button"
            className="card-head__icon-btn reply-external__edit"
            aria-label={value ? words.edit : words.add}
            title={value ? words.edit : words.add}
            data-testid={`${testId}-edit`}
            onClick={() => {
              pressed.current = true;
              setEditing(true);
            }}
          >
            <PencilIcon size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

/** 給對方的話 and 外部備註 of an OPEN external card, a tile each at the top of its
 * `.card-meta`. An empty one is drawn too, for as long as it can be filled in. */
export function ReplyCardExternalTextTiles({
  card,
  onChange,
}: {
  card: Pick<ReplyCardRow, "id" | "status" | "external">;
  onChange: (texts: ReplyCardExternalTexts) => Promise<void>;
}) {
  const { external } = card;
  if (!external) return null;
  const editable: Record<TextKey, boolean> = { message: card.status === "waiting", externalNote: true };
  return (
    <div className="reply-external__tiles">
      {EXTERNAL_TEXT_FIELDS.filter((field) => external[field] || editable[field]).map((field) => (
        <ExternalTextTile
          key={field}
          cardId={card.id}
          field={field}
          value={external[field]}
          editable={editable[field]}
          onSubmit={onChange}
        />
      ))}
    </div>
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

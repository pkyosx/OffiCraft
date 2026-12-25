// The parts of an EXTERNAL reply card (one that someone without an account
// answers through a link) that the 請示 page, the inline chat card and the
// task's card share.

import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import type {
  ReplyCard,
  ReplyCardExternalAnswerView,
} from "../api/adapter";
import { isHttpStatus } from "../api/errors";
import { isImeComposingKey } from "../lib/composerKeys";
import {
  clearChatDraft,
  getChatDraft,
  replyCardExternalNoteDraftKey,
  saveChatDraftText,
} from "../lib/chatDraftStore";
import { ClampedText } from "./ClampedText";
import { Markdown } from "./Markdown";
import { focusReplyCard } from "./ReplyCardActionPopover";
import { ShareLinkDialog } from "./ShareLinkButton";
import { FileTextIcon, PencilIcon } from "./icons";
import "./replies.css";
import "./card-head.css"; // .card-head__icon-btn
import "./card-meta.css";
import "./office.css"; // .chat__input
import "./reply-card-external.css";

/** The server's limit. */
const NOTE_MAX_CHARS = 1000;

/** `onSubmit` rejecting keeps the box open with the reason, unless the card itself
 * has changed (409): the host says that. `onCancel` is for a form drawn in the
 * card itself, which has no popover to close: it adds 取消, Esc and the field's icon. */
function ExternalNoteForm({
  cardId,
  initial = "",
  autoFocus = false,
  applyLabel,
  applyDisabled = false,
  onType,
  onSubmit,
  onDone,
  onCancel,
}: {
  cardId: string;
  initial?: string;
  autoFocus?: boolean;
  applyLabel: string;
  applyDisabled?: boolean;
  onType: (note: string) => void;
  onSubmit: (note: string) => Promise<void>;
  onDone: (saved: boolean) => void;
  onCancel?: () => void;
}) {
  const { t } = useI18n();
  const [note, setNote] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const id = `externalNote-${cardId}`;

  async function submit() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await onSubmit(note.trim());
      onDone(true);
    } catch (e) {
      if (isHttpStatus(e, 409)) onDone(false);
      else setFailed(true);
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
      <div className="reply-external__field">
        <div className="reply-external__field-head">
          {onCancel && <FileTextIcon size={14} />}
          <label htmlFor={id}>{t.replies.externalNoteLabel}</label>
          <span className="reply-external__field-hint" id={`${id}-hint`}>
            {t.replies.externalNoteHint}
          </span>
        </div>
        <textarea
          id={id}
          className="chat__input"
          rows={3}
          value={note}
          maxLength={NOTE_MAX_CHARS}
          aria-describedby={`${id}-hint`}
          readOnly={busy}
          autoFocus={autoFocus}
          onChange={(e) => {
            setNote(e.target.value);
            onType(e.target.value);
          }}
        />
      </div>
      {failed && (
        <div className="reply-snooze__error" role="alert" data-testid="external-note-error">
          {t.replies.externalNoteError}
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
          data-testid="external-note-apply"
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
  /** The card has just been made external: the window asks for its note too. */
  fresh: boolean;
  /** Opened from the long-press menu: the card's own button is not on screen. */
  fromMenu: boolean;
}

/** The tile reads what was typed only when it mounts: a key for it that changes
 * when the window that has the same note closes. */
export const externalNoteKey = (shown: ExternalLinkWindow | null): string =>
  shown?.fresh ? `asked-${shown.cardId}` : "in-card";

export function ReplyCardExternalLinkWindow({
  shown,
  onSave,
  onClose,
}: {
  shown: ExternalLinkWindow;
  onSave: (note: string) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { cardId, link, answerable, fresh, fromMenu } = shown;
  const [saved, setSaved] = useState(false);
  const draftKey = replyCardExternalNoteDraftKey(cardId);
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
        <div className="reply-external__link-note">
          <ExternalNoteForm
            cardId={cardId}
            applyLabel={saved ? t.replies.externalNoteSaved : t.replies.externalNoteSave}
            applyDisabled={saved}
            // Closed before saving, what was typed waits in the card's own tile.
            onType={(text) => {
              setSaved(false);
              saveChatDraftText(draftKey, text);
            }}
            onSubmit={onSave}
            onDone={(done) => {
              clearChatDraft(draftKey);
              if (done) setSaved(true);
              else close();
            }}
          />
        </div>
      )}
    </ShareLinkDialog>
  );
}

/** 外部備註 of an OPEN external card, a tile at the top of its `.card-meta`, drawn
 * empty too; the pencil turns the tile into the box that changes it. */
export function ReplyCardExternalNoteTile({
  cardId,
  note,
  onChange,
}: {
  cardId: string;
  note: string;
  onChange: (note: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const draftKey = replyCardExternalNoteDraftKey(cardId);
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

  if (editing)
    return (
      // .reply-composer: no press in here folds the card or opens its menu.
      <div className="reply-external__tile reply-composer" data-testid="external-note">
        <ExternalNoteForm
          cardId={cardId}
          initial={getChatDraft(draftKey)?.text ?? note}
          autoFocus={pressed.current}
          applyLabel={t.replies.externalNoteSave}
          onType={(text) => saveChatDraftText(draftKey, text)}
          onSubmit={onChange}
          onDone={close}
          onCancel={close}
        />
      </div>
    );
  const editLabel = note ? t.replies.externalNoteEdit : t.replies.externalNoteAdd;
  return (
    <div className="reply-external__tile" data-testid="external-note">
      <div className="reply-external__tile-head">
        <FileTextIcon size={14} />
        <span>{t.replies.externalNoteLabel}</span>
      </div>
      <div className="reply-external__tile-body">
        {note ? (
          <ClampedText testId="external-note-text">
            <Markdown source={note} breaks className="reply-external__note doc-md" />
          </ClampedText>
        ) : (
          <span className="reply-external__empty">{t.replies.externalNoteEmpty}</span>
        )}
        <button
          ref={pencilRef}
          type="button"
          className="card-head__icon-btn reply-external__edit"
          aria-label={editLabel}
          title={editLabel}
          data-testid="external-note-edit"
          onClick={() => {
            pressed.current = true;
            setEditing(true);
          }}
        >
          <PencilIcon size={14} />
        </button>
      </div>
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

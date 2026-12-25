// The parts of an EXTERNAL reply card (one that someone without an account
// answers through a link) that the 請示 page, the inline chat card and the
// task's card share.

import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n";
import type {
  ReplyCard,
  ReplyCardExternalAnswerView,
  ReplyCardExternalPatch,
  ReplyCardExternalWrite,
  ReplyCardRow,
} from "../api/adapter";
import { useIsMobile } from "../hooks/useIsMobile";
import { isImeComposingKey } from "../lib/composerKeys";
import { awaitsExternal } from "../lib/externalCard";
import { cardChangedMeanwhile, NoPublicAddressError } from "../lib/turnReplyCardExternal";
import { AttachmentStrip } from "./AttachmentStrip";
import { ConfirmModal } from "./ConfirmModal";
import { TextWithLinks } from "./Markdown";
import { focusReplyCard } from "./ReplyCardActionPopover";
import { ShareLinkDialog } from "./ShareLinkButton";
import { PencilIcon } from "./icons";
import "./replies.css";
import "./card-head.css"; // .card-head__icon-btn
import "./card-meta.css";
import "./member-detail.css"; // .mp-toggle
import "./reply-card-external.css";

/** The server's limit. */
const WAITING_FOR_MAX_CHARS = 200;

/** What the owner fills in about an external card. `onSubmit` rejecting keeps the
 * window open with the reason, unless the card itself has changed: the host says that. */
function ExternalCardForm({
  testId,
  title,
  hint,
  waitingFor: initial = "",
  asksAttachments = false,
  confirmLabel,
  errorText,
  onSubmit,
  onClose,
}: {
  testId: string;
  title: string;
  hint?: string;
  waitingFor?: string;
  /** Ask whether attachments are allowed, too. */
  asksAttachments?: boolean;
  confirmLabel: string;
  errorText: (e: unknown) => string;
  onSubmit: (write: ReplyCardExternalWrite) => Promise<void>;
  onClose: (submitted: boolean) => void;
}) {
  const { t } = useI18n();
  // On a phone the keyboard would cover the window before it is read.
  const autoFocus = !useIsMobile();
  const [waitingFor, setWaitingFor] = useState(initial);
  const [allowAttachments, setAllowAttachments] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();

  const ready = waitingFor.trim() !== "";

  async function submit() {
    if (busy || !ready) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ waitingFor: waitingFor.trim(), allowAttachments });
      onClose(true);
    } catch (e) {
      if (cardChangedMeanwhile(e)) return onClose(false);
      setError(errorText(e));
      setBusy(false);
    }
  }

  return createPortal(
    <ConfirmModal
      testId={testId}
      title={title}
      body={
        <>
          {hint && <div>{hint}</div>}
          <form
            className="reply-external__form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
            onKeyDown={(e) => {
              // The key belongs to the input method: it neither submits nor closes.
              if ((e.key === "Enter" || e.key === "Escape") && isImeComposingKey(e, false)) e.preventDefault();
            }}
          >
            <div>
              <label className="reply-external__label" htmlFor={inputId}>
                {t.replies.externalWaitingForLabel}
              </label>
              <input
                id={inputId}
                type="text"
                className="reply-external__input"
                value={waitingFor}
                maxLength={WAITING_FOR_MAX_CHARS}
                placeholder={t.replies.externalWaitingForPlaceholder}
                autoComplete="off"
                autoFocus={autoFocus}
                required
                readOnly={busy}
                onChange={(e) => setWaitingFor(e.target.value)}
              />
            </div>
            {asksAttachments && (
              <label className="reply-external__check">
                <input
                  type="checkbox"
                  checked={allowAttachments}
                  disabled={busy}
                  onChange={(e) => setAllowAttachments(e.target.checked)}
                />
                <span>{t.replies.externalAllowAttachments}</span>
              </label>
            )}
          </form>
        </>
      }
      error={error}
      busy={busy}
      confirmDisabled={!ready}
      cancelLabel={t.common.cancel}
      confirmLabel={confirmLabel}
      confirmTestId={`${testId}-btn`}
      onCancel={() => onClose(false)}
      onConfirm={() => void submit()}
    />,
    document.body,
  );
}

/** Asked before a card becomes external. */
export interface MakeExternalWindow {
  cardId: string;
  /** Opened from the long-press menu: the card's own button is not on screen. */
  fromMenu: boolean;
}

export function ReplyCardMakeExternalWindow({
  shown: { cardId, fromMenu },
  onSubmit,
  onClose,
}: {
  shown: MakeExternalWindow;
  onSubmit: (write: ReplyCardExternalWrite) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <ExternalCardForm
      testId="make-external-confirm"
      title={t.replies.makeExternal}
      hint={t.replies.makeExternalBody}
      asksAttachments
      confirmLabel={t.replies.makeExternalApply}
      errorText={(e) =>
        e instanceof NoPublicAddressError ? t.replies.makeExternalNeedsAddress : t.replies.makeExternalError
      }
      onSubmit={onSubmit}
      onClose={(submitted) => {
        onClose();
        // Submitted, the window with the link comes next.
        if (!submitted) focusReplyCard(cardId, fromMenu ? null : "make-external-card");
      }}
    />
  );
}

/** The window with an external card's link: how the owner gets it, after making
 * the card external and any time later. */
export interface ExternalLinkWindow {
  cardId: string;
  link: string;
  /** Whether the person who opens the link can still answer. */
  answerable: boolean;
  /** Opened from the long-press menu: the card's own button is not on screen. */
  fromMenu: boolean;
}

export function ReplyCardExternalLinkWindow({
  shown: { cardId, link, answerable, fromMenu },
  onClose,
}: {
  shown: ExternalLinkWindow;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <ShareLinkDialog
      title={t.replies.externalLink}
      hint={answerable ? t.replies.externalLinkHint : t.replies.externalLinkHintSettled}
      link={link}
      onClose={() => {
        onClose();
        focusReplyCard(cardId, fromMenu ? null : "external-link-card");
      }}
    />
  );
}

/** The settings of an OPEN external card, the first rows of its `.card-meta`. */
export function ReplyCardExternalSettingsRows({
  card,
  onChange,
}: {
  card: Pick<ReplyCardRow, "status" | "external">;
  onChange: (change: ReplyCardExternalPatch) => Promise<void>;
}) {
  if (!card.external) return null;
  return (
    <>
      <WaitingForRow waitingFor={card.external.waitingFor} onChange={onChange} />
      <AllowAttachmentsRow
        allowed={card.external.allowAttachments}
        changeable={awaitsExternal(card)}
        onChange={onChange}
      />
    </>
  );
}

/** 等待外部對象; the pencil opens the window that changes it. */
function WaitingForRow({
  waitingFor,
  onChange,
}: {
  waitingFor: string;
  onChange: (change: ReplyCardExternalPatch) => Promise<void>;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const pencilRef = useRef<HTMLButtonElement>(null);
  return (
    <div className="card-meta__row" data-testid="external-waiting-for">
      <span className="card-meta__label">{t.replies.externalWaitingForLabel}</span>
      <div className="reply-external__waiting-for">
        <TextWithLinks text={waitingFor} />
        <button
          ref={pencilRef}
          type="button"
          className="card-head__icon-btn reply-external__edit"
          aria-label={t.replies.externalSettings}
          title={t.replies.externalSettings}
          aria-haspopup="dialog"
          data-testid="external-settings-edit"
          onClick={() => setEditing(true)}
        >
          <PencilIcon size={14} />
        </button>
      </div>
      {editing && (
        <ExternalCardForm
          testId="external-settings"
          title={t.replies.externalSettings}
          waitingFor={waitingFor}
          confirmLabel={t.replies.externalSettingsSave}
          errorText={() => t.replies.externalSettingsError}
          onSubmit={(write) => onChange({ waitingFor: write.waitingFor })}
          onClose={() => {
            setEditing(false);
            pencilRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}

/** 允許外部附件, saved on the press. `changeable`: nobody outside has answered yet.
 * Not disabled while it saves: that would take the keyboard's focus off it. */
function AllowAttachmentsRow({
  allowed,
  changeable,
  onChange,
}: {
  allowed: boolean;
  changeable: boolean;
  onChange: (change: ReplyCardExternalPatch) => Promise<void>;
}) {
  const { t } = useI18n();
  const labelId = useId();
  const [saving, setSaving] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const on = saving ?? allowed;

  async function toggle() {
    if (saving !== null) return;
    setSaving(!allowed);
    setFailed(false);
    try {
      await onChange({ allowAttachments: !allowed });
    } catch (e) {
      // The host says that the card has changed.
      if (!cardChangedMeanwhile(e)) setFailed(true);
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="card-meta__row" data-testid="external-allow-attachments">
      <span className="card-meta__label" id={labelId}>
        {t.replies.externalAllowAttachments}
      </span>
      <div className="reply-external__allow">
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-labelledby={labelId}
          aria-busy={saving !== null}
          disabled={!changeable}
          className={`mp-toggle reply-external__switch${on ? " mp-toggle--on" : ""}`}
          onClick={() => void toggle()}
        >
          <span className="mp-toggle__knob" />
        </button>
        {failed && (
          <span className="reply-external__allow-error" role="alert">
            {t.replies.externalSettingsError}
          </span>
        )}
      </div>
    </div>
  );
}

/** 🔴 The owner ruled that it says 外部回覆 only, never who answered: nobody
 * checks who opened the link. 🔴 The person's text is untrusted: it is drawn here
 * as plain text, never through Markdown or mentions. Their files offer no comments,
 * which would send a passage of them to the member as the owner's words. */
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
    <>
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
      <AttachmentStrip
        attachments={answer.attachments}
        className="reply-card__answer-atts"
        imageClassName="reply-card__answer-image chat__msg-image--clickable"
      />
    </>
  );
}

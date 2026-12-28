// The parts of an EXTERNAL reply card (one that someone without an account
// answers through a link) that the 請示 page, the inline chat card and the
// task's card share.

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n";
import { api } from "../api";
import type {
  ReplyCard,
  ReplyCardExternalAnswerView,
  ReplyCardExternalPatch,
  ReplyCardExternalWrite,
  ReplyCardRow,
} from "../api/adapter";
import { useIsMobile } from "../hooks/useIsMobile";
import { isImeComposingKey } from "../lib/composerKeys";
import { cardChangedMeanwhile, NoPublicAddressError } from "../lib/turnReplyCardExternal";
import { AttachmentStrip } from "./AttachmentStrip";
import { ConfirmModal } from "./ConfirmModal";
import { TextWithLinks } from "./Markdown";
import { InlineEdit } from "./InlineEdit";
import { focusReplyCard } from "./ReplyCardActionPopover";
import { ShareLinkDialog } from "./ShareLinkButton";
import { EyeIcon, EyeOffIcon, PencilIcon } from "./icons";
import "./office.css"; // .chat__input
import "./replies.css";
import "./card-head.css"; // .card-head__icon-btn
import "./card-meta.css";
import "./member-detail.css"; // .mp-toggle
import "./reply-card-external.css";

/** The server's limit. */
const WAITING_FOR_MAX_CHARS = 200;

/** The switch of 允許外部附件, in the window as on the card. */
function AllowSwitch({
  on,
  labelledBy,
  busy,
  disabled,
  onToggle,
}: {
  on: boolean;
  labelledBy: string;
  busy?: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-labelledby={labelledBy}
      aria-busy={busy}
      disabled={disabled}
      className={`mp-toggle reply-external__switch${on ? " mp-toggle--on" : ""}`}
      onClick={onToggle}
    >
      <span className="mp-toggle__knob" />
    </button>
  );
}

/** Asked before a card becomes external. */
export interface MakeExternalWindow {
  cardId: string;
  /** Opened from the long-press menu: the card's own button is not on screen. */
  fromMenu: boolean;
}

/** `onSubmit` rejecting keeps the window open with the reason, unless the card itself
 * has changed: the host says that. */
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
  // On a phone the keyboard would cover the window before it is read.
  const autoFocus = !useIsMobile();
  const [waitingFor, setWaitingFor] = useState("");
  const [allowAttachments, setAllowAttachments] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();
  const allowId = useId();

  const ready = waitingFor.trim() !== "";

  function cancel() {
    onClose();
    focusReplyCard(cardId, fromMenu ? null : "make-external-card");
  }

  async function submit() {
    if (busy || !ready) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ waitingFor: waitingFor.trim(), allowAttachments });
      // The window with the link comes next.
      onClose();
    } catch (e) {
      if (cardChangedMeanwhile(e)) return cancel();
      setError(e instanceof NoPublicAddressError ? t.replies.makeExternalNeedsAddress : t.replies.makeExternalError);
      setBusy(false);
    }
  }

  return createPortal(
    <ConfirmModal
      testId="make-external-confirm"
      title={t.replies.makeExternal}
      body={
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
          <label className="reply-external__label" htmlFor={inputId}>
            {t.replies.externalWaitingForLabel}
          </label>
          <input
            id={inputId}
            type="text"
            className="chat__input reply-external__input"
            value={waitingFor}
            maxLength={WAITING_FOR_MAX_CHARS}
            placeholder={t.replies.externalWaitingForPlaceholder}
            autoComplete="off"
            autoFocus={autoFocus}
            required
            readOnly={busy}
            onChange={(e) => setWaitingFor(e.target.value)}
          />
          <span className="reply-external__label" id={allowId}>
            {t.replies.externalAllowAttachments}
          </span>
          <AllowSwitch
            on={allowAttachments}
            labelledBy={allowId}
            disabled={busy}
            onToggle={() => setAllowAttachments((on) => !on)}
          />
        </form>
      }
      error={error}
      busy={busy}
      confirmDisabled={!ready}
      cancelLabel={t.common.cancel}
      confirmLabel={t.replies.makeExternalApply}
      confirmTestId="make-external-confirm-btn"
      onCancel={cancel}
      onConfirm={() => void submit()}
    />,
    document.body,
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
        changeable={card.status === "waiting"}
        onChange={onChange}
      />
    </>
  );
}

/** 等待外部對象; the pencil turns its text into a field. The pencil is drawn here and
 * not by `InlineEdit`, so that it follows the last word of a text that wraps. */
function WaitingForRow({
  waitingFor,
  onChange,
}: {
  waitingFor: string;
  onChange: (change: ReplyCardExternalPatch) => Promise<void>;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [failed, setFailed] = useState(false);
  const pencilRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  // The pencil is gone while the field is open. A slow save closes the field when the
  // owner may already be typing elsewhere: the focus stays there.
  useEffect(() => {
    const elsewhere = document.activeElement && document.activeElement !== document.body;
    if (wasEditing.current && !editing && !elsewhere) pencilRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  async function save(next: string) {
    setFailed(false);
    try {
      await onChange({ waitingFor: next });
      return true;
    } catch (e) {
      // The host says that the card has changed.
      if (cardChangedMeanwhile(e)) return true;
      setFailed(true);
      return false;
    }
  }

  return (
    <div className="card-meta__row" data-testid="external-waiting-for">
      <span className="card-meta__label">{t.replies.externalWaitingForLabel}</span>
      {editing ? (
        <div className="reply-external__editing">
          <InlineEdit
            className="reply-external__field"
            value={waitingFor}
            maxLength={WAITING_FOR_MAX_CHARS}
            placeholder={t.replies.externalWaitingForPlaceholder}
            ariaLabel={t.replies.externalWaitingForLabel}
            openOnMount
            onCommit={save}
            onClose={() => setEditing(false)}
          />
          {failed && (
            <span className="reply-external__error" role="alert">
              {t.replies.externalSettingsError}
            </span>
          )}
        </div>
      ) : (
        <div className="reply-external__waiting-for">
          <TextWithLinks text={waitingFor} />
          <button
            ref={pencilRef}
            type="button"
            className="card-head__icon-btn reply-external__edit"
            aria-label={t.replies.externalWaitingForEdit}
            data-hint={t.replies.externalWaitingForEdit}
            data-testid="external-waiting-for-edit"
            // An Enter held down in the box ends up here once the box is closed.
            onKeyDown={(e) => {
              if (e.key === "Enter" && e.repeat) e.preventDefault();
            }}
            onClick={() => {
              setFailed(false);
              setEditing(true);
            }}
          >
            <PencilIcon size={14} />
          </button>
        </div>
      )}
    </div>
  );
}

/** 允許外部附件, saved on the press. `changeable`: the card is not settled yet, so
 * the person outside can still answer or change the answer.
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
        <AllowSwitch
          on={on}
          labelledBy={labelId}
          busy={saving !== null}
          disabled={!changeable}
          onToggle={() => void toggle()}
        />
        {failed && (
          <span className="reply-external__error" role="alert">
            {t.replies.externalSettingsError}
          </span>
        )}
      </div>
    </div>
  );
}

/** Always this many, so that the mask says nothing about the value's length. */
const SECRET_MASK = "•".repeat(12);

/** The secret the outside person provided, masked until the owner presses the eye.
 *
 * 🔴 The value lives in this component's state and nowhere else: no draft, no
 * store, no log, no attribute. Unmounting is what forgets it, so the host mounts
 * this only while the card is under review and gives every answer its own `key`. */
function ExternalSecretValue({ cardId }: { cardId: string }) {
  const { t } = useI18n();
  const [value, setValue] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = value !== null;
  const label = shown ? t.secrets.hideValue : t.secrets.showValue;

  async function toggle() {
    if (loading) return;
    if (shown) return setValue(null);
    setLoading(true);
    setError(null);
    try {
      setValue(await api.revealExternalSecret(cardId));
    } catch (e) {
      setError(cardChangedMeanwhile(e) ? t.replies.externalStale : t.replies.secretRevealError);
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      {/* Reading or scrolling the value must not fold the card. */}
      <span className="reply-external__secret" onClick={(e) => e.stopPropagation()}>
        {shown ? (
          <span className="reply-external__secret-value" data-testid="external-secret-value">
            {value}
          </span>
        ) : (
          <span className="reply-external__secret-mask" data-testid="external-secret-mask" aria-hidden="true">
            {SECRET_MASK}
          </span>
        )}
        <button
          type="button"
          className="card-head__icon-btn"
          data-testid="external-secret-toggle"
          aria-label={label}
          aria-pressed={shown}
          aria-busy={loading}
          data-hint={label}
          onClick={() => void toggle()}
        >
          {shown ? <EyeIcon size={16} /> : <EyeOffIcon size={16} />}
        </button>
      </span>
      {error && (
        <span className="reply-external__error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}

/** 🔴 The owner ruled that it says 外部回覆 only, never who answered: nobody
 * checks who opened the link. 🔴 The person's text is untrusted: it is drawn here
 * as plain text, never through Markdown or mentions. Their files offer no comments,
 * which would send a passage of them to the member as the owner's words. */
export function ExternalAnswerRow({
  card,
  answer,
  underReview = false,
}: {
  card: Pick<ReplyCard, "id" | "options" | "external">;
  answer: ReplyCardExternalAnswerView;
  /** 🔴 Owner ruling: the owner may look at a provided secret only until deciding on it. */
  underReview?: boolean;
}) {
  const { t } = useI18n();
  const picked = answer.optionIdxs ?? [];
  const showsSecret = answer.secretProvided && underReview;
  return (
    <>
      <div
        className={`reply-card__answer${showsSecret ? " reply-external__answer--secret" : ""}`}
        data-testid="external-answer"
      >
        <span className="reply-tag reply-tag--pick">{t.replies.externalAnswerTag}</span>
        {answer.secretProvided && (
          <span className="reply-tag reply-tag--answered">{t.replies.secretProvidedTag}</span>
        )}
        {showsSecret && (
          <ExternalSecretValue key={`${card.id} ${card.external?.answeredTs}`} cardId={card.id} />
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

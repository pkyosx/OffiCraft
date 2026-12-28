import { forwardRef, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n";
import { fitAvatarFile } from "../lib/avatarFit";
import {
  AVATAR_MIME_WHITELIST,
  AVATAR_STATES,
  type AvatarKind,
  type AvatarState,
} from "../lib/themeBundle";
import type { MemberAvatarStateUrls } from "../types";
import { useEscapeLayer } from "../lib/useEscapeLayer";
import { Avatar } from "./Avatar";
import { CloseIcon } from "./icons";
import "./card-head.css";
import "./confirm-modal.css";
import "./member-detail.css";

const SLOT_SIZE = 52;

interface AvatarEditorProps {
  kind: AvatarKind;
  /** The personal default image. */
  src?: string;
  stateSrcs?: MemberAvatarStateUrls;
  /** `state` undefined = the default image. */
  onUpload: (file: File, state?: AvatarState) => Promise<void>;
  onRemove: (state?: AvatarState) => Promise<void>;
  defaultOnly?: boolean;
}

function AvatarSlot({
  label,
  hint,
  picture,
  filled,
  onUpload,
  onRemove,
}: {
  label: string;
  hint: string;
  picture: React.ReactNode;
  filled: boolean;
  onUpload: (file: File) => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const { t } = useI18n();
  const labelId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadButtonRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function choose(file?: File) {
    if (!file) return;
    setError("");
    setBusy(true);
    try {
      const fitted = await fitAvatarFile(file);
      if (fitted.kind === "unsupported") {
        setError(t.mp.avatarTypeError);
        return;
      }
      if (fitted.kind === "tooLarge") {
        setError(t.mp.avatarTooLarge);
        return;
      }
      await onUpload(fitted.file);
    } catch {
      setError(t.mp.avatarSaveError);
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function remove() {
    setError("");
    setBusy(true);
    try {
      await onRemove();
    } catch {
      setError(t.mp.avatarSaveError);
    } finally {
      setBusy(false);
      // Removing the image unmounts the focused remove button; focus goes back
      // to this slot's upload button once it is enabled again (browsers ignore
      // focus() on a disabled button).
      window.setTimeout(() => uploadButtonRef.current?.focus(), 0);
    }
  }

  return (
    <div className="avatar-editor__slot" role="group" aria-labelledby={labelId}>
      <span className="avatar-editor__label" id={labelId}>
        {label}
      </span>
      {picture}
      {hint ? <span className="avatar-editor__hint">{hint}</span> : null}
      <div className="avatar-editor__actions">
        <input
          ref={inputRef}
          className="avatar-editor__input"
          type="file"
          accept={AVATAR_MIME_WHITELIST.join(",")}
          aria-label={t.mp.avatarUpload}
          tabIndex={-1}
          disabled={busy}
          onChange={(event) => void choose(event.target.files?.[0])}
        />
        <button
          ref={uploadButtonRef}
          type="button"
          className="avatar-editor__button"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
        >
          {busy ? t.mp.avatarBusy : filled ? t.mp.avatarSlotReplace : t.mp.avatarSlotUpload}
        </button>
        {filled ? (
          <button
            type="button"
            className="avatar-editor__button avatar-editor__button--remove"
            disabled={busy}
            onClick={() => void remove()}
          >
            {t.mp.avatarSlotRemove}
          </button>
        ) : null}
        {error ? (
          <span className="avatar-editor__error" role="alert">
            {error}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** Owner-only editor for one avatar's personal images: the default one and,
 * unless `defaultOnly`, one per activity state. */
export function AvatarEditor({ kind, src, stateSrcs, onUpload, onRemove, defaultOnly }: AvatarEditorProps) {
  const { t } = useI18n();
  return (
    <div className={`avatar-editor${defaultOnly ? " avatar-editor--single" : ""}`} data-testid="avatar-editor">
      <AvatarSlot
        label={t.mp.avatarSlotDefault}
        hint={src ? "" : t.mp.avatarSlotThemeHint}
        picture={<Avatar size={SLOT_SIZE} kind={kind} src={src} />}
        filled={!!src}
        onUpload={(file) => onUpload(file)}
        onRemove={() => onRemove()}
      />
      {defaultOnly ? null : AVATAR_STATES.map((state) => {
        const url = stateSrcs?.[state];
        return (
          <AvatarSlot
            key={state}
            label={t.activity.state[state]}
            hint={url ? "" : t.mp.avatarSlotDefaultHint}
            picture={
              url ? (
                <Avatar size={SLOT_SIZE} kind={kind} src={url} />
              ) : (
                <span
                  className="avatar-editor__empty"
                  style={{ width: SLOT_SIZE, height: SLOT_SIZE }}
                  aria-hidden="true"
                />
              )
            }
            filled={!!url}
            onUpload={(file) => onUpload(file, state)}
            onRemove={() => onRemove(state)}
          />
        );
      })}
    </div>
  );
}

export function AvatarSettingsDialog({
  returnFocusTo,
  onClose,
  ...editor
}: AvatarEditorProps & {
  returnFocusTo: HTMLElement | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const rootRef = useRef<HTMLDivElement>(null);
  const downOnBackdrop = useRef(false);
  const titleId = useId();
  useEscapeLayer(onClose, rootRef);

  useEffect(() => {
    rootRef.current?.focus();
    return () => {
      if (returnFocusTo?.isConnected) returnFocusTo.focus();
    };
  }, []);

  // Same backdrop rule as ConfirmModal: only a press that starts and ends on
  // the scrim closes, so a drag out of the box does not.
  return createPortal(
    <div
      ref={rootRef}
      className="confirm-modal avatar-settings"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-testid="avatar-settings-dialog"
      onPointerDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget;
      }}
      onPointerUp={(e) => {
        if (e.target !== e.currentTarget) downOnBackdrop.current = false;
      }}
      onClick={(e) => {
        const fromBackdrop = downOnBackdrop.current;
        downOnBackdrop.current = false;
        if (fromBackdrop && e.target === e.currentTarget) onClose();
      }}
    >
      <div className="confirm-modal__box avatar-settings__box">
        <div className="avatar-settings__head">
          <h2 id={titleId} className="avatar-settings__title">
            {t.mp.avatarsTitle}
          </h2>
          <button
            type="button"
            className="card-head__icon-btn"
            aria-label={t.mp.avatarsClose}
            data-hint={t.mp.avatarsClose}
            onClick={onClose}
          >
            <CloseIcon size={15} />
          </button>
        </div>
        <AvatarEditor {...editor} />
      </div>
    </div>,
    document.body,
  );
}

/** The 設定頭像 button wrapping an identity avatar. `expanded` is left out
 * where the button unmounts as its dialog opens. */
export const AvatarSettingsOpenButton = forwardRef<
  HTMLButtonElement,
  { expanded?: boolean; onOpen: () => void; children: ReactNode }
>(function AvatarSettingsOpenButton({ expanded, onOpen, children }, ref) {
  const { t } = useI18n();
  return (
    <button
      ref={ref}
      type="button"
      className="avatar-settings__open"
      aria-label={t.mp.avatarsOpen}
      data-hint={t.mp.avatarsOpen}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      data-testid="avatar-settings-open"
      onClick={onOpen}
    >
      {children}
    </button>
  );
});

/** The identity avatar opens the avatar editor in a dialog. */
export function AvatarSettingsButton({ children, ...editor }: AvatarEditorProps & { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <AvatarSettingsOpenButton ref={buttonRef} expanded={open} onOpen={() => setOpen(true)}>
        {children}
      </AvatarSettingsOpenButton>
      {open ? (
        <AvatarSettingsDialog
          {...editor}
          returnFocusTo={buttonRef.current}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

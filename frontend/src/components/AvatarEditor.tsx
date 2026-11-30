import { useId, useRef, useState } from "react";
import { useI18n } from "../i18n";
import {
  AVATAR_MIME_WHITELIST,
  AVATAR_STATES,
  MAX_AVATAR_BYTES,
  type AvatarKind,
  type AvatarState,
} from "../lib/themeBundle";
import type { MemberAvatarStateUrls } from "../types";
import { Avatar } from "./Avatar";
import "./member-detail.css";

const AVATAR_MIMES = new Set<string>(AVATAR_MIME_WHITELIST);
const SLOT_SIZE = 52;

interface AvatarEditorProps {
  kind: AvatarKind;
  /** The personal default image. */
  src?: string;
  stateSrcs?: MemberAvatarStateUrls;
  /** `state` undefined = the default image. */
  onUpload: (file: File, state?: AvatarState) => Promise<void>;
  onRemove: (state?: AvatarState) => Promise<void>;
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
    if (!AVATAR_MIMES.has(file.type)) {
      setError(t.mp.avatarTypeError);
      return;
    }
    if (file.size > MAX_AVATAR_BYTES) {
      setError(t.mp.avatarTooLarge);
      return;
    }
    setBusy(true);
    try {
      await onUpload(file);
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

/** Owner-only editor for one stable member id's personal images: the default
 * one and one per activity state. */
export function AvatarEditor({ kind, src, stateSrcs, onUpload, onRemove }: AvatarEditorProps) {
  const { t } = useI18n();
  return (
    <div className="avatar-editor" data-testid="avatar-editor">
      <AvatarSlot
        label={t.mp.avatarSlotDefault}
        hint={src ? "" : t.mp.avatarSlotThemeHint}
        picture={<Avatar size={SLOT_SIZE} kind={kind} src={src} />}
        filled={!!src}
        onUpload={(file) => onUpload(file)}
        onRemove={() => onRemove()}
      />
      {AVATAR_STATES.map((state) => {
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

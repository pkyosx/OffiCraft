import { useRef, useState, type KeyboardEvent } from "react";
import { useI18n } from "../i18n";
import { CheckIcon, CloseIcon, PencilIcon } from "./icons";
import "./inline-edit.css";

interface InlineEditProps {
  /** Current committed value (always shown fresh in the display state). */
  value: string;
  /** Shown instead of `value` while not editing; the field still starts from `value`. */
  displayValue?: string;
  /** Called only for a real, non-empty change (trimmed !== value). A promise
   * keeps the field open, holding what was typed, and it stays open if the
   * promise resolves false or rejects. */
  onCommit: (next: string) => void | Promise<boolean>;
  placeholder?: string;
  /** aria-label / tooltip for the pencil (edit) affordance + input. */
  ariaLabel?: string;
  /** Extra class on the wrapper. */
  className?: string;
  /** Class for the read-only value span (e.g. profile-dd__name). */
  displayClassName?: string;
  /** Mount already editing, for a host with its own way in (a menu item).
   * The pencil is still drawn once the field closes, so such a host unmounts
   * the editor on `onClose`. */
  openOnMount?: boolean;
  /** The field closed, by apply or cancel. */
  onClose?: () => void;
  maxLength?: number;
}

/**
 * Reusable inline text editor: click the pencil to edit, then ✓ / Enter to
 * apply or ✗ / Escape to cancel.
 *
 * Race safety — "✗ always cancels, ✓ always applies, blur never swallows a
 * click": the ✓/✗ buttons use `onMouseDown` (which fires BEFORE the input's
 * blur) with `preventDefault()` to keep focus on the input, and the input has
 * NO onBlur handler at all — so a blur can never auto-commit and eat the
 * pending click. Clicking outside simply leaves the editor open (no data loss).
 * A press with no mouse behind it (keyboard, screen reader) sends only a click,
 * with `detail` 0.
 */
export function InlineEdit({
  value,
  displayValue = value,
  onCommit,
  placeholder,
  ariaLabel,
  className,
  displayClassName,
  openOnMount = false,
  onClose,
  maxLength,
}: InlineEditProps) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(openOnMount);
  const [draft, setDraft] = useState(value);
  // IME composition guard — an Enter that confirms a CJK candidate must NOT
  // commit the edit. Ref (not state) so the keydown handler reads the live value
  // with no stale-closure lag.
  const isComposingRef = useRef(false);
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);

  function startEdit() {
    setDraft(value);
    setEditing(true);
  }

  async function commit() {
    if (savingRef.current) return;
    const next = draft.trim();
    // Empty or unchanged → treat as cancel (no onCommit, restore + close).
    if (!next || next === value) {
      cancel();
      return;
    }
    const pending = onCommit(next);
    if (pending) {
      savingRef.current = true;
      setSaving(true);
      let saved: boolean;
      try {
        saved = await pending;
      } catch {
        saved = false;
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
      if (saved === false) return;
    }
    setEditing(false);
    onClose?.();
  }

  function cancel() {
    if (savingRef.current) return;
    setDraft(value);
    setEditing(false);
    onClose?.();
  }

  function cancelOnEscape(e: KeyboardEvent) {
    if (e.key !== "Escape") return;
    // This Esc is spent HERE: preventDefault stops the shared
    // dispatcher (lib/escapeLayers.ts) from ALSO closing the surface
    // this field sits in.
    e.preventDefault();
    cancel();
  }

  if (!editing) {
    return (
      <span className={`inline-edit${className ? ` ${className}` : ""}`}>
        <span className={displayClassName}>{displayValue}</span>
        <button
          type="button"
          className="inline-edit__iconbtn"
          aria-label={ariaLabel}
          data-hint={ariaLabel}
          onClick={startEdit}
        >
          <PencilIcon size={14} />
        </button>
      </span>
    );
  }

  return (
    <span
      className={`inline-edit inline-edit--editing${
        className ? ` ${className}` : ""
      }`}
    >
      <input
        className="inline-edit__input"
        value={draft}
        autoFocus
        maxLength={maxLength}
        readOnly={saving}
        placeholder={placeholder}
        aria-label={ariaLabel}
        onChange={(e) => setDraft(e.target.value)}
        onCompositionStart={() => {
          isComposingRef.current = true;
        }}
        onCompositionEnd={(e) => {
          isComposingRef.current = false;
          setDraft(e.currentTarget.value);
        }}
        onKeyDown={(e) => {
          // Composition gate FIRST: an Enter confirming an IME candidate must
          // never commit the edit (nor Escape-cancel mid-compose).
          if (
            e.nativeEvent.isComposing ||
            e.keyCode === 229 ||
            isComposingRef.current
          ) {
            return;
          }
          if (e.key === "Enter") {
            // Closing may move the focus to a button at once, which would take the
            // rest of this key press as its own.
            e.preventDefault();
            void commit();
          }
          cancelOnEscape(e);
        }}
      />
      <button
        type="button"
        className="inline-edit__iconbtn inline-edit__iconbtn--apply"
        aria-label={t.common.apply}
        data-hint={t.common.apply}
        onMouseDown={(e) => {
          e.preventDefault();
          void commit();
        }}
        onClick={(e) => {
          if (e.detail === 0) void commit();
        }}
        onKeyDown={cancelOnEscape}
      >
        <CheckIcon size={14} />
      </button>
      <button
        type="button"
        className="inline-edit__iconbtn inline-edit__iconbtn--cancel"
        aria-label={t.common.cancel}
        data-hint={t.common.cancel}
        onMouseDown={(e) => {
          e.preventDefault();
          cancel();
        }}
        onClick={(e) => {
          if (e.detail === 0) cancel();
        }}
        onKeyDown={cancelOnEscape}
      >
        <CloseIcon size={14} />
      </button>
    </span>
  );
}

import { useId, useRef, type ReactNode } from "react";
import "./confirm-modal.css";
import { useEscapeLayer } from "../lib/useEscapeLayer";

/**
 * Minimal reusable centered confirm modal (overlay + card), dark-themed to
 * match the existing dialog language (mon-confirm / machine-picker) without
 * coupling to their page-scoped stylesheets. No third-party lib.
 *
 * Behavior contract:
 *   - Esc or the cancel button closes (both are ignored while `busy` — a
 *     committed action must not lose its pending state mid-flight).
 *   - With `dismissOnBackdrop`, a tap on the scrim closes too, under the same
 *     busy rule. Only a press that starts AND ends on the scrim counts: a drag
 *     between the box and the scrim, either way, leaves the modal open.
 *   - The confirm button runs the caller's action; the caller decides whether
 *     to close (success) or surface `error` and keep the modal open.
 */
export function ConfirmModal({
  title,
  body,
  error,
  cancelLabel,
  confirmLabel,
  busy = false,
  confirmDisabled = false,
  danger = false,
  dismissOnBackdrop = false,
  onCancel,
  onConfirm,
  testId,
  confirmTestId,
}: {
  title?: string;
  body?: ReactNode;
  /** Honest inline failure line; the modal stays open so the user can retry. */
  error?: string | null;
  cancelLabel: string;
  confirmLabel: string;
  busy?: boolean;
  confirmDisabled?: boolean;
  /** Red-accented confirm for destructive actions. */
  danger?: boolean;
  dismissOnBackdrop?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  testId?: string;
  confirmTestId?: string;
}) {
  // Esc cancels — and while the confirm is in flight the modal SWALLOWS it
  // rather than letting it fall through to whatever is underneath: a busy modal
  // is still the top layer, it just has nothing to do with the key yet.
  const rootRef = useRef<HTMLDivElement>(null);
  useEscapeLayer(() => {
    if (!busy) onCancel();
  }, rootRef);
  const downOnBackdrop = useRef(false);
  const titleId = useId();

  return (
    <div
      ref={rootRef}
      className="confirm-modal"
      data-testid={testId}
      role="dialog"
      aria-modal="true"
      aria-labelledby={title ? titleId : undefined}
      onPointerDown={
        dismissOnBackdrop
          ? (e) => {
              downOnBackdrop.current = e.target === e.currentTarget;
            }
          : undefined
      }
      onPointerUp={
        dismissOnBackdrop
          ? (e) => {
              if (e.target !== e.currentTarget) downOnBackdrop.current = false;
            }
          : undefined
      }
      onClick={
        dismissOnBackdrop
          ? (e) => {
              const fromBackdrop = downOnBackdrop.current;
              downOnBackdrop.current = false;
              if (fromBackdrop && e.target === e.currentTarget && !busy) onCancel();
            }
          : undefined
      }
    >
      <div
        className={`confirm-modal__box${danger ? " confirm-modal__box--danger" : ""}`}
      >
        {title && (
          <h2 id={titleId} className="confirm-modal__title">
            {title}
          </h2>
        )}
        {body != null && <div className="confirm-modal__body">{body}</div>}
        {error && <div className="confirm-modal__error">{error}</div>}
        <div className="confirm-modal__actions">
          <button
            type="button"
            className="confirm-modal__btn"
            disabled={busy}
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`confirm-modal__btn${danger ? " confirm-modal__btn--danger" : " confirm-modal__btn--accent"}`}
            data-testid={confirmTestId}
            disabled={busy || confirmDisabled}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

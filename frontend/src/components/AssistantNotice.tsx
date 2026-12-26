import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n";
import { useEscapeLayer } from "../lib/useEscapeLayer";
import "./confirm-modal.css";
import "./assistant-notice.css";

/** What pressing a button that hands work to the assistant did. It stays until
 * the reader closes it. `text` is one of the assistantAsk* messages, so every
 * such button says it the same way. */
export function AssistantNotice({ text, onClose }: { text: string; onClose: () => void }) {
  const { t } = useI18n();
  const textId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEscapeLayer(onClose, rootRef);
  useEffect(() => {
    const before = document.activeElement;
    closeRef.current?.focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);
  return createPortal(
    <div
      ref={rootRef}
      className="confirm-modal assistant-notice"
      role="dialog"
      aria-modal="true"
      aria-labelledby={textId}
      data-testid="assistant-notice"
      // A menu this was opened from closes on a press outside itself, which a
      // press here is; it listens on the document.
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="confirm-modal__box">
        <div id={textId} className="confirm-modal__body" data-testid="assistant-notice-text">
          {text}
        </div>
        <div className="confirm-modal__actions">
          <button
            ref={closeRef}
            type="button"
            className="confirm-modal__btn confirm-modal__btn--accent"
            data-testid="assistant-notice-close"
            onClick={onClose}
          >
            {t.assistantAsk.close}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

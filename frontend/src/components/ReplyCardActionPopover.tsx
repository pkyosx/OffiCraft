// The menu behind one of a reply card's action buttons: a popover beside the
// button on a desktop, a bottom sheet on a phone — and always a sheet when the
// card's long-press menu opened it, since the trigger is out of sight there. It
// is portaled, so its clicks still bubble to the card through the React tree;
// `role="dialog"` is what the card's toggle filter skips.

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n";
import { useIsMobile } from "../hooks/useIsMobile";
import { useEscapeLayer } from "../lib/useEscapeLayer";
import "./replies.css";
import "./card-head.css";

const EDGE = 8;

/** Focus goes back to a card, or to the button of its head with this test id. On a
 * touch-only screen that must be the card: focusing one of the head's hidden
 * buttons from a key would reveal them all. */
export function focusReplyCard(cardId: string, buttonTestId: string | null): void {
  const card = `[data-reply-card-id="${cardId}"]`;
  const button = buttonTestId && document.querySelector<HTMLElement>(`${card} [data-testid="${buttonTestId}"]`);
  (button || document.querySelector<HTMLElement>(`${card}[tabindex], ${card} > button`))?.focus({
    preventScroll: true,
  });
}

export function ReplyCardActionPopover({
  name,
  cardId,
  label,
  title = label,
  icon,
  openRequested = false,
  onClose,
  children,
}: {
  /** Prefix of the test ids. */
  name: string;
  cardId: string;
  label: string;
  title?: string;
  icon: ReactNode;
  /** Opens the menu as a sheet without its trigger (the long-press menu). A
   * one-render pulse: it opens on the render it turns true. */
  openRequested?: boolean;
  onClose?: () => void;
  children: (close: () => void, requested: boolean) => ReactNode;
}) {
  const { t } = useI18n();
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [requested, setRequested] = useState(false);
  const sheet = mobile || requested;
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  function close(refocus: boolean) {
    setOpen(false);
    setPos(null);
    onClose?.();
    // A requested open has no visible trigger to return to.
    if (requested) focusReplyCard(cardId, null);
    else if (refocus) triggerRef.current?.focus();
    setRequested(false);
  }

  useEffect(() => {
    if (!openRequested) return;
    setRequested(true);
    setOpen(true);
  }, [openRequested]);

  useEscapeLayer(() => close(true), menuRef, open);

  useLayoutEffect(() => {
    if (!open || sheet) return;
    const anchor = triggerRef.current?.getBoundingClientRect();
    const box = menuRef.current?.getBoundingClientRect();
    if (!anchor || !box) return;
    const left = Math.min(
      Math.max(EDGE, anchor.right - box.width),
      window.innerWidth - EDGE - box.width
    );
    const below = anchor.bottom + 4;
    const top =
      below + box.height <= window.innerHeight - EDGE
        ? below
        : Math.max(EDGE, anchor.top - 4 - box.height);
    setPos({ left, top });
  }, [open, sheet]);

  useLayoutEffect(() => {
    // A sheet's backdrop covers everything and closes the sheet itself.
    if (!open || sheet) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      close(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open, sheet]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="card-head__icon-btn"
        data-testid={`${name}-card`}
        aria-label={label}
        data-hint={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close(false) : setOpen(true))}
      >
        {icon}
      </button>
      {open &&
        createPortal(
          sheet ? (
            <div
              className="reply-action-pop__backdrop"
              data-testid={`${name}-backdrop`}
              onClick={(e) => {
                // The tap must not reach the card underneath through the React tree.
                e.stopPropagation();
                if (e.target === e.currentTarget) close(false);
              }}
            >
              <div
                ref={menuRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                className="reply-action-pop reply-action-pop--sheet"
                data-testid={`${name}-menu-${cardId}`}
              >
                <div className="reply-action-pop__head">
                  <div id={titleId} className="reply-action-pop__title">
                    {title}
                  </div>
                  <button
                    type="button"
                    className="reply-card__jump"
                    data-testid={`${name}-close`}
                    onClick={() => close(true)}
                  >
                    {t.common.cancel}
                  </button>
                </div>
                {children(() => close(false), requested)}
              </div>
            </div>
          ) : (
            <div
              ref={menuRef}
              role="dialog"
              aria-labelledby={titleId}
              className="reply-action-pop reply-action-pop--anchored"
              data-testid={`${name}-menu-${cardId}`}
              style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: 0 }}
            >
              <div id={titleId} className="reply-action-pop__title">
                {title}
              </div>
              {children(() => close(false), requested)}
            </div>
          ),
          document.body
        )}
    </>
  );
}

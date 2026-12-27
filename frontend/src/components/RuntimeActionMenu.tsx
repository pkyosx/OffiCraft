import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { useEscapeLayer } from "../lib/useEscapeLayer";
import { ChevronDownIcon } from "./icons";
import { InstantHint, isInHint } from "./InstantHint";
import "./runtime-login.css";

/* The menu overlaps the trigger's border by one pixel so the two read as one
 * attached control with a single hairline between them. */
const OVERLAP = 1;
const GAP = 4;
const EDGE = 8;
const ITEM = "[role='menuitem']";
const MODAL = "[aria-modal='true']";

export interface RuntimeActionItem {
  key: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  /** Why the item is disabled, shown as an InstantHint on hover, focus or a
   * tap. */
  disabledReason?: string;
  danger?: boolean;
  /** Overrides the default `${testIdPrefix}-menu-${key}`. */
  testId?: string;
}

/** A machine row's value made into the trigger of its action menu: a runtime's
 * version and chips, or the machine's name. `children` sit inside a quiet pill
 * with a chevron; given as a function, they place the chevron themselves.
 * `label` is the trigger's accessible name and must contain the visible text and say what the menu is for, since the text alone does not
 * say which column it is in. The popup is portalled to <body> with fixed positioning (the
 * InstantHint pattern): the machine table sits in an `overflow: auto` wrapper
 * that clips anything rendered in place, and a one-row table leaves no room
 * below.
 *
 * `buttonClassName` makes the trigger a standalone button with that class
 * instead of the quiet pill; its menu is then a separate card a few pixels
 * below, aligned to the button's right edge, for a button at the right end of
 * a toolbar. `alignEnd` gives the quiet pill's menu the same right edge, for a
 * trigger at the right end of its row. */
export function RuntimeActionMenu({
  label,
  items,
  testIdPrefix,
  buttonClassName,
  alignEnd = false,
  children,
}: {
  label: string;
  items: RuntimeActionItem[];
  testIdPrefix: string;
  buttonClassName?: string;
  alignEnd?: boolean;
  children: ReactNode | ((chevron: ReactNode) => ReactNode);
}) {
  const detached = buttonClassName !== undefined;
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<CSSProperties | null>(null);
  const [placement, setPlacement] = useState<"below" | "above">("below");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  };
  useEscapeLayer(() => close(true), popRef, open);

  // Focus goes back to the trigger as soon as an item is chosen. When the
  // action opened a dialog, focus goes back there again once that dialog is
  // gone, unless something else on the page holds it by then: closing a dialog
  // with a click leaves focus nowhere, and a keyboard user would start over
  // from the top of the page.
  const stopWatching = useRef<(() => void) | null>(null);
  useEffect(() => () => stopWatching.current?.(), []);
  const returnFocusAfterDialog = (before: Set<Element>) => {
    stopWatching.current?.();
    const timer = window.setTimeout(() => {
      const opened = Array.from(document.querySelectorAll(MODAL)).find((el) => !before.has(el));
      if (!opened) return;
      const observer = new MutationObserver(() => {
        if (opened.isConnected) return;
        observer.disconnect();
        stopWatching.current = null;
        const at = document.activeElement;
        if (!at || at === document.body) triggerRef.current?.focus();
      });
      observer.observe(document.body, { childList: true, subtree: true });
      stopWatching.current = () => observer.disconnect();
    });
    stopWatching.current = () => window.clearTimeout(timer);
  };

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const trigger = triggerRef.current?.getBoundingClientRect();
    const box = popRef.current?.getBoundingClientRect();
    if (!trigger || !box) return;
    const width = Math.max(box.width, trigger.width);
    const below = detached ? trigger.bottom + GAP : trigger.bottom - OVERLAP;
    const above = detached ? trigger.top - GAP - box.height : trigger.top + OVERLAP - box.height;
    const fitsBelow = below + box.height <= window.innerHeight - EDGE;
    const goBelow = fitsBelow || above < EDGE;
    const maxLeft = Math.max(EDGE, window.innerWidth - EDGE - width);
    const left = Math.min(Math.max(EDGE, detached || alignEnd ? trigger.right - width : trigger.left), maxLeft);
    setPlacement(goBelow ? "below" : "above");
    setPos({ top: goBelow ? below : above, left, minWidth: detached ? width : trigger.width });
  }, [open, detached, alignEnd]);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || popRef.current?.contains(target) || isInHint(target)) return;
      setOpen(false);
    }
    // A fixed popup does not follow its trigger when something scrolls.
    const dismiss = () => setOpen(false);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [open]);

  useEffect(() => {
    if (open && pos) popRef.current?.querySelector<HTMLElement>(ITEM)?.focus();
  }, [open, pos]);

  if (items.length === 0) return <>{typeof children === "function" ? children(null) : children}</>;
  const chevron = (
    <span className="runtime-menu__chevron" aria-hidden="true">
      <ChevronDownIcon size={12} />
    </span>
  );
  return (
    <span className="runtime-menu">
      <button
        ref={triggerRef}
        type="button"
        className={detached ? `runtime-menu__button ${buttonClassName}` : "runtime-menu__trigger"}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-placement={open && pos ? placement : undefined}
        data-testid={`${testIdPrefix}-menu`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" || open) return;
          e.preventDefault();
          setOpen(true);
        }}
      >
        {typeof children === "function" ? (
          children(chevron)
        ) : (
          <>
            {children}
            {chevron}
          </>
        )}
      </button>
      {open &&
        createPortal(
          <div
            ref={popRef}
            className={`runtime-menu__pop${detached ? " runtime-menu__pop--detached" : ""}`}
            role="menu"
            aria-label={label}
            data-placement={placement}
            data-testid={`${testIdPrefix}-menu-pop`}
            style={pos ?? { top: 0, left: 0, visibility: "hidden" }}
            onKeyDown={(e) => {
              if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
              e.preventDefault();
              const all = Array.from(
                popRef.current?.querySelectorAll<HTMLElement>(ITEM) ?? []
              );
              const at = all.indexOf(document.activeElement as HTMLElement);
              const step = e.key === "ArrowDown" ? 1 : -1;
              all[(at + step + all.length) % all.length]?.focus();
            }}
          >
            {items.map((item) => {
              const content = (
                <>
                  {item.icon && (
                    <span className="runtime-menu__icon" aria-hidden="true">
                      {item.icon}
                    </span>
                  )}
                  {item.label}
                </>
              );
              const shared = {
                role: "menuitem",
                className: `runtime-menu__item${item.danger ? " runtime-menu__item--danger" : ""}`,
                "data-testid": item.testId ?? `${testIdPrefix}-menu-${item.key}`,
                "aria-disabled": item.disabled || undefined,
              };
              if (item.disabled && item.disabledReason) {
                return (
                  <InstantHint key={item.key} hint={item.disabledReason} {...shared}>
                    {content}
                  </InstantHint>
                );
              }
              return (
                <button
                  key={item.key}
                  type="button"
                  {...shared}
                  onClick={() => {
                    if (item.disabled) return;
                    const before = new Set(document.querySelectorAll(MODAL));
                    close(true);
                    item.onSelect();
                    returnFocusAfterDialog(before);
                  }}
                >
                  {content}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </span>
  );
}

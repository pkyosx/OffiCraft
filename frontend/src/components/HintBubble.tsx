import { type MouseEventHandler, type RefObject, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import "./instant-hint.css";

const GAP = 6;
const EDGE = 8;

export type AnchorBox = { top: number; bottom: number; left: number };

/** Closes whichever hint is open now. Hover and focus never produce a click, so
 * a click-outside listener alone would leave a pinned hint open beside one the
 * pointer just moved onto. */
let closeOpenHint: (() => void) | null = null;

/** While `open`, this is the one hint on screen: opening it closes any other.
 * A fixed bubble does not follow what it explains, so a resize closes it, and so
 * does a scroll of anything `anchor` is in. `close` and `anchor` must keep their
 * identity across renders. */
export function useOnlyHint(open: boolean, close: () => void, anchor: () => Element | null): void {
  useEffect(() => {
    if (!open) return;
    if (closeOpenHint !== close) closeOpenHint?.();
    closeOpenHint = close;
    const onScroll = ({ target }: Event) => {
      if (target instanceof Node && !target.contains(anchor())) return;
      close();
    };
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    return () => {
      if (closeOpenHint === close) closeOpenHint = null;
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
    };
  }, [open, close, anchor]);
}

/** The bubble of every hint in the app: under what it explains, or over it when
 * there is no room below, and always whole inside the viewport. Each `\n` in
 * `text` starts a new line. It is portalled to <body> because its hosts sit
 * inside ellipsis / overflow-hidden rows that would clip anything rendered in
 * place. `anchorBox` must keep its identity while the anchor stays the same. */
export function HintBubble({
  text,
  anchorBox,
  id,
  pinned = false,
  bubbleRef,
  onClick,
}: {
  text: string;
  anchorBox: () => AnchorBox | null;
  id?: string;
  pinned?: boolean;
  bubbleRef?: RefObject<HTMLDivElement>;
  onClick?: MouseEventHandler;
}) {
  const ownRef = useRef<HTMLDivElement>(null);
  const ref = bubbleRef ?? ownRef;
  const [pos, setPos] = useState<CSSProperties | null>(null);

  useLayoutEffect(() => {
    const anchor = anchorBox();
    const box = ref.current?.getBoundingClientRect();
    if (!anchor || !box) return;
    const below = anchor.bottom + GAP;
    const above = anchor.top - GAP - box.height;
    const maxTop = window.innerHeight - EDGE - box.height;
    const top = below <= maxTop || above < EDGE ? below : above;
    const maxLeft = window.innerWidth - EDGE - box.width;
    setPos({
      top: Math.max(EDGE, Math.min(top, maxTop)),
      left: Math.max(EDGE, Math.min(anchor.left, maxLeft)),
    });
  }, [text, anchorBox, ref]);

  return createPortal(
    <div
      ref={ref}
      id={id}
      role="tooltip"
      className={pinned ? "instant-hint instant-hint--pinned" : "instant-hint"}
      onClick={onClick}
      style={pos ?? { top: 0, left: 0, visibility: "hidden" }}
    >
      {text.split("\n").map((line, i) => (
        <div key={i}>{line}</div>
      ))}
    </div>,
    document.body,
  );
}

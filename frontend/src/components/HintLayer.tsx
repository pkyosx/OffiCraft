import { useCallback, useEffect, useState } from "react";
import { onEscapePressed } from "../lib/escapeLayers";
import { HintBubble, useOnlyHint } from "./HintBubble";

type Hint = { el: HTMLElement; text: string };

/** An InstantHint shows its own, so the search for a hint stops at it. */
const HINTED = "[data-hint],[data-instant-hint]";

/** Shows the `data-hint` of whatever the mouse is over, or the keyboard is on,
 * at once: the app's replacement for the native `title`, which the browser
 * holds back for about a second. Mounted once, at the root.
 *
 * It listens on `document` instead of wrapping each element because React sends
 * no mouse events to a disabled button, and the reason a button is disabled is
 * exactly what its hint says. The hint never takes a click, a focus or an
 * Escape from the page. For an explanation a phone must reach too, use
 * `TitleWithInfo` or `InstantHint`: a tap shows nothing here. */
export function HintLayer() {
  const [hint, setHint] = useState<Hint | null>(null);
  const [close] = useState(() => () => setHint(null));
  const el = hint?.el ?? null;
  const anchor = useCallback(() => el, [el]);
  useOnlyHint(hint !== null, close, anchor);

  useEffect(() => {
    // What was pressed keeps its hint closed until the pointer leaves it.
    let pressed: HTMLElement | null = null;
    let focusFrame = 0;
    // Where the mouse was last, and what it was over there.
    let at = { x: NaN, y: NaN };
    let over: EventTarget | null = null;

    const onPointer = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      if (e.clientX === at.x && e.clientY === at.y) {
        if (e.type !== "pointerover") return;
        // The page moved under a mouse at rest: with a hint for everything that
        // passes, scrolling a list would flicker. The next real move shows one.
        over = null;
        const stays = (el: HTMLElement) => el.contains(e.target as Node) || el.matches(":focus-visible");
        setHint((shown) => (shown && stays(shown.el) ? shown : null));
        return;
      }
      at = { x: e.clientX, y: e.clientY };
      if (e.target === over) return;
      over = e.target;
      const next = hintAt(e.target);
      if (next?.el !== pressed) pressed = null;
      // A held button means a drag or a text selection passing over.
      setHint(pressed || e.buttons !== 0 ? null : next);
    };
    const onPointerOut = (e: PointerEvent) => {
      if (e.relatedTarget) return;
      pressed = over = null;
      at = { x: NaN, y: NaN };
      close();
    };
    const onPointerDown = (e: PointerEvent) => {
      pressed = hintAt(e.target)?.el ?? null;
      close();
    };
    const onFocusIn = (e: FocusEvent) => {
      const el = e.target as Element;
      // A text field counts as :focus-visible even when it was clicked.
      if (!el.matches(":focus-visible") || el.matches("input, textarea, select")) return;
      // Focus on something off screen scrolls it into view, and a scroll closes
      // the hint. That scroll event comes before the next animation frame.
      focusFrame = requestAnimationFrame(() => setHint(hintAt(el)));
    };
    const onFocusOut = () => {
      cancelAnimationFrame(focusFrame);
      close();
    };

    // Capture phase, so a handler that stops the event cannot hide it from here.
    document.addEventListener("pointerover", onPointer, true);
    document.addEventListener("pointermove", onPointer, true);
    document.addEventListener("pointerout", onPointerOut, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    // Not the capture phase: that would also receive every element's own blur.
    window.addEventListener("blur", close);
    return () => {
      cancelAnimationFrame(focusFrame);
      document.removeEventListener("pointerover", onPointer, true);
      document.removeEventListener("pointermove", onPointer, true);
      document.removeEventListener("pointerout", onPointerOut, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
      window.removeEventListener("blur", close);
    };
  }, [close]);

  useEffect(() => {
    if (!hint) return;
    // An element removed under the pointer sends no pointerout.
    const observer = new MutationObserver(() => {
      const text = hint.el.isConnected ? hint.el.dataset.hint : undefined;
      if (text === hint.text) return;
      setHint(text && !repeatsVisibleText(hint.el, text) ? { el: hint.el, text } : null);
    });
    observer.observe(document, { subtree: true, childList: true, attributeFilter: ["data-hint"] });
    const stopEscape = onEscapePressed(close);
    return () => {
      observer.disconnect();
      stopEscape();
    };
  }, [hint, close]);

  const anchorBox = useCallback(() => el?.getBoundingClientRect() ?? null, [el]);
  return hint && <HintBubble text={hint.text} anchorBox={anchorBox} />;
}

/** The innermost hint around `target` that says something the screen does not:
 * over a name already shown in full inside a chip, that is the chip's own hint. */
function hintAt(target: EventTarget | null): Hint | null {
  let el = target instanceof Element ? target.closest<HTMLElement>(HINTED) : null;
  while (el) {
    const text = el.dataset.hint;
    if (!text) return null;
    if (!repeatsVisibleText(el, text)) return { el, text };
    el = el.parentElement?.closest<HTMLElement>(HINTED) ?? null;
  }
  return null;
}

function repeatsVisibleText(el: HTMLElement, text: string): boolean {
  // jsdom has no innerText.
  const visible = el.innerText ?? el.textContent ?? "";
  return oneSpaced(visible) === oneSpaced(text) && !isCutOff(el);
}

function oneSpaced(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function isCutOff(el: HTMLElement): boolean {
  let block: HTMLElement = el;
  // An inline element has no box of its own to overflow; the block it sits in cuts it.
  while (getComputedStyle(block).display === "inline" && block.parentElement) block = block.parentElement;
  return clipsContent(block) || Array.from(el.querySelectorAll<HTMLElement>("*")).some(clipsContent);
}

function clipsContent(el: HTMLElement): boolean {
  const style = getComputedStyle(el);
  // With a tight line-height the glyphs alone overflow by a few pixels, so only
  // half a line or more counts as hidden text.
  const hiddenLine = (parseFloat(style.fontSize) || 0) / 2;
  return (
    (style.overflowX !== "visible" && el.scrollWidth > el.clientWidth) ||
    (style.overflowY !== "visible" && el.scrollHeight > el.clientHeight + hiddenLine)
  );
}

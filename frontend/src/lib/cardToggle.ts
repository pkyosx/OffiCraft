import type React from "react";

const INTERACTIVE =
  "button, a, textarea, input, select, [role='button'], [role='menu'], [role='dialog'], [role='listbox']";

// Where the mouse went down. Text selected in a field and let go outside it ends in a
// click on the card itself, and a field's selection is not in window.getSelection().
// A click without a press of its own (keyboard, screen reader: detail 0) ignores it.
let pressedOn: Element | null = null;
if (typeof document !== "undefined") {
  document.addEventListener("mousedown", (e) => void (pressedOn = e.target as Element), true);
}

/** Whether a click on a whole-card toggle (an element carrying role="button"
 * around other controls) is meant to flip the card. A click that lands on, or was
 * pressed on, any interactive descendant does that control's job instead;
 * `extraSelector` adds a card's own no-toggle zones. The card itself matches
 * [role='button'], so a hit only vetoes when it is NOT the card. A click that
 * ends a drag-selection leaves a non-collapsed selection behind (a plain click
 * collapses any prior one first) — reading is not a toggle intent. */
export function isCardToggleClick(e: React.MouseEvent<HTMLElement>, extraSelector = ""): boolean {
  const controls = extraSelector ? `${INTERACTIVE}, ${extraSelector}` : INTERACTIVE;
  for (const el of [e.target as Element, e.detail === 0 ? null : pressedOn]) {
    const hit = el?.closest(controls);
    if (hit && hit !== e.currentTarget) return false;
  }
  // isCollapsed over toString(): jsdom implements the former faithfully, and
  // an all-whitespace drag still counts.
  const sel = window.getSelection();
  return !(sel && sel.rangeCount > 0 && !sel.isCollapsed);
}

/** Enter / Space on the card itself; keys bubbling out of a child control do not toggle. */
export function isCardToggleKey(e: React.KeyboardEvent<HTMLElement>): boolean {
  if (e.target !== e.currentTarget) return false;
  if (e.key !== "Enter" && e.key !== " ") return false;
  e.preventDefault();
  return true;
}

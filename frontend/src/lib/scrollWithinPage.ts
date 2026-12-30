/**
 * `scrollIntoView` that leaves the page itself where it is.
 *
 * 🔴 `scrollIntoView` scrolls EVERY scrollable ancestor, the document included.
 * On a phone the document can be taller than the window (a landscape chat, or a
 * browser toolbar that takes part of it), so it moves along with the list. iOS
 * Safari can then draw a button in one place and take taps in another, and the
 * button looks dead (measured on an iPhone with the preview overlay, see
 * `useDocumentScrollPinnedToTop`). Putting it back in the same task means the
 * moved page is never painted.
 *
 * Holding the whole console at the top instead is not an option: on a short
 * window the document is the only way to reach the message box, and in WebKit
 * panning a zoomed page also shows up as `window.scrollX/Y`.
 *
 * Not for `behavior: "smooth"`, which scrolls after this returns.
 */
export function scrollIntoViewWithinPage(
  el: Element,
  options?: { block: ScrollLogicalPosition },
): void {
  const { scrollX, scrollY } = window;
  el.scrollIntoView?.(options);
  if (window.scrollX !== scrollX || window.scrollY !== scrollY) {
    window.scrollTo(scrollX, scrollY);
  }
}

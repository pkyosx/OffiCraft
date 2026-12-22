// Bundled into the inline pre-paint script: no Vite-only syntax here.

/** The theme of a page read by someone who is not this station's owner: one of
 * the two whose colours are in theme.css, by the device's own setting. Any other
 * theme arrives as a download of about a megabyte, and until it lands the page
 * shows in other colours. */
export function visitorTheme(): "office" | "office-light" {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "office" : "office-light";
}

import { currentStation } from "./station";

/** By name, not origin: http:// or another port of it is the station as well. */
function atStation(url: URL): boolean {
  const station = currentStation();
  return station !== null && url.hostname === new URL(station).hostname;
}

/** What a click on a link in the shell does instead of following it.
 * - "follow": an ordinary link, left alone.
 * - "download": a stored file; fetched through the channel and saved.
 * - "handled": the component that drew the link opens it inside the console.
 * - "hash": a place in this console, written as a station address.
 * - "blocked": a page only the station can serve. 🔴 Never opened: the station's
 *   address is the connection this page exists to stay off, and the static host
 *   would be sent the path. */
export type ShellLinkAction = "follow" | "download" | "handled" | "hash" | "blocked";

export function shellLinkAction(a: HTMLAnchorElement, plainClick: boolean): ShellLinkAction {
  const url = new URL(a.href, window.location.href);
  // A file already fetched through the channel, being saved. Without `download`
  // a blob of this origin would open as a page of it.
  if (url.protocol === "blob:" && a.hasAttribute("download")) return "follow";
  const here = url.origin === window.location.origin;
  if (!here && !atStation(url)) return "follow";
  if (here && url.pathname === window.location.pathname) return "follow";
  if (here && url.pathname.startsWith("/api/") && a.hasAttribute("download")) return "download";
  if (a.hasAttribute("data-attachment-link")) return "handled";
  if (a.hasAttribute("data-diff-link") && plainClick) return "handled";
  if (url.pathname === "/" && url.hash) return "hash";
  return "blocked";
}

import { currentStation } from "./station";

/** Ports 80 and 443 count as none: a station answers http://host:443 by sending
 * the browser on to https, so writing out the port must not get a link past. */
const portOf = (url: URL) => (url.port === "80" || url.port === "443" ? "" : url.port);

/** http:// at the station's name is the station as well, and so is the name
 * with a trailing dot; another port of the same host is something else. */
function atStation(url: URL): boolean {
  const current = currentStation();
  if (current === null || !/^https?:$/.test(url.protocol)) return false;
  const station = new URL(current);
  if (url.hostname.replace(/\.$/, "") !== station.hostname) return false;
  return portOf(url) === portOf(station);
}

/** The station's own address, however written, as a path: in the shell only
 * that goes through the channel. Any other address, and every address outside
 * the shell, is returned as it is. */
export function withoutStation(address: string): string {
  if (!/^\s*https?:/i.test(address)) return address;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return address;
  }
  // One slash: a path starting with two would name another host.
  return atStation(url) ? url.pathname.replace(/^\/+/, "/") + url.search + url.hash : address;
}

/** A static host serves the shell under its folder's name and as index.html. */
const pageOf = (path: string) => path.replace(/\/index\.html$/, "/");

/** What a click on a link in the shell does instead of following it.
 * - "follow": an ordinary link, left alone.
 * - "download": a stored file; fetched through the channel and saved.
 * - "handled": the component that drew the link opens it inside the console.
 * - "hash": a place in this console, written as a station address.
 * - "blocked": a page only the station can serve. 🔴 A click must not open it:
 *   the station's address is the connection this page exists to stay off, and the
 *   static host would be sent the path. The browser's own menu can still open it;
 *   a page cannot stop that. */
export type ShellLinkAction = "follow" | "download" | "handled" | "hash" | "blocked";

export function shellLinkAction(a: HTMLAnchorElement, plainClick: boolean): ShellLinkAction {
  const url = new URL(a.href, window.location.href);
  // A file already fetched through the channel, being saved. Without `download`
  // a blob of this origin would open as a page of it.
  if (url.protocol === "blob:" && a.hasAttribute("download")) return "follow";
  const here = url.origin === window.location.origin;
  if (!here && !atStation(url)) return "follow";
  if (here && pageOf(url.pathname) === pageOf(window.location.pathname)) return "follow";
  if (here && url.pathname.startsWith("/api/") && a.hasAttribute("download")) return "download";
  if (a.hasAttribute("data-attachment-link")) return "handled";
  if (a.hasAttribute("data-diff-link") && plainClick) return "handled";
  if (url.pathname === "/" && url.hash) return "hash";
  return "blocked";
}

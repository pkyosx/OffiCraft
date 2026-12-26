/** The request an AI tool sent the owner to the Allow page with
 * (`/oauth/authorize?…`), or null for any other address. It is passed on
 * unread: the server judges it. */
export function mcpConsentFromLocation(
  loc: Pick<Location, "pathname" | "search"> = window.location,
): string | null {
  return /^\/oauth\/authorize\/?$/.test(loc.pathname) ? loc.search : null;
}

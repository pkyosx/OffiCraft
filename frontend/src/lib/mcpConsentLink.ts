/** The request an AI tool sent the owner to the Allow page with
 * (`/oauth/authorize?…`), or null for any other address. It is passed on
 * unread: the server judges it. The server forbids framing on this exact path
 * only (spa.go), so no other spelling may open the Allow page. */
export function mcpConsentFromLocation(
  loc: Pick<Location, "pathname" | "search"> = window.location,
): string | null {
  return loc.pathname === "/oauth/authorize" ? loc.search : null;
}

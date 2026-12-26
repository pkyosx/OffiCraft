import type { McpConsentRequest } from "../api/adapter";

/** The Allow page an AI tool sends the owner to
 * (`/oauth/{member}/{endpoint}/authorize?…`), or null for any other address.
 * The query is the tool's request and is passed on unread: the server judges it. */
export function mcpConsentFromLocation(
  loc: Pick<Location, "pathname" | "search"> = window.location,
): McpConsentRequest | null {
  const m = /^\/oauth\/([^/]+)\/([^/]+)\/authorize\/?$/.exec(loc.pathname);
  if (!m) return null;
  return { memberId: m[1], endpointId: m[2], query: loc.search };
}

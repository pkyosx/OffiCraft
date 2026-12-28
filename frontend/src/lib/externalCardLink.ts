// Imports nothing: pre-paint bundles this on its own, and a module that reads
// `import.meta` when it loads would stop all of pre-paint.

/** The external answer page's address: a real path, because the browser that
 * opens it has no session, with the link's token in the hash, so opening or
 * previewing the address tells no server the token. The page's own reads and
 * its answer do send it, in the request's path. */
export const EXTERNAL_ASK_PATH = "/ask";

/** The token when `loc` is that page ("" when the address lost it), else null. */
export function externalAskToken(loc: Pick<Location, "pathname" | "hash">): string | null {
  if (loc.pathname !== EXTERNAL_ASK_PATH && loc.pathname !== `${EXTERNAL_ASK_PATH}/`) return null;
  return loc.hash.replace(/^#/, "");
}

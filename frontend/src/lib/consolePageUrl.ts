/** The address as the station stores it (parseConsolePageURL in console_page.go),
 * or null for one it refuses for its form. */
export function consolePageUrlAsStored(typed: string): string | null {
  if (/[?#\\]/.test(typed)) return null;
  let url: URL;
  try {
    url = new URL(typed);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  return url.origin + url.pathname.replace(/\/index\.html$/, "").replace(/\/?$/, "/");
}

export function isSameConsolePage(typed: string, stored: string): boolean {
  const address = consolePageUrlAsStored(typed);
  return address !== null && address === consolePageUrlAsStored(stored);
}

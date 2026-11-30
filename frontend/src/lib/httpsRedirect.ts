// Bundled into the inline pre-paint script: no Vite-only syntax here.

// Same rule as isLoopbackHost in server/ocserverd/base_scheme_t78.go: only
// localhost and 127.0.0.1, optional port, any case. Keep the two in step.
const LOOPBACK_HOST =
  /^(?:localhost|127\.0\.0\.1)(?::[^:[\]]*)?$|^\[(?:localhost|127\.0\.0\.1)\]:[^:[\]]*$/i;

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOST.test(host);
}

export function httpsRedirectTarget(
  loc: Pick<Location, "protocol" | "host" | "href">
): string | null {
  if (loc.protocol !== "http:" || isLoopbackHost(loc.host)) return null;
  return "https:" + loc.href.slice("http:".length);
}

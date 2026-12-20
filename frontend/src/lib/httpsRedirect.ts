// Bundled into the inline pre-paint script: no Vite-only syntax here.

// Same rule as IsLoopbackHost in shared/base_scheme.go: only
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

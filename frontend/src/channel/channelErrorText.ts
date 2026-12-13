import type { Dict } from "../i18n/locales/zh";

/** Codes public/sw.js answers itself (502) when the encrypted channel refused a
 * request; the server never emits them. Shared with public/sw.js. */
export const CHANNEL_WORKER_CODES: ReadonlySet<string> = new Set([
  "channel_unavailable",
  "channel_key_refused",
  "channel_server_key_mismatch",
]);

// The console's words in the language on screen, kept current by I18nProvider.
let wording: Dict["channel"] | null = null;

export function setChannelFailureWording(c: Dict["channel"]): void {
  wording = c;
}

/** An ApiError's serverMessage for a refusal the worker answered itself (in
 * English): the console's words, with the worker's as the technical detail.
 * Every other code keeps the server's words. */
export function channelFailureText(code: string, raw: string): string {
  const c = wording;
  if (!c || !CHANNEL_WORKER_CODES.has(code)) return raw;
  const lead =
    code === "channel_key_refused"
      ? c.requestChannelKeyRefused
      : code === "channel_server_key_mismatch"
        ? c.requestChannelServerKeyChanged
        : c.requestChannelUnavailable;
  return raw ? `${lead} ${c.requestTechnicalDetail}${raw}` : lead;
}

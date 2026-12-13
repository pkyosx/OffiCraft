import { ApiError, serverMessageOf } from "../api/errors";
import type { Dict } from "../i18n/locales/zh";

/** Codes public/sw.js answers itself (502) when the encrypted channel refused a
 * request; the server never emits them. Shared with public/sw.js. */
export const CHANNEL_WORKER_CODES: ReadonlySet<string> = new Set([
  "channel_unavailable",
  "channel_key_refused",
  "channel_server_key_mismatch",
]);

/** The server's own words for a failed request, except when the encrypted
 * channel refused it (public/sw.js answers those in English): then the
 * console's text, with the worker's words as the technical detail. */
export function requestFailureText(err: unknown, c: Dict["channel"]): string {
  const raw = serverMessageOf(err);
  if (!(err instanceof ApiError)) return raw;
  const lead =
    err.code === "channel_unavailable"
      ? c.requestChannelUnavailable
      : err.code === "channel_key_refused"
        ? c.requestChannelKeyRefused
        : err.code === "channel_server_key_mismatch"
          ? c.requestChannelServerKeyChanged
          : null;
  if (lead === null) return raw;
  return raw ? `${lead} ${c.requestTechnicalDetail}${raw}` : lead;
}

// consoleShell/station.ts — the station a console opened from a static host
// belongs to. Its worker put the address in the page (mode.ts).

import { clearToken } from "../api/auth";
import { setCredentialRoute } from "../channel/channelCredential";
import { idb, RECORD_KEY, WORKER_KEY, WORKER_PENDING_KEYS } from "../channel/channelDb";
import { CHAT_GROUP_COLLAPSED_PREFIX } from "../lib/chatGroupCollapse";
import { DOC_COMMENT_DRAFT_PREFIX } from "../lib/docComments";
import { LAST_OFFICE_CHAT_KEY } from "../lib/lastOfficeChat";
import {
  LS_SCHEDULE_PAINT,
  LS_SEASONAL_PAINT,
  LS_SEASONAL_THEME,
  LS_THEME,
  LS_THEME_PAINT,
  LS_THEME_SCHEDULE,
} from "../lib/themePaint";
import { SHELL_PATH, SHELL_STATION } from "./mode";

/** The origin people outside this page reach the station at: for a link that
 * is copied out, never for a request or a navigation of this page. */
export function stationPublicOrigin(): string {
  return SHELL_STATION ?? window.location.origin;
}

/** The station's origin, or null on a console the station serves itself. */
export function currentStation(): string | null {
  return SHELL_STATION;
}

const STATION_STORAGE_PREFIXES = [DOC_COMMENT_DRAFT_PREFIX, CHAT_GROUP_COLLAPSED_PREFIX];
const STATION_STORAGE_KEYS = [
  LAST_OFFICE_CHAT_KEY,
  LS_THEME,
  LS_THEME_PAINT,
  LS_SEASONAL_THEME,
  LS_SEASONAL_PAINT,
  LS_THEME_SCHEDULE,
  LS_SCHEDULE_PAINT,
];
const STORAGE_OWNER_KEY = "officraft-console.station";

/** 🔴 By name, never localStorage.clear(): other sites share this origin. What
 * the person chose for this browser (language, width, sort orders) stays. */
function forgetStationStorage(): void {
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!);
  const ofStation = keys.filter((k) => STATION_STORAGE_KEYS.includes(k) || STATION_STORAGE_PREFIXES.some((p) => k.startsWith(p)));
  for (const key of ofStation) localStorage.removeItem(key);
}

/** The join, key and sign-in are kept per station; the rest of what a console
 * keeps is not, so what another station left goes when this one opens. */
export function claimStationStorage(): void {
  try {
    if (SHELL_STATION === null || localStorage.getItem(STORAGE_OWNER_KEY) === SHELL_STATION) return;
    forgetStationStorage();
    localStorage.setItem(STORAGE_OWNER_KEY, SHELL_STATION);
  } catch {
    // Storage that cannot be read holds nothing of another station either.
  }
}

/** Forgets this browser's join, key and sign-in at this station, and goes to
 * the frame's own page to choose another. The key stays registered at the
 * station, where nothing can use it without the private half dropped here. */
export async function leaveStation(next?: string): Promise<void> {
  setCredentialRoute("none");
  await idb("readwrite", (s) => {
    s.delete(WORKER_KEY);
    s.delete(WORKER_PENDING_KEYS);
    return s.delete(RECORD_KEY);
  });
  // The worker still holds the key it loaded.
  navigator.serviceWorker?.controller?.postMessage({ type: "reload-key" });
  clearToken();
  try {
    forgetStationStorage();
  } catch {
    // As above.
  }
  // Frozen with the frame (frontend/frame/sw.js).
  window.location.assign(`${SHELL_PATH}?frame${next ? `#station=${encodeURIComponent(next)}` : ""}`);
}

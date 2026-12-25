// A link to the shell that names a station: `<the shell's address>#station=`
// and the station's origin, percent-encoded. A fragment, because the browser
// never sends one to the static host.

import { currentStation } from "./station";

const STATION_FRAGMENT = "#station=";
const MAX_ENCODED_LENGTH = 1024;

export function stationFragment(origin: string): string {
  return STATION_FRAGMENT + encodeURIComponent(origin);
}

/** 🔴 Anyone can write such a link: what it names is only ever shown to the
 * person, who decides. Null when the fragment names no station. */
export function stationInFragment(hash: string): { origin: string } | null {
  if (!hash.startsWith(STATION_FRAGMENT)) return null;
  const encoded = hash.slice(STATION_FRAGMENT.length);
  if (encoded.length > MAX_ENCODED_LENGTH) return null;
  try {
    const url = new URL(decodeURIComponent(encoded));
    return /^https?:$/.test(url.protocol) ? { origin: url.origin } : null;
  } catch {
    return null;
  }
}

let otherStation: string | null = null;
const listeners = new Set<() => void>();

function setOtherStation(origin: string | null): void {
  otherStation = origin;
  for (const cb of listeners) cb();
}

/** The station a link named while this browser uses another one. */
export const linkedOtherStation = (): string | null => otherStation;
export const dismissLinkedStation = (): void => setOtherStation(null);
export function subscribeLinkedStation(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function takeLink(addressToKeep: string): void {
  const station = currentStation();
  const linked = stationInFragment(window.location.hash);
  if (station === null || !window.location.hash.startsWith(STATION_FRAGMENT)) return;
  window.history.replaceState(window.history.state, "", addressToKeep);
  if (linked !== null && linked.origin !== station) setOtherStation(linked.origin);
}

/** Takes the station out of the address and keeps it for linkedOtherStation.
 * Call once currentStation() is known and before the console renders: its own
 * hash router must find the place it was at, not this fragment. */
export function watchStationLinks(): void {
  takeLink(window.location.pathname + window.location.search);
  window.addEventListener("hashchange", (e) => takeLink(e.oldURL));
}

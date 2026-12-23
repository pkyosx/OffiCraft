// A link to the shell that names a station: `<the shell's address>#station=`
// and the station's origin, percent-encoded. A fragment, because the browser
// never sends one to the static host.

import { currentStation, parseStationAddress, type StationAddress } from "./station";

const STATION_FRAGMENT = "#station=";
const MAX_ENCODED_LENGTH = 1024;

export function stationFragment(origin: string): string {
  return STATION_FRAGMENT + encodeURIComponent(origin);
}

/** 🔴 Anyone can write such a link: what it names is only ever shown to the
 * person, who decides. Null when the fragment names no station. */
export function stationInFragment(hash: string): StationAddress | null {
  if (!hash.startsWith(STATION_FRAGMENT)) return null;
  const encoded = hash.slice(STATION_FRAGMENT.length);
  if (encoded.length > MAX_ENCODED_LENGTH) return { problem: "format" };
  try {
    return parseStationAddress(decodeURIComponent(encoded));
  } catch {
    return { problem: "format" };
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
  // Without a station yet, the first page reads the fragment itself.
  if (station === null || linked === null) return;
  window.history.replaceState(window.history.state, "", addressToKeep);
  if ("origin" in linked && linked.origin !== station) setOtherStation(linked.origin);
}

/** Takes the station out of the address and keeps it for linkedOtherStation.
 * Call once currentStation() is known and before the console renders: its own
 * hash router must find the place it was at, not this fragment. */
export function watchStationLinks(): void {
  takeLink(window.location.pathname + window.location.search);
  window.addEventListener("hashchange", (e) => takeLink(e.oldURL));
}

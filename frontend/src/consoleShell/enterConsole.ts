import { askWorker, type ChannelGuardResult } from "../channel/browserChannel";

type Blocked = Extract<ChannelGuardResult, { kind: "blocked" }>;

interface StationPageStatus {
  station_page_error?: string | null;
  station_page_mismatch?: "station-outdated" | "page-outdated" | null;
}

const ENTERED_KEY = "officraft-console-shell.enteredAt";
const ENTER_AGAIN_MS = 5000;

/** The browser has joined and its channel works, yet this page was loaded: just
 * joined, or loaded past the worker (Shift+reload), where a reload opens the
 * console; or the worker could not use the station's page and says why. Null
 * when it reloads. */
export async function enterConsole(): Promise<Blocked | null> {
  const status = await askWorker<StationPageStatus>({ type: "status" }).catch(() => null);
  if (status?.station_page_mismatch) return { kind: "blocked", reason: status.station_page_mismatch, detail: "" };
  if (status?.station_page_error) return { kind: "blocked", reason: "console-not-opened", detail: status.station_page_error };
  const notTaken: Blocked = { kind: "blocked", reason: "no-control", detail: "" };
  try {
    if (Date.now() - Number(sessionStorage.getItem(ENTERED_KEY)) < ENTER_AGAIN_MS) return notTaken;
    sessionStorage.setItem(ENTERED_KEY, String(Date.now()));
  } catch {
    // Without the time, a reload that keeps ending here would repeat for ever.
    return notTaken;
  }
  window.location.reload();
  return null;
}

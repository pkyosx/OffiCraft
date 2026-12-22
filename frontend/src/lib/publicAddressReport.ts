import { api } from "../api";
import { externalBaseUrl } from "./externalCard";

const REPORTED_KEY = "oc.externalBaseUrlReported";

/** Tells the station the public address the console is open on, which the links
 * of external reply cards are built from. */
export async function reportExternalBaseUrl(baseUrl: string): Promise<void> {
  await api.putExternalBaseUrl(baseUrl);
  try {
    localStorage.setItem(REPORTED_KEY, baseUrl);
  } catch {
    // Storage is unavailable: the next page load reports it again.
  }
}

/** Reports it once per browser and address, not on every page load. */
export async function reportThisAddressOnce(): Promise<void> {
  const baseUrl = externalBaseUrl(window.location);
  if (baseUrl === null) return;
  try {
    if (localStorage.getItem(REPORTED_KEY) === baseUrl) return;
  } catch {
    // Unreadable: report it.
  }
  await reportExternalBaseUrl(baseUrl).catch((e) =>
    console.warn("reportThisAddressOnce: reporting the address failed", e),
  );
}

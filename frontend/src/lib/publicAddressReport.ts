import { api } from "../api";
import { externalBaseUrl } from "./externalCard";

/** Tells the station the public address the console is open on, which the links
 * of external reply cards are built from. 🔴 On every load, with no "already
 * reported" mark in this browser: the browser keeps storage per address, so the
 * mark of one address outlives a report from another. */
export async function reportThisAddress(): Promise<void> {
  const baseUrl = externalBaseUrl();
  if (baseUrl === null) return;
  await api
    .putExternalBaseUrl(baseUrl)
    .catch((e) => console.warn("reportThisAddress: reporting the address failed", e));
}

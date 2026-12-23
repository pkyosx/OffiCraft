// consoleShell/station.ts — which station a console served from a static host
// talks to. The address lives in IndexedDB beside the join record, because the
// service worker reads it there; never in a URL.

import { clearToken } from "../api/auth";
import { setCredentialRoute } from "../channel/channelCredential";
import { idb, RECORD_KEY, STATION_KEY, WORKER_KEY, WORKER_PENDING_KEYS } from "../channel/channelDb";
import { isLoopbackHost } from "../lib/httpsRedirect";
import { CONSOLE_SHELL } from "./mode";

const STATUS_TIMEOUT_MS = 15_000;
const WORKER_ANSWER_MS = 5000;

let station: string | null = null;

/** The origin people outside this page reach the station at: for a link that
 * is copied out, never for a request or a navigation of this page. */
export function stationPublicOrigin(): string {
  return CONSOLE_SHELL ? (station ?? "") : window.location.origin;
}

/** The chosen station's origin, or null before one was chosen. */
export function currentStation(): string | null {
  return station;
}

function requireStation(): string {
  if (station === null) throw new Error("no station was chosen");
  return station;
}

export async function loadStation(): Promise<string | null> {
  station = (await idb<string | undefined>("readonly", (s) => s.get(STATION_KEY))) ?? null;
  return station;
}

export type StationAddress = { origin: string } | { problem: "format" | "http" };

/** What a person typed, as an origin: `https://` may be left out, a path is
 * dropped. Plain http only for this computer itself. */
export function parseStationAddress(typed: string): StationAddress {
  const text = typed.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return { problem: "format" };
  }
  // The same name with a trailing dot, which would count as another station.
  url.hostname = url.hostname.replace(/\.$/, "");
  if (/\s/.test(text) || url.username || url.password || !url.hostname) return { problem: "format" };
  if (url.protocol === "https:") return { origin: url.origin };
  if (url.protocol !== "http:") return { problem: "format" };
  return isLoopbackHost(url.host) ? { origin: url.origin } : { problem: "http" };
}

/** GET /api/auth/status of `origin`, the one read made outside the channel. */
export async function fetchStationStatus(origin: string = requireStation(), signal?: AbortSignal): Promise<Response> {
  return fetch(`${origin}/api/auth/status`, {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal,
  });
}

export type StationProblem = "unreachable" | "not-officraft" | "no-password-join";

/** Null when a browser can join `origin` with the password. Nothing here is
 * authenticated: it only picks what the page says, and the join decides. */
export async function stationProblem(origin: string): Promise<StationProblem | null> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), STATUS_TIMEOUT_MS);
  let status: Record<string, unknown> | null;
  try {
    const r = await fetchStationStatus(origin, ctrl.signal);
    if (r.status >= 500) return "unreachable";
    const body: unknown = r.ok ? await r.json().catch(() => null) : null;
    status = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    // A refused CORS read and a dead connection look the same to a page.
    return "unreachable";
  } finally {
    window.clearTimeout(timer);
  }
  if (typeof status?.password_set !== "boolean") return "not-officraft";
  if (status.password_join_available !== true || status.password_join_disabled === true) return "no-password-join";
  return null;
}

async function tellWorkerStationChanged(): Promise<void> {
  const reg = await navigator.serviceWorker?.getRegistration();
  const worker = reg?.active;
  if (!worker) return;
  await new Promise<void>((resolve) => {
    const ch = new MessageChannel();
    const timer = window.setTimeout(resolve, WORKER_ANSWER_MS);
    ch.port1.onmessage = () => {
      window.clearTimeout(timer);
      resolve();
    };
    worker.postMessage({ type: "station-changed" }, [ch.port2]);
  });
}

/** 🔴 The address and everything that belongs to the station before it change
 * in one transaction: a key or pin left beside another station's address would
 * read as "the station's key changed", and a join still running for the old
 * station finds its key gone and is refused. */
async function replaceStation(next: string | null): Promise<void> {
  setCredentialRoute("none");
  await idb("readwrite", (s) => {
    s.delete(WORKER_KEY);
    s.delete(WORKER_PENDING_KEYS);
    s.delete(RECORD_KEY);
    return next === null ? s.delete(STATION_KEY) : s.put(next, STATION_KEY);
  });
  station = next;
  clearToken();
  await tellWorkerStationChanged().catch(() => undefined);
}

/** Keeps `origin` as this browser's station. The caller reloads. */
export const chooseStation = (origin: string): Promise<void> => replaceStation(origin);

/** Forgets the station with this browser's join, key and sign-in. Its key stays
 * registered there: a station has no entry for a browser to remove its own, and
 * nothing can use the key without the private half dropped here. The caller
 * reloads. */
export const leaveStation = (): Promise<void> => replaceStation(null);

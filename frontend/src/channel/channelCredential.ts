// How this page's credentialed requests reach the station. The worker adds the
// owner credential to a URL marked with WORKER_AUTH_PARAM, so a page whose
// requests go through the encrypted channel's worker never writes the
// credential into a URL: a download the browser sends past the worker (a
// modifier click, "Save link as") then carries none.

import { CONSOLE_SHELL } from "../consoleShell/mode";

/** Shared with public/sw.js. */
export const WORKER_AUTH_PARAM = "oc_auth";
/** Shared with public/sw.js: the worker sets it on every answer it gives an
 * API request, its own error envelopes included. */
const WORKER_ANSWER_HEADER = "X-OC-Channel";

/**
 * - `direct`: this browser has not joined; requests go to the network as they
 *   did before the channel.
 * - `worker`: joined, and the worker carrying the channel controls this page.
 * - `pending`: joined (or its join is being written), and the worker does not
 *   carry this page's requests yet: a credentialed request waits.
 * - `none`: the console did not load (a full-page refusal, the join page): a
 *   credentialed request is never sent.
 *
 * 🔴 A request from a page the worker does not carry goes straight to the
 * network: for a joined browser that would put its credential on an
 * unencrypted connection.
 */
export type CredentialRoute = "direct" | "worker" | "pending" | "none";

/** Rejection of a credentialed request on a page whose route is `none`. */
export class CredentialHeldError extends Error {
  constructor() {
    super("not sent: this page's requests do not go through the encrypted channel, and this browser has joined it");
    this.name = "CredentialHeldError";
  }
}

// 🔴 The shell has no `direct`: that would send the credential to the static host.
let route: CredentialRoute = CONSOLE_SHELL ? "none" : "direct";
let waiters: { resolve: () => void; reject: (e: Error) => void }[] = [];

export function setCredentialRoute(wanted: CredentialRoute): void {
  const next = CONSOLE_SHELL && wanted === "direct" ? "none" : wanted;
  route = next;
  if (next === "pending") return;
  const settled = waiters;
  waiters = [];
  for (const w of settled) {
    if (next === "none") w.reject(new CredentialHeldError());
    else w.resolve();
  }
}

export function credentialRoute(): CredentialRoute {
  return route;
}

export function credentialMaySendNow(): boolean {
  return route === "direct" || route === "worker";
}

/** Resolves once a credentialed request may leave this page; rejects with
 * CredentialHeldError when it never may. */
export function whenCredentialMaySend(): Promise<void> {
  if (credentialMaySendNow()) return Promise.resolve();
  if (route === "none") return Promise.reject(new CredentialHeldError());
  return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
}

const bypassListeners = new Set<() => void>();

/** Called when a credentialed answer shows the worker no longer carries this
 * page; the route is `pending` by then. */
export function subscribeWorkerBypassed(cb: () => void): () => void {
  bypassListeners.add(cb);
  return () => bypassListeners.delete(cb);
}

/** The answer to a credentialed request sent while the route was `worker`.
 * Without the worker's header it reached the network past the worker, so its
 * credential went out unencrypted: every later credentialed request waits. */
export function checkWorkerAnswer(headers: Headers): void {
  if (route !== "worker" || headers.has(WORKER_ANSWER_HEADER)) return;
  setCredentialRoute("pending");
  for (const cb of bypassListeners) cb();
}

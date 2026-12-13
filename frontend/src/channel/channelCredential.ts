// Whether this page's requests go through the encrypted channel's worker. The
// worker adds the owner credential to a URL marked with WORKER_AUTH_PARAM, so
// such a page never writes the credential into a URL: a download the browser
// sends past the worker (a modifier click, "Save link as") then carries none.

/** Shared with public/sw.js. */
export const WORKER_AUTH_PARAM = "oc_auth";

let viaWorker = false;

export function setCredentialViaWorker(on: boolean): void {
  viaWorker = on;
}

export function credentialViaWorker(): boolean {
  return viaWorker;
}

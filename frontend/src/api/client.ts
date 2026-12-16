// api/client.ts — the typed openapi-fetch client every httpApi method rides.
//
// `createClient<paths>` types method + path + params + body against the
// generated OpenAPI schema (generated/schema.ts, the same file the ci.sh
// step-10b drift gate re-generates and diffs). A BE verb/path/query rename now
// turns into a tsc error (step 10a) instead of a runtime 405 — the drift class
// the old hand-typed getJson/sendJson path strings could not catch (the
// global-context PUT/DELETE 405 incident is the precedent).
//
// Cross-cutting auth lives HERE as middleware, once:
//   onRequest  — attach the owner JWT as `Authorization: Bearer` (gated routes
//                are deny-by-default; no token → no header → honest 401, we
//                never fabricate auth).
//   onResponse — the station's own 401 for the token this session still holds
//                → handleUnauthorizedFor() (clear the dead token + signal the
//                auth layer via oc-auth-expired; AuthGate listens and bounces
//                to login), THEN every non-2xx throws an ApiError carrying the
//                server's unified error envelope
//                `{"error":{"code","message"}}` (docs/design/api-error-envelope.md)
//                as structured fields: `.status` (HTTP), `.code`
//                (machine-readable snake_case) and `.serverMessage` (human
//                text). Callers read `.status`/`.code` (SettingsPage's
//                isHttpStatus(e, 409) for deleteRole's 有成員在線上 case) —
//                never parse the message. Before that, an answer to a request
//                sent through the channel's worker that lacks the worker's
//                header holds every later credentialed request
//                (checkWorkerAnswer). Error.message keeps the historical
//                `http <status> for <METHOD> <path>` format verbatim (pinned
//                by client.test.ts) so logs and legacy string-matching stay
//                stable. A middleware throw rejects the client call, so a
//                resolved call always carries 2xx data.
//
// NOT routed through this client (permanently hand-written, see http.ts):
// the SSE downlink (EventSource), authedAttachmentUrl (a URL rewrite, not a
// fetch) and auth.ts login() (public endpoint + setToken side effect).

import createClient, { type Middleware } from "openapi-fetch";
import type { paths } from "./generated/schema";
import { ownerToken, clearToken } from "./auth";
import { ApiError } from "./errors";
import { untilReadMaySend } from "./firstStreamOpen";
import { checkWorkerAnswer, credentialRoute, whenCredentialMaySend } from "../channel/channelCredential";

// The station's own 401 to a gated call means the owner token is missing/expired. The
// honest response is NOT a silent empty office: clear the dead token and signal
// the auth layer to bounce the user back to login (AuthGate listens for this).
// The middleware still THROWS afterward so the calling method's promise rejects
// (no fake empty state) — the 401 handling is additive, the throw is kept.
export const AUTH_EXPIRED_EVENT = "oc-auth-expired";

export function handleUnauthorized(): void {
  clearToken();
  try {
    window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
  } catch {
    // No DOM (SSR/test) — clearing the token is enough; nothing to notify.
  }
}

// A request whose answer can hand this session a new token in place of every
// earlier one (turning enforce mode on). Requests sent with the old token at
// the same time are refused with 401 once the server has switched, and their
// answers may arrive before the one with the new token.
let credentialSwap: Promise<void> | null = null;

export function swappingCredential<T>(run: () => Promise<T>): Promise<T> {
  const p = run();
  const settled = p.then(
    () => undefined,
    () => undefined,
  );
  credentialSwap = settled;
  void settled.then(() => {
    if (credentialSwap === settled) credentialSwap = null;
  });
  return p;
}

export function credentialSwapPending(): boolean {
  return credentialSwap !== null;
}

/** Whether a 401/403 is the station's own: a proxy in front of it can answer
 * with a page of its own (a Cloudflare challenge is a 403), and only the
 * station sends the error envelope. */
export function isStationRefusal(body: unknown): boolean {
  return typeof (body as { error?: { code?: unknown } } | null)?.error?.code === "string";
}

/** A 401 for a request sent with `sent`: the session is over only if that is
 * still the token it holds once any swap in flight has settled. */
export function handleUnauthorizedFor(sent: string): void {
  if (sent !== ownerToken()) return;
  if (credentialSwap) {
    void credentialSwap.then(() => {
      if (ownerToken() === sent) handleUnauthorized();
    });
    return;
  }
  handleUnauthorized();
}

// The API is same-origin, but openapi-fetch builds a real `Request` object and
// Node's (undici's) Request constructor rejects relative URLs — vitest/jsdom
// would blow up on `new Request("/api/…")`. Resolving against the page origin
// is what the browser does with a relative URL anyway, so this is
// behavior-identical in production and keeps the tests on the real code path.
const baseUrl =
  typeof window !== "undefined" && window.location?.origin
    ? window.location.origin
    : "http://localhost";

/** The ApiError a non-2xx answer becomes, read off the unified error envelope
 * `{"error":{"code","message"}}` when the body carries one (a proxy error page
 * or a dropped body yields honest empties). Shared with the XMLHttpRequest
 * upload in http.ts, which does not ride this client. */
export function apiErrorFromResponse(
  status: number,
  method: string,
  pathAndQuery: string,
  body: unknown,
): ApiError {
  const err = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  // Preserve the historical getJson/sendJson error-message format verbatim:
  // `http <status> for <METHOD> </api/path?query>` (path + query only,
  // never the origin). Structured callers read .status/.code instead.
  return new ApiError(
    `http ${status} for ${method} ${pathAndQuery}`,
    status,
    typeof err?.code === "string" ? err.code : "",
    typeof err?.message === "string" ? err.message : "",
  );
}

// Only a request sent while the worker carried the page: one sent direct
// before this browser joined may be answered after the route turned `worker`.
const sentThroughWorker = new WeakSet<Request>();

/** Resolves when a GET made now through `client` would leave the page. */
export async function whenReadMaySend(): Promise<void> {
  if (!ownerToken()) return;
  await whenCredentialMaySend();
  await untilReadMaySend();
}

const authMiddleware: Middleware = {
  async onRequest({ request }) {
    if (!ownerToken()) return;
    if (request.method === "GET") await whenReadMaySend();
    else await whenCredentialMaySend();
    // Read again: the wait may have outlasted a token swap.
    const t = ownerToken();
    if (!t) return;
    request.headers.set("Authorization", `Bearer ${t}`);
    if (credentialRoute() === "worker") sentThroughWorker.add(request);
  },
  async onResponse({ request, response }) {
    if (sentThroughWorker.has(request)) checkWorkerAnswer(response.headers);
    if (!response.ok) {
      let body: unknown = null;
      try {
        body = await response.clone().json();
      } catch {
        // Not JSON / no body — keep the honest empties.
      }
      if (response.status === 401 && isStationRefusal(body)) {
        handleUnauthorizedFor((request.headers.get("Authorization") ?? "").replace(/^Bearer /, ""));
      }
      const url = new URL(request.url);
      throw apiErrorFromResponse(
        response.status,
        request.method,
        `${url.pathname}${url.search}`,
        body,
      );
    }
  },
};

export const client = createClient<paths>({
  baseUrl,
  // Defer the global-fetch lookup to CALL time. createClient's default caches
  // `globalThis.fetch` at module-init, which would pin the client to the real
  // network even after a test vi.stubGlobal("fetch", …) — the wrapper keeps
  // stubbing working and is behavior-identical in production.
  fetch: (request) => globalThis.fetch(request),
});
const writesInFlight = new Set<object>();

/** Whether a write (anything but GET/HEAD) has been sent and not yet answered.
 * A page reload in that window aborts the write after its composer was cleared. */
export function hasWritesInFlight(): boolean {
  return writesInFlight.size > 0;
}

/** Counts a write sent outside this client as in flight until the returned
 * function is called. */
export function trackWriteInFlight(): () => void {
  const write = {};
  writesInFlight.add(write);
  return () => {
    writesInFlight.delete(write);
  };
}

const writesInFlightMiddleware: Middleware = {
  onRequest({ request }) {
    if (request.method !== "GET" && request.method !== "HEAD") writesInFlight.add(request);
  },
  onResponse({ request }) {
    writesInFlight.delete(request);
  },
  onError({ request }) {
    writesInFlight.delete(request);
  },
};

client.use(authMiddleware);
// After authMiddleware: onResponse runs in reverse order, so this one settles
// the write before authMiddleware throws on a non-2xx.
client.use(writesInFlightMiddleware);

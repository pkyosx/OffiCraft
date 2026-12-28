// api/http.ts — the real-backend adapter.
//
// Programs against the SAME frozen contract (spec/openapi.json) and maps every
// wire DTO through the SAME mappers the mock uses, so index.ts can swap mock↔http
// with zero UI changes.
//
// Every JSON call rides the schema-typed openapi-fetch client (api/client.ts):
// method + path + params + body are checked against generated/schema.ts, so a
// BE verb/path/query rename is a tsc error (ci.sh gate 10a), not a runtime 405.
// The client middleware owns the cross-cutting auth story — owner JWT as
// `Authorization: Bearer` on every request (gated routes are deny-by-default),
// 401 → clear token + oc-auth-expired — and throws an ApiError (api/errors.ts)
// on every non-2xx, carrying `.status`/`.code`/`.serverMessage` off the unified
// error envelope `{"error":{"code","message"}}` (the contract callers branch
// on, e.g. deleteRole's 409 via isHttpStatus).
//
// PERMANENTLY HAND-WRITTEN (schema-external by nature, never migrated):
//   - subscribeEvents (bottom) — an EventSource, not a fetch; the owner JWT
//     rides as `?token=` because EventSource cannot set headers.
//   - authedAttachmentUrl — a URL rewrite for bare <img>/<a> (`?token=`, or the
//     channel worker's marker on a joined browser), not a network call at all.
//   - auth.ts login() — a public endpoint (no Authorization) whose job is the
//     setToken side effect; routing it through the authed client buys nothing.
// The `?token=` query fallback is OUTSIDE the OpenAPI contract (the schema has
// no token query param) — it is pinned only by service/auth.py + these comments.

import type { components } from "./generated/schema";
import type {
  Member,
  MonitoringView,
  VersionView,
  ReleaseCheckView,
  BackupHealthView,
  SigningKeyView,
  ChannelStatusView,
  ChannelMigrationAskOutcome,
  DiskCleanupAskOutcome,
  LoreCleanupAskOutcome,
  BrowserChannelKeyView,
  SecretView,
  PasskeyView,
  PasskeyCeremonyView,
  SecretCreateInput,
  SecretUpdateInput,
  SharedDocView,
  SharedDocDetailView,
  SharedDocVersionView,
  SharedDocCreateInput,
  SharedDocReplaceInput,
  AuthStatusView,
  MfaEnrollView,
  MfaStateView,
  GlobalContextView,
  BootDocKind,
  BootDocView,
  DocumentKind,
  DocumentHistoryEntryView,
  DocumentHistoryView,
  DocumentRevisionView,
  DocumentSeedView,
  DiffPairView,
  RoleSummaryView,
  RoleDefView,
  InsightView,
  OnboardResultView,
  DeleteResultView,
  UninstallResultView,
  RuntimeLoginView,
  RuntimeLoginRuntime,
  RuntimeUpgradeView,
  RuntimeUpgradeRuntime,
  BootstrapResultView,
  TeardownHereResultView,
  MachineView,
  MemberActivateResult,
  MemberRelocateResult,
  ReminderView,
} from "../types";
import type { AvatarState, ThemeBundle } from "../lib/themeBundle";
import type { ThemeSet, ThemeSetItem } from "../lib/themeSets";
import type {
  Api,
  ChatCursor,
  ChatSearchPage,
  ChatAnchor,
  ChatMessage,
  ChatReadReceipt,
  ChatMarkReadReceipt,
  ChatAttachmentInput,
  PushSubscriptionInput,
  GalleryAttachment,
  MemberPatch,
  WebhookEndpoint,
  McpConnection,
  McpConsent,
  McpConnectionChange,
  McpConsentDecision,
  WebhookCreateInput,
  WebhookUpdate,
  WebhookRequestLog,
  ScheduledMessage,
  ScheduledMessageCreateInput,
  ScheduledMessageUpdate,
  ReplyCard,
  ReplyCardRow,
  ReplyCardWriteReceipt,
  ReplyCardAdditionInput,
  ReplyCardAnswerInput,
  ReplyCardCounts,
  ReplyCardSnoozeReceipt,
  ReplyCardExternalReceipt,
  ReplyCardExternalPatch,
  ReplyCardExternalWrite,
  ExternalCardLook,
  ServerSettingsView,
  ServerSettingsPatch,
  TaskView,
  TaskMessageInput,
  TaskReassignInput,
  OutsourceWorkerView,
  TaskTypeView,
  TaskCountView,
  TaskPageCountView,
  TaskPageQuery,
  TaskStepDetailView,
  TaskArtifactView,
  TaskManualSummaryView,
  TaskManualView,
  TaskManualPatch,
  DocSummaryView,
  LoreEntryPageView,
  LoreBudgetTargetView,
  LoreEntryEdit,
  LoreEntryState,
  LoreEntryWrite,
  LoreListOptions,
  LoreScopeKind,
  DocView,
  RolePatch,
  RoleCreateInput,
  RoleCreateResult,
  AliasPatch,
  OnboardOptions,
  SseDelta,
  SseDeltaNames,
  MemberResumeSummaryView,
  ThemeListItem,
  ThemeWriteReceipt,
  ThemeDeleteResult,
  ThemeSetDeleteResult,
  ThemeSetWriteReceipt,
  SseConnectionState,
  AccountCostResetReceipt,
  CostResetReceipt,
  TaskArtifactVersionView,
  ChatGroupView,
  ChatGroupWrite,
  BootCommandView,
  ReminderCreate,
  ReminderFilter,
  ReminderUpdate,
} from "./adapter";
import { CHAT_SEARCH_PAGE_SIZE } from "./adapter";
import { rereadFailed } from "../lib/failedReads";
import {
  toMember,
  toChatMessage,
  toChatRead,
  toChatMarkReadReceipt,
  toChatGroups,
  toChatGroupWrite,
  toChatSuggestedReplies,
  toReminder,
  toTaskManualSuggestedReplies,
  toGalleryAttachment,
  toReplyCard,
  toReplyCardRow,
  toReplyCardWriteReceipt,
  toReplyCardCounts,
  toReplyCardSnoozeReceipt,
  toReplyCardExternalReceipt,
  toWireExternalPatch,
  toWireExternalWrite,
  toMonitoring,
  toVersion,
  toReleaseCheck,
  toBackupHealth,
  toSigningKeys,
  toChannelStatus,
  toSecret,
  toSecrets,
  toSharedDoc,
  toSharedDocDetail,
  toSharedDocVersion,
  toPasskey,
  toGlobalContext,
  toBootDoc,
  toDocumentHistory,
  toTaskArtifactVersion,
  toDocumentHistoryEntry,
  toDocumentRevision,
  toDocumentSeed,
  toRoleDef,
  toRoleSummary,
  toInsight,
  toOnboardResult,
  toDeleteResult,
  toUninstallResult,
  toRuntimeLogin,
  toRuntimeUpgrade,
  toBootstrapResult,
  toTeardownHereResult,
  toMachine,
  toServerSettings,
  toTask,
  toTaskListItem,
  toTaskCount,
  toTaskPageCount,
  toTaskStepDetail,
  toTaskArtifact,
  toOutsourceWorker,
  toTaskType,
  toTaskManual,
  toTaskManualSummary,
  toWebhookEndpoint,
  toWebhookRequestLog,
  toScheduledMessage,
  toMemberResumeSummary,
  fromTaskManualPatch,
  fromTaskReassignInput,
  toThemeBundle,
  toThemeListItem,
  toThemeSet,
  toThemeSetWriteReceipt,
  toThemeWriteReceipt,
  toThemeDeleteResult,
  toLoreEntryPage,
  toLoreBudgetTargets,
} from "./mappers";
import { suggestedRepliesPatchFields } from "./suggestedReplies";
import { ownerToken, setToken } from "./auth";
import { ApiError, parseRetryAfter } from "./errors";
import { fetchDiffPair } from "./diff";
import {
  fetchExternalCard,
  fetchExternalCardBackground,
  postExternalCardAnswer,
  postExternalCardSecret,
} from "./externalCard";
import type { WireChatAttachmentInput } from "./wire";
import type { DiffParams } from "../lib/diffLink";
import {
  credentialMaySendNow,
  credentialRoute,
  whenCredentialMaySend,
  WORKER_AUTH_PARAM,
} from "../channel/channelCredential";
import {
  apiErrorFromResponse,
  client,
  credentialSwapPending,
  handleUnauthorized,
  handleUnauthorizedFor,
  isStationRefusal,
  swappingCredential,
  trackWriteInFlight,
} from "./client";
import {
  firstStreamOpening,
  streamAskedFor,
  streamDropped,
  streamLost,
  streamOpened,
} from "./firstStreamOpen";

// Auth is cross-cutting and lives in ONE place each: owner-JWT sourcing
// (localStorage `oc_token` + VITE_OC_TOKEN fallback) is api/auth.ts
// `ownerToken()`; the Bearer header + 401 → clear token + oc-auth-expired is
// the client middleware (api/client.ts). The only direct ownerToken readers
// left here are the two schema-external `?token=` paths below (SSE downlink +
// attachment URLs — they cannot carry a header).

// Materialize the bytes before sending. A File passed through openapi-fetch's
// generated `string` body type is cross-realm fragile (and can stringify to
// "[object File]"), and Safari can send a disk-backed File as an empty body
// (see uploadAttachment); an ArrayBuffer is sent as-is everywhere.
function readFileBytes(file: Blob): Promise<ArrayBuffer> {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(reader.error ?? new Error("failed to read the file"));
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(file);
  });
}

// A gated attachment blob (`/api/chat/attachment/<id>`) is fetched by a bare
// `<img src>` / download `<a href>`, which cannot carry an `Authorization`
// header → the request would 401. PERMANENTLY HAND-WRITTEN — this is a URL
// rewrite, not a fetch call; there is nothing for an OpenAPI client to type.
// Mirror the SSE downlink: ride the owner JWT as a `?token=` query param
// (service/auth.py accepts the identical query fallback for every gated route;
// the param is OUTSIDE the OpenAPI schema). A page whose requests go through the
// encrypted channel's worker gets the worker's marker instead, and the worker adds
// the credential inside the channel: the token never enters that URL, so a
// download sent past the worker carries none. Only same-origin API paths are rewritten;
// inline `data:`/`blob:` URIs (the composer's pending preview, mock mode) carry
// their bytes and need no auth, so they pass through untouched.
export function authedAttachmentUrl(url: string): string;
export function authedAttachmentUrl(url: undefined): undefined;
export function authedAttachmentUrl(url?: string): string | undefined;
export function authedAttachmentUrl(url?: string): string | undefined {
  if (!url || !url.startsWith("/")) return url;
  const u = stationUrl(url);
  if (!u) return url;
  // Not only "worker": a joined browser whose page the worker does not carry
  // yet must not put the credential in a URL either.
  if (credentialRoute() !== "direct") {
    u.searchParams.delete("token");
    u.searchParams.set(WORKER_AUTH_PARAM, "worker");
    return `${u.pathname}${u.search}`;
  }
  const t = ownerToken();
  if (!t) return url;
  // Parsed, not concatenated: a ref carrying its own "?…" or "#" must not
  // smuggle the token past the server's token-key check or into a fragment.
  u.searchParams.delete("token");
  u.searchParams.append("token", t);
  return `${u.pathname}${u.search}`;
}

// 🔴 Null when the path would name another host: the answer above is a path the
// browser resolves again, and one that starts with "//" is a host there.
function stationUrl(url: string): URL | null {
  let u: URL;
  try {
    u = new URL(url, window.location.origin);
  } catch {
    return null;
  }
  u.hash = "";
  return u.pathname.startsWith("//") ? null : u;
}

// credentialPost is the bare-fetch POST the two password endpoints share:
// public-shaped (an explicit `token` argument, not the middleware) and
// throwing the SAME ApiError the client middleware throws — but WITHOUT the
// 401 → clear-token + oc-auth-expired reaction (a wrong claim/current
// password is an inline form error, never a logout).
async function credentialPost<T = { token: string }>(
  path: string,
  body: unknown,
  token?: string,
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    await whenCredentialMaySend();
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(path, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let code = "";
    let serverMessage = "";
    try {
      const parsed: unknown = await res.json();
      const err = (parsed as { error?: { code?: unknown; message?: unknown } })
        ?.error;
      if (typeof err?.code === "string") code = err.code;
      if (typeof err?.message === "string") serverMessage = err.message;
    } catch {
      // Not JSON — keep the honest empties.
    }
    throw new ApiError(
      `http ${res.status} for POST ${path}`,
      res.status,
      code,
      serverMessage,
      parseRetryAfter(res.headers.get("Retry-After")),
    );
  }
  return (await res.json()) as T;
}

// ── shared SSE downlink (connection pool fix) ──────────────────────────────
// ONE EventSource for the whole SPA, fanned out client-side to every
// subscriber — the same shape as the mock's emitTopic fan-out. The old
// one-EventSource-per-subscriber design exhausted Chromium's 6-connections-
// per-host pool (App badge + useMembers + useMonitoring + useChat already held
// 4; each mounted inline ChatReplyCard added one more), after which EVERY
// fetch — the reply POST included — hung forever. Pinned by
// e2e_test/tests/13_reply_cards.spec.js (雙卡同房 leg).
//
// Lifecycle: the connection opens lazily on the first subscriber and is CLOSED
// when the last subscriber unsubscribes. Why close (not keep-alive):
//   1. In practice the set never empties while the SPA is up (the App shell's
//      badge hook subscribes for the app's lifetime), so this path only fires
//      on full teardown/logout — exactly when the connection should go away.
//   2. Reopening re-reads ownerToken(), so a re-login gets a fresh token
//      instead of a connection pinned to a stale JWT.
//   3. Server-side presence projects "online" from live SSE connections; a
//      subscriber-less phantom connection would misrepresent liveness.
// Reconnect: the browser's native EventSource auto-retry handles the TRANSIENT
// drops (readyState back to CONNECTING) and we never tear the connection down
// for those. It does NOT handle a PERMANENT failure: on a non-200 response, a
// wrong `Content-Type`, or a 401 the spec says the browser fails the connection
// and moves it to CLOSED **without ever retrying**. That case is ours — see
// `es.onerror` / `scheduleSseReconnect` below.
const sseSubscribers = new Set<(topic: string, delta?: SseDelta) => void>();
let sseSource: EventSource | null = null;

// ── the downlink's own health, published to the UI ─────────────────────────
// A dead downlink is INVISIBLE by construction: a stream that has stopped
// delivering deltas renders EXACTLY like a stream on which nothing has
// happened. The cockpit then shows a frozen snapshot that looks live, and the
// only way the owner finds out is by noticing that the world has gone
// implausibly quiet (owner 2026-08-21: 「有時候…要 refresh page 才會更新」).
// So the connection state is not an internal detail — it is published, and the
// app renders it (components/ConnectionBanner.tsx). Silent self-healing was
// explicitly rejected as the whole fix: it trades a visible stall for an
// invisible one, and the deltas missed while the stream was down would be gone
// with nobody the wiser. Recovery therefore ALWAYS ends in the existing full
// `resyncAll` (below), and the down period is on screen while it lasts.
//
//   "live"         — the stream is open and delivering.
//   "connecting"   — no open stream right now: first connect, the browser's own
//                    retry, or our permanent-failure retry. What is on screen
//                    may be stale.
//   "unauthorized" — the session is dead (the downlink answered 401/403, or the
//                    token is gone). We STOP retrying: hammering a server that
//                    has already said no is not recovery. `handleUnauthorized`
//                    bounces the app to the login wall.
//   "idle"         — nobody is subscribed (logged out / torn down). Not a fault.
// The state vocabulary itself lives on the seam (api/adapter.ts) — ONE
// declaration, so the mock transport and every UI reader are typed against the
// same set of words and a new state cannot be added to one side only.
let sseState: SseConnectionState = "idle";
const sseStateSubscribers = new Set<(s: SseConnectionState) => void>();

// 🔴 THE THIRD FAN-OUT. There are exactly three loops in this file that hand
// control to code we do not own (`/usr/bin/grep -n "for (const cb of"` — this
// one, `resyncAll`, and the delta fan). The other two were isolated when a
// throwing subscriber was found to be able to freeze the state machine; THIS one
// was missed, and it is the worst-placed of the three because it sits UPSTREAM
// OF THE RETRY SCHEDULER. Measured before this guard: a state subscriber that
// threw on "connecting" left the connection count at 1 after sixty seconds —
// `setSseState` threw, so `scheduleSseReconnect()` on the next line never ran,
// `sseSource` was already null, and nothing would ever reopen it.
//
// 🔑 That is THE ORIGINAL BUG OF THIS TICKET, reached through a different door:
// a cockpit frozen for good with a banner that promises a reconnect nobody
// scheduled. Two defences, because either alone is a single point of failure:
//   HERE       — no subscriber can escape this loop; and
//   CALL SITES — the mechanism runs BEFORE the broadcast, never after, so even
//                an un-isolated throw could not cancel a recovery.
function setSseState(next: SseConnectionState): void {
  if (sseState === next) return;
  sseState = next;
  for (const cb of [...sseStateSubscribers]) {
    try {
      cb(next);
    } catch (e) {
      // A listener's bug must not decide whether this app reconnects.
      console.error("sse state: subscriber threw", next, e);
    }
  }
}

/** The downlink's current health. Exported for tests and for the first render
 * of a subscriber that mounts mid-flight. */
export function sseConnectionState(): SseConnectionState {
  return sseState;
}

/** Watch the downlink's health. Fires IMMEDIATELY with the current state (a
 * subscriber that mounts while the stream is already down must not have to wait
 * for the next transition to learn that), then on every change. */
export function subscribeSseConnection(
  cb: (s: SseConnectionState) => void,
): () => void {
  sseStateSubscribers.add(cb);
  // 🔴 A FOURTH HAND-OFF TO FOREIGN CODE, and the one an enumeration misses.
  // The review that found the other three searched for `for (const cb of` —
  // correct for the three FAN-OUTS, and structurally blind to this one, which is
  // a bare call, not a loop. Found by probing the behaviour instead: a listener
  // that threw on its very first (synchronous, immediate) invocation threw out
  // of `subscribeConnection` itself, i.e. out of the subscriber's mount effect.
  // Same class, same fix. Counting by shape finds what the shape describes; the
  // denominator is only as honest as the pattern that produced it.
  try {
    cb(sseState);
  } catch (e) {
    console.error("sse state: subscriber threw on subscribe", sseState, e);
  }
  return () => {
    sseStateSubscribers.delete(cb);
  };
}

// Backoff for OUR retry (the browser's own retry needs none — it has its own).
// Escalating, capped, and deliberately not jittered: there is exactly ONE
// downlink per tab, so there is no thundering herd to spread out. The cap is
// what keeps a long outage from turning into a request flood while still
// recovering within half a minute of the server coming back.
const SSE_RETRY_DELAYS_MS = [1000, 2000, 5000, 10000, 30000] as const;
let sseRetryTimer: ReturnType<typeof setTimeout> | null = null;
let sseRetryAttempt = 0;

/** The stream stayed open but was silent for too long while the page was hidden,
 * which is how a phone resuming from the background looks; the resync waits for
 * the page to be back. A lost stream needs no flag: the next open resyncs. Not
 * cleared on last-unsubscribe: a resync too many costs a round of requests, one
 * too few leaves the screen out of date. */
let sseGapPending = false;

/** No bytes for this long (3 server heartbeats, spec/sse.md §1) on a stream
 * that is not CLOSED ⇒ treat it as half-open and rebuild it. EventSource has no
 * read timeout of its own, so without this a dead path stays OPEN forever. */
export const SSE_STALL_TIMEOUT_MS = 45_000;
const SSE_STALL_CHECK_MS = 5_000;
let sseLastDataAt = 0;
let sseStallTimer: ReturnType<typeof setInterval> | null = null;

function markSseAlive(): void {
  sseLastDataAt = Date.now();
}

/** A healthy stream is never quiet for longer than its 15 s heartbeat
 * (spec/sse.md §1); the rest is delivery slack. */
export const SSE_HEALTHY_GAP_MS = 20_000;
let sseLastResyncAt = 0;

function sseQuietTooLongSince(at: number): boolean {
  const quiet = Date.now() - at;
  return quiet < 0 || quiet > SSE_HEALTHY_GAP_MS;
}

const sseGapJustEnded = () =>
  sseQuietTooLongSince(Math.max(sseLastDataAt, sseLastResyncAt));

const pageIsVisible = () =>
  typeof document === "undefined" || document.visibilityState === "visible";

function settleSseGap(): void {
  resyncAll();
  sseGapPending = false;
}

/** Every received event comes through here, because a resumed phone can deliver
 * queued heartbeats before it fires focus: by then the last event looks recent. */
function noteSseData(): void {
  if (sseGapJustEnded()) sseGapPending = true;
  markSseAlive();
  if (sseGapPending && pageIsVisible()) settleSseGap();
}

// One return to the page can fire visibilitychange and focus; only the first
// after leaving may resync for the same reason.
let ssePageLeft = true;
let sseReturnListening = false;

function onSsePageLeave(): void {
  ssePageLeft = true;
}

function onSsePageReturn(): void {
  if (!pageIsVisible()) {
    onSsePageLeave();
    return;
  }
  const justReturned = ssePageLeft;
  ssePageLeft = false;
  if (firstStreamOpening()) return; // its reads are on their way
  const live = sseState === "live";
  if (live && sseGapPending) {
    settleSseGap();
    return;
  }
  const mayHaveMissed = !live || sseQuietTooLongSince(sseLastDataAt);
  if (!mayHaveMissed) rereadFailed();
  else if (justReturned || sseQuietTooLongSince(sseLastResyncAt)) resyncAll();
}

// visibilitychange AND focus: phones switching between apps do not fire both
// consistently.
function listenForPageReturn(): void {
  if (sseReturnListening || typeof document === "undefined") return;
  sseReturnListening = true;
  ssePageLeft = true;
  document.addEventListener("visibilitychange", onSsePageReturn);
  window.addEventListener("focus", onSsePageReturn);
  window.addEventListener("blur", onSsePageLeave);
}

function stopListeningForPageReturn(): void {
  if (!sseReturnListening) return;
  sseReturnListening = false;
  document.removeEventListener("visibilitychange", onSsePageReturn);
  window.removeEventListener("focus", onSsePageReturn);
  window.removeEventListener("blur", onSsePageLeave);
}

// Elapsed wall time, not tick counts: hidden tabs throttle intervals.
function startSseStallWatchdog(): void {
  markSseAlive();
  if (sseStallTimer !== null) return;
  sseStallTimer = setInterval(() => {
    const es = sseSource;
    if (!es || es.readyState === 2 /* CLOSED */) return;
    if (Date.now() - sseLastDataAt >= SSE_STALL_TIMEOUT_MS) {
      abandonSseSource(es);
    }
  }, SSE_STALL_CHECK_MS);
}

function stopSseStallWatchdog(): void {
  if (sseStallTimer === null) return;
  clearInterval(sseStallTimer);
  sseStallTimer = null;
}

// The CLOSED SSE topic vocabulary (spec/sse.md §3.1 / §4.1). Replayed one
// synthetic delta per topic to every subscriber on a full resync so each hook
// refetches its snapshot — see resyncAll below. New topics MUST be added here.
//
// EXPORTED so there is exactly ONE copy of the closed set in the frontend
// (T-05db node 4). There were THREE hand-copies: this one, plus transcriptions
// in hooks/sseFanout.test.tsx and api/http.sse-pool.test.ts — both now import
// THIS array. Its own correctness is no longer taken on trust either:
// api/sseResyncTopics.test.ts asserts it EQUALS the GENERATED spec/sse-topics.json
// (rendered from hub.go's sseTopics by bin/gen-sse-topics), read from the repo
// file at run time rather than transcribed.
//
// Why this matters more than it looks: a topic MISSING here fails silently —
// after a reconnect that topic never refetches, so the data is right, the
// screen is stale, and nothing errors. Do not transcribe the list anywhere
// else; a second copy is the defect relocated, not fixed.
export const SSE_RESYNC_TOPICS = [
  "member",
  "chat",
  "chat_read",
  "chat_group",
  "chat_suggested_reply",
  "settings",
  "reply_card",
  "task",
  "reminder",
  "task_manual",
  "task_manual_suggested_reply",
  "shared_doc",
  "global_context",
  "role_def",
  "insight",
  "context",
  "monitoring",
  "runtime_login",
  "runtime_upgrade",
] as const;

// listChat / listChatWindow feed only the owner's chat threads, which show a
// deleted message as 「此訊息已刪除」; the server leaves deleted rows out of
// every listing unless asked.
const CHAT_THREAD_INCLUDE_DELETED = "true";

// Owner rc-432acb8e2706: the owner's chat threads leave out the system notice a
// delete sends to the member; the chat listing carries it unless asked, because
// members still need it. (The resume summary leaves it out by default.)
const HIDE_DELETE_NOTICES = "true";

// The payload fields that name an ENTITY rather than describe one (spec/sse.md
// §2.2 lists the per-topic payload shapes). Everything else in the payload —
// `status`, `priority`, `last_read_ts`, `codename`, `name`, `desired_state` — is
// a VALUE and is dropped here, so no hook can merge one even by accident: §2.2
// forbids it because the payload lacks the server-derived DTO fields the UI
// renders. Naming an item is what makes a one-item refetch possible.
const SSE_NAME_FIELDS = ["id", "from", "to", "reader", "peer"] as const;

/** Project one frame's payload down to its identity fields. Non-string values
 * and unknown fields are dropped; a null payload (the topics that carry none)
 * yields empty names, which every subscriber reads as "refetch the lot". */
export function toSseDelta(topic: string, payload: unknown): SseDelta {
  const names: SseDeltaNames = {};
  const ids: string[] = [];
  let deletedTs: number | undefined;
  if (payload && typeof payload === "object") {
    const bag = payload as Record<string, unknown>;
    for (const field of SSE_NAME_FIELDS) {
      const v = bag[field];
      if (typeof v !== "string" || v === "") continue;
      names[field] = v;
      if (!ids.includes(v)) ids.push(v);
    }
    const r = bag.deleted_ts;
    if (topic === "chat" && typeof r === "number" && r > 0) deletedTs = r;
  }
  return deletedTs === undefined ? { topic, names, ids } : { topic, names, ids, deletedTs };
}

// Fan one synthetic delta per closed topic to EVERY current subscriber — the
// missed-gap correction. The stream has NO replay (spec §2.1): a delta emitted
// while the client wasn't receiving is gone, so the client must full-resync
// whenever it may have missed deltas: every open that follows a lost stream or a
// read sent without one (es.onopen; api/firstStreamOpen.ts keeps a loading page's
// reads out of that), a silence longer than a healthy stream allows (a mobile tab often
// PAUSES the connection in the background without a reconnect, so onopen never
// re-fires), and a return to the page with no open stream. Every delta-backed view (unread badge, roster,
// tasks, reply cards…) re-pulls its truth in ONE place. Snapshot the set: a
// callback may (un)subscribe during the fan-out.
// A resync NAMES NOTHING on purpose: the stream has no replay, so what was
// missed is unknowable and every subscriber has to re-pull its whole snapshot.
// The whole fan is SYNCHRONOUS, which is what lets a subscriber coalesce the 14
// topics into one refetch (lib/deltaSink.ts) — do not make this loop async.
//
// 🔴 EVERY CALL IS ISOLATED, and the comment this replaced is why. It used to
// say "each subscriber's refetch has its own .catch (verified per-hook), so a
// fan into an unstable network fails as keep-the-stale-value + warn, never an
// unhandled rejection" — TRUE OF REJECTED PROMISES, AND NO DEFENCE AT ALL
// AGAINST A SYNCHRONOUS THROW. A `.catch` on the refetch cannot catch a hook
// that throws while BUILDING that refetch (a bad read off a delta, a render-time
// invariant). Measured on the version this replaces: one throwing subscriber
// aborted the whole fan on the FIRST topic, so
//   1. every OTHER subscriber received nothing — a resync silently covering a
//      fraction of the app;
//   2. the throw escaped `es.onopen`, so `sseRetryAttempt` was never reset;
//   3. `setSseState("live")` never ran ⇒ THE BANNER STAYED UP OVER A HEALTHY,
//      DELIVERING STREAM.
// (3) is the one that made this worth blocking on. This whole change exists to
// make a dead connection visible; a banner that cries disconnected while the
// stream is fine is the same lie with the sign flipped, and the owner has no
// more way to see through it than before. Isolation per (topic, subscriber)
// keeps one broken hook from deciding what the other 23 know — and keeps the
// state machine's bookkeeping, which runs AFTER this returns, always reachable.
function resyncAll(): void {
  sseLastResyncAt = Date.now();
  for (const topic of SSE_RESYNC_TOPICS) {
    for (const cb of [...sseSubscribers]) {
      try {
        cb(topic, { ...toSseDelta(topic, null), resync: true });
      } catch (e) {
        // One subscriber's bug is not the other subscribers' problem, and it is
        // certainly not the connection state's problem. Report and carry on.
        //
        // ⚠️ WHAT SWALLOWING THIS COSTS, STATED PLAINLY. This app installs NO
        // error reporter — no window.onerror, no "error"/"unhandledrejection"
        // listener, no ErrorBoundary anywhere in src/ (measured). So this catch
        // is the end of the line: nothing collects it, and a hook that throws on
        // every resync will do so forever with only a console line to show for
        // it. That silence is accepted DELIBERATELY, because the alternative is
        // worse in kind, not degree: an escaping throw freezes the connection
        // state machine and lies to the owner about being disconnected. We trade
        // a quiet log for a truthful UI. `console.error`, not `.warn`, so that
        // the day something IS listening it hears this at the right severity —
        // a subscriber throwing is a bug, never an advisory.
        console.error("sse resync: subscriber threw", topic, e);
      }
    }
  }
}

/** Ask `/api/events` ITSELF what it answers, then drop the stream on the floor.
 *
 * `EventSource.onerror` carries NO status code — the spec hands the page an
 * event with nothing on it, so "the session expired" and "the server is down"
 * arrive as the same object. Guessing between them is the one thing this must
 * not do: guess "expired" and a server blip logs the owner out; guess "blip"
 * and an expired session becomes an unbounded retry loop against a server that
 * has already said no. So we ask, on the SAME URL — not on a stand-in endpoint
 * that could answer differently — and read the real status. The body is read
 * only on a 401/403, to tell whose refusal it is, and the request is aborted as
 * soon as the answer is known.
 *
 * Returns the HTTP status, or 0 when the station itself gave no answer (offline
 * / DNS / TLS / too slow, or a proxy's own 401/403) — which is emphatically NOT
 * an auth failure.
 *
 * 🔴 THE DEADLINE IS LOAD-BEARING, not politeness. This await is the ONLY thing
 * standing between an outage and the recovery loop: by the time it runs the
 * retry timer has already fired and cleared itself, and there is no EventSource
 * alive. A `fetch` that never settles — a server that accepts the connection and
 * then never sends headers, a proxy whose refusal never ends — therefore
 * does not "delay" recovery, it ENDS it: no timer, no stream, no further
 * attempt, for the rest of the session. The banner would stay up (so the failure
 * is at least visible, not silent) but the only way out would be a reload.
 * Without a deadline the abort below is pure hygiene; with one it is the escape.
 *
 * `X-OC-SSE-Probe: 1` marks this request as the probe and NOT a real stream. A
 * `fetch` can set a header and an `EventSource` cannot, which makes the header a
 * property of the thing itself rather than a guess about it — the server may
 * ignore it, and the e2e uses it to tell the two apart without leaning on the
 * browser's own request-type classification. */
export const SSE_PROBE_TIMEOUT_MS = 8000;

async function probeEventsEndpoint(): Promise<number> {
  const t = ownerToken();
  if (!t) return 401; // no token at all — the same conclusion, without a request
  const ctrl = new AbortController();
  const deadline = setTimeout(() => ctrl.abort(), SSE_PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(`/api/events?token=${encodeURIComponent(t)}`, {
      method: "GET",
      headers: { Accept: "text/event-stream", "X-OC-SSE-Probe": "1" },
      signal: ctrl.signal,
    });
    if ((res.status === 401 || res.status === 403) && !isStationRefusal(await res.json().catch(() => null))) return 0;
    return res.status;
  } catch {
    // Includes the deadline firing: a probe that timed out tells us nothing
    // about auth, so it reads exactly like "offline" — retry, log nobody out.
    return 0;
  } finally {
    clearTimeout(deadline);
    // Never consume the stream: we only ever wanted the answer. Without
    // this the probe would hold a second live SSE connection open for the rest
    // of the session, every time it succeeds.
    try {
      ctrl.abort();
    } catch {
      // Abort is best-effort — the request is already on its way out.
    }
  }
}

/** One retry of the downlink, gated on what the endpoint actually answers. */
async function attemptSseReconnect(): Promise<void> {
  // The world may have moved while the timer slept (unsubscribed, or another
  // path already reopened the stream).
  if (sseSubscribers.size === 0 || sseSource) return;
  if (!credentialMaySendNow()) {
    // Not a dead session: this joined browser's page is not carried by the
    // channel's worker (yet).
    scheduleSseReconnect();
    return;
  }
  const sent = ownerToken();
  const status = await probeEventsEndpoint();
  if (sseSubscribers.size === 0 || sseSource) return;
  if ((status === 401 || status === 403) && sent !== ownerToken()) {
    // Refused for a token this session has since replaced.
    ensureSseSource();
    if (!sseSource) scheduleSseReconnect();
    return;
  }
  if ((status === 401 || status === 403) && credentialSwapPending()) {
    scheduleSseReconnect();
    return;
  }
  if (status === 401 || status === 403) {
    // The session is dead. STOP — and say so, rather than retrying forever
    // behind a banner that promises a recovery that can never come.
    handleUnauthorized(); // clears the token + fires oc-auth-expired → login wall
    setSseState("unauthorized"); // mechanism first, broadcast second
    return;
  }
  // Anything else (200, 5xx, 0/offline) is a transport problem, not an auth
  // one: reopen.
  ensureSseSource();
  if (!ownerToken()) {
    // ensureSseSource declined: no token. Same conclusion as a 401, so it must
    // reach the same CONCLUSION — not merely the same local state. Until round
    // 4 this arm only flipped `sseState`, which left the two doors asymmetric:
    // the 401 arm fires `oc-auth-expired` and AuthGate drops the app to the
    // login wall, while this one put up a banner over an app that still looked
    // logged in. Review judged the divergent state unreachable in practice (the
    // probe answers 401 first when the token is gone), so this is hygiene, not
    // a bug fix — but "the arms agree" is the property worth keeping, and an
    // unreachable asymmetry is exactly the kind that stops being unreachable
    // when someone changes the probe.
    handleUnauthorized(); // clears the token + fires oc-auth-expired
    setSseState("unauthorized");
    return;
  }
  // Declined with the token still here: the page began waiting for the channel
  // while the probe was out. ensureSseSource opens the stream when that wait
  // ends, unless the token is gone by then; only another retry notices that.
  if (!sseSource) scheduleSseReconnect();
  // Open is not yet OPENED — es.onopen flips the state to "live" and resets the
  // backoff; a second failure lands in es.onerror and schedules the next try.
}

function scheduleSseReconnect(): void {
  if (sseRetryTimer !== null) return; // one retry in flight is enough
  const idx = Math.min(sseRetryAttempt, SSE_RETRY_DELAYS_MS.length - 1);
  sseRetryAttempt += 1;
  sseRetryTimer = setTimeout(() => {
    sseRetryTimer = null;
    void attemptSseReconnect();
  }, SSE_RETRY_DELAYS_MS[idx]);
}

function cancelSseReconnect(): void {
  if (sseRetryTimer === null) return;
  clearTimeout(sseRetryTimer);
  sseRetryTimer = null;
}

/** Drop the whole downlink back to its module-load state.
 *
 * TEST-ONLY, and the same shape as `__resetMock` in api/mock.ts. It exists
 * because the downlink is deliberately module-level singleton state: a test
 * that fails PART WAY through leaves a live fake EventSource and an armed retry
 * timer behind, and every later test in the file then measures that debris
 * instead of its own subject. Without this, one genuine failure cascades into a
 * dozen fake ones and a mutant sweep can no longer say WHICH assertion caught
 * what. Never called by the UI. */
export function __resetSseDownlinkForTests(): void {
  cancelSseReconnect();
  stopSseStallWatchdog();
  sseRetryAttempt = 0;
  sseSubscribers.clear();
  if (sseSource) {
    try {
      sseSource.close();
    } catch {
      // Already gone — nothing to do.
    }
  }
  sseSource = null;
  stopListeningForPageReturn();
  streamDropped();
  sseGapPending = false;
  sseLastResyncAt = 0;
  sseState = "idle";
  sseStateSubscribers.clear();
}

/** Give up on `es` for good and hand recovery to the retry path. Used for a CLOSED stream and
 * for a stalled one alike. */
function abandonSseSource(es: EventSource): void {
  stopSseStallWatchdog();
  try {
    es.close();
  } catch {
    // Already closed — closing twice is defined as a no-op, be defensive anyway.
  }
  sseSource = null; // release the guard that would block every rebuild
  streamLost();
  if (sseSubscribers.size === 0) {
    setSseState("idle");
    return;
  }
  // Schedule the recovery FIRST, announce it second. Telling the world we are
  // reconnecting is worthless if saying so is what stops us reconnecting.
  //
  // ⚠️ NO TEST GUARDS THIS ORDERING — said plainly so the next person does not
  // go looking for the guard, or "helpfully" swap the lines back. Measured 2×2
  // (isolation in `setSseState` × this ordering):
  //     isolation ON,  schedule-first  → recovers
  //     isolation ON,  announce-first  → recovers   ← indistinguishable
  //     isolation OFF, schedule-first  → recovers   ← THIS LINE'S VALUE
  //     isolation OFF, announce-first  → FROZEN, permanently
  // So the ordering is a genuine second line of defence — it alone saves the
  // app when the isolation is gone — and it is an EQUIVALENT MUTANT while the
  // isolation holds. Writing a test for it would mean writing one that passes
  // either way, which is the exact failure this ticket already made twice
  // (an assertion that names a property it cannot reach). Belt and braces,
  // with the braces documented instead of falsely pinned.
  //
  // 🔴 THE EQUIVALENCE IS CONDITIONAL, AND HERE IS THE CONDITION. "No test can
  // catch this" is true ONLY while the try/catch inside `setSseState` stands.
  // Read the fourth row again: the moment that isolation is removed, weakened,
  // or routed around, this ordering stops being redundant and becomes THE ONLY
  // THING between a throwing listener and a permanently frozen cockpit — and
  // at that moment it MUST be pinned by a test, because it is no longer
  // equivalent to anything. An undocumented premise is how an honest gap turns
  // into a lie six months later: the note stays, the reason for it quietly
  // stops being true, and the next reader inherits a false reassurance. So if
  // you are here because you are changing `setSseState`'s fan-out, this comment
  // is addressed to you: you are about to invalidate it.
  scheduleSseReconnect();
  setSseState("connecting");
}

/** Reopen the event stream so it is carried by whatever now handles requests:
 * one opened before this browser joined the encrypted channel keeps going to
 * the network unencrypted for as long as it stays up. */
export function restartSseDownlink(): void {
  if (sseSource) abandonSseSource(sseSource);
}

function ensureSseSource(): void {
  if (sseSource) return;
  const t = ownerToken();
  if (!t) return; // honest: gated, would 401 (callers already checked too)
  streamAskedFor();
  if (!credentialMaySendNow()) {
    void whenCredentialMaySend().then(
      () => {
        if (sseSubscribers.size > 0) ensureSseSource();
      },
      () => undefined,
    );
    return;
  }
  const es = new EventSource(`/api/events?token=${encodeURIComponent(t)}`);
  es.addEventListener("heartbeat", noteSseData);
  es.onopen = () => {
    markSseAlive();
    if (streamOpened() || sseGapPending) settleSseGap();
    sseRetryAttempt = 0; // the connection is good again; next outage starts short
    setSseState("live");
  };
  es.onerror = () => {
    // Two very different events arrive here through the same handler, and the
    // ONLY thing separating them is readyState:
    //   CONNECTING — the browser dropped the stream and is retrying it itself.
    //                Leave it alone (tearing it down here is what exhausted the
    //                connection pool before); just say we are not live.
    //   CLOSED     — the browser has GIVEN UP for good (non-200, 401, wrong
    //                content-type). Nothing will ever reopen it. `sseSource` is
    //                still non-null, so every ensureSseSource() from here on
    //                early-returns and the cockpit stays frozen forever, with
    //                no error on screen and no reconnect. This branch is the
    //                bug this whole block exists to fix.
    if (sseSource !== es) return; // a handler from a connection we already replaced
    if (es.readyState !== 2 /* CLOSED */) {
      streamLost();
      setSseState("connecting");
      return;
    }
    abandonSseSource(es);
  };
  es.onmessage = (e: MessageEvent) => {
    noteSseData();
    // The parse and the fan-out get SEPARATE handling on purpose. They used to
    // share one try/catch labelled "non-JSON keepalive/comment frame — ignore",
    // which meant a subscriber throwing mid-fan was silently filed as a malformed
    // frame: the remaining subscribers were skipped and the log said nothing that
    // pointed at the real cause. Same defect class as the one in `resyncAll`
    // above, with a misleading label on top.
    let evt: { topic?: string; data?: { payload?: unknown } } | null;
    try {
      evt = JSON.parse(e.data) as typeof evt;
    } catch {
      return; // Non-JSON keepalive/comment frame — genuinely ignorable.
    }
    // 🔴 `!evt` IS NOT REDUNDANT, and leaving it out was a REGRESSION THIS FILE
    // SHIPPED. Splitting the old single try/catch fixed a real bug (see below)
    // but narrowed the protection at the same time: the property access moved
    // OUTSIDE the try, where the old catch had been quietly covering it. And
    // `JSON.parse("null")` does not throw — it returns `null`, so a literal
    // `null` frame walked straight into `evt.topic` and threw a TypeError out of
    // `es.onmessage`. Measured: the seven other malformed shapes (`: keepalive`,
    // `5`, `"hello"`, `[1,2]`, `true`, `{"data":{}}`, empty) are all inert
    // because reading `.topic` off a non-null primitive just yields undefined.
    // `null` is the single value that is neither a parse error nor an object.
    // This path must survive ANYTHING the wire delivers, so it is pinned by
    // http.sse-malformed-frames.test.ts rather than by this comment.
    //
    // 🔴 AND TRUTHY IS NOT ENOUGH — `typeof … === "string"` is the actual
    // guard. Review round 4 probed the FIELD shapes rather than only the root
    // shapes and found `{"topic":123}`, `{"topic":{"a":1}}` and
    // `{"topic":["chat"]}`: none of them throws, so the old `!evt.topic` test
    // waved all three through, and each one then travelled the seam as a TYPE
    // LIE. `SseDelta.topic` is declared `string` and ~24 hooks compare it with
    // `===` against string literals, so a number/object/array topic is never
    // equal to anything, matches no hook, and is indistinguishable from "the
    // server sent nothing" — a silent hole rather than a loud one. The frames
    // that reach here come off a socket; the declared type is a promise this
    // boundary has to keep, not one it may assume.
    if (!evt || typeof evt.topic !== "string" || evt.topic === "") return;
    // Project the frame's payload to the identity fields it names (§2.2 —
    // never the values) so a subscriber can refetch ONE item.
    const delta = toSseDelta(evt.topic, evt.data?.payload ?? null);
    // Snapshot the set: a callback may (un)subscribe during fan-out.
    for (const cb of [...sseSubscribers]) {
      try {
        cb(evt.topic, delta);
      } catch (err) {
        // Same trade as `resyncAll` above (see the note there): nothing in this
        // app collects this, and that is the accepted price of not letting one
        // hook's throw stop a delta reaching the other subscribers.
        console.error("sse delta: subscriber threw", evt.topic, err);
      }
    }
  };
  sseSource = es;
  startSseStallWatchdog();
  // Announced only once the connection actually exists — same reason as the
  // scheduler above: the broadcast is the last thing that happens, never a step
  // the mechanism has to survive.
  setSseState("connecting");

  listenForPageReturn();
}

/** Unwrap an openapi-fetch result. The client middleware (client.ts) throws on
 * EVERY non-2xx — `http <status> for <METHOD> <path>`, the same error contract
 * the retired hand-written getJson/sendJson helpers had — so a resolved call
 * ALWAYS carries 2xx data; the cast just tells tsc what the middleware
 * guarantees. */
function unwrap<T>(res: { data?: T }): T {
  return res.data as T;
}

/** Staged attachments → the wire's `{id}` references. The generated item type
 * still lists `data_b64` because chat and task messages also take inline
 * bytes; the cockpit never sends any. */
function attachmentRefs(attachments: ChatAttachmentInput[]) {
  return attachments.map((a) => ({ id: a.id })) as unknown as WireChatAttachmentInput[];
}

/** View answer input → the wire `ReplyCardAnswerPostDTO` body. POST (answer)
 * and PUT (重新決定) share the exact same body shape. An absent option list /
 * text is sent as its honest wire default (null / ""); attachments are omitted
 * when empty — same convention as postChat.
 *
 * The indices are sorted ASCENDING here, at the seam, so ticking the same boxes
 * in a different order produces a byte-identical body. The server dedupes and
 * sorts too, but the two owners' requests would still differ on the wire, and
 * "the same decision" must not be two different payloads; duplicates collapse
 * for the same reason. An EMPTY list is NOT
 * flattened to null: `[]` is a 400 server-side and the caller means for it to
 * be, so a caller with nothing circled omits the field. */
function toAnswerBody(answer: ReplyCardAnswerInput) {
  return {
    option_idxs: answer.optionIdxs
      ? [...new Set(answer.optionIdxs)].sort((x, y) => x - y)
      : null,
    ...toOwnerWords(answer),
  };
}

/** What an answer and an addition to an external answer both carry. */
function toOwnerWords(words: ReplyCardAdditionInput) {
  const attachments = words.attachments ?? [];
  return {
    text: words.text ?? "",
    reply_excerpt: words.replyExcerpt ?? "",
    ...(attachments.length > 0
      ? {
          attachments: attachmentRefs(attachments),
        }
      : {}),
  };
}

function taskPageQueryParams(q: TaskPageQuery): {
  statuses?: string[];
  executors?: string[];
  types?: string[];
  due?: string[];
  ids?: string[];
  q?: string;
  group_by?: string;
  lane?: string;
} {
  const out: ReturnType<typeof taskPageQueryParams> = {};
  if (q.statuses && q.statuses.length > 0) out.statuses = q.statuses;
  if (q.executors && q.executors.length > 0) out.executors = q.executors;
  if (q.types && q.types.length > 0) out.types = q.types;
  if (q.due && q.due.length > 0) out.due = q.due;
  if (q.ids && q.ids.length > 0) out.ids = q.ids;
  if (q.q !== undefined && q.q.trim() !== "") out.q = q.q.trim();
  if (q.groupBy !== undefined) out.group_by = q.groupBy;
  if (q.lane !== undefined) out.lane = q.lane;
  return out;
}

function mcpConnectionFromWire(c: components["schemas"]["McpConnectionDTO"]): McpConnection {
  return {
    id: c.id,
    clientName: c.client_name,
    canRead: c.can_read,
    canWrite: c.can_write,
    allMembers: c.all_members,
    allOutsource: c.all_outsource,
    members: c.members,
    createdTs: c.created_ts,
    lastUsedTs: c.last_used_ts ?? 0,
    readable: c.readable,
    writable: c.writable,
  };
}

export const httpApi: Api = {
  async listMembers(): Promise<Member[]> {
    const wire = unwrap(await client.GET("/api/members", { params: { query: {} } }));
    return wire.map(toMember);
  },

  async getMember(id: string): Promise<Member> {
    // GET /api/members/{id} -> MemberDTO
    const wire = unwrap(
      await client.GET("/api/members/{member_id}", {
        params: { path: { member_id: id } },
      }),
    );
    return toMember(wire);
  },

  async updateMemberAvatar(
    id: string,
    file: File,
    state?: AvatarState,
  ): Promise<string> {
    const bytes = await readFileBytes(file);
    const wire = unwrap(
      await client.PUT("/api/members/{member_id}/avatar", {
        params: {
          path: { member_id: id },
          query: {
            filename: file.name || undefined,
            mime: file.type || undefined,
            state,
          },
        },
        headers: { "Content-Type": "application/octet-stream" },
        // openapi-fetch defaults to JSON serialization. The spec types binary
        // bodies as string, while browsers correctly expose them as Blob/File;
        // this serializer preserves the raw bytes on the wire.
        body: bytes as unknown as string,
        bodySerializer: (body) => body as unknown as BodyInit,
      }),
    );
    return wire.avatar_url ?? "";
  },

  async removeMemberAvatar(id: string, state?: AvatarState): Promise<void> {
    unwrap(
      await client.DELETE("/api/members/{member_id}/avatar", {
        params: { path: { member_id: id }, query: { state } },
      }),
    );
  },

  async updateOwnerAvatar(file: File): Promise<string> {
    const bytes = await readFileBytes(file);
    const wire = unwrap(
      await client.PUT("/api/owner/avatar", {
        params: {
          query: {
            filename: file.name || undefined,
            mime: file.type || undefined,
          },
        },
        headers: { "Content-Type": "application/octet-stream" },
        body: bytes as unknown as string,
        bodySerializer: (body) => body as unknown as BodyInit,
      }),
    );
    return wire.avatar_url ?? "";
  },

  async removeOwnerAvatar(): Promise<void> {
    unwrap(await client.DELETE("/api/owner/avatar", {}));
  },

  async activateMember(
    id: string,
    machineId?: string,
  ): Promise<MemberActivateResult> {
    // POST /api/members/{id}/activate {machine_id?} -> MemberActivateReceiptDTO (writes
    // desired_state=online INTENT only; server does NOT flip online). When machineId is
    // given it BINDS the agent to that machine (the field was renamed host →
    // machine_id) — the spawn/wake path and the permanent "move agent" rebind
    // both go through here. Presence contract: the caller refetches and lets
    // server-driven presence surface waking → online. The body must be a present
    // object (MemberActivateDTO) — `{}` is the honest "no machine override".
    //
    // 🔴 The response body is READ, not discarded (T-7fa1) — which is exactly why
    // T-91 gave this route a receipt of its own instead of collapsing it to
    // `{id}` like its eleven siblings. `activation_pending` is the server's only
    // report that no START went out on this attempt; a 200 alone cannot say
    // that, because the intent is persisted before any dispatch is attempted,
    // and it is computed onto the RESPONSE only — there is no row to re-read it
    // from. The field is set ONLY on that shape (never `false`), and the receipt
    // schema types it `boolean`, optional — so absent and false mean the same
    // thing and `=== true` reads the wire without inventing a default. (The
    // receipt also carries `last_op_reason`, which the cockpit does not read:
    // the notice it draws needs the bit, not the cause.)
    const body = machineId !== undefined ? { machine_id: machineId } : {};
    const wire = unwrap(
      await client.POST("/api/members/{member_id}/activate", {
        params: { path: { member_id: id } },
        body,
      }),
    );
    return { activationPending: wire.activation_pending === true };
  },

  async relocateMember(
    id: string,
    machineId: string,
  ): Promise<MemberRelocateResult> {
    // POST /api/members/{id}/relocate {machine_id} -> AgentRelocateReceiptDTO (admin-gated
    // 改機器). PLACEMENT ONLY: writes the owner-pinned desired_machine_id and runs
    // the server's event-driven reconcile (a live member migrates onto the pin;
    // an offline member re-pins for the next wake) — it NEVER touches
    // desired_state (the activate contrast: a relocate is not a wake). Does NOT
    // flip online; the caller refetches and lets server-driven presence surface
    // the migration.
    // Same read-the-response discipline as activateMember (T-7fa1), and the same
    // reason T-91 left this route a receipt with flags on it rather than a bare
    // `{id}`: `relocation_pending` is set ONLY when a decided recycle STOP/START
    // was refused by the warden it was addressed to, and it is computed onto the
    // RESPONSE only — no later read can recover it. Absent therefore means
    // "nothing was left undelivered" — NOT "the member is now running on the
    // pin"; a delivered STOP still needs the next tick's START to land.
    const wire = unwrap(
      await client.POST("/api/members/{member_id}/relocate", {
        params: { path: { member_id: id } },
        body: { machine_id: machineId },
      }),
    );
    // …and `relocation_deferred` says which of pending's two causes this is: a
    // deliberately deferred move (wind-down open) must not be alerted on.
    return {
      relocationPending: wire.relocation_pending === true,
      relocationDeferred: wire.relocation_deferred === true,
    };
  },

  async deactivateMember(id: string): Promise<void> {
    // POST /api/members/{id}/deactivate -> AgentLifecycleReceiptDTO. The write
    // answers with a bounded receipt (T-91), not the member row; the cockpit
    // refetches, exactly as it already did. Writes desired_state=offline +
    // stamps stopping_since (graceful STOP; retains the row). The handler takes
    // NO body. Caller refetches and lets server-driven presence surface
    // stopping → stopped (no optimistic state change here).
    await client.POST("/api/members/{member_id}/deactivate", {
      params: { path: { member_id: id } },
    });
  },

  async resetMemberCost(id: string): Promise<CostResetReceipt> {
    // POST /api/members/{id}/cost/reset -> CostResetDTO. Clears BOTH halves of
    // the actor's estimated spend (durable banked figure + live telemetry
    // figure) — clearing one would let the number reappear on the next read.
    // Takes no body. IRREVERSIBLE: nothing is retained server-side and there is
    // no undo route, so callers gate it behind a confirm.
    //
    // The receipt carries the PRE-reset figures: that response is the last
    // moment they exist anywhere. Nulls are passed through unchanged (null =
    // nothing was there to clear, not zero cleared). Caller refetches; the
    // 估計$ cell falls back to the dash on its own.
    const { data } = await client.POST("/api/members/{member_id}/cost/reset", {
      params: { path: { member_id: id } },
    });
    return {
      memberId: data?.member_id ?? id,
      clearedCost: data?.cleared_cost ?? null,
      clearedBankedCost: data?.cleared_banked_cost ?? null,
    };
  },

  async resetAccountCost(account: string): Promise<AccountCostResetReceipt> {
    // POST /api/accounts/cost/reset {account} -> AccountCostResetDTO. Zeroes the
    // ACCOUNT's own accumulated spend and NO member figure (owner ruling
    // rc-5c5d7c7c6dcd) — the two are separate numbers and separate buttons.
    //
    // The account key rides in the BODY, not the path: a real key contains "/"
    // and "@", and an encoded slash a proxy decodes would silently retarget an
    // irreversible call.
    //
    // IRREVERSIBLE, so callers gate it behind a confirm. The receipt carries the
    // PRE-reset figure — the last moment it exists — and null is passed through
    // unchanged (null = nothing was there to clear, not zero cleared). An
    // account nobody has reported under answers the same 200 with null rather
    // than a 404. Caller refetches monitoring; the card is folded from that read.
    const { data } = await client.POST("/api/accounts/cost/reset", {
      body: { account },
    });
    return {
      account: data?.account ?? account,
      clearedCost: data?.cleared_cost ?? null,
    };
  },

  async forceStopMember(id: string): Promise<void> {
    // POST /api/members/{id}/force-stop -> AgentLifecycleReceiptDTO (a bounded
    // receipt since T-91, not the member row). Escalates a *stopping* member
    // to an IMMEDIATE kill: the server dispatches the robust STOP straight to the
    // warden (the warden SIGKILLs). It is NOT a shortcut past a countdown — the
    // server arms none on this arm. Three things end a soft offboard and this is
    // the last rung: the agent's own report_stopped, the deadline the owner opens
    // with 加速停止 (acceleratedStopMember), and this. Takes no body. Caller
    // refetches; presence surfaces stopped.
    await client.POST("/api/members/{member_id}/force-stop", {
      params: { path: { member_id: id } },
    });
  },

  async acceleratedStopMember(id: string): Promise<void> {
    // POST /api/members/{id}/accelerated-stop -> AgentLifecycleReceiptDTO (a
    // bounded receipt since T-91, not the member row). Puts an ALREADY-OPEN
    // wind-down on the server's stop.accelerated_grace_secs clock and tells the
    // member. 409 when nothing is winding down, when there is no live session, or
    // when the member was already cut off by 強制停止 — the 409 is the contract,
    // not an edge case: it is what keeps this from being a second stop button.
    // Takes no body. Caller refetches; the member keeps its presence and gains a
    // refocus_deadline.
    await client.POST("/api/members/{member_id}/accelerated-stop", {
      params: { path: { member_id: id } },
    });
  },

  async dismissMember(id: string): Promise<void> {
    // DELETE /api/members/{id} -> AgentLifecycleReceiptDTO (a bounded receipt
    // since T-91, not the member row) for a soft delete: status=removed +
    // desired_state=offline. Caller refetches (the row drops from the roster) and
    // navigates back.
    await client.DELETE("/api/members/{member_id}", {
      params: { path: { member_id: id } },
    });
  },

  async patchMember(id: string, patch: MemberPatch): Promise<void> {
    // PATCH /api/members/{id} {name?, model?, effort?} -> AgentLifecycleReceiptDTO.
    // The write answers with a bounded receipt (T-91), not the member row; the
    // cockpit refetches, exactly as it already did — this used to parse the
    // answer into a Member that no caller ever read. PATCH semantics — only
    // supplied fields ride the body (an absent field must NOT arrive as null,
    // which the server would reject / misread). model/effort are launch intents
    // (take effect on the next wake).
    const body: {
      name?: string;
      runtime?: "claude" | "codex";
      model?: string;
      effort?: string;
    } = {};
    if (patch.name !== undefined) body.name = patch.name;
    if (patch.runtime !== undefined) body.runtime = patch.runtime;
    if (patch.model !== undefined) body.model = patch.model;
    if (patch.effort !== undefined) body.effort = patch.effort;
    unwrap(
      await client.PATCH("/api/members/{member_id}", {
        params: { path: { member_id: id } },
        body,
      }),
    );
  },

  async refocusMember(id: string): Promise<void> {
    // POST /api/members/{id}/refocus -> AgentLifecycleReceiptDTO (a bounded
    // receipt since T-91, not the member row; online-only, 409 otherwise)
    await client.POST("/api/members/{member_id}/refocus", {
      params: { path: { member_id: id } },
    });
  },

  async listWebhooks(memberId: string): Promise<WebhookEndpoint[]> {
    // GET /api/members/{id}/webhooks -> WebhookEndpointDTO[]
    const wire = unwrap(
      await client.GET("/api/members/{member_id}/webhooks", {
        params: { path: { member_id: memberId } },
      }),
    );
    return wire.map(toWebhookEndpoint);
  },

  async createWebhook(
    memberId: string,
    input: WebhookCreateInput,
  ): Promise<WebhookEndpoint> {
    // POST /api/members/{id}/webhooks {endpoint_id, purpose?, platform?,
    // signing_secret?} -> WebhookEndpointDTO
    const body: {
      endpoint_id: string;
      purpose?: string;
      platform?: "generic" | "slack" | "github";
      signing_secret?: string;
    } = {
      endpoint_id: input.endpointId,
    };
    if (input.purpose !== undefined) body.purpose = input.purpose;
    if (input.platform !== undefined) body.platform = input.platform;
    if (input.signingSecret !== undefined)
      body.signing_secret = input.signingSecret;
    const wire = unwrap(
      await client.POST("/api/members/{member_id}/webhooks", {
        params: { path: { member_id: memberId } },
        body,
      }),
    );
    return toWebhookEndpoint(wire);
  },

  async updateWebhook(
    memberId: string,
    endpointId: string,
    patch: WebhookUpdate,
  ): Promise<WebhookEndpoint> {
    // PATCH /api/members/{id}/webhooks/{endpoint_id} {status?, purpose?,
    // signing_secret?} -> WebhookEndpointDTO. PATCH semantics — only supplied
    // fields ride the body. `platform` is immutable and never sent here.
    const body: {
      status?: string;
      purpose?: string;
      signing_secret?: string;
    } = {};
    if (patch.status !== undefined) body.status = patch.status;
    if (patch.purpose !== undefined) body.purpose = patch.purpose;
    if (patch.signingSecret !== undefined)
      body.signing_secret = patch.signingSecret;
    const wire = unwrap(
      await client.PATCH("/api/members/{member_id}/webhooks/{endpoint_id}", {
        params: { path: { member_id: memberId, endpoint_id: endpointId } },
        body,
      }),
    );
    return toWebhookEndpoint(wire);
  },

  async listMcpConnections(): Promise<McpConnection[]> {
    return unwrap(await client.GET("/api/mcp-connections")).map(mcpConnectionFromWire);
  },

  async updateMcpConnection(
    connectionId: string,
    change: McpConnectionChange,
  ): Promise<McpConnection> {
    return mcpConnectionFromWire(
      unwrap(
        await client.PATCH("/api/mcp-connections/{connection_id}", {
          params: { path: { connection_id: connectionId } },
          body: {
            can_read: change.canRead,
            can_write: change.canWrite,
            all_members: change.allMembers,
            all_outsource: change.allOutsource,
            member_ids: change.memberIds,
          },
        }),
      ),
    );
  },

  async disconnectMcpTool(connectionId: string): Promise<McpConnection[]> {
    return unwrap(
      await client.DELETE("/api/mcp-connections/{connection_id}", {
        params: { path: { connection_id: connectionId } },
      }),
    ).map(mcpConnectionFromWire);
  },

  async answerMcpConsent(query: string, decision?: McpConsentDecision): Promise<McpConsent> {
    const wire = unwrap(
      await client.POST("/api/mcp-consents", {
        body: { query, ...(decision ? { decision } : {}) },
      }),
    );
    return {
      clientName: wire.client_name,
      redirectHost: wire.redirect_host,
      redirectUrl: wire.redirect_url ?? "",
      readable: wire.readable,
      writable: wire.writable,
    };
  },

  async deleteWebhook(memberId: string, endpointId: string): Promise<void> {
    // DELETE /api/members/{id}/webhooks/{endpoint_id} -> WebhookEndpointDTO (the
    // deleted row echo; the caller refetches the list).
    await client.DELETE("/api/members/{member_id}/webhooks/{endpoint_id}", {
      params: { path: { member_id: memberId, endpoint_id: endpointId } },
    });
  },

  async listWebhookRequests(
    memberId: string,
    endpointId: string,
  ): Promise<WebhookRequestLog[]> {
    // GET /api/members/{id}/webhooks/{endpoint_id}/requests ->
    // WebhookRequestLogDTO[] (last 5 raw /in requests, newest first).
    const wire = unwrap(
      await client.GET(
        "/api/members/{member_id}/webhooks/{endpoint_id}/requests",
        { params: { path: { member_id: memberId, endpoint_id: endpointId } } },
      ),
    );
    return wire.map(toWebhookRequestLog);
  },

  async listScheduledMessages(memberId: string): Promise<ScheduledMessage[]> {
    // GET /api/members/{id}/scheduled-messages -> ScheduledMessageDTO[]
    const wire = unwrap(
      await client.GET("/api/members/{member_id}/scheduled-messages", {
        params: { path: { member_id: memberId } },
      }),
    );
    return wire.map(toScheduledMessage);
  },

  async createScheduledMessage(
    memberId: string,
    input: ScheduledMessageCreateInput,
  ): Promise<{ id: string }> {
    // POST /api/members/{id}/scheduled-messages {body, cadence, timezone,
    // hour?, minute?, label?, day_of_week?, day_of_month?, custom_months?,
    // custom_days?, custom_hours?, custom_minutes?} -> ScheduledMessageReceiptDTO.
    // The write answers with a bounded receipt (T-91), not the schedule row;
    // the cockpit refetches, exactly as it already did.
    // The three unconditionally required fields always ride; every other one
    // only when supplied (an absent field must not arrive as null). `hour` and
    // `minute` left the unconditional set in T-49e7 so a `custom` schedule does
    // not have to send two values it never reads.
    //
    // 🔴 `custom_months` must keep its `undefined`/`[]` distinction all the way
    // to the socket: absent means every month, `[]` is a 422. The `!== undefined`
    // guard below is what preserves it — a `?? []` anywhere on this path would
    // turn every pre-round-2-shaped create into a server refusal.
    const body: {
      body: string;
      cadence: "daily" | "weekly" | "monthly" | "custom";
      timezone: string;
      hour?: number;
      minute?: number;
      label?: string;
      day_of_week?: number;
      day_of_month?: number;
      custom_months?: number[];
      custom_days?: number[];
      custom_hours?: number[];
      custom_minutes?: number[];
    } = {
      body: input.body,
      cadence: input.cadence,
      timezone: input.timezone,
    };
    if (input.hour !== undefined) body.hour = input.hour;
    if (input.minute !== undefined) body.minute = input.minute;
    if (input.label !== undefined) body.label = input.label;
    if (input.dayOfWeek !== undefined) body.day_of_week = input.dayOfWeek;
    if (input.dayOfMonth !== undefined) body.day_of_month = input.dayOfMonth;
    if (input.customMonths !== undefined)
      body.custom_months = input.customMonths;
    if (input.customDays !== undefined) body.custom_days = input.customDays;
    if (input.customHours !== undefined) body.custom_hours = input.customHours;
    if (input.customMinutes !== undefined)
      body.custom_minutes = input.customMinutes;
    const wire = unwrap(
      await client.POST("/api/members/{member_id}/scheduled-messages", {
        params: { path: { member_id: memberId } },
        body,
      }),
    );
    return { id: wire.id };
  },

  async updateScheduledMessage(
    memberId: string,
    scheduleId: string,
    patch: ScheduledMessageUpdate,
  ): Promise<{ id: string }> {
    // PATCH /api/members/{id}/scheduled-messages/{schedule_id} ->
    // ScheduledMessageReceiptDTO. The write answers with a bounded receipt
    // (T-91), not the schedule row; the cockpit refetches, exactly as it
    // already did. PATCH semantics — only supplied fields ride the
    // body; `id` and `member_id` are immutable and never sent.
    const body: {
      label?: string;
      body?: string;
      cadence?: "daily" | "weekly" | "monthly" | "custom";
      day_of_week?: number;
      day_of_month?: number;
      hour?: number;
      minute?: number;
      // Same undefined-vs-[] contract as on create: absent means "leave the
      // stored months alone" (or, on a switch to `custom` from a row that has
      // none, every month), `[]` means the caller asked for a schedule that
      // never fires and is refused.
      custom_months?: number[];
      custom_days?: number[];
      custom_hours?: number[];
      custom_minutes?: number[];
      timezone?: string;
      status?: "enabled" | "disabled";
    } = {};
    if (patch.label !== undefined) body.label = patch.label;
    if (patch.body !== undefined) body.body = patch.body;
    if (patch.cadence !== undefined) body.cadence = patch.cadence;
    if (patch.dayOfWeek !== undefined) body.day_of_week = patch.dayOfWeek;
    if (patch.dayOfMonth !== undefined) body.day_of_month = patch.dayOfMonth;
    if (patch.customMonths !== undefined)
      body.custom_months = patch.customMonths;
    if (patch.customDays !== undefined) body.custom_days = patch.customDays;
    if (patch.customHours !== undefined) body.custom_hours = patch.customHours;
    if (patch.customMinutes !== undefined)
      body.custom_minutes = patch.customMinutes;
    if (patch.hour !== undefined) body.hour = patch.hour;
    if (patch.minute !== undefined) body.minute = patch.minute;
    if (patch.timezone !== undefined) body.timezone = patch.timezone;
    if (patch.status !== undefined) body.status = patch.status;
    const wire = unwrap(
      await client.PATCH(
        "/api/members/{member_id}/scheduled-messages/{schedule_id}",
        {
          params: { path: { member_id: memberId, schedule_id: scheduleId } },
          body,
        },
      ),
    );
    return { id: wire.id };
  },

  async deleteScheduledMessage(
    memberId: string,
    scheduleId: string,
  ): Promise<void> {
    // DELETE /api/members/{id}/scheduled-messages/{schedule_id} ->
    // ScheduledMessageDeleteReceiptDTO. The write answers with a bounded
    // receipt (T-91) — id, member_id, deleted — not the deleted row; the row
    // is gone, so there is nothing left to echo. The caller refetches.
    await client.DELETE(
      "/api/members/{member_id}/scheduled-messages/{schedule_id}",
      { params: { path: { member_id: memberId, schedule_id: scheduleId } } },
    );
  },

  async getMemberResumeSummary(
    memberId: string,
  ): Promise<MemberResumeSummaryView> {
    // GET /api/members/{id}/resume-summary -> ResumeSummaryDTO (owner /
    // admin-agent only — an ordinary agent token gets 403). Called ONLY when
    // the panel's Resume summary section is expanded (never on panel mount).
    const wire = unwrap(
      await client.GET("/api/members/{member_id}/resume-summary", {
        params: { path: { member_id: memberId } },
      }),
    );
    return toMemberResumeSummary(wire);
  },

  async listChat(
    withId: string,
    limit?: number,
    before?: ChatCursor,
  ): Promise<ChatMessage[]> {
    // GET /api/chat?with=<id>[&limit=<n>][&before_ts=&before_id=] ->
    // ChatMessageDTO[]. `limit` mirrors the server param: omitted → the
    // server's recent window (default 30); -1 → the whole history (the M2-3
    // gallery's full-history path). `before` (T-bf82 scrollback) rides as the
    // composite keyset cursor — the server then serves the strictly-older
    // history page. Undefined params are dropped from the query by the
    // client's serializer, so the cursorless wire shape is unchanged.
    //
    // THE WIRE ANSWERS AN OBJECT (T-48): `{messages, next_cursor}`. This method
    // reads `messages` and DROPS `next_cursor` on purpose — the cockpit pages
    // with the deprecated-but-supported `before_ts`/`before_id` pair it derives
    // from the oldest row it holds, and taking the token as well would leave two
    // cursors in play with nothing saying which one wins. Moving the scrollback
    // onto `?cursor=` is its own change, with its own test surface.
    //
    // READ-ONLY on every path (T-48): GET /api/chat advances no read
    // watermark, cursor or not. Marking a conversation read is
    // POST /api/chat/mark-read only. A `peekChat` twin of this method existed
    // until T-48 to opt out of an auto-mark that no longer exists; it was
    // merged back in here rather than left standing as a second name for the
    // same request.
    const wire = unwrap(
      await client.GET("/api/chat", {
        params: {
          query: {
            with: withId,
            limit,
            before_ts: before?.beforeTs,
            before_id: before?.beforeId,
            include_deleted: CHAT_THREAD_INCLUDE_DELETED,
            hide_delete_notices: HIDE_DELETE_NOTICES,
          },
        },
      }),
    );
    return wire.messages.map(toChatMessage);
  },

  async listChatWindow(
    withId: string,
    anchor: ChatAnchor,
    limit: number,
  ): Promise<ChatMessage[]> {
    // GET /api/chat?with=<id>&limit=<n>[&start_id=][&end_id=] ->
    // ChatMessageDTO[], oldest→newest, both anchors INCLUSIVE. The undefined
    // half is dropped by the client's serializer, so sending one end alone is
    // one parameter on the wire, not an empty one.
    //
    // `limit` is REQUIRED here and is bounded 1..200 server-side on this path
    // (422 outside it) — unlike the legacy paths, which keep their own
    // "omitted = the recent window, -1 = everything" semantics. There is no
    // sensible "the whole history" reading of an anchor window, so the
    // signature does not offer one.
    //
    // READ-ONLY, like every read door on this route since T-48.
    const wire = unwrap(
      await client.GET("/api/chat", {
        params: {
          query: {
            with: withId,
            limit,
            start_id: anchor.startId,
            end_id: anchor.endId,
            include_deleted: CHAT_THREAD_INCLUDE_DELETED,
            hide_delete_notices: HIDE_DELETE_NOTICES,
          },
        },
      }),
    );
    return wire.messages.map(toChatMessage);
  },

  async getChatMessage(id: string): Promise<ChatMessage> {
    // GET /api/chat?ids=<id> -> ChatMessageDTO[] with exactly one row. The
    // server's by-ids door is all-or-nothing, so an id that names nothing is a
    // 404 for the whole call and `unwrap` throws — which is what the caller
    // wants: it has one thing to open and either opens it or says it could not.
    //
    // ⚠️ ONE ID, ON PURPOSE — see Api.getChatMessage. The endpoint takes up to
    // 20; this adapter never sends more than one, because the only caller is a
    // click on one quote row. A `listChatByIds(ids[])` shape lived here until
    // 2026-08-21 and existed to feed a background batch refetcher; that machine
    // was deleted and the plural signature was the seam it grew out of.
    const wire = unwrap(
      await client.GET("/api/chat", { params: { query: { ids: [id] } } }),
    );
    const first = wire.messages[0];
    if (!first) {
      // Defensive: the server answers 404 rather than an empty array for an
      // unknown id, so this is unreachable today. It is a throw and not a null
      // because the caller's contract is "give me the message or fail" — a null
      // here would hand it a fourth state to draw.
      throw new Error(`GET /api/chat?ids=${id} returned no row`);
    }
    return toChatMessage(first);
  },

  async searchChat(
    withId: string,
    q: string,
    cursor?: string,
  ): Promise<ChatSearchPage> {
    // No include_deleted: a deleted message still carries its body on the
    // wire, and a search hit would show the deleted text in its snippet.
    const wire = unwrap(
      await client.GET("/api/chat", {
        params: {
          query: {
            with: withId,
            q,
            limit: CHAT_SEARCH_PAGE_SIZE,
            cursor,
            hide_delete_notices: HIDE_DELETE_NOTICES,
            exclude_inter_agent: "true",
          },
        },
      }),
    );
    return {
      messages: wire.messages.map(toChatMessage),
      ...(wire.next_cursor ? { nextCursor: wire.next_cursor } : {}),
      matchCount: wire.match_count ?? wire.messages.length,
    };
  },

  async getFirstUnreadChat(withId: string): Promise<ChatMessage | null> {
    // `unread` is the STRING "true" on the wire; the unread path answers
    // oldest-first, so `limit: 1` is the first unread rather than the newest.
    const wire = unwrap(
      await client.GET("/api/chat", {
        params: { query: { unread: "true", with: withId, limit: 1 } },
      }),
    );
    const first = wire.messages[0];
    return first ? toChatMessage(first) : null;
  },

  async listChatAttachments(withId: string): Promise<GalleryAttachment[]> {
    // GET /api/chat/attachments?with=<memberId> -> ChatGalleryEntryDTO[]. The
    // M2 gallery query: the member's WHOLE attachment perspective (owner↔member
    // both directions + inter-agent threads), flattened newest→oldest with the
    // sender id + server-resolved display name per row. READ-ONLY — no
    // read-watermark side effect — as with listChat, which marks nothing
    // read either.
    const wire = unwrap(
      await client.GET("/api/chat/attachments", {
        params: { query: { with: withId } },
      }),
    );
    return wire.map(toGalleryAttachment);
  },

  async getChatAttachmentShareLink(attachmentId: string): Promise<string> {
    // GET /api/chat/attachments/{attachment_id}/share-link -> {url}: the
    // blob's serve path + its ?sig= HMAC credential (grants reading exactly
    // that one blob; no expiry, but voided when the signing key it was made
    // under leaves the ring — T-62). The caller absolutizes with the page
    // origin — the server never knows its public host.
    const wire = unwrap(
      await client.GET("/api/chat/attachments/{attachment_id}/share-link", {
        params: { path: { attachment_id: attachmentId } },
      }),
    );
    return wire.url;
  },

  async postChat(msg: {
    to: string;
    body: string;
    attachments?: ChatAttachmentInput[];
    replyTo?: string;
    replyExcerpt?: string;
    meta?: Record<string, unknown>;
  }): Promise<string> {
    // POST /api/chat {to, body, attachments?} -> ChatPostReceiptDTO. The write
    // answers with a bounded receipt (T-91) — id, ts, to, attachments — not the
    // posted message. This list read "id, ts, attachments" while a draft kept
    // `to` on the task route only; the owner overruled that at rc-f1c0fd3cf124,
    // so both chat writes answer the same four keys. The list is HAND-WRITTEN
    // with nothing asserting it against `ChatPostReceiptDTO` in
    // api/generated/schema.ts, which is the thing to read before trusting it.
    // The chat thread reconciles via its own "chat" SSE topic,
    // exactly as it already did. The server still stamps from/id/ts from the
    // verified JWT sub. Addressing is by id (msg.to is a
    // member id). Pasted images AND/OR picked files, already uploaded, ride
    // together as the `attachments` list of {id} references — all on the SAME
    // message; omitted when empty so a text-only post is unchanged. The list
    // is capped at 10 per message. Answers the new message's id.
    const attachments = msg.attachments ?? [];
    const receipt = await client.POST("/api/chat", {
      body: {
        to: msg.to,
        body: msg.body,
        // The quote link. ALWAYS SENT — "" is the wire's "replies to
        // nothing", the same shape `body` uses, and what the generated
        // request type requires. (An earlier version of this comment said the
        // field was omitted on an ordinary post; it never was, and a comment
        // describing a wire shape the code does not produce is worse than no
        // comment.) The server checks a non-empty value EXISTS — and only
        // that, since 2026-08-21 — and is the only writer of the stored link.
        reply_to: msg.replyTo ?? "",
        reply_excerpt: msg.replyExcerpt ?? "",
        // Machine-readable keys stored on the message (`ChatPostDTO.meta`).
        // OMITTED when the caller sends none, so an ordinary post's body is
        // byte-identical to what it always was. The server copies unknown keys
        // through wholesale — it deletes `reply_to` and `reply_excerpt` (the
        // params above are the only doors to them) and overwrites
        // `attachments` when the post carries any; nothing else is touched.
        ...(msg.meta ? { meta: msg.meta } : {}),
        ...(attachments.length > 0
          ? {
              attachments: attachmentRefs(attachments),
            }
          : {}),
      },
    });
    return unwrap(receipt).id;
  },

  async markChatRead(mark: {
    peer: string;
    lastReadTs: number;
  }): Promise<ChatMarkReadReceipt> {
    // POST /api/chat/mark-read {peer, last_read_ts} -> ChatMarkReadReceiptDTO.
    // The reader is stamped server-side from the verified JWT sub (anti-spoof),
    // so it is never on this wire — it is the caller. The watermark is monotonic
    // (a stale ts is a server-side no-op), and `advanced` is the only way to tell
    // that apart from a report that landed (T-133).
    const wire = unwrap(
      await client.POST("/api/chat/mark-read", {
        body: { peer: mark.peer, last_read_ts: mark.lastReadTs },
      }),
    );
    return toChatMarkReadReceipt(wire);
  },

  async deleteChatMessage(id: string): Promise<ChatMessage> {
    return toChatMessage(
      unwrap(
        await client.DELETE("/api/chat/{message_id}", {
          params: { path: { message_id: id } },
        }),
      ),
    );
  },

  async listChatReads(peer: string): Promise<ChatReadReceipt[]> {
    // GET /api/chat/reads?with=<peer> -> ChatReadDTO[]. The FE reads the peer's
    // receipt to know how far the peer has read the owner's messages.
    const wire = unwrap(
      await client.GET("/api/chat/reads", {
        params: { query: { with: peer } },
      }),
    );
    return wire.map(toChatRead);
  },

  async getChatGroups(): Promise<ChatGroupView[]> {
    return toChatGroups(unwrap(await client.GET("/api/chat/groups")));
  },

  async getChatSuggestedReplies(): Promise<Record<string, string[]>> {
    return toChatSuggestedReplies(unwrap(await client.GET("/api/chat/suggested-replies")));
  },

  async listReminders(filter: ReminderFilter): Promise<ReminderView[]> {
    const query =
      "recipientId" in filter ? { recipient_id: filter.recipientId } : { task_ids: [...filter.taskIds] };
    return unwrap(await client.GET("/api/reminders", { params: { query } })).reminders.map(toReminder);
  },

  async createReminder(reminder: ReminderCreate): Promise<ReminderView> {
    const target = "memberId" in reminder ? { member_id: reminder.memberId } : { task_id: reminder.taskId };
    return toReminder(
      unwrap(
        await client.POST("/api/reminders", {
          body: { ...target, body: reminder.body, remind_ts: reminder.remindTs },
        }),
      ),
    );
  },

  async updateReminder(id: string, change: ReminderUpdate): Promise<ReminderView> {
    return toReminder(
      unwrap(
        await client.PATCH("/api/reminders/{reminder_id}", {
          params: { path: { reminder_id: id } },
          body: { body: change.body, remind_ts: change.remindTs },
        }),
      ),
    );
  },

  async deleteReminder(id: string): Promise<void> {
    unwrap(await client.DELETE("/api/reminders/{reminder_id}", { params: { path: { reminder_id: id } } }));
  },

  async getTaskManualSuggestedReplies(): Promise<Record<string, string[]>> {
    return toTaskManualSuggestedReplies(unwrap(await client.GET("/api/task-manual-suggested-replies")));
  },

  async putTaskManualSuggestedReplies(typeKey: string, replies: string[]): Promise<string[]> {
    const stored = unwrap(
      await client.PUT("/api/task-manual-suggested-replies/{type_key}", {
        params: { path: { type_key: typeKey } },
        body: { replies },
      }),
    );
    return [...stored.replies];
  },

  async putChatSuggestedReplies(memberId: string, replies: string[]): Promise<string[]> {
    const stored = unwrap(
      await client.PUT("/api/chat/suggested-replies/{member_id}", {
        params: { path: { member_id: memberId } },
        body: { replies },
      }),
    );
    return [...stored.replies];
  },

  async putChatGroups(groups: ChatGroupWrite[]): Promise<ChatGroupView[]> {
    return toChatGroups(
      unwrap(await client.PUT("/api/chat/groups", { body: { groups: groups.map(toChatGroupWrite) } })),
    );
  },

  async listReplyCards(
    status: "waiting" | "answered" | "expired",
  ): Promise<ReplyCardRow[]> {
    // GET /api/reply-cards?status= -> ReplyCardListItemDTO[] — LIGHT rows, the
    // route's only shape (the `?view=full` projection was removed, owner
    // 2026-09-07). The pane draws these collapsed and reads the ONE card the
    // owner opens through `getReplyCard`, so a whole pane is one request and an
    // unopened card is none.
    //
    // The server order is preserved (waiting = longest-waiting first, answered =
    // last-24h newest answer first); RepliesPage orders the waiting pane by the
    // owner's 排序依據 for display.
    const rows = unwrap(
      await client.GET("/api/reply-cards", {
        params: { query: { status } },
      }),
    );
    return rows.map(toReplyCardRow);
  },

  async listExternalReplyCards(
    status: "answered" | "expired",
    page: { limit: number; beforeId?: string },
  ): Promise<ReplyCardRow[]> {
    const rows = unwrap(
      await client.GET("/api/reply-cards", {
        params: {
          query: {
            status,
            external: "true",
            limit: page.limit,
            ...(page.beforeId ? { before_id: page.beforeId } : {}),
          },
        },
      }),
    );
    return rows.map(toReplyCardRow);
  },

  async getReplyCard(id: string): Promise<ReplyCard> {
    // GET /api/reply-cards/{card_id} -> ReplyCardDTO. B3's inline chat card
    // pulls the full card (options/status/answer) from the message's
    // meta.reply_card_id; unknown id → 404 (ApiError via middleware).
    const wire = unwrap(
      await client.GET("/api/reply-cards/{card_id}", {
        params: { path: { card_id: id } },
      }),
    );
    return toReplyCard(wire);
  },

  async getReplyCardCount(): Promise<ReplyCardCounts> {
    // GET /api/reply-cards/count -> {waiting, answered, expired}. Cheap counts
    // (the nav badge's waiting; the 請示 page's recently-handled header
    // sum), refetched on every reply_card SSE delta without pulling the lists.
    return toReplyCardCounts(unwrap(await client.GET("/api/reply-cards/count")));
  },

  async getChatUnreadCount(): Promise<number> {
    // GET /api/chat/unread-count -> {unread}. The 辦公室 nav red dot's cheap
    // count path (refetched on every "chat" / "chat_read" SSE delta without
    // pulling the roster).
    const wire = unwrap(await client.GET("/api/chat/unread-count"));
    return wire.unread;
  },

  async answerReplyCard(
    id: string,
    answer: ReplyCardAnswerInput,
  ): Promise<ReplyCardWriteReceipt> {
    // POST /api/reply-cards/{card_id}/answer -> ReplyCardReceiptDTO. The write
    // answers with a bounded receipt (T-91) — status/answer/answered_ts — not
    // the whole card; the cockpit MERGES it into the card it is already
    // holding, which is what keeps a dropped SSE frame from showing an
    // answered card as waiting. (the one-shot
    // close; already-answered → 409, empty/out-of-range → 400, all thrown as
    // ApiError by the client middleware). Attachments ride the same input
    // shape as chat attachments.
    const wire = unwrap(
      await client.POST("/api/reply-cards/{card_id}/answer", {
        params: { path: { card_id: id } },
        body: toAnswerBody(answer),
      }),
    );
    return toReplyCardWriteReceipt(wire);
  },

  async reanswerReplyCard(
    id: string,
    answer: ReplyCardAnswerInput,
  ): Promise<ReplyCardWriteReceipt> {
    // PUT /api/reply-cards/{card_id}/answer -> ReplyCardReceiptDTO, merged into
    // the held card exactly as the POST twin's is (重新決定: same
    // body + validation as POST; a waiting card is a 409). Status stays
    // answered; answered_ts re-stamps server-side.
    const wire = unwrap(
      await client.PUT("/api/reply-cards/{card_id}/answer", {
        params: { path: { card_id: id } },
        body: toAnswerBody(answer),
      }),
    );
    return toReplyCardWriteReceipt(wire);
  },

  async expireReplyCard(id: string): Promise<ReplyCardWriteReceipt> {
    // POST /api/reply-cards/{card_id}/expire -> ReplyCardReceiptDTO, merged into
    // the held card exactly as the answer faces are (作廢 — the
    // terminal exit that is NOT an answer; no body). Callers: the card's own
    // AUTHOR (T-1b88, owner 2026-08-07 card rc-3ff94b116970 — revising T-6020,
    // which held this at the admin floor), the owner, or an admin agent. Someone
    // else's card → 403, answered / already-expired → 409, unknown id → 404
    // (ApiError via middleware). The cockpit only ever calls this as the owner.
    const wire = unwrap(
      await client.POST("/api/reply-cards/{card_id}/expire", {
        params: { path: { card_id: id } },
      }),
    );
    return toReplyCardWriteReceipt(wire);
  },

  async provideReplyCardSecret(id: string, value: string): Promise<ReplyCardWriteReceipt> {
    const wire = unwrap(
      await client.POST("/api/reply-cards/{card_id}/secret", {
        params: { path: { card_id: id } },
        body: { value },
      }),
    );
    return toReplyCardWriteReceipt(wire);
  },

  async snoozeReplyCard(
    id: string,
    untilTs: number | null,
  ): Promise<ReplyCardSnoozeReceipt> {
    const wire = unwrap(
      await client.PUT("/api/reply-cards/{card_id}/snooze", {
        params: { path: { card_id: id } },
        body: { snoozed_until_ts: untilTs },
      }),
    );
    return toReplyCardSnoozeReceipt(wire);
  },

  async makeReplyCardExternal(id: string, write: ReplyCardExternalWrite): Promise<ReplyCardExternalReceipt> {
    return toReplyCardExternalReceipt(
      unwrap(
        await client.POST("/api/reply-cards/{card_id}/external", {
          params: { path: { card_id: id } },
          body: toWireExternalWrite(write),
        }),
      ),
    );
  },

  async updateReplyCardExternal(id: string, change: ReplyCardExternalPatch): Promise<ReplyCardExternalReceipt> {
    return toReplyCardExternalReceipt(
      unwrap(
        await client.PATCH("/api/reply-cards/{card_id}/external", {
          params: { path: { card_id: id } },
          body: toWireExternalPatch(change),
        }),
      ),
    );
  },

  async turnBackExternalReplyCard(id: string): Promise<ReplyCardWriteReceipt> {
    return toReplyCardWriteReceipt(
      unwrap(
        await client.DELETE("/api/reply-cards/{card_id}/external", {
          params: { path: { card_id: id } },
        }),
      ),
    );
  },

  async revokeExternalLink(id: string): Promise<ReplyCardWriteReceipt> {
    return toReplyCardWriteReceipt(
      unwrap(
        await client.DELETE("/api/reply-cards/{card_id}/external-link", {
          params: { path: { card_id: id } },
        }),
      ),
    );
  },

  async confirmExternalAnswer(
    id: string,
    answeredTs: number,
    addition: ReplyCardAdditionInput = {},
  ): Promise<ReplyCardWriteReceipt> {
    const receipt = toReplyCardWriteReceipt(
      unwrap(
        await client.POST("/api/reply-cards/{card_id}/external-answer/confirm", {
          params: { path: { card_id: id } },
          body: { answered_ts: answeredTs, ...toOwnerWords(addition) },
        }),
      ),
    );
    // The receipt does not say it: an answer on this route is always an addition.
    return receipt.answer ? { ...receipt, ownerAdded: true } : receipt;
  },

  async revealExternalSecret(id: string): Promise<string> {
    return unwrap(
      await client.POST("/api/reply-cards/{card_id}/external-answer/secret/reveal", {
        params: { path: { card_id: id } },
      }),
    ).value;
  },

  async putExternalBaseUrl(baseUrl: string): Promise<void> {
    unwrap(await client.PUT("/api/external-base-url", { body: { base_url: baseUrl } }));
  },

  getExternalCard: fetchExternalCard,
  answerExternalCard: postExternalCardAnswer,
  provideExternalCardSecret: postExternalCardSecret,
  getExternalCardBackground: fetchExternalCardBackground,

  async listTasks(
    opts?: TaskPageQuery & { open?: boolean; limit?: number; offset?: number }
  ): Promise<TaskView[]> {
    // GET /api/tasks -> TaskListItemDTO[] (LIGHT: no steps/description/inputs;
    // a card hydrates its detail on expand via getTask). Every set goes out as
    // one repeated param per value (openapi-fetch's form/explode default, the
    // shape the spec declares); an EMPTY set is omitted, which is the same
    // answer as no constraint.
    const query = {
      ...taskPageQueryParams(opts ?? {}),
      ...(opts?.open ? { open: "true" } : {}),
      ...(opts?.limit !== undefined ? { limit: opts.limit } : {}),
      ...(opts?.offset !== undefined ? { offset: opts.offset } : {}),
    };
    const wire = unwrap(await client.GET("/api/tasks", { params: { query } }));
    return wire.map(toTaskListItem);
  },

  async getTask(id: string): Promise<TaskView> {
    // GET /api/tasks/{task_id} -> TaskDTO (FULL: steps/description/inputs). The
    // per-card hydration path the 任務清單 uses when a card is expanded — the
    // list itself only carries the light projection.
    const wire = unwrap(
      await client.GET("/api/tasks/{task_id}", {
        params: { path: { task_id: id } },
      }),
    );
    return toTask(wire);
  },

  async getTaskStep(
    taskId: string,
    stepId: string,
  ): Promise<TaskStepDetailView> {
    // GET /api/tasks/{task_id}/steps/{step_id} -> TaskStepDetailDTO (T-66).
    // The ONE read that carries a step note's text: getTask reports each step's
    // note_size_chars and stopped carrying the note itself, so the card opens
    // this on demand. A step that belongs to another task 404s through the
    // client middleware as an ApiError.
    const wire = unwrap(
      await client.GET("/api/tasks/{task_id}/steps/{step_id}", {
        params: { path: { task_id: taskId, step_id: stepId } },
      }),
    );
    return toTaskStepDetail(wire);
  },

  async listTaskArtifacts(taskId: string): Promise<TaskArtifactView[]> {
    // GET /api/tasks/{task_id}/artifacts -> TaskArtifactListDTO (T-66, T-92).
    // The ONLY read that carries an artifact ROW at all: getTask answers
    // `artifact_count` and nothing else — no rows, no ids, no names — so
    // anything that DRAWS an artifact, or needs its id in order to act on it,
    // opens this. One call answers the whole ticket; an unknown task 404s
    // through the client middleware as an ApiError.
    const wire = unwrap(
      await client.GET("/api/tasks/{task_id}/artifacts", {
        params: { path: { task_id: taskId } },
      }),
    );
    return (wire.artifacts ?? []).map(toTaskArtifact);
  },

  async getTaskCount(): Promise<TaskCountView> {
    // GET /api/tasks/count -> TaskCountDTO. The nav badge's cheap count path
    // (refetched on every "task" SSE delta without pulling the list); `total`
    // (T-a3e4) is the unfiltered count the 任務頁 words its empty state from.
    return toTaskCount(unwrap(await client.GET("/api/tasks/count")));
  },

  async getTaskPageCount(q: TaskPageQuery): Promise<TaskPageCountView> {
    // The same route with the page's filter. group_by always goes out — it is
    // what makes the server answer the list fields even when every set is empty.
    const query = { ...taskPageQueryParams(q), group_by: q.groupBy ?? "none" };
    return toTaskPageCount(
      unwrap(await client.GET("/api/tasks/count", { params: { query } }))
    );
  },

  async terminateTask(id: string): Promise<void> {
    // POST /api/tasks/{task_id}/mark-terminated -> TaskWriteReceiptDTO (T-182
    // renamed the route; the tool is now mark_task_terminated). The write
    // answers with a bounded receipt (T-91), not the task; the cockpit
    // refetches, exactly as it already did. The ONLY owner-side
    // status change (spec §3.7); non-terminal only (409 throws via the client
    // middleware). No body — the FE owns the double-confirm.
    await client.POST("/api/tasks/{task_id}/mark-terminated", {
      params: { path: { task_id: id } },
    });
  },

  async markTaskDone(id: string): Promise<void> {
    // POST /api/tasks/{task_id}/mark-done -> TaskWriteReceiptDTO. NO BODY —
    // the route declares none. The precondition (ready_for_done) and the authz
    // (the task's OWN executor; the owner is a 403 here) are both the server's;
    // a refusal arrives as an ApiError through the client middleware and the
    // card renders the status the 409 names.
    await client.POST("/api/tasks/{task_id}/mark-done", {
      params: { path: { task_id: id } },
    });
  },

  async forceTaskDone(id: string, reason: string): Promise<void> {
    // POST /api/tasks/{task_id}/force-done {reason?} -> TaskWriteReceiptDTO.
    //
    // 🔴 THE KEY IS OMITTED WHEN THE REASON IS BLANK, rather than sent as "".
    // Both are accepted today (the server trims and stores ""), and the wire
    // now declares `reason` optional — but sending `reason: ""` states that the
    // caller HAS a reason and it is the empty string, which is not what an
    // empty textarea means. Omitting says "no reason given", which is the thing
    // owner ruling rc-a92a6252c3bd made expressible.
    const trimmed = reason.trim();
    await client.POST("/api/tasks/{task_id}/force-done", {
      params: { path: { task_id: id } },
      body: trimmed === "" ? {} : { reason: trimmed },
    });
  },

  async markTaskDuplicate(id: string, duplicateOf: string): Promise<void> {
    // POST /api/tasks/{task_id}/mark-duplicated {duplicate_of} ->
    // TaskWriteReceiptDTO (T-182 renamed the route; the tool is now
    // mark_task_duplicated).
    // The write answers with a bounded receipt (T-91), not the task; the
    // cockpit refetches, exactly as it already did. Marks the
    // task a duplicate of the original (T-02c9); a third terminal status. The
    // server enforces the depth-1 graph (self/already-duplicated/already-an-
    // original are all 409) and rejects a closed task (409) — all throw.
    await client.POST("/api/tasks/{task_id}/mark-duplicated", {
      params: { path: { task_id: id } },
      body: { duplicate_of: duplicateOf },
    });
  },

  async setTaskPriority(id: string, priority: string): Promise<void> {
    // POST /api/tasks/{task_id}/priority {priority} -> TaskPriorityReceiptDTO.
    // high|mid|low|frozen — freeze/unfreeze ride the same knob (spec §3.3); a
    // closed task is a 409, an out-of-vocabulary value a 422 (both throw).
    // The write answers with a bounded receipt (T-a98d), not the task; the
    // cockpit refetches, exactly as it already did.
    unwrap(
      await client.POST("/api/tasks/{task_id}/priority", {
        params: { path: { task_id: id } },
        body: { priority },
      }),
    );
  },

  async setTaskDue(
    id: string,
    dueTs: number | null,
    leadMinutes?: number | null,
  ): Promise<void> {
    unwrap(
      await client.POST("/api/tasks/{task_id}/due", {
        params: { path: { task_id: id } },
        body:
          leadMinutes === undefined
            ? { due_ts: dueTs }
            : { due_ts: dueTs, due_soon_lead_minutes: leadMinutes },
      }),
    );
  },

  async updateTaskDescription(id: string, description: string): Promise<void> {
    // POST /api/tasks/{task_id}/description {description} ->
    // TaskWriteReceiptDTO (T-e271; the receipt is T-91). The write answers
    // with a bounded receipt, not the task; the cockpit refetches, exactly as
    // it already did.
    // The field is ALWAYS sent, even when empty: the wire treats an absent
    // `description` as "change nothing" and an explicit "" as "clear it", so
    // omitting it on a clear would silently turn the write into a no-op that
    // still answers 200 while changing nothing.
    //
    // No 409 branch to document here — a closed task is accepted on purpose
    // (see the adapter's note); the faces that do throw are 404 (unknown task)
    // and 403 (a caller who is neither the executor nor admin-capable).
    await client.POST("/api/tasks/{task_id}/description", {
      params: { path: { task_id: id } },
      body: { description },
    });
  },

  async updateTaskTitle(id: string, title: string): Promise<void> {
    // POST /api/tasks/{task_id}/title {title} -> TaskWriteReceiptDTO (T-2ebe;
    // the receipt is T-91). The write answers with a bounded receipt, not the
    // task; the cockpit refetches, exactly as it already did. The field is
    // ALWAYS sent for the same reason the description twin always sends its
    // own: an absent `title` is "change nothing" on the wire, so omitting it
    // would turn a write into a silent no-op that still answers 200.
    //
    // 🔴 Unlike the twin, a blank title does NOT clear the field — the server
    // answers 400 `title must not be blank`, and the caller surfaces that. The
    // seam does not pre-empt the refusal by trimming to a no-op here: inventing
    // a local refusal would hide which door said no, and a local SUCCESS would
    // be a lie. The server also trims what it stores, so the task that comes
    // back may differ from what was sent by exactly that whitespace.
    //
    // Other faces: 404 (unknown task) and 403 (neither executor nor
    // admin-capable). A closed task is accepted on purpose.
    await client.POST("/api/tasks/{task_id}/title", {
      params: { path: { task_id: id } },
      body: { title },
    });
  },

  async reassignTask(id: string, input: TaskReassignInput): Promise<void> {
    // POST /api/tasks/{task_id}/reassign {target, note?} -> TaskWriteReceiptDTO.
    // The write answers with a bounded receipt (T-91), not the task; the
    // cockpit refetches, exactly as it already did. The whole
    // handover is the server's (card expiry / step rewind / lock / notices);
    // the FE only names the target. A closed task is a 409, a bad member target
    // a 400/409 — all throw via the client middleware. The task lands under the
    // `reassigning` lock until the NEW executor calls claim_task.
    await client.POST("/api/tasks/{task_id}/reassign", {
      params: { path: { task_id: id } },
      body: fromTaskReassignInput(input),
    });
  },

  async removeTaskArtifact(taskId: string, artifactId: string): Promise<void> {
    // DELETE /api/tasks/{task_id}/artifact/{artifact_id} ->
    // TaskArtifactReceiptDTO. The owner/admin un-pin (T-3dc5); unknown
    // task/artifact → 404, wrong-task → 400 (both throw via the client
    // middleware). The write answers with a bounded receipt (T-a98d), not the
    // task; the caller refetches. The live blob is left intact, but the artifact's
    // retained versions (and the blobs only they referenced) are deleted with it.
    unwrap(
      await client.DELETE("/api/tasks/{task_id}/artifact/{artifact_id}", {
        params: { path: { task_id: taskId, artifact_id: artifactId } },
      }),
    );
  },

  async listTaskArtifactVersions(
    taskId: string,
    artifactId: string,
  ): Promise<TaskArtifactVersionView[]> {
    // GET /api/tasks/{task_id}/artifact/{artifact_id}/history ->
    // TaskArtifactVersionDTO[], newest first, at most the retained depth (the
    // server trims). Cockpit-only (T-60): the agent that just replaced a
    // deliverable already knows what it replaced. Read-only — there is no
    // restore verb to pair with it. An artifact that was never replaced answers
    // [] rather than 404; unknown task/artifact → 404, wrong-task → 400 (all
    // throw through the client middleware).
    const wire = unwrap(
      await client.GET("/api/tasks/{task_id}/artifact/{artifact_id}/history", {
        params: { path: { task_id: taskId, artifact_id: artifactId } },
      }),
    );
    return wire.map(toTaskArtifactVersion);
  },

  async postTaskMessage(id: string, msg: TaskMessageInput): Promise<void> {
    // POST /api/tasks/{task_id}/message {body, attachments?} ->
    // ChatPostReceiptDTO.
    // The server posts ONE ordinary chat message owner → the executor with the
    // task context auto-attached in meta ({task_id, task_title, task_type}).
    // Unassigned executor → 409, empty message → 400 (both throw). The write
    // answers with a bounded receipt (T-91), not the message — and nothing
    // here wanted the message anyway: the chat thread reconciles via its own
    // "chat" SSE topic.
    const attachments = msg.attachments ?? [];
    await client.POST("/api/tasks/{task_id}/message", {
      params: { path: { task_id: id } },
      body: {
        body: msg.body,
        ...(attachments.length > 0
          ? {
              attachments: attachmentRefs(attachments),
            }
          : {}),
      },
    });
  },

  async getOutsourceWorker(id: string): Promise<OutsourceWorkerView> {
    const wire = unwrap(
      await client.GET("/api/members/{member_id}", {
        params: { path: { member_id: id } },
      }),
    );
    return toOutsourceWorker(wire);
  },

  async getWorkerBootContext(id: string): Promise<string> {
    // GET /api/outsource-workers/{id}/boot-context -> WorkerBootContextDTO
    // (owner/admin-agent). The server re-runs the spawn fold over the CURRENT rows;
    // no token rides the response (a UI preview mints none).
    const wire = unwrap(
      await client.GET("/api/outsource-workers/{id}/boot-context", {
        params: { path: { id } },
      }),
    );
    return wire.context;
  },

  async listTaskTypes(): Promise<TaskTypeView[]> {
    // GET /api/task-manuals -> TaskManualListItemDTO[], narrowed to the
    // {typeKey, displayName, purpose} the type filter reads.
    //
    // T-1170: the `?view=list` escape hatch is GONE, because the light shape is
    // now what the route answers by default — an opt-in flag left the expensive
    // shape pointed at every naive caller, which is the whole reason the
    // default changed. The full-body read stays the per-type getTaskManual on
    // the settings detail page.
    const wire = unwrap(await client.GET("/api/task-manuals"));
    return wire.map(toTaskType);
  },

  async listTaskManuals(): Promise<TaskManualSummaryView[]> {
    // GET /api/task-manuals -> TaskManualDTO[] — the SAME wire read as
    // listTaskTypes. T-1170: this answer is the DIRECTORY (sop_md
    // absent, its char count and cap present), so it is mapped to the
    // summary; the 任務定義 sub-page reads its document through
    // getTaskManual.
    const wire = unwrap(await client.GET("/api/task-manuals"));
    return wire.map(toTaskManualSummary);
  },

  async getTaskManual(typeKey: string): Promise<TaskManualView> {
    // GET /api/task-manuals/{type_key} -> TaskManualDTO (404 throws).
    const wire = unwrap(
      await client.GET("/api/task-manuals/{type_key}", {
        params: { path: { type_key: typeKey } },
      }),
    );
    return toTaskManual(wire);
  },

  async createTaskManual(displayName: string): Promise<{ typeKey: string }> {
    // POST /api/task-manuals {display_name} -> TaskManualReceiptDTO. The write
    // answers with a bounded receipt (T-91), not the blank manual; the cockpit
    // refetches, exactly as it already did. T-fa76: the server MINTS the tm-
    // type_key (which is why the receipt carries it) — type_key is deliberately NOT sent (that is the deprecated
    // legacy path). Blank name → 400 (throws ApiError). On the wire null
    // assignee = absent (the owner sets the assignee via the edit face;
    // agents may not carry it at all — 403).
    const wire = unwrap(
      await client.POST("/api/task-manuals", {
        body: { type_key: null, display_name: displayName, assignee: null },
      }),
    );
    return { typeKey: wire.type_key };
  },

  async updateTaskManual(
    typeKey: string,
    patch: TaskManualPatch,
  ): Promise<void> {
    // POST /api/task-manuals/{type_key} (partial edit) -> TaskManualReceiptDTO.
    // The write answers with a bounded receipt (T-91), not the manual; the
    // cockpit refetches, exactly as it already did. On
    // the wire null = unchanged; assignee {} = unset (see fromTaskManualPatch).
    await client.POST("/api/task-manuals/{type_key}", {
      params: { path: { type_key: typeKey } },
      body: fromTaskManualPatch(patch),
    });
  },

  async deleteTaskManual(typeKey: string): Promise<void> {
    // DELETE /api/task-manuals/{type_key} -> delete receipt. OPEN tasks of
    // the type → 409 (throws — the UI surfaces the 先讓任務結束 message).
    unwrap(
      await client.DELETE("/api/task-manuals/{type_key}", {
        params: { path: { type_key: typeKey } },
      }),
    );
  },

  async resetTaskManual(typeKey: string): Promise<void> {
    unwrap(
      await client.POST("/api/task-manuals/{type_key}/reset", {
        params: { path: { type_key: typeKey } },
      }),
    );
  },

  // ── 傳承 (T-33) ──────────────────────────────────────────────────────────

  async listLoreEntries(opts?: LoreListOptions): Promise<LoreEntryPageView> {
    // GET /api/lore -> LoreEntryListDTO.
    //
    // 🔴 EVERY NARROWING IS A QUERY PARAMETER. Nothing here downloads a list and
    // filters it: the server applies the filter inside the query, before the
    // page is cut, so a count or a `dropped` taken from the answer is about the
    // whole filtered scope rather than about the rows that happened to land on
    // this page. Filtering client-side would make 「捲到底沒有了」 and 「真的沒有
    // 了」 the same picture.
    //
    // An OMITTED field is left out of the query entirely rather than sent
    // empty: "" is a value the server would have to decide the meaning of, and
    // "no filter on this axis" is not something a value can say.
    // Each axis has TWO wire spellings: the repeatable plural the multi-select
    // filters send (openapi-fetch's default form/explode serialisation — one
    // `?states=` per ticked value, the shape the spec declares) and the frozen
    // singular. Both are forwarded verbatim when given; the SERVER, not this
    // seam, applies the precedence — plural wins, singular ignored. Deciding it
    // here as well would be a second copy of the rule that could drift, and the
    // wire would then disagree with the only place the rule is enforced.
    //
    // An EMPTY set is omitted entirely rather than sent as an empty parameter:
    // it means 「所有」, and sending nothing is exactly that.
    const query: {
      scope_kind?: string;
      scope_key?: string;
      state?: string;
      author_id?: string;
      scope_kinds?: string[];
      scope_keys?: string[];
      states?: string[];
      author_ids?: string[];
      lore_types?: string[];
      entry_ids?: string[];
      q?: string;
      limit?: number;
      offset?: number;
    } = {};
    if (opts?.scopeKind) query.scope_kind = opts.scopeKind;
    if (opts?.scopeKey) query.scope_key = opts.scopeKey;
    if (opts?.state) query.state = opts.state;
    if (opts?.authorId) query.author_id = opts.authorId;
    if (opts?.scopeKinds && opts.scopeKinds.length > 0) {
      query.scope_kinds = opts.scopeKinds;
    }
    if (opts?.scopeKeys && opts.scopeKeys.length > 0) {
      query.scope_keys = opts.scopeKeys;
    }
    if (opts?.states && opts.states.length > 0) query.states = opts.states;
    if (opts?.authorIds && opts.authorIds.length > 0) {
      query.author_ids = opts.authorIds;
    }
    if (opts?.loreTypes && opts.loreTypes.length > 0) {
      query.lore_types = opts.loreTypes;
    }
    if (opts?.entryIds && opts.entryIds.length > 0) {
      query.entry_ids = opts.entryIds;
    }
    if (opts?.q && opts.q.trim() !== "") query.q = opts.q;
    if (opts?.limit !== undefined) query.limit = opts.limit;
    if (opts?.offset !== undefined) query.offset = opts.offset;
    const wire = unwrap(await client.GET("/api/lore", { params: { query } }));
    return toLoreEntryPage(wire);
  },

  async writeLoreEntry(entry: LoreEntryWrite): Promise<void> {
    // POST /api/lore -> LoreEntryWriteReceiptDTO {id, seq, scope_kind,
    // scope_key, created_ts, scope_note} — a bounded receipt, not the entry
    // (T-33). The title and the body are what this caller just sent, and for an
    // agent the second copy lands in its context window; the receipt carries
    // only what the server decided. The value is DISCARDED here for the same
    // reason postChat discards its receipt: the cockpit reconciles by
    // refetching, and a receipt dressed up as a LoreEntryView would be a
    // half-entry with the missing halves silently zeroed.
    //
    // task_id is omitted rather than sent as "" when there is none: "" and
    // absent both mean "the writer's own boot document" on this route today,
    // and sending the one that has to be special-cased is how that equivalence
    // quietly becomes load-bearing.
    const body: { title: string; body: string; task_id?: string; lore_type: string } = {
      title: entry.title,
      body: entry.body,
      lore_type: entry.loreType,
    };
    if (entry.taskId) body.task_id = entry.taskId;
    unwrap(await client.POST("/api/lore", { body }));
  },

  async setLoreEntryState(
    entryId: string,
    state: LoreEntryState,
    retireReason?: string,
  ): Promise<void> {
    // POST /api/lore/{entry_id}/state -> LoreEntryStateReceiptDTO {id, state,
    // effective_ts, updated_ts} — the bounded receipt both governance doors
    // answer. Discarded; LorePage re-reads the changed row.
    //
    // retire_reason rides only with `retired`. The server clears any stored
    // value on the other two, and this face does not send one for them either:
    // a reason travelling with 生效 would be a value the caller believes it set
    // and the server threw away, which is the shape that later reads as a bug
    // in the wrong place.
    const body: { state: string; retire_reason?: string } = { state };
    if (state === "retired" && retireReason) body.retire_reason = retireReason;
    unwrap(
      await client.POST("/api/lore/{entry_id}/state", {
        params: { path: { entry_id: entryId } },
        body,
      }),
    );
  },

  async bumpLoreEntry(entryId: string): Promise<void> {
    // POST /api/lore/{entry_id}/bump -> LoreEntryStateReceiptDTO, discarded.
    // No body: the new effective_ts is the SERVER's clock, never a time the
    // client picked, so two entries bumped from two machines still order by one
    // clock — and the receipt is where a caller that needs it reads that stamp.
    unwrap(
      await client.POST("/api/lore/{entry_id}/bump", {
        params: { path: { entry_id: entryId } },
      }),
    );
  },

  async setLoreEntryScope(
    entryId: string,
    scopeKind: LoreScopeKind,
  ): Promise<void> {
    // POST /api/lore/{entry_id}/scope -> LoreEntryScopeReceiptDTO, discarded.
    unwrap(
      await client.POST("/api/lore/{entry_id}/scope", {
        params: { path: { entry_id: entryId } },
        body: { scope_kind: scopeKind },
      }),
    );
  },

  async editLoreEntry(entryId: string, patch: LoreEntryEdit): Promise<void> {
    // PATCH /api/lore/{entry_id} -> LoreEntryEditReceiptDTO, discarded. Only
    // the fields the caller set are sent: an absent field is left unchanged.
    const body: { title?: string; body?: string; lore_type?: string } = {};
    if (patch.title !== undefined) body.title = patch.title;
    if (patch.body !== undefined) body.body = patch.body;
    if (patch.loreType !== undefined) body.lore_type = patch.loreType;
    unwrap(
      await client.PATCH("/api/lore/{entry_id}", {
        params: { path: { entry_id: entryId } },
        body,
      }),
    );
  },

  async listLoreBudgets(): Promise<LoreBudgetTargetView[]> {
    return toLoreBudgetTargets(unwrap(await client.GET("/api/lore/budgets")));
  },

  async listDocs(): Promise<DocSummaryView[]> {
    // GET /api/docs -> DocSummaryDTO[] (slug + title).
    const wire = unwrap(await client.GET("/api/docs"));
    return wire.map((d) => ({ slug: d.slug, title: d.title }));
  },

  async getDoc(slug: string): Promise<DocView> {
    // GET /api/docs/{slug} -> DocDTO (404 throws). markdown_md carries relative
    // image paths already rewritten to /api/docs/assets/ by the server.
    const wire = unwrap(
      await client.GET("/api/docs/{slug}", {
        params: { path: { slug } },
      }),
    );
    return { slug: wire.slug, title: wire.title, markdownMd: wire.markdown_md };
  },

  async getMonitoring(): Promise<MonitoringView> {
    // GET /api/monitoring -> MonitoringDTO.
    const wire = unwrap(await client.GET("/api/monitoring"));
    return toMonitoring(wire);
  },

  async patchAccount(id: string, patch: AliasPatch): Promise<void> {
    // PATCH /api/accounts/{id} {display_name} -> AliasDTO {id, display_name,
    // owner_id} (a NARROW object, not the monitoring row). We ignore the return:
    // the caller refetches monitoring for the fresh label. The client throws on
    // non-2xx (422 blank name) → the component catches and surfaces the error.
    await client.PATCH("/api/accounts/{account_id}", {
      params: { path: { account_id: id } },
      body: { display_name: patch.displayName },
    });
  },

  async patchMachine(id: string, patch: AliasPatch): Promise<void> {
    // PATCH /api/machines/{id} {display_name} -> AliasDTO (narrow; see above).
    // Return ignored; caller refetches monitoring. Throws on 422 (blank).
    await client.PATCH("/api/machines/{machine_id}", {
      params: { path: { machine_id: id } },
      body: { display_name: patch.displayName },
    });
  },

  async onboardMachine(
    displayName: string,
    opts?: OnboardOptions,
  ): Promise<OnboardResultView> {
    // POST /api/machines {display_name, ttl_days?} -> OnboardResultDTO
    // {member_id, machine_id, token, expires_in, boot_command, claim_code,
    // claim_expires_in}. boot_command embeds the short-lived single-use
    // claim_code (install.sh?code=), never the token. There is NO host
    // field anymore — a machine is created by display name only and the server
    // owns the opaque machine_id. Owner/mira governance token required (the
    // client middleware attaches the owner JWT; 401 bounces to login). ttl_days
    // is left OFF the body when absent so the server applies its own default.
    // SECURITY: the returned token/boot_command are secrets — never logged; the
    // UI renders boot_command into a copy control only.
    const body: { display_name: string; ttl_days?: number } = {
      display_name: displayName,
    };
    if (opts?.ttlDays !== undefined) body.ttl_days = opts.ttlDays;
    const wire = unwrap(await client.POST("/api/machines", { body }));
    return toOnboardResult(wire);
  },

  async listMachines(): Promise<MachineView[]> {
    // GET /api/machines -> WireMachine[] {machine_id, display_name, online}. The
    // machine registry the picker + machines panel read. Honest passthrough.
    const wire = unwrap(await client.GET("/api/machines"));
    return wire.map(toMachine);
  },

  async deleteMachine(memberId: string): Promise<DeleteResultView> {
    // DELETE /api/machines/{member_id} -> MachineDeleteResultDTO {member_id, machine_id,
    // removed}. A PURE roster soft-delete (delete ≠ uninstall ≠ stop): no warden
    // command is dispatched and there is NO teardown_command anymore. The path
    // param is the warden member_id (== machineId). Caller refetches afterwards
    // (the row drops).
    const wire = unwrap(
      await client.DELETE("/api/machines/{member_id}", {
        params: { path: { member_id: memberId } },
      }),
    );
    return toDeleteResult(wire);
  },

  async uninstallMachine(memberId: string): Promise<UninstallResultView> {
    // POST /api/machines/{member_id}/uninstall -> MachineUninstallResultDTO
    // {member_id, machine_id, dispatched}. Writes the owner intent desired_state="uninstall"
    // so the server reconcile arm drives the single `uninstall` RPC to the warden
    // (which runs `ocwarden uninstall` on its box). The record is KEPT
    // (re-installable) — the row does NOT drop. `dispatched` is TRUE when the
    // warden was online (RPC driven), FALSE when already offline. A non-2xx
    // (transport/gate) throws via the client. Caller refetches afterwards.
    const wire = unwrap(
      await client.POST("/api/machines/{member_id}/uninstall", {
        params: { path: { member_id: memberId } },
      }),
    );
    return toUninstallResult(wire);
  },

  async startRuntimeLogin(machineId: string, runtime: RuntimeLoginRuntime): Promise<RuntimeLoginView> {
    const wire = unwrap(
      await client.POST("/api/machines/{machine_id}/runtime-login", {
        params: { path: { machine_id: machineId } },
        body: { runtime },
      }),
    );
    return toRuntimeLogin(wire);
  },

  async getRuntimeLogin(machineId: string, loginId: string): Promise<RuntimeLoginView> {
    const wire = unwrap(
      await client.GET("/api/machines/{machine_id}/runtime-login/{login_id}", {
        params: { path: { machine_id: machineId, login_id: loginId } },
      }),
    );
    return toRuntimeLogin(wire);
  },

  async submitRuntimeLoginCode(
    machineId: string,
    loginId: string,
    code: string,
  ): Promise<RuntimeLoginView> {
    const wire = unwrap(
      await client.POST("/api/machines/{machine_id}/runtime-login/{login_id}/code", {
        params: { path: { machine_id: machineId, login_id: loginId } },
        body: { code },
      }),
    );
    return toRuntimeLogin(wire);
  },

  async cancelRuntimeLogin(machineId: string, loginId: string): Promise<RuntimeLoginView> {
    const wire = unwrap(
      await client.POST("/api/machines/{machine_id}/runtime-login/{login_id}/cancel", {
        params: { path: { machine_id: machineId, login_id: loginId } },
      }),
    );
    return toRuntimeLogin(wire);
  },

  async startRuntimeUpgrade(machineId: string, runtime: RuntimeUpgradeRuntime): Promise<RuntimeUpgradeView> {
    const wire = unwrap(
      await client.POST("/api/machines/{machine_id}/runtime-upgrade", {
        params: { path: { machine_id: machineId } },
        body: { runtime },
      }),
    );
    return toRuntimeUpgrade(wire);
  },

  async getRuntimeUpgrade(machineId: string, upgradeId: string): Promise<RuntimeUpgradeView> {
    const wire = unwrap(
      await client.GET("/api/machines/{machine_id}/runtime-upgrade/{upgrade_id}", {
        params: { path: { machine_id: machineId, upgrade_id: upgradeId } },
      }),
    );
    return toRuntimeUpgrade(wire);
  },

  async getMachineBootCommand(machineId: string): Promise<BootCommandView> {
    // GET /api/machines/{machine_id}/boot-command -> BootCommandDTO {machine_id,
    // boot_command, token, expires_in, claim_code, claim_expires_in}. Re-mints a
    // fresh token + one-time claim code and returns the ready-to-run boot_command
    // (which embeds the CODE — install.sh?code= — never the token). Owner-gated
    // (the client middleware attaches the owner JWT; 401 bounces to login).
    // SECURITY: we return ONLY the boot_command string (and the claim code's
    // lifetime) for the UI — token/expires_in stay on the wire and are never logged.
    const wire = unwrap(
      await client.GET("/api/machines/{machine_id}/boot-command", {
        params: { path: { machine_id: machineId } },
      }),
    );
    return { command: wire.boot_command, expiresInSecs: wire.claim_expires_in };
  },

  async getMachineInstallCommand(machineId: string): Promise<BootCommandView> {
    // POST /api/machines/install-command {machine_id} -> {command, expires_in, …}.
    const wire = unwrap(
      await client.POST("/api/machines/install-command", {
        body: { machine_id: machineId },
      }),
    );
    return { command: wire.command, expiresInSecs: wire.expires_in };
  },

  async bootstrapOnServer(machineId: string): Promise<BootstrapResultView> {
    // POST /api/machines/{machine_id}/bootstrap-here -> BootstrapResultDTO
    // {machine_id, ok, exit_code, log}. Installs THIS machine's warden on the
    // server host in one click (owner/admin-agent). A non-2xx (transport/gate) throws
    // via the client; an install that RAN but failed returns ok=false with the
    // reason in `log` (the caller surfaces it, never swallows).
    const wire = unwrap(
      await client.POST("/api/machines/{machine_id}/bootstrap-here", {
        params: { path: { machine_id: machineId } },
      }),
    );
    return toBootstrapResult(wire);
  },

  async teardownOnServer(machineId: string): Promise<TeardownHereResultView> {
    // POST /api/machines/{machine_id}/teardown-here -> TeardownHereResultDTO
    // {machine_id, ok, exit_code, log, removed}. Tears THIS machine's warden down on
    // the server host in one click (owner/admin-agent). A non-2xx (transport/gate) throws
    // via the client; a teardown that RAN but failed returns ok=false with the reason
    // in `log` and removed=false (the daemon was NOT confirmed torn down, so the
    // member row is kept — the caller surfaces the log, never swallows it).
    const wire = unwrap(
      await client.POST("/api/machines/{machine_id}/teardown-here", {
        params: { path: { machine_id: machineId } },
      }),
    );
    return toTeardownHereResult(wire);
  },

  async getVersion(): Promise<VersionView> {
    // GET /api/version -> VersionDTO.
    const wire = unwrap(await client.GET("/api/version"));
    return toVersion(wire);
  },

  async checkRelease(): Promise<ReleaseCheckView> {
    // GET /api/release/check -> ReleaseCheckDTO. The explicit 檢查更新: the
    // server asks GitHub Releases synchronously and answers up_to_date /
    // update_available / unknown (GitHub unreachable) — always a 200; only
    // transport/gate failures reject.
    const wire = unwrap(await client.GET("/api/release/check"));
    return toReleaseCheck(wire);
  },

  async getBackupHealth(): Promise<BackupHealthView> {
    // GET /api/backup-health -> BackupHealthDTO (T-da06). Its own endpoint,
    // not a field on the monitoring fold: the topbar indicator is mounted
    // app-wide, and monitoring re-fetches on every telemetry event.
    const wire = unwrap(await client.GET("/api/backup-health"));
    return toBackupHealth(wire);
  },

  async getChannelStatus(): Promise<ChannelStatusView> {
    return toChannelStatus(unwrap(await client.GET("/api/channel/status")));
  },

  async enableChannelEnforce(currentPassword: string): Promise<void> {
    await swappingCredential(async () => {
      const settled = trackWriteInFlight();
      try {
        // credentialPost: a wrong password is a 401 the panel shows inline; the
        // typed client would read it as an expired session and log out.
        const wire = await credentialPost<{ token?: string }>(
          "/api/channel/enforce",
          { current_password: currentPassword },
          ownerToken(),
        );
        // When this call turned it on, the token this session was using stopped
        // verifying; without the swap the next request logs the owner out. Already
        // on: no token, and the one held still verifies.
        if (wire.token) setToken(wire.token);
      } finally {
        settled();
      }
    });
  },

  async askLoreCleanupAssistant(): Promise<LoreCleanupAskOutcome> {
    return unwrap(await client.POST("/api/lore/cleanup/ask-assistant")).outcome;
  },

  async askChannelMigrationAssistant(): Promise<ChannelMigrationAskOutcome> {
    return unwrap(await client.POST("/api/channel/migration/ask-assistant")).outcome;
  },

  async askDiskCleanupAssistant(machineId: string): Promise<DiskCleanupAskOutcome> {
    return unwrap(
      await client.POST("/api/machines/{machine_id}/disk-cleanup/ask-assistant", { params: { path: { machine_id: machineId } } }),
    ).outcome;
  },

  async registerBrowserChannelKey(publicKey: string, label: string): Promise<BrowserChannelKeyView> {
    const wire = await swappingCredential(async () => {
      const w = unwrap(await client.POST("/api/channel/browser-key", { body: { public_key: publicKey, label } }));
      // A new station turns enforce mode on with its first browser's key
      // presented through the channel: the token this session held stopped
      // verifying, and without the swap the next request logs the owner out.
      if (w.token) setToken(w.token);
      return w;
    });
    return {
      keyId: wire.key_id,
      serverPublicKey: wire.server_public_key,
      serverFingerprint: wire.server_fingerprint,
      status: wire.status,
    };
  },

  async getSigningKeys(): Promise<SigningKeyView[]> {
    // GET /api/auth/signing-keys -> SigningKeysDTO (T-62). Owner-gated and off
    // the MCP surface: it describes the key that authenticates every caller.
    const wire = unwrap(await client.GET("/api/auth/signing-keys"));
    return toSigningKeys(wire);
  },

  async rotateSigningKey(): Promise<SigningKeyView[]> {
    // POST /api/auth/signing-keys/rotate -> the ring AFTER the rotation.
    const wire = unwrap(await client.POST("/api/auth/signing-keys/rotate"));
    return toSigningKeys(wire);
  },

  async removeSigningKey(keyId: string): Promise<SigningKeyView[]> {
    // POST /api/auth/signing-keys/{key_id}/remove -> the ring AFTER the
    // removal. 409 when the key is still signing, 404 when the id is unknown;
    // both surface as a rejected promise the card renders as its own message.
    const wire = unwrap(
      await client.POST("/api/auth/signing-keys/{key_id}/remove", {
        params: { path: { key_id: keyId } },
      }),
    );
    return toSigningKeys(wire);
  },

  async listSecrets(): Promise<SecretView[]> {
    return toSecrets(unwrap(await client.GET("/api/secrets")));
  },

  async createSecret(input: SecretCreateInput): Promise<SecretView> {
    const body = { name: input.name, value: input.value, note: input.note };
    return toSecret(unwrap(await client.POST("/api/secrets", { body })));
  },

  async updateSecret(id: string, patch: SecretUpdateInput): Promise<SecretView> {
    const body: SecretUpdateInput = {};
    if (patch.name !== undefined) body.name = patch.name;
    if (patch.note !== undefined) body.note = patch.note;
    if (patch.value !== undefined) body.value = patch.value;
    return toSecret(
      unwrap(
        await client.PATCH("/api/secrets/{secret_id}", {
          params: { path: { secret_id: id } },
          body,
        }),
      ),
    );
  },

  async deleteSecret(id: string): Promise<SecretView> {
    return toSecret(
      unwrap(
        await client.DELETE("/api/secrets/{secret_id}", {
          params: { path: { secret_id: id } },
        }),
      ),
    );
  },

  uploadAttachment(
    file: Blob,
    filename: string,
    onProgress?: (sentBytes: number) => void,
  ): Promise<string> {
    // XMLHttpRequest rather than the fetch client: fetch reports no upload
    // progress. Auth, 401 and the error envelope are handled the way the
    // client middleware handles them.
    const path = `/api/chat/attachments?filename=${encodeURIComponent(filename)}`;
    const start = async () => {
      let settled = trackWriteInFlight();
      // Safari 26.5 and later (WebKit bug 319985) can send a File picked from
      // disk as an EMPTY body, and the encrypted channel's service worker makes
      // that happen on every upload. Bytes already in memory go out intact.
      let bytes: ArrayBuffer;
      try {
        bytes = await readFileBytes(file);
      } catch (err) {
        settled();
        throw err;
      }
      // The route can change while the file is read; checking only before the
      // read would let the Bearer header leave unencrypted. Wait without the
      // write mark: the reload that frees a pending route waits for no writes.
      if (ownerToken() && !credentialMaySendNow()) {
        settled();
        await whenCredentialMaySend();
        settled = trackWriteInFlight();
      }
      return send(bytes, settled);
    };
    const send = (bytes: ArrayBuffer, settled: () => void) => new Promise<string>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", path);
      const token = ownerToken();
      if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.upload.onprogress = (e) => onProgress?.(e.loaded);
      xhr.onload = () => {
        settled();
        let body: unknown = null;
        try {
          body = JSON.parse(xhr.responseText);
        } catch {
          // Not JSON — an error keeps the honest empties; a 2xx is refused below.
        }
        if (xhr.status === 401 && isStationRefusal(body)) handleUnauthorizedFor(token);
        if (xhr.status < 200 || xhr.status >= 300) {
          reject(apiErrorFromResponse(xhr.status, "POST", path, body));
          return;
        }
        const id = (body as { id?: unknown } | null)?.id;
        if (typeof id === "string") resolve(id);
        else reject(new Error(`upload answered no attachment id for POST ${path}`));
      };
      xhr.onerror = () => {
        settled();
        reject(new TypeError(`network error for POST ${path}`));
      };
      xhr.onabort = xhr.onerror;
      xhr.send(bytes);
    });
    if (!ownerToken() || credentialMaySendNow()) return start();
    return whenCredentialMaySend().then(start);
  },

  async listSharedDocs(): Promise<SharedDocView[]> {
    const wire = unwrap(await client.GET("/api/shared-docs"));
    return wire.docs.map(toSharedDoc);
  },

  async getSharedDoc(id: string): Promise<SharedDocDetailView> {
    return toSharedDocDetail(
      unwrap(
        await client.GET("/api/shared-docs/{doc_id}", {
          params: { path: { doc_id: id } },
        }),
      ),
    );
  },

  async createSharedDoc(input: SharedDocCreateInput): Promise<string> {
    const body = {
      kind: input.kind,
      name: input.name,
      description: input.description,
      attachment_id: input.attachmentId ?? null,
      url: input.url ?? null,
    };
    return unwrap(await client.POST("/api/shared-docs", { body })).id;
  },

  async replaceSharedDoc(id: string, input: SharedDocReplaceInput): Promise<void> {
    // null and omitted are the same on this wire: the field is kept.
    const body = {
      name: input.name ?? null,
      description: input.description ?? null,
      attachment_id: input.attachmentId ?? null,
      url: input.url ?? null,
    };
    unwrap(
      await client.POST("/api/shared-docs/{doc_id}/replace", {
        params: { path: { doc_id: id } },
        body,
      }),
    );
  },

  async listSharedDocVersions(id: string): Promise<SharedDocVersionView[]> {
    const wire = unwrap(
      await client.GET("/api/shared-docs/{doc_id}/versions", {
        params: { path: { doc_id: id } },
      }),
    );
    return wire.versions.map(toSharedDocVersion);
  },

  async restoreSharedDocVersion(id: string, versionId: number): Promise<void> {
    unwrap(
      await client.POST("/api/shared-docs/{doc_id}/versions/{version_id}/restore", {
        params: { path: { doc_id: id, version_id: versionId } },
      }),
    );
  },

  async deleteSharedDoc(id: string): Promise<void> {
    unwrap(
      await client.DELETE("/api/shared-docs/{doc_id}", {
        params: { path: { doc_id: id } },
      }),
    );
  },

  async listPasskeys(): Promise<PasskeyView[]> {
    const wire = unwrap(await client.GET("/api/auth/passkeys"));
    return wire.passkeys.map(toPasskey);
  },

  async beginPasskeyRegistration(currentPassword: string): Promise<PasskeyCeremonyView> {
    // credentialPost: a wrong current password is a 401 the form shows inline;
    // the typed client would read it as an expired session and log out.
    const data = await credentialPost<{ ceremony_id: string; options: Record<string, unknown> }>(
      "/api/auth/passkeys/register/begin",
      { current_password: currentPassword },
      ownerToken(),
    );
    return { ceremonyId: data.ceremony_id, options: data.options };
  },

  async finishPasskeyRegistration(
    ceremonyId: string,
    credential: Record<string, unknown>,
    name: string,
  ): Promise<PasskeyView> {
    const wire = unwrap(
      await client.POST("/api/auth/passkeys/register/finish", {
        body: { ceremony_id: ceremonyId, credential, name },
      }),
    );
    return toPasskey(wire);
  },

  async deletePasskey(id: string): Promise<PasskeyView> {
    const wire = unwrap(
      await client.DELETE("/api/auth/passkeys/{passkey_id}", {
        params: { path: { passkey_id: id } },
      }),
    );
    return toPasskey(wire);
  },

  async getAuthStatus(): Promise<AuthStatusView> {
    // GET /api/auth/status (PUBLIC) -> AuthStatusDTO. Rides the typed client
    // (a public route never 401s, so the auth-expired middleware is inert).
    //
    // `mfa_required` is OPTIONAL on the wire so an older server keeps working;
    // absent means no second factor, which is the pre-MFA behaviour exactly.
    const wire = unwrap(await client.GET("/api/auth/status"));
    return {
      passwordSet: wire.password_set,
      mfaRequired: wire.mfa_required ?? false,
      passkeyLoginAvailable: wire.passkey_login_available ?? false,
      displayLanguage: wire.display_language ?? "",
      passwordJoinDisabled: wire.password_join_disabled ?? false,
    };
  },

  async getMfaState(): Promise<MfaStateView> {
    // Owner-gated, so the typed client is right: a 401 here really does mean the
    // session died, and bouncing the auth wall is the honest reaction.
    const wire = unwrap(await client.GET("/api/auth/mfa"));
    return { offered: wire.offered, enrolled: wire.enrolled };
  },

  async setMfaOffered(offered: boolean): Promise<MfaStateView> {
    const wire = unwrap(
      await client.POST("/api/auth/mfa/offer", { body: { offered } }),
    );
    return { offered: wire.offered, enrolled: wire.enrolled };
  },

  async enrollMfa(): Promise<MfaEnrollView> {
    // POST /api/auth/mfa/enroll (owner-gated) -> MfaStateDTO carrying the
    // PENDING secret. Rides the typed client: this one IS owner-gated, so a 401
    // here genuinely means the session died and bouncing the auth wall is right.
    const wire = unwrap(await client.POST("/api/auth/mfa/enroll"));
    return {
      secret: wire.secret ?? "",
      otpauthUri: wire.otpauth_uri ?? "",
    };
  },

  async activateMfa(password: string, code: string): Promise<void> {
    // POST /api/auth/mfa/activate. HAND-WRITTEN via credentialPost like the
    // other credential seams: a wrong password or code is an inline form error,
    // and the typed client's middleware would turn its 401 into a logout instead.
    await credentialPost<unknown>(
      "/api/auth/mfa/activate",
      { password, code },
      ownerToken(),
    );
  },

  async disableMfa(password: string, code: string): Promise<void> {
    // POST /api/auth/mfa/disable — same reasoning as activateMfa: the 401 here
    // means "wrong password or code", never "your session expired".
    await credentialPost<unknown>(
      "/api/auth/mfa/disable",
      { password, code },
      ownerToken(),
    );
  },

  async activate(
    claimToken: string,
    password: string,
    displayLanguage: "zh" | "en",
  ): Promise<void> {
    // POST /api/auth/activate (PUBLIC, claim-token gated) -> TokenDTO.
    // HAND-WRITTEN like auth.ts login(): the typed client's middleware turns
    // EVERY 401 into clear-token + oc-auth-expired, but a wrong claim token
    // must surface as an inline form error, never bounce the auth wall.
    const data = await credentialPost("/api/auth/activate", {
      claim_token: claimToken,
      password,
      display_language: displayLanguage,
    });
    setToken(data.token);
  },

  async changePassword(
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    // POST /api/auth/change-password (owner-gated) -> TokenDTO. HAND-WRITTEN
    // for the same reason as activate: a wrong CURRENT password is a 401
    // that must stay an inline form error — the client middleware would log
    // the owner out over a typo. The server revokes every pre-change owner
    // session; persisting the fresh token keeps THIS session alive.
    await swappingCredential(async () => {
      const data = await credentialPost(
        "/api/auth/change-password",
        { current_password: currentPassword, new_password: newPassword },
        ownerToken(),
      );
      setToken(data.token);
    });
  },

  async getServerSettings(): Promise<ServerSettingsView> {
    // GET /api/settings -> SettingsDTO.
    const wire = unwrap(await client.GET("/api/settings"));
    return toServerSettings(wire);
  },

  async patchServerSettings(
    patch: ServerSettingsPatch,
  ): Promise<ServerSettingsView> {
    // PATCH /api/settings {owner_token_ttl?, agent_token_ttl?, handover_pct?, outsource_max_parallel?}
    // -> SettingsDTO (the settings after the change — durable + live
    // immediately; an outsource_max_parallel outside -1..20 is a 422; -1 = 無限).
    const body: {
      owner_token_ttl?: number;
      agent_token_ttl?: number;
      handover_pct?: number;
      notice_pct?: number;
      codex_notice_round?: number;
      codex_compaction_threshold?: number;
      monitoring_refresh_seconds?: number;
      accelerated_grace_secs?: number;
      reassign_handover_timeout_secs?: number;
      runtime_login_check_interval_secs?: number;
      runtime_login_recheck_interval_secs?: number;
      disk_usage_interval_secs?: number;
      log_keep_days?: number;
      warden_credential_lifetime_secs?: number;
      outsource_max_parallel?: number;
      task_due_soon_lead_minutes?: number;
      doc_cap_chars_duty?: number;
      doc_cap_chars_insight?: number;
      doc_cap_chars_manual_sop?: number;
      doc_cap_chars_system_interaction?: number;
      doc_cap_chars_boot_sequence?: number;
      doc_cap_chars_offboard?: number;
      chat_budget_chars?: number;
      step_note_cap_chars?: number;
      secret_card_unretrieved_ttl_secs?: number;
      secret_card_retrieved_retention_secs?: number;
      lore_cap_chars_role?: number;
      lore_cap_chars_manual?: number;
      lore_cap_chars_title?: number;
      lore_cap_chars_body?: number;
      backup_retain?: number;
      backup_interval_secs?: number;
      updater_receive_beta?: boolean;
      updater_auto_update?: boolean;
      developer_mode?: boolean;
      updater_check_interval_secs?: number;
      updater_announce_features?: boolean;
      owner_name?: string;
      push_contact_email?: string;
      display_theme?: string;
      display_language?: string;
      display_wide?: boolean;
      display_seasonal_theme?: boolean;
      display_theme_schedule?: { start: string; theme: string }[];
      display_theme_set?: string;
      external_card_look?: ExternalCardLook;
      onboarding_dismissed?: boolean;
    } = {};
    if (patch.ownerTokenTtl !== undefined)
      body.owner_token_ttl = patch.ownerTokenTtl;
    if (patch.agentTokenTtl !== undefined)
      body.agent_token_ttl = patch.agentTokenTtl;
    if (patch.handoverPct !== undefined) body.handover_pct = patch.handoverPct;
    if (patch.noticePct !== undefined) body.notice_pct = patch.noticePct;
    if (patch.codexNoticeRound !== undefined)
      body.codex_notice_round = patch.codexNoticeRound;
    if (patch.codexCompactionThreshold !== undefined)
      body.codex_compaction_threshold = patch.codexCompactionThreshold;
    if (patch.monitoringRefreshSeconds !== undefined)
      body.monitoring_refresh_seconds = patch.monitoringRefreshSeconds;
    if (patch.acceleratedGraceSecs !== undefined)
      body.accelerated_grace_secs = patch.acceleratedGraceSecs;
    if (patch.reassignHandoverTimeoutSecs !== undefined)
      body.reassign_handover_timeout_secs = patch.reassignHandoverTimeoutSecs;
    if (patch.runtimeLoginCheckIntervalSecs !== undefined)
      body.runtime_login_check_interval_secs = patch.runtimeLoginCheckIntervalSecs;
    if (patch.runtimeLoginRecheckIntervalSecs !== undefined)
      body.runtime_login_recheck_interval_secs = patch.runtimeLoginRecheckIntervalSecs;
    if (patch.diskUsageIntervalSecs !== undefined)
      body.disk_usage_interval_secs = patch.diskUsageIntervalSecs;
    if (patch.logKeepDays !== undefined)
      body.log_keep_days = patch.logKeepDays;
    if (patch.wardenCredentialLifetimeSecs !== undefined)
      body.warden_credential_lifetime_secs = patch.wardenCredentialLifetimeSecs;
    if (patch.outsourceMaxParallel !== undefined) {
      body.outsource_max_parallel = patch.outsourceMaxParallel;
    }
    if (patch.taskDueSoonLeadMinutes !== undefined) {
      body.task_due_soon_lead_minutes = patch.taskDueSoonLeadMinutes;
    }
    if (patch.docCapCharsDuty !== undefined) {
      body.doc_cap_chars_duty = patch.docCapCharsDuty;
    }
    if (patch.docCapCharsInsight !== undefined) {
      body.doc_cap_chars_insight = patch.docCapCharsInsight;
    }
    if (patch.docCapCharsManualSop !== undefined) {
      body.doc_cap_chars_manual_sop = patch.docCapCharsManualSop;
    }
    if (patch.docCapCharsSystemInteraction !== undefined) {
      body.doc_cap_chars_system_interaction =
        patch.docCapCharsSystemInteraction;
    }
    if (patch.docCapCharsBootSequence !== undefined) {
      body.doc_cap_chars_boot_sequence = patch.docCapCharsBootSequence;
    }
    if (patch.docCapCharsOffboard !== undefined) {
      body.doc_cap_chars_offboard = patch.docCapCharsOffboard;
    }
    if (patch.chatBudgetChars !== undefined) {
      body.chat_budget_chars = patch.chatBudgetChars;
    }
    if (patch.stepNoteCapChars !== undefined) {
      body.step_note_cap_chars = patch.stepNoteCapChars;
    }
    if (patch.secretCardUnretrievedTtlSecs !== undefined) {
      body.secret_card_unretrieved_ttl_secs = patch.secretCardUnretrievedTtlSecs;
    }
    if (patch.secretCardRetrievedRetentionSecs !== undefined) {
      body.secret_card_retrieved_retention_secs = patch.secretCardRetrievedRetentionSecs;
    }
    if (patch.loreCapCharsRole !== undefined) {
      body.lore_cap_chars_role = patch.loreCapCharsRole;
    }
    if (patch.loreCapCharsManual !== undefined) {
      body.lore_cap_chars_manual = patch.loreCapCharsManual;
    }
    if (patch.loreCapCharsTitle !== undefined) {
      body.lore_cap_chars_title = patch.loreCapCharsTitle;
    }
    if (patch.loreCapCharsBody !== undefined) {
      body.lore_cap_chars_body = patch.loreCapCharsBody;
    }
    if (patch.backupRetain !== undefined) {
      body.backup_retain = patch.backupRetain;
    }
    if (patch.backupIntervalSecs !== undefined) {
      body.backup_interval_secs = patch.backupIntervalSecs;
    }
    if (patch.updaterReceiveBeta !== undefined) {
      body.updater_receive_beta = patch.updaterReceiveBeta;
    }
    if (patch.updaterAutoUpdate !== undefined) {
      body.updater_auto_update = patch.updaterAutoUpdate;
    }
    if (patch.developerMode !== undefined) {
      body.developer_mode = patch.developerMode;
    }
    if (patch.updaterCheckIntervalSecs !== undefined) {
      body.updater_check_interval_secs = patch.updaterCheckIntervalSecs;
    }
    if (patch.updaterAnnounceFeatures !== undefined) {
      body.updater_announce_features = patch.updaterAnnounceFeatures;
    }
    if (patch.ownerName !== undefined) body.owner_name = patch.ownerName;
    if (patch.pushContactEmail !== undefined)
      body.push_contact_email = patch.pushContactEmail;
    if (patch.displayTheme !== undefined)
      body.display_theme = patch.displayTheme;
    if (patch.displayLanguage !== undefined) {
      body.display_language = patch.displayLanguage;
    }
    if (patch.displayWide !== undefined) {
      body.display_wide = patch.displayWide;
    }
    if (patch.externalCardLook !== undefined) {
      body.external_card_look = patch.externalCardLook;
    }
    if (patch.displaySeasonalTheme !== undefined) {
      body.display_seasonal_theme = patch.displaySeasonalTheme;
    }
    if (patch.displayThemeSchedule !== undefined) {
      body.display_theme_schedule = patch.displayThemeSchedule;
    }
    if (patch.displayThemeSet !== undefined) {
      body.display_theme_set = patch.displayThemeSet;
    }
    if (patch.onboardingDismissed !== undefined) {
      body.onboarding_dismissed = patch.onboardingDismissed;
    }
    // 建議回覆 (T-122). Spread in from api/suggestedReplies.ts rather than named
    // here: the two wire field names live in exactly one module, on the write
    // side as well as the read side. An omitted list stays out of the body
    // (unchanged); an EMPTY one is sent, because [] is a legal value that
    // clears the list.
    Object.assign(body, suggestedRepliesPatchFields(patch));
    const wire = unwrap(await client.PATCH("/api/settings", { body }));
    return toServerSettings(wire);
  },

  async fetchThemeFromLink(url: string): Promise<string> {
    // POST /api/theme/fetch {url} -> {content} (T-29c7). `content` is the RAW
    // text the link served; it goes straight to the caller so the shared
    // parseImportedBundle does the parsing. Parsing here would put a second
    // theme parser on the import path.
    //
    // No pre-flight url check on this side, deliberately: the server's format
    // rule is the only one, and a stricter client rule would refuse links the
    // server accepts. 422 (bad url / too large / not a theme) and 502
    // (unreachable link) both throw via the client middleware.
    const wire = unwrap(
      await client.POST("/api/theme/fetch", { body: { url } }),
    );
    return wire.content;
  },

  async listThemes(): Promise<ThemeListItem[]> {
    // GET /api/themes -> ThemeListItemDTO[] (T-83ef) — id + name ONLY. The
    // bundles are deliberately NOT here: a theme embeds its images, so the
    // whole set is hundreds of KB to MB, and that payload is what this
    // resource exists to stop serving. One theme in full = getTheme.
    const wire = unwrap(await client.GET("/api/themes"));
    return wire.map(toThemeListItem);
  },

  async listThemeSets(): Promise<ThemeSetItem[]> {
    const wire = unwrap(await client.GET("/api/theme-sets"));
    return wire.map(toThemeSet);
  },

  async putThemeSet(set: ThemeSet): Promise<ThemeSetWriteReceipt> {
    const wire = unwrap(
      await client.PUT("/api/theme-sets/{set_id}", {
        params: { path: { set_id: set.id } },
        body: { id: set.id, name: set.name, day_parts: set.dayParts },
      }),
    );
    return toThemeSetWriteReceipt(wire);
  },

  async deleteThemeSet(id: string): Promise<ThemeSetDeleteResult> {
    const wire = unwrap(
      await client.DELETE("/api/theme-sets/{set_id}", {
        params: { path: { set_id: id } },
      }),
    );
    return { id: wire.id, deleted: wire.deleted, displayThemeSet: wire.display_theme_set };
  },

  async getTheme(id: string): Promise<ThemeBundle> {
    // GET /api/themes/{theme_id} -> ThemeBundleDTO (unknown id → 404, thrown
    // as ApiError by the client middleware).
    const wire = unwrap(
      await client.GET("/api/themes/{theme_id}", {
        params: { path: { theme_id: id } },
      }),
    );
    return toThemeBundle(wire);
  },

  async putTheme(bundle: ThemeBundle): Promise<ThemeWriteReceipt> {
    // PUT /api/themes/{theme_id} {ThemeBundleDTO} -> ThemeWriteReceiptDTO.
    // The path key IS the bundle's own id, so the server's "they must match"
    // rule (422 otherwise) cannot be broken from here. The answer is the
    // receipt, never the bundle echoed back — echoing would resend the
    // embedded images, the payload this split removes. 422 (validator /
    // create-past-cap) throws and nothing is written.
    const wire = unwrap(
      await client.PUT("/api/themes/{theme_id}", {
        params: { path: { theme_id: bundle.id } },
        body: bundle,
      }),
    );
    return toThemeWriteReceipt(wire);
  },

  async deleteTheme(id: string): Promise<ThemeDeleteResult> {
    // DELETE /api/themes/{theme_id} -> ThemeDeleteResultDTO (unknown id →
    // 404, throws). Deleting the ACTIVE theme resets display_theme to "" in
    // the same request; display_theme_reset reports it, so the caller does not
    // re-read settings to notice.
    const wire = unwrap(
      await client.DELETE("/api/themes/{theme_id}", {
        params: { path: { theme_id: id } },
      }),
    );
    return toThemeDeleteResult(wire);
  },

  async getPushPublicKey(): Promise<string> {
    const wire = unwrap(await client.GET("/api/push/public-key"));
    return wire.public_key;
  },

  async savePushSubscription(
    subscription: PushSubscriptionInput,
  ): Promise<void> {
    unwrap(
      await client.POST("/api/push/subscription", {
        body: {
          endpoint: subscription.endpoint,
          expiration_time: subscription.expirationTime,
          keys: subscription.keys,
        },
      }),
    );
  },

  async removePushSubscription(endpoint: string): Promise<void> {
    unwrap(
      await client.DELETE("/api/push/subscription", { body: { endpoint } }),
    );
  },

  async triggerUpgrade(): Promise<void> {
    // POST /api/update/upgrade — the owner's EXPLICIT trigger. A 200 means
    // the verified swap already LANDED and the server is restarting (the
    // card then watches /api/version for the new git_sha). Non-2xx rejects
    // as ApiError (409 preconditions / 502 download-verify-swap failures —
    // the old build keeps serving) — the card surfaces `.serverMessage`.
    unwrap(await client.POST("/api/update/upgrade"));
  },

  async getGlobalContext(): Promise<GlobalContextView> {
    // GET /api/global-context -> GlobalContextDTO — the 使用者自訂 (user-custom)
    // ADDITIVE block of the 3-block boot context (empty text/is_default=true when
    // never written). The other two blocks — system-interaction and
    // boot-sequence — became editable in T-791e and have their own routes; see
    // getBootDoc below.
    const wire = unwrap(await client.GET("/api/global-context"));
    return toGlobalContext(wire);
  },

  async saveGlobalContext(text: string): Promise<void> {
    // POST /api/global-context {text} -> GlobalContextReceiptDTO (whole-block
    // replace, is_default=false). The write answers with a bounded receipt
    // (T-91), not the document; the cockpit refetches, exactly as it already
    // did. NOTE the POST verb — the frozen route surface
    // registers POST, not PUT; a PUT here 405s against the real backend — and
    // is now ALSO a compile error (the schema's /api/global-context has no put).
    // allow_shrink: see saveInsight — the T-2d99 wipe guard targets blind
    // agent write-backs; the owner clearing this textarea is explicit intent.
    await client.POST("/api/global-context", {
      body: { text, allow_shrink: true },
    });
  },

  async resetGlobalContext(): Promise<void> {
    // POST /api/global-context/reset -> GlobalContextReceiptDTO (idempotent
    // tombstone → empty/is_default=true). The write answers with a bounded
    // receipt (T-91), not the document; the cockpit refetches, exactly as it
    // already did. NOTE: a dedicated POST reset route, NOT a DELETE on
    // the doc path (405 against the real backend, compile error against schema).
    await client.POST("/api/global-context/reset");
  },

  // ── boot-context / lifecycle documents (T-791e, T-3201) ─────────────────
  // ONE ROUTE FAMILY, and that is the point. These methods used to branch on
  // `kind` because the named routes had two different shapes (a singleton with
  // no key segment, and a keyed one) — composing one template string for both
  // is what produced the 404 they shipped with. T-3201 added the generic
  // `/api/boot-docs/{kind}/{key}` family, so the branch is gone: every
  // document, editable or read-only, is addressed the same way, and a tenth
  // document needs no code here at all.
  //
  // The named routes (/api/system-interaction, /api/boot-sequence/{runtime_key},
  // /api/offboard) still exist on the server for MCP callers; the cockpit no
  // longer uses them, so there is exactly one frontend path to test.

  async getBootDoc(kind: BootDocKind, key: string): Promise<BootDocView> {
    // 404 (not 400) for an unknown kind/key: the pair addresses A DOCUMENT, and
    // a document this server does not have is not found.
    return toBootDoc(
      unwrap(
        await client.GET("/api/boot-docs/{kind}/{key}", {
          params: { path: { kind, key } },
        }),
      ),
    );
  },

  async saveBootDoc(
    kind: BootDocKind,
    key: string,
    body: string,
  ): Promise<void> {
    // Replace the EDITABLE HALF, POST — same verb contract as
    // /api/global-context: NOT a PUT and NOT a DELETE-then-write.
    //
    // 🔴 `body`, NOT `text` (T-3201). The wire has no field for the read-only
    // head at all: the server joins the shipped one back on, so the cockpit
    // never composes the two halves and cannot express an edit to the one it
    // may not touch. Send back the `body` the read handed over.
    //
    // allow_shrink stays FALSE here, the opposite of saveGlobalContext. There
    // the owner clearing a textarea of their own additions is explicit intent
    // worth honouring; here the same gesture ships agents a boot sequence with
    // no instructions, and the server's refusal names the recovery path (reset
    // to the shipped default) instead. Emptying is not what this surface is
    // for — the 還原出廠版 button is.
    //
    // A read-only document refuses this with 405, and the refusal says what the
    // document IS rather than that the caller lacks a permission.
    await client.POST("/api/boot-docs/{kind}/{key}", {
      params: { path: { kind, key } },
      body: { body, allow_shrink: false },
    });
  },

  async resetBootDoc(kind: BootDocKind, key: string): Promise<void> {
    await client.POST("/api/boot-docs/{kind}/{key}/reset", {
      params: { path: { kind, key } },
    });
  },

  async listDocumentHistory(
    kind: DocumentKind,
    key: string,
  ): Promise<DocumentHistoryEntryView[]> {
    // GET /api/document-history/{kind}/{key} -> DocumentHistoryDTO[], newest
    // first, at most 3 (the server prunes).
    //
    // T-1170: the answer IS the directory — `field_chars` + `tombstoned`, no
    // text at all. A caller that wants a revision's prose names it through
    // `getDocumentRevision`.
    const wire = unwrap(
      await client.GET("/api/document-history/{kind}/{key}", {
        params: { path: { kind, key } },
      }),
    );
    return wire.map(toDocumentHistoryEntry);
  },

  async getDocumentRevision(
    kind: DocumentKind,
    key: string,
    id: number,
  ): Promise<DocumentRevisionView> {
    // GET /api/document-history/{kind}/{key}/{id} -> DocumentHistoryVersionDTO.
    // The ONE document-history read that carries text (T-1170): the list is a
    // picker, and this is the revision the reader picked. A pruned or unknown
    // id 404s exactly where the restore of that id would, so the reader can say
    // "this version could not be read" instead of drawing an empty document
    // next to a destructive button.
    const wire = unwrap(
      await client.GET("/api/document-history/{kind}/{key}/{id}", {
        params: { path: { kind, key, id } },
      }),
    );
    return toDocumentRevision(wire);
  },

  async getDocumentSeed(
    kind: DocumentKind,
    key: string,
  ): Promise<DocumentSeedView> {
    // GET /api/document-history/{kind}/{key}/seed -> DocumentSeedDTO. Reading
    // only — it is what lets 預設內容 be compared before it is restored. A
    // document with no shipped default rejects with a 404 ApiError; the caller
    // treats that as "there is nothing to compare", never as "the default is
    // empty" (for the global block, empty IS the default and comes back 200).
    const wire = unwrap(
      await client.GET("/api/document-history/{kind}/{key}/seed", {
        params: { path: { kind, key } },
      }),
    );
    return toDocumentSeed(wire);
  },

  async getDiff(params: DiffParams): Promise<DiffPairView> {
    // GET /api/diff?before=&after=[&label_before=][&label_after=][&sig=] — the
    // whole comparison in one answer. Hand-written rather than routed through
    // the typed client, because the signed flavour is answered with NO session
    // and must not be able to log the owner out; api/diff.ts owns that reason
    // and the response shape.
    return fetchDiffPair(params);
  },

  async getDiffShareLink(params: DiffParams): Promise<string> {
    // GET /api/diff/share-link?before=&after=[&label_before=][&label_after=]
    // -> {url}: the /diff page path carrying the server's ?sig= HMAC over all
    // four values. Unlike getDiff this one DOES ride the typed client — it is
    // answered only for a session, so a 401 here really is a dead session and
    // the middleware's reading of it is the right one.
    //
    // `params.sig` is deliberately not forwarded: the signature is the OUTPUT.
    // Sending one back would ask the server to sign a query that includes a
    // signature, which is not a query this route declares.
    const wire = unwrap(
      await client.GET("/api/diff/share-link", {
        params: {
          query: {
            before: params.before,
            after: params.after,
            ...(params.labelBefore ? { label_before: params.labelBefore } : {}),
            ...(params.labelAfter ? { label_after: params.labelAfter } : {}),
          },
        },
      }),
    );
    return wire.url;
  },

  async restoreDocumentHistory(
    kind: DocumentKind,
    key: string,
    id: number,
  ): Promise<DocumentHistoryView> {
    // POST /api/document-history/{kind}/{key}/{id}/restore -> the restored
    // revision DTO. This OVERWRITES the live document; a 404 (pruned id) and a
    // 400 (restoring would breach the doc size cap) both reject as ApiError so
    // the card can surface an honest failure instead of a silent no-op.
    const wire = unwrap(
      await client.POST("/api/document-history/{kind}/{key}/{id}/restore", {
        params: { path: { kind, key, id } },
      }),
    );
    return toDocumentHistory(wire);
  },

  async listRoles(): Promise<RoleSummaryView[]> {
    // GET /api/roles -> RoleDefListItemDTO[]. T-1170: the roster answer is the
    // DIRECTORY (no definition_md, only size_chars + cap_chars), so it maps to
    // the summary; the role page reads its document through getRole.
    const wire = unwrap(await client.GET("/api/roles"));
    return wire.map(toRoleSummary);
  },

  async getRole(key: string): Promise<RoleDefView> {
    // GET /api/roles/{key} -> RoleDefDTO
    const wire = unwrap(
      await client.GET("/api/roles/{role}", {
        params: { path: { role: key } },
      }),
    );
    return toRoleDef(wire);
  },

  async saveRole(key: string, patch: RolePatch): Promise<void> {
    // POST /api/roles/{key} {name?, definition_md?} -> RoleDefReceiptDTO. The
    // write answers with a bounded receipt (T-91), not the duty document; the
    // cockpit refetches, exactly as it already did. View model uses
    // camelCase (definitionMd); the wire body is snake_case (RoleDefUpdateDTO).
    await client.POST("/api/roles/{role}", {
      params: { path: { role: key } },
      body: { name: patch.name, definition_md: patch.definitionMd },
    });
  },

  async resetRole(key: string): Promise<void> {
    // POST /api/roles/{key}/reset -> RoleDefReceiptDTO (idempotent tombstone →
    // seed). The write answers with a bounded receipt (T-91), not the duty
    // document; the cockpit refetches, exactly as it already did.
    // NOTE the POST-reset route — the old DELETE verb here never matched the
    // route table (405), and DELETE /api/roles/{key} is now the custom-role
    // delete (M2-2), a destructive different verb.
    await client.POST("/api/roles/{role}/reset", {
      params: { path: { role: key } },
    });
  },

  async createRole(input: RoleCreateInput): Promise<RoleCreateResult> {
    // POST /api/roles {name, member_name?, model?, effort?} ->
    // RoleCreateResultDTO — since T-91 a bounded receipt naming the two things
    // the server minted ({role_key, member_id, ...}), NOT the whole role and
    // member objects; the cockpit refetches. One custom role + its ONE founding
    // member per call; the server mints both ids; the member starts offline.
    // member_name omitted ⇒ the server picks a fresh pool name (M2 隨機成員名).
    const body: {
      name: string;
      member_name?: string;
      runtime?: "claude" | "codex";
      model?: string;
      effort?: string;
    } = { name: input.name };
    if (input.memberName !== undefined) body.member_name = input.memberName;
    if (input.runtime !== undefined) body.runtime = input.runtime;
    if (input.model !== undefined) body.model = input.model;
    if (input.effort !== undefined) body.effort = input.effort;
    const wire = unwrap(await client.POST("/api/roles", { body }));
    return {
      roleKey: wire.role_key,
      memberId: wire.member_id,
      memberName: wire.member_name,
    };
  },

  async deleteRole(key: string): Promise<void> {
    // DELETE /api/roles/{key} -> RoleDeleteResultDTO. Deletes a CUSTOM role and
    // dismisses its members (seed → 403, online member → 409 — both throw an
    // ApiError via the client middleware; the caller branches on `.status` via
    // isHttpStatus (api/errors.ts) to surface 「有成員在線上，無法刪除」). The
    // receipt is not needed by the UI — the caller refetches roles + members.
    await client.DELETE("/api/roles/{role}", {
      params: { path: { role: key } },
    });
  },

  async getMemberBootContext(memberId: string): Promise<string> {
    const wire = unwrap(
      await client.GET("/api/members/{member_id}/boot-context", {
        params: { path: { member_id: memberId } },
      }),
    );
    return wire.context;
  },

  async getInsight(roleKey: string): Promise<InsightView> {
    // GET /api/insight/{role_key} -> InsightDTO (T-3809). PER-ROLE doc keyed on
    // the BARE role_key, and there
    // IS a PER-ROLE file seed (T-e1e3). An untouched doc for a role that ships
    // one — today only `assistant`, from seeds/insight_assistant.md — comes
    // back with the FACTORY text and is_default true; only a role with no seed
    // file reads text "" with is_default true.
    // READ is unrestricted by owner ruling — insight is SEPARATE, not private.
    const wire = unwrap(
      await client.GET("/api/insight/{role_key}", {
        params: { path: { role_key: roleKey } },
      }),
    );
    return toInsight(wire);
  },

  async saveInsight(roleKey: string, text: string): Promise<void> {
    // POST /api/insight/{role_key} {text} -> InsightReceiptDTO (is_default=false).
    // The write answers with a bounded receipt (T-91), not the folded doc; the
    // cockpit refetches, exactly as it already did. NOTE the POST verb — do NOT copy the
    // global-context save's PUT/DELETE.
    await client.POST("/api/insight/{role_key}", {
      params: { path: { role_key: roleKey } },
      // allow_shrink: the server's wipe
      // guard targets BLIND agent write-backs, and here a human is looking at
      // the editor they just cleared, so the intent is already explicit. The
      // doc.cap_chars.insight cap is checked UNCONDITIONALLY and this does not bypass
      // it; allow_shrink governs the opposite direction.
      body: { text, allow_shrink: true },
    });
  },

  async resetInsight(roleKey: string): Promise<void> {
    // POST /api/insight/{role_key}/reset -> InsightReceiptDTO (idempotent
    // tombstone → the folded read is the per-role file seed again,
    // is_default true). The write answers with a bounded receipt (T-91), not
    // the folded doc; the cockpit refetches, exactly as it already did. Same
    // POST-reset shape as resetRole; a role with no seed file is 409.
    await client.POST("/api/insight/{role_key}/reset", {
      params: { path: { role_key: roleKey } },
    });
  },

  subscribeEvents(
    onTopic: (topic: string, delta?: SseDelta) => void,
  ): () => void {
    // GET /api/events (SSE downlink). PERMANENTLY HAND-WRITTEN — an EventSource,
    // not a fetch, so no OpenAPI runtime client can generate it. EventSource
    // cannot set an Authorization header, so the owner JWT rides as a ?token=
    // query param (server auth path accepts it; the param is OUTSIDE the OpenAPI
    // schema — pinned only by service/auth.py + this comment).
    // Reconcile-by-refetch: each event carries a `topic`; we hand the topic name
    // to the caller, which refetches the resource (never merges the payload).
    // No token → skip the subscription (honest: gated, would 401).
    //
    // ALL subscribers share the ONE module-level EventSource (see the shared
    // SSE downlink block above) — never one connection per subscriber, which
    // exhausted the browser's per-host connection pool.
    const t = ownerToken();
    if (!t) return () => {};
    // Wrap the callback so the SAME function subscribed twice (two mounts) is
    // two independent subscriptions, not one Set entry killed by either
    // unsubscribe. The wrapper also makes unsubscribe naturally idempotent.
    const sub = (topic: string, delta?: SseDelta) => onTopic(topic, delta);
    sseSubscribers.add(sub);
    ensureSseSource();
    return () => {
      sseSubscribers.delete(sub);
      // NOTE the missing `&& sseSource`: between a permanent failure and the
      // next retry there IS no EventSource, and the teardown still has to run —
      // otherwise the pending retry timer and the foreground listener outlive
      // the last subscriber and reopen a connection nobody is listening to.
      if (sseSubscribers.size === 0) {
        cancelSseReconnect();
        stopSseStallWatchdog();
        sseRetryAttempt = 0;
        // The whole teardown happens BEFORE the "idle" broadcast; measured, a
        // listener throwing on "idle" used to leave the EventSource open and the
        // foreground listeners attached. Same status as the ordering in
        // `abandonSseSource` above, including the same expiry condition: no test can
        // separate this from the reverse order WHILE `setSseState` isolates its
        // callbacks, and it becomes the only defence — and so test-worthy — the
        // moment that isolation goes.
        if (sseSource) sseSource.close();
        sseSource = null;
        streamDropped();
        // With the connection, so a later return never fans a resync onto an
        // empty subscriber set.
        stopListeningForPageReturn();
        setSseState("idle");
      }
    };
  },

  subscribeConnection(
    onState: (state: SseConnectionState) => void,
  ): () => void {
    // A thin re-export of the module-level downlink health (the shared-downlink
    // block above owns it). It is on the Api seam rather than imported straight
    // from http.ts so the UI keeps ONE swap point (api/index.ts) and mock mode
    // answers the same question with its own honest constant.
    return subscribeSseConnection(onState);
  },
};

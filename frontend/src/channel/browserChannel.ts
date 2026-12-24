// channel/browserChannel.ts — the page half of the browser's encrypted
// channel; the channel itself runs in the service worker (public/sw.js).
//
// 🔴 Once this browser has joined there is no plaintext fallback: when the
// worker cannot carry the traffic, the console shows a full-page message
// instead of loading. The record in IndexedDB is what says "joined" — never a
// response from the network.

import { api, USE_MOCK } from "../api";
import { AUTH_LOGIN_EVENT, clearToken, hasToken, ownerToken } from "../api/auth";
import { hasWritesInFlight } from "../api/client";
import { restartSseDownlink } from "../api/http";
import { WRITE_SETTLE_RETRY_MS } from "../lib/staleBuild";
import { CONSOLE_SHELL, SHELL_PATH } from "../consoleShell/mode";
import { fetchStationStatus, loadStation, withStatusTimeout } from "../consoleShell/station";
import { hasUnsentInput } from "../lib/unsavedInput";
import { credentialRoute, setCredentialRoute, subscribeWorkerBypassed } from "./channelCredential";
import { idb, RECORD_KEY, WORKER_KEY, WORKER_PENDING_KEYS } from "./channelDb";

const JOIN_LOCK = "oc-channel-join";
const PROBE_PATH = "/__channel/probe";
const RELOAD_FLAG = "oc.channelReloadedForControl";
const REQUIRED_RELOAD_FLAG = "oc.channelReloadedForRequired";
const FORGOT_RECORD_FLAG = "oc.channelForgotUnreadableRecord";
// Firefox stops a service worker about 30 s after its last event, even with a
// response stream open; a message from the page counts as an event.
const KEEPALIVE_MS = 10_000;
// 🔴 The CDN in front of a station turns the server's `no-cache` on /sw.js into
// a 4 h TTL and caches it, so at a fixed URL the browser's update check keeps
// getting the previous release's worker for hours, and register() at an
// unchanged URL runs no update. The revision is a hash of the files the worker
// runs (serviceWorkerRevision in public-asset-version.ts), so every build that
// changes them registers at a URL the CDN has never seen; sw.js passes its query
// on to the scripts it imports. Register only through registerServiceWorker():
// a register() at another URL flips the registration to that URL.
export const SW_URL = `${import.meta.env.BASE_URL}sw.js?rev=${__OC_SW_REV__}`;

const registrations = new WeakMap<ServiceWorkerContainer, Promise<ServiceWorkerRegistration>>();

/** register(SW_URL), at most once per page (per container). A tab left open
 * from an earlier release registered when it loaded; it must not register its
 * old URL again later (a remounted bell) and flip the worker back to that
 * release's. A failed attempt is forgotten so the next caller tries again. */
export function registerServiceWorker(): Promise<ServiceWorkerRegistration> {
  const container = navigator.serviceWorker;
  const known = registrations.get(container);
  if (known) return known;
  const pending = SHELL_PATH === null ? container.register(SW_URL, { updateViaCache: "none" }) : shellRegistration(container);
  registrations.set(container, pending);
  pending.catch(() => {
    if (registrations.get(container) === pending) registrations.delete(container);
  });
  return pending;
}

/** 🔴 A station's console opened by the shell never registers a worker: this
 * build's own worker would replace the static host's. */
async function shellRegistration(container: ServiceWorkerContainer): Promise<ServiceWorkerRegistration> {
  const reg = await container.getRegistration();
  if (!reg) throw new Error("the worker that opened this page is gone");
  return reg;
}

/** 🔴 The private key is not in here: the worker makes it and keeps it under
 * WORKER_KEY, and the page never holds it. In a Safari tab (not the home-screen
 * app) a record holding a CryptoKey reads as null, without an error, in any
 * context but the one that stored it, and a message carrying a CryptoKey never
 * reaches the worker. `privateKey` is only in records the page wrote before
 * that; the worker still loads them where it can read them. */
export interface ChannelRecord {
  privateKey?: CryptoKey;
  publicSpki: Uint8Array;
  serverSpki: Uint8Array;
  serverFingerprint: string;
  keyId: string;
  label: string;
  joinedAt: number;
}

export type ChannelBlockReason =
  | "no-control"
  | "layer-failed"
  | "key-removed"
  | "server-key-changed"
  | "unreachable"
  | "enforce-not-joined"
  // Shell only. The two "-outdated" kinds are shared with public/sw.js.
  | "station-not-chosen"
  | "station-outdated"
  | "page-outdated"
  | "console-not-opened";

export type ChannelGuardResult = { kind: "ok" } | { kind: "blocked"; reason: ChannelBlockReason; detail: string };

export type BrowserChannelState =
  | { state: "active"; fingerprint: string; viaChannel: number; lastError: string | null }
  | { state: "not-joined"; reason: "unsupported" | "no-worker" | "waiting" | "failed" | "key-store"; detail: string }
  | { state: "failed"; fingerprint: string; detail: string };

function workerSupported(): boolean {
  return typeof navigator !== "undefined" && "serviceWorker" in navigator && typeof indexedDB !== "undefined";
}

export async function readChannelRecord(): Promise<ChannelRecord | null> {
  if (!workerSupported()) return null;
  const rec = await idb<ChannelRecord | undefined>("readonly", (s) => s.get(RECORD_KEY));
  return rec ?? null;
}

type SendToWorker = (msg: Record<string, unknown>) => Promise<unknown>;

/** Has the worker make a new key for a join and prove it can keep it; resolves
 * its public key. 🔴 Call before anything goes to the server: a key registered
 * (or joined by password or passkey) that the browser then cannot keep is an
 * orphan on the server that nothing can use. */
export async function generateKeyInWorker(send: SendToWorker): Promise<Uint8Array> {
  try {
    const r = (await send({ type: "generate-key" })) as { publicSpki?: Uint8Array };
    if (!r.publicSpki?.length) throw new Error("the channel worker returned no public key");
    return new Uint8Array(r.publicSpki);
  } catch (err) {
    const kind = (err as { kind?: unknown } | null)?.kind;
    if (kind !== "key_not_kept" && kind !== "key_store_failed") throw err;
    console.error("Encrypted channel: this browser cannot store the channel key, so it cannot join.", err);
    throw new ChannelKeyStoreError((err as Error).message, kind === "key_not_kept");
  }
}

/** Has the worker write the join record and keep the key of `record.publicSpki`
 * as this browser's key. Refused (kind "key_of_another_join") when this browser
 * has joined with another key since that key was made. */
export async function commitJoinInWorker(record: ChannelRecord, send: SendToWorker): Promise<void> {
  await send({ type: "commit-join", record });
}

/** Storing this browser's channel key failed. `cannotKeepKeys`: the browser
 * itself refused the key (WebKit has refused to structured-clone a
 * non-extractable CryptoKey with DataCloneError), or the key read back is gone
 * or does not sign; false: the storage failed, which a retry may get past. */
export class ChannelKeyStoreError extends Error {
  readonly cannotKeepKeys: boolean;
  constructor(detail: string, cannotKeepKeys: boolean) {
    super(detail);
    this.name = "ChannelKeyStoreError";
    this.cannotKeepKeys = cannotKeepKeys;
  }
}

class KeyNotKept extends Error {}

/** Whether the page can keep a non-extractable key: generated, stored, read
 * back, and the copy read back signs; the key is deleted again. The join keys
 * themselves are made and kept by the worker (generateKeyInWorker). */
async function proveKeyStorage(): Promise<void> {
  let pair: CryptoKeyPair;
  try {
    pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"])) as CryptoKeyPair;
  } catch (err) {
    throw new Error(`Ed25519 keys are not available in this browser: ${String(err)}`);
  }
  // Per call: two tabs checking at once must each read back their own key.
  const checkKey = `key-check-${Math.random().toString(16).slice(2)}`;
  try {
    await idb("readwrite", (s) => s.put({ privateKey: pair.privateKey }, checkKey));
    const back = await idb<{ privateKey?: CryptoKey } | undefined>("readonly", (s) => s.get(checkKey));
    if (!back?.privateKey) throw new KeyNotKept("the stored key could not be read back");
    const probe = new TextEncoder().encode("officraft channel key check");
    const matches = await crypto.subtle.sign("Ed25519", back.privateKey, probe).then(
      (sig) => crypto.subtle.verify("Ed25519", pair.publicKey, sig, probe),
      (err: unknown) => {
        throw new KeyNotKept(`the key read back cannot sign: ${String(err)}`);
      },
    );
    if (!matches) throw new KeyNotKept("the key read back does not match the generated key");
  } catch (err) {
    console.error("Encrypted channel: this browser cannot store the channel key, so it cannot join.", err);
    const cannotKeepKeys = err instanceof KeyNotKept || (err as { name?: unknown } | null)?.name === "DataCloneError";
    throw new ChannelKeyStoreError(err instanceof Error ? `${err.name}: ${err.message}` : String(err), cannotKeepKeys);
  } finally {
    await idb("readwrite", (s) => s.delete(checkKey)).catch(() => undefined);
  }
}

export interface JoinReadiness {
  passwordJoinAvailable: boolean;
  /** No sign-in can make it available; only the server host can. */
  passwordJoinDisabled: boolean;
  /** Says nothing about whether a passkey was added here. */
  passkeyJoinAvailable: boolean;
  mfaRequired: boolean;
  /** The station's display language: "zh", "en", or "" when never chosen. */
  displayLanguage: string;
}

/** GET /api/auth/status is on the enforce allow-list and carries no secret. */
export function joinReadiness(): Promise<JoinReadiness> {
  return CONSOLE_SHELL ? withStatusTimeout(readJoinReadiness) : readJoinReadiness();
}

async function readJoinReadiness(signal?: AbortSignal): Promise<JoinReadiness> {
  // The station's console opened by the shell has the channel for this.
  const r = CONSOLE_SHELL && SHELL_PATH === null
    ? await fetchStationStatus(undefined, signal)
    : await fetch("/api/auth/status", { cache: "no-store", signal });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = (await r.json()) as {
    password_join_available?: boolean;
    password_join_disabled?: boolean;
    passkey_join_available?: boolean;
    mfa_required?: boolean;
    display_language?: string;
  };
  return {
    passwordJoinAvailable: j.password_join_available === true,
    passwordJoinDisabled: j.password_join_disabled === true,
    passkeyJoinAvailable: j.passkey_join_available === true,
    mfaRequired: j.mfa_required === true,
    displayLanguage: j.display_language ?? "",
  };
}

/** Why this browser cannot use the encrypted channel: "key-store" when it has
 * a service worker and IndexedDB but cannot keep a non-extractable key (some
 * private-browsing windows), "unsupported" for everything else it lacks. */
export type ChannelIncapability = "unsupported" | "key-store";

// The sign-in wall stays blank until the check answers, and some WebKit
// versions have left indexedDB.open unanswered on a first load.
const CHANNEL_ABILITY_CHECK_TIMEOUT_MS = 3000;

async function browserChannelIncapability(): Promise<ChannelIncapability | null> {
  if (!workerSupported()) return "unsupported";
  let timer = 0;
  const cannotTell = new Promise<null>((resolve) => {
    timer = window.setTimeout(() => resolve(null), CHANNEL_ABILITY_CHECK_TIMEOUT_MS);
  });
  try {
    return await Promise.race([keyStoreIncapability(), cannotTell]);
  } finally {
    window.clearTimeout(timer);
  }
}

/** 🔴 Only a browser that refused or lost the key counts: a storage error that
 * fails again on the retry reads as "cannot tell" (null), which blocks nobody;
 * the join then reports it as it always has. */
async function keyStoreIncapability(): Promise<ChannelIncapability | null> {
  for (let attempt = 1; ; attempt++) {
    try {
      await proveKeyStorage();
      return null;
    } catch (err) {
      if (!(err instanceof ChannelKeyStoreError)) return "unsupported";
      if (err.cannotKeepKeys) return "key-store";
      if (attempt === 2) return null;
    }
  }
}

/** The one decision for the sign-in, first-run and join pages and for a
 * session that is already signed in: non-null means this browser must not sign
 * in. 🔴 Owner's ruling: a browser that cannot use the channel does not get in,
 * whether or not encryption is enforced; do not let it carry on direct. Only
 * the browser's ability counts, never a failed join, and a station without a
 * channel (`stationHasChannel` false) lets every browser in. */
export async function channelSignInBlock(stationHasChannel: boolean): Promise<ChannelIncapability | null> {
  if (USE_MOCK || !stationHasChannel) return null;
  return browserChannelIncapability();
}

/** A session signed in before this browser was found unable to use the
 * channel (one from before the upgrade) is signed out; the login wall then
 * says why. A joined browser has already shown it can. */
async function signOutIfChannelUnusable(): Promise<void> {
  if (USE_MOCK || !hasToken()) return;
  const station = await joinReadiness().catch(() => null);
  if (await channelSignInBlock(!(station?.passwordJoinDisabled ?? false))) clearToken();
}

/** Drops this browser's key and pin; the worker forgets its loaded layer.
 * Nothing credentialed leaves the page until the reload that follows. */
export async function forgetThisBrowser(): Promise<void> {
  setCredentialRoute("none");
  await idb("readwrite", (s) => {
    s.delete(WORKER_KEY);
    s.delete(WORKER_PENDING_KEYS);
    return s.delete(RECORD_KEY);
  });
  await askWorker({ type: "reload-key" }).catch(() => undefined);
}

/** Leaves the channel when it cannot carry any request (the full-page
 * refusal). The key stays registered on the server, where nothing can use it
 * without the private key dropped here. */
export async function leaveBrokenChannel(): Promise<void> {
  await forgetThisBrowser();
}

export function askWorker<T = Record<string, unknown>>(msg: Record<string, unknown>, timeoutMs = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const target = navigator.serviceWorker?.controller;
    if (!target) {
      reject(new Error("no service worker controls this page"));
      return;
    }
    const ch = new MessageChannel();
    const timer = window.setTimeout(() => reject(new Error("service worker did not answer")), timeoutMs);
    ch.port1.onmessage = (e) => {
      window.clearTimeout(timer);
      const data = e.data as { ok?: boolean; error?: string; kind?: string } & T;
      if (data && data.ok === false) reject(Object.assign(new Error(data.error || "service worker refused"), { kind: data.kind }));
      else resolve(data);
    };
    target.postMessage(msg, [ch.port2]);
  });
}

function waitForController(ms: number): Promise<boolean> {
  if (navigator.serviceWorker.controller) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(!!navigator.serviceWorker.controller), ms);
    navigator.serviceWorker.addEventListener(
      "controllerchange",
      () => {
        window.clearTimeout(timer);
        resolve(true);
      },
      { once: true },
    );
  });
}

/** The worker claims every page when it activates, yet Firefox has left a page
 * uncontrolled after the sign-in link navigation, through reloads, until the
 * worker was asked to claim it again. Resolves whether the page is controlled. */
async function claimControl(readyMs: number, claimMs: number): Promise<boolean> {
  if (navigator.serviceWorker.controller) return true;
  const reg = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<null>((r) => window.setTimeout(() => r(null), readyMs)),
  ]);
  if (!reg?.active) return !!navigator.serviceWorker.controller;
  const controlled = waitForController(claimMs);
  reg.active.postMessage({ type: "claim" });
  return controlled;
}

let keepAliveStarted = false;
function startKeepAlive(): void {
  if (keepAliveStarted) return;
  keepAliveStarted = true;
  window.setInterval(() => {
    navigator.serviceWorker.controller?.postMessage({ type: "ping", credential: ownerToken() || null });
  }, KEEPALIVE_MS);
}

function handOverCredential(): void {
  setCredentialRoute("worker");
  navigator.serviceWorker.controller?.postMessage({ type: "ping", credential: ownerToken() || null });
}

let workerMessagesStarted = false;
const brokenListeners = new Set<(reason: ChannelBlockReason, detail: string) => void>();
const requiredListeners = new Set<(joinedKnown: boolean) => void>();

const BROKEN_REASON: Record<string, ChannelBlockReason> = {
  key_refused: "key-removed",
  server_key_mismatch: "server-key-changed",
  layer_failed: "layer-failed",
};

function startWorkerMessages(): void {
  if (workerMessagesStarted) return;
  workerMessagesStarted = true;
  navigator.serviceWorker.addEventListener("message", (e: MessageEvent) => {
    const d = (e.data ?? {}) as { type?: string; reason?: string; detail?: string };
    if (d.type === "credential-request") {
      // A restarted worker has lost the credential it adds to marked URLs.
      e.ports[0]?.postMessage({ credential: ownerToken() || null });
    } else if (d.type === "channel-required") {
      for (const cb of requiredListeners) cb(false);
    } else if (d.type === "channel-broken") {
      const reason = BROKEN_REASON[d.reason ?? ""];
      if (reason) for (const cb of brokenListeners) cb(reason, d.detail ?? "");
    } else if (d.type === "station-changed") {
      // Another tab left this station: what is on screen here is the old one's.
      setCredentialRoute("none");
      window.location.reload();
    } else if (d.type === "channel-joined") {
      // The page that replaces the console sends nothing until it reloads.
      if (credentialRoute() === "none") return;
      // Another tab joined: this tab's event stream was opened direct.
      if (navigator.serviceWorker.controller) {
        setCredentialRoute("worker");
        restartSseDownlink();
        return;
      }
      // A page the worker does not control (after a hard reload) would send the
      // joined browser's credential direct: hold it and reload, as for a
      // refusal of a direct request. Its open stream would keep receiving
      // outside the channel until then, possibly for as long as the banner
      // stays up.
      setCredentialRoute("pending");
      restartSseDownlink();
      reloadWhenNothingUnsent("joined-elsewhere");
    }
  });
  // The route is already `pending`; the stream may be going past the worker
  // too. The reload goes through resolveChannelRequired's flag, which the
  // guard's own reload for control carries over: at most one such reload until
  // the tab is reloaded by a person or for a new build.
  subscribeWorkerBypassed(() => {
    restartSseDownlink();
    void underJoinLock(() => readChannelRecord()).then(
      (rec) => {
        // Removed in another tab: the worker sends direct because this browser
        // is no longer joined, which is no reason to hold or reload. Only from
        // `pending`: this tab's own removal sets `none`, which must stay.
        if (rec) reloadWhenNothingUnsent("not-carried", true);
        else if (credentialRoute() === "pending") setCredentialRoute("direct");
      },
      (err: unknown) => {
        for (const cb of brokenListeners) cb("layer-failed", `reading this browser's channel record failed: ${String(err)}`);
      },
    );
  });
}

/** Why this page waits for a reload into the channel: another tab of this
 * browser just joined, or the worker stopped carrying this page. */
export type ChannelReloadReason = "joined-elsewhere" | "not-carried";

let reloadForChannel: ChannelReloadReason | null = null;
const reloadForChannelListeners = new Set<() => void>();

/** A reload loses unsent text and aborts a write still in flight: wait for the
 * writes, and leave unsent text to the person (the banner asks for a reload). */
function reloadWhenNothingUnsent(reason: ChannelReloadReason, joinedKnown = false): void {
  if (hasUnsentInput()) {
    reloadForChannel = reason;
    for (const cb of reloadForChannelListeners) cb();
    return;
  }
  if (hasWritesInFlight()) {
    window.setTimeout(() => reloadWhenNothingUnsent(reason, joinedKnown), WRITE_SETTLE_RETRY_MS);
    return;
  }
  for (const cb of requiredListeners) cb(joinedKnown);
}

/** Whether this page waits for a reload to go through the channel. */
export function reloadForChannelNeeded(): boolean {
  return reloadForChannel !== null;
}

export function channelReloadReason(): ChannelReloadReason | null {
  return reloadForChannel;
}

/** Whether a send from this page would wait, unsent, for that reload: the
 * page loses it on the reload the banner asks for. */
export function sendsWaitForChannelReload(): boolean {
  return reloadForChannel !== null && credentialRoute() === "pending";
}

export function subscribeReloadForChannel(cb: () => void): () => void {
  reloadForChannelListeners.add(cb);
  return () => reloadForChannelListeners.delete(cb);
}

interface ProbeAnswer {
  joined: boolean;
  layer_ready: boolean;
  /** The worker opened the channel: "ok", or why it could not. */
  channel?: "ok" | "key_refused" | "server_key_mismatch" | "unreachable" | null;
  channel_error?: string | null;
  last_error: string | null;
  record_error?: string | null;
}

// Shown on the blocked page, so the owner can read the cause off a phone.
// last_error is the worker's latest failure of any kind, so it can be older
// than this probe; it only stands in when nothing more specific is known.
function layerFailedDetail(probe: ProbeAnswer): string {
  if (probe.record_error) return probe.record_error;
  if (!probe.joined) return "the channel worker found no join record for this browser, although this page has one";
  return probe.last_error || "the channel worker did not start and recorded no error";
}

async function probeWorker(): Promise<ProbeAnswer | null> {
  try {
    const r = await fetch(PROBE_PATH, { cache: "no-store" });
    // The network answers this path too (the SPA shell): only the worker sets the header.
    if (r.headers.get("X-OC-Channel-Probe") !== "1") return null;
    return (await r.json()) as ProbeAnswer;
  } catch {
    return null;
  }
}

async function waitForChannelWorker(ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  for (;;) {
    if (navigator.serviceWorker.controller && (await probeWorker())) return true;
    if (Date.now() >= until) return false;
    await new Promise((r) => window.setTimeout(r, 250));
  }
}

/** The server stamps the SPA shell with `<meta name="oc-channel-only">` at
 * serve time. Read from the page itself so the decision never rests on an
 * unencrypted API answer. */
export function pageSaysChannelOnly(doc: Document = document): boolean {
  // No station serves the shell's page, so nothing marks it; it has no other way in.
  return CONSOLE_SHELL || channelOnlyMark(doc) === "1";
}

function channelOnlyMark(doc: Document): string | null {
  return doc.querySelector('meta[name="oc-channel-only"]')?.getAttribute("content") ?? null;
}

/** The same mark on a freshly served shell, for a page that has to know
 * whether enforce mode changed since it loaded. null: the shell could not be
 * read or carries no mark. */
export async function stationSaysChannelOnly(): Promise<boolean | null> {
  if (CONSOLE_SHELL) return true;
  try {
    const r = await fetch("/", { cache: "no-store" });
    if (!r.ok) return null;
    const mark = channelOnlyMark(new DOMParser().parseFromString(await r.text(), "text/html"));
    return mark === null ? null : mark === "1";
  } catch {
    return null;
  }
}

/** A sign-in (password or passkey) or first-run form on a page loaded before
 * enforce mode turned on would send the password on the direct connection, and
 * get the owner token back on it: the server refuses the sign-in only after the
 * password has left, and takes a first-run activation.
 * True: the caller reloads instead, and the guard shows the join page. A shell
 * that cannot be read lets the password go, as before: a station with enforce
 * mode off must still be reachable. Only a page the worker carries skips this.
 * A page still waiting for its reload into the channel another tab joined
 * reloads whatever the station enforces: this browser has joined, and the
 * sign-in does not wait for the credential route, so it would go direct. */
export async function signInMustNotGoDirect(): Promise<boolean> {
  if (USE_MOCK || credentialRoute() === "worker") return false;
  if (credentialRoute() === "pending") return true;
  return pageSaysChannelOnly() || (await stationSaysChannelOnly()) === true;
}

const ENFORCE_NOT_JOINED: ChannelGuardResult = { kind: "blocked", reason: "enforce-not-joined", detail: "" };

const STATION_NOT_CHOSEN: ChannelGuardResult = { kind: "blocked", reason: "station-not-chosen", detail: "" };

/** Shell only: what stops the page before it has a station to talk to. That
 * page also says when this browser cannot use the channel at all. */
async function stationBlock(): Promise<ChannelGuardResult | null> {
  if (!workerSupported()) return STATION_NOT_CHOSEN;
  try {
    if (await loadStation()) return null;
  } catch (err) {
    return { kind: "blocked", reason: "layer-failed", detail: `reading this browser's station failed: ${String(err)}` };
  }
  startWorkerMessages();
  await registerServiceWorker().catch(() => undefined);
  return STATION_NOT_CHOSEN;
}

/** Runs before the console renders. Resolves "ok" when the console may load:
 * either this browser has not joined (coexistence: direct requests), or it has
 * and the worker controls the page with the channel loaded. */
export async function startChannelGuard(): Promise<ChannelGuardResult> {
  // Storage that cannot be read reads as no flag.
  try {
    reloadedForRequired = sessionStorage.getItem(REQUIRED_RELOAD_FLAG) === "1";
    sessionStorage.removeItem(REQUIRED_RELOAD_FLAG);
  } catch {
    reloadedForRequired = false;
  }
  try {
    forgotRecordBefore = sessionStorage.getItem(FORGOT_RECORD_FLAG) === "1";
    sessionStorage.removeItem(FORGOT_RECORD_FLAG);
  } catch {
    // Without the flag the page could not tell it forgot once already.
    forgotRecordBefore = true;
  }
  // An unjoined browser on a channel-only station must not reach the login
  // form: its password would go out in plaintext before the server refuses it.
  const channelOnly = pageSaysChannelOnly();
  if (CONSOLE_SHELL) {
    const blocked = await stationBlock();
    if (blocked) return blocked;
  }
  if (!workerSupported()) {
    if (channelOnly) return ENFORCE_NOT_JOINED;
    await signOutIfChannelUnusable();
    return { kind: "ok" };
  }
  try {
    await registerServiceWorker();
  } catch {
    // Without a worker nothing can be sent through the channel; a joined
    // browser falls through to the "no control" refusal below.
  }
  startKeepAlive();
  startWorkerMessages();
  if (USE_MOCK) return { kind: "ok" };
  let rec: ChannelRecord | null;
  try {
    rec = await readChannelRecord();
  } catch (err) {
    // A joined browser whose record cannot be read must not fall back to direct.
    return { kind: "blocked", reason: "layer-failed", detail: `reading this browser's channel record failed: ${String(err)}` };
  }
  if (!rec) {
    // Not joined: requests may go direct, so the console does not wait; the
    // join after login needs the worker in control and claims again itself.
    void claimControl(3000, 3000);
    if (channelOnly) return ENFORCE_NOT_JOINED;
    await signOutIfChannelUnusable();
    return { kind: "ok" };
  }

  setCredentialRoute("pending");
  if (!(await claimControl(3000, 3000))) {
    if (sessionStorage.getItem(RELOAD_FLAG) !== "1") {
      sessionStorage.setItem(RELOAD_FLAG, "1");
      // Read and cleared above: without it the page this reload opens would
      // reload for the channel again.
      if (reloadedForRequired) sessionStorage.setItem(REQUIRED_RELOAD_FLAG, "1");
      window.location.reload();
      return new Promise(() => undefined);
    }
    return { kind: "blocked", reason: "no-control", detail: "" };
  }
  sessionStorage.removeItem(RELOAD_FLAG);
  const probe = await probeWorker();
  if (probe && !probe.joined && !probe.record_error && rec.privateKey && !forgotRecordBefore) {
    return forgetUnreadableRecord(rec);
  }
  if (!probe) return { kind: "blocked", reason: "no-control", detail: "" };
  if (!probe.joined || !probe.layer_ready) return { kind: "blocked", reason: "layer-failed", detail: layerFailedDetail(probe) };
  switch (probe.channel) {
    case "ok":
      handOverCredential();
      return { kind: "ok" };
    case "key_refused":
      return { kind: "blocked", reason: "key-removed", detail: probe.channel_error ?? "" };
    case "server_key_mismatch":
      return { kind: "blocked", reason: "server-key-changed", detail: probe.channel_error ?? "" };
    default:
      return { kind: "blocked", reason: "unreachable", detail: probe.channel_error ?? "" };
  }
}

let forgotRecordBefore = false;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** A record the page wrote with the key in it, which the worker cannot read (a
 * Safari tab): the key cannot reach the worker either, so this browser forgets
 * its join here, as leaving does, without asking the server, and the reload
 * signs it out to the sign-in page, where signing in joins it again. 🔴 Once:
 * the page this reload opens blocks instead if it finds such a record again. */
async function forgetUnreadableRecord(rec: ChannelRecord): Promise<ChannelGuardResult> {
  let forgot: boolean;
  try {
    sessionStorage.setItem(FORGOT_RECORD_FLAG, "1");
    forgot = await underJoinLock(async () => {
      const now = await readChannelRecord();
      // Another tab forgot it and has joined again since: its sign-in stays.
      if (!now?.privateKey || !sameBytes(now.publicSpki, rec.publicSpki)) return false;
      await forgetThisBrowser();
      return true;
    });
  } catch (err) {
    return { kind: "blocked", reason: "layer-failed", detail: `forgetting this browser's unusable join record failed: ${String(err)}` };
  }
  if (forgot) clearToken();
  window.location.reload();
  return new Promise(() => undefined);
}

/** The worker tells every page when a direct request was refused because the
 * station only accepts the channel. */
export function subscribeChannelRequired(cb: (joinedKnown: boolean) => void): () => void {
  requiredListeners.add(cb);
  return () => requiredListeners.delete(cb);
}

let reloadedForRequired = false;
let resolvingRequired: Promise<ChannelGuardResult | null> | null = null;

/** What the page does when the worker says a direct request was refused
 * because the station only accepts the channel. A browser with a join record
 * reloads once: its own join can turn enforce mode on before the worker has
 * loaded the key, and the join page would register a second key. Refused
 * again on the page that reload opened: the worker is not carrying this page
 * (no-control), never another reload. Without a record: the join page.
 * Resolves null when it reloads. `joinedKnown`: the caller has just read the
 * record under the join lock; a second read could find it removed since,
 * which says nothing about enforce mode. */
export function resolveChannelRequired(joinedKnown = false): Promise<ChannelGuardResult | null> {
  resolvingRequired ??= (async (): Promise<ChannelGuardResult | null> => {
    if (!joinedKnown) {
      let rec: ChannelRecord | null;
      try {
        // After any join in progress (in any tab): its record is written only
        // after the answer that may have turned enforce mode on.
        rec = await underJoinLock(() => readChannelRecord());
      } catch (err) {
        return { kind: "blocked", reason: "layer-failed", detail: `reading this browser's channel record failed: ${String(err)}` };
      }
      if (!rec) return ENFORCE_NOT_JOINED;
    }
    if (reloadedForRequired) return { kind: "blocked", reason: "no-control", detail: "" };
    try {
      sessionStorage.setItem(REQUIRED_RELOAD_FLAG, "1");
    } catch {
      // Without the flag the page that reload opens could not tell, and would
      // reload again, without end.
      return { kind: "blocked", reason: "no-control", detail: "" };
    }
    window.location.reload();
    return null;
  })().finally(() => {
    resolvingRequired = null;
  });
  return resolvingRequired;
}

/** The worker tells every page when the channel broke in a way a retry will
 * not mend: this browser's key was refused, the station's key changed, or the
 * channel client did not start. */
export function subscribeChannelBroken(cb: (reason: ChannelBlockReason, detail: string) => void): () => void {
  brokenListeners.add(cb);
  return () => brokenListeners.delete(cb);
}

function base64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

export function labelFromUserAgent(): string {
  const ua = navigator.userAgent;
  const browser = /Firefox\//.test(ua)
    ? "Firefox"
    : /Edg\//.test(ua)
      ? "Edge"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "Browser";
  const os = /iPhone|iPad/.test(ua)
    ? "iOS"
    : /Android/.test(ua)
      ? "Android"
      : /Mac OS X/.test(ua)
        ? "macOS"
        : /Windows/.test(ua)
          ? "Windows"
          : /Linux/.test(ua)
            ? "Linux"
            : "";
  return os ? `${browser} on ${os}` : browser;
}

let lastJoinError = "";
let lastJoinKeyStore = false;
let joining: Promise<void> | null = null;

/** Runs after any join in progress: under the join lock, or after this tab's
 * own join where there are no Web Locks. */
function underJoinLock<T>(run: () => Promise<T>): Promise<T> {
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (!locks) return (joining ?? Promise.resolve()).then(run);
  return locks.request(JOIN_LOCK, () => run()) as Promise<T>;
}

/** Holds the cross-tab join lock: tabs restored together would each register a
 * key. Web Locks ship in every browser that has Ed25519 keys; without them the
 * join runs unlocked. */
function withJoinLock(run: () => Promise<void>): Promise<void> {
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  return locks ? locks.request(JOIN_LOCK, () => run()).then(() => undefined) : run();
}

/** Joins this browser: a fresh non-extractable Ed25519 key, registered with
 * the owner credential this session already holds. No-op when joined. */
export function joinThisBrowser(): Promise<void> {
  if (joining) return joining;
  joining = withJoinLock(async () => {
    if (USE_MOCK || !workerSupported() || !hasToken()) return;
    // Read inside the lock: another tab may have joined while this one waited.
    if (await readChannelRecord()) return;
    await claimControl(3000, 3000);
    // The controller may still be a worker from a build without the channel
    // (until the new one claims the page): it would ignore the key.
    if (!(await waitForChannelWorker(10_000))) {
      lastJoinError = "no service worker controls this page yet";
      lastJoinKeyStore = false;
      return;
    }
    const send = (m: Record<string, unknown>) => askWorker(m, 15000);
    const publicSpki = await generateKeyInWorker(send);
    const label = labelFromUserAgent();
    const res = await api.registerBrowserChannelKey(base64(publicSpki), label);
    // From the record on, this browser has joined: until the worker carries this
    // page, a credentialed request would still go direct.
    setCredentialRoute("pending");
    await commitJoinInWorker(
      {
        publicSpki,
        serverSpki: fromBase64(res.serverPublicKey),
        serverFingerprint: res.serverFingerprint,
        keyId: res.keyId,
        label,
        joinedAt: Date.now(),
      },
      send,
    ).catch((err: unknown) => {
      setCredentialRoute("direct");
      throw err;
    });
    try {
      await askWorker({ type: "reload-key" }, 15000);
    } finally {
      handOverCredential();
      restartSseDownlink();
    }
    lastJoinError = "";
    lastJoinKeyStore = false;
  })
    .catch((err) => {
      lastJoinError = String(err instanceof Error ? err.message : err);
      lastJoinKeyStore = err instanceof ChannelKeyStoreError;
    })
    .finally(() => {
      joining = null;
      window.dispatchEvent(new Event(CHANNEL_STATE_EVENT));
    });
  return joining;
}

export const CHANNEL_STATE_EVENT = "oc-channel-state";

/** Presents this browser's registered key again, through the channel, so a new
 * station turns enforce mode on by itself (the server does it only on a
 * registration through the channel, and hands the new token back inside it).
 * Resolves whether the request was sent and answered; false when this browser
 * has not joined or its requests do not go through the channel. */
export function presentKeyAgain(): Promise<boolean> {
  if (USE_MOCK || !workerSupported() || !hasToken()) return Promise.resolve(false);
  return underJoinLock(async () => {
    const rec = await readChannelRecord();
    if (!rec) return false;
    if ((await browserChannelState()).state !== "active") return false;
    await api.registerBrowserChannelKey(base64(rec.publicSpki), rec.label);
    return true;
  });
}

/** Chromium sends a click on `<a download>` straight to the network, past the
 * service worker. Under the worker the same file is fetched (through the
 * channel) and saved from a blob URL instead, which holds the whole file in
 * memory. Covers every `<a download>` in the console; Alt+click is Chromium's
 * "download link". Ctrl/Cmd/Shift+click open a tab, which the worker serves. */
function installDownloadRewrite(): void {
  document.addEventListener(
    "click",
    (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const a = (e.target as Element | null)?.closest?.("a[download]") as HTMLAnchorElement | null;
      if (!a || !navigator.serviceWorker.controller) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/")) return;
      e.preventDefault();
      const name = a.getAttribute("download") || url.pathname.split("/").pop() || "download";
      void fetch(url.pathname + url.search)
        .then(async (r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const href = URL.createObjectURL(await r.blob());
          const tmp = document.createElement("a");
          tmp.href = href;
          tmp.download = name;
          document.body.appendChild(tmp);
          tmp.click();
          tmp.remove();
          window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
        })
        .catch((err) => console.warn("download through the encrypted channel failed", err));
    },
    true,
  );
}

/** Join on every owner login, and once now if a session already exists. */
export function installAutoJoin(): void {
  if (USE_MOCK || !workerSupported()) return;
  installDownloadRewrite();
  // A join already in flight may carry the token this login replaced.
  window.addEventListener(AUTH_LOGIN_EVENT, () => {
    // The worker's copy of the credential is the replaced one until told.
    navigator.serviceWorker.controller?.postMessage({ type: "ping", credential: ownerToken() || null });
    void (joining ?? Promise.resolve()).then(() => joinThisBrowser());
  });
  // With a ?login= link the stored token is probably dead: its 401 would clear
  // the token the link is about to set. The link's login event joins instead.
  if (hasToken() && !new URLSearchParams(window.location.search).has("login")) void joinThisBrowser();
}

interface WorkerStatus {
  joined: boolean;
  layer_ready: boolean;
  server_fingerprint: string | null;
  via_channel: number;
  last_error: string | null;
}

export async function browserChannelState(): Promise<BrowserChannelState> {
  if (!workerSupported()) return { state: "not-joined", reason: "unsupported", detail: "" };
  if (!navigator.serviceWorker.controller) return { state: "not-joined", reason: "no-worker", detail: "" };
  const st = await askWorker<WorkerStatus>({ type: "status" }).catch((err: Error) => err);
  if (st instanceof Error) return { state: "not-joined", reason: "no-worker", detail: st.message };
  if (!st.joined) {
    return lastJoinError
      ? { state: "not-joined", reason: lastJoinKeyStore ? "key-store" : "failed", detail: lastJoinError }
      : { state: "not-joined", reason: "waiting", detail: "" };
  }
  const fingerprint = st.server_fingerprint ?? "";
  if (!st.layer_ready) return { state: "failed", fingerprint, detail: st.last_error ?? "" };
  return { state: "active", fingerprint, viaChannel: st.via_channel, lastError: st.last_error };
}

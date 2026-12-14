// channel/passwordJoin.ts — joining this browser with the Owner password while
// the station only accepts the encrypted channel (OPAQUE, run by the Go client
// in the service worker). The password goes to the worker by postMessage and
// never onto the network. A join is also a sign-in: the station's sealed
// answer carries an owner token.

import { setToken } from "../api/auth";
import { generateStoredKey, writeChannelRecord, type ChannelRecord } from "./browserChannel";

export interface JoinReadiness {
  passwordJoinAvailable: boolean;
  /** No sign-in can make it available; only the server host can. */
  passwordJoinDisabled: boolean;
  mfaRequired: boolean;
  /** The station's display language: "zh", "en", or "" when never chosen. */
  displayLanguage: string;
}

/** GET /api/auth/status is on the enforce allow-list and carries no secret. */
export async function joinReadiness(): Promise<JoinReadiness> {
  const r = await fetch("/api/auth/status", { cache: "no-store" });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = (await r.json()) as {
    password_join_available?: boolean;
    password_join_disabled?: boolean;
    mfa_required?: boolean;
    display_language?: string;
  };
  return {
    passwordJoinAvailable: j.password_join_available === true,
    passwordJoinDisabled: j.password_join_disabled === true,
    mfaRequired: j.mfa_required === true,
    displayLanguage: j.display_language ?? "",
  };
}

async function activeWorker(): Promise<ServiceWorker> {
  const reg = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<null>((r) => window.setTimeout(() => r(null), 10_000)),
  ]);
  if (!reg?.active) throw new Error("no service worker is running for this page");
  return reg.active;
}

/** A refusal the worker answered: `kind` when this browser's join client
 * refused (a `join_*` kind), `status` when the station did. */
export class WorkerRefusal extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly kind?: string,
  ) {
    super(message);
    this.name = "WorkerRefusal";
  }
}

function ask<T>(target: ServiceWorker, msg: Record<string, unknown>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const ch = new MessageChannel();
    const timer = window.setTimeout(() => reject(new Error("service worker did not answer")), timeoutMs);
    ch.port1.onmessage = (e) => {
      window.clearTimeout(timer);
      const data = e.data as { ok?: boolean; error?: string; status?: number; kind?: string } & T;
      if (data && data.ok === false) reject(new WorkerRefusal(data.error || "service worker refused", data.status, data.kind));
      else resolve(data);
    };
    target.postMessage(msg, [ch.port2]);
  });
}

interface JoinAnswer {
  key_id: string;
  status: string;
  server_public_key: Uint8Array;
  token: unknown;
}

async function fingerprint(spki: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", spki as BufferSource));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Runs the join, stores this browser's record and the owner token it got. */
export async function passwordJoin(password: string, code: string, label: string): Promise<void> {
  const worker = await activeWorker();
  // The join registers the key on the server; only send it once this browser can keep the key.
  const { privateKey, publicSpki } = await generateStoredKey();
  const res = await ask<JoinAnswer>(worker, { type: "password-join", password, code, label, publicSpki }, 60_000);
  // Checked before anything is stored: a record without a sign-in would open
  // a console that sends "Bearer undefined".
  if (typeof res.token !== "string" || res.token === "") throw new Error("the station's answer carried no sign-in token");
  const serverSpki = new Uint8Array(res.server_public_key);
  const rec: ChannelRecord = {
    privateKey,
    publicSpki,
    serverSpki,
    serverFingerprint: await fingerprint(serverSpki),
    keyId: res.key_id,
    label,
    joinedAt: Date.now(),
  };
  await writeChannelRecord(rec);
  // The worker caches "not joined"; make it read the new record and pin before
  // anything holds the token.
  await ask(worker, { type: "reload-key" }, 15_000).catch(() => undefined);
  setToken(res.token);
}

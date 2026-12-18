// channel/passwordJoin.ts — joining this browser with the Owner password while
// the station only accepts the encrypted channel (OPAQUE, run by the Go client
// in the service worker). The password goes to the worker by postMessage and
// never onto the network. A join is also a sign-in: the station's sealed
// answer carries an owner token.

import { setToken } from "../api/auth";
import { generateStoredKey, storeKeyInWorker, writeChannelRecord, type ChannelRecord, type StoredKey } from "./browserChannel";

export { joinReadiness, type JoinReadiness } from "./browserChannel";

export async function activeWorker(): Promise<ServiceWorker> {
  const reg = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<null>((r) => window.setTimeout(() => r(null), 10_000)),
  ]);
  if (!reg?.active) throw new Error("no service worker is running for this page");
  return reg.active;
}

/** A refusal the worker answered: `kind` when this browser's join client
 * refused (a `join_*` kind) or the worker kept the key of the join this
 * browser already made (`key_of_another_join`), `status` when the station did. */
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

export function ask<T>(target: ServiceWorker, msg: Record<string, unknown>, timeoutMs: number): Promise<T> {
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

export interface JoinAnswer {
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
  const key = await generateStoredKey();
  await storeKeyInWorker(key, (m) => ask(worker, m, 15_000));
  const res = await ask<JoinAnswer>(worker, { type: "password-join", password, code, label, publicSpki: key.publicSpki }, 60_000);
  await keepJoin(worker, key, res, label);
}

/** Stores what a join (password or passkey) brought back: this browser's
 * record, then the owner token. */
export async function keepJoin(worker: ServiceWorker, key: StoredKey, res: JoinAnswer, label: string): Promise<void> {
  // Checked before anything is stored: a record without a sign-in would open
  // a console that sends "Bearer undefined".
  if (typeof res.token !== "string" || res.token === "") throw new Error("the station's answer carried no sign-in token");
  const serverSpki = new Uint8Array(res.server_public_key);
  const rec: ChannelRecord = {
    publicSpki: key.publicSpki,
    serverSpki,
    serverFingerprint: await fingerprint(serverSpki),
    keyId: res.key_id,
    label,
    joinedAt: Date.now(),
  };
  // Again, right before the record: the worker keeps one key, and every join
  // attempt since this one stored its own (a refused password, a passkey join
  // prepared again), so it may hold another than the one the station accepted.
  await storeKeyInWorker(key, (m) => ask(worker, m, 15_000));
  await writeChannelRecord(rec);
  // The worker caches "not joined"; make it read the new record and pin before
  // anything holds the token.
  await ask(worker, { type: "reload-key" }, 15_000).catch(() => undefined);
  setToken(res.token);
}

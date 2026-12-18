// channel/passkeyJoin.ts — joining this browser with a passkey while the
// station only accepts the encrypted channel. Both steps run in the Go client
// in the service worker, each on its own join connection, with the key the
// worker made for this join; the page runs the WebAuthn ceremony between them.
// A join is also a sign-in.

import { generateKeyInWorker } from "./browserChannel";
import { activeWorker, ask, keepJoin, type JoinAnswer } from "./passwordJoin";

export interface PasskeyJoinStarted {
  /** The public half of the key the worker holds for this join. */
  publicSpki: Uint8Array;
  joinId: string;
  options: Record<string, unknown>;
  serverSpki: Uint8Array;
  /** Date.now() from which the station may have forgotten joinId. */
  expiresAt: number;
}

interface StartAnswer {
  join_id: string;
  expires_in: number;
  options: Record<string, unknown>;
  server_public_key: Uint8Array;
}

/** Step 1: a fresh key, and request options bound to it and to the server key
 * the join connection presented. Nothing is registered yet. */
export async function startPasskeyJoin(): Promise<PasskeyJoinStarted> {
  const worker = await activeWorker();
  const publicSpki = await generateKeyInWorker((m) => ask(worker, m, 15_000));
  const askedAt = Date.now();
  const res = await ask<StartAnswer>(worker, { type: "passkey-join-start", publicSpki }, 60_000);
  return {
    publicSpki,
    joinId: res.join_id,
    options: res.options,
    serverSpki: new Uint8Array(res.server_public_key),
    expiresAt: askedAt + res.expires_in * 1000,
  };
}

/** Step 2: the assertion in; stores this browser's record and the owner token. */
export async function finishPasskeyJoin(
  started: PasskeyJoinStarted,
  credential: Record<string, unknown>,
  label: string,
): Promise<void> {
  const worker = await activeWorker();
  const res = await ask<JoinAnswer>(
    worker,
    {
      type: "passkey-join-finish",
      publicSpki: started.publicSpki,
      serverSpki: started.serverSpki,
      joinId: started.joinId,
      credential: JSON.stringify(credential),
      label,
    },
    60_000,
  );
  await keepJoin(worker, started.publicSpki, res, label);
}

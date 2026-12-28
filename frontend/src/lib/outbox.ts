// lib/outbox.ts — messages the owner has pressed send on and the server has
// not taken yet: their files upload one by one (POST /api/chat/attachments),
// then the message itself goes out carrying the uploaded ids.
//
// Module-level and in memory, like chatDraftStore: a slot (a chat peer id or a
// composer's draft key) keeps its messages across a room switch or a page
// switch, and the uploads keep running; a reload loses them. A message stays
// here until the server has it, and a failed one stays until it is resent or
// discarded.

import { useCallback, useSyncExternalStore } from "react";
import { api } from "../api";
import { sendsWaitForChannelReload } from "../channel/browserChannel";
import type { PendingAttachment } from "../hooks/useAttachmentStaging";
import { registerUnsavedWork } from "./unsavedInput";

export interface OutgoingFile {
  key: string;
  file: Blob;
  previewUri: string;
  filename: string;
  size: number;
  isImage: boolean;
  sentBytes: number;
  /** Set once the upload has landed; a resend reuses it. */
  uploadedId: string | null;
}

export interface OutgoingMessage<P = unknown> {
  id: string;
  text: string;
  files: OutgoingFile[];
  /** What the surface needs besides the text and files to send it again. */
  payload: P;
  state: "sending" | "failed";
  /** The id the server gave the message, once it has answered. */
  postedId: string | null;
  deliverAttempted: boolean;
}

export interface OutgoingTransport<P> {
  /** Send the message carrying `attachmentIds`; resolves once the surface
   * shows it as sent. `posted` names the stored message as soon as the server
   * answers. */
  deliver: (
    message: OutgoingMessage<P>,
    attachmentIds: string[],
    posted: (id: string) => void,
  ) => Promise<void>;
  /** Whether a message carrying these uploaded files is already stored —
   * asked before a resend, because a send whose answer was lost may have
   * landed. */
  alreadyDelivered?: (attachmentIds: string[]) => Promise<boolean>;
}

const NONE: readonly OutgoingMessage[] = Object.freeze([]);
const slots = new Map<string, readonly OutgoingMessage[]>();
const listeners = new Map<string, Set<() => void>>();
let seq = 0;

registerUnsavedWork(() => slots.size > 0);

function notify(slot: string): void {
  for (const cb of [...(listeners.get(slot) ?? [])]) cb();
}

function write(slot: string, next: readonly OutgoingMessage[]): void {
  if (next.length === 0) slots.delete(slot);
  else slots.set(slot, next);
  notify(slot);
}

function find<P>(slot: string, id: string): OutgoingMessage<P> | null {
  return ((slots.get(slot) ?? NONE).find((m) => m.id === id) ?? null) as OutgoingMessage<P> | null;
}

function update(slot: string, id: string, fn: (m: OutgoingMessage) => OutgoingMessage): void {
  const list = slots.get(slot);
  if (!list?.some((m) => m.id === id)) return;
  write(slot, list.map((m) => (m.id === id ? fn(m) : m)));
}

function updateFile(slot: string, id: string, key: string, patch: Partial<OutgoingFile>): void {
  update(slot, id, (m) => ({
    ...m,
    files: m.files.map((f) => (f.key === key ? { ...f, ...patch } : f)),
  }));
}

export function getOutgoing<P>(slot: string): readonly OutgoingMessage<P>[] {
  return (slots.get(slot) ?? NONE) as readonly OutgoingMessage<P>[];
}

export function subscribeOutgoing(slot: string, cb: () => void): () => void {
  let set = listeners.get(slot);
  if (!set) listeners.set(slot, (set = new Set()));
  set.add(cb);
  return () => {
    set.delete(cb);
    if (set.size === 0) listeners.delete(slot);
  };
}

export function useOutgoing<P>(slot: string): readonly OutgoingMessage<P>[] {
  return useSyncExternalStore(
    useCallback((cb: () => void) => subscribeOutgoing(slot, cb), [slot]),
    useCallback(() => getOutgoing<P>(slot), [slot]),
  );
}

async function run<P>(slot: string, id: string, transport: OutgoingTransport<P>): Promise<void> {
  try {
    for (const f of find<P>(slot, id)?.files ?? []) {
      if (f.uploadedId) continue;
      const uploadedId = await api.uploadAttachment(f.file, f.filename, (sentBytes) =>
        updateFile(slot, id, f.key, { sentBytes }),
      );
      updateFile(slot, id, f.key, { uploadedId, sentBytes: f.size });
    }
    const message = find<P>(slot, id);
    if (!message) return;
    const ids = message.files.map((f) => f.uploadedId as string);
    if (
      message.deliverAttempted &&
      ids.length > 0 &&
      transport.alreadyDelivered &&
      (await transport.alreadyDelivered(ids))
    ) {
      discardOutgoing(slot, id);
      return;
    }
    update(slot, id, (m) => ({ ...m, deliverAttempted: true }));
    await transport.deliver({ ...message, deliverAttempted: true }, ids, (postedId) =>
      update(slot, id, (m) => ({ ...m, postedId })),
    );
    discardOutgoing(slot, id);
  } catch (e) {
    console.warn("outbox: send failed", e);
    update(slot, id, (m) => ({
      ...m,
      state: "failed",
      files: m.files.map((f) => (f.uploadedId ? f : { ...f, sentBytes: 0 })),
    }));
  }
}

/** Queue a message in `slot` and start sending it; answers its client id.
 * Answers null and queues nothing while this page waits for its reload into
 * the encrypted channel: the caller keeps the text in its box, where the
 * person can still copy it before that reload. */
export function sendOutgoing<P>(
  slot: string,
  message: { text: string; files: PendingAttachment[]; payload: P },
  transport: OutgoingTransport<P>,
): string | null {
  if (sendsWaitForChannelReload()) return null;
  const id = `out-${++seq}`;
  write(slot, [
    ...(slots.get(slot) ?? NONE),
    {
      id,
      text: message.text,
      files: message.files.map((f) => ({
        key: f.key,
        file: f.file,
        previewUri: f.previewUri,
        filename: f.filename,
        size: f.size,
        isImage: f.isImage,
        sentBytes: f.uploadedId ? f.size : 0,
        uploadedId: f.uploadedId ?? null,
      })),
      payload: message.payload,
      state: "sending",
      postedId: null,
      deliverAttempted: false,
    },
  ]);
  void run(slot, id, transport);
  return id;
}

/** Send a failed message again: only the files that never landed upload.
 * Answers false while this page waits for its reload into the encrypted
 * channel, as `sendOutgoing` does: nothing is sent and the message stays
 * failed, so a reply card keeps 重新決定 to take it back into the box. */
export function retryOutgoing<P>(slot: string, id: string, transport: OutgoingTransport<P>): boolean {
  if (sendsWaitForChannelReload()) return false;
  if (find(slot, id)?.state !== "failed") return true;
  update(slot, id, (m) => ({ ...m, state: "sending" }));
  void run(slot, id, transport);
  return true;
}

export function discardOutgoing(slot: string, id: string): void {
  const list = slots.get(slot);
  if (!list?.some((m) => m.id === id)) return;
  write(slot, list.filter((m) => m.id !== id));
}

/** Drop the failed messages of every slot `gone` picks; one still on its way is
 * left to settle. */
export function discardFailedOutgoing(gone: (slot: string) => boolean): void {
  for (const [slot, list] of [...slots]) {
    if (gone(slot) && list.some((m) => m.state === "failed")) {
      write(slot, list.filter((m) => m.state !== "failed"));
    }
  }
}

/** Remove a message and hand it back, its files as staged attachments again. */
export function takeOutgoing<P>(
  slot: string,
  id: string,
): { text: string; files: PendingAttachment[]; payload: P } | null {
  const message = find<P>(slot, id);
  if (!message) return null;
  discardOutgoing(slot, id);
  return {
    text: message.text,
    payload: message.payload,
    files: message.files.map((f) => ({
      key: f.key,
      file: f.file,
      previewUri: f.previewUri,
      filename: f.filename,
      size: f.size,
      isImage: f.isImage,
      ...(f.uploadedId ? { uploadedId: f.uploadedId } : {}),
    })),
  };
}

/** Empties every slot (tests). */
export function resetOutgoing(): void {
  const had = [...slots.keys()];
  slots.clear();
  for (const slot of had) notify(slot);
}

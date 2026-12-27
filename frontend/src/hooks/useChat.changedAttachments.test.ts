// An event that names a message far above the newest page: its attachment was
// deleted or restored, and the newest-page refetch does not reach it.

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api";
import type { ChatMessage, SseDelta } from "../api/adapter";
import { rereadFailed } from "../lib/failedReads";
import { deferred } from "../test/deferred";
import { useChat } from "./useChat";

const mkMsg = (n: number, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: `c${n}`,
  from: "b",
  to: "owner",
  body: "",
  ts: n,
  attachments: [],
  replyCardId: null,
  ...over,
});
const file = { id: "att-1", url: "/x", filename: "計畫.md", mime: "text/markdown", isImage: false };
const deleted = { ...file, deleted: { restorableUntil: null } };
const named = (id: string): SseDelta => ({ topic: "chat", names: { id, from: "b", to: "owner" }, ids: [id] });

afterEach(() => vi.restoreAllMocks());

/** A room of 60 messages, all held; only c2 and c25 carry a file. */
async function openRoom() {
  const thread = Array.from({ length: 60 }, (_, i) => mkMsg(i));
  for (const n of [2, 25]) thread[n] = mkMsg(n, { attachments: [file] });
  vi.spyOn(api, "listChat").mockImplementation(async (_id, _limit, before) =>
    before ? thread.slice(0, 30) : thread.slice(30),
  );
  vi.spyOn(api, "listChatReads").mockResolvedValue([]);
  const read = vi.spyOn(api, "listChatWindow");
  let hear!: (topic: string, delta?: SseDelta) => void;
  vi.spyOn(api, "subscribeEvents").mockImplementation((cb) => {
    hear = cb;
    return () => {};
  });
  const { result } = renderHook(() => useChat("b"));
  await waitFor(() => expect(result.current.messages).toHaveLength(30));
  await act(() => result.current.loadOlder());
  expect(result.current.messages).toHaveLength(60);
  return {
    read,
    event: (id: string) => act(async () => hear("chat", named(id))),
    ids: () => result.current.messages.map((m) => m.id),
    files: () => result.current.messages[2]!.attachments,
    events: (ids: string[]) => act(async () => ids.forEach((id) => hear("chat", named(id)))),
    filesOf: (n: number) => result.current.messages[n]!.attachments,
    send: () => result.current.send("好"),
  };
}
const answer = (attachments: ChatMessage["attachments"]) => [mkMsg(0), mkMsg(1), mkMsg(2, { attachments })];

it("reads the named rows again in place, and only those that hold files", async () => {
  const room = await openRoom();
  const before = room.ids();
  room.read.mockResolvedValue(answer([deleted]));
  await room.event("c5");
  expect(room.read).not.toHaveBeenCalled();
  await room.event("c2");
  expect(room.files()).toEqual([deleted]);
  expect(room.read.mock.calls).toEqual([["b", { endId: "c2" }, 100]]);
  expect(room.ids()).toEqual(before);
});

it("reads them on the next return to the page when that read failed", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const room = await openRoom();
  room.read.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(answer([deleted]));
  await room.event("c2");
  expect(room.files()).toEqual([file]);
  await act(async () => rereadFailed());
  expect(room.files()).toEqual([deleted]);
});

it("an older answer that arrives last does not replace the newer one", async () => {
  const room = await openRoom();
  const late = deferred<ChatMessage[]>();
  room.read.mockReturnValueOnce(late.promise).mockResolvedValueOnce(answer([file]));
  await room.event("c2");
  await room.event("c2");
  await act(async () => late.resolve(answer([deleted])));
  expect(room.files()).toEqual([file]);
});

it("reads on until every named row is found, when one page does not reach them all", async () => {
  const room = await openRoom();
  room.read.mockImplementation(async (_with, window) =>
    (window as { endId: string }).endId === "c25" ? [mkMsg(25, { attachments: [deleted] })] : answer([deleted]),
  );
  await room.events(["c2", "c25"]);
  expect([room.filesOf(2), room.filesOf(25)]).toEqual([[deleted], [deleted]]);
});

it("reads the named row again while a message of our own is still being sent", async () => {
  const room = await openRoom();
  const posted = deferred<string>();
  vi.spyOn(api, "postChat").mockReturnValue(posted.promise);
  room.read.mockResolvedValue(answer([deleted]));
  let sent!: Promise<void>;
  act(() => {
    sent = room.send();
  });
  await room.event("c2");
  expect(room.files()).toEqual([deleted]);
  await act(async () => {
    posted.resolve("c60");
    await sent;
  });
});

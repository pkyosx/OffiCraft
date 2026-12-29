// Files deleted or restored in messages of any age: the event names the messages,
// and only those the room holds are read again.

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
const changedIn = (ids: string[], other = "b"): SseDelta => ({
  topic: "chat",
  names: { from: other, to: "owner" },
  ids: [other, "owner"],
  filesChangedIn: ids,
});

afterEach(() => vi.restoreAllMocks());

/** A room of 60 messages, all held; only c2, c25 and c35 carry a file. */
async function openRoom({ older = true } = {}) {
  const thread = Array.from({ length: 60 }, (_, i) => mkMsg(i));
  for (const n of [2, 25, 35]) thread[n] = mkMsg(n, { attachments: [file] });
  const newest = vi
    .spyOn(api, "listChat")
    .mockImplementation(async (_id, _limit, before) => (before ? thread.slice(0, 30) : thread.slice(30)));
  const reads = vi.spyOn(api, "listChatReads").mockResolvedValue([]);
  const read = vi.spyOn(api, "listChatWindow");
  let hear!: (topic: string, delta?: SseDelta) => void;
  vi.spyOn(api, "subscribeEvents").mockImplementation((cb) => {
    hear = cb;
    return () => {};
  });
  const { result } = renderHook(() => useChat("b"));
  await waitFor(() => expect(result.current.messages).toHaveLength(30));
  if (older) await act(() => result.current.loadOlder());
  expect(result.current.messages).toHaveLength(older ? 60 : 30);
  newest.mockClear();
  reads.mockClear();
  return {
    read,
    newest,
    reads,
    hearNow: (delta: SseDelta) => hear("chat", delta),
    loadOlder: () => result.current.loadOlder(),
    loadAround: (id: string) => result.current.loadAround(id),
    resetToLatest: () => result.current.resetToLatest(),
    hear: (delta: SseDelta) => act(async () => hear("chat", delta)),
    event: (...ids: string[]) => act(async () => hear("chat", changedIn(ids))),
    ids: () => result.current.messages.map((m) => m.id),
    files: () => result.current.messages[2]!.attachments,
    filesOf: (n: number) => result.current.messages.find((m) => m.id === `c${n}`)?.attachments,
    send: () => result.current.send("好"),
  };
}
const answer = (attachments: ChatMessage["attachments"]) => [mkMsg(0), mkMsg(1), mkMsg(2, { attachments })];

it("reads the held rows again in place, and nothing else", async () => {
  const room = await openRoom();
  const before = room.ids();
  room.read.mockResolvedValue(answer([deleted]));
  await room.event("c2", "c-not-loaded");
  expect(room.files()).toEqual([deleted]);
  expect(room.read.mock.calls).toEqual([["b", { endId: "c2" }, 100]]);
  expect(room.ids()).toEqual(before);
  expect([room.newest.mock.calls, room.reads.mock.calls]).toEqual([[], []]);
});

it("sends nothing for messages it does not hold, or for another conversation", async () => {
  const room = await openRoom();
  await room.event("c-not-loaded");
  await room.hear(changedIn(["c2"], "someone-else"));
  expect([room.read, room.newest, room.reads].map((f) => f.mock.calls)).toEqual([[], [], []]);
  // The same conversation still reads for a new message.
  await room.hear({ topic: "chat", names: { id: "c60", from: "b", to: "owner" }, ids: ["c60"] });
  expect([room.read, room.newest, room.reads].map((f) => f.mock.calls.length)).toEqual([0, 1, 1]);
});

describe("a page asked for before the files changed lands after them, with the old files", () => {
  // c35 is on the newest page, c2 above it.
  const row = (n: number, files: ChatMessage["attachments"]) => mkMsg(n, { attachments: files });
  const newestPage = Array.from({ length: 30 }, (_, i) => (i === 5 ? row(35, [file]) : mkMsg(i + 30)));
  const olderPage = Array.from({ length: 30 }, (_, i) => (i === 2 ? row(2, [file]) : mkMsg(i)));

  /** `ask` sends the read that `late` answers once the files have changed. */
  async function landLate(
    n: number,
    older: boolean,
    ask: (room: Awaited<ReturnType<typeof openRoom>>, late: Promise<ChatMessage[]>) => void | Promise<void>,
  ) {
    const room = await openRoom({ older: !older });
    const late = deferred<ChatMessage[]>();
    await act(async () => ask(room, late.promise));
    room.read.mockImplementation(async () => [row(n, [deleted])]);
    await room.event(`c${n}`);
    await act(async () => late.resolve(older ? olderPage : newestPage));
    await waitFor(() => expect(room.filesOf(n)).toEqual([deleted]));
  }

  it("a reload for a new message", () =>
    landLate(35, false, (room, late) => {
      room.newest.mockReturnValueOnce(late);
      room.hearNow({ topic: "chat", names: { id: "c60", from: "b", to: "owner" }, ids: ["c60"] });
    }));

  it("the re-read after a send", () =>
    landLate(35, false, (room, late) => {
      vi.spyOn(api, "postChat").mockResolvedValue("c60");
      room.newest.mockReturnValueOnce(late);
      void room.send();
    }));

  it("the return to the newest page", () =>
    landLate(35, false, (room, late) => {
      room.newest.mockReturnValueOnce(late);
      void room.resetToLatest();
    }));

  it("the page above", () =>
    landLate(2, true, (room, late) => {
      room.newest.mockReturnValueOnce(late);
      void room.loadOlder();
    }));

  it("the window of a jump", () =>
    landLate(2, true, (room, late) => {
      room.read.mockReturnValueOnce(late).mockResolvedValueOnce([row(2, [file])]);
      void room.loadAround("c2");
    }));

  it("the page above, after another page that was also on its way", async () => {
    const room = await openRoom({ older: false });
    const [above, newest] = [deferred<ChatMessage[]>(), deferred<ChatMessage[]>()];
    await act(async () => {
      room.newest.mockReturnValueOnce(above.promise).mockReturnValueOnce(newest.promise);
      void room.loadOlder();
      room.hearNow({ topic: "chat", names: { id: "c60", from: "b", to: "owner" }, ids: ["c60"] });
    });
    expect(room.newest).toHaveBeenCalledTimes(2);
    room.read.mockImplementation(async () => [row(2, [deleted])]);
    await room.event("c2");
    await act(async () => newest.resolve(newestPage));
    await act(async () => above.resolve(olderPage));
    await waitFor(() => expect(room.filesOf(2)).toEqual([deleted]));
  });

  it.each([
    ["the newest page", 35, "the page above"],
    ["the page above", 2, "a reload for a new message"],
  ])("%s, when the last page on its way fails", async (_name, n, failing) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const room = await openRoom({ older: false });
    const [above, newest] = [deferred<ChatMessage[]>(), deferred<ChatMessage[]>()];
    await act(async () => {
      room.newest.mockReturnValueOnce(above.promise).mockReturnValueOnce(newest.promise);
      void room.loadOlder();
      room.hearNow({ topic: "chat", names: { id: "c60", from: "b", to: "owner" }, ids: ["c60"] });
    });
    room.read.mockImplementation(async () => [row(n, [deleted])]);
    await room.event(`c${n}`);
    const aboveFails = failing === "the page above";
    await act(async () => (aboveFails ? newest.resolve(newestPage) : above.resolve(olderPage)));
    expect(room.filesOf(n)).toEqual([file]);
    await act(async () => (aboveFails ? above : newest).reject(new Error("offline")));
    await waitFor(() => expect(room.filesOf(n)).toEqual([deleted]));
  });

  const offline = () => Promise.reject(new Error("offline"));
  it.each<[string, (room: Awaited<ReturnType<typeof openRoom>>) => unknown]>([
    ["a reload for a new message", (room) => {
      room.newest.mockImplementationOnce(offline);
      room.hearNow({ topic: "chat", names: { id: "c60", from: "b", to: "owner" }, ids: ["c60"] });
    }],
    ["the re-read after a send", (room) => {
      vi.spyOn(api, "postChat").mockResolvedValue("c60");
      room.newest.mockImplementationOnce(offline);
      return room.send();
    }],
    ["the return to the newest page", (room) => {
      room.newest.mockImplementationOnce(offline);
      return room.resetToLatest();
    }],
    ["the page above", (room) => {
      room.newest.mockImplementationOnce(offline);
      return room.loadOlder();
    }],
    ["the window of a jump", (room) => {
      room.read.mockImplementationOnce(offline);
      return room.loadAround("c2");
    }],
  ])("the page above, when %s failed earlier", async (_name, fail) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await landLate(2, true, async (room, late) => {
      await fail(room);
      await vi.waitFor(() => expect(room.newest.mock.calls.length + room.read.mock.calls.length).toBeGreaterThan(0));
      room.newest.mockReturnValueOnce(late);
      void room.loadOlder();
    });
  });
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
  await room.event("c2", "c25");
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

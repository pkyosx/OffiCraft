// The read a send makes after its POST covers the chat events heard before it
// went out, and the event of the message it stored. When that read does not
// happen or fails, the load those events would have sent is sent after all.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import type { ChatMessage, SseDelta } from "../api/adapter";

const h = vi.hoisted(() => ({
  listChat: vi.fn<(w: string, limit?: number) => Promise<unknown[]>>(),
  listChatReads: vi.fn(async () => [] as unknown[]),
  markChatRead: vi.fn(async () => ({}) as unknown),
  postChat: vi.fn<(m: unknown) => Promise<unknown>>(),
  sseHandler: null as ((topic: string, delta?: SseDelta) => void) | null,
}));

vi.mock("../api", () => ({
  api: {
    listChat: h.listChat,
    listChatReads: h.listChatReads,
    markChatRead: h.markChatRead,
    postChat: h.postChat,
    subscribeEvents: (cb: (topic: string, delta?: SseDelta) => void) => {
      h.sseHandler = cb;
      return () => {
        h.sseHandler = null;
      };
    },
  },
}));

import { useChat } from "./useChat";

function mkMsg(id: string, from: string, to: string, ts: number): ChatMessage {
  return { id, from, to, body: `msg ${id}`, ts, attachments: [], replyCardId: null };
}

const OLD = mkMsg("old-1", "b", "owner", 1000);
const SENT = mkMsg("sent-1", "owner", "b", 2000);
const REPLY = mkMsg("r1", "b", "owner", 3000);

function chatDelta(id: string, from: string, to: string, deletedTs?: number): SseDelta {
  return {
    topic: "chat",
    names: { id, from, to },
    ids: [id, from, to],
    ...(deletedTs ? { deletedTs } : {}),
  };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function emit(delta: SseDelta): Promise<void> {
  await act(async () => {
    h.sseHandler?.(delta.topic, delta);
    await Promise.resolve();
    await Promise.resolve();
  });
}

let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  h.listChat.mockReset().mockResolvedValue([OLD]);
  h.postChat.mockReset().mockResolvedValue(SENT.id);
  h.listChatReads.mockClear();
  h.markChatRead.mockClear();
  h.sseHandler = null;
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warnSpy.mockRestore();
});

async function openRoom() {
  const hook = renderHook(() => useChat("b"));
  await waitFor(() => expect(hook.result.current.messages).toHaveLength(1));
  return hook;
}

describe("useChat: the send's own read covers its events", () => {
  it("the sent message's event after the send settled → nothing is read again", async () => {
    const { result } = await openRoom();
    h.listChat.mockResolvedValue([OLD, SENT]);
    await act(async () => {
      await result.current.send("hello");
    });
    expect(h.listChat).toHaveBeenCalledTimes(2);
    expect(h.listChatReads).toHaveBeenCalledTimes(2);

    await emit(chatDelta("sent-1", "owner", "b"));
    expect(h.listChat).toHaveBeenCalledTimes(2);
    expect(h.listChatReads).toHaveBeenCalledTimes(2);
    expect(result.current.messages.map((m) => m.id)).toEqual(["old-1", "sent-1"]);

    // Only once: a later change of the same id is a change of its own.
    await emit(chatDelta("sent-1", "owner", "b"));
    expect(h.listChat).toHaveBeenCalledTimes(3);
  });

  it("a reply heard while the POST is in flight → no load of its own; the send's read shows both", async () => {
    const { result } = await openRoom();
    const post = deferred<unknown>();
    h.postChat.mockReturnValueOnce(post.promise);
    let sending!: Promise<void>;
    act(() => {
      sending = result.current.send("hello");
    });
    await emit(chatDelta("r1", "b", "owner"));
    expect(h.listChat).toHaveBeenCalledTimes(1);

    h.listChat.mockResolvedValue([OLD, SENT, REPLY]);
    await act(async () => {
      post.resolve(SENT.id);
      await sending;
    });
    expect(h.listChat).toHaveBeenCalledTimes(2);
    expect(result.current.messages.map((m) => m.id)).toEqual(["old-1", "sent-1", "r1"]);
  });

  it("a reply heard while the POST is in flight, and the POST fails → the skipped load is sent and the reply shows", async () => {
    const { result } = await openRoom();
    const post = deferred<unknown>();
    h.postChat.mockReturnValueOnce(post.promise);
    let sending!: Promise<void>;
    act(() => {
      sending = result.current.send("hello");
    });
    await emit(chatDelta("r1", "b", "owner"));
    expect(h.listChat).toHaveBeenCalledTimes(1);

    h.listChat.mockResolvedValue([OLD, REPLY]);
    await act(async () => {
      post.reject(new Error("post boom"));
      await sending.catch(() => {});
    });
    await waitFor(() => expect(result.current.messages.map((m) => m.id)).toEqual(["old-1", "r1"]));
    expect(h.listChat).toHaveBeenCalledTimes(2);
    // As the skipped event would have, the receipts are read too.
    expect(h.listChatReads).toHaveBeenCalledTimes(2);
  });

  it("the sent message's event while the send's read is in flight, and that read fails → the skipped load is sent and the message shows", async () => {
    const { result } = await openRoom();
    const read = deferred<unknown[]>();
    h.listChat.mockReturnValueOnce(read.promise);
    let sending!: Promise<void>;
    await act(async () => {
      sending = result.current.send("hello");
      await Promise.resolve();
    });
    expect(h.listChat).toHaveBeenCalledTimes(2);
    await emit(chatDelta("sent-1", "owner", "b"));
    expect(h.listChat).toHaveBeenCalledTimes(2);

    h.listChat.mockResolvedValue([OLD, SENT]);
    await act(async () => {
      read.reject(new Error("read boom"));
      await sending;
    });
    await waitFor(() => expect(result.current.messages.map((m) => m.id)).toEqual(["old-1", "sent-1"]));
    expect(h.listChat).toHaveBeenCalledTimes(3);
    expect(h.listChatReads).toHaveBeenCalledTimes(2);
  });

  it("the sent message's event heard while the POST is in flight → a later event of the same id loads", async () => {
    const { result } = await openRoom();
    const post = deferred<unknown>();
    h.postChat.mockReturnValueOnce(post.promise);
    let sending!: Promise<void>;
    act(() => {
      sending = result.current.send("hello");
    });
    await emit(chatDelta("sent-1", "owner", "b"));
    h.listChat.mockResolvedValue([OLD, SENT]);
    await act(async () => {
      post.resolve(SENT.id);
      await sending;
    });
    expect(h.listChat).toHaveBeenCalledTimes(2);

    await emit(chatDelta("sent-1", "owner", "b"));
    expect(h.listChat).toHaveBeenCalledTimes(3);
  });

  it("the deletion of the sent message is not covered by the send", async () => {
    const { result } = await openRoom();
    h.listChat.mockResolvedValue([OLD, SENT]);
    await act(async () => {
      await result.current.send("hello");
    });
    await emit(chatDelta("sent-1", "owner", "b", 2500));
    expect(h.listChat).toHaveBeenCalledTimes(3);
  });
});

describe("useChat.markRead", () => {
  it("sends a point once; the same or an older point sends nothing, a newer one does, and a failed one is sent again", async () => {
    const { result } = await openRoom();
    await act(async () => {
      await result.current.markRead(1000);
      await result.current.markRead(1000);
      await result.current.markRead(900);
    });
    expect(h.markChatRead.mock.calls).toEqual([[{ peer: "b", lastReadTs: 1000 }]]);

    h.markChatRead.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      await result.current.markRead(2000);
      await result.current.markRead(2000);
    });
    expect(h.markChatRead.mock.calls).toEqual([
      [{ peer: "b", lastReadTs: 1000 }],
      [{ peer: "b", lastReadTs: 2000 }],
      [{ peer: "b", lastReadTs: 2000 }],
    ]);
  });

  it("the same point asked again while its send is on the way, and that send fails → it is sent again at once", async () => {
    const { result } = await openRoom();
    const first = deferred<unknown>();
    h.markChatRead.mockReturnValueOnce(first.promise);
    let marking!: Promise<void>;
    await act(async () => {
      marking = result.current.markRead(2000);
      await result.current.markRead(2000);
    });
    expect(h.markChatRead).toHaveBeenCalledTimes(1);
    await act(async () => {
      first.reject(new Error("offline"));
      await marking;
    });
    expect(h.markChatRead.mock.calls).toEqual([
      [{ peer: "b", lastReadTs: 2000 }],
      [{ peer: "b", lastReadTs: 2000 }],
    ]);
  });

  it("a failed send that nobody asked for again while it was on the way is not sent again by itself", async () => {
    const { result } = await openRoom();
    h.markChatRead.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      await result.current.markRead(2000);
    });
    expect(h.markChatRead).toHaveBeenCalledTimes(1);
  });
});

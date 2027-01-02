import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { ChatMessage, SseDelta } from "../api/adapter";
import { useChat } from "./useChat";
import type { JumpOutcome } from "./useChat";

const idOf = (n: number) => `c${String(n).padStart(4, "0")}`;

function mkMsg(ts: number, id = idOf(ts)): ChatMessage {
  return { id, from: "b", to: "owner", body: id, ts, attachments: [], replyCardId: null };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
});

afterEach(() => vi.restoreAllMocks());

async function openRoom(count: number) {
  const server = Array.from({ length: count }, (_, i) => mkMsg(i));
  const listChat = vi
    .spyOn(api, "listChat")
    .mockImplementation(async (_withId, limit = 30, before) => {
      const rows = before
        ? server.filter(
            (m) =>
              m.ts < before.beforeTs ||
              (m.ts === before.beforeTs && m.id < before.beforeId),
          )
        : server;
      return rows.slice(Math.max(0, rows.length - limit));
    });
  const listChatWindow = vi
    .spyOn(api, "listChatWindow")
    .mockImplementation(async (_withId, anchor, limit) => {
      const at = server.findIndex((m) => m.id === (anchor.endId ?? anchor.startId));
      return anchor.endId
        ? server.slice(Math.max(0, at + 1 - limit), at + 1)
        : server.slice(at, at + limit);
    });
  vi.spyOn(api, "listChatReads").mockResolvedValue([]);
  let notify!: (topic: string, delta?: SseDelta) => void;
  vi.spyOn(api, "subscribeEvents").mockImplementation((cb) => {
    notify = cb;
    return () => {};
  });
  const { result } = renderHook(() => useChat("b"));
  await waitFor(() => expect(result.current.messages).toHaveLength(Math.min(count, 30)));
  const hear = (id: string) =>
    act(async () =>
      notify("chat", { topic: "chat", names: { id, from: "b", to: "owner" }, ids: [id] }),
    );
  const ids = () => result.current.messages.map((m) => m.id);
  return { server, listChat, listChatWindow, result, hear, ids };
}

describe("useChat 讀取的先後與跳轉", () => {
  it("兩次更新的回應先後顛倒時,訊息仍照時間排列", async () => {
    const room = await openRoom(30);
    const first = deferred<ChatMessage[]>();
    const second = deferred<ChatMessage[]>();
    const beforeNew = room.server.slice();
    room.listChat.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await room.hear(idOf(29));
    room.server.push(mkMsg(30));
    await room.hear(idOf(30));
    await waitFor(() => expect(room.listChat).toHaveBeenCalledTimes(3));

    await act(async () => second.resolve(room.server.slice(-30)));
    await act(async () => first.resolve(beforeNew));

    expect(room.ids()).toEqual(room.server.map((m) => m.id));
  });

  it("接縫兩邊的訊息時間相同時,中間那一則照樣補回來", async () => {
    const room = await openRoom(30);
    room.server.push(mkMsg(29, "c0029a"), mkMsg(29, "c0029b"));
    for (let ts = 30; ts < 59; ts++) room.server.push(mkMsg(ts));

    await room.hear(idOf(58));

    await waitFor(() => expect(room.ids().at(-1)).toBe(idOf(58)));
    expect(room.ids()).toEqual(room.server.map((m) => m.id));
  });

  it("中間缺了訊息的提示,在回到最新之後還在", async () => {
    const room = await openRoom(30);
    for (let ts = 30; ts < 90; ts++) room.server.push(mkMsg(ts));
    const read = room.listChat.getMockImplementation()!;
    room.listChat.mockImplementation(async (withId, limit, before) => {
      if (before) throw new Error("502");
      return read(withId, limit, before);
    });
    await room.hear(idOf(89));
    await waitFor(() => expect(room.result.current.gapSuspected).toBe(true));

    await act(async () => {
      await room.result.current.resetToLatest();
    });

    expect(room.result.current.gapSuspected).toBe(true);
  });

  it("往上捲的那一頁在跳轉途中到了,跳轉仍然一次就成功", async () => {
    const room = await openRoom(200);
    const older = deferred<ChatMessage[]>();
    const above = deferred<ChatMessage[]>();
    room.listChat.mockReturnValueOnce(older.promise);
    room.listChatWindow.mockReturnValueOnce(above.promise);
    let paging!: Promise<void>;
    let jump!: Promise<JumpOutcome>;
    await act(async () => {
      paging = room.result.current.loadOlder();
      jump = room.result.current.loadAround(idOf(50));
    });

    await act(async () => {
      older.resolve(room.server.slice(140, 170));
      await paging;
    });
    let outcome: JumpOutcome | undefined;
    await act(async () => {
      above.resolve(room.server.slice(21, 51));
      outcome = await jump;
    });

    expect(outcome).toBe("found");
    expect(room.ids()).toEqual(room.server.slice(21).map((m) => m.id));
  });

  it("目標後面超過兩千則時,跳轉仍一路載到最新那一則", async () => {
    const room = await openRoom(2500);

    await act(async () => {
      await room.result.current.loadAround(idOf(10));
    });

    expect(room.ids()).toEqual(room.server.map((m) => m.id));
    expect(room.result.current.hasNewer).toBe(false);
  });

  it("連跳兩次時,轉圈到第二次的訊息出現才結束", async () => {
    const room = await openRoom(200);
    const first = deferred<ChatMessage[]>();
    const second = deferred<ChatMessage[]>();
    room.listChatWindow
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(Promise.resolve(room.server.slice(150)))
      .mockReturnValueOnce(second.promise);
    let jumpA!: Promise<JumpOutcome>;
    let jumpB!: Promise<JumpOutcome>;
    await act(async () => {
      jumpA = room.result.current.loadAround(idOf(150));
      jumpB = room.result.current.loadAround(idOf(120));
    });

    await act(async () => {
      first.resolve(room.server.slice(121, 151));
      await jumpA;
    });
    expect(room.result.current.initialLoading).toBe(true);

    await act(async () => {
      second.resolve(room.server.slice(91, 121));
      await jumpB;
    });
    expect(room.result.current.initialLoading).toBe(false);
    expect(room.ids()).toContain(idOf(120));
  });

  it("只附檔案、沒有打字時照樣送出", async () => {
    const room = await openRoom(1);
    const post = vi.spyOn(api, "postChat").mockResolvedValue("c-sent");
    const posted = vi.fn();

    await act(() => room.result.current.send("", [{ id: "att-1" }], undefined, undefined, posted));

    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ to: "b", body: "", attachments: [{ id: "att-1" }] }),
    );
    expect(posted).toHaveBeenCalledWith("c-sent");
  });
});

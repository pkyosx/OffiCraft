import { act, fireEvent, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { zh } from "../i18n/locales/zh";
import type { ChatMessage } from "../api/adapter";
import type { JumpOutcome } from "../hooks/useChat";
import { resetChatDrafts } from "../lib/chatDraftStore";
import { resetOutgoing } from "../lib/outbox";
import type { Member } from "../types";
import { ChatArea } from "./ChatArea";

const VIEW = { scrollHeight: 1000, clientHeight: 200 };
const BOTTOM = VIEW.scrollHeight - VIEW.clientHeight;

const chat = {
  messages: [] as ChatMessage[],
  hasMore: false,
  hasNewer: false,
  send: vi.fn((): Promise<void> => new Promise(() => {})),
  markRead: vi.fn(async (_ts: number) => {}),
  loadOlder: vi.fn(async () => {}),
  loadAround: vi.fn(async (_id: string): Promise<JumpOutcome> => "found"),
  resetToLatest: vi.fn(async () => true),
};

vi.mock("../hooks/useChat", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../hooks/useChat")>()),
  useChat: (): ReturnType<typeof import("../hooks/useChat").useChat> => ({
    ...chat,
    peerLastReadTs: 0,
    initialLoading: false,
    gapSuspected: false,
    cancelJump: () => {},
    stayOffLatest: () => {},
    entryUnreadId: null,
  }),
}));

function mkMember(lifecycle: Member["lifecycle"]): Member {
  return {
    id: "b",
    name: "Beto",
    role: "assistant",
    status: lifecycle === "online" ? "online" : "offline",
    lifecycle,
    model: "opus",
    effort: "medium",
    kind: "staff",
    desiredMachineId: "",
    machine: null,
    account: null,
    contextPct: null,
    estimatedCost: null,
    bankedCost: null,
    terminalAttachCommand: "",
    refocusSince: null,
    lastOp: "",
    lastOpOk: null,
    lastOpLog: "",
    lastOpAt: null,
    unreadCount: 0,
  };
}

function mkMsg(ts: number): ChatMessage {
  return {
    id: `c${ts}`,
    from: "b",
    to: "owner",
    body: `msg ${ts}`,
    ts,
    attachments: [],
    replyCardId: null,
  };
}

function setGeometry(el: Element, geo: Partial<typeof VIEW & { scrollTop: number }>) {
  for (const [key, value] of Object.entries(geo))
    Object.defineProperty(el, key, { configurable: true, writable: true, value });
}

function openRoom(jumpToMsgId?: string, lifecycle: Member["lifecycle"] = "online") {
  const room = (target?: string) => (
    <I18nProvider>
      <ChatArea member={mkMember(lifecycle)} members={[mkMember(lifecycle)]} jumpToMsgId={target} />
    </I18nProvider>
  );
  const { container, rerender } = render(room(jumpToMsgId));
  const list = () => container.querySelector<HTMLElement>(".chat__messages")!;
  return {
    container,
    list,
    scrollTo(scrollTop: number) {
      setGeometry(list(), { ...VIEW, scrollTop });
      fireEvent.scroll(list());
    },
    update: (target = jumpToMsgId) => act(async () => rerender(room(target))),
    type(text: string) {
      fireEvent.change(container.querySelector(".chat__input")!, { target: { value: text } });
    },
    pressSend: () =>
      act(async () => {
        fireEvent.click(container.querySelector(".chat__send")!);
      }),
    shown: () =>
      [...container.querySelectorAll(".chat__msg-text")].map((el) => el.textContent?.trim()),
    preview: () =>
      container.querySelector("[data-testid='chat-new-msg-preview']")?.textContent ?? "",
    notices: () =>
      [...container.querySelectorAll(".chat__jump-miss")].map((el) => el.textContent),
  };
}

beforeEach(() => {
  localStorage.clear();
  resetChatDrafts();
  resetOutgoing();
  document.hasFocus = () => true;
  Object.assign(chat, { messages: [], hasMore: false, hasNewer: false });
  chat.send.mockClear();
  chat.markRead.mockClear();
  chat.loadOlder.mockReset().mockImplementation(async () => {});
  chat.loadAround.mockReset().mockImplementation(async () => "found");
  chat.resetToLatest.mockClear();
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const box = this.closest<HTMLElement>(".chat__messages");
    const bottom =
      box === null
        ? 0
        : box === this
          ? box.clientHeight
          : box.scrollHeight - box.scrollTop;
    return new DOMRect(0, 0, 0, bottom);
  };
  Element.prototype.scrollIntoView = function (this: Element) {
    const box = this.closest<HTMLElement>(".chat__messages");
    if (box) box.scrollTop = box.scrollHeight - box.clientHeight;
  };
});

describe("ChatArea 讀者的位置", () => {
  it("往上捲著讀時送出一則,畫面捲到最底", async () => {
    chat.messages = [mkMsg(1), mkMsg(2)];
    const room = openRoom();
    room.scrollTo(100);

    room.type("我在這裡");
    await room.pressSend();

    expect(room.shown()).toEqual(["msg 1", "msg 2", "我在這裡"]);
    expect(room.list().scrollTop).toBeGreaterThanOrEqual(BOTTOM);
  });

  it("停在沒載完的舊訊息時送出,先去最新,送出中的那則接在最新訊息後面", async () => {
    chat.messages = [mkMsg(1), mkMsg(2)];
    chat.hasNewer = true;
    const room = openRoom();
    room.scrollTo(100);

    room.type("我在這裡");
    await room.pressSend();
    expect(chat.resetToLatest).toHaveBeenCalledTimes(1);
    expect(room.shown()).toEqual(["msg 1", "msg 2"]);

    chat.messages = [mkMsg(8), mkMsg(9)];
    chat.hasNewer = false;
    await room.update();
    expect(room.shown()).toEqual(["msg 8", "msg 9", "我在這裡"]);
  });

  it("等更早的訊息時來了新訊息,讀的位置不變,預覽列顯示新的那一則", async () => {
    chat.messages = [mkMsg(5), mkMsg(6)];
    chat.hasMore = true;
    let land!: () => void;
    chat.loadOlder.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          land = resolve;
        }),
    );
    const room = openRoom();
    room.scrollTo(100);
    expect(chat.loadOlder).toHaveBeenCalledTimes(1);

    chat.messages = [...chat.messages, mkMsg(7)];
    await room.update();
    chat.messages = [mkMsg(3), mkMsg(4), ...chat.messages];
    setGeometry(room.list(), { scrollHeight: 1300 });
    await room.update();
    await act(async () => land());

    expect(room.list().scrollTop).toBe(400);
    expect(room.preview()).toContain("msg 7");
  });

  it("更新後有一則插在中間時,預覽列顯示那一則", async () => {
    chat.messages = [mkMsg(1), mkMsg(3)];
    const room = openRoom();
    room.scrollTo(100);

    chat.messages = [mkMsg(1), mkMsg(2), mkMsg(3)];
    await room.update();

    expect(room.preview()).toContain("msg 2");
  });

  it("按「回到最新」沒讀到時,之後的附件更新不移動畫面", async () => {
    chat.messages = [mkMsg(1), mkMsg(2)];
    chat.hasNewer = true;
    const room = openRoom();
    room.scrollTo(100);
    await act(async () => {
      fireEvent.click(room.container.querySelector("[data-testid='chat-jump-latest']")!);
    });

    chat.messages = chat.messages.map((m) => ({ ...m }));
    await room.update();

    expect(room.list().scrollTop).toBe(100);
  });
});

describe("ChatArea 跳到某一則的結果", () => {
  it("被下一次跳轉取代時,位置不動,也沒有提示", async () => {
    chat.messages = [mkMsg(8), mkMsg(9)];
    let cancelFirst!: (outcome: JumpOutcome) => void;
    chat.loadAround
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            cancelFirst = resolve;
          }),
      )
      .mockImplementationOnce(() => new Promise(() => {}));
    const room = openRoom("c1");
    room.scrollTo(100);
    await room.update("c2");

    await act(async () => cancelFirst("cancelled"));

    expect(chat.loadAround.mock.calls).toEqual([["c1"], ["c2"]]);
    expect(room.list().scrollTop).toBe(100);
    expect(room.notices()).toEqual([]);
  });

  it("訊息不在、聊天室又是空的時,照樣說找不到", async () => {
    chat.loadAround.mockResolvedValue("missing");
    const room = openRoom("c1");
    await room.update();

    expect(room.notices()).toHaveLength(1);
    expect(room.notices()[0]).toContain(zh.chat.jumpTargetMissing);
  });

  it("跳轉後捲進離底不遠的地方,就標成已讀", async () => {
    let land!: (outcome: JumpOutcome) => void;
    chat.messages = [mkMsg(8)];
    chat.loadAround.mockImplementation(
      () =>
        new Promise((resolve) => {
          land = resolve;
        }),
    );
    const room = openRoom("c1");
    setGeometry(room.list(), { ...VIEW, scrollTop: 0 });
    chat.messages = [mkMsg(1), mkMsg(2), mkMsg(9)];
    await room.update();
    await act(async () => land("found"));
    room.scrollTo(300);
    expect(chat.markRead.mock.calls).toEqual([]);

    room.scrollTo(BOTTOM - 60);

    expect(chat.markRead).toHaveBeenCalledWith(9);
  });
});

describe("ChatArea 標成已讀", () => {
  it("看過最底之後往上捲著讀,新來的訊息也標成已讀", async () => {
    chat.messages = [mkMsg(1), mkMsg(2)];
    const room = openRoom();
    room.scrollTo(BOTTOM);
    room.scrollTo(100);
    expect(chat.markRead).toHaveBeenLastCalledWith(2);

    chat.messages = [...chat.messages, mkMsg(3)];
    await room.update();

    expect(chat.markRead).toHaveBeenLastCalledWith(3);
  });
});

describe("ChatArea 對方已離開的聊天室", () => {
  it("往上捲著讀時來了新訊息,照樣出現預覽列", async () => {
    chat.messages = [mkMsg(1)];
    const room = openRoom(undefined, "offline");
    expect(room.container.querySelector(".chat__composer-locked")?.textContent).toBe(
      zh.chat.composerPeerLeft,
    );
    room.scrollTo(100);

    chat.messages = [mkMsg(1), mkMsg(2)];
    await room.update();

    expect(room.preview()).toContain("msg 2");
  });
});

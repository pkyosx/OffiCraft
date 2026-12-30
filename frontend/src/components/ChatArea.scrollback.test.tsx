// ChatArea scrollback (T-bf82) — the component-side pins:
//
//   1. TOP TRIGGER: scrolling near the top (<120px) with hasMore pulls one
//      older page; hasMore=false renders the "已到最早訊息" marker instead
//      and never fires a load.
//   2. PREPEND ≠ FRESH: loaded history must never arm the "有新訊息" chip
//      nor re-anchor the unread divider (the prevIdsRef diff would otherwise
//      misread a prepend as fresh inbound).
//   3. SCROLL COMPENSATION: the viewport keeps the row the owner was reading
//      — scrollTop grows by exactly the height the prepend added.
//   4. 收折 × 分頁 boundary: an EXPANDED inter-agent block stays expanded
//      when a history prepend merges an older run into it and thereby
//      changes the group's first-message id (the collapse key).
//
// jsdom has no layout: scroll geometry is defined per test and
// scrollIntoView is stubbed (same technique as ChatArea.unread-jump.test).

import { describe, it, expect, vi, beforeEach } from "vitest";
import { useState } from "react";
import { render, fireEvent, act } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { ChatArea } from "./ChatArea";
import type { Member } from "../types";
import type { ChatMessage } from "../api/adapter";

// Stateful useChat stand-in: loadOlder() PREPENDS `olderPage` (like the real
// hook) so the component's anchoring/bookkeeping sees a real state commit.
let initialMessages: ChatMessage[] = [];
let olderPage: ChatMessage[] = [];
// New messages that land in the same commit as the older page.
let arrivingWithOlder: ChatMessage[] = [];
let hasMore = true;
let loadOlderCalls = 0;
// Re-commits the same messages, as a refetch with nothing new does.
let refetchSameMessages: () => void = () => {};
// Optional test hook run inside loadOlder BEFORE the prepend commits (used to
// grow the fake scrollHeight so the compensation math is observable).
let onLoadOlder: (() => void) | null = null;
// When true, loadOlder never settles — the hung `GET /api/chat?before=` the
// fourth review measured (the data API has no timeout and no AbortController).
let hangLoadOlder = false;

vi.mock("../hooks/useChat", () => ({
  useChat: () => {
    const [msgs, setMsgs] = useState<ChatMessage[]>(() => initialMessages);
    refetchSameMessages = () => setMsgs((prev) => [...prev]);
    return {
      messages: msgs,
      peerLastReadTs: 0,
      send: vi.fn(() => Promise.resolve()),
      markRead: vi.fn(() => Promise.resolve()),
      hasMore,
      loadOlder: async () => {
        loadOlderCalls += 1;
        if (hangLoadOlder) return new Promise<void>(() => {});
        onLoadOlder?.();
        setMsgs((prev) => [...olderPage, ...prev, ...arrivingWithOlder]);
      },
    };
  },
}));

function mkMember(id = "b", name = "Beto"): Member {
  return {
    id,
    name,
    role: "assistant",
    status: "online",
    lifecycle: "online",
    model: "opus",
    effort: "medium",
    kind: "staff",
    desiredMachineId: "",
    machine: null,
    account: null,
    contextPct: null,
    estimatedCost: null,
    bankedCost: null,
    terminalAttachCommand: `tmux -L officraft attach -t member-${id}`,
    refocusSince: null,
    lastOp: "",
    lastOpOk: null,
    lastOpLog: "",
    lastOpAt: null,
    unreadCount: 0,
  };
}

function mkMsg(id: string, from: string, to: string, ts: number): ChatMessage {
  return {
    id,
    from,
    to,
    body: `msg ${id}`,
    ts,
    attachments: [],
    replyCardId: null,
  };
}

function setScrollGeometry(
  el: Element,
  geo: { scrollHeight: number; clientHeight: number; scrollTop: number },
) {
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    value: geo.scrollHeight,
  });
  Object.defineProperty(el, "clientHeight", {
    configurable: true,
    value: geo.clientHeight,
  });
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    writable: true,
    value: geo.scrollTop,
  });
}

const BETO = mkMember();
const ALMA = mkMember("a", "Alma");

function renderChat() {
  return render(
    <I18nProvider>
      <ChatArea member={BETO} members={[BETO, ALMA]} />
    </I18nProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  initialMessages = [];
  olderPage = [];
  arrivingWithOlder = [];
  hasMore = true;
  loadOlderCalls = 0;
  onLoadOlder = null;
  hangLoadOlder = false;
});

describe("scroll-top history loading", () => {
  it("near the top pulls one older page; the prepend keeps the viewport row (scrollTop compensation)", async () => {
    initialMessages = [
      mkMsg("c2", "b", "owner", 2000),
      mkMsg("c3", "b", "owner", 2001),
    ];
    olderPage = [mkMsg("c1", "b", "owner", 1000)];
    const { container } = renderChat();
    const list = container.querySelector(".chat__messages")!;

    // Scrolled near the top (scrollTop 100 < 120), far from the bottom.
    setScrollGeometry(list, {
      scrollHeight: 1000,
      clientHeight: 200,
      scrollTop: 100,
    });
    // The prepend adds 300px of history above the fold.
    onLoadOlder = () =>
      Object.defineProperty(list, "scrollHeight", {
        configurable: true,
        value: 1300,
      });
    await act(async () => {
      fireEvent.scroll(list);
    });

    expect(loadOlderCalls).toBe(1);
    // The older message rendered above the previous first row.
    const ids = Array.from(list.querySelectorAll("[data-msg-id]")).map((el) =>
      el.getAttribute("data-msg-id"),
    );
    expect(ids).toEqual(["c1", "c2", "c3"]);
    // Compensation: scrollTop grew by exactly the added height (100 + 300).
    expect((list as HTMLElement).scrollTop).toBe(400);
  });

  // T-124 — 往上滑要載得到,即使這一頁短到根本捲不動。
  //
  // 一頁 30 則裡大部分是成員間對話時,那些列被摺成一行的塊,整頁比面板還短:
  // 捲動盒沒有 overflow,瀏覽器就一個 scroll 事件都不會發,只靠 scroll 事件武裝
  // 的載入於是永遠不會被觸發。wheel 照樣會發。
  //
  // ⚠️ jsdom 這一格只釘「wheel 也是一道門」;那個門是必要的(真的沒有 scroll
  // 事件可用)這件事量的是版面,由 visual-guards/chat-inter-agent-scrollback
  // 在真的 Chromium 裡釘。
  it("往上轉滾輪會載入更舊那一頁,即使這一頁短到發不出 scroll 事件", async () => {
    initialMessages = [
      mkMsg("c2", "b", "owner", 2000),
      mkMsg("c3", "b", "owner", 2001),
    ];
    olderPage = [mkMsg("c1", "b", "owner", 1000)];
    const { container } = renderChat();
    const list = container.querySelector(".chat__messages")!;

    // 內容比面板短 ⇒ 捲不動 ⇒ 這一格 scrollTop 永遠是 0,也永遠沒有 scroll 事件。
    setScrollGeometry(list, {
      scrollHeight: 200,
      clientHeight: 200,
      scrollTop: 0,
    });

    // 往下轉不是在要更舊的訊息,不該去撈。
    await act(async () => {
      fireEvent.wheel(list, { deltaY: 120 });
    });
    expect(loadOlderCalls).toBe(0);

    await act(async () => {
      fireEvent.wheel(list, { deltaY: -120 });
    });
    expect(loadOlderCalls).toBe(1);
    const ids = Array.from(list.querySelectorAll("[data-msg-id]")).map((el) =>
      el.getAttribute("data-msg-id"),
    );
    expect(ids).toEqual(["c1", "c2", "c3"]);
  });

  // 手指的那道門(owner 圈定 rc-b5b3c307b90d)。手指往下拖 = 伸手去拿上面的東西,
  // 跟往上轉滾輪是同一個請求;往上拖是往新的方向走,不該撈。
  //
  // ⚠️ 同樣地,「這一格非有不可」量的是版面與真的觸控輸入,由
  // visual-guards/chat-inter-agent-scrollback 的手機那一段在真的 Chromium 裡釘。
  it("手指往下拖會載入更舊那一頁,往上拖不會", async () => {
    initialMessages = [
      mkMsg("c2", "b", "owner", 2000),
      mkMsg("c3", "b", "owner", 2001),
    ];
    olderPage = [mkMsg("c1", "b", "owner", 1000)];
    const { container } = renderChat();
    const list = container.querySelector(".chat__messages")!;
    setScrollGeometry(list, {
      scrollHeight: 200,
      clientHeight: 200,
      scrollTop: 0,
    });

    // 往上拖:內容往新的方向走,不撈。
    await act(async () => {
      fireEvent.touchStart(list, { touches: [{ clientY: 300 }] });
      fireEvent.touchMove(list, { touches: [{ clientY: 240 }] });
      fireEvent.touchEnd(list, { touches: [] });
    });
    expect(loadOlderCalls).toBe(0);

    await act(async () => {
      fireEvent.touchStart(list, { touches: [{ clientY: 240 }] });
      fireEvent.touchMove(list, { touches: [{ clientY: 320 }] });
      fireEvent.touchEnd(list, { touches: [] });
    });
    expect(loadOlderCalls).toBe(1);
    const ids = Array.from(list.querySelectorAll("[data-msg-id]")).map((el) =>
      el.getAttribute("data-msg-id"),
    );
    expect(ids).toEqual(["c1", "c2", "c3"]);
  });

  // 一次手勢一頁(owner 圈定 rc-3bceed6d9e0a)。滾輪那一串沒有結束事件,所以手勢的
  // 邊界是「安靜下來」;手指有 touchstart 這個真的邊界,不需要時鐘。
  it("同一次手勢只買一頁:滾輪與它帶出的 scroll 事件只撈一次,安靜之後的下一次滑動或手勢外的捲動才會再撈", async () => {
    initialMessages = [
      mkMsg("c2", "b", "owner", 2000),
      mkMsg("c3", "b", "owner", 2001),
    ];
    olderPage = [mkMsg("c1", "b", "owner", 1000)];
    const { container } = renderChat();
    const list = container.querySelector(".chat__messages")!;
    setScrollGeometry(list, {
      scrollHeight: 200,
      clientHeight: 200,
      scrollTop: 0,
    });
    const at = async (ms: number, fire: () => void) => {
      vi.setSystemTime(new Date(1_000_000 + ms));
      await act(async () => {
        fire();
      });
    };
    const wheelUp = () => fireEvent.wheel(list, { deltaY: -120 });
    const scroll = () => fireEvent.scroll(list);
    const scrollTo = (top: number) => {
      (list as HTMLElement).scrollTop = top;
    };

    vi.useFakeTimers();
    try {
      await at(0, wheelUp);
      expect(loadOlderCalls).toBe(1);
      // 同一次滑動的其餘事件(幾十毫秒內)不再買第二頁 —— 它們把面板帶回頂端時
      // 發出的 scroll 事件也一樣。
      for (const dt of [16, 32, 48, 64]) await at(dt, wheelUp);
      await at(70, scroll);
      await at(214, scroll);
      expect(loadOlderCalls).toBe(1);

      // 安靜一段時間之後,那是新的一次滑動。
      await at(500, wheelUp);
      expect(loadOlderCalls).toBe(2);

      // 這一次滑動轉第一格時還離頂端很遠,是捲動把它帶進頂端那一帶的:那一頁由
      // scroll 事件買,同一次滑動後面的滾輪不再買。
      scrollTo(400);
      await at(1500, wheelUp);
      expect(loadOlderCalls).toBe(2);
      scrollTo(0);
      await at(1510, scroll);
      expect(loadOlderCalls).toBe(3);
      for (const dt of [1520, 1536, 1552]) await at(dt, wheelUp);
      expect(loadOlderCalls).toBe(3);

      // 沒有滑動在進行時(拖捲軸、鍵盤),捲到頂端照樣會撈。
      await at(3000, scroll);
      expect(loadOlderCalls).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  // 讀的人要捲過一整個畫面才回得到頂端,那一次到頂是新的要求。
  it("同一次手勢裡,落地那一頁至少一個畫面高時再回到頂端會再撈,不到一個畫面高不會", async () => {
    initialMessages = [
      mkMsg("c2", "b", "owner", 2000),
      mkMsg("c3", "b", "owner", 2001),
    ];
    const { container } = renderChat();
    const list = container.querySelector(".chat__messages")! as HTMLElement;
    setScrollGeometry(list, {
      scrollHeight: 400,
      clientHeight: 200,
      scrollTop: 0,
    });
    let pageNo = 0;
    let pageHeight = 0;
    onLoadOlder = () => {
      pageNo += 1;
      olderPage = [mkMsg(`p${pageNo}`, "b", "owner", 1000 - pageNo)];
      Object.defineProperty(list, "scrollHeight", {
        configurable: true,
        value: list.scrollHeight + pageHeight,
      });
    };
    const at = async (ms: number, fire: () => void) => {
      vi.setSystemTime(new Date(1_000_000 + ms));
      await act(async () => {
        fire();
      });
    };
    const wheelUp = () => fireEvent.wheel(list, { deltaY: -120 });
    const touchDown = (y: number) =>
      fireEvent.touchMove(list, { touches: [{ clientY: y }] });

    vi.useFakeTimers();
    try {
      pageHeight = 150;
      await at(0, wheelUp);
      expect(loadOlderCalls).toBe(1);
      expect(list.scrollTop).toBe(150);
      list.scrollTop = 0;
      await at(16, wheelUp);
      expect(loadOlderCalls).toBe(1);

      pageHeight = 200;
      await at(500, wheelUp);
      expect(loadOlderCalls).toBe(2);
      expect(list.scrollTop).toBe(200);
      list.scrollTop = 0;
      await at(516, wheelUp);
      expect(loadOlderCalls).toBe(3);

      list.scrollTop = 0;
      await at(2000, () => {
        fireEvent.touchStart(list, { touches: [{ clientY: 100 }] });
      });
      await at(2000, () => touchDown(180));
      expect(loadOlderCalls).toBe(4);
      list.scrollTop = 0;
      await at(2000, () => touchDown(260));
      expect(loadOlderCalls).toBe(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("同一次手指滑動只買一頁,手指放開再滑才會再撈", async () => {
    initialMessages = [
      mkMsg("c2", "b", "owner", 2000),
      mkMsg("c3", "b", "owner", 2001),
    ];
    olderPage = [mkMsg("c1", "b", "owner", 1000)];
    const { container } = renderChat();
    const list = container.querySelector(".chat__messages")!;
    setScrollGeometry(list, {
      scrollHeight: 200,
      clientHeight: 200,
      scrollTop: 0,
    });

    // 🔴 每一個 touchmove 各自 await 落地。全部塞在同一個 act 裡的話,第二、三個
    // 事件會撞上還沒結束的那一次請求(既有的 in-flight 鎖),於是不管有沒有
    // 「一次手勢一頁」這條規則都只會撈一次 —— 測到的是鎖,不是規則。
    await act(async () => {
      fireEvent.touchStart(list, { touches: [{ clientY: 100 }] });
    });
    for (const y of [180, 260, 340]) {
      await act(async () => {
        fireEvent.touchMove(list, { touches: [{ clientY: y }] });
      });
    }
    // 手指拖動帶出來的原生捲動也是同一次滑動。
    await act(async () => {
      fireEvent.scroll(list);
    });
    expect(loadOlderCalls).toBe(1);

    await act(async () => {
      fireEvent.touchEnd(list, { touches: [] });
      fireEvent.touchStart(list, { touches: [{ clientY: 100 }] });
    });
    await act(async () => {
      fireEvent.touchMove(list, { touches: [{ clientY: 180 }] });
    });
    expect(loadOlderCalls).toBe(2);

    // 從離頂端很遠的地方拖下來:那一頁由拖進頂端那一帶的原生捲動買,同一次拖動後面
    // 的 touchmove 不再買。
    (list as HTMLElement).scrollTop = 400;
    await act(async () => {
      fireEvent.touchEnd(list, { touches: [] });
      fireEvent.touchStart(list, { touches: [{ clientY: 100 }] });
    });
    await act(async () => {
      fireEvent.touchMove(list, { touches: [{ clientY: 180 }] });
    });
    expect(loadOlderCalls).toBe(2);
    (list as HTMLElement).scrollTop = 0;
    await act(async () => {
      fireEvent.scroll(list);
    });
    expect(loadOlderCalls).toBe(3);
    for (const y of [260, 340]) {
      await act(async () => {
        fireEvent.touchMove(list, { touches: [{ clientY: y }] });
      });
    }
    expect(loadOlderCalls).toBe(3);
  });

  // T-124 (owner c-c9cd7fefe19f「載入時我正在開的位置或手機手指指的位置都會跑
  // 掉」):請求送出到那一頁落地之間,讀的人還在滑 —— 觸控板的慣性、手指還按在
  // 螢幕上。落地時要從「他現在在哪」往下推,不是從送出請求時拍的那張快照。
  it("落地時保留讀者當下的位置,不把請求飛行期間他滑的那一段還原掉", async () => {
    initialMessages = [
      mkMsg("c2", "b", "owner", 2000),
      mkMsg("c3", "b", "owner", 2001),
    ];
    olderPage = [mkMsg("c1", "b", "owner", 1000)];
    const { container } = renderChat();
    const list = container.querySelector(".chat__messages")!;
    setScrollGeometry(list, {
      scrollHeight: 1000,
      clientHeight: 200,
      scrollTop: 79,
    });
    // 請求在飛的時候:那一頁多出 300px 的高度,而讀者已經滑到最頂。
    onLoadOlder = () => {
      Object.defineProperty(list, "scrollHeight", {
        configurable: true,
        value: 1300,
      });
      (list as HTMLElement).scrollTop = 0;
    };
    await act(async () => {
      fireEvent.scroll(list);
    });

    // 0（他現在在哪）+ 300（多出來的高度）。用舊快照的話會是 379,也就是把他
    // 在飛行期間滑的 79px 還原掉。
    expect((list as HTMLElement).scrollTop).toBe(300);
  });

  it("prepended HISTORY never arms the new-message chip nor re-anchors the divider", async () => {
    initialMessages = [
      mkMsg("c2", "b", "owner", 2000),
      mkMsg("c3", "b", "owner", 2001),
    ];
    olderPage = [mkMsg("c1", "b", "owner", 1000)]; // inbound-to-owner history
    const { container } = renderChat();
    const list = container.querySelector(".chat__messages")!;

    setScrollGeometry(list, {
      scrollHeight: 1000,
      clientHeight: 200,
      scrollTop: 100, // near the top AND far from the bottom (scrolled up)
    });
    await act(async () => {
      fireEvent.scroll(list);
    });

    expect(loadOlderCalls).toBe(1);
    // History is not fresh: no new-message preview strip, no unread divider.
    expect(
      container.querySelector("[data-testid='chat-new-msg-preview']"),
    ).toBeNull();
    expect(container.querySelector(".chat__unread-divider")).toBeNull();
  });

  it("在底部時,只有更早的訊息落地不跟到底,同時有新訊息落地才跟", async () => {
    const landOlderPage = async () => {
      initialMessages = [mkMsg("c2", "b", "owner", 2000)];
      olderPage = [mkMsg("c1", "b", "owner", 1000)];
      const { container, unmount } = renderChat();
      const list = container.querySelector(".chat__messages")!;
      // 內容只比面板高 50px:在頂端也算在底部。
      setScrollGeometry(list, {
        scrollHeight: 250,
        clientHeight: 200,
        scrollTop: 0,
      });
      const follow = vi.fn();
      Element.prototype.scrollIntoView = follow;
      await act(async () => {
        fireEvent.scroll(list);
      });
      expect(list.querySelector('[data-msg-id="c1"]')).not.toBeNull();
      unmount();
      return follow.mock.calls.length;
    };

    expect(await landOlderPage()).toBe(0);
    arrivingWithOlder = [mkMsg("c3", "b", "owner", 3000)];
    expect(await landOlderPage()).toBe(1);
  });

  it("更早的訊息落地之後,在底部時的下一次更新照樣跟到底", async () => {
    initialMessages = [mkMsg("c2", "b", "owner", 2000)];
    olderPage = [mkMsg("c1", "b", "owner", 1000)];
    const { container } = renderChat();
    const list = container.querySelector(".chat__messages")!;
    setScrollGeometry(list, {
      scrollHeight: 250,
      clientHeight: 200,
      scrollTop: 0,
    });
    await act(async () => {
      fireEvent.scroll(list);
    });
    expect(list.querySelector('[data-msg-id="c1"]')).not.toBeNull();
    const follow = vi.fn();
    Element.prototype.scrollIntoView = follow;
    act(() => refetchSameMessages());
    expect(follow).toHaveBeenCalledTimes(1);
  });

  it("在底部時跟到底,外層頁面留在原位", async () => {
    initialMessages = [mkMsg("c2", "b", "owner", 2000)];
    renderChat();
    const page = vi.spyOn(window, "scrollY", "get").mockReturnValue(0);
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    // 瀏覽器的 scrollIntoView 連外層頁面一起捲。
    Element.prototype.scrollIntoView = () => {
      page.mockReturnValue(54);
    };
    act(() => refetchSameMessages());
    expect(window.scrollY).toBe(54);
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
    page.mockRestore();
    scrollTo.mockRestore();
  });

  it("hasMore=false shows the 已到最早訊息 marker and never loads", async () => {
    hasMore = false;
    initialMessages = [mkMsg("c1", "b", "owner", 1000)];
    const { container } = renderChat();
    const list = container.querySelector(".chat__messages")!;

    expect(container.querySelector(".chat__history-start")).not.toBeNull();

    setScrollGeometry(list, {
      scrollHeight: 1000,
      clientHeight: 200,
      scrollTop: 0,
    });
    await act(async () => {
      fireEvent.scroll(list);
    });
    expect(loadOlderCalls).toBe(0);
  });

  it("hasMore=true renders no marker", () => {
    initialMessages = [mkMsg("c1", "b", "owner", 1000)];
    const { container } = renderChat();
    expect(container.querySelector(".chat__history-start")).toBeNull();
  });
});

describe("收折 × 分頁 — expanded inter-agent block survives a prepend", () => {
  it("keeps the block expanded when history merges into the run (collapse key moves)", async () => {
    // Same local day throughout (groupMessages runs per day-group): the run
    // starts as [i2, i3]; the older page prepends i1, merging into ONE run
    // whose first-message id (the collapse key) becomes i1.
    const day = Math.floor(Date.now() / 1000) - 60;
    initialMessages = [
      mkMsg("i2", "a", "b", day + 1),
      mkMsg("i3", "b", "a", day + 2),
    ];
    olderPage = [mkMsg("i1", "a", "b", day)];
    const { container } = renderChat();
    const list = container.querySelector(".chat__messages")!;

    // Expand the block (stores the CURRENT group id "i2").
    const toggle = container.querySelector(
      ".chat__inter-toggle",
    ) as HTMLButtonElement;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(container.querySelectorAll(".chat__msg-bubble").length).toBe(2);

    // History lands and the run's first id becomes i1.
    setScrollGeometry(list, {
      scrollHeight: 1000,
      clientHeight: 200,
      scrollTop: 0,
    });
    await act(async () => {
      fireEvent.scroll(list);
    });

    // Still ONE run, still EXPANDED (membership judgement, not the raw key):
    // all three bubbles visible.
    const toggles = container.querySelectorAll(".chat__inter-toggle");
    expect(toggles.length).toBe(1);
    expect(toggles[0].getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelectorAll(".chat__msg-bubble").length).toBe(3);

    // Collapse still works on the merged block (every member key clears).
    fireEvent.click(toggles[0]);
    expect(container.querySelectorAll(".chat__msg-bubble").length).toBe(0);
    expect(
      container
        .querySelector(".chat__inter-toggle")!
        .getAttribute("aria-expanded"),
    ).toBe("false");
  });
});

describe("loadOlderAnchored", () => {
  // 🔴 R4-3. The UI-side in-flight lock used to be a plain ref, i.e. CROSS-PEER,
  // and the reason recorded for leaving it that way was "the try/finally
  // releases it after one request either way". `api.listChat` has no timeout
  // and no AbortController, so a GET that never answers held that lock for the
  // whole session: scrollback silently stopped working in EVERY conversation,
  // with no spinner and no error. The lock now lives in the per-conversation
  // record, so a hung request strands only the conversation it was started on
  // — and since R13-5 that record is built per MOUNT, which is what a room is.
  it("上一條對話卡住的往上捲載入,不准把切過去的那一間也鎖住", async () => {
    initialMessages = [
      mkMsg("c2", "b", "owner", 2000),
      mkMsg("c3", "b", "owner", 2001),
    ];
    hangLoadOlder = true;
    const { container, rerender } = render(
      <I18nProvider>
        <ChatArea key={BETO.id} member={BETO} members={[BETO, ALMA]} />
      </I18nProvider>,
    );
    const list = container.querySelector(".chat__messages")!;
    setScrollGeometry(list, {
      scrollHeight: 1000,
      clientHeight: 200,
      scrollTop: 100,
    });
    await act(async () => {
      fireEvent.scroll(list);
    });
    expect(loadOlderCalls).toBe(1);

    // Beto's page is still in the air — nothing will ever settle it.
    await act(async () => {
      rerender(
        <I18nProvider>
          <ChatArea key={ALMA.id} member={ALMA} members={[BETO, ALMA]} />
        </I18nProvider>,
      );
    });
    const almaList = container.querySelector(".chat__messages")!;
    setScrollGeometry(almaList, {
      scrollHeight: 1000,
      clientHeight: 200,
      scrollTop: 100,
    });
    await act(async () => {
      fireEvent.scroll(almaList);
    });

    expect(loadOlderCalls).toBe(2);
  });
});

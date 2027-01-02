// T-48 · 進房錨點優先的那條「接線」—— 以及切換對話時它不准鎖住新的那一間。
//
// 為什麼要有這一個檔案(第三輪獨立審查 R3-2):整個「進房就是進到那一則」的功能
// 靠 ChatArea 的一個參數 —— `useChat(member.id, jumpToMsgId)`。把第二個參數拿掉
// (型別合法,因為它是 optional)之後,**2600 支測試 ＋ tsc 全綠**:
//   · `useChat.scrollback.test.ts` 直接呼叫 hook,自己傳 anchor —— 測得到 hook,
//     測不到 ChatArea 有沒有傳;
//   · `ChatArea.unread-jump.test.tsx` 把 `useChat` 整個 mock 掉 —— 那裡根本沒有
//     真的 hook;
//   · e2e 只斷言終態(目標 attached / inViewport),而拿掉錨點優先之後 `loadAround`
//     照樣會把窗換上來 —— 終態一模一樣。
// 中間那條線沒有人接。所以這裡用**真的 ChatArea ＋ 真的 useChat**,只把 api seam
// 換掉,直接量「這間房發出去的第一個請求是什麼」。
//
// 第二件(R3-1)只有把兩者接在一起才量得到:切換對話是 ChatArea 換 `member` prop,
// 而被上一條對話的錨點鎖住的是 useChat 的閂。
//
// 第三件是帶著未讀進房:錨點是伺服器說的第一則未讀(`getFirstUnreadChat`),
// 什麼時候標已讀取決於落點與版面,所以那一組自己架了一個最小版面(見該組開頭)。

import { StrictMode } from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, act, waitFor, fireEvent } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { ChatArea } from "./ChatArea";
import { zh } from "../i18n/locales/zh";
import { useHashRoute } from "../lib/hashRoute";
import type { Member } from "../types";
import type { ChatMessage, ReplyCard, SseDelta } from "../api/adapter";

const OWNER = "owner";
const A = "m-aaaaaaaaaaaa";
const B = "m-bbbbbbbbbbbb";

/** Every `GET /api/chat` this room makes, in order, split by which kind it is:
 * a PLAIN newest page (`?with=` and nothing else — the request anchor-first
 * entry exists to not make) or an anchor WINDOW (`?end_id=` / `?start_id=`). */
let plainCalls: string[] = [];
/** Every `lastReadTs` this room marked read — see the api mock. */
let markReads: number[] = [];
/** Every `searchChat`, in order. */
let searchCalls: { q: string; cursor?: string }[] = [];
let windowCalls: { withId: string; anchor: { startId?: string; endId?: string } }[] =
  [];

const log: ChatMessage[] = [];
/** Holds the anchor-window pair in flight, so a conversation switch can happen
 * while A's jump is still in the air — the whole of R3-1. */
let holdWindows: null | (() => void) = null;
/** Makes the held pair end in a REJECTION rather than a page, i.e. the
 * `"unreachable"` ending of `loadAround` (a 502, a dropped connection). */
let windowsFail = false;
/** 讓第 N 通(1-based)之後的每一通 window 請求都失敗 —— 用來造「走訪撈到一半
 * 沒撈完」這個 fix12 之後唯一會留下 `hasNewer` 的狀態。0 = 不啟用。 */
let windowFailAfter = 0;
/** 讓「往新」那一頁回一整頁**已經握在手上的列**(滿頁 ⇒ `hasNewer` 仍為 true,
 * 但一列都沒有新的)。這就是重複錨點請求真的會拿回來的東西,也是自動連鎖唯一
 * 可能空轉的形狀。 */
let windowStale = false;
/** What `getFirstUnreadChat` answers for this room: the id of the first unread
 * message, `null` (nothing unread), or an Error to throw (the lookup failed). */
let firstUnreadAnswer: string | null | Error = null;
/** Every `getFirstUnreadChat` this room made, by peer. */
let firstUnreadAsks: string[] = [];
/** Holds `getFirstUnreadChat` in flight, so the room can be left mid-lookup. */
let holdFirst: null | (() => void) = null;
/** Makes the window pair read the log when it is ASKED, not when it is let go —
 * i.e. the server has already answered and only the commit is still pending, so
 * a message posted while the pair is held is not in it. */
let windowsSnapshotAtCall = false;
/** The next N plain newest-page reads fail (a dropped connection). */
let plainFailures = 0;
/** Every live `subscribeEvents` subscriber; `sse()` fans one delta to all. */
let sinks: ((topic: string, delta?: SseDelta) => void)[] = [];
function sse(topic: string, names: { from?: string; to?: string }) {
  const delta: SseDelta = {
    topic,
    names,
    ids: [names.from, names.to].filter((v): v is string => v !== undefined),
  };
  for (const s of [...sinks]) s(topic, delta);
}
/** Same, for the plain newest page — so 回到最新's own fetch can be left in the
 * air across a conversation switch. */
let holdPlain: null | (() => void) = null;
/** Every `scrollIntoView` this room performs, tagged by WHAT was scrolled and
 * with which option — `block: "end"` is `scrollToLatest`'s signature and
 * nothing else in ChatArea uses it. */
let scrolls: { on: string; block: unknown }[] = [];
/** Every `getReplyCard`, with the one thing that matters: was the row carrying
 * that card ALREADY PAINTED when the read went out? (See the afterEach.) */
let cardReads: { id: string; rowPainted: number }[] = [];
/** The waiting cards a test deliberately put in the thread — the afterEach's
 * denominator. */
let seededWaitingCards: string[] = [];
/** Cards a test opened by stepping the search onto them — a user action, so
 * their read is the expected one and the afterEach guard does not count it. */
let openedBySearch: string[] = [];
/** The question body `getReplyCard` answers per card id ("" when absent). */
let cardBodies: Record<string, string> = {};

const CARD: ReplyCard = {
  id: "rc-1",
  from: A,
  kind: "decision",
  summary: "要寄出嗎?",
  body: "",
  options: [
    { text: "寄出", aiPick: true },
    { text: "先不要", aiPick: false },
  ],
  selectMode: "single",
  status: "waiting",
  createdTs: 1,
  attachments: [],
  answeredTs: null,
  expiredTs: null,
  chatMessageId: "",
  answer: null,
  task: null,
};

/** One WAITING 請示卡 row, spliced into `peer`'s stream at `ts`. */
function seedWaitingCard(peer: string, id: string, cardId: string, ts: number) {
  log.push({
    id,
    from: peer,
    to: OWNER,
    body: "要寄出嗎?",
    ts,
    attachments: [],
    replyCardId: cardId,
    replyCardStatus: "waiting",
  });
  seededWaitingCards.push(cardId);
}

function threadOf(peer: string): ChatMessage[] {
  return log.filter((m) => m.from === peer || m.to === peer);
}

vi.mock("../api", () => ({
  api: {
    listChat: async (
      withId: string,
      limit?: number,
      cursor?: { beforeTs: number; beforeId: string },
    ) => {
      if (!cursor) plainCalls.push(withId);
      if (!cursor && holdPlain) {
        await new Promise<void>((r) => {
          const prev = holdPlain;
          holdPlain = () => {
            prev?.();
            r();
          };
        });
      }
      if (!cursor && plainFailures > 0) {
        plainFailures -= 1;
        throw new Error("listChat: 502");
      }
      const all = threadOf(withId);
      const size = limit ?? 30;
      if (cursor) {
        return all
          .filter(
            (m) =>
              m.ts < cursor.beforeTs ||
              (m.ts === cursor.beforeTs && m.id < cursor.beforeId),
          )
          .slice(-size);
      }
      return all.slice(-size);
    },
    listChatWindow: async (
      withId: string,
      anchor: { startId?: string; endId?: string },
      limit: number,
    ) => {
      windowCalls.push({ withId, anchor });
      const asked = threadOf(withId);
      if (holdWindows) {
        await new Promise<void>((r) => {
          const prev = holdWindows;
          holdWindows = () => {
            prev?.();
            r();
          };
        });
      }
      if (windowsFail) throw new Error("listChatWindow: 502");
      if (windowFailAfter > 0 && windowCalls.length > windowFailAfter) {
        throw new Error("listChatWindow: 502 (walk page)");
      }
      const all = windowsSnapshotAtCall ? asked : threadOf(withId);
      const at = all.findIndex(
        (m) => m.id === (anchor.endId ?? anchor.startId),
      );
      if (at < 0) return [];
      if (windowStale && anchor.startId) {
        return all.slice(Math.max(0, at - limit + 1), at + 1);
      }
      // Inclusive both ways, mirroring the server: `end_id` is the context
      // ABOVE the anchor, `start_id` the context BELOW.
      return anchor.endId
        ? all.slice(Math.max(0, at - limit + 1), at + 1)
        : all.slice(at, at + limit);
    },
    // 🔴 THE WHOLE OF GUARD B (T-48). Every read of a card records whether that
    // card's ROW WAS ALREADY IN THE DOM when the read went out. A row in the DOM
    // means the thread carrying it has already been COMMITTED — so a read taken
    // at that moment is one the reader is watching happen, and its answer arrives
    // as a card that GROWS under everything below it. `useChat` may not commit a
    // thread carrying a WAITING card until that card is in hand, so on every
    // commit path this must be 0.
    getReplyCard: async (id: string): Promise<ReplyCard> => {
      cardReads.push({
        id,
        rowPainted: document.querySelectorAll(
          `[data-reply-card-id="${id}"]`,
        ).length,
      });
      // 🔴 THE RESPONSE LANDS ON A MACROTASK, AND WITHOUT THAT THIS GUARD
      // MEASURES NOTHING. An `async` mock that returns immediately settles in the
      // SAME microtask drain as the commit that started it, so React has not
      // painted yet either way and `await prefill(…)` vs `void prefill(…)` are
      // literally indistinguishable — measured: the `void` mutant passed all 12
      // tests. No real response can arrive that fast (a fetch resolves from the
      // task queue), so a zero-delay mock is not a simplification of the network,
      // it is a different machine.
      await new Promise((r) => setTimeout(r, 0));
      return { ...CARD, id, body: cardBodies[id] ?? "" };
    },
    getFirstUnreadChat: async (withId: string) => {
      firstUnreadAsks.push(withId);
      if (holdFirst) {
        await new Promise<void>((r) => {
          const prev = holdFirst;
          holdFirst = () => {
            prev?.();
            r();
          };
        });
      }
      if (firstUnreadAnswer instanceof Error) throw firstUnreadAnswer;
      if (firstUnreadAnswer === null) return null;
      // An id the log does not carry stands for a message deleted after the
      // server named it: the lookup answers it, the window pair cannot serve it.
      return (
        log.find((m) => m.id === firstUnreadAnswer) ?? {
          id: firstUnreadAnswer,
          from: withId,
          to: OWNER,
          body: "",
          ts: 1,
          attachments: [],
          replyCardId: null,
        }
      );
    },
    searchChat: async (withId: string, q: string, cursor?: string) => {
      searchCalls.push({ q, cursor });
      const all = threadOf(withId).filter(
        (m) =>
          (m.from === OWNER || m.to === OWNER) &&
          (m.body.toLowerCase().includes(q.toLowerCase()) ||
            (cardBodies[m.replyCardId ?? ""] ?? "").toLowerCase().includes(q.toLowerCase())),
      );
      const upTo = cursor ? all.findIndex((m) => m.id === cursor) : all.length;
      const page = all.slice(Math.max(0, upTo - 30), upTo);
      return {
        messages: page,
        matchCount: all.length,
        ...(upTo > 30 ? { nextCursor: page[0].id } : {}),
      };
    },
    listChatReads: async () => [],
    /** Every mark-read this room sent, with the watermark it claimed. This is
     * the ONE thing a front-end flag cannot fake: the server's unread count is
     * whatever the newest of these says. */
    markChatRead: async (b: { peer: string; lastReadTs: number }) => {
      markReads.push(b.lastReadTs);
    },
    postChat: async () => "",
    subscribeEvents: (fn: (topic: string, delta?: SseDelta) => void) => {
      sinks.push(fn);
      return () => {
        sinks = sinks.filter((s) => s !== fn);
      };
    },
    getOutsourceWorker: async () => ({}),
  },
}));

function mkMember(id: string, name: string): Member {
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
    terminalAttachCommand: "",
    refocusSince: null,
    lastOp: "",
    lastOpOk: null,
    lastOpLog: "",
    lastOpAt: null,
    unreadCount: 0,
  };
}

const alice = mkMember(A, "Alice");
const bruno = mkMember(B, "Bruno");

// 🔴 MOUNTED THE WAY `OfficePage` MOUNTS IT (T-48, R13-5): `key={peerId}`, so a
// room switch below is an unmount + a mount, and a jump WITHIN a room (the same
// peer, a different `jumpToMsgId`) is a prop change on the same instance —
// exactly the two lifetimes the app has.
function view(m: Member, jumpToMsgId?: string) {
  return (
    <I18nProvider>
      <ChatArea
        key={m.id}
        member={m}
        members={[alice, bruno]}
        workers={[]}
        jumpToMsgId={jumpToMsgId}
      />
    </I18nProvider>
  );
}

/** Mounted under the hash route the way `OfficePage` feeds `jumpToMsgId`, so a
 * jump ChatArea starts itself goes through the real route. */
function RoutedRoom({ m }: { m: Member }) {
  const [route] = useHashRoute();
  return view(m, route.chatId === m.id ? route.msgId : undefined);
}

function bubbles(container: HTMLElement): (string | null)[] {
  return Array.from(container.querySelectorAll(".chat__msg-bubble")).map(
    (n) => n.textContent,
  );
}

/** `count` messages from `peer` to the owner, ids `<peer-tag><i>`. */
function seed(peer: string, tag: string, count: number, tsStart: number) {
  for (let i = 0; i < count; i++) {
    log.push({
      id: `${tag}${i}`,
      from: peer,
      to: OWNER,
      body: `${tag}${i}`,
      ts: tsStart + i,
      attachments: [],
      replyCardId: null,
    });
  }
}

beforeEach(() => {
  log.length = 0;
  searchCalls = [];
  plainCalls = [];
  windowCalls = [];
  holdWindows = null;
  holdPlain = null;
  windowsFail = false;
  windowFailAfter = 0;
  markReads = [];
  firstUnreadAnswer = null;
  firstUnreadAsks = [];
  holdFirst = null;
  windowsSnapshotAtCall = false;
  plainFailures = 0;
  sinks = [];
  windowStale = false;
  scrolls = [];
  cardReads = [];
  seededWaitingCards = [];
  openedBySearch = [];
  cardBodies = {};
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn(function (
    this: Element,
    opt?: boolean | ScrollIntoViewOptions,
  ) {
    scrolls.push({
      on:
        this.getAttribute("data-msg-id") ??
        (typeof this.className === "string" ? this.className : ""),
      block: typeof opt === "object" ? opt?.block : undefined,
    });
  });
  document.hasFocus = () => true;
});

/** 🔴 THE INVARIANT THIS WHOLE GROUP IS HELD TO (T-48, guard B).
 *
 * 請示卡 ride the chat stream as ordinary messages carrying only a card id; the
 * card itself is a SEPARATE fetch, and a card that fetched after its row was
 * painted GREW under everything below it — a waiting card above a scroll target
 * pushed that target down after the jump had landed on it (+254px at 1280).
 *
 * The fix used to be "commit must hold the card first". It is now "the row does
 * not need the card at all": EVERY card mounts COLLAPSED, at its final height,
 * from what the carrying message already says (owner 2026-09-04). So the rule
 * this group is held to is the STRONGER one, and it needs no ordering to state:
 * rendering a thread — waiting cards included — must fire NO `getReplyCard` at
 * all. Nothing can grow late if nothing is ever read.
 *
 * ⚠️ It carries its own DENOMINATOR. An invariant over an empty set is green for
 * the wrong reason, and most tests in this file seed no cards at all — so a test
 * that DID seed a waiting card must be seen to have painted it, collapsed, or
 * the guard says so instead of passing. */
afterEach(() => {
  expect(
    cardReads.filter((r) => !openedBySearch.includes(r.id)),
    "a card was fetched just by rendering the thread — the row can now grow under the reader, which is exactly the +254px shift. Every card renders COLLAPSED and reads nothing until it is expanded.",
  ).toEqual([]);
  for (const id of seededWaitingCards) {
    // The denominator: this test really did drive a waiting card onto the
    // screen, so the emptiness above is a result and not an absence.
    const rows = document.querySelectorAll(`[data-reply-card-id="${id}"]`);
    expect(
      rows.length,
      `the seeded waiting card ${id} never reached the screen`,
    ).toBeGreaterThan(0);
    expect(
      rows[0].classList.contains("reply-card--collapsed"),
      `the seeded waiting card ${id} was painted EXPANDED — an expanded card is one that has to fetch, and the fetch is what grows the row`,
    ).toBe(true);
  }
});

describe("ChatArea 進房錨點優先(useChat 的 anchor 參數)", () => {
  it("帶著跳轉目標進房時,這間房發出去的第一個請求就是那一則的視窗,一次最新頁都不打", async () => {
    // 🔴 R3-2 的護欄。ChatArea 沒有把 `jumpToMsgId` 交給 `useChat` 的話,hook 會
    // 照舊在訂閱時撈一頁最新的 —— 一次白跑的 round-trip,以及一格「先看到活尾巴」
    // 的中間畫面給一個正要去別的地方的讀者。而那正是這張票拿掉的東西。
    // 這一條量的是**請求本身**,不是終態:終態(落在那一則)在兩種寫法下都成立。
    seed(A, "a", 80, 100);
    const targetId = "a3"; // 遠比最新 30 則舊

    const { container } = render(view(alice, targetId));
    await waitFor(() =>
      expect(
        container.querySelector(`[data-msg-id="${targetId}"]`),
      ).not.toBeNull(),
    );

    expect(
      plainCalls,
      "帶著錨點進房不准打最新頁 —— 有的話就是 ChatArea 沒把 jumpToMsgId 交給 useChat",
    ).toEqual([]);
    // …而且真的有人去撈那個視窗(兩端各一個,兩端都指著同一個 id)。
    expect(windowCalls.map((c) => c.withId)).toEqual([A, A]);
    expect(windowCalls.map((c) => c.anchor)).toEqual([
      { endId: targetId },
      { startId: targetId },
    ]);
    // 落點對:目標在畫面上。
    expect(bubbles(container)).toContain(targetId);
    // 🔴 而且這一趟**一路撈到了活尾巴**(T-48 fix12,owner rc-e1fb80065f8f)。
    // 這一行以前是它的反面(「最新那一則不准在 DOM 裡」),那是「一次手勢一頁」
    // 的字面斷言;走訪拿掉之後最新那一則必須在,否則讀的人得自己走回去,而那條
    // 路已經沒有了。
    expect(bubbles(container)).toContain("a79");
    // 往新的那幾通都問 100 —— 80 則一趟就撈完,所以只有一通。
    const forward = windowCalls.filter((c) => c.anchor.startId !== undefined);
    expect(forward.length, "80 則的距離,一通 100 就撈完了").toBe(1);
  });

  it.each([
    [
      "按下回到最新",
      (container: HTMLElement) => {
        const arrow = container.querySelector<HTMLButtonElement>(
          '[data-testid="chat-jump-latest"]',
        );
        expect(arrow, "前提:停在錨點上時箭頭要在").not.toBeNull();
        fireEvent.click(arrow!);
      },
    ],
    [
      "捲到底",
      (container: HTMLElement) => {
        fireEvent.scroll(container.querySelector(".chat__messages")!);
      },
    ],
  ])("🔴 走訪把中間幾百則載進來,一則都不准被標成已讀 —— %s之後才以最新那一則標已讀", async (_how, reachTail) => {
    // 🔴 這張票最容易靜默做錯的一格,而且它是 fix12 **自己造出來**的風險。
    //
    // 以前:跳轉停在錨點窗,`hasNewer` 為 true 一路擋著 mark-read,而讓 hasNewer
    // 變 false 的每一步都是讀的人親手捲出來的 —— 所以「握得到活尾巴」和「看過活
    // 尾巴」是同一件事,`hasNewer` 一個旗標同時代表兩者。
    //
    // 現在:`loadAround` 自己撈到活尾巴,`hasNewer` 在落地那一瞬間就是 false,而
    // 讀的人還停在半年前那一則上。進房那支 mark-read effect **完全不看視窗位置**
    // (ChatArea 的 `newestTs` effect),所以它會立刻把水位蓋到最新那一則 ——
    // 中間幾百則一眼都沒看過,未讀歸零,「以下是未讀」分隔線失效。
    // owner 裁定逐字:mark-read 表達的意圖是「我看過了」,不是「我跳過來過」。
    //
    // 守它的是 `tailSeen`。把 `mayMarkRead` 的 `&& tailSeen` 拿掉(或把
    // `setTailSeen(false)` 那一行拿掉),紅的就是下面第一個 expect。
    seed(A, "a", 300, 100);
    const { container } = render(view(alice, "a3"));
    await waitFor(() =>
      expect(container.querySelector('[data-msg-id="a3"]')).not.toBeNull(),
    );
    // 給它時間去做錯事 —— mark-read 是 fire-and-forget,不等就等於沒量到。
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });

    // 前提①:走訪真的把整條線撈進來了(否則擋 mark-read 的是 hasNewer,
    // 這一格就綠在舊的那個守衛上,而不是在 tailSeen 上)。
    expect(bubbles(container), "前提:走訪真的一路撈到最新").toContain("a299");
    // 前提②:讀的人真的還停在錨點那一則,不是被捲到底。
    expect(scrolls.map((x) => x.on)).toContain("a3");

    // 🔴 心臟。整條線都在記憶體裡、hasNewer 已經是 false,而未讀水位一步都不准動。
    expect(
      markReads,
      "跳過去不等於看過 —— 走訪載進來的幾百則不准被標成已讀",
    ).toEqual([]);

    // 🔴 另一個方向,而且不能省:只釘上面那一半的話,「mark-read 整條路壞掉、
    // 永遠不標」也會過,那本身就是另一個靜默失敗。按下回到最新或捲到底 → 才標,
    // 而且標在**真正最新**那一則的 ts 上。
    await act(async () => {
      reachTail(container);
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(
      markReads.at(-1),
      "到了最新那一端之後要標,而且要標在最新那一則上",
      // seed 的 ts 從 100 起算,第 300 則是 399。
    ).toBe(399);
  });

  it("跳轉目標上方的等待中請示卡是收合的,一次都不去撈它", async () => {
    // 🔴 GUARD B 的分母,也是整包東西的理由(T-48)。訊息串跟請示卡本來是**兩次**
    // 抓取:卡片晚到,而「等待中」的卡片一到就長高(選項、chips、輸入框)。
    // 只要它坐在跳轉目標的**上面**,目標就會在跳轉已經落地之後被往下推 ——
    // 1280 寬實測 +254px。
    //
    // owner 2026-09-04 之後,待回覆的卡跟已回覆的一樣先收合:第一格畫出來就是
    // 最終高度,而且沒有第二次抓取可以讓它長高。這一條把那個形狀擺出來 ——
    // 錨點在 a40,卡片在 a35(目標上方)—— 然後交給上面那個共用的 afterEach 去
    // 問唯一重要的問題:整段 render 有沒有讀過任何一張卡?jsdom 量不到 254px
    // (它沒有版面),但它量得到「有沒有去抓」,而那就是因;像素那一半由
    // chat-jump-card-shift.ct.spec.tsx 在真的 Chromium、1280 寬上量。
    seed(A, "a", 80, 100);
    seedWaitingCard(A, "a35-card", "rc-1", 135.5);
    log.sort((x, y) => x.ts - y.ts);

    const { container } = render(view(alice, "a40"));
    await waitFor(() =>
      expect(container.querySelector('[data-msg-id="a40"]')).not.toBeNull(),
    );
    // 分母的另一半:那張卡真的在目標**上面**,不是隨便畫在哪裡。
    const rows = Array.from(
      container.querySelectorAll("[data-msg-id]"),
    ).map((n) => n.getAttribute("data-msg-id"));
    expect(rows.indexOf("a35-card")).toBeGreaterThanOrEqual(0);
    expect(rows.indexOf("a35-card")).toBeLessThan(rows.indexOf("a40"));
    // 而且它是**收合的待回覆**卡:狀態圖示說待回覆(不是已回覆),但沒有選項、沒有
    // 輸入框 —— 也就是沒有東西在等著長出來。
    const card = container.querySelector('[data-reply-card-id="rc-1"]')!;
    expect(card.getAttribute("data-reply-card-status")).toBe("waiting");
    expect(card.querySelector('[data-testid="reply-status-icon"]')?.getAttribute("aria-label")).toBe("待回覆");
    expect(card.querySelectorAll(".reply-option")).toHaveLength(0);
    expect(card.querySelector(".reply-composer")).toBeNull();
  });


  it("走訪撈到一半失敗、停在半路時,回到最新的箭頭仍然在", async () => {
    // 🔴 fix12 之後這條的地形換了,但它守的東西沒換,而且更承重了。
    //
    // 以前:跳轉一定停在錨點窗,箭頭天天都在。現在:跳轉會一路撈到活尾巴,所以
    // 「還沒到最新」變成**例外狀態** —— 走訪撈到一半沒撈完。例外狀態最容易被
    // 順手刪掉(「hasNewer 現在不是永遠 false 嗎?」),而刪掉的代價是:讀的人
    // 停在半路,畫面上**沒有任何東西**告訴他下面還壓著幾十則。
    //
    // 風險不在 `chatBottomAffordance` 那個純函式(它有自己的測試),在 **ChatArea
    // 有沒有繼續把 `hasNewer` 餵給它**:那條線斷掉,函式照樣全綠。jsdom 的每一個
    // rect 都是 0,所以 `isLatestRowInView` 答**真** —— 撐著箭頭的只有
    // `windowHasNewer` 那一條線。
    seed(A, "a", 300, 100);
    // 錨點在最前面 ⇒ 往新那一頁一定滿 100 ⇒ 走訪要繼續;讓走訪的下一通失敗。
    windowFailAfter = 2;
    const { container } = render(view(alice, "a3"));
    await waitFor(() =>
      expect(container.querySelector('[data-msg-id="a3"]')).not.toBeNull(),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    // 前提:走訪真的沒走完 —— 否則 `hasNewer` 是 false,這條就在量一件不存在的事。
    expect(bubbles(container)).not.toContain("a299");
    // 而且畫面上沒有預覽列 —— 兩者互斥,預覽列在的話箭頭本來就該讓位,
    // 那樣這條斷言會綠在錯的東西上。
    expect(
      container.querySelector('[data-testid="chat-new-msg-preview"]'),
    ).toBeNull();

    expect(
      container.querySelector('[data-testid="chat-jump-latest"]'),
      "走訪停在半路、下面還有幾百則沒載 —— 箭頭是唯一還在說這件事的東西",
    ).not.toBeNull();
  });

  it("走到活尾巴之後,新訊息照樣 auto-follow —— 不跟的只有走訪還沒走完的錨點視窗", async () => {
    // 🔴 上一條的另一半,而且它是唯一擋得住「乾脆把 auto-follow 拿掉」的東西。
    // 不跟的條件是 `hasNewer`,不是「有人跳過」:一般進房、活尾巴、自己剛送出的
    // 那一則,全部照跟。
    seed(A, "a", 10, 100);
    const { container } = render(view(alice));
    await waitFor(() => expect(bubbles(container)).toContain("a9"));

    scrolls = [];
    await act(async () => {
      log.push({
        id: "a10",
        from: A,
        to: OWNER,
        body: "a10",
        ts: 200,
        attachments: [],
        replyCardId: null,
      });
      sse("chat", { from: A, to: OWNER });
      await new Promise((r) => setTimeout(r, 30));
    });
    await waitFor(() => expect(bubbles(container)).toContain("a10"));
    expect(
      scrolls.map((s) => s.on),
      "活尾巴的新訊息必須照舊跟著捲",
    ).toContain("chat__scroll-anchor");
  });






  it("沒有跳轉目標的一般進房,照舊只打一頁最新的,一個視窗請求都沒有", async () => {
    // 另一半:錨點優先只能從跳轉進得去。把它變成無條件的,每一次進房都會多兩個
    // 請求,而且第一個畫面會是歷史。
    seed(A, "a", 40, 100);

    const { container } = render(view(alice));
    await waitFor(() => expect(bubbles(container)).toContain("a39"));

    expect(plainCalls).toEqual([A]);
    expect(windowCalls).toEqual([]);
  });

  it("轉圈是一個狀態,三條路都要有:一般進房、第一次跳到原訊息、房間開著時的第二次跳轉", async () => {
    // 🔴 owner 逐字要的東西(c-de666642e77b「做個轉圈圈的動畫,不管是進聊天室,
    // 或點選原訊息都是這樣」),而第三條路曾經完全拿不到它(review25 F2)。
    //
    // `OfficePage` 用 `key={peerId}` 掛 ChatArea,所以「房間已經開著、只換
    // `route.msgId`」**不會 remount**:同一位成員的第二次跳到原訊息、瀏覽器上一
    // 頁、使用者留存的舊連結,都是這一條。舊的 `initialLoading` 答的是「這條對話
    // 的第一次載入」,那時 `messages.length > 0` ⇒ 它恆為 false ⇒ 整段走訪畫面停
    // 在舊內容、零指示 —— 而走訪正是這個功能最長的一段等待。
    //
    // 🔴 三條路共用一個狀態、一處 render(owner c-d24ebd7f8d78「照理說應該只有
    // 改一個地方吧?」)。把 ChatArea 那一處的 `initialLoading` 拿掉,下面三個
    // expect **同時**紅;只紅一個就表示轉圈又被做成了兩份。三個轉圈斷言用
    // `expect.soft` 正是為了這個:第一個紅了之後後面兩條還要繼續量,否則
    // 「三條路都紅」與「只有第一條紅」在輸出上長得一模一樣。
    seed(A, "a", 300, 100);
    seed(B, "b", 300, 9000);

    // ① 一般進房 —— 最新那一頁還在飛。
    holdPlain = () => {};
    const { container, rerender } = render(view(alice));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    expect.soft(
      container.querySelector(".chat__loading"),
      "① 一般進房:最新那一頁還沒回來,畫面上要有轉圈",
    ).not.toBeNull();
    await act(async () => {
      const release = holdPlain;
      holdPlain = null;
      release?.();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(
      container.querySelector(".chat__loading"),
      "內容一到就要收掉",
    ).toBeNull();

    // ③ 房間**已經開著**,只換 jumpToMsgId —— 這一格的前提是畫面上本來就有東西。
    expect(bubbles(container), "前提:③ 起跳時房間已經有內容").toContain("a299");
    holdWindows = () => {};
    await act(async () => {
      rerender(view(alice, "a3"));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    expect.soft(
      container.querySelector(".chat__loading"),
      "③ 同一間房的第二次跳轉:走訪期間畫面不能停在舊內容、一個指示都沒有",
    ).not.toBeNull();
    await act(async () => {
      const release = holdWindows;
      holdWindows = null;
      release?.();
      await new Promise((r) => setTimeout(r, 60));
    });
    await waitFor(() =>
      expect(container.querySelector('[data-msg-id="a3"]')).not.toBeNull(),
    );
    expect(container.querySelector(".chat__loading")).toBeNull();

    // ② 帶著跳轉目標進房(第一次),走訪還在飛。
    holdWindows = () => {};
    const second = render(view(bruno, "b3"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    expect.soft(
      second.container.querySelector(".chat__loading"),
      "② 帶著跳轉目標進房:錨點窗＋走訪都還沒回來,畫面上要有轉圈",
    ).not.toBeNull();
    await act(async () => {
      const release = holdWindows;
      holdWindows = null;
      release?.();
      await new Promise((r) => setTimeout(r, 60));
    });
    await waitFor(() =>
      expect(
        second.container.querySelector('[data-msg-id="b3"]'),
      ).not.toBeNull(),
    );
    expect(second.container.querySelector(".chat__loading")).toBeNull();
  });

  it("上一條對話的錨點還在飛的時候切過去,新的那一間照樣載得起來", async () => {
    // 🔴 R3-1 的護欄(hook 層在 useChat.scrollback.test.ts,這裡量的是真的手勢:
    // ChatArea 換 member prop)。A 的錨點是兩個平行 GET,伺服器一忙就是數百毫秒
    // 到數秒;在那段時間內點另一個人的 roster row —— 量到的原始症狀是 B 的房間
    // 22 秒都還是 0 列,而且 A 落地之後也不會自己好。
    seed(A, "a", 80, 100);
    seed(B, "b", 5, 9000);

    holdWindows = () => {};
    const { container, rerender } = render(view(alice, "a3"));
    await waitFor(() => expect(windowCalls).toHaveLength(2));
    expect(bubbles(container), "前提:A 的錨點還沒落地,房間是空的").toEqual([]);

    await act(async () => {
      rerender(view(bruno));
      await new Promise((r) => setTimeout(r, 20));
    });

    // B 是一般進房,它的最新頁必須真的被撈回來。
    expect(plainCalls).toEqual([B]);
    await waitFor(() => expect(bubbles(container)).toEqual(["b0", "b1", "b2", "b3", "b4"]));

    // …而且 A 的錨點落地之後,不准把 B 的房間換掉。
    await act(async () => {
      const release = holdWindows;
      holdWindows = null;
      release?.();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(bubbles(container)).toEqual(["b0", "b1", "b2", "b3", "b4"]);
  });

  it("上一條對話的錨點抓失敗,不准把它的橫幅貼到切過去的那一間,也不准把那一間捲到底", async () => {
    // 🔴 第五輪 R5-1。這一族的第五個實例:`setJumpNotice` / `setJumpRetry` 是
    // React state,`endRef` 是 DOM ref —— 兩者都只認**現行**那一間房。
    // `unreachable`(5xx / 連線斷)與 `missing`(404)兩條結局都在 superseded 檢查
    // 之前就 return,所以切對話之後照樣走得到:A 的失敗回呼會在 B 的房間裡掛一條
    // 不屬於 B 的「讀不到那則訊息」橫幅(附一顆按了沒反應的重試鈕,因為 B 沒有
    // 跳轉目標),然後把 B 捲到底。
    // 真人版:從連結進 A 的一則舊訊息 → 那一對 window 請求吃到 502 → 在它回來
    // 之前點 roster 切到 B。
    seed(A, "a", 80, 100);
    seed(B, "b", 5, 9000);

    holdWindows = () => {};
    windowsFail = true;
    const { container, rerender } = render(view(alice, "a3"));
    await waitFor(() => expect(windowCalls).toHaveLength(2));

    await act(async () => {
      rerender(view(bruno));
      await new Promise((r) => setTimeout(r, 20));
    });
    await waitFor(() =>
      expect(bubbles(container)).toEqual(["b0", "b1", "b2", "b3", "b4"]),
    );

    scrolls = [];
    await act(async () => {
      const release = holdWindows;
      holdWindows = null;
      release?.();
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(
      container.querySelector(".chat__jump-miss"),
      "B 的房間不該出現 A 的跳轉失敗通知",
    ).toBeNull();
    expect(
      scrolls.map((s) => s.on),
      "A 的失敗回呼不准去捲 B 的 viewport",
    ).not.toContain("chat__scroll-anchor");
    // …而 B 的內容本身沒有被動到。
    expect(bubbles(container)).toEqual(["b0", "b1", "b2", "b3", "b4"]);
  });

  it("切走再切回同一個人,上一趟的錨點失敗不准把橫幅貼到這一趟,也不准把這一趟捲到底", async () => {
    // 🔴 第六輪 R6-1。這一族的第六個實例,而且它指出了前五個共同的根:
    // **身分被寫成「是哪一個人」,而不變量是「是哪一次造訪」**。當時補的兩道
    // 防線綁的都是 `member.id` 這個字串,A→B→**A** 回到同一個人時字串相等,
    // 兩道同時放行:上一趟的「現在讀不到那則訊息」橫幅(附一顆按了沒反應的重試
    // 鈕,因為這一趟沒有 jumpToMsgId)貼進這一趟,而且這一趟被捲到底。
    //
    // 🔴 R13-5 把「哪一次造訪」交還給 React:A→B→A 是三次 mount,上一趟的回呼
    // 寫的是一個已經被丟掉的 component。這條斷言的是同一個結果,不是同一句守衛。
    // 真人版:從連結進 A 的一則舊訊息 → 那一對 window 請求吃到 502 → 在它回來
    // 之前切到 B,再從 roster 切回 A。
    seed(A, "a", 80, 100);
    seed(B, "b", 5, 9000);

    holdWindows = () => {};
    windowsFail = true;
    const { container, rerender } = render(view(alice, "a3"));
    await waitFor(() => expect(windowCalls).toHaveLength(2));

    await act(async () => {
      rerender(view(bruno));
      await new Promise((r) => setTimeout(r, 20));
    });
    await waitFor(() =>
      expect(bubbles(container)).toEqual(["b0", "b1", "b2", "b3", "b4"]),
    );

    // 再切回 A —— 這一趟是一般進房(沒有錨點),所以它要的是最新一頁。
    await act(async () => {
      rerender(view(alice));
      await new Promise((r) => setTimeout(r, 20));
    });
    await waitFor(() => expect(bubbles(container)).toContain("a79"));

    scrolls = [];
    await act(async () => {
      const release = holdWindows;
      holdWindows = null;
      release?.();
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(
      container.querySelector(".chat__jump-miss"),
      "回到 A 的這一趟不該出現上一趟的跳轉失敗通知",
    ).toBeNull();
    expect(
      scrolls.map((s) => s.on),
      "上一趟的失敗回呼不准去捲這一趟的 viewport",
    ).not.toContain("chat__scroll-anchor");
    // …而這一趟的內容本身沒有被動到。
    expect(bubbles(container)).toContain("a79");
  });

  it("上一條對話按下「回到最新」留下的待辦,不准把帶著錨點進來的新對話捲到活尾巴", async () => {
    // 🔴 第五輪 R5-3 的護欄。`pendingLatestScroll` 這一輪從跨 peer 的 ref 改判
    // 進紀錄,但當時**一條會紅的測試都沒有** —— 把它改回跨 peer,src/components/
    // 1472 支全綠。這條把它釘住。
    // 形狀:A 按下「回到最新」而且必須先抓活尾巴(走訪沒走完 ⇒ hasNewer) → 那一
    // 頁還在空中就切到 B,而 B 正是**帶著錨點**進來的 → B 的錨點窗落地時,A 留下
    // 的待辦會把 B 捲到活尾巴,也就是這張票要拿掉的那格中間畫面。
    //
    // fix12 之後「A 是一個沒接上尾巴的窗」只有一種造法:走訪撈到一半失敗。
    seed(A, "a", 300, 100);
    seed(B, "b", 80, 9000);
    windowFailAfter = 2;

    const { container, rerender } = render(view(alice, "a3"));
    await waitFor(() =>
      expect(container.querySelector('[data-msg-id="a3"]')).not.toBeNull(),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    // B 的錨點窗不准被 A 的失敗設定波及。
    windowFailAfter = 0;

    // A 的房間停在半路 ⇒ 圓形箭頭在,而且按下去必須先抓活尾巴。
    holdPlain = () => {};
    const arrow = container.querySelector<HTMLButtonElement>(
      '[data-testid="chat-jump-latest"]',
    );
    expect(arrow, "前提:錨點窗底下該有「回到最新」的箭頭").not.toBeNull();
    await act(async () => {
      fireEvent.click(arrow!);
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(plainCalls, "前提:回到最新真的去抓了活尾巴").toEqual([A]);

    scrolls = [];
    await act(async () => {
      rerender(view(bruno, "b3"));
      await new Promise((r) => setTimeout(r, 30));
    });
    await waitFor(() =>
      expect(container.querySelector('[data-msg-id="b3"]')).not.toBeNull(),
    );

    expect(
      scrolls.filter((s) => s.block === "end"),
      "B 是帶著錨點進來的 —— 不准被上一條對話的待辦捲到活尾巴",
    ).toEqual([]);
    // 落點仍然是 B 自己的錨點。
    expect(scrolls.some((s) => s.on === "b3" && s.block === "center")).toBe(
      true,
    );
  });

  it("帶錨點進房、視窗還沒落地的時候,不准出現新訊息預覽列,也不准把未讀分隔線錨在任何一列上", async () => {
    // 🔴 第八輪 R8-7 —— 這一族到今天為止 `ChatArea` 這一層的第一張網。
    //
    // 前七輪的護欄全都釘在**某一句守衛**上(hook 層:上一趟的資料有沒有進到
    // `messages`)。那個策略八輪找出九個源頭,每一個都是「又一條沒人守的 async
    // 路徑」;而只要任何一個源頭漏掉,同一串下游後果就整套復活,卻沒有任何一條
    // 測試會紅。這一條反過來斷言**結果**:這一趟是帶著錨點進來的,在它自己的視窗
    // 落地之前,房間必須是空的、沒有新訊息預覽列、沒有未讀分隔線 —— 不管污染是
    // 從哪一條路徑來的。
    //
    // 走的路是 R8-1(第九個實例):A 的 post-send refetch 自己那通最新頁掛在空中,
    // 人切到 B(帶錨點,一頁都沒 commit)再帶著錨點切回 A。那一頁落地時,跳轉
    // 反應器已經把 `initialPositioned` 消耗掉、`prevIds` 設成空集合,所以整批
    // stale 列都算「剛到的」⇒ 預覽列與分隔線一起錨在**上一趟的活尾巴**上,
    // 在一間本該只顯示錨點視窗的房間裡。
    seed(A, "a", 80, 100);
    seed(B, "b", 5, 9000);

    const { container, rerender } = render(view(alice));
    await waitFor(() => expect(bubbles(container)).toContain("a79"));

    // A 的 post-send refetch 那通最新頁留在空中。
    holdPlain = () => {};
    const box = container.querySelector(".chat__input") as HTMLTextAreaElement;
    await act(async () => {
      fireEvent.change(box, { target: { value: "在 A 打的字" } });
      fireEvent.click(container.querySelector(".chat__send") as HTMLElement);
      await new Promise((r) => setTimeout(r, 10));
    });

    // 中間那一間也是帶錨點進來的:一頁都沒有 commit,世代票的水位一步都沒動。
    holdWindows = () => {};
    await act(async () => {
      rerender(view(bruno, "b3"));
      await new Promise((r) => setTimeout(r, 20));
    });
    // 回到 A 的第二趟,一樣帶錨點,房間空的在等自己的視窗。
    await act(async () => {
      rerender(view(alice, "a1"));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(bubbles(container), "前提:這一趟在等它自己的錨點視窗").toEqual([]);

    await act(async () => {
      const release = holdPlain;
      holdPlain = null;
      release?.();
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(
      container.querySelector('[data-testid="chat-new-msg-preview"]'),
      "錨點視窗還沒落地,不准冒出一條指著上一趟活尾巴的新訊息預覽列",
    ).toBeNull();
    expect(
      container.querySelector(".chat__unread-divider"),
      "未讀分隔線不准錨在上一趟的列上",
    ).toBeNull();
    expect(bubbles(container), "這一趟的房間仍然只等它自己的視窗").toEqual([]);

    // …而這一趟自己的視窗照樣落得下來。
    await act(async () => {
      const release = holdWindows;
      holdWindows = null;
      release?.();
      await new Promise((r) => setTimeout(r, 30));
    });
    await waitFor(() =>
      expect(container.querySelector('[data-msg-id="a1"]')).not.toBeNull(),
    );
  });

  it("StrictMode 的 setup→cleanup→setup 之後,錨點進的那間房照樣刷新得起來", async () => {
    // 🔴 第四輪 R4-2。閂的紀錄本來是**每次 effect 跑**就整份重建一次,而
    // `main.tsx` 用的就是 `<StrictMode>` —— 掛載時是 setup → cleanup → setup。
    // 第一次 setup 之後 `loadAround` 就發車了,收尾放的是它捕捉到的那一份;第二次
    // setup 又把 `anchorPending` 設回 true,而 `jumpFetchedRef` 已經記下這個 id,
    // reactor 直接 early-return —— 沒有第二次 `loadAround` 會來清它。那間房從此
    // 不刷新(SSE burst / resync 全被擋),畫面看起來卻完全正常。
    // 錨點選在靠近活尾巴的一則:`start_id` 那頁回得短 ⇒ `hasNewer === false`,
    // 所以 `load()` 不會被 `hasNewer` 那道閘擋著,量到的就是 `anchorPending` 本身。
    seed(A, "a", 10, 100);
    const targetId = "a7";

    const { container } = render(<StrictMode>{view(alice, targetId)}</StrictMode>);
    await waitFor(() =>
      expect(
        container.querySelector(`[data-msg-id="${targetId}"]`),
      ).not.toBeNull(),
    );

    plainCalls = [];
    await act(async () => {
      sse("chat", { from: A, to: OWNER });
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(
      plainCalls,
      "錨點落地之後這間房必須回到一般的刷新 —— 空的就是 anchorPending 被留在 true",
    ).toEqual([A]);
  });

  it("搜尋後 ▲ 一路往舊走、走過已載入的結果就先撈下一頁再跳:目標亮起並持續框住、關鍵字被標示(成員之間的訊息不標)、中間的不標已讀;從結果列表再點同一筆會再定位;X 清掉標示與框", async () => {
    history.replaceState(null, "", "/");
    const highlights = new Map<string, { ranges: Range[] }>();
    const g = globalThis as Record<string, unknown>;
    const savedCss = g.CSS;
    const savedHighlight = g.Highlight;
    g.CSS = { highlights };
    g.Highlight = class {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    };
    const marked = () =>
      (highlights.get("oc-chat-search")?.ranges ?? []).map((r) => r.toString());
    try {
      seed(A, "a", 300, 100);
      log[3].body = "a3 Deploy 完成";
      for (let i = 270; i < 300; i++) log[i].body = `deploy a${i}`;
      log[4] = { ...log[4], id: "x1", to: B, body: "deploy between members" };
      const { container } = render(<RoutedRoom m={alice} />);
      await waitFor(() =>
        expect(container.querySelector('[data-msg-id="a299"]')).not.toBeNull(),
      );
      expect(container.querySelector('.chat__msg[data-msg-id="a3"]')).toBeNull();
      await settle();
      markReads = [];
      seed(A, "n", 10, 400);

      fireEvent.click(container.querySelector('[data-testid="chat-header-search"]')!);
      const input = container.querySelector<HTMLInputElement>(".chat-search__input")!;
      fireEvent.change(input, { target: { value: "DEPLOY" } });
      fireEvent.keyDown(input, { key: "Enter" });
      const status = () => container.querySelector(".chat-search__status")?.textContent;
      const current = () =>
        Array.from(container.querySelectorAll(".chat__msg--search-current")).map((n) =>
          n.getAttribute("data-msg-id"),
        );
      await waitFor(() => expect(status()).toBe("31/31"));
      await waitFor(() => expect(current()).toEqual(["a299"]));
      expect(window.location.hash).toBe(`#office/chat/${A}/msg/a299`);
      expect(marked()).toEqual(Array(30).fill("deploy"));

      const older = container.querySelector<HTMLButtonElement>(
        `[aria-label="${zh.chat.searchPrev}"]`,
      )!;
      for (let i = 0; i < 29; i++) fireEvent.click(older);
      await waitFor(() => expect(current()).toEqual(["a270"]));
      expect(status()).toBe("2/31");
      expect(windowCalls).toEqual([]);

      fireEvent.click(older);
      await waitFor(() =>
        expect(
          container.querySelector('.chat__msg--located[data-msg-id="a3"]'),
        ).not.toBeNull(),
      );
      await settle();
      expect(searchCalls).toEqual([
        { q: "DEPLOY", cursor: undefined },
        { q: "DEPLOY", cursor: "a270" },
      ]);
      expect(status()).toBe("1/31");
      expect(older.disabled).toBe(true);
      expect(current()).toEqual(["a3"]);
      expect(windowCalls.slice(0, 2).map((c) => c.anchor)).toEqual([
        { endId: "a3" },
        { startId: "a3" },
      ]);
      expect(bubbles(container)).toContain("n9");
      expect(marked()).toEqual(["Deploy", ...Array(30).fill("deploy")]);
      fireEvent.click(container.querySelector(".chat__inter-toggle")!);
      await waitFor(() =>
        expect(container.querySelector('.chat__msg[data-msg-id="x1"]')).not.toBeNull(),
      );
      expect(marked()).toEqual(["Deploy", ...Array(30).fill("deploy")]);
      // 399 was already read on entry; n0..n9 (400..409) have not been seen.
      expect(markReads.filter((ts) => ts > 399)).toEqual([]);

      fireEvent.click(container.querySelector(`[aria-label="${zh.chat.searchList}"]`)!);
      await waitFor(
        () => expect(container.querySelector(".chat__msg--located")).toBeNull(),
        { timeout: 4000 },
      );
      const scrollsOnA3 = scrolls.filter((x) => x.on === "a3").length;
      const items = container.querySelectorAll(".chat-search__item");
      fireEvent.click(items[items.length - 1]);
      await waitFor(() =>
        expect(
          container.querySelector('.chat__msg--located[data-msg-id="a3"]'),
        ).not.toBeNull(),
      );
      expect(scrolls.filter((x) => x.on === "a3")).toHaveLength(scrollsOnA3 + 1);
      expect(container.querySelector(".chat-search__panel")).not.toBeNull();
      await settle();
      expect(markReads.filter((ts) => ts > 399)).toEqual([]);

      fireEvent.click(container.querySelector(`[aria-label="${zh.chat.searchExit}"]`)!);
      expect(current()).toEqual([]);
      expect(highlights.size).toBe(0);
      expect(container.querySelector(".chat-search__bar")).toBeNull();

      await act(async () => {
        fireEvent.scroll(container.querySelector(".chat__messages")!);
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(markReads.at(-1)).toBe(409);
    } finally {
      g.CSS = savedCss;
      g.Highlight = savedHighlight;
    }
  }, 15000);

  it("搜尋停在一張收合的請示卡上時,那張卡自己展開、問題內容裡的關鍵字被標示;不是目前那一筆的請示卡維持收合、一次都不撈", async () => {
    history.replaceState(null, "", "/");
    const highlights = new Map<string, { ranges: Range[] }>();
    const g = globalThis as Record<string, unknown>;
    const savedCss = g.CSS;
    const savedHighlight = g.Highlight;
    g.CSS = { highlights };
    g.Highlight = class {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    };
    try {
      seed(A, "a", 20, 100);
      seedWaitingCard(A, "k2", "rc-k2", 130);
      log.push({
        id: "k1",
        from: A,
        to: OWNER,
        body: "要寄出嗎?",
        ts: 140,
        attachments: [],
        replyCardId: "rc-k1",
        replyCardStatus: "waiting",
      });
      cardBodies = { "rc-k1": "先 deploy 到 staging", "rc-k2": "deploy 第二張" };
      openedBySearch = ["rc-k1"];
      const { container } = render(<RoutedRoom m={alice} />);
      await waitFor(() =>
        expect(container.querySelector('[data-reply-card-id="rc-k1"]')).not.toBeNull(),
      );
      await settle();
      expect(cardReads, "前提:畫出房間時一張卡都沒撈").toEqual([]);

      fireEvent.click(container.querySelector('[data-testid="chat-header-search"]')!);
      const input = container.querySelector<HTMLInputElement>(".chat-search__input")!;
      fireEvent.change(input, { target: { value: "deploy" } });
      fireEvent.keyDown(input, { key: "Enter" });

      await waitFor(() =>
        expect(
          container.querySelector('[data-msg-id="k1"] .reply-card__body')?.textContent,
        ).toBe("先 deploy 到 staging"),
      );
      await waitFor(() =>
        expect(
          (highlights.get("oc-chat-search")?.ranges ?? []).map((r) => [
            r.startContainer.parentElement!.closest(".reply-card__body") !== null,
            r.toString(),
          ]),
        ).toEqual([[true, "deploy"]]),
      );
      expect(container.querySelector(".chat-search__status")?.textContent).toBe("2/2");
      expect(cardReads.map((r) => r.id)).toEqual(["rc-k1"]);
      expect(
        container
          .querySelector('[data-reply-card-id="rc-k2"]')!
          .classList.contains("reply-card--collapsed"),
      ).toBe(true);
    } finally {
      g.CSS = savedCss;
      g.Highlight = savedHighlight;
    }
  });
});

// ── 帶著未讀進房:停在伺服器說的第一則未讀 ────────────────────────────────────
//
// jsdom 沒有版面:每個 rect 都是 0,於是「最新那一列在視窗內」恆為真,「落點在
// 最新一則上方、箭頭在」這類斷言根本量不到。這一組自己架一個最
// 小的版面:訊息列與收合的成員間往來各佔 ROW_PX 高,依文件順序往下排;未讀分隔線
// 不佔高度、貼在它下一列的頂端;捲動容器的可視高度是 viewportPx。
// scrollIntoView 照 block 參數真的移動 scrollTop,讓之後的量測量到落點。
const ROW_PX = 40;
let viewportPx = 400;
const scrollTops = new WeakMap<Element, number>();
const savedLayout: [object, string, PropertyDescriptor | undefined][] = [];

function layoutItems(box: Element): Element[] {
  return Array.from(
    box.querySelectorAll("[data-msg-id], .chat__inter-toggle"),
  );
}
function contentPx(box: Element): number {
  return layoutItems(box).length * ROW_PX;
}
/** An element's top inside the scrolled content; anything that is not a row
 * (the bottom sentinel) sits at the very end. */
function topOf(box: Element, el: Element): number {
  const target = el.classList.contains("chat__unread-divider")
    ? el.nextElementSibling
    : el;
  const i = target ? layoutItems(box).indexOf(target) : -1;
  return i < 0 ? contentPx(box) : i * ROW_PX;
}
function isBox(el: Element): boolean {
  return el.classList.contains("chat__messages");
}
function override(proto: object, key: string, desc: PropertyDescriptor) {
  savedLayout.push([proto, key, Object.getOwnPropertyDescriptor(proto, key)]);
  Object.defineProperty(proto, key, { configurable: true, ...desc });
}

function installLayout() {
  viewportPx = 400;
  override(HTMLElement.prototype, "scrollHeight", {
    get(this: HTMLElement) {
      return isBox(this) ? contentPx(this) : 0;
    },
  });
  override(HTMLElement.prototype, "clientHeight", {
    get(this: HTMLElement) {
      return isBox(this) ? viewportPx : 0;
    },
  });
  override(Element.prototype, "scrollTop", {
    get(this: Element) {
      return scrollTops.get(this) ?? 0;
    },
    set(this: Element, v: number) {
      scrollTops.set(this, v);
    },
  });
  override(Element.prototype, "getBoundingClientRect", {
    value(this: Element) {
      const rect = (top: number, height: number) =>
        ({
          x: 0,
          y: top,
          top,
          left: 0,
          right: 0,
          width: 0,
          height,
          bottom: top + height,
          toJSON: () => ({}),
        }) as DOMRect;
      if (isBox(this)) return rect(0, viewportPx);
      const box = this.closest(".chat__messages");
      if (!box) return rect(0, 0);
      const h = this.classList.contains("chat__unread-divider") ? 0 : ROW_PX;
      return rect(topOf(box, this) - (scrollTops.get(box) ?? 0), h);
    },
  });
  const record = Element.prototype.scrollIntoView;
  override(Element.prototype, "scrollIntoView", {
    value(this: Element, opt?: boolean | ScrollIntoViewOptions) {
      record.call(this, opt);
      const box = this.closest(".chat__messages");
      if (!box) return;
      const top = topOf(box, this);
      const block = typeof opt === "object" ? opt.block : "start";
      const want =
        block === "end"
          ? top + ROW_PX - viewportPx
          : block === "center"
            ? top - (viewportPx - ROW_PX) / 2
            : top;
      const max = Math.max(0, contentPx(box) - viewportPx);
      scrollTops.set(box, Math.min(max, Math.max(0, want)));
    },
  });
}

function uninstallLayout() {
  while (savedLayout.length > 0) {
    const [proto, key, desc] = savedLayout.pop()!;
    if (desc) Object.defineProperty(proto, key, desc);
    else delete (proto as Record<string, unknown>)[key];
  }
}

function withUnread(m: Member, unreadCount: number): Member {
  return { ...m, unreadCount };
}

/** The row right below the unread divider, or null when there is no divider. */
function dividerRow(container: HTMLElement): string | null {
  const d = container.querySelector(".chat__unread-divider");
  if (!d) return null;
  return d.nextElementSibling?.getAttribute("data-msg-id") ?? "(not a row)";
}

/** Lets every fire-and-forget mark-read land before anything is asserted. */
async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
}

describe("ChatArea 跳轉途中與跳不到時的畫面", () => {
  for (const { entry, member, link, windowRead } of [
    { entry: "連結指的那則訊息已經不在", member: alice, link: "gone", windowRead: "ok" },
    { entry: "連結指的那則訊息讀取失敗", member: alice, link: "a5", windowRead: "fails" },
    { entry: "第一則未讀讀取失敗", member: { ...alice, unreadCount: 2 }, link: undefined, windowRead: "fails" },
  ]) {
    it(`${entry}時,轉圈到最新對話出現`, async () => {
      seed(A, "a", 30, 1000);
      vi.spyOn(console, "warn").mockImplementation(() => {});
      firstUnreadAnswer = "a5";
      windowsFail = windowRead === "fails";
      holdPlain = () => {};
      const { container } = render(view(member, link));
      await waitFor(() => expect(plainCalls).toEqual([A]));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 200));
      });
      expect(windowCalls).toHaveLength(2);
      expect(container.querySelector(".chat__empty")).toBeNull();
      expect(container.querySelector(".chat__loading")).not.toBeNull();
      await act(async () => {
        holdPlain?.();
        holdPlain = null;
      });
      await waitFor(() => expect(bubbles(container)).toHaveLength(30));
      expect(container.querySelector(".chat__loading")).toBeNull();
    });
  }

  it("連結指的那則訊息已經不在、最新一頁也讀取失敗時,轉圈會結束", async () => {
    seed(A, "a", 30, 1000);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    plainFailures = 1;
    const { container } = render(view(alice, "gone"));
    await waitFor(() => expect(container.querySelector(".chat__empty")).not.toBeNull());
    await act(async () => sse("chat", { from: A, to: OWNER }));
    await waitFor(() => expect(bubbles(container)).toHaveLength(30));
  });

  async function openWithNewMessageThenJump() {
    seed(A, "a", 90, 1000);
    const { container, rerender } = render(view(alice, "a60"));
    await waitFor(() => expect(bubbles(container)).toContain("a60"));
    seed(A, "new", 1, 2000);
    await act(async () => sse("chat", { from: A, to: OWNER }));
    await waitFor(() => expect(container.querySelector(".chat__new-msg")).not.toBeNull());

    holdWindows = () => {};
    rerender(view(alice, "a5"));
    await waitFor(() => expect(container.querySelector(".chat__messages")).toBeNull());
    scrolls = [];
    return container;
  }

  it("跳轉還在轉圈時按新訊息預覽列,會結束跳轉並停在最新那一則", async () => {
    const container = await openWithNewMessageThenJump();
    await act(async () => fireEvent.click(container.querySelector(".chat__new-msg__hit")!));
    await waitFor(() => expect(bubbles(container).at(-1)).toBe("new0"));
    expect(scrolls).toContainEqual({ on: "new0", block: "end" });

    scrolls = [];
    await act(async () => {
      holdWindows?.();
      holdWindows = null;
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(bubbles(container).at(-1)).toBe("new0");
    expect(scrolls.map((s) => s.on)).not.toContain("a5");
    await waitFor(() => expect(markReads).toContain(2000));
  });

  for (const { answer, prepare } of [
    { answer: "讀取失敗", prepare: () => void (windowsFail = true) },
    { answer: "那則已經不在", prepare: () => void log.splice(log.findIndex((m) => m.id === "a5"), 1) },
  ]) {
    it(`跳轉被新訊息預覽列取消後才回來、而且${answer}時,畫面留在原處,沒有讀不到的提示`, async () => {
      const container = await openWithNewMessageThenJump();
      vi.spyOn(console, "warn").mockImplementation(() => {});
      await act(async () => fireEvent.click(container.querySelector(".chat__new-msg__hit")!));
      await waitFor(() => expect(bubbles(container).at(-1)).toBe("new0"));
      scrolls = [];
      prepare();
      await act(async () => {
        holdWindows?.();
        holdWindows = null;
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(container.querySelector('.chat__jump-miss')).toBeNull();
      expect(scrolls).toEqual([]);
    });
  }

  it("跳轉被新訊息預覽列取消後,比最新一頁早回來時,畫面只出現最新一頁", async () => {
    const container = await openWithNewMessageThenJump();
    holdPlain = () => {};
    await act(async () => fireEvent.click(container.querySelector(".chat__new-msg__hit")!));
    await act(async () => {
      holdWindows?.();
      holdWindows = null;
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(scrolls.map((s) => s.on)).not.toContain("a5");
    await act(async () => {
      holdPlain?.();
      holdPlain = null;
    });
    await waitFor(() => expect(bubbles(container).at(-1)).toBe("new0"));
    expect(scrolls).toContainEqual({ on: "new0", block: "end" });
  });

  it("跳轉還在轉圈時按新訊息預覽列、但最新一頁讀取失敗時,停在手上最新的那一則", async () => {
    const container = await openWithNewMessageThenJump();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    plainFailures = 1;
    await act(async () => fireEvent.click(container.querySelector(".chat__new-msg__hit")!));
    await waitFor(() => expect(bubbles(container).at(-1)).toBe("new0"));
    expect(scrolls).toContainEqual({ on: "new0", block: "end" });
  });
});

describe("ChatArea 停在沒抓完的舊訊息時,按「回到最新」讀取失敗之後", () => {
  async function openPastThenFailToReachLatest() {
    seed(A, "a", 400, 1000);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    windowFailAfter = 2;
    const { container, rerender } = render(view(alice, "a150"));
    await waitFor(() => expect(bubbles(container)).toContain("a150"));
    plainFailures = 1;
    await act(async () => {
      fireEvent.click(container.querySelector('[data-testid="chat-jump-latest"]')!);
    });
    await waitFor(() => expect(plainFailures).toBe(0));
    expect(bubbles(container).at(-1)).toBe("a249");
    windowFailAfter = 0;
    scrolls = [];
    return { container, rerender };
  }
  const settled = () => act(async () => void (await new Promise((r) => setTimeout(r, 50))));

  it("跳到別則舊訊息,就停在那一則", async () => {
    const { container, rerender } = await openPastThenFailToReachLatest();
    rerender(view(alice, "a20"));
    await waitFor(() => expect(bubbles(container)).toContain("a20"));
    await settled();
    expect(scrolls).toEqual([{ on: "a20", block: "center" }]);
  });

  it("往上捲載入更早的訊息,畫面不會被捲到別處", async () => {
    const { container } = await openPastThenFailToReachLatest();
    const before = bubbles(container).length;
    await act(async () => {
      fireEvent.wheel(container.querySelector(".chat__messages")!, { deltaY: -50 });
    });
    await waitFor(() => expect(bubbles(container)).toHaveLength(before + 30));
    await settled();
    expect(scrolls).toEqual([]);
  });

  function scrollThrough(container: HTMLElement, tops: number[]) {
    const el = container.querySelector<HTMLElement>(".chat__messages")!;
    Object.defineProperty(el, "scrollHeight", { configurable: true, value: 5000 });
    Object.defineProperty(el, "clientHeight", { configurable: true, value: 500 });
    for (const top of tops) {
      el.scrollTop = top;
      fireEvent.scroll(el);
    }
  }

  it("往上捲之後來了新訊息,畫面留在正在看的地方,箭頭還在", async () => {
    const { container } = await openPastThenFailToReachLatest();
    const before = bubbles(container);
    await act(async () => scrollThrough(container, [3000, 2000]));
    seed(A, "new", 1, 2000);
    await act(async () => sse("chat", { from: A, to: OWNER }));
    await settled();
    expect(bubbles(container)).toEqual(before);
    expect(scrolls).toEqual([]);
    await act(async () => {
      fireEvent.click(container.querySelector('[data-testid="chat-jump-latest"]')!);
    });
    await waitFor(() => expect(bubbles(container).at(-1)).toBe("new0"));
  });

  for (const { move, tops } of [
    { move: "往下捲、還沒到底", tops: [2000, 3000] },
    { move: "在底部附近往上動一點點", tops: [4490, 4450] },
  ]) {
    it(`${move}之後來了新訊息,仍會回到最新`, async () => {
      const { container } = await openPastThenFailToReachLatest();
      await act(async () => scrollThrough(container, tops));
      seed(A, "new", 1, 2000);
      await act(async () => sse("chat", { from: A, to: OWNER }));
      await waitFor(() => expect(bubbles(container).at(-1)).toBe("new0"));
    });
  }

  it("下一個聊天事件再讀成功時,停在真正最新的那一則", async () => {
    const { container } = await openPastThenFailToReachLatest();
    seed(A, "new", 1, 2000);
    await act(async () => sse("chat", { from: A, to: OWNER }));
    await waitFor(() => expect(bubbles(container).at(-1)).toBe("new0"));
    await settled();
    expect(scrolls.at(-1)).toEqual({ on: "new0", block: "end" });
  });
});

describe("ChatArea 帶著未讀進房,停在伺服器說的第一則未讀", () => {
  beforeEach(installLayout);
  afterEach(uninstallLayout);

  it("未讀 40 則(超過一頁)時,停在最舊那一則未讀、分隔線在它上方,不必捲到底就以最新那一則的 ts 標已讀", async () => {
    seed(A, "a", 40, 100);
    firstUnreadAnswer = "a0";

    const { container } = render(view(withUnread(alice, 40)));
    await waitFor(() => expect(dividerRow(container)).toBe("a0"));
    await settle();

    expect(firstUnreadAsks).toEqual([A]);
    expect(bubbles(container)).toEqual(
      Array.from({ length: 40 }, (_, i) => `a${i}`),
    );
    expect(scrolls).toContainEqual({ on: "chat__unread-divider", block: "start" });
    expect(markReads).toEqual([139]);
    expect(
      container.querySelector('[data-testid="chat-jump-latest"]'),
    ).not.toBeNull();
  });

  it("該成員跟其他成員的往來塞滿最新一頁時,照樣停在更早的那幾則未讀上", async () => {
    // 5 則未讀在前,後面 35 則是 A 與 B 之間的往來(不算未讀、也不是給 owner 的)。
    seed(A, "a", 5, 100);
    for (let i = 0; i < 35; i++) {
      const toB = i % 2 === 0;
      log.push({
        id: `x${i}`,
        from: toB ? A : B,
        to: toB ? B : A,
        body: `x${i}`,
        ts: 200 + i,
        attachments: [],
        replyCardId: null,
      });
    }
    firstUnreadAnswer = "a0";

    const { container } = render(view(withUnread(alice, 5)));
    await waitFor(() => expect(dividerRow(container)).toBe("a0"));
    await settle();

    expect(bubbles(container)).toEqual(["a0", "a1", "a2", "a3", "a4"]);
    expect(
      container.querySelector(".chat__inter-toggle")?.textContent,
    ).toBe("35 則成員與系統訊息 · 展開");
    expect(scrolls).toContainEqual({ on: "chat__unread-divider", block: "start" });
    // 成員間往來收合成一列,5 則未讀加這一列整段在畫面內,所以落地即看到最新,
    // 以最新那一則(x34)的 ts 標已讀。
    expect(markReads).toEqual([234]);
  });

  it("未讀整段都在畫面內時,進房即以最新 ts 標已讀、不顯示回到最新", async () => {
    seed(A, "a", 6, 100);
    firstUnreadAnswer = "a3";

    const { container } = render(view(withUnread(alice, 3)));
    await waitFor(() => expect(dividerRow(container)).toBe("a3"));
    await settle();

    expect(markReads).toEqual([105]);
    expect(
      container.querySelector('[data-testid="chat-jump-latest"]'),
    ).toBeNull();
  });

  it("最新一則在畫面外時,進房即以最新 ts 標已讀(不等捲到底)", async () => {
    // 20 列 × 40px = 800px > 視窗 400px;落在 a5 上方,a19 在畫面外。
    seed(A, "a", 20, 100);
    firstUnreadAnswer = "a5";

    const { container } = render(view(withUnread(alice, 15)));
    await waitFor(() => expect(dividerRow(container)).toBe("a5"));
    await settle();

    expect(markReads).toEqual([119]);
    // 落點真的在最新一則上方:回到最新的箭頭在。
    expect(
      container.querySelector('[data-testid="chat-jump-latest"]'),
    ).not.toBeNull();
  });

  it("StrictMode 的 setup→cleanup→setup 之後,帶未讀進房照樣停在第一則未讀、只問一次", async () => {
    seed(A, "a", 40, 100);
    firstUnreadAnswer = "a0";

    const { container } = render(
      <StrictMode>{view(withUnread(alice, 40))}</StrictMode>,
    );
    await waitFor(() => expect(dividerRow(container)).toBe("a0"));
    await settle();

    expect(firstUnreadAsks).toEqual([A]);
    expect(bubbles(container)).toHaveLength(40);
    expect(markReads).toEqual([139]);

    // 落地之後這間房回到一般的刷新:事件會打一頁最新的。
    plainCalls = [];
    await act(async () => {
      sse("chat", { from: A, to: OWNER });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(plainCalls).toEqual([A]);
  });

  it("徽章數比伺服器的未讀少時,照伺服器說的第一則未讀停", async () => {
    seed(A, "a", 40, 100);
    firstUnreadAnswer = "a0";

    const { container } = render(view(withUnread(alice, 3)));
    await waitFor(() => expect(dividerRow(container)).toBe("a0"));
    await settle();

    expect(markReads).toEqual([139]);
  });

  it("伺服器說沒有未讀時,退回最新一頁、落在最底、不畫分隔線,照常標已讀", async () => {
    seed(A, "a", 10, 100);
    firstUnreadAnswer = null;

    const { container } = render(view(withUnread(alice, 2)));
    await waitFor(() => expect(bubbles(container)).toHaveLength(10));
    await settle();

    expect(dividerRow(container)).toBeNull();
    expect(container.querySelector(".chat__loading")).toBeNull();
    expect(scrolls).toContainEqual({ on: "chat__scroll-anchor", block: undefined });
    expect(markReads).toEqual([109]);
    expect(plainCalls).toEqual([A]);
  });

  it("查第一則未讀失敗時,退回最新一頁、落在最底、不畫分隔線,照常標已讀", async () => {
    seed(A, "a", 10, 100);
    firstUnreadAnswer = new Error("getFirstUnreadChat: 502");

    const { container } = render(view(withUnread(alice, 2)));
    await waitFor(() => expect(bubbles(container)).toHaveLength(10));
    await settle();

    expect(dividerRow(container)).toBeNull();
    expect(container.querySelector(".chat__loading")).toBeNull();
    expect(scrolls).toContainEqual({ on: "chat__scroll-anchor", block: undefined });
    expect(markReads).toEqual([109]);
    expect(plainCalls).toEqual([A]);
  });

  it("第一則未讀那一段讀不到(502)時,退回最新一頁、落在最底、不畫分隔線,照常標已讀", async () => {
    seed(A, "a", 10, 100);
    firstUnreadAnswer = "a5";
    windowsFail = true;

    const { container } = render(view(withUnread(alice, 5)));
    await waitFor(() => expect(bubbles(container)).toHaveLength(10));
    await settle();

    expect(dividerRow(container)).toBeNull();
    expect(scrolls).toContainEqual({ on: "chat__scroll-anchor", block: undefined });
    expect(markReads).toEqual([109]);
    expect(plainCalls).toEqual([A]);
  });

  it("伺服器說沒有未讀而房間是空的時,轉圈收掉、顯示空房間", async () => {
    firstUnreadAnswer = null;

    const { container } = render(view(withUnread(alice, 2)));
    await waitFor(() => expect(firstUnreadAsks).toEqual([A]));
    // 轉圈要等 CHAT_LOADING_DELAY_MS(150ms)才畫,沒等過它的「沒有轉圈」不算數。
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });

    expect(container.querySelector(".chat__loading")).toBeNull();
    expect(container.querySelector(".chat__empty")?.textContent).toBe(
      "這個範圍還沒有訊息",
    );
    expect(bubbles(container)).toEqual([]);
  });
});

// ── 進房還在等錨點時發生的事 ─────────────────────────────────────────────────
describe("ChatArea 進房等錨點期間的新訊息、退回與離房", () => {
  beforeEach(installLayout);
  afterEach(uninstallLayout);

  const LATE: ChatMessage = {
    id: "late",
    from: A,
    to: OWNER,
    body: "late",
    ts: 500,
    attachments: [],
    replyCardId: null,
  };

  it("帶未讀進房、錨點那一段已讀回還沒落地時對方又送一則,落地後那一則照樣出現", async () => {
    seed(A, "a", 40, 100);
    firstUnreadAnswer = "a0";
    windowsSnapshotAtCall = true;
    holdWindows = () => {};

    const { container } = render(view(withUnread(alice, 40)));
    await waitFor(() => expect(windowCalls).toHaveLength(2));
    await act(async () => {
      log.push(LATE);
      const release = holdWindows;
      holdWindows = null;
      release?.();
      sse("chat", { from: A, to: OWNER });
      await new Promise((r) => setTimeout(r, 60));
    });

    await waitFor(() =>
      expect(bubbles(container)).toEqual([
        ...Array.from({ length: 40 }, (_, i) => `a${i}`),
        "late",
      ]),
    );
    expect(dividerRow(container)).toBe("a0");
    expect(markReads).toEqual([500]);
  });

  it("帶著跳轉目標進房、錨點那一段已讀回還沒落地時對方又送一則,落地後那一則照樣出現", async () => {
    seed(A, "a", 40, 100);
    windowsSnapshotAtCall = true;
    holdWindows = () => {};

    const { container } = render(view(alice, "a3"));
    await waitFor(() => expect(windowCalls).toHaveLength(2));
    await act(async () => {
      log.push(LATE);
      const release = holdWindows;
      holdWindows = null;
      release?.();
      sse("chat", { from: A, to: OWNER });
      await new Promise((r) => setTimeout(r, 60));
    });

    await waitFor(() =>
      expect(bubbles(container)).toEqual([
        ...Array.from({ length: 40 }, (_, i) => `a${i}`),
        "late",
      ]),
    );
  });

  it("第一則未讀那一段讀不到(已被刪掉)而退回最新頁時,等最新頁的期間顯示轉圈,不顯示空房間", async () => {
    seed(A, "a", 10, 100);
    firstUnreadAnswer = "gone";
    holdPlain = () => {};

    const { container } = render(view(withUnread(alice, 2)));
    await waitFor(() => expect(plainCalls).toEqual([A]));
    // 轉圈要等 CHAT_LOADING_DELAY_MS(150ms)才畫。
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(windowCalls).toEqual([
      { withId: A, anchor: { endId: "gone" } },
      { withId: A, anchor: { startId: "gone" } },
    ]);
    expect(container.querySelector(".chat__empty")).toBeNull();
    expect(container.querySelector(".chat__loading")?.textContent).toBe(
      "正在載入對話…",
    );

    await act(async () => {
      const release = holdPlain;
      holdPlain = null;
      release?.();
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(bubbles(container)).toEqual(
      Array.from({ length: 10 }, (_, i) => `a${i}`),
    );
    expect(container.querySelector(".chat__loading")).toBeNull();
    expect(dividerRow(container)).toBeNull();
    expect(markReads).toEqual([109]);
  });

  it("退回最新頁那一次也讀失敗時,下一個聊天事件(即使是別間房的)會把最新頁補抓回來", async () => {
    seed(A, "a", 10, 100);
    firstUnreadAnswer = null;
    plainFailures = 1;

    const { container } = render(view(withUnread(alice, 2)));
    await waitFor(() => expect(plainCalls).toEqual([A]));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(bubbles(container)).toEqual([]);
    expect(container.querySelector(".chat__empty")?.textContent).toBe(
      "這個範圍還沒有訊息",
    );

    await act(async () => {
      sse("chat", { from: B, to: OWNER });
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(plainCalls).toEqual([A, A]);
    expect(bubbles(container)).toEqual(
      Array.from({ length: 10 }, (_, i) => `a${i}`),
    );
    expect(markReads).toEqual([109]);
  });

  it("查第一則未讀還在路上就切到別人,舊房的答案落地後不再替舊房發任何請求", async () => {
    seed(A, "a", 40, 100);
    seed(B, "b", 5, 500);
    firstUnreadAnswer = "a0";
    holdFirst = () => {};

    const { container, rerender } = render(view(withUnread(alice, 40)));
    await waitFor(() => expect(firstUnreadAsks).toEqual([A]));
    await act(async () => {
      rerender(view(bruno));
      await new Promise((r) => setTimeout(r, 20));
    });
    await waitFor(() =>
      expect(bubbles(container)).toEqual(["b0", "b1", "b2", "b3", "b4"]),
    );

    await act(async () => {
      const release = holdFirst;
      holdFirst = null;
      release?.();
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(windowCalls).toEqual([]);
    expect(plainCalls).toEqual([B]);
    expect(bubbles(container)).toEqual(["b0", "b1", "b2", "b3", "b4"]);
    expect(dividerRow(container)).toBeNull();
  });
});

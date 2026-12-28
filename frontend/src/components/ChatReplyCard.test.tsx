// Inline chat reply card (SPEC §3, B3 聊天整合). Locked here:
//   1. A thread message carrying replyCardId renders as a CARD in the stream
//      (no extra banner): quick-reply chips (the ai_pick one tagged AI 建議,
//      wherever it sits) + the
//      typed composer — and NO close/skip control anywhere.
//   2. Answering in chat (chip OR typed) flips the card to 已回應 in place:
//      final answer tagged 你選的 (+ AI 建議 when a circled option IS the AI
//      pick), and the
//      waiting count drops (the replies page / nav badge side of the sync).
//   3. 查看當初選項 → 重新決定 re-arms the chips + shows the same composer;
//      picking another option PUTs the revision (stays answered); 取消 keeps
//      the original answer.
//   4. Two-way sync: an answer landing through the OTHER entry point (the
//      待我回覆 page / another window → a reply_card delta) flips the inline
//      card to answered without any local action.
//   5. EVERY card in the thread — waiting ones included — mounts COLLAPSED and
//      fetches NOTHING until it is expanded (owner 2026-09-04). 1–3 above are
//      claims about the card once it is OPEN, so those tests expand first.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, waitFor, act, within, screen } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { ChatReplyCard } from "./ChatReplyCard";
import { ChatArea } from "./ChatArea";
import { AttachmentModalHost } from "./AttachmentModalHost";
import { Markdown } from "./Markdown";
import { AttachmentLinkCommentsContext } from "../hooks/useAttachmentOpener";
import type { Member } from "../types";
import type { ChatMessage, ReplyCard } from "../api/adapter";
import { api } from "../api";
import {
  __resetMock,
  __injectMockReplyCard,
  __setMockSuggestedRepliesReplyCard,
  mockApi,
} from "../api/mock";
import { WithSuggestedReplies } from "../test/suggestedReplies";
import { ReplyCardsProvider, useReplyCards } from "../hooks/useReplyCards";

// The ChatArea integration test drives the thread through a mocked useChat
// (the same harness as the other ChatArea test files); the direct
// ChatReplyCard tests never touch it.
let messages: ChatMessage[] = [];
vi.mock("../hooks/useChat", () => ({
  useChat: () => ({
    messages,
    peerLastReadTs: 0,
    send: vi.fn(() => Promise.resolve()),
    markRead: vi.fn(() => Promise.resolve()),
  }),
}));

function mkCard(over: Partial<ReplyCard>): ReplyCard {
  return {
    id: "rc-1",
    from: "mira",
    kind: "decision",
    summary: "要幫你寄出這封信嗎？",
    body: "",
    // ai_pick sits on the SECOND option ON PURPOSE: with it on the first,
    // reading `idx === 0` instead of `opt.aiPick` passes every assertion below.
    options: [{ text: "寄出", aiPick: false }, { text: "先不要", aiPick: true }],
    selectMode: "single",
    status: "waiting",
    attachments: [],
    createdTs: Date.now() / 1000 - 600,
    answeredTs: null,
    chatMessageId: "msg-1",
    answer: null,
    ...over,
  };
}

function mkMember(): Member {
  return {
    id: "mira",
    name: "Mira",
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
    terminalAttachCommand: "tmux -L officraft attach -t member-mira",
    refocusSince: null,
    lastOp: "",
    lastOpOk: null,
    lastOpLog: "",
    lastOpAt: null,
    unreadCount: 0,
  };
}

function renderCard(id = "rc-1") {
  return render(
    <I18nProvider>
      <ChatReplyCard replyCardId={id} fallbackSummary="(summary)" />
    </I18nProvider>
  );
}

/** Renders a card and OPENS it — every card now mounts collapsed, and the
 * chips/composer/answer claims below are all about the open card. The expand is
 * the interaction, not a workaround: the assertions after it are unchanged. */
async function renderOpenCard(id = "rc-1") {
  const r = renderCard(id);
  fireEvent.click(await r.findByTestId("chat-reply-card-expand"));
  return r;
}

beforeEach(() => {
  __resetMock();
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  messages = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

// A reply_card SSE delta is NOT scoped to one card — any card being
// opened/answered fans it to EVERY mounted inline card. This captures the
// component's own subscribeEvents callback so a test can fire that unrelated
// delta directly (i.e. WITHOUT mutating the card under test) and assert
// whether the component refetches.
function captureSseCallback(): (topic?: string) => void {
  const cbs = new Set<(topic: string) => void>();
  vi.spyOn(api, "subscribeEvents").mockImplementation((onTopic) => {
    cbs.add(onTopic);
    return () => cbs.delete(onTopic);
  });
  return (topic = "reply_card") => cbs.forEach((cb) => cb(topic));
}

describe("ChatReplyCard", () => {
  it("in the chat thread, an open waiting card's answer box offers its task type's sentences, then its author's, then the reply-card ones, each once", async () => {
    await mockApi.putTaskManualSuggestedReplies("builtin-role-design", ["照角色手冊", "收到，照這樣做"]);
    await mockApi.putChatSuggestedReplies("mira", ["Mira 專屬", "收到，照這樣做"]);
    __setMockSuggestedRepliesReplyCard(["收到，照這樣做", "先擱著，這週不碰"]);
    __injectMockReplyCard(mkCard({ task: { id: "t-1", typeKey: "builtin-role-design", title: "設計角色", priority: "", dueTs: null, dueSoonLeadMinutes: null } }));
    messages = [
      {
        id: "msg-1",
        from: "mira",
        to: "owner",
        body: "要幫你寄出這封信嗎？",
        ts: 1000,
        attachments: [],
        replyCardId: "rc-1",
      },
    ];
    const { container, findByTestId } = render(
      <I18nProvider>
        <WithSuggestedReplies>
          <ChatArea member={mkMember()} members={[mkMember()]} />
        </WithSuggestedReplies>
      </I18nProvider>
    );
    fireEvent.click(await findByTestId("chat-reply-card-expand"));
    const card = container.querySelector('[data-testid="chat-reply-card"]')!;
    await waitFor(() =>
      expect(
        [...card.querySelectorAll('[data-testid="reply-suggested-replies"] button')].map((b) => b.textContent)
      ).toEqual(["照角色手冊", "收到，照這樣做", "Mira 專屬", "先擱著，這週不碰"])
    );
  });

  it("renders inline in the chat thread as a card: the first line (state icon, its id, 作廢, chevron), the title, the 相關任務 row and the line under it, chips (the ai_pick one tagged) + composer, no close/skip", async () => {
    __injectMockReplyCard(
      mkCard({ id: "rc-83935a1b2c3d", task: { id: "T-9", typeKey: "", title: "寄信", priority: "high", dueTs: null, dueSoonLeadMinutes: null } }),
    );
    messages = [
      {
        id: "msg-1",
        from: "mira",
        to: "owner",
        body: "要幫你寄出這封信嗎？",
        ts: 1000,
        attachments: [],
        replyCardId: "rc-83935a1b2c3d",
      },
    ];
    const { container, findAllByText } = render(
      <I18nProvider>
        <ChatArea member={mkMember()} members={[mkMember()]} />
      </I18nProvider>
    );

    // The message row carries the CARD, not a plain bubble.
    const row = container.querySelector('[data-msg-id="msg-1"]')!;
    expect(row.querySelector('[data-testid="chat-reply-card"]')).not.toBeNull();
    expect(row.querySelector(".chat__msg-bubble")).toBeNull();

    // …collapsed, as every card in the thread now is. Open it: the chips and
    // the composer are what the OPEN card owes the reader.
    fireEvent.click(
      row.querySelector('[data-testid="chat-reply-card-expand"]')!,
    );
    await findAllByText("寄出");
    // Each chip WHOLE: its 1/2 ordinal, its wording and exactly the tags it
    // earned. mkCard puts ai_pick on the SECOND option, so the AI tag rides that
    // one and nothing else — a reader that tags by position fails here.
    expect(
      [...row.querySelectorAll(".reply-option")].map((e) => e.textContent),
    ).toEqual(["1寄出", "2先不要AI 建議"]);
    const card = row.querySelector('[data-testid="chat-reply-card"]')!;
    const head = card.firstElementChild!;
    expect(head.className).toBe("reply-card__head");
    expect(
      [...head.querySelectorAll("[data-testid], .reply-card__fold")].map(
        (el) => el.getAttribute("data-testid") ?? el.className,
      ),
    ).toEqual(["reply-status-icon", "reply-card-id", "reply-card-state", "make-external-card", "chat-reply-card-expire", "reply-card__fold reply-card__fold--open"]);
    expect(head.querySelector('[data-testid="reply-status-icon"]')!.getAttribute("data-state")).toBe("waiting");
    expect(head.querySelector('[data-testid="reply-card-id"]')!.textContent).toBe("#rc-83935a");
    const summary = head.nextElementSibling!;
    expect(summary.className).toBe("reply-card__summary doc-md");
    const meta = summary.nextElementSibling!;
    expect(meta.className).toBe("card-meta");
    expect(meta.querySelector('[data-testid="reply-task-ref"]')!.textContent).toBe("#T-9高寄信");
    expect(meta.textContent).toBe("相關任務#T-9高寄信");
    expect(meta.nextElementSibling!.className).toBe("reply-card__divider");
    // The typed composer rides the card; no close/skip control exists.
    expect(row.querySelector(".reply-composer")).not.toBeNull();
    expect(row.textContent).not.toContain("關閉");
    expect(row.textContent).not.toContain("略過");
  });

  it("collapses to the one-line row and refetches the card when reopened", async () => {
    const get = vi.spyOn(api, "getReplyCard").mockResolvedValue(mkCard({}));
    const { container, findAllByText, findByTestId } = await renderOpenCard();
    await findAllByText("寄出");

    let card = container.querySelector<HTMLElement>(
      '[data-testid="chat-reply-card"]',
    )!;
    expect(card.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(card.querySelector(".reply-card__summary")!);
    fireEvent.click(await findByTestId("chat-reply-card-expand"));
    await findAllByText("寄出");
    expect(get).toHaveBeenCalledTimes(2);

    card = container.querySelector<HTMLElement>(
      '[data-testid="chat-reply-card"]',
    )!;
    card.focus();
    fireEvent.keyDown(card, { key: "Enter" });
    expect(await findByTestId("chat-reply-card-expand")).toBeTruthy();
    get.mockRestore();
  });

  it("a card mounted while its message is in selection mode is open, and Space on it neither folds it nor scrolls", async () => {
    vi.spyOn(api, "getReplyCard").mockResolvedValue(mkCard({}));
    const { findByTestId, findByText } = render(
      <I18nProvider>
        <ChatReplyCard replyCardId="rc-1" fallbackSummary="(summary)" selecting />
      </I18nProvider>
    );
    const card = await findByTestId("chat-reply-card");
    await findByText("要幫你寄出這封信嗎？");

    expect(fireEvent.keyDown(card, { key: " " })).toBe(false);
    expect(card.isConnected).toBe(true);
    expect(card.getAttribute("aria-expanded")).toBe("true");
  });

  it("expires a waiting card only after the existing confirmation flow", async () => {
    __injectMockReplyCard(mkCard({}));
    const expire = vi.spyOn(api, "expireReplyCard");
    const { container, findByRole, findByTestId, queryByTestId } = await renderOpenCard();
    const card = container.querySelector<HTMLElement>(
      '[data-testid="chat-reply-card"]',
    )!;

    const button = await findByRole("button", { name: "作廢" });
    expect(button.getAttribute("data-hint")).toBe("作廢");
    fireEvent.click(button);
    const modal = await findByTestId("expire-confirm");
    expect(modal.textContent).toBe("把「要幫你寄出這封信嗎？」作廢？取消作廢");
    expect(screen.getByRole("dialog", { name: "把「要幫你寄出這封信嗎？」作廢？" })).toBe(modal);
    expect(card.getAttribute("aria-expanded")).toBe("true");
    expect(expire).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(await findByTestId("expire-confirm-btn"));
    });
    await waitFor(() => expect(expire).toHaveBeenCalledWith("rc-1"));
    await waitFor(() =>
      expect(queryByTestId("chat-reply-card-expire")).toBeNull(),
    );
    expect(container.textContent).toContain("已作廢");
    expire.mockRestore();
  });

  it.each([403, 409])(
    "keeps a waiting card available when expiry is rejected with HTTP %i",
    async (status) => {
      __injectMockReplyCard(mkCard({}));
      vi.spyOn(api, "expireReplyCard").mockRejectedValue(
        Object.assign(new Error(`HTTP ${status}`), { status }),
      );
      const { findByTestId, findByText, queryByTestId } = await renderOpenCard();

      fireEvent.click(await findByTestId("chat-reply-card-expire"));
      await act(async () => {
        fireEvent.click(await findByTestId("expire-confirm-btn"));
      });

      expect(await findByText("作廢失敗，請稍後重試")).toBeTruthy();
      expect(queryByTestId("expire-confirm")).toBeNull();
      expect(await findByTestId("chat-reply-card-expire")).toBeTruthy();
    },
  );

  // The same owner-side claim on the CHAT surface: one tap on a chip and the
  // inline card is answered in place. Deliberately not "the answer POST fired"
  // — that phrasing survives a return to the two-step interaction.
  it("one tap on a chip flips the inline card to answered (你選的 + AI 建議) and drops the waiting count", async () => {
    __injectMockReplyCard(mkCard({}));
    const { container, findAllByText, findByTestId } = await renderOpenCard();
    await findAllByText("寄出");

    // A SINGLE card (mkCard's default) answers on the CLICK — no send button
    // in the loop (owner, rc-06bc715358c2).
    fireEvent.click(container.querySelectorAll(".reply-option")[1]);

    const final = await findByTestId("final-answer");
    expect(final.textContent).toBe(
      "你選的AI 建議先不要",
    );
    // The chips + composer are gone — a card is answered exactly once.
    expect(container.querySelector(".reply-composer")).toBeNull();
    // The replies-page side of the sync: the waiting count dropped.
    expect((await api.getReplyCardCount()).waiting).toBe(0);
  });

  it("an answer given through an AI tool starts with the icon that names the tool", async () => {
    __injectMockReplyCard(mkCard({
      status: "answered", answeredTs: 2, answer: { optionIdxs: [1], text: "", attachments: [], answeredVia: "Claude" },
    }));
    const { findByTestId } = await renderOpenCard();
    const final = await findByTestId("final-answer");
    expect(final.textContent).toBe("你選的AI 建議先不要");
    expect(final.firstElementChild?.getAttribute("aria-label")).toBe("透過 Claude（MCP）回答");
  });

  it("answering via the typed composer closes the card with the free text", async () => {
    __injectMockReplyCard(mkCard({}));
    const { getByPlaceholderText, findAllByText, findByTestId } =
      await renderOpenCard();
    await findAllByText("寄出");

    const input = getByPlaceholderText("輸入其他回覆或補充說明…");
    fireEvent.change(input, { target: { value: "收件人是誰？" } });
    fireEvent.keyDown(input, { key: "Enter" });

    const final = await findByTestId("final-answer");
    expect(final.textContent).toBe("你選的收件人是誰？");
  });

  it("重新決定 re-arms the chips; picking another updates the answer in place (stays answered)", async () => {
    __injectMockReplyCard(
      mkCard({
        status: "answered",
        answeredTs: Date.now() / 1000 - 60,
        answer: { optionIdxs: [1], text: "", attachments: [] },
      })
    );
    const { container, getByText, getByPlaceholderText, findByTestId } =
      await renderOpenCard();
    await findByTestId("final-answer");

    fireEvent.click(getByText("查看當初選項"));
    // Review mode first: chips visible but static.
    expect(
      (container.querySelectorAll(".reply-option")[0] as HTMLButtonElement)
        .disabled
    ).toBe(true);

    fireEvent.click(getByText("重新決定"));
    const options = container.querySelectorAll(".reply-option");
    expect((options[0] as HTMLButtonElement).disabled).toBe(false);
    expect(getByPlaceholderText("或直接打字改寫回覆…")).toBeTruthy();

    fireEvent.click(options[0]);

    await waitFor(() => {
      // Moved OFF the ai_pick option → the AI 建議 tag goes with it.
      const final = container.querySelector('[data-testid="final-answer"]');
      expect(final?.textContent).toBe("你選的寄出");
    });
    // A revision never reopens the card (waiting count stays 0).
    expect((await api.getReplyCardCount()).waiting).toBe(0);
  });

  it("取消 leaves 重新決定 mode without touching the answer", async () => {
    __injectMockReplyCard(
      mkCard({
        status: "answered",
        answeredTs: Date.now() / 1000 - 60,
        answer: { optionIdxs: [1], text: "", attachments: [] },
      })
    );
    const { container, getByText, queryByPlaceholderText, findByTestId } =
      await renderOpenCard();
    await findByTestId("final-answer");

    fireEvent.click(getByText("查看當初選項"));
    fireEvent.click(getByText("重新決定"));
    fireEvent.click(getByText("取消"));

    expect(queryByPlaceholderText("或直接打字改寫回覆…")).toBeNull();
    const final = container.querySelector('[data-testid="final-answer"]');
    expect(final?.textContent).toBe(
      "你選的AI 建議先不要",
    );
  });

  it("an answer landing through the OTHER entry point flips the inline card (reply_card delta sync)", async () => {
    __injectMockReplyCard(mkCard({}));
    const { container, findAllByText, findByTestId } = await renderOpenCard();
    await findAllByText("寄出");
    expect(container.querySelector(".reply-composer")).not.toBeNull();

    // The 待我回覆 page (or another window) answers the card — not this
    // component. The reply_card fan-out must refetch and flip it in place.
    await api.answerReplyCard("rc-1", { optionIdxs: [0] });

    const final = await findByTestId("final-answer");
    expect(final.textContent).toBe("你選的寄出");
    expect(container.querySelector(".reply-composer")).toBeNull();
  });

  // ── SSE broadcast-storm guard (T-cdf4) ──────────────────────────────────────
  it("an ALREADY-answered card ignores an unrelated reply_card SSE delta (no refetch storm)", async () => {
    __injectMockReplyCard(
      mkCard({
        status: "answered",
        answeredTs: Date.now() / 1000 - 60,
        answer: { optionIdxs: [0], text: "", attachments: [] },
      })
    );
    const fireDelta = captureSseCallback();
    const getSpy = vi.spyOn(api, "getReplyCard");
    const { findByTestId } = await renderOpenCard();
    // The expand does its one read (initial card shape).
    await findByTestId("final-answer");
    expect(getSpy).toHaveBeenCalledTimes(1);

    // Some OTHER card is opened/answered elsewhere → the non-scoped reply_card
    // topic fans to this already-answered card. It is terminal — it must NOT
    // refetch (pre-fix this fired a getReplyCard; that was the storm).
    fireDelta();
    await Promise.resolve();
    expect(getSpy).toHaveBeenCalledTimes(1);
  });

  it("an open answered card re-reads on a task delta while its task is open, and stops once the task is closed", async () => {
    const task = { id: "T-9", typeKey: "", title: "寄信", priority: "high", dueTs: null, dueSoonLeadMinutes: null };
    __injectMockReplyCard(
      mkCard({
        status: "answered",
        answeredTs: Date.now() / 1000 - 60,
        answer: { optionIdxs: [0], text: "", attachments: [] },
        task: { ...task, status: "in_progress" },
      })
    );
    const fireDelta = captureSseCallback();
    const getSpy = vi.spyOn(api, "getReplyCard");
    const { findByTestId } = await renderOpenCard();
    await findByTestId("final-answer");
    expect(getSpy).toHaveBeenCalledTimes(1);

    getSpy.mockResolvedValueOnce({ ...(await getSpy.mock.results[0].value), task: { ...task, status: "done" } });
    fireDelta("task");
    await waitFor(() => expect(getSpy).toHaveBeenCalledTimes(2));
    fireDelta("task");
    await Promise.resolve();
    expect(getSpy).toHaveBeenCalledTimes(2);
  });

  it("a still-WAITING card DOES refetch on a reply_card SSE delta (flip path preserved)", async () => {
    __injectMockReplyCard(mkCard({}));
    const fireDelta = captureSseCallback();
    const getSpy = vi.spyOn(api, "getReplyCard");
    const { findAllByText } = await renderOpenCard();
    // The expand's one read.
    await findAllByText("寄出");
    expect(getSpy).toHaveBeenCalledTimes(1);

    // A waiting card must still react to the delta (it may have just been
    // answered on another surface and needs to flip in place).
    await act(async () => {
      fireDelta();
    });
    await waitFor(() => expect(getSpy).toHaveBeenCalledTimes(2));
  });

  // ── lazy-load: EVERY card defaults NOT loaded (owner 2026-09-04) ────────────
  function renderHinted(initialStatus: "waiting" | "answered" | "expired") {
    return render(
      <I18nProvider>
        <ChatReplyCard
          replyCardId="rc-1"
          fallbackSummary="要幫你寄出這封信嗎？"
          initialStatus={initialStatus}
        />
      </I18nProvider>
    );
  }
  const stubStatusOf = (id = "rc-1") => {
    const icon = document.querySelector(
      `[data-reply-card-id="${id}"] [data-testid="chat-reply-card-expand"] [data-testid="reply-status-icon"]`,
    );
    return icon && `${icon.getAttribute("data-state")} ${icon.getAttribute("aria-label")}`;
  };

  it("an ANSWERED-hinted card does NOT fetch on mount — collapsed stub only", async () => {
    __injectMockReplyCard(
      mkCard({
        status: "answered",
        answeredTs: Date.now() / 1000 - 60,
        answer: { optionIdxs: [0], text: "", attachments: [] },
      })
    );
    const getSpy = vi.spyOn(api, "getReplyCard");
    const { findByTestId, queryByTestId } = renderHinted("answered");

    const stub = await findByTestId("chat-reply-card-expand");
    // The stub shows the 已回覆 icon and tag + the ask summary (the message body — no
    // card fetched), and NOTHING was fetched.
    expect(stubStatusOf()).toBe("answered 已回覆");
    expect(stub.textContent).toBe("已回覆要幫你寄出這封信嗎？");
    expect(getSpy).not.toHaveBeenCalled();
    expect(queryByTestId("final-answer")).toBeNull();
  });

  it("expanding an ANSWERED-hinted card fetches it once and shows the full answer", async () => {
    __injectMockReplyCard(
      mkCard({
        status: "answered",
        answeredTs: Date.now() / 1000 - 60,
        answer: { optionIdxs: [1], text: "", attachments: [] },
      })
    );
    const getSpy = vi.spyOn(api, "getReplyCard");
    const { findByTestId } = renderHinted("answered");

    fireEvent.click(await findByTestId("chat-reply-card-expand"));

    const final = await findByTestId("final-answer");
    expect(final.textContent).toBe(
      "你選的AI 建議先不要",
    );
    expect((await findByTestId("reply-status-icon")).getAttribute("data-state")).toBe("answered");
    expect((await findByTestId("reply-card-handled-at")).textContent).toMatch(/^處理時間 \d{1,2}\/\d{1,2} \d{2}:\d{2}$/);
    expect(getSpy).toHaveBeenCalledTimes(1);
  });

  it("a WAITING-hinted card is COLLAPSED too, marked 待我回覆 by its status icon and tag, and fetches nothing", async () => {
    // 🔴 THE OWNER RULING ITSELF (2026-09-04): 待我回覆的卡也跟已回覆一樣先收合.
    // Both halves are load-bearing — the row is one line high on its first
    // frame (so nothing below it moves), and it costs no read, which is what
    // turns a history of dozens of cards into zero `getReplyCard`s.
    __injectMockReplyCard(mkCard({}));
    const getSpy = vi.spyOn(api, "getReplyCard");
    const { findByTestId, queryByTestId, queryByPlaceholderText, container } =
      renderHinted("waiting");

    const stub = await findByTestId("chat-reply-card-expand");
    expect(stubStatusOf()).toBe("waiting 待我回覆");
    const icon = within(stub).getByRole("img", { name: "待我回覆" });
    expect(icon.dataset.hint).toBe("待我回覆");
    expect(screen.getByRole("button", { name: "展開回覆卡" })).toBe(stub);
    expect(stub.getAttribute("aria-describedby")).toBe(icon.id);
    expect(stub.textContent, "the status in words, too").toBe("待我回覆要幫你寄出這封信嗎？");
    expect(
      getSpy,
      "a waiting card read itself on mount — the collapsed row is paying for a card nobody opened",
    ).not.toHaveBeenCalled();
    // Nothing actionable is on screen: no chips, no composer.
    expect(container.querySelectorAll(".reply-option")).toHaveLength(0);
    expect(queryByPlaceholderText("輸入其他回覆或補充說明…")).toBeNull();
    expect(queryByTestId("final-answer")).toBeNull();
  });

  it("expanding a WAITING-hinted card fetches it once and shows the chips", async () => {
    __injectMockReplyCard(mkCard({}));
    const getSpy = vi.spyOn(api, "getReplyCard");
    const { findByTestId, findAllByText, container } = renderHinted("waiting");

    fireEvent.click(await findByTestId("chat-reply-card-expand"));

    await findAllByText("寄出");
    expect(
      [...container.querySelectorAll(".reply-option")].map((e) => e.textContent),
    ).toEqual(["1寄出", "2先不要AI 建議"]);
    expect(getSpy).toHaveBeenCalledTimes(1);
  });

  it("a COLLAPSED waiting card answered elsewhere flips its icon 待我回覆 → 已回覆 in place", async () => {
    // 🔴 DELIBERATELY KEPT WHEN THE TERMINAL CARDS' SSE IMMUNITY WAS NOT. A
    // collapsed waiting card still refetches on a reply_card delta, because the
    // 待我回覆 page (or another window) answering it must be visible here
    // WITHOUT the owner opening the row — the stub is the only thing on screen
    // and a stale 待我回覆 on it is a lie.
    __injectMockReplyCard(mkCard({}));
    const { findByTestId, container } = renderHinted("waiting");
    await findByTestId("chat-reply-card-expand");
    expect(stubStatusOf()).toBe("waiting 待我回覆");

    await act(async () => {
      await api.answerReplyCard("rc-1", { optionIdxs: [0] });
    });

    await waitFor(() => expect(stubStatusOf()).toBe("answered 已回覆"));
    // Still collapsed — the flip is a relabel, not an auto-expand.
    expect(
      container.querySelector("[data-reply-card-status]")
        ?.getAttribute("data-reply-card-status"),
    ).toBe("answered");
    expect(container.querySelector(".reply-composer")).toBeNull();
  });

  function SnoozedIds() {
    return <span data-testid="snoozed-ids">{useReplyCards().snoozed.map((c) => c.id).join(",")}</span>;
  }
  function renderThreadRows() {
    return render(
      <I18nProvider>
        <ReplyCardsProvider>
          <ChatReplyCard replyCardId="rc-1" fallbackSummary="延後的那張" initialStatus="waiting" />
          <ChatReplyCard replyCardId="rc-2" fallbackSummary="沒延後的那張" initialStatus="waiting" />
        </ReplyCardsProvider>
      </I18nProvider>
    );
  }
  it("a snoozed waiting card shows the 已延後 icon beside a plain waiting one's 待我回覆, and shows 待我回覆 again once its time is up", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      __injectMockReplyCard(mkCard({ id: "rc-1", snoozedUntilTs: Date.now() / 1000 + 3600 }));
      __injectMockReplyCard(mkCard({ id: "rc-2" }));
      renderThreadRows();
      await waitFor(() => expect(stubStatusOf("rc-1")).toBe("snoozed 已延後"));
      expect(stubStatusOf("rc-2")).toBe("waiting 待我回覆");

      await act(async () => {
        vi.advanceTimersByTime(3601 * 1000);
      });
      await waitFor(() => expect(stubStatusOf("rc-1")).toBe("waiting 待我回覆"));
      expect(stubStatusOf("rc-2")).toBe("waiting 待我回覆");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["answered", "answered 已回覆"],
    ["expired", "expired 已作廢"],
  ] as const)("a %s card whose id the provider still lists as snoozed shows %s, not 已延後", async (status, tag) => {
    __injectMockReplyCard(mkCard({ id: "rc-1", snoozedUntilTs: Date.now() / 1000 + 3600 }));
    render(
      <I18nProvider>
        <ReplyCardsProvider>
          <ChatReplyCard replyCardId="rc-1" fallbackSummary="已處理的那張" initialStatus={status} />
          <SnoozedIds />
        </ReplyCardsProvider>
      </I18nProvider>
    );
    await waitFor(() => expect(document.querySelector('[data-testid="snoozed-ids"]')?.textContent).toBe("rc-1"));
    expect(stubStatusOf("rc-1")).toBe(tag);
  });

  it("a snoozed card flips to 待我回覆 when unsnoozed elsewhere, and to 已回覆 when answered", async () => {
    __injectMockReplyCard(mkCard({ id: "rc-1", snoozedUntilTs: Date.now() / 1000 + 3600 }));
    __injectMockReplyCard(mkCard({ id: "rc-2" }));
    renderThreadRows();
    await waitFor(() => expect(stubStatusOf("rc-1")).toBe("snoozed 已延後"));

    await act(async () => {
      await api.snoozeReplyCard("rc-1", null);
    });
    await waitFor(() => expect(stubStatusOf("rc-1")).toBe("waiting 待我回覆"));

    await act(async () => {
      await api.snoozeReplyCard("rc-1", Date.now() / 1000 + 3600);
    });
    await waitFor(() => expect(stubStatusOf("rc-1")).toBe("snoozed 已延後"));
    await act(async () => {
      await api.answerReplyCard("rc-1", { optionIdxs: [0] });
    });
    await waitFor(() => expect(stubStatusOf("rc-1")).toBe("answered 已回覆"));
  });

  it("an EXPIRED-hinted card is collapsed, marked 已作廢 by its status icon, fetches nothing, and shows 處理時間 once expanded", async () => {
    __injectMockReplyCard(mkCard({ status: "expired", expiredTs: Date.now() / 1000 - 60 }));
    const getSpy = vi.spyOn(api, "getReplyCard");
    const { findByTestId } = renderHinted("expired");

    const stub = await findByTestId("chat-reply-card-expand");
    expect(stubStatusOf()).toBe("expired 已作廢");
    expect(getSpy).not.toHaveBeenCalled();

    fireEvent.click(stub);
    expect((await findByTestId("reply-status-icon")).getAttribute("data-state")).toBe("expired");
    expect((await findByTestId("reply-card-handled-at")).textContent).toMatch(/^處理時間 \d{1,2}\/\d{1,2} \d{2}:\d{2}$/);
  });

  it("an ANSWERED-hinted card paints nothing actionable while its expand read is in flight", async () => {
    // 🔴 THE FRAMES BETWEEN THE EXPAND AND THE RESPONSE, HELD ON PURPOSE. This
    // used to be the seed test: a prefill cache could hand this card its
    // PRE-ANSWER copy and the row painted option chips and a composer over an
    // already-answered card, one click from POSTing to it. The cache is gone
    // (owner 2026-09-04) and there is nothing left to paint from — which is
    // what this pins, in the window where it is measurable rather than after
    // the read has landed (every implementation passes that).
    const mockAnswered = mkCard({
      status: "answered",
      answeredTs: Date.now() / 1000 - 60,
      answer: { optionIdxs: [1], text: "", attachments: [] },
    });
    __injectMockReplyCard(mockAnswered);
    const getSpy = vi.spyOn(api, "getReplyCard");
    let release: () => void = () => {};
    getSpy.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve(mockAnswered);
        }),
    );
    const { container, findByTestId, queryByPlaceholderText } =
      renderHinted("answered");

    fireEvent.click(await findByTestId("chat-reply-card-expand"));

    expect(
      container.querySelectorAll(".reply-option"),
      "chips were painted over an already-answered card — one click from POSTing to it",
    ).toHaveLength(0);
    expect(queryByPlaceholderText("輸入其他回覆或補充說明…")).toBeNull();

    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 0));
    });

    const final = await findByTestId("final-answer");
    expect(final.textContent).toBe("你選的AI 建議先不要");
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll(".reply-option")).toHaveLength(0);
    expect(queryByPlaceholderText("輸入其他回覆或補充說明…")).toBeNull();
  });

  it("a collapsed ANSWERED-hinted card ignores an unrelated reply_card SSE delta WITHOUT fetching (seeded statusRef — T-cdf4 extended)", async () => {
    __injectMockReplyCard(
      mkCard({
        status: "answered",
        answeredTs: Date.now() / 1000 - 60,
        answer: { optionIdxs: [0], text: "", attachments: [] },
      })
    );
    const fireDelta = captureSseCallback();
    const getSpy = vi.spyOn(api, "getReplyCard");
    const { findByTestId } = renderHinted("answered");
    await findByTestId("chat-reply-card-expand");
    expect(getSpy).not.toHaveBeenCalled();

    // The non-scoped reply_card fan-out reaches this collapsed, never-fetched
    // card. It must stay lazy — no fetch (or lazy-load is defeated on the first
    // unrelated delta).
    fireDelta();
    await Promise.resolve();
    expect(getSpy).not.toHaveBeenCalled();
  });

  it("opens a document linked from a still-unread card read-only, inside a surface that names a recipient", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => ({ ok: true, text: async () => "# 設計稿" })) as unknown as typeof fetch;
    vi.spyOn(api, "getReplyCard").mockReturnValue(new Promise(() => {}));
    const outer = { recipient: { id: "m1", name: "Mira", roster: "active" as const } };
    const overlay = () => document.body.querySelector<HTMLElement>(".md-preview[role=dialog]");
    try {
      const r = render(
        <I18nProvider>
          <AttachmentModalHost>
            <AttachmentLinkCommentsContext.Provider value={outer}>
              <Markdown source="[外面.md](/api/chat/attachment/att-000000000001)" />
              <ChatReplyCard
                replyCardId="rc-1"
                fallbackSummary="見 [設計.md](/api/chat/attachment/att-000000000002)"
              />
            </AttachmentLinkCommentsContext.Provider>
          </AttachmentModalHost>
        </I18nProvider>,
      );
      fireEvent.click(r.getByRole("link", { name: "外面.md" }));
      await r.findByRole("heading", { name: "設計稿" });
      expect(within(overlay()!).getByRole("button", { name: "註解" })).toBeTruthy();
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => expect(overlay()).toBeNull());

      fireEvent.click(r.getByTestId("chat-reply-card-expand"));
      fireEvent.click(await r.findByRole("link", { name: "設計.md" }));
      await r.findByRole("heading", { name: "設計稿" });
      expect(within(overlay()!).queryByRole("button", { name: "註解" })).toBeNull();
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

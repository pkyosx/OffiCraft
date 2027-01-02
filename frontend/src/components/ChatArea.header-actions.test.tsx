// The chat header's jump buttons — 請示卡 / 任務 — beside search and gallery.
// The role definition lives on the member detail panel's role pill and the
// suggested-replies editor on the composer's chip row, not here.
//
// Locked here:
//   1. Each jump renders when wired, carrying its label, and fires its own
//      callback.
//   2. No click bubbles into the clickable header (open-detail) — the
//      gallery toggle's stopPropagation pattern, which is load-bearing because
//      the whole header is a click target.
//   3. NO prop = NO button: an outsource peer has no separable tasks, so the
//      caller does not wire the task jump and we must not advertise one.
//   4. The gallery toggle stays UNIQUELY addressable by .chat__gallery-toggle
//      — ChatArea.gallery.test.tsx reaches for it with querySelector, which
//      silently returns the FIRST match, so a new header button wearing that
//      class would hijack an unrelated suite rather than fail honestly.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, screen, act } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { zh } from "../i18n/locales/zh";
import { ChatArea } from "./ChatArea";
import { RemindersProvider, type UseReminders } from "../hooks/useReminders";
import type { Member, MemberActivity } from "../types";
import type { ChatMessage } from "../api/adapter";

let messages: ChatMessage[] = [];

vi.mock("../hooks/useChat", () => ({
  useChat: () => ({
    messages,
    peerLastReadTs: 0,
    send: vi.fn(() => Promise.resolve()),
    markRead: vi.fn(() => Promise.resolve()),
  }),
}));

vi.mock("../api", () => ({
  api: {
    listChatAttachments: vi.fn(async () => []),
    searchChat: vi.fn(async () => ({
      messages: [
        {
          id: "c-1",
          from: "m1",
          to: "owner",
          body: "deploy 完成",
          ts: 1794963900,
          attachments: [],
          replyCardId: null,
        },
      ],
      matchCount: 1,
    })),
    subscribeEvents: () => () => {},
  },
}));

function mkMember(over: Partial<Member> = {}): Member {
  return {
    id: "m1",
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
    terminalAttachCommand: "tmux -L officraft attach -t member-m1",
    refocusSince: null,
    lastOp: "",
    lastOpOk: null,
    lastOpLog: "",
    lastOpAt: null,
    unreadCount: 0,
    ...over,
  };
}

type Wiring = {
  onOpenDetail?: () => void;
  onOpenTasks?: () => void;
  onOpenReplies?: () => void;
  waitingReplyCount?: number;
  openTaskCount?: number;
  member?: Member;
  headerSub?: React.ReactNode;
};

function renderChat(w: Wiring = {}) {
  return render(
    <I18nProvider>
      <ChatArea
        member={w.member ?? mkMember()}
        onOpenDetail={w.onOpenDetail}
        onOpenTasks={w.onOpenTasks}
        onOpenReplies={w.onOpenReplies}
        waitingReplyCount={w.waitingReplyCount}
        openTaskCount={w.openTaskCount}
        headerSub={w.headerSub}
      />
    </I18nProvider>
  );
}

describe("ChatArea header jump buttons", () => {
  beforeEach(() => {
    messages = [];
    localStorage.clear();
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("a roster member's header reads 請示卡, tasks, gallery, search, with no role or suggested-replies button", () => {
    const onOpenTasks = vi.fn();
    const { getByLabelText, container } = renderChat({ onOpenTasks, onOpenReplies: vi.fn() });

    // Addressed by the LIVE aria-label — the exact string MemberCard.click and
    // OutsourcePanel assert the absence of. Same key, both directions.
    fireEvent.click(getByLabelText(zh.chat.tasksLink));
    expect(onOpenTasks).toHaveBeenCalledTimes(1);

    expect(
      [...container.querySelectorAll(".chat__header-actions button")].map((b) => b.getAttribute("aria-label")),
    ).toEqual([zh.chat.waitingRepliesLink, zh.chat.tasksLink, zh.chat.galleryLabel, zh.chat.searchOpen]);
  });

  it("the 請示卡 and task jumps are badged with their counts, named with the task count, and fire their own jumps", () => {
    const onOpenReplies = vi.fn();
    const onOpenTasks = vi.fn();
    const { getByLabelText, getByTestId, queryByTestId, rerender } = renderChat({
      onOpenReplies,
      onOpenTasks,
      waitingReplyCount: 3,
      openTaskCount: 4,
    });
    const replies = getByTestId("chat-header-replies");
    expect(replies.getAttribute("data-hint")).toBe("這位成員還沒回的請示卡");
    expect(getByTestId("chat-header-replies-badge").textContent).toBe("3");
    const tasks = getByTestId("chat-header-tasks");
    expect(tasks.getAttribute("aria-label")).toBe("查看這位成員未完成的任務 · 4 個任務");
    expect(tasks.getAttribute("data-hint")).toBe(zh.chat.tasksLink);
    expect(tasks.classList.contains("chat__header-action--badged")).toBe(true);
    expect(getByTestId("chat-header-tasks-badge").className).toBe("nav-tab__badge");
    expect(getByTestId("chat-header-tasks-badge").textContent).toBe("4");

    fireEvent.click(getByLabelText(zh.chat.waitingRepliesLink));
    expect(onOpenReplies).toHaveBeenCalledTimes(1);
    expect(onOpenTasks).not.toHaveBeenCalled();
    fireEvent.click(tasks);
    expect(onOpenTasks).toHaveBeenCalledTimes(1);

    const again = (waitingReplyCount: number, openTaskCount: number) =>
      rerender(
        <I18nProvider>
          <ChatArea
            member={mkMember()}
            onOpenReplies={onOpenReplies}
            onOpenTasks={onOpenTasks}
            waitingReplyCount={waitingReplyCount}
            openTaskCount={openTaskCount}
          />
        </I18nProvider>
      );
    again(120, 150);
    expect(getByTestId("chat-header-replies-badge").textContent).toBe("99+");
    expect(getByTestId("chat-header-tasks-badge").textContent).toBe("99+");
    again(0, 0);
    expect(queryByTestId("chat-header-replies-badge")).toBeNull();
    expect(queryByTestId("chat-header-tasks-badge")).toBeNull();
    expect(getByTestId("chat-header-tasks").getAttribute("aria-label")).toBe(zh.chat.tasksLink);
  });

  it("the reminder button is badged with the scope's reminders, sits before the task jump and opens their list, closing the gallery", () => {
    const reminder = { id: "rm-1", memberId: "m1", taskId: null, taskTitle: null, recipientId: "m1", body: "Send it", remindTs: 4102444800, createdBy: "m1", createdTs: 1 };
    const source: UseReminders = {
      reminders: [
        reminder,
        { ...reminder, id: "rm-3", memberId: null, taskId: "T-1", taskTitle: "Ship it" },
      ],
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    };
    const room = (member: Member) => (
      <I18nProvider>
        <RemindersProvider value={source}>
          <ChatArea member={member} onOpenReplies={vi.fn()} onOpenTasks={vi.fn()} />
        </RemindersProvider>
      </I18nProvider>
    );
    const { getByTestId, getByLabelText, getAllByTestId, container, queryByTestId, queryByText, rerender } = render(
      room(mkMember()),
    );
    expect(
      [...container.querySelectorAll(".chat__header-actions button")].map((b) => b.getAttribute("data-hint")),
    ).toEqual([
      zh.chat.waitingRepliesLink, zh.reminders.openLabel, zh.chat.tasksLink, zh.chat.galleryLabel, zh.chat.searchOpen,
    ]);
    expect(getByTestId("chat-header-reminders-badge").textContent).toBe("2");
    expect(getByTestId("chat-header-reminders").getAttribute("aria-label")).toBe("查看這位成員的提醒 · 共 2 個");
    fireEvent.click(getByLabelText(zh.chat.galleryLabel));
    expect(container.querySelector(".chat__gallery")).not.toBeNull();
    fireEvent.click(getByTestId("chat-header-reminders"));
    expect(container.querySelector(".chat__gallery")).toBeNull();
    expect(getAllByTestId("reminder-row")).toHaveLength(2);
    expect(queryByText("Ship it")).not.toBeNull();
    rerender(room({ ...mkMember(), kind: "outsource" }));
    expect(getAllByTestId("reminder-row")).toHaveLength(2);
    expect(queryByText("Ship it"), "an outsource member has one task, which the header names").toBeNull();
    fireEvent.click(getByLabelText(zh.reminders.close));
    expect(queryByTestId("reminder-row")).toBeNull();
  });

  it("under a runtime login warning, the header's presence line carries the exclamation whose hint shows on keyboard focus, and without one it does not", () => {
    const warned = renderChat({
      member: mkMember({
        runtimeLoginWarnings: [
          { machineId: "mac-1", machineName: "mac-1", runtime: "claude", pending: false },
        ],
      }),
    });
    const mark = warned.getByTestId("runtime-login-warning");
    expect(mark.hasAttribute("title")).toBe(false);
    fireEvent.focus(mark);
    expect(Array.from(screen.getByRole("tooltip").children).map((l) => l.textContent)).toEqual([
      "mac-1 未登入 Claude",
      "可到「監控」頁的機器資訊，在 Claude 欄按版本號 →「登入」",
    ]);
    fireEvent.blur(mark);
    expect(mark.closest(".chat__header-sub")).not.toBeNull();
    warned.unmount();

    const clean = renderChat({ member: mkMember({ runtimeLoginWarnings: [] }) });
    expect(clean.queryByTestId("runtime-login-warning")).toBeNull();
  });

  it("under only a model-call warning, the header's presence line carries the exclamation naming that reason", () => {
    const warned = renderChat({
      member: mkMember({
        runtimeLoginWarnings: [],
        modelCallWarnings: [
          {
            runtime: "claude",
            kind: "auth",
            code: "authentication_failed",
            resetsAt: null,
            sinceTs: 1_790_000_000,
            accountWide: false,
          },
        ],
      }),
    });
    const mark = warned.getByTestId("runtime-login-warning");
    fireEvent.focus(mark);
    expect(Array.from(screen.getByRole("tooltip").children).map((l) => l.textContent)).toEqual([
      "Claude 登入失效",
      "可到「監控」頁的機器資訊，在 Claude 欄按版本號 →「登入」",
    ]);
    expect(mark.closest(".chat__header-sub")).not.toBeNull();
  });

  const NOW = 1_800_000_000;
  const busy = (over: Partial<MemberActivity> = {}): MemberActivity => ({
    state: "busy",
    busySince: NOW - 180,
    subagents: [],
    waits: [],
    ...over,
  });
  const hintText = () => screen.getByRole("tooltip").textContent;
  const icon = () => screen.getByTestId("chat-header-activity");
  const glyphState = (el: HTMLElement) =>
    el.querySelector(".activity-icon__glyph")!.className.replace("activity-icon__glyph activity-icon__glyph--", "");

  it("shows the status icon right before the name, named by its state, and hovering it shows the one-sentence summary", () => {
    vi.useFakeTimers({ now: NOW * 1000 });
    renderChat({
      member: mkMember({
        activity: busy({
          subagents: [{ id: "s1", parentId: null, name: "Explore", description: "", startedTs: NOW - 60 }],
          waits: [{ kind: "schedule", description: "看 CI", nextTs: null, recurring: false }],
        }),
      }),
    });
    expect(icon().parentElement!.className).toBe("chat__header-name");
    expect(icon().nextElementSibling!.textContent).toBe("Mira");
    expect(icon().getAttribute("aria-label")).toBe("工作中，查看運行狀況");
    expect(glyphState(icon())).toBe("working");
    fireEvent.mouseEnter(icon());
    expect(hintText()).toBe(
      "主代理工作中，另有 1 個子代理工作中，正在等 1 個背景檢查或排程",
    );
  });

  it("draws the waiting and idle states with their own icon and name", () => {
    const waiting = renderChat({
      member: mkMember({
        activity: busy({
          state: "waiting",
          busySince: null,
          waits: [{ kind: "shell", description: "", nextTs: null, recurring: false }],
        }),
      }),
    });
    expect(icon().getAttribute("aria-label")).toBe("等待中，查看運行狀況");
    expect(glyphState(icon())).toBe("waiting");
    fireEvent.mouseEnter(icon());
    expect(hintText()).toBe("正在等 1 個背景檢查或排程");
    waiting.unmount();

    renderChat({ member: mkMember({ activity: busy({ state: "idle", busySince: null }) }) });
    expect(icon().getAttribute("aria-label")).toBe("閒置，查看運行狀況");
    expect(glyphState(icon())).toBe("idle");
    fireEvent.mouseEnter(icon());
    expect(hintText()).toBe("閒置");
  });

  it("renders a still unknown mark hinting 狀態未知 for an online member without activity, a still moon hinting 已停止 for a stopped one, neither opening dialog nor detail, and the role line carries no presence dot", () => {
    const onOpenDetail = vi.fn();
    const online = renderChat({ member: mkMember({ activity: null }), onOpenDetail });
    expect(screen.queryByTestId("chat-header-activity")).toBeNull();
    expect(screen.queryByTestId("chat-header-activity-offline")).toBeNull();
    const unknown = screen.getByTestId("chat-header-activity-unknown");
    expect(unknown.parentElement!.className).toBe("chat__header-name");
    expect(unknown.nextElementSibling!.textContent).toBe("Mira");
    expect(unknown.tagName).toBe("SPAN");
    expect(unknown.hasAttribute("tabindex")).toBe(false);
    expect(unknown.getAttribute("aria-hidden")).toBe("true");
    expect(unknown.querySelector(".activity-icon__glyph--unknown svg")).not.toBeNull();
    fireEvent.mouseEnter(unknown);
    expect(hintText()).toBe("狀態未知");
    fireEvent.click(unknown);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onOpenDetail).not.toHaveBeenCalled();
    expect(document.querySelector(".chat__header-sub .lifecycle-dot")).toBeNull();
    expect(document.querySelector(".chat__header-sub")!.textContent).toBe("特助");
    expect(screen.getByTestId("chat-header-presence").closest(".presence-avatar")).not.toBeNull();
    online.unmount();

    renderChat({ member: mkMember({ lifecycle: "stopped", activity: null }) });
    const moon = screen.getByTestId("chat-header-activity-offline");
    expect(moon.parentElement!.className).toBe("chat__header-name");
    expect(moon.nextElementSibling!.textContent).toBe("Mira");
    expect(moon.tagName).toBe("SPAN");
    expect(moon.hasAttribute("tabindex")).toBe(false);
    expect(moon.querySelector(".activity-icon__glyph--offline svg")).not.toBeNull();
    fireEvent.mouseEnter(moon);
    expect(hintText()).toBe("已停止");
    fireEvent.click(moon);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("puts the presence dot on the avatar corner, not on the role line, and shows the icon in an outsource chat too", () => {
    renderChat({
      member: mkMember({ activity: busy({ state: "idle", busySince: null }) }),
      headerSub: <span>T-12 · 修理電梯</span>,
    });
    const dot = screen.getByTestId("chat-header-presence");
    expect(dot.closest(".presence-avatar")!.querySelector(".avatar")).not.toBeNull();
    expect(dot.getAttribute("aria-label")).toBe("線上");
    expect(document.querySelector(".chat__header-sub .lifecycle-dot")).toBeNull();
    expect(document.querySelector(".chat__header-sub")!.textContent).toBe("T-12 · 修理電梯");
    expect(icon().getAttribute("aria-label")).toBe("閒置，查看運行狀況");
  });

  it("tapping the status icon opens the 運行狀況 dialog without opening the member detail, and Esc closes it", () => {
    vi.useFakeTimers({ now: NOW * 1000 });
    const onOpenDetail = vi.fn();
    renderChat({
      member: mkMember({
        activity: busy({
          subagents: [{ id: "s1", parentId: null, name: "Explore", description: "查 CI 結果", startedTs: NOW - 45 }],
        }),
      }),
      onOpenDetail,
    });
    const word = icon();
    fireEvent.keyDown(word, { key: "Enter" });
    fireEvent.click(word);
    expect(onOpenDetail).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Mira · 運行狀況" });
    expect(dialog.querySelector(".activity-dialog__head > .mp-activity__state-icon")!.getAttribute("aria-label")).toBe("工作中");
    expect(dialog.querySelector(".mp-activity__head")).toBeNull();
    expect(dialog.querySelector(".mp-activity__summary")).toBeNull();
    expect(Array.from(dialog.querySelectorAll(".mp-activity__row")).map((r) => r.textContent)).toEqual([
      "主代理已 3 分鐘",
      "查 CI 結果Explore45 秒",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "關閉" }));
    expect(onOpenDetail).not.toHaveBeenCalled();
    fireEvent.click(word);
    act(() => {
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(word);
    expect(onOpenDetail).not.toHaveBeenCalled();
  });

  it("keeps the hover hint free of elapsed time while the chat stays open", () => {
    vi.useFakeTimers({ now: NOW * 1000 });
    renderChat({ member: mkMember({ activity: busy({ busySince: NOW - 50 }) }) });
    const word = screen.getByTestId("chat-header-activity");
    fireEvent.mouseEnter(word);
    expect(hintText()).toBe("主代理工作中");
    act(() => {
      vi.advanceTimersByTime(75_000);
    });
    expect(hintText()).toBe("主代理工作中");
  });

  it("neither click bubbles into the clickable header (open detail)", () => {
    const onOpenDetail = vi.fn();
    const { getByLabelText } = renderChat({
      onOpenDetail,
      onOpenTasks: vi.fn(),
      onOpenReplies: vi.fn(),
    });

    fireEvent.click(getByLabelText(zh.chat.waitingRepliesLink));
    expect(onOpenDetail).not.toHaveBeenCalled();
    fireEvent.click(getByLabelText(zh.chat.tasksLink));
    expect(onOpenDetail).not.toHaveBeenCalled();

    // Positive control: the header IS live — without it the two negatives above
    // would pass on a header that simply never opens detail at all.
    fireEvent.click(document.querySelector(".chat__header")!);
    expect(onOpenDetail).toHaveBeenCalledTimes(1);
  });

  it("Enter on any header button stays with that button; on the header itself it opens detail", () => {
    const onOpenDetail = vi.fn();
    const reminders = { reminders: [], create: vi.fn(), update: vi.fn(), remove: vi.fn() };
    const { container } = render(
      <I18nProvider>
        <RemindersProvider value={reminders}>
          <ChatArea
            member={mkMember()}
            onOpenDetail={onOpenDetail}
            onOpenTasks={vi.fn()}
            onOpenReplies={vi.fn()}
          />
        </RemindersProvider>
      </I18nProvider>,
    );
    const buttons = [...container.querySelectorAll(".chat__header-actions button")];
    expect(buttons).toHaveLength(5);
    for (const button of buttons) fireEvent.keyDown(button, { key: "Enter" });
    expect(onOpenDetail).toHaveBeenCalledTimes(0);

    fireEvent.keyDown(container.querySelector(".chat__header")!, { key: "Enter" });
    expect(onOpenDetail).toHaveBeenCalledTimes(1);
  });

  it("no prop = no button (the outsource peer's header)", () => {
    // The outsource case as ChatArea sees it: the caller (OfficePage) does not
    // wire the task jump, because an outsource peer's tasks all collapse to the
    // single "outsource" executor key. An absent prop must render nothing
    // rather than a dead control.
    const { queryByLabelText, container } = renderChat({ onOpenReplies: vi.fn() });
    expect(queryByLabelText(zh.chat.tasksLink)).toBeNull();
    expect(
      [...container.querySelectorAll(".chat__header-actions button")].map((b) => b.getAttribute("aria-label")),
    ).toEqual([zh.chat.waitingRepliesLink, zh.chat.galleryLabel, zh.chat.searchOpen]);
    // Positive control: this render DOES produce a header with its gallery
    // toggle — so the null above means "this button is absent", not
    // "nothing rendered / the label is a typo nothing ever matches".
    expect(document.querySelector(".chat__gallery-toggle")).not.toBeNull();
    expect(queryByLabelText(zh.chat.galleryLabel)).not.toBeNull();
  });

  it("the gallery toggle stays the ONLY .chat__gallery-toggle in the header", () => {
    // ChatArea.gallery.test.tsx does container.querySelector(".chat__gallery-
    // toggle") — first match wins, silently. If a T-dfae button ever wore that
    // class, that suite would drive THIS button while still passing green.
    const { container } = renderChat({
      onOpenTasks: vi.fn(),
      onOpenReplies: vi.fn(),
    });
    expect(container.querySelectorAll(".chat__gallery-toggle")).toHaveLength(1);
    // …and it is the gallery's own, not one of ours.
    expect(
      container
        .querySelector(".chat__gallery-toggle")!
        .getAttribute("aria-label")
    ).toBe(zh.chat.galleryLabel);
    // Positive control on the counting itself: the two jump buttons DO exist in
    // this render, under their own class — so the "1" above is a real
    // separation, not an empty header.
    expect(container.querySelectorAll(".chat__header-action")).toHaveLength(2);
  });

  it("the search toggle ends the header actions and turns search mode on and off — a search row under the header with its input focused — without opening the member detail", () => {
    const onOpenDetail = vi.fn();
    const { container, getByLabelText } = renderChat({ onOpenDetail });
    const toggle = getByLabelText(zh.chat.searchOpen);
    expect(toggle.getAttribute("data-hint")).toBe("搜尋這段對話");
    expect(container.querySelector(".chat__header-actions")!.lastElementChild).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const row = container.querySelector(".chat__header")!.nextElementSibling!;
    expect(row.className).toBe("chat-search__bar");
    expect(document.activeElement).toBe(row.querySelector(".chat-search__input"));
    expect(
      Array.from(row.querySelectorAll("button")).map((b) => b.getAttribute("aria-label")),
    ).toEqual([zh.chat.searchList, zh.chat.searchExit]);
    expect(onOpenDetail).not.toHaveBeenCalled();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector(".chat-search__bar")).toBeNull();
  });

  it("opening the results list closes the gallery, and opening the gallery closes the results list", () => {
    const { container, getByLabelText } = renderChat();
    fireEvent.click(getByLabelText(zh.chat.searchOpen));
    fireEvent.click(getByLabelText(zh.chat.galleryLabel));
    expect(container.querySelector(".chat__gallery")).not.toBeNull();

    fireEvent.click(getByLabelText(zh.chat.searchList));
    expect(container.querySelector(".chat-search__panel")).not.toBeNull();
    expect(container.querySelector(".chat__gallery")).toBeNull();

    fireEvent.click(getByLabelText(zh.chat.galleryLabel));
    expect(container.querySelector(".chat__gallery")).not.toBeNull();
    expect(container.querySelector(".chat-search__panel")).toBeNull();
    expect(getByLabelText(zh.chat.searchList).getAttribute("aria-expanded")).toBe("false");
  });

  async function searchDeploy(container: HTMLElement) {
    const input = container.querySelector<HTMLInputElement>(".chat-search__input")!;
    fireEvent.change(input, { target: { value: "deploy" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
  }

  it("closing and reopening the results list within search mode keeps the results; X ends search mode and reopening starts empty", async () => {
    const { container, getByLabelText } = renderChat();
    fireEvent.click(getByLabelText(zh.chat.searchOpen));
    await searchDeploy(container);
    fireEvent.click(getByLabelText(zh.chat.searchList));
    expect(container.querySelector(".chat-search__snippet")?.textContent).toBe("deploy 完成");

    fireEvent.click(getByLabelText(zh.chat.searchClose));
    expect(container.querySelector(".chat-search__panel")).toBeNull();
    fireEvent.click(getByLabelText(zh.chat.searchList));
    expect(container.querySelector(".chat-search__snippet")?.textContent).toBe("deploy 完成");
    expect(container.querySelector(".chat-search__status")?.textContent).toBe("1/1");

    fireEvent.click(getByLabelText(zh.chat.searchExit));
    expect(container.querySelector(".chat-search__bar")).toBeNull();
    expect(container.querySelector(".chat-search__panel")).toBeNull();

    fireEvent.click(getByLabelText(zh.chat.searchOpen));
    expect(container.querySelector<HTMLInputElement>(".chat-search__input")!.value).toBe("");
    expect(container.querySelector(".chat-search__status")).toBeNull();
    fireEvent.click(getByLabelText(zh.chat.searchList));
    expect(container.querySelector(".chat-search__item")).toBeNull();
  });

  it.each([
    ["wide", "the side panel, and picking a result keeps it open", false, true],
    [
      "phone-width",
      "a bottom sheet that takes focus; picking a result, 完成, the backdrop or Esc closes it, hands focus back to the list button and keeps the search",
      true,
      false,
    ],
  ])("on a %s layout, the results list is %s", async (_w, _what, phone, staysOpen) => {
    const saved = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: phone && query === "(max-width: 720px)",
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    try {
      const { container, getByLabelText } = renderChat();
      fireEvent.click(getByLabelText(zh.chat.searchOpen));
      await searchDeploy(container);
      fireEvent.click(getByLabelText(zh.chat.searchList));
      const list = screen.getByRole("dialog", { name: zh.chat.searchResultsTitle });
      expect(list.className).toBe(phone ? "chat-search__sheet" : "chat-search__panel");
      expect(container.contains(list)).toBe(!phone);
      fireEvent.click(list.querySelector(".chat-search__item")!);
      expect(screen.queryByRole("dialog", { name: zh.chat.searchResultsTitle }) !== null).toBe(
        staysOpen,
      );
      if (phone) {
        const toggle = getByLabelText(zh.chat.searchList);
        const closers = [
          () => {},
          () => fireEvent.click(screen.getByRole("button", { name: zh.office.groups.done })),
          () => fireEvent.click(screen.getByTestId("chat-search-sheet-backdrop")),
          () => fireEvent.keyDown(window, { key: "Escape" }),
        ];
        for (const [i, close] of closers.entries()) {
          if (i > 0) {
            fireEvent.click(toggle);
            const sheet = screen.getByRole("dialog", { name: zh.chat.searchResultsTitle });
            expect(sheet.contains(document.activeElement)).toBe(true);
            close();
          }
          expect(screen.queryByRole("dialog", { name: zh.chat.searchResultsTitle })).toBeNull();
          expect(document.activeElement).toBe(toggle);
          expect(container.querySelector<HTMLInputElement>(".chat-search__input")!.value).toBe(
            "deploy",
          );
          expect(container.querySelector(".chat-search__status")?.textContent).toBe("1/1");
        }
      }
    } finally {
      window.matchMedia = saved;
    }
  });

  it("a LONG member name never wraps the header into a second line", () => {
    // The 390px squeeze (see office.css .chat__header-name > span). The text
    // column drops to ~142px once the two buttons land; 「Eva Symphony Inbox」
    // overflows it. Ellipsis keeps that overflow HORIZONTAL — a wrapped header
    // would grow past .chat__gallery's hardcoded top:64px and tear the panel
    // off. jsdom computes no layout, so this asserts the RULE is applied to the
    // name span, which is the thing layout depends on.
    const { container } = renderChat({
      member: mkMember({ name: "Eva Symphony Inbox" }),
      onOpenTasks: vi.fn(),
      onOpenReplies: vi.fn(),
    });
    const nameSpan = container.querySelector(".chat__header-name > span:last-child")!;
    expect(nameSpan.textContent).toBe("Eva Symphony Inbox");
    // The real geometric proof is the Playwright measurement (header height +
    // gallery top at 390px) — this only pins the DOM shape the CSS rule
    // selects, so a refactor that drops the <span> wrapper reddens here.
    expect(nameSpan.tagName).toBe("SPAN");
  });
});

// An external card reads and acts the same on the three surfaces that show one.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRef, useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { ChatMessagePressMenu, pressedReplyCard, type PressMenuItem } from "./ChatMessagePressMenu";
import { ChatReplyCard } from "./ChatReplyCard";
import { TaskReplyCard } from "./TaskReplyCard";
import { RepliesPage } from "./RepliesPage";
import { ReplyCardsProvider } from "../hooks/useReplyCards";
import { __injectMockReplyCard, __resetMock, __setMockExternalBaseUrl, mockApi } from "../api/mock";
import type { ReplyCard } from "../api/adapter";
import { ApiError } from "../api/errors";
import {
  getChatDraft,
  hasAnyChatDraft,
  replyCardExternalTextDraftKey,
  resetChatDrafts,
  saveChatDraftText,
} from "../lib/chatDraftStore";
import { selectRepliesTab } from "../test/tasksFilter";
import { CircleCheckIcon, UserIcon } from "./icons";

const CARD_ID = "rc-aaaaaaaaaaaa";
const LINK = "https://station.example/ask#tok";
const TITLE = "要不要保留欄位？";
const now = () => Date.now() / 1000;
const SHARE_ARROW = "M11.1 8.6V3.3L21.5 12L11.1 20.7V15.3C6.6 15.3 3.6 16.4 2.4 19.7C2.6 13.1 4.5 8.6 11.1 8.6Z";
const GLOBE =
  '<circle cx="12" cy="12" r="9"></circle><path d="M3 12h18"></path><path d="M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18Z"></path>';
const STRUCK_SHARE_ARROW = [
  "M8.8 8.8C9.5 8.7 10.3 8.6 11.1 8.6V3.3L21.5 12L16.3 16.3",
  "M13.9 18.3L11.1 20.7V15.3C6.6 15.3 3.6 16.4 2.4 19.7C2.5 15.3 3.4 11.9 5.9 10.1",
  "M3 3l18 18",
];
const ASKED = {
  message: "麻煩你了\n**週五前**",
  externalNote: "請 Amy 回覆，在 [討論串](https://slack.example/x)",
  answeredTs: null,
  link: LINK,
};
const words = (over: object = {}) => ({ optionIdxs: [1], text: "", secretProvided: false, ...over });

function inject(over: Partial<ReplyCard> = {}) {
  __injectMockReplyCard({
    id: CARD_ID,
    from: "mira",
    kind: "decision",
    summary: TITLE,
    body: "背景",
    options: [
      { text: "保留欄位", aiPick: true },
      { text: "拿掉欄位", aiPick: false },
    ],
    selectMode: "single",
    status: "waiting",
    attachments: [],
    createdTs: now() - 600,
    answeredTs: null,
    chatMessageId: "msg-1",
    answer: null,
    ...over,
  });
}
const injectAsked = () => inject({ external: ASKED });
const injectReview = (over: Partial<ReplyCard> = {}) =>
  inject({ external: { ...ASKED, answeredTs: now() - 60 }, externalAnswer: words(), ...over });
const injectConfirmed = (over: Partial<ReplyCard> = {}) =>
  injectReview({ status: "answered", answeredTs: now() - 30, ...over });
const SECRET = {
  kind: "secret",
  options: [],
  secret: { state: "waiting", providedTs: null, retrievedTs: null, expiresTs: null },
  externalAnswer: words({ optionIdxs: null, secretProvided: true }),
} as const satisfies Partial<ReplyCard>;

const page = (node: React.ReactNode) =>
  render(
    <I18nProvider>
      <ReplyCardsProvider>{node}</ReplyCardsProvider>
    </I18nProvider>,
  );

/** The room's half of a chat card's menu: ChatArea reads the same ref. */
function ChatRoom({ status }: { status: ReplyCard["status"] }) {
  const items = useRef(new Map<string, PressMenuItem[]>());
  // Counted, so that holding the card again reads the items it has by then.
  const [holds, setHolds] = useState(0);
  const openMenu = () => setHolds((n) => n + 1);
  return (
    <>
      <ChatReplyCard
        replyCardId={CARD_ID}
        fallbackSummary={TITLE}
        initialStatus={status}
        pressItemsRef={items}
        openPressMenu={openMenu}
      />
      <button type="button" data-testid="hold-chat-card" onClick={openMenu} />
      {holds > 0 && <ChatMessagePressMenu items={items.current.get(CARD_ID) ?? []} onClose={() => setHolds(0)} />}
    </>
  );
}

type Tab = "waiting" | "external" | "answered";
/** A finger held on the card. */
async function holdCard(el: Element) {
  const press = (type: string) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 10, clientY: 10 });
    Object.defineProperty(e, "pointerType", { value: "touch" });
    act(() => void el.dispatchEvent(e));
  };
  press("pointerdown");
  await act(() => new Promise((done) => setTimeout(done, 520)));
  press("pointerup");
}
const cardEl = () => document.querySelector<HTMLElement>(`[data-reply-card-id="${CARD_ID}"]`)!;

/** The status icon's name, which is its tooltip too, and whether it has the globe. */
const iconOf = (card: HTMLElement) => {
  const icon = within(card).getByTestId("reply-status-icon");
  expect(icon.title).toBe(icon.getAttribute("aria-label"));
  const badge = within(icon).queryByTestId("external-badge");
  if (badge) expect(badge.innerHTML).toBe(GLOBE);
  return `${icon.title}${badge ? " + globe" : ""}`;
};
/** What the card's box is coloured as. */
const kindOf = (card: HTMLElement) => (card.classList.contains("reply-card--external") ? "external" : "ordinary");

interface Surface {
  name: string;
  open: (tab: Tab) => Promise<HTMLElement>;
  hold: () => Promise<void>;
  /** What this surface offers around the shared actions. */
  menu: (own: string[]) => string[];
}
const surfaces: Surface[] = [
  {
    name: "chat",
    open: async (tab) => {
      page(<ChatRoom status={tab === "answered" ? "answered" : "waiting"} />);
      fireEvent.click(screen.getByTestId("chat-reply-card-expand"));
      await screen.findByText("背景");
      return cardEl();
    },
    hold: async () => void fireEvent.click(screen.getByTestId("hold-chat-card")),
    menu: (own) => own,
  },
  {
    name: "task",
    open: async (tab) => {
      page(<TaskReplyCard replyCardId={CARD_ID} initialStatus={tab === "answered" ? "answered" : "waiting"} />);
      if (tab === "answered") fireEvent.click(screen.getByTestId("task-reply-card-expand"));
      else {
        await screen.findByText(TITLE);
        fireEvent.click(cardEl());
      }
      await screen.findByText("背景");
      return cardEl();
    },
    hold: () => holdCard(cardEl().querySelector(".reply-card__summary")!),
    menu: (own) => {
      const at = own.indexOf("作廢");
      return [...own.slice(0, at), "跳到原訊息", ...own.slice(at), "複製整張卡片內容"];
    },
  },
  {
    name: "replies page",
    open: async (tab) => {
      page(<RepliesPage />);
      await selectRepliesTab(tab);
      await waitFor(() => expect(cardEl()).not.toBeNull());
      fireEvent.click(cardEl());
      await screen.findByText("背景");
      return cardEl();
    },
    hold: () => holdCard(cardEl().querySelector(".reply-card__summary")!),
    menu: (own) => {
      const at = own.indexOf("作廢");
      const waiting = document.querySelector('[data-testid="snooze-card"]') !== null;
      return [
        ...own.slice(0, at),
        "跳到原訊息",
        ...(waiting ? ["延後"] : []),
        ...own.slice(at),
        "複製整張卡片內容",
        "選取文字",
      ];
    },
  },
];

const menuLabels = () => [...document.querySelectorAll("[role='menuitem']")].map((el) => el.textContent);
const headLabels = (card: HTMLElement) =>
  [...card.querySelectorAll(".reply-card__actions button")].map((b) => b.getAttribute("aria-label"));
function choose(label: string) {
  const item = [...document.querySelectorAll("[role='menuitem']")].find((el) => el.textContent === label)!;
  act(() => void item.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })));
  fireEvent.click(item, { detail: 1 });
}
const button = (name: string) => within(cardEl()).getByRole<HTMLButtonElement>("button", { name });
const strokesOf = (name: string) =>
  [...button(name).querySelectorAll("svg path")].map((path) => path.getAttribute("d"));
/** A click on an empty part of the open card. */
const fold = () => fireEvent.click(cardEl());
const unfold = () => fireEvent.click(screen.queryByTestId("chat-reply-card-expand") ?? screen.queryByTestId("task-reply-card-expand") ?? cardEl());
const textBox = (name: string) => screen.getByRole<HTMLTextAreaElement>("textbox", { name });
const answerText = () => screen.getByTestId("external-answer").textContent;
const stored = () => mockApi.getReplyCard(CARD_ID);

let clipboard: string[];
beforeEach(() => {
  __resetMock();
  resetChatDrafts();
  localStorage.clear();
  window.location.hash = "";
  clipboard = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void clipboard.push(text) },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(surfaces)("$name", ({ name, open, hold, menu }) => {
  // The head's buttons and the menu a touch-only screen has in their place are
  // the same list, so neither can lose an action the other has.
  it.each([
    ["an ordinary card", () => inject(), "waiting", ["分享", "作廢"]],
    ["one waiting for someone outside", injectAsked, "external", ["複製外部連結", "取消分享", "作廢"]],
    ["one they answered", () => injectReview(), "waiting", ["複製外部連結", "取消分享", "作廢"]],
    ["one confirmed", () => injectConfirmed(), "answered", ["複製外部連結", "作廢"]],
  ] as const)("%s offers its actions in the approved order, on the head and in the long-press menu", async (_, seed, tab, own) => {
    seed();
    const card = await open(tab);
    await waitFor(() => expect(headLabels(card).length).toBeGreaterThan(0));
    const want = menu([...own]);
    expect(headLabels(card)).toEqual(want.filter((label) => label !== "選取文字"));
    await hold();
    expect(menuLabels()).toEqual(want);
  });

  it("分享 from the menu asks for the two texts in a sheet, then the menu is back with the link to copy and 取消分享", async () => {
    inject();
    await open("waiting");
    await hold();
    choose("分享");
    const sheet = await screen.findByTestId(`make-external-menu-${CARD_ID}`);
    expect(sheet.getAttribute("aria-modal")).toBe("true");
    expect(within(sheet).getByText("分享給外部的人")).toBeTruthy();
    expect(within(sheet).getByText("選填，對方看得到")).toBeTruthy();
    expect(within(sheet).getByText("選填，只有你和成員看得到")).toBeTruthy();
    fireEvent.change(within(sheet).getByRole("textbox", { name: "給對方的話" }), {
      target: { value: " 我是 Eva\n謝謝 " },
    });
    fireEvent.change(within(sheet).getByRole("textbox", { name: "外部備註" }), {
      target: { value: " 請 Amy 回覆 " },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "分享" }), { detail: 0 });
    await waitFor(() => expect(menuLabels()).toEqual(menu(["複製外部連結", "取消分享", "作廢"])));
    expect(screen.queryByTestId(`make-external-menu-${CARD_ID}`)).toBeNull();
    expect(screen.getByTestId("external-message").textContent).toBe("給對方的話我是 Eva\n謝謝");
    expect(screen.getByTestId("external-note").textContent).toBe("外部備註請 Amy 回覆");
    expect(iconOf(cardEl())).toBe("外部請示卡 · 待外部回覆 + globe");
    const { external } = await stored();
    choose("複製外部連結");
    await waitFor(() => expect(clipboard).toEqual([external!.link]));
  });

  it("分享 from its button leaves the copy and 取消分享 buttons in its place, each with the share arrow, struck through on 取消分享", async () => {
    inject();
    const card = await open("waiting");
    expect(strokesOf("分享")).toEqual([SHARE_ARROW]);
    fireEvent.click(button("分享"));
    fireEvent.click(screen.getByTestId("external-texts-apply"));
    await waitFor(() => expect(headLabels(card).slice(0, 2)).toEqual(["複製外部連結", "取消分享"]));
    expect(strokesOf("複製外部連結")).toEqual([SHARE_ARROW]);
    expect(strokesOf("取消分享")).toEqual(STRUCK_SHARE_ARROW);
    expect(menuLabels()).toEqual([]);
    fireEvent.click(button("複製外部連結"));
    const { external } = await stored();
    await waitFor(() => expect(clipboard).toEqual([external!.link]));
  });

  it("says to use the public address when the station has none, and keeps what was typed", async () => {
    __setMockExternalBaseUrl(null);
    inject();
    await open("waiting");
    fireEvent.click(screen.getByTestId("make-external-card"));
    fireEvent.change(textBox("給對方的話"), { target: { value: "麻煩你了" } });
    fireEvent.click(screen.getByTestId("external-texts-apply"));
    expect((await screen.findByTestId("external-texts-error")).textContent).toBe(
      "站台還沒有別人打得開的網址。請改用對外的 https 網址打開主控台，再分享。",
    );
    expect(textBox("給對方的話").value).toBe("麻煩你了");
  });

  it.each([
    ["asked", () => injectAsked(), "external", "外部請示卡 · 待外部回覆 + globe", "external"],
    ["answered by them", () => injectReview(), "waiting", "外部請示卡 · 待我審核 + globe", "external"],
    ["settled", () => injectConfirmed(), "answered", "外部請示卡 · 已回覆 + globe", "external"],
    ["ordinary", () => inject(), "waiting", "待我回覆", "ordinary"],
  ] as const)("an external card has an ordinary first line with a globe on its status icon, and a box of its own kind: %s", async (_, put, tab, icon, kind) => {
    put();
    const card = await open(tab);
    await waitFor(() => expect(iconOf(card)).toBe(icon));
    expect(kindOf(card)).toBe(kind);
    const head = card.querySelector(".reply-card__head")!;
    expect([...head.children].map((el) => (el as HTMLElement).dataset.testid ?? el.className)).toEqual([
      "reply-status-icon",
      "reply-card-id",
      "reply-card__head-end",
    ]);
  });

  it("a text longer than three lines opens with 展開全文, which leaves the card open; one that fits has none", async () => {
    // jsdom lays nothing out: only the message is taller than its box.
    const only = (px: number) =>
      function (this: HTMLElement) {
        return this.dataset.testid === "external-message-text-body" ? px : 0;
      };
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(only(90));
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(only(60));
    injectAsked();
    await open("external");
    expect(screen.queryByTestId("external-note-text-toggle")).toBeNull();
    fireEvent.click(button("展開全文"));
    expect(button("收起").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("背景")).toBeTruthy();
  });

  it("shows the message as plain text and the external note with links to click", async () => {
    injectAsked();
    await open("external");
    const message = screen.getByTestId("external-message");
    expect(message.textContent).toBe("給對方的話麻煩你了\n**週五前**");
    expect(message.querySelector("strong")).toBeNull();
    const note = screen.getByTestId("external-note");
    expect(note.textContent).toBe("外部備註請 Amy 回覆，在 討論串");
    expect(note.querySelector("a")!.getAttribute("href")).toBe("https://slack.example/x");
  });

  it("draws the two texts above the card's other rows, on an open card only", async () => {
    injectConfirmed({
      task: { id: "T-9", typeKey: "", title: "籌備", priority: "mid", dueTs: null, dueSoonLeadMinutes: null },
    });
    const card = await open("answered");
    const others = name === "task" ? ["處理時間"] : ["相關任務", "處理時間"]; // a task's own card names no task
    const [tiles, ...rows] = card.querySelector(".card-meta")!.children;
    expect([...tiles.children].map((el) => (el as HTMLElement).dataset.testid)).toEqual(["external-message", "external-note"]);
    expect(rows.map((row) => row.querySelector(".card-meta__label")!.textContent)).toEqual(others);
    fold();
    expect(screen.queryByText("背景")).toBeNull();
    expect(screen.queryByTestId("external-message")).toBeNull();
    expect(screen.queryByTestId("external-note")).toBeNull();
  });

  it("while it waits each text can change on its own, in its own tile; an empty one says so and can be filled in", async () => {
    injectAsked();
    await open("external");
    fireEvent.click(button("修改給對方的話"));
    const tile = screen.getByTestId("external-message");
    expect(within(tile).getByRole<HTMLTextAreaElement>("textbox", { name: "給對方的話" }).value).toBe(ASKED.message);
    expect(document.activeElement).toBe(textBox("給對方的話"));
    fireEvent.change(textBox("給對方的話"), { target: { value: "" } });
    fireEvent.click(within(tile).getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(screen.getByTestId("external-message").textContent).toBe("給對方的話還沒填"));
    expect((await stored()).external).toMatchObject({ message: "", externalNote: ASKED.externalNote });
    expect(document.activeElement).toBe(button("加上給對方的話"));
    fireEvent.click(button("加上給對方的話"));
    fireEvent.change(textBox("給對方的話"), { target: { value: "拜託" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(screen.getByTestId("external-message").textContent).toBe("給對方的話拜託"));
  });

  it.each([
    ["取消", () => fireEvent.click(screen.getByRole("button", { name: "取消" }))],
    ["Esc", () => expect(fireEvent.keyDown(textBox("外部備註"), { key: "Escape" }), "spent on the box").toBe(false)],
  ])("%s leaves a text as it was", async (_, cancel) => {
    injectAsked();
    await open("external");
    fireEvent.click(button("修改外部備註"));
    fireEvent.change(textBox("外部備註"), { target: { value: "寫錯了" } });
    cancel();
    expect(screen.getByTestId("external-note").textContent).toBe("外部備註請 Amy 回覆，在 討論串");
    expect(document.activeElement).toBe(button("修改外部備註"));
    fireEvent.click(button("修改外部備註"));
    expect(textBox("外部備註").value).toBe(ASKED.externalNote);
    expect((await stored()).external!.externalNote).toBe(ASKED.externalNote);
  });

  it("a text being typed is still there after the card is folded and opened again", async () => {
    injectAsked();
    await open("external");
    fireEvent.click(button("修改給對方的話"));
    fireEvent.change(textBox("給對方的話"), { target: { value: "寫到一半" } });
    fold();
    expect(screen.queryByRole("textbox", { name: "給對方的話" })).toBeNull();
    unfold();
    await waitFor(() => expect(textBox("給對方的話").value).toBe("寫到一半"));
    expect(document.activeElement, "a phone's keyboard stays down").not.toBe(textBox("給對方的話"));
    fireEvent.click(screen.getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(screen.getByTestId("external-message").textContent).toBe("給對方的話寫到一半"));
    expect(hasAnyChatDraft(), "nothing is left to save").toBe(false);
  });

  it("a click or a held finger beside the box being typed in leaves the card open and brings no menu", async () => {
    injectAsked();
    await open("external");
    fireEvent.click(button("修改給對方的話"));
    const tile = screen.getByTestId("external-message");
    const beside = [tile, tile.querySelector("label")!, within(tile).getByText("選填，對方看得到")];
    for (const el of beside) {
      fireEvent.click(el);
      expect(textBox("給對方的話")).toBeTruthy();
      expect(pressedReplyCard(el)).toBeNull();
    }
  });

  it.each([
    ["isComposing", { isComposing: true }],
    ["keyCode 229, as Safari sends it", { keyCode: 229 }],
  ])("an Esc that ends an input method's candidate list keeps what was typed (%s)", async (_, ime) => {
    injectAsked();
    await open("external");
    fireEvent.click(button("修改外部備註"));
    fireEvent.change(textBox("外部備註"), { target: { value: "寫到一半" } });
    fireEvent.keyDown(textBox("外部備註"), { key: "Escape", ...ime });
    expect(textBox("外部備註").value).toBe("寫到一半");
  });

  it("a text saved twice at once is sent once, and cannot change on its way", async () => {
    injectAsked();
    await open("external");
    const send = vi.spyOn(mockApi, "updateReplyCardExternal");
    fireEvent.click(button("修改給對方的話"));
    fireEvent.change(textBox("給對方的話"), { target: { value: "拜託" } });
    const form = textBox("給對方的話").closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    fireEvent.keyDown(textBox("給對方的話"), { key: "Escape" });
    expect(textBox("給對方的話").readOnly).toBe(true);
    await waitFor(() => expect(screen.getByTestId("external-message").textContent).toBe("給對方的話拜託"));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("a text saved on a card that changed meanwhile closes its box and drops it", async () => {
    injectAsked();
    await open("external");
    vi.spyOn(mockApi, "updateReplyCardExternal").mockRejectedValue(new ApiError("http 409", 409, "conflict", ""));
    fireEvent.click(button("修改外部備註"));
    fireEvent.change(textBox("外部備註"), { target: { value: "晚了" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "外部備註" })).toBeNull());
    expect(hasAnyChatDraft()).toBe(false);
  });

  it("what was being typed goes with 取消分享: shared again, the card has its new texts", async () => {
    injectAsked();
    await open("external");
    fireEvent.click(button("修改給對方的話"));
    fireEvent.change(textBox("給對方的話"), { target: { value: "舊草稿" } });
    fireEvent.click(button("取消分享"));
    fireEvent.click(screen.getByTestId("turn-back-confirm-btn"));
    await waitFor(() => expect(hasAnyChatDraft()).toBe(false));
    await act(async () => void (await mockApi.makeReplyCardExternal(CARD_ID, { message: "新的話" })));
    await waitFor(() => expect(screen.getByTestId("external-message").textContent).toBe("給對方的話新的話"));
  });

  it("a message being typed goes when the card is answered; a note being typed stays, as it can still be saved", async () => {
    inject({ external: { ...ASKED, message: "" } });
    await open("external");
    fireEvent.click(button("加上給對方的話"));
    fireEvent.change(textBox("給對方的話"), { target: { value: "寫到一半" } });
    fireEvent.click(button("修改外部備註"));
    fireEvent.change(textBox("外部備註"), { target: { value: "備註寫到一半" } });
    fireEvent.click(screen.getAllByTestId("reply-option")[0]);
    await waitFor(() => expect(getChatDraft(replyCardExternalTextDraftKey(CARD_ID, "message"))).toBeUndefined());
    expect(getChatDraft(replyCardExternalTextDraftKey(CARD_ID, "externalNote"))?.text).toBe("備註寫到一半");
  });

  it("a text that could not be saved stays in its box, with the reason", async () => {
    injectAsked();
    await open("external");
    vi.spyOn(mockApi, "updateReplyCardExternal").mockRejectedValue(new TypeError("offline"));
    fireEvent.click(button("修改外部備註"));
    fireEvent.change(textBox("外部備註"), { target: { value: "已發到 Slack" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存" }));
    expect((await screen.findByTestId("external-texts-error")).textContent).toBe("儲存失敗，請稍後重試");
    expect(textBox("外部備註").value).toBe("已發到 Slack");
    expect(textBox("外部備註").readOnly).toBe(false);
  });

  it("under review both texts can change", async () => {
    injectReview();
    await open("waiting");
    fireEvent.click(button("修改給對方的話"));
    fireEvent.change(textBox("給對方的話"), { target: { value: "謝謝，收到了" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(screen.getByTestId("external-message").textContent).toBe("給對方的話謝謝，收到了"));
    fireEvent.click(button("修改外部備註"));
    fireEvent.change(textBox("外部備註"), { target: { value: "已收到" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(screen.getByTestId("external-note").textContent).toBe("外部備註已收到"));
    expect(await stored()).toMatchObject({
      status: "waiting",
      external: { message: "謝謝，收到了", externalNote: "已收到" },
    });
  });

  it("under review an empty message can still be added", async () => {
    injectReview({ external: { ...ASKED, message: "", externalNote: "", answeredTs: now() - 60 } });
    await open("waiting");
    fireEvent.click(button("加上給對方的話"));
    fireEvent.change(textBox("給對方的話"), { target: { value: "謝謝" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(screen.getByTestId("external-message").textContent).toBe("給對方的話謝謝"));
  });

  it.each([
    ["answered", () => injectConfirmed()],
    ["expired", () => inject({ external: { ...ASKED, link: null }, status: "expired", expiredTs: now() - 30 })],
  ])("once the card is %s the message is fixed, and the external note can still change", async (_, put) => {
    put();
    await open("answered");
    expect(screen.getByTestId("external-message").querySelector("button")).toBeNull();
    fireEvent.click(button("修改外部備註"));
    fireEvent.change(textBox("外部備註"), { target: { value: "已結案" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(screen.getByTestId("external-note").textContent).toBe("外部備註已結案"));
    await expect(mockApi.updateReplyCardExternal((await stored()).id, { message: "晚了" })).rejects.toMatchObject({
      status: 409,
    });
  });

  it("once the card is settled a message nobody wrote is not drawn, and an empty note can still be filled in", async () => {
    injectConfirmed({ external: { ...ASKED, message: "", externalNote: "", answeredTs: now() - 60 } });
    await open("answered");
    expect(screen.queryByTestId("external-message")).toBeNull();
    expect(screen.getByTestId("external-note").textContent).toBe("外部備註還沒填");
    expect(button("加上外部備註")).toBeTruthy();
  });

  it("while it waits the owner can answer himself", async () => {
    injectAsked();
    await open("external");
    fireEvent.click(screen.getAllByTestId("reply-option")[0]);
    await waitFor(async () => expect((await stored()).answer?.optionIdxs).toEqual([0]));
    expect((await stored()).externalAnswer ?? null).toBeNull();
  });

  it("取消分享 asks first, then the card is an ordinary one again", async () => {
    injectAsked();
    await open("external");
    fireEvent.click(button("取消分享"));
    const modal = screen.getByTestId("turn-back-confirm");
    expect(modal.textContent).toBe(`取消分享「${TITLE}」？對外連結和附件會立刻失效，卡片變回一般請示卡。繼續分享取消分享`);
    expect((await stored()).external).not.toBeNull();
    fireEvent.click(screen.getByTestId("turn-back-confirm-btn"));
    await waitFor(() => expect(button("分享")).toBeTruthy());
    expect(screen.queryByTestId("external-message")).toBeNull();
    expect(screen.queryByTestId("external-note")).toBeNull();
    expect((await stored()).external).toBeNull();
  });

  it("取消分享 on a card they answered says that their reply goes too; shared again, it asks afresh", async () => {
    injectReview();
    await open("waiting");
    fireEvent.click(button("取消分享"));
    expect(screen.getByTestId("turn-back-confirm").textContent).toBe(
      `取消分享「${TITLE}」？對方的回覆會丟掉，對外連結和附件會立刻失效，卡片變回一般請示卡。繼續分享取消分享`,
    );
    expect((await stored()).externalAnswer).toEqual(words());
    fireEvent.click(screen.getByTestId("turn-back-confirm-btn"));
    await waitFor(() => expect(button("分享")).toBeTruthy());
    expect(iconOf(cardEl())).toBe("待我回覆");
    expect(kindOf(cardEl())).toBe("ordinary");
    expect(screen.queryByTestId("external-answer")).toBeNull();
    expect(screen.getAllByTestId("reply-option")).toHaveLength(2);
    expect(await stored()).toMatchObject({ status: "waiting", external: null, externalAnswer: null });

    fireEvent.click(button("分享"));
    fireEvent.click(screen.getByTestId("external-texts-apply"));
    await waitFor(() => expect(iconOf(cardEl())).toBe("外部請示卡 · 待外部回覆 + globe"));
    expect(screen.queryByTestId("external-answer")).toBeNull();
    const token = (await stored()).external!.link!.split("#")[1];
    expect(await mockApi.getExternalCard(token)).toMatchObject({ state: "open", externalAnswer: null });
  });

  it("取消分享 takes their answer off the card without waiting for a live update", async () => {
    vi.spyOn(mockApi, "subscribeEvents").mockReturnValue(() => {});
    injectReview();
    await open("waiting");
    fireEvent.click(button("取消分享"));
    fireEvent.click(screen.getByTestId("turn-back-confirm-btn"));
    await waitFor(() => expect(button("分享")).toBeTruthy());
    expect(screen.queryByTestId("external-answer")).toBeNull();
    expect(screen.getAllByTestId("reply-option")).toHaveLength(2);
  });

  it("the answer the owner had begun under 重新決定 stays in the box after 取消分享", async () => {
    injectReview();
    await open("waiting");
    fireEvent.click(button("重新決定"));
    const box = () => cardEl().querySelector<HTMLTextAreaElement>("textarea")!;
    fireEvent.change(box(), { target: { value: "我自己決定" } });
    fireEvent.click(button("取消分享"));
    fireEvent.click(screen.getByTestId("turn-back-confirm-btn"));
    await waitFor(() => expect(button("分享")).toBeTruthy());
    expect(screen.queryByTestId("external-answer")).toBeNull();
    expect(box().value).toBe("我自己決定");
  });

  it("an answer that arrives while 取消分享 asks changes what it says", async () => {
    injectAsked();
    await open("external");
    fireEvent.click(button("取消分享"));
    const says = () => screen.getByTestId("turn-back-confirm").textContent;
    expect(says()).not.toContain("對方的回覆會丟掉");
    await act(() => mockApi.answerExternalCard("tok", { optionIdxs: [1] }));
    await waitFor(() => expect(says()).toContain("對方的回覆會丟掉"));
  });

  it("作廢 on a waiting external card says that the link ends with it", async () => {
    injectAsked();
    await open("external");
    fireEvent.click(button("作廢"));
    expect(screen.getByTestId("expire-confirm").textContent).toBe(
      `把「${TITLE}」作廢？對外連結和附件會立刻失效，無法復原。取消作廢`,
    );
    fireEvent.click(screen.getByTestId("expire-confirm-btn"));
    await waitFor(async () => expect((await stored()).status).toBe("expired"));
  });

  it("their answer says 外部回覆 and never who, as plain text, and 核准送出 passes it on", async () => {
    const text = "**先留著** [點我](https://x.example) https://y.example";
    injectReview({ externalAnswer: words({ optionIdxs: null, text }) });
    await open("waiting");
    expect(answerText()).toBe(`外部回覆${text}`);
    expect(screen.getByTestId("external-answer").querySelector("a, strong")).toBeNull();
    expect(screen.queryByTestId("reply-option")).toBeNull();
    fireEvent.click(button("核准送出"));
    await waitFor(async () => expect((await stored()).status).toBe("answered"));
    expect((await stored()).answer).toBeNull();
    await waitFor(() => expect(screen.queryByTestId("external-confirm")).toBeNull());
  });

  it("重新決定 shows their answer above the options, can be cancelled, and sends the owner's own", async () => {
    injectReview();
    await open("waiting");
    fireEvent.click(button("重新決定"));
    expect(answerText()).toBe("外部回覆拿掉欄位");
    expect(screen.getByText("重新選一個，或直接打字改寫回覆")).toBeTruthy();
    fireEvent.click(button("取消"));
    expect(button("核准送出")).toBeTruthy();
    fireEvent.click(button("重新決定"));
    fireEvent.click(screen.getAllByTestId("reply-option")[0]);
    await waitFor(async () => expect((await stored()).answer?.optionIdxs).toEqual([0]));
    expect((await stored()).externalAnswer).toEqual(words());
  });

  it("a secret they provided shows only that it was", async () => {
    injectReview(SECRET);
    await open("waiting");
    expect(answerText()).toBe("外部回覆已提供");
    expect(screen.queryByTestId("reply-secret-box")).toBeNull();
    fireEvent.click(button("核准送出"));
    await waitFor(async () => expect((await stored()).secret?.state).toBe("provided"));
  });

  it("a confirmed answer reads 外部回覆; one the owner replaced shows both, with 重新決定 still there", async () => {
    injectConfirmed({ answer: { optionIdxs: [0], text: "", attachments: [] } });
    await open("answered");
    expect(answerText()).toBe("外部回覆拿掉欄位");
    expect(screen.getByTestId("final-answer").textContent).toBe("你選的AI 建議保留欄位");
    fireEvent.click(screen.getByText("查看當初選項"));
    expect(button("重新決定")).toBeTruthy();
  });

  it("作廢 on an answered card ends only its link", async () => {
    injectConfirmed();
    await open("answered");
    expect(screen.queryByTestId("final-answer")).toBeNull();
    fireEvent.click(button("作廢"));
    expect(screen.getByTestId("revoke-link-confirm").textContent).toBe(
      `把「${TITLE}」的對外連結作廢？對方會打不開這張卡和附件，已經送出的回覆不變。取消作廢`,
    );
    fireEvent.click(screen.getByTestId("revoke-link-confirm-btn"));
    await waitFor(() => expect(headLabels(cardEl())).not.toContain("複製外部連結"));
    expect(headLabels(cardEl())).not.toContain("作廢");
    expect(await stored()).toMatchObject({ status: "answered", external: { link: null } });
    expect(answerText()).toBe("外部回覆拿掉欄位");
  });

  it("a press on a card that changed meanwhile says so and shows it as it is now", async () => {
    // Without live updates only the refusal can bring the change.
    vi.spyOn(mockApi, "subscribeEvents").mockReturnValue(() => {});
    injectAsked();
    await open("external");
    await act(() => mockApi.answerExternalCard("tok", { optionIdxs: [1] }));
    expect(screen.queryByTestId("external-answer")).toBeNull();
    fireEvent.click(button("取消分享"));
    fireEvent.click(screen.getByTestId("turn-back-confirm-btn"));
    expect(await screen.findByText("這張卡剛才已經有變更，請先看最新的內容")).toBeTruthy();
    expect(screen.queryByTestId("turn-back-confirm")).toBeNull();
    await waitFor(() => expect(answerText()).toBe("外部回覆拿掉欄位"));
    expect(iconOf(cardEl())).toBe("外部請示卡 · 待我審核 + globe");
    expect((await stored()).externalAnswer, "an answer the owner had not seen").toMatchObject({ optionIdxs: [1] });
  });

  it("their answer takes the place of the options in a card that is open when it arrives", async () => {
    injectAsked();
    await open("external");
    expect(screen.getAllByTestId("reply-option")).toHaveLength(2);
    await act(() => mockApi.answerExternalCard("tok", { optionIdxs: [1] }));
    await waitFor(() => expect(button("核准送出")).toBeTruthy());
    expect(answerText()).toBe("外部回覆拿掉欄位");
    expect(screen.queryByTestId("reply-option")).toBeNull();
  });

  it("what the owner had typed when their answer arrives stays in the box, below it", async () => {
    injectAsked();
    await open("external");
    const box = () => cardEl().querySelector<HTMLTextAreaElement>("textarea")!;
    fireEvent.change(box(), { target: { value: "我自己決定" } });
    await act(() => mockApi.answerExternalCard("tok", { optionIdxs: [1] }));
    await waitFor(() => expect(answerText()).toBe("外部回覆拿掉欄位"));
    expect(box().value).toBe("我自己決定");
    expect(screen.queryByTestId("external-confirm")).toBeNull();
  });

  const OPTIONS = ["甲", "乙", "丙"].map((text, i) => ({ text, aiPick: i === 0 }));
  const ticks = () => screen.getAllByTestId("reply-option").map((o) => o.getAttribute("aria-checked"));
  const stopSharing = async () => {
    fireEvent.click(button("取消分享"));
    fireEvent.click(screen.getByTestId("turn-back-confirm-btn"));
    await waitFor(() => expect(button("分享")).toBeTruthy());
  };

  it("options ticked over their answer go with it after 取消分享, and do not come back over a new answer", async () => {
    injectReview({ selectMode: "multi", options: OPTIONS });
    await open("waiting");
    fireEvent.click(button("重新決定"));
    fireEvent.click(screen.getAllByTestId("reply-option")[2]);
    expect(ticks()).toEqual(["false", "true", "true"]);
    await stopSharing();
    expect(ticks()).toEqual(["true", "false", "false"]);

    fireEvent.click(button("分享"));
    fireEvent.click(screen.getByTestId("external-texts-apply"));
    await waitFor(() => expect(button("取消分享")).toBeTruthy());
    const token = (await stored()).external!.link!.split("#")[1];
    await act(() => mockApi.answerExternalCard(token, { optionIdxs: [0] }));
    await waitFor(() => expect(answerText()).toBe("外部回覆甲"));
    expect(button("核准送出")).toBeTruthy();
    fireEvent.click(button("重新決定"));
    expect(ticks()).toEqual(["true", "false", "false"]);
  });

  it("options the owner had ticked before their answer came stay his after 取消分享", async () => {
    inject({ external: ASKED, selectMode: "multi", options: OPTIONS });
    await open("external");
    fireEvent.click(screen.getAllByTestId("reply-option")[2]);
    await act(() => mockApi.answerExternalCard("tok", { optionIdxs: [1] }));
    await waitFor(() => expect(answerText()).toBe("外部回覆乙"));
    fireEvent.click(screen.getAllByTestId("reply-option")[0]);
    await stopSharing();
    expect(ticks()).toEqual(["false", "false", "true"]);
  });

  it("the options the owner had ticked when their answer arrives stay ticked; 取消 goes back to theirs", async () => {
    const options = ["甲", "乙", "丙"].map((text, i) => ({ text, aiPick: i === 0 }));
    inject({ external: ASKED, selectMode: "multi", options });
    await open("external");
    const ticked = () => screen.getAllByTestId("reply-option").map((o) => o.getAttribute("aria-checked"));
    expect(ticked()).toEqual(["true", "false", "false"]);
    fireEvent.click(screen.getAllByTestId("reply-option")[2]);
    await act(() => mockApi.answerExternalCard("tok", { optionIdxs: [1] }));
    await waitFor(() => expect(answerText()).toBe("外部回覆乙"));
    expect(ticked()).toEqual(["true", "false", "true"]);
    fireEvent.click(button("取消"));
    expect(button("核准送出")).toBeTruthy();
    fireEvent.click(button("重新決定"));
    expect(ticked()).toEqual(["false", "true", "false"]);
  });

  it("核准送出 pressed twice passes the answer on once", async () => {
    injectReview();
    await open("waiting");
    let finish = () => {};
    const confirm = vi
      .spyOn(mockApi, "confirmExternalAnswer")
      .mockImplementation(() => new Promise((_, reject) => (finish = () => reject(new TypeError("offline")))));
    fireEvent.click(button("核准送出"));
    fireEvent.click(button("核准送出"));
    expect(confirm).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    await waitFor(() => expect(button("核准送出").disabled).toBe(false));
  });
});

it.each([
  ["external", () => injectAsked(), "外部請示卡 · 待外部回覆 + globe", "external"],
  ["to confirm", () => injectReview(), "外部請示卡 · 待我審核 + globe", "external"],
  ["ordinary", () => inject(), "待我回覆", "ordinary"],
] as const)("a folded chat card leads with the same status icon and adds no words: %s", async (_, put, icon, kind) => {
  put();
  page(<ChatRoom status="waiting" />);
  const row = await screen.findByTestId("chat-reply-card-expand");
  await waitFor(() => expect(iconOf(row)).toBe(icon));
  expect(kindOf(cardEl())).toBe(kind);
  expect(row.textContent).toBe(TITLE);
});

it("a settled task card folded back to its row keeps the status icon with its globe, and adds no words", async () => {
  injectConfirmed();
  page(<TaskReplyCard replyCardId={CARD_ID} initialStatus="answered" />);
  fireEvent.click(screen.getByTestId("task-reply-card-expand"));
  await screen.findByText("背景");
  fireEvent.click(screen.getByTestId("task-reply-card-collapse"));
  const row = screen.getByTestId("task-reply-card-expand");
  expect(iconOf(row)).toBe("外部請示卡 · 已回覆 + globe");
  expect(kindOf(cardEl())).toBe("external");
  expect(row.textContent).toBe(`${TITLE}外部回覆拿掉欄位`);
});

it.each([
  ["answered", true, "外部請示卡 · 已回覆 + globe", "external"],
  ["expired", true, "外部請示卡 · 已作廢 + globe", "external"],
  ["answered", false, "已回覆", "ordinary"],
  ["expired", false, "已作廢", "ordinary"],
] as const)("a settled card nobody has opened is drawn from its message or step, without a read: %s, external %s", (status, external, icon, kind) => {
  injectConfirmed();
  const read = vi.spyOn(mockApi, "getReplyCard");
  const chat = page(
    <ChatReplyCard replyCardId={CARD_ID} fallbackSummary={TITLE} initialStatus={status} initialExternal={external} />,
  );
  expect(iconOf(cardEl())).toBe(icon);
  expect(kindOf(cardEl())).toBe(kind);
  chat.unmount();
  page(<TaskReplyCard replyCardId={CARD_ID} fallbackSummary={TITLE} initialStatus={status} initialExternal={external} />);
  expect(iconOf(cardEl())).toBe(icon);
  expect(kindOf(cardEl())).toBe(kind);
  expect(read).not.toHaveBeenCalled();
});

it("once a card is read, what it says replaces its message's or step's word", async () => {
  inject();
  const chat = page(
    <ChatReplyCard replyCardId={CARD_ID} fallbackSummary={TITLE} initialStatus="waiting" initialExternal />,
  );
  await waitFor(() => expect(iconOf(cardEl())).toBe("待我回覆"));
  expect(kindOf(cardEl())).toBe("ordinary");
  chat.unmount();
  page(<TaskReplyCard replyCardId={CARD_ID} initialStatus="waiting" initialExternal />);
  await waitFor(() => expect(iconOf(cardEl())).toBe("待我回覆"));
  expect(kindOf(cardEl())).toBe("ordinary");
});

it.each([
  ["snoozed", { snoozedUntilTs: now() + 3600 }, "waiting", "已延後"],
  ["voided", { status: "expired", expiredTs: now() - 60 }, "expired", "已作廢"],
  [
    "lapsed secret",
    { ...SECRET, status: "expired", answeredTs: now() - 900, expiredTs: now() - 60, secret: { ...SECRET.secret, state: "expired" } },
    "expired",
    "已過期",
  ],
] as const)("the status icon of a card that is %s, ordinary and external", async (_, over, status, word) => {
  inject({ ...over, externalAnswer: null });
  const ordinary = page(<ChatRoom status={status} />);
  fireEvent.click(screen.getByTestId("chat-reply-card-expand"));
  await waitFor(() => expect(iconOf(cardEl())).toBe(word));
  ordinary.unmount();
  __resetMock();
  inject({ ...over, external: ASKED });
  page(<ChatRoom status={status} />);
  fireEvent.click(screen.getByTestId("chat-reply-card-expand"));
  await waitFor(() => expect(iconOf(cardEl())).toBe(`外部請示卡 · ${word} + globe`));
});

it("a waiting card's status icon is the person, an answered one's the circled tick, with or without the globe", async () => {
  const drawingOf = (icon: React.ReactElement) => {
    const { container, unmount } = render(icon);
    const drawing = container.querySelector("svg")!.innerHTML;
    unmount();
    return drawing;
  };
  const [person, tick] = [<UserIcon />, <CircleCheckIcon />].map(drawingOf);
  const statusDrawing = () => screen.getByTestId("reply-status-icon").querySelector("svg svg")!.innerHTML;

  inject();
  const ordinary = page(<TaskReplyCard replyCardId={CARD_ID} initialStatus="waiting" />);
  await waitFor(() => expect(iconOf(cardEl())).toBe("待我回覆"));
  expect(statusDrawing()).toBe(person);
  ordinary.unmount();

  __resetMock();
  injectAsked();
  const asked = page(<TaskReplyCard replyCardId={CARD_ID} initialStatus="waiting" />);
  await waitFor(() => expect(iconOf(cardEl())).toBe("外部請示卡 · 待外部回覆 + globe"));
  expect(statusDrawing()).toBe(person);
  asked.unmount();

  __resetMock();
  injectConfirmed();
  page(<TaskReplyCard replyCardId={CARD_ID} initialStatus="answered" />);
  expect(statusDrawing()).toBe(tick);
});

it("each globe cuts its own icon, so that one that is not drawn takes nothing from another", async () => {
  injectAsked();
  injectReview({ id: "rc-bbbbbbbbbbbb" });
  page(
    <>
      <TaskReplyCard replyCardId={CARD_ID} initialStatus="waiting" />
      <TaskReplyCard replyCardId="rc-bbbbbbbbbbbb" initialStatus="waiting" />
    </>,
  );
  await waitFor(() => expect(document.querySelectorAll("mask")).toHaveLength(2));
  const used = screen.getAllByTestId("reply-status-icon").map((icon) => icon.querySelector("g[mask]")!.getAttribute("mask"));
  expect(used).toEqual([...document.querySelectorAll("mask")].map((mask) => `url(#${mask.id})`));
  expect(new Set(used).size).toBe(2);
});

it("a chat card handed out while folded, never read, has its new actions in the menu that comes back", async () => {
  inject();
  page(<ChatRoom status="waiting" />);
  const holdCardFolded = () => fireEvent.click(screen.getByTestId("hold-chat-card"));
  await waitFor(() => {
    holdCardFolded();
    expect(menuLabels()).toEqual(["分享", "作廢"]);
  });
  choose("分享");
  fireEvent.click(await screen.findByTestId("external-texts-apply"));
  await waitFor(() => expect(menuLabels()).toEqual(["複製外部連結", "取消分享", "作廢"]));
  expect(screen.getByTestId("chat-reply-card-expand")).toBeTruthy();
});

it.each([
  ["waiting for someone outside", {}],
  ["under review", { external: { ...ASKED, answeredTs: now() - 60 }, externalAnswer: words() }],
  ["snoozed", { snoozedUntilTs: now() + 3600 }],
] satisfies [string, Partial<ReplyCard>][])("a text being typed outlives a read of the waiting cards while its card is %s", async (_, over) => {
  inject({ external: ASKED, ...over });
  const [kept, spent] = [CARD_ID, "rc-settled"].map((id) => replyCardExternalTextDraftKey(id, "message"));
  saveChatDraftText(kept, "寫到一半");
  saveChatDraftText(spent, "已經不能存");
  page(null);
  expect(getChatDraft(kept)?.text, "before the first read").toBe("寫到一半");
  await waitFor(() => expect(getChatDraft(spent)).toBeUndefined());
  expect(getChatDraft(kept)?.text).toBe("寫到一半");
});

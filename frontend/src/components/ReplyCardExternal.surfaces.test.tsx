// An external card reads and acts the same on the three surfaces that show one.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { ChatMessagePressMenu, type PressMenuItem } from "./ChatMessagePressMenu";
import { ChatReplyCard } from "./ChatReplyCard";
import { TaskReplyCard } from "./TaskReplyCard";
import { RepliesPage } from "./RepliesPage";
import { ReplyCardsProvider } from "../hooks/useReplyCards";
import { __injectMockReplyCard, __resetMock, __setMockExternalBaseUrl, mockApi } from "../api/mock";
import type { ReplyCard } from "../api/adapter";
import { ApiError } from "../api/errors";
import {
  replyCardAdditionDraftKey,
  replyCardAnswerDraftKey,
  resetChatDrafts,
  getChatDraft,
  saveChatDraftQuote,
  saveChatDraftText,
} from "../lib/chatDraftStore";
import { resetOutgoing } from "../lib/outbox";
import { hasUnsentInput, trackPageTextFields } from "../lib/unsavedInput";
import { selectRepliesTab } from "../test/tasksFilter";
import { UserIcon } from "./icons";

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
  waitingFor: "**Amy\\_L** 在 https://slack.example/x?a=1，或 [Bo](/b) /diff?a=1",
  allowAttachments: false,
  answeredTs: null,
  link: LINK,
};
const words = (over: object = {}) => ({ optionIdxs: [1], text: "", attachments: [], secretProvided: false, ...over });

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
const ALLOWED = { ...ASKED, allowAttachments: true, answeredTs: now() - 60 };
const FILES = words({
  attachments: [
    { id: "att-img", url: "/api/chat/attachment/att-img", filename: "平面圖.png", mime: "image/png", isImage: true },
    { id: "att-pdf", url: "/api/chat/attachment/att-pdf", filename: "場地報價.pdf", mime: "application/pdf", isImage: false },
  ],
});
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
  expect(icon.dataset.hint).toBe(icon.getAttribute("aria-label"));
  const badge = within(icon).queryByTestId("external-badge");
  if (badge) expect(badge.innerHTML).toBe(GLOBE);
  return `${icon.dataset.hint}${badge ? " + globe" : ""}`;
};
/** Which kind of card the box is drawn as. */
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
      const at = own.includes("作廢") ? own.indexOf("作廢") : own.length;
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
      const at = own.includes("作廢") ? own.indexOf("作廢") : own.length;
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
/** The box of the window that asks before the card is external, and of the row on it later. */
const waitingForBox = () => screen.getByRole<HTMLInputElement>("textbox", { name: "等待外部對象" });
const type = (value: string) => fireEvent.change(waitingForBox(), { target: { value } });
/** The row on the card. */
const waitingFor = () => screen.getByTestId("external-waiting-for").textContent;
const allowSwitch = () => within(cardEl()).getByRole<HTMLButtonElement>("switch", { name: "允許外部附件" });
const edit = () => fireEvent.click(button("編輯等待外部對象"));
/** The buttons beside the box act on the press. */
const press = (name: "套用" | "取消") =>
  fireEvent.mouseDown(within(screen.getByTestId("external-waiting-for")).getByRole("button", { name }));
const editing = () => screen.queryByRole("textbox", { name: "等待外部對象" }) !== null;
/** 另行決定 or its 取消, and the wait after which a press is no longer part of a double
 * click on it. */
let waited = 0;
function swapBy(name: "另行決定" | "取消") {
  fireEvent.click(button(name));
  waited += 500;
}
const answerText = () => screen.getByTestId("external-answer").textContent;
/** 同意 rests for a moment after the answer on screen changed. */
const approvable = () => waitFor(() => expect(button("同意").disabled).toBe(false), { timeout: 3000 });
const stored = () => mockApi.getReplyCard(CARD_ID);
/** The answer box of the card, whichever it is. */
const box = () => cardEl().querySelector<HTMLTextAreaElement>(".reply-composer textarea")!;
const write = (value: string) => fireEvent.change(box(), { target: { value } });
const pickFile = (name: string) =>
  fireEvent.change(cardEl().querySelector(".chat__file-input")!, {
    target: { files: [new File(["%PDF"], name, { type: "application/pdf" })] },
  });
const pickedFiles = () => [...cardEl().querySelectorAll(".chat__preview-file-name")].map((el) => el.textContent);
const boxQuote = () => within(cardEl()).queryByTestId("reply-composer-quote")?.textContent ?? null;
/** Fold the card and open it again, which mounts its body anew. */
async function reopen() {
  fold();
  await waitFor(() => expect(screen.queryByText("背景")).toBeNull());
  fireEvent.click(cardEl().querySelector("[data-testid$='reply-card-expand']") ?? cardEl());
  await screen.findByText("背景");
}
const ADDITION_BOX = "補充說明（選填）…";
const OVERRIDE_BOX = "或直接打字改寫回覆…";
const ADDED = { optionIdxs: null, text: "椅子最多 10 張", replyExcerpt: "保留", attachments: [] };
const injectAdded = (over: Partial<ReplyCard> = {}) =>
  injectConfirmed({ external: { ...ASKED, answeredTs: now() - 60, ownerAdded: true }, answer: ADDED, ...over });
const linkWindow = () => screen.findByTestId("share-link-dialog");
const shownLink = () => screen.getByTestId<HTMLInputElement>("share-link-url").value;
const linkWindowText = () => screen.getByTestId("share-link-dialog").textContent;
const closeWindow = () => fireEvent.click(screen.getByRole("button", { name: "關閉" }));
/** Where focus goes when the head's buttons are not on screen. */
const focusTarget = () =>
  document.querySelector(`[data-reply-card-id="${CARD_ID}"][tabindex], [data-reply-card-id="${CARD_ID}"] > button`) ?? document.body;

let clipboard: string[];
beforeEach(() => {
  const now = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => now() + waited);
  __resetMock();
  resetChatDrafts();
  resetOutgoing();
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
  vi.useRealTimers();
});

it("an addition left on a folded card goes once the card is settled elsewhere; one on a card that still waits stays, put off or not", async () => {
  injectReview();
  injectReview({ id: "rc-bbbbbbbbbbbb" });
  injectReview({ id: "rc-cccccccccccc", snoozedUntilTs: Date.now() / 1000 + 3600 });
  page(<ChatRoom status="waiting" />);
  const drafts = ["rc-bbbbbbbbbbbb", "rc-cccccccccccc", CARD_ID].map(replyCardAdditionDraftKey);
  act(() => drafts.forEach((key) => saveChatDraftText(key, "椅子最多 10 張")));
  const left = () => drafts.map((key) => getChatDraft(key)?.text);
  await act(async () => void (await mockApi.answerReplyCard(CARD_ID, { text: "先留", attachments: [] })));
  await waitFor(() => expect(left()).toEqual(["椅子最多 10 張", "椅子最多 10 張", undefined]));
});

describe.each(surfaces)("$name", ({ name, open, hold, menu }) => {
  // The head's buttons and the menu a touch-only screen has in their place are
  // the same list, so neither can lose an action the other has.
  it.each([
    ["an ordinary card", () => inject(), "waiting", ["轉成外部請示卡", "作廢"]],
    ["one waiting for someone outside", injectAsked, "external", ["外部請示卡的連結", "轉回一般請示卡", "作廢"]],
    ["one they answered", () => injectReview(), "waiting", ["外部請示卡的連結", "讓連結失效", "作廢"]],
    ["one confirmed", () => injectConfirmed(), "answered", ["外部請示卡的連結", "讓連結失效"]],
  ] as const)("%s offers its actions in the approved order, on the head and in the long-press menu", async (_, seed, tab, own) => {
    seed();
    const card = await open(tab);
    await waitFor(() => expect(headLabels(card).length).toBeGreaterThan(0));
    const want = menu([...own]);
    expect(headLabels(card)).toEqual(want.filter((label) => label !== "選取文字"));
    await hold();
    expect(menuLabels()).toEqual(want);
  });

  it.each(["the menu", "the button"])("轉成外部請示卡 from %s asks whom the card waits for, sends it along, then shows only the link", async (from) => {
    inject();
    const card = await open("waiting");
    if (from === "the menu") {
      await hold();
      choose("轉成外部請示卡");
    } else fireEvent.click(button("轉成外部請示卡"));
    expect(screen.getByTestId("make-external-confirm").textContent).toBe(
      "轉成外部請示卡等待外部對象允許外部附件取消確認",
    );
    expect(waitingForBox().placeholder).toBe("名字");
    expect(document.activeElement).toBe(waitingForBox());
    expect((await stored()).external ?? null).toBeNull();
    const make = vi.spyOn(mockApi, "makeReplyCardExternal");
    const update = vi.spyOn(mockApi, "updateReplyCardExternal");
    type(" Amy（產品經理） ");
    fireEvent.click(screen.getByTestId("make-external-confirm-btn"));
    await linkWindow();
    expect(make.mock.calls).toEqual([[CARD_ID, { waitingFor: "Amy（產品經理）", allowAttachments: false }]]);
    expect(update).not.toHaveBeenCalled();
    expect(screen.queryByTestId("make-external-confirm")).toBeNull();
    const { external } = await stored();
    expect(external!.waitingFor).toBe("Amy（產品經理）");
    expect(shownLink()).toBe(external!.link);
    expect(linkWindowText()).toBe("外部請示卡的連結任何取得此連結的人皆可回覆，無須登入。");
    fireEvent.click(screen.getByTestId("share-link-copy"));
    await waitFor(() => expect(clipboard).toEqual([external!.link]));

    closeWindow();
    expect(screen.queryByTestId("share-link-dialog")).toBeNull();
    expect(menuLabels()).toEqual([]);
    expect(document.activeElement).toBe(from === "the menu" ? focusTarget() : button("外部請示卡的連結"));
    expect(waitingFor()).toBe("等待外部對象Amy（產品經理）");
    expect(iconOf(cardEl())).toBe("外部請示卡 · 待外部回覆 + globe");
    expect(headLabels(card).slice(0, 2)).toEqual(["外部請示卡的連結", "轉回一般請示卡"]);
    expect(strokesOf("外部請示卡的連結")).toEqual([SHARE_ARROW]);
    expect(strokesOf("轉回一般請示卡")).toEqual(STRUCK_SHARE_ARROW);
  });

  it("允許外部附件 switched on in that window goes along, and the card's switch then stands on", async () => {
    inject();
    await open("waiting");
    fireEvent.click(button("轉成外部請示卡"));
    const inWindow = within(screen.getByTestId("make-external-confirm")).getByRole("switch", { name: "允許外部附件" });
    expect(inWindow.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(inWindow);
    expect(inWindow.getAttribute("aria-checked")).toBe("true");
    type("Amy");
    fireEvent.click(screen.getByTestId("make-external-confirm-btn"));
    await linkWindow();
    closeWindow();
    expect((await stored()).external).toMatchObject({ waitingFor: "Amy", allowAttachments: true });
    expect(allowSwitch().getAttribute("aria-checked")).toBe("true");
  });

  it("允許外部附件 is a switch right under 等待外部對象 that saves at once and leaves the rest alone", async () => {
    injectAsked();
    await open("external");
    const rows = [...cardEl().querySelectorAll(".card-meta > *")].map((el) => el.getAttribute("data-testid"));
    expect(rows.slice(0, 2)).toEqual(["external-waiting-for", "external-allow-attachments"]);
    const update = vi.spyOn(mockApi, "updateReplyCardExternal");
    for (const on of [true, false]) {
      fireEvent.click(allowSwitch());
      expect(allowSwitch().getAttribute("aria-checked"), "at once").toBe(String(on));
      await waitFor(async () => expect((await stored()).external!.allowAttachments).toBe(on));
      await waitFor(() => expect(allowSwitch().getAttribute("aria-busy")).toBe("false"));
      expect(allowSwitch().getAttribute("aria-checked")).toBe(String(on));
    }
    expect(update.mock.calls).toEqual([
      [CARD_ID, { allowAttachments: true }],
      [CARD_ID, { allowAttachments: false }],
    ]);
    expect((await stored()).external!.waitingFor).toBe(ASKED.waitingFor);
    expect(cardEl().getAttribute("aria-expanded"), "the press is not one on the card").not.toBe("false");
  });

  it("a switch that could not be saved goes back and says so; pressed twice it is sent once", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    injectAsked();
    await open("external");
    let refuse = (_: Error) => {};
    const update = vi
      .spyOn(mockApi, "updateReplyCardExternal")
      .mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
    fireEvent.click(allowSwitch());
    fireEvent.click(allowSwitch());
    expect(update).toHaveBeenCalledTimes(1);
    await act(async () => refuse(new TypeError("offline")));
    expect(allowSwitch().getAttribute("aria-checked")).toBe("false");
    const row = () => screen.getByTestId("external-allow-attachments").textContent;
    expect(row()).toBe("允許外部附件儲存失敗，請稍後重試");
    fireEvent.click(allowSwitch());
    await waitFor(async () => expect((await stored()).external!.allowAttachments).toBe(true));
    expect(row()).toBe("允許外部附件");
  });

  it("a switch pressed just after the card was settled elsewhere says that it has changed, and can no longer be pressed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(mockApi, "subscribeEvents").mockReturnValue(() => {});
    injectAsked();
    await open("external");
    await act(async () => {
      await mockApi.answerExternalCard("tok", { optionIdxs: [1] });
      await mockApi.confirmExternalAnswer(CARD_ID, (await stored()).external!.answeredTs!);
    });
    fireEvent.click(allowSwitch());
    expect(await screen.findByText("這張卡剛才已經有變更，請先看最新的內容")).toBeTruthy();
    // On the replies page the settled card leaves the list.
    await waitFor(() => expect(cardEl() === null || allowSwitch().disabled).toBe(true));
    expect((await stored()).external!.allowAttachments).toBe(false);
  });

  it("while the owner reviews their answer the switch can still be pressed, and their files stay", async () => {
    injectReview({ external: ALLOWED, externalAnswer: FILES });
    await open("waiting");
    for (const on of [false, true]) {
      fireEvent.click(allowSwitch());
      await waitFor(async () => expect((await stored()).external!.allowAttachments).toBe(on));
      expect(allowSwitch().getAttribute("aria-checked")).toBe(String(on));
    }
    expect((await stored()).externalAnswer).toEqual(FILES);
    expect(button("場地報價.pdf")).toBeTruthy();
  });

  it("the switch of a settled card still shows how it stood, but cannot be pressed", async () => {
    injectConfirmed({ external: ALLOWED });
    await open("answered");
    expect(allowSwitch().disabled).toBe(true);
    expect(allowSwitch().getAttribute("aria-checked")).toBe("true");
  });

  it.each([
    ["waits for the owner", () => injectReview({ externalAnswer: FILES }), "waiting"],
    ["is confirmed", () => injectConfirmed({ externalAnswer: FILES }), "answered"],
    ["was replaced by the owner's", () => injectConfirmed({ externalAnswer: FILES, answer: { optionIdxs: [0], text: "", attachments: [] } }), "answered"],
  ] as const)("their files stand under their answer while it %s, and open in the preview", async (_, seed, tab) => {
    seed();
    await open(tab);
    const strip = screen.getByTestId("external-answer").nextElementSibling!;
    expect(strip.querySelector("img")!.getAttribute("src")).toContain("/api/chat/attachment/att-img");
    expect(strip.querySelector("button")!.textContent).toBe("場地報價.pdf");
    expect(document.querySelector(".md-preview")).toBeNull();
    fireEvent.click(strip.querySelector("img")!);
    expect(document.querySelector(".md-preview")).not.toBeNull();
  });

  it("nothing is sent while whom the card waits for is blank", async () => {
    inject();
    await open("waiting");
    const make = vi.spyOn(mockApi, "makeReplyCardExternal");
    const update = vi.spyOn(mockApi, "updateReplyCardExternal");
    const enter = () => fireEvent.submit(waitingForBox().closest("form")!);
    const confirm = (testId: string) => screen.getByTestId<HTMLButtonElement>(testId).disabled;
    fireEvent.click(button("轉成外部請示卡"));
    for (const blank of ["", "   "]) {
      type(blank);
      expect(confirm("make-external-confirm-btn")).toBe(true);
      enter();
    }
    expect(make).not.toHaveBeenCalled();
    type("Amy");
    expect(confirm("make-external-confirm-btn")).toBe(false);
    enter();
    await linkWindow();
    closeWindow();
    expect(waitingFor()).toBe("等待外部對象Amy");

    edit();
    type(" ");
    fireEvent.keyDown(waitingForBox(), { key: "Enter" });
    expect(update).not.toHaveBeenCalled();
    expect(waitingFor()).toBe("等待外部對象Amy");
  });

  it.each([
    ["取消", () => fireEvent.click(within(screen.getByTestId("make-external-confirm")).getByRole("button", { name: "取消" }))],
    ["Esc", () => fireEvent.keyDown(waitingForBox(), { key: "Escape" })],
  ])("%s on that question leaves the card as it was; a click beside the window keeps what was typed", async (_, cancel) => {
    inject();
    await open("waiting");
    expect(strokesOf("轉成外部請示卡")).toEqual([SHARE_ARROW]);
    fireEvent.click(button("轉成外部請示卡"));
    type("Amy");
    const backdrop = screen.getByTestId("make-external-confirm");
    fireEvent.pointerDown(backdrop);
    fireEvent.click(backdrop);
    expect(waitingForBox().value).toBe("Amy");
    cancel();
    expect(screen.queryByTestId("make-external-confirm")).toBeNull();
    expect(screen.queryByTestId("share-link-dialog")).toBeNull();
    expect(document.activeElement).toBe(button("轉成外部請示卡"));
    expect((await stored()).external ?? null).toBeNull();
  });

  it.each([
    ["waiting for someone outside", injectAsked, "external", "任何取得此連結的人皆可回覆，無須登入。"],
    ["they answered, and can still change it", () => injectReview(), "waiting", "任何取得此連結的人皆可回覆，無須登入。"],
    ["confirmed", () => injectConfirmed(), "answered", "任何取得此連結的人皆可檢視這張卡，無須登入。"],
  ] as const)("the link of a card %s is shown again at any time", async (_, seed, tab, hint) => {
    seed();
    await open(tab);
    fireEvent.click(button("外部請示卡的連結"));
    expect(shownLink()).toBe(LINK);
    expect(linkWindowText()).toBe(`外部請示卡的連結${hint}`);
    fireEvent.click(screen.getByTestId("share-link-copy"));
    await waitFor(() => expect(clipboard).toEqual([LINK]));
    closeWindow();
    expect(document.activeElement).toBe(button("外部請示卡的連結"));
    await hold();
    choose("外部請示卡的連結");
    expect(shownLink()).toBe(LINK);
  });

  it.each([
    ["isComposing", { isComposing: true }],
    ["keyCode 229, as Safari sends it", { keyCode: 229 }],
  ])("Enter and Esc that belong to an input method neither send nor close that window (%s)", async (_, ime) => {
    inject();
    await open("waiting");
    fireEvent.click(button("轉成外部請示卡"));
    type("寫到一半");
    for (const key of ["Enter", "Escape"])
      expect(fireEvent.keyDown(waitingForBox(), { key, ...ime }), `${key} goes no further`).toBe(false);
    expect(waitingForBox().value).toBe("寫到一半");
    expect(fireEvent.keyDown(waitingForBox(), { key: "Enter" }), "a plain Enter sends").toBe(true);
  });

  it("sent twice at once it goes once, and cannot change on its way", async () => {
    inject();
    await open("waiting");
    const make = vi.spyOn(mockApi, "makeReplyCardExternal");
    fireEvent.click(button("轉成外部請示卡"));
    type("Bo");
    const form = waitingForBox().closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    fireEvent.keyDown(waitingForBox(), { key: "Escape" });
    expect(waitingForBox().readOnly).toBe(true);
    await linkWindow();
    expect(make.mock.calls).toEqual([[CARD_ID, { waitingFor: "Bo", allowAttachments: false }]]);
  });

  it("says to use the public address when the station has none", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    __setMockExternalBaseUrl(null);
    inject();
    await open("waiting");
    fireEvent.click(screen.getByTestId("make-external-card"));
    type("Amy");
    fireEvent.click(screen.getByTestId("make-external-confirm-btn"));
    expect(
      await within(screen.getByTestId("make-external-confirm")).findByText("站台還沒有別人打得開的網址。請改用對外的 https 網址打開主控台，再轉成外部請示卡。"),
    ).toBeTruthy();
    expect(waitingForBox().value).toBe("Amy");
    expect(screen.queryByTestId("share-link-dialog")).toBeNull();
    expect((await stored()).external ?? null).toBeNull();
  });

  it("says in the window that the card could not be made external, and what was typed can be sent again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    inject();
    await open("waiting");
    vi.spyOn(mockApi, "makeReplyCardExternal").mockRejectedValueOnce(new ApiError("http 500", 500, "internal_error", ""));
    fireEvent.click(screen.getByTestId("make-external-card"));
    type("Amy");
    fireEvent.click(screen.getByTestId("make-external-confirm-btn"));
    const asking = within(screen.getByTestId("make-external-confirm"));
    expect(await asking.findByText("轉成外部請示卡失敗，請稍後重試")).toBeTruthy();
    expect(screen.queryByTestId("share-link-dialog")).toBeNull();
    fireEvent.click(asking.getByRole("button", { name: "確認" }));
    await linkWindow();
    expect((await stored()).external!.waitingFor).toBe("Amy");
  });

  it("a card handled elsewhere before 確認 closes the window, and the page says so", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(mockApi, "subscribeEvents").mockReturnValue(() => {});
    inject();
    await open("waiting");
    fireEvent.click(screen.getByTestId("make-external-card"));
    type("Amy");
    await act(async () => void (await mockApi.answerReplyCard(CARD_ID, { optionIdxs: [0] })));
    fireEvent.click(screen.getByTestId("make-external-confirm-btn"));
    expect(await screen.findByText("這張卡剛才已經有變更，請先看最新的內容")).toBeTruthy();
    expect(screen.queryByTestId("make-external-confirm")).toBeNull();
    expect(screen.queryByTestId("share-link-dialog")).toBeNull();
  });

  it.each([
    ["asked", () => injectAsked(), "external", "外部請示卡 · 待外部回覆 + globe", "待外部回覆"],
    ["answered by them", () => injectReview(), "waiting", "外部請示卡 · 待我審核 + globe", "待我審核"],
    ["settled", () => injectConfirmed(), "answered", "外部請示卡 · 已回覆 + globe", "已回覆"],
    ["ordinary", () => inject(), "waiting", "待我回覆", "待我回覆"],
  ] as const)("an external card has an ordinary first line, its state in words, with a globe on its status icon: %s", async (_, put, tab, icon, state) => {
    put();
    const card = await open(tab);
    await waitFor(() => expect(iconOf(card)).toBe(icon));
    expect(kindOf(card)).toBe(icon.endsWith("globe") ? "external" : "ordinary");
    const words = within(card).getByTestId("reply-card-state");
    expect(words.textContent).toBe(state);
    expect(words.getAttribute("aria-hidden"), "the icon's name says it already").toBe("true");
    const head = card.querySelector(".reply-card__head")!;
    expect([...head.children].map((el) => (el as HTMLElement).dataset.testid ?? el.className)).toEqual([
      "reply-status-icon",
      "reply-card-id",
      "reply-card-state",
      "reply-card__head-end",
    ]);
  });

  it("whom the card waits for is plain text in which only http(s) addresses are links, opening in a new tab", async () => {
    injectAsked();
    await open("external");
    expect(waitingFor()).toBe(`等待外部對象${ASKED.waitingFor}`);
    const row = screen.getByTestId("external-waiting-for");
    expect(row.querySelector("strong, em, code")).toBeNull();
    expect([...row.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href"), a.target, a.rel])).toEqual([
      ["https://slack.example/x?a=1", "https://slack.example/x?a=1", "_blank", "noopener noreferrer"],
    ]);
  });

  it("the row comes before the card's other rows, on an open card only", async () => {
    injectConfirmed({
      task: { id: "T-9", typeKey: "", title: "籌備", priority: "mid", dueTs: null, dueSoonLeadMinutes: null },
    });
    const card = await open("answered");
    const others = name === "task" ? ["處理時間"] : ["相關任務", "處理時間"]; // a task's own card names no task
    const labels = [...card.querySelectorAll(".card-meta > .card-meta__row > .card-meta__label")].map((el) => el.textContent);
    expect(labels).toEqual(["等待外部對象", "允許外部附件", ...others]);
    fold();
    expect(screen.queryByText("背景")).toBeNull();
    expect(screen.queryByTestId("external-waiting-for")).toBeNull();
  });

  it("the pencil turns the text into a box that holds it, and focus comes back to the pencil", async () => {
    injectAsked();
    await open("external");
    edit();
    expect(document.querySelector(".confirm-modal"), "no window").toBeNull();
    expect(waitingForBox().value).toBe(ASKED.waitingFor);
    expect(waitingForBox().maxLength).toBe(200);
    expect(document.activeElement).toBe(waitingForBox());
    type("Cy");
    press("套用");
    await waitFor(() => expect(waitingFor()).toBe("等待外部對象Cy"));
    expect(editing()).toBe(false);
    expect((await stored()).external!.waitingFor).toBe("Cy");
    expect(document.activeElement).toBe(button("編輯等待外部對象"));
    edit();
    type("Bo");
    fireEvent.keyDown(waitingForBox(), { key: "Enter" });
    await waitFor(() => expect(waitingFor()).toBe("等待外部對象Bo"));
  });

  it.each([
    ["取消", () => press("取消")],
    ["Esc", () => fireEvent.keyDown(waitingForBox(), { key: "Escape" })],
  ])("%s leaves the text as it was, and the card open", async (_, cancel) => {
    injectAsked();
    await open("external");
    edit();
    type("寫錯了");
    cancel();
    expect(editing()).toBe(false);
    expect(screen.getByText("背景")).toBeTruthy();
    expect(waitingFor()).toBe(`等待外部對象${ASKED.waitingFor}`);
    expect(document.activeElement).toBe(button("編輯等待外部對象"));
    edit();
    expect(waitingForBox().value).toBe(ASKED.waitingFor);
    expect((await stored()).external!.waitingFor).toBe(ASKED.waitingFor);
  });

  it("a click in the box keeps the card open, and typed text holds off a reload", async () => {
    injectAsked();
    await open("external");
    const stop = trackPageTextFields();
    try {
      edit();
      expect(hasUnsentInput()).toBe(false);
      type("寫到一半");
      expect(hasUnsentInput()).toBe(true);
      fireEvent.click(waitingForBox());
      expect(waitingForBox().value).toBe("寫到一半");
      expect(screen.getByText("背景")).toBeTruthy();
      press("取消");
      expect(hasUnsentInput()).toBe(false);
    } finally {
      stop();
    }
  });

  it("saved on a card that changed meanwhile, the box closes and the card says so", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    injectAsked();
    await open("external");
    vi.spyOn(mockApi, "updateReplyCardExternal").mockRejectedValue(new ApiError("http 409", 409, "conflict", ""));
    edit();
    type("晚了");
    press("套用");
    expect(await screen.findByText("這張卡剛才已經有變更，請先看最新的內容")).toBeTruthy();
    expect(editing()).toBe(false);
    expect(document.activeElement).toBe(button("編輯等待外部對象"));
  });

  it("what could not be saved stays in the box, with the reason, until it is saved", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    injectAsked();
    await open("external");
    vi.spyOn(mockApi, "updateReplyCardExternal").mockRejectedValueOnce(new TypeError("offline"));
    edit();
    type("Bo");
    press("套用");
    const row = within(screen.getByTestId("external-waiting-for"));
    expect((await row.findByRole("alert")).textContent).toBe("儲存失敗，請稍後重試");
    expect(waitingForBox().value).toBe("Bo");
    let save = () => {};
    const real = mockApi.updateReplyCardExternal.bind(mockApi);
    vi.spyOn(mockApi, "updateReplyCardExternal").mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => (save = resolve));
      return real(...args);
    });
    press("套用");
    expect(row.queryByRole("alert"), "the reason of the try before").toBeNull();
    save();
    await waitFor(() => expect(waitingFor()).toBe("等待外部對象Bo"));
    expect(editing()).toBe(false);
  });

  it("saved slowly, it leaves the focus where the owner has gone on typing", async () => {
    injectAsked();
    await open("external");
    let save = () => {};
    const real = mockApi.updateReplyCardExternal.bind(mockApi);
    vi.spyOn(mockApi, "updateReplyCardExternal").mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => (save = resolve));
      return real(...args);
    });
    edit();
    type("Bo");
    press("套用");
    const answerBox = cardEl().querySelector<HTMLTextAreaElement>("textarea")!;
    answerBox.focus();
    save();
    await waitFor(() => expect(waitingFor()).toBe("等待外部對象Bo"));
    expect(document.activeElement).toBe(answerBox);
  });

  it.each([
    ["under review", () => injectReview(), "waiting"],
    ["answered", () => injectConfirmed(), "answered"],
    ["expired", () => inject({ external: { ...ASKED, link: null }, status: "expired", expiredTs: now() - 30 }), "answered"],
  ] as const)("once the card is %s whom it waits for can still change", async (_, put, tab) => {
    put();
    await open(tab);
    edit();
    type("Bo");
    press("套用");
    await waitFor(() => expect(waitingFor()).toBe("等待外部對象Bo"));
    expect((await stored()).external!.waitingFor).toBe("Bo");
  });

  it("while it waits the owner can answer himself", async () => {
    injectAsked();
    await open("external");
    fireEvent.click(screen.getAllByTestId("reply-option")[0]);
    await waitFor(async () => expect((await stored()).answer?.optionIdxs).toEqual([0]));
    expect((await stored()).externalAnswer ?? null).toBeNull();
  });

  it("轉回一般請示卡 asks first, then the card is an ordinary one again", async () => {
    injectAsked();
    await open("external");
    fireEvent.click(button("轉回一般請示卡"));
    const modal = screen.getByTestId("turn-back-confirm");
    expect(modal.textContent).toBe(`把「${TITLE}」轉回一般請示卡？對外連結和附件會立刻失效。取消轉回一般請示卡`);
    expect((await stored()).external).not.toBeNull();
    fireEvent.click(screen.getByTestId("turn-back-confirm-btn"));
    await waitFor(() => expect(button("轉成外部請示卡")).toBeTruthy());
    expect(screen.queryByTestId("external-waiting-for")).toBeNull();
    expect((await stored()).external).toBeNull();
  });

  it("作廢 on a waiting external card says that the link ends with it", async () => {
    injectAsked();
    await open("external");
    fireEvent.click(button("作廢"));
    expect(screen.getByTestId("expire-confirm").textContent).toBe(
      `把「${TITLE}」作廢？對外連結和附件會立刻失效。取消作廢`,
    );
    fireEvent.click(screen.getByTestId("expire-confirm-btn"));
    await waitFor(async () => expect((await stored()).status).toBe("expired"));
  });

  it("their answer says 外部回覆 and never who, as plain text, and 同意 passes it on", async () => {
    const text = "**先留著** [點我](https://x.example) https://y.example";
    injectReview({ externalAnswer: words({ optionIdxs: null, text }) });
    await open("waiting");
    expect(answerText()).toBe(`外部回覆${text}`);
    expect(screen.getByTestId("external-answer").querySelector("a, strong")).toBeNull();
    expect(screen.queryByTestId("reply-option")).toBeNull();
    fireEvent.click(button("同意"));
    await waitFor(async () => expect((await stored()).status).toBe("answered"));
    expect((await stored()).answer).toBeNull();
    await waitFor(() => expect(screen.queryByTestId("external-confirm")).toBeNull());
  });

  it("另行決定 shows their answer above the options, can be cancelled, and sends the owner's own", async () => {
    injectReview();
    await open("waiting");
    swapBy("另行決定");
    expect(answerText()).toBe("外部回覆拿掉欄位");
    swapBy("取消");
    expect(button("同意")).toBeTruthy();
    swapBy("另行決定");
    fireEvent.click(screen.getAllByTestId("reply-option")[0]);
    await waitFor(async () => expect((await stored()).answer?.optionIdxs).toEqual([0]));
    expect((await stored()).externalAnswer).toEqual(words());
  });

  it("a secret they provided is masked, the eye shows and hides it, and approving the card takes it away", async () => {
    injectReview(SECRET);
    await open("waiting");
    expect(answerText()).toBe("外部回覆已提供••••••••••••");
    expect(screen.queryByTestId("reply-secret-box")).toBeNull();
    fireEvent.click(button("顯示內容"));
    await waitFor(() => expect(answerText()).toBe("外部回覆已提供mock-not-a-real-secret"));
    fireEvent.click(screen.getByTestId("external-secret-value"));
    expect(answerText(), "a click on the value does not fold the card").toBe("外部回覆已提供mock-not-a-real-secret");
    fireEvent.click(button("隱藏內容"));
    expect(answerText()).toBe("外部回覆已提供••••••••••••");
    fireEvent.click(button("顯示內容"));
    await screen.findByText("mock-not-a-real-secret");
    fireEvent.click(button("同意"));
    await waitFor(async () => expect((await stored()).secret?.state).toBe("provided"));
    await waitFor(() => expect(document.body.textContent).not.toContain("mock-not-a-real-secret"));
    expect(screen.queryByTestId("external-secret-toggle")).toBeNull();
  });

  it.each([
    ["the owner writes an answer", () => mockApi.answerReplyCard(CARD_ID, { text: "不用了", attachments: [] })],
    ["the card is voided", () => mockApi.expireReplyCard(CARD_ID)],
  ] as const)("a secret on show goes away when %s elsewhere", async (_, settle) => {
    injectReview(SECRET);
    await open("waiting");
    fireEvent.click(button("顯示內容"));
    await screen.findByText("mock-not-a-real-secret");
    await act(async () => void (await settle()));
    await waitFor(() => expect(document.body.textContent).not.toContain("mock-not-a-real-secret"));
    expect(screen.queryByTestId("external-secret-toggle")).toBeNull();
  });

  it("a confirmed answer reads 外部回覆; one the owner replaced shows both, with 重新決定 still there", async () => {
    injectConfirmed({ answer: { optionIdxs: [0], text: "", attachments: [] } });
    await open("answered");
    expect(answerText()).toBe("外部回覆拿掉欄位");
    expect(screen.getByTestId("final-answer").textContent).toBe("你選的AI 建議保留欄位");
    fireEvent.click(screen.getByText("查看當初選項"));
    expect(button("重新決定")).toBeTruthy();
  });

  it.each([
    ["they answered", () => injectReview(), "waiting", ["作廢"]],
    ["confirmed", () => injectConfirmed(), "answered", []],
  ] as const)("讓連結失效 on a card %s asks first, then stops only the link", async (_, seed, tab, left) => {
    // Without live updates the press itself has to change the card.
    vi.spyOn(mockApi, "subscribeEvents").mockReturnValue(() => {});
    seed();
    await open(tab);
    expect(strokesOf("讓連結失效")).toEqual(STRUCK_SHARE_ARROW);
    fireEvent.click(button("讓連結失效"));
    expect(screen.getByTestId("revoke-link-confirm").textContent).toBe(
      `讓「${TITLE}」的連結失效？對方會打不開連結，而且無法復原。取消讓連結失效`,
    );
    expect((await stored()).external!.link).toBe(LINK);
    fireEvent.click(screen.getByTestId("revoke-link-confirm-btn"));
    const want = menu([...left]);
    await waitFor(() => expect(headLabels(cardEl())).toEqual(want.filter((label) => label !== "選取文字")));
    await hold();
    expect(menuLabels()).toEqual(want);
    expect(answerText()).toBe("外部回覆拿掉欄位");
    expect(await stored()).toMatchObject({
      status: tab,
      external: { waitingFor: ASKED.waitingFor, link: null },
      externalAnswer: words(),
    });
  });

  it("a card whose link was disabled during the review is still approved or decided differently", async () => {
    injectReview();
    await open("waiting");
    fireEvent.click(button("讓連結失效"));
    fireEvent.click(screen.getByTestId("revoke-link-confirm-btn"));
    await waitFor(() => expect(headLabels(cardEl())).not.toContain("讓連結失效"));
    expect(button("另行決定")).toBeTruthy();
    fireEvent.click(button("同意"));
    await waitFor(async () => expect((await stored()).status).toBe("answered"));
  });

  it("a press on a card that changed meanwhile says so and shows it as it is now", async () => {
    // Without live updates only the refusal can bring the change.
    vi.spyOn(mockApi, "subscribeEvents").mockReturnValue(() => {});
    injectAsked();
    await open("external");
    await act(() => mockApi.answerExternalCard("tok", { optionIdxs: [1] }));
    expect(screen.queryByTestId("external-answer")).toBeNull();
    fireEvent.click(button("轉回一般請示卡"));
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
    await waitFor(() => expect(button("同意")).toBeTruthy());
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
    swapBy("取消");
    expect(button("同意")).toBeTruthy();
    swapBy("另行決定");
    expect(ticked()).toEqual(["false", "true", "false"]);
  });

  it("同意 on an answer that changed since does not go through; the new one shows, with a line, and can be approved", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // Without live updates only the refusal can bring the change.
    vi.spyOn(mockApi, "subscribeEvents").mockReturnValue(() => {});
    injectReview();
    await open("waiting");
    const seen = (await stored()).external!.answeredTs!;
    await act(async () => void (await mockApi.answerExternalCard("tok", { optionIdxs: [0], replaces: seen })));
    expect(answerText()).toBe("外部回覆拿掉欄位");
    expect(screen.queryByTestId("external-answer-changed")).toBeNull();
    fireEvent.click(button("同意"));
    await waitFor(() => expect(answerText()).toBe("外部回覆保留欄位"));
    expect(screen.getByTestId("external-answer-changed").textContent).toBe("對方剛才改了回覆，請再看一次");
    expect(screen.queryByText("這張卡剛才已經有變更，請先看最新的內容"), "said once, on the answer").toBeNull();
    expect(screen.queryByText("送出失敗，請稍後重試")).toBeNull();
    expect((await stored()).status).toBe("waiting");
    await approvable();
    fireEvent.click(button("同意"));
    await waitFor(async () => expect((await stored()).status).toBe("answered"));
    expect((await stored()).externalAnswer).toMatchObject({ optionIdxs: [0] });
  });

  it("同意 on a card that was settled elsewhere says that the card has changed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(mockApi, "subscribeEvents").mockReturnValue(() => {});
    injectReview();
    await open("waiting");
    await act(async () => void (await mockApi.answerReplyCard(CARD_ID, { text: "先留", attachments: [] })));
    fireEvent.click(button("同意"));
    expect(await screen.findByText("這張卡剛才已經有變更，請先看最新的內容")).toBeTruthy();
    expect((await stored()).answer?.text).toBe("先留");
  });

  it("an answer they change while the owner has the card open is replaced on the spot, says so, and cannot be approved for a moment", async () => {
    injectReview();
    await open("waiting");
    const seen = (await stored()).external!.answeredTs!;
    await act(async () => void (await mockApi.answerExternalCard("tok", { text: "改成這樣", replaces: seen })));
    await waitFor(() => expect(answerText()).toBe("外部回覆改成這樣"));
    expect(screen.getByTestId("external-answer-changed").textContent).toBe("對方剛才改了回覆，請再看一次");
    const confirm = vi.spyOn(mockApi, "confirmExternalAnswer");
    fireEvent.click(button("同意"));
    expect(confirm, "a press meant for the answer before").not.toHaveBeenCalled();
    expect(button("另行決定").disabled).toBe(false);
    await approvable();
    fireEvent.click(button("同意"));
    await waitFor(async () => expect((await stored()).status).toBe("answered"));
  });

  it("同意 rests for a whole second after the last of two quick changes", async () => {
    injectReview();
    await open("waiting");
    vi.useFakeTimers();
    const change = async (text: string) => {
      const { external } = await stored();
      await act(async () => void (await mockApi.answerExternalCard("tok", { text, replaces: external!.answeredTs! })));
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(answerText()).toBe(`外部回覆${text}`);
    };
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    await change("第二版");
    await pass(600);
    await change("第三版");
    await pass(900);
    expect(button("同意").disabled).toBe(true);
    await pass(100);
    expect(button("同意").disabled).toBe(false);
  });

  it("a secret on show is masked again once they replace it", async () => {
    injectReview(SECRET);
    await open("waiting");
    fireEvent.click(button("顯示內容"));
    await screen.findByText("mock-not-a-real-secret");
    const seen = (await stored()).external!.answeredTs!;
    await act(async () => void (await mockApi.provideExternalCardSecret("tok", "another", seen)));
    await waitFor(() => expect(answerText()).toBe("外部回覆已提供••••••••••••"));
  });

  it("under their answer stand a box for an addition, without a send button of its own, and the two buttons, whose words never change", async () => {
    injectReview();
    await open("waiting");
    const words = () => ["external-confirm", "external-override"].map((id) => screen.getByTestId(id).textContent);
    expect(box().placeholder).toBe(ADDITION_BOX);
    expect(cardEl().querySelector(".chat__send")).toBeNull();
    expect(screen.queryByTestId("reply-option")).toBeNull();
    expect(words()).toEqual(["同意", "另行決定"]);
    write("椅子最多 10 張");
    expect(words()).toEqual(["同意", "另行決定"]);
  });

  it("同意 with an empty box, or one with only spaces or a quote, approves without an addition", async () => {
    injectReview();
    await open("waiting");
    const confirm = vi.spyOn(mockApi, "confirmExternalAnswer");
    const seen = (await stored()).external!.answeredTs!;
    act(() => saveChatDraftQuote(replyCardAdditionDraftKey(CARD_ID), "保留"));
    expect(boxQuote()).toBe("引用原文保留");
    write("  ");
    fireEvent.click(button("同意"));
    await waitFor(async () => expect((await stored()).status).toBe("answered"));
    expect(confirm.mock.calls).toEqual([[CARD_ID, seen, undefined]]);
    expect((await stored()).answer).toBeNull();
    expect((await stored()).external!.ownerAdded).toBeUndefined();
    await waitFor(() => expect(hasUnsentInput()).toBe(false));
  });

  it("同意 with words, a file and a quote passes both on: the member reads their answer and the addition", async () => {
    injectReview();
    await open("waiting");
    act(() => saveChatDraftQuote(replyCardAdditionDraftKey(CARD_ID), "保留"));
    write(" 椅子最多 10 張 ");
    pickFile("座位表.pdf");
    await waitFor(() => expect(pickedFiles()).toEqual(["座位表.pdf"]));
    fireEvent.click(button("同意"));
    await waitFor(async () => expect((await stored()).status).toBe("answered"));
    const card = await stored();
    expect(card.answer).toMatchObject({ optionIdxs: null, text: "椅子最多 10 張", replyExcerpt: "保留" });
    expect(card.answer!.attachments.map((a) => a.filename)).toEqual(["座位表.pdf"]);
    expect(card.external!.ownerAdded).toBe(true);
    expect(card.externalAnswer).toEqual(words());
    await waitFor(() => expect(screen.queryByTestId("external-confirm")).toBeNull());
    expect(hasUnsentInput()).toBe(false);
  });

  it("Enter with something in the box presses 同意; in an empty box, or with Shift, it does nothing", async () => {
    injectReview();
    await open("waiting");
    const confirm = vi.spyOn(mockApi, "confirmExternalAnswer");
    const enter = (over: object = {}) => fireEvent.keyDown(box(), { key: "Enter", ...over });
    enter();
    act(() => saveChatDraftQuote(replyCardAdditionDraftKey(CARD_ID), "保留"));
    enter();
    write("椅子最多 10 張");
    enter({ shiftKey: true });
    enter({ isComposing: true });
    expect(confirm).not.toHaveBeenCalled();
    enter();
    await waitFor(async () => expect((await stored()).answer?.text).toBe("椅子最多 10 張"));
    expect((await stored()).external!.ownerAdded).toBe(true);
  });

  it("另行決定 takes the words, the file and the quote along to the answer, and 取消 brings them back", async () => {
    injectReview();
    await open("waiting");
    act(() => saveChatDraftQuote(replyCardAdditionDraftKey(CARD_ID), "保留"));
    write("不要，用白室");
    pickFile("座位表.pdf");
    await waitFor(() => expect(pickedFiles()).toEqual(["座位表.pdf"]));
    const held = () => [box().placeholder, box().value, pickedFiles(), boxQuote()];
    swapBy("另行決定");
    expect(screen.getAllByTestId("reply-option")).toHaveLength(2);
    expect(held()).toEqual([OVERRIDE_BOX, "不要，用白室", ["座位表.pdf"], "引用原文保留"]);
    swapBy("取消");
    expect(screen.queryByTestId("reply-option")).toBeNull();
    expect(held()).toEqual([ADDITION_BOX, "不要，用白室", ["座位表.pdf"], "引用原文保留"]);
    swapBy("另行決定");
    fireEvent.click(cardEl().querySelector(".chat__send")!);
    await waitFor(async () => expect((await stored()).answer?.text).toBe("不要，用白室"));
    expect((await stored()).external!.ownerAdded).toBeUndefined();
  });

  it("an unsent addition comes back as an addition, and an unsent override as an override, a quote alone included", async () => {
    injectReview();
    await open("waiting");
    write("不要，用白室");
    await reopen();
    expect([box().placeholder, box().value]).toEqual([ADDITION_BOX, "不要，用白室"]);
    expect(hasUnsentInput(), "it holds off a reload").toBe(true);
    swapBy("另行決定");
    await reopen();
    expect([box().placeholder, box().value]).toEqual([OVERRIDE_BOX, "不要，用白室"]);
    expect(screen.queryByTestId("external-confirm")).toBeNull();
    write("");
    act(() => saveChatDraftQuote(replyCardAnswerDraftKey(CARD_ID), "保留"));
    await reopen();
    expect([box().placeholder, boxQuote()]).toEqual([OVERRIDE_BOX, "引用原文保留"]);
    swapBy("取消");
    fireEvent.click(within(cardEl()).getByRole("button", { name: "取消引用" }));
    expect(hasUnsentInput()).toBe(false);
  });

  it.each([
    ["the station cannot be reached", () => vi.spyOn(mockApi, "confirmExternalAnswer").mockRejectedValueOnce(new TypeError("offline"))],
    ["a file cannot be uploaded", () => vi.spyOn(mockApi, "uploadAttachment").mockRejectedValueOnce(new TypeError("offline"))],
  ])("when %s it says so once, and everything the owner wrote is still in the box to send again", async (_, fail) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    injectReview();
    await open("waiting");
    act(() => saveChatDraftQuote(replyCardAdditionDraftKey(CARD_ID), "保留"));
    write("椅子最多 10 張");
    pickFile("座位表.pdf");
    await waitFor(() => expect(pickedFiles()).toEqual(["座位表.pdf"]));
    fail();
    fireEvent.click(button("同意"));
    expect(screen.getByTestId("outgoing-addition").textContent).toBe("你的補充椅子最多 10 張");
    expect([button("同意").disabled, button("另行決定").disabled]).toEqual([true, true]);
    expect(await screen.findAllByText("送出失敗，請稍後重試")).toHaveLength(1);
    expect([box().placeholder, box().value, pickedFiles(), boxQuote()]).toEqual([
      ADDITION_BOX,
      "椅子最多 10 張",
      ["座位表.pdf"],
      "引用原文保留",
    ]);
    expect((await stored()).status).toBe("waiting");
    fireEvent.click(button("同意"));
    await waitFor(async () => expect((await stored()).answer?.text).toBe("椅子最多 10 張"));
  });

  it("an answer that changes while the owner's file uploads is not approved: the words and the file are back in the box under the new one", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    injectReview();
    await open("waiting");
    write("椅子最多 10 張");
    pickFile("座位表.pdf");
    await waitFor(() => expect(pickedFiles()).toEqual(["座位表.pdf"]));
    const upload = mockApi.uploadAttachment;
    let uploaded = () => {};
    vi.spyOn(mockApi, "uploadAttachment").mockImplementationOnce(async (...file) => {
      await new Promise<void>((done) => (uploaded = done));
      return upload(...file);
    });
    fireEvent.click(button("同意"));
    const seen = (await stored()).external!.answeredTs!;
    await act(async () => void (await mockApi.answerExternalCard("tok", { optionIdxs: [0], replaces: seen })));
    await waitFor(() => expect(answerText()).toBe("外部回覆保留欄位"));
    await act(async () => uploaded());
    await waitFor(() => expect(screen.queryByTestId("outgoing-addition")).toBeNull());
    expect((await stored()).status).toBe("waiting");
    expect([box().value, pickedFiles()]).toEqual(["椅子最多 10 張", ["座位表.pdf"]]);
  });

  it("an addition the station refuses stays in the box while the card cannot be read again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    injectReview();
    await open("waiting");
    write("椅子最多 10 張");
    vi.spyOn(mockApi, "confirmExternalAnswer").mockRejectedValueOnce(new ApiError("http 409", 409, "conflict", ""));
    const unread = vi.spyOn(mockApi, "getReplyCard").mockRejectedValue(new TypeError("offline"));
    fireEvent.click(button("同意"));
    await waitFor(() => expect(screen.queryByTestId("outgoing-addition")).toBeNull());
    expect([box().placeholder, box().value]).toEqual([ADDITION_BOX, "椅子最多 10 張"]);
    unread.mockRestore();
    fireEvent.click(button("同意"));
    await waitFor(async () => expect((await stored()).answer?.text).toBe("椅子最多 10 張"));
  });

  it("an addition sent for an answer that changed since is not sent: it stays in the box under the new answer, and can go after a moment", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(mockApi, "subscribeEvents").mockReturnValue(() => {});
    injectReview();
    await open("waiting");
    write("椅子最多 10 張");
    const seen = (await stored()).external!.answeredTs!;
    await act(async () => void (await mockApi.answerExternalCard("tok", { optionIdxs: [0], replaces: seen })));
    fireEvent.click(button("同意"));
    await waitFor(() => expect(answerText()).toBe("外部回覆保留欄位"));
    await waitFor(() => expect(box()?.value).toBe("椅子最多 10 張"));
    expect(screen.getByTestId("external-answer-changed").textContent).toBe("對方剛才改了回覆，請再看一次");
    expect(button("同意").disabled).toBe(true);
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(box().value, "Enter is held back like the button").toBe("椅子最多 10 張");
    expect((await stored()).status).toBe("waiting");
    await approvable();
    fireEvent.click(button("同意"));
    await waitFor(async () => expect((await stored()).answer?.text).toBe("椅子最多 10 張"));
    expect((await stored()).externalAnswer).toMatchObject({ optionIdxs: [0] });
  });

  it.each([
    ["answered", () => mockApi.answerReplyCard(CARD_ID, { text: "先留", attachments: [] })],
    ["voided", () => mockApi.expireReplyCard(CARD_ID)],
  ] as const)("an addition still in the box when the card is %s elsewhere goes with the card and holds off no reload", async (_, settle) => {
    injectReview();
    await open("waiting");
    write("椅子最多 10 張");
    await act(async () => void (await settle()));
    await waitFor(() => expect(hasUnsentInput()).toBe(false));
  });

  it("disabling the link during the review leaves the addition in the box", async () => {
    injectReview();
    await open("waiting");
    write("椅子最多 10 張");
    fireEvent.click(button("讓連結失效"));
    fireEvent.click(screen.getByTestId("revoke-link-confirm-btn"));
    await waitFor(() => expect(headLabels(cardEl())).not.toContain("讓連結失效"));
    expect([box().placeholder, box().value]).toEqual([ADDITION_BOX, "椅子最多 10 張"]);
  });

  it("a secret from outside can be approved with an addition, and stays the member's to fetch", async () => {
    injectReview(SECRET);
    await open("waiting");
    write("只能用在測試環境");
    fireEvent.click(button("同意"));
    await waitFor(async () => expect((await stored()).secret?.state).toBe("provided"));
    expect((await stored()).answer?.text).toBe("只能用在測試環境");
    await waitFor(() => expect(screen.queryByTestId("external-confirm")).toBeNull());
  });

  it("另行決定 on a secret card shows the secret box, and the words typed before stand in the text box", async () => {
    injectReview(SECRET);
    await open("waiting");
    write("用舊的那把");
    swapBy("另行決定");
    expect(screen.getByTestId<HTMLTextAreaElement>("reply-secret-input").value).toBe("");
    expect([box().placeholder, box().value]).toEqual([OVERRIDE_BOX, "用舊的那把"]);
  });

  it("a settled card shows their answer, then the addition as 你的補充 with its quote and files, and 目前 marks what they picked", async () => {
    injectAdded({ answer: { ...ADDED, attachments: [...FILES.attachments] } });
    await open("answered");
    expect(answerText()).toBe("外部回覆拿掉欄位");
    expect(screen.getByTestId("owner-addition").textContent).toBe("你的補充椅子最多 10 張");
    expect(screen.getByTestId("owner-addition-quote").textContent).toBe("引用原文保留");
    expect(screen.queryByTestId("final-answer")).toBeNull();
    const files = screen.getByTestId("owner-addition-quote").nextElementSibling!;
    expect(files.querySelector("button")!.textContent).toBe("場地報價.pdf");
    const order = screen.getByTestId("external-answer").compareDocumentPosition(screen.getByTestId("owner-addition"));
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByText("查看當初選項"));
    expect(screen.getAllByTestId("reply-option").map((o) => o.textContent)).toEqual(["1保留欄位AI 建議", "2拿掉欄位目前"]);
  });

  it("重新決定 after an addition starts from an empty box without its quote, and replaces both", async () => {
    injectAdded();
    await open("answered");
    fireEvent.click(screen.getByText("查看當初選項"));
    fireEvent.click(button("重新決定"));
    expect([box().value, boxQuote()]).toEqual(["", null]);
    write("改用白室");
    fireEvent.click(cardEl().querySelector(".chat__send")!);
    await waitFor(() => expect(screen.queryByTestId("final-answer")?.textContent).toBe("你選的改用白室"));
    expect(screen.queryByTestId("owner-addition")).toBeNull();
    expect((await stored()).external!.ownerAdded).toBeUndefined();
  });

  it("a settled secret from outside shows the addition under its state", async () => {
    injectAdded({ ...SECRET, secret: { state: "provided", providedTs: now() - 30, retrievedTs: null, expiresTs: now() + 900 } });
    await open("answered");
    expect(screen.getByTestId("secret-face").textContent).toBe("外部回覆已提供");
    expect(screen.getByTestId("owner-addition").textContent).toBe("你的補充椅子最多 10 張");
    expect(screen.queryByTestId("external-answer")).toBeNull();
  });

  it("changing whom a settled card waited for leaves the addition an addition", async () => {
    injectAdded();
    await open("answered");
    edit();
    type("Bo");
    press("套用");
    await waitFor(() => expect(waitingFor()).toBe("等待外部對象Bo"));
    expect(screen.getByTestId("owner-addition").textContent).toBe("你的補充椅子最多 10 張");
  });

  it("同意 pressed twice passes the answer on once", async () => {
    injectReview();
    await open("waiting");
    let finish = () => {};
    const confirm = vi
      .spyOn(mockApi, "confirmExternalAnswer")
      .mockImplementation(() => new Promise((_, reject) => (finish = () => reject(new TypeError("offline")))));
    fireEvent.click(button("同意"));
    fireEvent.click(button("同意"));
    expect(confirm).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    await waitFor(() => expect(button("同意").disabled).toBe(false));
  });
});

it.each([
  ["external", () => injectAsked(), "外部請示卡 · 待外部回覆 + globe", "待外部回覆"],
  ["to confirm", () => injectReview(), "外部請示卡 · 待我審核 + globe", "待我審核"],
  ["ordinary", () => inject(), "待我回覆", "待我回覆"],
] as const)("a folded chat card leads with the same status icon and its tag: %s", async (_, put, icon, tag) => {
  put();
  page(<ChatRoom status="waiting" />);
  const row = await screen.findByTestId("chat-reply-card-expand");
  await waitFor(() => expect(iconOf(row)).toBe(icon));
  expect(kindOf(cardEl())).toBe(icon.endsWith("globe") ? "external" : "ordinary");
  expect(row.textContent).toBe(`${tag}${TITLE}`);
});

it("a settled task card folded back to its row keeps the status icon with its globe, and its tag", async () => {
  injectConfirmed();
  page(<TaskReplyCard replyCardId={CARD_ID} initialStatus="answered" />);
  fireEvent.click(screen.getByTestId("task-reply-card-expand"));
  await screen.findByText("背景");
  fireEvent.click(screen.getByTestId("task-reply-card-collapse"));
  const row = screen.getByTestId("task-reply-card-expand");
  expect(iconOf(row)).toBe("外部請示卡 · 已回覆 + globe");
  expect(kindOf(cardEl())).toBe("external");
  expect(row.textContent).toBe(`已回覆${TITLE}外部回覆 拿掉欄位`);
});

it.each([
  ["words", { ...ADDED, text: "椅子最多\n10 張" }, "外部回覆 拿掉欄位 你的補充 椅子最多\n10 張"],
  ["only a file", { ...ADDED, text: "", attachments: [...FILES.attachments] }, "外部回覆 拿掉欄位 你的補充 "],
])("folded, a task card with an addition of %s names it after their answer", async (_, answer, want) => {
  injectAdded({ answer });
  page(<TaskReplyCard replyCardId={CARD_ID} initialStatus="answered" />);
  fireEvent.click(screen.getByTestId("task-reply-card-expand"));
  await screen.findByText("背景");
  fireEvent.click(screen.getByTestId("task-reply-card-collapse"));
  expect(document.querySelector(".task-reply-card__collapsed-answer")!.textContent).toBe(want);
});

it("on a phone Enter breaks the line in the addition box, and only 同意 sends", async () => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: /max-width/.test(query),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
  try {
    injectReview();
    await surfaces[0].open("waiting");
    write("椅子最多 10 張");
    const confirm = vi.spyOn(mockApi, "confirmExternalAnswer");
    expect(fireEvent.keyDown(box(), { key: "Enter" }), "left to the box").toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.click(button("同意"));
    await waitFor(async () => expect((await stored()).answer?.text).toBe("椅子最多 10 張"));
  } finally {
    delete (window as unknown as { matchMedia?: unknown }).matchMedia;
  }
});

it("an addition that fails after the owner left the card is back in its box on return, as an addition", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  injectReview();
  const { open } = surfaces[0];
  await open("waiting");
  let fail = () => {};
  vi.spyOn(mockApi, "confirmExternalAnswer").mockImplementationOnce(
    () => new Promise((_, reject) => (fail = () => reject(new TypeError("offline")))),
  );
  write("椅子最多 10 張");
  fireEvent.click(button("同意"));
  await waitFor(() => expect(mockApi.confirmExternalAnswer).toHaveBeenCalled());
  cleanup();
  await act(async () => fail());
  expect(hasUnsentInput(), "it holds off a reload").toBe(true);
  await surfaces[1].open("waiting");
  expect([box().placeholder, box().value]).toEqual([ADDITION_BOX, "椅子最多 10 張"]);
});

it.each([
  ["answered", true, "外部請示卡 · 已回覆 + globe"],
  ["expired", true, "外部請示卡 · 已作廢 + globe"],
  ["answered", false, "已回覆"],
  ["expired", false, "已作廢"],
] as const)("a settled card nobody has opened is drawn from its message or step, without a read: %s, external %s", (status, external, icon) => {
  injectConfirmed();
  const read = vi.spyOn(mockApi, "getReplyCard");
  const chat = page(
    <ChatReplyCard replyCardId={CARD_ID} fallbackSummary={TITLE} initialStatus={status} initialExternal={external} />,
  );
  expect(iconOf(cardEl())).toBe(icon);
  expect(kindOf(cardEl())).toBe(external ? "external" : "ordinary");
  expect(screen.getByTestId("reply-card-state").textContent).toBe(status === "answered" ? "已回覆" : "已作廢");
  chat.unmount();
  page(<TaskReplyCard replyCardId={CARD_ID} fallbackSummary={TITLE} initialStatus={status} initialExternal={external} />);
  expect(iconOf(cardEl())).toBe(icon);
  expect(kindOf(cardEl())).toBe(external ? "external" : "ordinary");
  expect(screen.getByTestId("reply-card-state").textContent).toBe(status === "answered" ? "已回覆" : "已作廢");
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
  expect(screen.getByTestId("reply-card-state").textContent).toBe(word);
  ordinary.unmount();
  __resetMock();
  inject({ ...over, external: ASKED });
  page(<ChatRoom status={status} />);
  fireEvent.click(screen.getByTestId("chat-reply-card-expand"));
  await waitFor(() => expect(iconOf(cardEl())).toBe(`外部請示卡 · ${word} + globe`));
  expect(screen.getByTestId("reply-card-state").textContent).toBe(word);
});

it("the status icon is the person whether a card waits, is snoozed or is answered, with or without the globe", async () => {
  const drawingOf = (icon: React.ReactElement) => {
    const { container, unmount } = render(icon);
    const drawing = container.querySelector("svg")!.innerHTML;
    unmount();
    return drawing;
  };
  const person = drawingOf(<UserIcon />);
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
  const answered = page(<TaskReplyCard replyCardId={CARD_ID} initialStatus="answered" />);
  expect(statusDrawing()).toBe(person);
  answered.unmount();

  __resetMock();
  inject({ snoozedUntilTs: now() + 3600 });
  page(<ChatRoom status="waiting" />);
  await waitFor(() => expect(iconOf(cardEl())).toBe("已延後"));
  expect(statusDrawing()).toBe(person);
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

it("a chat card made external while folded, never read, shows its link and offers its new actions", async () => {
  inject();
  page(<ChatRoom status="waiting" />);
  const holdCardFolded = () => fireEvent.click(screen.getByTestId("hold-chat-card"));
  await waitFor(() => {
    holdCardFolded();
    expect(menuLabels()).toEqual(["轉成外部請示卡", "作廢"]);
  });
  choose("轉成外部請示卡");
  type("Amy");
  fireEvent.click(screen.getByTestId("make-external-confirm-btn"));
  await linkWindow();
  expect(shownLink()).toBe((await stored()).external!.link);
  closeWindow();
  holdCardFolded();
  expect(menuLabels()).toEqual(["外部請示卡的連結", "轉回一般請示卡", "作廢"]);
  expect(screen.getByTestId("chat-reply-card-expand")).toBeTruthy();
});

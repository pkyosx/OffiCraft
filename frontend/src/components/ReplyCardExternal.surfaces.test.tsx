// An external card reads and acts the same on the three surfaces that show one.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRef, useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { ChatMessagePressMenu, type PressMenuItem } from "./ChatMessagePressMenu";
import { ChatReplyCard } from "./ChatReplyCard";
import { TaskReplyCard } from "./TaskReplyCard";
import { RepliesPage } from "./RepliesPage";
import { ReplyCardsProvider } from "../hooks/useReplyCards";
import { __injectMockReplyCard, __resetMock, __setMockExternalBaseUrl, mockApi } from "../api/mock";
import type { ReplyCard } from "../api/adapter";
import { ApiError } from "../api/errors";
import { resetChatDrafts } from "../lib/chatDraftStore";
import { hasUnsentInput, trackPageTextFields } from "../lib/unsavedInput";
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
/** The box of the window that asks, before the card is external and later from its pencil. */
const waitingForBox = () => screen.getByRole<HTMLInputElement>("textbox", { name: "等待外部對象" });
const type = (value: string) => fireEvent.change(waitingForBox(), { target: { value } });
/** The row on the card. */
const waitingFor = () => screen.getByTestId("external-waiting-for").textContent;
const allowSwitch = () => within(cardEl()).getByRole<HTMLButtonElement>("switch", { name: "允許外部附件" });
const openSettings = () => fireEvent.click(button("外部請示卡設定"));
const pressInSettings = (name: string) =>
  fireEvent.click(within(screen.getByTestId("external-settings")).getByRole("button", { name }));
const answerText = () => screen.getByTestId("external-answer").textContent;
/** 核准送出 rests for a moment after the answer on screen changed. */
const approvable = () => waitFor(() => expect(button("核准送出").disabled).toBe(false), { timeout: 3000 });
const stored = () => mockApi.getReplyCard(CARD_ID);
const linkWindow = () => screen.findByTestId("share-link-dialog");
const shownLink = () => screen.getByTestId<HTMLInputElement>("share-link-url").value;
const linkWindowText = () => screen.getByTestId("share-link-dialog").textContent;
const closeWindow = () => fireEvent.click(screen.getByRole("button", { name: "關閉" }));
/** Where focus goes when the head's buttons are not on screen. */
const focusTarget = () =>
  document.querySelector(`[data-reply-card-id="${CARD_ID}"][tabindex], [data-reply-card-id="${CARD_ID}"] > button`) ?? document.body;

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
  vi.useRealTimers();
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
      "轉成外部請示卡取得連結者皆可回覆，無須登入。等待外部對象允許外部附件取消確認",
    );
    expect(waitingForBox().placeholder).toBe("名字或連結");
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

  it("a switch pressed just after they answered says that the card has changed, and can no longer be pressed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(mockApi, "subscribeEvents").mockReturnValue(() => {});
    injectAsked();
    await open("external");
    await act(() => mockApi.answerExternalCard("tok", { optionIdxs: [1] }));
    fireEvent.click(allowSwitch());
    expect(await screen.findByText("這張卡剛才已經有變更，請先看最新的內容")).toBeTruthy();
    await waitFor(() => expect(allowSwitch().disabled).toBe(true));
    expect(allowSwitch().getAttribute("aria-checked")).toBe("false");
  });

  it.each([
    ["they answered", () => injectReview({ external: ALLOWED }), "waiting"],
    ["confirmed", () => injectConfirmed({ external: ALLOWED }), "answered"],
  ] as const)("the switch of a card %s still shows how it stood, but cannot be pressed", async (_, seed, tab) => {
    seed();
    await open(tab);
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

  it("確認 and 儲存 wait for something to be filled in, and so does Enter", async () => {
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

    openSettings();
    type(" ");
    expect(confirm("external-settings-btn")).toBe(true);
    enter();
    expect(update).not.toHaveBeenCalled();
    expect(waitingForBox().value).toBe(" ");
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

  it("the pencil opens a window with the text to change, and focus comes back to it", async () => {
    injectAsked();
    await open("external");
    openSettings();
    expect(screen.getByTestId("external-settings").textContent).toBe("外部請示卡設定等待外部對象取消儲存");
    expect(waitingForBox().value).toBe(ASKED.waitingFor);
    expect(document.activeElement).toBe(waitingForBox());
    type("Cy");
    pressInSettings("儲存");
    await waitFor(() => expect(waitingFor()).toBe("等待外部對象Cy"));
    expect(screen.queryByTestId("external-settings")).toBeNull();
    expect((await stored()).external!.waitingFor).toBe("Cy");
    expect(document.activeElement).toBe(button("外部請示卡設定"));
    openSettings();
    type("Bo");
    fireEvent.submit(waitingForBox().closest("form")!);
    await waitFor(() => expect(waitingFor()).toBe("等待外部對象Bo"));
  });

  it.each([
    ["取消", () => pressInSettings("取消")],
    ["Esc", () => fireEvent.keyDown(waitingForBox(), { key: "Escape" })],
  ])("%s leaves the text as it was, and the card open", async (_, cancel) => {
    injectAsked();
    await open("external");
    openSettings();
    type("寫錯了");
    cancel();
    expect(screen.queryByTestId("external-settings")).toBeNull();
    expect(screen.getByText("背景")).toBeTruthy();
    expect(waitingFor()).toBe(`等待外部對象${ASKED.waitingFor}`);
    expect(document.activeElement).toBe(button("外部請示卡設定"));
    openSettings();
    expect(waitingForBox().value).toBe(ASKED.waitingFor);
    expect((await stored()).external!.waitingFor).toBe(ASKED.waitingFor);
  });

  it("a click beside the window or on its words keeps what was typed and the card open, and typed text holds off a reload", async () => {
    injectAsked();
    await open("external");
    const stop = trackPageTextFields();
    try {
      openSettings();
      expect(hasUnsentInput()).toBe(false);
      type("寫到一半");
      expect(hasUnsentInput()).toBe(true);
      const settings = screen.getByTestId("external-settings");
      for (const el of [settings, within(settings).getByText("等待外部對象"), within(settings).getByText("外部請示卡設定")]) {
        fireEvent.pointerDown(el);
        fireEvent.pointerUp(el);
        fireEvent.click(el);
      }
      expect(waitingForBox().value).toBe("寫到一半");
      expect(screen.getByText("背景")).toBeTruthy();
      pressInSettings("取消");
      expect(hasUnsentInput()).toBe(false);
    } finally {
      stop();
    }
  });

  it.each([
    ["isComposing", { isComposing: true }],
    ["keyCode 229, as Safari sends it", { keyCode: 229 }],
  ])("Enter and Esc that belong to an input method neither save nor close (%s)", async (_, ime) => {
    injectAsked();
    await open("external");
    openSettings();
    type("寫到一半");
    for (const key of ["Enter", "Escape"])
      expect(fireEvent.keyDown(waitingForBox(), { key, ...ime }), `${key} goes no further`).toBe(false);
    expect(waitingForBox().value).toBe("寫到一半");
    expect(fireEvent.keyDown(waitingForBox(), { key: "Enter" }), "a plain Enter saves").toBe(true);
  });

  it("saved twice at once it is sent once, and cannot change on its way", async () => {
    injectAsked();
    await open("external");
    const send = vi.spyOn(mockApi, "updateReplyCardExternal");
    openSettings();
    type("Bo");
    const form = waitingForBox().closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    fireEvent.keyDown(waitingForBox(), { key: "Escape" });
    expect(waitingForBox().readOnly).toBe(true);
    await waitFor(() => expect(waitingFor()).toBe("等待外部對象Bo"));
    expect(send.mock.calls).toEqual([[CARD_ID, { waitingFor: "Bo" }]]);
  });

  it("saved on a card that changed meanwhile, the window closes and the card says so", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    injectAsked();
    await open("external");
    vi.spyOn(mockApi, "updateReplyCardExternal").mockRejectedValue(new ApiError("http 409", 409, "conflict", ""));
    openSettings();
    type("晚了");
    pressInSettings("儲存");
    expect(await screen.findByText("這張卡剛才已經有變更，請先看最新的內容")).toBeTruthy();
    expect(screen.queryByTestId("external-settings")).toBeNull();
    expect(document.activeElement).toBe(button("外部請示卡設定"));
  });

  it("what could not be saved stays in the window, with the reason", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    injectAsked();
    await open("external");
    vi.spyOn(mockApi, "updateReplyCardExternal").mockRejectedValue(new TypeError("offline"));
    openSettings();
    type("Bo");
    pressInSettings("儲存");
    expect(await within(screen.getByTestId("external-settings")).findByText("儲存失敗，請稍後重試")).toBeTruthy();
    expect(waitingForBox().value).toBe("Bo");
    expect(waitingForBox().readOnly).toBe(false);
  });

  it.each([
    ["under review", () => injectReview(), "waiting"],
    ["answered", () => injectConfirmed(), "answered"],
    ["expired", () => inject({ external: { ...ASKED, link: null }, status: "expired", expiredTs: now() - 30 }), "answered"],
  ] as const)("once the card is %s whom it waits for can still change", async (_, put, tab) => {
    put();
    await open(tab);
    openSettings();
    type("Bo");
    pressInSettings("儲存");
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
    fireEvent.click(button("核准送出"));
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

  it("a card whose link was disabled during the review is still approved or decided anew", async () => {
    injectReview();
    await open("waiting");
    fireEvent.click(button("讓連結失效"));
    fireEvent.click(screen.getByTestId("revoke-link-confirm-btn"));
    await waitFor(() => expect(headLabels(cardEl())).not.toContain("讓連結失效"));
    expect(button("重新決定")).toBeTruthy();
    fireEvent.click(button("核准送出"));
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

  it("核准送出 on an answer that changed since does not go through; the new one shows, with a line, and can be approved", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // Without live updates only the refusal can bring the change.
    vi.spyOn(mockApi, "subscribeEvents").mockReturnValue(() => {});
    injectReview();
    await open("waiting");
    const seen = (await stored()).external!.answeredTs!;
    await act(async () => void (await mockApi.answerExternalCard("tok", { optionIdxs: [0], replaces: seen })));
    expect(answerText()).toBe("外部回覆拿掉欄位");
    expect(screen.queryByTestId("external-answer-changed")).toBeNull();
    fireEvent.click(button("核准送出"));
    await waitFor(() => expect(answerText()).toBe("外部回覆保留欄位"));
    expect(screen.getByTestId("external-answer-changed").textContent).toBe("對方剛才改了回覆，請再看一次");
    expect(screen.queryByText("這張卡剛才已經有變更，請先看最新的內容"), "said once, on the answer").toBeNull();
    expect(screen.queryByText("核准送出失敗，請稍後重試")).toBeNull();
    expect((await stored()).status).toBe("waiting");
    await approvable();
    fireEvent.click(button("核准送出"));
    await waitFor(async () => expect((await stored()).status).toBe("answered"));
    expect((await stored()).externalAnswer).toMatchObject({ optionIdxs: [0] });
  });

  it("核准送出 on a card that was settled elsewhere says that the card has changed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(mockApi, "subscribeEvents").mockReturnValue(() => {});
    injectReview();
    await open("waiting");
    await act(async () => void (await mockApi.answerReplyCard(CARD_ID, { text: "先留", attachments: [] })));
    fireEvent.click(button("核准送出"));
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
    fireEvent.click(button("核准送出"));
    expect(confirm, "a press meant for the answer before").not.toHaveBeenCalled();
    expect(button("重新決定").disabled).toBe(false);
    await approvable();
    fireEvent.click(button("核准送出"));
    await waitFor(async () => expect((await stored()).status).toBe("answered"));
  });

  it("核准送出 rests for a whole second after the last of two quick changes", async () => {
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
    expect(button("核准送出").disabled).toBe(true);
    await pass(100);
    expect(button("核准送出").disabled).toBe(false);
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

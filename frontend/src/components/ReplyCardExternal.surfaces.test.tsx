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
import { selectRepliesTab } from "../test/tasksFilter";

const CARD_ID = "rc-aaaaaaaaaaaa";
const LINK = "https://station.example/ask#tok";
const TITLE = "要不要保留欄位？";
const now = () => Date.now() / 1000;
const ASKED = {
  message: "麻煩你了\n**週五前**",
  internalNote: "請 Amy 回覆，在 [討論串](https://slack.example/x)",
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
  const [open, setOpen] = useState(false);
  return (
    <>
      <ChatReplyCard
        replyCardId={CARD_ID}
        fallbackSummary={TITLE}
        initialStatus={status}
        pressItemsRef={items}
        openPressMenu={() => setOpen(true)}
      />
      <button type="button" data-testid="hold-chat-card" onClick={() => setOpen(true)} />
      {open && <ChatMessagePressMenu items={items.current.get(CARD_ID) ?? []} onClose={() => setOpen(false)} />}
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
        ...(waiting ? ["稍後再看"] : []),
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
const textBox = (name: string) => screen.getByRole<HTMLTextAreaElement>("textbox", { name });
const answerText = () => screen.getByTestId("external-answer").textContent;
const stored = () => mockApi.getReplyCard(CARD_ID);

let clipboard: string[];
beforeEach(() => {
  __resetMock();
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

describe.each(surfaces)("$name", ({ open, hold, menu }) => {
  // The head's buttons and the menu a touch-only screen has in their place are
  // the same list, so neither can lose an action the other has.
  it.each([
    ["an ordinary card", () => inject(), "waiting", ["轉出", "作廢"]],
    ["one waiting for someone outside", injectAsked, "external", ["複製外部連結", "轉回", "作廢"]],
    ["one they answered", () => injectReview(), "waiting", ["作廢"]],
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

  it("轉出 from the menu asks for the two texts in a sheet, then the menu is back with the link to copy and 轉回", async () => {
    inject();
    await open("waiting");
    await hold();
    choose("轉出");
    const sheet = await screen.findByTestId(`make-external-menu-${CARD_ID}`);
    expect(sheet.getAttribute("aria-modal")).toBe("true");
    expect(within(sheet).getByText("轉出給外部的人")).toBeTruthy();
    expect(within(sheet).getByText("選填，對方看得到")).toBeTruthy();
    expect(within(sheet).getByText("選填，只有你和成員看得到")).toBeTruthy();
    fireEvent.change(within(sheet).getByRole("textbox", { name: "給對方的話" }), {
      target: { value: " 我是 Eva\n謝謝 " },
    });
    fireEvent.change(within(sheet).getByRole("textbox", { name: "內部備註" }), {
      target: { value: " 請 Amy 回覆 " },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "轉出" }), { detail: 0 });
    await waitFor(() => expect(menuLabels()).toEqual(menu(["複製外部連結", "轉回", "作廢"])));
    expect(screen.queryByTestId(`make-external-menu-${CARD_ID}`)).toBeNull();
    expect(screen.getByTestId("external-message").textContent).toBe("給對方的話我是 Eva\n謝謝");
    expect(screen.getByTestId("internal-note").textContent).toBe("內部備註請 Amy 回覆");
    expect(cardEl().querySelector('[data-testid="reply-status-icon"]')!.getAttribute("aria-label")).toBe("等待外部");
    const { external } = await stored();
    choose("複製外部連結");
    await waitFor(() => expect(clipboard).toEqual([external!.link]));
  });

  it("轉出 from its button leaves the copy and 轉回 buttons in its place", async () => {
    inject();
    const card = await open("waiting");
    fireEvent.click(button("轉出"));
    fireEvent.click(screen.getByTestId("external-texts-apply"));
    await waitFor(() => expect(headLabels(card).slice(0, 2)).toEqual(["複製外部連結", "轉回"]));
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
      "站台還沒有別人打得開的網址。請改用對外的 https 網址打開主控台，再轉出。",
    );
    expect(textBox("給對方的話").value).toBe("麻煩你了");
  });

  it("shows the message as plain text and the internal note with links to click", async () => {
    injectAsked();
    await open("external");
    const message = screen.getByTestId("external-message");
    expect(message.textContent).toBe("給對方的話麻煩你了\n**週五前**");
    expect(message.querySelector("strong")).toBeNull();
    const note = screen.getByTestId("internal-note");
    expect(note.textContent).toBe("內部備註請 Amy 回覆，在 討論串");
    expect(note.querySelector("a")!.getAttribute("href")).toBe("https://slack.example/x");
  });

  it("while it waits each text can change on its own; an empty one is a button that adds it", async () => {
    injectAsked();
    await open("external");
    fireEvent.click(button("修改給對方的話"));
    expect(textBox("給對方的話").value).toBe(ASKED.message);
    fireEvent.change(textBox("給對方的話"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(screen.queryByTestId("external-message")).toBeNull());
    expect((await stored()).external).toMatchObject({ message: "", internalNote: ASKED.internalNote });
    expect(button("加上給對方的話").textContent).toBe("+ 給對方的話");
    fireEvent.click(button("加上給對方的話"));
    fireEvent.change(textBox("給對方的話"), { target: { value: "拜託" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(screen.getByTestId("external-message").textContent).toBe("給對方的話拜託"));
  });

  it("once they answered the message is fixed, and the internal note can still change", async () => {
    injectReview();
    await open("waiting");
    expect(screen.getByTestId("external-message").querySelector("button")).toBeNull();
    fireEvent.click(button("修改內部備註"));
    fireEvent.change(textBox("內部備註"), { target: { value: "已收到" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(screen.getByTestId("internal-note").textContent).toBe("內部備註已收到"));
    expect((await stored()).external!.internalNote).toBe("已收到");
  });

  it("an empty message can no longer be added once they answered", async () => {
    injectReview({ external: { ...ASKED, message: "", internalNote: "", answeredTs: now() - 60 } });
    await open("waiting");
    expect(button("加上內部備註")).toBeTruthy();
    expect(within(cardEl()).queryByRole("button", { name: "加上給對方的話" })).toBeNull();
  });

  it("while it waits the owner can answer himself", async () => {
    injectAsked();
    await open("external");
    fireEvent.click(screen.getAllByTestId("reply-option")[0]);
    await waitFor(async () => expect((await stored()).answer?.optionIdxs).toEqual([0]));
    expect((await stored()).externalAnswer ?? null).toBeNull();
  });

  it("轉回 asks first, then the card is an ordinary one again", async () => {
    injectAsked();
    await open("external");
    fireEvent.click(button("轉回"));
    const modal = screen.getByTestId("turn-back-confirm");
    expect(modal.textContent).toBe(`把「${TITLE}」轉回一般請示卡？對外連結和附件會立刻失效。取消轉回`);
    expect((await stored()).external).not.toBeNull();
    fireEvent.click(screen.getByTestId("turn-back-confirm-btn"));
    await waitFor(() => expect(button("轉出")).toBeTruthy());
    expect(screen.queryByTestId("external-message")).toBeNull();
    expect(screen.queryByTestId("internal-note")).toBeNull();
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

  it("their answer says 外部回覆 and never who, as plain text, and 確認送出 passes it on", async () => {
    const text = "**先留著** [點我](https://x.example) https://y.example";
    injectReview({ externalAnswer: words({ optionIdxs: null, text }) });
    await open("waiting");
    expect(answerText()).toBe(`外部回覆${text}`);
    expect(screen.getByTestId("external-answer").querySelector("a, strong")).toBeNull();
    expect(screen.queryByTestId("reply-option")).toBeNull();
    fireEvent.click(button("確認送出"));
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
    expect(button("確認送出")).toBeTruthy();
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
    fireEvent.click(button("確認送出"));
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
    injectAsked();
    await open("external");
    vi.spyOn(mockApi, "turnBackExternalReplyCard").mockRejectedValue(new ApiError("x", 409, "", ""));
    fireEvent.click(button("轉回"));
    fireEvent.click(screen.getByTestId("turn-back-confirm-btn"));
    expect(await screen.findByText("這張卡剛才已經有變更，請先看最新的內容")).toBeTruthy();
    expect(screen.queryByTestId("turn-back-confirm")).toBeNull();
  });
});

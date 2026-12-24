import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { __injectMockReplyCard, __resetMock, mockApi } from "../api/mock";
import type { ReplyCard } from "../api/adapter";
import { setToken } from "../api/auth";
import { ApiError } from "../api/errors";
import { ExternalAskPage } from "./ExternalAskPage";

const theme = vi.hoisted(() => ({ windows: [] as object[], picture: vi.fn() }));
vi.mock("../lib/seasonalTheme", () => ({
  get SEASONAL_WINDOWS() {
    return theme.windows;
  },
}));
vi.mock("../lib/bundledBuiltinThemes", () => ({ loadBundledBuiltinTheme: theme.picture }));

const TOKEN = "t".repeat(64);
const now = () => Date.now() / 1000;

function mkCard(over: Partial<ReplyCard> = {}, token = TOKEN): ReplyCard {
  return {
    id: `rc-${token.slice(0, 6)}`,
    from: "mira",
    kind: "decision",
    summary: "要不要保留「客戶代碼」？",
    body: "拿掉後欄位比較**少**。",
    options: [
      { text: "保留欄位", aiPick: true },
      { text: "拿掉欄位", aiPick: false },
    ],
    selectMode: "single",
    status: "waiting",
    attachments: [],
    createdTs: now() - 60,
    answeredTs: null,
    chatMessageId: "msg-1",
    answer: null,
    external: {
      message: "我是 Eva\n**週五前**回覆就可以",
      externalNote: "請 Amy 回覆",
      answeredTs: null,
      link: `https://station.example/ask#${token}`,
    },
    ...over,
  };
}

function renderPage(token = TOKEN, language: "zh" | "en" = "zh") {
  window.history.replaceState({}, "", `/ask${token ? `#${token}` : ""}`);
  return render(
    <I18nProvider visitorLanguage={language}>
      <ExternalAskPage />
    </I18nProvider>,
  );
}

const storedAnswer = async (id = "rc-tttttt") => (await mockApi.getReplyCard(id)).externalAnswer;
const option = (i: number) => screen.getAllByTestId<HTMLButtonElement>("reply-option")[i];
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "其他想法，直接寫在這裡…" });
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "送出" });
/** The card, once read. */
const shown = (state: string) =>
  waitFor(() => {
    const el = screen.getByTestId("ask-card");
    expect(el.dataset.state).toBe(state);
    return el;
  });
const answerText = () => screen.getByTestId("ask-your-answer").textContent;
const statusText = () => screen.getByTestId("ask-status").textContent;
const greeting = () => screen.queryByTestId("ask-greeting")?.textContent ?? null;
const root = document.documentElement;
const cardColour = () => root.style.getPropertyValue("--color-card");
const PASTEL_CARD = "#ffffff";
const picked = (over: object = {}) => ({ optionIdxs: [1], text: "", secretProvided: false, ...over });
const SECRET = {
  kind: "secret",
  options: [],
  secret: { state: "waiting", providedTs: null, retrievedTs: null, expiresTs: null },
} as const satisfies Partial<ReplyCard>;

beforeEach(() => {
  __resetMock();
  localStorage.clear();
  theme.windows = [];
  theme.picture.mockReset().mockResolvedValue({
    id: "x",
    name: "x",
    colors: {},
    backgrounds: { canvas: "data:image/webp;base64,sea" },
  });
  HTMLImageElement.prototype.decode = () => Promise.resolve();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.history.replaceState({}, "", "/");
});

describe("an open question", () => {
  it("shows the message, the question and the options, and nothing that says who is asking", async () => {
    __injectMockReplyCard(mkCard());
    renderPage();
    const card = await shown("open");
    expect(greeting(), "the message stands in its place").toBeNull();
    expect(statusText()).toBe("待回覆");
    const message = screen.getByTestId("ask-message");
    expect(message.textContent).toBe("我是 Eva\n**週五前**回覆就可以");
    expect(message.childElementCount, "plain text").toBe(0);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("要不要保留「客戶代碼」？");
    expect(card.querySelector(".reply-card__body strong")?.textContent).toBe("少");
    expect([option(0), option(1)].map((o) => o.textContent)).toEqual(["1保留欄位AI 建議", "2拿掉欄位"]);
    expect([...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
      "1保留欄位AI 建議",
      "2拿掉欄位",
      "送出",
    ]);
    const all = document.title + document.body.innerHTML;
    for (const hidden of ["Mira", "mira", "Amy", "rc-"]) expect(all).not.toContain(hidden);
    expect(document.title).toBe("回覆問題");
  });

  it("without a message the octopus greets, and thanks for the answer", async () => {
    __injectMockReplyCard(mkCard({ external: { ...mkCard().external!, message: "" } }));
    renderPage();
    await shown("open");
    expect(screen.queryByTestId("ask-message")).toBeNull();
    expect(greeting()).toBe("有個問題想請你回覆");
    fireEvent.click(option(1));
    await shown("review");
    expect(greeting()).toBe("謝謝你的回覆！");
    expect(statusText()).toBe("審核中");
  });

  it("ends the card with a line and a link to OffiCraft under it", async () => {
    __injectMockReplyCard(mkCard());
    renderPage();
    await shown("open");
    const footer = screen.getByTestId("ask-footer");
    expect(screen.getByTestId("ask-card").lastElementChild).toBe(footer);
    expect(footer.previousElementSibling).toBe(screen.getByRole("separator"));
    expect(footer.textContent).toBe("打造你自己的 AI 辦公室");
    const link = footer.querySelector("a")!;
    expect([link.getAttribute("href"), link.target, link.rel]).toEqual([
      "https://github.com/pkyosx/OffiCraft",
      "_blank",
      "noopener noreferrer",
    ]);
  });

  it("a link to the station is text in the title and the body, on the address members use too", async () => {
    const links = "[T-1](/#tasks/T-1) [T-2](http://127.0.0.1:8770/#tasks/T-2) [規格](https://example.org/x)";
    __injectMockReplyCard(mkCard({ summary: links, body: links }));
    renderPage();
    await shown("open");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("T-1 T-2 規格");
    expect([...document.querySelectorAll(".doc-md a")].map((a) => a.getAttribute("href"))).toEqual([
      "https://example.org/x",
      "https://example.org/x",
    ]);
  });

  it("speaks the language it is given, not the one this browser stored", async () => {
    localStorage.setItem("oc.language", "zh");
    __injectMockReplyCard(mkCard());
    renderPage(TOKEN, "en");
    await shown("open");
    expect(statusText()).toBe("Awaiting your reply");
    expect(screen.getByTestId("ask-footer").textContent).toBe(
      "Craft your own AI office",
    );
  });

  it.each([["in"], ["out of"]])("leaves what this browser stored of its own themes alone, %s season", async (when) => {
    if (when === "in")
      theme.windows = [{ id: "festive", start: new Date(2000, 0, 1), end: new Date(2100, 0, 1), load: () => new Promise(() => {}) }];
    localStorage.setItem("oc.seasonalPaint", "the owner's own cache");
    __injectMockReplyCard(mkCard());
    renderPage();
    await shown("open");
    expect(localStorage.getItem("oc.seasonalPaint")).toBe("the owner's own cache");
  });

  it("reads no setting and follows no event of the station, even in a signed-in browser", async () => {
    setToken("owner-token");
    const follow = vi.spyOn(mockApi, "subscribeEvents");
    const settings = vi.spyOn(mockApi, "getServerSettings");
    __injectMockReplyCard(mkCard());
    renderPage();
    await shown("open");
    expect(follow).not.toHaveBeenCalled();
    expect(settings).not.toHaveBeenCalled();
  });

  it("a single card's option is sent on the click, and the card then shows it as under review", async () => {
    __injectMockReplyCard(mkCard());
    renderPage();
    await shown("open");
    expect(send().disabled).toBe(true);
    fireEvent.click(option(1));
    await shown("review");
    expect(await storedAnswer()).toEqual(picked());
    expect(statusText()).toBe("審核中");
    expect(answerText()).toBe("你的回覆拿掉欄位");
    expect(screen.getByTestId("ask-message").textContent, "still there after the answer").toBe("我是 Eva\n**週五前**回覆就可以");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("typed words are an answer of their own, sent with the button and shown as plain text", async () => {
    __injectMockReplyCard(mkCard());
    renderPage();
    await shown("open");
    type(" **之後**再說 ");
    fireEvent.click(send());
    await shown("review");
    expect(await storedAnswer()).toEqual(picked({ optionIdxs: null, text: "**之後**再說" }));
    expect(answerText()).toBe("你的回覆**之後**再說");
  });

  it("words already typed go along with a single card's option", async () => {
    __injectMockReplyCard(mkCard());
    renderPage();
    await shown("open");
    type("一月再說");
    fireEvent.click(option(1));
    await shown("review");
    expect(await storedAnswer()).toEqual(picked({ text: "一月再說" }));
  });

  it("a multi card collects options and a text, and sends them together", async () => {
    __injectMockReplyCard(mkCard({ selectMode: "multi" }));
    renderPage();
    await shown("open");
    fireEvent.click(option(1));
    type(" 也要統編 ");
    fireEvent.click(send());
    await shown("review");
    expect(await storedAnswer()).toEqual(picked({ optionIdxs: [0, 1], text: "也要統編" }));
  });

  it("counts characters, not UTF-16 units, and refuses a text over the limit", async () => {
    __injectMockReplyCard(mkCard());
    renderPage();
    await shown("open");
    type("😀".repeat(2000));
    expect(send().disabled).toBe(false);
    type("😀".repeat(2001));
    expect(screen.getByTestId("ask-too-long").textContent).toBe("最多 2,000 字");
    expect(send().disabled).toBe(true);
  });

  it("a secret card takes the value or words, and shows only that it was provided", async () => {
    __injectMockReplyCard(mkCard(SECRET));
    renderPage();
    await shown("open");
    expect(box()).toBeTruthy();
    fireEvent.change(screen.getByTestId("reply-secret-input"), { target: { value: "sk-top" } });
    fireEvent.click(screen.getByTestId("reply-secret-send"));
    const card = await shown("review");
    expect(answerText()).toBe("你的回覆已提供");
    expect(card.innerHTML).not.toContain("sk-top");
    expect(await storedAnswer()).toEqual(picked({ optionIdxs: null, secretProvided: true }));
  });

  it("shows links to this station as text and keeps the others", async () => {
    __injectMockReplyCard(
      mkCard({
        body: `[任務](/#tasks/T-1) [全址](${window.location.origin}/#tasks/T-2) ${window.location.origin}/x /diff?before=att-0123456789ab&after=att-ba9876543210 [外部](https://example.com/a)`,
      }),
    );
    renderPage();
    await shown("open");
    expect([...document.querySelectorAll(".doc-md a")].map((a) => a.getAttribute("href"))).toEqual(["https://example.com/a"]);
    expect(document.querySelector(".reply-card__body")!.textContent).toContain("任務 全址");
  });

  it("opens attachments at their served address in a new tab, with no referrer", async () => {
    __injectMockReplyCard(
      mkCard({
        attachments: [
          { id: "att-1", filename: "page.html", mime: "text/html", isImage: false, url: "/api/external-cards/x/attachments/att-1" },
          { id: "att-2", filename: "圖.png", mime: "image/png", isImage: true, url: "/api/external-cards/x/attachments/att-2" },
        ],
      }),
    );
    renderPage();
    await shown("open");
    expect(
      [...document.querySelectorAll(".reply-card__answer-atts a")].map((a) => [a.getAttribute("href"), a.getAttribute("target"), a.getAttribute("rel")]),
    ).toEqual([
      ["/api/external-cards/x/attachments/att-1", "_blank", "noopener noreferrer"],
      ["/api/external-cards/x/attachments/att-2", "_blank", "noopener noreferrer"],
    ]);
  });
});

describe("a card that was settled", () => {
  const settled = (over: Partial<ReplyCard>) => mkCard({ status: "answered", answeredTs: now() - 30, ...over });

  it("reads the same whether the owner confirmed the reader's answer or decided otherwise", async () => {
    const seen: string[] = [];
    for (const answer of [null, { optionIdxs: [0], text: "先留", attachments: [] }]) {
      __resetMock();
      __injectMockReplyCard(settled({ externalAnswer: picked(), answer }));
      const { unmount } = renderPage();
      await shown("handled");
      expect(screen.getByTestId("ask-message").textContent).toBe("我是 Eva\n**週五前**回覆就可以");
      expect(answerText()).toBe("你的回覆拿掉欄位");
      expect(statusText()).toBe("已處理");
      expect(screen.queryByRole("textbox")).toBeNull();
      seen.push(document.querySelector(".ask")!.innerHTML);
      unmount();
    }
    expect(seen[1]).toBe(seen[0]);
  });

  it("answered by the owner first: the card with options nobody can pick, and not what the owner answered", async () => {
    const card = settled({ answer: { optionIdxs: [0], text: "先留", attachments: [] } });
    __injectMockReplyCard(card);
    renderPage();
    await shown("taken");
    expect(statusText()).toBe("負責人已回覆");
    expect(screen.getByTestId("ask-message").textContent).toBe("我是 Eva\n**週五前**回覆就可以");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("要不要保留「客戶代碼」？");
    const options = screen.getAllByTestId<HTMLButtonElement>("reply-option");
    expect(options).toHaveLength(card.options.length);
    for (const o of options) {
      expect(o.disabled).toBe(true);
      expect(o.className).not.toContain("current");
    }
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.querySelector(".ask")!.textContent).not.toContain("先留");
  });

  it("answered by the owner first, without a message: the octopus thanks nobody for an answer", async () => {
    __injectMockReplyCard(
      settled({
        external: { ...mkCard().external!, message: "" },
        answer: { optionIdxs: [0], text: "", attachments: [] },
      }),
    );
    renderPage();
    await shown("taken");
    expect(greeting()).toBe("這個問題已經有答案了，謝謝你！");
  });
});

describe("the look", () => {
  const noon = () => vi.useFakeTimers({ now: new Date("2030-05-01T12:00:00"), toFake: ["Date"] });

  it("is the station's theme at the reader's time, with the picture once it can be drawn", async () => {
    noon();
    let drawn = () => {};
    HTMLImageElement.prototype.decode = () => new Promise((done) => (drawn = done));
    __injectMockReplyCard(mkCard());
    renderPage();
    expect(screen.getByTestId("ask-loading")).toBeTruthy();
    expect(cardColour(), "before the card is read").toBe(PASTEL_CARD);
    await screen.findByTestId("ask-card");
    expect(cardColour()).toBe("#fffdf8");
    expect(root.style.getPropertyValue("--color-text")).toBe("#4a2f4f");
    expect(screen.queryByTestId("ask-backdrop")).toBeNull();
    await waitFor(() => expect(theme.picture.mock.calls).toEqual([["officraft-illustrated-noon"]]));
    await act(async () => {
      await Promise.resolve();
      drawn();
    });
    const { style } = await screen.findByTestId("ask-backdrop");
    expect([style.backgroundImage, style.backgroundSize]).toEqual(['url("data:image/webp;base64,sea")', "cover"]);
  });

  it("keeps the colours when the picture fails", async () => {
    noon();
    theme.picture.mockRejectedValue(new TypeError("offline"));
    __injectMockReplyCard(mkCard());
    renderPage();
    await shown("open");
    await waitFor(() => expect(theme.picture).toHaveBeenCalled());
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(cardColour()).toBe("#fffdf8");
    expect(screen.queryByTestId("ask-backdrop")).toBeNull();
  });

  it("stays through the answer without reading the picture again", async () => {
    noon();
    __injectMockReplyCard(mkCard());
    renderPage();
    await shown("open");
    const backdrop = await screen.findByTestId("ask-backdrop");
    fireEvent.click(option(1));
    await shown("review");
    expect(screen.getByTestId("ask-backdrop")).toBe(backdrop);
    expect(theme.picture).toHaveBeenCalledTimes(1);
    expect(cardColour()).toBe("#fffdf8");
  });

  it.each([
    ["the station chose it", () => mockApi.patchServerSettings({ externalCardLook: "pastel" })],
    ["the theme has no background", () => mockApi.patchServerSettings({ displayTheme: "office", displayThemeSchedule: [] })],
  ])("is the pastel one when %s", async (_, choose) => {
    await choose();
    __injectMockReplyCard(mkCard());
    renderPage();
    await shown("open");
    expect(cardColour()).toBe(PASTEL_CARD);
    expect(root.style.getPropertyValue("--canvas-bg-image")).toContain("linear-gradient");
    expect(theme.picture).not.toHaveBeenCalled();
  });

  it("is the pastel one for a link that no longer works", async () => {
    __injectMockReplyCard(mkCard({ status: "expired", expiredTs: 1 }));
    renderPage();
    await screen.findByTestId("ask-closed");
    expect(cardColour()).toBe(PASTEL_CARD);
    expect(screen.getByTestId("ask-footer")).toBeTruthy();
  });
});

describe("a link that takes no answer", () => {
  it("a voided card, an unknown link and an address that lost its token read the same", async () => {
    const read = vi.spyOn(mockApi, "getExternalCard");
    __injectMockReplyCard(mkCard({ status: "expired", expiredTs: 1 }));
    for (const token of [TOKEN, "nope", ""]) {
      const { unmount } = renderPage(token);
      expect((await screen.findByTestId("ask-closed")).textContent).toBe(
        "這個連結已經失效如果還需要回覆，請聯絡傳連結給你的人。打造你自己的 AI 辦公室",
      );
      unmount();
    }
    expect(read.mock.calls, "nothing to ask the server without a token").toEqual([[TOKEN], ["nope"]]);
  });

  it.each([
    [new ApiError("x", 429, "", ""), "ask-throttled"],
    [new TypeError("offline"), "ask-failed"],
  ])("a read refused for now can be tried again (%s)", async (error, testId) => {
    __injectMockReplyCard(mkCard());
    vi.spyOn(mockApi, "getExternalCard").mockRejectedValueOnce(error);
    renderPage();
    await screen.findByTestId(testId);
    fireEvent.click(screen.getByRole("button", { name: "再試一次" }));
    await shown("open");
  });

  it("follows another link opened in the same tab", async () => {
    __injectMockReplyCard(mkCard());
    renderPage("nope");
    await screen.findByTestId("ask-closed");
    act(() => {
      window.location.hash = TOKEN;
    });
    await shown("open");
  });
});

describe("an answer that does not go through", () => {
  async function fillIn(over: Partial<ReplyCard> = {}) {
    __injectMockReplyCard(mkCard(over));
    renderPage();
    await shown("open");
    type("我的回答");
  }
  const unsent = () => screen.findByTestId("ask-unsent").then((el) => el.textContent);

  it("someone answered first: the card as it is now, with the reader's words kept", async () => {
    await fillIn({ external: { ...mkCard().external!, message: "" } });
    await mockApi.answerExternalCard(TOKEN, { optionIdxs: [0] });
    fireEvent.click(send());
    expect(await unsent()).toBe("你的回覆沒有送出，因為已經有人先回覆了。你填的內容：我的回答");
    await shown("review");
    expect(greeting(), "their answer was not taken").toBeNull();
    expect(await storedAnswer()).toEqual(picked({ optionIdxs: [0] }));
  });

  it("an option clicked too late keeps the words typed beside it too", async () => {
    await fillIn();
    await mockApi.answerReplyCard("rc-tttttt", { text: "先這樣" });
    fireEvent.click(option(1));
    expect(await unsent()).toBe("你的回覆沒有送出，因為已經有人先回覆了。你填的內容：拿掉欄位我的回答");
    await shown("taken");
    expect(document.querySelector(".ask")!.textContent).not.toContain("先這樣");
  });

  it("the card was voided meanwhile", async () => {
    await fillIn();
    await mockApi.expireReplyCard("rc-tttttt");
    fireEvent.click(send());
    expect(await unsent()).toBe("你的回覆沒有送出。你填的內容：我的回答");
    expect(screen.getByTestId("ask-closed")).toBeTruthy();
  });

  it("a value refused is never put on screen", async () => {
    __injectMockReplyCard(mkCard(SECRET));
    renderPage();
    await shown("open");
    await mockApi.answerExternalCard(TOKEN, { text: "先不給" });
    fireEvent.change(screen.getByTestId("reply-secret-input"), { target: { value: "sk-top" } });
    fireEvent.click(screen.getByTestId("reply-secret-send"));
    expect(await unsent()).toBe("你的回覆沒有送出，因為已經有人先回覆了。");
    expect(document.body.innerHTML).not.toContain("sk-top");
  });

  it("offline: the box keeps the words; when that try had landed after all, the next one shows it as sent", async () => {
    await fillIn();
    const real = mockApi.answerExternalCard.bind(mockApi);
    vi.spyOn(mockApi, "answerExternalCard").mockImplementationOnce(async (token, answer) => {
      await real(token, answer);
      throw new TypeError("the reply was lost");
    });
    fireEvent.click(send());
    expect((await screen.findByTestId("ask-send-error")).textContent).toBe("送出失敗，你填的內容還在，請再送一次。");
    expect(box().value).toBe("我的回答");
    fireEvent.click(send());
    await shown("review");
    expect(answerText()).toBe("你的回覆我的回答");
    expect(screen.queryByTestId("ask-unsent")).toBeNull();
  });

  it("the card cannot be read again either: the words stay, and so on after a retry", async () => {
    await fillIn();
    await mockApi.answerExternalCard(TOKEN, { optionIdxs: [0] });
    vi.spyOn(mockApi, "getExternalCard").mockRejectedValueOnce(new TypeError("offline"));
    fireEvent.click(send());
    expect(await unsent()).toBe("你的回覆沒有送出。你填的內容：我的回答");
    fireEvent.click(screen.getByRole("button", { name: "再試一次" }));
    await shown("review");
    expect(await unsent()).toBe("你的回覆沒有送出，因為已經有人先回覆了。你填的內容：我的回答");
  });

  /** The first try is stored but its reply is lost; the second is refused, and
   * the card cannot be read. */
  async function sendTwiceUnread() {
    const real = mockApi.answerExternalCard.bind(mockApi);
    vi.spyOn(mockApi, "answerExternalCard").mockImplementationOnce(async (token, answer) => {
      await real(token, answer);
      throw new TypeError("the reply was lost");
    });
    fireEvent.click(send());
    await screen.findByTestId("ask-send-error");
    vi.spyOn(mockApi, "getExternalCard").mockRejectedValueOnce(new TypeError("offline"));
    fireEvent.click(send());
    await screen.findByTestId("ask-failed");
  }

  it("stored although its reply was lost: not called unsent while unread, and shown as sent after a retry", async () => {
    await fillIn();
    await sendTwiceUnread();
    expect(await unsent()).toBe("你填的內容：我的回答");
    fireEvent.click(screen.getByRole("button", { name: "再試一次" }));
    await shown("review");
    expect(answerText()).toBe("你的回覆我的回答");
    expect(screen.queryByTestId("ask-unsent")).toBeNull();
  });

  it("stored although its reply was lost, and the card then ended: not called unsent", async () => {
    await fillIn();
    await sendTwiceUnread();
    await mockApi.expireReplyCard("rc-tttttt");
    fireEvent.click(screen.getByRole("button", { name: "再試一次" }));
    await screen.findByTestId("ask-closed");
    expect(await unsent()).toBe("你填的內容：我的回答");
  });

  it("refused but the card is still open after a retry: the words are shown until an answer goes through", async () => {
    await fillIn();
    vi.spyOn(mockApi, "answerExternalCard").mockRejectedValueOnce(new ApiError("x", 409, "", ""));
    vi.spyOn(mockApi, "getExternalCard").mockRejectedValueOnce(new TypeError("offline"));
    fireEvent.click(send());
    await screen.findByTestId("ask-failed");
    fireEvent.click(screen.getByRole("button", { name: "再試一次" }));
    await shown("open");
    expect(await unsent()).toBe("你的回覆沒有送出。你填的內容：我的回答");
    type("再一次");
    fireEvent.click(send());
    await shown("review");
    expect(screen.queryByTestId("ask-unsent")).toBeNull();
  });
});

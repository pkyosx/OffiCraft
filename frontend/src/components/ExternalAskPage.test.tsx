import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { __injectMockReplyCard, __resetMock, mockApi } from "../api/mock";
import type { ReplyCard } from "../api/adapter";
import { setToken } from "../api/auth";
import { ApiError } from "../api/errors";
import { ExternalAskPage } from "./ExternalAskPage";

const season = vi.hoisted(() => ({ windows: [] as object[] }));
vi.mock("../lib/seasonalTheme", () => ({
  get SEASONAL_WINDOWS() {
    return season.windows;
  },
}));
const FESTIVE = { id: "festive", start: new Date(2000, 0, 1), end: new Date(2100, 0, 1), load: () => new Promise(() => {}) };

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
      recipient: "Amy（PM）",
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
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "輸入回覆…" });
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "送出" });
/** The card, once read. */
const shown = (state: string) =>
  waitFor(() => {
    const el = screen.getByTestId("ask-card");
    expect(el.dataset.state).toBe(state);
    return el;
  });
const picked = (over: object = {}) => ({ optionIdxs: [1], text: "", secretProvided: false, ...over });
const SECRET = {
  kind: "secret",
  options: [],
  secret: { state: "waiting", providedTs: null, retrievedTs: null, expiresTs: null },
} as const satisfies Partial<ReplyCard>;

beforeEach(() => {
  __resetMock();
  localStorage.clear();
  season.windows = [FESTIVE];
});
afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState({}, "", "/");
});

describe("an open question", () => {
  it("is a reply card with the asker, the question and the options, and nothing of the owner's side", async () => {
    __injectMockReplyCard(mkCard());
    renderPage();
    const card = await shown("open");
    expect(card.className).toBe("reply-card");
    expect(screen.getByTestId("ask-from").textContent).toBe("MiraAI 成員");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("要不要保留「客戶代碼」？");
    expect(card.querySelector(".reply-card__body strong")?.textContent).toBe("少");
    expect([option(0), option(1)].map((o) => o.textContent)).toEqual(["1保留欄位AI 建議", "2拿掉欄位"]);
    expect([...card.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
      "1保留欄位AI 建議",
      "2拿掉欄位",
      "送出",
    ]);
    expect(document.body.textContent).not.toContain("Amy");
    expect(document.body.textContent).not.toContain("rc-");
    expect(document.title).toBe("回答問題");
  });

  it("a link to the station is text in the title and the body, on the address members use too", async () => {
    const links = "[T-1](/#tasks/T-1) [T-2](http://127.0.0.1:8770/#tasks/T-2) [規格](https://example.org/x)";
    __injectMockReplyCard(mkCard({ summary: links, body: links }));
    renderPage();
    await shown("open");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("T-1 T-2 規格");
    expect([...document.querySelectorAll(".ask a")].map((a) => a.getAttribute("href"))).toEqual([
      "https://example.org/x",
      "https://example.org/x",
    ]);
  });

  it("speaks the language it is given, not the one this browser stored", async () => {
    localStorage.setItem("oc.language", "zh");
    __injectMockReplyCard(mkCard());
    renderPage(TOKEN, "en");
    expect(await screen.findByText("AI member")).toBeTruthy();
  });

  it.each([
    ["light", false, "office-light"],
    ["dark", true, "office"],
  ])("on a %s device it keeps one built-in theme, whatever is in season or stored here", async (_, dark, theme) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: dark && query.includes("dark"),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    localStorage.setItem("oc.theme", dark ? "office-light" : "office");
    localStorage.setItem("oc.themeSchedule", JSON.stringify(["00:00", "12:00"].map((start) => ({ start, theme: dark ? "office-light" : "office" }))));
    localStorage.setItem("oc.seasonalPaint", "the owner's own cache");
    __injectMockReplyCard(mkCard());
    renderPage();
    await shown("open");
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(document.documentElement.dataset.theme).toBe(theme);
    expect(document.documentElement.getAttribute("style") ?? "").not.toContain("--color-");
    expect(localStorage.getItem("oc.seasonalPaint")).toBe("the owner's own cache");
    vi.unstubAllGlobals();
  });

  it("leaves the owner's seasonal cache alone outside a season too", async () => {
    season.windows = [];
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
    expect(screen.getByTestId("ask-status").textContent).toBe("狀態 審核中");
    expect(screen.getByTestId("ask-your-answer").textContent).toBe("你選的拿掉欄位");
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
    expect(screen.getByTestId("ask-your-answer").textContent).toBe("你選的**之後**再說");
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
    expect(screen.getByTestId("ask-your-answer").textContent).toBe("已提供");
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
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["https://example.com/a"]);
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
      screen.getAllByRole("link").map((a) => [a.getAttribute("href"), a.getAttribute("target"), a.getAttribute("rel")]),
    ).toEqual([
      ["/api/external-cards/x/attachments/att-1", "_blank", "noopener noreferrer"],
      ["/api/external-cards/x/attachments/att-2", "_blank", "noopener noreferrer"],
    ]);
  });
});

describe("a card that was answered", () => {
  const answered = (over: Partial<ReplyCard>) => mkCard({ status: "answered", answeredTs: now() - 30, ...over });
  const answers = () => ({
    yours: screen.queryByTestId("ask-your-answer")?.textContent ?? null,
    final: screen.queryByTestId("ask-final-answer")?.textContent ?? null,
  });

  it("confirmed: the same answer, the time it was handled, and the options to look back at", async () => {
    __injectMockReplyCard(answered({ externalAnswer: picked() }));
    renderPage();
    await shown("confirmed");
    expect(screen.getByTestId("ask-status").textContent).toBe("狀態 已確認");
    expect(screen.getByTestId("reply-card-handled-at").textContent).toMatch(/^處理時間 \d+\/\d+ \d+:\d+$/);
    expect(answers()).toEqual({ yours: "你選的拿掉欄位", final: null });
    expect(screen.queryAllByTestId("reply-option")).toHaveLength(0);
    fireEvent.click(screen.getByText("查看當初選項"));
    expect(option(0).disabled).toBe(true);
  });

  it.each([
    ["decided anew by the owner", { externalAnswer: picked() }, "你選的拿掉欄位"],
    ["answered by the owner first", {}, null],
  ] as const)("%s: the owner's answer is the final one", async (_, over, yours) => {
    __injectMockReplyCard(answered({ ...over, answer: { optionIdxs: [0], text: "先留", attachments: [] } }));
    renderPage();
    await shown("confirmed");
    expect(answers()).toEqual({ yours, final: "最後決定保留欄位先留" });
  });

  it("a confirmed secret card shows no time", async () => {
    __injectMockReplyCard(answered({ ...SECRET, externalAnswer: picked({ optionIdxs: null, secretProvided: true }) }));
    renderPage();
    await shown("confirmed");
    expect(answers()).toEqual({ yours: "已提供", final: null });
    expect(screen.queryByTestId("reply-card-handled-at")).toBeNull();
  });
});

describe("a link that takes no answer", () => {
  it("a voided card, an unknown link and an address that lost its token read the same", async () => {
    const read = vi.spyOn(mockApi, "getExternalCard");
    __injectMockReplyCard(mkCard({ status: "expired", expiredTs: 1 }));
    for (const token of [TOKEN, "nope", ""]) {
      const { unmount } = renderPage(token);
      expect((await screen.findByTestId("ask-closed")).textContent).toBe(
        "這個連結已經失效如果還需要回覆，請傳連結給你的人給你新的連結。",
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
    await fillIn();
    await mockApi.answerExternalCard(TOKEN, { optionIdxs: [0] });
    fireEvent.click(send());
    expect(await unsent()).toBe("你的回覆沒有送出，因為已經有人先回答了。你填的內容：我的回答");
    await shown("review");
    expect(await storedAnswer()).toEqual(picked({ optionIdxs: [0] }));
  });

  it("an option clicked too late keeps the words typed beside it too", async () => {
    await fillIn();
    await mockApi.answerReplyCard("rc-tttttt", { text: "先這樣" });
    fireEvent.click(option(1));
    expect(await unsent()).toBe("你的回覆沒有送出，因為已經有人先回答了。你填的內容：拿掉欄位我的回答");
    await shown("confirmed");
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
    expect(await unsent()).toBe("你的回覆沒有送出，因為已經有人先回答了。");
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
    expect(screen.getByTestId("ask-your-answer").textContent).toBe("你選的我的回答");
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
    expect(await unsent()).toContain("你填的內容：我的回答");
  });
});

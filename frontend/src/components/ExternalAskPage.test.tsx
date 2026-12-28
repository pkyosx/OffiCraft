import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { __injectMockReplyCard, __resetMock, mockApi } from "../api/mock";
import type { ExternalCardView, ReplyCard } from "../api/adapter";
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
      waitingFor: "請 Amy 回覆",
      allowAttachments: false,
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
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "輸入其他回覆或補充說明…" });
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "送出" });
const sendOption = (i: number) => {
  fireEvent.click(option(i));
  fireEvent.click(send());
};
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
/** What the reader's own copy of the card keeps of their files. */
const sentFiles = () => screen.queryAllByTestId("ask-sent-file").map((el) => el.textContent);
const withFiles = (over: Partial<ReplyCard> = {}) => {
  const card = mkCard(over);
  return { ...card, external: { ...card.external!, allowAttachments: true } };
};
const paperclip = () => screen.queryByRole<HTMLButtonElement>("button", { name: "附加檔案" });
const mkFile = (name: string, bytes = 1) => {
  const file = new File(["x"], name);
  Object.defineProperty(file, "size", { value: bytes });
  return file;
};
const pick = (...files: File[]) => fireEvent.change(screen.getByTestId("ask-file-input"), { target: { files } });
const stagedFiles = () =>
  [...document.querySelectorAll(".chat__preview-thumb, .chat__preview-file-name")].map((el) => el.textContent!.replace("×", "") || "image");
const picked = (over: object = {}) => ({ optionIdxs: [1], text: "", attachments: [], secretProvided: false, ...over });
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
  it("greets, and shows the question and the options, and nothing that says who is asking", async () => {
    __injectMockReplyCard(mkCard());
    renderPage();
    const card = await shown("open");
    expect(greeting()).toBe("有個問題想請你回覆");
    expect(statusText()).toBe("待回覆");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("要不要保留「客戶代碼」？");
    expect(card.querySelector(".reply-card__body strong")?.textContent).toBe("少");
    expect([option(0), option(1)].map((o) => o.textContent)).toEqual(["保留欄位AI 建議", "拿掉欄位"]);
    expect([...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
      "保留欄位AI 建議",
      "拿掉欄位",
      "送出",
    ]);
    const all = document.title + document.body.innerHTML;
    for (const hidden of ["Mira", "mira", "Amy", "rc-"]) expect(all).not.toContain(hidden);
    expect(document.title).toBe("回覆問題");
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
    expect(greeting()).toBe("Could you answer a question?");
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

  it("a single card holds one option, sent with the button and not by the click, and then shows as under review", async () => {
    __injectMockReplyCard(mkCard());
    renderPage();
    await shown("open");
    const post = vi.spyOn(mockApi, "answerExternalCard");
    const picks = () => [option(0), option(1)].map((o) => o.getAttribute("aria-pressed"));
    expect(send().disabled).toBe(true);
    fireEvent.click(option(1));
    expect(picks()).toEqual(["false", "true"]);
    fireEvent.click(option(1));
    expect(picks()).toEqual(["false", "false"]);
    expect(send().disabled, "taken back").toBe(true);
    fireEvent.click(option(0));
    fireEvent.click(option(1));
    expect(picks()).toEqual(["false", "true"]);
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(send());
    expect(picks(), "it stays picked while it is sent").toEqual(["false", "true"]);
    fireEvent.click(send());
    await shown("review");
    expect(post, "a double click sends once").toHaveBeenCalledTimes(1);
    expect(await storedAnswer()).toEqual(picked());
    expect(statusText()).toBe("審核中");
    expect(answerText()).toBe("你的回覆拿掉欄位");
    expect(document.activeElement, "the form that held the focus is gone").toBe(screen.getByTestId("ask-your-answer"));
    expect(greeting()).toBe("謝謝你的回覆！");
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
    sendOption(1);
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
    expect(document.activeElement, "the question is read first").toBe(document.body);
    expect(screen.queryByRole("group", { name: "重新決定" })).toBeNull();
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

describe("attachments", () => {
  const MB = 1024 * 1024;

  it("are offered only where the card allows them", async () => {
    __injectMockReplyCard(mkCard());
    const { unmount } = renderPage();
    await shown("open");
    expect(paperclip()).toBeNull();
    expect(screen.queryByTestId("ask-file-input")).toBeNull();
    unmount();
    __resetMock();
    __injectMockReplyCard(withFiles());
    renderPage();
    await shown("open");
    expect(paperclip()).not.toBeNull();
  });

  it("several files and a pasted picture are staged, can be taken off, and go with the text", async () => {
    __injectMockReplyCard(withFiles());
    renderPage();
    await shown("open");
    pick(mkFile("場地報價.pdf"), mkFile("notes.txt"));
    fireEvent.paste(box(), {
      clipboardData: { items: [{ type: "image/png", getAsFile: () => new File(["x"], "shot.png", { type: "image/png" }) }] },
    });
    expect(stagedFiles()).toEqual(["場地報價.pdf", "notes.txt", "image"]);
    fireEvent.click(screen.getAllByRole("button", { name: "移除附件" })[1]);
    expect(stagedFiles()).toEqual(["場地報價.pdf", "image"]);
    type("附在這裡");
    fireEvent.click(send());
    expect(screen.getByTestId("ask-sending").textContent).toBe("傳送中，請先不要關閉這一頁…");
    expect(send().disabled).toBe(true);
    expect(paperclip()!.disabled).toBe(true);
    await shown("review");
    expect(await storedAnswer()).toMatchObject({ optionIdxs: null, text: "附在這裡" });
    expect((await storedAnswer())!.attachments.map((a) => a.filename)).toEqual(["場地報價.pdf", "shot.png"]);
    expect(sentFiles()).toEqual(["場地報價.pdf", "shot.png"]);
    expect(screen.getByTestId("ask-your-answer").querySelector("a, button"), "names, not downloads").toBeNull();
  });

  it.each([
    ["whose name the station cleaned is the reader's own", ["報價\u202e v2.pdf", 3], ["報價 v2.pdf", 3], null],
    ["of another name is someone else's", ["a.pdf", 3], ["b.pdf", 3], "你的回覆沒有送出，因為已經有人先回覆了。你填的內容：a.pdf"],
    ["of the same name but another size is someone else's", ["image.jpg", 5000], ["image.jpg", 77], "你的回覆沒有送出，因為已經有人先回覆了。你填的內容：image.jpg"],
  ] as const)("the reply was lost: a stored file %s", async (_, picks, stored, notice) => {
    __injectMockReplyCard(withFiles());
    renderPage();
    await shown("open");
    pick(mkFile(picks[0], picks[1]));
    const real = mockApi.answerExternalCard.bind(mockApi);
    vi.spyOn(mockApi, "answerExternalCard").mockImplementationOnce(async (token) => {
      await real(token, { files: [{ file: mkFile(stored[0], stored[1]), filename: stored[0] }] });
      throw new TypeError("the reply was lost");
    });
    fireEvent.click(send());
    await shown("review");
    expect(sentFiles()).toEqual([stored[0]]);
    expect(screen.queryByTestId("ask-unsent")?.textContent ?? null).toBe(notice);
  });

  it("a file alone is an answer, and one goes along with an option of a single card", async () => {
    __injectMockReplyCard(withFiles());
    renderPage();
    await shown("open");
    expect(send().disabled).toBe(true);
    pick(mkFile("a.pdf"));
    expect(send().disabled).toBe(false);
    sendOption(1);
    await shown("review");
    expect(await storedAnswer()).toMatchObject({ optionIdxs: [1], attachments: [{ filename: "a.pdf" }] });
  });

  it("a secret card takes files with words", async () => {
    __injectMockReplyCard(withFiles(SECRET));
    renderPage();
    await shown("open");
    pick(mkFile("where.txt"));
    fireEvent.click(send());
    await shown("review");
    expect(await storedAnswer()).toMatchObject({ secretProvided: false, attachments: [{ filename: "where.txt" }] });
    expect(answerText()).toBe("你的回覆where.txt");
  });

  it.each([
    ["zh", "一則訊息最多附 5 個檔案", "檔案太大（上限 20 MB）"],
    ["en", "At most 5 attachments per message", "File is too large (20 MB max)"],
  ] as const)("too many and too large files are refused in %s, and the ones that fit stay", async (language, tooMany, tooLarge) => {
    __injectMockReplyCard(withFiles());
    renderPage(TOKEN, language);
    await shown("open");
    const says = () => document.querySelector(".chat__preview-error")?.textContent;
    pick(...["1", "2", "3", "4", "5", "6"].map((n) => mkFile(`${n}.txt`)));
    expect(stagedFiles()).toEqual(["1.txt", "2.txt", "3.txt", "4.txt", "5.txt"]);
    expect(says()).toBe(tooMany);
    fireEvent.click(document.querySelector(".chat__preview-remove")!);
    for (const name of ["big.pdf", "big.png"]) {
      pick(mkFile(name, 20 * MB + 1));
      expect(says(), name).toBe(tooLarge);
    }
    pick(mkFile("fits.pdf", 20 * MB));
    expect(stagedFiles()).toEqual(["2.txt", "3.txt", "4.txt", "5.txt", "fits.pdf"]);
    expect(says()).toBeUndefined();
  });

  /** The owner turns attachments off while the reader fills the page in. */
  async function turnedOffMeanwhile() {
    __injectMockReplyCard(withFiles({ selectMode: "multi" }));
    renderPage();
    await shown("open");
    fireEvent.click(option(1));
    type("附在這裡");
    pick(mkFile("a.pdf"));
    await mockApi.updateReplyCardExternal("rc-tttttt", { allowAttachments: false });
  }
  async function wantOnlyFilesGone() {
    await waitFor(() =>
      expect(screen.getByTestId("ask-send-error").textContent).toBe(
        "這個問題已經不接受附件，附件沒有送出。你填的其他內容還在，請再送一次。",
      ),
    );
    expect(paperclip()).toBeNull();
    expect(stagedFiles()).toEqual([]);
    expect(box().value).toBe("附在這裡");
    fireEvent.click(send());
    await shown("review");
    expect(await storedAnswer()).toEqual(picked({ optionIdxs: [0, 1], text: "附在這裡" }));
  }

  it("turned off meanwhile: says so, keeps the text and the options, and sends without the files", async () => {
    await turnedOffMeanwhile();
    fireEvent.click(send());
    await wantOnlyFilesGone();
  });

  it("the same when the browser lost the refusal while it was still sending the files", async () => {
    await turnedOffMeanwhile();
    vi.spyOn(mockApi, "answerExternalCard").mockRejectedValueOnce(new TypeError("connection reset"));
    fireEvent.click(send());
    await wantOnlyFilesGone();
  });

  it("offline: the files stay to be sent again", async () => {
    __injectMockReplyCard(withFiles());
    renderPage();
    await shown("open");
    pick(mkFile("a.pdf"));
    vi.spyOn(mockApi, "answerExternalCard").mockRejectedValueOnce(new TypeError("offline"));
    vi.spyOn(mockApi, "getExternalCard").mockRejectedValueOnce(new TypeError("offline"));
    fireEvent.click(send());
    expect((await screen.findByTestId("ask-send-error")).textContent).toBe("送出失敗，你填的內容還在，請再送一次。");
    expect(stagedFiles()).toEqual(["a.pdf"]);
    await waitFor(() => expect(send().disabled).toBe(false));
    fireEvent.click(send());
    await shown("review");
  });

  it.each([400, 413])("files that cannot be taken (%d) are said to be the reason, and stay to be changed", async (status) => {
    __injectMockReplyCard(withFiles());
    renderPage();
    await shown("open");
    pick(mkFile("a.pdf"));
    vi.spyOn(mockApi, "answerExternalCard").mockRejectedValueOnce(new ApiError("x", status, "", ""));
    fireEvent.click(send());
    expect((await screen.findByTestId("ask-send-error")).textContent).toBe(
      "附件送不出去：可能有空的檔案、檔名太長，或檔案加起來太大。請拿掉或換過再送一次。",
    );
    expect(stagedFiles()).toEqual(["a.pdf"]);
  });

  it("someone answered first: the names of the files are among what was not sent", async () => {
    __injectMockReplyCard(withFiles());
    renderPage();
    await shown("open");
    pick(mkFile("a.pdf"));
    await mockApi.answerReplyCard("rc-tttttt", { text: "先這樣" });
    fireEvent.click(send());
    expect((await screen.findByTestId("ask-unsent")).textContent).toBe(
      "你的回覆沒有送出，因為已經有人先回覆了。你填的內容：a.pdf",
    );
  });
});

describe("changing the answer while it is under review", () => {
  const ANSWERED = 1_700_000_000.5;
  const PLAN = { id: "att-plan", url: "", filename: "欄位順序.xlsx", mime: "application/x", isImage: false };
  const PHOTO = { id: "att-photo", url: "", filename: "現況.png", mime: "image/png", isImage: true };
  const inReview = (answer: object = {}, over: Partial<ReplyCard> = {}) => {
    const card = withFiles({ externalAnswer: picked(answer) });
    return { ...card, external: { ...card.external!, answeredTs: ANSWERED }, ...over };
  };
  const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
  const changeBox = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "或直接打字改寫回覆…" });
  const retype = (value: string) => fireEvent.change(changeBox(), { target: { value } });
  /** The options as a screen reader names them; a tag is part of the name. */
  const optionNames = () => screen.getAllByTestId("reply-option").map((o) => o.textContent);
  const picks = () => screen.getAllByTestId("reply-option").map((o) => o.dataset.selected);
  const redecide = () => fireEvent.click(button("重新決定"));
  /** 重新決定, and on to when the form takes what is pressed. */
  const openForm = () => {
    redecide();
    vi.advanceTimersByTime(500);
  };
  async function showReview(answer?: object, over?: Partial<ReplyCard>) {
    __injectMockReplyCard(inReview(answer, over));
    renderPage();
    await shown("review");
  }
  async function startChanging(answer?: object, over?: Partial<ReplyCard>) {
    await showReview(answer, over);
    openForm();
  }
  /** The reply to the next try is lost after the station stored it. */
  function loseNextReply() {
    const real = mockApi.answerExternalCard.bind(mockApi);
    vi.spyOn(mockApi, "answerExternalCard").mockImplementationOnce(async (token, answer) => {
      await real(token, answer);
      throw new TypeError("the reply was lost");
    });
  }
  // Only the clock that says how long the form has been open.
  beforeEach(() => void vi.useFakeTimers({ toFake: ["performance"] }));
  const answerOfSomeoneElse = async (answer: object) =>
    act(async () => void (await mockApi.answerExternalCard(TOKEN, { replaces: ANSWERED, ...answer })));
  const unsent = () => screen.findByTestId("ask-unsent").then((el) => el.textContent);

  it("重新決定 brings back the text and the files and tags the option 目前 without picking it, still under review; 取消 leaves the answer as it was", async () => {
    await startChanging({ text: "放在名稱後面", attachments: [PLAN, PHOTO] });
    expect(statusText()).toBe("審核中");
    expect(greeting()).toBe("謝謝你的回覆！");
    expect(optionNames()).toEqual(["保留欄位AI 建議", "拿掉欄位目前"]);
    expect(picks()).toEqual(["false", "false"]);
    expect(changeBox().value).toBe("放在名稱後面");
    expect(stagedFiles()).toEqual(["欄位順序.xlsx", "現況.png"]);
    expect(screen.queryByTestId("ask-your-answer")).toBeNull();
    retype("別的");
    fireEvent.click(button("取消"));
    expect(answerText()).toBe("你的回覆拿掉欄位放在名稱後面欄位順序.xlsx現況.png");
    expect(await storedAnswer()).toEqual(picked({ text: "放在名稱後面", attachments: [PLAN, PHOTO] }));
    openForm();
    expect(changeBox().value, "what was dropped does not come back").toBe("放在名稱後面");
  });

  it("another option of a single card is sent with the text and the files as they are", async () => {
    await startChanging({ text: "放在名稱後面", attachments: [PLAN] });
    sendOption(0);
    await waitFor(() => expect(answerText()).toBe("你的回覆保留欄位放在名稱後面欄位順序.xlsx"));
    expect(statusText()).toBe("已更新，審核中");
    expect(await storedAnswer()).toEqual(picked({ optionIdxs: [0], text: "放在名稱後面", attachments: [PLAN] }));
  });

  it("the option tagged 目前 is sent when it is picked again, with the text and the files as they are", async () => {
    await startChanging({ text: "放在名稱後面", attachments: [PLAN] });
    retype("放最後");
    sendOption(1);
    await waitFor(() => expect(answerText()).toBe("你的回覆拿掉欄位放最後欄位順序.xlsx"));
    expect(statusText()).toBe("已更新，審核中");
    expect(await storedAnswer()).toEqual(picked({ text: "放最後", attachments: [PLAN] }));
  });

  it("a single card with nothing picked sends the text alone, without the earlier option", async () => {
    await startChanging();
    retype("先問過主管");
    fireEvent.click(send());
    await waitFor(() => expect(answerText()).toBe("你的回覆先問過主管"));
    expect(statusText()).toBe("已更新，審核中");
    expect(await storedAnswer()).toEqual(picked({ optionIdxs: null, text: "先問過主管" }));
    openForm();
    expect(optionNames(), "no option stands any more").toEqual(["保留欄位AI 建議", "拿掉欄位"]);
  });

  it("a single card with nothing picked sends files alone, without the earlier option", async () => {
    await startChanging({ attachments: [PLAN] });
    fireEvent.click(send());
    await waitFor(() => expect(answerText()).toBe("你的回覆欄位順序.xlsx"));
    expect(await storedAnswer()).toEqual(picked({ optionIdxs: null, attachments: [PLAN] }));
  });

  it("the send button sends the text and the files as they were changed", async () => {
    await startChanging({ text: "放在名稱後面", attachments: [PLAN, PHOTO] });
    retype("放最後");
    fireEvent.click(screen.getAllByRole("button", { name: "移除附件" })[0]);
    pick(mkFile("新的.pdf", 3));
    expect(stagedFiles()).toEqual(["現況.png", "新的.pdf"]);
    fireEvent.click(send());
    await waitFor(() => expect(answerText()).toBe("你的回覆放最後現況.png新的.pdf"));
    expect(await storedAnswer()).toMatchObject({ optionIdxs: null, text: "放最後", attachments: [PHOTO, { filename: "新的.pdf" }] });
  });

  it("can be done again with what the station stored", async () => {
    await startChanging();
    sendOption(0);
    await waitFor(() => expect(answerText()).toBe("你的回覆保留欄位"));
    openForm();
    expect(optionNames()).toEqual(["保留欄位目前AI 建議", "拿掉欄位"]);
    sendOption(1);
    await waitFor(() => expect(answerText()).toBe("你的回覆拿掉欄位"));
    expect((await storedAnswer())?.optionIdxs).toEqual([1]);
  });

  it("a multi card starts from the options that were ticked, not from the proposed ones, and sends with the button", async () => {
    await startChanging({}, { selectMode: "multi" });
    const ticked = () => screen.getAllByTestId("reply-option").map((o) => o.getAttribute("aria-checked"));
    expect(ticked()).toEqual(["false", "true"]);
    expect(optionNames()).toEqual(["保留欄位AI 建議", "拿掉欄位"]);
    fireEvent.click(option(0));
    expect(ticked()).toEqual(["true", "true"]);
    fireEvent.click(send());
    await waitFor(() => expect(answerText()).toBe("你的回覆保留欄位拿掉欄位"));
    expect((await storedAnswer())?.optionIdxs).toEqual([0, 1]);
  });

  it("the files that stay count towards the limit", async () => {
    await startChanging({ attachments: [PLAN, PHOTO] });
    pick(...["1", "2", "3", "4"].map((n) => mkFile(`${n}.txt`)));
    expect(stagedFiles()).toEqual(["欄位順序.xlsx", "現況.png", "1.txt", "2.txt", "3.txt"]);
    expect(document.querySelector(".chat__preview-error")?.textContent).toBe("一則訊息最多附 5 個檔案");
    fireEvent.click(screen.getAllByRole("button", { name: "移除附件" })[0]);
    expect(document.querySelector(".chat__preview-error")).toBeNull();
    pick(mkFile("4.txt"));
    expect(stagedFiles()).toEqual(["現況.png", "1.txt", "2.txt", "3.txt", "4.txt"]);
  });

  it("a single card without text, files or a new pick cannot be sent, whatever was picked before", async () => {
    await startChanging({ text: "放在名稱後面", attachments: [PLAN] });
    expect(send().disabled).toBe(false);
    retype(" ");
    expect(send().disabled, "a file is left").toBe(false);
    fireEvent.click(button("移除附件"));
    expect(send().disabled).toBe(true);
  });

  it("a secret is asked for again and its value never shown; a message takes its place", async () => {
    await startChanging({ optionIdxs: null, secretProvided: true }, SECRET);
    expect(screen.getByTestId<HTMLTextAreaElement>("reply-secret-input").value).toBe("");
    expect(box().value).toBe("");
    fireEvent.change(screen.getByTestId("reply-secret-input"), { target: { value: "sk-new" } });
    fireEvent.click(screen.getByTestId("reply-secret-send"));
    await waitFor(() => expect(answerText()).toBe("你的回覆已提供"));
    expect(document.body.innerHTML).not.toContain("sk-new");
    openForm();
    type("請問 Bo");
    fireEvent.click(send());
    await waitFor(() => expect(answerText()).toBe("你的回覆請問 Bo"));
    expect(await storedAnswer()).toEqual(picked({ optionIdxs: null, text: "請問 Bo" }));
  });

  it("the status says that the answer was replaced, until the reader starts to change it again", async () => {
    await startChanging();
    fireEvent.click(button("取消"));
    expect(statusText(), "nothing was sent").toBe("審核中");
    openForm();
    sendOption(0);
    await waitFor(() => expect(statusText()).toBe("已更新，審核中"));
    openForm();
    expect(statusText()).toBe("審核中");
  });

  it("the status says so too when the reply was lost and the next try finds the answer stored", async () => {
    await startChanging();
    retype("改過的");
    loseNextReply();
    fireEvent.click(send());
    await screen.findByTestId("ask-send-error");
    fireEvent.click(send());
    await waitFor(() => expect(statusText()).toBe("已更新，審核中"));
  });

  const NO_FILES = { ...SECRET, external: { waitingFor: "Amy", allowAttachments: false, answeredTs: ANSWERED, link: `https://station.example/ask#${TOKEN}` } };
  it.each([
    ["a single card", {}, {}, "保留欄位AI 建議拿掉欄位目前取消送出"],
    ["a multi card", {}, { selectMode: "multi" }, "保留欄位AI 建議拿掉欄位已選 1 項全選清除取消送出"],
    ["a card without options", { optionIdxs: null, text: "一" }, { options: [] }, "一取消送出"],
    ["a secret", { optionIdxs: null, secretProvided: true }, SECRET, "送出密鑰取消送出"],
    ["words on a secret card", { optionIdxs: null, text: "請問 Bo" }, SECRET, "送出密鑰請問 Bo取消送出"],
    ["files on a secret card", { optionIdxs: null, attachments: [PLAN] }, SECRET, "送出密鑰欄位順序.xlsx0 B×取消送出"],
  ] as const)("changing %s: focus goes to the frame around the form, which says no more than its controls, and back to 重新決定 on 取消", async (_, answer, over, says) => {
    await startChanging(answer, over as Partial<ReplyCard>);
    const frame = screen.getByRole("group", { name: "重新決定" });
    expect(document.activeElement).toBe(frame);
    expect(frame.tabIndex).toBe(-1);
    expect(frame.textContent).toBe(says);
    fireEvent.click(button("取消"));
    expect(document.activeElement).toBe(button("重新決定"));
  });

  it("a form that has just opened takes neither an option nor 送出", async () => {
    await showReview({ text: "原本的" });
    const post = vi.spyOn(mockApi, "answerExternalCard");
    redecide();
    vi.advanceTimersByTime(450);
    fireEvent.click(option(0));
    fireEvent.click(send());
    expect(post).not.toHaveBeenCalled();
    expect(picks()).toEqual(["false", "false"]);
    expect(option(0).disabled, "it looks as it does later").toBe(false);
    vi.advanceTimersByTime(50);
    sendOption(0);
    await waitFor(() => expect(answerText()).toBe("你的回覆保留欄位原本的"));
  });

  it.each([
    ["an option", () => option(0), () => picks()[0], ["false", "true"]],
    ["送出", send, () => screen.queryByTestId("ask-your-answer")?.textContent ?? null, [null, "你的回覆原本的"]],
    ["取消", () => button("取消"), () => screen.queryByTestId("ask-your-answer")?.textContent ?? null, [null, "你的回覆拿掉欄位原本的"]],
  ])("a press on %s begun while the form opens does not count, however late it is let go; the next one does", async (_, target, now, [before, after]) => {
    await showReview({ text: "原本的" });
    const post = vi.spyOn(mockApi, "answerExternalCard");
    redecide();
    vi.advanceTimersByTime(300);
    fireEvent.pointerDown(target());
    vi.advanceTimersByTime(300);
    fireEvent.click(target());
    expect(post).not.toHaveBeenCalled();
    expect(changeBox().value, "the form is still open").toBe("原本的");
    expect(now()).toBe(before);
    // From the keyboard: no pointer goes down again.
    fireEvent.click(target());
    await waitFor(() => expect(now()).toBe(after));
  });

  it("after an early press that never became a click, Enter in the box sends the words", async () => {
    await showReview({ optionIdxs: null, text: "原本的" });
    redecide();
    vi.advanceTimersByTime(300);
    fireEvent.pointerDown(option(0));
    vi.advanceTimersByTime(300);
    retype("改過的");
    fireEvent.keyDown(changeBox(), { key: "Enter" });
    await waitFor(() => expect(answerText()).toBe("你的回覆改過的"));
  });

  it("a form that has just opened stays open on 取消", async () => {
    await showReview({ optionIdxs: null, text: "原本的" }, { options: [] });
    redecide();
    vi.advanceTimersByTime(450);
    fireEvent.click(button("取消"));
    expect(changeBox().value).toBe("原本的");
    vi.advanceTimersByTime(50);
    fireEvent.click(button("取消"));
    expect(answerText()).toBe("你的回覆原本的");
  });

  it("a form of a multi card that has just opened keeps its ticks", async () => {
    await showReview({}, { selectMode: "multi" });
    const ticked = () => screen.getAllByTestId("reply-option").map((o) => o.getAttribute("aria-checked"));
    redecide();
    vi.advanceTimersByTime(450);
    fireEvent.click(option(0));
    fireEvent.click(button("全選"));
    expect(ticked()).toEqual(["false", "true"]);
    vi.advanceTimersByTime(50);
    fireEvent.click(button("全選"));
    expect(ticked()).toEqual(["true", "true"]);
  });

  it("focus goes to the answer once it is sent", async () => {
    await startChanging();
    sendOption(0);
    await waitFor(() => expect(answerText()).toBe("你的回覆保留欄位"));
    expect(document.activeElement).toBe(screen.getByTestId("ask-your-answer"));
  });

  it("a secret that takes the place of a message does not call that message unsent", async () => {
    await startChanging({ optionIdxs: null, text: "請問 Bo" }, SECRET);
    fireEvent.change(screen.getByTestId("reply-secret-input"), { target: { value: "key-1" } });
    fireEvent.click(screen.getByTestId("reply-secret-send"));
    await waitFor(() => expect(answerText()).toBe("你的回覆已提供"));
    expect(screen.queryByTestId("ask-unsent")).toBeNull();
  });

  it.each([
    ["the owner approved", () => mockApi.confirmExternalAnswer("rc-tttttt", ANSWERED), "handled", "你的回覆拿掉欄位原本的"],
    ["the owner decided anew", () => mockApi.answerReplyCard("rc-tttttt", { text: "先留", attachments: [] }), "replaced", null],
  ] as const)("%s first: the words are kept, and nothing can be changed any more", async (_, settle, state, standing) => {
    await startChanging({ text: "原本的" });
    retype("改過的");
    await settle();
    fireEvent.click(send());
    expect(await unsent()).toBe("你的回覆沒有送出，因為這個問題已經處理完了。你填的內容：改過的");
    await shown(state);
    expect(screen.queryByTestId("ask-your-answer")?.textContent ?? null).toBe(standing);
    expect(screen.queryByRole("button", { name: "重新決定" })).toBeNull();
    expect(greeting()).toBeNull();
  });

  it("someone else changed it first: theirs shows, the words are kept, and it can be changed from there", async () => {
    await startChanging();
    retype("我的");
    await answerOfSomeoneElse({ text: "別人的" });
    fireEvent.click(send());
    expect(await unsent()).toBe("你的回覆沒有送出，因為這份回覆剛才已經有人改過了。你填的內容：我的");
    expect(statusText(), "the reader's own change did not arrive").toBe("審核中");
    expect(answerText()).toBe("你的回覆別人的");
    openForm();
    expect(changeBox().value).toBe("別人的");
    retype("我的");
    fireEvent.click(send());
    await waitFor(() => expect(answerText()).toBe("你的回覆我的"));
    expect(screen.queryByTestId("ask-unsent")).toBeNull();
  });

  it("a change whose reply was lost shows as sent once the station says so", async () => {
    await startChanging();
    retype("改過的");
    loseNextReply();
    fireEvent.click(send());
    await screen.findByTestId("ask-send-error");
    expect(changeBox().value).toBe("改過的");
    fireEvent.click(send());
    await waitFor(() => expect(answerText()).toBe("你的回覆改過的"));
    expect(screen.queryByTestId("ask-unsent")).toBeNull();
    expect(greeting()).toBe("謝謝你的回覆！");
  });

  it("a change that never arrived is not taken for the earlier answer, even when both say the same", async () => {
    await startChanging({ optionIdxs: null, text: "一樣" });
    vi.spyOn(mockApi, "answerExternalCard").mockRejectedValueOnce(new TypeError("offline"));
    fireEvent.click(send());
    await screen.findByTestId("ask-send-error");
    await mockApi.confirmExternalAnswer("rc-tttttt", ANSWERED);
    fireEvent.click(send());
    expect(await unsent()).toBe("你的回覆沒有送出，因為這個問題已經處理完了。你填的內容：一樣");
    expect(greeting()).toBeNull();
  });

  it("a text that never arrived is not taken for someone else's same text beside an option", async () => {
    await startChanging();
    retype("一樣");
    vi.spyOn(mockApi, "answerExternalCard").mockRejectedValueOnce(new TypeError("offline"));
    fireEvent.click(send());
    await screen.findByTestId("ask-send-error");
    await answerOfSomeoneElse({ optionIdxs: [1], text: "一樣" });
    fireEvent.click(send());
    expect(await unsent()).toBe("你的回覆沒有送出，因為這份回覆剛才已經有人改過了。你填的內容：一樣");
    expect(answerText()).toBe("你的回覆拿掉欄位一樣");
  });

  it("the option tagged 目前 sent too late is among what was not sent", async () => {
    await startChanging({ text: "原本的" });
    await answerOfSomeoneElse({ text: "別人的" });
    sendOption(1);
    expect(await unsent()).toBe("你的回覆沒有送出，因為這份回覆剛才已經有人改過了。你填的內容：拿掉欄位原本的");
  });

  it("once attachments are turned off, the files sent before can be kept or removed, and none added", async () => {
    await startChanging({ attachments: [PLAN, { ...PLAN, id: "att-2", filename: "報價.pdf" }] }, { external: NO_FILES.external });
    expect(paperclip()).toBeNull();
    expect(stagedFiles()).toEqual(["欄位順序.xlsx", "報價.pdf"]);
    fireEvent.click(document.querySelector<HTMLButtonElement>("[class*=chat__preview-remove]")!);
    expect(stagedFiles()).toEqual(["報價.pdf"]);
    retype("改過的");
    fireEvent.click(send());
    await waitFor(() => expect(answerText()).toBe("你的回覆改過的報價.pdf"));
  });

  it("attachments turned on while the page was open are offered on 重新決定, beside what was typed meanwhile", async () => {
    await showReview({ text: "原本的" }, { external: { ...NO_FILES.external!, answeredTs: ANSWERED } });
    await mockApi.updateReplyCardExternal("rc-tttttt", { allowAttachments: true });
    openForm();
    retype("補上檔案");
    vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockImplementation(() => (paperclip() ? 118 : 98));
    await waitFor(() => expect(paperclip()).not.toBeNull());
    expect(changeBox().value).toBe("補上檔案");
    expect(changeBox().style.height, "the box is narrower beside the paperclip").toBe("118px");
    pick(mkFile("a.pdf"));
    fireEvent.click(send());
    await waitFor(() => expect(answerText()).toBe("你的回覆補上檔案a.pdf"));
  });

  it("attachments turned off while the page was open are no longer offered on 重新決定", async () => {
    await showReview({ text: "原本的" });
    await mockApi.updateReplyCardExternal("rc-tttttt", { allowAttachments: false });
    openForm();
    expect(paperclip()).not.toBeNull();
    await waitFor(() => expect(paperclip()).toBeNull());
    expect(changeBox().value).toBe("原本的");
  });

  it.each([
    ["settled", (card: ExternalCardView) => ({ ...card, state: "handled" as const })],
    ["at another answer", (card: ExternalCardView) => ({ ...card, externalAnswer: { ...card.externalAnswer!, answeredTs: ANSWERED + 1 } })],
  ])("a card found %s on 重新決定 leaves the form as it was, files included", async (_, change) => {
    await showReview({ text: "原本的" });
    const card = await mockApi.getExternalCard(TOKEN);
    const read = vi.spyOn(mockApi, "getExternalCard").mockResolvedValueOnce({ ...change(card), attachmentLimits: null });
    openForm();
    pick(mkFile("a.pdf"));
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(1);
    expect(stagedFiles()).toEqual(["a.pdf"]);
    expect(screen.queryByTestId("ask-send-error")).toBeNull();
  });

  it("重新決定 works on when the card cannot be read then", async () => {
    await showReview({ text: "原本的" });
    vi.spyOn(mockApi, "getExternalCard").mockRejectedValueOnce(new TypeError("offline"));
    openForm();
    retype("改過的");
    await act(async () => {});
    fireEvent.click(send());
    await waitFor(() => expect(answerText()).toBe("你的回覆改過的"));
  });

  it("what 重新決定 read too late changes nothing on the answer sent since", async () => {
    await showReview({ text: "原本的" });
    let arrive = () => {};
    const stale = await mockApi.getExternalCard(TOKEN);
    vi.spyOn(mockApi, "getExternalCard").mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (arrive = resolve));
      return { ...stale, attachmentLimits: null };
    });
    openForm();
    retype("改過的");
    fireEvent.click(send());
    await waitFor(() => expect(answerText()).toBe("你的回覆改過的"));
    await act(async () => arrive());
    expect(answerText()).toBe("你的回覆改過的");
    openForm();
    expect(paperclip()).not.toBeNull();
  });

  it("files whose reply was lost: a card still at the earlier answer keeps the form as it was", async () => {
    await startChanging({ attachments: [PLAN] });
    retype("改過的");
    pick(mkFile("新的.pdf"));
    vi.spyOn(mockApi, "answerExternalCard").mockRejectedValueOnce(new TypeError("connection reset"));
    fireEvent.click(send());
    expect((await screen.findByTestId("ask-send-error")).textContent).toBe("送出失敗，你填的內容還在，請再送一次。");
    expect(changeBox().value).toBe("改過的");
    expect(stagedFiles()).toEqual(["欄位順序.xlsx", "新的.pdf"]);
    await waitFor(() => expect(send().disabled).toBe(false));
    fireEvent.click(send());
    await waitFor(() => expect(answerText()).toBe("你的回覆改過的欄位順序.xlsx新的.pdf"));
  });

  it("取消 after a lost reply shows what the station holds, not the answer from before", async () => {
    await startChanging();
    retype("改過的");
    loseNextReply();
    fireEvent.click(send());
    await screen.findByTestId("ask-send-error");
    fireEvent.click(button("取消"));
    await waitFor(() => expect(answerText()).toBe("你的回覆改過的"));
    expect(document.activeElement).toBe(button("重新決定"));
  });

  it("after an earlier 取消 that read the card again, what was not sent still takes the focus", async () => {
    await startChanging();
    retype("改過的");
    vi.spyOn(mockApi, "answerExternalCard")
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockRejectedValueOnce(new ApiError("x", 409, "", ""));
    fireEvent.click(send());
    await screen.findByTestId("ask-send-error");
    fireEvent.click(button("取消"));
    await waitFor(() => expect(document.activeElement).toBe(button("重新決定")));
    openForm();
    retype("改過的");
    vi.spyOn(mockApi, "getExternalCard").mockRejectedValueOnce(new TypeError("offline"));
    fireEvent.click(send());
    await screen.findByTestId("ask-failed");
    fireEvent.click(button("再試一次"));
    await shown("review");
    expect(await unsent()).toBe("你的回覆沒有送出。你填的內容：改過的");
    expect(document.activeElement).toBe(screen.getByTestId("ask-unsent"));
  });

  it("the card cannot be read after a refusal: the words stay, also when the retry finds the earlier answer", async () => {
    await startChanging();
    retype("改過的");
    vi.spyOn(mockApi, "answerExternalCard").mockRejectedValueOnce(new ApiError("x", 409, "", ""));
    vi.spyOn(mockApi, "getExternalCard").mockRejectedValueOnce(new TypeError("offline"));
    fireEvent.click(send());
    await screen.findByTestId("ask-failed");
    fireEvent.click(button("再試一次"));
    await shown("review");
    expect(await unsent()).toBe("你的回覆沒有送出。你填的內容：改過的");
    expect(answerText()).toBe("你的回覆拿掉欄位");
  });

  it("the link was revoked meanwhile: the words stay beside the notice", async () => {
    await startChanging();
    retype("改過的");
    await mockApi.revokeExternalLink("rc-tttttt");
    fireEvent.click(send());
    await screen.findByTestId("ask-closed");
    expect(await unsent()).toBe("你的回覆沒有送出。你填的內容：改過的");
  });

  describe("a secret whose reply was lost", () => {
    const CHANGED = "你的回覆沒有送出，因為這份回覆剛才已經有人改過了。";
    const provide = (value: string) => {
      fireEvent.change(screen.getByTestId("reply-secret-input"), { target: { value } });
      fireEvent.click(screen.getByTestId("reply-secret-send"));
    };
    /** A try without a reply, which the station stored or never got. */
    async function provideInVain(value: string, stored: boolean) {
      const real = mockApi.provideExternalCardSecret.bind(mockApi);
      const post = vi.spyOn(mockApi, "provideExternalCardSecret").mockImplementationOnce(async (...sent) => {
        if (stored) await real(...sent);
        throw new TypeError("the reply was lost");
      });
      provide(value);
      await waitFor(() => expect(post).toHaveBeenCalled());
      await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>("reply-secret-send").disabled).toBe(false));
      post.mockRestore();
    }

    // The station says that it holds a value, not which.
    it.each([
      ["one value, which landed, is sent again: it counts as sent", [["key-1", true]], "key-1", null],
      ["one value landed and another is sent: that one did not", [["key-1", true]], "key-2", CHANGED],
      ["two values, of which the first landed, and the second is sent again: nobody can tell", [["key-1", true], ["key-2", false]], "key-2", CHANGED],
      ["two values, of which the second landed, and the second is sent again: nobody can tell", [["key-1", false], ["key-2", true]], "key-2", CHANGED],
    ] as const)("%s", async (_, lost, last, notice) => {
      await startChanging({ optionIdxs: null, secretProvided: true }, SECRET);
      for (const [value, stored] of lost) await provideInVain(value, stored);
      provide(last);
      await screen.findByTestId("ask-your-answer");
      expect(screen.queryByTestId("ask-unsent")?.textContent ?? null).toBe(notice);
      expect(document.body.innerHTML).not.toContain("key-");
    });
  });
});

describe("a card that was settled", () => {
  const settled = (over: Partial<ReplyCard>) => mkCard({ status: "answered", answeredTs: now() - 30, ...over });

  it("the owner confirmed the reader's answer: it still shows, and nothing can be typed", async () => {
    __injectMockReplyCard(settled({ externalAnswer: picked() }));
    renderPage();
    await shown("handled");
    expect(greeting()).toBe("謝謝你的回覆！");
    expect(answerText()).toBe("你的回覆拿掉欄位");
    expect(statusText()).toBe("已處理");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  const owners = { optionIdxs: [0], text: "先留", attachments: [] };
  const ownerFirst = async () => __injectMockReplyCard(settled({ answer: owners }));
  const ownerInstead = async () => {
    __injectMockReplyCard(mkCard({ external: { ...mkCard().external!, answeredTs: now() - 60 }, externalAnswer: picked() }));
    await mockApi.answerReplyCard("rc-tttttt", owners);
  };
  it.each([
    ["answered by the owner first", ownerFirst, "taken", "負責人已回覆"],
    ["the owner decided instead of taking the reader's answer", ownerInstead, "replaced", "負責人已另行決定"],
  ] as const)("%s: the card with options nobody can pick, and nobody's answer", async (_, decide, state, status) => {
    await decide();
    renderPage();
    await shown(state);
    expect(statusText()).toBe(status);
    expect(screen.queryByTestId("ask-your-answer")).toBeNull();
    expect(greeting(), "nobody is thanked for an answer").toBe("這個問題已經有答案了，謝謝你！");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("要不要保留「客戶代碼」？");
    const options = screen.getAllByTestId<HTMLButtonElement>("reply-option");
    expect(options).toHaveLength(mkCard().options.length);
    for (const o of options) {
      expect(o.disabled).toBe(true);
      expect(o.className).not.toContain("current");
    }
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.querySelector(".ask")!.textContent).not.toContain("先留");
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
    sendOption(1);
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
    await fillIn();
    await mockApi.answerExternalCard(TOKEN, { optionIdxs: [0] });
    fireEvent.click(send());
    expect(await unsent()).toBe("你的回覆沒有送出，因為已經有人先回覆了。你填的內容：我的回答");
    await shown("review");
    expect(greeting(), "their answer was not taken").toBeNull();
    expect(await storedAnswer()).toEqual(picked({ optionIdxs: [0] }));
  });

  it("an option sent too late keeps the words typed beside it too", async () => {
    await fillIn();
    await mockApi.answerReplyCard("rc-tttttt", { text: "先這樣" });
    sendOption(1);
    expect(await unsent()).toBe("你的回覆沒有送出，因為已經有人先回覆了。你填的內容：拿掉欄位我的回答");
    await shown("taken");
    expect(document.querySelector(".ask")!.textContent).not.toContain("先這樣");
  });

  it("the reply was lost and the owner decided instead, which deleted the answer: nobody claims that it was not sent", async () => {
    await fillIn();
    const real = mockApi.answerExternalCard.bind(mockApi);
    vi.spyOn(mockApi, "answerExternalCard").mockImplementationOnce(async (token, answer) => {
      await real(token, answer);
      await mockApi.answerReplyCard("rc-tttttt", { text: "先這樣" });
      throw new TypeError("the reply was lost");
    });
    fireEvent.click(send());
    await screen.findByTestId("ask-send-error");
    fireEvent.click(send());
    expect(await unsent()).toBe("你填的內容：我的回答");
    await shown("replaced");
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

  describe("what stands in the text box of a secret card", () => {
    const LEFT_OUT = "密鑰已送出，但你在輸入框填的內容沒有送出。如果再送出，會取代密鑰。你填的內容：5 月到期where.txt";
    const provide = () => {
      fireEvent.change(screen.getByTestId("reply-secret-input"), { target: { value: "key-1" } });
      fireEvent.click(screen.getByTestId("reply-secret-send"));
    };
    async function fillInBeside() {
      __injectMockReplyCard(withFiles(SECRET));
      renderPage();
      await shown("open");
      fireEvent.change(box(), { target: { value: " 5 月到期 " } });
      pick(mkFile("where.txt"));
    }

    it("does not go along with the secret, stays on screen, and is said to replace it", async () => {
      await fillInBeside();
      provide();
      await shown("review");
      expect(await unsent()).toBe(LEFT_OUT);
      expect(document.activeElement).toBe(screen.getByTestId("ask-unsent"));
      expect(answerText()).toBe("你的回覆已提供");
      expect(greeting(), "the secret did go through").toBe("謝謝你的回覆！");
      expect(document.body.innerHTML).not.toContain("key-1");
    });

    it("stays on screen when the secret is refused", async () => {
      await fillInBeside();
      await mockApi.answerExternalCard(TOKEN, { text: "先不給" });
      provide();
      expect(await unsent()).toBe("你的回覆沒有送出，因為已經有人先回覆了。你填的內容：5 月到期where.txt");
      expect(document.body.innerHTML).not.toContain("key-1");
    });

    it("is told apart from a secret that landed although its reply was lost", async () => {
      await fillInBeside();
      const real = mockApi.provideExternalCardSecret.bind(mockApi);
      vi.spyOn(mockApi, "provideExternalCardSecret").mockImplementationOnce(async (...sent) => {
        await real(...sent);
        throw new TypeError("the reply was lost");
      });
      provide();
      await screen.findByTestId("ask-send-error");
      provide();
      expect(await unsent()).toBe(LEFT_OUT);
      expect(greeting()).toBe("謝謝你的回覆！");
    });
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

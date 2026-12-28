import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { I18nProvider } from "../i18n";
import { MentionRosterContext, useMentionRoster } from "../hooks/useMentionComposer";
import {
  ReplyCardAnsweredBody,
  ReplyCardExpiredBody,
  ReplyCardWaitingBody,
} from "./ReplyCardBody";
import type { OutsourceWorkerView, ReplyCard, ReplyCardAnswerInput } from "../api/adapter";
import { ApiError } from "../api/errors";
import {
  getChatAttachError,
  getChatDraft,
  replyCardAdditionDraftKey,
  replyCardAnswerDraftKey,
  replyCardReanswerDraftKey,
  saveChatDraftQuote,
  setChatAttachError,
} from "../lib/chatDraftStore";
import { resetOutgoing } from "../lib/outbox";
import { hasRegisteredUnsavedWork, hasUnsentInput } from "../lib/unsavedInput";
import { api } from "../api";

beforeEach(() => {
  resetOutgoing();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function mkCard(over: Partial<ReplyCard> = {}): ReplyCard {
  return {
    id: "rc-1",
    from: "mira",
    kind: "decision",
    summary: "這批要走哪幾條線？",
    body: "",
    options: [
      { text: "走海運", aiPick: false },
      { text: "走空運", aiPick: false },
    ],
    selectMode: "multi",
    status: "waiting",
    attachments: [],
    createdTs: Date.now() / 1000 - 600,
    answeredTs: null,
    chatMessageId: "msg-1",
    answer: null,
    ...over,
  };
}

function answeredCard(over: Partial<ReplyCard> = {}): ReplyCard {
  return mkCard({
    status: "answered",
    answeredTs: Date.now() / 1000 - 60,
    answer: {
      optionIdxs: [0],
      text: "",
      attachments: [],
      replyExcerpt: "原本引用的那段",
    },
    ...over,
  });
}

function movFile(name: string): File {
  return new File(["moov"], name, { type: "video/quicktime" });
}

const workers: OutsourceWorkerView[] = [
  {
    id: "ow-7",
    codename: "O-7",
    model: "",
    effort: "",
    status: "active",
    taskId: "t-492",
    taskNo: "T-492",
    taskTitle: "Fix chat mention list",
  },
];

function Roster({ children }: { children: ReactNode }) {
  const roster = useMentionRoster([], workers, { backTo: "replies" });
  return <MentionRosterContext.Provider value={roster}>{children}</MentionRosterContext.Provider>;
}

function renderWaiting(
  card: ReplyCard,
  onAnswer: (input: ReplyCardAnswerInput) => Promise<void> = async () => {},
) {
  const u = render(
    <I18nProvider>
      <Roster>
        <ReplyCardWaitingBody card={card} onAnswer={onAnswer} />
      </Roster>
    </I18nProvider>,
  );
  return {
    ...u,
    input: () => u.container.querySelector(".chat__input") as HTMLTextAreaElement,
    send: () => u.container.querySelector(".chat__send") as HTMLButtonElement,
    outgoing: () => u.container.querySelector<HTMLElement>('[data-testid="outgoing-answer"]'),
    quote: () => u.queryByTestId("reply-composer-quote")?.textContent ?? null,
    files: () =>
      [...u.container.querySelectorAll(".chat__preview-file")].map(
        (e) => e.textContent,
      ),
    pick: (file: File) =>
      fireEvent.change(
        u.container.querySelector(".chat__file-input") as HTMLInputElement,
        { target: { files: [file] } },
      ),
  };
}

function renderAnswered(
  card: ReplyCard,
  onReanswer: (input: ReplyCardAnswerInput) => Promise<void> = async () => {},
) {
  const u = render(
    <I18nProvider>
      <ReplyCardAnsweredBody card={card} onReanswer={onReanswer} />
    </I18nProvider>,
  );
  return {
    ...u,
    input: () => u.container.querySelector(".chat__input") as HTMLTextAreaElement | null,
    quote: () => u.queryByTestId("reply-composer-quote")?.textContent ?? null,
    outgoing: () => u.container.querySelector<HTMLElement>('[data-testid="outgoing-answer"]'),
  };
}

describe("ReplyCardWaitingBody", () => {
  it("restores the typed text, a picked video and the quote after the card is unmounted and mounted again", async () => {
    saveChatDraftQuote(replyCardAnswerDraftKey("rc-1"), "要引用的段落");
    const first = renderWaiting(mkCard());
    expect(
      (first.container.querySelector(".chat__file-input") as HTMLInputElement).accept,
    ).toBe("image/*,video/*,.pdf,.txt,.log,.csv,.json,.md,.zip,.doc,.docx,.xls,.xlsx,.ppt,.pptx");
    fireEvent.change(first.input(), { target: { value: "先寫一半" } });
    first.pick(movFile("IMG_0001.MOV"));
    await waitFor(() => expect(first.files()).toHaveLength(1));
    first.unmount();

    const second = renderWaiting(mkCard());
    expect(second.input().value).toBe("先寫一半");
    expect(second.files()).toEqual(["IMG_0001.MOV4 B×"]);
    expect(second.quote()).toBe("引用原文要引用的段落");
  });

  it("keeps each card's draft to itself", () => {
    const a = renderWaiting(mkCard({ id: "rc-a" }));
    fireEvent.change(a.input(), { target: { value: "給 A 的回覆" } });
    a.unmount();

    const b = renderWaiting(mkCard({ id: "rc-b" }));
    expect(b.input().value).toBe("");
    b.unmount();

    const again = renderWaiting(mkCard({ id: "rc-a" }));
    expect(again.input().value).toBe("給 A 的回覆");
  });

  it("starts empty after a successful answer, even when the card unmounts before the answer settles", async () => {
    let settle: () => void = () => {};
    const first = renderWaiting(
      mkCard(),
      () => new Promise<void>((resolve) => (settle = resolve)),
    );
    fireEvent.change(first.input(), { target: { value: "送出這句" } });
    fireEvent.click(first.send());
    first.unmount();
    settle();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const second = renderWaiting(mkCard());
    expect(second.input().value).toBe("");
  });

  it("drops a staging refusal once the last composer is gone, while the draft stays", async () => {
    const key = replyCardAnswerDraftKey("rc-1");
    const first = renderWaiting(mkCard());
    fireEvent.change(first.input(), { target: { value: "留著" } });
    setChatAttachError(key, "檔案太大");
    first.unmount();
    await Promise.resolve();

    expect(getChatAttachError(key)).toBeNull();
    expect(renderWaiting(mkCard()).input().value).toBe("留著");
  });

  it("shows the answer as sending where 你選的 goes, closing the options and the box, in a card remounted while it is in flight; a failure marks it not sent and the resend answers once without uploading the file again", async () => {
    const upload = vi.spyOn(api, "uploadAttachment").mockResolvedValue("att-000000000007");
    vi.spyOn(api, "getReplyCard").mockResolvedValue(mkCard());
    let fail: () => void = () => {};
    const sent: ReplyCardAnswerInput[] = [];
    const onAnswer = vi
      .fn<(input: ReplyCardAnswerInput) => Promise<void>>()
      .mockImplementationOnce(
        () => new Promise<void>((_, reject) => (fail = () => reject(new Error("offline")))),
      )
      .mockImplementation(async (input) => {
        sent.push(input);
      });
    const first = renderWaiting(mkCard(), onAnswer);
    fireEvent.click(first.getByText("走空運"));
    fireEvent.change(first.input(), { target: { value: "送出途中切頁" } });
    first.pick(movFile("IMG_0001.MOV"));
    await waitFor(() => expect(first.files()).toHaveLength(1));
    fireEvent.click(first.send());
    first.unmount();

    const second = renderWaiting(mkCard(), onAnswer);
    expect(second.input()).toBeNull();
    expect(second.container.querySelector(".reply-card__options")).toBeNull();
    expect(second.outgoing()!.textContent).toBe("你選的走空運送出途中切頁");
    expect(second.getByTestId("outgoing-sending").textContent).toBe("傳送中…");
    expect(second.outgoing()!.dataset.state).toBe("sending");

    await waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(1));
    fail();
    const resend = await waitFor(() => second.getByLabelText("重新傳送"));
    expect(second.outgoing()!.dataset.state).toBe("failed");
    expect(second.getByText("查看當初選項")).toBeTruthy();

    fireEvent.click(resend);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      optionIdxs: [1],
      text: "送出途中切頁",
      attachments: [{ id: "att-000000000007" }],
    });
    expect(upload).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(second.outgoing()).toBeNull());
  });

  it("a resend of an answer that landed while its reply was lost finds it on the card and answers nothing more", async () => {
    vi.spyOn(api, "uploadAttachment").mockResolvedValue("att-000000000008");
    vi.spyOn(api, "getReplyCard").mockResolvedValue(
      answeredCard({
        answer: {
          optionIdxs: [1],
          text: "已經送到了",
          attachments: [
            { id: "att-000000000008", url: "/api/chat/attachments/att-000000000008", filename: "IMG_0001.MOV", mime: "video/quicktime", isImage: false },
          ],
          replyExcerpt: "",
        },
      }),
    );
    const onAnswer = vi
      .fn<(input: ReplyCardAnswerInput) => Promise<void>>()
      .mockRejectedValue(new Error("timeout"));
    const u = renderWaiting(mkCard(), onAnswer);
    fireEvent.click(u.getByText("走空運"));
    fireEvent.change(u.input(), { target: { value: "已經送到了" } });
    u.pick(movFile("IMG_0001.MOV"));
    await waitFor(() => expect(u.files()).toHaveLength(1));
    fireEvent.click(u.send());
    const resend = await waitFor(() => u.getByLabelText("重新傳送"));

    fireEvent.click(resend);
    await waitFor(() => expect(u.outgoing()).toBeNull());
    expect(onAnswer).toHaveBeenCalledTimes(1);
  });

  it("drops a failed answer once the card is answered or expired: no 未送出 comes back and nothing unsaved holds off a reload", async () => {
    const bodies = {
      answered: () =>
        render(
          <I18nProvider>
            <ReplyCardAnsweredBody card={answeredCard()} onReanswer={async () => {}} />
          </I18nProvider>,
        ),
      expired: () =>
        render(
          <I18nProvider>
            <ReplyCardExpiredBody card={mkCard({ status: "expired" })} />
          </I18nProvider>,
        ),
    };
    for (const [status, renderSettled] of Object.entries(bodies)) {
      const waiting = renderWaiting(mkCard(), async () => {
        throw new Error("offline");
      });
      fireEvent.change(waiting.input(), { target: { value: `沒送到（${status}）` } });
      fireEvent.click(waiting.send());
      await waitFor(() => expect(waiting.outgoing()!.dataset.state).toBe("failed"));
      expect(hasRegisteredUnsavedWork()).toBe(true);
      waiting.unmount();

      renderSettled().unmount();

      expect(hasRegisteredUnsavedWork()).toBe(false);
      const again = renderWaiting(mkCard());
      expect(again.outgoing()).toBeNull();
      again.unmount();
    }
  });

  it("after a failed answer, 查看當初選項 → 重新決定 brings the unsent text as typed (@name, not a link), file and ticks back into the box, and its send does not upload the file again", async () => {
    const upload = vi.spyOn(api, "uploadAttachment").mockResolvedValue("att-000000000001");
    const sent: ReplyCardAnswerInput[] = [];
    const onAnswer = vi
      .fn<(input: ReplyCardAnswerInput) => Promise<void>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(async (input) => {
        sent.push(input);
      });
    const u = renderWaiting(mkCard(), onAnswer);
    fireEvent.click(u.getByText("走空運"));
    fireEvent.change(u.input(), { target: { value: "@O-7 送不出去" } });
    u.pick(movFile("IMG_0001.MOV"));
    await waitFor(() => expect(u.files()).toHaveLength(1));
    fireEvent.click(u.send());

    await waitFor(() => expect(u.outgoing()!.dataset.state).toBe("failed"));
    expect(u.outgoing()!.textContent).toBe("你選的走空運@O-7 送不出去");
    expect(
      Array.from(u.container.querySelectorAll('[data-testid="outgoing-file"]')).map((c) => c.textContent),
    ).toEqual(["IMG_0001.MOV未送出 · 4 B"]);
    fireEvent.click(u.getByText("查看當初選項"));
    fireEvent.click(u.getByText("重新決定"));

    expect(u.outgoing()).toBeNull();
    expect(u.input().value).toBe("@O-7 送不出去");
    expect(u.files()).toEqual(["IMG_0001.MOV4 B×"]);
    expect(
      Array.from(u.container.querySelectorAll('[data-testid="reply-option"]')).map(
        (o) => (o as HTMLElement).dataset.selected,
      ),
    ).toEqual(["false", "true"]);

    fireEvent.click(u.send());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      optionIdxs: [1],
      text: "[@O-7](/#office/worker/ow-7) 送不出去",
      attachments: [{ id: "att-000000000001" }],
    });
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("after a failed answer of a single card, 重新決定 brings its option back into the box, picked", async () => {
    const onAnswer = vi.fn<(input: ReplyCardAnswerInput) => Promise<void>>().mockRejectedValueOnce(new Error("offline")).mockResolvedValue();
    const u = renderWaiting(mkCard({ selectMode: "single" }), onAnswer);
    fireEvent.click(u.getByText("走空運"));
    fireEvent.click(u.send());
    await waitFor(() => expect(u.outgoing()!.dataset.state).toBe("failed"));
    fireEvent.click(u.getByText("查看當初選項"));
    fireEvent.click(u.getByText("重新決定"));
    expect(
      Array.from(u.container.querySelectorAll('[data-testid="reply-option"]')).map((o) => o.getAttribute("aria-pressed")),
    ).toEqual(["false", "true"]);
    fireEvent.click(u.send());
    await waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(2));
    expect(onAnswer).toHaveBeenLastCalledWith({ optionIdxs: [1], text: "", attachments: [] });
  });
});

describe("ReplyCardAnsweredBody", () => {
  it("reopens 重新決定 with the typed text and the quote after the card is unmounted and mounted again", () => {
    const first = renderAnswered(answeredCard());
    fireEvent.click(first.getByText("查看當初選項"));
    fireEvent.click(first.getByText("重新決定"));
    fireEvent.change(first.input()!, { target: { value: "改成這樣" } });
    first.unmount();

    const second = renderAnswered(answeredCard());
    expect(second.input()?.value).toBe("改成這樣");
    expect(second.quote()).toBe("引用原文原本引用的那段");
  });

  it("brings 重新決定 back when 查看當初選項 is collapsed and expanded again", () => {
    const u = renderAnswered(answeredCard());
    fireEvent.click(u.getByText("查看當初選項"));
    fireEvent.click(u.getByText("重新決定"));
    fireEvent.change(u.input()!, { target: { value: "改到一半" } });
    fireEvent.click(u.getByText("收合選項"));
    expect(u.input()).toBeNull();

    fireEvent.click(u.getByText("查看當初選項"));
    expect(u.input()?.value).toBe("改到一半");
  });

  it("keeps a removed quote removed when 重新決定 comes back", () => {
    const u = renderAnswered(answeredCard());
    fireEvent.click(u.getByText("查看當初選項"));
    fireEvent.click(u.getByText("重新決定"));
    fireEvent.click(u.getByLabelText("取消引用"));
    fireEvent.change(u.input()!, { target: { value: "不引用了" } });
    fireEvent.click(u.getByText("收合選項"));

    fireEvent.click(u.getByText("查看當初選項"));
    expect(u.input()?.value).toBe("不引用了");
    expect(u.quote()).toBeNull();
  });

  it("does not reopen 重新決定 when it was only opened and nothing was written", () => {
    const first = renderAnswered(answeredCard());
    fireEvent.click(first.getByText("查看當初選項"));
    fireEvent.click(first.getByText("重新決定"));
    first.unmount();

    const second = renderAnswered(answeredCard());
    expect(second.input()).toBeNull();
  });

  it("a failed re-answer stays as not sent in the answer's place, 重新決定 brings its text back, and a successful one leaves no draft", async () => {
    const failing = renderAnswered(answeredCard(), async () => {
      throw new Error("offline");
    });
    fireEvent.click(failing.getByText("查看當初選項"));
    fireEvent.click(failing.getByText("重新決定"));
    fireEvent.change(failing.input()!, { target: { value: "改不過去" } });
    fireEvent.click(failing.container.querySelector(".chat__send")!);
    expect(failing.input()).toBeNull();
    await waitFor(() => expect(failing.outgoing()!.dataset.state).toBe("failed"));
    expect(failing.queryByTestId("final-answer")).toBeNull();
    failing.unmount();

    const succeeding = renderAnswered(answeredCard());
    fireEvent.click(succeeding.getByText("查看當初選項"));
    fireEvent.click(succeeding.getByText("重新決定"));
    expect(succeeding.input()?.value).toBe("改不過去");
    fireEvent.click(succeeding.container.querySelector(".chat__send")!);
    await waitFor(() => expect(succeeding.outgoing()).toBeNull());
    expect(succeeding.input()).toBeNull();
    expect(getChatDraft(replyCardReanswerDraftKey("rc-1"))).toBeUndefined();
  });

  it("drops the 重新決定 draft when 取消 is pressed", () => {
    const first = renderAnswered(answeredCard());
    fireEvent.click(first.getByText("查看當初選項"));
    fireEvent.click(first.getByText("重新決定"));
    fireEvent.change(first.input()!, { target: { value: "算了" } });
    fireEvent.click(first.getByText("取消"));
    first.unmount();

    const second = renderAnswered(answeredCard());
    expect(second.input()).toBeNull();
    fireEvent.click(second.getByText("查看當初選項"));
    fireEvent.click(second.getByText("重新決定"));
    expect(second.input()?.value).toBe("");
    expect(second.quote()).toBe("引用原文原本引用的那段");
  });

  it("keeps the 重新決定 draft apart from the answer draft of the same card", () => {
    const waiting = renderWaiting(mkCard());
    fireEvent.change(waiting.input(), { target: { value: "作答草稿" } });
    waiting.unmount();

    const answered = renderAnswered(answeredCard());
    expect(answered.input()).toBeNull();
    fireEvent.click(answered.getByText("查看當初選項"));
    fireEvent.click(answered.getByText("重新決定"));
    expect(answered.input()?.value).toBe("");
  });
});

describe("the picked options in the draft", () => {
  const OPTIONS = ["走海運", "走空運", "先擱著"].map((text, i) => ({ text, aiPick: i === 0 }));
  type Kind = ReplyCard["selectMode"];
  const waiting = (selectMode: Kind) => mkCard({ selectMode, options: OPTIONS });
  const answered = (selectMode: Kind) =>
    answeredCard({
      selectMode,
      options: OPTIONS,
      answer: { optionIdxs: [0], text: "", attachments: [], replyExcerpt: "" },
    });
  /** Someone outside picked 走空運, and the owner has not passed it on yet. */
  const underReview = (selectMode: Kind) =>
    mkCard({
      selectMode,
      options: OPTIONS,
      external: { waitingFor: "Amy", allowAttachments: false, answeredTs: 5, link: null },
      externalAnswer: { optionIdxs: [1], text: "", attachments: [], secretProvided: false },
    });

  const openRedecide = (u: ReturnType<typeof render>) => {
    fireEvent.click(u.getByText("查看當初選項"));
    fireEvent.click(u.getByText("重新決定"));
  };
  /** A press right after the swap would count as the second one of a double click. */
  const swap = (u: ReturnType<typeof render>, name: "另行決定" | "取消") => {
    fireEvent.click(u.getByText(name));
    const now = performance.now();
    vi.spyOn(performance, "now").mockReturnValue(now + 1000);
  };
  const modes = {
    "a first answer": { card: waiting, show: renderWaiting, open: () => {} },
    重新決定: { card: answered, show: renderAnswered, open: openRedecide },
    另行決定: {
      card: underReview,
      show: renderWaiting,
      open: (u: ReturnType<typeof render>) => swap(u, "另行決定"),
    },
  };

  const chips = (u: ReturnType<typeof render>) => u.queryAllByTestId("reply-option");
  const picked = (u: ReturnType<typeof render>) =>
    chips(u).flatMap((o, i) => (o.dataset.selected === "true" ? [i] : []));
  const type = (u: ReturnType<typeof render>, value: string) =>
    fireEvent.change(u.container.querySelector(".chat__input")!, { target: { value } });
  const send = (u: ReturnType<typeof render>) => fireEvent.click(u.container.querySelector(".chat__send")!);
  const answers = () => vi.fn<(input: ReplyCardAnswerInput) => Promise<void>>().mockResolvedValue();

  it.each([
    ["a first answer", "single", [], [2]],
    ["a first answer", "multi", [0], [0, 2]],
    ["重新決定", "single", [], [2]],
    ["重新決定", "multi", [0], [0, 2]],
    ["另行決定", "single", [], [2]],
    ["另行決定", "multi", [1], [1, 2]],
  ] as const)("%s on a %s card comes back with its picks and words, and sends both", async (mode, kind, before, after) => {
    const { card, show, open } = modes[mode];
    const onAnswer = answers();
    const first = show(card(kind), onAnswer);
    open(first);
    expect(picked(first)).toEqual(before);
    fireEvent.click(chips(first)[2]);
    type(first, "週五前");
    first.unmount();

    const second = show(card(kind), onAnswer);
    expect(picked(second)).toEqual(after);
    send(second);
    await waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(1));
    expect(onAnswer).toHaveBeenCalledWith({ optionIdxs: after, text: "週五前", attachments: [] });
    expect(hasUnsentInput(), "sent, the draft is gone").toBe(false);
  });

  it.each(Object.keys(modes) as (keyof typeof modes)[])(
    "%s left with a pick alone comes back open with it, and holds off a reload until then",
    (mode) => {
      const { card, show, open } = modes[mode];
      const first = show(card("single"));
      open(first);
      fireEvent.click(chips(first)[2]);
      first.unmount();
      expect(hasUnsentInput()).toBe(true);

      const second = show(card("single"));
      expect(picked(second)).toEqual([2]);
      fireEvent.click(chips(second)[2]);
      expect(hasUnsentInput(), "taken back, nothing is left").toBe(false);
    },
  );

  it.each(Object.keys(modes) as (keyof typeof modes)[])(
    "%s on a multi card whose proposed ticks were all cleared stays cleared, and sends the words alone",
    async (mode) => {
      const { card, show, open } = modes[mode];
      const onAnswer = answers();
      const first = show(card("multi"), onAnswer);
      open(first);
      fireEvent.click(first.getByTestId("reply-select-clear"));
      first.unmount();

      const second = show(card("multi"), onAnswer);
      expect(chips(second)).toHaveLength(3);
      expect(picked(second)).toEqual([]);
      type(second, "都不要");
      send(second);
      await waitFor(() => expect(onAnswer).toHaveBeenCalledWith({ text: "都不要", attachments: [] }));
    },
  );

  it.each(Object.keys(modes) as (keyof typeof modes)[])(
    "%s that failed comes back with the ticks it was sent with, a cleared proposal included",
    async (mode) => {
      const { card, show, open } = modes[mode];
      const u = show(card("multi"), () => Promise.reject(new Error("offline")));
      open(u);
      fireEvent.click(u.getByTestId("reply-select-clear"));
      type(u, "都不要");
      send(u);
      await waitFor(() => expect(u.outgoing()!.dataset.state).toBe("failed"));
      openRedecide(u);
      expect(picked(u)).toEqual([]);
      fireEvent.click(chips(u)[2]);
      send(u);
      await waitFor(() => expect(u.outgoing()!.dataset.state).toBe("failed"));
      u.unmount();

      const again = show(card("multi"));
      openRedecide(again);
      expect(picked(again)).toEqual([2]);
    },
  );

  it("取消 in 重新決定 drops the picks", () => {
    const u = renderAnswered(answered("multi"));
    openRedecide(u);
    fireEvent.click(chips(u)[2]);
    fireEvent.click(u.getByText("取消"));
    expect(hasUnsentInput()).toBe(false);
    fireEvent.click(u.getByText("重新決定"));
    expect(picked(u)).toEqual([0]);
  });

  it("收合選項 keeps the picks of 重新決定, and 查看當初選項 goes straight back to them", () => {
    const u = renderAnswered(answered("multi"));
    openRedecide(u);
    fireEvent.click(chips(u)[2]);
    fireEvent.click(u.getByText("收合選項"));
    fireEvent.click(u.getByText("查看當初選項"));
    expect(u.input()).not.toBeNull();
    expect(picked(u)).toEqual([0, 2]);
  });

  it("重新決定 whose ticks were put back as they stand does not come back open", () => {
    const first = renderAnswered(answered("multi"));
    openRedecide(first);
    fireEvent.click(chips(first)[2]);
    fireEvent.click(chips(first)[2]);
    first.unmount();
    expect(renderAnswered(answered("multi")).input()).toBeNull();
  });

  it("取消 in 另行決定 takes the words to the addition and drops the picks", () => {
    const u = renderWaiting(underReview("multi"));
    swap(u, "另行決定");
    fireEvent.click(chips(u)[2]);
    type(u, "椅子最多 10 張");
    swap(u, "取消");
    expect(getChatDraft(replyCardAnswerDraftKey("rc-1"))).toBeUndefined();
    expect(getChatDraft(replyCardAdditionDraftKey("rc-1"))).toEqual({ text: "椅子最多 10 張", attachments: [] });
    swap(u, "另行決定");
    expect(picked(u)).toEqual([1]);
  });

  it("an answer refused because the card is settled leaves no picks behind", async () => {
    const u = renderWaiting(waiting("multi"), () => Promise.reject(new ApiError("settled", 409, "conflict", "settled")));
    fireEvent.click(chips(u)[2]);
    send(u);
    await waitFor(() => expect(u.outgoing()).toBeNull());
    expect(hasUnsentInput()).toBe(false);
  });

  it.each([
    ["answered", () => renderAnswered(answered("multi"))],
    ["expired", () => render(<I18nProvider><ReplyCardExpiredBody card={mkCard({ status: "expired" })} /></I18nProvider>)],
  ])("a card %s elsewhere drops the unsent answer, and holds off no reload", (_, settled) => {
    const u = renderWaiting(waiting("multi"));
    fireEvent.click(chips(u)[2]);
    type(u, "週五前");
    u.unmount();
    settled();
    expect(hasUnsentInput()).toBe(false);
  });
});

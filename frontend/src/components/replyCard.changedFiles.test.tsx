// A file on an open reply card is deleted or restored: the card's status and
// stamps stay as they were, in each of the three places that show a card.

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { __injectMockReplyCard, __resetMock, mockApi } from "../api/mock";
import type { ReplyCard, SseDelta } from "../api/adapter";
import { ReplyCardsProvider } from "../hooks/useReplyCards";
import { I18nProvider } from "../i18n";
import { rereadFailed } from "../lib/failedReads";
import { deferred } from "../test/deferred";
import { sendOption } from "../test/sendOption";
import { WithSuggestedReplies } from "../test/suggestedReplies";
import { ChatReplyCard } from "./ChatReplyCard";
import { RepliesPage } from "./RepliesPage";
import { TaskReplyCard } from "./TaskReplyCard";

type Status = "waiting" | "answered";
const CARD = "rc-1";
const file = { id: "att-q", url: "/api/chat/attachment/att-q", filename: "計畫.md", mime: "text/markdown", isImage: false };

const card = (status: Status, over: Partial<ReplyCard> = {}) =>
  ({
    id: CARD,
    from: "mira",
    kind: "decision",
    summary: "可以嗎？",
    body: "",
    options: [{ text: "好", aiPick: true }],
    selectMode: "single",
    status,
    attachments: [file],
    createdTs: Date.now() / 1000 - 600,
    answeredTs: status === "answered" ? Date.now() / 1000 - 60 : null,
    chatMessageId: "msg-1",
    answer: status === "answered" ? { optionIdxs: [0], text: "", attachments: [] } : null,
    ...over,
  }) as unknown as ReplyCard;

const SURFACES = {
  "in the chat": (status: Status) => (
    <ChatReplyCard replyCardId={CARD} fallbackSummary="" initialStatus={status} />
  ),
  "on a task step": (status: Status) => (
    <TaskReplyCard replyCardId={CARD} fallbackSummary="" initialStatus={status} />
  ),
  "on the replies page": () => (
    <WithSuggestedReplies>
      <ReplyCardsProvider>
        <RepliesPage replyCardId={CARD} />
      </ReplyCardsProvider>
    </WithSuggestedReplies>
  ),
};
const CASES = (Object.keys(SURFACES) as (keyof typeof SURFACES)[]).flatMap((surface) =>
  (["waiting", "answered"] as const).map((status) => ({ surface, status })),
);

const deletedMarks = () => document.querySelectorAll(".deleted-file").length;
const openableFiles = () =>
  [...document.querySelectorAll("button")].filter(
    (b) => b.textContent?.includes(file.filename) && !b.closest(".deleted-file"),
  ).length;
const shown = () => ({ deleted: deletedMarks(), openable: openableFiles() });

async function openCard(surface: keyof typeof SURFACES, status: Status) {
  render(<I18nProvider>{SURFACES[surface](status)}</I18nProvider>);
  await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
  const collapsed = document.querySelector('[aria-expanded="false"]');
  if (deletedMarks() + openableFiles() === 0 && collapsed) fireEvent.click(collapsed);
  await waitFor(() => expect(deletedMarks() + openableFiles()).toBe(1));
}

beforeEach(() => {
  __resetMock();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  window.location.hash = "";
  vi.restoreAllMocks();
});

describe.each(CASES)("an open $status card $surface", ({ surface, status }) => {
  it("marks a file that is deleted elsewhere", async () => {
    __injectMockReplyCard(card(status));
    await openCard(surface, status);
    expect(shown()).toEqual({ deleted: 0, openable: 1 });
    await act(async () => void (await mockApi.deleteAttachments([file.id])));
    await waitFor(() => expect(shown()).toEqual({ deleted: 1, openable: 0 }));
  });

  it("brings the file back after 復原", async () => {
    __injectMockReplyCard(card(status));
    await mockApi.deleteAttachments([file.id]);
    await openCard(surface, status);
    fireEvent.click(screen.getByRole("button", { name: "復原 計畫.md" }));
    await waitFor(() => expect(shown()).toEqual({ deleted: 0, openable: 1 }));
  });
});

it.each(Object.keys(SURFACES) as (keyof typeof SURFACES)[])(
  "%s: a deleted file that only the answer carries is marked",
  async (surface) => {
    __injectMockReplyCard(
      card("answered", { attachments: [], answer: { optionIdxs: [0], text: "", attachments: [file] } } as never),
    );
    await openCard(surface, "answered");
    await act(async () => void (await mockApi.deleteAttachments([file.id])));
    await waitFor(() => expect(shown()).toEqual({ deleted: 1, openable: 0 }));
  },
);

// The events of these two name the card as well, before their own answers arrive.
describe("a card with a file leaves 等待回覆 once it is settled here", () => {
  const onTheList = () => document.getElementById(`reply-card-${CARD}`) !== null;
  async function openOnTheList() {
    __injectMockReplyCard(card("waiting"));
    render(
      <I18nProvider>
        <WithSuggestedReplies>
          <ReplyCardsProvider>
            <RepliesPage />
          </ReplyCardsProvider>
        </WithSuggestedReplies>
      </I18nProvider>,
    );
    await waitFor(() => expect(onTheList()).toBe(true));
    fireEvent.click(document.getElementById(`reply-card-${CARD}`)!);
    await waitFor(() => expect(openableFiles()).toBe(1));
  }
  const settled = () => act(async () => void (await new Promise((r) => setTimeout(r, 100))));

  it("by an answer", async () => {
    await openOnTheList();
    sendOption(document, 0);
    await settled();
    expect((await mockApi.getReplyCard(CARD)).status).toBe("answered");
    expect(onTheList()).toBe(false);
  });

  it("by 標為過期", async () => {
    await openOnTheList();
    fireEvent.click(screen.getByRole("button", { name: "標為過期" }));
    fireEvent.click([...document.querySelectorAll(".confirm-modal button")].at(-1)!);
    await settled();
    expect((await mockApi.getReplyCard(CARD)).status).toBe("expired");
    expect(onTheList()).toBe(false);
  });
});

describe("which event an open answered card is read again for", () => {
  async function openAnswered(surface: keyof typeof SURFACES, over: Partial<ReplyCard> = {}) {
    let hear!: (topic: string, delta?: SseDelta) => void;
    const sinks: (typeof hear)[] = [];
    vi.spyOn(api, "subscribeEvents").mockImplementation((cb) => {
      sinks.push(cb);
      return () => {};
    });
    hear = (topic, delta) => sinks.forEach((s) => s(topic, delta));
    __injectMockReplyCard(card("answered", over));
    await openCard(surface, "answered");
    const read = vi.spyOn(api, "getReplyCard");
    return { read, hear: (delta: SseDelta) => act(async () => hear("reply_card", delta)) };
  }
  const named = (id: string): SseDelta => ({ topic: "reply_card", names: { id }, ids: [id] });

  it.each(Object.keys(SURFACES) as (keyof typeof SURFACES)[])(
    "%s: its own and a resync, not another card's",
    async (surface) => {
      const { read, hear } = await openAnswered(surface);
      await hear(named("rc-other"));
      expect(read).not.toHaveBeenCalled();
      await hear(named(CARD));
      expect(read.mock.calls).toEqual([[CARD]]);
      await hear({ topic: "reply_card", names: {}, ids: [], resync: true });
      expect(read.mock.calls).toEqual([[CARD], [CARD]]);
    },
  );

  it("on the replies page, a read that failed is sent again on the next return to the page", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { read, hear } = await openAnswered("on the replies page");
    read.mockRejectedValueOnce(new Error("offline"));
    await mockApi.deleteAttachments([file.id]);
    await hear(named(CARD));
    expect(shown()).toEqual({ deleted: 0, openable: 1 });
    await act(async () => rereadFailed());
    expect(shown()).toEqual({ deleted: 1, openable: 0 });
  });

  it("on the replies page, an older read that arrives last does not replace the newer one", async () => {
    const { read, hear } = await openAnswered("on the replies page");
    const late = deferred<ReplyCard>();
    read.mockReturnValueOnce(late.promise);
    await hear(named(CARD));
    await hear(named(CARD));
    await act(async () =>
      late.resolve(card("answered", { attachments: [{ ...file, deleted: { restorableUntil: null } }] } as never)),
    );
    expect(shown()).toEqual({ deleted: 0, openable: 1 });
  });
});

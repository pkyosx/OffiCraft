// 請示頁: the 待外部回覆 label, the 回答者 filter and the external history.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { RepliesPage } from "./RepliesPage";
import {
  ReplyCardsProvider,
  useReplyCardWaitingCount,
  useReplyCardWaitingCountFrom,
} from "../hooks/useReplyCards";
import { __injectMockReplyCard, __resetMock, mockApi } from "../api/mock";
import type { ReplyCard } from "../api/adapter";
import { selectRepliesTab, toggleFilter } from "../test/tasksFilter";

const DAY = 86400;
const now = () => Date.now() / 1000;
const ext = (answeredTs: number | null = null) => ({
  waitingFor: "請 Amy 回覆",
  allowAttachments: false,
  answeredTs,
  link: "https://station.example/ask#tok",
});
const picked = { optionIdxs: [0], text: "", attachments: [], secretProvided: false };

function inject(id: string, over: Partial<ReplyCard> = {}) {
  __injectMockReplyCard({
    id,
    from: "mira",
    kind: "decision",
    summary: id,
    body: "",
    options: [{ text: "好", aiPick: false }],
    selectMode: "single",
    status: "waiting",
    attachments: [],
    createdTs: now() - 600,
    answeredTs: null,
    chatMessageId: `msg-${id}`,
    answer: null,
    ...over,
  });
}
const settled = (id: string, ageSecs: number, kind: "external" | "me" | "expired") =>
  inject(id, {
    status: kind === "expired" ? "expired" : "answered",
    answeredTs: kind === "expired" ? null : now() - ageSecs,
    expiredTs: kind === "expired" ? now() - ageSecs : null,
    external: ext(kind === "external" ? now() - ageSecs - 60 : null),
    answer: kind === "me" ? { optionIdxs: [0], text: "", attachments: [] } : null,
    externalAnswer: kind === "external" ? picked : null,
  });

function Badges() {
  return (
    <span data-testid="badges">{`${useReplyCardWaitingCount()}/${useReplyCardWaitingCountFrom("mira")}`}</span>
  );
}
const renderPage = () =>
  render(
    <I18nProvider>
      <ReplyCardsProvider>
        <Badges />
        <RepliesPage />
      </ReplyCardsProvider>
    </I18nProvider>,
  );
const ids = () => [...document.querySelectorAll<HTMLElement>("article")].map((el) => el.dataset.replyCardId);
const line = () => screen.getByTestId("replies-count-line").textContent;
/** The number each label wears, null for none. */
const numbers = () =>
  ["waiting", "external", "snoozed", "answered"].map(
    (v) => screen.queryByTestId(`replies-tab-count-${v}`)?.textContent ?? null,
  );

let listEnds: { cb: IntersectionObserverCallback }[];
/** Brings the list's end into view, for whatever watches it now. */
const reachListEnd = () =>
  act(async () => {
    for (const o of [...listEnds])
      o.cb([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
  });

beforeEach(() => {
  __resetMock();
  localStorage.clear();
  window.location.hash = "";
  listEnds = [];
  // jsdom has none; a card link scrolls to its card.
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private entry: { cb: IntersectionObserverCallback };
      constructor(cb: IntersectionObserverCallback) {
        this.entry = { cb };
      }
      observe() {
        listEnds.push(this.entry);
      }
      disconnect() {
        listEnds = listEnds.filter((e) => e !== this.entry);
      }
    },
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("only the member's file takes comments: one on theirs would reach the member as the owner's words", async () => {
  const page = (id: string) => ({ id, url: `/api/chat/attachment/${id}`, filename: `${id}.md`, mime: "text/markdown", isImage: false });
  inject("rc-files", {
    external: ext(now() - 5),
    attachments: [page("att-member")],
    externalAnswer: { ...picked, attachments: [page("att-outside")] },
  });
  renderPage();
  await waitFor(() => expect(ids()).toEqual(["rc-files"]));
  fireEvent.click(document.querySelector("article header")!);
  for (const [file, comments] of [["att-member.md", 1], ["att-outside.md", 0]] as const) {
    fireEvent.click(await screen.findByRole("button", { name: file }));
    const preview = document.querySelector<HTMLElement>(".md-preview")!;
    expect(within(preview).queryAllByRole("button", { name: "註解" }), file).toHaveLength(comments);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.querySelector(".md-preview")).toBeNull();
  }
});

describe("待外部回覆", () => {
  it("holds the cards someone outside is asked, newest first; one they answered waits for the owner and counts", async () => {
    inject("rc-plain");
    inject("rc-answered", { external: ext(now() - 5), externalAnswer: picked, createdTs: now() - 60 });
    inject("rc-old", { external: ext() });
    inject("rc-new", { external: ext(), createdTs: now() - 30 });
    renderPage();
    await waitFor(() => expect(ids()).toEqual(["rc-answered", "rc-plain"]));
    expect(screen.getByTestId("badges").textContent).toBe("2/2");
    expect((await mockApi.getReplyCardCount()).waiting).toBe(2);
    await selectRepliesTab("external");
    expect(ids()).toEqual(["rc-new", "rc-old"]);
    expect(line()).toBe("2 張請示卡");
  });

  it("a link to such a card selects its label", async () => {
    inject("rc-aaaaaaaaaaaa", { external: ext() });
    render(
      <I18nProvider>
        <ReplyCardsProvider>
          <RepliesPage replyCardId="rc-aaaaaaaaaaaa" />
        </ReplyCardsProvider>
      </I18nProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("replies-tab-external").getAttribute("aria-selected")).toBe("true"));
    expect(ids()).toEqual(["rc-aaaaaaaaaaaa"]);
  });

  it("待我回覆 and 待外部回覆 wear their number of cards, under the filters in force, and the other two labels none", async () => {
    const task = (priority: string) => ({ id: "T-1", typeKey: "", title: "t", priority, dueTs: null, dueSoonLeadMinutes: null });
    inject("rc-a", { task: task("high") });
    inject("rc-b", { task: task("low") });
    inject("rc-ext", { external: ext(), task: task("high") });
    inject("rc-later", { snoozedUntilTs: now() + 3600 });
    settled("rc-done", 60, "me");
    renderPage();
    await waitFor(() => expect(numbers()).toEqual(["2", "1", null, null]));
    for (const v of ["external", "snoozed", "answered"] as const) {
      await selectRepliesTab(v);
      expect(numbers(), `with ${v} open`).toEqual(["2", "1", null, null]);
    }
    toggleFilter("filter-priority", "high");
    expect(numbers()).toEqual(["1", "1", null, null]);
    toggleFilter("filter-priority", "high");
    toggleFilter("filter-priority", "low");
    expect(numbers(), "no number at 0").toEqual(["1", null, null, null]);
  });

  it("the numbers follow a card that goes outside, comes back answered and is settled", async () => {
    inject("rc-own");
    inject("rc-ext");
    renderPage();
    await waitFor(() => expect(numbers()).toEqual(["2", null, null, null]));
    await act(async () => void (await mockApi.makeReplyCardExternal("rc-ext", { waitingFor: "Amy", allowAttachments: false })));
    await waitFor(() => expect(numbers()).toEqual(["1", "1", null, null]));
    const token = (await mockApi.getReplyCard("rc-ext")).external!.link!.split("#")[1];
    await act(async () => void (await mockApi.answerExternalCard(token, { optionIdxs: [0] })));
    await waitFor(() => expect(numbers()).toEqual(["2", null, null, null]));
    await act(async () => void (await mockApi.confirmExternalAnswer("rc-ext", (await mockApi.getReplyCard("rc-ext")).external!.answeredTs!)));
    await waitFor(() => expect(numbers()).toEqual(["1", null, null, null]));
  });

  it("no number shows while the lists are still being read, nor when that fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    inject("rc-own");
    let fail = () => {};
    vi.spyOn(mockApi, "listReplyCards").mockImplementation(() => new Promise((_, reject) => (fail = () => reject(new TypeError("offline")))));
    renderPage();
    expect(numbers()).toEqual([null, null, null, null]);
    expect(screen.getByTestId("replies-tab-waiting").querySelector<HTMLElement>(".office__tab-badge")!.style.visibility).toBe("hidden");
    await act(async () => fail());
    expect(numbers()).toEqual([null, null, null, null]);
  });

  it("can be put off like any card, and comes back to the owner when it is answered", async () => {
    inject("rc-ext", { external: ext() });
    renderPage();
    await selectRepliesTab("external");
    await waitFor(() => expect(ids()).toEqual(["rc-ext"]));
    fireEvent.click(screen.getByTestId("snooze-card"));
    fireEvent.click(screen.getByTestId("snooze-preset-3h"));
    await waitFor(() => expect(ids()).toEqual([]));
    await selectRepliesTab("snoozed");
    expect(ids()).toEqual(["rc-ext"]);
    fireEvent.click(document.getElementById("reply-card-rc-ext")!);
    expect(screen.getByTestId("external-waiting-for").textContent).toBe("等待外部對象請 Amy 回覆");
    fireEvent.click(document.getElementById("reply-card-rc-ext")!);
    await act(() => mockApi.answerExternalCard("tok", { optionIdxs: [0] }));
    await waitFor(() => expect(ids()).toEqual([]));
    await selectRepliesTab("waiting");
    expect(ids()).toEqual(["rc-ext"]);
    expect(screen.getByTestId("badges").textContent).toBe("1/1");
  });

  describe("a card handed out here", () => {
    const mid = () => document.getElementById("reply-card-rc-mid")!;
    const press = (testId: string) => fireEvent.click(mid().querySelector(`[data-testid="${testId}"]`)!);
    async function handOut() {
      press("make-external-card");
      fireEvent.change(screen.getByRole("textbox", { name: "等待外部對象" }), { target: { value: "Amy" } });
      fireEvent.click(screen.getByTestId("make-external-confirm-btn"));
      await screen.findByTestId("share-link-dialog");
      fireEvent.click(screen.getByRole("button", { name: "關閉" }));
      await waitFor(() => expect(mid().dataset.testid).toBe("external-card"));
    }
    beforeEach(async () => {
      inject("rc-new", { createdTs: now() - 60 });
      inject("rc-mid", { createdTs: now() - 120 });
      inject("rc-old", { createdTs: now() - 180 });
      renderPage();
      await waitFor(() => expect(ids()).toEqual(["rc-new", "rc-mid", "rc-old"]));
    });

    it("stays where it was pressed through live updates and folding, uncounted, until the list is opened again", async () => {
      await handOut();
      inject("rc-newest", { createdTs: now() - 10 });
      await act(() => mockApi.updateReplyCardExternal("rc-mid", { waitingFor: "已發到 Slack" }));
      await waitFor(() => expect(ids()).toEqual(["rc-newest", "rc-new", "rc-mid", "rc-old"]));
      fireEvent.click(mid());
      fireEvent.click(mid());
      expect(mid().getAttribute("aria-expanded")).toBe("false");
      expect(ids()).toEqual(["rc-newest", "rc-new", "rc-mid", "rc-old"]);
      expect(line(), "it no longer waits for the owner").toBe("3 張請示卡");
      expect(numbers()).toEqual(["3", "1", null, null]);
      expect(screen.getByTestId("badges").textContent).toBe("3/3");
      await selectRepliesTab("external");
      expect(ids()).toEqual(["rc-mid"]);
      expect(line()).toBe("1 張請示卡");
      await selectRepliesTab("waiting");
      expect(ids()).toEqual(["rc-newest", "rc-new", "rc-old"]);
    });

    it("taken back there, it is an ordinary card in the same place, and counts again", async () => {
      await handOut();
      press("turnBack-card");
      fireEvent.click(screen.getByTestId("turn-back-confirm-btn"));
      await waitFor(() => expect(mid().dataset.testid).toBe("waiting-card"));
      expect(ids()).toEqual(["rc-new", "rc-mid", "rc-old"]);
      expect(screen.getByTestId("badges").textContent).toBe("3/3");
    });

    it("stays on a list narrowed to the owner's own cards", async () => {
      toggleFilter("filter-answerer", "me");
      await handOut();
      expect(ids()).toEqual(["rc-new", "rc-mid", "rc-old"]);
    });

    it("stays although it was snoozed and brought back here before", async () => {
      press("snooze-card");
      fireEvent.click(screen.getByTestId("snooze-preset-3h"));
      await waitFor(() => expect(ids()).toEqual(["rc-new", "rc-old"]));
      await selectRepliesTab("snoozed");
      press("unsnooze-card");
      await selectRepliesTab("waiting");
      await waitFor(() => expect(ids()).toEqual(["rc-new", "rc-mid", "rc-old"]));
      await handOut();
      expect(ids()).toEqual(["rc-new", "rc-mid", "rc-old"]);
    });
  });

  it("whom a card settled long ago waited for can still change", async () => {
    settled("rc-theirs", 60, "external");
    renderPage();
    await selectRepliesTab("answered");
    await waitFor(() => expect(ids()).toEqual(["rc-theirs"]));
    fireEvent.click(document.getElementById("reply-card-rc-theirs")!);
    fireEvent.click(screen.getByTestId("external-waiting-for-edit"));
    fireEvent.change(screen.getByRole("textbox", { name: "等待外部對象" }), { target: { value: "結案" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "等待外部對象" }), { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("external-waiting-for").textContent).toBe("等待外部對象結案"));
    expect(ids()).toEqual(["rc-theirs"]);
  });
});

describe("回答者", () => {
  it("narrows the selected label: a card answered outside is 外部, one the owner answered himself is 我", async () => {
    inject("rc-plain");
    inject("rc-review", { external: ext(now()), externalAnswer: picked });
    settled("rc-theirs", 60, "external");
    settled("rc-mine", 120, "me");
    settled("rc-expired", 180, "expired");
    renderPage();
    await waitFor(() => expect(ids()).toHaveLength(2));
    toggleFilter("filter-answerer", "me");
    expect(ids()).toEqual(["rc-plain"]);
    expect(screen.getByTestId("replies-filter-count").textContent).toBe("1");
    await selectRepliesTab("answered");
    await waitFor(() => expect(ids()).toEqual(["rc-mine"]));
    expect(line()).toBe("1 張請示卡 · 近 24 小時");
    toggleFilter("filter-answerer", "external");
    expect(ids(), "both choices is the ordinary 24 h list").toEqual(["rc-theirs", "rc-mine", "rc-expired"]);
    fireEvent.click(screen.getByTestId("replies-filter-clear"));
    toggleFilter("filter-answerer", "external");
    await waitFor(() => expect(ids()).toEqual(["rc-theirs", "rc-expired"]));
    await selectRepliesTab("waiting");
    expect(ids()).toEqual(["rc-review"]);
  });

  it("only 外部 under 已回覆 reads all time, page by page, in one order across answered and expired", async () => {
    const order: string[] = [];
    for (let i = 0; i < 75; i++) {
      const id = `rc-${String(i).padStart(3, "0")}`;
      // Runs of one kind, so one list runs far ahead of the other.
      settled(id, 3600 + i * DAY, i % 25 < 20 ? "external" : "expired");
      order.push(id);
    }
    settled("rc-mine", 2 * DAY, "me");
    const read = vi.spyOn(mockApi, "listExternalReplyCards");
    renderPage();
    await selectRepliesTab("answered");
    toggleFilter("filter-answerer", "external");
    await waitFor(() => expect(ids().length).toBeGreaterThan(20));
    expect(read.mock.calls).toEqual([
      ["answered", { limit: 30 }],
      ["expired", { limit: 30 }],
    ]);
    expect(line(), "how many there are is not known yet").toBe("");
    expect(ids()).toEqual(order.slice(0, ids().length));

    for (let i = 0; i < 6; i++) {
      await reachListEnd();
      expect(ids(), "a page never lands above what is on screen").toEqual(order.slice(0, ids().length));
    }
    expect(ids()).toEqual(order);
    expect(line()).toBe("75 張請示卡");
    expect(read.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it("follows a card that is confirmed while the history shows", async () => {
    inject("rc-open", { external: ext() });
    settled("rc-old", 40 * DAY, "external");
    renderPage();
    await selectRepliesTab("answered");
    toggleFilter("filter-answerer", "external");
    await waitFor(() => expect(ids()).toEqual(["rc-old"]));
    const { answeredTs } = await act(() => mockApi.answerExternalCard("tok", { text: "好" }));
    await act(async () => void (await mockApi.confirmExternalAnswer("rc-open", answeredTs)));
    await waitFor(() => expect(ids()).toEqual(["rc-open", "rc-old"]));
  });

  it("a failed read says so instead of showing an empty list", async () => {
    settled("rc-old", 40 * DAY, "external");
    vi.spyOn(mockApi, "listExternalReplyCards").mockRejectedValue(new Error("offline"));
    renderPage();
    await selectRepliesTab("answered");
    toggleFilter("filter-answerer", "external");
    await screen.findByTestId("handled-load-error");
    expect(screen.queryByTestId("replies-empty")).toBeNull();
  });
});

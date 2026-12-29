// useReplyCards — the reply-card STATE-RACE regression (T-e862).
//
// The reported bug: the nav badge showed 「2」 but the 等我回覆 list rendered
// only ONE card; a manual refresh brought the missing card back. Two root
// causes, both pinned here:
//
//  ① LAST-WRITE-WINS on the waiting refetch. A resolve + its own reply_card
//     fan-out + a peer's new-card delta each fire an independent, unordered,
//     un-aborted refetchWaiting, each ending in a bare setWaiting(w). When an
//     EARLY-fired refetch resolves LATE with a STALER snapshot, it clobbers a
//     NEWER, fuller one already committed — silently dropping a card. The fix
//     is a per-refetch generation id: a superseded (stale) response is
//     dropped, never committed. → `keeps both cards when a stale waiting
//     refetch resolves out of order`.
//
//  ② NON-SAME-SOURCE badge vs list. The badge rode a separate count-endpoint
//     fetch on a separate hook + subscription, so it and the list sat on two
//     different snapshots and could show different numbers. The badge is now
//     literally the length of the SAME authoritative waiting array. → `the
//     badge count always equals the rendered list length (same source)`.
//
// PROOF THIS TEST BITES: with the generation guard removed from
// refetchWaiting (the pre-fix behavior), the out-of-order case commits the
// stale [B] snapshot and the first assertion reddens.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import type { ReplyCard, SseDelta } from "../api/adapter";

const h = vi.hoisted(() => ({
  listReplyCards: vi.fn<(status: string) => Promise<ReplyCard[]>>(),
  getReplyCardCount: vi.fn(),
  snoozeReplyCard: vi.fn(),
  answerReplyCard: vi.fn(),
  expireReplyCard: vi.fn(),
  reanswerReplyCard: vi.fn(),
  sseHandler: null as ((topic: string, delta?: SseDelta) => void) | null,
}));

vi.mock("../api", () => ({
  api: {
    listReplyCards: h.listReplyCards,
    getReplyCardCount: h.getReplyCardCount,
    snoozeReplyCard: h.snoozeReplyCard,
    answerReplyCard: h.answerReplyCard,
    expireReplyCard: h.expireReplyCard,
    reanswerReplyCard: h.reanswerReplyCard,
    subscribeEvents: (cb: (topic: string, delta?: SseDelta) => void) => {
      h.sseHandler = cb;
      return () => {
        h.sseHandler = null;
      };
    },
  },
}));

import { ReplyCardsProvider, useReplyCards, useReplyCardWaitingCount } from "./useReplyCards";
import {
  getChatDraft,
  replyCardAnswerDraftKey,
  replyCardReanswerDraftKey,
  saveChatDraftText,
} from "../lib/chatDraftStore";
import { getOutgoing, resetOutgoing, sendOutgoing } from "../lib/outbox";

function card(id: string, snoozedUntilTs: number | null = null): ReplyCard {
  return {
    snoozedUntilTs,
    id,
    from: "mira",
    kind: "decision",
    summary: `q-${id}`,
    body: "",
    options: [],
    selectMode: "single",
    status: "waiting",
    attachments: [],
    createdTs: 1000,
    answeredTs: null,
    chatMessageId: `msg-${id}`,
    answer: null,
  };
}

/** A manually-resolvable promise so the test controls RESOLUTION ORDER. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

// One probe renders BOTH the page's waiting list and the badge's count off the
// shared provider, so a single DOM read compares the two sources.
let snoozeFromProbe: ((id: string, untilTs: number | null) => Promise<void>) | null = null;
let writesFromProbe: Pick<ReturnType<typeof useReplyCards>, "answer" | "expire" | "reanswer" | "loadHandled"> | null =
  null;

function Probe() {
  const { waiting, snoozed, snooze, handledCount, handledLoaded, answer, expire, reanswer, loadHandled } = useReplyCards();
  const badge = useReplyCardWaitingCount();
  snoozeFromProbe = snooze;
  writesFromProbe = { answer, expire, reanswer, loadHandled };
  return (
    <div>
      <span data-testid="list-ids">{waiting.map((c) => c.id).join(",")}</span>
      <span data-testid="snoozed-ids">{snoozed.map((c) => c.id).join(",")}</span>
      <span data-testid="list-len">{waiting.length}</span>
      <span data-testid="badge">{badge}</span>
      <span data-testid="handled-count">{handledCount === null ? "?" : handledCount}</span>
      <span data-testid="handled-loaded">{String(handledLoaded)}</span>
    </div>
  );
}

function renderProvider() {
  return render(
    <ReplyCardsProvider>
      <Probe />
    </ReplyCardsProvider>
  );
}

beforeEach(() => {
  h.listReplyCards.mockReset();
  h.getReplyCardCount.mockReset().mockResolvedValue({
    waiting: 0,
    answered: 0,
    expired: 0,
  });
  h.snoozeReplyCard.mockReset();
  h.reanswerReplyCard.mockReset();
  h.expireReplyCard.mockReset();
  h.answerReplyCard.mockReset();
  h.sseHandler = null;
});

afterEach(() => {
  vi.useRealTimers();
});

function emit(topic: string) {
  act(() => {
    h.sseHandler?.(topic);
  });
}

describe("useReplyCards state race (T-e862)", () => {
  it("keeps both cards when a stale waiting refetch resolves out of order", async () => {
    // A queue of deferreds — one per listReplyCards("waiting") call — so we
    // drive the RESOLUTION ORDER independently of the CALL ORDER.
    const calls: Array<ReturnType<typeof deferred<ReplyCard[]>>> = [];
    h.listReplyCards.mockImplementation(() => {
      const d = deferred<ReplyCard[]>();
      calls.push(d);
      return d.promise;
    });

    renderProvider();

    // Mount fetch → [A]. Settle the initial state.
    await waitFor(() => expect(calls.length).toBe(1));
    await act(async () => {
      calls[0].resolve([card("A")]);
    });
    await waitFor(() =>
      expect(screen.getByTestId("list-ids").textContent).toBe("A")
    );

    // Two more refetches fire (a resolve's fan-out + a peer's new card). R_early
    // is fired FIRST, R_late SECOND.
    emit("reply_card"); // R_early
    await waitFor(() => expect(calls.length).toBe(2));
    emit("reply_card"); // R_late
    await waitFor(() => expect(calls.length).toBe(3));

    // THE RACE: the late-FIRED refetch resolves FIRST with the fuller, correct
    // snapshot [A, B]; the early-FIRED one resolves AFTER with a STALE [B].
    await act(async () => {
      calls[2].resolve([card("A"), card("B")]);
    });
    await act(async () => {
      calls[1].resolve([card("B")]); // stale — must be dropped, not committed
    });

    // With sequencing, the stale [B] is discarded and the list keeps [A, B].
    // Pre-fix (last-write-wins) this would settle to [B] and drop A → red.
    await waitFor(() =>
      expect(screen.getByTestId("list-ids").textContent).toBe("A,B")
    );
    expect(screen.getByTestId("list-len").textContent).toBe("2");
  });

  it("drops the unsent answer of a card that no longer waits, and keeps every other draft", async () => {
    h.listReplyCards.mockResolvedValue([card("A"), card("B", 9_999_999_999)]);
    renderProvider();
    await waitFor(() => expect(screen.getByTestId("list-ids").textContent).toBe("A"));
    const kept = [replyCardAnswerDraftKey("B"), replyCardReanswerDraftKey("A"), "task-message:t-1", "mira"];
    for (const key of [replyCardAnswerDraftKey("A"), ...kept]) saveChatDraftText(key, "打到一半");

    h.listReplyCards.mockResolvedValue([card("B", 9_999_999_999)]);
    emit("reply_card");
    await waitFor(() => expect(screen.getByTestId("list-ids").textContent).toBe(""));

    expect(getChatDraft(replyCardAnswerDraftKey("A"))).toBeUndefined();
    expect(kept.map((key) => getChatDraft(key)?.text)).toEqual(kept.map(() => "打到一半"));
  });

  it("keeps the unsent answer of a card that only an outdated read leaves out", async () => {
    const calls: Array<ReturnType<typeof deferred<ReplyCard[]>>> = [];
    h.listReplyCards.mockImplementation(() => {
      const d = deferred<ReplyCard[]>();
      calls.push(d);
      return d.promise;
    });
    renderProvider();
    await waitFor(() => expect(calls.length).toBe(1));
    await act(async () => calls[0].resolve([]));
    emit("reply_card");
    await waitFor(() => expect(calls.length).toBe(2));
    emit("reply_card");
    await waitFor(() => expect(calls.length).toBe(3));
    await act(async () => calls[2].resolve([card("A")]));
    saveChatDraftText(replyCardAnswerDraftKey("A"), "打到一半");
    await act(async () => calls[1].resolve([]));
    expect(screen.getByTestId("list-ids").textContent).toBe("A");
    expect(getChatDraft(replyCardAnswerDraftKey("A"))?.text).toBe("打到一半");
  });

  it("drops the failed answer of a card that no longer waits, and keeps one on its way and every other failed message", async () => {
    resetOutgoing();
    h.listReplyCards.mockResolvedValue([card("A"), card("B"), card("C")]);
    renderProvider();
    await waitFor(() => expect(screen.getByTestId("list-ids").textContent).toBe("A,B,C"));
    const queue = (slot: string, deliver: () => Promise<void>) =>
      sendOutgoing(slot, { text: "答覆", files: [], payload: null }, { deliver });
    const failed = [replyCardAnswerDraftKey("A"), replyCardAnswerDraftKey("B"), replyCardReanswerDraftKey("A"), "mira"];
    for (const slot of failed) queue(slot, () => Promise.reject(new Error("offline")));
    queue(replyCardAnswerDraftKey("C"), () => new Promise<void>(() => {}));
    await waitFor(() => expect(failed.map((s) => getOutgoing(s)[0]?.state)).toEqual(failed.map(() => "failed")));

    h.listReplyCards.mockResolvedValue([card("B")]);
    emit("reply_card");
    await waitFor(() => expect(screen.getByTestId("list-ids").textContent).toBe("B"));

    expect(failed.map((s) => getOutgoing(s).length)).toEqual([0, 1, 1, 1]);
    expect(getOutgoing(replyCardAnswerDraftKey("C"))[0]?.state).toBe("sending");
    resetOutgoing();
  });

  it("the badge count always equals the rendered list length (same source)", async () => {
    // Badge and list read the SAME waiting array, so whatever the list shows,
    // the badge shows its length — never a 'badge 2 / list 1' split.
    h.listReplyCards.mockResolvedValue([card("A"), card("B")]);

    renderProvider();

    await waitFor(() =>
      expect(screen.getByTestId("list-len").textContent).toBe("2")
    );
    expect(screen.getByTestId("badge").textContent).toBe(
      screen.getByTestId("list-len").textContent
    );

    // A delta that refetches to a single card keeps them in lock-step.
    h.listReplyCards.mockResolvedValue([card("A")]);
    emit("reply_card");
    await waitFor(() =>
      expect(screen.getByTestId("list-len").textContent).toBe("1")
    );
    expect(screen.getByTestId("badge").textContent).toBe("1");
  });

  it("handledCount is unknown until the count read lands, then its answered + expired — without fetching the handled lists — and follows a delta's re-read", async () => {
    h.listReplyCards.mockResolvedValue([]);
    const count = deferred<{ waiting: number; answered: number; expired: number }>();
    h.getReplyCardCount.mockReturnValueOnce(count.promise);

    renderProvider();
    expect(screen.getByTestId("handled-count").textContent).toBe("?");

    await act(async () => {
      count.resolve({ waiting: 0, answered: 5, expired: 2 });
    });
    await waitFor(() => expect(screen.getByTestId("handled-count").textContent).toBe("7"));
    expect(screen.getByTestId("handled-loaded").textContent).toBe("false");
    expect(h.listReplyCards.mock.calls.map(([status]) => status)).toEqual(["waiting"]);

    h.getReplyCardCount.mockResolvedValue({ waiting: 0, answered: 6, expired: 2 });
    emit("reply_card");
    await waitFor(() => expect(screen.getByTestId("handled-count").textContent).toBe("8"));
  });

  it("answering or expiring a waiting card raises handledCount at once with no event, a pre-write read in flight does not take it back, and a 重新決定 of a handled card does not raise it", async () => {
    const receipt = (id: string, status: "answered" | "expired") => ({
      id,
      status,
      answer: null,
      answeredTs: status === "answered" ? 2000 : null,
      expiredTs: status === "expired" ? 2000 : null,
    });
    h.listReplyCards.mockResolvedValue([card("A"), card("B"), card("C")]);
    h.getReplyCardCount.mockResolvedValue({ waiting: 3, answered: 1, expired: 0 });
    renderProvider();
    await waitFor(() => expect(screen.getByTestId("handled-count").textContent).toBe("1"));

    h.answerReplyCard.mockResolvedValue(receipt("A", "answered"));
    await act(async () => {
      await writesFromProbe!.answer("A", { optionIdxs: [0], text: "" } as never);
    });
    expect(screen.getByTestId("list-ids").textContent).toBe("B,C");
    expect(screen.getByTestId("handled-count").textContent).toBe("2");

    const stale = deferred<ReplyCard[]>();
    h.listReplyCards.mockReturnValueOnce(stale.promise);
    h.getReplyCardCount.mockResolvedValue({ waiting: 2, answered: 2, expired: 0 });
    emit("reply_card");
    h.expireReplyCard.mockResolvedValue(receipt("B", "expired"));
    await act(async () => {
      await writesFromProbe!.expire("B");
    });
    expect(screen.getByTestId("handled-count").textContent).toBe("3");
    await act(async () => {
      stale.resolve([card("B"), card("C")]);
    });
    expect(screen.getByTestId("list-ids").textContent).toBe("C");
    expect(screen.getByTestId("handled-count").textContent).toBe("3");

    h.reanswerReplyCard.mockResolvedValue(receipt("A", "answered"));
    await act(async () => {
      await writesFromProbe!.reanswer("A", { optionIdxs: [0], text: "" } as never);
    });
    expect(screen.getByTestId("handled-count").textContent).toBe("3");
  });
});

describe("useReplyCards snooze", () => {
  const ids = () => ({
    waiting: screen.getByTestId("list-ids").textContent,
    snoozed: screen.getByTestId("snoozed-ids").textContent,
    badge: screen.getByTestId("badge").textContent,
  });

  it("a waiting-list read in flight when a snooze lands → its pre-write snapshot does not put the card back; a later snapshot that agrees releases the hold", async () => {
    const until = Date.now() / 1000 + 3600;
    const calls: Array<ReturnType<typeof deferred<ReplyCard[]>>> = [];
    h.listReplyCards.mockImplementation(() => {
      const d = deferred<ReplyCard[]>();
      calls.push(d);
      return d.promise;
    });
    h.snoozeReplyCard.mockResolvedValue({ id: "A", snoozedUntilTs: until });

    renderProvider();
    await waitFor(() => expect(calls.length).toBe(1));
    await act(async () => {
      calls[0].resolve([card("A"), card("B")]);
    });
    await waitFor(() => expect(ids()).toEqual({ waiting: "A,B", snoozed: "", badge: "2" }));

    emit("reply_card");
    await waitFor(() => expect(calls.length).toBe(2));
    await act(async () => {
      await snoozeFromProbe!("A", until);
    });
    expect(h.snoozeReplyCard).toHaveBeenCalledWith("A", until);
    expect(ids()).toEqual({ waiting: "B", snoozed: "A", badge: "1" });

    await act(async () => {
      calls[1].resolve([card("A"), card("B")]);
    });
    expect(ids()).toEqual({ waiting: "B", snoozed: "A", badge: "1" });

    emit("reply_card");
    await waitFor(() => expect(calls.length).toBe(3));
    await act(async () => {
      calls[2].resolve([card("A", until), card("B")]);
    });
    expect(ids()).toEqual({ waiting: "B", snoozed: "A", badge: "1" });

    // Released: the next snapshot's word is taken as is.
    emit("reply_card");
    await waitFor(() => expect(calls.length).toBe(4));
    await act(async () => {
      calls[3].resolve([card("A"), card("B")]);
    });
    expect(ids()).toEqual({ waiting: "A,B", snoozed: "", badge: "2" });
  });

  it("an unsnooze with a pre-write read in flight → the card stays back in the waiting list", async () => {
    const until = Date.now() / 1000 + 3600;
    const calls: Array<ReturnType<typeof deferred<ReplyCard[]>>> = [];
    h.listReplyCards.mockImplementation(() => {
      const d = deferred<ReplyCard[]>();
      calls.push(d);
      return d.promise;
    });
    h.snoozeReplyCard.mockResolvedValue({ id: "A", snoozedUntilTs: null });

    renderProvider();
    await waitFor(() => expect(calls.length).toBe(1));
    await act(async () => {
      calls[0].resolve([card("A", until)]);
    });
    await waitFor(() => expect(ids()).toEqual({ waiting: "", snoozed: "A", badge: "0" }));

    emit("reply_card");
    await waitFor(() => expect(calls.length).toBe(2));
    await act(async () => {
      await snoozeFromProbe!("A", null);
    });
    await act(async () => {
      calls[1].resolve([card("A", until)]);
    });
    expect(ids()).toEqual({ waiting: "A", snoozed: "", badge: "1" });
  });

  it("a snoozed card → out of the badge until its time, back at that exact second, and the list is re-read at waiting_next_change_ts", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date(1_800_000_000_000));
    const now = 1_800_000_000;
    h.listReplyCards.mockResolvedValue([card("A", now + 3600), card("B")]);
    h.getReplyCardCount.mockResolvedValue({
      waiting: 1,
      answered: 0,
      expired: 0,
      waitingNextChangeTs: now + 3600,
    });

    renderProvider();
    await act(async () => {});
    expect(ids()).toEqual({ waiting: "B", snoozed: "A", badge: "1" });
    expect(h.listReplyCards).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(3599_000);
    });
    expect(ids()).toEqual({ waiting: "B", snoozed: "A", badge: "1" });

    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(ids()).toEqual({ waiting: "A,B", snoozed: "", badge: "2" });
    expect(h.listReplyCards).toHaveBeenCalledTimes(1);

    h.listReplyCards.mockResolvedValue([card("A"), card("B")]);
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(h.listReplyCards).toHaveBeenCalledTimes(2);
    expect(h.listReplyCards).toHaveBeenLastCalledWith("waiting");
    expect(ids()).toEqual({ waiting: "A,B", snoozed: "", badge: "2" });
  });

  it("a snooze longer than one setTimeout can span (60 days) → still out of the badge a second before its time, back at that second", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date(1_800_000_000_000));
    const now = 1_800_000_000;
    const sixtyDays = 60 * 86400;
    h.listReplyCards.mockResolvedValue([card("A", now + sixtyDays), card("B")]);
    h.getReplyCardCount.mockResolvedValue({ waiting: 1, answered: 0, expired: 0, waitingNextChangeTs: null });

    renderProvider();
    await act(async () => {});
    expect(ids()).toEqual({ waiting: "B", snoozed: "A", badge: "1" });

    await act(async () => {
      vi.advanceTimersByTime((sixtyDays - 1) * 1000);
    });
    expect(ids()).toEqual({ waiting: "B", snoozed: "A", badge: "1" });

    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(ids()).toEqual({ waiting: "A,B", snoozed: "", badge: "2" });
    expect(h.listReplyCards).toHaveBeenCalledTimes(1);
  });

  it("a `task` event → the waiting list is re-read (its rows carry the task's priority and due date); an unrelated topic is not", async () => {
    h.listReplyCards.mockResolvedValue([card("A")]);
    renderProvider();
    await waitFor(() => expect(ids().waiting).toBe("A"));
    expect(h.listReplyCards).toHaveBeenCalledTimes(1);

    emit("chat");
    await act(async () => {});
    expect(h.listReplyCards).toHaveBeenCalledTimes(1);

    emit("task");
    await waitFor(() => expect(h.listReplyCards).toHaveBeenCalledTimes(2));
    expect(h.listReplyCards).toHaveBeenLastCalledWith("waiting");
  });
});

describe("useReplyCards task events", () => {
  const about = (c: ReplyCard, taskId: string) => ({ ...c, task: { id: taskId } }) as ReplyCard;
  const taskEdited = (id: string) => act(async () => h.sseHandler?.("task", { topic: "task", names: { id }, ids: [id] }));
  const waitingReads = () => h.listReplyCards.mock.calls.filter(([status]) => status === "waiting").length;
  const handledReads = () => h.listReplyCards.mock.calls.filter(([status]) => status === "answered").length;

  async function mounted() {
    h.listReplyCards.mockImplementation(async (status) => (status === "waiting" ? [about(card("A"), "T-1")] : []));
    renderProvider();
    await waitFor(() => expect(screen.getByTestId("list-ids").textContent).toBe("A"));
    expect(waitingReads()).toBe(1);
  }

  it("a task no listed card is about → no read; a listed card's task, or an event naming none → a read", async () => {
    await mounted();
    await taskEdited("T-2");
    expect(waitingReads()).toBe(1);
    await taskEdited("T-1");
    expect(waitingReads()).toBe(2);
    await act(async () => h.sseHandler?.("task", { topic: "task", names: {}, ids: [] }));
    expect(waitingReads()).toBe(3);
  });

  it("the task of an already answered card, once those are listed → a read", async () => {
    await mounted();
    h.listReplyCards.mockImplementation(async (status) =>
      status === "answered" ? [{ ...about(card("B"), "T-3"), status: "answered", answeredTs: 1 }] : [],
    );
    await act(async () => writesFromProbe!.loadHandled());
    expect(handledReads()).toBe(1);
    await taskEdited("T-2");
    expect(handledReads()).toBe(1);
    await taskEdited("T-3");
    expect(handledReads()).toBe(2);
  });

  it("while the list is being read, any task's event → a read, since the answer may name it", async () => {
    await mounted();
    const slow = deferred<ReplyCard[]>();
    h.listReplyCards.mockReturnValueOnce(slow.promise);
    emit("reply_card");
    await waitFor(() => expect(waitingReads()).toBe(2));
    await taskEdited("T-2");
    expect(waitingReads()).toBe(3);
  });

  it("after a read that failed, any task's event → a read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await mounted();
    h.listReplyCards.mockRejectedValueOnce(new Error("offline"));
    await act(async () => h.sseHandler?.("reply_card"));
    expect(waitingReads()).toBe(2);
    await taskEdited("T-2");
    expect(waitingReads()).toBe(3);
    vi.mocked(console.warn).mockRestore();
  });

  it("one resync, which fans both topics → one read", async () => {
    await mounted();
    await act(async () => {
      for (const topic of ["reply_card", "task"]) h.sseHandler?.(topic, { topic, names: {}, ids: [], resync: true });
    });
    expect(waitingReads()).toBe(2);
  });
});

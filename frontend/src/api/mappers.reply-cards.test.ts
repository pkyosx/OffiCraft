import { describe, it, expect } from "vitest";
import {
  toReplyCard,
  toReplyCardCounts,
  toReplyCardRow,
  toReplyCardSnoozeReceipt,
} from "./mappers";
import type { WireReplyCard, WireReplyCardCount, WireReplyCardRow } from "./wire";

const WIRE_TASK = {
  id: "T-584",
  type_key: "review-pr",
  title: "請示頁改版",
  status: "done",
  priority: "high",
  due_ts: 1793375999,
  due_soon_lead_minutes: 120,
};

const wireRow = (over: Partial<WireReplyCardRow>): WireReplyCardRow =>
  ({
    id: "rc-1",
    from: "mira",
    kind: "decision",
    summary: "要寄嗎？",
    status: "waiting",
    created_ts: 100,
    answered_ts: null,
    expired_ts: null,
    task: null,
    ...over,
  }) as WireReplyCardRow;

describe("toReplyCardRow", () => {
  it("a snoozed row naming a task → snoozedUntilTs and the task's status, priority, due date and own lead", () => {
    expect(toReplyCardRow(wireRow({ snoozed_until_ts: 1793000000, task: WIRE_TASK }))).toEqual({
      id: "rc-1",
      from: "mira",
      kind: "decision",
      summary: "要寄嗎？",
      status: "waiting",
      createdTs: 100,
      answeredTs: null,
      expiredTs: null,
      snoozedUntilTs: 1793000000,
      external: null,
      ownerAnswered: false,
      task: {
        id: "T-584",
        typeKey: "review-pr",
        title: "請示頁改版",
        status: "done",
        priority: "high",
        dueTs: 1793375999,
        dueSoonLeadMinutes: 120,
      },
    });
  });

  it("a row without a snooze and a task without a due date → null, not undefined", () => {
    const row = toReplyCardRow(
      wireRow({ task: { id: "T-1", priority: "low" } as WireReplyCardRow["task"] })
    );
    expect(row.snoozedUntilTs).toBeNull();
    expect(row.task).toEqual({
      id: "T-1",
      typeKey: "",
      title: "",
      status: "",
      priority: "low",
      dueTs: null,
      dueSoonLeadMinutes: null,
    });
  });
});

describe("toReplyCard", () => {
  it("carries snoozed_until_ts and the task ref's status, priority and due date", () => {
    const card = toReplyCard({
      ...wireRow({}),
      body: "",
      options: [],
      select_mode: "single",
      attachments: [],
      chat_message_id: "msg-1",
      answer: null,
      snoozed_until_ts: 1793000000,
      task: WIRE_TASK,
    } as unknown as WireReplyCard);
    expect(card.snoozedUntilTs).toBe(1793000000);
    expect(card.task).toEqual({
      id: "T-584",
      typeKey: "review-pr",
      title: "請示頁改版",
      status: "done",
      priority: "high",
      dueTs: 1793375999,
      dueSoonLeadMinutes: 120,
    });
  });
});

describe("toReplyCardCounts", () => {
  it("carries waiting_next_change_ts, null when nothing is snoozed", () => {
    expect(
      toReplyCardCounts({ waiting: 2, answered: 1, expired: 0, waiting_next_change_ts: 1793000000 })
    ).toEqual({ waiting: 2, answered: 1, expired: 0, waitingNextChangeTs: 1793000000 });
    // An older server leaves the field out.
    expect(toReplyCardCounts({ waiting: 2, answered: 1, expired: 0 } as WireReplyCardCount)).toEqual({
      waiting: 2,
      answered: 1,
      expired: 0,
      waitingNextChangeTs: null,
    });
  });
});

describe("toReplyCardSnoozeReceipt", () => {
  it("maps the stored snooze, null after an unsnooze", () => {
    expect(toReplyCardSnoozeReceipt({ id: "rc-1", snoozed_until_ts: 1793000000 })).toEqual({
      id: "rc-1",
      snoozedUntilTs: 1793000000,
    });
    expect(toReplyCardSnoozeReceipt({ id: "rc-1", snoozed_until_ts: null })).toEqual({
      id: "rc-1",
      snoozedUntilTs: null,
    });
  });
});

describe("the secret block", () => {
  const block = { state: "retrieved", provided_ts: 10, retrieved_ts: 20, expires_ts: null } as const;

  it("maps on a row and on a card, and is absent elsewhere", () => {
    const want = { state: "retrieved", providedTs: 10, retrievedTs: 20, expiresTs: null };
    expect(toReplyCardRow(wireRow({ secret: block })).secret).toEqual(want);
    expect(toReplyCard({ ...wireRow({}), options: [], attachments: [], select_mode: "single", secret: block } as unknown as WireReplyCard).secret).toEqual(want);
    expect(toReplyCardRow(wireRow({})).secret).toBeUndefined();
  });
});

describe("an external card", () => {
  const external = { external_waiting_for: "Amy (PM)", external_allow_attachments: true, answered_ts: 200, link: "https://s.example/ask#t" };
  const want = { waitingFor: "Amy (PM)", allowAttachments: true, answeredTs: 200, link: "https://s.example/ask#t" };
  const file = { id: "att-1", url: "/api/chat/attachment/att-1", filename: "plan.pdf", mime: "application/pdf", is_image: false };
  const answer = { notice: "Not the Owner.", option_idxs: [1], text: "but later", attachments: [file], secret_provided: false };

  it("a row carries its note, the answer's time and the link, and whether the owner answered himself", () => {
    const theirs = toReplyCardRow(
      wireRow({ status: "answered", external, external_answer: { ...answer, attachments: 1, options: ["Drop"] } }),
    );
    expect(theirs.external).toEqual(want);
    expect(theirs.ownerAnswered).toBe(false);
    const mine = toReplyCardRow(
      wireRow({ status: "answered", external, answer: { option_idxs: [0], options: ["Keep"], text: "", reply_excerpt: "", answered_via: "" } }),
    );
    expect(mine.ownerAnswered).toBe(true);
    const added = toReplyCardRow(
      wireRow({
        status: "answered",
        external: { ...external, owner_added: true },
        external_answer: { ...answer, attachments: 1, options: ["Drop"] },
        answer: { option_idxs: null, options: [], text: "10 chairs", reply_excerpt: "", answered_via: "" },
      }),
    );
    expect(added.external).toEqual({ ...want, ownerAdded: true });
    expect(added.ownerAnswered, "an addition is not an answer").toBe(false);
    expect(toReplyCardRow(wireRow({})).external).toBeNull();
  });

  it("a full card also carries the answer, apart from the owner's", () => {
    const card = toReplyCard({
      ...wireRow({ status: "answered" }),
      body: "",
      options: [],
      select_mode: "single",
      attachments: [],
      chat_message_id: "msg-1",
      answer: null,
      external,
      external_answer: answer,
    } as unknown as WireReplyCard);
    expect(card.external).toEqual(want);
    expect(card.externalAnswer).toEqual({
      optionIdxs: [1],
      text: "but later",
      attachments: [{ id: "att-1", url: "/api/chat/attachment/att-1", filename: "plan.pdf", mime: "application/pdf", isImage: false }],
      secretProvided: false,
    });
    expect(card.answer).toBeNull();
  });
});

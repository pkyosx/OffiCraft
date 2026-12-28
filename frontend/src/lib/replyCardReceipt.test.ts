import { describe, it, expect } from "vitest";
import { mergeReplyCardExternal, mergeReplyCardRowWrite, mergeReplyCardWrite, secretLapsed, settledCardMayStillChange } from "./replyCardReceipt";
import type { ReplyCard, ReplyCardRow, ReplyCardSecretView, ReplyCardWriteReceipt } from "../api/adapter";

const card = (secret: ReplyCardSecretView | null): ReplyCard => ({
  id: "rc-1",
  from: "mira",
  kind: secret ? "secret" : "decision",
  summary: "s",
  body: "b",
  options: [],
  selectMode: "single",
  status: "waiting",
  attachments: [],
  createdTs: 1,
  answeredTs: null,
  chatMessageId: "m",
  answer: null,
  secret,
});

const receipt = (over: Partial<ReplyCardWriteReceipt>): ReplyCardWriteReceipt => ({
  id: "rc-1",
  status: "answered",
  answer: { optionIdxs: null, text: "", attachments: [] },
  answeredTs: 50,
  expiredTs: null,
  ...over,
});

const waiting: ReplyCardSecretView = { state: "waiting", providedTs: null, retrievedTs: null, expiresTs: null };
const provided: ReplyCardSecretView = { state: "provided", providedTs: 50, retrievedTs: null, expiresTs: 150 };
const retrieved: ReplyCardSecretView = { state: "retrieved", providedTs: 50, retrievedTs: 60, expiresTs: 70 };

describe("mergeReplyCardWrite on a secret card", () => {
  it("an empty answer is a provide", () => {
    expect(mergeReplyCardWrite(card(waiting), receipt({})).secret).toEqual({
      state: "provided", providedTs: 50, retrievedTs: null, expiresTs: null,
    });
  });

  it("a worded answer is a reply", () => {
    const merged = mergeReplyCardWrite(
      card(waiting),
      receipt({ answer: { optionIdxs: null, text: "no", attachments: [] } }),
    );
    expect(merged.secret).toEqual({ ...waiting, state: "replied" });
  });

  it("an expiry marks it expired and forgets the deadline", () => {
    const merged = mergeReplyCardWrite(card(provided), receipt({ status: "expired", answer: null, answeredTs: null, expiredTs: 60 }));
    expect(merged.secret).toEqual({ ...provided, state: "expired", expiresTs: null });
  });

  it("ending the retention keeps it retrieved and clears the deadline", () => {
    expect(mergeReplyCardWrite(card(retrieved), receipt({})).secret).toEqual({ ...retrieved, expiresTs: null });
  });

  it("other kinds grow no secret field", () => {
    expect("secret" in mergeReplyCardWrite({ ...card(null), secret: undefined }, receipt({}))).toBe(true);
    expect(mergeReplyCardWrite({ ...card(null), secret: undefined }, receipt({})).secret).toBeUndefined();
  });
});

describe("mergeReplyCardRowWrite on a secret card", () => {
  const row = (secret: ReplyCardSecretView): ReplyCardRow => ({
    id: "rc-1", from: "mira", kind: "secret", summary: "s", status: "answered", createdTs: 1, answeredTs: 50, secret,
  });

  it("moves the row's state with the write, which is what re-reads an open card", () => {
    expect(mergeReplyCardRowWrite(row(retrieved), receipt({})).secret).toEqual({ ...retrieved, expiresTs: null });
  });
});

describe("settledCardMayStillChange", () => {
  it.each([
    [waiting, false],
    [provided, true],
    [retrieved, true],
    [{ ...retrieved, expiresTs: null }, false],
    [{ ...waiting, state: "replied" as const }, false],
    [{ ...waiting, state: "expired" as const }, false],
  ])("%j → %s", (secret, want) => {
    expect(settledCardMayStillChange(card(secret))).toBe(want);
  });

  it("a card of another kind never does", () => {
    expect(settledCardMayStillChange(card(null))).toBe(false);
    expect(settledCardMayStillChange(null)).toBe(false);
  });
});

describe("an external card's own transitions", () => {
  const external = { waitingFor: "Amy", allowAttachments: false, answeredTs: 40, link: "https://s.example/ask#t" };
  const words = { optionIdxs: [0], text: "", attachments: [], secretProvided: false };
  const confirmed = receipt({ answer: null });

  it("answering or confirming keeps the link; voiding ends it", () => {
    const before = { ...card(null), external };
    expect(mergeReplyCardWrite(before, receipt({})).external).toEqual(external);
    expect(mergeReplyCardWrite(before, confirmed).external).toEqual(external);
    const voided = mergeReplyCardWrite(
      before,
      receipt({ status: "expired", answer: null, answeredTs: null, expiredTs: 60 }),
    );
    expect(voided.external).toEqual({ ...external, link: null });
    expect(voided.status).toBe("expired");
  });

  it("a confirmed value is provided from the confirmation on; confirmed words answer without one", () => {
    const before = { ...card(waiting), external };
    expect(
      mergeReplyCardWrite({ ...before, externalAnswer: { ...words, secretProvided: true } }, confirmed).secret,
    ).toEqual({ ...waiting, state: "provided", providedTs: 50 });
    expect(mergeReplyCardWrite({ ...before, externalAnswer: words }, confirmed).secret).toEqual({
      ...waiting,
      state: "replied",
    });
  });

  it("the owner's own words replace a value from outside", () => {
    const merged = mergeReplyCardWrite(
      { ...card(provided), external, externalAnswer: { ...words, secretProvided: true } },
      receipt({ answer: { optionIdxs: null, text: "用舊的", attachments: [] } }),
    );
    expect(merged.secret).toMatchObject({ state: "replied" });
  });

  it("an addition leaves the outside answer standing, on the card and on its row, until the owner answers instead", () => {
    const added = { optionIdxs: null, text: "10 張", attachments: [] };
    const confirmedWith = receipt({ answer: added, ownerAdded: true });
    const provided = { ...words, optionIdxs: null, secretProvided: true };
    const merged = mergeReplyCardWrite({ ...card(waiting), external, externalAnswer: provided }, confirmedWith);
    expect(merged).toMatchObject({ answer: added, external: { ...external, ownerAdded: true } });
    expect(merged.secret).toEqual({ ...waiting, state: "provided", providedTs: 50 });

    const row = { id: "rc-1", from: "mira", kind: "decision", summary: "s", status: "waiting", createdTs: 1, answeredTs: null, external } as const;
    const settledRow = mergeReplyCardRowWrite(row, confirmedWith);
    expect(settledRow).toMatchObject({ ownerAnswered: false, external: { ownerAdded: true } });

    const renamed = mergeReplyCardExternal(merged, { id: "rc-1", link: external.link }, { waitingFor: "Bo" });
    expect(renamed.external).toEqual({ ...external, waitingFor: "Bo", ownerAdded: true });

    const instead = receipt({ answer: { optionIdxs: [0], text: "", attachments: [] } });
    expect(merged.externalAnswer).toEqual(provided);
    expect(mergeReplyCardWrite(merged, instead)).toMatchObject({ external, externalAnswer: null });
    expect(mergeReplyCardRowWrite(settledRow, instead)).toMatchObject({ ownerAnswered: true, external });
  });

  it("a settled one can still change: its link may end, and whom it waits for is never fixed", () => {
    expect(settledCardMayStillChange({ ...card(null), status: "answered", external })).toBe(true);
    expect(
      settledCardMayStillChange({ ...card(null), status: "answered", external: { ...external, link: null } }),
    ).toBe(true);
  });

  it("a write changes what it names, and makes an ordinary card external", () => {
    const written = { id: "rc-1", link: "https://s.example/ask#t" };
    expect(mergeReplyCardExternal({ ...card(null), external }, written, { allowAttachments: true }).external).toEqual({
      ...external,
      allowAttachments: true,
    });
    expect(mergeReplyCardExternal({ ...card(null), external }, written, { waitingFor: "Bo" }).external).toEqual({
      ...external,
      waitingFor: "Bo",
    });
    expect(mergeReplyCardExternal(card(null), written, { waitingFor: "Amy" }).external).toEqual({
      waitingFor: "Amy",
      allowAttachments: false,
      answeredTs: null,
      link: "https://s.example/ask#t",
    });
  });
});

describe("secretLapsed", () => {
  it.each([
    ["a value nobody retrieved in time", { kind: "secret", status: "expired", answeredTs: 50 }, true],
    ["a secret card voided unanswered", { kind: "secret", status: "expired", answeredTs: null }, false],
    ["an ordinary voided card", { kind: "decision", status: "expired", answeredTs: null }, false],
  ] as const)("%s", (_name, c, want) => {
    expect(secretLapsed(c)).toBe(want);
  });
});

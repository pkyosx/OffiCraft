import { describe, expect, it } from "vitest";
import type { ReplyCardExternalView } from "../api/adapter";
import {
  answererOf,
  awaitsConfirmation,
  awaitsExternal,
  externalBaseUrl,
  ownerAdditionOf,
  ownerAnswerOf,
  replyCardActionKeys,
  rowFactsOf,
  standingExternalAnswer,
} from "./externalCard";

const ASKED: ReplyCardExternalView = {
  waitingFor: "",
  allowAttachments: false,
  answeredTs: null,
  link: "https://s.example/ask#t",
};
const ANSWERED: ReplyCardExternalView = { ...ASKED, answeredTs: 1 };

describe("externalBaseUrl", () => {
  it.each([
    ["https://station.example/#replies", "https://station.example"],
    ["https://station.example:8443/", "https://station.example:8443"],
    ["http://station.example/", null],
    ["http://localhost:7755/", null],
    ["https://localhost:7755/", null],
    ["https://127.0.0.1:7755/", null],
  ])("%s → %s", (href, want) => {
    expect(externalBaseUrl(new URL(href))).toBe(want);
  });
});

describe("whose card it is, and whom it waits for", () => {
  it.each([
    ["an ordinary card", { status: "waiting", external: null }, "me", null],
    ["one asked outside", { status: "waiting", external: ASKED }, "external", "them"],
    ["one answered outside", { status: "waiting", external: ANSWERED }, "external", "confirmation"],
    ["one the owner confirmed", { status: "answered", external: ANSWERED, ownerAnswered: false }, "external", null],
    ["one the owner answered himself", { status: "answered", external: ASKED, ownerAnswered: true }, "me", null],
    ["a voided one", { status: "expired", external: ASKED }, "external", null],
  ] as const)("%s", (_name, card, answerer, waitsFor) => {
    expect(answererOf(card)).toBe(answerer);
    expect(awaitsExternal(card)).toBe(waitsFor === "them");
    expect(awaitsConfirmation(card)).toBe(waitsFor === "confirmation");
  });
});

describe("whose words a settled card holds", () => {
  const theirs = { optionIdxs: [1], text: "", attachments: [], secretProvided: false };
  const owners = { optionIdxs: null, text: "10 chairs", attachments: [] };
  it.each([
    ["confirmed", { answer: null, external: ANSWERED }, { standing: theirs, addition: null, own: null }],
    ["confirmed with an addition", { answer: owners, external: { ...ANSWERED, ownerAdded: true } }, { standing: theirs, addition: owners, own: null }],
    ["answered by the owner instead", { answer: owners, external: ANSWERED }, { standing: null, addition: null, own: owners }],
  ] as const)("%s", (_name, card, want) => {
    expect({
      standing: standingExternalAnswer({ ...card, externalAnswer: theirs } as never),
      addition: ownerAdditionOf(card as never),
      own: ownerAnswerOf(card as never),
    }).toEqual(want);
    const facts = rowFactsOf({ status: "answered", ...card } as never);
    expect(answererOf(facts)).toBe(want.own ? "me" : "external");
  });
});

describe("replyCardActionKeys", () => {
  const gone = { ...ANSWERED, link: null };
  it.each([
    ["an ordinary card", { status: "waiting", external: null }, ["makeExternal", "jump", "snooze", "expire"]],
    ["one asked outside", { status: "waiting", external: ASKED }, ["showLink", "turnBack", "jump", "snooze", "expire"]],
    ["one answered outside", { status: "waiting", external: ANSWERED }, ["showLink", "revokeLink", "jump", "snooze", "expire"]],
    ["one answered outside whose link ended", { status: "waiting", external: gone }, ["jump", "snooze", "expire"]],
    ["one settled with a working link", { status: "answered", external: ANSWERED }, ["showLink", "revokeLink", "jump"]],
    ["one the owner answered before the person outside", { status: "answered", external: ASKED }, ["showLink", "revokeLink", "jump"]],
    ["one settled whose link ended", { status: "answered", external: gone }, ["jump"]],
    ["an ordinary answered card", { status: "answered", external: null }, ["jump"]],
    ["a voided one", { status: "expired", external: gone }, ["jump"]],
    ["a secret nobody retrieved in time", { status: "expired", external: ANSWERED }, ["showLink", "revokeLink", "jump"]],
  ] as const)("%s", (_name, card, keys) => {
    expect(replyCardActionKeys(card)).toEqual(keys);
  });
});

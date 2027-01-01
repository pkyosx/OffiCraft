import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { httpApi } from "./http";

const SUBSCRIPTION = {
  endpoint: "https://push.example.com/one",
  expirationTime: null,
  keys: { p256dh: "p", auth: "a" },
};
const WIRE_SUBSCRIPTION = {
  endpoint: "https://push.example.com/one",
  expiration_time: null,
  keys: { p256dh: "p", auth: "a" },
};

let sent: unknown;

beforeEach(() => {
  vi.stubGlobal("fetch", async (req: Request) => {
    sent = await req.json();
    return new Response(JSON.stringify({ notify_reply_cards: false, notify_messages: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("httpApi.savePushSubscription", () => {
  it.each([
    ["no choice", undefined, {}],
    ["reply cards only", { replyCards: false }, { notify_reply_cards: false }],
    ["messages only", { messages: true }, { notify_messages: true }],
    ["both", { replyCards: true, messages: false }, { notify_reply_cards: true, notify_messages: false }],
  ])("sends %s as given and answers what the server stored", async (_name, choices, wire) => {
    const stored = await httpApi.savePushSubscription(SUBSCRIPTION, choices);
    expect(sent).toEqual({ ...WIRE_SUBSCRIPTION, ...wire });
    expect(stored).toEqual({ replyCards: false, messages: true });
  });
});

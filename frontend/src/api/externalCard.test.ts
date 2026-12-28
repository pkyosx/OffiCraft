// The external answer page's calls, and the owner's half of an external card, as
// they leave the browser.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "./auth";
import { httpApi } from "./http";
import { toTaskStep } from "./mappers";

const WIRE_CARD = {
  state: "handled",
  kind: "decision",
  summary: "Keep it?",
  body: "Why",
  options: [{ text: "Keep", ai_pick: true }, { text: "Drop" }],
  select_mode: "single",
  attachments: [{ id: "att-1", filename: "a.html", mime: "text/html", is_image: false }],
  text_max_chars: 2000,
  attachment_limits: { max_count: 5, max_bytes: 1000 },
  external_answer: {
    answered_ts: 1700000000.25,
    option_idxs: [1],
    text: "",
    attachments: [{ filename: "plan.pdf", size_bytes: 12 }],
    secret_provided: false,
  },
  look: {
    theme: "custom-0",
    schedule: [{ start: "18:30", theme: "officraft-illustrated-night" }],
    seasonal: true,
    custom_themes: [{ colors: { "--color-bg": "#123456" }, has_background: true, background_mode: "sides" }],
  },
};

const ANSWER = {
  answeredTs: 1700000000.25,
  optionIdxs: [1],
  text: "",
  attachments: [{ filename: "plan.pdf", size: 12 }],
  secretProvided: false,
};
const RECEIPT = { state: "review", external_answer: WIRE_CARD.external_answer };

const sent: { method: string; url: string; auth: string | null; body: unknown }[] = [];
let answer: { status: number; body: unknown };

beforeEach(() => {
  sent.length = 0;
  answer = { status: 200, body: WIRE_CARD };
  localStorage.clear();
  // The owner opening the link in the browser he is signed in on.
  setToken("owner-token");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(new URL(String(input), "http://localhost"), init);
    const text = await req.text();
    const url = new URL(req.url);
    sent.push({
      method: req.method,
      url: url.pathname + url.search,
      auth: req.headers.get("Authorization"),
      body: text ? JSON.parse(text) : null,
    });
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { "Content-Type": "application/json" },
    });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("the external person's calls", () => {
  it("reads the card with no sign-in, and points its attachments at the card's own route", async () => {
    expect(await httpApi.getExternalCard("tok/1")).toEqual({
      state: "handled",
      kind: "decision",
      summary: "Keep it?",
      body: "Why",
      options: [
        { text: "Keep", aiPick: true },
        { text: "Drop", aiPick: false },
      ],
      selectMode: "single",
      attachments: [
        {
          id: "att-1",
          filename: "a.html",
          mime: "text/html",
          isImage: false,
          url: "/api/external-cards/tok%2F1/attachments/att-1",
        },
      ],
      textMaxChars: 2000,
      attachmentLimits: { maxCount: 5, maxBytes: 1000 },
      externalAnswer: ANSWER,
      look: {
        theme: "custom-0",
        schedule: [{ start: "18:30", theme: "officraft-illustrated-night" }],
        seasonal: true,
        customThemes: [{ colors: { "--color-bg": "#123456" }, hasBackground: true, backgroundMode: "sides" }],
      },
    });
    expect(sent).toEqual([{ method: "GET", url: "/api/external-cards/tok%2F1", auth: null, body: null }]);
  });

  it("answers with no sign-in, and reads back the answer as stored", async () => {
    answer = { status: 200, body: RECEIPT };
    expect(await httpApi.answerExternalCard("tok", { optionIdxs: [1] })).toEqual(ANSWER);
    await httpApi.answerExternalCard("tok", { text: "later" });
    expect(await httpApi.provideExternalCardSecret("tok", "key-1")).toEqual(ANSWER);
    const first = { replaces: null, keep_attachment_idxs: null };
    expect(sent).toEqual([
      { method: "POST", url: "/api/external-cards/tok/answer", auth: null, body: { option_idxs: [1], text: "", ...first } },
      { method: "POST", url: "/api/external-cards/tok/answer", auth: null, body: { option_idxs: null, text: "later", ...first } },
      { method: "POST", url: "/api/external-cards/tok/secret", auth: null, body: { value: "key-1", replaces: null } },
    ]);
  });

  it("names the answer it replaces, to the last digit, and the files that stay", async () => {
    answer = { status: 200, body: RECEIPT };
    await httpApi.answerExternalCard("tok", { text: "b", replaces: 1798252351.1015441, keepAttachmentIdxs: [1] });
    await httpApi.provideExternalCardSecret("tok", "key-2", 1798252351.1015441);
    expect(sent.map((r) => r.body)).toEqual([
      { option_idxs: null, text: "b", replaces: 1798252351.1015441, keep_attachment_idxs: [1] },
      { value: "key-2", replaces: 1798252351.1015441 },
    ]);
  });

  it("sends files in one form after the answer, with no sign-in", async () => {
    const fetched: [string, RequestInit][] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      fetched.push([url, init]);
      return new Response(JSON.stringify(RECEIPT), { status: 200 });
    });
    await httpApi.answerExternalCard("tok", {
      text: "both",
      files: [
        { file: new Blob(["a"]), filename: "a.txt" },
        { file: new Blob(["bb"]), filename: "圖.png" },
      ],
    });
    const [[url, init]] = fetched;
    expect([url, init.method, init.headers]).toEqual([
      "/api/external-cards/tok/answer",
      "POST",
      { Accept: "application/json" },
    ]);
    const parts = [...(init.body as FormData).entries()].map(([name, part]) =>
      part instanceof File ? [name, part.name, part.size] : [name, part],
    );
    expect(parts).toEqual([
      ["answer", `{"option_idxs":null,"text":"both","replaces":null,"keep_attachment_idxs":null}`],
      ["files", "a.txt", 1],
      ["files", "圖.png", 2],
    ]);
  });

  it("reads a custom theme's background with no sign-in", async () => {
    answer = { status: 200, body: "picture" };
    const picture = await httpApi.getExternalCardBackground("tok/1", 2);
    expect(await picture.text()).toBe('"picture"');
    expect(sent).toEqual([
      { method: "GET", url: "/api/external-cards/tok%2F1/backgrounds/2", auth: null, body: null },
    ]);
  });

  it("rejects with the status, names no token, and leaves the browser's own sign-in alone", async () => {
    answer = { status: 401, body: { error: { code: "unauthorized", message: "no" } } };
    await expect(httpApi.getExternalCard("secret-token")).rejects.toMatchObject({
      status: 401,
      message: "http 401 for GET /api/external-cards/{token}",
    });
    expect(localStorage.getItem("oc_token")).toBe("owner-token");
  });
});

describe("the owner's calls", () => {
  it("hands a card to someone outside, and changes one of its settings", async () => {
    const wire = { id: "rc-1", link: "https://station.example/ask#t" };
    answer = { status: 200, body: wire };
    expect(await httpApi.makeReplyCardExternal("rc-1", { waitingFor: "Amy", allowAttachments: true })).toEqual(wire);
    expect(await httpApi.updateReplyCardExternal("rc-1", { waitingFor: "Bo" })).toEqual(wire);
    expect(await httpApi.updateReplyCardExternal("rc-1", { allowAttachments: false })).toEqual(wire);
    expect(sent.map(({ method, url, auth, body }) => [method, url, auth, body])).toEqual([
      ["POST", "/api/reply-cards/rc-1/external", "Bearer owner-token", { waiting_for: "Amy", allow_attachments: true }],
      ["PATCH", "/api/reply-cards/rc-1/external", "Bearer owner-token", { waiting_for: "Bo", allow_attachments: null }],
      ["PATCH", "/api/reply-cards/rc-1/external", "Bearer owner-token", { waiting_for: null, allow_attachments: false }],
    ]);
  });

  it("turns a card back, stops a link and confirms an answer, each answering with the card's transition", async () => {
    answer = {
      status: 200,
      body: { id: "rc-1", status: "answered", answer: null, answered_ts: 9, expired_ts: null },
    };
    const want = { id: "rc-1", status: "answered", answer: null, answeredTs: 9, expiredTs: null };
    expect(await httpApi.turnBackExternalReplyCard("rc-1")).toMatchObject(want);
    expect(await httpApi.revokeExternalLink("rc-1")).toMatchObject(want);
    expect(await httpApi.confirmExternalAnswer("rc-1", 1798252351.1015441)).toEqual(want);
    expect(sent.map(({ method, url, body }) => [`${method} ${url}`, body])).toEqual([
      ["DELETE /api/reply-cards/rc-1/external", null],
      ["DELETE /api/reply-cards/rc-1/external-link", null],
      ["POST /api/reply-cards/rc-1/external-answer/confirm", { answered_ts: 1798252351.1015441, text: "", reply_excerpt: "" }],
    ]);
  });

  it("confirms an answer with what the owner adds, and says that the card's answer is only that", async () => {
    answer = {
      status: 200,
      body: {
        id: "rc-1",
        status: "answered",
        answer: { option_idxs: null, text: "10 chairs", reply_excerpt: "how many", attachments: [] },
        answered_ts: 9,
        expired_ts: null,
      },
    };
    const addition = { text: "10 chairs", replyExcerpt: "how many", attachments: [{ id: "att-1" }] };
    expect(await httpApi.confirmExternalAnswer("rc-1", 5, addition)).toEqual({
      id: "rc-1",
      status: "answered",
      answer: { optionIdxs: null, text: "10 chairs", replyExcerpt: "how many", attachments: [] },
      answeredTs: 9,
      expiredTs: null,
      ownerAdded: true,
    });
    expect(sent.map((r) => r.body)).toEqual([
      { answered_ts: 5, text: "10 chairs", reply_excerpt: "how many", attachments: [{ id: "att-1" }] },
    ]);
  });

  it("asks for the secret the outside person provided, and answers with the value alone", async () => {
    answer = { status: 200, body: { value: "line 1\nline 2\n" } };
    expect(await httpApi.revealExternalSecret("rc-1")).toBe("line 1\nline 2\n");
    expect(sent).toEqual([
      {
        method: "POST",
        url: "/api/reply-cards/rc-1/external-answer/secret/reveal",
        auth: "Bearer owner-token",
        body: null,
      },
    ]);
  });

  it("reports the console's public address", async () => {
    answer = { status: 200, body: { base_url: "https://station.example" } };
    await httpApi.putExternalBaseUrl("https://station.example");
    expect(sent).toEqual([
      {
        method: "PUT",
        url: "/api/external-base-url",
        auth: "Bearer owner-token",
        body: { base_url: "https://station.example" },
      },
    ]);
  });

  it("reads the external history one page at a time", async () => {
    answer = { status: 200, body: [] };
    await httpApi.listExternalReplyCards("answered", { limit: 30 });
    await httpApi.listExternalReplyCards("expired", { limit: 30, beforeId: "rc-9" });
    expect(sent.map((r) => r.url)).toEqual([
      "/api/reply-cards?status=answered&external=true&limit=30",
      "/api/reply-cards?status=expired&external=true&limit=30&before_id=rc-9",
    ]);
  });
});

it("a message and a step say whether their card is external, which the server leaves out when it is not", async () => {
  const message = { id: "c-1", from: "m-1", to: "owner", body: "?", ts: 1, meta: { reply_card_id: "rc-1" }, reply_card_status: "answered" };
  answer = { status: 200, body: { messages: [{ ...message, reply_card_external: true }, { ...message, id: "c-2" }] } };
  expect((await httpApi.listChat("m-1")).map((m) => m.replyCardExternal)).toEqual([true, false]);
  const step = { id: "ts-1", task_id: "T-1", name: "ask", status: "done", order_idx: 0, reply_card_id: "rc-1" };
  type Wire = Parameters<typeof toTaskStep>[0];
  expect([{ ...step, reply_card_external: true }, step].map((w) => toTaskStep(w as Wire).replyCardExternal)).toEqual([true, false]);
});

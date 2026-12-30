// A tab the service worker does not control, after another tab of this browser
// joined the encrypted channel, shows a bar asking the person to copy what they
// have not sent and reload. Pressing send (or resend) in a message box there
// must leave that text where the person can copy it, send nothing, and say why.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import type { Member } from "../types";
import type { Api, ReplyCard, TaskView } from "../api/adapter";
import { fakeIndexedDb } from "../test/fakeIndexedDb";

// The chat and reply-card cases go through the real http api, so "nothing was
// sent" is read off the network. The task and lore cases need a roster and
// lists the http api would have to be fed request by request; they run on the
// mock api and read "nothing was sent" off its send call. The mocked module
// outlives vi.resetModules, so it forwards to the api of the current test.
const current = vi.hoisted(() => ({ api: null as null | Api }));
vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  // Off, as on a station: this tab's own join runs only then.
  USE_MOCK: false,
  api: new Proxy({}, { get: (_target, name) => Reflect.get(current.api ?? {}, name) }),
}));

const NOTICE_ZH = "這一頁要先重新載入才能送出。請先把這段內容複製起來，再按上方的「重新載入」。";

let http: typeof import("../api/http");
let page: {
  saveChatDraftText: typeof import("../lib/chatDraftStore").saveChatDraftText;
  I18nProvider: typeof import("../i18n").I18nProvider;
  ChatArea: typeof import("./ChatArea").ChatArea;
  ReplyCardWaitingBody: typeof import("./ReplyCardBody").ReplyCardWaitingBody;
  ReplyCardAnsweredBody: typeof import("./ReplyCardBody").ReplyCardAnsweredBody;
};
let sent: string[];
/** Bodies the station took on POST /api/chat; its thread lists them after c-1. */
let stored: string[];
/** Status the station answers POST /api/chat with. */
let postChatStatus: number;
/** Holds the worker's answer to "reload-key" (this tab's own join) until called. */
let releaseReloadKey: (() => void) | null;
let worker: { postMessage: (msg: { type?: string }, ports?: MessagePort[]) => void };
let send: (data: unknown) => void;

const member: Member = {
  id: "m-1",
  name: "小明",
  role: "assistant",
  status: "online",
  lifecycle: "online",
  model: "opus",
  effort: "medium",
  kind: "staff",
  desiredMachineId: "",
  machine: null,
  account: null,
  contextPct: null,
  estimatedCost: null,
  bankedCost: null,
  terminalAttachCommand: "tmux -L officraft attach -t member-m-1",
  refocusSince: null,
  lastOp: "",
  lastOpOk: null,
  lastOpLog: "",
  lastOpAt: null,
  unreadCount: 0,
};

function chatPage() {
  return JSON.stringify({
    messages: [
      { id: "c-1", from: "m-1", to: "owner", body: "明天要出貨嗎？", ts: 1_700_000_000 },
      ...stored.map((body, i) => ({ id: `c-${i + 2}`, from: "owner", to: "m-1", body, ts: 1_700_000_100 + i })),
    ],
    next_cursor: null,
  });
}

async function answer(req: Request): Promise<Response> {
  const path = new URL(req.url).pathname;
  if (req.method === "GET" && path === "/api/chat") {
    return new Response(chatPage(), { headers: { "Content-Type": "application/json" } });
  }
  if (req.method === "POST" && path === "/api/chat") {
    if (postChatStatus !== 200) return new Response("", { status: postChatStatus });
    stored.push(((await req.json()) as { body: string }).body);
    const id = `c-${stored.length + 1}`;
    return new Response(JSON.stringify({ id, ts: 1_700_000_100, to: "m-1", attachments: [] }), {
      headers: { "Content-Type": "application/json" },
    });
  }
  if (req.method === "POST" && path === "/api/channel/browser-key") {
    return new Response(
      JSON.stringify({ key_id: "ck-1", server_public_key: btoa("\x30\x2a"), server_fingerprint: "3f9a1c7e5b2d4a6f", status: "active" }),
      { headers: { "Content-Type": "application/json" } },
    );
  }
  return new Response("", { status: 200 });
}

beforeEach(async () => {
  sent = [];
  stored = [];
  postChatStatus = 200;
  releaseReloadKey = null;
  localStorage.setItem("oc_token", "owner-token");
  const idb = fakeIndexedDb();
  vi.stubGlobal("indexedDB", idb);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      if (input instanceof Request) {
        sent.push(`${input.method} ${new URL(input.url).pathname}`);
        const res = await answer(input);
        // The worker marks every answer it carries.
        if (navigator.serviceWorker?.controller) res.headers.set("X-OC-Channel", "1");
        return res;
      }
      sent.push(String(input));
      // Only the channel's own worker answers its probe with this header.
      return new Response(JSON.stringify({ joined: false, layer_ready: true }), { headers: { "X-OC-Channel-Probe": "1" } });
    }),
  );
  vi.stubGlobal(
    "EventSource",
    class {
      readyState = 0;
      onopen: (() => void) | null = null;
      constructor(url: string) {
        sent.push(`EventSource ${url}`);
        queueMicrotask(() => this.onopen?.());
      }
      addEventListener() {}
      close() {
        this.readyState = 2;
      }
    },
  );
  worker = {
    postMessage: (msg, ports) => {
      const reply = () => ports?.[0]?.postMessage({ ok: true });
      if (msg.type === "reload-key") releaseReloadKey = reply;
      else if (msg.type === "generate-key") ports?.[0]?.postMessage({ ok: true, publicSpki: new Uint8Array([1]) });
      else if (msg.type === "commit-join") {
        // As public/sw.js: the worker writes the join record.
        idb.data.set("browser", (msg as { record?: unknown }).record);
        reply();
      } else reply();
    },
  };
  const addEventListener = vi.fn();
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { controller: worker, ready: Promise.resolve({ active: worker }), register: vi.fn(async () => undefined), addEventListener },
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.resetModules();
  http = await import("../api/http");
  current.api = http.httpApi;
  page = {
    saveChatDraftText: (await import("../lib/chatDraftStore")).saveChatDraftText,
    I18nProvider: (await import("../i18n")).I18nProvider,
    ChatArea: (await import("./ChatArea")).ChatArea,
    ReplyCardWaitingBody: (await import("./ReplyCardBody")).ReplyCardWaitingBody,
    ReplyCardAnsweredBody: (await import("./ReplyCardBody")).ReplyCardAnsweredBody,
  };
  await (await import("../channel/browserChannel")).startChannelGuard();
  const onMessage = addEventListener.mock.calls.find(([type]) => type === "message")?.[1] as (e: MessageEvent) => void;
  send = (data) => onMessage(new MessageEvent("message", { data }));
});

afterEach(() => {
  http.__resetSseDownlinkForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  localStorage.clear();
});

/** The worker says another tab joined while it does not control this one. The
 * tab holds something unsent (`draft` saved to a chat room, or whatever its
 * boxes already hold), so it does not reload on its own. */
function anotherTabJoins({ draft = true }: { draft?: boolean } = {}) {
  if (draft) page.saveChatDraftText("elsewhere", "half a sentence");
  (navigator.serviceWorker as unknown as { controller: unknown }).controller = null;
  act(() => send({ type: "channel-joined" }));
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
}

describe("ChatArea · send on a tab waiting to reload into the encrypted channel", () => {
  // jsdom has no layout, so no scrollIntoView.
  const realScrollIntoView = Element.prototype.scrollIntoView;
  beforeEach(() => {
    Element.prototype.scrollIntoView = () => {};
  });
  afterEach(() => {
    Element.prototype.scrollIntoView = realScrollIntoView;
  });

  async function openRoom() {
    const { I18nProvider, ChatArea } = page;
    const utils = render(
      <I18nProvider>
        <ChatArea key={member.id} member={member} />
      </I18nProvider>,
    );
    await waitFor(() => expect(utils.container.querySelector('[data-msg-id="c-1"]')).not.toBeNull());
    return utils;
  }

  function type(container: HTMLElement, text: string) {
    fireEvent.change(container.querySelector<HTMLTextAreaElement>(".chat__input")!, { target: { value: text } });
  }

  function pressEnter(container: HTMLElement) {
    fireEvent.keyDown(container.querySelector<HTMLTextAreaElement>(".chat__input")!, { key: "Enter" });
  }

  it.each([
    ["zh", NOTICE_ZH],
    ["en", 'This page has to reload before it can send. Copy this text first, then press "Reload" above.'],
  ])("keeps the text and the message it answers in the box, queues and sends nothing, and says why (%s)", async (language, notice) => {
    localStorage.setItem("oc.language", language);
    const { container } = await openRoom();
    fireEvent.click(container.querySelector('[data-msg-id="c-1"] .chat__msg-reply')!);
    type(container, "a line I must not lose");
    anotherTabJoins({ draft: false });
    sent.length = 0;
    pressEnter(container);
    await settle();

    expect({
      box: container.querySelector<HTMLTextAreaElement>(".chat__input")?.value,
      answering: container.querySelector('[data-testid="chat-reply-banner"] .chat__reply-banner__body')?.textContent,
      notice: container.querySelector(".chat__preview-error")?.textContent,
      queued: container.querySelectorAll('[data-testid="outgoing-message"]').length,
      sent,
    }).toEqual({ box: "a line I must not lose", answering: "明天要出貨嗎？", notice, queued: 0, sent: [] });
  });

  it("resending a failed message keeps it failed, sends nothing and says why", async () => {
    localStorage.setItem("oc.language", "zh");
    postChatStatus = 500;
    const { container } = await openRoom();
    type(container, "沒送出去的那句");
    pressEnter(container);
    await waitFor(() => expect(container.querySelector('[data-testid="outgoing-resend"]')).not.toBeNull());
    anotherTabJoins({ draft: false });
    sent.length = 0;
    fireEvent.click(container.querySelector('[data-testid="outgoing-resend"]')!);
    await settle();

    const row = container.querySelector('[data-testid="outgoing-message"]');
    expect({
      state: row?.getAttribute("data-state"),
      text: row?.querySelector(".chat__msg-text")?.textContent,
      status: row?.querySelector('[data-testid="outgoing-unsent"]')?.textContent,
      notice: container.querySelector(".chat__preview-error")?.textContent,
      sent,
    }).toEqual({ state: "failed", text: "沒送出去的那句", status: "未送出", notice: NOTICE_ZH, sent: [] });
  });

  async function failOneMessage(container: HTMLElement) {
    postChatStatus = 500;
    type(container, "沒送出去的那句");
    pressEnter(container);
    await waitFor(() => expect(container.querySelector('[data-testid="outgoing-resend"]')).not.toBeNull());
    postChatStatus = 200;
  }

  function shown(container: HTMLElement) {
    return {
      thread: [...container.querySelectorAll('[data-msg-id]:not([data-testid="outgoing-message"])')].map(
        (row) => `${row.getAttribute("data-msg-id")} ${row.querySelector(".chat__msg-text")?.textContent}`,
      ),
      outgoing: [...container.querySelectorAll('[data-testid="outgoing-message"]')].map((row) => ({
        state: row.getAttribute("data-state"),
        text: row.querySelector(".chat__msg-text")?.textContent,
      })),
      errorLine: container.querySelector(".chat__preview-error")?.textContent ?? null,
    };
  }

  it("resending a failed message on a tab that waits for no reload sends it, with no error under the box", async () => {
    localStorage.setItem("oc.language", "zh");
    const { container } = await openRoom();
    await failOneMessage(container);
    sent.length = 0;
    fireEvent.click(container.querySelector('[data-testid="outgoing-resend"]')!);
    await settle();

    expect({ ...shown(container), writes: sent.filter((r) => r.startsWith("POST")) }).toEqual({
      thread: ["c-1 明天要出貨嗎？", "c-2 沒送出去的那句"],
      outgoing: [],
      errorLine: null,
      writes: ["POST /api/chat"],
    });
  });

  it("once the worker has taken this tab over, resending a failed message sends it", async () => {
    localStorage.setItem("oc.language", "zh");
    const { container } = await openRoom();
    await failOneMessage(container);
    anotherTabJoins({ draft: false });
    (navigator.serviceWorker as unknown as { controller: unknown }).controller = worker;
    act(() => send({ type: "channel-joined" }));
    sent.length = 0;
    fireEvent.click(container.querySelector('[data-testid="outgoing-resend"]')!);
    await settle();

    expect({ ...shown(container), writes: sent.filter((r) => r.startsWith("POST")) }).toEqual({
      thread: ["c-1 明天要出貨嗎？", "c-2 沒送出去的那句"],
      outgoing: [],
      errorLine: null,
      writes: ["POST /api/chat"],
    });
  });

  it("while this tab joins the channel itself, resending a failed message waits for the join and goes out, without asking for a reload", async () => {
    localStorage.setItem("oc.language", "zh");
    const { container } = await openRoom();
    await failOneMessage(container);
    const joined = (await import("../channel/browserChannel")).joinThisBrowser();
    await waitFor(() => expect(releaseReloadKey).not.toBeNull());
    sent.length = 0;
    fireEvent.click(container.querySelector('[data-testid="outgoing-resend"]')!);
    await settle();
    const duringJoin = { ...shown(container), posted: sent.includes("POST /api/chat") };
    act(() => releaseReloadKey!());
    await joined;
    await waitFor(() => expect(sent).toContain("POST /api/chat"));
    await settle();

    expect({ duringJoin, after: shown(container) }).toEqual({
      duringJoin: {
        thread: ["c-1 明天要出貨嗎？"],
        outgoing: [{ state: "sending", text: "沒送出去的那句" }],
        errorLine: null,
        posted: false,
      },
      after: { thread: ["c-1 明天要出貨嗎？", "c-2 沒送出去的那句"], outgoing: [], errorLine: null },
    });
  });

  it("once the worker has taken this tab over, a send goes out", async () => {
    localStorage.setItem("oc.language", "zh");
    const { container } = await openRoom();
    type(container, "接管之後送的");
    anotherTabJoins({ draft: false });
    (navigator.serviceWorker as unknown as { controller: unknown }).controller = worker;
    act(() => send({ type: "channel-joined" }));
    sent.length = 0;
    pressEnter(container);
    await waitFor(() => expect(sent).toContain("POST /api/chat"));

    expect({
      box: container.querySelector<HTMLTextAreaElement>(".chat__input")?.value,
      notice: container.querySelector(".chat__preview-error")?.textContent ?? null,
    }).toEqual({ box: "", notice: null });
  });

  it("while this tab joins the channel itself, a send waits for the join and goes out, without asking for a reload", async () => {
    localStorage.setItem("oc.language", "zh");
    const { container } = await openRoom();
    const joined = (await import("../channel/browserChannel")).joinThisBrowser();
    await waitFor(() => expect(releaseReloadKey).not.toBeNull());
    type(container, "加入途中送的");
    sent.length = 0;
    pressEnter(container);
    await settle();
    const duringJoin = {
      box: container.querySelector<HTMLTextAreaElement>(".chat__input")?.value,
      notice: container.querySelector(".chat__preview-error")?.textContent ?? null,
      posted: sent.includes("POST /api/chat"),
    };
    act(() => releaseReloadKey!());
    await joined;
    await waitFor(() => expect(sent).toContain("POST /api/chat"));

    expect(duringJoin).toEqual({ box: "", notice: null, posted: false });
  });
});

describe("ReplyCardWaitingBody · answer on a tab waiting to reload into the encrypted channel", () => {
  const card: ReplyCard = {
    id: "rc-1",
    from: "m-1",
    kind: "decision",
    summary: "這批要走哪條線？",
    body: "",
    options: [],
    selectMode: "single",
    status: "waiting",
    attachments: [],
    createdTs: 1_700_000_000,
    answeredTs: null,
    chatMessageId: "msg-1",
    answer: null,
  };

  it("keeps the answer in the box, sends nothing and says why", async () => {
    localStorage.setItem("oc.language", "zh");
    anotherTabJoins();
    const { I18nProvider, ReplyCardWaitingBody } = page;
    const onAnswer = vi.fn(async () => undefined);
    const { container } = render(
      <I18nProvider>
        <ReplyCardWaitingBody card={card} onAnswer={onAnswer} />
      </I18nProvider>,
    );
    sent.length = 0;
    const box = container.querySelector<HTMLTextAreaElement>(".chat__input")!;
    fireEvent.change(box, { target: { value: "走海運" } });
    fireEvent.click(container.querySelector<HTMLButtonElement>(".chat__send")!);
    await settle();

    expect({
      box: container.querySelector<HTMLTextAreaElement>(".chat__input")?.value,
      notice: container.querySelector(".chat__preview-error")?.textContent,
      answered: onAnswer.mock.calls.length,
      sent,
    }).toEqual({
      box: "走海運",
      notice: NOTICE_ZH,
      answered: 0,
      sent: [],
    });
  });

  it("a click on an option of a single card sends nothing, keeps the text and says why", async () => {
    localStorage.setItem("oc.language", "zh");
    anotherTabJoins();
    const { I18nProvider, ReplyCardWaitingBody } = page;
    const onAnswer = vi.fn(async () => undefined);
    const single: ReplyCard = { ...card, options: [{ text: "海運", aiPick: false }] };
    const { container } = render(
      <I18nProvider>
        <ReplyCardWaitingBody card={single} onAnswer={onAnswer} />
      </I18nProvider>,
    );
    fireEvent.change(container.querySelector(".chat__input")!, { target: { value: "週五前" } });
    fireEvent.click(container.querySelector(".reply-option")!);
    await settle();

    expect({
      box: container.querySelector<HTMLTextAreaElement>(".chat__input")?.value,
      notice: container.querySelector(".chat__preview-error")?.textContent,
      answered: onAnswer.mock.calls.length,
    }).toEqual({ box: "週五前", notice: NOTICE_ZH, answered: 0 });
  });

  it("a multi-select card keeps the options ticked", async () => {
    localStorage.setItem("oc.language", "zh");
    anotherTabJoins();
    const { I18nProvider, ReplyCardWaitingBody } = page;
    const onAnswer = vi.fn(async () => undefined);
    const multi: ReplyCard = {
      ...card,
      id: "rc-2",
      selectMode: "multi",
      options: [
        { text: "海運", aiPick: false },
        { text: "空運", aiPick: false },
        { text: "陸運", aiPick: false },
      ],
    };
    const { container } = render(
      <I18nProvider>
        <ReplyCardWaitingBody card={multi} onAnswer={onAnswer} />
      </I18nProvider>,
    );
    const chips = () => [...container.querySelectorAll<HTMLElement>(".reply-option")];
    fireEvent.click(chips()[0]);
    fireEvent.click(chips()[2]);
    fireEvent.click(container.querySelector<HTMLButtonElement>(".chat__send")!);
    await settle();

    expect({
      ticked: chips().map((c) => c.getAttribute("aria-checked")),
      notice: container.querySelector(".chat__preview-error")?.textContent,
      answered: onAnswer.mock.calls.length,
    }).toEqual({ ticked: ["true", "false", "true"], notice: NOTICE_ZH, answered: 0 });
  });

  it("resending a failed answer keeps it failed and says why; 重新決定 still puts it back in the box", async () => {
    localStorage.setItem("oc.language", "zh");
    const { I18nProvider, ReplyCardWaitingBody } = page;
    const onAnswer = vi.fn(async () => {
      throw new Error("station unreachable");
    });
    const { container, getByRole } = render(
      <I18nProvider>
        <ReplyCardWaitingBody card={card} onAnswer={onAnswer} />
      </I18nProvider>,
    );
    fireEvent.change(container.querySelector<HTMLTextAreaElement>(".chat__input")!, { target: { value: "走海運" } });
    fireEvent.click(container.querySelector<HTMLButtonElement>(".chat__send")!);
    await waitFor(() => expect(container.querySelector('[data-testid="outgoing-resend"]')).not.toBeNull());
    anotherTabJoins();
    fireEvent.click(container.querySelector('[data-testid="outgoing-resend"]')!);
    await settle();
    const afterResend = {
      status: container.querySelector('[data-testid="outgoing-unsent"]')?.textContent,
      sending: container.querySelector('[data-testid="outgoing-sending"]'),
      notice: container.querySelector(".chat__preview-error")?.textContent,
      answered: onAnswer.mock.calls.length,
    };
    fireEvent.click(getByRole("button", { name: "查看當初選項" }));
    fireEvent.click(getByRole("button", { name: "重新決定" }));

    expect({ afterResend, box: container.querySelector<HTMLTextAreaElement>(".chat__input")?.value }).toEqual({
      afterResend: { status: "未送出", sending: null, notice: NOTICE_ZH, answered: 1 },
      box: "走海運",
    });
  });

  it("once the worker has taken this tab over, resending the answer sends it and the notice goes away", async () => {
    localStorage.setItem("oc.language", "zh");
    const { I18nProvider, ReplyCardWaitingBody } = page;
    const onAnswer = vi
      .fn<() => Promise<undefined>>()
      .mockRejectedValueOnce(new Error("station unreachable"))
      .mockReturnValue(new Promise(() => {}));
    const { container } = render(
      <I18nProvider>
        <ReplyCardWaitingBody card={card} onAnswer={onAnswer} />
      </I18nProvider>,
    );
    fireEvent.change(container.querySelector<HTMLTextAreaElement>(".chat__input")!, { target: { value: "走海運" } });
    fireEvent.click(container.querySelector<HTMLButtonElement>(".chat__send")!);
    await waitFor(() => expect(container.querySelector('[data-testid="outgoing-resend"]')).not.toBeNull());
    anotherTabJoins();
    fireEvent.click(container.querySelector('[data-testid="outgoing-resend"]')!);
    await settle();
    const held = container.querySelector(".chat__preview-error")?.textContent;
    (navigator.serviceWorker as unknown as { controller: unknown }).controller = worker;
    act(() => send({ type: "channel-joined" }));
    fireEvent.click(container.querySelector('[data-testid="outgoing-resend"]')!);
    await settle();

    expect({
      held,
      answered: onAnswer.mock.calls.length,
      unsent: container.querySelector('[data-testid="outgoing-unsent"]'),
      sending: container.querySelector('[data-testid="outgoing-sending"]') !== null,
      notice: container.querySelector(".chat__preview-error"),
    }).toEqual({ held: NOTICE_ZH, answered: 2, unsent: null, sending: true, notice: null });
  });
});

describe("ReplyCardAnsweredBody · 重新決定 on a tab waiting to reload into the encrypted channel", () => {
  const answered: ReplyCard = {
      id: "rc-3",
      from: "m-1",
      kind: "decision",
      summary: "這批要走哪條線？",
      body: "",
      options: [
        { text: "海運", aiPick: false },
        { text: "空運", aiPick: false },
      ],
      selectMode: "single",
      status: "answered",
      attachments: [],
      createdTs: 1_700_000_000,
      answeredTs: 1_700_000_100,
      chatMessageId: "msg-3",
      answer: { optionIdxs: [0], text: "", attachments: [] },
    };

  it("keeps the 重新決定 box open with its text, sends nothing and says why", async () => {
    localStorage.setItem("oc.language", "zh");
    const { I18nProvider, ReplyCardAnsweredBody } = page;
    const onReanswer = vi.fn(async () => undefined);
    const { container, getByRole } = render(
      <I18nProvider>
        <ReplyCardAnsweredBody card={answered} onReanswer={onReanswer} />
      </I18nProvider>,
    );
    fireEvent.click(getByRole("button", { name: "查看當初選項" }));
    fireEvent.click(getByRole("button", { name: "重新決定" }));
    fireEvent.change(container.querySelector<HTMLTextAreaElement>(".chat__input")!, { target: { value: "改走空運" } });
    anotherTabJoins();
    fireEvent.click(container.querySelector<HTMLButtonElement>(".chat__send")!);
    await settle();

    expect({
      box: container.querySelector<HTMLTextAreaElement>(".chat__input")?.value,
      notice: container.querySelector(".chat__preview-error")?.textContent,
      reanswered: onReanswer.mock.calls.length,
    }).toEqual({ box: "改走空運", notice: NOTICE_ZH, reanswered: 0 });
  });

  it("resending a failed new answer keeps it failed, sends nothing and says why", async () => {
    localStorage.setItem("oc.language", "zh");
    const { I18nProvider, ReplyCardAnsweredBody } = page;
    const onReanswer = vi.fn(async () => {
      throw new Error("station unreachable");
    });
    const { container, getByRole } = render(
      <I18nProvider>
        <ReplyCardAnsweredBody card={answered} onReanswer={onReanswer} />
      </I18nProvider>,
    );
    fireEvent.click(getByRole("button", { name: "查看當初選項" }));
    fireEvent.click(getByRole("button", { name: "重新決定" }));
    fireEvent.change(container.querySelector<HTMLTextAreaElement>(".chat__input")!, { target: { value: "改走空運" } });
    fireEvent.click(container.querySelector<HTMLButtonElement>(".chat__send")!);
    await waitFor(() => expect(container.querySelector('[data-testid="outgoing-resend"]')).not.toBeNull());
    anotherTabJoins();
    fireEvent.click(container.querySelector('[data-testid="outgoing-resend"]')!);
    await settle();

    expect({
      status: container.querySelector('[data-testid="outgoing-unsent"]')?.textContent,
      sending: container.querySelector('[data-testid="outgoing-sending"]'),
      notice: container.querySelector(".chat__preview-error")?.textContent,
      reanswered: onReanswer.mock.calls.length,
    }).toEqual({ status: "未送出", sending: null, notice: NOTICE_ZH, reanswered: 1 });
  });
});

describe("TaskCard message box · send on a tab waiting to reload into the encrypted channel", () => {
  async function mockTask() {
    localStorage.setItem("oc.language", "zh");
    const mock = await import("../api/mock");
    current.api = mock.mockApi;
    mock.__resetMock();
    const task: TaskView = {
      id: "task-1",
      taskNo: "T-9001",
      title: "出貨確認",
      typeKey: "",
      description: "",
      status: "in_progress",
      priority: "mid",
      executorKind: "staff",
      executorId: "mira",
      creatorId: "",
      dedupeKey: "",
      deps: [],
      waitingReason: "",
      duplicateOf: "",
      createdTs: Date.now() / 1000 - 3600,
      updatedTs: Date.now() / 1000 - 60,
      closedTs: null,
      progressDone: 0,
      progressTotal: 0,
      steps: [],
    };
    mock.__injectMockTask(task);
    return mock;
  }

  async function openTasks() {
    const { I18nProvider } = page;
    const { TasksPage } = await import("./TasksPage");
    return render(
      <I18nProvider>
        <TasksPage />
      </I18nProvider>,
    );
  }

  /** Sends one message from the card while the station refuses it, so it
   * stays on the card marked unsent. */
  async function failOneMessage(mock: typeof import("../api/mock")) {
    vi.spyOn(mock.mockApi, "postTaskMessage").mockRejectedValueOnce(new Error("station unreachable"));
    const utils = await openTasks();
    fireEvent.change(await utils.findByTestId("task-msg-input"), { target: { value: "沒送出去的任務訊息" } });
    fireEvent.click(utils.getByTestId("task-msg-send"));
    await waitFor(() => expect(utils.container.querySelector('[data-testid="outgoing-resend"]')).not.toBeNull());
    return utils;
  }

  it("keeps the text and the attached file in the box, sends nothing and says why", async () => {
    const mock = await mockTask();
    const posted = [vi.spyOn(mock.mockApi, "postChat"), vi.spyOn(mock.mockApi, "postTaskMessage")];
    anotherTabJoins();
    const { container, findByTestId, getByTestId } = await openTasks();
    fireEvent.change(await findByTestId("task-msg-input"), { target: { value: "任務訊息" } });
    fireEvent.change(container.querySelector<HTMLInputElement>(".chat__file-input")!, {
      target: { files: [new File(["hello"], "notes.txt", { type: "text/plain" })] },
    });
    await waitFor(() => expect(container.querySelectorAll(".chat__preview-file")).toHaveLength(1));
    fireEvent.click(getByTestId("task-msg-send"));
    await settle();

    expect({
      box: (getByTestId("task-msg-input") as HTMLTextAreaElement).value,
      files: [...container.querySelectorAll(".chat__preview-file-name")].map((f) => f.textContent),
      notice: container.querySelector(".chat__preview-error")?.textContent,
      queued: container.querySelectorAll('[data-testid="outgoing-message"]').length,
      posted: posted.map((p) => p.mock.calls.length),
    }).toEqual({ box: "任務訊息", files: ["notes.txt"], notice: NOTICE_ZH, queued: 0, posted: [0, 0] });
  });

  it("resending a failed message keeps it failed, sends nothing and says why", async () => {
    const mock = await mockTask();
    const { container } = await failOneMessage(mock);
    const posted = vi.spyOn(mock.mockApi, "postTaskMessage");
    posted.mockClear();
    anotherTabJoins();
    fireEvent.click(container.querySelector('[data-testid="outgoing-resend"]')!);
    await settle();

    const row = container.querySelector('[data-testid="outgoing-message"]');
    expect({
      state: row?.getAttribute("data-state"),
      text: row?.querySelector(".chat__msg-text")?.textContent,
      status: row?.querySelector('[data-testid="outgoing-unsent"]')?.textContent,
      notice: container.querySelector(".chat__preview-error")?.textContent,
      posted: posted.mock.calls.length,
    }).toEqual({ state: "failed", text: "沒送出去的任務訊息", status: "未送出", notice: NOTICE_ZH, posted: 0 });
  });

  it("after the executor has left, resending a failed message still says why it was not sent", async () => {
    const mock = await mockTask();
    const first = await failOneMessage(mock);
    first.unmount();
    await mock.mockApi.dismissMember("mira");
    anotherTabJoins();
    const { container, findByText } = await openTasks();
    await findByText("出貨確認");
    await waitFor(() => expect(container.querySelector('[data-testid="task-msg-input"]')).toBeNull());
    const posted = vi.spyOn(mock.mockApi, "postTaskMessage");
    posted.mockClear();
    fireEvent.click(container.querySelector('[data-testid="outgoing-resend"]')!);
    await settle();

    const row = container.querySelector('[data-testid="outgoing-message"]');
    expect({
      state: row?.getAttribute("data-state"),
      status: row?.querySelector('[data-testid="outgoing-unsent"]')?.textContent,
      notice: container.querySelector(".chat__preview-error")?.textContent,
      posted: posted.mock.calls.length,
    }).toEqual({ state: "failed", status: "未送出", notice: NOTICE_ZH, posted: 0 });
  });
});

describe("Lore message box · send on a tab waiting to reload into the encrypted channel", () => {
  /** Opens lore entry L-1 to the box that messages its author; `beforeOpen`
   * runs once the mock api is set up, before the page renders. */
  async function openEntry(beforeOpen: (mock: typeof import("../api/mock")) => void) {
    localStorage.setItem("oc.language", "zh");
    localStorage.setItem("oc_lore_dir_collapsed", "[]");
    const mock = await import("../api/mock");
    current.api = mock.mockApi;
    mock.__resetMock();
    vi.spyOn(mock.mockApi, "listLoreBudgets").mockResolvedValue([
      { scopeKind: "agent", scopeKey: "mira", capChars: 10000, usedChars: 0, entryCount: 1, droppedCount: 0 },
    ] as never);
    vi.spyOn(mock.mockApi, "listLoreEntries").mockResolvedValue({
      entries: [
        {
          id: "L-1", seq: 1, scopeKind: "agent", scopeKey: "mira", taskTypeKey: "", scopeOptions: [], title: "出貨前先對帳", body: "b",
          authorId: "warden-mbp5", sourceTaskId: "", state: "active", retireReason: "", effectiveTs: 1788400000,
          createdTs: 1788400000, updatedTs: 1788400000, loreType: "other",
        },
      ],
      limit: 30, offset: 0, total: 1, usedChars: 0, firstDroppedChars: 0, budgetSegments: [], capChars: 0, firstDroppedId: "",
    } as never);
    beforeOpen(mock);
    const { I18nProvider } = page;
    const { LorePage } = await import("./LorePage");
    history.replaceState(null, "", window.location.pathname);
    const { container } = render(
      <I18nProvider>
        <LorePage />
      </I18nProvider>,
    );
    const found = (selector: string) => () => {
      const el = container.querySelector<HTMLElement>(selector);
      if (!el) throw new Error(`no ${selector} yet`);
      return el;
    };
    fireEvent.click(await waitFor(found('[data-testid="lore-target"]'), { timeout: 3000 }));
    const row = await waitFor(found('[data-testid="lore-row"][data-entry-id="L-1"]'));
    if (row.dataset.folded === "true") fireEvent.click(row);
    const box = await waitFor(() => {
      const b = row.querySelector<HTMLTextAreaElement>('[data-testid="lore-msg-input"]');
      if (!b || b.placeholder !== "傳訊息給 Warden · mbp5…") throw new Error("the box has no recipient yet");
      return b;
    });
    return { mock, row, box };
  }

  it("keeps the text in the box, sends nothing and says why", async () => {
    let posted: { mock: { calls: unknown[] } } = { mock: { calls: [] } };
    const { row, box } = await openEntry((mock) => {
      posted = vi.spyOn(mock.mockApi, "postChat");
      anotherTabJoins();
    });
    fireEvent.change(box, { target: { value: "傳承訊息" } });
    fireEvent.click(row.querySelector<HTMLButtonElement>('[data-testid="lore-msg-send"]')!);
    await settle();

    expect({
      box: row.querySelector<HTMLTextAreaElement>('[data-testid="lore-msg-input"]')?.value,
      notice: row.querySelector(".chat__preview-error")?.textContent,
      queued: row.querySelectorAll('[data-testid="outgoing-message"]').length,
      posted: posted.mock.calls.length,
    }).toEqual({ box: "傳承訊息", notice: NOTICE_ZH, queued: 0, posted: 0 });
  });

  it("resending a failed message keeps it failed, sends nothing and says why", async () => {
    const { mock, row, box } = await openEntry((mock) => {
      vi.spyOn(mock.mockApi, "postChat").mockRejectedValueOnce(new Error("station unreachable"));
    });
    fireEvent.change(box, { target: { value: "沒送出去的傳承訊息" } });
    fireEvent.click(row.querySelector<HTMLButtonElement>('[data-testid="lore-msg-send"]')!);
    await waitFor(() => expect(row.querySelector('[data-testid="outgoing-resend"]')).not.toBeNull());
    const posted = vi.spyOn(mock.mockApi, "postChat");
    posted.mockClear();
    anotherTabJoins();
    fireEvent.click(row.querySelector('[data-testid="outgoing-resend"]')!);
    await settle();

    const out = row.querySelector('[data-testid="outgoing-message"]');
    expect({
      state: out?.getAttribute("data-state"),
      text: out?.querySelector(".chat__msg-text")?.textContent,
      status: out?.querySelector('[data-testid="outgoing-unsent"]')?.textContent,
      notice: row.querySelector(".chat__preview-error")?.textContent,
      posted: posted.mock.calls.length,
    }).toEqual({ state: "failed", text: "沒送出去的傳承訊息", status: "未送出", notice: NOTICE_ZH, posted: 0 });
  });
});

// A tab the service worker does not control, after another tab of this browser
// joined the encrypted channel, shows a bar asking the person to copy what they
// have not sent and reload. Pressing send in a message box there must leave
// that text in the box, send nothing, and say why.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import type { Member } from "../types";
import type { ReplyCard } from "../api/adapter";
import { fakeIndexedDb } from "../test/fakeIndexedDb";

// Requests go through the real http api, so "nothing was sent" is read off the
// network. The mocked module outlives vi.resetModules, so it forwards to the
// http module of the current test.
const current = vi.hoisted(() => ({ http: null as null | typeof import("../api/http") }));
vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  api: new Proxy({}, { get: (_target, name) => Reflect.get(current.http?.httpApi ?? {}, name) }),
}));

let http: typeof import("../api/http");
let page: {
  saveChatDraftText: typeof import("../lib/chatDraftStore").saveChatDraftText;
  I18nProvider: typeof import("../i18n").I18nProvider;
  ChatArea: typeof import("./ChatArea").ChatArea;
  ReplyCardWaitingBody: typeof import("./ReplyCardBody").ReplyCardWaitingBody;
};
let sent: string[];
let worker: { postMessage: (msg: unknown, ports?: MessagePort[]) => void };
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

beforeEach(async () => {
  sent = [];
  localStorage.setItem("oc_token", "owner-token");
  vi.stubGlobal("indexedDB", fakeIndexedDb());
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const req = input instanceof Request ? input : null;
      sent.push(req ? `${req.method} ${new URL(req.url).pathname}` : String(input));
      return new Response("", { status: 200 });
    }),
  );
  vi.stubGlobal(
    "EventSource",
    class {
      readyState = 0;
      onopen: (() => void) | null = null;
      constructor(url: string) {
        sent.push(`EventSource ${url}`);
      }
      addEventListener() {}
      close() {
        this.readyState = 2;
      }
    },
  );
  worker = { postMessage: (_msg, ports) => ports?.[0]?.postMessage({ ok: true }) };
  const addEventListener = vi.fn();
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { controller: worker, ready: Promise.resolve({ active: worker }), register: vi.fn(async () => undefined), addEventListener },
  });
  vi.resetModules();
  http = await import("../api/http");
  current.http = http;
  page = {
    saveChatDraftText: (await import("../lib/chatDraftStore")).saveChatDraftText,
    I18nProvider: (await import("../i18n")).I18nProvider,
    ChatArea: (await import("./ChatArea")).ChatArea,
    ReplyCardWaitingBody: (await import("./ReplyCardBody")).ReplyCardWaitingBody,
  };
  await (await import("../channel/browserChannel")).startChannelGuard();
  const onMessage = addEventListener.mock.calls.find(([type]) => type === "message")?.[1] as (e: MessageEvent) => void;
  send = (data) => onMessage(new MessageEvent("message", { data }));
});

afterEach(() => {
  http.__resetSseDownlinkForTests();
  vi.unstubAllGlobals();
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  localStorage.clear();
});

/** This tab holds a chat draft, so it does not reload on its own, and the
 * worker says another tab joined while it does not control this one. */
function anotherTabJoinsWhileThisOneHasADraft() {
  page.saveChatDraftText("m-1", "half a sentence");
  (navigator.serviceWorker as unknown as { controller: unknown }).controller = null;
  act(() => send({ type: "channel-joined" }));
}

describe("ChatArea · send on a tab waiting to reload into the encrypted channel", () => {
  it.each([
    ["zh", "這一頁要先重新載入才能送出。請先把這段內容複製起來，再按上方的「重新載入」。"],
    ["en", 'This page has to reload before it can send. Copy this text first, then press "Reload" above.'],
  ])("keeps the text in the box, sends nothing and says why (%s)", async (language, notice) => {
    localStorage.setItem("oc.language", language);
    anotherTabJoinsWhileThisOneHasADraft();
    const { I18nProvider, ChatArea } = page;
    const { container } = render(
      <I18nProvider>
        <ChatArea key={member.id} member={member} />
      </I18nProvider>,
    );
    sent.length = 0;
    const box = container.querySelector<HTMLTextAreaElement>(".chat__input")!;
    fireEvent.change(box, { target: { value: "a line I must not lose" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    expect({
      box: container.querySelector<HTMLTextAreaElement>(".chat__input")?.value,
      notice: container.querySelector(".chat__preview-error")?.textContent,
      sent,
    }).toEqual({ box: "a line I must not lose", notice, sent: [] });
  });
});

describe("ReplyCardWaitingBody · answer on a tab waiting to reload into the encrypted channel", () => {
  it("keeps the answer in the box, sends nothing and says why", async () => {
    localStorage.setItem("oc.language", "zh");
    anotherTabJoinsWhileThisOneHasADraft();
    const { I18nProvider, ReplyCardWaitingBody } = page;
    const onAnswer = vi.fn(async () => undefined);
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
    const { container } = render(
      <I18nProvider>
        <ReplyCardWaitingBody card={card} onAnswer={onAnswer} />
      </I18nProvider>,
    );
    sent.length = 0;
    const box = container.querySelector<HTMLTextAreaElement>(".chat__input")!;
    fireEvent.change(box, { target: { value: "走海運" } });
    fireEvent.click(container.querySelector<HTMLButtonElement>(".chat__send")!);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    expect({
      box: container.querySelector<HTMLTextAreaElement>(".chat__input")?.value,
      notice: container.querySelector(".chat__preview-error")?.textContent,
      answered: onAnswer.mock.calls.length,
      sent,
    }).toEqual({
      box: "走海運",
      notice: "這一頁要先重新載入才能送出。請先把這段內容複製起來，再按上方的「重新載入」。",
      answered: 0,
      sent: [],
    });
  });
});

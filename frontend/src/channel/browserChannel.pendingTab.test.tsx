// A tab the service worker does not control, while another tab of this browser
// joins the encrypted channel: from that message on, nothing carrying the
// owner's token leaves the tab directly, and what is on screen tells the
// person the one thing to do.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { fakeIndexedDb } from "../test/fakeIndexedDb";

// Mock mode would answer the connection state with its own constant: the bars
// here read the real event stream. The mocked module outlives
// vi.resetModules, so it forwards to the http module of the current test.
const current = vi.hoisted(() => ({ http: null as null | typeof import("../api/http") }));
vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  api: new Proxy({}, { get: (_target, name) => Reflect.get(current.http?.httpApi ?? {}, name) }),
}));

// The tab's module state (the worker listener, the reload flag, the stream) is
// per page load: each test starts from a fresh one.
let http: typeof import("../api/http");
let page: {
  saveChatDraftText: typeof import("../lib/chatDraftStore").saveChatDraftText;
  I18nProvider: typeof import("../i18n").I18nProvider;
  ConnectionBanner: typeof import("../components/ConnectionBanner").ConnectionBanner;
  ChannelReloadBanner: typeof import("../components/ChannelReloadBanner").ChannelReloadBanner;
};

type Sent = { via: "fetch" | "EventSource"; url: string; auth: string | null };
let sent: Sent[];
let streams: { onopen: (() => void) | null; readyState: number }[];
let worker: { postMessage: (msg: unknown, ports?: MessagePort[]) => void };
let send: (data: unknown) => void;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  sent = [];
  streams = [];
  localStorage.setItem("oc_token", "owner-token");
  vi.stubGlobal("indexedDB", fakeIndexedDb());
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : null;
      sent.push({
        via: "fetch",
        url: req ? new URL(req.url).pathname + new URL(req.url).search : String(input),
        auth: req ? req.headers.get("Authorization") : new Headers(init?.headers).get("Authorization"),
      });
      return new Response("", { status: 200 });
    }),
  );
  vi.stubGlobal(
    "EventSource",
    class {
      readyState = 0;
      onopen: (() => void) | null = null;
      constructor(url: string) {
        sent.push({ via: "EventSource", url, auth: null });
        streams.push(this);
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
    ConnectionBanner: (await import("../components/ConnectionBanner")).ConnectionBanner,
    ChannelReloadBanner: (await import("../components/ChannelReloadBanner")).ChannelReloadBanner,
  };
  await (await import("./browserChannel")).startChannelGuard();
  const onMessage = addEventListener.mock.calls.find(([type]) => type === "message")?.[1] as (e: MessageEvent) => void;
  send = (data) => onMessage(new MessageEvent("message", { data }));
});

afterEach(() => {
  http.__resetSseDownlinkForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  localStorage.clear();
});

/** The tab has its live stream open directly, and something unsent, so it
 * does not reload on its own; then the worker says another tab joined. */
async function anotherTabJoinsWhileThisOneHasADraft() {
  const unsubscribe = http.httpApi.subscribeEvents(() => undefined);
  act(() => streams[0]?.onopen?.());
  page.saveChatDraftText("m-1", "half a sentence");
  (navigator.serviceWorker as unknown as { controller: unknown }).controller = null;
  sent.length = 0;
  act(() => send({ type: "channel-joined" }));
  return unsubscribe;
}

describe("a tab the worker does not control, after another tab joined", () => {
  it("sends nothing carrying the token however long it waits, and reopens its stream once another channel-joined message arrives while the worker controls the page", async () => {
    const unsubscribe = await anotherTabJoinsWhileThisOneHasADraft();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(sent).toEqual([]);

    (navigator.serviceWorker as unknown as { controller: unknown }).controller = worker;
    send({ type: "channel-joined" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toEqual([
      { via: "fetch", url: "/api/events?token=owner-token", auth: null },
      { via: "EventSource", url: "/api/events?token=owner-token", auth: null },
    ]);
    unsubscribe();
  });

  it("asks for a reload, and the connection bar does not also say it is reconnecting on its own", async () => {
    const { I18nProvider, ConnectionBanner, ChannelReloadBanner } = page;
    const { container } = render(
      <I18nProvider>
        <ConnectionBanner />
        <ChannelReloadBanner />
      </I18nProvider>,
    );
    const unsubscribe = await anotherTabJoinsWhileThisOneHasADraft();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    const bars = [...container.querySelectorAll('[role="status"]')].map((bar) => ({
      aria: bar.getAttribute("aria-label"),
      text: bar.textContent,
    }));
    expect(bars).toEqual([
      {
        aria: "加密通道狀態",
        text: "這一頁要重新載入這個瀏覽器剛在另一個分頁加入加密通道。這一頁在重新載入前不會送出任何操作；還沒送出的內容會在重新載入時消失，請先複製起來，再按「重新載入」。重新載入",
      },
    ]);
    unsubscribe();
  });
});

describe("a tab the worker stops carrying, with something unsent", () => {
  it("closes its event stream at once, sends nothing carrying the token, does not reload, and its bar says the page's requests stopped going through the channel", async () => {
    const reload = vi.fn();
    const realLocation = window.location;
    Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
    const { I18nProvider, ConnectionBanner, ChannelReloadBanner } = page;
    const { container } = render(
      <I18nProvider>
        <ConnectionBanner />
        <ChannelReloadBanner />
      </I18nProvider>,
    );
    act(() => send({ type: "channel-joined" }));
    const unsubscribe = http.httpApi.subscribeEvents(() => undefined);
    act(() => streams[0]?.onopen?.());
    page.saveChatDraftText("m-1", "half a sentence");
    vi.stubGlobal("indexedDB", fakeIndexedDb({ browser: { keyId: "k1" } }));
    expect(streams.map((s) => s.readyState)).toEqual([2, 0]);
    await http.httpApi.getChannelStatus().catch(() => undefined);
    expect(streams.map((s) => s.readyState)).toEqual([2, 2]);
    sent.length = 0;
    void http.httpApi.getServerSettings().catch(() => undefined);
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    const bars = [...container.querySelectorAll('[role="status"]')].map((bar) => ({
      aria: bar.getAttribute("aria-label"),
      text: bar.textContent,
    }));
    expect({ sent, reloads: reload.mock.calls.length, bars }).toEqual({
      sent: [],
      reloads: 0,
      bars: [
        {
          aria: "加密通道狀態",
          text: "這一頁要重新載入這一頁的請求不再經過加密通道。這一頁在重新載入前不會送出任何操作；還沒送出的內容會在重新載入時消失，請先複製起來，再按「重新載入」。重新載入",
        },
      ],
    });
    unsubscribe();
    Object.defineProperty(window, "location", { configurable: true, value: realLocation });
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installRequestGuard } from "./requestGuard";

const NOT_SENT = "not sent: the encrypted channel's worker does not carry this page";
const real = { fetch: window.fetch, open: XMLHttpRequest.prototype.open };
let sent: ReturnType<typeof vi.fn>;
let opened: ReturnType<typeof vi.fn>;
let streams: unknown[];

function controlledBy(scriptPath: string | null) {
  const controller = scriptPath === null ? null : { scriptURL: `${window.location.origin}${scriptPath}` };
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { controller } });
}

beforeEach(() => {
  sent = vi.fn(async () => new Response("ok"));
  opened = vi.fn();
  streams = [];
  window.fetch = sent as unknown as typeof fetch;
  XMLHttpRequest.prototype.open = opened as unknown as typeof XMLHttpRequest.prototype.open;
  vi.stubGlobal(
    "EventSource",
    class {
      constructor(url: unknown) {
        streams.push(url);
      }
    },
  );
  installRequestGuard();
});

afterEach(() => {
  window.fetch = real.fetch;
  XMLHttpRequest.prototype.open = real.open;
  vi.unstubAllGlobals();
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
});

describe("API requests of a page the channel's worker does not control", () => {
  it.each([
    ["no worker", null],
    ["another site's worker on this origin", "/newsletter/sw.js"],
  ])("%s: none leaves", async (_what, script) => {
    controlledBy(script);
    await expect(window.fetch("/api/login", { method: "POST", body: "pw" })).rejects.toThrow(NOT_SENT);
    await expect(window.fetch(new Request(`${window.location.origin}/api/tasks`))).rejects.toThrow(NOT_SENT);
    expect(() => new XMLHttpRequest().open("POST", "/api/chat/attachments")).toThrow(NOT_SENT);
    new EventSource("/api/events?oc_auth=worker");
    expect({ sent: sent.mock.calls, opened: opened.mock.calls, streams }).toEqual({
      sent: [],
      opened: [],
      streams: ["data:text/event-stream,"],
    });
  });

  it("the page's own files and the station's status still load", async () => {
    controlledBy(null);
    await window.fetch("/repo/console/assets/theme.json");
    await window.fetch("https://office.example.com/api/auth/status");
    expect(sent.mock.calls.map(([url]) => url)).toEqual([
      "/repo/console/assets/theme.json",
      "https://office.example.com/api/auth/status",
    ]);
  });

  it("under the channel's worker they go to it", async () => {
    controlledBy("/sw.js?rev=1");
    await window.fetch("/api/tasks");
    new XMLHttpRequest().open("POST", "/api/chat/attachments");
    new EventSource("/api/events?oc_auth=worker");
    expect({ sent: sent.mock.calls.length, opened: opened.mock.calls, streams }).toEqual({
      sent: 1,
      opened: [["POST", "/api/chat/attachments"]],
      streams: ["/api/events?oc_auth=worker"],
    });
  });
});

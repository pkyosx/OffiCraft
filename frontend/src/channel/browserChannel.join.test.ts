import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, waitFor } from "@testing-library/react";
import { fakeIndexedDb, holdsCryptoKey, type FakeIndexedDb } from "../test/fakeIndexedDb";
import { loadWorker, type Harness } from "../test/channelWorker";

const { registerBrowserChannelKey, restartSseDownlink } = vi.hoisted(() => ({
  registerBrowserChannelKey: vi.fn(),
  restartSseDownlink: vi.fn(),
}));
vi.mock("../api", () => ({ USE_MOCK: false, api: { registerBrowserChannelKey } }));
vi.mock("../api/auth", () => ({ AUTH_LOGIN_EVENT: "oc-login", hasToken: () => true, ownerToken: () => "owner-token" }));
vi.mock("../api/http", () => ({ restartSseDownlink }));

type Tab = typeof import("./browserChannel");

let idb: FakeIndexedDb;
let sw: Harness;
let probeAnswersAsWorker: boolean;
const workerMessages = () => sw.posted.map((m) => m.type as string);

function serverKeyB64() {
  return btoa(String.fromCharCode(...new Uint8Array([48, 42])));
}

/** The page is controlled by `controller`, which is the real worker unless a test steps in between. */
function controlledBy(controller: Harness["controller"]) {
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { controller, ready: Promise.resolve({ active: controller }), addEventListener: vi.fn() },
  });
}

beforeEach(() => {
  vi.resetModules();
  registerBrowserChannelKey.mockReset().mockImplementation(async (_spki: string, label: string) => ({
    keyId: `ck-${registerBrowserChannelKey.mock.calls.length}`,
    serverPublicKey: serverKeyB64(),
    serverFingerprint: "3f9a1c7e5b2d4a6f",
    label,
  }));
  restartSseDownlink.mockReset();
  probeAnswersAsWorker = true;
  // As a Safari tab, the strictest: see test/fakeIndexedDb.ts.
  idb = fakeIndexedDb();
  idb.keysStayWithWriter = true;
  vi.stubGlobal("indexedDB", idb);
  sw = loadWorker({ stored: idb });
  controlledBy(sw.controller);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) => {
      if (!probeAnswersAsWorker) return new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } });
      if (String(url) === "/__channel/probe") return (await sw.request("/__channel/probe")) as Response;
      return new Response("the file");
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  delete (navigator as unknown as Record<string, unknown>).locks;
});

describe("joining this browser", () => {
  it("registers the key the worker made and keeps; the page never holds or posts a key, and the record names that key", async () => {
    const tab: Tab = await import("./browserChannel");
    await tab.joinThisBrowser();
    const rec = await tab.readChannelRecord();
    const kept = idb.data.get("browser-key") as { privateKey: CryptoKey; publicSpki: Uint8Array };
    const registered = registerBrowserChannelKey.mock.calls.map(([spki]) => spki);
    expect({
      record: Object.keys(rec ?? {}).sort(),
      keyId: rec?.keyId,
      serverSpki: [...(rec?.serverSpki ?? [])],
      serverFingerprint: rec?.serverFingerprint,
      keptBy: idb.writers.get("browser-key"),
      extractable: kept.privateKey.extractable,
      algorithm: kept.privateKey.algorithm.name,
      keptIsTheRecords: kept.publicSpki.join() === rec?.publicSpki.join(),
      registeredIsTheRecords: registered.join() === btoa(String.fromCharCode(...(rec?.publicSpki ?? []))),
      postedAKey: sw.posted.some(holdsCryptoKey),
      channel: (await tab.browserChannelState()).state,
    }).toEqual({
      record: ["joinedAt", "keyId", "label", "publicSpki", "serverFingerprint", "serverSpki"],
      keyId: "ck-1",
      serverSpki: [48, 42],
      serverFingerprint: "3f9a1c7e5b2d4a6f",
      keptBy: "worker",
      extractable: false,
      algorithm: "Ed25519",
      keptIsTheRecords: true,
      registeredIsTheRecords: true,
      postedAKey: false,
      channel: "active",
    });
    // toBe-style: toEqual takes any two CryptoKeys for equal.
    expect(sw.programs[0].api.load.mock.calls.map((c) => c[2] === kept.privateKey)).toEqual([true]);
  });

  it("the worker cannot keep a key: nothing is registered, nothing stored, and the state names the storage failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    idb.failPut = "browser-keys-pending";
    const tab: Tab = await import("./browserChannel");
    await tab.joinThisBrowser();
    expect({
      registered: registerBrowserChannelKey.mock.calls.length,
      stored: [...idb.data.keys()],
      state: await tab.browserChannelState(),
    }).toEqual({
      registered: 0,
      stored: [],
      state: { state: "not-joined", reason: "key-store", detail: "Error: QuotaExceededError" },
    });
  });

  it("waits for the channel's own worker: a page held by another worker registers nothing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "Date"] });
    probeAnswersAsWorker = false;
    const tab: Tab = await import("./browserChannel");
    const done = tab.joinThisBrowser();
    await vi.advanceTimersByTimeAsync(11_000);
    await done;
    expect(await tab.browserChannelState()).toEqual({
      state: "not-joined", reason: "failed", detail: "no service worker controls this page yet",
    });
    expect([...idb.data.keys()]).toEqual([]);
  });

  it("two tabs joining at once register one key between them", async () => {
    let tail: Promise<unknown> = Promise.resolve();
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: (_name: string, run: () => Promise<unknown>) => {
          const next = tail.then(run);
          tail = next.catch(() => undefined);
          return next;
        },
      },
    });
    const first: Tab = await import("./browserChannel");
    vi.resetModules();
    const second: Tab = await import("./browserChannel");
    await Promise.all([first.joinThisBrowser(), second.joinThisBrowser()]);
    expect(registerBrowserChannelKey.mock.calls.length).toBe(1);
    expect((await second.readChannelRecord())?.keyId).toBe("ck-1");
  });

  it("from the moment its record is written until the worker carries the page, a credentialed request waits", async () => {
    let releaseReload: (() => void) | undefined;
    controlledBy({
      postMessage: (msg, ports) => {
        if (msg.type === "reload-key") releaseReload = () => sw.controller.postMessage(msg, ports);
        else sw.controller.postMessage(msg, ports);
      },
    });
    const tab: Tab = await import("./browserChannel");
    const route = await import("./channelCredential");
    let routeWhenRegistering = "";
    registerBrowserChannelKey.mockImplementationOnce(async (_spki: string, label: string) => {
      routeWhenRegistering = route.credentialRoute();
      return { keyId: "ck-1", serverPublicKey: serverKeyB64(), serverFingerprint: "3f9a1c7e5b2d4a6f", label };
    });
    const done = tab.joinThisBrowser();
    await waitFor(() => expect(releaseReload).toBeDefined());
    expect(routeWhenRegistering).toBe("direct");
    expect(route.credentialRoute()).toBe("pending");
    let sent = false;
    const waiting = route.whenCredentialMaySend().then(() => (sent = true));
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toBe(false);
    releaseReload?.();
    await done;
    await waiting;
    expect(route.credentialRoute()).toBe("worker");
  });

  it("the record cannot be written: the browser has not joined, and its requests go out as before", async () => {
    idb.failPut = "browser";
    const tab: Tab = await import("./browserChannel");
    const route = await import("./channelCredential");
    await tab.joinThisBrowser();
    expect(route.credentialRoute()).toBe("direct");
    await expect(route.whenCredentialMaySend()).resolves.toBeUndefined();
    expect(await tab.readChannelRecord()).toBeNull();
  });

  it("forgetting this browser: from that moment until the reload, no credentialed request leaves the page", async () => {
    const tab: Tab = await import("./browserChannel");
    const route = await import("./channelCredential");
    await tab.joinThisBrowser();
    expect(route.credentialRoute()).toBe("worker");
    const forgetting = tab.forgetThisBrowser();
    expect(route.credentialRoute()).toBe("none");
    await forgetting;
    await expect(route.whenCredentialMaySend()).rejects.toBeInstanceOf(route.CredentialHeldError);
    expect(await tab.readChannelRecord()).toBeNull();
    expect([...idb.data.keys()]).toEqual([]);
  });

  it("hands the worker the credential once joined", async () => {
    const tab: Tab = await import("./browserChannel");
    const { authedAttachmentUrl } = await vi.importActual<typeof import("../api/http")>("../api/http");
    await tab.joinThisBrowser();
    expect(workerMessages().filter((m) => m !== "status")).toEqual(["generate-key", "commit-join", "reload-key", "ping"]);
    expect(authedAttachmentUrl("/api/docs/assets/a.png")).toBe("/api/docs/assets/a.png?oc_auth=worker");
  });
});

describe("what the worker tells this page", () => {
  async function pageListening() {
    const add = vi.mocked((navigator.serviceWorker as unknown as { addEventListener: (t: string, f: unknown) => void }).addEventListener);
    vi.stubGlobal("indexedDB", fakeIndexedDb());
    const tab: Tab = await import("./browserChannel");
    await tab.startChannelGuard();
    const onMessage = add.mock.calls.find(([type]) => type === "message")?.[1] as (e: MessageEvent) => void;
    return { tab, send: (data: unknown, ports: MessagePort[] = []) => onMessage(new MessageEvent("message", { data, ports })) };
  }

  it("another tab joined: this tab reopens its event stream through the channel", async () => {
    const { send } = await pageListening();
    send({ type: "channel-joined" });
    expect(restartSseDownlink.mock.calls.length).toBe(1);
  });

  it("the channel broke for good: the listeners hear which way", async () => {
    const { tab, send } = await pageListening();
    const heard: [string, string][] = [];
    tab.subscribeChannelBroken((reason, detail) => heard.push([reason, detail]));
    send({ type: "channel-broken", reason: "key_refused", detail: "refused" });
    send({ type: "channel-broken", reason: "server_key_mismatch", detail: "mismatch" });
    send({ type: "channel-broken", reason: "layer_failed", detail: "no wasm" });
    expect(heard).toEqual([["key-removed", "refused"], ["server-key-changed", "mismatch"], ["layer-failed", "no wasm"]]);
  });

  describe("another tab joined, on a page the worker does not control", () => {
    async function uncontrolledPage() {
      const page = await pageListening();
      (navigator.serviceWorker as unknown as { controller: unknown }).controller = null;
      const reloads: number[] = [];
      page.tab.subscribeChannelRequired(() => reloads.push(1));
      const route = await import("./channelCredential");
      return { ...page, reloads, route };
    }

    it("nothing unsent: its requests wait, its direct event stream closes, and it reloads as for a refused direct request", async () => {
      const { send, reloads, route, tab } = await uncontrolledPage();
      send({ type: "channel-joined" });
      expect({
        route: route.credentialRoute(),
        streamClosed: restartSseDownlink.mock.calls.length,
        reloads: reloads.length,
        banner: tab.reloadForChannelNeeded(),
      }).toEqual({ route: "pending", streamClosed: 1, reloads: 1, banner: false });
    });

    it("a chat draft: no reload, which would lose it; the page asks for one instead", async () => {
      const drafts = await import("../lib/chatDraftStore");
      drafts.saveChatDraftText("m-1", "half a sentence");
      const { send, reloads, route, tab } = await uncontrolledPage();
      const heard: number[] = [];
      tab.subscribeReloadForChannel(() => heard.push(1));
      send({ type: "channel-joined" });
      expect({
        route: route.credentialRoute(),
        streamClosed: restartSseDownlink.mock.calls.length,
        reloads: reloads.length,
        banner: tab.reloadForChannelNeeded(),
        heard: heard.length,
      }).toEqual({ route: "pending", streamClosed: 1, reloads: 0, banner: true, heard: 1 });
    });

    it("a text field typed into and not yet saved: no reload; the page asks for one", async () => {
      const { trackPageTextFields } = await import("../lib/unsavedInput");
      const stop = trackPageTextFields();
      const field = document.createElement("textarea");
      document.body.append(field);
      field.focus();
      field.value = "a task description half written";
      try {
        const { send, reloads, tab } = await uncontrolledPage();
        send({ type: "channel-joined" });
        expect({ reloads: reloads.length, banner: tab.reloadForChannelNeeded() }).toEqual({ reloads: 0, banner: true });
      } finally {
        stop();
        field.remove();
      }
    });

    it("registered unsaved work (a message still in the outbox, staged changes): no reload; the page asks for one", async () => {
      const { registerUnsavedWork } = await import("../lib/unsavedInput");
      const release = registerUnsavedWork(() => true);
      try {
        const { send, reloads, tab } = await uncontrolledPage();
        send({ type: "channel-joined" });
        expect({ reloads: reloads.length, banner: tab.reloadForChannelNeeded() }).toEqual({ reloads: 0, banner: true });
      } finally {
        release();
      }
    });

    it("a write still in flight: reloads once it is answered", async () => {
      const { trackWriteInFlight } = await import("../api/client");
      const answered = trackWriteInFlight();
      const { send, reloads } = await uncontrolledPage();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      send({ type: "channel-joined" });
      await vi.advanceTimersByTimeAsync(3000);
      expect(reloads.length).toBe(0);
      answered();
      await vi.advanceTimersByTimeAsync(1000);
      expect(reloads.length).toBe(1);
    });
  });

  it("the page that replaces the console stays as it is when another tab joins", async () => {
    const { send, tab } = await pageListening();
    const route = await import("./channelCredential");
    const reloads: number[] = [];
    tab.subscribeChannelRequired(() => reloads.push(1));
    route.setCredentialRoute("none");
    send({ type: "channel-joined" });
    (navigator.serviceWorker as unknown as { controller: unknown }).controller = null;
    send({ type: "channel-joined" });
    expect({ route: route.credentialRoute(), restarts: restartSseDownlink.mock.calls.length, reloads: reloads.length }).toEqual({
      route: "none", restarts: 0, reloads: 0,
    });
  });

  it("a restarted worker asks for the credential and gets it", async () => {
    const { send } = await pageListening();
    const ch = new MessageChannel();
    const got = new Promise((resolve) => (ch.port1.onmessage = (e) => resolve(e.data)));
    send({ type: "credential-request" }, [ch.port2]);
    expect(await got).toEqual({ credential: "owner-token" });
    ch.port1.close();
  });
});

describe("a click on a download link while the worker carries this page", () => {
  const FILE = "/api/chat/attachment/at-1?oc_auth=worker";
  let saved: { href: string | null; download: string }[];
  let leftToBrowser: boolean[];
  let tab: Tab | undefined;
  const noteDefault = (e: Event) => {
    leftToBrowser.push(!e.defaultPrevented);
    e.preventDefault(); // jsdom cannot navigate
  };

  beforeEach(() => {
    saved = [];
    leftToBrowser = [];
    Object.assign(URL, { createObjectURL: () => "blob:station/file-1", revokeObjectURL: () => undefined });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved.push({ href: this.getAttribute("href"), download: this.download });
    });
    document.addEventListener("click", noteDefault);
  });
  afterEach(async () => {
    // installAutoJoin starts a join nobody awaits; its answer must not arrive
    // after the simulated browser is gone.
    await tab?.joinThisBrowser();
    document.removeEventListener("click", noteDefault);
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  async function clickDownload(modifiers: Record<string, boolean>) {
    tab = await import("./browserChannel");
    tab.installAutoJoin();
    const a = document.createElement("a");
    a.href = FILE;
    a.download = "report.pdf";
    document.body.append(a);
    fireEvent.click(a, modifiers);
    return () => vi.mocked(fetch).mock.calls.map(([u]) => String(u)).filter((u) => u === FILE);
  }

  it.each([
    ["a plain click", {}],
    ["Alt+click, Chromium's download-link gesture", { altKey: true }],
  ])("%s fetches the file through the worker and saves it from memory", async (_gesture, modifiers) => {
    const fetched = await clickDownload(modifiers);
    await waitFor(() => expect(saved.length).toBe(1));
    expect({ leftToBrowser, fetched: fetched(), saved }).toEqual({
      leftToBrowser: [false],
      fetched: [FILE],
      saved: [{ href: "blob:station/file-1", download: "report.pdf" }],
    });
  });

  it.each([
    ["Ctrl+click", { ctrlKey: true }],
    ["Cmd+click", { metaKey: true }],
    ["Shift+click", { shiftKey: true }],
  ])("%s is left to the browser, which opens a tab the worker serves", async (_gesture, modifiers) => {
    const fetched = await clickDownload(modifiers);
    expect({ leftToBrowser, fetched: fetched(), saved }).toEqual({ leftToBrowser: [true], fetched: [], saved: [] });
  });
});

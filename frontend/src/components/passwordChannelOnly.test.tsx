// A sign-in or first-run page loaded before enforce mode turned on still shows
// its form. A password typed there must not go out on the direct connection:
// the page reloads instead, and the guard decides again.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { zh } from "../i18n/locales/zh";
import { ApiError } from "../api/errors";
import { codeForStatus } from "../api/errorCodes";
import { setCredentialRoute } from "../channel/channelCredential";
import { stubChannelBrowser, stubDevice, unstubChannelBrowser, unstubDevice, USER_AGENTS } from "../test/channelBrowser";
import type { FakeIndexedDb } from "../test/fakeIndexedDb";

const api = vi.hoisted(() => ({
  activate: vi.fn(),
  getAuthStatus: vi.fn(),
}));
vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  USE_MOCK: false,
  // A sign-in makes the display providers read the station; they never answer here.
  api: new Proxy(api, {
    get: (t, k: string) =>
      k in t
        ? t[k as keyof typeof t]
        : k.startsWith("subscribe")
          ? () => () => undefined
          : () => new Promise(() => undefined),
  }),
}));

const { LoginPage } = await import("./LoginPage");
const { FirstRunPage } = await import("./FirstRunPage");
const { AuthGate } = await import("../AuthGate");

type Shell = "channel-only" | "not-channel-only" | "unreadable";
let shell: Shell;
let sent: string[];
let reload: ReturnType<typeof vi.fn>;
const realLocation = window.location;

beforeEach(() => {
  stubChannelBrowser();
  sent = [];
  shell = "not-channel-only";
  api.activate.mockReset().mockResolvedValue(undefined);
  api.getAuthStatus.mockReset();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      sent.push(input);
      if (input === "/") {
        if (shell === "unreadable") throw new TypeError("network error");
        const mark = shell === "channel-only" ? "1" : "0";
        return new Response(`<html><head><meta name="oc-channel-only" content="${mark}" /></head></html>`, {
          headers: { "Content-Type": "text/html" },
        });
      }
      return new Response(JSON.stringify({ token: "minted" }), { headers: { "Content-Type": "application/json" } });
    }),
  );
  reload = vi.fn();
  Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
  document.head.querySelector('meta[name="oc-channel-only"]')?.remove();
  setCredentialRoute("direct");
  vi.unstubAllGlobals();
  unstubChannelBrowser();
  unstubDevice();
  localStorage.clear();
});

async function signIn() {
  const utils = render(
    <I18nProvider>
      <LoginPage onSuccess={() => undefined} />
    </I18nProvider>,
  );
  fireEvent.change(utils.getByPlaceholderText(zh.login.passwordPlaceholder), { target: { value: "the-password" } });
  fireEvent.click(utils.getByRole("button", { name: zh.login.submit }));
}

function fillFirstRun(utils: ReturnType<typeof render>) {
  fireEvent.click(utils.getByRole("button", { name: "繁體中文" }));
  fireEvent.change(utils.getByLabelText(zh.firstRun.claimPlaceholder), { target: { value: "claim-code" } });
  fireEvent.change(utils.getByLabelText(zh.firstRun.passwordPlaceholder), { target: { value: "the-password" } });
  fireEvent.change(utils.getByLabelText(zh.firstRun.confirmPlaceholder), { target: { value: "the-password" } });
  fireEvent.click(utils.getByRole("button", { name: zh.firstRun.submit }));
}

async function activate() {
  fillFirstRun(
    render(
      <I18nProvider>
        <FirstRunPage onSuccess={() => undefined} onGotoLogin={() => undefined} />
      </I18nProvider>,
    ),
  );
}

describe("the sign-in form", () => {
  it("the station now takes only the channel: no password is sent, the page reloads", async () => {
    shell = "channel-only";
    await signIn();
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(sent).toEqual(["/"]);
  });

  it("the page's own mark already says channel-only: reloads without asking the station", async () => {
    document.head.insertAdjacentHTML("beforeend", '<meta name="oc-channel-only" content="1" />');
    await signIn();
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(sent).toEqual([]);
  });

  it.each<Shell>(["not-channel-only", "unreadable"])("station shell %s: signs in as before", async (s) => {
    shell = s;
    await signIn();
    await waitFor(() => expect(sent).toEqual(["/", "/api/login"]));
    expect(localStorage.getItem("oc_token")).toBe("minted");
    expect(reload).not.toHaveBeenCalled();
  });

  it.each<Shell>(["channel-only", "not-channel-only", "unreadable"])(
    "a page waiting to reload into the channel another tab joined, station shell %s: no password is sent, the page reloads",
    async (s) => {
      setCredentialRoute("pending");
      shell = s;
      await signIn();
      await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
      expect(sent).toEqual([]);
    },
  );

  it("a joined browser's page goes through the worker: no check, signs in", async () => {
    setCredentialRoute("worker");
    shell = "channel-only";
    await signIn();
    await waitFor(() => expect(sent).toEqual(["/api/login"]));
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("the passkey sign-in", () => {
  async function pressPasskey() {
    const getAssertion = vi.fn();
    vi.stubGlobal(
      "PublicKeyCredential",
      Object.assign(function PublicKeyCredential() {}, {
        parseCreationOptionsFromJSON: vi.fn(),
        parseRequestOptionsFromJSON: vi.fn((json: unknown) => json),
      }),
    );
    Object.defineProperty(navigator, "credentials", { configurable: true, value: { create: vi.fn(), get: getAssertion } });
    const utils = render(
      <I18nProvider>
        <LoginPage onSuccess={() => undefined} passkeyLoginAvailable />
      </I18nProvider>,
    );
    fireEvent.click(utils.getByRole("button", { name: "用通行密鑰登入" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    const seen = { sent, assertions: getAssertion.mock.calls.length, token: localStorage.getItem("oc_token") };
    Reflect.deleteProperty(navigator, "credentials");
    return seen;
  }

  it.each<Shell>(["channel-only", "not-channel-only", "unreadable"])(
    "a page waiting to reload into the channel another tab joined, station shell %s: nothing is sent, no token is kept, the page reloads",
    async (s) => {
      setCredentialRoute("pending");
      shell = s;
      expect(await pressPasskey()).toEqual({ sent: [], assertions: 0, token: null });
    },
  );

  it("a browser that has not joined, on a station that now takes only the channel: only the shell is read, the page reloads", async () => {
    shell = "channel-only";
    expect(await pressPasskey()).toEqual({ sent: ["/"], assertions: 0, token: null });
  });
});

describe("the first-run form", () => {
  it("the station now takes only the channel: the claim and password are not sent, the page reloads", async () => {
    shell = "channel-only";
    await activate();
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(api.activate).not.toHaveBeenCalled();
  });

  it.each<Shell>(["not-channel-only", "unreadable"])("station shell %s: activates as before", async (s) => {
    shell = s;
    await activate();
    await waitFor(() => expect(api.activate).toHaveBeenCalledWith("claim-code", "the-password", "zh"));
    expect(reload).not.toHaveBeenCalled();
  });

  it("\"go to sign-in\" after a password was already set reloads instead of showing the sign-in form", async () => {
    api.getAuthStatus.mockResolvedValue({ passwordSet: false, displayLanguage: "", mfaRequired: false, passkeyLoginAvailable: false, passwordJoinDisabled: false });
    api.activate.mockRejectedValue(new ApiError("http 409 for POST /api/auth/activate", 409, codeForStatus(409), ""));
    const utils = render(
      <I18nProvider>
        <AuthGate />
      </I18nProvider>,
    );
    await waitFor(() => expect(utils.getByRole("button", { name: "繁體中文" })).toBeTruthy());
    fillFirstRun(utils);
    fireEvent.click(await utils.findByRole("button", { name: zh.firstRun.gotoLogin }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(utils.queryByPlaceholderText(zh.login.passwordPlaceholder)).toBeNull();
  });
});

describe("a browser that cannot use the encrypted channel", () => {
  function wallOf(utils: ReturnType<typeof render>) {
    const card = utils.container.querySelector(".login__card")!;
    return {
      text: Array.from(card.children, (el) => el.textContent),
      fields: card.querySelectorAll("input").length,
      buttons: Array.from(card.querySelectorAll("button"), (b) => b.textContent),
    };
  }

  function renderGate() {
    return render(
      <I18nProvider>
        <AuthGate />
      </I18nProvider>,
    );
  }

  function station(over: { passwordSet?: boolean; passwordJoinDisabled?: boolean } = {}) {
    api.getAuthStatus.mockResolvedValue({
      passwordSet: true,
      displayLanguage: "",
      mfaRequired: false,
      passkeyLoginAvailable: true,
      passwordJoinDisabled: false,
      ...over,
    });
  }

  it.each<[string, () => void]>([
    ["no service worker", () => unstubChannelBrowser()],
    ["no Ed25519 keys", () => {
      vi.spyOn(crypto.subtle, "generateKey").mockRejectedValue(new DOMException("Unrecognized name.", "NotSupportedError"));
    }],
  ])("%s: the sign-in wall says so and offers no way to sign in, by password or passkey", async (_case, browser) => {
    browser();
    vi.stubGlobal(
      "PublicKeyCredential",
      Object.assign(function PublicKeyCredential() {}, {
        parseCreationOptionsFromJSON: vi.fn(),
        parseRequestOptionsFromJSON: vi.fn(),
      }),
    );
    const getAssertion = vi.fn();
    Object.defineProperty(navigator, "credentials", { configurable: true, value: { create: vi.fn(), get: getAssertion } });
    station();
    const utils = renderGate();
    await waitFor(() => utils.getByTestId("channel-unsupported"));
    Reflect.deleteProperty(navigator, "credentials");
    expect(getAssertion).not.toHaveBeenCalled();
    expect(wallOf(utils)).toEqual({
      text: ["", "這個瀏覽器不能使用加密通道，請改用其他瀏覽器。"],
      fields: 0,
      buttons: [],
    });
    expect(sent).toEqual([]);
  });

  it("a key it cannot store: the same sentence and the private-window hint, in English too", async () => {
    stubChannelBrowser().refuseKeys = true;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    localStorage.setItem("oc.language", "en");
    station();
    const utils = renderGate();
    await waitFor(() => utils.getByTestId("channel-unsupported"));
    expect(wallOf(utils)).toEqual({
      text: [
        "",
        "This browser can't use the encrypted channel. Use another browser.",
        "Private browsing windows often can't store the key.",
      ],
      fields: 0,
      buttons: [],
    });
  });

  it("on an iPhone, in English: the sentence says to add OffiCraft to the Home Screen", async () => {
    stubDevice(USER_AGENTS.iPhone, 5);
    unstubChannelBrowser();
    localStorage.setItem("oc.language", "en");
    station();
    const utils = renderGate();
    await waitFor(() => utils.getByTestId("channel-unsupported"));
    expect(wallOf(utils)).toEqual({
      text: ["", "This browser can't use the encrypted channel. Add OffiCraft to your Home Screen and open it from there."],
      fields: 0,
      buttons: [],
    });
  });

  it("first run on an iPad: the Home Screen sentence and no way to activate", async () => {
    stubDevice(USER_AGENTS.iPad, 5);
    unstubChannelBrowser();
    station({ passwordSet: false });
    const utils = renderGate();
    fireEvent.click(await utils.findByRole("button", { name: "繁體中文" }));
    expect(wallOf(utils)).toEqual({
      text: ["", "這個瀏覽器不能使用加密通道。請把 OffiCraft 加到主畫面，再從主畫面打開。", "改用其他語言"],
      fields: 0,
      buttons: ["改用其他語言"],
    });
    expect(api.activate).not.toHaveBeenCalled();
  });

  it("first run: after the language choice, the same sentence and no way to activate", async () => {
    unstubChannelBrowser();
    station({ passwordSet: false });
    const utils = renderGate();
    fireEvent.click(await utils.findByRole("button", { name: "繁體中文" }));
    expect(wallOf(utils)).toEqual({
      text: ["", "這個瀏覽器不能使用加密通道，請改用其他瀏覽器。", "改用其他語言"],
      fields: 0,
      buttons: ["改用其他語言"],
    });
    expect(api.activate).not.toHaveBeenCalled();
  });

  it("a one-time sign-in link is not redeemed", async () => {
    unstubChannelBrowser();
    Object.defineProperty(window, "location", { configurable: true, value: realLocation });
    history.replaceState(null, "", "/?login=link-code");
    try {
      station();
      const utils = renderGate();
      await waitFor(() => utils.getByTestId("channel-unsupported"));
      expect(sent).toEqual([]);
      expect(localStorage.getItem("oc_token")).toBeNull();
    } finally {
      history.replaceState(null, "", "/");
    }
  });

  it("the station's status cannot be read: the same sentence, as on a station with the channel", async () => {
    unstubChannelBrowser();
    api.getAuthStatus.mockRejectedValue(new TypeError("network error"));
    const utils = renderGate();
    await waitFor(() => utils.getByTestId("channel-unsupported"));
    expect(wallOf(utils)).toEqual({
      text: ["", "這個瀏覽器不能使用加密通道，請改用其他瀏覽器。"],
      fields: 0,
      buttons: [],
    });
  });

  it("a station without the encrypted channel: the sign-in works as before", async () => {
    unstubChannelBrowser();
    station({ passwordJoinDisabled: true });
    const utils = renderGate();
    fireEvent.change(await utils.findByPlaceholderText(zh.login.passwordPlaceholder), { target: { value: "the-password" } });
    fireEvent.click(utils.getByRole("button", { name: zh.login.submit }));
    await waitFor(() => expect(sent).toEqual(["/", "/api/login"]));
    expect(localStorage.getItem("oc_token")).toBe("minted");
  });

  it.each<[string, (idb: FakeIndexedDb) => void]>([
    ["nothing goes wrong", () => undefined],
    ["its storage fails once", (idb) => (idb.failNthOpen = 1)],
    ["its storage fails every time", (idb) => (idb.failOpen = true)],
  ])("a browser that can use the channel, %s: the sign-in works as before", async (_case, storage) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    storage(stubChannelBrowser());
    station();
    const utils = renderGate();
    fireEvent.change(await utils.findByPlaceholderText(zh.login.passwordPlaceholder), { target: { value: "the-password" } });
    fireEvent.click(utils.getByRole("button", { name: zh.login.submit }));
    await waitFor(() => expect(sent).toEqual(["/", "/api/login"]));
  });

  it("its storage never answers: the sign-in form after 3 seconds, and the sign-in works", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    stubChannelBrowser().hangOpen = true;
    station();
    const utils = renderGate();
    await vi.advanceTimersByTimeAsync(2999);
    expect(utils.container.textContent).toBe("");
    await vi.advanceTimersByTimeAsync(1);
    vi.useRealTimers();
    fireEvent.change(await utils.findByPlaceholderText(zh.login.passwordPlaceholder), { target: { value: "the-password" } });
    fireEvent.click(utils.getByRole("button", { name: zh.login.submit }));
    await waitFor(() => expect(sent).toEqual(["/", "/api/login"]));
  });
});

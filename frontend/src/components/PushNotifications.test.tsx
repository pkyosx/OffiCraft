import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PushChoices } from "../api/adapter";

const server = vi.hoisted(() => ({
  email: "owner@example.com",
  getPushPublicKey: vi.fn(async () => "AAAA"),
  savePushSubscription: vi.fn(),
  removePushSubscription: vi.fn(),
}));
vi.mock("../api", () => ({ USE_MOCK: true, api: server }));
vi.mock("../channel/browserChannel", () => ({
  registerServiceWorker: async () => ({
    pushManager: { getSubscription: async () => browser.subscription, subscribe: browser.subscribe },
  }),
}));
vi.mock("../hooks/sharedServerSettings", () => ({
  loadServerSettings: async () => ({ pushContactEmail: server.email }),
  refreshServerSettings: async () => ({ pushContactEmail: server.email }),
}));

import { PushNotifications } from "./PushNotifications";
import { I18nProvider } from "../i18n";

const SUBSCRIPTION = {
  endpoint: "https://push.example.com/one",
  expirationTime: null,
  getKey: () => new ArrayBuffer(3),
  unsubscribe: vi.fn(async () => {
    browser.subscription = null;
    return true;
  }),
};
const SENT = {
  endpoint: "https://push.example.com/one",
  expirationTime: null,
  keys: { p256dh: "AAAA", auth: "AAAA" },
};

const browser = {
  subscription: null as typeof SUBSCRIPTION | null,
  subscribe: vi.fn(async () => (browser.subscription = SUBSCRIPTION)),
};
let permission: NotificationPermission;
const requestPermission = vi.fn(async () => permission);
/** The station's row for this browser; null = none. */
let stored: PushChoices | null;

beforeEach(() => {
  vi.clearAllMocks();
  server.email = "owner@example.com";
  stored = null;
  server.savePushSubscription.mockImplementation(async (_sub: unknown, choices?: Partial<PushChoices>) => {
    stored = { ...(stored ?? { replyCards: true, messages: false }), ...choices };
    return stored;
  });
  server.removePushSubscription.mockImplementation(async () => {
    stored = null;
  });
  browser.subscription = null;
  permission = "granted";
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: {} });
  vi.stubGlobal("PushManager", function PushManager() {});
  vi.stubGlobal("Notification", {
    get permission() {
      return permission;
    },
    requestPermission,
  });
});

afterEach(() => {
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  vi.unstubAllGlobals();
});

async function mountBell() {
  await act(async () => {
    render(
      <I18nProvider>
        <PushNotifications />
      </I18nProvider>,
    );
  });
}

/** A device the station already notifies, with its choices box open. */
async function openChoices(choices: PushChoices) {
  browser.subscription = SUBSCRIPTION;
  stored = choices;
  await mountBell();
  await click(screen.getByRole("button", { name: "這台裝置的通知" }));
}

async function click(el: HTMLElement) {
  await act(async () => {
    fireEvent.click(el);
  });
}

function shown(): PushChoices {
  return {
    replyCards: screen.getByRole("switch", { name: "請示卡" }).getAttribute("aria-checked") === "true",
    messages: screen.getByRole("switch", { name: "訊息" }).getAttribute("aria-checked") === "true",
  };
}

const bellIsOn = () =>
  document.querySelector(".push-notifications > .icon-btn")!.classList.contains("icon-btn--active");

describe("PushNotifications", () => {
  it("the first tap asks the browser, subscribes, then opens the choices the station gave this device", async () => {
    await mountBell();
    expect(bellIsOn()).toBe(false);
    await click(screen.getByRole("button", { name: "開啟通知" }));

    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(server.savePushSubscription.mock.calls).toEqual([[SENT, undefined]]);
    expect(screen.getByRole("dialog", { name: "這台裝置的通知" })).toBeTruthy();
    expect(shown()).toEqual({ replyCards: true, messages: false });
    expect(bellIsOn()).toBe(true);
  });

  it("a first tap the owner answers with no opens nothing and hides the bell", async () => {
    await mountBell();
    permission = "denied";
    await click(screen.getByRole("button", { name: "開啟通知" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("without a notification email the first tap says so and does not ask the browser", async () => {
    server.email = "";
    await mountBell();
    await click(screen.getByRole("button", { name: "開啟通知" }));
    expect(screen.getByRole("alert").textContent).toBe("請先在個人選單的「通知信箱」填入通知信箱。");
    expect(requestPermission).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a page load sends the subscription again without choices and shows the stored ones", async () => {
    await openChoices({ replyCards: false, messages: true });
    expect(server.savePushSubscription.mock.calls).toEqual([[SENT]]);
    expect(shown()).toEqual({ replyCards: false, messages: true });
  });

  it("a switch saves its choice for this device", async () => {
    await openChoices({ replyCards: true, messages: false });
    await click(screen.getByRole("switch", { name: "訊息" }));
    expect(stored).toEqual({ replyCards: true, messages: true });
    expect(shown()).toEqual({ replyCards: true, messages: true });
  });

  it("a switch keeps what another tab of this browser chose for the other one", async () => {
    await openChoices({ replyCards: true, messages: false });
    stored = { replyCards: true, messages: true };
    await click(screen.getByRole("switch", { name: "請示卡" }));
    expect(stored).toEqual({ replyCards: false, messages: true });
    expect(shown()).toEqual({ replyCards: false, messages: true });
    expect(SUBSCRIPTION.unsubscribe).not.toHaveBeenCalled();
  });

  it("turning both off removes the subscription, and turning one on again subscribes with just that one", async () => {
    await openChoices({ replyCards: true, messages: false });
    await click(screen.getByRole("switch", { name: "請示卡" }));
    expect(server.removePushSubscription.mock.calls).toEqual([["https://push.example.com/one"]]);
    expect(SUBSCRIPTION.unsubscribe).toHaveBeenCalledTimes(1);
    expect(shown()).toEqual({ replyCards: false, messages: false });
    expect(bellIsOn()).toBe(false);

    await click(screen.getByRole("switch", { name: "訊息" }));
    expect(browser.subscribe).toHaveBeenCalledTimes(1);
    expect(stored).toEqual({ replyCards: false, messages: true });
    expect(shown()).toEqual({ replyCards: false, messages: true });
    expect(bellIsOn()).toBe(true);
  });

  it("a choice that could not be saved stays as it was and says so", async () => {
    await openChoices({ replyCards: true, messages: false });
    server.savePushSubscription.mockRejectedValueOnce(new Error("offline"));
    await click(screen.getByRole("switch", { name: "訊息" }));
    expect(shown()).toEqual({ replyCards: true, messages: false });
    expect(screen.getByRole("alert").textContent).toBe("通知設定失敗，請稍後再試。");
  });

  it.each([
    ["the station", () => server.removePushSubscription.mockRejectedValueOnce(new Error("offline"))],
    ["the browser", () => SUBSCRIPTION.unsubscribe.mockRejectedValueOnce(new Error("refused"))],
  ])("with both off, a subscription %s could not remove stays off and says so", async (_name, fail) => {
    await openChoices({ replyCards: true, messages: false });
    fail();
    await click(screen.getByRole("switch", { name: "請示卡" }));
    expect(shown()).toEqual({ replyCards: false, messages: false });
    expect(stored).toEqual({ replyCards: false, messages: false });
    expect(bellIsOn()).toBe(false);
    expect(screen.getByRole("alert").textContent).toBe("通知設定失敗，請稍後再試。");
  });

  it("after another tab of this browser turned both off, a switch turns on just itself", async () => {
    await openChoices({ replyCards: true, messages: false });
    browser.subscription = null;
    stored = null;
    await click(screen.getByRole("switch", { name: "訊息" }));
    expect(stored).toEqual({ replyCards: false, messages: true });
    expect(shown()).toEqual({ replyCards: false, messages: true });
  });

  it.each([
    ["a press outside", () => fireEvent.mouseDown(document.body)],
    ["Escape", () => fireEvent.keyDown(window, { key: "Escape" })],
    ["the bell", () => fireEvent.click(screen.getByRole("button", { name: "這台裝置的通知" }))],
  ])("%s closes the choices", async (_name, press) => {
    await openChoices({ replyCards: true, messages: false });
    await act(async () => {
      press();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

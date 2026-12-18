// The URL the page registers the service worker at. The CDN in front of a
// station caches /sw.js for hours whatever the server says, so the URL has to
// change whenever the worker's files do, and every register() in the page has
// to use it (a register() at another URL flips the registration to that URL).
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api", () => ({ USE_MOCK: true, api: {} }));
vi.mock("../hooks/sharedServerSettings", () => ({
  loadServerSettings: async () => ({ pushContactEmail: "" }),
  refreshServerSettings: async () => ({ pushContactEmail: "" }),
}));

import { registerServiceWorker, startChannelGuard, SW_URL } from "./browserChannel";
import { PushNotifications } from "../components/PushNotifications";
import { I18nProvider } from "../i18n";

let register: ReturnType<typeof vi.fn>;

beforeEach(() => {
  register = vi.fn(async () => ({ pushManager: { getSubscription: async () => null } }));
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { register, controller: null, addEventListener: vi.fn() },
  });
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("PushManager", function PushManager() {});
  vi.stubGlobal("Notification", { permission: "default" });
});

afterEach(() => {
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  vi.unstubAllGlobals();
});

function renderBell() {
  return render(
    <I18nProvider>
      <PushNotifications />
    </I18nProvider>,
  );
}

describe("service worker URL", () => {
  // __OC_SW_REV__ is the hash of this build's worker files; that the config
  // defines it from them is pinned in public-asset-version.test.ts.
  it("carries the revision of the worker files this build ships", () => {
    expect(__OC_SW_REV__).toMatch(/^[0-9a-f]{16}$/);
    expect(SW_URL).toBe(`/sw.js?rev=${__OC_SW_REV__}`);
  });

  it("the channel guard and the push bell register the same URL", async () => {
    await startChannelGuard();
    // A second page (fresh container): the bell registers on its own there.
    const bell = vi.fn(async () => ({ pushManager: { getSubscription: async () => null } }));
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { register: bell, controller: null, addEventListener: vi.fn() },
    });
    await act(async () => {
      renderBell();
    });
    expect(register).toHaveBeenCalledTimes(1);
    expect(bell).toHaveBeenCalledTimes(1);
    expect(register.mock.calls[0]).toEqual([SW_URL, { updateViaCache: "none" }]);
    expect(bell.mock.calls[0]).toEqual([SW_URL, { updateViaCache: "none" }]);
  });

  it("a page registers once, however often the bell mounts again", async () => {
    await startChannelGuard();
    for (let i = 0; i < 3; i++) {
      let view: ReturnType<typeof renderBell> | undefined;
      await act(async () => {
        view = renderBell();
      });
      view?.unmount();
    }
    expect(register).toHaveBeenCalledTimes(1);
  });

  it("a failed registration is tried again by the next caller", async () => {
    register.mockRejectedValueOnce(new Error("blocked"));
    await expect(registerServiceWorker()).rejects.toThrow("blocked");
    await registerServiceWorker();
    expect(register).toHaveBeenCalledTimes(2);
  });
});

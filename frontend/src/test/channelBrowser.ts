import { vi } from "vitest";
import { fakeIndexedDb, type FakeIndexedDb } from "./fakeIndexedDb";

/** This browser gets a service worker and an IndexedDB, so it can use the
 * encrypted channel unless the returned store's `refuseKeys` is set. jsdom
 * alone has neither, which reads as a browser that cannot. */
export function stubChannelBrowser(): FakeIndexedDb {
  const idb = fakeIndexedDb();
  vi.stubGlobal("indexedDB", idb);
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      register: vi.fn().mockResolvedValue({}),
      controller: null,
      ready: new Promise(() => undefined),
      addEventListener: vi.fn(),
    },
  });
  return idb;
}

/** Undoes stubChannelBrowser; call after vi.unstubAllGlobals or with it. */
export function unstubChannelBrowser(): void {
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
}

export const USER_AGENTS = {
  iPhone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iPad: "Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  android:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
};

/** This browser reports the user agent and touch points given; an iPad asking
 * for desktop sites reports the Mac's user agent with 5 touch points. */
export function stubDevice(userAgent: string, maxTouchPoints: number): void {
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: userAgent });
  Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: maxTouchPoints });
}

/** Undoes stubDevice. */
export function unstubDevice(): void {
  delete (navigator as unknown as Record<string, unknown>).userAgent;
  delete (navigator as unknown as Record<string, unknown>).maxTouchPoints;
}

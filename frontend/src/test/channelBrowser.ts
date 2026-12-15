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

import { afterEach } from "vitest";

const original = window.location;

/** What this browser stores for the addresses that are not open now. */
let storedElsewhere = new Map<string, [string, string][]>();
let openOrigin = original.origin;

function storageOf(origin: string): void {
  if (origin === openOrigin) return;
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!);
  storedElsewhere.set(
    openOrigin,
    keys.map((key) => [key, localStorage.getItem(key)!]),
  );
  localStorage.clear();
  for (const [key, value] of storedElsewhere.get(origin) ?? []) localStorage.setItem(key, value);
  openOrigin = origin;
}

/** Makes the page look opened on `origin` until the test ends, with the
 * localStorage a browser keeps for that origin alone; everything else about the
 * address stays live. */
export function openStationOn(origin: string): void {
  storageOf(origin);
  const { protocol, host } = new URL(origin);
  const own: Record<string, string> = { protocol, host, origin };
  Object.defineProperty(window, "location", {
    configurable: true,
    value: new Proxy(original, {
      get: (target, key) => {
        if (typeof key === "string" && key in own) return own[key];
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
      set: (target, key, value) => Reflect.set(target, key, value, target),
    }),
  });
}

afterEach(() => {
  storageOf(original.origin);
  storedElsewhere = new Map();
  Object.defineProperty(window, "location", { configurable: true, value: original });
});

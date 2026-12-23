import { afterEach } from "vitest";

const original = window.location;

/** Makes the page look opened on `origin` until the test ends; everything else
 * about the address stays live. */
export function openStationOn(origin: string): void {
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
  Object.defineProperty(window, "location", { configurable: true, value: original });
});

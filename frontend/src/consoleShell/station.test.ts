import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => vi.stubGlobal("__OC_CONSOLE_SHELL__", true));

import { TOKEN_KEY } from "../api/auth";
import { credentialRoute, setCredentialRoute } from "../channel/channelCredential";
import { fakeIndexedDb, type FakeIndexedDb } from "../test/fakeIndexedDb";
import {
  chooseStation,
  currentStation,
  leaveStation,
  loadStation,
  parseStationAddress,
  stationProblem,
  stationPublicOrigin,
} from "./station";

const STATION = "https://office.example.com";
let idb: FakeIndexedDb;
let toWorker: unknown[];

beforeEach(() => {
  idb = fakeIndexedDb();
  vi.stubGlobal("indexedDB", idb);
  toWorker = [];
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      getRegistration: async () => ({
        active: {
          postMessage: (msg: unknown, ports: MessagePort[]) => {
            toWorker.push({ msg, stationThen: idb.data.get("station") });
            ports[0].postMessage({ ok: true });
          },
        },
      }),
    },
  });
  localStorage.clear();
});

afterEach(() => {
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
});

describe("parseStationAddress", () => {
  it.each([
    ["office.example.com", STATION],
    ["  https://office.example.com  ", STATION],
    ["HTTPS://Office.Example.com/", STATION],
    ["https://office.example.com/#office/chat/m-1", STATION],
    ["office.example.com/some/path?x=1", STATION],
    ["https://office.example.com:443", STATION],
    ["office.example.com.", STATION],
    ["office.example.com:8443", "https://office.example.com:8443"],
    ["http://127.0.0.1:7755/", "http://127.0.0.1:7755"],
    ["http://localhost:7755", "http://localhost:7755"],
  ])("%s is the station %s", (typed, origin) => {
    expect(parseStationAddress(typed)).toEqual({ origin });
  });

  it.each([
    ["", "format"],
    ["https://", "format"],
    ["not an address", "format"],
    ["https://user:pass@office.example.com", "format"],
    ["ftp://office.example.com", "format"],
    ["javascript:alert(1)", "format"],
    ["http://office.example.com", "http"],
    ["http://127.0.0.1.evil.example", "http"],
    ["http://192.168.1.5:7755", "http"],
  ])("%s is refused (%s)", (typed, problem) => {
    expect(parseStationAddress(typed)).toEqual({ problem });
  });
});

describe("stationProblem", () => {
  const ready = { password_set: true, password_join_available: true };
  const json = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status });

  it.each([
    ["a station that can be joined", json(ready), null],
    ["a refused read or a dead connection", () => Promise.reject(new TypeError("Failed to fetch")), "unreachable"],
    ["a gateway error", async () => new Response("bad gateway", { status: 502 }), "unreachable"],
    ["a web page", async () => new Response("<!doctype html>"), "not-officraft"],
    ["other JSON", json({ hello: "world" }), "not-officraft"],
    ["JSON null", json(null), "not-officraft"],
    ["not found", json({ error: {} }, 404), "not-officraft"],
    ["no password record", json({ password_set: true }), "no-password-join"],
    ["password joining disabled", json({ ...ready, password_join_disabled: true }), "no-password-join"],
  ] as const)("%s", async (_what, answer, problem) => {
    const fetched = vi.fn(answer as (...a: unknown[]) => Promise<Response>);
    vi.stubGlobal("fetch", fetched);
    expect(await stationProblem(STATION)).toBe(problem);
    expect(fetched.mock.calls).toEqual([
      [
        `${STATION}/api/auth/status`,
        { cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal: expect.any(AbortSignal) },
      ],
    ]);
  });
});

describe("changing the station", () => {
  function joinedOldStation() {
    for (const [k, v] of Object.entries({ station: STATION, browser: "record", "browser-key": "key", "browser-keys-pending": "keys" })) {
      idb.data.set(k, v);
    }
    localStorage.setItem(TOKEN_KEY, "owner-token");
    localStorage.setItem("newsletter.draft", "another site's");
    setCredentialRoute("worker");
  }
  const kept = () => ({
    db: Object.fromEntries(idb.data),
    storage: Object.fromEntries(Array.from({ length: localStorage.length }, (_, i) => [localStorage.key(i)!, localStorage.getItem(localStorage.key(i)!)])),
    route: credentialRoute(),
  });

  it("leaving drops the address, the join, the keys and the sign-in, and nothing of another site", async () => {
    joinedOldStation();
    await loadStation();
    await leaveStation();
    expect(kept()).toEqual({ db: {}, storage: { "newsletter.draft": "another site's" }, route: "none" });
    expect(currentStation()).toBeNull();
    expect(toWorker).toEqual([{ msg: { type: "station-changed" }, stationThen: undefined }]);
  });

  it("choosing another drops what belonged to the old one with it", async () => {
    joinedOldStation();
    await chooseStation("https://new.example.com");
    expect(kept()).toEqual({
      db: { station: "https://new.example.com" },
      storage: { "newsletter.draft": "another site's" },
      route: "none",
    });
    expect(stationPublicOrigin()).toBe("https://new.example.com");
    expect(toWorker).toEqual([{ msg: { type: "station-changed" }, stationThen: "https://new.example.com" }]);
  });
});

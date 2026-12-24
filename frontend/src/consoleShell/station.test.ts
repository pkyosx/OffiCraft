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
    ["localhost:7755", "http://localhost:7755"],
    ["127.0.0.1:7755/#tasks", "http://127.0.0.1:7755"],
    ["LocalHost.", "http://localhost"],
    ["https://localhost:7755", "https://localhost:7755"],
    ["localhost.example.com", "https://localhost.example.com"],
    ["office.example.com:80", "https://office.example.com:80"],
    ["https:/office.example.com", STATION],
    ["https:\\\\office.example.com", STATION],
  ])("%s is the station %s", (typed, origin) => {
    expect(parseStationAddress(typed)).toEqual({ origin });
  });

  it.each([
    ["", "format"],
    ["https://", "format"],
    ["not an address", "format"],
    ["https://user:pass@office.example.com", "format"],
    ["ftp://office.example.com", "format"],
    ["ftp:/office.example.com", "format"],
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
    ["no password record", json({ password_set: true }), "no-password-record"],
    ["password joining disabled", json({ password_set: true, password_join_disabled: true }), "password-join-disabled"],
    ["password joining disabled, with a password record", json({ ...ready, password_join_disabled: true }), "password-join-disabled"],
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
  const OF_THE_STATION = [
    "oc_doc_comments:att-0123456789ab",
    "oc_doc_comments:att-ba9876543210",
    "oc_last_office_chat",
    "oc_chat_group_collapsed_staff",
    "oc.theme",
    "oc.themePaint",
    "oc.seasonalTheme",
    "oc.seasonalPaint",
    "oc.themeSchedule",
    "oc.schedulePaint",
  ];
  const NOT_OF_THE_STATION = {
    "newsletter.draft": "another site's",
    "oc_doc_comments": "another site's",
    "theme": "another site's",
    "oc.language": "en",
    "oc.wide": "true",
  };
  function joinedOldStation() {
    for (const [k, v] of Object.entries({ station: STATION, browser: "record", "browser-key": "key", "browser-keys-pending": "keys" })) {
      idb.data.set(k, v);
    }
    localStorage.setItem(TOKEN_KEY, "owner-token");
    for (const key of OF_THE_STATION) localStorage.setItem(key, "the old station's");
    for (const [k, v] of Object.entries(NOT_OF_THE_STATION)) localStorage.setItem(k, v);
    setCredentialRoute("worker");
  }
  const kept = () => ({
    db: Object.fromEntries(idb.data),
    storage: Object.fromEntries(Array.from({ length: localStorage.length }, (_, i) => [localStorage.key(i)!, localStorage.getItem(localStorage.key(i)!)])),
    route: credentialRoute(),
  });

  it("leaving drops the address, the join, the keys, the sign-in and what was kept of its content, and nothing of another site", async () => {
    joinedOldStation();
    await loadStation();
    await leaveStation();
    expect(kept()).toEqual({ db: {}, storage: NOT_OF_THE_STATION, route: "none" });
    expect(currentStation()).toBeNull();
    expect(toWorker).toEqual([{ msg: { type: "station-changed" }, stationThen: undefined }]);
  });

  it("choosing another drops what belonged to the old one with it", async () => {
    joinedOldStation();
    await chooseStation("https://new.example.com");
    expect(kept()).toEqual({
      db: { station: "https://new.example.com" },
      storage: NOT_OF_THE_STATION,
      route: "none",
    });
    expect(stationPublicOrigin()).toBe("https://new.example.com");
    expect(toWorker).toEqual([{ msg: { type: "station-changed" }, stationThen: "https://new.example.com" }]);
  });
});

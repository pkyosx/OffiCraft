import { SHELL_STATION as STATION } from "../test/shellMarks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TOKEN_KEY } from "../api/auth";
import { credentialRoute, setCredentialRoute } from "../channel/channelCredential";
import { fakeIndexedDb, type FakeIndexedDb } from "../test/fakeIndexedDb";
import { claimStationStorage, currentStation, leaveStation, stationPublicOrigin } from "./station";

const OWNER = "officraft-console.station";
const OF_THE_STATION = [
  "oc_doc_comments:att-0123456789ab",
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
  oc_doc_comments: "another site's",
  theme: "another site's",
  "oc.language": "en",
  "oc.wide": "true",
};

let idb: FakeIndexedDb;
let toWorker: unknown[];
let wentTo: string[];

beforeEach(() => {
  idb = fakeIndexedDb({ browser: "record", "browser-key": "key", "browser-keys-pending": "keys" });
  toWorker = [];
  wentTo = [];
  vi.stubGlobal("indexedDB", idb);
  vi.stubGlobal("location", { ...window.location, assign: (to: string) => void wentTo.push(to) });
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { controller: { postMessage: (msg: unknown) => void toWorker.push({ msg, recordThen: idb.data.get("browser") }) } },
  });
  localStorage.clear();
  localStorage.setItem(TOKEN_KEY, "owner-token");
  for (const key of OF_THE_STATION) localStorage.setItem(key, "a station's");
  for (const [k, v] of Object.entries(NOT_OF_THE_STATION)) localStorage.setItem(k, v);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setCredentialRoute("none");
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
});

const kept = () => Object.fromEntries(Array.from({ length: localStorage.length }, (_, i) => [localStorage.key(i)!, localStorage.getItem(localStorage.key(i)!)]));

it("the station is the one the worker put in the page, not the page's own origin", () => {
  expect([currentStation(), stationPublicOrigin()]).toEqual([STATION, STATION]);
});

it.each([
  [undefined, "/repo/?frame"],
  ["https://other.example.com", "/repo/?frame#station=https%3A%2F%2Fother.example.com"],
])("leaving (for %s) drops the join, the keys, the sign-in and what was kept of the station's content, and nothing else", async (next, address) => {
  setCredentialRoute("worker");
  await leaveStation(next);
  expect({ db: [...idb.data.keys()], storage: kept(), route: credentialRoute() }).toEqual({ db: [], storage: NOT_OF_THE_STATION, route: "none" });
  expect(toWorker).toEqual([{ msg: { type: "reload-key" }, recordThen: undefined }]);
  expect(wentTo).toEqual([address]);
});

it("opening a station drops what another one left in this browser, and keeps its own", () => {
  localStorage.setItem(OWNER, "https://other.example.com");
  claimStationStorage();
  const claimed = { ...NOT_OF_THE_STATION, [TOKEN_KEY]: "owner-token", [OWNER]: STATION };
  expect(kept()).toEqual(claimed);
  localStorage.setItem("oc.theme", "this station's");
  claimStationStorage();
  expect(kept()).toEqual({ ...claimed, "oc.theme": "this station's" });
});

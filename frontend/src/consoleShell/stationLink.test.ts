import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeIndexedDb } from "../test/fakeIndexedDb";
import { loadStation } from "./station";
import { dismissLinkedStation, linkedOtherStation, stationFragment, stationInFragment, watchStationLinks } from "./stationLink";

const STATION = "https://office.example.com";
const OTHER = "https://other.example.com";

describe("the station a link names", () => {
  it.each([
    ["#station=https%3A%2F%2Foffice.example.com", { origin: STATION }],
    ["#station=https://office.example.com", { origin: STATION }],
    ["#station=office.example.com", { origin: STATION }],
    ["#station=http%3A%2F%2Flocalhost%3A7755", { origin: "http://localhost:7755" }],
    ["#station=https%3A%2F%2Foffice.example.com%2Fx%3Fa%3D1%23b", { origin: STATION }],
    ["#station=https%3A%2F%2Fm%C3%BCnchen.example.com", { origin: "https://xn--mnchen-3ya.example.com" }],
    ["", null],
    ["#office/chat/m-1", null],
    ["#stations=https%3A%2F%2Foffice.example.com", null],
    ["#station=", { problem: "format" }],
    ["#station=%", { problem: "format" }],
    ["#station=javascript%3Aalert(1)", { problem: "format" }],
    ["#station=data%3Atext%2Fhtml%2Cx", { problem: "format" }],
    ["#station=https%3A%2F%2Foffice.example.com%40evil.example", { problem: "format" }],
    ["#station=https%3A%2F%2Foffice.example.com%0A.evil.example", { problem: "format" }],
    ["#station=http%3A%2F%2Foffice.example.com", { problem: "http" }],
    [`#station=${"a".repeat(1025)}`, { problem: "format" }],
  ])("%s", (fragment, station) => {
    expect(stationInFragment(fragment)).toEqual(station);
  });

  it("is written percent-encoded, and reads back", () => {
    expect(stationFragment("http://localhost:7755")).toBe("#station=http%3A%2F%2Flocalhost%3A7755");
    expect(stationInFragment(stationFragment(STATION))).toEqual({ origin: STATION });
  });
});

describe("a link opened in a browser that has a station", () => {
  const stop = new AbortController();
  beforeEach(async () => {
    vi.stubGlobal("indexedDB", fakeIndexedDb({ station: STATION }));
    await loadStation();
    const add = window.addEventListener.bind(window);
    vi.spyOn(window, "addEventListener").mockImplementation((type: string, fn: unknown) => add(type, fn as EventListener, { signal: stop.signal }));
  });
  afterEach(() => {
    dismissLinkedStation();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const address = () => window.location.pathname + window.location.search + window.location.hash;

  it.each([
    ["another station: kept to ask about", stationFragment(OTHER), "/repo/", OTHER],
    ["the same station: nothing to ask", stationFragment(STATION), "/repo/", null],
    ["no usable address: nothing to ask", "#station=%", "/repo/", null],
    ["a place in the console: left alone", "#tasks/T-1", "/repo/#tasks/T-1", null],
  ])("%s", (_what, fragment, left, asked) => {
    window.history.replaceState(null, "", `/repo/${fragment}`);
    watchStationLinks();
    expect({ address: address(), asked: linkedOtherStation() }).toEqual({ address: left, asked });
  });

  it("while the console is open: the console stays at the place it was at", () => {
    window.history.replaceState(null, "", "/repo/#tasks/T-1");
    watchStationLinks();
    const before = window.location.href;
    window.history.replaceState(null, "", `/repo/${stationFragment(OTHER)}`);
    window.dispatchEvent(new HashChangeEvent("hashchange", { oldURL: before, newURL: window.location.href }));
    expect({ address: address(), asked: linkedOtherStation() }).toEqual({ address: "/repo/#tasks/T-1", asked: OTHER });
    stop.abort();
  });
});

it("without a station the fragment stays for the first page to read", async () => {
  vi.stubGlobal("indexedDB", fakeIndexedDb());
  await loadStation();
  window.history.replaceState(null, "", `/repo/${stationFragment(STATION)}`);
  watchStationLinks();
  expect({ hash: window.location.hash, asked: linkedOtherStation() }).toEqual({ hash: stationFragment(STATION), asked: null });
  vi.unstubAllGlobals();
});

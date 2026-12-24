import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { askWorker } = vi.hoisted(() => ({ askWorker: vi.fn() }));
vi.mock("../channel/browserChannel", () => ({ askWorker }));

import { enterConsole } from "./enterConsole";

const reload = vi.fn();

beforeEach(() => {
  sessionStorage.clear();
  reload.mockReset();
  askWorker.mockReset().mockResolvedValue({ station_page_error: null, station_page_mismatch: null });
  vi.stubGlobal("location", { reload });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each(["station-outdated", "page-outdated"])("%s: says so, and does not reload", async (mismatch) => {
  askWorker.mockResolvedValue({ station_page_error: "the station's console has contract 2, this page has 1", station_page_mismatch: mismatch });
  expect(await enterConsole()).toEqual({ kind: "blocked", reason: mismatch, detail: "" });
  expect(reload).not.toHaveBeenCalled();
});

it("a page the station did not give is a console that did not open, not a broken channel", async () => {
  askWorker.mockResolvedValue({ station_page_error: "the station's console page answered HTTP 500", station_page_mismatch: null });
  expect(await enterConsole()).toEqual({ kind: "blocked", reason: "console-not-opened", detail: "the station's console page answered HTTP 500" });
  expect(reload).not.toHaveBeenCalled();
});

it("just joined: reloads into the console, once; ending here again right away says so, later it tries again", async () => {
  vi.useFakeTimers();
  expect(await enterConsole()).toBeNull();
  expect(await enterConsole()).toEqual({ kind: "blocked", reason: "no-control", detail: "" });
  expect(reload).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(5000);
  expect(await enterConsole()).toBeNull();
  expect(reload).toHaveBeenCalledTimes(2);
});

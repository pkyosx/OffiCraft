// The entry of the page a static host serves.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, screen } from "@testing-library/react";

vi.hoisted(() => vi.stubGlobal("__OC_CONSOLE_SHELL__", true));

import { fakeIndexedDb } from "../test/fakeIndexedDb";

const realFetch = window.fetch;
const sent = vi.fn(async () => new Response("{}"));

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  window.fetch = sent as unknown as typeof fetch;
  vi.stubGlobal("indexedDB", fakeIndexedDb());
});
afterEach(() => {
  window.fetch = realFetch;
  vi.unstubAllGlobals();
});

it("shows the first page, and lets no API request reach the static host", async () => {
  await act(async () => {
    await import("./shellMain");
  });
  expect(await screen.findByTestId("console-shell-station")).toBeTruthy();
  await expect(window.fetch("/api/tasks")).rejects.toThrow("not sent");
  expect(sent.mock.calls.filter((c) => String((c as unknown[])[0]).startsWith("/api/"))).toEqual([]);
}, 60_000);

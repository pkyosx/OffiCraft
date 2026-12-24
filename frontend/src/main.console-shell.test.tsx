// main.tsx in the station's console opened on a static host.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import { fakeIndexedDb } from "./test/fakeIndexedDb";

vi.hoisted(() => {
  const mark = document.createElement("meta");
  mark.name = "oc-console-shell";
  mark.content = "/repo/";
  document.head.append(mark);
});
vi.mock("./AuthGate", () => ({ AuthGate: () => <a href="https://office.example.com/x">console</a> }));
vi.mock("./channel/browserChannel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./channel/browserChannel")>()),
  startChannelGuard: async () => {
    await (await import("./consoleShell/station")).loadStation();
    return { kind: "ok" };
  },
  installAutoJoin: () => undefined,
}));

const realFetch = window.fetch;
const sent = vi.fn(async () => new Response("{}"));

beforeEach(async () => {
  document.body.innerHTML = '<div id="root"></div>';
  window.fetch = sent as unknown as typeof fetch;
  vi.stubGlobal("indexedDB", fakeIndexedDb({ station: "https://office.example.com" }));
});
afterEach(() => {
  window.fetch = realFetch;
  vi.unstubAllGlobals();
});

it("stops requests and links that would leave the channel, and asks about a link to another station", async () => {
  window.history.replaceState(null, "", "/repo/#station=https%3A%2F%2Fother.example.com");
  await act(async () => {
    await import("./main");
  });
  const link = await screen.findByText("console");
  expect(screen.getByTestId("console-shell-change-confirm").textContent).toContain("https://other.example.com");
  expect(window.location.hash).toBe("");

  await expect(window.fetch("/api/tasks")).rejects.toThrow("not sent");
  expect(sent.mock.calls.filter((c) => String((c as unknown[])[0]).startsWith("/api/"))).toEqual([]);

  act(() => link.click());
  expect(screen.getByRole("alert").textContent).toContain("這個連結要由站台的網址開啟");
}, 60_000);

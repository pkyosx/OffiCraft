import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

vi.hoisted(() => vi.stubGlobal("__OC_CONSOLE_SHELL__", true));

import { loadStation } from "../consoleShell/station";
import { I18nProvider } from "../i18n";
import { fakeIndexedDb } from "../test/fakeIndexedDb";
import { ConsoleShellLinks } from "./ConsoleShellLinks";

beforeEach(async () => {
  window.history.replaceState(null, "", "/repo/console/");
  vi.stubGlobal("indexedDB", fakeIndexedDb({ station: "https://office.example.com" }));
  await loadStation();
});

afterEach(cleanup);

/** Clicks a link as browserChannel.ts does to save a fetched file, or with the
 * middle button, which browsers report as auxclick and not as click. */
function click(href: string, download?: string, press: "click" | "auxclick" = "click"): { followed: boolean; notice: Element | null } {
  const view = render(<I18nProvider><ConsoleShellLinks /></I18nProvider>);
  const a = document.createElement("a");
  a.href = href;
  if (download) a.download = download;
  document.body.appendChild(a);
  let followed = false;
  // After every listener under test; jsdom cannot navigate, so stop it here.
  const last = (e: Event) => {
    followed = !e.defaultPrevented;
    e.preventDefault();
  };
  window.addEventListener(press, last);
  if (press === "click") a.click();
  else act(() => void a.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true })));
  window.removeEventListener(press, last);
  a.remove();
  return { followed, notice: view.queryByRole("alert") };
}

it("lets the browser save a file that came through the channel", () => {
  expect(click(`blob:${window.location.origin}/file-1`, "report.pdf")).toEqual({ followed: true, notice: null });
});

it("stops a link to the station", () => {
  expect(click("https://office.example.com/").followed).toBe(false);
});

it("stops a middle click on a link to the station and says so", () => {
  const { followed, notice } = click("https://office.example.com/", undefined, "auxclick");
  expect(followed).toBe(false);
  expect(notice?.textContent).toContain("這個連結");
});

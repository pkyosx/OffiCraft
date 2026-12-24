// The same section in a console that itself runs from the page.
import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.hoisted(() => vi.stubGlobal("__OC_CONSOLE_SHELL__", true));

import { loadStation } from "../consoleShell/station";
import { I18nProvider } from "../i18n";
import { fakeIndexedDb } from "../test/fakeIndexedDb";
import { ConsolePageSection } from "./ConsolePageSection";

const DEFAULT_URL = "https://pkyosx.github.io/OffiCraft/";

beforeEach(async () => {
  vi.stubGlobal("indexedDB", fakeIndexedDb({ station: "https://office.example.com" }));
  await loadStation();
  render(
    <I18nProvider>
      <ConsolePageSection
        page={{ enabled: true, url: DEFAULT_URL, defaultUrl: DEFAULT_URL }}
        enforce
        refresh={async () => null}
      />
    </I18nProvider>,
  );
});

it("the link fills in the station, not the address of the page", () => {
  expect(screen.getByRole("link").getAttribute("href")).toBe(`${DEFAULT_URL}#station=https%3A%2F%2Foffice.example.com`);
});

it("turning it off also says that this browser is cut off, and from where it can be turned on again", () => {
  fireEvent.click(screen.getByRole("switch"));
  expect(screen.getByRole("dialog").textContent).toContain(
    "你現在就是從這個頁面使用控制台，所以這個瀏覽器也會斷線，而且要用站台自己的網址開啟控制台，才能再打開這個開關。",
  );
});

it("changing the address also says that this browser is cut off", () => {
  fireEvent.change(screen.getByLabelText("頁面網址"), { target: { value: "https://me.example.com/oc/" } });
  fireEvent.click(screen.getByRole("button", { name: "儲存" }));
  expect(screen.getByRole("dialog").textContent).toContain(
    "你現在就是從原本的頁面使用控制台，所以這個瀏覽器也會斷線。更換前先確認新的頁面打得開。",
  );
});

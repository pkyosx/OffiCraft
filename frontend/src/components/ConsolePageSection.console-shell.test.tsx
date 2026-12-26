// The same section in a console that itself runs from the page.
import "../test/shellMarks";
import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";


import { I18nProvider } from "../i18n";
import { fakeIndexedDb } from "../test/fakeIndexedDb";
import { ConsolePageSection } from "./ConsolePageSection";

const DEFAULT_URL = "https://pkyosx.github.io/OffiCraft/";

beforeEach(async () => {
  vi.stubGlobal("indexedDB", fakeIndexedDb({ station: "https://office.example.com" }));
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

it("turning it off says first that you are cut off", () => {
  fireEvent.click(screen.getByRole("switch"));
  expect(screen.getByRole("dialog").textContent).toBe(
    "關閉從 GitHub 頁面打開控制台？你正在使用 GitHub 頁面，關閉後你會立刻斷線。所有從 GitHub 頁面登入的瀏覽器都會斷線，也不能再從 GitHub 頁面登入。取消關閉",
  );
});

it("changing the address also says that this browser is cut off", () => {
  fireEvent.change(screen.getByLabelText("頁面網址"), { target: { value: "https://me.example.com/oc/" } });
  fireEvent.click(screen.getByRole("button", { name: "儲存" }));
  expect(screen.getByRole("dialog").textContent).toContain(
    "你現在就是從原本的頁面使用控制台，所以這個瀏覽器也會斷線。更換前先確認新的頁面打得開。",
  );
});

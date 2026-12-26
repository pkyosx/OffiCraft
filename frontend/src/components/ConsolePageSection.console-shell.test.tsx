// The same section in a console that itself runs from the page.
import "../test/shellMarks";
import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { fakeIndexedDb } from "../test/fakeIndexedDb";
import { ConsolePageSection } from "./ConsolePageSection";

beforeEach(async () => {
  vi.stubGlobal("indexedDB", fakeIndexedDb({ station: "https://office.example.com" }));
  render(
    <I18nProvider>
      <ConsolePageSection
        page={{ enabled: true, url: "https://pkyosx.github.io/OffiCraft/" }}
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

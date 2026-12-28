import { expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";

vi.mock("./AuthGate", () => ({ AuthGate: () => <button data-hint="複製">copy</button> }));
vi.mock("./components/ExternalAskPage", () => ({ ExternalAskPage: () => <button data-hint="附加檔案">attach</button> }));

it.each([
  ["the console", "/settings", "copy", "複製"],
  ["the answer page of an external reply card", "/ask#rc-000000000001.x", "attach", "附加檔案"],
])("%s shows a data-hint when the mouse enters its element", async (_page, url, name, hint) => {
  window.history.replaceState({}, "", url);
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  await act(async () => {
    await import("./main");
  });
  const button = await screen.findByRole("button", { name });

  await act(async () => {
    fireEvent(button, new MouseEvent("pointerover", { bubbles: true }));
  });

  expect(screen.getByRole("tooltip").textContent).toBe(hint);
  // The app root stays mounted: nothing may be left open when jsdom goes away.
  await act(async () => {
    fireEvent(document.body, new MouseEvent("pointerover", { bubbles: true }));
  });
});

import { expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";

vi.mock("./AuthGate", () => ({ AuthGate: () => <button data-hint="複製">copy</button> }));

it("the app root shows a data-hint when the mouse enters its element", async () => {
  window.history.replaceState({}, "", "/settings");
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    await import("./main");
  });
  const button = await screen.findByRole("button", { name: "copy" });

  await act(async () => {
    fireEvent(button, new MouseEvent("pointerover", { bubbles: true }));
  });

  expect(screen.getByRole("tooltip").textContent).toBe("複製");
  // The app root stays mounted: nothing may be left open when jsdom goes away.
  await act(async () => {
    fireEvent(document.body, new MouseEvent("pointerover", { bubbles: true }));
  });
});

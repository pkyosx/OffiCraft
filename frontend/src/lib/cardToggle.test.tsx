import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { isCardToggleClick } from "./cardToggle";

function renderCard() {
  const toggled = vi.fn();
  render(
    <div role="button" data-testid="card" onClick={(e) => isCardToggleClick(e, ".extra") && toggled()}>
      <p>text</p>
      <input />
      <div className="extra">own zone</div>
    </div>,
  );
  return toggled;
}
/** Pressed on one element and let go so that the click lands on another. */
function pressAndClick(from: HTMLElement, to: HTMLElement) {
  fireEvent.mouseDown(from);
  fireEvent.click(to, { detail: 1 });
}
const card = () => screen.getByTestId("card");

describe("a click on a card that is a toggle", () => {
  it.each([
    ["text", () => screen.getByText("text")],
    ["the card itself", card],
  ])("on %s flips it", (_, at) => {
    const toggled = renderCard();
    pressAndClick(at(), at());
    expect(toggled).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a field", () => screen.getByRole("textbox")],
    ["the card's own zone", () => screen.getByText("own zone")],
  ])("on %s, or pressed there and let go on the card, does not; the next one does", (_, at) => {
    const toggled = renderCard();
    pressAndClick(at(), at());
    pressAndClick(at(), card());
    expect(toggled).not.toHaveBeenCalled();
    pressAndClick(card(), card());
    expect(toggled).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(at());
    fireEvent.click(card(), { detail: 0 });
    expect(toggled, "a screen reader's click after a press that ended in none").toHaveBeenCalledTimes(2);
  });
});

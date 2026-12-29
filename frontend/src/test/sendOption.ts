import { fireEvent } from "@testing-library/react";

/** Picks option `idx` of the reply card in `root` and sends it with that card's button. */
export function sendOption(root: ParentNode, idx: number) {
  const chip = root.querySelectorAll(".reply-option")[idx];
  fireEvent.click(chip);
  fireEvent.click(chip.closest(".reply-card, .task-reply-card")!.querySelector(".chat__send")!);
}

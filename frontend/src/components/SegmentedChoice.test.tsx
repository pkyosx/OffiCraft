import { describe, it, expect, vi } from "vitest";
import { render, fireEvent, screen } from "@testing-library/react";
import { useState } from "react";
import { SegmentedChoice } from "./SegmentedChoice";

const OPTIONS = [
  { value: "all", label: "所有" },
  { value: "soon", label: "快到期" },
  { value: "overdue", label: "已逾期" },
] as const;
type Value = (typeof OPTIONS)[number]["value"];

function Harness({ onChange }: { onChange?: (v: Value) => void }) {
  const [value, setValue] = useState<Value>("all");
  return (
    <SegmentedChoice
      label="到期"
      options={OPTIONS}
      value={value}
      onChange={(next) => {
        onChange?.(next);
        setValue(next);
      }}
      testId="due"
    />
  );
}

const radio = (v: Value) => screen.getByTestId(`due-opt-${v}`);
const checked = () =>
  screen
    .getAllByRole("radio")
    .filter((el) => el.getAttribute("aria-checked") === "true")
    .map((el) => el.dataset.testid);
const tabStops = () => screen.getAllByRole("radio").filter((el) => el.tabIndex === 0);

describe("SegmentedChoice", () => {
  it("renders a named radiogroup with one radio per option and only the checked one tabbable", () => {
    render(<Harness />);
    expect(screen.getByRole("radiogroup", { name: "到期" })).toBe(screen.getByTestId("due"));
    expect(screen.getAllByRole("radio").map((el) => el.textContent)).toEqual(["所有", "快到期", "已逾期"]);
    expect(checked()).toEqual(["due-opt-all"]);
    expect(tabStops()).toEqual([radio("all")]);
  });

  it("checks a clicked option and moves the tab stop to it", () => {
    render(<Harness />);
    fireEvent.click(radio("overdue"));
    expect(checked()).toEqual(["due-opt-overdue"]);
    expect(tabStops()).toEqual([radio("overdue")]);
  });

  it.each([
    ["ArrowRight", "soon"],
    ["ArrowDown", "soon"],
    ["ArrowLeft", "overdue"],
    ["ArrowUp", "overdue"],
    ["End", "overdue"],
  ] as const)("moves the choice and focus from the first option on %s, wrapping at the ends", (key, expected) => {
    render(<Harness />);
    radio("all").focus();
    fireEvent.keyDown(radio("all"), { key });
    expect(checked()).toEqual([`due-opt-${expected}`]);
    expect(document.activeElement).toBe(radio(expected));
    expect(tabStops()).toEqual([radio(expected)]);
  });

  it("wraps forward from the last option and jumps to the first on Home", () => {
    render(<Harness />);
    fireEvent.click(radio("overdue"));
    fireEvent.keyDown(radio("overdue"), { key: "ArrowRight" });
    expect(checked()).toEqual(["due-opt-all"]);
    expect(document.activeElement).toBe(radio("all"));
    fireEvent.click(radio("overdue"));
    fireEvent.keyDown(radio("overdue"), { key: "ArrowDown" });
    expect(checked()).toEqual(["due-opt-all"]);
    fireEvent.click(radio("soon"));
    fireEvent.keyDown(radio("soon"), { key: "Home" });
    expect(checked()).toEqual(["due-opt-all"]);
    expect(document.activeElement).toBe(radio("all"));
  });

  it.each(["altKey", "ctrlKey", "metaKey"] as const)(
    "leaves the choice alone and lets the browser have an arrow key held with %s",
    (modifier) => {
      const onChange = vi.fn();
      render(<Harness onChange={onChange} />);
      const notPrevented = fireEvent.keyDown(radio("all"), { key: "ArrowRight", [modifier]: true });
      expect(notPrevented).toBe(true);
      expect(onChange).not.toHaveBeenCalled();
      expect(checked()).toEqual(["due-opt-all"]);
    }
  );

  it("ignores keys that are not arrows, Home or End", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    expect(fireEvent.keyDown(radio("all"), { key: "Tab" })).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });
});

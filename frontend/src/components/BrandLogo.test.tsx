import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { BrandLogo } from "./BrandLogo";

describe("BrandLogo", () => {
  it("draws the letters in currentColor and the octopus and headphones in their brand colours", () => {
    const { container } = render(<BrandLogo />);
    const svg = container.querySelector("svg.brand-logo");
    expect(svg?.querySelector('[data-part="letters"]')?.getAttribute("stroke")).toBe(
      "currentColor",
    );
    const fills = Array.from(svg?.querySelectorAll("[fill]") ?? []).map((el) =>
      el.getAttribute("fill"),
    );
    expect(fills).toEqual(expect.arrayContaining(["#f4b4bb", "#b9a7e8"]));
    expect(svg?.querySelector('path[stroke="#b9a7e8"]')).not.toBeNull();
  });
});

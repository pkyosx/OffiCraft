import { describe, expect, it } from "vitest";
import { externalAskToken } from "./externalCardLink";

describe("externalAskToken", () => {
  it.each([
    ["https://station.example/ask#abc", "abc"],
    ["https://station.example/ask/#abc", "abc"],
    ["https://station.example/ask", ""],
    ["https://station.example/#replies", null],
    ["https://station.example/asked#abc", null],
  ])("%s → %j", (href, want) => {
    expect(externalAskToken(new URL(href) as unknown as Location)).toBe(want);
  });
});

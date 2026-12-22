import { expect, it } from "vitest";
import { browserLanguage } from "./browserLanguage";

it.each([
  [["zh-TW", "en-US"], "zh"],
  [["zh-Hans-CN"], "zh"],
  [["en-GB", "zh-TW"], "en"],
  [["ja-JP", "zh-TW", "en"], "zh"],
  [["ja-JP"], "en"],
  [[], "en"],
] as const)("%j → %s", (preferred, want) => {
  expect(browserLanguage(preferred)).toBe(want);
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { browserLanguage, visitorPageLanguage } from "./browserLanguage";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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

describe("a page for someone outside, in a browser that asks for the other language", () => {
  const status = (language: string) => Promise.resolve(Response.json({ display_language: language }));
  it.each([
    ["the station's Chinese", "en", () => status("zh"), "zh"],
    ["the station's English", "zh", () => status("en"), "en"],
    ["the browser's when the station has none set", "zh", () => status(""), "zh"],
    ["the browser's when the station refuses", "zh", () => Promise.resolve(new Response("", { status: 503 })), "zh"],
    ["the browser's when the station cannot be reached", "zh", () => Promise.reject(new TypeError("offline")), "zh"],
    ["the browser's when the station does not answer", "zh", () => new Promise<Response>(() => {}), "zh"],
  ])("speaks %s", async (_name, browser, answer, want) => {
    vi.useFakeTimers();
    vi.spyOn(navigator, "languages", "get").mockReturnValue([browser]);
    vi.stubGlobal("fetch", vi.fn(answer));
    const language = visitorPageLanguage();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await language).toBe(want);
  });
});

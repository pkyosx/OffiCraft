import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { ExternalCardLookView } from "../api/adapter";
import { askPageThemeAt } from "./askPageTheme";
import { stillFrameUrl } from "./stillCanvas";
import type { ThemeBundle } from "./themeBundleCore";

const shipped = vi.hoisted(() => ({ windows: [] as object[], builtin: vi.fn() }));
vi.mock("./seasonalTheme", () => ({
  get SEASONAL_WINDOWS() {
    return shipped.windows;
  },
}));
vi.mock("./bundledBuiltinThemes", () => ({ loadBundledBuiltinTheme: shipped.builtin }));
vi.mock("./stillCanvas", async (original) => ({
  ...(await original<typeof import("./stillCanvas")>()),
  stillFrameUrl: vi.fn(),
}));

const TOKEN = "tok";
const bundle = (canvas?: string): ThemeBundle => ({
  id: "x",
  name: "x",
  colors: {},
  ...(canvas ? { backgrounds: { canvas } } : {}),
});
const at = (hhmm: string) => new Date(`2030-05-01T${hhmm}:00`);
const custom = (card: string, hasBackground = true) => ({
  colors: { "--color-card": card },
  hasBackground,
  backgroundMode: "sides" as const,
});
const look = (over: Partial<ExternalCardLookView> = {}): ExternalCardLookView => ({
  theme: "officraft-illustrated-noon",
  schedule: [],
  seasonal: true,
  customThemes: [],
  ...over,
});
const cardColour = async (now: Date, l: ExternalCardLookView) =>
  (await askPageThemeAt(now, TOKEN, l))?.colors["--color-card"] ?? null;

/** Every picture decodes, except one whose address says that it is broken. */
function stubDecode() {
  HTMLImageElement.prototype.decode = function (this: HTMLImageElement) {
    return this.src.includes("broken") ? Promise.reject(new Error("cannot decode")) : Promise.resolve();
  };
}

beforeEach(() => {
  shipped.windows = [];
  shipped.builtin.mockReset();
  vi.mocked(stillFrameUrl).mockReset();
  stubDecode();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("askPageThemeAt", () => {
  const schedule = [
    { start: "06:00", theme: "modern-office-desk-day" },
    { start: "18:30", theme: "custom-1" },
  ];
  const customThemes = [custom("#000001"), custom("#000002")];
  const christmas = {
    id: "christmas",
    start: new Date(2030, 0, 1),
    end: new Date(2031, 0, 1),
    schedule: [
      { start: "06:00", theme: "octopus-seaside-xmas-morning.theme.json" },
      { start: "18:30", theme: "octopus-seaside-xmas-night.theme.json" },
    ],
  };

  it.each([
    ["the display theme without a schedule", "12:00", look(), "#fffdf8"],
    ["a custom display theme", "12:00", look({ theme: "custom-0", customThemes }), "#000001"],
    ["the schedule's row for the reader's time", "12:00", look({ schedule, customThemes }), "#fffdf9"],
    ["a custom theme in the schedule", "20:00", look({ schedule, customThemes }), "#000002"],
    ["the previous evening's row before the first one", "03:00", look({ schedule, customThemes }), "#000002"],
  ])("shows %s", async (_, time, l, want) => {
    expect(await cardColour(at(time), l)).toBe(want);
  });

  it("puts a season's day part above the schedule, unless the station turned the seasonal theme off", async () => {
    shipped.windows = [christmas];
    expect(await cardColour(at("20:00"), look({ schedule, customThemes }))).toBe("#222b5a");
    expect(await cardColour(at("20:00"), look({ schedule, customThemes, seasonal: false }))).toBe("#000002");
  });

  it.each([
    ["office", look({ theme: "office" })],
    ["office-light", look({ theme: "office-light" })],
    ["a custom theme without a background", look({ theme: "custom-0", customThemes: [custom("#000001", false)] })],
    ["a custom theme that is not there", look({ theme: "custom-3" })],
    ["a theme this version does not ship", look({ theme: "from-the-future" })],
    ["no choice", look({ theme: "" })],
  ])("%s keeps the plain look", async (_, l) => {
    expect(await askPageThemeAt(at("12:00"), TOKEN, l)).toBeNull();
  });
});

describe("loadBackground", () => {
  const load = async (l: ExternalCardLookView) => (await askPageThemeAt(at("12:00"), TOKEN, l))!.loadBackground();

  it("takes a built-in theme's picture from its own file", async () => {
    shipped.builtin.mockResolvedValue(bundle("data:image/webp;base64,noon"));
    expect(await load(look())).toBe("data:image/webp;base64,noon");
    expect(shipped.builtin.mock.calls).toEqual([["officraft-illustrated-noon"]]);
  });

  it("takes a season's picture from the day part's file", async () => {
    const file = vi.fn().mockResolvedValue(bundle("data:image/webp;base64,xmas"));
    shipped.windows = [
      { id: "halloween-2026", start: new Date(2030, 0, 1), end: new Date(2031, 0, 1), theme: "halloween-2026.theme.json", load: file },
    ];
    expect(await load(look())).toBe("data:image/webp;base64,xmas");
    expect(file.mock.calls).toEqual([["halloween-2026.theme.json"]]);
  });

  it("reads a custom theme's picture through the link, by its place in the list", async () => {
    const picture = new Blob(["x"]);
    const read = vi.spyOn(api, "getExternalCardBackground").mockResolvedValue(picture);
    const toUrl = vi.fn(() => "blob:one");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: toUrl }));
    expect(await load(look({ theme: "custom-1", customThemes: [custom("#000001"), custom("#000002")] }))).toBe("blob:one");
    expect(read.mock.calls).toEqual([["tok", 1]]);
    expect(toUrl.mock.calls).toEqual([[picture]]);
  });

  it("rejects when the picture cannot be read or drawn", async () => {
    shipped.builtin.mockRejectedValueOnce(new Error("offline"));
    await expect(load(look())).rejects.toThrow("offline");
    shipped.builtin.mockResolvedValue(bundle("data:image/webp;base64,broken"));
    await expect(load(look())).rejects.toThrow("cannot decode");
  });

  it.each([
    ["the first frame of a moving picture", "blob:still", "blob:still"],
    ["the picture itself when it does not move", null, "data:image/webp;base64,noon"],
  ])("for a reader who asked for less motion it is %s", async (_, still, want) => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("prefers-reduced-motion: reduce") }));
    vi.mocked(stillFrameUrl).mockResolvedValue(still);
    shipped.builtin.mockResolvedValue(bundle("data:image/webp;base64,noon"));
    expect(await load(look())).toBe(want);
  });
});

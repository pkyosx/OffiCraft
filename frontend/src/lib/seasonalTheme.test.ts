import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { SEASONAL_THEME_FILES, seasonalWindowsFrom } from "./seasonalTheme";
import {
  activeSeasonalWindow,
  nextSeasonalBoundary,
  parseLocalDateTime,
  scheduleFrom,
  seasonalEntryProblem,
  seasonalPickAt,
  themeIdOfFile,
} from "./seasonalSchedule";
import {
  NAV_TAB_KEYS,
  PICKER_BUILTIN_THEMES,
  isBuiltinTheme,
  isBundledBuiltinTheme,
  validateThemeBundleWith,
  type ThemeBundle,
} from "./themeBundleCore";
import { validateWording } from "./themeWording";
import { validateBundleAvatars } from "./themeAvatars";
import { readDictMessage } from "../i18n/wording";
import { zh } from "../i18n/locales/zh";
import { en } from "../i18n/locales/en";
import { paintRecordFor } from "./themePaint";
import { BUILTIN_THEME_SETS } from "./themeSets";

const THEMES_DIR = resolve(__dirname, "../../../themes");

function readThemesFile(name: string): unknown {
  return JSON.parse(readFileSync(resolve(THEMES_DIR, name), "utf8"));
}

// Owner ruling (rc-f12bf649fd3d): a seasonal theme may rename the office and its two roster tabs
// outright; every other code must keep the plain wording whole.
const RENAMEABLE_CODES = new Set(["nav.office", "office.staffTitle", "office.outsource.title"]);

const WORD_CHAR = /[A-Za-z0-9]/;

function containsAsWholeWords(text: string, original: string): boolean {
  for (let at = text.indexOf(original); at >= 0; at = text.indexOf(original, at + 1)) {
    const before = text.charAt(at - 1);
    const after = text.charAt(at + original.length);
    const glued =
      (WORD_CHAR.test(before) && WORD_CHAR.test(original.charAt(0))) ||
      (WORD_CHAR.test(after) && WORD_CHAR.test(original.charAt(original.length - 1)));
    if (!glued) return true;
  }
  return false;
}

describe("seasonalWindowsFrom", () => {
  const harvest: ThemeBundle = { id: "harvest", name: "Harvest", colors: { "--color-bg": "#15101f" } };
  const schedule = [
    { id: "harvest", start: new Date(2030, 9, 24), end: new Date(2030, 10, 1), theme: "harvest.theme.json" },
  ];

  it("fetches no theme file until a window's load() is called, then fetches only that one", async () => {
    const harvestFile = vi.fn(() => Promise.resolve(harvest));
    const otherFile = vi.fn(() => Promise.resolve(harvest));
    const windows = seasonalWindowsFrom(schedule, {
      "../../../themes/harvest.theme.json": harvestFile,
      "../../../themes/other.theme.json": otherFile,
    });

    expect(windows.map(({ id, start, end }) => ({ id, start, end }))).toEqual([
      { id: "harvest", start: new Date(2030, 9, 24), end: new Date(2030, 10, 1) },
    ]);
    expect(harvestFile).not.toHaveBeenCalled();

    await expect(windows[0].load()).resolves.toBe(harvest);
    expect(harvestFile).toHaveBeenCalledTimes(1);
    expect(otherFile).not.toHaveBeenCalled();
  });

  it("a window with day parts loads the day part's file it is asked for, and only that one", async () => {
    const dayFile = vi.fn(() => Promise.resolve(harvest));
    const nightFile = vi.fn(() => Promise.resolve(harvest));
    const [w] = seasonalWindowsFrom(
      [
        {
          id: "harvest",
          start: new Date(2030, 9, 24),
          end: new Date(2030, 10, 1),
          schedule: [
            { start: "06:00", theme: "harvest-day.theme.json" },
            { start: "18:00", theme: "harvest-night.theme.json" },
          ],
        },
      ],
      {
        "../../../themes/harvest-day.theme.json": dayFile,
        "../../../themes/harvest-night.theme.json": nightFile,
      }
    );

    expect(w.schedule).toHaveLength(2);
    await w.load("harvest-night.theme.json");
    expect(nightFile).toHaveBeenCalledTimes(1);
    expect(dayFile).not.toHaveBeenCalled();
  });

  it("rejects load() naming the file when the schedule points at a theme file that does not exist", async () => {
    const [w] = seasonalWindowsFrom(schedule, {});
    await expect(w.load()).rejects.toThrow("seasonal theme file not found: themes/harvest.theme.json");
  });
});

describe("the shipped themes/ seasonal data", () => {
  const raw = readThemesFile("seasonal-schedule.json") as {
    id: string;
    start: string;
    end: string;
    theme?: string;
    schedule?: { start: string; theme: string }[];
  }[];

  it("keeps each window's own assistant picture instead of the desk themes' octopus", () => {
    const desk = (readThemesFile("modern-office-desk-day.theme.json") as ThemeBundle).avatars
      ?.assistant;
    const files = raw.flatMap((e) => (e.schedule ? e.schedule.map((r) => r.theme) : [e.theme!]));
    for (const file of files) {
      expect((readThemesFile(file) as ThemeBundle).avatars?.assistant, file).not.toBe(desk);
    }
  });

  it("is a list of entries, each with one theme file or 2 to 6 day parts", () => {
    expect(Array.isArray(raw)).toBe(true);
    expect(raw.length).toBeGreaterThan(0);
    for (const e of raw) expect(seasonalEntryProblem(e), JSON.stringify(e)).toBeNull();
  });

  it("gives every entry a parseable local start strictly before its end, and a unique id", () => {
    for (const e of raw) {
      const start = parseLocalDateTime(e.start);
      const end = parseLocalDateTime(e.end);
      expect(Number.isNaN(start.getTime()), `${e.id} start ${e.start}`).toBe(false);
      expect(Number.isNaN(end.getTime()), `${e.id} end ${e.end}`).toBe(false);
      expect(start.getTime(), `${e.id} start must be before end`).toBeLessThan(end.getTime());
    }
    expect(new Set(raw.map((e) => e.id)).size).toBe(raw.length);
  });

  it("shows New Year's Eve from Dec 31 06:00 and New Year on Jan 1, switching day parts by time and flipping from Eve night to New Year night at midnight", () => {
    const windows = scheduleFrom(raw);
    const shown = (at: Date) => {
      const w = activeSeasonalWindow(at, windows);
      return w ? seasonalPickAt(at, w).id : null;
    };
    const boundaries: Date[] = [];
    for (let b = nextSeasonalBoundary(new Date(2026, 11, 30, 12, 0), windows); b; b = nextSeasonalBoundary(b, windows)) {
      if (b.getTime() > new Date(2027, 0, 2, 0, 0).getTime()) break;
      boundaries.push(b);
    }
    expect(boundaries.map((b) => [b, shown(b)])).toEqual([
      [new Date(2026, 11, 31, 6, 0), "new-years-eve-2026-day"],
      [new Date(2026, 11, 31, 16, 0), "new-years-eve-2026-dusk"],
      [new Date(2026, 11, 31, 18, 30), "new-years-eve-2026-night"],
      [new Date(2027, 0, 1, 0, 0), "new-year-2027-night"],
      [new Date(2027, 0, 1, 6, 0), "new-year-2027-day"],
      [new Date(2027, 0, 1, 16, 0), "new-year-2027-dusk"],
      [new Date(2027, 0, 1, 18, 30), "new-year-2027-night"],
      [new Date(2027, 0, 2, 0, 0), null],
    ]);
    expect(shown(new Date(2026, 11, 31, 5, 59))).toBeNull();
    expect(shown(new Date(2026, 11, 31, 23, 59))).toBe("new-years-eve-2026-night");
    expect(shown(new Date(2027, 0, 1, 5, 59))).toBe("new-year-2027-night");
    expect(shown(new Date(2027, 0, 1, 23, 59))).toBe("new-year-2027-night");
  });

  it("from Dec 14 to Dec 25 shows the Christmas octopus sets in turn, 雪山纜車 to Dec 16, 極光露營 to Dec 18, then 海邊聖誕, switching at 06:00, 11:30, 16:00 and 18:30 and changing set at midnight", () => {
    const windows = scheduleFrom(raw);
    const shown = (at: Date) => {
      const w = activeSeasonalWindow(at, windows);
      return w ? seasonalPickAt(at, w).id : null;
    };
    const boundaries: Date[] = [];
    for (let b = nextSeasonalBoundary(new Date(2026, 11, 13, 12, 0), windows); b; b = nextSeasonalBoundary(b, windows)) {
      if (b.getTime() > new Date(2026, 11, 26, 0, 0).getTime()) break;
      boundaries.push(b);
    }
    expect(boundaries.map((b) => [b, shown(b)])).toEqual([
      [new Date(2026, 11, 14, 0, 0), "octopus-advent-b-night"],
      [new Date(2026, 11, 14, 6, 0), "octopus-advent-b-morning"],
      [new Date(2026, 11, 14, 11, 30), "octopus-advent-b-noon"],
      [new Date(2026, 11, 14, 16, 0), "octopus-advent-b-dusk"],
      [new Date(2026, 11, 14, 18, 30), "octopus-advent-b-night"],
      [new Date(2026, 11, 15, 6, 0), "octopus-advent-b-morning"],
      [new Date(2026, 11, 15, 11, 30), "octopus-advent-b-noon"],
      [new Date(2026, 11, 15, 16, 0), "octopus-advent-b-dusk"],
      [new Date(2026, 11, 15, 18, 30), "octopus-advent-b-night"],
      [new Date(2026, 11, 16, 6, 0), "octopus-advent-b-morning"],
      [new Date(2026, 11, 16, 11, 30), "octopus-advent-b-noon"],
      [new Date(2026, 11, 16, 16, 0), "octopus-advent-b-dusk"],
      [new Date(2026, 11, 16, 18, 30), "octopus-advent-b-night"],
      [new Date(2026, 11, 17, 0, 0), "octopus-advent-g-night"],
      [new Date(2026, 11, 17, 6, 0), "octopus-advent-g-morning"],
      [new Date(2026, 11, 17, 11, 30), "octopus-advent-g-noon"],
      [new Date(2026, 11, 17, 16, 0), "octopus-advent-g-dusk"],
      [new Date(2026, 11, 17, 18, 30), "octopus-advent-g-night"],
      [new Date(2026, 11, 18, 6, 0), "octopus-advent-g-morning"],
      [new Date(2026, 11, 18, 11, 30), "octopus-advent-g-noon"],
      [new Date(2026, 11, 18, 16, 0), "octopus-advent-g-dusk"],
      [new Date(2026, 11, 18, 18, 30), "octopus-advent-g-night"],
      [new Date(2026, 11, 19, 0, 0), "octopus-seaside-xmas-night"],
      [new Date(2026, 11, 19, 6, 0), "octopus-seaside-xmas-morning"],
      [new Date(2026, 11, 19, 11, 30), "octopus-seaside-xmas-noon"],
      [new Date(2026, 11, 19, 16, 0), "octopus-seaside-xmas-dusk"],
      [new Date(2026, 11, 19, 18, 30), "octopus-seaside-xmas-night"],
      [new Date(2026, 11, 20, 6, 0), "octopus-seaside-xmas-morning"],
      [new Date(2026, 11, 20, 11, 30), "octopus-seaside-xmas-noon"],
      [new Date(2026, 11, 20, 16, 0), "octopus-seaside-xmas-dusk"],
      [new Date(2026, 11, 20, 18, 30), "octopus-seaside-xmas-night"],
      [new Date(2026, 11, 21, 6, 0), "octopus-seaside-xmas-morning"],
      [new Date(2026, 11, 21, 11, 30), "octopus-seaside-xmas-noon"],
      [new Date(2026, 11, 21, 16, 0), "octopus-seaside-xmas-dusk"],
      [new Date(2026, 11, 21, 18, 30), "octopus-seaside-xmas-night"],
      [new Date(2026, 11, 22, 6, 0), "octopus-seaside-xmas-morning"],
      [new Date(2026, 11, 22, 11, 30), "octopus-seaside-xmas-noon"],
      [new Date(2026, 11, 22, 16, 0), "octopus-seaside-xmas-dusk"],
      [new Date(2026, 11, 22, 18, 30), "octopus-seaside-xmas-night"],
      [new Date(2026, 11, 23, 6, 0), "octopus-seaside-xmas-morning"],
      [new Date(2026, 11, 23, 11, 30), "octopus-seaside-xmas-noon"],
      [new Date(2026, 11, 23, 16, 0), "octopus-seaside-xmas-dusk"],
      [new Date(2026, 11, 23, 18, 30), "octopus-seaside-xmas-night"],
      [new Date(2026, 11, 24, 6, 0), "octopus-seaside-xmas-morning"],
      [new Date(2026, 11, 24, 11, 30), "octopus-seaside-xmas-noon"],
      [new Date(2026, 11, 24, 16, 0), "octopus-seaside-xmas-dusk"],
      [new Date(2026, 11, 24, 18, 30), "octopus-seaside-xmas-night"],
      [new Date(2026, 11, 25, 6, 0), "octopus-seaside-xmas-morning"],
      [new Date(2026, 11, 25, 11, 30), "octopus-seaside-xmas-noon"],
      [new Date(2026, 11, 25, 16, 0), "octopus-seaside-xmas-dusk"],
      [new Date(2026, 11, 25, 18, 30), "octopus-seaside-xmas-night"],
      [new Date(2026, 11, 26, 0, 0), null],
    ]);
    expect(shown(new Date(2026, 11, 13, 23, 59))).toBeNull();
    expect(shown(new Date(2026, 11, 16, 23, 59))).toBe("octopus-advent-b-night");
    expect(shown(new Date(2026, 11, 17, 5, 59))).toBe("octopus-advent-g-night");
    expect(shown(new Date(2026, 11, 18, 23, 59))).toBe("octopus-advent-g-night");
    expect(shown(new Date(2026, 11, 19, 5, 59))).toBe("octopus-seaside-xmas-night");
    expect(shown(new Date(2026, 11, 25, 23, 59))).toBe("octopus-seaside-xmas-night");
  });

  it("gives each Christmas window the four day parts of one octopus story: 雪山纜車, 極光露營, then 海邊聖誕", () => {
    const christmas = raw.filter((e) => e.start.startsWith("2026-12-") && e.end <= "2026-12-26T00:00");
    expect(christmas.map((e) => [e.id, e.start, e.end, e.schedule?.map((r) => [r.start, r.theme])])).toEqual([
      [
        "christmas-2026-gondola",
        "2026-12-14T00:00",
        "2026-12-17T00:00",
        [
          ["06:00", "octopus-advent-b-morning.theme.json"],
          ["11:30", "octopus-advent-b-noon.theme.json"],
          ["16:00", "octopus-advent-b-dusk.theme.json"],
          ["18:30", "octopus-advent-b-night.theme.json"],
        ],
      ],
      [
        "christmas-2026-aurora",
        "2026-12-17T00:00",
        "2026-12-19T00:00",
        [
          ["06:00", "octopus-advent-g-morning.theme.json"],
          ["11:30", "octopus-advent-g-noon.theme.json"],
          ["16:00", "octopus-advent-g-dusk.theme.json"],
          ["18:30", "octopus-advent-g-night.theme.json"],
        ],
      ],
      [
        "christmas-2026-seaside",
        "2026-12-19T00:00",
        "2026-12-26T00:00",
        [
          ["06:00", "octopus-seaside-xmas-morning.theme.json"],
          ["11:30", "octopus-seaside-xmas-noon.theme.json"],
          ["16:00", "octopus-seaside-xmas-dusk.theme.json"],
          ["18:30", "octopus-seaside-xmas-night.theme.json"],
        ],
      ],
    ]);
  });

  // Owner ruling (T-921): a seasonal theme, the Christmas octopus ones included, is shown only by
  // its window; no theme picker or set picker offers it.
  it("offers no seasonal theme, and no seasonal window's set, in the theme or set pickers", () => {
    const seasonalIds = raw.flatMap((e) => (e.schedule ? e.schedule.map((r) => themeIdOfFile(r.theme)) : [e.id]));
    const pickable = new Set<string>([
      ...PICKER_BUILTIN_THEMES.map((b) => b.id),
      ...BUILTIN_THEME_SETS.flatMap((set) => [set.id, ...set.dayParts.map((p) => p.theme)]),
    ]);
    expect(seasonalIds).toContain("octopus-advent-b-morning");
    expect(seasonalIds).toContain("octopus-advent-g-night");
    expect(seasonalIds).toContain("octopus-seaside-xmas-morning");
    expect(seasonalIds.filter((id) => pickable.has(id) || isBuiltinTheme(id) || isBundledBuiltinTheme(id))).toEqual([]);
    expect(BUILTIN_THEME_SETS.map((set) => set.id).filter((id) => id.startsWith("octopus-"))).toEqual([]);
  });

  it("gives every day part of one window the same wording", () => {
    for (const e of raw.filter((entry) => entry.schedule)) {
      const [first, ...rest] = e.schedule!.map((r) => (readThemesFile(r.theme) as ThemeBundle).wording);
      for (const [i, wording] of rest.entries()) {
        expect(wording, `${e.id} ${e.schedule![i + 1].theme}`).toEqual(first);
      }
    }
  });

  // A day part's bundle carries its file's stem; a one-file window's, the entry's id.
  const files = raw.flatMap((e) =>
    e.schedule
      ? e.schedule.map((r) => ({ file: r.theme, id: themeIdOfFile(r.theme) }))
      : [{ file: e.theme!, id: e.id }]
  );
  for (const { file, id } of files) {
    it(`${file} exists, passes the bundle grammar whole, wording included, and carries the id ${id}`, () => {
      const bundle = readThemesFile(file);
      const skipped: string[] = [];
      expect(validateThemeBundleWith(bundle, file, skipped, validateWording, validateBundleAvatars)).toBeNull();
      expect(skipped, "wording codes the app does not know").toEqual([]);
      expect((bundle as ThemeBundle).id).toBe(id);
    });

    it(`${file} loads through the app's own seasonal loader and carries the id ${id}`, async () => {
      const [w] = seasonalWindowsFrom(scheduleFrom(raw.filter((e) => e.theme === file || e.schedule?.some((r) => r.theme === file))), SEASONAL_THEME_FILES);
      expect((await w.load(w.schedule ? file : undefined)).id).toBe(id);
    });

    it(`${file} draws an icon for every nav tab once it draws any`, () => {
      const drawn = Object.keys((readThemesFile(file) as ThemeBundle).navIcons ?? {});
      const missing = drawn.length === 0 ? [] : NAV_TAB_KEYS.filter((key) => !drawn.includes(key));
      expect(missing).toEqual([]);
    });

    it(`${file} keeps the plain wording for the waits count`, () => {
      const { wording } = readThemesFile(file) as ThemeBundle;
      for (const locale of ["zh", "en"] as const) {
        const words = wording?.[locale] ?? {};
        for (const code of [
          "activity.waitsTailOne",
          "activity.waitsTailMany",
        ]) {
          expect(words[code], `${locale} ${code}`).toBeUndefined();
        }
      }
    });

    it(`${file} keeps every plain sentence whole, adding wording only before or after it`, () => {
      const { wording } = readThemesFile(file) as ThemeBundle;
      const plain = { zh, en };
      const rewritten: string[] = [];
      for (const locale of ["zh", "en"] as const) {
        for (const [code, text] of Object.entries(wording?.[locale] ?? {})) {
          if (RENAMEABLE_CODES.has(code)) continue;
          const original = readDictMessage(plain[locale], code);
          if (original === null || !containsAsWholeWords(text, original)) {
            rewritten.push(`${locale} ${code}: "${original}" → "${text}"`);
          }
        }
      }
      expect(rewritten).toEqual([]);
    });

    it(`${file} still validates once pruned to the pre-paint record`, () => {
      const bundle = readThemesFile(file) as ThemeBundle;
      expect(validateThemeBundleWith(paintRecordFor(bundle).bundle, file, undefined, null, null)).toBeNull();
    });
  }
});

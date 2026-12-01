import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import shipped from "../../../server/ocserverd/theme_sets.json" with { type: "json" };
import { PICKER_BUILTIN_THEMES } from "./themeBundleCore";
import {
  BUILTIN_THEME_SETS,
  DEFAULT_THEME_SCHEDULE,
  availableThemeSets,
  canonicalThemeSet,
  newCustomThemeSetId,
  parseThemeSetFile,
  sameThemeSet,
  serializeThemeSetFile,
  themeSetProblem,
  type ThemeSet,
} from "./themeSets";

const THEMES_DIR = resolve(__dirname, "../../../themes");

const HARBOUR = {
  id: "harbour",
  name: { zh: "港口", en: "Harbour" },
  dayParts: [
    { start: "07:00", theme: "office-light" },
    { start: "19:00", theme: "office" },
  ],
};

describe("themeSetProblem", () => {
  it("accepts a set with an id, both names and 2 to 6 day parts", () => {
    expect(themeSetProblem(HARBOUR)).toBeNull();
  });

  it("refuses a malformed set in the server's own words", () => {
    const [a, b] = HARBOUR.dayParts;
    const cases: [ThemeSet, string][] = [
      [{ ...HARBOUR, id: "Harbour" }, 'theme set id must match ^[a-z0-9][a-z0-9-]{1,63}$ (got "Harbour")'],
      [{ ...HARBOUR, name: { zh: "港口", en: " " } }, 'theme set "harbour": name.en must be 1..80 visible characters'],
      [{ ...HARBOUR, name: { zh: "x".repeat(81), en: "H" } }, 'theme set "harbour": name.zh must be 1..80 visible characters'],
      [{ ...HARBOUR, name: { zh: "港\u200b口", en: "H" } }, 'theme set "harbour": name.zh must be 1..80 visible characters'],
      [{ ...HARBOUR, dayParts: [a] }, 'theme set "harbour": day_parts must have 2 to 6 entries'],
      [{ ...HARBOUR, dayParts: [] }, 'theme set "harbour": day_parts must have 2 to 6 entries'],
      [
        { ...HARBOUR, dayParts: [{ start: "24:00", theme: "office" }, b] },
        'theme set "harbour": day_parts start must be HH:MM, 00:00 through 23:59: "24:00"',
      ],
      [
        { ...HARBOUR, dayParts: [a, { start: "07:00", theme: "office" }] },
        'theme set "harbour": day_parts starts must be unique: "07:00" appears twice',
      ],
      [{ ...HARBOUR, dayParts: [a, { start: "20:00", theme: "" }] }, 'theme set "harbour": day_parts theme must not be empty'],
    ];
    for (const [set, problem] of cases) expect(themeSetProblem(set), JSON.stringify(set)).toBe(problem);
  });
});

describe("canonicalThemeSet", () => {
  it("trims the names and sorts the day parts by start", () => {
    expect(
      canonicalThemeSet({ ...HARBOUR, name: { zh: " 港口 ", en: "Harbour " }, dayParts: [...HARBOUR.dayParts].reverse() })
    ).toEqual(HARBOUR);
  });
});

describe("newCustomThemeSetId", () => {
  afterEach(() => vi.restoreAllMocks());

  it("is set- and 8 random base36 characters, a valid set id, drawn again while a listed set holds it", () => {
    const draws = [new Uint8Array(8).fill(0), new Uint8Array([10, 11, 12, 13, 14, 15, 35, 36])];
    vi.spyOn(crypto, "getRandomValues").mockImplementation((a) => {
      (a as Uint8Array).set(draws.shift()!);
      return a;
    });
    const id = newCustomThemeSetId(["office", "set-00000000"]);
    expect(id).toBe("set-abcdefz0");
    expect(themeSetProblem({ ...HARBOUR, id })).toBeNull();
  });
});

describe("serializeThemeSetFile", () => {
  it("writes the set as its PUT body without builtin beside the themes, and parseThemeSetFile reads it back", () => {
    const dusk = { id: "dusk", name: "黃昏", colors: { "--color-bg": "#0a0b0c" } };
    const text = serializeThemeSetFile({ ...HARBOUR, builtin: false } as ThemeSet, [dusk]);
    expect(JSON.parse(text)).toEqual({
      set: { id: "harbour", name: HARBOUR.name, day_parts: HARBOUR.dayParts },
      themes: [dusk],
    });
    expect(parseThemeSetFile(text)).toEqual({ set: HARBOUR, themes: [dusk] });
  });

  it("reads a file holding only the set as one with no themes, and refuses what is not a set file", () => {
    const plain = JSON.stringify({ id: "harbour", name: HARBOUR.name, day_parts: HARBOUR.dayParts });
    expect(parseThemeSetFile(plain)).toEqual({ set: HARBOUR, themes: [] });
    expect(parseThemeSetFile("not json")).toBeNull();
    expect(parseThemeSetFile("[]")).toBeNull();
    expect(parseThemeSetFile(JSON.stringify({ set: [], themes: [] }))).toBeNull();
    expect(parseThemeSetFile(JSON.stringify({ set: {}, themes: {} }))).toBeNull();
  });
});

describe("sameThemeSet", () => {
  it("compares the canonical sets: trimmed names and sorted day parts match, another name does not", () => {
    const shuffled = { ...HARBOUR, name: { zh: " 港口", en: "Harbour" }, dayParts: [...HARBOUR.dayParts].reverse() };
    expect(sameThemeSet(HARBOUR, shuffled)).toBe(true);
    expect(sameThemeSet(HARBOUR, { ...HARBOUR, name: { zh: "港", en: "Harbour" } })).toBe(false);
  });
});

describe("availableThemeSets", () => {
  it("lists only the sets whose every theme exists", () => {
    const octopus = {
      id: "octopus",
      name: { zh: "小章魚", en: "Octopus" },
      dayParts: [
        { start: "06:00", theme: "octopus-day" },
        { start: "18:00", theme: "office" },
      ],
    };
    const exists = (id: string) => id === "office" || id === "office-light";
    expect(availableThemeSets([HARBOUR, octopus], exists)).toEqual([HARBOUR]);
  });
});

describe("BUILTIN_THEME_SETS", () => {
  it("keeps every shipped entry, each well-formed under a unique id", () => {
    for (const raw of shipped) {
      const set = { id: raw.id, name: raw.name, dayParts: raw.day_parts };
      expect(themeSetProblem(set), JSON.stringify(raw)).toBeNull();
    }
    expect(new Set(shipped.map((raw) => raw.id)).size).toBe(shipped.length);
    expect(BUILTIN_THEME_SETS).toHaveLength(shipped.length);
  });

  it("builds each shipped set from built-in themes that ship a theme file", () => {
    const builtinIds = PICKER_BUILTIN_THEMES.map((b) => b.id as string);
    for (const set of BUILTIN_THEME_SETS) {
      for (const { theme } of set.dayParts) {
        expect(builtinIds, `${set.id}: ${theme}`).toContain(theme);
        expect(existsSync(resolve(THEMES_DIR, `${theme}.theme.json`)), `${set.id}: ${theme}`).toBe(true);
      }
    }
  });

  it("makes the default schedule the OffiCraft Illustrated set's four day parts", () => {
    expect(DEFAULT_THEME_SCHEDULE).toEqual([
      { start: "06:00", theme: "officraft-illustrated-morning" },
      { start: "11:30", theme: "officraft-illustrated-noon" },
      { start: "16:00", theme: "officraft-illustrated-dusk" },
      { start: "18:30", theme: "officraft-illustrated-night" },
    ]);
  });
});

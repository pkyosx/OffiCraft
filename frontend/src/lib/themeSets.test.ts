import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import shipped from "../../../server/ocserverd/theme_sets.json" with { type: "json" };
import { PICKER_BUILTIN_THEMES } from "./themeBundleCore";
import { DEFAULT_THEME_SCHEDULE, DEFAULT_THEME_SET } from "./themeSchedule";
import { BUILTIN_THEME_SETS, availableThemeSets, themeSetProblem, themeSetsFrom } from "./themeSets";

const THEMES_DIR = resolve(__dirname, "../../../themes");

const HARBOUR_RAW = {
  id: "harbour",
  name: { zh: "港口", en: "Harbour" },
  day_parts: [
    { start: "07:00", theme: "office-light" },
    { start: "19:00", theme: "office" },
  ],
};
const HARBOUR = { id: HARBOUR_RAW.id, name: HARBOUR_RAW.name, dayParts: HARBOUR_RAW.day_parts };

describe("themeSetProblem", () => {
  it("accepts a set with id, both names and day parts", () => {
    expect(themeSetProblem(HARBOUR_RAW)).toBeNull();
  });

  it("names what is wrong with a malformed set", () => {
    const [a, b] = HARBOUR_RAW.day_parts;
    const cases: [unknown, string][] = [
      [[], "not an object"],
      [{ ...HARBOUR_RAW, extra: 1 }, "needs exactly id, name and day_parts"],
      [{ ...HARBOUR_RAW, id: "Harbour" }, "id must be lowercase letters, digits and dashes"],
      [{ ...HARBOUR_RAW, name: "Harbour" }, "name needs exactly zh and en"],
      [{ ...HARBOUR_RAW, name: { zh: "港口" } }, "name needs exactly zh and en"],
      [{ ...HARBOUR_RAW, name: { zh: "港口", en: " " } }, "name.zh and name.en must be non-empty"],
      [{ ...HARBOUR_RAW, day_parts: {} }, "day_parts must be a list"],
      [{ ...HARBOUR_RAW, day_parts: [{ start: "07:00" }] }, "each day part needs exactly start and theme"],
      [
        { ...HARBOUR_RAW, day_parts: [{ start: "07:00", theme: "office.theme.json" }, b] },
        "each day part's start is HH:MM and its theme is a theme id",
      ],
      [{ ...HARBOUR_RAW, day_parts: [a] }, "day_parts must have 2 to 6 rows"],
      [{ ...HARBOUR_RAW, day_parts: [] }, "day_parts must have 2 to 6 rows"],
      [
        { ...HARBOUR_RAW, day_parts: [{ start: "24:00", theme: "office" }, b] },
        "day part starts must be HH:MM, 00:00 through 23:59",
      ],
      [{ ...HARBOUR_RAW, day_parts: [a, { start: "07:00", theme: "office" }] }, "day part starts must be unique"],
    ];
    for (const [raw, problem] of cases) expect(themeSetProblem(raw), JSON.stringify(raw)).toBe(problem);
  });
});

describe("themeSetsFrom", () => {
  it("keeps the well-formed sets with their day parts sorted by start, and the first of a repeated id", () => {
    expect(
      themeSetsFrom([
        { ...HARBOUR_RAW, day_parts: [...HARBOUR_RAW.day_parts].reverse() },
        { ...HARBOUR_RAW, name: { zh: "二號港", en: "Second harbour" } },
        { id: "broken" },
      ])
    ).toEqual([HARBOUR]);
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
    for (const raw of shipped) expect(themeSetProblem(raw), JSON.stringify(raw)).toBeNull();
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

  it("makes the default set exactly the default schedule", () => {
    expect(BUILTIN_THEME_SETS.find((s) => s.id === DEFAULT_THEME_SET)?.dayParts).toEqual(DEFAULT_THEME_SCHEDULE);
  });
});

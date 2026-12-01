import { describe, expect, it, vi } from "vitest";
import { MAX_CUSTOM_THEMES, type ThemeBundle } from "./themeBundle";
import { planThemeSetImport } from "./themeSetImport";
import { BUILTIN_THEME_SETS, MAX_CUSTOM_THEME_SETS, type ThemeSetItem } from "./themeSets";

vi.mock("./themeBundle", async (importOriginal) => {
  const real = await importOriginal<typeof import("./themeBundle")>();
  return { ...real, RESERVED_THEME_IDS: [...real.RESERVED_THEME_IDS, "harvest"] };
});

const DUSK = { id: "custom-1", name: "黃昏", colors: { "--color-bg": "#222222", "--color-text": "#eeeeee" } };
const TRIP = {
  id: "set-abcdefgh",
  name: { zh: "出差", en: "Trip" },
  dayParts: [
    { start: "06:00", theme: "office-light" },
    { start: "18:00", theme: "custom-1" },
  ],
};
const OFFICE_SET: ThemeSetItem = { ...BUILTIN_THEME_SETS[0], builtin: true };

function station(themes: ThemeBundle[], sets: ThemeSetItem[] = [OFFICE_SET]) {
  return {
    themes: themes.map(({ id, name }) => ({ id, name })),
    sets,
    loadTheme: async (id: string) => {
      const found = themes.find((t) => t.id === id);
      if (!found) throw new Error(`no theme ${id}`);
      return found;
    },
  };
}

describe("planThemeSetImport", () => {
  it("a file whose clashing theme was put under a fresh id before reuses that copy and says the set is already here", async () => {
    const theirs = { ...DUSK, colors: { "--color-bg": "#010203" } };
    const first = await planThemeSetImport({ set: TRIP, themes: [DUSK] }, station([theirs]));
    expect(first).toMatchObject({ kind: "write", create: [{ ...DUSK, id: "custom-2" }] });
    if (first.kind !== "write") throw new Error("not a write");

    const after = station([theirs, ...first.create], [OFFICE_SET, { ...first.set, builtin: false }]);
    expect(await planThemeSetImport({ set: TRIP, themes: [DUSK] }, after)).toEqual({ kind: "duplicate" });
  });

  it("a set identical to one here under another id is already here", async () => {
    const here = { ...TRIP, id: "set-zzzzzzzz", builtin: false };
    expect(await planThemeSetImport({ set: TRIP, themes: [DUSK] }, station([DUSK], [OFFICE_SET, here]))).toEqual({
      kind: "duplicate",
    });
  });

  it("a station theme equal but for key order is reused", async () => {
    const reordered = { colors: { "--color-text": "#eeeeee", "--color-bg": "#222222" }, name: DUSK.name, id: DUSK.id };
    expect(await planThemeSetImport({ set: TRIP, themes: [DUSK] }, station([reordered]))).toMatchObject({
      kind: "write",
      create: [],
      set: { dayParts: TRIP.dayParts },
    });
  });

  it("a station theme that cannot be read refuses the import", async () => {
    const here = station([{ ...DUSK, colors: { "--color-bg": "#010203" } }]);
    const unreadable = { ...here, loadTheme: async () => Promise.reject(new Error("offline")) };
    await expect(planThemeSetImport({ set: TRIP, themes: [DUSK] }, unreadable)).rejects.toThrow("offline");
  });

  it("a theme listed twice in the file is refused", async () => {
    expect(await planThemeSetImport({ set: TRIP, themes: [DUSK, DUSK] }, station([]))).toEqual({
      kind: "refused",
      refusal: { kind: "theme-listed-twice", theme: "custom-1" },
    });
  });

  it("a theme under a reserved id is refused", async () => {
    const reserved = { ...DUSK, id: "harvest" };
    expect(await planThemeSetImport({ set: TRIP, themes: [reserved] }, station([]))).toEqual({
      kind: "refused",
      refusal: { kind: "theme-reserved-id", theme: "harvest" },
    });
  });

  it("reaching the custom theme limit exactly is allowed and going over it is refused", async () => {
    const filler = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `t-${i}`, name: `t${i}`, colors: { "--color-bg": "#111111" } }));
    expect(await planThemeSetImport({ set: TRIP, themes: [DUSK] }, station(filler(MAX_CUSTOM_THEMES - 1)))).toMatchObject({
      kind: "write",
    });
    expect(await planThemeSetImport({ set: TRIP, themes: [DUSK] }, station(filler(MAX_CUSTOM_THEMES)))).toEqual({
      kind: "refused",
      refusal: { kind: "theme-limit", adding: 1 },
    });
  });

  it("one custom set short of the limit is allowed and at the limit the import is refused", async () => {
    const sets = (n: number): ThemeSetItem[] => [
      OFFICE_SET,
      ...Array.from({ length: n }, (_, i) => ({ ...TRIP, id: `s-${i}`, name: { zh: `s${i}`, en: `s${i}` }, builtin: false })),
    ];
    expect(await planThemeSetImport({ set: TRIP, themes: [DUSK] }, station([], sets(MAX_CUSTOM_THEME_SETS - 1)))).toMatchObject({
      kind: "write",
    });
    expect(await planThemeSetImport({ set: TRIP, themes: [DUSK] }, station([], sets(MAX_CUSTOM_THEME_SETS)))).toEqual({
      kind: "refused",
      refusal: { kind: "set-limit" },
    });
  });

  it("hands back the unknown wording codes dropped from the themes it creates", async () => {
    const worded = { ...DUSK, wording: { zh: { "nav.tasks": "任務榜", "not.a.real.code": "x" } } };
    expect(await planThemeSetImport({ set: TRIP, themes: [worded] }, station([]))).toMatchObject({
      kind: "write",
      create: [{ id: "custom-1", wording: { zh: { "nav.tasks": "任務榜" } } }],
      skippedWording: ["not.a.real.code"],
    });
  });
});

// Mock adapter parity for the dual-layer display prefs (settings; T-0b41-p2):
// "" out of the box, a PATCH persists within the session (so a reload reads it
// back), an out-of-enum value 422s (writing nothing), and an empty value clears
// it. Mirrors the owner-nickname (owner_name) mock parity. Like owner_name these
// never enter the agent read path, so there is no global-context leg.
//
// T-83ef: `custom_themes` is gone from BOTH faces of /api/settings — the bundles
// are their own resource now. Every claim about SAVING / READING / DELETING a
// bundle moved verbatim to `mock.themes.test.ts`; what stays here is what
// settings still owns: WHICH theme is active, and validating that id against the
// theme store.

import { describe, it, expect, beforeEach } from "vitest";
import { mockApi, __resetMock } from "./mock";
import { ApiError } from "./errors";

describe("mock settings — display prefs (display_theme / display_language)", () => {
  beforeEach(() => __resetMock());

  it("starts like a fresh server: the OffiCraft Illustrated morning display theme following its set, and language \"\" in settings and the auth status", async () => {
    const s = await mockApi.getServerSettings();
    expect(s.displayTheme).toBe("officraft-illustrated-morning");
    expect(s.displayThemeSet).toBe("officraft-illustrated");
    expect(s.displayThemeSchedule).toEqual([
      { start: "06:00", theme: "officraft-illustrated-morning" },
      { start: "11:30", theme: "officraft-illustrated-noon" },
      { start: "16:00", theme: "officraft-illustrated-dusk" },
      { start: "18:30", theme: "officraft-illustrated-night" },
    ]);
    expect(s.displayLanguage).toBe("");
    expect((await mockApi.getAuthStatus()).displayLanguage).toBe("");
  });

  it("PATCHes display prefs and reads them back durably, the language also from the auth status", async () => {
    const s = await mockApi.patchServerSettings({
      displayTheme: "office",
      displayLanguage: "en",
    });
    expect(s.displayTheme).toBe("office");
    expect(s.displayLanguage).toBe("en");
    const again = await mockApi.getServerSettings();
    expect(again.displayTheme).toBe("office");
    expect(again.displayLanguage).toBe("en");
    expect((await mockApi.getAuthStatus()).displayLanguage).toBe("en");
  });

  it("422s an out-of-enum display_theme, writing nothing", async () => {
    await expect(
      mockApi.patchServerSettings({ displayTheme: "neon" })
    ).rejects.toBeInstanceOf(ApiError);
    const s = await mockApi.getServerSettings();
    expect(s.displayTheme).toBe("officraft-illustrated-morning"); // unchanged
  });

  it("422s an out-of-enum display_language, writing nothing", async () => {
    await expect(
      mockApi.patchServerSettings({ displayLanguage: "fr" })
    ).rejects.toBeInstanceOf(ApiError);
    const s = await mockApi.getServerSettings();
    expect(s.displayLanguage).toBe(""); // unchanged
  });

  it("clears a display pref back to \"\" on an empty patch value", async () => {
    await mockApi.patchServerSettings({ displayTheme: "office" });
    const cleared = await mockApi.patchServerSettings({ displayTheme: "" });
    expect(cleared.displayTheme).toBe("");
  });

  it("lets display_theme point at a SAVED theme id (settings validates against the theme store)", async () => {
    // The bundles now live in their own resource (T-83ef) — settings only holds
    // WHICH one is active, and validates that id against that store.
    await mockApi.putTheme({
      id: "midnight",
      name: "Midnight",
      colors: { "--color-bg": "#101018", "--color-accent": "transparent" },
    });
    const s = await mockApi.patchServerSettings({ displayTheme: "midnight" });
    expect(s.displayTheme).toBe("midnight");
    expect((await mockApi.getServerSettings()).displayTheme).toBe("midnight");
  });

  it("422s a display_theme pointing at a non-existent custom id", async () => {
    await expect(
      mockApi.patchServerSettings({ displayTheme: "ghost" })
    ).rejects.toBeInstanceOf(ApiError);
  });

  it("defaults display_wide to false (the shipped narrow column) and display_seasonal_theme to true", async () => {
    const s = await mockApi.getServerSettings();
    expect(s.displayWide).toBe(false);
    expect(s.displaySeasonalTheme).toBe(true);
  });

  it("PATCHes display_wide both ways and reads it back durably", async () => {
    let s = await mockApi.patchServerSettings({ displayWide: true });
    expect(s.displayWide).toBe(true);
    expect((await mockApi.getServerSettings()).displayWide).toBe(true);

    s = await mockApi.patchServerSettings({ displayWide: false });
    expect(s.displayWide).toBe(false);
    expect((await mockApi.getServerSettings()).displayWide).toBe(false);
  });

  it("PATCHes display_seasonal_theme both ways and reads it back durably", async () => {
    let s = await mockApi.patchServerSettings({ displaySeasonalTheme: false });
    expect(s.displaySeasonalTheme).toBe(false);
    expect((await mockApi.getServerSettings()).displaySeasonalTheme).toBe(false);

    s = await mockApi.patchServerSettings({ displaySeasonalTheme: true });
    expect(s.displaySeasonalTheme).toBe(true);
    expect((await mockApi.getServerSettings()).displaySeasonalTheme).toBe(true);
  });

  it("PATCHes display_theme_schedule, reads it back sorted, and refuses one the server would refuse", async () => {
    await mockApi.putTheme({ id: "dusk", name: "Dusk", colors: { "--color-bg": "#101418" } });
    const s = await mockApi.patchServerSettings({
      displayThemeSchedule: [
        { start: "19:00", theme: "dusk" },
        { start: "07:00", theme: "office-light" },
      ],
    });
    const sorted = [
      { start: "07:00", theme: "office-light" },
      { start: "19:00", theme: "dusk" },
    ];
    expect(s.displayThemeSchedule).toEqual(sorted);
    expect((await mockApi.getServerSettings()).displayThemeSchedule).toEqual(sorted);

    for (const bad of [
      [{ start: "07:00", theme: "office" }],
      [{ start: "07:00", theme: "office" }, { start: "07:00", theme: "dusk" }],
      [{ start: "07:00", theme: "office" }, { start: "19:00", theme: "ghost" }],
    ]) {
      await expect(mockApi.patchServerSettings({ displayThemeSchedule: bad })).rejects.toMatchObject({
        status: 422,
      });
    }
    expect((await mockApi.getServerSettings()).displayThemeSchedule).toEqual(sorted);
  });

  it("leaves display_wide and display_seasonal_theme alone when the patch omits them (PATCH semantics)", async () => {
    await mockApi.patchServerSettings({ displayWide: true, displaySeasonalTheme: false });
    const s = await mockApi.patchServerSettings({ displayLanguage: "en" });
    expect(s.displayWide).toBe(true);
    expect(s.displaySeasonalTheme).toBe(false);
  });
});

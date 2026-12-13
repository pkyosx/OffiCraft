import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bundledBuiltinThemeLoaderFrom, loadBundledBuiltinTheme } from "./bundledBuiltinThemes";
import { BUNDLED_BUILTIN_THEMES, NAV_TAB_KEYS, validateThemeBundleWith, type ThemeBundle } from "./themeBundleCore";
import { validateWording } from "./themeWording";
import { validateBundleAvatars } from "./themeAvatars";
import { validateThemeBundle } from "./themeBundle";
import { paintRecordFor } from "./themePaint";
import { I18nProvider, useI18n } from "../i18n";
import { __resetMock, __setMockNoAppearance } from "../api/mock";
import { TOKEN_KEY } from "../api/auth";
import { Avatar } from "../components/Avatar";

const THEMES_DIR = resolve(__dirname, "../../../themes");

const DESK_THEME_IDS = ["modern-office-desk-day", "modern-office-desk-dusk", "modern-office-desk-night"];
// The built-in sets whose themes draw each role in each state.
const STATE_AVATAR_SETS: Record<string, string[]> = {
  "officraft-illustrated": [
    "officraft-illustrated-morning",
    "officraft-illustrated-noon",
    "officraft-illustrated-dusk",
    "officraft-illustrated-night",
  ],
  "octopus-advent-b": [
    "octopus-advent-b-morning",
    "octopus-advent-b-noon",
    "octopus-advent-b-dusk",
    "octopus-advent-b-night",
  ],
  "octopus-advent-g": [
    "octopus-advent-g-morning",
    "octopus-advent-g-noon",
    "octopus-advent-g-dusk",
    "octopus-advent-g-night",
  ],
};

describe("bundledBuiltinThemeLoaderFrom", () => {
  const day: ThemeBundle = { id: "modern-office-desk-day", name: "Day", colors: {} };

  it("loads only the file of the built-in asked for", async () => {
    const dayFile = vi.fn(() => Promise.resolve(day));
    const nightFile = vi.fn(() => Promise.resolve(day));
    const load = bundledBuiltinThemeLoaderFrom({
      "../../../themes/modern-office-desk-day.theme.json": dayFile,
      "../../../themes/modern-office-desk-night.theme.json": nightFile,
    });

    await expect(load("modern-office-desk-day")).resolves.toBe(day);
    expect(dayFile).toHaveBeenCalledTimes(1);
    expect(nightFile).not.toHaveBeenCalled();
  });

  it("rejects an id that is not a bundled built-in, even when a file by that name exists", async () => {
    const load = bundledBuiltinThemeLoaderFrom({
      "../../../themes/halloween-2026.theme.json": () => Promise.resolve(day),
    });
    await expect(load("halloween-2026")).rejects.toThrow("built-in theme file not found");
  });
});

function pngHeader(dataUrl: string) {
  const bytes = Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ""), "base64");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), colorType: bytes[25] };
}

describe("the shipped bundled built-in themes", () => {
  const deskAvatars = DESK_THEME_IDS.map(
    (id) =>
      (JSON.parse(readFileSync(resolve(THEMES_DIR, `${id}.theme.json`), "utf8")) as ThemeBundle).avatars
  );

  it("the desk themes all draw the assistant as one square opaque PNG and the CEO with one same PNG", () => {
    const deskAssistants = deskAvatars.map((avatars) => avatars?.assistant);
    expect(new Set(deskAssistants).size).toBe(1);
    const [assistant] = deskAssistants;
    expect(assistant).toMatch(/^data:image\/png;base64,/);
    expect(pngHeader(assistant!)).toEqual({ width: 128, height: 128, colorType: 2 });
    const deskOwners = deskAvatars.map((avatars) => avatars?.owner);
    expect(new Set(deskOwners).size).toBe(1);
    expect(deskOwners[0]).toMatch(/^data:image\/png;base64,/);
  });

  for (const { id } of BUNDLED_BUILTIN_THEMES) {
    const bundle = JSON.parse(
      readFileSync(resolve(THEMES_DIR, `${id}.theme.json`), "utf8")
    ) as ThemeBundle;

    it(`${id} loads through the app's own loader and carries its id`, async () => {
      expect((await loadBundledBuiltinTheme(id)).id).toBe(id);
    });

    it(`${id} passes the bundle grammar whole once its built-in id is admitted`, () => {
      const skipped: string[] = [];
      expect(
        validateThemeBundleWith(bundle, id, skipped, validateWording, validateBundleAvatars, { allowBundledBuiltinId: true })
      ).toBeNull();
      expect(skipped).toEqual([]);
    });

    it(`${id} draws an icon for every nav tab once it draws any`, () => {
      const drawn = Object.keys(bundle.navIcons ?? {});
      const missing = drawn.length === 0 ? [] : NAV_TAB_KEYS.filter((key) => !drawn.includes(key));
      expect(missing).toEqual([]);
    });

    it(`${id} validates as the pre-paint record`, () => {
      expect(
        validateThemeBundleWith(paintRecordFor(bundle).bundle, id, undefined, null, null, {
          allowBundledBuiltinId: true,
        })
      ).toBeNull();
    });

    it(`a custom theme under ${id} is refused as a built-in's id`, () => {
      expect(validateThemeBundle({ ...bundle, name: "copy" })).toBe(
        `theme: id "${id}" is reserved for a built-in theme`
      );
    });
  }

  const ROLE_STATES = [
    ["staff", "idle"],
    ["staff", "waiting"],
    ["staff", "busy"],
    ["outsource", "idle"],
    ["outsource", "waiting"],
    ["outsource", "busy"],
    ["assistant", "idle"],
    ["assistant", "waiting"],
    ["assistant", "busy"],
  ] as const;

  for (const [setId, ids] of Object.entries(STATE_AVATAR_SETS)) {
  it(`the ${setId} themes all draw each role, and each role in each state, with one same picture`, () => {
    const themes = ids.map(
      (id) => JSON.parse(readFileSync(resolve(THEMES_DIR, `${id}.theme.json`), "utf8")) as ThemeBundle
    );
    const slots = [
      ...(["staff", "outsource", "assistant"] as const).map((kind) => ({
        slot: kind,
        pictures: themes.map((bundle) => bundle.avatars?.[kind]),
      })),
      ...ROLE_STATES.map(([kind, state]) => ({
        slot: `${kind} ${state}`,
        pictures: themes.map((bundle) => bundle.avatarStates?.[kind]?.[state]),
      })),
    ];
    for (const { slot, pictures } of slots) {
      expect(new Set(pictures).size, slot).toBe(1);
      expect(pictures[0], slot).toMatch(/^data:image\//);
    }
  });
  }

  afterEach(() => {
    cleanup();
    localStorage.clear();
    for (const { name } of Array.from(document.documentElement.attributes)) {
      document.documentElement.removeAttribute(name);
    }
  });

  for (const id of Object.values(STATE_AVATAR_SETS).flat()) {
    it(`under ${id}, a member with no image of their own shows the theme's picture for their role and state, a different one for each`, async () => {
      const bundle = JSON.parse(
        readFileSync(resolve(THEMES_DIR, `${id}.theme.json`), "utf8")
      ) as ThemeBundle;
      __resetMock();
      __setMockNoAppearance();
      localStorage.clear();
      localStorage.setItem(TOKEN_KEY, "live-owner-token");
      let ctx = null as unknown as ReturnType<typeof useI18n>;
      function Capture() {
        ctx = useI18n();
        return null;
      }
      let view!: ReturnType<typeof render>;
      await act(async () => {
        view = render(
          createElement(
            I18nProvider,
            null,
            createElement(Capture),
            ...ROLE_STATES.map(([kind, state]) =>
              createElement(
                "div",
                { key: `${kind}-${state}`, "data-testid": `${kind}-${state}` },
                createElement(Avatar, { kind, state })
              )
            )
          )
        );
      });
      act(() => ctx.setTheme(id));
      await waitFor(() => expect(ctx.shownThemeBundle?.id).toBe(id));

      const shownAll = ROLE_STATES.map(([kind, state]) => {
        const shown = view
          .getByTestId(`${kind}-${state}`)
          .querySelector("img.avatar__img")
          ?.getAttribute("src");
        expect(shown, `${kind} ${state}`).toBe(bundle.avatarStates?.[kind]?.[state]);
        expect(shown, `${kind} ${state}`).not.toBe(bundle.avatars?.[kind]);
        return shown;
      });
      expect(new Set(shownAll).size).toBe(9);
    });
  }
});

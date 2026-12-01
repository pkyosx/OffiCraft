// T-3738 visual guards for 設定 › 主題管理 (ThemeSettings list view):
//
//   ① the GROUP HEADINGS (內建 / 自訂) clear WCAG AA (≥4.5:1) UNDER EVERY BUILT-IN
//      THEME — the heading is the only 內建/自訂 label, so its legibility is
//      the whole label's legibility.
//      The shipped contrast is a COMPUTED-COLOUR fact jsdom cannot see: we
//      sample the rendered foreground/background colour off each heading,
//      composite it down to an opaque colour, and compute the WCAG ratio.
//      Round 8 pointed the colour at the pack-settable --color-text-muted
//      (owner: a pack may decide its own colours), so this measures what WE
//      ship, not what an imported pack does to itself.
//   ② the built-in rows and a custom row line up their trailing action
//      column at 390 and 1280 — a built-in row carries the SAME three icon
//      buttons for alignment; its download is active (owner: 辦公室主題不用擋
//      下載) while edit/delete stay inert placeholders, so both rows flush their
//      action buttons to the same right edge.
//
// Both are proven against the REAL app CSS + real ancestor chain (.app__main),
// with a custom theme seeded the way production seeds it (see the story).
import {
  test,
  expect,
  type ComponentFixtures,
} from "@playwright/experimental-ct-react";
import type { Page } from "@playwright/test";
import { ThemeSettingsListStory } from "./stories/ThemeSettingsListStory";
import { BUILTIN_THEME_IDS, expectBuiltinApplied } from "./builtinThemes";
import { PICKER_BUILTIN_THEMES, type BuiltinThemeId } from "../src/lib/themeBundleCore";

const SHOTS = process.env.THEME_SET_SHOTS_DIR;

// ── colour helpers (run in Node, on strings pulled from getComputedStyle) ──
type Rgba = { r: number; g: number; b: number; a: number };

function parseColor(s: string): Rgba {
  const rgb = s.match(/rgba?\(([^)]+)\)/i);
  if (rgb) {
    const parts = rgb[1].split(/[,/]/).map((x) => x.trim());
    return {
      r: parseFloat(parts[0]),
      g: parseFloat(parts[1]),
      b: parseFloat(parts[2]),
      a: parts[3] !== undefined ? parseFloat(parts[3]) : 1,
    };
  }
  // color(srgb r g b / a) — channels are 0..1 fractions.
  const srgb = s.match(/color\(\s*srgb\s+([^)]+)\)/i);
  if (srgb) {
    const [chans, alpha] = srgb[1].split("/").map((x) => x.trim());
    const c = chans.split(/\s+/).map((x) => parseFloat(x));
    return {
      r: c[0] * 255,
      g: c[1] * 255,
      b: c[2] * 255,
      a: alpha !== undefined ? parseFloat(alpha) : 1,
    };
  }
  throw new Error(`unparseable colour: ${s}`);
}

// Composite a (possibly translucent) colour over an opaque backdrop (src-over).
function over(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function relLuminance({ r, g, b }: Rgba): number {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(fg: Rgba, bg: Rgba): number {
  const l1 = relLuminance(fg);
  const l2 = relLuminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

// Pull the rendered foreground colour and the effective (composited-to-opaque)
// background colour of an element, walking up the ancestor chain to resolve any
// translucency — so the ratio reflects the pixels actually painted.
async function sampleColours(cmp: import("@playwright/test").Locator) {
  const { fgStr, bgLayers } = await cmp.evaluate((el) => {
    const c = getComputedStyle(el).color;
    const layers: string[] = [];
    let node: HTMLElement | null = el as HTMLElement;
    while (node) {
      layers.push(getComputedStyle(node).backgroundColor);
      node = node.parentElement;
    }
    return { fgStr: c, bgLayers: layers };
  });
  const fg = parseColor(fgStr);
  // Fold the background layers from the outermost opaque one inward.
  let bg: Rgba = { r: 25, g: 28, b: 36, a: 1 }; // office --color-bg backstop
  for (let i = bgLayers.length - 1; i >= 0; i--) {
    const layer = parseColor(bgLayers[i]);
    if (layer.a === 0) continue;
    bg = over(layer, bg);
  }
  return { fg, bg, ratio: contrast(fg, bg) };
}

async function mountSeeded(
  mount: ComponentFixtures["mount"],
  page: Page,
  width: number,
  builtin: BuiltinThemeId = "office",
) {
  await page.setViewportSize({ width, height: 900 });
  const cmp = await mount(<ThemeSettingsListStory builtin={builtin} />);
  await cmp.getByTestId("seed").click();
  // The reconcile adds the custom row, which is what mints the 自訂 group; the
  // 套組 group is always there.
  await expect(cmp.locator(".ts-group-head")).toHaveCount(3);
  await expect(cmp.getByTestId("theme-set-row")).toHaveCount(2);
  await expect(page.locator("html")).toHaveAttribute("data-theme", builtin);
  return cmp;
}

for (const width of [390, 1280, 1440]) {
  for (const theme of BUILTIN_THEME_IDS) {
    for (const [group, testId] of [
      ["內建", "ts-group-builtin"],
      ["自訂", "ts-group-custom"],
      ["套組", "ts-group-sets"],
    ] as const) {
      test(`width ${width} ${theme}: ${group} group heading clears WCAG AA (≥4.5:1)`, async ({ mount, page }) => {
        const cmp = await mountSeeded(mount, page, width, theme);
        const { ratio } = await sampleColours(cmp.getByTestId(testId));
        await expectBuiltinApplied(page, theme);
        expect(ratio).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  test(`width ${width}: built-in and custom rows, themes and sets, align their action column`, async ({ mount, page }) => {
    const cmp = await mountSeeded(mount, page, width);
    const rows = cmp.locator(".ts-library .ts-list > .ts-row");
    await expect(rows).toHaveCount(PICKER_BUILTIN_THEMES.length + 1 + 2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (SHOTS) {
      await cmp.getByTestId("theme-library").scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/theme-library-${width}.png`, fullPage: true });
    }

    const rects = await rows.evaluateAll((els) =>
      els.map((row) =>
        Array.from(row.querySelectorAll(".ts-icon-btn")).map((b) => {
          const r = b.getBoundingClientRect();
          return { left: r.left, right: r.right };
        })
      )
    );
    const custom = rects[rects.length - 1];
    expect(custom.length).toBe(3);

    for (const builtin of rects.slice(0, -1)) {
      // A built-in row carries the SAME count of action buttons as the custom
      // row — this is what makes the columns line up.
      expect(builtin.length).toBe(3);

      // Each of the three columns lines up left AND right across the rows.
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(builtin[i].left - custom[i].left)).toBeLessThanOrEqual(1);
        expect(Math.abs(builtin[i].right - custom[i].right)).toBeLessThanOrEqual(1);
      }

      // …and both rows flush their trailing button to the same right edge.
      const builtinRight = builtin[builtin.length - 1].right;
      const customRight = custom[custom.length - 1].right;
      expect(Math.abs(builtinRight - customRight)).toBeLessThanOrEqual(1);
    }
  });

  test(`width ${width}: a set import refusal naming missing themes wraps inside the set group`, async ({ mount, page }) => {
    const cmp = await mountSeeded(mount, page, width);
    const file = {
      set: {
        id: "trip",
        name: { zh: "出差", en: "Trip" },
        day_parts: [
          { start: "06:00", theme: "custom-harbour-morning-light" },
          { start: "18:00", theme: "custom-harbour-evening-glow" },
        ],
      },
      themes: [],
    };
    await cmp.getByTestId("theme-set-import-file").setInputFiles({
      name: "trip.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(file)),
    });
    const library = cmp.getByTestId("theme-set-library");
    const error = library.locator(".set-error");
    await expect(error).toContainText("custom-harbour-morning-light、custom-harbour-evening-glow");
    const [errorBox, libraryBox] = [await error.boundingBox(), await library.boundingBox()];
    expect(errorBox!.x + errorBox!.width).toBeLessThanOrEqual(libraryBox!.x + libraryBox!.width + 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (SHOTS) {
      await library.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/theme-set-import-error-${width}.png` });
    }
  });

  test(`width ${width}: built-in downloads are active; edit/delete stay inert placeholders`, async ({ mount, page }) => {
    const cmp = await mountSeeded(mount, page, width);
    for (let row = 0; row < PICKER_BUILTIN_THEMES.length; row++) {
      const builtinBtns = cmp.locator(".ts-library .ts-list:not(.ts-set-list) > .ts-row").nth(row).locator(".ts-icon-btn");
      await expect(builtinBtns).toHaveCount(3);
      // The download icon is an active export now (owner: 辦公室主題不用擋下載)…
      await expect(builtinBtns.nth(0)).toBeEnabled();
      // …edit/delete remain inert placeholders that only keep the row aligned.
      await expect(builtinBtns.nth(1)).toBeDisabled();
      await expect(builtinBtns.nth(2)).toBeDisabled();
    }
    // The custom row's buttons stay enabled (the placeholders must not have
    // disabled the real actions).
    const customBtns = cmp
      .locator(".ts-library .ts-list:not(.ts-set-list) > .ts-row")
      .nth(PICKER_BUILTIN_THEMES.length)
      .locator(".ts-icon-btn");
    await expect(customBtns).toHaveCount(3);
    for (let i = 0; i < 3; i++) {
      await expect(customBtns.nth(i)).toBeEnabled();
    }
  });
}

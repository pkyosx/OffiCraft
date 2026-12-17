import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/experimental-ct-react";
import type { Page } from "@playwright/test";

const here = path.dirname(fileURLToPath(import.meta.url));
const fontsDir = path.join(here, "fonts");
const FONTS_ORIGIN = "https://visual-guard-fonts.invalid/";

const css = fs.readFileSync(path.join(fontsDir, "fonts.css"), "utf8");
const declared = [...css.matchAll(/font-family: '([^']+)';[^}]*unicode-range: ([^;]+);/g)].map(([, family, range]) => ({
  family,
  ranges: range.split(",").map((r) => {
    const [a, b = a] = r.trim().slice(2).split("-");
    return [parseInt(a, 16), parseInt(b, 16)] as const;
  }),
}));

// document.fonts.check() answers true for a family no @font-face names and for
// characters no face covers, so the control below would pass on system fonts.
function uncovered([font, text]: [string, string]) {
  const family = font.match(/"([^"]+)"/)?.[1];
  const faces = declared.filter((f) => f.family === family);
  if (faces.length === 0) return `${font}: visual-guards/fonts has no ${family}`;
  const missing = [...text].filter(
    (ch) => ch.trim() && !faces.some((f) => f.ranges.some(([a, b]) => a <= ch.codePointAt(0)! && ch.codePointAt(0)! <= b)),
  );
  return missing.length ? `${font}: visual-guards/fonts has no subset for ${missing.join("")}` : null;
}

/** The harness page loads no webfonts, so text is measured in the runner's
 * fallback font. This loads the ones index.html ships, from the copies in
 * visual-guards/fonts, with index.html's `lang`; call it before the story
 * mounts. `faces` pairs a CSS font with text drawn in it. */
export async function loadProductionFonts(page: Page, faces: [font: string, text: string][]) {
  expect(faces.map(uncovered).filter(Boolean), "the vendored fonts cover every face this test checks").toEqual([]);

  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) => {
    expect.soft(route.request().url(), "fonts come from visual-guards/fonts, never Google").toBe("");
    return route.abort();
  });
  await page.route(`${FONTS_ORIGIN}**`, (route) => {
    const file = path.join(fontsDir, path.basename(new URL(route.request().url()).pathname));
    if (!fs.existsSync(file)) {
      // A subset fonts.css names but the directory lacks: the text it covers
      // would quietly fall back to a system font.
      expect.soft(file, "a font file fonts.css names is missing").toBe("");
      return route.abort();
    }
    // The harness page is on localhost, so the font files are cross-origin.
    return route.fulfill({ path: file, headers: { "access-control-allow-origin": "*" } });
  });

  const html = fs.readFileSync(path.join(here, "../index.html"), "utf8");
  const lang = html.match(/<html lang="([^"]+)"/)![1];
  const href = `${FONTS_ORIGIN}fonts.css`;
  await page.evaluate(
    async ({ href, lang, faces }) => {
      document.documentElement.lang = lang;
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = href;
      const loaded = new Promise((resolve, reject) => {
        link.onload = resolve;
        link.onerror = () => reject(new Error(`could not load ${href}`));
      });
      document.head.appendChild(link);
      await loaded;
      await Promise.all(faces.map(([font, text]) => document.fonts.load(font, text)));
      // Chrome fetches a unicode-range subset only once text in it is drawn, so
      // subsets the story uses but `faces` does not name would arrive after
      // mount and swap in between two measurements. Load every face up front.
      // allSettled: a missing file is reported by the route handler above.
      await Promise.allSettled([...document.fonts].map((f) => f.load()));
    },
    { href, lang, faces },
  );
  expect(
    await page.evaluate((faces) => faces.filter(([font, text]) => !document.fonts.check(font, text)), faces),
    "control: the production fonts loaded",
  ).toEqual([]);
}

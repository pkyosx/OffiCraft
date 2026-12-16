import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/experimental-ct-react";
import type { Page, Route } from "@playwright/test";

const ATTEMPTS = 3;
const ATTEMPT_TIMEOUT_MS = 6_000;

async function fetchWithRetry(route: Route) {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const response = await route.fetch({ timeout: ATTEMPT_TIMEOUT_MS }).catch(() => null);
    if (response?.ok()) return route.fulfill({ response });
  }
  return route.abort();
}

/** The harness page loads no webfonts, so text is measured in the runner's
 * fallback font. This loads the ones index.html ships, with its `lang`; call it
 * before the story mounts. `faces` pairs a CSS font with text drawn in it. */
export async function loadProductionFonts(page: Page, faces: [font: string, text: string][]) {
  // One stylesheet, then the font files it names, in parallel.
  test.setTimeout(test.info().timeout + 2 * ATTEMPTS * ATTEMPT_TIMEOUT_MS);
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, fetchWithRetry);

  const html = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../index.html"), "utf8");
  const href = html.match(/href="(https:\/\/fonts\.googleapis\.com\/css2\?[^"]+)"/)![1].replace(/&amp;/g, "&");
  const lang = html.match(/<html lang="([^"]+)"/)![1];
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
    },
    { href, lang, faces },
  );
  expect(
    await page.evaluate((faces) => faces.filter(([font, text]) => !document.fonts.check(font, text)), faces),
    "control: the production fonts loaded (they come from Google Fonts)",
  ).toEqual([]);
}

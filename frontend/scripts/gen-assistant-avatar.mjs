#!/usr/bin/env node
// The assistant's built-in avatar: the octopus logo (public/logo.svg) with an
// 8% margin on every side, on a solid deep sea-blue (#12557c) that fills the
// whole square, margin included. Writes
//   * src/assets/assistant-avatar.svg — the default when no uploaded avatar
//     and no theme picture exists (Avatar.tsx);
//   * avatars.assistant of the three bundled desk themes — the same picture
//     rasterised to a 128px PNG, since a theme pack cannot carry
//     SVG.
// Run: `npm run gen:assistant-avatar` (needs Playwright's Chromium for the PNG).
// `--check` only compares the SVG asset with the logo and exits 1 on drift;
// the PNG is not checked because Chromium's rasteriser is not byte-stable
// across versions. GEN_ASSISTANT_AVATAR_ASSET re-points the asset for the test.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = join(HERE, "..");
const ROOT = join(FRONTEND, "..");
const LOGO_PATH = join(FRONTEND, "public", "logo.svg");
const ASSET_PATH =
  process.env.GEN_ASSISTANT_AVATAR_ASSET ?? join(FRONTEND, "src", "assets", "assistant-avatar.svg");
const DESK_THEME_IDS = [
  "modern-office-desk-day",
  "modern-office-desk-dusk",
  "modern-office-desk-night",
];
const PADDING = 0.08;
const PNG_SIZE = 128;
const BACKGROUND = "#12557c";

function avatarSvg(logo) {
  const match = /viewBox="0 0 (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)"/.exec(logo);
  if (!match || match[1] !== match[2]) {
    throw new Error("logo.svg must have a square viewBox starting at 0 0");
  }
  const side = Number(match[1]);
  const box = side / (1 - 2 * PADDING);
  const offset = (side - box) / 2;
  const round = (n) => Number(n.toFixed(4));
  const [o, b] = [round(offset), round(box)];
  const background = `<rect x="${o}" y="${o}" width="${b}" height="${b}" fill="${BACKGROUND}"/>`;
  return logo
    .replace(match[0], `viewBox="${o} ${o} ${b} ${b}"`)
    .replace(/<svg\b[^>]*>/, (open) => open + background);
}

async function rasterise(svg) {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: PNG_SIZE, height: PNG_SIZE },
    });
    const src = "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64");
    await page.setContent(
      `<style>body{margin:0;background:transparent}</style><img src="${src}" width="${PNG_SIZE}" height="${PNG_SIZE}" style="display:block">`,
    );
    await page.locator("img").evaluate((img) => img.decode());
    return await page.screenshot({ omitBackground: true });
  } finally {
    await browser.close();
  }
}

async function main() {
  const svg = avatarSvg(readFileSync(LOGO_PATH, "utf8"));
  if (process.argv.includes("--check")) {
    if (readFileSync(ASSET_PATH, "utf8") !== svg) {
      console.error(`[gen-assistant-avatar] ${ASSET_PATH} is stale; run npm run gen:assistant-avatar`);
      process.exit(1);
    }
    return;
  }
  writeFileSync(ASSET_PATH, svg);
  const png = "data:image/png;base64," + (await rasterise(svg)).toString("base64");
  for (const id of DESK_THEME_IDS) {
    const path = join(ROOT, "themes", `${id}.theme.json`);
    const theme = JSON.parse(readFileSync(path, "utf8"));
    theme.avatars.assistant = png;
    writeFileSync(path, JSON.stringify(theme));
  }
  console.log(`[gen-assistant-avatar] wrote ${ASSET_PATH} and ${DESK_THEME_IDS.length} desk themes`);
}

await main();

// Full-page screenshots, 1280px wide. usage: node screenshots.js <page.html> <out.png> [<page.html> <out.png> ...]
// The pages were written by the member under test, so they get no network.
const { pathToFileURL } = require('url');
const { chromium } = require('@playwright/test');

(async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, offline: true });
    const args = process.argv.slice(2);
    for (let i = 0; i < args.length; i += 2) {
      const page = await context.newPage();
      await page.goto(pathToFileURL(args[i]).href);
      await page.screenshot({ path: args[i + 1], fullPage: true });
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});

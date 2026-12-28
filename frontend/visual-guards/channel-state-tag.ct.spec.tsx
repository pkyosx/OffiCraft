// The state tag of 通道加密, in the avatar menu row and in its page's head: the
// title stays on one line and the tag keeps a gap to it. The English title and
// tag are together wider than the 288px menu, so there the tag goes under the
// title; in Chinese both fit on one line, the tag at the right end. jsdom has
// no layout. Both engines, because the line breaks are the browser's.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Locator, Page } from "@playwright/test";
import { ChannelStateTagStory } from "./stories/ChannelStateTagStory";
import { loadProductionFonts } from "./productionFonts";

const TITLE = { zh: "通道加密", en: "Channel encryption" };
const STATES = [
  { state: "enforced", enforce: true, channelAvailable: true, zh: "已強制加密", en: "Encryption enforced" },
  { state: "not enforced", enforce: false, channelAvailable: true, zh: "尚未強制加密", en: "Not enforced" },
  { state: "no channel", enforce: false, channelAvailable: false, zh: "沒有啟用", en: "Disabled" },
];

async function measure(host: Locator, title: string) {
  return host.evaluate((el, title) => {
    const box = (r: DOMRect) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode() && walker.currentNode.textContent !== title);
    const range = document.createRange();
    range.selectNodeContents(walker.currentNode);
    const lines = new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top)));
    const icons = Array.from(el.querySelectorAll("svg")).filter((svg) => svg.getClientRects().length > 0);
    return {
      titleLines: lines.size,
      title: box(range.getBoundingClientRect()),
      icons: icons.map((svg) => box(svg.getBoundingClientRect())),
      tag: box(el.querySelector('[data-testid="channel-state"]')!.getBoundingClientRect()),
      menu: box(el.closest(".profile-dd")!.getBoundingClientRect()),
    };
  }, title);
}

/** The least room between the tag and the title or an icon, in px. A title's
 * line is up to 2.3px taller than its letters, so less than 3 could be no gap. */
const GAP = 3.5;

function expectTagClear(m: Awaited<ReturnType<typeof measure>>, language: "zh" | "en") {
  expect(m.titleLines).toBe(1);
  for (const other of [m.title, ...m.icons]) {
    const apart = m.tag.left >= other.right + GAP || m.tag.right <= other.left - GAP || m.tag.top >= other.bottom + GAP || m.tag.bottom <= other.top - GAP;
    expect(apart, `tag ${JSON.stringify(m.tag)} vs ${JSON.stringify(other)}`).toBe(true);
  }
  expect(m.tag.left).toBeGreaterThanOrEqual(m.menu.left);
  expect(m.tag.right).toBeLessThanOrEqual(m.menu.right);
  if (language === "zh") {
    expect(m.tag.left).toBeGreaterThanOrEqual(m.title.right + GAP);
    expect(Math.abs((m.tag.top + m.tag.bottom) / 2 - (m.title.top + m.title.bottom) / 2)).toBeLessThanOrEqual(2);
  }
}

async function pageOverflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

for (const engine of ["", " @webkit"]) {
  for (const width of [320, 390, 1440]) {
    for (const language of ["zh", "en"] as const) {
      test(`width ${width}, ${language}: the title keeps one line and the tag stays clear of it${engine}`, async ({ mount, page }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate((l) => localStorage.setItem("oc.language", l), language);
        await loadProductionFonts(page, [['600 13.5px "Schibsted Grotesk"', "Channel encryption"]]);
        for (const { state, enforce, channelAvailable, ...text } of STATES) {
          await test.step(state, async () => {
            const cmp = await mount(<ChannelStateTagStory enforce={enforce} channelAvailable={channelAvailable} />);
            const row = cmp.getByTestId("profile-channel-row");
            await expect(row.getByTestId("channel-state")).toHaveText(text[language]);
            expectTagClear(await measure(row, TITLE[language]), language);

            await row.click();
            const head = cmp.getByTestId("channel-head");
            await expect(head.getByTestId("channel-state")).toHaveText(text[language]);
            expectTagClear(await measure(head, TITLE[language]), language);
            expect(await pageOverflow(page)).toBe(0);
            await cmp.unmount();
          });
        }
      });
    }
  }
}

// Opening a chat scrolls the thread, never the page behind it. On an iPhone a
// page left scrolled takes taps beside the button it draws, so "Back to members"
// and the arrow look dead. Only a browser can answer: jsdom scrolls nothing.
import { test, expect } from "@playwright/experimental-ct-react";
import { ChatThreadLoadingStory } from "./stories/ChatThreadLoadingStory";

for (const engine of ["", " @webkit"]) {
  for (const entrance of ["plain", "anchor"] as const) {
    for (const left of [0, 20]) {
      test(`narrow 390: opening a chat (${entrance}) scrolls the thread and leaves a page taller than the window at ${left}px${engine}`, async ({
        mount,
        page,
      }) => {
        await page.setViewportSize({ width: 390, height: 664 });
        await page.addStyleTag({ content: `body::after { content: ""; display: block; height: 900px; }` });
        await page.evaluate((y) => window.scrollTo(0, y), left);
        expect(await page.evaluate(() => window.scrollY), "the page can scroll").toBe(left);

        await mount(<ChatThreadLoadingStory entrance={entrance} widthPx={390} latencyMs={0} />);

        const thread = page.locator(".chat__messages");
        await expect.poll(() => thread.evaluate((el) => el.scrollTop), "the thread itself did scroll").toBeGreaterThan(0);
        expect(await page.evaluate(() => window.scrollY)).toBe(left);
      });
    }
  }
}

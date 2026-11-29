// jsdom has no layout, so this lives in real Chromium.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Page } from "@playwright/test";
import { LoginWordmarkStory } from "./stories/LoginWordmarkStory";

async function measure(page: Page) {
  return await page.evaluate(() => {
    const rect = (s: string) => (document.querySelector(s) as Element).getBoundingClientRect();
    const doc = document.scrollingElement as HTMLElement;
    const card = rect(".login__card");
    const svg = rect(".login__card svg[aria-label='OffiCraft']");
    const letters = rect(".login__card svg[aria-label='OffiCraft'] [data-part='letters']");
    const title = rect(".login__title");
    return {
      page: { scroll: doc.scrollWidth, client: doc.clientWidth },
      card: { left: card.left, right: card.right },
      svg: { left: svg.left, right: svg.right, top: svg.top, bottom: svg.bottom },
      letters: {
        left: letters.left,
        right: letters.right,
        top: letters.top,
        bottom: letters.bottom,
        ratio: letters.width / letters.height,
      },
      titleTop: title.top,
    };
  });
}

for (const which of ["login", "first-run"] as const) {
  test(`the ${which} card shows the whole OffiCraft wordmark inside it @390 and @1440`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const cmp = await mount(<LoginWordmarkStory page={which} />);
    await expect(cmp.getByRole("img", { name: "OffiCraft" })).toBeVisible();
    const desktop = await measure(page);

    await page.setViewportSize({ width: 390, height: 844 });
    const phone = await measure(page);
    console.log(`${which} wordmark ` + JSON.stringify({ desktop, phone }));

    for (const [at, m] of [
      ["[1440px]", desktop],
      ["[390px]", phone],
    ] as const) {
      expect(m.page.scroll, `${at} the page scrolls sideways`).toBeLessThanOrEqual(m.page.client);
      expect(m.svg.left, `${at} the wordmark spills out of the card`).toBeGreaterThanOrEqual(m.card.left);
      expect(m.svg.right, `${at} the wordmark spills out of the card`).toBeLessThanOrEqual(m.card.right);
      expect(m.letters.left, `${at} the letters are cut off`).toBeGreaterThanOrEqual(m.svg.left - 0.5);
      expect(m.letters.right, `${at} the letters are cut off`).toBeLessThanOrEqual(m.svg.right + 0.5);
      expect(m.letters.top, `${at} the letters are cut off`).toBeGreaterThanOrEqual(m.svg.top - 0.5);
      expect(m.letters.bottom, `${at} the letters are cut off`).toBeLessThanOrEqual(m.svg.bottom + 0.5);
      expect(m.svg.bottom, `${at} the wordmark overlaps the title`).toBeLessThanOrEqual(m.titleTop);
    }
    expect(phone.letters.ratio, "[390px] the wordmark is stretched").toBeCloseTo(desktop.letters.ratio, 1);
  });
}

// jsdom has no layout, so this lives in real Chromium.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Page } from "@playwright/test";
import { LoginWordmarkStory } from "./stories/LoginWordmarkStory";

const BELOW_WORDMARK = {
  login: ".login__input[type='password']",
  "first-run": ".login__hint",
  "first-run form": ".login__hint",
} as const;

const GAP_BELOW_WORDMARK = {
  login: 32,
  "first-run": 32,
  "first-run form": 32,
} as const;

async function measure(page: Page, belowSelector: string) {
  return await page.evaluate((belowSelector) => {
    const rect = (s: string) => (document.querySelector(s) as Element).getBoundingClientRect();
    const doc = document.scrollingElement as HTMLElement;
    const card = rect(".login__card");
    const svg = rect(".login__card svg[aria-label='OffiCraft']");
    const letters = rect(".login__card svg[aria-label='OffiCraft'] [data-part='letters']");
    const below = rect(belowSelector);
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
      belowTop: below.top,
    };
  }, belowSelector);
}

for (const which of ["login", "first-run", "first-run form"] as const) {
  test(`the ${which} card shows the whole OffiCraft wordmark inside it @390 and @1440`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const cmp = await mount(<LoginWordmarkStory page={which === "login" ? "login" : "first-run"} />);
    if (which === "first-run form") await cmp.getByRole("button", { name: "繁體中文" }).click();
    await expect(cmp.getByRole("img", { name: "OffiCraft" })).toBeVisible();
    const desktop = await measure(page, BELOW_WORDMARK[which]);

    await page.setViewportSize({ width: 390, height: 844 });
    const phone = await measure(page, BELOW_WORDMARK[which]);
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
      expect(m.svg.bottom, `${at} the wordmark overlaps the element below it`).toBeLessThanOrEqual(m.belowTop);
      expect(m.belowTop - m.svg.bottom, `${at} the gap below the wordmark`).toBeCloseTo(GAP_BELOW_WORDMARK[which], 0);
    }
    expect(phone.letters.ratio, "[390px] the wordmark is stretched").toBeCloseTo(desktop.letters.ratio, 1);
  });
}

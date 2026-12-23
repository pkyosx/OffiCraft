// External reply cards hold text by three people (the member, the person asked,
// the owner), any of which may be one long token. Asserted
// in a real browser: the answer page and the card's faces never widen the screen,
// every control stays inside it, and a touch-only screen draws none of a card's
// action buttons outside the 請示 page either.
import { expect, test } from "@playwright/experimental-ct-react";
import type { Page } from "@playwright/test";
import { ExternalAskStory, ExternalTaskCardsStory } from "./stories/ExternalReplyCardStory";

const measure = (page: Page) =>
  page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    outside: [...document.querySelectorAll<HTMLElement>("button, select, textarea, input, label, a")]
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && (r.left < -0.5 || r.right > window.innerWidth + 0.5))
      .map(({ el }) => el.className || el.tagName),
  }));

for (const width of [320, 390, 1280]) {
  test(`width ${width}: the answer page keeps every text and control inside the screen, scrolls from its top to its send button, and sits in the middle of a taller screen`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 600 });
    // Mounted on a full-height root, as index.html and global.css give the page.
    await page.addStyleTag({ content: "html, body, #root { height: 100%; margin: 0; }" });
    const cmp = await mount(<ExternalAskStory />);
    await cmp.getByRole("textbox").fill("y".repeat(300));
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    const host = cmp.locator(".ask__host");
    const card = cmp.getByTestId("ask-card");
    await cmp.evaluate((el) => (el.closest(".ask") ?? el).scrollTo(0, 0));
    expect((await host.boundingBox())!.y, "nothing above the start is out of reach").toBeGreaterThanOrEqual(0);
    const send = cmp.getByRole("button", { name: "送出" });
    await send.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect(send).toBeInViewport({ ratio: 1 });
    await send.click();
    await expect(cmp.getByTestId("ask-status")).toBeVisible();
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    await page.setViewportSize({ width, height: 3000 });
    const above = (await host.boundingBox())!.y;
    const box = (await card.boundingBox())!;
    expect(Math.abs(above - (3000 - box.y - box.height))).toBeLessThan(10);
  });

  test(`width ${width}: the card before, while and after someone outside is asked, folded and open, stays inside the screen, and so does the box that asks for its two texts`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const cmp = await mount(<ExternalTaskCardsStory />);
    const answered = cmp.getByTestId("task-reply-card-expand");
    await expect(answered).toContainText("外部回覆");
    const row = (await answered.boundingBox())!;
    const tagBox = (await answered.locator(".reply-tag--pick").boundingBox())!;
    expect(tagBox.x + tagBox.width, "the mark that it is not the Owner's answer is whole").toBeLessThanOrEqual(row.x + row.width);
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    await answered.click();
    for (const id of ["rc-plain", "rc-asked", "rc-review"])
      await cmp.locator(`[data-reply-card-id="${id}"] header`).click({ position: { x: 3, y: 3 } });
    await expect(cmp.getByTestId("external-answer")).toHaveCount(2);
    // Each card's id is drawn once, in the band or, on a phone, beside the asker.
    const inBand = cmp.locator(".reply-card__head--external").getByTestId("reply-card-id");
    await expect(cmp.getByTestId("reply-card-id")).toHaveCount(4);
    await expect(inBand).toHaveCount(width > 720 ? 3 : 0);
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    await cmp.getByTestId("make-external-card").click();
    await expect(page.getByRole("textbox", { name: "給對方的話" })).toBeFocused();
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
  });
}

test.describe("touch", () => {
  test.use({ hasTouch: true, isMobile: true });
  test("a phone draws no action button on a task's card, and a long press offers them", async ({ mount, page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    const cmp = await mount(<ExternalTaskCardsStory />);
    const card = cmp.locator('[data-reply-card-id="rc-asked"]');
    await expect(card.getByTestId("turnBack-card")).toHaveCount(1);
    const drawn = await card
      .locator(".reply-card__actions button")
      .evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().width > 1).length);
    expect(drawn).toBe(0);
    await card.locator(".reply-card__summary").evaluate(async (el) => {
      const at = { bubbles: true, pointerType: "touch", clientX: 40, clientY: 300 };
      el.dispatchEvent(new PointerEvent("pointerdown", at));
      await new Promise((done) => setTimeout(done, 600));
      el.dispatchEvent(new PointerEvent("pointerup", at));
    });
    await expect(page.getByRole("menuitem")).toHaveText([
      "複製外部連結",
      "取消分享",
      "跳到原訊息",
      "作廢",
      "複製整張卡片內容",
    ]);
  });
});

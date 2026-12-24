// External reply cards hold text by three people (the member, the person asked,
// the owner), any of which may be one long token. Asserted
// in a real browser: the answer page and the card's faces never widen the screen,
// every control stays inside it, and a touch-only screen draws none of a card's
// action buttons outside the 請示 page either. An external card's first line is laid
// out as an ordinary one's, its frame and tint have a colour of their own whatever
// its state, and its two texts are clamped at three lines.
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
    const answered = cmp.locator('[data-reply-card-id="rc-answered"]').getByTestId("task-reply-card-expand");
    await expect(answered).toContainText("外部回覆");
    const row = (await answered.boundingBox())!;
    const tagBox = (await answered.locator(".reply-tag--pick").boundingBox())!;
    expect(tagBox.x + tagBox.width, "the mark that it is not the Owner's answer is whole").toBeLessThanOrEqual(row.x + row.width);
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    await answered.click();
    for (const id of ["rc-plain", "rc-asked", "rc-review"])
      await cmp.locator(`[data-reply-card-id="${id}"] header`).click({ position: { x: 3, y: 3 } });
    await expect(cmp.getByTestId("external-answer")).toHaveCount(2);
    const firstLines = await cmp.locator(".reply-card__head").evaluateAll((heads) =>
      heads.map((head) => {
        const at = head.getBoundingClientRect();
        const card = head.parentElement!.getBoundingClientRect();
        const icon = head.querySelector('[data-testid="reply-status-icon"]')!.getBoundingClientRect();
        const id = head.querySelector('[data-testid="reply-card-id"]')!.getBoundingClientRect();
        return [at.left - card.left, at.top - card.top, icon.left - at.left, icon.width, id.left - at.left, id.top - at.top].map(Math.round);
      }),
    );
    expect(firstLines).toHaveLength(4);
    expect(new Set(firstLines.map(String)).size, `one first line for all: ${JSON.stringify(firstLines)}`).toBe(1);
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    await cmp.getByTestId("make-external-card").click();
    await expect(page.getByRole("textbox", { name: "給對方的話" })).toBeFocused();
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
  });
}

test("the frame and tint say whether a card is ordinary or external, and never its state", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const cmp = await mount(<ExternalTaskCardsStory />);
  await page.evaluate(() => {
    const root = document.documentElement.style;
    root.setProperty("--color-card", "rgb(200, 200, 200)");
    root.setProperty("--color-reply-card", "rgb(255, 0, 0)");
    root.setProperty("--color-external-card", "rgb(0, 0, 255)");
  });
  await expect(cmp.locator('[data-reply-card-id="rc-answered"]').getByTestId("task-reply-card-expand")).toContainText("外部回覆");
  const looks = () =>
    cmp.locator("[data-reply-card-id]").evaluateAll((cards) =>
      Object.fromEntries(
        cards.map((card) => {
          const { borderTopColor, borderTopWidth, backgroundColor } = getComputedStyle(card);
          return [(card as HTMLElement).dataset.replyCardId, [borderTopWidth, borderTopColor, backgroundColor].join(" | ")];
        }),
      ),
    );
  const seen = await looks();
  const { "rc-plain": ordinary, "rc-asked": external } = seen;
  const strongest = (look: string) =>
    look
      .split(" | ")
      .slice(1)
      .map((c) => {
        const rgb = c.match(/[\d.]+/g)!.slice(0, 3).map(Number);
        return "rgb"[rgb.indexOf(Math.max(...rgb))];
      });
  expect(strongest(ordinary), ordinary).toEqual(["r", "r"]);
  expect(strongest(external), external).toEqual(["b", "b"]);
  const want = {
    "rc-plain": ordinary,
    "rc-plain-answered": ordinary,
    "rc-asked": external,
    "rc-review": external,
    "rc-answered": external,
  };
  expect(seen).toEqual(want);
  for (const id of ["rc-answered", "rc-plain-answered"])
    await cmp.locator(`[data-reply-card-id="${id}"]`).getByTestId("task-reply-card-expand").click();
  await expect(cmp.getByTestId("reply-card-id")).toHaveCount(5);
  expect(await looks(), "opened").toEqual(want);
});

test("the status icon is in the colour of the card's state, and its globe always in the external one", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const cmp = await mount(<ExternalTaskCardsStory />);
  await page.evaluate(() => {
    const root = document.documentElement.style;
    root.setProperty("--color-step-waiting-owner", "rgb(1, 1, 1)");
    root.setProperty("--color-step-waiting-external", "rgb(2, 2, 2)");
    root.setProperty("--color-step-done", "rgb(3, 3, 3)");
  });
  await cmp.locator('[data-reply-card-id="rc-answered"]').getByTestId("task-reply-card-expand").click();
  await expect(cmp.locator('[data-reply-card-id="rc-answered"]').getByTestId("reply-card-id")).toBeVisible();
  const colours = await cmp.locator("[data-reply-card-id]").evaluateAll((cards) =>
    Object.fromEntries(
      cards.map((card) => {
        const icon = card.querySelector('[data-testid="reply-status-icon"]')!;
        const globe = icon.querySelector(".reply-card__status-globe");
        return [(card as HTMLElement).dataset.replyCardId, [icon.querySelector("svg svg")!, globe].map((el) => el && getComputedStyle(el).stroke)];
      }),
    ),
  );
  expect(colours).toEqual({
    "rc-plain": ["rgb(1, 1, 1)", null],
    "rc-asked": ["rgb(2, 2, 2)", "rgb(2, 2, 2)"],
    "rc-review": ["rgb(1, 1, 1)", "rgb(2, 2, 2)"],
    "rc-answered": ["rgb(3, 3, 3)", "rgb(2, 2, 2)"],
    "rc-plain-answered": ["rgb(3, 3, 3)", null],
  });
});

test("each of the two texts longer than three lines is cut there until 展開全文; the card stays as it was", async ({ mount, page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const cmp = await mount(<ExternalTaskCardsStory />);
  const card = cmp.locator('[data-reply-card-id="rc-asked"]');
  for (const text of ["external-message-text", "external-note-text"]) {
    const body = card.getByTestId(`${text}-body`);
    const toggle = card.getByTestId(`${text}-toggle`);
    const lines = () =>
      body.evaluate((el) => Math.round((el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)) * 10) / 10);
    await expect(toggle).toHaveText("展開全文");
    expect(await lines(), text).toBe(3);
    await toggle.click();
    await expect(toggle).toHaveText("收起");
    expect(await lines(), text).toBeGreaterThan(3);
    await expect(card).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    expect(await lines(), text).toBe(3);
  }
});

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

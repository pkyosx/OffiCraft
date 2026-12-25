// External reply cards hold text by three people (the member, the person asked,
// the owner), any of which may be one long token. Asserted
// in a real browser: the answer page and the card's faces never widen the screen,
// every control stays inside it, and a touch-only screen draws none of a card's
// action buttons outside the 請示 page either. An external card's first line is laid
// out as an ordinary one's, its tint is another step than an ordinary one's whatever
// its state and wherever it is shown, and its two texts are tiles
// of one width, clamped at three lines and edited in place.
import { expect, test } from "@playwright/experimental-ct-react";
import type { Locator, Page } from "@playwright/test";
import { ExternalAskStory, ExternalChatCardsStory, ExternalDeskStory, ExternalTaskCardsStory } from "./stories/ExternalReplyCardStory";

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
    await cmp.locator('[data-reply-card-id="rc-asked"]').getByTestId("external-message-edit").click();
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    await cmp.getByTestId("make-external-card").click();
    await cmp.getByTestId("make-external-confirm-btn").click();
    const dialog = cmp.getByTestId("share-link-dialog");
    await expect(dialog.getByRole("textbox", { name: "給對方的話" })).toBeVisible();
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    const box = dialog.locator(".confirm-modal__box");
    const inside = () =>
      box.evaluate((el) => {
        const at = el.getBoundingClientRect();
        const beyond = [...el.querySelectorAll("input, textarea, button, svg")].filter((part) => {
          const r = part.getBoundingClientRect();
          return r.width > 0 && (r.left < at.left || r.right > at.right);
        });
        return { sideways: el.scrollWidth - el.clientWidth, beyond: beyond.length };
      });
    expect(await inside()).toEqual({ sideways: 0, beyond: 0 });
    await dialog.getByRole("button", { name: "QR Code" }).click();
    await expect(dialog.getByRole("textbox", { name: "給對方的話" })).toBeHidden();
    expect(await inside()).toEqual({ sideways: 0, beyond: 0 });
  });
}

/** Each card's frame and tint, colours to two decimals. */
const looks = (cards: Locator) =>
  cards.evaluateAll((els) =>
    Object.fromEntries(
      els.map((card) => {
        const { borderTopColor, borderTopWidth, backgroundColor } = getComputedStyle(card);
        const short = (c: string) => c.replace(/[\d.]+/g, (n) => String(Number(Number(n).toFixed(2))));
        return [(card as HTMLElement).dataset.replyCardId!, [borderTopWidth, short(borderTopColor), short(backgroundColor)].join(" | ")];
      }),
    ),
  );

/** Red for an ordinary card and blue for an external one, on a grey card. */
const paintKinds = (page: Page) =>
  page.evaluate(() => {
    const root = document.documentElement.style;
    root.setProperty("--color-card", "rgb(200, 200, 200)");
    root.setProperty("--color-reply-card", "rgb(255, 0, 0)");
    root.setProperty("--color-external-card", "rgb(0, 0, 255)");
  });
const ORDINARY = "1px | color(srgb 0.95 0.54 0.48 / 0.42) | color(srgb 0.79 0.77 0.76)";
const EXTERNAL = "1px | color(srgb 0.5 0.66 0.99 / 0.42) | color(srgb 0.52 0.58 0.74)";

test("the frame and tint say whether a card is ordinary or external, and never its state", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const cmp = await mount(<ExternalTaskCardsStory />);
  await expect(cmp.locator('[data-reply-card-id="rc-answered"]').getByTestId("task-reply-card-expand")).toContainText("外部回覆");
  const cards = cmp.locator("[data-reply-card-id]");
  const shipped = await looks(cards);
  const [plain, asked] = [shipped["rc-plain"], shipped["rc-asked"]].map((look) => look.split(" | "));
  expect(plain.slice(0, 2), "one frame for both until a theme sets its own").toEqual(asked.slice(0, 2));
  expect(plain[2], "an external card's tint is another step").not.toBe(asked[2]);

  await paintKinds(page);
  const want = {
    "rc-plain": ORDINARY,
    "rc-plain-answered": ORDINARY,
    "rc-asked": EXTERNAL,
    "rc-review": EXTERNAL,
    "rc-answered": EXTERNAL,
  };
  expect(await looks(cards)).toEqual(want);
  for (const id of ["rc-answered", "rc-plain-answered"])
    await cmp.locator(`[data-reply-card-id="${id}"]`).getByTestId("task-reply-card-expand").click();
  await expect(cmp.getByTestId("reply-card-id")).toHaveCount(5);
  expect(await looks(cards), "opened").toEqual(want);
});

test("a chat and the 請示 page draw the same frame and tint, a voided card's too", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const chat = await mount(<ExternalChatCardsStory />);
  await paintKinds(page);
  await expect(chat.getByTestId("chat-reply-card")).toHaveCount(7);
  expect(await looks(chat.getByTestId("chat-reply-card"))).toEqual({
    "rc-plain": ORDINARY,
    "rc-plain-answered": ORDINARY,
    "rc-plain-expired": ORDINARY,
    "rc-asked": EXTERNAL,
    "rc-review": EXTERNAL,
    "rc-answered": EXTERNAL,
    "rc-expired": EXTERNAL,
  });
  await chat.unmount();

  await mount(<ExternalDeskStory />);
  await page.getByTestId("replies-tab-answered").click();
  const settled = page.locator(
    ["rc-plain-answered", "rc-plain-expired", "rc-answered", "rc-expired"].map((id) => `.reply-card[data-reply-card-id="${id}"]`).join(", "),
  );
  await expect(settled).toHaveCount(4);
  expect(await looks(settled)).toEqual({
    "rc-plain-answered": ORDINARY,
    "rc-plain-expired": ORDINARY,
    "rc-answered": EXTERNAL,
    "rc-expired": EXTERNAL,
  });
});

test("the status icon is in the colour of the card's state, its globe included", async ({ mount, page }) => {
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
        const globe = icon.querySelector('[data-testid="external-badge"]');
        return [(card as HTMLElement).dataset.replyCardId, [icon.querySelector("svg svg")!, globe].map((el) => el && getComputedStyle(el).stroke)];
      }),
    ),
  );
  expect(colours).toEqual({
    "rc-plain": ["rgb(1, 1, 1)", null],
    "rc-asked": ["rgb(2, 2, 2)", "rgb(2, 2, 2)"],
    "rc-review": ["rgb(1, 1, 1)", "rgb(1, 1, 1)"],
    "rc-answered": ["rgb(3, 3, 3)", "rgb(3, 3, 3)"],
    "rc-plain-answered": ["rgb(3, 3, 3)", null],
  });
});

test("the box that edits a text and its 儲存 are in the theme's colour for an external card, focused, pointed at or not", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const cmp = await mount(<ExternalTaskCardsStory />);
  await page.addStyleTag({ content: "* { transition: none !important; }" });
  await cmp.locator('[data-reply-card-id="rc-asked"] header').click({ position: { x: 3, y: 3 } });
  await cmp.getByTestId("external-note-edit").click();
  await paintKinds(page);
  const box = cmp.getByRole("textbox", { name: "外部備註" });
  const save = cmp.getByRole("button", { name: "儲存" });
  const look = (el: Locator) =>
    el.evaluate((node) => {
      const { borderTopColor, backgroundColor, color } = getComputedStyle(node);
      return [borderTopColor, backgroundColor, color].map((c) => c.replace(/[\d.]+/g, (n) => String(Number(Number(n).toFixed(2)))));
    });
  const boxLook = ["color(srgb 0.5 0.66 0.99 / 0.42)", "color(srgb 0.41 0.45 0.58)"];
  const saveLook = ["color(srgb 1 1 1 / 0.08)", "oklch(0.74 0.12 264.05 / 0.26)", "oklch(0.88 0.07 264.05)"];
  await expect(box).toBeFocused();
  expect((await look(box)).slice(0, 2)).toEqual(boxLook);
  expect(await look(save)).toEqual(saveLook);
  await save.hover();
  await box.blur();
  expect((await look(box)).slice(0, 2)).toEqual(boxLook);
  expect(await look(save)).toEqual(saveLook);
});

test("核准送出, 重新決定 and 儲存 have one frame", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const cmp = await mount(<ExternalTaskCardsStory />);
  const card = cmp.locator('[data-reply-card-id="rc-review"]');
  await card.locator("header").click({ position: { x: 3, y: 3 } });
  await card.getByTestId("external-note-edit").click();
  await page.mouse.move(0, 0);
  const frames = await Promise.all(
    ["核准送出", "重新決定", "儲存"].map((name) =>
      card.getByRole("button", { name }).evaluate((el) => {
        const { borderTopWidth, borderTopColor } = getComputedStyle(el);
        return `${borderTopWidth} ${borderTopColor}`;
      }),
    ),
  );
  expect(frames).toEqual(Array(3).fill("1px color(srgb 1 1 1 / 0.08)"));
});

test("selecting text in the box past its edge, or a click beside it, leaves the card open", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const cmp = await mount(<ExternalTaskCardsStory />);
  const card = cmp.locator('[data-reply-card-id="rc-asked"]');
  await card.locator("header").click({ position: { x: 3, y: 3 } });
  await card.getByTestId("external-note-edit").click();
  const box = card.getByRole("textbox", { name: "外部備註" });
  const at = (await box.boundingBox())!;
  await page.mouse.move(at.x + 80, at.y + 20);
  await page.mouse.down();
  await page.mouse.move(at.x - 6, at.y + 20, { steps: 5 });
  await page.mouse.up();
  await expect(card).toHaveAttribute("aria-expanded", "true");
  await card.getByText("外部備註", { exact: true }).click();
  await expect(box).toBeFocused();
  await expect(card).toHaveAttribute("aria-expanded", "true");
});

for (const width of [320, 1280]) {
  test(`width ${width}: the two texts are tiles of one width, one above the other, each pencil at the right end of its last line`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 900 });
    const cmp = await mount(<ExternalTaskCardsStory />);
    for (const id of ["rc-asked", "rc-review"])
      await cmp.locator(`[data-reply-card-id="${id}"] header`).click({ position: { x: 3, y: 3 } });
    await expect(cmp.getByTestId("external-note-edit")).toHaveCount(2);
    const tiles = await cmp.locator(".reply-external__tile").evaluateAll((els) =>
      els.map((el) => {
        const box = el.getBoundingClientRect();
        const row = el.closest(".card-meta")!.getBoundingClientRect();
        const pencil = el.querySelector(".reply-external__edit svg")!.getBoundingClientRect();
        // The last line: 「展開全文」 on a text that is cut, else the last one of the text.
        const text = document.createRange();
        text.selectNodeContents(el.querySelector(".reply-external__tile-body")!.firstElementChild!);
        const last = el.querySelector(".clamped-text__toggle")?.getBoundingClientRect() ?? [...text.getClientRects()].at(-1)!;
        return {
          what: `${el.closest<HTMLElement>("[data-reply-card-id]")!.dataset.replyCardId} ${(el as HTMLElement).dataset.testid}`,
          top: box.top,
          bottom: box.bottom,
          sides: [box.left - row.left, row.right - box.right].map(Math.round),
          fromRight: Math.round(box.right - pencil.right),
          offLastLine: Math.abs((pencil.top + pencil.bottom) / 2 - (last.top + last.bottom) / 2),
        };
      }),
    );
    expect(tiles.map((t) => t.what)).toEqual([
      "rc-asked external-message",
      "rc-asked external-note",
      "rc-review external-message",
      "rc-review external-note",
    ]);
    for (const t of tiles) {
      expect(t.sides, t.what).toEqual([0, 0]);
      expect(t.fromRight, t.what).toBe(13);
      expect(t.offLastLine, t.what).toBeLessThanOrEqual(2);
    }
    for (const [above, below] of [tiles.slice(0, 2), tiles.slice(2)]) expect(Math.round(below.top - above.bottom)).toBe(8);
  });
}

test("each of the two texts longer than three lines is cut there until 展開全文; the card stays as it was", async ({ mount, page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const cmp = await mount(<ExternalTaskCardsStory />);
  const card = cmp.locator('[data-reply-card-id="rc-asked"]');
  await card.locator("header").click({ position: { x: 3, y: 3 } });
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
    await expect(card).toHaveAttribute("aria-expanded", "true");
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
      "外部請示卡的連結",
      "轉回一般請示卡",
      "跳到原訊息",
      "作廢",
      "複製整張卡片內容",
    ]);
  });
});

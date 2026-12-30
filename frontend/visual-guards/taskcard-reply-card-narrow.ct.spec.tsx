// A waiting reply card inside a task card's workflow step, at phone and desktop
// width in zh and en: each option's text keeps at least half its option's
// width (the AI tag goes under it when there is no room beside it), the answer
// box keeps at least half the composer's width, and nothing in the card leaves
// it or scrolls the page sideways. On a phone the box has a line of its own, and
// 📎 and 送出 share the one under it. jsdom lays nothing out.
import { test, expect } from "@playwright/experimental-ct-react";
import { TaskCardReplyCardStory } from "./stories/TaskCardReplyCardStory";

type Box = { left: number; right: number; width: number; top: number; bottom: number };

for (const width of [320, 360, 390, 1440]) {
  for (const language of ["zh", "en"] as const) {
    test(`width ${width} ${language}: a step's waiting reply card, opened, keeps its options and answer box readable and inside it`, async ({ mount, page }) => {
      await page.setViewportSize({ width, height: 1400 });
      const cmp = await mount(<TaskCardReplyCardStory language={language} />);
      await cmp.locator(".task-card__title").first().click();
      const card = cmp.locator('[data-testid="task-reply-card"]');
      await card.locator(".reply-card__summary").click();
      await expect(card.locator(".reply-option").first()).toBeVisible();
      const g = await card.evaluate((el) => {
        const b = (e: Element): Box => {
          const r = e.getBoundingClientRect();
          return { left: r.left, right: r.right, width: r.width, top: r.top, bottom: r.bottom };
        };
        const se = document.scrollingElement!;
        return {
          card: b(el),
          options: [...el.querySelectorAll(".reply-option")].map((o) => ({
            option: b(o),
            text: b(o.querySelector(".reply-option__text")!),
            parts: [...o.children].map(b),
          })),
          composer: b(el.querySelector(".reply-composer")!),
          composerParts: [...el.querySelectorAll(".chat__composer-row > :not(input[type=file]), .chat__send")].map(b),
          input: b(el.querySelector(".chat__input")!),
          clip: b(el.querySelector(".chat__attach")!),
          send: b(el.querySelector(".chat__send")!),
          pageOver: se.scrollWidth - se.clientWidth,
        };
      });
      const tag = `[${width}px ${language}]`;
      expect(g.options.length, `${tag} options`).toBe(2);
      for (const [i, o] of g.options.entries()) {
        expect.soft(o.text.width, `${tag} option ${i + 1} text keeps half the option`).toBeGreaterThanOrEqual(o.option.width / 2);
        for (const p of o.parts) {
          expect.soft(p.left, `${tag} option ${i + 1} part inside`).toBeGreaterThanOrEqual(o.option.left - 1);
          expect.soft(p.right, `${tag} option ${i + 1} part inside`).toBeLessThanOrEqual(o.option.right + 1);
        }
        expect.soft(o.option.right, `${tag} option ${i + 1} inside the card`).toBeLessThanOrEqual(g.card.right + 1);
      }
      expect.soft(g.input.width, `${tag} answer box keeps half the composer`).toBeGreaterThanOrEqual(g.composer.width / 2);
      for (const p of g.composerParts) {
        expect.soft(p.left, `${tag} composer part inside`).toBeGreaterThanOrEqual(g.card.left - 1);
        expect.soft(p.right, `${tag} composer part inside`).toBeLessThanOrEqual(g.card.right + 1);
      }
      if (width <= 480) {
        const middle = (box: Box) => (box.top + box.bottom) / 2;
        expect.soft(g.input.width, `${tag} answer box on a line of its own`).toBeCloseTo(g.composer.width, 0);
        expect.soft(g.clip.top, `${tag} 📎 under the answer box`).toBeGreaterThanOrEqual(g.input.bottom);
        expect.soft(Math.abs(middle(g.clip) - middle(g.send)), `${tag} 📎 and 送出 on one line`).toBeLessThanOrEqual(1);
        expect.soft(g.clip.left, `${tag} 📎 at the left end`).toBeCloseTo(g.composer.left, 0);
        expect.soft(g.send.right, `${tag} 送出 at the right end`).toBeCloseTo(g.composer.right, 0);
      }
      expect.soft(g.pageOver, `${tag} page scrolls sideways`).toBeLessThanOrEqual(1);
    });

    test(`width ${width} ${language}: the card is answered, and changed again, with its buttons`, async ({ mount, page }) => {
      await page.setViewportSize({ width, height: 1400 });
      const cmp = await mount(<TaskCardReplyCardStory language={language} />);
      await cmp.locator(".task-card__title").first().click();
      const card = cmp.locator('[data-testid="task-reply-card"]');
      await card.locator(".reply-card__summary").click();
      const press = (selector: string) => card.locator(selector).first().click({ timeout: 3000 });
      const files = page.waitForEvent("filechooser", { timeout: 3000 });
      await press(".chat__attach");
      await files;
      await card.locator(".chat__input").fill("Today");
      // Only whether 送出 can be clicked: the option sends the answer.
      await card.locator(".chat__send").click({ timeout: 3000, trial: true });
      await press(".reply-option");
      await expect(card.locator(".reply-card__answer")).toContainText("Today");
      await expect(card.locator(".chat__send")).toHaveCount(0);

      await press(".reply-card__toggle");
      await press(".reply-card__redecide");
      await press(".reply-card__cancel");
      await expect(card.locator(".chat__send")).toHaveCount(0);
      await press(".reply-card__redecide");
      if (width <= 480) {
        const boxes = await Promise.all([".chat__attach", ".chat__send"].map((s) => card.locator(s).boundingBox()));
        const [clip, send] = boxes.map((box) => box!.y + box!.height / 2);
        expect(Math.abs(clip - send), `[${width}px ${language}] 📎 and 送出 on one line beside 取消`).toBeLessThanOrEqual(1);
      }
      await press(".chat__attach");
      await card.locator(".chat__input").fill("Neither");
      await press(".chat__send");
      await expect(card.locator(".reply-card__answer")).toContainText("Neither");
    });
  }
}

for (const width of [320, 360, 390, 1440]) {
  test(`width ${width}: a file with a long name keeps its size and its remove button inside the card`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 1400 });
    const cmp = await mount(<TaskCardReplyCardStory language="en" />);
    await cmp.locator(".task-card__title").first().click();
    const card = cmp.locator('[data-testid="task-reply-card"]');
    await card.locator(".reply-card__summary").click();
    await card.locator("input[type=file]").setInputFiles({
      name: "the-minutes-of-the-meeting-about-the-new-office-2026-12-29.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("x".repeat(2048)),
    });
    const remove = card.locator(".chat__preview-remove");
    await expect(remove).toBeVisible();
    const right = (selector: string) => card.locator(selector).evaluate((el) => el.getBoundingClientRect().right);
    const end = await right(".reply-composer");
    for (const part of [".chat__preview-file", ".chat__preview-file-size", ".chat__preview-remove"]) {
      expect.soft(await right(part), `[${width}px] ${part} inside the answer box's column`).toBeLessThanOrEqual(end + 0.5);
    }
    expect.soft((await card.locator(".chat__preview-file > svg").boundingBox())!.width, `[${width}px] the paperclip keeps its size`).toBe(15);
    if (width === 1440) expect.soft((await card.locator(".chat__preview-file").boundingBox())!.width, "a long name stops at 260px where there is room").toBe(260);
    await remove.click({ timeout: 3000 });
    await expect(card.locator(".chat__preview-file")).toHaveCount(0);
  });
}

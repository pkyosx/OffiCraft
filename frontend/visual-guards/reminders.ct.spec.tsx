import { expect, test } from "@playwright/experimental-ct-react";
import type { Locator } from "@playwright/test";
import { RemindersPanelStory, TaskRemindersStory } from "./stories/RemindersStory";

async function expectInside(inner: Locator, outer: Locator) {
  const o = (await outer.boundingBox())!;
  for (const el of await inner.all()) {
    const b = (await el.boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(o.x - 0.5);
    expect(b.x + b.width).toBeLessThanOrEqual(o.x + o.width + 0.5);
  }
}

/** A long reminder opens to its last line and closes again; a short one has no
 * button. */
async function expectLongTextOpens(list: Locator) {
  const row = (i: number) => list.getByTestId("reminder-row").nth(i);
  await expect(row(0).getByTestId("reminder-text-toggle")).toHaveCount(0);
  const text = row(2).getByTestId("reminder-text-body");
  const toggle = row(2).getByTestId("reminder-text-toggle");
  const hidden = () => text.evaluate((el) => el.scrollHeight - el.clientHeight);
  const closed = (await text.boundingBox())!.height;
  expect(await hidden()).toBeGreaterThan(1);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(await hidden()).toBeLessThanOrEqual(1);
  await expectInside(row(2).locator("*"), list);
  await toggle.click();
  expect((await text.boundingBox())!.height).toBe(closed);
}

/** Every row and the form stay inside the list, and nothing scrolls sideways. */
async function expectListFits(list: Locator) {
  const body = list.locator(".reminders__body");
  await expect(list.getByTestId("reminder-row")).toHaveCount(4);
  await expectInside(list.locator(".mp-schedmsg__row, .mp-schedmsg__row *"), list);
  const heads = await list
    .locator(".mp-schedmsg__rowhead")
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
  expect(new Set(heads.map(Math.round)).size).toBe(1);
  await list.getByRole("button", { name: /^(修改提醒|Edit reminder)$/ }).first().click();
  await expectInside(list.locator(".mp-schedmsg__form, .mp-schedmsg__input, .mp-schedmsg__formactions button"), list);
  expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
}

for (const width of [320, 390, 1440]) {
  for (const language of ["zh", "en"] as const) {
    test.describe(`${width}px ${language}`, () => {
      // Not isMobile: the test page has no viewport meta, so it would lay out at 980px.
      test.use({ hasTouch: width < 720, viewport: { width, height: 800 } });

      test("the member's list fits its panel at the right edge of the room", async ({ mount, page }) => {
        const cmp = await mount(<RemindersPanelStory language={language} />);
        const panel = cmp.locator(".reminders--panel");
        const task = panel.locator(".reminders__task").first();
        const chip = (await task.locator("button").boundingBox())!;
        const title = (await task.locator(".reminders__task-title").boundingBox())!;
        expect(title.x, "the title follows the number on one line").toBeGreaterThanOrEqual(chip.x + chip.width);
        expect(title.height).toBeLessThan(chip.height * 1.5);
        await expectLongTextOpens(panel);
        await expectListFits(panel);
        const room = (await cmp.getByTestId("host").or(cmp).first().boundingBox())!;
        const box = (await panel.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(room.x);
        expect(box.x + box.width).toBeCloseTo(room.x + room.width, 0);
        const size = await page.locator(".mp-schedmsg__textarea").evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
        if (width < 720) expect(size).toBeGreaterThanOrEqual(16);
      });

      test("the task's list opens under its button, inside the card, on top of what is below", async ({ mount, page }) => {
        const cmp = await mount(<TaskRemindersStory language={language} />);
        expect(await page.evaluate(() => window.innerWidth)).toBe(width);
        const alarm = cmp.getByTestId("task-reminders");
        await expectInside(alarm.locator(".nav-tab__badge"), cmp.locator(".task-card"));
        await alarm.click();
        const pop = cmp.locator(".reminders--pop");
        const chip = (await alarm.boundingBox())!;
        const box = (await pop.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(chip.y + chip.height);
        await expectInside(pop, cmp.locator(".task-card"));
        const onTop = await pop.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + 20));
        });
        expect(onTop).toBe(true);
        await expectLongTextOpens(pop);
        await expectListFits(pop);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      });
    });
  }
}

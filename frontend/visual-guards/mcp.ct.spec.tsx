// 設定 › 透過 MCP 連接 OffiCraft, the allow page and the robot on what an AI tool sent.
// Lines run edge to edge between settings and never between 讀取 and 寫入; the member
// menu stays inside its card; the robot stands on the line of the word it marks.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Locator, Page } from "@playwright/test";
import { McpStory } from "./stories/McpStory";

const box = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  return { left: b.x, right: b.x + b.width, top: b.y, bottom: b.y + b.height, mid: b.y + b.height / 2, width: b.width };
};
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const near = (a: number, b: number, by: number, what: string) =>
  expect(Math.abs(a - b), `${what}: ${a} vs ${b}`).toBeLessThanOrEqual(by);

for (const width of [320, 390, 1440]) {
  for (const language of ["zh", "en"] as const) {
    test.describe(`${width}px ${language}`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate((l) => localStorage.setItem("oc.language", l), language);
      });

      test("a connection's card: one group of two boxes, lines from edge to edge, the member menu inside the card", async ({ mount, page }) => {
        await mount(<McpStory mode="settings" />);
        await page.getByTestId("settings-mcp-entry").click();
        const cardEl = page.locator("[data-testid^='ai-tool-']").first();
        const rows = cardEl.locator(".mcp-access > .param-row");
        await expect(rows).toHaveCount(2);
        const card = await box(cardEl);

        const lines = await rows.evaluateAll((els) => els.map((el) => getComputedStyle(el).borderTopWidth));
        expect(lines).toEqual(["1px", "1px"]);
        for (const row of await rows.all()) {
          const r = await box(row);
          near(r.left, card.left, 1.5, "line starts at the card's edge");
          near(r.right, card.right, 1.5, "line ends at the card's edge");
        }

        const labels = rows.first().locator("label");
        await expect(labels).toHaveCount(2);
        expect(await labels.evaluateAll((els) => els.map((el) => getComputedStyle(el).borderTopWidth))).toEqual(["0px", "0px"]);
        const [read, write] = [await box(labels.nth(0)), await box(labels.nth(1))];
        expect(write.top).toBeGreaterThanOrEqual(read.bottom - 0.5);
        expect(write.top - read.bottom, "the two boxes stay one group").toBeLessThanOrEqual(12);
        const ticks = labels.locator("input");
        near((await box(ticks.nth(0))).left, (await box(ticks.nth(1))).left, 0.5, "boxes line up");
        const names = labels.locator("b");
        near((await box(names.nth(0))).left, (await box(names.nth(1))).left, 0.5, "names line up");

        const trigger = cardEl.locator("[data-testid^='mcp-members-']");
        const t = await box(trigger);
        const name = await box(rows.nth(1).locator(".param-row__name"));
        expect(name.right, "the name is not covered by the menu's button").toBeLessThanOrEqual(t.left);
        expect(t.right).toBeLessThanOrEqual(card.right - 10);
        await trigger.click();
        const menu = await box(cardEl.locator(".tasks__ms-pop"));
        expect(menu.right, "menu past the card's right edge").toBeLessThanOrEqual(card.right);
        expect(menu.left).toBeGreaterThanOrEqual(8);
        near(menu.right, t.right, 1, "menu ends where its button ends");
        expect(await overflow(page)).toBe(0);
      });

      test("the allow page: what it lists lines up, and the two buttons share one row", async ({ mount, page }) => {
        await mount(<McpStory mode="consent" />);
        const dialog = await box(page.getByTestId("mcp-consent"));
        const values = page.locator(".mcp-consent__grant dd");
        await expect(values).toHaveCount(3);
        const v = await Promise.all((await values.all()).map(box));
        const names = await Promise.all((await page.locator(".mcp-consent__grant dt").all()).map(box));
        for (const [i, x] of v.entries()) {
          near(x.top, names[i].top, 2, "a value starts on the line of its name");
          expect(x.left).toBeGreaterThan(names[i].right);
          near(x.left, v[0].left, 0.5, "values line up");
          expect(x.right).toBeLessThanOrEqual(dialog.right);
        }
        const [deny, allow] = await Promise.all((await page.locator(".mcp-consent__actions .btn").all()).map(box));
        near(deny.top, allow.top, 0.5, "one row");
        near(deny.width, allow.width, 1, "same width");
        expect(dialog.left).toBeGreaterThanOrEqual(0);
        expect(dialog.right).toBeLessThanOrEqual(width);
        expect(await overflow(page)).toBe(0);
      });

      test("the robot stands before 已讀 and before 你選的, on the same line", async ({ mount, page }) => {
        await mount(<McpStory mode="marks" />);
        const marks = page.getByTestId("marks");
        const robot = await box(marks.getByTestId("via-mcp-icon"));
        const read = await box(marks.locator(".chat__msg-read"));
        expect(robot.right).toBeLessThanOrEqual(read.left);
        near(robot.mid, read.mid, 2, "message robot on the line of 已讀");

        await page.getByTestId("chat-reply-card-expand").click();
        const answer = page.locator(".reply-card__answer");
        await expect(answer).toBeVisible();
        const onAnswer = await box(answer.getByTestId("via-mcp-icon"));
        const pick = await box(answer.locator(".reply-tag--pick"));
        expect(onAnswer.right).toBeLessThanOrEqual(pick.left);
        near(onAnswer.mid, pick.mid, 3, "answer robot on the line of 你選的");
        expect(await overflow(page)).toBe(0);
      });
    });
  }
}

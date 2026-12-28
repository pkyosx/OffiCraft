// 設定 › 透過 MCP 連接 OffiCraft, the allow page and the name on what an AI tool sent.
// Lines run edge to edge between settings and never between 讀取 and 寫入; the member
// menu stays inside its card; the tool's name is the first line and takes no width from the text.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Locator, Page } from "@playwright/test";
import { McpStory } from "./stories/McpStory";
import { ViaMcpStory } from "./stories/ViaMcpStory";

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

      test("what a tool sent starts with its name, and the text keeps its width", async ({ mount, page }) => {
        await page.route("**/api/chat/attachment/**", (r) =>
          r.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="220"><rect width="300" height="220" fill="#8ab"/></svg>' }));
        await mount(<ViaMcpStory />);
        const bubble = (id: string) => page.locator(`[data-msg-id='${id}'] .chat__msg-bubble`);
        const mark = (id: string) => bubble(id).getByTestId("via-mcp");
        await expect(mark("text")).toHaveText("Claude");
        await expect(mark("typed")).toHaveCount(0);
        await expect(page.locator("[data-msg-id='text'] .chat__msg-sidemeta .chat__msg-read")).toBeVisible();

        for (const [id, next] of Object.entries({
          text: ".chat__msg-text", link: ".chat__msg-text", short: ".chat__msg-text", "long-name": ".chat__msg-text",
          list: ".chat__msg-text", quote: ".chat__msg-quote", image: ".chat__msg-attachments", file: ".chat__msg-attachments",
        })) {
          const [b, m, n] = [await box(bubble(id)), await box(mark(id)), await box(bubble(id).locator(next))];
          expect(m.top, `${id}: inside the bubble`).toBeGreaterThanOrEqual(b.top);
          expect(m.right, `${id}: inside the bubble`).toBeLessThanOrEqual(b.right - 12);
          expect(m.bottom, `${id}: above what was sent`).toBeLessThanOrEqual(n.top + 0.5);
          near(m.left, b.left + 13, 1, `${id}: starts where the text starts`);
          expect(m.bottom - m.top, `${id}: one line`).toBeLessThanOrEqual(18);
        }

        const [typed, sent] = [await box(bubble("typed").locator(".chat__msg-text")), await box(bubble("text").locator(".chat__msg-text"))];
        near(sent.width, typed.width, 0.5, "same width as typed");
        near(sent.bottom - sent.top, typed.bottom - typed.top, 0.5, "wraps as typed");
        const isCut = (m: Locator) => m.locator(".via-mcp__name").evaluate((el) => el.scrollWidth > el.clientWidth);
        // At 390px the platform's font decides whether the long name fits.
        if (width !== 390) expect(await isCut(mark("long-name")), "a long name is cut only where it does not fit").toBe(width === 320);
        near((await box(mark("long-name").locator("svg"))).width, 13, 0.5, "the robot keeps its size beside a long name");
        const selected = await bubble("text").evaluate((el) => {
          getSelection()!.selectAllChildren(el);
          const text = getSelection()!.toString().trim();
          getSelection()!.removeAllRanges();
          return text;
        });
        expect(selected, "selecting the message leaves the name out").toBe((await bubble("typed").innerText()).trim());

        await expect(page.locator("[data-msg-id='unread'] .chat__msg-read")).toHaveCount(0);

        await bubble("link").scrollIntoViewIfNeeded();
        const link = await box(bubble("link").locator("a"));
        const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("a")?.textContent, [link.left + 10, link.top + 1]);
        expect(hit, "the link under the name stays clickable").toBe("會議室的預約頁");
        await mark("text").click();
        await expect(page.getByRole("tooltip")).toHaveText(language === "zh" ? "透過 MCP（Claude）" : "via MCP (Claude)");
        await page.keyboard.press("Escape");

        await page.getByTestId("chat-reply-card-expand").click();
        const answer = page.locator(".reply-card__answer");
        const [a, name, pick] = [await box(answer), await box(answer.getByTestId("via-mcp")), await box(answer.locator(".reply-tag--pick"))];
        expect(name.top).toBeGreaterThanOrEqual(a.top);
        expect(name.bottom, "the name is on its own line above the answer").toBeLessThanOrEqual(pick.top);
        near(name.left, pick.left, 0.5, "name and answer line up");
        expect(name.right, "a long name stays inside the answer's box").toBeLessThanOrEqual(a.right - 13);
        if (width !== 390) expect(await isCut(answer.getByTestId("via-mcp")), "cut only where it does not fit").toBe(width === 320);
        near((await box(answer.locator(".via-mcp__hint > svg"))).width, 13, 0.5, "the robot keeps its size");
        await answer.getByTestId("via-mcp").click();
        await expect(page.getByRole("tooltip")).toHaveText(language === "zh" ? "透過 Seth's second Claude on the office laptop（MCP）回答" : "Answered through Seth's second Claude on the office laptop (MCP)");
        expect(await overflow(page)).toBe(0);
      });
    });
  }
}

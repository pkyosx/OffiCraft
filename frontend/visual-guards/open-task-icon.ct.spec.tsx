// The icon that opens an outsource worker's task, beside the name in the chat
// header, the detail panel's identity card and a reply card's asker block.
// Which of the two gives way on a narrow line, and what a finger hits, is
// layout that jsdom cannot see. The rail row is in outsource-row-label.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Page } from "@playwright/test";
import { loadProductionFonts } from "./productionFonts";
import { OpenTaskIconStory } from "./stories/OpenTaskIconStory";

const SURFACES = [
  { surface: "chat header", name: ".chat__header-name > span:last-of-type", box: ".chat__header-text" },
  { surface: "identity card", name: ".mp-identity .outsource-row__codename", box: ".mp-identity__body" },
  { surface: "asker block", name: ".person-block__name", box: ".person-block" },
] as const;

const LONG_NAME = `t-${"0123456789abcdef".repeat(16)}`;

test.beforeEach(async ({ page }) => {
  await loadProductionFonts(page, [['600 14px "Schibsted Grotesk"', "T-1002 t-abcdef"]]);
  // As in index.html; without it a phone lays the page out 980px wide.
  await page.evaluate(() => {
    const meta = document.createElement("meta");
    meta.name = "viewport";
    meta.content = "width=device-width, initial-scale=1.0";
    document.head.appendChild(meta);
  });
});

function read(page: Page, { name, box }: { name: string; box: string }) {
  return page.evaluate(
    ([name, box]) => {
      const rect = (el: Element) => {
        const { left, right, top, bottom, width } = el.getBoundingClientRect();
        return { left, right, top, bottom, width };
      };
      const n = document.querySelector<HTMLElement>(name)!;
      return {
        name: rect(n),
        cut: n.scrollWidth > n.clientWidth,
        ellipsis: getComputedStyle(n).textOverflow,
        open: rect(document.querySelector(".outsource-row__task-open")!),
        type: rect(document.querySelector(".outsource-row__type")!),
        box: rect(document.querySelector(box)!),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    },
    [name, box],
  );
}

for (const { width, mobile } of [
  { width: 320, mobile: true },
  { width: 390, mobile: true },
  { width: 1440, mobile: false },
]) {
  test.describe(`width ${width}`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: mobile, isMobile: mobile });

    for (const target of SURFACES) {
      test(`${target.surface}: the open-task icon follows the name on its line, whole beside a name cut with 「…」, and the type is under it`, async ({
        mount,
        page,
      }) => {
        const cmp = await mount(<OpenTaskIconStory surface={target.surface} codename="T-1002" taskNo="T-1002" />);
        await expect(page.locator(target.name)).toHaveText("T-1002");
        const short = await read(page, target);
        await cmp.update(<OpenTaskIconStory surface={target.surface} codename={LONG_NAME} taskNo={LONG_NAME} />);
        await expect(page.locator(target.name)).toHaveText(LONG_NAME);
        const long = await read(page, target);

        for (const [what, m] of [["short name", short], ["long name", long]] as const) {
          const gap = m.open.left - m.name.right;
          expect(gap, `${what}: icon after the name`).toBeGreaterThanOrEqual(2);
          expect(gap, `${what}: icon next to the name`).toBeLessThanOrEqual(10);
          const mid = (b: { top: number; bottom: number }) => (b.top + b.bottom) / 2;
          expect(Math.abs(mid(m.open) - mid(m.name)), `${what}: icon on the name's line`).toBeLessThanOrEqual(1);
          expect(m.open.width, `${what}: icon whole`).toBe(17);
          expect(m.open.right, `${what}: icon inside`).toBeLessThanOrEqual(m.box.right + 3);
          expect(m.type.top, `${what}: type under the name`).toBeGreaterThanOrEqual(m.name.bottom - 0.5);
          expect(m.overflow, `${what}: page overflow`).toBeLessThanOrEqual(0);
        }
        expect(short.cut, "short name cut").toBe(false);
        expect(long.cut, "long name cut").toBe(true);
        expect(long.ellipsis).toBe("ellipsis");
      });
    }
  });
}

test.describe("on a touch screen", () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });

  for (const target of SURFACES) {
    test(`${target.surface}: the open-task icon takes taps over at least 32px each way and opens the task, while a tap on the name does not`, async ({
      mount,
      page,
    }) => {
      await mount(<OpenTaskIconStory surface={target.surface} codename="T-1002" taskNo="T-1002" />);
      const icon = page.locator(".outsource-row__task-open");
      await expect(icon).toBeVisible();
      const area = await icon.evaluate((el) => {
        const b = el.getBoundingClientRect();
        const cx = b.left + b.width / 2;
        const cy = b.top + b.height / 2;
        const reach = (dx: number, dy: number) => {
          let d = 0;
          while (d < 60 && el.contains(document.elementFromPoint(cx + dx * d, cy + dy * d))) d += 0.5;
          return d;
        };
        return { width: reach(-1, 0) + reach(1, 0), height: reach(0, -1) + reach(0, 1) };
      });
      expect(area.width).toBeGreaterThanOrEqual(32);
      expect(area.height).toBeGreaterThanOrEqual(32);

      await icon.tap();
      await expect(page.locator("body")).toHaveAttribute("data-opened", "task T-1002");
      await page.evaluate(() => document.body.setAttribute("data-opened", "nothing"));
      await page.locator(target.name).tap();
      await expect(page.locator("body")).toHaveAttribute(
        "data-opened",
        target.surface === "identity card" ? "nothing" : "surface",
      );
    });
  }
});

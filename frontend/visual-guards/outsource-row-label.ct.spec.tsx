// HOTSPOT — an 外包 row's three lines inside the rail.
//
// The rail is a fixed 264px grid track (.office__members), the page's width on
// a phone. Line 1 holds the status icon, the name, the open-task icon and the
// unread badge; whether they fit beside each other, and what gives way when
// they do not, is CSS layout that jsdom cannot see.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Page } from "@playwright/test";
import { loadProductionFonts } from "./productionFonts";
import { OutsourceRowLabelStory } from "./stories/OutsourceRowLabelStory";

test.beforeEach(async ({ page }) => {
  await loadProductionFonts(page, [['600 14px "Schibsted Grotesk"', "T-1002-2 t-bcd87ef68a3e 99+"]]);
  // As in index.html; without it a phone lays the page out 980px wide.
  await page.evaluate(() => {
    const meta = document.createElement("meta");
    meta.name = "viewport";
    meta.content = "width=device-width, initial-scale=1.0";
    document.head.appendChild(meta);
  });
});

function readRow(page: Page, id: string) {
  return page.getByTestId(`outsource-row-${id}`).evaluate((row) => {
    const box = (el: Element | null) => {
      if (!el) return null;
      const { left, right, top, bottom, width } = el.getBoundingClientRect();
      return { left, right, top, bottom, width };
    };
    const name = row.querySelector<HTMLElement>(".outsource-row__codename")!;
    const body = box(row.querySelector(".outsource-row__body"))!;
    const open = row.querySelector<HTMLElement>(".outsource-row__task-open");
    return {
      row: box(row)!,
      body,
      name: box(name)!,
      nameCut: name.scrollWidth > name.clientWidth,
      nameOverflow: getComputedStyle(name).textOverflow,
      open: box(open),
      badge: box(row.querySelector(".member-card__unread"))!,
      mark: box(row.querySelector(".runtime-login-warning"))!,
      chip: box(row.querySelector(".outsource-row__chip")),
      type: box(row.querySelector(".outsource-row__type"))!,
      title: box(row.querySelector(".current-task-title"))!,
    };
  });
}

// The narrowest row there is: 264px less a group's indent and a scrollbar.
const NARROWEST_ROW = 231;

for (const { width, mobile, rowWidth } of [
  { width: 320, mobile: true, rowWidth: 276 },
  { width: 390, mobile: true, rowWidth: 346 },
  { width: 1440, mobile: false, rowWidth: 264 },
  { width: 1440, mobile: false, rowWidth: NARROWEST_ROW },
]) {
  test.describe(`width ${width}, rows of ${rowWidth}px`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: mobile, isMobile: mobile });

    test("name, open-task icon and 99+ share line 1 without touching, the marks and task type take line 2 and the title line 3", async ({
      mount,
      page,
    }) => {
      const cmp = await mount(<OutsourceRowLabelStory mobile={mobile} />);
      const rail = (await cmp.locator(".office__members").boundingBox())!;
      if (rowWidth === NARROWEST_ROW)
        await page.addStyleTag({
          content: `.outsource-panel__list { padding-right: ${264 - NARROWEST_ROW}px; }`,
        });

      for (const [id, name, chip] of [
        ["ow-first", "T-1002", null],
        ["ow-second", "T-1002-2", null],
        ["ow-old", "O-691", "#T-1002"],
        ["ow-legacy", "t-bcd87ef68a3e", null],
      ] as const) {
        const m = await readRow(page, id);
        const row = page.getByTestId(`outsource-row-${id}`);
        await expect(row.locator(".outsource-row__codename")).toHaveText(name);
        await expect(row.locator(".member-card__unread")).toHaveText("99+");

        expect(m.row.width, `${name}: row width`).toBe(rowWidth);
        expect(m.row.right, `${name}: row inside the rail`).toBeLessThanOrEqual(rail.x + rail.width + 0.5);
        expect(Math.abs(m.badge.right - m.body.right), `${name}: badge at the line's right end`).toBeLessThanOrEqual(0.5);
        const lastBeforeBadge = m.open ?? m.name;
        expect(lastBeforeBadge.right, `${name}: badge clear of what is left of it`).toBeLessThanOrEqual(m.badge.left - 4);
        const mid = (b: { top: number; bottom: number }) => (b.top + b.bottom) / 2;
        expect(Math.abs(mid(m.badge) - mid(m.name)), `${name}: badge on the name's line`).toBeLessThanOrEqual(1.5);

        if (chip === null) {
          expect(m.chip, `${name}: no task number beside it`).toBeNull();
          expect(m.open!.left, `${name}: icon after the name`).toBeGreaterThanOrEqual(m.name.right);
          expect(Math.abs(mid(m.open!) - mid(m.name)), `${name}: icon on the name's line`).toBeLessThanOrEqual(1.5);
        } else {
          expect(m.open, `${name}: the task number opens the task instead`).toBeNull();
          await expect(row.locator(".outsource-row__chip")).toHaveText(chip);
          expect(m.chip!.top, `${name}: task number under the name`).toBeGreaterThanOrEqual(m.name.bottom - 0.5);
          expect(m.chip!.right, `${name}: task number before the type`).toBeLessThanOrEqual(m.type.left);
        }

        expect(m.type.top, `${name}: type under the name`).toBeGreaterThanOrEqual(m.name.bottom - 0.5);
        expect(m.mark.right - (mobile ? 6 : 0), `${name}: mark before the type`).toBeLessThanOrEqual(m.type.left);
        expect(m.type.right, `${name}: type inside the row`).toBeLessThanOrEqual(m.body.right + 0.5);
        // The badge above must not narrow it: a type cut here uses the whole line.
        if (!mobile)
          expect(m.type.right, `${name}: the type runs to the row's end`).toBeGreaterThanOrEqual(m.body.right - 0.5);
        expect(m.title.top, `${name}: title under the type`).toBeGreaterThanOrEqual(m.type.bottom - 0.5);
        expect(m.nameOverflow, `${name}: a cut name ends in 「…」`).toBe("ellipsis");
        // Only the old-format id is longer than the rail's line.
        if (!mobile || id !== "ow-legacy")
          expect(m.nameCut, `${name}: cut`).toBe(id === "ow-legacy");
      }

      const nameWidth = async (id: string) => (await readRow(page, id)).name.width;
      expect(await nameWidth("ow-legacy-read"), "a name is as wide with nothing unread as with 99+").toBeCloseTo(
        await nameWidth("ow-legacy"),
        1,
      );

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
    });
  });
}

test.describe("on a touch screen", () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });

  test("the open-task icon takes taps over at least 32px each way and opens the task, while a tap on the name or the badge opens the chat", async ({
    mount,
    page,
  }) => {
    const cmp = await mount(<OutsourceRowLabelStory mobile />);
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
    const row = cmp.getByTestId("outsource-row-ow-first");
    const area = await row.locator(".outsource-row__task-open").evaluate((el) => {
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

    await row.locator(".outsource-row__task-open").tap();
    await expect(page.locator("body")).toHaveAttribute("data-opened", "task T-1002");
    await row.locator(".outsource-row__codename").tap();
    await expect(page.locator("body")).toHaveAttribute("data-opened", "chat ow-first");
    await cmp.getByTestId("outsource-task-ow-second").tap();
    await expect(page.locator("body")).toHaveAttribute("data-opened", "task T-1002");
    await cmp.getByTestId("outsource-unread-ow-second").tap();
    await expect(page.locator("body")).toHaveAttribute("data-opened", "chat ow-second");
  });
});

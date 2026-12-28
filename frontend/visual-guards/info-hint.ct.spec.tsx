// The ⓘ after a title: a tap pins its explanation in a bubble anchored to the
// icon, inside the viewport, without moving the page; a tap elsewhere closes
// it; a tap on an ⓘ inside a row never opens the row; Esc inside a dialog
// closes only the bubble; and the icon is level with the title's letters in
// Chromium and in WebKit, which place inline boxes differently. jsdom has no
// layout and no real hit-testing, so all of that lives here.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Locator, Page } from "@playwright/test";
import { InfoHintStory } from "./stories/InfoHintStory";
import { zh } from "../src/i18n/locales/zh";

const s = zh.settings;

async function pageOverflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

/** The bubble sits 6px under (or over) the icon's box, starting at its left
 * edge unless pulled back inside the 8px viewport margin, and is whole on screen. */
async function expectAnchored(page: Page, icon: Locator) {
  const tip = page.getByRole("tooltip");
  await expect(tip).toBeVisible();
  const i = (await icon.boundingBox())!;
  const t = (await tip.boundingBox())!;
  const vw = page.viewportSize()!.width;
  const below = Math.abs(t.y - (i.y + i.height + 6)) <= 1;
  const above = Math.abs(t.y + t.height - (i.y - 6)) <= 1;
  expect(below || above, `bubble ${t.y}..${t.y + t.height} vs icon ${i.y}..${i.y + i.height}`).toBe(true);
  expect(t.x === 8 || t.x + t.width === vw - 8 || Math.abs(t.x - i.x) <= 1, `bubble x ${t.x} vs icon x ${i.x}`).toBe(true);
  expect(t.x).toBeGreaterThanOrEqual(8);
  expect(t.x + t.width).toBeLessThanOrEqual(vw - 8 + 0.5);
  expect(await pageOverflow(page)).toBe(0);
}

/** Every ⓘ sits on the same line as the last character of the title before it. */
async function orphanIcons(page: Page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>(".info-hint__title")).flatMap((box) => {
      const title = box.querySelector(".info-hint__text")!.firstChild as Text;
      const r = document.createRange();
      r.setStart(title, title.length - 1);
      r.setEnd(title, title.length);
      const last = r.getBoundingClientRect();
      const icon = box.querySelector(".info-hint")!.getBoundingClientRect();
      const mid = (icon.top + icon.bottom) / 2;
      const beside = icon.left >= last.right - 0.5 && icon.left - last.right <= 8;
      return mid >= last.top && mid <= last.bottom && beside ? [] : [`${title.textContent} (${box.parentElement!.clientWidth}px, last line ${Math.round(last.right)})`];
    }),
  );
}

/** Rows whose title (with its ⓘ) runs into the control beside it. */
async function titlesIntoControl(page: Page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>(".param-row")).flatMap((row) => {
      const icon = row.querySelector(".param-row__name .info-hint")?.getBoundingClientRect();
      const control = row.querySelector(".param-pct, .set-toggle")?.getBoundingClientRect();
      const sameLine = icon && control && icon.bottom > control.top && icon.top < control.bottom;
      return icon && control && sameLine && icon.right > control.left ? [row.querySelector(".param-row__name")!.textContent] : [];
    }),
  );
}

/** Every drawn ⓘ whose centre is over 0.5px from the middle of a capital letter
 * of its title. A zero-size inline box stands on the title's baseline, and the
 * canvas gives the height of an H in the same font, measured large: Chromium on
 * Linux rounds it to whole pixels. */
async function offCentreIcons(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate(() => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    const icons = Array.from(document.querySelectorAll<HTMLElement>(".info-hint")).filter((el) => el.getClientRects().length > 0);
    const off = icons.flatMap((icon) => {
      const title = icon.parentElement!;
      const probe = document.createElement("span");
      probe.style.cssText = "display:inline-block;width:0;height:0";
      title.insertBefore(probe, icon);
      const baseline = probe.getBoundingClientRect().bottom;
      const box = icon.querySelector("svg")!.getBoundingClientRect();
      probe.remove();
      const cs = getComputedStyle(title);
      ctx.font = `${cs.fontWeight} 1000px ${cs.fontFamily}`;
      const capital = (ctx.measureText("H").actualBoundingBoxAscent / 1000) * parseFloat(cs.fontSize);
      const low = (box.top + box.bottom) / 2 - (baseline - capital / 2);
      return Math.abs(low) <= 0.5 ? [] : [`${title.closest(".info-hint__title")?.textContent} ${cs.fontSize}: ${low.toFixed(2)}px low`];
    });
    return { checked: icons.length, off };
  });
}

async function expectIconsCentred(page: Page, atLeast: number) {
  const { checked, off } = await offCentreIcons(page);
  expect(checked).toBeGreaterThanOrEqual(atLeast);
  expect(off).toEqual([]);
}

/** How far each painted ⓘ sits below the painted H before it. offCentreIcons
 * reads boxes, which cannot show the browser rounding a box to whole pixels
 * as it paints. */
async function paintedOffsets(page: Page) {
  const png = (await page.screenshot({ fullPage: true })).toString("base64");
  return page.evaluate(async (png) => {
    const img = new Image();
    img.src = `data:image/png;base64,${png}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const dpr = devicePixelRatio;
    // The middle of the ink within `line` and between the sides of `r`, in CSS
    // px, with half-covered edge rows counted by coverage.
    const inkMiddle = (r: DOMRect, line: DOMRect) => {
      const x = Math.floor(r.left * dpr);
      const width = Math.ceil(r.right * dpr) - x;
      const top = Math.ceil(line.top * dpr);
      const height = Math.floor(line.bottom * dpr) - top;
      const { data } = ctx.getImageData(x, top, width, height);
      const rows = Array.from({ length: height }, (_, y) =>
        Math.max(...Array.from({ length: width }, (_, i) => Math.abs(data[(y * width + i) * 4] - data[0]))),
      );
      const max = Math.max(...rows);
      if (max < 30) return NaN;
      const cover = rows.map((v) => v / max);
      const first = cover.findIndex((v) => v > 0.12);
      const last = cover.length - 1 - [...cover].reverse().findIndex((v) => v > 0.12);
      return (first + 1 - cover[first] + last + cover[last]) / 2 / dpr;
    };
    return Array.from(document.querySelectorAll<HTMLElement>(".info-hint")).map((icon) => {
      const text = icon.previousElementSibling!.firstChild as Text;
      const range = document.createRange();
      range.setStart(text, text.length - 1);
      range.setEnd(text, text.length);
      const line = icon.closest(".info-hint__title")!.parentElement!.getBoundingClientRect();
      const low = inkMiddle(icon.querySelector("svg")!.getBoundingClientRect(), line) - inkMiddle(range.getBoundingClientRect(), line);
      return { size: getComputedStyle(icon).fontSize, low };
    });
  }, png);
}

async function tapOutside(page: Page) {
  await page.mouse.click(2, page.viewportSize()!.height - 2);
}

for (const width of [390, 1440]) {
  test.describe(`width ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
    });

    test("安全性設定: a tap opens the bubble at the icon, the page does not overflow, a tap elsewhere closes it, no icon wraps alone, and no title runs into its control", async ({ mount, page }) => {
      await mount(<InfoHintStory mode="settings" />);
      await page.getByTestId("settings-security-entry").click();
      const icon = page.getByRole("img", { name: `關於 ${s.agentTokenTtl}` });
      await expect(icon).toBeVisible();
      const sessionIcon = page.getByRole("img", { name: `關於 ${s.sessionTtl}` });
      await expect(sessionIcon).toBeVisible();
      expect(await page.getByRole("tooltip").count()).toBe(0);
      expect(await orphanIcons(page)).toEqual([]);
      expect(await titlesIntoControl(page)).toEqual([]);

      const target = (await icon.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const a = getComputedStyle(el, "::after");
        return { w: r.width - 2 * parseFloat(a.left), h: r.height - 2 * parseFloat(a.top) };
      }));
      expect(target.w).toBeGreaterThanOrEqual(24);
      expect(target.h).toBeGreaterThanOrEqual(24);

      await icon.click();
      await expectAnchored(page, icon);
      await expect(page.getByRole("tooltip")).toHaveText(s.agentTokenTtlSub);
      await expect(page.locator("#param-agent-ttl")).not.toBeFocused();

      await tapOutside(page);
      await expect(page.getByRole("tooltip")).toHaveCount(0);

      await sessionIcon.click();
      await expectAnchored(page, sessionIcon);
      await expect(page.getByRole("tooltip")).toHaveText(s.sessionTtlSub);
      await tapOutside(page);
      await expect(page.getByRole("tooltip")).toHaveCount(0);
    });

    test("全域情境: tapping a row's ⓘ shows its text and does not open the row", async ({ mount, page }) => {
      await mount(<InfoHintStory mode="settings" />);
      await page.getByTestId("settings-global-context-entry").click();
      const row = page.getByTestId("boot-doc-entry-system_interaction");
      const icon = row.getByTestId("info-hint");
      await icon.click();
      await expectAnchored(page, icon);
      await expect(page.getByRole("tooltip")).toHaveText(s.systemSub);
      await expect(row).toBeVisible();
      await expect(page.getByRole("heading", { name: s.systemName })).toHaveCount(0);
      await expect(page.getByTestId("boot-doc-entry-task_closeout").getByTestId("info-hint")).toHaveCount(0);
      expect(await orphanIcons(page)).toEqual([]);

      await tapOutside(page);
      await expect(page.getByRole("tooltip")).toHaveCount(0);
      await expect(row).toBeVisible();
    });

    test("頭像選單與通知信箱頁面: ⓘ 說明包含寄送通知所需資訊", async ({ mount, page }) => {
      await mount(<InfoHintStory mode="menu" />);
      await expect(page.getByRole("button", { name: zh.profile.accountSecurity }).getByTestId("info-hint")).toHaveCount(0);
      const row = page.getByRole("button", { name: zh.profile.pushContactEmail });
      await expect(row).toHaveAccessibleDescription(zh.profile.pushContactEmailPrivacy);
      const icon = row.getByTestId("info-hint");
      await icon.click();
      await expectAnchored(page, icon);
      await expect(page.getByRole("tooltip")).toHaveText(zh.profile.pushContactEmailPrivacy);
      await expect(page.locator(".profile-dd__back")).toHaveCount(0);
      await row.click();
      const fieldIcon = page.locator(".profile-dd__field-label").getByTestId("info-hint");
      await fieldIcon.click();
      await expectAnchored(page, fieldIcon);
      await expect(page.getByRole("tooltip")).toHaveText(zh.profile.pushContactEmailPrivacy);
    });

    test("對話框: Esc closes only the bubble, and the next Esc closes the dialog", async ({ mount, page }) => {
      await mount(<InfoHintStory mode="dialog" />);
      await page.getByTestId("info-hint").click();
      await expect(page.getByRole("tooltip")).toHaveText("對話框裡的說明");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("tooltip")).toHaveCount(0);
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("dialog-closed")).toBeVisible();
    });
  });
}

test("a wrapping title keeps its last character and the ⓘ on one line at every width", async ({ mount, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(<InfoHintStory mode="wrap" />);
  await expect(page.getByTestId("info-hint").first()).toBeVisible();
  expect(await orphanIcons(page)).toEqual([]);
});

for (const engine of ["", " @webkit"]) {
  test.describe(`the ⓘ is level with its title${engine}`, () => {
    test("as painted, at every font size", async ({ mount, page }) => {
      await mount(<InfoHintStory mode="sizes" />);
      await expect(page.getByTestId("info-hint")).toHaveCount(27);
      const painted = await paintedOffsets(page);
      // Browsers draw the letters themselves on whole pixels, which alone can be 0.5px.
      expect(painted).toHaveLength(27);
      expect(painted.filter((p) => !(Math.abs(p.low) <= 0.6))).toEqual([]);
    });

    test("in the profile menu and its channel page, where tapping it does not go back", async ({ mount, page }) => {
      await mount(<InfoHintStory mode="menu" />);
      await expect(page.getByRole("button", { name: zh.profile.pushContactEmail })).toBeVisible();
      await expectIconsCentred(page, 1);
      await page.getByTestId("profile-channel-row").click();
      const back = page.getByRole("button", { name: zh.channel.menuTitle, exact: true });
      await expect(back).toHaveAccessibleDescription(zh.channel.about);
      await expectIconsCentred(page, 1);
      await back.getByTestId("info-hint").click();
      await expect(page.getByRole("tooltip")).toHaveText(zh.channel.about);
      await expect(back).toBeVisible();
    });

    for (const entry of ["global-context", "security", "params", "advanced"]) {
      test(`on the settings page ${entry}`, async ({ mount, page }) => {
        await mount(<InfoHintStory mode="settings" />);
        await page.getByTestId(`settings-${entry}-entry`).click();
        await expect(page.getByTestId("info-hint").first()).toBeVisible();
        await expectIconsCentred(page, 1);
      });
    }
  });
}

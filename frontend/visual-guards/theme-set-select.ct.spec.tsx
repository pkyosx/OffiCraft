// The 主題設定 dialog with 依時段切換 on: 套組 is its name and select on one row,
// and 新增時段 and the split 儲存 ▾ share one row under the slots at phone and
// desktop widths; the ▾ menu (儲存時段, 更新「…」, 存成新套組…) opens inside the
// dialog, nothing scrolling sideways, a long set name cut to one line. A
// hand-edited slot reads 自訂, picking a set fills every slot, 存成新套組… asks
// for one name and follows the new set, and Tab / Shift+Tab out of the menu
// close it and move focus to the control after / before it.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Locator, Page } from "@playwright/test";
import { ThemeSetSelectStory } from "./stories/ThemeSetSelectStory";

const SHOTS = process.env.THEME_SET_SHOTS_DIR;
const LONG = `早班${"長".repeat(75)}`;

async function middle(el: Locator) {
  const box = await el.boundingBox();
  expect(box, "laid out").toBeTruthy();
  return box!.y + box!.height / 2;
}

async function oneRowInside(page: Page, buttons: Locator[], box: Locator) {
  const row = await middle(buttons[0]);
  const outer = (await box.boundingBox())!;
  for (const b of buttons) {
    const label = (await b.textContent()) ?? "";
    expect(Math.abs((await middle(b)) - row), label).toBeLessThan(6);
    const bb = (await b.boundingBox())!;
    expect(bb.x + bb.width, label).toBeLessThanOrEqual(outer.x + outer.width);
    expect(await b.evaluate((el) => el.getClientRects().length)).toBe(1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

for (const engine of ["", " @webkit"]) {
  test(`a slot's time and theme fields are the same height${engine}`, async ({ mount, page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mount(<ThemeSetSelectStory />);
    const dialog = page.getByTestId("theme-appearance-dialog");
    const time = dialog.getByLabel("開始時間 1");
    await expect(time).toBeVisible();
    const [timeBox, themeBox] = [(await time.boundingBox())!, (await dialog.getByLabel("主題 1", { exact: true }).boundingBox())!];
    expect(themeBox.y).toBeCloseTo(timeBox.y, 1);
    expect(themeBox.height).toBeCloseTo(timeBox.height, 1);
  });
}

for (const width of [390, 1440]) {
  test(`width ${width}: 套組 sits on its name's row, 新增時段 and 儲存 ▾ share a row, and the ▾ menu, with 更新「…」 for an edited followed custom set, stays inside the dialog`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await mount(<ThemeSetSelectStory />);
    const dialog = page.getByTestId("theme-appearance-dialog");
    const box = dialog.locator(".ts-modal__box");
    const select = dialog.getByRole("combobox", { name: "套組", exact: true });
    await expect(select).toHaveValue("office");
    await expect(select.locator("option")).toHaveText(["辦公室", "OffiCraft 插畫風"]);

    const setRow = select.locator("xpath=..");
    const name = setRow.locator(".param-row__name");
    expect(Math.abs((await middle(name)) - (await middle(select)))).toBeLessThan(6);
    expect(await name.evaluate((el) => el.getClientRects().length)).toBe(1);
    await expect(setRow.getByRole("button")).toHaveCount(0);

    const add = dialog.getByRole("button", { name: "新增時段" });
    const save = dialog.getByRole("button", { name: "儲存", exact: true });
    const more = dialog.getByRole("button", { name: "更多儲存方式" });
    await oneRowInside(page, [add, save, more], box);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/theme-set-${width}.png` });

    await dialog.getByLabel("開始時間 2").fill("17:00");
    await expect(select).toHaveValue("");
    await expect(select.locator("option")).toHaveText(["辦公室", "OffiCraft 插畫風", "自訂"]);

    await select.selectOption("office");
    await expect(dialog.getByLabel("開始時間 2")).toHaveValue("16:00");
    await expect(select).toHaveValue("office");

    await dialog.getByLabel("開始時間 1").fill("05:30");
    await more.click();
    await dialog.getByRole("menuitem", { name: "存成新套組…" }).click();
    const naming = page.getByRole("dialog", { name: "存成套組" });
    await naming.getByLabel("套組名稱").fill(LONG);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByTestId("theme-set-save-as-btn").click();
    await expect(naming).toHaveCount(0);
    await expect(select).toHaveValue(/^set-[0-9a-z]{8}$/);
    await expect(select.locator("option")).toHaveText(["辦公室", "OffiCraft 插畫風", LONG]);
    const [selectBox, setRowBox] = [(await select.boundingBox())!, (await setRow.boundingBox())!];
    expect(selectBox.x + selectBox.width).toBeLessThanOrEqual(setRowBox.x + setRowBox.width);
    await expect(dialog.getByLabel("開始時間 1")).toHaveValue("05:30");

    await dialog.getByLabel("開始時間 2").fill("15:00");
    await more.click();
    const menu = dialog.getByRole("menu", { name: "更多儲存方式" });
    await expect(menu.getByRole("menuitem")).toHaveText(["儲存時段", `更新「${LONG}」`, "存成新套組…"]);
    const update = menu.getByRole("menuitem", { name: `更新「${LONG}」`, exact: true });
    await expect(update).toHaveAttribute("data-hint", `更新「${LONG}」`);
    expect(await update.locator(".ts-save-menu__name").evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    const [menuBox, outer] = [(await menu.boundingBox())!, (await box.boundingBox())!];
    expect(menuBox.x).toBeGreaterThanOrEqual(outer.x);
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(outer.x + outer.width);
    expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(outer.y + outer.height);
    for (const item of await menu.getByRole("menuitem").all()) {
      expect(await item.evaluate((el) => el.getClientRects().length)).toBe(1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/theme-set-update-${width}.png` });
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(dialog).toBeVisible();

    await more.click();
    await expect(menu).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(menu).toHaveCount(0);
    await expect(dialog.locator('[aria-label="關於 動畫"]')).toBeFocused();
    await more.click();
    await expect(menu).toBeVisible();
    await page.keyboard.press("Shift+Tab");
    await expect(menu).toHaveCount(0);
    await expect(more).toBeFocused();
  });
}

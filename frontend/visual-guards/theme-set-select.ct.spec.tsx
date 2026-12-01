// The 套組 select in the 主題設定 dialog: its name and select share one row at
// phone and desktop widths, nothing scrolls sideways, a hand-edited slot reads
// 自訂, and picking a set after that fills every slot from the set.
import { test, expect } from "@playwright/experimental-ct-react";
import { ThemeSetSelectStory } from "./stories/ThemeSetSelectStory";

const SHOTS = process.env.THEME_SET_SHOTS_DIR;

for (const width of [390, 1440]) {
  test(`width ${width}: the 套組 select sits on its name's row and an edited slot reads 自訂 until a set is picked`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await mount(<ThemeSetSelectStory />);
    const dialog = page.getByTestId("theme-appearance-dialog");
    const select = dialog.getByRole("combobox", { name: "套組", exact: true });
    await expect(select).toHaveValue("office");
    await expect(select.locator("option")).toHaveText(["辦公室"]);

    const row = select.locator("xpath=..");
    const name = row.locator(".param-row__name");
    const [nameBox, selectBox] = [await name.boundingBox(), await select.boundingBox()];
    expect(nameBox && selectBox, "both laid out").toBeTruthy();
    expect(Math.abs(nameBox!.y + nameBox!.height / 2 - (selectBox!.y + selectBox!.height / 2))).toBeLessThan(6);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/theme-set-${width}.png` });

    await dialog.getByLabel("開始時間 2").fill("17:00");
    await expect(select).toHaveValue("");
    await expect(select.locator("option")).toHaveText(["辦公室", "自訂"]);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/theme-set-custom-${width}.png` });

    await select.selectOption("office");
    await expect(dialog.getByLabel("開始時間 2")).toHaveValue("16:00");
    await expect(select).toHaveValue("office");
  });
}

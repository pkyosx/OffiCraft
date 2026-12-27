// What jsdom cannot show about hover hints: that the browser reports the mouse
// on a disabled button, that a real tap opens nothing, when the bubble is
// painted, where it lands, and whether a name is really cut off.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Page } from "@playwright/test";
import { HintLayerStory } from "./stories/HintLayerStory";

const hint = (page: Page) => page.getByRole("tooltip");

for (const engine of ["", " @webkit"]) {
  test(`a disabled button shows its hint, over its text and over its own padding${engine}`, async ({ mount, page }) => {
    await mount(<HintLayerStory />);
    const wake = page.getByRole("button", { name: "wake" });
    await wake.locator("span").hover();
    await expect(hint(page)).toHaveText("目前沒有機器在線");
    await page.mouse.move(600, 300);
    await expect(hint(page)).toHaveCount(0);
    await wake.hover({ position: { x: 2, y: 2 } });
    await expect(hint(page)).toHaveText("目前沒有機器在線");
  });

  test(`one Escape closes the dialog whose button shows a hint, and the hint${engine}`, async ({ mount, page }) => {
    await mount(<HintLayerStory />);
    await page.getByRole("button", { name: "關閉" }).hover();
    await expect(hint(page)).toHaveText("關閉對話框");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(hint(page)).toHaveCount(0);
  });

  test(`a button that focus scrolls into view shows its hint and keeps it${engine}`, async ({ mount, page }) => {
    await mount(<HintLayerStory />);
    await page.getByRole("button", { name: "below the fold" }).evaluate(
      (button) =>
        new Promise((afterScroll) => {
          button.parentElement!.addEventListener("scroll", () => setTimeout(afterScroll, 300), { once: true });
          button.focus();
        }),
    );
    await expect(hint(page)).toHaveText("捲動後才看得到");
  });
}

test("the hint is on screen by the frame after the mouse arrives", async ({ mount, page }) => {
  await mount(<HintLayerStory />);
  const copy = page.getByRole("button", { name: "copy" });
  const seen = copy.evaluate(
    (el) =>
      new Promise<string | null>((resolve) => {
        const nextFrame = () => new Promise((done) => requestAnimationFrame(done));
        el.addEventListener(
          "pointerover",
          async () => {
            await nextFrame();
            await nextFrame();
            const bubble = document.querySelector<HTMLElement>('[role="tooltip"]');
            resolve(bubble && getComputedStyle(bubble).visibility === "visible" ? bubble.innerText : null);
          },
          { once: true },
        );
      }),
  );
  await copy.hover();
  expect(await seen).toBe("複製訊息");
});

test.describe("touch", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("a tap does the button's work once and shows no hint", async ({ mount, page }) => {
    await mount(<HintLayerStory />);
    await page.getByRole("button", { name: "copy" }).tap();
    await expect(page.getByTestId("copies")).toHaveText("1");
    await expect(hint(page)).toHaveCount(0);
  });
});

for (const width of [390, 1440]) {
  for (const { name, gap } of [
    { name: "right edge", gap: "below" },
    { name: "bottom edge", gap: "above" },
    { name: "taller than the screen", gap: null },
  ]) {
    test(`width ${width}: the hint of the button "${name}" is whole on screen, 8px or more from every edge${gap ? `, and 6px ${gap} the button` : ""}`, async ({ mount, page }) => {
      await page.setViewportSize({ width, height: 844 });
      await mount(<HintLayerStory />);
      const button = page.getByRole("button", { name });
      await button.hover();
      await expect(hint(page)).toBeVisible();
      const box = (await hint(page).boundingBox())!;
      expect(box.height, "the text wraps").toBeGreaterThan(40);
      expect(box.x).toBeGreaterThanOrEqual(8);
      expect(box.y).toBeGreaterThanOrEqual(8);
      expect(box.x + box.width).toBeLessThanOrEqual(width - 8 + 0.5);
      expect(box.y + box.height).toBeLessThanOrEqual(844 - 8 + 0.5);
      const at = (await button.boundingBox())!;
      if (gap === "below") expect(box.y - (at.y + at.height)).toBeCloseTo(6, 0);
      if (gap === "above") expect(at.y - (box.y + box.height)).toBeCloseTo(6, 0);
    });
  }
}

test("a name cut off in its chip shows in full; one shown whole leaves the chip's own hint", async ({ mount, page }) => {
  await mount(<HintLayerStory />);
  await page.getByTestId("cut-name").hover();
  await expect(hint(page)).toHaveText("名字長到放不下的成員 Bartholomew");
  await page.getByTestId("cut-inline").hover({ position: { x: 5, y: 5 } });
  await expect(hint(page), "an inline text is cut by the line it sits in").toHaveText("寫在一行裡的長標題");
  await page.getByTestId("whole-name").hover();
  await expect(hint(page)).toHaveText("傳訊息給開卡人");
});

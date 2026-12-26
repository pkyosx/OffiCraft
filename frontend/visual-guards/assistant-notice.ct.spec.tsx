// The dialog can open from the avatar menu, which paints above a plain
// .confirm-modal. Which of the two is on top is a question only a browser
// answers (mutant: drop the z-index in assistant-notice.css).
import { test, expect } from "@playwright/experimental-ct-react";
import { AssistantNoticeStory } from "./stories/AssistantNoticeStory";

for (const width of [320, 390, 1280]) {
  test(`${width}px: the dialog covers the avatar menu and fits the window`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 800 });
    await mount(<AssistantNoticeStory />);
    const at = await page.evaluate(() => {
      const menu = document.querySelector(".profile-dd")!.getBoundingClientRect();
      const box = document.querySelector(".assistant-notice .confirm-modal__box")!.getBoundingClientRect();
      const top = document.elementFromPoint(menu.left + menu.width / 2, menu.top + 20)!;
      return { covered: !!top.closest(".assistant-notice"), left: box.left, right: box.right };
    });
    expect(at.covered).toBe(true);
    expect(at.left).toBeGreaterThanOrEqual(0);
    expect(at.right).toBeLessThanOrEqual(width);
    await page.getByTestId("assistant-notice-close").click({ trial: true });
  });
}

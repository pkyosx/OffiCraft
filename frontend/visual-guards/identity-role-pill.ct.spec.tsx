// The member detail panel's role pill: the role under the name is the button
// into Settings › 角色誌, so it must read as a button without hover (a visible
// border), stay inside the identity card at phone widths, and work from the
// keyboard.
import { test, expect } from "@playwright/experimental-ct-react";
import { MemberRolePillStory } from "./stories/MemberRolePillStory";

const NAME = { zh: "角色定義：特助", en: "Role definition: Assistant" } as const;

for (const width of [320, 390, 1440]) {
  for (const language of ["zh", "en"] as const) {
    test(`${width}px ${language}: the role pill has a visible border, sits inside the identity card's status line, and Enter opens the role`, async ({ mount, page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((lang) => localStorage.setItem("oc.language", lang), language);
      const cmp = await mount(<MemberRolePillStory />);

      const pill = cmp.getByRole("button", { name: NAME[language] });
      await expect(pill).toBeVisible();
      const border = await pill.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { style: cs.borderTopStyle, width: parseFloat(cs.borderTopWidth), color: cs.borderTopColor };
      });
      expect(border.style).toBe("solid");
      expect(border.width).toBeGreaterThanOrEqual(1);
      expect(border.color).not.toBe("rgba(0, 0, 0, 0)");

      const box = (await pill.boundingBox())!;
      const status = (await cmp.locator(".mp-identity__status").boundingBox())!;
      const card = (await cmp.locator(".mp-identity").boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(status.x - 0.5);
      expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width);
      expect(box.y).toBeGreaterThanOrEqual(status.y - 0.5);
      expect(box.y + box.height).toBeLessThanOrEqual(status.y + status.height + 0.5);
      expect(await pill.locator("svg").count()).toBe(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

      await pill.focus();
      await expect(pill).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.locator("[data-role-opened]")).toHaveAttribute("data-role-opened", "1");
    });
  }
}

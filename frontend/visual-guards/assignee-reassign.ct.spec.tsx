// 負責人 block with a long name + the 轉派 icon on the card's first line.
//
// Contract: a long assignee name ellipses inside the person block, which holds
// no button; the 轉派 icon sits on the head's first line, right before the
// expand mark, fully inside the card. jsdom has no layout, so this is measured
// in a real browser.
import { test, expect } from "@playwright/experimental-ct-react";
import { TaskCardAssigneeStory } from "./stories/TaskCardAssigneeStory";

for (const width of [1280, 390, 320]) {
  test(`width ${width}: a long 負責人 name ellipses inside the card and 轉派 stays on the first line`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const cmp = await mount(<TaskCardAssigneeStory />);
    const card = page.getByTestId("task-card");
    const icon = cmp.getByTestId("task-reassign");
    await expect(icon).toBeVisible();

    const g = await card.evaluate((el) => {
      const box = (n: Element) => n.getBoundingClientRect();
      const block = el.querySelector("[data-testid='task-assignee-row']")!;
      const name = el.querySelector<HTMLElement>("[data-testid='task-executor']")!;
      const reassign = el.querySelector("[data-testid='task-reassign']")!;
      const status = el.querySelector("[data-testid='task-status']")!;
      const mid = (n: Element) => box(n).top + box(n).height / 2;
      return {
        cardRight: box(el).right,
        blockRight: box(block).right,
        nameTruncated: name.scrollWidth > name.clientWidth,
        blockButtons: [...block.querySelectorAll("button")].map((b) => b.dataset.testid ?? ""),
        iconRight: box(reassign).right,
        iconOnFirstLine: Math.abs(mid(reassign) - mid(status)) <= 3,
        iconAboveBlock: box(reassign).bottom <= box(block).top,
      };
    });
    if (width <= 390) expect(g.nameTruncated, "the long name ellipses").toBe(true);
    expect(g.blockRight, "person block inside the card").toBeLessThanOrEqual(g.cardRight + 0.5);
    expect(g.blockButtons, "no 轉派 inside the person block").not.toContain("task-reassign");
    expect(g.iconRight, "轉派 inside the card").toBeLessThanOrEqual(g.cardRight + 0.5);
    expect(g.iconOnFirstLine, "轉派 on the head's first line").toBe(true);
    expect(g.iconAboveBlock, "轉派 above the person block").toBe(true);
  });
}

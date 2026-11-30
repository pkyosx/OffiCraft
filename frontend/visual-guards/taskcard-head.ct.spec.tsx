// Task card head line + the expanded card's meta rows, measured in real layout (jsdom has none).
//
// Contract:
//   · 狀態 icon · #ID, the ⇄ 轉派 button and the ▸ expand mark always share
//     the first line, at 320 / 390 / 1440 in zh and en, also with every glyph
//     0.5px wider, for every status. 優先權 joins that line from 390 up; at 320
//     the 246px row has no room for it in en (status + #ID + 優先權 + ⇄ + ▸
//     measure ≥ 250px) and it wraps below. The rare 轉派中 lock joins it only
//     at 1440 (at 390 en the badges need 312px of a 262px badge row);
//   · nothing in the head crosses the card's right edge and the page never
//     scrolls sideways;
//   · an open card's 轉派 is the 24px head icon button sitting right before
//     the expand mark, right of every badge on the first line; a closed card
//     has none;
//   · every status icon renders at the same size, in its status colour, and
//     each status with a workflow-step twin (進行中、未開始、等我回覆、等待外部、
//     完成、標為重複) paints whatever the theme sets as that step's colour, and
//     可結案 and 終止 paint their own tokens;
//   · hovering a status icon shows its status name on the next frame (an
//     InstantHint, not a native title); opening the menu by click or tap drops
//     the hint and it stays gone while the menu is open;
//   · collapsed, the meta shows 到期日 then 類型 and no 更多 toggle; expanded,
//     產物／建立者 sit right under 類型 and stay inside the card at
//     320 / 390 / 1440 in zh and en.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Locator, Page } from "@playwright/test";
import { TaskCardHeadStory } from "./stories/TaskCardHeadStory";

async function pageOverflow(page: Page) {
  return page.evaluate(() => {
    const de = document.documentElement;
    const list = document.querySelector(".tasks") as HTMLElement | null;
    if (!list) return { missing: true, page: -2, tasks: -2 };
    return {
      missing: false,
      page: de.scrollWidth - de.clientWidth,
      tasks: list.scrollWidth - list.clientWidth,
    };
  });
}

async function headGeometry(card: Locator) {
  return card.evaluate((el: Element) => {
    const box = (n: Element) => n.getBoundingClientRect();
    const row = el.querySelector(".task-card__badge-row")!;
    const mark = el.querySelector(".task-card__expand-mark")!;
    const reassign = el.querySelector("[data-testid='task-reassign']");
    const items = [...row.children, ...(reassign ? [reassign] : []), mark].map((n) => box(n));
    const mid = (n: Element | null) => (n ? box(n).top + box(n).height / 2 : null);
    const icon = el.querySelector(".card-head__status-icon svg")!;
    const cardBox = box(el);
    const lineTop = box(row.children[0]).top;
    return {
      itemCount: row.children.length,
      firstLine: [row.children[0], row.children[1], reassign, mark].filter(Boolean).map((n) => mid(n)!),
      priorityMid: mid(el.querySelector(".task-card__prio")),
      lockMid: mid(el.querySelector("[data-testid='task-lock']")),
      statusMid: mid(row.children[0])!,
      badgesOnFirstLine: [...row.children].filter((n) => Math.abs(box(n).top - lineTop) < 3).map((n) => box(n).right),
      maxRight: Math.max(...items.map((r) => r.right)),
      cardRight: cardBox.right,
      cardOverflow: (el as HTMLElement).scrollWidth - (el as HTMLElement).clientWidth,
      icon: { w: box(icon).width, h: box(icon).height },
      reassign: reassign
        ? {
            w: box(reassign).width,
            h: box(reassign).height,
            left: box(reassign).left,
            beforeMark: reassign.nextElementSibling === mark,
            gapToMark: box(mark).left - box(reassign).right,
          }
        : null,
    };
  });
}

const CLOSED_CARDS = new Set([5, 6, 7]);

for (const width of [320, 390, 1440]) {
  for (const language of ["zh", "en"] as const) {
    for (const wider of [false, true]) {
  test(`width ${width} ${language}${wider ? " +0.5px" : ""}: every card head stays on one line, inside the card, with a same-size status icon and 轉派 before the expand mark`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const cmp = await mount(<TaskCardHeadStory language={language} />);
    if (wider) await page.addStyleTag({ content: "* { letter-spacing: 0.5px !important; }" });
    const cards = cmp.locator(".task-card");
    await expect(cards).toHaveCount(8);

    const first = await headGeometry(cards.first());
    expect(first.itemCount, "status · #ID · priority · lock").toBe(4);

    for (let i = 0; i < 8; i++) {
      const g = await headGeometry(cards.nth(i));
      const spread = Math.max(...g.firstLine) - Math.min(...g.firstLine);
      expect(spread, `card ${i}: 狀態 · #ID · 轉派 · ▸ share the first line`).toBeLessThanOrEqual(3);
      if (width >= 390 && g.priorityMid !== null) {
        expect(Math.abs(g.priorityMid - g.statusMid), `card ${i}: 優先權 on the first line`).toBeLessThanOrEqual(3);
      }
      if (width >= 1440 && g.lockMid !== null) {
        expect(Math.abs(g.lockMid - g.statusMid), `card ${i}: 轉派中 on the first line`).toBeLessThanOrEqual(3);
      }
      expect(g.maxRight, `card ${i}: head stays inside the card`).toBeLessThanOrEqual(
        g.cardRight + 0.5
      );
      expect(g.cardOverflow, `card ${i}: no sideways overflow`).toBe(0);
      expect(g.icon, `card ${i}: icon size`).toEqual({ w: 18, h: 18 });
      if (CLOSED_CARDS.has(i)) {
        expect(g.reassign, `card ${i}: a closed card has no 轉派`).toBeNull();
      } else {
        expect(g.reassign, `card ${i}: 轉派 is on the head`).not.toBeNull();
        const r = g.reassign!;
        expect([r.w, r.h], `card ${i}: 轉派 is the 24px head icon button`).toEqual([24, 24]);
        expect(r.beforeMark, `card ${i}: 轉派 sits right before the expand mark`).toBe(true);
        expect(r.gapToMark, `card ${i}: 轉派 hugs the expand mark`).toBeLessThanOrEqual(8.5);
        expect(r.left, `card ${i}: 轉派 right of the first line's badges`).toBeGreaterThanOrEqual(
          Math.max(...g.badgesOnFirstLine)
        );
      }
    }

    const colours = await cmp
      .locator(".card-head__status-icon")
      .evaluateAll((els) => els.map((el) => getComputedStyle(el).color));
    expect(new Set(colours).size, "every status has its own colour").toBe(8);

    await page.evaluate(() => {
      const root = document.documentElement.style;
      root.setProperty("--color-step-progress", "rgb(201, 202, 203)");
      root.setProperty("--color-step-pending", "rgb(11, 22, 33)");
      root.setProperty("--color-step-waiting-owner", "rgb(44, 55, 66)");
      root.setProperty("--color-step-waiting-external", "rgb(77, 88, 99)");
      root.setProperty("--color-step-done", "rgb(101, 102, 103)");
      root.setProperty("--color-step-superseded", "rgb(151, 152, 153)");
      root.setProperty("--color-ready-for-done", "rgb(171, 172, 173)");
      root.setProperty("--color-danger", "rgb(191, 192, 193)");
    });
    const stepPainted = await cmp
      .locator(".card-head__status-icon")
      .evaluateAll((els) => els.map((el) => getComputedStyle(el).color));
    expect(
      stepPainted,
      "進行中／未開始／等我回覆／等待外部 and 完成／標為重複 paint the theme's step colours, 可結案 and 已放棄 their own"
    ).toEqual([
      "rgb(201, 202, 203)",
      "rgb(11, 22, 33)",
      "rgb(44, 55, 66)",
      "rgb(77, 88, 99)",
      "rgb(171, 172, 173)",
      "rgb(101, 102, 103)",
      "rgb(191, 192, 193)",
      "rgb(151, 152, 153)",
    ]);

    const overflow = await pageOverflow(page);
    expect(overflow.missing).toBe(false);
    expect(overflow.page).toBe(0);
    expect(overflow.tasks).toBe(0);
  });
    }
  }
}

for (const width of [320, 390, 1440]) {
  for (const language of ["zh", "en"] as const) {
    test(`width ${width} ${language}: 類型 sits right under 到期日 on the collapsed card, and the expanded card adds 產物／建立者 right under 類型, inside the card`, async ({
      mount,
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      const cmp = await mount(<TaskCardHeadStory language={language} />);
      const card = cmp.locator(".task-card").first();
      await expect(card.getByTestId("task-assignee-link")).toBeVisible();
      await expect(card.getByTestId("task-meta-more-toggle")).toHaveCount(0);
      await expect(card.getByTestId("task-meta-more")).toHaveCount(0);
      await expect(card.getByTestId("task-type")).toBeVisible();

      const typeGeometry = () =>
        card.evaluate((el) => {
          const meta = el.querySelector(".card-meta")!;
          const due = meta.querySelector(".task-card__due")!;
          const typeLabel = meta.querySelector(".task-card__due-row")!.nextElementSibling!;
          const typeValue = typeLabel.nextElementSibling!;
          return {
            typeLabelIsType: typeValue.querySelector("[data-testid='task-type']") !== null,
            labelLeftGap: Math.abs(
              typeLabel.getBoundingClientRect().left - due.previousElementSibling!.getBoundingClientRect().left
            ),
            typeTop: typeLabel.getBoundingClientRect().top,
            dueBottom: due.getBoundingClientRect().bottom,
            typeRight: typeValue.getBoundingClientRect().right,
            moreFollowsType: typeValue.nextElementSibling === meta.querySelector("[data-testid='task-meta-more']"),
            cardRight: el.getBoundingClientRect().right,
          };
        });
      const collapsed = await typeGeometry();
      expect(collapsed.typeLabelIsType, "類型 comes right after 到期日").toBe(true);
      expect(collapsed.labelLeftGap).toBeLessThan(1);
      expect(collapsed.typeTop).toBeGreaterThanOrEqual(collapsed.dueBottom);
      expect(collapsed.typeRight).toBeLessThanOrEqual(collapsed.cardRight + 0.5);

      await card.locator(".task-card__title").click();
      await expect(card).toHaveAttribute("aria-expanded", "true");
      await expect(card.getByTestId("task-type")).toBeVisible();
      await expect(card.getByTestId("task-artifacts-badge")).toBeVisible();
      await expect(card.getByTestId("task-creator")).toBeVisible();
      expect((await typeGeometry()).moreFollowsType, "產物／建立者 come right after 類型").toBe(true);

      const g = await card.evaluate((el) => {
        const cardBox = el.getBoundingClientRect();
        const meta = el.querySelector(".card-meta")!;
        const more = meta.querySelector("[data-testid='task-meta-more']")!;
        const due = meta.querySelector(".task-card__due")!;
        const rows = [...more.querySelectorAll(":scope > *, .task-card__artifacts-row > *")];
        const labels = [...more.querySelectorAll(".card-meta__label")].map((n) =>
          n.getBoundingClientRect().left
        );
        return {
          rowCount: rows.length,
          maxRight: Math.max(...rows.map((n) => n.getBoundingClientRect().right)),
          labelLefts: labels,
          dueLabelLeft: due.previousElementSibling!.getBoundingClientRect().left,
          dueBottom: due.getBoundingClientRect().bottom,
          moreTop: more.getBoundingClientRect().top,
          cardRight: cardBox.right,
          cardOverflow: (el as HTMLElement).scrollWidth - (el as HTMLElement).clientWidth,
        };
      });
      expect(g.rowCount).toBeGreaterThanOrEqual(4);
      expect(g.moreTop).toBeGreaterThanOrEqual(g.dueBottom);
      for (const left of g.labelLefts) expect(Math.abs(left - g.dueLabelLeft)).toBeLessThan(1);
      expect(g.maxRight).toBeLessThanOrEqual(g.cardRight + 0.5);
      expect(g.cardOverflow).toBe(0);

      const overflow = await pageOverflow(page);
      expect(overflow.missing).toBe(false);
      expect(overflow.page).toBe(0);
      expect(overflow.tasks).toBe(0);
    });
  }
}

async function tooltipAfterOneFrame(page: Page) {
  return page.evaluate(
    () =>
      new Promise<{ text: string; visible: boolean } | null>((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const tip = document.querySelector<HTMLElement>("[role='tooltip']");
            if (!tip) return resolve(null);
            const r = tip.getBoundingClientRect();
            resolve({
              text: tip.textContent ?? "",
              visible: getComputedStyle(tip).visibility !== "hidden" && r.width > 0 && r.height > 0,
            });
          })
        )
      )
  );
}

for (const language of ["zh", "en"] as const) {
  test(`width 390 ${language}: hovering a status icon names its status at once, and opening the menu drops the hint so it never covers the menu`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    const cmp = await mount(<TaskCardHeadStory language={language} />);
    const card = cmp.locator(".task-card").nth(2);
    const icon = card.getByTestId("task-status");
    const name = await icon.getAttribute("aria-label");
    expect(name).toBeTruthy();
    expect(await icon.getAttribute("title"), "no native title tooltip").toBeNull();

    const box = (await icon.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    expect(await tooltipAfterOneFrame(page), "hint shows on the next frame").toEqual({
      text: name,
      visible: true,
    });

    await page.mouse.down();
    await page.mouse.up();
    const menu = card.getByTestId("task-status-options");
    await expect(menu).toBeVisible();
    expect(await tooltipAfterOneFrame(page), "the hint closes as the menu opens").toBeNull();

    await page.mouse.move(box.x + box.width / 2, box.y + box.height + 120);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    expect(await tooltipAfterOneFrame(page), "re-hovering an open menu's icon shows no hint").toBeNull();

    const firstItem = menu.getByRole("menuitem").first();
    const hit = await firstItem.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    });
    expect(hit, "the menu's first item takes the click at its centre").toBe(true);
  });
}

test.describe(() => {
  test.use({ hasTouch: true });
  test("width 390, touch: tapping the status icon opens the menu and leaves no hint behind", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    const cmp = await mount(<TaskCardHeadStory language="zh" />);
    const card = cmp.locator(".task-card").nth(2);
    await card.getByTestId("task-status").tap();
    await expect(card.getByTestId("task-status-options")).toBeVisible();
    expect(await tooltipAfterOneFrame(page)).toBeNull();
    await expect(card).toHaveAttribute("aria-expanded", "false");
  });
});

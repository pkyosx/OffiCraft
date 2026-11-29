// The chat room's 建議回覆 row is mounted in the real ChatArea here, so what is
// measured is the composer it hangs under, at the widths the owner signed off.
import { test, expect } from "@playwright/experimental-ct-react";
import { ChatSuggestedRepliesStory } from "./stories/ChatSuggestedRepliesStory";

const LONG = "回報時只講結果、影響和要我決定的事，實作細節留在任務紀錄，".repeat(4).slice(0, 120);
const MANY = Array.from({ length: 20 }, (_, i) => `第 ${i + 1} 句常用的話`);

const SENTENCE = ".suggested-replies__chip:not(.suggested-replies__chip--edit)";
const EDIT_LABEL = { zh: "＋ 常用回覆", en: "+ Suggested replies" } as const;
const DIALOG_TITLE = { zh: "建議回覆 · OffiCraft RD", en: "Suggested replies · OffiCraft RD" } as const;

for (const width of [320, 390, 1440]) {
  for (const language of ["zh", "en"] as const) {
    test(`${width}px ${language}: a 120-character sentence wraps inside the composer, below the input row, and the dashed edit chip ends the row, inside the composer, and opens the editor`, async ({ mount, page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate((lang) => localStorage.setItem("oc.language", lang), language);
      const cmp = await mount(<ChatSuggestedRepliesStory replies={["繼續", LONG]} />);

      const composer = (await cmp.locator(".chat__composer").boundingBox())!;
      const inputRow = (await cmp.locator(".chat__composer-row").boundingBox())!;
      const row = cmp.getByTestId("chat-suggested-replies");
      const rowBox = (await row.boundingBox())!;
      const chip = (await cmp.locator(SENTENCE).nth(1).boundingBox())!;

      expect(rowBox.y).toBeGreaterThanOrEqual(inputRow.y + inputRow.height);
      expect(chip.x + chip.width).toBeLessThanOrEqual(composer.x + composer.width + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      if (width <= 390) expect(chip.height).toBeGreaterThan(30);

      const edit = cmp.getByTestId("chat-suggested-replies-edit");
      await expect(row.locator(":scope > button").last()).toHaveAttribute("data-testid", "chat-suggested-replies-edit");
      await expect(edit).toHaveText(EDIT_LABEL[language]);
      const style = await edit.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { border: cs.borderTopStyle, radius: cs.borderTopLeftRadius, font: cs.fontSize };
      });
      const sentence = await cmp.locator(SENTENCE).first().evaluate((el) => {
        const cs = getComputedStyle(el);
        return { border: cs.borderTopStyle, radius: cs.borderTopLeftRadius, font: cs.fontSize };
      });
      expect(style).toEqual({ ...sentence, border: "dashed" });
      expect(sentence.border).toBe("solid");
      const editBox = (await edit.boundingBox())!;
      expect(editBox.x + editBox.width).toBeLessThanOrEqual(composer.x + composer.width + 1);
      expect(editBox.height).toBeCloseTo((await cmp.locator(SENTENCE).first().boundingBox())!.height, 0);

      await edit.click();
      await expect(page.getByTestId("chat-suggested-replies-dialog").locator("h2")).toHaveText(DIALOG_TITLE[language]);
    });
  }
}

test("390px: a member with no sentences from any source still gets the row, holding only the edit chip", async ({ mount, page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const cmp = await mount(<ChatSuggestedRepliesStory replies={[]} />);
  const row = cmp.getByTestId("chat-suggested-replies");
  await expect(row.locator(":scope > button")).toHaveCount(1);
  await expect(row.locator(":scope > button")).toHaveAttribute("data-testid", "chat-suggested-replies-edit");
  const inputRow = (await cmp.locator(".chat__composer-row").boundingBox())!;
  expect((await row.boundingBox())!.y).toBeGreaterThanOrEqual(inputRow.y + inputRow.height);
});

for (const width of [320, 390, 1440]) {
  for (const language of ["zh", "en"] as const) {
    test(`${width}px ${language}: 20 sentences stop at the row's height cap and scroll inside it, leaving the messages their space, and the edit chip stays in full view without scrolling`, async ({ mount, page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate((lang) => localStorage.setItem("oc.language", lang), language);
      const cmp = await mount(<ChatSuggestedRepliesStory replies={MANY} />);

      const row = cmp.getByTestId("chat-suggested-replies");
      const box = (await row.boundingBox())!;
      expect(box.height).toBeLessThanOrEqual(132);
      const list = row.locator(".suggested-replies__list");
      if (width <= 390) {
        const overflow = await list.evaluate((el) => el.scrollHeight > el.clientHeight);
        expect(overflow).toBe(true);
      }
      const thread = (await cmp.locator(".chat__body").boundingBox())!;
      expect(thread.height).toBeGreaterThan(200);

      const edit = cmp.getByTestId("chat-suggested-replies-edit");
      await expect(edit).toHaveText(EDIT_LABEL[language]);
      const seen = await edit.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const row = el.closest("[data-testid=chat-suggested-replies]")!.getBoundingClientRect();
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return {
          inRow: r.left >= row.left && r.right <= row.right + 0.5 && r.top >= row.top && r.bottom <= row.bottom + 0.5,
          inViewport: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
          onTop: hit !== null && el.contains(hit),
        };
      });
      expect(seen).toEqual({ inRow: true, inViewport: true, onTop: true });
      expect(await list.evaluate((el) => el.scrollTop)).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }
}

for (const width of [390, 1280]) {
  test(`${width}px: the dialog fits the viewport and every row's three buttons are on screen`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 800 });
    const cmp = await mount(<ChatSuggestedRepliesStory replies={MANY.slice(0, 4)} />);
    await cmp.getByTestId("chat-suggested-replies-edit").click();

    const dialog = (await page.getByTestId("chat-suggested-replies-dialog").boundingBox())!;
    expect(dialog.x).toBeGreaterThanOrEqual(0);
    expect(dialog.x + dialog.width).toBeLessThanOrEqual(width);
    const input = (await page.locator(".sugg-edit__input").first().boundingBox())!;
    expect(input.width).toBeGreaterThan(120);
    const remove = (await page.locator(".sugg-edit__btn--remove").first().boundingBox())!;
    expect(remove.x + remove.width).toBeLessThanOrEqual(dialog.x + dialog.width);
  });
}

async function headerBoxes(cmp: import("@playwright/test").Locator) {
  const box = async (sel: string) => (await cmp.locator(sel).boundingBox())!;
  return {
    header: await box(".chat__header"),
    name: await box(".chat__header-text"),
    top: [await box("[data-testid=chat-header-replies]"), await box("[data-testid=chat-header-tasks]")],
    bottom: [await box("[data-testid=chat-header-search]"), await box(".chat__gallery-toggle")],
  };
}

const inside = (b: { x: number; y: number; width: number; height: number }, h: typeof b) => {
  expect(b.x).toBeGreaterThanOrEqual(h.x);
  expect(b.x + b.width).toBeLessThanOrEqual(h.x + h.width);
  expect(b.y).toBeGreaterThanOrEqual(h.y);
  expect(b.y + b.height).toBeLessThanOrEqual(h.y + h.height);
};

const rowTops = async (cmp: import("@playwright/test").Locator) =>
  cmp.locator(".chat__header-actions button").evaluateAll((els) =>
    els.map((el) => ({
      id: el.getAttribute("data-testid") ?? el.className,
      top: Math.round(el.getBoundingClientRect().top),
      right: Math.round(el.getBoundingClientRect().right),
    })),
  );
const splitRows = (buttons: { id: string; top: number; right: number }[]) => {
  const tops = [...new Set(buttons.map((b) => b.top))].sort((a, b) => a - b);
  return tops.map((t) => buttons.filter((b) => b.top === t));
};

for (const width of [320, 375, 390]) {
  test(`${width}px: the staff header's four buttons wrap into two right-aligned rows of two, leaving a long name whole without growing the header; an outsource header's three sit in one row`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 800 });
    const name = "GF Eva Slack Inbox";
    const bare = await mount(<ChatSuggestedRepliesStory name={name} />);
    const bareHeight = (await bare.locator(".chat__header").boundingBox())!.height;
    await bare.unmount();

    const cmp = await mount(<ChatSuggestedRepliesStory replies={["繼續"]} allHeaderButtons waitingReplies={3} name={name} />);
    const { header, name: text, top, bottom } = await headerBoxes(cmp);
    [...top, ...bottom].forEach((b) => {
      inside(b, header);
      expect(b.width).toBeGreaterThanOrEqual(30);
      expect(b.height).toBeGreaterThanOrEqual(30);
    });
    const rows = splitRows(await rowTops(cmp));
    expect(rows.map((r) => r.map((b) => b.id))).toEqual([
      ["chat-header-replies", "chat-header-tasks"],
      ["chat-header-search", "chat__gallery-toggle"],
    ]);
    expect(rows[0][1].right).toBe(rows[1][1].right);
    for (const row of [top, bottom]) {
      row.forEach((b, i) => {
        if (i > 0) expect(b.x).toBeGreaterThanOrEqual(row[i - 1].x + row[i - 1].width);
      });
    }
    expect(text.x + text.width).toBeLessThanOrEqual(top[0].x);
    const nameSpan = cmp.locator(".chat__header-name > span:last-child");
    expect(await nameSpan.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(header.height).toBeCloseTo(bareHeight, 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await cmp.unmount();

    const bareOutsource = await mount(<ChatSuggestedRepliesStory outsource name={name} />);
    const bareOutsourceHeight = (await bareOutsource.locator(".chat__header").boundingBox())!.height;
    await bareOutsource.unmount();
    const outsource = await mount(
      <ChatSuggestedRepliesStory replies={["繼續"]} allHeaderButtons outsource waitingReplies={3} name={name} />,
    );
    const outsourceRows = splitRows(await rowTops(outsource));
    expect(outsourceRows.map((r) => r.map((b) => b.id))).toEqual([
      ["chat-header-replies", "chat-header-search", "chat__gallery-toggle"],
    ]);
    expect((await outsource.locator(".chat__header").boundingBox())!.height).toBeCloseTo(bareOutsourceHeight, 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test("390px: with three or fewer buttons, they sit in one row at the header's right edge without growing the header", async ({ mount, page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const name = "GF Eva Slack Inbox";
  const heights: number[] = [];
  for (const waitingReplies of [undefined, 3]) {
    const cmp = await mount(<ChatSuggestedRepliesStory replies={["繼續"]} waitingReplies={waitingReplies} name={name} />);
    const header = (await cmp.locator(".chat__header").boundingBox())!;
    const text = (await cmp.locator(".chat__header-name").boundingBox())!;
    const row = [
      ...(waitingReplies ? [(await cmp.getByTestId("chat-header-replies").boundingBox())!] : []),
      (await cmp.getByTestId("chat-header-search").boundingBox())!,
      (await cmp.locator(".chat__gallery-toggle").boundingBox())!,
    ];
    row.forEach((b, i) => {
      inside(b, header);
      expect(b.y).toBeCloseTo(row[0].y, 0);
      if (i > 0) expect(b.x).toBeGreaterThanOrEqual(row[i - 1].x + row[i - 1].width);
    });
    const last = row[row.length - 1];
    expect(header.x + header.width - (last.x + last.width)).toBeLessThanOrEqual(12);
    expect(text.x + text.width).toBeLessThanOrEqual(row[0].x);
    heights.push(header.height);
    await cmp.unmount();
  }
  expect(heights[1]).toBeCloseTo(heights[0], 0);
});

test("1280px: all four header buttons stay in one row, 12px apart", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const cmp = await mount(<ChatSuggestedRepliesStory replies={["繼續"]} allHeaderButtons waitingReplies={3} name="GF Eva Slack Inbox" />);
  const { header, top, bottom } = await headerBoxes(cmp);
  const row = [...top, ...bottom];
  row.forEach((b, i) => {
    inside(b, header);
    expect(b.y).toBeCloseTo(row[0].y, 0);
    if (i > 0) expect(b.x - (row[i - 1].x + row[i - 1].width)).toBeCloseTo(12, 0);
  });
});

for (const width of [390, 430]) {
  for (const outsource of [false, true]) {
    test(`${width}px ${outsource ? "outsource" : "staff"} header: the 請示卡 jump is the left-most action, its 99+ badge inside it, nothing overlapping`, async ({ mount, page }) => {
      await page.setViewportSize({ width, height: 800 });
      const cmp = await mount(
        <ChatSuggestedRepliesStory replies={["繼續"]} allHeaderButtons outsource={outsource} waitingReplies={120} name="GF Eva Slack Inbox" />
      );
      await expect(cmp.getByTestId("chat-header-replies-badge")).toHaveText("99+");
      const m = await cmp.locator(".chat__header").evaluate((header) => {
        const box = (el: Element) => {
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        };
        const buttons = [...header.querySelectorAll(".chat__header-actions button")];
        const badge = header.querySelector("[data-testid=chat-header-replies-badge]")!;
        const b = badge.getBoundingClientRect();
        const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
        return {
          header: box(header),
          name: box(header.querySelector(".chat__header-text")!),
          buttons: buttons.map((el) => ({ id: el.getAttribute("data-testid") ?? el.className, ...box(el) })),
          badge: box(badge),
          badgeOnTop: hit !== null && badge.contains(hit),
          pageFits: document.documentElement.scrollWidth <= window.innerWidth,
        };
      });
      console.log(`@${width} ${outsource ? "outsource" : "staff"} ` + JSON.stringify(m));

      const [replies, ...others] = m.buttons;
      expect(replies.id).toBe("chat-header-replies");
      expect(others).toHaveLength(outsource ? 2 : 3);
      for (const o of others) expect(replies.x).toBeLessThanOrEqual(o.x + 0.5);
      type Box = { x: number; y: number; w: number; h: number };
      const overlaps = (a: Box, b: Box) =>
        a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
      m.buttons.forEach((a, i) => m.buttons.slice(i + 1).forEach((b) => expect(overlaps(a, b), `${a.id} × ${b.id}`).toBe(false)));
      for (const b of [...m.buttons, m.badge]) {
        expect(b.x).toBeGreaterThanOrEqual(m.header.x);
        expect(b.x + b.w).toBeLessThanOrEqual(m.header.x + m.header.w);
        expect(b.y).toBeGreaterThanOrEqual(m.header.y);
        expect(b.y + b.h).toBeLessThanOrEqual(m.header.y + m.header.h);
      }
      expect(m.badge.x + m.badge.w).toBeLessThanOrEqual(replies.x + replies.w + 0.5);
      for (const o of others) expect(overlaps(m.badge, o), `badge × ${o.id}`).toBe(false);
      expect(m.badgeOnTop).toBe(true);
      expect(m.name.x + m.name.w).toBeLessThanOrEqual(replies.x);
      expect(m.pageFits).toBe(true);
    });
  }
}

// Focus order across a blur, a save and a click only exists in a real browser;
// jsdom never moves focus to what was clicked.
test("emptying a row and clicking the row below it edits the sentence clicked", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const cmp = await mount(<ChatSuggestedRepliesStory replies={["甲", "乙", "丙", "丁"]} />);
  await cmp.getByTestId("chat-suggested-replies-edit").click();
  const inputs = page.locator(".sugg-edit__input");
  await inputs.nth(1).fill("");
  await inputs.nth(2).click();

  await expect(inputs.nth(2)).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.type("x");
  await expect(inputs.nth(2)).toHaveValue("丙x");

  await page.locator("#chat-suggested-replies-title").click();
  await expect(inputs).toHaveCount(3);
  expect(await inputs.evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value))).toEqual(["甲", "丙x", "丁"]);
});

test("emptying a row and pressing delete on the row below it deletes the sentence pressed", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const cmp = await mount(<ChatSuggestedRepliesStory replies={["甲", "乙", "丙", "丁"]} />);
  await cmp.getByTestId("chat-suggested-replies-edit").click();
  const inputs = page.locator(".sugg-edit__input");
  await inputs.nth(1).fill("");
  await page.locator(".sugg-edit__btn--remove").nth(2).click();

  await expect(inputs).toHaveCount(2);
  expect(await inputs.evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value))).toEqual(["甲", "丁"]);
});

test("editing a row and moving to another row saves at once when no row is blank", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const cmp = await mount(<ChatSuggestedRepliesStory replies={["甲", "乙"]} />);
  await cmp.getByTestId("chat-suggested-replies-edit").click();
  const inputs = page.locator(".sugg-edit__input");
  await inputs.nth(0).fill("甲改");
  await inputs.nth(1).click();

  await expect(cmp.locator(SENTENCE).first()).toHaveText("甲改");
});

test("a row edited before pressing add is saved when Esc closes the dialog", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const cmp = await mount(<ChatSuggestedRepliesStory replies={["甲", "乙"]} />);
  await cmp.getByTestId("chat-suggested-replies-edit").click();
  await page.locator(".sugg-edit__add").click();
  await page.locator(".sugg-edit__input").nth(0).fill("甲改");
  await page.locator(".sugg-edit__add").click();
  await page.keyboard.press("Escape");

  await expect(cmp.locator(SENTENCE)).toHaveText(["甲改", "乙"]);
});

test("a row edited before pressing add is saved when blank dialog space is clicked, and the blank rows go", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const cmp = await mount(<ChatSuggestedRepliesStory replies={["甲", "乙"]} />);
  await cmp.getByTestId("chat-suggested-replies-edit").click();
  await page.locator(".sugg-edit__add").click();
  await page.locator(".sugg-edit__input").nth(0).fill("甲改");
  await page.locator(".sugg-edit__add").click();
  await page.locator("#chat-suggested-replies-title").click();

  await expect(page.locator(".sugg-edit__input")).toHaveCount(2);
  await expect(cmp.locator(SENTENCE)).toHaveText(["甲改", "乙"]);
});

test("a row emptied before tabbing to its buttons is removed when Esc closes the dialog", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const cmp = await mount(<ChatSuggestedRepliesStory replies={["甲", "乙", "丙"]} />);
  await cmp.getByTestId("chat-suggested-replies-edit").click();
  await page.locator(".sugg-edit__input").nth(1).fill("");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Escape");

  await expect(cmp.locator(SENTENCE)).toHaveText(["甲", "丙"]);
});

test("a row emptied before pressing add is removed when blank dialog space is clicked", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const cmp = await mount(<ChatSuggestedRepliesStory replies={["甲", "乙", "丙", "丁"]} />);
  await cmp.getByTestId("chat-suggested-replies-edit").click();
  await page.locator(".sugg-edit__input").nth(1).fill("");
  await page.locator(".sugg-edit__add").click();
  await page.locator("#chat-suggested-replies-title").click();

  await expect(page.locator(".sugg-edit__input")).toHaveCount(3);
  await expect(cmp.locator(SENTENCE)).toHaveText(["甲", "丙", "丁"]);
});

test("pressing add puts the cursor on the new row", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const cmp = await mount(<ChatSuggestedRepliesStory replies={["甲"]} />);
  await cmp.getByTestId("chat-suggested-replies-edit").click();
  await page.locator(".sugg-edit__add").click();
  const inputs = page.locator(".sugg-edit__input");

  await expect(inputs).toHaveCount(2);
  await expect(inputs.nth(1)).toBeFocused();
  await page.keyboard.type("乙");
  await page.keyboard.press("Escape");
  await expect(cmp.locator(SENTENCE)).toHaveText(["甲", "乙"]);
});

test("a row edited before the add that fills the list to twenty is saved when Esc closes the dialog", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const nineteen = Array.from({ length: 19 }, (_, i) => `句${i + 1}`);
  const cmp = await mount(<ChatSuggestedRepliesStory replies={nineteen} />);
  await cmp.getByTestId("chat-suggested-replies-edit").click();
  await page.locator(".sugg-edit__input").nth(0).fill("改");
  await page.locator(".sugg-edit__add").click();
  await expect(page.locator(".sugg-edit__input")).toHaveCount(20);
  await expect(page.locator(".sugg-edit__input").nth(19)).toBeFocused();
  await page.keyboard.press("Escape");

  await expect(cmp.locator(SENTENCE).first()).toHaveText("改");
  await expect(cmp.locator(SENTENCE)).toHaveCount(19);
});

test("a row of only spaces waits like an empty one, so clicking the row below edits the sentence clicked", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const cmp = await mount(<ChatSuggestedRepliesStory replies={["甲", "乙", "丙"]} />);
  await cmp.getByTestId("chat-suggested-replies-edit").click();
  const inputs = page.locator(".sugg-edit__input");
  await inputs.nth(1).fill("   ");
  await inputs.nth(2).click();
  await page.keyboard.press("End");
  await page.keyboard.type("x");
  await page.locator("#chat-suggested-replies-title").click();

  expect(await inputs.evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value))).toEqual(["甲", "丙x"]);
});

test("after pressing add, typing in another row stays in that row", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const cmp = await mount(<ChatSuggestedRepliesStory replies={["甲", "乙"]} />);
  await cmp.getByTestId("chat-suggested-replies-edit").click();
  await page.locator(".sugg-edit__add").click();
  const inputs = page.locator(".sugg-edit__input");
  await inputs.nth(0).click();
  await page.keyboard.press("End");
  await page.keyboard.type("xy");

  await expect(inputs.nth(0)).toBeFocused();
  await expect(inputs.nth(0)).toHaveValue("甲xy");
});

test("the dialog is 520px wide on a desktop", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 790 });
  const cmp = await mount(<ChatSuggestedRepliesStory replies={["甲"]} />);
  await cmp.getByTestId("chat-suggested-replies-edit").click();
  const dialog = (await page.getByTestId("chat-suggested-replies-dialog").boundingBox())!;
  expect(dialog.width).toBe(520);
});

test("emptying the bottom row and clicking blank dialog space leaves nothing focused", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const cmp = await mount(<ChatSuggestedRepliesStory replies={["甲", "乙", "丙"]} />);
  await cmp.getByTestId("chat-suggested-replies-edit").click();
  const inputs = page.locator(".sugg-edit__input");
  await inputs.nth(2).fill("");
  await page.locator("#chat-suggested-replies-title").click();

  await expect(inputs).toHaveCount(2);
  await expect(page.locator("body")).toBeFocused();
});

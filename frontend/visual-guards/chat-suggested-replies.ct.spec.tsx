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

type HeaderBox = { x: number; y: number; width: number; height: number };

const inside = (b: HeaderBox, h: HeaderBox) => {
  expect(b.x).toBeGreaterThanOrEqual(h.x);
  expect(b.x + b.width).toBeLessThanOrEqual(h.x + h.width);
  expect(b.y).toBeGreaterThanOrEqual(h.y);
  expect(b.y + b.height).toBeLessThanOrEqual(h.y + h.height);
};

const headerButtons = async (cmp: import("@playwright/test").Locator) =>
  cmp.locator(".chat__header-actions button").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        id: el.getAttribute("data-testid") ?? el.className,
        box: { x: r.x, y: r.y, width: r.width, height: r.height },
        top: Math.round(r.top),
        right: Math.round(r.right),
      };
    }),
  );
type HeaderButton = Awaited<ReturnType<typeof headerButtons>>[number];
const splitRows = (buttons: HeaderButton[]) => {
  const tops = [...new Set(buttons.map((b) => b.top))].sort((a, b) => a - b);
  return tops.map((t) => buttons.filter((b) => b.top === t));
};

const SEARCH = "chat-header-search";
const REPLIES = "chat-header-replies";
const TASKS = "chat-header-tasks";
const REMINDERS = "chat-header-reminders";
const GALLERY = "chat__gallery-toggle";

for (const width of [320, 375, 390, 1440]) {
  for (const language of ["zh", "en"] as const) {
    for (const outsource of [false, true]) {
      const who = outsource ? "outsource" : "staff";
      const desktop = width > 720;
      const shortened = width === 320 && !outsource;
      test(`${width}px ${language} ${who} header: ${
        desktop
          ? `one row — 請示卡, 提醒${outsource ? "" : ", 任務"}, files, search — 12px apart`
          : `請示卡 + 提醒${outsource ? "" : " + 任務"} on top, files + search under them, right-aligned`
      }, inside the header, ${
        shortened ? "a long name ellipsized" : "a long name whole"
      }, without growing the header`, async ({ mount, page }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.evaluate((lang) => localStorage.setItem("oc.language", lang), language);
        const name = "QA Eva Slack Inbox";
        const bare = await mount(<ChatSuggestedRepliesStory name={name} outsource={outsource} />);
        const bareHeight = (await bare.locator(".chat__header").boundingBox())!.height;
        await bare.unmount();

        const cmp = await mount(
          <ChatSuggestedRepliesStory
            replies={["繼續"]}
            allHeaderButtons
            outsource={outsource}
            waitingReplies={3}
            openTasks={5}
            reminders={4}
            name={name}
          />,
        );
        const header = (await cmp.locator(".chat__header").boundingBox())!;
        const text = (await cmp.locator(".chat__header-text").boundingBox())!;
        const buttons = await headerButtons(cmp);
        expect(buttons.map((b) => b.id)).toEqual(outsource ? [REPLIES, REMINDERS, GALLERY, SEARCH] : [REPLIES, REMINDERS, TASKS, GALLERY, SEARCH]);
        for (const b of buttons) {
          inside(b.box, header);
          expect(b.box.width).toBeGreaterThanOrEqual(30);
          expect(b.box.height).toBeGreaterThanOrEqual(30);
        }
        const rows = splitRows(buttons);
        if (desktop) {
          expect(rows).toHaveLength(1);
          buttons.forEach((b, i) => {
            if (i > 0) {
              expect(b.box.x - (buttons[i - 1].box.x + buttons[i - 1].box.width)).toBeCloseTo(12, 0);
            }
          });
        } else {
          expect(rows.map((r) => r.map((b) => b.id))).toEqual([
            outsource ? [REPLIES, REMINDERS] : [REPLIES, REMINDERS, TASKS],
            [GALLERY, SEARCH],
          ]);
          expect(rows[0][rows[0].length - 1].right).toBe(rows[1][1].right);
          for (const row of rows) {
            row.forEach((b, i) => {
              if (i > 0) expect(b.box.x).toBeGreaterThanOrEqual(row[i - 1].box.x + row[i - 1].box.width);
            });
          }
        }
        const leftmost = Math.min(...buttons.map((b) => b.box.x));
        expect(text.x + text.width).toBeLessThanOrEqual(leftmost);
        const nameSpan = cmp.locator(".chat__header-name > span:last-child");
        if (shortened) {
          expect(await nameSpan.evaluate((el) => getComputedStyle(el).textOverflow)).toBe("ellipsis");
        } else {
          expect(await nameSpan.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        }
        expect(header.height).toBeCloseTo(bareHeight, 0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      });
    }
  }
}

test("390px: an outsource member's four buttons stay two to a row beside a two-line task title, clear of it, inside the header and above an open panel", async ({ mount, page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const cmp = await mount(
    <ChatSuggestedRepliesStory
      name="T-1070"
      outsource
      taskTitle="提醒：成員與任務設一個時間，到了由系統通知，只通知一次，之後從清單消失"
      waitingReplies={1}
      reminders={0}
    />,
  );
  const header = (await cmp.locator(".chat__header").boundingBox())!;
  const title = (await cmp.getByTestId("chat-header-task-title").boundingBox())!;
  const buttons = await headerButtons(cmp);
  expect(splitRows(buttons).map((r) => r.map((b) => b.id))).toEqual([
    [REPLIES, REMINDERS],
    [GALLERY, SEARCH],
  ]);
  for (const b of buttons) {
    inside(b.box, header);
    expect(title.x + title.width).toBeLessThanOrEqual(b.box.x);
  }
  await cmp.getByTestId(REMINDERS).click();
  const panel = (await cmp.locator(".reminders--panel").boundingBox())!;
  for (const b of await headerButtons(cmp)) expect(b.box.y + b.box.height).toBeLessThanOrEqual(panel.y);
});

test("390px: with no jump button, files and search sit in one row at the header's right edge", async ({ mount, page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const cmp = await mount(<ChatSuggestedRepliesStory replies={["繼續"]} name="QA Eva Slack Inbox" />);
  const header = (await cmp.locator(".chat__header").boundingBox())!;
  const text = (await cmp.locator(".chat__header-name").boundingBox())!;
  const row = [
    (await cmp.locator(".chat__gallery-toggle").boundingBox())!,
    (await cmp.getByTestId(SEARCH).boundingBox())!,
  ];
  row.forEach((b, i) => {
    inside(b, header);
    expect(b.y).toBeCloseTo(row[0].y, 0);
    if (i > 0) expect(b.x).toBeGreaterThanOrEqual(row[i - 1].x + row[i - 1].width);
  });
  const last = row[row.length - 1];
  expect(header.x + header.width - (last.x + last.width)).toBeLessThanOrEqual(12);
  expect(text.x + text.width).toBeLessThanOrEqual(row[0].x);
});

for (const width of [390, 430, 1440]) {
  for (const outsource of [false, true]) {
    test(`${width}px ${outsource ? "outsource" : "staff"} header: each 99+ badge sits inside its own button, on top, nothing overlapping`, async ({ mount, page }) => {
      await page.setViewportSize({ width, height: 800 });
      const cmp = await mount(
        <ChatSuggestedRepliesStory
          replies={["繼續"]}
          allHeaderButtons
          outsource={outsource}
          waitingReplies={120}
          openTasks={150}
          reminders={120}
          name="QA Eva Slack Inbox"
        />
      );
      await expect(cmp.getByTestId("chat-header-replies-badge")).toHaveText("99+");
      if (!outsource) await expect(cmp.getByTestId("chat-header-tasks-badge")).toHaveText("99+");
      const m = await cmp.locator(".chat__header").evaluate((header) => {
        const box = (el: Element) => {
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        };
        const buttons = [...header.querySelectorAll(".chat__header-actions button")];
        const badges = [...header.querySelectorAll(".chat__header-actions .nav-tab__badge")].map((badge) => {
          const b = badge.getBoundingClientRect();
          const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
          return {
            owner: badge.closest("button")!.getAttribute("data-testid")!,
            ...box(badge),
            onTop: hit !== null && badge.contains(hit),
          };
        });
        return {
          header: box(header),
          name: box(header.querySelector(".chat__header-text")!),
          buttons: buttons.map((el) => ({ id: el.getAttribute("data-testid") ?? el.className, ...box(el) })),
          badges,
          pageFits: document.documentElement.scrollWidth <= window.innerWidth,
        };
      });

      expect(m.badges.map((b) => b.owner)).toEqual(outsource ? [REPLIES, REMINDERS] : [REPLIES, REMINDERS, TASKS]);
      type Box = { x: number; y: number; w: number; h: number };
      const overlaps = (a: Box, b: Box) =>
        a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
      m.buttons.forEach((a, i) => m.buttons.slice(i + 1).forEach((b) => expect(overlaps(a, b), `${a.id} × ${b.id}`).toBe(false)));
      for (const b of [...m.buttons, ...m.badges]) {
        expect(b.x).toBeGreaterThanOrEqual(m.header.x);
        expect(b.x + b.w).toBeLessThanOrEqual(m.header.x + m.header.w);
        expect(b.y).toBeGreaterThanOrEqual(m.header.y);
        expect(b.y + b.h).toBeLessThanOrEqual(m.header.y + m.header.h);
      }
      for (const badge of m.badges) {
        const own = m.buttons.find((b) => b.id === badge.owner)!;
        expect(badge.x).toBeGreaterThanOrEqual(own.x - 0.5);
        expect(badge.x + badge.w).toBeLessThanOrEqual(own.x + own.w + 0.5);
        expect(badge.y).toBeGreaterThanOrEqual(own.y - 0.5);
        for (const o of m.buttons) if (o.id !== badge.owner) expect(overlaps(badge, o), `${badge.owner} badge × ${o.id}`).toBe(false);
        expect(badge.onTop).toBe(true);
      }
      expect(m.name.x + m.name.w).toBeLessThanOrEqual(Math.min(...m.buttons.map((b) => b.x)));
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

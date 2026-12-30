// T-40 — the multi-select waiting card's new rows must stay INSIDE the card.
//
// WHY A REAL BROWSER: this is layout. jsdom applies no stylesheet, so the
// jsdom tests in ReplyCardBody.multi-select.test.tsx prove the count line and
// the send button are RENDERED and say nothing about whether they FIT. Every
// assertion below is a measured rectangle.
//
// MUTANTS (all measured here, none assumed):
//   * `flex: 1` → `flex: none` on `.reply-option__text` (replies.css): the
//     label reaches x+width 605px against a card whose right edge is 320px →
//     (1) red at 320, green at 1280. That is the shape this guard exists for.
//   * move `<ReplySelectionBar>` below the composer in ReplyCardBody: the
//     count line lands 74px (1280) / 74px (320) ABOVE where the send row
//     starts → (2)'s ordering pair red at BOTH widths.
//   * drop the `background` from `.reply-option--selected`: the ticked chip
//     repaints to nothing → the paint test red (its box assertions stay green,
//     which is the point of pairing them).
//
// ⚠️ Two mutants tried here were GREEN and are recorded so nobody re-certifies
// against them: `white-space: nowrap` on `.reply-card__selcount` (「已選 0 項」
// is far too short to wrap at 320px, so the line never widens), and measuring
// only `.reply-option` for the label mutant (`.reply-option` is `width: 100%`,
// so its own box is pinned to the card whatever the text inside it does).
import { test, expect } from "@playwright/experimental-ct-react";
import type { Locator } from "@playwright/test";
import { ReplyMultiSelectStory } from "./stories/ReplyMultiSelectStory";
import { loadProductionFonts } from "./productionFonts";
import { ChatCardTimestampStory } from "./stories/ChatCardTimestampStory";
import { TaskCardReplyCardStory } from "./stories/TaskCardReplyCardStory";

// Narrow and wide: the count line is the only new block-level row, and a row
// that fits a desktop card can still burst a phone one.
const WIDTHS = [320, 1280];

for (const viewport of WIDTHS) {
  test(`${viewport}px: the chips, the 已選 count and the send row all sit inside the card`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: viewport, height: 900 });
    const cmp = await mount(<ReplyMultiSelectStory />);

    const card = cmp.getByTestId("card-multi");
    const cardBox = (await card.boundingBox())!;
    const right = cardBox.x + cardBox.width;

    // (1) the long option label wraps inside its chip rather than widening it.
    // Measure the LABEL, not only the chip: `.reply-option` is `width: 100%`,
    // so its own box is pinned to the card no matter what the text does — a
    // guard that stopped at the chip would certify nothing about the wrapping.
    for (const chip of await card.locator(".reply-option").all()) {
      const box = (await chip.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(right + 1);
      const label = (await chip.locator(".reply-option__text").boundingBox())!;
      expect(label.x + label.width).toBeLessThanOrEqual(right + 1);
    }

    // (2) the count line — the row this change added — stays inside too.
    const count = card.getByTestId("reply-selected-count");
    await expect(count).toBeVisible();
    const countBox = (await count.boundingBox())!;
    expect(countBox.x + countBox.width).toBeLessThanOrEqual(right + 1);
    // …and it sits BETWEEN the chips and the send row, which is the only place
    // a count of what you are about to send means anything.
    const lastChipBox = (await card.locator(".reply-option").last().boundingBox())!;
    const sendBox = (await card.locator(".chat__send").boundingBox())!;
    expect(countBox.y).toBeGreaterThanOrEqual(lastChipBox.y + lastChipBox.height);
    expect(sendBox.y).toBeGreaterThanOrEqual(countBox.y + countBox.height);

    // (2b) the leading box on each chip — a tick box on the MULTI card, the
    // 1/2/3/4 ordinal on the SINGLE one. MEASURE THE BOX ITSELF —
    // `.reply-option` is `width: 100%`, so an assertion that stopped at the
    // chip would certify nothing about the box inside it (the mistake this
    // file already records once for the label).
    //
    // 🔴 BOTH CARDS: the ordinal lives on the SINGLE card only.
    for (const kind of ["card-multi", "card-single"] as const) {
      const face = cmp.getByTestId(kind);
      const faceBox = (await face.boundingBox())!;
      const faceRight = faceBox.x + faceBox.width;
      const leads = await face
        .locator(".reply-option__mark, .reply-option__num")
        .all();
      expect(leads.length, `${kind} must lead every chip with a box`).toBe(3);
      for (const lead of leads) {
        const box = (await lead.boundingBox())!;
        expect(box.width, "the leading box must be real, not a collapsed span").toBeGreaterThan(10);
        expect(box.height).toBeGreaterThan(10);
        expect(box.x + box.width).toBeLessThanOrEqual(faceRight + 1);
      }
    }

    // (3) nothing dragged the page sideways.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

test("ticking a chip changes only its paint, never its box", async ({
  mount,
  page,
}) => {
  // The staged state is a border-colour + background swap. If it ever grows the
  // chip (a thicker border, padding), every chip below it moves as the owner
  // ticks — which is how a multi-select list becomes unclickable.
  await page.setViewportSize({ width: 390, height: 900 });
  const cmp = await mount(<ReplyMultiSelectStory />);
  const card = cmp.getByTestId("card-multi");
  const chip = card.locator(".reply-option").first();

  const before = (await chip.boundingBox())!;
  const bgBefore = await chip.evaluate((el) => getComputedStyle(el).backgroundColor);
  await chip.click();
  await expect(chip).toHaveAttribute("data-selected", "true");
  const after = (await chip.boundingBox())!;
  const bgAfter = await chip.evaluate((el) => getComputedStyle(el).backgroundColor);

  expect(after.width).toBeCloseTo(before.width, 1);
  expect(after.height).toBeCloseTo(before.height, 1);
  expect(after.y).toBeCloseTo(before.y, 1);
  // …and it DID repaint: a guard that only checked the box would stay green
  // with the selected state painting nothing at all.
  expect(bgAfter).not.toBe(bgBefore);
});

// ── T-40b / T-40c ──────────────────────────────────────────────────────────
// Paint facts jsdom cannot state, each one an owner report:
//
//   * 「現在AI建議的，跟我選的，根本看不出來」 — `.reply-option--ai` and
//     `.reply-option--selected` painted the SAME `--color-accent-cta-bg`
//     background. Accent now means ONE thing: what you chose.
//   * 「我UI也看不出來是單選還是多選」 — the MULTI card's tick box is the
//     answer, and a shape is a computed border-radius, not a class name. The
//     SINGLE card wears the 1/2/3/4 ordinal (owner: 「單選可以跟之前一樣
//     顯示 1, 2, 3, 4 就好嘛？」), which is its own visible difference.
//
// MUTANTS (measured, see the delivery note):
//   * delete `.reply-option--selected`'s `background` → the pre-tick/un-tick
//     paint pair red.
//   * give `.reply-option--ai` a background of its own → the "paints like an
//     ordinary chip" line red.
//   * render the ordinal on a multi card too → the kind pair red.
//   * delete the `.reply-tag--ai` span from ReplyCardBody → the tag assertion
//     red. (The option TEXT deliberately never contains the words 「AI 建議」,
//     so `toContainText` on the chip could never stand in for the tag — that
//     exact false green is on this repo's record.)
test("the AI pick is told by its tag alone, and the card kind by what leads the chip", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 1200 });
  const cmp = await mount(<ReplyMultiSelectStory />);
  const multi = cmp.getByTestId("card-multi");
  const single = cmp.getByTestId("card-single");

  const bg = (loc: Locator) => loc.evaluate((el) => getComputedStyle(el).backgroundColor);
  const radius = (loc: Locator) => loc.evaluate((el) => getComputedStyle(el).borderTopLeftRadius);

  // The story's ai_pick sits on the SECOND option; chip 2 carries nothing.
  const aiChip = multi.locator(".reply-option").nth(1);
  const plainChip = multi.locator(".reply-option").nth(2);
  await expect(
    aiChip.locator(".reply-tag--ai"),
    "the tag is the ONLY carrier of the recommendation",
  ).toHaveCount(1);
  await expect(
    aiChip.locator(".reply-option__text"),
    "the option wording must not spell the tag out — that made a tag assertion pass with the tag deleted",
  ).not.toContainText("AI 建議");

  // A multi card OPENS with the recommendation ticked (owner 2026-08-31), and
  // that shows: the pre-ticked chip is painted, the untouched one is not.
  expect(
    await bg(aiChip),
    "a multi card opens with the AI pick ticked, and a tick is painted",
  ).not.toBe(await bg(plainChip));

  // Un-tick it and the accent goes with it — the AI chip carries no paint of
  // its OWN, which is the whole of 「AI建議的都不要特別標顏色」.
  // `expect.poll`, not a bare read: `.reply-option` carries a 0.15s background
  // transition, so an immediate getComputedStyle returns a MID-FADE oklab
  // interpolation that equals neither end. (Measured — this is why the
  // assertion is written this way.)
  await aiChip.click();
  await expect
    .poll(() => bg(aiChip), {
      message: "an unticked AI pick must paint exactly like an ordinary chip",
    })
    .toBe(await bg(plainChip));

  // …and the accent is still the owner's own tick, wherever he puts it.
  await plainChip.click();
  await expect
    .poll(() => bg(plainChip), { message: "ticking is what accent means now" })
    .not.toBe(await bg(aiChip));

  // Card kind: a tick box leads every chip on the multi card, an ordinal leads
  // every chip on the single one, and neither borrows the other's.
  await expect(multi.locator(".reply-option__mark")).toHaveCount(3);
  await expect(multi.locator(".reply-option__num")).toHaveCount(0);
  await expect(single.locator(".reply-option__mark")).toHaveCount(0);
  await expect(single.locator(".reply-option__num")).toHaveText(["1", "2", "3"]);

  const multiMark = multi.locator(".reply-option__mark").first();
  const multiBox = (await multiMark.boundingBox())!;
  expect(
    parseFloat(await radius(multiMark)),
    "a tick box is not a circle",
  ).toBeLessThan(multiBox.width / 2 - 1);
});

// 🔴 GREYSCALE. Accent now means one thing — what YOU chose — which puts the
// whole "did my tap take?" signal on colour unless the mark says it in SHAPE
// too. Measured on the owner's cockpit BEFORE this change: `--ai` and
// `--ai --selected` had the same background, the same text colour, no outline,
// no box-shadow and no ::before/::after — they differed ONLY by border alpha
// 0.35 → 1.0. Someone who cannot separate those two oranges had no signal at
// all, and 「按下去無效」 was an honest report.
//
// So: on the MULTI card — the only kind with a ticked state that persists on
// screen — the ticked mark must carry a GLYPH, a real ::after box, that the
// unticked one does not. (The single card is out of scope BY CONSTRUCTION: a
// tap on it answers the card, so it has no ticked state to distinguish. Its
// chips lead with an ordinal, which is text, not a colour.)
//
// MUTANT: delete the `.reply-option__mark--on::after` rule (leaving --on as a
// pure background/border swap) → this test red; the paint test above stays
// green, which is why the two are separate.
test("on a multi card, ticked and unticked are told apart by shape, not only by colour", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 1200 });
  const cmp = await mount(<ReplyMultiSelectStory />);

  const glyphArea = (loc: Locator) =>
    loc.evaluate((el) => {
      const a = getComputedStyle(el, "::after");
      return (parseFloat(a.width) || 0) * (parseFloat(a.height) || 0);
    });

  const card = cmp.getByTestId("card-multi");
  // Chip 0 carries no ai_pick, so it opens UNTICKED whatever the AI suggested.
  const chip = card.locator(".reply-option").first();
  const mark = chip.locator(".reply-option__mark");
  expect(await glyphArea(mark), "an unticked tick box draws no glyph").toBe(0);
  await chip.click();
  expect(
    await glyphArea(mark),
    "a ticked tick box must draw a glyph — colour cannot be the only signal",
  ).toBeGreaterThan(0);

  // And the glyph is on the mark BECAUSE it is ticked, not because it is
  // always there: un-ticking takes it away again.
  await chip.click();
  expect(await glyphArea(mark)).toBe(0);
});

// 全選 / 清除 share the count line. Whether both buttons and the count fit on
// a phone card, in both languages, is a width question, so the production fonts
// are loaded and the 0.5px-per-letter variant stands in for a wider CI font.
const SELECT_BAR_FONTS: [string, string][] = [
  ['12px "Noto Sans TC"', "已選項全選清除0123456789"],
  ['12px "Schibsted Grotesk"', "Selected options Select all Clear 0123456789"],
];

for (const language of ["zh", "en"] as const) {
  for (const viewport of [320, 390, 1440]) {
    for (const spacing of [0, 0.5]) {
      test(`${language} ${viewport}px +${spacing}px/letter: 全選 and 清除 sit whole inside the card, between the chips and the send row`, async ({
        mount,
        page,
      }) => {
        await page.setViewportSize({ width: viewport, height: 900 });
        await page.evaluate((l) => localStorage.setItem("oc.language", l), language);
        await loadProductionFonts(page, SELECT_BAR_FONTS);
        if (spacing) {
          await page.addStyleTag({ content: `* { letter-spacing: ${spacing}px !important; }` });
        }
        const cmp = await mount(<ReplyMultiSelectStory />);

        const card = cmp.getByTestId("card-multi");
        const cardBox = (await card.boundingBox())!;
        const right = cardBox.x + cardBox.width;
        const lastChip = (await card.locator(".reply-option").last().boundingBox())!;
        const send = (await card.locator(".chat__send").boundingBox())!;
        const count = (await card.getByTestId("reply-selected-count").boundingBox())!;

        const buttons = [card.getByTestId("reply-select-all"), card.getByTestId("reply-select-clear")];
        await expect(buttons[0]).toHaveText(language === "zh" ? "全選" : "Select all");
        await expect(buttons[1]).toHaveText(language === "zh" ? "清除" : "Clear");
        const boxes = await Promise.all(buttons.map(async (b) => (await b.boundingBox())!));
        for (const [i, b] of boxes.entries()) {
          expect(b.x, `button ${i} starts inside the card`).toBeGreaterThanOrEqual(cardBox.x - 1);
          expect(b.x + b.width, `button ${i} ends inside the card`).toBeLessThanOrEqual(right + 1);
          expect(b.y, `button ${i} sits below the last chip`).toBeGreaterThanOrEqual(lastChip.y + lastChip.height);
          expect(b.y + b.height, `button ${i} sits above the send row`).toBeLessThanOrEqual(send.y + 1);
          const clipped = await buttons[i].evaluate((el) => el.scrollWidth - el.clientWidth);
          expect(clipped, `button ${i} shows its whole label`).toBeLessThanOrEqual(0);
        }
        expect(boxes[0].height, "both buttons are one line").toBeCloseTo(boxes[1].height, 0);
        expect(boxes[0].x + boxes[0].width, "全選 and 清除 do not overlap").toBeLessThanOrEqual(boxes[1].x);
        const besideCount = boxes[0].x >= count.x + count.width;
        const belowCount = boxes[0].y >= count.y + count.height;
        expect(besideCount || belowCount, "the buttons sit after the count or wrap together below it").toBe(true);
        expect(
          Math.abs(boxes[1].x + boxes[1].width - (lastChip.x + lastChip.width)),
          "the buttons end where the full-width option chips end",
        ).toBeLessThanOrEqual(1);
        expect(Math.abs(boxes[0].y - boxes[1].y), "both buttons on one row").toBeLessThanOrEqual(1);

        await expect(cmp.getByTestId("card-single").getByTestId("reply-select-all")).toHaveCount(0);

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
      });
    }
  }
}

test("全選 and 清除 restage the ticks in a real browser and leave the count line still", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const cmp = await mount(<ReplyMultiSelectStory />);
  const card = cmp.getByTestId("card-multi");
  const all = card.getByTestId("reply-select-all");
  const before = (await all.boundingBox())!;

  await all.click();
  await expect(card.locator(".reply-option[data-selected='true']")).toHaveCount(3);
  await expect(card.getByTestId("reply-selected-count")).toHaveText("已選 3 項");
  await card.getByTestId("reply-select-clear").click();
  await expect(card.locator(".reply-option[data-selected='true']")).toHaveCount(0);
  await expect(card.getByTestId("reply-selected-count")).toHaveText("已選 0 項");

  const after = (await all.boundingBox())!;
  expect(after.x).toBeCloseTo(before.x, 0);
  expect(after.y).toBeCloseTo(before.y, 0);
});

// The chat card and the task-step card are far narrower than the replies page
// (a 320px chat leaves about 194px of card content, a task step about 138px), so
// the pair wraps below the count there, and on the task step it even stacks.
// Those rows are only reachable in these real hosts.
async function measureSelectBar(card: Locator) {
  return card.evaluate((el) => {
    const r = (e: Element | null) => {
      const b = e!.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, height: b.height };
    };
    const btns = [
      el.querySelector("[data-testid='reply-select-all']")!,
      el.querySelector("[data-testid='reply-select-clear']")!,
    ];
    const options = [...el.querySelectorAll(".reply-option")];
    const se = document.scrollingElement!;
    return {
      options: r(el.querySelector(".reply-card__options")),
      lastOption: r(options[options.length - 1]),
      composer: r(el.querySelector(".chat__composer-row")),
      count: r(el.querySelector("[data-testid='reply-selected-count']")),
      buttons: btns.map(r),
      clipped: btns.map((b) => b.scrollWidth - b.clientWidth),
      pageOver: se.scrollWidth - se.clientWidth,
    };
  });
}

type Rect = { left: number; right: number; top: number; bottom: number };
const disjoint = (a: Rect, b: Rect) =>
  a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;

for (const host of ["chat", "task-step"] as const) {
  for (const language of ["zh", "en"] as const) {
    for (const viewport of [320, 390, 1440]) {
      for (const spacing of [0, 0.5]) {
        test(`${host} card, ${language} ${viewport}px +${spacing}px/letter: 全選 and 清除 stay whole at the content's right edge, clear of the count`, async ({
          mount,
          page,
        }) => {
          await page.setViewportSize({ width: viewport, height: 1400 });
          await page.evaluate((l) => localStorage.setItem("oc.language", l), language);
          await loadProductionFonts(page, SELECT_BAR_FONTS);
          if (spacing) {
            await page.addStyleTag({ content: `* { letter-spacing: ${spacing}px !important; }` });
          }
          let card: Locator;
          if (host === "chat") {
            const cmp = await mount(<ChatCardTimestampStory multi />);
            await cmp.getByTestId("chat-reply-card-expand").click();
            card = cmp.getByTestId("chat-card-row");
          } else {
            const cmp = await mount(<TaskCardReplyCardStory language={language} multi />);
            await cmp.locator(".task-card__title").first().click();
            card = cmp.locator('[data-testid="task-reply-card"]');
            await card.locator(".reply-card__summary").click();
          }
          await expect(card.getByTestId("reply-select-all")).toHaveText(language === "zh" ? "全選" : "Select all");
          await expect(card.getByTestId("reply-select-clear")).toHaveText(language === "zh" ? "清除" : "Clear");

          const g = await measureSelectBar(card);
          const tag = `[${host} ${language} ${viewport}px +${spacing}]`;
          for (const [name, box] of [["count", g.count], ["全選", g.buttons[0]], ["清除", g.buttons[1]]] as const) {
            expect.soft(box.left, `${tag} ${name} starts inside the content`).toBeGreaterThanOrEqual(g.options.left - 1);
            expect.soft(box.right, `${tag} ${name} ends inside the content`).toBeLessThanOrEqual(g.options.right + 1);
            expect.soft(box.top, `${tag} ${name} below the last option`).toBeGreaterThanOrEqual(g.lastOption.bottom);
            expect.soft(box.bottom, `${tag} ${name} above the answer box`).toBeLessThanOrEqual(g.composer.top + 1);
          }
          expect.soft(g.clipped, `${tag} both labels shown whole`).toEqual([0, 0]);
          // The pair shares a row unless it is wider than the whole content
          // column; then it stacks, each button still at the right edge.
          const pairWidth = g.buttons[0].right - g.buttons[0].left + 8 + (g.buttons[1].right - g.buttons[1].left);
          if (pairWidth <= g.options.right - g.options.left) {
            expect.soft(Math.abs(g.buttons[0].top - g.buttons[1].top), `${tag} both buttons in one row`).toBeLessThanOrEqual(1);
          } else {
            expect.soft(Math.abs(g.buttons[0].right - g.options.right), `${tag} stacked 全選 at the right edge`).toBeLessThanOrEqual(1);
          }
          expect.soft(g.buttons[0].height, `${tag} buttons are one line`).toBeCloseTo(g.buttons[1].height, 0);
          expect.soft(g.count.height, `${tag} the count is one line`).toBeLessThanOrEqual(g.buttons[0].height);
          expect.soft(disjoint(g.count, g.buttons[0]), `${tag} count clear of 全選`).toBe(true);
          expect.soft(disjoint(g.count, g.buttons[1]), `${tag} count clear of 清除`).toBe(true);
          expect.soft(disjoint(g.buttons[0], g.buttons[1]), `${tag} 全選 clear of 清除`).toBe(true);
          expect.soft(Math.abs(g.buttons[1].right - g.options.right), `${tag} 清除 ends at the content's right edge`).toBeLessThanOrEqual(1);
          expect.soft(g.pageOver, `${tag} page scrolls sideways`).toBeLessThanOrEqual(0);
        });
      }
    }
  }
}

// A theme's wording can lengthen 全選 / 清除. On the narrowest host, labels
// widened past the card make the pair stack rather than run out of the card.
test("task-step card, 320px, labels wider than the card: the pair stacks, each button at the content's right edge", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 1400 });
  await page.evaluate(() => localStorage.setItem("oc.language", "en"));
  const cmp = await mount(<TaskCardReplyCardStory language="en" multi />);
  await page.addStyleTag({ content: ".reply-card__selaction { letter-spacing: 4px !important; }" });
  await cmp.locator(".task-card__title").first().click();
  const card = cmp.locator('[data-testid="task-reply-card"]');
  await card.locator(".reply-card__summary").click();

  const g = await measureSelectBar(card);
  const contentWidth = g.options.right - g.options.left;
  const pairWidth = g.buttons[0].right - g.buttons[0].left + 8 + (g.buttons[1].right - g.buttons[1].left);
  expect(pairWidth, "the widened pair really is wider than the card's content").toBeGreaterThan(contentWidth);
  expect(g.buttons[1].top, "清除 goes to its own row below 全選").toBeGreaterThanOrEqual(g.buttons[0].bottom);
  for (const [i, b] of g.buttons.entries()) {
    expect(Math.abs(b.right - g.options.right), `button ${i} at the content's right edge`).toBeLessThanOrEqual(1);
    expect(b.left, `button ${i} starts inside the content`).toBeGreaterThanOrEqual(g.options.left - 1);
  }
  expect(g.clipped).toEqual([0, 0]);
  expect(g.pageOver).toBeLessThanOrEqual(0);
});

for (const touch of [true, false]) for (const width of [390, 1280]) {
  test.describe(`${touch ? "touch screen" : "mouse"} ${width}px`, () => {
    test.use({ hasTouch: touch, viewport: { width, height: 900 } });

    test(`the outline of what was pressed last ${touch ? "does not stay" : "stays while the pointer is on it"}`, async ({ mount }) => {
      const cmp = await mount(<ReplyMultiSelectStory />);
      const press = (el: Locator) => (touch ? el.tap() : el.click());
      // The colour fades: read it once the fade is over.
      const outline = (el: Locator) =>
        el.evaluate(async (node) => {
          await Promise.all(node.getAnimations().map((a) => a.finished));
          return getComputedStyle(node).borderColor;
        });
      const expectOutline = async (pressed: Locator, other: Locator, what: string) => {
        const [now, plain] = [await outline(pressed), await outline(other)];
        if (touch) expect(now, what).toBe(plain);
        else expect(now, what).not.toBe(plain);
      };

      const multi = cmp.getByTestId("card-multi");
      const options = multi.locator(".reply-option");
      await press(options.nth(2));
      await expect(options.nth(2)).toHaveAttribute("data-selected", "true");
      await press(options.nth(2));
      await expect(options.nth(2)).toHaveAttribute("data-selected", "false");
      await expectOutline(options.nth(2), options.nth(0), "an option taken back");
      await press(multi.getByTestId("reply-select-clear"));
      await expectOutline(multi.getByTestId("reply-select-clear"), multi.getByTestId("reply-select-all"), "清除");
    });
  });
}

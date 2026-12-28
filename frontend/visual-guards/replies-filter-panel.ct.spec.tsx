// The list pages' 篩選, measured in a real browser on the real page.
//
// jsdom lays nothing out and computes no colour, so the vitest suite can say
// whether a field is in the DOM but not whether it fits a phone or can be seen.
// The panel here comes from the shipped `RepliesPage` / `App`
// (stories/RepliesFilterPanelStory.tsx); a story that assembled the row out of
// its own markup once kept this guard green for a layout no page rendered.
//
// The shape measured: on 任務頁, 請示頁 and a 傳承 section page the row holds a
// funnel; the fields open in a panel anchored under it (desktop) or a bottom
// sheet (≤720px).
//
// What is asserted is geometry and computed colour:
//   (1) the panel / sheet and every field in it stay inside the viewport with
//       no horizontal overflow, at desktop and phone widths, and a dropdown
//       opened inside floats above the layer instead of being clipped by it;
//       the desktop panel hangs under the funnel, right edges aligned, with
//       nothing dimming the page, and is dismissed like 顯示方式;
//   (2) the folded row is page content — the list starts below it;
//   (3) the ID field is distinguishable from the box behind it under every
//       built-in theme (a border, a fill or both; deliberately not a ≥3:1
//       threshold — that border ratio is inherited from `.tasks__filter`);
//   (4) emptying the 編號 box is an escape from an applied filter, and 清除篩選
//       shows only while something is filtered;
//   (5) the shell adds no spacing of its own below the row;
//   (6) on 請示頁 the four list label chips and the funnel / 顯示方式 hold one
//       row inside the column at 320, either side of the chips' own threshold
//       and of each language's full-label threshold, 375, 390, 393 and 1440 in
//       both languages with 4/2/1/3 and 99/12/18/23 cards — short labels below the threshold, no number
//       on any chip; at the threshold the full labels still fit with every
//       character 0.5px wider (a wider font) — and the selected label's count
//       (「N 張請示卡」, 已回覆's with 「· 近 24 小時」) on one muted line under
//       the row at every width, nearer the list than the row, its height held
//       before the count is known, and no sort wording in the row;
//   (7) on a 傳承 section page the row's count (「5 筆傳承」) sits at its left
//       end on the funnel's line, on the row's lower edge and nearer the first
//       entry than the row's top, whole and on one line, at 320, 390 and 1440
//       in both languages;
//   (8) on 任務頁 the 到期 choice (所有／快到期／已逾期) is the 請示頁's head
//       row: its three chips, the funnel and 顯示方式 on one row inside the
//       column at 320, 360, 375, 390 and 1440 in both languages (at 320 also
//       with every character 0.5px wider), labels whole, the chosen chip in the
//       active fill, the chips styled and spaced exactly like the 請示頁's at
//       the same width, and 「N 個任務」 on one muted line under the row,
//       nearer the list than the row.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Locator, Page } from "@playwright/test";
import { BUILTIN_THEME_IDS, expectBuiltinApplied } from "./builtinThemes";
import {
  AppPageStory,
  RepliesPageStory,
} from "./stories/RepliesFilterPanelStory";

type Rgba = { r: number; g: number; b: number; a: number };

function parseColor(s: string): Rgba {
  const rgb = s.match(/rgba?\(([^)]+)\)/i);
  if (rgb) {
    const p = rgb[1].split(/[,/]/).map((x) => parseFloat(x.trim()));
    return { r: p[0], g: p[1], b: p[2], a: p[3] === undefined ? 1 : p[3] };
  }
  const srgb = s.match(/color\(\s*srgb\s+([^)]+)\)/i);
  if (srgb) {
    const [chans, alpha] = srgb[1].split("/").map((x) => x.trim());
    const c = chans.split(/\s+/).map((x) => parseFloat(x));
    return {
      r: c[0] * 255,
      g: c[1] * 255,
      b: c[2] * 255,
      a: alpha === undefined ? 1 : parseFloat(alpha),
    };
  }
  throw new Error(`unparseable colour: ${s}`);
}

function over(fg: Rgba, bg: Rgba): Rgba {
  return {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  };
}

function sameColour(a: Rgba, b: Rgba): boolean {
  return (
    Math.abs(a.r - b.r) < 0.5 &&
    Math.abs(a.g - b.g) < 0.5 &&
    Math.abs(a.b - b.b) < 0.5
  );
}

const FULL_ID = "rc-428906235337"; // 15 chars, the real shape (api_replycards.go:283)

/** The fields live in a layer portalled to <body>, so they are found on the
 * page, not inside the mount. */
async function openFilters(cmp: Locator, page: Page) {
  await cmp.getByTestId("replies-filter-toggle").click();
  await expect(page.locator('[role="dialog"]')).toBeVisible();
}

async function applyId(cmp: Locator, page: Page, id: string) {
  const field = page.getByTestId("filter-reply-card-id");
  await field.fill(id);
  await field.press("Enter");
  await expect(field).toHaveValue(id);
  await expect(cmp.getByTestId("replies-empty")).toBeVisible();
}

const FIELD_COUNT = { tasks: 4, replies: 5, lore: 3 };
const DROPDOWN = {
  tasks: ["filter-status", "狀態"],
  replies: ["filter-priority", "任務優先序"],
  lore: ["lore-filter-state", "狀態"],
};

for (const pageName of ["tasks", "replies", "lore"] as const) {
  for (const width of [390, 721, 1440]) {
    test(`${pageName} width ${width}: the 篩選 ${width > 720 ? "panel" : "sheet"} holds every field inside the viewport, with no horizontal overflow, and a dropdown in it is not clipped`, async ({
      mount,
      page,
    }) => {
      await page.setViewportSize({ width, height: width > 720 ? 900 : 844 });
      const cmp = await mount(<AppPageStory page={pageName} theme="office" wide={width > 1040} />);
      await cmp.getByTestId(`${pageName}-filter-toggle`).click();
      const layer = page.getByTestId(`${pageName}-filter-${width > 720 ? "pop" : "sheet"}`);
      await expect(layer).toBeVisible();

      const m = await layer.evaluate((box) => {
        const r = box.getBoundingClientRect();
        const grid = box.querySelector(".filter-panel__grid") as HTMLElement;
        const fields = Array.from(grid.querySelectorAll<HTMLElement>(".filter-panel__field")).map((f) => {
          const control = f.lastElementChild as HTMLElement;
          const label = f.querySelector(".filter-panel__label") as HTMLElement;
          const c = control.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(label);
          return {
            label: label.textContent,
            left: c.left,
            right: c.right,
            top: c.top,
            bottom: c.bottom,
            labelLines: new Set(Array.from(range.getClientRects()).map((x) => Math.round(x.top))).size,
          };
        });
        return {
          box: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
          boxOverflow: box.scrollWidth - box.clientWidth,
          gridOverflow: grid.scrollWidth - grid.clientWidth,
          page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          fields,
        };
      });
      expect(m.page, "page horizontal overflow").toBeLessThanOrEqual(1);
      expect(m.boxOverflow, "layer horizontal overflow").toBeLessThanOrEqual(1);
      expect(m.gridOverflow, "field grid horizontal overflow").toBeLessThanOrEqual(1);
      expect(m.box.left).toBeGreaterThanOrEqual(-0.5);
      expect(m.box.right).toBeLessThanOrEqual(width + 0.5);
      expect(m.box.bottom).toBeLessThanOrEqual((width > 720 ? 900 : 844) + 0.5);
      expect(m.fields).toHaveLength(FIELD_COUNT[pageName]);
      for (const f of m.fields) {
        expect(f.left, `${f.label} left edge`).toBeGreaterThanOrEqual(m.box.left);
        expect(f.right, `${f.label} right edge`).toBeLessThanOrEqual(m.box.right);
        expect(f.top, `${f.label} top edge`).toBeGreaterThanOrEqual(m.box.top);
        expect(f.bottom, `${f.label} bottom edge`).toBeLessThanOrEqual(m.box.bottom);
        expect(f.labelLines, `${f.label} label lines`).toBe(1);
      }
      const rows = new Set(m.fields.slice(1).map((f) => Math.round(f.top))).size;
      expect(rows, "the dropdowns in two columns").toBe(Math.ceil((FIELD_COUNT[pageName] - 1) / 2));
      expect(Math.round(m.fields[0].right - m.fields[0].left), "the ID field spans both columns").toBe(
        Math.round(m.fields[2].right - m.fields[1].left)
      );

      const [dropdown, noun] = DROPDOWN[pageName];
      await page.getByTestId(dropdown).click();
      const pop = page.getByRole("group", { name: noun });
      await expect(pop).toBeVisible();
      const p = (await pop.boundingBox())!;
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x + p.width).toBeLessThanOrEqual(width);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y + p.height).toBeLessThanOrEqual(width > 720 ? 900 : 844);
      const onTop = await pop.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const probes = [
          [r.left + r.width / 2, r.top + 8],
          [r.left + r.width / 2, r.bottom - 8],
        ];
        return probes.every(([x, y]) => el.contains(document.elementFromPoint(x, y)));
      });
      expect(onTop, "the popover paints above the layer at its top and bottom").toBe(true);
      expect(await pop.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      if (width <= 720) return;

      const funnel = page.getByTestId(`${pageName}-filter-toggle`);
      const f = (await funnel.boundingBox())!;
      expect(m.box.top - (f.y + f.height), "the panel hangs just under the funnel").toBeGreaterThanOrEqual(0);
      expect(m.box.top - (f.y + f.height)).toBeLessThanOrEqual(6);
      expect(Math.abs(m.box.right - (f.x + f.width)), "right edges aligned").toBeLessThanOrEqual(1);
      await expect(page.locator('[data-testid$="-filter-backdrop"]'), "nothing dims the page").toHaveCount(0);
      await expect(layer).not.toHaveAttribute("aria-modal", /.*/);

      await page.keyboard.press("Escape");
      await expect(pop, "Esc closes the open dropdown first").toBeHidden();
      await expect(layer).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(layer).toBeHidden();
      await expect(funnel).toBeFocused();

      await funnel.click();
      await expect(layer).toBeVisible();
      await page.mouse.click(4, (width > 720 ? 900 : 844) - 4);
      await expect(layer, "an outside click closes it").toBeHidden();

      await funnel.click();
      await expect(layer).toBeVisible();
      await funnel.click();
      await expect(layer, "the funnel closes it again").toBeHidden();
    });
  }
}

for (const width of [320, 1040]) {
  test(`width ${width}: a whole 請示卡 id fits the field in the 篩選 layer without overflowing it`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    expect(FULL_ID.length, "the id shape this guard is calibrated on").toBe(15);
    const cmp = await mount(<RepliesPageStory theme="office" />);
    await openFilters(cmp, page);
    await applyId(cmp, page, FULL_ID);
    const field = page.getByTestId("filter-reply-card-id");
    const m = await field.evaluate((el: HTMLInputElement) => ({
      scroll: el.scrollWidth - el.clientWidth,
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    expect(m.scroll, "a complete id must fit without the field scrolling").toBeLessThanOrEqual(1);
    expect(m.page, "page horizontal overflow").toBeLessThanOrEqual(1);
  });
}

test("the folded 篩選 row is page content: the list starts below it", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const cmp = await mount(<RepliesPageStory theme="office" />);

  const panel = cmp.getByTestId("replies-filter");
  const below = cmp.getByRole("tabpanel");
  await expect(panel).toBeVisible();
  await expect(below).toBeVisible();
  expect(["fixed", "absolute", "sticky"]).not.toContain(
    await panel.evaluate((node) => getComputedStyle(node).position)
  );
  const panelBox = (await panel.boundingBox())!;
  const belowBox = (await below.boundingBox())!;
  expect(panelBox.height).toBeGreaterThan(0);
  expect(panelBox.y + panelBox.height, "the row's bottom edge vs the list below it")
    .toBeLessThanOrEqual(belowBox.y + 1);
});

test("the ID field is no taller than the pill triggers beside it in the panel", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 1040, height: 900 });
  const cmp = await mount(<RepliesPageStory theme="office" />);
  await openFilters(cmp, page);

  const field = (await page.getByTestId("filter-reply-card-id").boundingBox())!;
  const pill = (await page.getByTestId("filter-opener").boundingBox())!;
  expect(pill.height).toBeGreaterThan(0);
  expect(Math.abs(field.height - pill.height), "the id field and the pills keep one height")
    .toBeLessThanOrEqual(1);
});

for (const theme of BUILTIN_THEME_IDS) {
  test(`theme ${theme}: the ID field is distinguishable from the panel behind it`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1040, height: 900 });
    const cmp = await mount(<RepliesPageStory theme={theme} />);
    await expectBuiltinApplied(page, theme);
    await openFilters(cmp, page);

    const field = page.getByTestId("filter-reply-card-id");
    await expect(field).toBeVisible();
    const colours = await field.evaluate((node) => {
      const cs = getComputedStyle(node);
      return {
        border: cs.borderTopColor,
        fill: cs.backgroundColor,
        borderWidth: cs.borderTopWidth,
        behind: getComputedStyle(node.closest(".filter-panel__pop")!).backgroundColor,
      };
    });
    const behind = parseColor(colours.behind);
    const border = over(parseColor(colours.border), behind);
    const fill = over(parseColor(colours.fill), behind);
    expect(parseFloat(colours.borderWidth), "the field must declare a border width").toBeGreaterThan(0);
    expect(
      sameColour(border, behind) && sameColour(fill, behind),
      "the field must differ from the panel by a border, a fill, or both"
    ).toBe(false);
  });
}

test("emptying the 編號 box is an escape from an applied filter", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const cmp = await mount(<RepliesPageStory theme="office" />);

  const empty = cmp.getByTestId("replies-empty");
  await expect(empty).toHaveText("✓ 目前沒有待處理的請示");
  await openFilters(cmp, page);
  await expect(page.getByTestId("replies-filter-clear"), "no 清除篩選 while nothing is filtered")
    .toHaveCount(0);

  await applyId(cmp, page, FULL_ID);
  await expect(empty).toHaveText("沒有符合篩選條件的請示");
  await expect(page.getByTestId("replies-filter-clear")).toBeVisible();
  await expect(cmp.getByTestId("replies-filter-count")).toHaveText("1");

  const field = page.getByTestId("filter-reply-card-id");
  await field.fill("");
  await field.blur();
  await expect(empty).toHaveText("✓ 目前沒有待處理的請示");
  await expect(page.getByTestId("replies-filter-clear")).toHaveCount(0);
  await expect(cmp.getByTestId("replies-filter-count")).toHaveCount(0);
});

test("the 篩選 shell adds no spacing of its own: the gap below the label row is the page's", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const cmp = await mount(<RepliesPageStory theme="office-light" />);
  await cmp.getByRole("tabpanel").waitFor();

  const m = await cmp.evaluate((root: HTMLElement) => {
    const panel = root.querySelector(".filter-panel") as HTMLElement;
    const head = root.querySelector(".replies__head") as HTMLElement;
    const list = root.querySelector('[role="tabpanel"]') as HTMLElement;
    const tabs = root.querySelector('[role="tablist"]') as HTMLElement;
    const countLine = root.querySelector('[data-testid="replies-count-line"]') as HTMLElement;
    const cs = getComputedStyle(panel);
    const headBottom = head.getBoundingClientRect().bottom;
    return {
      hostGap: parseFloat(getComputedStyle(head.parentElement!).rowGap || "0"),
      headMargin: parseFloat(getComputedStyle(head).marginBottom),
      actual: list.getBoundingClientRect().top - headBottom,
      rowBottomInHead:
        headBottom -
        Math.max(
          panel.getBoundingClientRect().bottom,
          tabs.getBoundingClientRect().bottom,
          countLine.getBoundingClientRect().bottom,
        ),
      panelMargins: [cs.marginTop, cs.marginBottom],
    };
  });
  expect(m.hostGap, "the host must own a real rhythm for this test to mean anything").toBeGreaterThan(0);
  expect(m.panelMargins, "the shell's own vertical margins").toEqual(["0px", "0px"]);
  expect(m.rowBottomInHead, "the head ends at the lowest of the labels, the shell and the count line").toBeCloseTo(0, 0);
  expect(m.actual, "gap under the label row").toBeCloseTo(m.hostGap + m.headMargin, 0);
});

/** Below these widths the labels are the short ones (待我回覆／待外部／已延後／已回覆,
 * Waiting / External / Snoozed / Answered). */
const FULL_LABELS_FROM = { zh: 490, en: 680 };
/** Below these widths the labels have a line of their own, and the buttons share
 * the count's line under it. */
const ONE_ROW_FROM = { zh: 360, en: 450 };
/** Below this width the chips and the buttons stand closer together. */
const WIDE_CHIPS_FROM = 390;
const LABELS = {
  zh: {
    full: ["待我回覆", "待外部回覆", "已延後", "已回覆"],
    short: ["待我回覆", "待外部", "已延後", "已回覆"],
  },
  en: {
    full: ["Awaiting my reply", "Awaiting external reply", "Snoozed", "Answered"],
    short: ["Waiting", "External", "Snoozed", "Answered"],
  },
};
const COUNT_LINE = {
  zh: (n: number, answered: boolean) => `${n} 張請示卡${answered ? " · 近 24 小時" : ""}`,
  en: (n: number, answered: boolean) => `${n} ${n === 1 ? "card" : "cards"}${answered ? " · last 24h" : ""}`,
};
type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };

for (const cards of [[4, 2, 1, 3], [99, 12, 18, 23]] as const) {
  for (const width of [
    320,
    ONE_ROW_FROM.zh - 1,
    ONE_ROW_FROM.zh,
    375,
    WIDE_CHIPS_FROM - 1,
    WIDE_CHIPS_FROM,
    393,
    ONE_ROW_FROM.en - 1,
    ONE_ROW_FROM.en,
    FULL_LABELS_FROM.en - 1,
    FULL_LABELS_FROM.en,
    FULL_LABELS_FROM.zh - 1,
    FULL_LABELS_FROM.zh,
    1440,
  ]) {
    for (const language of ["zh", "en"] as const) {
      const full = width >= FULL_LABELS_FROM[language];
      const oneRow = width >= ONE_ROW_FROM[language];
      test(`width ${width}, ${language}, ${cards.join("/")} cards: the four list label chips ${oneRow ? "and the 篩選 and 顯示方式 buttons hold one row" : "hold one row, the 篩選 and 顯示方式 buttons the count's row below,"} inside the column, ${full ? "full" : "short"} labels whole, the first two with their number ${full ? "after the label" : "on the corner"} and the others with none, separate chips with a gap, and each label's count on one line under the row (已回覆's with its 24h note), and the row names no sort`, async ({
        mount,
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((lang) => localStorage.setItem("oc.language", lang), language);
        const cmp = await mount(<RepliesPageStory theme="office" cards={cards} />);
        await expect(cmp.getByRole("tab")).toHaveCount(4);
        await expect(cmp.getByTestId("replies-count-line")).toHaveText(COUNT_LINE[language](cards[0], false));

        const m = await cmp.evaluate((root: HTMLElement) => {
          const r = (el: Element) => {
            const b = el.getBoundingClientRect();
            return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
          };
          const paint = (value: string) => {
            const probe = document.createElement("div");
            probe.style.background = value;
            root.appendChild(probe);
            const c = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return c;
          };
          const list = root.querySelector('[role="tablist"]') as HTMLElement;
          const column = root.querySelector(".replies") as HTMLElement;
          const tabs = Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]')).map((tab) => {
            const l = tab.querySelector<HTMLElement>(".replies__tab-label")!;
            const range = document.createRange();
            range.selectNodeContents(l);
            const shown = Array.from(range.getClientRects()).filter((x) => x.width > 0);
            return {
              box: r(tab),
              text: l.innerText,
              badge: (() => {
                const b = tab.querySelector<HTMLElement>(".office__tab-badge, .replies__tab-quiet");
                return b && { text: b.innerText, box: r(b), cut: b.scrollWidth > b.clientWidth };
              })(),
              label: r(l),
              hint: l.dataset.hint,
              lines: new Set(shown.map((x) => Math.round(x.top))).size,
              cut: l.scrollWidth > l.clientWidth + 0.5,
              fill: getComputedStyle(tab).backgroundColor,
            };
          });
          return {
            list: r(list),
            column: r(column),
            tabs,
            activeFill: paint("var(--color-indigo)"),
            headText: (root.querySelector(".replies__head") as HTMLElement).textContent,
            funnel: r(root.querySelector('[data-testid="replies-filter-toggle"]')!),
            display: r(root.querySelector('[data-testid="display-options"]')!),
            page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            columnOverflow: column.scrollWidth - column.clientWidth,
          };
        });
        expect(m.page, "page horizontal overflow").toBeLessThanOrEqual(0);
        expect(m.columnOverflow, "column horizontal overflow").toBeLessThanOrEqual(0);
        expect(m.list.left).toBeGreaterThanOrEqual(m.column.left - 0.5);
        for (const t of m.tabs) {
          expect(t.box.left, "chip inside the label control").toBeGreaterThanOrEqual(m.list.left - 0.5);
          expect(t.box.right, "chip inside the label control").toBeLessThanOrEqual(m.list.right + 0.5);
        }

        const mid = (b: { top: number; bottom: number }) => (b.top + b.bottom) / 2;
        const row = [...m.tabs.map((t) => t.box), m.funnel, m.display];
        for (const b of row) expect(b.right).toBeLessThanOrEqual(m.column.right + 0.5);
        expect(Math.abs(mid(m.display) - mid(m.funnel)), "the buttons on one row").toBeLessThanOrEqual(2);
        for (const t of m.tabs) {
          const beside = oneRow ? m.funnel : m.tabs[0].box;
          expect(Math.abs(mid(t.box) - mid(beside)), "chips on one row").toBeLessThanOrEqual(2);
        }
        if (oneRow) expect(m.funnel.left, "the buttons after the labels").toBeGreaterThanOrEqual(m.list.right);
        else expect(m.funnel.top, "the buttons under the labels").toBeGreaterThanOrEqual(m.list.bottom);

        const want = LABELS[language][full ? "full" : "short"];
        expect(m.tabs.map((t) => t.text)).toEqual(want);
        expect(m.tabs.map((t) => t.badge?.text ?? null), "a number on the first two only").toEqual([`${cards[0]}`, `${cards[1]}`, null, null]);
        for (const [i, { badge, box, label }] of m.tabs.entries()) {
          if (!badge) continue;
          expect(badge.cut, "the whole number").toBe(false);
          if (full) {
            expect(badge.box.left, "after the label").toBeGreaterThanOrEqual(label.right);
            expect(badge.box.right, "inside its chip").toBeLessThanOrEqual(box.right);
          } else {
            expect(badge.box.bottom, "on the corner, over nothing but the top edge of the label's line").toBeLessThanOrEqual(box.top + 10);
            expect(badge.box.right, "clear of the next chip").toBeLessThan(m.tabs[i + 1].box.left);
            expect(badge.box.top, "not cut off by the page's top edge").toBeGreaterThanOrEqual(m.column.top - 0.5);
          }
        }
        expect(m.tabs.map((t) => t.hint), "the full label in its hint").toEqual(LABELS[language].full);
        m.tabs.forEach((t, i) => {
          expect(t.lines, `${t.text} on one line`).toBe(1);
          expect(t.cut, `${t.text} whole`).toBe(false);
          if (i < m.tabs.length - 1) {
            expect(m.tabs[i + 1].box.left - t.box.right, "a visible gap between chips").toBeGreaterThanOrEqual(6);
          }
        });
        expect(m.tabs[0].fill, "the selected chip wears the active fill").toBe(m.activeFill);
        expect(m.tabs[1].fill).not.toBe(m.activeFill);
        expect(m.headText).not.toContain(language === "zh" ? "開卡時間" : "Opened");

        const views = ["waiting", "external", "snoozed", "answered"] as const;
        let firstLine: Box | null = null;
        for (const [i, v] of views.entries()) {
          await cmp.getByTestId(`replies-tab-${v}`).click();
          await expect(cmp.getByTestId("replies-count-line")).toHaveText(COUNT_LINE[language](cards[i], v === "answered"));
          const c = await cmp.evaluate((root: HTMLElement) => {
            const r = (el: Element) => {
              const b = el.getBoundingClientRect();
              return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
            };
            const line = root.querySelector('[data-testid="replies-count-line"]') as HTMLElement;
            const range = document.createRange();
            range.selectNodeContents(line);
            return {
              line: r(line),
              lines: new Set(Array.from(range.getClientRects()).map((x) => Math.round(x.top))).size,
              cut: line.scrollWidth > line.clientWidth + 0.5,
              fontSize: getComputedStyle(line).fontSize,
              color: getComputedStyle(line).color,
              muted: (() => {
                const probe = document.createElement("span");
                probe.style.color = "var(--color-text-muted)";
                root.appendChild(probe);
                const col = getComputedStyle(probe).color;
                probe.remove();
                return col;
              })(),
              list: r(root.querySelector('[role="tablist"]')!),
              funnel: r(root.querySelector('[data-testid="replies-filter-toggle"]')!),
              display: r(root.querySelector('[data-testid="display-options"]')!),
              panel: r(root.querySelector('[role="tabpanel"]')!),
              page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            };
          });
          expect(c.page, `${v}: page horizontal overflow`).toBeLessThanOrEqual(0);
          expect(c.lines, `${v}: the count on one line`).toBe(1);
          expect(c.cut, `${v}: the count whole`).toBe(false);
          expect(c.fontSize, "the 任務 page's count size").toBe("12.5px");
          expect(c.color, "muted like the 任務 page's count").toBe(c.muted);
          expect(Math.abs(c.line.left - m.column.left), `${v}: the count at the column's left`).toBeLessThanOrEqual(0.5);
          expect(c.line.right).toBeLessThanOrEqual(m.column.right + 0.5);
          const above = oneRow ? Math.max(c.list.bottom, c.funnel.bottom) : c.list.bottom;
          expect(c.line.top, `${v}: the count under the row`).toBeGreaterThanOrEqual(above);
          if (!oneRow) {
            expect(Math.abs(mid(c.line) - mid(c.funnel)), `${v}: the count beside the buttons`).toBeLessThanOrEqual(2);
            expect(c.line.right, `${v}: the count left of the buttons`).toBeLessThanOrEqual(c.funnel.left);
          }
          expect(c.line.bottom, `${v}: the count above the list`).toBeLessThanOrEqual(c.panel.top);
          if (oneRow) {
            expect(c.panel.top - c.line.bottom, `${v}: the count nearer the list than the row`).toBeLessThan(
              c.line.top - above
            );
          }
          expect(Math.abs(c.funnel.top - m.funnel.top), "the line moves no button").toBeLessThanOrEqual(0.5);
          expect(Math.abs(c.display.left - m.display.left), "the line moves no button").toBeLessThanOrEqual(0.5);
          if (firstLine) {
            expect(Math.abs(c.line.top - firstLine.top), "the line stays put across labels").toBeLessThanOrEqual(0.5);
            expect(Math.abs(c.line.height - firstLine.height)).toBeLessThanOrEqual(0.5);
          } else firstLine = c.line;
        }
      });
    }
  }
}

for (const cards of [[4, 2, 1, 3], [99, 12, 18, 23]] as const) {
  for (const language of ["zh", "en"] as const) {
    test(`width ${FULL_LABELS_FROM[language]}, ${language}, ${cards.join("/")} cards, every character 0.5px wider: the full labels are still whole on the buttons' row`, async ({
      mount,
      page,
    }) => {
      await page.setViewportSize({ width: FULL_LABELS_FROM[language], height: 900 });
      await page.evaluate((lang) => localStorage.setItem("oc.language", lang), language);
      const cmp = await mount(<RepliesPageStory theme="office" cards={cards} />);
      await expect(cmp.getByRole("tab")).toHaveCount(4);
      await page.addStyleTag({ content: "* { letter-spacing: 0.5px !important; }" });
      const m = await cmp.evaluate((root: HTMLElement) => {
        const mid = (el: Element) => {
          const b = el.getBoundingClientRect();
          return (b.top + b.bottom) / 2;
        };
        const column = root.querySelector(".replies") as HTMLElement;
        const funnel = root.querySelector('[data-testid="replies-filter-toggle"]')!;
        return {
          tabs: Array.from(root.querySelectorAll<HTMLElement>('[role="tab"]')).map((tab) => {
            const l = tab.querySelector<HTMLElement>(".replies__tab-label")!;
            return { text: l.innerText, cut: l.scrollWidth > l.clientWidth + 0.5, offRow: Math.abs(mid(tab) - mid(funnel)) };
          }),
          columnOverflow: column.scrollWidth - column.clientWidth,
        };
      });
      expect(m.tabs.map((t) => t.text)).toEqual(LABELS[language].full);
      for (const t of m.tabs) {
        expect(t.cut, `${t.text} whole`).toBe(false);
        expect(t.offRow, `${t.text} on the buttons' row`).toBeLessThanOrEqual(2);
      }
      expect(m.columnOverflow, "column horizontal overflow").toBeLessThanOrEqual(0);
    });
  }
}

for (const language of ["zh", "en"] as const) {
  test(`390, ${language}: before any count is known the line under the row is empty but holds its height, and the count arriving moves neither the row nor the list`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.evaluate((lang) => localStorage.setItem("oc.language", lang), language);
    const cmp = await mount(<RepliesPageStory theme="office" cards={[4, 2, 1, 3]} holdCounts />);
    await expect(cmp.getByRole("tab")).toHaveCount(4);
    await expect(cmp.getByTestId("replies-count-line")).toHaveText("");
    const measure = () =>
      cmp.evaluate((root: HTMLElement) => {
        const r = (el: Element) => {
          const b = el.getBoundingClientRect();
          return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
        };
        return {
          line: r(root.querySelector('[data-testid="replies-count-line"]')!),
          panel: r(root.querySelector('[role="tabpanel"]')!),
          funnel: r(root.querySelector('[data-testid="replies-filter-toggle"]')!),
          tabs: Array.from(root.querySelectorAll('[role="tab"]')).map(r),
        };
      });
    const before = await measure();
    expect(before.line.height, "the empty line keeps its height").toBeGreaterThan(10);
    await page.evaluate(() => (window as unknown as { __releaseReplyCounts: () => void }).__releaseReplyCounts());
    await expect(cmp.getByTestId("replies-count-line")).toHaveText(COUNT_LINE[language](4, false));
    const after = await measure();
    for (const k of ["top", "height"] as const) {
      expect(after.line[k], `line ${k} unmoved`).toBeCloseTo(before.line[k], 0);
    }
    expect(after.panel.top, "the list unmoved").toBeCloseTo(before.panel.top, 0);
    for (const k of ["left", "right", "top", "bottom"] as const) {
      expect(after.funnel[k], `funnel ${k} unmoved`).toBeCloseTo(before.funnel[k], 0);
      before.tabs.forEach((b, i) => expect(after.tabs[i][k], `chip ${k} unmoved`).toBeCloseTo(b[k], 0));
    }
  });
}


const COUNT_WORDING = {
  lore: { zh: /^\d+ 筆傳承$/, en: /^\d+ (entry|entries)$/ },
};

for (const pageName of ["lore"] as const) {
  for (const width of [320, 390, 1440]) {
    for (const language of ["zh", "en"] as const) {
      test(`${pageName} width ${width}, ${language}: the count sits whole on one line at the 篩選 row's left end, on the funnel's line at the row's lower edge, nearer the first entry than the row's top, inside the column`, async ({
        mount,
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((lang) => localStorage.setItem("oc.language", lang), language);
        const cmp = await mount(<AppPageStory page={pageName} theme="office" wide={width > 1040} />);
        const summary = cmp.getByTestId(`${pageName}-filter-summary`);
        await expect(summary).toHaveText(COUNT_WORDING[pageName][language]);

        const m = await summary.evaluate((el: HTMLElement) => {
          const r = (e: Element) => {
            const b = e.getBoundingClientRect();
            return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
          };
          const row = el.closest(".filter-panel")!;
          const range = document.createRange();
          range.selectNodeContents(el);
          return {
            count: r(el),
            text: range.getBoundingClientRect(),
            row: r(row),
            main: r(el.closest(".app__main")!),
            funnel: r(row.querySelector(".filter-panel__trigger")!),
            first: r(document.querySelector('[data-testid="lore-row"]')!),
            lines: new Set(Array.from(range.getClientRects()).map((x) => Math.round(x.top))).size,
            cut: el.scrollWidth > el.clientWidth + 0.5,
            page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        });
        expect(m.page, "page horizontal overflow").toBeLessThanOrEqual(0);
        expect(m.lines, "the count on one line").toBe(1);
        expect(m.cut, "the count whole").toBe(false);
        expect(Math.abs(m.count.left - m.row.left), "the count at the row's left end").toBeLessThanOrEqual(1);
        expect(m.count.right, "the count left of the funnel").toBeLessThanOrEqual(m.funnel.left);
        expect(m.text.top, "the count's text on the funnel's line").toBeGreaterThanOrEqual(m.funnel.top);
        expect(m.text.bottom, "the count's text on the funnel's line").toBeLessThanOrEqual(m.funnel.bottom);
        expect(Math.abs(m.count.bottom - m.row.bottom), "the count on the row's lower edge").toBeLessThanOrEqual(0.5);
        expect(m.first.top - m.count.bottom, "the count nearer the first entry than the row's top").toBeLessThan(m.count.top - m.row.top);
        expect(m.first.top - m.count.bottom, "the count clear of the first entry").toBeGreaterThanOrEqual(6);
        expect(m.row.left).toBeGreaterThanOrEqual(m.main.left - 0.5);
        expect(m.row.right).toBeLessThanOrEqual(m.main.right + 0.5);
      });
    }
  }
}

/** The look a head-row chip and its row take from list-head.css /
 * choice-chip.css; the 任務頁 must match the 請示頁 property for property. */
async function headChipStyle(root: Locator, chipSelector: string) {
  return root.evaluate((el: HTMLElement, sel: string) => {
    const chips = Array.from(el.querySelectorAll<HTMLElement>(sel));
    const cs = getComputedStyle(chips[1]);
    const row = getComputedStyle(chips[1].parentElement!);
    const head = getComputedStyle(chips[1].closest(".list-head")!);
    return {
      height: cs.height,
      padding: [cs.paddingLeft, cs.paddingRight],
      radius: cs.borderRadius,
      font: [cs.fontSize, cs.fontWeight],
      fill: cs.backgroundColor,
      ring: cs.boxShadow,
      color: cs.color,
      chipGap: row.columnGap,
      headGap: [head.rowGap, head.columnGap],
      headPadTop: head.paddingTop,
    };
  }, chipSelector);
}

const DUE_LABELS = { zh: ["所有", "快到期", "已逾期"], en: ["All", "Due soon", "Overdue"] };
const TASK_COUNT = { zh: /^\d+ 個任務$/, en: /^\d+ tasks?$/ };

for (const width of [320, 360, 375, 390, 1440]) {
  for (const language of ["zh", "en"] as const) {
    for (const wider of width === 320 ? [false, true] : [false]) {
      test(`tasks width ${width}, ${language}${wider ? ", every character 0.5px wider" : ""}: the 到期 chips, the 篩選 and 顯示方式 buttons hold one row inside the column like the 請示頁's labels, each label whole, the chosen one in the active fill, and the count on one line under the row`, async ({
        mount,
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((lang) => localStorage.setItem("oc.language", lang), language);
        const replies = await mount(<AppPageStory page="replies" theme="office" wide={width > 1040} />);
        await expect(replies.getByRole("tab")).toHaveCount(4);
        const replyStyle = await headChipStyle(replies, '[role="tab"]');
        await replies.unmount();

        const cmp = await mount(<AppPageStory page="tasks" theme="office" wide={width > 1040} />);
        await expect(cmp.getByTestId("tasks-count")).toHaveText(TASK_COUNT[language]);
        if (wider) await page.addStyleTag({ content: "* { letter-spacing: 0.5px !important; }" });
        expect(await headChipStyle(cmp, '[role="radio"]'), "the chips look and sit like the 請示頁's").toEqual(replyStyle);

        const measure = () =>
          cmp.evaluate((root: HTMLElement) => {
            const r = (el: Element) => {
              const b = el.getBoundingClientRect();
              return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
            };
            const paint = (prop: "background" | "color", value: string) => {
              const probe = document.createElement("div");
              probe.style[prop] = value;
              root.appendChild(probe);
              const c = getComputedStyle(probe)[prop === "background" ? "backgroundColor" : "color"];
              probe.remove();
              return c;
            };
            const group = root.querySelector('[data-testid="filter-due"]') as HTMLElement;
            const column = root.querySelector(".tasks") as HTMLElement;
            const line = root.querySelector('[data-testid="tasks-count-line"]') as HTMLElement;
            const lineRange = document.createRange();
            lineRange.selectNodeContents(line);
            return {
              group: r(group),
              column: r(column),
              chips: Array.from(group.querySelectorAll<HTMLElement>('[role="radio"]')).map((b) => {
                const l = b.querySelector<HTMLElement>(".choice-chip__label")!;
                const range = document.createRange();
                range.selectNodeContents(l);
                return {
                  box: r(b),
                  text: l.innerText,
                  checked: b.getAttribute("aria-checked") === "true",
                  lines: new Set(Array.from(range.getClientRects()).map((x) => Math.round(x.top))).size,
                  cut: l.scrollWidth > l.clientWidth + 0.5,
                  fill: getComputedStyle(b).backgroundColor,
                };
              }),
              activeFill: paint("background", "var(--color-indigo)"),
              muted: paint("color", "var(--color-text-muted)"),
              funnel: r(root.querySelector('[data-testid="tasks-filter-toggle"]')!),
              display: r(root.querySelector('[data-testid="display-options"]')!),
              line: r(line),
              lineLines: new Set(Array.from(lineRange.getClientRects()).map((x) => Math.round(x.top))).size,
              lineCut: line.scrollWidth > line.clientWidth + 0.5,
              lineFont: getComputedStyle(line).fontSize,
              lineColor: getComputedStyle(line).color,
              list: r(root.querySelector('[data-testid="tasks-head"]')!.nextElementSibling!),
              page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              columnOverflow: column.scrollWidth - column.clientWidth,
            };
          });

        const mid = (b: { top: number; bottom: number }) => (b.top + b.bottom) / 2;
        for (const pick of ["all", "overdue"] as const) {
          if (pick !== "all") await cmp.getByTestId(`filter-due-opt-${pick}`).click();
          await expect(cmp.getByTestId(`filter-due-opt-${pick}`)).toHaveAttribute("aria-checked", "true");
          const m = await measure();
          expect(m.page, "page horizontal overflow").toBeLessThanOrEqual(0);
          expect(m.columnOverflow, "column horizontal overflow").toBeLessThanOrEqual(0);
          expect(m.group.left).toBeGreaterThanOrEqual(m.column.left - 0.5);
          expect(m.chips.map((c) => c.text)).toEqual(DUE_LABELS[language]);
          for (const b of [...m.chips.map((c) => c.box), m.funnel, m.display]) {
            expect(Math.abs(mid(b) - mid(m.funnel)), "chips and buttons on one row").toBeLessThanOrEqual(2);
            expect(b.right).toBeLessThanOrEqual(m.column.right + 0.5);
          }
          expect(m.funnel.left, "the buttons after the chips").toBeGreaterThanOrEqual(m.group.right);
          m.chips.forEach((c, i) => {
            expect(c.lines, `${c.text} on one line`).toBe(1);
            expect(c.cut, `${c.text} whole`).toBe(false);
            if (i < m.chips.length - 1) {
              expect(m.chips[i + 1].box.left - c.box.right, "a visible gap between chips").toBeGreaterThanOrEqual(6);
            }
            expect(c.fill === m.activeFill, `${c.text} wears the active fill only when chosen`).toBe(c.checked);
          });
          expect(m.chips.filter((c) => c.checked)).toHaveLength(1);
          expect(m.lineLines, "the count on one line").toBe(1);
          expect(m.lineCut, "the count whole").toBe(false);
          expect(m.lineFont).toBe("12.5px");
          expect(m.lineColor, "the count muted").toBe(m.muted);
          expect(Math.abs(m.line.left - m.column.left), "the count at the column's left").toBeLessThanOrEqual(0.5);
          expect(m.line.top, "the count under the row").toBeGreaterThanOrEqual(Math.max(m.group.bottom, m.funnel.bottom));
          expect(m.line.bottom, "the count above what follows the row").toBeLessThanOrEqual(m.list.top);
          expect(m.list.top - m.line.bottom, "the count nearer the list than the row").toBeLessThan(
            m.line.top - Math.max(m.group.bottom, m.funnel.bottom)
          );
        }
      });
    }
  }
}

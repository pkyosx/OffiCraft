// The pencil and version-history icons on a document's first line (files card,
// file page, lore card, a global-context DocCard, the Insight card, task manual
// §3): both are the task
// card's 24px icon buttons, side by side in that order, on the header's first
// line and inside the card, while the title group beside them keeps a real
// share of the row and never runs under them. A title group squeezed to
// nothing stacks one glyph per line without overflowing anything, so the
// width of the group is measured, not just overflow.
//
// MUTANTS (run, red):
//   `.doc-card__head, .doc-card__file { flex-wrap: wrap }` back in the ≤720px
//     query (the old head) → DocCard 320/390: icons drop below the title line
//   `.mp-lessons__head { flex-wrap: wrap }` back in the ≤720px query (the old
//     head) → Insight 320: icons drop below the title line
//   drop `flex: 1 1 auto` from `.doc-card__file` → DocCard 1440: title group
//     under 40% of the head
//   `.shared-docs__head { flex-wrap: wrap }` with `.shared-docs__head-text {
//     flex: 1 1 240px }` → file page 320/390: icons drop below the text
import { test, expect } from "@playwright/experimental-ct-react";
import type { Page } from "@playwright/test";
import { DocHeadIconsStory } from "./stories/DocHeadIconsStory";
import { InsightBadgeNarrowStory } from "./stories/InsightBadgeNarrowStory";
import { LoreRowHeadStory } from "./stories/LoreRowHeadStory";
import { ManualDocUsageStory } from "./stories/ManualDocUsageStory";
import { SharedDocDetailStory } from "./stories/SharedDocDetailStory";
import { SharedDocsListStory } from "./stories/SharedDocsListStory";

type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };

interface Surface {
  name: string;
  card: string;
  head: string;
  titleGroup: string;
  edit: string;
  history: string;
  /** The title group's least share of the head's width (default 0.4). */
  minTitleShare?: number;
}

const FILES: Surface = {
  name: "files card",
  card: '[data-testid="shared-doc-row"]',
  head: ".lore-row__head",
  titleGroup: ".lore-row__badges",
  edit: '[data-testid="shared-doc-edit-info"]',
  history: '[data-testid="shared-doc-history"]',
};
const FILE_PAGE: Surface = {
  name: "file page",
  card: ".shared-docs__head",
  head: ".shared-docs__head",
  titleGroup: ".shared-docs__head-text",
  edit: '[data-testid="shared-doc-edit"]',
  history: '[data-testid="shared-doc-versions"]',
};
const MANUAL_SOP: Surface = {
  name: "task manual §3",
  card: '[data-testid="manual-section-3"]',
  head: ".manual-sec__head",
  titleGroup: ".manual-sec__title",
  edit: '[data-testid="manual-def-edit-3"]',
  history: '[data-testid="doc-history-entry-task_manual_sop"]',
  // The §3 head also carries the section number and the size readout, and
  // its short title keeps its natural width, so a share of the head says
  // nothing here; overlap and first-line placement still apply.
  minTitleShare: 0,
};
const LORE: Surface = {
  name: "lore card",
  card: '[data-testid="lore-row"]',
  head: ".lore-row__head",
  titleGroup: ".lore-row__badges",
  edit: '[data-testid="lore-edit"]',
  history: '[data-testid="doc-history-entry-lore_entry"]',
};
const DOC: Surface = {
  name: "global-context DocCard",
  card: ".doc-card",
  head: ".doc-card__head",
  titleGroup: ".doc-card__file",
  edit: '[data-testid="doc-card-edit"]',
  history: '[data-testid="doc-history-entry-global_context"]',
};
const INSIGHT: Surface = {
  name: "Insight card",
  card: ".mp-insight",
  head: ".mp-lessons__head",
  titleGroup: ".mp-lessons__title",
  edit: '[data-testid="insight-edit"]',
  history: '[data-testid="doc-history-entry-insight"]',
};

/** Every card of the surface on screen, measured in the browser. */
async function measure(page: Page, s: Surface) {
  return page.evaluate((s) => {
    const r = (el: Element) => {
      const b = el.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
    };
    return [...document.querySelectorAll(s.card)].map((card) => {
      const head = card.matches(s.head) ? card : card.querySelector(s.head);
      const group = card.querySelector(s.titleGroup);
      const edit = card.querySelector(s.edit);
      const history = card.querySelector(s.history);
      const children = group ? [...group.children].map(r).filter((b) => b.width > 0) : [];
      const parts = group && children.length === 0 ? [r(group)] : children;
      const firstTop = parts.length ? Math.min(...parts.map((p) => p.top)) : NaN;
      const firstLine = parts.filter((p) => p.top < firstTop + 4);
      return {
        card: r(card),
        head: head ? r(head) : null,
        group: group ? r(group) : null,
        parts,
        firstLine: firstLine.length
          ? { top: firstTop, bottom: Math.max(...firstLine.map((p) => p.bottom)) }
          : null,
        edit: edit ? r(edit) : null,
        history: history ? r(history) : null,
      };
    });
  }, s);
}

function overlaps(a: Box, b: Box) {
  const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return x > 0.5 && y > 0.5;
}

function inside(a: Box, b: Box) {
  return a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
}

async function expectIconPair(page: Page, s: Surface, tag: string) {
  const cards = await measure(page, s);
  expect(cards.length, `${tag} ${s.name}: cards on screen`).toBeGreaterThan(0);
  cards.forEach((c, i) => {
    const what = `${tag} ${s.name} #${i}`;
    expect(c.head, `${what}: head`).not.toBeNull();
    expect(c.group, `${what}: title group`).not.toBeNull();
    expect(c.edit, `${what}: pencil`).not.toBeNull();
    expect(c.history, `${what}: history icon`).not.toBeNull();
    expect(c.firstLine, `${what}: title group's first line`).not.toBeNull();
    const head = c.head!;
    const group = c.group!;
    const line = c.firstLine!;
    for (const [name, icon] of [["pencil", c.edit!], ["history", c.history!]] as const) {
      expect.soft(icon.width, `${what}: ${name} width`).toBeCloseTo(24, 0);
      expect.soft(icon.height, `${what}: ${name} height`).toBeCloseTo(24, 0);
      expect.soft(inside(icon, c.card), `${what}: ${name} outside the card`).toBe(true);
      const mid = (icon.top + icon.bottom) / 2;
      expect.soft(mid, `${what}: ${name} below the title's first line`).toBeLessThanOrEqual(line.bottom + 4);
      expect.soft(mid, `${what}: ${name} above the title's first line`).toBeGreaterThanOrEqual(line.top - 4);
      for (const p of c.parts) expect.soft(overlaps(icon, p), `${what}: ${name} overlaps the title group`).toBe(false);
      expect.soft(icon.left, `${what}: ${name} left of the title group's end`).toBeGreaterThanOrEqual(group.right - 0.5);
    }
    expect.soft(c.history!.left, `${what}: history not right after the pencil`).toBeGreaterThanOrEqual(c.edit!.right - 0.5);
    expect.soft(c.history!.left - c.edit!.right, `${what}: gap between pencil and history`).toBeLessThanOrEqual(8);
    expect.soft(Math.abs(c.history!.top - c.edit!.top), `${what}: pencil and history on one line`).toBeLessThanOrEqual(1);
    expect.soft(group.width / head.width, `${what}: title group's share of the head`).toBeGreaterThanOrEqual(s.minTitleShare ?? 0.4);
  });
}

const VARIANTS = [
  [320, false],
  [320, true],
  [390, false],
  [390, true],
  [1440, false],
] as const;

for (const [width, wider] of VARIANTS) {
  for (const language of ["zh", "en"] as const) {
    const variant = `width ${width}, ${language}${wider ? ", +0.5px letter-spacing" : ""}`;
    const setup = async (page: Page) => {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((l) => localStorage.setItem("oc.language", l), language);
    };
    const widen = async (page: Page) => {
      if (wider) await page.addStyleTag({ content: "* { letter-spacing: 0.5px !important; }" });
    };

    test(`${variant}: files card pencil and history are 24px, adjacent, on the first line beside an uncollapsed title group`, async ({ mount, page }) => {
      await setup(page);
      const cmp = await mount(<SharedDocsListStory />);
      await expect(cmp.locator(FILES.history).first()).toBeVisible();
      await widen(page);
      await expectIconPair(page, FILES, `[${variant}]`);
    });

    test(`${variant}: file page pencil and history are 24px, adjacent, on the first line beside an uncollapsed title group`, async ({ mount, page }) => {
      await setup(page);
      const cmp = await mount(<SharedDocDetailStory />);
      await expect(cmp.locator(FILE_PAGE.history)).toBeVisible();
      await widen(page);
      await expectIconPair(page, FILE_PAGE, `[${variant}]`);
    });

    test(`${variant}: task manual §3 pencil and history are 24px, adjacent, on the first line beside an uncollapsed title group`, async ({ mount, page }) => {
      await setup(page);
      const cmp = await mount(<ManualDocUsageStory widthPx={width} />);
      await expect(cmp.locator(MANUAL_SOP.history)).toBeVisible();
      await widen(page);
      await expectIconPair(page, MANUAL_SOP, `[${variant}]`);
    });

    test(`${variant}: lore card pencil and history are 24px, adjacent, on the first line beside an uncollapsed title group`, async ({ mount, page }) => {
      await setup(page);
      const cmp = await mount(<LoreRowHeadStory hash="#lore/agent/mira" />);
      await expect(cmp.locator(LORE.history).first()).toBeVisible();
      await widen(page);
      await expectIconPair(page, LORE, `[${variant}]`);
    });

    test(`${variant}: DocCard pencil and history are 24px, adjacent, on the first line beside an uncollapsed title group`, async ({ mount, page }) => {
      await setup(page);
      const cmp = await mount(<DocHeadIconsStory />);
      await expect(cmp.locator(DOC.history)).toBeVisible();
      await widen(page);
      await expectIconPair(page, DOC, `[${variant}]`);
    });

    test(`${variant}: Insight pencil and history are 24px, adjacent, on the first line beside an uncollapsed title group`, async ({ mount, page }) => {
      await setup(page);
      const cmp = await mount(<InsightBadgeNarrowStory />);
      await expect(cmp.locator(INSIGHT.history)).toBeVisible();
      await expect(cmp.getByTestId("insight-status-badge")).toBeVisible();
      await widen(page);
      await expectIconPair(page, INSIGHT, `[${variant}]`);
    });
  }
}

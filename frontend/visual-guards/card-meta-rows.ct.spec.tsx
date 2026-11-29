// The label/value rows of the five card types (task, reply — on the 請示 page
// and inside a task's step —, secret, file, lore) are one style: on every card
// each label starts at the rows' left edge in the task card's colour, opacity
// and size, on one line, and a one-line value is centred on its label. All of
// one card's rows share one label column as wide as that card's longest label
// (owner c-bdab6c478b65): the values of one card start at one x, one column gap
// past its longest label, so a short label sits no further from its value than
// the longest label's width lets it. The copy id chip on each card's first
// line is drawn the same way too, and so are the first line's icon buttons and
// status icon (the task card's size). Measured against the task card in the
// same test, at phone and desktop width in zh and en, and once with every
// character 0.5px wider. jsdom lays nothing out.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Page } from "@playwright/test";
import { TaskCardReplyCardStory } from "./stories/TaskCardReplyCardStory";
import { ReplyDeskStory } from "./stories/ReplyDeskStory";
import { SecretNoteStory } from "./stories/SecretNoteStory";
import { SharedDocsListStory } from "./stories/SharedDocsListStory";
import { LoreRowHeadStory } from "./stories/LoreRowHeadStory";

type Row = {
  label: string;
  labelX: number;
  labelRight: number;
  labelWidth: number;
  labelLines: number;
  valueX: number;
  labelMid: number;
  valueMid: number;
  valueHeight: number;
  color: string;
  opacity: string;
  fontSize: string;
};
type Meta = { card: string; metasInCard: number; rows: Row[] };

async function measure(page: Page, cardSelector: string): Promise<Meta[]> {
  return page.evaluate((cardSelector: string) => {
    return [...document.querySelectorAll<HTMLElement>(".card-meta")]
      .filter((m) => m.getClientRects().length > 0)
      .map((meta) => {
        const mb = meta.getBoundingClientRect();
        const card = meta.closest(cardSelector);
        const rows = [...meta.querySelectorAll<HTMLElement>(".card-meta__label")]
          .filter((l) => l.closest(".card-meta") === meta && l.getClientRects().length > 0)
          .map((label) => {
            const value = label.nextElementSibling!;
            const lb = label.getBoundingClientRect();
            const vb = value.getBoundingClientRect();
            const text = document.createRange();
            text.selectNodeContents(label);
            const cs = getComputedStyle(label);
            // A top-aligned label sits on its value's first line (a due date
            // whose remaining time may wrap under it), so it is centred on the
            // value's first box.
            const firstLine = cs.alignSelf === "start";
            const ab = (firstLine ? value.firstElementChild ?? value : value).getBoundingClientRect();
            return {
              label: label.textContent ?? "",
              labelX: lb.left - mb.left,
              labelRight: lb.right - mb.left,
              labelWidth: text.getBoundingClientRect().width,
              labelLines: new Set([...text.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top))).size,
              valueX: vb.left - mb.left,
              labelMid: (lb.top + parseFloat(cs.paddingTop) + lb.bottom - parseFloat(cs.paddingBottom)) / 2,
              valueMid: (ab.top + ab.bottom) / 2,
              valueHeight: vb.height,
              color: cs.color,
              opacity: cs.opacity,
              fontSize: cs.fontSize,
            };
          });
        const metasInCard = card
          ? [...card.querySelectorAll(".card-meta")].filter((m) => m.getClientRects().length > 0 && m.closest(cardSelector) === card).length
          : 1;
        return { card: card?.getAttribute("data-testid") ?? card?.className.split(" ")[0] ?? "?", metasInCard, rows };
      })
      .filter((m) => m.rows.length > 0);
  }, cardSelector);
}

async function idChipLook(page: Page): Promise<string> {
  return page.evaluate(() => {
    const chip = document.querySelector(".id-chip");
    if (!chip) return "no id chip";
    const cs = getComputedStyle(chip);
    return [cs.fontFamily, cs.fontSize, cs.fontWeight, cs.color, cs.borderTopColor, cs.padding, cs.borderRadius].join(" | ");
  });
}

/** Size and look of every visible first-line icon button / status icon under
 * `scope`, one string each. */
async function headIconLooks(page: Page, scope: string, cls: string): Promise<string[]> {
  return page.evaluate(
    ([scope, cls]) =>
      [...document.querySelectorAll<HTMLElement>(`${scope} .${cls}`)]
        .filter((b) => b.getClientRects().length > 0)
        .map((b) => {
          const r = b.getBoundingClientRect();
          const svg = b.querySelector("svg")!.getBoundingClientRect();
          const cs = getComputedStyle(b);
          return [r.width, r.height, svg.width, cs.borderRadius, cs.padding].join(" | ");
        }),
    [scope, cls] as const,
  );
}

/** Every visible person block under `cardSelector`: inside its card, a 34px
 * avatar, the name on one line, the look of its name and second line, and the
 * end control (轉派) inside the card. */
async function personBlocks(page: Page, cardSelector: string) {
  return page.evaluate((cardSelector: string) => {
    return [...document.querySelectorAll<HTMLElement>(".person-block")]
      .filter((b) => b.getClientRects().length > 0)
      .map((b) => {
        const card = b.closest(cardSelector)!.getBoundingClientRect();
        const r = b.getBoundingClientRect();
        const avatar = b.querySelector(".person-block__avatar")?.getBoundingClientRect();
        const name = b.querySelector<HTMLElement>(".person-block__name")!;
        const range = document.createRange();
        range.selectNodeContents(name);
        const tops = new Set([...range.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top)));
        const sub = b.querySelector<HTMLElement>(".person-block__sub");
        const end = b.querySelector<HTMLElement>(":scope > button")?.getBoundingClientRect();
        const ns = getComputedStyle(name);
        return {
          inside: r.left >= card.left - 0.5 && r.right <= card.right + 0.5,
          avatar: avatar ? [avatar.width, avatar.height] : null,
          nameLines: tops.size,
          nameLook: [ns.fontSize, ns.fontWeight, ns.color].join(" | "),
          subLook: sub ? [getComputedStyle(sub).fontSize, getComputedStyle(sub).color].join(" | ") : null,
          endInside: end ? end.right <= card.right + 0.5 && end.left >= r.left : true,
        };
      });
  }, cardSelector);
}

function expectBlocks(blocks: Awaited<ReturnType<typeof personBlocks>>, ref: Awaited<ReturnType<typeof personBlocks>>[number], tag: string) {
  expect(blocks.length, `${tag}: person blocks measured`).toBeGreaterThan(0);
  for (const [i, b] of blocks.entries()) {
    const what = `${tag} person block ${i}`;
    expect.soft(b.inside, `${what}: inside its card`).toBe(true);
    expect.soft(b.avatar, `${what}: the 34px avatar`).toEqual([34, 34]);
    expect.soft(b.nameLines, `${what}: the name on one line`).toBe(1);
    expect.soft(b.nameLook, `${what}: the name looks like the task card's`).toBe(ref.nameLook);
    if (b.subLook && ref.subLook) expect.soft(b.subLook, `${what}: the second line looks like the task card's`).toBe(ref.subLook);
    expect.soft(b.endInside, `${what}: 轉派 inside the card`).toBe(true);
  }
}

function expectRowsOnOneColumn(metas: Meta[], ref: Row, gap: number, tag: string) {
  expect(metas.length, `${tag}: some rows measured`).toBeGreaterThan(0);
  for (const meta of metas) {
    expect.soft(meta.metasInCard, `${tag} ${meta.card}: all of the card's rows on one grid`).toBe(1);
    const widest = meta.rows.reduce((a, r) => (r.labelWidth > a.labelWidth ? r : a));
    const valueX = meta.rows[0].valueX;
    expect.soft(
      Math.abs(valueX - gap - widest.labelWidth),
      `${tag} ${meta.card}: the values start one gap past the longest label 「${widest.label}」`,
    ).toBeLessThanOrEqual(1);
    for (const r of meta.rows) {
      const what = `${tag} ${meta.card} 「${r.label}」`;
      expect.soft(r.color, `${what}: label colour`).toBe(ref.color);
      expect.soft(r.opacity, `${what}: label opacity`).toBe(ref.opacity);
      expect.soft(r.fontSize, `${what}: label size`).toBe(ref.fontSize);
      expect.soft(r.labelLines, `${what}: label on one line`).toBe(1);
      expect.soft(Math.abs(r.labelX), `${what}: label at the rows' left edge`).toBeLessThanOrEqual(0.5);
      expect.soft(Math.abs(r.valueX - valueX), `${what}: value at the card's value x`).toBeLessThanOrEqual(0.5);
      expect.soft(Math.abs(r.labelRight + gap - r.valueX), `${what}: label column edge one gap before the value`).toBeLessThanOrEqual(0.5);
      expect.soft(
        r.valueX - r.labelX - r.labelWidth,
        `${what}: no further from its value than the gap plus how much shorter it is than 「${widest.label}」`,
      ).toBeLessThanOrEqual(gap + (widest.labelWidth - r.labelWidth) + 1);
      if (r.valueHeight <= 32) {
        expect.soft(Math.abs(r.labelMid - r.valueMid), `${what}: label centred on its value`).toBeLessThanOrEqual(0.5);
      }
    }
  }
}

for (const [width, wider] of [[320, false], [320, true], [390, false], [390, true], [1440, false], [1440, true]] as const) {
  for (const language of ["zh", "en"] as const) {
    test(`width ${width} ${language}${wider ? ", every character 0.5px wider" : ""}: every card's label/value rows share one column as wide as its longest label, and its id chip is the task card's`, async ({ mount, page }) => {
      await page.setViewportSize({ width, height: 1400 });
      await page.evaluate((l) => localStorage.setItem("oc.language", l), language);
      if (wider) await page.addStyleTag({ content: "* { letter-spacing: 0.5px !important; }" });
      const tag = `[${width}px ${language}${wider ? " wider" : ""}]`;

      let cmp = await mount(<TaskCardReplyCardStory language={language} reassignedFrom="mira" everyMetaRow />);
      await cmp.locator(".task-card__title").first().click();
      await expect(cmp.locator('[data-testid="task-reply-card"] .person-block')).toBeVisible();
      const all = await measure(page, '[data-testid="task-reply-card"], .task-card');
      const task = all.filter((m) => m.card !== "task-reply-card");
      expect(all.filter((m) => m.card === "task-reply-card"), `${tag} a waiting reply card in a step has no meta rows`).toEqual([]);
      expect(task.length, `${tag} the task card's rows`).toBe(1);
      const taskBlocks = await personBlocks(page, '[data-testid="task-reply-card"], .task-card');
      expect(taskBlocks.length, `${tag} the assignee and the embedded card's asker`).toBe(2);
      const refBlock = taskBlocks[0];
      expectBlocks(taskBlocks, refBlock, `${tag} task card`);
      const ref = task[0].rows[0];
      const gap = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector(".task-card .card-meta")!).columnGap));
      expect(gap, `${tag} the task card's gap`).toBe(12);
      expectRowsOnOneColumn(task, ref, gap, `${tag} task card`);
      const idChip = await idChipLook(page);
      expect(idChip, `${tag} the task card's id chip`).not.toBe("no id chip");
      const [taskButton] = await headIconLooks(page, ".task-card", "card-head__icon-btn");
      const [taskStatus] = await headIconLooks(page, ".task-card", "card-head__status-icon");
      expect(taskButton, `${tag} the task card's 轉派 button`).toBeDefined();
      expect(taskStatus, `${tag} the task card's status icon`).toBeDefined();
      for (const look of await headIconLooks(page, '[data-testid="task-reply-card"]', "card-head__icon-btn")) {
        expect.soft(look, `${tag} reply card in a step: head button`).toBe(taskButton);
      }
      await cmp.unmount();

      cmp = await mount(<ReplyDeskStory longAskers />);
      await expect(cmp.locator(".reply-card .card-meta").first()).toBeVisible();
      const desk = await measure(page, ".reply-card");
      expectRowsOnOneColumn(desk, ref, gap, `${tag} 請示 page`);
      expect(
        new Set(desk.map((m) => m.rows.map((r) => r.label).join("|"))),
        `${tag} 請示 page: 相關任務 is the waiting cards' only meta row`,
      ).toEqual(new Set([language === "zh" ? "相關任務" : "Task"]));
      expectBlocks(await personBlocks(page, ".reply-card"), refBlock, `${tag} 請示 page`);
      expect.soft(await idChipLook(page), `${tag} 請示 page id chip`).toBe(idChip);
      const deskButtons = await headIconLooks(page, ".reply-card", "card-head__icon-btn");
      expect(deskButtons.length, `${tag} 請示 page head buttons measured`).toBeGreaterThan(0);
      expect.soft(new Set(deskButtons), `${tag} 請示 page head buttons`).toEqual(new Set([taskButton]));
      await cmp.unmount();

      for (const [name, story, card] of [
        ["secret", <SecretNoteStory key="s" />, '[data-testid="secret-row"]'],
        ["file", <SharedDocsListStory key="f" />, ".lore-row"],
        ["lore", <LoreRowHeadStory key="l" hash="#lore/agent/mira" />, ".lore-row"],
      ] as const) {
        cmp = await mount(story);
        await expect(cmp.locator(".card-meta").first()).toBeVisible();
        expectRowsOnOneColumn(await measure(page, card), ref, gap, `${tag} ${name}`);
        expect.soft(await idChipLook(page), `${tag} ${name} id chip`).toBe(idChip);
        const buttons = await headIconLooks(page, card, "card-head__icon-btn");
        expect(buttons.length, `${tag} ${name} head buttons measured`).toBeGreaterThan(0);
        expect.soft(new Set(buttons), `${tag} ${name} head buttons`).toEqual(new Set([taskButton]));
        if (name === "lore") {
          const statuses = await headIconLooks(page, card, "card-head__status-icon");
          expect(statuses.length, `${tag} lore status icons measured`).toBeGreaterThan(0);
          expect.soft(new Set(statuses), `${tag} lore status icon`).toEqual(new Set([taskStatus]));
        }
        await cmp.unmount();
      }
    });
  }
}

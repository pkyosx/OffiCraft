// The label/value rows of the five card types (task, reply — on the 請示 page
// and inside a task's step —, secret, file, lore) are one style: on every card
// each label starts at the rows' left edge in the task card's colour, opacity
// and size, the values start at the same x on every card of one language (the
// label column is one width, that of the longest label of any card), and a
// one-line value is centred on its label. The copy id chip on each
// card's first line is drawn the same way too, and so are the first line's
// icon buttons and status icon (the task card's size). Measured against the task card's
// own rows and id chip in the same test, at phone and desktop width in zh and en,
// and once with every character 0.5px wider (a wider font must not let the card
// with the longest label grow its own column). jsdom lays nothing out.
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
  labelWidth: number;
  valueX: number;
  labelMid: number;
  valueMid: number;
  valueHeight: number;
  color: string;
  opacity: string;
  fontSize: string;
};
type Meta = { card: string; rows: Row[] };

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
            return {
              label: label.textContent ?? "",
              labelX: lb.left - mb.left,
              labelWidth: text.getBoundingClientRect().width,
              valueX: vb.left - mb.left,
              labelMid: (lb.top + lb.bottom) / 2,
              valueMid: (vb.top + vb.bottom) / 2,
              valueHeight: vb.height,
              color: cs.color,
              opacity: cs.opacity,
              fontSize: cs.fontSize,
            };
          });
        return { card: card?.getAttribute("data-testid") ?? card?.className.split(" ")[0] ?? "?", rows };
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

function expectSameRows(metas: Meta[], ref: Row, gap: number, tag: string, seen: Meta[]) {
  expect(metas.length, `${tag}: some rows measured`).toBeGreaterThan(0);
  seen.push(...metas);
  for (const meta of metas) {
    const column = Math.max(...meta.rows.map((r) => r.labelWidth));
    expect.soft(ref.valueX - gap, `${tag} ${meta.card}: the label column holds its widest label`).toBeGreaterThanOrEqual(column - 0.5);
    for (const r of meta.rows) {
      const what = `${tag} ${meta.card} 「${r.label}」`;
      expect.soft(r.color, `${what}: label colour`).toBe(ref.color);
      expect.soft(r.opacity, `${what}: label opacity`).toBe(ref.opacity);
      expect.soft(r.fontSize, `${what}: label size`).toBe(ref.fontSize);
      expect.soft(Math.abs(r.labelX), `${what}: label at the rows' left edge`).toBeLessThanOrEqual(0.5);
      expect.soft(Math.abs(r.valueX - ref.valueX), `${what}: value at the task card's value x`).toBeLessThanOrEqual(0.5);
      if (r.valueHeight <= 32) {
        expect.soft(Math.abs(r.labelMid - r.valueMid), `${what}: label centred on its value`).toBeLessThanOrEqual(0.5);
      }
    }
  }
}

for (const [width, wider] of [[320, false], [320, true], [390, false], [390, true], [1440, false], [1440, true]] as const) {
  for (const language of ["zh", "en"] as const) {
    test(`width ${width} ${language}${wider ? ", every character 0.5px wider" : ""}: every card's label/value rows and id chip are the task card's`, async ({ mount, page }) => {
      await page.setViewportSize({ width, height: 1400 });
      await page.evaluate((l) => localStorage.setItem("oc.language", l), language);
      if (wider) await page.addStyleTag({ content: "* { letter-spacing: 0.5px !important; }" });
      const tag = `[${width}px ${language}${wider ? " wider" : ""}]`;
      const seen: Meta[] = [];

      let cmp = await mount(<TaskCardReplyCardStory language={language} reassignedFrom="mira" />);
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
      expectSameRows(task, ref, gap, `${tag} task card`, seen);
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
      expectSameRows(desk, ref, gap, `${tag} 請示 page`, seen);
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
        expectSameRows(await measure(page, card), ref, gap, `${tag} ${name}`, seen);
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

      // The column is a fixed em width: the longest label plus room for a
      // wider font. One em more than the widest label is a column sized for
      // some other label.
      const widest = seen.flatMap((m) => m.rows).reduce((a, r) => (r.labelWidth > a.labelWidth ? r : a));
      expect(
        ref.valueX - gap,
        `${tag} the label column is less than an em wider than the widest label any card shows (「${widest.label}」)`,
      ).toBeLessThan(widest.labelWidth + parseFloat(ref.fontSize));
    });
  }
}

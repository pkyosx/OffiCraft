// The expanded task card's 任務描述 and 工作流程 frames, measured by the
// browser's own layout at phone and desktop width: a long description is cut
// to about six lines with a fade and 展開全文, a short one shows whole with no
// toggle, the 任務描述 bar is its icon, title and chevron with no summary, and
// each title bar folds its body away without folding the card. On a phone a
// step whose badges cannot share a line with its title moves them to the next
// line rather than squeezing the title to one character per line.
import { test, expect } from "@playwright/experimental-ct-react";
import { TaskCardSectionsStory, type StoryDescription } from "./stories/TaskCardSectionsStory";
import { loadProductionFonts } from "./productionFonts";

const card = (cmp: any) => cmp.locator(".task-card");

async function mountExpanded(mount: any, page: any, width: number, description: StoryDescription) {
  await page.setViewportSize({ width, height: 900 });
  const cmp = await mount(<TaskCardSectionsStory description={description} />);
  await cmp.locator(".task-card__head").first().click();
  await expect(cmp.locator(".task-card__desc")).toBeVisible();
  await expect(cmp.getByTestId("task-step")).toHaveCount(4);
  return cmp;
}

/** The 任務描述 bar's parts, left to right, and whether it holds one line. */
async function descHeadParts(cmp: any) {
  return cmp.getByTestId("task-desc-section-head").evaluate((el: HTMLElement) => ({
    parts: Array.from(el.children, (c) => c.className),
    text: el.textContent,
    over: el.scrollWidth - el.clientWidth,
  }));
}

async function pageOverflow(page: any) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

for (const width of [390, 1440]) {
  test(`a long description shows about six lines behind 展開全文 and opens to full height @${width}px`, async ({
    mount,
    page,
  }) => {
    const cmp = await mountExpanded(mount, page, width, "long");
    const body = cmp.getByTestId("task-desc-body");
    const toggle = cmp.getByTestId("task-desc-toggle");
    await expect(toggle).toHaveText("展開全文");
    const clamped = await body.evaluate((el: HTMLElement) => ({
      lines: el.clientHeight / (parseFloat(getComputedStyle(el).fontSize) * 1.55),
      hidden: el.scrollHeight - el.clientHeight,
      mask: getComputedStyle(el).maskImage,
    }));
    expect.soft(Math.round(clamped.lines), `[${width}px] clamped description lines`).toBe(6);
    expect.soft(clamped.hidden, `[${width}px] text hidden below the clamp`).toBeGreaterThan(1);
    expect.soft(clamped.mask, `[${width}px] clamped description fades`).not.toBe("none");
    const closedHeight = (await body.boundingBox())!.height;

    await toggle.click();
    await expect(toggle).toHaveText("收起");
    await expect(card(cmp)).toHaveAttribute("aria-expanded", "true");
    const open = await body.evaluate((el: HTMLElement) => ({
      hidden: el.scrollHeight - el.clientHeight,
      mask: getComputedStyle(el).maskImage,
      height: el.clientHeight,
    }));
    expect.soft(open.hidden, `[${width}px] opened description still clipped`).toBeLessThanOrEqual(1);
    expect.soft(open.mask, `[${width}px] opened description faded`).toBe("none");
    expect.soft(open.height, `[${width}px] opened description taller`).toBeGreaterThan(closedHeight + 1);
    expect.soft(await pageOverflow(page), `[${width}px] page horizontal scroll`).toBeLessThanOrEqual(0);
  });

  for (const description of ["long", "paragraph", "joined", "short"] as const) {
    test(`the 任務描述 bar shows only its icon, title and chevron for the ${description} description @${width}px`, async ({
      mount,
      page,
    }) => {
      const cmp = await mountExpanded(mount, page, width, description);
      await expect(cmp.getByTestId("task-desc-section-summary")).toHaveCount(0);
      const head = await descHeadParts(cmp);
      expect.soft(head.parts, `[${width}px] 任務描述 bar parts`).toEqual([
        "task-section__icon",
        "task-section__title",
        "task-section__chevron",
      ]);
      expect.soft(head.text, `[${width}px] 任務描述 bar text`).toBe("任務描述");
      expect.soft(head.over, `[${width}px] 任務描述 bar overflows`).toBeLessThanOrEqual(0);
      if (description === "paragraph" && width === 390) {
        await expect(cmp.getByTestId("task-desc-toggle")).toHaveText("展開全文");
      }
    });
  }

  test(`a short description shows whole with no fade and no toggle @${width}px`, async ({ mount, page }) => {
    const cmp = await mountExpanded(mount, page, width, "short");
    await expect(cmp.getByTestId("task-desc-toggle")).toHaveCount(0);
    const body = await cmp.getByTestId("task-desc-body").evaluate((el: HTMLElement) => ({
      hidden: el.scrollHeight - el.clientHeight,
      mask: getComputedStyle(el).maskImage,
    }));
    expect.soft(body.hidden, `[${width}px] short description clipped`).toBeLessThanOrEqual(1);
    expect.soft(body.mask, `[${width}px] short description faded`).toBe("none");
  });

  test(`each title bar folds its own body and the 工作流程 bar then summarises progress @${width}px`, async ({
    mount,
    page,
  }) => {
    const cmp = await mountExpanded(mount, page, width, "long");
    const wfHead = cmp.getByTestId("task-workflow-section-head");
    await expect(cmp.getByTestId("task-workflow-section-summary")).toHaveText("1/4 完成");

    await wfHead.click();
    await expect(wfHead).toHaveAttribute("aria-expanded", "false");
    await expect(cmp.getByTestId("task-step")).toHaveCount(0);
    await expect(cmp.getByTestId("task-workflow-section-summary")).toHaveText("1/4 完成");
    await expect(card(cmp)).toHaveAttribute("aria-expanded", "true");
    const bar = await wfHead.evaluate((el: HTMLElement) => ({ over: el.scrollWidth - el.clientWidth, h: el.clientHeight }));
    expect.soft(bar.over, `[${width}px] collapsed workflow bar overflows`).toBeLessThanOrEqual(0);

    const descHead = cmp.getByTestId("task-desc-section-head");
    await descHead.click();
    await expect(cmp.locator(".task-card__desc")).toHaveCount(0);
    await expect(cmp.getByTestId("task-desc-section-summary")).toHaveCount(0);
    expect.soft((await descHeadParts(cmp)).text, `[${width}px] folded 任務描述 bar text`).toBe("任務描述");
    await descHead.click();
    await expect(cmp.locator(".task-card__desc")).toBeVisible();
    await wfHead.click();
    await expect(cmp.getByTestId("task-step")).toHaveCount(4);
    expect.soft(await pageOverflow(page), `[${width}px] page horizontal scroll`).toBeLessThanOrEqual(0);
  });
}

for (const width of [390, 1280]) {
  test(`a ready-to-close card shows no notice while collapsed; expanded, it sits at the top of the 工作流程 section, above the steps, and stays under the bar when the section is folded @${width}px`, async ({
    mount,
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 1400 });
    const cmp = await mount(<TaskCardSectionsStory description="short" readyForDone />);
    await expect(cmp.locator(".task-card")).toBeVisible();
    await expect(cmp.getByTestId("task-notices"), `[${width}px] no notice while the card is collapsed`).toHaveCount(0);

    await cmp.locator(".task-card__head").first().click();
    await expect(cmp.getByTestId("task-step")).toHaveCount(4);
    const geo = async () =>
      cmp.getByTestId("task-workflow-section").evaluate((sec: HTMLElement) => {
        const r = (el: Element | null) => (el ? el.getBoundingClientRect().toJSON() : null);
        return {
          section: r(sec)!,
          head: r(sec.querySelector(".task-section__head"))!,
          notice: r(sec.querySelector('[data-testid="task-ready-done"]')),
          firstStep: r(sec.querySelector('[data-testid="task-step"]')),
          headerHasNotice: !!sec.closest(".task-card")!.querySelector('header [data-testid="task-ready-done"]'),
        };
      });
    const open = await geo();
    expect.soft(open.headerHasNotice, `[${width}px] notice left in the card head`).toBe(false);
    expect.soft(open.notice, `[${width}px] notice inside the 工作流程 section`).not.toBeNull();
    expect.soft(open.notice!.top, `[${width}px] notice below the 工作流程 bar`).toBeGreaterThanOrEqual(open.head.bottom);
    expect.soft(open.notice!.bottom, `[${width}px] notice above the first step`).toBeLessThanOrEqual(open.firstStep!.top);
    expect.soft(open.notice!.left, `[${width}px] notice inside the section (left)`).toBeGreaterThan(open.section.left);
    expect.soft(open.notice!.right, `[${width}px] notice inside the section (right)`).toBeLessThan(open.section.right);
    expect.soft(await pageOverflow(page), `[${width}px] page horizontal scroll`).toBeLessThanOrEqual(0);
    await page.screenshot({ path: testInfo.outputPath(`taskcard-ready-done-expanded-${width}-zh.png`), fullPage: true });

    await cmp.getByTestId("task-workflow-section-head").click();
    await expect(cmp.getByTestId("task-step")).toHaveCount(0);
    const folded = await geo();
    expect.soft(folded.notice, `[${width}px] notice kept on a folded section`).not.toBeNull();
    expect.soft(folded.notice!.top, `[${width}px] folded notice below the bar`).toBeGreaterThanOrEqual(folded.head.bottom);
    expect.soft(folded.notice!.bottom, `[${width}px] folded notice inside the section`).toBeLessThan(folded.section.bottom);
  });
}

const FONTS: [string, string][] = [
  ['700 13px "Noto Sans TC"', "示意圖任務卡狀態"],
  ['12px "Schibsted Grotesk"', "4h 59m"],
];

type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };

type TextBox = { text: string; box: Box; over: number };

type StepGeometry = {
  id: string;
  inParallel: boolean;
  group: Box | null;
  above: Box | null;
  step: Box;
  name: Box;
  nameLineHeight: number;
  firstLine: Box;
  firstLineHeight: number;
  pills: { kind: string; text: string; box: Box; over: number }[];
  noStart: TextBox | null;
  badge: Box | null;
  marker: Box;
  replyCard: Box | null;
  rowOverflow: number;
};

/** Every step's box, title, time pills, badge and timeline icon as drawn. */
async function stepGeometry(cmp: any): Promise<{ card: Box; steps: StepGeometry[] }> {
  return cmp.locator(".task-timeline").evaluate((tl: HTMLElement) => {
    const box = (el: Element | null) => (el ? (el.getBoundingClientRect().toJSON() as Box) : null);
    const textBox = (el: Element | null) =>
      el && { text: el.textContent!, box: box(el)!, over: el.scrollWidth - el.clientWidth };
    const card = tl.closest(".task-card")!;
    return {
      card: box(card)!,
      steps: [...tl.querySelectorAll<HTMLElement>('[data-testid="task-step"]')].map((step, i, all) => {
        const name = step.querySelector<HTMLElement>(".task-step__name")!;
        const row = step.closest(".task-parallel__item, .task-timeline__row")!;
        const parallel = step.closest(".task-parallel");
        const firstLine = name;
        const lineHeight = parseFloat(getComputedStyle(firstLine).lineHeight);
        return {
          id: step.dataset.stepId!,
          inParallel: parallel !== null,
          group: box(parallel),
          above: box(i > 0 ? all[i - 1] : null),
          step: box(step)!,
          name: box(name)!,
          nameLineHeight: parseFloat(getComputedStyle(name).lineHeight),
          firstLine: box(firstLine)!,
          firstLineHeight: lineHeight,
          pills: [...step.querySelectorAll<HTMLElement>(".task-step__time")].map((p) => ({
            kind: p.dataset.testid!,
            text: p.textContent!,
            box: box(p)!,
            over: p.scrollWidth - p.clientWidth,
          })),
          noStart: textBox(step.querySelector('[data-testid="step-no-start"]')),
          badge: box(step.querySelector('[data-testid="step-gate"]')),
          marker: box(row.querySelector('[data-testid="step-marker"]'))!,
          replyCard: box(step.querySelector('[data-testid="task-reply-card"]')),
          rowOverflow: step.querySelector(".task-step__row")!.scrollWidth - step.querySelector(".task-step__row")!.clientWidth,
        };
      }),
    };
  });
}

/** The parallel stage's header row and the bracket its items draw beside the spine. */
async function stageGeometry(cmp: any): Promise<{ headerMarkers: number; label: Box; bracket: Box; bracketGap: number }> {
  return cmp.locator(".task-parallel").evaluate((stage: HTMLElement) => {
    const row = stage.closest(".task-timeline__row")!;
    const label = stage.querySelector(".task-parallel__label")!.getBoundingClientRect();
    const items = [...stage.querySelectorAll<HTMLElement>(".task-parallel__item")];
    const piece = (item: HTMLElement) => {
      const cs = getComputedStyle(item, "::before");
      const r = item.getBoundingClientRect();
      const top = r.top + parseFloat(cs.top);
      const left = r.left + parseFloat(cs.left);
      return { top, bottom: top + parseFloat(cs.height), left, right: left + parseFloat(cs.width), visible: cs.content !== "none" && parseFloat(cs.borderRightWidth) > 0 };
    };
    const pieces = items.map(piece).filter((p) => p.visible);
    const labelMid = (label.top + label.bottom) / 2;
    const headerMarkers = [...row.querySelectorAll('[data-testid="step-marker"]')].filter((m) => {
      const r = m.getBoundingClientRect();
      return r.top <= labelMid && r.bottom >= labelMid;
    }).length;
    const bracketGap = Math.max(0, ...pieces.slice(1).map((p, i) => p.top - pieces[i].bottom));
    return {
      headerMarkers,
      bracketGap,
      label: label.toJSON(),
      bracket: pieces.length === 0
        ? { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }
        : {
            top: Math.min(...pieces.map((p) => p.top)),
            bottom: Math.max(...pieces.map((p) => p.bottom)),
            left: Math.min(...pieces.map((p) => p.left)),
            right: Math.max(...pieces.map((p) => p.right)),
            width: 0, height: 0,
          },
    };
  });
}

const overlaps = (a: Box, b: Box) =>
  a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

/** The pills each step of the story draws, left to right; a gap reads "空檔 12m". */
const STEP_PILLS: Record<string, [kind: string, text: string][]> = {
  "s-done": [["step-worked", "7m"]],
  "s-progress": [["step-waited", "12m"], ["step-worked", "2h"]],
  "s-par-1": [["step-waited", "14m"], ["step-worked", "40m"]],
  "s-par-2": [],
  "s-par-3": [],
  "s-gate-pending": [],
  "s-gate-waiting": [["step-waited", "999d"], ["step-worked", "5h"]],
  "s-gate-done": [],
  "s-external": [["step-worked", "3d"]],
  "s-superseded": [["step-waited", "25m"], ["step-worked", "40m"]],
};

/** The steps whose two pills are drawn one under the other, because side by
 * side they would squeeze the title. */
const STACKED: Record<number, string[]> = {
  320: ["s-progress", "s-par-1", "s-gate-waiting", "s-superseded"],
  375: ["s-progress", "s-par-1", "s-gate-waiting", "s-superseded"],
  390: ["s-par-1"],
  1440: [],
};

/** The steps marked done without a recorded start. */
const NO_START_STEPS = ["s-par-3", "s-gate-done"];
const NO_START_WORDS = { zh: "沒有記錄開始時間", en: "Start time not recorded" } as const;

const GAP_WORD = { zh: "空檔", en: "Gap" } as const;

for (const [width, language, wider] of [320, 375, 390, 1440].flatMap((w) =>
  (["zh", "en"] as const).flatMap((l) => [false, true].map((s) => [w, l, s] as const))
)) {
  test(`each step keeps its time pills on the title's first line, its badge on the corner and its own icon on the timeline beside its title line (a parallel stage's steps bracketed together, its header with no icon), and the task's time pill sits on the 步驟 N/M line @${width}px ${language}${wider ? " +0.5px letter-spacing" : ""}`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 1400 });
    await loadProductionFonts(page, FONTS);
    const cmp = await mount(<TaskCardSectionsStory description="short" steps="all" language={language} />);
    if (wider) await page.addStyleTag({ content: "* { letter-spacing: 0.5px !important; }" });
    await cmp.locator(".task-card__head").first().click();
    await expect(cmp.getByTestId("task-step")).toHaveCount(10);
    await expect(cmp.getByTestId("task-reply-card")).toBeVisible();
    // FONTS waits for two faces only; the rest (the English titles' Latin
    // subset among them) start loading at first layout. Measure once they
    // land, or the steps and the bracket below can be read either side of
    // the swap.
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const g = await stepGeometry(cmp);
    const at = `[${width}px ${language}${wider ? " +0.5px" : ""}]`;

    expect(
      Object.fromEntries(g.steps.map((s) => [s.id, s.pills.map((p) => [p.kind, p.text])])),
      `${at} pills on each step`
    ).toEqual(
      Object.fromEntries(
        Object.entries(STEP_PILLS).map(([id, pills]) => [
          id,
          pills.map(([kind, text]) => [kind, kind === "step-waited" ? `${GAP_WORD[language]} ${text}` : text]),
        ])
      )
    );
    expect(
      g.steps.flatMap((s) => (s.noStart ? [[s.id, s.noStart.text]] : [])),
      `${at} steps with no recorded start`
    ).toEqual(NO_START_STEPS.map((id) => [id, NO_START_WORDS[language]]));
    const timed = g.steps.filter((s) => s.pills.length > 0).map((s) => ({ ...s, last: s.pills[s.pills.length - 1].box }));
    const fromRight = timed.map((s) => s.step.right - s.last.right);
    const topLevelPillRight = timed.filter((s) => !s.inParallel).map((s) => s.last.right);
    expect.soft(Math.max(...fromRight) - Math.min(...fromRight), `${at} pill inset from the step's right edge differs`).toBeLessThanOrEqual(0.5);
    expect.soft(Math.max(...topLevelPillRight) - Math.min(...topLevelPillRight), `${at} top-level pills' right edges differ`).toBeLessThanOrEqual(0.5);

    for (const s of g.steps) {
      const id = `${at} ${s.id}`;
      const stacked = STACKED[width].includes(s.id);
      for (const [i, { kind, box: pill, over }] of s.pills.entries()) {
        if (i === 0 || !stacked) {
          const pillMid = (pill.top + pill.bottom) / 2;
          expect.soft(pillMid, `${id} ${kind} pill below the title's first line`).toBeLessThan(s.name.top + s.nameLineHeight);
          expect.soft(pillMid, `${id} ${kind} pill above the title`).toBeGreaterThan(s.name.top);
        }
        if (kind === "step-worked") expect.soft(pill.width, `${id} ${kind} pill width`).toBe(64);
        expect.soft(pill.height, `${id} ${kind} pill height`).toBe(22);
        expect.soft(over, `${id} ${kind} pill content overflows`).toBeLessThanOrEqual(0);
        expect.soft(pill.right, `${id} ${kind} pill outside the step (right)`).toBeLessThanOrEqual(s.step.right);
      }
      if (s.pills.length === 2) {
        const [waited, worked] = s.pills.map((p) => p.box);
        if (stacked) {
          expect.soft(worked.top - waited.bottom, `${id} gap between the stacked pills`).toBeCloseTo(6, 1);
          expect.soft(worked.right, `${id} stacked pills' right edges differ`).toBeCloseTo(waited.right, 1);
        } else {
          expect.soft(worked.left - waited.right, `${id} gap between the pills`).toBeCloseTo(6, 1);
        }
      }
      expect.soft(s.name.width, `${id} title squeezed`).toBeGreaterThanOrEqual(52);
      if (s.noStart) {
        expect.soft(s.noStart.over, `${id} words for no start overflow`).toBeLessThanOrEqual(0);
        expect.soft(s.noStart.box.top, `${id} words for no start off the title's first line`).toBeCloseTo(s.name.top, 0);
        expect.soft(s.noStart.box.right, `${id} words for no start outside the step`).toBeLessThanOrEqual(s.step.right);
        expect.soft(s.badge !== null && overlaps(s.badge, s.noStart.box), `${id} badge over the words for no start`).toBe(false);
      }
      const beside = s.pills[0]?.box ?? s.noStart?.box;
      const titleEnd = beside ? beside.left : s.step.right - 14;
      expect.soft(s.name.right, `${id} title runs under the pills`).toBeLessThanOrEqual(titleEnd + 0.5);
      expect.soft(s.name.left, `${id} title outside the step`).toBeGreaterThanOrEqual(s.step.left);
      expect.soft(titleEnd - s.name.right, `${id} title column stops short of the pills`).toBeLessThanOrEqual(8.5);
      expect.soft(s.rowOverflow, `${id} step header overflows`).toBeLessThanOrEqual(0);

      const markerMid = (s.marker.top + s.marker.bottom) / 2;
      const lineMid = s.firstLine.top + s.firstLineHeight / 2;
      expect.soft(Math.abs(markerMid - lineMid), `${id} timeline icon off the first text line`).toBeLessThanOrEqual(1.5);
      expect.soft(s.marker.right, `${id} timeline icon runs into the box`).toBeLessThanOrEqual((s.group ?? s.step).left);

      if (s.replyCard) {
        expect.soft(s.replyCard.right, `${id} reply card past the step`).toBeLessThanOrEqual(s.step.right);
      }
    }

    const markerLefts = g.steps.map((s) => s.marker.left);
    expect.soft(Math.max(...markerLefts) - Math.min(...markerLefts), `${at} timeline icons not on one line`).toBeLessThanOrEqual(0.5);
    const grouped = g.steps.filter((s) => s.inParallel);
    expect(grouped.map((s) => s.id), `${at} steps in the parallel stage`).toEqual(["s-par-1", "s-par-2", "s-par-3"]);
    const stage = await stageGeometry(cmp);
    expect.soft(stage.headerMarkers, `${at} icons on the stage header row`).toBe(0);
    const firstIcon = grouped[0].marker;
    const lastIcon = grouped[grouped.length - 1].marker;
    expect.soft(stage.bracket.top, `${at} bracket starts below the first grouped icon's top`).toBeLessThanOrEqual(firstIcon.top);
    expect.soft(stage.bracket.bottom, `${at} bracket ends above the last grouped icon's bottom`).toBeGreaterThanOrEqual(lastIcon.bottom);
    expect.soft(stage.bracketGap, `${at} bracket broken between grouped icons`).toBeLessThanOrEqual(0.5);
    expect.soft(stage.bracket.top, `${at} bracket climbs onto the stage header`).toBeGreaterThan(stage.label.bottom);
    expect.soft(stage.bracket.left, `${at} bracket over the icons`).toBeGreaterThanOrEqual(firstIcon.right);
    expect.soft(stage.bracket.right, `${at} bracket inside the stage frame`).toBeLessThanOrEqual(grouped[0].group!.left);

    const gated = g.steps.filter((s) => s.badge);
    expect(gated.map((s) => s.id), `${at} steps with a badge`).toEqual(["s-par-2", "s-gate-pending", "s-gate-waiting", "s-gate-done"]);
    for (const s of gated) {
      const badge = s.badge!;
      const id = `${at} ${s.id}`;
      expect.soft(s.pills.some((p) => overlaps(badge, p.box)), `${id} badge over a pill`).toBe(false);
      expect.soft(badge.right, `${id} badge past the card`).toBeLessThanOrEqual(g.card.right);
      expect.soft(badge.left < s.step.right && badge.right > s.step.right, `${id} badge not on the box's right edge`).toBe(true);
      expect.soft(badge.top < s.step.top && badge.bottom > s.step.top, `${id} badge not on the box's top edge`).toBe(true);
      if (s.above) {
        expect.soft(overlaps(badge, s.above), `${id} badge over the step above`).toBe(false);
      }
      if (s.group) {
        expect.soft(badge.right, `${id} badge past the parallel stage (right)`).toBeLessThanOrEqual(s.group.right);
        expect.soft(badge.top, `${id} badge past the parallel stage (top)`).toBeGreaterThanOrEqual(s.group.top);
      }
    }

    const progress = await cmp.locator(".task-card__progress").evaluate((el: HTMLElement) => {
      const box = (sel: string) => el.querySelector(sel)!.getBoundingClientRect().toJSON() as Box;
      return {
        text: box('[data-testid="task-progress"]'),
        pill: box('[data-testid="task-elapsed"]'),
        card: el.closest(".task-card")!.getBoundingClientRect().toJSON() as Box,
        top: el.getBoundingClientRect().top,
        aboveBottom: el.previousElementSibling!.getBoundingClientRect().bottom,
      };
    });
    expect.soft(progress.top - progress.aboveBottom, `${at} progress bar not set apart from the fields above`).toBeGreaterThanOrEqual(19.5);
    const textMid = (progress.text.top + progress.text.bottom) / 2;
    const pillMid = (progress.pill.top + progress.pill.bottom) / 2;
    expect.soft(Math.abs(textMid - pillMid), `${at} task time pill off the 步驟 N/M line`).toBeLessThanOrEqual(1.5);
    expect.soft(progress.pill.left, `${at} task time pill before the 步驟 N/M text`).toBeGreaterThanOrEqual(progress.text.right);
    expect.soft(progress.pill.right, `${at} task time pill past the card`).toBeLessThanOrEqual(progress.card.right);
    expect.soft(await pageOverflow(page), `${at} page horizontal scroll`).toBeLessThanOrEqual(0);
  });
}

test("the pills' cup and star stand still, the cup in the amber of a waiting state and the star in the muted text colour", async ({ mount, page }) => {
  await page.setViewportSize({ width: 390, height: 1400 });
  const cmp = await mount(<TaskCardSectionsStory description="short" steps="all" />);
  await cmp.locator(".task-card__head").first().click();
  const row = cmp.locator('[data-step-id="s-progress"]');
  const drawn = await row.locator(".task-step__time").evaluateAll((pills: HTMLElement[]) =>
    pills.map((p) => ({
      kind: p.dataset.testid,
      color: getComputedStyle(p).color,
      animations: [...new Set([p, ...p.querySelectorAll("*")].map((el) => getComputedStyle(el).animationName))],
    }))
  );
  expect(drawn).toEqual([
    { kind: "step-waited", color: "rgb(224, 179, 65)", animations: ["none"] },
    { kind: "step-worked", color: await cmp.getByTestId("task-elapsed").evaluate((el: HTMLElement) => getComputedStyle(el).color), animations: ["none"] },
  ]);
});

type SpanGeometry = {
  id: string;
  row: Box;
  name: Box;
  words: Box | null;
  figures: { kind: string; box: Box; over: number }[];
  line: Box | null;
  track: Box | null;
  bar: Box | null;
  gap: Box | null;
  work: Box | null;
};

async function timelineGeometry(cmp: any): Promise<{ body: Box; ticks: { box: Box; over: number }[]; spans: SpanGeometry[] }> {
  return cmp.getByTestId("step-spans").evaluate((el: HTMLElement) => {
    const box = (e: Element | null) => (e ? (e.getBoundingClientRect().toJSON() as Box) : null);
    const find = (row: Element, id: string) => box(row.querySelector(`[data-testid="${id}"]`));
    return {
      body: box(el)!,
      ticks: [...el.querySelectorAll('[data-testid="step-spans-ticks"] > *')].map((t) => ({ box: box(t)!, over: t.scrollWidth - t.clientWidth })),
      spans: [...el.querySelectorAll<HTMLElement>('[data-testid="step-span"]')].map((row) => ({
        id: row.dataset.stepId!,
        row: box(row)!,
        name: box(row.querySelector(".step-spans__name"))!,
        words: find(row, "step-no-start") ?? find(row, "step-span-status"),
        figures: [...row.querySelectorAll<HTMLElement>('[data-testid="step-waited"], [data-testid="step-worked"]')].map((f) => ({
          kind: f.dataset.testid === "step-waited" ? "gap" : "work",
          box: box(f)!,
          over: f.scrollWidth - f.clientWidth,
        })),
        line: find(row, "step-span-line"),
        track: find(row, "step-span-track"),
        bar: find(row, "step-span-bar"),
        gap: find(row, "step-span-gap"),
        work: find(row, "step-span-work"),
      })),
    };
  });
}

const within = (inner: Box, outer: Box) =>
  inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5 && inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;

/** Where each figure of a step is drawn, by its box alone; "?" is none of the places it may be. */
function figurePlaces(s: SpanGeometry): string[] {
  const [first, last] = [s.figures.find((f) => !inPart(s, f)), s.figures[s.figures.length - 1]];
  return s.figures.map((f) => {
    let place = "?";
    if (inPart(s, f)) place = "inside";
    else if (within(f.box, s.track!) && Math.abs(first!.box.left - s.bar!.right - 6) <= 0.5) place = "right";
    else if (within(f.box, s.track!) && Math.abs(s.bar!.left - last.box.right - 6) <= 0.5) place = "left";
    else if (f.box.top >= s.track!.bottom - 0.5 && Math.abs(last.box.right - s.track!.right) <= 0.5) place = "below";
    return `${f.kind} ${place}`;
  });
}

function inPart(s: SpanGeometry, f: SpanGeometry["figures"][number]) {
  const part = f.kind === "gap" ? s.gap : s.work;
  return !!part && within(f.box, part);
}

function expectFiguresReadable(s: SpanGeometry, body: Box, id: string) {
  expect.soft(s.track!.height, `${id} track height`).toBeCloseTo(22, 1);
  const figureBelow = s.figures.some((f) => f.box.top >= s.track!.bottom - 0.5);
  expect.soft(s.line!.height, `${id} height of the bar and what is under it`).toBeCloseTo(figureBelow ? 44 : 22, 1);
  for (const [i, f] of s.figures.entries()) {
    expect.soft(f.over, `${id} ${f.kind} figure's text overflows`).toBeLessThanOrEqual(0);
    expect.soft(f.box.height, `${id} ${f.kind} figure not on one line`).toBeCloseTo(22, 1);
    expect.soft(within(f.box, s.row) && f.box.right <= body.right + 0.5, `${id} ${f.kind} figure outside its row`).toBe(true);
    expect.soft(overlaps(f.box, s.name), `${id} ${f.kind} figure over the name`).toBe(false);
    if (!inPart(s, f)) expect.soft(overlaps(f.box, s.bar!), `${id} ${f.kind} figure half over the bar`).toBe(false);
    if (i > 0 && !inPart(s, f) && !inPart(s, s.figures[i - 1]))
      expect.soft(f.box.left - s.figures[i - 1].box.right, `${id} room between the two figures`).toBeCloseTo(8, 0);
  }
}

/** Hovers every gap figure and checks that its whole sentence is on screen. */
async function expectGapHintsOnScreen(cmp: any, page: any, at: string) {
  const gaps = cmp.getByTestId("step-waited");
  await expect(gaps).toHaveCount(4);
  for (const gap of await gaps.all()) {
    await gap.hover();
    const hint = page.getByRole("tooltip");
    await expect(hint).toHaveText((await gap.getAttribute("aria-label"))!);
    const h = await hint.evaluate((el: HTMLElement) => {
      const { left, right, top, bottom } = el.getBoundingClientRect();
      return { left, top, right: window.innerWidth - right, bottom: window.innerHeight - bottom, over: el.scrollWidth - el.clientWidth };
    });
    expect.soft(Math.min(h.left, h.top, h.right, h.bottom), `${at} gap hint off the screen`).toBeGreaterThanOrEqual(0);
    expect.soft(h.over, `${at} gap hint's text overflows its bubble`).toBeLessThanOrEqual(0);
  }
  await page.mouse.move(0, 0);
}

for (const [width, language, wider] of [320, 390, 1280].flatMap((w) =>
  (["zh", "en"] as const).flatMap((l) => [false, true].map((s) => [w, l, s] as const))
)) {
  const at = `[${width}px ${language}${wider ? " +0.5px" : ""}]`;
  test(`the 清單｜時間軸 tabs sit between the title bar and the steps, and the timeline keeps every name, figure and bar apart and inside the section ${at}`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 1400 });
    await loadProductionFonts(page, FONTS);
    const cmp = await mount(<TaskCardSectionsStory description="short" steps="all" language={language} />);
    if (wider) await page.addStyleTag({ content: "* { letter-spacing: 0.5px !important; }" });
    await cmp.locator(".task-card__head").first().click();
    await expect(cmp.getByTestId("task-step")).toHaveCount(10);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));

    const expectTabsInPlace = async (view: string, content: string) => {
      const g = await cmp.getByTestId("task-workflow-section").evaluate((sec: HTMLElement, content: string) => {
        const box = (sel: string) => sec.querySelector(sel)!.getBoundingClientRect().toJSON() as Box;
        const summary = sec.querySelector<HTMLElement>(".task-section__summary")!;
        return {
          head: box(".task-section__head"),
          body: box(".task-card__workflow"),
          tabs: box('[data-testid="workflow-view"]'),
          options: [box('[data-testid="workflow-view-opt-list"]'), box('[data-testid="workflow-view-opt-timeline"]')],
          underlines: ["list", "timeline"].map((v) => getComputedStyle(sec.querySelector(`[data-testid="workflow-view-opt-${v}"]`)!).borderBottom),
          content: box(content),
          summaryCut: summary.scrollWidth - summary.clientWidth,
        };
      }, content);
      expect.soft(g.tabs.top, `${at} ${view}: tabs over the title bar`).toBeGreaterThanOrEqual(g.head.bottom);
      expect.soft(g.content.top, `${at} ${view}: steps over the tabs`).toBeGreaterThanOrEqual(g.tabs.bottom);
      expect.soft(g.tabs.left, `${at} ${view}: tabs not at the steps' left edge`).toBeCloseTo(g.body.left, 0);
      expect.soft(overlaps(g.options[0], g.options[1]), `${at} ${view}: the two tabs overlap`).toBe(false);
      expect.soft(g.options[1].right, `${at} ${view}: tabs past the section`).toBeLessThanOrEqual(g.body.right);
      expect.soft(g.options[0].height, `${at} ${view}: a tab's words on two lines`).toBeCloseTo(g.options[1].height, 0);
      expect.soft(g.options[0].height, `${at} ${view}: a tab's words on two lines`).toBeLessThan(36);
      expect.soft(g.summaryCut, `${at} ${view}: progress summary cut short`).toBeLessThanOrEqual(0);
      const [accent, none] = ["2px solid rgb(111, 214, 176)", "2px solid rgba(0, 0, 0, 0)"];
      expect.soft(g.underlines, `${at} ${view}: underline not under the chosen tab only`).toEqual(view === "list" ? [accent, none] : [none, accent]);
    };
    await expectTabsInPlace("list", '[data-testid="task-step"]');

    await expectGapHintsOnScreen(cmp, page, `${at} list`);
    await cmp.getByTestId("workflow-view-opt-timeline").click();
    await expect(cmp.getByTestId("step-span")).toHaveCount(10);
    await expectTabsInPlace("timeline", ".step-spans");
    await expectGapHintsOnScreen(cmp, page, `${at} timeline`);
    const g = await timelineGeometry(cmp);
    for (const [i, tick] of g.ticks.entries()) {
      expect.soft(tick.over, `${at} axis label ${i} overflows`).toBeLessThanOrEqual(0);
      if (i > 0) expect.soft(overlaps(tick.box, g.ticks[i - 1].box), `${at} axis labels ${i - 1} and ${i} overlap`).toBe(false);
    }
    for (const s of g.spans) {
      const id = `${at} ${s.id}`;
      expect.soft(s.name.width, `${id} name squeezed`).toBeGreaterThanOrEqual(52);
      expect.soft(s.words === null, `${id} words in place of a bar`).toBe(s.bar !== null);
      if (s.words) {
        expect.soft(s.words.left, `${id} words over the name`).toBeGreaterThanOrEqual(s.name.right);
        expect.soft(s.words.top, `${id} words off the name's first line`).toBeCloseTo(s.name.top, 0);
        expect.soft(s.words.right, `${id} words past the section`).toBeLessThanOrEqual(g.body.right + 0.5);
      }
      if (!s.track || !s.bar) continue;
      expectFiguresReadable(s, g.body, id);
      expect.soft(figurePlaces(s).join(), `${id} a figure in none of its places`).not.toContain("?");
      expect.soft(s.track.width, `${id} track not full width`).toBeCloseTo(g.body.width, 0);
      expect.soft(s.track.top, `${id} track over the name`).toBeGreaterThanOrEqual(s.name.bottom);
      for (const part of [s.gap, s.work]) {
        if (!part) continue;
        expect.soft(part.width, `${id} part too short to see`).toBeGreaterThanOrEqual(3.99);
        expect.soft(part.left, `${id} part past the track (left)`).toBeGreaterThanOrEqual(s.track.left - 0.01);
        expect.soft(part.right, `${id} part past the track (right)`).toBeLessThanOrEqual(s.track.right + 0.01);
      }
      if (s.gap && s.work) expect.soft(s.work.left, `${id} work not right after the gap`).toBeCloseTo(s.gap.right, 1);
    }
    expect(g.spans.filter((s) => !s.bar).map((s) => s.id), `${at} steps with no bar`).toEqual(["s-par-2", "s-par-3", "s-gate-pending", "s-gate-done"]);
    expect.soft(await pageOverflow(page), `${at} page horizontal scroll`).toBeLessThanOrEqual(0);

    await cmp.getByTestId("workflow-view-opt-list").click();
    await expect(cmp.getByTestId("task-step")).toHaveCount(10);
    await expect(card(cmp)).toHaveAttribute("aria-expanded", "true");
    await cmp.locator(".task-section__title").last().click();
    await expect(cmp.getByTestId("workflow-view")).toHaveCount(0);
  });
}

const PLACES_ON_PHONE: Record<string, string[]> = {
  "both-fit": ["gap inside", "work inside"],
  "work-fits": ["work inside"],
  "short-at-start": ["gap right", "work right"],
  "short-at-end": ["gap left", "work left"],
  "work-short": ["gap inside", "work right"],
  "work-short-at-end": ["gap inside", "work left"],
  "gap-short-no-room-beside": ["gap below", "work below"],
  "work-short-no-room-beside": ["gap inside", "work below"],
  running: ["gap inside", "work inside"],
  "on-owner": ["gap inside", "work inside"],
  "on-external": ["gap inside", "work inside"],
  replaced: ["gap inside", "work inside"],
  "back-to-pending": ["gap inside", "work inside"],
};
const PLACES: Record<number, Record<string, string[]>> = {
  320: PLACES_ON_PHONE,
  390: PLACES_ON_PHONE,
  1280: { ...PLACES_ON_PHONE, "gap-short-no-room-beside": ["gap inside", "work inside"] },
};

async function expectPlaces(cmp: any, page: any, width: number, at: string) {
  const places = async () => {
    const g = await timelineGeometry(cmp);
    return Object.fromEntries(g.spans.map((s) => [s.id, figurePlaces(s)]));
  };
  await expect.poll(places, { message: `${at} where each figure is drawn` }).toEqual(PLACES[width]);
  const g = await timelineGeometry(cmp);
  for (const s of g.spans) expectFiguresReadable(s, g.body, `${at} ${s.id}`);
  expect.soft(await pageOverflow(page), `${at} page horizontal scroll`).toBeLessThanOrEqual(0);
}

async function openPlacements(mount: any, page: any, width: number, language: "zh" | "en", wider = false) {
  await page.setViewportSize({ width, height: 1800 });
  await loadProductionFonts(page, FONTS);
  const cmp = await mount(<TaskCardSectionsStory description="short" steps="placements" language={language} />);
  if (wider) await page.addStyleTag({ content: "* { letter-spacing: 0.5px !important; }" });
  await cmp.locator(".task-card__head").first().click();
  await cmp.getByTestId("workflow-view-opt-timeline").click();
  await expect(cmp.getByTestId("step-span")).toHaveCount(13);
  return cmp;
}

for (const [width, language, wider] of [320, 390, 1280].flatMap((w) =>
  (["zh", "en"] as const).flatMap((l) => [false, true].map((s) => [w, l, s] as const))
)) {
  const at = `[${width}px ${language}${wider ? " +0.5px" : ""}]`;
  test(`a bar's figures are written in it, or next to it when they do not fit, or under it when neither side has room ${at}`, async ({ mount, page }) => {
    const cmp = await openPlacements(mount, page, width, language, wider);
    await expectPlaces(cmp, page, width, at);
  });
}

test("a bar's figures move when the window is resized and when the clock moves the bar", async ({ mount, page }) => {
  const cmp = await openPlacements(mount, page, 1280, "zh");
  await expectPlaces(cmp, page, 1280, "[at 1280px]");
  await page.setViewportSize({ width: 320, height: 1800 });
  await expectPlaces(cmp, page, 320, "[1280px to 320px]");
  // Between two phone widths nothing re-renders the card.
  await page.setViewportSize({ width: 390, height: 1800 });
  await expectPlaces(cmp, page, 390, "[320px to 390px]");
  await page.setViewportSize({ width: 1280, height: 1800 });
  await expectPlaces(cmp, page, 1280, "[back to 1280px]");

  await cmp.update(<TaskCardSectionsStory description="short" steps="placements" hoursLater={150} />);
  const places = async () => {
    const s = (await timelineGeometry(cmp)).spans.find((x) => x.id === "short-at-start")!;
    return [Math.round(((s.bar!.left - s.track!.left) / s.track!.width) * 100), ...figurePlaces(s)];
  };
  await expect.poll(places, "hour 5 is 2% of 250 hours").toEqual([2, "gap right", "work right"]);
});

/** Makes every figure on the timeline wider without a re-render, as a font that arrives late does. */
const widenFigures = (page: any) =>
  page.addStyleTag({ content: ".step-spans__figure { letter-spacing: 0.5px !important; }" });

test("a bar's figures are placed again when their own size changes without a re-render", async ({ mount, page }) => {
  const cmp = await openPlacements(mount, page, 390, "zh");
  await expectPlaces(cmp, page, 390, "[before]");
  const figureWidth = async () => (await timelineGeometry(cmp)).spans.find((s) => s.id === "short-at-end")!.figures[0].box.width;
  const before = await figureWidth();
  await widenFigures(page);
  expect(await figureWidth(), "precondition: the figure got wider").toBeGreaterThan(before + 1);
  await expectPlaces(cmp, page, 390, "[wider figures]");
});

for (const cause of ["the clock moves on", "the figures change size without a re-render"]) {
  test(`a page scrolled to its end stays there when ${cause}`, async ({ mount, page }) => {
    const cmp = await openPlacements(mount, page, 390, "zh");
    await page.setViewportSize({ width: 390, height: 500 });
    await expectPlaces(cmp, page, 390, "[390x500]");
    /** The scroll position of the box the timeline scrolls in, after two frames. */
    const scroll = (toEnd: boolean) =>
      cmp.getByTestId("step-spans").evaluate(async (el: HTMLElement, toEnd: boolean) => {
        let box = el.parentElement!;
        while (box.parentElement && !(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement;
        if (toEnd) box.scrollTop = box.scrollHeight;
        for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
        return { top: box.scrollTop, left: box.scrollHeight - box.clientHeight - box.scrollTop };
      }, toEnd);
    const end = await scroll(true);
    expect(end.top, "precondition: the page scrolls").toBeGreaterThan(100);
    expect(end.left, "precondition: scrolled to the end").toBeLessThan(1);
    if (cause === "the clock moves on") {
      await cmp.update(<TaskCardSectionsStory description="short" steps="placements" hoursLater={1 / 3600} />);
    } else {
      await widenFigures(page);
    }
    expect((await scroll(false)).top).toBe(end.top);
  });
}

test("each figure explains itself on hover and on a tap wherever it is drawn, and keeps the card open", async ({ mount, page }) => {
  const cmp = await openPlacements(mount, page, 390, "en");
  for (const [id, gap, work] of [
    ["both-fit", "No step was in progress for 1 day 21 hours before this one started", "Worked 1 day 21 hours"],
    ["short-at-start", "No step was in progress for 1 hour before this one started", "Worked 1 hour"],
    ["gap-short-no-room-beside", "No step was in progress for 14 hours before this one started", "Worked 2 days 22 hours"],
  ]) {
    const row = cmp.locator(`[data-testid="step-span"][data-step-id="${id}"]`);
    for (const name of [gap, work]) {
      const figure = row.getByRole("img", { name, exact: true });
      await figure.hover();
      await expect(page.getByRole("tooltip")).toHaveText(name);
      await page.mouse.move(0, 0);
      await expect(page.getByRole("tooltip")).toHaveCount(0);
      await figure.click();
      await expect(page.getByRole("tooltip")).toHaveText(name);
      await figure.click();
      await page.mouse.move(0, 0);
    }
  }
  await expect(card(cmp)).toHaveAttribute("aria-expanded", "true");
});

test("a tab switches the view from just outside its words, and a click on the rest of the tabs' line keeps the card open", async ({ mount, page }) => {
  await page.setViewportSize({ width: 390, height: 1400 });
  const cmp = await mount(<TaskCardSectionsStory description="short" steps="day" />);
  await cmp.locator(".task-card__head").first().click();
  for (const [opt, rows] of [["timeline", "step-span"], ["list", "task-step"]] as const) {
    const b = (await cmp.getByTestId(`workflow-view-opt-${opt}`).boundingBox())!;
    await page.mouse.click(b.x + b.width + 7, b.y - 6);
    await expect(cmp.getByTestId(rows)).toHaveCount(7);
    const line = (await cmp.getByTestId("workflow-view").boundingBox())!;
    await page.mouse.click(line.x + line.width - 10, line.y + line.height / 2);
    await expect(card(cmp)).toHaveAttribute("aria-expanded", "true");
    await expect(cmp.getByTestId(rows)).toHaveCount(7);
  }
});

test("a click on a step's bar, or on the track beside it, keeps the card open on the timeline", async ({ mount, page }) => {
  await page.setViewportSize({ width: 390, height: 1400 });
  const cmp = await mount(<TaskCardSectionsStory description="short" steps="day" />);
  await cmp.locator(".task-card__head").first().click();
  await cmp.getByTestId("workflow-view-opt-timeline").click();
  const running = cmp.getByTestId("step-span").nth(5);
  for (const target of [
    running.getByTestId("step-span-gap"),
    running.getByTestId("step-span-work"),
    running.getByTestId("step-span-track"),
  ]) {
    await target.click({ position: { x: 3, y: 4 } });
    await expect(card(cmp)).toHaveAttribute("aria-expanded", "true");
    await expect(cmp.getByTestId("step-span")).toHaveCount(7);
  }
});

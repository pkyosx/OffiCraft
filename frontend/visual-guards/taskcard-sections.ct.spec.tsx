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
  shield: Box | null;
  marker: Box;
  replyCard: Box | null;
  rowOverflow: number;
};

/** Every step's box, title, time pills, shield and timeline icon as drawn. */
async function stepGeometry(cmp: any): Promise<{ card: Box; steps: StepGeometry[] }> {
  return cmp.locator(".task-timeline").evaluate((tl: HTMLElement) => {
    const box = (el: Element | null) => (el ? (el.getBoundingClientRect().toJSON() as Box) : null);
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
          shield: box(step.querySelector('[data-testid="step-gate"]')),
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

/** The pills each step of the story draws, left to right. */
const STEP_PILLS: Record<string, [kind: string, text: string][]> = {
  "s-done": [["step-worked", "7m"]],
  "s-progress": [["step-waited", "12m"], ["step-worked", "2h"]],
  "s-par-1": [["step-waited", "14m"], ["step-worked", "40m"]],
  "s-par-2": [],
  "s-gate-pending": [],
  "s-gate-waiting": [["step-waited", "23h"], ["step-worked", "5h"]],
  "s-gate-done": [["step-waited", "999d"]],
  "s-external": [["step-worked", "3d"]],
  "s-superseded": [["step-waited", "25m"], ["step-worked", "40m"]],
};

/** The steps whose two pills are drawn one under the other, because side by
 * side they would squeeze the title. */
const STACKED: Record<number, string[]> = {
  320: ["s-progress", "s-par-1", "s-gate-waiting", "s-superseded"],
  375: ["s-par-1"],
  390: [],
  1440: [],
};

for (const [width, language, wider] of [320, 375, 390, 1440].flatMap((w) =>
  (["zh", "en"] as const).flatMap((l) => [false, true].map((s) => [w, l, s] as const))
)) {
  test(`each step keeps its time pills on the title's first line, its shield on the corner and its own icon on the timeline beside its title line (a parallel stage's steps bracketed together, its header with no icon), and the task's time pill sits on the 步驟 N/M line @${width}px ${language}${wider ? " +0.5px letter-spacing" : ""}`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 1400 });
    await loadProductionFonts(page, FONTS);
    const cmp = await mount(<TaskCardSectionsStory description="short" steps="all" language={language} />);
    if (wider) await page.addStyleTag({ content: "* { letter-spacing: 0.5px !important; }" });
    await cmp.locator(".task-card__head").first().click();
    await expect(cmp.getByTestId("task-step")).toHaveCount(9);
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
    ).toEqual(STEP_PILLS);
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
        expect.soft(pill.width, `${id} ${kind} pill width`).toBe(64);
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
      const titleEnd = s.pills.length > 0 ? s.pills[0].box.left : s.step.right - 14;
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
    expect(grouped.map((s) => s.id), `${at} steps in the parallel stage`).toEqual(["s-par-1", "s-par-2"]);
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

    const gated = g.steps.filter((s) => s.shield);
    expect(gated.map((s) => s.id), `${at} steps with a shield`).toEqual(["s-par-2", "s-gate-pending", "s-gate-waiting", "s-gate-done"]);
    for (const s of gated) {
      const shield = s.shield!;
      const id = `${at} ${s.id}`;
      expect.soft(s.pills.some((p) => overlaps(shield, p.box)), `${id} shield over a pill`).toBe(false);
      expect.soft(shield.right, `${id} shield past the card`).toBeLessThanOrEqual(g.card.right);
      expect.soft(shield.left < s.step.right && shield.right > s.step.right, `${id} shield not on the box's right edge`).toBe(true);
      expect.soft(shield.top < s.step.top && shield.bottom > s.step.top, `${id} shield not on the box's top edge`).toBe(true);
      if (s.above) {
        expect.soft(overlaps(shield, s.above), `${id} shield over the step above`).toBe(false);
      }
      if (s.group) {
        expect.soft(shield.right, `${id} shield past the parallel stage (right)`).toBeLessThanOrEqual(s.group.right);
        expect.soft(shield.top, `${id} shield past the parallel stage (top)`).toBeGreaterThanOrEqual(s.group.top);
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

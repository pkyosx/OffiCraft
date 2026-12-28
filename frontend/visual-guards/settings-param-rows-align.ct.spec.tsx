// 設定 home: the grouped entries fit the page. 設定 › 一般設定／進階設定／安全性設定: every
// knob row's control starts at one x on the page.
// On a phone (≤560px) the title has its own line above the control, at the
// 建議回覆 rows' left edge, so a 「[n] [unit] before」 control can no longer
// squeeze it to one word per line; wider, the controls share one column and the
// number inputs line up at one width. Relative measurements only, and once with
// every character 0.5px wider (CI fonts are wider than local).
import { test, expect } from "@playwright/experimental-ct-react";
import { SettingsSuggestedRepliesStory } from "./stories/SettingsSuggestedRepliesStory";

type Box = { left: number; right: number; top: number; bottom: number; width: number };

for (const [width, wider] of [[320, false], [390, false], [390, true], [768, false], [1440, false], [1440, true]] as const) {
  for (const language of ["zh", "en"] as const) {
    test(`設定 home @${width}px ${language}${wider ? ", every character 0.5px wider" : ""}: five group headings, every entry inside the page, nothing overflows`, async ({ mount, page }) => {
      await page.setViewportSize({ width, height: 1400 });
      await page.evaluate((l) => localStorage.setItem("oc.language", l), language);
      if (wider) await page.addStyleTag({ content: "* { letter-spacing: 0.5px !important; }" });
      const cmp = await mount(<SettingsSuggestedRepliesStory />);
      await cmp.getByTestId("seed").click();
      await expect(page.getByTestId("settings-guide-entry")).toBeVisible();
      const m = await page.evaluate(() => {
        const surface = document.querySelector(".settings")!;
        const s = surface.getBoundingClientRect();
        const outside = [...surface.querySelectorAll(".set-group-label, .set-entry")]
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.left < s.left - 0.5 || r.right > s.right + 0.5;
          })
          .map((el) => el.textContent);
        return {
          groups: surface.querySelectorAll(".set-group-label").length,
          outside,
          surfaceOverflow: surface.scrollWidth - surface.clientWidth,
          pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      const tag = `[設定 home ${width}px ${language}${wider ? " wider" : ""}]`;
      expect(m.groups, `${tag} group headings`).toBe(5);
      expect(m.outside, `${tag} past the page edge`).toEqual([]);
      expect(m.surfaceOverflow, `${tag} settings surface scrolls sideways`).toBeLessThanOrEqual(0);
      expect(m.pageOverflow, `${tag} page scrolls sideways`).toBeLessThanOrEqual(0);
    });

    for (const entry of ["settings-params-entry", "settings-advanced-entry", "settings-security-entry"] as const) {
      const pageName = { "settings-params-entry": "一般設定", "settings-advanced-entry": "進階設定", "settings-security-entry": "安全性設定" }[entry];
      test(`${pageName} @${width}px ${language}${wider ? ", every character 0.5px wider" : ""}: every knob row's control starts at one x, ${width <= 560 ? "under a title with the row's width" : "number inputs lined up at one width"}, nothing overflows`, async ({ mount, page }) => {
        await page.setViewportSize({ width, height: 1400 });
        await page.evaluate((l) => localStorage.setItem("oc.language", l), language);
        if (wider) await page.addStyleTag({ content: "* { letter-spacing: 0.5px !important; }" });
        const cmp = await mount(<SettingsSuggestedRepliesStory developerMode={entry === "settings-security-entry"} />);
        await cmp.getByTestId("seed").click();
        await cmp.getByTestId(entry).click();
        if (entry === "settings-security-entry") await expect(page.getByTestId("set-signing-keys")).toBeVisible();
        await expect(page.getByTestId("param-card-knobs")).toBeVisible();
        const m = await page.getByTestId("param-card-knobs").evaluate((card) => {
          const b = (el: Element): Box => {
            const r = el.getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width };
          };
          const rows = [...card.querySelectorAll(":scope > .param-row:not(.param-row--stacked)")].map((row) => {
            const cs = getComputedStyle(row);
            const inner = b(row);
            inner.left += parseFloat(cs.paddingLeft);
            inner.right -= parseFloat(cs.paddingRight);
            inner.width = inner.right - inner.left;
            const name = row.querySelector(".param-row__name")!;
            const range = document.createRange();
            range.selectNodeContents(name);
            const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
            return {
              name: name.textContent ?? "",
              row: inner,
              body: b(row.querySelector(".param-row__body")!),
              nameLines: lines,
              control: b(row.lastElementChild!),
              parts: [...row.lastElementChild!.querySelectorAll("input, select, button, span")].map(b),
              input: row.querySelector(".param-input") ? b(row.querySelector(".param-input")!) : null,
            };
          });
          const stackedInput = card.querySelector(".param-row--stacked .sugg-edit__input");
          return {
            rows,
            stackedInputLeft: stackedInput ? b(stackedInput).left : null,
            cardOverflow: card.scrollWidth - card.clientWidth,
            surfaceOverflow: document.querySelector(".settings")!.scrollWidth - document.querySelector(".settings")!.clientWidth,
            pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        });
        const tag = `[${pageName} ${width}px ${language}${wider ? " wider" : ""}]`;
        expect(m.rows.length, `${tag} knob rows`).toBeGreaterThan(0);
        expect(m.cardOverflow, `${tag} card overflows`).toBeLessThanOrEqual(0);
        expect(m.surfaceOverflow, `${tag} settings surface scrolls sideways`).toBeLessThanOrEqual(0);
        expect(m.pageOverflow, `${tag} page scrolls sideways`).toBeLessThanOrEqual(0);
        const x0 = m.rows[0].control.left;
        for (const r of m.rows) {
          const what = `${tag} 「${r.name}」`;
          expect.soft(Math.abs(r.control.left - x0), `${what}: control starts at the page's control x`).toBeLessThanOrEqual(1);
          for (const p of r.parts) expect.soft(p.right, `${what}: control part past the row`).toBeLessThanOrEqual(r.row.right + 0.5);
          if (width <= 560) {
            expect.soft(r.body.width, `${what}: title as wide as the row`).toBeGreaterThanOrEqual(r.row.width - 1);
            expect.soft(r.control.top, `${what}: control under the title`).toBeGreaterThanOrEqual(r.body.bottom - 0.5);
            expect.soft(Math.abs(r.control.left - r.row.left), `${what}: control at the row's left edge`).toBeLessThanOrEqual(1);
          } else {
            expect.soft(r.body.right, `${what}: title left of the controls`).toBeLessThanOrEqual(r.control.left);
            expect.soft(r.body.width, `${what}: title keeps at least half the row`).toBeGreaterThanOrEqual(r.row.width * 0.5);
          }
          expect.soft(r.nameLines, `${what}: title lines`).toBeLessThanOrEqual(width <= 560 ? 2 : 3);
        }
        if (width <= 560 && m.stackedInputLeft !== null)
          expect.soft(Math.abs(x0 - m.stackedInputLeft), `${tag} controls start where the 建議回覆 inputs do`).toBeLessThanOrEqual(1);
        const inputs = m.rows.flatMap((r) => (r.input ? [r.input] : []));
        for (const i of inputs) {
          expect.soft(Math.abs(i.left - inputs[0].left), `${tag} number inputs share one x`).toBeLessThanOrEqual(1);
          expect.soft(Math.abs(i.width - inputs[0].width), `${tag} number inputs share one width`).toBeLessThanOrEqual(0.5);
        }
      });
    }
  }
}

for (const engine of ["", " @webkit"]) {
  test(`一般設定: a native menu is as tall as the number inputs around it${engine}`, async ({ mount, page }) => {
    await page.setViewportSize({ width: 1440, height: 1400 });
    const cmp = await mount(<SettingsSuggestedRepliesStory />);
    await cmp.getByTestId("seed").click();
    await cmp.getByTestId("settings-params-entry").click();
    const heights = (selector: string) =>
      page.locator(selector).evaluateAll((els) => [...new Set(els.map((el) => el.getBoundingClientRect().height))]);
    await expect(page.locator(".param-select").first()).toBeVisible();
    expect(await heights(".param-select")).toEqual([34]);
    expect(await heights(".param-input")).toEqual([34]);
  });
}

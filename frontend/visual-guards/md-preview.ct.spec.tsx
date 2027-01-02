// T-a1c4 .md preview overlay — real-browser layout the jsdom suite can't see:
// the centered modal panel lays out inside the viewport, the markdown BODY
// renders (a real heading box, proving Markdown.tsx ran — not the raw-source
// tab), and the 下載 action sits in the header as a separate affordance.
//
// T-76cd — the three narrow-width guards below. owner opened a long .md on an
// iPhone and got a panel whose title was cut in half at the top, whose bottom
// stopped mid-paragraph, and which would not scroll at all.
//
// 🔴 WHAT THESE GUARDS ARE AND ARE NOT. A desktop Chromium at 390px wide is NOT
// an iPhone: on iOS a `position: fixed; inset: 0` box resolves against the LARGE
// viewport (the one with the URL bar retracted), so it can be taller than what
// is on screen — and headless Chromium has no such split (measured on the real
// running app under WebKit/iPhone-13 emulation: innerHeight === visualViewport
// .height === 664, panel 32..632, body scrollHeight 36276 / clientHeight 545 and
// scrollable to the last line ⇒ THE REPORT DOES NOT REPRODUCE HERE). So these
// are REGRESSION guards for the fix, not a reproduction of the report. Their
// discriminating power comes from mutants, recorded per test below.
//
// Every assertion measures GEOMETRY (rects, computed style) — never "is the
// class attached". A stylesheet that carries the class names and lays out wrong
// passes a class-name assertion and fails these.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/experimental-ct-react";
import type { Page } from "@playwright/test";
import {
  MarkdownPreviewStory,
  MarkdownPreviewLongStory,
  MarkdownPreviewCommentsStory,
  MarkdownPreviewImageCommentsStory,
  PlainTextCommentsStory,
  JsonCommentsStory,
  HtmlCommentsStory,
} from "./stories/MarkdownPreviewStory";

/** The phone width owner reads the cockpit at (iPhone 13 CSS pixels). */
const NARROW = { width: 390, height: 664 };
/** The control: a desktop viewport whose behaviour must not move at all. */
const WIDE = { width: 1280, height: 800 };

/** T-6c26 (originally T-415b): wait for the panel's geometry to STOP changing
 * before measuring it.
 *
 * 🔴 MEASURED, not guessed. Sampling the panel every 20 ms straight after mount
 * gives, on the very first sample:
 *     {"top":302.375,"bottom":497.625,"h":195.25}   →  {"top":32,"bottom":768,"h":736}
 * The overlay is `align-items: safe center`, so a panel that has not yet grown
 * to its `max-height` is CENTRED — which puts `top` at 302 instead of 32. Both
 * `toBeVisible()` and `document.fonts.status === "loaded"` are already true at
 * that point, so neither of the waits this file used to do excludes it. On a
 * loaded runner that window stretches, and the read lands inside it.
 *
 * This is a wait, not a tolerance: the settled values are EXACT, and asserting
 * them exactly is what makes the guard able to catch a one-pixel layout shift.
 * A tolerance wide enough to swallow the 270 px transient would swallow the
 * regression too. */
async function settleLayout(page: Page) {
  let prev = "";
  for (let i = 0; i < 60; i++) {
    const now = await page.evaluate(() => {
      const el = document.querySelector(".md-preview__panel");
      if (!el) return "";
      const r = el.getBoundingClientRect();
      return `${r.top}|${r.bottom}|${r.height}|${r.left}|${r.right}`;
    });
    if (now !== "" && now === prev) return;
    prev = now;
    await page.waitForTimeout(25);
  }
}

test("desktop 1024: overlay panel lays out with a rendered markdown body", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 800 });
  // The overlay portals to `document.body`, so it is NOT under the mount root:
  // every reach for it goes through `page` (T-76cd).
  await mount(<MarkdownPreviewStory />);

  const panel = page.locator(".md-preview__panel");
  await expect(panel).toBeVisible();
  const box = await panel.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.height).toBeGreaterThan(80);
  // Panel stays within the viewport (max-width min(1400, 100%)).
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(1024 + 1);

  // The markdown BODY rendered as real elements (heading present) — the whole
  // point of the in-cockpit preview vs the browser's raw-source tab.
  await expect(
    page.getByRole("heading", { name: "產物顯示架構設計" }),
  ).toBeVisible();

  // Preview and download are two actions: the header keeps a 下載 link.
  const dl = page.locator("a.md-preview__download");
  await expect(dl).toBeVisible();
});

// DoD ① — at phone width the whole panel lands inside the visible area, and the
// close button with it: an overlay you cannot dismiss is worse than one you
// cannot read. Measured against the visual viewport, not against a class list.
//
// 🔴 EVERY TALLY BELOW IS "x failed / y passed" OUT OF THE 4 TESTS IN THIS FILE,
// under exactly this command — the denominator is part of the measurement and an
// earlier version of this file omitted it:
//     npx playwright test -c playwright-ct.config.ts visual-guards/md-preview.ct.spec.tsx
// (Passing the bare string `md-preview.ct.spec.tsx` instead is a SUBSTRING match
// and also picks up chat-md-preview and reply-card-md-preview: 16 tests, 2
// skipped, so a green run reads "14 passed". Those were the numbers an earlier
// revision quoted with no command attached, which is why they matched nothing.)
//
// MUTANTS, and the exact declaration each one needs — this matters, see M-B0:
//   · `.md-preview__panel { max-height: none }` (the shape the prior round's
//     35%-confidence hypothesis predicts) ⇒ 3 failed / 1 passed. Within THIS
//     test the line that reddens is `panel.bottom <= vh`, and `panel.top >= 0`
//     PASSES — because the shipped stylesheet is `align-items: safe center`, so
//     an overflowing panel keeps its top edge instead of spilling equally off
//     both ends. That is positive evidence `safe center` does its job; do not
//     "correct" this note back to "reddens on the negative panel top", which is
//     what the world looked like BEFORE `safe center` and was never measured.
//   · `@media(max-width:600px){ .md-preview__close{ position: relative;
//     left: 100vw } }` ⇒ 1 failed / 3 passed — this test alone, on
//     `close.right <= vw`. The sibling `{ position: relative; top: -9999px }`
//     also reddens it alone.
//   · M-B0, the near-miss worth writing down: the same rule WITHOUT
//     `position: relative` — bare `{ left: 100vw }` — is completely INERT,
//     because `.md-preview__close` is `position: static` and `left` does not
//     apply to it. Measured: 4 passed. A mutant that changes no geometry proves
//     nothing about a geometry assertion, and it looks exactly like a guard with
//     no discriminating power. Always name the declaration, not the intent.
test("narrow 390: the whole preview panel, close button included, is inside the visible area", async ({
  mount,
  page,
}) => {
  await page.setViewportSize(NARROW);
  // The overlay portals to `document.body`, so it is NOT under the mount root:
  // every reach for it goes through `page` (T-76cd).
  await mount(<MarkdownPreviewLongStory />);
  const panel = page.locator(".md-preview__panel");
  await expect(panel).toBeVisible();
  await expect(page.locator(".md-preview__md")).toBeVisible();
  await settleLayout(page);

  const seen = await page.evaluate(() => {
    const r = (s: string) => document.querySelector(s)!.getBoundingClientRect();
    const panel = r(".md-preview__panel");
    const header = r(".md-preview__header");
    const close = r(".md-preview__close");
    return {
      vh: window.innerHeight,
      vw: window.innerWidth,
      panel: {
        top: panel.top,
        bottom: panel.bottom,
        left: panel.left,
        right: panel.right,
      },
      header: { top: header.top, bottom: header.bottom },
      close: {
        top: close.top,
        bottom: close.bottom,
        left: close.left,
        right: close.right,
      },
      panelMaxHeight: getComputedStyle(
        document.querySelector(".md-preview__panel")!,
      ).maxHeight,
    };
  });

  // The panel itself — all four edges.
  expect(seen.panel.top).toBeGreaterThanOrEqual(0);
  expect(seen.panel.bottom).toBeLessThanOrEqual(seen.vh + 1);
  expect(seen.panel.left).toBeGreaterThanOrEqual(0);
  expect(seen.panel.right).toBeLessThanOrEqual(seen.vw + 1);

  // The header is the half owner lost first, and the × inside it is the exit.
  expect(seen.header.top).toBeGreaterThanOrEqual(0);
  expect(seen.close.top).toBeGreaterThanOrEqual(0);
  expect(seen.close.bottom).toBeLessThanOrEqual(seen.vh + 1);
  expect(seen.close.right).toBeLessThanOrEqual(seen.vw + 1);

  // The cap has to RESOLVE to a length, not sit there as an unresolved keyword:
  // `none` is exactly the failure the hypothesis names.
  expect(seen.panelMaxHeight).not.toBe("none");

  // And it must be pressable, not merely painted.
  await expect(page.locator(".md-preview__close")).toBeEnabled();
  await page.locator(".md-preview__close").click();
});

test("narrow 390: the page behind an open preview is held at the top, even when it was left scrolled before opening; a scroll while a text field has focus is left alone but a resize still resets it; the page is let go on close", async ({
  mount,
  page,
}) => {
  await page.setViewportSize(NARROW);
  const pageHeight = await page.evaluate(() => {
    const filler = document.createElement("div");
    filler.style.height = "3000px";
    document.body.appendChild(filler);
    window.scrollTo(0, 54);
    return document.scrollingElement!.scrollHeight;
  });
  expect(pageHeight).toBeGreaterThan(NARROW.height + 54);
  expect(await page.evaluate(() => window.scrollY)).toBe(54);

  const preview = await mount(<MarkdownPreviewStory />);
  await expect(page.locator(".md-preview__panel")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  await page.evaluate(() => window.scrollTo(0, 54));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  await page.evaluate(() => {
    const field = document.createElement("textarea");
    document.querySelector(".md-preview__panel")!.appendChild(field);
    field.focus();
    window.scrollTo(0, 54);
  });
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.scrollY)).toBe(54);

  await page.setViewportSize({ width: NARROW.width, height: NARROW.height - 1 });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await preview.unmount();
  await page.evaluate(() => window.scrollTo(0, 40));
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.scrollY)).toBe(40);
});

// DoD ② — a document taller than one screen is readable to its LAST line. The
// assertion is "the sentinel line is inside the body's own box after scrolling",
// which is the user-facing question; `overflow-y: auto` in the stylesheet is a
// property, not a reachability proof (T-7e68 learnt that the hard way).
//
// 🔴 THE SCROLLING HAS TO BE DRIVEN BY A GESTURE, not by `scrollIntoView`.
// MEASURED: with `.md-preview__body { overflow-y: hidden }` planted at narrow
// width, a `scrollIntoViewIfNeeded`-based version of this test stayed GREEN
// (14 passed) — a clipped box is still programmatically scrollable, so the
// script reaches a line the user's finger never can. Driving the wheel asks the
// user's question instead, and the same mutant reddens.
//
// MUTANT (measured): `@media (max-width:600px){ .md-preview__body{ overflow-y:
// hidden } }` ⇒ 1 failed / 3 passed, red on this test alone (on
// `reached.scrolled > 0`).
test("narrow 390: a document longer than the screen scrolls to its last line", async ({
  mount,
  page,
}) => {
  await page.setViewportSize(NARROW);
  // The overlay portals to `document.body`, so it is NOT under the mount root:
  // every reach for it goes through `page` (T-76cd).
  await mount(<MarkdownPreviewLongStory />);
  const body = page.locator(".md-preview__body");
  await expect(body).toBeVisible();
  const last = page.getByText("最後一行 LAST_LINE_T76CD");
  await expect(last).toBeAttached();

  // PREMISE: the fixture really is longer than the box, otherwise "it scrolls"
  // is satisfied by a document that never needed to.
  const overflow = await body.evaluate(
    (el) => el.scrollHeight - el.clientHeight,
  );
  expect(overflow).toBeGreaterThan(400);

  // Ask the end question ("is the last line on screen yet"), with a bounded
  // number of wheel deliveries — never a fixed count calibrated to one engine's
  // scroll step, and never "until the offset stops changing" (that stops in the
  // warm-up or mid-animation; see the image-zoom guard's notes).
  await body.hover();
  const onScreen = async () =>
    page.evaluate(() => {
      const b = document.querySelector(".md-preview__body")!;
      const br = b.getBoundingClientRect();
      const el = [...b.querySelectorAll("*")].find(
        (e) =>
          e.children.length === 0 && e.textContent?.includes("LAST_LINE_T76CD"),
      )!;
      const r = el.getBoundingClientRect();
      return r.top >= br.top - 1 && r.bottom <= br.bottom + 1;
    });
  for (let i = 0; i < 200 && !(await onScreen()); i += 1) {
    await page.mouse.wheel(0, 3000);
  }

  const reached = await page.evaluate(() => {
    const b = document.querySelector(".md-preview__body")!;
    const br = b.getBoundingClientRect();
    const el = [...b.querySelectorAll("*")].find(
      (e) =>
        e.children.length === 0 && e.textContent?.includes("LAST_LINE_T76CD"),
    )!;
    const r = el.getBoundingClientRect();
    return {
      scrolled: b.scrollTop,
      inside: r.top >= br.top - 1 && r.bottom <= br.bottom + 1,
      insideViewport: r.top >= 0 && r.bottom <= window.innerHeight + 1,
    };
  });
  expect(reached.scrolled).toBeGreaterThan(0);
  expect(reached.inside).toBe(true);
  expect(reached.insideViewport).toBe(true);
});

// DoD ③ — the CONTROL. The fix is deliberately NOT wrapped in a media query
// (`dvh` equals `vh` where there is no retracting browser chrome, and
// `safe center` equals `center` for a panel that fits), so the claim "only the
// narrow width moved" has to be measured rather than asserted by construction.
// These numbers are the desktop geometry read off the UNCHANGED stylesheet at
// 1280x800: panel width min(1400, 100%), height = 800 - 2*32 = 736.
// ⚠️ T-51 MOVED THE WIDTH CAP (owner: 「整片放寬」), 760 → 1400, so at 1280 the cap
// no longer binds and the panel fills the inset viewport: 1216 wide at 32..1248.
// That costs this test its CENTRING claim at 1280 — a panel that fills the space
// is centred by construction — so the test now measures a SECOND viewport (1600),
// where 1400 does bind and 100..1500 is a real reading of `justify-content`.
//
// MUTANTS (measured, 5 tests in this file). TWO of them, and the pair is the
// point — they fail this test for unrelated reasons:
//   · `width: min(1400px, 100%)` → `min(700px, 100%)` ⇒ fails on the width line,
//     at 1280 (reads 700, not 1216). The 1600 half of that run is NOT observable:
//     the 1280 assertion fails first and the test stops there. What does isolate
//     the WIDE_CAP block is a mutant the 1280 numbers survive — raising the cap
//     (1400 → 2000) reddens `wide.width` and nothing else in the repo (measured
//     by the independent review).
//   · `--md-preview-inset: 32px` → `0px` ON THE BASE RULE ONLY ⇒ 1 failed /
//     4 passed, on `panel.top` (received 16).
//
// ⚠️ THAT SECOND ONE WAS WRONGLY RECORDED AS RETIRED, and the correction is more
// useful than the mutant. Zeroing the property alone leaves `padding-bottom:
// calc(32px + …)` — a LITERAL since the var() fix — so only three sides go to
// zero: the content box is 768px, not 800, and centring a 736px panel in it
// gives top = 16. The earlier note claimed "4 passed, identical at 32..768"; that
// was measured on a DIFFERENT mutant, one that zeroed the property AND the
// padding-bottom literal (which does measure 4 passed, because then all four
// sides go to zero and the panel really is centred at 32..768 again). Both runs
// were real; the record named neither declaration, so it described neither. Name
// the declarations.
//
// 🔴 WHAT THIS CONTROL CANNOT DO, stated because the narrative around it is
// easy to oversell: reverting md-preview.css wholesale to origin/main leaves all
// three of these tests GREEN (measured: 4 passed). They are regression guards
// for a fix whose mechanism lives in `dvh`/`lvh`, and Chromium — the only engine
// this project's CT config runs — has dvh == lvh == vh, so the change is
// invisible to it by construction. Mutants reddening does NOT mean the CSS
// change itself is covered here.
//
// The instruments that CAN see it are both ad-hoc and NOT in CI, which is the
// honest gap in this file:
//   · an lvh/dvh-gap simulation (rewrite every `dvh` length to be N px shorter
//     than its `vh` twin), which is what turns the image-frame unit split into
//     a red "ONE scrollbar" run;
//   · a no-`dvh`-engine probe (rewrite `dvh`→`xvh`, an unknown unit), which is
//     what caught `var()` destroying the parse-time fallback.
// Both are described in md-preview.css's header.
//
// 🔴 ADDING A WEBKIT PROJECT DOES NOT CLOSE EITHER GAP — AND IT IS WORSE THAN A
// NO-OP, because it hands back numbers that look like the real thing. MEASURED
// in WebKit 2311 against a page that HAS a viewport meta:
//   · desktop 1280x720 — `lvh == dvh == svh == vh == 720`, `CSS.supports` true
//     for both `100dvh` and `safe center`. No split to see, nothing to catch.
//   · the `iPhone 13` device profile — also `lvh == dvh == svh == 664`. A
//     retracting URL bar is a real-device behaviour; emulation does not have one.
// And against a page with NO viewport meta — which is exactly what
// `frontend/playwright/index.html` is — the same iPhone 13 profile reports
// `lvh 664` but `dvh == vh == 1669` and `innerHeight 1668`: a split that is
// INVERTED (dvh > lvh is impossible on a real device) and ~4x too large,
// produced by mobile emulation falling back to the 980px layout viewport. That
// is the number a WebKit CT project would actually give this repo today, and
// building a guard on it would be building on noise. (Do not "fix" it by adding
// the meta to the harness either — that changes the layout every existing CT
// guard was calibrated against.)
test("desktop 1280: the panel geometry is unchanged by the narrow-width fix", async ({
  mount,
  page,
}) => {
  await page.setViewportSize(WIDE);
  // The overlay portals to `document.body`, so it is NOT under the mount root:
  // every reach for it goes through `page` (T-76cd).
  await mount(<MarkdownPreviewLongStory />);
  await expect(page.locator(".md-preview__panel")).toBeVisible();
  await settleLayout(page);

  const seen = await page.evaluate(() => {
    const el = document.querySelector(".md-preview__panel")!;
    const r = el.getBoundingClientRect();
    return {
      top: r.top,
      bottom: r.bottom,
      left: r.left,
      right: r.right,
      width: r.width,
    };
  });
  // T-6c26 — which of these five are INVARIANTS and which are arithmetic, since
  // "five exact numbers" reads as five independent claims and it is not:
  //   · width 1216     — NOT the panel's cap any more. Since T-51 raised the cap
  //     to 1400 (owner: 「整片放寬」), 1280 falls on the `100%` side of the min():
  //     1216 = 1280 - 2*32, the inset viewport. What it catches is that the inset
  //     still applies and the cap did not fall BELOW it.
  //   · left 32 / right 1248 — DERIVED from that width. At 1280 they no longer say
  //     anything about centring (a panel that fills the space is centred by
  //     construction); the WIDE_CAP block below is where the centring claim lives
  //     now, at a viewport where the 1400 cap actually binds.
  //   · top 32 / bottom 768  — an invariant with a PRECONDITION: the 32 px desktop
  //     inset, true only once the panel has grown to its max-height. Until then
  //     `align-items: safe center` centres a shorter panel and top reads ~302.
  //     settleLayout above is what makes that precondition hold; do not delete it
  //     and do not paper over it with a tolerance (mutant: inset 32→33 must stay
  //     red at ONE pixel — measured).
  expect(seen.width).toBe(1216);
  expect(seen.left).toBe(32);
  expect(seen.right).toBe(1248);
  expect(seen.top).toBe(32);
  expect(seen.bottom).toBe(768);

  // WIDE_CAP — the half the 1280 reading above can no longer carry: a viewport
  // roomy enough for `min(1400px, 100%)` to land on the 1400 side.
  //   · width 1400 — the cap itself. Raising it to 2000 reddens HERE and nowhere
  //     else in the repo.
  //   · left 100   — the centring, and a real reading of it: `justify-content:
  //     center` → `flex-start` reddens this (100 → 32) while every 1280 number
  //     above stays green.
  //   · right 1500 — ARITHMETIC (`left + width`, both pinned above). It cannot
  //     redden on its own; it is here so the box is stated whole, not as a third
  //     claim.
  await page.setViewportSize({ width: 1600, height: 800 });
  await settleLayout(page);
  const wide = await page.evaluate(() => {
    const r = document
      .querySelector(".md-preview__panel")!
      .getBoundingClientRect();
    return { left: r.left, right: r.right, width: r.width };
  });
  expect(wide.width).toBe(1400);
  expect(wide.left).toBe(100);
  expect(wide.right).toBe(1500);

  // The desktop overlay still scrolls its long body — the control is a control,
  // not a licence for the wide case to break quietly.
  const overflow = await page
    .locator(".md-preview__body")
    .evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(overflow).toBeGreaterThan(400);
});

// DoD ④ (T-76cd round 3) — the SHORT-VIEWPORT rule gets its own direct
// assertion. `@media (max-height: 500px)` cuts the overlay inset to 8px so a
// phone held sideways has room for a usable image frame; until this test existed
// NOTHING checked panel geometry under 500px tall — the three specs that measure
// the panel run at 664, 800 and 844 CSS px of HEIGHT, all above the breakpoint —
// and breaking the media query's numbers was caught only INDIRECTLY, by
// image-zoom-pan's "ONE scrollbar" guards noticing the body had started to
// overflow. Indirect coverage names the wrong file when it fails.
//
// MUTANTS (measured, `npx playwright test -c playwright-ct.config.ts
// visual-guards/md-preview.ct.spec.tsx`, 5 tests in this file):
//   · media block `--md-preview-inset: 8px` → `32px` ⇒ 1 failed / 4 passed here
//     (panel.top 8 → 32), every other test green.
//   · media block `max-height: calc(100dvh - 16px)` → `calc(100dvh - 64px)`
//     ⇒ 1 failed / 4 passed here. It fires on `panel.top` (received 32), NOT on
//     the height line: a 326px panel centred in a 374px content box starts at
//     8 + 24 = 32. The height does change too (374 → 326); `top` is simply
//     asserted first. Recorded as what fired, not as what one would predict.
test("landscape 844x390: the short-viewport rule gives the panel the screen, minus 8px", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 844, height: 390 });
  // The overlay portals to `document.body`, so it is NOT under the mount root:
  // every reach for it goes through `page` (T-76cd).
  await mount(<MarkdownPreviewLongStory />);
  await expect(page.locator(".md-preview__panel")).toBeVisible();
  await expect(page.locator(".md-preview__md")).toBeVisible();
  await settleLayout(page);

  const seen = await page.evaluate(() => {
    const r = (s: string) => document.querySelector(s)!.getBoundingClientRect();
    const p = r(".md-preview__panel");
    const c = r(".md-preview__close");
    return {
      vh: window.innerHeight,
      vw: window.innerWidth,
      panel: {
        top: +p.top.toFixed(1),
        bottom: +p.bottom.toFixed(1),
        height: +p.height.toFixed(1),
      },
      close: {
        top: +c.top.toFixed(1),
        bottom: +c.bottom.toFixed(1),
        right: +c.right.toFixed(1),
      },
      overlayPadTop: getComputedStyle(document.querySelector(".md-preview")!)
        .paddingTop,
    };
  });

  // The inset really did shrink — asserted as GEOMETRY (where the panel starts),
  // not as "the media query exists".
  expect(seen.panel.top).toBe(8);
  expect(seen.panel.bottom).toBe(382);
  expect(seen.panel.height).toBe(374);
  expect(seen.overlayPadTop).toBe("8px");

  // …and the panel is still wholly on screen with a reachable close button,
  // which is the whole point of spending the inset.
  expect(seen.panel.top).toBeGreaterThanOrEqual(0);
  expect(seen.panel.bottom).toBeLessThanOrEqual(seen.vh + 1);
  expect(seen.close.top).toBeGreaterThanOrEqual(0);
  expect(seen.close.bottom).toBeLessThanOrEqual(seen.vh + 1);
  expect(seen.close.right).toBeLessThanOrEqual(seen.vw + 1);

  // The body still scrolls at this height — a panel that fits by refusing to
  // show its content would satisfy every line above.
  const overflow = await page
    .locator(".md-preview__body")
    .evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(overflow).toBeGreaterThan(400);
});

async function commentOnSelection(page: Page, text: string, comment: string) {
  await page.getByRole("button", { name: "註解" }).click();
  const float = await writeOnSelection(page, text, comment);
  await page.getByRole("button", { name: "儲存" }).click();
  return float;
}

/** Selects `text`, presses 加註解 and types at once, without clicking the box. */
async function writeOnSelection(page: Page, text: string, comment: string) {
  const target = page.locator(".md-preview__md li", { hasText: text });
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  // A real drag, so the browser itself produces the selection. Corner to
  // corner, because the item wraps onto several lines at 390px.
  await page.mouse.move(box.x + 2, box.y + 4);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 2, box.y + box.height - 4, { steps: 8 });
  await page.mouse.up();
  const add = page.getByRole("button", { name: "加註解", exact: true });
  await expect(add).toBeVisible();
  const geometry = await page.evaluate(() => {
    const r = document.querySelector(".doc-comments__float")!.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: innerWidth, vh: innerHeight };
  });
  await add.click();
  await page.keyboard.type(comment);
  await expect(page.getByRole("textbox", { name: "註解內容" })).toHaveValue(comment);
  return geometry;
}

for (const size of [NARROW, WIDE]) {
  test(`${size.width}: selecting text offers 加註解 on screen, typing goes straight into the new comment, and saved comments, one still half written when the next is started included, are listed and highlighted, with the document and the send button still on screen once the list is long`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize(size);
    await page.addInitScript(() => localStorage.clear());
    await mount(<MarkdownPreviewCommentsStory />);
    await expect(page.getByRole("heading", { name: "目標" })).toBeVisible();

    const float = await commentOnSelection(page, "檔名 chip", "這行要拆兩句");
    expect(float.left).toBeGreaterThanOrEqual(0);
    expect(float.right).toBeLessThanOrEqual(float.vw);
    expect(float.top).toBeGreaterThanOrEqual(0);
    expect(float.bottom).toBeLessThanOrEqual(float.vh);

    const item = page.getByTestId("doc-comment");
    await expect(item).toHaveCount(1);
    await expect(item.locator(".doc-comments__excerpt")).toContainText("檔名 chip");
    await expect(item.locator(".doc-comments__text")).toHaveText("1. 這行要拆兩句");
    const highlighted = await page.evaluate(() => {
      const h = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get("oc-doc-comment");
      return h ? [...h].map((r) => r.toString()) : [];
    });
    expect(highlighted).toHaveLength(1);
    expect(highlighted[0]).toContain("檔名 chip");

    const layout = await page.evaluate(() => {
      const rect = (sel: string) => {
        const r = document.querySelector(sel)!.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      const actions = [...document.querySelectorAll(".md-preview__actions > *")].map((el) => {
        const r = el.getBoundingClientRect();
        return { right: r.right, left: r.left };
      });
      return {
        panel: rect(".md-preview__panel"),
        header: rect(".md-preview__header"),
        body: rect(".md-preview__body"),
        aside: rect(".doc-comments"),
        send: rect(".doc-comments__send"),
        actions,
        vw: innerWidth,
        vh: innerHeight,
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(layout.pageOverflow).toBe(0);
    for (const box of [layout.aside, layout.send]) {
      expect(box.left).toBeGreaterThanOrEqual(layout.panel.left);
      expect(box.right).toBeLessThanOrEqual(layout.panel.right);
      expect(box.top).toBeGreaterThanOrEqual(layout.panel.top);
      expect(box.bottom).toBeLessThanOrEqual(layout.panel.bottom);
    }
    for (const a of layout.actions) {
      expect(a.left).toBeGreaterThanOrEqual(layout.header.left);
      expect(a.right).toBeLessThanOrEqual(layout.header.right);
    }
    expect(layout.panel.right).toBeLessThanOrEqual(layout.vw);
    expect(layout.panel.bottom).toBeLessThanOrEqual(layout.vh);

    const name = page.locator(".md-preview__title-text");
    await expect(name).toHaveAttribute("data-hint", "引用回覆導入提案.md");
    const cut = await name.evaluate((el) => ({
      clipped: el.scrollWidth > el.clientWidth,
      textOverflow: getComputedStyle(el).textOverflow,
    }));
    expect(cut.textOverflow).toBe("ellipsis");
    expect(cut.clipped, "a short name is not squeezed by the header icons").toBe(false);
    if (size === NARROW) {
      expect(layout.aside.top).toBeGreaterThanOrEqual(layout.body.bottom);
    } else {
      expect(layout.aside.left).toBeGreaterThanOrEqual(layout.body.right);
    }

    await writeOnSelection(page, "檔名 chip", "還沒按儲存");
    await writeOnSelection(page, "檔名 chip", "下一則");
    await expect(page.locator(".doc-comments__text")).toHaveText(["1. 這行要拆兩句", "2. 還沒按儲存"]);

    for (const [i, comment] of ["第四則", "第五則", "第六則"].entries()) {
      await page.getByRole("button", { name: "對整份文件加註解" }).click();
      await page.keyboard.type(comment);
      await expect(page.locator(".doc-comments__text")).toHaveCount(3 + i);
    }
    const crowded = await page.evaluate(() => {
      const box = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
      return {
        sendBottom: box(".doc-comments__send").bottom,
        panelBottom: box(".md-preview__panel").bottom,
        documentHeight: box(".md-preview__body").height,
      };
    });
    expect(crowded.sendBottom).toBeLessThanOrEqual(crowded.panelBottom);
    expect(crowded.documentHeight).toBeGreaterThan(80);
  });
}

const WIDE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="400" viewBox="0 0 1600 400">' +
  '<rect width="1600" height="400" fill="#5b8def"/></svg>';

for (const size of [NARROW, WIDE]) {
  test.describe(`${size.width}: an image in a document`, () => {
    test.use({ hasTouch: size === NARROW });

    test("fits the column, and tapping it in comment mode offers 加註解 on screen, saves an image comment and outlines the image", async ({
      mount,
      page,
    }) => {
      await page.setViewportSize(size);
      await page.addInitScript(() => localStorage.clear());
      await page.route("**/api/chat/attachment/att-ct-wide-image*", (route) =>
        route.fulfill({ status: 200, contentType: "image/svg+xml", body: WIDE_SVG }),
      );
      await mount(<MarkdownPreviewImageCommentsStory />);
      const img = page.locator(".md-preview__md img");
      await expect(img).toHaveAttribute("alt", "版面配置圖");
      await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1600);
      await settleLayout(page);

      const fit = await img.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const col = el.closest(".md-preview__md")!.getBoundingClientRect();
        return {
          left: r.left,
          right: r.right,
          width: r.width,
          colLeft: col.left,
          colRight: col.right,
          pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(fit.width).toBeLessThan(1600);
      expect(fit.left).toBeGreaterThanOrEqual(fit.colLeft);
      expect(fit.right).toBeLessThanOrEqual(fit.colRight);
      expect(fit.pageOverflow).toBe(0);

      await page.getByRole("button", { name: "註解" }).click();
      await img.scrollIntoViewIfNeeded();
      if (size === NARROW) await img.tap();
      else await img.click();
      const add = page.getByRole("button", { name: "加註解", exact: true });
      await expect(add).toBeVisible();
      const float = await add.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: innerWidth, vh: innerHeight };
      });
      expect(float.left).toBeGreaterThanOrEqual(0);
      expect(float.right).toBeLessThanOrEqual(float.vw);
      expect(float.top).toBeGreaterThanOrEqual(0);
      expect(float.bottom).toBeLessThanOrEqual(float.vh);
      expect(await img.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("none");

      await add.click();
      await page.getByRole("textbox", { name: "註解內容" }).fill("箭頭方向反了");
      await page.getByRole("button", { name: "儲存" }).click();
      const item = page.getByTestId("doc-comment");
      await expect(item.locator(".doc-comments__excerpt")).toHaveText("圖片：版面配置圖");
      await expect(item.locator(".doc-comments__text")).toHaveText("1. 箭頭方向反了");
      const outline = await img.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { style: cs.outlineStyle, width: cs.outlineWidth };
      });
      expect(outline).toEqual({ style: "solid", width: "3px" });
    });

    test("puts a bubble in the gutter level with each commented passage and on a commented image's corner, keeps them there through reflow, and both jump to their comments", async ({
      mount,
      page,
    }) => {
      await page.setViewportSize(size);
      await page.addInitScript(() => localStorage.clear());
      let releaseImage!: () => void;
      const imageHeld = new Promise<void>((resolve) => (releaseImage = resolve));
      await page.route("**/api/chat/attachment/att-ct-wide-image*", async (route) => {
        await imageHeld;
        await route.fulfill({ status: 200, contentType: "image/svg+xml", body: WIDE_SVG });
      });
      await mount(<MarkdownPreviewImageCommentsStory />);
      await expect(page.getByRole("heading", { name: "版面說明" })).toBeVisible();
      await page.getByRole("button", { name: "註解" }).click();
      const img = page.locator(".md-preview__md img");
      const paragraph = (text: string) => page.locator(".md-preview__md p", { hasText: text });
      const commentWholeParagraph = async (text: string, comment: string) => {
        await paragraph(text).scrollIntoViewIfNeeded();
        await paragraph(text).click({ clickCount: 3 });
        await page.getByRole("button", { name: "加註解", exact: true }).click();
        await page.getByRole("textbox", { name: "註解內容" }).fill(comment);
        await page.getByRole("button", { name: "儲存" }).click();
      };
      /** The bubble's vertical centre against the last line of the passage. */
      const bubbleBesideLastLine = (bubbleName: string, text: string) =>
        page.evaluate(
          ([name, text]) => {
            const p = [...document.querySelectorAll(".md-preview__md p")].find((el) =>
              el.textContent!.includes(text),
            )!;
            const range = document.createRange();
            range.selectNodeContents(p);
            const lines = [...range.getClientRects()].filter((r) => r.width > 0);
            const bubble = [...document.querySelectorAll(".doc-comments__bubble")]
              .find((b) => b.getAttribute("aria-label") === name)!
              .getBoundingClientRect();
            const mid = (bubble.top + bubble.bottom) / 2;
            return {
              level: mid >= lines.at(-1)!.top && mid <= lines.at(-1)!.bottom,
              left: bubble.left,
              right: bubble.right,
              textRight: Math.max(...lines.map((r) => r.right)),
              columnRight: document.querySelector(".md-preview__md")!.getBoundingClientRect().right,
              bodyRight: document.querySelector(".md-preview__body")!.getBoundingClientRect().right,
            };
          },
          [bubbleName, text] as const,
        );

      await commentWholeParagraph("圖後面的說明文字", "補一句結論");
      expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(0);
      releaseImage();
      await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1600);
      await settleLayout(page);
      const lowerName = "前往註解：圖後面的說明文字。";
      await paragraph("圖後面的說明文字").scrollIntoViewIfNeeded();
      expect((await bubbleBesideLastLine(lowerName, "圖後面的說明文字")).level).toBe(true);

      await commentWholeParagraph("下圖是新的版面配置", "改成兩欄");
      await img.scrollIntoViewIfNeeded();
      if (size === NARROW) await img.tap();
      else await img.click();
      await page.getByRole("button", { name: "加註解", exact: true }).click();
      await page.getByRole("textbox", { name: "註解內容" }).fill("箭頭方向反了");
      await page.getByRole("button", { name: "儲存" }).click();
      await settleLayout(page);

      const upperName = "前往註解：下圖是新的版面配置。";
      const imageBubble = page.locator(".doc-comments__bubble--image");
      await expect(page.locator(".md-preview__body .doc-comments__bubble")).toHaveCount(3);
      await expect(imageBubble).toHaveAccessibleName("前往註解：圖片：版面配置圖");

      for (const [name, text] of [
        [upperName, "下圖是新的版面配置"],
        [lowerName, "圖後面的說明文字"],
      ] as const) {
        await paragraph(text).scrollIntoViewIfNeeded();
        const placed = await bubbleBesideLastLine(name, text);
        expect(placed.level, name).toBe(true);
        expect(placed.left).toBeGreaterThanOrEqual(placed.columnRight);
        expect(placed.left).toBeGreaterThanOrEqual(placed.textRight);
        expect(placed.right).toBeLessThanOrEqual(placed.bodyRight);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBe(0);

      await paragraph("下圖是新的版面配置").evaluate((p) => {
        const text = p.firstChild as Text;
        const range = document.createRange();
        range.setStart(text, 0);
        range.setEnd(text, 3);
        const sel = document.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(range);
        document.dispatchEvent(new MouseEvent("mouseup"));
      });
      await page.getByRole("button", { name: "加註解", exact: true }).click();
      await page.getByRole("textbox", { name: "註解內容" }).fill("開頭再短一點");
      await page.getByRole("button", { name: "儲存" }).click();
      await expect(page.getByRole("button", { name: "前往註解：下圖是", exact: true })).toBeVisible();
      const sameLine = await page.evaluate(
        ([a, b]) => {
          const rect = (name: string) =>
            [...document.querySelectorAll(".doc-comments__bubble")]
              .find((el) => el.getAttribute("aria-label") === name)!
              .getBoundingClientRect();
          return { upper: rect(a).bottom, lower: rect(b).top };
        },
        [upperName, "前往註解：下圖是"] as const,
      );
      expect(sameLine.lower).toBeGreaterThanOrEqual(sameLine.upper);

      const expectOnImageCorner = async () => {
        await img.scrollIntoViewIfNeeded();
        const onImage = await page.evaluate(() => {
          const b = document.querySelector(".doc-comments__bubble--image")!.getBoundingClientRect();
          const i = document.querySelector(".md-preview__md img")!.getBoundingClientRect();
          const body = document.querySelector(".md-preview__body")!.getBoundingClientRect();
          return {
            b: { left: b.left, right: b.right, top: b.top, bottom: b.bottom },
            i: { left: i.left, right: i.right, top: i.top, bottom: i.bottom },
            bodyRight: body.right,
          };
        });
        expect(onImage.b.right).toBeLessThanOrEqual(onImage.i.right);
        expect(onImage.b.top).toBeGreaterThanOrEqual(onImage.i.top);
        expect(onImage.b.left).toBeGreaterThan((onImage.i.left + onImage.i.right) / 2);
        expect(onImage.b.bottom).toBeLessThan((onImage.i.top + onImage.i.bottom) / 2);
        expect(onImage.b.right).toBeLessThanOrEqual(onImage.bodyRight);
      };
      await expectOnImageCorner();
      await page.setViewportSize({ width: size.width - 40, height: size.height });
      await settleLayout(page);
      await expectOnImageCorner();
      await page.setViewportSize(size);
      await settleLayout(page);

      const items = page.getByTestId("doc-comment");
      const list = page.locator(".doc-comments__list");
      const collapse = page.locator(".doc-comments__collapse");
      if (size === NARROW) {
        await collapse.click();
        await expect(list).toBeHidden();
        await paragraph("圖後面的說明文字").click({ clickCount: 3 });
        await page.getByRole("button", { name: "加註解", exact: true }).click();
        await expect(page.getByRole("textbox", { name: "註解內容" })).toBeVisible();
        await page.getByRole("button", { name: "取消" }).click();
        await collapse.click();
        await expect(list).toBeHidden();
      } else {
        await expect(collapse).toBeHidden();
      }
      await imageBubble.focus();
      await page.keyboard.press("Enter");
      await expect(list).toBeVisible();
      await expect(items.nth(2)).toHaveClass(/doc-comments__item--flash/);
      await expect(items.nth(2)).toBeInViewport();
      await expect(items.nth(2).locator(".doc-comments__goto")).toBeFocused();
      await expect(items.nth(2)).not.toHaveClass(/doc-comments__item--flash/, { timeout: 3000 });

      await items.nth(1).locator(".doc-comments__goto").click();
      await expect(paragraph("下圖是新的版面配置")).toBeInViewport();
      const focused = await page.evaluate(() => {
        const h = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get("oc-doc-comment-focus");
        return h ? [...h].map((r) => r.toString()) : [];
      });
      expect(focused).toEqual(["下圖是新的版面配置。"]);

      await items.nth(2).locator(".doc-comments__goto").click();
      await expect(img).toHaveAttribute("data-doc-comment-focus", "");
      await expect(img).toBeInViewport();
    });
  });
}

test("390: a log with a long unbroken line stays inside the page, and a selected passage of it is commented and highlighted", async ({
  mount,
  page,
}) => {
  await page.setViewportSize(NARROW);
  await page.addInitScript(() => localStorage.clear());
  await mount(<PlainTextCommentsStory />);
  const pre = page.locator("pre.md-preview__text");
  await expect(pre).toContainText("09:00:03 done");
  await settleLayout(page);
  await page.getByRole("button", { name: "註解" }).click();

  const layout = await pre.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const panel = document.querySelector(".md-preview__panel")!.getBoundingClientRect();
    return {
      right: r.right,
      panelRight: panel.right,
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  expect(layout.pageOverflow).toBe(0);
  expect(layout.right).toBeLessThanOrEqual(layout.panelRight);

  await pre.evaluate((el) => {
    const text = el.firstChild as Text;
    const at = text.data.indexOf("09:00:01 start");
    const range = document.createRange();
    range.setStart(text, at);
    range.setEnd(text, at + "09:00:01 start".length);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
  });
  const add = page.getByRole("button", { name: "加註解", exact: true });
  await expect(add).toBeVisible();
  const float = await add.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: innerWidth, vh: innerHeight };
  });
  expect(float.left).toBeGreaterThanOrEqual(0);
  expect(float.right).toBeLessThanOrEqual(float.vw);
  expect(float.top).toBeGreaterThanOrEqual(0);
  expect(float.bottom).toBeLessThanOrEqual(float.vh);
  await add.click();
  await page.getByRole("textbox", { name: "註解內容" }).fill("啟動要記版本");
  await page.getByRole("button", { name: "儲存" }).click();
  await expect(page.getByTestId("doc-comment").locator(".doc-comments__excerpt")).toHaveText("09:00:01 start");
  const highlighted = await page.evaluate(() => {
    const h = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get("oc-doc-comment");
    return h ? [...h].map((r) => r.toString()) : [];
  });
  expect(highlighted).toEqual(["09:00:01 start"]);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBe(0);

  await tripleClickLastLine(page, pre);
  await page.getByRole("button", { name: "加註解", exact: true }).click();
  await page.getByRole("textbox", { name: "註解內容" }).fill("結束也要記");
  await page.getByRole("button", { name: "儲存" }).click();
  expect(
    await page.getByTestId("doc-comment").locator(".doc-comments__excerpt").allTextContents(),
  ).toEqual(["09:00:01 start", "2026-10-15 09:00:03 done"]);
});

/** A triple-click on the element's last line — where the browser ends the range
 * outside the document, at the comment panel that follows it. */
async function tripleClickLastLine(page: Page, target: ReturnType<Page["locator"]>) {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  await page.mouse.click(box.x + 4, box.y + box.height - 6, { clickCount: 3 });
}

for (const size of [NARROW, WIDE]) {
  test.describe(`${size.width}: a triple-clicked last block`, () => {
    test.use({ hasTouch: size === NARROW, isMobile: size === NARROW });

    test("of a markdown document offers 加註解 and comments exactly that block", async ({
      mount,
      page,
    }) => {
      await page.setViewportSize(size);
      await page.addInitScript(() => localStorage.clear());
      await mount(<MarkdownPreviewCommentsStory />);
      await expect(page.getByRole("heading", { name: "目標" })).toBeVisible();
      await page.getByRole("button", { name: "註解" }).click();
      await tripleClickLastLine(page, page.locator(".md-preview__md blockquote p"));
      await page.getByRole("button", { name: "加註解", exact: true }).click();
      await page.getByRole("textbox", { name: "註解內容" }).fill("改成可下載");
      await page.getByRole("button", { name: "儲存" }).click();
      expect(
        await page.getByTestId("doc-comment").locator(".doc-comments__excerpt").allTextContents(),
      ).toEqual(["主要互動是線上預覽，不是下載。"]);
    });

    test("a selection from it into the comment panel's text offers no 加註解", async ({ mount, page }) => {
      await page.setViewportSize(size);
      await page.addInitScript(() => localStorage.clear());
      await mount(<MarkdownPreviewCommentsStory />);
      await expect(page.getByRole("heading", { name: "目標" })).toBeVisible();
      await page.getByRole("button", { name: "註解" }).click();
      await page.evaluate(() => {
        const last = document.querySelector(".md-preview__md blockquote p")!;
        const head = document.querySelector(".doc-comments__head")!;
        const range = document.createRange();
        range.setStart(last.firstChild!, 0);
        range.setEnd(head.firstChild!, 2);
        document.getSelection()!.removeAllRanges();
        document.getSelection()!.addRange(range);
      });
      await page.waitForTimeout(50);
      await expect(page.getByRole("button", { name: "加註解", exact: true })).toHaveCount(0);
    });

    test("of a JSON file offers 加註解 and comments exactly that line", async ({ mount, page }) => {
      await page.setViewportSize(size);
      await page.addInitScript(() => localStorage.clear());
      await mount(<JsonCommentsStory />);
      const pre = page.locator("pre.md-preview__text");
      await expect(pre).toContainText('"port": 5241');
      await page.getByRole("button", { name: "註解" }).click();
      await tripleClickLastLine(page, pre);
      await page.getByRole("button", { name: "加註解", exact: true }).click();
      await page.getByRole("textbox", { name: "註解內容" }).fill("少了逗號");
      await page.getByRole("button", { name: "儲存" }).click();
      expect(
        await page.getByTestId("doc-comment").locator(".doc-comments__excerpt").allTextContents(),
      ).toEqual(["}"]);
    });
  });
}

const SNIPPET = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../../cli/ocagent/doc_comments_snippet.html"),
  "utf8",
);
const PAGE =
  "<!doctype html><html><head><meta charset=utf-8></head><body>" +
  '<h1>PR #702</h1><p data-oc-anchor="ac-AC-1" data-oc-anchor-label="AC-1：忙碌">AC-1</p>' +
  '<p data-oc-anchor="ac-AC-2"><span>AC-2</span></p>' +
  '<a href="https://example.test/linked" target="_blank">外部連結</a>' +
  "<button onclick=\"window.open('https://example.test/opened')\">開新視窗</button>" +
  '<details data-oc-anchor="ac-AC-3" data-oc-anchor-label="AC-3"><summary>展開細節</summary><p>細節內文</p>' +
  "<button onclick=\"this.value=+this.value+1;this.lastChild.textContent='已按 '+this.value\"><span>頁面按鈕</span></button>" +
  "<span data-oc-interactive onclick=\"this.textContent='已切換'\">頁面開關</span>" +
  "<span contenteditable>可編輯</span></details>" +
  '<label><span data-oc-anchor="ac-AC-4">AC-4 勾選</span><input type=checkbox></label>' +
  '<button data-oc-anchor="ac-AC-5">AC-5 按鈕</button>' +
  SNIPPET +
  "</body></html>";
/** What server/ocserverd/api_chat.go sends with an HTML blob requested by its sig alone. */
const SIG_ONLY_HTML_CSP = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox";

for (const size of [NARROW, WIDE]) {
  test(`${size.width}: an HTML page fills the body in a frame it cannot escape, and its marked places and any text selected on it, link text included, take comments through the help-text script, while the page's own controls inside a marked place keep working`, async ({
    mount,
    page,
  }) => {
    await page.route("**/api/chat/attachment/att-ct-html?sig=*", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        headers: { "content-security-policy": SIG_ONLY_HTML_CSP },
        body: PAGE,
      }),
    );
    await page.setViewportSize(size);
    await page.addInitScript(() => localStorage.clear());
    await mount(<HtmlCommentsStory />);
    const frame = page.frameLocator("iframe.md-preview__frame");
    await expect(frame.getByRole("heading", { name: "PR #702" })).toBeVisible();
    await settleLayout(page);

    const box = await page.evaluate(() => {
      const body = document.querySelector(".md-preview__body")!.getBoundingClientRect();
      const el = document.querySelector("iframe")!.getBoundingClientRect();
      return { bodyBottom: body.bottom, frameBottom: el.bottom, frameHeight: el.height, viewport: innerHeight };
    });
    expect(box.frameHeight).toBeGreaterThan(box.viewport / 2);
    expect(box.frameBottom).toBeLessThanOrEqual(box.bodyBottom);

    const reach = await page
      .frames()
      .find((f) => f.url().includes("att-ct-html"))!
      .evaluate(() => {
        const tries = {
          parentDocument: () => window.parent.document.title,
          storage: () => window.localStorage.length,
        };
        return Object.fromEntries(
          Object.entries(tries).map(([k, f]) => {
            try {
              f();
              return [k, "reached"];
            } catch {
              return [k, "blocked"];
            }
          }),
        );
      });
    expect(reach).toEqual({ parentDocument: "blocked", storage: "blocked" });

    await page.getByRole("button", { name: "註解" }).click();
    const marked = frame.locator("[data-oc-anchor]");
    await expect(marked.first()).toHaveClass("oc-on");
    await frame.getByText("AC-2").click();
    await page.getByRole("textbox", { name: "註解內容" }).fill("補一條測試");
    await page.getByRole("button", { name: "儲存" }).click();
    await frame.getByText("AC-1").click();
    await page.getByRole("textbox", { name: "註解內容" }).fill("1 秒怎麼量");
    await page.getByRole("button", { name: "儲存" }).click();
    expect(await page.getByTestId("doc-comment").locator(".doc-comments__excerpt").allTextContents()).toEqual([
      "位置：ac-AC-2（#ac-AC-2）",
      "位置：AC-1：忙碌（#ac-AC-1）",
    ]);
    await expect(marked.nth(1)).toHaveClass("oc-on oc-commented");

    await page.getByTestId("doc-comment").nth(1).locator(".doc-comments__goto").click();
    await expect(marked.first()).toHaveClass("oc-on oc-commented oc-focus");
    await expect(marked.first()).toHaveClass("oc-on oc-commented");

    await page.evaluate(() => {
      const picks: string[] = [];
      Object.assign(window, { picks });
      addEventListener("message", (e) => {
        if (e.data?.type === "pick") picks.push(e.data.anchor.id);
        if (e.data?.mark) picks.push("mark");
      });
    });
    await frame.getByText("展開細節").click();
    await expect(frame.locator("details")).toHaveJSProperty("open", true);
    await frame.getByText("頁面按鈕").click();
    await expect(frame.getByRole("button", { name: "已按 1" })).toBeVisible();
    const heading = frame.getByRole("heading", { name: "PR #702" });
    await heading.evaluate((h) => getSelection()!.selectAllChildren(h));
    await frame.getByText("已按 1").click();
    await expect(frame.getByRole("button", { name: "已按 2" })).toBeVisible();
    expect(await heading.evaluate(() => getSelection()!.toString())).toBe("PR #702");
    await heading.evaluate(() => getSelection()!.removeAllRanges());
    await frame.getByText("頁面開關").click();
    await expect(frame.getByText("已切換")).toBeVisible();
    await frame.getByText("可編輯").click();
    await expect(frame.getByText("可編輯")).toBeFocused();
    const picks = () => page.evaluate(() => (window as unknown as { picks: string[] }).picks);
    await heading.evaluate(() => parent.postMessage({ mark: true }, "*"));
    await expect.poll(picks).toEqual(["mark"]);
    await frame.getByText("細節內文").click();
    await expect.poll(picks).toEqual(["mark", "ac-AC-3"]);
    await page.getByRole("textbox", { name: "註解內容" }).fill("怎麼展開");
    await page.getByRole("button", { name: "儲存" }).click();
    await frame.getByText("AC-4 勾選").click();
    await expect.poll(picks).toEqual(["mark", "ac-AC-3", "ac-AC-4"]);
    await expect(frame.getByRole("checkbox")).not.toBeChecked();
    await page.getByRole("textbox", { name: "註解內容" }).fill("勾不到");
    await page.getByRole("button", { name: "儲存" }).click();
    await frame.getByRole("button", { name: "AC-5 按鈕" }).click();
    await expect.poll(picks).toEqual(["mark", "ac-AC-3", "ac-AC-4", "ac-AC-5"]);
    await page.getByRole("textbox", { name: "註解內容" }).fill("按鈕本身");
    await page.getByRole("button", { name: "儲存" }).click();

    const tabs = page.context().pages().length;
    await frame.getByRole("link", { name: "外部連結" }).scrollIntoViewIfNeeded();
    const link = (await frame.getByRole("link", { name: "外部連結" }).boundingBox())!;
    const midY = link.y + link.height / 2;
    await page.mouse.move(link.x + 1, midY);
    await page.mouse.down();
    await page.mouse.move(link.x + link.width - 1, midY, { steps: 8 });
    await page.mouse.up();
    const add = page.getByRole("button", { name: "加註解", exact: true });
    await expect(add).toBeVisible();
    const float = await page.evaluate(() => {
      const r = document.querySelector(".doc-comments__float")!.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: innerWidth, vh: innerHeight };
    });
    expect(float.left).toBeGreaterThanOrEqual(0);
    expect(float.right).toBeLessThanOrEqual(float.vw);
    expect(float.top).toBeGreaterThanOrEqual(link.y + link.height);
    expect(float.top).toBeLessThanOrEqual(link.y + link.height + 16);
    await add.click();
    await page.getByRole("textbox", { name: "註解內容" }).fill("連結壞了");
    await page.getByRole("button", { name: "儲存" }).click();
    expect(await page.getByTestId("doc-comment").locator(".doc-comments__excerpt").allTextContents()).toEqual([
      "位置：ac-AC-2（#ac-AC-2）",
      "位置：AC-1：忙碌（#ac-AC-1）",
      "位置：AC-3（#ac-AC-3）",
      "位置：ac-AC-4（#ac-AC-4）",
      "位置：ac-AC-5（#ac-AC-5）",
      "外部連結",
    ]);
    await page.waitForTimeout(200);
    expect(page.context().pages().length).toBe(tabs);
    const pageFrame = page.frames().find((f) => f.url().includes("att-ct-html"))!;
    for (const rect of [
      { left: -5000, top: -5000, width: 10, height: 10 },
      { left: 99999, top: 99999, width: 10, height: 10 },
      { left: -50, top: 2000, width: 1e6, height: 1e6 },
    ]) {
      await pageFrame.evaluate(
        (r) => parent.postMessage({ oc: "doc-comments", v: 1, type: "select", text: "外部連結", rect: r }, "*"),
        rect,
      );
      await expect(add).toBeVisible();
      const placed = await page.evaluate(() => {
        const box = (sel: string) => {
          const r = document.querySelector(sel)!.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        };
        return { float: box(".doc-comments__float"), frame: box("iframe.md-preview__frame") };
      });
      expect(placed.float.left, JSON.stringify(rect)).toBeGreaterThanOrEqual(placed.frame.left);
      expect(placed.float.right, JSON.stringify(rect)).toBeLessThanOrEqual(placed.frame.right);
      expect(placed.float.top, JSON.stringify(rect)).toBeGreaterThanOrEqual(placed.frame.top);
      expect(placed.float.bottom, JSON.stringify(rect)).toBeLessThanOrEqual(placed.frame.bottom);
    }
  });
}

test("an HTML page's links and window.open open a new tab, and that tab can neither navigate OffiCraft nor pick for it", async ({
  mount,
  page,
}) => {
  await page.route("**/api/chat/attachment/att-ct-html?sig=*", (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      headers: { "content-security-policy": SIG_ONLY_HTML_CSP },
      body: PAGE,
    }),
  );
  await page.context().route("https://example.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><title>外站</title>" }),
  );
  await page.setViewportSize(WIDE);
  await page.addInitScript(() => localStorage.clear());
  await mount(<HtmlCommentsStory />);
  const frame = page.frameLocator("iframe.md-preview__frame");
  await expect(frame.getByRole("heading", { name: "PR #702" })).toBeVisible();
  const studio = page.url();

  const [linked] = await Promise.all([
    page.context().waitForEvent("page"),
    frame.getByRole("link", { name: "外部連結" }).click(),
  ]);
  await linked.waitForLoadState();
  expect(linked.url()).toBe("https://example.test/linked");

  const [opened] = await Promise.all([
    page.context().waitForEvent("page"),
    frame.getByRole("button", { name: "開新視窗" }).click(),
  ]);
  await opened.waitForLoadState();
  expect(opened.url()).toBe("https://example.test/opened");

  await page.getByRole("button", { name: "註解", exact: true }).click();
  const fromPopup = await opened.evaluate(() => {
    const out: string[] = [];
    try {
      window.opener.top.location = "https://example.test/hijacked";
      out.push("navigated");
    } catch {
      out.push("navigation blocked");
    }
    window.opener.parent.postMessage(
      { oc: "doc-comments", v: 1, type: "pick", anchor: { id: "ac-AC-1", label: "AC-1" } },
      "*",
    );
    return out;
  });
  expect(fromPopup).toEqual(["navigation blocked"]);
  await page.waitForTimeout(200);
  expect(page.url()).toBe(studio);
  await expect(page.getByRole("textbox", { name: "註解內容" })).toHaveCount(0);
});

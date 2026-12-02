// T-7e68 — the zoomed image must actually be REACHABLE, in a real browser.
//
// The bug this guards against shipped because "the wrap has `overflow: auto`"
// was read as "the user can scroll it". It could not: the zoom lived entirely
// in the image's `transform`, which paints bigger pixels without changing the
// layout box, so there was never any scrollable content and every magnified
// edge was clipped away. Nothing in the CSS says that — only geometry does.
//
// So every assertion below measures WHERE THE PIXELS ARE: the painted rect of
// the <img> (a transform is reflected in getBoundingClientRect) against the
// frame's own client box. "Corner reachable" means that corner's coordinates
// land inside the visible box. No assertion here may be satisfied by the
// presence of a property, a class or an element.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Locator, Page } from "@playwright/test";
import { ImageZoomPagerStory, ImageZoomPanStory, WideShortImageZoomStory } from "./stories/ImageZoomPanStory";

type Geometry = {
  image: { left: number; top: number; right: number; bottom: number };
  frame: { left: number; top: number; right: number; bottom: number };
  scrollLeft: number;
  scrollTop: number;
  overflowX: number;
  overflowY: number;
};

/** The painted image rect and the frame's VISIBLE box (client box, so a
 * classic scrollbar's gutter is excluded rather than fudged with a tolerance). */
async function geometry(wrap: Locator): Promise<Geometry> {
  return wrap.evaluate((el) => {
    const img = el.querySelector("img.md-preview__image") as HTMLImageElement;
    const i = img.getBoundingClientRect();
    const w = el.getBoundingClientRect();
    const left = w.left + el.clientLeft;
    const top = w.top + el.clientTop;
    return {
      image: { left: i.left, top: i.top, right: i.right, bottom: i.bottom },
      frame: { left, top, right: left + el.clientWidth, bottom: top + el.clientHeight },
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
      overflowX: el.scrollWidth - el.clientWidth,
      overflowY: el.scrollHeight - el.clientHeight,
    };
  });
}

const EPS = 1.5;
const inside = (p: { x: number; y: number }, f: Geometry["frame"]) =>
  p.x >= f.left - EPS && p.x <= f.right + EPS && p.y >= f.top - EPS && p.y <= f.bottom + EPS;

async function zoomTo400(cmp: Locator) {
  for (let i = 0; i < 12; i++) await cmp.getByRole("button", { name: "放大" }).click();
  await expect(cmp.getByText("400%")).toBeVisible();
}

/** A real mouse drag on the image frame. */
async function drag(page: Page, wrap: Locator, dx: number, dy: number) {
  const box = (await wrap.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 3;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
}

async function mountStory(mount: (c: JSX.Element) => Promise<Locator>, page: Page) {
  await page.setViewportSize({ width: 900, height: 700 });
  await mount(<ImageZoomPanStory />);
  // The overlay portals to `document.body` (T-76cd), so the mount root does not
  // contain it. `body` is the smallest root that does.
  const cmp = page.locator("body");
  const wrap = page.locator(".md-preview__image-wrap");
  await expect(wrap).toBeVisible();
  // The fit box is measured on load; wait for a settled non-zero image rect.
  await expect
    .poll(async () => (await geometry(wrap)).image.right - (await geometry(wrap)).image.left)
    .toBeGreaterThan(100);
  return { cmp, wrap };
}

test("at 100% the image sits wholly inside the frame with nothing to scroll", async ({ mount, page }) => {
  const { wrap } = await mountStory(mount, page);
  const g = await geometry(wrap);
  expect(g.image.left).toBeGreaterThanOrEqual(g.frame.left - EPS);
  expect(g.image.right).toBeLessThanOrEqual(g.frame.right + EPS);
  expect(g.image.top).toBeGreaterThanOrEqual(g.frame.top - EPS);
  expect(g.image.bottom).toBeLessThanOrEqual(g.frame.bottom + EPS);
  expect(g.overflowX).toBeLessThanOrEqual(1);
  expect(g.overflowY).toBeLessThanOrEqual(1);
});

test("zooming to 400% grows the LAYOUT, so the frame has real overflow to travel", async ({ mount, page }) => {
  const { cmp, wrap } = await mountStory(mount, page);
  const before = await geometry(wrap);
  const fitW = before.image.right - before.image.left;
  const fitH = before.image.bottom - before.image.top;

  await zoomTo400(cmp);
  const after = await geometry(wrap);

  // The painted image really is four times the fitted box…
  expect(after.image.right - after.image.left).toBeGreaterThan(fitW * 3.9);
  expect(after.image.bottom - after.image.top).toBeGreaterThan(fitH * 3.9);
  // …and the frame knows about it. This is the number that was 0 before the
  // fix: a pure `transform: scale()` leaves scrollWidth === clientWidth, and
  // then there is nowhere for any pan — drag, scrollbar or key — to go.
  expect(after.overflowX).toBeGreaterThan(fitW * 2);
  expect(after.overflowY).toBeGreaterThan(100);
});

test("dragging brings every magnified corner of the image into the visible frame", async ({ mount, page }) => {
  const { cmp, wrap } = await mountStory(mount, page);
  await zoomTo400(cmp);

  // At 400% the far corner is off the frame — that IS the owner's complaint.
  const zoomed = await geometry(wrap);
  expect(inside({ x: zoomed.image.right, y: zoomed.image.bottom }, zoomed.frame)).toBe(false);

  // Drag the content up-left → the BOTTOM-RIGHT corner pixel travels into view.
  for (let i = 0; i < 10; i++) await drag(page, wrap, -300, -200);
  const atBottomRight = await geometry(wrap);
  expect(
    inside({ x: atBottomRight.image.right, y: atBottomRight.image.bottom }, atBottomRight.frame),
    "the image's bottom-right corner must be draggable into the visible frame",
  ).toBe(true);
  // …and the drag genuinely travelled: the opposite corner is now off-frame.
  expect(inside({ x: atBottomRight.image.left, y: atBottomRight.image.top }, atBottomRight.frame)).toBe(false);

  // Drag back the other way → the TOP-LEFT corner pixel comes back into view.
  for (let i = 0; i < 10; i++) await drag(page, wrap, 300, 200);
  const atTopLeft = await geometry(wrap);
  expect(
    inside({ x: atTopLeft.image.left, y: atTopLeft.image.top }, atTopLeft.frame),
    "the image's top-left corner must be draggable back into the visible frame",
  ).toBe(true);
});

// The scrollbar route. Setting scrollLeft/scrollTop is exactly what dragging
// the frame's scrollbar does — and it only moves anything because the zoom is
// carried as layout. The assertion is still geometric: after travelling to the
// far end, the corner pixel must be inside the visible box.
test("the frame's own scroll travel reaches the far corner", async ({ mount, page }) => {
  const { cmp, wrap } = await mountStory(mount, page);
  await zoomTo400(cmp);
  await wrap.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
    el.scrollTop = el.scrollHeight;
  });
  const g = await geometry(wrap);
  expect(g.scrollLeft).toBeGreaterThan(0);
  expect(g.scrollTop).toBeGreaterThan(0);
  expect(
    inside({ x: g.image.right, y: g.image.bottom }, g.frame),
    "scrolling the frame to its end must put the bottom-right corner in view",
  ).toBe(true);
});

// Keyboard-only, at 150% so the travel is short. ⚠️ Do NOT calibrate this to a
// fixed number of presses: an arrow key scrolls ~39px in Chromium but only
// ~11.5px in WebKit, so "16 presses" silently means "arrives" in one engine and
// "gives up a third of the way" in the other. Press until the offset stops
// moving instead — that is engine-independent and it is also the real question
// (can the keyboard reach the end, not does it travel at some rate).
/** Press arrow keys (bounded) until the image's bottom-right corner is inside
 * the visible frame, and hand back the geometry the caller should assert on.
 *
 * ⚠️ Do NOT rewrite this as "press until the scroll offset stops changing".
 * That proxy broke twice on WebKit and neither break was a product fault:
 * Desktop Safari swallows the FIRST arrow key on a freshly focused scroll
 * container (measured: scrollLeft 0 → 0 → 28 → 40 over three presses), so a
 * loop that stops at the first no-op quits during the warm-up; and WebKit
 * ANIMATES key scrolling, so a loop that stops on a stall can also stop
 * mid-animation and measure a position the user never sees settle. Chromium
 * does neither, which is exactly why a Chromium-only guard was happy.
 *
 * Asking the real question instead is both engine-independent and stricter: an
 * implementation whose keyboard genuinely cannot pan never satisfies it and the
 * caller's assertions still fail on a frame that never moved. */
async function pressUntilCornerVisible(page: Page, wrap: Locator, maxPresses = 200) {
  const keys = ["ArrowRight", "ArrowDown"];
  for (let i = 0; i < maxPresses; i++) {
    const g = await geometry(wrap);
    if (inside({ x: g.image.right, y: g.image.bottom }, g.frame)) return g;
    await page.keyboard.press(keys[i % keys.length]);
    await page.waitForTimeout(30);
  }
  return geometry(wrap);
}

test("the keyboard reaches the far corner — panning is not mouse-only", async ({ mount, page }) => {
  const { cmp, wrap } = await mountStory(mount, page);
  for (let i = 0; i < 2; i++) await cmp.getByRole("button", { name: "放大" }).click();
  await expect(cmp.getByText("150%")).toBeVisible();

  const zoomed = await geometry(wrap);
  expect(inside({ x: zoomed.image.right, y: zoomed.image.bottom }, zoomed.frame)).toBe(false);

  await wrap.focus();
  const g = await pressUntilCornerVisible(page, wrap);

  expect(g.scrollLeft, "arrow keys must actually move the frame").toBeGreaterThan(0);
  expect(
    inside({ x: g.image.right, y: g.image.bottom }, g.frame),
    "arrow keys on the focused frame must reach the bottom-right corner",
  ).toBe(true);
});

test("returning to 100% recentres the image with no leftover pan offset", async ({ mount, page }) => {
  const { cmp, wrap } = await mountStory(mount, page);
  const at100 = await geometry(wrap);
  await zoomTo400(cmp);
  for (let i = 0; i < 6; i++) await drag(page, wrap, -300, -200);
  expect((await geometry(wrap)).scrollLeft).toBeGreaterThan(0);

  for (let i = 0; i < 12; i++) await cmp.getByRole("button", { name: "縮小" }).click();
  await expect(cmp.getByText("100%")).toBeVisible();

  const back = await geometry(wrap);
  expect(back.scrollLeft).toBe(0);
  expect(back.scrollTop).toBe(0);
  expect(back.image.left).toBeCloseTo(at100.image.left, 0);
  expect(back.image.top).toBeCloseTo(at100.image.top, 0);
  expect(back.image.right).toBeCloseTo(at100.image.right, 0);
});

test("the header controls stay visible and the image's bottom edge is reachable at 400%", async ({ mount, page }) => {
  const { cmp, wrap } = await mountStory(mount, page);
  await zoomTo400(cmp);
  await wrap.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
    el.scrollTop = el.scrollHeight;
  });
  const cluster = page.locator(".md-preview__zoom");
  const header = (await page.locator(".md-preview__header").boundingBox())!;
  const body = (await page.locator(".md-preview__body").boundingBox())!;
  const c = (await cluster.boundingBox())!;
  const g = await geometry(wrap);
  expect(c.x).toBeGreaterThanOrEqual(header.x - EPS);
  expect(c.x + c.width).toBeLessThanOrEqual(header.x + header.width + EPS);
  expect(c.y).toBeGreaterThanOrEqual(header.y - EPS);
  expect(c.y + c.height).toBeLessThanOrEqual(header.y + header.height + EPS);
  expect(c.y + c.height).toBeLessThanOrEqual(body.y + EPS);
  expect(g.image.bottom, "the bottom edge must remain visible at the end of the image scroll").toBeLessThanOrEqual(g.frame.bottom + EPS);
});

// The readout must not lie. This aspect ratio is fitted by the frame's WIDTH,
// so the stylesheet's `max-width: 100%` still had room to resolve against the
// zoomed parent and grew the image a second time: at "200%" the painted box was
// 2872px against a 718px fit box — 4×, not 2×. Percentages of a box that is
// itself the zoom cannot be left switched on.
test("the zoom percentage is the true magnification for a width-fitted image", async ({ mount, page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await mount(<WideShortImageZoomStory />);
  // The overlay portals to `document.body` (T-76cd), so the mount root does not
  // contain it. `body` is the smallest root that does.
  const cmp = page.locator("body");
  const wrap = page.locator(".md-preview__image-wrap");
  await expect(wrap).toBeVisible();
  await expect.poll(async () => (await geometry(wrap)).image.right - (await geometry(wrap)).image.left).toBeGreaterThan(100);

  const fit = await geometry(wrap);
  const fitW = fit.image.right - fit.image.left;
  const fitH = fit.image.bottom - fit.image.top;

  for (let i = 0; i < 4; i++) await cmp.getByRole("button", { name: "放大" }).click();
  await expect(cmp.getByText("200%")).toBeVisible();

  const at200 = await geometry(wrap);
  expect(at200.image.right - at200.image.left, "200% must paint exactly twice the fitted width").toBeCloseTo(fitW * 2, 0);
  expect(at200.image.bottom - at200.image.top, "200% must paint exactly twice the fitted height").toBeCloseTo(fitH * 2, 0);
  // And the frame's scrollable extent agrees with what is painted — the pan
  // range has to be the real one, not one derived from a stale layout box.
  expect(at200.overflowX).toBeCloseTo(fitW * 2 - (at200.frame.right - at200.frame.left), 0);
});

// ONE overflow, ONE scrollbar. The frame's caps are viewport units, but the
// frame does not get the whole viewport — the overlay inset, the panel border,
// the header and the body padding come off first. At 900x500 the frame's
// `min-height: 360px` / `max-height: 70vh` both overshot the 340px the body
// actually had, so `.md-preview__body` grew a scrollbar of its own BEHIND the
// frame's: two scrollbars for one overflow. Relaxing only the min-height to
// `min(360px, 50vh)` left 10px of it, so this asserts the body is quiet at
// every height, not just the one that was reported.
for (const height of [420, 500, 560, 700]) {
  test(`a ${height}px-tall viewport gives the image ONE scrollbar, not two`, async ({ mount, page }) => {
    await page.setViewportSize({ width: 900, height });
    await mount(<ImageZoomPanStory />);
    const cmp = page.locator("body");
    const wrap = page.locator(".md-preview__image-wrap");
    await expect(wrap).toBeVisible();
    await expect.poll(async () => (await geometry(wrap)).image.right - (await geometry(wrap)).image.left).toBeGreaterThan(100);

    const body = page.locator(".md-preview__body");
    const bodyOverflow = await body.evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(bodyOverflow, "the panel body must not scroll behind the image frame's own scrollbar").toBeLessThanOrEqual(1);

    // …and the frame is still a real pan surface at this height: it must fit
    // the image at 100% and genuinely overflow once zoomed. A cap that merely
    // collapsed the frame to nothing would also silence the body.
    const at100 = await geometry(wrap);
    expect(at100.overflowY, "at 100% the image fits its frame").toBeLessThanOrEqual(1);
    expect(at100.frame.bottom - at100.frame.top, "the frame must not collapse").toBeGreaterThan(200);
    await zoomTo400(cmp);
    const at400 = await geometry(wrap);
    expect(at400.overflowX, "zoomed, the frame still owns real travel").toBeGreaterThan(100);
    expect(at400.overflowY).toBeGreaterThan(100);
    expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  });
}

// TOUCH — REMOVED 2026-08-20 on the owner's instruction (「移除觸控手勢測試」,
// card rc-6ee58072e1da).
//
// WHAT WAS HERE: five Chromium-only guards driving real input-layer touch
// events through CDP — one-finger pan, two-finger spread, pinch-then-swipe,
// pinch closed, and "the page behind must not zoom".
//
// WHY THEY WENT: they went red intermittently on branches that had not touched
// the frontend at all — three times over two unrelated branches. Each one costs
// a whole CI round, and worse, it teaches every reader to discount a red. The
// root cause was never found, and the two cheap outs (a longer timeout,
// retries) only hide it.
//
// 🔴 WHAT IS NOW UNGUARDED. Written down because the gap is real and NOTHING
// covers it elsewhere — at the time of writing, `hasTouch`,
// `Input.dispatchTouchEvent`, `pointerType` and `pinch` appear in NO test file
// anywhere under frontend/ — outside tests they survive only in the component
// itself, in md-preview.css's own comment, and here.
// MarkdownPreviewOverlay.test.tsx in particular has zero touch assertions: its
// zoom test drives the −/+ buttons, not a gesture.
//
// The gesture-ownership SPLIT still holds in the component — one finger belongs
// to the BROWSER (`onPanPointerDown` bails out on `pointerType === "touch"` at
// MarkdownPreviewOverlay.tsx:392, so the native scroll container pans with
// inertia), two fingers belong to US (T-043e, owner 2026-07-31: 「在手機上二指撐
// 開，要放大的是圖片本身，頁面不動」, claimed via `touch-action: pan-x pan-y` in
// md-preview.css plus the component's own pinch handler). That split is now
// held only by the code, by this comment, and by the prose in
// frontend/.claude/rules/overlays-and-modals.md:33 (which names this very file
// in its `paths:`) — none of which is executable. Specifically, no test asserts
// any of:
//   - one-finger touch pans the zoomed image (delete the bail-out to "add touch
//     support" and every pan is applied twice — nothing in CI would say so);
//   - a pinch reaches the component's own touchstart/touchmove handler at all,
//     in either direction (the button path is covered, the gesture path is not);
//   - the page behind must not zoom (`visualViewport.scale === 1`);
//   - two-finger `touchmove` is `preventDefault`ed on EVERY move, not just the
//     first;
//   - the `touch-action: pan-x pan-y` declaration itself is still there. That
//     property assertion was the only thing that could catch "CSS deleted, JS
//     kept" — and per the measurement recorded in the removed block, a
//     behavioural test could not have caught it under Chromium anyway.

type Box = { x: number; y: number; right: number; bottom: number; width: number; height: number };
async function rect(l: Locator): Promise<Box> {
  const b = (await l.boundingBox())!;
  return { x: b.x, y: b.y, right: b.x + b.width, bottom: b.y + b.height, width: b.width, height: b.height };
}

// The zoom group is three more header buttons: the same 32px height and the
// same row as share / new-tab / download at every width. Owner decision: the
// phone matches the buttons beside it rather than a larger touch target.
const HEADER_WIDTHS = [
  { width: 1440, height: 900, gap: 12, padding: 16 },
  { width: 390, height: 844, gap: 8, padding: 12 },
  { width: 320, height: 844, gap: 4, padding: 12 },
];
for (const { width, height, gap, padding } of HEADER_WIDTHS) {
  test(`width ${width}: the zoom group is as tall as the header's action buttons, on their row, right before them`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height });
    await mount(<ImageZoomPanStory />);
    await expect(page.locator(".md-preview__image-wrap")).toBeVisible();

    const header = await rect(page.locator(".md-preview__header"));
    const title = await rect(page.locator(".md-preview__title"));
    const zoom = await rect(page.locator(".md-preview__zoom"));
    const actions = await rect(page.locator(".md-preview__actions"));
    // Share, new tab and download.
    const actionButtons = page.locator(
      ".md-preview__actions :is(.md-preview__download, .md-preview__new-tab, .md-preview__jump)",
    );
    const buttons: Box[] = [];
    for (let i = 0; i < (await actionButtons.count()); i++) buttons.push(await rect(actionButtons.nth(i)));

    expect({
      zoomHeight: Math.round(zoom.height),
      buttonHeights: buttons.map((b) => Math.round(b.height)),
      buttonTopsFromZoomTop: buttons.map((b) => Math.round(b.y - zoom.y)),
      zoomToActionsGap: Math.round(actions.x - zoom.right),
      actionsToHeaderRight: Math.round(header.right - actions.right),
      headerOverflow: await page.locator(".md-preview__header").evaluate((el) => el.scrollWidth - el.clientWidth),
    }).toEqual({
      zoomHeight: 32,
      buttonHeights: [32, 32, 32],
      buttonTopsFromZoomTop: [0, 0, 0],
      zoomToActionsGap: gap,
      actionsToHeaderRight: padding,
      headerOverflow: 0,
    });

    if (width > 720) {
      // One row: the name on the left, the zoom group pushed right up to the actions.
      expect(Math.round(title.y + title.height / 2)).toBe(Math.round(zoom.y + zoom.height / 2));
      expect(title.right).toBeLessThanOrEqual(zoom.x);
    } else {
      // The name takes the first row; zoom and actions share the second.
      expect(title.bottom).toBeLessThanOrEqual(zoom.y + EPS);
    }
    if (width <= 350) await expect(page.locator(".md-preview__zoom-readout")).toBeHidden();
    else await expect(page.locator(".md-preview__zoom-readout")).toBeVisible();
  });
}

// The readout is a fixed cell, so the −/+ do not shift sideways under the
// pointer as the number gets longer or shorter.
test("the percentage cell and the zoom group keep their width from 50% to 400%", async ({ mount, page }) => {
  const { cmp } = await mountStory(mount, page);
  const widths = async () => ({
    readout: Math.round((await rect(page.locator(".md-preview__zoom-readout"))).width),
    group: Math.round((await rect(page.locator(".md-preview__zoom"))).width),
  });
  const at100 = await widths();
  for (let i = 0; i < 2; i++) await cmp.getByRole("button", { name: "縮小" }).click();
  await expect(cmp.getByText("50%")).toBeVisible();
  const at50 = await widths();
  for (let i = 0; i < 14; i++) await cmp.getByRole("button", { name: "放大" }).click();
  await expect(cmp.getByText("400%")).toBeVisible();
  const at400 = await widths();
  expect([at50, at100, at400]).toEqual([
    { readout: 56, group: 122 },
    { readout: 56, group: 122 },
    { readout: 56, group: 122 },
  ]);
});

// Below 100% the image no longer fills the frame. If the frame shrank with it,
// the panel would shrink and re-centre, and the header (with the − the user is
// clicking) would move under the pointer on every click.
for (const viewport of [{ width: 900, height: 700 }, { width: 1440, height: 900 }]) {
  test(`${viewport.width}x${viewport.height}: zooming out to 50% leaves the frame, panel and header where they were at 100%`, async ({ mount, page }) => {
    await page.setViewportSize(viewport);
    await mount(<ImageZoomPanStory />);
    const cmp = page.locator("body");
    const wrap = page.locator(".md-preview__image-wrap");
    await expect.poll(async () => (await geometry(wrap)).image.right - (await geometry(wrap)).image.left).toBeGreaterThan(100);
    const layout = async () => {
      const r = (b: Box) => ({ y: Math.round(b.y), height: Math.round(b.height) });
      return {
        panel: r(await rect(page.locator(".md-preview__panel"))),
        frame: r(await rect(wrap)),
        zoom: r(await rect(page.locator(".md-preview__zoom"))),
      };
    };
    const at100 = await layout();
    const fitWidth = (await geometry(wrap)).image.right - (await geometry(wrap)).image.left;

    for (let i = 0; i < 2; i++) await cmp.getByRole("button", { name: "縮小" }).click();
    await expect(cmp.getByText("50%")).toBeVisible();
    const g = await geometry(wrap);
    expect(g.image.right - g.image.left, "the image really is painted at half size").toBeCloseTo(fitWidth / 2, 0);
    expect(await layout()).toEqual(at100);
  });
}

// A short wide image (1600×400) is far shorter than its frame at 100%: the
// stylesheet's min-height (up to 360px) holds the frame up, not the image. So
// the frame keeps the FRAME's 100% height below 100%, not the image's — holding
// it at the image's 199px still dropped the header 80px at 900×700.
const SHORT_IMAGE_AT_100 = [
  { width: 900, height: 700, panel: { y: 123, height: 455 }, frame: { y: 199, height: 360 }, zoom: { y: 136, height: 32 } },
  { width: 1440, height: 900, panel: { y: 223, height: 455 }, frame: { y: 299, height: 360 }, zoom: { y: 236, height: 32 } },
  { width: 390, height: 844, panel: { y: 183, height: 477 }, frame: { y: 282, height: 360 }, zoom: { y: 221, height: 32 } },
];
for (const { width, height, ...expected } of SHORT_IMAGE_AT_100) {
  test(`${width}x${height}: a short wide image zoomed out to 50% keeps the frame, panel and header of 100%`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height });
    await mount(<WideShortImageZoomStory />);
    const cmp = page.locator("body");
    const wrap = page.locator(".md-preview__image-wrap");
    await expect.poll(async () => (await geometry(wrap)).image.right - (await geometry(wrap)).image.left).toBeGreaterThan(100);
    const layout = async () => {
      const r = (b: Box) => ({ y: Math.round(b.y), height: Math.round(b.height) });
      return {
        panel: r(await rect(page.locator(".md-preview__panel"))),
        frame: r(await rect(wrap)),
        zoom: r(await rect(page.locator(".md-preview__zoom"))),
      };
    };
    expect(await layout()).toEqual(expected);
    for (let i = 0; i < 2; i++) await cmp.getByRole("button", { name: "縮小" }).click();
    await expect(cmp.getByText("50%")).toBeVisible();
    expect(await layout()).toEqual(expected);
  });
}

// The hold is for zooming OUT only. Zoomed in, the frame grows with the image
// up to its max-height exactly as it always has; holding it at the 100% height
// there would leave a 125% image scrolling inside a 360px frame.
test("1440x900: zoomed in, a short wide image's frame grows with it as before", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mount(<WideShortImageZoomStory />);
  const cmp = page.locator("body");
  const wrap = page.locator(".md-preview__image-wrap");
  await expect.poll(async () => (await geometry(wrap)).image.right - (await geometry(wrap)).image.left).toBeGreaterThan(100);
  const frameHeights: number[] = [];
  frameHeights.push(Math.round((await rect(wrap)).height));
  await cmp.getByRole("button", { name: "放大" }).click();
  await expect(cmp.getByText("125%")).toBeVisible();
  frameHeights.push(Math.round((await rect(wrap)).height));
  for (let i = 0; i < 3; i++) await cmp.getByRole("button", { name: "放大" }).click();
  await expect(cmp.getByText("200%")).toBeVisible();
  frameHeights.push(Math.round((await rect(wrap)).height));
  // 100%: the 360px min-height; 125%: the image's own 417px; 200%: max-height.
  expect(frameHeights).toEqual([360, 417, 630]);
});

// The held height is re-read on resize, at 50% as at every zoom: a frame still
// held at 900x700's 360px after shrinking to 900x460 (where 100% is 322px)
// would push the panel past the short viewport.
test("a resize while zoomed out re-reads the held frame height", async ({ mount, page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await mount(<WideShortImageZoomStory />);
  const cmp = page.locator("body");
  const wrap = page.locator(".md-preview__image-wrap");
  await expect.poll(async () => (await geometry(wrap)).image.right - (await geometry(wrap)).image.left).toBeGreaterThan(100);
  for (let i = 0; i < 2; i++) await cmp.getByRole("button", { name: "縮小" }).click();
  await expect(cmp.getByText("50%")).toBeVisible();
  expect(Math.round((await rect(wrap)).height)).toBe(360);
  await page.setViewportSize({ width: 900, height: 460 });
  await expect.poll(async () => Math.round((await rect(wrap)).height)).toBe(322);
});

// With a pager (AttachmentStrip with several attachments, ChatGalleryPanel —
// the common case) the header also carries the position counter. The counter
// stays beside the title; the zoom group stays right up against the actions,
// × at the far right. On a phone the name and the counter share the first row
// and the zoom group + actions the second: counter + zoom + actions on one
// 390 row would need 315px of the 300px there is.
const PAGER_HEADERS = [
  { width: 1440, height: 900, headerHeight: 57, padding: 16, zoomGap: 12, titleGap: 12 },
  { width: 390, height: 844, headerHeight: 80, padding: 12, zoomGap: 8, titleGap: 8 },
  { width: 320, height: 844, headerHeight: 80, padding: 12, zoomGap: 4, titleGap: 8 },
];
for (const { width, height, headerHeight, padding, zoomGap, titleGap } of PAGER_HEADERS) {
  test(`width ${width}: with a pager, the counter sits beside the title and the zoom group right before the actions`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height });
    await mount(<ImageZoomPagerStory />);
    await expect(page.locator(".md-preview__image-wrap")).toBeVisible();
    await expect(page.locator(".md-preview__pager-count")).toHaveText("2 / 5");

    const header = await rect(page.locator(".md-preview__header"));
    const panel = await rect(page.locator(".md-preview__panel"));
    const title = await rect(page.locator(".md-preview__title"));
    const count = await rect(page.locator(".md-preview__pager-count"));
    const zoom = await rect(page.locator(".md-preview__zoom"));
    const actions = await rect(page.locator(".md-preview__actions"));
    const close = await rect(page.locator(".md-preview__close"));
    const prev = await rect(page.locator(".md-preview__pager--prev"));
    const next = await rect(page.locator(".md-preview__pager--next"));
    const mid = (b: Box) => Math.round(b.y + b.height / 2);

    expect({
      headerHeight: Math.round(header.height),
      titleToCount: Math.round(count.x - title.right),
      countOnTitleRow: Math.abs(mid(count) - mid(title)) <= 2,
      zoomHeight: Math.round(zoom.height),
      zoomTopFromActionsTop: Math.round(zoom.y - actions.y),
      zoomToActions: Math.round(actions.x - zoom.right),
      closeIsLast: Math.round(actions.right - close.right),
      actionsToHeaderRight: Math.round(header.right - actions.right),
      headerOverflow: await page.locator(".md-preview__header").evaluate((el) => el.scrollWidth - el.clientWidth),
      pageOverflow: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      chevronsFromPanelEdges: [Math.round(prev.x - panel.x), Math.round(panel.right - next.right)],
      chevronsOnPanelMiddle: [mid(prev) - mid(panel), mid(next) - mid(panel)],
    }).toEqual({
      headerHeight,
      titleToCount: titleGap,
      countOnTitleRow: true,
      zoomHeight: 32,
      zoomTopFromActionsTop: 0,
      zoomToActions: zoomGap,
      closeIsLast: 0,
      actionsToHeaderRight: padding,
      headerOverflow: 0,
      pageOverflow: 0,
      chevronsFromPanelEdges: [11, 11],
      chevronsOnPanelMiddle: [0, 0],
    });
    if (width > 720) {
      // One row: title, counter, then the zoom group and actions on the right.
      expect(mid(zoom)).toBe(mid(title));
    } else {
      // The title row first; the zoom group and actions on the row below it.
      expect(Math.max(title.bottom, count.bottom)).toBeLessThanOrEqual(zoom.y + EPS);
    }
  });
}

// A long name on a phone: the name clamps to two lines in its own share of the
// first row, the counter stays beside it, and zoom + actions keep the second.
const LONG_TITLE = "2026-12-02-warehouse-dock-camera-export-north-gate-overnight-sequence-final-v3.png";
const LONG_TITLE_HEADERS = [
  { width: 390, height: 844, headerHeight: 100, titleTextHeight: 41 },
  { width: 320, height: 844, headerHeight: 100, titleTextHeight: 41 },
];
for (const { width, height, headerHeight, titleTextHeight } of LONG_TITLE_HEADERS) {
  test(`width ${width}: with a pager, a long file name clamps to two lines beside the counter`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height });
    await mount(<ImageZoomPagerStory title={LONG_TITLE} />);
    await expect(page.locator(".md-preview__image-wrap")).toBeVisible();
    await expect(page.locator(".md-preview__pager-count")).toHaveText("2 / 5");

    const header = await rect(page.locator(".md-preview__header"));
    const title = await rect(page.locator(".md-preview__title"));
    const titleText = await rect(page.locator(".md-preview__title-text"));
    const count = await rect(page.locator(".md-preview__pager-count"));
    const zoom = await rect(page.locator(".md-preview__zoom"));
    const actions = await rect(page.locator(".md-preview__actions"));
    const close = await rect(page.locator(".md-preview__close"));
    const textOverflow = await page
      .locator(".md-preview__title-text")
      .evaluate((el) => el.scrollHeight - el.clientHeight);

    expect({
      headerHeight: Math.round(header.height),
      titleTextHeight: Math.round(titleText.height),
      nameIsCut: textOverflow > 0,
      countOnFirstLine: count.y >= titleText.y - EPS && count.bottom <= titleText.y + titleText.height / 2 + EPS,
      countRightOfTitle: Math.round(count.x - title.right) >= 0,
      countInsideHeader: count.right <= header.right + EPS,
      zoomBelowTitleRow: Math.max(title.bottom, count.bottom) <= zoom.y + EPS,
      zoomTopFromActionsTop: Math.round(zoom.y - actions.y),
      closeIsLast: Math.round(actions.right - close.right),
      headerOverflow: await page.locator(".md-preview__header").evaluate((el) => el.scrollWidth - el.clientWidth),
      pageOverflow: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    }).toEqual({
      headerHeight,
      titleTextHeight,
      nameIsCut: true,
      countOnFirstLine: true,
      countRightOfTitle: true,
      countInsideHeader: true,
      zoomBelowTitleRow: true,
      zoomTopFromActionsTop: 0,
      closeIsLast: 0,
      headerOverflow: 0,
      pageOverflow: 0,
    });
  });
}

// Paging changes the image without a remount, so a zoom set on one item must
// not carry over: the next item opens at 100% in a frame of ITS OWN 100%
// height, not the previous item's held height. Item 2 is the short wide
// 1600×400 image (360px frame, held by min-height), item 3 a 1000×1600 portrait.
const PAGING_FRAMES = [
  { width: 1440, height: 900, via: "button", shortFrame: 360, tallFrame: 630 },
  { width: 390, height: 844, via: "ArrowRight", shortFrame: 360, tallFrame: 454 },
] as const;
for (const { width, height, via, shortFrame, tallFrame } of PAGING_FRAMES) {
  test(`${width}x${height}: paging (${via}) from a zoomed-out image opens the next at 100% in its own frame height`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height });
    await mount(<ImageZoomPagerStory mixedSizes />);
    const cmp = page.locator("body");
    const wrap = page.locator(".md-preview__image-wrap");
    const readout = page.locator(".md-preview__zoom-readout");
    const frameHeight = async () => Math.round((await rect(wrap)).height);
    await expect.poll(async () => (await geometry(wrap)).image.right - (await geometry(wrap)).image.left).toBeGreaterThan(100);
    expect(await frameHeight()).toBe(shortFrame);

    for (let i = 0; i < 2; i++) await cmp.getByRole("button", { name: "縮小" }).click();
    await expect(readout).toHaveText("50%");
    expect(await frameHeight()).toBe(shortFrame);

    if (via === "button") await page.locator(".md-preview__pager--next").click();
    else await page.keyboard.press("ArrowRight");
    await expect(page.locator(".md-preview__pager-count")).toHaveText("3 / 5");
    await expect(readout).toHaveText("100%");
    await expect.poll(frameHeight).toBe(tallFrame);

    for (let i = 0; i < 2; i++) await cmp.getByRole("button", { name: "縮小" }).click();
    await expect(readout).toHaveText("50%");
    expect(await frameHeight()).toBe(tallFrame);
  });
}

// The page behind is held by the shell's document scroll pin, so `scrollY`
// cannot tell these cases apart; `defaultPrevented` is what shows who took
// the wheel.
test("the wheel scrolls a zoomed image, and zooms only with Ctrl or ⌘ held", async ({ mount, page }) => {
  const { cmp, wrap } = await mountStory(mount, page);
  const readout = cmp.locator(".md-preview__zoom-readout");
  const scrollTop = () => wrap.evaluate((el) => el.scrollTop);
  await page.evaluate(() => {
    const w = window as unknown as { wheelPrevented: boolean[] };
    w.wheelPrevented = [];
    window.addEventListener("wheel", (e) => w.wheelPrevented.push(e.defaultPrevented));
  });
  const takePrevented = () => page.evaluate(() => {
    const w = window as unknown as { wheelPrevented: boolean[] };
    return w.wheelPrevented.splice(0);
  });
  const hoverImage = async () => {
    const box = (await wrap.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
  };

  await hoverImage();
  for (let i = 0; i < 2; i++) await page.mouse.wheel(0, 120);
  await expect.poll(async () => (await takePrevented()).length).toBeGreaterThan(0);
  await expect(readout).toHaveText("100%");

  await zoomTo400(cmp);
  await hoverImage();
  await wrap.evaluate((el) => { el.scrollTop = 0; });
  await page.mouse.wheel(0, 120);
  await expect.poll(scrollTop).toBeGreaterThan(0);
  await expect.poll(async () => {
    await page.mouse.wheel(0, 3000);
    return wrap.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  }).toBeLessThanOrEqual(1);
  await expect(readout).toHaveText("400%");
  expect(await takePrevented()).not.toContain(true);

  for (const [key, shown] of [["Control", "375%"], ["Meta", "350%"]] as const) {
    await page.keyboard.down(key);
    await page.mouse.wheel(0, 120);
    await page.keyboard.up(key);
    await expect(readout).toHaveText(shown);
    expect(await takePrevented()).toEqual([true]);
  }
});

// A resize moves the 100% box, so the zoom factor has to be recomputed against
// the NEW fit or the readout starts lying. Measured before the fix: 300% at
// 900x700 stayed 2154px wide after shrinking to 500x420, where the true fit is
// ~394px — a real ~5.5x still calling itself 300%. The transform version did
// not drift this way, so this is a regression guard, not a nicety.
test("the zoom factor survives a window resize instead of drifting", async ({ mount, page }) => {
  const { cmp, wrap } = await mountStory(mount, page);
  for (let i = 0; i < 8; i++) await cmp.getByRole("button", { name: "放大" }).click();
  await expect(cmp.getByText("300%")).toBeVisible();

  await page.setViewportSize({ width: 500, height: 420 });
  // Settle: the resize listener re-measures and React re-renders off that.
  await expect.poll(async () => Math.round((await geometry(wrap)).image.right - (await geometry(wrap)).image.left))
    .toBeLessThan(2000);

  const after = await geometry(wrap);
  const painted = after.image.right - after.image.left;
  // The honest 100% width at THIS viewport, read straight off the element with
  // its inline size stripped — the same box the component claims to zoom from.
  const fitNow = await wrap.evaluate((el) => {
    const img = el.querySelector("img.md-preview__image") as HTMLImageElement;
    const keep = { w: img.style.width, h: img.style.height, mw: img.style.maxWidth, mh: img.style.maxHeight };
    img.style.width = ""; img.style.height = ""; img.style.maxWidth = ""; img.style.maxHeight = "";
    const w = img.getBoundingClientRect().width;
    img.style.width = keep.w; img.style.height = keep.h; img.style.maxWidth = keep.mw; img.style.maxHeight = keep.mh;
    return w;
  });

  await expect(cmp.getByText("300%")).toBeVisible();
  expect(painted / fitNow, "what is painted must still be 3x the CURRENT fit box").toBeCloseTo(3, 1);
});

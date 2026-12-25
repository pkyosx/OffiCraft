// GUARD — the share dialog opened from the preview header fits the screen at
// every width: nothing scrolls sideways, a long name wraps inside the title,
// a long link is cut with an ellipsis inside its field, the copy and QR Code icons
// beside it are as tall as it, and the share icon is the same size as the icon buttons
// beside it. On a phone the header puts the name on its own line below the
// icons. The ✕ stays at the top right on both pages, beside a title that wraps.
// The whole QR page shows without scrolling, a long name takes two lines there,
// and a module is a whole number of pixels, 3 or more.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Page } from "@playwright/test";
import { ShareLinkDialogStory } from "./stories/ShareLinkDialogStory";

const LONG_SHARE_NAME =
  "2026-Q4-客戶交付清單與驗收紀錄-final-final-v12-extraordinarily-long-filename-for-sharing.md";

const TEXT = {
  zh: {
    share: "分享",
    title: `分享「${LONG_SHARE_NAME}」`,
    hint: "任何取得此連結的人皆可檢視，無須登入。",
    copy: "複製連結",
    close: "關閉",
  },
  en: {
    share: "Share",
    title: `Share "${LONG_SHARE_NAME}"`,
    hint: "Anyone with this link can view it. No sign-in required.",
    copy: "Copy link",
    close: "Close",
  },
} as const;

/** The test page is on localhost, where the dialog offers no QR code; this
 * reopens it at a public address, still served by the test server. */
async function atPublicStation(page: Page, origin = "https://studio.example") {
  const local = new URL(page.url());
  await page.route(`${origin}/**`, async (route) => {
    const { pathname, search } = new URL(route.request().url());
    await route.fulfill({ response: await route.fetch({ url: local.origin + pathname + search }) });
  });
  await page.goto(origin + local.pathname);
}

for (const width of [320, 390, 1440]) {
  for (const language of ["zh", "en"] as const) {
    test(`${width} ${language}: the share dialog fits, wraps the title and truncates the link`, async ({
      mount,
      page,
    }) => {
      const s = TEXT[language];
      await page.setViewportSize({ width, height: 844 });
      await atPublicStation(page);
      await page.evaluate((l) => localStorage.setItem("oc.language", l), language);
      await mount(<ShareLinkDialogStory name={LONG_SHARE_NAME} />);
      const share = page.getByRole("button", { name: s.share, exact: true });
      await expect(share).toBeVisible();
      await page.evaluate(() => document.fonts.ready);

      const shareBox = (await share.boundingBox())!;
      for (const neighbour of [".md-preview__new-tab", "a.md-preview__download"]) {
        const box = (await page.locator(neighbour).boundingBox())!;
        expect(shareBox.width, `share icon width matches ${neighbour}`).toBe(box.width);
        expect(shareBox.height, `share icon height matches ${neighbour}`).toBe(box.height);
        expect(Math.abs(shareBox.y - box.y), `share icon sits on the row of ${neighbour}`).toBeLessThanOrEqual(0.5);
      }

      const head = await page.evaluate(() => {
        const header = document.querySelector(".md-preview__header")!;
        const name = document.querySelector(".md-preview__title-text")!;
        const r = (el: Element) => el.getBoundingClientRect();
        const icons = [...document.querySelectorAll(".md-preview__actions > *")].map((el) => r(el).toJSON());
        const close = r(document.querySelector(".md-preview__close")!);
        const lh = parseFloat(getComputedStyle(name).lineHeight);
        return {
          header: r(header).toJSON(),
          headerScroll: header.scrollWidth,
          headerClient: header.clientWidth,
          name: r(name).toJSON(),
          nameBox: r(document.querySelector(".md-preview__title")!).toJSON(),
          nameLines: Math.round(r(name).height / lh),
          nameClipped: name.scrollHeight > name.clientHeight || name.scrollWidth > name.clientWidth,
          icons,
          iconsTop: Math.min(...icons.map((b) => b.top)),
          iconsBottom: Math.max(...icons.map((b) => b.bottom)),
          iconsRight: Math.max(...icons.map((b) => b.right)),
          closeRight: close.right,
        };
      });
      expect(head.headerScroll, "the header does not scroll sideways").toBe(head.headerClient);
      expect(head.closeRight, "× is the right-most control").toBe(head.iconsRight);
      for (const icon of head.icons) {
        expect(icon.left).toBeGreaterThanOrEqual(head.header.left);
        expect(icon.right).toBeLessThanOrEqual(head.header.right);
      }
      if (width <= 720) {
        expect(head.nameClipped, "control: the name is too long to show in full").toBe(true);
        expect(head.name.top, "the name sits below the icon row").toBeGreaterThanOrEqual(head.iconsBottom);
        expect(head.nameBox.width, "the name takes the header's width").toBeGreaterThanOrEqual(head.header.width * 0.9);
        expect(head.nameLines, "the name wraps to two lines, then ellipsises").toBe(2);
      } else {
        expect(head.name.top, "the name stays on the icon row").toBeLessThan(head.iconsBottom);
        expect(head.name.bottom).toBeGreaterThan(head.iconsTop);
        expect(head.name.right).toBeLessThanOrEqual(Math.min(...head.icons.map((b) => b.left)));
      }

      await share.click();
      const dialog = page.getByTestId("share-link-dialog");
      await expect(dialog).toBeVisible();
      await expect(dialog.locator(".confirm-modal__title")).toHaveText(s.title);
      await expect(dialog.locator(".share-link__hint")).toHaveText(s.hint);
      await expect(dialog.getByRole("button", { name: s.copy, exact: true })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "QR Code", exact: true })).toBeVisible();
      await expect(dialog.getByRole("button", { name: s.close, exact: true })).toBeVisible();
      const url = dialog.getByTestId("share-link-url");
      await expect(url).toHaveValue(/\?sig=/);

      const m = await page.evaluate(() => {
        const box = document.querySelector(".confirm-modal__box")!;
        const title = document.querySelector(".confirm-modal__title")!;
        const field = document.querySelector<HTMLInputElement>(".share-link__url")!;
        const r = (el: Element) => el.getBoundingClientRect();
        const lh = parseFloat(getComputedStyle(title).lineHeight);
        return {
          docScroll: document.documentElement.scrollWidth,
          docClient: document.documentElement.clientWidth,
          boxScroll: box.scrollWidth,
          boxClient: box.clientWidth,
          box: r(box).toJSON(),
          title: r(title).toJSON(),
          titleLines: Math.round(r(title).height / lh),
          field: r(field).toJSON(),
          close: r(document.querySelector(".share-link__head > .share-link__icon-btn")!).toJSON(),
          qrIcon: r(document.querySelector('.share-link__row > [aria-label="QR Code"]')!).toJSON(),
          copy: r(document.querySelector('[data-testid="share-link-copy"]')!).toJSON(),
          fieldScroll: field.scrollWidth,
          fieldClient: field.clientWidth,
          fieldOverflow: getComputedStyle(field).textOverflow,
          viewport: window.innerWidth,
        };
      });
      expect(m.docScroll, "the page does not scroll sideways").toBe(m.docClient);
      expect(m.boxScroll, "the dialog box does not scroll sideways").toBe(m.boxClient);
      expect(m.box.left).toBeGreaterThanOrEqual(0);
      expect(m.box.right).toBeLessThanOrEqual(m.viewport);
      expect(m.titleLines, "a long name wraps onto more lines instead of overflowing").toBeGreaterThan(1);
      expect(m.title.right).toBeLessThanOrEqual(m.close.left);
      expect(m.close.top, "✕ is at the top, above where the title wraps to").toBe(m.title.top);
      expect(m.close.right, "and at the right edge").toBeCloseTo(m.qrIcon.right, 0);
      expect(m.fieldScroll, "control: the link is longer than its field").toBeGreaterThan(m.fieldClient);
      expect(m.fieldOverflow).toBe("ellipsis");
      expect(m.field.left).toBeGreaterThanOrEqual(m.box.left);
      expect(m.copy.left, "the copy icon is right of the link").toBeGreaterThan(m.field.right);
      expect([m.copy.top, m.copy.height], "and as tall as it").toEqual([m.field.top, m.field.height]);
      expect(m.qrIcon.left, "then the QR Code icon").toBeGreaterThan(m.copy.right);
      expect([m.qrIcon.top, m.qrIcon.height], "the same height").toEqual([m.field.top, m.field.height]);

      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(page.locator(".md-preview")).toHaveCount(1);
    });
  }
}

/** The story's own link is a common length; the other makes the largest code. */
const ORIGINS = {
  usual: "https://studio.example",
  largest: `https://${"s".repeat(60)}.${"t".repeat(60)}.${"u".repeat(20)}.example`,
};
const SCREENS = [
  [320, 568, "usual"],
  [320, 568, "largest"],
  [390, 844, "usual"],
  [390, 844, "largest"],
  [844, 390, "usual"],
  [844, 390, "largest"],
  [1440, 900, "usual"],
  [1440, 900, "largest"],
] as const;

for (const [width, height, size] of SCREENS) {
  test(`${width}x${height}, ${size} code: the whole QR page shows without scrolling`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height });
    await atPublicStation(page, ORIGINS[size]);
    await mount(<ShareLinkDialogStory name={LONG_SHARE_NAME} />);
    await page.getByRole("button", { name: "分享", exact: true }).click();
    await page.getByRole("button", { name: "QR Code", exact: true }).click();
    await expect(page.locator(".share-link__qr svg")).toBeVisible();
    const m = await page.evaluate(() => {
      const r = (el: Element) => el.getBoundingClientRect().toJSON();
      const box = document.querySelector(".confirm-modal__box")!;
      const svg = document.querySelector<SVGSVGElement>(".share-link__qr svg")!;
      return {
        scrollsX: box.scrollWidth - box.clientWidth,
        scrollsY: box.scrollHeight - box.clientHeight,
        box: r(box),
        svg: r(svg),
        span: svg.viewBox.baseVal.width,
        titleText: r(document.querySelector(".share-link__title-clamp")!),
        titleLine: parseFloat(getComputedStyle(document.querySelector(".share-link__title-clamp")!).lineHeight),
        buttons: [...box.querySelectorAll("button")].map(r),
      };
    });
    if (size === "largest") expect(m.span, "control: this is the largest code").toBe(77);
    expect(m.scrollsX).toBe(0);
    expect(m.scrollsY).toBe(0);
    expect(m.box.top).toBeGreaterThanOrEqual(0);
    expect(m.box.bottom).toBeLessThanOrEqual(height);
    expect(m.box.left).toBeGreaterThanOrEqual(0);
    expect(m.box.right).toBeLessThanOrEqual(width);

    const perModule = m.svg.width / m.span;
    expect(perModule).toBeCloseTo(Math.round(perModule), 3);
    expect(Math.round(perModule)).toBeGreaterThanOrEqual(3);
    expect(m.svg.height).toBeCloseTo(m.svg.width, 3);
    if (width === 1440) expect(m.svg.width, "about 300 px on a desktop").toBeGreaterThanOrEqual(260);
    expect(m.svg.width).toBeLessThanOrEqual(320);
    expect(Math.abs(m.svg.left + m.svg.right - m.box.left - m.box.right), "centred").toBeLessThanOrEqual(2);

    const [back, close] = m.buttons;
    expect(m.buttons).toHaveLength(2);
    expect(Math.round(m.titleText.height / m.titleLine), "a long name takes two lines, then ellipsises").toBe(2);
    expect(m.titleText.left).toBeGreaterThanOrEqual(back.right);
    expect(m.titleText.right).toBeLessThanOrEqual(close.left);
    expect(back.top).toBe(close.top);
    expect(m.svg.top).toBeGreaterThanOrEqual(Math.max(m.titleText.bottom, close.bottom));
  });
}

test.describe("on a touch screen", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the copy icon shows no hover look under a finger", async ({ mount, page }) => {
    await atPublicStation(page);
    await mount(<ShareLinkDialogStory name="a.md" />);
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
    await page.getByRole("button", { name: "分享", exact: true }).tap();
    const icon = page.getByRole("button", { name: "複製連結", exact: true });
    await icon.hover();
    // Read together and once: a retrying assertion can pass after the hover ends.
    const seen = await icon.evaluate((el) => [el.matches(":hover"), getComputedStyle(el).backgroundColor]);
    expect(seen).toEqual([true, "rgba(0, 0, 0, 0)"]);
  });
});

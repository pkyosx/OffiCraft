// GUARD — the share dialog opened from the preview header fits the screen at
// every width: nothing scrolls sideways, a long name wraps inside the title,
// a long link is cut with an ellipsis inside its field, and the share icon is
// the same size as the icon buttons beside it.
import { test, expect } from "@playwright/experimental-ct-react";
import { ShareLinkDialogStory } from "./stories/ShareLinkDialogStory";

const LONG_SHARE_NAME =
  "2026-Q4-客戶交付清單與驗收紀錄-final-final-v12-extraordinarily-long-filename-for-sharing.md";

const TEXT = {
  zh: {
    share: "分享",
    title: `分享「${LONG_SHARE_NAME}」`,
    hint: "拿到連結的人不用登入就能看。",
    copy: "複製連結",
    close: "關閉",
  },
  en: {
    share: "Share",
    title: `Share "${LONG_SHARE_NAME}"`,
    hint: "Anyone with the link can view it without signing in.",
    copy: "Copy link",
    close: "Close",
  },
} as const;

for (const width of [320, 390, 1440]) {
  for (const language of ["zh", "en"] as const) {
    test(`${width} ${language}: the share dialog fits, wraps the title and truncates the link`, async ({
      mount,
      page,
    }) => {
      const s = TEXT[language];
      await page.setViewportSize({ width, height: 844 });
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

      await share.click();
      const dialog = page.getByTestId("share-link-dialog");
      await expect(dialog).toBeVisible();
      await expect(dialog.locator(".confirm-modal__title")).toHaveText(s.title);
      await expect(dialog.locator(".share-link__hint")).toHaveText(s.hint);
      await expect(dialog.getByTestId("share-link-copy")).toHaveText(s.copy);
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
      expect(m.title.right).toBeLessThanOrEqual(m.box.right);
      expect(m.fieldScroll, "control: the link is longer than its field").toBeGreaterThan(m.fieldClient);
      expect(m.fieldOverflow).toBe("ellipsis");
      expect(m.field.left).toBeGreaterThanOrEqual(m.box.left);
      expect(m.field.right).toBeLessThanOrEqual(m.box.right);

      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(page.locator(".md-preview")).toHaveCount(1);
    });
  }
}

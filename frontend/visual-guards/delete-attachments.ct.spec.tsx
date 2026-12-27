// GUARD — deleting attachments fits the screen: the gallery's selection bar and
// its deleted rows, the delete dialog with long names and many places, the
// preview header with one more button, and the row a deleted file leaves in chat,
// on a reply card and among a task's artifacts. jsdom sees none of these boxes.
import { expect, test } from "@playwright/experimental-ct-react";
import type { Locator, Page } from "@playwright/test";
import { DeletedFilesStory, GalleryStory, PreviewStory } from "./stories/DeleteAttachmentsStory";

const TEXT = {
  zh: { select: "選取", del: "刪除", deleteFile: "刪除檔案", restore: /^復原/ },
  en: { select: "Select", del: "Delete", deleteFile: "Delete file", restore: /^Restore/ },
} as const;

type Box = { x: number; y: number; width: number; height: number };
const boxOf = async (l: Locator): Promise<Box> => (await l.boundingBox())!;
const right = (b: Box) => b.x + b.width;
const bottom = (b: Box) => b.y + b.height;

function expectInside(inner: Box, outer: Box, what: string) {
  expect(inner.x, `${what}: left`).toBeGreaterThanOrEqual(outer.x - 0.5);
  expect(right(inner), `${what}: right`).toBeLessThanOrEqual(right(outer) + 0.5);
  expect(inner.y, `${what}: top`).toBeGreaterThanOrEqual(outer.y - 0.5);
  expect(bottom(inner), `${what}: bottom`).toBeLessThanOrEqual(bottom(outer) + 0.5);
}

/** The label of a button stays on one line inside the button. */
async function expectOneLine(button: Locator, what: string) {
  const lines = await button.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const tops = [...range.getClientRects()].filter((r) => r.width > 0).map((r) => r.top + r.height / 2);
    return { spread: Math.max(...tops) - Math.min(...tops), over: el.scrollWidth - el.clientWidth };
  });
  expect(lines.spread, `${what}: one line`).toBeLessThanOrEqual(3);
  expect(lines.over, `${what}: not cut`).toBeLessThanOrEqual(0);
}

async function expectNoSidewaysScroll(page: Page, selector: string) {
  const over = await page.evaluate(
    (s) =>
      [document.documentElement, ...document.querySelectorAll(s)].map((el) => el.scrollWidth - el.clientWidth),
    selector,
  );
  expect(over.length, `${selector} is on screen`).toBeGreaterThan(1);
  expect(Math.max(...over), `${selector}: no sideways scroll`).toBeLessThanOrEqual(0);
}

for (const width of [320, 390, 1440]) {
  for (const language of ["zh", "en"] as const) {
    for (const spacing of ["0", "0.5px"]) {
      const s = TEXT[language];
      test.describe(`${width} ${language} spacing ${spacing}`, () => {
        test.beforeEach(async ({ page }) => {
          await page.setViewportSize({ width, height: 700 });
          await page.evaluate((l) => localStorage.setItem("oc.language", l), language);
          await page.addStyleTag({ content: `* { letter-spacing: ${spacing}; }` });
        });

        test("the gallery's selection bar stays in the panel and the list scrolls above it", async ({ mount, page }) => {
          await mount(<GalleryStory />);
          const panel = page.locator(".chat__gallery");
          const select = page.getByRole("button", { name: s.select, exact: true });
          await expect(select).toBeVisible();
          await expectOneLine(select, "select");
          const [selectBox, closeBox] = [await boxOf(select), await boxOf(page.locator(".chat__gallery-close"))];
          expect(right(selectBox), "select is left of ×").toBeLessThanOrEqual(closeBox.x + 0.5);

          await select.click();
          const list = page.locator(".chat__gallery-list");
          const bar = page.locator(".chat__gallery-actions");
          const [panelBox, listBox, barBox] = [await boxOf(panel), await boxOf(list), await boxOf(bar)];
          expect(bottom(barBox), "the bar is at the panel's foot").toBeCloseTo(bottom(panelBox), 0);
          expect(bottom(listBox), "the list ends at the bar").toBeLessThanOrEqual(barBox.y + 0.5);
          expect(await list.evaluate((el) => el.scrollHeight - el.clientHeight), "the list scrolls").toBeGreaterThan(0);
          const del = bar.getByRole("button", { name: s.del });
          expectInside(await boxOf(del), barBox, "delete");
          await expectOneLine(del, "delete");

          // Rows line up whether or not they hold a deleted file.
          const rows = page.locator(".chat__gallery-item");
          const gone = rows.nth(1);
          await expect(gone.locator(".deleted-file")).toHaveCount(1);
          const [row0, row1] = [await boxOf(rows.nth(0)), await boxOf(gone)];
          const [check0, check1] = [
            await boxOf(rows.nth(0).locator(".chat__gallery-check")),
            await boxOf(gone.locator(".chat__gallery-check")),
          ];
          expect(check0.width).toBe(16);
          expect(check1.x - row1.x, "the checkboxes line up").toBeCloseTo(check0.x - row0.x, 0);
          const icon = await boxOf(gone.locator(".chat__gallery-fileicon"));
          const thumb = await boxOf(rows.nth(0).locator(".chat__gallery-thumb"));
          expect(icon.x).toBeCloseTo(thumb.x, 0);
          const restore = gone.getByRole("button", { name: s.restore });
          expectInside(await boxOf(restore), row1, "restore");
          await expectOneLine(restore, "restore");
          expect(right(await boxOf(gone.locator(".deleted-file__text"))), "text ends before restore").toBeLessThanOrEqual(
            (await boxOf(restore)).x + 0.5,
          );
          await expectNoSidewaysScroll(page, ".chat__gallery, .chat__gallery-list");
        });

        for (const kind of ["text", "image"] as const) {
          test(`the ${kind} preview's header holds every button`, async ({ mount, page }) => {
            await mount(<PreviewStory kind={kind} />);
            const del = page.getByRole("button", { name: s.deleteFile });
            const download = page.locator("a.md-preview__download");
            await expect(page.locator(".md-preview__new-tab")).toBeVisible();
            const [d, dl, close, header] = [
              await boxOf(del),
              await boxOf(download),
              await boxOf(page.locator(".md-preview__close")),
              await boxOf(page.locator(".md-preview__header")),
            ];
            expect([d.width, d.height], "the size of its neighbour").toEqual([dl.width, dl.height]);
            expect(d.y, "on its neighbour's row").toBeCloseTo(dl.y, 0);
            expect(d.x, "right after download").toBeGreaterThan(right(dl) - 0.5);
            expect(d.x - right(dl)).toBeLessThanOrEqual(8.5);
            expect(close.x, "× stays last").toBeGreaterThanOrEqual(right(d) - 0.5);
            expectInside(close, header, "×");
            const all = page.locator(".md-preview__actions > *, .md-preview__zoom");
            for (const el of await all.all()) {
              const b = await boxOf(el);
              expectInside(b, header, "a control");
              expect(b.y + b.height / 2, "one row of controls").toBeCloseTo(d.y + d.height / 2, 0);
            }
            await expectNoSidewaysScroll(page, ".md-preview__panel, .md-preview__header");
          });
        }

        test("the delete dialog fits, wraps long names, and reaches its buttons past many places", async ({ mount, page }) => {
          await mount(<PreviewStory kind="text" />);
          await page.getByRole("button", { name: s.deleteFile }).click();
          const box = page.locator(".confirm-modal__box");
          await expect(page.locator(".attachment-delete__places li")).toHaveCount(42);
          expectInside(await boxOf(box), { x: 0, y: 0, width, height: 700 }, "dialog");
          await expectNoSidewaysScroll(page, ".confirm-modal__box, .confirm-modal__body");
          const boxed = await boxOf(box);
          for (const el of await page.locator(".confirm-modal__title, .attachment-delete__places li").all()) {
            const b = await boxOf(el);
            expect(right(b), "text stays in the dialog").toBeLessThanOrEqual(right(boxed));
          }
          const confirm = page.getByTestId("attachment-delete-confirm");
          await confirm.scrollIntoViewIfNeeded();
          expectInside(await boxOf(confirm), boxed, "delete");
          // The dialog covers the preview it was opened from.
          const hit = await boxOf(confirm);
          expect(
            await page.evaluate(
              ([x, y]) => document.elementFromPoint(x!, y!)?.closest("button")?.getAttribute("data-testid"),
              [hit.x + hit.width / 2, hit.y + hit.height / 2],
            ),
          ).toBe("attachment-delete-confirm");
        });

        test("a deleted file's row fits its box in chat, on a card and among artifacts", async ({ mount, page }) => {
          await mount(<DeletedFilesStory />);
          await page.locator(".task-card__title").click();
          await page.getByTestId("task-artifacts-badge").click();
          await expect(page.locator(".task-artifacts .deleted-file")).toHaveCount(1);
          await expect(page.locator(".deleted-file")).toHaveCount(10);
          for (const row of await page.locator(".deleted-file-box").all()) {
            const box = await boxOf(row);
            const text = await boxOf(row.locator(".deleted-file__text"));
            expectInside(text, box, "text");
            expect(text.width, "the text keeps room to be read").toBeGreaterThan(60);
            const status = row.locator(".deleted-file__status");
            expect(await status.evaluate((el) => el.scrollWidth - el.clientWidth), "status not cut").toBeLessThanOrEqual(0);
            const restore = row.getByRole("button", { name: s.restore });
            if ((await restore.count()) === 0) continue;
            const button = await boxOf(restore);
            expectInside(button, box, "restore");
            await expectOneLine(restore, "restore");
            expect(right(text), "text ends before restore").toBeLessThanOrEqual(button.x + 0.5);
          }
          for (const bubble of await page.locator(".chat__msg-bubble").all()) {
            for (const row of await bubble.locator(".chat__msg-file").all()) {
              expectInside(await boxOf(row), await boxOf(bubble), "row in its bubble");
            }
          }
          await expectNoSidewaysScroll(page, ".chat__messages, .chat__msg-bubble, .reply-card, .task-artifacts");
        });
      });
    }
  }
}

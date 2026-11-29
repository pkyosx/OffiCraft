// GUARD — an empty message box draws its placeholder on one line at card body
// size, cut with an ellipsis, however long the recipient's name; the field's
// typed text stays ≥16px on touch (iOS zooms the page on focus below that).
// A placeholder has no DOM box, so "one line" is read from the painted pixels:
// the rows inside the textarea that differ from its background.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Locator } from "@playwright/test";
import { ChatMentionStory } from "./stories/ChatMentionStory";
import { TaskCardMentionStory, ReplyCardMentionStory } from "./stories/ComposerMentionStory";

const LONG_NAME = "GF Seth Builder Extraordinarily Long Recipient 名字很長的收件人";
const PLACEHOLDER_PX = 13;

const composers = [
  {
    name: "chat composer",
    story: (width: number) => <ChatMentionStory withRoster={width > 720} peerName={LONG_NAME} />,
    input: ".chat__composer-row textarea.chat__input",
    carriesName: true,
  },
  {
    name: "task card message box",
    story: () => <TaskCardMentionStory executorName={LONG_NAME} />,
    input: '[data-testid="task-msg-input"]',
    carriesName: true,
  },
  {
    name: "reply card answer box",
    story: () => <ReplyCardMentionStory />,
    input: ".reply-composer textarea.chat__input",
    carriesName: false,
  },
];

async function placeholderGeometry(input: Locator) {
  const png = (await input.screenshot()).toString("base64");
  return input.evaluate(async (el: HTMLTextAreaElement, png) => {
    const cs = getComputedStyle(el);
    const ph = getComputedStyle(el, "::placeholder");
    const px = (v: string) => parseFloat(v) || 0;
    const img = new Image();
    img.src = `data:image/png;base64,${png}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const scale = img.width / el.getBoundingClientRect().width;
    const x0 = Math.ceil((px(cs.borderLeftWidth) + px(cs.paddingLeft) - 2) * scale);
    const x1 = Math.floor(img.width - (px(cs.borderRightWidth) + px(cs.paddingRight) - 2) * scale);
    const y0 = Math.ceil((px(cs.borderTopWidth) + 1) * scale);
    const y1 = Math.floor(img.height - (px(cs.borderBottomWidth) + 1) * scale);
    const data = ctx.getImageData(0, 0, img.width, img.height).data;
    const at = (x: number, y: number) => {
      const i = (y * img.width + x) * 4;
      return [data[i], data[i + 1], data[i + 2]];
    };
    const bg = at(Math.floor(img.width / 2), y1 - 1);
    const inkRows: number[] = [];
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const p = at(x, y);
        if (Math.abs(p[0] - bg[0]) + Math.abs(p[1] - bg[1]) + Math.abs(p[2] - bg[2]) > 60) {
          inkRows.push(y / scale);
          break;
        }
      }
    }
    const measure = document.createElement("canvas").getContext("2d")!;
    measure.font = `${ph.fontSize} ${cs.fontFamily}`;
    return {
      placeholder: el.placeholder,
      fieldFontPx: px(cs.fontSize),
      placeholderFontPx: px(ph.fontSize),
      lineHeight: px(cs.lineHeight),
      contentTop: px(cs.borderTopWidth) + px(cs.paddingTop),
      contentWidth: el.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight),
      placeholderWidth: measure.measureText(el.placeholder).width,
      inkTop: inkRows.length ? inkRows[0] : null,
      inkBottom: inkRows.length ? inkRows[inkRows.length - 1] : null,
    };
  }, png);
}

for (const width of [320, 390, 1440]) {
  const touch = width < 720;
  test.describe(`width ${width}`, () => {
    test.use({ hasTouch: touch });

    for (const language of ["zh", "en"] as const) {
      for (const c of composers) {
        test(`${c.name}, ${language}: the placeholder is one ${PLACEHOLDER_PX}px line and typed text keeps its size`, async ({
          mount,
          page,
        }) => {
          await page.setViewportSize({ width, height: 844 });
          await page.evaluate((l) => localStorage.setItem("oc.language", l), language);
          const cmp = await mount(c.story(width));
          const input = cmp.locator(c.input);
          await expect(input).toBeVisible();
          await page.evaluate(() => document.fonts.ready);

          const g = await placeholderGeometry(input);
          if (c.carriesName) {
            expect(g.placeholder, "the accessible placeholder keeps the whole name").toContain(LONG_NAME);
            if (touch) {
              expect(g.placeholderWidth, "control: the placeholder is wider than the box").toBeGreaterThan(g.contentWidth);
            }
          }
          expect(g.placeholderFontPx, "placeholder at card body size").toBe(PLACEHOLDER_PX);
          expect(g.inkTop, "control: the placeholder is painted").not.toBeNull();
          expect(g.inkBottom! - g.inkTop!, "placeholder ink spans one line").toBeLessThanOrEqual(g.lineHeight);
          expect(g.inkTop!, "placeholder starts on the first line").toBeGreaterThanOrEqual(g.contentTop - 1);
          expect(g.inkBottom!, "placeholder ends on the first line").toBeLessThanOrEqual(g.contentTop + g.lineHeight + 1);

          if (touch) {
            expect(g.fieldFontPx, "typed text ≥16px on touch (iOS focus zoom)").toBeGreaterThanOrEqual(16);
          } else {
            expect(g.fieldFontPx, "desktop typed text keeps the composer's 14px").toBe(14);
          }
          await input.fill("hi");
          expect(
            await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
            "typing does not change the field's size",
          ).toBe(g.fieldFontPx);
        });
      }
    }
  });
}

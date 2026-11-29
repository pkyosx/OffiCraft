// GUARD — an empty message box draws its placeholder on one line at card body
// size, cut with an ellipsis, however long the recipient's name; the field's
// typed text stays ≥16px on touch (iOS zooms the page on focus below that).
// A placeholder has no DOM box; Chromium counts it in the textarea's
// scrollHeight, so "one line" is the content height equalling one line-height.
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

function placeholderGeometry(input: Locator) {
  return input.evaluate((el: HTMLTextAreaElement) => {
    const cs = getComputedStyle(el);
    const ph = getComputedStyle(el, "::placeholder");
    const px = (v: string) => parseFloat(v) || 0;
    const measure = document.createElement("canvas").getContext("2d")!;
    measure.font = `${ph.fontSize} ${cs.fontFamily}`;
    return {
      placeholder: el.placeholder,
      fieldFontPx: px(cs.fontSize),
      placeholderFontPx: px(ph.fontSize),
      lineHeight: px(cs.lineHeight),
      contentHeight: el.scrollHeight - px(cs.paddingTop) - px(cs.paddingBottom),
      contentWidth: el.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight),
      placeholderWidth: measure.measureText(el.placeholder).width,
      placeholderWhiteSpace: ph.whiteSpace,
      placeholderTextOverflow: ph.textOverflow,
      fieldTextOverflow: cs.textOverflow,
    };
  });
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
          expect(g.contentHeight, "the empty field's content is one line").toBe(g.lineHeight);
          expect(g.placeholderWhiteSpace, "the placeholder does not wrap").toBe("nowrap");
          expect(g.placeholderTextOverflow, "the placeholder ends in an ellipsis (WebKit)").toBe("ellipsis");
          expect(g.fieldTextOverflow, "the empty field ends in an ellipsis (Chromium)").toBe("ellipsis");

          if (touch) {
            expect(g.fieldFontPx, "typed text ≥16px on touch (iOS focus zoom)").toBeGreaterThanOrEqual(16);
          } else {
            expect(g.fieldFontPx, "desktop typed text keeps the composer's 14px").toBe(14);
          }
          await input.fill("hi");
          const typed = await input.evaluate((el) => {
            const cs = getComputedStyle(el);
            return { fontPx: parseFloat(cs.fontSize), textOverflow: cs.textOverflow };
          });
          expect(typed.fontPx, "typing does not change the field's size").toBe(g.fieldFontPx);
          expect(typed.textOverflow, "typed text is never cut with an ellipsis").toBe("clip");
        });
      }
    }
  });
}

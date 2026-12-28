// Where a reply card's 送出 stands, on every face that has an answer box: on a row of
// its own under the text box, at the right end, with the icon and the word, and with
// 取消 on the same line where there is something to go back to. The paperclip and the
// text box share the row above and fill it. jsdom lays nothing out.
import { expect, test } from "@playwright/experimental-ct-react";
import type { Locator } from "@playwright/test";
import { ExternalAnsweredCardStory, ExternalAskChangeStory, ExternalAskStory } from "./stories/ExternalReplyCardStory";
import { ReplyMultiSelectStory } from "./stories/ReplyMultiSelectStory";
import { TaskCardReplyCardStory } from "./stories/TaskCardReplyCardStory";

async function expectSendRow(card: Locator, { cancel = false, clip = true, word = "送出" } = {}) {
  await expect(card.locator(".chat__send")).toHaveText(word);
  await expect(card.locator(".reply-card__cancel")).toHaveCount(cancel ? 1 : 0);
  const at = await card.locator(".reply-composer").evaluate((el) => {
    const box = (selector: string) => {
      const part = el.querySelector(selector);
      if (!part) return null;
      const { left, right, top, bottom, width, height } = part.getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    };
    const { left, right } = el.getBoundingClientRect();
    return {
      left,
      right,
      row: box(".chat__composer-row")!,
      clip: box(".chat__attach"),
      text: box("textarea")!,
      send: box(".chat__send")!,
      icon: box(".chat__send svg")!,
      cancel: box(".reply-card__cancel"),
      clipped: el.querySelector(".chat__send")!.scrollWidth - el.querySelector(".chat__send")!.clientWidth,
    };
  });
  expect(at.send.top, "under the text box").toBeGreaterThanOrEqual(at.row.bottom);
  expect(Math.abs(at.send.right - at.right), "at the right end").toBeLessThanOrEqual(1);
  expect(at.send.height).toBeCloseTo(40, 0);
  expect(at.icon.width, "the icon beside the word").toBeGreaterThan(10);
  expect(at.clipped, "the whole word").toBe(0);
  expect(Math.abs(at.row.left - at.left) + Math.abs(at.row.right - at.right), "the row above is full width").toBeLessThanOrEqual(1);
  expect(at.right - at.text.right, "nothing stands after the text box").toBeLessThan(10);
  expect(at.clip === null).toBe(!clip);
  if (at.cancel) {
    const middle = (box: { top: number; bottom: number }) => (box.top + box.bottom) / 2;
    expect(Math.abs(middle(at.cancel) - middle(at.send)), "取消 on the same line").toBeLessThanOrEqual(1);
    expect(at.cancel.right).toBeLessThanOrEqual(at.send.left);
    expect(at.cancel.left).toBeGreaterThanOrEqual(at.left);
  }
}

for (const width of [390, 1280]) {
  test.describe(`width ${width}`, () => {
    test.beforeEach(({ page }) => page.setViewportSize({ width, height: 1400 }));

    test("a waiting card, single and multi", async ({ mount }) => {
      const cmp = await mount(<ReplyMultiSelectStory />);
      await expectSendRow(cmp.getByTestId("card-single"));
      await expectSendRow(cmp.getByTestId("card-multi"));
    });

    test("a card in a task's step, in English", async ({ mount }) => {
      const cmp = await mount(<TaskCardReplyCardStory language="en" />);
      await cmp.locator(".task-card__title").first().click();
      const card = cmp.getByTestId("task-reply-card");
      await card.locator(".reply-card__summary").click();
      await expectSendRow(card, { word: "Send" });
    });

    test("另行決定 on an external card, and 重新決定 once a card is answered", async ({ mount }) => {
      const cmp = await mount(<ExternalAnsweredCardStory />);
      await cmp.locator("header").click({ position: { x: 3, y: 3 } });
      const card = cmp.page().getByTestId("task-reply-card");
      await cmp.getByRole("button", { name: "另行決定" }).click();
      await expectSendRow(card, { cancel: true });
      await cmp.page().waitForTimeout(700);
      await cmp.getByTestId("reply-option").first().click();
      await cmp.getByRole("button", { name: "送出" }).click();
      await cmp.getByRole("button", { name: "查看當初選項" }).click();
      await cmp.getByRole("button", { name: "重新決定" }).click();
      await expectSendRow(card, { cancel: true });
    });

    test("the page someone outside answers on, and their 重新決定 there", async ({ mount }) => {
      const cmp = await mount(<ExternalAskStory />);
      await expectSendRow(cmp.getByTestId("ask-card"));
      await cmp.unmount();
      const changing = await mount(<ExternalAskChangeStory />);
      await changing.getByRole("button", { name: "重新決定" }).click();
      await expectSendRow(changing.getByTestId("ask-card"), { cancel: true, clip: false });
    });
  });
}

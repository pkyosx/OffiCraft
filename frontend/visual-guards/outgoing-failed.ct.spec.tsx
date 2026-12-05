// A sent chat message and a reply-card answer, sending and failed: the file
// chip, its size or 未送出 line, and the resend button must stay inside the
// thread / the card at a phone and a desktop width, with a filename long
// enough to push them out if nothing truncates it; a failed message with no
// file says 未送出 beside its resend, a failed image shows its thumbnail, and a
// sending image carries its upload ring on the thumbnail.
// While a file uploads its bubble keeps one width and height, so the thread
// does not jitter as the percent climbs.
// On a touch screen, which has no hover, a failed message on a task card
// keeps its 刪除 showing.
// A reader at the bottom of the thread stays there while a message with a file
// is sent: through sending, sent and failed-then-resent, the newest row ends
// inside the thread and the 回到最新 arrow stays away. Those run in WebKit
// (@webkit): it moves the thread's scroll position when a row at the bottom is
// replaced or re-laid out, which Chromium does not.
// jsdom lays nothing out, so these are measured rectangles.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Locator, Page } from "@playwright/test";
import { OutgoingFailedStory } from "./stories/OutgoingFailedStory";
import { ChatOutgoingFollowStory } from "./stories/ChatOutgoingFollowStory";

type Box = { left: number; right: number; top: number; bottom: number };

async function box(l: Locator): Promise<Box> {
  return l.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  });
}

function expectInside(inner: Box, outer: Box, tag: string) {
  expect(inner.left, `${tag}: left`).toBeGreaterThanOrEqual(outer.left - 0.5);
  expect(inner.right, `${tag}: right`).toBeLessThanOrEqual(outer.right + 0.5);
}

for (const width of [390, 1440]) {
  test(`${width}px: the sending and failed chat rows and the failed answer keep chip, status and resend inside; a failed text-only one says 未送出, a failed image shows its thumbnail and a sending image's ring sits on its thumbnail`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 1200 });
    const cmp = await mount(<OutgoingFailedStory />);

    const thread = cmp.getByTestId("chat-messages");
    const threadBox = await box(thread);
    for (const state of ["sending", "failed"]) {
      const row = thread.locator(`[data-msg-id="out-${state}"]`);
      const bubble = row.locator(".chat__msg-bubble");
      const chip = row.getByTestId("outgoing-file");
      const bubbleBox = await box(bubble);
      expectInside(bubbleBox, threadBox, `${state} bubble`);
      expectInside(await box(chip), bubbleBox, `${state} chip`);
      const status = chip.locator(".outgoing-file__status");
      expectInside(await box(status), await box(chip), `${state} status line`);
      expect(await status.evaluate((el) => el.getClientRects().length), `${state}: one line`).toBe(1);
      const side = state === "failed" ? row.getByTestId("outgoing-resend") : row.getByTestId("outgoing-sending");
      const sideBox = await box(side);
      expectInside(sideBox, threadBox, `${state} side`);
      expect(sideBox.right, `${state}: the send state sits left of the bubble`).toBeLessThanOrEqual(bubbleBox.left + 0.5);
      expect(sideBox.bottom, `${state}: bottom-aligned with the bubble`).toBeLessThanOrEqual(bubbleBox.bottom + 0.5);
    }
    expect(
      await thread.evaluate((el) => el.scrollWidth - el.clientWidth),
      "the thread does not overflow sideways",
    ).toBeLessThanOrEqual(0);
    const textOnly = thread.locator('[data-msg-id="out-text"]');
    const unsent = textOnly.getByTestId("outgoing-unsent");
    await expect(unsent).toHaveText("未送出");
    const unsentBox = await box(unsent);
    const textBubble = await box(textOnly.locator(".chat__msg-bubble"));
    expectInside(unsentBox, threadBox, "未送出");
    expect(unsentBox.right, "未送出 sits left of the bubble").toBeLessThanOrEqual(textBubble.left + 0.5);
    expect(await unsent.evaluate((el) => el.getClientRects().length), "未送出: one line").toBe(1);
    const textResend = await box(textOnly.getByTestId("outgoing-resend"));
    expect(Math.abs(textResend.right - unsentBox.right), "未送出 sits over its resend").toBeLessThanOrEqual(8);

    const image = thread.locator('[data-msg-id="out-image"]');
    const imageBubble = await box(image.locator(".chat__msg-bubble"));
    const thumb = image.locator("img.chat__msg-image");
    await expect(thumb).toBeVisible();
    const thumbBox = await box(thumb);
    expectInside(thumbBox, imageBubble, "thumbnail");
    expect(thumbBox.bottom - thumbBox.top, "the chat thumbnail's height").toBe(220);
    const imageStatus = await box(image.locator(".outgoing-file__status"));
    expect(imageStatus.top, "未送出 sits under the thumbnail").toBeGreaterThanOrEqual(thumbBox.bottom - 0.5);
    expectInside(imageStatus, imageBubble, "thumbnail status");

    const sendingImage = thread.locator('[data-msg-id="out-image-sending"]');
    const sendingThumb = await box(sendingImage.locator("img.chat__msg-image"));
    const imageRing = sendingImage.getByRole("progressbar");
    await expect(imageRing).toHaveAttribute("aria-valuenow", "50");
    const imageRingBox = await box(imageRing);
    expectInside(imageRingBox, sendingThumb, "image ring");
    expect(imageRingBox.top, "image ring: top").toBeGreaterThanOrEqual(sendingThumb.top - 0.5);
    expect(imageRingBox.bottom, "image ring: bottom").toBeLessThanOrEqual(sendingThumb.bottom + 0.5);

    const resend = thread.locator('[data-msg-id="out-failed"]').getByTestId("outgoing-resend");
    const rb = await box(resend);
    expect([rb.right - rb.left, rb.bottom - rb.top]).toEqual([32, 32]);

    const card = cmp.getByTestId("card");
    await expect(card.locator('[data-testid="outgoing-answer"][data-state="failed"]')).toBeVisible();
    const cardBox = await box(card);
    const answer = await box(card.getByTestId("outgoing-answer"));
    const cardChip = await box(card.getByTestId("outgoing-file"));
    const cardResend = await box(card.getByTestId("outgoing-resend"));
    expectInside(answer, cardBox, "answer");
    expectInside(cardChip, cardBox, "answer chip");
    expectInside(cardResend, cardBox, "answer resend");
    expect(cardResend.left, "the resend button sits right of the chip").toBeGreaterThanOrEqual(cardChip.right - 0.5);
    expect(cardChip.top, "the chip sits under 你選的").toBeGreaterThanOrEqual(answer.bottom - 0.5);
    expect(
      await card.evaluate((el) => el.scrollWidth - el.clientWidth),
      "the card does not overflow sideways",
    ).toBeLessThanOrEqual(0);
    await expect(card.getByText("查看當初選項")).toBeVisible();
  });
}

test("390px: a sending file's bubble keeps one width and height at 5% and at 96%, with an 18×18 ring reading the percent and the file's name and total size", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 1200 });
  const seen: { bubble: Box; ring: Box; now: string | null; chip: string | null }[] = [];
  for (const uploadedBytes of [4500000, 85600000]) {
    const cmp = await mount(<OutgoingFailedStory uploadedBytes={uploadedBytes} />);
    const row = cmp.locator('[data-msg-id="out-progress"]');
    const ring = row.getByRole("progressbar", { name: "rec-0042.mp4" });
    await expect(ring).toBeVisible();
    seen.push({
      bubble: await box(row.locator(".chat__msg-bubble")),
      ring: await box(ring),
      now: await ring.getAttribute("aria-valuenow"),
      chip: await row.getByTestId("outgoing-file").textContent(),
    });
    await cmp.unmount();
  }
  const size = (b: Box) => [b.right - b.left, b.bottom - b.top];
  expect(size(seen[1].bubble), "the bubble at 96% is the size it was at 5%").toEqual(size(seen[0].bubble));
  expect(seen.map((s) => size(s.ring))).toEqual([
    [18, 18],
    [18, 18],
  ]);
  expect(seen.map((s) => s.now)).toEqual(["5", "96"]);
  expect(seen.map((s) => s.chip)).toEqual(["rec-0042.mp485.0 MB", "rec-0042.mp485.0 MB"]);
});

test.describe("touch", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 1200 } });

  test("390px touch: a failed message on a task card shows its 刪除 without a hover, inside the card", async ({
    mount,
    page,
  }) => {
    const cmp = await mount(<OutgoingFailedStory />);
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches), "control: a touch screen").toBe(true);

    const card = cmp.getByTestId("task-card");
    const row = card.locator('[data-msg-id="out-task"]');
    const toolbar = row.locator(".chat__msg-toolbar");
    await expect(toolbar).toHaveCSS("opacity", "1");
    await expect(toolbar).toHaveCSS("pointer-events", "auto");
    const del = row.getByRole("button", { name: "刪除" });
    await expect(del).toBeVisible();
    const delBox = await box(del);
    expectInside(delBox, await box(card), "刪除");
    expect(delBox.top, "刪除 is on screen").toBeGreaterThanOrEqual(0);
  });
});

async function expectNewestRowInView(cmp: Locator, tag: string) {
  const thread = cmp.locator(".chat__messages");
  await expect
    .poll(
      () =>
        thread.evaluate((el) => {
          const rows = el.querySelectorAll(".chat__msg");
          const last = rows[rows.length - 1].getBoundingClientRect();
          return last.bottom - el.getBoundingClientRect().bottom;
        }),
      { message: `${tag}: the newest row's bottom is inside the thread` },
    )
    .toBeLessThanOrEqual(0.5);
  await expect(cmp.getByTestId("chat-jump-latest"), `${tag}: no 回到最新 arrow`).toHaveCount(0);
}

async function sendWithFile(page: Page, cmp: Locator, uploads: number) {
  await cmp.locator(".chat__file-input").setInputFiles({
    name: "screen-recording.mp4",
    mimeType: "video/mp4",
    buffer: Buffer.alloc(4096),
  });
  await cmp.locator(".chat__input").fill("錄好的螢幕錄影傳給你，第 2 段開始是出錯的地方");
  await cmp.getByRole("button", { name: "送出" }).dispatchEvent("click");
  await expect.poll(() => page.evaluate(() => window.__outgoingFollow.uploads.length)).toBe(uploads);
}

for (const [width, touch] of [
  [390, true],
  [1440, false],
] as const) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: touch, isMobile: touch });

    test(`${width}px @webkit: sending a message with a file from the bottom of the thread keeps its newest row in view, sent or failed and resent`, async ({
      mount,
      page,
    }) => {
      const cmp = await mount(<ChatOutgoingFollowStory widthPx={width} heightPx={844} />);
      await expect(cmp.locator('[data-msg-id="F29"]')).toBeVisible();
      await expectNewestRowInView(cmp, "before sending");

      await sendWithFile(page, cmp, 1);
      await expect(cmp.locator('[data-testid="outgoing-message"][data-state="sending"]')).toBeVisible();
      await expectNewestRowInView(cmp, "sending");

      await page.evaluate(() => window.__outgoingFollow.uploads[0].reject(new Error("offline")));
      await expect(cmp.locator('[data-testid="outgoing-message"][data-state="failed"]')).toBeVisible();
      await expectNewestRowInView(cmp, "failed");

      await cmp.getByTestId("outgoing-resend").dispatchEvent("click");
      await expect.poll(() => page.evaluate(() => window.__outgoingFollow.uploads.length)).toBe(2);
      await page.evaluate(() => window.__outgoingFollow.uploads[1].resolve("att-1"));
      await expect(cmp.locator('[data-msg-id="P30"]')).toBeVisible();
      await expect(cmp.getByTestId("outgoing-message")).toHaveCount(0);
      await expectNewestRowInView(cmp, "resent");

      await sendWithFile(page, cmp, 3);
      await expectNewestRowInView(cmp, "sending again");
      await page.evaluate(() => window.__outgoingFollow.uploads[2].resolve("att-2"));
      await expect(cmp.locator('[data-msg-id="P31"]')).toBeVisible();
      await expect(cmp.getByTestId("outgoing-message")).toHaveCount(0);
      await expectNewestRowInView(cmp, "sent");
    });
  });
}

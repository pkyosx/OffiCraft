// Real-browser guard for the personal avatar editor: a default slot and one per
// activity state, at the owner's desktop (1440×790) and phone (390) widths.
// Writes evidence screenshots when AVATAR_EDITOR_SHOT_DIR is provided.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Locator, Page } from "@playwright/test";
import { AvatarEditorGridStory, AvatarEditorStory } from "./stories/AvatarEditorStory";
import { MEMBER_IMG } from "./stories/avatarKindImages";
import { WorkerDetailPanelIdentityStory } from "./stories/WorkerDetailPanelIdentityStory";

const SHOT_DIR =
  process.env.AVATAR_EDITOR_SHOT_DIR ?? "test-results/avatar-editor";
const PNG_FILE = {
  name: "member-avatar.png",
  mimeType: "image/png",
  buffer: Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]),
};
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1440, height: 790 },
];

function defaultSlot(editor: Locator): Locator {
  return editor.getByRole("group", { name: "預設" });
}

async function upload(editor: Locator) {
  await defaultSlot(editor).locator('input[type="file"]').setInputFiles(PNG_FILE);
}

async function expectNoHorizontalOverflow(page: Page, box: Locator, width: number) {
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  const b = await box.boundingBox();
  expect(b, "guarded box").not.toBeNull();
  expect(b!.x).toBeGreaterThanOrEqual(-1);
  expect(b!.x + b!.width).toBeLessThanOrEqual(width + 1);
}

for (const viewport of VIEWPORTS) {
  const { width } = viewport;

  test(`width ${width}: avatar editor covers success, loading, error, and keyboard focus`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize(viewport);
    const cmp = await mount(<AvatarEditorStory />);

    const success = cmp.getByTestId("success-editor");
    await expect(defaultSlot(success).locator(".avatar__img")).toHaveCount(0);

    // The visually hidden native input must not create an invisible keyboard
    // stop. Tab lands on the visible action and its production focus ring paints.
    await page.keyboard.press("Tab");
    const visibleUpload = defaultSlot(success).locator("button.avatar-editor__button");
    await expect(visibleUpload).toBeFocused();
    await expect(visibleUpload).toHaveCSS("outline-style", "solid");

    await upload(success);
    await expect(defaultSlot(success).locator(".avatar__img")).toHaveAttribute(
      "src",
      MEMBER_IMG,
    );
    await expect(
      defaultSlot(success).locator("button.avatar-editor__button--remove"),
    ).toBeVisible();

    const loading = cmp.getByTestId("loading-editor");
    await upload(loading);
    const loadingButton = defaultSlot(loading).locator("button.avatar-editor__button");
    await expect(loadingButton).toHaveText("處理中…");
    await expect(loadingButton).toBeDisabled();

    const error = cmp.getByTestId("error-editor");
    await upload(error);
    await expect(error.getByRole("alert")).toHaveText(
      "頭像儲存失敗，請稍後重試",
    );
    await expect(
      defaultSlot(error).locator("button.avatar-editor__button"),
    ).toBeEnabled();

    await expectNoHorizontalOverflow(page, page.getByTestId("avatar-editor-matrix"), width);
    await page.screenshot({
      path: `${SHOT_DIR}/avatar-editor-${width}.png`,
      fullPage: true,
    });
  });

  test(`width ${width}: the four slots sit in one row on a computer and two rows of two on a phone, each inside the card`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize(viewport);
    await mount(<AvatarEditorGridStory />);
    const card = page.getByTestId("avatar-editor-card");
    const slots = card.locator(".avatar-editor__slot");
    await expect(slots).toHaveCount(4);
    const boxes = [];
    for (let i = 0; i < 4; i++) boxes.push((await slots.nth(i).boundingBox())!);
    const rows = new Map<number, number[]>();
    for (const b of boxes) {
      const top = Math.round(b.y);
      rows.set(top, [...(rows.get(top) ?? []), b.x]);
    }
    const shape = [...rows.values()].map((xs) => xs.length);
    expect(shape).toEqual(width < 720 ? [2, 2] : [4]);
    for (const xs of rows.values()) {
      expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    }
    const cardBox = (await card.boundingBox())!;
    for (const b of boxes) {
      expect(b.x).toBeGreaterThanOrEqual(cardBox.x - 1);
      expect(b.x + b.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 1);
    }
    const empty = card.getByRole("group", { name: "閒置" }).locator(".avatar-editor__empty");
    const emptyBox = (await empty.boundingBox())!;
    expect([Math.round(emptyBox.width), Math.round(emptyBox.height)]).toEqual([52, 52]);
    await expect(empty).toHaveCSS("border-top-style", "dashed");
    await expectNoHorizontalOverflow(page, card, width);
    await page.screenshot({
      path: `${SHOT_DIR}/avatar-editor-grid-${width}.png`,
      fullPage: true,
    });
  });
}

for (const viewport of VIEWPORTS) {
  const { width } = viewport;

  test(`width ${width}: the upload badge on the real worker detail avatar opens the four slots in a 頭像 dialog without overflow`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize(viewport);
    const cmp = await mount(<WorkerDetailPanelIdentityStory />);
    await expect(page.getByTestId("avatar-editor")).toHaveCount(0);

    const avatar = cmp.locator(".mp-identity .presence-avatar");
    const badge = avatar.getByRole("button", { name: "設定頭像" });
    await expect(badge).toBeVisible();
    const avatarBox = (await avatar.locator(".avatar").boundingBox())!;
    const badgeBox = (await badge.boundingBox())!;
    expect(Math.round(badgeBox.width)).toBeGreaterThanOrEqual(22);
    expect(badgeBox.x + badgeBox.width / 2).toBeLessThan(avatarBox.x + avatarBox.width / 2);
    expect(badgeBox.y + badgeBox.height / 2).toBeGreaterThan(avatarBox.y + avatarBox.height / 2);
    const dotBox = (await avatar.locator(".presence-avatar__dot").boundingBox())!;
    expect(badgeBox.x + badgeBox.width).toBeLessThan(dotBox.x);
    const cardBox = (await cmp.locator(".mp-identity").boundingBox())!;
    const hitLeft = badgeBox.x - 5;
    expect(hitLeft).toBeGreaterThanOrEqual(cardBox.x);
    expect(badgeBox.y + badgeBox.height + 5).toBeLessThanOrEqual(cardBox.y + cardBox.height);
    expect(
      await page.evaluate(
        ({ x, y }) => !!document.elementFromPoint(x, y)?.closest(".avatar-settings__open"),
        { x: hitLeft + 1, y: badgeBox.y + badgeBox.height / 2 },
      ),
    ).toBe(true);
    await expectNoHorizontalOverflow(page, cmp.locator(".mp-identity"), width);
    await page.screenshot({ path: `${SHOT_DIR}/avatar-badge-panel-${width}.png` });

    await badge.click();
    const dialog = page.getByRole("dialog", { name: "頭像" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toBeFocused();
    const box = dialog.locator(".avatar-settings__box");
    const slots = box.locator(".avatar-editor__slot");
    await expect(slots).toHaveCount(4);
    const boxBounds = (await box.boundingBox())!;
    const rows = new Map<number, number>();
    for (let i = 0; i < 4; i++) {
      const b = (await slots.nth(i).boundingBox())!;
      rows.set(Math.round(b.y), (rows.get(Math.round(b.y)) ?? 0) + 1);
      expect(b.x).toBeGreaterThanOrEqual(boxBounds.x - 1);
      expect(b.x + b.width).toBeLessThanOrEqual(boxBounds.x + boxBounds.width + 1);
      expect(b.y + b.height).toBeLessThanOrEqual(boxBounds.y + boxBounds.height + 1);
    }
    expect([...rows.values()]).toEqual(width < 720 ? [2, 2] : [4]);
    expect(await box.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await expectNoHorizontalOverflow(page, box, width);
    await page.screenshot({ path: `${SHOT_DIR}/avatar-badge-dialog-${width}.png` });

    await upload(dialog);
    await expect(defaultSlot(dialog).getByRole("button", { name: "更換", exact: true })).toBeEnabled();

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(badge).toBeFocused();
    await expect(badge).toHaveCSS("outline-style", "solid");

    await badge.click();
    await page.mouse.click(4, 4);
    await expect(page.getByRole("dialog", { name: "頭像" })).toHaveCount(0);
  });
}

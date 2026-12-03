// Real-browser guard for the personal avatar editor: a default slot and one per
// activity state, at the owner's desktop (1440×790) and phone (390) widths.
// Writes evidence screenshots when AVATAR_EDITOR_SHOT_DIR is provided.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Locator, Page } from "@playwright/test";
import { AvatarEditorFitStory, AvatarEditorGridStory, AvatarEditorStory } from "./stories/AvatarEditorStory";
import { MEMBER_IMG } from "./stories/avatarKindImages";
import { WorkerDetailPanelIdentityStory } from "./stories/WorkerDetailPanelIdentityStory";
import { expectCentredIn } from "./centred";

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

  test(`width ${width}: avatar editor covers success, loading, error (clearing the picked file so the same one can be picked again), and keyboard focus`, async ({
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
    await expect(defaultSlot(error).locator('input[type="file"]')).toHaveValue("");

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

  test(`width ${width}: the real worker detail avatar centres its picture or fallback glyph, and clicking it opens the four slots in a 頭像 dialog without overflow`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize(viewport);
    const cmp = await mount(<WorkerDetailPanelIdentityStory />);
    await expect(page.getByTestId("avatar-editor")).toHaveCount(0);

    const avatar = cmp.locator(".mp-identity .presence-avatar");
    const avatarButton = avatar.getByRole("button", { name: "設定頭像" });
    await expect(avatarButton).toBeVisible();
    // The button IS the 52px avatar: same box, nothing painted beside it.
    const avatarBox = (await avatar.locator(".avatar").boundingBox())!;
    const buttonBox = (await avatarButton.boundingBox())!;
    expect([buttonBox.x, buttonBox.y, buttonBox.width, buttonBox.height].map(Math.round)).toEqual(
      [avatarBox.x, avatarBox.y, 52, 52].map(Math.round),
    );
    await expectCentredIn(avatarButton, "img.avatar__img", `[${width}px] the picture`);
    await expectNoHorizontalOverflow(page, cmp.locator(".mp-identity"), width);
    await page.screenshot({ path: `${SHOT_DIR}/avatar-button-panel-${width}.png` });

    await page.mouse.click(avatarBox.x + avatarBox.width / 2, avatarBox.y + avatarBox.height / 2);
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
    await page.screenshot({ path: `${SHOT_DIR}/avatar-button-dialog-${width}.png` });

    await upload(dialog);
    await expect(defaultSlot(dialog).getByRole("button", { name: "更換", exact: true })).toBeEnabled();

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(avatarButton).toBeFocused();
    await expect(avatarButton).toHaveCSS("outline-style", "solid");

    await avatarButton.click();
    await page.mouse.click(4, 4);
    await expect(page.getByRole("dialog", { name: "頭像" })).toHaveCount(0);

    await cmp.update(<WorkerDetailPanelIdentityStory avatarUrl="" />);
    await expect(avatarButton.locator("svg.avatar__glyph")).toBeVisible();
    await expectCentredIn(avatarButton, "svg.avatar__glyph", `[${width}px] the fallback glyph`);
  });
}

/** Random pixels, red in the left half and blue in the right half, so the
 * result cannot be compressed under the limit and its orientation is visible. */
async function noiseImage(page: Page, mime: string, width: number, height: number, name: string) {
  const base64 = await page.evaluate(
    async ({ mime, width, height }) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d")!;
      const pixels = ctx.createImageData(width, height);
      for (let i = 0; i < pixels.data.length; i += 4) {
        const left = (i / 4) % width < width / 2;
        const value = 128 + Math.floor(Math.random() * 128);
        pixels.data[i] = left ? value : Math.floor(Math.random() * 64);
        pixels.data[i + 1] = Math.floor(Math.random() * 64);
        pixels.data[i + 2] = left ? Math.floor(Math.random() * 64) : value;
        pixels.data[i + 3] = 255;
      }
      ctx.putImageData(pixels, 0, 0);
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), mime, 1));
      if (blob.type !== mime) throw new Error(`browser produced ${blob.type}`);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (const b of bytes) binary += String.fromCharCode(b);
      return btoa(binary);
    },
    { mime, width, height },
  );
  return { name, mimeType: mime, buffer: Buffer.from(base64, "base64") };
}

/** Inserts an EXIF APP1 segment saying "rotate 90° clockwise to display". */
function withExifRotation(jpeg: Buffer): Buffer {
  const tiff = Buffer.from([
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01,
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
  const payload = Buffer.concat([Buffer.from("Exif\0\0", "binary"), tiff]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(payload.length + 2);
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1]), length, payload, jpeg.subarray(2)]);
}

const MAGIC: Record<string, (head: string) => boolean> = {
  "image/jpeg": (head) => head.startsWith("ffd8ff"),
  "image/webp": (head) => head.startsWith("52494646") && head.slice(16, 24) === "57454250",
  "image/png": (head) => head.startsWith("89504e47"),
};

test("an over-limit photo is cropped square, downsized and uploaded within 256 KiB as bytes matching its type", async ({
  mount,
  page,
}) => {
  const cmp = await mount(<AvatarEditorFitStory />);
  const photo = await noiseImage(page, "image/jpeg", 1600, 1000, "photo.jpg");
  const cases = [
    {
      editor: "member-editor",
      slot: "工作中",
      file: { ...photo, buffer: withExifRotation(photo.buffer) },
      state: "busy",
      type: "image/jpeg",
      corners: ["red", "red", "blue"],
    },
    {
      editor: "owner-editor",
      slot: "預設",
      file: await noiseImage(page, "image/png", 1600, 600, "shot.png"),
      state: null,
      type: "image/webp",
      corners: ["red", "blue", "red"],
    },
  ];
  for (const c of cases) {
    expect(c.file.buffer.length).toBeGreaterThan(256 * 1024);
    await cmp
      .getByTestId(c.editor)
      .getByRole("group", { name: c.slot })
      .locator('input[type="file"]')
      .setInputFiles(c.file);
    const received = cmp.getByTestId(`${c.editor}-received`);
    await expect(received).not.toBeEmpty({ timeout: 15_000 });
    const got = JSON.parse((await received.textContent())!);
    expect(got.size).toBeLessThanOrEqual(256 * 1024);
    expect(got.width).toBe(got.height);
    expect(got.width).toBeLessThanOrEqual(512);
    expect(got.type).toBe(c.type);
    expect(MAGIC[got.type](got.head), got.head).toBe(true);
    expect(got.name.endsWith(c.type === "image/jpeg" ? ".jpg" : ".webp")).toBe(true);
    expect(got.state).toBe(c.state);
    expect(got.corners).toEqual(c.corners);
  }
});

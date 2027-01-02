// The topbar at phone widths: the OffiCraft wordmark and the right-hand
// buttons share one row, the page never scrolls sideways, and the wordmark
// shrinks whole (same proportions, nothing cut off) rather than pushing the
// buttons out. On a desktop too, the wordmark is never taller than those
// buttons. The account button wears the shown theme's Owner picture at 20x20,
// vertically centred with the icon buttons beside it. Under a theme without
// one it draws the circle-user line icon on the same centre, with the same line
// colour and line width as those buttons, at 18px: a little larger than their
// 16px icons so its circle does not read smaller than they do (owner
// rc-2fe18120e4b8, rc-8da268c2d976). Mounted on the real App so the measured
// markup is the shipped one; jsdom has no layout, so this lives in real Chromium.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Locator, Page } from "@playwright/test";
import { NavTabsNarrowStory } from "./stories/NavTabsNarrowStory";
import { OWNER_IMG } from "./stories/avatarKindImages";
import { expectCentredIn } from "./centred";

// The notification bell hides when no service worker registers or the browser
// has refused notifications, which is how headless Chromium starts. Stubbing
// both keeps the widest right-hand row (refresh, bell, settings, profile) under
// test.
async function showPushBell(page: Page) {
  const stub = () => {
    const subscription = {
      endpoint: "https://push.example.com/one",
      expirationTime: null,
      getKey: () => new ArrayBuffer(8),
      unsubscribe: async () => {
        current = null;
        return true;
      },
    };
    let current: typeof subscription | null = null;
    Object.defineProperty(navigator.serviceWorker, "register", {
      configurable: true,
      value: async () => ({
        pushManager: {
          getSubscription: async () => current,
          subscribe: async () => (current = subscription),
        },
      }),
    });
    Object.defineProperty(Notification, "permission", {
      configurable: true,
      get: () => "default",
    });
    Notification.requestPermission = async () => "granted";
  };
  await page.addInitScript(stub);
  await page.evaluate(stub);
}

async function measure(page: Page) {
  return await page.evaluate(() => {
    const q = (s: string) => document.querySelector(s) as Element;
    const rect = (el: Element) => el.getBoundingClientRect();
    const doc = document.scrollingElement as HTMLElement;
    const topbar = q(".topbar") as HTMLElement;
    const button = rect(q(".topbar__logo"));
    const svg = rect(q(".topbar .brand-logo"));
    const letters = rect(q('.topbar .brand-logo [data-part="letters"]'));
    const actions = rect(q(".topbar__actions"));
    const iconButton = rect(q(".topbar__actions .icon-btn"));
    const pill = rect(q(".profile-pill"));
    const slot = rect(q(".profile-pill__avatar"));
    const picture = document.querySelector(".profile-pill__avatar img") as HTMLImageElement | null;
    const icon = document.querySelector(".profile-pill__avatar > svg");
    const centreY = (r: DOMRect) => (r.top + r.bottom) / 2;
    const centreX = (r: DOMRect) => (r.left + r.right) / 2;
    const glyph = (s: string) => {
      const svg = q(s);
      const width = rect(svg).width;
      const style = getComputedStyle(svg);
      return { width, color: style.stroke, line: (parseFloat(style.strokeWidth) * width) / 24 };
    };
    return {
      page: { scroll: doc.scrollWidth, client: doc.clientWidth },
      topbar: { scroll: topbar.scrollWidth, client: topbar.clientWidth },
      viewport: window.innerWidth,
      button: { left: button.left, right: button.right },
      svg: { left: svg.left, right: svg.right, top: svg.top, bottom: svg.bottom, height: svg.height },
      letters: {
        left: letters.left,
        right: letters.right,
        top: letters.top,
        bottom: letters.bottom,
        ratio: letters.width / letters.height,
      },
      actionsLeft: actions.left,
      actionsRight: actions.right,
      iconButtonHeight: iconButton.height,
      buttonGlyph: glyph(".topbar__actions .icon-btn svg"),
      accountGlyph: icon ? glyph(".profile-pill__avatar > svg") : null,
      account: {
        pillHeight: pill.height,
        inset: slot.left - pill.left,
        slot: { width: slot.width, height: slot.height, offCentreY: centreY(slot) - centreY(iconButton) },
        picture: picture && {
          src: picture.getAttribute("src"),
          loaded: picture.complete && picture.naturalWidth > 0,
          width: rect(picture).width,
          height: rect(picture).height,
          offCentreX: centreX(rect(picture)) - centreX(slot),
          offCentreY: centreY(rect(picture)) - centreY(iconButton),
        },
        icon: icon && {
          offCentreX: centreX(rect(icon)) - centreX(slot),
          offCentreY: centreY(rect(icon)) - centreY(iconButton),
        },
      },
    };
  });
}

type Measure = Awaited<ReturnType<typeof measure>>;

function expectAccountSlot(m: Measure, at: string) {
  expect(m.account.pillHeight, `${at} the account button's frame changed height`).toBe(34);
  expect(m.account.inset, `${at} the account picture's slot moved inside the button`).toBe(7);
  expect([m.account.slot.width, m.account.slot.height], `${at} the account picture's slot`).toEqual([20, 20]);
  expect(Math.abs(m.account.slot.offCentreY), `${at} the account slot sits off the icon buttons' centre`).toBeLessThanOrEqual(0.5);
}

function expectLineIcon(m: Measure, at: string) {
  expectAccountSlot(m, at);
  expect(m.account.picture, `${at} the account button draws a picture without a theme Owner image`).toBeNull();
  expect(m.accountGlyph?.width, `${at} the account icon is not 18px`).toBe(18);
  expect(m.accountGlyph?.color, `${at} the account icon's line colour differs`).toBe(m.buttonGlyph.color);
  expect(m.accountGlyph?.line, `${at} the account icon's line width differs`).toBeCloseTo(m.buttonGlyph.line, 2);
  expect(Math.abs(m.account.icon!.offCentreX), `${at} the account icon is off its slot's centre`).toBeLessThanOrEqual(0.5);
  expect(Math.abs(m.account.icon!.offCentreY), `${at} the account icon is off the icon buttons' centre`).toBeLessThanOrEqual(0.5);
}

for (const width of [1440, 390, 320]) {
  test(`the account button wears the theme's Owner picture at 20x20, centred with the icon buttons @${width}`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await showPushBell(page);
    const cmp = await mount(<NavTabsNarrowStory ownerAvatar />);
    await expect(cmp.getByRole("button", { name: "開啟通知" })).toBeVisible();
    const picture = page.locator(".profile-pill__avatar img.avatar__img");
    await expect(picture).toHaveAttribute("src", OWNER_IMG);
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    const m = await measure(page);
    console.log(`@${width} account ` + JSON.stringify(m.account));
    const at = `[${width}px]`;

    expectAccountSlot(m, at);
    expect(m.accountGlyph, `${at} the line icon is drawn beside the Owner picture`).toBeNull();
    expect(m.account.picture?.loaded, `${at} the Owner picture did not load`).toBe(true);
    expect([m.account.picture?.width, m.account.picture?.height], `${at} the Owner picture's size`).toEqual([20, 20]);
    expect(Math.abs(m.account.picture!.offCentreX), `${at} the Owner picture is off its slot's centre`).toBeLessThanOrEqual(0.5);
    expect(Math.abs(m.account.picture!.offCentreY), `${at} the Owner picture is off the icon buttons' centre`).toBeLessThanOrEqual(0.5);
    expect(m.page.scroll, `${at} the page scrolls sideways`).toBeLessThanOrEqual(m.page.client);
    expect(m.topbar.scroll, `${at} the topbar overflows`).toBeLessThanOrEqual(m.topbar.client);
    expect(m.actionsRight, `${at} the right-hand buttons run off screen`).toBeLessThanOrEqual(m.viewport);
  });
}

for (const width of [390, 430]) {
  test(`the account button wears the owner's personal avatar at 20x20, and the account menu's 40px avatar opens the 頭像 dialog with its upload and remove inside the screen @${width}`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await mount(<NavTabsNarrowStory personalAvatar />);
    const picture = page.locator(".profile-pill__avatar img.avatar__img");
    await expect(picture).toHaveAttribute("src", /^blob:/);
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    const m = await measure(page);
    const at = `[${width}px]`;
    expectAccountSlot(m, at);
    expect([m.account.picture?.width, m.account.picture?.height], `${at} the personal picture's size`).toEqual([20, 20]);

    await page.locator(".profile-pill").click();
    const avatarButton = page.getByRole("button", { name: "設定頭像" });
    await expect(avatarButton.locator("img.avatar__img")).toHaveAttribute("src", /^blob:/);
    const box = await avatarButton.boundingBox();
    expect([box?.width, box?.height], `${at} the avatar button's tap target`).toEqual([40, 40]);
    const menuPicture = await avatarButton.locator(".avatar").boundingBox();
    expect([menuPicture?.width, menuPicture?.height], `${at} the menu avatar fills its button`).toEqual([40, 40]);
    await expectCentredIn(avatarButton, "img.avatar__img", `${at} the menu picture`);

    await avatarButton.click();
    const dialog = page.getByRole("dialog", { name: "頭像" });
    const dialogBox = await dialog.locator(".avatar-settings__box").boundingBox();
    expect(dialogBox!.x, `${at} the dialog runs off the left edge`).toBeGreaterThanOrEqual(0);
    expect(dialogBox!.x + dialogBox!.width, `${at} the dialog runs off the right edge`).toBeLessThanOrEqual(width);
    for (const name of ["更換", "移除"]) {
      const b = await dialog.getByRole("button", { name, exact: true }).boundingBox();
      expect(b!.x, `${at} ${name} leaves the dialog`).toBeGreaterThanOrEqual(dialogBox!.x);
      expect(b!.x + b!.width, `${at} ${name} leaves the dialog`).toBeLessThanOrEqual(dialogBox!.x + dialogBox!.width);
    }
    const after = await measure(page);
    expect(after.page.scroll, `${at} the page scrolls sideways`).toBeLessThanOrEqual(after.page.client);

    await dialog.getByRole("button", { name: "移除", exact: true }).click();
    await expect(dialog.locator("img.avatar__img")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.locator(".profile-pill").click();
    await expect(avatarButton.locator("svg.avatar__glyph")).toBeVisible();
    await expectCentredIn(avatarButton, "svg.avatar__glyph", `${at} the menu's fallback glyph`);
  });
}

async function expectOnScreen(page: Page, box: Locator, at: string) {
  const b = (await box.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(b.x, `${at} runs off the left edge`).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width, `${at} runs off the right edge`).toBeLessThanOrEqual(viewport.width);
  expect(b.y + b.height, `${at} runs off the bottom edge`).toBeLessThanOrEqual(viewport.height);
  const m = await measure(page);
  expect(m.page.scroll, `${at} makes the page scroll sideways`).toBeLessThanOrEqual(m.page.client);
  return { right: b.x + b.width, top: b.y, actionsRight: m.actionsRight };
}

// 720 and 721 are the two sides of the breakpoint where the box stops hanging
// from the row's right edge and hangs from the bell.
for (const width of [320, 390, 430, 720, 721, 1440]) {
  test(`the bell's choices open inside the screen and its switches take a click @${width}`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await showPushBell(page);
    await mount(<NavTabsNarrowStory pushContactEmail="owner@example.com" />);
    await page.getByRole("button", { name: "開啟通知" }).click();

    const box = page.getByRole("dialog", { name: "這台裝置的通知" });
    const placed = await expectOnScreen(page, box, `[${width}px] the choices box`);
    const bell = page.getByRole("button", { name: "這台裝置的通知" });
    const bellBox = (await bell.boundingBox())!;
    expect(placed.top, `[${width}px] the box covers the bell`).toBeGreaterThanOrEqual(bellBox.y + bellBox.height);
    expect(placed.right, `[${width}px] the box's right edge`).toBeCloseTo(
      width <= 720 ? placed.actionsRight : bellBox.x + bellBox.width,
      0,
    );

    const cards = box.getByRole("switch", { name: "請示卡" });
    const messages = box.getByRole("switch", { name: "訊息" });
    await expect(cards).toBeChecked();
    await expect(messages).not.toBeChecked();
    await messages.click();
    await expect(messages).toBeChecked();
    await cards.click();
    await expect(cards).not.toBeChecked();
    await expect(messages).toBeChecked();

    await page.mouse.click(5, 800);
    await expect(box).toHaveCount(0);
  });

  test(`the bell's missing-email notice stays inside the screen @${width}`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 844 });
    await showPushBell(page);
    await mount(<NavTabsNarrowStory />);
    await page.getByRole("button", { name: "開啟通知" }).click();
    const notice = page.getByRole("alert").filter({ hasText: "通知信箱" });
    await expectOnScreen(page, notice, `[${width}px] the notice`);
    await notice.getByRole("button", { name: "關閉提示" }).click();
    await expect(notice).toHaveCount(0);
  });
}

for (const width of [320, 390]) {
  test(`the topbar fits the wordmark and its buttons on one row @${width}`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 844 });
    await showPushBell(page);
    const cmp = await mount(<NavTabsNarrowStory />);
    await expect(cmp.getByRole("button", { name: "開啟通知" })).toBeVisible();
    const desktop = await measure(page);
    expect(
      desktop.svg.height,
      "[1440px] the wordmark is taller than the right-hand buttons",
    ).toBeLessThan(desktop.iconButtonHeight);
    expectLineIcon(desktop, "[1440px]");

    await page.setViewportSize({ width, height: 844 });
    const m = await measure(page);
    console.log(`@${width} topbar ` + JSON.stringify(m));
    const at = `[${width}px]`;

    expectLineIcon(m, at);
    expect(m.page.scroll, `${at} the page scrolls sideways`).toBeLessThanOrEqual(m.page.client);
    expect(m.topbar.scroll, `${at} the topbar overflows`).toBeLessThanOrEqual(m.topbar.client);
    expect(m.actionsRight, `${at} the right-hand buttons run off screen`).toBeLessThanOrEqual(
      m.viewport,
    );
    expect(m.svg.right, `${at} the wordmark runs into the right-hand buttons`).toBeLessThanOrEqual(
      m.actionsLeft,
    );
    expect(m.svg.left, `${at} the wordmark starts off screen`).toBeGreaterThanOrEqual(0);
    expect(m.svg.height, `${at} the wordmark is taller than the right-hand buttons`).toBeLessThan(
      m.iconButtonHeight,
    );

    expect(m.svg.left, `${at} the wordmark spills out of its button`).toBeGreaterThanOrEqual(
      m.button.left - 0.5,
    );
    expect(m.svg.right, `${at} the wordmark spills out of its button`).toBeLessThanOrEqual(
      m.button.right + 0.5,
    );
    expect(m.letters.left, `${at} the letters are cut off`).toBeGreaterThanOrEqual(m.svg.left - 0.5);
    expect(m.letters.right, `${at} the letters are cut off`).toBeLessThanOrEqual(m.svg.right + 0.5);
    expect(m.letters.top, `${at} the letters are cut off`).toBeGreaterThanOrEqual(m.svg.top - 0.5);
    expect(m.letters.bottom, `${at} the letters are cut off`).toBeLessThanOrEqual(m.svg.bottom + 0.5);
    expect(m.letters.ratio, `${at} the wordmark is stretched`).toBeCloseTo(desktop.letters.ratio, 1);
    expect(
      m.letters.bottom - m.letters.top,
      `${at} the wordmark is drawn as tall as on a desktop`,
    ).toBeLessThan(desktop.letters.bottom - desktop.letters.top);
  });
}

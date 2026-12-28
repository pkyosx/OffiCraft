// External reply cards hold text by three people (the member, the person asked,
// the owner), any of which may be one long token. Asserted
// in a real browser: the answer page and the card's faces never widen the screen,
// every control stays inside it, and a touch-only screen draws none of a card's
// action buttons outside the 請示 page either. An external card's first line is laid
// out as an ordinary one's; an external card has one frame and tint in every state and
// wherever it is shown, and an ordinary card never has them; and an external card's settings are ordinary meta rows: whom it
// waits for with a pencil after the last word, and the switch that allows attachments.
// One press on 重新決定 or 取消 changes no answer: only a real browser repeats a held
// Enter on whatever has the focus, and gives a double click's second press to whatever
// has come under the pointer. The option of the answer being changed is tagged, and not
// painted as chosen. The face that reviews an answer keeps its box and both its buttons
// whole on the narrowest phone, in both languages, and so does a settled card what the
// owner added.
import { expect, test } from "@playwright/experimental-ct-react";
import type { Locator, Page } from "@playwright/test";
import {
  ExternalAnsweredCardStory,
  ExternalAskChangeStory,
  ExternalAskStory,
  ExternalChatCardsStory,
  ExternalDeskStory,
  ExternalSecretReviewStory,
  ExternalTaskCardsStory,
} from "./stories/ExternalReplyCardStory";

const measure = (page: Page) =>
  page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    outside: [...document.querySelectorAll<HTMLElement>("button, select, textarea, input, label, a")]
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && (r.left < -0.5 || r.right > window.innerWidth + 0.5))
      .map(({ el }) => el.className || el.tagName),
  }));

for (const width of [320, 390, 1280]) {
  test(`width ${width}: the answer page keeps every text and control inside the screen, scrolls from its top to its send button, and sits in the middle of a taller screen`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 600 });
    // Mounted on a full-height root, as index.html and global.css give the page.
    await page.addStyleTag({ content: "html, body, #root { height: 100%; margin: 0; }" });
    const cmp = await mount(<ExternalAskStory />);
    await cmp.getByRole("textbox").fill("y".repeat(300));
    await cmp.getByTestId("ask-file-input").setInputFiles([
      { name: `${"z".repeat(100)}.pdf`, mimeType: "application/pdf", buffer: Buffer.from("x") },
      { name: "plan.svg", mimeType: "image/svg+xml", buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"/>') },
    ]);
    await expect(cmp.locator(".chat__preview-image")).toHaveJSProperty("complete", true);
    await expect(cmp.getByRole("button", { name: "移除附件" })).toHaveCount(2);
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    const line = await cmp.locator(".chat__composer-row").evaluate((row) => {
      const at = row.getBoundingClientRect();
      const clip = row.querySelector(".chat__attach")!.getBoundingClientRect();
      const text = row.querySelector("textarea")!.getBoundingClientRect();
      return { inside: clip.left > at.left && clip.bottom <= at.bottom, before: clip.right <= text.left };
    });
    expect(line, "the paperclip stands in the box, before the text").toEqual({ inside: true, before: true });
    const host = cmp.locator(".ask__host");
    const card = cmp.getByTestId("ask-card");
    await cmp.evaluate((el) => (el.closest(".ask") ?? el).scrollTo(0, 0));
    expect((await host.boundingBox())!.y, "nothing above the start is out of reach").toBeGreaterThanOrEqual(0);
    const send = cmp.getByRole("button", { name: "送出" });
    await send.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect(send).toBeInViewport({ ratio: 1 });
    await send.click();
    await expect(cmp.getByTestId("ask-sent-file")).toHaveCount(2);
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    await cmp.getByRole("button", { name: "重新決定" }).click();
    await expect(cmp.getByRole("button", { name: "移除附件" })).toHaveCount(2);
    expect(await measure(page), "changing the answer").toEqual({ overflow: 0, outside: [] });
    await cmp.getByRole("button", { name: "取消" }).click();
    await page.setViewportSize({ width, height: 3000 });
    const above = (await host.boundingBox())!.y;
    const box = (await card.boundingBox())!;
    expect(Math.abs(above - (3000 - box.y - box.height))).toBeLessThan(10);
  });

  test(`width ${width}: the card before, while and after someone outside is asked, folded and open, stays inside the screen, and so do the row that changes whom it waits for and the window that asks`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const cmp = await mount(<ExternalTaskCardsStory />);
    const answered = cmp.locator('[data-reply-card-id="rc-answered"]').getByTestId("task-reply-card-expand");
    await expect(answered).toContainText("外部回覆");
    const row = (await answered.boundingBox())!;
    const tagBox = (await answered.locator(".reply-tag--pick").boundingBox())!;
    expect(tagBox.x + tagBox.width, "the mark that it is not the Owner's answer is whole").toBeLessThanOrEqual(row.x + row.width);
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    await answered.click();
    for (const id of ["rc-plain", "rc-asked", "rc-review"])
      await cmp.locator(`[data-reply-card-id="${id}"] header`).click({ position: { x: 3, y: 3 } });
    await expect(cmp.getByTestId("external-answer")).toHaveCount(2);
    await expect(cmp.getByRole("button", { name: `${"x".repeat(160)}.pdf` })).toHaveCount(2);
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    const firstLines = await cmp.locator(".reply-card__head").evaluateAll((heads) =>
      heads.map((head) => {
        const at = head.getBoundingClientRect();
        const card = head.parentElement!.getBoundingClientRect();
        const icon = head.querySelector('[data-testid="reply-status-icon"]')!.getBoundingClientRect();
        const id = head.querySelector('[data-testid="reply-card-id"]')!.getBoundingClientRect();
        return [at.left - card.left, at.top - card.top, icon.left - at.left, icon.width, id.left - at.left, id.top - at.top].map(Math.round);
      }),
    );
    expect(firstLines).toHaveLength(4);
    expect(new Set(firstLines.map(String)).size, `one first line for all: ${JSON.stringify(firstLines)}`).toBe(1);
    const inside = (box: Locator) =>
      box.evaluate((el) => {
        const at = el.getBoundingClientRect();
        const beyond = [...el.querySelectorAll("input, button, svg, label")].filter((part) => {
          const r = part.getBoundingClientRect();
          return r.width > 0 && (r.left < at.left || r.right > at.right);
        });
        return { sideways: el.scrollWidth - el.clientWidth, beyond: beyond.length };
      });
    for (const [id, action, window] of [
      ["rc-review", "revokeLink-card", "revoke-link-confirm"],
      ["rc-asked", "turnBack-card", "turn-back-confirm"],
    ]) {
      await cmp.locator(`[data-reply-card-id="${id}"]`).getByTestId(action).click();
      const question = page.getByTestId(window);
      expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
      expect(await inside(question.locator(".confirm-modal__box"))).toEqual({ sideways: 0, beyond: 0 });
      await question.getByRole("button", { name: "取消" }).click();
    }
    const asked = cmp.locator('[data-reply-card-id="rc-asked"]');
    await asked.getByTestId("external-waiting-for-edit").click();
    await expect(asked.getByRole("textbox", { name: "等待外部對象" })).toBeFocused();
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    expect(await inside(asked)).toEqual({ sideways: 0, beyond: 0 });
    const edited = await asked.getByTestId("external-waiting-for").evaluate((el) => {
      const of = (part: Element) => part.getBoundingClientRect();
      const middle = (r: DOMRect) => (r.top + r.bottom) / 2;
      const [label, input, apply, cancel] = [".card-meta__label", "input", "button", "button:last-of-type"].map((part) => of(el.querySelector(part)!));
      return {
        inOrder: label.right < input.left && input.right < apply.left && apply.right <= cancel.left,
        offMiddle: Math.max(...[input, apply, cancel].map((part) => Math.abs(middle(part) - middle(label)))),
        toNextRow: of(el.nextElementSibling!.querySelector("[role=switch]")!).top - input.bottom,
      };
    });
    expect(edited.inOrder).toBe(true);
    expect(edited.offMiddle, JSON.stringify(edited)).toBeLessThanOrEqual(1);
    expect(edited.toNextRow, "clear of the switch below").toBeGreaterThanOrEqual(4);
    await asked.getByRole("button", { name: "取消" }).click();
    await cmp.getByTestId("make-external-card").click();
    const asking = page.getByTestId("make-external-confirm");
    expect((await asking.getByRole("textbox", { name: "等待外部對象" }).boundingBox())!.height, "the height of the link's field").toBe(32);
    await asking.getByRole("textbox", { name: "等待外部對象" }).fill("Amy");
    const at = await asking.locator(".confirm-modal__box").evaluate((box) => {
      const of = (selector: string) => [...box.querySelectorAll(selector)].map((el) => el.getBoundingClientRect());
      const [who, allow] = of(".reply-external__label");
      const [input] = of("input[type=text]");
      const [allowSwitch] = of("[role=switch]");
      const [button] = of(".confirm-modal__btn");
      const middle = (r: DOMRect) => (r.top + r.bottom) / 2;
      return {
        besideTheirLabels: who.right < input.left && allow.right < allowSwitch.left,
        offTheLabelsMiddle: Math.max(Math.abs(middle(who) - middle(input)), Math.abs(middle(allow) - middle(allowSwitch))),
        offOneColumn: Math.abs(input.left - allowSwitch.left),
        inOrder: input.bottom < allowSwitch.top && allowSwitch.bottom < button.top,
      };
    });
    expect(at).toMatchObject({ besideTheirLabels: true, inOrder: true });
    expect(Math.max(at.offTheLabelsMiddle, at.offOneColumn), JSON.stringify(at)).toBeLessThanOrEqual(1);
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    expect(await inside(asking.locator(".confirm-modal__box"))).toEqual({ sideways: 0, beyond: 0 });
    // A real Enter: jsdom submits no form from one.
    await page.keyboard.press("Enter");
    const dialog = page.getByTestId("share-link-dialog");
    await expect(dialog).toBeVisible();
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    expect(await inside(dialog.locator(".confirm-modal__box"))).toEqual({ sideways: 0, beyond: 0 });
    await dialog.getByRole("button", { name: "QR Code" }).click();
    expect(await inside(dialog.locator(".confirm-modal__box"))).toEqual({ sideways: 0, beyond: 0 });
  });
}

/** Longer than the page refuses presses for after the form opened. */
const PAST_OPENING_MS = 700;

/** Longer than that too. */
async function holdEnter(page: Page) {
  for (let i = 0; i < 12; i++) {
    await page.keyboard.down("Enter");
    await page.waitForTimeout(100);
  }
  await page.keyboard.up("Enter");
}

for (const engine of ["chromium", "@webkit"]) {
  test.describe(engine, () => {
    /** The form is open and nothing was sent. */
    async function expectOnlyTheForm(cmp: Locator) {
      await expect(cmp.getByTestId("ask-status")).toHaveText("審核中");
      await cmp.page().waitForTimeout(PAST_OPENING_MS);
      await cmp.getByRole("button", { name: "取消" }).click();
      await expect(cmp.getByTestId("ask-your-answer")).toHaveText("你的回覆Remove");
    }

    test("Enter held on 重新決定 opens the form and sends nothing", async ({ mount, page }) => {
      const cmp = await mount(<ExternalAskChangeStory />);
      await cmp.getByRole("button", { name: "重新決定" }).focus();
      await holdEnter(page);
      await expectOnlyTheForm(cmp);
    });

    test("Enter held on 取消 sends nothing", async ({ mount, page }) => {
      const cmp = await mount(<ExternalAskChangeStory />);
      await cmp.getByRole("button", { name: "重新決定" }).click();
      await cmp.getByRole("button", { name: "取消" }).focus();
      await holdEnter(page);
      await expectOnlyTheForm(cmp);
    });

    for (const width of [390, 1280]) {
      test(`width ${width}: a double click on 重新決定 does not take the option that comes under the pointer`, async ({ mount, page }) => {
        await page.setViewportSize({ width, height: 900 });
        const cmp = await mount(<ExternalAskChangeStory />);
        const at = (await cmp.getByRole("button", { name: "重新決定" }).boundingBox())!;
        const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
        await page.mouse.dblclick(x, y);
        await expect(cmp.getByTestId("ask-status")).toHaveText("審核中");
        const under = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("button")?.textContent, [x, y]);
        expect(under, "the press did land on an option").toBe("4Ask Bo");
        await expectOnlyTheForm(cmp);
      });

      for (const [card, withOptions, under] of [
        ["the option", true, "4Ask Bo"],
        ["取消 on a card without options", false, "取消"],
      ] as const) {
        test(`width ${width}: a double click on 重新決定 whose second press is let go late does not take ${card}`, async ({ mount, page }) => {
          await page.setViewportSize({ width, height: 900 });
          const cmp = await mount(<ExternalAskChangeStory withOptions={withOptions} />);
          const at = (await cmp.getByRole("button", { name: "重新決定" }).boundingBox())!;
          const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
          await page.mouse.click(x, y);
          await page.mouse.down({ clickCount: 2 });
          await page.waitForTimeout(PAST_OPENING_MS);
          await page.mouse.up({ clickCount: 2 });
          const landed = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("button")?.textContent, [x, y]);
          expect(landed, "where the press landed").toBe(under);
          await expectOnlyTheForm(cmp);
        });
      }
    }
  });
}

for (const engine of ["chromium", "@webkit"]) {
  test.describe(`${engine}: the owner's review`, () => {
    for (const width of [390, 1280]) {
      for (const late of [false, true]) {
        for (const [from, shown] of [
          ["另行決定", "取消"],
          ["取消", "另行決定"],
        ] as const) {
          test(`width ${width}: a double click on ${from}${late ? " whose second press is let go late" : ""} only swaps the box, and the next press counts`, async ({ mount, page }) => {
            await page.setViewportSize({ width, height: 900 });
            const cmp = await mount(<ExternalAnsweredCardStory over={{ options: ["白室", "青室", "紅室", "藍室"].map((text) => ({ text, aiPick: false })) }} />);
            await cmp.locator("header").first().click({ position: { x: 3, y: 3 } });
            if (from === "取消") {
              await cmp.getByRole("button", { name: "另行決定" }).click();
              await page.waitForTimeout(PAST_OPENING_MS);
            }
            const at = (await cmp.getByRole("button", { name: from }).boundingBox())!;
            const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
            await page.mouse.click(x, y);
            if (from === "另行決定") {
              const under = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("button")?.dataset.testid, [x, y]);
              expect(under, "the second press does land on an option").toBe("reply-option");
            }
            await page.mouse.down({ clickCount: 2 });
            if (late) await page.waitForTimeout(PAST_OPENING_MS);
            await page.mouse.up({ clickCount: 2 });
            await page.waitForTimeout(PAST_OPENING_MS);
            await expect(cmp.getByRole("button", { name: shown })).toBeVisible();
            await expect(cmp.getByTestId("final-answer")).toHaveCount(0);
            await cmp.getByRole("button", { name: shown }).click();
            await expect(cmp.getByRole("button", { name: from })).toBeVisible();
          });
        }
      }
    }
  });
}

for (const width of [320, 1280]) {
  test(`width ${width}: the option of the answer being changed is painted as the others, before and while an answer is sent, with its tag inside`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 900 });
    const cmp = await mount(<ExternalAskChangeStory />);
    await cmp.getByRole("button", { name: "重新決定" }).click();
    const options = cmp.getByTestId("reply-option");
    const paint = (option: Locator) =>
      option.evaluate((el) => {
        const [box, num] = [getComputedStyle(el), getComputedStyle(el.querySelector(".reply-option__num")!)];
        return [box.borderColor, box.backgroundColor, box.opacity, num.backgroundColor, num.color];
      });
    await expect(options.nth(1)).toHaveAccessibleName("2 Remove 目前");
    await page.mouse.move(0, 0);
    await expect.poll(async () => await paint(options.nth(1))).toEqual(await paint(options.nth(0)));
    const inside = await options.nth(1).evaluate((el) => {
      const [box, tag] = [el, el.querySelector(".reply-tag")!].map((e) => e.getBoundingClientRect());
      return tag.left > box.left && tag.right < box.right && tag.top > box.top && tag.bottom < box.bottom;
    });
    expect(inside).toBe(true);
    // As ReplyOptionChips draws them while the answer is on its way.
    await options.evaluateAll((els) => els.forEach((el) => el.classList.add("reply-option--static")));
    expect(await paint(options.nth(1))).toEqual(await paint(options.nth(0)));
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
  });
}

const LONG_KEY = `-----BEGIN KEY-----\n${`${"k".repeat(64)}\n`.repeat(50)}\n    indented ${"u".repeat(400)}\n-----END KEY-----\n`;

for (const width of [320, 390, 1280]) {
  test(`width ${width}: a long secret from outside keeps its lines and scrolls in its own box, with the eye in reach`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 900 });
    const cmp = await mount(<ExternalSecretReviewStory value={LONG_KEY} />);
    await cmp.locator("header").click({ position: { x: 3, y: 3 } });
    const eye = cmp.getByTestId("external-secret-toggle");
    await eye.click();
    const box = cmp.getByTestId("external-secret-value");
    expect(await box.innerText(), "every line break and space as it was sent").toBe(LONG_KEY);
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    const at = await box.evaluate((el) => ({
      height: el.clientHeight,
      sideways: el.scrollWidth - el.clientWidth,
      scrolls: el.scrollHeight > el.clientHeight,
    }));
    expect(at).toEqual({ height: 240, sideways: 0, scrolls: true });
    const tag = (await cmp.getByTestId("external-answer").locator(".reply-tag").first().boundingBox())!;
    const row = (await cmp.getByTestId("external-answer").boundingBox())!;
    expect(tag.y - row.y, "the tags stay at the top").toBeLessThan(20);
    await box.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(eye).toBeInViewport({ ratio: 1 });
    await eye.click();
    await expect(box).toHaveCount(0);
  });
}

test("a short secret from outside stands beside its tags, on one line with the eye", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const cmp = await mount(<ExternalSecretReviewStory value="a short value" />);
  await cmp.locator("header").click({ position: { x: 3, y: 3 } });
  const row = cmp.getByTestId("external-answer");
  const masked = (await row.boundingBox())!.height;
  await cmp.getByTestId("external-secret-toggle").click();
  await expect(cmp.getByTestId("external-secret-value")).toHaveText("a short value");
  expect((await row.boundingBox())!.height, "showing it does not move the card").toBe(masked);
  const middles = await row.locator(".reply-tag, [data-testid=external-secret-value], button").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return r.top + r.height / 2;
    }),
  );
  expect(middles).toHaveLength(4);
  expect(Math.max(...middles) - Math.min(...middles)).toBeLessThanOrEqual(1);
});

for (const width of [390, 1280]) {
  test(`width ${width}: the eye stays at the top right of the row, on the tags' line and clear of what is beside it, whether the secret is hidden, short, long or of many lines, or cannot be read`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 900 });
    for (const [name, value] of [
      ["short", "a short value"],
      ["long", "k".repeat(400)],
      ["many lines", LONG_KEY],
      ["unreadable", undefined],
    ] as const) {
      const cmp = await mount(<ExternalSecretReviewStory value={value} />);
      await cmp.locator("header").click({ position: { x: 3, y: 3 } });
      const row = cmp.getByTestId("external-answer");
      const eye = cmp.getByTestId("external-secret-toggle");
      const box = async (el: Locator) => (await el.boundingBox())!;
      async function expectEyeInPlace(state: string, beside: Locator) {
        const [r, e, tag, content] = [await box(row), await box(eye), await box(row.locator(".reply-tag").first()), await box(beside)];
        // The row's own border and padding.
        expect([r.x + r.width - e.x - e.width, e.y - r.y], `${name}, ${state}: from the row's right and top`).toEqual([14, 12]);
        expect(Math.abs(e.y + e.height / 2 - tag.y - tag.height / 2), `${name}, ${state}: on the tags' line`).toBeLessThanOrEqual(1);
        expect(content.x + content.width, `${name}, ${state}: nothing runs under it`).toBeLessThanOrEqual(e.x);
      }
      const mask = cmp.getByTestId("external-secret-mask");
      await expectEyeInPlace("hidden", mask);
      const before = await box(eye);
      await eye.click();
      const result = value === undefined ? row.getByRole("alert") : cmp.getByTestId("external-secret-value");
      await expect(result).toBeVisible();
      await expectEyeInPlace("pressed", result);
      expect(await box(eye), `${name}: it does not move on the screen`).toEqual(before);
      await cmp.unmount();
    }
  });
}

/** Each card's frame and tint, colours to two decimals. */
const looks = (cards: Locator) =>
  cards.evaluateAll((els) =>
    Object.fromEntries(
      els.map((card) => {
        const { borderTopColor, borderTopWidth, backgroundColor } = getComputedStyle(card);
        const short = (c: string) => c.replace(/[\d.]+/g, (n) => String(Number(Number(n).toFixed(2))));
        return [(card as HTMLElement).dataset.replyCardId!, [borderTopWidth, short(borderTopColor), short(backgroundColor)].join(" | ")];
      }),
    ),
  );

/** Every colour a card's box may take, told apart: external red, on grey cards. */
const paint = (page: Page) =>
  page.evaluate(() => {
    const root = document.documentElement.style;
    root.setProperty("--color-card", "rgb(200, 200, 200)");
    root.setProperty("--color-step-waiting-external", "rgb(255, 0, 0)");
    root.setProperty("--color-overlay", "rgb(0, 0, 0)");
    root.setProperty("--color-accent", "rgb(0, 255, 0)");
    root.setProperty("--color-dot-waking", "rgb(0, 0, 255)");
  });
const EXTERNAL = "1px | color(srgb 0.95 0.54 0.48 / 0.42) | color(srgb 0.79 0.77 0.76)";
/** An ordinary card's own look on each surface. */
const ORDINARY = {
  task: "1px | color(srgb 0 0 1 / 0.35) | color(srgb 0 0 0 / 0.02)",
  chat: "1px | color(srgb 0 1 0 / 0.3) | rgb(200, 200, 200)",
  desk: "1px | color(srgb 0 0 0 / 0.06) | rgb(200, 200, 200)",
};
const painted = (surface: keyof typeof ORDINARY, ids: string[]) =>
  Object.fromEntries(ids.map((id) => [id, id.startsWith("rc-plain") ? ORDINARY[surface] : EXTERNAL]));

test("a task draws an external card in the external colour, in any state, folded or open, and never an ordinary one", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const cmp = await mount(<ExternalTaskCardsStory />);
  await expect(cmp.locator('[data-reply-card-id="rc-answered"]').getByTestId("task-reply-card-expand")).toContainText("外部回覆");
  const cards = cmp.locator("[data-reply-card-id]");
  await paint(page);
  const want = painted("task", ["rc-plain", "rc-plain-answered", "rc-asked", "rc-review", "rc-answered"]);
  expect(await looks(cards)).toEqual(want);
  for (const id of ["rc-answered", "rc-plain-answered"])
    await cmp.locator(`[data-reply-card-id="${id}"]`).getByTestId("task-reply-card-expand").click();
  await expect(cmp.getByTestId("reply-card-id")).toHaveCount(5);
  expect(await looks(cards), "opened").toEqual(want);
});

test("the box that changes 等待外部對象 is framed in the external colour", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const cmp = await mount(<ExternalTaskCardsStory />);
  await paint(page);
  const card = cmp.locator('[data-reply-card-id="rc-asked"]');
  await card.locator("header").click({ position: { x: 3, y: 3 } });
  await card.getByTestId("external-waiting-for-edit").click();
  await expect(card.getByRole("textbox", { name: "等待外部對象" })).toHaveCSS("border-top-color", "color(srgb 1 0 0 / 0.55)");
});

test("a chat and the 請示 page draw external cards in that same colour, a voided one too, and ordinary cards in their own", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const chat = await mount(<ExternalChatCardsStory />);
  await paint(page);
  await expect(chat.getByTestId("chat-reply-card")).toHaveCount(7);
  expect(await looks(chat.getByTestId("chat-reply-card"))).toEqual(
    painted("chat", ["rc-plain", "rc-plain-answered", "rc-plain-expired", "rc-asked", "rc-review", "rc-answered", "rc-expired"]),
  );
  await chat.unmount();

  await mount(<ExternalDeskStory />);
  await page.getByTestId("replies-tab-answered").click();
  const ids = ["rc-plain-answered", "rc-plain-expired", "rc-answered", "rc-expired"];
  const settled = page.locator(ids.map((id) => `.reply-card[data-reply-card-id="${id}"]`).join(", "));
  await expect(settled).toHaveCount(4);
  expect(await looks(settled)).toEqual(painted("desk", ids));
});

test("the status icon, its globe and the tag after the id take the colour of the card's state", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const cmp = await mount(<ExternalTaskCardsStory />);
  await page.evaluate(() => {
    const root = document.documentElement.style;
    root.setProperty("--color-step-waiting-owner", "rgb(1, 1, 1)");
    root.setProperty("--color-step-waiting-external", "rgb(2, 2, 2)");
    root.setProperty("--color-step-done", "rgb(3, 3, 3)");
  });
  await cmp.locator('[data-reply-card-id="rc-answered"]').getByTestId("task-reply-card-expand").click();
  await expect(cmp.locator('[data-reply-card-id="rc-answered"]').getByTestId("reply-card-id")).toBeVisible();
  const colours = await cmp.locator("[data-reply-card-id]").evaluateAll((cards) =>
    Object.fromEntries(
      cards.map((card) => {
        const icon = card.querySelector('[data-testid="reply-status-icon"]')!;
        const globe = icon.querySelector('[data-testid="external-badge"]');
        const words = card.querySelector('[data-testid="reply-card-state"]');
        return [(card as HTMLElement).dataset.replyCardId, [...[icon.querySelector("svg svg")!, globe].map((el) => el && getComputedStyle(el).stroke), words && getComputedStyle(words).getPropertyValue("--reply-state-color")]];
      }),
    ),
  );
  expect(colours).toEqual({
    "rc-plain": ["rgb(1, 1, 1)", null, "rgb(1, 1, 1)"],
    "rc-asked": ["rgb(2, 2, 2)", "rgb(2, 2, 2)", "rgb(2, 2, 2)"],
    "rc-review": ["rgb(1, 1, 1)", "rgb(1, 1, 1)", "rgb(1, 1, 1)"],
    "rc-answered": ["rgb(3, 3, 3)", "rgb(3, 3, 3)", "rgb(3, 3, 3)"],
    "rc-plain-answered": ["rgb(3, 3, 3)", null, "rgb(3, 3, 3)"],
  });
});

test("同意 and 另行決定 have one frame", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const cmp = await mount(<ExternalTaskCardsStory />);
  const card = cmp.locator('[data-reply-card-id="rc-review"]');
  await card.locator("header").click({ position: { x: 3, y: 3 } });
  await page.mouse.move(0, 0);
  const frames = await Promise.all(
    ["同意", "另行決定"].map((name) =>
      card.getByRole("button", { name }).evaluate((el) => {
        const { borderTopWidth, borderTopColor } = getComputedStyle(el);
        return `${borderTopWidth} ${borderTopColor}`;
      }),
    ),
  );
  expect(frames).toEqual(Array(2).fill("1px color(srgb 1 1 1 / 0.08)"));
});

for (const width of [320, 360, 1280]) {
  for (const language of ["zh", "en"] as const) {
    test(`width ${width}, ${language}: under an answer to review the box and both buttons stay whole inside the card, whatever is in the box, and so does the answer box that 另行決定 opens`, async ({ mount, page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((l) => localStorage.setItem("oc.language", l), language);
      const cmp = await mount(<ExternalAnsweredCardStory />);
      await cmp.locator("header").click({ position: { x: 3, y: 3 } });
      const buttons = [cmp.getByTestId("external-confirm"), cmp.getByTestId("external-override")];
      const box = cmp.locator(".reply-composer textarea");
      const wholeInside = async () => {
        expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
        const card = (await page.getByTestId("task-reply-card").boundingBox())!;
        for (const part of [box, ...buttons]) {
          const at = await part.evaluate((el) => {
            const { left, right, height } = el.getBoundingClientRect();
            return { left, right, height, clipped: el.scrollWidth - el.clientWidth };
          });
          expect(at.left).toBeGreaterThanOrEqual(card.x);
          expect(at.right).toBeLessThanOrEqual(card.x + card.width);
          expect(at.height).toBeGreaterThan(20);
          expect(at.clipped).toBe(0);
        }
        const answer = (await cmp.getByTestId("external-answer").boundingBox())!;
        const typed = (await box.boundingBox())!;
        expect(typed.y, "the box is under their answer").toBeGreaterThanOrEqual(answer.y + answer.height);
        for (const button of buttons)
          expect((await button.boundingBox())!.y, "the buttons are under the box").toBeGreaterThanOrEqual(typed.y + typed.height);
      };
      await expect(buttons[0]).toHaveText(language === "zh" ? "同意" : "Approve");
      await expect(buttons[1]).toHaveText(language === "zh" ? "另行決定" : "Decide differently");
      await wholeInside();
      expect((await box.boundingBox())!.width, "room to type").toBeGreaterThan(150);
      await box.fill("x".repeat(160));
      await wholeInside();
      await buttons[1].click();
      await expect(box).toHaveValue("x".repeat(160));
      await expect(cmp.getByTestId("reply-option")).toHaveCount(2);
      expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    });
  }

  test(`width ${width}: what the owner added stays inside a settled card, folded and open`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 900 });
    const long = "x".repeat(160);
    const now = Date.now() / 1000;
    const cmp = await mount(
      <ExternalAnsweredCardStory
        over={{
          status: "answered",
          answeredTs: now - 30,
          external: { waitingFor: "Amy", allowAttachments: false, answeredTs: now - 90, link: null, ownerAdded: true },
          answer: { optionIdxs: null, text: long, replyExcerpt: long, attachments: [] },
        }}
      />,
    );
    await cmp.getByTestId("task-reply-card-expand").click();
    await expect(cmp.getByTestId("owner-addition")).toContainText("你的補充");
    await expect(cmp.getByTestId("owner-addition-quote")).toBeVisible();
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
    await cmp.getByTestId("task-reply-card-collapse").click();
    await expect(cmp.locator(".task-reply-card__collapsed-answer")).toContainText("你的補充");
    expect(await measure(page)).toEqual({ overflow: 0, outside: [] });
  });
}

test("selecting text in the window past its edge keeps the window, what was typed and the card open", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const cmp = await mount(<ExternalTaskCardsStory />);
  const card = cmp.locator('[data-reply-card-id="rc-plain"]');
  await card.locator("header").click({ position: { x: 3, y: 3 } });
  await card.getByTestId("make-external-card").click();
  const input = page.getByRole("textbox", { name: "等待外部對象" });
  await input.fill("Amy");
  const at = (await input.boundingBox())!;
  const box = (await page.locator(".confirm-modal__box").boundingBox())!;
  await page.mouse.move(at.x + 80, at.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x - 30, at.y + 20, { steps: 5 });
  await page.mouse.up();
  await page.mouse.click(5, 5);
  await expect(input).toHaveValue("Amy");
  await expect(card).toHaveAttribute("aria-expanded", "true");
});

// 164px is the card in a task's step on a 320px phone.
for (const width of [164, 234, 900]) {
  test(`${width}px wide: a settled task card's folded row says the state in words beside its icon, and keeps room for the title and the answer, which 外部回覆 stays beside`, async ({ mount, page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const cmp = await mount(<ExternalTaskCardsStory />);
    for (const id of ["rc-answered", "rc-plain-answered"]) {
      await cmp.locator(`[data-reply-card-id="${id}"]`).evaluate((el: HTMLElement, w) => void (el.style.width = `${w}px`), width);
      const row = cmp.locator(`[data-reply-card-id="${id}"]`).getByTestId("task-reply-card-expand");
      await expect(row.getByTestId("reply-card-state")).toHaveText("已回覆");
      const g = await row.evaluate((el) => {
        const box = (sel: string) => el.querySelector(sel)!.getBoundingClientRect();
        const mid = (b: DOMRect) => (b.top + b.bottom) / 2;
        const [icon, state] = [box('[data-testid="reply-status-icon"] svg'), box('[data-testid="reply-card-state"]')];
        const texts = [box(".task-reply-card__collapsed-summary"), box(".task-reply-card__collapsed-answer")];
        return {
          stateAfterIcon: state.left - icon.right,
          offLine: Math.abs(mid(state) - mid(icon)),
          narrowest: Math.min(...texts.map((b) => b.width)),
          over: Math.max(...texts.map((b) => b.right)) - el.getBoundingClientRect().right,
          oneLine: texts.every((b) => b.top < state.bottom),
          words: (() => {
            const range = document.createRange();
            const answer = el.querySelector(".task-reply-card__collapsed-answer")!;
            range.selectNodeContents(answer.lastChild!);
            const [text, tag] = [range.getBoundingClientRect(), answer.querySelector(".reply-tag")?.getBoundingClientRect()];
            return tag ? { beside: Math.abs(mid(text) - mid(tag)) <= 3, shown: answer.getBoundingClientRect().right - text.left } : null;
          })(),
        };
      });
      expect(g.stateAfterIcon, id).toBeGreaterThanOrEqual(4);
      expect(g.offLine, id).toBeLessThanOrEqual(1.5);
      expect(g.narrowest, id).toBeGreaterThanOrEqual(90);
      expect(g.over, id).toBeLessThanOrEqual(0);
      if (width === 900) expect(g.oneLine, id).toBe(true);
      expect(g.words != null, `${id}: the mark is part of the answer`).toBe(id === "rc-answered");
      if (g.words) {
        expect(g.words.beside, `${id}: 外部回覆 and the answer are on one line`).toBe(true);
        expect(g.words.shown, `${id}: some of the answer shows`).toBeGreaterThanOrEqual(24);
      }
    }
  });
}

for (const engine of ["", "@webkit "]) {
  test(`${engine}changing whom a card waits for on its row never folds the card: a selection dragged out of the box, 套用 and 取消`, async ({ mount, page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const cmp = await mount(<ExternalTaskCardsStory />);
    const card = cmp.locator('[data-reply-card-id="rc-asked"]');
    await card.locator("header").click({ position: { x: 3, y: 3 } });
    const input = card.getByRole("textbox", { name: "等待外部對象" });
    const pencil = card.getByTestId("external-waiting-for-edit");
    for (const end of ["取消", "套用"]) {
      await pencil.click();
      await input.fill("Amy Chen");
      const at = (await input.boundingBox())!;
      await page.mouse.move(at.x + 40, at.y + at.height / 2);
      await page.mouse.down();
      await page.mouse.move(at.x + at.width + 120, at.y + at.height / 2, { steps: 5 });
      await page.mouse.up();
      await expect(input, `before ${end}`).toHaveValue("Amy Chen");
      await expect(card).toHaveAttribute("aria-expanded", "true");
      await card.getByRole("button", { name: end }).click();
      await expect(input).toHaveCount(0);
      await expect(card, `after ${end}`).toHaveAttribute("aria-expanded", "true");
      await expect(pencil).toBeFocused();
    }
  });

  test(`${engine}Enter closes the box of 等待外部對象, also with nothing changed or nothing left in it`, async ({ mount, page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const cmp = await mount(<ExternalTaskCardsStory />);
    const card = cmp.locator('[data-reply-card-id="rc-asked"]');
    await card.locator("header").click({ position: { x: 3, y: 3 } });
    const input = card.getByRole("textbox", { name: "等待外部對象" });
    const pencil = card.getByTestId("external-waiting-for-edit");
    for (const typed of [null, "", "Bo"]) {
      await pencil.click();
      if (typed !== null) await input.fill(typed);
      await input.press("Enter");
      await expect(pencil, `typed ${typed}`).toBeFocused();
      await expect(input).toHaveCount(0);
    }
    await pencil.click();
    await expect(input).toBeFocused();
    for (let i = 0; i < 4; i++) await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(input, "held down").toHaveCount(0);
    await pencil.press("Enter");
    await expect(input, "pressed anew").toBeFocused();
  });
}

for (const width of [320, 1280]) {
  test(`width ${width}: 等待外部對象 is a row like the others: its label in their column, a long text wrapped, the pencil right after the last word`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 900 });
    const cmp = await mount(<ExternalTaskCardsStory />);
    await cmp.locator('[data-reply-card-id="rc-answered"]').getByTestId("task-reply-card-expand").click();
    for (const id of ["rc-asked", "rc-review"])
      await cmp.locator(`[data-reply-card-id="${id}"] header`).click({ position: { x: 3, y: 3 } });
    await expect(cmp.getByTestId("external-waiting-for-edit")).toHaveCount(3);
    const rows = await cmp.getByTestId("external-waiting-for").evaluateAll((els) =>
      els.map((el) => {
        const [label, value] = [...el.children].map((part) => part.getBoundingClientRect());
        const pencil = el.querySelector("button svg")!.getBoundingClientRect();
        const text = document.createRange();
        text.setStart(el.children[1], 0);
        text.setEndBefore(el.querySelector("button")!);
        const lines = [...text.getClientRects()].filter((r) => r.width > 0);
        const last = lines.at(-1)!;
        return {
          id: el.closest<HTMLElement>("[data-reply-card-id]")!.dataset.replyCardId,
          fromLabel: Math.round(value.left - label.right),
          wrapped: new Set(lines.map((r) => Math.round(r.bottom))).size > 1,
          wide: value.right > el.closest(".card-meta")!.getBoundingClientRect().right + 0.5,
          // On the last line, or first on one of its own when that is full.
          gap: pencil.top < last.bottom ? Math.round(pencil.left - last.right) : null,
          offLine: pencil.top < last.bottom ? Math.abs((pencil.top + pencil.bottom) / 2 - (last.top + last.bottom) / 2) : 0,
        };
      }),
    );
    expect(rows.map((r) => r.id)).toEqual(["rc-asked", "rc-review", "rc-answered"]);
    for (const r of rows) {
      expect(r.fromLabel, r.id).toBe(12);
      expect(r.wide, r.id).toBe(false);
      expect([12, null], r.id).toContain(r.gap);
      expect(r.offLine, r.id).toBeLessThanOrEqual(0.5);
    }
    if (width === 320) expect(rows.map((r) => r.wrapped)).toEqual([true, false, true]);
    expect(rows[1].gap, "beside a short text").toBe(12);
  });
}

test("允許外部附件 is the row under 等待外部對象: a small switch in the values' column, pale once it cannot be pressed", async ({ mount, page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const cmp = await mount(<ExternalTaskCardsStory />);
  await cmp.locator('[data-reply-card-id="rc-answered"]').getByTestId("task-reply-card-expand").click();
  for (const id of ["rc-asked", "rc-review"])
    await cmp.locator(`[data-reply-card-id="${id}"] header`).click({ position: { x: 3, y: 3 } });
  await expect(cmp.getByRole("switch", { name: "允許外部附件" })).toHaveCount(3); // asked, under review, settled
  const rows = await cmp.getByTestId("external-allow-attachments").evaluateAll((els) =>
    els.map((el) => {
      const above = el.previousElementSibling!;
      const toggle = el.querySelector('[role="switch"]')!;
      const [label, box, knob, value] = [el.children[0], toggle, toggle.children[0], above.children[1]].map((part) =>
        part.getBoundingClientRect(),
      );
      return {
        above: above.getAttribute("data-testid"),
        size: [box.width, box.height],
        inColumn: Math.round(box.left - value.left),
        offLabel: Math.round(Math.abs((box.top + box.bottom - label.top - label.bottom) / 2)),
        knobAt: Math.round(knob.left - box.left),
        opacity: getComputedStyle(toggle).opacity,
      };
    }),
  );
  const row = { above: "external-waiting-for", size: [30, 17], inColumn: 0, offLabel: 0 };
  expect(rows).toEqual([
    { ...row, knobAt: 15, opacity: "1" },
    { ...row, knobAt: 2, opacity: "1" },
    { ...row, knobAt: 2, opacity: "0.55" },
  ]);
});

test.describe("touch", () => {
  test.use({ hasTouch: true, isMobile: true });
  test("a phone draws no action button on a task's card, and a long press offers them", async ({ mount, page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    const cmp = await mount(<ExternalTaskCardsStory />);
    const card = cmp.locator('[data-reply-card-id="rc-asked"]');
    await expect(card.getByTestId("turnBack-card")).toHaveCount(1);
    const drawn = await card
      .locator(".reply-card__actions button")
      .evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().width > 1).length);
    expect(drawn).toBe(0);
    await card.locator(".reply-card__summary").evaluate(async (el) => {
      const at = { bubbles: true, pointerType: "touch", clientX: 40, clientY: 300 };
      el.dispatchEvent(new PointerEvent("pointerdown", at));
      await new Promise((done) => setTimeout(done, 600));
      el.dispatchEvent(new PointerEvent("pointerup", at));
    });
    await expect(page.getByRole("menuitem")).toHaveText([
      "外部請示卡的連結",
      "轉回一般請示卡",
      "跳到原訊息",
      "作廢",
      "複製整張卡片內容",
    ]);
  });
});

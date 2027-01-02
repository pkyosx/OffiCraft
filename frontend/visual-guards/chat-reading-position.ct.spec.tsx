import { test, expect } from "@playwright/experimental-ct-react";
import { ChatThreadLoadingStory } from "./stories/ChatThreadLoadingStory";
import { LOADING_ANCHOR } from "./stories/chatThreadLoadingFixtures";

const WIDTH = 1280;

const topInThread = (id: string) => {
  const thread = document.querySelector(".chat__messages")!;
  const row = thread.querySelector(`[data-msg-id="${id}"]`)!;
  return row.getBoundingClientRect().top - thread.getBoundingClientRect().top;
};

const growLastRow = () => {
  const rows = document.querySelectorAll<HTMLElement>(".chat__messages [data-msg-id]");
  const last = rows[rows.length - 1]!;
  last.style.minHeight = `${last.getBoundingClientRect().height + 300}px`;
};

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: WIDTH, height: 800 });
});

test("電腦很慢時,更早的一頁放上畫面的當下,正在看的那一列就在原處", async ({ mount, page }) => {
  await mount(<ChatThreadLoadingStory entrance="plain" widthPx={WIDTH} latencyMs={600} />);
  const rows = page.locator(".chat__messages [data-msg-id]");
  await expect(rows).toHaveCount(30);
  const first = (await rows.first().getAttribute("data-msg-id"))!;
  const thread = page.locator(".chat__messages");
  await thread.evaluate((el) => {
    el.scrollTop = 0;
  });
  const before = await page.evaluate(topInThread, first);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 20 });

  const landed = await thread.evaluate(
    (el, id) =>
      new Promise<number>((resolve) => {
        const observer = new MutationObserver(() => {
          if (el.querySelectorAll("[data-msg-id]").length <= 30) return;
          observer.disconnect();
          const row = el.querySelector(`[data-msg-id="${id}"]`)!;
          resolve(row.getBoundingClientRect().top - el.getBoundingClientRect().top);
        });
        observer.observe(el, { childList: true, subtree: true });
      }),
    first,
  );

  expect(Math.abs(landed - before)).toBeLessThanOrEqual(2);
});

test("最新那一則長高、底部離開畫面時,出現回到最新的箭頭", async ({ mount, page }) => {
  await mount(<ChatThreadLoadingStory entrance="plain" widthPx={WIDTH} />);
  await expect(page.locator(".chat__messages [data-msg-id]").last()).toBeInViewport();
  await expect(page.getByTestId("chat-jump-latest")).toBeHidden();

  await page.evaluate(growLastRow);

  await expect(page.getByTestId("chat-jump-latest")).toBeVisible();
});

test("跳到原訊息之後自己捲開,晚一點變高的內容不會把畫面拉回去", async ({ mount, page }) => {
  await mount(<ChatThreadLoadingStory entrance="anchor" widthPx={WIDTH} />);
  const target = page.locator(`[data-msg-id="${LOADING_ANCHOR}"]`);
  await expect(target).toBeInViewport();
  const thread = page.locator(".chat__messages");
  const landed = await thread.evaluate((el) => el.scrollTop);
  await thread.hover();
  await page.mouse.wheel(0, 900);
  await expect.poll(() => thread.evaluate((el) => el.scrollTop)).toBe(landed + 900);

  await page.evaluate(growLastRow);
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );

  expect(await thread.evaluate((el) => el.scrollTop)).toBe(landed + 900);
});

test("輸入框的高度跟著內容:還原的長草稿整段露出,按送出鈕後回到一行", async ({ mount, page }) => {
  const room = await mount(<ChatThreadLoadingStory entrance="plain" widthPx={WIDTH} />);
  const input = page.locator(".chat__input");
  const height = async () => (await input.boundingBox())!.height;
  await expect(input).toBeVisible();
  const oneLine = await height();
  await input.fill("第一行\n第二行\n第三行\n第四行");
  const fourLines = await height();
  expect(fourLines).toBeGreaterThan(oneLine * 2);

  await room.unmount();
  await mount(<ChatThreadLoadingStory entrance="plain" widthPx={WIDTH} />);
  await expect(input).toHaveValue("第一行\n第二行\n第三行\n第四行");
  expect(await height()).toBe(fourLines);

  await page.locator(".chat__send").click();
  await expect(input).toHaveValue("");
  expect(await height()).toBe(oneLine);
});

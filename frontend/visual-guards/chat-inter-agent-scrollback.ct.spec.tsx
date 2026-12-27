// T-124 — 往上捲要載得到更舊的訊息,即使目前這一頁幾乎整頁都是「成員間對話」。
//
// 🔴 WHAT ONLY A BROWSER CAN ANSWER. 載入更舊那一頁只由 scroll 事件觸發,而一個
// 內容比視窗還短的捲動盒**永遠不會發出 scroll 事件** —— 滾輪轉多用力都一樣。
// 一頁 30 則裡有 28 則是成員間對話時,那 28 列被摺成三條一行的塊,整頁畫出來比
// 面板還短,於是使用者往上滑,什麼都不會發生。jsdom 沒有版面(每個盒子都是 0px)
// 也沒有真的滾輪,兩半都看不到。
//
// 這支 guard 用的是 owner 在 c-fc47d568cc14 拍到的那個組成:14 成員間 + 1 + 12
// 成員間 + 1 + 2 成員間。
import { test, expect } from "@playwright/experimental-ct-react";
import type { Page } from "@playwright/test";
import { ChatInterAgentScrollbackStory } from "./stories/ChatInterAgentScrollbackStory";
import {
  INTER_ATTACHMENT,
  NORMAL_ATTACHMENT,
  NORMAL_TOTAL,
} from "./stories/chatInterAgentScrollbackFixtures";
import { ChatThreadLoadingStory } from "./stories/ChatThreadLoadingStory";

test("一頁幾乎全是成員間對話時,往上捲仍然載得到更舊的訊息", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mount(<ChatInterAgentScrollbackStory />);

  const box = page.locator(".chat__messages");
  await expect(box).toBeVisible();
  // 開場就是那個組成:三條摺疊塊 + 兩則 owner↔成員的訊息。
  await expect(page.locator(".chat__inter-toggle")).toHaveCount(3);
  const bubbles = page.locator(".chat__msg");
  await expect(bubbles).toHaveCount(2);

  // 量一件事實,不是猜的:這一頁畫出來比面板還短 ⇒ 捲不動 ⇒ 不會有 scroll 事件。
  const geom = await box.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  }));

  // 照使用者的方式轉滾輪:往上,連續轉。這裡沒有任何一行用手寫 scrollTop ——
  // 手寫 scrollTop 會自己製造出那個「不存在」的 scroll 事件,等於把要測的東西
  // 先幫它做掉。
  // 每一「次」滑動之間留一段安靜的間隔 —— 一次手勢一頁(owner 圈定
  // rc-3bceed6d9e0a),所以連續不斷的滾輪事件算同一次手勢,只買一頁。
  for (let turn = 0; turn < 20; turn += 1) {
    await box.hover();
    await page.mouse.wheel(0, -900);
    await page.waitForTimeout(300);
  }

  const loaded = await bubbles.count();
  expect(
    loaded,
    `往上捲 20 次之後只載到 ${loaded} 則 owner↔成員訊息 ` +
      `(scrollHeight=${geom.scrollHeight}, clientHeight=${geom.clientHeight})`,
  ).toBe(NORMAL_TOTAL);

  // …而且它會停:歷史撈完之後畫的是「已到最早訊息」,不是繼續空轉。
  await expect(page.locator(".chat__history-start")).toBeVisible();
});

// 同一個死路的另一半:手機／平板(owner 圈定 rc-b5b3c307b90d 要一起補)。
//
// 🔴 手指從來不會發出滾輪事件,而在一個捲不動的面板上也不會發出捲動事件 ——
// 量過的:同一個手機尺寸下,一般對話用同樣的手勢可以從 30 則走到 120 則(走的是
// 捲動那道門),這一種組成卻是從頭到尾都停在 2 則。所以桌面那道門修好之後,手機
// 仍然是原本那條死路。
test.describe("手機／平板", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 780 } });

  test("一頁幾乎全是成員間對話時,手指往下滑仍然載得到更舊的訊息", async ({
    mount,
    page,
  }) => {
    await mount(<ChatInterAgentScrollbackStory widthPx={390} />);

    const box = page.locator(".chat__messages");
    await expect(box).toBeVisible();
    const bubbles = page.locator(".chat__msg");
    await expect(bubbles).toHaveCount(2);

    // 真的觸控輸入,經由 CDP 送進瀏覽器 —— 不是在頁面裡自己 dispatch 一個假的
    // TouchEvent(那種假事件不會有原生捲動,等於在測自己造的東西)。
    const b = (await box.boundingBox())!;
    const client = await page.context().newCDPSession(page);
    const x = b.x + b.width / 2;
    for (let swipe = 0; swipe < 8; swipe += 1) {
      await client.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x, y: b.y + 80 }],
      });
      for (let step = 1; step <= 8; step += 1) {
        await client.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x, y: b.y + 80 + step * 70 }],
        });
      }
      await client.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await page.waitForTimeout(150);
    }

    const loaded = await bubbles.count();
    expect(loaded, `手指往下滑八次之後只載到 ${loaded} 則 owner↔成員訊息`).toBe(
      NORMAL_TOTAL,
    );
    await expect(page.locator(".chat__history-start")).toBeVisible();
  });
});

// 一次手勢一頁(owner 圈定 rc-3bceed6d9e0a)。他在試用站上滑一次,一口氣多了不只
// 30 則 —— 一次滑動在瀏覽器眼裡是一串事件,而這種摺疊對話載完幾乎不長高、畫面
// 一直停在最上面,於是那一串裡的每一個事件都各買一頁(實量:一次滑動買走三頁)。
test("一次滑動只買一頁,不管那一次滑動送出幾個滾輪事件", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mount(<ChatInterAgentScrollbackStory />);

  const box = page.locator(".chat__messages");
  const bubbles = page.locator(".chat__msg");
  await expect(bubbles).toHaveCount(2);
  await box.hover();

  // 一次觸控板滑動 = 一串幾乎沒有間隔的事件。這些 wheel 呼叫要一起送出、最後才
  // 一起等 —— 一個一個 await 的話,每一次來回本身就是幾十毫秒的停頓,量到的會是
  // 「連續好幾次滑動」而不是一次(實量:一起送 ⇒ 事件間隔 0–17ms)。
  const flick = async () => {
    const jobs: Promise<void>[] = [];
    for (let i = 0; i < 12; i += 1) jobs.push(page.mouse.wheel(0, -120));
    await Promise.all(jobs);
    await page.waitForTimeout(1200);
  };

  // 一頁 = 30 則 = 這個組成裡的 2 則 owner↔成員訊息。
  await flick();
  const loaded = await bubbles.count();
  expect(loaded, `一次滑動之後載到 ${loaded} 則 owner↔成員訊息`).toBe(4);

  // 而且它只是「一次一頁」,不是「只有一頁」:下一次滑動照樣買得到。
  // 這一次是帶慣性的滑動:事件拖得比那一頁落地還久,落地之後晚到的事件把面板捲
  // 回頂端,那一下的 scroll 事件也不能再買一頁。
  await inertialFlick(page);
  expect(await bubbles.count()).toBe(6);
});

/** 一次帶慣性的觸控板滑動:約 600ms、越來越小的一串滾輪事件,一起送出最後才一起
 * 等(一個一個 await 會把它拆成好幾次滑動)。 */
async function inertialFlick(page: Page) {
  const DURATION_MS = 600;
  const jobs: Promise<void>[] = [];
  const t0 = Date.now();
  for (let t = 0; t <= DURATION_MS; t += 12) {
    while (Date.now() - t0 < t) await page.waitForTimeout(1);
    const dy = -Math.max(1, Math.round(100 * Math.exp((-3 * t) / DURATION_MS)));
    jobs.push(page.mouse.wheel(0, dy));
  }
  await Promise.all(jobs);
  await page.waitForTimeout(1200);
}

// 一般的長對話(每一列都有真的高度)一路不停地往上轉滾輪:每一頁都比一個畫面高,
// 讀的人要捲過它才回得到頂端,所以不必停下來,也會一頁接一頁往上載。
test("長對話不停往上轉滾輪,不必停下來也一頁接一頁載入", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mount(
    <ChatThreadLoadingStory entrance="plain" widthPx={1280} latencyMs={60} />,
  );
  const box = page.locator(".chat__messages");
  const rows = page.locator("[data-msg-id]");
  await expect.poll(async () => await rows.count()).toBe(30);
  await box.hover();

  // 事件間隔 40ms,遠小於手勢之間的安靜間隔 —— 從頭到尾是同一次手勢。
  const counts: number[] = [];
  for (let i = 0; i < 125; i += 1) {
    await page.mouse.wheel(0, -150);
    await page.waitForTimeout(40);
    if (i % 25 === 24) counts.push(await rows.count());
  }
  expect(
    counts[counts.length - 1],
    `不停轉 5 秒,每秒的列數依序是 ${counts.join(" → ")}`,
  ).toBeGreaterThanOrEqual(120);
});

// 附件檢視畫面開著時載入更早的一頁:那一頁會併進最上面的成員間對話塊、也會在
// owner↔成員訊息前面多出幾段。落地之後檢視畫面要還開著。
const VIEWER = ".md-preview";

async function rowTop(page: Page, filename: string) {
  const row = page.locator("[data-msg-id]").filter({ has: page.locator(`[data-hint="${filename}"]`) });
  return (await row.boundingBox())!.y;
}

async function waitForOlderPage(page: Page, rowsBefore: number) {
  const rows = page.locator("[data-msg-id]");
  await expect.poll(async () => await rows.count()).toBeGreaterThan(rowsBefore);
  await page.waitForTimeout(200);
}

// 面板比這一頁矮一點,捲軸停在最下面時離頂端仍不到觸發距離:檢視畫面蓋住整個視窗,
// 滾輪落在它上面也會往上載入。
test("檢視畫面開著時往上轉滾輪載入更早的訊息,檢視畫面不關、位置不跳", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mount(<ChatInterAgentScrollbackStory heightPx={480} olderLatencyMs={1500} />);
  const rows = page.locator("[data-msg-id]");
  await expect(page.locator(".chat__msg")).toHaveCount(2);
  const rowsBefore = await rows.count();

  await page.locator(`[data-hint="${NORMAL_ATTACHMENT}"]`).click();
  await expect(page.locator(VIEWER)).toBeVisible();
  const b = (await page.locator(".chat__messages").boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.wheel(0, -600);
  await page.waitForTimeout(300);
  expect(await rows.count(), "這一格必須在那一頁落地之前量到").toBe(rowsBefore);
  const before = await rowTop(page, NORMAL_ATTACHMENT);

  await waitForOlderPage(page, rowsBefore);

  await expect(page.locator(VIEWER)).toBeVisible();
  const after = await rowTop(page, NORMAL_ATTACHMENT);
  expect(
    Math.abs(after - before),
    `那一列被搬了 ${Math.round(after - before)}px`,
  ).toBeLessThanOrEqual(2);
});

// 內容只比面板高一點點時,捲到最頂仍在「離底 80px 以內」,而 scrollTop 是 0 時
// 瀏覽器的 scroll anchoring 不補位:兩件事都要對,那一列才會留在原處。
test("內容只比面板高一點點時捲到最頂,更早的訊息落地後那一列留在原處", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mount(<ChatInterAgentScrollbackStory heightPx={480} olderLatencyMs={1500} />);
  const box = page.locator(".chat__messages");
  const rows = page.locator("[data-msg-id]");
  await expect(page.locator(".chat__msg")).toHaveCount(2);
  const rowsBefore = await rows.count();
  const overflow = await box.evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(overflow, "這個情境要求內容比面板高,但不到 80px").toBeGreaterThan(0);
  expect(overflow, "這個情境要求內容比面板高,但不到 80px").toBeLessThan(80);

  await box.evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.waitForTimeout(300);
  expect(await rows.count(), "這一格必須在那一頁落地之前量到").toBe(rowsBefore);
  expect(await box.evaluate((el) => el.scrollTop)).toBe(0);
  const before = await rowTop(page, NORMAL_ATTACHMENT);

  await waitForOlderPage(page, rowsBefore);

  const after = await rowTop(page, NORMAL_ATTACHMENT);
  expect(
    Math.abs(after - before),
    `那一列被搬了 ${Math.round(after - before)}px(內容比面板高 ${overflow}px)`,
  ).toBeLessThanOrEqual(2);
});

// 展開之後面板捲得動,檢視畫面蓋著時滾輪捲不到它,所以先往上捲到頂、在那一頁
// 還沒落地時打開附件。先往下捲一下,是讓面板記得讀的人已經不在最底下。
test("在展開的成員間對話裡開著附件時更早的訊息落地,檢視畫面不關、那一塊仍展開", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mount(<ChatInterAgentScrollbackStory olderLatencyMs={1500} />);
  const toggles = page.locator(".chat__inter-toggle");
  await expect(toggles).toHaveCount(3);
  await toggles.first().click();
  const rows = page.locator("[data-msg-id]");
  const rowsBefore = await rows.count();

  await page.locator(".chat__messages").hover();
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(300);
  await page.mouse.wheel(0, -5000);
  await page.waitForTimeout(100);
  await page.locator(`[data-hint="${INTER_ATTACHMENT}"]`).click();
  await expect(page.locator(VIEWER)).toBeVisible();
  expect(await rows.count(), "這一格必須在那一頁落地之前量到").toBe(rowsBefore);

  await waitForOlderPage(page, rowsBefore);

  await expect(page.locator(VIEWER)).toBeVisible();
  await expect(page.locator('.chat__inter-toggle[aria-expanded="true"]')).toHaveCount(1);
  await expect(
    page.locator(".chat__inter--expanded").locator(`[data-hint="${INTER_ATTACHMENT}"]`),
  ).toBeVisible();
});

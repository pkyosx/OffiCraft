// An icon, badge or button and the text on its line are level as painted, in
// Chromium and in WebKit, with the Chinese webfont whose line box is lopsided.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Locator, Page } from "@playwright/test";
import { AccountCostResetButtonStory } from "./stories/AccountCostResetStory";
import { ChatSuggestedRepliesStory } from "./stories/ChatSuggestedRepliesStory";
import { InfoHintStory } from "./stories/InfoHintStory";
import { LoreRowHeadStory } from "./stories/LoreRowHeadStory";
import { OpenTaskIconStory } from "./stories/OpenTaskIconStory";
import { OutsourceRowLabelStory } from "./stories/OutsourceRowLabelStory";
import { ReplyMultiSelectStory } from "./stories/ReplyMultiSelectStory";
import { SoftwareUpdateStory } from "./stories/SoftwareUpdateStory";
import { TaskCardLongTokenStory } from "./stories/TaskCardLongTokenStory";
import { TaskCardStepWaitingStory } from "./stories/TaskCardStepWaitingStory";
import { paintedOffsets, type PaintedRow } from "./paintedCentre";
import { loadProductionFonts } from "./productionFonts";

// A real 2x screen, as on a Mac or a phone. Playwright's deviceScaleFactor
// only magnifies a 1x layout in Chromium, where every box snaps to a whole CSS
// px; the launch flag scales the layout, and needs the emulated viewport off.
test.use({
  viewport: async ({ browserName, viewport }, use) => use(browserName === "chromium" ? null : viewport),
  deviceScaleFactor: async ({ browserName, deviceScaleFactor }, use) =>
    use(browserName === "chromium" ? undefined : deviceScaleFactor),
  launchOptions: async ({ browserName, launchOptions }, use) =>
    use(
      browserName === "chromium"
        ? { ...launchOptions, args: [...(launchOptions.args ?? []), "--force-device-scale-factor=2", "--window-size=1280,1600"] }
        : launchOptions,
    ),
});

const FONTS: [string, string][] = [
  ['400 14px "Noto Sans TC"', "國"],
  ['700 15px "Noto Sans TC"', "國"],
  ['400 14px "Schibsted Grotesk"', "H"],
  ['600 14px "Schibsted Grotesk"', "H"],
];

/** `mark` and `text` in each element `row` matches. */
async function rowsOf(row: Locator, mark: string, text: string): Promise<PaintedRow[]> {
  await expect(row.first()).toBeVisible();
  return (await row.all()).map((r, i) => ({ what: `${mark} ${i}`, mark: r.locator(mark).first(), text: r.locator(text).first() }));
}

/** Browsers draw letters on whole pixels, which alone can be 0.5px. */
async function expectLevel(page: Page, rows: PaintedRow[]) {
  const painted = await paintedOffsets(page, rows);
  expect(painted.filter((p) => !(Math.abs(p.low) <= 0.6))).toEqual([]);
}

for (const engine of ["", " @webkit"]) {
  test.describe(`level with its text${engine}`, () => {
    test.beforeEach(async ({ page, browserName }) => {
      if (browserName === "webkit") await page.setViewportSize({ width: 1280, height: 1600 });
      await loadProductionFonts(page, FONTS);
    });

    test("the icon of a settings row", async ({ mount, page }) => {
      await mount(<InfoHintStory mode="settings" />);
      await expectLevel(page, await rowsOf(page.locator(".set-entry"), ".set-entry__icon svg", ".set-entry__name"));
    });

    test("the icon of a profile menu row", async ({ mount, page }) => {
      await mount(<InfoHintStory mode="menu" />);
      await expectLevel(page, await rowsOf(page.locator(".profile-dd__row"), ".profile-dd__row-icon svg", ".profile-dd__row-title"));
    });

    test("the icon of the chat search field", async ({ mount, page }) => {
      await mount(<ChatSuggestedRepliesStory name="小明" />);
      await page.getByTestId("chat-header-search").click();
      await expectLevel(page, await rowsOf(page.locator(".chat-search__box"), "svg", "input"));
    });

    test("the refresh icon beside the version", async ({ mount, page }) => {
      // The version is in the machine's own monospace font. In DejaVu Sans Mono
      // at this size, Chromium on Linux moves the text up a device pixel: it
      // takes one from the ascent whenever it has rounded the descent down.
      await page.addStyleTag({ content: ".sw-build__version { font-family: var(--font-sans) !important }" });
      await mount(<SoftwareUpdateStory verdict="up_to_date" />);
      await page.getByText("系統更新與備份", { exact: true }).first().click();
      await expectLevel(page, await rowsOf(page.locator(".sw-build__headline"), ".sw-refresh svg", ".sw-build__version"));
    });

    test("the chevron of a lore directory group, and the icon and chevron of its cards", async ({ mount, page }) => {
      await mount(<LoreRowHeadStory />);
      const card = page.locator(".lore-dir-card__head").filter({ has: page.locator(".lore-dir-card__glyph") });
      await expectLevel(page, [
        ...(await rowsOf(page.locator(".chat-groups__heading"), "svg", ".chat-groups__heading-label")),
        ...(await rowsOf(card, ".lore-dir-card__glyph svg", ".lore-dir-card__name")),
        ...(await rowsOf(card, ".lore-dir-card__mark svg", ".lore-dir-card__name")),
      ]);
    });

    test("the reset button beside an account's estimate", async ({ mount, page }) => {
      await mount(<AccountCostResetButtonStory />);
      await expectLevel(page, await rowsOf(page.locator(".mon-acct"), ".mp-cost-reset", ".mon-acct__cost"));
    });

    test("the icon of a reply card's send button", async ({ mount, page }) => {
      await mount(<ReplyMultiSelectStory />);
      await expectLevel(page, await rowsOf(page.getByTestId("card-multi").locator(".reply-composer__send-row"), ".chat__send svg", ".chat__send"));
    });

    test("the waiting icon of a step", async ({ mount, page }) => {
      const cmp = await mount(<TaskCardStepWaitingStory />);
      await cmp.locator(".task-card__head").first().click();
      await expectLevel(page, await rowsOf(page.locator(".task-step__waiting"), "svg", ".task-step__waiting-label"));
    });

    test("the clock of a task that waits for another", async ({ mount, page }) => {
      await mount(<TaskCardLongTokenStory />);
      await expectLevel(page, await rowsOf(page.locator(".task-card__waiting"), "svg", ".task-card__dep-no"));
    });

    test("the icon that opens a worker's task, beside its name in the rail", async ({ mount, page }) => {
      await mount(<OutsourceRowLabelStory mobile={false} />);
      const line = page.getByTestId("outsource-row-ow-first").locator(".outsource-row__line");
      await expectLevel(page, await rowsOf(line, ".outsource-row__task-open svg", ".outsource-row__codename"));
    });

    for (const [surface, line, name] of [
      ["chat header", ".chat__header-name", ":scope > span:last-of-type"],
      ["identity card", ".mp-identity__line", ".outsource-row__codename"],
      ["asker block", ".person-block__name-line", ".person-block__name"],
    ] as const) {
      test(`the icon that opens a worker's task, beside its name in the ${surface}`, async ({ mount, page }) => {
        await mount(<OpenTaskIconStory surface={surface} codename="T-1002" taskNo="T-1002" />);
        await expectLevel(page, await rowsOf(page.locator(line), ".outsource-row__task-open svg", name));
      });
    }
  });
}

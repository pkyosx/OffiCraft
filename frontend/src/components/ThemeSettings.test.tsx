// ThemeSettings (T-16a1 P3b): the 設定/主題 management surface that theme
// management MOVED to from the profile dropdown. Covers import (moved verbatim
// + injection block), friendly grouped colour editing, and the 用詞 (wording)
// overlay editor round-trip.

import { describe, it, expect, beforeEach, vi, afterEach, onTestFinished } from "vitest";

vi.mock("../lib/seasonalSchedule", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/seasonalSchedule")>()),
  SEASONAL_SCHEDULE: [
    {
      id: "harvest-2000",
      start: new Date(2000, 9, 24),
      end: new Date(2000, 10, 1),
      theme: "harvest-2000.theme.json",
    },
  ],
}));
vi.mock("../lib/themeSets", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/themeSets")>();
  return {
    ...real,
    BUILTIN_THEME_SETS: [
      ...real.BUILTIN_THEME_SETS,
      {
        id: "octopus",
        name: { zh: "小章魚", en: "Octopus" },
        dayParts: [
          { start: "06:00", theme: "octopus-day" },
          { start: "18:00", theme: "octopus-night" },
        ],
      },
      {
        id: "dusk-desk",
        name: { zh: "黃昏桌", en: "Dusk desk" },
        dayParts: [
          { start: "07:00", theme: "modern-office-desk-day" },
          { start: "17:00", theme: "dusk" },
        ],
      },
    ],
  };
});
// The shipped files embed canvas images of up to 1.16 MB that jsdom re-parses on
// every render of a thumbnail showing one; the schedule cases ran into the 5 s
// timeout on CI. Each picture is swapped for a 1×1 PNG, so it is still drawn.
vi.mock("../lib/bundledBuiltinThemes", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/bundledBuiltinThemes")>();
  const pixel =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
  return {
    ...real,
    loadBundledBuiltinTheme: async (id: string) => {
      const bundle = await real.loadBundledBuiltinTheme(id);
      const backgrounds = bundle.backgrounds && Object.fromEntries(Object.keys(bundle.backgrounds).map((k) => [k, pixel]));
      return { ...bundle, backgrounds };
    },
  };
});
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { render, fireEvent, within, act, waitFor } from "@testing-library/react";
import { THEME_COLOR_TOKENS } from "../styles/themeTokens.generated";
import { MESSAGE_KEYS } from "../i18n/messageKeys.generated";
import { I18nProvider } from "../i18n";
import { zh } from "../i18n/locales/zh";
import { en } from "../i18n/locales/en";
import { makeMessages } from "../i18n/compose";
import { ThemeSettings } from "./ThemeSettings";
import { tokenMeta } from "../lib/themeTokenMeta";
import { MAX_AVATAR_BYTES, MAX_CUSTOM_THEMES } from "../lib/themeBundleCore";
import { __resetMock, __setMockNoAppearance } from "../api/mock";
import { api } from "../api";
import { ApiError } from "../api/errors";
import { codeForStatus } from "../api/errorCodes";
import type { ThemeBundle } from "../lib/themeBundle";
import officeLightTheme from "../../../themes/office-light.theme.json" with { type: "json" };
import { setToken, clearToken } from "../api/auth";
import { infoHintText } from "../test/infoHint";

/** The 主題庫 block — theme names also appear as options in 外觀's select. */
function library(utils: ReturnType<typeof render>) {
  return within(utils.getByTestId("theme-library"));
}

const SENTINEL = "偽造";

// ── Why this file never runs a *ByLabelText / *ByRole query against the whole
// container once the EDIT view is open (T-e2e9; owner ruling rc-cf2a2982f31d) ──
//
// Opening the edit view mounts the whole 用詞 list — all 866 controlled inputs,
// because that list shares one form with the colour and font fields (the list is
// deliberately NOT virtualised, owner ruling 2026-08-02).
//
// dom-testing-library's label lookup walks every labelable element and reads
// `input.labels`; jsdom answers each of those by re-walking the entire document.
// N inputs therefore cost N document walks PER QUERY — O(N²). Measured on this
// very form, same element, same run:
//
//     document.getElementById("ts-canvas-bg-mode")           0 ms
//     container.querySelectorAll("input")  (all 866, once) 119 ms
//     within(<the row it lives in>).getByLabelText(…)      189 ms
//     utils.getByLabelText(…)   ← whole container       16,813 ms
//
// So the fix is not a bigger ceiling (one was tried: 5s → 20s, and 3 of 5 runs
// still went red on a busy machine). The fix is to SCOPE the query. Every helper
// below narrows to a container holding a handful of elements first.
//
// 🔴 Scoping deliberately KEEPS the label lookup rather than swapping in an id.
// `*ByLabelText` does not only find the element — it proves the input is really
// bound to its label, which is what a screen reader reads out. Reaching for
// `getElementById` would be faster still (0 ms) but would leave a broken or
// missing label GREEN, and two of the three capabilities the owner traded the
// virtualisation back for are accessibility ones. Narrowing the container costs
// the binding nothing: every query below is still a label query, so each one is
// still a witness that its own field is labelled.
//
// 🔴 THIS IS A TEST-ENVIRONMENT COST, NOT A USER COST. Do not quote these numbers
// as evidence that dropping virtualisation made the product slow — a real browser
// has no `input.labels` re-walk, and the CT guards open the same 866-row panel in
// tens of milliseconds.

/** The one row a colour token is edited in — a handful of elements, not 866. */
function colourRow(
  utils: ReturnType<typeof render>,
  label: string
): HTMLElement {
  const row = Array.from(
    utils.container.querySelectorAll(".ts-color-row")
  ).find((r) => r.querySelector(".ts-color-name")?.textContent === label);
  if (!row) throw new Error(`no .ts-color-row labelled ${label}`);
  return row as HTMLElement;
}

/** The image slot group headed by `label` — found by its own heading, NOT by
 * position, for the reason spelled out in canvasBgSlots below. */
function imageSlots(
  utils: ReturnType<typeof render>,
  label: string
): HTMLElement {
  const group = Array.from(
    utils.container.querySelectorAll(".ts-avatar-slots")
  ).find((g) => g.querySelector(".ts-avatar-label")?.textContent === label);
  if (!group) throw new Error(`no .ts-avatar-slots headed ${label}`);
  return group as HTMLElement;
}

/** The 外框背景 slot group — where the lay-down mode <select> lives. */
function canvasBgSlots(utils: ReturnType<typeof render>): HTMLElement {
  // Found by its own heading, NOT by position. "the last .ts-avatar-slots"
  // reads correctly today, but the moment anyone adds an image group after
  // this one the NEGATIVE assertion below ("no lay-down mode until there is
  // an image") starts querying the wrong group and goes silently tautological
  // — it would pass by looking in a place the field was never going to be.
  const group = Array.from(
    utils.container.querySelectorAll(".ts-avatar-slots")
  ).find(
    (g) => g.querySelector(".ts-avatar-label")?.textContent === s.themeCanvasBg
  );
  if (!group)
    throw new Error(`no .ts-avatar-slots headed ${s.themeCanvasBg}`);
  return group as HTMLElement;
}

/**
 * The 用詞 search box. This one is fetched structurally rather than by label,
 * because the only container that holds it IS the 866-row list — there is no
 * smaller scope to narrow to, so a label query here is exactly the O(N²) case.
 * Its accessible name is therefore ASSERTED instead of being used to find it:
 * the binding keeps a witness, at O(1) instead of 16 seconds.
 */
function wordingSearch(utils: ReturnType<typeof render>): HTMLElement {
  const el = utils.container.querySelector(".ts-wording-search");
  if (!el) throw new Error("no .ts-wording-search in the edit view");
  expect(el.getAttribute("aria-label")).toBe(s.themeWordingSearch);
  return el as HTMLElement;
}

/** 儲存 / 取消 — two buttons, so a role query over them is cheap. */
function formActions(utils: ReturnType<typeof render>): HTMLElement {
  const el = utils.container.querySelector(".ts-form-actions");
  if (!el) throw new Error("no .ts-form-actions in the edit view");
  return el as HTMLElement;
}

// ── 🔴 CLICK FIRST, THEN await settle() — NEVER fireEvent INSIDE act ────────
//
// Every theme action is a real request now (T-83ef), and the provider's
// handlers re-read `themeRef.current` AFTER their await — that is the check
// that stops a slow response repainting a theme the owner already left, and
// the same identity check `bundleFor` makes.
//
// Wrapping the click in `await act(async () => { fireEvent.click(x); await
// tick; })` puts React's re-render in act's queue while the mock's promise
// resolves on the very next microtask — so the callback reads a ref from BEFORE
// the click and takes the "you already moved on" branch. The whole action then
// silently does nothing, and a test written that way asserts against the state
// the click was supposed to change.
//
// `fireEvent` on its own is already act-wrapped by RTL and flushes React
// synchronously, so clicking first and settling after reproduces the real
// browser order (render, then response) instead of inverting it.

/** Let every pending request settle and React flush what they produced. */
async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

/** 儲存 — AWAITED (T-83ef). The editor's save goes through
 * `await saveTheme(bundle)`, i.e. one real PUT per theme, so "the click
 * happened" and "the write landed" are no longer the same instant. */
async function clickSave(utils: ReturnType<typeof render>) {
  fireEvent.click(within(formActions(utils)).getByRole("button", { name: p.save }));
  await settle();
}

const p = zh.profile;
const s = zh.settings;

// ── reading the server back (T-83ef) ────────────────────────────────────────
// Themes LEFT settings.custom_themes and became their own resource, so the
// question "did the theme really land on the server?" is asked of /api/themes
// now. The two doors are deliberately separate here as well: the LIST answers
// id + name only (never colours — a helper that returned bundles from the list
// would let a test read a field the real list row does not carry), and the
// per-theme read is the only thing that carries a bundle.

/** The ids the server actually holds, in its own order. */
async function savedIds(): Promise<string[]> {
  return (await api.listThemes()).map((x) => x.id);
}

/** ONE saved bundle IN FULL — colours, wording, images. */
function savedTheme(id: string): Promise<ThemeBundle> {
  return api.getTheme(id);
}

/** Open a listed theme's editor. ASYNC on purpose: 編輯 no longer has the
 * bundle in hand — it fetches it (or takes the active one) before the edit view
 * can exist at all, so the click and the form are two different ticks. */
async function openEditor(
  utils: ReturnType<typeof render>,
  name: string
): Promise<void> {
  fireEvent.click(await utils.findByLabelText(`${p.themeEdit} ${name}`));
  await settle();
}

// Let the provider's mount reconcile (getServerSettings) settle BEFORE we touch
// the custom-theme set — otherwise its late-resolving GET overwrites an import
// with the (still-empty) server value. 外觀 and 主題庫 are both on the page.
async function renderManage() {
  let utils!: ReturnType<typeof render>;
  await act(async () => {
    utils = render(
      <I18nProvider>
        <ThemeSettings crumbs={[{ label: zh.settings.title }]} />
      </I18nProvider>
    );
    await new Promise((r) => setTimeout(r, 0));
  });
  return utils;
}

const themeSelect = (utils: ReturnType<typeof render>) =>
  utils.getByRole("combobox", { name: s.themePick }) as HTMLSelectElement;

// The 外觀 block.
const appearancePanel = (utils: ReturnType<typeof render>) =>
  utils.getByTestId("theme-appearance-panel");

/** Make `id` the selected theme through 外觀's 主題 select. */
async function pickTheme(utils: ReturnType<typeof render>, id: string) {
  fireEvent.change(themeSelect(utils), { target: { value: id } });
  await settle();
}

/** 依時段切換 on — a settings PATCH that follows the default set. */
async function turnOnSchedule(utils: ReturnType<typeof render>) {
  fireEvent.click(utils.getByRole("switch", { name: s.themeSchedule }));
  await settle();
  await settle();
}

async function selectedTheme(utils: ReturnType<typeof render>): Promise<string> {
  return themeSelect(utils).value;
}

beforeEach(() => {
  __resetMock();
  __setMockNoAppearance();
  clearToken();
  // Several tests below stand a seam up on purpose (a rejecting putTheme, a
  // getTheme that never resolves). A spy that outlived its test would make the
  // NEXT one green or red for a reason that is not in it.
  vi.restoreAllMocks();
  localStorage.removeItem("oc.theme");
  localStorage.removeItem("oc.bgMotion");
  document.documentElement.removeAttribute("style");
  delete document.documentElement.dataset.theme;
});

async function importBundle(
  utils: Awaited<ReturnType<typeof renderManage>>,
  bundle: unknown
) {
  fireEvent.click(utils.getByText(p.themeImport));
  fireEvent.change(utils.getByLabelText(p.themeImportTitle), {
    target: { value: JSON.stringify(bundle) },
  });
  // Awaited: the import is a real per-theme PUT now, so the list it lands on
  // is a tick away from the click.
  fireEvent.click(utils.getByText(p.themeConfirmImport));
  await settle();
}

describe("ThemeSettings · import", () => {
  it("imports a pasted bundle, lists it, and lands it on the server", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    await importBundle(utils, {
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-accent": "#0b1020" },
    });
    expect(await library(utils).findByText("午夜藍")).toBeTruthy();
    expect(await savedIds()).toContain("midnight");

    // WHICH KIND a theme is comes from the group it sits in.
    const rows = Array.from(utils.container.querySelectorAll(".ts-row"));
    const rowOf = (name: string) =>
      rows.find((r) => r.textContent?.includes(name));
    const headOf = (name: string) =>
      rowOf(name)?.closest(".ts-list")?.querySelector(".ts-group-head")
        ?.textContent;
    expect(headOf(zh.themeIdentity.office)).toBe(zh.themeMarkers.builtinGroup);
    expect(headOf("午夜藍")).toBe(zh.themeMarkers.customGroup);
  });

  it("puts the built-in and the custom rows in separate labelled groups", async () => {
    // Round 4 (BLOCKER-A): the row CHIP alone was forgeable — a pack controlled
    // its text (settings.themeBuiltinTag was overridable), its colour
    // (--color-seg-fill / --color-icon-violet-bg) and the row's own name, so two
    // identical 「辦公室 [內建]」 rows could be produced. The grouping is what a
    // theme cannot reach: it is STRUCTURE. Round 8 handed the heading text back
    // to packs (themeMarkers.* is overridable wording again) and round 7 removed
    // the quick picker's mirroring <optgroup>, so what this pins is the render —
    // which group a row lands in — and nothing else.
    setToken("owner-token");
    const utils = await renderManage();
    await importBundle(utils, {
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-accent": "#0b1020" },
    });
    await library(utils).findByText("午夜藍");

    const groupOf = (name: string) => {
      const row = Array.from(utils.container.querySelectorAll(".ts-row")).find(
        (r) => r.textContent?.includes(name)
      );
      const list = row?.closest(".ts-list");
      const head = list?.querySelector(".ts-group-head");
      return { head: head?.textContent, labelled: list?.getAttribute("aria-labelledby"), id: head?.id };
    };

    const builtin = groupOf(zh.themeIdentity.office);
    expect(builtin.head).toBe(zh.themeMarkers.builtinGroup);
    expect(builtin.labelled).toBe(builtin.id);

    const custom = groupOf("午夜藍");
    expect(custom.head).toBe(zh.themeMarkers.customGroup);
    expect(custom.labelled).toBe(custom.id);

    // Two DIFFERENT groups — a custom row never lands under the built-in
    // heading, whatever it is called.
    expect(custom.id).not.toBe(builtin.id);
  });

  it("keeps the built-in row's own name when a pack forges everything else", async () => {
    // The round-3/4 recipe, re-pointed at what round 8 left standing. A pack may
    // now re-word the 內建 / 自訂 labels, re-value every colour the headings read,
    // and call ITSELF 辦公室 — the owner does not want any of that policed
    // (「這是大家自己用的,自己要怎麼搞我們不用特別管」). The ONE thing it must not
    // reach is the BUILT-IN theme's own name: that was the original bug — a
    // 「精靈村」 pack renamed the shipped theme too and there was no way back to it.
    setToken("owner-token");
    const utils = await renderManage();
    await importBundle(utils, {
      id: "forge",
      name: zh.themeIdentity.office,
      colors: { "--color-text-muted": "#8b7ae8" },
      // EVERY overridable message code re-valued to a sentinel, plus a direct
      // shot at the theme-identity subtree. If the built-in row reads any key a
      // `wording` overlay can reach, the sentinel shows up on screen.
      wording: {
        zh: {
          ...Object.fromEntries(MESSAGE_KEYS.map((k) => [k, SENTINEL])),
          "themeIdentity.office": SENTINEL,
          "themeIdentity.officeLight": SENTINEL,
        },
      },
    });
    const rowsNamedOffice = () =>
      Array.from(utils.container.querySelectorAll(".ts-row")).filter((r) =>
        r.textContent?.includes(zh.themeIdentity.office)
      );
    // Two rows called 辦公室 is now a legal state, and the import went through.
    expect(rowsNamedOffice().length).toBe(2);

    // Make the forging pack the ACTIVE theme, so its wording overlay is live.
    await pickTheme(utils, "forge");
    // The overlay really IS live — without this the assertion below would pass
    // on a page where no wording was applied at all.
    expect(utils.getByTestId("ts-group-builtin").textContent).toBe(SENTINEL);

    // …and yet the built-in row STILL says 辦公室 — the overlay never reached
    // themeIdentity, so the shipped theme is still findable, which is the
    // whole of the guarantee that remains.
    const builtinList = utils.getByTestId("ts-group-builtin").closest(".ts-list");
    const builtinRows = Array.from(builtinList?.querySelectorAll(".ts-row") ?? []);
    expect(builtinRows.map((r) => r.querySelector(".ts-name")?.textContent)).toEqual([
      zh.themeIdentity.office,
      zh.themeIdentity.officeLight,
      zh.themeIdentity.deskDay,
      zh.themeIdentity.deskDusk,
      zh.themeIdentity.deskNight,
      "OffiCraft 插畫風・早上",
      "OffiCraft 插畫風・中午",
      "OffiCraft 插畫風・下午",
      "OffiCraft 插畫風・晚上",
      "雪山纜車・早上",
      "雪山纜車・中午",
      "雪山纜車・下午",
      "雪山纜車・晚上",
      "極光露營・早上",
      "極光露營・中午",
      "極光露營・下午",
      "極光露營・晚上",
    ]);
    for (const row of builtinRows) expect(row.textContent).not.toContain(SENTINEL);
  });

  it("paints the group headings with a pack-settable colour token", async () => {
    // Round 4 pointed .ts-group-head at a reserved --color-marker-* slot so a
    // pack could not hide the headings. The slot was valued for the built-in
    // DARK theme, so under a light pack the headings measured 1.98:1 and were
    // near-invisible for everyone — the guard cost more than it bought. Round 8
    // sends the colour back through the ordinary theme slot the rest of the
    // muted text uses, and drops the reserved family entirely.
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "theme-settings.css"),
      "utf8"
    );
    const at = css.indexOf(".ts-group-head {");
    expect(at).toBeGreaterThan(-1);
    const block = css.slice(at, css.indexOf("}", at) + 1);
    expect(block, block).toContain("var(--color-text-muted)");
    // Every var() it reads is a token a bundle may re-value…
    const read = (block.match(/var\(\s*(--[\w-]+)/g) ?? []).map((v) =>
      v.replace(/var\(\s*/, "")
    );
    expect(read.length).toBeGreaterThan(0);
    for (const token of read) {
      expect(THEME_COLOR_TOKENS, token).toContain(token);
    }
    // …and the reserved family is gone from the stylesheet and the whitelist
    // alike, so nothing is left half-removed.
    expect(css).not.toContain("--color-marker-");
    for (const token of THEME_COLOR_TOKENS) {
      expect(token.startsWith("--color-marker-")).toBe(false);
    }
  });


  it("imports a pack with unrecognised wording codes and warns which were skipped", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    await importBundle(utils, {
      id: "elfvillage",
      name: "精靈村",
      colors: { "--color-accent": "#0b1020" },
      wording: {
        zh: { "nav.tasks": "任務榜", "profile.themeOffice": "精靈村", "typo.not.a.key": "x" },
      },
    });
    // The import SUCCEEDED — the pack is listed and landed on the server.
    expect(await library(utils).findByText("精靈村")).toBeTruthy();
    expect(await savedIds()).toContain("elfvillage");
    // …and the recognised override survived while the unknown ones did not.
    expect((await savedTheme("elfvillage")).wording).toEqual({
      zh: { "nav.tasks": "任務榜" },
    });
    // …and the drop is named on screen instead of being silent.
    expect(utils.getByTestId("theme-import-skipped").textContent).toBe(
      makeMessages(zh, "zh").themeImportSkipped(2, [
        "profile.themeOffice",
        "typo.not.a.key",
      ])
    );
  });

  it("names only the first few skipped codes and lets the count carry the rest", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    const junk: Record<string, string> = {};
    for (let i = 1; i <= 30; i++) junk[`junk.key.${i}`] = "x";
    await importBundle(utils, {
      id: "noisy",
      name: "吵雜",
      colors: { "--color-accent": "#0b1020" },
      wording: { zh: junk },
    });
    expect(await library(utils).findByText("吵雜")).toBeTruthy();
    expect(utils.getByTestId("theme-import-skipped").textContent).toBe(
      makeMessages(zh, "zh").themeImportSkipped(30, [
        "junk.key.1",
        "junk.key.2",
        "junk.key.3",
      ])
    );
  });

  it("blocks an injection-shaped bundle inline and never reaches the server", async () => {
    const utils = await renderManage();
    await importBundle(utils, {
      id: "evil",
      name: "Evil",
      colors: { "--color-bg": "red; } body { background: url(x)" },
    });
    expect(utils.getByLabelText(p.themeImportTitle)).toBeTruthy();
    expect(utils.container.querySelector(".set-error")).toBeTruthy();
    expect(await savedIds()).toEqual([]);
  });
});

describe("ThemeSettings · colour editing", () => {
  it("shows friendly names grouped by purpose — never the raw --color-* token", async () => {
    const utils = await renderManage();
    await importBundle(utils, {
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-accent": "#0b1020", "--color-bg": "#040506" },
    });
    await openEditor(utils, "午夜藍");

    // The friendly group + label are shown; the raw token is not visible text.
    const colorSection = utils.container.querySelector(".ts-color-group__label");
    expect(colorSection?.textContent).toBe("主色"); // brand group heading
    expect(utils.getAllByText("主色").length).toBeGreaterThan(0); // group + accent label
    expect(utils.queryByText("--color-accent")).toBeNull();
  });

  it("round-trips an edited colour value through save, leaving out an older file's logo and logo-gradient colours", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    await importBundle(utils, {
      id: "midnight",
      name: "午夜藍",
      colors: {
        "--color-accent": "#0b1020",
        "--color-logo-grad-from": "#1f5a48",
        "--color-logo-grad-to": "#123a30",
      },
      logo: "data:image/png;base64,iVBORw0KGgoB",
    });
    await openEditor(utils, "午夜藍");
    // The value text field carries the friendly label as its accessible name.
    fireEvent.change(within(colourRow(utils, "主色")).getByLabelText("主色"), {
      target: { value: "#ffffff" },
    });
    await clickSave(utils);

    expect(await savedTheme("midnight")).toEqual({
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-accent": "#ffffff" },
    });
  });

  it("saves an edit to a theme the server already stores under a seasonal theme's id", async () => {
    setToken("owner-token");
    await api.putTheme({
      id: "harvest-2000",
      name: "豐收",
      colors: { "--color-accent": "#0b1020" },
    });
    const utils = await renderManage();
    await library(utils).findByText("豐收");
    await openEditor(utils, "豐收");
    fireEvent.change(within(colourRow(utils, "主色")).getByLabelText("主色"), {
      target: { value: "#ffffff" },
    });
    await clickSave(utils);

    expect(utils.container.querySelector(".set-error")).toBeNull();
    const b = await savedTheme("harvest-2000");
    expect(b?.colors["--color-accent"]).toBe("#ffffff");
  });
});

describe("ThemeSettings · wording overlay", () => {
  it("stores a wording override and lands it on the server bundle", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    await importBundle(utils, {
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-accent": "#0b1020" },
    });
    await openEditor(utils, "午夜藍");

    // Narrow the (large) wording list to exactly one code by searching the code.
    fireEvent.change(wordingSearch(utils), {
      target: { value: "common.apply" },
    });
    const list = utils.container.querySelector(
      ".ts-wording-list"
    ) as HTMLElement;
    const input = within(list).getByRole("textbox");
    fireEvent.change(input, { target: { value: "套用替代" } });
    await clickSave(utils);

    const b = await savedTheme("midnight");
    expect(b?.wording?.zh?.["common.apply"]).toBe("套用替代");
  });

  it("keeps the boundary spaces of a sentence-fragment override", async () => {
    // Several codes T-081b made overridable are sentence FRAGMENTS whose
    // leading/trailing space is load-bearing: uninstallWarnBody2 is 「」上還有 」
    // and Body3 opens with a space, so the composed sentence reads
    // 「Alpha」上還有 3 位成員…. Trimming what the owner typed would make the
    // product's own editor render 「上還有3位成員」 — the editor corrupting the
    // very strings the ticket just opened up.
    setToken("owner-token");
    const utils = await renderManage();
    await importBundle(utils, {
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-accent": "#0b1020" },
    });
    await openEditor(utils, "午夜藍");

    fireEvent.change(wordingSearch(utils), {
      target: { value: "uninstallWarnBody2" },
    });
    const list = utils.container.querySelector(
      ".ts-wording-list"
    ) as HTMLElement;
    fireEvent.change(within(list).getByRole("textbox"), {
      target: { value: "」上頭還有 " },
    });
    await clickSave(utils);

    const b = await savedTheme("midnight");
    const stored = b?.wording?.zh?.["monitor.machine.uninstallWarnBody2"];
    expect(stored).toBe("」上頭還有 ");

    // …and the fragment composes into a sentence that still has its spaces.
    const themed = { ...zh, monitor: { ...zh.monitor, machine: { ...zh.monitor.machine, uninstallWarnBody2: stored! } } };
    expect(makeMessages(themed, "zh").machineUninstallWarnBody("Alpha", 3)).toBe(
      "「Alpha」上頭還有 3 位成員在線上。現在解除安裝會讓他們斷線——建議先讓相關成員下線。仍要繼續嗎？"
    );
  });
});

// The 用詞 list renders EVERY overridable code — all 866 of them, all in the
// document at once. It was briefly virtualised (T-8115) and the owner reverted
// that (2026-08-02): the editor is opened rarely and themes usually arrive by
// import, so the measured open cost was judged not worth the three capabilities
// windowing took away (keyboard/AT order, the browser's own find, whole-page
// select-all and print).
//
// These tests assert PRESENCE, not "row X is absent" — the invariant is "not one
// code may be missing". The one that pins keyboard/AT order lives here too, but
// note what each layer can and cannot see: jsdom can read DOM order and what is
// in the document, and it cannot press a real Tab. The browser half is in
// visual-guards/wording-list-full.ct.spec.tsx.
describe("ThemeSettings · wording list is browsable in full", () => {
  async function openWordingEditor() {
    setToken("owner-token");
    const utils = await renderManage();
    await importBundle(utils, {
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-accent": "#0b1020" },
    });
    await openEditor(utils, "午夜藍");
    const list = utils.container.querySelector(
      ".ts-wording-list"
    ) as HTMLElement;
    return { utils, list };
  }

  const codesIn = (list: HTMLElement) =>
    Array.from(list.querySelectorAll("[data-wording-code]")).map((r) =>
      r.getAttribute("data-wording-code")
    );

  // The scroll offset the virtualised list used to move its window well past
  // row 0. It is kept only so the "scrolling changes nothing" test scrolls to a
  // place that USED to matter; 48px is the row pitch that implementation
  // measured in Chromium.
  const ROW_PITCH_PX = 48;

  it("has every one of the 866 codes in the document, with no search at all", async () => {
    const { utils, list } = await openWordingEditor();

    // Nothing is filtered out before the owner has typed anything.
    expect(list.getAttribute("data-wording-total")).toBe(
      String(MESSAGE_KEYS.length)
    );
    // The list opens at the top of the code set…
    expect(codesIn(list)).toContain(MESSAGE_KEYS[0]);
    // …and a screen reader is told how long the list really is, not how many
    // rows happen to be mounted right now.
    const firstRow = list.querySelector(
      `[data-wording-code="${MESSAGE_KEYS[0]}"]`
    ) as HTMLElement;
    expect(firstRow.getAttribute("aria-setsize")).toBe(
      String(MESSAGE_KEYS.length)
    );
    expect(firstRow.getAttribute("aria-posinset")).toBe("1");
    // …and every single code is in the document, without scrolling anywhere.
    // No scroll walk: with nothing unmounted there is no window to advance, and
    // a walk would only re-measure the same set N times. The invariant is the
    // same one the walk used to establish — not one code missing — so a cap of
    // any size (v1's slice(0, 30), a 400-row window, anything) still reds it.
    const seen = new Set(codesIn(list));
    const missed = MESSAGE_KEYS.filter((c) => !seen.has(c));
    expect(missed).toEqual([]);
    expect(seen.size).toBe(MESSAGE_KEYS.length);

    // The last code is not a read-only tail: it is the same editable input as
    // any other row, and what is typed into it lands on the saved bundle.
    const last = MESSAGE_KEYS[MESSAGE_KEYS.length - 1];
    const row = list.querySelector(
      `[data-wording-code="${last}"]`
    ) as HTMLElement;
    fireEvent.change(within(row).getByRole("textbox"), {
      target: { value: "末列也能改" },
    });
    await clickSave(utils);
    const b = await savedTheme("midnight");
    expect(b?.wording?.zh?.[last]).toBe("末列也能改");
  });

  it("shows ALL of a search's matches, not a first-N slice of them", async () => {
    const { list } = await openWordingEditor();

    // "task" matches well over a hundred codes — the case where a display cap
    // would quietly swallow the tail and tell the owner to search harder.
    act(() => {
      fireEvent.change(
        (list.parentElement as HTMLElement).querySelector(
          ".ts-wording-search"
        ) as HTMLElement,
        { target: { value: "task" } }
      );
    });
    const matchedByCode = MESSAGE_KEYS.filter((c) =>
      c.toLowerCase().includes("task")
    );
    expect(matchedByCode.length).toBeGreaterThan(100);
    // The panel also matches the English/current text, so its result set is a
    // superset of the codes that merely contain the word.
    const total = Number(list.getAttribute("data-wording-total"));
    expect(total).toBeGreaterThanOrEqual(matchedByCode.length);

    // Every match is in the document — including the ones past the first
    // screenful, which is exactly where a cap hides the tail.
    const seen = new Set(codesIn(list));
    expect(matchedByCode.filter((c) => !seen.has(c))).toEqual([]);
    expect(seen.size).toBe(total);
  });

  it("does not move a row out from under the cursor when you start typing in it", async () => {
    // Regression guard: an earlier attempt at this panel ordered overridden
    // codes first, so the first keystroke in row N teleported that row to the
    // top — away from the caret, and possibly off screen. Row order is the
    // code order, and typing an override is not allowed to disturb it.
    //
    // ⚠️ This one has NO discriminating power over the windowing change: the
    // pre-windowing component listed rows in MESSAGE_KEYS order too, with no
    // reordering logic anywhere, so it was already true before the diff that
    // introduced it. It is a forward guard against re-introducing that v1
    // ordering, plus one live assertion about THIS component
    // (`scrollTop` stays 1200 — red if anyone wires resetWordingScroll into
    // setWordingAt). Do not count it among the tests that hold the windowing
    // itself up; those are the two reachability tests above.
    const { list } = await openWordingEditor();

    act(() => {
      list.scrollTop = 1200;
      fireEvent.scroll(list);
    });
    const before = codesIn(list);
    const target = before[5]!;
    const rowOf = (code: string) =>
      list.querySelector(`[data-wording-code="${code}"]`) as HTMLElement;
    const inputOf = (code: string) =>
      within(rowOf(code)).getByRole("textbox") as HTMLInputElement;

    fireEvent.change(inputOf(target), { target: { value: "甲" } });
    expect(codesIn(list)).toEqual(before);
    expect(inputOf(target).value).toBe("甲");

    // …and it stays put as the override grows, too.
    fireEvent.change(inputOf(target), { target: { value: "甲乙" } });
    expect(codesIn(list)).toEqual(before);
    expect(list.scrollTop).toBe(1200);
    expect(inputOf(target).value).toBe("甲乙");
  });

  it("keeps the whole set — and its reading order — after the list scrolls away", async () => {
    // The regression this replaces a test for: while the list was virtualised it
    // had to keep the FOCUSED row mounted (unmounting the element focus lives in
    // hands focus to <body> and the caret is gone), and that pinned row was
    // rendered after the window — so sequential DOM order, which both Tab and a
    // screen reader's virtual cursor read, ran …865, 866, 1 and Tab out of the
    // row left the list entirely.
    //
    // With nothing unmounted there is no pin and no reordering. This asserts the
    // two halves jsdom can actually see: the set does not shrink when the list
    // is scrolled, and DOM order is monotonic. Pressing a real Tab is the
    // browser half — visual-guards/wording-list-full.ct.spec.tsx.
    const { list } = await openWordingEditor();

    const code = codesIn(list)[0]!;
    const input = within(
      list.querySelector(`[data-wording-code="${code}"]`) as HTMLElement
    ).getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "我的未存編輯" } });
    act(() => {
      input.focus();
    });
    expect(document.activeElement).toBe(input);

    // Scroll far past it — the offset that used to move the window off row 0.
    act(() => {
      list.scrollTop = 300 * ROW_PITCH_PX;
      fireEvent.scroll(list);
    });

    // Not one code left the document, and the focused row is the same element
    // (so the caret cannot have been handed back to <body>).
    expect(codesIn(list).length).toBe(MESSAGE_KEYS.length);
    expect(codesIn(list)).toContain(MESSAGE_KEYS[1]);
    expect(document.activeElement).toBe(input);
    expect(input.isConnected).toBe(true);
    expect(input.value).toBe("我的未存編輯");

    // Reading order is the code order, start to end, with no step backwards.
    const positions = Array.from(
      list.querySelectorAll("[data-wording-code]")
    ).map((r) => Number(r.getAttribute("aria-posinset")));
    expect(positions[0]).toBe(1);
    expect(positions[positions.length - 1]).toBe(MESSAGE_KEYS.length);
    expect(
      positions.filter((pos, i) => i > 0 && pos < positions[i - 1]),
      "reading order must not step backwards"
    ).toEqual([]);
  });
});

describe("ThemeSettings · alias-default colours", () => {
  it("offers the zone/split tokens a bundle never carries, and saves only the touched one", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    await importBundle(utils, {
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-accent": "#0b1020" },
    });
    await openEditor(utils, "午夜藍");

    // The content-area background follows --color-bg, so no bundle ever exports
    // it — yet it must be reachable here, or only a hand-edited JSON can set it.
    const mainBgLabel = tokenMeta("--color-main-bg", "zh").label;
    const mainBg = within(colourRow(utils, mainBgLabel)).getByLabelText(
      mainBgLabel
    );
    expect((mainBg as HTMLInputElement).value).toBe("");
    fireEvent.change(mainBg, { target: { value: "#12345680" } });
    await clickSave(utils);

    const b = await savedTheme("midnight");
    expect(b?.colors["--color-main-bg"]).toBe("#12345680");
    // …and the ones left alone stay ABSENT rather than baked to a literal —
    // that is what keeps them following their parent.
    expect("--color-nav-bg" in (b?.colors ?? {})).toBe(false);
    expect("--color-knob" in (b?.colors ?? {})).toBe(false);
  });

  it("edits opacity through a slider, not only through hand-typed #RRGGBBAA", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    await importBundle(utils, {
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-card": "#242832" },
    });
    await openEditor(utils, "午夜藍");

    const label = tokenMeta("--color-card", "zh").label;
    const slider = within(colourRow(utils, label)).getByLabelText(
      `${label} ${s.themeColorOpacity}`
    );
    expect((slider as HTMLInputElement).value).toBe("100");
    fireEvent.change(slider, { target: { value: "40" } });
    await clickSave(utils);

    const b = await savedTheme("midnight");
    expect(b?.colors["--color-card"]).toBe("#24283266");
  });
});

describe("ThemeSettings · nav icon uploads", () => {
  it("a pack carrying a guide icon imports; the editor offers one upload per nav tab, none for the guide, and saving keeps only tab icons", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    const png =
      "data:image/png;base64," +
      btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1));
    await importBundle(utils, {
      id: "nav-icons",
      name: "導覽圖示測試",
      colors: { "--color-bg": "#101018" },
      navIcons: { office: png, guide: png },
    });
    await openEditor(utils, "導覽圖示測試");

    const labels = [
      "辦公室圖示",
      "請示圖示",
      "任務圖示",
      "密鑰圖示",
      "收藏圖示",
      "傳承圖示",
      "監控圖示",
    ];
    const navSection = Array.from(
      utils.container.querySelectorAll(".ts-section-label"),
    ).find((section) => section.textContent === "導覽圖示");
    expect(infoHintText(navSection as HTMLElement)).toBe(
      "可為每個導覽頁籤各上傳一張圖示(PNG / JPEG / WEBP,上限 64 KB);留空則沿用內建圖示。",
    );
    const navSlots = navSection?.nextElementSibling;
    expect(navSlots?.classList.contains("ts-avatar-slots")).toBe(true);
    const uploadLabels = Array.from(
      navSlots?.querySelectorAll<HTMLInputElement>("input.ts-file") ?? [],
    ).map((input) => input.getAttribute("aria-label"));
    expect(uploadLabels).toEqual(labels);

    await clickSave(utils);
    expect((await savedTheme("nav-icons")).navIcons).toEqual({ office: png });
  });
});

describe("ThemeSettings · avatar uploads", () => {
  function avatarInputs(utils: ReturnType<typeof render>) {
    const grid = imageSlots(utils, s.themeAvatarMember);
    return Array.from(grid.querySelectorAll<HTMLInputElement>("input.ts-file")).map((input) => ({
      input,
      name: (input.getAttribute("aria-labelledby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" "),
    }));
  }

  it("offers a default and three state images per member role and a default image only for the CEO, notes on the CEO row that his personal avatar wins, and saves only the images that are set", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    const png = (n: number) =>
      "data:image/png;base64," +
      btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n));
    await importBundle(utils, {
      id: "moods",
      name: "心情",
      colors: { "--color-bg": "#101018" },
      avatars: { staff: png(1), owner: png(7) },
      avatarStates: {
        staff: { idle: png(6), busy: png(2) },
        outsource: { idle: png(3) },
        assistant: { busy: png(5) },
      },
    });
    await openEditor(utils, "心情");

    const inputs = avatarInputs(utils);
    expect(inputs.map((i) => i.name)).toEqual([
      "正職頭像 預設",
      "正職頭像 閒置",
      "正職頭像 等待中",
      "正職頭像 工作中",
      "外包頭像 預設",
      "外包頭像 閒置",
      "外包頭像 等待中",
      "外包頭像 工作中",
      "CEO 頭像 預設",
      "助理頭像 預設",
      "助理頭像 閒置",
      "助理頭像 等待中",
      "助理頭像 工作中",
    ]);
    const hints = Array.from(utils.container.querySelectorAll(".ts-avatar-grid__hint"), (hint) => [
      hint.closest(".ts-avatar-grid__row")?.querySelector(".ts-avatar-label")?.textContent,
      hint.textContent,
    ]);
    expect(hints).toEqual([[s.themeAvatarOwner, s.themeAvatarOwnerHint]]);
    const cellImages = Array.from(
      imageSlots(utils, s.themeAvatarMember).querySelectorAll(".ts-avatar-cell")
    ).map((cell) => cell.querySelector("img.avatar__img")?.getAttribute("src") ?? null);
    expect(cellImages).toEqual([
      png(1), png(6), null, png(2),
      null, png(3), null, null,
      png(7),
      null, null, null, png(5),
    ]);

    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4]);
    const picked = inputs.find((i) => i.name === "外包頭像 等待中")!.input;
    fireEvent.change(picked, { target: { files: [new File([bytes], "w.png", { type: "image/png" })] } });
    const ownerPick = inputs.find((i) => i.name === "CEO 頭像 預設")!.input;
    fireEvent.change(ownerPick, {
      target: { files: [new File([bytes.map((b, i) => (i === 8 ? 8 : b))], "o.png", { type: "image/png" })] },
    });
    await waitFor(() =>
      expect(picked.closest(".ts-avatar-cell")?.querySelector("img.avatar__img")?.getAttribute("src")).toBe(png(4))
    );
    await waitFor(() =>
      expect(ownerPick.closest(".ts-avatar-cell")?.querySelector("img.avatar__img")?.getAttribute("src")).toBe(png(8))
    );
    for (const name of ["正職頭像 工作中", "外包頭像 閒置"]) {
      const cell = inputs.find((i) => i.name === name)!.input.closest(".ts-avatar-cell")!;
      fireEvent.click(within(cell as HTMLElement).getByRole("button", { name: s.themeAvatarClear }));
    }

    await clickSave(utils);
    const saved = await savedTheme("moods");
    expect(saved.avatars).toEqual({ staff: png(1), owner: png(8) });
    expect(saved.avatarStates).toEqual({
      staff: { idle: png(6) },
      outsource: { waiting: png(4) },
      assistant: { busy: png(5) },
    });
  });

  it("writes no avatarStates at all once every state image is cleared", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    const png =
      "data:image/png;base64," +
      btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5));
    await importBundle(utils, {
      id: "calm",
      name: "平靜",
      colors: { "--color-bg": "#101018" },
      avatarStates: { assistant: { idle: png } },
    });
    await openEditor(utils, "平靜");
    const cell = avatarInputs(utils)
      .find((i) => i.name === "助理頭像 閒置")!
      .input.closest(".ts-avatar-cell")!;
    fireEvent.click(within(cell as HTMLElement).getByRole("button", { name: s.themeAvatarClear }));
    await clickSave(utils);
    expect(Object.keys(await savedTheme("calm"))).toEqual(["id", "name", "colors"]);
  });
});

describe("ThemeSettings · outer-canvas background", () => {
  const png =
    "data:image/png;base64," +
    btoa(
      String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01)
    );

  it("stores a non-default lay-down mode and drops it again on tile", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    await importBundle(utils, {
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-accent": "#0b1020" },
      backgrounds: { canvas: png },
    });
    await openEditor(utils, "午夜藍");

    const mode = within(canvasBgSlots(utils)).getByLabelText(s.themeCanvasBgMode);
    fireEvent.change(mode, { target: { value: "sides" } });
    await clickSave(utils);

    let b = await savedTheme("midnight");
    expect(b?.backgroundModes).toEqual({ canvas: "sides" });

    // Back to the default and the field disappears entirely — a tiling theme
    // stays byte-identical to one authored before the field existed.
    await openEditor(utils, "午夜藍");
    fireEvent.change(within(canvasBgSlots(utils)).getByLabelText(s.themeCanvasBgMode), {
      target: { value: "tile" },
    });
    await clickSave(utils);

    b = await savedTheme("midnight");
    expect(b?.backgroundModes).toBeUndefined();
    expect(b?.backgrounds).toEqual({ canvas: png });
  });

  it("offers no lay-down mode until there is an image to lay down", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    await importBundle(utils, {
      id: "plain",
      name: "純色",
      colors: { "--color-accent": "#0b1020" },
    });
    await openEditor(utils, "純色");

    expect(within(canvasBgSlots(utils)).queryByLabelText(s.themeCanvasBgMode)).toBeNull();
  });

  // readValidatedImage is shared by every image picker, and each picker keeps its
  // own gate. Relaxing only the server would have produced
  // the worst possible shape: the server accepts the owner's background, and the
  // cockpit still refuses it at the picker with "invalid image" — so the owner
  // never gets far enough to find out the server changed its mind.
  //
  // The two assertions are ONE test on purpose: "the background is accepted"
  // alone would also pass if the gate had been removed altogether, and "the
  // avatar is refused" alone was already true before T-72da. Only the PAIR shows
  // the split.
  it("takes a background the avatar gate would refuse — and still refuses it as an avatar", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    await importBundle(utils, {
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-accent": "#0b1020" },
    });
    await openEditor(utils, "午夜藍");

    // A real PNG signature + padding: past the 256 KiB avatar cap, inside the
    // 1 MiB background cap. Only the SIZE distinguishes these two outcomes —
    // the mime and magic bytes are valid either way, so neither assertion can
    // pass for some unrelated reason.
    const bytes = new Uint8Array(MAX_AVATAR_BYTES + 1);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const bigPng = new File([bytes], "wallpaper.png", { type: "image/png" });

    const bgInput = canvasBgSlots(utils).querySelector(".ts-file")!;
    fireEvent.change(bgInput, { target: { files: [bigPng] } });
    // FileReader.onload is a MACROtask in jsdom, so awaiting microtasks (a bare
    // act) is not enough — wait for the preview the accepted image produces.
    await waitFor(() =>
      expect(canvasBgSlots(utils).querySelector("img.avatar__img")).not.toBeNull()
    );
    // Accepted: no error, and the picked image is now the canvas background.
    expect(
      canvasBgSlots(utils).parentElement?.querySelector(".set-error")
    ).toBeNull();
    await clickSave(utils);
    const saved = await savedTheme("midnight");
    expect(saved?.backgrounds?.canvas?.startsWith("data:image/png;base64,")).toBe(
      true
    );

    // The SAME file as an avatar is still refused — the relaxation did not leak
    // across, which is the whole point of splitting the caps.
    await openEditor(utils, "午夜藍");
    const avatarInput = imageSlots(utils, s.themeAvatarMember).querySelector(
      ".ts-file"
    )!;
    fireEvent.change(avatarInput, { target: { files: [bigPng] } });
    await waitFor(() =>
      expect(
        imageSlots(utils, s.themeAvatarMember).parentElement?.querySelector(
          ".set-error"
        )?.textContent
      ).toBe(s.themeAvatarInvalid)
    );
  });

  it("takes a GIF past 64 KiB as an avatar — and refuses it as a nav icon", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    await importBundle(utils, {
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-accent": "#0b1020" },
    });
    await openEditor(utils, "午夜藍");
    const bytes = new Uint8Array(65537);
    bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
    const gif = new File([bytes], "wave.gif", { type: "image/gif" });

    const avatarInput = imageSlots(utils, s.themeAvatarMember).querySelector(".ts-file")!;
    fireEvent.change(avatarInput, { target: { files: [gif] } });
    await waitFor(() =>
      expect(imageSlots(utils, s.themeAvatarMember).querySelector("img.avatar__img")).not.toBeNull()
    );
    await clickSave(utils);
    expect((await savedTheme("midnight"))?.avatars?.staff?.startsWith("data:image/gif;base64,")).toBe(
      true
    );

    await openEditor(utils, "午夜藍");
    const navInput = imageSlots(utils, s.themeNavOffice).querySelector(".ts-file")!;
    fireEvent.change(navInput, { target: { files: [gif] } });
    await waitFor(() =>
      expect(
        imageSlots(utils, s.themeNavOffice).parentElement?.querySelector(".set-error")?.textContent
      ).toBe("圖片無效——僅接受 64 KB 以內的 PNG / JPEG / WEBP 檔。")
    );
  });
});

describe("ThemeSettings · delete", () => {
  it("deletes a custom theme via the confirm modal", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    await importBundle(utils, {
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-accent": "#0b1020" },
    });
    fireEvent.click(await utils.findByLabelText(`${p.themeDelete} 午夜藍`));
    fireEvent.click(utils.getByTestId("theme-delete-confirm-btn"));
    await settle();

    expect(library(utils).queryByText("午夜藍")).toBeNull();
    expect(await savedIds()).toEqual([]);
  });

  it("switches the cockpit back to the built-in when the ACTIVE theme is deleted", async () => {
    // The claim is unchanged — you must never be left looking at a theme that
    // no longer exists — but the DOOR moved: this screen used to compute the
    // fallback itself (`theme === id ? "office" : undefined`). It does not any
    // more; `removeTheme` is told by the server that it reset display_theme and
    // the provider switches. So the assertion is about the RESULT (the built-in
    // row is the selected one again), which is true of either implementation
    // and stays true of the one we actually ship.
    setToken("owner-token");
    const utils = await renderManage();
    await importBundle(utils, {
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-accent": "#0b1020" },
    });
    await library(utils).findByText("午夜藍");

    // Make it the ACTIVE theme — that is the case with something to get wrong.
    await pickTheme(utils, "midnight");
    expect(await selectedTheme(utils)).toBe("midnight");

    fireEvent.click(await utils.findByLabelText(`${p.themeDelete} 午夜藍`));
    fireEvent.click(utils.getByTestId("theme-delete-confirm-btn"));
    await settle();

    // Gone from the list AND from the server…
    expect(library(utils).queryByText("午夜藍")).toBeNull();
    expect(await savedIds()).toEqual([]);
    // …and the built-in is what the cockpit is showing, not a dangling id.
    expect(await selectedTheme(utils)).toBe("office");
    expect(document.documentElement.dataset.theme).toBe("office");
  });
});

describe("ThemeSettings · export", () => {
  // jsdom's URL has no object-URL helpers; downloadBundle needs them, so provide
  // stubs and clean them up.
  afterEach(() => {
    vi.restoreAllMocks();
    delete (URL as { createObjectURL?: unknown }).createObjectURL;
    delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
  });

  it("toolbar offers 新增 and 匯入", async () => {
    const utils = await renderManage();
    expect(utils.getByText(p.themeAdd)).toBeTruthy();
    expect(utils.getByText(p.themeImport)).toBeTruthy();
  });

  for (const [builtin, nameKey, applied, accent] of [
    ["office", "office", "office-light", "#111111"],
    ["office-light", "officeLight", "office", "#222222"],
  ] as const) {
    it(`${builtin} 列下載鈕可用,在 ${applied} 套用中仍下載自己的色票,id 非保留(可再匯入)`, async () => {
      const sheet = document.createElement("style");
      sheet.textContent =
        ":root { --color-accent: #111111; }\n" +
        ':root[data-theme="office-light"] { --color-accent: #222222; }\n';
      document.head.appendChild(sheet);
      try {
        const utils = await renderManage();
        document.documentElement.dataset.theme = applied;
        const btn = utils.getByLabelText(
          `${p.themeExport} ${zh.themeIdentity[nameKey]}`
        ) as HTMLButtonElement;
        expect(btn.disabled).toBe(false);

        const createFn = vi.fn().mockReturnValue("blob:office");
        (URL as { createObjectURL: unknown }).createObjectURL = createFn;
        (URL as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn();
        let downloadName = "";
        vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
          this: HTMLAnchorElement
        ) {
          downloadName = this.download;
        });

        fireEvent.click(btn);

        expect(createFn).toHaveBeenCalledTimes(1);
        // The download uses id "<built-in>-base", NOT the reserved built-in id
        // (which validateThemeBundle rejects), so the bundle re-imports.
        expect(downloadName).toBe(`officraft-theme-${builtin}-base.json`);
        const text = await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.readAsText(createFn.mock.calls[0][0] as Blob);
        });
        const payload = JSON.parse(text);
        expect(payload.id).toBe(`${builtin}-base`);
        // …under the BUILT-IN's own name, with nothing appended. Round 10 removed
        // the 「(副本)」 tag (owner: 「我覺得檔名不用附註副本」), and with it the only
        // pack-settable string that reached this name: themeMarkers.copyTag was
        // ordinary overridable wording, so a pack could stretch it until this very
        // download produced a file the product refused to import back (review round
        // 9, SHOULD-2). The name now comes wholly from themeIdentity, which the
        // wording whitelist excludes — pinned from the pack's side by
        // 「keeps the built-in row's own name when a pack forges everything else」.
        expect(payload.name).toBe(zh.themeIdentity[nameKey]);
        expect(payload.colors["--color-accent"]).toBe(accent);
        expect(document.documentElement.dataset.theme).toBe(applied);
      } finally {
        sheet.remove();
      }
    });
  }
});

// ── The list is id + name; the bundle is a REQUEST (T-83ef) ─────────────────
//
// 匯出 and 編輯 used to read `colors` straight off the set the provider held.
// The set is one line per theme now, so both actions have to GO AND GET the
// bundle — and that is a new failure surface with three distinct things to get
// wrong: fetching the wrong theme, not fetching at all, and failing silently.
describe("ThemeSettings · fetching a bundle to edit or export", () => {
  /** Seed a theme straight through the server door, the way one that was
   * imported in an earlier session exists at login: no UI, no import view. */
  async function seed(bundle: ThemeBundle) {
    await api.putTheme(bundle);
  }

  const AURORA: ThemeBundle = {
    id: "aurora",
    name: "極光",
    colors: { "--color-accent": "#aa0011" },
  };
  const MIDNIGHT: ThemeBundle = {
    id: "midnight",
    name: "午夜藍",
    colors: { "--color-accent": "#bb0022" },
  };

  const accentField = (utils: ReturnType<typeof render>) =>
    within(colourRow(utils, tokenMeta("--color-accent", "zh").label)).getByLabelText(
      tokenMeta("--color-accent", "zh").label
    ) as HTMLInputElement;

  const editNameField = (utils: ReturnType<typeof render>) =>
    utils.container.querySelector("#ts-edit-name") as HTMLInputElement;

  /** Make the theme called `name` the ACTIVE one through 外觀's select (the
   * seam production uses), and wait for its bundle to arrive. */
  async function activate(utils: ReturnType<typeof render>, name: string) {
    const option = Array.from(themeSelect(utils).options).find((o) => o.textContent === name)!;
    fireEvent.change(themeSelect(utils), { target: { value: option.value } });
    await settle();
  }

  it("fetches the bundle of a theme that is NOT the active one before editing it", async () => {
    setToken("owner-token");
    await seed(AURORA);
    await seed(MIDNIGHT);
    const utils = await renderManage();
    await library(utils).findByText("極光");
    await activate(utils, "極光");

    const spy = vi.spyOn(api, "getTheme");
    await openEditor(utils, "午夜藍");

    // It really went and got THAT theme — not the one already in hand.
    expect(spy.mock.calls.map((c) => c[0])).toEqual(["midnight"]);
    expect(editNameField(utils).value).toBe("午夜藍");
    expect(accentField(utils).value).toBe("#bb0022");
    spy.mockRestore();
  });

  it("🔴 never edits one theme's colours under another theme's name", async () => {
    // THE DANGEROUS FAILURE of the whole design. `bundleFor` short-circuits to
    // `activeThemeBundle` — a whole request saved on the row most likely to be
    // edited — and that is sound ONLY under `activeThemeBundle.id === id`. Drop
    // the id check and every screen still looks right: the editor opens, the
    // form fills, the save succeeds. What lands on the server is the ACTIVE
    // theme's colours written under the OTHER theme's name, i.e. silent data
    // loss on a theme the owner never even opened.
    //
    // So: 極光 is active (#aa0011), 午夜藍 is the one being edited (#bb0022).
    // The two are distinguishable in the form AND on the server, and the test
    // reads both — the form alone would still pass if the save wrote the wrong
    // bundle, and the server alone would still pass if the form showed the
    // wrong colours and the owner overwrote them by hand.
    setToken("owner-token");
    await seed(AURORA);
    await seed(MIDNIGHT);
    const utils = await renderManage();
    await library(utils).findByText("極光");
    await activate(utils, "極光");

    await openEditor(utils, "午夜藍");
    expect(editNameField(utils).value).toBe("午夜藍");
    expect(accentField(utils).value).toBe("#bb0022");

    await clickSave(utils);

    // Neither theme took the other's colour.
    expect((await savedTheme("midnight")).colors["--color-accent"]).toBe("#bb0022");
    expect((await savedTheme("aurora")).colors["--color-accent"]).toBe("#aa0011");
  });

  it("serves the ACTIVE theme from the bundle already in hand, with no second request", async () => {
    // The other half of the same rule: the short-circuit must actually fire for
    // the id it IS sound for, or the test above would also pass on a component
    // that had simply deleted the optimisation.
    setToken("owner-token");
    await seed(AURORA);
    const utils = await renderManage();
    await library(utils).findByText("極光");
    await activate(utils, "極光");

    const spy = vi.spyOn(api, "getTheme");
    await openEditor(utils, "極光");
    expect(spy).not.toHaveBeenCalled();
    // …and it is the real thing, not an empty shell standing in for it.
    expect(editNameField(utils).value).toBe("極光");
    expect(accentField(utils).value).toBe("#aa0011");
    spy.mockRestore();
  });

  it("exports the bundle it fetched — for the row that was clicked", async () => {
    setToken("owner-token");
    await seed(AURORA);
    await seed(MIDNIGHT);
    const utils = await renderManage();
    await library(utils).findByText("午夜藍");
    await activate(utils, "極光");

    const createFn = vi.fn().mockReturnValue("blob:x");
    (URL as { createObjectURL: unknown }).createObjectURL = createFn;
    (URL as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    fireEvent.click(await utils.findByLabelText(`${p.themeExport} 午夜藍`));
    await settle();

    expect(createFn).toHaveBeenCalledTimes(1);
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(createFn.mock.calls[0][0] as Blob);
    });
    const payload = JSON.parse(text);
    // The file is 午夜藍's, not the active 極光's — the same id check as above,
    // through the other door.
    expect(payload.id).toBe("midnight");
    expect(payload.colors["--color-accent"]).toBe("#bb0022");

    vi.restoreAllMocks();
    delete (URL as { createObjectURL?: unknown }).createObjectURL;
    delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
  });

  it("shows the reason on the list when the bundle cannot be fetched", async () => {
    // A failure that only reached console.warn is a failure the owner cannot
    // see: the edit view simply never opens and nothing says why.
    setToken("owner-token");
    await seed(MIDNIGHT);
    const utils = await renderManage();
    await library(utils).findByText("午夜藍");

    vi.spyOn(api, "getTheme").mockRejectedValue(
      new ApiError("http 404", 404, codeForStatus(404), "theme not found")
    );
    await openEditor(utils, "午夜藍");

    expect(utils.container.querySelector(".set-error")?.textContent).toBe(
      "theme not found"
    );
    // …and we are still on the LIST — no half-open editor over a bundle that
    // never arrived.
    expect(utils.container.querySelector(".ts-form-actions")).toBeNull();
    expect(library(utils).getByText("午夜藍")).toBeTruthy();
    // 🔴 …and the row is LIVE AGAIN. `busyId` is both the in-flight signal and
    // the one-request-at-a-time lock, so a release that does not happen on the
    // failure path leaves every row's 匯出/編輯 permanently dead — the owner's
    // only way out is a reload. This is the ONLY place that claim can be made:
    // on the success path the list is gone (the editor replaced it) and there
    // is no button left to measure.
    //
    // Dropping `finally { setBusyId(null) }` does redden two OTHER cases —
    // both outer-canvas background ones, which happen to click again after a
    // fetch — but neither is about this, and their failure text points at
    // backgrounds. Being caught in passing by an unrelated case is not the
    // same as being guarded.
    expect(
      (utils.getByLabelText(`${p.themeEdit} 午夜藍`) as HTMLButtonElement)
        .disabled
    ).toBe(false);
    vi.restoreAllMocks();
  });

  it("falls back to the shared 動作失敗 line when the failure names no reason", async () => {
    setToken("owner-token");
    await seed(MIDNIGHT);
    const utils = await renderManage();
    await library(utils).findByText("午夜藍");

    vi.spyOn(api, "getTheme").mockRejectedValue(new Error("boom"));
    await openEditor(utils, "午夜藍");
    expect(utils.container.querySelector(".set-error")?.textContent).toBe(
      s.docActionFailed
    );
    vi.restoreAllMocks();
  });

  // NOTE the title says only what this case actually measures. Releasing the
  // lock is asserted by the FAILURE case above, because that is the only path
  // that comes back to a list with buttons on it.
  it("disables 匯出/編輯 on every row while a bundle is in flight", async () => {
    // A theme pack is hundreds of KB on the wire. "Nothing has happened yet"
    // has to be VISIBLE — and a second click must not start a second full
    // download whose answer could land out of order.
    setToken("owner-token");
    await seed(AURORA);
    await seed(MIDNIGHT);
    const utils = await renderManage();
    await library(utils).findByText("午夜藍");

    let release!: (b: ThemeBundle) => void;
    vi.spyOn(api, "getTheme").mockReturnValue(
      new Promise<ThemeBundle>((resolve) => {
        release = resolve;
      })
    );

    const btn = (label: string) =>
      utils.getByLabelText(label) as HTMLButtonElement;
    // Before: every custom row's actions are live.
    expect(btn(`${p.themeEdit} 午夜藍`).disabled).toBe(false);
    expect(btn(`${p.themeExport} 極光`).disabled).toBe(false);

    fireEvent.click(btn(`${p.themeEdit} 午夜藍`));

    // During: the clicked row AND the other rows are inert — the guard is one
    // request at a time, not one per row.
    expect(btn(`${p.themeEdit} 午夜藍`).disabled).toBe(true);
    expect(btn(`${p.themeExport} 午夜藍`).disabled).toBe(true);
    expect(btn(`${p.themeEdit} 極光`).disabled).toBe(true);
    expect(btn(`${p.themeExport} 極光`).disabled).toBe(true);

    release(structuredClone(MIDNIGHT));
    await settle();

    // After: the editor opened on the theme that was asked for.
    expect(editNameField(utils).value).toBe("午夜藍");
    vi.restoreAllMocks();
  });
});

// ── Claims that outlived the rewrite ───────────────────────────────────────
// The cap and the duplicate-id refusal used to be checked against the whole
// bundle set the provider held. The set is one line per theme now, so both are
// checked against `themeList` — the rule did not change, only what it counts.
describe("ThemeSettings · refusals that still stand", () => {
  async function seedMany(n: number) {
    for (let i = 0; i < n; i++) {
      await api.putTheme({
        id: `pack-${i}`,
        name: `包 ${i}`,
        colors: { "--color-accent": "#0b1020" },
      });
    }
  }

  it("refuses 新增 once the saved set is at the cap — and creates nothing", async () => {
    setToken("owner-token");
    await seedMany(MAX_CUSTOM_THEMES);
    const utils = await renderManage();
    await library(utils).findByText(`包 ${MAX_CUSTOM_THEMES - 1}`);

    fireEvent.click(utils.getByText(p.themeAdd));
    await settle();

    expect(utils.container.querySelector(".set-error")?.textContent).toBe(
      p.themeLimitReached
    );
    // No editor was opened over a theme that does not exist…
    expect(utils.container.querySelector(".ts-form-actions")).toBeNull();
    // …and nothing was written.
    expect((await savedIds()).length).toBe(MAX_CUSTOM_THEMES);
  });

  it("refuses an import whose id is already taken — and keeps the stored one", async () => {
    setToken("owner-token");
    await api.putTheme({
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-accent": "#aa0011" },
    });
    const utils = await renderManage();
    await library(utils).findByText("午夜藍");

    await importBundle(utils, {
      id: "midnight",
      name: "冒名的午夜藍",
      colors: { "--color-accent": "#bb0022" },
    });

    expect(utils.container.querySelector(".set-error")?.textContent).toBe(
      p.themeImportDup
    );
    // Still in the import view holding the rejected text (nothing landed).
    expect(utils.getByLabelText(p.themeImportTitle)).toBeTruthy();
    expect(await savedIds()).toEqual(["midnight"]);
    // 🔴 and the STORED theme is untouched — a "duplicate" that silently
    // overwrote would satisfy every assertion above.
    const stored = await savedTheme("midnight");
    expect(stored.name).toBe("午夜藍");
    expect(stored.colors["--color-accent"]).toBe("#aa0011");
  });

  it("refuses an import whose id is a seasonal theme's, saying so — and stores nothing", async () => {
    setToken("owner-token");
    const utils = await renderManage();

    await importBundle(utils, {
      id: "harvest-2000",
      name: "豐收",
      colors: { "--color-accent": "#bb0022" },
    });

    expect(utils.container.querySelector(".set-error")?.textContent).toBe(
      "這個 id 保留給內建的應景主題，請改掉主題的 id 再匯入"
    );
    expect(utils.getByLabelText(p.themeImportTitle)).toBeTruthy();
    expect(await savedIds()).toEqual([]);
  });

  it("refuses an import once the saved set is at the cap", async () => {
    setToken("owner-token");
    await seedMany(MAX_CUSTOM_THEMES);
    const utils = await renderManage();
    await library(utils).findByText(`包 ${MAX_CUSTOM_THEMES - 1}`);

    await importBundle(utils, {
      id: "one-too-many",
      name: "多出來的",
      colors: { "--color-accent": "#0b1020" },
    });

    expect(utils.container.querySelector(".set-error")?.textContent).toBe(
      p.themeLimitReached
    );
    expect(await savedIds()).not.toContain("one-too-many");
  });
});

// ── Writes fail too, and the owner has to be able to tell ───────────────────
describe("ThemeSettings · a refused write is visible", () => {
  it("keeps the row out of the list when 新增 is refused, and says why", async () => {
    // Jumping into the editor for a theme the server never created would let
    // the owner spend real work on something the next reload does not have.
    setToken("owner-token");
    const utils = await renderManage();
    vi.spyOn(api, "putTheme").mockRejectedValue(
      new ApiError("http 422", 422, codeForStatus(422), "伺服器不收")
    );

    fireEvent.click(utils.getByText(p.themeAdd));
    await settle();

    expect(utils.container.querySelector(".set-error")?.textContent).toBe(
      "伺服器不收"
    );
    expect(utils.container.querySelector(".ts-form-actions")).toBeNull();
    expect(utils.queryByTestId("ts-group-custom")).toBeNull();
    vi.restoreAllMocks();
    expect(await savedIds()).toEqual([]);
  });

  it("STAYS IN THE EDITOR when the save is refused, holding what was typed", async () => {
    // Returning to the list would throw away everything typed while showing a
    // list that still holds the OLD colours — i.e. it would look like the save
    // worked.
    setToken("owner-token");
    await api.putTheme({
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-accent": "#aa0011" },
    });
    const utils = await renderManage();
    await library(utils).findByText("午夜藍");
    await openEditor(utils, "午夜藍");

    const label = tokenMeta("--color-accent", "zh").label;
    fireEvent.change(within(colourRow(utils, label)).getByLabelText(label), {
      target: { value: "#ffffff" },
    });
    vi.spyOn(api, "putTheme").mockRejectedValue(
      new ApiError("http 422", 422, codeForStatus(422), "伺服器不收")
    );
    await clickSave(utils);

    // Still in the editor, still holding the edit, with the reason on screen.
    expect(utils.container.querySelector(".ts-form-actions")).not.toBeNull();
    expect(
      (within(colourRow(utils, label)).getByLabelText(label) as HTMLInputElement)
        .value
    ).toBe("#ffffff");
    expect(utils.container.querySelector(".set-error")?.textContent).toBe(
      "伺服器不收"
    );
    vi.restoreAllMocks();
    // …and the stored theme still has its old colour.
    expect((await savedTheme("midnight")).colors["--color-accent"]).toBe("#aa0011");
  });

  it("KEEPS THE ROW when the delete is refused, closes the dialog and says why", async () => {
    // Delete is the third write this screen makes and the only one that can be
    // refused for a reason outside this cockpit: another device deleted the
    // theme first, so the request 404s. It is also the one where a silent
    // failure looks most like success — the owner asked for the row to go, and
    // a screen that removed it optimistically would agree with them until the
    // next reload brought it back.
    setToken("owner-token");
    await api.putTheme({
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-accent": "#aa0011" },
    });
    const utils = await renderManage();
    await library(utils).findByText("午夜藍");

    vi.spyOn(api, "deleteTheme").mockRejectedValue(
      new ApiError("http 404", 404, codeForStatus(404), "theme not found")
    );
    fireEvent.click(await utils.findByLabelText(`${p.themeDelete} 午夜藍`));
    fireEvent.click(utils.getByTestId("theme-delete-confirm-btn"));
    await settle();

    // The reason is on screen, and the dialog is gone — it asked a question
    // that has now been answered.
    expect(utils.container.querySelector(".set-error")?.textContent).toBe(
      "theme not found"
    );
    expect(utils.queryByTestId("theme-delete-confirm-btn")).toBeNull();
    // The row is STILL THERE, ready for a second attempt…
    expect(library(utils).getByText("午夜藍")).toBeTruthy();
    vi.restoreAllMocks();
    // …and so is the theme itself.
    expect(await savedIds()).toEqual(["midnight"]);
  });

  it("releases the lock after a refused delete, so a second attempt is possible", async () => {
    // `busyId` guards delete too, and the confirm dialog stays up until the
    // request settles. A release that only happens on success leaves every row
    // inert after one failed delete — including the 刪除 the owner is about to
    // press again, which is the whole point of keeping the row.
    setToken("owner-token");
    await api.putTheme({
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-accent": "#aa0011" },
    });
    const utils = await renderManage();
    await library(utils).findByText("午夜藍");

    const spy = vi
      .spyOn(api, "deleteTheme")
      .mockRejectedValue(new ApiError("http 500", 500, codeForStatus(500), "伺服器爆了"));
    fireEvent.click(await utils.findByLabelText(`${p.themeDelete} 午夜藍`));
    fireEvent.click(utils.getByTestId("theme-delete-confirm-btn"));
    await settle();
    expect(spy).toHaveBeenCalledTimes(1);

    // Second attempt: it must actually reach the server, not be swallowed by a
    // lock that was never released.
    fireEvent.click(await utils.findByLabelText(`${p.themeDelete} 午夜藍`));
    fireEvent.click(utils.getByTestId("theme-delete-confirm-btn"));
    await settle();
    expect(spy).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });
});

describe("ThemeSettings · appearance", () => {
  it("shows 外觀 then 主題庫 as two titled blocks: 恢復預設 in 外觀's header, 匯入 and 新增 in 主題庫's", async () => {
    const utils = await renderManage();
    const [appearance, library] = utils.getAllByRole("region");
    expect(appearance.getAttribute("aria-labelledby")).toBeTruthy();
    expect(within(appearance).getByRole("heading", { name: s.themeTabAppearance })).toBeTruthy();
    expect(within(library).getByRole("heading", { name: s.themeTabLibrary })).toBeTruthy();

    const appearanceHead = within(appearance).getByRole("heading").parentElement!;
    expect(within(appearanceHead).getByRole("button", { name: s.themeRestoreDefault })).toBeTruthy();
    expect(within(appearance).getByRole("switch", { name: s.themeSchedule })).toBeTruthy();
    expect(within(appearance).getByRole("combobox", { name: s.themePick })).toBeTruthy();
    expect(within(appearance).getByRole("switch", { name: p.seasonalTheme })).toBeTruthy();
    const bgMotion = within(appearance).getByRole("combobox", { name: s.themeBgMotion }) as HTMLSelectElement;
    expect(Array.from(bgMotion.options).map((o) => [o.value, o.textContent])).toEqual([
      ["auto", "自動"],
      ["play", "播放"],
      ["still", "靜止"],
    ]);
    expect(bgMotion.value).toBe("auto");
    expect(infoHintText(bgMotion.closest<HTMLElement>(".param-row")!)).toContain("只影響這台裝置；自動時手機平板靜止、電腦播放");
    expect(
      Array.from(appearance.querySelectorAll(".param-row__name")).map((n) => n.textContent)
    ).toEqual(["依時段切換", "主題", "動畫", "顯示應景主題"]);

    const libraryHead = within(library).getByRole("heading").parentElement!;
    expect(
      within(libraryHead).getAllByRole("button").map((b) => b.textContent)
    ).toEqual([p.themeImport, p.themeAdd]);
    expect(within(library).getByTestId("ts-group-builtin")).toBeTruthy();
    expect(within(library).queryAllByTestId("ts-thumb")).toEqual([]);
  });

  it("lists the built-ins first, then the custom themes by their own names, and applies a pick at once", async () => {
    setToken("owner-token");
    const spoof = `${zh.themeIdentity.office}(${zh.themeMarkers.builtinGroup})`;
    await api.putTheme({ id: "aaa", name: spoof, colors: { "--color-bg": "#101018" } });
    await api.putTheme({ id: "zzz", name: "000 更前面", colors: { "--color-bg": "#181018" } });
    const utils = await renderManage();

    expect(Array.from(themeSelect(utils).options).map((o) => [o.value, o.textContent])).toEqual([
      ["office", zh.themeIdentity.office],
      ["office-light", zh.themeIdentity.officeLight],
      ["modern-office-desk-day", zh.themeIdentity.deskDay],
      ["modern-office-desk-dusk", zh.themeIdentity.deskDusk],
      ["modern-office-desk-night", zh.themeIdentity.deskNight],
      ["officraft-illustrated-morning", "OffiCraft 插畫風・早上"],
      ["officraft-illustrated-noon", "OffiCraft 插畫風・中午"],
      ["officraft-illustrated-dusk", "OffiCraft 插畫風・下午"],
      ["officraft-illustrated-night", "OffiCraft 插畫風・晚上"],
      ["octopus-advent-b-morning", "雪山纜車・早上"],
      ["octopus-advent-b-noon", "雪山纜車・中午"],
      ["octopus-advent-b-dusk", "雪山纜車・下午"],
      ["octopus-advent-b-night", "雪山纜車・晚上"],
      ["octopus-advent-g-morning", "極光露營・早上"],
      ["octopus-advent-g-noon", "極光露營・中午"],
      ["octopus-advent-g-dusk", "極光露營・下午"],
      ["octopus-advent-g-night", "極光露營・晚上"],
      ["aaa", spoof],
      ["zzz", "000 更前面"],
    ]);

    fireEvent.change(themeSelect(utils), { target: { value: "office-light" } });
    expect(document.documentElement.dataset.theme).toBe("office-light");
    fireEvent.change(themeSelect(utils), { target: { value: "office" } });
    expect(document.documentElement.dataset.theme).toBe("office");
  });

  it("in English, names every built-in theme in English", async () => {
    localStorage.setItem("oc.language", "en");
    onTestFinished(() => localStorage.removeItem("oc.language"));
    const utils = await renderManage();
    const picker = utils.getByRole("combobox", { name: en.settings.themePick }) as HTMLSelectElement;

    expect(Array.from(picker.options).map((o) => [o.value, o.textContent])).toEqual([
      ["office", "Office · Dark (no background)"],
      ["office-light", "Office · Light (no background)"],
      ["modern-office-desk-day", "Office · Morning light"],
      ["modern-office-desk-dusk", "Office · Dusk"],
      ["modern-office-desk-night", "Office · Night lamp"],
      ["officraft-illustrated-morning", "OffiCraft Illustrated · Morning"],
      ["officraft-illustrated-noon", "OffiCraft Illustrated · Noon"],
      ["officraft-illustrated-dusk", "OffiCraft Illustrated · Afternoon"],
      ["officraft-illustrated-night", "OffiCraft Illustrated · Night"],
      ["octopus-advent-b-morning", "Mountain Gondola · Morning"],
      ["octopus-advent-b-noon", "Mountain Gondola · Noon"],
      ["octopus-advent-b-dusk", "Mountain Gondola · Afternoon"],
      ["octopus-advent-b-night", "Mountain Gondola · Night"],
      ["octopus-advent-g-morning", "Aurora Camp · Morning"],
      ["octopus-advent-g-noon", "Aurora Camp · Noon"],
      ["octopus-advent-g-dusk", "Aurora Camp · Afternoon"],
      ["octopus-advent-g-night", "Aurora Camp · Night"],
    ]);
  });

  it("shows a built-in's own colours and a custom theme's canvas image as the thumbnail, fetching each custom theme once", async () => {
    setToken("owner-token");
    const png =
      "data:image/png;base64," +
      btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01));
    await api.putTheme({
      id: "midnight",
      name: "午夜藍",
      colors: { "--color-card": "#202030" },
      backgrounds: { canvas: png },
    });
    const utils = await renderManage();
    const thumb = () => within(appearancePanel(utils)).getByTestId("ts-thumb");
    const card = () => thumb().querySelector<HTMLElement>(".ts-thumb__card")!;
    const cssColor = (value: string) => {
      const probe = document.createElement("span");
      probe.style.backgroundColor = value;
      return probe.style.backgroundColor;
    };

    fireEvent.change(themeSelect(utils), { target: { value: "office-light" } });
    expect(thumb().style.backgroundColor).toBe(cssColor(officeLightTheme.colors["--color-bg"]));
    expect(card().style.backgroundColor).toBe(cssColor(officeLightTheme.colors["--color-card"]));

    const getTheme = vi.spyOn(api, "getTheme");
    await turnOnSchedule(utils);
    const rowTheme = (n: number) => utils.getByLabelText(`${s.themeScheduleTheme} ${n}`);
    const rowThumb = (n: number) =>
      rowTheme(n).closest(".ts-schedule-row")!.querySelector<HTMLElement>(".ts-thumb")!;
    fireEvent.change(rowTheme(2), { target: { value: "midnight" } });
    await settle();
    expect(rowThumb(2).style.backgroundImage).toContain(png);
    expect(rowThumb(2).querySelector<HTMLElement>(".ts-thumb__card")!.style.backgroundColor).toBe(
      cssColor("#202030")
    );

    fireEvent.change(rowTheme(1), { target: { value: "midnight" } });
    await settle();
    expect(rowThumb(1).style.backgroundImage).toContain(png);
    expect(getTheme.mock.calls.map((c) => c[0])).toEqual(["midnight"]);
  });

  it("draws a blank thumbnail when a custom theme cannot be fetched", async () => {
    setToken("owner-token");
    await api.putTheme({ id: "midnight", name: "午夜藍", colors: { "--color-bg": "#101018" } });
    const utils = await renderManage();
    vi.spyOn(api, "getTheme").mockRejectedValue(new Error("boom"));
    vi.spyOn(console, "warn").mockImplementation(() => {});

    fireEvent.change(themeSelect(utils), { target: { value: "midnight" } });
    await settle();

    expect(within(appearancePanel(utils)).getByTestId("ts-thumb").classList.contains("ts-thumb--blank")).toBe(true);
    expect(themeSelect(utils).value).toBe("midnight");
  });

  it("動畫 applies a pick at once and keeps it in this browser only, still picked after a remount", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    const patch = vi.spyOn(api, "patchServerSettings");
    const bgMotion = () => utils.getByRole("combobox", { name: s.themeBgMotion }) as HTMLSelectElement;

    fireEvent.change(bgMotion(), { target: { value: "still" } });
    expect(document.documentElement.dataset.bgMotion).toBe("still");
    fireEvent.change(bgMotion(), { target: { value: "play" } });
    expect(document.documentElement.dataset.bgMotion).toBe("play");
    await settle();
    expect(localStorage.getItem("oc.bgMotion")).toBe("play");
    expect(patch).not.toHaveBeenCalled();

    utils.unmount();
    const again = await renderManage();
    expect((again.getByRole("combobox", { name: s.themeBgMotion }) as HTMLSelectElement).value).toBe("play");
    expect(document.documentElement.dataset.bgMotion).toBe("play");

    fireEvent.click(again.getByRole("switch", { name: p.seasonalTheme }));
    await settle();
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it("恢復預設 asks first, then follows the OffiCraft 插畫風 set with the seasonal theme and its morning as the display theme, keeping custom themes, and sets this device's 動畫 back to 自動", async () => {
    setToken("owner-token");
    await api.putTheme({ id: "midnight", name: "午夜藍", colors: { "--color-bg": "#101018" } });
    await api.patchServerSettings({ displayTheme: "midnight", displaySeasonalTheme: false });
    await api.patchServerSettings({
      displayThemeSchedule: [
        { start: "07:00", theme: "midnight" },
        { start: "19:00", theme: "office" },
      ],
    });
    localStorage.setItem("oc.bgMotion", "still");
    const utils = await renderManage();
    const dialog = within(appearancePanel(utils));

    fireEvent.click(dialog.getByRole("button", { name: s.themeRestoreDefault }));
    expect(utils.getByTestId("theme-restore-confirm").textContent).toContain(s.themeRestoreConfirm);
    fireEvent.click(utils.getByRole("button", { name: s.cancel }));
    expect((await api.getServerSettings()).displayTheme).toBe("midnight");

    const patch = vi.spyOn(api, "patchServerSettings");
    fireEvent.click(dialog.getByRole("button", { name: s.themeRestoreDefault }));
    fireEvent.click(utils.getByTestId("theme-restore-confirm-btn"));
    await waitFor(() => expect(utils.queryByTestId("theme-restore-confirm")).toBeNull());
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith({
      displayTheme: "officraft-illustrated-morning",
      displayThemeSet: "officraft-illustrated",
      displaySeasonalTheme: true,
    });

    const saved = await api.getServerSettings();
    expect(saved.displayThemeSet).toBe("officraft-illustrated");
    expect((dialog.getByRole("combobox", { name: s.themeScheduleSet }) as HTMLSelectElement).value).toBe(
      "officraft-illustrated"
    );
    expect(saved.displayTheme).toBe("officraft-illustrated-morning");
    expect(saved.displaySeasonalTheme).toBe(true);
    expect(saved.displayThemeSchedule).toEqual([
      { start: "06:00", theme: "officraft-illustrated-morning" },
      { start: "11:30", theme: "officraft-illustrated-noon" },
      { start: "16:00", theme: "officraft-illustrated-dusk" },
      { start: "18:30", theme: "officraft-illustrated-night" },
    ]);
    expect(dialog.getByRole("switch", { name: s.themeSchedule }).getAttribute("aria-checked")).toBe("true");
    expect(dialog.getByRole("switch", { name: p.seasonalTheme }).getAttribute("aria-checked")).toBe("true");
    expect((dialog.getByRole("combobox", { name: s.themeBgMotion }) as HTMLSelectElement).value).toBe("auto");
    expect(localStorage.getItem("oc.bgMotion")).toBe("auto");
    expect(document.documentElement.dataset.bgMotion).toBe("auto");
    expect(await savedIds()).toEqual(["midnight"]);
  });

  it("恢復預設 that the server refuses says so, keeps the confirm open and leaves 動畫 as it was", async () => {
    setToken("owner-token");
    localStorage.setItem("oc.bgMotion", "still");
    const utils = await renderManage();
    vi.spyOn(api, "patchServerSettings").mockRejectedValue(new Error("boom"));
    vi.spyOn(console, "warn").mockImplementation(() => {});

    fireEvent.click(within(appearancePanel(utils)).getByRole("button", { name: s.themeRestoreDefault }));
    fireEvent.click(utils.getByTestId("theme-restore-confirm-btn"));
    await settle();

    expect(utils.getByTestId("theme-restore-confirm").textContent).toContain(s.themeRestoreFailed);
    expect(localStorage.getItem("oc.bgMotion")).toBe("still");
  });

  it("the 顯示應景主題 switch is on by default and saves each flip to the server", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    const seasonal = utils.getByRole("switch", { name: p.seasonalTheme });
    expect(seasonal.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(seasonal);
    expect(seasonal.getAttribute("aria-checked")).toBe("false");
    await waitFor(async () =>
      expect((await api.getServerSettings()).displaySeasonalTheme).toBe(false)
    );

    fireEvent.click(seasonal);
    expect(seasonal.getAttribute("aria-checked")).toBe("true");
    await waitFor(async () =>
      expect((await api.getServerSettings()).displaySeasonalTheme).toBe(true)
    );
  });

  it("offers a theme another tab added once the theme settings open again", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    await act(async () => {
      await api.putTheme({ id: "dusk", name: "黃昏", colors: { "--color-bg": "#0a0b0c" } });
    });

    utils.rerender(
      <I18nProvider>
        <div />
      </I18nProvider>
    );
    await act(async () => {
      utils.rerender(
        <I18nProvider>
          <ThemeSettings crumbs={[{ label: zh.settings.title }]} />
        </I18nProvider>
      );
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(Array.from(themeSelect(utils).options).map((o) => [o.value, o.textContent])).toEqual([
      ["office", zh.themeIdentity.office],
      ["office-light", zh.themeIdentity.officeLight],
      ["modern-office-desk-day", zh.themeIdentity.deskDay],
      ["modern-office-desk-dusk", zh.themeIdentity.deskDusk],
      ["modern-office-desk-night", zh.themeIdentity.deskNight],
      ["officraft-illustrated-morning", "OffiCraft 插畫風・早上"],
      ["officraft-illustrated-noon", "OffiCraft 插畫風・中午"],
      ["officraft-illustrated-dusk", "OffiCraft 插畫風・下午"],
      ["officraft-illustrated-night", "OffiCraft 插畫風・晚上"],
      ["octopus-advent-b-morning", "雪山纜車・早上"],
      ["octopus-advent-b-noon", "雪山纜車・中午"],
      ["octopus-advent-b-dusk", "雪山纜車・下午"],
      ["octopus-advent-b-night", "雪山纜車・晚上"],
      ["octopus-advent-g-morning", "極光露營・早上"],
      ["octopus-advent-g-noon", "極光露營・中午"],
      ["octopus-advent-g-dusk", "極光露營・下午"],
      ["octopus-advent-g-night", "極光露營・晚上"],
      ["dusk", "黃昏"],
    ]);
  });
});

describe("ThemeSettings · switch by time of day", () => {
  const section = (utils: ReturnType<typeof render>) => within(utils.getByTestId("theme-schedule"));
  const scheduleSwitch = (utils: ReturnType<typeof render>) =>
    utils.getByRole("switch", { name: s.themeSchedule });
  const startInputs = (utils: ReturnType<typeof render>) =>
    utils.queryAllByLabelText(new RegExp(`^${s.themeScheduleStart} \\d$`)) as HTMLInputElement[];
  const setSelect = (utils: ReturnType<typeof render>) =>
    utils.getByRole("combobox", { name: s.themeScheduleSet }) as HTMLSelectElement;
  const setOptions = (utils: ReturnType<typeof render>) =>
    Array.from(setSelect(utils).options).map((o) => [o.value, o.textContent]);
  const rows = (utils: ReturnType<typeof render>) =>
    startInputs(utils).map((input, i) => [
      input.value,
      (section(utils).getByLabelText(`${s.themeScheduleTheme} ${i + 1}`) as HTMLSelectElement).value,
    ]);

  async function renderWithDusk() {
    setToken("owner-token");
    await api.putTheme({ id: "dusk", name: "黃昏", colors: { "--color-bg": "#0a0b0c" } });
    return renderManage();
  }

  it("turning it on saves the OffiCraft 插畫風 set, shows its rows in place of the 主題 select and names it in 套組; a refused turn-on stays off and says so", async () => {
    const utils = await renderWithDusk();
    expect(scheduleSwitch(utils).getAttribute("aria-checked")).toBe("false");
    expect(startInputs(utils)).toEqual([]);
    expect(themeSelect(utils)).toBeTruthy();
    const patch = vi
      .spyOn(api, "patchServerSettings")
      .mockRejectedValueOnce(new ApiError("http 500", 500, codeForStatus(500), "boom"));

    fireEvent.click(scheduleSwitch(utils));
    await settle();

    expect(scheduleSwitch(utils).getAttribute("aria-checked")).toBe("false");
    expect(utils.getByText(s.themeScheduleSaveFailed)).toBeTruthy();
    expect(themeSelect(utils)).toBeTruthy();
    expect((await api.getServerSettings()).displayThemeSchedule).toEqual([]);

    await turnOnSchedule(utils);

    const illustrated = [
      ["06:00", "officraft-illustrated-morning"],
      ["11:30", "officraft-illustrated-noon"],
      ["16:00", "officraft-illustrated-dusk"],
      ["18:30", "officraft-illustrated-night"],
    ];
    expect(patch).toHaveBeenLastCalledWith({ displayThemeSet: "officraft-illustrated" });
    const saved = await api.getServerSettings();
    expect(saved.displayThemeSet).toBe("officraft-illustrated");
    expect(saved.displayThemeSchedule).toEqual(illustrated.map(([start, theme]) => ({ start, theme })));
    expect(scheduleSwitch(utils).getAttribute("aria-checked")).toBe("true");
    expect(utils.queryByText(s.themeScheduleSaveFailed)).toBeNull();
    expect(utils.queryByRole("combobox", { name: s.themePick })).toBeNull();
    expect(rows(utils)).toEqual(illustrated);
    expect(setSelect(utils).value).toBe("officraft-illustrated");
    expect(setOptions(utils)).toEqual([
      ["office", "辦公室"],
      ["officraft-illustrated", "OffiCraft 插畫風"],
      ["octopus-advent-b", "聖誕小章魚・雪山纜車"],
      ["octopus-advent-g", "聖誕小章魚・極光露營"],
      ["dusk-desk", "黃昏桌"],
    ]);
    const options = Array.from(
      (section(utils).getByLabelText(`${s.themeScheduleTheme} 1`) as HTMLSelectElement).options
    ).map((o) => [o.value, o.textContent]);
    expect(options).toEqual([
      ["office", zh.themeIdentity.office],
      ["office-light", zh.themeIdentity.officeLight],
      ["modern-office-desk-day", zh.themeIdentity.deskDay],
      ["modern-office-desk-dusk", zh.themeIdentity.deskDusk],
      ["modern-office-desk-night", zh.themeIdentity.deskNight],
      ["officraft-illustrated-morning", "OffiCraft 插畫風・早上"],
      ["officraft-illustrated-noon", "OffiCraft 插畫風・中午"],
      ["officraft-illustrated-dusk", "OffiCraft 插畫風・下午"],
      ["officraft-illustrated-night", "OffiCraft 插畫風・晚上"],
      ["octopus-advent-b-morning", "雪山纜車・早上"],
      ["octopus-advent-b-noon", "雪山纜車・中午"],
      ["octopus-advent-b-dusk", "雪山纜車・下午"],
      ["octopus-advent-b-night", "雪山纜車・晚上"],
      ["octopus-advent-g-morning", "極光露營・早上"],
      ["octopus-advent-g-noon", "極光露營・中午"],
      ["octopus-advent-g-dusk", "極光露營・下午"],
      ["octopus-advent-g-night", "極光露營・晚上"],
      ["dusk", "黃昏"],
    ]);
    expect(section(utils).getAllByTestId("ts-thumb")).toHaveLength(4);
  });

  it("editing a slot of a followed set by hand shows 自訂, and picking 辦公室 fills the three slots and saves them as that set", async () => {
    const utils = await renderWithDusk();
    await turnOnSchedule(utils);
    expect(setSelect(utils).value).toBe("officraft-illustrated");

    fireEvent.change(section(utils).getByLabelText(`${s.themeScheduleTheme} 2`), {
      target: { value: "dusk" },
    });
    await settle();
    expect(setSelect(utils).value).toBe("");
    expect(setOptions(utils)).toEqual([
      ["office", "辦公室"],
      ["officraft-illustrated", "OffiCraft 插畫風"],
      ["octopus-advent-b", "聖誕小章魚・雪山纜車"],
      ["octopus-advent-g", "聖誕小章魚・極光露營"],
      ["dusk-desk", "黃昏桌"],
      ["", s.themeScheduleSetCustom],
    ]);
    fireEvent.click(section(utils).getByRole("button", { name: s.themeScheduleAdd }));

    fireEvent.change(setSelect(utils), { target: { value: "office" } });
    await settle();
    await settle();

    const office = [
      ["06:00", "modern-office-desk-day"],
      ["16:00", "modern-office-desk-dusk"],
      ["18:30", "modern-office-desk-night"],
    ];
    expect(rows(utils)).toEqual(office);
    expect(setSelect(utils).value).toBe("office");
    expect(utils.queryByRole("option", { name: s.themeScheduleSetCustom })).toBeNull();
    const saved = await api.getServerSettings();
    expect(saved.displayThemeSchedule).toEqual(office.map(([start, theme]) => ({ start, theme })));
    expect(saved.displayThemeSet).toBe("office");
    expect(section(utils).queryByText(s.themeScheduleSaveFailed)).toBeNull();
  });

  it("a set chosen elsewhere shows that set, and the same rows then saved by hand show 自訂", async () => {
    const utils = await renderWithDusk();
    const duskDesk = [
      { start: "07:00", theme: "modern-office-desk-day" },
      { start: "17:00", theme: "dusk" },
    ];

    await act(async () => {
      await api.patchServerSettings({ displayThemeSet: "dusk-desk" });
    });
    await settle();
    await settle();
    expect(setSelect(utils).value).toBe("dusk-desk");
    expect(rows(utils)).toEqual(duskDesk.map((p) => [p.start, p.theme]));

    await act(async () => {
      await api.patchServerSettings({ displayThemeSchedule: [...duskDesk].reverse() });
    });
    await settle();
    await settle();
    expect((await api.getServerSettings()).displayThemeSet).toBe("");
    expect(setSelect(utils).value).toBe("");
  });

  it("adds rows up to six and removes rows down to two", async () => {
    const utils = await renderWithDusk();
    await turnOnSchedule(utils);
    const add = section(utils).getByRole("button", { name: s.themeScheduleAdd });

    for (let i = 0; i < 2; i++) fireEvent.click(add);

    expect(startInputs(utils)).toHaveLength(6);
    expect((add as HTMLButtonElement).disabled).toBe(true);
    for (let i = 6; i > 2; i--) {
      fireEvent.click(section(utils).getByRole("button", { name: `${s.themeScheduleRemove} ${i}` }));
    }
    expect(rows(utils)).toEqual([
      ["06:00", "officraft-illustrated-morning"],
      ["11:30", "officraft-illustrated-noon"],
    ]);
    expect(
      (section(utils).getByRole("button", { name: `${s.themeScheduleRemove} 1` }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
  });

  it("saves the rows through the settings patch and shows the server's copy sorted by start", async () => {
    const utils = await renderWithDusk();
    await turnOnSchedule(utils);
    fireEvent.click(section(utils).getByRole("button", { name: s.themeScheduleAdd }));
    fireEvent.change(startInputs(utils)[4], { target: { value: "05:30" } });
    fireEvent.change(section(utils).getByLabelText(`${s.themeScheduleTheme} 5`), {
      target: { value: "dusk" },
    });

    fireEvent.click(section(utils).getByRole("button", { name: s.themeScheduleSave }));
    await settle();
    await settle();

    expect((await api.getServerSettings()).displayThemeSchedule).toEqual([
      { start: "05:30", theme: "dusk" },
      { start: "06:00", theme: "officraft-illustrated-morning" },
      { start: "11:30", theme: "officraft-illustrated-noon" },
      { start: "16:00", theme: "officraft-illustrated-dusk" },
      { start: "18:30", theme: "officraft-illustrated-night" },
    ]);
    expect(rows(utils)).toEqual([
      ["05:30", "dusk"],
      ["06:00", "officraft-illustrated-morning"],
      ["11:30", "officraft-illustrated-noon"],
      ["16:00", "officraft-illustrated-dusk"],
      ["18:30", "officraft-illustrated-night"],
    ]);
    expect(section(utils).queryByText(s.themeScheduleSaveFailed)).toBeNull();
    expect(appearancePanel(utils).querySelector(".ts-link-note")).toBeNull();
  });

  it("a repeated or missing start time is refused on screen and nothing is sent", async () => {
    const utils = await renderWithDusk();
    await turnOnSchedule(utils);
    const patch = vi.spyOn(api, "patchServerSettings");

    fireEvent.change(startInputs(utils)[1], { target: { value: "06:00" } });
    fireEvent.click(section(utils).getByRole("button", { name: s.themeScheduleSave }));
    await settle();
    expect(section(utils).getByText(s.themeScheduleErrorDuplicate)).toBeTruthy();

    fireEvent.change(startInputs(utils)[1], { target: { value: "" } });
    fireEvent.click(section(utils).getByRole("button", { name: s.themeScheduleSave }));
    await settle();
    expect(section(utils).getByText(s.themeScheduleErrorStart)).toBeTruthy();

    expect(patch).not.toHaveBeenCalled();
  });

  it("a save the server refuses says so and keeps the rows", async () => {
    const utils = await renderWithDusk();
    await turnOnSchedule(utils);
    vi.spyOn(api, "patchServerSettings").mockRejectedValue(
      new ApiError("http 422", 422, codeForStatus(422), "display_theme_schedule theme must be …")
    );

    fireEvent.click(section(utils).getByRole("button", { name: s.themeScheduleSave }));
    await settle();

    expect(section(utils).getByText(s.themeScheduleSaveFailed)).toBeTruthy();
    expect(rows(utils)).toEqual([
      ["06:00", "officraft-illustrated-morning"],
      ["11:30", "officraft-illustrated-noon"],
      ["16:00", "officraft-illustrated-dusk"],
      ["18:30", "officraft-illustrated-night"],
    ]);
  });

  it("turning it off clears the saved schedule and brings back the 主題 select", async () => {
    const utils = await renderWithDusk();
    await turnOnSchedule(utils);
    expect((await api.getServerSettings()).displayThemeSchedule).toHaveLength(4);

    fireEvent.click(scheduleSwitch(utils));
    await waitFor(async () =>
      expect((await api.getServerSettings()).displayThemeSchedule).toEqual([])
    );
    await waitFor(() => expect(scheduleSwitch(utils).getAttribute("aria-checked")).toBe("false"));

    expect(startInputs(utils)).toEqual([]);
    expect(scheduleSwitch(utils).getAttribute("aria-checked")).toBe("false");
    expect(themeSelect(utils).value).toBe("office");
  });

  it("keeps unsaved rows across a visit to the import view", async () => {
    const utils = await renderWithDusk();
    await turnOnSchedule(utils);
    fireEvent.change(startInputs(utils)[0], { target: { value: "07:15" } });

    fireEvent.click(utils.getByRole("button", { name: p.themeImport }));
    fireEvent.click(utils.container.querySelector(".ts-back")!);

    expect(rows(utils)).toEqual([
      ["07:15", "officraft-illustrated-morning"],
      ["11:30", "officraft-illustrated-noon"],
      ["16:00", "officraft-illustrated-dusk"],
      ["18:30", "officraft-illustrated-night"],
    ]);
  });

  it("deleting a theme the followed set uses drops the schedule when fewer than two rows would be left, stops following the set, and prunes the custom sets that use it", async () => {
    const utils = await renderWithDusk();
    await act(async () => {
      await api.putThemeSet({
        id: "evening",
        name: { zh: "傍晚", en: "Evening" },
        dayParts: [
          { start: "08:00", theme: "office-light" },
          { start: "17:00", theme: "dusk" },
          { start: "21:00", theme: "office" },
        ],
      });
      await api.putThemeSet({
        id: "dusk-only",
        name: { zh: "只有黃昏", en: "Dusk only" },
        dayParts: [
          { start: "08:00", theme: "dusk" },
          { start: "20:00", theme: "office" },
        ],
      });
    });
    await turnOnSchedule(utils);
    fireEvent.change(setSelect(utils), { target: { value: "dusk-desk" } });
    await settle();
    await settle();
    expect(rows(utils)).toEqual([
      ["07:00", "modern-office-desk-day"],
      ["17:00", "dusk"],
    ]);
    const deleteTheme = vi.spyOn(api, "deleteTheme");
    fireEvent.click(await utils.findByLabelText(`${p.themeDelete} 黃昏`));
    fireEvent.click(utils.getByTestId("theme-delete-confirm-btn"));
    await settle();
    await settle();

    const receipt = await deleteTheme.mock.results[0].value;
    expect(receipt).toMatchObject({
      displayThemeSchedule: [],
      displayThemeSet: "",
      themeSetsUpdated: ["evening"],
      themeSetsDeleted: ["dusk-only"],
    });
    const saved = await api.getServerSettings();
    expect(saved.displayThemeSchedule).toEqual([]);
    expect(saved.displayThemeSet).toBe("");
    expect(startInputs(utils)).toEqual([]);
    expect(scheduleSwitch(utils).getAttribute("aria-checked")).toBe("false");
    expect((await api.listThemeSets()).filter((set) => !set.builtin)).toEqual([
      {
        builtin: false,
        id: "evening",
        name: { zh: "傍晚", en: "Evening" },
        dayParts: [
          { start: "08:00", theme: "office-light" },
          { start: "21:00", theme: "office" },
        ],
      },
    ]);
    expect(utils.getAllByTestId("theme-set-row").map((r) => r.textContent)).toEqual([
      "辦公室",
      "OffiCraft 插畫風",
      "聖誕小章魚・雪山纜車",
      "聖誕小章魚・極光露營",
      "傍晚",
    ]);
  });

  it("a schedule another tab saves replaces rows nobody has edited here", async () => {
    const utils = await renderWithDusk();

    await act(async () => {
      await api.patchServerSettings({
        displayThemeSchedule: [
          { start: "19:00", theme: "office" },
          { start: "07:00", theme: "dusk" },
        ],
      });
    });
    await settle();
    await settle();

    expect(scheduleSwitch(utils).getAttribute("aria-checked")).toBe("true");
    expect(rows(utils)).toEqual([
      ["07:00", "dusk"],
      ["19:00", "office"],
    ]);
  });

  it("rows edited here and not yet saved stay when another tab saves a schedule", async () => {
    const utils = await renderWithDusk();
    await turnOnSchedule(utils);
    fireEvent.change(startInputs(utils)[0], { target: { value: "05:00" } });

    await act(async () => {
      await api.patchServerSettings({
        displayThemeSchedule: [
          { start: "07:00", theme: "dusk" },
          { start: "19:00", theme: "office" },
        ],
      });
    });
    await settle();
    await settle();

    expect(rows(utils)).toEqual([
      ["05:00", "officraft-illustrated-morning"],
      ["11:30", "officraft-illustrated-noon"],
      ["16:00", "officraft-illustrated-dusk"],
      ["18:30", "officraft-illustrated-night"],
    ]);
  });
});

describe("ThemeSettings · custom theme sets", () => {
  const section = (utils: ReturnType<typeof render>) => within(utils.getByTestId("theme-schedule"));
  const setSelect = (utils: ReturnType<typeof render>) =>
    utils.getByRole("combobox", { name: s.themeScheduleSet }) as HTMLSelectElement;
  const setLibrary = (utils: ReturnType<typeof render>) => within(utils.getByTestId("theme-set-library"));
  const setRowNames = (utils: ReturnType<typeof render>) =>
    setLibrary(utils)
      .getAllByTestId("theme-set-row")
      .map((r) => r.textContent);
  const evening = {
    id: "evening",
    name: { zh: "傍晚", en: "Evening" },
    dayParts: [
      { start: "08:00", theme: "office-light" },
      { start: "21:00", theme: "office" },
    ],
  };

  const msg = makeMessages(zh, "zh");
  const EMBER = { id: "ember", name: "餘燼", colors: { "--color-bg": "#0a0b0c" } };
  const scheduleSwitchOf = (utils: ReturnType<typeof render>) => utils.getByRole("switch", { name: s.themeSchedule });

  async function pickSetFile(utils: ReturnType<typeof render>, text: string) {
    fireEvent.change(utils.getByTestId("theme-set-import-file"), {
      target: {
        files: [Object.assign(new File([text], "set.json", { type: "application/json" }), { text: async () => text })],
      },
    });
    for (let i = 0; i < 4; i++) await settle();
  }

  function captureDownload() {
    let blob: Blob | null = null;
    let name = "";
    (URL as { createObjectURL: unknown }).createObjectURL = vi.fn((b: Blob) => {
      blob = b;
      return "blob:set";
    });
    (URL as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      name = this.download;
    });
    return {
      name: () => name,
      text: () =>
        new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string);
          reader.readAsText(blob!);
        }),
    };
  }

  const UPDATE_EVENING = msg.themeSetUpdateNamed("傍晚");
  const saveMenuToggle = (utils: ReturnType<typeof render>) =>
    section(utils).getByRole("button", { name: s.themeScheduleSaveMore });
  function saveMenuItem(utils: ReturnType<typeof render>, name: string) {
    if (saveMenuToggle(utils).getAttribute("aria-expanded") !== "true") fireEvent.click(saveMenuToggle(utils));
    return within(utils.getByRole("menu", { name: s.themeScheduleSaveMore })).getByRole("menuitem", { name });
  }
  function saveMenuOffers(utils: ReturnType<typeof render>, name: string) {
    fireEvent.click(saveMenuToggle(utils));
    const offered = within(utils.getByRole("menu")).queryByRole("menuitem", { name }) !== null;
    fireEvent.click(saveMenuToggle(utils));
    return offered;
  }

  async function nameAndConfirm(utils: ReturnType<typeof render>, testId: string, name: string) {
    const modal = within(utils.getByTestId(testId));
    fireEvent.change(modal.getByLabelText(s.themeSetName), { target: { value: name } });
    fireEvent.click(utils.getByTestId(`${testId}-btn`));
    await settle();
    await settle();
  }

  afterEach(() => {
    delete (URL as { createObjectURL?: unknown }).createObjectURL;
    delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
  });

  it("▾ beside 儲存 opens a labelled menu of 儲存時段 and 存成新套組…, moved through with the arrow keys, Home and End, closed by Esc (focus back on ▾), Tab or a press outside; 儲存時段 saves the rows", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    await turnOnSchedule(utils);
    const toggle = saveMenuToggle(utils);
    expect(toggle.getAttribute("aria-haspopup")).toBe("menu");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(utils.queryByRole("menu")).toBeNull();

    fireEvent.click(toggle);
    const menu = utils.getByRole("menu", { name: s.themeScheduleSaveMore });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-controls")).toBe(menu.id);
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual([s.themeScheduleSaveRows, s.themeSetSaveAsNew]);
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1], { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0], { key: "End" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1], { key: "Home" });
    expect(document.activeElement).toBe(items[0]);

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(utils.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(toggle);

    fireEvent.click(toggle);
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(utils.queryByRole("menu")).toBeNull();

    fireEvent.click(toggle);
    fireEvent.pointerDown(document.body);
    expect(utils.queryByRole("menu")).toBeNull();

    fireEvent.change(section(utils).getByLabelText(`${s.themeScheduleStart} 1`), { target: { value: "05:00" } });
    fireEvent.click(saveMenuItem(utils, s.themeScheduleSaveRows));
    await settle();
    await settle();
    expect(utils.queryByRole("menu")).toBeNull();
    const saved = await api.getServerSettings();
    expect(saved.displayThemeSchedule[0]).toEqual({ start: "05:00", theme: "officraft-illustrated-morning" });
    expect(saved.displayThemeSet).toBe("");
  });

  it("存成套組 saves the rows under one name in both languages as a new set, follows it, and lists it in 主題庫", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    await turnOnSchedule(utils);
    fireEvent.change(section(utils).getByLabelText(`${s.themeScheduleStart} 1`), { target: { value: "05:00" } });
    const patch = vi.spyOn(api, "patchServerSettings");
    await api.putThemeSet({ ...evening, id: "set-00000000" });
    const draws = [new Uint8Array(8), new Uint8Array(8).fill(1)];
    vi.spyOn(crypto, "getRandomValues").mockImplementation((a) => {
      (a as Uint8Array).set(draws.shift() ?? new Uint8Array(8).fill(2));
      return a;
    });

    fireEvent.click(saveMenuItem(utils, s.themeSetSaveAsNew));
    const dialog = utils.getByRole("dialog", { name: s.themeSetSaveAs });
    expect((within(dialog).getByRole("button", { name: s.themeSetSaveAs }) as HTMLButtonElement).disabled).toBe(true);
    await nameAndConfirm(utils, "theme-set-save-as", " 早班 ");

    const parts = [
      { start: "05:00", theme: "officraft-illustrated-morning" },
      { start: "11:30", theme: "officraft-illustrated-noon" },
      { start: "16:00", theme: "officraft-illustrated-dusk" },
      { start: "18:30", theme: "officraft-illustrated-night" },
    ];
    const created = (await api.listThemeSets()).at(-1)!;
    expect(created).toEqual({
      builtin: false,
      id: "set-11111111",
      name: { zh: "早班", en: "早班" },
      dayParts: parts,
    });
    expect(patch).toHaveBeenCalledWith({ displayThemeSet: created.id });
    const saved = await api.getServerSettings();
    expect(saved.displayThemeSet).toBe(created.id);
    expect(saved.displayThemeSchedule).toEqual(parts);
    expect(utils.queryByTestId("theme-set-save-as")).toBeNull();
    expect(setSelect(utils).value).toBe(created.id);
    expect((await api.listThemeSets()).find((set) => set.id === "set-00000000")?.name).toEqual(evening.name);
    expect(setRowNames(utils)).toEqual([
      "辦公室",
      "OffiCraft 插畫風",
      "聖誕小章魚・雪山纜車",
      "聖誕小章魚・極光露營",
      "傍晚",
      "早班",
    ]);
  });

  it("a 存成套組 the server refuses shows its message in the dialog and follows nothing", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    await turnOnSchedule(utils);
    vi.spyOn(api, "putThemeSet").mockRejectedValue(
      new ApiError("http 422", 422, codeForStatus(422), "at most 100 custom theme sets may be saved — delete one first")
    );
    const patch = vi.spyOn(api, "patchServerSettings");

    fireEvent.click(saveMenuItem(utils, s.themeSetSaveAsNew));
    await nameAndConfirm(utils, "theme-set-save-as", "早班");

    expect(utils.getByTestId("theme-set-save-as").textContent).toContain(
      "at most 100 custom theme sets may be saved — delete one first"
    );
    expect(patch).not.toHaveBeenCalled();
    expect((await api.getServerSettings()).displayThemeSet).toBe("officraft-illustrated");
  });

  it("更新套組 writes edited rows over the followed custom set, which stays followed; a built-in set offers no update", async () => {
    setToken("owner-token");
    await api.putThemeSet(evening);
    await api.patchServerSettings({ displayThemeSet: "evening" });
    vi.spyOn(api, "subscribeEvents").mockImplementation(() => () => {});
    const utils = await renderManage();
    expect(setSelect(utils).value).toBe("evening");
    expect(saveMenuOffers(utils, UPDATE_EVENING)).toBe(false);

    fireEvent.change(section(utils).getByLabelText(`${s.themeScheduleStart} 2`), { target: { value: "22:00" } });
    fireEvent.click(saveMenuItem(utils, UPDATE_EVENING));
    await settle();
    await settle();

    const parts = [
      { start: "08:00", theme: "office-light" },
      { start: "22:00", theme: "office" },
    ];
    expect((await api.listThemeSets()).find((set) => set.id === "evening")?.dayParts).toEqual(parts);
    const saved = await api.getServerSettings();
    expect(saved.displayThemeSet).toBe("evening");
    expect(saved.displayThemeSchedule).toEqual(parts);
    expect(setSelect(utils).value).toBe("evening");
    expect(saveMenuOffers(utils, UPDATE_EVENING)).toBe(false);

    fireEvent.change(setSelect(utils), { target: { value: "office" } });
    await settle();
    await settle();
    fireEvent.change(section(utils).getByLabelText(`${s.themeScheduleStart} 1`), { target: { value: "05:00" } });
    fireEvent.click(saveMenuToggle(utils));
    expect(within(utils.getByRole("menu")).getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      s.themeScheduleSaveRows,
      s.themeSetSaveAsNew,
    ]);
  });

  it("更新套組 on a set another tab deleted says it no longer exists and does not bring it back", async () => {
    setToken("owner-token");
    await api.putThemeSet(evening);
    await api.patchServerSettings({ displayThemeSet: "evening" });
    const utils = await renderManage();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(api, "subscribeEvents").mockImplementation(() => () => {});
    await api.deleteThemeSet("evening");

    fireEvent.change(section(utils).getByLabelText(`${s.themeScheduleStart} 2`), { target: { value: "22:00" } });
    fireEvent.click(saveMenuItem(utils, UPDATE_EVENING));
    await settle();
    await settle();

    expect(section(utils).getByText(s.themeSetGone)).toBeTruthy();
    expect((await api.listThemeSets()).map((set) => set.id)).toEqual([
      "office",
      "officraft-illustrated",
      "octopus-advent-b",
      "octopus-advent-g",
    ]);
  });

  it("while the set list loads, 套組 is blank and disabled rather than 自訂, then names the followed set", async () => {
    setToken("owner-token");
    await api.putThemeSet(evening);
    await api.patchServerSettings({ displayThemeSet: "evening" });
    const real = api.listThemeSets.bind(api);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.spyOn(api, "listThemeSets").mockImplementation(async () => {
      await gate;
      return real();
    });
    const utils = await renderManage();

    expect(setSelect(utils).value).toBe("");
    expect(setSelect(utils).disabled).toBe(true);
    expect(Array.from(setSelect(utils).options).map((o) => o.textContent)).toEqual([""]);

    release();
    await settle();
    expect(setSelect(utils).value).toBe("evening");
    expect(setSelect(utils).disabled).toBe(false);
  });

  it("a set list read that started before a save and lands after it does not drop the saved set", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    await turnOnSchedule(utils);
    const before = await api.listThemeSets();
    let land!: () => void;
    const late = new Promise<void>((r) => (land = r));
    vi.spyOn(api, "listThemeSets").mockImplementationOnce(async () => {
      await late;
      return before;
    });
    fireEvent.click(scheduleSwitchOf(utils));
    await settle();
    await turnOnSchedule(utils);

    fireEvent.click(saveMenuItem(utils, s.themeSetSaveAsNew));
    await nameAndConfirm(utils, "theme-set-save-as", "早班");
    land();
    await settle();
    await settle();

    expect(setRowNames(utils)).toEqual([
      "辦公室",
      "OffiCraft 插畫風",
      "聖誕小章魚・雪山纜車",
      "聖誕小章魚・極光露營",
      "早班",
    ]);
  });

  it("a custom set is renamed, exported with its custom themes but not built-in ones, and deleted after a confirm, which leaves its rows as the owner's own; built-in rows offer none of these", async () => {
    setToken("owner-token");
    await api.putTheme(EMBER);
    const parts = [...evening.dayParts, { start: "17:00", theme: "ember" }].sort((a, b) => a.start.localeCompare(b.start));
    await api.putThemeSet({ ...evening, dayParts: parts });
    await api.patchServerSettings({ displayThemeSet: "evening" });
    const utils = await renderManage();
    const lib = setLibrary(utils);
    for (const label of [s.themeSetExport, s.themeSetRename, s.themeSetDelete]) {
      expect((lib.getByLabelText(`${label} 辦公室`) as HTMLButtonElement).disabled).toBe(true);
      expect((lib.getByLabelText(`${label} OffiCraft 插畫風`) as HTMLButtonElement).disabled).toBe(true);
    }

    fireEvent.click(lib.getByLabelText(`${s.themeSetRename} 傍晚`));
    expect((within(utils.getByRole("dialog", { name: s.themeSetRename })).getByLabelText(s.themeSetName) as HTMLInputElement).value).toBe(
      "傍晚"
    );
    await nameAndConfirm(utils, "theme-set-rename", "黃昏後");
    expect((await api.listThemeSets()).find((set) => set.id === "evening")?.name).toEqual({ zh: "黃昏後", en: "黃昏後" });
    expect(setRowNames(utils)).toEqual([
      "辦公室",
      "OffiCraft 插畫風",
      "聖誕小章魚・雪山纜車",
      "聖誕小章魚・極光露營",
      "黃昏後",
    ]);

    const exported = captureDownload();
    fireEvent.click(lib.getByLabelText(`${s.themeSetExport} 黃昏後`));
    await settle();
    expect(exported.name()).toBe("officraft-theme-set-evening.json");
    expect(JSON.parse(await exported.text())).toEqual({
      set: { id: "evening", name: { zh: "黃昏後", en: "黃昏後" }, day_parts: parts },
      themes: [await api.getTheme("ember")],
    });

    fireEvent.click(lib.getByLabelText(`${s.themeSetDelete} 黃昏後`));
    expect(utils.getByTestId("theme-set-delete-confirm").textContent).toContain("刪除套組「黃昏後」");
    fireEvent.click(utils.getByTestId("theme-set-delete-confirm-btn"));
    await settle();
    await settle();

    expect((await api.listThemeSets()).map((set) => set.id)).toEqual([
      "office",
      "officraft-illustrated",
      "octopus-advent-b",
      "octopus-advent-g",
    ]);
    const saved = await api.getServerSettings();
    expect(saved.displayThemeSet).toBe("");
    expect(saved.displayThemeSchedule).toEqual(parts);
    expect(setRowNames(utils)).toEqual([
      "辦公室",
      "OffiCraft 插畫風",
      "聖誕小章魚・雪山纜車",
      "聖誕小章魚・極光露營",
    ]);
    expect(setSelect(utils).value).toBe("");
  });

  it("deleting the followed set with no settings delta arriving still stops following it, so the same set saved again elsewhere is not shown as followed", async () => {
    setToken("owner-token");
    await api.putThemeSet(evening);
    await api.patchServerSettings({ displayThemeSet: "evening" });
    vi.spyOn(api, "subscribeEvents").mockImplementation(() => () => {});
    const utils = await renderManage();
    expect(setSelect(utils).value).toBe("evening");

    fireEvent.click(setLibrary(utils).getByLabelText(`${s.themeSetDelete} 傍晚`));
    fireEvent.click(utils.getByTestId("theme-set-delete-confirm-btn"));
    await settle();
    await api.putThemeSet(evening);
    await act(async () => {
      utils.rerender(
        <I18nProvider>
          <ThemeSettings key="reopened" crumbs={[{ label: zh.settings.title }]} />
        </I18nProvider>
      );
      await new Promise((r) => setTimeout(r, 0));
    });
    await settle();

    expect(setRowNames(utils)).toEqual([
      "辦公室",
      "OffiCraft 插畫風",
      "聖誕小章魚・雪山纜車",
      "聖誕小章魚・極光露營",
      "傍晚",
    ]);
    expect(setSelect(utils).value).toBe("");
  });

  it("renaming or deleting a set another tab deleted says it no longer exists, drops its row and does not bring it back", async () => {
    setToken("owner-token");
    await api.putThemeSet(evening);
    await api.putThemeSet({ ...evening, id: "late", name: { zh: "晚", en: "Late" } });
    const utils = await renderManage();
    await api.deleteThemeSet("evening");
    await api.deleteThemeSet("late");
    const put = vi.spyOn(api, "putThemeSet");

    fireEvent.click(setLibrary(utils).getByLabelText(`${s.themeSetRename} 傍晚`));
    await nameAndConfirm(utils, "theme-set-rename", "黃昏後");
    expect(utils.getByTestId("theme-set-rename").textContent).toContain(s.themeSetGone);
    expect(put).not.toHaveBeenCalled();
    put.mockRestore();
    fireEvent.click(within(utils.getByTestId("theme-set-rename")).getByRole("button", { name: s.cancel }));
    expect((await api.listThemeSets()).map((set) => set.id)).toEqual([
      "office",
      "officraft-illustrated",
      "octopus-advent-b",
      "octopus-advent-g",
    ]);
    expect(setRowNames(utils)).toEqual([
      "辦公室",
      "OffiCraft 插畫風",
      "聖誕小章魚・雪山纜車",
      "聖誕小章魚・極光露營",
    ]);

    await api.putThemeSet({ ...evening, id: "late", name: { zh: "晚", en: "Late" } });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fireEvent.click(scheduleSwitchOf(utils));
    await settle();
    await settle();
    await api.deleteThemeSet("late");
    const stale = [...(await api.listThemeSets()), { ...evening, id: "late", builtin: false }];
    vi.spyOn(api, "listThemeSets").mockResolvedValueOnce(stale);
    fireEvent.click(setLibrary(utils).getByLabelText(`${s.themeSetRename} 晚`));
    await nameAndConfirm(utils, "theme-set-rename", "更晚");
    expect(utils.getByTestId("theme-set-rename").textContent).toContain(s.themeSetGone);
    expect((await api.listThemeSets()).map((set) => set.id)).toEqual([
      "office",
      "officraft-illustrated",
      "octopus-advent-b",
      "octopus-advent-g",
    ]);
  });

  it("deleting a set another tab already deleted says it no longer exists and drops its row", async () => {
    setToken("owner-token");
    await api.putThemeSet(evening);
    const utils = await renderManage();
    await api.deleteThemeSet("evening");

    fireEvent.click(setLibrary(utils).getByLabelText(`${s.themeSetDelete} 傍晚`));
    fireEvent.click(utils.getByTestId("theme-set-delete-confirm-btn"));
    await settle();
    await settle();

    expect(setLibrary(utils).getByText(s.themeSetGone)).toBeTruthy();
    expect(setRowNames(utils)).toEqual([
      "辦公室",
      "OffiCraft 插畫風",
      "聖誕小章魚・雪山纜車",
      "聖誕小章魚・極光露營",
    ]);
  });

  it("匯入套組 reads the station afresh: an older set-only file is saved, the same set again says so, a different set under a taken id is saved under a new id, the server's refusal shows word for word, and a non-set file says so", async () => {
    setToken("owner-token");
    const utils = await renderManage();

    await pickSetFile(utils, JSON.stringify({ id: "evening", name: evening.name, day_parts: evening.dayParts }));
    expect(setRowNames(utils)).toEqual([
      "辦公室",
      "OffiCraft 插畫風",
      "聖誕小章魚・雪山纜車",
      "聖誕小章魚・極光露營",
      "傍晚",
    ]);

    await api.putThemeSet({ ...evening, id: "late", name: { zh: "晚", en: "Late" } });
    await pickSetFile(utils, JSON.stringify({ set: { id: "late", name: { zh: "晚", en: "Late" }, day_parts: evening.dayParts }, themes: [] }));
    expect(setLibrary(utils).getByText(s.themeSetImportDup)).toBeTruthy();
    expect((await api.listThemeSets()).map((set) => set.id)).toEqual([
      "office",
      "officraft-illustrated",
      "octopus-advent-b",
      "octopus-advent-g",
      "evening",
      "late",
    ]);

    await pickSetFile(utils, JSON.stringify({ id: "evening", name: { zh: "別站傍晚", en: "Other" }, day_parts: evening.dayParts }));
    const sets = await api.listThemeSets();
    expect(sets.at(-1)).toEqual({
      builtin: false,
      id: expect.stringMatching(/^set-[0-9a-z]{8}$/),
      name: { zh: "別站傍晚", en: "Other" },
      dayParts: evening.dayParts,
    });
    expect(sets.find((set) => set.id === "evening")?.name).toEqual(evening.name);
    expect(setRowNames(utils)).toEqual([
      "辦公室",
      "OffiCraft 插畫風",
      "聖誕小章魚・雪山纜車",
      "聖誕小章魚・極光露營",
      "傍晚",
      "晚",
      "別站傍晚",
    ]);

    vi.spyOn(api, "putThemeSet").mockRejectedValueOnce(
      new ApiError("http 422", 422, codeForStatus(422), 'theme set "dawn": day_parts theme must be a built-in theme id or an existing custom theme id: "office"')
    );
    await pickSetFile(utils, JSON.stringify({ id: "dawn", name: { zh: "晨", en: "Dawn" }, day_parts: evening.dayParts }));
    expect(
      setLibrary(utils).getByText('theme set "dawn": day_parts theme must be a built-in theme id or an existing custom theme id: "office"')
    ).toBeTruthy();

    await pickSetFile(utils, "not json");
    expect(setLibrary(utils).getByText(s.themeSetImportNotJson)).toBeTruthy();
  });

  it("匯入套組 with themes creates the ones missing here under their own id, reuses an identical one, adds a differing one under a fresh id that the set then uses, warns of dropped wording codes, and the same file again says the set is already here", async () => {
    setToken("owner-token");
    const same = { id: "custom-1", name: "清晨", colors: { "--color-bg": "#fafafa" } };
    const clash = { id: "custom-2", name: "本站黃昏", colors: { "--color-bg": "#222222" } };
    await api.putTheme(same);
    await api.putTheme(clash);
    const utils = await renderManage();
    const putTheme = vi.spyOn(api, "putTheme");
    const theirClash = { id: "custom-2", name: "別站黃昏", colors: { "--color-bg": "#0a0b0c" } };
    const fresh = { id: "custom-9", name: "夜", colors: { "--color-bg": "#000000" }, wording: { zh: { "not.a.real.code": "x" } } };
    const file = JSON.stringify({
      set: {
        id: "trip",
        name: { zh: "出差", en: "Trip" },
        day_parts: [
          { start: "06:00", theme: "custom-1" },
          { start: "12:00", theme: "custom-2" },
          { start: "18:00", theme: "custom-9" },
          { start: "22:00", theme: "office" },
        ],
      },
      themes: [same, theirClash, fresh],
    });

    await pickSetFile(utils, file);

    expect(utils.getByTestId("theme-set-library").querySelector(".set-error")).toBeNull();
    expect(utils.getByTestId("theme-set-import-skipped").textContent).toBe(msg.themeImportSkipped(1, ["not.a.real.code"]));
    expect(putTheme.mock.calls.map(([b]) => b.id)).toEqual(["custom-3", "custom-9"]);
    expect(await savedIds()).toEqual(["custom-1", "custom-2", "custom-3", "custom-9"]);
    expect(await savedTheme("custom-3")).toMatchObject({ name: "別站黃昏", colors: theirClash.colors });
    expect(await savedTheme("custom-2")).toMatchObject({ name: "本站黃昏" });
    expect((await api.listThemeSets()).find((set) => set.id === "trip")?.dayParts).toEqual([
      { start: "06:00", theme: "custom-1" },
      { start: "12:00", theme: "custom-3" },
      { start: "18:00", theme: "custom-9" },
      { start: "22:00", theme: "office" },
    ]);
    expect(setRowNames(utils)).toEqual([
      "辦公室",
      "OffiCraft 插畫風",
      "聖誕小章魚・雪山纜車",
      "聖誕小章魚・極光露營",
      "出差",
    ]);
    expect((await api.getServerSettings()).displayThemeSet).toBe("");

    putTheme.mockClear();
    const putSet = vi.spyOn(api, "putThemeSet");
    await pickSetFile(utils, file);
    expect(setLibrary(utils).getByText(s.themeSetImportDup)).toBeTruthy();
    expect(putTheme).not.toHaveBeenCalled();
    expect(putSet).not.toHaveBeenCalled();
    expect(await savedIds()).toEqual(["custom-1", "custom-2", "custom-3", "custom-9"]);
  });

  it("匯入套組 writes nothing for a set using a theme neither in the file nor here, a file carrying an invalid theme or the same theme twice, or one that would go over the theme or set limit", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    const putTheme = vi.spyOn(api, "putTheme");
    const putSet = vi.spyOn(api, "putThemeSet");
    const night = { id: "custom-9", name: "夜", colors: { "--color-bg": "#000000" } };
    const file = (themes: unknown[], day_parts = [{ start: "06:00", theme: "custom-9" }, { start: "18:00", theme: "custom-8" }]) =>
      JSON.stringify({ set: { id: "trip", name: { zh: "出差", en: "Trip" }, day_parts }, themes });

    await pickSetFile(utils, file([night]));
    expect(setLibrary(utils).getByText(msg.themeSetImportMissing(["custom-8"]))).toBeTruthy();

    await pickSetFile(utils, file([night, { id: "custom-8", name: "壞", colors: { "--color-bg": "red;" } }]));
    expect(setLibrary(utils).getByText(new RegExp(`^${msg.themeSetImportThemeInvalid("custom-8", "")}.+`))).toBeTruthy();

    await pickSetFile(utils, file([night, night]));
    expect(setLibrary(utils).getByText(msg.themeSetImportThemeInvalid("custom-9", s.themeSetImportThemeTwice))).toBeTruthy();

    for (let i = 0; i < MAX_CUSTOM_THEMES; i++) {
      await api.putTheme({ id: `t-${i}`, name: `t${i}`, colors: { "--color-bg": "#111111" } });
    }
    await pickSetFile(utils, file([night], [{ start: "06:00", theme: "custom-9" }, { start: "18:00", theme: "office" }]));
    expect(setLibrary(utils).getByText(msg.themeSetImportThemeLimit(1))).toBeTruthy();

    for (let i = 0; i < 100; i++) await api.putThemeSet({ ...evening, id: `s-${i}` });
    putSet.mockClear();
    await pickSetFile(utils, file([], evening.dayParts));
    expect(setLibrary(utils).getByText(s.themeSetLimitReached)).toBeTruthy();

    expect(putTheme.mock.calls.filter(([b]) => !b.id.startsWith("t-"))).toEqual([]);
    expect(putSet).not.toHaveBeenCalled();
    expect((await api.listThemeSets()).some((set) => set.id === "trip")).toBe(false);
  });

  it("匯入套組 that fails partway names the themes it had already added", async () => {
    setToken("owner-token");
    const utils = await renderManage();
    vi.spyOn(api, "putThemeSet").mockRejectedValueOnce(new ApiError("http 500", 500, codeForStatus(500), "boom"));

    await pickSetFile(
      utils,
      JSON.stringify({
        set: { id: "trip", name: { zh: "出差", en: "Trip" }, day_parts: [{ start: "06:00", theme: "custom-1" }, { start: "18:00", theme: "custom-2" }] },
        themes: [
          { id: "custom-1", name: "清晨", colors: { "--color-bg": "#fafafa" } },
          { id: "custom-2", name: "黃昏", colors: { "--color-bg": "#222222" } },
        ],
      })
    );

    expect(setLibrary(utils).getByText(msg.themeSetImportPartial("boom", ["清晨", "黃昏"]))).toBeTruthy();
    expect(await savedIds()).toEqual(["custom-1", "custom-2"]);
  });

  it("a set list that cannot be read says so beside 套組 and in 主題庫", async () => {
    setToken("owner-token");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(api, "listThemeSets").mockRejectedValue(new Error("offline"));
    const utils = await renderManage();
    await turnOnSchedule(utils);

    expect(within(appearancePanel(utils)).getByText(s.themeSetsLoadFailed)).toBeTruthy();
    expect(setLibrary(utils).getByText(s.themeSetsLoadFailed)).toBeTruthy();
    expect((saveMenuItem(utils, s.themeSetSaveAsNew) as HTMLButtonElement).disabled).toBe(true);
  });

  it("deleting a theme a followed custom set uses keeps following it with the rows that are left", async () => {
    setToken("owner-token");
    await api.putTheme({ id: "dusk", name: "黃昏", colors: { "--color-bg": "#0a0b0c" } });
    await api.putThemeSet({
      ...evening,
      dayParts: [...evening.dayParts, { start: "17:00", theme: "dusk" }],
    });
    await api.patchServerSettings({ displayThemeSet: "evening" });
    const utils = await renderManage();
    expect(setSelect(utils).value).toBe("evening");

    fireEvent.click(await utils.findByLabelText(`${p.themeDelete} 黃昏`));
    fireEvent.click(utils.getByTestId("theme-delete-confirm-btn"));
    await settle();
    await settle();

    const saved = await api.getServerSettings();
    expect(saved.displayThemeSet).toBe("evening");
    expect(saved.displayThemeSchedule).toEqual(evening.dayParts);
    expect(setSelect(utils).value).toBe("evening");
    expect(
      section(utils)
        .getAllByLabelText(new RegExp(`^${s.themeScheduleStart} \\d$`))
        .map((i) => (i as HTMLInputElement).value)
    ).toEqual(["08:00", "21:00"]);
  });
});

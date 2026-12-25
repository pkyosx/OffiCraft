// zeroFlash.paint.spec.ts — T-1500 gate 4c (hosted inside the existing
// `npm run test:ct` step; see package.json).
//
// The headline contract: on a reload by a logged-in owner whose server-stored
// theme the server still recognises, NO frame is anything but the cached colour.
//
// THE PRECONDITION IS ASSERTED, NOT ASSUMED. Two earlier versions of this guard
// were measured in a session with no auth token, where reconcileFromServer() is
// never called (it is gated on hasToken()), so `themesLoaded` stayed false
// forever and the only branch ever exercised was "keep the cache". That reads
// BAD_FRAMES=0 on a build whose reconcile handoff is completely untested — and
// the very same build reads BAD_FRAMES=231 the moment a token is present. So
// every test here proves, in-band:
//   1. the reconcile's requests really answered 200, and
//   2. the server really reported this theme as existing, and really handed
//      back its bundle, and
//   3. the app really adopted the server's copy — the seeded record is written
//      with a DIFFERENT `name`, and the record on disk afterwards must carry the
//      SERVER's name. That is only true if reconcile ran to completion.
// If any of those is false the test fails as a setup error rather than passing
// vacuously.
//
// [T-83ef] THE SAME THREE CLAIMS, ON THE NEW WIRE. Themes are their own resource
// now, so "the server knows this theme" is no longer a field on the settings
// body: the reconcile is Promise.all([GET /api/settings, GET /api/themes]) and
// then GET /api/themes/{active}. Claim 1 splits across those three responses —
// each leg is asserted, because a leg that never answered is exactly the setup
// error this preamble exists to catch — and claim 2 is now read off the theme
// list (existence) and the single-bundle read (the picture) instead of off
// `custom_themes`. Nothing was dropped; only where each fact is read moved.

import { expect, test } from "@playwright/test";
import { LS_SCHEDULE_PAINT, LS_SEASONAL_PAINT, LS_THEME_PAINT, paintRecordFor } from "../src/lib/themePaint";
import { activeScheduleEntry } from "../src/lib/themeSchedule";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  CACHED_BG_RGB,
  EXPECT_APPLIED,
  PAINT_THEME_ID,
  VALID_RICH_BUNDLE,
  paintRecordJSON,
} from "../src/lib/paintFixtures";
import {
  MIN_SAMPLES,
  SWAP_FRAMES,
  applyNetProfile,
  badFrames,
  captureSettingsResponses,
  captureThemeBundleResponses,
  captureSeasonalThemeFileRequests,
  captureThemeListResponses,
  collect,
  collectPageErrors,
  frameCarrying,
  frameCarryingBeforeMount,
  installFrameSampler,
  OUTSIDE_SEASONAL_WINDOWS,
  pageNow,
  pinClock,
  pinClockOutsideSeasonalWindows,
  readStoredPaint,
  SEASONAL_THEME_FILE_URL,
  seedSession,
  storedThemeNames,
  stubURL,
  summarize,
  waitForFrames,
  watchUntilAdopted,
  type NetProfile,
} from "./frameProbe";
import { SEASONAL_SCHEDULE } from "../src/lib/seasonalSchedule";
import type { ThemeBundle } from "../src/lib/themeBundleCore";

test.beforeEach(({ page }) => pinClockOutsideSeasonalWindows(page));

const TOKEN = "paint-guard-owner-token";
/** The seeded cache is byte-identical to the server's copy EXCEPT the name, so
 * adopting the server's copy is visually a no-op but observably distinct. */
const STALE_NAME = "STALE-CACHE-NAME";
const STALE_RECORD = paintRecordJSON({ ...VALID_RICH_BUNDLE, name: STALE_NAME });

const OK_SERVER = stubURL("PAINT_GUARD_OK_URL");

const SEASON = SEASONAL_SCHEDULE[0];
// The guard measures a one-file window; a day-part window would need its row picked.
const SEASON_FILE = SEASON.theme ?? "";
const SEASONAL_BUNDLE = JSON.parse(
  readFileSync(fileURLToPath(new URL(`../../themes/${SEASON_FILE}`, import.meta.url)), "utf8")
) as ThemeBundle;
const SEASONAL_RECORD = JSON.stringify(paintRecordFor({ ...SEASONAL_BUNDLE, name: STALE_NAME }));

/** The shipped seasonal theme's --color-bg (#15101f) as getComputedStyle reports it. */
const SEASONAL_BG_RGB = "rgb(21, 16, 31)";
const UNKNOWN_SERVER = stubURL("PAINT_GUARD_UNKNOWN_URL");

for (const profile of ["fourg", "loopback"] as NetProfile[]) {
  test(`no frame is anything but the cached colour — authenticated, server knows the theme (${profile})`, async ({
    page,
  }) => {
    const pageErrors = collectPageErrors(page);
    const settingsBodies = captureSettingsResponses(page);
    const themeListBodies = captureThemeListResponses(page);
    const themeBundleBodies = captureThemeBundleResponses(page);
    const seasonalFiles = captureSeasonalThemeFileRequests(page);

    await page.goto(OK_SERVER);
    await seedSession(page, {
      token: TOKEN,
      themeId: PAINT_THEME_ID,
      paintRecord: STALE_RECORD,
      seasonalPaintRecord: SEASONAL_RECORD,
    });

    await installFrameSampler(page);
    await applyNetProfile(page, profile);
    await page.reload({ waitUntil: "load" });
    await watchUntilAdopted(
      page,
      async () => (await storedThemeNames(page, LS_THEME_PAINT)).includes(VALID_RICH_BUNDLE.name),
      "the paint record never carried the server's copy, so reconcile never adopted it"
    );

    const { samples, prototypePolluted } = await collect(page);
    const storedPaint = await readStoredPaint(page);

    // ---- preconditions: the scenario really is the one we meant to measure ----
    expect(settingsBodies.length, "GET /api/settings never answered 200").toBeGreaterThan(0);
    const settings = (await settingsBodies[0]) as { display_theme?: string } | null;
    // Settings still owns WHICH theme is active…
    expect(settings?.display_theme, "server did not report this theme as active").toBe(
      PAINT_THEME_ID
    );
    // …and the theme resource owns WHICH THEMES EXIST. This is the assertion that
    // used to read `settings.custom_themes`: same claim ("the server reported the
    // theme as existing"), read off the face that carries it now.
    expect(themeListBodies.length, "GET /api/themes never answered 200").toBeGreaterThan(0);
    const themeList = (await themeListBodies[0]) as { id: string; name: string }[] | null;
    expect(
      (themeList ?? []).map((t) => t.id),
      "server did not report the theme as existing"
    ).toContain(PAINT_THEME_ID);
    // …and the PICTURE itself only ever comes from the single-bundle read. Without
    // this the run could not tell "the server confirmed the theme" from "the app
    // kept its own cache and never asked for the bundle" — which is precisely the
    // difference the seeded-name check below is measuring.
    expect(
      themeBundleBodies.length,
      `GET /api/themes/${PAINT_THEME_ID} never answered 200 — the reconcile never ` +
        "fetched the active bundle, so no server copy was ever adopted"
    ).toBeGreaterThan(0);
    const serverBundle = (await themeBundleBodies[0]) as {
      id?: string;
      name?: string;
    } | null;
    expect(serverBundle?.id, "the bundle the server handed back is a different theme").toBe(
      PAINT_THEME_ID
    );
    expect(serverBundle?.name).toBe(VALID_RICH_BUNDLE.name);

    expect(storedPaint, "the paint record was removed — reconcile did not confirm it").not.toBeNull();
    const stored = JSON.parse(storedPaint as string) as { bundle: { name: string } };
    expect(
      stored.bundle.name,
      "the record still carries the SEEDED name, so reconcile never adopted the server copy — " +
        "this run proves nothing about the authenticated path"
    ).not.toBe(STALE_NAME);
    expect(stored.bundle.name).toBe(VALID_RICH_BUNDLE.name);

    // ---- the probe itself must have run ----
    expect(
      samples.length,
      `only ${samples.length} frames sampled — the per-frame sampler did not run`
    ).toBeGreaterThanOrEqual(MIN_SAMPLES);
    expect(
      samples.some((f) => f.mounted),
      "React never mounted — the page did not actually render"
    ).toBe(true);
    expect(pageErrors, "uncaught page errors").toEqual([]);
    expect(prototypePolluted).toBe(false);

    // ---- outside every seasonal window: no seasonal theme file, no seasonal picture ----
    expect(seasonalFiles, "a seasonal theme file was fetched outside its window").toEqual([]);
    expect(
      await page.evaluate((k) => localStorage.getItem(k), LS_SEASONAL_PAINT),
      "the seasonal picture outlived its window"
    ).toBeNull();

    // ---- the contract ----
    const bad = badFrames(samples, CACHED_BG_RGB);
    expect(
      bad.length,
      `${bad.length}/${samples.length} frames were not the cached colour; first at ` +
        `${bad[0]?.t}ms bg=${bad[0]?.bg}\n${summarize(samples)}`
    ).toBe(0);

    // ---- POSITIVE: the rich record's values actually landed ----
    // Without this, an applier that silently stops applying fonts or the canvas
    // background passes every "forbidden string is absent" check.
    for (const needle of EXPECT_APPLIED) {
      expect(
        frameCarrying(samples, needle),
        `no frame ever carried ${needle}\n${summarize(samples)}`
      ).toBeTruthy();
    }
  });
}

test("server no longer knows the theme → the stale picture is dropped (documented behaviour)", async ({
  page,
}) => {
  // NOT a failure mode, and deliberately pinned: the server owns the theme set,
  // so a cached picture it no longer recognises MUST go. This is the same code
  // path a returning owner hits after deleting the theme on another device. It is
  // asserted separately precisely so nobody reads the zero-flash test above as
  // covering it, and so nobody "fixes" this into keeping a deleted theme.
  const pageErrors = collectPageErrors(page);
  const settingsBodies = captureSettingsResponses(page);
  const themeListBodies = captureThemeListResponses(page);

  await page.goto(UNKNOWN_SERVER);
  await seedSession(page, {
    token: TOKEN,
    themeId: PAINT_THEME_ID,
    paintRecord: STALE_RECORD,
  });

  await installFrameSampler(page);
  await page.reload({ waitUntil: "load" });
  await watchUntilAdopted(
    page,
    async () => (await readStoredPaint(page)) === null,
    "a theme the server no longer has must not stay cached"
  );

  const { samples } = await collect(page);
  const storedPaint = await readStoredPaint(page);

  expect(settingsBodies.length, "GET /api/settings never answered 200").toBeGreaterThan(0);
  expect(themeListBodies.length, "GET /api/themes never answered 200").toBeGreaterThan(0);
  // The precondition that makes this scenario the one we meant: the server knows
  // NO themes. It used to be `settings.custom_themes === []`; the empty set now
  // lives on the theme resource, and settings reports no active theme to match.
  expect(await themeListBodies[0], "this server was supposed to know no themes").toEqual([]);
  const settings = (await settingsBodies[0]) as { display_theme?: string } | null;
  expect(settings?.display_theme, "this server was supposed to have no active theme").toBe("");

  expect(samples.length).toBeGreaterThanOrEqual(MIN_SAMPLES);
  expect(pageErrors).toEqual([]);

  // The record is gone…
  expect(storedPaint, "a theme the server no longer has must not stay cached").toBeNull();
  // …and the first frames DID show the cached colour (the pre-paint ran), which is
  // what makes this "cache, then corrected" rather than "cache never applied".
  expect(
    frameCarrying(samples, `--color-bg: ${VALID_RICH_BUNDLE.colors["--color-bg"]}`),
    "the pre-paint script never applied the cached colour at all"
  ).toBeTruthy();
  // …and the page settles on something other than the cached colour.
  expect(samples[samples.length - 1].bg).not.toBe(CACHED_BG_RGB);
});

const BUILTIN_SERVER = stubURL("PAINT_GUARD_BUILTIN_URL");

/** office-light's --color-bg as getComputedStyle reports it, read from theme.css
 * so a palette retune cannot leave this guard comparing against a stale colour. */
function builtinLightBgRGB(): string {
  const css = readFileSync(
    fileURLToPath(new URL("../src/styles/theme.css", import.meta.url)),
    "utf8"
  );
  const block = /:root\[data-theme="office-light"\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  const hex = /--color-bg:\s*#([0-9a-fA-F]{6})\s*;/.exec(block)?.[1];
  if (!hex) throw new Error("theme.css has no office-light block with a #rrggbb --color-bg");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

for (const profile of ["fourg", "loopback"] as NetProfile[]) {
  test(`built-in office-light: no frame is anything but its own background — authenticated (${profile})`, async ({
    page,
  }) => {
    const pageErrors = collectPageErrors(page);
    const settingsBodies = captureSettingsResponses(page);
    const themeListBodies = captureThemeListResponses(page);
    const expectedBg = builtinLightBgRGB();

    await page.goto(BUILTIN_SERVER);
    await seedSession(page, { token: TOKEN, themeId: "office-light", paintRecord: null });

    await installFrameSampler(page);
    await applyNetProfile(page, profile);
    await page.reload({ waitUntil: "load" });
    await watchUntilAdopted(
      page,
      () => settingsBodies.length > 0 && themeListBodies.length > 0,
      "GET /api/settings and GET /api/themes never both answered 200"
    );

    const { samples } = await collect(page);

    expect(settingsBodies.length, "GET /api/settings never answered 200").toBeGreaterThan(0);
    const settings = (await settingsBodies[0]) as { display_theme?: string } | null;
    expect(settings?.display_theme, "server did not report office-light as active").toBe(
      "office-light"
    );
    expect(
      await page.evaluate(() => document.documentElement.dataset.theme),
      "the built-in was not the theme applied after reconcile"
    ).toBe("office-light");

    expect(samples.length).toBeGreaterThanOrEqual(MIN_SAMPLES);
    expect(samples.some((f) => f.mounted), "React never mounted").toBe(true);
    expect(pageErrors, "uncaught page errors").toEqual([]);

    const bad = badFrames(samples, expectedBg);
    expect(
      bad.length,
      `${bad.length}/${samples.length} frames were not office-light's background; first at ` +
        `${bad[0]?.t}ms bg=${bad[0]?.bg}\n${summarize(samples)}`
    ).toBe(0);
  });
}

for (const profile of ["fourg", "loopback"] as NetProfile[]) {
  test(`inside a seasonal window: no frame is anything but the cached seasonal colour — authenticated (${profile})`, async ({
    page,
  }) => {
    const pageErrors = collectPageErrors(page);
    const settingsBodies = captureSettingsResponses(page);
    const seasonalFiles = captureSeasonalThemeFileRequests(page);
    const seasonalBg = SEASONAL_BUNDLE.colors["--color-bg"];
    expect(seasonalBg, `setup error: ${SEASON_FILE} changed its --color-bg`).toBe("#15101f");

    await pinClock(page, SEASON.start);
    await page.goto(OK_SERVER);
    await seedSession(page, {
      token: TOKEN,
      themeId: PAINT_THEME_ID,
      paintRecord: STALE_RECORD,
      seasonalPaintRecord: SEASONAL_RECORD,
    });

    await installFrameSampler(page);
    await applyNetProfile(page, profile);
    await page.reload({ waitUntil: "load" });
    await watchUntilAdopted(
      page,
      async () =>
        settingsBodies.length > 0 &&
        (await storedThemeNames(page, LS_SEASONAL_PAINT)).includes(SEASONAL_BUNDLE.name),
      "the seasonal record never carried the shipped file's copy, so the app never adopted it"
    );

    const { samples } = await collect(page);
    const storedPaint = await readStoredPaint(page);

    expect(settingsBodies.length, "GET /api/settings never answered 200").toBeGreaterThan(0);
    const settings = (await settingsBodies[0]) as {
      display_theme?: string;
      display_seasonal_theme?: boolean;
    } | null;
    expect(settings?.display_seasonal_theme, "server did not leave the seasonal theme on").toBe(true);
    expect(settings?.display_theme).toBe(PAINT_THEME_ID);

    expect(samples.length).toBeGreaterThanOrEqual(MIN_SAMPLES);
    expect(samples.some((f) => f.mounted), "React never mounted").toBe(true);
    expect(pageErrors, "uncaught page errors").toEqual([]);

    expect(
      seasonalFiles.filter((u) => u.includes(SEASON_FILE.replace(/\.json$/, ""))),
      "the seasonal theme file was never fetched inside its window"
    ).not.toEqual([]);
    // Unthrottled, React mounts before the first sampled frame, so only the
    // throttled run has pre-mount frames to attribute to the pre-paint.
    const painted = profile === "fourg" ? frameCarryingBeforeMount : frameCarrying;
    expect(
      painted(samples, `--color-bg: ${seasonalBg}`),
      `the cached seasonal record was never painted\n${summarize(samples)}`
    ).toBeTruthy();
    const bad = badFrames(samples, SEASONAL_BG_RGB);
    expect(
      bad.length,
      `${bad.length}/${samples.length} frames were not the seasonal colour; first at ` +
        `${bad[0]?.t}ms bg=${bad[0]?.bg}\n${summarize(samples)}`
    ).toBe(0);

    // The selected theme is off screen, so it is not downloaded:
    // its cached picture stays as it was, for when the window ends.
    expect(storedPaint, "the selected theme's picture was dropped during the window").not.toBeNull();
    expect((JSON.parse(storedPaint as string) as { bundle: { name: string } }).bundle.name).toBe(
      STALE_NAME
    );
  });
}

const SCHEDULE = [
  { start: "06:00", theme: "office-light" },
  { start: "11:00", theme: PAINT_THEME_ID },
  { start: "20:00", theme: "office" },
];

for (const profile of ["fourg", "loopback"] as NetProfile[]) {
  test(`with a theme schedule: no frame is anything but the current entry's cached colour — authenticated (${profile})`, async ({
    page,
  }) => {
    expect(
      activeScheduleEntry(OUTSIDE_SEASONAL_WINDOWS, SCHEDULE)?.theme,
      "setup error: the pinned clock does not fall in the custom theme's entry"
    ).toBe(PAINT_THEME_ID);
    const pageErrors = collectPageErrors(page);
    const settingsBodies = captureSettingsResponses(page);
    const themeBundleBodies = captureThemeBundleResponses(page);
    // The stub's settings answer (and its delay) with the selected theme a
    // built-in and the schedule naming the custom theme the stub serves, so
    // only the schedule can put that colour on screen.
    // On the context, not the page: once the console's service worker controls
    // the page it makes the /api request itself, and page.route never sees it.
    await page.context().route("**/api/settings", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      const body = (await response.json()) as Record<string, unknown>;
      await route.fulfill({
        response,
        json: { ...body, display_theme: "office-light", display_theme_schedule: SCHEDULE },
      });
    });

    await page.goto(OK_SERVER);
    await seedSession(page, {
      token: TOKEN,
      themeId: "office-light",
      paintRecord: null,
      schedule: JSON.stringify(SCHEDULE),
      schedulePaintRecords: `[${STALE_RECORD}]`,
    });

    await installFrameSampler(page);
    await applyNetProfile(page, profile);
    await page.reload({ waitUntil: "load" });
    await watchUntilAdopted(
      page,
      async () => (await storedThemeNames(page, LS_SCHEDULE_PAINT)).includes(VALID_RICH_BUNDLE.name),
      "the schedule's record never carried the server's copy, so the app never adopted it"
    );

    const { samples } = await collect(page);

    expect(settingsBodies.length, "GET /api/settings never answered 200").toBeGreaterThan(0);
    const settings = (await settingsBodies[0]) as {
      display_theme?: string;
      display_theme_schedule?: unknown;
    } | null;
    expect(settings?.display_theme).toBe("office-light");
    expect(settings?.display_theme_schedule, "the server did not report the schedule").toEqual(SCHEDULE);
    const bundles = (await Promise.all(themeBundleBodies)) as { id?: string }[];
    expect(
      bundles.map((b) => b?.id),
      "the scheduled custom theme was never fetched"
    ).toContain(PAINT_THEME_ID);
    const stored = JSON.parse(
      (await page.evaluate((k) => localStorage.getItem(k), LS_SCHEDULE_PAINT)) ?? "null"
    ) as { bundle: { name: string } }[] | null;
    expect(
      stored?.map((r) => r.bundle.name),
      "the schedule's picture still carries the SEEDED name, so the app never adopted the server copy"
    ).toEqual([VALID_RICH_BUNDLE.name]);

    expect(samples.length).toBeGreaterThanOrEqual(MIN_SAMPLES);
    expect(samples.some((f) => f.mounted), "React never mounted").toBe(true);
    expect(pageErrors, "uncaught page errors").toEqual([]);

    const painted = profile === "fourg" ? frameCarryingBeforeMount : frameCarrying;
    expect(
      painted(samples, `--color-bg: ${VALID_RICH_BUNDLE.colors["--color-bg"]}`),
      `the schedule's cached record was never painted\n${summarize(samples)}`
    ).toBeTruthy();
    const bad = badFrames(samples, CACHED_BG_RGB);
    expect(
      bad.length,
      `${bad.length}/${samples.length} frames were not the scheduled theme's colour; first at ` +
        `${bad[0]?.t}ms bg=${bad[0]?.bg}\n${summarize(samples)}`
    ).toBe(0);
  });
}

test("inside a seasonal window: a seasonal theme file that fails to load comes on screen once the network is back and the page hears `online`, with no reload and no other frame in between", async ({
  page,
}) => {
  const pageErrors = collectPageErrors(page);
  const settingsBodies = captureSettingsResponses(page);
  const themeBundleBodies = captureThemeBundleResponses(page);
  const seasonalFiles = captureSeasonalThemeFileRequests(page);
  const aborted: string[] = [];
  let networkDown = true;
  let answerRetry = () => {};
  const retryAnswered = new Promise<void>((resolve) => (answerRetry = resolve));
  await page.route(SEASONAL_THEME_FILE_URL, async (route) => {
    if (!networkDown) {
      await retryAnswered;
      return route.continue();
    }
    aborted.push(route.request().url());
    return route.abort("internetdisconnected");
  });

  await pinClock(page, SEASON.start);
  await page.goto(OK_SERVER);
  await seedSession(page, { token: TOKEN, themeId: PAINT_THEME_ID, paintRecord: STALE_RECORD });

  await installFrameSampler(page);
  await page.reload({ waitUntil: "load" });
  await page.evaluate(() => {
    (window as unknown as { __ocSamePage: boolean }).__ocSamePage = true;
  });
  await expect
    .poll(() => aborted.length, { message: "the seasonal theme file was never requested" })
    .toBeGreaterThan(0);
  await expect
    .poll(() => themeBundleBodies.length, {
      message: "the display theme's bundle never arrived, so the reconcile never finished",
    })
    .toBeGreaterThan(0);
  await page.waitForFunction(
    (bg) => getComputedStyle(document.body).backgroundColor === bg,
    CACHED_BG_RGB,
    { timeout: 5000 }
  );

  networkDown = false;
  const resumedAt = await page.evaluate(() => {
    window.dispatchEvent(new Event("online"));
    return performance.now();
  });
  // The retry is held until frames were sampled while it is in flight: answered
  // at once, it lands before the next frame and a flash in between goes unseen.
  await expect
    .poll(() => seasonalFiles.length, { message: "the retry never requested the theme file again" })
    .toBe(aborted.length + 1);
  await waitForFrames(page, await pageNow(page), SWAP_FRAMES, "while the retry was in flight");
  answerRetry();
  await page.waitForFunction(
    (bg) => getComputedStyle(document.body).backgroundColor === bg,
    SEASONAL_BG_RGB,
    { timeout: 15_000 }
  );
  await waitForFrames(page, await pageNow(page), SWAP_FRAMES, "after the seasonal theme came on screen");

  const { samples } = await collect(page);
  expect(settingsBodies.length, "GET /api/settings never answered 200").toBeGreaterThan(0);
  expect(
    ((await settingsBodies[0]) as { display_seasonal_theme?: boolean } | null)?.display_seasonal_theme,
    "server did not leave the seasonal theme on"
  ).toBe(true);
  expect(
    await page.evaluate(() => (window as unknown as { __ocSamePage?: boolean }).__ocSamePage),
    "the page was reloaded"
  ).toBe(true);
  expect(pageErrors, "uncaught page errors").toEqual([]);
  expect(seasonalFiles.length, "the retry never requested the theme file again").toBe(aborted.length + 1);

  const afterResume = samples.filter((f) => f.t >= resumedAt);
  const firstSeasonal = afterResume.findIndex((f) => f.bg === SEASONAL_BG_RGB);
  expect(
    firstSeasonal,
    `the seasonal colour never appeared, or came before the retry was answered\n${summarize(samples)}`
  ).toBeGreaterThanOrEqual(SWAP_FRAMES);
  const outOfOrder = afterResume.filter((f, i) => f.bg !== (i < firstSeasonal ? CACHED_BG_RGB : SEASONAL_BG_RGB));
  expect(
    outOfOrder.length,
    `${outOfOrder.length} frames after the online event were neither the display theme before the ` +
      `switch nor the seasonal theme after it; first at ${outOfOrder[0]?.t}ms bg=${outOfOrder[0]?.bg}\n${summarize(samples)}`
  ).toBe(0);
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("office");
});

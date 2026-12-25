// frameProbe.ts — T-1500 gate 4c. The sampling machinery shared by the two paint
// guards.
//
// It samples EVERY animation frame from document_start. Sampling late is the
// mistake that made the first version of this guard useless: React's apply effect
// removes the properties the pre-paint script wrote and re-writes its own, so a
// read 300 ms after `load` shows a clean DOM even when a rejected payload WAS on
// screen. Measured on one build with the validator stripped out: per-frame
// sampling fails 4 of 6 injection cases; the same build read once after load
// passes all 6.
//
// Every helper here refuses to let an absent measurement read as a pass —
// `SAMPLES` has a floor, not just `> 0`. A probe that regressed to one late read
// still reports SAMPLES=1, which is `> 0`.

import { expect, type Page, type Response } from "@playwright/test";
// The storage keys come FROM the modules that own them, never from a literal
// spelled here. A probe with its own copy of "oc.theme" keeps passing after a
// key rename — it would just be seeding a key nothing reads, and asserting that
// the theme it never seeded did not appear.
import { TOKEN_KEY } from "../src/api/auth";
import {
  LS_SCHEDULE_PAINT,
  LS_SEASONAL_PAINT,
  LS_THEME,
  LS_THEME_PAINT,
  LS_THEME_SCHEDULE,
} from "../src/lib/themePaint";
import { SEASONAL_SCHEDULE, activeSeasonalWindow } from "../src/lib/seasonalSchedule";

/** Any frame count below this means the sampler did not actually run per frame
 * (a single late read yields 1). */
export const MIN_SAMPLES = 80;

/** Frames a guard needs on each side of a theme swap to judge it. */
export const SWAP_FRAMES = 5;

const FRAME_WAIT_MS = 20_000;

export const NET_PROFILES = {
  loopback: null,
  /** ~4 Mbit/s down, 150 ms RTT. Slow enough that a build without the inline
   * script shows office-coloured frames for ~450-630 ms. */
  fourg: {
    offline: false,
    downloadThroughput: (4 * 1024 * 1024) / 8,
    uploadThroughput: (3 * 1024 * 1024) / 8,
    latency: 150,
  },
} as const;

export type NetProfile = keyof typeof NET_PROFILES;

export interface FrameSample {
  /** ms since navigation start. */
  t: number;
  /** computed background-color of <body>, or "NOBODY" before body parses. */
  bg: string;
  /** the serialized `style` attribute of <html> — what the appliers wrote. */
  htmlStyle: string;
  mounted: boolean;
}

export interface ProbeResult {
  samples: FrameSample[];
  pageErrors: string[];
  prototypePolluted: boolean;
}

declare global {
  interface Window {
    __ocFrames?: FrameSample[];
  }
}

/** Install the per-frame sampler. MUST be called before the navigation whose
 * frames you want (i.e. before `page.reload()`), because it runs at
 * document_start. */
export async function installFrameSampler(page: Page): Promise<void> {
  await page.addInitScript(() => {
    // ⚠️ No upper limit on the number of frames: once a limit is reached, every
    // later flash passes unseen.
    const frames: FrameSample[] = [];
    window.__ocFrames = frames;
    const tick = () => {
      // A throw here (getComputedStyle(null) before <body> parses) would kill the
      // rAF loop, leaving zero bad frames = a green run. So it is recorded, not
      // thrown, and "NOBODY" is itself a bad frame for the zero-flash assertion.
      let bg = "NOBODY";
      let htmlStyle = "";
      let mounted = false;
      try {
        if (document.body) bg = getComputedStyle(document.body).backgroundColor;
        htmlStyle = document.documentElement.getAttribute("style") ?? "";
        mounted = !!document.getElementById("root")?.firstChild;
      } catch (e) {
        bg = `THREW:${(e as Error).message}`;
      }
      frames.push({
        t: Math.round(performance.now() * 100) / 100,
        bg,
        htmlStyle,
        mounted,
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/** Seed the state a returning owner would have: an owner token — so the app takes
 * the AUTHENTICATED path and reconcileFromServer() actually runs, which is the
 * whole point — plus the selected theme id and the cached paint record.
 *
 * Pass `token: null` only to build a deliberately-broken scenario; every real
 * measurement needs one. */
export async function seedSession(
  page: Page,
  opts: {
    token: string | null;
    themeId: string;
    paintRecord: string | null;
    seasonalPaintRecord?: string;
    schedule?: string;
    schedulePaintRecords?: string;
  }
): Promise<void> {
  await page.evaluate(
    ([
      tokenKey,
      themeKey,
      paintKey,
      seasonalPaintKey,
      scheduleKey,
      schedulePaintKey,
      token,
      themeId,
      record,
      seasonalRecord,
      schedule,
      scheduleRecords,
    ]) => {
      localStorage.clear();
      if (token !== null) localStorage.setItem(tokenKey as string, token as string);
      localStorage.setItem(themeKey as string, themeId as string);
      if (record !== null) localStorage.setItem(paintKey as string, record as string);
      if (seasonalRecord !== null) {
        localStorage.setItem(seasonalPaintKey as string, seasonalRecord as string);
      }
      if (schedule !== null) localStorage.setItem(scheduleKey as string, schedule as string);
      if (scheduleRecords !== null) {
        localStorage.setItem(schedulePaintKey as string, scheduleRecords as string);
      }
    },
    [
      TOKEN_KEY,
      LS_THEME,
      LS_THEME_PAINT,
      LS_SEASONAL_PAINT,
      LS_THEME_SCHEDULE,
      LS_SCHEDULE_PAINT,
      opts.token,
      opts.themeId,
      opts.paintRecord,
      opts.seasonalPaintRecord ?? null,
      opts.schedule ?? null,
      opts.schedulePaintRecords ?? null,
    ] as const
  );
}

/** A moment inside no shipped seasonal window. The build under test carries the
 * real schedule and the browser runs on the real clock, so without a pinned
 * clock every guard here would measure a different theme during a window. */
export const OUTSIDE_SEASONAL_WINDOWS = new Date(2026, 8, 1, 12, 0);

/** Fix `new Date()` and `Date.now()` in the page, from document start on.
 *
 * ⚠️ Not page.clock: any Playwright clock mode also fakes requestAnimationFrame,
 * and the sampler then records frames the browser never painted (measured: 62
 * "unstyled" samples before the render-blocking stylesheet, on a build that
 * shows none). Only Date may move here. */
export async function pinClock(page: Page, at: Date): Promise<void> {
  await page.addInitScript((t: number) => {
    const RealDate = Date;
    class PinnedDate extends RealDate {
      constructor(...args: ConstructorParameters<DateConstructor> | []) {
        if (args.length === 0) super(t);
        else super(...(args as ConstructorParameters<DateConstructor>));
      }
      static now(): number {
        return t;
      }
    }
    globalThis.Date = PinnedDate as DateConstructor;
  }, at.getTime());
}

export async function pinClockOutsideSeasonalWindows(page: Page): Promise<void> {
  const open = activeSeasonalWindow(OUTSIDE_SEASONAL_WINDOWS, SEASONAL_SCHEDULE);
  if (open) {
    throw new Error(
      `setup error: OUTSIDE_SEASONAL_WINDOWS falls inside the shipped "${open.id}" window — move it`
    );
  }
  await pinClock(page, OUTSIDE_SEASONAL_WINDOWS);
}

/** Matches the built asset of a seasonal theme file (themes/<name>.theme.json
 * ships as /assets/<name>.theme-<hash>.json); the bundled built-in themes'
 * files share the shape and are excluded. */
export const SEASONAL_THEME_FILE_URL =
  /\/assets\/(?!modern-office-desk-|officraft-illustrated-)[^/]+\.theme-[\w-]+\.json$/;

/** Every request for a seasonal theme file. */
export function captureSeasonalThemeFileRequests(page: Page): string[] {
  const urls: string[] = [];
  page.on("request", (req) => {
    if (SEASONAL_THEME_FILE_URL.test(new URL(req.url()).pathname)) urls.push(req.url());
  });
  return urls;
}

/** Read the stored paint record via the module's own key. */
export async function readStoredPaint(page: Page): Promise<string | null> {
  return page.evaluate((k) => localStorage.getItem(k), LS_THEME_PAINT);
}

export async function applyNetProfile(page: Page, profile: NetProfile): Promise<void> {
  const conditions = NET_PROFILES[profile];
  if (!conditions) return;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", conditions);
}

export async function collect(page: Page): Promise<Omit<ProbeResult, "pageErrors">> {
  // A style attribute can carry a whole embedded picture, so each distinct one
  // crosses to the test process once instead of once per frame.
  const { frames, styles, prototypePolluted } = await page.evaluate(() => {
    const indexOf = new Map<string, number>();
    const frames = (window.__ocFrames ?? []).map(({ htmlStyle, ...rest }) => {
      if (!indexOf.has(htmlStyle)) indexOf.set(htmlStyle, indexOf.size);
      return { ...rest, style: indexOf.get(htmlStyle) as number };
    });
    return {
      frames,
      styles: [...indexOf.keys()],
      prototypePolluted: ({} as Record<string, unknown>).polluted !== undefined,
    };
  });
  return {
    samples: frames.map(({ style, ...rest }) => ({ ...rest, htmlStyle: styles[style] })),
    prototypePolluted,
  };
}

/** The page's clock, on the scale of `FrameSample.t`. */
export async function pageNow(page: Page): Promise<number> {
  return page.evaluate(() => performance.now());
}

/** Wait until `count` frames have been sampled at or after `since`.
 *
 * ⚠️ Wait for frames, never for a fixed time: how many frames fit in 300 ms
 * depends on the machine, and a slow one paints too few to judge. */
export async function waitForFrames(
  page: Page,
  since: number,
  count: number,
  when: string
): Promise<void> {
  await expect
    .poll(
      () => page.evaluate((t) => (window.__ocFrames ?? []).filter((f) => f.t >= t).length, since),
      { message: `too few frames sampled ${when}`, timeout: FRAME_WAIT_MS }
    )
    .toBeGreaterThanOrEqual(count);
}

/** Watch a page load until the app has taken over the server's copy, then long
 * enough to see the frames that follow it. The time floor is for a late flash
 * on a fast machine, where the frames alone are over in a moment. */
export async function watchUntilAdopted(
  page: Page,
  adopted: () => Promise<boolean> | boolean,
  message: string
): Promise<void> {
  await page.waitForTimeout(3000);
  await expect.poll(adopted, { message, timeout: FRAME_WAIT_MS }).toBe(true);
  await waitForFrames(page, await pageNow(page), SWAP_FRAMES, "after the server's copy was adopted");
  await waitForFrames(page, 0, MIN_SAMPLES, "in the whole load");
}

/** The theme names in a stored paint value: one record or a list of them. */
export async function storedThemeNames(page: Page, key: string): Promise<string[]> {
  const raw = await page.evaluate((k) => localStorage.getItem(k), key);
  const records = [JSON.parse(raw ?? "[]")].flat() as { bundle: { name: string } }[];
  return records.map((r) => r.bundle.name);
}

/** Attach a page-error collector. Returns the (growing) array. */
export function collectPageErrors(page: Page): string[] {
  const errs: string[] = [];
  page.on("pageerror", (e) => errs.push(String(e)));
  return errs;
}

/** Capture the 200 bodies of every response whose PATHNAME matches, so a guard
 * can PROVE what the server actually said rather than assuming the scenario it
 * meant to set up.
 *
 * Matched on the pathname, never on a substring of the URL: `/api/themes` must
 * not also collect `/assets/api-themes-abc123.js`, and the single-bundle read
 * must not collect the list. */
function captureJSONResponses(
  page: Page,
  matches: (pathname: string) => boolean
): Promise<unknown>[] {
  const bodies: Promise<unknown>[] = [];
  page.on("response", (res: Response) => {
    if (matches(new URL(res.url()).pathname) && res.status() === 200) {
      bodies.push(res.json().catch(() => null));
    }
  });
  return bodies;
}

/** GET /api/settings — still the face that says WHICH theme is active
 * (`display_theme`). It no longer carries the themes themselves. */
export function captureSettingsResponses(page: Page): Promise<unknown>[] {
  return captureJSONResponses(page, (p) => p === "/api/settings");
}

/** GET /api/themes — the face that says WHICH THEMES EXIST (id + name rows).
 * [T-83ef] This is where `custom_themes` went; a guard proving "the server knows
 * this theme" has to read it here now. */
export function captureThemeListResponses(page: Page): Promise<unknown>[] {
  return captureJSONResponses(page, (p) => p === "/api/themes");
}

/** GET /api/themes/{id} — the face that carries the actual PICTURE (the full
 * bundle). Only the ACTIVE theme is ever fetched, and only when the list says it
 * exists, so a hit here is proof the reconcile got as far as adopting a bundle. */
export function captureThemeBundleResponses(page: Page): Promise<unknown>[] {
  return captureJSONResponses(page, (p) => p.startsWith("/api/themes/"));
}

/** The frames whose background is not the expected cached colour. "NOBODY" and
 * "THREW:…" count as bad — an unpainted first frame is a flash too. */
export function badFrames(samples: FrameSample[], expectedBg: string): FrameSample[] {
  return samples.filter((f) => f.bg !== expectedBg);
}

/** The first frame carrying `needle` in <html>'s style attribute, if any. */
export function frameCarrying(samples: FrameSample[], needle: string): FrameSample | undefined {
  return samples.find((f) => f.htmlStyle.includes(needle));
}

/** The first frame carrying `needle` while React had NOT yet mounted.
 *
 * This is the attribution assertion. `frameCarrying` alone cannot tell the inline
 * pre-paint script from React's own `!themesLoaded` fallback branch, which also
 * calls readValidatedPaint() and applies the cache on mount — measured: with the
 * inline plugin removed entirely, a plain `frameCarrying` positive control still
 * passes, because React put the values there a few hundred ms later. Only a frame
 * with no mounted React tree can have been painted by the inline script. */
export function frameCarryingBeforeMount(
  samples: FrameSample[],
  needle: string
): FrameSample | undefined {
  return samples.find((f) => !f.mounted && f.htmlStyle.includes(needle));
}

/** A compact, greppable dump for a failure message. */
export function summarize(samples: FrameSample[]): string {
  const seen: string[] = [];
  for (const f of samples) {
    const line = `${f.t}\tbg=${f.bg}\tmounted=${f.mounted}\tstyle=${f.htmlStyle.slice(0, 90)}`;
    if (seen.length === 0 || !seen[seen.length - 1].endsWith(line.split("\t").slice(1).join("\t"))) {
      seen.push(line);
    }
  }
  return seen.slice(0, 25).join("\n");
}

/** The base URL of one of the stub servers, from the environment.
 *
 * There is deliberately NO default. A default would be a pinned port, which is
 * exactly what used to make two working copies running these guards at the same
 * time fight over 4318/4319; playwright-paint.config.ts allocates free ports
 * per run and puts them here. */
export function stubURL(
  name: "PAINT_GUARD_OK_URL" | "PAINT_GUARD_UNKNOWN_URL" | "PAINT_GUARD_BUILTIN_URL"
): string {
  const url = process.env[name];
  if (!url) {
    throw new Error(
      `${name} is not set, so this guard does not know where its stub server is. ` +
        `playwright-paint.config.ts sets it — run the guards through it ` +
        `(\`npm run test:paint\`), or set ${name} to a stub you started yourself.`
    );
  }
  return url;
}

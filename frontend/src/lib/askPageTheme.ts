// Which of the station's themes the external answer page shows, and its picture.
// The rules are the cockpit's own; only the reader differs, who may not read the
// station's settings or its custom themes.

import { api } from "../api";
import type { ExternalCardLookView } from "../api/adapter";
import { loadBundledBuiltinTheme } from "./bundledBuiltinThemes";
import { SEASONAL_WINDOWS } from "./seasonalTheme";
import { activeSeasonalWindow, seasonalPickAt, themeIdOfFile } from "./seasonalSchedule";
import { AUTO_STILL_QUERY, stillFrameUrl } from "./stillCanvas";
import { DEFAULT_BACKGROUND_MODE, type BackgroundMode, type ThemeBundle } from "./themeBundleCore";
import { applyThemeToRoot } from "./themePaint";
import { activeScheduleEntry } from "./themeSchedule";

export interface AskPageTheme {
  colors: Record<string, string>;
  backgroundMode: BackgroundMode;
  /** Resolves to the picture's address once it can be drawn at once. */
  loadBackground: () => Promise<string>;
}

/** The colours of the shipped themes, without their pictures. */
export const loadThemeColours = () => import("virtual:theme-colours").then((m) => m.default);

const CUSTOM_THEME_RE = /^custom-(\d+)$/;

const canvasOf = async (theme: Promise<ThemeBundle>) => {
  const canvas = (await theme).backgrounds?.canvas;
  if (!canvas) throw new Error("the theme file has no background");
  return canvas;
};

/** A picture that moves stands still for a reader who asked for less motion, and
 * where the cockpit keeps it still too. */
async function drawable(address: string): Promise<string> {
  const still = window.matchMedia?.(`${AUTO_STILL_QUERY}, (prefers-reduced-motion: reduce)`).matches;
  const src = (still && (await stillFrameUrl(address))) || address;
  const image = new Image();
  image.src = src;
  await image.decode();
  return src;
}

/** The theme `look` shows at `now`, the reader's local time; null for the plain
 * look, which also stands in for a theme without a background. */
export async function askPageThemeAt(
  now: Date,
  token: string,
  look: ExternalCardLookView,
): Promise<AskPageTheme | null> {
  const window = look.seasonal ? activeSeasonalWindow(now, SEASONAL_WINDOWS) : null;
  const pick = window ? seasonalPickAt(now, window) : null;
  const id = pick
    ? pick.file
      ? themeIdOfFile(pick.file)
      : pick.id
    : (activeScheduleEntry(now, look.schedule)?.theme ?? look.theme);

  const customIndex = pick ? undefined : CUSTOM_THEME_RE.exec(id)?.[1];
  if (customIndex !== undefined) {
    const index = Number(customIndex);
    const custom = look.customThemes[index];
    if (!custom?.hasBackground) return null;
    return {
      colors: custom.colors,
      backgroundMode: custom.backgroundMode,
      loadBackground: async () =>
        drawable(URL.createObjectURL(await api.getExternalCardBackground(token, index))),
    };
  }

  const shipped = (await loadThemeColours())[id];
  if (!shipped?.hasBackground) return null;
  return {
    colors: shipped.colors,
    backgroundMode: shipped.backgroundMode ?? DEFAULT_BACKGROUND_MODE,
    loadBackground: async () =>
      drawable(await canvasOf(window ? window.load(pick?.file) : loadBundledBuiltinTheme(id))),
  };
}

/** Paints its colours on the document; returns the tokens to remove again. */
export function paintAskPageTheme(root: HTMLElement, theme: AskPageTheme): string[] {
  root.dataset.theme = "office";
  return applyThemeToRoot(root, { id: "ask", name: "ask", colors: theme.colors });
}

import type { ThemeBundle } from "./themeBundleCore";
import { themeFileLoaders } from "./themeFileFetch";
import { SEASONAL_THEME_URLS } from "./themeFileUrls";
import {
  SEASONAL_SCHEDULE,
  type SeasonalDayPart,
  type SeasonalScheduleEntry,
  type SeasonalWindow,
} from "./seasonalSchedule";

export interface LoadableSeasonalWindow extends SeasonalWindow {
  schedule?: readonly SeasonalDayPart[];
  /** Loads `file` (a day part's), or the window's own theme file without one. */
  load: (file?: string) => Promise<ThemeBundle>;
}

export function seasonalWindowsFrom(
  schedule: readonly SeasonalScheduleEntry[],
  files: Record<string, () => Promise<ThemeBundle>>
): LoadableSeasonalWindow[] {
  return schedule.map((e) => ({
    id: e.id,
    start: e.start,
    end: e.end,
    ...(e.schedule ? { schedule: e.schedule } : {}),
    load: (name = e.theme) => {
      const file = name ? files[`../../../themes/${name}`] : undefined;
      return file
        ? file()
        : Promise.reject(new Error(`seasonal theme file not found: themes/${name}`));
    },
  }));
}

/** The theme files a seasonal window can load, keyed as seasonalWindowsFrom reads them. */
export const SEASONAL_THEME_FILES = themeFileLoaders(SEASONAL_THEME_URLS);

export const SEASONAL_WINDOWS: readonly LoadableSeasonalWindow[] = seasonalWindowsFrom(
  SEASONAL_SCHEDULE,
  SEASONAL_THEME_FILES
);

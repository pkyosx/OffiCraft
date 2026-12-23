import { isBundledBuiltinTheme, type ThemeBundle } from "./themeBundleCore";
import { themeFileLoaders } from "./themeFileFetch";
import { BUNDLED_BUILTIN_THEME_URLS } from "./themeFileUrls";

// Not importable by the pre-paint script (import.meta.glob).
export function bundledBuiltinThemeLoaderFrom(
  files: Record<string, () => Promise<ThemeBundle>>
): (id: string) => Promise<ThemeBundle> {
  return (id) => {
    const file = isBundledBuiltinTheme(id) ? files[`../../../themes/${id}.theme.json`] : undefined;
    return file ? file() : Promise.reject(new Error(`built-in theme file not found: themes/${id}.theme.json`));
  };
}

export const loadBundledBuiltinTheme = bundledBuiltinThemeLoaderFrom(themeFileLoaders(BUNDLED_BUILTIN_THEME_URLS));

// Where the built-in and seasonal theme files are, keyed by their path from this
// folder. Its own module so the static-host build can leave the files out
// (console-shell-build.ts). Each ships as its own JSON asset, fetched the first
// time it is needed. The theme.css built-ins' files feed theme.css through
// gen-builtin-themes.mjs and must not ship at all.

export const BUNDLED_BUILTIN_THEME_URLS = import.meta.glob<string>(
  ["../../../themes/modern-office-desk-*.theme.json", "../../../themes/officraft-illustrated-*.theme.json"],
  { query: "?url&no-inline", import: "default", eager: true }
);

export const SEASONAL_THEME_URLS = import.meta.glob<string>(
  [
    "../../../themes/*.theme.json",
    "!../../../themes/office.theme.json",
    "!../../../themes/office-light.theme.json",
    "!../../../themes/modern-office-desk-*.theme.json",
    "!../../../themes/officraft-illustrated-*.theme.json",
  ],
  { query: "?url&no-inline", import: "default", eager: true }
);

// What the static-host build puts in place of modules its one page never uses
// (LEFT_OUT in console-shell-build.ts).

import type { Api } from "../api/adapter";

/** For api/mock.ts; that build refuses to run with mock data on. */
export const mockApi = undefined as unknown as Api;

/** For lib/themeFileUrls.ts: tens of MB. Without a file the page keeps the
 * colours the console last stored in this browser, else the default ones. */
export const BUNDLED_BUILTIN_THEME_URLS: Record<string, string> = {};
export const SEASONAL_THEME_URLS: Record<string, string> = {};

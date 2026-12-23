/** The shell's path when this is a station's own console that the shell's
 * worker opened on a static host (public/sw.js puts the mark in the page), else
 * null. */
export const SHELL_PATH: string | null =
  typeof document === "undefined"
    ? null
    : (document.querySelector('meta[name="oc-console-shell"]')?.getAttribute("content") ?? null);

/** True when the page's own origin is a static host, not a station: the first
 * page published there (vite.config.ts, OC_CONSOLE_SHELL) and the station's
 * console opened from it. The station is then the one the person entered
 * (station.ts). `typeof` because the paint guards and the pre-paint bundle load
 * modules that import this without Vite's define. */
export const CONSOLE_SHELL: boolean =
  SHELL_PATH !== null || (typeof __OC_CONSOLE_SHELL__ !== "undefined" && __OC_CONSOLE_SHELL__);

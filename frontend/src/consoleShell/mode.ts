/** True only in the build published on a static host (vite.config.ts,
 * OC_CONSOLE_SHELL): the page's own origin is then not a station, and the
 * station it talks to is the one the person entered (station.ts). `typeof`
 * because the paint guards and the pre-paint bundle load modules that import
 * this without Vite's define. */
export const CONSOLE_SHELL: boolean = typeof __OC_CONSOLE_SHELL__ !== "undefined" && __OC_CONSOLE_SHELL__;

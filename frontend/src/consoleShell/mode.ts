const meta = (name: string): string | null =>
  typeof document === "undefined" ? null : (document.querySelector(`meta[name="${name}"]`)?.getAttribute("content") ?? null);

/** The frame's path when this console was opened from a static host (public/sw.js
 * puts the mark in the page), else null. */
export const SHELL_PATH: string | null = meta("oc-console-shell");

/** The origin of the station this console belongs to when it was opened from a
 * static host, else null: the page's own origin is then the station. */
export const SHELL_STATION: string | null = meta("oc-console-station");

export const CONSOLE_SHELL: boolean = SHELL_PATH !== null;

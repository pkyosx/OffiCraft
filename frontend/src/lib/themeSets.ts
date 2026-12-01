// Theme sets: a named time-of-day schedule picked in one go. The built-in ones
// are the server's own go:embed'd file, read here by the mock API; custom ones
// are the owner's, written with PUT /api/theme-sets/{id}.
import builtinSets from "../../../server/ocserverd/theme_sets.json" with { type: "json" };
import {
  MAX_THEME_NAME_LEN,
  THEME_ID_RE,
  hasInvisibleNameRune,
  runeCount,
  trimThemeName,
} from "./themeBundleCore";
import { MAX_DAY_PARTS, MIN_DAY_PARTS } from "./dayParts";
import type { ThemeScheduleEntry } from "./themeSchedule";

export interface ThemeSet {
  id: string;
  name: { zh: string; en: string };
  /** Sorted by start. `theme` is a theme id, as in display_theme_schedule. */
  dayParts: ThemeScheduleEntry[];
}

/** One row of GET /api/theme-sets: built-in (read-only) or the owner's own. */
export interface ThemeSetItem extends ThemeSet {
  builtin: boolean;
}

/** Custom sets the server keeps, the same ceiling as custom themes. */
export const MAX_CUSTOM_THEME_SETS = 100;

const START_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const byStart = (a: { start: string }, b: { start: string }) =>
  a.start < b.start ? -1 : a.start > b.start ? 1 : 0;

/** The server's refusal for a set's shape (canonicalThemeSet), word for word,
 * or null. Whether its themes exist is a table question the server answers. */
export function themeSetProblem(set: ThemeSet): string | null {
  if (!THEME_ID_RE.test(set.id)) {
    return `theme set id must match ^[a-z0-9][a-z0-9-]{1,63}$ (got ${JSON.stringify(set.id)})`;
  }
  const where = `theme set ${JSON.stringify(set.id)}`;
  for (const lang of ["zh", "en"] as const) {
    const name = set.name[lang] ?? "";
    const n = runeCount(trimThemeName(name));
    if (n < 1 || n > MAX_THEME_NAME_LEN || hasInvisibleNameRune(name)) {
      return `${where}: name.${lang} must be 1..${MAX_THEME_NAME_LEN} visible characters`;
    }
  }
  if (set.dayParts.length < MIN_DAY_PARTS || set.dayParts.length > MAX_DAY_PARTS) {
    return `${where}: day_parts must have ${MIN_DAY_PARTS} to ${MAX_DAY_PARTS} entries`;
  }
  const seen = new Set<string>();
  for (const { start, theme } of set.dayParts) {
    if (!START_RE.test(start)) {
      return `${where}: day_parts start must be HH:MM, 00:00 through 23:59: ${JSON.stringify(start)}`;
    }
    if (seen.has(start)) return `${where}: day_parts starts must be unique: ${JSON.stringify(start)} appears twice`;
    seen.add(start);
    if (theme === "") return `${where}: day_parts theme must not be empty`;
  }
  return null;
}

/** The set as the server stores it: names trimmed, day parts sorted. */
export function canonicalThemeSet(set: ThemeSet): ThemeSet {
  return {
    id: set.id,
    name: { zh: trimThemeName(set.name.zh), en: trimThemeName(set.name.en) },
    dayParts: set.dayParts.map(({ start, theme }) => ({ start, theme })).sort(byStart),
  };
}

function fromWire(raw: { id: string; name: { zh: string; en: string }; day_parts: ThemeScheduleEntry[] }): ThemeSet {
  return { id: raw.id, name: raw.name, dayParts: raw.day_parts };
}

export const BUILTIN_THEME_SETS: readonly ThemeSet[] = builtinSets.map((raw) => canonicalThemeSet(fromWire(raw)));

/** The sets every theme of which exists. */
export function availableThemeSets<S extends ThemeSet>(
  sets: readonly S[],
  themeExists: (id: string) => boolean
): S[] {
  return sets.filter((s) => s.dayParts.every((p) => themeExists(p.theme)));
}

const SET_ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/** A fresh custom set id: `set-` and 8 random base36 characters, none of the
 * listed ids. Not the next free number: the list may be stale, and the PUT
 * replaces whatever set holds the id. Built-in set ids never start with `set-`. */
export function newCustomThemeSetId(existing: Iterable<string>): string {
  const taken = new Set<string>(existing);
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    const id = `set-${Array.from(bytes, (b) => SET_ID_ALPHABET[b % SET_ID_ALPHABET.length]).join("")}`;
    if (!taken.has(id)) return id;
  }
}

/** The export file: the PUT body, so importing it is that PUT. */
export function serializeThemeSet(set: ThemeSet): string {
  return JSON.stringify({ id: set.id, name: set.name, day_parts: set.dayParts }, null, 2);
}

export function themeSetFilename(set: ThemeSet): string {
  return `officraft-theme-set-${set.id}.json`;
}

/** A picked set file read as the PUT body, or null when it is not a JSON
 * object at all. Everything else is the server's to judge. */
export function parseThemeSetFile(text: string): ThemeSet | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  return {
    id: typeof d.id === "string" ? d.id : "",
    name: (d.name ?? { zh: "", en: "" }) as ThemeSet["name"],
    dayParts: (Array.isArray(d.day_parts) ? d.day_parts : []) as ThemeScheduleEntry[],
  };
}

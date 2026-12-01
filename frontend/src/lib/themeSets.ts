// Theme sets: a named time-of-day schedule picked in one go. The built-in ones
// are the server's own go:embed'd file, read here by the mock API.
import builtinSets from "../../../server/ocserverd/theme_sets.json" with { type: "json" };
import { THEME_ID_RE } from "./themeBundleCore";
import { dayPartsProblem } from "./dayParts";
import type { ThemeScheduleEntry } from "./themeSchedule";

export interface ThemeSet {
  id: string;
  name: { zh: string; en: string };
  /** Sorted by start. `theme` is a theme id, as in display_theme_schedule. */
  dayParts: ThemeScheduleEntry[];
}

const byStart = (a: { start: string }, b: { start: string }) =>
  a.start < b.start ? -1 : a.start > b.start ? 1 : 0;

const keysOf = (o: object) => Object.keys(o).sort().join(",");

/** Why one raw set (the theme_sets.json entry shape) is malformed, or null.
 * Shape and ids only: whether its themes exist is availableThemeSets'. */
export function themeSetProblem(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "not an object";
  const s = raw as Record<string, unknown>;
  if (keysOf(s) !== "day_parts,id,name") return "needs exactly id, name and day_parts";
  if (typeof s.id !== "string" || !THEME_ID_RE.test(s.id)) return "id must be lowercase letters, digits and dashes";
  const name = s.name;
  if (typeof name !== "object" || name === null || keysOf(name) !== "en,zh") return "name needs exactly zh and en";
  for (const v of Object.values(name)) {
    if (typeof v !== "string" || !v.trim()) return "name.zh and name.en must be non-empty";
  }
  if (!Array.isArray(s.day_parts)) return "day_parts must be a list";
  const rows = s.day_parts as unknown[];
  for (const r of rows) {
    if (typeof r !== "object" || r === null || keysOf(r) !== "start,theme") {
      return "each day part needs exactly start and theme";
    }
    const { start, theme } = r as Record<string, unknown>;
    if (typeof start !== "string" || typeof theme !== "string" || !THEME_ID_RE.test(theme)) {
      return "each day part's start is HH:MM and its theme is a theme id";
    }
  }
  const shape = dayPartsProblem(rows as ThemeScheduleEntry[]);
  if (shape === "count" || rows.length === 0) return "day_parts must have 2 to 6 rows";
  if (shape === "start") return "day part starts must be HH:MM, 00:00 through 23:59";
  if (shape === "duplicate") return "day part starts must be unique";
  return null;
}

/** The well-formed sets among `raw`, day parts sorted by start; a later set
 * reusing an earlier id is dropped. */
export function themeSetsFrom(raw: readonly unknown[]): ThemeSet[] {
  const out: ThemeSet[] = [];
  for (const r of raw) {
    if (themeSetProblem(r) !== null) continue;
    const s = r as { id: string; name: { zh: string; en: string }; day_parts: ThemeScheduleEntry[] };
    if (out.some((o) => o.id === s.id)) continue;
    out.push({
      id: s.id,
      name: { zh: s.name.zh.trim(), en: s.name.en.trim() },
      dayParts: s.day_parts.map(({ start, theme }) => ({ start, theme })).sort(byStart),
    });
  }
  return out;
}

export const BUILTIN_THEME_SETS: readonly ThemeSet[] = themeSetsFrom(builtinSets);

/** The sets every theme of which exists. */
export function availableThemeSets(
  sets: readonly ThemeSet[],
  themeExists: (id: string) => boolean
): ThemeSet[] {
  return sets.filter((s) => s.dayParts.every((p) => themeExists(p.theme)));
}

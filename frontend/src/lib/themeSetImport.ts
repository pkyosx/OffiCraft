// Importing a set file: which of its themes to create, reuse or create under a
// fresh id, and which id the set itself goes under. Decided in full against a
// fresh read of the station before anything is written.
import {
  MAX_CUSTOM_THEMES,
  PICKER_BUILTIN_THEMES,
  RESERVED_THEME_IDS,
  type ThemeBundle,
} from "./themeBundle";
import { importedBundle, nextCustomThemeId } from "./themeExport";
import type { ThemeListItem } from "../api/adapter";
import {
  BUILTIN_THEME_SETS,
  MAX_CUSTOM_THEME_SETS,
  canonicalThemeSet,
  newCustomThemeSetId,
  sameThemeSet,
  themeSetProblem,
  type ThemeSet,
  type ThemeSetFile,
  type ThemeSetItem,
} from "./themeSets";

export type ThemeSetImportRefusal =
  | { kind: "theme-invalid"; theme: string; reason: string }
  | { kind: "theme-reserved-id"; theme: string }
  | { kind: "theme-listed-twice"; theme: string }
  | { kind: "missing-themes"; themes: string[] }
  | { kind: "theme-limit"; adding: number }
  | { kind: "set-limit" }
  | { kind: "set-invalid"; reason: string };

export type ThemeSetImportPlan =
  | { kind: "refused"; refusal: ThemeSetImportRefusal }
  | { kind: "duplicate" }
  /** Write `create` in order, then `set`. `skippedWording`: the unrecognised
   * wording codes dropped from the themes in `create`. */
  | { kind: "write"; create: ThemeBundle[]; set: ThemeSet; skippedWording: string[] };

export interface ThemeSetImportStation {
  /** Custom themes, as GET /api/themes lists them now. */
  themes: ThemeListItem[];
  /** GET /api/theme-sets now. */
  sets: ThemeSetItem[];
  /** The station's copy of one custom theme. A failure refuses the import. */
  loadTheme: (id: string) => Promise<ThemeBundle>;
}

const BUILTIN_THEME_IDS = new Set<string>(PICKER_BUILTIN_THEMES.map((b) => b.id));

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sortedKeys((value as Record<string, unknown>)[k])])
    );
  }
  return value;
}

function sameTheme(a: ThemeBundle, b: ThemeBundle): boolean {
  const normal = (x: ThemeBundle) => {
    const r = importedBundle(x);
    return "error" in r ? null : JSON.stringify(sortedKeys(r.bundle));
  };
  const na = normal(a);
  return na !== null && na === normal(b);
}

export async function planThemeSetImport(
  file: ThemeSetFile,
  station: ThemeSetImportStation
): Promise<ThemeSetImportPlan> {
  const refused = (refusal: ThemeSetImportRefusal): ThemeSetImportPlan => ({ kind: "refused", refusal });

  const bundled = new Map<string, ThemeBundle>();
  const skipped = new Map<string, string[]>();
  for (const raw of file.themes) {
    const id = typeof (raw as { id?: unknown })?.id === "string" ? (raw as { id: string }).id : "";
    const r = importedBundle(raw);
    if ("error" in r) return refused({ kind: "theme-invalid", theme: id, reason: r.error });
    if (RESERVED_THEME_IDS.includes(r.bundle.id)) return refused({ kind: "theme-reserved-id", theme: r.bundle.id });
    if (bundled.has(r.bundle.id)) return refused({ kind: "theme-listed-twice", theme: r.bundle.id });
    bundled.set(r.bundle.id, r.bundle);
    skipped.set(r.bundle.id, r.skippedWording);
  }

  const onStation = new Set(station.themes.map((x) => x.id));
  const used = [...new Set(file.set.dayParts.map((p) => p.theme))].filter(
    (id) => typeof id === "string" && !BUILTIN_THEME_IDS.has(id)
  );
  const missing = used.filter((id) => !bundled.has(id) && !onStation.has(id));
  if (missing.length) return refused({ kind: "missing-themes", themes: missing });

  // Identical bundles have identical names, so only same-named themes need loading.
  const identicalOnStation = async (bundle: ThemeBundle, ids: string[]) => {
    for (const id of ids) {
      if (sameTheme({ ...(await station.loadTheme(id)), id: bundle.id }, bundle)) return id;
    }
    return null;
  };
  const taken = new Set([...onStation, ...bundled.keys()]);
  const remap = new Map<string, string>();
  const create: ThemeBundle[] = [];
  const skippedWording: string[] = [];
  for (const id of used) {
    const bundle = bundled.get(id);
    if (!bundle) continue;
    if (!onStation.has(id)) {
      create.push(bundle);
      skippedWording.push(...(skipped.get(id) ?? []));
      continue;
    }
    const sameName = station.themes.filter((x) => x.id !== id && x.name === bundle.name).map((x) => x.id);
    const reuse = await identicalOnStation(bundle, [id, ...sameName]);
    if (reuse === id) continue;
    if (reuse) {
      remap.set(id, reuse);
      continue;
    }
    const fresh = nextCustomThemeId(taken);
    taken.add(fresh);
    remap.set(id, fresh);
    create.push({ ...bundle, id: fresh });
    skippedWording.push(...(skipped.get(id) ?? []));
  }
  if (station.themes.length + create.length > MAX_CUSTOM_THEMES) {
    return refused({ kind: "theme-limit", adding: create.length });
  }

  const dayParts = file.set.dayParts.map((p) => ({ ...p, theme: remap.get(p.theme) ?? p.theme }));
  const incoming = { ...file.set, dayParts };
  if (!themeSetProblem(incoming) && station.sets.some((s) => sameThemeSet({ ...s, id: incoming.id }, incoming))) {
    return { kind: "duplicate" };
  }

  const setIds = [...station.sets.map((s) => s.id), ...BUILTIN_THEME_SETS.map((s) => s.id)];
  const id = setIds.includes(file.set.id) ? newCustomThemeSetId(setIds) : file.set.id;
  if (station.sets.filter((s) => !s.builtin).length >= MAX_CUSTOM_THEME_SETS) return refused({ kind: "set-limit" });
  const set = { ...incoming, id };
  const problem = themeSetProblem(set);
  if (problem) return refused({ kind: "set-invalid", reason: problem });
  return { kind: "write", create, set: canonicalThemeSet(set), skippedWording: [...new Set(skippedWording)] };
}

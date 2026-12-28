import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n";
import {
  PICKER_BUILTIN_THEMES,
  isBundledBuiltinTheme,
  isValidBackgroundValue,
  type ThemeBundle,
} from "../lib/themeBundle";
import {
  DEFAULT_THEME_SET,
  MAX_SCHEDULE_ENTRIES,
  MIN_SCHEDULE_ENTRIES,
  themeScheduleProblem,
  type ThemeScheduleEntry,
} from "../lib/themeSchedule";
import { ThemeSetGoneError, newCustomThemeSetId, type ThemeSetItem } from "../lib/themeSets";
import { serverMessageOf } from "../api/errors";
import { BG_MOTIONS, type BgMotion } from "../lib/stillCanvas";
import { useEscapeLayer } from "../lib/useEscapeLayer";
import { ChevronDownIcon, ChevronRightIcon, CloseIcon, TrashIcon } from "./icons";
import { ConfirmModal } from "./ConfirmModal";
import officeTheme from "../../../themes/office.theme.json" with { type: "json" };
import officeLightTheme from "../../../themes/office-light.theme.json" with { type: "json" };
import { TitleWithInfo } from "./InfoHint";
import "./confirm-modal.css";
import "./settings.css";
import "./theme-settings.css";

const draftOf = (schedule: ThemeScheduleEntry[]) => (schedule.length ? schedule : null);

function useThemeScheduleDraft() {
  const { themeSchedule } = useI18n();
  // null = the switch is off. A draft with rows is on but maybe unsaved; the
  // server only accepts it once there are 2..6 rows, so turning on saves nothing.
  const [draft, setDraft] = useState<ThemeScheduleEntry[] | null>(() => draftOf(themeSchedule));
  const savedKey = JSON.stringify(themeSchedule);
  const prevSavedKey = useRef(savedKey);
  useEffect(() => {
    const prev = prevSavedKey.current;
    prevSavedKey.current = savedKey;
    // A schedule saved elsewhere replaces the rows only while they are
    // unedited; the owner's own save adopts its result in `save`.
    setDraft((d) => (JSON.stringify(d ?? []) === prev ? draftOf(themeSchedule) : d));
  }, [savedKey]);
  return { draft, setDraft };
}

export interface ThemeSwatch {
  bg?: string;
  card?: string;
  text?: string;
  accent?: string;
  image?: string;
}

function swatchOfColors(colors: Record<string, string>): ThemeSwatch {
  return {
    bg: colors["--color-bg"],
    card: colors["--color-card"],
    text: colors["--color-text"],
    accent: colors["--color-accent"],
  };
}

const BUILTIN_SWATCHES: Record<string, ThemeSwatch> = {
  office: swatchOfColors(officeTheme.colors),
  "office-light": swatchOfColors(officeLightTheme.colors),
};

// A custom theme paints over the office base, so whatever it leaves out is office's.
function swatchOfBundle(bundle: ThemeBundle): ThemeSwatch {
  const own = swatchOfColors(bundle.colors);
  const canvas = bundle.backgrounds?.canvas;
  return {
    bg: own.bg ?? BUILTIN_SWATCHES.office.bg,
    card: own.card ?? BUILTIN_SWATCHES.office.card,
    text: own.text ?? BUILTIN_SWATCHES.office.text,
    accent: own.accent ?? BUILTIN_SWATCHES.office.accent,
    image: canvas && isValidBackgroundValue(canvas) ? canvas : undefined,
  };
}

/** Thumbnail colours per theme id. theme.css built-ins are known up front; a
 * custom or bundled built-in theme is loaded once per mount when one of `wanted`
 * names it, and a failed load stays a blank placeholder rather than being
 * retried. */
export function useThemeSwatches(wanted: string[]) {
  const { themeList, loadTheme, activeThemeBundle } = useI18n();
  const [loaded, setLoaded] = useState<Record<string, ThemeSwatch | null>>({});
  const inFlight = useRef(new Set<string>());
  // A save during a fetch already holds the newer bundle; the late reply must not win.
  const remembered = useRef(new Set<string>());
  const loadRef = useRef(loadTheme);
  loadRef.current = loadTheme;
  const activeRef = useRef(activeThemeBundle);
  activeRef.current = activeThemeBundle;

  const customIds = new Set(themeList.map((b) => b.id));
  const missing = [...new Set(wanted)].filter(
    (id) =>
      (customIds.has(id) || isBundledBuiltinTheme(id)) && !(id in loaded) && !inFlight.current.has(id)
  );
  const missingKey = missing.join("\n");

  useEffect(() => {
    for (const id of missing) {
      const active = activeRef.current;
      if (active && active.id === id) {
        setLoaded((m) => ({ ...m, [id]: swatchOfBundle(active) }));
        continue;
      }
      inFlight.current.add(id);
      loadRef
        .current(id)
        .then(
          (b) => {
            if (remembered.current.has(id)) return;
            setLoaded((m) => ({ ...m, [id]: swatchOfBundle(b) }));
          },
          (e) => {
            console.warn("theme thumbnail: load failed", id, e);
            setLoaded((m) => ({ ...m, [id]: null }));
          }
        )
        .finally(() => inFlight.current.delete(id));
    }
  }, [missingKey]);

  return {
    swatchOf: (id: string): ThemeSwatch | null =>
      BUILTIN_SWATCHES[id] ?? loaded[id] ?? null,
    remember: (bundle: ThemeBundle) => {
      remembered.current.add(bundle.id);
      setLoaded((m) => ({ ...m, [bundle.id]: swatchOfBundle(bundle) }));
    },
  };
}

type SwatchOf = ReturnType<typeof useThemeSwatches>["swatchOf"];

export function ThemeThumb({ swatch }: { swatch: ThemeSwatch | null }) {
  if (!swatch) {
    return <span className="ts-thumb ts-thumb--blank" aria-hidden="true" data-testid="ts-thumb" />;
  }
  return (
    <span
      className="ts-thumb"
      aria-hidden="true"
      data-testid="ts-thumb"
      style={{
        backgroundColor: swatch.bg,
        backgroundImage: swatch.image ? `url("${swatch.image}")` : undefined,
      }}
    >
      <span className="ts-thumb__card" style={{ backgroundColor: swatch.card }}>
        <span className="ts-thumb__line" style={{ backgroundColor: swatch.text }} />
        <span className="ts-thumb__line ts-thumb__line--short" style={{ backgroundColor: swatch.accent }} />
      </span>
    </span>
  );
}

function useThemeNames() {
  const { t, themeList } = useI18n();
  const builtinOf = (id: string) => PICKER_BUILTIN_THEMES.find((b) => b.id === id);
  return {
    full: (id: string) => {
      const b = builtinOf(id);
      return b ? t.themeIdentity[b.nameKey] : (themeList.find((x) => x.id === id)?.name ?? id);
    },
    short: (id: string) => {
      const b = builtinOf(id);
      return b ? t.themeIdentity[b.shortKey] : (themeList.find((x) => x.id === id)?.name ?? id);
    },
  };
}

/** 偏好設定's row: the theme on screen (thumbnail and name, tagged when the
 * schedule or a seasonal theme put it there), opening 主題設定. */
export function ThemeEntryRow({ onOpen }: { onOpen: () => void }) {
  const { t, msg, theme, scheduledTheme, seasonalThemeName, shownTheme, shownThemeBundle } =
    useI18n();
  const names = useThemeNames();
  const name = seasonalThemeName ?? names.full(scheduledTheme ?? theme);
  const tag = seasonalThemeName
    ? t.profile.themeEntrySeasonal
    : scheduledTheme
      ? t.profile.themeEntryScheduled
      : null;
  const swatch = shownThemeBundle
    ? swatchOfBundle(shownThemeBundle)
    : (BUILTIN_SWATCHES[shownTheme] ?? null);
  return (
    <button
      type="button"
      className="ts-entry"
      aria-label={msg.themeEntryLabel(name, tag)}
      data-testid="theme-entry"
      onClick={onOpen}
    >
      <ThemeThumb swatch={swatch} />
      <span className="ts-entry__text">
        <span className="ts-entry__name" data-testid="theme-entry-name">
          {name}
        </span>
        {tag && (
          <span className="ts-entry__tag" data-testid="theme-entry-tag">
            {tag}
          </span>
        )}
      </span>
      <ChevronRightIcon size={15} className="ts-entry__chevron" />
    </button>
  );
}

const CUSTOM_SET = "";

interface SaveMenuItem {
  key: string;
  label: string;
  /** Shown in place of `label`, which stays the item's name and tooltip. */
  content?: ReactNode;
  disabled?: boolean;
  onSelect: () => void;
}

/** 儲存 with a ▾ beside it opening the other ways to save. The menu closes on
 * a pick, a press outside it, Esc (which puts focus back on ▾) and Tab. */
function SaveSplitButton({
  disabled,
  onSave,
  items,
}: {
  disabled: boolean;
  onSave: () => void;
  items: SaveMenuItem[];
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const toggleId = useId();
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) toggleRef.current?.focus();
  };
  useEscapeLayer(() => close(true), rootRef, open);
  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const list = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      list[(at + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      (e.key === "Home" ? list[0] : list[list.length - 1])?.focus();
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };
  return (
    <div ref={rootRef} className="ts-save-split">
      <button type="button" className="doc-btn doc-btn--accent ts-save-split__main" disabled={disabled} onClick={onSave}>
        {t.settings.themeScheduleSave}
      </button>
      <button
        ref={toggleRef}
        id={toggleId}
        type="button"
        className="doc-btn doc-btn--accent ts-save-split__toggle"
        aria-label={t.settings.themeScheduleSaveMore}
        data-hint={t.settings.themeScheduleSaveMore}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        <ChevronDownIcon size={14} />
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-labelledby={toggleId}
          className="ts-save-menu"
          data-testid="theme-save-menu"
          onKeyDown={onKeyDown}
        >
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              className="ts-save-menu__item"
              aria-label={item.content ? item.label : undefined}
              data-hint={item.content ? item.label : undefined}
              disabled={item.disabled}
              onClick={() => {
                close(false);
                item.onSelect();
              }}
            >
              {item.content ?? item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** One name for a theme set, used for both languages. Save-as and rename. */
export function ThemeSetNameModal({
  title,
  initial,
  confirmLabel,
  busy,
  error,
  testId,
  onCancel,
  onConfirm,
}: {
  title: string;
  initial: string;
  confirmLabel: string;
  busy: boolean;
  error: string;
  testId: string;
  onCancel: () => void;
  onConfirm: (name: string) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(initial);
  const inputId = useId();
  const submit = () => {
    if (name.trim() && !busy) onConfirm(name.trim());
  };
  return (
    <ConfirmModal
      title={title}
      testId={testId}
      confirmTestId={`${testId}-btn`}
      confirmDisabled={!name.trim()}
      body={
        <div className="ts-set-name">
          <label className="ts-set-name__label" htmlFor={inputId}>
            {t.settings.themeSetName}
          </label>
          <input
            id={inputId}
            className="ts-input ts-set-name__input"
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
            }}
          />
        </div>
      }
      error={error}
      busy={busy}
      cancelLabel={t.settings.cancel}
      confirmLabel={confirmLabel}
      onCancel={onCancel}
      onConfirm={submit}
    />
  );
}

/** The custom set 更新套組 would write the rows over: the followed one, once
 * the rows differ from the saved schedule. */
function useUpdatableSet(rows: readonly ThemeScheduleEntry[] | null): ThemeSetItem | null {
  const { themeSchedule, themeSet, themeSets } = useI18n();
  if (!rows || JSON.stringify(rows) === JSON.stringify(themeSchedule)) return null;
  const followed = themeSets?.find((set) => set.id === themeSet);
  return followed && !followed.builtin ? followed : null;
}

/** 套組 over the schedule rows: the set the server says the schedule follows,
 * or 自訂 for the owner's own schedule and for rows edited but not saved;
 * blank until the set list has been read. Picking a set has the server
 * replace the schedule with its day parts. */
function ThemeSetSelect({
  rows,
  disabled,
  onPick,
}: {
  rows: readonly ThemeScheduleEntry[];
  disabled: boolean;
  onPick: (id: string) => void;
}) {
  const { t, language, themeSchedule, themeSet, themeList, themeSets, themeSetsFailed, refreshThemeSets } =
    useI18n();
  const themeIds = themeList.map((b) => b.id).join(",");
  useEffect(() => refreshThemeSets(), [themeIds, refreshThemeSets]);
  const sets = themeSets ?? [];
  const edited = JSON.stringify(rows) !== JSON.stringify(themeSchedule);
  const followed = sets.find((set) => set.id === themeSet);
  const current = !edited && followed ? themeSet : CUSTOM_SET;
  return (
    <>
      <div className="param-row ts-set-row">
        <div className="param-row__body">
          <span className="param-row__name">{t.settings.themeScheduleSet}</span>
        </div>
        <select
          className="param-select ts-set-select"
          aria-label={t.settings.themeScheduleSet}
          value={current}
          disabled={disabled || themeSets === null}
          onChange={(e) => {
            if (e.target.value !== CUSTOM_SET) onPick(e.target.value);
          }}
        >
          {sets.map((set) => (
            <option key={set.id} value={set.id}>
              {set.name[language]}
            </option>
          ))}
          {current === CUSTOM_SET && (
            <option value={CUSTOM_SET}>{themeSets === null ? "" : t.settings.themeScheduleSetCustom}</option>
          )}
        </select>
      </div>
      {themeSetsFailed && <div className="set-error ts-set-error">{t.settings.themeSetsLoadFailed}</div>}
    </>
  );
}

function ThemeOptions() {
  const { t, themeList } = useI18n();
  return (
    <>
      {PICKER_BUILTIN_THEMES.map((b) => (
        <option key={b.id} value={b.id}>
          {t.themeIdentity[b.nameKey]}
        </option>
      ))}
      {themeList.map((b) => (
        <option key={b.id} value={b.id}>
          {b.name}
        </option>
      ))}
    </>
  );
}

function ThemeAppearance({
  draft,
  setDraft,
  swatchOf,
}: ReturnType<typeof useThemeScheduleDraft> & { swatchOf: SwatchOf }) {
  const {
    t,
    msg,
    language,
    theme,
    setTheme,
    themeSchedule,
    setThemeSchedule,
    applyThemeSet,
    themeSets,
    readThemeSets,
    saveThemeSet,
    seasonalTheme,
    setSeasonalTheme,
    bgMotion,
    setBgMotion,
  } = useI18n();
  const bgMotionLabel: Record<BgMotion, string> = {
    auto: t.settings.themeBgMotionAuto,
    play: t.settings.themeBgMotionPlay,
    still: t.settings.themeBgMotionStill,
  };
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"" | "start" | "duplicate" | "failed" | "gone">("");
  const updatable = useUpdatableSet(draft);

  const save = async (write: () => Promise<ThemeScheduleEntry[]>) => {
    setBusy(true);
    setStatus("");
    try {
      setDraft(draftOf(await write()));
    } catch (e) {
      console.warn("theme schedule: save failed", e);
      setStatus(e instanceof ThemeSetGoneError ? "gone" : "failed");
    } finally {
      setBusy(false);
    }
  };

  const rowsProblem = (next: ThemeScheduleEntry[]) => {
    const problem = themeScheduleProblem(next);
    if (problem === "start" || problem === "duplicate") {
      setStatus(problem);
      return true;
    }
    return false;
  };

  const saveRows = (next: ThemeScheduleEntry[]) => {
    if (!rowsProblem(next)) void save(() => setThemeSchedule(next));
  };

  const [naming, setNaming] = useState(false);
  const [namingError, setNamingError] = useState("");

  const saveAsSet = async (name: string) => {
    if (!draft) return;
    setBusy(true);
    setNamingError("");
    let id: string;
    try {
      id = newCustomThemeSetId((await readThemeSets()).map((s) => s.id));
      await saveThemeSet({ id, name: { zh: name, en: name }, dayParts: draft });
    } catch (e) {
      setNamingError(serverMessageOf(e) || t.settings.themeScheduleSaveFailed);
      setBusy(false);
      return;
    }
    setNaming(false);
    await save(() => applyThemeSet(id));
  };

  const updateSet = (set: ThemeSetItem) => {
    if (!draft || rowsProblem(draft)) return;
    void save(async () => (await saveThemeSet({ ...set, dayParts: draft }, "replace")).dayParts);
  };

  const toggleSchedule = () => {
    setStatus("");
    if (draft === null) {
      void save(() => applyThemeSet(DEFAULT_THEME_SET));
    } else if (themeSchedule.length) {
      saveRows([]);
    } else {
      setDraft(null);
    }
  };

  const editRow = (i: number, patch: Partial<ThemeScheduleEntry>) => {
    setStatus("");
    setDraft((rows) => rows && rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  };

  return (
    <>
      <div className="param-row">
        <div className="param-row__body">
          <span className="param-row__name">{t.settings.themeSchedule}</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={draft !== null}
          aria-label={t.settings.themeSchedule}
          className={`set-toggle${draft !== null ? " set-toggle--on" : ""}`}
          disabled={busy}
          onClick={toggleSchedule}
        >
          <span className="set-toggle__knob" />
        </button>
      </div>
      {!draft && status === "failed" && (
        <div className="set-error">{t.settings.themeScheduleSaveFailed}</div>
      )}

      {draft && (
        <ThemeSetSelect rows={draft} disabled={busy} onPick={(id) => void save(() => applyThemeSet(id))} />
      )}
      {naming && (
        <ThemeSetNameModal
          testId="theme-set-save-as"
          title={t.settings.themeSetSaveAs}
          initial=""
          confirmLabel={t.settings.themeSetSaveAs}
          busy={busy}
          error={namingError}
          onCancel={() => setNaming(false)}
          onConfirm={(name) => void saveAsSet(name)}
        />
      )}

      {draft ? (
        <div className="param-row param-row--stacked ts-schedule" data-testid="theme-schedule">
          <div className="ts-list">
            {draft.map((row, i) => (
              <div key={i} className="ts-row ts-schedule-row">
                <input
                  type="time"
                  className="ts-input ts-schedule-start"
                  aria-label={`${t.settings.themeScheduleStart} ${i + 1}`}
                  value={row.start}
                  onChange={(e) => editRow(i, { start: e.target.value })}
                />
                <ThemeThumb swatch={swatchOf(row.theme)} />
                <select
                  className="ts-input"
                  aria-label={`${t.settings.themeScheduleTheme} ${i + 1}`}
                  value={row.theme}
                  onChange={(e) => editRow(i, { theme: e.target.value })}
                >
                  <ThemeOptions />
                </select>
                <button
                  type="button"
                  className="ts-icon-btn ts-icon-btn--danger"
                  aria-label={`${t.settings.themeScheduleRemove} ${i + 1}`}
                  data-hint={t.settings.themeScheduleRemove}
                  disabled={draft.length <= MIN_SCHEDULE_ENTRIES}
                  onClick={() => {
                    setStatus("");
                    setDraft(draft.filter((_, j) => j !== i));
                  }}
                >
                  <TrashIcon size={15} />
                </button>
              </div>
            ))}
          </div>
          <div className="ts-toolbar ts-schedule-actions">
            <button
              type="button"
              className="doc-btn"
              disabled={draft.length >= MAX_SCHEDULE_ENTRIES}
              onClick={() => {
                setStatus("");
                setDraft([...draft, { start: "", theme: "office" }]);
              }}
            >
              {t.settings.themeScheduleAdd}
            </button>
            <SaveSplitButton
              disabled={busy}
              onSave={() => saveRows(draft)}
              items={[
                { key: "rows", label: t.settings.themeScheduleSaveRows, onSelect: () => saveRows(draft) },
                ...(updatable
                  ? [
                      {
                        key: "update",
                        label: msg.themeSetUpdateNamed(updatable.name[language]),
                        content: (
                          <span className="ts-save-menu__named">
                            {t.settings.themeSetUpdateNamedLead}
                            <span className="ts-save-menu__name">{updatable.name[language]}</span>
                            {t.settings.themeSetUpdateNamedTail}
                          </span>
                        ),
                        onSelect: () => updateSet(updatable),
                      },
                    ]
                  : []),
                {
                  key: "save-as",
                  label: t.settings.themeSetSaveAsNew,
                  disabled: themeSets === null,
                  onSelect: () => {
                    setStatus("");
                    setNamingError("");
                    if (!rowsProblem(draft)) setNaming(true);
                  },
                },
              ]}
            />
          </div>
          {status === "start" && <div className="set-error">{t.settings.themeScheduleErrorStart}</div>}
          {status === "duplicate" && (
            <div className="set-error">{t.settings.themeScheduleErrorDuplicate}</div>
          )}
          {status === "failed" && <div className="set-error">{t.settings.themeScheduleSaveFailed}</div>}
          {status === "gone" && <div className="set-error">{t.settings.themeSetGone}</div>}
        </div>
      ) : (
        <div className="param-row ts-pick-row">
          <div className="param-row__body">
            <span className="param-row__name">{t.settings.themePick}</span>
          </div>
          <ThemeThumb swatch={swatchOf(theme)} />
          {/* Built-ins are written out first and each option is the theme's own
           * name only, so no pack name can pass itself off as a built-in or
           * move ahead of one. */}
          <select
            className="ts-input ts-theme-select"
            aria-label={t.settings.themePick}
            value={theme}
            onChange={(e) => setTheme(e.target.value)}
          >
            <ThemeOptions />
          </select>
        </div>
      )}

      <div className="param-row">
        <div className="param-row__body">
          <span className="param-row__name">
            <TitleWithInfo title={t.settings.themeBgMotion} hint={t.settings.themeBgMotionSub} />
          </span>
        </div>
        <select
          className="param-select"
          aria-label={t.settings.themeBgMotion}
          value={bgMotion}
          onChange={(e) => setBgMotion(e.target.value as BgMotion)}
        >
          {BG_MOTIONS.map((m) => (
            <option key={m} value={m}>
              {bgMotionLabel[m]}
            </option>
          ))}
        </select>
      </div>

      <div className="param-row">
        <div className="param-row__body">
          <span className="param-row__name">{t.profile.seasonalTheme}</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={seasonalTheme}
          aria-label={t.profile.seasonalTheme}
          className={`set-toggle${seasonalTheme ? " set-toggle--on" : ""}`}
          onClick={() => setSeasonalTheme(!seasonalTheme)}
        >
          <span className="set-toggle__knob" />
        </button>
      </div>
    </>
  );
}

export type ThemeScheduleDraft = ReturnType<typeof useThemeScheduleDraft>;
export { useThemeScheduleDraft };

/** The 外觀 block — a single theme or a time-of-day schedule, the seasonal
 * switch, and 恢復預設 in its header. Shown on 設定 › 主題 and inside the
 * 主題設定 dialog (偏好設定), untitled there since the dialog names it. The
 * page passes `schedule` so unsaved rows outlive a re-render of the block. */
export function ThemeAppearancePanel({
  schedule: hosted,
  titled = true,
}: {
  schedule?: ThemeScheduleDraft;
  titled?: boolean;
}) {
  const titleId = useId();
  const { t, theme, restoreDefaultAppearance, refreshThemeList } = useI18n();
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState("");
  const own = useThemeScheduleDraft();
  const schedule = hosted ?? own;
  const swatches = useThemeSwatches(schedule.draft?.map((r) => r.theme) ?? [theme]);
  useEffect(() => refreshThemeList(), [refreshThemeList]);

  const restore = async () => {
    setRestoring(true);
    setRestoreError("");
    try {
      schedule.setDraft(draftOf(await restoreDefaultAppearance()));
      setConfirmRestore(false);
    } catch (e) {
      console.warn("theme appearance: restore default failed", e);
      setRestoreError(t.settings.themeRestoreFailed);
    } finally {
      setRestoring(false);
    }
  };

  return (
    <section
      className="param-card ts-block ts-appearance"
      aria-labelledby={titled ? titleId : undefined}
      aria-label={titled ? undefined : t.settings.themeTabAppearance}
    >
      <div className={`doc-card__head ts-block__head${titled ? "" : " ts-block__head--untitled"}`}>
        {titled && (
          <h2 className="ts-block__title" id={titleId}>
            {t.settings.themeTabAppearance}
          </h2>
        )}
        <button
          type="button"
          className="doc-btn"
          onClick={() => {
            setRestoreError("");
            setConfirmRestore(true);
          }}
        >
          {t.settings.themeRestoreDefault}
        </button>
      </div>
      <ThemeAppearance {...schedule} swatchOf={swatches.swatchOf} />
      {confirmRestore && (
        <ConfirmModal
          testId="theme-restore-confirm"
          confirmTestId="theme-restore-confirm-btn"
          body={t.settings.themeRestoreConfirm}
          error={restoreError}
          busy={restoring}
          cancelLabel={t.settings.cancel}
          confirmLabel={t.settings.themeRestoreDefault}
          onCancel={() => setConfirmRestore(false)}
          onConfirm={() => void restore()}
        />
      )}
    </section>
  );
}

/** 主題設定 as a dialog, opened from 偏好設定. Portalled to <body>. */
export function ThemeAppearanceDialog({
  onClose,
  returnFocusTo,
}: {
  onClose: () => void;
  /** Where focus goes on close when the opener itself is gone. */
  returnFocusTo?: HTMLElement | null;
}) {
  const { t } = useI18n();
  const rootRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEscapeLayer(onClose, rootRef);

  // Focus goes in and comes back (the MarkdownPreviewOverlay contract); not a trap.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    rootRef.current?.focus();
    return () => {
      const target =
        opener && opener !== document.body && opener.isConnected ? opener : returnFocusTo;
      if (target && target.isConnected) target.focus();
    };
  }, []);

  return createPortal(
    <div
      ref={rootRef}
      className="confirm-modal ts-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-testid="theme-appearance-dialog"
    >
      <div className="confirm-modal__box ts-modal__box">
        <div className="ts-modal__head">
          <h2 id={titleId} className="ts-modal__title">
            {t.settings.themeDialogTitle}
          </h2>
          <button
            type="button"
            className="ts-icon-btn"
            aria-label={t.settings.themeDialogClose}
            data-hint={t.settings.themeDialogClose}
            onClick={onClose}
          >
            <CloseIcon size={15} />
          </button>
        </div>
        <ThemeAppearancePanel titled={false} />
      </div>
    </div>,
    document.body
  );
}

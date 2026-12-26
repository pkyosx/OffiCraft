// MultiSelectFilter — the 任務頁 篩選列's multi-select dropdown (T-be18). One
// trigger pill (summary of the current selection) that opens a checkbox
// popover; the same click-outside/aria-expanded pattern as the task card's
// 狀態 / 優先權 dropdowns (TaskCard statusRef / prioRef).
//
// Selection semantics are owned by the PAGE, but the summary follows one rule:
//   · NOTHING checked     → allLabel   (the only unconstrained state)
//   · exactly one checked → that option's label
//   · otherwise           → `${noun} · N`
// so a partial status set (the default: terminals unchecked) reads as
// 「狀態 · N」 and opening the popover shows exactly WHICH ones — the owner can
// see the terminals are excluded and re-check them. (The count is deliberately
// not written out here: it is STATUS_OPTIONS minus TERMINAL in TasksPage.tsx, and
// it moves whenever a NON-terminal status is added or an existing one becomes
// terminal. This line said 「狀態 · 4」 until T-118; it was already wrong in the
// first commit this repo has, so WHEN it drifted is not knowable from here.)
// Options may carry a count
// badge (負責人 per-owner task counts, T-be18 point 3).
//
// 🔴 「EVERY OPTION CHECKED」 USED TO SHARE THE allLabel BRANCH. It does not any
// more (T-118, owner 2026-09-06 rc-33dfe1ff14cb 「有勾選的時候,就不要顯示所有
// 人…我覺得完全沒勾跟有勾的情況本來就是不同的」). The two states LOOKED the same
// and are NOT: an empty set is a standing 「no constraint」 that covers whoever
// turns up later, while a full set is a SNAPSHOT of the names that existed at
// the moment of ticking.
//
// The 請示卡 開卡人 axis is where that difference became visible, because its
// options ARRIVE LATE: 近期已回覆 is fetched only once it is selected, so a
// reader could tick every opener before that, see 「所有開卡人」, select it, and
// have the newly-loaded opener silently excluded — a person they never
// unticked, on an axis that claimed to be showing everyone. The 任務頁 axes are
// the same mechanism; 負責人 can reach it too (its options follow the server's
// counts), while 狀態 cannot, since its options are a fixed module
// constant. Reverting either line below restores that defect.
//
// `constrained` follows the same rule for the same reason: a full set IS a
// constraint, so the pill must render as active and agree with the 清除篩選
// button beside it, which keys on the page's own `anyFilter` (size > 0).

import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useEscapeLayer } from "../lib/useEscapeLayer";
import { FilterLayerContext } from "./FilterPanel";
import { ChevronDownIcon } from "./icons";

const POP_GAP = 4;
const POP_EDGE = 8;
const POP_MAX_HEIGHT = 320;

export interface MultiSelectOption {
  value: string;
  label: string;
  /** Optional trailing count badge (負責人 task counts). */
  count?: number;
}

/** A row above the options that ticks or unticks several of them at once. */
export interface MultiSelectGroup {
  value: string;
  label: string;
  members: string[];
}

interface MultiSelectFilterProps {
  /** aria-label + the "· N" summary noun (e.g. 負責人 / 類型 / 狀態). */
  noun: string;
  /** Summary shown when NOTHING is selected — the one unconstrained state.
   * A full set is a constraint and renders as such; see this file's header. */
  allLabel: string;
  options: MultiSelectOption[];
  /** Shortcut rows above the options. A group reads as checked only when every
   * member is selected; the summary names a group when the selection is
   * exactly its members. */
  groups?: MultiSelectGroup[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  /** The trigger's text where the rule in this file's header does not fit. */
  summary?: string;
  /** In a layer, line the popover up with the trigger's right edge: for a trigger at the end of a row. */
  alignEnd?: boolean;
  /** data-testid on the trigger; each option row gets `${testId}-opt-<value>`. */
  testId: string;
}

export function MultiSelectFilter({
  noun,
  allLabel,
  options,
  groups = [],
  selected,
  onChange,
  summary: givenSummary,
  alignEnd = false,
  testId,
}: MultiSelectFilterProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const inLayer = useContext(FilterLayerContext);
  const [popStyle, setPopStyle] = useState<CSSProperties | undefined>(undefined);

  // Nested inside the filter panel's layer, so Esc closes this first.
  useEscapeLayer(
    () => {
      setOpen(false);
      triggerRef.current?.focus();
    },
    ref,
    open,
  );

  // Inside the filter panel / sheet the popover is `fixed` against the
  // viewport: an absolute one would be clipped by the layer's scrolling box.
  // It opens below the trigger, or above when there is more room there.
  const place = () => {
    const trig = triggerRef.current?.getBoundingClientRect();
    const pop = popRef.current;
    if (!trig || !pop) return;
    const below = window.innerHeight - trig.bottom - POP_GAP - POP_EDGE;
    const above = trig.top - POP_GAP - POP_EDGE;
    const up = Math.min(pop.scrollHeight, POP_MAX_HEIGHT) > below && above > below;
    const left = Math.max(
      POP_EDGE,
      Math.min(
        alignEnd ? trig.right - pop.offsetWidth : trig.left,
        window.innerWidth - POP_EDGE - pop.offsetWidth,
      ),
    );
    const next: CSSProperties = {
      position: "fixed",
      left,
      right: "auto",
      top: up ? "auto" : trig.bottom + POP_GAP,
      bottom: up ? window.innerHeight - trig.top + POP_GAP : "auto",
      minWidth: trig.width,
      maxHeight: Math.min(POP_MAX_HEIGHT, up ? above : below),
    };
    setPopStyle((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
  };
  const placeRef = useRef(place);
  placeRef.current = place;
  // Every render, not only on open: a filter change re-renders the page and
  // can move the trigger (a bottom sheet grows its footer upward).
  useLayoutEffect(() => {
    if (open && inLayer) placeRef.current();
  });
  useEffect(() => {
    if (!open || !inLayer) {
      setPopStyle(undefined);
      return;
    }
    const onMove = () => placeRef.current();
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open, inLayer]);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  function toggle(value: string) {
    const next = new Set(selected);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    onChange(next);
  }

  function toggleGroup(g: MultiSelectGroup) {
    const next = new Set(selected);
    if (g.members.every((m) => next.has(m))) g.members.forEach((m) => next.delete(m));
    else g.members.forEach((m) => next.add(m));
    onChange(next);
  }

  // Summary — count only options that still exist (a stale key never inflates N).
  const present = options.filter((o) => selected.has(o.value));
  const exactGroup = groups.find(
    (g) =>
      g.members.length === present.length &&
      g.members.every((m) => selected.has(m)),
  );
  let summary: string;
  if (givenSummary !== undefined) {
    summary = givenSummary;
  } else if (present.length === 0) {
    summary = allLabel;
  } else if (exactGroup) {
    summary = exactGroup.label;
  } else if (present.length === 1) {
    summary = present[0].label;
  } else {
    summary = `${noun} · ${present.length}`;
  }
  const constrained = present.length > 0;

  return (
    <div className="tasks__ms" ref={ref}>
      <button
        ref={triggerRef}
        type="button"
        className={`tasks__filter tasks__ms-trigger${
          constrained ? " tasks__ms-trigger--active" : ""
        }`}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={noun}
        data-testid={testId}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="tasks__ms-summary">{summary}</span>
        <ChevronDownIcon
          size={13}
          className={`tasks__ms-caret${open ? " tasks__ms-caret--open" : ""}`}
        />
      </button>
      {open && (
        <div
          ref={popRef}
          className="tasks__ms-pop"
          role="group"
          aria-label={noun}
          style={popStyle}
        >
          {groups.map((g) => (
            <label
              key={g.value}
              className="tasks__ms-opt tasks__ms-opt--group"
              data-testid={`${testId}-group-${g.value}`}
            >
              <input
                type="checkbox"
                className="tasks__ms-check"
                checked={g.members.every((m) => selected.has(m))}
                onChange={() => toggleGroup(g)}
              />
              <span className="tasks__ms-opt-label">{g.label}</span>
            </label>
          ))}
          {groups.length > 0 && <div className="tasks__ms-sep" role="separator" />}
          {options.map((o) => (
            <label
              key={o.value}
              className="tasks__ms-opt"
              data-testid={`${testId}-opt-${o.value}`}
            >
              <input
                type="checkbox"
                className="tasks__ms-check"
                checked={selected.has(o.value)}
                onChange={() => toggle(o.value)}
              />
              <span className="tasks__ms-opt-label">{o.label}</span>
              {o.count !== undefined && (
                <span
                  className="tasks__ms-count"
                  data-testid={`${testId}-count-${o.value}`}
                >
                  {o.count}
                </span>
              )}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

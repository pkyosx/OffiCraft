// SegmentedChoice — a single-select row of chips in a list page's head row
// (the 任務頁's 到期 filter), the 請示頁 list labels' look and place
// (`choice-chip.css`, `list-head.css`), or with `look="tabs"` words over an
// underline (`segmented-tabs.css`). It is a radio group, not a tablist: picking
// one changes a condition or how the same content is drawn, it does not switch a
// panel. One option is in the tab order; the arrow keys, Home and End move the
// choice.

import { useRef, type KeyboardEvent } from "react";
import "./choice-chip.css";
import "./list-head.css";
import "./segmented-tabs.css";

const LOOKS = {
  chips: { group: "list-head__choices", option: "choice-chip", active: "choice-chip--active" },
  tabs: {
    group: "segmented-tabs",
    option: "segmented-tabs__option",
    active: "segmented-tabs__option--active",
  },
};

const NEXT_KEYS = new Set(["ArrowRight", "ArrowDown"]);
const PREV_KEYS = new Set(["ArrowLeft", "ArrowUp"]);

export function SegmentedChoice<V extends string>({
  label,
  options,
  value,
  onChange,
  testId,
  look = "chips",
}: {
  label: string;
  options: readonly { value: V; label: string }[];
  value: V;
  onChange: (next: V) => void;
  testId: string;
  look?: keyof typeof LOOKS;
}) {
  const cls = LOOKS[look];
  const refs = useRef(new Map<V, HTMLButtonElement>());
  const values = options.map((o) => o.value);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const at = values.indexOf(value);
    const next = NEXT_KEYS.has(e.key)
      ? values[(at + 1) % values.length]
      : PREV_KEYS.has(e.key)
        ? values[(at - 1 + values.length) % values.length]
        : e.key === "Home"
          ? values[0]
          : e.key === "End"
            ? values[values.length - 1]
            : null;
    if (next === null) return;
    e.preventDefault();
    onChange(next);
    refs.current.get(next)?.focus();
  }

  return (
    <div
      className={cls.group}
      role="radiogroup"
      aria-label={label}
      data-testid={testId}
      onKeyDown={onKeyDown}
    >
      {options.map((o) => {
        const checked = o.value === value;
        return (
          <button
            key={o.value}
            ref={(el) => {
              if (el) refs.current.set(o.value, el);
              else refs.current.delete(o.value);
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className={checked ? `${cls.option} ${cls.active}` : cls.option}
            data-testid={`${testId}-opt-${o.value}`}
            onClick={() => onChange(o.value)}
          >
            <span className="choice-chip__label">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

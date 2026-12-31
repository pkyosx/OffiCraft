// One step's bar on the task timeline, with the step's figures written in it.

import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import type { StepBar } from "../lib/stepTimeline";
import { InstantHint } from "./InstantHint";
import "./tasks.css";

/** Least room between a figure and each end of the part it is written in. */
const INSIDE_MARGIN = 4;
const BESIDE_BAR_GAP = 6;
const BETWEEN_FIGURES_GAP = 8;

export function TaskStepBar({
  bar,
  status,
  gapHint,
  gapFigure,
  workFigure,
}: {
  bar: StepBar;
  status: string;
  /** Null for a step without a gap. */
  gapHint: string | null;
  gapFigure: ReactNode;
  workFigure: ReactNode;
}) {
  const lineRef = useRef<HTMLDivElement>(null);
  const hasGap = gapHint !== null;
  const hasWorkFigure = !!workFigure;

  // Every render can move the bar or change a figure's text.
  useLayoutEffect(() => {
    if (lineRef.current) placeFigures(lineRef.current);
  });
  useLayoutEffect(() => {
    const line = lineRef.current;
    if (!line) return;
    const ro = new ResizeObserver(() => placeFigures(line));
    // The track for the page's width, the figures for a font that arrives late.
    // Not the line: placing a figure under the track changes its height.
    ro.observe(line.querySelector(".step-spans__track")!);
    for (const figure of line.querySelectorAll(".step-spans__figure")) ro.observe(figure);
    return () => ro.disconnect();
  }, [hasGap, hasWorkFigure]);

  return (
    <div className="step-spans__line" ref={lineRef} data-testid="step-span-line">
      <div
        className="step-spans__track"
        role="img"
        aria-label={status}
        data-hint={status}
        data-testid="step-span-track"
      >
        <div
          className="step-spans__bar"
          style={
            {
              "--bar-left": `${bar.leftPct}%`,
              "--bar-parts": hasGap ? 2 : 1,
              width: `${bar.widthPct}%`,
            } as CSSProperties
          }
          data-testid="step-span-bar"
        >
          {hasGap && (
            <InstantHint
              hint={gapHint}
              className="step-spans__gap"
              style={{ flexBasis: `${bar.gapSharePct}%` }}
              focusable={false}
              data-testid="step-span-gap"
            />
          )}
          <InstantHint
            hint={status}
            className="step-spans__work"
            focusable={false}
            data-testid="step-span-work"
          />
        </div>
      </div>
      {/* Beside the track, not in it: a role="img" hides the names of what it contains. */}
      <div className="step-spans__figures">
        {hasGap && (
          <span className="step-spans__figure step-spans__figure--gap">{gapFigure}</span>
        )}
        {hasWorkFigure && (
          <span className="step-spans__figure step-spans__figure--work">{workFigure}</span>
        )}
      </div>
    </div>
  );
}

type Place = "inside" | "beside" | "below";

/** Holds the line's height while the figures are measured in the bar: without
 * it a row with figures under its bar is shorter for that moment, and a page
 * scrolled to its end jumps up and stays there. */
function placeFigures(line: HTMLElement) {
  line.style.minHeight = `${line.getBoundingClientRect().height}px`;
  try {
    measureAndPlace(line);
  } finally {
    line.style.minHeight = "";
  }
}

/** Writes each figure in its part of the bar, or next to the bar when it does
 * not fit, or on a line under the track when neither side of the bar has room.
 * Measured, because whether a figure fits depends on its font and language.
 * The answer depends only on widths this function does not change, so it cannot
 * feed back into itself through the ResizeObserver. */
function measureAndPlace(line: HTMLElement) {
  const box = (selector: string) => line.querySelector(selector)?.getBoundingClientRect();
  const track = box(".step-spans__track")!;
  const bar = box(".step-spans__bar")!;
  const parts = [
    { figure: line.querySelector<HTMLElement>(".step-spans__figure--gap"), part: box(".step-spans__gap") },
    { figure: line.querySelector<HTMLElement>(".step-spans__figure--work"), part: box(".step-spans__work") },
  ].flatMap(({ figure, part }) => (figure && part ? [{ figure, part }] : []));
  const width = (el: HTMLElement) => el.getBoundingClientRect().width;
  const place = (figure: HTMLElement, where: Place, left = 0) => {
    figure.dataset.place = where;
    figure.style.left = where === "below" ? "" : `${left - track.left}px`;
  };

  for (const { figure } of parts) place(figure, "inside");
  const firstOutside = parts.findIndex(
    ({ figure, part }) => width(figure) + 2 * INSIDE_MARGIN > part.width
  );
  const inside = firstOutside === -1 ? parts : parts.slice(0, firstOutside);
  const outside = firstOutside === -1 ? [] : parts.slice(firstOutside).map(({ figure }) => figure);
  for (const { figure, part } of inside) {
    place(figure, "inside", part.left + (part.width - width(figure)) / 2);
  }
  if (outside.length === 0) return;

  for (const figure of outside) place(figure, "beside");
  const needed =
    outside.reduce((sum, figure) => sum + width(figure), 0) +
    BETWEEN_FIGURES_GAP * (outside.length - 1);
  const rightOfBar = bar.right + BESIDE_BAR_GAP;
  const leftOfBar = bar.left - BESIDE_BAR_GAP - needed;
  if (rightOfBar + needed > track.right && leftOfBar < track.left) {
    for (const figure of outside) place(figure, "below");
    return;
  }
  let left = rightOfBar + needed <= track.right ? rightOfBar : leftOfBar;
  for (const figure of outside) {
    place(figure, "beside", left);
    left += width(figure) + BETWEEN_FIGURES_GAP;
  }
}

// 稍後再看 on a waiting card: four presets, then a custom span with a live
// preview of when the card comes back.

import { useState } from "react";
import { useI18n } from "../i18n";
import { ReplyCardActionPopover } from "./ReplyCardActionPopover";
import { SnoozeActionIcon } from "./replyCardActionIcons";
import {
  SNOOZE_PRESETS,
  type SnoozeUnit,
  snoozeDraft,
  snoozeUntil,
} from "../lib/replySnooze";
import "./replies.css";

/** What a failed snooze means to the menu: `stale` closes it (the page says
 * why and refreshes), anything else keeps it open with an error line. */
export type SnoozeOutcome = "ok" | "stale" | "failed";

export function ReplySnoozeMenu({
  cardId,
  onSnooze,
  openRequested,
}: {
  cardId: string;
  onSnooze: (untilTs: number) => Promise<SnoozeOutcome>;
  /** See ReplyCardActionPopover. */
  openRequested?: boolean;
}) {
  const { t, msg } = useI18n();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState<SnoozeUnit>("hour");

  async function pick(untilTs: number, close: () => void) {
    setBusy(true);
    setFailed(false);
    try {
      const outcome = await onSnooze(untilTs);
      if (outcome === "failed") setFailed(true);
      else close();
    } finally {
      setBusy(false);
    }
  }

  const nowTs = Date.now() / 1000;
  const draft = snoozeDraft(amount, unit, nowTs);
  const unitWord = (u: SnoozeUnit) =>
    u === "hour" ? t.replies.snoozeHourMany : t.replies.snoozeDayMany;

  const body = (close: () => void) => (
    <>
      <div className="reply-snooze__presets">
        {SNOOZE_PRESETS.map((p) => (
          <button
            key={`${p.amount}${p.unit}`}
            type="button"
            className="reply-snooze__preset"
            data-testid={`snooze-preset-${p.amount}${p.unit[0]}`}
            disabled={busy}
            onClick={() => void pick(snoozeUntil(p.amount, p.unit, Date.now() / 1000), close)}
          >
            <span>{msg.replySnoozeIn(p.amount, p.unit)}</span>
            <span className="reply-snooze__when">
              {msg.taskDueDateTime(snoozeUntil(p.amount, p.unit, nowTs))}
            </span>
          </button>
        ))}
      </div>
      <form
        className="reply-snooze__custom"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.ok) {
            const fresh = snoozeDraft(amount, unit, Date.now() / 1000);
            if (fresh.ok) void pick(fresh.untilTs, close);
          }
        }}
      >
        <div className="reply-snooze__custom-row">
          {t.replies.snoozeInLead && <span>{t.replies.snoozeInLead}</span>}
          <input
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            className="reply-snooze__amount"
            aria-label={t.replies.snoozeAmountLabel}
            data-testid="snooze-amount"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
          <select
            className="reply-snooze__unit"
            aria-label={t.replies.snoozeUnitLabel}
            data-testid="snooze-unit"
            value={unit}
            onChange={(e) => setUnit(e.target.value as SnoozeUnit)}
          >
            <option value="hour">{unitWord("hour")}</option>
            <option value="day">{unitWord("day")}</option>
          </select>
          <button
            type="submit"
            className="reply-snooze__apply"
            data-testid="snooze-custom-apply"
            disabled={busy || !draft.ok}
          >
            {t.replies.snoozeApply}
          </button>
        </div>
        <div
          className={`reply-snooze__preview${
            !draft.ok && draft.reason !== "empty" ? " reply-snooze__preview--bad" : ""
          }`}
          data-testid="snooze-preview"
          aria-live="polite"
        >
          {draft.ok
            ? msg.replySnoozeBack(draft.untilTs)
            : draft.reason === "tooFar"
              ? t.replies.snoozeTooFar
              : draft.reason === "invalid"
                ? t.replies.snoozeInvalid
                : " "}
        </div>
      </form>
      {failed && (
        <div className="reply-snooze__error" role="alert" data-testid="snooze-error">
          {t.replies.snoozeError}
        </div>
      )}
    </>
  );

  return (
    <ReplyCardActionPopover
      name="snooze"
      cardId={cardId}
      label={t.replies.snooze}
      icon={<SnoozeActionIcon size={14} />}
      openRequested={openRequested}
      onClose={() => setFailed(false)}
    >
      {body}
    </ReplyCardActionPopover>
  );
}

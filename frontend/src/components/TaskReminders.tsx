import { useEffect, useMemo, useRef, useState } from "react";
import { useRemindersContext } from "../hooks/useReminders";
import { useI18n } from "../i18n";
import { useEscapeLayer } from "../lib/useEscapeLayer";
import { AlarmIcon } from "./icons";
import { ReminderList } from "./ReminderList";
import "./card-head.css";
import "./chrome.css";
import "./reminders.css";

/** The task card's alarm button with its count, opening the task's reminders. */
export function TaskReminders({ taskId }: { taskId: string }) {
  const { t, msg } = useI18n();
  const page = useRemindersContext();
  // The page asks for all its cards' reminders in one request.
  const source = useMemo(
    () => page && { ...page, reminders: page.reminders?.filter((r) => r.taskId === taskId) ?? null },
    [page, taskId],
  );
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEscapeLayer(() => setOpen(false), ref, open);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  if (!source || source.reminders === null) return null;
  const count = source.reminders.length;
  const label = t.reminders.openTaskLabel;
  return (
    <div className="reminders-anchor" ref={ref}>
      <button
        type="button"
        className="card-head__icon-btn reminders-anchor__btn"
        data-hint={label}
        aria-label={count > 0 ? msg.remindersCounted(label, count) : label}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="task-reminders"
        onClick={() => setOpen((v) => !v)}
      >
        <AlarmIcon size={15} />
        {count > 0 && <span className="nav-tab__badge">{count > 99 ? "99+" : count}</span>}
      </button>
      {open && (
        <div className="reminders reminders--pop" role="dialog" aria-label={t.reminders.title}>
          <ReminderList target={{ taskId }} source={source} onClose={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}

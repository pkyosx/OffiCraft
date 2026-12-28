import { useRef } from "react";
import type { UseReminders } from "../hooks/useReminders";
import { useI18n } from "../i18n";
import { useEscapeLayer } from "../lib/useEscapeLayer";
import { ReminderList } from "./ReminderList";
import "./reminders.css";

/** One member's reminders, over the right side of the chat room. */
export function RemindersPanel({
  memberId,
  showTask,
  source,
  onClose,
}: {
  memberId: string;
  showTask: boolean;
  source: UseReminders;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  useEscapeLayer(onClose, ref);
  return (
    <div ref={ref} className="reminders reminders--panel" role="dialog" aria-label={t.reminders.title}>
      <ReminderList target={{ memberId }} showTask={showTask} source={source} onClose={onClose} />
    </div>
  );
}

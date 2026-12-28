// The reminders of one member or one task, with the form that adds or edits one
// in place. The chat panel and the task card show the same list, drawn like the
// scheduled messages (ScheduledMessagesCard).

import { useRef, useState } from "react";
import type { ReminderView } from "../types";
import type { UseReminders } from "../hooks/useReminders";
import { useI18n } from "../i18n";
import { useNowSeconds } from "../hooks/useNowSeconds";
import { dueRemaining, dueTsFromInputs, toDateInputValue } from "../lib/dueDate";
import { formatAbsolute } from "../lib/dateFormat";
import { navigateHash } from "../lib/hashRoute";
import { openNativePicker } from "../lib/nativePicker";
import { ClampedText } from "./ClampedText";
import { ConfirmModal } from "./ConfirmModal";
import { TaskIdChip } from "./TaskChips";
import { AlarmIcon, CalendarIcon, CloseIcon, PencilIcon, TrashIcon } from "./icons";
import "./member-detail.css";
import "./replies.css";
import "./reminders.css";

const MINUTE_S = 60;
const HOUR_S = 3600;
const BODY_MAX_LEN = 4000;
const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTES = Array.from({ length: 60 }, (_, i) => i);
const pad2 = (n: number) => String(n).padStart(2, "0");

export type ReminderTarget = { memberId: string } | { taskId: string };

export function clockText(ts: number): string {
  const d = new Date(ts * 1000);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** The next full hour at least half an hour away. */
export function defaultReminderTs(nowTs: number): number {
  const d = new Date((nowTs + HOUR_S / 2) * 1000);
  if (d.getMinutes() > 0 || d.getSeconds() > 0 || d.getMilliseconds() > 0) d.setHours(d.getHours() + 1, 0, 0, 0);
  return Math.floor(d.getTime() / 1000);
}

/** "5h", "2d": days are calendar days, as on the due date. */
function leftShort(remindTs: number, nowTs: number): string {
  const { amount, unit } = dueRemaining(remindTs, nowTs);
  return `${amount}${unit[0]}`;
}

/** What is open for editing: a reminder's id, or the form of a new one. */
const NEW = "new";

export function ReminderList({
  target,
  showTask = false,
  source,
  onClose,
}: {
  target: ReminderTarget;
  /** Say which task a task's reminder belongs to. */
  showTask?: boolean;
  source: UseReminders;
  onClose: () => void;
}) {
  const { t, msg } = useI18n();
  const now = Date.now() / 1000;
  const nowTs = useNowSeconds((Math.floor(now / MINUTE_S) + 1) * MINUTE_S);
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ReminderView | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const rows = source.reminders;

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await source.remove(deleting.id);
      setDeleting(null);
    } catch (e) {
      console.warn("ReminderList: delete failed", e);
      setDeleteError(t.reminders.deleteError);
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <>
      <div className="reminders__head">
        <span className="reminders__title">{t.reminders.title}</span>
        <button
          type="button"
          className="reminders__close"
          aria-label={t.reminders.close}
          data-hint={t.reminders.close}
          onClick={onClose}
        >
          <CloseIcon size={16} />
        </button>
      </div>
      <div className="reminders__body mp-schedmsg__body">
        {rows !== null && rows.length === 0 && editing !== NEW && (
          <div className="mp-schedmsg__empty">{t.reminders.empty}</div>
        )}
        {rows?.map((r) =>
          editing === r.id ? (
            <ReminderForm
              key={r.id}
              reminder={r}
              nowTs={nowTs}
              onSave={(body, remindTs) => source.update(r.id, { body, remindTs })}
              onDone={() => setEditing(null)}
            />
          ) : (
            <div key={r.id} className="mp-schedmsg__row" data-testid="reminder-row">
              <div className="mp-schedmsg__rowhead">
                <span className="mp-schedmsg__label">{formatAbsolute(r.remindTs, nowTs)}</span>
                <span
                  className="reply-card__waited-pill"
                  role="img"
                  aria-label={msg.reminderLeft(r.remindTs, nowTs)}
                  data-hint={msg.reminderLeft(r.remindTs, nowTs)}
                  data-testid="reminder-left"
                >
                  <AlarmIcon size={12} />
                  <span>{leftShort(r.remindTs, nowTs)}</span>
                </span>
                <span className="mp-schedmsg__spacer" />
                <button
                  type="button"
                  className="mp-schedmsg__rowbtn"
                  aria-label={t.reminders.edit}
                  data-hint={t.reminders.edit}
                  onClick={() => setEditing(r.id)}
                >
                  <PencilIcon size={15} />
                </button>
                <button
                  type="button"
                  className="mp-schedmsg__rowbtn mp-schedmsg__delete"
                  aria-label={t.reminders.delete}
                  data-hint={t.reminders.delete}
                  onClick={() => {
                    setDeleteError(null);
                    setDeleting(r);
                  }}
                >
                  <TrashIcon size={15} />
                </button>
              </div>
              {showTask && r.taskId !== null && (
                <div className="reminders__task">
                  <TaskIdChip
                    taskNo={r.taskId}
                    label={t.replies.openTask}
                    onOpen={() => navigateHash({ page: "tasks", taskId: r.taskId! })}
                  />
                  <span className="reminders__task-title" data-hint={r.taskTitle ?? undefined}>
                    {r.taskTitle}
                  </span>
                </div>
              )}
              <ClampedText className="mp-schedmsg__text" text={r.body} lines={4} testId="reminder-text" />
            </div>
          ),
        )}
        {editing === NEW ? (
          <ReminderForm
            nowTs={nowTs}
            onSave={(body, remindTs) => source.create({ ...target, body, remindTs })}
            onDone={() => setEditing(null)}
          />
        ) : (
          <button type="button" className="mp-schedmsg__add" onClick={() => setEditing(NEW)}>
            + {t.reminders.add}
          </button>
        )}
      </div>
      {deleting && (
        <ConfirmModal
          body={t.reminders.deleteConfirm}
          error={deleteError}
          cancelLabel={t.common.cancel}
          confirmLabel={t.reminders.delete}
          danger
          busy={deleteBusy}
          onCancel={() => setDeleting(null)}
          onConfirm={() => void confirmDelete()}
          testId="reminder-delete-confirm"
        />
      )}
    </>
  );
}

function ReminderForm({
  reminder,
  nowTs,
  onSave,
  onDone,
}: {
  reminder?: ReminderView;
  nowTs: number;
  onSave: (body: string, remindTs: number) => Promise<void>;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const [initialTs] = useState(() => reminder?.remindTs ?? defaultReminderTs(nowTs));
  const initialClock = new Date(initialTs * 1000);
  const [body, setBody] = useState(reminder?.body ?? "");
  const [date, setDate] = useState(() => toDateInputValue(initialTs));
  const [hour, setHour] = useState(initialClock.getHours());
  const [minute, setMinute] = useState(initialClock.getMinutes());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dateRef = useRef<HTMLInputElement>(null);

  // An untouched time keeps the stored moment: one set by a member can carry
  // seconds the fields cannot show.
  const clock = `${pad2(hour)}:${pad2(minute)}`;
  const untouched = date === toDateInputValue(initialTs) && clock === clockText(initialTs);
  const remindTs = untouched ? initialTs : dueTsFromInputs(date, clock);

  async function save() {
    if (remindTs === null || remindTs <= Date.now() / 1000) {
      setError(t.reminders.pastError);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSave(body.trim(), remindTs);
      onDone();
    } catch (e) {
      console.warn("ReminderList: write failed", e);
      setError(t.reminders.saveError);
      setBusy(false);
    }
  }

  return (
    <form
      className="mp-schedmsg__form"
      data-testid="reminder-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="mp-schedmsg__field">
        <span className="mp-schedmsg__fieldlabel">{t.reminders.bodyLabel}</span>
        <textarea
          className="mp-schedmsg__input mp-schedmsg__textarea"
          placeholder={t.reminders.bodyPlaceholder}
          rows={3}
          maxLength={BODY_MAX_LEN}
          autoFocus={reminder === undefined}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      <label className="mp-schedmsg__field">
        <span className="mp-schedmsg__fieldlabel">{t.reminders.dateLabel}</span>
        {/* The text is drawn by us and the browser's own field lies over it,
            invisible: browsers size and format that field each in their own way. */}
        <span className="mp-schedmsg__input reminders__date" onClick={() => openNativePicker(dateRef.current)}>
          <span aria-hidden="true">{date.replace(/-/g, "/")}</span>
          <CalendarIcon size={15} />
          <input
            ref={dateRef}
            type="date"
            className="reminders__date-input"
            required
            value={date}
            onChange={(e) => {
              if (e.target.value !== "") setDate(e.target.value);
            }}
          />
        </span>
      </label>
      <div className="mp-schedmsg__timerow">
        <label className="mp-schedmsg__field">
          <span className="mp-schedmsg__fieldlabel">{t.mp.schedmsg.hourLabel}</span>
          <select
            className="mp-schedmsg__input mp-schedmsg__select"
            value={hour}
            onChange={(e) => setHour(Number(e.target.value))}
          >
            {HOURS.map((h) => (
              <option key={h} value={h}>
                {pad2(h)}
              </option>
            ))}
          </select>
        </label>
        <label className="mp-schedmsg__field">
          <span className="mp-schedmsg__fieldlabel">{t.mp.schedmsg.minuteLabel}</span>
          <select
            className="mp-schedmsg__input mp-schedmsg__select"
            value={minute}
            onChange={(e) => setMinute(Number(e.target.value))}
          >
            {MINUTES.map((m) => (
              <option key={m} value={m}>
                {pad2(m)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error !== null && (
        <div className="mp-schedmsg__error" role="alert">
          {error}
        </div>
      )}
      <div className="mp-schedmsg__formactions">
        <button type="button" className="btn" disabled={busy} onClick={onDone}>
          {t.common.cancel}
        </button>
        <button type="submit" className="btn mp-schedmsg__submit" disabled={busy || body.trim() === ""}>
          {reminder === undefined ? t.reminders.create : t.reminders.save}
        </button>
      </div>
    </form>
  );
}

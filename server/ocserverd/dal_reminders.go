package main

import (
	"database/sql"
	"errors"
)

// Exactly one of MemberID and TaskID is set.
type Reminder struct {
	ID        string
	MemberID  string
	TaskID    string
	Body      string
	RemindTS  float64
	CreatedBy string
	CreatedTS float64
}

const reminderColumns = `id, COALESCE(member_id, ''), COALESCE(task_id, ''), body, remind_ts, created_by, created_ts`

func scanReminder(row interface{ Scan(...any) error }) (Reminder, error) {
	var m Reminder
	err := row.Scan(&m.ID, &m.MemberID, &m.TaskID, &m.Body, &m.RemindTS, &m.CreatedBy, &m.CreatedTS)
	return m, err
}

func getReminderOn(q sqlRowQuerier, id string) (*Reminder, error) {
	m, err := scanReminder(q.QueryRow(`SELECT `+reminderColumns+` FROM reminder WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &m, nil
}

// ListReminders answers every pending reminder, soonest first.
func (d *DAL) ListReminders() ([]Reminder, error) {
	return d.queryReminders(`SELECT ` + reminderColumns + ` FROM reminder ORDER BY remind_ts, id`)
}

func (d *DAL) ListRemindersDue(now float64) ([]Reminder, error) {
	return d.queryReminders(`SELECT `+reminderColumns+` FROM reminder
		WHERE remind_ts <= ? ORDER BY remind_ts, id`, now)
}

func (d *DAL) queryReminders(query string, args ...any) ([]Reminder, error) {
	rows, err := d.rdb.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Reminder
	for rows.Next() {
		m, err := scanReminder(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (d *DAL) TaskHasReminders(taskID string) (has bool, err error) {
	err = d.rdb.QueryRow(`SELECT EXISTS (SELECT 1 FROM reminder WHERE task_id = ?)`, taskID).Scan(&has)
	return has, err
}

func insertReminderOn(ex sqlExecer, m Reminder) error {
	_, err := ex.Exec(`
		INSERT INTO reminder (id, member_id, task_id, body, remind_ts, created_by, created_ts)
		VALUES (?, NULLIF(?, ''), NULLIF(?, ''), ?, ?, ?, ?)`,
		m.ID, m.MemberID, m.TaskID, m.Body, m.RemindTS, m.CreatedBy, m.CreatedTS)
	return err
}

func updateReminderOn(ex sqlExecer, m Reminder) error {
	_, err := ex.Exec(`UPDATE reminder SET body = ?, remind_ts = ? WHERE id = ?`, m.Body, m.RemindTS, m.ID)
	return err
}

func deleteReminderOn(ex sqlExecer, id string) error {
	_, err := ex.Exec(`DELETE FROM reminder WHERE id = ?`, id)
	return err
}

func deleteRemindersOfTaskOn(ex sqlExecer, taskID string) (deleted bool, err error) {
	res, err := ex.Exec(`DELETE FROM reminder WHERE task_id = ?`, taskID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

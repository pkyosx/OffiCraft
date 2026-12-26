-- +goose Up
-- One-time reminders that have not gone off yet. A row is deleted when it is
-- sent or cancelled; the chat message is the record that remains.
CREATE TABLE reminder (
    -- 'rm-' + newHexID(12).
    id          TEXT PRIMARY KEY,
    member_id   TEXT,
    task_id     TEXT,
    body        TEXT NOT NULL,
    remind_ts   REAL NOT NULL,
    created_by  TEXT NOT NULL,
    created_ts  REAL NOT NULL,
    CHECK ((member_id IS NULL) != (task_id IS NULL))
);
CREATE INDEX reminder_remind_ts ON reminder(remind_ts);
CREATE INDEX reminder_member_id ON reminder(member_id) WHERE member_id IS NOT NULL;
CREATE INDEX reminder_task_id ON reminder(task_id) WHERE task_id IS NOT NULL;

-- Triggers for the reason given in 00101: a member leaves through many doors.
-- +goose StatementBegin
CREATE TRIGGER reminder_cancel_on_member_removed AFTER UPDATE ON member
FOR EACH ROW WHEN NEW.roster_status = 'removed'
BEGIN
    DELETE FROM reminder WHERE member_id = NEW.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER reminder_cancel_on_member_deleted AFTER DELETE ON member
FOR EACH ROW
BEGIN
    DELETE FROM reminder WHERE member_id = OLD.id;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER IF EXISTS reminder_cancel_on_member_deleted;
DROP TRIGGER IF EXISTS reminder_cancel_on_member_removed;
DROP TABLE IF EXISTS reminder;

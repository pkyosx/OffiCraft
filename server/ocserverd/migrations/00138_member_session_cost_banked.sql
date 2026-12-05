-- +goose Up
-- How much of the running session's cumulative reported cost is already in
-- banked_cost. Kept on disk so a station that crashed before banking still knows
-- the surviving session's baseline. Existing rows start at 0: no record says how
-- much of a session that predates the column was banked.
ALTER TABLE member ADD COLUMN session_cost_banked REAL NOT NULL DEFAULT 0;

-- +goose Down
ALTER TABLE member DROP COLUMN session_cost_banked;

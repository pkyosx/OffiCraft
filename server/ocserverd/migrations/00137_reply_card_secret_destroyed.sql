-- +goose Up
-- When and why a secret card's value was destroyed, so a refused retrieval can
-- say so. 0 and '' = not destroyed, or destroyed before these columns existed:
-- no record says when or why for those.
ALTER TABLE reply_card ADD COLUMN secret_destroyed_ts REAL NOT NULL DEFAULT 0;
ALTER TABLE reply_card ADD COLUMN secret_destroyed_reason TEXT NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE reply_card DROP COLUMN secret_destroyed_reason;
ALTER TABLE reply_card DROP COLUMN secret_destroyed_ts;

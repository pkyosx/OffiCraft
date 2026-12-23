-- +goose Up
-- A card that someone outside OffiCraft answers through a signed link. The
-- outside answer has columns of its own: answer_* only ever holds the owner's.
-- external_confirmed_ts is not 0 only while the owner's confirmation of that
-- answer stands.
ALTER TABLE reply_card ADD COLUMN is_external INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reply_card ADD COLUMN external_message TEXT NOT NULL DEFAULT '';
ALTER TABLE reply_card ADD COLUMN external_note TEXT NOT NULL DEFAULT '';
ALTER TABLE reply_card ADD COLUMN external_link_revoked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reply_card ADD COLUMN external_answer_option_idxs TEXT NOT NULL DEFAULT '[]';
ALTER TABLE reply_card ADD COLUMN external_answer_text TEXT NOT NULL DEFAULT '';
ALTER TABLE reply_card ADD COLUMN external_answered_ts REAL NOT NULL DEFAULT 0;
ALTER TABLE reply_card ADD COLUMN external_confirmed_ts REAL NOT NULL DEFAULT 0;

-- +goose Down
ALTER TABLE reply_card DROP COLUMN external_confirmed_ts;
ALTER TABLE reply_card DROP COLUMN external_answered_ts;
ALTER TABLE reply_card DROP COLUMN external_answer_text;
ALTER TABLE reply_card DROP COLUMN external_answer_option_idxs;
ALTER TABLE reply_card DROP COLUMN external_link_revoked;
ALTER TABLE reply_card DROP COLUMN external_note;
ALTER TABLE reply_card DROP COLUMN external_message;
ALTER TABLE reply_card DROP COLUMN is_external;

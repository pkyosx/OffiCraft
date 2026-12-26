-- +goose Up
-- A card that someone outside OffiCraft answers through a signed link. The
-- outside answer has columns of its own: answer_* only ever holds the owner's.
-- external_answered_ts is also the version of that answer: every change gets a
-- later one. external_first_answered_ts keeps the first, the only one a member
-- may read before the owner confirms.
-- external_confirmed_ts is not 0 only while the owner's confirmation of that
-- answer stands.
ALTER TABLE reply_card ADD COLUMN is_external INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reply_card ADD COLUMN external_waiting_for TEXT NOT NULL DEFAULT '';
ALTER TABLE reply_card ADD COLUMN external_allow_attachments INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reply_card ADD COLUMN external_link_revoked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reply_card ADD COLUMN external_answer_option_idxs TEXT NOT NULL DEFAULT '[]';
ALTER TABLE reply_card ADD COLUMN external_answer_text TEXT NOT NULL DEFAULT '';
ALTER TABLE reply_card ADD COLUMN external_answer_attachments TEXT NOT NULL DEFAULT '[]';
ALTER TABLE reply_card ADD COLUMN external_answered_ts REAL NOT NULL DEFAULT 0;
ALTER TABLE reply_card ADD COLUMN external_first_answered_ts REAL NOT NULL DEFAULT 0;
ALTER TABLE reply_card ADD COLUMN external_confirmed_ts REAL NOT NULL DEFAULT 0;

-- +goose Down
ALTER TABLE reply_card DROP COLUMN external_confirmed_ts;
ALTER TABLE reply_card DROP COLUMN external_first_answered_ts;
ALTER TABLE reply_card DROP COLUMN external_answered_ts;
ALTER TABLE reply_card DROP COLUMN external_answer_attachments;
ALTER TABLE reply_card DROP COLUMN external_answer_text;
ALTER TABLE reply_card DROP COLUMN external_answer_option_idxs;
ALTER TABLE reply_card DROP COLUMN external_link_revoked;
ALTER TABLE reply_card DROP COLUMN external_allow_attachments;
ALTER TABLE reply_card DROP COLUMN external_waiting_for;
ALTER TABLE reply_card DROP COLUMN is_external;

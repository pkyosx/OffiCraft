-- +goose Up
-- A card that someone outside OffiCraft answers through a signed link.
-- A card has one answer, in answer_*, and answered_by says whose: 'owner' or
-- 'external'. 🔴 An external answer is there from the moment it is sent. No member
-- may read it until the owner confirmed it, which is when answered_ts stops being 0.
-- owner_added_text is what the owner added to an external answer while confirming it;
-- the files added with it stand in answer_attachments with "by_owner": true, and
-- answer_reply_excerpt is always the owner's.
-- status says where the card stands: waiting (for the owner), waiting_external, review
-- (an external answer waits for the owner), answered or expired.
-- external_answered_ts is also the version of the external answer: every change gets a
-- later one. It stays when the owner answers instead, which replaces that answer.
ALTER TABLE reply_card ADD COLUMN is_external INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reply_card ADD COLUMN external_waiting_for TEXT NOT NULL DEFAULT '';
ALTER TABLE reply_card ADD COLUMN external_allow_attachments INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reply_card ADD COLUMN external_link_revoked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reply_card ADD COLUMN external_answered_ts REAL NOT NULL DEFAULT 0;
ALTER TABLE reply_card ADD COLUMN answered_by TEXT NOT NULL DEFAULT '';
ALTER TABLE reply_card ADD COLUMN owner_added_text TEXT NOT NULL DEFAULT '';
UPDATE reply_card SET answered_by = 'owner' WHERE answered_ts > 0;

-- +goose Down
-- Without answered_by an external answer would read as the owner's.
UPDATE reply_card SET answer_option_idxs = NULL, answer_text = owner_added_text, answer_attachments = '[]'
    WHERE answered_by = 'external';
UPDATE reply_card SET status = 'waiting' WHERE status IN ('waiting_external', 'review');
ALTER TABLE reply_card DROP COLUMN owner_added_text;
ALTER TABLE reply_card DROP COLUMN answered_by;
ALTER TABLE reply_card DROP COLUMN external_answered_ts;
ALTER TABLE reply_card DROP COLUMN external_link_revoked;
ALTER TABLE reply_card DROP COLUMN external_allow_attachments;
ALTER TABLE reply_card DROP COLUMN external_waiting_for;
ALTER TABLE reply_card DROP COLUMN is_external;

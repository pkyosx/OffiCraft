-- +goose Up
-- A card that someone outside OffiCraft answers through a signed link.
-- A card has one answer, in answer_*. answered_by says whose it is and answered_ts when
-- it was written: 'owner', 'external', or 'owner_instead' for an owner's answer that
-- took the place of an external one, of which nothing else is kept.
-- 🔴 An external answer is there from the moment it is sent, and no member may read it
-- before the owner approved it, which is when approval_ts stops being 0. Until then
-- every change of it gets a later answered_ts, which is its version.
-- approval_note is what the owner added while approving; the files added with it stand
-- in answer_attachments with "by_owner": true, and answer_reply_excerpt is always the
-- owner's.
-- status says where the card stands: waiting (for the owner), waiting_external, review
-- (an external answer waits for the owner), answered or expired.
ALTER TABLE reply_card ADD COLUMN is_external INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reply_card ADD COLUMN external_waiting_for TEXT NOT NULL DEFAULT '';
ALTER TABLE reply_card ADD COLUMN external_allow_attachments INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reply_card ADD COLUMN external_link_revoked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reply_card ADD COLUMN answered_by TEXT NOT NULL DEFAULT '';
ALTER TABLE reply_card ADD COLUMN approval_ts REAL NOT NULL DEFAULT 0;
ALTER TABLE reply_card ADD COLUMN approval_note TEXT NOT NULL DEFAULT '';
UPDATE reply_card SET answered_by = 'owner' WHERE answered_ts > 0;

-- +goose Down
-- Without answered_by an external answer would read as the owner's.
UPDATE reply_card SET answer_option_idxs = NULL, answer_text = approval_note, answered_ts = approval_ts,
    answer_attachments = (SELECT json_group_array(json(json_remove(value, '$.by_owner')))
        FROM json_each(answer_attachments) WHERE json_extract(value, '$.by_owner'))
    WHERE answered_by = 'external';
UPDATE reply_card SET status = 'waiting' WHERE status IN ('waiting_external', 'review');
ALTER TABLE reply_card DROP COLUMN approval_note;
ALTER TABLE reply_card DROP COLUMN approval_ts;
ALTER TABLE reply_card DROP COLUMN answered_by;
ALTER TABLE reply_card DROP COLUMN external_link_revoked;
ALTER TABLE reply_card DROP COLUMN external_allow_attachments;
ALTER TABLE reply_card DROP COLUMN external_waiting_for;
ALTER TABLE reply_card DROP COLUMN is_external;

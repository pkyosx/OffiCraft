-- +goose Up
-- A member's personal avatar for one activity state, beside the default image
-- in member.avatar_attachment_id. The bytes live in chat_attachment under a
-- fresh ava- id owned by this row alone.
--
-- ⚠️ No FKs, as with task_artifact. These blobs survive GC only because
-- collectSurvivingBlobRefs (dal.go) lists this table.
CREATE TABLE member_avatar_state (
    member_id     TEXT NOT NULL,
    state         TEXT NOT NULL CHECK (state IN ('idle', 'waiting', 'busy')),
    attachment_id TEXT NOT NULL,
    PRIMARY KEY (member_id, state)
);

-- +goose Down
-- Remove the dedicated bytes before dropping their only ownership pointer.
DELETE FROM chat_attachment
 WHERE id IN (SELECT attachment_id FROM member_avatar_state);
DROP TABLE IF EXISTS member_avatar_state;

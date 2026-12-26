-- +goose Up
-- One row per AI tool the owner allowed. client_hash and the refresh hashes are
-- SHA-256; access_secret signs access tokens and never leaves the server.
CREATE TABLE ai_tool_connection (
    id                TEXT PRIMARY KEY,
    client_hash       TEXT NOT NULL,
    client_name       TEXT NOT NULL DEFAULT '',
    can_send          INTEGER NOT NULL DEFAULT 0 CHECK (can_send IN (0, 1)),
    can_read_messages INTEGER NOT NULL DEFAULT 0 CHECK (can_read_messages IN (0, 1)),
    can_read_cards    INTEGER NOT NULL DEFAULT 0 CHECK (can_read_cards IN (0, 1)),
    access_secret     TEXT NOT NULL,
    refresh_hash      TEXT NOT NULL,
    prev_refresh_hash TEXT NOT NULL DEFAULT '',
    rotated_ts        REAL NOT NULL DEFAULT 0.0,
    created_ts        REAL NOT NULL DEFAULT 0.0,
    last_used_ts      REAL NOT NULL DEFAULT 0.0
);
CREATE TABLE ai_tool_connection_member (
    connection_id TEXT NOT NULL REFERENCES ai_tool_connection (id) ON DELETE CASCADE,
    member_id     TEXT NOT NULL,
    PRIMARY KEY (connection_id, member_id)
);
-- +goose StatementBegin
CREATE TRIGGER ai_tool_connection_bd_members BEFORE DELETE ON ai_tool_connection
BEGIN
    DELETE FROM ai_tool_connection_member WHERE connection_id = OLD.id;
END;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE TRIGGER ai_tool_revoke_on_member_removed AFTER UPDATE ON member
FOR EACH ROW WHEN NEW.roster_status = 'removed'
BEGIN
    DELETE FROM ai_tool_connection_member WHERE member_id = NEW.id;
END;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE TRIGGER ai_tool_revoke_on_member_deleted AFTER DELETE ON member
FOR EACH ROW
BEGIN
    DELETE FROM ai_tool_connection_member WHERE member_id = OLD.id;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER ai_tool_revoke_on_member_deleted;
DROP TRIGGER ai_tool_revoke_on_member_removed;
DROP TABLE ai_tool_connection_member;
DROP TABLE ai_tool_connection;

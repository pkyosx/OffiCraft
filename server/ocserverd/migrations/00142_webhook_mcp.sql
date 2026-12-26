-- +goose Up
-- SQLite cannot widen a CHECK in place, hence the rebuild. The two triggers on
-- member name webhook_endpoint, and the RENAME refuses to run while they point
-- at a table that is gone.
DROP TRIGGER webhook_revoke_on_member_removed;
DROP TRIGGER webhook_revoke_on_member_deleted;
CREATE TABLE webhook_endpoint_rebuild (
    token            TEXT PRIMARY KEY,
    member_id        TEXT NOT NULL,
    endpoint_id      TEXT NOT NULL,
    purpose          TEXT NOT NULL DEFAULT '',
    status           TEXT NOT NULL CHECK (status IN ('enabled', 'disabled')) DEFAULT 'enabled',
    created_ts       REAL NOT NULL DEFAULT 0.0,
    platform         TEXT NOT NULL DEFAULT 'generic'
                         CHECK (platform IN ('generic', 'slack', 'github', 'mcp_oauth')),
    signing_secret   TEXT,
    last_received_ts REAL NOT NULL DEFAULT 0.0,
    delivered_count  INTEGER NOT NULL DEFAULT 0,
    dropped_count    INTEGER NOT NULL DEFAULT 0,
    last_drop_reason TEXT NOT NULL DEFAULT ''
);
INSERT INTO webhook_endpoint_rebuild (token, member_id, endpoint_id, purpose, status, created_ts,
    platform, signing_secret, last_received_ts, delivered_count, dropped_count, last_drop_reason)
  SELECT token, member_id, endpoint_id, purpose, status, created_ts,
    platform, signing_secret, last_received_ts, delivered_count, dropped_count, last_drop_reason
  FROM webhook_endpoint;
DROP TRIGGER webhook_endpoint_bd_logs;
DROP TABLE webhook_endpoint;
ALTER TABLE webhook_endpoint_rebuild RENAME TO webhook_endpoint;
CREATE INDEX idx_webhook_member ON webhook_endpoint (member_id);
CREATE UNIQUE INDEX idx_webhook_member_endpoint ON webhook_endpoint (member_id, endpoint_id);

-- One row per tool the owner allowed. client_hash and the refresh hashes are
-- SHA-256; access_secret signs access tokens and never leaves the server.
CREATE TABLE webhook_mcp_connection (
    id                TEXT PRIMARY KEY,
    token             TEXT NOT NULL REFERENCES webhook_endpoint (token),
    client_hash       TEXT NOT NULL,
    client_name       TEXT NOT NULL DEFAULT '',
    access_secret     TEXT NOT NULL,
    refresh_hash      TEXT NOT NULL,
    prev_refresh_hash TEXT NOT NULL DEFAULT '',
    rotated_ts        REAL NOT NULL DEFAULT 0.0,
    created_ts        REAL NOT NULL DEFAULT 0.0,
    last_used_ts      REAL NOT NULL DEFAULT 0.0
);
CREATE INDEX idx_webhook_mcp_connection_token ON webhook_mcp_connection (token, created_ts);

-- +goose StatementBegin
CREATE TRIGGER webhook_endpoint_bd_logs BEFORE DELETE ON webhook_endpoint
BEGIN
    DELETE FROM webhook_request_log WHERE token = OLD.token;
    DELETE FROM webhook_mcp_connection WHERE token = OLD.token;
END;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE TRIGGER webhook_revoke_on_member_removed AFTER UPDATE ON member
FOR EACH ROW WHEN NEW.roster_status = 'removed'
BEGIN
    DELETE FROM webhook_endpoint WHERE member_id = NEW.id;
END;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE TRIGGER webhook_revoke_on_member_deleted AFTER DELETE ON member
FOR EACH ROW
BEGIN
    DELETE FROM webhook_endpoint WHERE member_id = OLD.id;
END;
-- +goose StatementEnd

-- +goose Down
-- The wider CHECK stays: no row uses the extra value any more.
DROP TRIGGER webhook_endpoint_bd_logs;
DROP TABLE webhook_mcp_connection;
DELETE FROM webhook_request_log WHERE token IN
    (SELECT token FROM webhook_endpoint WHERE platform = 'mcp_oauth');
DELETE FROM webhook_endpoint WHERE platform = 'mcp_oauth';
-- +goose StatementBegin
CREATE TRIGGER webhook_endpoint_bd_logs BEFORE DELETE ON webhook_endpoint
BEGIN
    DELETE FROM webhook_request_log WHERE token = OLD.token;
END;
-- +goose StatementEnd

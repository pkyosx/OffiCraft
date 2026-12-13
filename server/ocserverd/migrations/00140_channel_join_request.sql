-- +goose Up
-- A browser key that joined by password and waits for an already-joined
-- device to approve it. The row goes when the key is approved; the code is
-- what both screens show, derived from the OPAQUE session (channel_join_proto.go).
CREATE TABLE channel_join_request (
    key_id             TEXT PRIMARY KEY REFERENCES channel_client_key(id) ON DELETE CASCADE,
    confirmation_code  TEXT NOT NULL,
    created_ts         REAL NOT NULL DEFAULT 0.0
);

-- +goose Down
DROP TABLE IF EXISTS channel_join_request;

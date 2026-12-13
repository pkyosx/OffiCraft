-- +goose Up
-- Client keys allowed to open the encrypted channel. Read on every channel
-- handshake and every request inside it, never cached, so a revoke takes
-- effect on the next request.
CREATE TABLE channel_client_key (
    -- 'ck-' + newHexID(12).
    id            TEXT PRIMARY KEY,
    -- DER SubjectPublicKeyInfo; the handshake compares the whole key.
    public_key    BLOB NOT NULL UNIQUE,
    kind          TEXT NOT NULL CHECK (kind IN ('machine', 'browser')),
    -- the warden member id for a machine key; NULL for a browser.
    machine_id    TEXT,
    label         TEXT NOT NULL DEFAULT '',
    status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'revoked')),
    created_ts    REAL NOT NULL DEFAULT 0.0,
    last_seen_ts  REAL
);
-- One live key per machine: a second registration must be refused, not added.
CREATE UNIQUE INDEX channel_client_key_one_per_machine
    ON channel_client_key(machine_id) WHERE machine_id IS NOT NULL AND status != 'revoked';

-- A machine for which a second, different key (or a removed key) tried to
-- register. Cleared only when the machine is given a new key after its old
-- one was removed.
CREATE TABLE channel_key_conflict (
    machine_id       TEXT PRIMARY KEY,
    first_ts         REAL NOT NULL,
    last_ts          REAL NOT NULL,
    attempts         INTEGER NOT NULL DEFAULT 1,
    last_public_key  BLOB NOT NULL
);

-- +goose Down
DROP TABLE IF EXISTS channel_key_conflict;
DROP TABLE IF EXISTS channel_client_key;

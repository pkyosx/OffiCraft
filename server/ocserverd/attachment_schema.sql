-- NEVER CHANGE THIS FILE, comments included. No backup holds the attachment
-- database, and a changed table would reach new stations only. Keep what an
-- attachment needs to remember in the main database, with a new migration.
-- bin/attachment-schema-guard.py refuses any change.
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attachment (
    id           TEXT PRIMARY KEY,
    mime         TEXT NOT NULL,
    filename     TEXT,
    size         INTEGER NOT NULL,
    sha256       TEXT NOT NULL,
    created_ts   REAL,
    last_used_ts REAL,
    deleted_ts   REAL
);
CREATE INDEX IF NOT EXISTS idx_attachment_deleted ON attachment(deleted_ts) WHERE deleted_ts IS NOT NULL;
CREATE TABLE IF NOT EXISTS attachment_content (
    id   TEXT PRIMARY KEY,
    data BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS attachment_deletion (
    id           TEXT PRIMARY KEY,
    mime         TEXT NOT NULL,
    filename     TEXT,
    size         INTEGER NOT NULL,
    sha256       TEXT NOT NULL,
    created_ts   REAL,
    last_used_ts REAL,
    deleted_by   TEXT NOT NULL,
    deleted_ts   REAL NOT NULL,
    purged_ts    REAL
);
CREATE INDEX IF NOT EXISTS idx_attachment_deletion_unpurged ON attachment_deletion(deleted_ts) WHERE purged_ts IS NULL;
CREATE TABLE IF NOT EXISTS attachment_deletion_content (
    id   TEXT PRIMARY KEY,
    data BLOB NOT NULL
);

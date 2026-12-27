package main

import (
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/pressly/goose/v3"
	_ "modernc.org/sqlite"
)

//go:embed migrations/*.sql
var embeddedMigrations embed.FS

// openSQLite opens the WRITE pool.
//
//   - ONE connection: SQLite has a single writer; more write connections only
//     move the queue from Go's pool (free, ordered) into SQLite's lock manager
//     (busy-loop, errors).
//   - WAL and _txlock=immediate are ONE decision. Our transactions read then
//     write; under WAL a DEFERRED tx must upgrade its lock, and an upgrade
//     conflict is an instant SQLITE_BUSY that busy_timeout does NOT wait out
//     (measured: WAL + DEFERRED failed 2 of 8, WAL + IMMEDIATE 0 of 8).
//     IMMEDIATE protects a SECOND handle on the file (`ocserverd backup`, a shell
//     sqlite3), not our own writers, which the cap already serialises. Raising
//     the cap without it was tried and disproved (commit 25bf66d, CI red on
//     SQLITE_BUSY). Cost: a Begin against a stuck external writer waits the full
//     busy_timeout, then fails.
func openSQLite(path string) (*sql.DB, error) {
	return openSQLiteDSN(path, sqliteWriteDSN(path))
}

func openSQLiteDSN(path, dsn string) (*sql.DB, error) {
	if dir := filepath.Dir(path); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, err
		}
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	return db, nil
}

// secure_delete is an owner ruling: without it a deleted secret's ciphertext stays
// in the database file until the page is reused, and vault.key sits next to it.
// The WAL still holds the old frames until later writes replace them.
func sqliteWriteDSN(path string) string {
	return "file:" + path +
		"?_pragma=busy_timeout(5000)&_pragma=journal_mode(" + sqliteJournalMode + ")&_pragma=secure_delete(on)&_txlock=immediate"
}

const sqliteJournalMode = "WAL"

// sqliteMaxReadConns is small on purpose: each connection carries its own page
// cache, and past a handful the writer, not the pool, is the limit.
const sqliteMaxReadConns = 8

// openSQLiteReadPool must be opened AFTER the write pool has migrated the file:
// `mode=ro` never creates a database and cannot recover a WAL. `mode=ro` is a
// guard — a write issued on the reader fails at once ("attempt to write a
// readonly database") instead of intermittently under load — and for the same
// reason this pool never asks for journal_mode (a header write).
//
// 🔴 This pool is what can grow "-wal" without bound: auto-checkpoint cannot run
// while a reader pins an old snapshot, and with journal_size_limit at -1 the WAL
// never shrinks back (measured 4 MB → 196 MB with one read tx held open).
// ENFORCED: no explicit transaction on this pool. NOT enforced, a discipline:
// every Query's Rows are consumed promptly — held-open Rows do the same damage.
func openSQLiteReadPool(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", sqliteReadDSN(path))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(sqliteMaxReadConns)
	return db, nil
}

func sqliteReadDSN(path string) string {
	return "file:" + path + "?_pragma=busy_timeout(5000)&mode=ro"
}

// assertJournalMode asks the DATABASE, because a malformed pragma is silently
// ignored: a DSN string check passes a typo, and the only symptom is request
// queueing.
func assertJournalMode(db *sql.DB, want string) (got string, err error) {
	if err := db.QueryRow(`PRAGMA journal_mode`).Scan(&got); err != nil {
		return "", err
	}
	if !strings.EqualFold(got, want) {
		return got, fmt.Errorf("journal_mode is %q, want %q", got, want)
	}
	return got, nil
}

// runMigrations: goose also runs Go migrations registered via
// goose.AddNamedMigrationContext, which live in this package, not under
// migrations/ (that directory is embedded as *.sql).
func runMigrations(db *sql.DB) error {
	goose.SetBaseFS(embeddedMigrations)
	if err := goose.SetDialect("sqlite3"); err != nil {
		return err
	}
	return goose.Up(db, "migrations")
}

// hasPendingMigrations answers whether runMigrations would run a migration, or
// refuse to because one is missing below the database's version. It takes the
// same two lists goose.Up compares, Go migrations included. It never writes:
// goose's own version readers create the version table when it is absent, and
// the pre-migration snapshot must not contain it.
func hasPendingMigrations(db *sql.DB) (bool, error) {
	goose.SetBaseFS(embeddedMigrations)
	known, err := goose.CollectMigrations("migrations", 0, math.MaxInt64)
	if err != nil {
		return false, err
	}
	rows, err := db.Query(`SELECT version_id FROM goose_db_version`)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	applied := map[int64]bool{}
	for rows.Next() {
		var version int64
		if err := rows.Scan(&version); err != nil {
			return false, err
		}
		applied[version] = true
	}
	if err := rows.Err(); err != nil {
		return false, err
	}
	for _, m := range known {
		if !applied[m.Version] {
			return true, nil
		}
	}
	return false, nil
}

// requireCurrentSchema refuses a database that serve or `ocserverd migrate` has
// not brought to this binary's schema. Owner ruling: only those two change the
// schema, because only they back the database up first. The DSN is not
// sqliteWriteDSN, which creates a missing file and writes the journal mode into
// an empty one, nor the read pool's mode=ro, which leaves -wal and -shm files
// beside a refused database.
func requireCurrentSchema(path string) error {
	if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("there is no database at %s yet", path)
	} else if err != nil {
		return err
	}
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(5000)&mode=rw")
	if err != nil {
		return err
	}
	defer db.Close()
	pending, err := hasPendingMigrations(db)
	if err != nil {
		return fmt.Errorf("cannot read the schema version of the database at %s: %w", path, err)
	}
	if pending {
		return fmt.Errorf("the database at %s has an older schema than this ocserverd", path)
	}
	return nil
}

func cmdBackup(env func(string) string, out io.Writer) int {
	_, dsn, rc := announceResolution("backup", env, out)
	if rc != 0 {
		return rc
	}
	path, ok := sqliteFilePath(dsn)
	if !ok {
		fmt.Fprintln(out, "[ocserverd] FATAL: backup supports sqlite DSNs only")
		return 1
	}
	if _, err := os.Stat(path); err != nil {
		// Opening a missing file would create it, and the "backup" of an empty
		// database would report success.
		fmt.Fprintf(out, "[ocserverd] FATAL: no database at %s (nothing to back up)\n", path)
		return 1
	}
	db, err := openSQLite(path)
	if err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: open %s: %v\n", path, err)
		return 1
	}
	defer db.Close()
	res, err := runDatabaseBackup(db, path, backupReasonManual, time.Now(), liveBackupRetain(db), gitSHA())
	logBackupOutcome(res, err)
	if err != nil {
		fmt.Fprintf(out, "[ocserverd] backup FAILED: %v\n", err)
		return 1
	}
	if res.Skipped != "" {
		fmt.Fprintf(out, "[ocserverd] backup skipped: %s\n", res.Skipped)
		return 1
	}
	fmt.Fprintf(out, "[ocserverd] backup ok: %s (%d MB in %s)\n", res.Path, res.Bytes>>20, res.Took.Round(time.Millisecond))
	return 0
}

func cmdMigrate(env func(string) string, out io.Writer) int {
	_, dsn, rc := announceResolution("migrate", env, out)
	if rc != 0 {
		return rc
	}
	path, ok := sqliteFilePath(dsn)
	if !ok {
		fmt.Fprintf(out, "[ocserverd] FATAL: migrate supports sqlite DSNs only for now (got %q); postgres lands with the M3 dal step\n", dsn)
		return 1
	}
	db, err := openSQLite(path)
	if err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: open %s: %v\n", path, err)
		return 1
	}
	defer db.Close()
	backupBeforeMigrations(db, path, time.Now(), gitSHA())
	if err := runMigrations(db); err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: goose up: %v\n", err)
		return 1
	}
	// The same out-of-box seed serve start ensures, so a bare `migrate` yields
	// a bootable roster.
	if err := seedOutOfBox(NewDAL(db)); err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: seed: %v\n", err)
		return 1
	}
	fmt.Fprintf(out, "[ocserverd] migrations applied + seed ensured (%s)\n", path)
	return 0
}

package main

import (
	"bytes"
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	osexec "os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/pressly/goose/v3"
)

func backupTestOpenDB(t *testing.T) (*sql.DB, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "officraft.db")
	db, err := openSQLite(path)
	if err != nil {
		t.Fatalf("open database: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db, path
}

func backupTestSeedDB(t *testing.T, rows int) (*sql.DB, string) {
	t.Helper()
	db, path := backupTestOpenDB(t)
	backupTestSeedRows(t, db, rows)
	return db, path
}

func backupTestSeedRows(t *testing.T, db *sql.DB, rows int) {
	t.Helper()
	if _, err := db.Exec(`CREATE TABLE backup_test_rows (id TEXT PRIMARY KEY, title TEXT NOT NULL)`); err != nil {
		t.Fatalf("create table: %v", err)
	}
	for i := 0; i < rows; i++ {
		if _, err := db.Exec(`INSERT INTO backup_test_rows (id, title) VALUES (?, ?)`, fmt.Sprintf("row-%d", i), fmt.Sprintf("row %d", i)); err != nil {
			t.Fatalf("insert row %d: %v", i, err)
		}
	}
	if _, err := db.Exec(`INSERT INTO backup_test_rows (id, title) VALUES ('sentinel', '備份哨兵')`); err != nil {
		t.Fatalf("insert sentinel: %v", err)
	}
}

func backupTestMigratedDB(t *testing.T) (*sql.DB, string) {
	t.Helper()
	db, path := backupTestOpenDB(t)
	if err := runMigrations(db); err != nil {
		t.Fatalf("run migrations: %v", err)
	}
	return db, path
}

// backupTestBootDoor drives one command that migrates at boot over a database
// that has never been migrated, then over the same database again.
func backupTestBootDoor(t *testing.T, dbPath string, boot func()) {
	t.Helper()
	db, err := openSQLite(dbPath)
	if err != nil {
		t.Fatalf("open database: %v", err)
	}
	backupTestSeedRows(t, db, 2)
	if err := db.Close(); err != nil {
		t.Fatalf("close database: %v", err)
	}

	boot()
	first, err := backupFilesIn(backupDirFor(dbPath))
	if err != nil {
		t.Fatalf("list backups: %v", err)
	}
	if len(first) != 1 || backupReasonIn(first[0].Name()) != "premigration" {
		t.Fatalf("backups after the boot that migrates = %v, want one premigration backup", first)
	}
	snapshotPath := filepath.Join(backupDirFor(dbPath), first[0].Name())
	if title, rows := backupTestReadSnapshot(t, snapshotPath); title != "備份哨兵" || rows != 3 {
		t.Errorf("snapshot = %q with %d rows, want %q with 3", title, rows, "備份哨兵")
	}
	snapshot, err := openSQLite(snapshotPath)
	if err != nil {
		t.Fatalf("open snapshot: %v", err)
	}
	defer snapshot.Close()
	var versionTables int
	if err := snapshot.QueryRow(`SELECT count(*) FROM sqlite_master WHERE name = 'goose_db_version'`).Scan(&versionTables); err != nil {
		t.Fatalf("read snapshot schema: %v", err)
	}
	if versionTables != 0 {
		t.Error("the snapshot was taken after the migrations started")
	}

	// Backup names carry whole seconds: a second backup in the same second would
	// replace the first and look like none was taken.
	for start := time.Now().Unix(); time.Now().Unix() == start; {
		time.Sleep(20 * time.Millisecond)
	}
	boot()
	second, err := backupFilesIn(backupDirFor(dbPath))
	if err != nil {
		t.Fatalf("list backups: %v", err)
	}
	if len(second) != 1 || second[0].Name() != first[0].Name() {
		t.Errorf("backups after a boot with nothing to migrate = %v, want only %s", second, first[0].Name())
	}
}

func backupTestReadSnapshot(t *testing.T, path string) (string, int) {
	t.Helper()
	db, err := openSQLite(path)
	if err != nil {
		t.Fatalf("open snapshot: %v", err)
	}
	defer db.Close()

	var integrity string
	if err := db.QueryRow(`PRAGMA integrity_check`).Scan(&integrity); err != nil {
		t.Fatalf("integrity check: %v", err)
	}
	if integrity != "ok" {
		t.Fatalf("integrity check = %q, want %q", integrity, "ok")
	}
	var title string
	if err := db.QueryRow(`SELECT title FROM backup_test_rows WHERE id = 'sentinel'`).Scan(&title); err != nil {
		t.Fatalf("read sentinel: %v", err)
	}
	var rows int
	if err := db.QueryRow(`SELECT count(*) FROM backup_test_rows`).Scan(&rows); err != nil {
		t.Fatalf("count snapshot rows: %v", err)
	}
	return title, rows
}

func backupTestWriteFile(t *testing.T, path string) {
	t.Helper()
	if err := os.WriteFile(path, []byte("backup test"), 0o600); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func backupTestWriteGitSHA(t *testing.T, backupPath, sha string) {
	t.Helper()
	if err := os.WriteFile(backupGitSHAPath(backupPath), []byte(sha+"\n"), 0o600); err != nil {
		t.Fatalf("write backup git SHA: %v", err)
	}
}

func backupTestFindFile(t *testing.T, root, name string) string {
	t.Helper()
	var found string
	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !entry.IsDir() && entry.Name() == name {
			found = path
			return filepath.SkipAll
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walk %s: %v", root, err)
	}
	return found
}

func backupTestCaptureLog(t *testing.T, res backupResult, runErr error) string {
	t.Helper()
	var buf bytes.Buffer
	oldWriter := log.Writer()
	oldFlags := log.Flags()
	oldPrefix := log.Prefix()
	log.SetOutput(&buf)
	log.SetFlags(0)
	log.SetPrefix("")
	t.Cleanup(func() {
		log.SetOutput(oldWriter)
		log.SetFlags(oldFlags)
		log.SetPrefix(oldPrefix)
	})
	logBackupOutcome(res, runErr)
	return buf.String()
}

func backupTestCaptureRunLog(t *testing.T, run func() (backupResult, error)) (backupResult, error, string) {
	t.Helper()
	var buf bytes.Buffer
	oldWriter := log.Writer()
	oldFlags := log.Flags()
	oldPrefix := log.Prefix()
	log.SetOutput(&buf)
	log.SetFlags(0)
	log.SetPrefix("")
	var res backupResult
	var err error
	func() {
		defer func() {
			log.SetOutput(oldWriter)
			log.SetFlags(oldFlags)
			log.SetPrefix(oldPrefix)
		}()
		res, err = run()
	}()
	return res, err, buf.String()
}

func backupTestListDir(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("list %s: %v", dir, err)
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names
}

// backupTestPlantLeftovers fills backups/ with an interrupted backup's files,
// finished backups of both pools with their metadata, and files put there by
// hand, including ones that end in .partial without the station's naming.
func backupTestPlantLeftovers(t *testing.T, dir string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatalf("create backup dir: %v", err)
	}
	for _, name := range []string{
		"officraft-20260901-020000-premigration.db.partial",
		"officraft-20260901-020000-premigration.db.partial-journal",
		"officraft-20260901-020000-premigration.db.git-sha.partial",
		"officraft-20260902-030000-scheduled.db.partial",
		"officraft-20260905-060000-scheduled.db",
		"officraft-20260905-060000-scheduled.db.git-sha",
		"officraft-20260904-050000-premigration.db",
		"officraft-20260904-050000-premigration.db.git-sha",
		"officraft.db.bak-pre-upgrade",
		"my-copy.db.partial",
		"officraft-by-hand.db.partial",
		"officraft-20260903-040000-custom.db.partial",
		"notes.txt",
	} {
		backupTestWriteFile(t, filepath.Join(dir, name))
	}
}

func TestBackupPoolOf(t *testing.T) {
	cases := []struct {
		name string
		file string
		want string
	}{
		{name: "pre-migration backups use their own quota", file: "officraft-20260908-120000-premigration.db", want: "premigration"},
		{name: "scheduled backups use the routine quota", file: "officraft-20260908-120000-scheduled.db", want: "routine"},
		{name: "manual backups use the routine quota", file: "officraft-20260908-120000-manual.db", want: "routine"},
		{name: "unknown reasons use the routine quota", file: "officraft-20260908-120000-checkpoint.db", want: "routine"},
		{name: "a malformed name uses the routine quota", file: "not-a-backup.db", want: "routine"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := string(backupPoolOf(tc.file)); got != tc.want {
				t.Errorf("backupPoolOf(%q) = %q, want %q", tc.file, got, tc.want)
			}
		})
	}
}

func TestBackupReasonIn(t *testing.T) {
	cases := []struct {
		name string
		file string
		want string
	}{
		{name: "reads the pre-migration reason", file: "officraft-20260908-120000-premigration.db", want: "premigration"},
		{name: "reads the scheduled reason", file: "officraft-20260908-120000-scheduled.db", want: "scheduled"},
		{name: "reads a known reason when the timestamp is malformed", file: "officraft-invalid-scheduled.db", want: "scheduled"},
		{name: "reads the manual reason", file: "officraft-20260908-120000-manual.db", want: "manual"},
		{name: "preserves an unrecognised reason label", file: "officraft-20260908-120000-checkpoint.db", want: "checkpoint"},
		{name: "returns empty when no reason field exists", file: "officraft-20260908-120000.db", want: ""},
		{name: "returns empty for a short name", file: "officraft-20260908.db", want: ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := string(backupReasonIn(tc.file)); got != tc.want {
				t.Errorf("backupReasonIn(%q) = %q, want %q", tc.file, got, tc.want)
			}
		})
	}
}

func TestFreeBytesAt(t *testing.T) {
	dir := t.TempDir()
	free, ok := freeBytesAt(dir)
	if ok != true {
		t.Fatalf("freeBytesAt(%q) reported ok = %v, want true", dir, ok)
	}
	if free <= 0 {
		t.Fatalf("freeBytesAt(%q) = %d, want a positive byte count", dir, free)
	}

	missing := filepath.Join(dir, "does-not-exist")
	free, ok = freeBytesAt(missing)
	if ok != false {
		t.Errorf("freeBytesAt(%q) reported ok = %v, want false", missing, ok)
	}
	if free != 0 {
		t.Errorf("freeBytesAt(%q) = %d, want 0", missing, free)
	}
}

func TestBackupFilesIn(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{
		"officraft-20260908-120000-scheduled.db",
		"officraft-20260908-110000-manual.db",
		"officraft-20260908-100000-premigration.db",
		"officraft-20260908-130000-scheduled.db.partial",
		"officraft.db.bak-pre-v0.5.39",
		"other.db",
	} {
		backupTestWriteFile(t, filepath.Join(dir, name))
	}
	if err := os.Mkdir(filepath.Join(dir, "officraft-20260908-130000-manual.db"), 0o700); err != nil {
		t.Fatalf("make backup-shaped directory: %v", err)
	}

	entries, err := backupFilesIn(dir)
	if err != nil {
		t.Fatalf("backupFilesIn: %v", err)
	}
	got := make([]string, 0, len(entries))
	for _, entry := range entries {
		got = append(got, entry.Name())
	}
	want := []string{
		"officraft-20260908-120000-scheduled.db",
		"officraft-20260908-110000-manual.db",
		"officraft-20260908-100000-premigration.db",
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("backupFilesIn names = %v, want %v", got, want)
	}

	_, err = backupFilesIn(filepath.Join(t.TempDir(), "missing"))
	if err == nil {
		t.Error("backupFilesIn on a missing directory returned nil error")
	}
}

func TestBackupPoolInventory(t *testing.T) {
	t.Run("counts engine backups by pool and reports the oldest parseable timestamp", func(t *testing.T) {
		dbPath := filepath.Join(t.TempDir(), "officraft.db")
		if err := os.MkdirAll(backupDirFor(dbPath), 0o700); err != nil {
			t.Fatalf("make backup directory: %v", err)
		}
		for _, name := range []string{
			"officraft-20260908-120000-scheduled.db",
			"officraft-20260908-110000-manual.db",
			"officraft-invalid-scheduled.db",
			"officraft-20260908-100000-premigration.db",
			"legacy-backup.db",
		} {
			backupTestWriteFile(t, filepath.Join(backupDirFor(dbPath), name))
		}
		backupTestWriteGitSHA(t, filepath.Join(backupDirFor(dbPath), "officraft-20260908-120000-scheduled.db"), "newer-sha")

		got := backupPoolInventory(dbPath)
		if len(got) != 2 {
			t.Fatalf("backupPoolInventory returned %d pools, want 2", len(got))
		}
		if got[0].Pool != BackupPoolInventoryDTOPool(backupPoolRoutine) || got[1].Pool != BackupPoolInventoryDTOPool(backupPoolPreMigration) {
			t.Fatalf("pool order = %q, %q", got[0].Pool, got[1].Pool)
		}
		if got[0].BackupCount == nil || *got[0].BackupCount != 3 {
			t.Errorf("routine backup count = %v, want 3", got[0].BackupCount)
		}
		wantRoutineOldest := float64(time.Date(2026, 9, 8, 11, 0, 0, 0, time.UTC).Unix())
		if got[0].OldestBackupTs == nil || *got[0].OldestBackupTs != wantRoutineOldest {
			t.Errorf("routine oldest timestamp = %v, want %v", got[0].OldestBackupTs, wantRoutineOldest)
		}
		if got[0].Backups == nil || len(*got[0].Backups) != 3 {
			t.Fatalf("routine backups = %v, want three entries", got[0].Backups)
		}
		routineBackups := *got[0].Backups
		if routineBackups[0].BackupType != BackupFileInventoryDTOBackupTypeScheduled || routineBackups[0].BackupTs != nil || routineBackups[0].ServerGitSha != nil {
			t.Errorf("routine backup with an invalid timestamp = %+v, want scheduled without timestamp or recorded SHA", routineBackups[0])
		}
		if routineBackups[1].BackupType != BackupFileInventoryDTOBackupTypeScheduled || routineBackups[1].ServerGitSha == nil || *routineBackups[1].ServerGitSha != "newer-sha" {
			t.Errorf("newest timestamped routine backup = %+v, want scheduled with recorded SHA", routineBackups[1])
		}
		if routineBackups[1].BackupTs == nil || *routineBackups[1].BackupTs != float64(time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC).Unix()) {
			t.Errorf("newest timestamped routine backup timestamp = %v, want 12:00 UTC", routineBackups[1].BackupTs)
		}
		if routineBackups[2].BackupType != BackupFileInventoryDTOBackupTypeManual || routineBackups[2].ServerGitSha != nil {
			t.Errorf("legacy routine backup = %+v, want manual with no recorded SHA", routineBackups[2])
		}
		if got[1].BackupCount == nil || *got[1].BackupCount != 1 {
			t.Errorf("premigration backup count = %v, want 1", got[1].BackupCount)
		}
		wantPremigrationOldest := float64(time.Date(2026, 9, 8, 10, 0, 0, 0, time.UTC).Unix())
		if got[1].OldestBackupTs == nil || *got[1].OldestBackupTs != wantPremigrationOldest {
			t.Errorf("premigration oldest timestamp = %v, want %v", got[1].OldestBackupTs, wantPremigrationOldest)
		}
		if got[1].Backups == nil || len(*got[1].Backups) != 1 || (*got[1].Backups)[0].BackupType != BackupFileInventoryDTOBackupTypePremigration {
			t.Errorf("premigration backups = %v, want one premigration entry", got[1].Backups)
		}
	})

	t.Run("a missing backup directory is an empty inventory", func(t *testing.T) {
		got := backupPoolInventory(filepath.Join(t.TempDir(), "officraft.db"))
		for _, pool := range got {
			if pool.BackupCount == nil || *pool.BackupCount != 0 || pool.OldestBackupTs != nil || pool.Backups == nil || len(*pool.Backups) != 0 {
				t.Errorf("pool %q = %+v, want empty inventory", pool.Pool, pool)
			}
		}
	})

	t.Run("a non-directory backup path leaves inventory counts unknown", func(t *testing.T) {
		dbPath := filepath.Join(t.TempDir(), "officraft.db")
		backupTestWriteFile(t, backupDirFor(dbPath))
		got := backupPoolInventory(dbPath)
		for _, pool := range got {
			if pool.BackupCount != nil || pool.OldestBackupTs != nil {
				t.Errorf("pool %q = %+v, want unknown inventory", pool.Pool, pool)
			}
		}
	})
}

func TestNewestBackupTime(t *testing.T) {
	t.Run("uses the newest filename timestamp instead of file modification time", func(t *testing.T) {
		dir := t.TempDir()
		oldName := "officraft-20260908-090000-scheduled.db"
		newName := "officraft-20260908-120000-manual.db"
		backupTestWriteFile(t, filepath.Join(dir, oldName))
		backupTestWriteFile(t, filepath.Join(dir, newName))
		oldMtime := time.Date(2020, 1, 2, 3, 4, 5, 0, time.UTC)
		if err := os.Chtimes(filepath.Join(dir, newName), oldMtime, oldMtime); err != nil {
			t.Fatalf("change mtime: %v", err)
		}

		got, ok := newestBackupTime(dir)
		if ok != true {
			t.Fatalf("newestBackupTime reported ok = %v, want true", ok)
		}
		want := time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC)
		if !got.Equal(want) {
			t.Errorf("newestBackupTime = %s, want %s", got, want)
		}
	})

	t.Run("returns no time for an empty directory", func(t *testing.T) {
		got, ok := newestBackupTime(t.TempDir())
		if ok != false {
			t.Errorf("newestBackupTime reported ok = %v, want false", ok)
		}
		if !got.IsZero() {
			t.Errorf("newestBackupTime returned %s, want the zero time", got)
		}
	})

	t.Run("returns no time when the newest matching name has no valid timestamp", func(t *testing.T) {
		dir := t.TempDir()
		backupTestWriteFile(t, filepath.Join(dir, "officraft-20260908-not-a-time-scheduled.db"))
		got, ok := newestBackupTime(dir)
		if ok != false {
			t.Errorf("newestBackupTime reported ok = %v, want false", ok)
		}
		if !got.IsZero() {
			t.Errorf("newestBackupTime returned %s, want the zero time", got)
		}
	})
}

func TestParseBackupStamp(t *testing.T) {
	cases := []struct {
		name string
		file string
		want time.Time
		ok   bool
	}{
		{name: "scheduled stamp", file: "officraft-20260908-123456-scheduled.db", want: time.Date(2026, 9, 8, 12, 34, 56, 0, time.UTC), ok: true},
		{name: "pre-migration stamp", file: "officraft-20260731-224500-premigration.db", want: time.Date(2026, 7, 31, 22, 45, 0, 0, time.UTC), ok: true},
		{name: "invalid calendar date", file: "officraft-20260230-120000-scheduled.db", want: time.Time{}, ok: false},
		{name: "missing time field", file: "officraft-20260908.db", want: time.Time{}, ok: false},
		{name: "foreign snapshot name", file: "officraft.db.bak-pre-v0.5.39", want: time.Time{}, ok: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := parseBackupStamp(tc.file)
			if ok != tc.ok {
				t.Errorf("parseBackupStamp(%q) ok = %v, want %v", tc.file, ok, tc.ok)
			}
			if tc.ok && !got.Equal(tc.want) {
				t.Errorf("parseBackupStamp(%q) = %s, want %s", tc.file, got, tc.want)
			}
			if !tc.ok && !got.IsZero() {
				t.Errorf("parseBackupStamp(%q) returned %s on invalid input", tc.file, got)
			}
		})
	}
}

func TestRunDatabaseBackup(t *testing.T) {
	t.Run("writes a readable snapshot and publishes only the completed file", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 3)
		now := time.Date(2026, 9, 8, 12, 34, 56, 0, time.UTC)

		res, err := runDatabaseBackup(db, dbPath, backupReasonManual, now, 2, "server-start-sha")
		if err != nil {
			t.Fatalf("runDatabaseBackup: %v", err)
		}
		if string(res.Reason) != "manual" {
			t.Errorf("result reason = %q, want %q", res.Reason, "manual")
		}
		if res.Skipped != "" {
			t.Fatalf("backup was skipped: %s", res.Skipped)
		}
		if res.Stale != true || res.StaleAge != "no previous backup" {
			t.Errorf("first backup staleness = (%v, %q), want (true, %q)", res.Stale, res.StaleAge, "no previous backup")
		}
		if filepath.Dir(res.Path) != filepath.Join(filepath.Dir(dbPath), "backups") {
			t.Errorf("result directory = %q, want a backups directory beside the database", filepath.Dir(res.Path))
		}
		if filepath.Base(res.Path) != "officraft-20260908-123456-manual.db" {
			t.Errorf("result filename = %q, want %q", filepath.Base(res.Path), "officraft-20260908-123456-manual.db")
		}
		if res.Bytes <= 0 {
			t.Errorf("reported bytes = %d, want a positive size", res.Bytes)
		}
		if res.Took < 0 {
			t.Errorf("reported duration = %s, want a non-negative duration", res.Took)
		}
		if len(res.Deleted) != 0 {
			t.Errorf("deleted files = %v, want none for the first backup", res.Deleted)
		}
		if res.Reaped != 0 {
			t.Errorf("reaped files = %d, want 0", res.Reaped)
		}
		if got := readBackupGitSHA(res.Path); got == nil || *got != "server-start-sha" {
			t.Errorf("recorded backup git SHA = %v, want %q", got, "server-start-sha")
		}

		title, rows := backupTestReadSnapshot(t, res.Path)
		if title != "備份哨兵" {
			t.Errorf("snapshot sentinel = %q, want %q", title, "備份哨兵")
		}
		if rows != 4 {
			t.Errorf("snapshot rows = %d, want 4", rows)
		}
		if _, err := os.Stat(res.Path + ".partial"); !os.IsNotExist(err) {
			t.Errorf("partial output still exists: %v", err)
		}
		info, err := os.Stat(res.Path)
		if err != nil {
			t.Fatalf("stat published backup: %v", err)
		}
		if info.Mode().Perm() != 0o600 {
			t.Errorf("published backup mode = %o, want 600", info.Mode().Perm())
		}
		if res.Bytes != info.Size() {
			t.Errorf("reported bytes = %d, published size = %d", res.Bytes, info.Size())
		}
	})

	t.Run("calls the newest backup stale past twice the saved interval, not twice the default", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 0)
		if _, err := db.Exec(`CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT)`); err != nil {
			t.Fatalf("create setting table: %v", err)
		}
		if _, err := db.Exec(`INSERT INTO setting (key, value) VALUES (?, '3600')`, settingBackupIntervalSecs); err != nil {
			t.Fatalf("save interval: %v", err)
		}
		backupHealthTestWriteBackups(t, dbPath, "officraft-20260908-095900-scheduled.db")

		res, err := runDatabaseBackup(db, dbPath, backupReasonManual, time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC), 2, "server-start-sha")
		if err != nil {
			t.Fatalf("runDatabaseBackup: %v", err)
		}
		if res.Stale != true || res.StaleAge != "2h1m0s" {
			t.Errorf("staleness = (%v, %q), want (true, %q)", res.Stale, res.StaleAge, "2h1m0s")
		}
	})

	t.Run("publishes the backup without version metadata when the server version is unavailable", func(t *testing.T) {
		for _, tc := range []struct {
			name    string
			version string
		}{
			{name: "empty", version: ""},
			{name: "unknown", version: "unknown"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				db, dbPath := backupTestSeedDB(t, 0)
				now := time.Date(2026, 9, 8, 12, 34, 56, 0, time.UTC)
				res, err := runDatabaseBackup(db, dbPath, backupReasonManual, now, 2, tc.version)
				if err != nil {
					t.Fatalf("runDatabaseBackup: %v", err)
				}
				if _, err := os.Stat(res.Path); err != nil {
					t.Fatalf("published backup: %v", err)
				}
				if got := readBackupGitSHA(res.Path); got != nil {
					t.Errorf("recorded backup git SHA = %v, want no metadata", got)
				}
			})
		}
	})

	t.Run("keeps the database backup when writing version metadata fails", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 0)
		now := time.Date(2026, 9, 8, 12, 34, 56, 0, time.UTC)
		final := filepath.Join(backupDirFor(dbPath), backupFileName(now, backupReasonManual))
		metadataPartial := backupGitSHAPath(final) + ".partial"
		if err := os.MkdirAll(metadataPartial, 0o700); err != nil {
			t.Fatalf("create metadata write blocker: %v", err)
		}
		backupTestWriteFile(t, filepath.Join(metadataPartial, "blocker"))

		res, err, logs := backupTestCaptureRunLog(t, func() (backupResult, error) {
			return runDatabaseBackup(db, dbPath, backupReasonManual, now, 2, "server-start-sha")
		})
		if err != nil {
			t.Fatalf("runDatabaseBackup: %v", err)
		}
		if _, err := os.Stat(res.Path); err != nil {
			t.Fatalf("published backup: %v", err)
		}
		if got := readBackupGitSHA(res.Path); got != nil {
			t.Errorf("recorded backup git SHA = %v, want no metadata", got)
		}
		if !strings.Contains(logs, "WARNING could not write git SHA metadata") {
			t.Errorf("log output = %q, want metadata warning", logs)
		}
	})

	t.Run("keeps the database backup when publishing version metadata fails", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 0)
		now := time.Date(2026, 9, 8, 12, 34, 56, 0, time.UTC)
		final := filepath.Join(backupDirFor(dbPath), backupFileName(now, backupReasonManual))
		metadata := backupGitSHAPath(final)
		if err := os.MkdirAll(metadata, 0o700); err != nil {
			t.Fatalf("create metadata rename blocker: %v", err)
		}
		backupTestWriteFile(t, filepath.Join(metadata, "blocker"))

		res, err, logs := backupTestCaptureRunLog(t, func() (backupResult, error) {
			return runDatabaseBackup(db, dbPath, backupReasonManual, now, 2, "server-start-sha")
		})
		if err != nil {
			t.Fatalf("runDatabaseBackup: %v", err)
		}
		if _, err := os.Stat(res.Path); err != nil {
			t.Fatalf("published backup: %v", err)
		}
		if got := readBackupGitSHA(res.Path); got != nil {
			t.Errorf("recorded backup git SHA = %v, want no metadata", got)
		}
		if !strings.Contains(logs, "WARNING could not publish git SHA metadata") {
			t.Errorf("log output = %q, want metadata warning", logs)
		}
	})

	t.Run("returns the database error without publishing a backup", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 1)
		if err := db.Close(); err != nil {
			t.Fatalf("close database: %v", err)
		}

		res, err := runDatabaseBackup(db, dbPath, backupReasonScheduled, time.Date(2026, 9, 8, 13, 0, 0, 0, time.UTC), 2, "server-start-sha")
		if err == nil {
			t.Fatal("runDatabaseBackup returned nil error for a closed database")
		}
		if res.Path != "" {
			t.Errorf("failed result path = %q, want empty", res.Path)
		}
		if res.Skipped != "" {
			t.Errorf("failed result skipped = %q, want empty", res.Skipped)
		}
		files, listErr := backupFilesIn(backupDirFor(dbPath))
		if listErr != nil {
			t.Fatalf("list backup directory: %v", listErr)
		}
		if len(files) != 0 {
			t.Errorf("published backups after failure = %d, want 0", len(files))
		}
	})

	t.Run("removes an interrupted backup's partial files before backing up, and nothing else", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 1)
		dir := backupDirFor(dbPath)
		backupTestPlantLeftovers(t, dir)

		_, err, logs := backupTestCaptureRunLog(t, func() (backupResult, error) {
			return runDatabaseBackup(db, dbPath, backupReasonManual, time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC), 20, "server-start-sha")
		})
		if err != nil {
			t.Fatalf("runDatabaseBackup: %v", err)
		}
		want := []string{
			"my-copy.db.partial",
			"notes.txt",
			"officraft-20260903-040000-custom.db.partial",
			"officraft-20260904-050000-premigration.db",
			"officraft-20260904-050000-premigration.db.git-sha",
			"officraft-20260905-060000-scheduled.db",
			"officraft-20260905-060000-scheduled.db.git-sha",
			"officraft-20260908-120000-manual.db",
			"officraft-20260908-120000-manual.db.git-sha",
			"officraft-by-hand.db.partial",
			"officraft.db.bak-pre-upgrade",
		}
		if got := backupTestListDir(t, dir); !reflect.DeepEqual(got, want) {
			t.Errorf("backup directory after the backup =\n%q\nwant\n%q", got, want)
		}
		wantLog := "[backup] removed 4 file(s) left by an interrupted backup: " +
			"officraft-20260901-020000-premigration.db.git-sha.partial, " +
			"officraft-20260901-020000-premigration.db.partial, " +
			"officraft-20260901-020000-premigration.db.partial-journal, " +
			"officraft-20260902-030000-scheduled.db.partial\n"
		if logs != wantLog {
			t.Errorf("log output = %q, want %q", logs, wantLog)
		}
	})

	t.Run("removes an interrupted backup's partial files even when too little space is free to back up", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 1)
		dir := backupDirFor(dbPath)
		backupTestPlantLeftovers(t, dir)
		saved := freeBytesAt
		freeBytesAt = func(string) (int64, bool) { return 0, true }
		t.Cleanup(func() { freeBytesAt = saved })
		info, err := os.Stat(dbPath)
		if err != nil {
			t.Fatalf("stat database: %v", err)
		}

		res, err, logs := backupTestCaptureRunLog(t, func() (backupResult, error) {
			return runDatabaseBackup(db, dbPath, backupReasonManual, time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC), 20, "server-start-sha")
		})
		if err != nil {
			t.Fatalf("runDatabaseBackup: %v", err)
		}
		wantSkipped := fmt.Sprintf("only 0 MB free, want %d MB (db is %d MB)",
			(info.Size()*backupFreeSpaceFactor)>>20, info.Size()>>20)
		if res.Skipped != wantSkipped {
			t.Errorf("skipped = %q, want %q", res.Skipped, wantSkipped)
		}
		want := []string{
			"my-copy.db.partial",
			"notes.txt",
			"officraft-20260903-040000-custom.db.partial",
			"officraft-20260904-050000-premigration.db",
			"officraft-20260904-050000-premigration.db.git-sha",
			"officraft-20260905-060000-scheduled.db",
			"officraft-20260905-060000-scheduled.db.git-sha",
			"officraft-by-hand.db.partial",
			"officraft.db.bak-pre-upgrade",
		}
		if got := backupTestListDir(t, dir); !reflect.DeepEqual(got, want) {
			t.Errorf("backup directory after the skipped backup =\n%q\nwant\n%q", got, want)
		}
		wantLog := "[backup] removed 4 file(s) left by an interrupted backup: " +
			"officraft-20260901-020000-premigration.db.git-sha.partial, " +
			"officraft-20260901-020000-premigration.db.partial, " +
			"officraft-20260901-020000-premigration.db.partial-journal, " +
			"officraft-20260902-030000-scheduled.db.partial\n"
		if logs != wantLog {
			t.Errorf("log output = %q, want %q", logs, wantLog)
		}
	})

	t.Run("a cleanup that starts while this backup is being written leaves its partial file alone", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 1)
		dir := backupDirFor(dbPath)

		res, err, logs := backupTestCaptureRunLog(t, func() (backupResult, error) {
			return runDatabaseBackup(backupTestCleanupMidVacuum{DB: db, dir: dir}, dbPath, backupReasonScheduled,
				time.Date(2026, 9, 8, 13, 0, 0, 0, time.UTC), 2, "server-start-sha")
		})
		if err != nil {
			t.Fatalf("runDatabaseBackup: %v", err)
		}
		if title, rows := backupTestReadSnapshot(t, res.Path); title != "備份哨兵" || rows != 2 {
			t.Errorf("snapshot = (%q, %d), want (%q, 2)", title, rows, "備份哨兵")
		}
		want := []string{
			"officraft-20260908-130000-scheduled.db",
			"officraft-20260908-130000-scheduled.db.git-sha",
		}
		if got := backupTestListDir(t, dir); !reflect.DeepEqual(got, want) {
			t.Errorf("backup directory after the backup = %q, want %q", got, want)
		}
		wantLog := "[backup] another backup is being written in " + dir + "; leaving partial files for a later run\n"
		if logs != wantLog {
			t.Errorf("log output = %q, want %q", logs, wantLog)
		}
	})
}

// backupTestCleanupMidVacuum runs the leftover cleanup the moment VACUUM INTO
// has written the .partial, as a backup started elsewhere at that instant would.
type backupTestCleanupMidVacuum struct {
	*sql.DB
	dir string
}

func (db backupTestCleanupMidVacuum) Exec(query string, args ...any) (sql.Result, error) {
	res, err := db.DB.Exec(query, args...)
	if strings.HasPrefix(query, "VACUUM INTO") {
		clearInterruptedBackups(db.dir)
	}
	return res, err
}

func TestLiveBackupRetain(t *testing.T) {
	if got := liveBackupRetain(nil); got != 2 {
		t.Errorf("liveBackupRetain(nil) = %d, want 2", got)
	}

	cases := []struct {
		name      string
		makeTable bool
		hasRow    bool
		value     string
		want      int
	}{
		{name: "missing setting table falls back", want: 2},
		{name: "missing row falls back", makeTable: true, want: 2},
		{name: "minimum accepted value", makeTable: true, hasRow: true, value: "1", want: 1},
		{name: "maximum accepted value", makeTable: true, hasRow: true, value: "20", want: 20},
		{name: "surrounding whitespace is accepted", makeTable: true, hasRow: true, value: " 7 ", want: 7},
		{name: "a saved retain of five reads five", makeTable: true, hasRow: true, value: "5", want: 5},
		{name: "saved value equal to the default is kept", makeTable: true, hasRow: true, value: "2", want: 2},
		{name: "non-numeric value falls back", makeTable: true, hasRow: true, value: "seven", want: 2},
		{name: "zero falls back", makeTable: true, hasRow: true, value: "0", want: 2},
		{name: "value above the ceiling falls back", makeTable: true, hasRow: true, value: "21", want: 2},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			db, _ := backupTestOpenDB(t)
			if tc.makeTable {
				if _, err := db.Exec(`CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT)`); err != nil {
					t.Fatalf("create setting table: %v", err)
				}
			}
			if tc.hasRow {
				if _, err := db.Exec(`INSERT INTO setting (key, value) VALUES (?, ?)`, settingBackupRetain, tc.value); err != nil {
					t.Fatalf("insert setting: %v", err)
				}
			}
			if got := liveBackupRetain(db); got != tc.want {
				t.Errorf("liveBackupRetain = %d, want %d", got, tc.want)
			}
		})
	}
}

func TestLiveBackupInterval(t *testing.T) {
	if got, ok := liveBackupInterval(nil); got != 24*time.Hour || !ok {
		t.Errorf("liveBackupInterval(nil) = %s, %v, want 24h0m0s, true", got, ok)
	}

	cases := []struct {
		name      string
		makeTable bool
		hasRow    bool
		value     string
		want      time.Duration
	}{
		{name: "missing setting table falls back", want: 24 * time.Hour},
		{name: "missing row falls back", makeTable: true, want: 24 * time.Hour},
		{name: "minimum accepted value", makeTable: true, hasRow: true, value: "3600", want: time.Hour},
		{name: "maximum accepted value", makeTable: true, hasRow: true, value: "604800", want: 7 * 24 * time.Hour},
		{name: "surrounding whitespace is accepted", makeTable: true, hasRow: true, value: " 21600 ", want: 6 * time.Hour},
		{name: "non-numeric value falls back", makeTable: true, hasRow: true, value: "daily", want: 24 * time.Hour},
		{name: "value below the floor falls back", makeTable: true, hasRow: true, value: "3599", want: 24 * time.Hour},
		{name: "value above the ceiling falls back", makeTable: true, hasRow: true, value: "604801", want: 24 * time.Hour},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			db, _ := backupTestOpenDB(t)
			if tc.makeTable {
				if _, err := db.Exec(`CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT)`); err != nil {
					t.Fatalf("create setting table: %v", err)
				}
			}
			if tc.hasRow {
				if _, err := db.Exec(`INSERT INTO setting (key, value) VALUES (?, ?)`, settingBackupIntervalSecs, tc.value); err != nil {
					t.Fatalf("insert setting: %v", err)
				}
			}
			if got, ok := liveBackupInterval(db); got != tc.want || !ok {
				t.Errorf("liveBackupInterval = %s, %v, want %s, true", got, ok, tc.want)
			}
		})
	}
}

func TestRotateBackups(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "officraft.db")
	dir := backupDirFor(dbPath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatalf("make backup directory: %v", err)
	}
	allBackups := []string{
		"officraft-20260908-120000-scheduled.db",
		"officraft-20260908-110000-manual.db",
		"officraft-20260908-100000-scheduled.db",
		"officraft-20260908-090000-manual.db",
		"officraft-20260908-080000-manual.db",
		"officraft-20260908-120500-premigration.db",
		"officraft-20260908-110500-premigration.db",
		"officraft-20260908-100500-premigration.db",
	}
	for _, name := range allBackups {
		backupTestWriteFile(t, filepath.Join(dir, name))
	}
	backupTestWriteGitSHA(t, filepath.Join(dir, "officraft-20260908-100000-scheduled.db"), "retired-sha")
	backupTestWriteGitSHA(t, filepath.Join(dir, "officraft-20260908-120000-scheduled.db"), "kept-sha")
	foreign := filepath.Join(dir, "officraft.db.bak-pre-v0.5.39")
	partial := filepath.Join(dir, "officraft-20260908-140000-scheduled.db.partial")
	backupTestWriteFile(t, foreign)
	backupTestWriteFile(t, partial)
	directory := filepath.Join(dir, "officraft-20260908-130000-ignored.db")
	if err := os.Mkdir(directory, 0o700); err != nil {
		t.Fatalf("make backup-shaped directory: %v", err)
	}

	deleted, err := rotateBackups(dbPath, 2)
	if err != nil {
		t.Fatalf("rotateBackups: %v", err)
	}
	wantDeleted := []string{
		"officraft-20260908-100500-premigration.db",
		"officraft-20260908-100000-scheduled.db",
		"officraft-20260908-090000-manual.db",
		"officraft-20260908-080000-manual.db",
	}
	if !reflect.DeepEqual(deleted, wantDeleted) {
		t.Errorf("deleted = %v, want %v", deleted, wantDeleted)
	}
	wantSurvivors := []string{
		"officraft-20260908-120500-premigration.db",
		"officraft-20260908-120000-scheduled.db",
		"officraft-20260908-110500-premigration.db",
		"officraft-20260908-110000-manual.db",
	}
	entries, err := backupFilesIn(dir)
	if err != nil {
		t.Fatalf("list survivors: %v", err)
	}
	survivors := make([]string, 0, len(entries))
	for _, entry := range entries {
		survivors = append(survivors, entry.Name())
	}
	if !reflect.DeepEqual(survivors, wantSurvivors) {
		t.Errorf("survivors = %v, want %v", survivors, wantSurvivors)
	}
	for _, name := range wantDeleted {
		if found := backupTestFindFile(t, filepath.Dir(dbPath), name); found != "" {
			t.Errorf("deleted backup %q still exists at %q", name, found)
		}
		if _, err := os.Stat(backupGitSHAPath(filepath.Join(dir, name))); !os.IsNotExist(err) {
			t.Errorf("metadata for deleted backup %q remains: %v", name, err)
		}
	}
	if got := readBackupGitSHA(filepath.Join(dir, "officraft-20260908-120000-scheduled.db")); got == nil || *got != "kept-sha" {
		t.Errorf("metadata for retained backup = %v, want kept-sha", got)
	}
	for _, path := range []string{foreign, partial, directory} {
		if _, err := os.Stat(path); err != nil {
			t.Errorf("non-owned path %q was changed: %v", path, err)
		}
	}

	t.Run("a non-positive keep value leaves files in place", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "officraft.db")
		dir := backupDirFor(path)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatalf("make backup directory: %v", err)
		}
		name := "officraft-20260908-150000-scheduled.db"
		backupTestWriteFile(t, filepath.Join(dir, name))
		deleted, err := rotateBackups(path, 0)
		if err != nil {
			t.Fatalf("rotateBackups: %v", err)
		}
		if len(deleted) != 0 {
			t.Errorf("deleted = %v, want no files", deleted)
		}
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Errorf("backup was removed for keep=0: %v", err)
		}
	})

	t.Run("a missing directory returns its read error", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "officraft.db")
		if _, err := rotateBackups(path, 2); err == nil {
			t.Error("rotateBackups on a missing directory returned nil error")
		}
	})
}

func TestReapBackupTrash(t *testing.T) {
	t.Run("removes only directly matching legacy files", func(t *testing.T) {
		dbPath := filepath.Join(t.TempDir(), "officraft.db")
		trash := backupTrashFor(dbPath)
		if err := os.MkdirAll(trash, 0o700); err != nil {
			t.Fatalf("make trash directory: %v", err)
		}
		matching := []string{
			"officraft-20260908-100000-scheduled.db",
			"officraft-20260908-090000-premigration.db",
		}
		for _, name := range matching {
			backupTestWriteFile(t, filepath.Join(trash, name))
		}
		backupTestWriteGitSHA(t, filepath.Join(trash, matching[0]), "trash-sha")
		orphanMetadata := backupGitSHAPath(filepath.Join(trash, "officraft-20260908-080000-manual.db"))
		backupTestWriteFile(t, orphanMetadata)
		foreign := filepath.Join(trash, "officraft.db.bak-pre-v0.5.39")
		partial := filepath.Join(trash, "officraft-20260908-080000-manual.db.partial")
		backupTestWriteFile(t, foreign)
		backupTestWriteFile(t, partial)
		directory := filepath.Join(trash, "officraft-20260908-070000-manual.db")
		if err := os.Mkdir(directory, 0o700); err != nil {
			t.Fatalf("make trash subdirectory: %v", err)
		}

		reaped, err := reapBackupTrash(dbPath)
		if err != nil {
			t.Fatalf("reapBackupTrash: %v", err)
		}
		if reaped != 2 {
			t.Errorf("reaped = %d, want 2", reaped)
		}
		for _, name := range matching {
			if _, err := os.Stat(filepath.Join(trash, name)); !os.IsNotExist(err) {
				t.Errorf("legacy backup %q remains: %v", name, err)
			}
			if _, err := os.Stat(backupGitSHAPath(filepath.Join(trash, name))); !os.IsNotExist(err) {
				t.Errorf("legacy metadata %q remains: %v", name, err)
			}
		}
		if _, err := os.Stat(orphanMetadata); !os.IsNotExist(err) {
			t.Errorf("orphan metadata remains: %v", err)
		}
		for _, path := range []string{foreign, partial, directory} {
			if _, err := os.Stat(path); err != nil {
				t.Errorf("non-matching trash path %q was changed: %v", path, err)
			}
		}
	})

	t.Run("a missing trash directory is already clean", func(t *testing.T) {
		dbPath := filepath.Join(t.TempDir(), "officraft.db")
		reaped, err := reapBackupTrash(dbPath)
		if err != nil {
			t.Fatalf("reapBackupTrash: %v", err)
		}
		if reaped != 0 {
			t.Errorf("reaped = %d, want 0", reaped)
		}
	})

	t.Run("a symlinked trash directory is refused without touching the target", func(t *testing.T) {
		dbPath := filepath.Join(t.TempDir(), "officraft.db")
		backupDir := backupDirFor(dbPath)
		if err := os.MkdirAll(backupDir, 0o700); err != nil {
			t.Fatalf("make backup directory: %v", err)
		}
		name := "officraft-20260908-120000-scheduled.db"
		backupTestWriteFile(t, filepath.Join(backupDir, name))
		if err := os.Symlink(backupDir, backupTrashFor(dbPath)); err != nil {
			t.Fatalf("symlink trash: %v", err)
		}

		reaped, err := reapBackupTrash(dbPath)
		if err != nil {
			t.Fatalf("reapBackupTrash: %v", err)
		}
		if reaped != 0 {
			t.Errorf("reaped = %d, want 0", reaped)
		}
		if _, err := os.Stat(filepath.Join(backupDir, name)); err != nil {
			t.Errorf("backup behind symlink was changed: %v", err)
		}
	})
}

func TestLogBackupOutcome(t *testing.T) {
	t.Run("reports stale state, success, rotation and reaping separately", func(t *testing.T) {
		got := backupTestCaptureLog(t, backupResult{
			Path:     "/tmp/officraft-20260908-120000-manual.db",
			Bytes:    3145728,
			Took:     1234 * time.Millisecond,
			Deleted:  []string{"old-a.db", "old-b.db"},
			Reaped:   2,
			Reason:   backupReasonManual,
			Stale:    true,
			StaleAge: "13h",
		}, nil)
		want := "[backup] WARNING newest existing backup was stale (13h) — this studio had no recent retreat point\n" +
			"[backup] ok (manual): officraft-20260908-120000-manual.db (3 MB in 1.234s)\n" +
			"[backup] DELETED 2 backup(s) past the retention limit: old-a.db, old-b.db\n" +
			"[backup] reclaimed 2 file(s) from the legacy trash/ backlog\n"
		if got != want {
			t.Errorf("log output = %q, want %q", got, want)
		}
	})

	t.Run("reports a plain successful backup without optional lines", func(t *testing.T) {
		got := backupTestCaptureLog(t, backupResult{
			Path:   "/tmp/officraft-20260908-130000-scheduled.db",
			Bytes:  1048576,
			Took:   time.Second,
			Reason: backupReasonScheduled,
		}, nil)
		want := "[backup] ok (scheduled): officraft-20260908-130000-scheduled.db (1 MB in 1s)\n"
		if got != want {
			t.Errorf("log output = %q, want %q", got, want)
		}
	})

	t.Run("reports an error instead of a new retreat point", func(t *testing.T) {
		got := backupTestCaptureLog(t, backupResult{Reason: backupReasonScheduled}, errors.New("VACUUM INTO failed"))
		want := "[backup] FAILED (scheduled): VACUUM INTO failed — THERE IS NO NEW RETREAT POINT\n"
		if got != want {
			t.Errorf("log output = %q, want %q", got, want)
		}
	})

	t.Run("reports a deliberate skip", func(t *testing.T) {
		got := backupTestCaptureLog(t, backupResult{
			Reason:  backupReasonPreMigration,
			Skipped: "only 1 MB free, want 2 MB (db is 0 MB)",
		}, nil)
		want := "[backup] SKIPPED (premigration): only 1 MB free, want 2 MB (db is 0 MB) — no new retreat point was created\n"
		if got != want {
			t.Errorf("log output = %q, want %q", got, want)
		}
	})
}

func TestStartBackupCadence(t *testing.T) {
	const dirEnv = "OFFICRAFT_BACKUP_CADENCE_DIR"
	if dir := os.Getenv(dirEnv); dir != "" {
		// The cadence cannot be stopped and keeps ticking until this process
		// exits, so the database stays open and the folder belongs to the parent:
		// a cleanup here would close or delete them under a tick, which then
		// fails on the closed database and recreates the backup folder mid-delete.
		dbPath := filepath.Join(dir, "officraft.db")
		db, err := openSQLite(dbPath)
		if err != nil {
			t.Fatalf("open database: %v", err)
		}
		backupTestSeedRows(t, db, 1)
		startBackupCadence(db, dbPath, 10*time.Millisecond, nil, "cadence-test-sha")
		deadline := time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			files, err := backupFilesIn(backupDirFor(dbPath))
			if err == nil && len(files) == 1 {
				if string(backupReasonIn(files[0].Name())) != "scheduled" {
					t.Fatalf("cadence reason = %q, want %q", backupReasonIn(files[0].Name()), "scheduled")
				}
				title, rows := backupTestReadSnapshot(t, filepath.Join(backupDirFor(dbPath), files[0].Name()))
				if title != "備份哨兵" || rows != 2 {
					t.Fatalf("cadence snapshot = (%q, %d), want (%q, 2)", title, rows, "備份哨兵")
				}
				return
			}
			time.Sleep(5 * time.Millisecond)
		}
		t.Fatal("cadence did not create a scheduled backup")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := osexec.CommandContext(ctx, os.Args[0], "-test.run", "^TestStartBackupCadence$")
	cmd.Env = append(os.Environ(), dirEnv+"="+t.TempDir())
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("cadence child failed: %v\n%s", err, output)
	}
}

func TestBackupTick(t *testing.T) {
	t.Run("takes a scheduled backup when none exists", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 0)
		now := time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC)
		if taken := backupTick(db, dbPath, now, nil, "server-start-sha"); taken != true {
			t.Fatal("backupTick returned false for an empty backup directory")
		}
		entries, err := backupFilesIn(backupDirFor(dbPath))
		if err != nil {
			t.Fatalf("list backups: %v", err)
		}
		if len(entries) != 1 || entries[0].Name() != "officraft-20260908-120000-scheduled.db" {
			t.Errorf("backups = %v, want [officraft-20260908-120000-scheduled.db]", entries)
		}
		metadataPath := backupGitSHAPath(filepath.Join(backupDirFor(dbPath), backupFileName(now, backupReasonScheduled)))
		metadata, err := os.ReadFile(metadataPath)
		if err != nil {
			t.Fatalf("read scheduled backup version: %v", err)
		}
		if got := string(metadata); got != "server-start-sha\n" {
			t.Errorf("scheduled backup version = %q, want %q", got, "server-start-sha\n")
		}
	})

	t.Run("does not take another backup before the interval", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 0)
		now := time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC)
		if _, err := runDatabaseBackup(db, dbPath, backupReasonScheduled, now, 5, "server-start-sha"); err != nil {
			t.Fatalf("seed scheduled backup: %v", err)
		}
		if taken := backupTick(db, dbPath, now.Add(24*time.Hour-time.Minute), nil, "server-start-sha"); taken != false {
			t.Fatal("backupTick took a backup before the interval elapsed")
		}
		entries, err := backupFilesIn(backupDirFor(dbPath))
		if err != nil {
			t.Fatalf("list backups: %v", err)
		}
		if len(entries) != 1 {
			t.Errorf("backup count = %d, want 1", len(entries))
		}
	})

	t.Run("does not treat a pre-migration backup as scheduled coverage", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 0)
		now := time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC)
		if _, err := runDatabaseBackup(db, dbPath, backupReasonPreMigration, now, 5, "server-start-sha"); err != nil {
			t.Fatalf("seed pre-migration backup: %v", err)
		}
		if taken := backupTick(db, dbPath, now.Add(time.Hour), nil, "server-start-sha"); taken != true {
			t.Fatal("backupTick did not take a scheduled backup after only a pre-migration backup")
		}
		entries, err := backupFilesIn(backupDirFor(dbPath))
		if err != nil {
			t.Fatalf("list backups: %v", err)
		}
		got := make([]string, 0, len(entries))
		for _, entry := range entries {
			got = append(got, entry.Name())
		}
		want := []string{
			"officraft-20260908-130000-scheduled.db",
			"officraft-20260908-120000-premigration.db",
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("backups = %v, want %v", got, want)
		}
	})

	t.Run("does not treat a future scheduled stamp as coverage", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 0)
		now := time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC)
		if _, err := runDatabaseBackup(db, dbPath, backupReasonScheduled, now.Add(time.Hour), 5, "server-start-sha"); err != nil {
			t.Fatalf("seed future backup: %v", err)
		}
		if taken := backupTick(db, dbPath, now, nil, "server-start-sha"); taken != true {
			t.Fatal("backupTick did not take a backup with only a future scheduled stamp")
		}
		entries, err := backupFilesIn(backupDirFor(dbPath))
		if err != nil {
			t.Fatalf("list backups: %v", err)
		}
		got := make([]string, 0, len(entries))
		for _, entry := range entries {
			got = append(got, entry.Name())
		}
		want := []string{
			"officraft-20260908-130000-scheduled.db",
			"officraft-20260908-120000-scheduled.db",
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("backups = %v, want %v", got, want)
		}
	})

	t.Run("returns false when the snapshot cannot run", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 0)
		if err := db.Close(); err != nil {
			t.Fatalf("close database: %v", err)
		}
		if taken := backupTick(db, dbPath, time.Date(2026, 9, 8, 14, 0, 0, 0, time.UTC), nil, "server-start-sha"); taken != false {
			t.Fatal("backupTick returned true for a failed snapshot")
		}
		entries, err := backupFilesIn(backupDirFor(dbPath))
		if err != nil {
			t.Fatalf("list backups: %v", err)
		}
		if len(entries) != 0 {
			t.Errorf("backups after failed tick = %d, want 0", len(entries))
		}
	})

	t.Run("takes one scheduled backup a day when the station never set an interval", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 0)
		now := time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC)
		if _, err := runDatabaseBackup(db, dbPath, backupReasonScheduled, now, 5, "server-start-sha"); err != nil {
			t.Fatalf("seed scheduled backup: %v", err)
		}
		if taken := backupTick(db, dbPath, now.Add(23*time.Hour+59*time.Minute), nil, "server-start-sha"); taken {
			t.Fatal("backupTick took a second scheduled backup within the same day")
		}
		if taken := backupTick(db, dbPath, now.Add(24*time.Hour), nil, "server-start-sha"); !taken {
			t.Fatal("backupTick took no backup a full day after the last scheduled one")
		}
		want := []string{
			"officraft-20260909-120000-scheduled.db",
			"officraft-20260908-120000-scheduled.db",
		}
		if got := backupHealthTestBackupNames(t, dbPath); !reflect.DeepEqual(got, want) {
			t.Errorf("backups = %v, want %v", got, want)
		}
	})

	t.Run("reads the saved interval on every tick, so a shortened one backs up once the newest scheduled backup is older than it", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 0)
		if _, err := db.Exec(`CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT)`); err != nil {
			t.Fatalf("create setting table: %v", err)
		}
		backupHealthTestWriteBackups(t, dbPath, "officraft-20260908-090000-scheduled.db")
		now := time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC)
		setInterval := func(secs string) {
			t.Helper()
			if _, err := db.Exec(`INSERT OR REPLACE INTO setting (key, value) VALUES (?, ?)`, settingBackupIntervalSecs, secs); err != nil {
				t.Fatalf("save interval: %v", err)
			}
		}

		if taken := backupTick(db, dbPath, now, nil, "server-start-sha"); taken {
			t.Fatal("backupTick backed up a 3-hour-old schedule under the one-day default")
		}
		setInterval("21600")
		if taken := backupTick(db, dbPath, now, nil, "server-start-sha"); taken {
			t.Fatal("backupTick backed up a 3-hour-old schedule under a 6-hour interval")
		}
		setInterval("3600")
		if taken := backupTick(db, dbPath, now, nil, "server-start-sha"); !taken {
			t.Fatal("backupTick took no backup of a 3-hour-old schedule under a 1-hour interval")
		}
		want := []string{
			"officraft-20260908-120000-scheduled.db",
			"officraft-20260908-090000-scheduled.db",
		}
		if got := backupHealthTestBackupNames(t, dbPath); !reflect.DeepEqual(got, want) {
			t.Errorf("backups = %v, want %v", got, want)
		}
	})

	t.Run("keeps two backups per pool when the station never set a retention", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 0)
		if _, err := db.Exec(`CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT)`); err != nil {
			t.Fatalf("create setting table: %v", err)
		}
		backupHealthTestWriteBackups(t, dbPath,
			"officraft-20260905-120000-scheduled.db",
			"officraft-20260906-120000-manual.db",
			"officraft-20260906-180000-scheduled.db",
			"officraft-20260901-120000-premigration.db",
			"officraft-20260902-120000-premigration.db",
			"officraft-20260903-120000-premigration.db",
		)
		if taken := backupTick(db, dbPath, time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC), nil, "server-start-sha"); !taken {
			t.Fatal("backupTick took no backup")
		}
		want := []string{
			"officraft-20260908-120000-scheduled.db",
			"officraft-20260906-180000-scheduled.db",
			"officraft-20260903-120000-premigration.db",
			"officraft-20260902-120000-premigration.db",
		}
		if got := backupHealthTestBackupNames(t, dbPath); !reflect.DeepEqual(got, want) {
			t.Errorf("backups = %v, want %v", got, want)
		}
	})

	t.Run("keeps the retention a station saved instead of the default, in both pools", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 0)
		if _, err := db.Exec(`CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT)`); err != nil {
			t.Fatalf("create setting table: %v", err)
		}
		if _, err := db.Exec(`INSERT INTO setting (key, value) VALUES (?, '5')`, settingBackupRetain); err != nil {
			t.Fatalf("insert retain setting: %v", err)
		}
		backupHealthTestWriteBackups(t, dbPath,
			"officraft-20260903-120000-scheduled.db",
			"officraft-20260904-120000-scheduled.db",
			"officraft-20260905-120000-scheduled.db",
			"officraft-20260906-120000-scheduled.db",
			"officraft-20260907-120000-scheduled.db",
			"officraft-20260901-120000-premigration.db",
			"officraft-20260902-120000-premigration.db",
			"officraft-20260903-120000-premigration.db",
		)
		if taken := backupTick(db, dbPath, time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC), nil, "server-start-sha"); !taken {
			t.Fatal("backupTick took no backup")
		}
		want := []string{
			"officraft-20260908-120000-scheduled.db",
			"officraft-20260907-120000-scheduled.db",
			"officraft-20260906-120000-scheduled.db",
			"officraft-20260905-120000-scheduled.db",
			"officraft-20260904-120000-scheduled.db",
			"officraft-20260903-120000-premigration.db",
			"officraft-20260902-120000-premigration.db",
			"officraft-20260901-120000-premigration.db",
		}
		if got := backupHealthTestBackupNames(t, dbPath); !reflect.DeepEqual(got, want) {
			t.Errorf("backups = %v, want %v", got, want)
		}
	})
}

func TestBackupBeforeMigrations(t *testing.T) {
	t.Run("does nothing for a missing or empty database", func(t *testing.T) {
		root := t.TempDir()
		now := time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC)
		missing := filepath.Join(root, "missing", "officraft.db")
		backupBeforeMigrations(nil, missing, now, "server-start-sha")
		if _, err := os.Stat(backupDirFor(missing)); !os.IsNotExist(err) {
			t.Errorf("missing database backup directory error = %v, want not exist", err)
		}

		empty := filepath.Join(root, "empty.db")
		if err := os.WriteFile(empty, nil, 0o600); err != nil {
			t.Fatalf("write empty database: %v", err)
		}
		backupBeforeMigrations(nil, empty, now, "server-start-sha")
		if _, err := os.Stat(backupDirFor(empty)); !os.IsNotExist(err) {
			t.Errorf("empty database backup directory error = %v, want not exist", err)
		}
	})

	t.Run("removes an interrupted backup's partial files at boot even when there is no database to back up", func(t *testing.T) {
		dbPath := filepath.Join(t.TempDir(), "officraft.db")
		dir := backupDirFor(dbPath)
		backupTestPlantLeftovers(t, dir)

		backupBeforeMigrations(nil, dbPath, time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC), "server-start-sha")

		want := []string{
			"my-copy.db.partial",
			"notes.txt",
			"officraft-20260903-040000-custom.db.partial",
			"officraft-20260904-050000-premigration.db",
			"officraft-20260904-050000-premigration.db.git-sha",
			"officraft-20260905-060000-scheduled.db",
			"officraft-20260905-060000-scheduled.db.git-sha",
			"officraft-by-hand.db.partial",
			"officraft.db.bak-pre-upgrade",
		}
		if got := backupTestListDir(t, dir); !reflect.DeepEqual(got, want) {
			t.Errorf("backup directory after boot =\n%q\nwant\n%q", got, want)
		}
	})

	t.Run("writes a labelled readable snapshot for an existing database", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 2)
		now := time.Date(2026, 9, 8, 15, 16, 17, 0, time.UTC)
		backupBeforeMigrations(db, dbPath, now, "server-start-sha")

		entries, err := backupFilesIn(backupDirFor(dbPath))
		if err != nil {
			t.Fatalf("list pre-migration backups: %v", err)
		}
		if len(entries) != 1 {
			t.Fatalf("pre-migration backup count = %d, want 1", len(entries))
		}
		if entries[0].Name() != "officraft-20260908-151617-premigration.db" {
			t.Errorf("pre-migration backup name = %q, want %q", entries[0].Name(), "officraft-20260908-151617-premigration.db")
		}
		title, rows := backupTestReadSnapshot(t, filepath.Join(backupDirFor(dbPath), entries[0].Name()))
		if title != "備份哨兵" {
			t.Errorf("snapshot sentinel = %q, want %q", title, "備份哨兵")
		}
		if rows != 3 {
			t.Errorf("snapshot rows = %d, want 3", rows)
		}
	})

	for name, change := range map[string]string{
		"takes no snapshot when every migration has run":                `SELECT 1`,
		"takes no snapshot when the database is newer than the program": `INSERT INTO goose_db_version (version_id, is_applied) VALUES (99999, 1)`,
	} {
		t.Run(name, func(t *testing.T) {
			db, dbPath := backupTestMigratedDB(t)
			if _, err := db.Exec(change); err != nil {
				t.Fatalf("prepare database: %v", err)
			}
			dir := backupDirFor(dbPath)
			backupTestPlantLeftovers(t, dir)
			// A station boots in a new process, where nothing has pointed goose at
			// the embedded migrations yet; the fixture's own migration run has.
			goose.SetBaseFS(embed.FS{})

			backupBeforeMigrations(db, dbPath, time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC), "server-start-sha")

			want := []string{
				"my-copy.db.partial",
				"notes.txt",
				"officraft-20260903-040000-custom.db.partial",
				"officraft-20260904-050000-premigration.db",
				"officraft-20260904-050000-premigration.db.git-sha",
				"officraft-20260905-060000-scheduled.db",
				"officraft-20260905-060000-scheduled.db.git-sha",
				"officraft-by-hand.db.partial",
				"officraft.db.bak-pre-upgrade",
			}
			if got := backupTestListDir(t, dir); !reflect.DeepEqual(got, want) {
				t.Errorf("backup directory after boot =\n%q\nwant\n%q", got, want)
			}
		})
	}

	for name, change := range map[string]string{
		"takes a snapshot when the newest migration has not run":                           `DELETE FROM goose_db_version WHERE version_id = (SELECT max(version_id) FROM goose_db_version)`,
		"takes a snapshot when only a Go migration has not run":                            `DELETE FROM goose_db_version WHERE version_id = 107`,
		"takes a snapshot when the database is many versions old":                          `DELETE FROM goose_db_version WHERE version_id > 1`,
		"takes a snapshot when one has not run and the database has one the program lacks": `UPDATE goose_db_version SET version_id = 99999 WHERE version_id = (SELECT max(version_id) FROM goose_db_version)`,
		"takes a snapshot when it cannot read what has run":                                `ALTER TABLE goose_db_version RENAME COLUMN version_id TO unreadable`,
	} {
		t.Run(name, func(t *testing.T) {
			db, dbPath := backupTestMigratedDB(t)
			if _, err := db.Exec(change); err != nil {
				t.Fatalf("prepare database: %v", err)
			}

			backupBeforeMigrations(db, dbPath, time.Date(2026, 9, 8, 15, 16, 17, 0, time.UTC), "server-start-sha")

			want := []string{
				"officraft-20260908-151617-premigration.db",
				"officraft-20260908-151617-premigration.db.git-sha",
			}
			if got := backupTestListDir(t, backupDirFor(dbPath)); !reflect.DeepEqual(got, want) {
				t.Errorf("backup directory after boot = %q, want %q", got, want)
			}
		})
	}

	t.Run("continues without publishing when the snapshot fails", func(t *testing.T) {
		db, dbPath := backupTestSeedDB(t, 0)
		if err := db.Close(); err != nil {
			t.Fatalf("close database: %v", err)
		}
		backupBeforeMigrations(db, dbPath, time.Date(2026, 9, 8, 16, 0, 0, 0, time.UTC), "server-start-sha")
		entries, err := backupFilesIn(backupDirFor(dbPath))
		if err != nil {
			t.Fatalf("list failed pre-migration backups: %v", err)
		}
		if len(entries) != 0 {
			t.Errorf("published backups after failure = %d, want 0", len(entries))
		}
	})
}

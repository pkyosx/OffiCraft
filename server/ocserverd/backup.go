package main

// backup.go — the database backup engine: one implementation, several triggers,
// so the path verified by hand is the one that runs unattended:
//
//	①  `ocserverd backup` (cmdBackup, migrate.go) — by hand.
//	②  the serve cadence (startBackupCadence) — always mounted.
//	③  before goose migrations, when there are any to run (backupBeforeMigrations).
//	④  (not in this file) the cockpit's manual-backup button, which calls the
//	    same runDatabaseBackup.
//
// Backups live on the SAME MACHINE as the database: they cover a corrupt file or
// a bad migration, not losing the machine (off-machine backup is a separate
// ticket).

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	// backupCadence is how often the loop WAKES, not how often it backs up: a
	// short tick lets a server that was down over a backup window take one
	// shortly after boot.
	backupCadence = 15 * time.Minute

	// The interval between scheduled backups is the backup_interval_secs
	// setting (liveBackupInterval). It also sets the stale/never-ran alarm
	// (backupStaleAfter) and the cockpit's "next backup" estimate, so a change
	// moves both. Once a day is the owner's default: a station with no row
	// keeps it.
	backupIntervalSecsDefault = 86400
	minBackupIntervalSecs     = 3600
	maxBackupIntervalSecs     = 7 * 86400

	// backupRetainDefault is the owner's ruling; do not change it without
	// asking. Only a station with no backup.retain row gets it: a row the owner
	// saved keeps its number.
	backupRetainDefault = 2

	// Floor 1: zero would delete the snapshot just taken. Ceiling 20: N is a disk
	// budget (one snapshot's size × 2 pools × N, and the snapshot grows with the
	// database); past it the knob recreates the unbounded growth retention exists
	// to end.
	minBackupRetain = 1
	maxBackupRetain = 20

	backupFreeSpaceFactor = 3

	backupStaleFactor = 2

	backupFilePrefix   = "officraft-"
	backupFileSuffix   = ".db"
	backupGitSHASuffix = ".git-sha"
)

type backupReason string

const (
	backupReasonManual       backupReason = "manual"
	backupReasonScheduled    backupReason = "scheduled"
	backupReasonPreMigration backupReason = "premigration"
)

type backupPool string

const (
	backupPoolRoutine backupPool = "routine"

	// backupPoolPreMigration has its own quota because it is the only retreat
	// from a bad migration: in one shared pool, five manual snapshots taken while
	// investigating the breakage evicted it within minutes.
	backupPoolPreMigration backupPool = "premigration"
)

// backupPoolOf sends an unrecognised label to the routine pool: a pool per
// unknown label would let a typo create a directory that nothing rotates.
func backupPoolOf(name string) backupPool {
	if backupReasonIn(name) == backupReasonPreMigration {
		return backupPoolPreMigration
	}
	return backupPoolRoutine
}

func backupReasonIn(name string) backupReason {
	rest := strings.TrimSuffix(strings.TrimPrefix(name, backupFilePrefix), backupFileSuffix)
	for _, reason := range []backupReason{backupReasonScheduled, backupReasonManual, backupReasonPreMigration} {
		if strings.HasSuffix(rest, "-"+string(reason)) {
			return reason
		}
	}
	parts := strings.Split(rest, "-")
	if len(parts) < 3 {
		return ""
	}
	return backupReason(strings.Join(parts[2:], "-"))
}

func backupDirFor(dbPath string) string         { return filepath.Join(filepath.Dir(dbPath), "backups") }
func backupTrashFor(dbPath string) string       { return filepath.Join(filepath.Dir(dbPath), "trash") }
func backupGitSHAPath(backupPath string) string { return backupPath + backupGitSHASuffix }

func isEngineBackupGitSHAMetadata(name string) bool {
	return strings.HasSuffix(name, backupGitSHASuffix) && isEngineBackup(strings.TrimSuffix(name, backupGitSHASuffix))
}

func readBackupGitSHA(backupPath string) *string {
	raw, err := os.ReadFile(backupGitSHAPath(backupPath))
	if err != nil {
		return nil
	}
	sha := strings.TrimSpace(string(raw))
	if sha == "" {
		return nil
	}
	return &sha
}

func removeBackupGitSHA(backupPath string) error {
	err := os.Remove(backupGitSHAPath(backupPath))
	if os.IsNotExist(err) {
		return nil
	}
	return err
}

type backupResult struct {
	Path     string
	Bytes    int64
	Took     time.Duration
	Deleted  []string
	Reaped   int
	Skipped  string
	Reason   backupReason
	Stale    bool
	StaleAge string
}

// freeBytesAt is a var so a test can stand in a full disk.
var freeBytesAt = func(dir string) (int64, bool) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(dir, &st); err != nil {
		return 0, false
	}
	return int64(st.Bavail) * int64(st.Bsize), true
}

// isEngineBackup: a snapshot file this engine wrote and rotates. The disk
// usage breakdown counts exactly these as backups.
func isEngineBackup(name string) bool {
	return strings.HasPrefix(name, backupFilePrefix) && strings.HasSuffix(name, backupFileSuffix)
}

// backupFilesIn is the whole reach of rotation and the trash reaper. The
// hand-made `officraft.db.bak-pre-*` snapshots that predate this engine must
// stay invisible to it: never counted, never deleted.
func backupFilesIn(dir string) ([]os.DirEntry, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var mine []os.DirEntry
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		if isEngineBackup(e.Name()) {
			mine = append(mine, e)
		}
	}
	// Sort by NAME (fixed-width stamp), not mtime: a copy or restore rewrites
	// mtime, and a deleter sorting by a rewritable key can delete the newest file.
	sort.Slice(mine, func(i, j int) bool { return mine[i].Name() > mine[j].Name() })
	return mine, nil
}

func backupPoolInventory(dbPath string) []BackupPoolInventoryDTO {
	dir := backupDirFor(dbPath)
	files, err := backupFilesIn(dir)
	if errors.Is(err, os.ErrNotExist) {
		files, err = nil, nil
	}

	pools := []backupPool{backupPoolRoutine, backupPoolPreMigration}
	if err != nil {
		var unavailableFiles []BackupFileInventoryDTO
		backups := &unavailableFiles
		return []BackupPoolInventoryDTO{
			{Pool: BackupPoolInventoryDTOPool(pools[0]), Backups: backups},
			{Pool: BackupPoolInventoryDTOPool(pools[1]), Backups: backups},
		}
	}

	filesByPool := map[backupPool][]os.DirEntry{}
	for _, file := range files {
		pool := backupPoolOf(file.Name())
		filesByPool[pool] = append(filesByPool[pool], file)
	}

	result := make([]BackupPoolInventoryDTO, 0, len(pools))
	for _, pool := range pools {
		poolFiles := filesByPool[pool]
		count := len(poolFiles)
		var oldest *float64
		for _, file := range poolFiles {
			stamp, ok := parseBackupStamp(file.Name())
			if !ok || (oldest != nil && !stamp.Before(time.Unix(int64(*oldest), 0))) {
				continue
			}
			value := epochOf(stamp)
			oldest = &value
		}
		result = append(result, BackupPoolInventoryDTO{
			Pool:           BackupPoolInventoryDTOPool(pool),
			BackupCount:    &count,
			OldestBackupTs: oldest,
			Backups:        backupFileInventory(dir, poolFiles),
		})
	}
	return result
}

func backupFileInventory(dir string, files []os.DirEntry) *[]BackupFileInventoryDTO {
	backups := make([]BackupFileInventoryDTO, 0, len(files))
	for _, file := range files {
		var backupTS *float64
		if stamp, ok := parseBackupStamp(file.Name()); ok {
			value := epochOf(stamp)
			backupTS = &value
		}
		backups = append(backups, BackupFileInventoryDTO{
			BackupTs:     backupTS,
			BackupType:   BackupFileInventoryDTOBackupType(backupReasonIn(file.Name())),
			ServerGitSha: readBackupGitSHA(filepath.Join(dir, file.Name())),
		})
	}
	return &backups
}

func newestBackupTime(dir string) (time.Time, bool) {
	files, err := backupFilesIn(dir)
	if err != nil || len(files) == 0 {
		return time.Time{}, false
	}
	return parseBackupStamp(files[0].Name())
}

func parseBackupStamp(name string) (time.Time, bool) {
	rest := strings.TrimPrefix(name, backupFilePrefix)
	rest = strings.TrimSuffix(rest, backupFileSuffix)
	parts := strings.Split(rest, "-")
	if len(parts) < 2 {
		return time.Time{}, false
	}
	ts, err := time.Parse("20060102-150405", parts[0]+"-"+parts[1])
	if err != nil {
		return time.Time{}, false
	}
	return ts.UTC(), true
}

func backupFileName(now time.Time, reason backupReason) string {
	return fmt.Sprintf("%s%s-%s%s", backupFilePrefix, now.UTC().Format("20060102-150405"), reason, backupFileSuffix)
}

// backupDB is *sql.DB for the one-shots and boot, which run before anything
// else can hold the write connection, and the DAL's writePool for serve's cadence.
type backupDB interface {
	Exec(query string, args ...any) (sql.Result, error)
	QueryRow(query string, args ...any) *sql.Row
}

func runDatabaseBackup(db backupDB, dbPath string, reason backupReason, now time.Time, retain int, serverGitSHA string) (backupResult, error) {
	res := backupResult{Reason: reason}
	dir := backupDirFor(dbPath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return res, fmt.Errorf("create backup dir: %w", err)
	}
	// Before the free-space check: the leftovers are what ate the space.
	clearInterruptedBackups(dir)

	// Deliberately counts backups of EVERY reason (newestBackupTime), unlike
	// backupTick and backup_health.go, which count scheduled ones only: this asks
	// "was there any restorable snapshot?", not "is the schedule alive?".
	if newest, ok := newestBackupTime(dir); ok {
		age := now.Sub(newest)
		switch {
		case age < 0:
			res.Stale, res.StaleAge = true, "newest backup is stamped in the future"
		default:
			// An interval that could not be read leaves the flag unset: it only
			// feeds a warning, and a guessed interval would make that warning lie.
			if interval, ok := liveBackupInterval(db); ok && age > backupStaleAfter(interval) {
				res.Stale, res.StaleAge = true, age.Round(time.Minute).String()
			}
		}
	} else {
		res.Stale, res.StaleAge = true, "no previous backup"
	}

	if info, err := os.Stat(dbPath); err == nil {
		if free, ok := freeBytesAt(dir); ok {
			if need := info.Size() * backupFreeSpaceFactor; free < need {
				res.Skipped = fmt.Sprintf("only %d MB free, want %d MB (db is %d MB)",
					free>>20, need>>20, info.Size()>>20)
				return res, nil
			}
		}
	}

	if unlock, err := lockBackupDir(dir, syscall.LOCK_SH); err != nil {
		log.Printf("[backup] WARNING could not mark %s as being written (%v); another process cannot see this backup in progress", dir, err)
	} else {
		defer unlock()
	}

	final := filepath.Join(dir, backupFileName(now, reason))
	partial := final + ".partial"
	metadata := backupGitSHAPath(final)
	metadataPartial := metadata + ".partial"
	_ = os.Remove(partial)
	_ = os.Remove(metadataPartial)

	started := time.Now()
	// VACUUM INTO is SQLite's online backup: it reads the "-wal" sidecar and
	// writes one consistent file, whereas a `cp` under WAL can silently omit the
	// latest commits. Readers keep going, but WRITERS wait the whole duration:
	// this Exec holds the write pool's only connection (openSQLite caps it at 1).
	if _, err := db.Exec(`VACUUM INTO ?`, partial); err != nil {
		_ = os.Remove(partial)
		_ = os.Remove(metadataPartial)
		return res, fmt.Errorf("vacuum into %s: %w", partial, err)
	}
	res.Took = time.Since(started)
	metadataReady := false
	version := strings.TrimSpace(serverGitSHA)
	if version != "" && version != "unknown" {
		if err := os.WriteFile(metadataPartial, []byte(version+"\n"), 0o600); err != nil {
			log.Printf("[backup] WARNING could not write git SHA metadata for %s: %v", final, err)
			_ = os.Remove(metadataPartial)
		} else {
			metadataReady = true
		}
	}

	if err := os.Rename(partial, final); err != nil {
		_ = os.Remove(partial)
		_ = os.Remove(metadataPartial)
		return res, fmt.Errorf("publish backup: %w", err)
	}
	if metadataReady {
		if err := os.Rename(metadataPartial, metadata); err != nil {
			log.Printf("[backup] WARNING could not publish git SHA metadata for %s: %v", final, err)
			_ = os.Remove(metadataPartial)
			if err := removeBackupGitSHA(final); err != nil {
				log.Printf("[backup] WARNING could not clear stale git SHA metadata for %s: %v", final, err)
			}
		}
	} else if err := removeBackupGitSHA(final); err != nil {
		log.Printf("[backup] WARNING could not clear stale git SHA metadata for %s: %v", final, err)
	}
	if err := os.Chmod(final, 0o600); err != nil {
		log.Printf("[backup] could not tighten permissions on %s: %v", final, err)
	}
	if info, err := os.Stat(final); err == nil {
		res.Bytes = info.Size()
	}
	res.Path = final

	deleted, err := rotateBackups(dbPath, retain)
	if err != nil {
		log.Printf("[backup] rotation after %s failed: %v", final, err)
	}
	res.Deleted = deleted

	reaped, err := reapBackupTrash(dbPath)
	if err != nil {
		log.Printf("[backup] draining trash/ after %s failed: %v", final, err)
	}
	res.Reaped = reaped
	return res, nil
}

// liveBackupRetain reads the DATABASE, not the apiServer's settings: the CLI
// and pre-migration triggers run with no apiServer, and a cockpit PATCH takes
// effect on the next snapshot. The fallback is reachable only from the CLI
// triggers — `serve` refuses to boot on an out-of-range row (loadAuthSettings).
//
// A read that ran out of time answers 0, which rotateBackups treats as "delete
// nothing": the owner's number is unknown this round, and deleting by the
// default could remove backups the owner chose to keep.
func liveBackupRetain(db backupDB) int {
	if db == nil {
		return backupRetainDefault
	}
	var raw string
	if err := db.QueryRow(`SELECT value FROM setting WHERE key = ?`, settingBackupRetain).Scan(&raw); err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			log.Printf("[backup] could not read the retain setting in time (%v); deleting no old backups this round", err)
			return 0
		}
		return backupRetainDefault
	}
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || n < minBackupRetain || n > maxBackupRetain {
		return backupRetainDefault
	}
	return n
}

// liveBackupInterval reads the DATABASE for the same reason as
// liveBackupRetain, so a cockpit PATCH reaches the cadence loop at its next
// wake without a restart. A missing, unreadable or out-of-range row reads as
// the default.
//
// A read that ran out of time answers ok=false instead of the default: on a
// station set to 7 days, a 24h stand-in would call a 2-day-old backup overdue
// and start a snapshot on the very connection that just stalled.
func liveBackupInterval(db backupDB) (interval time.Duration, ok bool) {
	if db == nil {
		return backupIntervalSecsDefault * time.Second, true
	}
	var raw string
	if err := db.QueryRow(`SELECT value FROM setting WHERE key = ?`, settingBackupIntervalSecs).Scan(&raw); err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			log.Printf("[backup] could not read the interval setting in time (%v); not judging whether a backup is due this round", err)
			return 0, false
		}
		return backupIntervalSecsDefault * time.Second, true
	}
	return backupIntervalFromSetting(&raw), true
}

func backupIntervalFromSetting(raw *string) time.Duration {
	if raw == nil {
		return backupIntervalSecsDefault * time.Second
	}
	n, ok := parseBackupIntervalSecs(*raw)
	if !ok {
		return backupIntervalSecsDefault * time.Second
	}
	return time.Duration(n) * time.Second
}

// parseBackupIntervalSecs is shared by boot (which refuses a bad row) and the
// live readers (which fall back), so both agree on what a bad row is.
func parseBackupIntervalSecs(raw string) (int, bool) {
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || !backupIntervalInRange(n) {
		return 0, false
	}
	return n, true
}

func rotateBackups(dbPath string, keep int) ([]string, error) {
	dir := backupDirFor(dbPath)
	files, err := backupFilesIn(dir)
	if err != nil {
		return nil, err
	}
	if keep < 1 {
		return nil, nil
	}
	pools := map[backupPool][]os.DirEntry{}
	for _, e := range files {
		pool := backupPoolOf(e.Name())
		pools[pool] = append(pools[pool], e)
	}

	var overdue []os.DirEntry
	for _, inPool := range pools {
		if len(inPool) > keep {
			overdue = append(overdue, inPool[keep:]...)
		}
	}
	if len(overdue) == 0 {
		return nil, nil
	}
	sort.Slice(overdue, func(i, j int) bool { return overdue[i].Name() > overdue[j].Name() })

	var deleted []string
	for _, e := range overdue {
		path := filepath.Join(dir, e.Name())
		if err := os.Remove(path); err != nil {
			return deleted, fmt.Errorf("retire %s: %w", e.Name(), err)
		}
		if err := removeBackupGitSHA(path); err != nil {
			return deleted, fmt.Errorf("retire metadata for %s: %w", e.Name(), err)
		}
		deleted = append(deleted, e.Name())
	}
	return deleted, nil
}

// reapBackupTrash drains `trash/`, the backlog left by the old move-based
// rotation. Nothing else ever reads trash/ (the warden's purgeTrash refuses this
// path), so never point an eviction at it again. No keep-newest quota here:
// every file in it was already judged beyond N.
//
// The trash path is LSTAT'd and a symlink refused: os.ReadDir follows a
// symlinked `trash -> backups`, and this loop would empty the live backups
// (measured). Same guard as G5 in cli/ocwarden/trash.go (purgeTrash).
func reapBackupTrash(dbPath string) (int, error) {
	trash := backupTrashFor(dbPath)
	if info, err := os.Lstat(trash); err == nil && info.Mode()&os.ModeSymlink != 0 {
		log.Printf("[backup] REFUSED to reclaim the legacy trash backlog: %q is a symlink — refusing to follow it out of the data directory", trash)
		return 0, nil
	}
	files, err := backupFilesIn(trash)
	if err != nil {
		if os.IsNotExist(err) {
			return 0, nil
		}
		return 0, err
	}
	reaped := 0
	for _, e := range files {
		path := filepath.Join(trash, e.Name())
		if err := os.Remove(path); err != nil {
			return reaped, fmt.Errorf("reap trash/%s: %w", e.Name(), err)
		}
		if err := removeBackupGitSHA(path); err != nil {
			return reaped, fmt.Errorf("reap trash metadata for %s: %w", e.Name(), err)
		}
		reaped++
	}
	entries, err := os.ReadDir(trash)
	if err != nil {
		return reaped, err
	}
	for _, e := range entries {
		if !e.IsDir() && isEngineBackupGitSHAMetadata(e.Name()) {
			if err := os.Remove(filepath.Join(trash, e.Name())); err != nil {
				return reaped, fmt.Errorf("reap orphan trash metadata %s: %w", e.Name(), err)
			}
		}
	}
	return reaped, nil
}

func logBackupOutcome(res backupResult, err error) {
	if res.Stale && res.StaleAge != "" {
		log.Printf("[backup] WARNING newest existing backup was stale (%s) — this studio had no recent retreat point", res.StaleAge)
	}
	switch {
	case err != nil:
		log.Printf("[backup] FAILED (%s): %v — THERE IS NO NEW RETREAT POINT", res.Reason, err)
	case res.Skipped != "":
		log.Printf("[backup] SKIPPED (%s): %s — no new retreat point was created", res.Reason, res.Skipped)
	default:
		log.Printf("[backup] ok (%s): %s (%d MB in %s)", res.Reason, filepath.Base(res.Path), res.Bytes>>20, res.Took.Round(time.Millisecond))
		if len(res.Deleted) > 0 {
			log.Printf("[backup] DELETED %d backup(s) past the retention limit: %s", len(res.Deleted), strings.Join(res.Deleted, ", "))
		}
		if res.Reaped > 0 {
			log.Printf("[backup] reclaimed %d file(s) from the legacy trash/ backlog", res.Reaped)
		}
	}
}

func startBackupCadence(db backupDB, dbPath string, tick time.Duration, health *backupHealthMonitor, serverGitSHA string) {
	go func() {
		for {
			time.Sleep(tick)
			surviveLockInTx("backup cadence", func() { backupTick(db, dbPath, time.Now(), health, serverGitSHA) })
		}
	}()
}

// backupTick asks newestScheduledBackup, not newestBackupTime: counting every
// reason let each pre-migration snapshot defer the schedule by a full interval
// (a 14h hole, three times in three days).
func backupTick(db backupDB, dbPath string, now time.Time, health *backupHealthMonitor, serverGitSHA string) (taken bool) {
	// newestScheduledBackup is asked as of `now`, so it never returns a future
	// stamp: `< interval` is true for every negative age, and one
	// future-stamped file would stop backups forever.
	if newest, ok := newestScheduledBackup(dbPath, now); ok {
		interval, known := liveBackupInterval(db)
		if !known || now.Sub(newest) < interval {
			return false
		}
	}
	res, err := runDatabaseBackup(db, dbPath, backupReasonScheduled, now, liveBackupRetain(db), serverGitSHA)
	logBackupOutcome(res, err)
	health.noteScheduledOutcome(res, err, now)
	return err == nil && res.Skipped == ""
}

// backupBeforeMigrations must run BEFORE goose at both callers, cmdServe
// (server.go) and cmdMigrate (migrate.go): a snapshot taken after `goose up` is
// a copy of the outcome, not a retreat from it. A check of either door must read
// the snapshot's contents (no goose_db_version), not just that a file appeared;
// a third caller needs its own check.
//
// With no migration to run it takes no snapshot, because the station does not
// answer until the snapshot is done. The owner accepted the cost: after such an
// update the newest retreat is the last scheduled or manual backup. When it
// cannot tell, it takes the snapshot.
//
// It is also the boot-time cleanup of an interrupted backup's leftovers for
// both callers, run before the size check because an empty database takes no
// backup that would clear them, and synchronously before the snapshot so the
// two cannot race.
func backupBeforeMigrations(db *sql.DB, dbPath string, now time.Time, serverGitSHA string) {
	clearInterruptedBackups(backupDirFor(dbPath))
	info, err := os.Stat(dbPath)
	if err != nil || info.Size() == 0 {
		return
	}
	pending, err := hasPendingMigrations(db)
	if err != nil {
		log.Printf("[backup] could not tell whether migrations are pending (%v); taking the pre-migration backup", err)
	} else if !pending {
		log.Printf("[backup] no migrations to run; no pre-migration backup taken")
		return
	}
	res, err := runDatabaseBackup(db, dbPath, backupReasonPreMigration, now, liveBackupRetain(db), serverGitSHA)
	logBackupOutcome(res, err)
	if err != nil || res.Skipped != "" {
		log.Printf("[backup] proceeding with migrations WITHOUT a fresh pre-migration backup")
	}
}

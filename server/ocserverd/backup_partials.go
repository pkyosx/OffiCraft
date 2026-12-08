package main

import (
	"errors"
	"log"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// A backup killed mid-VACUUM (restart, upgrade re-exec) leaves these behind
// under a name no later run reuses, so they would otherwise stay forever.
var interruptedBackupSuffixes = []string{
	".partial",
	".partial-journal",
	backupGitSHASuffix + ".partial",
}

// isInterruptedBackupFile accepts only the exact names runDatabaseBackup
// writes on the way to a snapshot. A loose "*.partial" match would delete
// files someone put in backups/ by hand.
func isInterruptedBackupFile(name string) bool {
	for _, suffix := range interruptedBackupSuffixes {
		if base, ok := strings.CutSuffix(name, suffix); ok && isStationBackupName(base) {
			return true
		}
	}
	return false
}

func isStationBackupName(name string) bool {
	stamp, ok := parseBackupStamp(name)
	if !ok {
		return false
	}
	for _, reason := range []backupReason{backupReasonScheduled, backupReasonManual, backupReasonPreMigration} {
		if backupFileName(stamp, reason) == name {
			return true
		}
	}
	return false
}

// lockBackupDir flocks the backup directory itself. A writer holds LOCK_SH
// while its .partial exists; the cleanup deletes only under LOCK_EX|LOCK_NB.
// That covers a second ocserverd process (`ocserverd backup` or `migrate`
// while serve runs) as well as this one. The kernel drops the lock when a
// writer dies or re-execs (Go opens with close-on-exec), so a killed backup
// never blocks the cleanup of its own leftovers.
func lockBackupDir(dir string, how int) (unlock func(), err error) {
	f, err := os.Open(dir)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), how); err != nil {
		_ = f.Close()
		return nil, err
	}
	return func() { _ = f.Close() }, nil
}

func clearInterruptedBackups(dir string) {
	unlock, err := lockBackupDir(dir, syscall.LOCK_EX|syscall.LOCK_NB)
	switch {
	case errors.Is(err, os.ErrNotExist):
		return
	case errors.Is(err, syscall.EWOULDBLOCK):
		log.Printf("[backup] another backup is being written in %s; leaving partial files for a later run", dir)
		return
	case err != nil:
		log.Printf("[backup] WARNING could not check %s for partial files of an interrupted backup: %v", dir, err)
		return
	}
	defer unlock()

	entries, err := os.ReadDir(dir)
	if err != nil {
		log.Printf("[backup] WARNING could not list %s for partial files of an interrupted backup: %v", dir, err)
		return
	}
	var removed []string
	for _, e := range entries {
		if !e.Type().IsRegular() || !isInterruptedBackupFile(e.Name()) {
			continue
		}
		if err := os.Remove(filepath.Join(dir, e.Name())); err != nil {
			log.Printf("[backup] WARNING could not remove %s left by an interrupted backup: %v", e.Name(), err)
			continue
		}
		removed = append(removed, e.Name())
	}
	if len(removed) > 0 {
		log.Printf("[backup] removed %d file(s) left by an interrupted backup: %s", len(removed), strings.Join(removed, ", "))
	}
}

package main

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// server/ocserverd/logrotate.go is a copy of this file (a separate Go module);
// change both together.

const rotatedLogDateLayout = "2006-01-02"

// dailyLog is a log file the service manager (launchd StandardOutPath,
// systemd StandardOutput=append:) opened and handed to this process as the
// listed descriptors. Nothing but this process writes to it, so only this
// process can rotate it without a restart.
type dailyLog struct {
	path string
	fds  []int
}

type logRotator struct {
	logs []dailyLog
	// No rotation before this time.
	notBefore time.Time
	// birthTime is when the file was created, where the OS records it.
	birthTime func(fs.FileInfo) (time.Time, bool)
	open      func(path string, perm fs.FileMode) (*os.File, error)
	dup       func(oldfd, newfd int) error
	logf      func(format string, args ...any)
}

func openLogForAppend(path string, perm fs.FileMode) (*os.File, error) {
	return os.OpenFile(path, os.O_WRONLY|os.O_APPEND|os.O_CREATE, perm)
}

// check rotates each log once per local day and deletes rotated copies older
// than keepDays. A log none of whose descriptors is open on the file at its
// path or on one of its rotated copies (a terminal, a pipe, another install
// layout) is left alone, rotated copies included.
func (r logRotator) check(now time.Time, keepDays int) {
	if now.Before(r.notBefore) {
		return
	}
	today := calendarDay(now)
	for _, l := range r.logs {
		info, err := os.Stat(l.path)
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		current, _ := fileIDOf(info)
		copies := map[fileID]bool{}
		for _, c := range rotatedCopies(l.path) {
			copies[c.id] = true
		}
		var onLog, stranded []int
		for _, fd := range l.fds {
			id, ok := fdFileID(fd)
			switch {
			case !ok:
			case id == current:
				onLog = append(onLog, fd)
			case copies[id]:
				stranded = append(stranded, fd)
			}
		}
		switch {
		case len(stranded) > 0:
			r.reattach(l.path, info, stranded)
		case len(onLog) == 0:
			continue
		case r.due(l.path, info, today):
			r.rotate(l.path, info, onLog, today)
		}
		r.prune(l, today, keepDays)
	}
}

// due: the copy named for yesterday is the record that today's file was
// already started, so a restart later the same day does not rotate again. A
// file created today (a fresh install) has nothing from an earlier day yet.
// Where the OS does not record a creation time (Linux), a file older than the
// process with no copy for yesterday is rotated at the first eligible check.
func (r logRotator) due(path string, info fs.FileInfo, today time.Time) bool {
	if _, err := os.Lstat(rotatedLogPath(path, today.AddDate(0, 0, -1))); !errors.Is(err, fs.ErrNotExist) {
		return false
	}
	if r.birthTime != nil {
		if born, ok := r.birthTime(info); ok && !calendarDay(born).Before(today) {
			return false
		}
	}
	return true
}

// rotate names the current file for yesterday, the last day it covers (a log
// that predates rotation covers more days than that, all under one name), and
// points the descriptors at a fresh file, so later writes, a panic included,
// land in the new one.
func (r logRotator) rotate(path string, info fs.FileInfo, fds []int, today time.Time) {
	rotated := rotatedLogPath(path, today.AddDate(0, 0, -1))
	if err := os.Rename(path, rotated); err != nil {
		r.logf("[logrotate] WARNING could not rename %s: %v", path, err)
		return
	}
	fresh, err := r.open(path, info.Mode().Perm())
	if err != nil {
		// Put the file back: left renamed, every write would keep landing in a
		// file named for a day that is over.
		_ = os.Rename(rotated, path)
		r.logf("[logrotate] WARNING could not open a new %s: %v", path, err)
		return
	}
	defer fresh.Close()
	if failed := r.moveFDs(fresh, path, fds); len(failed) > 0 {
		r.logf("[logrotate] ERROR descriptors %v still write to %s, not the new %s; the next check tries again", failed, filepath.Base(rotated), path)
		return
	}
	r.logf("[logrotate] %s rotated; earlier lines are in %s", path, filepath.Base(rotated))
}

// reattach retries moving descriptors that a failed dup left on a rotated copy
// onto the file at path.
func (r logRotator) reattach(path string, info fs.FileInfo, fds []int) {
	f, err := r.open(path, info.Mode().Perm())
	if err != nil {
		r.logf("[logrotate] WARNING could not open %s: %v", path, err)
		return
	}
	defer f.Close()
	if failed := r.moveFDs(f, path, fds); len(failed) > 0 {
		r.logf("[logrotate] ERROR descriptors %v still write to a rotated copy of %s; the next check tries again", failed, path)
		return
	}
	r.logf("[logrotate] descriptors %v moved back to %s", fds, path)
}

// moveFDs points fds at f and returns those that, by Fstat, do not refer to it
// afterwards.
func (r logRotator) moveFDs(f *os.File, path string, fds []int) (failed []int) {
	var want fileID
	info, err := f.Stat()
	ok := err == nil
	if ok {
		want, ok = fileIDOf(info)
	}
	for _, fd := range fds {
		if err := r.dup(int(f.Fd()), fd); err != nil {
			r.logf("[logrotate] WARNING could not move descriptor %d to %s: %v", fd, path, err)
		}
		if got, gotOK := fdFileID(fd); !ok || !gotOK || got != want {
			failed = append(failed, fd)
		}
	}
	return failed
}

func (r logRotator) prune(l dailyLog, today time.Time, keepDays int) {
	if keepDays <= 0 {
		return
	}
	// A descriptor a failed dup left behind still writes to its copy.
	held := map[fileID]bool{}
	for _, fd := range l.fds {
		if id, ok := fdFileID(fd); ok {
			held[id] = true
		}
	}
	oldestKept := today.AddDate(0, 0, -keepDays)
	for _, c := range rotatedCopies(l.path) {
		if !c.day.Before(oldestKept) || held[c.id] {
			continue
		}
		if err := os.Remove(c.path); err != nil {
			r.logf("[logrotate] WARNING could not delete %s: %v", filepath.Base(c.path), err)
		}
	}
}

type rotatedCopy struct {
	path string
	day  time.Time
	id   fileID
}

// rotatedCopies lists the regular files named <path>.YYYY-MM-DD.
func rotatedCopies(path string) []rotatedCopy {
	dir, base := filepath.Split(path)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var copies []rotatedCopy
	for _, e := range entries {
		suffix, ok := strings.CutPrefix(e.Name(), base+".")
		if !ok || !e.Type().IsRegular() {
			continue
		}
		day, err := time.Parse(rotatedLogDateLayout, suffix)
		if err != nil || day.Format(rotatedLogDateLayout) != suffix {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		if id, ok := fileIDOf(info); ok {
			copies = append(copies, rotatedCopy{path: filepath.Join(dir, e.Name()), day: day, id: id})
		}
	}
	return copies
}

func rotatedLogPath(path string, day time.Time) string {
	return path + "." + day.Format(rotatedLogDateLayout)
}

// calendarDay is t's date on t's own clock, held at midnight UTC: a local
// midnight is not a safe stand-in, since a DST change can skip it and Go then
// normalizes it into the previous day.
func calendarDay(t time.Time) time.Time {
	y, m, d := t.Date()
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

type fileID struct{ dev, ino uint64 }

func fileIDOf(info fs.FileInfo) (fileID, bool) {
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return fileID{}, false
	}
	return fileID{uint64(st.Dev), uint64(st.Ino)}, true
}

// fdFileID identifies a descriptor's file by device and inode rather than by
// path: the path is where the file is now, while the descriptor follows the
// file through a rename.
func fdFileID(fd int) (fileID, bool) {
	var st syscall.Stat_t
	if err := syscall.Fstat(fd, &st); err != nil {
		return fileID{}, false
	}
	return fileID{uint64(st.Dev), uint64(st.Ino)}, true
}

package main

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"testing"
	"time"
	// The DST test needs America/Santiago whether or not the host has tzdata.
	_ "time/tzdata"
)

var logRotateTestZone = time.FixedZone("UTC+8", 8*3600)

// logRotateTestLog opens dir/serve.log for appending the way a service manager
// does and returns the file and its path; the file's descriptor plays the
// process's stdout.
func logRotateTestLog(t *testing.T, dir string) (*os.File, string) {
	t.Helper()
	path := filepath.Join(dir, "serve.log")
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { f.Close() })
	return f, path
}

func logRotateTestRotator(path string, fd int, born time.Time, logged *[]string) logRotator {
	return logRotator{
		logs:      []dailyLog{{path: path, fds: []int{fd}}},
		birthTime: func(fs.FileInfo) (time.Time, bool) { return born, !born.IsZero() },
		open:      openLogForAppend,
		dup:       dupOnto,
		logf: func(format string, args ...any) {
			*logged = append(*logged, fmt.Sprintf(format, args...))
		},
	}
}

func logRotateTestWrite(t *testing.T, f *os.File, s string) {
	t.Helper()
	if _, err := f.WriteString(s); err != nil {
		t.Fatal(err)
	}
}

func logRotateTestTouch(t *testing.T, dir string, names ...string) {
	t.Helper()
	for _, name := range names {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(name), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// logRotateTestDir reads every file in dir as name → content.
func logRotateTestDir(t *testing.T, dir string) map[string]string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, e := range entries {
		b, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			t.Fatal(err)
		}
		got[e.Name()] = string(b)
	}
	return got
}

func logRotateTestWant(t *testing.T, dir string, want map[string]string) {
	t.Helper()
	if got := logRotateTestDir(t, dir); !reflect.DeepEqual(got, want) {
		var names []string
		for n := range got {
			names = append(names, n)
		}
		sort.Strings(names)
		t.Fatalf("files in the log directory = %v\n%q\nwant\n%q", names, got, want)
	}
}

func TestLogRotator(t *testing.T) {
	now := time.Date(2026, 12, 9, 0, 30, 0, 0, logRotateTestZone)
	bornEarlier := time.Date(2026, 11, 20, 9, 0, 0, 0, logRotateTestZone)

	t.Run("on the first check of a new day the log is renamed for the previous day, and later writes through the same descriptor land in a fresh file at the original path", func(t *testing.T) {
		dir := t.TempDir()
		f, path := logRotateTestLog(t, dir)
		var logged []string
		r := logRotateTestRotator(path, int(f.Fd()), time.Date(2026, 12, 8, 10, 0, 0, 0, logRotateTestZone), &logged)
		logRotateTestWrite(t, f, "monday\n")

		r.check(now, 30)
		logRotateTestWrite(t, f, "tuesday\n")

		logRotateTestWant(t, dir, map[string]string{
			"serve.log":            "tuesday\n",
			"serve.log.2026-12-08": "monday\n",
		})
		if want := []string{"[logrotate] " + path + " rotated; earlier lines are in serve.log.2026-12-08"}; !reflect.DeepEqual(logged, want) {
			t.Fatalf("logged %q, want %q", logged, want)
		}
	})

	t.Run("later checks the same day, also from a restarted process, do not rotate again", func(t *testing.T) {
		dir := t.TempDir()
		f, path := logRotateTestLog(t, dir)
		var logged []string
		logRotateTestWrite(t, f, "monday\n")
		logRotateTestRotator(path, int(f.Fd()), bornEarlier, &logged).check(now, 30)
		logRotateTestWrite(t, f, "tuesday\n")

		logRotateTestRotator(path, int(f.Fd()), bornEarlier, &logged).check(now.Add(23*time.Hour), 30)
		logRotateTestWrite(t, f, "still tuesday\n")

		logRotateTestWant(t, dir, map[string]string{
			"serve.log":            "tuesday\nstill tuesday\n",
			"serve.log.2026-12-08": "monday\n",
		})
	})

	t.Run("the next day's check rotates again, naming the file for the day it was started", func(t *testing.T) {
		dir := t.TempDir()
		f, path := logRotateTestLog(t, dir)
		var logged []string
		r := logRotateTestRotator(path, int(f.Fd()), bornEarlier, &logged)
		logRotateTestWrite(t, f, "monday\n")
		r.check(now, 30)
		logRotateTestWrite(t, f, "tuesday\n")

		r.birthTime = func(fs.FileInfo) (time.Time, bool) { return now, true }
		r.check(now.Add(24*time.Hour), 30)
		logRotateTestWrite(t, f, "wednesday\n")

		logRotateTestWant(t, dir, map[string]string{
			"serve.log":            "wednesday\n",
			"serve.log.2026-12-08": "monday\n",
			"serve.log.2026-12-09": "tuesday\n",
		})
	})

	t.Run("a log created today is not rotated", func(t *testing.T) {
		dir := t.TempDir()
		f, path := logRotateTestLog(t, dir)
		var logged []string
		logRotateTestWrite(t, f, "fresh install\n")

		logRotateTestRotator(path, int(f.Fd()), now.Add(-10*time.Minute), &logged).check(now, 30)

		logRotateTestWant(t, dir, map[string]string{"serve.log": "fresh install\n"})
	})

	t.Run("where the OS records no creation time, a log with no copy for yesterday is rotated at the first check", func(t *testing.T) {
		dir := t.TempDir()
		f, path := logRotateTestLog(t, dir)
		var logged []string
		logRotateTestWrite(t, f, "months of lines\n")

		logRotateTestRotator(path, int(f.Fd()), time.Time{}, &logged).check(now, 30)

		logRotateTestWant(t, dir, map[string]string{
			"serve.log":            "",
			"serve.log.2026-12-08": "months of lines\n",
		})
	})

	t.Run("before notBefore nothing is rotated or deleted; at notBefore the log rotates", func(t *testing.T) {
		dir := t.TempDir()
		f, path := logRotateTestLog(t, dir)
		var logged []string
		logRotateTestWrite(t, f, "monday\n")
		logRotateTestTouch(t, dir, "serve.log.2026-01-01")
		r := logRotateTestRotator(path, int(f.Fd()), bornEarlier, &logged)
		r.notBefore = now

		r.check(now.Add(-time.Second), 30)
		logRotateTestWant(t, dir, map[string]string{
			"serve.log":            "monday\n",
			"serve.log.2026-01-01": "serve.log.2026-01-01",
		})

		r.check(now, 30)
		logRotateTestWant(t, dir, map[string]string{
			"serve.log":            "",
			"serve.log.2026-12-08": "monday\n",
		})
	})

	t.Run("when the descriptor is not open on the log (a terminal, another file), nothing is renamed or deleted", func(t *testing.T) {
		dir := t.TempDir()
		_, path := logRotateTestLog(t, dir)
		other, err := os.CreateTemp(t.TempDir(), "terminal")
		if err != nil {
			t.Fatal(err)
		}
		defer other.Close()
		logRotateTestTouch(t, dir, "serve.log.2026-01-01")
		var logged []string

		logRotateTestRotator(path, int(other.Fd()), bornEarlier, &logged).check(now, 30)

		logRotateTestWant(t, dir, map[string]string{
			"serve.log":            "",
			"serve.log.2026-01-01": "serve.log.2026-01-01",
		})
		if len(logged) != 0 {
			t.Fatalf("logged %q, want nothing", logged)
		}
	})

	t.Run("rotated copies dated more than keep-days before today are deleted; younger ones and files that only resemble a copy stay", func(t *testing.T) {
		dir := t.TempDir()
		f, path := logRotateTestLog(t, dir)
		var logged []string
		logRotateTestTouch(t, dir,
			"serve.log.2026-12-08",
			"serve.log.2026-11-09",
			"serve.log.2026-11-08",
			"serve.log.2025-06-30",
			"serve.log.2026-11-01.gz",
			"serve.log.2026-1-01",
			"serve.out.log.2026-01-01",
			"autodeploy.log.2026-01-01",
		)

		logRotateTestRotator(path, int(f.Fd()), bornEarlier, &logged).check(now, 30)

		logRotateTestWant(t, dir, map[string]string{
			"serve.log":                 "",
			"serve.log.2026-12-08":      "serve.log.2026-12-08",
			"serve.log.2026-11-09":      "serve.log.2026-11-09",
			"serve.log.2026-11-01.gz":   "serve.log.2026-11-01.gz",
			"serve.log.2026-1-01":       "serve.log.2026-1-01",
			"serve.out.log.2026-01-01":  "serve.out.log.2026-01-01",
			"autodeploy.log.2026-01-01": "autodeploy.log.2026-01-01",
		})
	})

	t.Run("keep-days 1 keeps only yesterday's copy", func(t *testing.T) {
		dir := t.TempDir()
		f, path := logRotateTestLog(t, dir)
		var logged []string
		logRotateTestWrite(t, f, "monday\n")
		logRotateTestTouch(t, dir, "serve.log.2026-12-07")

		logRotateTestRotator(path, int(f.Fd()), bornEarlier, &logged).check(now, 1)

		logRotateTestWant(t, dir, map[string]string{
			"serve.log":            "",
			"serve.log.2026-12-08": "monday\n",
		})
	})
	t.Run("in a zone whose clocks skip midnight, the first check of the day names the copy for the calendar day before", func(t *testing.T) {
		santiago, err := time.LoadLocation("America/Santiago")
		if err != nil {
			t.Fatal(err)
		}
		if m := time.Date(2026, 9, 6, 0, 0, 0, 0, santiago); m.Day() == 6 && m.Hour() == 0 {
			t.Fatalf("America/Santiago has a midnight on 2026-09-06 (%v); this test needs one that is skipped", m)
		}
		dir := t.TempDir()
		f, path := logRotateTestLog(t, dir)
		var logged []string
		logRotateTestWrite(t, f, "saturday\n")

		logRotateTestRotator(path, int(f.Fd()), time.Date(2026, 9, 1, 9, 0, 0, 0, santiago), &logged).
			check(time.Date(2026, 9, 6, 1, 30, 0, 0, santiago), 30)

		logRotateTestWant(t, dir, map[string]string{
			"serve.log":            "",
			"serve.log.2026-09-05": "saturday\n",
		})
	})

	t.Run("when opening the new file fails, the log gets its name back and later writes still land in it", func(t *testing.T) {
		dir := t.TempDir()
		f, path := logRotateTestLog(t, dir)
		var logged []string
		r := logRotateTestRotator(path, int(f.Fd()), bornEarlier, &logged)
		r.open = func(string, fs.FileMode) (*os.File, error) { return nil, errors.New("disk full") }
		logRotateTestWrite(t, f, "monday\n")

		r.check(now, 30)
		logRotateTestWrite(t, f, "still monday\n")

		logRotateTestWant(t, dir, map[string]string{"serve.log": "monday\nstill monday\n"})
		if want := []string{"[logrotate] WARNING could not open a new " + path + ": disk full"}; !reflect.DeepEqual(logged, want) {
			t.Fatalf("logged %q, want %q", logged, want)
		}
	})

	t.Run("when a descriptor cannot be moved to the new file, an error replaces the rotated line and the next check moves it", func(t *testing.T) {
		dir := t.TempDir()
		f, path := logRotateTestLog(t, dir)
		g, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0)
		if err != nil {
			t.Fatal(err)
		}
		defer g.Close()
		var logged []string
		r := logRotateTestRotator(path, int(f.Fd()), bornEarlier, &logged)
		r.logs[0].fds = []int{int(f.Fd()), int(g.Fd())}
		r.dup = func(oldfd, newfd int) error {
			if newfd == int(g.Fd()) {
				return errors.New("bad file descriptor")
			}
			return dupOnto(oldfd, newfd)
		}
		logRotateTestWrite(t, f, "monday\n")

		r.check(now, 30)
		logRotateTestWrite(t, f, "tuesday via f\n")
		logRotateTestWrite(t, g, "tuesday via g\n")

		logRotateTestWant(t, dir, map[string]string{
			"serve.log":            "tuesday via f\n",
			"serve.log.2026-12-08": "monday\ntuesday via g\n",
		})
		if want := []string{
			fmt.Sprintf("[logrotate] WARNING could not move descriptor %d to %s: bad file descriptor", g.Fd(), path),
			fmt.Sprintf("[logrotate] ERROR descriptors [%d] still write to serve.log.2026-12-08, not the new %s; the next check tries again", g.Fd(), path),
		}; !reflect.DeepEqual(logged, want) {
			t.Fatalf("logged %q, want %q", logged, want)
		}

		logged = nil
		r.dup = dupOnto
		r.check(now.Add(time.Hour), 30)
		logRotateTestWrite(t, g, "later via g\n")

		logRotateTestWant(t, dir, map[string]string{
			"serve.log":            "tuesday via f\nlater via g\n",
			"serve.log.2026-12-08": "monday\ntuesday via g\n",
		})
		if want := []string{fmt.Sprintf("[logrotate] descriptors [%d] moved back to %s", g.Fd(), path)}; !reflect.DeepEqual(logged, want) {
			t.Fatalf("logged %q, want %q", logged, want)
		}
	})

	t.Run("a rotated copy a descriptor still writes to is not deleted, however old", func(t *testing.T) {
		dir := t.TempDir()
		f, path := logRotateTestLog(t, dir)
		logRotateTestTouch(t, dir, "serve.log.2026-01-01", "serve.log.2026-01-02")
		g, err := os.OpenFile(filepath.Join(dir, "serve.log.2026-01-01"), os.O_WRONLY|os.O_APPEND, 0)
		if err != nil {
			t.Fatal(err)
		}
		defer g.Close()
		var logged []string
		r := logRotateTestRotator(path, int(f.Fd()), bornEarlier, &logged)
		r.logs[0].fds = []int{int(f.Fd()), int(g.Fd())}
		r.dup = func(int, int) error { return errors.New("bad file descriptor") }

		r.check(now, 30)

		logRotateTestWant(t, dir, map[string]string{
			"serve.log":            "",
			"serve.log.2026-01-01": "serve.log.2026-01-01",
		})
		if want := []string{
			fmt.Sprintf("[logrotate] WARNING could not move descriptor %d to %s: bad file descriptor", g.Fd(), path),
			fmt.Sprintf("[logrotate] ERROR descriptors [%d] still write to a rotated copy of %s; the next check tries again", g.Fd(), path),
		}; !reflect.DeepEqual(logged, want) {
			t.Fatalf("logged %q, want %q", logged, want)
		}
	})

	t.Run("a directory or a symlink named like an old rotated copy is not deleted", func(t *testing.T) {
		dir := t.TempDir()
		f, path := logRotateTestLog(t, dir)
		if err := os.Mkdir(filepath.Join(dir, "serve.log.2020-01-01"), 0o755); err != nil {
			t.Fatal(err)
		}
		target := filepath.Join(t.TempDir(), "elsewhere")
		logRotateTestTouch(t, filepath.Dir(target), "elsewhere")
		if err := os.Symlink(target, filepath.Join(dir, "serve.log.2020-01-02")); err != nil {
			t.Fatal(err)
		}
		var logged []string

		logRotateTestRotator(path, int(f.Fd()), bornEarlier, &logged).check(now, 30)

		for name, want := range map[string]fs.FileMode{"serve.log.2020-01-01": fs.ModeDir, "serve.log.2020-01-02": fs.ModeSymlink} {
			info, err := os.Lstat(filepath.Join(dir, name))
			if err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			if got := info.Mode().Type(); got != want {
				t.Fatalf("%s: type %v, want %v", name, got, want)
			}
		}
	})
}

func TestNewServeLogRotator(t *testing.T) {
	t.Run("serve.log under the station root, on stdout and stderr, rotates at a check 10 minutes after the start and not a second earlier", func(t *testing.T) {
		root := t.TempDir()
		dir := filepath.Join(root, "server", "log")
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		f, path := logRotateTestLog(t, dir)
		started := time.Date(2026, 12, 9, 0, 20, 0, 0, logRotateTestZone)

		r := newServeLogRotator(root, started)

		apiWantValue(t, "logs", any(r.logs), any([]dailyLog{{path: path, fds: []int{1, 2}}}))
		// The test's own stdout is not this file, so the file's descriptor stands in.
		r.logs[0].fds = []int{int(f.Fd())}
		r.birthTime = func(fs.FileInfo) (time.Time, bool) { return started.Add(-time.Hour), true }
		r.logf = func(string, ...any) {}
		logRotateTestWrite(t, f, "monday\n")

		r.check(started.Add(10*time.Minute-time.Second), 30)
		logRotateTestWant(t, dir, map[string]string{"serve.log": "monday\n"})

		r.check(started.Add(10*time.Minute), 30)
		logRotateTestWant(t, dir, map[string]string{"serve.log": "", "serve.log.2026-12-08": "monday\n"})
	})
}

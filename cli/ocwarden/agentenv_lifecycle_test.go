package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

// envLaunches runs the environment part of every member launch line in a real
// shell, against real files, and records what each launch read.
type envLaunches struct {
	h      *spawnHarness
	render string
	read   []string
	left   []bool
	// launches counts new-session calls, read or not.
	launches int
	// failAt is the launch (from 1) whose tmux call fails, so its line does not
	// run during the start.
	failAt int
	// late runs that line, as tmux does when it opens the session after the call
	// timed out; hasSession is what tmux says about the session until then.
	late       func()
	hasSession wardenRun
}

func newEnvLaunches(t *testing.T) (*envLaunches, SpawnDeps) {
	t.Helper()
	home := t.TempDir()
	workdir := filepath.Join(home, "m1")
	envFile := filepath.Join(t.TempDir(), "env")
	if err := os.WriteFile(envFile, []byte("FROM_ENV_FILE=still-here\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	h := newSpawnHarness()
	h.present = map[string]bool{filepath.Join(workdir, ".officraft-mod-loaded"): true}
	l := &envLaunches{h: h, render: filepath.Join(workdir, ".oc-env")}
	d := h.deps()
	d.Home, d.EnvFile = home, envFile
	d.WriteFile, d.MkdirAll, d.Remove = osWriteFile, os.MkdirAll, os.Remove
	d.Runner = funcRunner(func(name string, args ...string) (string, error) {
		if l.late != nil && slices.Contains(args, "has-session") {
			return l.hasSession.out, l.hasSession.err
		}
		out, err := h.runner.Run(name, args...)
		if !slices.Contains(args, "new-session") {
			return out, err
		}
		l.launches++
		line := args[len(args)-1]
		launch := func() {
			script := line[:strings.Index(line, "; exec ")] + `; printf %s "$FROM_ENV_FILE"`
			got, err := exec.Command("/bin/sh", "-c", script).Output()
			if err != nil {
				t.Fatalf("running the launch line's environment: %v", err)
			}
			_, statErr := os.Lstat(l.render)
			l.read, l.left = append(l.read, string(got)), append(l.left, statErr == nil)
		}
		if l.launches == l.failAt {
			l.late = launch
			return "", errors.New("server exited unexpectedly")
		}
		launch()
		return "", nil
	})
	return l, d
}

func TestMemberEnvRenderIsReadOnce(t *testing.T) {
	for _, runtimeName := range []string{"claude", "codex"} {
		t.Run("a "+runtimeName+" member gets its env and the file is gone", func(t *testing.T) {
			l, d := newEnvLaunches(t)
			d.CodexBin, d.WardenBin = "/usr/local/bin/codex", "/usr/local/bin/ocwarden"
			p := startParamsM1()
			p.Runtime = runtimeName
			if got := d.start(p); !got.OK {
				t.Fatalf("outcome = %+v, want OK", got)
			}
			if want := []string{"still-here"}; !reflect.DeepEqual(l.read, want) {
				t.Errorf("launches read %q, want %q", l.read, want)
			}
			if want := []bool{false}; !reflect.DeepEqual(l.left, want) {
				t.Errorf("file left behind after each launch = %v, want %v", l.left, want)
			}
		})
	}

	t.Run("the one restart after a mod that did not load gets the env too", func(t *testing.T) {
		l, d := newEnvLaunches(t)
		l.h.present = map[string]bool{}
		l.h.presentAt = map[string]time.Duration{filepath.Join(d.Home, "m1", ".officraft-mod-loaded"): 31 * time.Second}
		if got := d.start(startParamsM1()); !got.OK {
			t.Fatalf("outcome = %+v, want OK", got)
		}
		if want := []string{"still-here", "still-here"}; !reflect.DeepEqual(l.read, want) {
			t.Errorf("launches read %q, want %q", l.read, want)
		}
		if want := []bool{false, false}; !reflect.DeepEqual(l.left, want) {
			t.Errorf("file left behind after each launch = %v, want %v", l.left, want)
		}
	})

	for _, tc := range []struct {
		name   string
		failAt int
	}{{"the first launch", 1}, {"the restart", 2}} {
		failedStart := func(t *testing.T, hasSession wardenRun) *envLaunches {
			t.Helper()
			l, d := newEnvLaunches(t)
			l.h.present, l.failAt, l.hasSession = map[string]bool{}, tc.failAt, hasSession
			if got := d.start(startParamsM1()); got.OK {
				t.Fatalf("outcome = %+v, want a failed start", got)
			}
			if l.launches != tc.failAt {
				t.Fatalf("launches = %d, want %d", l.launches, tc.failAt)
			}
			return l
		}

		t.Run("when tmux refuses "+tc.name+" and has no session, the file is removed", func(t *testing.T) {
			l := failedStart(t, wardenRun{err: errors.New("can't find session: member-m1")})
			if _, err := os.Lstat(l.render); !os.IsNotExist(err) {
				t.Errorf("env file after the failed start: %v, want it gone", err)
			}
		})

		for name, hasSession := range map[string]wardenRun{
			"tmux has the session":    {},
			"tmux still does not say": {err: errors.New("timed out")},
		} {
			t.Run("when the tmux call for "+tc.name+" times out and "+name+", a session that opens later still gets the env", func(t *testing.T) {
				l := failedStart(t, hasSession)
				l.late()
				if got := l.read[len(l.read)-1]; got != "still-here" {
					t.Errorf("the late launch read %q, want %q", got, "still-here")
				}
				if l.left[len(l.left)-1] {
					t.Error("the late launch left the file behind")
				}
			})
		}
	}
}

func TestSweepStaleAgentEnvs(t *testing.T) {
	now := time.Date(2026, 12, 31, 20, 0, 0, 0, time.UTC)
	home := t.TempDir()
	put := func(rel string, age time.Duration) {
		t.Helper()
		path := filepath.Join(home, rel)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("export K=secret\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, now.Add(-age), now.Add(-age)); err != nil {
			t.Fatal(err)
		}
	}
	old := 48 * time.Hour
	put("ow-left/.oc-env", old)
	put("m-active/.oc-env", time.Hour+time.Second)
	put("m-starting/.oc-env", time.Hour)
	put("m-active/.oc-token", old)
	put("m-active/officraft-mcp.json", old)
	put("m-active/work/repo/.oc-env", old)
	put(".oc-env", old)
	outside := filepath.Join(t.TempDir(), "elsewhere")
	if err := os.WriteFile(outside, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(home, "m-link"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(home, "m-link", ".oc-env")); err != nil {
		t.Fatal(err)
	}

	var logs []string
	sweepStaleAgentEnvs(home, now, func(format string, a ...any) { logs = append(logs, format) })

	var left []string
	err := filepath.WalkDir(home, func(path string, e os.DirEntry, err error) error {
		if err == nil && !e.IsDir() {
			rel, _ := filepath.Rel(home, path)
			left = append(left, rel)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{".oc-env", "m-active/.oc-token", "m-active/officraft-mcp.json",
		"m-active/work/repo/.oc-env", "m-link/.oc-env", "m-starting/.oc-env"}
	if !reflect.DeepEqual(left, want) {
		t.Errorf("files left = %q\nwant %q", left, want)
	}
	if len(logs) != 1 {
		t.Errorf("log lines = %q, want one count", logs)
	}
}

func TestWardenDiskUsagePassSweepsStaleAgentEnvs(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "m1", ".oc-env")
	if err := os.Mkdir(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	written, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	clock := newFakeClock(written.ModTime().Add(time.Hour))
	r := newWardenDiskUsageReporter(newDiskUsageFixture(t).probe(t, "darwin"), home, func(string, ...any) {})
	r.now = clock.now
	r.setInterval(10 * time.Minute)
	present := func() bool {
		_, err := os.Lstat(path)
		return err == nil
	}
	var seen []bool
	r.run(context.Background(), func(_ context.Context, d time.Duration) bool {
		seen = append(seen, present())
		clock.advance(d)
		return len(seen) <= 10
	})
	// Ten one-minute waits after the first pass, then one after the second.
	if want := append(slices.Repeat([]bool{true}, 10), false); !reflect.DeepEqual(seen, want) {
		t.Errorf("file present at each wait = %v, want %v", seen, want)
	}
}

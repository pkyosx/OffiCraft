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
	// failAt is the launch (from 1) tmux refuses, so its line never runs.
	failAt int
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
		out, err := h.runner.Run(name, args...)
		if !slices.Contains(args, "new-session") {
			return out, err
		}
		if len(l.read)+1 == l.failAt {
			l.read = append(l.read, "never ran")
			return "", errors.New("server exited unexpectedly")
		}
		line := args[len(args)-1]
		script := line[:strings.Index(line, "; exec ")] + `; printf %s "$FROM_ENV_FILE"`
		got, err := exec.Command("/bin/sh", "-c", script).Output()
		if err != nil {
			t.Fatalf("running the launch line's environment: %v", err)
		}
		_, statErr := os.Lstat(l.render)
		l.read, l.left = append(l.read, string(got)), append(l.left, statErr == nil)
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
		t.Run("when tmux refuses "+tc.name+", the file is still removed", func(t *testing.T) {
			l, d := newEnvLaunches(t)
			l.h.present, l.failAt = map[string]bool{}, tc.failAt
			if got := d.start(startParamsM1()); got.OK {
				t.Fatalf("outcome = %+v, want a failed start", got)
			}
			if len(l.read) != tc.failAt {
				t.Fatalf("launches = %d, want %d", len(l.read), tc.failAt)
			}
			if _, err := os.Lstat(l.render); !os.IsNotExist(err) {
				t.Errorf("env file after the failed start: %v, want it gone", err)
			}
		})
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

func TestKeepAgentEnvsSwept(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "m1", ".oc-env")
	if err := os.Mkdir(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	var waits []time.Duration
	keepAgentEnvsSwept(context.Background(), home, func(_ context.Context, d time.Duration) bool {
		waits = append(waits, d)
		if _, err := os.Lstat(path); len(waits) == 1 && err != nil {
			t.Errorf("a file written just now was removed: %v", err)
		}
		aged := time.Now().Add(-2 * time.Hour)
		if len(waits) == 1 {
			if err := os.Chtimes(path, aged, aged); err != nil {
				t.Fatal(err)
			}
		}
		return len(waits) < 2
	}, func(string, ...any) {})
	if _, err := os.Lstat(path); !os.IsNotExist(err) {
		t.Errorf("after the next round: %v, want the file gone", err)
	}
	if want := []time.Duration{time.Hour, time.Hour}; !reflect.DeepEqual(waits, want) {
		t.Errorf("waits = %v, want %v", waits, want)
	}
}

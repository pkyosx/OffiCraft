package main

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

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
	sweepStaleAgentEnvs(home, now, func(format string, a ...any) { logs = append(logs, fmt.Sprintf(format, a...)) })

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
	if want := []string{"[ocwarden] agent env: removed 2 leftover env file(s) from member folders"}; !reflect.DeepEqual(logs, want) {
		t.Errorf("log lines = %q, want %q", logs, want)
	}

	t.Run("a file it cannot remove is reported, and the others still go", func(t *testing.T) {
		home := t.TempDir()
		for _, id := range []string{"m-a", "m-b"} {
			path := filepath.Join(home, id, ".oc-env")
			if err := os.Mkdir(filepath.Dir(path), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, nil, 0o600); err != nil {
				t.Fatal(err)
			}
			if err := os.Chtimes(path, now.Add(-old), now.Add(-old)); err != nil {
				t.Fatal(err)
			}
		}
		locked := filepath.Join(home, "m-a")
		if err := os.Chmod(locked, 0o500); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(locked, 0o700) })
		var logs []string
		sweepStaleAgentEnvs(home, now, func(format string, a ...any) { logs = append(logs, fmt.Sprintf(format, a...)) })
		want := []string{
			"[ocwarden] agent env: could not remove " + locked + "/.oc-env (remove " + locked + "/.oc-env: permission denied)",
			"[ocwarden] agent env: removed 1 leftover env file(s) from member folders",
		}
		if !reflect.DeepEqual(logs, want) {
			t.Errorf("log lines = %q, want %q", logs, want)
		}
	})

	t.Run("a folder it cannot list is reported; one that does not exist is not", func(t *testing.T) {
		var logs []string
		logf := func(format string, a ...any) { logs = append(logs, fmt.Sprintf(format, a...)) }
		sweepStaleAgentEnvs(filepath.Join(t.TempDir(), "none"), now, logf)
		sweepStaleAgentEnvs(outside, now, logf)
		if len(logs) != 1 || !strings.HasPrefix(logs[0], "[ocwarden] agent env: could not list "+outside+" (") {
			t.Errorf("log lines = %q, want one about %s", logs, outside)
		}
	})
}

package main

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

// escapeeLine is a shell line that starts a process in a session of its own,
// out of reach of a process-group kill, which holds the shell's stdout and
// stderr open for a minute and records its pid in pidFile; the shell goes on
// only once it has, so a kill can never land before the escape.
func escapeeLine(pidFile string) string {
	return `{ /usr/bin/perl -MPOSIX -e 'POSIX::setsid(); open(my $f, ">", $ARGV[0]) or die; print $f $$; close $f; sleep 60' '` +
		pidFile + `' & while [ ! -s '` + pidFile + `' ]; do /bin/sleep 0.05; done; }`
}

// chattyEscapeeLine is escapeeLine for an escapee that writes a line to the
// shell's stdout every 20ms until the pipe is closed on it.
func chattyEscapeeLine(pidFile string) string {
	return `{ /usr/bin/perl -MPOSIX -e 'POSIX::setsid(); $| = 1; open(my $f, ">", $ARGV[0]) or die; print $f $$; close $f; ` +
		`while (1) { print "still here\n"; select(undef, undef, undef, 0.02) }' '` +
		pidFile + `' & while [ ! -s '` + pidFile + `' ]; do /bin/sleep 0.05; done; }`
}

// lateEscapeeLine is escapeeLine for an escapee that prints one line on the
// shell's stderr 300ms later and exits.
func lateEscapeeLine(pidFile string) string {
	return `{ /usr/bin/perl -MPOSIX -e 'POSIX::setsid(); open(my $f, ">", $ARGV[0]) or die; print $f $$; close $f; ` +
		`select(undef, undef, undef, 0.3); print STDERR "Error: written after the exit\n"' '` +
		pidFile + `' & while [ ! -s '` + pidFile + `' ]; do /bin/sleep 0.05; done; }`
}

// escapeeAlive reports whether the escapee recorded in pidFile is running, and
// kills it when the test ends.
func escapeeAlive(t *testing.T, pidFile string) bool {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	var pid int
	for time.Now().Before(deadline) {
		raw, err := os.ReadFile(pidFile)
		if n, convErr := strconv.Atoi(strings.TrimSpace(string(raw))); err == nil && convErr == nil && n > 0 {
			pid = n
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if pid == 0 {
		t.Fatal("the escapee never recorded its pid")
	}
	t.Cleanup(func() { _ = syscall.Kill(pid, syscall.SIGKILL) })
	return syscall.Kill(pid, 0) == nil
}

// fakeUpdater is a stand-in for the claude or codex CLI's version and update commands:
// `--version` prints the version file (exit 1 when the noversion file exists);
// `update` records its pid and the FROM_FILE it was started with, prints a
// line, sleeps when the hang file exists, copies the next-version file over
// the version file when there is one, prints the out file on stderr and exits
// with the code in the rc file.
type fakeUpdater struct {
	root, bin, version, next, noVersion, pid, sawEnv, ran, hang, out, rc, escape, escapee, chatter, late, calls, slowAuth string
}

func newFakeUpdater(t *testing.T) *fakeUpdater {
	t.Helper()
	return newFakeCLI(t, "claude", "%s (Claude Code)")
}

func newFakeCLI(t *testing.T, name, versionFormat string) *fakeUpdater {
	t.Helper()
	root := t.TempDir()
	f := &fakeUpdater{
		root:      root,
		version:   filepath.Join(root, "version"),
		next:      filepath.Join(root, "next"),
		noVersion: filepath.Join(root, "noversion"),
		pid:       filepath.Join(root, "pid"),
		sawEnv:    filepath.Join(root, "saw-env"),
		ran:       filepath.Join(root, "ran"),
		hang:      filepath.Join(root, "hang"),
		out:       filepath.Join(root, "out"),
		rc:        filepath.Join(root, "rc"),
		escape:    filepath.Join(root, "escape"),
		escapee:   filepath.Join(root, "escapee-pid"),
		chatter:   filepath.Join(root, "chatter"),
		late:      filepath.Join(root, "late"),
		calls:     filepath.Join(root, "calls"),
		slowAuth:  filepath.Join(root, "slow-auth"),
	}
	f.bin = stageBinary(t, filepath.Join(root, "bin", name), "#!/bin/sh\n"+
		`echo "$*" >> '`+f.calls+`'`+"\n"+
		`[ "$1" = auth ] && [ -f '`+f.slowAuth+`' ] && /bin/sleep 1`+"\n"+
		`case "$1" in`+"\n"+
		`--version)`+"\n"+
		`  [ -f '`+f.noVersion+`' ] && { echo 'claude: broken install' >&2; exit 1; }`+"\n"+
		`  printf '`+versionFormat+`\n' "$(/bin/cat '`+f.version+`')"; exit 0;;`+"\n"+
		`update)`+"\n"+
		`  echo $$ > '`+f.pid+`'`+"\n"+
		`  printf '%s' "${FROM_FILE-unset}" > '`+f.sawEnv+`'`+"\n"+
		`  : > '`+f.ran+`'`+"\n"+
		`  [ -f '`+f.escape+`' ] && `+escapeeLine(f.escapee)+"\n"+
		`  [ -f '`+f.chatter+`' ] && `+chattyEscapeeLine(f.escapee)+"\n"+
		`  [ -f '`+f.late+`' ] && `+lateEscapeeLine(f.escapee)+"\n"+
		`  echo 'Checking for updates...'`+"\n"+
		`  [ -f '`+f.hang+`' ] && /bin/sleep 30`+"\n"+
		`  [ -f '`+f.next+`' ] && /bin/cp '`+f.next+`' '`+f.version+`'`+"\n"+
		`  [ -f '`+f.out+`' ] && /bin/cat '`+f.out+`' >&2`+"\n"+
		`  exit "$(/bin/cat '`+f.rc+`')";;`+"\n"+
		`esac`+"\n"+
		`exit 2`+"\n")
	f.write(t, f.version, "2.1.200")
	f.write(t, f.rc, "0")
	return f
}

func (f *fakeUpdater) write(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func (f *fakeUpdater) updateRan() bool {
	_, err := os.Stat(f.ran)
	return err == nil
}

func (f *fakeUpdater) alive(t *testing.T) bool {
	t.Helper()
	raw, err := os.ReadFile(f.pid)
	if err != nil {
		t.Fatalf("the fake update never recorded its pid: %v", err)
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	return syscall.Kill(pid, 0) == nil
}

// outlivesItsKill is alive for a process that was just killed: it stays visible
// until init reaps it, so only one still there after a while counts as running.
func (f *fakeUpdater) outlivesItsKill(t *testing.T) bool {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for f.alive(t) {
		if time.Now().After(deadline) {
			return true
		}
		time.Sleep(10 * time.Millisecond)
	}
	return false
}

type upgradeHarness struct {
	relay   *upgradeRelay
	fake    *fakeUpdater
	reports chan upgradeReport
	answer  func(upgradeReport) string
	// latest is what the version lookup answers; "" makes it fail.
	latest  string
	fetched string

	mu     sync.Mutex
	events []string
}

func newUpgradeHarness(t *testing.T) *upgradeHarness {
	t.Helper()
	return newHarnessFor(t, newFakeUpdater(t), "OC_CLAUDE_BIN")
}

func newCodexUpgradeHarness(t *testing.T) *upgradeHarness {
	t.Helper()
	h := newHarnessFor(t, newFakeCLI(t, "codex", "codex-cli %s"), "OC_CODEX_BIN")
	h.fake.write(t, h.fake.version, "0.171.0")
	return h
}

func newHarnessFor(t *testing.T, fake *fakeUpdater, binVar string) *upgradeHarness {
	t.Helper()
	h := &upgradeHarness{fake: fake, reports: make(chan upgradeReport, 16)}
	t.Setenv("PATH", filepath.Join(h.fake.root, "no-binaries-here"))
	home := filepath.Join(h.fake.root, "home")
	env := envMap(map[string]string{"HOME": home, binVar: h.fake.bin})
	prober := newLoginProber(env, &wardenRunner{}, shellKeep{}, "linux", &launchEnvCache{}, nil)
	prober.claudeHome = claudeHome{Home: home}
	prober.agentHome = filepath.Join(h.fake.root, "agents")
	prober.envFile = filepath.Join(h.fake.root, "env")
	prober.captureEnv = nil
	h.fake.write(t, prober.envFile, "FROM_FILE=file-value\n")
	h.relay = newUpgradeRelay(prober, func(rep upgradeReport) string {
		h.note("report " + rep.State)
		h.reports <- rep
		if h.answer != nil {
			return h.answer(rep)
		}
		return rep.State
	}, func() { h.note("after") }, nil)
	h.relay.fetch = func(url string) ([]byte, error) {
		h.fetched = url
		if h.latest == "" {
			return nil, errors.New("offline")
		}
		return []byte(h.latest), nil
	}
	t.Cleanup(func() {
		h.relay.mu.Lock()
		run := h.relay.current
		h.relay.mu.Unlock()
		if run != nil {
			h.relay.mu.Lock()
			proc := run.proc
			h.relay.mu.Unlock()
			if proc != nil {
				proc.kill()
			}
			select {
			case <-run.done:
			case <-time.After(10 * time.Second):
				t.Error("the upgrade run never ended")
			}
		}
	})
	return h
}

func (h *upgradeHarness) note(event string) {
	h.mu.Lock()
	h.events = append(h.events, event)
	h.mu.Unlock()
}

func (h *upgradeHarness) seen() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]string(nil), h.events...)
}

func (h *upgradeHarness) next(t *testing.T) upgradeReport {
	t.Helper()
	select {
	case rep := <-h.reports:
		return rep
	case <-time.After(10 * time.Second):
		t.Fatal("no upgrade report arrived within 10s")
		return upgradeReport{}
	}
}

func (h *upgradeHarness) wantNoReport(t *testing.T) {
	t.Helper()
	select {
	case rep := <-h.reports:
		t.Fatalf("an unexpected report arrived: %+v", rep)
	case <-time.After(200 * time.Millisecond):
	}
}

func (h *upgradeHarness) waitIdle(t *testing.T) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		h.relay.mu.Lock()
		idle := h.relay.current == nil
		h.relay.mu.Unlock()
		if idle {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("the upgrade is still running after 10s")
}

func (h *upgradeHarness) wantRendersGone(t *testing.T) {
	t.Helper()
	renders, _ := filepath.Glob(filepath.Join(h.relay.prober.agentHome, loginRenderPrefix+"*"))
	if len(renders) != 0 {
		t.Errorf("env renders left behind: %v", renders)
	}
}

const upgradeUnchangedReason = "the version did not change (still 2.1.200): it may already be the latest, or claude update upgraded a different copy of Claude Code than the one members use"

func TestUpgradeRelay(t *testing.T) {
	t.Run("under an update that raises the version, the relay reports running with the old version, then succeeded with both, after letting the heartbeat re-read the version", func(t *testing.T) {
		h := newUpgradeHarness(t)
		h.fake.write(t, h.fake.next, "2.1.290")
		h.relay.Start("ru-1", "claude")
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-1", State: "running", FromVersion: "2.1.200"}); got != want {
			t.Fatalf("first report = %+v, want %+v", got, want)
		}
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-1", State: "succeeded",
			FromVersion: "2.1.200", ToVersion: "2.1.290"}); got != want {
			t.Fatalf("second report = %+v, want %+v", got, want)
		}
		h.waitIdle(t)
		if want := []string{"report running", "after", "report succeeded"}; !reflect.DeepEqual(h.seen(), want) {
			t.Errorf("events = %v, want %v", h.seen(), want)
		}
		if raw, _ := os.ReadFile(h.fake.sawEnv); string(raw) != "file-value" {
			t.Errorf("claude update saw FROM_FILE=%q, want the member env file's file-value", raw)
		}
		h.wantRendersGone(t)
		h.wantNoReport(t)
	})

	t.Run("under an update that leaves the version unchanged, the relay reports failed with the unchanged reason and the version read back", func(t *testing.T) {
		h := newUpgradeHarness(t)
		h.relay.Start("ru-2", "claude")
		h.next(t)
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-2", State: "failed",
			FromVersion: "2.1.200", ToVersion: "2.1.200", Reason: upgradeUnchangedReason}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
		if !h.fake.updateRan() {
			t.Error("control: claude update never ran")
		}
	})

	t.Run("under an update that leaves an older version, the relay reports failed saying so", func(t *testing.T) {
		h := newUpgradeHarness(t)
		h.fake.write(t, h.fake.next, "2.1.100")
		h.relay.Start("ru-o", "claude")
		h.next(t)
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-o", State: "failed",
			FromVersion: "2.1.200", ToVersion: "2.1.100", Reason: "the version after the upgrade, 2.1.100, is older than the one before it, 2.1.200"}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
	})

	t.Run("under an update that exits non-zero, the relay reports failed with the exit and the last line it printed, and the version read back", func(t *testing.T) {
		h := newUpgradeHarness(t)
		h.fake.write(t, h.fake.rc, "1")
		h.fake.write(t, h.fake.out, "\x1b[31mError: EACCES: permission denied\x1b[0m\n")
		h.relay.Start("ru-3", "claude")
		h.next(t)
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-3", State: "failed", FromVersion: "2.1.200",
			ToVersion: "2.1.200", Reason: "claude update failed (exit status 1): Error: EACCES: permission denied"}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
		if want := []string{"report running", "after", "report failed"}; !reflect.DeepEqual(h.seen(), want) {
			t.Errorf("events = %v, want %v", h.seen(), want)
		}
	})

	t.Run("under a claude update that fails around its progress lines and doctor hint, the relay quotes the error", func(t *testing.T) {
		const progress = "Current version: 2.1.352\nChecking for updates to latest version…\nUpdating to 2.1.358…\n"
		const failure = "Error: Failed to install native update\n" +
			"Error: EACCES: permission denied, open '/h/versions/2.1.358'\nTry running \"claude doctor\" for diagnostics\n"
		for _, out := range []string{progress + failure, failure + progress} {
			h := newUpgradeHarness(t)
			h.fake.write(t, h.fake.rc, "1")
			h.fake.write(t, h.fake.out, out)
			h.relay.Start("ru-q", "claude")
			h.next(t)
			if got, want := h.next(t).Reason, "claude update failed (exit status 1): Error: EACCES: permission denied, open '/h/versions/2.1.358'"; got != want {
				t.Errorf("after %q: reason = %q, want %q", out, got, want)
			}
		}
	})

	t.Run("under a claude update that raises the version but exits non-zero, the relay reports failed with the exit", func(t *testing.T) {
		h := newUpgradeHarness(t)
		h.fake.write(t, h.fake.next, "2.1.290")
		h.fake.write(t, h.fake.rc, "1")
		h.relay.Start("ru-r", "claude")
		h.next(t)
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-r", State: "failed", FromVersion: "2.1.200",
			ToVersion: "2.1.290", Reason: "claude update failed (exit status 1): Checking for updates..."}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
	})

	t.Run("under an error printed after the progress, the relay quotes the error even when the progress is read late", func(t *testing.T) {
		h := newUpgradeHarness(t)
		start := h.relay.start
		h.relay.start = func(shell, script, bin string) (*loginProc, error) {
			proc, err := start(shell, script, bin)
			if err == nil {
				proc.stdout = &lateReader{Reader: proc.stdout}
			}
			return proc, err
		}
		h.fake.write(t, h.fake.rc, "1")
		h.fake.write(t, h.fake.out, "Error: EACCES: permission denied\n")
		h.relay.Start("ru-o2", "claude")
		h.next(t)
		if got, want := h.next(t).Reason, "claude update failed (exit status 1): Error: EACCES: permission denied"; got != want {
			t.Fatalf("reason = %q, want %q", got, want)
		}
	})

	t.Run("under an update still running at the cap, its process is killed and the relay reports failed with the cap", func(t *testing.T) {
		h := newUpgradeHarness(t)
		h.relay.cap = 300 * time.Millisecond
		h.fake.write(t, h.fake.hang, "")
		h.relay.Start("ru-4", "claude")
		h.next(t)
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-4", State: "failed", FromVersion: "2.1.200",
			ToVersion: "2.1.200", Reason: "claude update did not finish within 300ms and was aborted"}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
		if h.fake.outlivesItsKill(t) {
			t.Error("the update process outlived its cap")
		}
	})

	t.Run("under an update that leaves a descendant in its own session holding the output open, the relay still reports succeeded within seconds and takes the next upgrade", func(t *testing.T) {
		h := newUpgradeHarness(t)
		h.fake.write(t, h.fake.escape, "")
		h.fake.write(t, h.fake.next, "2.1.290")
		h.relay.Start("ru-e1", "claude")
		h.next(t)
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-e1", State: "succeeded",
			FromVersion: "2.1.200", ToVersion: "2.1.290"}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
		h.waitIdle(t)
		if !escapeeAlive(t, h.fake.escapee) {
			t.Fatal("control: the escapee was not running, so nothing held the output open")
		}
		h.relay.Start("ru-e2", "claude")
		if got := h.next(t); got.UpgradeID != "ru-e2" || got.State != "running" {
			t.Fatalf("the next upgrade's first report = %+v, want ru-e2 running", got)
		}
	})

	t.Run("under an update killed at its cap whose escaped descendant holds the output open, the relay still reports failed within seconds", func(t *testing.T) {
		h := newUpgradeHarness(t)
		h.relay.cap = 300 * time.Millisecond
		h.fake.write(t, h.fake.escape, "")
		h.fake.write(t, h.fake.hang, "")
		h.relay.Start("ru-e3", "claude")
		h.next(t)
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-e3", State: "failed", FromVersion: "2.1.200",
			ToVersion: "2.1.200", Reason: "claude update did not finish within 300ms and was aborted"}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
		h.waitIdle(t)
		if !escapeeAlive(t, h.fake.escapee) {
			t.Fatal("control: the escapee was not running, so nothing held the output open")
		}
	})

	t.Run("under a descendant that prints a line shortly after the update exited, that line is still the failure's last line", func(t *testing.T) {
		h := newUpgradeHarness(t)
		h.fake.write(t, h.fake.late, "")
		h.fake.write(t, h.fake.rc, "1")
		h.relay.Start("ru-l", "claude")
		h.next(t)
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-l", State: "failed", FromVersion: "2.1.200",
			ToVersion: "2.1.200", Reason: "claude update failed (exit status 1): Error: written after the exit"}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
		escapeeAlive(t, h.fake.escapee)
	})

	t.Run("under an escaped descendant that never stops writing, the output is cut off at the drain cap and the relay still reports succeeded", func(t *testing.T) {
		grace, limit := pipeDrainGrace, pipeDrainCap
		pipeDrainCap = time.Second
		t.Cleanup(func() { pipeDrainGrace, pipeDrainCap = grace, limit })
		h := newUpgradeHarness(t)
		h.fake.write(t, h.fake.chatter, "")
		h.fake.write(t, h.fake.next, "2.1.290")
		h.relay.Start("ru-c", "claude")
		h.next(t)
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-c", State: "succeeded",
			FromVersion: "2.1.200", ToVersion: "2.1.290"}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
		h.waitIdle(t)
		escapeeAlive(t, h.fake.escapee)
	})

	t.Run("under a version that cannot be read before the update, the relay reports failed and never runs claude update", func(t *testing.T) {
		h := newUpgradeHarness(t)
		h.fake.write(t, h.fake.noVersion, "")
		h.relay.Start("ru-5", "claude")
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-5", State: "failed",
			Reason: "could not read the Claude Code version before the upgrade (claude --version: exit status 1); the upgrade was not run"}); got != want {
			t.Fatalf("report = %+v, want %+v", got, want)
		}
		h.waitIdle(t)
		if h.fake.updateRan() {
			t.Error("claude update ran without a version to compare against")
		}
	})

	t.Run("under a server that answers running with expired, claude update is not run", func(t *testing.T) {
		h := newUpgradeHarness(t)
		h.answer = func(upgradeReport) string { return "expired" }
		h.relay.Start("ru-6", "claude")
		h.next(t)
		h.waitIdle(t)
		h.wantNoReport(t)
		if h.fake.updateRan() {
			t.Error("claude update ran for an upgrade the server had already ended")
		}
	})

	t.Run("under a start for another upgrade while one runs, the second is reported failed and a repeat of the first is ignored", func(t *testing.T) {
		h := newUpgradeHarness(t)
		h.fake.write(t, h.fake.hang, "")
		h.relay.Start("ru-a", "claude")
		h.next(t)
		h.relay.Start("ru-a", "claude")
		h.relay.Start("ru-b", "claude")
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-b", State: "failed",
			Reason: "another Claude Code install or upgrade is already in progress on this machine; wait for it to finish and try again"}); got != want {
			t.Fatalf("report = %+v, want %+v", got, want)
		}
		h.wantNoReport(t)
	})

	t.Run("under a runtime it does not know, the relay reports failed and runs nothing", func(t *testing.T) {
		h := newUpgradeHarness(t)
		h.relay.Start("ru-7", "gemini")
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-7", State: "failed",
			Reason: `this warden can upgrade only Claude Code and Codex, not "gemini"`}); got != want {
			t.Fatalf("report = %+v, want %+v", got, want)
		}
		if h.fake.updateRan() {
			t.Error("claude update ran for an unknown runtime")
		}
	})
}

func TestUpgradeRelayForCodex(t *testing.T) {
	const standalone = "Updating Codex via `sh -c 's=$(curl -fsSL https://chatgpt.com/codex/install.sh) && CODEX_NON_INTERACTIVE=1 eval \"$s\"'`...\n"
	const npm = "Updating Codex via `npm install -g @openai/codex`...\n"

	t.Run("under an update that raises the version, the relay reports running with the old version, then succeeded with both, under the member's environment", func(t *testing.T) {
		h := newCodexUpgradeHarness(t)
		h.fake.write(t, h.fake.next, "0.179.0")
		h.relay.Start("ru-1", "codex")
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-1", State: "running", FromVersion: "0.171.0"}); got != want {
			t.Fatalf("first report = %+v, want %+v", got, want)
		}
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-1", State: "succeeded",
			FromVersion: "0.171.0", ToVersion: "0.179.0"}); got != want {
			t.Fatalf("second report = %+v, want %+v", got, want)
		}
		h.waitIdle(t)
		if want := []string{"report running", "after", "report succeeded"}; !reflect.DeepEqual(h.seen(), want) {
			t.Errorf("events = %v, want %v", h.seen(), want)
		}
		if raw, _ := os.ReadFile(h.fake.sawEnv); string(raw) != "file-value" {
			t.Errorf("codex update saw FROM_FILE=%q, want the member env file's file-value", raw)
		}
		h.wantRendersGone(t)
	})

	// Outputs are what `codex update` or the installer it runs printed against an
	// isolated install; the npm warning, the `ERR!` prefix and the updater that
	// wants a terminal are written by hand.
	for _, tc := range []struct{ name, out, rc, want string }{
		{"an installer that resolved another version keeps the reason about a different copy",
			standalone + "==> Resolved version: 0.179.0\n", "0",
			"the version did not change (still 0.171.0): it may already be the latest, or codex update upgraded a different copy of Codex than the one members use"},
		{"npm, which does not say whether it was the latest, gets the generic unchanged reason",
			npm + "changed 2 packages in 2s\n", "0",
			"the version did not change (still 0.171.0): it may already be the latest, or codex update upgraded a different copy of Codex than the one members use"},
		{"an install codex cannot recognize says to upgrade it the way it was installed",
			"Error: Could not detect the Codex installation method. Please update manually: https://developers.openai.com/codex/cli/\n", "1",
			"codex update cannot tell how Codex was installed on this machine; on this machine upgrade it the way it was installed"},
		{"npm without write permission names the permission",
			npm + "npm error code EACCES\nnpm error syscall rename\nnpm error Error: EACCES: permission denied, rename '/a' -> '/b'\n" +
				"npm error A complete log of this run can be found in: /x.log\nError: `npm install -g @openai/codex` failed with status exit status: 243\n", "1",
			"codex update has no permission to replace the Codex on this machine; on this machine upgrade it with the account that installed it"},
		{"npm missing from the members' PATH names npm",
			npm + "Error: No such file or directory (os error 2)\n", "1",
			"codex update needs `npm`, which members on this machine cannot find; on this machine upgrade Codex the way it was installed"},
		{"npm without a network quotes npm's own error, not its log hint",
			npm + "npm error code ECONNREFUSED\nnpm error FetchError: request to http://127.0.0.1:9/@openai%2fcodex failed, reason: connect ECONNREFUSED 127.0.0.1:9\n" +
				"npm error A complete log of this run can be found in: /x.log\nError: `npm install -g @openai/codex` failed with status exit status: 1\n", "1",
			"codex update failed: FetchError: request to http://127.0.0.1:9/@openai%2fcodex failed, reason: connect ECONNREFUSED 127.0.0.1:9"},
		{"npm that warns about permissions but cannot resolve the registry's name quotes the request that failed",
			npm + "npm warn cleanup Failed to remove some directories EACCES: permission denied\nnpm error code ENOTFOUND\nnpm error syscall getaddrinfo\nnpm error errno ENOTFOUND\n" +
				"npm error network request to https://registry.invalid/@openai%2fcodex failed, reason: getaddrinfo ENOTFOUND registry.invalid\n" +
				"npm error network This is a problem related to network connectivity.\n" +
				"npm error A complete log of this run can be found in: /x.log\nError: `npm install -g @openai/codex` failed with status exit status: 1\n", "1",
			"codex update failed: network request to https://registry.invalid/@openai%2fcodex failed, reason: getaddrinfo ENOTFOUND registry.invalid"},
		{"an older npm, which prefixes errors with ERR!, that finds no such package quotes the 404",
			npm + "npm ERR! code E404\nnpm ERR! 404 Not Found - GET https://registry.npmjs.org/@openai%2fcodex - Not found\nnpm ERR! 404\n" +
				"npm ERR! A complete log of this run can be found in: /x.log\nError: `npm install -g @openai/codex` failed with status exit status: 1\n", "1",
			"codex update failed: 404 Not Found - GET https://registry.npmjs.org/@openai%2fcodex - Not found"},
		{"a Codex without the update subcommand says it is too old to upgrade itself",
			"Error: stdin is not a terminal\n", "1",
			"this machine's Codex is too old to upgrade itself; on this machine upgrade it the way it was installed"},
		{"an updater that wants a terminal is quoted, not blamed on an old Codex",
			npm + "Error: stdin is not a terminal\n", "1",
			"codex update failed: Error: stdin is not a terminal"},
		{"the standalone installer without a network quotes curl, not the wrapper's exit status",
			standalone + "curl: (7) Failed to connect to chatgpt.com port 443 after 0 ms: Couldn't connect to server\n" +
				"Error: `sh -c 's=$(curl)'` failed with status exit status: 7\n", "1",
			"codex update failed: curl: (7) Failed to connect to chatgpt.com port 443 after 0 ms: Couldn't connect to server"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := newCodexUpgradeHarness(t)
			h.fake.write(t, h.fake.out, tc.out)
			h.fake.write(t, h.fake.rc, tc.rc)
			h.relay.Start("ru-c", "codex")
			h.next(t)
			if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-c", State: "failed",
				FromVersion: "0.171.0", ToVersion: "0.171.0", Reason: tc.want}); got != want {
				t.Fatalf("final report = %+v, want %+v", got, want)
			}
		})
	}

	t.Run("under an update that raises the version but exits non-zero, the relay reports succeeded", func(t *testing.T) {
		h := newCodexUpgradeHarness(t)
		h.fake.write(t, h.fake.next, "0.179.0")
		h.fake.write(t, h.fake.rc, "1")
		h.relay.Start("ru-s", "codex")
		h.next(t)
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-s", State: "succeeded",
			FromVersion: "0.171.0", ToVersion: "0.179.0"}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
	})

	t.Run("under an update that raises the version but is killed at the cap, the relay reports failed with the cap", func(t *testing.T) {
		h := newCodexUpgradeHarness(t)
		h.relay.cap = time.Second
		h.fake.write(t, h.fake.hang, "")
		h.answer = func(rep upgradeReport) string {
			h.fake.write(t, h.fake.version, "0.179.0")
			return rep.State
		}
		h.relay.Start("ru-t", "codex")
		h.next(t)
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-t", State: "failed", FromVersion: "0.171.0",
			ToVersion: "0.179.0", Reason: "codex update did not finish within 1s and was aborted"}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
	})

	t.Run("under a claude start while codex upgrades, the claude one is reported failed naming the Codex upgrade", func(t *testing.T) {
		h := newCodexUpgradeHarness(t)
		h.fake.write(t, h.fake.hang, "")
		h.relay.Start("ru-a", "codex")
		h.next(t)
		h.relay.Start("ru-b", "claude")
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-b", State: "failed",
			Reason: "another Codex install or upgrade is already in progress on this machine; wait for it to finish and try again"}); got != want {
			t.Fatalf("report = %+v, want %+v", got, want)
		}
		h.wantNoReport(t)
	})
}

// installHarness is an upgradeHarness whose runtime is not installed yet. A fake
// curl, the only one on the member env's PATH, records its arguments and prints
// an installer that puts the fake CLI in place.
type installHarness struct {
	*upgradeHarness
	curlArgs, sawEnv, script string
}

func newInstallHarness(t *testing.T, h *upgradeHarness) *installHarness {
	t.Helper()
	root := h.fake.root
	i := &installHarness{
		upgradeHarness: h,
		curlArgs:       filepath.Join(root, "curl-args"),
		sawEnv:         filepath.Join(root, "installer-env"),
		script:         filepath.Join(root, "installer.sh"),
	}
	staged := filepath.Join(root, "staged-cli")
	if err := os.Rename(h.fake.bin, staged); err != nil {
		t.Fatal(err)
	}
	i.stageCurl(t, "/bin/cat '"+i.script+"'")
	h.fake.write(t, i.script, `echo $$ > '`+h.fake.pid+`'`+"\n"+
		`echo "FROM_FILE=$FROM_FILE CODEX_NON_INTERACTIVE=${CODEX_NON_INTERACTIVE-unset}" > '`+i.sawEnv+`'`+"\n"+
		`[ -f '`+h.fake.hang+`' ] && /bin/sleep 30`+"\n"+
		`/bin/cp '`+staged+`' '`+h.fake.bin+`'`+"\n")
	h.fake.write(t, h.relay.prober.envFile, "FROM_FILE=file-value\nPATH="+filepath.Join(root, "fake-tools")+":/usr/bin:/bin\n")
	// The machine running the test may have the real CLI in a fallback place.
	h.relay.resolveBin = func(string) string {
		if isExecutableFile(h.fake.bin) {
			return h.fake.bin
		}
		return ""
	}
	// startUpgradeProcess refuses the real installer; this one is the fake curl's.
	h.relay.start = func(shell, script, _ string) (*loginProc, error) { return startGroupProcess(shell, script) }
	return i
}

func (i *installHarness) stageCurl(t *testing.T, line string) {
	t.Helper()
	stageBinary(t, filepath.Join(i.fake.root, "fake-tools", "curl"),
		"#!/bin/sh\necho \"$*\" > '"+i.curlArgs+"'\n"+line+"\n")
}

// waitChecked waits for the sign-in check an install ends with.
func (i *installHarness) waitChecked(t *testing.T) {
	t.Helper()
	select {
	case <-i.relay.prober.kick:
	case <-time.After(10 * time.Second):
		t.Fatal("no sign-in check finished within 10s of the install")
	}
}

func (i *installHarness) wantFile(t *testing.T, path, want string) {
	t.Helper()
	if raw, err := os.ReadFile(path); err != nil || string(raw) != want {
		t.Errorf("%s = %q (%v), want %q", filepath.Base(path), raw, err, want)
	}
}

func TestUpgradeRelayInstallsAMissingRuntime(t *testing.T) {
	t.Run("under no claude on the machine, the relay runs the official installer in the member environment and reports the installed version", func(t *testing.T) {
		h := newInstallHarness(t, newUpgradeHarness(t))
		h.relay.Start("ru-1", "claude")
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-1", State: "running"}); got != want {
			t.Fatalf("first report = %+v, want %+v", got, want)
		}
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-1", State: "succeeded", ToVersion: "2.1.200"}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
		h.waitChecked(t)
		h.wantFile(t, h.curlArgs, "-fsSL https://claude.ai/install.sh\n")
		h.wantFile(t, h.sawEnv, "FROM_FILE=file-value CODEX_NON_INTERACTIVE=unset\n")
		h.wantFile(t, h.fake.calls, "--version\nauth status\n")
		if want := []string{"report running", "after", "report succeeded"}; !reflect.DeepEqual(h.seen(), want) {
			t.Errorf("events = %v, want %v", h.seen(), want)
		}
		h.wantRendersGone(t)
	})

	t.Run("under no codex on the machine, the relay runs the official installer told not to prompt and reports the installed version", func(t *testing.T) {
		h := newInstallHarness(t, newCodexUpgradeHarness(t))
		h.relay.Start("ru-2", "codex")
		h.next(t)
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-2", State: "succeeded", ToVersion: "0.171.0"}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
		h.wantFile(t, h.curlArgs, "-fsSL https://chatgpt.com/codex/install.sh\n")
		h.waitChecked(t)
		h.wantFile(t, h.sawEnv, "FROM_FILE=file-value CODEX_NON_INTERACTIVE=1\n")
		runner := h.relay.prober.runner.(*wardenRunner)
		if want := []string{h.fake.bin + " login status"}; !reflect.DeepEqual(runner.calls, want) {
			t.Errorf("checks after the install = %v, want %v", runner.calls, want)
		}
	})

	t.Run("under a slow sign-in check after an install, the relay already takes the next one", func(t *testing.T) {
		h := newInstallHarness(t, newUpgradeHarness(t))
		h.fake.write(t, h.fake.slowAuth, "")
		h.relay.Start("ru-a", "claude")
		h.next(t)
		if got := h.next(t); got.State != "succeeded" {
			t.Fatalf("control: the install ended %+v", got)
		}
		deadline := time.Now().Add(10 * time.Second)
		for {
			if raw, _ := os.ReadFile(h.fake.calls); strings.Contains(string(raw), "auth status") {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("control: the sign-in check never started")
			}
			time.Sleep(10 * time.Millisecond)
		}
		h.relay.Start("ru-b", "claude")
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-b", State: "running", FromVersion: "2.1.200"}); got != want {
			t.Fatalf("report = %+v, want %+v", got, want)
		}
		h.next(t)
	})

	t.Run("under a variable only the owner's interactive shell sets, the installer sees it", func(t *testing.T) {
		h := newInstallHarness(t, newUpgradeHarness(t))
		h.relay.prober.captureEnv = func() (string, error) { return "HTTPS_PROXY=http://proxy.test:8080\x00", nil }
		h.fake.write(t, h.script, `printf '%s' "${HTTPS_PROXY-unset}" > '`+h.sawEnv+`'`+"\nexit 1\n")
		h.relay.Start("ru-p", "claude")
		h.next(t)
		h.next(t)
		h.wantFile(t, h.sawEnv, "http://proxy.test:8080")
	})

	t.Run("under an installer that cannot be downloaded, the relay reports failed with curl's error", func(t *testing.T) {
		h := newInstallHarness(t, newCodexUpgradeHarness(t))
		h.stageCurl(t, "echo 'curl: (6) Could not resolve host: chatgpt.com' >&2; exit 6")
		h.relay.Start("ru-3", "codex")
		h.next(t)
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-3", State: "failed",
			Reason: "the Codex installer failed (exit status 6): curl: (6) Could not resolve host: chatgpt.com"}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
	})

	for _, rt := range []struct {
		runtime, label string
		harness        func(*testing.T) *upgradeHarness
	}{{"claude", "Claude Code", newUpgradeHarness}, {"codex", "Codex", newCodexUpgradeHarness}} {
		t.Run("under a "+rt.runtime+" installer whose download breaks off, none of the part that arrived runs and the relay reports failed with curl's error", func(t *testing.T) {
			h := newInstallHarness(t, rt.harness(t))
			ran := filepath.Join(h.fake.root, "partial-ran")
			h.stageCurl(t, "echo \": > '"+ran+"'\"; echo 'curl: (18) transfer closed' >&2; exit 18")
			h.relay.Start("ru-t", rt.runtime)
			h.next(t)
			if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-t", State: "failed",
				Reason: "the " + rt.label + " installer failed (exit status 18): curl: (18) transfer closed"}); got != want {
				t.Errorf("final report = %+v, want %+v", got, want)
			}
			if _, err := os.Stat(ran); err == nil {
				t.Error("part of an installer that was not fully downloaded ran")
			}
		})
	}

	t.Run("under an installer that fails, the relay reports failed with the last line it printed", func(t *testing.T) {
		h := newInstallHarness(t, newUpgradeHarness(t))
		h.fake.write(t, h.script, "echo 'Checksum verification failed' >&2\nexit 1\n")
		h.relay.Start("ru-4", "claude")
		h.next(t)
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-4", State: "failed",
			Reason: "the Claude Code installer failed (exit status 1): Checksum verification failed"}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
	})

	t.Run("under an installer that finishes without leaving the CLI where members launch it, the relay reports failed saying so", func(t *testing.T) {
		h := newInstallHarness(t, newUpgradeHarness(t))
		h.fake.write(t, h.script, "exit 0\n")
		h.relay.Start("ru-5", "claude")
		h.next(t)
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-5", State: "failed",
			Reason: "the Claude Code installer finished, but Claude Code is not in any place this machine's warden looks for it"}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
	})

	t.Run("under an installed CLI that does not run, the relay reports failed with the version command's error", func(t *testing.T) {
		h := newInstallHarness(t, newUpgradeHarness(t))
		h.fake.write(t, h.fake.noVersion, "")
		h.relay.Start("ru-6", "claude")
		h.next(t)
		got := h.next(t)
		if got.State != "failed" || got.ToVersion != "" ||
			!strings.HasPrefix(got.Reason, "the Claude Code installer finished, but the installed Claude Code does not run (claude --version: ") {
			t.Fatalf("final report = %+v", got)
		}
	})

	t.Run("under an install the server has already ended, the installer does not run", func(t *testing.T) {
		h := newInstallHarness(t, newUpgradeHarness(t))
		h.answer = func(upgradeReport) string { return "expired" }
		h.relay.Start("ru-7", "claude")
		h.next(t)
		h.waitIdle(t)
		h.wantNoReport(t)
		if _, err := os.Stat(h.curlArgs); err == nil {
			t.Error("the installer was downloaded for an install the server had already ended")
		}
	})

	t.Run("under an installer that never ends, the relay kills it at its cap and reports failed", func(t *testing.T) {
		h := newInstallHarness(t, newUpgradeHarness(t))
		h.fake.write(t, h.fake.hang, "")
		// Long enough for the installer to have started on a busy machine.
		h.relay.cap = 5 * time.Second
		h.relay.Start("ru-8", "claude")
		h.next(t)
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-8", State: "failed",
			Reason: "the Claude Code installer did not finish within 5s and was aborted"}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
		if h.fake.outlivesItsKill(t) {
			t.Error("the installer is still running after its cap")
		}
	})

	t.Run("under a running install, the self-update kills it and reports the install aborted", func(t *testing.T) {
		h := newInstallHarness(t, newUpgradeHarness(t))
		h.fake.write(t, h.fake.hang, "")
		h.relay.Start("ru-9", "claude")
		h.next(t)
		deadline := time.Now().Add(10 * time.Second)
		for time.Now().Before(deadline) {
			if _, err := os.Stat(h.sawEnv); err == nil {
				break
			}
			time.Sleep(10 * time.Millisecond)
		}
		if !h.fake.alive(t) {
			t.Fatal("control: the installer is not running")
		}
		h.relay.Abandon()
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-9", State: "failed",
			Reason: "the warden restarted to update itself, so the install was aborted; start the install again"}); got != want {
			t.Fatalf("report = %+v, want %+v", got, want)
		}
		if h.fake.outlivesItsKill(t) {
			t.Error("the installer is still running after the warden gave it up")
		}
		h.wantNoReport(t)
	})
}

func TestUpdaterExecAbandonsARunningUpgrade(t *testing.T) {
	t.Run("under a running claude update, the self-update exec first kills it and reports it failed", func(t *testing.T) {
		h := newUpgradeHarness(t)
		h.fake.write(t, h.fake.hang, "")
		h.relay.Start("ru-x", "claude")
		h.next(t)
		deadline := time.Now().Add(10 * time.Second)
		for !h.fake.updateRan() && time.Now().Before(deadline) {
			time.Sleep(10 * time.Millisecond)
		}
		if !h.fake.alive(t) {
			t.Fatal("control: the update process is not running")
		}
		var aliveAtExec []bool
		up := &updater{execSelf: func() error {
			aliveAtExec = append(aliveAtExec, h.fake.alive(t))
			return fmt.Errorf("exec refused in test")
		}}
		transport := &sseTransport{deps: CommandDeps{Upgrade: h.relay}}
		wireUpdaterSeams(transport, up)
		if err := up.execSelf(); err == nil || err.Error() != "exec refused in test" {
			t.Fatalf("execSelf = %v", err)
		}
		if !reflect.DeepEqual(aliveAtExec, []bool{false}) {
			t.Errorf("update process alive at exec = %v, want [false]", aliveAtExec)
		}
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-x", State: "failed",
			Reason: "the warden restarted to update itself, so the upgrade was aborted; start the upgrade again"}); got != want {
			t.Fatalf("report = %+v, want %+v", got, want)
		}
		h.wantNoReport(t)
	})
}

// recordingUpgrade is an UpgradeSeam that only records what reached it.
type recordingUpgrade struct{ calls []string }

func (r *recordingUpgrade) Start(id, runtime string) {
	r.calls = append(r.calls, "start "+id+" "+runtime)
}
func (r *recordingUpgrade) Abandon() { r.calls = append(r.calls, "abandon") }

func TestDispatchUpgradeCommand(t *testing.T) {
	frame := func(args string) []byte {
		return []byte(`{"topic":"warden-command","data":{"rpc":"runtime_upgrade","args":` + args + `}}`)
	}
	t.Run("under a runtime_upgrade frame, it reaches the upgrade seam with its arguments and sends no receipt", func(t *testing.T) {
		seam := &recordingUpgrade{}
		var receipts []CommandResult
		cmd, err := parseCommandFrame(frame(`{"member_id":"m-box","upgrade_id":"ru-1","runtime":"claude"}`))
		if err != nil {
			t.Fatal(err)
		}
		if err := dispatchCommand(cmd, CommandDeps{Upgrade: seam, Report: func(cr CommandResult) error {
			receipts = append(receipts, cr)
			return nil
		}}); err != nil {
			t.Fatal(err)
		}
		if want := []string{"start ru-1 claude"}; !reflect.DeepEqual(seam.calls, want) {
			t.Errorf("seam calls = %v, want %v", seam.calls, want)
		}
		if len(receipts) != 0 {
			t.Errorf("a runtime_upgrade frame produced a command_result receipt: %+v", receipts)
		}
	})

	t.Run("under a malformed upgrade_id, dispatch refuses it and the seam is not reached", func(t *testing.T) {
		seam := &recordingUpgrade{}
		cmd, err := parseCommandFrame(frame(`{"member_id":"m-box","upgrade_id":"../x","runtime":"claude"}`))
		if err != nil {
			t.Fatal(err)
		}
		err = dispatchCommand(cmd, CommandDeps{Upgrade: seam})
		if err == nil || err.Error() != "command: runtime_upgrade frame missing a valid upgrade_id" {
			t.Fatalf("err = %v", err)
		}
		if len(seam.calls) != 0 {
			t.Errorf("the seam was reached: %v", seam.calls)
		}
	})

	t.Run("under no upgrade seam, dispatch refuses", func(t *testing.T) {
		cmd, err := parseCommandFrame(frame(`{"member_id":"m-box","upgrade_id":"ru-1","runtime":"claude"}`))
		if err != nil {
			t.Fatal(err)
		}
		err = dispatchCommand(cmd, CommandDeps{})
		if err == nil || err.Error() != "command: runtime_upgrade refused: upgrade seam not wired" {
			t.Fatalf("err = %v", err)
		}
	})
}

func TestWireLoginCheckUpgrade(t *testing.T) {
	t.Run("under the wired upgrade seam, a runtime_upgrade posts running then succeeded to the station, invalidates the claude probe and kicks the heartbeat", func(t *testing.T) {
		fake := newFakeUpdater(t)
		fake.write(t, fake.next, "2.1.290")
		t.Setenv("PATH", filepath.Join(fake.root, "no-binaries-here"))
		home := filepath.Join(fake.root, "home")
		env := envMap(map[string]string{
			"HOME": home, "OC_AGENT_HOME": filepath.Join(fake.root, "agents"),
			"OC_AGENT_ENV_FILE": filepath.Join(fake.root, "no-env-file"), "OC_AGENT_ENV_INHERIT": "0",
			"OC_CLAUDE_BIN": fake.bin,
		})
		runner := keepWardenRunner{
			wardenRunner:    &wardenRunner{fallback: wardenRun{err: errors.New("unscripted")}},
			keepShellRunner: &keepShellRunner{},
		}
		invalidated := make(chan struct{}, 4)
		var kicked bool
		bodies := wireBodies(t, func(base string) {
			deps, login, _ := wireLoginCheck(Config{Base: base, Token: "tok", ID: "m-box"}, env, runner, "linux", nil,
				func() { invalidated <- struct{}{} })
			login.captureEnv = nil
			cmd, err := parseCommandFrame([]byte(`{"topic":"warden-command","data":{"rpc":"runtime_upgrade",` +
				`"args":{"member_id":"m-box","upgrade_id":"ru-w","runtime":"claude"}}}`))
			if err != nil {
				t.Fatal(err)
			}
			relay := deps.Upgrade.(*upgradeRelay)
			relay.fetch = func(string) ([]byte, error) { return nil, errors.New("offline") }
			if err := dispatchCommand(cmd, deps); err != nil {
				t.Fatal(err)
			}
			deadline := time.Now().Add(10 * time.Second)
			for {
				relay.mu.Lock()
				idle := relay.current == nil
				relay.mu.Unlock()
				if idle && len(invalidated) > 0 {
					break
				}
				if time.Now().After(deadline) {
					t.Fatal("the upgrade did not finish within 10s")
				}
				time.Sleep(10 * time.Millisecond)
			}
			select {
			case <-login.kicked():
				kicked = true
			default:
			}
		})
		want := []map[string]any{
			{"upgrade_id": "ru-w", "state": "running", "from_version": "2.1.200"},
			{"upgrade_id": "ru-w", "state": "succeeded", "from_version": "2.1.200", "to_version": "2.1.290"},
		}
		if !reflect.DeepEqual(bodies, want) {
			t.Errorf("posted bodies =\n  %#v\nwant\n  %#v", bodies, want)
		}
		if len(invalidated) != 1 {
			t.Errorf("the claude probe was invalidated %d time(s), want 1", len(invalidated))
		}
		if !kicked {
			t.Error("a finished upgrade did not kick the heartbeat")
		}
	})
}

func TestStartUpgradeProcessRefusesARealBinaryInATestBinary(t *testing.T) {
	if os.Getenv("OCWARDEN_REFUSAL_CHILD") == "1" {
		_, _ = startUpgradeProcess("/bin/sh", "exit 0", "/usr/bin/true")
		fmt.Println("startUpgradeProcess ran a binary outside the temp dir")
		return
	}
	code, out := runRefusalChild(t, "TestStartUpgradeProcessRefusesARealBinaryInATestBinary")
	if code != 1 {
		t.Errorf("exit code = %d, want 1", code)
	}
	want := "\nFATAL: refusing to run a real /usr/bin/true update inside a test binary.\n" +
		"Upgrade tests must stage a fake CLI in a temp dir and inject it.\n"
	if !strings.Contains(out, want) {
		t.Errorf("child output =\n%s\nwant it to contain\n%s", out, want)
	}
	if strings.Contains(out, "startUpgradeProcess ran a binary outside the temp dir") {
		t.Error("a test binary was allowed to start an update process from a real binary")
	}
	fake := stageBinary(t, filepath.Join(t.TempDir(), "claude"), "#!/bin/sh\nexit 0\n")
	proc, err := startUpgradeProcess("/bin/sh", "exec "+fake, fake)
	if err != nil {
		t.Fatalf("control: a temp-dir fake could not start: %v", err)
	}
	if err := proc.wait(); err != nil {
		t.Fatalf("control: the fake did not exit 0: %v", err)
	}
}

// The three notices below are `claude update`'s output under Homebrew as
// measured on a real machine (2.1.288 from claude-code@latest; 2.1.285 and
// 2.1.280 from claude-code); it exits 0 in all three without upgrading.
const (
	brewLatestUpToDate = "Current version: 2.1.288\nChecking for updates to latest version...\n\n" +
		"Claude is managed by Homebrew.\nClaude is up to date!\n"
	brewStableUpToDate = "Current version: 2.1.285\nChecking for updates to stable version...\n\n" +
		"Claude is managed by Homebrew.\nClaude is up to date!\n\n" +
		"Tip: For more frequent updates, use the claude-code@latest cask:\n" +
		"  brew uninstall --cask claude-code && brew install --cask claude-code@latest\n"
	brewStableBehind = "Current version: 2.1.280\nChecking for updates to stable version...\n\n" +
		"Claude is managed by Homebrew.\nUpdate available: 2.1.280 → 2.1.285\n\n" +
		"To update, run:\n  brew upgrade claude-code\n\n" +
		"Tip: For more frequent updates, use the claude-code@latest cask:\n" +
		"  brew uninstall --cask claude-code && brew install --cask claude-code@latest\n"

	brewLaggingReason = "this machine's Claude Code is managed by Homebrew's regular cask, whose newest version is only 2.1.285, below the 2.1.287 needed to receive notifications; " +
		"on this machine switch to the latest cask: `brew uninstall --cask claude-code && brew install --cask claude-code@latest`"
	brewFallbackReason = "this machine's Claude Code is managed by Homebrew, so the control panel cannot upgrade it directly; upgrade it with Homebrew on this machine"
)

func TestUpgradeRelayAlreadyLatest(t *testing.T) {
	// The Claude Code lines are the ones built into 2.1.358; the Codex ones are
	// what the installers printed against an isolated install.
	for _, tc := range []struct{ name, runtime, version, out, reason string }{
		{"claude update that names the installed version as up to date", "claude", "2.1.358",
			"Current version: 2.1.358\nChecking for updates to latest version...\nClaude Code is up to date (2.1.358)\n", ""},
		{"claude update on a machine ahead of its channel", "claude", "2.1.358",
			"You're running 2.1.358, which is newer than the stable version (2.1.340).\n", ""},
		{"claude update that names another version than the one members use", "claude", "2.1.200",
			"Claude Code is up to date (2.1.358)\n", upgradeUnchangedReason},
		{"a Homebrew Claude Code at Homebrew's newest", "claude", "2.1.288", brewLatestUpToDate, ""},
		{"a standalone Codex at the version the installer resolved", "codex", "0.171.0",
			"==> Updating Codex CLI\n==> Resolved version: 0.171.0\nCodex CLI 0.171.0 installed successfully.\n", ""},
		{"a Homebrew Codex at Homebrew's newest", "codex", "0.171.0",
			"Warning: Not upgrading codex, the latest version is already installed\n", ""},
	} {
		want := upgradeReport{UpgradeID: "ru-l", State: "succeeded", FromVersion: tc.version, ToVersion: tc.version}
		name := tc.name + " is reported succeeded with the version unchanged"
		if tc.reason != "" {
			want.State, want.Reason = "failed", tc.reason
			name = tc.name + " is reported failed"
		}
		t.Run(name, func(t *testing.T) {
			h := newUpgradeHarness(t)
			if tc.runtime == "codex" {
				h = newCodexUpgradeHarness(t)
			}
			h.fake.write(t, h.fake.version, tc.version)
			h.fake.write(t, h.fake.out, tc.out)
			h.relay.Start("ru-l", tc.runtime)
			h.next(t)
			if got := h.next(t); got != want {
				t.Fatalf("final report = %+v, want %+v", got, want)
			}
		})
	}
}

func TestUpgradeRelayLooksUpTheLatestVersionFirst(t *testing.T) {
	const claudeURL = "https://downloads.claude.ai/claude-code-releases/latest"
	const codexURL = "https://releases.openai.com/codex/channels/latest"
	for _, tc := range []struct {
		name, runtime, version, latest, url string
		updates                             bool
	}{
		{"Claude Code at the latest version", "claude", "2.1.358", "2.1.358\n", claudeURL, false},
		{"Claude Code ahead of the latest version", "claude", "2.1.360", "2.1.358\n", claudeURL, false},
		{"Claude Code behind the latest version", "claude", "2.1.99", "2.1.358\n", claudeURL, true},
		{"an answer that is not a version", "claude", "2.1.358", "<html>sign in</html>", claudeURL, true},
		{"Codex at the latest version", "codex", "0.180.0", `{"assets":[],"tag_name":"rust-v0.180.0"}`, codexURL, false},
		{"Codex behind the latest version", "codex", "0.178.0", `{"assets":[],"tag_name":"rust-v0.180.0"}`, codexURL, true},
		{"a Codex answer that is not JSON", "codex", "0.180.0", "rust-v0.180.0", codexURL, true},
	} {
		name := "under " + tc.name + ", the update does not run and the relay reports succeeded with the version unchanged"
		if tc.updates {
			name = "under " + tc.name + ", the update runs"
		}
		t.Run(name, func(t *testing.T) {
			h := newUpgradeHarness(t)
			if tc.runtime == "codex" {
				h = newCodexUpgradeHarness(t)
			}
			h.fake.write(t, h.fake.version, tc.version)
			h.latest = tc.latest
			h.relay.Start("ru-n", tc.runtime)
			first := h.next(t)
			if tc.updates {
				h.next(t)
			}
			h.waitIdle(t)
			h.wantNoReport(t)
			want := upgradeReport{UpgradeID: "ru-n", State: "succeeded", FromVersion: tc.version, ToVersion: tc.version}
			events := []string{"after", "report succeeded"}
			if tc.updates {
				want = upgradeReport{UpgradeID: "ru-n", State: "running", FromVersion: tc.version}
				events = []string{"report running", "after", "report failed"}
			}
			if first != want {
				t.Errorf("first report = %+v, want %+v", first, want)
			}
			if got := h.seen(); !reflect.DeepEqual(got, events) {
				t.Errorf("events = %v, want %v", got, events)
			}
			if h.fake.updateRan() != tc.updates {
				t.Errorf("the update ran = %v, want %v", h.fake.updateRan(), tc.updates)
			}
			if h.fetched != tc.url {
				t.Errorf("looked up %q, want %q", h.fetched, tc.url)
			}
		})
	}
}

func TestFetchLatestVersion(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/latest" {
			w.WriteHeader(http.StatusNotFound)
		}
		_, _ = io.WriteString(w, "2.1.358\n")
	}))
	defer srv.Close()
	if body, err := fetchLatestVersion(srv.URL + "/latest"); err != nil || string(body) != "2.1.358\n" {
		t.Errorf("fetchLatestVersion = %q, %v", body, err)
	}
	if body, err := fetchLatestVersion(srv.URL + "/gone"); err == nil {
		t.Errorf("a 404 answered %q, want an error", body)
	}
}

func TestUpgradeRelayLooksUpTheLatestVersionOnAJoinedMachine(t *testing.T) {
	station := newFakeStation(t, http.NotFoundHandler())
	if ch := startWarden(t, station.srv.URL, plainTempDir(t), &logLines{}); ch == nil || ch.entry == nil {
		t.Fatal("control: the machine did not join")
	}
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "2.1.358\n")
	}))
	defer srv.Close()
	saved := latestVersionTransport
	t.Cleanup(func() { latestVersionTransport = saved })
	latestVersionTransport = saved.Clone()
	latestVersionTransport.TLSClientConfig = srv.Client().Transport.(*http.Transport).TLSClientConfig.Clone()

	relay := newUpgradeRelay(newLoginProber(envMap(nil), &wardenRunner{}, shellKeep{}, "linux", &launchEnvCache{}, nil), nil, nil, nil)
	if body, err := relay.fetch(srv.URL); err != nil || string(body) != "2.1.358\n" {
		t.Errorf("the lookup answered %q, %v", body, err)
	}
}

func TestUpgradeRelayAbandonedDuringTheLookup(t *testing.T) {
	for name, version := range map[string]string{"at the latest version": "2.1.358", "behind the latest version": "2.1.99"} {
		t.Run("under a self-update during the lookup "+name+", it reports only the abort and runs nothing", func(t *testing.T) {
			h := newUpgradeHarness(t)
			h.fake.write(t, h.fake.version, version)
			looking, answer := make(chan struct{}), make(chan struct{})
			h.relay.fetch = func(string) ([]byte, error) {
				close(looking)
				<-answer
				return []byte("2.1.358\n"), nil
			}
			h.relay.Start("ru-a", "claude")
			<-looking
			abandoned := make(chan struct{})
			go func() { h.relay.Abandon(); close(abandoned) }()
			want := upgradeReport{UpgradeID: "ru-a", State: "failed",
				Reason: "the warden restarted to update itself, so the upgrade was aborted; start the upgrade again"}
			if got := h.next(t); got != want {
				t.Errorf("report = %+v, want %+v", got, want)
			}
			close(answer)
			<-abandoned
			h.waitIdle(t)
			h.wantNoReport(t)
			if h.fake.updateRan() {
				t.Error("the update ran")
			}
		})
	}
}

// lateReader hands over its first bytes only after a pause, like a reader
// goroutine that a busy machine schedules late.
type lateReader struct {
	io.Reader
	once sync.Once
}

func (l *lateReader) Read(p []byte) (int, error) {
	l.once.Do(func() { time.Sleep(200 * time.Millisecond) })
	return l.Reader.Read(p)
}

func TestUpgradeRelayUnderHomebrew(t *testing.T) {
	cases := []struct {
		name, version, out, rc, want string
	}{
		{"an up-to-date stable cask below the notify minimum says to switch to the latest cask, echoing the tip",
			"2.1.285", brewStableUpToDate, "0", brewLaggingReason},
		{"a stable cask whose available update is still below the notify minimum says to switch to the latest cask",
			"2.1.280", brewStableBehind, "0", brewLaggingReason},
		{"an available update at or above the notify minimum names the brew upgrade command and the target, under color codes, CRLF and ->",
			"2.1.280", "\x1b[1mClaude is managed by Homebrew.\x1b[0m\r\nUpdate available: 2.1.280 -> 2.1.290\r\n" +
				"To update, run:\r\n  \x1b[36mbrew upgrade claude-code@latest\x1b[0m\r\n", "0",
			"this machine's Claude Code is managed by Homebrew, so the control panel cannot upgrade it directly; on this machine run `brew upgrade claude-code@latest` (it can upgrade to 2.1.290)"},
		{"Homebrew output of no known shape falls back to the generic Homebrew reason",
			"2.1.280", "Claude is managed by Homebrew.\nSomething new happened.\n", "0", brewFallbackReason},
		{"output that does not mention Homebrew keeps the generic unchanged reason",
			"2.1.200", "Claude is up to date!\nUpdate available: 2.1.200 → 2.1.290\n", "0", upgradeUnchangedReason},
		{"a non-zero exit still reports the exit and the last line, even under Homebrew",
			"2.1.280", brewStableBehind, "1",
			"claude update failed (exit status 1): brew uninstall --cask claude-code && brew install --cask claude-code@latest"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := newUpgradeHarness(t)
			h.fake.write(t, h.fake.version, tc.version)
			h.fake.write(t, h.fake.out, tc.out)
			h.fake.write(t, h.fake.rc, tc.rc)
			h.relay.Start("ru-h", "claude")
			h.next(t)
			if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-h", State: "failed",
				FromVersion: tc.version, ToVersion: tc.version, Reason: tc.want}); got != want {
				t.Fatalf("final report = %+v, want %+v", got, want)
			}
		})
	}

	t.Run("under output far longer than the kept tail, with a line past the scanner's limit, the Homebrew notice at the end is still read and the update is not stalled", func(t *testing.T) {
		h := newUpgradeHarness(t)
		h.fake.write(t, h.fake.version, "2.1.285")
		noise := strings.Repeat("progress line\n", 5000) + strings.Repeat("x", 200000) + "\n"
		h.fake.write(t, h.fake.out, noise+brewStableUpToDate)
		h.relay.Start("ru-big", "claude")
		h.next(t)
		if got, want := h.next(t), (upgradeReport{UpgradeID: "ru-big", State: "failed",
			FromVersion: "2.1.285", ToVersion: "2.1.285", Reason: brewLaggingReason}); got != want {
			t.Fatalf("final report = %+v, want %+v", got, want)
		}
	})
}

func TestHomebrewUnchanged(t *testing.T) {
	t.Run("without the Homebrew line it does not answer", func(t *testing.T) {
		if latest, reason := homebrewUnchanged([]string{"Claude is up to date!"}, "2.1.288"); latest || reason != "" {
			t.Fatalf("answered %v, %q for output that never mentions Homebrew", latest, reason)
		}
	})
	t.Run("an unparseable current version under an up-to-date notice falls back", func(t *testing.T) {
		if _, reason := homebrewUnchanged([]string{"Claude is managed by Homebrew.", "Claude is up to date!"}, "weird"); reason != brewFallbackReason {
			t.Fatalf("reason = %q, want the fallback", reason)
		}
	})
	t.Run("without the tip line the lagging reason uses the default latest-cask command", func(t *testing.T) {
		_, got := homebrewUnchanged([]string{"Claude is managed by Homebrew.", "Claude is up to date!"}, "2.1.285")
		if got != brewLaggingReason {
			t.Fatalf("reason = %q, want %q", got, brewLaggingReason)
		}
	})
	t.Run("the lagging reason echoes the tip's command when Homebrew gives one", func(t *testing.T) {
		tip := "brew uninstall --cask claude-code@beta && brew install --cask claude-code@latest"
		_, got := homebrewUnchanged([]string{"Claude is managed by Homebrew.", "Claude is up to date!", tip}, "2.1.285")
		if want := strings.Replace(brewLaggingReason, brewDefaultLatestCmd, tip, 1); got != want {
			t.Fatalf("reason = %q, want %q", got, want)
		}
	})
	t.Run("every reason fits the reason cap", func(t *testing.T) {
		for _, out := range []string{brewLatestUpToDate, brewStableUpToDate, brewStableBehind} {
			_, got := homebrewUnchanged(strings.Split(out, "\n"), "2.1.288")
			if n := len([]rune(got)); n > upgradeReasonMaxRunes {
				t.Errorf("reason is %d runes, over the %d cap: %q", n, upgradeReasonMaxRunes, got)
			}
		}
	})
}

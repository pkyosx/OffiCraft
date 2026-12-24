// service_plist.go — replaces the station's own launchd plist when it still limits
// the CPU. An upgrade swaps only the binary, so an installed plist never gains a key
// that a newer installer writes.
//
// It runs at the very start of serve, before the database is opened: the reload
// costs one more start of the process, and a start that has not reached the
// pre-migration backup is over in a moment.
package main

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
)

const (
	reloadServiceSubcommand = "reload-service"

	// launchd puts the job's label here, and it survives the exec of an upgrade.
	launchdLabelEnv    = "XPC_SERVICE_NAME"
	serviceLabelPrefix = "com.officraft.serve"

	servicePlistPrevSuffix = ".prev"
	// While this file exists the plist is left alone, so a station whose reload was
	// rolled back does not reload again on every start.
	servicePlistFailedSuffix = ".reload-failed"

	// How long serve waits for the reload to end this process before it gives up
	// and serves under the old plist.
	serviceReloadGrace = 30 * time.Second

	servicePollInterval  = 200 * time.Millisecond
	serviceGoneAttempts  = 150
	serviceStartAttempts = 50
	serviceLoadAttempts  = 5
)

var launchdJobPID = regexp.MustCompile(`(?m)^\s*pid = (\d+)`)

type servicePlistOps struct {
	readFile      func(path string) ([]byte, error)
	writeFile     func(path string, data []byte, perm os.FileMode) error
	rename        func(from, to string) error
	run           func(name string, args ...string) (string, error)
	spawnDetached func(args ...string) error
	sleep         func(time.Duration)
}

func realServicePlistOps() servicePlistOps {
	return servicePlistOps{
		readFile:  os.ReadFile,
		writeFile: os.WriteFile,
		rename:    os.Rename,
		run: func(name string, args ...string) (string, error) {
			out, err := exec.Command(name, args...).CombinedOutput()
			return string(out), err
		},
		spawnDetached: spawnDetachedSelf,
		sleep:         time.Sleep,
	}
}

// Setsid takes the child out of this process group, so it survives the bootout of
// the job it was started from.
func spawnDetachedSelf(args ...string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	cmd := exec.Command(exe, args...)
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

// stationServicePlist is the plist launchd started this process from, or "" when
// this process is not a station service: a terminal, a member's shell (which carries
// the warden's label) and every other platform.
func stationServicePlist(env func(string) string, goos string, ppid int) string {
	label, home := env(launchdLabelEnv), env("HOME")
	isStation := label == serviceLabelPrefix || strings.HasPrefix(label, serviceLabelPrefix+".")
	if goos != "darwin" || ppid != 1 || !isStation || home == "" {
		return ""
	}
	return filepath.Join(home, "Library", "LaunchAgents", label+".plist")
}

// reloadServiceWithoutCPULimit normally does not return: the reload it starts ends
// this process. It returns when there is nothing to do, or when the reload did not
// happen, and the station then serves under the plist it has.
func reloadServiceWithoutCPULimit(ops servicePlistOps, plist string, out io.Writer) {
	if plist == "" {
		return
	}
	current, err := ops.readFile(plist)
	// A ProcessType somebody chose is theirs to keep.
	if err != nil || strings.Contains(string(current), "<key>ProcessType</key>") {
		return
	}
	if _, err := ops.readFile(plist + servicePlistFailedSuffix); err == nil {
		fmt.Fprintf(out, "[ocserverd] service plist: still limits the CPU; an earlier reload was rolled back (%s)\n", plist+servicePlistFailedSuffix)
		return
	}
	if err := ops.spawnDetached(reloadServiceSubcommand, plist); err != nil {
		fmt.Fprintf(out, "[ocserverd] service plist: could not start the reload: %v\n", err)
		return
	}
	fmt.Fprintf(out, "[ocserverd] service plist: it limits the CPU; restarting once under a new one\n")
	ops.sleep(serviceReloadGrace)
	// From here on the station migrates its database, so a reload that is only late
	// must not end this process any more. cmdReloadService looks for this file.
	if err := writeReloadFailed(ops, plist, "the reload took too long"); err != nil {
		fmt.Fprintf(out, "[ocserverd] service plist: cannot call off the reload: %v\n", err)
	}
	fmt.Fprintf(out, "[ocserverd] service plist: the reload did not happen; serving under the old one\n")
}

func writeReloadFailed(ops servicePlistOps, plist, reason string) error {
	return ops.writeFile(plist+servicePlistFailedSuffix, []byte(reason+"\nRemove this file to allow another attempt.\n"), 0o644)
}

func cmdReloadService(ops servicePlistOps, uid int, plist string, out io.Writer) int {
	logf := func(format string, a ...any) { fmt.Fprintf(out, "[reload-service] "+format+"\n", a...) }
	label := strings.TrimSuffix(filepath.Base(plist), ".plist")
	domain := fmt.Sprintf("gui/%d", uid)

	old, err := ops.readFile(plist)
	if err != nil {
		logf("cannot read %s: %v — nothing was changed", plist, err)
		return 1
	}
	staged := plist + ".new"
	if err := ops.writeFile(staged, old, 0o644); err != nil {
		logf("cannot write %s: %v — nothing was changed", staged, err)
		return 1
	}
	// plutil edits the installed file instead of rendering a new one, so whatever
	// the installer or the operator put in it stays.
	if msg, err := ops.run("plutil", "-insert", "ProcessType", "-string", "Interactive", staged); err != nil {
		logf("plutil could not edit %s: %v %s — nothing was changed", staged, err, strings.TrimSpace(msg))
		return 1
	}
	if err := ops.writeFile(plist+servicePlistPrevSuffix, old, 0o644); err != nil {
		logf("cannot back up %s: %v — nothing was changed", plist, err)
		return 1
	}
	if _, err := ops.readFile(plist + servicePlistFailedSuffix); err == nil {
		logf("the station went on without the reload — nothing was changed")
		return 1
	}
	if err := ops.rename(staged, plist); err != nil {
		logf("cannot replace %s: %v — nothing was changed", plist, err)
		return 1
	}
	reloadErr := reloadLaunchdJob(ops, domain, label, plist)
	if reloadErr == nil {
		logf("%s runs without a CPU limit; the previous plist is %s", label, plist+servicePlistPrevSuffix)
		return 0
	}

	logf("reload failed: %v — going back to the previous plist", reloadErr)
	if err := writeReloadFailed(ops, plist, reloadErr.Error()); err != nil {
		logf("cannot write %s: %v", plist+servicePlistFailedSuffix, err)
	}
	if err := ops.writeFile(plist, old, 0o644); err != nil {
		logf("cannot restore %s: %v", plist, err)
	}
	if err := reloadLaunchdJob(ops, domain, label, plist); err != nil {
		logf("CRITICAL: the station is not running: %v — start it with: launchctl bootstrap %s %s", err, domain, plist)
		return 1
	}
	logf("%s runs under the previous plist again", label)
	return 1
}

// launchd reads a plist only at bootstrap, so the job has to leave and come back.
func reloadLaunchdJob(ops servicePlistOps, domain, label, plist string) error {
	target := domain + "/" + label
	_, _ = ops.run("launchctl", "bootout", target)
	// bootout is asynchronous, and a bootstrap before the label is gone fails.
	for i := 0; i < serviceGoneAttempts; i++ {
		if _, err := ops.run("launchctl", "print", target); err != nil {
			break
		}
		ops.sleep(servicePollInterval)
	}
	var err error
	var msg string
	for i := 0; i < serviceLoadAttempts; i++ {
		if msg, err = ops.run("launchctl", "bootstrap", domain, plist); err == nil {
			break
		}
		ops.sleep(time.Second)
	}
	if err != nil {
		return fmt.Errorf("launchctl bootstrap: %w %s", err, strings.TrimSpace(msg))
	}
	// Without -k: that would kill the process RunAtLoad just started, and launchd
	// then waits ThrottleInterval before the next start.
	_, _ = ops.run("launchctl", "kickstart", target)
	for i := 0; i < serviceStartAttempts; i++ {
		if state, err := ops.run("launchctl", "print", target); err == nil && launchdJobPID.MatchString(state) {
			return nil
		}
		ops.sleep(servicePollInterval)
	}
	return fmt.Errorf("launchd did not start %s", label)
}

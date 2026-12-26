package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// The runtime-upgrade relay: the owner starts a Claude Code or Codex upgrade
// from the cockpit, the server sends runtime_upgrade, and this file runs the
// runtime's own update command with the binary and environment members launch
// with, reading its --version before and after. A runtime already at the newest
// published version is not updated. On a machine without the runtime it runs the
// runtime's official installer instead.

const (
	rpcRuntimeUpgrade = "runtime_upgrade"

	runtimeUpgradePath = "/api/monitoring/runtime-upgrade"

	// The server's idle cap (20 minutes, server/ocserverd/runtime_upgrade.go)
	// must stay above this, so a stuck update is reported failed by the warden
	// before the server expires it.
	upgradeProcessCap = 10 * time.Minute

	upgradeReasonMaxRunes = 300

	// Well under the 5 seconds a warden restart waits for a running upgrade.
	latestVersionTimeout = 3 * time.Second
	latestVersionMaxBody = 1 << 20

	// upgradeTailLines bounds what is kept of a command's output: enough
	// for Homebrew's whole notice, whatever else the update printed before it.
	upgradeTailLines     = 64
	upgradeTailLineRunes = 512
)

func refuseRealUpgradeInTest(bin string) {
	refuseRealPathInTest("upgrade", bin)
}

func startUpgradeProcess(shell, script, bin string) (*loginProc, error) {
	refuseRealUpgradeInTest(bin)
	return startGroupProcess(shell, script)
}

// upgradeTarget is what differs between the runtimes an upgrade can run for.
type upgradeTarget struct {
	label string
	cli   string
	// installerURL and installerShell make up the command docs/guide/install.md
	// gives for this runtime.
	installerURL   string
	installerShell string
	// latestURL is where that installer reads the newest version from, and
	// parseLatest picks the version out of the answer.
	latestURL   string
	parseLatest func(body []byte) string
	// command answers the shell script that execs `<bin> <subcommand>` under the
	// member's launch environment, and the env render it sources.
	command func(p *loginProber, bin, renderName, subcommand string, opts claudeCommandOpts) (string, string)
	// parseVersion picks the version out of the non-empty fields of `--version`.
	parseVersion func(fields []string) string
	// unchanged reads the update's output after the version did not change:
	// latest when it says that version is the newest one, else why it did not
	// change, "" to keep the generic reason.
	unchanged func(output []string, version string) (latest bool, reason string)
	// failureReason explains a non-zero exit from the update's output; false
	// keeps the generic reason, which quotes causeLine.
	failureReason func(output []string) (string, bool)
	// notCause matches the lines of a failed update that are never its cause; nil
	// for none.
	notCause *regexp.Regexp
	// failsAfterUpgrading marks an update that can exit non-zero once the CLI
	// itself is upgraded: `codex update` then also updates its background
	// server, which members do not use.
	failsAfterUpgrading bool
}

func (t upgradeTarget) updateCmd() string  { return t.cli + " update" }
func (t upgradeTarget) versionCmd() string { return t.cli + " --version" }

// installScript holds the whole download before any of it runs: piped straight
// into the shell, an interrupted download runs the part that arrived.
func (t upgradeTarget) installScript() (bin, subcommand string) {
	return "/bin/sh", "-c " + shellQuote("s=$(curl -fsSL "+t.installerURL+`) && printf '%s\n' "$s" | `+t.installerShell)
}

var upgradeTargets = map[string]upgradeTarget{
	"claude": {
		label:          "Claude Code",
		cli:            "claude",
		installerURL:   "https://claude.ai/install.sh",
		installerShell: "bash",
		latestURL:      "https://downloads.claude.ai/claude-code-releases/latest",
		parseLatest:    func(body []byte) string { return strings.TrimSpace(string(body)) },
		command:        (*loginProber).claudeCommand,
		parseVersion:   func(fields []string) string { return fields[0] },
		unchanged:      claudeUnchanged,
		failureReason:  func([]string) (string, bool) { return "", false },
		notCause:       claudeNotCauseLine,
	},
	"codex": {
		label:        "Codex",
		cli:          "codex",
		installerURL: "https://chatgpt.com/codex/install.sh",
		// Without CODEX_NON_INTERACTIVE the installer offers to start Codex.
		installerShell: "CODEX_NON_INTERACTIVE=1 sh",
		latestURL:      "https://releases.openai.com/codex/channels/latest",
		parseLatest:    parseCodexRelease,
		command: func(p *loginProber, bin, renderName, subcommand string, opts claudeCommandOpts) (string, string) {
			return p.codexCommand(renderName, "exec "+shellQuote(bin)+" "+subcommand, opts)
		},
		parseVersion:  func(fields []string) string { return fields[len(fields)-1] },
		unchanged:     codexUnchanged,
		failureReason: codexUpdateFailureReason,

		failsAfterUpgrading: true,
	},
}

type UpgradeSeam interface {
	Start(upgradeID, runtime string)
	Abandon()
}

type upgradeReport struct {
	UpgradeID   string
	State       string
	FromVersion string
	ToVersion   string
	Reason      string
}

// upgradeReporter answers the state the server now holds ("" when the POST did
// not land).
type upgradeReporter func(upgradeReport) string

type upgradeRun struct {
	id        string
	target    upgradeTarget
	proc      *loginProc
	done      chan struct{}
	abandoned bool
	timedOut  bool
	// installing is set before the installer starts and never cleared.
	installing bool
}

// upgradeStep is one command run on the machine: an update or an install.
type upgradeStep struct {
	name       string
	bin        string
	subcommand string
	// failureReason explains a non-zero exit from the output; false keeps the
	// generic reason, which quotes causeLine.
	failureReason func(output []string) (string, bool)
	notCause      *regexp.Regexp
}

type upgradeRelay struct {
	prober     *loginProber
	progress   upgradeReporter
	start      loginStarter
	resolveBin func(runtime string) string
	remove     func(string) error
	fetch      func(url string) ([]byte, error)
	cap        time.Duration
	// afterUpgrade runs once the update command has ended, however it ended, so
	// the next heartbeat reads the version again instead of the cached one.
	afterUpgrade func()
	logf         func(string, ...any)

	mu      sync.Mutex
	current *upgradeRun
}

func newUpgradeRelay(prober *loginProber, progress upgradeReporter, afterUpgrade func(),
	logf func(string, ...any)) *upgradeRelay {
	return &upgradeRelay{
		prober:   prober,
		progress: progress,
		start:    startUpgradeProcess,
		resolveBin: func(runtime string) string {
			if runtime == "codex" {
				return resolveCodexBin(prober.env)
			}
			return resolveClaudeBin(prober.env)
		},
		remove:       prober.remove,
		fetch:        fetchLatestVersion,
		cap:          upgradeProcessCap,
		afterUpgrade: afterUpgrade,
		logf:         logf,
	}
}

func (r *upgradeRelay) log(format string, args ...any) {
	if r.logf != nil {
		r.logf("[ocwarden upgrade] "+format, args...)
	}
}

func (r *upgradeRelay) fail(rep upgradeReport, reason string) {
	rep.State, rep.Reason = "failed", reason
	r.log("%s: failed", rep.UpgradeID)
	r.progress(rep)
}

// Start returns at once: the update runs on its own goroutine, never on the
// command reader's.
func (r *upgradeRelay) Start(upgradeID, runtime string) {
	target, ok := upgradeTargets[runtime]
	if !ok {
		r.fail(upgradeReport{UpgradeID: upgradeID}, fmt.Sprintf("this warden can upgrade only Claude Code and Codex, not %q", runtime))
		return
	}
	r.mu.Lock()
	if cur := r.current; cur != nil {
		r.mu.Unlock()
		if cur.id != upgradeID {
			r.fail(upgradeReport{UpgradeID: upgradeID}, "another "+cur.target.label+" install or upgrade is already in progress on this machine; wait for it to finish and try again")
		}
		return
	}
	run := &upgradeRun{id: upgradeID, target: target, done: make(chan struct{})}
	r.current = run
	r.mu.Unlock()
	go func() {
		// Otherwise the machine list shows no sign-in state until the next
		// interval check, as if there were nothing left to do. After the run has
		// ended, so a slow check does not refuse the next install.
		if installed := r.run(run); installed {
			r.prober.checkNow(target.cli)
		}
	}()
}

// run answers whether it installed a runtime the machine did not have.
func (r *upgradeRelay) run(run *upgradeRun) (installed bool) {
	defer func() {
		r.mu.Lock()
		r.current = nil
		r.mu.Unlock()
		close(run.done)
	}()
	rep := upgradeReport{UpgradeID: run.id}
	target := run.target
	bin := r.resolveBin(target.cli)
	r.prober.prepareLaunchEnv()
	if bin == "" {
		return r.install(run, rep)
	}
	from, err := r.version(target, bin, run.id)
	if err != nil {
		r.fail(rep, "could not read the "+target.label+" version before the upgrade ("+target.versionCmd()+": "+err.Error()+"); the upgrade was not run")
		return false
	}
	if r.wasAbandoned(run) {
		return false
	}
	rep.FromVersion = from
	if r.isNewest(target, from) {
		if r.wasAbandoned(run) {
			return false
		}
		// The machine list can still show the version before this one.
		if r.afterUpgrade != nil {
			r.afterUpgrade()
		}
		rep.State, rep.ToVersion = "succeeded", from
		r.log("%s: %s is already the latest; %s was not run", run.id, from, target.updateCmd())
		r.progress(rep)
		return false
	}
	if r.wasAbandoned(run) {
		return false
	}
	rep.State = "running"
	r.log("%s: running %s from %s", run.id, target.updateCmd(), from)
	if r.serverEnded(rep) {
		return false
	}

	procReason, output := r.runStep(run, upgradeStep{
		name: target.updateCmd(), bin: bin, subcommand: "update",
		failureReason: target.failureReason, notCause: target.notCause,
	})
	if r.wasAbandoned(run) {
		return false
	}
	if r.afterUpgrade != nil {
		r.afterUpgrade()
	}
	to, verr := r.version(target, bin, run.id)
	if verr == nil {
		rep.ToVersion = to
	}
	upgradedAnyway := target.failsAfterUpgrading && !r.hasTimedOut(run) && versionRaised(rep)
	switch {
	case procReason != "" && !upgradedAnyway:
		r.fail(rep, procReason)
	case verr != nil:
		r.fail(rep, target.updateCmd()+" finished, but the "+target.label+" version after the upgrade could not be read ("+target.versionCmd()+": "+verr.Error()+")")
	default:
		r.conclude(target, rep, output)
	}
	return false
}

// isNewest answers whether no newer version than have is published. Anything it
// cannot tell is false: the update then runs and says for itself. So does a
// machine on Claude Code's stable channel, which trails the version read here.
func (r *upgradeRelay) isNewest(target upgradeTarget, have string) bool {
	body, err := r.fetch(target.latestURL)
	if err != nil {
		r.log("could not look up the latest %s: %v", target.label, err)
		return false
	}
	latest, okLatest := parseDottedVersion(target.parseLatest(body))
	installed, okInstalled := parseDottedVersion(have)
	return okLatest && okInstalled && compareCodexModelVersions(installed, latest) >= 0
}

// Not http.DefaultTransport: on a machine that joined the channel, that one
// refuses every https host but the station.
var latestVersionTransport = &http.Transport{
	Proxy: http.ProxyFromEnvironment,
	// The client's timeout does not end a connection attempt still in progress.
	DialContext:         (&net.Dialer{Timeout: latestVersionTimeout}).DialContext,
	TLSHandshakeTimeout: latestVersionTimeout,
	ForceAttemptHTTP2:   true,
	DisableKeepAlives:   true,
}

func fetchLatestVersion(url string) ([]byte, error) {
	resp, err := (&http.Client{Timeout: latestVersionTimeout, Transport: latestVersionTransport}).Get(url)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s answered %s", url, resp.Status)
	}
	return io.ReadAll(io.LimitReader(resp.Body, latestVersionMaxBody))
}

func parseCodexRelease(body []byte) string {
	var release struct {
		TagName string `json:"tag_name"`
	}
	if json.Unmarshal(body, &release) != nil {
		return ""
	}
	return strings.TrimPrefix(release.TagName, "rust-v")
}

// serverEnded reports rep and answers whether the server had already ended
// this upgrade, in which case nothing may run.
func (r *upgradeRelay) serverEnded(rep upgradeReport) bool {
	switch r.progress(rep) {
	case "failed", "expired", "succeeded":
		r.log("%s: the server already ended this upgrade; not running it", rep.UpgradeID)
		return true
	}
	return false
}

// install reports no from_version at any point: that is how the control panel
// tells an install from an upgrade.
func (r *upgradeRelay) install(run *upgradeRun, rep upgradeReport) bool {
	target := run.target
	r.mu.Lock()
	run.installing = true
	abandoned := run.abandoned
	r.mu.Unlock()
	if abandoned {
		return false
	}
	rep.State = "running"
	r.log("%s: installing %s", run.id, target.label)
	if r.serverEnded(rep) {
		return false
	}
	name := "the " + target.label + " installer"
	bin, subcommand := target.installScript()
	reason, _ := r.runStep(run, upgradeStep{
		name: name, bin: bin, subcommand: subcommand,
		failureReason: func([]string) (string, bool) { return "", false },
	})
	if r.wasAbandoned(run) {
		return false
	}
	if r.afterUpgrade != nil {
		r.afterUpgrade()
	}
	if reason != "" {
		r.fail(rep, reason)
		return false
	}
	installed := r.resolveBin(target.cli)
	if installed == "" {
		r.fail(rep, name+" finished, but "+target.label+" is not in any place this machine's warden looks for it")
		return false
	}
	version, err := r.version(target, installed, run.id)
	if err != nil {
		r.fail(rep, name+" finished, but the installed "+target.label+" does not run ("+target.versionCmd()+": "+err.Error()+")")
		return false
	}
	rep.State, rep.ToVersion = "succeeded", version
	r.log("%s: installed %s %s", run.id, target.label, version)
	r.progress(rep)
	return true
}

func versionRaised(rep upgradeReport) bool {
	have, okTo := parseDottedVersion(rep.ToVersion)
	had, okFrom := parseDottedVersion(rep.FromVersion)
	return okTo && okFrom && compareCodexModelVersions(have, had) > 0
}

func (r *upgradeRelay) conclude(target upgradeTarget, rep upgradeReport, output []string) {
	have, okTo := parseDottedVersion(rep.ToVersion)
	had, okFrom := parseDottedVersion(rep.FromVersion)
	switch {
	case !okTo || !okFrom:
		r.fail(rep, fmt.Sprintf("could not parse the version %s reported (before the upgrade %s, after %s), so whether it upgraded cannot be told", target.label, rep.FromVersion, rep.ToVersion))
	case versionRaised(rep):
		rep.State = "succeeded"
		r.log("%s: succeeded %s -> %s", rep.UpgradeID, rep.FromVersion, rep.ToVersion)
		r.progress(rep)
	case compareCodexModelVersions(have, had) == 0:
		latest, reason := target.unchanged(output, rep.ToVersion)
		switch {
		case latest:
			rep.State = "succeeded"
			r.log("%s: %s is already the latest", rep.UpgradeID, rep.ToVersion)
			r.progress(rep)
		case reason != "":
			r.fail(rep, reason)
		default:
			r.fail(rep, "the version did not change (still "+rep.ToVersion+"): it may already be the latest, "+
				"or "+target.updateCmd()+" upgraded a different copy of "+target.label+" than the one members use")
		}
	default:
		r.fail(rep, "the version after the upgrade, "+rep.ToVersion+", is older than the one before it, "+rep.FromVersion)
	}
}

// runStep answers "" when the command exited 0, else why it did not,
// and the last upgradeTailLines non-blank lines it printed on either stream, in the
// order it printed them.
func (r *upgradeRelay) runStep(run *upgradeRun, step upgradeStep) (string, []string) {
	script, rendered := run.target.command(r.prober, step.bin, loginRenderPrefix+run.id, step.subcommand,
		claudeCommandOpts{selfDeleteRender: true})
	// One stream for both: read from two pipes, the lines can arrive in another
	// order than they were printed, and the last one is quoted as the cause.
	proc, err := r.start(r.prober.shell(), "exec 2>&1; "+script, step.bin)
	if err != nil {
		if rendered != "" {
			_ = r.remove(rendered)
		}
		return step.name + " could not start: " + err.Error(), nil
	}
	// Nobody can answer a prompt; a closed stdin makes one end instead of wait.
	_ = proc.stdin.Close()
	r.mu.Lock()
	run.proc = proc
	abandoned := run.abandoned
	r.mu.Unlock()
	if abandoned {
		proc.kill()
	}

	var (
		tailMu  sync.Mutex
		tail    []string
		readers sync.WaitGroup
	)
	read := func(stream io.Reader) {
		defer readers.Done()
		eachBoundedLine(stream, func(raw string) {
			if line := strings.TrimSpace(stripTerminalEscapes(raw)); line != "" {
				tailMu.Lock()
				if len(tail) == upgradeTailLines {
					tail = append(tail[:0], tail[1:]...)
				}
				tail = append(tail, clipRunes(line, upgradeTailLineRunes))
				tailMu.Unlock()
			}
		})
	}
	readers.Add(2)
	go read(proc.stdout)
	go read(proc.stderr)
	timer := time.AfterFunc(r.cap, func() {
		r.mu.Lock()
		run.timedOut = true
		r.mu.Unlock()
		proc.kill()
	})
	readers.Wait()
	waitErr := proc.wait()
	timer.Stop()
	if rendered != "" {
		_ = r.remove(rendered)
	}
	timedOut := r.hasTimedOut(run)
	tailMu.Lock()
	output := append([]string(nil), tail...)
	tailMu.Unlock()
	switch {
	case timedOut:
		r.log("%s: %s killed at its %s cap", run.id, step.name, r.cap)
		return fmt.Sprintf("%s did not finish within %s and was aborted", step.name, r.cap), output
	case waitErr != nil:
		r.log("%s: %s exited (%v)", run.id, step.name, waitErr)
		if reason, ok := step.failureReason(output); ok {
			return clipRunes(reason, upgradeReasonMaxRunes), output
		}
		reason := step.name + " failed (" + waitErr.Error() + ")"
		if len(output) > 0 {
			reason += ": " + clipRunes(causeLine(output, step.notCause), upgradeReasonMaxRunes)
		}
		return reason, output
	}
	r.log("%s: %s exited 0", run.id, step.name)
	return "", output
}

// causeLine answers the last line that can be the cause, or the last line when
// none can.
func causeLine(output []string, notCause *regexp.Regexp) string {
	for i := len(output) - 1; i >= 0 && notCause != nil; i-- {
		if !notCause.MatchString(output[i]) {
			return output[i]
		}
	}
	return output[len(output)-1]
}

// eachBoundedLine calls fn with every line of stream, keeping only the first
// 4 KiB of a longer one: unlike bufio.Scanner it never stops at a long line,
// which would leave the pipe undrained and the update blocked writing to it.
func eachBoundedLine(stream io.Reader, fn func(string)) {
	br := bufio.NewReaderSize(stream, 4096)
	for {
		chunk, err := br.ReadSlice('\n')
		line := string(chunk)
		for err == bufio.ErrBufferFull {
			_, err = br.ReadSlice('\n')
		}
		if line != "" {
			fn(strings.ToValidUTF8(strings.TrimSuffix(line, "\n"), ""))
		}
		if err != nil {
			return
		}
	}
}

// What the native installs' `claude update` prints when there is nothing to
// upgrade to (Claude Code 2.1.358). The second is a machine ahead of its channel.
var claudeLatestLine = regexp.MustCompile(`(?:^|\s)(?:Claude Code is up to date \(([0-9][0-9A-Za-z.+-]*)\)|You're running ([0-9][0-9A-Za-z.+-]*), which is newer than the )`)

// `claude update` ends a failure with the doctor hint, and its progress lines can
// arrive after the error (both seen with Claude Code 2.1.352).
var claudeNotCauseLine = regexp.MustCompile(`^(?:Current version: |Checking for updates|Updating to |Try running "claude doctor")`)

func claudeUnchanged(output []string, version string) (bool, string) {
	for _, line := range output {
		if m := claudeLatestLine.FindStringSubmatch(line); m != nil && (m[1] == version || m[2] == version) {
			return true, ""
		}
	}
	return homebrewUnchanged(output, version)
}

var (
	brewManagedLine   = regexp.MustCompile(`(?i)managed by homebrew`)
	brewUpToDateLine  = regexp.MustCompile(`(?i)\bup to date\b`)
	brewAvailableLine = regexp.MustCompile(`(?i)update available:\s*v?[0-9][0-9.]*\s*(?:→|->|=>)\s*v?([0-9]+(?:\.[0-9]+){0,5})\b`)
	brewUpgradeCmd    = regexp.MustCompile(`^brew upgrade(?: --cask)? claude-code(?:@[a-z]+)?$`)
	brewLatestCmd     = regexp.MustCompile(`^brew uninstall --cask claude-code(?:@[a-z]+)? && brew install --cask claude-code@latest$`)
)

const (
	brewDefaultUpgradeCmd = "brew upgrade claude-code"
	brewDefaultLatestCmd  = "brew uninstall --cask claude-code && brew install --cask claude-code@latest"
)

// homebrewUnchanged explains an unchanged version when `claude update`
// said Homebrew manages this install: it then only prints what to run and
// exits 0 without upgrading anything, so the generic reason would mislead.
func homebrewUnchanged(output []string, current string) (latest bool, reason string) {
	managed, upToDate := false, false
	target, upgradeCmd, latestCmd := "", brewDefaultUpgradeCmd, brewDefaultLatestCmd
	for _, line := range output {
		switch {
		case brewManagedLine.MatchString(line):
			managed = true
		case brewUpToDateLine.MatchString(line):
			upToDate = true
		case brewUpgradeCmd.MatchString(line):
			upgradeCmd = line
		case brewLatestCmd.MatchString(line):
			latestCmd = line
		}
		if m := brewAvailableLine.FindStringSubmatch(line); m != nil {
			target = m[1]
		}
	}
	if !managed {
		return false, ""
	}
	lagging := func(v string) string {
		return "this machine's Claude Code is managed by Homebrew's regular cask, whose newest version is only " + v +
			", below the " + notifyModMinClaudeVersion + " needed to receive notifications; on this machine switch to the latest cask: `" + latestCmd + "`"
	}
	if target != "" {
		if below, known := claudeBelowNotifyMinimum(target); known {
			if below {
				return false, lagging(target)
			}
			return false, "this machine's Claude Code is managed by Homebrew, so the control panel cannot upgrade it directly; on this machine run `" +
				upgradeCmd + "` (it can upgrade to " + target + ")"
		}
	}
	if upToDate && target == "" {
		if below, known := claudeBelowNotifyMinimum(current); known {
			if below {
				return false, lagging(current)
			}
			return true, ""
		}
	}
	return false, "this machine's Claude Code is managed by Homebrew, so the control panel cannot upgrade it directly; upgrade it with Homebrew on this machine"
}

// The lines `codex update` and the installers it runs print, as measured with
// Codex 0.125.0 to 0.179.0. A line that changes only loses its specific reason.
var (
	codexResolvedLine   = regexp.MustCompile(`Resolved version: ([0-9][0-9A-Za-z.+-]*)$`)
	codexBrewLatestLine = regexp.MustCompile(`(?i)latest version is already installed`)
	codexUndetectedLine = regexp.MustCompile(`Could not detect the Codex installation method`)
	codexDeniedLine     = regexp.MustCompile(`(?i)\bEACCES\b|permission denied`)
	codexUpdaterLine    = regexp.MustCompile("^Updating Codex via `([a-z]+) ")
	codexNoUpdaterLine  = regexp.MustCompile(`^Error: No such file or directory \(os error 2\)$`)
	codexWrapperLine    = regexp.MustCompile("^Error: `.*` failed with status ")
	// A Codex without the update subcommand takes the word as a prompt and
	// opens its terminal UI.
	codexNoUpdateLine = regexp.MustCompile(`^Error: stdin is not a terminal$`)
	codexNpmErrorLine = regexp.MustCompile(`^npm (?:error|ERR!) (.+)$`)
	codexNpmWarnLine  = regexp.MustCompile(`^npm (?:warn|WARN) `)
	// npm prints these around the line that says what went wrong.
	codexNpmDetailLine = regexp.MustCompile(`^(?:code|errno|syscall|path|dest) |^A complete log of this run`)
)

func codexUnchanged(output []string, version string) (latest bool, reason string) {
	for _, line := range output {
		if m := codexResolvedLine.FindStringSubmatch(line); m != nil && m[1] == version {
			return true, ""
		}
		if codexBrewLatestLine.MatchString(line) {
			return true, ""
		}
	}
	return false, ""
}

// codexUpdateFailureReason exists because the last line `codex update` prints
// names only the installer's exit status; the cause is further up.
func codexUpdateFailureReason(output []string) (string, bool) {
	var updater, npmError, last string
	denied, noUpdater := false, false
	for _, line := range output {
		switch {
		case codexUndetectedLine.MatchString(line):
			return "codex update cannot tell how Codex was installed on this machine; on this machine upgrade it the way it was installed", true
		case updater == "" && codexNoUpdateLine.MatchString(line):
			return "this machine's Codex is too old to upgrade itself; on this machine upgrade it the way it was installed", true
		case codexNoUpdaterLine.MatchString(line):
			noUpdater = true
		case codexWrapperLine.MatchString(line), codexNpmWarnLine.MatchString(line):
			continue
		}
		if m := codexUpdaterLine.FindStringSubmatch(line); m != nil {
			updater = m[1]
			continue
		}
		if m := codexNpmErrorLine.FindStringSubmatch(line); m != nil && npmError == "" && !codexNpmDetailLine.MatchString(m[1]) {
			npmError = m[1]
		}
		denied = denied || codexDeniedLine.MatchString(line)
		last = line
	}
	switch {
	case denied:
		return "codex update has no permission to replace the Codex on this machine; on this machine upgrade it with the account that installed it", true
	case noUpdater && updater != "":
		return "codex update needs `" + updater + "`, which members on this machine cannot find; on this machine upgrade Codex the way it was installed", true
	case npmError != "":
		return "codex update failed: " + npmError, true
	case last != "":
		return "codex update failed: " + last, true
	}
	return "", false
}

func (r *upgradeRelay) hasTimedOut(run *upgradeRun) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return run.timedOut
}

func (r *upgradeRelay) wasAbandoned(run *upgradeRun) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return run.abandoned
}

// version reads the runtime's `--version` through the same launch prologue a
// member's runs under.
func (r *upgradeRelay) version(target upgradeTarget, bin, upgradeID string) (string, error) {
	if r.prober.keep == nil {
		return "", errors.New("this warden has no runner that can run the version query")
	}
	script, rendered := target.command(r.prober, bin, loginRenderPrefix+upgradeID, "--version", claudeCommandOpts{})
	out, err := r.prober.keep.RunKeepStdout(r.prober.shell(), "-c", script)
	if rendered != "" {
		_ = r.remove(rendered)
	}
	if err != nil {
		return "", errors.New(clipRunes(strings.TrimSpace(err.Error()), upgradeReasonMaxRunes))
	}
	fields := strings.Fields(out)
	if len(fields) == 0 {
		return "", errors.New("no output")
	}
	return target.parseVersion(fields), nil
}

func clipRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n]) + "…"
}

// Abandon kills a running update before the warden execs itself in
// place: the exec would orphan it and nobody would report its end.
func (r *upgradeRelay) Abandon() {
	r.mu.Lock()
	run := r.current
	var proc *loginProc
	what := "upgrade"
	if run != nil {
		run.abandoned = true
		proc = run.proc
		if run.installing {
			what = "install"
		}
	}
	r.mu.Unlock()
	if run == nil {
		return
	}
	if proc != nil {
		proc.kill()
	}
	r.progress(upgradeReport{UpgradeID: run.id, State: "failed",
		Reason: "the warden restarted to update itself, so the " + what + " was aborted; start the " + what + " again"})
	select {
	case <-run.done:
	case <-time.After(5 * time.Second):
	}
}

func newUpgradeReporter(cfg Config) upgradeReporter {
	post := httpPoster(&http.Client{Timeout: commandReportTimeout}, cfg.Base, cfg.Token)
	return func(rep upgradeReport) string {
		if cfg.Token == "" {
			return ""
		}
		_, body := post(runtimeUpgradePath, upgradeReportPayload(rep))
		state, _ := body["state"].(string)
		return state
	}
}

func upgradeReportPayload(rep upgradeReport) map[string]any {
	payload := map[string]any{"upgrade_id": rep.UpgradeID, "state": rep.State}
	if rep.FromVersion != "" {
		payload["from_version"] = rep.FromVersion
	}
	if rep.ToVersion != "" {
		payload["to_version"] = rep.ToVersion
	}
	if rep.Reason != "" {
		payload["reason"] = rep.Reason
	}
	return payload
}

var errUpgradeArgs = errors.New("command: runtime_upgrade frame missing a valid upgrade_id")

func dispatchUpgrade(cmd *Command, upgrade UpgradeSeam) error {
	if upgrade == nil {
		return fmt.Errorf("command: %s refused: upgrade seam not wired", cmd.RPC)
	}
	id, _ := argString(cmd.Args, "upgrade_id")
	if !loginIDPattern.MatchString(id) {
		return errUpgradeArgs
	}
	runtime, _ := argString(cmd.Args, "runtime")
	upgrade.Start(id, runtime)
	return nil
}

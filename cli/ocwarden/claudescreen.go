package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"shared"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

// Exported on every Claude member's launch line, after the CLAUDE_* purge
// (which would otherwise delete them). DISABLE_ACCOUNT_DIALOG keeps the
// "session belongs to another account" picker from blocking a member after the
// machine's login changes org; RETRY_WATCHDOG turns the usage-limit menu into a
// status line that retries by itself, so nobody has to answer it.
const (
	claudeDisableAccountDialogEnv = "CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG"
	claudeRetryWatchdogEnv        = "CLAUDE_CODE_RETRY_WATCHDOG"
)

func claudeMemberEnvPairs() [][2]string {
	return [][2]string{
		{claudeDisableAccountDialogEnv, "1"},
		{claudeRetryWatchdogEnv, "1"},
	}
}

// The member_screens states on the telemetry wire (spec/openapi.json
// MemberScreenReportDTO).
const (
	screenUsageLimitWaiting     = "usage_limit_waiting"
	screenAccountDialogContinue = "account_dialog_continued"
	screenAccountDialogStuck    = "account_dialog_stuck"
	screenOrgRestarted          = "org_change_restarted"
	screenOrgRestartStuck       = "org_change_restart_stuck"
)

// ⚠️ Every pattern below is Claude Code's own wording, not a contract. A
// rewording makes the match fail silently: the member then shows no
// usage-limit warning, or sits on the account picker again. The account picker
// is pinned by a real recording (testdata/claudescreen); the usage-limit texts
// have no recording and are hand-written.
var (
	// ✻ Weekly limit reached · retrying in 5h (Dec 10 at 2pm) · attempt 1/300
	watchdogLimitRe = regexp.MustCompile(`([A-Za-z0-9][A-Za-z0-9 -]*?) limit reached · retrying in [^·\n(]*\(([^)\n]+)\)`)
	// You've hit your weekly limit · resets Dec 10 at 2pm (Asia/Taipei)
	limitMenuRe = regexp.MustCompile(`(?m)You[’']ve hit your ([A-Za-z0-9 -]+?) limit · resets ([^\n(]+?)(?:\s*\(([^)\n]+)\))?[\s│]*$`)
)

const (
	limitMenuChoice           = "Stop and wait for limit to reset"
	accountDialogFooter       = "Enter to confirm · Esc to exit"
	accountDialogContinueText = "Continue, and don't ask again for"
	accountDialogCursor       = "❯ "
	accountDialogRule         = '▔'
)

var (
	accountDialogHeaders      = []string{"This session belongs to another account", "This session belongs to another organization"}
	accountDialogInfoPrefixes = []string{"Started as", "Logged in as"}
	// A line that is none of these (a wrapped option, a new option) makes the
	// row count unreliable, and the arrows would land on the wrong option.
	accountDialogOptionPrefixes = []string{"Exit Claude Code", "Change login", "Copy to ", accountDialogContinueText}
)

type limitScreen struct {
	limit, reset, zone string
}

func parseLimitScreen(pane string) (limitScreen, bool) {
	if m := watchdogLimitRe.FindStringSubmatch(pane); m != nil {
		return limitScreen{limit: strings.ToLower(strings.TrimSpace(m[1])), reset: strings.TrimSpace(m[2])}, true
	}
	if !strings.Contains(pane, limitMenuChoice) {
		return limitScreen{}, false
	}
	if m := limitMenuRe.FindStringSubmatch(pane); m != nil {
		return limitScreen{limit: strings.ToLower(strings.TrimSpace(m[1])), reset: strings.TrimSpace(m[2]), zone: strings.TrimSpace(m[3])}, true
	}
	return limitScreen{}, false
}

type accountDialog struct {
	options     []string
	continueRow int // index into options, -1 when there is no such option
	cursorRow   int // index into options, -1 when no option carries ❯
}

type dialogShape int

const (
	dialogAbsent dialogShape = iota
	// dialogOffLayout: the picker is up (its footer is the pane's last line and
	// its header is below the last rule) but not laid out as expected. It is
	// reported stuck and never gets a key.
	dialogOffLayout
	dialogAsDrawn
)

// parseAccountDialog recognises the picker only as Claude Code draws it: a ▔
// rule, the header, the "Started as / Logged in as" block, the options, and the
// footer as the last non-blank line of the pane. A member's own output always
// has the input box below it, so text a member printed (a quote, a test
// fixture, scrollback) is never the dialog, and a key is only ever pressed on
// the live dialog as drawn.
func parseAccountDialog(pane string) (accountDialog, dialogShape) {
	lines := strings.Split(strings.ReplaceAll(pane, "\r", ""), "\n")
	footer := len(lines) - 1
	for footer >= 0 && strings.TrimSpace(lines[footer]) == "" {
		footer--
	}
	if footer < 0 || strings.TrimSpace(lines[footer]) != accountDialogFooter {
		return accountDialog{}, dialogAbsent
	}
	rule := -1
	for i := footer - 1; i >= 0; i-- {
		if isRuleLine(lines[i]) {
			rule = i
			break
		}
	}
	if rule < 0 {
		return accountDialog{}, dialogAbsent
	}
	var blocks [][]string
	var cur []string
	headed := false
	for _, l := range lines[rule+1 : footer] {
		if t := strings.TrimSpace(l); t != "" {
			cur = append(cur, t)
			headed = headed || oneOf(t, accountDialogHeaders)
			continue
		}
		if cur != nil {
			blocks, cur = append(blocks, cur), nil
		}
	}
	if cur != nil {
		blocks = append(blocks, cur)
	}
	if !headed {
		return accountDialog{}, dialogAbsent
	}
	if d, ok := accountDialogOfBlocks(blocks); ok {
		return d, dialogAsDrawn
	}
	return accountDialog{}, dialogOffLayout
}

func accountDialogOfBlocks(blocks [][]string) (accountDialog, bool) {
	if len(blocks) != 3 || len(blocks[0]) != 1 || !oneOf(blocks[0][0], accountDialogHeaders) {
		return accountDialog{}, false
	}
	for _, l := range blocks[1] {
		if !hasAnyPrefix(l, accountDialogInfoPrefixes) {
			return accountDialog{}, false
		}
	}
	d := accountDialog{continueRow: -1, cursorRow: -1}
	for i, l := range blocks[2] {
		if strings.HasPrefix(l, accountDialogCursor) {
			if d.cursorRow >= 0 {
				return accountDialog{}, false
			}
			d.cursorRow = i
			l = strings.TrimSpace(strings.TrimPrefix(l, accountDialogCursor))
		}
		if !hasAnyPrefix(normalizeQuotes(l), accountDialogOptionPrefixes) {
			return accountDialog{}, false
		}
		if d.continueRow < 0 && strings.HasPrefix(normalizeQuotes(l), accountDialogContinueText) {
			d.continueRow = i
		}
		d.options = append(d.options, l)
	}
	return d, true
}

func isRuleLine(l string) bool {
	t := strings.TrimSpace(l)
	return t != "" && strings.Trim(t, string(accountDialogRule)) == ""
}

func oneOf(s string, set []string) bool {
	for _, c := range set {
		if s == c {
			return true
		}
	}
	return false
}

func hasAnyPrefix(s string, prefixes []string) bool {
	for _, p := range prefixes {
		if strings.HasPrefix(s, p) {
			return true
		}
	}
	return false
}

func sameOptions(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func sameDialog(a, b accountDialog) bool {
	return sameOptions(a.options, b.options) && a.continueRow == b.continueRow && a.cursorRow == b.cursorRow
}

func normalizeQuotes(s string) string {
	return strings.ReplaceAll(s, "’", "'")
}

var resetClockRe = regexp.MustCompile(`(?i)^(?:([A-Z][a-z]{2})\w*\s+(\d{1,2})(?:,)?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)$`)

// A reset Claude Code prints is never more than a week ahead (the weekly
// limit). A time up to an hour behind now is a reset that has just happened
// while its line is still on screen: reading it as tomorrow or next year would
// keep the member's warning up for a day or a year.
const (
	resetWindowBehind = time.Hour
	resetWindowAhead  = 8 * 24 * time.Hour
)

// parseResetTime reads Claude Code's reset text ("Dec 10 at 2pm", "2:30pm").
// Claude Code prints it in the machine's own timezone (the old menu names it in
// parentheses), so loc is the machine's zone unless the screen named another.
// The text has no year (or no date), so it is read as the candidate nearest to
// now inside the reset window, or the nearest one at all when none is inside.
// Anything else is unparsed (false).
func parseResetTime(text, zone string, now time.Time, loc *time.Location) (time.Time, bool) {
	if zone != "" {
		if z, err := time.LoadLocation(zone); err == nil {
			loc = z
		}
	}
	m := resetClockRe.FindStringSubmatch(strings.TrimSpace(text))
	if m == nil {
		return time.Time{}, false
	}
	hour, _ := strconv.Atoi(m[3])
	minute := 0
	if m[4] != "" {
		minute, _ = strconv.Atoi(m[4])
	}
	if hour < 1 || hour > 12 || minute > 59 {
		return time.Time{}, false
	}
	hour %= 12
	if strings.EqualFold(m[5], "pm") {
		hour += 12
	}
	local := now.In(loc)
	var candidates []time.Time
	if m[1] == "" {
		for _, d := range []int{-1, 0, 1} {
			candidates = append(candidates, time.Date(local.Year(), local.Month(), local.Day()+d, hour, minute, 0, 0, loc))
		}
	} else {
		month, err := time.Parse("Jan", m[1])
		if err != nil {
			return time.Time{}, false
		}
		day, _ := strconv.Atoi(m[2])
		for _, y := range []int{-1, 0, 1} {
			if t := time.Date(local.Year()+y, month.Month(), day, hour, minute, 0, 0, loc); t.Day() == day {
				candidates = append(candidates, t)
			}
		}
	}
	if len(candidates) == 0 {
		return time.Time{}, false
	}
	lo, hi := local.Add(-resetWindowBehind), local.Add(resetWindowAhead)
	best, bestIn := candidates[0], false
	for i, c := range candidates {
		in := !c.Before(lo) && !c.After(hi)
		closer := absDuration(c.Sub(local)) < absDuration(best.Sub(local))
		if i == 0 || (in && !bestIn) || (in == bestIn && closer) {
			best, bestIn = c, in
		}
	}
	return best, true
}

func absDuration(d time.Duration) time.Duration {
	if d < 0 {
		return -d
	}
	return d
}

type memberScreen struct {
	MemberID  string
	State     string
	Limit     string
	ResetText string
	ResetsAt  *float64
}

func (s memberScreen) wire() map[string]any {
	out := map[string]any{"member_id": s.MemberID, "state": s.State}
	if s.Limit != "" {
		out["limit"] = s.Limit
	}
	if s.ResetText != "" {
		out["reset_text"] = s.ResetText
	}
	if s.ResetsAt != nil {
		out["resets_at"] = *s.ResetsAt
	}
	return out
}

// screenWatcher reads each Claude member's pane once per heartbeat. It never
// presses a key on the usage-limit menu: one of its options spends money. The
// only key it sends to a waiting member is the org-change restart
// (restartForOrg).
type screenWatcher struct {
	run       func(name string, args ...string) (string, error)
	socket    string
	agentHome string
	isClaude  func(workdir string) bool
	now       func() time.Time
	sleep     func(time.Duration)
	loc       *time.Location
	logf      func(string, ...any)

	mu sync.Mutex
	// dialogs is the account picker episode per member, from the first round
	// the picker is recognised until a round it is not.
	dialogs map[string]*dialogEpisode
	// last answers a capture that failed this round: one missed read must not end
	// an episode and start a second one (and a second chat) on the next.
	last map[string]memberScreen
	// Events stay queued until a heartbeat carrying them is accepted.
	pending []memberScreen
	// orgEvents holds a change's restart results until the heartbeat that first
	// carries the new org: one sent with the old org reads to the server as a
	// restart without a hop, and the Owner is told the wrong org.
	orgEvents []memberScreen
	// org is the login organisation last read; zero until the first read, which
	// is never a change.
	org loginOrg
	// told is the org the heartbeats carry. It stays at the old org while a
	// change's restarts are owed or running, and moves on together with
	// orgEvents, so the server gets the new org and all its restart results in
	// one notice.
	told   loginOrg
	change *orgChange
	// restarting holds the members whose restart runs off the heartbeat; a
	// member in it gets no second sequence, whichever change asks.
	restarting map[string]bool
	spawn      func(func())
}

type loginOrg struct{ uuid, name string }

type orgChange struct {
	// settled holds the members already restarted, or found not waiting, for
	// this change: each is tried once per change.
	settled map[string]bool
	rounds  int
}

// orgChangeMaxRounds bounds how many heartbeats a change waits for sessions
// that could not be listed or panes that could not be read; past it the new
// org is reported and those members are left as they are.
const orgChangeMaxRounds = 3

func newScreenWatcher(runner CmdRunner, socket, agentHome string, logf func(string, ...any)) *screenWatcher {
	r := withRunTimeout(runner, notifyModCaptureBudget)
	return &screenWatcher{
		run:       r.Run,
		socket:    socket,
		agentHome: agentHome,
		isClaude: func(workdir string) bool {
			info, err := os.Stat(filepath.Join(workdir, notifyModDirName))
			return err == nil && info.IsDir()
		},
		now:        time.Now,
		sleep:      time.Sleep,
		loc:        time.Local,
		logf:       logf,
		last:       map[string]memberScreen{},
		dialogs:    map[string]*dialogEpisode{},
		restarting: map[string]bool{},
		spawn:      func(f func()) { go f() },
	}
}

func (w *screenWatcher) noteOrg(uuid, name string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	read := loginOrg{uuid, name}
	switch {
	case w.org.uuid == "":
		w.told = read
	case uuid != w.org.uuid:
		w.change = &orgChange{settled: map[string]bool{}}
	case w.change == nil && len(w.restarting) == 0 && len(w.orgEvents) == 0:
		w.told = read
	}
	w.org = read
}

func (w *screenWatcher) toldOrg() loginOrg {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.told
}

// endOrgRoundLocked counts a heartbeat against the change, and moves the
// reported org on once nothing is owed or running. Held restart results are
// released only on a heartbeat that carries both member screens and the login
// org (carries): one without the org would have the server name the old org.
func (w *screenWatcher) endOrgRoundLocked(owed, carries bool) {
	if w.change != nil {
		w.change.rounds++
		if !owed || w.change.rounds >= orgChangeMaxRounds {
			if owed {
				w.logf("org changed; members not read for %d heartbeats left as they are", w.change.rounds)
			}
			w.change = nil
		}
	}
	if w.change == nil && len(w.restarting) == 0 && (carries || len(w.orgEvents) == 0) {
		w.told = w.org
		w.pending = append(w.pending, w.orgEvents...)
		w.orgEvents = nil
	}
}

// observe answers the member_screens list and how many queued events it
// carries; ok=false means the sessions could not be listed, and the heartbeat
// then says nothing rather than "nobody is waiting". After a login org change
// each member waiting out a usage limit is restarted off the heartbeat; its
// result is held for the heartbeat that reports the new org. withOrg says
// whether this heartbeat carries the login org.
func (w *screenWatcher) observe(withOrg bool) (screens []map[string]any, events int, ok bool) {
	out, err := w.run("tmux", "-L", w.socket, "list-sessions", "-F", "#{session_name}")
	w.mu.Lock()
	defer w.mu.Unlock()
	if err != nil && !tmuxClassifyAbsent(err.Error()) {
		w.endOrgRoundLocked(true, false)
		return nil, 0, false
	}
	owed := false
	next := map[string]memberScreen{}
	listed := map[string]bool{}
	screens = []map[string]any{}
	if err == nil {
		for _, line := range strings.Split(out, "\n") {
			session := strings.TrimSpace(line)
			if !strings.HasPrefix(session, shared.MemberSessionPrefix) {
				continue
			}
			workdir := memberWorkdirForSession(w.agentHome, session)
			if workdir == "" || w.isClaude == nil || !w.isClaude(workdir) {
				continue
			}
			memberID := strings.TrimPrefix(session, shared.MemberSessionPrefix)
			listed[memberID] = true
			s, pane, seen := w.observeOne(memberID, session)
			if w.change != nil && !w.change.settled[memberID] {
				switch {
				case w.restarting[memberID]:
					w.change.settled[memberID] = true
				case !seen:
					owed = true
				case s.State == screenUsageLimitWaiting:
					w.change.settled[memberID] = true
					w.restarting[memberID] = true
					w.spawn(func() { w.restartInBackground(memberID, session, pane) })
				default:
					w.change.settled[memberID] = true
				}
			}
			if !seen {
				if prev, had := w.last[memberID]; had {
					s, seen = prev, true
				}
			}
			if seen && s.State != "" {
				next[memberID] = s
				screens = append(screens, s.wire())
			}
		}
	}
	w.last = next
	for id := range w.dialogs {
		if !listed[id] {
			delete(w.dialogs, id)
		}
	}
	w.endOrgRoundLocked(owed, withOrg)
	for _, e := range w.pending {
		screens = append(screens, e.wire())
	}
	return screens, len(w.pending), true
}

func (w *screenWatcher) delivered(events int) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if events > len(w.pending) {
		events = len(w.pending)
	}
	w.pending = w.pending[events:]
}

func (w *screenWatcher) capture(session string) (string, bool) {
	out, err := w.run("tmux", "-L", w.socket, "capture-pane", "-p", "-t", session)
	return out, err == nil
}

// captureStyled keeps the SGR sequences, which tell Claude Code's dim
// suggestion text in an empty input box from typed text.
func (w *screenWatcher) captureStyled(session string) (string, bool) {
	out, err := w.run("tmux", "-L", w.socket, "capture-pane", "-p", "-e", "-t", session)
	return out, err == nil
}

// observeOne answers seen=false only when the pane could not be read. A
// zero-State screen is a member with nothing to report.
func (w *screenWatcher) observeOne(memberID, session string) (memberScreen, string, bool) {
	pane, ok := w.capture(session)
	if !ok {
		return memberScreen{}, "", false
	}
	if d, shape := parseAccountDialog(pane); shape != dialogAbsent {
		return w.answerAccountDialog(memberID, session, d, shape), pane, true
	}
	delete(w.dialogs, memberID)
	if l, isLimit := parseLimitScreen(pane); isLimit {
		s := memberScreen{MemberID: memberID, State: screenUsageLimitWaiting, Limit: l.limit, ResetText: l.reset}
		if l.zone != "" {
			s.ResetText += " (" + l.zone + ")"
		}
		if t, parsed := parseResetTime(l.reset, l.zone, w.now(), w.loc); parsed {
			v := float64(t.Unix())
			s.ResetsAt = &v
		}
		return s, pane, true
	}
	return memberScreen{}, pane, true
}

const (
	// Esc and the keys after it must reach Claude Code as separate inputs: an
	// Esc followed at once by "/" reads as Alt+/.
	orgRestartEscSettle = time.Second
	orgRestartPollStep  = 500 * time.Millisecond
	orgRestartPollSteps = 30
	orgRestartExit      = "/exit"
)

func (w *screenWatcher) restartInBackground(memberID, session, pane string) {
	state := screenOrgRestartStuck
	if w.restartForOrg(memberID, session, pane) {
		state = screenOrgRestarted
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	delete(w.restarting, memberID)
	w.orgEvents = append(w.orgEvents, memberScreen{MemberID: memberID, State: state})
}

// restartForOrg ends a member's session that is waiting out a usage limit, so
// the server starts it again and it continues under the machine's new login
// org: a waiting session keeps the org it started under until its scheduled
// retry, and cannot run its own stop flow. Keys go only to the watchdog line as
// Claude Code draws it, directly above the input box, on two captures that
// agree, the second showing the input box empty. It answers whether the session
// ended (gone, or a new process in the pane), before the keys or within the
// poll after them; anything else is reported stuck and never retried.
func (w *screenWatcher) restartForOrg(memberID, session, pane string) bool {
	first, _, ok := liveLimitBanner(pane)
	if !ok {
		w.logf("%s: org changed; usage-limit line not directly above the input box; not restarted", memberID)
		return false
	}
	pid := w.panePID(session)
	w.sleep(accountDialogSettleStep)
	again, captured := w.captureStyled(session)
	if !captured {
		w.sleep(accountDialogSettleStep)
		again, captured = w.captureStyled(session)
	}
	second, input, ok := liveLimitBanner(again)
	if !captured || !ok || second != first || !inputBoxEmpty(again, input) {
		if w.sessionEnded(session, pid) {
			w.logf("%s: org changed; waiting session ended before any key", memberID)
			return true
		}
		w.logf("%s: org changed; pane not the same on a second capture, or text in the input box; not restarted", memberID)
		return false
	}
	_, _ = w.run("tmux", "-L", w.socket, "copy-mode", "-q", "-t", session)
	_, _ = w.run("tmux", "-L", w.socket, "send-keys", "-t", session, "Escape")
	w.sleep(orgRestartEscSettle)
	_, _ = w.run("tmux", "-L", w.socket, "send-keys", "-t", session, "-l", orgRestartExit)
	_, _ = w.run("tmux", "-L", w.socket, "send-keys", "-t", session, "Enter")
	for i := 0; i < orgRestartPollSteps; i++ {
		w.sleep(orgRestartPollStep)
		if w.sessionEnded(session, pid) {
			w.logf("%s: org changed; waiting session ended (Esc, %s)", memberID, orgRestartExit)
			return true
		}
	}
	w.logf("%s: org changed; session still up %s after Esc, %s", memberID,
		orgRestartPollStep*orgRestartPollSteps, orgRestartExit)
	return false
}

// sessionEnded answers whether the session is gone or another process now runs
// in its pane.
func (w *screenWatcher) sessionEnded(session, pid string) bool {
	_, err := w.run("tmux", "-L", w.socket, "has-session", "-t", session)
	if err != nil {
		return tmuxClassifyAbsent(err.Error())
	}
	now := w.panePID(session)
	return pid != "" && now != "" && now != pid
}

func (w *screenWatcher) panePID(session string) string {
	out, err := w.run("tmux", "-L", w.socket, "display-message", "-p", "-t", session, "#{pane_pid}")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}

// liveLimitBanner answers the pane, its SGR sequences and the spinner glyph of
// its watchdog line dropped (the glyph animates between captures) and trailing
// blanks trimmed (capture-pane -e keeps coloured or inverse ones, such as the
// cursor drawn on an empty box, that -p drops), and the row
// of the input line, when that line is the one Claude Code draws: a spinner
// glyph at column 0, the last non-blank line above the input box (a ─ rule, the
// ❯ prompt, a ─ rule). A member's own output starts with ⏺ or ● or an indent,
// an echoed prompt with > or ❯, and anything it printed after the line would
// sit between the line and the box. The glyphs are Claude Code's, not a
// contract: a new one only makes the restart report stuck.
func liveLimitBanner(pane string) (string, int, bool) {
	lines := strings.Split(strings.ReplaceAll(pane, "\r", ""), "\n")
	for i := range lines {
		lines[i] = strings.TrimRightFunc(sgrRe.ReplaceAllString(lines[i], ""), unicode.IsSpace)
	}
	box := -1
	for i := len(lines) - 2; i >= 0; i-- {
		if isBoxRule(lines[i]) && strings.HasPrefix(strings.TrimSpace(lines[i+1]), "❯") {
			box = i
			break
		}
	}
	if box < 0 || box+2 >= len(lines) || !isBoxRule(lines[box+2]) {
		return "", 0, false
	}
	line := box - 1
	for line >= 0 && strings.TrimSpace(lines[line]) == "" {
		line--
	}
	if line < 0 {
		return "", 0, false
	}
	glyph, rest, ok := strings.Cut(lines[line], " ")
	if !ok || utf8.RuneCountInString(glyph) != 1 || !strings.Contains(claudeSpinnerGlyphs, glyph) ||
		!watchdogLimitAtStartRe.MatchString(rest) {
		return "", 0, false
	}
	lines[line] = rest
	return strings.Join(lines, "\n"), box + 1, true
}

var sgrRe = regexp.MustCompile(`\x1b\[[0-9;:]*m`)

// inputBoxEmpty answers whether the input line at row of a capture taken with
// its SGR sequences holds nothing after ❯ but blanks and faint (SGR 2) text:
// Claude Code 2.1.341 draws its prompt suggestion that way in an empty box,
// and Tab, not Enter, takes it. Text in any other rendering may be typed and
// would go out with /exit as a prompt, so it is never taken as empty; neither
// is a line holding any other escape. tmux 3.6b resets the attributes at the
// end of each line and sends them again on the next, so the line is read on
// its own; faint text whose attribute is not sent on its own line reads as
// typed.
func inputBoxEmpty(pane string, row int) bool {
	lines := strings.Split(strings.ReplaceAll(pane, "\r", ""), "\n")
	if row < 0 || row >= len(lines) {
		return false
	}
	line, prompt, faint := lines[row], false, false
	for line != "" {
		if line[0] == 0x1b {
			m := sgrRe.FindString(line)
			if m == "" || !strings.HasPrefix(line, m) {
				return false
			}
			faint = applySGRFaint(faint, m)
			line = line[len(m):]
			continue
		}
		r, size := utf8.DecodeRuneInString(line)
		line = line[size:]
		switch {
		case unicode.IsSpace(r):
		case !prompt && r == '❯':
			prompt = true
		case !prompt || !faint:
			return false
		}
	}
	return prompt
}

// applySGRFaint follows the faint attribute through one SGR sequence. The
// colour forms 38/48/58;5;n and ;2;r;g;b carry numbers that are not
// attributes: a 2 among them must not read as faint.
func applySGRFaint(faint bool, seq string) bool {
	params := strings.Split(strings.TrimSuffix(strings.TrimPrefix(seq, "\x1b["), "m"), ";")
	for i := 0; i < len(params); i++ {
		switch params[i] {
		case "", "0", "22":
			faint = false
		case "2":
			faint = true
		case "38", "48", "58":
			if i+1 < len(params) && params[i+1] == "5" {
				i += 2
			} else if i+1 < len(params) && params[i+1] == "2" {
				i += 4
			}
		}
	}
	return faint
}

var watchdogLimitAtStartRe = regexp.MustCompile("^" + watchdogLimitRe.String())

const claudeSpinnerGlyphs = "·✢✳✶✻✽*"

func isBoxRule(l string) bool {
	t := strings.TrimSpace(l)
	return t != "" && strings.Trim(t, "─") == ""
}

const (
	// accountDialogMaxMoves bounds the arrow presses; the dialog has four options.
	accountDialogMaxMoves = 8
	// Ink redraws the picker some time after a key, so a capture right after the
	// arrows can still show the old cursor. A redraw slower than this is left to
	// the next heartbeat, and only this many such rounds in a row make the
	// episode stuck.
	accountDialogSettleStep  = 200 * time.Millisecond
	accountDialogSettleSteps = 10
	accountDialogMaxRounds   = 3
)

type dialogEpisode struct {
	failedRounds int
	// The Owner hears one thing per episode: once stuck is reported no key is
	// pressed again, and once Enter is sent nothing more is reported.
	stuck, answered bool
}

// answerAccountDialog moves the cursor onto the Continue option and presses
// Enter only once a fresh capture of the same dialog shows ❯ on that very line.
// Copy, Change login and Exit are never chosen.
func (w *screenWatcher) answerAccountDialog(memberID, session string, d accountDialog, shape dialogShape) memberScreen {
	ep := w.dialogs[memberID]
	if ep == nil {
		ep = &dialogEpisode{}
		w.dialogs[memberID] = ep
	}
	quiet := memberScreen{MemberID: memberID}
	stuck := memberScreen{MemberID: memberID, State: screenAccountDialogStuck}
	switch {
	case ep.answered:
		return quiet
	case ep.stuck:
		return stuck
	}
	// Ink writes one frame in several pieces, so a single capture can be a torn
	// frame that happens to parse. Nothing is decided on one capture.
	w.sleep(accountDialogSettleStep)
	again, ok := w.capture(session)
	if !ok {
		return quiet
	}
	if d2, shape2 := parseAccountDialog(again); shape2 != shape || !sameDialog(d2, d) {
		w.logf("%s: account dialog not the same on a second capture; left for the next round", memberID)
		return quiet
	}
	if shape == dialogOffLayout {
		w.logf("%s: account dialog not laid out as expected; left alone", memberID)
		ep.stuck = true
		return stuck
	}
	moves := d.continueRow - d.cursorRow
	key := "Down"
	if moves < 0 {
		key, moves = "Up", -moves
	}
	if d.continueRow < 0 || d.cursorRow < 0 || moves > accountDialogMaxMoves {
		w.logf("%s: account dialog without a reachable Continue option or a cursor; left alone", memberID)
		ep.stuck = true
		return stuck
	}
	_, _ = w.run("tmux", "-L", w.socket, "copy-mode", "-q", "-t", session)
	for i := 0; i < moves; i++ {
		_, _ = w.run("tmux", "-L", w.socket, "send-keys", "-t", session, key)
	}
	if !w.awaitCursorOnContinue(session, d) {
		ep.failedRounds++
		w.logf("%s: account dialog cursor not on Continue after %d %s press(es) (round %d/%d); Enter not sent",
			memberID, moves, key, ep.failedRounds, accountDialogMaxRounds)
		if ep.failedRounds >= accountDialogMaxRounds {
			ep.stuck = true
			return stuck
		}
		return quiet
	}
	if _, err := w.run("tmux", "-L", w.socket, "send-keys", "-t", session, "Enter"); err != nil {
		ep.failedRounds++
		if ep.failedRounds >= accountDialogMaxRounds {
			ep.stuck = true
			return stuck
		}
		return quiet
	}
	ep.answered = true
	w.logf("%s: account dialog answered with Continue", memberID)
	w.pending = append(w.pending, memberScreen{MemberID: memberID, State: screenAccountDialogContinue})
	return quiet
}

func (w *screenWatcher) awaitCursorOnContinue(session string, before accountDialog) bool {
	for i := 0; i < accountDialogSettleSteps; i++ {
		if i > 0 {
			w.sleep(accountDialogSettleStep)
		}
		pane, ok := w.capture(session)
		if !ok {
			return false
		}
		now, shape := parseAccountDialog(pane)
		if shape != dialogAsDrawn || !sameOptions(now.options, before.options) {
			return false
		}
		if now.cursorRow == now.continueRow {
			return true
		}
	}
	return false
}

// claudeOrg reads the login's organisation from the claude.json the members
// use, read-only. The file also holds every project entry and can be large, so
// it is parsed again only when its size or mtime moves.
type claudeOrgReader struct {
	path    func() string
	mu      sync.Mutex
	key     string
	uuid    string
	name    string
	present bool
}

func (r *claudeOrgReader) read() (uuid, name string, ok bool) {
	p := r.path()
	if p == "" {
		return "", "", false
	}
	info, err := os.Stat(p)
	if err != nil {
		return "", "", false
	}
	key := p + "|" + strconv.FormatInt(info.Size(), 10) + "|" + info.ModTime().String()
	r.mu.Lock()
	defer r.mu.Unlock()
	if key == r.key {
		return r.uuid, r.name, r.present
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		return "", "", false
	}
	var doc struct {
		OauthAccount struct {
			OrganizationUUID string `json:"organizationUuid"`
			OrganizationName string `json:"organizationName"`
		} `json:"oauthAccount"`
	}
	if json.Unmarshal(raw, &doc) != nil {
		return "", "", false
	}
	r.key = key
	r.uuid = strings.TrimSpace(doc.OauthAccount.OrganizationUUID)
	r.name = strings.TrimSpace(doc.OauthAccount.OrganizationName)
	r.present = r.uuid != ""
	return r.uuid, r.name, r.present
}

// withClaudeScreens adds the member screens and the login org to each
// heartbeat, and drops the queued events once a heartbeat carrying them is
// accepted.
func withClaudeScreens(post Poster, w *screenWatcher, org *claudeOrgReader) Poster {
	return func(path string, payload map[string]any) (int, map[string]any) {
		if path != telemetryPath {
			return post(path, payload)
		}
		uuid, name, orgOK := "", "", false
		if org != nil {
			uuid, name, orgOK = org.read()
		}
		events := 0
		if w != nil {
			if orgOK {
				w.noteOrg(uuid, name)
			}
			if screens, n, ok := w.observe(orgOK); ok {
				payload["member_screens"] = screens
				events = n
			}
			if orgOK {
				told := w.toldOrg()
				uuid, name = told.uuid, told.name
			}
		}
		if orgOK {
			claude := map[string]any{}
			if prev, isMap := payload["claude"].(map[string]any); isMap {
				for k, v := range prev {
					claude[k] = v
				}
			}
			claude["org_uuid"] = uuid
			if name != "" {
				claude["org_name"] = name
			}
			payload["claude"] = claude
		}
		status, body := post(path, payload)
		if status == 200 && w != nil {
			w.delivered(events)
		}
		return status, body
	}
}

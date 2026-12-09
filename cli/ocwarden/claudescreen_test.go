package main

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

// The usage-limit panes are hand-written: there is no recording of either
// screen. The account picker comes from testdata/claudescreen: *.recorded.txt
// is copied from a member's pane (Claude Code 2.1.33x, "organization"
// wording) with only the account email and organization name replaced by
// placeholders, *.adapted.txt changes only the header word to the 2.1.340
// "account" wording, and *.handmade.txt are negative cases built around the
// recorded dialog text.
const (
	paneIdle = "╭──────────────────────────╮\n" +
		"│ ✻ Welcome to Claude Code │\n" +
		"╰──────────────────────────╯\n\n" +
		"⏺ Done. The tests pass.\n\n" +
		"──────────────────────────\n" +
		"❯ \n" +
		"──────────────────────────\n"

	paneWatchdogLimit = "⏺ Running the test suite…\n\n" +
		"✻ Weekly limit reached · retrying in 5h (Dec 10 at 2pm) · attempt 1/300\n\n" +
		"──────────────────────────\n" +
		"❯ \n" +
		"──────────────────────────\n"

	paneLimitMenu = " You've hit your weekly limit · resets Dec 10 at 2pm (Asia/Taipei)\n\n" +
		" What do you want to do?\n\n" +
		" ❯ 1. Stop and wait for limit to reset\n" +
		"   2. Wait here, then continue automatically at Dec 10 at 2pm\n" +
		"   3. Switch to usage credits\n"
)

var recordedOptions = []string{
	"Exit Claude Code",
	"Change login",
	"Copy to member@example.com (Example Org) and continue",
	"Continue, and don't ask again for member@example.com → member@example.com (Example Org)",
}

func screenFixture(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "claudescreen", name))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func recordedDialog(t *testing.T) string {
	return screenFixture(t, "account_dialog_organization.recorded.txt")
}

// cursorOnContinue is the recorded dialog after the cursor moved to its last
// option, the way Claude Code draws a selected line.
func cursorOnContinue(t *testing.T, pane string) string {
	t.Helper()
	out := strings.Replace(pane, "\n  ❯ Exit Claude Code\n", "\n    Exit Claude Code\n", 1)
	out = strings.Replace(out, "\n    Continue, and don't", "\n  ❯ Continue, and don't", 1)
	if strings.Count(out, "❯") != strings.Count(pane, "❯") || out == pane {
		t.Fatalf("cursor not moved in %q", pane)
	}
	return out
}

func TestParseLimitScreen(t *testing.T) {
	cases := []struct {
		name string
		pane string
		want limitScreen
		ok   bool
	}{
		{"watchdog status line", paneWatchdogLimit, limitScreen{limit: "weekly", reset: "Dec 10 at 2pm"}, true},
		{"limit menu", paneLimitMenu, limitScreen{limit: "weekly", reset: "Dec 10 at 2pm", zone: "Asia/Taipei"}, true},
		{"idle pane", paneIdle, limitScreen{}, false},
		{"menu headline without its options is not the menu",
			" You've hit your weekly limit · resets Dec 10 at 2pm (Asia/Taipei)\n", limitScreen{}, false},
		{"account dialog", recordedDialog(t), limitScreen{}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := parseLimitScreen(tc.pane)
			if got != tc.want || ok != tc.ok {
				t.Errorf("parseLimitScreen = %+v, %v; want %+v, %v", got, ok, tc.want, tc.ok)
			}
		})
	}
}

// noContinueDialog, extraLineDialog and wrappedOptionDialog are the recorded
// dialog with one change each: the Continue option gone, one more line under
// the header (a newer Claude Code explaining itself), and the Continue option
// wrapped onto a second line (a narrower pane).
func noContinueDialog(t *testing.T) string {
	return replacedOnce(t, recordedDialog(t),
		"    Continue, and don't ask again for member@example.com → member@example.com (Example Org)\n", "")
}

func extraLineDialog(t *testing.T) string {
	return replacedOnce(t, recordedDialog(t), "  This session belongs to another organization\n",
		"  This session belongs to another organization\n  Your login changed after this session started.\n")
}

func wrappedOptionDialog(t *testing.T) string {
	return replacedOnce(t, recordedDialog(t),
		"    Continue, and don't ask again for member@example.com → member@example.com (Example Org)\n",
		"    Continue, and don't ask again for member@example.com → member@example.com\n    (Example Org)\n")
}

func replacedOnce(t *testing.T, s, old, new string) string {
	t.Helper()
	if strings.Count(s, old) != 1 {
		t.Fatalf("%q is not in the pane exactly once", old)
	}
	return strings.Replace(s, old, new, 1)
}

func TestParseAccountDialog(t *testing.T) {
	onExit := accountDialog{options: recordedOptions, continueRow: 3, cursorRow: 0}
	cases := []struct {
		name  string
		pane  string
		want  accountDialog
		shape dialogShape
	}{
		{"recorded organization wording", recordedDialog(t), onExit, dialogAsDrawn},
		{"account wording", screenFixture(t, "account_dialog_account.adapted.txt"), onExit, dialogAsDrawn},
		{"blank lines below the footer (pane height)", recordedDialog(t) + "\n\n\n\n", onExit, dialogAsDrawn},
		{"cursor on Continue", cursorOnContinue(t, recordedDialog(t)),
			accountDialog{options: recordedOptions, continueRow: 3, cursorRow: 3}, dialogAsDrawn},
		{"live dialog below a quoted one", screenFixture(t, "dialog_below_quoted_dialog.handmade.txt"), onExit, dialogAsDrawn},
		{"no Continue option", noContinueDialog(t),
			accountDialog{options: recordedOptions[:3], continueRow: -1, cursorRow: 0}, dialogAsDrawn},
		{"one more line under the header", extraLineDialog(t), accountDialog{}, dialogOffLayout},
		{"an option wrapped onto two lines", wrappedOptionDialog(t), accountDialog{}, dialogOffLayout},
		{"a member quoting the dialog above its input box", screenFixture(t, "member_quotes_dialog.handmade.txt"), accountDialog{}, dialogAbsent},
		{"the dialog text mid-scrollback", screenFixture(t, "dialog_mid_scrollback.handmade.txt"), accountDialog{}, dialogAbsent},
		{"the Copy this session screen", screenFixture(t, "copy_session_screen.recorded.txt"), accountDialog{}, dialogAbsent},
		{"idle pane", paneIdle, accountDialog{}, dialogAbsent},
		{"limit menu", paneLimitMenu, accountDialog{}, dialogAbsent},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, shape := parseAccountDialog(tc.pane)
			if !reflect.DeepEqual(got, tc.want) || shape != tc.shape {
				t.Errorf("parseAccountDialog = %+v, %v; want %+v, %v", got, shape, tc.want, tc.shape)
			}
		})
	}
}

func taipei(t *testing.T) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation("Asia/Taipei")
	if err != nil {
		t.Skipf("no tz database: %v", err)
	}
	return loc
}

func TestParseResetTime(t *testing.T) {
	loc := taipei(t)
	at := func(y int, mo time.Month, d, h, mi int) time.Time { return time.Date(y, mo, d, h, mi, 0, 0, loc) }
	cases := []struct {
		name, text, zone string
		now              time.Time
		want             time.Time
		ok               bool
	}{
		{"date and time", "Dec 10 at 2pm", "", at(2026, 12, 9, 10, 0), at(2026, 12, 10, 14, 0), true},
		{"the zone the screen named", "Dec 10 at 2pm", "America/New_York", at(2026, 12, 9, 10, 0),
			time.Date(2026, 12, 10, 14, 0, 0, 0, mustZone(t, "America/New_York")), true},
		{"a time later today", "2:30pm", "", at(2026, 12, 9, 10, 0), at(2026, 12, 9, 14, 30), true},
		{"a time that has just passed is today, not tomorrow", "2pm", "", at(2026, 12, 9, 14, 5), at(2026, 12, 9, 14, 0), true},
		{"a time well past today is tomorrow", "8am", "", at(2026, 12, 9, 10, 0), at(2026, 12, 10, 8, 0), true},
		{"across the new year, forward", "Jan 1 at 3am", "", at(2026, 12, 31, 23, 0), at(2027, 1, 1, 3, 0), true},
		{"across the new year, backward", "Dec 30 at 2pm", "", at(2027, 1, 1, 10, 0), at(2026, 12, 30, 14, 0), true},
		{"not a time", "in 5 hours", "", at(2026, 12, 9, 10, 0), time.Time{}, false},
		{"no such date", "Feb 30 at 2pm", "", at(2026, 12, 9, 10, 0), time.Time{}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := parseResetTime(tc.text, tc.zone, tc.now, loc)
			if ok != tc.ok || !got.Equal(tc.want) {
				t.Errorf("parseResetTime(%q, %q) at %v = %v, %v; want %v, %v", tc.text, tc.zone, tc.now, got, ok, tc.want, tc.ok)
			}
		})
	}
}

func mustZone(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(name)
	if err != nil {
		t.Skipf("no tz database: %v", err)
	}
	return loc
}

// paneScript plays tmux: list-sessions answers sessions, each capture of a
// session takes the next pane of its script (the last one repeats). A key in
// moveTo redraws the pane only after lag more captures of the pane it was
// pressed on, the way Ink redraws some time after a key. Restarts the watcher
// starts wait in spawned until runSpawned.
type paneScript struct {
	mu         sync.Mutex
	sessions   string
	listErr    error
	panes      map[string][]string
	captureErr map[string]bool
	// captureFails fails that many next captures of a session.
	captureFails map[string]int
	spawned      []func()
	moveTo       map[string]string
	lag          int
	shown        map[string]string
	calls        []string
	// exitEnds: "/exit" then Enter ends the session, the way Claude Code exits
	// and takes its tmux session along.
	exitEnds bool
	typed    map[string]string
	gone     map[string]bool
	// pids answers display-message in turn (the last one repeats); 4242 when empty.
	pids []string
}

func (p *paneScript) record(call string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.calls = append(p.calls, call)
}

func (p *paneScript) runSpawned() {
	queued := p.spawned
	p.spawned = nil
	for _, f := range queued {
		f()
	}
}

func (p *paneScript) run(name string, args ...string) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.calls = append(p.calls, name+" "+strings.Join(args, " "))
	switch args[2] {
	case "list-sessions":
		if p.listErr != nil {
			return "", p.listErr
		}
		listed := []string{}
		for _, s := range strings.Split(p.sessions, "\n") {
			if !p.gone[s] {
				listed = append(listed, s)
			}
		}
		return strings.Join(listed, "\n"), nil
	case "capture-pane":
		session := args[len(args)-1]
		if p.captureErr[session] {
			return "", errors.New("capture failed")
		}
		if p.captureFails[session] > 0 {
			p.captureFails[session]--
			return "", errors.New("capture failed")
		}
		script := p.panes[session]
		if len(script) == 0 {
			return "", nil
		}
		pane := script[0]
		if len(script) > 1 {
			p.panes[session] = script[1:]
		}
		if p.shown == nil {
			p.shown = map[string]string{}
		}
		p.shown[session] = pane
		return pane, nil
	case "has-session":
		if p.gone[args[4]] {
			return "", errors.New("can't find session: " + args[4])
		}
	case "display-message":
		if len(p.pids) == 0 {
			return "4242\n", nil
		}
		pid := p.pids[0]
		if len(p.pids) > 1 {
			p.pids = p.pids[1:]
		}
		return pid + "\n", nil
	case "send-keys":
		session, key := args[4], args[5]
		if key == "-l" {
			if p.typed == nil {
				p.typed = map[string]string{}
			}
			p.typed[session] = args[6]
			return "", nil
		}
		if key == "Enter" && p.exitEnds && p.typed[session] == "/exit" {
			if p.gone == nil {
				p.gone = map[string]bool{}
			}
			p.gone[session] = true
		}
		if next, ok := p.moveTo[key]; ok {
			script := []string{}
			for i := 0; i < p.lag; i++ {
				script = append(script, p.shown[session])
			}
			p.panes[session] = append(script, next)
		}
	}
	return "", nil
}

func newTestWatcher(t *testing.T, p *paneScript, claude ...string) *screenWatcher {
	isClaude := map[string]bool{}
	for _, id := range claude {
		isClaude[id] = true
	}
	loc := taipei(t)
	return &screenWatcher{
		run:        p.run,
		socket:     "officraft",
		agentHome:  "/agents",
		isClaude:   func(workdir string) bool { return isClaude[filepath.Base(workdir)] },
		now:        func() time.Time { return time.Date(2026, 12, 9, 10, 0, 0, 0, loc) },
		sleep:      func(d time.Duration) { p.record("sleep " + d.String()) },
		loc:        loc,
		logf:       func(string, ...any) {},
		last:       map[string]memberScreen{},
		dialogs:    map[string]*dialogEpisode{},
		restarting: map[string]bool{},
		spawn:      func(f func()) { p.spawned = append(p.spawned, f) },
	}
}

const (
	callList    = "tmux -L officraft list-sessions -F #{session_name}"
	callCapture = "tmux -L officraft capture-pane -p -t member-m1"
	callStyled  = "tmux -L officraft capture-pane -p -e -t member-m1"
	callCopy    = "tmux -L officraft copy-mode -q -t member-m1"
	callDown    = "tmux -L officraft send-keys -t member-m1 Down"
	callEnter   = "tmux -L officraft send-keys -t member-m1 Enter"
	callSettle  = "sleep 200ms"
	callPID     = "tmux -L officraft display-message -p -t member-m1 #{pane_pid}"
	callEsc     = "tmux -L officraft send-keys -t member-m1 Escape"
	callEscWait = "sleep 1s"
	callExit    = "tmux -L officraft send-keys -t member-m1 -l /exit"
	callPoll    = "sleep 500ms"
	callHas     = "tmux -L officraft has-session -t member-m1"
)

func calls(parts ...[]string) []string {
	out := []string{}
	for _, p := range parts {
		out = append(out, p...)
	}
	return out
}

func repeat(call string, n int) []string {
	out := []string{}
	for i := 0; i < n; i++ {
		out = append(out, call)
	}
	return out
}

func TestScreenWatcherIdleMemberReportsNothingAndPressesNothing(t *testing.T) {
	p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneIdle}}}
	w := newTestWatcher(t, p, "m1")
	screens, events, ok := w.observe(true)
	if !ok || events != 0 || !reflect.DeepEqual(screens, []map[string]any{}) {
		t.Fatalf("observe = %v, %d, %v; want [], 0, true", screens, events, ok)
	}
	if want := []string{callList, callCapture}; !reflect.DeepEqual(p.calls, want) {
		t.Errorf("tmux calls = %q, want %q", p.calls, want)
	}
}

func TestScreenWatcherReportsUsageLimitWithoutPressingKeys(t *testing.T) {
	for _, tc := range []struct {
		name string
		pane string
		want map[string]any
	}{
		{"watchdog line", paneWatchdogLimit, map[string]any{
			"member_id": "m1", "state": "usage_limit_waiting", "limit": "weekly",
			"reset_text": "Dec 10 at 2pm", "resets_at": float64(1796882400),
		}},
		{"limit menu", paneLimitMenu, map[string]any{
			"member_id": "m1", "state": "usage_limit_waiting", "limit": "weekly",
			"reset_text": "Dec 10 at 2pm (Asia/Taipei)", "resets_at": float64(1796882400),
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {tc.pane}}}
			w := newTestWatcher(t, p, "m1")
			screens, _, _ := w.observe(true)
			if want := []map[string]any{tc.want}; !reflect.DeepEqual(screens, want) {
				t.Errorf("screens = %v, want %v", screens, want)
			}
			for _, c := range p.calls {
				if strings.Contains(c, "send-keys") || strings.Contains(c, "copy-mode") {
					t.Errorf("a key reached the limit screen: %q", c)
				}
			}
		})
	}
}

func TestScreenWatcherSkipsNonClaudeSessions(t *testing.T) {
	p := &paneScript{sessions: "member-c1\nscratch\n", panes: map[string][]string{"member-c1": {recordedDialog(t)}}}
	w := newTestWatcher(t, p)
	screens, _, ok := w.observe(true)
	if !ok || len(screens) != 0 {
		t.Fatalf("screens = %v, ok=%v; want none", screens, ok)
	}
	if want := []string{callList}; !reflect.DeepEqual(p.calls, want) {
		t.Errorf("tmux calls = %q, want %q", p.calls, want)
	}
}

type round struct {
	screens []map[string]any
	events  int
}

func observeRound(w *screenWatcher, p *paneScript) (round, []string) {
	p.calls = nil
	screens, events, _ := w.observe(true)
	return round{screens, events}, p.calls
}

var (
	nothing   = round{screens: []map[string]any{}}
	continued = round{screens: []map[string]any{{"member_id": "m1", "state": "account_dialog_continued"}}, events: 1}
	stuck     = round{screens: []map[string]any{{"member_id": "m1", "state": "account_dialog_stuck"}}}
)

func TestScreenWatcherAnswersAccountDialogWithContinue(t *testing.T) {
	t.Run("recorded dialog, cursor on Exit: three Downs, the redraw awaited, then Enter", func(t *testing.T) {
		p := &paneScript{
			sessions: "member-m1\n",
			panes:    map[string][]string{"member-m1": {recordedDialog(t)}},
			moveTo:   map[string]string{"Down": cursorOnContinue(t, recordedDialog(t)), "Enter": paneIdle},
			lag:      2,
		}
		w := newTestWatcher(t, p, "m1")
		got, gotCalls := observeRound(w, p)
		wantCalls := calls([]string{callList, callCapture, callSettle, callCapture, callCopy}, repeat(callDown, 3),
			[]string{callCapture, callSettle, callCapture, callSettle, callCapture, callEnter})
		if !reflect.DeepEqual(got, continued) || !reflect.DeepEqual(gotCalls, wantCalls) {
			t.Errorf("round = %v, calls %q\nwant %v, calls %q", got, gotCalls, continued, wantCalls)
		}
	})

	t.Run("account wording, cursor already on Continue: Enter only", func(t *testing.T) {
		pane := cursorOnContinue(t, screenFixture(t, "account_dialog_account.adapted.txt"))
		p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {pane}}}
		w := newTestWatcher(t, p, "m1")
		got, gotCalls := observeRound(w, p)
		wantCalls := []string{callList, callCapture, callSettle, callCapture, callCopy, callCapture, callEnter}
		if !reflect.DeepEqual(got, continued) || !reflect.DeepEqual(gotCalls, wantCalls) {
			t.Errorf("round = %v, calls %q\nwant %v, calls %q", got, gotCalls, continued, wantCalls)
		}
	})

	t.Run("the live dialog below a quoted one is the one answered", func(t *testing.T) {
		pane := screenFixture(t, "dialog_below_quoted_dialog.handmade.txt")
		p := &paneScript{
			sessions: "member-m1\n",
			panes:    map[string][]string{"member-m1": {pane}},
			moveTo:   map[string]string{"Down": cursorOnContinue(t, pane)},
		}
		w := newTestWatcher(t, p, "m1")
		got, gotCalls := observeRound(w, p)
		wantCalls := calls([]string{callList, callCapture, callSettle, callCapture, callCopy}, repeat(callDown, 3), []string{callCapture, callEnter})
		if !reflect.DeepEqual(got, continued) || !reflect.DeepEqual(gotCalls, wantCalls) {
			t.Errorf("round = %v, calls %q\nwant %v, calls %q", got, gotCalls, continued, wantCalls)
		}
	})

	t.Run("no Continue option: no key at all, reported stuck", func(t *testing.T) {
		p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {noContinueDialog(t)}}}
		w := newTestWatcher(t, p, "m1")
		got, gotCalls := observeRound(w, p)
		if want := []string{callList, callCapture, callSettle, callCapture}; !reflect.DeepEqual(got, stuck) || !reflect.DeepEqual(gotCalls, want) {
			t.Errorf("round = %v, calls %q\nwant %v, calls %q", got, gotCalls, stuck, want)
		}
	})
}

func TestScreenWatcherReportsADialogOffItsLayoutWithoutPressingAKey(t *testing.T) {
	for _, tc := range []struct {
		name string
		pane func(*testing.T) string
	}{
		{"one more line under the header", extraLineDialog},
		{"an option wrapped onto two lines", wrappedOptionDialog},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {tc.pane(t)}}}
			w := newTestWatcher(t, p, "m1")
			got, gotCalls := observeRound(w, p)
			if want := []string{callList, callCapture, callSettle, callCapture}; !reflect.DeepEqual(got, stuck) || !reflect.DeepEqual(gotCalls, want) {
				t.Fatalf("first round = %v, calls %q\nwant %v, calls %q", got, gotCalls, stuck, want)
			}
			got, gotCalls = observeRound(w, p)
			if want := []string{callList, callCapture}; !reflect.DeepEqual(got, stuck) || !reflect.DeepEqual(gotCalls, want) {
				t.Errorf("second round = %v, calls %q\nwant %v, calls %q", got, gotCalls, stuck, want)
			}
		})
	}
}

func TestScreenWatcherActsOnlyOnADialogTwoCapturesAgreeOn(t *testing.T) {
	for _, tc := range []struct {
		name   string
		second string
	}{
		{"the second capture is not the dialog", paneIdle},
		{"the second capture has the cursor elsewhere", cursorOnContinue(t, recordedDialog(t))},
		{"the second capture is off its layout", extraLineDialog(t)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {recordedDialog(t), tc.second}}}
			w := newTestWatcher(t, p, "m1")
			got, gotCalls := observeRound(w, p)
			if want := []string{callList, callCapture, callSettle, callCapture}; !reflect.DeepEqual(got, nothing) || !reflect.DeepEqual(gotCalls, want) {
				t.Errorf("round = %v, calls %q\nwant %v, calls %q", got, gotCalls, nothing, want)
			}
		})
	}
}

func TestScreenWatcherNeverPressesAKeyOnTextThatIsNotTheLiveDialog(t *testing.T) {
	for _, name := range []string{
		"member_quotes_dialog.handmade.txt",
		"dialog_mid_scrollback.handmade.txt",
		"copy_session_screen.recorded.txt",
	} {
		t.Run(name, func(t *testing.T) {
			p := &paneScript{
				sessions: "member-m1\n",
				panes:    map[string][]string{"member-m1": {screenFixture(t, name)}},
				moveTo:   map[string]string{"Down": paneIdle, "Up": paneIdle},
			}
			w := newTestWatcher(t, p, "m1")
			for i := 0; i < accountDialogMaxRounds+1; i++ {
				got, gotCalls := observeRound(w, p)
				if want := []string{callList, callCapture}; !reflect.DeepEqual(got, nothing) || !reflect.DeepEqual(gotCalls, want) {
					t.Fatalf("round %d = %v, calls %q\nwant %v, calls %q", i+1, got, gotCalls, nothing, want)
				}
			}
		})
	}
}

func TestScreenWatcherAccountDialogEpisodeTellsTheOwnerOneThing(t *testing.T) {
	t.Run("a redraw slower than the wait: nothing this round, Enter the next, never stuck", func(t *testing.T) {
		onContinue := cursorOnContinue(t, recordedDialog(t))
		p := &paneScript{
			sessions: "member-m1\n",
			panes:    map[string][]string{"member-m1": {recordedDialog(t)}},
			moveTo:   map[string]string{"Down": onContinue},
			lag:      accountDialogSettleSteps,
		}
		w := newTestWatcher(t, p, "m1")
		got, gotCalls := observeRound(w, p)
		wantCalls := calls([]string{callList, callCapture, callSettle, callCapture, callCopy}, repeat(callDown, 3), []string{callCapture},
			repeat2(callSettle, callCapture, accountDialogSettleSteps-1))
		if !reflect.DeepEqual(got, nothing) || !reflect.DeepEqual(gotCalls, wantCalls) {
			t.Fatalf("first round = %v, calls %q\nwant %v, calls %q", got, gotCalls, nothing, wantCalls)
		}
		p.panes["member-m1"] = []string{onContinue}
		got, gotCalls = observeRound(w, p)
		if want := []string{callList, callCapture, callSettle, callCapture, callCopy, callCapture, callEnter}; !reflect.DeepEqual(got, continued) || !reflect.DeepEqual(gotCalls, want) {
			t.Errorf("second round = %v, calls %q\nwant %v, calls %q", got, gotCalls, continued, want)
		}
	})

	t.Run("the cursor never reaches Continue: stuck after the last round, then no key at all", func(t *testing.T) {
		p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {recordedDialog(t)}}}
		w := newTestWatcher(t, p, "m1")
		pressing := calls([]string{callList, callCapture, callSettle, callCapture, callCopy}, repeat(callDown, 3), []string{callCapture},
			repeat2(callSettle, callCapture, accountDialogSettleSteps-1))
		for i := 1; i <= accountDialogMaxRounds; i++ {
			want := nothing
			if i == accountDialogMaxRounds {
				want = stuck
			}
			got, gotCalls := observeRound(w, p)
			if !reflect.DeepEqual(got, want) || !reflect.DeepEqual(gotCalls, pressing) {
				t.Fatalf("round %d = %v, calls %q\nwant %v, calls %q", i, got, gotCalls, want, pressing)
			}
		}
		got, gotCalls := observeRound(w, p)
		if want := []string{callList, callCapture}; !reflect.DeepEqual(got, stuck) || !reflect.DeepEqual(gotCalls, want) {
			t.Errorf("after stuck = %v, calls %q\nwant %v, calls %q", got, gotCalls, stuck, want)
		}
	})

	t.Run("after Enter the same dialog still showing gets no key; a later dialog is a new episode", func(t *testing.T) {
		onContinue := cursorOnContinue(t, recordedDialog(t))
		p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {onContinue}}}
		w := newTestWatcher(t, p, "m1")
		if got, _ := observeRound(w, p); !reflect.DeepEqual(got, continued) {
			t.Fatalf("first round = %v, want %v", got, continued)
		}
		w.delivered(1)
		got, gotCalls := observeRound(w, p)
		if want := []string{callList, callCapture}; !reflect.DeepEqual(got, nothing) || !reflect.DeepEqual(gotCalls, want) {
			t.Fatalf("dialog still up = %v, calls %q\nwant %v, calls %q", got, gotCalls, nothing, want)
		}
		p.panes["member-m1"] = []string{paneIdle, onContinue}
		observeRound(w, p)
		if got, _ := observeRound(w, p); !reflect.DeepEqual(got, continued) {
			t.Errorf("a new dialog after it went away = %v, want %v", got, continued)
		}
	})
}

func repeat2(a, b string, n int) []string {
	out := []string{}
	for i := 0; i < n; i++ {
		out = append(out, a, b)
	}
	return out
}

func TestScreenWatcherEventsStayQueuedUntilDelivered(t *testing.T) {
	onContinue := cursorOnContinue(t, recordedDialog(t))
	p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {onContinue, onContinue, onContinue, paneIdle}}}
	w := newTestWatcher(t, p, "m1")
	if _, events, _ := w.observe(true); events != 1 {
		t.Fatalf("first round: %d events, want 1", events)
	}
	screens, events, _ := w.observe(true)
	want := []map[string]any{{"member_id": "m1", "state": "account_dialog_continued"}}
	if !reflect.DeepEqual(screens, want) || events != 1 {
		t.Fatalf("undelivered round = %v (%d), want the event again", screens, events)
	}
	w.delivered(events)
	if screens, events, _ = w.observe(true); len(screens) != 0 || events != 0 {
		t.Errorf("after delivery = %v (%d), want nothing", screens, events)
	}
}

func TestScreenWatcherKeepsLastObservationWhenACaptureFails(t *testing.T) {
	p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneWatchdogLimit}}, captureErr: map[string]bool{}}
	w := newTestWatcher(t, p, "m1")
	first, _, _ := w.observe(true)
	p.captureErr["member-m1"] = true
	second, _, _ := w.observe(true)
	if len(first) != 1 || !reflect.DeepEqual(first, second) {
		t.Errorf("after a failed capture = %v, want the previous %v", second, first)
	}
}

func TestScreenWatcherSaysNothingWhenSessionsCannotBeListed(t *testing.T) {
	p := &paneScript{listErr: errors.New("tmux: permission denied")}
	w := newTestWatcher(t, p, "m1")
	if screens, _, ok := w.observe(true); ok || screens != nil {
		t.Errorf("observe = %v, %v; want nil, false", screens, ok)
	}
	p = &paneScript{listErr: errors.New("no server running on /tmp/tmux-501/officraft")}
	w = newTestWatcher(t, p, "m1")
	if screens, _, ok := w.observe(true); !ok || !reflect.DeepEqual(screens, []map[string]any{}) {
		t.Errorf("no tmux server: observe = %v, %v; want [], true", screens, ok)
	}
}

func writeClaudeJSON(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), ".claude.json")
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestClaudeOrgReader(t *testing.T) {
	path := writeClaudeJSON(t, `{"projects":{},"oauthAccount":{"organizationUuid":"org-1","organizationName":"Acme"}}`)
	r := &claudeOrgReader{path: func() string { return path }}
	if uuid, name, ok := r.read(); uuid != "org-1" || name != "Acme" || !ok {
		t.Errorf("read = %q %q %v, want org-1 Acme true", uuid, name, ok)
	}
	r = &claudeOrgReader{path: func() string { return writeClaudeJSON(t, `{"projects":{}}`) }}
	if _, _, ok := r.read(); ok {
		t.Error("a file without oauthAccount must report no org")
	}
	r = &claudeOrgReader{path: func() string { return filepath.Join(t.TempDir(), "missing.json") }}
	if _, _, ok := r.read(); ok {
		t.Error("a missing file must report no org")
	}
}

func TestWithClaudeScreensAddsScreensAndOrgAndClearsEventsOnAccept(t *testing.T) {
	onContinue := cursorOnContinue(t, recordedDialog(t))
	p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {onContinue, onContinue, onContinue, paneIdle}}}
	w := newTestWatcher(t, p, "m1")
	path := writeClaudeJSON(t, `{"oauthAccount":{"organizationUuid":"org-2","organizationName":"Beta"}}`)
	status := 503
	var sent []map[string]any
	post := withClaudeScreens(func(_ string, payload map[string]any) (int, map[string]any) {
		sent = append(sent, payload)
		return status, nil
	}, w, &claudeOrgReader{path: func() string { return path }})

	post(telemetryPath, map[string]any{"platform": "darwin/arm64", "claude": map[string]any{"version": "2.1.340"}})
	want := map[string]any{
		"platform":       "darwin/arm64",
		"claude":         map[string]any{"version": "2.1.340", "org_uuid": "org-2", "org_name": "Beta"},
		"member_screens": []map[string]any{{"member_id": "m1", "state": "account_dialog_continued"}},
	}
	if !reflect.DeepEqual(sent[0], want) {
		t.Fatalf("payload = %v\nwant %v", sent[0], want)
	}
	status = 200
	post(telemetryPath, map[string]any{"platform": "darwin/arm64"})
	if got := sent[1]["member_screens"]; !reflect.DeepEqual(got, want["member_screens"]) {
		t.Fatalf("a refused heartbeat's event was not resent: %v", got)
	}
	post(telemetryPath, map[string]any{"platform": "darwin/arm64"})
	if got := sent[2]["member_screens"]; !reflect.DeepEqual(got, []map[string]any{}) {
		t.Errorf("an accepted event was sent again: %v", got)
	}
}

var (
	restarted    = round{screens: []map[string]any{{"member_id": "m1", "state": "org_change_restarted"}}, events: 1}
	restartCalls = []string{callPID, callSettle, callStyled, callCopy, callEsc, callEscWait, callExit, callEnter}
	restartStuck = map[string]any{"member_id": "m1", "state": "org_change_restart_stuck"}
	orgA         = loginOrg{"org-a", "Alpha"}
	orgB         = loginOrg{"org-b", "Beta"}
)

func waitingRound(extra ...map[string]any) round {
	r := round{screens: []map[string]any{{
		"member_id": "m1", "state": "usage_limit_waiting", "limit": "weekly",
		"reset_text": "Dec 10 at 2pm", "resets_at": float64(1796882400),
	}}}
	r.screens = append(r.screens, extra...)
	r.events = len(extra)
	return r
}

func noKeys(t *testing.T, gotCalls []string) {
	t.Helper()
	for _, c := range gotCalls {
		if strings.Contains(c, "send-keys") || strings.Contains(c, "copy-mode") {
			t.Errorf("a key was pressed: %q", c)
		}
	}
}

func changeOrg(w *screenWatcher) {
	w.noteOrg(orgA.uuid, orgA.name)
	w.noteOrg(orgB.uuid, orgB.name)
}

// restartRound runs the heartbeat that sees the org change, then the restarts
// it started, then the next heartbeat, which carries their results.
func restartRound(w *screenWatcher, p *paneScript) (round, []string) {
	changeOrg(w)
	p.calls = nil
	w.observe(true)
	p.runSpawned()
	screens, events, _ := w.observe(true)
	return round{screens, events}, p.calls
}

func TestScreenWatcherRestartsAWaitingMemberWhenTheOrgChanges(t *testing.T) {
	t.Run("Esc, /exit, Enter once; the session ending is reported restarted", func(t *testing.T) {
		p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneWatchdogLimit}}, exitEnds: true}
		w := newTestWatcher(t, p, "m1")
		got, gotCalls := restartRound(w, p)
		wantCalls := calls([]string{callList, callCapture}, restartCalls, []string{callPoll, callHas, callList})
		if !reflect.DeepEqual(got, restarted) || !reflect.DeepEqual(gotCalls, wantCalls) {
			t.Errorf("round = %v, calls %q\nwant %v, calls %q", got, gotCalls, restarted, wantCalls)
		}
	})

	t.Run("the spinner glyph moving between the captures is the same screen", func(t *testing.T) {
		spun := strings.Replace(paneWatchdogLimit, "✻ Weekly", "✶ Weekly", 1)
		p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneWatchdogLimit, spun}}, exitEnds: true}
		w := newTestWatcher(t, p, "m1")
		if got, _ := restartRound(w, p); !reflect.DeepEqual(got, restarted) {
			t.Errorf("round = %v, want %v", got, restarted)
		}
	})

	t.Run("a second capture that fails once is taken again", func(t *testing.T) {
		p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneWatchdogLimit}},
			captureFails: map[string]int{}, exitEnds: true}
		w := newTestWatcher(t, p, "m1")
		changeOrg(w)
		w.observe(true)
		p.calls = nil
		p.captureFails["member-m1"] = 1
		p.runSpawned()
		wantCalls := calls([]string{callPID, callSettle, callStyled}, restartCalls[1:], []string{callPoll, callHas})
		if !reflect.DeepEqual(p.calls, wantCalls) {
			t.Errorf("calls %q\nwant %q", p.calls, wantCalls)
		}
		if screens, events, _ := w.observe(true); !reflect.DeepEqual(round{screens, events}, restarted) {
			t.Errorf("round = %v, want %v", round{screens, events}, restarted)
		}
	})

	t.Run("a second capture that fails twice is stuck, without a key", func(t *testing.T) {
		p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneWatchdogLimit}},
			captureFails: map[string]int{}, exitEnds: true}
		w := newTestWatcher(t, p, "m1")
		changeOrg(w)
		w.observe(true)
		p.calls = nil
		p.captureFails["member-m1"] = 2
		p.runSpawned()
		noKeys(t, p.calls)
		if screens, events, _ := w.observe(true); !reflect.DeepEqual(round{screens, events}, waitingRound(restartStuck)) {
			t.Errorf("round = %v, want %v", round{screens, events}, waitingRound(restartStuck))
		}
	})

	t.Run("a session gone before the second capture is restarted, without a key", func(t *testing.T) {
		p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneWatchdogLimit}},
			captureErr: map[string]bool{}, gone: map[string]bool{}}
		w := newTestWatcher(t, p, "m1")
		changeOrg(w)
		w.observe(true)
		p.calls = nil
		p.gone["member-m1"], p.captureErr["member-m1"] = true, true
		p.runSpawned()
		noKeys(t, p.calls)
		if screens, events, _ := w.observe(true); !reflect.DeepEqual(round{screens, events}, restarted) {
			t.Errorf("round = %v, want %v", round{screens, events}, restarted)
		}
	})

	t.Run("a new process in the pane before the second capture is restarted, without a key", func(t *testing.T) {
		p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneWatchdogLimit, paneIdle}},
			pids: []string{"4242", "5151"}}
		w := newTestWatcher(t, p, "m1")
		got, gotCalls := restartRound(w, p)
		if !reflect.DeepEqual(got, restarted) {
			t.Errorf("round = %v, want %v", got, restarted)
		}
		noKeys(t, gotCalls)
	})

	t.Run("faint suggestion text in the empty box, as Claude Code draws it, is not typed text", func(t *testing.T) {
		p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneSuggestion, paneSuggestionStyled}}, exitEnds: true}
		w := newTestWatcher(t, p, "m1")
		got, gotCalls := restartRound(w, p)
		wantCalls := calls([]string{callList, callCapture}, restartCalls, []string{callPoll, callHas, callList})
		if !reflect.DeepEqual(got, restarted) || !reflect.DeepEqual(gotCalls, wantCalls) {
			t.Errorf("round = %v, calls %q\nwant %v, calls %q", got, gotCalls, restarted, wantCalls)
		}
	})

	t.Run("the cursor drawn inverse on a blank in the empty box is not typed text", func(t *testing.T) {
		p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneWatchdogLimit, paneCursorStyled}}, exitEnds: true}
		w := newTestWatcher(t, p, "m1")
		got, gotCalls := restartRound(w, p)
		wantCalls := calls([]string{callList, callCapture}, restartCalls, []string{callPoll, callHas, callList})
		if !reflect.DeepEqual(got, restarted) || !reflect.DeepEqual(gotCalls, wantCalls) {
			t.Errorf("round = %v, calls %q\nwant %v, calls %q", got, gotCalls, restarted, wantCalls)
		}
	})

	t.Run("the same text in a normal colour is typed text: stuck, without a key", func(t *testing.T) {
		typed := strings.Replace(paneSuggestionStyled, "\x1b[2mcontinue\x1b[0m", "continue", 1)
		p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneSuggestion, typed}}, exitEnds: true}
		w := newTestWatcher(t, p, "m1")
		got, gotCalls := restartRound(w, p)
		if want := waitingRound(restartStuck); !reflect.DeepEqual(got, want) {
			t.Errorf("round = %v, want %v", got, want)
		}
		noKeys(t, gotCalls)
	})

	t.Run("a session that does not end is reported stuck, and not tried again", func(t *testing.T) {
		p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneWatchdogLimit}}}
		w := newTestWatcher(t, p, "m1")
		got, gotCalls := restartRound(w, p)
		wantCalls := calls([]string{callList, callCapture}, restartCalls,
			repeatTriple(callPoll, callHas, callPID, orgRestartPollSteps), []string{callList, callCapture})
		want := waitingRound(restartStuck)
		if !reflect.DeepEqual(got, want) || !reflect.DeepEqual(gotCalls, wantCalls) {
			t.Errorf("round = %v, calls %q\nwant %v, calls %q", got, gotCalls, want, wantCalls)
		}
		w.delivered(got.events)
		got, gotCalls = observeRound(w, p)
		if want := waitingRound(); !reflect.DeepEqual(got, want) || len(p.spawned) != 0 {
			t.Errorf("next round = %v (%d restarts started), want %v", got, len(p.spawned), want)
		}
		noKeys(t, gotCalls)
	})
}

// paneSuggestion is paneWatchdogLimit with Claude Code's prompt suggestion in
// the empty box, as capture-pane -p shows it; paneSuggestionStyled is the same
// screen as capture-pane -p -e shows it, its box lines as recorded from Claude
// Code 2.1.341 under tmux 3.6b (NBSP after ❯, the suggestion in SGR 2).
const (
	paneSuggestion = "⏺ Running the test suite…\n\n" +
		"✻ Weekly limit reached · retrying in 5h (Dec 10 at 2pm) · attempt 1/300\n\n" +
		"──────────────────────────\n" +
		"❯\u00a0continue\n" +
		"──────────────────────────\n"
	paneSuggestionStyled = "\x1b[38;5;246m⏺\x1b[39m Running the test suite…\n\n" +
		"\x1b[38;5;174m✻ Weekly limit reached · retrying in 5h (Dec 10 at 2pm) · attempt 1/300\x1b[39m\n\n" +
		"\x1b[38;5;244m──────────────────────────\n" +
		"\x1b[39m❯\u00a0\x1b[2mcontinue\x1b[0m\n" +
		"\x1b[38;5;244m──────────────────────────\x1b[39m\n"
)

// paneCursorStyled is paneWatchdogLimit as capture-pane -p -e shows it with
// the cursor drawn inverse on a blank in the empty box and coloured padding
// after the watchdog line: -e keeps those trailing blanks, -p drops them.
const paneCursorStyled = "⏺ Running the test suite…\n\n" +
	"\x1b[38;5;174m✻ Weekly limit reached · retrying in 5h (Dec 10 at 2pm) · attempt 1/300   \x1b[39m\n\n" +
	"──────────────────────────\n" +
	"❯ \x1b[7m \x1b[27m\n" +
	"──────────────────────────\n"

func repeatTriple(a, b, c string, n int) []string {
	out := []string{}
	for i := 0; i < n; i++ {
		out = append(out, a, b, c)
	}
	return out
}

func TestScreenWatcherOrgChangeLeavesAMemberThatIsNotWaitingAlone(t *testing.T) {
	for _, tc := range []struct {
		name string
		pane string
	}{
		{"idle", paneIdle},
		{"account picker answered already", cursorOnContinue(t, recordedDialog(t))},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {tc.pane}}, exitEnds: true}
			w := newTestWatcher(t, p, "m1")
			w.dialogs["m1"] = &dialogEpisode{answered: true}
			got, gotCalls := restartRound(w, p)
			if !reflect.DeepEqual(got, nothing) {
				t.Errorf("round = %v, want %v", got, nothing)
			}
			noKeys(t, gotCalls)
			if told := w.toldOrg(); told != orgB {
				t.Errorf("reported org = %v, want %v", told, orgB)
			}
		})
	}
}

func TestLiveLimitBanner(t *testing.T) {
	const box = "\n\n──────────────────────────\n❯ \n──────────────────────────\n"
	measured := "✻ Weekly limit reached · retrying in 5h (Dec 10 at 2pm) · attempt 1/300"
	for _, tc := range []struct {
		name string
		pane string
		want bool
	}{
		{"the measured line above an empty box", "⏺ Running the test suite…\n\n" + measured + box, true},
		{"another spinner glyph", strings.Replace(measured, "✻", "·", 1) + box, true},
		{"a reply bullet on macOS", strings.Replace(measured, "✻", "⏺", 1) + box, false},
		{"a reply bullet elsewhere", strings.Replace(measured, "✻", "●", 1) + box, false},
		{"an echoed prompt", strings.Replace(measured, "✻", ">", 1) + box, false},
		{"an echoed prompt, ❯", strings.Replace(measured, "✻", "❯", 1) + box, false},
		{"typed text in the box", measured + strings.Replace(box, "❯ \n", "❯ half typed\n", 1), false},
		{"faint suggestion in the box, as Claude Code draws it", paneSuggestionStyled, true},
		{"faint not sent again on the input line", measured + strings.Replace(box, "─\n❯ \n", "─\x1b[2m\n❯ continue\x1b[0m\n", 1), false},
		{"the cursor drawn inverse on a blank", paneCursorStyled, true},
		{"text in a normal colour", measured + strings.Replace(box, "❯ \n", "❯ \x1b[38;5;231mhalf typed\x1b[39m\n", 1), false},
		{"faint turned off before the text", measured + strings.Replace(box, "❯ \n", "❯ \x1b[2m\x1b[22mhalf typed\n", 1), false},
		{"a 2 inside a truecolour is not faint", measured + strings.Replace(box, "❯ \n", "❯ \x1b[38;2;2;2;2mhalf typed\n", 1), false},
		{"grey text is not taken for a placeholder", measured + strings.Replace(box, "❯ \n", "❯ \x1b[38;5;246mhalf typed\x1b[39m\n", 1), false},
		{"another escape in the input line", measured + strings.Replace(box, "❯ \n", "❯ \x1b[2m\x1b]8;;https://example.com\x07link\n", 1), false},
		{"a second input line", measured + strings.Replace(box, "❯ \n", "❯ \n  more\n", 1), false},
		{"no rule below the box", measured + "\n\n──────────────────────────\n❯ \n", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, input, ok := liveLimitBanner(tc.pane)
			if got := ok && inputBoxEmpty(tc.pane, input); got != tc.want {
				t.Errorf("restartable = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestLiveLimitBannerReadsThePlainAndStyledCapturesAlike(t *testing.T) {
	plain, _, okPlain := liveLimitBanner(paneWatchdogLimit)
	styled, _, okStyled := liveLimitBanner(paneCursorStyled)
	if !okPlain || !okStyled || plain != styled {
		t.Errorf("plain %v %q\nstyled %v %q\nwant both found and equal", okPlain, plain, okStyled, styled)
	}
}

func TestScreenWatcherRestartsOnlyOnAScreenItCanTrust(t *testing.T) {
	stuckRound := waitingRound(restartStuck)
	outputBelow := strings.Replace(paneWatchdogLimit, "attempt 1/300\n\n", "attempt 1/300\n⏺ Still here.\n\n", 1)
	quoted := "⏺ The other member shows:\n\n⏺ ✻ Weekly limit reached · retrying in 5h (Dec 10 at 2pm) · attempt 1/300\n\n" +
		"──────────────────────────\n❯ \n──────────────────────────\n"
	indented := strings.Replace(paneWatchdogLimit, "✻ Weekly", "  ✻ Weekly", 1)
	glyph := func(g string) string { return strings.Replace(paneWatchdogLimit, "✻ Weekly", g+" Weekly", 1) }
	for _, tc := range []struct {
		name  string
		panes []string
		want  round
	}{
		{"output below the line", []string{outputBelow}, stuckRound},
		{"the line quoted in a reply", []string{quoted}, stuckRound},
		{"indented line", []string{indented}, stuckRound},
		{"a reply that starts with the line's words", []string{glyph("⏺")}, stuckRound},
		{"a reply bullet that is not macOS's", []string{glyph("●")}, stuckRound},
		{"an echoed prompt", []string{glyph(">")}, stuckRound},
		{"an echoed prompt, ❯", []string{glyph("❯")}, stuckRound},
		{"text typed into the input box", []string{strings.Replace(paneWatchdogLimit, "❯ \n", "❯ half typed\n", 1)}, stuckRound},
		{"the second capture differs", []string{paneWatchdogLimit, strings.Replace(paneWatchdogLimit, "attempt 1/300", "attempt 2/300", 1)}, stuckRound},
		{"the second capture is not the line", []string{paneWatchdogLimit, paneIdle, paneWatchdogLimit}, stuckRound},
		{"the old usage-limit menu", []string{paneLimitMenu}, round{
			screens: []map[string]any{
				{"member_id": "m1", "state": "usage_limit_waiting", "limit": "weekly", "reset_text": "Dec 10 at 2pm (Asia/Taipei)", "resets_at": float64(1796882400)},
				restartStuck,
			}, events: 1}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": tc.panes}, exitEnds: true}
			w := newTestWatcher(t, p, "m1")
			got, gotCalls := restartRound(w, p)
			if !reflect.DeepEqual(got, tc.want) {
				t.Errorf("round = %v\nwant %v", got, tc.want)
			}
			noKeys(t, gotCalls)
		})
	}
}

func TestScreenWatcherKeepsAnOrgChangeItCouldNotActOn(t *testing.T) {
	t.Run("sessions not listed", func(t *testing.T) {
		p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneWatchdogLimit}}, exitEnds: true}
		w := newTestWatcher(t, p, "m1")
		changeOrg(w)
		p.listErr = errors.New("tmux: permission denied")
		if _, _, ok := w.observe(true); ok || len(p.spawned) != 0 || w.toldOrg() != orgA {
			t.Fatalf("unlisted round: ok=%v, %d restarts started, org %v; want false, 0, %v", ok, len(p.spawned), w.toldOrg(), orgA)
		}
		p.listErr = nil
		w.observe(true)
		if len(p.spawned) != 1 || w.toldOrg() != orgA {
			t.Fatalf("next round: %d restarts started, org %v; want 1, %v", len(p.spawned), w.toldOrg(), orgA)
		}
		p.runSpawned()
		if screens, events, _ := w.observe(true); !reflect.DeepEqual(round{screens, events}, restarted) || w.toldOrg() != orgB {
			t.Errorf("round = %v, org %v; want %v, %v", round{screens, events}, w.toldOrg(), restarted, orgB)
		}
	})

	t.Run("pane not read", func(t *testing.T) {
		p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneWatchdogLimit}},
			captureErr: map[string]bool{}, exitEnds: true}
		w := newTestWatcher(t, p, "m1")
		w.observe(true)
		changeOrg(w)
		p.captureErr["member-m1"] = true
		if got, _ := observeRound(w, p); !reflect.DeepEqual(got, waitingRound()) || len(p.spawned) != 0 {
			t.Fatalf("unread round = %v, %d restarts started; want the last wait, 0", got, len(p.spawned))
		}
		p.captureErr["member-m1"] = false
		w.observe(true)
		if len(p.spawned) != 1 {
			t.Fatalf("next round started %d restarts, want 1", len(p.spawned))
		}
	})

	t.Run("given up after a few rounds", func(t *testing.T) {
		p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneWatchdogLimit}}, exitEnds: true}
		w := newTestWatcher(t, p, "m1")
		changeOrg(w)
		p.listErr = errors.New("tmux: permission denied")
		for i := 0; i < orgChangeMaxRounds; i++ {
			w.observe(true)
		}
		if w.toldOrg() != orgB {
			t.Errorf("org after %d unlisted rounds = %v, want %v", orgChangeMaxRounds, w.toldOrg(), orgB)
		}
		p.listErr = nil
		w.observe(true)
		if len(p.spawned) != 0 {
			t.Errorf("%d restarts started after the change was given up", len(p.spawned))
		}
	})
}

func TestScreenWatcherRunsOneRestartPerMemberAtATime(t *testing.T) {
	p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneWatchdogLimit}}, exitEnds: true}
	w := newTestWatcher(t, p, "m1")
	changeOrg(w)
	w.observe(true)
	w.noteOrg("org-c", "Gamma")
	w.observe(true)
	if len(p.spawned) != 1 || w.toldOrg() != orgA {
		t.Fatalf("%d restarts started, org %v; want 1, %v", len(p.spawned), w.toldOrg(), orgA)
	}
	p.runSpawned()
	if screens, events, _ := w.observe(true); !reflect.DeepEqual(round{screens, events}, restarted) || len(p.spawned) != 0 {
		t.Errorf("round = %v, %d more restarts; want %v, 0", round{screens, events}, len(p.spawned), restarted)
	}
	if want := (loginOrg{"org-c", "Gamma"}); w.toldOrg() != want {
		t.Errorf("org = %v, want %v", w.toldOrg(), want)
	}
}

func TestWithClaudeScreensRestartsOffTheHeartbeatOncePerOrgChange(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, ".claude.json")
	setOrg := func(o loginOrg) {
		t.Helper()
		body := `{"oauthAccount":{"organizationUuid":"` + o.uuid + `","organizationName":"` + o.name + `"}}`
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	setOrg(orgA)
	p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneWatchdogLimit}}}
	w := newTestWatcher(t, p, "m1")
	var sent []map[string]any
	post := withClaudeScreens(func(_ string, payload map[string]any) (int, map[string]any) {
		sent = append(sent, payload)
		return 200, nil
	}, w, &claudeOrgReader{path: func() string { return path }})
	beat := func() (map[string]any, []string) {
		p.calls = nil
		post(telemetryPath, map[string]any{})
		return sent[len(sent)-1], p.calls
	}
	orgOf := func(payload map[string]any) any { return payload["claude"].(map[string]any)["org_uuid"] }

	_, c := beat()
	noKeys(t, c)

	setOrg(orgB)
	p.exitEnds = true
	payload, c := beat()
	if want := []string{callList, callCapture}; !reflect.DeepEqual(c, want) {
		t.Errorf("the heartbeat that sees the change ran %q, want only %q", c, want)
	}
	if orgOf(payload) != "org-a" || !reflect.DeepEqual(payload["member_screens"], waitingRound().screens) {
		t.Errorf("change heartbeat: org %v, member_screens %v; want org-a and the wait", orgOf(payload), payload["member_screens"])
	}

	p.calls = nil
	p.runSpawned()
	if want := calls(restartCalls, []string{callPoll, callHas}); !reflect.DeepEqual(p.calls, want) {
		t.Errorf("restart: calls %q\nwant %q", p.calls, want)
	}
	payload, _ = beat()
	if orgOf(payload) != "org-b" || !reflect.DeepEqual(payload["member_screens"], restarted.screens) {
		t.Errorf("next heartbeat: org %v, member_screens %v; want org-b and %v", orgOf(payload), payload["member_screens"], restarted.screens)
	}

	p.gone = nil
	payload, c = beat()
	noKeys(t, c)
	if len(p.spawned) != 0 || !reflect.DeepEqual(payload["member_screens"], waitingRound().screens) {
		t.Errorf("after the change: %d restarts started, member_screens %v; want 0 and the wait only", len(p.spawned), payload["member_screens"])
	}
}

// orgHeartbeats posts heartbeats through withClaudeScreens with the login org
// read from a claude.json the test rewrites.
type orgHeartbeats struct {
	t    *testing.T
	path string
	post Poster
	sent []map[string]any
}

func newOrgHeartbeats(t *testing.T, w *screenWatcher) *orgHeartbeats {
	h := &orgHeartbeats{t: t, path: filepath.Join(t.TempDir(), ".claude.json")}
	h.setOrg(orgA)
	h.post = withClaudeScreens(func(_ string, payload map[string]any) (int, map[string]any) {
		h.sent = append(h.sent, payload)
		return 200, nil
	}, w, &claudeOrgReader{path: func() string { return h.path }})
	return h
}

func (h *orgHeartbeats) setOrg(o loginOrg) {
	h.t.Helper()
	body := `{"oauthAccount":{"organizationUuid":"` + o.uuid + `","organizationName":"` + o.name + `"}}`
	if err := os.WriteFile(h.path, []byte(body), 0o600); err != nil {
		h.t.Fatal(err)
	}
}

func (h *orgHeartbeats) beat() { h.post(telemetryPath, map[string]any{}) }

// assertResultsOnlyWithTheNewOrg checks that exactly one heartbeat carries
// restart results: the first one carrying org-b, with want.
func (h *orgHeartbeats) assertResultsOnlyWithTheNewOrg(want map[string]string) {
	h.t.Helper()
	carrying := 0
	for _, payload := range h.sent {
		screens, _ := payload["member_screens"].([]map[string]any)
		for _, s := range screens {
			if st, _ := s["state"].(string); strings.HasPrefix(st, "org_change_") {
				carrying++
				break
			}
		}
	}
	if carrying != 1 {
		h.t.Errorf("%d heartbeats carry restart results, want 1", carrying)
	}
	for i, payload := range h.sent {
		results := map[string]string{}
		if screens, ok := payload["member_screens"].([]map[string]any); ok {
			for _, s := range screens {
				if st, _ := s["state"].(string); strings.HasPrefix(st, "org_change_") {
					results[s["member_id"].(string)] = st
				}
			}
		}
		var org any
		if claude, ok := payload["claude"].(map[string]any); ok {
			org = claude["org_uuid"]
		}
		if org != orgB.uuid {
			if len(results) != 0 {
				h.t.Errorf("heartbeat %d carries %v with the old org %v", i, results, org)
			}
			continue
		}
		if !reflect.DeepEqual(results, want) {
			h.t.Errorf("heartbeat %d, the first with %v, carries %v; want %v", i, org, results, want)
		}
		return
	}
	h.t.Errorf("no heartbeat carried %v", orgB.uuid)
}

func runSpawnedFor(p *paneScript, n int) {
	queued := p.spawned[n]
	p.spawned = append(p.spawned[:n:n], p.spawned[n+1:]...)
	queued()
}

func TestWithClaudeScreensSendsAllRestartResultsWithTheNewOrg(t *testing.T) {
	two := "member-m1\nmember-m2\n"

	t.Run("one restart done while the other still runs", func(t *testing.T) {
		p := &paneScript{sessions: two, exitEnds: true,
			panes: map[string][]string{"member-m1": {paneWatchdogLimit}, "member-m2": {paneWatchdogLimit}}}
		w := newTestWatcher(t, p, "m1", "m2")
		h := newOrgHeartbeats(t, w)
		h.beat()
		h.setOrg(orgB)
		h.beat()
		if len(p.spawned) != 2 {
			t.Fatalf("%d restarts started, want 2", len(p.spawned))
		}
		runSpawnedFor(p, 0)
		h.beat()
		h.beat()
		p.runSpawned()
		h.beat()
		h.assertResultsOnlyWithTheNewOrg(map[string]string{"m1": "org_change_restarted", "m2": "org_change_restarted"})
	})

	t.Run("another member's pane not read, until the change is given up", func(t *testing.T) {
		p := &paneScript{sessions: two, exitEnds: true, captureErr: map[string]bool{"member-m2": true},
			panes: map[string][]string{"member-m1": {paneWatchdogLimit}, "member-m2": {paneIdle}}}
		w := newTestWatcher(t, p, "m1", "m2")
		h := newOrgHeartbeats(t, w)
		h.beat()
		h.setOrg(orgB)
		h.beat()
		p.runSpawned()
		for i := 0; i < orgChangeMaxRounds; i++ {
			h.beat()
		}
		h.assertResultsOnlyWithTheNewOrg(map[string]string{"m1": "org_change_restarted"})
	})

	t.Run("another member's pane not read, then read", func(t *testing.T) {
		p := &paneScript{sessions: two, exitEnds: true, captureErr: map[string]bool{"member-m2": true},
			panes: map[string][]string{"member-m1": {paneWatchdogLimit}, "member-m2": {paneIdle}}}
		w := newTestWatcher(t, p, "m1", "m2")
		h := newOrgHeartbeats(t, w)
		h.beat()
		h.setOrg(orgB)
		h.beat()
		p.runSpawned()
		h.beat()
		p.captureErr["member-m2"] = false
		h.beat()
		h.assertResultsOnlyWithTheNewOrg(map[string]string{"m1": "org_change_restarted"})
	})

	t.Run("sessions not listed on the heartbeat that would carry the results", func(t *testing.T) {
		p := &paneScript{sessions: "member-m1\n", exitEnds: true, panes: map[string][]string{"member-m1": {paneWatchdogLimit}}}
		w := newTestWatcher(t, p, "m1")
		h := newOrgHeartbeats(t, w)
		h.beat()
		h.setOrg(orgB)
		h.beat()
		p.runSpawned()
		p.listErr = errors.New("tmux: permission denied")
		h.beat()
		p.listErr = nil
		h.beat()
		h.assertResultsOnlyWithTheNewOrg(map[string]string{"m1": "org_change_restarted"})
	})

	t.Run("claude.json unreadable on the heartbeat that would carry the results", func(t *testing.T) {
		p := &paneScript{sessions: two, exitEnds: true,
			panes: map[string][]string{"member-m1": {paneWatchdogLimit}, "member-m2": {paneWatchdogLimit}}}
		w := newTestWatcher(t, p, "m1", "m2")
		h := newOrgHeartbeats(t, w)
		h.beat()
		h.setOrg(orgB)
		h.beat()
		p.runSpawned()
		if err := os.WriteFile(h.path, []byte("{"), 0o600); err != nil {
			t.Fatal(err)
		}
		h.beat()
		if _, has := h.sent[len(h.sent)-1]["claude"]; has {
			t.Fatalf("heartbeat with claude.json unreadable carries an org")
		}
		h.setOrg(orgB)
		h.beat()
		h.assertResultsOnlyWithTheNewOrg(map[string]string{"m1": "org_change_restarted", "m2": "org_change_restarted"})
	})
}

func TestScreenWatcherRestartsOnItsOwnGoroutine(t *testing.T) {
	p := &paneScript{sessions: "member-m1\n", panes: map[string][]string{"member-m1": {paneWatchdogLimit}}, exitEnds: true}
	w := newTestWatcher(t, p, "m1")
	w.spawn = func(f func()) { go f() }
	changeOrg(w)
	w.observe(true)
	deadline := time.Now().Add(5 * time.Second)
	for {
		w.mu.Lock()
		running := len(w.restarting)
		w.mu.Unlock()
		if running == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("restart did not finish")
		}
		time.Sleep(time.Millisecond)
	}
	if screens, events, _ := w.observe(true); !reflect.DeepEqual(round{screens, events}, restarted) {
		t.Errorf("round = %v, want %v", round{screens, events}, restarted)
	}
}

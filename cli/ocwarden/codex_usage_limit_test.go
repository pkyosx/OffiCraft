package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

const (
	limitTestStart  = int64(1720000000)
	limitTestResume = "[OffiCraft sidecar] Your account's usage limit stopped your work, and it has now lifted. " +
		"The events below reached you before or while you could not work, oldest first, each with the time it was received. " +
		"You may have seen or partly handled some of them: check what is already done before you act, and do not do it again. " +
		"Some may be out of date: judge by the time received, and where instructions conflict, follow the latest one. " +
		"Handle them, then continue the work that was interrupted."
	limitTestResumeBare = "[OffiCraft sidecar] Your account's usage limit stopped your work, and it has now lifted. " +
		"Check what you had already done, do not do it again, and continue the work that was interrupted."
)

// limitTestMember drives a session the way runCodexSession does, with a clock
// the test moves.
type limitTestMember struct {
	*codexTestSession
	t     *testing.T
	now   time.Time
	batch int
}

func newLimitTestMember(t *testing.T, workdir string, jitter time.Duration) *limitTestMember {
	t.Helper()
	interceptCodexPosts(t, http.StatusOK, nil)
	savedZone := time.Local
	time.Local = time.FixedZone("", 8*3600)
	savedJitter := codexResumeJitter
	codexResumeJitter = func() time.Duration { return jitter }
	t.Cleanup(func() { time.Local, codexResumeJitter = savedZone, savedJitter })
	m := &limitTestMember{codexTestSession: newCodexTestSession(), t: t, now: time.Unix(limitTestStart, 0)}
	m.workdir, m.booted = workdir, true
	stubCodexNow(t, &m.now)
	return m
}

func (m *limitTestMember) event(text string) {
	m.batch++
	m.openListenerTurn(text)
	m.closeBatch(string(rune('0' + m.batch)))
}

func (m *limitTestMember) turnStarts() {
	m.handleTurnStarted(map[string]any{"turn": map[string]any{"id": "t"}})
}

func (m *limitTestMember) turnEnds(status, code string) {
	turn := map[string]any{"id": "t", "status": status}
	if code != "" {
		turn["error"] = map[string]any{"codexErrorInfo": code}
	}
	m.handleTurnCompleted(map[string]any{"turn": turn})
}

func (m *limitTestMember) hitLimit() { m.turnEnds("failed", "usageLimitExceeded") }

func usageSnapshot(used float64, resetsAt int64) map[string]any {
	return map[string]any{"primary": map[string]any{
		"usedPercent": used, "windowDurationMins": float64(300), "resetsAt": float64(resetsAt)}}
}

// passes moves the clock in ticks, answering every usage read with usage(now),
// and returns how many reads were made.
func (m *limitTestMember) passes(d time.Duration, usage func(now int64) map[string]any) int {
	reads := 0
	for end := m.now.Add(d); m.now.Before(end); {
		m.now = m.now.Add(codexUsageLimitTick)
		m.readUsageIfDue()
		if m.rateLimitReadID != 0 {
			reads++
			m.rateLimitReadID = 0
			m.reportRateLimits(usage(m.now.Unix()))
			m.resumeIfLimitLifted()
		}
	}
	return reads
}

func (m *limitTestMember) turnTexts() []string {
	m.t.Helper()
	texts := []string{}
	for _, msg := range m.sent(m.t) {
		if msg["method"] == "turn/start" || msg["method"] == "turn/steer" {
			input := msg["params"].(map[string]any)["input"].([]any)
			texts = append(texts, input[0].(map[string]any)["text"].(string))
		}
	}
	return texts
}

func (m *limitTestMember) wantTurns(want ...string) {
	m.t.Helper()
	if got := m.turnTexts(); !reflect.DeepEqual(got, want) {
		m.t.Fatalf("the App Server was sent turns\n%q\nwant\n%q\npane: %s", got, want, m.pane.String())
	}
}

func (m *limitTestMember) wantSaved(want ...codexHeldEvent) {
	m.t.Helper()
	raw, err := os.ReadFile(filepath.Join(m.workdir, "codex-held-events.json"))
	if len(want) == 0 {
		if !os.IsNotExist(err) {
			m.t.Fatalf("the held events file holds %q (err %v), want no file", raw, err)
		}
		return
	}
	var got []codexHeldEvent
	if err != nil || json.Unmarshal(raw, &got) != nil || !reflect.DeepEqual(got, want) {
		m.t.Fatalf("the held events file holds %q (err %v), want %+v", raw, err, want)
	}
}

func TestCodexUsageLimitWait(t *testing.T) {
	resetsAt := limitTestStart + 3600
	exhaustedUntilReset := func(now int64) map[string]any {
		if now < resetsAt {
			return usageSnapshot(100, resetsAt)
		}
		return usageSnapshot(1, resetsAt+18000)
	}
	alwaysFree := func(int64) map[string]any { return usageSnapshot(40, resetsAt) }

	limited := func(t *testing.T, jitter time.Duration) *limitTestMember {
		m := newLimitTestMember(t, t.TempDir(), jitter)
		m.reportRateLimits(usageSnapshot(100, resetsAt))
		m.event("[ocagent] chat from owner: first")
		m.turnStarts()
		m.hitLimit()
		return m
	}

	t.Run("events that failed or arrived during the limit are handed over in one turn after it lifts", func(t *testing.T) {
		m := limited(t, 2*time.Minute)
		m.now = m.now.Add(10 * time.Minute)
		m.event("[ocagent] reply-card rc-1 answered")
		m.event("[ocagent] chat from system: scheduled")
		m.wantTurns("[ocagent] chat from owner: first")
		if got, want := m.acks.String(), "ack 1\nack 2\nack 3\n"; got != want {
			t.Errorf("the listener was told %q, want %q", got, want)
		}
		m.wantSaved(
			codexHeldEvent{ReceivedTs: 1720000000, Text: "[ocagent] chat from owner: first"},
			codexHeldEvent{ReceivedTs: 1720000600, Text: "[ocagent] reply-card rc-1 answered"},
			codexHeldEvent{ReceivedTs: 1720000600, Text: "[ocagent] chat from system: scheduled"})

		m.passes(51*time.Minute, exhaustedUntilReset)
		m.wantTurns("[ocagent] chat from owner: first")
		m.passes(2*time.Minute, exhaustedUntilReset)

		m.wantTurns("[ocagent] chat from owner: first", limitTestResume+
			"\n\nReceived 2024-07-03 17:46 +08:00\n[ocagent] chat from owner: first"+
			"\n\nReceived 2024-07-03 17:56 +08:00\n[ocagent] reply-card rc-1 answered"+
			"\n\nReceived 2024-07-03 17:56 +08:00\n[ocagent] chat from system: scheduled")

		m.turnStarts()
		m.turnEnds("completed", "")
		m.wantSaved()
		m.event("[ocagent] chat from owner: next")
		if got := m.turnTexts(); len(got) != 3 || got[2] != "[ocagent] chat from owner: next" {
			t.Errorf("after the resume the App Server was sent %q, want the next event alone", got)
		}
	})

	t.Run("an event whose turn completed before the limit is not handed over again", func(t *testing.T) {
		m := newLimitTestMember(t, t.TempDir(), 0)
		m.reportRateLimits(usageSnapshot(100, resetsAt))
		m.event("[ocagent] chat from owner: done")
		m.turnStarts()
		m.turnEnds("completed", "")
		m.event("[ocagent] chat from owner: missed")
		m.turnStarts()
		m.hitLimit()

		m.passes(61*time.Minute, exhaustedUntilReset)

		m.wantTurns("[ocagent] chat from owner: done", "[ocagent] chat from owner: missed",
			limitTestResume+"\n\nReceived 2024-07-03 17:46 +08:00\n[ocagent] chat from owner: missed")
	})

	t.Run("a limit that lifts early resumes at the next usage read", func(t *testing.T) {
		m := limited(t, 0)

		m.passes(6*time.Minute, alwaysFree)

		if got := m.turnTexts(); len(got) != 2 {
			t.Errorf("the App Server was sent %q, want the resume turn within 6 minutes", got)
		}
	})

	t.Run("credits bought during the wait resume a member whose window is still full", func(t *testing.T) {
		m := limited(t, 0)

		m.passes(6*time.Minute, func(int64) map[string]any {
			snapshot := usageSnapshot(100, resetsAt)
			snapshot["credits"] = map[string]any{"hasCredits": true, "unlimited": false}
			return snapshot
		})

		if got := m.turnTexts(); len(got) != 2 {
			t.Errorf("the App Server was sent %q, want the resume turn within 6 minutes", got)
		}
	})

	t.Run("an account that fills up again during the spread keeps waiting", func(t *testing.T) {
		m := limited(t, 4*time.Minute)

		m.passes(70*time.Minute, func(now int64) map[string]any {
			if now >= resetsAt && now < resetsAt+60 {
				return usageSnapshot(1, resetsAt+18000)
			}
			return usageSnapshot(100, resetsAt+18000)
		})

		m.wantTurns("[ocagent] chat from owner: first")
	})

	t.Run("a limit with no reset time is tried after 15, 30, 60 and 60 minutes", func(t *testing.T) {
		m := newLimitTestMember(t, t.TempDir(), 0)
		m.event("[ocagent] chat from owner: first")
		m.turnStarts()
		m.hitLimit()
		var waits []time.Duration
		for range 4 {
			from, turns := m.now, len(m.turnTexts())
			for len(m.turnTexts()) == turns && m.now.Sub(from) < 3*time.Hour {
				m.passes(codexUsageLimitTick, alwaysFree)
			}
			waits = append(waits, m.now.Sub(from))
			m.turnStarts()
			m.hitLimit()
		}

		want := []time.Duration{15 * time.Minute, 30 * time.Minute, time.Hour, time.Hour}
		if !reflect.DeepEqual(waits, want) {
			t.Errorf("the member retried after %v, want %v", waits, want)
		}
	})

	t.Run("usage is read every five minutes while the limit holds", func(t *testing.T) {
		m := limited(t, 0)

		if reads := m.passes(50*time.Minute, exhaustedUntilReset); reads != 10 {
			t.Errorf("50 minutes made %d usage reads, want 10", reads)
		}
		m.wantTurns("[ocagent] chat from owner: first")
	})

	t.Run("a resume turn that does not complete keeps its events for the next one", func(t *testing.T) {
		for _, end := range []struct{ name, status, code string }{
			{"usage limit", "failed", "usageLimitExceeded"},
			{"server error", "failed", "serverOverloaded"},
		} {
			t.Run(end.name, func(t *testing.T) {
				m := limited(t, 0)
				m.passes(61*time.Minute, exhaustedUntilReset)
				m.turnStarts()
				m.event("[ocagent] chat from owner: during")
				m.resolveResponse(m.nextID, appServerMessage{"result": map[string]any{}})
				m.turnEnds(end.status, end.code)

				m.passes(31*time.Minute, alwaysFree)

				got := m.turnTexts()
				want := limitTestResume +
					"\n\nReceived 2024-07-03 17:46 +08:00\n[ocagent] chat from owner: first" +
					"\n\nReceived 2024-07-03 18:47 +08:00\n[ocagent] chat from owner: during"
				if len(got) != 4 || got[3] != want {
					t.Errorf("the App Server was sent %q, want the second resume to be %q", got, want)
				}
			})
		}
	})

	t.Run("a resume the App Server refuses is tried again", func(t *testing.T) {
		m := limited(t, 0)
		m.passes(61*time.Minute, exhaustedUntilReset)
		m.resolveResponse(m.nextID, appServerMessage{"error": map[string]any{"message": "no"}})

		m.passes(31*time.Minute, alwaysFree)

		got := m.turnTexts()
		if len(got) != 3 || got[2] != got[1] {
			t.Errorf("the App Server was sent %q, want the same resume twice", got)
		}
	})

	t.Run("a resume turn somebody interrupts is not sent again", func(t *testing.T) {
		m := limited(t, 0)
		m.passes(61*time.Minute, exhaustedUntilReset)
		m.turnStarts()
		m.turnEnds("interrupted", "")

		m.passes(2*time.Hour, alwaysFree)

		if got := m.turnTexts(); len(got) != 2 {
			t.Errorf("the App Server was sent %q, want one resume turn", got)
		}
		m.wantSaved()
	})

	t.Run("events of a turn somebody interrupted are not handed over after a later limit", func(t *testing.T) {
		m := newLimitTestMember(t, t.TempDir(), 0)
		m.reportRateLimits(usageSnapshot(100, resetsAt))
		m.event("[ocagent] chat from owner: stopped")
		m.turnStarts()
		m.turnEnds("interrupted", "")
		m.event("[ocagent] chat from owner: missed")
		m.turnStarts()
		m.hitLimit()

		m.wantSaved(codexHeldEvent{ReceivedTs: 1720000000, Text: "[ocagent] chat from owner: missed"})
	})

	t.Run("a restart during the resume turn repeats the events only if the model had not answered yet", func(t *testing.T) {
		m := limited(t, 0)
		m.passes(61*time.Minute, exhaustedUntilReset)
		m.turnStarts()
		m.handleItemCompleted(map[string]any{"threadId": "th_1", "item": map[string]any{"id": "i1", "type": "userMessage"}})
		m.wantSaved(codexHeldEvent{ReceivedTs: 1720000000, Text: "[ocagent] chat from owner: first"})

		m.handleItemCompleted(map[string]any{"threadId": "th_1", "item": map[string]any{"id": "i2", "type": "reasoning"}})
		m.wantSaved()

		m.hitLimit()
		m.wantSaved(codexHeldEvent{ReceivedTs: 1720000000, Text: "[ocagent] chat from owner: first"})
	})

	t.Run("usage read as free while turns are still refused is tried after 15, 30 and 60 minutes", func(t *testing.T) {
		m := limited(t, 0)
		var waits []time.Duration
		for range 4 {
			from, turns := m.now, len(m.turnTexts())
			for len(m.turnTexts()) == turns && m.now.Sub(from) < 3*time.Hour {
				m.passes(codexUsageLimitTick, alwaysFree)
			}
			waits = append(waits, m.now.Sub(from))
			m.turnStarts()
			m.reportRateLimits(usageSnapshot(100, m.now.Unix()+18000))
			m.hitLimit()
		}

		want := []time.Duration{5 * time.Minute, 15 * time.Minute, 30 * time.Minute, time.Hour}
		if !reflect.DeepEqual(waits, want) {
			t.Errorf("the member retried after %v, want %v", waits, want)
		}
	})

	t.Run("after the model has answered in the resume turn only the usage limit starts another wait", func(t *testing.T) {
		for _, end := range []struct {
			code  string
			turns int
		}{{"serverOverloaded", 2}, {"usageLimitExceeded", 3}} {
			t.Run(end.code, func(t *testing.T) {
				m := limited(t, 0)
				m.passes(61*time.Minute, exhaustedUntilReset)
				m.turnStarts()
				m.handleItemCompleted(map[string]any{"threadId": "th_1", "item": map[string]any{"id": "i1", "type": "reasoning"}})
				m.turnEnds("failed", end.code)

				m.passes(31*time.Minute, alwaysFree)

				if got := m.turnTexts(); len(got) != end.turns {
					t.Fatalf("the App Server was sent %q, want %d turns", got, end.turns)
				}
				if end.code == "serverOverloaded" {
					m.event("[ocagent] chat from owner: next")
					if got := m.turnTexts(); len(got) != 3 || got[2] != "[ocagent] chat from owner: next" {
						t.Errorf("the App Server was sent %q, want the next event at once", got)
					}
					m.turnStarts()
					m.hitLimit()
					m.wantSaved(codexHeldEvent{ReceivedTs: float64(m.now.Unix()), Text: "[ocagent] chat from owner: next"})
				}
			})
		}
	})

	t.Run("chat that cannot be saved is refused each time and handed over once", func(t *testing.T) {
		m := limited(t, 0)
		dir := m.workdir
		m.workdir = filepath.Join(dir, "gone")
		deliver := func() {
			m.openListenerTurn("[ocagent] reply-card rc-1 answered")
			m.openListenerTurn("[ocagent] chat from owner: second")
			m.closeBatch("b")
		}
		deliver()
		m.event("[ocagent] chat from owner: second")
		m.workdir = dir
		m.event("[ocagent] chat from owner: second")

		if got, want := m.acks.String(), "ack 1\nnack b\nnack 2\nack 3\n"; got != want {
			t.Errorf("the listener was told %q, want %q", got, want)
		}
		m.wantSaved(
			codexHeldEvent{ReceivedTs: 1720000000, Text: "[ocagent] chat from owner: first"},
			codexHeldEvent{ReceivedTs: 1720000000, Text: "[ocagent] reply-card rc-1 answered"},
			codexHeldEvent{ReceivedTs: 1720000000, Text: "[ocagent] chat from owner: second"})
	})

	t.Run("a usage read that never answers is sent again", func(t *testing.T) {
		m := limited(t, 0)
		for range 22 {
			m.now = m.now.Add(codexUsageLimitTick)
			m.readUsageIfDue()
		}

		reads := 0
		for _, msg := range m.sent(t) {
			if msg["method"] == "account/rateLimits/read" {
				reads++
			}
		}
		if reads != 2 {
			t.Errorf("11 minutes made %d usage reads, want 2", reads)
		}
	})

	t.Run("a member the limit stopped during boot boots again before it gets its events", func(t *testing.T) {
		m := newLimitTestMember(t, t.TempDir(), 0)
		m.booted = false
		m.reportRateLimits(usageSnapshot(100, resetsAt))
		m.startTurn("Start.", nil)
		m.turnStarts()
		m.hitLimit()
		m.event("[ocagent] chat from owner: first")

		m.passes(61*time.Minute, exhaustedUntilReset)
		m.wantTurns("Start.", "Start.")
		m.turnStarts()
		m.turnEnds("completed", "")
		m.rateLimitReadID = 0
		m.reportRateLimits(usageSnapshot(1, resetsAt+18000))
		m.resumeIfLimitLifted()

		m.wantTurns("Start.", "Start.", limitTestResume+"\n\nReceived 2024-07-03 17:46 +08:00\n[ocagent] chat from owner: first")
	})

	t.Run("sub-agents finishing during the limit wake nobody until it lifts, and then once", func(t *testing.T) {
		m := limited(t, 0)
		m.subagentParent = map[string]string{"grandchild": "child"}
		ends := func(thread string) {
			m.handleTurnCompleted(map[string]any{"threadId": thread, "turn": map[string]any{"status": "failed"}})
		}
		ends("child")
		ends("other")
		ends("grandchild")
		m.wantTurns("[ocagent] chat from owner: first")

		m.passes(61*time.Minute, exhaustedUntilReset)

		const wake = "[OffiCraft sidecar] A sub-agent you started has finished, and its result is already in the conversation; continue your work from its result."
		m.wantTurns("[ocagent] chat from owner: first", limitTestResume+
			"\n\nReceived 2024-07-03 17:46 +08:00\n[ocagent] chat from owner: first"+
			"\n\nReceived 2024-07-03 17:46 +08:00\n"+wake, wake)
		sent := m.sent(t)
		if thread := sent[len(sent)-1]["params"].(map[string]any)["threadId"]; thread != "child" {
			t.Errorf("the last wake went to thread %v, want the idle parent sub-agent", thread)
		}
	})

	t.Run("other failures start no wait", func(t *testing.T) {
		for _, code := range []string{"rateLimitExceeded", "sessionBudgetExceeded", "serverOverloaded"} {
			t.Run(code, func(t *testing.T) {
				m := newLimitTestMember(t, t.TempDir(), 0)
				m.event("[ocagent] chat from owner: first")
				m.turnStarts()
				m.turnEnds("failed", code)
				m.event("[ocagent] chat from owner: second")

				m.wantTurns("[ocagent] chat from owner: first", "[ocagent] chat from owner: second")
			})
		}
	})

	t.Run("work stopped with no event behind it is told to continue", func(t *testing.T) {
		m := newLimitTestMember(t, t.TempDir(), 0)
		m.reportRateLimits(usageSnapshot(100, resetsAt))
		m.startTurn("[OffiCraft sidecar] wake", nil)
		m.turnStarts()
		m.hitLimit()

		m.passes(61*time.Minute, exhaustedUntilReset)

		m.wantTurns("[OffiCraft sidecar] wake", limitTestResumeBare)
	})

	t.Run("held events too long for one turn lose their oldest bodies first", func(t *testing.T) {
		m := limited(t, 0)
		body := strings.Repeat("x", 150<<10)
		m.event("[ocagent] chat from mira (#c-old)\n    " + body)
		m.event("[ocagent] chat from mira (#c-new)\n    " + body)

		m.passes(61*time.Minute, exhaustedUntilReset)

		got := m.turnTexts()
		want := limitTestResume +
			"\n\nReceived 2024-07-03 17:46 +08:00\n[ocagent] chat from owner: first" +
			"\n\nReceived 2024-07-03 17:46 +08:00\n[ocagent] chat from mira (#c-old) [the rest was left out to keep this message short; read it in OffiCraft]" +
			"\n\nReceived 2024-07-03 17:46 +08:00\n[ocagent] chat from mira (#c-new)\n    " + body
		if len(got) != 2 || got[1] != want {
			t.Errorf("the resume turn is not the expected %d bytes with only the older body cut", len(want))
		}
	})
}

func TestCodexSessionLoadHeldEvents(t *testing.T) {
	stage := func(t *testing.T, content string) *limitTestMember {
		m := newLimitTestMember(t, t.TempDir(), 0)
		if err := os.WriteFile(filepath.Join(m.workdir, "codex-held-events.json"), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		m.booted = false
		m.startTurn("Start.", nil)
		m.loadHeldEvents()
		m.turnStarts()
		return m
	}
	const saved = `[{"received_ts":1719990000,"text":"[ocagent] chat from owner: before the restart"}]`
	const resumed = limitTestResume + "\n\nReceived 2024-07-03 15:00 +08:00\n[ocagent] chat from owner: before the restart"
	free := func(int64) map[string]any { return usageSnapshot(1, limitTestStart+18000) }

	t.Run("a restarted member gets them in one turn once its boot turn ends", func(t *testing.T) {
		for _, status := range []string{"completed", "interrupted"} {
			t.Run(status, func(t *testing.T) {
				m := stage(t, saved)
				m.turnEnds(status, "")

				m.passes(time.Minute, free)

				m.wantTurns("Start.", resumed)
				m.turnStarts()
				m.turnEnds("completed", "")
				m.wantSaved()
			})
		}
	})

	t.Run("a member restarted while the limit still holds keeps them", func(t *testing.T) {
		m := stage(t, saved)
		m.hitLimit()

		m.wantTurns("Start.")
		m.wantSaved(codexHeldEvent{ReceivedTs: 1719990000, Text: "[ocagent] chat from owner: before the restart"})
	})

	t.Run("notices meant for the stopped session reach it but not the next one", func(t *testing.T) {
		notices := []string{
			"[ocagent] offboard: wrap up and call report_stopped",
			"[ocagent] recycle: wrap up and call report_stopped",
			"[ocagent] signal context-high: hand over",
			"[ocagent] signal token-expiry: call restart_self",
			"[ocagent] listen: disconnected — retrying",
			"[ocagent] listen: connected — streaming",
		}
		m := newLimitTestMember(t, t.TempDir(), 0)
		m.event("[ocagent] chat from owner: first")
		m.turnStarts()
		m.hitLimit()
		for _, notice := range notices {
			m.event(notice)
		}
		m.wantSaved(codexHeldEvent{ReceivedTs: 1720000000, Text: "[ocagent] chat from owner: first"})

		m.passes(16*time.Minute, free)

		got := m.turnTexts()
		for _, notice := range notices {
			if len(got) != 2 || !strings.Contains(got[1], notice) {
				t.Errorf("the App Server was sent %q, want the resume to carry %q", got, notice)
			}
		}
	})

	t.Run("an unreadable file is reported and the member starts normally", func(t *testing.T) {
		m := stage(t, "{")
		m.turnEnds("completed", "")
		m.event("[ocagent] chat from owner: hi")

		m.wantTurns("Start.", "[ocagent] chat from owner: hi")
		if !strings.Contains(m.pane.String(), "could not read the events held for the usage limit") {
			t.Errorf("the pane shows %q, want the read failure", m.pane.String())
		}
	})
}

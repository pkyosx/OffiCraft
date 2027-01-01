package main

import (
	"encoding/json"
	"errors"
	"math/rand"
	"os"
	"path/filepath"
	"shared"
	"strings"
	"time"
)

// A Codex turn refused by the account's usage limit ends for good, while the
// listener has already filed its events as read. The sidecar keeps those events,
// holds the ones that arrive later, and hands them all over in one turn once the
// limit lifts. Claude Code waits out the limit and retries by itself.

const (
	codexHeldEventsName = "codex-held-events.json"

	codexUsageLimitReadEvery  = 5 * time.Minute
	codexUsageLimitBlindRetry = 15 * time.Minute
	codexUsageLimitBlindMax   = time.Hour
	// Members on one account see the limit lift at the same moment.
	codexResumeSpread = 5 * time.Minute

	// App Server refuses input over 1 Mi characters.
	codexHeldEventsMaxBytes = 256 << 10
)

var codexUsageLimitTick = 30 * time.Second

var codexResumeJitter = func() time.Duration {
	return time.Duration(rand.Int63n(int64(codexResumeSpread)))
}

type codexHeldEvent struct {
	ReceivedTs float64 `json:"received_ts"`
	Text       string  `json:"text"`
	// It means nothing, or does harm, in a later session, so it is never saved.
	sessionOnly bool
	batch       *codexBatch
}

var sessionOnlyNotices = []string{
	shared.NoticeOffboard,
	shared.NoticeRecycle,
	shared.NoticeSignal + shared.ContextHighTopic + ":",
	shared.NoticeSignal + shared.TokenExpiryTopic + ":",
	shared.ListenNoticeHead,
}

func isSessionOnlyEvent(text string) bool {
	notice, fromListener := strings.CutPrefix(text, shared.AgentLinePrefix)
	if !fromListener {
		return text == codexPostBootWake
	}
	for _, prefix := range sessionOnlyNotices {
		if strings.HasPrefix(notice, prefix) {
			return true
		}
	}
	return false
}

func isChatEvent(text string) bool {
	return strings.HasPrefix(text, shared.AgentLinePrefix+shared.NoticeChat)
}

type codexUsageLimitWait struct {
	waiting  bool
	resuming bool
	// Events handed to a turn that has not completed, and those held since.
	events []codexHeldEvent
	// The current resume turn carries the events, and the model has answered in
	// it: from there they are ordinary events of this conversation.
	handedOver bool
	seen       bool
	// Finished sub-agents whose idle v1 parent still has to be woken.
	finishedSubagents []string
	refusals          int
	refusedAt         time.Time
	sawExhausted      bool
	resumeAt          time.Time
	nextRead          time.Time
}

func (s *codexSession) heldEventsPath() string {
	if s.workdir == "" {
		return ""
	}
	return filepath.Join(s.workdir, codexHeldEventsName)
}

// Reports false when the event had to be saved and could not be.
func (s *codexSession) keepUnfinishedEvent(text string, batch *codexBatch) bool {
	event := codexHeldEvent{
		ReceivedTs: codexActivityNow(), Text: text,
		sessionOnly: batch == nil || isSessionOnlyEvent(text), batch: batch,
	}
	if event.sessionOnly {
		for _, kept := range s.limit.events {
			if kept.sessionOnly && kept.Text == text {
				return true
			}
		}
	}
	s.limit.events = append(s.limit.events, event)
	return event.sessionOnly || !s.limit.waiting || s.limit.seen || s.saveHeldEvents()
}

func (s *codexSession) holdsNewTurns() bool {
	return s.limit.waiting && !s.limit.resuming
}

func (s *codexSession) holdUntilLimitLifts(d *codexDelivery) {
	s.activity("usage limit: held until it lifts: %s", codexDeliveryLabel(d.text))
	if parent, ok := s.v2ParentNotices[d.text]; ok {
		delete(s.v2ParentNotices, d.text)
		delete(s.wakingSubagents, parent)
	}
	// Once acked the station counts it as read and never sends it again.
	if !s.keepUnfinishedEvent(d.text, d.batch) {
		d.batch.failed = true
	}
	if d.batch != nil && d.batch.failed {
		s.dropChatOf(d.batch)
	}
	s.settleBatch(d.batch)
}

// The listener prints the chat of a nacked batch again, but nothing else in it.
func (s *codexSession) dropChatOf(batch *codexBatch) {
	kept := s.limit.events[:0]
	for _, event := range s.limit.events {
		if event.batch != batch || !isChatEvent(event.Text) {
			kept = append(kept, event)
		}
	}
	s.limit.events = kept
}

func (s *codexSession) saveHeldEvents() bool {
	path := s.heldEventsPath()
	if path == "" {
		return false
	}
	saved := []codexHeldEvent{}
	for _, event := range s.limit.events {
		if !event.sessionOnly {
			saved = append(saved, event)
		}
	}
	if len(saved) == 0 {
		s.forgetSavedEvents()
		return true
	}
	raw, err := json.Marshal(saved)
	if err == nil {
		err = atomicWriteFile(path, raw, 0o600)
	}
	if err != nil {
		s.activity("⚠️ could not save the events held for the usage limit (%v) — a restart before it lifts would lose them", err)
	}
	return err == nil
}

func (s *codexSession) forgetSavedEvents() {
	if path := s.heldEventsPath(); path != "" {
		_ = os.Remove(path)
	}
}

// loadHeldEvents picks up what an earlier session of this member still held.
func (s *codexSession) loadHeldEvents() {
	path := s.heldEventsPath()
	if path == "" {
		return
	}
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return
	}
	var saved []codexHeldEvent
	if err == nil {
		err = json.Unmarshal(raw, &saved)
	}
	if err != nil {
		s.activity("⚠️ could not read the events held for the usage limit: %v", err)
		return
	}
	if len(saved) == 0 {
		_ = os.Remove(path)
		return
	}
	s.limit.waiting = true
	s.limit.events = saved
	s.limit.resumeAt = codexNow()
	s.activity("usage limit: %d event(s) held by the previous session", len(saved))
}

func (s *codexSession) startUsageLimitWait() {
	now := codexNow()
	s.limit.waiting = true
	s.limit.resuming, s.limit.handedOver, s.limit.seen = false, false, false
	s.limit.refusals++
	s.limit.refusedAt = now
	s.limit.sawExhausted = false
	s.limit.resumeAt = time.Time{}
	if s.limitResetsAt(now).IsZero() {
		s.limit.resumeAt = now.Add(codexBlindRetryDelay(s.limit.refusals) + codexResumeJitter())
	}
	s.scheduleUsageRead(now)
	s.saveHeldEvents()
	s.activity("usage limit: waiting for it to lift")
}

func codexBlindRetryDelay(refusals int) time.Duration {
	delay := codexUsageLimitBlindRetry
	for i := 1; i < refusals && delay < codexUsageLimitBlindMax; i++ {
		delay *= 2
	}
	return min(delay, codexUsageLimitBlindMax)
}

// limitResetsAt is zero when the last usage reading shows nothing in the way.
func (s *codexSession) limitResetsAt(now time.Time) time.Time {
	if s.creditsUsable {
		return time.Time{}
	}
	resetsAt := time.Unix(int64(s.exhaustedWindowResetsAt()), 0)
	if !resetsAt.After(now) {
		return time.Time{}
	}
	s.limit.sawExhausted = true
	return resetsAt
}

func (s *codexSession) scheduleUsageRead(now time.Time) {
	s.limit.nextRead = now.Add(codexUsageLimitReadEvery)
	for _, due := range []time.Time{s.limitResetsAt(now), s.limit.resumeAt} {
		if due.After(now) && due.Before(s.limit.nextRead) {
			s.limit.nextRead = due
		}
	}
}

func (s *codexSession) idleInUsageLimitWait() bool {
	return s.holdsNewTurns() && !s.active && !s.starting
}

// Reading the account's usage calls no model.
func (s *codexSession) readUsageIfDue() {
	if s.idleInUsageLimitWait() && !codexNow().Before(s.limit.nextRead) {
		s.limit.nextRead = codexNow().Add(codexUsageLimitReadEvery)
		s.requestRateLimits()
	}
}

func (s *codexSession) resumeIfLimitLifted() {
	if !s.idleInUsageLimitWait() {
		return
	}
	now := codexNow()
	switch {
	case !s.limitResetsAt(now).IsZero():
		s.limit.resumeAt = time.Time{}
	case s.limit.sawExhausted:
		s.limit.sawExhausted = false
		s.limit.resumeAt = now.Add(codexResumeJitter())
		// The reading can call the limit lifted while turns are still refused.
		if s.limit.refusals > 1 {
			if earliest := s.limit.refusedAt.Add(codexBlindRetryDelay(s.limit.refusals - 1)); s.limit.resumeAt.Before(earliest) {
				s.limit.resumeAt = earliest
			}
		}
		s.activity("usage limit: lifted; resuming at %s", s.limit.resumeAt.Format("15:04:05"))
	}
	if s.limit.resumeAt.IsZero() || now.Before(s.limit.resumeAt) {
		s.scheduleUsageRead(now)
		return
	}
	s.limit.resuming = true
	if !s.booted {
		// The member never got through its boot steps, so those come first.
		s.startTurn(codexBootPrompt, nil)
		return
	}
	s.limit.handedOver = true
	s.startTurn(codexResumeMessage(s.limit.events), nil)
	finished := s.limit.finishedSubagents
	s.limit.finishedSubagents = nil
	for _, child := range finished {
		s.wakeIdleParent(child)
	}
}

// A stop or a refocus from here on must not hand the same events over again.
func (s *codexSession) noteModelAnswered(params map[string]any) {
	item, _ := params["item"].(map[string]any)
	if !s.limit.handedOver || s.limit.seen || !s.isMainThread(params) ||
		item == nil || item["type"] == "userMessage" || item["type"] == "contextCompaction" {
		return
	}
	s.limit.seen = true
	s.forgetSavedEvents()
}

func (s *codexSession) noteTurnCompleted() {
	s.booted = true
	if s.limit.waiting && !s.limit.handedOver && len(s.limit.events)+len(s.limit.finishedSubagents) > 0 {
		// A boot turn got through, so the limit is gone; the events come next.
		s.limit.resuming, s.limit.sawExhausted = false, false
		s.limit.resumeAt, s.limit.nextRead = codexNow(), codexNow()
		s.readUsageIfDue()
		return
	}
	s.endUsageLimitWait()
}

func (s *codexSession) endUsageLimitWait() {
	wasWaiting := s.limit.waiting
	s.limit = codexUsageLimitWait{}
	if wasWaiting {
		s.activity("usage limit: held events handed over")
		s.forgetSavedEvents()
	}
}

// Somebody stopped the turn on purpose, so its events are not sent again. Events
// it did not carry stay held.
func (s *codexSession) noteTurnInterrupted() {
	s.booted = true
	switch {
	case !s.limit.waiting || s.limit.handedOver:
		s.endUsageLimitWait()
	case s.limit.resuming:
		s.limit.resuming = false
		s.limit.resumeAt = codexNow()
	}
}

// Only the usage limit starts a wait. Codex already retries rateLimitExceeded by
// itself, and sessionBudgetExceeded is a budget OffiCraft never sets.
func (s *codexSession) noteTurnFailed(code string) {
	switch {
	case code == "usageLimitExceeded" || s.limit.resuming && !s.limit.seen:
		s.startUsageLimitWait()
	case s.limit.seen:
		s.endUsageLimitWait()
	}
}

const (
	codexResumeHead = "[OffiCraft sidecar] Your account's usage limit stopped your work, and it has now lifted. "
	codexResumeBare = codexResumeHead +
		"Check what you had already done, do not do it again, and continue the work that was interrupted."
	codexResumeWithEvents = codexResumeHead +
		"The events below reached you before or while you could not work, oldest first, each with the time it was received. " +
		"You may have seen or partly handled some of them: check what is already done before you act, and do not do it again. " +
		"Some may be out of date: judge by the time received, and where instructions conflict, follow the latest one. " +
		"Handle them, then continue the work that was interrupted."
	codexResumeCutNote = " [the rest was left out to keep this message short; read it in OffiCraft]"
)

func codexResumeMessage(events []codexHeldEvent) string {
	if len(events) == 0 {
		return codexResumeBare
	}
	size := 0
	for _, event := range events {
		size += len(event.Text)
	}
	var b strings.Builder
	b.WriteString(codexResumeWithEvents)
	for _, event := range events {
		text := event.Text
		if header, rest, multiline := strings.Cut(text, "\n"); multiline && size > codexHeldEventsMaxBytes {
			size -= len(rest)
			text = header + codexResumeCutNote
		}
		b.WriteString("\n\nReceived " + codexEventTime(event.ReceivedTs) + "\n" + text)
	}
	return b.String()
}

func codexEventTime(ts float64) string {
	return time.Unix(int64(ts), 0).Format("2006-01-02 15:04 -07:00")
}

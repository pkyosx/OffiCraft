package main

// A password join lets the browser learn whether the password it tried is
// right without sending finish (Owner ruling: keep the protocol, add a
// notice). An attempt that never completes is therefore the only trace a
// guesser leaves. Every start that answers a join_id is counted at once, and
// only a finish that proves the password takes it back, so the count needs no
// later request to happen (an attacker can simply stop). The same two
// constraints as auth_alert.go hold: the caller's path is a mutex and a few
// counters, delivery runs on a goroutine, and at most one message per
// authAlertInterval goes out, carrying everything counted since the last one.

import (
	"strconv"
	"time"

	"ocserverd/txguard"
)

type joinAlertRule struct {
	threshold int
	window    time.Duration
}

// A mistyped password or a page closed midway is one or two attempts; five
// within a quarter of an hour is not that. The day-long rule catches guessing
// paced to stay under the first (4 every 15 minutes is ~380 a day).
var joinAlertRules = [...]joinAlertRule{
	{threshold: 5, window: 15 * time.Minute},
	{threshold: 20, window: 24 * time.Hour},
}

// One counter per minute over the longest window: memory stays fixed however
// fast joins are started (about 17 KiB).
const joinAlertSlots = 24 * 60

type joinAlertState struct {
	mu     txguard.Mutex
	counts [joinAlertSlots]int32
	minute [joinAlertSlots]int64
	// epoch changes whenever an alert reports what was counted, so a finish
	// for a join counted before it takes nothing back.
	epoch   uint64
	pending int
	// firstMin, lastMin: the minutes of the first and last join still counted
	// in pending, for the message to say when they happened.
	firstMin, lastMin int64
	lastAt            time.Time
	// owed: a rule was reached while an alert was held back. It is judged again
	// when the interval ends rather than sent with a later join, which could be
	// the Owner's own and would read as being about that join.
	owed      bool
	stopTimer func() // nil when no timer is armed
	closed    bool

	// Test seams; production leaves all three nil.
	now     func() time.Time
	deliver func(joinAlertReport)
	after   func(time.Duration, func()) (stop func())
}

type joinAlertHit struct {
	rule  joinAlertRule
	count int
}

type joinAlertReport struct {
	hit joinAlertHit
	// total: every unfinished join since the previous alert (or the start).
	total         int
	afterPrevious bool
	// first, last: minutes (Unix time / 60) of the first and last join in total.
	first, last int64
}

// joinAlertMark is what a join session remembers about its own count.
type joinAlertMark struct {
	set    bool
	epoch  uint64
	minute int64
}

func (a *joinAlertState) clock() time.Time {
	if a.now != nil {
		return a.now()
	}
	return time.Now()
}

func (a *joinAlertState) holding(now time.Time) bool {
	return !a.lastAt.IsZero() && now.Sub(a.lastAt) < authAlertInterval
}

// reportLocked empties the count into a report; the caller dispatches it after
// unlocking.
func (a *joinAlertState) reportLocked(hit joinAlertHit, now time.Time) joinAlertReport {
	r := joinAlertReport{hit: hit, total: a.pending, afterPrevious: !a.lastAt.IsZero(), first: a.firstMin, last: a.lastMin}
	a.counts = [joinAlertSlots]int32{}
	a.epoch++
	a.pending = 0
	a.owed = false
	a.lastAt = now
	return r
}

// armOwedTimerLocked fires once at the end of the held-back interval; there is
// no timer while nothing is owed, so an attack that stops leaves none running.
func (s *apiServer) armOwedTimerLocked(now time.Time) {
	a := &s.joinAlert
	if a.stopTimer != nil || a.closed {
		return
	}
	wait := a.lastAt.Add(authAlertInterval).Sub(now)
	if a.after != nil {
		a.stopTimer = a.after(wait, s.sendOwedJoinAlert)
		return
	}
	t := time.AfterFunc(wait, s.sendOwedJoinAlert)
	a.stopTimer = func() { t.Stop() }
}

func (s *apiServer) sendOwedJoinAlert() {
	a := &s.joinAlert
	a.mu.Lock()
	a.stopTimer = nil
	now := a.clock()
	if !a.owed || a.closed {
		a.mu.Unlock()
		return
	}
	// A join sent the alert just before this fired, and something is owed again
	// in the interval that alert started.
	if a.holding(now) {
		s.armOwedTimerLocked(now)
		a.mu.Unlock()
		return
	}
	hit := a.owedHitLocked(now.Unix() / 60)
	if hit == nil {
		a.mu.Unlock()
		return
	}
	report := a.reportLocked(*hit, now)
	a.mu.Unlock()
	surviveLockInTx("unfinished-join alert", func() { s.dispatchJoinAlert(report) })
}

// stopJoinAlertTimer runs at shutdown; what is owed then is lost with the rest
// of the count.
func (s *apiServer) stopJoinAlertTimer() {
	a := &s.joinAlert
	a.mu.Lock()
	defer a.mu.Unlock()
	a.closed = true
	if a.stopTimer != nil {
		a.stopTimer()
		a.stopTimer = nil
	}
}

// countIn counts the window that ends at minute end. Joins after end are left
// out, except when end is the current minute: a join recorded later than now
// was counted before the wall clock was set back, and is still recent.
func (a *joinAlertState) countIn(window time.Duration, end, nowMin int64) int {
	span := int64(window / time.Minute)
	n := 0
	for i := range a.counts {
		if a.counts[i] > 0 && end-a.minute[i] < span && (a.minute[i] <= end || end == nowMin) {
			n += int(a.counts[i])
		}
	}
	return n
}

// owedHitLocked judges the joins still unfinished now against a window ending
// at each minute of the held-back interval, then at the current minute, and
// takes the first that reaches a rule. Every minute a rule was reached in while
// held back is among them, and completions since can only lower a count, so
// nothing reached then is dropped unless completions brought it back under.
// Minutes after the interval need no look: a join then was judged as it came.
func (a *joinAlertState) owedHitLocked(nowMin int64) *joinAlertHit {
	last := a.lastAt.Add(authAlertInterval).Unix() / 60
	for m := a.lastAt.Unix() / 60; m <= last; m++ {
		if hit := a.ruleHit(m, nowMin); hit != nil {
			return hit
		}
	}
	if hit := a.ruleHit(nowMin, nowMin); hit != nil {
		return hit
	}
	a.owed = false
	return nil
}

func (a *joinAlertState) ruleHit(end, nowMin int64) *joinAlertHit {
	for _, r := range joinAlertRules {
		if n := a.countIn(r.window, end, nowMin); n >= r.threshold {
			return &joinAlertHit{rule: r, count: n}
		}
	}
	return nil
}

// countUnfinishedJoin is called when a start has answered a join_id.
func (s *apiServer) countUnfinishedJoin() joinAlertMark {
	a := &s.joinAlert
	a.mu.Lock()
	now := a.clock()
	nowMin := now.Unix() / 60
	slot := nowMin % joinAlertSlots
	if a.minute[slot] != nowMin {
		a.minute[slot], a.counts[slot] = nowMin, 0
	}
	a.counts[slot]++
	if a.pending == 0 {
		a.firstMin, a.lastMin = nowMin, nowMin
	} else {
		a.firstMin, a.lastMin = min(a.firstMin, nowMin), max(a.lastMin, nowMin)
	}
	a.pending++
	mark := joinAlertMark{set: true, epoch: a.epoch, minute: nowMin}

	if a.holding(now) {
		if !a.owed && a.ruleHit(nowMin, nowMin) != nil {
			a.owed = true
			s.armOwedTimerLocked(now)
		}
		a.mu.Unlock()
		return mark
	}
	var hit *joinAlertHit
	if a.owed {
		hit = a.owedHitLocked(nowMin)
	} else {
		hit = a.ruleHit(nowMin, nowMin)
	}
	if hit == nil {
		a.mu.Unlock()
		return mark
	}
	report := a.reportLocked(*hit, now)
	a.mu.Unlock()

	go surviveLockInTx("unfinished-join alert", func() { s.dispatchJoinAlert(report) })
	return mark
}

// uncountUnfinishedJoin takes back the count of a join whose finish proved
// the password. Nothing when it was already reported.
func (s *apiServer) uncountUnfinishedJoin(m joinAlertMark) {
	if !m.set {
		return
	}
	a := &s.joinAlert
	a.mu.Lock()
	defer a.mu.Unlock()
	slot := m.minute % joinAlertSlots
	if m.epoch != a.epoch || a.minute[slot] != m.minute || a.counts[slot] == 0 {
		return
	}
	a.counts[slot]--
	a.pending--
	if a.pending == 0 || a.counts[slot] > 0 || (m.minute != a.firstMin && m.minute != a.lastMin) {
		return
	}
	// Counts reset at each alert, so the joins left in pending are the ones in
	// slots plus any whose slot a later minute reused a day on. Those are older
	// than every slot: the newest is in a slot, and so is the oldest when the one
	// taken back (itself in a slot) was the first.
	lo, hi, found := int64(0), int64(0), false
	for i := range a.counts {
		if a.counts[i] > 0 {
			if !found || a.minute[i] < lo {
				lo = a.minute[i]
			}
			if !found || a.minute[i] > hi {
				hi = a.minute[i]
			}
			found = true
		}
	}
	if !found {
		return
	}
	if m.minute == a.firstMin {
		a.firstMin = lo
	}
	if m.minute == a.lastMin {
		a.lastMin = hi
	}
}

func (s *apiServer) dispatchJoinAlert(r joinAlertReport) {
	if s.joinAlert.deliver != nil {
		s.joinAlert.deliver(r)
		return
	}
	recipient, err := s.resolveChatRecipient(seedMiraID)
	if err != nil {
		outsourceLog("join-alert: no assistant to warn (%s): %v — the owner will NOT be told about %d "+
			"unfinished password join(s)", seedMiraID, err, r.total)
		return
	}
	s.settingsMu.RLock()
	twoStep := s.totpSecret != ""
	s.settingsMu.RUnlock()
	msg := ChatMessage{
		ID:        "c-" + newHexID(12),
		Sender:    wireSystemSender,
		Recipient: recipient,
		Body:      unfinishedJoinAlertBody(r, twoStep),
		TS:        nowSecs(),
		Meta: map[string]any{
			"auth_alert": map[string]any{
				"kind":     "password_join_unfinished",
				"attempts": r.total,
			},
		},
	}
	if err := s.dal.PutChat(msg); err != nil {
		outsourceLog("join-alert: durable message to %s failed (the owner will NOT be told about %d "+
			"unfinished password join(s)): %v", recipient, r.total, err)
		return
	}
	s.hub.Publish("chat", "patch", "chat", wireOwnerID+"::"+msg.ID,
		map[string]any{"id": msg.ID, "from": msg.Sender, "to": msg.Recipient},
		audienceMembers(msg.Sender, msg.Recipient), triggerServer)
}

func joinAlertWindowText(d time.Duration) string {
	if d >= time.Hour {
		return strconv.Itoa(int(d.Hours())) + " hours"
	}
	return strconv.Itoa(int(d.Minutes())) + " minutes"
}

func timesText(n int) string {
	if n == 1 {
		return "1 time"
	}
	return strconv.Itoa(n) + " times"
}

func unfinishedJoinAlertBody(r joinAlertReport, twoStep bool) string {
	since := "since the server started"
	if r.afterPrevious {
		since = "since the previous alert of this kind"
	}
	rules := ""
	for i, rule := range joinAlertRules {
		if i > 0 {
			rules += " or "
		}
		rules += strconv.Itoa(rule.threshold) + " within " + joinAlertWindowText(rule.window)
	}
	b := "🔴 Join-page alert: someone started joining this server's console by password from a browser that has not joined " +
		"the encrypted channel, and did not complete it — " + timesText(r.hit.count) + " within " +
		joinAlertWindowText(r.hit.rule.window) + ". This alert is sent at " + rules + "; it counts " +
		timesText(r.total) + " in all " + since + ", the first started at " + joinAlertMinuteText(r.first) +
		" and the last at " + joinAlertMinuteText(r.last) + " (UTC, to the minute).\n\n" +
		"On the join page the browser itself finds out whether the password it tried is right, without completing the join, " +
		"so repeated unfinished joins can be someone guessing the password. It can also be the owner mistyping the password " +
		"or closing the page midway; the two look the same, so ask first and do not jump to a conclusion.\n\n"
	if twoStep {
		b += "Completing a join also needs the two-factor code, so a correct guess alone does not let anyone in.\n\n" +
			"Please remind the owner: confirm whether these attempts were theirs, and if they were not, change the password " +
			"(avatar menu › Account security › Change password)."
	} else {
		b += "This server has no two-factor authentication, so a correct guess would let them in.\n\n" +
			"Please remind the owner: confirm whether these attempts were theirs, and if they were not, change the password " +
			"(avatar menu › Account security › Change password) and turn on two-factor authentication " +
			"(avatar menu › Account security › Two-factor authentication)."
	}
	interval := strconv.Itoa(int(authAlertInterval.Minutes())) + " minutes"
	return b + " This alert appears at most once every " + interval + ". Unfinished joins in between are added to the " +
		"next one. When the " + interval + " are up, it is sent if those of them still unfinished reached either threshold " +
		"at any point in between (joins completed since no longer count); otherwise it is sent with the first unfinished " +
		"join that brings the joins not yet reported to either threshold."
}

func joinAlertMinuteText(minute int64) string {
	return time.Unix(minute*60, 0).UTC().Format("2006-01-02 15:04")
}

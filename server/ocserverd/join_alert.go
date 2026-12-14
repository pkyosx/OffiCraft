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
	lastAt  time.Time
	// owed: a rule reached while an alert was held back; the next unfinished
	// join after the interval sends it even if the window has since moved on.
	owed *joinAlertHit

	// Test seams; production leaves both nil.
	now     func() time.Time
	deliver func(joinAlertReport)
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

func (a *joinAlertState) countIn(window time.Duration, nowMin int64) int {
	span := int64(window / time.Minute)
	n := 0
	for i := range a.counts {
		if a.counts[i] > 0 && nowMin-a.minute[i] < span {
			n += int(a.counts[i])
		}
	}
	return n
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
	a.pending++
	mark := joinAlertMark{set: true, epoch: a.epoch, minute: nowMin}

	var hit *joinAlertHit
	for _, r := range joinAlertRules {
		if n := a.countIn(r.window, nowMin); n >= r.threshold {
			hit = &joinAlertHit{rule: r, count: n}
			break
		}
	}
	if !a.lastAt.IsZero() && now.Sub(a.lastAt) < authAlertInterval {
		if hit != nil {
			a.owed = hit
		}
		a.mu.Unlock()
		return mark
	}
	if hit == nil {
		hit = a.owed
	}
	if hit == nil {
		a.mu.Unlock()
		return mark
	}
	report := joinAlertReport{hit: *hit, total: a.pending, afterPrevious: !a.lastAt.IsZero()}
	a.counts = [joinAlertSlots]int32{}
	a.epoch++
	a.pending = 0
	a.owed = nil
	a.lastAt = now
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
		timesText(r.total) + " in all " + since + ".\n\n" +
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
	return b + " This alert appears at most once every " + strconv.Itoa(int(authAlertInterval.Minutes())) +
		" minutes; unfinished joins in between are added to the next one, which is sent with the first unfinished join after " +
		"that once the joins not yet reported have reached either threshold."
}

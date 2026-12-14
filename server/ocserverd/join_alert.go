package main

// A password join lets the browser learn whether the password it tried is
// right without sending finish (Owner ruling: keep the protocol, add a
// notice). An attempt that never completes is therefore the only trace a
// guesser leaves, so enough of them in a short time tell the assistant, the
// same way and under the same two constraints as auth_alert.go: the caller's
// path is a mutex and a slice, delivery runs on a goroutine, and one message
// per authAlertInterval carries the folded count.

import (
	"strconv"
	"time"
)

const (
	// A mistyped password or a page closed midway is one or two attempts; five
	// within a quarter of an hour is not that. A guesser held to the join pool
	// and the 2-minute session life reaches it within a few minutes.
	joinAlertThreshold = 5
	joinAlertWindow    = 15 * time.Minute
)

// noteUnfinishedJoins records n attempts that ended without a successful
// finish: a session that expired unused, or a finish that took its session
// and failed.
func (s *apiServer) noteUnfinishedJoins(n int, now time.Time) {
	if n <= 0 {
		return
	}
	s.joinAlertMu.Lock()
	kept := s.joinAlertSeen[:0]
	for _, at := range s.joinAlertSeen {
		if now.Sub(at) < joinAlertWindow {
			kept = append(kept, at)
		}
	}
	for range n {
		kept = append(kept, now)
	}
	s.joinAlertSeen = kept
	if len(kept) < joinAlertThreshold ||
		(!s.joinAlertLastAt.IsZero() && now.Sub(s.joinAlertLastAt) < authAlertInterval) {
		s.joinAlertMu.Unlock()
		return
	}
	count := len(kept)
	s.joinAlertSeen = nil
	s.joinAlertLastAt = now
	s.joinAlertMu.Unlock()

	go surviveLockInTx("unfinished-join alert", func() { s.dispatchJoinAlert(count) })
}

// dispatchJoinAlert exists so a test can observe delivery. Production never
// sets the field.
func (s *apiServer) dispatchJoinAlert(count int) {
	if s.joinAlertDeliver != nil {
		s.joinAlertDeliver(count)
		return
	}
	recipient, err := s.resolveChatRecipient(seedMiraID)
	if err != nil {
		outsourceLog("join-alert: no assistant to warn (%s): %v — the owner will NOT be told about %d "+
			"unfinished password join(s)", seedMiraID, err, count)
		return
	}
	s.settingsMu.RLock()
	twoStep := s.totpSecret != ""
	s.settingsMu.RUnlock()
	msg := ChatMessage{
		ID:        "c-" + newHexID(12),
		Sender:    wireSystemSender,
		Recipient: recipient,
		Body:      unfinishedJoinAlertBody(count, twoStep),
		TS:        nowSecs(),
		Meta: map[string]any{
			"auth_alert": map[string]any{
				"kind":     "password_join_unfinished",
				"attempts": count,
			},
		},
	}
	if err := s.dal.PutChat(msg); err != nil {
		outsourceLog("join-alert: durable message to %s failed (the owner will NOT be told about %d "+
			"unfinished password join(s)): %v", recipient, count, err)
		return
	}
	s.hub.Publish("chat", "patch", "chat", wireOwnerID+"::"+msg.ID,
		map[string]any{"id": msg.ID, "from": msg.Sender, "to": msg.Recipient},
		audienceMembers(msg.Sender, msg.Recipient), triggerServer)
}

func unfinishedJoinAlertBody(count int, twoStep bool) string {
	minutes := strconv.Itoa(int(joinAlertWindow.Minutes()))
	b := "🔴 Join-page alert: someone started joining this server's console by password from a browser that has not joined " +
		"the encrypted channel, and did not complete it — " + strconv.Itoa(count) + " times within " + minutes + " minutes.\n\n" +
		"On the join page the browser itself finds out whether the password it tried is right, without completing the join, " +
		"so repeated unfinished joins can be someone guessing the password. It can also be the owner mistyping the password " +
		"or closing the page midway; the two look the same, so ask first and do not jump to a conclusion.\n\n"
	if twoStep {
		b += "Completing a join also needs the two-factor code, so a correct guess alone does not let anyone in.\n\n" +
			"Please remind the owner: confirm whether these attempts were theirs, and if they were not, change the password " +
			"(personal menu › Change password)."
	} else {
		b += "This server has no two-factor authentication, so a correct guess would let them in.\n\n" +
			"Please remind the owner: confirm whether these attempts were theirs, and if they were not, change the password " +
			"(personal menu › Change password) and turn on two-factor authentication (Account security)."
	}
	return b + " This alert appears at most once every " + strconv.Itoa(int(authAlertInterval.Minutes())) +
		" minutes; attempts in between are counted in the next one."
}

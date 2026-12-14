package main

import (
	"net/http"
	"testing"
	"time"
)

func joinAlertStack(t *testing.T) (enforceStack, chan int) {
	t.Helper()
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	setEnforceSwitch(t, st, true)
	st.api.credentialFailureFloor = time.Millisecond
	delivered := make(chan int, 8)
	st.api.joinAlertDeliver = func(count int) { delivered <- count }
	return st, delivered
}

// failedJoin runs a join whose finish is refused: the KE3 is forged.
func failedJoin(t *testing.T, st enforceStack) {
	t.Helper()
	_, spki := newJoinBrowserKey(t)
	r := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{ke3: func(b []byte) []byte { return make([]byte, len(b)) }})
	if r.stage != "finish" || r.status != http.StatusUnauthorized {
		t.Fatalf("forged join: want finish 401, got %s %d %s", r.stage, r.status, r.body)
	}
}

func noAlert(t *testing.T, delivered chan int, when string) {
	t.Helper()
	select {
	case n := <-delivered:
		t.Fatalf("%s: an alert went out (count %d)", when, n)
	case <-time.After(200 * time.Millisecond):
	}
}

func oneAlert(t *testing.T, delivered chan int, want int) {
	t.Helper()
	select {
	case n := <-delivered:
		if n != want {
			t.Fatalf("alert count: want %d, got %d", want, n)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("no alert after %d unfinished joins", want)
	}
	noAlert(t, delivered, "after the alert")
}

func TestUnfinishedPasswordJoinsTellTheAssistant(t *testing.T) {
	t.Run("below the threshold nothing is sent; reaching it sends one alert", func(t *testing.T) {
		st, delivered := joinAlertStack(t)
		for range joinAlertThreshold - 1 {
			failedJoin(t, st)
		}
		noAlert(t, delivered, "below the threshold")
		failedJoin(t, st)
		oneAlert(t, delivered, joinAlertThreshold)
	})

	t.Run("a join that completes is not counted", func(t *testing.T) {
		st, delivered := joinAlertStack(t)
		for range joinAlertThreshold - 1 {
			failedJoin(t, st)
		}
		_, spki := newJoinBrowserKey(t)
		if r := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{}); r.stage != "ok" {
			t.Fatalf("join: %s %d %s", r.stage, r.status, r.body)
		}
		noAlert(t, delivered, "after a completed join")
	})

	t.Run("a started join that is never finished counts once its session runs out", func(t *testing.T) {
		st, delivered := joinAlertStack(t)
		_, spki := newJoinBrowserKey(t)
		for range joinAlertThreshold {
			if code, body := joinStartGuess(t, st.srv.URL, spki); code != http.StatusOK {
				t.Fatalf("start: %d %s", code, body)
			}
		}
		noAlert(t, delivered, "while the sessions are still open")
		st.api.channelJoin.mu.Lock()
		for _, sess := range st.api.channelJoin.sessions {
			sess.expires = time.Now().Add(-time.Second)
		}
		st.api.channelJoin.mu.Unlock()
		if code, body := joinStartGuess(t, st.srv.URL, spki); code != http.StatusOK {
			t.Fatalf("the next start: %d %s", code, body)
		}
		oneAlert(t, delivered, joinAlertThreshold)
	})

	t.Run("after an alert the next one waits out the interval and carries what came in between", func(t *testing.T) {
		st, delivered := joinAlertStack(t)
		for range joinAlertThreshold {
			failedJoin(t, st)
		}
		oneAlert(t, delivered, joinAlertThreshold)
		for range joinAlertThreshold + 1 {
			failedJoin(t, st)
		}
		noAlert(t, delivered, "within the interval")
		st.api.joinAlertMu.Lock()
		st.api.joinAlertLastAt = time.Now().Add(-authAlertInterval - time.Second)
		st.api.joinAlertMu.Unlock()
		failedJoin(t, st)
		oneAlert(t, delivered, joinAlertThreshold+2)
	})
}

func TestUnfinishedJoinAlertBody(t *testing.T) {
	head := "🔴 Join-page alert: someone started joining this server's console by password from a browser that has not joined " +
		"the encrypted channel, and did not complete it — 7 times within 15 minutes.\n\n" +
		"On the join page the browser itself finds out whether the password it tried is right, without completing the join, " +
		"so repeated unfinished joins can be someone guessing the password. It can also be the owner mistyping the password " +
		"or closing the page midway; the two look the same, so ask first and do not jump to a conclusion.\n\n"
	tail := " This alert appears at most once every 15 minutes; attempts in between are counted in the next one."
	withTwoStep := head + "Completing a join also needs the two-factor code, so a correct guess alone does not let anyone in.\n\n" +
		"Please remind the owner: confirm whether these attempts were theirs, and if they were not, change the password " +
		"(personal menu › Change password)." + tail
	without := head + "This server has no two-factor authentication, so a correct guess would let them in.\n\n" +
		"Please remind the owner: confirm whether these attempts were theirs, and if they were not, change the password " +
		"(personal menu › Change password) and turn on two-factor authentication (Account security)." + tail
	if got := unfinishedJoinAlertBody(7, true); got != withTwoStep {
		t.Errorf("with two-factor:\n got %q\nwant %q", got, withTwoStep)
	}
	if got := unfinishedJoinAlertBody(7, false); got != without {
		t.Errorf("without two-factor:\n got %q\nwant %q", got, without)
	}
}

// The real delivery lands in the assistant's chat as a system message.
func TestUnfinishedJoinAlertReachesTheAssistant(t *testing.T) {
	st := passwordJoinStack(t)
	st.api.dispatchJoinAlert(5)
	msgs, err := st.dal.ListChatInvolving(seedMiraID, 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(msgs) != 1 || msgs[0].Sender != wireSystemSender || msgs[0].Recipient != seedMiraID ||
		msgs[0].Body != unfinishedJoinAlertBody(5, false) {
		t.Fatalf("assistant's chat: want one system message with the alert, got %+v", msgs)
	}
	meta, _ := msgs[0].Meta["auth_alert"].(map[string]any)
	if meta["kind"] != "password_join_unfinished" {
		t.Errorf("meta: %v", msgs[0].Meta)
	}
}

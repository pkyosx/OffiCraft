package main

import (
	"net/http"
	"sync"
	"testing"
	"time"
	"unsafe"
)

type joinAlertClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *joinAlertClock) get() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *joinAlertClock) advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

func joinAlertStack(t *testing.T) (enforceStack, chan joinAlertReport, *joinAlertClock) {
	t.Helper()
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	setEnforceSwitch(t, st, true)
	st.api.credentialFailureFloor = time.Millisecond
	delivered := make(chan joinAlertReport, 8)
	clock := &joinAlertClock{now: time.Date(2026, 12, 14, 9, 0, 30, 0, time.UTC)}
	st.api.joinAlert.now = clock.get
	st.api.joinAlert.deliver = func(r joinAlertReport) { delivered <- r }
	return st, delivered, clock
}

// guess starts a join and sends nothing after it, as a browser does whose
// password was wrong (or a guesser who stops).
func guess(t *testing.T, st enforceStack) {
	t.Helper()
	_, spki := newJoinBrowserKey(t)
	if code, body := joinStartGuess(t, st.srv.URL, spki); code != http.StatusOK {
		t.Fatalf("start: %d %s", code, body)
	}
}

func guesses(t *testing.T, st enforceStack, n int) {
	t.Helper()
	for range n {
		guess(t, st)
	}
}

// expireJoinSessions frees the session table (32 open at most) for a test that
// starts more joins than that.
func expireJoinSessions(st enforceStack) {
	st.api.channelJoin.mu.Lock()
	defer st.api.channelJoin.mu.Unlock()
	for _, sess := range st.api.channelJoin.sessions {
		sess.expires = time.Now().Add(-time.Second)
	}
}

func noAlert(t *testing.T, delivered chan joinAlertReport, when string) {
	t.Helper()
	select {
	case r := <-delivered:
		t.Fatalf("%s: an alert went out (%+v)", when, r)
	case <-time.After(200 * time.Millisecond):
	}
}

func oneAlert(t *testing.T, delivered chan joinAlertReport, want joinAlertReport) {
	t.Helper()
	select {
	case got := <-delivered:
		if got != want {
			t.Fatalf("alert:\n got %+v\nwant %+v", got, want)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("no alert; want %+v", want)
	}
	noAlert(t, delivered, "after the alert")
}

var (
	quarterHour = joinAlertRules[0]
	wholeDay    = joinAlertRules[1]
)

func TestUnfinishedPasswordJoinsTellTheAssistant(t *testing.T) {
	t.Run("starts with nothing after them reach the threshold and alert at once", func(t *testing.T) {
		st, delivered, _ := joinAlertStack(t)
		guesses(t, st, quarterHour.threshold-1)
		noAlert(t, delivered, "below the threshold")
		guess(t, st)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5})
	})

	t.Run("a refused finish leaves the start counted", func(t *testing.T) {
		st, delivered, _ := joinAlertStack(t)
		guesses(t, st, quarterHour.threshold-1)
		_, spki := newJoinBrowserKey(t)
		r := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{ke3: func(b []byte) []byte { return make([]byte, len(b)) }})
		if r.stage != "finish" || r.status != http.StatusUnauthorized {
			t.Fatalf("forged join: want finish 401, got %s %d %s", r.stage, r.status, r.body)
		}
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5})
	})

	t.Run("a join that completes is taken back, and replaying its finish takes nothing more", func(t *testing.T) {
		st, delivered, _ := joinAlertStack(t)
		guesses(t, st, 3)
		_, spki := newJoinBrowserKey(t)
		ok := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{})
		if ok.stage != "ok" {
			t.Fatalf("join: %s %d %s", ok.stage, ok.status, ok.body)
		}
		if code, body := postDirectJSON(t, st.srv.URL, "/api/channel/join/finish", "", ok.finish); code != http.StatusUnauthorized {
			t.Fatalf("replayed finish: want 401, got %d %s", code, body)
		}
		guess(t, st)
		noAlert(t, delivered, "three guesses, a completed join, a replay and one more guess")
		guess(t, st)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5})
	})

	t.Run("a join completing after an alert reported it takes back nothing counted since", func(t *testing.T) {
		st, delivered, clock := joinAlertStack(t)
		guesses(t, st, quarterHour.threshold-1)
		_, spki := newJoinBrowserKey(t)
		ok := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{ke3: func(b []byte) []byte {
			guess(t, st)
			return b
		}})
		if ok.stage != "ok" {
			t.Fatalf("join: %s %d %s", ok.stage, ok.status, ok.body)
		}
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5})
		clock.advance(16 * time.Minute)
		guesses(t, st, quarterHour.threshold)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 6, afterPrevious: true})
	})

	t.Run("a finish after its join ran out takes nothing back", func(t *testing.T) {
		st, delivered, _ := joinAlertStack(t)
		guesses(t, st, 3)
		_, spki := newJoinBrowserKey(t)
		late := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{ke3: func(b []byte) []byte {
			expireJoinSessions(st)
			return b
		}})
		if late.stage != "finish" || late.status != http.StatusUnauthorized {
			t.Fatalf("expired join: want finish 401, got %s %d %s", late.stage, late.status, late.body)
		}
		guess(t, st)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5})
	})

	t.Run("a held-back alert carries what came in between to the next one", func(t *testing.T) {
		st, delivered, clock := joinAlertStack(t)
		guesses(t, st, quarterHour.threshold)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5})
		clock.advance(time.Minute)
		for range 4 {
			guesses(t, st, 25)
			expireJoinSessions(st)
		}
		noAlert(t, delivered, "within the interval")
		clock.advance(15 * time.Minute)
		guess(t, st)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{wholeDay, 101}, total: 101, afterPrevious: true})
	})

	t.Run("a burst held back and out of its window by the next join is still sent", func(t *testing.T) {
		st, delivered, clock := joinAlertStack(t)
		guesses(t, st, quarterHour.threshold)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5})
		clock.advance(time.Minute)
		guesses(t, st, 6)
		clock.advance(15*time.Minute + time.Second)
		guess(t, st)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 6}, total: 7, afterPrevious: true})
	})

	t.Run("after the interval, joins below both thresholds are carried, not sent", func(t *testing.T) {
		st, delivered, clock := joinAlertStack(t)
		guesses(t, st, quarterHour.threshold)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5})
		clock.advance(16 * time.Minute)
		guesses(t, st, quarterHour.threshold-1)
		noAlert(t, delivered, "four after the interval")
		guess(t, st)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, afterPrevious: true})
	})

	t.Run("guessing paced under the quarter-hour rule reaches the day rule", func(t *testing.T) {
		st, delivered, clock := joinAlertStack(t)
		for range wholeDay.threshold - 1 {
			guess(t, st)
			expireJoinSessions(st)
			clock.advance(4 * time.Minute)
		}
		noAlert(t, delivered, "19 joins four minutes apart")
		guess(t, st)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{wholeDay, 20}, total: 20})
	})

	t.Run("joins older than a day no longer count toward it", func(t *testing.T) {
		st, delivered, clock := joinAlertStack(t)
		for range wholeDay.threshold - 1 {
			guess(t, st)
			expireJoinSessions(st)
			clock.advance(4 * time.Minute)
		}
		clock.advance(24 * time.Hour)
		guess(t, st)
		noAlert(t, delivered, "one join a day after 19")
	})
}

// A right password with a wrong code is told by the sign-in alert, which says
// the password is out; the same attempt is not also an unfinished join.
func TestAWrongCodeJoinRaisesOnlyTheSignInAlert(t *testing.T) {
	st, delivered, _ := joinAlertStack(t)
	apiTestArmMFA(t, st.api, st.dal)
	signIn := make(chan int, 4)
	st.api.authAlertDeliver = func(n int) { signIn <- n }
	_, spki := newJoinBrowserKey(t)
	if r := browserJoin(t, st.srv.URL, joinTestPassword, "000000", spki, relay{}); r.stage != "finish" || r.status != http.StatusUnauthorized {
		t.Fatalf("wrong code: want finish 401, got %s %d %s", r.stage, r.status, r.body)
	}
	select {
	case <-signIn:
	case <-time.After(2 * time.Second):
		t.Fatal("no sign-in alert after the right password and a wrong code")
	}
	guesses(t, st, quarterHour.threshold-1)
	noAlert(t, delivered, "a wrong-code join and four guesses")
	guess(t, st)
	oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5})
}

func TestUnfinishedJoinCountUsesFixedMemory(t *testing.T) {
	if size := unsafe.Sizeof(joinAlertState{}); size > 20<<10 {
		t.Fatalf("joinAlertState is %d bytes; want a fixed size under 20 KiB", size)
	}
	// A slot is reused a day later; what it held then must not count now.
	s := &apiServer{}
	at := time.Date(2026, 12, 14, 9, 0, 0, 0, time.UTC)
	s.joinAlert.now = func() time.Time { return at }
	s.joinAlert.deliver = func(joinAlertReport) {}
	for range 3 {
		s.countUnfinishedJoin()
	}
	at = at.Add(24 * time.Hour)
	s.countUnfinishedJoin()
	if n := s.joinAlert.countIn(wholeDay.window, at.Unix()/60); n != 1 {
		t.Fatalf("a day later: want 1 counted, got %d", n)
	}
}

func TestUnfinishedJoinAlertBody(t *testing.T) {
	head := func(first string) string {
		return "🔴 Join-page alert: someone started joining this server's console by password from a browser that has not joined " +
			"the encrypted channel, and did not complete it — " + first + "\n\n" +
			"On the join page the browser itself finds out whether the password it tried is right, without completing the join, " +
			"so repeated unfinished joins can be someone guessing the password. It can also be the owner mistyping the password " +
			"or closing the page midway; the two look the same, so ask first and do not jump to a conclusion.\n\n"
	}
	tail := " This alert appears at most once every 15 minutes; unfinished joins in between are added to the next one, " +
		"which is sent with the first unfinished join after that once the joins not yet reported have reached either threshold."
	withTwoStep := "Completing a join also needs the two-factor code, so a correct guess alone does not let anyone in.\n\n" +
		"Please remind the owner: confirm whether these attempts were theirs, and if they were not, change the password " +
		"(avatar menu › Account security › Change password)." + tail
	without := "This server has no two-factor authentication, so a correct guess would let them in.\n\n" +
		"Please remind the owner: confirm whether these attempts were theirs, and if they were not, change the password " +
		"(avatar menu › Account security › Change password) and turn on two-factor authentication " +
		"(avatar menu › Account security › Two-factor authentication)." + tail
	quarter := head("7 times within 15 minutes. This alert is sent at 5 within 15 minutes or 20 within 24 hours; " +
		"it counts 7 times in all since the server started.")
	day := head("23 times within 24 hours. This alert is sent at 5 within 15 minutes or 20 within 24 hours; " +
		"it counts 40 times in all since the previous alert of this kind.")
	for _, tc := range []struct {
		r       joinAlertReport
		twoStep bool
		want    string
	}{
		{joinAlertReport{hit: joinAlertHit{quarterHour, 7}, total: 7}, true, quarter + withTwoStep},
		{joinAlertReport{hit: joinAlertHit{quarterHour, 7}, total: 7}, false, quarter + without},
		{joinAlertReport{hit: joinAlertHit{wholeDay, 23}, total: 40, afterPrevious: true}, true, day + withTwoStep},
		{joinAlertReport{hit: joinAlertHit{wholeDay, 23}, total: 40, afterPrevious: true}, false, day + without},
	} {
		if got := unfinishedJoinAlertBody(tc.r, tc.twoStep); got != tc.want {
			t.Errorf("%+v two-step=%v:\n got %q\nwant %q", tc.r, tc.twoStep, got, tc.want)
		}
	}
}

// The real delivery lands in the assistant's chat as a system message.
func TestUnfinishedJoinAlertReachesTheAssistant(t *testing.T) {
	st := passwordJoinStack(t)
	r := joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5}
	st.api.dispatchJoinAlert(r)
	msgs, err := st.dal.ListChatInvolving(seedMiraID, 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(msgs) != 1 || msgs[0].Sender != wireSystemSender || msgs[0].Recipient != seedMiraID ||
		msgs[0].Body != unfinishedJoinAlertBody(r, false) {
		t.Fatalf("assistant's chat: want one system message with the alert, got %+v", msgs)
	}
	meta, _ := msgs[0].Meta["auth_alert"].(map[string]any)
	if meta["kind"] != "password_join_unfinished" {
		t.Errorf("meta: %v", msgs[0].Meta)
	}
}

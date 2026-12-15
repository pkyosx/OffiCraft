package main

import (
	"net/http"
	"sync"
	"testing"
	"time"
	"unsafe"
)

// joinAlertClock is the alert's clock and its timers: advance fires the timers
// that come due, as time would.
type joinAlertClock struct {
	mu     sync.Mutex
	now    time.Time
	start  time.Time
	timers []*joinAlertTimer
}

type joinAlertTimer struct {
	due     time.Time
	fire    func()
	stopped bool
}

func (c *joinAlertClock) get() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *joinAlertClock) after(d time.Duration, fire func()) func() {
	c.mu.Lock()
	defer c.mu.Unlock()
	tm := &joinAlertTimer{due: c.now.Add(d), fire: fire}
	c.timers = append(c.timers, tm)
	return func() {
		c.mu.Lock()
		tm.stopped = true
		c.mu.Unlock()
	}
}

func (c *joinAlertClock) advance(d time.Duration) {
	c.advanceOnly(d)
	c.fireDue()
}

// advanceOnly moves the time without firing what comes due: a join that
// arrives in the instant before the timer runs.
func (c *joinAlertClock) advanceOnly(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

func (c *joinAlertClock) fireDue() {
	c.mu.Lock()
	var due []func()
	kept := c.timers[:0]
	for _, tm := range c.timers {
		switch {
		case tm.stopped:
		case !tm.due.After(c.now):
			due = append(due, tm.fire)
		default:
			kept = append(kept, tm)
		}
	}
	c.timers = kept
	c.mu.Unlock()
	for _, fire := range due {
		fire()
	}
}

func (c *joinAlertClock) armed() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	n := 0
	for _, tm := range c.timers {
		if !tm.stopped {
			n++
		}
	}
	return n
}

// minute is the report's minute for a time d after the test's start.
func (c *joinAlertClock) minute(d time.Duration) int64 {
	return c.start.Add(d).Unix() / 60
}

func joinAlertStack(t *testing.T) (enforceStack, chan joinAlertReport, *joinAlertClock) {
	t.Helper()
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	setEnforceSwitch(t, st, true)
	st.api.credentialFailureFloor = time.Millisecond
	delivered := make(chan joinAlertReport, 8)
	start := time.Date(2026, 12, 14, 9, 0, 30, 0, time.UTC)
	clock := &joinAlertClock{now: start, start: start}
	st.api.joinAlert.now = clock.get
	st.api.joinAlert.after = clock.after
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
		st, delivered, clock := joinAlertStack(t)
		guesses(t, st, quarterHour.threshold-1)
		noAlert(t, delivered, "below the threshold")
		guess(t, st)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, first: clock.minute(0), last: clock.minute(0)})
	})

	for _, forged := range []struct {
		name string
		ke3  func([]byte) []byte
	}{
		// What a guesser sends: the right length, so it decodes, and a MAC that
		// does not verify.
		{"a wrong MAC", func(b []byte) []byte {
			c := append([]byte(nil), b...)
			c[0] ^= 1
			return c
		}},
		// opaque refuses an all-zero MAC while decoding, before any MAC check.
		{"one that does not decode", func(b []byte) []byte { return make([]byte, len(b)) }},
	} {
		t.Run("a finish refused for "+forged.name+" leaves the start counted", func(t *testing.T) {
			st, delivered, clock := joinAlertStack(t)
			guesses(t, st, 3)
			_, spki := newJoinBrowserKey(t)
			r := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{ke3: forged.ke3})
			if r.stage != "finish" || r.status != http.StatusUnauthorized {
				t.Fatalf("forged join: want finish 401, got %s %d %s", r.stage, r.status, r.body)
			}
			noAlert(t, delivered, "three guesses and a join refused at its finish")
			guess(t, st)
			oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, first: clock.minute(0), last: clock.minute(0)})
		})
	}

	t.Run("a join that completes is taken back, and replaying its finish takes nothing more", func(t *testing.T) {
		st, delivered, clock := joinAlertStack(t)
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
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, first: clock.minute(0), last: clock.minute(0)})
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
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, first: clock.minute(0), last: clock.minute(0)})
		clock.advance(16 * time.Minute)
		guesses(t, st, quarterHour.threshold)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 6, afterPrevious: true,
			first: clock.minute(0), last: clock.minute(16 * time.Minute)})
	})

	t.Run("a finish after its join ran out takes nothing back", func(t *testing.T) {
		st, delivered, clock := joinAlertStack(t)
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
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, first: clock.minute(0), last: clock.minute(0)})
	})

	t.Run("a burst held back is sent when the interval ends, with no join after it", func(t *testing.T) {
		st, delivered, clock := joinAlertStack(t)
		guesses(t, st, quarterHour.threshold)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, first: clock.minute(0), last: clock.minute(0)})
		clock.advance(time.Minute)
		for range 4 {
			guesses(t, st, 25)
			expireJoinSessions(st)
		}
		noAlert(t, delivered, "within the interval")
		if n := clock.armed(); n != 1 {
			t.Fatalf("100 joins held back: want 1 timer armed, got %d", n)
		}
		clock.advance(14*time.Minute - time.Second)
		noAlert(t, delivered, "a second before the interval ends")
		clock.advance(time.Second)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 100}, total: 100, afterPrevious: true,
			first: clock.minute(time.Minute), last: clock.minute(time.Minute)})
	})

	t.Run("a timer running late still sends what was owed, and only once", func(t *testing.T) {
		st, delivered, clock := joinAlertStack(t)
		guesses(t, st, quarterHour.threshold)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, first: clock.minute(0), last: clock.minute(0)})
		clock.advance(time.Minute)
		guesses(t, st, 6)
		clock.advance(48 * time.Hour)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 6}, total: 6, afterPrevious: true,
			first: clock.minute(time.Minute), last: clock.minute(time.Minute)})
		clock.advance(16 * time.Minute)
		guess(t, st)
		noAlert(t, delivered, "one join after the owed alert went out")
	})

	t.Run("a join just before the timer sends what is owed, and the timer waits out the next interval", func(t *testing.T) {
		st, delivered, clock := joinAlertStack(t)
		guesses(t, st, quarterHour.threshold)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, first: clock.minute(0), last: clock.minute(0)})
		clock.advance(time.Minute)
		guesses(t, st, 6)
		clock.advanceOnly(15*time.Minute + time.Second)
		guess(t, st)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 6}, total: 7, afterPrevious: true,
			first: clock.minute(time.Minute), last: clock.minute(16 * time.Minute)})
		clock.advanceOnly(time.Minute)
		guesses(t, st, quarterHour.threshold)
		clock.fireDue()
		noAlert(t, delivered, "the first timer firing inside the next interval")
		clock.advance(14 * time.Minute)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, afterPrevious: true,
			first: clock.minute(17 * time.Minute), last: clock.minute(17 * time.Minute)})
		if n := clock.armed(); n != 0 {
			t.Fatalf("%d timer(s) still armed with nothing owed", n)
		}
	})

	t.Run("a completed join at either end is left out of the times", func(t *testing.T) {
		st, delivered, clock := joinAlertStack(t)
		guesses(t, st, quarterHour.threshold)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, first: clock.minute(0), last: clock.minute(0)})
		clock.advance(time.Minute)
		_, first := newJoinBrowserKey(t)
		ok := browserJoin(t, st.srv.URL, joinTestPassword, "", first, relay{ke3: func(b []byte) []byte {
			clock.advance(time.Minute)
			guesses(t, st, quarterHour.threshold)
			clock.advance(time.Minute)
			_, last := newJoinBrowserKey(t)
			if r := browserJoin(t, st.srv.URL, joinTestPassword, "", last, relay{}); r.stage != "ok" {
				t.Errorf("last join: %s %d %s", r.stage, r.status, r.body)
			}
			return b
		}})
		if ok.stage != "ok" {
			t.Fatalf("first join: %s %d %s", ok.stage, ok.status, ok.body)
		}
		clock.advance(12 * time.Minute)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, afterPrevious: true,
			first: clock.minute(2 * time.Minute), last: clock.minute(2 * time.Minute)})
	})

	t.Run("after the interval, joins below both thresholds are carried, not sent", func(t *testing.T) {
		st, delivered, clock := joinAlertStack(t)
		guesses(t, st, quarterHour.threshold)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, first: clock.minute(0), last: clock.minute(0)})
		clock.advance(16 * time.Minute)
		guesses(t, st, quarterHour.threshold-1)
		noAlert(t, delivered, "four after the interval")
		guess(t, st)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, afterPrevious: true,
			first: clock.minute(16 * time.Minute), last: clock.minute(16 * time.Minute)})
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
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{wholeDay, 20}, total: 20,
			first: clock.minute(0), last: clock.minute(76 * time.Minute)})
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

	t.Run("shutting down stops the timer and arms no other", func(t *testing.T) {
		st, delivered, clock := joinAlertStack(t)
		guesses(t, st, quarterHour.threshold)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, first: clock.minute(0), last: clock.minute(0)})
		clock.advance(time.Minute)
		guesses(t, st, quarterHour.threshold)
		if n := clock.armed(); n != 1 {
			t.Fatalf("held back: want 1 timer armed, got %d", n)
		}
		st.api.beginSignalShutdown()
		if n := clock.armed(); n != 0 {
			t.Fatalf("after shutdown: want no timer armed, got %d", n)
		}
		guesses(t, st, quarterHour.threshold)
		clock.advance(15 * time.Minute)
		if n := clock.armed(); n != 0 {
			t.Fatalf("joins after shutdown armed %d timer(s)", n)
		}
		noAlert(t, delivered, "after shutdown")
	})
}

// A right password with a wrong code is told by the sign-in alert, which says
// the password is out; the same attempt is not also an unfinished join.
func TestAWrongCodeJoinRaisesOnlyTheSignInAlert(t *testing.T) {
	st, delivered, clock := joinAlertStack(t)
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
	oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, first: clock.minute(0), last: clock.minute(0)})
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
	if n := s.joinAlert.countIn(wholeDay.window, at.Unix()/60, at.Unix()/60); n != 1 {
		t.Fatalf("a day later: want 1 counted, got %d", n)
	}
}

// Joins counted before the wall clock was set back are later than now, and
// still count toward the window that ends now.
func TestUnfinishedJoinsCountAcrossAClockSetBack(t *testing.T) {
	s := &apiServer{}
	at := time.Date(2026, 12, 14, 9, 5, 0, 0, time.UTC)
	delivered := make(chan joinAlertReport, 8)
	s.joinAlert.now = func() time.Time { return at }
	s.joinAlert.deliver = func(r joinAlertReport) { delivered <- r }
	for range 3 {
		s.countUnfinishedJoin()
	}
	later := at.Unix() / 60
	at = at.Add(-5 * time.Minute)
	s.countUnfinishedJoin()
	s.countUnfinishedJoin()
	oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, first: at.Unix() / 60, last: later})
}

func TestUnfinishedJoinAlertBody(t *testing.T) {
	head := func(first string) string {
		return "🔴 Join-page alert: someone started joining this server's console by password from a browser that has not joined " +
			"the encrypted channel, and did not complete it — " + first + "\n\n" +
			"On the join page the browser itself finds out whether the password it tried is right, without completing the join, " +
			"so repeated unfinished joins can be someone guessing the password. It can also be the owner mistyping the password " +
			"or closing the page midway; the two look the same, so ask first and do not jump to a conclusion.\n\n"
	}
	tail := " This alert appears at most once every 15 minutes. Unfinished joins in between are added to the next one. " +
		"When the 15 minutes are up, it is sent if those of them still unfinished reached either threshold at any point " +
		"in between (joins completed since no longer count); otherwise it is sent with the first unfinished join that " +
		"brings the joins not yet reported to either threshold."
	withTwoStep := "Completing a join also needs the two-factor code, so a correct guess alone does not let anyone in.\n\n" +
		"Please remind the owner: confirm whether these attempts were theirs, and if they were not, change the password " +
		"(avatar menu › Account security › Change password)." + tail
	without := "This server has no two-factor authentication, so a correct guess would let them in.\n\n" +
		"Please remind the owner: confirm whether these attempts were theirs, and if they were not, change the password " +
		"(avatar menu › Account security › Change password) and turn on two-factor authentication " +
		"(avatar menu › Account security › Two-factor authentication)." + tail
	quarter := head("7 times within 15 minutes. This alert is sent at 5 within 15 minutes or 20 within 24 hours; " +
		"it counts 7 times in all since the server started, the first started at 2026-12-14 09:01 and the last at " +
		"2026-12-14 09:01 (UTC, to the minute).")
	day := head("23 times within 24 hours. This alert is sent at 5 within 15 minutes or 20 within 24 hours; " +
		"it counts 40 times in all since the previous alert of this kind, the first started at 2026-12-13 23:58 and " +
		"the last at 2026-12-14 09:16 (UTC, to the minute).")
	at := func(hh, mm int, day int) int64 { return time.Date(2026, 12, day, hh, mm, 59, 0, time.UTC).Unix() / 60 }
	for _, tc := range []struct {
		r       joinAlertReport
		twoStep bool
		want    string
	}{
		{joinAlertReport{hit: joinAlertHit{quarterHour, 7}, total: 7, first: at(9, 1, 14), last: at(9, 1, 14)}, true, quarter + withTwoStep},
		{joinAlertReport{hit: joinAlertHit{quarterHour, 7}, total: 7, first: at(9, 1, 14), last: at(9, 1, 14)}, false, quarter + without},
		{joinAlertReport{hit: joinAlertHit{wholeDay, 23}, total: 40, afterPrevious: true, first: at(23, 58, 13), last: at(9, 16, 14)}, true, day + withTwoStep},
		{joinAlertReport{hit: joinAlertHit{wholeDay, 23}, total: 40, afterPrevious: true, first: at(23, 58, 13), last: at(9, 16, 14)}, false, day + without},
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

// What is owed is judged again on the joins still unfinished when it comes due,
// against a window ending at each minute of the held-back interval.
func TestOwedUnfinishedJoinAlertCountsWhatIsStillUnfinished(t *testing.T) {
	// alerted sends an alert at 09:00:30, which holds back the next one until
	// 09:15:30.
	alerted := func() (*apiServer, chan joinAlertReport, *joinAlertClock) {
		s := &apiServer{}
		start := time.Date(2026, 12, 14, 9, 0, 30, 0, time.UTC)
		clock := &joinAlertClock{now: start, start: start}
		delivered := make(chan joinAlertReport, 8)
		s.joinAlert.now = clock.get
		s.joinAlert.after = clock.after
		s.joinAlert.deliver = func(r joinAlertReport) { delivered <- r }
		for range quarterHour.threshold {
			s.countUnfinishedJoin()
		}
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, first: clock.minute(0), last: clock.minute(0)})
		return s, delivered, clock
	}
	setup := func() (*apiServer, chan joinAlertReport, *joinAlertClock) {
		s, delivered, clock := alerted()
		clock.advance(time.Minute)
		return s, delivered, clock
	}
	held := func(s *apiServer, n int) []joinAlertMark {
		marks := make([]joinAlertMark, n)
		for i := range marks {
			marks[i] = s.countUnfinishedJoin()
		}
		return marks
	}
	completed := func(s *apiServer, marks []joinAlertMark) {
		for _, m := range marks {
			s.uncountUnfinishedJoin(m)
		}
	}

	t.Run("most of them completing before the interval ends leaves nothing to send", func(t *testing.T) {
		s, delivered, clock := setup()
		completed(s, held(s, quarterHour.threshold)[1:])
		clock.advance(14 * time.Minute)
		noAlert(t, delivered, "one join left unfinished when the interval ends")
		s.countUnfinishedJoin()
		noAlert(t, delivered, "two unfinished joins")
	})

	t.Run("the join that would bring what was owed sends nothing once it no longer reaches a rule", func(t *testing.T) {
		s, delivered, clock := setup()
		completed(s, held(s, quarterHour.threshold)[1:])
		clock.advanceOnly(15 * time.Minute)
		s.countUnfinishedJoin()
		noAlert(t, delivered, "a join after the interval, with one unfinished before it")
		clock.fireDue()
		noAlert(t, delivered, "the timer after that join")
	})

	t.Run("one completing of six still sends, counting five", func(t *testing.T) {
		s, delivered, clock := setup()
		completed(s, held(s, quarterHour.threshold+1)[:1])
		clock.advance(14 * time.Minute)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, afterPrevious: true,
			first: clock.minute(time.Minute), last: clock.minute(time.Minute)})
	})

	// A burst early in the interval is not dropped because the window ending at
	// the last minute holds fewer, after joins there completed.
	t.Run("a burst early in the interval is sent though joins late in it completed", func(t *testing.T) {
		s, delivered, clock := alerted()
		clock.advance(5 * time.Second)
		held(s, quarterHour.threshold)
		clock.advance(5 * time.Minute)
		held(s, quarterHour.threshold-1)
		clock.advance(9*time.Minute + 45*time.Second)
		completed(s, held(s, 1))
		clock.advance(10 * time.Second)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 9, afterPrevious: true,
			first: clock.minute(0), last: clock.minute(5 * time.Minute)})
		s.countUnfinishedJoin()
		noAlert(t, delivered, "one join after that alert")
	})

	t.Run("a burst early in the interval is sent though most joins at its end completed", func(t *testing.T) {
		s, delivered, clock := alerted()
		clock.advance(5 * time.Second)
		held(s, quarterHour.threshold)
		clock.advance(14*time.Minute + 45*time.Second)
		completed(s, held(s, quarterHour.threshold)[1:])
		clock.advance(10 * time.Second)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 6, afterPrevious: true,
			first: clock.minute(0), last: clock.minute(15 * time.Minute)})
	})

	t.Run("no minute of the interval reaching a rule once joins completed sends nothing", func(t *testing.T) {
		s, delivered, clock := alerted()
		clock.advance(5 * time.Second)
		completed(s, held(s, quarterHour.threshold)[:3])
		clock.advance(10 * time.Minute)
		completed(s, held(s, 3)[:1])
		clock.advance(4*time.Minute + 55*time.Second)
		noAlert(t, delivered, "four unfinished at most in any 15 minutes when the interval ends")
		if n := clock.armed(); n != 0 {
			t.Fatalf("%d timer(s) armed after nothing was sent", n)
		}
		clock.advance(10 * time.Second)
		s.countUnfinishedJoin()
		noAlert(t, delivered, "a join after the interval")
	})

	t.Run("a join after the interval sends the earliest window that reaches a rule", func(t *testing.T) {
		s, delivered, clock := setup()
		held(s, quarterHour.threshold+1)
		clock.advanceOnly(13*time.Minute + 50*time.Second)
		held(s, quarterHour.threshold-1)
		clock.advanceOnly(20 * time.Second)
		s.countUnfinishedJoin()
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 6}, total: 11, afterPrevious: true,
			first: clock.minute(time.Minute), last: clock.minute(15 * time.Minute)})
	})

	t.Run("a join after the interval that itself brings a rule sends what was owed", func(t *testing.T) {
		s, delivered, clock := setup()
		completed(s, held(s, quarterHour.threshold))
		clock.advanceOnly(9 * time.Minute)
		held(s, 2)
		clock.advanceOnly(4 * time.Minute)
		held(s, 2)
		clock.advanceOnly(2 * time.Minute)
		s.countUnfinishedJoin()
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, afterPrevious: true,
			first: clock.minute(10 * time.Minute), last: clock.minute(16 * time.Minute)})
		clock.fireDue()
		noAlert(t, delivered, "the timer after that join")
	})

	t.Run("a burst in the last minute of the interval is sent by a timer running late", func(t *testing.T) {
		s, delivered, clock := alerted()
		clock.advance(14*time.Minute + 50*time.Second)
		held(s, quarterHour.threshold)
		clock.advance(16 * time.Minute)
		oneAlert(t, delivered, joinAlertReport{hit: joinAlertHit{quarterHour, 5}, total: 5, afterPrevious: true,
			first: clock.minute(15 * time.Minute), last: clock.minute(15 * time.Minute)})
	})
}

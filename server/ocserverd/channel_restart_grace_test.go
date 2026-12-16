package main

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

// Which transport a member uses is known only once this process has seen it;
// right after a start an old-connection member reads as offline. Turning
// enforce mode on waits for members that should be online, for a while.
func TestEnforceModeWaitsAfterAStartForMembersThatShouldBeOnline(t *testing.T) {
	justStarted := func(t *testing.T, js joinedStation) {
		js.api.channelStartedAt = time.Now()
		js.api.channelRestartGrace = 2 * time.Minute
	}
	putOnlineMember := func(t *testing.T, js joinedStation, id string) {
		putTestMember(t, js.api, Member{ID: id, Name: "Gus", Kind: KindStaff, Effort: "medium",
			DesiredState: DesiredStateOnline, RosterStatus: RosterStatusActive})
	}

	t.Run("refused while a member that should be online has not been seen since the start; the status still reads complete", func(t *testing.T) {
		js := newJoinedStation(t)
		justStarted(t, js)
		putOnlineMember(t, js, "a-unseen")
		owner := js.signInDirect(t)
		code, body := channelCall(t, js.browser, "POST", "/api/channel/enforce", owner, enforceTestPasswordBody)
		prefix := `{"error":{"code":"conflict","message":"the server has just started and has not seen these members reconnect yet, ` +
			`so it cannot tell whether they have moved to the encrypted channel: Gus (a-unseen); try again once they are online, or in `
		if code != http.StatusConflict || !strings.HasPrefix(body, prefix) {
			t.Fatalf("enforce on: want 409 starting %s, got %d %s", prefix, code, body)
		}
		if out := js.hostCLI(t); out != cliStatusOff {
			t.Errorf("host status after the refusal: got %q", out)
		}
		if code, body := channelCall(t, js.browser, "GET", "/api/channel/status", owner, ""); code != http.StatusOK || body != statusOf(false, serverHostNotJoined) {
			t.Errorf("status: want 200 %s, got %d %s", statusOf(false, serverHostNotJoined), code, body)
		}
	})

	t.Run("a member seen since the start no longer holds it: on the old connection it is listed, gone again it is not", func(t *testing.T) {
		js := newJoinedStation(t)
		justStarted(t, js)
		putOnlineMember(t, js, "a-back")
		owner := js.signInDirect(t)
		tok, err := js.api.mintAgentToken("a-back", "", 3600)
		if err != nil {
			t.Fatal(err)
		}
		_, hangUp := openCancelableStream(t, http.DefaultClient, js.srv.URL+"/api/events", tok)
		awaitOnline(t, js.api, "a-back")
		want := conflictBody("enforce mode can be turned on once everything has moved to the encrypted channel; not yet: " +
			"members still on the old direct connection: Gus (a-back)")
		if code, body := channelCall(t, js.browser, "POST", "/api/channel/enforce", owner, enforceTestPasswordBody); code != http.StatusConflict || body != want {
			t.Fatalf("enforce on with the member on the old connection: want 409 %s, got %d %s", want, code, body)
		}
		hangUp()
		awaitOffline(t, js.api, "a-back")
		js.turnOnThroughChannel(t, owner)
	})

	t.Run("after the wait an unseen member no longer holds it", func(t *testing.T) {
		js := newJoinedStation(t)
		justStarted(t, js)
		js.api.channelStartedAt = time.Now().Add(-3 * time.Minute)
		putOnlineMember(t, js, "a-away")
		js.turnOnThroughChannel(t, js.signInDirect(t))
	})

	t.Run("a new station's first browser does not turn it on by itself while it waits", func(t *testing.T) {
		js, claim := newFreshStation(t)
		justStarted(t, js)
		first := activate(t, js, claim)
		putOnlineMember(t, js, "a-unseen2")
		code, body, res, browser := joinThenPresent(t, js, first, 0x21)
		if code != http.StatusOK || body != browserKeyBody(res.KeyID) {
			t.Fatalf("first browser through the channel: want 200 %s, got %d %s", browserKeyBody(res.KeyID), code, body)
		}
		if out := js.hostCLI(t); out != cliStatusOff {
			t.Errorf("host status: got %q", out)
		}
		// Once the wait is over, the same browser presenting its key turns it on.
		js.api.channelStartedAt = time.Now().Add(-3 * time.Minute)
		code, body, again := registerBrowser(t, js, browser, first, 0x21)
		if want := browserKeyTurnedOnBody(res.KeyID, again.Token); code != http.StatusOK || body != want {
			t.Errorf("the same key after the wait: want 200 %s, got %d %s", want, code, body)
		}
	})
}

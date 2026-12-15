package main

import (
	"context"
	"crypto"
	"crypto/tls"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"
)

func TestDeletingAMachineRevokesItsChannelKey(t *testing.T) {
	t.Run("the deleted machine's key is revoked in the same delete: the key list says so and the key no longer opens the channel, sign-in included, under enforce mode", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		tokBox := putTestWarden(t, js.api, "m-box")
		putTestWarden(t, js.api, "m-keep")
		boxKey := registerTestMachineKey(t, js.api, "m-box", testP256Key(t, 0x35))
		keepKey := registerTestMachineKey(t, js.api, "m-keep", testP256Key(t, 0x37))
		box, _ := channelTestClient(t, js.srv.URL, channelTLSConfig(t, testP256Key(t, 0x35), js.api.channelID.spki))
		keep := channelClient(t, js.srv.URL, testP256Key(t, 0x37), js.api.channelID.spki)
		if code, body := channelCall(t, box, "GET", "/api/machines/credential-policy", tokBox, ""); code != http.StatusOK {
			t.Fatalf("m-box through the channel before the delete: want 200, got %d %s", code, body)
		}
		fresh := js.turnOnThroughChannel(t, owner)
		// What the key is worth while it is live: under enforce mode it is a
		// joined device, so the password alone signs in through it.
		if code, body := channelCall(t, box, "POST", "/api/login", "", `{"password":"`+enforceTestPassword+`"}`); code != http.StatusOK {
			t.Fatalf("sign-in through m-box's key before the delete: want 200, got %d %s", code, body)
		}

		code, body := channelCall(t, js.browser, "DELETE", "/api/machines/m-box", fresh, "")
		if want := `{"member_id":"m-box","machine_id":"m-box","removed":true}`; code != http.StatusOK || strings.TrimSpace(body) != want {
			t.Fatalf("DELETE /api/machines/m-box: want 200 %s, got %d %s", want, code, body)
		}

		code, body = channelCall(t, js.browser, "GET", "/api/channel/status", fresh, "")
		if want := statusOf(true, `{"machine_id":"m-keep","state":"joined"},`+serverHostNotJoined); code != http.StatusOK || body != want {
			t.Errorf("channel status after the delete: want 200 %s, got %d %s", want, code, body)
		}
		wantKeyStatus(t, js.dal, boxKey.ID, channelKeyStatusRevoked)
		wantKeyStatus(t, js.dal, keepKey.ID, channelKeyStatusActive)

		if resp, body, err := channelDo(t, box, "POST", "/api/login", ""); err == nil || err.Error() != `Post "https://station/api/login": remote error: tls: bad certificate` {
			t.Errorf("m-box's key at a new handshake: want the bad-certificate alert, got %v %v %s", resp, err, body)
		}
		if code, body := channelCall(t, keep, "GET", "/api/auth/status", "", ""); code != http.StatusOK {
			t.Errorf("m-keep's key after m-box was deleted: want 200, got %d %s", code, body)
		}
	})

	t.Run("a refused delete leaves the machine's key active", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		putTestWarden(t, js.api, "m-box")
		boxKey := registerTestMachineKey(t, js.api, "m-box", testP256Key(t, 0x35))
		selfKey := registerTestMachineKey(t, js.api, ServerSelfHost, testP256Key(t, 0x37))
		putTestMember(t, js.api, testAgent("a-delete-blocker"))
		l, err := js.api.hub.Connect("a-delete-blocker", "m-box")
		if err != nil {
			t.Fatal(err)
		}
		defer js.api.hub.Disconnect(l)

		for _, c := range []struct{ id, msg string }{
			{"m-box", "machine still has agent(s) running; move or stop them first"},
			{ServerSelfHost, "the server-local machine cannot be deleted"},
		} {
			if code, body := js.call(t, "DELETE", "/api/machines/"+c.id, owner); code != http.StatusConflict || strings.TrimSpace(body) != conflictBody(c.msg) {
				t.Errorf("DELETE %s: want 409 %s, got %d %s", c.id, conflictBody(c.msg), code, body)
			}
		}
		code, body := js.call(t, "GET", "/api/channel/status", owner)
		if want := statusOf(false, `{"machine_id":"m-box","state":"joined"},{"machine_id":"m-server-self","state":"joined"}`); code != http.StatusOK || body != want {
			t.Errorf("channel status after the refused deletes: want 200 %s, got %d %s", want, code, body)
		}
		wantKeyStatus(t, js.dal, boxKey.ID, channelKeyStatusActive)
		wantKeyStatus(t, js.dal, selfKey.ID, channelKeyStatusActive)
		box := channelClient(t, js.srv.URL, testP256Key(t, 0x35), js.api.channelID.spki)
		if code, body := channelCall(t, box, "GET", "/api/auth/status", "", ""); code != http.StatusOK {
			t.Errorf("m-box's key after the refused delete: want 200, got %d %s", code, body)
		}
	})

	t.Run("the same box added again after the delete is a new machine whose new install command joins it, unmarked", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		putTestWarden(t, js.api, "m-box")
		boxKey := registerTestMachineKey(t, js.api, "m-box", testP256Key(t, 0x35))
		fresh := js.turnOnThroughChannel(t, owner)
		if code, body := channelCall(t, js.browser, "DELETE", "/api/machines/m-box", fresh, ""); code != http.StatusOK {
			t.Fatalf("DELETE /api/machines/m-box: want 200, got %d %s", code, body)
		}

		// The console's Add machine, then that row's Install.
		code, body := channelCall(t, js.browser, "POST", "/api/machines", fresh, `{"display_name":"box again"}`)
		if code != http.StatusOK {
			t.Fatalf("add the box again: want 200, got %d %s", code, body)
		}
		var added machineOnboardResultDTO
		if err := json.Unmarshal([]byte(body), &added); err != nil {
			t.Fatal(err)
		}
		if !regexp.MustCompile(`^m-[0-9a-f]{12}$`).MatchString(added.MachineID) {
			t.Fatalf("the box added again got machine id %q, want a new m-<12 hex>", added.MachineID)
		}
		code, body = channelCall(t, js.browser, "POST", "/api/machines/install-command", fresh, `{"machine_id":"m-box"}`)
		if want := `{"error":{"code":"not_found","message":"machine 'm-box' not found"}}`; code != http.StatusNotFound || strings.TrimSpace(body) != want {
			t.Errorf("install command for the deleted id: want 404 %s, got %d %s", want, code, body)
		}
		res := mintInstallCommand(t, js.enforceStack, js.browser, `{"machine_id":"`+added.MachineID+`"}`)
		code, body = joinWith(t, js.enforceStack, testP256Key(t, 0x31), res.JoinCode)
		if code != http.StatusOK {
			t.Fatalf("join with the new install command: want 200, got %d %s", code, body)
		}
		var joined machineClaimResultDTO
		if err := json.Unmarshal([]byte(body), &joined); err != nil {
			t.Fatal(err)
		}
		newKey, err := js.api.dal.LiveMachineChannelKey(added.MachineID)
		if err != nil || newKey == nil {
			t.Fatalf("the new machine's key: %+v %v", newKey, err)
		}

		code, body = channelCall(t, js.browser, "GET", "/api/channel/status", fresh, "")
		if want := statusOf(true, `{"machine_id":"`+added.MachineID+`","state":"joined"},`+serverHostNotJoined); code != http.StatusOK || body != want {
			t.Errorf("channel status after the box rejoined: want 200 %s, got %d %s", want, code, body)
		}
		wantKeyStatus(t, js.dal, boxKey.ID, channelKeyStatusRevoked)
		if newKey.Label != "new-box" || newKey.Status != channelKeyStatusActive {
			t.Errorf("the new machine's key: want active, labelled new-box, got %+v", newKey)
		}
		again := channelClient(t, js.srv.URL, testP256Key(t, 0x31), js.api.channelID.spki)
		if code, body := channelCall(t, again, "GET", "/api/machines/credential-policy", joined.Token, ""); code != http.StatusOK {
			t.Errorf("the rejoined box through the channel: want 200, got %d %s", code, body)
		}
	})
}

func wantKeyStatus(t *testing.T, d *DAL, keyID, want string) {
	t.Helper()
	k, err := d.GetChannelClientKey(keyID)
	if err != nil || k == nil || k.Status != want {
		t.Errorf("key %s: want %s, got %+v %v", keyID, want, k, err)
	}
}

// machineStreamClient talks through the channel with a machine key and no
// overall timeout, for an event stream that stays open.
func machineStreamClient(t *testing.T, stationURL string, key crypto.Signer, pinnedSPKI []byte) *http.Client {
	t.Helper()
	conf := channelTLSConfig(t, key, pinnedSPKI)
	tr := &http.Transport{DialTLSContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return channelDial(ctx, stationURL, conf)
	}}
	t.Cleanup(tr.CloseIdleConnections)
	return &http.Client{Transport: tr}
}

func awaitOffline(t *testing.T, api *apiServer, id string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for api.hub.IsOnline(id) {
		if time.Now().After(deadline) {
			t.Fatalf("%s still reads online 5s after its machine was deleted", id)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func awaitOnline(t *testing.T, api *apiServer, id string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !api.hub.IsOnline(id) {
		if time.Now().After(deadline) {
			t.Fatalf("%s did not come online within 5s", id)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestDeletingAMachineEndsItsOpenConnections(t *testing.T) {
	t.Run("a joined machine: its event stream through the channel ends and its idle channel connection is closed, so the next request meets the refused handshake", func(t *testing.T) {
		eachChannelProtocol(t, func(t *testing.T, proto string, offer func(*tls.Config) *tls.Config) {
			js := newJoinedStation(t)
			owner := js.signInDirect(t)
			tokBox := putTestWarden(t, js.api, "m-box")
			registerTestMachineKey(t, js.api, "m-box", testP256Key(t, 0x35))
			streaming, _ := channelTestClient(t, js.srv.URL, offer(channelTLSConfig(t, testP256Key(t, 0x35), js.api.channelID.spki)))
			streaming.Timeout = 0
			stream := openEventStream(t, streaming, "https://station/api/events", tokBox)
			awaitOnline(t, js.api, "m-box")
			idle, dials := channelTestClient(t, js.srv.URL, offer(channelTLSConfig(t, testP256Key(t, 0x35), js.api.channelID.spki)))
			if code, body := channelCall(t, idle, "GET", "/api/machines/credential-policy", tokBox, ""); code != http.StatusOK {
				t.Fatalf("m-box through the channel before the delete: want 200, got %d %s", code, body)
			}

			if code, body := js.call(t, "DELETE", "/api/machines/m-box", owner); code != http.StatusOK {
				t.Fatalf("DELETE /api/machines/m-box: want 200, got %d %s", code, body)
			}
			stream.awaitClose(t, 2*time.Second)
			awaitOffline(t, js.api, "m-box")
			resp, body, err := channelDo(t, idle, "GET", "/api/machines/credential-policy", tokBox)
			if proto == "HTTP/2.0" && err != nil && dials.Load() == 1 {
				// It left before the client saw the close; on HTTP/2 net/http does
				// not send it again by itself.
				resp, body, err = channelDo(t, idle, "GET", "/api/machines/credential-policy", tokBox)
			}
			if err == nil || (proto == "HTTP/1.1" && err.Error() != `Get "https://station/api/machines/credential-policy": remote error: tls: bad certificate`) {
				t.Errorf("m-box's idle connection after the delete: want it closed and the new handshake refused, got %v %v %s", resp, err, body)
			}
			if got := dials.Load(); got != 2 {
				t.Errorf("channel connections m-box opened: want 2 (the second because the first was closed), got %d", got)
			}
		})
	})

	t.Run("a machine that never joined: its direct event stream ends at once", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		stream := openEventStream(t, http.DefaultClient, js.srv.URL+"/api/events", putTestWarden(t, js.api, "m-old"))
		awaitOnline(t, js.api, "m-old")
		if code, body := js.call(t, "DELETE", "/api/machines/m-old", owner); code != http.StatusOK {
			t.Fatalf("DELETE /api/machines/m-old: want 200, got %d %s", code, body)
		}
		stream.awaitClose(t, 2*time.Second)
		awaitOffline(t, js.api, "m-old")
	})

	t.Run("another machine's connections stay open", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		putTestWarden(t, js.api, "m-box")
		tokKeep := putTestWarden(t, js.api, "m-keep")
		registerTestMachineKey(t, js.api, "m-keep", testP256Key(t, 0x37))
		keepClient := machineStreamClient(t, js.srv.URL, testP256Key(t, 0x37), js.api.channelID.spki)
		stream := openEventStream(t, keepClient, "https://station/api/events", tokKeep)
		awaitOnline(t, js.api, "m-keep")
		if code, body := js.call(t, "DELETE", "/api/machines/m-box", owner); code != http.StatusOK {
			t.Fatalf("DELETE /api/machines/m-box: want 200, got %d %s", code, body)
		}
		select {
		case l, ok := <-stream.lines:
			if !ok {
				t.Fatalf("m-keep's stream ended when m-box was deleted")
			}
			_ = l
		case <-time.After(300 * time.Millisecond):
		}
		if !js.api.hub.IsOnline("m-keep") {
			t.Errorf("m-keep reads offline after m-box was deleted")
		}
	})
}

// holdDeleteOf opens the transaction a machine delete commits (roster removed,
// keys revoked) and holds the write connection until release is called, so a
// request can arrive while the delete is in progress.
func holdDeleteOf(t *testing.T, d *DAL, machineID string) (release func()) {
	t.Helper()
	started, done := make(chan struct{}), make(chan struct{})
	finished := make(chan error, 1)
	go func() {
		finished <- d.inTx(func(tx *writeTx) error {
			cur, err := getMemberOn(tx, machineID)
			if err != nil {
				return err
			}
			before := *cur
			cur.RosterStatus = RosterStatusRemoved
			cur.DesiredState = DesiredStateOffline
			if err := writeMemberOn(tx, before, *cur); err != nil {
				return err
			}
			if err := revokeMachineChannelKeysOn(tx, machineID); err != nil {
				return err
			}
			close(started)
			<-done
			return nil
		})
	}()
	<-started
	return func() {
		close(done)
		if err := <-finished; err != nil {
			t.Fatalf("the held delete: %v", err)
		}
	}
}

func TestAKeyArrivingDuringAMachineDeleteIsRefused(t *testing.T) {
	t.Run("a key registration with the machine credential", func(t *testing.T) {
		js := newJoinedStation(t)
		tok := putTestWarden(t, js.api, "m-box")
		release := holdDeleteOf(t, js.dal, "m-box")
		type answer struct {
			code int
			body string
		}
		got := make(chan answer, 1)
		go func() {
			code, body := registerChannelKey(t, js.api, tok, `{"public_key":"`+encodeTestPublicKey(t, testP256Key(t, 0x35).Public())+`"}`)
			got <- answer{code, body}
		}()
		// Long enough for the request to pass every read and queue for the write
		// connection the delete holds.
		time.Sleep(300 * time.Millisecond)
		release()
		a := <-got
		if want := `{"error":{"code":"forbidden","message":"` + channelKeyNotAWardenMsg + `"}}`; a.code != http.StatusForbidden || a.body != want {
			t.Errorf("registration during the delete: want 403 %s, got %d %s", want, a.code, a.body)
		}
		if live, err := js.dal.LiveMachineChannelKey("m-box"); err != nil || live != nil {
			t.Errorf("m-box after the delete: want no live key, got %+v %v", live, err)
		}
	})

	t.Run("a join with an install command's join code", func(t *testing.T) {
		js := newJoinedStation(t)
		putTestWarden(t, js.api, "m-box")
		res := mintInstallCommand(t, js.enforceStack, js.browser, `{"machine_id":"m-box"}`)
		release := holdDeleteOf(t, js.dal, "m-box")
		type answer struct {
			code int
			body string
		}
		got := make(chan answer, 1)
		go func() {
			code, body := joinWith(t, js.enforceStack, testP256Key(t, 0x31), res.JoinCode)
			got <- answer{code, body}
		}()
		time.Sleep(300 * time.Millisecond)
		release()
		a := <-got
		if want := `{"error":{"code":"unauthorized","message":"` + joinCodeDeniedMsg + `"}}`; a.code != http.StatusUnauthorized || strings.TrimSpace(a.body) != want {
			t.Errorf("join during the delete: want 401 %s, got %d %s", want, a.code, a.body)
		}
		if live, err := js.dal.LiveMachineChannelKey("m-box"); err != nil || live != nil {
			t.Errorf("m-box after the delete: want no live key, got %+v %v", live, err)
		}
	})
}

func TestAFailedKeyRevocationUndoesTheMachineDelete(t *testing.T) {
	js := newJoinedStation(t)
	owner := js.signInDirect(t)
	putTestWarden(t, js.api, "m-box")
	boxKey := registerTestMachineKey(t, js.api, "m-box", testP256Key(t, 0x35))
	if _, err := js.dal.wdb.Exec(`CREATE TRIGGER refuse_key_update BEFORE UPDATE ON channel_client_key
		BEGIN SELECT RAISE(ABORT, 'key update refused by the test'); END`); err != nil {
		t.Fatal(err)
	}
	if code, body := js.call(t, "DELETE", "/api/machines/m-box", owner); code != http.StatusInternalServerError {
		t.Fatalf("DELETE with the revocation failing: want 500, got %d %s", code, body)
	}
	m, err := js.dal.GetMember("m-box")
	if err != nil || m == nil || m.RosterStatus != RosterStatusActive {
		t.Errorf("m-box after the failed delete: want it still on the roster, got %+v %v", m, err)
	}
	k, err := js.dal.GetChannelClientKey(boxKey.ID)
	if err != nil || k == nil || k.Status != channelKeyStatusActive {
		t.Errorf("m-box's key after the failed delete: want active, got %+v %v", k, err)
	}
}

// holdWriteConn takes the write connection until release is called, so a
// request that writes queues behind it.
func holdWriteConn(t *testing.T, d *DAL) (release func()) {
	t.Helper()
	started, done := make(chan struct{}), make(chan struct{})
	finished := make(chan error, 1)
	go func() {
		finished <- d.inTx(func(*writeTx) error {
			close(started)
			<-done
			return nil
		})
	}()
	<-started
	return func() {
		close(done)
		if err := <-finished; err != nil {
			t.Fatalf("the held write: %v", err)
		}
	}
}

// A member whose credential names the machine opens its stream after the
// delete passed its "no agents on this machine" check: the delete still ends
// it, not only the warden's.
func TestDeletingAMachineEndsTheStreamOfAMemberWhoseCredentialNamesIt(t *testing.T) {
	js := newJoinedStation(t)
	owner := js.signInDirect(t)
	putTestWarden(t, js.api, "m-old")
	putTestMember(t, js.api, Member{ID: "a-late", Name: "a-late", Kind: KindStaff, Effort: "medium",
		DesiredState: DesiredStateOnline, DesiredMachineID: "m-old", RosterStatus: RosterStatusActive})
	memberTok, err := js.api.mintAgentToken("a-late", "m-old", 3600)
	if err != nil {
		t.Fatal(err)
	}

	release := holdWriteConn(t, js.dal)
	deleted := make(chan int, 1)
	go func() {
		code, _ := js.call(t, "DELETE", "/api/machines/m-old", owner)
		deleted <- code
	}()
	// Long enough for the delete to pass its check and queue for the write.
	time.Sleep(300 * time.Millisecond)
	streams := make(chan eventStream, 1)
	go func() { streams <- openEventStream(t, http.DefaultClient, js.srv.URL+"/api/events", memberTok) }()
	awaitOnline(t, js.api, "a-late")
	release()

	if code := <-deleted; code != http.StatusOK {
		t.Fatalf("DELETE /api/machines/m-old: want 200, got %d", code)
	}
	select {
	case stream := <-streams:
		stream.awaitClose(t, 2*time.Second)
	case <-time.After(5 * time.Second):
		t.Fatal("the member's stream never answered")
	}
	awaitOffline(t, js.api, "a-late")
}

// A member stream that passed the auth gate before the delete committed, and
// reached the hub after the delete cut the machine's streams, is refused there.
// (The machine's own warden meets the stop gate's roster check instead.)
func TestAStreamReachingTheHubAfterItsMachineWasDeletedIsRefused(t *testing.T) {
	for _, c := range []struct{ name, sub, machine string }{
		{"a member whose credential names the machine", "a-gone", "m-gone"},
	} {
		t.Run(c.name, func(t *testing.T) {
			js := newJoinedStation(t)
			putTestWarden(t, js.api, "m-gone")
			putTestMember(t, js.api, Member{ID: "a-gone", Name: "a-gone", Kind: KindStaff, Effort: "medium",
				DesiredState: DesiredStateOnline, RosterStatus: RosterStatusActive})
			if err := js.dal.inTx(func(tx *writeTx) error {
				cur, err := getMemberOn(tx, "m-gone")
				if err != nil {
					return err
				}
				before := *cur
				cur.RosterStatus, cur.DesiredState = RosterStatusRemoved, DesiredStateOffline
				return writeMemberOn(tx, before, *cur)
			}); err != nil {
				t.Fatal(err)
			}
			claims := map[string]any{"scope": "agent", "sub": c.sub, "iat": float64(time.Now().Unix())}
			if c.machine != "" {
				claims["machine_id"] = c.machine
			}
			ctx, cancel := context.WithCancel(context.WithValue(context.Background(), claimsContextKey, claims))
			defer cancel()
			req := httptest.NewRequest("GET", "/api/events", nil).WithContext(ctx)
			rec := httptest.NewRecorder()
			done := make(chan struct{})
			go func() {
				js.api.HandleEventsApiEventsGet(rec, req)
				close(done)
			}()
			select {
			case <-done:
			case <-time.After(2 * time.Second):
				cancel()
				<-done
				t.Fatalf("the stream was served: %d %q", rec.Code, rec.Body.String())
			}
			want := `{"error":{"code":"unauthorized","message":"` + machineRevokedMsg("m-gone") + `"}}`
			if rec.Code != http.StatusUnauthorized || strings.TrimSpace(rec.Body.String()) != want {
				t.Errorf("want 401 %s, got %d %s", want, rec.Code, rec.Body.String())
			}
			if js.api.hub.IsOnline(c.sub) {
				t.Errorf("%s reads online after the refusal", c.sub)
			}
		})
	}
}

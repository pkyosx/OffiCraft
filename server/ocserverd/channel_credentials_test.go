package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// enforceChannelStack is the production chain end to end: the real channel
// (WebSocket + TLS 1.3 + registered client key) in front of the enforce gate
// and the auth gate, so the inner loopback hop of an MCP call runs through the
// same gated handler.
func enforceChannelStack(t *testing.T) enforceStack {
	t.Helper()
	st := newEnforceStack(t)
	id, err := loadOrCreateChannelIdentity(filepath.Join(t.TempDir(), channelIdentityFileName),
		func() (bool, error) { return true, nil })
	if err != nil {
		t.Fatalf("identity: %v", err)
	}
	st.api.channelID = id
	st.api.channel = newChannelGateway(st.api)
	st.api.channel.start(context.Background())
	t.Cleanup(st.api.channel.close)
	return st
}

func turnEnforceOn(t *testing.T, st enforceStack) {
	t.Helper()
	if _, err := st.api.keys.enableChannelEnforce(st.dal); err != nil {
		t.Fatal(err)
	}
	st.api.channelEnforce.set(true)
}

// enforceThroughChannel turns enforce mode on the way the Owner does: from a
// client that has joined, through the channel.
func enforceThroughChannel(t *testing.T, st enforceStack, c *http.Client) {
	t.Helper()
	st.withPasswordJoin(t)
	if code, body := channelCall(t, c, "POST", "/api/channel/enforce", st.ownerToken(t), enforceTestPasswordBody); code != http.StatusOK {
		t.Fatalf("turn enforce on through the channel: want 200, got %d %s", code, body)
	}
}

func forbiddenBody(msg string) string {
	return `{"error":{"code":"forbidden","message":"` + msg + `"}}`
}

func TestChannelMachineCredentialRecoversAWardenAfterEnforce(t *testing.T) {
	st := enforceChannelStack(t)
	oldTok := putTestWarden(t, st.api, "m-a")
	key := newTestP256Key(t)
	registerTestMachineKey(t, st.api, "m-a", key)
	c := channelClient(t, st.srv.URL, key, st.api.channelID.spki)

	if code, body := channelCall(t, c, "GET", "/api/machines", oldTok, ""); code != http.StatusOK {
		t.Fatalf("before enforce the warden token works through the channel: want 200, got %d %s", code, body)
	}
	enforceThroughChannel(t, st, c)
	if code, _ := channelCall(t, c, "GET", "/api/machines", oldTok, ""); code != http.StatusUnauthorized {
		t.Fatalf("after enforce the old machine token: want 401, got %d", code)
	}

	// No bearer at all: the channel key is the credential.
	code, body := channelCall(t, c, "POST", "/api/channel/machine-credential", "", "")
	if code != http.StatusOK {
		t.Fatalf("machine-credential through the channel: want 200, got %d %s", code, body)
	}
	var res machineClaimResultDTO
	if err := json.Unmarshal([]byte(body), &res); err != nil {
		t.Fatal(err)
	}
	if res.MachineID != "m-a" || res.ExpiresIn != 2592000 {
		t.Fatalf("got machine %q expires_in %d, want m-a / 2592000 (30 days, the default)", res.MachineID, res.ExpiresIn)
	}
	claims, _, err := verifyJWTAnyKey(st.api.keys, res.Token, time.Now().Unix())
	if err != nil || claims["sub"] != "m-a" || claims["scope"] != "agent" {
		t.Fatalf("fresh machine token: claims %v err %v, want sub m-a scope agent", claims, err)
	}
	if code, body := channelCall(t, c, "GET", "/api/machines", res.Token, ""); code != http.StatusOK {
		t.Fatalf("fresh machine token through the channel: want 200, got %d %s", code, body)
	}
	// A stale bearer riding along does not change who the caller is.
	if code, _ := channelCall(t, c, "POST", "/api/channel/machine-credential", oldTok, ""); code != http.StatusOK {
		t.Errorf("machine-credential with a stale bearer attached: want 200, got %d", code)
	}

	// Direct: refused by the enforce gate while on…
	code, body = st.call(t, "POST", "/api/channel/machine-credential", res.Token)
	if code != http.StatusForbidden || body != channelRequiredBody {
		t.Errorf("direct machine-credential under enforce: want 403 %s, got %d %s", channelRequiredBody, code, body)
	}
	// …and by the handler while off.
	if err := st.dal.PutSetting(settingChannelEnforce, "false"); err != nil {
		t.Fatal(err)
	}
	st.api.channelEnforce.set(false)
	for _, path := range []string{"/api/channel/machine-credential", "/api/channel/member-credential"} {
		code, body = st.call(t, "POST", path, res.Token)
		want := conflictBody("this credential is only issued through the encrypted channel")
		if code != http.StatusConflict || strings.TrimSpace(body) != want {
			t.Errorf("direct %s with enforce off: want 409 %s, got %d %s", path, want, code, body)
		}
	}
}

func TestChannelCredentialRoutesRefuseBrowserRevokedAndConflictedKeys(t *testing.T) {
	st := enforceChannelStack(t)
	putTestWarden(t, st.api, "m-a")
	putTestWarden(t, st.api, "m-b")
	key := newTestP256Key(t)
	registerTestMachineKey(t, st.api, "m-a", key)
	key2 := newTestP256Key(t)
	reg2 := registerTestMachineKey(t, st.api, "m-b", key2)

	// Browser key: a joined browser is not a machine.
	bkey := newTestP256Key(t)
	code, body := postDirect(t, st, "/api/channel/browser-key", st.ownerToken(t),
		`{"public_key":"`+encodeTestPublicKey(t, &bkey.PublicKey)+`"}`)
	if code != http.StatusOK {
		t.Fatalf("register a browser key: want 200, got %d %s", code, body)
	}
	bc := channelClient(t, st.srv.URL, bkey, st.api.channelID.spki)
	c := channelClient(t, st.srv.URL, key, st.api.channelID.spki)
	if code, body := channelCall(t, c, "POST", "/api/channel/machine-credential", "", ""); code != http.StatusOK {
		t.Fatalf("before the conflict: want 200, got %d %s", code, body)
	}
	// Conflict: a second key tries to register for m-a with m-a's credential.
	other := newTestP256Key(t)
	tokA, err := st.api.mintWardenToken(Member{ID: "m-a", Kind: KindWarden})
	if err != nil {
		t.Fatal(err)
	}
	if code, body := registerChannelKey(t, st.api, tokA, `{"public_key":"`+encodeTestPublicKey(t, &other.PublicKey)+`"}`); code != http.StatusConflict {
		t.Fatalf("second key for m-a: want 409, got %d %s", code, body)
	}
	// A marked machine holds back the console's switch; the host's does not wait.
	turnEnforceOn(t, st)

	for _, call := range []struct{ path, body string }{
		{"/api/channel/machine-credential", ""},
		{"/api/channel/member-credential", `{"member_id":"a-run"}`},
	} {
		code, body := channelCall(t, bc, "POST", call.path, "", call.body)
		if want := forbiddenBody(channelCredNotAMachine); code != http.StatusForbidden || strings.TrimSpace(body) != want {
			t.Errorf("browser key %s: want 403 %s, got %d %s", call.path, want, code, body)
		}
	}
	code, body = channelCall(t, c, "POST", "/api/channel/machine-credential", "", "")
	if want := forbiddenBody(channelKeyConflictMsg); code != http.StatusForbidden || strings.TrimSpace(body) != want {
		t.Errorf("conflicted machine: want 403 %s, got %d %s", want, code, body)
	}

	// Revoked: a kept-alive connection is refused at its next request, a new
	// one at the handshake.
	c2 := channelClient(t, st.srv.URL, key2, st.api.channelID.spki)
	if code, _ := channelCall(t, c2, "POST", "/api/channel/machine-credential", "", ""); code != http.StatusOK {
		t.Fatalf("m-b before the revocation: want 200, got %d", code)
	}
	revokeTestChannelKey(t, st.api, reg2.ID)
	code, body = channelCall(t, c2, "POST", "/api/channel/machine-credential", "", "")
	if want := forbiddenBody("channel client key refused: client key " + reg2.ID + " is revoked"); code != http.StatusForbidden || strings.TrimSpace(body) != want {
		t.Errorf("revoked key on a kept-alive connection: want 403 %s, got %d %s", want, code, body)
	}
	req, _ := http.NewRequest("POST", "https://station/api/channel/machine-credential", nil)
	if resp, err := c2.Do(req); err == nil {
		resp.Body.Close()
		t.Errorf("revoked key on a new connection: want the handshake refused, got HTTP %d", resp.StatusCode)
	}
}

func TestChannelMemberCredentialOnlyForMembersRunningOnThatMachine(t *testing.T) {
	st := enforceChannelStack(t)
	putTestWarden(t, st.api, "m-a")
	putTestWarden(t, st.api, "m-b")
	putTestMember(t, st.api, Member{ID: "a-run", Name: "a-run", Kind: KindStaff, Effort: "medium",
		DesiredState: DesiredStateOnline, DesiredMachineID: "m-a", RosterStatus: RosterStatusActive})
	putTestMember(t, st.api, Member{ID: "a-else", Name: "a-else", Kind: KindStaff, Effort: "medium",
		DesiredState: DesiredStateOnline, DesiredMachineID: "m-b", RosterStatus: RosterStatusActive})
	putTestMember(t, st.api, Member{ID: "a-moved", Name: "a-moved", Kind: KindStaff, Effort: "medium",
		DesiredState: DesiredStateOnline, DesiredMachineID: "m-b", LastMachineID: "m-a", RosterStatus: RosterStatusActive})
	putTestMember(t, st.api, Member{ID: "a-off", Name: "a-off", Kind: KindStaff, Effort: "medium",
		DesiredState: DesiredStateOffline, DesiredMachineID: "m-a", RosterStatus: RosterStatusActive})
	putTestMember(t, st.api, Member{ID: "a-loose", Name: "a-loose", Kind: KindStaff, Effort: "medium",
		DesiredState: DesiredStateOnline, LastMachineID: "m-a", RosterStatus: RosterStatusActive})
	putTestMember(t, st.api, Member{ID: "ow-worker", Name: "ow-worker", Kind: KindOutsource, Effort: "medium",
		DesiredState: DesiredStateOnline, LastMachineID: "m-a", RosterStatus: RosterStatusActive})
	now := nowSecs()
	// Stopped again before the session that took over reported waking, so the
	// previous stop's report is still on the row.
	putTestMember(t, st.api, Member{ID: "a-again", Name: "a-again", Kind: KindStaff, Effort: "medium",
		DesiredState: DesiredStateOffline, DesiredMachineID: "m-a", RosterStatus: RosterStatusActive,
		StoppingSince: now - 10, StoppedSince: now - 100})
	// Stopped while no session was up: the stop is collected in the same second
	// it is asked for.
	putTestMember(t, st.api, Member{ID: "a-collected", Name: "a-collected", Kind: KindStaff, Effort: "medium",
		DesiredState: DesiredStateOffline, DesiredMachineID: "m-a", RosterStatus: RosterStatusActive,
		StoppingSince: now - 10, StoppedSince: now - 10})
	putTestMember(t, st.api, Member{ID: "a-dismissed", Name: "a-dismissed", Kind: KindStaff, Effort: "medium",
		DesiredState: DesiredStateOnline, DesiredMachineID: "m-a", RosterStatus: RosterStatusActive})
	putTestMember(t, st.api, Member{ID: "ow-released", Name: "ow-released", Kind: KindOutsource, Effort: "medium",
		DesiredState: DesiredStateOffline, LastMachineID: "m-a", RosterStatus: RosterStatusRemoved,
		StoppingSince: now - 10})
	oldMember, err := st.api.mintMemberToken(Member{ID: "a-run", DesiredMachineID: "m-a"}, 3600)
	if err != nil {
		t.Fatal(err)
	}
	keyA := newTestP256Key(t)
	registerTestMachineKey(t, st.api, "m-a", keyA)
	keyB := newTestP256Key(t)
	registerTestMachineKey(t, st.api, "m-b", keyB)
	clients := map[string]*http.Client{
		"m-a": channelClient(t, st.srv.URL, keyA, st.api.channelID.spki),
		"m-b": channelClient(t, st.srv.URL, keyB, st.api.channelID.spki),
	}

	enforceThroughChannel(t, st, clients["m-a"])
	if code, _ := channelCall(t, clients["m-a"], "GET", "/api/members/a-run", oldMember, ""); code != http.StatusUnauthorized {
		t.Fatalf("old member token after enforce: want 401, got %d", code)
	}
	if code, body := channelCall(t, clients["m-a"], "DELETE", "/api/members/a-dismissed", st.ownerToken(t), ""); code != http.StatusOK {
		t.Fatalf("dismiss: want 200, got %d %s", code, body)
	}
	// Dismissal stops the member first, so only the roster says it no longer runs.
	if m, err := st.dal.GetMember("a-dismissed"); err != nil || m == nil || !closeOutStillOwed(*m, 0) {
		t.Fatalf("dismissed row: want a stop still open, got %+v %v", m, err)
	}

	for _, tc := range []struct{ id, machine, why string }{
		{"a-run", "m-a", "pinned there"},
		{"a-moved", "m-b", "pinned there, not yet connected there"},
		{"a-loose", "m-a", "unpinned, last connected there"},
		{"ow-worker", "m-a", "outsource, last connected there"},
		{"a-again", "m-a", "being stopped again, the previous stop's report still on its row"},
	} {
		code, body := channelCall(t, clients[tc.machine], "POST", "/api/channel/member-credential", "", `{"member_id":"`+tc.id+`"}`)
		if code != http.StatusOK {
			t.Fatalf("member-credential %s from %s (%s): want 200, got %d %s", tc.id, tc.machine, tc.why, code, body)
		}
		var res channelMemberCredentialResultDTO
		if err := json.Unmarshal([]byte(body), &res); err != nil {
			t.Fatal(err)
		}
		if res.MemberID != tc.id || res.ExpiresIn != 604800 {
			t.Fatalf("%s: got member %q expires_in %d, want %s / 604800 (7 days, the default)", tc.id, res.MemberID, res.ExpiresIn, tc.id)
		}
		claims, _, err := verifyJWTAnyKey(st.api.keys, res.Token, time.Now().Unix())
		if err != nil || claims["sub"] != tc.id || claims["scope"] != "agent" || claims["machine_id"] != tc.machine {
			t.Fatalf("%s fresh token claims %v err %v, want sub %s scope agent machine_id %s", tc.id, claims, err, tc.id, tc.machine)
		}
		if tc.id != "a-run" {
			continue
		}
		if code, body := channelCall(t, clients["m-a"], "GET", "/api/members/a-run", res.Token, ""); code != http.StatusOK {
			t.Fatalf("fresh member token through the channel: want 200, got %d %s", code, body)
		}
		// The MCP tool call's inner loopback hop inherits the channel marker,
		// so the enforce gate does not refuse it.
		mcp := `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_member","arguments":{"member_id":"a-run"}}}`
		code, body = channelCall(t, clients["m-a"], "POST", "/api/mcp", res.Token, mcp)
		var rpc struct {
			Result struct {
				IsError bool `json:"isError"`
			} `json:"result"`
			Error any `json:"error"`
		}
		if err := json.Unmarshal([]byte(body), &rpc); code != http.StatusOK || err != nil || rpc.Error != nil || rpc.Result.IsError {
			t.Fatalf("MCP get_member through the channel under enforce: want 200 and a result, got %d %s", code, body)
		}
	}

	for _, tc := range []struct{ id, machine, why string }{
		{"a-else", "m-a", "pinned to another machine"},
		{"a-moved", "m-a", "moved away; its last session there is stale"},
		{"a-off", "m-a", "not wanted online"},
		{"a-collected", "m-a", "stopped, the stop reported in the second it was asked for"},
		{"a-dismissed", "m-a", "dismissed, its stop not yet reported"},
		{"ow-released", "m-a", "released, its stop not yet reported"},
		{"m-a", "m-a", "the machine itself (a member credential is never a warden one)"},
		{"nobody", "m-a", "unknown"},
	} {
		code, body := channelCall(t, clients[tc.machine], "POST", "/api/channel/member-credential", "", `{"member_id":"`+tc.id+`"}`)
		if want := forbiddenBody(channelCredNotHereMsg); code != http.StatusForbidden || strings.TrimSpace(body) != want {
			t.Errorf("member-credential %s from %s (%s): want 403 %s, got %d %s", tc.id, tc.machine, tc.why, want, code, body)
		}
	}
}

// The trial station's case: enforce mode turned on while a member sat idle on
// a stream that came through the channel, so her credential was never swapped;
// the first thing addressed to her after that was 停止.
func TestChannelMemberCredentialLetsAMemberBeingStoppedFinishItsStop(t *testing.T) {
	st := enforceChannelStack(t)
	wardenA := putTestWarden(t, st.api, "m-a")
	putTestWarden(t, st.api, "m-b")
	for _, id := range []string{"a-stop", "a-forced"} {
		putTestMember(t, st.api, Member{ID: id, Name: id, Kind: KindStaff, Effort: "medium",
			DesiredState: DesiredStateOnline, DesiredMachineID: "m-a", RosterStatus: RosterStatusActive})
	}
	oldMember, err := st.api.mintMemberToken(Member{ID: "a-stop", DesiredMachineID: "m-a"}, 3600)
	if err != nil {
		t.Fatal(err)
	}
	keyA := newTestP256Key(t)
	registerTestMachineKey(t, st.api, "m-a", keyA)
	keyB := newTestP256Key(t)
	registerTestMachineKey(t, st.api, "m-b", keyB)
	a := channelClient(t, st.srv.URL, keyA, st.api.channelID.spki)
	b := channelClient(t, st.srv.URL, keyB, st.api.channelID.spki)

	handlersBefore := eventHandlersRunning()
	warden, hangUpWarden := openCancelableStream(t, machineStreamClient(t, st.srv.URL, keyA, st.api.channelID.spki), "https://station/api/events", wardenA)
	awaitOnline(t, st.api, "m-a")
	member, hangUpMember := openCancelableStream(t, machineStreamClient(t, st.srv.URL, keyA, st.api.channelID.spki), "https://station/api/events", oldMember)
	awaitOnline(t, st.api, "a-stop")
	// The stream handler touches the database after it reads offline; it must
	// return before the stack closes the database and removes its directory.
	t.Cleanup(func() {
		hangUpMember()
		hangUpWarden()
		awaitEventHandlersDone(t, handlersBefore)
	})

	enforceThroughChannel(t, st, a)
	if !st.api.hub.IsOnline("a-stop") {
		t.Fatal("a stream that came through the channel stays open when enforce mode turns on")
	}
	if code, _ := channelCall(t, a, "GET", "/api/members/a-stop", oldMember, ""); code != http.StatusUnauthorized {
		t.Fatalf("the idle member's credential after enforce: want 401, got %d", code)
	}

	owner := st.ownerToken(t)
	if code, body := channelCall(t, a, "POST", "/api/members/a-stop/deactivate", owner, ""); code != http.StatusOK {
		t.Fatalf("stop the idle member: want 200, got %d %s", code, body)
	}
	member.await(t, "offboard_notice", 5*time.Second)

	issue := func(c *http.Client, id string) (int, string) {
		return channelCall(t, c, "POST", "/api/channel/member-credential", "", `{"member_id":"`+id+`"}`)
	}
	if code, body := issue(b, "a-stop"); code != http.StatusForbidden || strings.TrimSpace(body) != forbiddenBody(channelCredNotHereMsg) {
		t.Errorf("a member being stopped, asked for by another machine: want 403, got %d %s", code, body)
	}
	code, body := issue(a, "a-stop")
	var res channelMemberCredentialResultDTO
	if code != http.StatusOK || json.Unmarshal([]byte(body), &res) != nil || res.MemberID != "a-stop" {
		t.Fatalf("a member being stopped, asked for by its own machine: want 200, got %d %s", code, body)
	}
	// What the listener does on the stop delta before it wakes the session.
	code, body = channelCall(t, a, "GET", "/api/members/a-stop", res.Token, "")
	if code != http.StatusOK || !strings.Contains(body, `"desired_state":"offline"`) {
		t.Fatalf("the listener's read of its own row with the fresh credential: want 200 and offline, got %d %s", code, body)
	}
	if code, body := channelCall(t, a, "POST", "/api/self/stopped", res.Token, ""); code != http.StatusOK {
		t.Fatalf("report_stopped with the fresh credential: want 200, got %d %s", code, body)
	}
	if m, err := st.dal.GetMember("a-stop"); err != nil || m == nil || m.StoppedSince <= 0 {
		t.Fatalf("after report_stopped the stop is collected: got %+v %v", m, err)
	}
	warden.await(t, `"member_id":"a-stop"`, 5*time.Second)

	if code, body := issue(a, "a-stop"); code != http.StatusForbidden || strings.TrimSpace(body) != forbiddenBody(channelCredNotHereMsg) {
		t.Errorf("a member that reported stopped: want 403, got %d %s", code, body)
	}
	if code, body := channelCall(t, a, "POST", "/api/members/a-forced/force-stop", owner, ""); code != http.StatusOK {
		t.Fatalf("force-stop: want 200, got %d %s", code, body)
	}
	if code, body := issue(a, "a-forced"); code != http.StatusForbidden || strings.TrimSpace(body) != forbiddenBody(channelCredNotHereMsg) {
		t.Errorf("a force-stopped member: want 403, got %d %s", code, body)
	}
}

func eventHandlersRunning() int {
	buf := make([]byte, 1<<22)
	for {
		n := runtime.Stack(buf, true)
		if n < len(buf) {
			return bytes.Count(buf[:n], []byte(").HandleEventsApiEventsGet("))
		}
		buf = make([]byte, 2*len(buf))
	}
}

// awaitEventHandlersDone waits until no more stream handlers run than before
// the test opened its own.
func awaitEventHandlersDone(t *testing.T, before int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for eventHandlersRunning() > before {
		if time.Now().After(deadline) {
			t.Fatal("an event stream handler is still running 5s after its client hung up")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

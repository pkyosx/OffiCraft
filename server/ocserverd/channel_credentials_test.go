package main

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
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
	if err := st.api.keys.enableChannelEnforce(st.dal); err != nil {
		t.Fatal(err)
	}
	st.api.channelEnforce.set(true)
}

// enforceThroughChannel turns enforce mode on the way the Owner does: from a
// client that has joined, through the channel.
func enforceThroughChannel(t *testing.T, st enforceStack, c *http.Client) {
	t.Helper()
	if code, body := channelCall(t, c, "POST", "/api/channel/enforce", st.ownerToken(t), ""); code != http.StatusOK {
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
	code, body = st.call(t, "POST", "/api/channel/machine-credential", res.Token, false)
	if code != http.StatusForbidden || body != channelRequiredBody {
		t.Errorf("direct machine-credential under enforce: want 403 %s, got %d %s", channelRequiredBody, code, body)
	}
	// …and by the handler while off.
	if err := st.dal.PutSetting(settingChannelEnforce, "false"); err != nil {
		t.Fatal(err)
	}
	st.api.channelEnforce.set(false)
	for _, path := range []string{"/api/channel/machine-credential", "/api/channel/member-credential"} {
		code, body = st.call(t, "POST", path, res.Token, false)
		want := forbiddenBody("this credential is only issued through the encrypted channel")
		if code != http.StatusForbidden || strings.TrimSpace(body) != want {
			t.Errorf("direct %s with enforce off: want 403 %s, got %d %s", path, want, code, body)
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
	code, body := postViaChannelSeam(t, st, "/api/channel/browser-key", st.ownerToken(t),
		`{"public_key":"`+encodeTestPublicKey(t, &bkey.PublicKey)+`"}`, false)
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
	enforceThroughChannel(t, st, bc)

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

	// Removed: a kept-alive connection is refused at its next request, a new
	// one at the handshake.
	c2 := channelClient(t, st.srv.URL, key2, st.api.channelID.spki)
	if code, _ := channelCall(t, c2, "POST", "/api/channel/machine-credential", "", ""); code != http.StatusOK {
		t.Fatalf("m-b before removal: want 200, got %d", code)
	}
	if code, body := channelCall(t, bc, "POST", "/api/channel/keys/"+reg2.ID+"/remove", st.ownerToken(t), ""); code != http.StatusOK {
		t.Fatalf("the Owner removes m-b's key: want 200, got %d %s", code, body)
	}
	code, body = channelCall(t, c2, "POST", "/api/channel/machine-credential", "", "")
	if want := forbiddenBody("channel client key refused: client key " + reg2.ID + " is revoked"); code != http.StatusForbidden || strings.TrimSpace(body) != want {
		t.Errorf("removed key on a kept-alive connection: want 403 %s, got %d %s", want, code, body)
	}
	req, _ := http.NewRequest("POST", "https://station/api/channel/machine-credential", nil)
	if resp, err := c2.Do(req); err == nil {
		resp.Body.Close()
		t.Errorf("removed key on a new connection: want the handshake refused, got HTTP %d", resp.StatusCode)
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

	for _, tc := range []struct{ id, machine, why string }{
		{"a-run", "m-a", "pinned there"},
		{"a-moved", "m-b", "pinned there, not yet connected there"},
		{"a-loose", "m-a", "unpinned, last connected there"},
		{"ow-worker", "m-a", "outsource, last connected there"},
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
		{"m-a", "m-a", "the machine itself (a member credential is never a warden one)"},
		{"nobody", "m-a", "unknown"},
	} {
		code, body := channelCall(t, clients[tc.machine], "POST", "/api/channel/member-credential", "", `{"member_id":"`+tc.id+`"}`)
		if want := forbiddenBody(channelCredNotHereMsg); code != http.StatusForbidden || strings.TrimSpace(body) != want {
			t.Errorf("member-credential %s from %s (%s): want 403 %s, got %d %s", tc.id, tc.machine, tc.why, want, code, body)
		}
	}
}

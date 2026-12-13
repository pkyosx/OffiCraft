package main

import (
	"context"
	"crypto/x509"
	"encoding/json"
	"io"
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

func TestChannelMachineCredentialRecoversAWardenAfterEnforce(t *testing.T) {
	st := enforceChannelStack(t)
	oldTok := putTestWarden(t, st.api, "m-a")
	key := newTestP256Key(t)
	registerTestMachineKey(t, st.api, "m-a", key)
	c := channelClient(t, st.srv.URL, key, st.api.channelID.spki)

	if code, body := channelCall(t, c, "GET", "/api/machines", oldTok, ""); code != http.StatusOK {
		t.Fatalf("before enforce the warden token works through the channel: want 200, got %d %s", code, body)
	}
	turnEnforceOn(t, st)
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
	if res.MachineID != "m-a" || res.ExpiresIn != int64(st.api.wardenCredLifetimeValue()) {
		t.Fatalf("got machine %q expires_in %d, want m-a / %d", res.MachineID, res.ExpiresIn, st.api.wardenCredLifetimeValue())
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
		want := `{"error":{"code":"forbidden","message":"this credential is only issued through the encrypted channel"}}`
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
	turnEnforceOn(t, st)

	// Browser key: a joined browser is not a machine.
	bkey := newTestP256Key(t)
	spki, _ := x509.MarshalPKIXPublicKey(&bkey.PublicKey)
	if err := st.dal.InsertChannelClientKey(ChannelClientKey{ID: "ck-browser", PublicKey: spki,
		Kind: channelKeyKindBrowser, Status: channelKeyStatusActive, CreatedTS: nowSecs()}); err != nil {
		t.Fatal(err)
	}
	bc := channelClient(t, st.srv.URL, bkey, st.api.channelID.spki)
	code, body := channelCall(t, bc, "POST", "/api/channel/machine-credential", "", "")
	if code != http.StatusForbidden || !strings.Contains(body, channelCredNotAMachine) {
		t.Errorf("browser key machine-credential: want 403 %q, got %d %s", channelCredNotAMachine, code, body)
	}
	code, _ = channelCall(t, bc, "POST", "/api/channel/member-credential", "", `{"member_id":"a-run"}`)
	if code != http.StatusForbidden {
		t.Errorf("browser key member-credential: want 403, got %d", code)
	}

	// Conflict: a second key tried to register for m-a; the first key gets nothing.
	c := channelClient(t, st.srv.URL, key, st.api.channelID.spki)
	if code, body := channelCall(t, c, "POST", "/api/channel/machine-credential", "", ""); code != http.StatusOK {
		t.Fatalf("before the conflict: want 200, got %d %s", code, body)
	}
	other := newTestP256Key(t)
	otherSPKI, _ := x509.MarshalPKIXPublicKey(&other.PublicKey)
	if _, verdict, err := st.dal.registerMachineChannelKey("m-a", otherSPKI, "", nowSecs()); err != nil || verdict != machineKeyConflict {
		t.Fatalf("second key: verdict %d err %v, want conflict", verdict, err)
	}
	code, body = channelCall(t, c, "POST", "/api/channel/machine-credential", "", "")
	if code != http.StatusForbidden || !strings.Contains(body, "already has a different channel key") {
		t.Errorf("conflicted machine: want 403 conflict message, got %d %s", code, body)
	}

	// Revoked: the channel itself no longer admits the key.
	c2 := channelClient(t, st.srv.URL, key2, st.api.channelID.spki)
	if code, _ := channelCall(t, c2, "POST", "/api/channel/machine-credential", "", ""); code != http.StatusOK {
		t.Fatalf("m-b before revoke: want 200, got %d", code)
	}
	if _, err := st.dal.SetChannelClientKeyStatus(reg2.ID, channelKeyStatusRevoked); err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequest("POST", "https://station/api/channel/machine-credential", nil)
	resp, err := c2.Do(req)
	if err == nil {
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden || strings.Contains(string(b), `"token"`) {
			t.Errorf("revoked key on a kept-alive connection: want 403 and no token, got %d %s", resp.StatusCode, b)
		}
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
	putTestMember(t, st.api, Member{ID: "a-off", Name: "a-off", Kind: KindStaff, Effort: "medium",
		DesiredState: DesiredStateOffline, DesiredMachineID: "m-a", RosterStatus: RosterStatusActive})
	putTestMember(t, st.api, Member{ID: "ow-worker", Name: "ow-worker", Kind: KindOutsource, Effort: "medium",
		DesiredState: DesiredStateOnline, LastMachineID: "m-a", RosterStatus: RosterStatusActive})
	oldMember, err := st.api.mintMemberToken(Member{ID: "a-run", DesiredMachineID: "m-a"}, 3600)
	if err != nil {
		t.Fatal(err)
	}
	key := newTestP256Key(t)
	registerTestMachineKey(t, st.api, "m-a", key)
	c := channelClient(t, st.srv.URL, key, st.api.channelID.spki)

	turnEnforceOn(t, st)
	if code, _ := channelCall(t, c, "GET", "/api/members/a-run", oldMember, ""); code != http.StatusUnauthorized {
		t.Fatalf("old member token after enforce: want 401, got %d", code)
	}

	for _, id := range []string{"a-run", "ow-worker"} {
		code, body := channelCall(t, c, "POST", "/api/channel/member-credential", "", `{"member_id":"`+id+`"}`)
		if code != http.StatusOK {
			t.Fatalf("member-credential %s: want 200, got %d %s", id, code, body)
		}
		var res channelMemberCredentialResultDTO
		if err := json.Unmarshal([]byte(body), &res); err != nil {
			t.Fatal(err)
		}
		if res.MemberID != id || res.ExpiresIn != st.api.agentTokenTTLValue() {
			t.Fatalf("%s: got member %q expires_in %d", id, res.MemberID, res.ExpiresIn)
		}
		claims, _, err := verifyJWTAnyKey(st.api.keys, res.Token, time.Now().Unix())
		if err != nil || claims["sub"] != id || claims["scope"] != "agent" || claims["machine_id"] != "m-a" {
			t.Fatalf("%s fresh token claims %v err %v, want sub %s scope agent machine_id m-a", id, claims, err, id)
		}
		if id != "a-run" {
			continue
		}
		if code, body := channelCall(t, c, "GET", "/api/members/a-run", res.Token, ""); code != http.StatusOK {
			t.Fatalf("fresh member token through the channel: want 200, got %d %s", code, body)
		}
		// The MCP tool call's inner loopback hop inherits the channel marker,
		// so the enforce gate does not refuse it.
		mcp := `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_member","arguments":{"member_id":"a-run"}}}`
		code, body = channelCall(t, c, "POST", "/api/mcp", res.Token, mcp)
		if code != http.StatusOK || strings.Contains(body, channelRequiredCode) || !strings.Contains(body, `"isError":false`) {
			t.Fatalf("MCP get_member through the channel under enforce: want 200 isError false, got %d %s", code, body)
		}
	}

	for _, c2 := range []struct{ id, why string }{
		{"a-else", "placed on another machine"},
		{"a-off", "not wanted online"},
		{"m-a", "the machine itself (a member credential is never a warden one)"},
		{"nobody", "unknown"},
	} {
		code, body := channelCall(t, c, "POST", "/api/channel/member-credential", "", `{"member_id":"`+c2.id+`"}`)
		if code != http.StatusForbidden || !strings.Contains(body, channelCredNotHereMsg) {
			t.Errorf("member-credential %s (%s): want 403 %q, got %d %s", c2.id, c2.why, channelCredNotHereMsg, code, body)
		}
	}
}

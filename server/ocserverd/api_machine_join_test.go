package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/coder/websocket"
)

const (
	testWardenMacSHA   = "24964ac2f4a5d2f9b95149c4ba99cfd949acc6463259e363e6b11142337637ea" // sha256("warden-mac")
	testWardenLinuxSHA = "d41a1d9c85863b15671f4f04f5ac717f5316892475878cc026b1055d37b78030" // sha256("warden-linux-amd64")
)

func joinStack(t *testing.T) enforceStack {
	t.Helper()
	st := enforceChannelStack(t)
	st.api.bindist = fstest.MapFS{
		"darwin-arm64/ocwarden": {Data: []byte("warden-mac")},
		"linux-amd64/ocwarden":  {Data: []byte("warden-linux-amd64")},
	}
	return st
}

// joinClient is the warden's join half: WebSocket to /api/channel, TLS 1.3
// offering only the join protocol, the server key pinned in full.
func joinClient(t *testing.T, stationURL string, key *ecdsa.PrivateKey, pinnedSPKI []byte, alpn string) *http.Client {
	t.Helper()
	cert, err := selfSignedChannelCert(key, "new-machine")
	if err != nil {
		t.Fatal(err)
	}
	conf := &tls.Config{
		MinVersion:         tls.VersionTLS13,
		InsecureSkipVerify: true, // replaced by the full-key comparison below
		NextProtos:         []string{alpn},
		Certificates:       []tls.Certificate{cert},
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 || !bytes.Equal(cs.PeerCertificates[0].RawSubjectPublicKeyInfo, pinnedSPKI) {
				return errors.New("server identity mismatch")
			}
			return nil
		},
	}
	wsURL := "ws" + strings.TrimPrefix(stationURL, "http") + "/api/channel"
	tr := &http.Transport{
		DisableKeepAlives: true,
		DialTLSContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			c, _, err := websocket.Dial(ctx, wsURL, nil)
			if err != nil {
				return nil, err
			}
			tc := tls.Client(websocket.NetConn(context.Background(), c, websocket.MessageBinary), conf)
			if err := tc.HandshakeContext(ctx); err != nil {
				tc.Close()
				return nil, err
			}
			return tc, nil
		},
	}
	t.Cleanup(tr.CloseIdleConnections)
	return &http.Client{Transport: tr, Timeout: 10 * time.Second}
}

func joinWith(t *testing.T, st enforceStack, key *ecdsa.PrivateKey, code string) (int, string) {
	t.Helper()
	c := joinClient(t, st.srv.URL, key, st.api.channelID.spki, channelJoinALPN)
	return channelCall(t, c, "POST", channelJoinPath, "", `{"join_code":"`+code+`","label":"new-box"}`)
}

// postViaChannelSeam is a direct request; viaChannel marks it as if it came through the
// channel (the enforce stack's test seam) for the browser-side routes.
func postViaChannelSeam(t *testing.T, st enforceStack, path, token, body string, viaChannel bool) (int, string) {
	t.Helper()
	req, _ := http.NewRequest("POST", st.srv.URL+path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if viaChannel {
		req.Header.Set(testViaChannelHeader, "1")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, strings.TrimSpace(string(b))
}

func mintInstallCommand(t *testing.T, st enforceStack, body string) MachineInstallCommandResultDTO {
	t.Helper()
	code, raw := postViaChannelSeam(t, st, "/api/machines/install-command", st.ownerToken(t), body, true)
	if code != http.StatusOK {
		t.Fatalf("install-command %s: want 200, got %d %s", body, code, raw)
	}
	var out MachineInstallCommandResultDTO
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestInstallCommandPinsServerKeyAndWardenHashesAndAJoinCodeJoinsANewMachine(t *testing.T) {
	st := joinStack(t)
	res := mintInstallCommand(t, st, `{"display_name":"Lab box"}`)

	if res.ServerKeySha256 != channelKeyFingerprint(st.api.channelID.spki) || len(res.ServerKeySha256) != 64 {
		t.Errorf("server_key_sha256 = %q, want the 64-hex SHA-256 of the full identity SPKI", res.ServerKeySha256)
	}
	wantHashes := map[string]string{"darwin-arm64": testWardenMacSHA, "linux-amd64": testWardenLinuxSHA}
	if len(res.WardenSha256) != 2 || res.WardenSha256["darwin-arm64"] != testWardenMacSHA || res.WardenSha256["linux-amd64"] != testWardenLinuxSHA {
		t.Errorf("warden_sha256 = %v, want %v", res.WardenSha256, wantHashes)
	}
	if res.ExpiresIn != 600 || !strings.HasPrefix(res.MachineId, "m-") {
		t.Errorf("expires_in %d machine %q, want 600 / m-…", res.ExpiresIn, res.MachineId)
	}
	wantCmd := "sh -c 'set -eu; B=" + st.srv.URL + "; K=" + res.ServerKeySha256 + "; C=" + res.JoinCode + "; " +
		`case "$(uname -s)-$(uname -m)" in ` +
		`Darwin-arm64) O=darwin A=arm64 H=` + testWardenMacSHA + `;; ` +
		`Linux-x86_64|Linux-amd64) O=linux A=amd64 H=` + testWardenLinuxSHA + `;; ` +
		`*) echo "OffiCraft: no warden for $(uname -s) $(uname -m)" >&2; exit 1;; esac; ` +
		`D=$(mktemp -d); curl -fsSL "$B/api/warden/binary?os=$O&arch=$A" -o "$D/ocwarden"; ` +
		`S=$( (shasum -a 256 "$D/ocwarden" 2>/dev/null || sha256sum "$D/ocwarden") | cut -d" " -f1); ` +
		`if [ "$S" != "$H" ]; then echo "OffiCraft: the downloaded warden does not match the hash in this command; NOT running it" >&2; rm -rf "$D"; exit 1; fi; ` +
		`chmod +x "$D/ocwarden"; R=0; "$D/ocwarden" install --force --base "$B" --server-key "$K" --join-code "$C" || R=$?; rm -rf "$D"; exit $R'`
	if res.Command != wantCmd {
		t.Errorf("command:\n got %s\nwant %s", res.Command, wantCmd)
	}

	key := newTestP256Key(t)
	code, body := joinWith(t, st, key, res.JoinCode)
	if code != http.StatusOK {
		t.Fatalf("join with a valid code: want 200, got %d %s", code, body)
	}
	var joined machineClaimResultDTO
	if err := json.Unmarshal([]byte(body), &joined); err != nil {
		t.Fatal(err)
	}
	if joined.MachineID != res.MachineId {
		t.Fatalf("joined machine %q, want %q", joined.MachineID, res.MachineId)
	}
	spki, _ := x509.MarshalPKIXPublicKey(&key.PublicKey)
	k, err := st.dal.GetChannelClientKeyByPublicKey(spki)
	if err != nil || k == nil || k.MachineID != res.MachineId || k.Status != "active" || k.Kind != "machine" || k.Label != "new-box" {
		t.Fatalf("registered key: %+v err %v, want active machine key for %s labelled new-box", k, err, res.MachineId)
	}
	// The warden can now use the ordinary channel with that key and token.
	c := channelClient(t, st.srv.URL, key, st.api.channelID.spki)
	if code, body := channelCall(t, c, "GET", "/api/machines", joined.Token, ""); code != http.StatusOK {
		t.Fatalf("joined warden through the channel: want 200, got %d %s", code, body)
	}

	// The code is spent.
	key2 := newTestP256Key(t)
	if code, body := joinWith(t, st, key2, res.JoinCode); code != http.StatusUnauthorized ||
		body != `{"error":{"code":"unauthorized","message":"`+claimCodeDeniedMsg+`"}}` {
		t.Errorf("reused join code: want 401 denied, got %d %s", code, body)
	}
}

func TestChannelJoinRefusesWrongExpiredAndLegacyCodesAndDirectRequests(t *testing.T) {
	st := joinStack(t)
	putTestWarden(t, st.api, "m-a")
	key := newTestP256Key(t)
	denied := `{"error":{"code":"unauthorized","message":"` + claimCodeDeniedMsg + `"}}`

	if code, body := joinWith(t, st, key, "not-a-code"); code != http.StatusUnauthorized || body != denied {
		t.Errorf("wrong code: want 401 %s, got %d %s", denied, code, body)
	}
	expired, err := st.api.channelJoinCodes.mint("m-a", time.Now().Add(-601*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if code, body := joinWith(t, st, key, expired); code != http.StatusUnauthorized || body != denied {
		t.Errorf("expired code: want 401, got %d %s", code, body)
	}
	// A legacy claim code (mintable by admin agents, sent in plaintext by
	// install.sh) is not a join code…
	claim, _ := st.api.machineClaims.mint("m-a", time.Now())
	if code, body := joinWith(t, st, key, claim); code != http.StatusUnauthorized || body != denied {
		t.Errorf("legacy claim code on channel-join: want 401, got %d %s", code, body)
	}
	// …and a join code is not a claim code.
	join, _ := st.api.channelJoinCodes.mint("m-a", time.Now())
	if code, _ := postViaChannelSeam(t, st, "/api/machines/claim", "", `{"code":"`+join+`"}`, false); code != http.StatusUnauthorized {
		t.Errorf("join code on /api/machines/claim: want 401, got %d", code)
	}
	// Direct: the handler refuses (enforce off), the gate refuses (enforce on).
	code, body := postViaChannelSeam(t, st, channelJoinPath, "", `{"join_code":"`+join+`"}`, false)
	if want := `{"error":{"code":"forbidden","message":"` + channelJoinDirectMsg + `"}}`; code != http.StatusForbidden || body != want {
		t.Errorf("direct channel-join: want 403 %s, got %d %s", want, code, body)
	}
	// An ordinary channel connection (registered key, not a join connection)
	// cannot join either.
	other := newTestP256Key(t)
	registerTestMachineKey(t, st.api, "m-a", other)
	c := channelClient(t, st.srv.URL, other, st.api.channelID.spki)
	if code, _ := channelCall(t, c, "POST", channelJoinPath, "", `{"join_code":"`+join+`"}`); code != http.StatusForbidden {
		t.Errorf("channel-join on an ordinary channel connection: want 403, got %d", code)
	}
	turnEnforceOn(t, st)
	if code, body := postViaChannelSeam(t, st, channelJoinPath, "", `{"join_code":"`+join+`"}`, false); code != http.StatusForbidden || body != channelRequiredBody {
		t.Errorf("direct channel-join under enforce: want 403 %s, got %d %s", channelRequiredBody, code, body)
	}
	// None of the refusals above spent the code.
	if code, body := joinWith(t, st, key, join); code != http.StatusOK {
		t.Errorf("the untouched join code under enforce: want 200, got %d %s", code, body)
	}
}

func TestAnUnknownKeyReachesNothingButTheJoinRoute(t *testing.T) {
	st := joinStack(t)
	ownerTok := st.ownerToken(t)
	key := newTestP256Key(t)

	// Ordinary protocol: the handshake itself fails.
	c := channelClient(t, st.srv.URL, key, st.api.channelID.spki)
	req, _ := http.NewRequest("GET", "https://station/api/health", nil)
	if resp, err := c.Do(req); err == nil {
		resp.Body.Close()
		t.Fatalf("unknown key on an ordinary connection: want handshake failure, got HTTP %d", resp.StatusCode)
	}
	// Join protocol: in, but confined to the join route, whatever it carries.
	jc := joinClient(t, st.srv.URL, key, st.api.channelID.spki, channelJoinALPN)
	want := `{"error":{"code":"forbidden","message":"a join connection can only join: POST /api/machines/channel-join"}}`
	for _, probe := range []struct{ method, path, body string }{
		{"GET", "/api/machines", ""},
		{"GET", "/api/health", ""},
		{"POST", "/api/machines/install-command", `{"display_name":"x"}`},
		{"POST", "/api/channel/machine-credential", ""},
		{"GET", channelJoinPath, ""},
		{"POST", channelJoinPath + "/", `{"join_code":"x"}`},
	} {
		code, body := channelCall(t, jc, probe.method, probe.path, ownerTok, probe.body)
		if code != http.StatusForbidden || strings.TrimSpace(body) != want {
			t.Errorf("%s %s on a join connection: want 403 %s, got %d %s", probe.method, probe.path, want, code, body)
		}
	}
	// A wrong pinned server key never gets as far as sending the code.
	wrong := newTestP256Key(t)
	wrongSPKI, _ := x509.MarshalPKIXPublicKey(&wrong.PublicKey)
	bad := joinClient(t, st.srv.URL, key, wrongSPKI, channelJoinALPN)
	req, _ = http.NewRequest("POST", "https://station"+channelJoinPath, strings.NewReader(`{"join_code":"x"}`))
	if resp, err := bad.Do(req); err == nil || !strings.Contains(err.Error(), "server identity mismatch") {
		if resp != nil {
			resp.Body.Close()
		}
		t.Errorf("join pinned to another key: want server identity mismatch, got %v", err)
	}
}

func TestInstallCommandIsOwnerOnlyNotAnMCPToolAndNeedsTheChannelUnderEnforce(t *testing.T) {
	st := joinStack(t)
	putTestMember(t, st.api, Member{ID: "a-admin", Name: "a-admin", Kind: KindStaff, RoleKey: "assistant",
		Effort: "medium", DesiredState: DesiredStateOffline, RosterStatus: RosterStatusActive})
	adminTok, err := st.api.mintAgentToken("a-admin", "", 3600)
	if err != nil {
		t.Fatal(err)
	}
	if code, body := postViaChannelSeam(t, st, "/api/machines/install-command", adminTok, `{"display_name":"x"}`, true); code != http.StatusForbidden {
		t.Errorf("admin agent install-command: want 403, got %d %s", code, body)
	}
	wardenTok := putTestWarden(t, st.api, "m-a")
	if code, _ := postViaChannelSeam(t, st, "/api/machines/install-command", wardenTok, `{"machine_id":"m-a"}`, true); code != http.StatusForbidden {
		t.Errorf("warden install-command: want 403, got %d", code)
	}
	for _, spec := range specsFor(st.api) {
		if (spec.Path == "/api/machines/install-command" || spec.Path == channelJoinPath) && !spec.MCPExclude {
			t.Errorf("%s %s must be MCP-excluded", spec.Method, spec.Path)
		}
	}
	for _, body := range []string{`{}`, `{"display_name":"x","machine_id":"m-a"}`, `{"display_name":"  "}`} {
		code, raw := postViaChannelSeam(t, st, "/api/machines/install-command", st.ownerToken(t), body, true)
		if want := `{"error":{"code":"validation_error","message":"` + installCommandOneTargetMsg + `"}}`; code != http.StatusUnprocessableEntity || raw != want {
			t.Errorf("install-command %s: want 422 %s, got %d %s", body, want, code, raw)
		}
	}
	// Enforce off: a direct owner request is fine (coexists with the old flow).
	if code, body := postViaChannelSeam(t, st, "/api/machines/install-command", st.ownerToken(t), `{"machine_id":"m-a"}`, false); code != http.StatusOK {
		t.Errorf("direct owner install-command, enforce off: want 200, got %d %s", code, body)
	}
	turnEnforceOn(t, st)
	ownerTok := st.ownerToken(t)
	if code, body := postViaChannelSeam(t, st, "/api/machines/install-command", ownerTok, `{"machine_id":"m-a"}`, false); code != http.StatusForbidden || body != channelRequiredBody {
		t.Errorf("direct owner install-command under enforce: want 403 %s, got %d %s", channelRequiredBody, code, body)
	}
	code, body := st.call(t, "GET", "/api/machines/m-a/boot-command", ownerTok, true)
	if want := `{"error":{"code":"conflict","message":"` + bootCommandUnderEnforceMsg + `"}}`; code != http.StatusConflict || strings.TrimSpace(body) != want {
		t.Errorf("old boot-command under enforce: want 409 %s, got %d %s", want, code, body)
	}
	res := mintInstallCommand(t, st, `{"display_name":"after enforce"}`)
	key := newTestP256Key(t)
	if code, body := joinWith(t, st, key, res.JoinCode); code != http.StatusOK {
		t.Fatalf("join under enforce: want 200, got %d %s", code, body)
	}
}

func TestAMachineWithARemovedOrConflictedKeyRejoinsWithAFreshCode(t *testing.T) {
	st := joinStack(t)
	putTestWarden(t, st.api, "m-a")
	putTestWarden(t, st.api, "m-b")
	oldA := newTestP256Key(t)
	ka := registerTestMachineKey(t, st.api, "m-a", oldA)
	oldB := newTestP256Key(t)
	kb := registerTestMachineKey(t, st.api, "m-b", oldB)
	turnEnforceOn(t, st)

	// m-a: its key was removed by the Owner.
	if _, err := st.dal.SetChannelClientKeyStatus(ka.ID, channelKeyStatusRevoked); err != nil {
		t.Fatal(err)
	}
	// m-b: two keys tried to register.
	intruder := newTestP256Key(t)
	intruderSPKI, _ := x509.MarshalPKIXPublicKey(&intruder.PublicKey)
	if _, v, err := st.dal.registerMachineChannelKey("m-b", intruderSPKI, "", nowSecs()); err != nil || v != machineKeyConflict {
		t.Fatalf("conflict setup: verdict %d err %v", v, err)
	}
	if s, _ := st.api.machineChannelState("m-b"); s != "conflict" {
		t.Fatalf("m-b state %q, want conflict", s)
	}

	for _, m := range []struct {
		id  string
		old *ecdsa.PrivateKey
	}{{"m-a", oldA}, {"m-b", oldB}} {
		res := mintInstallCommand(t, st, `{"machine_id":"`+m.id+`"}`)
		if res.MachineId != m.id {
			t.Fatalf("install-command for %s answered machine %q", m.id, res.MachineId)
		}
		// Reusing the old key is refused: a reinstall makes a fresh one.
		if code, body := joinWith(t, st, m.old, res.JoinCode); code != http.StatusConflict {
			t.Errorf("%s rejoin with its old key: want 409, got %d %s", m.id, code, body)
		}
		res = mintInstallCommand(t, st, `{"machine_id":"`+m.id+`"}`)
		fresh := newTestP256Key(t)
		code, body := joinWith(t, st, fresh, res.JoinCode)
		if code != http.StatusOK {
			t.Fatalf("%s rejoin: want 200, got %d %s", m.id, code, body)
		}
		var joined machineClaimResultDTO
		_ = json.Unmarshal([]byte(body), &joined)
		if s, _ := st.api.machineChannelState(m.id); s != "joined" {
			t.Errorf("%s state after rejoin %q, want joined", m.id, s)
		}
		c := channelClient(t, st.srv.URL, fresh, st.api.channelID.spki)
		if code, body := channelCall(t, c, "GET", "/api/machines", joined.Token, ""); code != http.StatusOK {
			t.Errorf("%s through the channel after rejoin: want 200, got %d %s", m.id, code, body)
		}
	}
	if k, _ := st.dal.GetChannelClientKey(kb.ID); k == nil || k.Status != channelKeyStatusRevoked {
		t.Errorf("m-b's earlier key after rejoin: %+v, want revoked", k)
	}
	if k, _ := st.dal.GetChannelClientKey(ka.ID); k == nil || k.Status != channelKeyStatusRevoked {
		t.Errorf("m-a's removed key after rejoin: %+v, want still revoked", k)
	}
}

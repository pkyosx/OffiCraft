package main

import (
	"bytes"
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os/exec"
	"regexp"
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
func joinClient(t *testing.T, stationURL string, key crypto.Signer, pinnedSPKI []byte, alpn string) *http.Client {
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

// postDirect is a JSON POST on a direct connection, not through the channel.
func postDirect(t *testing.T, st enforceStack, path, token, body string) (int, string) {
	t.Helper()
	req, _ := http.NewRequest("POST", st.srv.URL+path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, strings.TrimSpace(string(b))
}

// mintInstallCommand asks for an install command the way the console does:
// the owner, from a joined browser, through the channel.
func mintInstallCommand(t *testing.T, st enforceStack, browser *http.Client, body string) MachineInstallCommandResultDTO {
	t.Helper()
	code, raw := channelCall(t, browser, "POST", "/api/machines/install-command", st.ownerToken(t), body)
	if code != http.StatusOK {
		t.Fatalf("install-command %s: want 200, got %d %s", body, code, raw)
	}
	var out MachineInstallCommandResultDTO
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// ownerBrowser is a browser the Owner has joined through the browser-key
// route, ready to talk through the channel.
const forbiddenOwnerOnlyBody = `{"error":{"code":"forbidden","message":"principal not permitted"}}`

func conflictBody(msg string) string {
	return `{"error":{"code":"conflict","message":"` + msg + `"}}`
}

func ownerBrowser(t *testing.T, st enforceStack) *http.Client {
	t.Helper()
	key := newTestP256Key(t)
	code, body := postDirect(t, st, "/api/channel/browser-key", st.ownerToken(t),
		`{"public_key":"`+encodeTestPublicKey(t, &key.PublicKey)+`"}`)
	if code != http.StatusOK {
		t.Fatalf("register a browser key: want 200, got %d %s", code, body)
	}
	return channelClient(t, st.srv.URL, key, st.api.channelID.spki)
}

func TestInstallCommandPinsServerKeyAndWardenHashesAndAJoinCodeJoinsANewMachine(t *testing.T) {
	st := joinStack(t)
	res := mintInstallCommand(t, st, ownerBrowser(t, st), `{"display_name":"Lab box"}`)

	sum := sha256.Sum256(st.api.channelID.spki)
	wantKey := hex.EncodeToString(sum[:])
	if res.ServerKeySha256 != wantKey {
		t.Errorf("server_key_sha256 = %q, want %q (SHA-256 of the full identity SPKI)", res.ServerKeySha256, wantKey)
	}
	wantHashes := map[string]string{"darwin-arm64": testWardenMacSHA, "linux-amd64": testWardenLinuxSHA}
	if len(res.WardenSha256) != 2 || res.WardenSha256["darwin-arm64"] != testWardenMacSHA || res.WardenSha256["linux-amd64"] != testWardenLinuxSHA {
		t.Errorf("warden_sha256 = %v, want %v", res.WardenSha256, wantHashes)
	}
	if res.ExpiresIn != 600 || !regexp.MustCompile(`^m-[0-9a-f]{12}$`).MatchString(res.MachineId) {
		t.Errorf("expires_in %d machine %q, want 600 / m-<12 hex>", res.ExpiresIn, res.MachineId)
	}
	// The address is the one the request named: the channel client's https://station.
	wantCmd := "sh -c 'set -eu; B=https://station; K=" + wantKey + "; C=" + res.JoinCode + "; " +
		`case "$(uname -s)-$(uname -m)" in ` +
		`Darwin-arm64) O=darwin A=arm64 H=` + testWardenMacSHA + `;; ` +
		`Linux-x86_64|Linux-amd64) O=linux A=amd64 H=` + testWardenLinuxSHA + `;; ` +
		`*) echo "OffiCraft: no warden for $(uname -s) $(uname -m)" >&2; exit 1;; esac; ` +
		`if ! command -v tmux >/dev/null 2>&1; then ` +
		`if command -v brew >/dev/null 2>&1; then echo "tmux not found — installing it with Homebrew..."; brew install tmux </dev/null || true; ` +
		`elif command -v apt-get >/dev/null 2>&1; then P=sudo; if [ "$(id -u)" = 0 ]; then P=; fi; ` +
		`echo "tmux not found — installing it with apt-get (sudo may ask for your Linux user password)..."; ` +
		`$P sh -c "apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq tmux" </dev/null >/dev/null || true; fi; fi; ` +
		`for T in tmux curl; do if ! command -v "$T" >/dev/null 2>&1; then ` +
		`echo "Error: $T is required, please install it first" >&2; ` +
		`echo "Fix: install it, then run this command again (its join code was not used):" >&2; ` +
		`echo "  macOS:  brew install $T" >&2; ` +
		`echo "  Linux:  sudo apt-get install -y $T (or your distro package manager)" >&2; exit 1; fi; done; ` +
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
		body != `{"error":{"code":"unauthorized","message":"`+joinCodeDeniedMsg+`"}}` {
		t.Errorf("reused join code: want 401 denied, got %d %s", code, body)
	}
}

func TestChannelJoinRefusesWrongExpiredAndLegacyCodesAndDirectRequests(t *testing.T) {
	st := joinStack(t)
	putTestWarden(t, st.api, "m-a")
	key := newTestP256Key(t)
	denied := `{"error":{"code":"unauthorized","message":"` + joinCodeDeniedMsg + `"}}`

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
	code, raw := st.call(t, "GET", "/api/machines/m-a/boot-command", st.ownerToken(t))
	var boot bootCommandResultDTO
	if err := json.Unmarshal([]byte(raw), &boot); code != http.StatusOK || err != nil || boot.ClaimCode == "" {
		t.Fatalf("boot-command: want 200 with a claim code, got %d %s", code, raw)
	}
	if code, body := joinWith(t, st, key, boot.ClaimCode); code != http.StatusUnauthorized || body != denied {
		t.Errorf("legacy claim code on channel-join: want 401, got %d %s", code, body)
	}
	// …and a join code is not a claim code.
	browser := ownerBrowser(t, st)
	join := mintInstallCommand(t, st, browser, `{"machine_id":"m-a"}`).JoinCode
	claimDenied := `{"error":{"code":"unauthorized","message":"` + claimCodeDeniedMsg + `"}}`
	if code, body := postDirect(t, st, "/api/machines/claim", "", `{"code":"`+join+`"}`); code != http.StatusUnauthorized || body != claimDenied {
		t.Errorf("join code on /api/machines/claim: want 401 %s, got %d %s", claimDenied, code, body)
	}
	// Direct: the handler refuses (enforce off), the gate refuses (enforce on).
	code, body := postDirect(t, st, channelJoinPath, "", `{"join_code":"`+join+`"}`)
	if want := `{"error":{"code":"conflict","message":"a join code is only accepted inside a join connection of the encrypted channel"}}`; code != http.StatusConflict || body != want {
		t.Errorf("direct channel-join: want 409 %s, got %d %s", want, code, body)
	}
	// An ordinary channel connection (registered key, not a join connection)
	// cannot join either.
	other := newTestP256Key(t)
	registerTestMachineKey(t, st.api, "m-a", other)
	c := channelClient(t, st.srv.URL, other, st.api.channelID.spki)
	if code, body := channelCall(t, c, "POST", channelJoinPath, "", `{"join_code":"`+join+`"}`); code != http.StatusConflict ||
		strings.TrimSpace(body) != conflictBody(channelJoinDirectMsg) {
		t.Errorf("channel-join on an ordinary channel connection: want 409 %s, got %d %s", conflictBody(channelJoinDirectMsg), code, body)
	}
	enforceThroughChannel(t, st, browser)
	if code, body := postDirect(t, st, channelJoinPath, "", `{"join_code":"`+join+`"}`); code != http.StatusForbidden || body != channelRequiredBody {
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
	want := `{"error":{"code":"forbidden","message":"a join connection can only join: POST /api/machines/channel-join, /api/channel/join/passkey/start or /api/channel/join/passkey/finish"}}`
	for _, probe := range []struct{ method, path, body string }{
		{"GET", "/api/machines", ""},
		{"GET", "/api/health", ""},
		{"POST", "/api/machines/install-command", `{"display_name":"x"}`},
		{"POST", "/api/channel/machine-credential", ""},
		{"GET", channelJoinPath, ""},
		{"POST", channelJoinPath + "/", `{"join_code":"x"}`},
		{"POST", "/api/channel/join/start", `{"ke1":"AAAA"}`},
		{"POST", "/api/channel/join/finish", `{"join_id":"x","ke3":"AAAA","sealed":"AAAA"}`},
		{"POST", "/api/login", `{"password":"x"}`},
		{"POST", "/api/auth/passkey-login/begin", ""},
		{"GET", "/api/channel/join/passkey/start", ""},
		{"POST", "/api/channel/join/passkey%2Fstart", ""},
		{"POST", "/api/channel/join/passkey/start/", ""},
		{"POST", "/api/channel/join/%70asskey/finish", `{"join_id":"x","credential":{}}`},
	} {
		code, body := channelCall(t, jc, probe.method, probe.path, ownerTok, probe.body)
		if code != http.StatusForbidden || strings.TrimSpace(body) != want {
			t.Errorf("%s %s on a join connection: want 403 %s, got %d %s", probe.method, probe.path, want, code, body)
		}
	}
	// The passkey join's two routes are reached (enforce mode is off here).
	enforceOff := `{"error":{"code":"conflict","message":"` + channelPasskeyJoinEnforceOffMsg + `"}}`
	for _, path := range []string{"/api/channel/join/passkey/start", "/api/channel/join/passkey/finish"} {
		if code, body := channelCall(t, jc, "POST", path, "", `{"join_id":"x","credential":{}}`); code != http.StatusConflict || strings.TrimSpace(body) != enforceOff {
			t.Errorf("POST %s on a join connection: want 409 %s, got %d %s", path, enforceOff, code, body)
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
	wardenTok := putTestWarden(t, st.api, "m-a")
	browser := ownerBrowser(t, st)
	for _, caller := range []struct{ who, token string }{{"admin agent", adminTok}, {"warden", wardenTok}} {
		code, body := channelCall(t, browser, "POST", "/api/machines/install-command", caller.token, `{"machine_id":"m-a"}`)
		if want := forbiddenOwnerOnlyBody; code != http.StatusForbidden || body != want {
			t.Errorf("%s install-command: want 403 %s, got %d %s", caller.who, want, code, body)
		}
	}
	for _, spec := range specsFor(st.api) {
		if (spec.Path == "/api/machines/install-command" || spec.Path == channelJoinPath) && !spec.MCPExclude {
			t.Errorf("%s %s must be MCP-excluded", spec.Method, spec.Path)
		}
	}
	for _, body := range []string{`{}`, `{"display_name":"x","machine_id":"m-a"}`, `{"display_name":"  "}`} {
		code, raw := channelCall(t, browser, "POST", "/api/machines/install-command", st.ownerToken(t), body)
		if want := `{"error":{"code":"validation_error","message":"` + installCommandOneTargetMsg + `"}}`; code != http.StatusUnprocessableEntity || raw != want {
			t.Errorf("install-command %s: want 422 %s, got %d %s", body, want, code, raw)
		}
	}
	// Enforce off: a direct owner request is fine (coexists with the old flow).
	code, raw := postDirect(t, st, "/api/machines/install-command", st.ownerToken(t), `{"machine_id":"m-a"}`)
	var direct MachineInstallCommandResultDTO
	if err := json.Unmarshal([]byte(raw), &direct); code != http.StatusOK || err != nil || direct.MachineId != "m-a" {
		t.Errorf("direct owner install-command, enforce off: want 200 for m-a, got %d %s", code, raw)
	}
	enforceThroughChannel(t, st, browser)
	ownerTok := st.ownerToken(t)
	if code, body := postDirect(t, st, "/api/machines/install-command", ownerTok, `{"machine_id":"m-a"}`); code != http.StatusForbidden || body != channelRequiredBody {
		t.Errorf("direct owner install-command under enforce: want 403 %s, got %d %s", channelRequiredBody, code, body)
	}
	code, body := channelCall(t, browser, "GET", "/api/machines/m-a/boot-command", ownerTok, "")

	if want := `{"error":{"code":"conflict","message":"` + bootCommandUnderEnforceMsg + `"}}`; code != http.StatusConflict || strings.TrimSpace(body) != want {
		t.Errorf("old boot-command under enforce: want 409 %s, got %d %s", want, code, body)
	}
	res := mintInstallCommand(t, st, browser, `{"display_name":"after enforce"}`)
	key := newTestP256Key(t)
	if code, body := joinWith(t, st, key, res.JoinCode); code != http.StatusOK {
		t.Fatalf("join under enforce: want 200, got %d %s", code, body)
	}
}

func TestAMachineWithARevokedOrConflictedKeyRejoinsWithAFreshCode(t *testing.T) {
	st := joinStack(t)
	putTestWarden(t, st.api, "m-a")
	putTestWarden(t, st.api, "m-b")
	oldA := newTestP256Key(t)
	ka := registerTestMachineKey(t, st.api, "m-a", oldA)
	oldB := newTestP256Key(t)
	kb := registerTestMachineKey(t, st.api, "m-b", oldB)

	// m-a: its key was revoked, and its warden presents that key again: it
	// stays red as revoked.
	revokeTestChannelKey(t, st.api, ka.ID)
	tokA, err := st.api.mintWardenToken(Member{ID: "m-a", Kind: KindWarden})
	if err != nil {
		t.Fatal(err)
	}
	if code, body := registerChannelKey(t, st.api, tokA, `{"public_key":"`+encodeTestPublicKey(t, &oldA.PublicKey)+`"}`); code != http.StatusConflict || body != channelKeyConflictBody {
		t.Fatalf("m-a's revoked key again: want 409 %s, got %d %s", channelKeyConflictBody, code, body)
	}
	if s, _ := st.dal.machineChannelState("m-a"); s != channelMachineRevoked {
		t.Fatalf("m-a state %q, want revoked", s)
	}
	// m-b: two keys tried to register.
	intruder := newTestP256Key(t)
	tokB, err := st.api.mintWardenToken(Member{ID: "m-b", Kind: KindWarden})
	if err != nil {
		t.Fatal(err)
	}
	if code, body := registerChannelKey(t, st.api, tokB, `{"public_key":"`+encodeTestPublicKey(t, &intruder.PublicKey)+`"}`); code != http.StatusConflict {
		t.Fatalf("second key for m-b: want 409, got %d %s", code, body)
	}
	if s, _ := st.dal.machineChannelState("m-b"); s != "conflict" {
		t.Fatalf("m-b state %q, want conflict", s)
	}
	browser := ownerBrowser(t, st)
	// The marked machines hold back the console's switch; the host's does not wait.
	turnEnforceOn(t, st)

	keyInUse := "this client key is already registered to another identity; run the install command again so the warden makes a fresh key"
	for _, m := range []struct {
		id  string
		old *ecdsa.PrivateKey
	}{{"m-a", oldA}, {"m-b", oldB}} {
		res := mintInstallCommand(t, st, browser, `{"machine_id":"`+m.id+`"}`)
		if res.MachineId != m.id {
			t.Fatalf("install-command for %s answered machine %q", m.id, res.MachineId)
		}
		// Reusing the old key is refused: a reinstall makes a fresh one.
		if code, body := joinWith(t, st, m.old, res.JoinCode); code != http.StatusConflict || body != conflictBody(keyInUse) {
			t.Errorf("%s rejoin with its old key: want 409 %s, got %d %s", m.id, conflictBody(keyInUse), code, body)
		}
		res = mintInstallCommand(t, st, browser, `{"machine_id":"`+m.id+`"}`)
		fresh := newTestP256Key(t)
		code, body := joinWith(t, st, fresh, res.JoinCode)
		if code != http.StatusOK {
			t.Fatalf("%s rejoin: want 200, got %d %s", m.id, code, body)
		}
		var joined machineClaimResultDTO
		_ = json.Unmarshal([]byte(body), &joined)
		if s, _ := st.dal.machineChannelState(m.id); s != "joined" {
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

// fakeDownloadedWarden is what the curl stub below saves as the warden: it
// records its arguments in $HOME/warden.log. Its SHA-256 is fakeDownloadedWardenSHA.
const (
	fakeDownloadedWarden    = "#!/bin/sh\nprintf \"%s\" \"$*\" >\"$HOME/warden.log\"\n"
	fakeDownloadedWardenSHA = "b37818a3f31ec8bf572e2f484bc06dd02345c35e43fcea3b04d6d619edb60736"
)

// installCommandStubs answers curl with fakeDownloadedWarden (logging each
// call) and passes the tools the command uses through to the host's own, so
// they still resolve when a test empties PATH down to the stub directory.
func installCommandStubs(t *testing.T) map[string]string {
	t.Helper()
	stubs := map[string]string{
		"curl": "#!/bin/sh\nprintf '%s\\n' \"$*\" >>\"$BIN/../curl.log\"\n" +
			"while [ $# -gt 0 ]; do if [ \"$1\" = -o ]; then cat >\"$2\" <<'W'\n" + fakeDownloadedWarden + "W\nfi; shift; done\n",
	}
	for _, tool := range []string{"mktemp", "cut", "rm", "cat", "shasum", "sha256sum"} {
		if p, err := exec.LookPath(tool); err == nil {
			stubs[tool] = "#!/bin/sh\nexec " + p + " \"$@\"\n"
		}
	}
	return stubs
}

func TestInstallCommandInstallsOrDemandsTmuxBeforeFetchingTheWarden(t *testing.T) {
	const key = "1111111111111111111111111111111111111111111111111111111111111111"
	cmd := buildChannelInstallCommand("https://station", key, "code-1", "", map[string]string{"linux-amd64": fakeDownloadedWardenSHA, "darwin-arm64": fakeDownloadedWardenSHA})
	wantWarden := "install --force --base https://station --server-key " + key + " --join-code code-1"
	installsTmux := "#!/bin/sh\necho \"$(basename \"$0\") $*\" >>\"$BIN/installer.log\"\n" +
		"case \"$*\" in *install*tmux*) printf '#!/bin/sh\\n' >\"$BIN/tmux\"; chmod +x \"$BIN/tmux\" ;; esac\n"
	with := func(extra map[string]string) map[string]string {
		m := installCommandStubs(t)
		for k, v := range extra {
			m[k] = v
		}
		return m
	}

	t.Run("with tmux present it fetches the verified warden and runs it", func(t *testing.T) {
		run := runInstallScriptWithStubs(t, cmd, "Linux", "x86_64", "200", installCommandStubs(t))
		if run.err != nil || run.warden != wantWarden || run.output != "" ||
			len(run.curl) != 1 || !strings.HasPrefix(run.curl[0], "-fsSL https://station/api/warden/binary?os=linux&arch=amd64 -o ") {
			t.Fatalf("err=%v warden=%q curl=%q output=%q", run.err, run.warden, run.curl, run.output)
		}
	})

	for _, c := range []struct {
		name, kernel, machine string
		stubs                 map[string]string
		wantOutput            string
	}{
		{"Homebrew", "Darwin", "arm64", map[string]string{"tmux": "", "brew": installsTmux},
			"tmux not found — installing it with Homebrew...\n"},
		{"apt-get", "Linux", "x86_64", map[string]string{"tmux": "", "apt-get": installsTmux, "sudo": "#!/bin/sh\nexec \"$@\"\n"},
			"tmux not found — installing it with apt-get (sudo may ask for your Linux user password)...\n"},
	} {
		t.Run("without tmux it installs it with "+c.name+" first", func(t *testing.T) {
			run := runInstallScriptWithStubs(t, cmd, c.kernel, c.machine, "200", with(c.stubs))
			if run.err != nil || run.warden != wantWarden || run.output != c.wantOutput || len(run.curl) != 1 {
				t.Fatalf("err=%v warden=%q curl=%q output=%q, want output %q and the warden run", run.err, run.warden, run.curl, run.output, c.wantOutput)
			}
		})
	}

	t.Run("when tmux cannot be installed it stops before fetching anything", func(t *testing.T) {
		run := runInstallScriptWithStubs(t, cmd, "Linux", "x86_64", "200",
			with(map[string]string{"tmux": "", "apt-get": "#!/bin/sh\nexit 100\n", "sudo": "#!/bin/sh\nexec \"$@\"\n"}))
		want := "tmux not found — installing it with apt-get (sudo may ask for your Linux user password)...\n" +
			"Error: tmux is required, please install it first\n" +
			"Fix: install it, then run this command again (its join code was not used):\n" +
			"  macOS:  brew install tmux\n" +
			"  Linux:  sudo apt-get install -y tmux (or your distro package manager)\n"
		if run.err == nil || len(run.curl) != 0 || run.warden != "" || run.output != want {
			t.Fatalf("err=%v curl=%q warden=%q output=\n%s\nwant a failure with\n%s", run.err, run.curl, run.warden, run.output, want)
		}
	})
}

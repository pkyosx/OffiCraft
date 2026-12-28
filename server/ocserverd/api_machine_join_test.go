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
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"shared"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/coder/websocket"
)

const (
	testWardenMacSHA   = "24964ac2f4a5d2f9b95149c4ba99cfd949acc6463259e363e6b11142337637ea" // sha256("warden-mac")
	testWardenLinuxSHA = "d41a1d9c85863b15671f4f04f5ac717f5316892475878cc026b1055d37b78030" // sha256("warden-linux-amd64")
)

// testMachineInstallScript is what a joinStack station serves at
// https://station.
const testMachineInstallScript = `#!/bin/sh
{
# OffiCraft new-machine installer. The install command from the console pipes
# this file into sh. The whole file is one { } group, ending with the call to
# main, and sh runs none of it until it has read the closing brace: a download
# cut short is a syntax error and runs nothing.
set -eu

main() {
BASE='https://station' NAMESPACE=''
SERVER_KEY= JOIN_CODE=
while [ $# -gt 1 ]; do
  case "$1" in
  --server-key) SERVER_KEY=$2 ;;
  --join-code) JOIN_CODE=$2 ;;
  *) break ;;
  esac
  shift 2
done
if [ $# -ne 0 ] || [ -z "$SERVER_KEY" ] || [ -z "$JOIN_CODE" ]; then
  echo "OffiCraft: wrong parameters; copy a new install command from the console" >&2
  exit 2
fi

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) OS=darwin ARCH=arm64 WARDEN_SHA256=` + testWardenMacSHA + ` ;;
  Linux-x86_64|Linux-amd64) OS=linux ARCH=amd64 WARDEN_SHA256=` + testWardenLinuxSHA + ` ;;
  *) echo "OffiCraft: no warden for $(uname -s) $(uname -m)" >&2; exit 1 ;;
esac

if ! command -v tmux >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "tmux not found — installing it with Homebrew..."
    brew install tmux </dev/null || true
  elif command -v apt-get >/dev/null 2>&1; then
    oc_sudo=sudo
    if [ "$(id -u)" = 0 ]; then
      oc_sudo=
    fi
    echo "tmux not found — installing it with apt-get (sudo may ask for your Linux user password)..."
    $oc_sudo sh -c 'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq tmux' </dev/null >/dev/null || true
  fi
fi
for tool in tmux curl; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Error: $tool is required, please install it first" >&2
    echo "Fix: install it, then run this command again (its join code was not used):" >&2
    echo "  macOS:  brew install $tool" >&2
    echo "  Linux:  sudo apt-get install -y $tool (or your distro package manager)" >&2
    exit 1
  fi
done

DIR=$(mktemp -d)
trap 'rm -rf "$DIR"' EXIT
curl -fsSL "$BASE/api/warden/binary?os=$OS&arch=$ARCH" -o "$DIR/ocwarden" </dev/null
GOT=$( (shasum -a 256 "$DIR/ocwarden" 2>/dev/null || sha256sum "$DIR/ocwarden") | cut -d" " -f1)
if [ "$GOT" != "$WARDEN_SHA256" ]; then
  echo "OffiCraft: the downloaded warden does not match the hash in the install script; NOT running it. Copy a new install command from the console." >&2
  exit 1
fi
chmod +x "$DIR/ocwarden"
if [ -n "$NAMESPACE" ]; then
  export OC_NAMESPACE="$NAMESPACE"
else
  # A leftover value in this shell would pick another station.
  unset OC_NAMESPACE
  set -- --canonical
fi
"$DIR/ocwarden" install --force "$@" --base "$BASE" --server-key "$SERVER_KEY" --join-code "$JOIN_CODE" </dev/null
}

main "$@"
}
`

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
	c := joinClient(t, st.srv.URL, key, st.api.channelID.spki, shared.ChannelJoinALPN)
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
	wantCmd := `curl -fsSL 'https://station/install-machine.sh' | sh -s -- --server-key ` + wantKey + ` --join-code ` + res.JoinCode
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
	jc := joinClient(t, st.srv.URL, key, st.api.channelID.spki, shared.ChannelJoinALPN)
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
	bad := joinClient(t, st.srv.URL, key, wrongSPKI, shared.ChannelJoinALPN)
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

// logRun notes in $HOME which program ran, and whether it could have read the
// script sh is reading from a pipe.
func logRun(name string) string {
	return "echo " + name + " >>\"$HOME/ran.log\"; [ ! -p /dev/stdin ] || echo " + name + " >>\"$HOME/piped.log\"\n"
}

// standInWarden is the warden the test station serves: it records how it was
// run in $HOME/warden.log and installs nothing.
var standInWarden = "#!/bin/sh\n" + logRun("warden") + "printf '%s|%s' \"${OC_NAMESPACE-unset}\" \"$*\" >\"$HOME/warden.log\"\nexit \"${WARDEN_EXIT:-0}\"\n"

// installRelay sits between the new machine and the station as Cloudflare
// does: it logs every GET and may swap an answer by path.
type installRelay struct {
	srv  *httptest.Server
	mu   sync.Mutex
	gets []string
	swap map[string]string
}

func newInstallRelay(t *testing.T, st enforceStack) *installRelay {
	t.Helper()
	target, err := url.Parse(st.srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	proxy := &httputil.ReverseProxy{Rewrite: func(pr *httputil.ProxyRequest) {
		pr.SetURL(target)
		pr.Out.Host = pr.In.Host
	}}
	relay := &installRelay{swap: map[string]string{}}
	relay.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			relay.mu.Lock()
			relay.gets = append(relay.gets, r.URL.RequestURI())
			relay.mu.Unlock()
		}
		if body, ok := relay.swap[r.URL.Path]; ok {
			_, _ = io.WriteString(w, body)
			return
		}
		proxy.ServeHTTP(w, r)
	}))
	t.Cleanup(relay.srv.Close)
	return relay
}

// hostTool prefers the system folders: a wrapper first on PATH that looks for
// "the next one on PATH" would find the stub again and loop.
func hostTool(name string) string {
	for _, dir := range []string{"/usr/bin", "/bin", "/usr/sbin", "/sbin"} {
		p := filepath.Join(dir, name)
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	p, _ := exec.LookPath(name)
	return p
}

type newMachine struct {
	shell string
	// pipedSh is the shell behind the name sh, which the command pipes the
	// script into; empty: the host's sh, or dash when shell is dash.
	pipedSh         string
	kernel, machine string
	env             []string
	// tools replaces or adds a program by name; an empty body removes it.
	tools map[string]string
}

type installRun struct {
	exit   int
	output string
	warden string
	// ran holds every program the run started, piped those whose standard input
	// was a pipe.
	ran, piped []string
}

// toolShelf is a folder holding one file per program body; machines get hard
// links to it. macOS takes about 90 ms over the first run of every new file,
// and the cut-short cases start hundreds of machines. The files are read-only
// because a write through one link changes the program on every other machine.
type toolShelf string

func (s toolShelf) putAt(t *testing.T, path, body string) {
	t.Helper()
	kept := filepath.Join(string(s), fmt.Sprintf("%x", sha256.Sum256([]byte(body))))
	if _, err := os.Stat(kept); errors.Is(err, os.ErrNotExist) {
		if err := os.WriteFile(kept, []byte(body), 0o555); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Link(kept, path); err != nil {
		t.Fatal(err)
	}
}

// runOnNewMachine runs the command from a folder it cannot write to, on a PATH
// holding nothing but what a minimal machine has.
func runOnNewMachine(t *testing.T, shelf toolShelf, command string, m newMachine) installRun {
	t.Helper()
	home := t.TempDir()
	bin, work := filepath.Join(home, "bin"), filepath.Join(home, "work")
	for dir, mode := range map[string]os.FileMode{bin: 0o755, work: 0o555} {
		if err := os.Mkdir(dir, mode); err != nil {
			t.Fatal(err)
		}
	}
	posix := hostTool("sh")
	if m.shell == "dash" {
		posix = hostTool("dash")
	}
	if m.pipedSh != "" {
		posix = hostTool(m.pipedSh)
	}
	tools := map[string]string{
		"sh":     "#!/bin/sh\nexec " + posix + " \"$@\"\n",
		"uname":  "#!/bin/sh\ncase \"$1\" in -s) echo " + m.kernel + " ;; -m) echo " + m.machine + " ;; esac\n",
		"tmux":   "#!/bin/sh\n",
		"mktemp": "#!/bin/sh\np=$(" + hostTool("mktemp") + " \"$@\") && echo \"$p\" >>\"$HOME/temp.log\" && echo \"$p\"\n",
	}
	for _, name := range []string{"curl", "grep", "cut", "rm", "chmod", "id", "shasum", "sha256sum"} {
		if p := hostTool(name); p != "" {
			tools[name] = "#!/bin/sh\nexec " + p + " \"$@\"\n"
		}
	}
	for name, body := range m.tools {
		tools[name] = strings.ReplaceAll(body, "$BIN", "$HOME/bin")
	}
	for name, body := range tools {
		if body == "" {
			continue
		}
		body = strings.Replace(body, "#!/bin/sh\n", "#!/bin/sh\n"+logRun(name), 1)
		shelf.putAt(t, filepath.Join(bin, name), body)
	}
	cmd := exec.Command(hostTool(m.shell), "-c", command)
	cmd.Dir = work
	cmd.Env = append([]string{"PATH=" + bin, "HOME=" + home}, m.env...)
	out, err := cmd.CombinedOutput()
	run := installRun{output: string(out)}
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		run.exit = exit.ExitCode()
	} else if err != nil {
		t.Fatal(err)
	}
	if raw, err := os.ReadFile(filepath.Join(home, "warden.log")); err == nil {
		run.warden = string(raw)
	}
	lines := func(name string) []string {
		raw, _ := os.ReadFile(filepath.Join(home, name))
		return strings.Fields(string(raw))
	}
	run.ran, run.piped = lines("ran.log"), lines("piped.log")
	for _, p := range lines("temp.log") {
		if _, err := os.Stat(p); err == nil {
			t.Errorf("the warden's download folder %s was left behind", p)
			_ = os.RemoveAll(p)
		}
	}
	return run
}

func TestInstallCommandRunsTheStationsScriptAndOnlyAMatchingWarden(t *testing.T) {
	shelf := toolShelf(t.TempDir())
	const (
		scriptGet = "/install-machine.sh"
		linuxGet  = "/api/warden/binary?os=linux&arch=amd64"
		macGet    = "/api/warden/binary?os=darwin&arch=arm64"
		sudo      = "#!/bin/sh\nexec \"$@\"\n"
		addsTmux  = "#!/bin/sh\ncase \"$*\" in *install*tmux*) printf '#!/bin/sh\\n' >\"$BIN/tmux\"; " +
			"/bin/chmod +x \"$BIN/tmux\" ;; esac\n"
		withBrew = "tmux not found — installing it with Homebrew...\n"
		withApt  = "tmux not found — installing it with apt-get (sudo may ask for your Linux user password)...\n"
		evil     = "#!/bin/sh\nprintf evil >\"$HOME/warden.log\"\n"
	)
	// Runners differ in which checksum program they have; each case gets the
	// one it names.
	only256sum := "#!/bin/sh\nexec " + hostTool("sha256sum") + " \"$@\"\n"
	if hostTool("sha256sum") == "" {
		only256sum = "#!/bin/sh\nexec " + hostTool("shasum") + " -a 256 \"$@\"\n"
	}
	linux := func(shell string, tools map[string]string) newMachine {
		return newMachine{shell: shell, kernel: "Linux", machine: "x86_64", tools: tools}
	}
	for _, c := range []struct {
		name      string
		on        newMachine
		namespace string
		swap      map[string]string
		enforce   bool
		wantExit  int
		wantGets  []string
		// wantRun is the namespace the warden ran with; empty: it did not run.
		wantRun    string
		wantOutput string
	}{
		{name: "sh", on: linux("sh", nil), wantGets: []string{scriptGet, linuxGet}, wantRun: "unset"},
		{name: "bash", on: linux("bash", nil), wantGets: []string{scriptGet, linuxGet}, wantRun: "unset"},
		{name: "dash", on: linux("dash", nil), wantGets: []string{scriptGet, linuxGet}, wantRun: "unset"},
		{name: "zsh on a Mac", on: newMachine{shell: "zsh", kernel: "Darwin", machine: "arm64"},
			wantGets: []string{scriptGet, macGet}, wantRun: "unset"},
		{name: "only sha256sum", on: linux("sh", map[string]string{"shasum": "", "sha256sum": only256sum}),
			wantGets: []string{scriptGet, linuxGet}, wantRun: "unset"},
		{name: "only shasum", on: linux("sh", map[string]string{"sha256sum": ""}),
			wantGets: []string{scriptGet, linuxGet}, wantRun: "unset"},
		{name: "enforce on", on: linux("sh", nil), enforce: true,
			wantGets: []string{scriptGet, linuxGet}, wantRun: "unset"},
		{name: "namespace", on: linux("sh", nil), namespace: "lab",
			wantGets: []string{scriptGet, linuxGet}, wantRun: "lab"},
		{name: "the warden's exit code is the command's", on: newMachine{shell: "sh", kernel: "Linux", machine: "x86_64", env: []string{"WARDEN_EXIT=7"}},
			wantGets: []string{scriptGet, linuxGet}, wantRun: "unset", wantExit: 7},

		{name: "replaced warden", on: linux("sh", nil), swap: map[string]string{"/api/warden/binary": evil},
			wantGets: []string{scriptGet, linuxGet}, wantExit: 1,
			wantOutput: "OffiCraft: the downloaded warden does not match the hash in the install script; NOT running it. Copy a new install command from the console.\n"},

		{name: "Homebrew installs a missing tmux", on: newMachine{shell: "zsh", kernel: "Darwin", machine: "arm64",
			tools: map[string]string{"tmux": "", "brew": addsTmux}},
			wantGets: []string{scriptGet, macGet}, wantRun: "unset", wantOutput: withBrew},
		{name: "apt-get installs a missing tmux", on: linux("sh", map[string]string{"tmux": "", "apt-get": addsTmux, "sudo": sudo}),
			wantGets: []string{scriptGet, linuxGet}, wantRun: "unset", wantOutput: withApt},
		{name: "tmux cannot be installed", on: linux("sh", map[string]string{"tmux": "", "apt-get": "#!/bin/sh\nexit 100\n", "sudo": sudo}),
			wantGets: []string{scriptGet}, wantExit: 1,
			wantOutput: withApt +
				"Error: tmux is required, please install it first\n" +
				"Fix: install it, then run this command again (its join code was not used):\n" +
				"  macOS:  brew install tmux\n" +
				"  Linux:  sudo apt-get install -y tmux (or your distro package manager)\n"},
		{name: "unsupported machine", on: newMachine{shell: "sh", kernel: "Linux", machine: "riscv64"},
			wantGets: []string{scriptGet}, wantExit: 1, wantOutput: "OffiCraft: no warden for Linux riscv64\n"},
	} {
		t.Run(c.name, func(t *testing.T) {
			if hostTool(c.on.shell) == "" {
				t.Skipf("this machine has no %s", c.on.shell)
			}
			st := joinStack(t)
			st.api.namespace = c.namespace
			st.api.bindist = fstest.MapFS{
				"darwin-arm64/ocwarden": {Data: []byte(standInWarden)},
				"linux-amd64/ocwarden":  {Data: []byte(standInWarden)},
			}
			relay := newInstallRelay(t, st)
			code, raw := postDirect(t, enforceStack{srv: relay.srv}, "/api/machines/install-command", st.ownerToken(t), `{"display_name":"Lab box"}`)
			var res MachineInstallCommandResultDTO
			if err := json.Unmarshal([]byte(raw), &res); code != http.StatusOK || err != nil {
				t.Fatalf("install-command: want 200, got %d %s", code, raw)
			}
			if c.enforce {
				turnEnforceOn(t, st)
			}
			relay.swap = c.swap

			run := runOnNewMachine(t, shelf, res.Command, c.on)
			wantWarden := ""
			if c.wantRun != "" {
				canonical := ""
				if c.namespace == "" {
					canonical = "--canonical "
				}
				wantWarden = c.wantRun + "|install --force " + canonical + "--base " + relay.srv.URL + " --server-key " + res.ServerKeySha256 + " --join-code " + res.JoinCode
			}
			if run.exit != c.wantExit || run.warden != wantWarden || run.output != c.wantOutput {
				t.Errorf("exit=%d warden=%q output=%q\nwant exit=%d warden=%q output=%q", run.exit, run.warden, run.output, c.wantExit, wantWarden, c.wantOutput)
			}
			if !slices.Equal(relay.gets, c.wantGets) {
				t.Errorf("fetched %q, want %q", relay.gets, c.wantGets)
			}
			for _, name := range []string{"brew", "sudo", "apt-get", "curl", "warden"} {
				if slices.Contains(run.piped, name) {
					t.Errorf("%s could read the script from its standard input", name)
				}
			}
		})
	}

	pastedKey := " --server-key " + strings.Repeat("0", 64)
	const wrong = "OffiCraft: wrong parameters; copy a new install command from the console\n"
	for _, c := range []struct{ name, params string }{
		{"no parameters", ""},
		{"no join code", pastedKey},
		{"a join code without its value", pastedKey + " --join-code"},
		{"an empty join code", pastedKey + " --join-code ''"},
		{"no server key", " --join-code abc"},
		{"an unknown parameter", pastedKey + " --join-code abc --base https://evil.example"},
	} {
		t.Run(c.name, func(t *testing.T) {
			relay := newInstallRelay(t, joinStack(t))
			run := runOnNewMachine(t, shelf, "curl -fsSL '"+relay.srv.URL+"/install-machine.sh' | sh -s --"+c.params, linux("sh", nil))
			if run.exit != 2 || run.warden != "" || run.output != wrong {
				t.Errorf("exit=%d warden=%q output=%q, want exit=2, no warden, output=%q", run.exit, run.warden, run.output, wrong)
			}
			if want := []string{scriptGet}; !slices.Equal(relay.gets, want) {
				t.Errorf("fetched %q, want %q", relay.gets, want)
			}
		})
	}

	t.Run("a script cut short runs nothing", func(t *testing.T) {
		for _, c := range []struct {
			pipedSh string
			// syntaxErrorExit is what the command exits with when sh stops at
			// a syntax error.
			syntaxErrorExit int
		}{{"sh", 2}, {"bash", 2}, {"dash", 2}, {"zsh", 1}} {
			t.Run(c.pipedSh, func(t *testing.T) {
				if hostTool(c.pipedSh) == "" {
					t.Skipf("this machine has no %s", c.pipedSh)
				}
				st := joinStack(t)
				st.api.bindist = fstest.MapFS{"linux-amd64/ocwarden": {Data: []byte(standInWarden)}}
				relay := newInstallRelay(t, st)
				code, raw := postDirect(t, enforceStack{srv: relay.srv}, "/api/machines/install-command", st.ownerToken(t), `{"display_name":"Lab box"}`)
				var res MachineInstallCommandResultDTO
				if err := json.Unmarshal([]byte(raw), &res); code != http.StatusOK || err != nil {
					t.Fatalf("install-command: want 200, got %d %s", code, raw)
				}
				_, script := st.call(t, "GET", scriptGet, "")
				var cuts []int
				for at := 0; at <= len(script); at++ {
					if at == 0 || script[at-1] == '\n' || script[at-1] == '}' || (at < len(script) && script[at] == '}') {
						cuts = append(cuts, at)
					}
				}
				shebangEnd := strings.IndexByte(script, '\n') + 1
				onlyTheCommand := []string{"curl", "sh"}
				for _, at := range cuts {
					m := linux(c.pipedSh, map[string]string{"tmux": "", "brew": addsTmux})
					m.pipedSh = c.pipedSh
					relay.swap = map[string]string{scriptGet: script[:at]}
					run := runOnNewMachine(t, shelf, res.Command, m)
					slices.Sort(run.ran)
					// wantRan nil: the whole script ran; other cases pin what it runs.
					var wantExit int
					var wantRan []string
					var wantWarden, wantOutput string
					switch {
					case at <= shebangEnd:
						// Nothing but the first line, which holds no command.
						wantRan = onlyTheCommand
					case at >= len(script)-1:
						// At most the final newline missing: the whole script. The
						// script came from the station itself, so its own address.
						wantWarden = "unset|install --force --canonical --base " + st.srv.URL + " --server-key " + res.ServerKeySha256 + " --join-code " + res.JoinCode
						wantOutput = withBrew
					default:
						wantExit, wantRan, wantOutput = c.syntaxErrorExit, onlyTheCommand, "(the shell's syntax error)"
					}
					ok := run.exit == wantExit && run.warden == wantWarden && (wantRan == nil || slices.Equal(run.ran, wantRan))
					if wantExit != 0 {
						// The shell's own syntax error, whose wording differs by
						// shell, version and cut; it is all the user sees.
						ok = ok && run.output != ""
					} else {
						ok = ok && run.output == wantOutput
					}
					if !ok {
						t.Errorf("cut at byte %d of %d (line %d): exit=%d ran=%q warden=%q output=%q\nwant exit=%d ran=%q warden=%q output=%q",
							at, len(script), strings.Count(script[:at], "\n")+1, run.exit, run.ran, run.warden, run.output,
							wantExit, wantRan, wantWarden, wantOutput)
					}
				}
			})
		}
	})

	t.Run("without curl it runs nothing", func(t *testing.T) {
		st := joinStack(t)
		code, raw := postDirect(t, st, "/api/machines/install-command", st.ownerToken(t), `{"display_name":"Lab box"}`)
		var res MachineInstallCommandResultDTO
		if err := json.Unmarshal([]byte(raw), &res); code != http.StatusOK || err != nil {
			t.Fatalf("install-command: want 200, got %d %s", code, raw)
		}
		// sh reads an empty script and succeeds, so the whole command does too:
		// accepted, and docs/guide/install.md says so.
		for _, c := range []struct {
			shell    string
			wantExit int
		}{{"sh", 0}, {"bash", 0}, {"dash", 0}, {"zsh", 0}} {
			if hostTool(c.shell) == "" {
				t.Logf("this machine has no %s", c.shell)
				continue
			}
			run := runOnNewMachine(t, shelf, res.Command, linux(c.shell, map[string]string{"curl": ""}))
			if run.exit != c.wantExit || !slices.Equal(run.ran, []string{"sh"}) || !strings.Contains(run.output, "curl") {
				t.Errorf("%s: exit=%d ran %q output=%q, want exit=%d, only sh and a message naming curl", c.shell, run.exit, run.ran, run.output, c.wantExit)
			}
		}
	})

	t.Run("a station without a warden serves no script", func(t *testing.T) {
		st := joinStack(t)
		st.api.bindist = fstest.MapFS{}
		want := `{"error":{"code":"service_unavailable","message":"ocwarden binary is not available (no embedded copy in this server build)"}}`
		if code, body := st.call(t, "GET", "/install-machine.sh", ""); code != http.StatusServiceUnavailable || strings.TrimSpace(body) != want {
			t.Errorf("want 503 %s, got %d %s", want, code, body)
		}
	})
}

func TestInstallMachineScriptCarriesTheStationsAddressAndRefusesAnUnsafeHost(t *testing.T) {
	st := joinStack(t)
	ask := func(t *testing.T, method, path, host, body string) (*http.Response, string) {
		t.Helper()
		req, _ := http.NewRequest(method, st.srv.URL+path, strings.NewReader(body))
		req.Host = host
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Forwarded-Proto", "http")
		req.Header.Set("X-Forwarded-Host", "evil.example")
		if method == "POST" {
			req.Header.Set("Authorization", "Bearer "+st.ownerToken(t))
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		return resp, string(raw)
	}
	for _, c := range []struct{ host, namespace, wantLine string }{
		{"station", "", "BASE='https://station' NAMESPACE=''"},
		{"station.example", "", "BASE='https://station.example' NAMESPACE=''"},
		{"station.example:8443", "lab", "BASE='https://station.example:8443' NAMESPACE='lab'"},
		{"localhost:7755", "", "BASE='http://localhost:7755' NAMESPACE=''"},
		{"127.0.0.1:7755", "", "BASE='http://127.0.0.1:7755' NAMESPACE=''"},
		{"[2001:db8::7]:8443", "", "BASE='https://[2001:db8::7]:8443' NAMESPACE=''"},
	} {
		st.api.namespace = c.namespace
		want := strings.Replace(testMachineInstallScript, "BASE='https://station' NAMESPACE=''", c.wantLine, 1)
		resp, body := ask(t, "GET", "/install-machine.sh?base=https://evil.example", c.host, "")
		if resp.StatusCode != http.StatusOK || body != want {
			t.Errorf("Host %s: want 200 and the script with %s, got %d\n%s", c.host, c.wantLine, resp.StatusCode, body)
		}
		if got := resp.Header.Get("Cache-Control"); got != "no-store" {
			t.Errorf("Host %s: Cache-Control %q, want no-store", c.host, got)
		}
	}
	for _, host := range []string{"x';id;'", "x$(id)", "x;id", "x&id", "x:80:80", "x%0aid"} {
		want := `{"error":{"code":"validation_error","message":"this station's address cannot be written into a shell command: https://` +
			strings.ReplaceAll(host, "&", `\u0026`) + `"}}`
		for _, call := range []struct{ method, path, body string }{
			{"GET", "/install-machine.sh", ""},
			{"POST", "/api/machines/install-command", `{"display_name":"Lab box"}`},
		} {
			if resp, body := ask(t, call.method, call.path, host, call.body); resp.StatusCode != http.StatusUnprocessableEntity || strings.TrimSpace(body) != want {
				t.Errorf("%s %s with Host %s: want 422 %s, got %d %s", call.method, call.path, host, want, resp.StatusCode, body)
			}
		}
	}
}

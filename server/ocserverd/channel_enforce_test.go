package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// testViaChannelHeader stands in for the channel gateway in these tests: the
// wrapper turns it into the context marker the real gateway sets after the
// TLS handshake. Production has no such header.
const testViaChannelHeader = "X-Test-Via-Channel"

type enforceStack struct {
	srv    *httptest.Server
	api    *apiServer
	dal    *DAL
	dbPath string
}

func newEnforceStack(t *testing.T) enforceStack {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "enforce.db")
	db, err := openMigratedSQLite(t, dbPath)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	dal := NewDAL(db)
	if err := seedOutOfBox(dal); err != nil {
		t.Fatalf("seed: %v", err)
	}
	kr, err := loadKeyring(dal, []byte(interopSecret))
	if err != nil {
		t.Fatalf("keyring: %v", err)
	}
	api := newAPIServer(dal, NewHub(), kr, 3600, "../..")
	h, err := buildAPIHandler(api, dal.GetMember)
	if err != nil {
		t.Fatalf("buildAPIHandler: %v", err)
	}
	api.loopback = h
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(testViaChannelHeader) == "1" {
			r = r.WithContext(withChannelPeer(r.Context(), channelPeer{KeyID: "ck-test", KeyKind: channelKeyKindBrowser}))
		}
		h.ServeHTTP(w, r)
	}))
	t.Cleanup(srv.Close)
	return enforceStack{srv: srv, api: api, dal: dal, dbPath: dbPath}
}

func (st enforceStack) ownerToken(t *testing.T) string {
	t.Helper()
	tok, err := mintJWT(wireOwnerID, "owner", 3600, st.api.keys.signingSecret(), time.Now().Unix(), "")
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

func (st enforceStack) call(t *testing.T, method, path, token string, viaChannel bool) (int, string) {
	t.Helper()
	req, err := http.NewRequest(method, st.srv.URL+path, strings.NewReader(""))
	if err != nil {
		t.Fatal(err)
	}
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
	var sb strings.Builder
	buf := make([]byte, 4096)
	for {
		n, err := resp.Body.Read(buf)
		sb.Write(buf[:n])
		if err != nil {
			break
		}
	}
	return resp.StatusCode, sb.String()
}

const channelRequiredBody = `{"error":{"code":"channel_required","message":"this station only accepts requests through the encrypted channel"}}`

func TestChannelEnforceOffLeavesDirectRequestsAlone(t *testing.T) {
	st := newEnforceStack(t)
	code, body := st.call(t, "GET", "/api/channel/status", st.ownerToken(t), false)
	if code != http.StatusOK {
		t.Fatalf("direct status read with enforce off: want 200, got %d %s", code, body)
	}
	var got channelStatusDTO
	if err := json.Unmarshal([]byte(body), &got); err != nil {
		t.Fatal(err)
	}
	if got.Enforce {
		t.Errorf("a fresh station must start with enforce off")
	}
	if got.ServerFingerprint != nil {
		t.Errorf("no identity key loaded: server_fingerprint must be null, got %q", *got.ServerFingerprint)
	}
}

func TestChannelEnforceCannotBeTurnedOnFromADirectConnection(t *testing.T) {
	st := newEnforceStack(t)
	code, body := st.call(t, "POST", "/api/channel/enforce", st.ownerToken(t), false)
	if code != http.StatusConflict {
		t.Fatalf("direct enforce-on: want 409, got %d %s", code, body)
	}
	if on, _ := readChannelEnforce(st.dal); on {
		t.Fatalf("a refused switch-on must not write the setting")
	}
}

func TestChannelEnforceOnRefusesDirectRequestsAndKillsOldCredentials(t *testing.T) {
	st := newEnforceStack(t)
	oldOwner := st.ownerToken(t)
	putTestMember(t, st.api, Member{ID: "a-old", Name: "a-old", Kind: KindStaff, Effort: "medium",
		DesiredState: DesiredStateOffline, RosterStatus: RosterStatusActive})
	oldAgent, err := st.api.mintAgentToken("a-old", "", 3600)
	if err != nil {
		t.Fatal(err)
	}
	oldShareSig := shareSigForRing(st.api.keys, "att-0000000000000000")

	code, body := st.call(t, "POST", "/api/channel/enforce", oldOwner, true)
	if code != http.StatusOK {
		t.Fatalf("enforce-on through the channel: want 200, got %d %s", code, body)
	}
	var res channelEnforceResultDTO
	if err := json.Unmarshal([]byte(body), &res); err != nil {
		t.Fatal(err)
	}
	if !res.Enforce || res.Token == "" || res.ExpiresIn != 3600 {
		t.Fatalf("got %+v, want enforce true, a fresh token, expires_in 3600", res)
	}
	if n := len(st.api.keys.snapshot()); n != 1 {
		t.Fatalf("after switch-on the token ring must hold exactly the new key, got %d keys", n)
	}

	// Direct, credentialed: refused before auth, whatever the token.
	for _, tok := range []string{res.Token, oldOwner, ""} {
		code, body = st.call(t, "GET", "/api/members", tok, false)
		if code != http.StatusForbidden || body != channelRequiredBody {
			t.Errorf("direct GET /api/members: want 403 %s, got %d %s", channelRequiredBody, code, body)
		}
	}
	code, body = st.call(t, "GET", "/api/events", res.Token, false)
	if code != http.StatusConflict || body != channelRequiredBody {
		t.Errorf("direct GET /api/events: want 409 channel_required, got %d %s", code, body)
	}
	// The machine auto-join is not exempt once enforce is on.
	code, _ = st.call(t, "POST", "/api/machines/channel-key", oldAgent, false)
	if code != http.StatusForbidden {
		t.Errorf("direct POST /api/machines/channel-key: want 403, got %d", code)
	}
	code, _ = st.call(t, "GET", "/install.sh?code=x", "", false)
	if code != http.StatusForbidden {
		t.Errorf("direct GET /install.sh: want 403 (old install command is off), got %d", code)
	}

	// Through the channel: the new token works, every old credential is dead.
	code, body = st.call(t, "GET", "/api/channel/status", res.Token, true)
	if code != http.StatusOK || !strings.Contains(body, `"enforce":true`) {
		t.Errorf("channel status with the fresh token: want 200 enforce true, got %d %s", code, body)
	}
	code, _ = st.call(t, "GET", "/api/channel/status", oldOwner, true)
	if code != http.StatusUnauthorized {
		t.Errorf("old owner token through the channel: want 401, got %d", code)
	}
	code, _ = st.call(t, "GET", "/api/members", oldAgent, true)
	if code != http.StatusUnauthorized {
		t.Errorf("old agent token through the channel: want 401, got %d", code)
	}

	// Allow-listed direct entries still pass the gate.
	for _, c := range []struct {
		method, path string
		want         int
	}{
		{"GET", "/api/health", 200},
		{"GET", "/api/version", 200},
		{"GET", "/health", 200},
		{"GET", "/api/auth/status", 200},
		{"GET", "/api/channel", http.StatusServiceUnavailable}, // passes the gate; no identity key in this stack
		{"GET", "/", 200},
		{"POST", "/in", 200},
	} {
		code, body = st.call(t, c.method, c.path, "", false)
		if code != c.want {
			t.Errorf("direct %s %s under enforce: want %d, got %d %s", c.method, c.path, c.want, code, body)
		}
	}
	// A share link made under the removed key still verifies (404: the sig
	// passed, the attachment simply does not exist); a bad sig is 401; the same
	// route with a bearer is an ordinary request and refused.
	code, body = st.call(t, "GET", "/api/chat/attachment/att-0000000000000000?sig="+oldShareSig, "", false)
	if code != http.StatusNotFound {
		t.Errorf("old share link under enforce: want 404 (sig accepted), got %d %s", code, body)
	}
	code, _ = st.call(t, "GET", "/api/chat/attachment/att-0000000000000000?sig=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "", false)
	if code != http.StatusUnauthorized {
		t.Errorf("bad share sig under enforce: want 401, got %d", code)
	}
	code, _ = st.call(t, "GET", "/api/chat/attachment/att-0000000000000000?sig="+oldShareSig, res.Token, false)
	if code != http.StatusForbidden {
		t.Errorf("share route with a bearer, direct: want 403, got %d", code)
	}
}

func TestChannelEnforceHostCLITurnsOnAndOffAndTheRunningServeFollows(t *testing.T) {
	st := newEnforceStack(t)
	oldOwner := st.ownerToken(t)
	oldShareSig := shareSigForRing(st.api.keys, "att-0000000000000001")
	env := envOf(map[string]string{
		envConfigPath:  filepath.Join(filepath.Dir(st.dbPath), "absent.toml"),
		envDatabaseURL: "sqlite:///" + st.dbPath,
	})
	var out strings.Builder
	if rc := cmdChannelEnforce([]string{"on"}, env, &out); rc != 0 {
		t.Fatalf("channel-enforce on: rc %d %s", rc, out.String())
	}
	if !strings.Contains(out.String(), "[ocserverd] channel-enforce: on — ") {
		t.Errorf("unexpected output: %s", out.String())
	}
	st.api.channelEnforce.mu.Lock()
	st.api.channelEnforce.readAt = time.Now().Add(-time.Hour)
	st.api.channelEnforce.mu.Unlock()

	code, _ := st.call(t, "GET", "/api/members", oldOwner, false)
	if code != http.StatusForbidden {
		t.Fatalf("after CLI on, direct request: want 403, got %d", code)
	}
	code, _ = st.call(t, "GET", "/api/members", oldOwner, true)
	if code != http.StatusUnauthorized {
		t.Errorf("after CLI on, the serve must have reloaded the ring: old owner token want 401, got %d", code)
	}
	code, _ = st.call(t, "GET", "/api/chat/attachment/att-0000000000000001?sig="+oldShareSig, "", false)
	if code != http.StatusNotFound {
		t.Errorf("after CLI on, old share link: want 404 (sig accepted), got %d", code)
	}

	out.Reset()
	if rc := cmdChannelEnforce([]string{"off"}, env, &out); rc != 0 {
		t.Fatalf("channel-enforce off: rc %d %s", rc, out.String())
	}
	st.api.channelEnforce.mu.Lock()
	st.api.channelEnforce.readAt = time.Now().Add(-time.Hour)
	st.api.channelEnforce.mu.Unlock()
	code, body := st.call(t, "GET", "/api/members", st.ownerToken(t), false)
	if code != http.StatusOK {
		t.Errorf("after CLI off, direct request with a current token: want 200, got %d %s", code, body)
	}
	out.Reset()
	if rc := cmdChannelEnforce(nil, env, &out); rc != 0 || !strings.HasSuffix(out.String(), "[ocserverd] channel-enforce: off\n") {
		t.Errorf("channel-enforce status: rc %d %q", rc, out.String())
	}
}

func TestChannelEnforceRoutesAreOwnerOnlyAndNotMCPTools(t *testing.T) {
	st := newEnforceStack(t)
	putTestMember(t, st.api, Member{ID: "a-admin", Name: "a-admin", Kind: KindStaff, RoleKey: "assistant",
		Effort: "medium", DesiredState: DesiredStateOffline, RosterStatus: RosterStatusActive})
	adminTok, err := st.api.mintAgentToken("a-admin", "", 3600)
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/api/channel/enforce", "/api/channel/keys/ck-x/remove", "/api/channel/rewake-legacy"} {
		code, body := st.call(t, "POST", path, adminTok, true)
		if code != http.StatusForbidden {
			t.Errorf("admin agent POST %s: want 403, got %d %s", path, code, body)
		}
	}
	code, _ := st.call(t, "GET", "/api/channel/status", adminTok, false)
	if code != http.StatusOK {
		t.Errorf("admin agent GET /api/channel/status: want 200, got %d", code)
	}
	for _, spec := range specsFor(st.api) {
		if strings.HasPrefix(spec.Path, "/api/channel/") && !spec.MCPExclude {
			t.Errorf("%s %s must be MCP-excluded", spec.Method, spec.Path)
		}
	}
}

func TestChannelKeyRemoveRevokesAndRewakeWithNobodyLegacyIsEmpty(t *testing.T) {
	st := newEnforceStack(t)
	if err := st.dal.InsertChannelClientKey(ChannelClientKey{ID: "ck-laptop", PublicKey: []byte("spki-placeholder"),
		Kind: channelKeyKindBrowser, Label: "laptop", Status: channelKeyStatusActive, CreatedTS: 1}); err != nil {
		t.Fatal(err)
	}
	owner := st.ownerToken(t)
	code, body := st.call(t, "POST", "/api/channel/keys/ck-laptop/remove", owner, false)
	if code != http.StatusOK || !strings.Contains(body, `"key_id":"ck-laptop"`) || !strings.Contains(body, `"status":"revoked"`) {
		t.Fatalf("remove: want 200 with ck-laptop revoked, got %d %s", code, body)
	}
	code, _ = st.call(t, "POST", "/api/channel/keys/ck-nope/remove", owner, false)
	if code != http.StatusNotFound {
		t.Errorf("remove unknown key: want 404, got %d", code)
	}
	code, body = st.call(t, "POST", "/api/channel/rewake-legacy", owner, false)
	if code != http.StatusOK || body != `{"results":[]}` {
		t.Errorf("rewake with nobody online: want 200 {\"results\":[]}, got %d %s", code, body)
	}
}

func TestChannelEnforceHelpSaysWhatOnAndOffDoAndWhichStation(t *testing.T) {
	for _, arg := range []string{"--help", "-h"} {
		var out strings.Builder
		env := func(string) string { t.Fatalf("%s must not read the environment or open a database", arg); return "" }
		if rc := cmdChannelEnforce([]string{arg}, env, &out); rc != 0 {
			t.Fatalf("%s: rc %d", arg, rc)
		}
		for _, want := range []string{"every credential issued before", "non-channel connections are refused",
			"accept old direct connections again", "stay invalid", "OC_CONFIG"} {
			if !strings.Contains(out.String(), want) {
				t.Errorf("%s output lacks %q:\n%s", arg, want, out.String())
			}
		}
	}
}

// The marker is a context value: a request is "via channel" only when this
// process put it there, whatever headers or host it carries.
func TestTransportPathRecordsChannelAndDirectPerIdentity(t *testing.T) {
	api := channelStack(t)
	tok := putTestWarden(t, api, "m-path")
	call := func(viaChannel bool) {
		req := httptest.NewRequest("GET", "/api/machines", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		req.Header.Set("X-OC-Channel", "1")
		req.Host = "localhost"
		if viaChannel {
			req = req.WithContext(withChannelPeer(req.Context(), channelPeer{KeyID: "ck-test", KeyKind: channelKeyKindMachine, MachineID: "m-path"}))
		}
		rec := httptest.NewRecorder()
		api.loopback.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /api/machines: %d %s", rec.Code, rec.Body.String())
		}
	}
	call(false)
	obs, ok := lastTransportOf("m-path")
	if !ok || obs.ViaChannel {
		t.Fatalf("direct request: got %+v ok=%v, want direct", obs, ok)
	}
	call(true)
	obs, _ = lastTransportOf("m-path")
	if !obs.ViaChannel || obs.KeyID != "ck-test" {
		t.Fatalf("channel request: got %+v, want via channel with ck-test", obs)
	}
	call(false)
	if obs, _ = lastTransportOf("m-path"); obs.ViaChannel {
		t.Fatalf("most recent request was direct, got %+v", obs)
	}
}

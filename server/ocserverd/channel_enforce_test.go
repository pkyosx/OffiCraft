package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"
)

type enforceStack struct {
	srv    *httptest.Server
	api    *apiServer
	dal    *DAL
	dbPath string
}

func newEnforceStack(t *testing.T) enforceStack {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "enforce.db")
	dal := newAPITestDALAt(t, dbPath)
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
	srv := httptest.NewServer(h)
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

// call is a direct request, not through the channel.
func (st enforceStack) call(t *testing.T, method, path, token string) (int, string) {
	t.Helper()
	req, err := http.NewRequest(method, st.srv.URL+path, strings.NewReader(""))
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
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

const enforceTestPassword = "enforce test password"

// joinedStation is a station with the real channel entry, the fixed test
// identity, an owner password, and one browser joined the way the console
// joins after a sign-in (POST /api/channel/browser-key).
type joinedStation struct {
	enforceStack
	browser      *http.Client
	browserKeyID string
}

func newJoinedStation(t *testing.T) joinedStation {
	t.Helper()
	js := newJoinedStationAtDefaultRecheck(t)
	js.api.channelEnforce.recheck = 0
	return js
}

// newJoinedStationAtDefaultRecheck keeps the serve's own interval between two
// reads of the enforce switch.
func newJoinedStationAtDefaultRecheck(t *testing.T) joinedStation {
	t.Helper()
	st := newEnforceStack(t)
	st.api.channelID = testChannelIdentity(t)
	st.api.channel = newChannelGateway(st.api)
	st.api.channel.start(context.Background())
	t.Cleanup(st.api.channel.close)
	phc, err := hashPassword(enforceTestPassword)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.dal.PutSetting(settingPasswordHash, phc); err != nil {
		t.Fatal(err)
	}
	st.api.passwordHash = phc
	js := joinedStation{enforceStack: st}
	js.browserKeyID = js.joinBrowser(t, js.signInDirect(t), 0x21)
	js.browser = js.channelClientFor(t, 0x21)
	return js
}

func (js joinedStation) channelClientFor(t *testing.T, seed byte) *http.Client {
	t.Helper()
	return channelClient(t, js.srv.URL, testEd25519Key(seed), js.api.channelID.spki)
}

func tokenFromLogin(t *testing.T, code int, body string) string {
	t.Helper()
	if code != http.StatusOK {
		t.Fatalf("sign in: want 200, got %d %s", code, body)
	}
	var tok tokenDTO
	if err := json.Unmarshal([]byte(body), &tok); err != nil || tok.Token == "" {
		t.Fatalf("sign in: %v %s", err, body)
	}
	return tok.Token
}

func (js joinedStation) signInDirect(t *testing.T) string {
	t.Helper()
	code, body := revokeCall(t, "POST", js.srv.URL+"/api/login", "", `{"password":"`+enforceTestPassword+`"}`)
	return tokenFromLogin(t, code, body)
}

func (js joinedStation) signInThroughChannel(t *testing.T) string {
	t.Helper()
	code, body := channelCall(t, js.browser, "POST", "/api/login", "", `{"password":"`+enforceTestPassword+`"}`)
	return tokenFromLogin(t, code, body)
}

// joinBrowser registers the Ed25519 key built from seed as a browser key and
// returns its key id.
func (js joinedStation) joinBrowser(t *testing.T, owner string, seed byte) string {
	t.Helper()
	code, body := revokeCall(t, "POST", js.srv.URL+browserKeyPath, owner,
		`{"public_key":"`+encodeTestPublicKey(t, testEd25519Key(seed).Public())+`"}`)
	if code != http.StatusOK {
		t.Fatalf("join browser: want 200, got %d %s", code, body)
	}
	var res channelBrowserKeyResultDTO
	if err := json.Unmarshal([]byte(body), &res); err != nil {
		t.Fatal(err)
	}
	return res.KeyID
}

func (js joinedStation) turnOnThroughChannel(t *testing.T, owner string) string {
	t.Helper()
	code, body := channelCall(t, js.browser, "POST", "/api/channel/enforce", owner, "")
	if code != http.StatusOK {
		t.Fatalf("enforce on through the channel: want 200, got %d %s", code, body)
	}
	var res channelEnforceResultDTO
	if err := json.Unmarshal([]byte(body), &res); err != nil {
		t.Fatal(err)
	}
	return res.Token
}

// hostCLI runs `ocserverd channel-enforce` against this station's database and
// returns what it printed after the lines that say which station it opened.
func (js joinedStation) hostCLI(t *testing.T, args ...string) string {
	t.Helper()
	cfg := filepath.Join(filepath.Dir(js.dbPath), "absent.toml")
	env := envOf(map[string]string{envConfigPath: cfg, envDatabaseURL: "sqlite:///" + js.dbPath})
	var out strings.Builder
	if rc := cmdChannelEnforce(args, env, &out); rc != 0 {
		t.Fatalf("channel-enforce %v: rc %d %s", args, rc, out.String())
	}
	preamble := "[ocserverd] channel-enforce: config file = none (looked at " + cfg + ", from $OC_CONFIG)\n" +
		"[ocserverd] channel-enforce: to point this run at a config file, set OC_CONFIG=/path/to/oc.toml; it is set now, " +
		"but names a file that is not there, and while it is set ./oc.toml is not consulted. Without one, nothing is read " +
		"from oc.toml — $OC_DATABASE_URL and the built-in defaults decide the rest.\n" +
		"[ocserverd] channel-enforce: database    = " + js.dbPath + " (DSN sqlite:///" + js.dbPath + "), from $OC_DATABASE_URL\n"
	rest, ok := strings.CutPrefix(out.String(), preamble)
	if !ok {
		t.Fatalf("channel-enforce %v: want the output to start with\n%s\ngot\n%s", args, preamble, out.String())
	}
	// The first host command on a station whose ring predates it also records
	// the pre-ring secret; it changes nothing the serve verifies with.
	return strings.TrimPrefix(rest, "[ocserverd] settings: minted a fresh JWT signing secret into DB settings (new install)\n")
}

func (js joinedStation) putAdminAgent(t *testing.T, id string) string {
	t.Helper()
	putTestMember(t, js.api, Member{ID: id, Name: id, Kind: KindStaff, RoleKey: "assistant",
		Effort: "medium", DesiredState: DesiredStateOffline, RosterStatus: RosterStatusActive})
	tok, err := js.api.mintAgentToken(id, "", 3600)
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

// A small owner read whose answer does not depend on the token.
const loginProtectionPath = "/api/auth/login-protection"

const (
	cliOnOutput  = "[ocserverd] channel-enforce: on — only the encrypted channel is accepted; every credential issued before now has stopped working (share links keep working)\n"
	cliOffOutput = "[ocserverd] channel-enforce: off — direct connections are accepted again alongside the encrypted channel\n"

	invalidTokenBody = `{"error":{"code":"unauthorized","message":"invalid token"}}`
	ownerOnlyBody    = `{"error":{"code":"forbidden","message":"principal not permitted"}}`
)

func TestHandleChannelEnforceApiChannelEnforcePost(t *testing.T) {
	t.Run("from a direct connection it is refused and enforce stays off", func(t *testing.T) {
		js := newJoinedStation(t)
		code, body := js.call(t, "POST", "/api/channel/enforce", js.signInDirect(t))
		want := `{"error":{"code":"conflict","message":"turn enforce mode on from a browser that has joined the encrypted channel, ` +
			"or on the server host with `ocserverd channel-enforce on`: from a direct connection it would lock this browser out\"}}"
		if code != http.StatusConflict || body != want {
			t.Fatalf("direct enforce-on: want 409 %s, got %d %s", want, code, body)
		}
		if out := js.hostCLI(t); out != "[ocserverd] channel-enforce: off\n" {
			t.Fatalf("host status after a refused switch-on: got %q", out)
		}
	})

	t.Run("through a joined browser it turns on and every earlier credential stops working", func(t *testing.T) {
		js := newJoinedStation(t)
		oldOwner := js.signInDirect(t)
		putTestMember(t, js.api, Member{ID: "a-old", Name: "a-old", Kind: KindStaff, Effort: "medium",
			DesiredState: DesiredStateOffline, RosterStatus: RosterStatusActive})
		oldAgent, err := js.api.mintAgentToken("a-old", "", 3600)
		if err != nil {
			t.Fatal(err)
		}
		code, body := channelCall(t, js.browser, "POST", "/api/channel/enforce", oldOwner, "")
		if code != http.StatusOK {
			t.Fatalf("enforce on: want 200, got %d %s", code, body)
		}
		var res channelEnforceResultDTO
		if err := json.Unmarshal([]byte(body), &res); err != nil {
			t.Fatal(err)
		}
		if want := fmt.Sprintf(`{"enforce":true,"expires_in":3600,"token":%q}`, res.Token); body != want {
			t.Fatalf("enforce on: want %s, got %s", want, body)
		}
		for name, tok := range map[string]string{"old owner": oldOwner, "old agent": oldAgent} {
			if code, body := channelCall(t, js.browser, "GET", "/api/members", tok, ""); code != http.StatusUnauthorized || body != invalidTokenBody {
				t.Errorf("%s token through the channel: want 401 %s, got %d %s", name, invalidTokenBody, code, body)
			}
		}
		if code, body := channelCall(t, js.browser, "GET", loginProtectionPath, res.Token, ""); code != http.StatusOK {
			t.Errorf("the returned token through the channel: want 200, got %d %s", code, body)
		}
		if out := js.hostCLI(t); out != "[ocserverd] channel-enforce: on\n" {
			t.Errorf("host status: got %q", out)
		}
	})

	t.Run("a second press from the console leaves it on", func(t *testing.T) {
		js := newJoinedStation(t)
		tok := js.turnOnThroughChannel(t, js.signInDirect(t))
		js.turnOnThroughChannel(t, tok)
		if code, body := js.call(t, "GET", "/api/auth/status", ""); code != http.StatusOK {
			t.Fatalf("allow-listed probe: %d %s", code, body)
		}
		if code, body := js.call(t, "GET", "/api/members", tok); code != http.StatusForbidden || body != channelRequiredBody {
			t.Errorf("direct request after a second press: want 403 %s, got %d %s", channelRequiredBody, code, body)
		}
		if out := js.hostCLI(t); out != "[ocserverd] channel-enforce: on\n" {
			t.Errorf("host status after a second press: got %q", out)
		}
	})

	t.Run("an admin agent cannot turn it on", func(t *testing.T) {
		js := newJoinedStation(t)
		admin := js.putAdminAgent(t, "a-admin")
		if code, body := channelCall(t, js.browser, "POST", "/api/channel/enforce", admin, ""); code != http.StatusForbidden || body != ownerOnlyBody {
			t.Errorf("admin agent: want 403 %s, got %d %s", ownerOnlyBody, code, body)
		}
		if out := js.hostCLI(t); out != "[ocserverd] channel-enforce: off\n" {
			t.Errorf("host status: got %q", out)
		}
	})
}

func TestChannelEnforceGate(t *testing.T) {
	js := newJoinedStation(t)
	owner := js.signInDirect(t)
	putTestMember(t, js.api, Member{ID: "a-old", Name: "a-old", Kind: KindStaff, Effort: "medium",
		DesiredState: DesiredStateOffline, RosterStatus: RosterStatusActive})
	oldAgent, err := js.api.mintAgentToken("a-old", "", 3600)
	if err != nil {
		t.Fatal(err)
	}
	shareSig := shareSigForRing(js.api.keys, "att-0000000000000000")
	before := map[string]string{}
	for _, p := range []string{"/api/health", "/api/version", "/health", "/version"} {
		code, body := js.call(t, "GET", p, "")
		before[p] = fmt.Sprintf("%d %s", code, body)
	}
	fresh := js.turnOnThroughChannel(t, owner)

	t.Run("a direct request is refused whatever it carries", func(t *testing.T) {
		for _, c := range []struct{ name, method, path, token string }{
			{"fresh owner token", "GET", "/api/members", fresh},
			{"old owner token", "GET", "/api/members", owner},
			{"no token", "GET", "/api/members", ""},
			{"sign-in", "POST", "/api/login", ""},
			{"machine auto-join", "POST", "/api/machines/channel-key", oldAgent},
			{"old install script", "GET", "/install.sh?code=x", ""},
			{"password-join status", "GET", "/api/channel/join/status", fresh},
		} {
			if code, body := js.call(t, c.method, c.path, c.token); code != http.StatusForbidden || body != channelRequiredBody {
				t.Errorf("%s: %s %s want 403 %s, got %d %s", c.name, c.method, c.path, channelRequiredBody, code, body)
			}
		}
	})

	t.Run("a browser cannot join directly, even with a fresh owner credential", func(t *testing.T) {
		code, body := revokeCall(t, "POST", js.srv.URL+browserKeyPath, fresh,
			`{"public_key":"`+encodeTestPublicKey(t, testEd25519Key(0x23).Public())+`"}`)
		if code != http.StatusForbidden || body != channelRequiredBody {
			t.Errorf("direct POST %s: want 403 %s, got %d %s", browserKeyPath, channelRequiredBody, code, body)
		}
		if resp, body, err := channelDo(t, js.channelClientFor(t, 0x23), "GET", loginProtectionPath, fresh); err == nil || err.Error() != `Get "https://station`+loginProtectionPath+`": remote error: tls: bad certificate` {
			t.Errorf("the key offered directly: want the channel to refuse it at the handshake, got %v %v %s", resp, err, body)
		}
	})

	t.Run("a HEAD request is refused like a GET", func(t *testing.T) {
		req, _ := http.NewRequest("HEAD", js.srv.URL+"/api/members", nil)
		req.Header.Set("Authorization", "Bearer "+fresh)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden || resp.Header.Get("X-OC-Channel-Required") != "1" {
			t.Errorf("direct HEAD /api/members: want 403 with X-OC-Channel-Required: 1, got %d %q", resp.StatusCode, resp.Header.Get("X-OC-Channel-Required"))
		}
	})

	t.Run("while the switch cannot be read, a station that was closed stays closed", func(t *testing.T) {
		unreadableSettings(t, js.dal)
		if code, body := js.call(t, "GET", "/api/members", fresh); code != http.StatusForbidden || body != channelRequiredBody {
			t.Errorf("direct with the switch unreadable: want 403 %s, got %d %s", channelRequiredBody, code, body)
		}
	})

	t.Run("headers that look like the channel do not count", func(t *testing.T) {
		for _, h := range []string{"X-OC-Channel", "X-Forwarded-Channel", "X-Channel-Peer", "X-Channel-Key"} {
			req, _ := http.NewRequest("GET", js.srv.URL+"/api/members", nil)
			req.Header.Set("Authorization", "Bearer "+fresh)
			req.Header.Set(h, "1")
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			var sb strings.Builder
			_, _ = bufio.NewReader(resp.Body).WriteTo(&sb)
			resp.Body.Close()
			if resp.StatusCode != http.StatusForbidden || sb.String() != channelRequiredBody {
				t.Errorf("direct with %s: want 403 %s, got %d %s", h, channelRequiredBody, resp.StatusCode, sb.String())
			}
		}
	})

	t.Run("the refusal is marked by a header", func(t *testing.T) {
		for path, want := range map[string]int{"/api/members": http.StatusForbidden, "/api/events": http.StatusConflict} {
			req, _ := http.NewRequest("GET", js.srv.URL+path, nil)
			req.Header.Set("Authorization", "Bearer "+fresh)
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
			if resp.StatusCode != want || resp.Header.Get("X-OC-Channel-Required") != "1" {
				t.Errorf("direct GET %s: want %d with X-OC-Channel-Required: 1, got %d %q", path, want, resp.StatusCode, resp.Header.Get("X-OC-Channel-Required"))
			}
		}
	})

	t.Run("an old listener's event stream gets the 409 it ends itself on", func(t *testing.T) {
		if code, body := js.call(t, "GET", "/api/events", oldAgent); code != http.StatusConflict || body != channelRequiredBody {
			t.Errorf("direct GET /api/events: want 409 %s, got %d %s", channelRequiredBody, code, body)
		}
	})

	t.Run("the allow list answers as with enforce off", func(t *testing.T) {
		for p, want := range before {
			code, body := js.call(t, "GET", p, "")
			if got := fmt.Sprintf("%d %s", code, body); got != want {
				t.Errorf("direct GET %s: want %s, got %s", p, want, got)
			}
		}
		if code, body := js.call(t, "GET", "/api/auth/status", ""); code != http.StatusOK ||
			body != `{"password_set":true,"mfa_required":false,"passkey_login_available":false,"display_language":"","password_join_disabled":true}` {
			t.Errorf("direct GET /api/auth/status: got %d %s", code, body)
		}
		if code, body := js.call(t, "POST", "/in", ""); code != http.StatusOK {
			t.Errorf("direct POST /in: want 200, got %d %s", code, body)
		}
	})

	t.Run("a share link signed before enforce still opens without a credential", func(t *testing.T) {
		path := "/api/chat/attachment/att-0000000000000000?sig=" + shareSig
		if code, body := js.call(t, "GET", path, ""); code != http.StatusNotFound ||
			body != `{"error":{"code":"not_found","message":"attachment 'att-0000000000000000' not found"}}` {
			t.Errorf("old share link: want 404 attachment not found (the signature passed), got %d %s", code, body)
		}
		if code, body := js.call(t, "GET", "/api/chat/attachment/att-0000000000000000?sig=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", ""); code != http.StatusUnauthorized ||
			body != `{"error":{"code":"unauthorized","message":"invalid signature"}}` {
			t.Errorf("bad share sig: want 401 invalid signature, got %d %s", code, body)
		}
		if code, body := js.call(t, "GET", path, fresh); code != http.StatusForbidden || body != channelRequiredBody {
			t.Errorf("share route with a bearer, direct: want 403 %s, got %d %s", channelRequiredBody, code, body)
		}
	})

	t.Run("while the switch cannot be read, a station that was open stays open", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		unreadableSettings(t, js.dal)
		if code, body := js.call(t, "GET", "/api/machines/credential-policy", owner); code != http.StatusOK || body != `{"lifetime_secs":2592000}` {
			t.Errorf("direct with the switch unreadable: want 200 {\"lifetime_secs\":2592000}, got %d %s", code, body)
		}
	})
}

// unreadableSettings makes every read of the setting table fail until the
// test ends, as a database read error would.
func unreadableSettings(t *testing.T, d *DAL) {
	t.Helper()
	if _, err := d.wdb.Exec(`ALTER TABLE setting RENAME TO setting_away`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := d.wdb.Exec(`ALTER TABLE setting_away RENAME TO setting`); err != nil {
			t.Error(err)
		}
	})
}

func TestCmdChannelEnforce(t *testing.T) {
	t.Run("on: the running serve refuses direct requests and every earlier credential", func(t *testing.T) {
		js := newJoinedStation(t)
		oldOwner := js.signInDirect(t)
		shareSig := shareSigForRing(js.api.keys, "att-0000000000000001")
		if out := js.hostCLI(t, "on"); out != cliOnOutput {
			t.Fatalf("channel-enforce on: want %q, got %q", cliOnOutput, out)
		}
		if code, body := js.call(t, "GET", "/api/members", oldOwner); code != http.StatusForbidden || body != channelRequiredBody {
			t.Errorf("direct after on: want 403 %s, got %d %s", channelRequiredBody, code, body)
		}
		if code, body := channelCall(t, js.browser, "GET", "/api/members", oldOwner, ""); code != http.StatusUnauthorized || body != invalidTokenBody {
			t.Errorf("old owner token through the channel: want 401 %s, got %d %s", invalidTokenBody, code, body)
		}
		if code, body := channelCall(t, js.browser, "GET", loginProtectionPath, js.signInThroughChannel(t), ""); code != http.StatusOK {
			t.Errorf("a sign-in through the channel after on: want 200, got %d %s", code, body)
		}
		if code, body := js.call(t, "GET", "/api/chat/attachment/att-0000000000000001?sig="+shareSig, ""); code != http.StatusNotFound ||
			body != `{"error":{"code":"not_found","message":"attachment 'att-0000000000000001' not found"}}` {
			t.Errorf("old share link after on: want 404 attachment not found, got %d %s", code, body)
		}
	})

	t.Run("on again: credentials issued after the first on stop working too", func(t *testing.T) {
		js := newJoinedStation(t)
		js.hostCLI(t, "on")
		between := js.signInThroughChannel(t)
		if code, body := channelCall(t, js.browser, "GET", loginProtectionPath, between, ""); code != http.StatusOK {
			t.Fatalf("token issued after the first on: want 200, got %d %s", code, body)
		}
		if out := js.hostCLI(t, "on"); out != cliOnOutput {
			t.Fatalf("second channel-enforce on: want %q, got %q", cliOnOutput, out)
		}
		if code, body := channelCall(t, js.browser, "GET", loginProtectionPath, between, ""); code != http.StatusUnauthorized || body != invalidTokenBody {
			t.Errorf("token issued between the two: want 401 %s, got %d %s", invalidTokenBody, code, body)
		}
		if code, body := channelCall(t, js.browser, "GET", loginProtectionPath, js.signInThroughChannel(t), ""); code != http.StatusOK {
			t.Errorf("a sign-in after the second on: want 200, got %d %s", code, body)
		}
	})

	t.Run("off: direct requests work again and old credentials stay dead", func(t *testing.T) {
		js := newJoinedStation(t)
		oldOwner := js.signInDirect(t)
		js.hostCLI(t, "on")
		if out := js.hostCLI(t, "off"); out != cliOffOutput {
			t.Fatalf("channel-enforce off: want %q, got %q", cliOffOutput, out)
		}
		if code, body := js.call(t, "GET", "/api/members", oldOwner); code != http.StatusUnauthorized || body != invalidTokenBody {
			t.Errorf("old owner token after off: want 401 %s, got %d %s", invalidTokenBody, code, body)
		}
		if code, body := js.call(t, "GET", loginProtectionPath, js.signInDirect(t)); code != http.StatusOK {
			t.Errorf("a direct sign-in after off: want 200, got %d %s", code, body)
		}
		if out := js.hostCLI(t); out != "[ocserverd] channel-enforce: off\n" {
			t.Errorf("host status after off: got %q", out)
		}
	})

	t.Run("at the serve's own recheck interval it follows the host within seconds", func(t *testing.T) {
		js := newJoinedStationAtDefaultRecheck(t)
		owner := js.signInDirect(t)
		if code, body := js.call(t, "GET", loginProtectionPath, owner); code != http.StatusOK {
			t.Fatalf("direct before on: want 200, got %d %s", code, body)
		}
		js.hostCLI(t, "on")
		deadline := time.Now().Add(10 * time.Second)
		for {
			code, body := js.call(t, "GET", loginProtectionPath, owner)
			if code == http.StatusForbidden && body == channelRequiredBody {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("10s after on, a direct request still gets %d %s, want 403 %s", code, body, channelRequiredBody)
			}
			time.Sleep(100 * time.Millisecond)
		}
	})

	t.Run("help says what on and off do and which station", func(t *testing.T) {
		const want = `usage: ocserverd channel-enforce [on | off]
  (no argument)  show whether enforce mode is on
  on             accept only the encrypted channel: every credential issued before
                 now stops working and non-channel connections, including open
                 event streams, are refused (share links keep working); the
                 console can do this too
  off            accept old direct connections again; credentials that stopped
                 working when it was turned on stay invalid (only here, not in the console)
Like every ocserverd subcommand it acts on the station whose configuration it
reads: $OC_CONFIG, or ./oc.toml when unset. On a host with several stations, set
OC_CONFIG to this station's configuration file.
`
		for _, arg := range []string{"--help", "-h"} {
			var out strings.Builder
			env := func(string) string { t.Fatalf("%s must not read the environment or open a database", arg); return "" }
			if rc := cmdChannelEnforce([]string{arg}, env, &out); rc != 0 || out.String() != want {
				t.Errorf("%s: rc %d, want\n%s\ngot\n%s", arg, rc, want, out.String())
			}
		}
	})
}

// eventStream is one open GET /api/events; lines arrive on the channel, which
// closes when the server ends the stream.
type eventStream struct {
	lines chan string
}

func openEventStream(t *testing.T, c *http.Client, url, token string) eventStream {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	req, _ := http.NewRequestWithContext(ctx, "GET", url, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("open %s: want 200, got %d", url, resp.StatusCode)
	}
	es := eventStream{lines: make(chan string, 256)}
	go func() {
		defer close(es.lines)
		defer resp.Body.Close()
		sc := bufio.NewScanner(resp.Body)
		for sc.Scan() {
			es.lines <- sc.Text()
		}
	}()
	return es
}

// awaitClose drains the stream until the server ends it and returns what it
// sent; it fails the test when the stream is still open after d.
func (es eventStream) awaitClose(t *testing.T, d time.Duration) []string {
	t.Helper()
	var got []string
	deadline := time.After(d)
	for {
		select {
		case l, ok := <-es.lines:
			if !ok {
				return got
			}
			got = append(got, l)
		case <-deadline:
			t.Fatalf("the stream is still open after %s", d)
			return nil
		}
	}
}

// await returns the first data line containing want, failing after d.
func (es eventStream) await(t *testing.T, want string, d time.Duration) string {
	t.Helper()
	deadline := time.After(d)
	for {
		select {
		case l, ok := <-es.lines:
			if !ok {
				t.Fatalf("the stream ended before %q arrived", want)
			}
			if strings.HasPrefix(l, "data: ") && strings.Contains(l, want) {
				return l
			}
		case <-deadline:
			t.Fatalf("%q did not arrive within %s", want, d)
			return ""
		}
	}
}

// channelStreamClient is a channel client with no overall timeout, for a
// stream that stays open.
func channelStreamClient(t *testing.T, stationURL string, seed byte, pinnedSPKI []byte) *http.Client {
	t.Helper()
	conf := channelTLSConfig(t, testEd25519Key(seed), pinnedSPKI)
	tr := &http.Transport{DialTLSContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return channelDial(ctx, stationURL, conf)
	}}
	t.Cleanup(tr.CloseIdleConnections)
	return &http.Client{Transport: tr}
}

func TestChannelEnforceCutsDirectEventStreams(t *testing.T) {
	streamsBeforeOn := func(t *testing.T, js joinedStation, owner string) (direct, agent, viaChannel eventStream) {
		t.Helper()
		putTestMember(t, js.api, Member{ID: "a-legacy", Name: "a-legacy", Kind: KindStaff, Effort: "medium",
			DesiredState: DesiredStateOnline, RosterStatus: RosterStatusActive})
		agentTok, err := js.api.mintAgentToken("a-legacy", "", 3600)
		if err != nil {
			t.Fatal(err)
		}
		direct = openEventStream(t, http.DefaultClient, js.srv.URL+"/api/events", owner)
		agent = openEventStream(t, http.DefaultClient, js.srv.URL+"/api/events", agentTok)
		viaChannel = openEventStream(t, channelStreamClient(t, js.srv.URL, 0x21, js.api.channelID.spki), "https://station/api/events", owner)
		for !js.api.hub.IsOnline("a-legacy") {
			time.Sleep(10 * time.Millisecond)
		}
		return direct, agent, viaChannel
	}
	checkAfterOn := func(t *testing.T, js joinedStation, fresh string, direct, agent, viaChannel eventStream) {
		t.Helper()
		directLines := direct.awaitClose(t, 5*time.Second)
		agent.awaitClose(t, 5*time.Second)
		code, body := channelCall(t, js.browser, "POST", "/api/chat", fresh, `{"to":"a-legacy","body":"said after enforce mode went on"}`)
		var receipt struct {
			ID string `json:"id"`
		}
		if code != http.StatusOK || json.Unmarshal([]byte(body), &receipt) != nil || receipt.ID == "" {
			t.Fatalf("post chat through the channel: %d %s", code, body)
		}
		viaChannel.await(t, receipt.ID, 5*time.Second)
		for _, l := range directLines {
			if strings.Contains(l, receipt.ID) {
				t.Errorf("the direct stream carried %q", l)
			}
		}
		if js.api.hub.IsOnline("a-legacy") {
			t.Errorf("a-legacy still reads online after its direct stream was cut")
		}
	}

	t.Run("turned on from the console", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		direct, agent, viaChannel := streamsBeforeOn(t, js, owner)
		fresh := js.turnOnThroughChannel(t, owner)
		checkAfterOn(t, js, fresh, direct, agent, viaChannel)
	})

	t.Run("turned on by the host CLI", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		direct, agent, viaChannel := streamsBeforeOn(t, js, owner)
		js.hostCLI(t, "on")
		// Any request lets the serve notice the switch.
		if code, body := js.call(t, "GET", "/api/members", owner); code != http.StatusForbidden || body != channelRequiredBody {
			t.Fatalf("direct after on: want 403 %s, got %d %s", channelRequiredBody, code, body)
		}
		checkAfterOn(t, js, js.signInThroughChannel(t), direct, agent, viaChannel)
	})

	t.Run("turned on by the host CLI with no request after it", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		direct, agent, viaChannel := streamsBeforeOn(t, js, owner)
		js.hostCLI(t, "on")
		direct.awaitClose(t, 5*time.Second)
		agent.awaitClose(t, 5*time.Second)
		checkAfterOn(t, js, js.signInThroughChannel(t), direct, agent, viaChannel)
	})

	t.Run("a cut warden stream ends like any disconnect: its standing uninstall is consumed", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		warden := openEventStream(t, http.DefaultClient, js.srv.URL+"/api/events", putTestWarden(t, js.api, "m-direct"))
		for !js.api.hub.IsOnline("m-direct") {
			time.Sleep(10 * time.Millisecond)
		}
		if code, body := js.call(t, "POST", "/api/machines/m-direct/uninstall", owner); code != http.StatusOK {
			t.Fatalf("uninstall: want 200, got %d %s", code, body)
		}
		apiTestWantDesiredState(t, js.dal, "m-direct", DesiredStateUninstall)
		js.turnOnThroughChannel(t, owner)
		warden.awaitClose(t, 5*time.Second)
		deadline := time.Now().Add(5 * time.Second)
		for m, _ := js.dal.GetMember("m-direct"); m != nil && m.DesiredState == DesiredStateUninstall && time.Now().Before(deadline); m, _ = js.dal.GetMember("m-direct") {
			time.Sleep(10 * time.Millisecond)
		}
		apiTestWantDesiredState(t, js.dal, "m-direct", DesiredStateOffline)
	})
}

var keyIDPattern = regexp.MustCompile(`^ck-[0-9a-f]{12}$`)

// statusWithoutTimes is the status body with the key timestamps blanked: they
// are the wall clock at registration and first use.
func statusWithoutTimes(t *testing.T, body string) string {
	t.Helper()
	var st channelStatusDTO
	if err := json.Unmarshal([]byte(body), &st); err != nil {
		t.Fatalf("decode %s: %v", body, err)
	}
	for i := range st.Keys {
		st.Keys[i].CreatedTS = 0
		st.Keys[i].LastSeenTS = nil
	}
	out, err := json.Marshal(st)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

const (
	testServerFingerprint = "76805a63a6980c18075424a13f32772d02d7c71b4965754c1ce84f5841220327"
	// sha256 of the SPKI of the Ed25519 keys whose seed is 32 bytes of 0x21 /
	// 0x22, computed with openssl outside this code.
	testBrowserFingerprint21 = "aae257fc4d984235acb8289097669ef4391af74323316633d65ab02d1ef2eb25"
	testBrowserFingerprint22 = "744f36cca67eb1912cb282e08e86bd2fe0d09004a28cf6e7c6bd56cdd6bf65aa"
	// The P-256 keys whose private scalar is 32 bytes of 0x31 / 0x35 / 0x37, the same way.
	testMachineFingerprint31 = "9464c43c42aebfebabf70ac3cb0b245123ce8d43bcbb9d53698d489ba50012e4"
	testMachineFingerprint35 = "ec07384c3a254d029f36dbf66da4e6e5fe9f7e14aa99413164002e8621c667fc"
	testMachineFingerprint37 = "e1c7f603d77eb1eb693916bf62346ebaa6ef6dda17d02014dac9239760a32d93"
)

func TestHandleChannelKeyRemoveApiChannelKeysKeyIdRemovePost(t *testing.T) {
	t.Run("the removed key no longer opens the channel", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		second := js.joinBrowser(t, owner, 0x22)
		secondClient := js.channelClientFor(t, 0x22)
		if code, body := channelCall(t, secondClient, "GET", loginProtectionPath, owner, ""); code != http.StatusOK {
			t.Fatalf("second browser before removal: want 200, got %d %s", code, body)
		}
		code, body := js.call(t, "POST", "/api/channel/keys/"+second+"/remove", owner)
		want := `{"enforce":false,"server_fingerprint":"` + testServerFingerprint + `","keys":[` +
			`{"created_ts":0,"fingerprint":"` + testBrowserFingerprint21 + `","key_id":"` + js.browserKeyID + `","kind":"browser","label":"browser","last_seen_ts":null,"machine_id":null,"status":"active"},` +
			`{"created_ts":0,"fingerprint":"` + testBrowserFingerprint22 + `","key_id":"` + second + `","kind":"browser","label":"browser","last_seen_ts":null,"machine_id":null,"status":"revoked"}` +
			`],"machines":[{"machine_id":"m-server-self","state":"not_joined"}],"legacy_member_ids":[]}`
		if code != http.StatusOK || statusWithoutTimes(t, body) != want {
			t.Fatalf("remove: want 200 %s, got %d %s", want, code, body)
		}
		resp, refused, err := channelDo(t, secondClient, "GET", loginProtectionPath, owner)
		wantRefused := `{"error":{"code":"forbidden","message":"channel client key refused: client key ` + second + ` is revoked"}}`
		if err != nil {
			t.Errorf("removed key through the channel: want 403 %s, got %v", wantRefused, err)
		} else if resp.StatusCode != http.StatusForbidden || refused != wantRefused {
			t.Errorf("removed key through the channel: want 403 %s, got %d %s", wantRefused, resp.StatusCode, refused)
		}
		if code, body := channelCall(t, js.browser, "GET", loginProtectionPath, owner, ""); code != http.StatusOK {
			t.Errorf("the other browser after the removal: want 200, got %d %s", code, body)
		}
	})

	t.Run("an unknown key is 404", func(t *testing.T) {
		js := newJoinedStation(t)
		code, body := js.call(t, "POST", "/api/channel/keys/ck-000000000000/remove", js.signInDirect(t))
		if want := `{"error":{"code":"not_found","message":"no channel client key ck-000000000000"}}`; code != http.StatusNotFound || body != want {
			t.Errorf("remove unknown key: want 404 %s, got %d %s", want, code, body)
		}
	})

	t.Run("an admin agent cannot remove a key", func(t *testing.T) {
		js := newJoinedStation(t)
		admin := js.putAdminAgent(t, "a-admin")
		if code, body := js.call(t, "POST", "/api/channel/keys/"+js.browserKeyID+"/remove", admin); code != http.StatusForbidden || body != ownerOnlyBody {
			t.Errorf("admin agent: want 403 %s, got %d %s", ownerOnlyBody, code, body)
		}
		if code, body := channelCall(t, js.browser, "GET", loginProtectionPath, js.signInDirect(t), ""); code != http.StatusOK {
			t.Errorf("the browser after the refused removal: want 200, got %d %s", code, body)
		}
	})
}

// legacyStation has one member online through a joined machine's channel key
// and one online on a direct connection.
func legacyStation(t *testing.T) (joinedStation, string) {
	t.Helper()
	js := newJoinedStation(t)
	putTestWarden(t, js.api, "m-joined")
	machineKey := testP256Key(t, 0x31)
	machineKeyID := registerTestMachineKey(t, js.api, "m-joined", machineKey).ID
	for _, id := range []string{"a-direct", "a-channel"} {
		putTestMember(t, js.api, Member{ID: id, Name: id, Kind: KindStaff, Effort: "medium",
			DesiredState: DesiredStateOnline, RosterStatus: RosterStatusActive})
	}
	direct, err := js.api.mintAgentToken("a-direct", "", 3600)
	if err != nil {
		t.Fatal(err)
	}
	viaChannel, err := js.api.mintAgentToken("a-channel", "m-joined", 3600)
	if err != nil {
		t.Fatal(err)
	}
	openEventStream(t, http.DefaultClient, js.srv.URL+"/api/events", direct)
	conf := channelTLSConfig(t, machineKey, js.api.channelID.spki)
	tr := &http.Transport{DialTLSContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return channelDial(ctx, js.srv.URL, conf)
	}}
	t.Cleanup(tr.CloseIdleConnections)
	openEventStream(t, &http.Client{Transport: tr}, "https://station/api/events", viaChannel)
	for !js.api.hub.IsOnline("a-direct") || !js.api.hub.IsOnline("a-channel") {
		time.Sleep(10 * time.Millisecond)
	}
	return js, machineKeyID
}

func TestHandleChannelStatusApiChannelStatusGet(t *testing.T) {
	t.Run("lists the members whose live connection is direct", func(t *testing.T) {
		js, machineKeyID := legacyStation(t)
		code, body := channelCall(t, js.browser, "GET", "/api/channel/status", js.signInDirect(t), "")
		want := `{"enforce":false,"server_fingerprint":"` + testServerFingerprint + `","keys":[` +
			`{"created_ts":0,"fingerprint":"` + testBrowserFingerprint21 + `","key_id":"` + js.browserKeyID + `","kind":"browser","label":"browser","last_seen_ts":null,"machine_id":null,"status":"active"},` +
			`{"created_ts":0,"fingerprint":"` + testMachineFingerprint31 + `","key_id":"` + machineKeyID + `","kind":"machine","label":"","last_seen_ts":null,"machine_id":"m-joined","status":"active"}` +
			`],"machines":[{"machine_id":"m-joined","state":"joined"},{"machine_id":"m-server-self","state":"not_joined"}],"legacy_member_ids":["a-direct"]}`
		if code != http.StatusOK || statusWithoutTimes(t, body) != want {
			t.Errorf("status: want 200 %s, got %d %s", want, code, body)
		}
	})
}

// cutOffStation has, on direct connections: Ada on a joined machine, the
// assistant on the same machine, Gus on a machine with a live key that another
// key tried to register for (marked red), Bo and his machine's warden on a
// machine that has not joined, Dee on the server host, which has not joined
// either (or whose key the Owner removed: serverHostKeyRemoved), and Eve and
// Fay, being stopped, on the joined and the unjoined machine; the outsource
// workers Kit and Lin on the joined and the unjoined machine and Moe, being
// stopped, on the joined one; and Cy through the channel. ownerEvents is the Owner's event stream through the channel.
type cutOffFixture struct {
	joinedStation
	ownerEvents eventStream
}

func cutOffStation(t *testing.T, serverHostKeyRemoved bool) cutOffFixture {
	t.Helper()
	js := newJoinedStation(t)
	mira, err := js.dal.GetMember(seedMiraID)
	if err != nil || mira == nil {
		t.Fatalf("seeded assistant: %+v %v", mira, err)
	}
	mira.DesiredState = DesiredStateOnline
	putTestMember(t, js.api, *mira)
	putTestWarden(t, js.api, "m-joined")
	if err := js.dal.PutMachineAlias(MachineAlias{MachineID: "m-joined", DisplayName: "Studio Mac"}); err != nil {
		t.Fatal(err)
	}
	machineKey := testP256Key(t, 0x31)
	registerTestMachineKey(t, js.api, "m-joined", machineKey)
	marked := putTestWarden(t, js.api, "m-marked")
	registerTestMachineKey(t, js.api, "m-marked", testP256Key(t, 0x32))
	if code, body := registerChannelKey(t, js.api, marked, `{"public_key":"`+encodeTestPublicKey(t, testP256Key(t, 0x33).Public())+`"}`); code != http.StatusConflict {
		t.Fatalf("a second key for m-marked: want 409, got %d %s", code, body)
	}
	if serverHostKeyRemoved {
		removeTestChannelKey(t, js.api, registerTestMachineKey(t, js.api, ServerSelfHost, testP256Key(t, 0x34)).ID)
	}
	unjoinedWarden := putTestWarden(t, js.api, "m-unjoined")
	for id, name := range map[string]string{"a-ada": "Ada", "a-bo": "Bo", "a-cy": "Cy", "a-dee": "Dee", "a-gus": "Gus"} {
		putTestMember(t, js.api, Member{ID: id, Name: name, Kind: KindStaff, Effort: "medium",
			DesiredState: DesiredStateOnline, RosterStatus: RosterStatusActive})
	}
	for id, name := range map[string]string{"a-eve": "Eve", "a-fay": "Fay"} {
		putTestMember(t, js.api, Member{ID: id, Name: name, Kind: KindStaff, Effort: "medium",
			DesiredState: DesiredStateOffline, StoppingSince: nowSecs(), RosterStatus: RosterStatusActive})
	}
	for _, w := range []OutsourceWorker{
		{ID: "ow-00000000000a", Codename: "Kit", DesiredState: DesiredStateOnline},
		{ID: "ow-00000000000b", Codename: "Lin", DesiredState: DesiredStateOnline},
		{ID: "ow-00000000000c", Codename: "Moe", DesiredState: DesiredStateOffline, StoppingSince: nowSecs()},
	} {
		w.TaskID, w.Status, w.Runtime, w.Model, w.Effort = "T-1", WorkerStatusActive, "claude", "sonnet", "medium"
		putWorkerFixture(t, js.api, w)
	}
	for _, c := range []struct{ id, machine string }{{"a-ada", "m-joined"}, {seedMiraID, "m-joined"}, {"a-gus", "m-marked"},
		{"a-bo", "m-unjoined"}, {"a-dee", ServerSelfHost}, {"a-eve", "m-joined"}, {"a-fay", "m-unjoined"},
		{"ow-00000000000a", "m-joined"}, {"ow-00000000000b", "m-unjoined"}, {"ow-00000000000c", "m-joined"}} {
		tok, err := js.api.mintAgentToken(c.id, c.machine, 3600)
		if err != nil {
			t.Fatal(err)
		}
		openEventStream(t, http.DefaultClient, js.srv.URL+"/api/events", tok)
	}
	openEventStream(t, http.DefaultClient, js.srv.URL+"/api/events", unjoinedWarden)
	cy, err := js.api.mintAgentToken("a-cy", "m-joined", 3600)
	if err != nil {
		t.Fatal(err)
	}
	conf := channelTLSConfig(t, machineKey, js.api.channelID.spki)
	tr := &http.Transport{DialTLSContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return channelDial(ctx, js.srv.URL, conf)
	}}
	t.Cleanup(tr.CloseIdleConnections)
	openEventStream(t, &http.Client{Transport: tr}, "https://station/api/events", cy)
	for _, id := range []string{"a-ada", seedMiraID, "a-gus", "a-bo", "a-dee", "a-eve", "a-fay", "m-unjoined", "a-cy",
		"ow-00000000000a", "ow-00000000000b", "ow-00000000000c"} {
		for !js.api.hub.IsOnline(id) {
			time.Sleep(10 * time.Millisecond)
		}
	}
	owner := openEventStream(t, channelStreamClient(t, js.srv.URL, 0x21, js.api.channelID.spki), "https://station/api/events", js.signInDirect(t))
	return cutOffFixture{joinedStation: js, ownerEvents: owner}
}

type assistantNotice struct {
	From string         `json:"from"`
	To   string         `json:"to"`
	Body string         `json:"body"`
	Meta map[string]any `json:"meta"`
}

// systemMessagesToAssistant reads the assistant's chat as the Owner does,
// through the channel, and keeps the system messages.
func systemMessagesToAssistant(t *testing.T, js joinedStation, owner string) []assistantNotice {
	t.Helper()
	code, body := channelCall(t, js.browser, "GET", "/api/chat?with="+seedMiraID+"&limit=50", owner, "")
	if code != http.StatusOK {
		t.Fatalf("GET /api/chat: %d %s", code, body)
	}
	var page struct {
		Messages []assistantNotice `json:"messages"`
	}
	if err := json.Unmarshal([]byte(body), &page); err != nil {
		t.Fatalf("chat page: %v %s", err, body)
	}
	out := []assistantNotice{}
	for _, m := range page.Messages {
		if m.From == wireSystemSender {
			out = append(out, m)
		}
	}
	return out
}

// awaitNotice waits for the chat event the notice publishes once it is stored.
func (f cutOffFixture) awaitNotice(t *testing.T) {
	t.Helper()
	f.ownerEvents.await(t, `"from":"system"`, 5*time.Second)
}

const (
	cutOffNoticeHead = "[OffiCraft system notice]\n\n" +
		"Enforce mode of the encrypted channel has just been turned on: this station now accepts only requests that come " +
		"through the encrypted channel. The members below were still connected the old direct way, so they have been cut " +
		"off: they cannot reach the station, and messages and refocus requests do not reach them. A member that is started " +
		"again connects through the encrypted channel by itself. Please get them started again.\n\n" +
		"Start these members again:\n" +
		"- Ada (a-ada), on Studio Mac (m-joined)\n" +
		"- Gus (a-gus), on m-marked\n" +
		"- Mira (mira), on Studio Mac (m-joined)\n" +
		"- Kit (ow-00000000000a), on Studio Mac (m-joined)\n\n" +
		"For each of them, call get_member first: if it is online, it has already been started again, so leave it. " +
		"Otherwise call activate_member with its id: the station stops the member's old session on its machine and starts " +
		"a new one. Do not use refocus_member or accelerated_stop_member: they reach a member only through the connection " +
		"that was cut. Do not use force_stop_member: it stops the member and leaves it down. If a member is still not " +
		"online about ten minutes after activate_member, tell the Owner.\n\n" +
		"These members run on a machine that has not joined the encrypted channel, so do not start them again: that " +
		"machine's warden cannot reach the station either, and a start would not arrive.\n" +
		"- Bo (a-bo), on m-unjoined\n" +
		"- Dee (a-dee), on This server (m-server-self)\n" +
		"- Lin (ow-00000000000b), on m-unjoined\n\n" +
		"A machine joins when its warden is reinstalled with a new install command, which only the Owner can generate: " +
		"ask the Owner to reinstall the warden on each machine named here."
	cutOffNoticeServerHostException = " The station's own machine (m-server-self) is the exception: " +
		"install_warden_on_server_host reinstalls its warden and joins it, and you can call it yourself."
	cutOffNoticeTail = " Call list_machines to see whether a machine is online again. Once it is, for each of its members " +
		"listed here, call get_member first: if it is online, it has already been started again, so leave it. Otherwise " +
		"call activate_member with its id.\n\n" +
		"You (mira) are on this list too: this message reaches you only once you are back on the encrypted channel, so " +
		"there is nothing to do for yourself. Take care of the others."
)

func wantCutOffNotice(t *testing.T, got []assistantNotice, body string) {
	t.Helper()
	want := []assistantNotice{{
		From: "system", To: "mira", Body: body,
		Meta: map[string]any{"channel_enforce_cut_off": map[string]any{"member_ids": []any{"a-ada", "a-bo", "a-dee", "a-gus", "mira", "ow-00000000000a", "ow-00000000000b"}}},
	}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("system messages to the assistant:\n got %#v\nwant %#v", got, want)
	}
}

func TestChannelEnforceTellsTheAssistantWhoWasCutOff(t *testing.T) {
	const notice = cutOffNoticeHead + cutOffNoticeServerHostException + cutOffNoticeTail

	t.Run("turned on from the console: one message naming the cut-off members, none for a second press", func(t *testing.T) {
		f := cutOffStation(t, false)
		fresh := f.turnOnThroughChannel(t, f.signInDirect(t))
		f.awaitNotice(t)
		wantCutOffNotice(t, systemMessagesToAssistant(t, f.joinedStation, fresh), notice)
		again := f.turnOnThroughChannel(t, fresh)
		wantCutOffNotice(t, systemMessagesToAssistant(t, f.joinedStation, again), notice)
	})

	t.Run("turned on by the host CLI: the running serve sends it once, and none for a second on", func(t *testing.T) {
		f := cutOffStation(t, false)
		f.hostCLI(t, "on")
		owner := f.signInThroughChannel(t)
		f.awaitNotice(t)
		wantCutOffNotice(t, systemMessagesToAssistant(t, f.joinedStation, owner), notice)
		f.hostCLI(t, "on")
		if code, body := channelCall(t, f.browser, "GET", loginProtectionPath, owner, ""); code != http.StatusUnauthorized || body != invalidTokenBody {
			t.Fatalf("a token from before the second on: want 401 %s, got %d %s", invalidTokenBody, code, body)
		}
		wantCutOffNotice(t, systemMessagesToAssistant(t, f.joinedStation, f.signInThroughChannel(t)), notice)
	})

	t.Run("turned on by the host CLI and then from the console before the serve saw the switch: one message", func(t *testing.T) {
		f := cutOffStation(t, false)
		f.api.channelEnforce.recheck = time.Hour
		owner := f.signInThroughChannel(t)
		f.hostCLI(t, "on")
		fresh := f.turnOnThroughChannel(t, owner)
		f.awaitNotice(t)
		wantCutOffNotice(t, systemMessagesToAssistant(t, f.joinedStation, fresh), notice)
	})

	t.Run("a server host whose key the Owner removed is the Owner's to reinstall, like any other machine", func(t *testing.T) {
		f := cutOffStation(t, true)
		fresh := f.turnOnThroughChannel(t, f.signInDirect(t))
		f.awaitNotice(t)
		wantCutOffNotice(t, systemMessagesToAssistant(t, f.joinedStation, fresh), cutOffNoticeHead+cutOffNoticeTail)
	})

	t.Run("with nobody on a direct connection there is no message", func(t *testing.T) {
		js := newJoinedStation(t)
		cy, err := js.api.mintAgentToken(seedMiraID, "", 3600)
		if err != nil {
			t.Fatal(err)
		}
		openEventStream(t, channelStreamClient(t, js.srv.URL, 0x21, js.api.channelID.spki), "https://station/api/events", cy)
		for !js.api.hub.IsOnline(seedMiraID) {
			time.Sleep(10 * time.Millisecond)
		}
		fresh := js.turnOnThroughChannel(t, js.signInDirect(t))
		if got := systemMessagesToAssistant(t, js, fresh); len(got) != 0 {
			t.Errorf("system messages to the assistant: want none, got %#v", got)
		}
	})
}

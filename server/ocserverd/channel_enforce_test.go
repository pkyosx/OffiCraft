package main

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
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
	// The wait after a start has its own tests (channel_restart_grace_test.go).
	api.channelRestartGrace = 0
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

// What the console sends to turn enforce mode on.
const enforceTestPasswordBody = `{"current_password":"` + enforceTestPassword + `"}`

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
	st.api.channelID = testChannelIdentityIn(t, filepath.Dir(st.dbPath))
	st.api.channel = newChannelGateway(st.api)
	st.api.channel.start(context.Background())
	t.Cleanup(st.api.channel.close)
	st.withPasswordJoin(t)
	js := joinedStation{enforceStack: st}
	js.browserKeyID = js.joinBrowser(t, js.signInDirect(t), 0x21)
	js.browser = js.channelClientFor(t, 0x21)
	return js
}

// withPasswordJoin gives the station its OPAQUE key material where serve
// keeps it, beside the database, and an owner password signed in with once,
// so the password-join record exists.
func (st enforceStack) withPasswordJoin(t *testing.T) {
	t.Helper()
	j, err := loadOrCreateChannelJoin(channelOpaqueKeyPathFor(st.dbPath))
	if err != nil {
		t.Fatal(err)
	}
	st.api.channelJoin = j
	phc, err := hashPassword(enforceTestPassword)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.dal.PutSetting(settingPasswordHash, phc); err != nil {
		t.Fatal(err)
	}
	st.api.passwordHash = phc
	joinedStation{enforceStack: st}.signInDirect(t)
	if !st.api.passwordJoinReady() {
		t.Fatal("the password sign-in did not create the OPAQUE record")
	}
}

// resetPasswordOnHostAndRestart runs `ocserverd set-password` and gives the
// server what its next start loads. It returns what the command printed.
func (js joinedStation) resetPasswordOnHostAndRestart(t *testing.T, password string) string {
	t.Helper()
	var out strings.Builder
	if rc := cmdSetPassword(envOf(map[string]string{
		envConfigPath: filepath.Join(filepath.Dir(js.dbPath), "absent.toml"), envDatabaseURL: "sqlite:///" + js.dbPath, envNewPassword: password,
	}), &out); rc != 0 {
		t.Fatalf("set-password: rc %d %s", rc, out.String())
	}
	phc, err := js.dal.GetSetting(settingPasswordHash)
	if err != nil || phc == nil {
		t.Fatalf("stored password hash: %v %v", phc, err)
	}
	js.api.passwordHash = *phc
	return out.String()
}

func (js joinedStation) withOpaqueKeyFileAway(t *testing.T, during func()) {
	t.Helper()
	path := channelOpaqueKeyPathFor(js.dbPath)
	if err := os.Rename(path, path+".away"); err != nil {
		t.Fatal(err)
	}
	during()
	if err := os.Rename(path+".away", path); err != nil {
		t.Fatal(err)
	}
}

// withoutPasswordJoinRecord puts the station where an upgrade leaves it: a
// password and key material, but no password-join record yet.
func (js joinedStation) withoutPasswordJoinRecord(t *testing.T) {
	t.Helper()
	if err := js.dal.DeleteSetting(settingOpaqueRecord); err != nil {
		t.Fatal(err)
	}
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

// revokeOnNextLookup revokes keyID right after the next request's key was looked
// up and found active.
func (js joinedStation) revokeOnNextLookup(t *testing.T, keyID string) {
	t.Helper()
	lookUp := js.api.channel.lookUpKey
	var once sync.Once
	js.api.channel.lookUpKey = func(spki []byte) (*ChannelClientKey, error) {
		k, err := lookUp(spki)
		once.Do(func() { revokeTestChannelKey(t, js.api, keyID) })
		return k, err
	}
}

func wantNoTestBrowserKey(t *testing.T, d *DAL, seed byte) {
	t.Helper()
	spki, err := x509.MarshalPKIXPublicKey(testEd25519Key(seed).Public())
	if err != nil {
		t.Fatal(err)
	}
	if k, err := d.GetChannelClientKeyByPublicKey(spki); err != nil || k != nil {
		t.Errorf("stored key: want none, got %+v %v", k, err)
	}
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
	code, body := channelCall(t, js.browser, "POST", "/api/channel/enforce", owner, enforceTestPasswordBody)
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
// returns what it printed about the switch. Its config names a port nothing
// listens on, so the command does not wait and js.srv has not noticed the change
// yet; TestCmdChannelEnforceWaitsForTheServer covers the wait.
func (js joinedStation) hostCLI(t *testing.T, args ...string) string {
	t.Helper()
	rc, out := js.hostCLIOnPort(t, 1, args...)
	if rc != 0 {
		t.Fatalf("channel-enforce %v: rc %d %s", args, rc, out)
	}
	if len(args) == 0 {
		return out
	}
	rest, ok := strings.CutSuffix(out, noStationOnPort1Line)
	if !ok {
		t.Fatalf("channel-enforce %v: want the output to end with\n%s\ngot\n%s", args, noStationOnPort1Line, out)
	}
	return rest
}

const noStationOnPort1Line = "[ocserverd] channel-enforce: no station answers on port 1; if this station is not running, the setting applies at its next start\n"

func (js joinedStation) hostCLIOnPort(t *testing.T, port int, args ...string) (int, string) {
	t.Helper()
	cfg := filepath.Join(t.TempDir(), "oc.toml")
	if err := os.WriteFile(cfg, []byte(fmt.Sprintf("[server]\nport = %d\n", port)), 0o600); err != nil {
		t.Fatal(err)
	}
	var out strings.Builder
	rc := cmdChannelEnforce(args, envOf(map[string]string{envConfigPath: cfg, envDatabaseURL: "sqlite:///" + js.dbPath}), &out)
	preamble := "[ocserverd] channel-enforce: station     = not a station folder of this account — see the database below\n" +
		"[ocserverd] channel-enforce: config file = " + cfg + " (from $OC_CONFIG)\n" +
		"[ocserverd] channel-enforce: database    = " + js.dbPath + " (DSN sqlite:///" + js.dbPath + "), from $OC_DATABASE_URL\n"
	rest, ok := strings.CutPrefix(out.String(), preamble)
	if !ok {
		t.Fatalf("channel-enforce %v: want the output to start with\n%s\ngot\n%s", args, preamble, out.String())
	}
	// The first host command on a station whose ring predates it also records
	// the pre-ring secret; it changes nothing the serve verifies with.
	return rc, strings.TrimPrefix(rest, "[ocserverd] settings: minted a fresh JWT signing secret into DB settings (new install)\n")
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
	cliOnOutput = "[ocserverd] channel-enforce: on — only the encrypted channel is accepted; every credential issued before now has stopped working (share links keep working)\n" +
		cliOnOthersLine
	cliOnOthersLine = "[ocserverd] channel-enforce: any other member still connected the old direct way is cut off too (the console lists them under the avatar menu › Channel encryption before it is turned on); one whose machine has joined is started again through the encrypted channel by the server within a few minutes, and one whose machine has not joined stays offline until that machine is installed again\n"
	// The status lines also name the station's key: the fixed test identity.
	hostCLIFingerprintLine = "[ocserverd] channel-enforce: server key fingerprint (SHA-256): " + testServerFingerprint + "\n"
	cliStatusOff           = "[ocserverd] channel-enforce: off\n" + hostCLIFingerprintLine
	cliStatusOn            = "[ocserverd] channel-enforce: on\n" + hostCLIFingerprintLine
	cliOffOutput           = "[ocserverd] channel-enforce: off — direct connections are accepted again alongside the encrypted channel\n"
	cliAlreadyOnOutput     = "[ocserverd] channel-enforce: already on — nothing changed: the signing key stays and every credential keeps working " +
		"(to make every credential issued so far stop working, run `ocserverd channel-enforce off` and then `ocserverd channel-enforce on`)\n"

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
		if out := js.hostCLI(t); out != cliStatusOff {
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
		code, body := channelCall(t, js.browser, "POST", "/api/channel/enforce", oldOwner, enforceTestPasswordBody)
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
		if out := js.hostCLI(t); out != cliStatusOn {
			t.Errorf("host status: got %q", out)
		}
	})

	t.Run("a second press from the console leaves it on and signs no other session out", func(t *testing.T) {
		js := newJoinedStation(t)
		tok := js.turnOnThroughChannel(t, js.signInDirect(t))
		other := js.signInThroughChannel(t)
		ring := js.api.keys.activeKeyID()
		if code, body := channelCall(t, js.browser, "POST", "/api/channel/enforce", tok, enforceTestPasswordBody); code != http.StatusOK || body != `{"enforce":true}` {
			t.Fatalf("a second press: want 200 {\"enforce\":true} with no token, got %d %s", code, body)
		}
		for name, tk := range map[string]string{"the pressing session's token": tok, "another session's token": other} {
			if code, body := channelCall(t, js.browser, "GET", loginProtectionPath, tk, ""); code != http.StatusOK {
				t.Errorf("%s after a second press: want 200, got %d %s", name, code, body)
			}
		}
		if got := js.api.keys.activeKeyID(); got != ring {
			t.Errorf("signing key after a second press: want %s unchanged, got %s", ring, got)
		}
		if code, body := js.call(t, "GET", "/api/auth/status", ""); code != http.StatusOK {
			t.Fatalf("allow-listed probe: %d %s", code, body)
		}
		if code, body := js.call(t, "GET", "/api/members", tok); code != http.StatusForbidden || body != channelRequiredBody {
			t.Errorf("direct request after a second press: want 403 %s, got %d %s", channelRequiredBody, code, body)
		}
		if out := js.hostCLI(t); out != cliStatusOn {
			t.Errorf("host status after a second press: got %q", out)
		}
	})

	t.Run("a press while it is on and a machine has not joined says it is on, not that the migration is incomplete", func(t *testing.T) {
		js := newJoinedStation(t)
		tok := js.turnOnThroughChannel(t, js.signInDirect(t))
		putTestMember(t, js.api, Member{ID: "m-late", Name: "m-late", Kind: KindWarden, Effort: "medium",
			DesiredState: DesiredStateOffline, RosterStatus: RosterStatusActive, SessionBootTS: 1})
		if mig, err := js.api.channelMigrationState(); err != nil || mig.complete() {
			t.Fatalf("setup: want a machine that has not joined, got complete=%v err=%v", mig.complete(), err)
		}
		if code, body := channelCall(t, js.browser, "POST", "/api/channel/enforce", tok, enforceTestPasswordBody); code != http.StatusOK || body != `{"enforce":true}` {
			t.Fatalf("a press while on: want 200 {\"enforce\":true}, got %d %s", code, body)
		}
	})

	t.Run("a wrong or empty password turns nothing on and makes no record", func(t *testing.T) {
		js := newJoinedStation(t)
		js.withoutPasswordJoinRecord(t)
		owner := js.ownerToken(t)
		ring := js.api.keys.activeKeyID()
		for _, body := range []string{`{"current_password":"not the password"}`, `{"current_password":""}`, `{"current_password":null}`} {
			code, got := channelCall(t, js.browser, "POST", "/api/channel/enforce", owner, body)
			if want := `{"error":{"code":"unauthorized","message":"invalid password"}}`; code != http.StatusUnauthorized || got != want {
				t.Errorf("enforce on with %s: want 401 %s, got %d %s", body, want, code, got)
			}
		}
		if out := js.hostCLI(t); out != cliStatusOff {
			t.Errorf("host status after the refusals: got %q", out)
		}
		if got := js.api.keys.activeKeyID(); got != ring {
			t.Errorf("signing key after the refusals: want %s unchanged, got %s", ring, got)
		}
		if raw, err := js.dal.GetSetting(settingOpaqueRecord); err != nil || raw != nil {
			t.Errorf("password-join record after the refusals: want none, got %v %v", raw, err)
		}
		if code, body := channelCall(t, js.browser, "GET", loginProtectionPath, owner, ""); code != http.StatusOK {
			t.Errorf("the session after the refusals: want 200, got %d %s", code, body)
		}
	})

	t.Run("without the password in the body it is refused", func(t *testing.T) {
		js := newJoinedStation(t)
		want := `{"error":{"code":"validation_error","message":"field required: current_password"}}`
		if code, body := channelCall(t, js.browser, "POST", "/api/channel/enforce", js.signInDirect(t), ""); code != http.StatusUnprocessableEntity || body != want {
			t.Errorf("enforce on without a body: want 422 %s, got %d %s", want, code, body)
		}
		if out := js.hostCLI(t); out != cliStatusOff {
			t.Errorf("host status: got %q", out)
		}
	})

	for name, leave := range map[string]func(t *testing.T, js joinedStation) string{
		"no password sign-in has ever made a record": func(t *testing.T, js joinedStation) string {
			js.withoutPasswordJoinRecord(t)
			return enforceTestPassword
		},
		"the password was reset on the host while channel-opaque.key was away": func(t *testing.T, js joinedStation) string {
			js.withOpaqueKeyFileAway(t, func() { js.resetPasswordOnHostAndRestart(t, "reset on the host") })
			return "reset on the host"
		},
	} {
		t.Run("with the right password it turns on and a new browser joins with that password, when "+name, func(t *testing.T) {
			js := newJoinedStation(t)
			password := leave(t, js)
			if js.api.passwordJoinReady() {
				t.Fatal("setup: want no usable password-join record")
			}
			code, body := channelCall(t, js.browser, "POST", "/api/channel/enforce", js.ownerToken(t), `{"current_password":"`+password+`"}`)
			var res channelEnforceResultDTO
			if err := json.Unmarshal([]byte(body), &res); err != nil {
				t.Fatal(err)
			}
			if want := `{"enforce":true,"expires_in":3600,"token":"` + res.Token + `"}`; code != http.StatusOK || res.Token == "" || body != want {
				t.Fatalf("enforce on: want 200 %s, got %d %s", want, code, body)
			}
			if out := js.hostCLI(t); out != cliStatusOn {
				t.Errorf("host status: got %q", out)
			}
			_, spki := newJoinBrowserKey(t)
			if r := browserJoin(t, js.srv.URL, password, "", spki, relay{}); r.stage != "ok" {
				t.Errorf("a new browser joining with the password: stopped at %s: %d %s", r.stage, r.status, r.body)
			}
		})
	}

	t.Run("the password cannot change between its check and the switch", func(t *testing.T) {
		js := newJoinedStation(t)
		js.withoutPasswordJoinRecord(t)
		owner := js.ownerToken(t)
		// The press stops here, after its password check and before the switch.
		js.api.keys.writeMu.Lock()
		type answer struct {
			code int
			body string
		}
		pressed := make(chan answer, 1)
		go func() {
			defer close(pressed)
			code, body := channelCall(t, js.browser, "POST", "/api/channel/enforce", owner, enforceTestPasswordBody)
			pressed <- answer{code, body}
		}()
		var record *string
		var err error
		for deadline := time.Now().Add(30 * time.Second); record == nil && err == nil && time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
			record, err = js.dal.GetSetting(settingOpaqueRecord)
		}
		changeable := js.api.settingsWriteMu.TryLock()
		if changeable {
			js.api.settingsWriteMu.Unlock()
		}
		js.api.keys.writeMu.Unlock()
		got := <-pressed
		if err != nil || record == nil {
			t.Fatalf("the press did not reach the switch: record %v, %v; answered %d %s", record, err, got.code, got.body)
		}
		if changeable {
			t.Error("the lock a password change takes was free while the press was on its way to the switch")
		}
		if got.code != http.StatusOK {
			t.Errorf("enforce on: want 200, got %d %s", got.code, got.body)
		}
		if out := js.hostCLI(t); out != cliStatusOn {
			t.Errorf("host status: got %q", out)
		}
	})

	t.Run("when the password-join record cannot be stored it says so and stays off", func(t *testing.T) {
		js := newJoinedStation(t)
		js.withoutPasswordJoinRecord(t)
		if _, err := js.dal.wdb.Exec(`CREATE TRIGGER refuse_record BEFORE INSERT ON setting WHEN NEW.key = 'auth.opaque_record' ` +
			`BEGIN SELECT RAISE(ABORT, 'disk full'); END`); err != nil {
			t.Fatal(err)
		}
		owner := js.ownerToken(t)
		prefix := `{"error":{"code":"internal_error","message":"enforce mode was not turned on: the server could not make or store the record ` +
			`new browsers need to join with the password: `
		code, body := channelCall(t, js.browser, "POST", "/api/channel/enforce", owner, enforceTestPasswordBody)
		if code != http.StatusInternalServerError || !strings.HasPrefix(body, prefix) || !strings.Contains(body, "disk full") ||
			strings.Contains(body, enforceTestPassword) {
			t.Fatalf("enforce on: want 500 starting %s and naming the cause, got %d %s", prefix, code, body)
		}
		if out := js.hostCLI(t); out != cliStatusOff {
			t.Errorf("host status after the refusal: got %q", out)
		}
		if code, body := channelCall(t, js.browser, "GET", loginProtectionPath, owner, ""); code != http.StatusOK {
			t.Errorf("the session after the refusal: want 200, got %d %s", code, body)
		}
	})

	t.Run("with unusable password-join key material it is refused as the server host's to fix, whatever the password", func(t *testing.T) {
		js := newJoinedStation(t)
		js.api.channelJoin = nil
		want := conflictBody("enforce mode cannot be turned on from the console: the key material new browsers need " +
			"to join with the password is unusable on this server; fix it on the server host (the server's startup log says why)")
		for _, password := range []string{enforceTestPasswordBody, `{"current_password":"not the password"}`} {
			if code, body := channelCall(t, js.browser, "POST", "/api/channel/enforce", js.signInThroughChannel(t), password); code != http.StatusConflict || body != want {
				t.Fatalf("enforce on with unusable key material and %s: want 409 %s, got %d %s", password, want, code, body)
			}
		}
		if out := js.hostCLI(t); out != cliStatusOff {
			t.Errorf("host status after the refusal: got %q", out)
		}
	})

	t.Run("a press while it is on answers the same whatever the password, and makes no record", func(t *testing.T) {
		js := newJoinedStation(t)
		tok := js.turnOnThroughChannel(t, js.signInDirect(t))
		js.withoutPasswordJoinRecord(t)
		for _, sent := range []string{enforceTestPasswordBody, `{"current_password":"not the password"}`, ""} {
			if code, body := channelCall(t, js.browser, "POST", "/api/channel/enforce", tok, sent); code != http.StatusOK || body != `{"enforce":true}` {
				t.Errorf("a press while on with %q: want 200 {\"enforce\":true}, got %d %s", sent, code, body)
			}
		}
		if raw, err := js.dal.GetSetting(settingOpaqueRecord); err != nil || raw != nil {
			t.Errorf("password-join record: want none, got %v %v", raw, err)
		}
	})

	t.Run("an admin agent cannot turn it on", func(t *testing.T) {
		js := newJoinedStation(t)
		admin := js.putAdminAgent(t, "a-admin")
		if code, body := channelCall(t, js.browser, "POST", "/api/channel/enforce", admin, enforceTestPasswordBody); code != http.StatusForbidden || body != ownerOnlyBody {
			t.Errorf("admin agent: want 403 %s, got %d %s", ownerOnlyBody, code, body)
		}
		if out := js.hostCLI(t); out != cliStatusOff {
			t.Errorf("host status: got %q", out)
		}
	})
}

func TestChannelEnforceGate(t *testing.T) {
	js := newJoinedStation(t)
	js.api.bindist = fstest.MapFS{"members.signed": {Data: []byte("the signed list")}}
	owner := js.signInDirect(t)
	putTestMember(t, js.api, Member{ID: "a-old", Name: "a-old", Kind: KindStaff, Effort: "medium",
		DesiredState: DesiredStateOffline, RosterStatus: RosterStatusActive})
	oldAgent, err := js.api.mintAgentToken("a-old", "", 3600)
	if err != nil {
		t.Fatal(err)
	}
	shareSig := shareSigForRing(js.api.keys, "att-0000000000000000")
	askPath := "/api/external-cards/" + js.api.externalCardToken("rc-e1")
	diffLink := func() string {
		code, body := js.call(t, "GET", "/api/diff/share-link?before=att-000000000001&after=att-000000000002", owner)
		var minted DiffShareLinkDTO
		if err := json.Unmarshal([]byte(body), &minted); code != http.StatusOK || err != nil {
			t.Fatalf("mint a comparison link: %d %s %v", code, body, err)
		}
		return minted.Url
	}()
	before := map[string]string{}
	for _, p := range []string{"/api/health", "/api/version", "/health", "/version", "/install-machine.sh"} {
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
		if resp, body, err := channelDo(t, js.channelClientFor(t, 0x23), "GET", loginProtectionPath, fresh); !refusedWithBadCertificate(err) {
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
			body != `{"password_set":true,"mfa_required":false,"passkey_login_available":false,"display_language":"","password_join_available":true}` {
			t.Errorf("direct GET /api/auth/status: got %d %s", code, body)
		}
		if code, body := js.call(t, "GET", "/api/binaries/signature", ""); code != http.StatusOK || body != "the signed list" {
			t.Errorf("direct GET /api/binaries/signature: got %d %s", code, body)
		}
		if code, body := js.call(t, "POST", "/in", ""); code != http.StatusOK {
			t.Errorf("direct POST /in: want 200, got %d %s", code, body)
		}
	})

	t.Run("an external card is read and answered directly, through a link signed before enforce too, and nothing beside it opens", func(t *testing.T) {
		js.api.credentialFailureFloor = time.Millisecond
		att := ChatAttachment{ID: "att-0000000000e1", Mime: "text/plain", Data: []byte("x")}
		if err := js.dal.PutReplyCardWithAttachments(ReplyCard{
			ID: "rc-e1", FromMember: "a-old", Kind: "decision", Summary: "q", Options: []ReplyCardOption{{Text: "yes"}},
			Status: "waiting", CreatedTS: 1, Attachments: []any{map[string]any{"id": att.ID, "mime": att.Mime, "filename": "a.txt"}},
			IsExternal: true,
		}, []ChatAttachment{att}); err != nil {
			t.Fatal(err)
		}
		for _, c := range []struct {
			method, path string
			want         int
		}{
			{"GET", askPath, http.StatusOK},
			{"HEAD", askPath, http.StatusOK},
			{"GET", askPath + "/attachments/att-0000000000e1", http.StatusOK},
			// Past the gate: no theme here has a background.
			{"GET", askPath + "/backgrounds/0", http.StatusNotFound},
			{"GET", "/api/external-cards/none", http.StatusNotFound},
			// Past the gate: the handler itself refuses an empty answer.
			{"POST", askPath + "/answer", http.StatusBadRequest},
			// This one says that the card asks for no secret.
			{"POST", askPath + "/secret", http.StatusConflict},
			{"GET", askPath + "/secret", http.StatusForbidden},
			{"POST", askPath, http.StatusForbidden},
			{"GET", askPath + "/answer", http.StatusForbidden},
			{"GET", askPath + "/attachments", http.StatusForbidden},
			{"DELETE", askPath + "/attachments/att-0000000000e1", http.StatusForbidden},
			{"GET", askPath + "/backgrounds", http.StatusForbidden},
			{"POST", askPath + "/backgrounds/0", http.StatusForbidden},
			{"GET", "/api/external-cards", http.StatusForbidden},
			{"GET", "/api/reply-cards/rc-e1", http.StatusForbidden},
			{"POST", "/api/reply-cards/rc-e1/external", http.StatusForbidden},
			{"POST", "/api/reply-cards/rc-e1/external-answer/confirm", http.StatusForbidden},
			{"POST", "/api/reply-cards/rc-e1/external-answer/secret/reveal", http.StatusForbidden},
			{"PUT", "/api/external-base-url", http.StatusForbidden},
			{"GET", "/api/chat/attachment/att-0000000000e1", http.StatusForbidden},
		} {
			if code, body := js.call(t, c.method, c.path, ""); code != c.want {
				t.Errorf("direct %s %s: want %d, got %d %s", c.method, c.path, c.want, code, body)
			}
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

	t.Run("a comparison link signed before enforce still opens without a credential", func(t *testing.T) {
		path := "/api" + diffLink
		if code, body := js.call(t, "GET", path, ""); code != http.StatusOK ||
			body != `{"after":{"address":"att-000000000002","gone":true,"gone_reason":"attachment 'att-000000000002' is no longer stored"},`+
				`"before":{"address":"att-000000000001","gone":true,"gone_reason":"attachment 'att-000000000001' is no longer stored"}}` {
			t.Errorf("signed comparison: want 200 with both sides (the signature passed), got %d %s", code, body)
		}
		sig := mustParseQuery(t, strings.SplitN(diffLink, "?", 2)[1]).Get("sig")
		tampered := "B" + sig[1:]
		if sig[0] == 'B' {
			tampered = "C" + sig[1:]
		}
		if code, body := js.call(t, "GET", strings.Replace(path, "sig="+url.QueryEscape(sig), "sig="+url.QueryEscape(tampered), 1), ""); code != http.StatusUnauthorized ||
			body != `{"error":{"code":"unauthorized","message":"invalid signature"}}` {
			t.Errorf("tampered comparison sig: want 401 invalid signature, got %d %s", code, body)
		}
		if code, body := js.call(t, "GET", path, fresh); code != http.StatusForbidden || body != channelRequiredBody {
			t.Errorf("comparison route with a bearer, direct: want 403 %s, got %d %s", channelRequiredBody, code, body)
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

	for name, leave := range map[string]func(t *testing.T, js joinedStation) string{
		"before the first password sign-in": func(t *testing.T, js joinedStation) string {
			js.withoutPasswordJoinRecord(t)
			return enforceTestPassword
		},
		"after the password was reset on the host while channel-opaque.key was away": func(t *testing.T, js joinedStation) string {
			js.withOpaqueKeyFileAway(t, func() { js.resetPasswordOnHostAndRestart(t, "reset on the host") })
			return "reset on the host"
		},
	} {
		t.Run("on "+name+": it turns on without a password and warns to sign in with the password once", func(t *testing.T) {
			js := newJoinedStation(t)
			password := leave(t, js)
			want := cliOnOutput + "[ocserverd] WARN: new browsers cannot join with the password yet. If you reset it with `ocserverd set-password` " +
				"and have not restarted the server since, restart it first: until then the new password does not sign in. Sign out and sign in with the password once " +
				"in a browser that has already joined. If none has, run `ocserverd channel-enforce off`, sign in with the password, then turn enforce mode on again\n"
			if out := js.hostCLI(t, "on"); out != want {
				t.Fatalf("channel-enforce on:\nwant %q\ngot  %q", want, out)
			}
			if out := js.hostCLI(t); out != cliStatusOn {
				t.Errorf("host status: got %q", out)
			}
			code, body := channelCall(t, js.browser, "POST", "/api/login", "", `{"password":"`+password+`"}`)
			tokenFromLogin(t, code, body)
			_, spki := newJoinBrowserKey(t)
			if r := browserJoin(t, js.srv.URL, password, "", spki, relay{}); r.stage != "ok" {
				t.Errorf("a new browser after the advised sign-in: stopped at %s: %d %s", r.stage, r.status, r.body)
			}
		})
	}

	keysWarning := "[ocserverd] WARN: new browsers cannot join with the password: channel-identity.key or channel-opaque.key " +
		"beside the database is missing or unreadable, and signing in does not fix that. If you have a copy of the file, put it back " +
		"before you restart the server: restarted without a usable channel-identity.key, it turns the encrypted channel off, and then " +
		"nothing gets in until you run `ocserverd channel-enforce off` (Troubleshooting and FAQ › Encrypted channel in the user guide " +
		"says what to do without a copy)\n"
	for name, pathFor := range map[string]func(string) string{
		"channel-opaque.key": channelOpaqueKeyPathFor, "channel-identity.key": channelIdentityPathFor,
	} {
		t.Run("on with a damaged "+name+": it turns on and warns to put the file back before a restart", func(t *testing.T) {
			js := newJoinedStation(t)
			if err := os.WriteFile(pathFor(js.dbPath), []byte("not key material"), 0o600); err != nil {
				t.Fatal(err)
			}
			if out, want := js.hostCLI(t, "on"), cliOnOutput+keysWarning; out != want {
				t.Fatalf("channel-enforce on:\nwant %q\ngot  %q", want, out)
			}
			if on, err := readChannelEnforce(js.dal); err != nil || !on {
				t.Errorf("enforce mode: want on, got %v %v", on, err)
			}
		})
	}

	t.Run("on before a password is set with a damaged channel-opaque.key: it warns", func(t *testing.T) {
		js, _ := newFreshStation(t)
		if err := os.WriteFile(channelOpaqueKeyPathFor(js.dbPath), []byte("not key material"), 0o600); err != nil {
			t.Fatal(err)
		}
		if out, want := js.hostCLI(t, "on"), cliOnOutput+keysWarning; out != want {
			t.Fatalf("channel-enforce on:\nwant %q\ngot  %q", want, out)
		}
	})

	t.Run("on before a password is set: no warning, since setting one is what prepares the password join", func(t *testing.T) {
		js, _ := newFreshStation(t)
		if out := js.hostCLI(t, "on"); out != cliOnOutput {
			t.Fatalf("channel-enforce on: want %q, got %q", cliOnOutput, out)
		}
	})

	t.Run("on again: nothing changes and credentials issued after the first on keep working", func(t *testing.T) {
		js := newJoinedStation(t)
		js.hostCLI(t, "on")
		between := js.signInThroughChannel(t)
		ring := js.api.keys.activeKeyID()
		if out := js.hostCLI(t, "on"); out != cliAlreadyOnOutput {
			t.Fatalf("second channel-enforce on: want %q, got %q", cliAlreadyOnOutput, out)
		}
		if code, body := channelCall(t, js.browser, "GET", loginProtectionPath, between, ""); code != http.StatusOK {
			t.Errorf("token issued between the two: want 200, got %d %s", code, body)
		}
		if got := js.api.keys.activeKeyID(); got != ring {
			t.Errorf("signing key after the second on: want %s unchanged, got %s", ring, got)
		}
	})

	t.Run("off: a new station no longer turns enforce mode on by itself", func(t *testing.T) {
		js := newJoinedStation(t)
		if err := js.dal.PutSetting(settingChannelAutoEnforce, "true"); err != nil {
			t.Fatal(err)
		}
		if out := js.hostCLI(t, "off"); out != cliOffOutput {
			t.Fatalf("channel-enforce off: want %q, got %q", cliOffOutput, out)
		}
		if v, err := js.dal.GetSetting(settingChannelAutoEnforce); err != nil || v != nil {
			t.Fatalf("first-run mark after off: want none, got %v %v", v, err)
		}
		code, body, _ := registerBrowser(t, js, js.browser, js.signInDirect(t), 0x21)
		if code != http.StatusOK || strings.Contains(body, `"enforce"`) {
			t.Errorf("a joined browser presenting its key through the channel after off: want 200 without enforce, got %d %s", code, body)
		}
		if out := js.hostCLI(t); out != cliStatusOff {
			t.Errorf("host status: got %q", out)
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
		if out := js.hostCLI(t); out != cliStatusOff {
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

	t.Run("on does not wait for the migration and prints the machines it cuts off and the members on them", func(t *testing.T) {
		ms := newMigrationStation(t)
		want := "[ocserverd] channel-enforce: on — only the encrypted channel is accepted; every credential issued before now has stopped working (share links keep working)\n" +
			"[ocserverd] channel-enforce: these machines have not joined the encrypted channel and are cut off until they are installed again with a new install command (Monitor › Machines, Install in the machine's menu, Reinstall while it is online):\n" +
			"[ocserverd]   m-marked: key conflict\n" +
			"[ocserverd]   m-unjoined: not joined\n" +
			"[ocserverd] channel-enforce: these members run on them and are cut off with them:\n" +
			"[ocserverd]   Bo (a-bo), on m-unjoined\n" +
			cliOnOthersLine
		if out := ms.hostCLI(t, "on"); out != want {
			t.Fatalf("channel-enforce on:\nwant %q\ngot  %q", want, out)
		}
		if out := ms.hostCLI(t); out != cliStatusOn {
			t.Errorf("host status after on: got %q", out)
		}
	})

	t.Run("the status says when the server key file is not there", func(t *testing.T) {
		js := newJoinedStation(t)
		dir, err := filepath.EvalSymlinks(filepath.Dir(js.dbPath))
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(dir, channelIdentityFileName)
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		want := "[ocserverd] channel-enforce: off\n" +
			"[ocserverd] channel-enforce: server key fingerprint: none — " + path + " is not there; the server creates it when it starts while no machine or browser has joined\n"
		if out := js.hostCLI(t); out != want {
			t.Errorf("status without the key file:\nwant %q\ngot  %q", want, out)
		}
	})

	t.Run("help says what on and off do and which station", func(t *testing.T) {
		const want = `usage: ocserverd channel-enforce [on | off]
  (no argument)  show whether enforce mode is on, and the fingerprint of the
                 server's encrypted-channel key (compare it with what a browser
                 or machine reports when it refuses the server)
  on             accept only the encrypted channel: every credential issued before
                 now stops working and non-channel connections, including open
                 event streams, are refused (share links keep working). Unlike the
                 console, it does not wait until every machine and member has
                 moved to the channel, and it asks for no password: it
                 prints what it cuts off, and what to do when new browsers
                 cannot join with the password yet. When enforce mode is
                 already on it changes nothing
  off            accept old direct connections again; credentials that stopped
                 working when it was turned on stay invalid, and a new station
                 no longer turns enforce mode on by itself when a browser joins
                 (only here, not in the console)
on and off return once the running server follows the new setting, normally
after about 2 seconds. When no server answers they return at once, and the
setting applies at the next start. Without the station's config file they do
not know its port: they wait those 2 seconds and check nothing. They exit with
3 when the setting is stored but the server does not follow it within 10
seconds.
Like every ocserverd subcommand it acts on the station it is installed in:
~/.officraft-lab/bin/ocserverd acts on the station "lab". Set OC_CONFIG to a
configuration file to choose another station. The first line of the output names
the station.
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
	// a-legacy, an agent on a direct stream, only where the switch does not
	// wait for the migration: the host CLI.
	streamsBeforeOn := func(t *testing.T, js joinedStation, owner string, withAgent bool) (direct, agent, viaChannel eventStream) {
		t.Helper()
		putTestMember(t, js.api, Member{ID: "a-legacy", Name: "a-legacy", Kind: KindStaff, Effort: "medium",
			DesiredState: DesiredStateOnline, RosterStatus: RosterStatusActive})
		direct = openEventStream(t, http.DefaultClient, js.srv.URL+"/api/events", owner)
		if withAgent {
			agentTok, err := js.api.mintAgentToken("a-legacy", "", 3600)
			if err != nil {
				t.Fatal(err)
			}
			agent = openEventStream(t, http.DefaultClient, js.srv.URL+"/api/events", agentTok)
			awaitOnline(t, js.api, "a-legacy")
		}
		viaChannel = openEventStream(t, channelStreamClient(t, js.srv.URL, 0x21, js.api.channelID.spki), "https://station/api/events", owner)
		return direct, agent, viaChannel
	}
	checkAfterOn := func(t *testing.T, js joinedStation, fresh string, direct, agent, viaChannel eventStream, withAgent bool) {
		t.Helper()
		directLines := direct.awaitClose(t, 5*time.Second)
		if withAgent {
			agent.awaitClose(t, 5*time.Second)
		}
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
		direct, agent, viaChannel := streamsBeforeOn(t, js, owner, false)
		fresh := js.turnOnThroughChannel(t, owner)
		checkAfterOn(t, js, fresh, direct, agent, viaChannel, false)
	})

	t.Run("turned on by the host CLI", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		direct, agent, viaChannel := streamsBeforeOn(t, js, owner, true)
		js.hostCLI(t, "on")
		// Any request lets the serve notice the switch.
		if code, body := js.call(t, "GET", "/api/members", owner); code != http.StatusForbidden || body != channelRequiredBody {
			t.Fatalf("direct after on: want 403 %s, got %d %s", channelRequiredBody, code, body)
		}
		checkAfterOn(t, js, js.signInThroughChannel(t), direct, agent, viaChannel, true)
	})

	t.Run("turned on by the host CLI with no request after it", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		direct, agent, viaChannel := streamsBeforeOn(t, js, owner, true)
		js.hostCLI(t, "on")
		direct.awaitClose(t, 5*time.Second)
		agent.awaitClose(t, 5*time.Second)
		checkAfterOn(t, js, js.signInThroughChannel(t), direct, agent, viaChannel, true)
	})

	t.Run("a cut warden stream ends like any disconnect: its standing uninstall is consumed", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		warden := openEventStream(t, http.DefaultClient, js.srv.URL+"/api/events", putTestWarden(t, js.api, "m-direct"))
		awaitOnline(t, js.api, "m-direct")
		if code, body := js.call(t, "POST", "/api/machines/m-direct/uninstall", owner); code != http.StatusOK {
			t.Fatalf("uninstall: want 200, got %d %s", code, body)
		}
		apiTestWantDesiredState(t, js.dal, "m-direct", DesiredStateUninstall)
		js.hostCLI(t, "on")
		warden.awaitClose(t, 5*time.Second)
		deadline := time.Now().Add(5 * time.Second)
		for m, _ := js.dal.GetMember("m-direct"); m != nil && m.DesiredState == DesiredStateUninstall && time.Now().Before(deadline); m, _ = js.dal.GetMember("m-direct") {
			time.Sleep(10 * time.Millisecond)
		}
		apiTestWantDesiredState(t, js.dal, "m-direct", DesiredStateOffline)
	})
}

var keyIDPattern = regexp.MustCompile(`^ck-[0-9a-f]{12}$`)

// The SHA-256 of the fixed test identity's SPKI, computed with openssl
// outside this code.
const testServerFingerprint = "76805a63a6980c18075424a13f32772d02d7c71b4965754c1ce84f5841220327"

// statusOf is GET /api/channel/status on a station whose migration is
// complete.
func statusOf(enforce bool, machines string) string {
	return `{"enforce":` + fmt.Sprint(enforce) + `,"channel_available":true,"migration_complete":true,"unmigrated_machines":[],` +
		`"unmigrated_members":[],"machines":[` + machines + `]}`
}

const serverHostNotJoined = `{"machine_id":"m-server-self","state":"not_joined"}`

// openCancelableStream is openEventStream with the client's hang-up.
func openCancelableStream(t *testing.T, c *http.Client, url, token string) (eventStream, context.CancelFunc) {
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
	return es, cancel
}

// migrationStation has, besides the seeded server host whose warden never
// connected: m-joined ("Studio Mac") with a key and Cy on it through the
// channel; m-unjoined, whose warden is connected directly without a key, and
// Bo on it directly; m-marked, joined but marked red by a second key; Ada
// directly on m-joined; Eve, being stopped, directly on m-joined; and m-fresh,
// added but never installed. hangUp ends Ada's and Bo's direct streams.
type migrationStation struct {
	joinedStation
	machineKey *ecdsa.PrivateKey
	hangUp     map[string]context.CancelFunc
}

func newMigrationStation(t *testing.T) migrationStation {
	t.Helper()
	js := newJoinedStation(t)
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
	putTestWarden(t, js.api, "m-fresh")
	unjoined := putTestWarden(t, js.api, "m-unjoined")
	for _, m := range []struct{ id, name, machine string }{{"a-ada", "Ada", "m-joined"}, {"a-bo", "Bo", "m-unjoined"}, {"a-cy", "Cy", "m-joined"}} {
		putTestMember(t, js.api, Member{ID: m.id, Name: m.name, Kind: KindStaff, Effort: "medium",
			DesiredState: DesiredStateOnline, DesiredMachineID: m.machine, RosterStatus: RosterStatusActive})
	}
	putTestMember(t, js.api, Member{ID: "a-eve", Name: "Eve", Kind: KindStaff, Effort: "medium",
		DesiredState: DesiredStateOffline, DesiredMachineID: "m-joined", StoppingSince: nowSecs(), RosterStatus: RosterStatusActive})
	ms := migrationStation{joinedStation: js, machineKey: machineKey, hangUp: map[string]context.CancelFunc{}}
	for _, c := range []struct{ id, machine string }{{"a-ada", "m-joined"}, {"a-bo", "m-unjoined"}, {"a-eve", "m-joined"}} {
		tok, err := js.api.mintAgentToken(c.id, c.machine, 3600)
		if err != nil {
			t.Fatal(err)
		}
		_, ms.hangUp[c.id] = openCancelableStream(t, http.DefaultClient, js.srv.URL+"/api/events", tok)
	}
	openEventStream(t, http.DefaultClient, js.srv.URL+"/api/events", unjoined)
	ms.throughChannel(t, "a-cy")
	for _, id := range []string{"a-ada", "a-bo", "a-cy", "a-eve", "m-unjoined"} {
		awaitOnline(t, js.api, id)
	}
	return ms
}

// throughChannel connects the member's event stream through m-joined's
// channel, as a member started on that machine does.
func (ms migrationStation) throughChannel(t *testing.T, id string) {
	t.Helper()
	tok, err := ms.api.mintAgentToken(id, "m-joined", 3600)
	if err != nil {
		t.Fatal(err)
	}
	openEventStream(t, machineStreamClient(t, ms.srv.URL, ms.machineKey, ms.api.channelID.spki), "https://station/api/events", tok)
}

// moveAdaAndBo: Ada's session is restarted through the channel, and Bo's
// machine is deleted after Bo went offline; m-marked is deleted too.
func (ms migrationStation) finishMigration(t *testing.T, owner string) {
	t.Helper()
	ms.hangUp["a-ada"]()
	awaitOffline(t, ms.api, "a-ada")
	ms.throughChannel(t, "a-ada")
	awaitOnline(t, ms.api, "a-ada")
	ms.hangUp["a-bo"]()
	awaitOffline(t, ms.api, "a-bo")
	for _, id := range []string{"m-unjoined", "m-marked"} {
		if code, body := channelCall(t, ms.browser, "DELETE", "/api/machines/"+id, owner, ""); code != http.StatusOK {
			t.Fatalf("delete %s: want 200, got %d %s", id, code, body)
		}
	}
}

const (
	migrationMachines = `[{"machine_id":"m-fresh","state":"not_joined"},{"machine_id":"m-joined","state":"joined"},` +
		`{"machine_id":"m-marked","state":"conflict"},{"machine_id":"m-server-self","state":"not_joined"},` +
		`{"machine_id":"m-unjoined","state":"not_joined"}]`
	migrationIncomplete = `{"enforce":false,"channel_available":true,"migration_complete":false,` +
		`"unmigrated_machines":[{"machine_id":"m-marked","name":"m-marked","reason":"conflict"},{"machine_id":"m-unjoined","name":"m-unjoined","reason":"not_joined"}],` +
		`"unmigrated_members":[{"member_id":"a-ada","name":"Ada"},{"member_id":"a-bo","name":"Bo"}],` +
		`"machines":` + migrationMachines + `}`
	migratedMachines = `{"machine_id":"m-fresh","state":"not_joined"},{"machine_id":"m-joined","state":"joined"},` + serverHostNotJoined
)

func TestHandleChannelStatusApiChannelStatusGet(t *testing.T) {
	t.Run("lists what has not moved to the channel, the same for the Owner and an admin agent", func(t *testing.T) {
		ms := newMigrationStation(t)
		for name, tok := range map[string]string{"owner": ms.signInDirect(t), "admin agent": ms.putAdminAgent(t, "a-admin")} {
			if code, body := channelCall(t, ms.browser, "GET", "/api/channel/status", tok, ""); code != http.StatusOK || body != migrationIncomplete {
				t.Errorf("%s: want 200 %s, got %d %s", name, migrationIncomplete, code, body)
			}
		}
	})

	t.Run("after the moves the migration is complete", func(t *testing.T) {
		ms := newMigrationStation(t)
		owner := ms.signInDirect(t)
		ms.finishMigration(t, owner)
		if code, body := channelCall(t, ms.browser, "GET", "/api/channel/status", owner, ""); code != http.StatusOK || body != statusOf(false, migratedMachines) {
			t.Errorf("status: want 200 %s, got %d %s", statusOf(false, migratedMachines), code, body)
		}
	})
}

func TestChannelEnforceWaitsForTheMigration(t *testing.T) {
	t.Run("refused while something has not moved; the message names it and enforce stays off", func(t *testing.T) {
		ms := newMigrationStation(t)
		code, body := channelCall(t, ms.browser, "POST", "/api/channel/enforce", ms.signInDirect(t), enforceTestPasswordBody)
		want := conflictBody("enforce mode can be turned on once everything has moved to the encrypted channel; not yet: " +
			"machines that have not joined: m-marked (m-marked, key conflict), m-unjoined (m-unjoined, not joined); " +
			"members still on the old direct connection: Ada (a-ada), Bo (a-bo)")
		if code != http.StatusConflict || body != want {
			t.Fatalf("enforce on: want 409 %s, got %d %s", want, code, body)
		}
		if out := ms.hostCLI(t); out != cliStatusOff {
			t.Errorf("host status after the refusal: got %q", out)
		}
	})

	t.Run("once everything has moved it turns on; a machine whose warden never connected does not hold it back", func(t *testing.T) {
		ms := newMigrationStation(t)
		owner := ms.signInDirect(t)
		ms.finishMigration(t, owner)
		ms.turnOnThroughChannel(t, owner)
		if out := ms.hostCLI(t); out != cliStatusOn {
			t.Errorf("host status: got %q", out)
		}
	})
}

// askAssistant presses "ask the assistant" as the Owner.
func askAssistant(t *testing.T, js joinedStation, owner string) (int, string) {
	t.Helper()
	return channelCall(t, js.browser, "POST", "/api/channel/migration/ask-assistant", owner, "")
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

const migrationAskBody = "[OffiCraft system notice]\n\n" +
	"The Owner wants this station to accept only the encrypted channel. That can be turned on once everything has moved " +
	"to the encrypted channel, and what is listed below has not moved yet. Please help the Owner finish.\n\n" +
	"These members are online but still connected the old, unencrypted way:\n" +
	"- Ada (a-ada), on Studio Mac (m-joined)\n" +
	"- Bo (a-bo), on m-unjoined\n\n" +
	"For each of them, call refocus_member with its id: the member starts a new session, and the new session connects " +
	"through the encrypted channel by itself. Do not interrupt a member in the middle of its work: before you refocus one, " +
	"call list_tasks with executor set to its id and statuses [\"in_progress\"]; if that lists a task, post_chat the " +
	"member to tell you when it reaches a point where it can stop, and refocus it only after it answers. " +
	"A member on a machine listed below can move only once that machine has " +
	"joined, so refocus it after the machine is online again.\n\n" +
	"These machines have not joined the encrypted channel:\n" +
	"- m-marked: key conflict (marked red on the machines page)\n" +
	"- m-unjoined: not joined yet\n\n" +
	migrationAskNotYet +
	"A machine with a key conflict or a revoked key joins only when its warden is installed again with a new install " +
	"command, and only the Owner can do that: ask the Owner to open Monitor › Machines, choose Install in the machine's menu " +
	"(Reinstall while the machine is online), and run the command shown there on that machine. If the Owner no longer uses a machine, ask them to delete it " +
	"instead (Delete in the machine name's menu). Call list_machines to see when a machine is online again.\n\n" +
	"When everything listed here is done, tell the Owner that encryption can now be enforced: " +
	"avatar menu › Channel encryption › Enforce encryption. The Owner types their current password there to turn it on."

const migrationAskNotYet = "A machine that has not joined yet joins by itself once its warden runs the current version and " +
	"reaches the station. Call list_machines: for such a machine that is offline, ask the Owner to switch it on; for one " +
	"that is online, call upgrade_warden with its id so its warden updates now. If it is still not joined a few minutes " +
	"after it is online, ask the Owner to install it again as described below.\n\n"

func TestAskTheAssistantToFinishTheMigration(t *testing.T) {
	t.Run("one message naming what has not moved; the same press again sends nothing until the list changes", func(t *testing.T) {
		ms := newMigrationStation(t)
		owner := ms.signInDirect(t)
		if code, body := askAssistant(t, ms.joinedStation, owner); code != http.StatusOK || body != `{"outcome":"sent"}` {
			t.Fatalf("ask: want 200 {\"outcome\":\"sent\"}, got %d %s", code, body)
		}
		first := assistantNotice{From: "system", To: "mira", Body: migrationAskBody, Meta: map[string]any{
			"channel_migration": map[string]any{"machine_ids": []any{"m-marked", "m-unjoined"}, "member_ids": []any{"a-ada", "a-bo"}}}}
		if got := systemMessagesToAssistant(t, ms.joinedStation, owner); !reflect.DeepEqual(got, []assistantNotice{first}) {
			t.Fatalf("system messages to the assistant:\n got %#v\nwant %#v", got, []assistantNotice{first})
		}
		if code, body := askAssistant(t, ms.joinedStation, owner); code != http.StatusOK || body != `{"outcome":"already_sent"}` {
			t.Fatalf("ask again: want 200 {\"outcome\":\"already_sent\"}, got %d %s", code, body)
		}
		if got := systemMessagesToAssistant(t, ms.joinedStation, owner); len(got) != 1 {
			t.Fatalf("after the second press: want still one system message, got %d", len(got))
		}

		ms.hangUp["a-ada"]()
		awaitOffline(t, ms.api, "a-ada")
		ms.throughChannel(t, "a-ada")
		awaitOnline(t, ms.api, "a-ada")
		if code, body := askAssistant(t, ms.joinedStation, owner); code != http.StatusOK || body != `{"outcome":"sent"}` {
			t.Fatalf("ask after Ada moved: want 200 {\"outcome\":\"sent\"}, got %d %s", code, body)
		}
		got := systemMessagesToAssistant(t, ms.joinedStation, owner)
		second := assistantNotice{From: "system", To: "mira", Body: strings.Replace(migrationAskBody, "- Ada (a-ada), on Studio Mac (m-joined)\n", "", 1),
			Meta: map[string]any{"channel_migration": map[string]any{"machine_ids": []any{"m-marked", "m-unjoined"}, "member_ids": []any{"a-bo"}}}}
		if len(got) != 2 || !reflect.DeepEqual(got[1], second) {
			t.Errorf("system messages after the list changed:\n got %#v\nwant the first and then %#v", got, second)
		}
	})

	t.Run("the server host can be reinstalled by the assistant, and the assistant restarts itself last", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		selfTok, err := js.api.mintWardenToken(Member{ID: ServerSelfHost, Kind: KindWarden})
		if err != nil {
			t.Fatal(err)
		}
		openEventStream(t, http.DefaultClient, js.srv.URL+"/api/events", selfTok)
		mira, err := js.dal.GetMember(seedMiraID)
		if err != nil || mira == nil {
			t.Fatalf("seeded assistant: %+v %v", mira, err)
		}
		mira.DesiredState = DesiredStateOnline
		putTestMember(t, js.api, *mira)
		miraTok, err := js.api.mintAgentToken(seedMiraID, ServerSelfHost, 3600)
		if err != nil {
			t.Fatal(err)
		}
		openEventStream(t, http.DefaultClient, js.srv.URL+"/api/events", miraTok)
		awaitOnline(t, js.api, seedMiraID)
		if code, body := askAssistant(t, js, owner); code != http.StatusOK || body != `{"outcome":"sent"}` {
			t.Fatalf("ask: want 200 {\"outcome\":\"sent\"}, got %d %s", code, body)
		}
		want := "[OffiCraft system notice]\n\n" +
			"The Owner wants this station to accept only the encrypted channel. That can be turned on once everything has moved " +
			"to the encrypted channel, and what is listed below has not moved yet. Please help the Owner finish.\n\n" +
			"These machines have not joined the encrypted channel:\n" +
			"- This server (m-server-self): not joined yet\n\n" +
			migrationAskNotYet +
			"Installing a machine again with a new install command always joins it, and only the Owner can do that: " +
			"Monitor › Machines, Install in the machine's menu (Reinstall while the machine is online), then run the command shown there on that machine. " +
			"If the Owner no longer uses a machine, ask them to delete it instead (Delete in the machine name's menu). " +
			"The station's own machine (m-server-self) is the exception: you can call install_warden_on_server_host yourself " +
			"to install it again. Call list_machines to see when a machine is online again.\n\n" +
			"You (mira) are still connected the old way too: once the rest is done, call restart_self, and your new session " +
			"connects through the encrypted channel.\n\n" +
			"When everything listed here is done, tell the Owner that encryption can now be enforced: " +
			"avatar menu › Channel encryption › Enforce encryption. The Owner types their current password there to turn it on."
		got := systemMessagesToAssistant(t, js, owner)
		if len(got) != 1 || got[0].Body != want {
			t.Errorf("system message to the assistant:\n got %#v\nwant body %q", got, want)
		}
	})

	t.Run("with everything moved it answers not_needed and sends nothing", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		if code, body := askAssistant(t, js, owner); code != http.StatusOK || body != `{"outcome":"not_needed"}` {
			t.Fatalf("ask: want 200 {\"outcome\":\"not_needed\"}, got %d %s", code, body)
		}
		if got := systemMessagesToAssistant(t, js, owner); len(got) != 0 {
			t.Errorf("system messages to the assistant: want none, got %#v", got)
		}
	})

	t.Run("with no assistant on the roster it is a 409", func(t *testing.T) {
		ms := newMigrationStation(t)
		owner := ms.signInDirect(t)
		if code, body := channelCall(t, ms.browser, "DELETE", "/api/members/"+seedMiraID, owner, ""); code != http.StatusOK {
			t.Fatalf("dismiss the assistant: %d %s", code, body)
		}
		if code, body := askAssistant(t, ms.joinedStation, owner); code != http.StatusConflict || body != conflictBody("there is no assistant (mira) on the roster to ask") {
			t.Errorf("ask: want 409 %s, got %d %s", conflictBody("there is no assistant (mira) on the roster to ask"), code, body)
		}
	})

	t.Run("an admin agent cannot ask", func(t *testing.T) {
		ms := newMigrationStation(t)
		if code, body := askAssistant(t, ms.joinedStation, ms.putAdminAgent(t, "a-admin")); code != http.StatusForbidden || body != ownerOnlyBody {
			t.Errorf("admin agent: want 403 %s, got %d %s", ownerOnlyBody, code, body)
		}
		if got := systemMessagesToAssistant(t, ms.joinedStation, ms.signInDirect(t)); len(got) != 0 {
			t.Errorf("system messages to the assistant: want none, got %#v", got)
		}
	})
}

// A machine whose keys were all revoked (reset on the server host, a refused
// key) is its own state: its warden holds itself offline and only a new
// install command brings it back, so it is never "waiting to join".
func TestAMachineWhoseKeysWereRevoked(t *testing.T) {
	newRevokedStation := func(t *testing.T) (joinedStation, string) {
		js := newJoinedStation(t)
		tok := putTestWarden(t, js.api, "m-reset")
		key := registerTestMachineKey(t, js.api, "m-reset", testP256Key(t, 0x36))
		revokeTestChannelKey(t, js.api, key.ID)
		return js, tok
	}

	t.Run("its state is revoked and it keeps the migration from being complete", func(t *testing.T) {
		js, _ := newRevokedStation(t)
		want := `{"enforce":false,"channel_available":true,"migration_complete":false,` +
			`"unmigrated_machines":[{"machine_id":"m-reset","name":"m-reset","reason":"revoked"}],"unmigrated_members":[],` +
			`"machines":[{"machine_id":"m-reset","state":"revoked"},` + serverHostNotJoined + `]}`
		if code, body := channelCall(t, js.browser, "GET", "/api/channel/status", js.signInDirect(t), ""); code != http.StatusOK || body != want {
			t.Errorf("status: want 200 %s, got %d %s", want, code, body)
		}
	})

	t.Run("its old credential cannot register a new key, nor its revoked one, and it still reads revoked", func(t *testing.T) {
		js, tok := newRevokedStation(t)
		for _, key := range []*ecdsa.PrivateKey{testP256Key(t, 0x37), testP256Key(t, 0x36)} {
			if code, body := registerChannelKey(t, js.api, tok, `{"public_key":"`+encodeTestPublicKey(t, key.Public())+`"}`); code != http.StatusConflict || body != channelKeyConflictBody {
				t.Fatalf("a key under the old credential: want 409 %s, got %d %s", channelKeyConflictBody, code, body)
			}
			if live, err := js.dal.LiveMachineChannelKey("m-reset"); err != nil || live != nil {
				t.Errorf("m-reset after the refusal: want no live key, got %+v %v", live, err)
			}
			if s, _ := js.dal.machineChannelState("m-reset"); s != channelMachineRevoked {
				t.Errorf("m-reset's state after the attempt: want revoked, got %q", s)
			}
		}
		// Another machine's revoked key is one key for two identities: marked.
		other := putTestWarden(t, js.api, "m-other")
		if code, body := registerChannelKey(t, js.api, other, `{"public_key":"`+encodeTestPublicKey(t, testP256Key(t, 0x36).Public())+`"}`); code != http.StatusConflict {
			t.Fatalf("m-reset's revoked key for m-other: want 409, got %d %s", code, body)
		}
		if s, _ := js.dal.machineChannelState("m-other"); s != channelMachineConflict {
			t.Errorf("m-other after presenting m-reset's revoked key: want conflict, got %q", s)
		}
		// A machine that never had a key still registers its first one itself.
		fresh := putTestWarden(t, js.api, "m-new")
		if code, body := registerChannelKey(t, js.api, fresh, `{"public_key":"`+encodeTestPublicKey(t, testP256Key(t, 0x38).Public())+`"}`); code != http.StatusOK {
			t.Errorf("a first key for a machine that never had one: want 200, got %d %s", code, body)
		}
	})

	t.Run("an install command's join code brings it back", func(t *testing.T) {
		js, _ := newRevokedStation(t)
		res := mintInstallCommand(t, js.enforceStack, js.browser, `{"machine_id":"m-reset"}`)
		if code, body := joinWith(t, js.enforceStack, testP256Key(t, 0x39), res.JoinCode); code != http.StatusOK {
			t.Fatalf("join with the install command's code: want 200, got %d %s", code, body)
		}
		if s, _ := js.dal.machineChannelState("m-reset"); s != channelMachineJoined {
			t.Errorf("m-reset after the join: want joined, got %q", s)
		}
	})

	t.Run("the host's on and the assistant's message say it needs a new install command", func(t *testing.T) {
		js, _ := newRevokedStation(t)
		owner := js.signInDirect(t)
		code, body := askAssistant(t, js, owner)
		if code != http.StatusOK || body != `{"outcome":"sent"}` {
			t.Fatalf("ask: want 200 sent, got %d %s", code, body)
		}
		got := systemMessagesToAssistant(t, js, owner)
		wantPart := "These machines have not joined the encrypted channel:\n- m-reset: key revoked\n\n" +
			"A machine with a key conflict or a revoked key joins only when its warden is installed again with a new install command"
		if len(got) != 1 || !strings.Contains(got[0].Body, wantPart) || strings.Contains(got[0].Body, "joins by itself") {
			t.Errorf("system message: want it to contain %q and not the joins-by-itself advice, got %#v", wantPart, got)
		}
		want := "[ocserverd] channel-enforce: on — only the encrypted channel is accepted; every credential issued before now has stopped working (share links keep working)\n" +
			"[ocserverd] channel-enforce: these machines have not joined the encrypted channel and are cut off until they are installed again with a new install command (Monitor › Machines, Install in the machine's menu, Reinstall while it is online):\n" +
			"[ocserverd]   m-reset: key revoked\n" + cliOnOthersLine
		if out := js.hostCLI(t, "on"); out != want {
			t.Errorf("channel-enforce on:\nwant %q\ngot  %q", want, out)
		}
	})
}

// session_boot_ts predates token_key_id: a warden that last connected before
// token_key_id existed has only the anchor, and still counts as connected.
func TestAMachineLastSeenBeforeTokenKeyIDsStillHoldsTheMigration(t *testing.T) {
	js := newJoinedStation(t)
	putTestWarden(t, js.api, "m-veteran")
	if err := js.dal.SetMemberSessionBootTS("m-veteran", 1.7e9); err != nil {
		t.Fatal(err)
	}
	if m, err := js.dal.GetMember("m-veteran"); err != nil || m.TokenKeyID != "" {
		t.Fatalf("premise: want no token_key_id, got %+v %v", m, err)
	}
	want := `{"enforce":false,"channel_available":true,"migration_complete":false,` +
		`"unmigrated_machines":[{"machine_id":"m-veteran","name":"m-veteran","reason":"not_joined"}],"unmigrated_members":[],` +
		`"machines":[` + serverHostNotJoined + `,{"machine_id":"m-veteran","state":"not_joined"}]}`
	if code, body := channelCall(t, js.browser, "GET", "/api/channel/status", js.signInDirect(t), ""); code != http.StatusOK || body != want {
		t.Errorf("status: want 200 %s, got %d %s", want, code, body)
	}
}

// Under enforce mode a warden's own key registration is refused at the gate,
// so the assistant is not told a machine will join by itself.
func TestAskTheAssistantUnderEnforceModeSendsEveryMachineToAReinstall(t *testing.T) {
	ms := newMigrationStation(t)
	ms.hostCLI(t, "on")
	owner := ms.signInThroughChannel(t)
	code, body := askAssistant(t, ms.joinedStation, owner)
	if code != http.StatusOK || body != `{"outcome":"sent"}` {
		t.Fatalf("ask: want 200 sent, got %d %s", code, body)
	}
	got := systemMessagesToAssistant(t, ms.joinedStation, owner)
	wantPart := "- m-unjoined: not joined yet\n\nWhile enforce mode is on, a machine listed here joins only when its warden is installed again with a new install command"
	if len(got) != 1 || !strings.Contains(got[0].Body, wantPart) || strings.Contains(got[0].Body, "joins by itself") {
		t.Errorf("system message: want it to contain %q and not the joins-by-itself advice, got %#v", wantPart, got)
	}
}

package main

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"shared"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

const joinTestPassword = "correct horse battery"

// passwordJoinStack: the real channel and handler chain, a password, and the OPAQUE
// key material, with the floor short enough for tests.
func passwordJoinStack(t *testing.T) enforceStack {
	t.Helper()
	return passwordJoinStackOn(t, filepath.Join(t.TempDir(), channelOpaqueKeyFileName))
}

// passwordJoinStackOn loads the OPAQUE key material from keyPath the way the
// server does at startup, so a test can put a file there first.
func passwordJoinStackOn(t *testing.T, keyPath string) enforceStack {
	t.Helper()
	st := enforceChannelStack(t)
	j, err := loadOrCreateChannelJoin(keyPath)
	if err != nil {
		t.Fatal(err)
	}
	st.api.channelJoin = j
	phc, err := hashPassword(joinTestPassword)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.dal.PutSetting(settingPasswordHash, phc); err != nil {
		t.Fatal(err)
	}
	st.api.passwordHash = phc
	st.api.credentialFailureFloor = 50 * time.Millisecond
	return st
}

func postDirectJSON(t *testing.T, base, path, token string, body any) (int, []byte) {
	t.Helper()
	raw, _ := json.Marshal(body)
	req, _ := http.NewRequest("POST", base+path, bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(resp.Body)
	return resp.StatusCode, buf.Bytes()
}

// setEnforceSwitch flips only the switch, not the signing keys, so a test can
// sign in directly with it off and join by password with it on.
func setEnforceSwitch(t *testing.T, st enforceStack, on bool) {
	t.Helper()
	if err := st.dal.PutSetting(settingChannelEnforce, strconv.FormatBool(on)); err != nil {
		t.Fatal(err)
	}
	st.api.channelEnforce.set(on)
}

func loginForRecord(t *testing.T, st enforceStack) {
	t.Helper()
	if code, body := postDirectJSON(t, st.srv.URL, "/api/login", "", map[string]string{"password": joinTestPassword}); code != 200 {
		t.Fatalf("login: %d %s", code, body)
	}
	if !st.api.passwordJoinReady() {
		t.Fatal("the password sign-in did not create the OPAQUE record")
	}
}

// relay lets a test alter what crosses between browser and station.
type relay struct {
	ke1, ke2, ke3, sealedC2S, serverKey func([]byte) []byte

	// finishThrough sends the finish through the channel instead of directly.
	finishThrough *http.Client
}

func pass(b []byte) []byte { return b }

func (r relay) f(fn func([]byte) []byte) func([]byte) []byte {
	if fn == nil {
		return pass
	}
	return fn
}

type joinResult struct {
	stage      string // where it stopped: "start", "client-ke3", "finish", "reply", "ok"
	status     int
	body       string
	reply      joinServerPayload
	browserKey []byte
	finish     map[string]string // the finish request body as sent
}

// browserJoin is the browser half (frontend/channelwasm/joinproto does the
// same in the wasm client), through a relay that may alter any message.
func browserJoin(t *testing.T, base, password, totp string, browserSPKI []byte, rl relay) joinResult {
	t.Helper()
	res := joinResult{browserKey: browserSPKI}
	cli, err := joinOpaqueConf().Client()
	if err != nil {
		t.Fatal(err)
	}
	ke1, err := cli.GenerateKE1([]byte(password))
	if err != nil {
		t.Fatal(err)
	}
	ke1Raw := ke1.Serialize()
	code, body := postDirectJSON(t, base, "/api/channel/join/start", "", map[string]string{
		"ke1": base64.StdEncoding.EncodeToString(rl.f(rl.ke1)(ke1Raw)),
	})
	res.status, res.body = code, string(body)
	if code != 200 {
		res.stage = "start"
		return res
	}
	var start channelJoinStartResultDTO
	if err := json.Unmarshal(body, &start); err != nil {
		t.Fatal(err)
	}
	ke2Raw, _ := base64.StdEncoding.DecodeString(start.KE2)
	ke2Raw = rl.f(rl.ke2)(ke2Raw)
	serverSPKI, _ := base64.StdEncoding.DecodeString(start.ServerPublicKey)
	serverSPKI = rl.f(rl.serverKey)(serverSPKI)
	ke2, err := cli.Deserialize.KE2(ke2Raw)
	if err != nil {
		res.stage = "client-ke3"
		return res
	}
	ke3, session, _, err := cli.GenerateKE3(ke2, []byte(shared.ChannelOpaqueClientID), []byte(shared.ChannelServerName))
	if err != nil {
		res.stage = "client-ke3"
		return res
	}
	transcript := joinTranscript(ke1Raw, ke2Raw, serverSPKI)
	sealed, err := joinSeal(session, transcript, shared.ChannelJoinToStation, joinClientPayload{Code: totp, Label: "test browser", PublicKey: browserSPKI})
	if err != nil {
		t.Fatal(err)
	}
	res.finish = map[string]string{
		"join_id": start.JoinID,
		"ke3":     base64.StdEncoding.EncodeToString(rl.f(rl.ke3)(ke3.Serialize())),
		"sealed":  base64.StdEncoding.EncodeToString(rl.f(rl.sealedC2S)(sealed)),
	}
	if rl.finishThrough == nil {
		code, body = postDirectJSON(t, base, "/api/channel/join/finish", "", res.finish)
	} else {
		raw, _ := json.Marshal(res.finish)
		var answer string
		code, answer = channelCall(t, rl.finishThrough, "POST", "/api/channel/join/finish", "", string(raw))
		body = []byte(answer)
	}
	res.status, res.body = code, string(body)
	if code != 200 {
		res.stage = "finish"
		return res
	}
	var fin channelJoinFinishResultDTO
	_ = json.Unmarshal(body, &fin)
	raw, _ := base64.StdEncoding.DecodeString(fin.Sealed)
	if err := joinOpen(session, transcript, shared.ChannelJoinToBrowser, raw, &res.reply); err != nil || !bytes.Equal(res.reply.ServerPublicKey, serverSPKI) {
		res.stage = "reply"
		return res
	}
	res.stage = "ok"
	return res
}

func flipLast(b []byte) []byte {
	out := append([]byte(nil), b...)
	out[len(out)-1] ^= 0x01
	return out
}

func newJoinBrowserKey(t *testing.T) (*ecdsa.PrivateKey, []byte) {
	t.Helper()
	k := newTestP256Key(t)
	spki, err := x509.MarshalPKIXPublicKey(&k.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	return k, spki
}

// A sign-in cannot bring back password join when the key material did not
// load at startup, so the join page must not be told to sign in.
func TestAuthStatusSaysWhenPasswordJoinIsDisabled(t *testing.T) {
	disabled := `{"password_set":true,"mfa_required":false,"passkey_login_available":false,"display_language":"","password_join_disabled":true}`
	for name, st := range map[string]enforceStack{
		"without a usable channel identity key": newEnforceStack(t),
		"without usable OPAQUE key material":    enforceChannelStack(t),
	} {
		t.Run(name, func(t *testing.T) {
			phc, err := hashPassword(joinTestPassword)
			if err != nil {
				t.Fatal(err)
			}
			if err := st.dal.PutSetting(settingPasswordHash, phc); err != nil {
				t.Fatal(err)
			}
			st.api.passwordHash = phc
			if code, body := st.call(t, "GET", "/api/auth/status", ""); code != 200 || strings.TrimSpace(body) != disabled {
				t.Fatalf("auth status: want 200 %s, got %d %s", disabled, code, body)
			}
			if code, body := postDirectJSON(t, st.srv.URL, "/api/login", "", map[string]string{"password": joinTestPassword}); code != 200 {
				t.Fatalf("login: %d %s", code, body)
			}
			if code, body := st.call(t, "GET", "/api/auth/status", ""); code != 200 || strings.TrimSpace(body) != disabled {
				t.Fatalf("auth status after a password sign-in: want 200 %s, got %d %s", disabled, code, body)
			}
		})
	}
}

func TestPasswordSignInCreatesTheOpaqueRecord(t *testing.T) {
	st := passwordJoinStack(t)
	if st.api.passwordJoinReady() {
		t.Fatal("no record before the first password sign-in")
	}
	setEnforceSwitch(t, st, true)
	_, body := postDirectJSON(t, st.srv.URL, "/api/channel/join/start", "", map[string]string{"ke1": "AAAA"})
	if !strings.Contains(string(body), channelJoinNoRecordMsg) {
		t.Fatalf("start without a record: want %q, got %s", channelJoinNoRecordMsg, body)
	}
	setEnforceSwitch(t, st, false)
	before := `{"password_set":true,"mfa_required":false,"passkey_login_available":false,"display_language":""}`
	if code, body := st.call(t, "GET", "/api/auth/status", ""); code != 200 || strings.TrimSpace(body) != before {
		t.Fatalf("auth status before: want 200 %s, got %d %s", before, code, body)
	}
	loginForRecord(t, st)
	after := `{"password_set":true,"mfa_required":false,"passkey_login_available":false,"display_language":"","password_join_available":true}`
	if code, body := st.call(t, "GET", "/api/auth/status", ""); code != 200 || strings.TrimSpace(body) != after {
		t.Fatalf("auth status after: want 200 %s, got %d %s", after, code, body)
	}
	// A host CLI that cannot read the key files changes only the hash: the old
	// record must stop working, so the old password cannot join.
	phc, _ := hashPassword("another password 2")
	st.api.passwordHash = phc
	if st.api.passwordJoinReady() {
		t.Fatal("a record made for the old password hash must not be usable")
	}
	// change-password rebuilds it for the new password.
	tok := st.ownerToken(t)
	st.api.passwordHash = ""
	_ = st.dal.PutSetting(settingPasswordHash, "")
	phc0, _ := hashPassword(joinTestPassword)
	st.api.passwordHash = phc0
	code, body := postDirectJSON(t, st.srv.URL, "/api/auth/change-password", tok, map[string]string{"current_password": joinTestPassword, "new_password": "brand new password"})
	if code != 200 {
		t.Fatalf("change-password: %d %s", code, body)
	}
	setEnforceSwitch(t, st, true)
	_, spki := newJoinBrowserKey(t)
	if r := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{}); r.stage != "client-ke3" {
		t.Fatalf("old password after change: want failure at client-ke3, got %s %d %s", r.stage, r.status, r.body)
	}
	if r := browserJoin(t, st.srv.URL, "brand new password", "", spki, relay{}); r.stage != "ok" {
		t.Fatalf("new password after change: want ok, got %s %d %s", r.stage, r.status, r.body)
	}
}

// A record made under other OPAQUE settings (a library default that moved)
// cannot be opened with today's: it reads as "not ready", which tells the
// Owner to sign in once, instead of failing every join as a wrong password.
func TestARecordMadeUnderOtherOpaqueSettingsReadsAsNoRecord(t *testing.T) {
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	raw, err := st.dal.GetSetting(settingOpaqueRecord)
	if err != nil || raw == nil {
		t.Fatalf("stored record: %v %v", raw, err)
	}
	var rec storedOpaqueRecord
	if err := json.Unmarshal([]byte(*raw), &rec); err != nil {
		t.Fatal(err)
	}
	other := strings.Replace(rec.Conf, "[3 65536 4]", "[2 65536 4]", 1)
	if other == rec.Conf {
		t.Fatalf("the stored settings %q do not name the key-stretching parameters", rec.Conf)
	}
	rec.Conf = other
	blob, _ := json.Marshal(rec)
	if err := st.dal.PutSetting(settingOpaqueRecord, string(blob)); err != nil {
		t.Fatal(err)
	}
	if _, body := st.call(t, "GET", "/api/auth/status", ""); strings.Contains(body, "password_join_available") {
		t.Fatalf("auth status with a record from other settings: %s", body)
	}
	setEnforceSwitch(t, st, true)
	_, spki := newJoinBrowserKey(t)
	r := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{})
	if want := `{"error":{"code":"conflict","message":"` + channelJoinNoRecordMsg + `"}}`; r.stage != "start" || r.status != 409 || strings.TrimSpace(r.body) != want {
		t.Fatalf("join against it: want start 409 %s, got %s %d %s", want, r.stage, r.status, r.body)
	}
	setEnforceSwitch(t, st, false)
	loginForRecord(t, st)
	setEnforceSwitch(t, st, true)
	if r := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{}); r.stage != "ok" {
		t.Fatalf("join after the next sign-in: %s %d %s", r.stage, r.status, r.body)
	}
}

// Nothing but the stored record depends on channel-opaque.key, so an
// unreadable one is set aside and replaced at startup; the console's advice
// for "not ready" (sign in with the password once) then restores password join.
func TestAnUnreadableOpaqueKeyFileIsReplacedAndOneSignInRestoresPasswordJoin(t *testing.T) {
	keyPath := filepath.Join(t.TempDir(), channelOpaqueKeyFileName)
	if err := os.WriteFile(keyPath, []byte("not key material"), 0o600); err != nil {
		t.Fatal(err)
	}
	var logs bytes.Buffer
	oldWriter, oldFlags := log.Writer(), log.Flags()
	log.SetOutput(&logs)
	log.SetFlags(0)
	st := passwordJoinStackOn(t, keyPath)
	log.SetOutput(oldWriter)
	log.SetFlags(oldFlags)

	// The stack's own identity key is logged first, from a temp dir of its own.
	_, got, _ := strings.Cut(logs.String(), "channel-identity.key\n")
	wantLog := "[channel] WARNING: " + keyPath + " could not be read as OPAQUE key material (" +
		"invalid server key material\ninvalid group encoding); moved it to " + keyPath + ".unreadable and made new key material\n" +
		"[channel] created OPAQUE key material " + keyPath + "\n"
	if got != wantLog {
		t.Fatalf("startup log:\nwant %q\n got %q", wantLog, logs.String())
	}
	if aside, err := os.ReadFile(keyPath + ".unreadable"); err != nil || string(aside) != "not key material" {
		t.Fatalf("the unreadable file set aside: %q %v", aside, err)
	}
	fresh, err := os.ReadFile(keyPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := joinOpaqueConf().DecodeServerKeyMaterial(fresh); err != nil {
		t.Fatalf("the new key file: %v", err)
	}
	if _, body := st.call(t, "GET", "/api/auth/status", ""); strings.Contains(body, "password_join_available") {
		t.Fatalf("auth status before the sign-in: %s", body)
	}
	loginForRecord(t, st)
	setEnforceSwitch(t, st, true)
	_, spki := newJoinBrowserKey(t)
	if r := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{}); r.stage != "ok" {
		t.Fatalf("join after one sign-in: %s %d %s", r.stage, r.status, r.body)
	}
}

func TestPasswordJoinSignsTheBrowserInUnderEnforce(t *testing.T) {
	st := passwordJoinStack(t)
	secret := apiTestArmMFA(t, st.api, st.dal)
	if code, body := postDirectJSON(t, st.srv.URL, "/api/login", "", map[string]string{"password": joinTestPassword, "code": apiTestTOTPCode(t, secret)}); code != 200 {
		t.Fatalf("login: %d %s", code, body)
	}
	turnEnforceOn(t, st)
	st.api.ownerTokenTTL = 7200

	// The new browser, entirely through direct requests the enforce gate allows.
	newKey, newSPKI := newJoinBrowserKey(t)
	st.api.totpLastStep = 0 // a fresh step for this attempt
	r := browserJoin(t, st.srv.URL, joinTestPassword, apiTestTOTPCode(t, secret), newSPKI, relay{})
	if r.stage != "ok" {
		t.Fatalf("join: stopped at %s: %d %s", r.stage, r.status, r.body)
	}
	if r.reply.Status != channelKeyStatusActive || !bytes.Equal(r.reply.ServerPublicKey, st.api.channelID.spki) || r.reply.ExpiresIn != 7200 {
		t.Fatalf("reply: status %q, server key pinned right %v, expires_in %d", r.reply.Status,
			bytes.Equal(r.reply.ServerPublicKey, st.api.channelID.spki), r.reply.ExpiresIn)
	}
	if k, err := st.dal.GetChannelClientKey(r.reply.KeyID); err != nil || k == nil || k.Status != channelKeyStatusActive ||
		k.Kind != channelKeyKindBrowser || !bytes.Equal(k.PublicKey, newSPKI) || k.Label != "test browser" {
		t.Fatalf("stored key: %+v %v", k, err)
	}

	// No other device approves it, and no second sign-in: the token it got
	// opens the console through the channel with the key it joined with.
	nc := channelClient(t, st.srv.URL, newKey, r.reply.ServerPublicKey)
	if code, body := channelCall(t, nc, "GET", "/api/members", r.reply.Token, ""); code != 200 {
		t.Fatalf("the joined browser with its token: want 200, got %d %s", code, body)
	}
	if code, body := channelCall(t, nc, "POST", "/api/channel/enforce", r.reply.Token, `{"current_password":"`+joinTestPassword+`"}`); code != 200 {
		t.Fatalf("an owner-only route with the join's token: want 200, got %d %s", code, body)
	}
	if code, body := channelCall(t, nc, "GET", "/api/members", "", ""); code != 401 {
		t.Fatalf("the joined key without a token: want 401, got %d %s", code, body)
	}
	// The token is a credential like any other: enforce mode still refuses it
	// on a direct request.
	if code, body := st.call(t, "GET", "/api/members", r.reply.Token); code != http.StatusForbidden {
		t.Fatalf("the join's token on a direct request: want 403, got %d %s", code, body)
	}
}

// The token is minted before the key is stored: a station that cannot sign
// one must not keep a key it handed no session to.
func TestPasswordJoinStoresNoKeyWhenItCannotSignTheBrowserIn(t *testing.T) {
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	setEnforceSwitch(t, st, true)
	st.api.keys = newKeyring(nil, "")
	_, spki := newJoinBrowserKey(t)
	if r := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{}); r.stage != "finish" || r.status != http.StatusInternalServerError {
		t.Fatalf("join without a signing key: want finish 500, got %s %d %s", r.stage, r.status, r.body)
	}
	if k, _ := st.dal.GetChannelClientKeyByPublicKey(spki); k != nil {
		t.Fatalf("the key was stored: %+v", k)
	}
}

// A key the host reset revoked cannot come back through the join either.
func TestPasswordJoinRefusesARevokedKey(t *testing.T) {
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	setEnforceSwitch(t, st, true)
	_, spki := newJoinBrowserKey(t)
	if err := st.dal.InsertChannelClientKey(ChannelClientKey{ID: "ck-reset", PublicKey: spki, Kind: channelKeyKindBrowser,
		Status: channelKeyStatusRevoked, CreatedTS: nowSecs()}); err != nil {
		t.Fatal(err)
	}
	r := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{})
	if want := `{"error":{"code":"conflict","message":"` + channelBrowserKeyRefusedMsg + `"}}`; r.stage != "finish" || r.status != 409 || strings.TrimSpace(r.body) != want {
		t.Fatalf("join with a revoked key: want finish 409 %s, got %s %d %s", want, r.stage, r.status, r.body)
	}
	if k, _ := st.dal.GetChannelClientKey("ck-reset"); k == nil || k.Status != channelKeyStatusRevoked {
		t.Fatalf("the revoked key: %+v", k)
	}
}

func TestPasswordJoinThroughAKeyRevokedMeanwhile(t *testing.T) {
	js := newJoinedStation(t)
	js.turnOnThroughChannel(t, js.signInDirect(t))
	js.revokeOnNextLookup(t, js.browserKeyID)
	_, spki := newJoinBrowserKey(t)
	r := browserJoin(t, js.srv.URL, enforceTestPassword, "", spki, relay{finishThrough: js.browser})
	want := `{"error":{"code":"forbidden","message":"channel client key refused: client key ` + js.browserKeyID + ` is revoked"}}`
	if r.stage != "finish" || r.status != http.StatusForbidden || r.body != want {
		t.Errorf("want finish 403 %s, got %s %d %s", want, r.stage, r.status, r.body)
	}
	if k, err := js.dal.GetChannelClientKeyByPublicKey(spki); err != nil || k != nil {
		t.Errorf("stored key: want none, got %+v %v", k, err)
	}
}

func TestPasswordJoinNeedsTheSecondFactor(t *testing.T) {
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	setEnforceSwitch(t, st, true)
	secret := apiTestArmMFA(t, st.api, st.dal)
	_ = secret
	_, spki := newJoinBrowserKey(t)
	r := browserJoin(t, st.srv.URL, joinTestPassword, "000000", spki, relay{})
	if want := `{"error":{"code":"unauthorized","message":"` + channelJoinRefusedMsg + `"}}`; r.stage != "finish" || r.status != 401 || strings.TrimSpace(r.body) != want {
		t.Fatalf("wrong 2FA code: want finish 401 %s, got %s %d %s", want, r.stage, r.status, r.body)
	}
	if k, _ := st.dal.GetChannelClientKeyByPublicKey(spki); k != nil {
		t.Fatal("a refused join must not register the key")
	}
}

func joinStartGuess(t *testing.T, base string, spki []byte) (int, string) {
	cli, _ := joinOpaqueConf().Client()
	ke1, _ := cli.GenerateKE1([]byte("guess"))
	code, body := postDirectJSON(t, base, "/api/channel/join/start", "", map[string]string{
		"ke1": base64.StdEncoding.EncodeToString(ke1.Serialize()),
	})
	return code, string(body)
}

func TestPasswordJoinWrongPasswordFailsAndUsesItsOwnThrottle(t *testing.T) {
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	setEnforceSwitch(t, st, true)
	// Under enforce mode the Owner's sign-ins come through a joined browser.
	loginKey := testEd25519Key(0x41)
	loginSPKI, err := x509.MarshalPKIXPublicKey(loginKey.Public())
	if err != nil {
		t.Fatal(err)
	}
	if err := st.dal.InsertChannelClientKey(ChannelClientKey{ID: "ck-login", PublicKey: loginSPKI, Kind: channelKeyKindBrowser,
		Status: channelKeyStatusActive, CreatedTS: nowSecs()}); err != nil {
		t.Fatal(err)
	}
	loginClient := channelClient(t, st.srv.URL, loginKey, st.api.channelID.spki)
	_, spki := newJoinBrowserKey(t)
	r := browserJoin(t, st.srv.URL, "wrong password!", "", spki, relay{})
	if r.stage != "client-ke3" {
		t.Fatalf("wrong password: want the browser to fail at KE3, got %s %d %s", r.stage, r.status, r.body)
	}
	st.api.credentialFailureFloor = 600 * time.Millisecond
	// Junk is refused at once and holds no slot.
	t0 := time.Now()
	for i := 0; i < 2*throttleMaxInFlight; i++ {
		if code, body := postDirectJSON(t, st.srv.URL, "/api/channel/join/start", "", map[string]string{"ke1": "AAAA"}); code != 422 {
			t.Fatalf("junk start: want 422, got %d %s", code, body)
		}
	}
	if d := time.Since(t0); d > 300*time.Millisecond {
		t.Fatalf("junk starts paid the floor: %v", d)
	}
	// Parsed guesses pay the floor in the join pool: while it is full a further
	// guess is 429, and the login pool is still whole — three wrong passwords
	// and the Owner's own sign-in all get a slot at the same time.
	var wg sync.WaitGroup
	for i := 0; i < channelJoinMaxInFlight; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			joinStartGuess(t, st.srv.URL, spki)
		}()
	}
	time.Sleep(250 * time.Millisecond)
	logins := []string{"wrong 1", "wrong 2", "wrong 3", joinTestPassword}
	loginCodes := make([]int, len(logins))
	for i, pw := range logins {
		wg.Add(1)
		go func() {
			defer wg.Done()
			loginCodes[i], _ = channelCall(t, loginClient, "POST", "/api/login", "", `{"password":"`+pw+`"}`)
		}()
	}
	time.Sleep(50 * time.Millisecond)
	guessCode, guessBody := joinStartGuess(t, st.srv.URL, spki)
	wg.Wait()
	if guessCode != http.StatusTooManyRequests {
		t.Fatalf("guess while the join pool is full: want 429, got %d %s", guessCode, guessBody)
	}
	if want := []int{401, 401, 401, 200}; !slices.Equal(loginCodes, want) {
		t.Fatalf("logins while the join pool is full: want %v, got %v", want, loginCodes)
	}
	// A KE3 forged without the password is refused after the floor.
	st.api.credentialFailureFloor = 50 * time.Millisecond
	t0 = time.Now()
	r = browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{ke3: func(b []byte) []byte { return make([]byte, len(b)) }})
	if r.stage != "finish" || r.status != 401 || time.Since(t0) < 100*time.Millisecond {
		t.Fatalf("forged KE3: want finish 401 after the floors, got %s %d %s in %v", r.stage, r.status, r.body, time.Since(t0))
	}
}

func TestPasswordJoinFailsWhenTheRelayAltersAnyMessage(t *testing.T) {
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	setEnforceSwitch(t, st, true)
	cases := map[string]relay{
		"ke1":        {ke1: flipLast},
		"ke2":        {ke2: flipLast},
		"ke3":        {ke3: flipLast},
		"sealed":     {sealedC2S: flipLast},
		"server key": {serverKey: flipLast},
	}
	for name, rl := range cases {
		_, spki := newJoinBrowserKey(t)
		r := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, rl)
		if r.stage == "ok" {
			t.Errorf("relay altered %s: the join completed", name)
		}
		if k, _ := st.dal.GetChannelClientKeyByPublicKey(spki); k != nil {
			t.Errorf("relay altered %s: the key was registered", name)
		}
	}
	// A relay that recorded a whole successful join sends its finish again.
	_, spki := newJoinBrowserKey(t)
	r := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{})
	if r.stage != "ok" {
		t.Fatalf("untouched join: %s %d %s", r.stage, r.status, r.body)
	}
	code, body := postDirectJSON(t, st.srv.URL, "/api/channel/join/finish", "", r.finish)
	if want := `{"error":{"code":"unauthorized","message":"` + channelJoinRefusedMsg + `"}}`; code != 401 || strings.TrimSpace(string(body)) != want {
		t.Fatalf("replayed finish: want 401 %s, got %d %s", want, code, body)
	}
	keys, err := st.dal.ListChannelClientKeys()
	if err != nil {
		t.Fatal(err)
	}
	if len(keys) != 1 || keys[0].ID != r.reply.KeyID || keys[0].Status != channelKeyStatusActive {
		t.Fatalf("after the replay: want only the first join's key %s, got %+v", r.reply.KeyID, keys)
	}
}

// With enforce mode off the console signs in and registers its key; the join
// answers at once, before any OPAQUE work or the floor.
func TestPasswordJoinIsRefusedWhileEnforceModeIsOff(t *testing.T) {
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	st.api.credentialFailureFloor = time.Second
	want := `{"error":{"code":"conflict","message":"` + channelJoinEnforceOffMsg + `"}}`
	_, spki := newJoinBrowserKey(t)
	t0 := time.Now()
	r := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{})
	if r.stage != "start" || r.status != http.StatusConflict || strings.TrimSpace(r.body) != want {
		t.Fatalf("start with enforce mode off: want 409 %s, got %s %d %s", want, r.stage, r.status, r.body)
	}
	code, body := postDirectJSON(t, st.srv.URL, "/api/channel/join/finish", "", map[string]string{"join_id": "jn-x", "ke3": "AAAA", "sealed": "AAAA"})
	if code != http.StatusConflict || strings.TrimSpace(string(body)) != want {
		t.Fatalf("finish with enforce mode off: want 409 %s, got %d %s", want, code, body)
	}
	if d := time.Since(t0); d > 500*time.Millisecond {
		t.Errorf("the refusals waited %v: they must answer at once", d)
	}
	if k, _ := st.dal.GetChannelClientKeyByPublicKey(spki); k != nil {
		t.Fatalf("a refused join stored a key: %+v", k)
	}
}

// The second factor of a join is spent like a login's: a code used by either
// door cannot open the other, or the same door twice.
func TestPasswordJoinSpendsTheTwoStepCode(t *testing.T) {
	newStack := func(t *testing.T) (enforceStack, string, *http.Client) {
		st := passwordJoinStack(t)
		secret := apiTestArmMFA(t, st.api, st.dal)
		if code, body := postDirectJSON(t, st.srv.URL, "/api/login", "", map[string]string{"password": joinTestPassword, "code": apiTestTOTPCode(t, secret)}); code != 200 {
			t.Fatalf("login: %d %s", code, body)
		}
		setEnforceSwitch(t, st, true)
		key := testEd25519Key(0x42)
		spki, _ := x509.MarshalPKIXPublicKey(key.Public())
		if err := st.dal.InsertChannelClientKey(ChannelClientKey{ID: "ck-signin", PublicKey: spki, Kind: channelKeyKindBrowser,
			Status: channelKeyStatusActive, CreatedTS: nowSecs()}); err != nil {
			t.Fatal(err)
		}
		// A fresh step: the setup's sign-in spent the current one.
		st.api.totpLastStep = 0
		return st, secret, channelClient(t, st.srv.URL, key, st.api.channelID.spki)
	}
	refused := `{"error":{"code":"unauthorized","message":"` + channelJoinRefusedMsg + `"}}`

	t.Run("a code a join used does not sign in", func(t *testing.T) {
		st, secret, signin := newStack(t)
		code := apiTestTOTPCode(t, secret)
		_, spki := newJoinBrowserKey(t)
		if r := browserJoin(t, st.srv.URL, joinTestPassword, code, spki, relay{}); r.stage != "ok" {
			t.Fatalf("join: %s %d %s", r.stage, r.status, r.body)
		}
		if c, body := channelCall(t, signin, "POST", "/api/login", "", `{"password":"`+joinTestPassword+`","code":"`+code+`"}`); c != http.StatusUnauthorized {
			t.Errorf("sign-in with the code the join used: want 401, got %d %s", c, body)
		}
	})

	t.Run("a code a sign-in used does not join", func(t *testing.T) {
		st, secret, signin := newStack(t)
		code := apiTestTOTPCode(t, secret)
		if c, body := channelCall(t, signin, "POST", "/api/login", "", `{"password":"`+joinTestPassword+`","code":"`+code+`"}`); c != http.StatusOK {
			t.Fatalf("sign-in: %d %s", c, body)
		}
		_, spki := newJoinBrowserKey(t)
		if r := browserJoin(t, st.srv.URL, joinTestPassword, code, spki, relay{}); r.stage != "finish" || r.status != 401 || strings.TrimSpace(r.body) != refused {
			t.Errorf("join with the code the sign-in used: want finish 401 %s, got %s %d %s", refused, r.stage, r.status, r.body)
		}
		if k, _ := st.dal.GetChannelClientKeyByPublicKey(spki); k != nil {
			t.Errorf("the refused join stored its key: %+v", k)
		}
	})

	t.Run("a code one join used does not open a second join", func(t *testing.T) {
		st, secret, _ := newStack(t)
		code := apiTestTOTPCode(t, secret)
		_, first := newJoinBrowserKey(t)
		if r := browserJoin(t, st.srv.URL, joinTestPassword, code, first, relay{}); r.stage != "ok" {
			t.Fatalf("first join: %s %d %s", r.stage, r.status, r.body)
		}
		_, second := newJoinBrowserKey(t)
		if r := browserJoin(t, st.srv.URL, joinTestPassword, code, second, relay{}); r.stage != "finish" || r.status != 401 || strings.TrimSpace(r.body) != refused {
			t.Errorf("second join with the same code: want finish 401 %s, got %s %d %s", refused, r.stage, r.status, r.body)
		}
	})
}

// A wrong second factor after the right password warns the assistant the way
// a sign-in does.
func TestPasswordJoinWithTheRightPasswordAndAWrongCodeRaisesTheAlert(t *testing.T) {
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	apiTestArmMFA(t, st.api, st.dal)
	setEnforceSwitch(t, st, true)
	reported := make(chan int, 1)
	st.api.authAlertDeliver = func(count int) { reported <- count }
	_, spki := newJoinBrowserKey(t)
	if r := browserJoin(t, st.srv.URL, joinTestPassword, "000000", spki, relay{}); r.stage != "finish" || r.status != 401 {
		t.Fatalf("wrong code: want finish 401, got %s %d %s", r.stage, r.status, r.body)
	}
	select {
	case n := <-reported:
		if n != 1 {
			t.Errorf("alert count: want 1, got %d", n)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no password-exposed alert after the right password and a wrong code")
	}
	// A wrong password never reaches finish, so it raises nothing.
	if r := browserJoin(t, st.srv.URL, "wrong password!", "000000", spki, relay{}); r.stage != "client-ke3" {
		t.Fatalf("wrong password: %s %d %s", r.stage, r.status, r.body)
	}
}

// The token the join hands over lives as long as a sign-in's, by its own exp,
// not only by the expires_in it reports.
func TestPasswordJoinTokenLivesAsLongAsASignIn(t *testing.T) {
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	setEnforceSwitch(t, st, true)
	st.api.ownerTokenTTL = 5400
	_, spki := newJoinBrowserKey(t)
	r := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{})
	if r.stage != "ok" {
		t.Fatalf("join: %s %d %s", r.stage, r.status, r.body)
	}
	claims, _, err := verifyJWTAnyKey(st.api.keys, r.reply.Token, time.Now().Unix())
	if err != nil {
		t.Fatalf("the join's token: %v", err)
	}
	iat, _ := claims["iat"].(float64)
	exp, _ := claims["exp"].(float64)
	if exp-iat != 5400 || r.reply.ExpiresIn != 5400 || claims["scope"] != "owner" || claims["sub"] != wireOwnerID {
		t.Errorf("the join's token: want owner, exp-iat 5400 and expires_in 5400, got claims %v, expires_in %d", claims, r.reply.ExpiresIn)
	}
}

// finish waits in the same pool as start: while two guesses hold it, a finish
// is 429 before it looks at anything.
func TestPasswordJoinFinishWaitsInTheJoinPool(t *testing.T) {
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	setEnforceSwitch(t, st, true)
	st.api.credentialFailureFloor = 800 * time.Millisecond
	_, spki := newJoinBrowserKey(t)
	var wg sync.WaitGroup
	for i := 0; i < channelJoinMaxInFlight; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			joinStartGuess(t, st.srv.URL, spki)
		}()
	}
	time.Sleep(250 * time.Millisecond)
	code, body := postDirectJSON(t, st.srv.URL, "/api/channel/join/finish", "", map[string]string{"join_id": "jn-x", "ke3": "AAAA", "sealed": "AAAA"})
	wg.Wait()
	if code != http.StatusTooManyRequests {
		t.Fatalf("finish while the join pool is full: want 429, got %d %s", code, body)
	}
}

func TestHostSetPasswordKeepsPasswordJoinReady(t *testing.T) {
	const newPassword = "reset on the host"
	join := func(t *testing.T, js joinedStation, password string) joinResult {
		t.Helper()
		js.api.credentialFailureFloor = 10 * time.Millisecond
		_, spki := newJoinBrowserKey(t)
		return browserJoin(t, js.srv.URL, password, "", spki, relay{})
	}

	t.Run("under enforce mode a new browser joins with the new password after the restart, with no sign-in between, and not with the old one", func(t *testing.T) {
		js := newJoinedStation(t)
		js.turnOnThroughChannel(t, js.signInDirect(t))
		out := js.resetPasswordOnHostAndRestart(t, newPassword)
		if want := "[ocserverd] set-password: owner password hash stored in DB settings (takes effect at the next serve start)\n" +
			"[ocserverd] set-password: from that start on, a new browser can also join the encrypted channel with this password; until then no browser can join with a password\n"; !strings.HasSuffix(out, want) {
			t.Errorf("set-password: want the output to end with\n%s\ngot\n%s", want, out)
		}
		if r := join(t, js, enforceTestPassword); r.stage != "client-ke3" {
			t.Errorf("the old password: want failure at client-ke3, got %s %d %s", r.stage, r.status, r.body)
		}
		if r := join(t, js, newPassword); r.stage != "ok" {
			t.Errorf("the new password: stopped at %s: %d %s", r.stage, r.status, r.body)
		}
	})

	for name, spoil := range map[string]func(t *testing.T, dir string) (reason string){
		"no key file": func(t *testing.T, dir string) string {
			for _, f := range []string{channelIdentityFileName, channelOpaqueKeyFileName} {
				if err := os.Remove(filepath.Join(dir, f)); err != nil {
					t.Fatal(err)
				}
			}
			return "lstat " + filepath.Join(dir, channelIdentityFileName) + ": no such file or directory"
		},
		"no OPAQUE key file": func(t *testing.T, dir string) string {
			if err := os.Remove(filepath.Join(dir, channelOpaqueKeyFileName)); err != nil {
				t.Fatal(err)
			}
			return "lstat " + filepath.Join(dir, channelOpaqueKeyFileName) + ": no such file or directory"
		},
	} {
		t.Run(name+": the password is stored, the output says that a sign-in is needed first and why, and no key file is made", func(t *testing.T) {
			js := newJoinedStation(t)
			// The command names the files where SQLite sees the database.
			dir, err := filepath.EvalSymlinks(filepath.Dir(js.dbPath))
			if err != nil {
				t.Fatal(err)
			}
			reason := spoil(t, dir)
			want := "[ocserverd] set-password: owner password hash stored in DB settings (takes effect at the next serve start)\n" +
				"[ocserverd] set-password: before a new browser can join the encrypted channel with this password, sign in with it once in a browser that has already joined " +
				"(or with enforce mode off): the join record could not be made here: " + reason + "\n"
			if out := js.resetPasswordOnHostAndRestart(t, newPassword); !strings.HasSuffix(out, want) {
				t.Errorf("set-password: want the output to end with\n%s\ngot\n%s", want, out)
			}
			if !verifyPassword(newPassword, js.api.passwordHash) {
				t.Error("the new password was not stored")
			}
			if _, err := os.Stat(filepath.Join(dir, channelOpaqueKeyFileName)); !errors.Is(err, fs.ErrNotExist) {
				t.Errorf("OPAQUE key file: want none, got %v", err)
			}
			if _, err := os.Stat(filepath.Join(dir, channelIdentityFileName)); name == "no key file" && !errors.Is(err, fs.ErrNotExist) {
				t.Errorf("identity key file: want none, got %v", err)
			}
		})
	}

	t.Run("a sign-in with the old password before the restart does not replace the new record", func(t *testing.T) {
		js := newJoinedStation(t)
		js.turnOnThroughChannel(t, js.signInDirect(t))
		oldHash := js.api.passwordHash
		js.resetPasswordOnHostAndRestart(t, newPassword)
		newHash := js.api.passwordHash
		js.api.passwordHash = oldHash
		js.signInThroughChannel(t)
		if r := join(t, js, enforceTestPassword); r.stage != "start" || r.status != http.StatusConflict {
			t.Errorf("a join before the restart: want start 409, got %s %d %s", r.stage, r.status, r.body)
		}
		js.api.passwordHash = newHash
		if r := join(t, js, newPassword); r.stage != "ok" {
			t.Errorf("the new password after the restart: stopped at %s: %d %s", r.stage, r.status, r.body)
		}
	})

	t.Run("enforce mode is not turned on with the old password before the restart", func(t *testing.T) {
		js := newJoinedStation(t)
		oldHash := js.api.passwordHash
		js.resetPasswordOnHostAndRestart(t, newPassword)
		js.api.passwordHash = oldHash
		code, body := channelCall(t, js.browser, "POST", "/api/channel/enforce", js.ownerToken(t), enforceTestPasswordBody)
		if code != http.StatusInternalServerError || !strings.Contains(body, "the password was reset on the server host after this server started; restart the server first") {
			t.Errorf("want 500 naming the restart, got %d %s", code, body)
		}
		if on, err := readChannelEnforce(js.dal); err != nil || on {
			t.Errorf("enforce mode: want off, got %v %v", on, err)
		}
	})
}

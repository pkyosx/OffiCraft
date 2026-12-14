package main

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"slices"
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
	ke3, session, _, err := cli.GenerateKE3(ke2, []byte(joinOpaqueClientID), []byte(joinOpaqueServerID))
	if err != nil {
		res.stage = "client-ke3"
		return res
	}
	transcript := joinTranscript(ke1Raw, ke2Raw, serverSPKI)
	sealed, err := joinSeal(session, transcript, "c2s", joinClientPayload{Code: totp, Label: "test browser", PublicKey: browserSPKI})
	if err != nil {
		t.Fatal(err)
	}
	res.finish = map[string]string{
		"join_id": start.JoinID,
		"ke3":     base64.StdEncoding.EncodeToString(rl.f(rl.ke3)(ke3.Serialize())),
		"sealed":  base64.StdEncoding.EncodeToString(rl.f(rl.sealedC2S)(sealed)),
	}
	code, body = postDirectJSON(t, base, "/api/channel/join/finish", "", res.finish)
	res.status, res.body = code, string(body)
	if code != 200 {
		res.stage = "finish"
		return res
	}
	var fin channelJoinFinishResultDTO
	_ = json.Unmarshal(body, &fin)
	raw, _ := base64.StdEncoding.DecodeString(fin.Sealed)
	if err := joinOpen(session, transcript, "s2c", raw, &res.reply); err != nil || !bytes.Equal(res.reply.ServerPublicKey, serverSPKI) {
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
	_, body := postDirectJSON(t, st.srv.URL, "/api/channel/join/start", "", map[string]string{"ke1": "AAAA"})
	if !strings.Contains(string(body), channelJoinNoRecordMsg) {
		t.Fatalf("start without a record: want %q, got %s", channelJoinNoRecordMsg, body)
	}
	before := `{"password_set":true,"mfa_required":false,"passkey_login_available":false,"display_language":""}`
	if code, body := st.call(t, "GET", "/api/auth/status", ""); code != 200 || strings.TrimSpace(body) != before {
		t.Fatalf("auth status before: want 200 %s, got %d %s", before, code, body)
	}
	loginForRecord(t, st)
	after := `{"password_set":true,"mfa_required":false,"passkey_login_available":false,"display_language":"","password_join_available":true}`
	if code, body := st.call(t, "GET", "/api/auth/status", ""); code != 200 || strings.TrimSpace(body) != after {
		t.Fatalf("auth status after: want 200 %s, got %d %s", after, code, body)
	}
	// The host CLI changes the hash without seeing the record: the old record
	// must stop working, so the old password cannot join.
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
	_, spki := newJoinBrowserKey(t)
	r := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{})
	if want := `{"error":{"code":"conflict","message":"` + channelJoinNoRecordMsg + `"}}`; r.stage != "start" || r.status != 409 || strings.TrimSpace(r.body) != want {
		t.Fatalf("join against it: want start 409 %s, got %s %d %s", want, r.stage, r.status, r.body)
	}
	loginForRecord(t, st)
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
	if code, body := channelCall(t, nc, "POST", "/api/channel/enforce", r.reply.Token, ""); code != 200 {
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

func TestPasswordJoinNeedsTheSecondFactor(t *testing.T) {
	st := passwordJoinStack(t)
	loginForRecord(t, st)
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
			loginCodes[i], _ = postDirectJSON(t, st.srv.URL, "/api/login", "", map[string]string{"password": pw})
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

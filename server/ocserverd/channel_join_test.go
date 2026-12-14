package main

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"log"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bytemare/opaque"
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
	ke1, ke2, ke3, sealedC2S func([]byte) []byte
	// reveal lets a relay that knows the password (and so can seal) change the
	// nonce and key revealed in finish after it has seen the start answer.
	reveal func(nonce, spki []byte) ([]byte, []byte)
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
	localCode  string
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
	nonce := opaque.RandomBytes(joinNonceLen)
	commitment := joinCommitment(nonce, browserSPKI)
	code, body := postDirectJSON(t, base, "/api/channel/join/start", "", map[string]string{
		"ke1":        base64.StdEncoding.EncodeToString(rl.f(rl.ke1)(ke1Raw)),
		"commitment": base64.StdEncoding.EncodeToString(commitment),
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
	serverNonce, _ := base64.StdEncoding.DecodeString(start.ServerNonce)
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
	transcript := joinTranscript(ke1Raw, commitment, ke2Raw, serverSPKI, serverNonce)
	revealNonce, revealKey := nonce, browserSPKI
	if rl.reveal != nil {
		revealNonce, revealKey = rl.reveal(nonce, browserSPKI)
	}
	sealed, err := joinSeal(session, transcript, "c2s", joinClientPayload{Code: totp, Label: "test browser", PublicKey: revealKey, Nonce: revealNonce})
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
	res.localCode, err = joinConfirmationCode(session, transcript, nonce, serverNonce, browserSPKI, serverSPKI)
	if err != nil {
		t.Fatal(err)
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
	_, body := postDirectJSON(t, st.srv.URL, "/api/channel/join/start", "", map[string]string{"ke1": "AAAA", "commitment": base64.StdEncoding.EncodeToString(make([]byte, 32))})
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

func TestPasswordJoinPendingApproveActiveUnderEnforce(t *testing.T) {
	st := passwordJoinStack(t)
	secret := apiTestArmMFA(t, st.api, st.dal)
	if code, body := postDirectJSON(t, st.srv.URL, "/api/login", "", map[string]string{"password": joinTestPassword, "code": apiTestTOTPCode(t, secret)}); code != 200 {
		t.Fatalf("login: %d %s", code, body)
	}
	// An already-joined device.
	oldKey, oldSPKI := newJoinBrowserKey(t)
	if err := st.dal.InsertChannelClientKey(ChannelClientKey{ID: "ck-joined", PublicKey: oldSPKI, Kind: channelKeyKindBrowser,
		Status: channelKeyStatusActive, CreatedTS: nowSecs()}); err != nil {
		t.Fatal(err)
	}
	turnEnforceOn(t, st)
	owner := st.ownerToken(t)

	// The new browser, entirely through direct requests the enforce gate allows.
	newKey, newSPKI := newJoinBrowserKey(t)
	st.api.totpLastStep = 0 // a fresh step for this attempt
	r := browserJoin(t, st.srv.URL, joinTestPassword, apiTestTOTPCode(t, secret), newSPKI, relay{})
	if r.stage != "ok" {
		t.Fatalf("join: stopped at %s: %d %s", r.stage, r.status, r.body)
	}
	if r.reply.Status != "pending" || !bytes.Equal(r.reply.ServerPublicKey, st.api.channelID.spki) {
		t.Fatalf("reply: status %q, server key pinned right %v", r.reply.Status, bytes.Equal(r.reply.ServerPublicKey, st.api.channelID.spki))
	}
	if r.localCode != r.reply.ConfirmationCode || len(r.localCode) != 6 {
		t.Fatalf("browser code %q vs server code %q", r.localCode, r.reply.ConfirmationCode)
	}

	// Pending: the channel opens, the status poll answers, nothing else does.
	nc := channelClient(t, st.srv.URL, newKey, r.reply.ServerPublicKey)
	if code, body := channelCall(t, nc, "GET", "/api/channel/join/status", "", ""); code != 200 || !strings.Contains(body, `"status":"pending"`) {
		t.Fatalf("pending status poll: %d %s", code, body)
	}
	for _, c := range []struct{ method, path, body string }{
		{"GET", "/api/channel/status", ""},
		{"GET", "/api/members", ""},
		{"POST", "/api/login", `{"password":"` + joinTestPassword + `"}`},
		{"POST", "/api/channel/keys/" + r.reply.KeyID + "/approve", approveBody(r.localCode)},
		{"POST", "/api/mcp", `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`},
	} {
		code, body := channelCall(t, nc, c.method, c.path, owner, c.body)
		if code != 403 || !strings.Contains(body, "waiting for approval") {
			t.Errorf("pending key %s %s: want 403 waiting for approval, got %d %s", c.method, c.path, code, body)
		}
	}

	// The joined device sees the same code and approves.
	oc := channelClient(t, st.srv.URL, oldKey, st.api.channelID.spki)
	code, body := channelCall(t, oc, "GET", "/api/channel/status", owner, "")
	if code != 200 || !strings.Contains(body, `"confirmation_code":"`+r.localCode+`"`) {
		t.Fatalf("joined device status: want code %s, got %d %s", r.localCode, code, body)
	}
	if code, body := channelCall(t, oc, "POST", "/api/channel/keys/"+r.reply.KeyID+"/approve", owner, approveBody(r.localCode)); code != 200 {
		t.Fatalf("approve: %d %s", code, body)
	}
	if code, body := channelCall(t, nc, "GET", "/api/channel/join/status", "", ""); code != 200 || !strings.Contains(body, `"status":"active"`) {
		t.Fatalf("status after approval: %d %s", code, body)
	}
	// Joining is not signing in: the login happens next, inside the channel.
	if code, body := channelCall(t, nc, "GET", "/api/members", "", ""); code != 401 {
		t.Fatalf("active key without a login: want 401, got %d %s", code, body)
	}
	st.api.totpLastStep = 0
	code, body = channelCall(t, nc, "POST", "/api/login", "", `{"password":"`+joinTestPassword+`","code":"`+apiTestTOTPCode(t, secret)+`"}`)
	if code != 200 {
		t.Fatalf("login inside the channel: %d %s", code, body)
	}
	if code, body := channelCall(t, oc, "POST", "/api/channel/keys/"+r.reply.KeyID+"/approve", owner, approveBody(r.localCode)); code != 409 {
		t.Errorf("approving twice: want 409, got %d %s", code, body)
	}
}

func TestPasswordJoinNeedsTheSecondFactor(t *testing.T) {
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	secret := apiTestArmMFA(t, st.api, st.dal)
	_ = secret
	_, spki := newJoinBrowserKey(t)
	r := browserJoin(t, st.srv.URL, joinTestPassword, "000000", spki, relay{})
	if r.stage != "finish" || r.status != 401 || !strings.Contains(r.body, channelJoinRefusedMsg) {
		t.Fatalf("wrong 2FA code: want finish 401, got %s %d %s", r.stage, r.status, r.body)
	}
	if k, _ := st.dal.GetChannelClientKeyByPublicKey(spki); k != nil {
		t.Fatal("a refused join must not register the key")
	}
}

func joinStartGuess(t *testing.T, base string, spki []byte) (int, string) {
	cli, _ := joinOpaqueConf().Client()
	ke1, _ := cli.GenerateKE1([]byte("guess"))
	code, body := postDirectJSON(t, base, "/api/channel/join/start", "", map[string]string{
		"ke1":        base64.StdEncoding.EncodeToString(ke1.Serialize()),
		"commitment": base64.StdEncoding.EncodeToString(joinCommitment(opaque.RandomBytes(joinNonceLen), spki)),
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
		if code, body := postDirectJSON(t, st.srv.URL, "/api/channel/join/start", "", map[string]string{"ke1": "AAAA", "commitment": "AAAA"}); code != 422 {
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
		"ke1":    {ke1: flipLast},
		"ke2":    {ke2: flipLast},
		"ke3":    {ke3: flipLast},
		"sealed": {sealedC2S: flipLast},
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
	if len(keys) != 1 || keys[0].ID != r.reply.KeyID || keys[0].Status != channelKeyStatusPending {
		t.Fatalf("after the replay: want only the first join's pending key %s, got %+v", r.reply.KeyID, keys)
	}
}

func approveBody(code string) string { return `{"confirmation_code":"` + code + `"}` }

// approveViaChannel is the owner approving from an already-joined browser.
func approveViaChannel(t *testing.T, browser *http.Client, keyID, token, code string) (int, string) {
	t.Helper()
	return channelCall(t, browser, "POST", "/api/channel/keys/"+keyID+"/approve", token, approveBody(code))
}

// A relay that knows the password plays the browser toward the station. Once
// the station has answered start (its key and nonce are out), the relay knows
// every input to the station's code except the browser key it reveals; it can
// no longer change that key, because the station checks it against the
// commitment sent with KE1.
func TestPasswordJoinRefusesAKeyChangedAfterTheCommitment(t *testing.T) {
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	_, committed := newJoinBrowserKey(t)
	for name, rl := range map[string]relay{
		"ground key": {reveal: func(n, _ []byte) ([]byte, []byte) {
			_, ground := newJoinBrowserKey(t)
			return n, ground
		}},
		"other nonce": {reveal: func(_, k []byte) ([]byte, []byte) { return opaque.RandomBytes(joinNonceLen), k }},
		"no nonce":    {reveal: func(_, k []byte) ([]byte, []byte) { return nil, k }},
	} {
		r := browserJoin(t, st.srv.URL, joinTestPassword, "", committed, rl)
		if r.stage != "finish" || r.status != 401 || !strings.Contains(r.body, channelJoinRefusedMsg) {
			t.Errorf("%s: want finish 401, got %s %d %s", name, r.stage, r.status, r.body)
		}
	}
	keys, _ := st.dal.ListChannelClientKeys()
	if len(keys) != 0 {
		t.Fatalf("a refused finish registered %d keys", len(keys))
	}
	// The relay's only path: two honest-looking sessions, one with the victim
	// and one with the station, each fixed before its reveal. Each pending row
	// carries the code of its own session: the relay's row shows the relay's
	// code, not the one the victim's browser shows.
	_, victimKey := newJoinBrowserKey(t)
	_, relayKey := newJoinBrowserKey(t)
	victim := browserJoin(t, st.srv.URL, joinTestPassword, "", victimKey, relay{})
	attacker := browserJoin(t, st.srv.URL, joinTestPassword, "", relayKey, relay{})
	if victim.stage != "ok" || attacker.stage != "ok" {
		t.Fatal("both joins should reach pending")
	}
	code, body := channelCall(t, ownerBrowser(t, st), "GET", "/api/channel/status", st.ownerToken(t), "")
	if code != 200 {
		t.Fatalf("channel status: %d %s", code, body)
	}
	var status struct {
		Keys []struct {
			KeyID            string `json:"key_id"`
			ConfirmationCode string `json:"confirmation_code"`
		} `json:"pending_browsers"`
	}
	if err := json.Unmarshal([]byte(body), &status); err != nil {
		t.Fatal(err)
	}
	listed := map[string]string{}
	for _, k := range status.Keys {
		if k.ConfirmationCode != "" {
			listed[k.KeyID] = k.ConfirmationCode
		}
	}
	want := map[string]string{victim.reply.KeyID: victim.localCode, attacker.reply.KeyID: attacker.localCode}
	if !maps.Equal(listed, want) {
		t.Fatalf("pending codes on the list: want %v, got %v", want, listed)
	}
}

func TestApproveNeedsTheCodeTheOwnerSaw(t *testing.T) {
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	browser := ownerBrowser(t, st)
	_, a := newJoinBrowserKey(t)
	_, b := newJoinBrowserKey(t)
	ra := browserJoin(t, st.srv.URL, joinTestPassword, "", a, relay{})
	rb := browserJoin(t, st.srv.URL, joinTestPassword, "", b, relay{})
	if ra.stage != "ok" || rb.stage != "ok" {
		t.Fatal("both joins should reach pending")
	}
	owner := st.ownerToken(t)
	if ra.localCode != rb.localCode {
		if code, body := approveViaChannel(t, browser, ra.reply.KeyID, owner, rb.localCode); code != 409 {
			t.Fatalf("approve with another row's code: want 409, got %d %s", code, body)
		}
	}
	if code, body := approveViaChannel(t, browser, ra.reply.KeyID, owner, ""); code != 409 {
		t.Fatalf("approve with an empty code: want 409, got %d %s", code, body)
	}
	lastDigitOff := ra.localCode[:5] + string('0'+(ra.localCode[5]-'0'+1)%10)
	if code, body := approveViaChannel(t, browser, ra.reply.KeyID, owner, lastDigitOff); code != 409 {
		t.Fatalf("approve with a code off in its last digit (%s for %s): want 409, got %d %s", lastDigitOff, ra.localCode, code, body)
	}
	if k, _ := st.dal.GetChannelClientKey(ra.reply.KeyID); k.Status != channelKeyStatusPending {
		t.Fatalf("refused approve changed the key to %s", k.Status)
	}
	if code, body := approveViaChannel(t, browser, ra.reply.KeyID, owner, ra.localCode); code != 200 {
		t.Fatalf("approve with the shown code: %d %s", code, body)
	}
}

func TestApproveIsOwnerOnlyAndChannelOnly(t *testing.T) {
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	browser := ownerBrowser(t, st)
	_, spki := newJoinBrowserKey(t)
	r := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{})
	if r.stage != "ok" {
		t.Fatal(r.body)
	}
	path := "/api/channel/keys/" + r.reply.KeyID + "/approve"
	if code, body := st.call(t, "POST", path, st.ownerToken(t)); code != 409 {
		t.Errorf("direct approve: want 409, got %d %s", code, body)
	}
	admin := apiTestPrincipalToken(t, st.api, st.dal, principalAdminAgent, "a-join-admin")
	if code, body := approveViaChannel(t, browser, r.reply.KeyID, admin, r.localCode); code != 403 {
		t.Errorf("admin agent approve through the channel: want 403, got %d %s", code, body)
	}
	if k, _ := st.dal.GetChannelClientKey(r.reply.KeyID); k.Status != channelKeyStatusPending {
		t.Fatalf("still pending after refused approvals, got %s", k.Status)
	}
	if code, body := approveViaChannel(t, browser, r.reply.KeyID, st.ownerToken(t), r.localCode); code != 200 {
		t.Errorf("owner through the channel: want 200, got %d %s", code, body)
	}
}

func TestPendingBrowsersExpireAndAreCapped(t *testing.T) {
	st := passwordJoinStack(t)
	loginForRecord(t, st)
	browser := ownerBrowser(t, st)
	var keys []joinResult
	for i := 0; i < channelJoinMaxWaiting; i++ {
		_, spki := newJoinBrowserKey(t)
		r := browserJoin(t, st.srv.URL, joinTestPassword, "", spki, relay{})
		if r.stage != "ok" {
			t.Fatalf("join %d: %s %d %s", i, r.stage, r.status, r.body)
		}
		keys = append(keys, r)
	}
	_, extra := newJoinBrowserKey(t)
	r := browserJoin(t, st.srv.URL, joinTestPassword, "", extra, relay{})
	if r.status != 409 || !strings.Contains(r.body, channelJoinTooManyMsg) {
		t.Fatalf("join past the cap: want 409 %q, got %s %d %s", channelJoinTooManyMsg, r.stage, r.status, r.body)
	}
	// The first one ages past the approval window: it leaves the list with its
	// code, cannot be approved, and frees a place.
	old := nowSecs() - channelJoinApproveWindow.Seconds() - 1
	if _, err := st.dal.wdb.Exec(`UPDATE channel_client_key SET created_ts = ? WHERE id = ?`, old, keys[0].reply.KeyID); err != nil {
		t.Fatal(err)
	}
	if code, body := approveViaChannel(t, browser, keys[0].reply.KeyID, st.ownerToken(t), keys[0].localCode); code != 409 || !strings.Contains(body, "older than 15 minutes") {
		t.Fatalf("approve after the window: want 409, got %d %s", code, body)
	}
	if k, _ := st.dal.GetChannelClientKey(keys[0].reply.KeyID); k != nil {
		t.Fatalf("expired pending key still stored: %s", k.Status)
	}
	if st.api.joinCodeFor(keys[0].reply.KeyID) != nil {
		t.Fatal("expired pending key kept its code")
	}
	if r := browserJoin(t, st.srv.URL, joinTestPassword, "", extra, relay{}); r.stage != "ok" {
		t.Fatalf("join after one expired: %s %d %s", r.stage, r.status, r.body)
	}
	// The channel refuses an expired pending key at the handshake and per request.
	g := &channelGateway{api: st.api}
	if _, err := st.dal.wdb.Exec(`UPDATE channel_client_key SET created_ts = ? WHERE id = ?`, old, keys[2].reply.KeyID); err != nil {
		t.Fatal(err)
	}
	if _, err := g.usableKey(keys[2].browserKey, true); err == nil {
		t.Fatal("an expired pending key may still open the channel")
	}
	// Listing drops expired rows too.
	if _, err := st.dal.wdb.Exec(`UPDATE channel_client_key SET created_ts = ? WHERE id = ?`, old, keys[1].reply.KeyID); err != nil {
		t.Fatal(err)
	}
	status, err := st.api.channelStatus(true)
	if err != nil {
		t.Fatal(err)
	}
	for _, k := range status.PendingBrowsers {
		if k.KeyID == keys[1].reply.KeyID {
			t.Fatal("an expired pending browser is still listed")
		}
	}
}

func TestPendingKeyRouteCheckRefusesAnEscapedPath(t *testing.T) {
	for target, want := range map[string]bool{
		"/api/channel/join/status":     true,
		"/api/channel/join%2Fstatus":   false,
		"/api/channel/join/%73tatus":   false,
		"/api/channel/join/status?x=1": true,
	} {
		r, _ := http.NewRequest("GET", "http://station"+target, nil)
		if got := pendingKeyMayReach(r); got != want {
			t.Errorf("%s: pendingKeyMayReach %v, want %v", target, got, want)
		}
	}
}

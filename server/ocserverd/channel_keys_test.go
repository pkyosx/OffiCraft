package main

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

const channelKeyPath = "/api/machines/channel-key"

const channelKeyConflictBody = `{"error":{"code":"conflict","message":"this machine already has a different channel key registered, or a channel key of this machine was removed; the attempt is recorded and the machine is marked"}}`

func newTestChannelKey(t *testing.T) string {
	t.Helper()
	return newTestECDSAKey(t, elliptic.P256())
}

func newTestECDSAKey(t *testing.T, curve elliptic.Curve) string {
	t.Helper()
	k, err := ecdsa.GenerateKey(curve, rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return encodeTestPublicKey(t, &k.PublicKey)
}

func encodeTestPublicKey(t *testing.T, pub any) string {
	t.Helper()
	spki, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(spki)
}

// The public half of the P-256 identity whose private scalar is 32 bytes of
// 0x11, computed with openssl outside this code:
// asn1parse -genconf (ECPrivateKey, priv 11…11) | openssl pkey -pubout -outform DER | base64
const testChannelServerPublicKey = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEAhfmF/C2RDkoJ4+WmZ5pojpPLBUr321s32bluAKC1O0ZSn3ry5dxLS3aPKhaqHZaVvRfx1hZllLyiXxlMG5XlA=="

// channelStack is revokeStack plus a loaded server identity.
func channelStack(t *testing.T) *apiServer {
	t.Helper()
	_, _, api := revokeStack(t)
	// Built here rather than committed as PEM: the secret scan flags any PEM
	// private key, and a low-entropy scalar shows this is not a real one.
	key, err := ecdsa.ParseRawPrivateKey(elliptic.P256(), bytes.Repeat([]byte{0x11}, 32))
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), channelIdentityFileName)
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), 0o600); err != nil {
		t.Fatal(err)
	}
	id, err := loadOrCreateChannelIdentity(path, func() (bool, error) { return false, nil })
	if err != nil {
		t.Fatalf("identity: %v", err)
	}
	api.channelID = id
	return api
}

func putTestWarden(t *testing.T, api *apiServer, id string) string {
	t.Helper()
	putTestMember(t, api, Member{
		ID: id, Name: id, Kind: KindWarden, Effort: "medium",
		DesiredState: DesiredStateOffline, RosterStatus: RosterStatusActive,
	})
	tok, err := api.mintWardenToken(Member{ID: id, Kind: KindWarden})
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

// registerChannelKey goes through the full wired handler chain in memory.
func registerChannelKey(t *testing.T, api *apiServer, token, body string) (int, string) {
	t.Helper()
	req := httptest.NewRequest("POST", channelKeyPath, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	api.loopback.ServeHTTP(rec, req)
	return rec.Code, strings.TrimSpace(rec.Body.String())
}

// ownerChannelStatus is GET /api/channel/status as the Owner, through the
// wired handler chain in memory.
func ownerChannelStatus(t *testing.T, api *apiServer) (int, string) {
	t.Helper()
	owner, err := mintJWT(wireOwnerID, "owner", 3600, api.keys.signingSecret(), time.Now().Unix(), "")
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("GET", "/api/channel/status", nil)
	req.Header.Set("Authorization", "Bearer "+owner)
	rec := httptest.NewRecorder()
	api.loopback.ServeHTTP(rec, req)
	return rec.Code, strings.TrimSpace(rec.Body.String())
}

func decodeChannelKeyResult(t *testing.T, body string) channelKeyRegisterResultDTO {
	t.Helper()
	var out channelKeyRegisterResultDTO
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		t.Fatalf("decode %s: %v", body, err)
	}
	return out
}

func TestMachineChannelKeyRegistration(t *testing.T) {
	t.Run("first key wins, the same key again is idempotent, a different key is refused and marked", func(t *testing.T) {
		api := channelStack(t)
		tok := putTestWarden(t, api, "m-box")
		keyA, keyB := newTestChannelKey(t), newTestChannelKey(t)

		code, body := registerChannelKey(t, api, tok, `{"public_key":"`+keyA+`","label":"box laptop"}`)
		if code != http.StatusOK {
			t.Fatalf("first registration: want 200, got %d %s", code, body)
		}
		first := decodeChannelKeyResult(t, body)
		if !strings.HasPrefix(first.KeyID, "ck-") || len(first.KeyID) != len("ck-")+12 {
			t.Errorf("key_id = %q, want ck- followed by 12 hex characters", first.KeyID)
		}
		want := channelKeyRegisterResultDTO{
			KeyID:           first.KeyID,
			MachineID:       "m-box",
			ServerPublicKey: testChannelServerPublicKey,
			Status:          "active",
		}
		if first != want {
			t.Errorf("first registration = %+v, want %+v", first, want)
		}
		if k, _ := api.dal.GetChannelClientKey(first.KeyID); k == nil || k.Label != "box laptop" || k.Kind != "machine" {
			t.Errorf("stored row = %+v, want label %q kind machine", k, "box laptop")
		}

		code, body = registerChannelKey(t, api, tok, `{"public_key":"`+keyA+`"}`)
		if code != http.StatusOK {
			t.Fatalf("same key again: want 200, got %d %s", code, body)
		}
		if again := decodeChannelKeyResult(t, body); again != want {
			t.Errorf("same key again = %+v, want the first registration %+v", again, want)
		}
		if c, _ := api.dal.GetChannelKeyConflict("m-box"); c != nil {
			t.Errorf("re-presenting the registered key must not mark a conflict, got %+v", c)
		}

		for attempt := 1; attempt <= 2; attempt++ {
			code, body = registerChannelKey(t, api, tok, `{"public_key":"`+keyB+`"}`)
			if code != http.StatusConflict || body != channelKeyConflictBody {
				t.Fatalf("second key, attempt %d: want 409 %s, got %d %s", attempt, channelKeyConflictBody, code, body)
			}
			c, err := api.dal.GetChannelKeyConflict("m-box")
			if err != nil || c == nil || c.Attempts != attempt {
				t.Fatalf("conflict mark after attempt %d: got %+v (err %v), want attempts %d", attempt, c, err, attempt)
			}
		}
		if live, _ := api.dal.LiveMachineChannelKey("m-box"); live == nil || live.ID != first.KeyID {
			t.Errorf("the first key must still hold the machine, got %+v", live)
		}
	})

	t.Run("a key already held by another machine is a conflict for the caller", func(t *testing.T) {
		api := channelStack(t)
		tokBox := putTestWarden(t, api, "m-box")
		tokTwo := putTestWarden(t, api, "m-two")
		// Scalar 22…22, built as in channelStack; the fingerprint below is sha256 of its SPKI DER, via openssl.
		priv, err := ecdsa.ParseRawPrivateKey(elliptic.P256(), bytes.Repeat([]byte{0x22}, 32))
		if err != nil {
			t.Fatal(err)
		}
		key := encodeTestPublicKey(t, &priv.PublicKey)
		if code, body := registerChannelKey(t, api, tokBox, `{"public_key":"`+key+`"}`); code != http.StatusOK {
			t.Fatalf("m-box registration: want 200, got %d %s", code, body)
		}
		logs := apiCaptureStandardLog(t)
		if code, body := registerChannelKey(t, api, tokTwo, `{"public_key":"`+key+`"}`); code != http.StatusConflict || body != channelKeyConflictBody {
			t.Fatalf("m-two presenting m-box's key: want 409 %s, got %d %s", channelKeyConflictBody, code, body)
		}
		// The response never names the holder; this log line is the only place an operator can see it.
		var channelLines []string
		for _, line := range strings.SplitAfter(logs.String(), "\n") {
			if strings.HasPrefix(line, "[channel] ") {
				channelLines = append(channelLines, line)
			}
		}
		wantLog := "[channel] REFUSED key registration for machine m-two: key bfcba2b742a807bb… is already registered to machine m-box. " +
			"Machine marked: one key presented for two identities.\n"
		if got := strings.Join(channelLines, ""); got != wantLog {
			t.Errorf("channel log = %q, want %q", got, wantLog)
		}
		if c, _ := api.dal.GetChannelKeyConflict("m-two"); c == nil || c.Attempts != 1 {
			t.Errorf("m-two conflict mark = %+v, want attempts 1", c)
		}
		if live, _ := api.dal.LiveMachineChannelKey("m-two"); live != nil {
			t.Errorf("m-two must hold no key, got %+v", live)
		}
	})

	t.Run("after the Owner removed its key, the machine's credential registers neither that key nor a new one; a machine that never had a key still joins", func(t *testing.T) {
		api := channelStack(t)
		tok := putTestWarden(t, api, "m-box")
		keyA := encodeTestPublicKey(t, testP256Key(t, 0x35).Public())
		code, body := registerChannelKey(t, api, tok, `{"public_key":"`+keyA+`"}`)
		if code != http.StatusOK {
			t.Fatalf("first registration: want 200, got %d %s", code, body)
		}
		first := decodeChannelKeyResult(t, body)
		removeTestChannelKey(t, api, first.KeyID)
		removed := `{"enforce":false,"server_fingerprint":"` + testServerFingerprint + `","keys":[` +
			`{"created_ts":0,"fingerprint":"` + testMachineFingerprint35 + `","key_id":"` + first.KeyID + `","kind":"machine","label":"","last_seen_ts":null,"machine_id":"m-box","status":"revoked"}` +
			`],"machines":[{"machine_id":"m-box","state":"key_removed"},{"machine_id":"m-server-self","state":"not_joined"}],"legacy_member_ids":[]}`
		if code, body := ownerChannelStatus(t, api); code != http.StatusOK || statusWithoutTimes(t, body) != removed {
			t.Errorf("channel status after the removal: want 200 %s, got %d %s", removed, code, body)
		}

		code, body = registerChannelKey(t, api, tok, `{"public_key":"`+keyA+`"}`)
		if code != http.StatusConflict || body != channelKeyConflictBody {
			t.Fatalf("removed key presented again: want 409 %s, got %d %s", channelKeyConflictBody, code, body)
		}
		code, body = registerChannelKey(t, api, tok, `{"public_key":"`+encodeTestPublicKey(t, testP256Key(t, 0x36).Public())+`"}`)
		if code != http.StatusConflict || body != channelKeyConflictBody {
			t.Fatalf("new key after removal: want 409 %s, got %d %s", channelKeyConflictBody, code, body)
		}

		newTok := putTestWarden(t, api, "m-new")
		code, body = registerChannelKey(t, api, newTok, `{"public_key":"`+encodeTestPublicKey(t, testP256Key(t, 0x37).Public())+`"}`)
		if code != http.StatusOK {
			t.Fatalf("a machine that never had a key, after another machine's key was removed: want 200, got %d %s", code, body)
		}
		joined := decodeChannelKeyResult(t, body)
		if want := (channelKeyRegisterResultDTO{KeyID: joined.KeyID, MachineID: "m-new", ServerPublicKey: testChannelServerPublicKey, Status: "active"}); joined != want {
			t.Errorf("m-new registration = %+v, want %+v", joined, want)
		}

		want := `{"enforce":false,"server_fingerprint":"` + testServerFingerprint + `","keys":[` +
			`{"created_ts":0,"fingerprint":"` + testMachineFingerprint35 + `","key_id":"` + first.KeyID + `","kind":"machine","label":"","last_seen_ts":null,"machine_id":"m-box","status":"revoked"},` +
			`{"created_ts":0,"fingerprint":"` + testMachineFingerprint37 + `","key_id":"` + joined.KeyID + `","kind":"machine","label":"","last_seen_ts":null,"machine_id":"m-new","status":"active"}` +
			`],"machines":[{"machine_id":"m-box","state":"conflict"},{"machine_id":"m-new","state":"joined"},{"machine_id":"m-server-self","state":"not_joined"}],"legacy_member_ids":[]}`
		if code, body := ownerChannelStatus(t, api); code != http.StatusOK || statusWithoutTimes(t, body) != want {
			t.Errorf("channel status: want 200 %s, got %d %s", want, code, body)
		}
	})

	t.Run("refuses non-machine callers, bad keys, and answers 503 without an identity", func(t *testing.T) {
		api := channelStack(t)
		tok := putTestWarden(t, api, "m-box")
		putTestMember(t, api, Member{
			ID: "m-worker", Name: "worker", Kind: KindStaff, Effort: "medium",
			DesiredState: DesiredStateOffline, RosterStatus: RosterStatusActive,
		})
		agentTok, err := api.mintAgentToken("m-worker", "m-box", 3600)
		if err != nil {
			t.Fatal(err)
		}
		key := newTestChannelKey(t)
		rsaKey, err := rsa.GenerateKey(rand.Reader, 2048)
		if err != nil {
			t.Fatal(err)
		}
		const wrongTypeBody = `{"error":{"code":"validation_error","message":"public_key must be an Ed25519 key or an ECDSA key on P-256, P-384 or P-521"}}`

		cases := []struct {
			name, token, body, want string
			code                    int
		}{
			{"member credential", agentTok, `{"public_key":"` + key + `"}`,
				`{"error":{"code":"forbidden","message":"only a machine (warden) credential can register a machine channel key"}}`, 403},
			{"not base64 of a key", tok, `{"public_key":"bm90LWEta2V5"}`,
				`{"error":{"code":"validation_error","message":"public_key is not a DER SubjectPublicKeyInfo"}}`, 422},
			{"not base64", tok, `{"public_key":"%%%"}`,
				`{"error":{"code":"validation_error","message":"public_key is not valid base64 (standard alphabet)"}}`, 422},
			{"ECDSA P-224, which TLS 1.3 cannot sign with", tok, `{"public_key":"` + newTestECDSAKey(t, elliptic.P224()) + `"}`,
				wrongTypeBody, 422},
			{"RSA", tok, `{"public_key":"` + encodeTestPublicKey(t, &rsaKey.PublicKey) + `"}`,
				wrongTypeBody, 422},
			{"public_key over 1024 characters", tok, `{"public_key":"` + strings.Repeat("A", 1028) + `"}`,
				`{"error":{"code":"validation_error","message":"public_key must be base64 of a DER SubjectPublicKeyInfo"}}`, 422},
			{"no credential", "", `{"public_key":"` + key + `"}`,
				`{"error":{"code":"unauthorized","message":"missing credentials"}}`, 401},
			{"missing public_key", tok, `{}`,
				`{"error":{"code":"validation_error","message":"field required: public_key"}}`, 422},
		}
		for _, c := range cases {
			if code, body := registerChannelKey(t, api, c.token, c.body); code != c.code || body != c.want {
				t.Errorf("%s: want %d %s, got %d %s", c.name, c.code, c.want, code, body)
			}
		}
		if n, _ := api.dal.CountChannelClientKeys(); n != 0 {
			t.Errorf("refused calls registered %d key(s)", n)
		}

		api.channelID = nil
		want503 := `{"error":{"code":"service_unavailable","message":"the encrypted channel is not available on this server (identity key not loaded)"}}`
		if code, body := registerChannelKey(t, api, tok, `{"public_key":"`+key+`"}`); code != http.StatusServiceUnavailable || body != want503 {
			t.Errorf("no identity loaded: want 503 %s, got %d %s", want503, code, body)
		}
		if n, _ := api.dal.CountChannelClientKeys(); n != 0 {
			t.Errorf("a 503 registered %d key(s)", n)
		}

	})

	t.Run("a storage failure while identifying the caller is a 500, not a refusal", func(t *testing.T) {
		api := channelStack(t)
		tok := putTestWarden(t, api, "m-box")
		if err := api.dal.rdb.Close(); err != nil {
			t.Fatal(err)
		}
		want := `{"error":{"code":"internal_error","message":"internal error: sql: database is closed"}}`
		if code, body := registerChannelKey(t, api, tok, `{"public_key":"`+newTestChannelKey(t)+`"}`); code != http.StatusInternalServerError || body != want {
			t.Errorf("want 500 %s, got %d %s", want, code, body)
		}
	})

	t.Run("accepts Ed25519 and ECDSA on P-256, P-384 and P-521", func(t *testing.T) {
		api := channelStack(t)
		edPub, _, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		keys := map[string]string{
			"m-ed25519": encodeTestPublicKey(t, edPub),
			"m-p256":    newTestECDSAKey(t, elliptic.P256()),
			"m-p384":    newTestECDSAKey(t, elliptic.P384()),
			"m-p521":    newTestECDSAKey(t, elliptic.P521()),
		}
		keyIDShape := regexp.MustCompile(`^ck-[0-9a-f]{12}$`)
		for machine, key := range keys {
			tok := putTestWarden(t, api, machine)
			code, body := registerChannelKey(t, api, tok, `{"public_key":"`+key+`"}`)
			if code != http.StatusOK {
				t.Errorf("%s: want 200, got %d %s", machine, code, body)
				continue
			}
			keyID := decodeChannelKeyResult(t, body).KeyID
			if !keyIDShape.MatchString(keyID) {
				t.Errorf("%s: key_id = %q, want ck- followed by 12 hex characters", machine, keyID)
			}
			want := `{"key_id":"` + keyID + `","machine_id":"` + machine + `","server_public_key":"` + testChannelServerPublicKey + `","status":"active"}`
			if body != want {
				t.Errorf("%s: body = %s, want %s", machine, body, want)
			}
			k, err := api.dal.GetChannelClientKey(keyID)
			if err != nil || k == nil || k.Kind != "machine" || k.MachineID != machine || k.Status != "active" ||
				base64.StdEncoding.EncodeToString(k.PublicKey) != key {
				t.Errorf("%s: stored row = %+v (err %v), want kind machine, machine_id %s, status active and the presented key", machine, k, err, machine)
			}
		}
	})

	t.Run("a label over 128 characters is stored as its first 128 and an ellipsis", func(t *testing.T) {
		api := channelStack(t)
		tok := putTestWarden(t, api, "m-box")
		code, body := registerChannelKey(t, api, tok, `{"public_key":"`+newTestChannelKey(t)+`","label":"`+strings.Repeat("é", 130)+`"}`)
		if code != http.StatusOK {
			t.Fatalf("want 200, got %d %s", code, body)
		}
		k, err := api.dal.GetChannelClientKey(decodeChannelKeyResult(t, body).KeyID)
		if err != nil || k == nil {
			t.Fatalf("stored row: %+v %v", k, err)
		}
		if want := strings.Repeat("é", 128) + "…"; k.Label != want {
			t.Errorf("stored label = %q, want %q", k.Label, want)
		}
	})

	t.Run("concurrent registrations for one machine: one different key wins, the same key is idempotent", func(t *testing.T) {
		const n = 8
		api := channelStack(t)
		race := func(tok string, bodyFor func(i int) string) (codes map[int]int, keyIDs map[string]bool) {
			codes, keyIDs = map[int]int{}, map[string]bool{}
			var mu sync.Mutex
			var wg sync.WaitGroup
			for i := 0; i < n; i++ {
				wg.Add(1)
				go func(i int) {
					defer wg.Done()
					code, body := registerChannelKey(t, api, tok, bodyFor(i))
					mu.Lock()
					defer mu.Unlock()
					codes[code]++
					if code == http.StatusOK {
						keyIDs[decodeChannelKeyResult(t, body).KeyID] = true
					} else if body != channelKeyConflictBody {
						t.Errorf("refusal body = %d %s, want 409 %s", code, body, channelKeyConflictBody)
					}
				}(i)
			}
			wg.Wait()
			return codes, keyIDs
		}

		different := make([]string, n)
		for i := range different {
			different[i] = newTestChannelKey(t)
		}
		codes, ids := race(putTestWarden(t, api, "m-box"), func(i int) string { return `{"public_key":"` + different[i] + `"}` })
		if codes[http.StatusOK] != 1 || codes[http.StatusConflict] != n-1 || len(ids) != 1 {
			t.Errorf("different keys: status counts %v, key ids %v; want one 200 and %d 409", codes, ids, n-1)
		}
		if c, _ := api.dal.GetChannelKeyConflict("m-box"); c == nil || c.Attempts != n-1 {
			t.Errorf("conflict mark = %+v, want attempts %d", c, n-1)
		}

		same := newTestChannelKey(t)
		codes, ids = race(putTestWarden(t, api, "m-two"), func(int) string { return `{"public_key":"` + same + `"}` })
		if codes[http.StatusOK] != n || len(ids) != 1 {
			t.Errorf("same key: status counts %v, key ids %v; want %d 200 with one key id", codes, ids, n)
		}
		if c, _ := api.dal.GetChannelKeyConflict("m-two"); c != nil {
			t.Errorf("the same key raced must not mark a conflict, got %+v", c)
		}
	})
}

func TestChannelIdentityFile(t *testing.T) {
	t.Run("serve creates it on a fresh data folder and loads it", func(t *testing.T) {
		w := newServeWorld(t)
		var out strings.Builder
		if rc := cmdServe(w.env, true, true, &out); rc != 1 {
			t.Fatalf("cmdServe returned %d, want the held-port refusal; output:\n%s", rc, out.String())
		}
		st, err := os.Stat(filepath.Join(w.dataDir, "channel-identity.key"))
		if err != nil {
			t.Fatalf("serve did not create channel-identity.key in the data folder: %v\noutput:\n%s", err, out.String())
		}
		if st.Mode().Perm() != 0o600 {
			t.Errorf("mode = %o, want 600", st.Mode().Perm())
		}
		if strings.Contains(out.String(), "encrypted channel disabled") {
			t.Errorf("serve reported the channel disabled on a fresh data folder:\n%s", out.String())
		}
	})

	t.Run("serve keeps a damaged file, disables the channel and says what to do", func(t *testing.T) {
		w := newServeWorld(t)
		path := filepath.Join(w.dataDir, "channel-identity.key")
		if err := os.MkdirAll(w.dataDir, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("not a key\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		var out strings.Builder
		if rc := cmdServe(w.env, true, true, &out); rc != 1 {
			t.Fatalf("cmdServe returned %d, want the held-port refusal; output:\n%s", rc, out.String())
		}
		var channelLines []string
		for _, line := range strings.SplitAfter(out.String(), "\n") {
			if strings.HasPrefix(line, "[ocserverd] ERROR: encrypted channel") || strings.HasPrefix(line, "[ocserverd] ERROR: password join") {
				channelLines = append(channelLines, line)
			}
		}
		want := "[ocserverd] ERROR: encrypted channel disabled: " + path + " could not be read " +
			"(channel identity key: not a PEM PRIVATE KEY). The station does not replace it by itself. " +
			"Put the original file back into " + w.dataDir + " and restart the server; without a copy, make a new key as described " +
			"under \"The server log says the encrypted channel is disabled\" in Troubleshooting and FAQ of the user guide (docs/guide/troubleshooting.md)\n"
		if got := strings.Join(channelLines, ""); got != want {
			t.Errorf("serve output about the channel:\nwant %q\n got %q", want, got)
		}
		if raw, err := os.ReadFile(path); err != nil || string(raw) != "not a key\n" {
			t.Errorf("the damaged file afterwards: %q %v, want it left as it was", raw, err)
		}
	})

	t.Run("created owner-only beside the database and stable across restarts", func(t *testing.T) {
		api := channelStack(t)
		dbPath := filepath.Join(t.TempDir(), "officraft.db")
		a, err := loadStationChannelIdentity(dbPath, api.dal)
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(filepath.Dir(dbPath), "channel-identity.key")
		st, err := os.Stat(path)
		if err != nil {
			t.Fatalf("identity file not created beside the database: %v", err)
		}
		if st.Mode().Perm() != 0o600 {
			t.Errorf("mode = %o, want 600", st.Mode().Perm())
		}
		b, err := loadStationChannelIdentity(dbPath, api.dal)
		if err != nil {
			t.Fatal(err)
		}
		if string(a.spki) != string(b.spki) {
			t.Errorf("restart produced a different public key")
		}
	})

	t.Run("never silently reminted while a live client key is registered", func(t *testing.T) {
		api := channelStack(t)
		tok := putTestWarden(t, api, "m-box")
		code, body := registerChannelKey(t, api, tok, `{"public_key":"`+newTestChannelKey(t)+`"}`)
		if code != http.StatusOK {
			t.Fatalf("registration: want 200, got %d %s", code, body)
		}
		dbPath := filepath.Join(t.TempDir(), "officraft.db")
		path := channelIdentityPathFor(dbPath)
		if _, err := loadStationChannelIdentity(dbPath, api.dal); !errors.Is(err, errChannelIdentityMissing) {
			t.Fatalf("missing file with a live key registered: want errChannelIdentityMissing, got %v", err)
		}
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("a refused load must not create the file (stat err %v)", err)
		}

		// Once every key is revoked nothing pins the old identity.
		key := decodeChannelKeyResult(t, body)
		removeTestChannelKey(t, api, key.KeyID)
		if _, err := loadStationChannelIdentity(dbPath, api.dal); err != nil {
			t.Fatalf("all keys revoked: want a fresh identity, got %v", err)
		}
		if _, err := os.Stat(path); err != nil {
			t.Errorf("identity file not created after all keys were revoked: %v", err)
		}
	})

	t.Run("a file readable by others is narrowed to owner-only", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), channelIdentityFileName)
		yes := func() (bool, error) { return true, nil }
		no := func() (bool, error) { return false, nil }
		a, err := loadOrCreateChannelIdentity(path, yes)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(path, 0o644); err != nil {
			t.Fatal(err)
		}
		b, err := loadOrCreateChannelIdentity(path, no)
		if err != nil {
			t.Fatal(err)
		}
		if st, _ := os.Stat(path); st.Mode().Perm() != 0o600 {
			t.Errorf("mode = %o, want 600", st.Mode().Perm())
		}
		if string(a.spki) != string(b.spki) {
			t.Errorf("narrowing the mode changed the key")
		}
	})

	t.Run("a file that is not a key is an error, not a new identity", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), channelIdentityFileName)
		if err := os.WriteFile(path, []byte("not a key"), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := loadOrCreateChannelIdentity(path, func() (bool, error) { return true, nil }); err == nil {
			t.Fatal("garbage identity file: want an error")
		}
		if raw, _ := os.ReadFile(path); string(raw) != "not a key" {
			t.Errorf("garbage identity file was overwritten: %q", raw)
		}
	})
}

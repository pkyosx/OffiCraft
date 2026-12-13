package main

import (
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const channelKeyPath = "/api/machines/channel-key"

const channelKeyConflictBody = `{"error":{"code":"conflict","message":"this machine already has a different channel key registered, or this key was removed; the attempt is recorded and the machine is marked"}}`

func newTestChannelKey(t *testing.T) string {
	t.Helper()
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	spki, err := x509.MarshalPKIXPublicKey(&k.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(spki)
}

// channelStack is revokeStack plus a loaded server identity.
func channelStack(t *testing.T) *apiServer {
	t.Helper()
	_, _, api := revokeStack(t)
	id, err := loadOrCreateChannelIdentity(filepath.Join(t.TempDir(), channelIdentityFileName),
		func() (bool, error) { return true, nil })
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
			ServerPublicKey: base64.StdEncoding.EncodeToString(api.channelID.spki),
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
		key := newTestChannelKey(t)
		if code, body := registerChannelKey(t, api, tokBox, `{"public_key":"`+key+`"}`); code != http.StatusOK {
			t.Fatalf("m-box registration: want 200, got %d %s", code, body)
		}
		if code, body := registerChannelKey(t, api, tokTwo, `{"public_key":"`+key+`"}`); code != http.StatusConflict || body != channelKeyConflictBody {
			t.Fatalf("m-two presenting m-box's key: want 409 %s, got %d %s", channelKeyConflictBody, code, body)
		}
		if c, _ := api.dal.GetChannelKeyConflict("m-two"); c == nil || c.Attempts != 1 {
			t.Errorf("m-two conflict mark = %+v, want attempts 1", c)
		}
		if live, _ := api.dal.LiveMachineChannelKey("m-two"); live != nil {
			t.Errorf("m-two must hold no key, got %+v", live)
		}
	})

	t.Run("a key the Owner removed is refused and not reactivated; a new key may register", func(t *testing.T) {
		api := channelStack(t)
		tok := putTestWarden(t, api, "m-box")
		keyA := newTestChannelKey(t)
		code, body := registerChannelKey(t, api, tok, `{"public_key":"`+keyA+`"}`)
		if code != http.StatusOK {
			t.Fatalf("first registration: want 200, got %d %s", code, body)
		}
		first := decodeChannelKeyResult(t, body)
		// The removal route arrives later; revoke in the store the way it will.
		if ok, err := api.dal.SetChannelClientKeyStatus(first.KeyID, channelKeyStatusRevoked); err != nil || !ok {
			t.Fatalf("revoke: ok=%v err=%v", ok, err)
		}

		code, body = registerChannelKey(t, api, tok, `{"public_key":"`+keyA+`"}`)
		if code != http.StatusConflict || body != channelKeyConflictBody {
			t.Fatalf("removed key presented again: want 409 %s, got %d %s", channelKeyConflictBody, code, body)
		}
		if c, _ := api.dal.GetChannelKeyConflict("m-box"); c == nil || c.Attempts != 1 {
			t.Errorf("conflict mark = %+v, want attempts 1", c)
		}
		if live, _ := api.dal.LiveMachineChannelKey("m-box"); live != nil {
			t.Errorf("the removed key must stay out, got live key %+v", live)
		}
		if k, _ := api.dal.GetChannelClientKey(first.KeyID); k == nil || k.Status != "revoked" {
			t.Errorf("the removed key's status must stay revoked, got %+v", k)
		}

		keyC := newTestChannelKey(t)
		code, body = registerChannelKey(t, api, tok, `{"public_key":"`+keyC+`"}`)
		if code != http.StatusOK {
			t.Fatalf("new key after removal: want 200, got %d %s", code, body)
		}
		third := decodeChannelKeyResult(t, body)
		if c, _ := api.dal.GetChannelKeyConflict("m-box"); c != nil {
			t.Errorf("registering a new key must clear the mark, got %+v", c)
		}
		if live, _ := api.dal.LiveMachineChannelKey("m-box"); live == nil || live.ID != third.KeyID || live.ID == first.KeyID {
			t.Errorf("live key = %+v, want the new key %s", live, third.KeyID)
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
		edPub, _, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		edDER, err := x509.MarshalPKIXPublicKey(edPub)
		if err != nil {
			t.Fatal(err)
		}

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
		}
		for _, c := range cases {
			if code, body := registerChannelKey(t, api, c.token, c.body); code != c.code || body != c.want {
				t.Errorf("%s: want %d %s, got %d %s", c.name, c.code, c.want, code, body)
			}
		}
		if code, body := registerChannelKey(t, api, "", `{"public_key":"`+key+`"}`); code != http.StatusUnauthorized {
			t.Errorf("no credential: want 401, got %d %s", code, body)
		}
		if code, body := registerChannelKey(t, api, tok, `{}`); code != http.StatusUnprocessableEntity {
			t.Errorf("missing public_key: want 422, got %d %s", code, body)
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

		// Ed25519 is one of the key types TLS 1.3 clients can present.
		api = channelStack(t)
		tok = putTestWarden(t, api, "m-box")
		edKey := base64.StdEncoding.EncodeToString(edDER)
		if code, body := registerChannelKey(t, api, tok, `{"public_key":"`+edKey+`"}`); code != http.StatusOK {
			t.Errorf("Ed25519 key: want 200, got %d %s", code, body)
		}
	})
}

func TestChannelIdentityFile(t *testing.T) {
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
		if _, err := api.dal.SetChannelClientKeyStatus(key.KeyID, channelKeyStatusRevoked); err != nil {
			t.Fatal(err)
		}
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

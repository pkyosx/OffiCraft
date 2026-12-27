package main

import (
	"bytes"
	"crypto"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"shared"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	passkeyJoinTestHost   = passkeyTestDomain
	passkeyJoinTestOrigin = passkeyTestDomainOrigin
)

// passkeyJoinStack: enforce mode on, an owner passkey registered at
// passkeyJoinTestOrigin through a browser that joined before, and no OPAQUE
// record. The joined browser comes
// back for reading the station as the Owner.
func passkeyJoinStack(t *testing.T) (enforceStack, *softPasskey, *http.Client) {
	t.Helper()
	st := passwordJoinStack(t)
	browser := ownerBrowser(t, st)
	a := newSoftPasskey(t, "join")
	code, raw := hostCall(t, browser, "POST", "/api/auth/passkeys/register/begin", st.ownerToken(t),
		`{"current_password":"`+joinTestPassword+`"}`)
	var begun struct {
		CeremonyID string         `json:"ceremony_id"`
		Options    map[string]any `json:"options"`
	}
	if err := json.Unmarshal([]byte(raw), &begun); code != http.StatusOK || err != nil {
		t.Fatalf("register/begin: %d %s", code, raw)
	}
	if code, raw := hostCall(t, browser, "POST", "/api/auth/passkeys/register/finish", st.ownerToken(t),
		string(softJSON(t, map[string]any{"ceremony_id": begun.CeremonyID, "credential": a.create(t, begun.Options, passkeyJoinTestOrigin), "name": passkeyTestDeviceName}))); code != http.StatusOK {
		t.Fatalf("register/finish: %d %s", code, raw)
	}
	turnEnforceOn(t, st)
	return st, a, browser
}

// passkeyJoiner is a browser that has not joined: its own key, and a join
// connection (ALPN officraft-join/1) that pins the station's key.
type passkeyJoiner struct {
	key  crypto.Signer
	spki []byte
	c    *http.Client
}

func newPasskeyJoiner(t *testing.T, st enforceStack) passkeyJoiner {
	t.Helper()
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return passkeyJoinerWith(t, st, key)
}

func passkeyJoinerWith(t *testing.T, st enforceStack, key crypto.Signer) passkeyJoiner {
	t.Helper()
	spki, err := x509.MarshalPKIXPublicKey(key.Public())
	if err != nil {
		t.Fatal(err)
	}
	return passkeyJoiner{key: key, spki: spki, c: joinClient(t, st.srv.URL, key, st.api.channelID.spki, shared.ChannelJoinALPN)}
}

// callAt sends one request on c naming host, the way the page's host reaches
// a handler through the channel.
func callAt(t *testing.T, c *http.Client, host, method, path, token, body string) (int, map[string]any) {
	t.Helper()
	req, err := http.NewRequest(method, "https://"+host+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	var out map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatalf("%s %s: %d, body is not a JSON object: %v", method, path, resp.StatusCode, err)
	}
	return resp.StatusCode, out
}

// hostCall is channelCall naming passkeyJoinTestHost, where the passkey is
// registered.
func hostCall(t *testing.T, c *http.Client, method, path, token, body string) (int, string) {
	t.Helper()
	req, err := http.NewRequest(method, "https://"+passkeyJoinTestHost+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.Do(req)
	if err != nil {
		t.Fatalf("%s %s through the channel: %v", method, path, err)
	}
	defer resp.Body.Close()
	var b strings.Builder
	_, _ = io.Copy(&b, resp.Body)
	return resp.StatusCode, b.String()
}

func (j passkeyJoiner) start(t *testing.T) (int, map[string]any) {
	t.Helper()
	return callAt(t, j.c, passkeyJoinTestHost, "POST", "/api/channel/join/passkey/start", "", "")
}

func (j passkeyJoiner) finish(t *testing.T, joinID string, credential json.RawMessage) (int, map[string]any) {
	t.Helper()
	return j.finishAt(t, passkeyJoinTestHost, joinID, credential)
}

func (j passkeyJoiner) finishAt(t *testing.T, host, joinID string, credential json.RawMessage) (int, map[string]any) {
	t.Helper()
	return callAt(t, j.c, host, "POST", "/api/channel/join/passkey/finish", "",
		string(softJSON(t, map[string]any{"join_id": joinID, "credential": credential, "label": "Safari on iOS"})))
}

// begin is a start that must succeed.
func (j passkeyJoiner) begin(t *testing.T) (string, map[string]any) {
	t.Helper()
	code, data := j.start(t)
	if code != http.StatusOK {
		t.Fatalf("passkey join start: want 200, got %d %v", code, data)
	}
	id, _ := data["join_id"].(string)
	options, _ := data["options"].(map[string]any)
	return id, options
}

// join is the whole join with authenticator a.
func (j passkeyJoiner) join(t *testing.T, a *softPasskey) (int, map[string]any) {
	t.Helper()
	id, options := j.begin(t)
	return j.finish(t, id, a.get(t, options, passkeyJoinTestOrigin))
}

// joinLabelled is join with the browser reporting label as its name.
func (j passkeyJoiner) joinLabelled(t *testing.T, a *softPasskey, label string) (int, map[string]any) {
	t.Helper()
	id, options := j.begin(t)
	return callAt(t, j.c, passkeyJoinTestHost, "POST", "/api/channel/join/passkey/finish", "",
		string(softJSON(t, map[string]any{"join_id": id, "credential": a.get(t, options, passkeyJoinTestOrigin), "label": label})))
}

func passkeyJoinWantRefused(t *testing.T, code int, data map[string]any) {
	t.Helper()
	if code != http.StatusUnauthorized {
		t.Fatalf("want 401, got %d %v", code, data)
	}
	apiWantError(t, data, "unauthorized", "passkey join failed")
}

func passkeyJoinWantNoKey(t *testing.T, st enforceStack, spki []byte) {
	t.Helper()
	if k, err := st.dal.GetChannelClientKeyByPublicKey(spki); err != nil || k != nil {
		t.Fatalf("a refused passkey join stored its key: %+v %v", k, err)
	}
}

var channelKeyIDShape = regexp.MustCompile(`^ck-[0-9a-f]{12}$`)

func TestPasskeyJoinChallenge(t *testing.T) {
	type vectors struct {
		Note        string `json:"_note"`
		Nonce       []byte `json:"nonce"`
		ServerSPKI  []byte `json:"server_spki"`
		BrowserSPKI []byte `json:"browser_spki"`
		Challenge   []byte `json:"challenge"`
	}
	path := filepath.Join(joinVectorsDir, "passkey_join.json")
	if writeJoinVectors {
		nonce := make([]byte, 32)
		for i := range nonce {
			nonce[i] = byte(i)
		}
		browser, err := x509.MarshalPKIXPublicKey(testEd25519Key(0x41).Public())
		if err != nil {
			t.Fatal(err)
		}
		server := testChannelServerSPKI(t)
		out, _ := json.MarshalIndent(vectors{
			Note: "Passkey-join challenge vectors, shared by both halves. Written by server/ocserverd: " +
				"OC_WRITE_JOIN_VECTORS=1 go test -run TestPasskeyJoinChallenge . ; checked by TestPasskeyJoinChallenge there " +
				"and by TestPasskeyJoinChallenge in frontend/channelwasm/joinproto.",
			Nonce: nonce, ServerSPKI: server, BrowserSPKI: browser, Challenge: passkeyJoinChallenge(nonce, server, browser),
		}, "", "  ")
		if err := os.WriteFile(path, append(out, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	var v vectors
	readJoinVectors(t, "passkey_join.json", &v)
	if got := passkeyJoinChallenge(v.Nonce, v.ServerSPKI, v.BrowserSPKI); !bytes.Equal(got, v.Challenge) {
		t.Fatalf("challenge %x, want testdata/passkey_join.json's %x", got, v.Challenge)
	}
	if want := "7IHyn3VsUO_oAFkqlrkyXoba2zjWpBq_DYWGA5I19lc"; base64.RawURLEncoding.EncodeToString(v.Challenge) != want {
		t.Fatalf("testdata/passkey_join.json's challenge %s, want %s", base64.RawURLEncoding.EncodeToString(v.Challenge), want)
	}
}

func TestHandleChannelPasskeyJoinStartApiChannelJoinPasskeyStartPost(t *testing.T) {
	t.Run("a join connection answers request options whose challenge binds its handshake key and the server key", func(t *testing.T) {
		st, _, _ := passkeyJoinStack(t)
		j := newPasskeyJoiner(t, st)

		code, data := j.start(t)
		if code != http.StatusOK {
			t.Fatalf("want 200, got %d %v", code, data)
		}
		apiWantBody(t, data, map[string]any{
			"join_id":           apiAnyString,
			"expires_in":        300,
			"nonce":             apiAnyString,
			"server_public_key": base64.StdEncoding.EncodeToString(st.api.channelID.spki),
			"options": map[string]any{
				"challenge":        apiAnyString,
				"timeout":          300000,
				"rpId":             "office.example.com",
				"userVerification": "required",
			},
		})
		nonce, err := base64.StdEncoding.DecodeString(data["nonce"].(string))
		if err != nil || len(nonce) != 32 {
			t.Fatalf("nonce: want base64 of 32 bytes, got %q", data["nonce"])
		}
		want := base64.RawURLEncoding.EncodeToString(passkeyJoinChallenge(nonce, st.api.channelID.spki, j.spki))
		if got := data["options"].(map[string]any)["challenge"]; got != want {
			t.Fatalf("challenge %v, want %s", got, want)
		}
	})

	t.Run("a direct request answers 409, and 403 channel_required under enforce", func(t *testing.T) {
		st, _, _ := passkeyJoinStack(t)
		if code, body := postDirect(t, st, "/api/channel/join/passkey/start", "", ""); code != http.StatusForbidden || body != channelRequiredBody {
			t.Fatalf("direct under enforce: want 403 %s, got %d %s", channelRequiredBody, code, body)
		}
		setEnforceSwitch(t, st, false)
		if code, body := postDirect(t, st, "/api/channel/join/passkey/start", "", ""); code != http.StatusConflict || body != conflictBody(channelPasskeyJoinDirectMsg) {
			t.Fatalf("direct, enforce off: want 409 %s, got %d %s", conflictBody(channelPasskeyJoinDirectMsg), code, body)
		}
	})

	t.Run("an ordinary channel connection answers 409", func(t *testing.T) {
		_, _, browser := passkeyJoinStack(t)
		code, data := callAt(t, browser, passkeyJoinTestHost, "POST", "/api/channel/join/passkey/start", "", "")
		if code != http.StatusConflict {
			t.Fatalf("want 409, got %d %v", code, data)
		}
		apiWantError(t, data, "conflict", "a passkey join is only accepted inside a join connection of the encrypted channel")
	})

	t.Run("enforce mode off answers 409", func(t *testing.T) {
		st, _, _ := passkeyJoinStack(t)
		setEnforceSwitch(t, st, false)

		code, data := newPasskeyJoiner(t, st).start(t)
		if code != http.StatusConflict {
			t.Fatalf("want 409, got %d %v", code, data)
		}
		apiWantError(t, data, "conflict", "enforce mode is off on this station: sign in instead (the browser joins the encrypted channel after the sign-in)")
	})

	t.Run("an IP-address host answers 400 naming localhost", func(t *testing.T) {
		st, _, _ := passkeyJoinStack(t)
		j := newPasskeyJoiner(t, st)

		code, data := callAt(t, j.c, "127.0.0.1:8787", "POST", "/api/channel/join/passkey/start", "", "")
		if code != http.StatusBadRequest {
			t.Fatalf("want 400, got %d %v", code, data)
		}
		apiWantError(t, data, "validation_error", "passkeys cannot be used on an IP address; open this site at http://localhost:8787 instead")
	})

	t.Run("a handshake key that cannot be a browser key answers 422", func(t *testing.T) {
		st, _, _ := passkeyJoinStack(t)
		rk, err := rsa.GenerateKey(rand.Reader, 2048)
		if err != nil {
			t.Fatal(err)
		}

		code, data := passkeyJoinerWith(t, st, rk).start(t)
		if code != http.StatusUnprocessableEntity {
			t.Fatalf("want 422, got %d %v", code, data)
		}
		apiWantError(t, data, "validation_error", channelKeyTypeMsg)
	})

	t.Run("a server with no signing secret answers 401 naming the configuration", func(t *testing.T) {
		st, _, _ := passkeyJoinStack(t)
		st.api.keys = newKeyring(nil, "")

		code, data := newPasskeyJoiner(t, st).start(t)
		if code != http.StatusUnauthorized {
			t.Fatalf("want 401, got %d %v", code, data)
		}
		apiWantError(t, data, "unauthorized", "auth not configured")
	})

	t.Run("the 33rd join in flight drops the oldest join and no sign-in", func(t *testing.T) {
		st, a, browser := passkeyJoinStack(t)
		code, raw := hostCall(t, browser, "POST", "/api/auth/passkey-login/begin", "", "")
		var login struct {
			CeremonyID string         `json:"ceremony_id"`
			Options    map[string]any `json:"options"`
		}
		if err := json.Unmarshal([]byte(raw), &login); code != http.StatusOK || err != nil {
			t.Fatalf("passkey-login/begin: %d %s", code, raw)
		}
		j := newPasskeyJoiner(t, st)
		oldestID, oldest := j.begin(t)
		secondID, second := j.begin(t)
		for i := 0; i < 31; i++ {
			j.begin(t)
		}

		code, data := j.finish(t, oldestID, a.get(t, oldest, passkeyJoinTestOrigin))
		passkeyJoinWantRefused(t, code, data)
		if code, data := j.finish(t, secondID, a.get(t, second, passkeyJoinTestOrigin)); code != http.StatusOK {
			t.Fatalf("second-oldest join: want 200, got %d %v", code, data)
		}
		code, raw = hostCall(t, browser, "POST", "/api/auth/passkey-login/finish", "",
			string(softJSON(t, map[string]any{"ceremony_id": login.CeremonyID, "credential": a.get(t, login.Options, passkeyJoinTestOrigin)})))
		if code != http.StatusOK {
			t.Fatalf("the sign-in begun before the joins: want 200, got %d %s", code, raw)
		}
	})
}

func TestHandleChannelPasskeyJoinFinishApiChannelJoinPasskeyFinishPost(t *testing.T) {
	t.Run("a registered passkey joins the handshake key and signs the browser in, without an OPAQUE record", func(t *testing.T) {
		st, a, _ := passkeyJoinStack(t)
		st.api.ownerTokenTTL = 7200
		if st.api.passwordJoinReady() {
			t.Fatal("the stack must have no OPAQUE record")
		}
		j := newPasskeyJoiner(t, st)

		code, data := j.join(t, a)
		if code != http.StatusOK {
			t.Fatalf("want 200, got %d %v", code, data)
		}
		apiWantBody(t, data, map[string]any{
			"key_id":            apiAnyString,
			"status":            "active",
			"server_public_key": base64.StdEncoding.EncodeToString(st.api.channelID.spki),
			"token":             apiAnyString,
			"expires_in":        7200,
		})
		keyID := data["key_id"].(string)
		if !channelKeyIDShape.MatchString(keyID) {
			t.Fatalf("key_id %q, want ck- and 12 hex", keyID)
		}
		k, err := st.dal.GetChannelClientKey(keyID)
		if err != nil || k == nil || k.Kind != channelKeyKindBrowser || k.Status != channelKeyStatusActive ||
			k.Label != "Safari on iOS" || !bytes.Equal(k.PublicKey, j.spki) || k.MachineID != "" {
			t.Fatalf("stored key: %+v %v", k, err)
		}
		token := data["token"].(string)
		claims, _, err := verifyJWTAnyKey(st.api.keys, token, time.Now().Unix())
		if err != nil || claims["scope"] != "owner" || claims["sub"] != wireOwnerID {
			t.Fatalf("the join's token: %v %v", claims, err)
		}

		nc := channelClient(t, st.srv.URL, j.key, st.api.channelID.spki)
		code, raw := hostCall(t, nc, "GET", "/api/auth/passkeys", token, "")
		var list map[string]any
		if err := json.Unmarshal([]byte(raw), &list); code != http.StatusOK || err != nil {
			t.Fatalf("passkeys through the joined browser: %d %s", code, raw)
		}
		apiWantBody(t, list, map[string]any{"passkeys": []any{map[string]any{
			"id":               apiAnyString,
			"name":             "Eva 的 MacBook",
			"rp_id":            "office.example.com",
			"origin":           "https://office.example.com",
			"created_ts":       apiAnyNumber,
			"last_used_ts":     apiAnyNumber,
			"usable_here":      true,
			"clone_warning_ts": nil,
		}}})
		code, raw = hostCall(t, nc, "GET", "/api/auth/status", "", "")
		if want := `{"password_set":true,"mfa_required":false,"passkey_login_available":true,"display_language":"","passkey_join_available":true}`; code != http.StatusOK || strings.TrimSpace(raw) != want {
			t.Fatalf("auth status: want 200 %s, got %d %s", want, code, raw)
		}
		if code, body := st.call(t, "GET", "/api/members", token); code != http.StatusForbidden || body != channelRequiredBody {
			t.Fatalf("the join's token on a direct request: want 403, got %d %s", code, body)
		}
	})

	t.Run("an absent label stores the key as browser", func(t *testing.T) {
		st, a, _ := passkeyJoinStack(t)
		j := newPasskeyJoiner(t, st)
		id, options := j.begin(t)

		code, data := callAt(t, j.c, passkeyJoinTestHost, "POST", "/api/channel/join/passkey/finish", "",
			string(softJSON(t, map[string]any{"join_id": id, "credential": a.get(t, options, passkeyJoinTestOrigin)})))
		if code != http.StatusOK {
			t.Fatalf("want 200, got %d %v", code, data)
		}
		if k, _ := st.dal.GetChannelClientKeyByPublicKey(j.spki); k == nil || k.Label != "browser" {
			t.Fatalf("stored key: %+v, want label browser", k)
		}
	})

	t.Run("a finish on another handshake key answers 401 and stores neither key", func(t *testing.T) {
		st, a, _ := passkeyJoinStack(t)
		first, other := newPasskeyJoiner(t, st), newPasskeyJoiner(t, st)
		id, options := first.begin(t)

		code, data := other.finish(t, id, a.get(t, options, passkeyJoinTestOrigin))
		passkeyJoinWantRefused(t, code, data)
		passkeyJoinWantNoKey(t, st, first.spki)
		passkeyJoinWantNoKey(t, st, other.spki)
	})

	t.Run("an assertion over the challenge another browser's start answered answers 401", func(t *testing.T) {
		st, a, _ := passkeyJoinStack(t)
		victim, relay := newPasskeyJoiner(t, st), newPasskeyJoiner(t, st)
		_, relayOptions := relay.begin(t)
		victimID, _ := victim.begin(t)

		code, data := victim.finish(t, victimID, a.get(t, relayOptions, passkeyJoinTestOrigin))
		passkeyJoinWantRefused(t, code, data)
		passkeyJoinWantNoKey(t, st, victim.spki)
	})

	t.Run("a join_id used once answers 401 the second time", func(t *testing.T) {
		st, a, _ := passkeyJoinStack(t)
		j := newPasskeyJoiner(t, st)
		id, options := j.begin(t)
		if code, data := j.finish(t, id, a.get(t, options, passkeyJoinTestOrigin)); code != http.StatusOK {
			t.Fatalf("first finish: want 200, got %d %v", code, data)
		}

		code, data := j.finish(t, id, a.get(t, options, passkeyJoinTestOrigin))
		passkeyJoinWantRefused(t, code, data)
	})

	t.Run("a finish after its join has expired answers 401 and stores no key", func(t *testing.T) {
		st, a, _ := passkeyJoinStack(t)
		j := newPasskeyJoiner(t, st)
		id, options := j.begin(t)
		store := st.api.passkeyCeremonies
		store.mu.Lock()
		for i := range store.entries {
			store.entries[i].expiresAt = time.Now().Add(-time.Second)
		}
		store.mu.Unlock()

		code, data := j.finish(t, id, a.get(t, options, passkeyJoinTestOrigin))
		passkeyJoinWantRefused(t, code, data)
		passkeyJoinWantNoKey(t, st, j.spki)
	})

	t.Run("a label of 128 characters is stored whole, and a longer one cut to 128 and an ellipsis", func(t *testing.T) {
		st, a, _ := passkeyJoinStack(t)
		label128 := strings.Repeat("0123456789abcdeF", 8)
		for _, c := range []struct{ label, stored string }{
			{label128, label128},
			{label128 + "X", label128 + "…"},
		} {
			j := newPasskeyJoiner(t, st)
			if code, data := j.joinLabelled(t, a, c.label); code != http.StatusOK {
				t.Fatalf("join: want 200, got %d %v", code, data)
			}
			if k, _ := st.dal.GetChannelClientKeyByPublicKey(j.spki); k == nil || k.Label != c.stored {
				t.Fatalf("label of %d characters: stored %+v, want %q", len(c.label), k, c.stored)
			}
		}
	})

	t.Run("a sign-in ceremony answers 401 at the join, and a join ceremony 401 at sign-in", func(t *testing.T) {
		st, a, browser := passkeyJoinStack(t)
		j := newPasskeyJoiner(t, st)
		code, raw := hostCall(t, browser, "POST", "/api/auth/passkey-login/begin", "", "")
		var login struct {
			CeremonyID string         `json:"ceremony_id"`
			Options    map[string]any `json:"options"`
		}
		if err := json.Unmarshal([]byte(raw), &login); code != http.StatusOK || err != nil {
			t.Fatalf("passkey-login/begin: %d %s", code, raw)
		}
		code, data := j.finish(t, login.CeremonyID, a.get(t, login.Options, passkeyJoinTestOrigin))
		passkeyJoinWantRefused(t, code, data)
		passkeyJoinWantNoKey(t, st, j.spki)

		joinID, joinOptions := j.begin(t)
		code, raw = hostCall(t, browser, "POST", "/api/auth/passkey-login/finish", "",
			string(softJSON(t, map[string]any{"ceremony_id": joinID, "credential": a.get(t, joinOptions, passkeyJoinTestOrigin)})))
		if want := `{"error":{"code":"unauthorized","message":"passkey sign-in failed"}}`; code != http.StatusUnauthorized || strings.TrimSpace(raw) != want {
			t.Fatalf("join ceremony at sign-in: want 401 %s, got %d %s", want, code, raw)
		}
	})

	t.Run("a sign-in assertion answers 401 at the join, and a join assertion 401 at sign-in", func(t *testing.T) {
		st, a, browser := passkeyJoinStack(t)
		j := newPasskeyJoiner(t, st)
		beginLogin := func() (string, map[string]any) {
			code, raw := hostCall(t, browser, "POST", "/api/auth/passkey-login/begin", "", "")
			var login struct {
				CeremonyID string         `json:"ceremony_id"`
				Options    map[string]any `json:"options"`
			}
			if err := json.Unmarshal([]byte(raw), &login); code != http.StatusOK || err != nil {
				t.Fatalf("passkey-login/begin: %d %s", code, raw)
			}
			return login.CeremonyID, login.Options
		}
		_, loginOptions := beginLogin()
		joinID, _ := j.begin(t)
		code, data := j.finish(t, joinID, a.get(t, loginOptions, passkeyJoinTestOrigin))
		passkeyJoinWantRefused(t, code, data)
		passkeyJoinWantNoKey(t, st, j.spki)

		loginID, _ := beginLogin()
		_, joinOptions := j.begin(t)
		code, raw := hostCall(t, browser, "POST", "/api/auth/passkey-login/finish", "",
			string(softJSON(t, map[string]any{"ceremony_id": loginID, "credential": a.get(t, joinOptions, passkeyJoinTestOrigin)})))
		if want := `{"error":{"code":"unauthorized","message":"passkey sign-in failed"}}`; code != http.StatusUnauthorized || strings.TrimSpace(raw) != want {
			t.Fatalf("join assertion at sign-in: want 401 %s, got %d %s", want, code, raw)
		}
	})

	t.Run("a finish on another host or an IP address answers 401", func(t *testing.T) {
		st, a, _ := passkeyJoinStack(t)
		for _, host := range []string{"other.example.com", "127.0.0.1:8787", "office.example.com:8443"} {
			j := newPasskeyJoiner(t, st)
			id, options := j.begin(t)

			code, data := j.finishAt(t, host, id, a.get(t, options, passkeyJoinTestOrigin))
			passkeyJoinWantRefused(t, code, data)
			passkeyJoinWantNoKey(t, st, j.spki)
		}
	})

	t.Run("an assertion signed on a page at another web address answers 401", func(t *testing.T) {
		st, a, _ := passkeyJoinStack(t)
		j := newPasskeyJoiner(t, st)
		id, options := j.begin(t)
		code, data := j.finish(t, id, a.get(t, options, "https://pkyosx.github.io"))
		passkeyJoinWantRefused(t, code, data)
		passkeyJoinWantNoKey(t, st, j.spki)
	})

	t.Run("the server key changed since start answers 401", func(t *testing.T) {
		st, a, _ := passkeyJoinStack(t)
		j := newPasskeyJoiner(t, st)
		id, options := j.begin(t)
		st.api.channelID = testChannelIdentity(t)

		code, data := j.finish(t, id, a.get(t, options, passkeyJoinTestOrigin))
		passkeyJoinWantRefused(t, code, data)
		passkeyJoinWantNoKey(t, st, j.spki)
	})

	t.Run("another user handle, an unregistered passkey and a counter gone backwards answer 401", func(t *testing.T) {
		st, a, _ := passkeyJoinStack(t)
		stranger := newSoftPasskey(t, "stranger")
		stranger.handle = a.handle
		otherHandle := newSoftPasskey(t, "join")
		*otherHandle = *a
		otherHandle.handle = []byte("0123456789abcdef0123456789abcdef")
		for name, signer := range map[string]*softPasskey{"unregistered": stranger, "other handle": otherHandle} {
			j := newPasskeyJoiner(t, st)
			code, data := j.join(t, signer)
			if code != http.StatusUnauthorized {
				t.Fatalf("%s: want 401, got %d %v", name, code, data)
			}
			apiWantError(t, data, "unauthorized", "passkey join failed")
			passkeyJoinWantNoKey(t, st, j.spki)
		}

		a.counter = 4
		if code, data := newPasskeyJoiner(t, st).join(t, a); code != http.StatusOK {
			t.Fatalf("join at counter 5: want 200, got %d %v", code, data)
		}
		j := newPasskeyJoiner(t, st)
		id, options := j.begin(t)
		code, data := j.finish(t, id, a.getWithCounter(t, options, passkeyJoinTestOrigin, 3))
		passkeyJoinWantRefused(t, code, data)
		passkeyJoinWantNoKey(t, st, j.spki)
		rows, err := st.dal.ListPasskeys()
		if err != nil || len(rows) != 1 || rows[0].CloneWarningTS == nil || rows[0].SignCount != 5 {
			t.Fatalf("want one passkey with a clone warning and its counter kept at 5, got %+v %v", rows, err)
		}
	})

	t.Run("a revoked key and a machine's key answer 409", func(t *testing.T) {
		st, a, _ := passkeyJoinStack(t)
		putTestWarden(t, st.api, "m-a")
		revoked, machine := newPasskeyJoiner(t, st), newPasskeyJoiner(t, st)
		for _, k := range []ChannelClientKey{
			{ID: "ck-revoked", PublicKey: revoked.spki, Kind: channelKeyKindBrowser, Status: channelKeyStatusRevoked, CreatedTS: nowSecs()},
			{ID: "ck-machine", PublicKey: machine.spki, Kind: channelKeyKindMachine, MachineID: "m-a", Status: channelKeyStatusActive, CreatedTS: nowSecs()},
		} {
			if err := st.dal.InsertChannelClientKey(k); err != nil {
				t.Fatal(err)
			}
		}
		for name, j := range map[string]passkeyJoiner{"revoked": revoked, "machine": machine} {
			code, data := j.join(t, a)
			if code != http.StatusConflict {
				t.Fatalf("%s: want 409, got %d %v", name, code, data)
			}
			apiWantError(t, data, "conflict", channelBrowserKeyRefusedMsg)
		}
		if k, _ := st.dal.GetChannelClientKey("ck-revoked"); k == nil || k.Status != channelKeyStatusRevoked {
			t.Fatalf("the revoked key: %+v", k)
		}
	})

	t.Run("a station that cannot sign a token stores no key", func(t *testing.T) {
		st, a, _ := passkeyJoinStack(t)
		j := newPasskeyJoiner(t, st)
		id, options := j.begin(t)
		st.api.keys = newKeyring(nil, "")

		code, data := j.finish(t, id, a.get(t, options, passkeyJoinTestOrigin))
		if code != http.StatusInternalServerError {
			t.Fatalf("want 500, got %d %v", code, data)
		}
		passkeyJoinWantNoKey(t, st, j.spki)
	})

	t.Run("enforce mode off answers 409 at once, and a direct request 409", func(t *testing.T) {
		st, a, _ := passkeyJoinStack(t)
		j := newPasskeyJoiner(t, st)
		id, options := j.begin(t)
		setEnforceSwitch(t, st, false)
		st.api.credentialFailureFloor = time.Second

		t0 := time.Now()
		code, data := j.finish(t, id, a.get(t, options, passkeyJoinTestOrigin))
		if code != http.StatusConflict {
			t.Fatalf("want 409, got %d %v", code, data)
		}
		apiWantError(t, data, "conflict", "enforce mode is off on this station: sign in instead (the browser joins the encrypted channel after the sign-in)")
		if code, body := postDirect(t, st, "/api/channel/join/passkey/finish", "", `{"join_id":"`+id+`","credential":{}}`); code != http.StatusConflict || body != conflictBody(channelPasskeyJoinDirectMsg) {
			t.Fatalf("direct: want 409 %s, got %d %s", conflictBody(channelPasskeyJoinDirectMsg), code, body)
		}
		if d := time.Since(t0); d > 500*time.Millisecond {
			t.Fatalf("the refusals waited %v: they must answer at once", d)
		}
		passkeyJoinWantNoKey(t, st, j.spki)
	})

	t.Run("a refusal waits out the floor in the join pool: a third finish while two wait answers 429", func(t *testing.T) {
		st, _, _ := passkeyJoinStack(t)
		const floor = 800 * time.Millisecond
		st.api.credentialFailureFloor = floor
		bogus := json.RawMessage(`{}`)
		took := make([]time.Duration, channelJoinMaxInFlight)
		var wg sync.WaitGroup
		for i := 0; i < channelJoinMaxInFlight; i++ {
			j := newPasskeyJoiner(t, st)
			wg.Add(1)
			go func() {
				defer wg.Done()
				t0 := time.Now()
				j.finish(t, "not-a-join", bogus)
				took[i] = time.Since(t0)
			}()
		}
		time.Sleep(250 * time.Millisecond)
		code, data := newPasskeyJoiner(t, st).finish(t, "not-a-join", bogus)
		wg.Wait()
		if code != http.StatusTooManyRequests {
			t.Fatalf("finish while the join pool is full: want 429, got %d %v", code, data)
		}
		apiWantError(t, data, "client_error", "too many failed credential attempts; retry in 1s")
		for i, d := range took {
			if d < floor {
				t.Fatalf("refusal %d answered after %v, want at least %v", i, d, floor)
			}
		}
	})

	t.Run("a refusal raises no password-exposed alert and counts no unfinished join", func(t *testing.T) {
		st, a, browser := passkeyJoinStack(t)
		alerts := make(chan int, 8)
		st.api.authAlertDeliver = func(n int) { alerts <- n }
		joinAlerts := make(chan int, 8)
		st.api.joinAlert.deliver = func(r joinAlertReport) { joinAlerts <- r.total }
		stranger := newSoftPasskey(t, "stranger")
		stranger.handle = a.handle
		for i := 0; i < 5; i++ {
			code, data := newPasskeyJoiner(t, st).join(t, stranger)
			passkeyJoinWantRefused(t, code, data)
		}
		select {
		case n := <-alerts:
			t.Fatalf("a refused passkey join raised the password-exposed alert (count %d)", n)
		case n := <-joinAlerts:
			t.Fatalf("refused passkey joins raised the unfinished-join alert (count %d)", n)
		case <-time.After(200 * time.Millisecond):
		}

		// Positive control on the same station: five unfinished password joins
		// do raise the join alert, so the silence above was not a dead counter.
		if code, body := channelCall(t, browser, "POST", "/api/login", "", `{"password":"`+joinTestPassword+`"}`); code != http.StatusOK {
			t.Fatalf("sign-in that creates the OPAQUE record: %d %s", code, body)
		}
		for i := 0; i < 5; i++ {
			joinStartGuess(t, st.srv.URL, nil)
		}
		select {
		case n := <-joinAlerts:
			if n != 5 {
				t.Fatalf("control join alert count: want 5, got %d", n)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("control: five unfinished password joins raised no alert, so the silence above proves nothing")
		}
	})
}

// Skeleton generated from server/ocserverd/api_signing_keys.go by gen_test_skeletons.py.
// Every case is a t.Skip placeholder: fill the body, keep or rewrite the name.

package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"testing"
	"time"
)

func TestSigningKeysDTOReturnsTheWholeRingOldestFirst(t *testing.T) {
	api, _, _, _ := newAPITestServer(t)
	api.keys = newKeyring([]signingKey{
		{ID: "k-old", Key: []byte("old secret"), CreatedTS: 0},
		{ID: "k-new", Key: []byte("new secret"), CreatedTS: 42},
	}, "k-new")

	got := api.signingKeysDTO()
	apiWantBody(t, apiHelpersWire(t, got), map[string]any{
		"keys": []any{
			map[string]any{"key_id": "k-old", "created_ts": 0, "is_signing": false},
			map[string]any{"key_id": "k-new", "created_ts": 42, "is_signing": true},
		},
	})
}

// apiRing reads the ring back through the route that serves it.
func apiRing(t *testing.T, h http.Handler, credential string) []any {
	t.Helper()
	status, data := apiJSON(t, h, "GET", "/api/auth/signing-keys", credential, "")
	if status != 200 {
		t.Fatalf("read the ring: %d %v", status, data)
	}
	keys, ok := data["keys"].([]any)
	if !ok {
		t.Fatalf("the ring answer carries no keys array: %v", data)
	}
	return keys
}

func apiWantRing(t *testing.T, h http.Handler, credential string, want ...map[string]any) {
	t.Helper()
	expected := make([]any, len(want))
	for i := range want {
		expected[i] = want[i]
	}
	apiWantValue(t, "ring", any(apiRing(t, h, credential)), any(expected))
}

// apiRotateSigningKey rotates through the real route and answers the id of the
// key that now signs.
func apiRotateSigningKey(t *testing.T, h http.Handler, credential string) string {
	t.Helper()
	status, data := apiJSON(t, h, "POST", "/api/auth/signing-keys/rotate", credential, "")
	if status != 200 {
		t.Fatalf("rotate: %d %v", status, data)
	}
	keys, _ := data["keys"].([]any)
	for _, entry := range keys {
		key, _ := entry.(map[string]any)
		if signing, _ := key["is_signing"].(bool); signing {
			id, _ := key["key_id"].(string)
			return id
		}
	}
	t.Fatalf("the rotated ring names no signing key: %v", data)
	return ""
}

// apiOwnerCredential exchanges the owner password at the login route for a
// credential signed by whichever key signs NOW.
func apiOwnerCredential(t *testing.T, h http.Handler) string {
	t.Helper()
	status, data := apiJSON(t, h, "POST", "/api/login", "", `{"password":"`+apiTestOwnerPassword+`"}`)
	if status != 200 {
		t.Fatalf("login: %d %v", status, data)
	}
	credential, _ := data["token"].(string)
	if credential == "" {
		t.Fatalf("login minted nothing: %v", data)
	}
	return credential
}

// apiCredentialLives asks a gated row this credential is entitled to and
// reports whether the gate still accepts it.
func apiCredentialLives(t *testing.T, h http.Handler, credential string) bool {
	t.Helper()
	status, data := apiJSON(t, h, "GET", "/api/global-context", credential, "")
	switch status {
	case 200:
		return true
	case 401:
		apiWantError(t, data, "unauthorized", "invalid token")
		return false
	}
	t.Fatalf("want 200 or 401, got %d (%v)", status, data)
	return false
}

func TestHandleSigningKeysApiAuthSigningKeysGet(t *testing.T) {
	t.Run("an install that has never rotated lists exactly one key, the one that signs, with no creation time on record", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/auth/signing-keys", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"keys": []any{
			map[string]any{"key_id": "k-legacy", "created_ts": 0, "is_signing": true},
		}})
		dashboard.wantFrames()
	})

	t.Run("after a rotation both keys list oldest first with only the newest signing", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		rotated := apiRotateSigningKey(t, h, owner)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/auth/signing-keys", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"keys": []any{
			map[string]any{"key_id": "k-legacy", "created_ts": 0, "is_signing": false},
			map[string]any{"key_id": rotated, "created_ts": apiAnyNumber, "is_signing": true},
		}})
		dashboard.wantFrames()
	})

	t.Run("a request carrying no credentials answers 401", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/auth/signing-keys", "", "")
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		dashboard.wantFrames()
	})

	t.Run("an authenticated agent identity answers 403 because how the owner authenticates is never an agent's business", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		housekeeper := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/auth/signing-keys", housekeeper, "")
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		dashboard.wantFrames()
	})

	t.Run("an ignored request body does not change the signing key ring", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "GET", "/api/auth/signing-keys", owner, "{{{")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"keys": []any{
			map[string]any{"key_id": "k-legacy", "created_ts": 0, "is_signing": true},
		}})
	})
}

func TestHandleSigningKeyRotateApiAuthSigningKeysRotatePost(t *testing.T) {
	t.Run("a rotation that lands after the host turned enforce mode on keeps the host's revocation", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInThroughChannel(t)
		ring := signingKeysThroughChannel(t, js, owner)["keys"].([]any)
		if len(ring) != 1 {
			t.Fatalf("premise: one key before, got %v", ring)
		}
		retired := ring[0].(map[string]any)["key_id"].(string)
		shareSig := shareSigForRing(js.api.keys, "att-0000000000000002")

		code, body := raceWithHostEnforceOn(t, js, "POST", "/api/auth/signing-keys/rotate", owner)
		var data map[string]any
		if code != http.StatusOK || json.Unmarshal([]byte(body), &data) != nil {
			t.Fatalf("rotate: want 200, got %d %s", code, body)
		}
		apiWantBody(t, data, map[string]any{"keys": []any{
			map[string]any{"key_id": apiAnyString, "created_ts": apiAnyNumber, "is_signing": false},
			map[string]any{"key_id": apiAnyString, "created_ts": apiAnyNumber, "is_signing": true},
		}})
		for _, k := range data["keys"].([]any) {
			if k.(map[string]any)["key_id"] == retired {
				t.Errorf("the key the host retired is back in the ring: %s", body)
			}
		}
		if code, body := channelCall(t, js.browser, "GET", loginProtectionPath, owner, ""); code != http.StatusUnauthorized || body != invalidTokenBody {
			t.Errorf("a credential from before the host's on: want 401 %s, got %d %s", invalidTokenBody, code, body)
		}
		if code, body := js.call(t, "GET", "/api/chat/attachment/att-0000000000000002?sig="+shareSig, "", false); code != http.StatusNotFound ||
			body != `{"error":{"code":"not_found","message":"attachment 'att-0000000000000002' not found"}}` {
			t.Errorf("a share link from before the host's on: want 404 attachment not found (the signature passed), got %d %s", code, body)
		}
	})

	t.Run("rotating adds a key, hands signing to it, and answers the whole ring the list route then serves", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/auth/signing-keys/rotate", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"keys": []any{
			map[string]any{"key_id": "k-legacy", "created_ts": 0, "is_signing": false},
			map[string]any{"key_id": apiAnyString, "created_ts": apiAnyNumber, "is_signing": true},
		}})
		dashboard.wantFrames()

		minted, _ := data["keys"].([]any)[1].(map[string]any)
		apiWantRing(t, h, owner,
			map[string]any{"key_id": "k-legacy", "created_ts": 0, "is_signing": false},
			map[string]any{"key_id": minted["key_id"], "created_ts": minted["created_ts"], "is_signing": true},
		)
	})

	t.Run("a credential signed by the outgoing key keeps working after the rotation, and so does one minted after it", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		beforehand := apiTestAgentToken(t, api, apiTestPlainAgentID, "")

		apiRotateSigningKey(t, h, owner)

		if !apiCredentialLives(t, h, beforehand) {
			t.Fatal("rotation revokes nothing: a credential signed by the outgoing key must still verify")
		}
		if !apiCredentialLives(t, h, apiTestAgentToken(t, api, apiTestPlainAgentID, "")) {
			t.Fatal("a credential minted after the rotation must verify")
		}
		if !apiCredentialLives(t, h, apiOwnerCredential(t, h)) {
			t.Fatal("the owner must be able to sign in again after a rotation")
		}
	})

	t.Run("rotating twice leaves all three keys in the ring with only the newest signing", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		first := apiRotateSigningKey(t, h, owner)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/auth/signing-keys/rotate", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"keys": []any{
			map[string]any{"key_id": "k-legacy", "created_ts": 0, "is_signing": false},
			map[string]any{"key_id": first, "created_ts": apiAnyNumber, "is_signing": false},
			map[string]any{"key_id": apiAnyString, "created_ts": apiAnyNumber, "is_signing": true},
		}})
		dashboard.wantFrames()
	})

	t.Run("a request carrying no credentials answers 401 and the ring is untouched", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/auth/signing-keys/rotate", "", "")
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		dashboard.wantFrames()
		apiWantRing(t, h, owner,
			map[string]any{"key_id": "k-legacy", "created_ts": 0, "is_signing": true})
	})

	t.Run("an authenticated agent identity answers 403 and the ring is untouched", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		housekeeper := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/auth/signing-keys/rotate", housekeeper, "")
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		dashboard.wantFrames()
		apiWantRing(t, h, owner,
			map[string]any{"key_id": "k-legacy", "created_ts": 0, "is_signing": true})
	})

	t.Run("an ignored request body does not change key rotation", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/auth/signing-keys/rotate", owner, "{{{")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"keys": []any{
			map[string]any{"key_id": "k-legacy", "created_ts": 0, "is_signing": false},
			map[string]any{"key_id": apiAnyString, "created_ts": apiAnyNumber, "is_signing": true},
		}})
	})

	for _, shape := range windowDALShapes {
		t.Run(shape+": a rotation whose active-key row fails to land keeps the ring as it was, and the retry lands", func(t *testing.T) {
			d, _, _ := windowDAL(t, shape)
			_, h, _, owner := newAPITestServerOn(t, d)
			ring := windowSettingNow(t, d, "auth.jwt_keys")
			lift := windowRefuseSetting(t, d, "auth.jwt_active_key_id")

			status, data := windowJSON(t, h, "POST", "/api/auth/signing-keys/rotate", owner, "")

			if status != http.StatusInternalServerError {
				t.Fatalf("want 500, got %d (%v)", status, data)
			}
			apiWantError(t, data, "internal_error", windowSettingWriteFails)
			windowWantSetting(t, d, "auth.jwt_keys", ring)
			apiWantRing(t, h, owner, map[string]any{"key_id": "k-legacy", "created_ts": 0, "is_signing": true})

			lift()
			if status, data := windowJSON(t, h, "POST", "/api/auth/signing-keys/rotate", owner, ""); status != http.StatusOK {
				t.Fatalf("retry: want 200, got %d (%v)", status, data)
			}
		})
	}
}

func TestHandleSigningKeyRemoveApiAuthSigningKeysKeyIdRemovePost(t *testing.T) {
	t.Run("a removal that lands after the host turned enforce mode on finds the key already gone and keeps the host's revocation", func(t *testing.T) {
		js := newJoinedStation(t)
		first := js.signInThroughChannel(t)
		retired := signingKeysThroughChannel(t, js, first)["keys"].([]any)[0].(map[string]any)["key_id"].(string)
		if code, body := channelCall(t, js.browser, "POST", "/api/auth/signing-keys/rotate", first, ""); code != http.StatusOK {
			t.Fatalf("rotate: %d %s", code, body)
		}
		owner := js.signInThroughChannel(t)

		code, body := raceWithHostEnforceOn(t, js, "POST", "/api/auth/signing-keys/"+retired+"/remove", owner)
		if want := `{"error":{"code":"not_found","message":"no signing key '` + retired + `'"}}`; code != http.StatusNotFound || body != want {
			t.Errorf("remove: want 404 %s, got %d %s", want, code, body)
		}
		if code, body := channelCall(t, js.browser, "GET", loginProtectionPath, owner, ""); code != http.StatusUnauthorized || body != invalidTokenBody {
			t.Errorf("a credential from before the host's on: want 401 %s, got %d %s", invalidTokenBody, code, body)
		}
		fresh := js.signInThroughChannel(t)
		apiWantBody(t, signingKeysThroughChannel(t, js, fresh), map[string]any{"keys": []any{
			map[string]any{"key_id": apiAnyString, "created_ts": apiAnyNumber, "is_signing": true},
		}})
	})

	t.Run("removing a retired key drops it from the ring and instantly voids every credential it signed, while the rest keep working", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		signedByTheOldKey := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		rotated := apiRotateSigningKey(t, h, owner)
		signedByTheNewKey := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		operator := apiOwnerCredential(t, h)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/auth/signing-keys/k-legacy/remove", operator, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"keys": []any{
			map[string]any{"key_id": rotated, "created_ts": apiAnyNumber, "is_signing": true},
		}})
		dashboard.wantFrames()

		if apiCredentialLives(t, h, signedByTheOldKey) {
			t.Fatal("removing a key must void the credentials it signed, with no grace period")
		}
		if !apiCredentialLives(t, h, signedByTheNewKey) {
			t.Fatal("a credential signed by the surviving key must keep working")
		}
		apiWantRing(t, h, operator,
			map[string]any{"key_id": rotated, "created_ts": apiAnyNumber, "is_signing": true})
	})

	t.Run("a share link minted under the removed key resolves right up to the removal and answers 401 after it", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		before, after := apiDiffSeededSides(t, h, owner)
		minted := apiDiffShareQuery(t, h, owner, before, after, "", "")

		apiRotateSigningKey(t, h, owner)
		if status, data := apiJSON(t, h, "GET", "/api/diff?"+minted, "", ""); status != 200 {
			t.Fatalf("a rotation must not void a minted link: %d %v", status, data)
		}

		operator := apiOwnerCredential(t, h)
		if status, data := apiJSON(t, h, "POST", "/api/auth/signing-keys/k-legacy/remove", operator, ""); status != 200 {
			t.Fatalf("remove: %d %v", status, data)
		}

		status, data := apiJSON(t, h, "GET", "/api/diff?"+minted, "", "")
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "invalid signature")
	})

	t.Run("the credential that removes the key it was itself signed under is answered, and is dead on the next request", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		rotated := apiRotateSigningKey(t, h, owner)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/auth/signing-keys/k-legacy/remove", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"keys": []any{
			map[string]any{"key_id": rotated, "created_ts": apiAnyNumber, "is_signing": true},
		}})
		dashboard.wantFrames()

		status, data = apiJSON(t, h, "GET", "/api/auth/signing-keys", owner, "")
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "invalid token")
		apiWantRing(t, h, apiOwnerCredential(t, h),
			map[string]any{"key_id": rotated, "created_ts": apiAnyNumber, "is_signing": true})
	})

	t.Run("removing the key that currently signs is refused 409 telling the owner to rotate first, and the ring is untouched", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/auth/signing-keys/k-legacy/remove", owner, "")
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict",
			"key 'k-legacy' is the one currently signing and cannot be removed — rotate first, then remove it")
		dashboard.wantFrames()
		apiWantRing(t, h, owner,
			map[string]any{"key_id": "k-legacy", "created_ts": 0, "is_signing": true})
		if !apiCredentialLives(t, h, apiTestAgentToken(t, api, apiTestPlainAgentID, "")) {
			t.Fatal("a refused removal must leave the ring minting and verifying")
		}
	})

	t.Run("an id the ring does not hold answers 404 naming the id from the path, and the ring is untouched", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		rotated := apiRotateSigningKey(t, h, owner)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/auth/signing-keys/k-nosuchkey/remove", owner, "")
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "no signing key 'k-nosuchkey'")
		dashboard.wantFrames()
		apiWantRing(t, h, owner,
			map[string]any{"key_id": "k-legacy", "created_ts": 0, "is_signing": false},
			map[string]any{"key_id": rotated, "created_ts": apiAnyNumber, "is_signing": true},
		)
	})

	t.Run("a request carrying no credentials answers 401 and the key it named is still in the ring", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		rotated := apiRotateSigningKey(t, h, owner)
		signedByTheOldKey := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/auth/signing-keys/k-legacy/remove", "", "")
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		dashboard.wantFrames()
		apiWantRing(t, h, owner,
			map[string]any{"key_id": "k-legacy", "created_ts": 0, "is_signing": false},
			map[string]any{"key_id": rotated, "created_ts": apiAnyNumber, "is_signing": true},
		)
		if !apiCredentialLives(t, h, signedByTheOldKey) {
			t.Fatal("a refused removal must revoke nothing")
		}
	})

	t.Run("an authenticated agent identity answers 403 and cannot remove the key its own credential is signed under", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		rotated := apiRotateSigningKey(t, h, owner)
		housekeeper := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/auth/signing-keys/"+rotated+"/remove", housekeeper, "")
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		dashboard.wantFrames()
		apiWantRing(t, h, owner,
			map[string]any{"key_id": "k-legacy", "created_ts": 0, "is_signing": false},
			map[string]any{"key_id": rotated, "created_ts": apiAnyNumber, "is_signing": true},
		)
		if !apiCredentialLives(t, h, housekeeper) {
			t.Fatal("a refused removal must revoke nothing")
		}
	})

	t.Run("an ignored request body does not change removal of a retired key", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		rotated := apiRotateSigningKey(t, h, owner)

		status, data := apiJSON(t, h, "POST", "/api/auth/signing-keys/k-legacy/remove", owner, "{{{")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"keys": []any{
			map[string]any{"key_id": rotated, "created_ts": apiAnyNumber, "is_signing": true},
		}})
	})
}

// raceWithHostEnforceOn sends a console request through the joined browser and
// lets the host CLI turn enforce mode on while that request, past every check,
// waits for the serve's write connection. The CLI is another process with its
// own database handle, so it commits first.
func raceWithHostEnforceOn(t *testing.T, js joinedStation, method, path, token string) (int, string) {
	t.Helper()
	held, err := js.dal.wdb.raw.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer held.Close()
	queued := windowQueuedSoFar(js.dal)
	type answer struct {
		code int
		body string
		err  error
	}
	done := make(chan answer, 1)
	go func() {
		req, _ := http.NewRequest(method, "https://station"+path, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := js.browser.Do(req)
		if err != nil {
			done <- answer{err: err}
			return
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		done <- answer{code: resp.StatusCode, body: string(b)}
	}()
	windowAwaitQueued(t, js.dal, queued)
	if out := js.hostCLI(t, "on"); out != cliOnOutput {
		t.Fatalf("channel-enforce on: want %q, got %q", cliOnOutput, out)
	}
	held.Close()
	select {
	case a := <-done:
		if a.err != nil {
			t.Fatalf("%s %s through the channel: %v", method, path, a.err)
		}
		return a.code, a.body
	case <-time.After(windowRequestDeadline):
		t.Fatalf("%s %s did not answer within %s", method, path, windowRequestDeadline)
		return 0, ""
	}
}

func signingKeysThroughChannel(t *testing.T, js joinedStation, token string) map[string]any {
	t.Helper()
	code, body := channelCall(t, js.browser, "GET", "/api/auth/signing-keys", token, "")
	var data map[string]any
	if code != http.StatusOK || json.Unmarshal([]byte(body), &data) != nil {
		t.Fatalf("GET /api/auth/signing-keys: %d %s", code, body)
	}
	return data
}

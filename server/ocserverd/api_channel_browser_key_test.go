package main

import (
	"encoding/json"
	"net/http"
	"testing"
)

const browserKeyPath = "/api/channel/browser-key"

// The SPKI of the Ed25519 key whose seed is 32 bytes of 0x23, computed with
// openssl outside this code; its fingerprint is in channel_enforce_test.go.
const testBrowserSPKI23 = "MCowBQYDK2VwAyEAdPhc2jTRwnxGIUhHMekVecPZxs/A2UsoGqEekWIFiqk="

func TestHandleRegisterBrowserChannelKeyApiChannelBrowserKeyPost(t *testing.T) {
	register := func(t *testing.T, js joinedStation, token, body string) (int, string, channelBrowserKeyResultDTO) {
		t.Helper()
		code, raw := revokeCall(t, "POST", js.srv.URL+browserKeyPath, token, body)
		var res channelBrowserKeyResultDTO
		_ = json.Unmarshal([]byte(raw), &res)
		return code, raw, res
	}
	wantResult := func(keyID string) string {
		return `{"key_id":"` + keyID + `","server_fingerprint":"` + testServerFingerprint +
			`","server_public_key":"` + testChannelServerPublicKey + `","status":"active"}`
	}

	t.Run("the owner registers a key, the same key again is the same row, and the channel accepts it", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		code, body, res := register(t, js, owner, `{"public_key":"`+testBrowserSPKI23+`","label":"Firefox on Mac"}`)
		if !keyIDPattern.MatchString(res.KeyID) || code != http.StatusOK || body != wantResult(res.KeyID) {
			t.Fatalf("owner registration: want 200 %s, got %d %s", wantResult("ck-<12 hex>"), code, body)
		}
		if code, body, _ := register(t, js, owner, `{"public_key":"`+testBrowserSPKI23+`"}`); code != http.StatusOK || body != wantResult(res.KeyID) {
			t.Fatalf("same key again: want 200 %s, got %d %s", wantResult(res.KeyID), code, body)
		}
		if code, body := channelCall(t, js.channelClientFor(t, 0x23), "GET", loginProtectionPath, owner, ""); code != http.StatusOK ||
			body != `{"mfa_enrolled":false,"passkey_count":0}` {
			t.Fatalf("through the channel with the new key: want 200, got %d %s", code, body)
		}
		k, err := js.dal.GetChannelClientKey(res.KeyID)
		if err != nil || k == nil || k.Kind != channelKeyKindBrowser || k.Label != "Firefox on Mac" || k.Status != channelKeyStatusActive || k.MachineID != "" {
			t.Errorf("stored key: want an active browser key labelled \"Firefox on Mac\", got %+v %v", k, err)
		}
	})

	t.Run("a revoked key cannot be registered again", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		_, _, res := register(t, js, owner, `{"public_key":"`+testBrowserSPKI23+`"}`)
		revokeTestChannelKey(t, js.api, res.KeyID)
		code, body, _ := register(t, js, owner, `{"public_key":"`+testBrowserSPKI23+`"}`)
		want := `{"error":{"code":"conflict","message":"this key cannot be registered for a browser: it was revoked, or it belongs to a machine. Clear this site's data in the browser to create a new key"}}`
		if code != http.StatusConflict || body != want {
			t.Errorf("re-registering a revoked key: want 409 %s, got %d %s", want, code, body)
		}
	})

	t.Run("a caller whose own channel key is revoked after its request was let in gets 403 and stores no key", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		if code, body := channelCall(t, js.browser, "GET", loginProtectionPath, owner, ""); code != http.StatusOK {
			t.Fatalf("before: want 200, got %d %s", code, body)
		}
		js.revokeOnNextLookup(t, js.browserKeyID)
		code, body, _ := registerBrowser(t, js, js.browser, owner, 0x44)
		want := `{"error":{"code":"forbidden","message":"channel client key refused: client key ` + js.browserKeyID + ` is revoked"}}`
		if code != http.StatusForbidden || body != want {
			t.Errorf("want 403 %s, got %d %s", want, code, body)
		}
		wantNoTestBrowserKey(t, js.dal, 0x44)
	})

	t.Run("only the owner may register", func(t *testing.T) {
		js := newJoinedStation(t)
		admin := js.putAdminAgent(t, "a-admin")
		warden := putTestWarden(t, js.api, "m-box")
		for _, c := range []struct{ name, token, want string }{
			{"admin agent", admin, ownerOnlyBody},
			{"warden", warden, ownerOnlyBody},
			{"anonymous", "", `{"error":{"code":"unauthorized","message":"missing credentials"}}`},
		} {
			code, body, _ := register(t, js, c.token, `{"public_key":"`+testBrowserSPKI23+`"}`)
			wantCode := http.StatusForbidden
			if c.token == "" {
				wantCode = http.StatusUnauthorized
			}
			if code != wantCode || body != c.want {
				t.Errorf("%s: want %d %s, got %d %s", c.name, wantCode, c.want, code, body)
			}
		}
		if n, err := js.dal.CountChannelClientKeys(); err != nil || n != 1 {
			t.Errorf("after the refused registrations: want only the joined browser's key, got %d keys %v", n, err)
		}
	})
}

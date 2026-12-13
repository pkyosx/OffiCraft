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
		code, body = channelCall(t, js.browser, "GET", "/api/channel/status", owner, "")
		want := `{"enforce":false,"server_fingerprint":"` + testServerFingerprint + `","keys":[` +
			`{"created_ts":0,"fingerprint":"` + testBrowserFingerprint21 + `","key_id":"` + js.browserKeyID + `","kind":"browser","label":"browser","last_seen_ts":null,"machine_id":null,"status":"active"},` +
			`{"created_ts":0,"fingerprint":"14eb5bb3fa5eb74c55492e70a455ed7b273870acde8061a142d896a8f6ca6884","key_id":"` + res.KeyID + `","kind":"browser","label":"Firefox on Mac","last_seen_ts":null,"machine_id":null,"status":"active"}` +
			`],"machines":[{"machine_id":"m-server-self","state":"not_joined"}],"legacy_member_ids":[]}`
		if code != http.StatusOK || statusWithoutTimes(t, body) != want {
			t.Errorf("status after registration: want 200 %s, got %d %s", want, code, body)
		}
	})

	t.Run("a removed key cannot be registered again", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		_, _, res := register(t, js, owner, `{"public_key":"`+testBrowserSPKI23+`"}`)
		if code, body := js.call(t, "POST", "/api/channel/keys/"+res.KeyID+"/remove", owner, false); code != http.StatusOK {
			t.Fatalf("remove: %d %s", code, body)
		}
		code, body, _ := register(t, js, owner, `{"public_key":"`+testBrowserSPKI23+`"}`)
		want := `{"error":{"code":"conflict","message":"` + channelBrowserKeyRefusedMsg + `"}}`
		if code != http.StatusConflict || body != want {
			t.Errorf("re-registering a removed key: want 409 %s, got %d %s", want, code, body)
		}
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
		code, body := channelCall(t, js.browser, "GET", "/api/channel/status", js.signInDirect(t), "")
		if code != http.StatusOK || len(decodeStatus(t, body).Keys) != 1 {
			t.Errorf("after the refused registrations only the joined browser is listed: got %d %s", code, body)
		}
	})
}

func decodeStatus(t *testing.T, body string) channelStatusDTO {
	t.Helper()
	var st channelStatusDTO
	if err := json.Unmarshal([]byte(body), &st); err != nil {
		t.Fatalf("decode %s: %v", body, err)
	}
	return st
}

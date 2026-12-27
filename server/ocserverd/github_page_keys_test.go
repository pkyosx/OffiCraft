package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

// startOn runs serve on the station's database up to a port that is taken, and
// returns what it printed about the GitHub page.
func startOn(t *testing.T, js joinedStation) string {
	t.Helper()
	env := envOf(map[string]string{envConfigPath: newServeWorld(t).env(envConfigPath), envDatabaseURL: "sqlite:///" + js.dbPath})
	var out strings.Builder
	if rc := cmdServe(env, true, true, &out); rc != 1 || !strings.Contains(out.String(), "already in use") {
		t.Fatalf("cmdServe returned %d, want the held-port refusal; output:\n%s", rc, out.String())
	}
	var about string
	for _, line := range strings.SplitAfter(out.String(), "\n") {
		if strings.Contains(line, "GitHub page") {
			about += line
		}
	}
	return about
}

func TestServeRevokesTheKeysThatJoinedFromTheGitHubPage(t *testing.T) {
	if serveTestRanInChild(t) {
		return
	}
	const revokedTwo = "[ocserverd] the console opens only at this station's own address: the 2 browser key(s) that joined from the GitHub page are revoked, which signs those browsers out\n"
	const damagedList = "[ocserverd] WARN: the list of the browser keys that joined from the GitHub page (transport.console_page_keys) was damaged: only the keys still readable in it were revoked. " +
		"To be sure that no other one is left, run `ocserverd channel-browser-reset`, which revokes every browser's key\n"

	for _, tt := range []struct {
		name string
		page string                                     // the stored setting; "" stores none
		keys func(first, second, machine string) string // the stored list; nil stores none
		// what serve prints, and the status the two page browsers are left with
		printed, after string
	}{
		{"the page is on",
			`{"enabled":true,"url":"https://pkyosx.github.io/OffiCraft/"}`,
			func(a, b, _ string) string { return `["` + a + `","` + b + `"]` }, revokedTwo, "revoked"},
		{"the page is off: the settings go and nothing is printed",
			`{"enabled":false,"url":"https://pkyosx.github.io/OffiCraft/"}`, nil, "", "active"},
		{"both settings are damaged: the keys still readable are revoked and the station starts",
			`{"enabled":tr`,
			func(a, b, _ string) string { return `["` + a + `","` + b + `","ck-12` }, revokedTwo + damagedList, "revoked"},
		{"nothing readable is left of the list",
			"", func(_, _, _ string) string { return `[` }, damagedList, "active"},
		{"the list names a machine's key, an unknown one and one twice",
			"", func(a, b, machine string) string {
				return `["` + a + `","` + a + `","` + machine + `","ck-000000000000","` + b + `"]`
			}, revokedTwo, "revoked"},
		{"the page was never set", "", nil, "", "active"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			js := newJoinedStation(t)
			owner := js.signInDirect(t)
			first, second := js.joinBrowser(t, owner, 0x41), js.joinBrowser(t, owner, 0x42)
			putTestWarden(t, js.api, "m-box")
			box := registerTestMachineKey(t, js.api, "m-box", testP256Key(t, 0x35)).ID
			if tt.page != "" {
				if err := js.dal.PutSetting("transport.console_page", tt.page); err != nil {
					t.Fatal(err)
				}
			}
			if tt.keys != nil {
				if err := js.dal.PutSetting("transport.console_page_keys", tt.keys(first, second, box)); err != nil {
					t.Fatal(err)
				}
			}

			if got := startOn(t, js); got != tt.printed {
				t.Errorf("printed: want %q, got %q", tt.printed, got)
			}
			wantKeyStatus(t, js.dal, first, tt.after)
			wantKeyStatus(t, js.dal, second, tt.after)
			wantKeyStatus(t, js.dal, js.browserKeyID, "active")
			wantKeyStatus(t, js.dal, box, "active")
			for _, key := range []string{"transport.console_page", "transport.console_page_keys"} {
				if raw, err := js.dal.GetSetting(key); err != nil || raw != nil {
					t.Errorf("setting %s: want none, got %v %v", key, raw, err)
				}
			}
			if got := startOn(t, js); got != "" {
				t.Errorf("printed at the next start: want nothing, got %q", got)
			}
		})
	}
}

// A station can go back to a version with the page, let browsers join from it
// and update again.
func TestServeRevokesTheGitHubPageKeysAtEveryStart(t *testing.T) {
	if serveTestRanInChild(t) {
		return
	}
	js := newJoinedStation(t)
	owner := js.signInDirect(t)
	first, second := js.joinBrowser(t, owner, 0x41), js.joinBrowser(t, owner, 0x42)
	for _, key := range []string{first, second} {
		if err := js.dal.PutSetting("transport.console_page_keys", `["`+key+`"]`); err != nil {
			t.Fatal(err)
		}
		startOn(t, js)
		wantKeyStatus(t, js.dal, key, "revoked")
	}
	wantKeyStatus(t, js.dal, js.browserKeyID, "active")
}

func TestASignInTiedToAChannelKeyIsRefused(t *testing.T) {
	js := newJoinedStation(t)
	// No product code issues this claim, so the token is made here.
	sign := func(extra map[string]any) string {
		now := time.Now().Unix()
		claims := map[string]any{"sub": "owner", "scope": "owner", "iat": now, "exp": now + 600}
		for k, v := range extra {
			claims[k] = v
		}
		payload, err := json.Marshal(claims)
		if err != nil {
			t.Fatal(err)
		}
		signed := b64uEncode([]byte(`{"alg":"HS256","typ":"JWT"}`)) + "." + b64uEncode(payload)
		return signed + "." + b64uEncode(hs256Sign(signed, js.api.keys.signingSecret()))
	}
	if code, body := channelCall(t, js.browser, "GET", "/api/members", sign(nil), ""); code != http.StatusOK {
		t.Fatalf("the same token without the claim: want 200, got %d %s", code, body)
	}
	for name, keyID := range map[string]any{"an active key": js.browserKeyID, "a missing key": "ck-000000000000", "no usable id": 7} {
		token := sign(map[string]any{"channel_key_id": keyID})
		if code, body := channelCall(t, js.browser, "GET", "/api/members", token, ""); code != http.StatusUnauthorized || body != invalidTokenBody {
			t.Errorf("%s, through the channel: want 401 %s, got %d %s", name, invalidTokenBody, code, body)
		}
		if code, body := js.call(t, "GET", "/api/members", token); code != http.StatusUnauthorized || body != invalidTokenBody {
			t.Errorf("%s, directly: want 401 %s, got %d %s", name, invalidTokenBody, code, body)
		}
	}
}

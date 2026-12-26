package main

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestValidatePushContactEmail(t *testing.T) {
	for _, tc := range []struct {
		name    string
		address string
		want    string
	}{
		{name: "simple public address", address: "eva@example.com"},
		{name: "plus tag and subdomain", address: "owner+push@alerts.example.com"},
		{name: "missing at sign", address: "eva.example.com", want: "push_contact_email must be an email address like name@example.com"},
		{name: "display name", address: "Eva <eva@example.com>", want: "push_contact_email must be a single plain address, without a mailto: prefix or display name"},
		{name: "private domain", address: "eva@studio.local", want: `push_contact_email cannot use the reserved domain "studio.local" — push gateways reject it`},
		{name: "not a public domain", address: "eva@localhost", want: "push_contact_email must use a real public domain"},
		{name: "too long", address: strings.Repeat("a", maxPushContactEmailLen+1), want: "push_contact_email must be at most 254 characters"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := validatePushContactEmail(tc.address)
			if tc.want == "" {
				if err != nil {
					t.Fatalf("validatePushContactEmail(%q): %v", tc.address, err)
				}
				return
			}
			if err == nil || err.Error() != tc.want {
				t.Fatalf("validatePushContactEmail(%q): want %q, got %v", tc.address, tc.want, err)
			}
		})
	}
}

// apiTestShippedSettings is the WHOLE settings body a freshly claimed server
// of an unstamped test build serves — every field written out, so a scenario table only has to name what
// its patch moved and nothing can change unnoticed.
func apiTestShippedSettings() map[string]any {
	return map[string]any{
		"owner_token_ttl":                      86400,
		"agent_token_ttl":                      604800,
		"handover_pct":                         50,
		"notice_pct":                           40,
		"codex_compaction_threshold":           3,
		"codex_notice_round":                   2,
		"monitoring_refresh_seconds":           5,
		"outsource_max_parallel":               3,
		"task_due_soon_lead_minutes":           1440,
		"accelerated_grace_secs":               120,
		"reassign_handover_timeout_secs":       1800,
		"runtime_login_check_interval_secs":    300,
		"runtime_login_recheck_interval_secs":  30,
		"disk_usage_interval_secs":             3600,
		"log_keep_days":                        30,
		"warden_credential_lifetime_secs":      2592000,
		"doc_cap_chars_duty":                   2500,
		"doc_cap_chars_insight":                37500,
		"doc_cap_chars_manual_sop":             37500,
		"doc_cap_chars_system_interaction":     150000,
		"doc_cap_chars_boot_sequence":          37500,
		"doc_cap_chars_offboard":               37500,
		"lore_cap_chars_role":                  25000,
		"lore_cap_chars_manual":                25000,
		"lore_cap_chars_title":                 200,
		"lore_cap_chars_body":                  1250,
		"chat_budget_chars":                    6000,
		"step_note_cap_chars":                  25000,
		"secret_card_unretrieved_ttl_secs":     86400,
		"secret_card_retrieved_retention_secs": 600,
		"backup_retain":                        2,
		"backup_interval_secs":                 86400,
		"updater_receive_beta":                 false,
		"updater_auto_update":                  false,
		"updater_check_interval_secs":          300,
		"updater_announce_features":            true,
		"developer_mode":                       false,
		"owner_name":                           "",
		"owner_avatar_url":                     "",
		"push_contact_email":                   "",
		"display_theme":                        "officraft-illustrated-morning",
		"display_language":                     "en",
		"display_wide":                         false,
		"display_seasonal_theme":               true,
		"display_theme_schedule":               apiTestDefaultThemeSchedule(),
		"display_theme_set":                    "officraft-illustrated",
		"external_card_look":                   "theme",
		"suggested_replies_reply_card":         []any{},
		"suggested_replies_task_message":       []any{},
		"suggested_replies_lore_message":       []any{},
		"suggested_replies_chat":               []any{},
		"onboarding":                           nil,
	}
}

func TestHandlePutOwnerAvatarApiOwnerAvatarPut(t *testing.T) {
	t.Run("raster bytes answer the minted address, reach GET /api/settings across a restart, and fan the settings delta to the owner only", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")
		admin := apiTestListen(t, api, "mira")

		rec := apiRequest(t, h, "PUT", "/api/owner/avatar?filename=%20me.png%20&mime=image/png", owner, apiTestPNGBytes)
		if rec.Code != 200 {
			t.Fatalf("want 200, got %d (%s)", rec.Code, rec.Body.String())
		}
		var data map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &data); err != nil {
			t.Fatalf("non-JSON body: %s", rec.Body.String())
		}
		apiWantBody(t, data, map[string]any{
			"avatar_url": apiAnyString,
			"mime":       "image/png",
			"filename":   "me.png",
		})
		url := data["avatar_url"].(string)
		if !strings.HasPrefix(url, "/api/chat/attachment/ava-") {
			t.Fatalf("avatar_url %q is not an ava- blob address", url)
		}
		dashboard.wantFrames(apiTestSettingsFrame(1, "owner"))
		admin.wantFrames()

		_, settings := apiJSON(t, h, "GET", "/api/settings", owner, "")
		apiWantValue(t, "owner_avatar_url", settings["owner_avatar_url"], url)
		_, h2, _, _ := apiTestStackOn(t, d, true)
		_, settings = apiJSON(t, h2, "GET", "/api/settings", owner, "")
		apiWantValue(t, "owner_avatar_url after a restart", settings["owner_avatar_url"], url)
		blob, err := d.GetChatAttachment(apiTestBlobIDOf(url))
		if err != nil || blob == nil || string(blob.Data) != apiTestPNGBytes || blob.Mime != "image/png" {
			t.Fatalf("stored blob: %+v, %v", blob, err)
		}
	})

	t.Run("a replacement mints a new address and deletes the blob it replaced", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		member := apiTestPutAvatar(t, h, owner, "kip", "", apiTestPNGBytes)
		first := apiTestPutOwnerAvatar(t, h, owner, apiTestPNGBytes)

		second := apiTestPutOwnerAvatar(t, h, owner, apiTestGIFBytes)

		if second == first {
			t.Fatalf("a replacement must mint a new address, got %q twice", second)
		}
		want := []string{apiTestBlobIDOf(member), apiTestBlobIDOf(second)}
		sort.Strings(want)
		if got := dalStoredBlobIDs(t, d); !reflect.DeepEqual(got, want) {
			t.Fatalf("stored blobs = %v, want %v (the first owner image %q must be gone)", got, want, first)
		}
		_, settings := apiJSON(t, h, "GET", "/api/settings", owner, "")
		apiWantValue(t, "owner_avatar_url", settings["owner_avatar_url"], second)
	})

	for _, tc := range []struct {
		name   string
		target string
		body   string
		status int
		code   string
		detail string
	}{
		{"bytes that are no raster image", "/api/owner/avatar", "<svg/>", 422,
			"validation_error", "avatar must be PNG, JPEG, WEBP or GIF raster bytes"},
		{"an empty body", "/api/owner/avatar", "", 422,
			"validation_error", "avatar image is empty"},
		{"a declared mime the bytes contradict", "/api/owner/avatar?mime=image/jpeg", apiTestPNGBytes, 422,
			"validation_error", `avatar mime "image/jpeg" does not match image bytes "image/png"`},
		{"one byte over 256 KiB", "/api/owner/avatar", apiTestPNGBytes + strings.Repeat("x", 262145-len(apiTestPNGBytes)), 413,
			"client_error", "avatar image is too large (max 262144 bytes)"},
	} {
		t.Run(tc.name+" is refused, keeps the existing avatar and fans nothing", func(t *testing.T) {
			api, h, d, owner := newAPITestServer(t)
			existing := apiTestPutOwnerAvatar(t, h, owner, apiTestPNGBytes)
			dashboard := apiTestListen(t, api, "")

			status, data := apiJSON(t, h, "PUT", tc.target, owner, tc.body)
			if status != tc.status {
				t.Fatalf("want %d, got %d (%v)", tc.status, status, data)
			}
			apiWantError(t, data, tc.code, tc.detail)
			dashboard.wantFrames()
			_, settings := apiJSON(t, h, "GET", "/api/settings", owner, "")
			apiWantValue(t, "owner_avatar_url", settings["owner_avatar_url"], existing)
			if got := dalStoredBlobIDs(t, d); !reflect.DeepEqual(got, []string{apiTestBlobIDOf(existing)}) {
				t.Fatalf("stored blobs = %v, want only the existing avatar", got)
			}
		})
	}

	t.Run("an image of exactly 256 KiB is stored", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		apiTestPutOwnerAvatar(t, h, owner, apiTestPNGBytes+strings.Repeat("x", 262144-len(apiTestPNGBytes)))
	})

	for _, class := range []principalClass{principalAdminAgent, principalAgent, principalMachine} {
		t.Run(class.String()+" token answers 403 and stores nothing", func(t *testing.T) {
			api, h, d, _ := newAPITestServer(t)
			tok := apiTestPrincipalToken(t, api, d, class, "caller")

			status, data := apiJSON(t, h, "PUT", "/api/owner/avatar", tok, apiTestPNGBytes)
			if status != 403 {
				t.Fatalf("want 403, got %d (%v)", status, data)
			}
			if got := dalStoredBlobIDs(t, d); len(got) != 0 {
				t.Fatalf("want no blob stored, got %v", got)
			}
		})
	}
}

func TestHandleDeleteOwnerAvatarApiOwnerAvatarDelete(t *testing.T) {
	t.Run("removing the avatar answers the empty address, deletes its blob, clears the settings field and fans the settings delta", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		member := apiTestPutAvatar(t, h, owner, "kip", "", apiTestPNGBytes)
		apiTestPutOwnerAvatar(t, h, owner, apiTestPNGBytes)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/owner/avatar", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"avatar_url": ""})
		dashboard.wantFrames(apiTestSettingsFrame(3, "owner"))
		_, settings := apiJSON(t, h, "GET", "/api/settings", owner, "")
		apiWantValue(t, "owner_avatar_url", settings["owner_avatar_url"], "")
		if got := dalStoredBlobIDs(t, d); !reflect.DeepEqual(got, []string{apiTestBlobIDOf(member)}) {
			t.Fatalf("stored blobs = %v, want only the member's avatar", got)
		}
	})

	t.Run("removing when there is none answers 200 with the empty address and fans nothing", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/owner/avatar", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"avatar_url": ""})
		dashboard.wantFrames()
	})

	for _, class := range []principalClass{principalAdminAgent, principalAgent, principalMachine} {
		t.Run(class.String()+" token answers 403 and keeps the avatar", func(t *testing.T) {
			api, h, d, owner := newAPITestServer(t)
			existing := apiTestPutOwnerAvatar(t, h, owner, apiTestPNGBytes)
			tok := apiTestPrincipalToken(t, api, d, class, "caller")

			status, data := apiJSON(t, h, "DELETE", "/api/owner/avatar", tok, "")
			if status != 403 {
				t.Fatalf("want 403, got %d (%v)", status, data)
			}
			_, settings := apiJSON(t, h, "GET", "/api/settings", owner, "")
			apiWantValue(t, "owner_avatar_url", settings["owner_avatar_url"], existing)
		})
	}
}

func apiTestPutOwnerAvatar(t *testing.T, h http.Handler, owner, body string) string {
	t.Helper()
	status, data := apiJSON(t, h, "PUT", "/api/owner/avatar", owner, body)
	if status != 200 {
		t.Fatalf("PUT /api/owner/avatar: want 200, got %d (%v)", status, data)
	}
	url, _ := data["avatar_url"].(string)
	return url
}

// The appearance migration 00136 writes on a fresh install.
func apiTestDefaultThemeSchedule() []any {
	return []any{
		map[string]any{"start": "06:00", "theme": "officraft-illustrated-morning"},
		map[string]any{"start": "11:30", "theme": "officraft-illustrated-noon"},
		map[string]any{"start": "16:00", "theme": "officraft-illustrated-dusk"},
		map[string]any{"start": "18:30", "theme": "officraft-illustrated-night"},
	}
}

func TestReassignHandoverTimeoutInRange(t *testing.T) {
	for _, tc := range []struct {
		name  string
		value int
		want  bool
	}{
		{name: "below minimum", value: 59},
		{name: "minimum", value: 60, want: true},
		{name: "maximum", value: 86400, want: true},
		{name: "above maximum", value: 86401},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := reassignHandoverTimeoutInRange(tc.value); got != tc.want {
				t.Fatalf("reassignHandoverTimeoutInRange(%d) = %v, want %v", tc.value, got, tc.want)
			}
		})
	}
}

func TestAcceleratedGraceInRange(t *testing.T) {
	for _, tc := range []struct {
		name  string
		value int
		want  bool
	}{
		{name: "below minimum", value: minAcceleratedGraceSecs - 1},
		{name: "minimum", value: minAcceleratedGraceSecs, want: true},
		{name: "maximum", value: maxAcceleratedGraceSecs, want: true},
		{name: "above maximum", value: maxAcceleratedGraceSecs + 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := acceleratedGraceInRange(tc.value); got != tc.want {
				t.Fatalf("acceleratedGraceInRange(%d) = %v, want %v", tc.value, got, tc.want)
			}
		})
	}
}

func TestOutsourceParallelInRange(t *testing.T) {
	for _, tc := range []struct {
		name  string
		value int
		want  bool
	}{
		{name: "below unlimited sentinel", value: minOutsourceParallel - 1},
		{name: "unlimited sentinel", value: minOutsourceParallel, want: true},
		{name: "zero pauses assignment", value: 0, want: true},
		{name: "maximum", value: maxOutsourceParallel, want: true},
		{name: "above maximum", value: maxOutsourceParallel + 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := outsourceParallelInRange(tc.value); got != tc.want {
				t.Fatalf("outsourceParallelInRange(%d) = %v, want %v", tc.value, got, tc.want)
			}
		})
	}
}

func TestWardenCredLifetimeInRange(t *testing.T) {
	for _, tc := range []struct {
		name  string
		value int
		want  bool
	}{
		{name: "below one day", value: minWardenCredLifetimeSecs - 1},
		{name: "one day", value: minWardenCredLifetimeSecs, want: true},
		{name: "four hundred days", value: maxWardenCredLifetimeSecs, want: true},
		{name: "above four hundred days", value: maxWardenCredLifetimeSecs + 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := wardenCredLifetimeInRange(tc.value); got != tc.want {
				t.Fatalf("wardenCredLifetimeInRange(%d) = %v, want %v", tc.value, got, tc.want)
			}
		})
	}
}

func TestHandleAuthStatusApiAuthStatusGet(t *testing.T) {
	t.Run("a first-run server answers 200 with no password set and no factor required", func(t *testing.T) {
		_, h, _, _ := newAPITestStack(t)

		status, data := apiJSON(t, h, "GET", "/api/auth/status", "", "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"password_set": false, "mfa_required": false, "passkey_login_available": true, "display_language": "", "password_join_disabled": true})
	})

	t.Run("a claimed server answers 200 with the password set", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)

		status, data := apiJSON(t, h, "GET", "/api/auth/status", "", "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"password_set": true, "mfa_required": false, "passkey_login_available": true, "display_language": "en", "password_join_disabled": true})
	})

	t.Run("a station whose language was chosen answers it to the login wall", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"display_language":"zh"}`); status != 200 {
			t.Fatalf("PATCH settings: want 200, got %d (%v)", status, data)
		}

		status, data := apiJSON(t, h, "GET", "/api/auth/status", "", "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"password_set": true, "mfa_required": false, "passkey_login_available": true, "display_language": "zh", "password_join_disabled": true})
	})

	t.Run("an armed factor answers 200 with mfa_required true", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		apiTestArmMFA(t, api, d)

		status, data := apiJSON(t, h, "GET", "/api/auth/status", "", "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"password_set": true, "mfa_required": true, "passkey_login_available": true, "display_language": "en", "password_join_disabled": true})
	})

	t.Run("passkey sign-in is offered on a domain and on localhost at the listening port only, never on an IP address", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)

		for host, want := range map[string]bool{
			"localhost:8787":     true,
			"office.example.com": true,
			"localhost:9999":     false,
			"localhost:787":      false,
			"localhost:87":       false,
			"localhost":          false,
			"127.0.0.1:8787":     false,
		} {
			status, data := apiJSONAt(t, h, "GET", "/api/auth/status", host, "", "")
			if status != 200 {
				t.Fatalf("%s: want 200, got %d (%v)", host, status, data)
			}
			apiWantBody(t, data, map[string]any{"password_set": true, "mfa_required": false, "passkey_login_available": want, "display_language": "en", "password_join_disabled": true})
		}
	})

	t.Run("passkey join is offered only while enforce mode is on, the channel identity is loaded and the host can carry a passkey, passkey or not", func(t *testing.T) {
		off := map[string]any{"password_set": false, "mfa_required": false, "passkey_login_available": true, "display_language": "", "password_join_disabled": true}
		on := map[string]any{"password_set": false, "mfa_required": false, "passkey_login_available": true, "display_language": "", "password_join_disabled": true, "passkey_join_available": true}
		noIdentity := map[string]any{"password_set": false, "mfa_required": false, "passkey_login_available": true, "display_language": "", "password_join_disabled": true}
		ipHost := map[string]any{"password_set": false, "mfa_required": false, "passkey_login_available": false, "display_language": "", "password_join_disabled": true}

		st := enforceChannelStack(t)
		h := st.srv.Config.Handler
		status, data := apiJSONAt(t, h, "GET", "/api/auth/status", "office.example.com", "", "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, off)
		turnEnforceOn(t, st)
		_, data = apiJSONAt(t, h, "GET", "/api/auth/status", "office.example.com", "", "")
		apiWantBody(t, data, on)
		_, data = apiJSONAt(t, h, "GET", "/api/auth/status", "127.0.0.1:8787", "", "")
		apiWantBody(t, data, ipHost)
		if err := st.dal.inTx(func(tx *writeTx) error {
			return insertPasskeyOn(tx, Passkey{ID: "pk-000000000001", CredentialID: []byte("c"), RPID: "office.example.com",
				Origin: "https://office.example.com", PublicKey: []byte("k"), AttestationType: "none", Transports: "[]",
				Name: "n", CreatedTS: nowSecs()})
		}); err != nil {
			t.Fatal(err)
		}
		_, data = apiJSONAt(t, h, "GET", "/api/auth/status", "office.example.com", "", "")
		apiWantBody(t, data, on)

		bare := newEnforceStack(t)
		turnEnforceOn(t, bare)
		_, data = apiJSONAt(t, bare.srv.Config.Handler, "GET", "/api/auth/status", "office.example.com", "", "")
		apiWantBody(t, data, noIdentity)
	})
}

// apiTestStampBuild runs the rest of the test as a build stamped with version,
// the way bin/release links appVersion.
func apiTestStampBuild(t *testing.T, version string) {
	t.Helper()
	unstamped := appVersion
	appVersion = version
	t.Cleanup(func() { appVersion = unstamped })
}

func TestHandleActivateApiAuthActivatePost(t *testing.T) {
	t.Run("the claim token plus a long enough password answers 200 and a bearer owner token", func(t *testing.T) {
		_, h, _, claim := newAPITestStack(t)

		status, data := apiJSON(t, h, "POST", "/api/auth/activate", "",
			`{"password":"first-run-pass","claim_token":"`+claim+`","display_language":"zh"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"token":      apiAnyString,
			"token_type": "bearer",
			"expires_in": 86400,
			"owner_id":   "owner",
		})
	})

	for _, tc := range []struct {
		name       string
		version    string
		autoUpdate bool
	}{
		{"a release build's first claim stores the chosen display language and turns auto-update on, and both stay after a restart", "v1.4.0", true},
		{"a self-build's first claim stores the chosen display language and leaves auto-update off, and both stay after a restart", "0.0.0", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			apiTestStampBuild(t, tc.version)
			_, h, d, claim := newAPITestStack(t)
			_, data := apiJSON(t, h, "POST", "/api/auth/activate", "",
				`{"password":"first-run-pass","claim_token":"`+claim+`","display_language":"zh"}`)
			owner, _ := data["token"].(string)
			want := apiTestShippedSettings()
			want["updater_auto_update"] = tc.autoUpdate
			want["display_language"] = "zh"

			status, data := apiJSON(t, h, "GET", "/api/settings", owner, "")
			if status != 200 {
				t.Fatalf("want 200, got %d (%v)", status, data)
			}
			apiWantBody(t, data, want)

			_, restarted, _, _ := apiTestStackOn(t, d, true)
			status, data = apiJSON(t, restarted, "GET", "/api/settings", owner, "")
			if status != 200 {
				t.Fatalf("after the restart: want 200, got %d (%v)", status, data)
			}
			apiWantBody(t, data, want)
		})
	}

	t.Run("the new password answers 200 at the login door", func(t *testing.T) {
		_, h, _, claim := newAPITestStack(t)
		apiJSON(t, h, "POST", "/api/auth/activate", "",
			`{"password":"first-run-pass","claim_token":"`+claim+`","display_language":"zh"}`)

		status, data := apiJSON(t, h, "POST", "/api/login", "", `{"password":"first-run-pass"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"token":      apiAnyString,
			"token_type": "bearer",
			"expires_in": 86400,
			"owner_id":   "owner",
		})
	})

	t.Run("a request missing `claim_token` answers 422", func(t *testing.T) {
		_, h, _, _ := newAPITestStack(t)

		status, data := apiJSON(t, h, "POST", "/api/auth/activate", "",
			`{"password":"first-run-pass","display_language":"zh"}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "field required: claim_token")
	})

	for _, tc := range []struct {
		name, body, message string
	}{
		{"a request missing `display_language` answers 422", `{"password":"first-run-pass","claim_token":"CLAIM"}`, "field required: display_language"},
		{"an empty `display_language` answers 422", `{"password":"first-run-pass","claim_token":"CLAIM","display_language":""}`, "display_language must be one of zh, en"},
		{"a `display_language` other than zh or en answers 422", `{"password":"first-run-pass","claim_token":"CLAIM","display_language":"fr"}`, "display_language must be one of zh, en"},
	} {
		t.Run(tc.name+" and leaves the station unclaimed", func(t *testing.T) {
			_, h, _, claim := newAPITestStack(t)

			status, data := apiJSON(t, h, "POST", "/api/auth/activate", "", strings.ReplaceAll(tc.body, "CLAIM", claim))
			if status != 422 {
				t.Fatalf("want 422, got %d (%v)", status, data)
			}
			apiWantError(t, data, "validation_error", tc.message)
			_, data = apiJSON(t, h, "GET", "/api/auth/status", "", "")
			apiWantBody(t, data, map[string]any{"password_set": false, "mfa_required": false, "passkey_login_available": true, "display_language": "", "password_join_disabled": true})
		})
	}

	t.Run("a password under eight characters answers 422", func(t *testing.T) {
		_, h, _, claim := newAPITestStack(t)

		status, data := apiJSON(t, h, "POST", "/api/auth/activate", "",
			`{"password":"short","claim_token":"`+claim+`","display_language":"zh"}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "password must be at least 8 characters")
	})

	t.Run("setting a password on a claimed server answers 409, and auto-update the owner turned off stays off, also after a restart", func(t *testing.T) {
		apiTestStampBuild(t, "v1.4.0")
		_, h, d, owner := newAPITestServer(t)
		if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"updater_auto_update":false}`); status != 200 {
			t.Fatalf("turn auto-update off: want 200, got %d (%v)", status, data)
		}

		status, data := apiJSON(t, h, "POST", "/api/auth/activate", "",
			`{"password":"second-attempt","claim_token":"whatever","display_language":"zh"}`)
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict", "a password is already set")

		status, data = apiJSON(t, h, "GET", "/api/settings", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, apiTestShippedSettings())

		_, restarted, _, _ := apiTestStackOn(t, d, true)
		status, data = apiJSON(t, restarted, "GET", "/api/settings", owner, "")
		if status != 200 {
			t.Fatalf("after the restart: want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, apiTestShippedSettings())
	})

	t.Run("a claim token that does not match answers 401", func(t *testing.T) {
		_, h, _, _ := newAPITestStack(t)

		status, data := apiJSON(t, h, "POST", "/api/auth/activate", "",
			`{"password":"first-run-pass","claim_token":"not-the-claim-token","display_language":"zh"}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "invalid claim token")
	})

	t.Run("attempts beyond the in-flight cap answer 429 with a one-second Retry-After", func(t *testing.T) {
		api, h, _, _ := newAPITestStack(t)
		api.credentialFailureFloor = 2 * time.Second

		type answer struct {
			code       int
			retryAfter string
			body       string
		}
		answers := make(chan answer, 8)
		var wg sync.WaitGroup
		for i := 0; i < 8; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				req := httptest.NewRequest("POST", "/api/auth/activate",
					strings.NewReader(`{"password":"first-run-pass","claim_token":"wrong","display_language":"zh"}`))
				req.Header.Set("Content-Type", "application/json")
				rec := httptest.NewRecorder()
				h.ServeHTTP(rec, req)
				answers <- answer{rec.Code, rec.Header().Get("Retry-After"), rec.Body.String()}
			}()
		}
		wg.Wait()
		close(answers)
		throttled := 0
		for got := range answers {
			switch got.code {
			case 429:
				throttled++
				if got.retryAfter != "1" {
					t.Fatalf("Retry-After: want \"1\", got %q", got.retryAfter)
				}
				if got.body != `{"error":{"code":"client_error","message":"too many failed credential attempts; retry in 1s"}}` {
					t.Fatalf("throttled body: %q", got.body)
				}
			case 401:
				if got.body != `{"error":{"code":"unauthorized","message":"invalid claim token"}}` {
					t.Fatalf("refused body: %q", got.body)
				}
			default:
				t.Fatalf("want 401 or 429, got %d (%s)", got.code, got.body)
			}
		}
		if throttled != 4 {
			t.Fatalf("want 4 of 8 concurrent attempts refused for concurrency, got %d", throttled)
		}
	})

	for _, shape := range windowDALShapes {
		for _, refused := range []string{"auth.claim_token", "display.language", "updater.auto_update", "release_announce.floor"} {
			t.Run(shape+": a release build's claim whose "+refused+" write fails leaves no password behind, and the retry lands with the language stored and auto-update on", func(t *testing.T) {
				apiTestStampBuild(t, "v1.4.0")
				d, _, _ := windowDAL(t, shape)
				_, h, _, claim := apiTestStackOn(t, d, true)
				lift := windowRefuseSetting(t, d, refused)
				body := `{"password":"first-run-pass","claim_token":"` + claim + `","display_language":"zh"}`

				status, data := windowJSON(t, h, "POST", "/api/auth/activate", "", body)

				if status != http.StatusInternalServerError {
					t.Fatalf("want 500, got %d (%v)", status, data)
				}
				apiWantError(t, data, "internal_error", windowSettingWriteFails)
				windowWantSetting(t, d, "auth.password_hash", nil)
				windowWantSetting(t, d, "auth.claim_token", &claim)
				windowWantSetting(t, d, "display.language", nil)
				windowWantSetting(t, d, "updater.auto_update", nil)
				windowWantSetting(t, d, "release_announce.floor", nil)

				lift()
				status, data = windowJSON(t, h, "POST", "/api/auth/activate", "", body)
				if status != http.StatusOK {
					t.Fatalf("retry: want 200, got %d (%v)", status, data)
				}
				windowWantSetting(t, d, "auth.claim_token", nil)
				owner, _ := data["token"].(string)
				status, data = windowJSON(t, h, "GET", "/api/settings", owner, "")
				if status != http.StatusOK {
					t.Fatalf("settings: want 200, got %d (%v)", status, data)
				}
				want := apiTestShippedSettings()
				want["updater_auto_update"] = true
				want["display_language"] = "zh"
				apiWantBody(t, data, want)
			})
		}

		t.Run(shape+": a claim token replaced after the handler compared it sets no password", func(t *testing.T) {
			d, hook, path := windowDAL(t, shape)
			api, h, _, claim := apiTestStackOn(t, d, true)
			api.credentialFailureFloor = 5 * time.Millisecond
			hook.execAfterRead(t, path, "FROM setting WHERE key",
				`UPDATE setting SET value = 'a-claim-minted-meanwhile' WHERE key = 'auth.claim_token'`)

			status, data := windowJSON(t, h, "POST", "/api/auth/activate", "",
				`{"password":"first-run-pass","claim_token":"`+claim+`","display_language":"zh"}`)

			hook.wantFiredOnce(t)
			if status != http.StatusUnauthorized {
				t.Fatalf("want 401, got %d (%v)", status, data)
			}
			apiWantError(t, data, "unauthorized", "invalid claim token")
			windowWantSetting(t, d, "auth.password_hash", nil)
			newer := "a-claim-minted-meanwhile"
			windowWantSetting(t, d, "auth.claim_token", &newer)
		})
	}
}

func TestHandleChangePasswordApiAuthChangePasswordPost(t *testing.T) {
	t.Run("the current password plus a new one answers 200 and a fresh bearer owner token", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/auth/change-password", owner,
			`{"current_password":"`+apiTestOwnerPassword+`","new_password":"a-brand-new-pass"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"token":      apiAnyString,
			"token_type": "bearer",
			"expires_in": 86400,
			"owner_id":   "owner",
		})
	})

	t.Run("the new password answers 200 at the login door", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		apiJSON(t, h, "POST", "/api/auth/change-password", owner,
			`{"current_password":"`+apiTestOwnerPassword+`","new_password":"a-brand-new-pass"}`)

		status, data := apiJSON(t, h, "POST", "/api/login", "", `{"password":"a-brand-new-pass"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"token":      apiAnyString,
			"token_type": "bearer",
			"expires_in": 86400,
			"owner_id":   "owner",
		})
	})

	t.Run("a request missing `new_password` answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/auth/change-password", owner,
			`{"current_password":"`+apiTestOwnerPassword+`"}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "field required: new_password")
	})

	t.Run("a new password under eight characters answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/auth/change-password", owner,
			`{"current_password":"`+apiTestOwnerPassword+`","new_password":"short"}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "new_password must be at least 8 characters")
	})

	t.Run("a wrong current password answers 401", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/auth/change-password", owner,
			`{"current_password":"not-the-password","new_password":"a-brand-new-pass"}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "invalid password")
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/auth/change-password", "",
			`{"current_password":"x","new_password":"a-brand-new-pass"}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
	})

	t.Run("an authenticated admin_agent identity answers 403 because this row requires owner", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		admin := apiTestAgentToken(t, api, "mira", "")

		status, data := apiJSON(t, h, "POST", "/api/auth/change-password", admin,
			`{"current_password":"x","new_password":"a-brand-new-pass"}`)
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
	})

	for _, shape := range windowDALShapes {
		t.Run(shape+": a change whose timestamp fails to land keeps the old password, and the retry lands", func(t *testing.T) {
			d, _, _ := windowDAL(t, shape)
			_, h, _, owner := newAPITestServerOn(t, d)
			before := windowSettingNow(t, d, "auth.password_hash")
			lift := windowRefuseSetting(t, d, "auth.password_changed_at")
			body := `{"current_password":"` + apiTestOwnerPassword + `","new_password":"a-brand-new-pass"}`

			status, data := windowJSON(t, h, "POST", "/api/auth/change-password", owner, body)

			if status != http.StatusInternalServerError {
				t.Fatalf("want 500, got %d (%v)", status, data)
			}
			apiWantError(t, data, "internal_error", windowSettingWriteFails)
			windowWantSetting(t, d, "auth.password_hash", before)
			windowWantSetting(t, d, "auth.password_changed_at", nil)

			lift()
			if status, data := windowJSON(t, h, "POST", "/api/auth/change-password", owner, body); status != http.StatusOK {
				t.Fatalf("retry with the old password: want 200, got %d (%v)", status, data)
			}
		})
	}
}

func TestWriteOwnerToken(t *testing.T) {
	t.Run("writes a verifiable owner token with the requested expiry", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		now, ttl := int64(1700000000), int64(3600)
		rec := httptest.NewRecorder()

		api.writeOwnerToken(rec, httptest.NewRequest("POST", "/api/login", nil), ttl, now)
		if rec.Code != 200 {
			t.Fatalf("want 200, got %d (%s)", rec.Code, rec.Body.String())
		}
		var body map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode token response: %v", err)
		}
		apiWantBody(t, body, map[string]any{
			"token":      apiAnyString,
			"token_type": "bearer",
			"expires_in": float64(ttl),
			"owner_id":   wireOwnerID,
		})
		token, _ := body["token"].(string)
		claims, err := verifyJWT(token, api.keys.signingSecret(), now)
		if err != nil {
			t.Fatalf("verify owner token: %v", err)
		}
		apiWantValue(t, "claims", any(claims), any(map[string]any{
			"sub": wireOwnerID, "scope": "owner", "iat": float64(now), "exp": float64(now + ttl),
		}))
	})

	t.Run("refuses to mint when the signing key is absent", func(t *testing.T) {
		api, _, _, _ := newAPITestStackWithoutSigningSecret(t)
		rec := httptest.NewRecorder()

		api.writeOwnerToken(rec, httptest.NewRequest("POST", "/api/login", nil), 3600, 1700000000)
		if rec.Code != 401 {
			t.Fatalf("want 401, got %d (%s)", rec.Code, rec.Body.String())
		}
		var body map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode error response: %v", err)
		}
		apiWantError(t, body, "unauthorized", "auth not configured")
	})
}

func TestHandleGetSettingsApiSettingsGet(t *testing.T) {
	t.Run("a claimed server answers 200 with the shipped defaults", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "GET", "/api/settings", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, apiTestShippedSettings())
	})

	for _, tc := range []struct {
		name   string
		stored *string
		want   bool
	}{
		{"never set", nil, false},
		{"stored false", apiTestStrPtr("false"), false},
		{"stored true", apiTestStrPtr("true"), true},
	} {
		t.Run("a station claimed before upgrading to a release build, with auto-update "+tc.name+", reports it after the upgrade", func(t *testing.T) {
			apiTestStampBuild(t, "v1.4.0")
			d := newAPITestDAL(t)
			phc, err := hashPassword(apiTestOwnerPassword)
			if err != nil {
				t.Fatalf("hashPassword: %v", err)
			}
			if err := d.PutSetting("auth.password_hash", phc); err != nil {
				t.Fatalf("PutSetting: %v", err)
			}
			if tc.stored != nil {
				if err := d.PutSetting("updater.auto_update", *tc.stored); err != nil {
					t.Fatalf("PutSetting: %v", err)
				}
			}

			_, h, _, _ := apiTestStackOn(t, d, true)
			_, login := apiJSON(t, h, "POST", "/api/login", "", `{"password":"`+apiTestOwnerPassword+`"}`)
			owner, _ := login["token"].(string)
			status, data := apiJSON(t, h, "GET", "/api/settings", owner, "")
			if status != 200 {
				t.Fatalf("want 200, got %d (%v)", status, data)
			}
			want := apiTestShippedSettings()
			want["updater_auto_update"] = tc.want
			want["display_language"] = ""
			apiWantBody(t, data, want)
		})
	}

	t.Run("a station with a saved retain of five reads five", func(t *testing.T) {
		d := newAPITestDAL(t)
		if err := d.PutSetting(settingBackupRetain, "5"); err != nil {
			t.Fatalf("PutSetting: %v", err)
		}
		_, h, _, owner := newAPITestServerOn(t, d)

		status, data := apiJSON(t, h, "GET", "/api/settings", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		want := apiTestShippedSettings()
		want["backup_retain"] = 5
		apiWantBody(t, data, want)
	})

	t.Run("a station following a set reads the set's day parts as this build ships them, and one following a set this build does not ship reads as its own stored schedule", func(t *testing.T) {
		_, _, d, owner := newAPITestServer(t)
		older := `[{"start":"07:00","theme":"modern-office-desk-day"},{"start":"19:00","theme":"modern-office-desk-night"}]`
		if err := d.PutSetting("display.theme_schedule", older); err != nil {
			t.Fatalf("PutSetting: %v", err)
		}
		_, restarted, _, _ := apiTestStackOn(t, d, true)
		_, data := apiJSON(t, restarted, "GET", "/api/settings", owner, "")
		apiWantBody(t, data, apiTestShippedSettings())

		if err := d.PutSetting("display.theme_set", "retired"); err != nil {
			t.Fatalf("PutSetting: %v", err)
		}
		_, restarted, _, _ = apiTestStackOn(t, d, true)
		_, data = apiJSON(t, restarted, "GET", "/api/settings", owner, "")
		want := apiTestShippedSettings()
		want["display_theme_set"] = ""
		want["display_theme_schedule"] = []any{
			map[string]any{"start": "07:00", "theme": "modern-office-desk-day"},
			map[string]any{"start": "19:00", "theme": "modern-office-desk-night"},
		}
		apiWantBody(t, data, want)
	})

	// T-921: the Christmas octopus themes and sets were built-in from #840 until the Owner made
	// them seasonal only. A station that picked one in between keeps reading and writing its
	// settings; it can move off them, but cannot pick them again.
	t.Run("a station that picked a Christmas octopus set or theme while it was built-in reads them as stored, the set as \"\", can switch away, and cannot pick them again", func(t *testing.T) {
		_, _, d, owner := newAPITestServer(t)
		octopus := `[{"start":"06:00","theme":"octopus-advent-b-morning"},{"start":"11:30","theme":"octopus-advent-b-noon"},{"start":"16:00","theme":"octopus-advent-b-dusk"},{"start":"18:30","theme":"octopus-advent-b-night"}]`
		for key, value := range map[string]string{
			"display.theme":          "octopus-advent-b-morning",
			"display.theme_schedule": octopus,
			"display.theme_set":      "octopus-advent-b",
		} {
			if err := d.PutSetting(key, value); err != nil {
				t.Fatalf("PutSetting %s: %v", key, err)
			}
		}
		_, h, _, _ := apiTestStackOn(t, d, true)

		status, data := apiJSON(t, h, "GET", "/api/settings", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		want := apiTestShippedSettings()
		want["display_theme"] = "octopus-advent-b-morning"
		want["display_theme_set"] = ""
		want["display_theme_schedule"] = []any{
			map[string]any{"start": "06:00", "theme": "octopus-advent-b-morning"},
			map[string]any{"start": "11:30", "theme": "octopus-advent-b-noon"},
			map[string]any{"start": "16:00", "theme": "octopus-advent-b-dusk"},
			map[string]any{"start": "18:30", "theme": "octopus-advent-b-night"},
		}
		apiWantBody(t, data, want)

		if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"display_wide":true}`); status != 200 {
			t.Fatalf("an unrelated patch: want 200, got %d (%v)", status, data)
		}
		for _, tc := range []struct{ body, want string }{
			{`{"display_theme":"octopus-advent-g-night"}`, displayThemeRefusal},
			{`{"display_theme_set":"octopus-advent-g"}`, themeSetUnknownRefusal("octopus-advent-g")},
			{`{"display_theme_schedule":` + octopus + `}`, `display_theme_schedule theme must be a built-in theme id or an existing custom theme id: "octopus-advent-b-morning"`},
		} {
			status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, tc.body)
			if status != 422 {
				t.Fatalf("%s: want 422, got %d (%v)", tc.body, status, data)
			}
			if msg := apiErrorMessage(t, data); !strings.Contains(msg, tc.want) {
				t.Fatalf("%s: message %q, want it to contain %q", tc.body, msg, tc.want)
			}
		}

		status, data = apiJSON(t, h, "PATCH", "/api/settings", owner, `{"display_theme_set":"officraft-illustrated","display_theme":"office"}`)
		if status != 200 {
			t.Fatalf("switch away: want 200, got %d (%v)", status, data)
		}
		_, data = apiJSON(t, h, "GET", "/api/settings", owner, "")
		want = apiTestShippedSettings()
		want["display_wide"] = true
		want["display_theme"] = "office"
		apiWantBody(t, data, want)
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)

		status, data := apiJSON(t, h, "GET", "/api/settings", "", "")
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
	})

	t.Run("an authenticated agent identity answers 403 because this row requires admin_agent", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")

		status, data := apiJSON(t, h, "GET", "/api/settings", agent, "")
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
	})

	t.Run("an authenticated admin_agent identity answers 200", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		admin := apiTestAgentToken(t, api, "mira", "")

		status, data := apiJSON(t, h, "GET", "/api/settings", admin, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, apiTestShippedSettings())
	})
}

func apiTestSettingsFrame(seq int, trigger string) map[string]any {
	return map[string]any{
		"seq":   seq,
		"topic": "settings",
		"op":    "patch",
		"data": map[string]any{
			"entity":  "settings",
			"key":     "owner",
			"epoch":   seq,
			"deleted": false,
			"payload": nil,
		},
		"ts":      apiAnyNumber,
		"trigger": trigger,
	}
}

func TestHandleUpdateSettingsApiSettingsPatch(t *testing.T) {
	t.Run("a patch of every numeric knob answers 200 with the new values", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{
			"owner_token_ttl":43200,
			"agent_token_ttl":2592000,
			"notice_pct":45,
			"handover_pct":80,
			"codex_notice_round":4,
			"codex_compaction_threshold":6,
			"monitoring_refresh_seconds":30,
			"accelerated_grace_secs":90,
			"reassign_handover_timeout_secs":600,
			"runtime_login_check_interval_secs":60,
			"runtime_login_recheck_interval_secs":120,
			"disk_usage_interval_secs":86400,
			"warden_credential_lifetime_secs":864000,
			"outsource_max_parallel":-1,
			"task_due_soon_lead_minutes":90,
			"doc_cap_chars_duty":2000,
			"doc_cap_chars_insight":20000,
			"doc_cap_chars_manual_sop":20000,
			"doc_cap_chars_system_interaction":70000,
			"doc_cap_chars_boot_sequence":20000,
			"doc_cap_chars_offboard":20000,
			"chat_budget_chars":9000,
			"step_note_cap_chars":20000,
			"backup_retain":9,
			"backup_interval_secs":21600,
			"updater_check_interval_secs":3600
		}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		want := apiTestShippedSettings()
		want["owner_token_ttl"] = 43200
		want["agent_token_ttl"] = 2592000
		want["notice_pct"] = 45
		want["handover_pct"] = 80
		want["codex_notice_round"] = 4
		want["codex_compaction_threshold"] = 6
		want["monitoring_refresh_seconds"] = 30
		want["accelerated_grace_secs"] = 90
		want["reassign_handover_timeout_secs"] = 600
		want["runtime_login_check_interval_secs"] = 60
		want["runtime_login_recheck_interval_secs"] = 120
		want["disk_usage_interval_secs"] = 86400
		want["warden_credential_lifetime_secs"] = 864000
		want["outsource_max_parallel"] = -1
		want["task_due_soon_lead_minutes"] = 90
		want["doc_cap_chars_duty"] = 2000
		want["doc_cap_chars_insight"] = 20000
		want["doc_cap_chars_manual_sop"] = 20000
		want["doc_cap_chars_system_interaction"] = 70000
		want["doc_cap_chars_boot_sequence"] = 20000
		want["doc_cap_chars_offboard"] = 20000
		want["chat_budget_chars"] = 9000
		want["step_note_cap_chars"] = 20000
		want["backup_retain"] = 9
		want["backup_interval_secs"] = 21600
		want["updater_check_interval_secs"] = 3600
		apiWantBody(t, data, want)
	})

	t.Run("under a restart on the same database, the patched login, disk-usage, backup and update-check intervals, auto-update and developer mode turned on, the due-soon lead, the seasonal-theme opt-out, the external card look and the theme schedule sorted by start are still reported", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner,
			`{"runtime_login_check_interval_secs":600,"runtime_login_recheck_interval_secs":45,"disk_usage_interval_secs":600,"backup_interval_secs":3600,"updater_check_interval_secs":60,"updater_auto_update":true,"developer_mode":true,"task_due_soon_lead_minutes":43200,"display_seasonal_theme":false,"external_card_look":"pastel",
			"display_theme_schedule":[{"start":"18:30","theme":"dusk"},{"start":"00:00","theme":"office"},{"start":"07:05","theme":"office-light"}]}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		patched := apiTestShippedSettings()
		patched["runtime_login_check_interval_secs"] = 600
		patched["runtime_login_recheck_interval_secs"] = 45
		patched["disk_usage_interval_secs"] = 600
		patched["backup_interval_secs"] = 3600
		patched["updater_check_interval_secs"] = 60
		patched["updater_auto_update"] = true
		patched["developer_mode"] = true
		patched["task_due_soon_lead_minutes"] = 43200
		patched["display_seasonal_theme"] = false
		patched["external_card_look"] = "pastel"
		patched["display_theme_set"] = ""
		patched["display_theme_schedule"] = []any{
			map[string]any{"start": "00:00", "theme": "office"},
			map[string]any{"start": "07:05", "theme": "office-light"},
			map[string]any{"start": "18:30", "theme": "dusk"},
		}
		apiWantBody(t, data, patched)

		_, restarted, _, _ := apiTestStackOn(t, d, true)
		status, data = apiJSON(t, restarted, "GET", "/api/settings", owner, "")
		if status != 200 {
			t.Fatalf("want 200 after the restart, got %d (%v)", status, data)
		}
		want := apiTestShippedSettings()
		want["runtime_login_check_interval_secs"] = 600
		want["runtime_login_recheck_interval_secs"] = 45
		want["disk_usage_interval_secs"] = 600
		want["backup_interval_secs"] = 3600
		want["updater_check_interval_secs"] = 60
		want["updater_auto_update"] = true
		want["developer_mode"] = true
		want["task_due_soon_lead_minutes"] = 43200
		want["display_seasonal_theme"] = false
		want["external_card_look"] = "pastel"
		want["display_theme_set"] = ""
		want["display_theme_schedule"] = []any{
			map[string]any{"start": "00:00", "theme": "office"},
			map[string]any{"start": "07:05", "theme": "office-light"},
			map[string]any{"start": "18:30", "theme": "dusk"},
		}
		apiWantBody(t, data, want)
	})

	t.Run("a changed task_due_soon_lead_minutes fans one owner-only task delta and one settings delta, and an unchanged one fans none", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")
		agent := apiTestListen(t, api, "kip")

		if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"task_due_soon_lead_minutes":3}`); status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"task_due_soon_lead_minutes":3}`); status != 200 {
			t.Fatalf("repeat: want 200, got %d (%v)", status, data)
		}
		dashboard.wantFrames(map[string]any{
			"seq":   1,
			"topic": "task",
			"op":    "patch",
			"data": map[string]any{
				"entity":  "task",
				"key":     "owner::task.due_soon_lead_minutes",
				"epoch":   1,
				"deleted": false,
				"payload": nil,
			},
			"ts":      apiAnyNumber,
			"trigger": "owner",
		}, apiTestSettingsFrame(2, "owner"))
		agent.wantFrames()
	})

	t.Run("a patch of every text and toggle knob answers 200 with the new values and fans one owner-only settings delta", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")
		agent := apiTestListen(t, api, "kip")

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{
			"updater_receive_beta":true,
			"updater_auto_update":true,
			"developer_mode":true,
			"owner_name":"  Eva  ",
			"push_contact_email":"  eva@example.com  ",
			"display_theme":"modern-office-desk-night",
			"display_theme_schedule":[{"start":"07:00","theme":"modern-office-desk-dusk"},{"start":"19:00","theme":"office-light"}],
			"display_language":"en",
			"display_wide":true,
			"display_seasonal_theme":false,
			"external_card_look":"pastel",
			"suggested_replies_reply_card":["  yes  ","","no"],
			"suggested_replies_task_message":["on it"]
		}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		want := apiTestShippedSettings()
		want["updater_receive_beta"] = true
		want["updater_auto_update"] = true
		want["developer_mode"] = true
		want["owner_name"] = "Eva"
		want["push_contact_email"] = "eva@example.com"
		want["display_theme"] = "modern-office-desk-night"
		want["display_theme_set"] = ""
		want["display_theme_schedule"] = []any{
			map[string]any{"start": "07:00", "theme": "modern-office-desk-dusk"},
			map[string]any{"start": "19:00", "theme": "office-light"},
		}
		want["display_language"] = "en"
		want["display_wide"] = true
		want["display_seasonal_theme"] = false
		want["external_card_look"] = "pastel"
		want["suggested_replies_reply_card"] = []any{"yes", "no"}
		want["suggested_replies_task_message"] = []any{"on it"}
		apiWantBody(t, data, want)
		dashboard.wantFrames(apiTestSettingsFrame(1, "owner"))
		agent.wantFrames()
	})

	t.Run("an empty patch answers 200 leaving every value alone and fans no settings delta", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, apiTestShippedSettings())
		dashboard.wantFrames()
	})

	t.Run("an explicitly empty suggested-reply list or theme schedule answers 200 and clears it", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		apiJSON(t, h, "PATCH", "/api/settings", owner, `{"suggested_replies_reply_card":["yes"],
			"display_theme_schedule":[{"start":"08:00","theme":"office-light"},{"start":"20:00","theme":"office"}]}`)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner,
			`{"suggested_replies_reply_card":[],"display_theme_schedule":[]}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		want := apiTestShippedSettings()
		want["display_theme_schedule"] = []any{}
		want["display_theme_set"] = ""
		apiWantBody(t, data, want)
	})

	t.Run("a display_theme_set id replaces the schedule with that set's day parts and is remembered, also under a restart", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiJSON(t, h, "PATCH", "/api/settings", owner,
			`{"display_theme_schedule":[{"start":"08:00","theme":"office-light"},{"start":"20:00","theme":"office"}]}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"display_theme_set":" officraft-illustrated "}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, apiTestShippedSettings())
		dashboard.wantFrames(apiTestSettingsFrame(2, "owner"))
		windowWantSetting(t, d, "display.theme_schedule", ptrTo(illustratedDefaultSchedule00136))

		_, restarted, _, _ := apiTestStackOn(t, d, true)
		_, data = apiJSON(t, restarted, "GET", "/api/settings", owner, "")
		apiWantBody(t, data, apiTestShippedSettings())
	})

	t.Run(`a display_theme_set of "" keeps the schedule it followed as the owner's own`, func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"display_theme_set":""}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		want := apiTestShippedSettings()
		want["display_theme_set"] = ""
		apiWantBody(t, data, want)
		windowWantSetting(t, d, "display.theme_set", ptrTo(""))
		windowWantSetting(t, d, "display.theme_schedule", ptrTo(illustratedDefaultSchedule00136))

		if err := d.PutSetting("display.theme_set", "retired"); err != nil {
			t.Fatalf("PutSetting: %v", err)
		}
		_, restarted, _, _ := apiTestStackOn(t, d, true)
		if status, data := apiJSON(t, restarted, "PATCH", "/api/settings", owner, `{"display_theme_set":""}`); status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		windowWantSetting(t, d, "display.theme_set", ptrTo(""))
	})

	t.Run("clearing the owner name and the other text knobs answers 200 with them empty", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		apiJSON(t, h, "PATCH", "/api/settings", owner, `{"owner_name":"Eva"}`)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner,
			`{"owner_name":"","push_contact_email":"","display_theme":"","display_language":""}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		want := apiTestShippedSettings()
		want["display_theme"] = ""
		want["display_language"] = ""
		apiWantBody(t, data, want)
	})

	t.Run("an owner_token_ttl outside the whitelist answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"owner_token_ttl":99}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "owner_token_ttl must be one of 43200, 86400, 604800, 2592000 seconds")
	})

	t.Run("an agent_token_ttl outside the whitelist answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"agent_token_ttl":99}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "agent_token_ttl must be one of 43200, 86400, 604800, 2592000 seconds")
	})

	t.Run("a handover_pct outside its range answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"handover_pct":39}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "handover_pct must be between 40 and 90")
	})

	t.Run("a notice_pct outside its range answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"notice_pct":90}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "notice_pct must be between 1 and 89")
	})

	t.Run("a codex_compaction_threshold outside its range answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"codex_compaction_threshold":11}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "codex_compaction_threshold must be between 1 and 10")
	})

	t.Run("a codex_notice_round outside its range answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"codex_notice_round":11}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "codex_notice_round must be between 1 and 10")
	})

	t.Run("a notice_pct that does not land before handover_pct answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner,
			`{"notice_pct":60,"handover_pct":60}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "notice_pct must be strictly below handover_pct")
	})

	t.Run("a codex_notice_round that does not land before the threshold answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner,
			`{"codex_notice_round":5,"codex_compaction_threshold":5}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "codex_notice_round must be strictly below codex_compaction_threshold")
	})

	t.Run("a monitoring_refresh_seconds outside its range answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"monitoring_refresh_seconds":61}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "monitoring_refresh_seconds must be between 1 and 60")
	})

	t.Run("an accelerated_grace_secs outside its range answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"accelerated_grace_secs":9}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "accelerated_grace_secs must be between 10 and 3600 seconds")
	})

	t.Run("a reassign_handover_timeout_secs outside its range answers 422 and writes nothing", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)

		for _, body := range []string{`{"reassign_handover_timeout_secs":59}`, `{"reassign_handover_timeout_secs":86401}`} {
			status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, body)
			if status != 422 {
				t.Fatalf("%s: want 422, got %d (%v)", body, status, data)
			}
			apiWantError(t, data, "validation_error", "reassign_handover_timeout_secs must be between 60 and 86400 seconds")
		}
		if stored, err := d.GetSetting(settingReassignHandoverTimeoutSecs); err != nil || stored != nil {
			t.Fatalf("a refused value must not be stored, got %v %v", stored, err)
		}
		_, served := apiJSON(t, h, "GET", "/api/settings", owner, "")
		apiWantBody(t, served, apiTestShippedSettings())
	})

	t.Run("a runtime_login_check_interval_secs or runtime_login_recheck_interval_secs outside its range answers 422 and writes nothing", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)

		for _, field := range []string{"runtime_login_check_interval_secs", "runtime_login_recheck_interval_secs"} {
			for _, value := range []string{"29", "3601"} {
				body := `{"` + field + `":` + value + `}`
				status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, body)
				if status != 422 {
					t.Fatalf("%s: want 422, got %d (%v)", body, status, data)
				}
				apiWantError(t, data, "validation_error", field+" must be between 30 and 3600 seconds")
			}
		}
		for _, key := range []string{settingRuntimeLoginCheckIntervalSecs, settingRuntimeLoginRecheckIntervalSecs} {
			if stored, err := d.GetSetting(key); err != nil || stored != nil {
				t.Fatalf("%s: a refused value must not be stored, got %v %v", key, stored, err)
			}
		}
		_, served := apiJSON(t, h, "GET", "/api/settings", owner, "")
		apiWantBody(t, served, apiTestShippedSettings())
	})

	t.Run("a log_keep_days outside 1..365 answers 422 and writes nothing; 1 and 365 are kept and read back", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)

		for _, value := range []string{"0", "366", "-1"} {
			body := `{"log_keep_days":` + value + `}`
			status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, body)
			if status != 422 {
				t.Fatalf("%s: want 422, got %d (%v)", body, status, data)
			}
			apiWantError(t, data, "validation_error", "log_keep_days must be between 1 and 365 days")
		}
		if stored, err := d.GetSetting(settingLogKeepDays); err != nil || stored != nil {
			t.Fatalf("a refused value must not be stored, got %v %v", stored, err)
		}
		for _, days := range []int{1, 365} {
			if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"log_keep_days":`+strconv.Itoa(days)+`}`); status != 200 {
				t.Fatalf("%d: want 200, got %d (%v)", days, status, data)
			}
			_, served := apiJSON(t, h, "GET", "/api/settings", owner, "")
			want := apiTestShippedSettings()
			want["log_keep_days"] = days
			apiWantBody(t, served, want)
		}
	})

	t.Run("a disk_usage_interval_secs outside 600..86400 answers 422 and writes nothing", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)

		for _, value := range []string{"599", "86401"} {
			body := `{"disk_usage_interval_secs":` + value + `}`
			status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, body)
			if status != 422 {
				t.Fatalf("%s: want 422, got %d (%v)", body, status, data)
			}
			apiWantError(t, data, "validation_error", "disk_usage_interval_secs must be between 600 and 86400 seconds")
		}
		if stored, err := d.GetSetting(settingDiskUsageIntervalSecs); err != nil || stored != nil {
			t.Fatalf("a refused value must not be stored, got %v %v", stored, err)
		}
		_, served := apiJSON(t, h, "GET", "/api/settings", owner, "")
		apiWantBody(t, served, apiTestShippedSettings())
	})

	t.Run("an updater_check_interval_secs outside 60..3600 answers 422 and writes nothing", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)

		for _, value := range []string{"59", "3601"} {
			body := `{"updater_check_interval_secs":` + value + `}`
			status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, body)
			if status != 422 {
				t.Fatalf("%s: want 422, got %d (%v)", body, status, data)
			}
			apiWantError(t, data, "validation_error", "updater_check_interval_secs must be between 60 and 3600 seconds")
		}
		if stored, err := d.GetSetting("updater.check_interval_secs"); err != nil || stored != nil {
			t.Fatalf("a refused value must not be stored, got %v %v", stored, err)
		}
		_, served := apiJSON(t, h, "GET", "/api/settings", owner, "")
		apiWantBody(t, served, apiTestShippedSettings())
	})

	t.Run("a task_due_soon_lead_minutes outside 1..43200 answers 422 and writes nothing", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)

		for _, value := range []string{"0", "43201"} {
			body := `{"task_due_soon_lead_minutes":` + value + `}`
			status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, body)
			if status != 422 {
				t.Fatalf("%s: want 422, got %d (%v)", body, status, data)
			}
			apiWantError(t, data, "validation_error", "task_due_soon_lead_minutes must be between 1 and 43200 minutes (30 days)")
		}
		if stored, err := d.GetSetting("task.due_soon_lead_minutes"); err != nil || stored != nil {
			t.Fatalf("a refused value must not be stored, got %v %v", stored, err)
		}
		_, served := apiJSON(t, h, "GET", "/api/settings", owner, "")
		apiWantBody(t, served, apiTestShippedSettings())
	})

	t.Run("an outsource_max_parallel outside its range answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"outsource_max_parallel":21}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "outsource_max_parallel must be between -1 and 20 (-1 = unlimited)")
	})

	t.Run("a warden_credential_lifetime_secs outside its range answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner,
			`{"warden_credential_lifetime_secs":3600}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "warden_credential_lifetime_secs must be between 86400 and 34560000 seconds "+
			"(one day through 400 days) — a warden renews at two thirds of the lifetime, so the "+
			"remaining third is the window an offline machine has to get a replacement, and below "+
			"a day that window stops surviving a working day of downtime")
	})

	t.Run("a document cap below the shared floor answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"doc_cap_chars_insight":99}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "doc_cap_chars_insight must be between 100 and 250000 characters — "+
			"a lowered cap binds the next write only; stored content over it is never truncated and still reads back")
	})

	t.Run("a chat_budget_chars outside its range answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"chat_budget_chars":13001}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "chat_budget_chars must be between 1000 and 13000 characters")
	})

	t.Run("a step_note_cap_chars outside its range answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"step_note_cap_chars":999}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "step_note_cap_chars must be between 1000 and 100000 characters")
	})

	t.Run("a backup_retain outside its range answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"backup_retain":21}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "backup_retain must be between 1 and 20 backups per pool")
	})

	t.Run("a backup_interval_secs outside 1 hour to 7 days answers 422 and keeps the saved interval", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		for _, body := range []string{`{"backup_interval_secs":3599}`, `{"backup_interval_secs":604801}`} {
			status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, body)
			if status != 422 {
				t.Fatalf("%s: want 422, got %d (%v)", body, status, data)
			}
			apiWantError(t, data, "validation_error", "backup_interval_secs must be between 3600 and 604800 seconds (1 hour to 7 days)")
		}
		_, data := apiJSON(t, h, "GET", "/api/settings", owner, "")
		apiWantBody(t, data, apiTestShippedSettings())
	})

	t.Run("an owner_name over the character cap answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner,
			`{"owner_name":"`+strings.Repeat("x", 81)+`"}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "owner_name must be at most 80 characters")
	})

	t.Run("an owner_avatar_url answers 422 and leaves the owner's avatar as it was", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		existing := apiTestPutOwnerAvatar(t, h, owner, apiTestPNGBytes)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"owner_avatar_url":""}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		_, settings := apiJSON(t, h, "GET", "/api/settings", owner, "")
		apiWantValue(t, "owner_avatar_url", settings["owner_avatar_url"], existing)
	})

	t.Run("a push_contact_email that is not an address answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner,
			`{"push_contact_email":"not-an-address"}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "push_contact_email must be an email address like name@example.com")
	})

	t.Run("a display_theme nothing defines, the frontend's built-in seasonal theme included, answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		for _, theme := range []string{"midnight", "halloween-2026"} {
			status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"display_theme":"`+theme+`"}`)
			if status != 422 {
				t.Fatalf("%s: want 422, got %d (%v)", theme, status, data)
			}
			apiWantError(t, data, "validation_error", `display_theme must be "", a built-in theme id, or an existing custom theme id`)
		}
	})

	t.Run("a display_theme_schedule breaking a rule answers 422 naming it, writes nothing, leaves developer mode off and fans no settings delta", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		dashboard := apiTestListen(t, api, "")
		const countRefusal = "display_theme_schedule must have 0 entries, or 2 to 6"
		for _, tc := range []struct {
			name, schedule, want string
		}{
			{"one entry", `[{"start":"08:00","theme":"office"}]`, countRefusal},
			{"seven entries", `[{"start":"01:00","theme":"office"},{"start":"02:00","theme":"office"},{"start":"03:00","theme":"office"},{"start":"04:00","theme":"office"},{"start":"05:00","theme":"office"},{"start":"06:00","theme":"office"},{"start":"07:00","theme":"office"}]`, countRefusal},
			{"hour 24", `[{"start":"24:00","theme":"office"},{"start":"08:00","theme":"dusk"}]`, `display_theme_schedule start must be HH:MM, 00:00 through 23:59: "24:00"`},
			{"minute 60", `[{"start":"07:60","theme":"office"},{"start":"08:00","theme":"dusk"}]`, `display_theme_schedule start must be HH:MM, 00:00 through 23:59: "07:60"`},
			{"one-digit hour", `[{"start":"8:00","theme":"office"},{"start":"09:00","theme":"dusk"}]`, `display_theme_schedule start must be HH:MM, 00:00 through 23:59: "8:00"`},
			{"seconds", `[{"start":"08:00:00","theme":"office"},{"start":"09:00","theme":"dusk"}]`, `display_theme_schedule start must be HH:MM, 00:00 through 23:59: "08:00:00"`},
			{"missing start", `[{"theme":"office"},{"start":"09:00","theme":"dusk"}]`, `display_theme_schedule start must be HH:MM, 00:00 through 23:59: ""`},
			{"repeated start", `[{"start":"08:00","theme":"office"},{"start":"08:00","theme":"dusk"}]`, `display_theme_schedule starts must be unique: "08:00" appears twice`},
			{"empty theme", `[{"start":"08:00","theme":""},{"start":"09:00","theme":"dusk"}]`, "display_theme_schedule theme must not be empty"},
			{"theme nothing defines", `[{"start":"08:00","theme":"office"},{"start":"09:00","theme":"midnight"}]`, `display_theme_schedule theme must be a built-in theme id or an existing custom theme id: "midnight"`},
			{"the frontend's seasonal theme", `[{"start":"08:00","theme":"halloween-2026"},{"start":"09:00","theme":"dusk"}]`, `display_theme_schedule theme must be a built-in theme id or an existing custom theme id: "halloween-2026"`},
		} {
			t.Run(tc.name, func(t *testing.T) {
				status, data := apiJSON(t, h, "PATCH", "/api/settings", owner,
					`{"owner_name":"Harbor Yard","developer_mode":true,"display_theme_schedule":`+tc.schedule+`}`)
				if status != 422 {
					t.Fatalf("want 422, got %d (%v)", status, data)
				}
				apiWantError(t, data, "validation_error", tc.want)
				windowWantSetting(t, d, "display.theme_schedule", ptrTo(illustratedDefaultSchedule00136))
				windowWantSetting(t, d, "owner.name", nil)
				windowWantSetting(t, d, settingDeveloperMode, nil)
			})
		}
		_, served := apiJSON(t, h, "GET", "/api/settings", owner, "")
		apiWantBody(t, served, apiTestShippedSettings())
		dashboard.wantFrames()
	})

	t.Run("a display_theme_set that is not a listed set, or one sent with display_theme_schedule, answers 422 naming the rule, writes nothing and fans no settings delta", func(t *testing.T) {
		apiTestThemeSets(t, builtinThemeSets[0], ThemeSetDTO{
			Id:       "dusk-desk",
			Name:     ThemeSetNameDTO{Zh: "黃昏桌", En: "Dusk desk"},
			DayParts: []ThemeScheduleEntryDTO{{Start: "07:00", Theme: "office"}, {Start: "17:00", Theme: "dusk"}},
		})
		api, h, d, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")
		for _, tc := range []struct{ name, body, want string }{
			{"an id no set carries", `{"display_theme_set":"harbour"}`,
				`display_theme_set must be "" or a theme set id list_theme_sets lists: "harbour"`},
			{"a set whose theme does not exist", `{"display_theme_set":"dusk-desk"}`,
				`display_theme_set must be "" or a theme set id list_theme_sets lists: "dusk-desk"`},
			{"a set id with a schedule", `{"display_theme_set":"office","display_theme_schedule":[{"start":"08:00","theme":"office-light"},{"start":"20:00","theme":"office"}]}`,
				"display_theme_set and display_theme_schedule cannot be sent together: a theme set brings its own schedule"},
			{"an empty set id with a schedule", `{"display_theme_set":"","display_theme_schedule":[]}`,
				"display_theme_set and display_theme_schedule cannot be sent together: a theme set brings its own schedule"},
			{"a set id with a malformed schedule", `{"display_theme_set":"office","display_theme_schedule":[{"start":"25:00","theme":"office"}]}`,
				"display_theme_set and display_theme_schedule cannot be sent together: a theme set brings its own schedule"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, tc.body)
				if status != 422 {
					t.Fatalf("want 422, got %d (%v)", status, data)
				}
				apiWantError(t, data, "validation_error", tc.want)
				windowWantSetting(t, d, "display.theme_set", ptrTo("officraft-illustrated"))
				windowWantSetting(t, d, "display.theme_schedule", ptrTo(illustratedDefaultSchedule00136))
			})
		}
		dashboard.wantFrames()
	})

	// The set is read once before the settings lock; another writer can
	// replace or delete it before the PATCH's transaction opens.
	for _, shape := range windowDALShapes {
		for _, tc := range []struct {
			name, sql             string
			status                int
			wantSet, wantSchedule string
		}{
			{"deleted", `DELETE FROM custom_theme_set WHERE set_id = 'evening'`, 422,
				"officraft-illustrated", illustratedDefaultSchedule00136},
			{"replaced", `UPDATE custom_theme_set SET theme_set = '{"id":"evening","name":{"zh":"傍晚","en":"Evening"},"day_parts":[{"start":"06:00","theme":"office"},{"start":"12:00","theme":"office-light"}]}' WHERE set_id = 'evening'`, 200,
				"evening", `[{"start":"06:00","theme":"office"},{"start":"12:00","theme":"office-light"}]`},
		} {
			t.Run(shape+": following a custom set "+tc.name+" after the pre-check follows what the transaction reads", func(t *testing.T) {
				d, hook, path := windowDAL(t, shape)
				_, h, _, owner := newAPITestServerOn(t, d)
				apiPutThemeSet(t, h, owner, "evening", apiTestEveningSet)
				other, err := sql.Open("sqlite", sqliteWriteDSN(path))
				if err != nil {
					t.Fatalf("open: %v", err)
				}
				t.Cleanup(func() { other.Close() })
				hook.mu.Lock()
				hook.armAfter = "FROM custom_theme_set ORDER BY order_idx"
				hook.fire = func() {
					if _, err := other.Exec(tc.sql); err != nil {
						t.Errorf("change the set behind the patch: %v", err)
					}
				}
				hook.mu.Unlock()

				status, data := windowJSON(t, h, "PATCH", "/api/settings", owner, `{"display_theme_set":"evening"}`)

				hook.wantFiredOnce(t)
				if status != tc.status {
					t.Fatalf("want %d, got %d (%v)", tc.status, status, data)
				}
				if status == 422 {
					apiWantError(t, data, "validation_error",
						`display_theme_set must be "" or a theme set id list_theme_sets lists: "evening"`)
				}
				windowWantSetting(t, d, "display.theme_set", ptrTo(tc.wantSet))
				windowWantSetting(t, d, "display.theme_schedule", ptrTo(tc.wantSchedule))
			})
		}
	}

	t.Run("an external_card_look outside the vocabulary answers 422 and writes nothing", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		for _, look := range []string{"", "neon"} {
			status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"external_card_look":"`+look+`"}`)
			if status != 422 {
				t.Fatalf("%q: want 422, got %d (%v)", look, status, data)
			}
			apiWantError(t, data, "validation_error", `external_card_look must be "theme" or "pastel"`)
		}
		_, data := apiJSON(t, h, "GET", "/api/settings", owner, "")
		apiWantBody(t, data, apiTestShippedSettings())
	})

	t.Run("a display_language outside the vocabulary answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"display_language":"fr"}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "display_language must be one of zh, en")
	})

	t.Run("a suggested reply-card entry over the character cap answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner,
			`{"suggested_replies_reply_card":["`+strings.Repeat("x", 121)+`"]}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "suggested_replies_reply_card must be at most 120 characters per entry")
	})

	t.Run("a suggested task-message list over the entry cap answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		entries := strings.TrimSuffix(strings.Repeat(`"ok",`, 21), ",")
		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner,
			`{"suggested_replies_task_message":[`+entries+`]}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "suggested_replies_task_message must be at most 20 entries")
	})

	t.Run("dismissing an onboarding banner that is not there answers 409 and rolls back the developer_mode sent with it", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"developer_mode":true,"onboarding_dismissed":true}`)
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict", "no onboarding banner is up to dismiss — the first-run report is absent or not in a failed state")
		windowWantSetting(t, d, settingDeveloperMode, nil)
		_, served := apiJSON(t, h, "GET", "/api/settings", owner, "")
		apiWantBody(t, served, apiTestShippedSettings())
	})

	t.Run("a body that is not JSON answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `not json`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			"invalid request body: the arguments are not valid JSON.")
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)

		status, data := apiJSON(t, h, "PATCH", "/api/settings", "", `{}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
	})

	t.Run("an admin_agent patch of log_keep_days answers 200, reads back on the admin's GET, and a value out of range answers the admin the same 422", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		admin := apiTestAgentToken(t, api, "mira", "")

		status, data := apiJSON(t, h, "PATCH", "/api/settings", admin, `{"log_keep_days":7}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		want := apiTestShippedSettings()
		want["log_keep_days"] = 7
		apiWantBody(t, data, want)
		_, served := apiJSON(t, h, "GET", "/api/settings", admin, "")
		apiWantBody(t, served, want)

		status, data = apiJSON(t, h, "PATCH", "/api/settings", admin, `{"log_keep_days":366}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "log_keep_days must be between 1 and 365 days")
	})

	t.Run("an admin_agent patch turning developer mode on and moving the backup interval answers 200 with both changed and fans one owner-only settings delta", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		admin := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PATCH", "/api/settings", admin, `{"developer_mode":true,"backup_interval_secs":604800}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		want := apiTestShippedSettings()
		want["developer_mode"] = true
		want["backup_interval_secs"] = 604800
		apiWantBody(t, data, want)
		dashboard.wantFrames(apiTestSettingsFrame(1, "mira"))
	})

	t.Run("an authenticated agent identity answers 403 because this row requires admin_agent", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")

		status, data := apiJSON(t, h, "PATCH", "/api/settings", agent, `{}`)
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
	})

	for _, shape := range windowDALShapes {
		t.Run(shape+": a patch whose second row fails to land stores neither row and moves neither value, and the retry lands", func(t *testing.T) {
			d, _, _ := windowDAL(t, shape)
			_, h, _, owner := newAPITestServerOn(t, d)
			lift := windowRefuseSetting(t, d, "push.contact_email")
			body := `{"owner_name":"Quinn","push_contact_email":"quinn@example.com"}`

			status, data := windowJSON(t, h, "PATCH", "/api/settings", owner, body)

			if status != http.StatusInternalServerError {
				t.Fatalf("want 500, got %d (%v)", status, data)
			}
			apiWantError(t, data, "internal_error", windowSettingWriteFails)
			windowWantSetting(t, d, "owner.name", nil)
			_, view := windowJSON(t, h, "GET", "/api/settings", owner, "")
			if view["owner_name"] != "" || view["push_contact_email"] != "" {
				t.Fatalf("the served settings moved: owner_name=%v push_contact_email=%v", view["owner_name"], view["push_contact_email"])
			}

			lift()
			status, data = windowJSON(t, h, "PATCH", "/api/settings", owner, body)
			if status != http.StatusOK || data["owner_name"] != "Quinn" || data["push_contact_email"] != "quinn@example.com" {
				t.Fatalf("retry: got %d owner_name=%v push_contact_email=%v", status, data["owner_name"], data["push_contact_email"])
			}
		})

		t.Run(shape+": a theme deleted after the handler checked it is not selected", func(t *testing.T) {
			d, hook, path := windowDAL(t, shape)
			_, h, _, owner := newAPITestServerOn(t, d)
			apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
			hook.execAfterRead(t, path, "FROM custom_theme WHERE theme_id",
				`DELETE FROM custom_theme WHERE theme_id = 'dusk'`)

			status, data := windowJSON(t, h, "PATCH", "/api/settings", owner, `{"display_theme":"dusk"}`)

			hook.wantFiredOnce(t)
			if status != http.StatusUnprocessableEntity {
				t.Fatalf("want 422, got %d (%v)", status, data)
			}
			apiWantError(t, data, "validation_error", `display_theme must be "", a built-in theme id, or an existing custom theme id`)
			windowWantSetting(t, d, "display.theme", ptrTo("officraft-illustrated-morning"))
			if got := apiDisplayTheme(t, h, owner); got != "officraft-illustrated-morning" {
				t.Fatalf("display_theme: got %q, want the untouched default", got)
			}
		})

		t.Run(shape+": a theme deleted after the handler checked it is not scheduled", func(t *testing.T) {
			d, hook, path := windowDAL(t, shape)
			_, h, _, owner := newAPITestServerOn(t, d)
			apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
			hook.execAfterRead(t, path, "FROM custom_theme WHERE theme_id",
				`DELETE FROM custom_theme WHERE theme_id = 'dusk'`)

			status, data := windowJSON(t, h, "PATCH", "/api/settings", owner,
				`{"display_theme_schedule":[{"start":"08:00","theme":"office"},{"start":"20:00","theme":"dusk"}]}`)

			hook.wantFiredOnce(t)
			if status != http.StatusUnprocessableEntity {
				t.Fatalf("want 422, got %d (%v)", status, data)
			}
			apiWantError(t, data, "validation_error",
				`display_theme_schedule theme must be a built-in theme id or an existing custom theme id: "dusk"`)
			windowWantSetting(t, d, "display.theme_schedule", ptrTo(illustratedDefaultSchedule00136))
		})
	}

	for _, shape := range windowDALShapes {
		t.Run(shape+": "+"a dismissal refused for want of a banner takes the rest of the patch back with it", func(t *testing.T) {
			d, _, _ := windowDAL(t, shape)
			_, h, _, owner := newAPITestServerOn(t, d)

			status, data := windowJSON(t, h, "PATCH", "/api/settings", owner,
				`{"owner_name":"Harbor Yard","onboarding_dismissed":true}`)

			if status != http.StatusConflict {
				t.Fatalf("want 409, got %d (%v)", status, data)
			}
			apiWantError(t, data, "conflict",
				"no onboarding banner is up to dismiss — the first-run report is absent or not in a failed state")
			windowWantSetting(t, d, "owner.name", nil)
		})
	}
}

func TestSettingsView(t *testing.T) {
	api, h, _, owner := newAPITestServer(t)
	got := api.settingsView()
	want := settingsDTO{
		OwnerTokenTTL:                    86400,
		AgentTokenTTL:                    604800,
		HandoverPct:                      50,
		NoticePct:                        40,
		CodexCompactionThreshold:         3,
		CodexNoticeRound:                 2,
		MonitoringRefreshSeconds:         5,
		OutsourceMaxParallel:             3,
		AcceleratedGraceSecs:             120,
		ReassignHandoverTimeoutSecs:      1800,
		RuntimeLoginCheckIntervalSecs:    300,
		RuntimeLoginRecheckIntervalSecs:  30,
		DiskUsageIntervalSecs:            3600,
		LogKeepDays:                      30,
		WardenCredentialLifetimeSecs:     2592000,
		DocCapCharsDuty:                  2500,
		DocCapCharsInsight:               37500,
		DocCapCharsManualSop:             37500,
		DocCapCharsSystemInteraction:     150000,
		DocCapCharsBootSequence:          37500,
		DocCapCharsOffboard:              37500,
		LoreCapCharsRole:                 25000,
		LoreCapCharsManual:               25000,
		LoreCapCharsTitle:                200,
		LoreCapCharsBody:                 1250,
		ChatBudgetChars:                  6000,
		StepNoteCapChars:                 25000,
		SecretCardUnretrievedTTLSecs:     86400,
		SecretCardRetrievedRetentionSecs: 600,
		BackupRetain:                     2,
		BackupIntervalSecs:               86400,
		UpdaterCheckIntervalSecs:         300,
		UpdaterAnnounceFeatures:          true,
		TaskDueSoonLeadMinutes:           1440,
		OwnerName:                        "",
		PushContactEmail:                 "",
		DisplayTheme:                     "officraft-illustrated-morning",
		DisplayLanguage:                  "en",
		DisplaySeasonalTheme:             true,
		DisplayThemeSchedule: []ThemeScheduleEntryDTO{
			{Start: "06:00", Theme: "officraft-illustrated-morning"},
			{Start: "11:30", Theme: "officraft-illustrated-noon"},
			{Start: "16:00", Theme: "officraft-illustrated-dusk"},
			{Start: "18:30", Theme: "officraft-illustrated-night"},
		},
		DisplayThemeSet:             "officraft-illustrated",
		ExternalCardLook:            "theme",
		SuggestedRepliesReplyCard:   []string{},
		SuggestedRepliesTaskMessage: []string{},
		SuggestedRepliesLoreMessage: []string{},
		SuggestedRepliesChat:        []string{},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("settingsView defaults:\n got %+v\nwant %+v", got, want)
	}

	asPatchSettings(t, h, owner, `{"owner_name":"Studio Nine","suggested_replies_reply_card":["yes"]}`)
	got = api.settingsView()
	if got.OwnerName != "Studio Nine" || !reflect.DeepEqual(got.SuggestedRepliesReplyCard, []string{"yes"}) {
		t.Fatalf("settingsView did not expose live settings: %+v", got)
	}
	avatarURL := apiTestPutOwnerAvatar(t, h, owner, apiTestPNGBytes)
	if got := api.settingsView().OwnerAvatarURL; got != avatarURL {
		t.Fatalf("settingsView owner avatar = %q, want %q", got, avatarURL)
	}
	got.SuggestedRepliesReplyCard[0] = "changed"
	if api.suggestedRepliesReplyCard[0] != "yes" {
		t.Fatalf("settingsView returned an aliased suggestion slice: %v", api.suggestedRepliesReplyCard)
	}
}

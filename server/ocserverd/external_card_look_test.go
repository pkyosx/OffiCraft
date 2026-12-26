package main

import (
	"net/http"
	"strings"
	"testing"
)

const (
	apiTestLookPNG  = "data:image/png;base64,iVBORw0KGgoB"
	apiTestLookWEBP = "data:image/webp;base64,UklGRgAAAABXRUJQ"
)

func apiTestExternalLook(t *testing.T, f apiTestExternalFixture, token string) any {
	t.Helper()
	status, data := f.outside(t, "GET", token, "")
	if status != http.StatusOK {
		t.Fatalf("read: %d %v", status, data)
	}
	return data["look"]
}

// apiTestThemedStation shows the owner's own themes: one with a covering
// picture, one without any and one with a tiled picture.
func apiTestThemedStation(t *testing.T) apiTestExternalFixture {
	t.Helper()
	f := newAPITestExternalFixture(t)
	apiPutTheme(t, f.h, f.owner, "client-acme", `{"id":"client-acme","name":"Acme pitch","colors":{"--color-bg":"#101418","--color-text":"#ffffff"},
		"wording":{"en":{"nav.tasks":"Acme jobs"}},"avatars":{"owner":"data:image/png;base64,iVBORw0KGgoD"},
		"backgrounds":{"canvas":"`+apiTestLookPNG+`"},"backgroundModes":{"canvas":"cover"}}`)
	apiPutTheme(t, f.h, f.owner, "plain-dusk", `{"id":"plain-dusk","name":"Plain dusk","colors":{"--color-bg":"#202020"}}`)
	apiPutTheme(t, f.h, f.owner, "tiles", `{"id":"tiles","name":"Tiles","colors":{"--color-bg":"#303030"},"backgrounds":{"canvas":"`+apiTestLookWEBP+`"}}`)
	apiPutTheme(t, f.h, f.owner, "never-shown", `{"id":"never-shown","name":"Never","colors":{"--color-bg":"#404040"},"backgrounds":{"canvas":"`+apiTestLookPNG+`"}}`)
	asPatchSettings(t, f.h, f.owner, `{"display_theme":"client-acme","display_seasonal_theme":false,"display_theme_schedule":[
		{"start":"06:00","theme":"plain-dusk"},{"start":"12:00","theme":"client-acme"},{"start":"15:00","theme":"office-light"},{"start":"18:00","theme":"tiles"}]}`)
	return f
}

func TestExternalCardLook(t *testing.T) {
	t.Run("the owner's own themes are numbered and carry colours only", func(t *testing.T) {
		f := apiTestThemedStation(t)
		token := f.link(t, f.open(t, f.kip))
		apiWantValue(t, "look", apiTestExternalLook(t, f, token), map[string]any{
			"theme": "custom-0", "seasonal": false,
			"schedule": []any{
				map[string]any{"start": "06:00", "theme": "custom-1"},
				map[string]any{"start": "12:00", "theme": "custom-0"},
				map[string]any{"start": "15:00", "theme": "office-light"},
				map[string]any{"start": "18:00", "theme": "custom-2"},
			},
			"custom_themes": []any{
				map[string]any{"colors": map[string]any{"--color-bg": "#101418", "--color-text": "#ffffff"}, "has_background": true, "background_mode": "cover"},
				map[string]any{"colors": map[string]any{"--color-bg": "#202020"}, "has_background": false, "background_mode": "tile"},
				map[string]any{"colors": map[string]any{"--color-bg": "#303030"}, "has_background": true, "background_mode": "tile"},
			},
		})
		body := apiRequest(t, f.h, "GET", "/api/external-cards/"+token, "", "").Body.String()
		for _, own := range []string{"acme", "Acme", "dusk", "tiles", "Tiles", "never", "base64"} {
			if strings.Contains(body, own) {
				t.Errorf("the link shows %q of the station's themes: %s", own, body)
			}
		}
	})

	t.Run("it follows the theme set and the setting as they change", func(t *testing.T) {
		f := newAPITestExternalFixture(t)
		token := f.link(t, f.open(t, f.kip))
		if status, data := apiJSON(t, f.h, "PUT", "/api/theme-sets/evening", f.owner, `{"id":"evening","name":{"zh":"晚","en":"Evening"},
			"day_parts":[{"start":"07:00","theme":"office-light"},{"start":"17:00","theme":"office"}]}`); status != http.StatusOK {
			t.Fatalf("theme set: %d %v", status, data)
		}
		asPatchSettings(t, f.h, f.owner, `{"display_theme_set":"evening"}`)
		want := apiTestStationLook()
		want["schedule"] = []any{map[string]any{"start": "07:00", "theme": "office-light"}, map[string]any{"start": "17:00", "theme": "office"}}
		apiWantValue(t, "look", apiTestExternalLook(t, f, token), want)

		asPatchSettings(t, f.h, f.owner, `{"external_card_look":"pastel"}`)
		apiWantValue(t, "plain look", apiTestExternalLook(t, f, token), nil)
		asPatchSettings(t, f.h, f.owner, `{"external_card_look":"theme"}`)
		apiWantValue(t, "look again", apiTestExternalLook(t, f, token), want)
	})

	t.Run("a theme that is not set or no longer exists shows as the console shows it", func(t *testing.T) {
		f := newAPITestExternalFixture(t)
		token := f.link(t, f.open(t, f.kip))
		asPatchSettings(t, f.h, f.owner, `{"display_theme":"","display_theme_schedule":[]}`)
		want := map[string]any{"theme": "office", "schedule": []any{}, "seasonal": true, "custom_themes": []any{}}
		apiWantValue(t, "unset", apiTestExternalLook(t, f, token), want)

		apiPutTheme(t, f.h, f.owner, "gone", `{"id":"gone","name":"Gone","colors":{"--color-bg":"#101418"}}`)
		asPatchSettings(t, f.h, f.owner, `{"display_theme":"gone","display_theme_schedule":[{"start":"06:00","theme":"gone"},{"start":"18:00","theme":"office-light"}]}`)
		if _, err := f.d.DeleteCustomTheme("gone"); err != nil {
			t.Fatal(err)
		}
		want["schedule"] = []any{map[string]any{"start": "06:00", "theme": "office"}, map[string]any{"start": "18:00", "theme": "office-light"}}
		apiWantValue(t, "gone", apiTestExternalLook(t, f, token), want)
	})
}

func TestHandleGetExternalCardBackgroundApiExternalCardsTokenBackgroundsIndexGet(t *testing.T) {
	const notFound = `{"error":{"code":"not_found","message":"background not found"}}`
	path := func(token, index string) string { return "/api/external-cards/" + token + "/backgrounds/" + index }

	t.Run("the picture comes as its own file while the link opens the card", func(t *testing.T) {
		f := apiTestThemedStation(t)
		id := f.open(t, f.kip)
		token := f.link(t, id)
		want := func(stage string) {
			t.Helper()
			for index, picture := range map[string][2]string{
				"0": {"image/png", "\x89PNG\r\n\x1a\n\x01"}, "2": {"image/webp", "RIFF\x00\x00\x00\x00WEBP"},
			} {
				rec := apiRequest(t, f.h, "GET", path(token, index), "", "")
				if rec.Code != http.StatusOK || rec.Body.String() != picture[1] {
					t.Fatalf("%s, %s: got %d %q", stage, index, rec.Code, rec.Body)
				}
				for header, want := range map[string]string{
					"Content-Type": picture[0], "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "Content-Security-Policy": "sandbox",
				} {
					if got := rec.Header().Get(header); got != want {
						t.Errorf("%s, %s: %s = %q, want %q", stage, index, header, got, want)
					}
				}
			}
			for name, index := range map[string]string{"a theme without a picture": "1", "past the last": "3", "negative": "-1"} {
				if rec := apiRequest(t, f.h, "GET", path(token, index), "", ""); rec.Code != http.StatusNotFound || strings.TrimSpace(rec.Body.String()) != notFound {
					t.Errorf("%s, %s: got %d %s", stage, name, rec.Code, rec.Body)
				}
			}
		}
		want("open")
		f.mustWrite(t, "POST", id, "/answer", `{"option_idxs":[1]}`)
		want("taken")
	})

	t.Run("a card that shows no theme has no picture either", func(t *testing.T) {
		f := apiTestThemedStation(t)
		closed, open := f.open(t, f.kip), f.open(t, f.kip)
		closedToken, openToken := f.link(t, closed), f.link(t, open)
		f.mustWrite(t, "POST", closed, "/expire", "")
		if rec := apiRequest(t, f.h, "GET", path(closedToken, "0"), "", ""); rec.Code != http.StatusNotFound || strings.TrimSpace(rec.Body.String()) != notFound {
			t.Errorf("closed: got %d %s", rec.Code, rec.Body)
		}
		asPatchSettings(t, f.h, f.owner, `{"external_card_look":"pastel"}`)
		if rec := apiRequest(t, f.h, "GET", path(openToken, "0"), "", ""); rec.Code != http.StatusNotFound || strings.TrimSpace(rec.Body.String()) != notFound {
			t.Errorf("the plain look: got %d %s", rec.Code, rec.Body)
		}
	})

	t.Run("a stored value that is no allowed picture is not served", func(t *testing.T) {
		f := apiTestThemedStation(t)
		token := f.link(t, f.open(t, f.kip))
		if _, err := f.d.wdb.Exec(`UPDATE custom_theme SET bundle = REPLACE(bundle, ?, 'data:image/svg+xml;base64,PHN2Zy8+') WHERE theme_id = 'client-acme'`, apiTestLookPNG); err != nil {
			t.Fatal(err)
		}
		if rec := apiRequest(t, f.h, "GET", path(token, "0"), "", ""); rec.Code != http.StatusNotFound {
			t.Errorf("want 404, got %d %s", rec.Code, rec.Body)
		}
		look := apiTestExternalLook(t, f, token).(map[string]any)["custom_themes"].([]any)[0].(map[string]any)
		if look["has_background"] != false {
			t.Errorf("the look promises a picture: %v", look)
		}
	})

	t.Run("an unknown link gets nothing, and pictures count to the link's limit", func(t *testing.T) {
		f := apiTestThemedStation(t)
		token := f.link(t, f.open(t, f.kip))
		status, data := f.outside(t, "GET", "none/backgrounds/0", "")
		if status != http.StatusNotFound || apiErrorMessage(t, data) != "this link is not valid; ask whoever sent it to you for a new one" {
			t.Errorf("unknown link: got %d %v", status, data)
		}
		for i := 0; i < 60; i++ {
			if rec := apiRequest(t, f.h, "GET", path(token, "0"), "", ""); rec.Code != http.StatusOK {
				t.Fatalf("read %d: %d", i+1, rec.Code)
			}
		}
		if rec := apiRequest(t, f.h, "GET", path(token, "0"), "", ""); rec.Code != http.StatusTooManyRequests {
			t.Errorf("read 61: want 429, got %d", rec.Code)
		}
	})
}

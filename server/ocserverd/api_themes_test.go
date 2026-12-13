// Skeleton generated from server/ocserverd/api_themes.go by gen_test_skeletons.py.
// Every case is a t.Skip placeholder: fill the body, keep or rewrite the name.

package main

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"reflect"
	"strconv"
	"strings"
	"testing"
)

// apiThemeList drives GET /api/themes and asserts the WHOLE array — the route
// answers a bare JSON array, which apiJSON's object decode cannot carry.
func apiThemeList(t *testing.T, h http.Handler, credential string, want ...map[string]any) {
	t.Helper()
	rec := apiRequest(t, h, "GET", "/api/themes", credential, "")
	if rec.Code != 200 {
		t.Fatalf("want 200, got %d (%s)", rec.Code, rec.Body.String())
	}
	var got any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("non-JSON body: %s", rec.Body.String())
	}
	rows := make([]any, len(want))
	for i := range want {
		rows[i] = want[i]
	}
	apiWantValue(t, "body", got, rows)
}

// apiPutTheme files one theme through the real write route and fails the test
// unless it landed.
func apiPutTheme(t *testing.T, h http.Handler, credential, id, body string) {
	t.Helper()
	if status, data := apiJSON(t, h, "PUT", "/api/themes/"+id, credential, body); status != 200 {
		t.Fatalf("put theme %s: %d %v", id, status, data)
	}
}

// apiThemeAbsent asserts nothing is filed under id, read back through the route
// that would serve it.
func apiThemeAbsent(t *testing.T, h http.Handler, credential, id string) {
	t.Helper()
	status, data := apiJSON(t, h, "GET", "/api/themes/"+id, credential, "")
	if status != 404 {
		t.Fatalf("theme %s should not exist, got %d (%v)", id, status, data)
	}
}

func apiDisplayTheme(t *testing.T, h http.Handler, credential string) string {
	t.Helper()
	status, data := apiJSON(t, h, "GET", "/api/settings", credential, "")
	if status != 200 {
		t.Fatalf("get settings: %d %v", status, data)
	}
	theme, _ := data["display_theme"].(string)
	return theme
}

func TestHandleListThemesApiThemesGet(t *testing.T) {
	t.Run("an office that has saved no theme answers an empty array, without the frontend's built-in seasonal theme", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		apiThemeList(t, h, owner)
		dashboard.wantFrames()
	})

	t.Run("every saved theme lists as id and name only, in the order they were filed, never the bundle, a stored logo and logo-gradient colours included", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"},"fonts":{"--font-sans":"\"Yuanti TC\", \"Yuanti SC\", sans-serif"}}`)
		apiPutTheme(t, h, owner, "dawn", `{"id":"dawn","name":"Dawn","colors":{"--color-bg":"#fffdf7","--color-text":"rgb(20, 20, 20)"}}`)
		if err := d.PutCustomTheme("noon", `{"id":"noon","name":"Noon",`+
			`"colors":{"--color-bg":"#202020","--color-logo-grad-from":"#1f5a48","--color-logo-grad-to":"#123a30"},`+
			`"logo":"data:image/png;base64,iVBORw0KGgoB"}`); err != nil {
			t.Fatalf("PutCustomTheme: %v", err)
		}
		dashboard := apiTestListen(t, api, "")

		apiThemeList(t, h, owner,
			map[string]any{"id": "dusk", "name": "Dusk"},
			map[string]any{"id": "dawn", "name": "Dawn"},
			map[string]any{"id": "noon", "name": "Noon"},
		)
		dashboard.wantFrames()
	})

	t.Run("a request carrying no credentials answers 401", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/themes", "", "")
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		dashboard.wantFrames()
	})

	t.Run("an authenticated agent identity answers 403 because this row requires admin_agent", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		housekeeper := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/themes", housekeeper, "")
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		dashboard.wantFrames()
	})

	t.Run("an ignored request body does not change the theme list", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		rec := apiRequest(t, h, "GET", "/api/themes", owner, "{{{")
		if rec.Code != 200 {
			t.Fatalf("want 200, got %d (%s)", rec.Code, rec.Body.String())
		}
		var got any
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatalf("non-JSON body: %s", rec.Body.String())
		}
		apiWantValue(t, "body", got, []any{})
	})
}

func TestHandleGetThemeApiThemesThemeIdGet(t *testing.T) {
	t.Run("the stored bundle comes back whole, carrying exactly the fields it was filed with", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418","--color-text":"rgba(255, 255, 255, 0.9)"},"fonts":{"--font-sans":"\"Yuanti TC\", \"Yuanti SC\", sans-serif"},`+
			`"avatars":{"staff":"data:image/gif;base64,R0lGODlh"},`+
			`"avatarStates":{"staff":{"busy":"data:image/gif;base64,R0lGODlh"},"assistant":{"idle":"data:image/png;base64,iVBORw0KGgoD","waiting":"data:image/webp;base64,UklGRgAAAABXRUJQ"}}}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/themes/dusk", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id":   "dusk",
			"name": "Dusk",
			"colors": map[string]any{
				"--color-bg":   "#101418",
				"--color-text": "rgba(255, 255, 255, 0.9)",
			},
			"fonts":   map[string]any{"--font-sans": `"Yuanti TC", "Yuanti SC", sans-serif`},
			"avatars": map[string]any{"staff": "data:image/gif;base64,R0lGODlh"},
			"avatarStates": map[string]any{
				"staff": map[string]any{"busy": "data:image/gif;base64,R0lGODlh"},
				"assistant": map[string]any{
					"idle":    "data:image/png;base64,iVBORw0KGgoD",
					"waiting": "data:image/webp;base64,UklGRgAAAABXRUJQ",
				},
			},
		})
		dashboard.wantFrames()
	})

	t.Run("the id in the path picks the row, and the other saved theme is not what comes back", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		apiPutTheme(t, h, owner, "dawn", `{"id":"dawn","name":"Dawn","colors":{"--color-bg":"#fffdf7"}}`)

		status, data := apiJSON(t, h, "GET", "/api/themes/dawn", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id":     "dawn",
			"name":   "Dawn",
			"colors": map[string]any{"--color-bg": "#fffdf7"},
		})
	})

	t.Run("a stored theme's unknown wording code, logo and logo-gradient colours are left out of the answer while everything else, the Owner avatar included, survives", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		if err := d.PutCustomTheme("dusk", `{"id":"dusk","name":"Dusk",`+
			`"colors":{"--color-bg":"#101418","--color-logo-grad-from":"#1f5a48","--color-logo-grad-to":"#123a30"},`+
			`"avatars":{"owner":"data:image/png;base64,iVBORw0KGgoD","assistant":"data:image/png;base64,iVBORw0KGgoE"},`+
			`"wording":{"zh":{"nav.tasks":"活兒","no.such.code":"gone"}},`+
			`"logo":"data:image/png;base64,iVBORw0KGgoB",`+
			`"navIcons":{"tasks":"data:image/png;base64,iVBORw0KGgoC"}}`); err != nil {
			t.Fatalf("PutCustomTheme: %v", err)
		}

		status, data := apiJSON(t, h, "GET", "/api/themes/dusk", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id":       "dusk",
			"name":     "Dusk",
			"colors":   map[string]any{"--color-bg": "#101418"},
			"wording":  map[string]any{"zh": map[string]any{"nav.tasks": "活兒"}},
			"navIcons": map[string]any{"tasks": "data:image/png;base64,iVBORw0KGgoC"},
			"avatars": map[string]any{
				"owner":     "data:image/png;base64,iVBORw0KGgoD",
				"assistant": "data:image/png;base64,iVBORw0KGgoE",
			},
		})
	})

	t.Run("an id nothing carries answers 404 naming it and fans nothing", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/themes/nope", owner, "")
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "theme 'nope' not found")
		dashboard.wantFrames()
	})

	t.Run("a request carrying no credentials answers 401", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/themes/dusk", "", "")
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		dashboard.wantFrames()
	})

	t.Run("an authenticated agent identity answers 403 because this row requires admin_agent", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		housekeeper := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/themes/dusk", housekeeper, "")
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		dashboard.wantFrames()
	})

	t.Run("an ignored request body does not change the selected theme", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)

		status, data := apiJSON(t, h, "GET", "/api/themes/dusk", owner, "{{{")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id":     "dusk",
			"name":   "Dusk",
			"colors": map[string]any{"--color-bg": "#101418"},
		})
	})
}

func TestHandlePutThemeApiThemesThemeIdPut(t *testing.T) {
	t.Run("a body exactly at the import size limit saves, and one byte over is refused 413 with nothing filed", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		small := `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`

		status, data := apiJSON(t, h, "PUT", "/api/themes/dusk", owner,
			small+strings.Repeat(" ", int(1<<23)-len(small)))
		if status != 200 {
			t.Fatalf("at the limit: want 200, got %d (%v)", status, data)
		}

		status, data = apiJSON(t, h, "PUT", "/api/themes/dawn", owner,
			strings.Replace(small, "dusk", "dawn", 1)+strings.Repeat(" ", int(1<<23)-len(small)+1))
		if status != 413 {
			t.Fatalf("one byte over: want 413, got %d (%v)", status, data)
		}
		apiWantError(t, data, "client_error", "that bundle is larger than the 8388608-byte limit for a theme")
		apiThemeAbsent(t, h, owner, "dawn")
		apiThemeList(t, h, owner, map[string]any{"id": "dusk", "name": "Dusk"})
	})

	t.Run("a first write files the theme with its Owner avatar but without an older file's logo and logo-gradient colours, and the receipt says it was created", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/themes/dusk", owner,
			`{"id":"dusk","name":"Dusk",`+
				`"colors":{"--color-bg":"#101418","--color-logo-grad-from":"#1f5a48","--color-logo-grad-to":"#123a30"},`+
				`"avatars":{"owner":"data:image/png;base64,iVBORw0KGgoD","staff":"data:image/png;base64,iVBORw0KGgoE"},`+
				`"logo":"data:image/png;base64,iVBORw0KGgoB"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id": "dusk", "created": true, "order_idx": 0, "updated_at": apiAnyNumber,
		})
		dashboard.wantFrames()

		_, stored := apiJSON(t, h, "GET", "/api/themes/dusk", owner, "")
		apiWantBody(t, stored, map[string]any{
			"id": "dusk", "name": "Dusk", "colors": map[string]any{"--color-bg": "#101418"},
			"avatars": map[string]any{
				"owner": "data:image/png;base64,iVBORw0KGgoD",
				"staff": "data:image/png;base64,iVBORw0KGgoE",
			},
		})
	})

	avatarRefusals := []struct{ name, body, message string }{
		{
			name: "an SVG Owner avatar",
			body: `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"},` +
				`"avatars":{"owner":"data:image/svg+xml;base64,PHN2Zy8+"}}`,
			message: `theme "dusk": avatars[owner] mime "image/svg+xml" is not an allowed image type (only image/png, image/jpeg, image/webp, image/gif)`,
		},
		{
			name: "per-state images for the owner",
			body: `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"},` +
				`"avatarStates":{"owner":{"idle":"data:image/png;base64,iVBORw0KGgoD"}}}`,
			message: `theme "dusk": avatarStates kind "owner" is not allowed (only assistant, outsource, staff)`,
		},
		{
			name: "a state no member reports",
			body: `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"},` +
				`"avatarStates":{"staff":{"offline":"data:image/png;base64,iVBORw0KGgoD"}}}`,
			message: `invalid request body: unknown field "offline". This tool does not accept it.`,
		},
		{
			name: "a null state image",
			body: `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"},` +
				`"avatarStates":{"staff":{"idle":null}}}`,
			message: `invalid request body: avatarStates: state "idle" must be an image, not null`,
		},
		{
			name: "a null role in avatarStates",
			body: `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"},` +
				`"avatarStates":{"staff":null}}`,
			message: `invalid request body: avatarStates: a role's state images must be an object, not null`,
		},
		{
			name: "an SVG state image",
			body: `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"},` +
				`"avatarStates":{"staff":{"busy":"data:image/svg+xml;base64,PHN2Zy8+"}}}`,
			message: `theme "dusk": avatarStates[staff][busy] mime "image/svg+xml" is not an allowed image type (only image/png, image/jpeg, image/webp, image/gif)`,
		},
	}
	for _, tc := range avatarRefusals {
		t.Run(tc.name+" is refused 422 and nothing is filed", func(t *testing.T) {
			api, h, _, owner := newAPITestServer(t)
			dashboard := apiTestListen(t, api, "")

			status, data := apiJSON(t, h, "PUT", "/api/themes/dusk", owner, tc.body)
			if status != 422 {
				t.Fatalf("want 422, got %d (%v)", status, data)
			}
			apiWantError(t, data, "validation_error", tc.message)
			dashboard.wantFrames()
			apiThemeAbsent(t, h, owner, "dusk")
		})
	}

	t.Run("a second write replaces the bundle in place, keeps the theme's list position and says it was not created", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		apiPutTheme(t, h, owner, "dawn", `{"id":"dawn","name":"Dawn","colors":{"--color-bg":"#fffdf7"}}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/themes/dawn", owner,
			`{"id":"dawn","name":"Dawn II","colors":{"--color-bg":"#ffffff"}}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id": "dawn", "created": false, "order_idx": 1, "updated_at": apiAnyNumber,
		})
		dashboard.wantFrames()

		_, stored := apiJSON(t, h, "GET", "/api/themes/dawn", owner, "")
		apiWantBody(t, stored, map[string]any{
			"id": "dawn", "name": "Dawn II", "colors": map[string]any{"--color-bg": "#ffffff"},
		})
		apiThemeList(t, h, owner,
			map[string]any{"id": "dusk", "name": "Dusk"},
			map[string]any{"id": "dawn", "name": "Dawn II"},
		)
	})

	t.Run("a bundle whose own id disagrees with the path is refused 422 and nothing is filed under either id", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/themes/dawn", owner,
			`{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			`custom theme: the bundle's own id does not match the id it is being filed under: `+
				`bundle says "dusk", filed under "dawn"`)
		dashboard.wantFrames()
		apiThemeAbsent(t, h, owner, "dawn")
		apiThemeAbsent(t, h, owner, "dusk")
		apiThemeList(t, h, owner)
	})

	t.Run("a colour value outside the concrete-colour allowlist is refused 422 naming the token, and nothing is filed", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/themes/dusk", owner,
			`{"id":"dusk","name":"Dusk","colors":{"--color-bg":"url(x)"}}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			`theme "dusk": "--color-bg" has an invalid colour value "url(x)" — `+
				`only concrete hex / rgb() / rgba() / hsl() / hsla() / transparent are accepted`)
		dashboard.wantFrames()
		apiThemeAbsent(t, h, owner, "dusk")
	})

	t.Run("an id that is not a legal slug is refused 422 and nothing is filed", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/themes/Dusk", owner,
			`{"id":"Dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			`theme "Dusk": id must match ^[a-z0-9][a-z0-9-]{1,63}$ (got "Dusk")`)
		dashboard.wantFrames()
		apiThemeList(t, h, owner)
	})

	for _, id := range []string{
		"office", "office-light", "modern-office-desk-day", "modern-office-desk-dusk", "modern-office-desk-night",
		"officraft-illustrated-morning", "officraft-illustrated-noon", "officraft-illustrated-dusk", "officraft-illustrated-night",
		"octopus-advent-b-morning", "octopus-advent-b-noon", "octopus-advent-b-dusk", "octopus-advent-b-night",
		"octopus-advent-g-morning", "octopus-advent-g-noon", "octopus-advent-g-dusk", "octopus-advent-g-night",
	} {
		t.Run("built-in theme id "+id+" cannot be claimed by a custom bundle", func(t *testing.T) {
			api, h, _, owner := newAPITestServer(t)
			dashboard := apiTestListen(t, api, "")

			status, data := apiJSON(t, h, "PUT", "/api/themes/"+id, owner,
				`{"id":"`+id+`","name":"Office","colors":{"--color-bg":"#101418"}}`)
			if status != 422 {
				t.Fatalf("want 422, got %d (%v)", status, data)
			}
			apiWantError(t, data, "validation_error",
				`theme "`+id+`": id "`+id+`" is reserved for a built-in theme`)
			dashboard.wantFrames()
			apiThemeList(t, h, owner)
		})
	}

	t.Run("a body with no colours at all is refused 422 naming the missing field", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/themes/dusk", owner, `{"id":"dusk","name":"Dusk"}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "field required: colors")
		dashboard.wantFrames()
		apiThemeAbsent(t, h, owner, "dusk")
	})

	t.Run("a PUT /api/themes/{theme_id} request the wire layer rejects (a malformed JSON body) answers 422 without reaching the domain", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/themes/dusk", owner, `{{{`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			"invalid request body: the arguments are not valid JSON.")
		dashboard.wantFrames()
		apiThemeAbsent(t, h, owner, "dusk")
	})

	t.Run("creating past the hundred-theme ceiling is refused, while replacing one of the hundred still works", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		for i := 0; i < maxCustomThemes; i++ {
			id := "t" + string(rune('a'+i/26)) + string(rune('a'+i%26))
			apiPutTheme(t, h, owner, id, `{"id":"`+id+`","name":"`+id+`","colors":{"--color-bg":"#101418"}}`)
		}
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/themes/onemore", owner,
			`{"id":"onemore","name":"One More","colors":{"--color-bg":"#101418"}}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			"at most 100 custom themes may be saved — delete one first")
		dashboard.wantFrames()
		apiThemeAbsent(t, h, owner, "onemore")

		status, data = apiJSON(t, h, "PUT", "/api/themes/taa", owner,
			`{"id":"taa","name":"taa again","colors":{"--color-bg":"#000000"}}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id": "taa", "created": false, "order_idx": 0, "updated_at": apiAnyNumber,
		})
	})

	t.Run("a request carrying no credentials answers 401 and nothing is filed", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/themes/dusk", "",
			`{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		dashboard.wantFrames()
		apiThemeAbsent(t, h, owner, "dusk")
	})

	t.Run("an authenticated agent identity answers 403 because this row requires admin_agent, and nothing is filed", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		housekeeper := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/themes/dusk", housekeeper,
			`{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		dashboard.wantFrames()
		apiThemeAbsent(t, h, owner, "dusk")
	})

	for _, shape := range windowDALShapes {
		t.Run(shape+": the hundredth theme filed after the handler counted refuses the next one", func(t *testing.T) {
			d, hook, path := windowDAL(t, shape)
			api, h, _, owner := newAPITestServerOn(t, d)
			for i := 0; i < maxCustomThemes-1; i++ {
				id := "t" + string(rune('a'+i/26)) + string(rune('a'+i%26))
				if _, err := d.wdb.Exec(`INSERT INTO custom_theme (theme_id, bundle, order_idx, updated_at)
					VALUES (?, ?, ?, 1700000000)`, id, `{"id":"`+id+`","name":"`+id+`","colors":{}}`, i); err != nil {
					t.Fatalf("seed theme %s: %v", id, err)
				}
			}
			dashboard := apiTestListen(t, api, "")
			hook.execAfterRead(t, path, "SELECT COUNT(*) FROM custom_theme",
				`INSERT INTO custom_theme (theme_id, bundle, order_idx, updated_at)
				 VALUES ('last', '{"id":"last","name":"Last","colors":{}}', 99, 1700000000)`)

			status, data := windowJSON(t, h, "PUT", "/api/themes/onemore", owner,
				`{"id":"onemore","name":"One More","colors":{"--color-bg":"#101418"}}`)

			hook.wantFiredOnce(t)
			if status != http.StatusUnprocessableEntity {
				t.Fatalf("want 422, got %d (%v)", status, data)
			}
			apiWantError(t, data, "validation_error",
				"at most 100 custom themes may be saved — delete one first")
			dashboard.wantFrames()
			apiThemeAbsent(t, h, owner, "onemore")
			if n := windowCount(t, d, `SELECT COUNT(*) FROM custom_theme`); n != 100 {
				t.Fatalf("%d themes stored, want 100", n)
			}
		})
	}

	for _, shape := range windowDALShapes {
		t.Run(shape+": a theme filed under the same id after the handler read it is answered as replaced, not created", func(t *testing.T) {
			d, hook, path := windowDAL(t, shape)
			_, h, _, owner := newAPITestServerOn(t, d)
			hook.execAfterRead(t, path, "FROM custom_theme WHERE theme_id",
				`INSERT INTO custom_theme (theme_id, bundle, order_idx, updated_at)
				 VALUES ('dusk', '{"id":"dusk","name":"Dusk","colors":{}}', 0, 1700000000)`)

			status, data := windowJSON(t, h, "PUT", "/api/themes/dusk", owner,
				`{"id":"dusk","name":"Dusk II","colors":{"--color-bg":"#101418"}}`)

			hook.wantFiredOnce(t)
			if status != http.StatusOK {
				t.Fatalf("want 200, got %d (%v)", status, data)
			}
			apiWantBody(t, data, map[string]any{
				"id": "dusk", "created": false, "order_idx": 0, "updated_at": apiAnyNumber,
			})
		})
	}
}

func apiThemeFile(t *testing.T, d *DAL, id, content string) string {
	t.Helper()
	name := "theme.json"
	if err := d.PutChatAttachment(ChatAttachment{ID: id, Mime: "application/json",
		Data: []byte(content), Filename: &name}); err != nil {
		t.Fatalf("PutChatAttachment(%s): %v", id, err)
	}
	return id
}

func apiImportBody(attachmentID string) string {
	return `{"attachment_id":` + strconv.Quote(attachmentID) + `}`
}

// apiLargeThemeBundle is a legal bundle past 4 MiB: one background at its 1 MiB
// cap plus three avatars and nine state images at their 256 KiB cap.
func apiLargeThemeBundle(t *testing.T) (string, map[string]any) {
	t.Helper()
	png := func(size int) string {
		raw := make([]byte, size)
		copy(raw, []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A})
		return "data:image/png;base64," + base64.StdEncoding.EncodeToString(raw)
	}
	want := map[string]any{
		"id": "harvest", "name": "Harvest",
		"colors":          map[string]any{"--color-bg": "#101418"},
		"backgrounds":     map[string]any{"canvas": png(1 << 20)},
		"backgroundModes": map[string]any{"canvas": "cover"},
		"avatars": map[string]any{
			"staff": png(256 << 10), "outsource": png(256 << 10), "assistant": png(256 << 10),
		},
		"avatarStates": map[string]any{
			"staff":     map[string]any{"idle": png(256 << 10), "waiting": png(256 << 10), "busy": png(256 << 10)},
			"outsource": map[string]any{"idle": png(256 << 10), "waiting": png(256 << 10), "busy": png(256 << 10)},
			"assistant": map[string]any{"idle": png(256 << 10), "waiting": png(256 << 10), "busy": png(256 << 10)},
		},
	}
	raw, err := json.Marshal(want)
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) <= 4<<20 {
		t.Fatalf("bundle is only %d bytes, want past 4 MiB", len(raw))
	}
	return string(raw), want
}

func TestHandleImportThemeApiThemesImportPost(t *testing.T) {
	const small = `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`

	t.Run("a file past 4 MiB imports by id alone, the receipt carries no theme content, and it reads back identical", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		admin := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")
		content, want := apiLargeThemeBundle(t)

		status, data := apiJSON(t, h, "POST", "/api/themes/import", admin,
			apiImportBody(apiThemeFile(t, d, "att-000000000a01", content)))
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id": "harvest", "created": true, "order_idx": 0, "updated_at": apiAnyNumber,
		})
		dashboard.wantFrames()

		_, stored := apiJSON(t, h, "GET", "/api/themes/harvest", admin, "")
		apiWantBody(t, stored, want)
	})

	t.Run("the owner can import, and the uploaded file stays in the attachment store", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		id := apiThemeFile(t, d, "att-000000000a02", small)

		if status, data := apiJSON(t, h, "POST", "/api/themes/import", owner, apiImportBody(id)); status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		att, err := d.GetChatAttachment(id)
		if err != nil || att == nil || string(att.Data) != small {
			t.Fatalf("attachment after import: %+v, %v", att, err)
		}
	})

	t.Run("a file naming a saved theme replaces it in place, keeps its list position and says it was not created", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", small)
		apiPutTheme(t, h, owner, "dawn", `{"id":"dawn","name":"Dawn","colors":{"--color-bg":"#fffdf7"}}`)
		id := apiThemeFile(t, d, "att-000000000a03", `{"id":"dusk","name":"Dusk II","colors":{"--color-bg":"#000000"}}`)

		status, data := apiJSON(t, h, "POST", "/api/themes/import", owner, apiImportBody(id))
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id": "dusk", "created": false, "order_idx": 0, "updated_at": apiAnyNumber,
		})
		apiThemeList(t, h, owner,
			map[string]any{"id": "dusk", "name": "Dusk II"},
			map[string]any{"id": "dawn", "name": "Dawn"},
		)
	})

	t.Run("an unknown wording code, a logo and the logo-gradient and on-backdrop colours are dropped and everything else, the Owner avatar included, is kept", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		id := apiThemeFile(t, d, "att-000000000a04", `{"id":"dusk","name":"Dusk",`+
			`"colors":{"--color-bg":"#101418","--color-text":"#f0f0f0","--color-logo-grad-from":"#1f5a48","--color-logo-grad-to":"#123a30","--color-on-backdrop":"#f8f4e9"},`+
			`"wording":{"zh":{"nav.tasks":"Quests","no.such.code":"gone"}},`+
			`"fonts":{"--font-sans":"\"Yuanti TC\", \"Yuanti SC\", sans-serif"},`+
			`"logo":"data:image/png;base64,iVBORw0KGgoB",`+
			`"avatars":{"owner":"data:image/png;base64,iVBORw0KGgoD","outsource":"data:image/png;base64,iVBORw0KGgoE"},`+
			`"navIcons":{"tasks":"data:image/png;base64,iVBORw0KGgoC"}}`)

		if status, data := apiJSON(t, h, "POST", "/api/themes/import", owner, apiImportBody(id)); status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		_, stored := apiJSON(t, h, "GET", "/api/themes/dusk", owner, "")
		apiWantBody(t, stored, map[string]any{
			"id": "dusk", "name": "Dusk",
			"colors":   map[string]any{"--color-bg": "#101418", "--color-text": "#f0f0f0"},
			"wording":  map[string]any{"zh": map[string]any{"nav.tasks": "Quests"}},
			"fonts":    map[string]any{"--font-sans": `"Yuanti TC", "Yuanti SC", sans-serif`},
			"navIcons": map[string]any{"tasks": "data:image/png;base64,iVBORw0KGgoC"},
			"avatars": map[string]any{
				"owner":     "data:image/png;base64,iVBORw0KGgoD",
				"outsource": "data:image/png;base64,iVBORw0KGgoE",
			},
		})
	})

	t.Run("spaces around the attachment id are ignored", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		id := apiThemeFile(t, d, "att-000000000a06", small)

		if status, data := apiJSON(t, h, "POST", "/api/themes/import", owner, apiImportBody("  "+id+" ")); status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiThemeList(t, h, owner, map[string]any{"id": "dusk", "name": "Dusk"})
	})

	t.Run("a file exactly at the size limit imports", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		content := small + strings.Repeat(" ", int(themeFileMaxBytes)-len(small))
		id := apiThemeFile(t, d, "att-000000000a05", content)

		if status, data := apiJSON(t, h, "POST", "/api/themes/import", owner, apiImportBody(id)); status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
	})

	refused := []struct {
		name, content, attachmentID string
		status                      int
		code, message               string
	}{
		{name: "an id naming no file answers 400", attachmentID: "att-000000000bad", status: 400, code: "validation_error",
			message: "attachment 'att-000000000bad' not found (upload it first with ocagent upload)"},
		{name: "a member avatar id answers 400 even though that blob exists", attachmentID: "ava-000000000b02", content: small, status: 400, code: "validation_error",
			message: "attachment 'ava-000000000b02' is reserved for a member avatar"},
		{name: "one byte over the size limit answers 422", attachmentID: "att-000000000b03",
			content: small + strings.Repeat(" ", int(1<<23)-len(small)+1), status: 422, code: "validation_error",
			message: "that file is larger than the 8388608-byte limit for a theme"},
		{name: "a file that is not JSON answers 422", attachmentID: "att-000000000b04", content: "not json", status: 422, code: "validation_error",
			message: "that file is not a theme bundle: invalid character 'o' in literal null (expecting 'u')"},
		{name: "an empty file answers 422 naming the first required field", attachmentID: "att-000000000b05", content: "", status: 422, code: "validation_error",
			message: "that file is not a theme bundle: field required: id"},
		{name: "a field no bundle declares answers 422", attachmentID: "att-000000000b06",
			content: `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"},"extra":1}`, status: 422, code: "validation_error",
			message: `that file is not a theme bundle: json: unknown field "extra"`},
		{name: "a missing required field answers 422", attachmentID: "att-000000000b07",
			content: `{"id":"dusk","name":"Dusk"}`, status: 422, code: "validation_error",
			message: "that file is not a theme bundle: field required: colors"},
		{name: "two JSON values answer 422", attachmentID: "att-000000000b08", content: small + small, status: 422, code: "validation_error",
			message: "that file is not a theme bundle: invalid character '{' after top-level value"},
		{name: "a colour outside the allowlist answers the shared validator's 422", attachmentID: "att-000000000b09",
			content: `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"url(x)"}}`, status: 422, code: "validation_error",
			message: `theme "dusk": "--color-bg" has an invalid colour value "url(x)" — only concrete hex / rgb() / rgba() / hsl() / hsla() / transparent are accepted`},
		{name: "a colour name outside the allowlist answers the shared validator's 422", attachmentID: "att-000000000b11",
			content: `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418","--color-logo-grad-mid":"#1f5a48"}}`, status: 422, code: "validation_error",
			message: `theme "dusk": "--color-logo-grad-mid" is not a theme colour token (see theme.css)`},
		{name: "a built-in theme id answers the shared validator's 422", attachmentID: "att-000000000b10",
			content: `{"id":"office","name":"Mine","colors":{"--color-bg":"#101418"}}`, status: 422, code: "validation_error",
			message: `theme "office": id "office" is reserved for a built-in theme`},
	}
	for _, tc := range refused {
		t.Run(tc.name+" and the saved themes do not change", func(t *testing.T) {
			api, h, d, owner := newAPITestServer(t)
			apiPutTheme(t, h, owner, "kept", `{"id":"kept","name":"Kept","colors":{"--color-bg":"#222222"}}`)
			dashboard := apiTestListen(t, api, "")
			if tc.attachmentID != "att-000000000bad" {
				apiThemeFile(t, d, tc.attachmentID, tc.content)
			}

			status, data := apiJSON(t, h, "POST", "/api/themes/import", owner, apiImportBody(tc.attachmentID))
			if status != tc.status {
				t.Fatalf("want %d, got %d (%v)", tc.status, status, data)
			}
			apiWantError(t, data, tc.code, tc.message)
			dashboard.wantFrames()
			apiThemeList(t, h, owner, map[string]any{"id": "kept", "name": "Kept"})
			apiThemeAbsent(t, h, owner, "dusk")
		})
	}

	t.Run("a request without attachment_id, or with another field, answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		status, data := apiJSON(t, h, "POST", "/api/themes/import", owner, `{}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "field required: attachment_id")

		status, data = apiJSON(t, h, "POST", "/api/themes/import", owner, `{"attachment_id":"att-1","id":"dusk"}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", `invalid request body: unknown field "id". This tool does not accept it.`)
	})

	t.Run("at the theme cap a new theme is refused 422 and a replace still lands", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		for i := 0; i < maxCustomThemes; i++ {
			id := "t" + strconv.Itoa(i+100)
			apiPutTheme(t, h, owner, id, `{"id":"`+id+`","name":"`+id+`","colors":{"--color-bg":"#000000"}}`)
		}
		fresh := apiThemeFile(t, d, "att-000000000c01", small)
		status, data := apiJSON(t, h, "POST", "/api/themes/import", owner, apiImportBody(fresh))
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "at most 100 custom themes may be saved — delete one first")
		apiThemeAbsent(t, h, owner, "dusk")

		replace := apiThemeFile(t, d, "att-000000000c02", `{"id":"t100","name":"again","colors":{"--color-bg":"#111111"}}`)
		if status, data := apiJSON(t, h, "POST", "/api/themes/import", owner, apiImportBody(replace)); status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
	})

	t.Run("an authenticated agent identity answers 403 because this row requires admin_agent, and nothing is filed", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		housekeeper := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		id := apiThemeFile(t, d, "att-000000000d01", small)

		status, data := apiJSON(t, h, "POST", "/api/themes/import", housekeeper, apiImportBody(id))
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		apiThemeAbsent(t, h, owner, "dusk")
	})
}

func TestHandleDeleteThemeApiThemesThemeIdDelete(t *testing.T) {
	t.Run("deleting a theme takes it off the list and the receipt says the active theme was left alone", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		apiPutTheme(t, h, owner, "dawn", `{"id":"dawn","name":"Dawn","colors":{"--color-bg":"#fffdf7"}}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/themes/dusk", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id": "dusk", "deleted": true, "display_theme_reset": false,
			"display_theme_schedule": apiTestDefaultThemeSchedule(), "display_theme_set": "officraft-illustrated",
			"theme_sets_updated": []any{}, "theme_sets_deleted": []any{},
		})
		dashboard.wantFrames()
		apiThemeAbsent(t, h, owner, "dusk")
		apiThemeList(t, h, owner, map[string]any{"id": "dawn", "name": "Dawn"})
	})

	t.Run("deleting the ACTIVE theme clears display_theme in the same request, says so and fans one owner-only settings delta", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"display_theme":"dusk"}`); status != 200 {
			t.Fatalf("select theme: %d %v", status, data)
		}
		dashboard := apiTestListen(t, api, "")
		agent := apiTestListen(t, api, "kip")

		status, data := apiJSON(t, h, "DELETE", "/api/themes/dusk", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id": "dusk", "deleted": true, "display_theme_reset": true,
			"display_theme_schedule": apiTestDefaultThemeSchedule(), "display_theme_set": "officraft-illustrated",
			"theme_sets_updated": []any{}, "theme_sets_deleted": []any{},
		})
		dashboard.wantFrames(apiTestSettingsFrame(2, "owner"))
		agent.wantFrames()
		if got := apiDisplayTheme(t, h, owner); got != "" {
			t.Fatalf("display_theme should have been cleared, got %q", got)
		}
	})

	t.Run("deleting a theme that is NOT the active one leaves display_theme pointing where it did", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		apiPutTheme(t, h, owner, "dawn", `{"id":"dawn","name":"Dawn","colors":{"--color-bg":"#fffdf7"}}`)
		if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"display_theme":"dusk"}`); status != 200 {
			t.Fatalf("select theme: %d %v", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/themes/dawn", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id": "dawn", "deleted": true, "display_theme_reset": false,
			"display_theme_schedule": apiTestDefaultThemeSchedule(), "display_theme_set": "officraft-illustrated",
			"theme_sets_updated": []any{}, "theme_sets_deleted": []any{},
		})
		dashboard.wantFrames()
		if got := apiDisplayTheme(t, h, owner); got != "dusk" {
			t.Fatalf("display_theme should still be dusk, got %q", got)
		}
	})

	t.Run("deleting a scheduled theme removes its entries and drops the set the schedule followed in the same request, the receipt carries what is left and one settings delta fans", func(t *testing.T) {
		apiTestThemeSets(t, ThemeSetDTO{
			Id:   "dusk-desk",
			Name: ThemeSetNameDTO{Zh: "黃昏桌", En: "Dusk desk"},
			DayParts: []ThemeScheduleEntryDTO{
				{Start: "07:00", Theme: "office-light"}, {Start: "12:00", Theme: "dusk"},
				{Start: "19:00", Theme: "office"}, {Start: "22:00", Theme: "dusk"},
			},
		})
		api, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		apiPutThemeSet(t, h, owner, "evening", `{"id":"evening","name":{"zh":"傍晚","en":"Evening"},"day_parts":[{"start":"08:00","theme":"office-light"},{"start":"17:00","theme":"dusk"},{"start":"21:00","theme":"office"}]}`)
		apiPutThemeSet(t, h, owner, "dusk-only", `{"id":"dusk-only","name":{"zh":"黃昏","en":"Dusk"},"day_parts":[{"start":"08:00","theme":"dusk"},{"start":"20:00","theme":"office"}]}`)
		apiPutThemeSet(t, h, owner, "plain", `{"id":"plain","name":{"zh":"素","en":"Plain"},"day_parts":[{"start":"08:00","theme":"office-light"},{"start":"20:00","theme":"office"}]}`)
		if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"display_theme_set":"dusk-desk"}`); status != 200 {
			t.Fatalf("follow the set: %d %v", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/themes/dusk", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		left := []any{
			map[string]any{"start": "07:00", "theme": "office-light"},
			map[string]any{"start": "19:00", "theme": "office"},
		}
		apiWantBody(t, data, map[string]any{
			"id": "dusk", "deleted": true, "display_theme_reset": false,
			"display_theme_schedule": left, "display_theme_set": "",
			"theme_sets_updated": []any{"evening"}, "theme_sets_deleted": []any{"dusk-only"},
		})
		dashboard.wantFrames(apiTestSettingsFrame(2, "owner"))
		_, view := apiJSON(t, h, "GET", "/api/settings", owner, "")
		apiWantValue(t, "display_theme_schedule", view["display_theme_schedule"], any(left))
		apiWantValue(t, "display_theme_set", view["display_theme_set"], any(""))
		apiWantValue(t, "sets", apiThemeSetList(t, h, owner), []any{
			map[string]any{"builtin": false, "id": "evening", "name": map[string]any{"zh": "傍晚", "en": "Evening"},
				"day_parts": []any{
					map[string]any{"start": "08:00", "theme": "office-light"},
					map[string]any{"start": "21:00", "theme": "office"},
				}},
			map[string]any{"builtin": false, "id": "plain", "name": map[string]any{"zh": "素", "en": "Plain"},
				"day_parts": []any{
					map[string]any{"start": "08:00", "theme": "office-light"},
					map[string]any{"start": "20:00", "theme": "office"},
				}},
		})
	})

	t.Run("deleting a theme a followed custom set uses keeps the set followed when two day parts remain, and the schedule becomes them, also after a restart", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		apiPutThemeSet(t, h, owner, "evening", `{"id":"evening","name":{"zh":"傍晚","en":"Evening"},"day_parts":[{"start":"08:00","theme":"office-light"},{"start":"17:00","theme":"dusk"},{"start":"21:00","theme":"office"}]}`)
		if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"display_theme_set":"evening"}`); status != 200 {
			t.Fatalf("follow the set: %d %v", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/themes/dusk", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		left := []any{
			map[string]any{"start": "08:00", "theme": "office-light"},
			map[string]any{"start": "21:00", "theme": "office"},
		}
		apiWantBody(t, data, map[string]any{
			"id": "dusk", "deleted": true, "display_theme_reset": false,
			"display_theme_schedule": left, "display_theme_set": "evening",
			"theme_sets_updated": []any{"evening"}, "theme_sets_deleted": []any{},
		})
		dashboard.wantFrames(apiTestSettingsFrame(2, "owner"))
		_, restarted, _, _ := apiTestStackOn(t, d, true)
		_, view := apiJSON(t, restarted, "GET", "/api/settings", owner, "")
		apiWantValue(t, "display_theme_schedule", view["display_theme_schedule"], any(left))
		apiWantValue(t, "display_theme_set", view["display_theme_set"], any("evening"))
	})

	t.Run("deleting a theme that leaves the followed custom set under two day parts deletes the set and the schedule follows nothing", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		apiPutThemeSet(t, h, owner, "dusk-only", `{"id":"dusk-only","name":{"zh":"黃昏","en":"Dusk"},"day_parts":[{"start":"08:00","theme":"dusk"},{"start":"20:00","theme":"office"}]}`)
		if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"display_theme_set":"dusk-only"}`); status != 200 {
			t.Fatalf("follow the set: %d %v", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/themes/dusk", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id": "dusk", "deleted": true, "display_theme_reset": false,
			"display_theme_schedule": []any{}, "display_theme_set": "",
			"theme_sets_updated": []any{}, "theme_sets_deleted": []any{"dusk-only"},
		})
		dashboard.wantFrames(apiTestSettingsFrame(2, "owner"))
		apiWantValue(t, "sets", apiThemeSetList(t, h, owner), []any{apiTestOfficeThemeSetItem, apiTestIllustratedThemeSetItem, apiTestOctopusBThemeSetItem, apiTestOctopusGThemeSetItem})
	})

	t.Run("deleting a scheduled theme that leaves fewer than two entries clears the schedule, also after a restart", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner,
			`{"display_theme_schedule":[{"start":"07:00","theme":"dusk"},{"start":"19:00","theme":"office"}]}`); status != 200 {
			t.Fatalf("schedule: %d %v", status, data)
		}

		status, data := apiJSON(t, h, "DELETE", "/api/themes/dusk", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id": "dusk", "deleted": true, "display_theme_reset": false,
			"display_theme_schedule": []any{}, "display_theme_set": "",
			"theme_sets_updated": []any{}, "theme_sets_deleted": []any{},
		})
		_, restarted, _, _ := apiTestStackOn(t, d, true)
		_, view := apiJSON(t, restarted, "GET", "/api/settings", owner, "")
		apiWantValue(t, "display_theme_schedule", view["display_theme_schedule"], any([]any{}))
	})

	t.Run("an id nothing carries answers 404 naming it and deletes nothing", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/themes/nope", owner, "")
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "theme 'nope' not found")
		dashboard.wantFrames()
		apiThemeList(t, h, owner, map[string]any{"id": "dusk", "name": "Dusk"})
	})

	t.Run("a request carrying no credentials answers 401 and the theme is still there", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/themes/dusk", "", "")
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		dashboard.wantFrames()
		apiThemeList(t, h, owner, map[string]any{"id": "dusk", "name": "Dusk"})
	})

	t.Run("an authenticated agent identity answers 403 because this row requires admin_agent, and the theme is still there", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		housekeeper := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/themes/dusk", housekeeper, "")
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		dashboard.wantFrames()
		apiThemeList(t, h, owner, map[string]any{"id": "dusk", "name": "Dusk"})
	})

	t.Run("an ignored request body does not change theme deletion", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)

		status, data := apiJSON(t, h, "DELETE", "/api/themes/dusk", owner, "{{{")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id": "dusk", "deleted": true, "display_theme_reset": false,
			"display_theme_schedule": apiTestDefaultThemeSchedule(), "display_theme_set": "officraft-illustrated",
			"theme_sets_updated": []any{}, "theme_sets_deleted": []any{},
		})
		apiThemeAbsent(t, h, owner, "dusk")
	})

	for _, shape := range windowDALShapes {
		t.Run(shape+": deleting the active theme when the reset fails keeps both, and the retry lands", func(t *testing.T) {
			d, _, _ := windowDAL(t, shape)
			_, h, _, owner := newAPITestServerOn(t, d)
			apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
			if status, data := windowJSON(t, h, "PATCH", "/api/settings", owner, `{"display_theme":"dusk"}`); status != 200 {
				t.Fatalf("select theme: %d %v", status, data)
			}
			lift := windowRefuseSetting(t, d, "display.theme")

			status, data := windowJSON(t, h, "DELETE", "/api/themes/dusk", owner, "")

			if status != http.StatusInternalServerError {
				t.Fatalf("want 500, got %d (%v)", status, data)
			}
			apiWantError(t, data, "internal_error", windowSettingWriteFails)
			apiThemeList(t, h, owner, map[string]any{"id": "dusk", "name": "Dusk"})
			if got := apiDisplayTheme(t, h, owner); got != "dusk" {
				t.Fatalf("display_theme: got %q, want dusk", got)
			}

			lift()
			status, data = windowJSON(t, h, "DELETE", "/api/themes/dusk", owner, "")
			if status != http.StatusOK {
				t.Fatalf("retry: want 200, got %d (%v)", status, data)
			}
			apiWantBody(t, data, map[string]any{"id": "dusk", "deleted": true, "display_theme_reset": true, "display_theme_schedule": apiTestDefaultThemeSchedule(), "display_theme_set": "officraft-illustrated", "theme_sets_updated": []any{}, "theme_sets_deleted": []any{}})
		})
	}

	// A settings patch takes settingsWriteMu and then waits for the write
	// connection; the delete must hold settingsWriteMu before it takes that
	// connection, or the two wait on each other.
	for _, shape := range windowDALShapes {
		t.Run(shape+": a settings patch arriving as the delete opens its transaction does not stall it", func(t *testing.T) {
			d, hook, _ := windowDAL(t, shape)
			api, h, _, owner := newAPITestServerOn(t, d)
			apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
			patched := make(chan struct{})
			patch := func() {
				defer close(patched)
				defer api.settingsWriteMu.Unlock()
				if _, err := d.wdb.Exec(`SELECT 1`); err != nil {
					t.Errorf("the settings patch's write: %v", err)
				}
			}
			hook.mu.Lock()
			hook.armed = true
			hook.fire = func() {
				go func() {
					api.settingsWriteMu.Lock()
					patch()
				}()
			}
			hook.mu.Unlock()

			status, data := windowJSON(t, h, "DELETE", "/api/themes/dusk", owner, "")

			hook.wantFiredOnce(t)
			if status != http.StatusOK {
				t.Fatalf("want 200, got %d (%v)", status, data)
			}
			apiWantBody(t, data, map[string]any{"id": "dusk", "deleted": true, "display_theme_reset": false, "display_theme_schedule": apiTestDefaultThemeSchedule(), "display_theme_set": "officraft-illustrated", "theme_sets_updated": []any{}, "theme_sets_deleted": []any{}})
			<-patched
			apiThemeAbsent(t, h, owner, "dusk")
		})
	}
}

func TestDecodeStoredThemeBundle(t *testing.T) {
	t.Run("decodes the stored bundle and prunes wording codes this build does not know", func(t *testing.T) {
		row := CustomTheme{
			ID: "dusk",
			Bundle: `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"},` +
				`"wording":{"zh":{"nav.tasks":"活兒","no.such.code":"gone"}}}`,
		}
		got, err := decodeStoredThemeBundle(row)
		if err != nil {
			t.Fatalf("decodeStoredThemeBundle: %v", err)
		}
		if got.Id != "dusk" || got.Name != "Dusk" || got.Colors["--color-bg"] != "#101418" {
			t.Fatalf("decoded bundle: %+v", got)
		}
		if got.Wording == nil || !reflect.DeepEqual(*got.Wording, map[string]map[string]string{
			"zh": {"nav.tasks": "活兒"},
		}) {
			t.Fatalf("wording prune: %+v", got.Wording)
		}
	})

	t.Run("returns the row id in an invalid-bundle error", func(t *testing.T) {
		_, err := decodeStoredThemeBundle(CustomTheme{ID: "dusk", Bundle: `{not json`})
		if err == nil {
			t.Fatal("decodeStoredThemeBundle: want an error")
		}
		if err.Error() != `stored theme "dusk" is not a decodable bundle: invalid character 'n' looking for beginning of object key string` {
			t.Fatalf("decodeStoredThemeBundle error: got %q", err)
		}
	})
}

func TestMarshalThemeBundle(t *testing.T) {
	got, err := marshalThemeBundle(ThemeBundleDTO{
		Id: "dusk", Name: "Dusk",
		Colors: map[string]string{"--color-text": "#ffffff", "--color-bg": "#101418"},
	})
	if err != nil {
		t.Fatalf("marshalThemeBundle: %v", err)
	}
	if got != `{"colors":{"--color-bg":"#101418","--color-text":"#ffffff"},"id":"dusk","name":"Dusk"}` {
		t.Fatalf("marshalThemeBundle: got %q", got)
	}
}

func TestDisplayThemeExists(t *testing.T) {
	api, _, d, _ := newAPITestServer(t)
	if err := d.PutCustomTheme("dusk", `{"id":"dusk"}`); err != nil {
		t.Fatalf("PutCustomTheme: %v", err)
	}

	for _, tc := range []struct {
		theme string
		want  bool
	}{
		{theme: "", want: true},
		{theme: "office", want: true},
		{theme: "office-light", want: true},
		{theme: "dusk", want: true},
		{theme: "missing", want: false},
		{theme: "halloween-2026", want: false},
	} {
		t.Run(tc.theme, func(t *testing.T) {
			got, err := displayThemeExistsOn(api.dal.rdb, tc.theme)
			if err != nil {
				t.Fatalf("displayThemeExistsOn(%q): %v", tc.theme, err)
			}
			if got != tc.want {
				t.Fatalf("displayThemeExistsOn(%q): want %v, got %v", tc.theme, tc.want, got)
			}
		})
	}
}

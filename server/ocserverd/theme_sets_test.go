package main

import (
	"encoding/json"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

// apiTestThemeSets makes sets the build's built-in theme sets for one test.
func apiTestThemeSets(t *testing.T, sets ...ThemeSetDTO) {
	t.Helper()
	saved := builtinThemeSets
	builtinThemeSets = sets
	t.Cleanup(func() { builtinThemeSets = saved })
}

func apiThemeSetList(t *testing.T, h http.Handler, credential string) any {
	t.Helper()
	rec := apiRequest(t, h, "GET", "/api/theme-sets", credential, "")
	if rec.Code != 200 {
		t.Fatalf("want 200, got %d (%s)", rec.Code, rec.Body.String())
	}
	var got any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("non-JSON body: %s", rec.Body.String())
	}
	return got
}

var apiTestOfficeThemeSet = map[string]any{
	"id":   "office",
	"name": map[string]any{"zh": "辦公室", "en": "Office"},
	"day_parts": []any{
		map[string]any{"start": "06:00", "theme": "modern-office-desk-day"},
		map[string]any{"start": "16:00", "theme": "modern-office-desk-dusk"},
		map[string]any{"start": "18:30", "theme": "modern-office-desk-night"},
	},
}

var apiTestOfficeThemeSetItem = func() map[string]any {
	item := map[string]any{"builtin": true}
	for k, v := range apiTestOfficeThemeSet {
		item[k] = v
	}
	return item
}()

var apiTestIllustratedThemeSetItem = map[string]any{
	"builtin": true,
	"id":      "officraft-illustrated",
	"name":    map[string]any{"zh": "OffiCraft 插畫風", "en": "OffiCraft Illustrated"},
	"day_parts": []any{
		map[string]any{"start": "06:00", "theme": "officraft-illustrated-morning"},
		map[string]any{"start": "11:30", "theme": "officraft-illustrated-noon"},
		map[string]any{"start": "16:00", "theme": "officraft-illustrated-dusk"},
		map[string]any{"start": "18:30", "theme": "officraft-illustrated-night"},
	},
}

var apiTestOctopusBThemeSetItem = map[string]any{
	"builtin": true,
	"id":      "octopus-advent-b",
	"name":    map[string]any{"zh": "聖誕小章魚・雪山纜車", "en": "Christmas Octopus: Mountain Gondola"},
	"day_parts": []any{
		map[string]any{"start": "06:00", "theme": "octopus-advent-b-morning"},
		map[string]any{"start": "11:30", "theme": "octopus-advent-b-noon"},
		map[string]any{"start": "16:00", "theme": "octopus-advent-b-dusk"},
		map[string]any{"start": "18:30", "theme": "octopus-advent-b-night"},
	},
}

var apiTestOctopusGThemeSetItem = map[string]any{
	"builtin": true,
	"id":      "octopus-advent-g",
	"name":    map[string]any{"zh": "聖誕小章魚・極光露營", "en": "Christmas Octopus: Aurora Camp"},
	"day_parts": []any{
		map[string]any{"start": "06:00", "theme": "octopus-advent-g-morning"},
		map[string]any{"start": "11:30", "theme": "octopus-advent-g-noon"},
		map[string]any{"start": "16:00", "theme": "octopus-advent-g-dusk"},
		map[string]any{"start": "18:30", "theme": "octopus-advent-g-night"},
	},
}

// apiPutThemeSet files one custom set through the real write route and fails
// the test unless it landed.
func apiPutThemeSet(t *testing.T, h http.Handler, credential, id, body string) map[string]any {
	t.Helper()
	status, data := apiJSON(t, h, "PUT", "/api/theme-sets/"+id, credential, body)
	if status != 200 {
		t.Fatalf("put theme set %s: %d %v", id, status, data)
	}
	return data
}

func apiTestCustomThemeSetItem(id, zh, en string, parts ...string) map[string]any {
	dayParts := []any{}
	for i := 0; i+1 < len(parts); i += 2 {
		dayParts = append(dayParts, map[string]any{"start": parts[i], "theme": parts[i+1]})
	}
	return map[string]any{"builtin": false, "id": id, "name": map[string]any{"zh": zh, "en": en}, "day_parts": dayParts}
}

func TestHandleListThemeSetsApiThemeSetsGet(t *testing.T) {
	t.Run("the shipped sets list as built-in in file order, office first with the day parts 00120 writes", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		apiWantValue(t, "body", apiThemeSetList(t, h, owner), []any{apiTestOfficeThemeSetItem, apiTestIllustratedThemeSetItem, apiTestOctopusBThemeSetItem, apiTestOctopusGThemeSetItem})
	})

	t.Run("custom sets list after the built-in ones, whole and in the order they were first saved", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		apiPutThemeSet(t, h, owner, "zeta", `{"id":"zeta","name":{"zh":"末","en":"Zeta"},"day_parts":[{"start":"08:00","theme":"office-light"},{"start":"20:00","theme":"office"}]}`)
		apiPutThemeSet(t, h, owner, "alpha", `{"id":"alpha","name":{"zh":"首","en":"Alpha"},"day_parts":[{"start":"09:00","theme":"office"},{"start":"18:00","theme":"modern-office-desk-night"}]}`)

		apiWantValue(t, "body", apiThemeSetList(t, h, owner), []any{
			apiTestOfficeThemeSetItem,
			apiTestIllustratedThemeSetItem,
			apiTestOctopusBThemeSetItem,
			apiTestOctopusGThemeSetItem,
			apiTestCustomThemeSetItem("zeta", "末", "Zeta", "08:00", "office-light", "20:00", "office"),
			apiTestCustomThemeSetItem("alpha", "首", "Alpha", "09:00", "office", "18:00", "modern-office-desk-night"),
		})
	})

	t.Run("a set naming a theme that does not exist is left out until that theme is saved", func(t *testing.T) {
		dusk := ThemeSetDTO{
			Id:   "dusk-desk",
			Name: ThemeSetNameDTO{Zh: "黃昏桌", En: "Dusk desk"},
			DayParts: []ThemeScheduleEntryDTO{
				{Start: "07:00", Theme: "modern-office-desk-day"}, {Start: "17:00", Theme: "dusk"},
			},
		}
		apiTestThemeSets(t, builtinThemeSets[0], dusk)
		_, h, _, owner := newAPITestServer(t)

		apiWantValue(t, "before", apiThemeSetList(t, h, owner), []any{apiTestOfficeThemeSetItem})

		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		apiWantValue(t, "after", apiThemeSetList(t, h, owner), []any{
			apiTestOfficeThemeSetItem,
			map[string]any{
				"builtin": true,
				"id":      "dusk-desk",
				"name":    map[string]any{"zh": "黃昏桌", "en": "Dusk desk"},
				"day_parts": []any{
					map[string]any{"start": "07:00", "theme": "modern-office-desk-day"},
					map[string]any{"start": "17:00", "theme": "dusk"},
				},
			},
		})
	})

	t.Run("a stored set that does not decode is left out, and theme deletes, replacing it and a restart still work", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		apiPutThemeSet(t, h, owner, "evening", apiTestEveningSet)
		if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"display_theme_set":"evening"}`); status != 200 {
			t.Fatalf("follow the set: %d %v", status, data)
		}
		if _, err := d.wdb.Exec(`INSERT INTO custom_theme_set (set_id, theme_set, order_idx) VALUES ('broken', '{"id":"broken","day_parts":"nope"}', 9)`); err != nil {
			t.Fatalf("insert: %v", err)
		}
		evening := apiTestCustomThemeSetItem("evening", "傍晚", "Evening", "08:00", "office-light", "21:00", "office")

		apiWantValue(t, "sets", apiThemeSetList(t, h, owner), []any{apiTestOfficeThemeSetItem, apiTestIllustratedThemeSetItem, apiTestOctopusBThemeSetItem, apiTestOctopusGThemeSetItem, evening})
		if status, data := apiJSON(t, h, "DELETE", "/api/themes/dusk", owner, ""); status != 200 {
			t.Fatalf("delete theme: %d %v", status, data)
		}
		_, restarted, _, _ := apiTestStackOn(t, d, true)
		_, view := apiJSON(t, restarted, "GET", "/api/settings", owner, "")
		apiWantValue(t, "display_theme_set", view["display_theme_set"], any("evening"))
		data := apiPutThemeSet(t, restarted, owner, "broken", `{"id":"broken","name":{"zh":"修","en":"Fixed"},"day_parts":[{"start":"08:00","theme":"office-light"},{"start":"20:00","theme":"office"}]}`)
		apiWantValue(t, "created", data["created"], any(false))
	})

	t.Run("an authenticated agent identity answers 403 because this row requires admin_agent", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")

		status, data := apiJSON(t, h, "GET", "/api/theme-sets", agent, "")
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
	})
}

func TestDecodeThemeSets(t *testing.T) {
	t.Run("the shipped file decodes, its office set is the schedule 00120 writes, and no id starts with the custom sets' set- prefix", func(t *testing.T) {
		sets, err := decodeThemeSets(builtinThemeSetsJSON)
		if err != nil {
			t.Fatalf("decode: %v", err)
		}
		office, err := decodeThemeSchedule(deskDefaultSchedule00120)
		if err != nil {
			t.Fatalf("decode 00120 schedule: %v", err)
		}
		if len(sets) == 0 || sets[0].Id != "office" || !reflect.DeepEqual(sets[0].DayParts, office) {
			t.Fatalf("shipped sets = %+v, want office first with %+v", sets, office)
		}
		for _, set := range sets {
			if strings.HasPrefix(set.Id, "set-") {
				t.Errorf("built-in set id %q starts with set-, which a station's custom set may already hold", set.Id)
			}
		}
	})

	t.Run("day parts come out sorted by start and names trimmed", func(t *testing.T) {
		sets, err := decodeThemeSets([]byte(`[{"id":"late","name":{"zh":" 晚班 ","en":"Late"},
			"day_parts":[{"start":"20:00","theme":"office"},{"start":"08:00","theme":"office-light"}]}]`))
		if err != nil {
			t.Fatalf("decode: %v", err)
		}
		want := []ThemeSetDTO{{
			Id:       "late",
			Name:     ThemeSetNameDTO{Zh: "晚班", En: "Late"},
			DayParts: []ThemeScheduleEntryDTO{{Start: "08:00", Theme: "office-light"}, {Start: "20:00", Theme: "office"}},
		}}
		if !reflect.DeepEqual(sets, want) {
			t.Fatalf("got %+v, want %+v", sets, want)
		}
	})

	const parts = `"day_parts":[{"start":"08:00","theme":"office-light"},{"start":"20:00","theme":"office"}]`
	for _, tc := range []struct{ name, raw, want string }{
		{"an unknown key", `[{"id":"a1","name":{"zh":"甲","en":"A"},` + parts + `,"nameKey":"x"}]`, `unknown field "nameKey"`},
		{"a bad id", `[{"id":"A","name":{"zh":"甲","en":"A"},` + parts + `}]`, `theme set id must match`},
		{"a missing English name", `[{"id":"a1","name":{"zh":"甲"},` + parts + `}]`, `theme set "a1": name.en must be 1..80 visible characters`},
		{"no day parts", `[{"id":"a1","name":{"zh":"甲","en":"A"},"day_parts":[]}]`, `theme set "a1": day_parts must have 2 to 6 entries`},
		{"one day part", `[{"id":"a1","name":{"zh":"甲","en":"A"},"day_parts":[{"start":"08:00","theme":"office"}]}]`, `theme set "a1": day_parts must have 2 to 6 entries`},
		{"a repeated start", `[{"id":"a1","name":{"zh":"甲","en":"A"},"day_parts":[{"start":"08:00","theme":"office"},{"start":"08:00","theme":"office-light"}]}]`, `theme set "a1": day_parts starts must be unique: "08:00" appears twice`},
		{"a repeated id", `[{"id":"a1","name":{"zh":"甲","en":"A"},` + parts + `},{"id":"a1","name":{"zh":"乙","en":"B"},` + parts + `}]`, `theme set id "a1" appears twice`},
	} {
		t.Run(tc.name+" is refused", func(t *testing.T) {
			_, err := decodeThemeSets([]byte(tc.raw))
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("err = %v, want it to contain %q", err, tc.want)
			}
		})
	}
}

func TestThemeSetRefusalOn(t *testing.T) {
	d := newAPITestDAL(t)
	set := ThemeSetDTO{
		Id:       "dusk-desk",
		Name:     ThemeSetNameDTO{Zh: "黃昏桌", En: "Dusk desk"},
		DayParts: []ThemeScheduleEntryDTO{{Start: "07:00", Theme: "office"}, {Start: "17:00", Theme: "dusk"}},
	}
	refusal, err := themeSetRefusalOn(d.rdb, set)
	if err != nil || refusal != `theme set "dusk-desk": day_parts theme must be a built-in theme id or an existing custom theme id: "dusk"` {
		t.Fatalf("missing theme: refusal %q, err %v", refusal, err)
	}
	if err := d.PutCustomTheme("dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`); err != nil {
		t.Fatalf("PutCustomTheme: %v", err)
	}
	if refusal, err := themeSetRefusalOn(d.rdb, set); err != nil || refusal != "" {
		t.Fatalf("saved theme: refusal %q, err %v, want none", refusal, err)
	}
	set.Name.En = ""
	if refusal, _ := themeSetRefusalOn(d.rdb, set); refusal != `theme set "dusk-desk": name.en must be 1..80 visible characters` {
		t.Fatalf("malformed set: refusal %q", refusal)
	}
}

const apiTestEveningSet = `{"id":"evening","name":{"zh":" 傍晚 ","en":"Evening"},"day_parts":[{"start":"21:00","theme":"office"},{"start":"08:00","theme":"office-light"}]}`

func TestHandlePutThemeSetApiThemeSetsSetIdPut(t *testing.T) {
	t.Run("a new set is stored trimmed and sorted, the receipt says created and carries the settings untouched, and no settings delta fans", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		data := apiPutThemeSet(t, h, owner, "evening", apiTestEveningSet)

		evening := apiTestCustomThemeSetItem("evening", "傍晚", "Evening", "08:00", "office-light", "21:00", "office")
		apiWantBody(t, data, map[string]any{
			"created": true, "set": evening,
			"display_theme_set": "officraft-illustrated", "display_theme_schedule": apiTestDefaultThemeSchedule(),
		})
		dashboard.wantFrames()
		apiWantValue(t, "sets", apiThemeSetList(t, h, owner), []any{apiTestOfficeThemeSetItem, apiTestIllustratedThemeSetItem, apiTestOctopusBThemeSetItem, apiTestOctopusGThemeSetItem, evening})
	})

	t.Run("a replace keeps the set's place in the list and says it was not created", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		apiPutThemeSet(t, h, owner, "evening", apiTestEveningSet)
		apiPutThemeSet(t, h, owner, "late", `{"id":"late","name":{"zh":"晚","en":"Late"},"day_parts":[{"start":"10:00","theme":"office-light"},{"start":"23:00","theme":"office"}]}`)

		data := apiPutThemeSet(t, h, owner, "evening", `{"id":"evening","name":{"zh":"黃昏","en":"Dusk"},"day_parts":[{"start":"07:00","theme":"office-light"},{"start":"19:00","theme":"modern-office-desk-night"}]}`)

		renamed := apiTestCustomThemeSetItem("evening", "黃昏", "Dusk", "07:00", "office-light", "19:00", "modern-office-desk-night")
		apiWantValue(t, "created", data["created"], any(false))
		apiWantValue(t, "sets", apiThemeSetList(t, h, owner), []any{
			apiTestOfficeThemeSetItem,
			apiTestIllustratedThemeSetItem,
			apiTestOctopusBThemeSetItem,
			apiTestOctopusGThemeSetItem,
			renamed,
			apiTestCustomThemeSetItem("late", "晚", "Late", "10:00", "office-light", "23:00", "office"),
		})
	})

	t.Run("replacing the followed set rewrites the schedule in the same write, fans one settings delta, a rename alone fans none, and a restart expands the stored set", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiPutThemeSet(t, h, owner, "evening", apiTestEveningSet)
		if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"display_theme_set":"evening"}`); status != 200 {
			t.Fatalf("follow the set: %d %v", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		data := apiPutThemeSet(t, h, owner, "evening", `{"id":"evening","name":{"zh":"傍晚","en":"Evening"},"day_parts":[{"start":"06:00","theme":"office-light"},{"start":"12:00","theme":"modern-office-desk-day"},{"start":"22:00","theme":"office"}]}`)

		parts := []any{
			map[string]any{"start": "06:00", "theme": "office-light"},
			map[string]any{"start": "12:00", "theme": "modern-office-desk-day"},
			map[string]any{"start": "22:00", "theme": "office"},
		}
		apiWantValue(t, "display_theme_set", data["display_theme_set"], any("evening"))
		apiWantValue(t, "display_theme_schedule", data["display_theme_schedule"], any(parts))
		dashboard.wantFrames(apiTestSettingsFrame(2, "owner"))
		windowWantSetting(t, d, "display.theme_schedule", ptrTo(`[{"start":"06:00","theme":"office-light"},{"start":"12:00","theme":"modern-office-desk-day"},{"start":"22:00","theme":"office"}]`))

		quiet := apiTestListen(t, api, "")
		apiPutThemeSet(t, h, owner, "evening", `{"id":"evening","name":{"zh":"晚上","en":"Night"},"day_parts":[{"start":"06:00","theme":"office-light"},{"start":"12:00","theme":"modern-office-desk-day"},{"start":"22:00","theme":"office"}]}`)
		quiet.wantFrames()

		_, restarted, _, _ := apiTestStackOn(t, d, true)
		_, view := apiJSON(t, restarted, "GET", "/api/settings", owner, "")
		apiWantValue(t, "display_theme_set", view["display_theme_set"], any("evening"))
		apiWantValue(t, "display_theme_schedule", view["display_theme_schedule"], any(parts))
	})

	for _, tc := range []struct{ name, id, body, want string }{
		{"a body id other than the path id", "evening", `{"id":"late","name":{"zh":"晚","en":"Late"},"day_parts":[{"start":"08:00","theme":"office-light"},{"start":"20:00","theme":"office"}]}`,
			`the body's id "late" must equal the path id "evening"`},
		{"a built-in set id", "office", `{"id":"office","name":{"zh":"辦公室","en":"Office"},"day_parts":[{"start":"08:00","theme":"office-light"},{"start":"20:00","theme":"office"}]}`,
			`"office" is a built-in theme set id; a custom set needs its own id`},
		{"one day part", "evening", `{"id":"evening","name":{"zh":"晚","en":"Late"},"day_parts":[{"start":"08:00","theme":"office-light"}]}`,
			`theme set "evening": day_parts must have 2 to 6 entries`},
		{"a blank name", "evening", `{"id":"evening","name":{"zh":"  ","en":"Late"},"day_parts":[{"start":"08:00","theme":"office-light"},{"start":"20:00","theme":"office"}]}`,
			`theme set "evening": name.zh must be 1..80 visible characters`},
		{"a theme that does not exist", "evening", `{"id":"evening","name":{"zh":"晚","en":"Late"},"day_parts":[{"start":"08:00","theme":"office-light"},{"start":"20:00","theme":"nope"}]}`,
			`theme set "evening": day_parts theme must be a built-in theme id or an existing custom theme id: "nope"`},
		{"an exported row with builtin", "evening", `{"builtin":false,"id":"evening","name":{"zh":"晚","en":"Late"},"day_parts":[{"start":"08:00","theme":"office-light"},{"start":"20:00","theme":"office"}]}`,
			`builtin`},
	} {
		t.Run(tc.name+" is refused 422, nothing is filed and no delta fans", func(t *testing.T) {
			api, h, _, owner := newAPITestServer(t)
			dashboard := apiTestListen(t, api, "")

			status, data := apiJSON(t, h, "PUT", "/api/theme-sets/"+tc.id, owner, tc.body)
			if status != 422 {
				t.Fatalf("want 422, got %d (%v)", status, data)
			}
			if msg := apiErrorMessage(t, data); !strings.Contains(msg, tc.want) {
				t.Fatalf("message %q, want it to contain %q", msg, tc.want)
			}
			dashboard.wantFrames()
			apiWantValue(t, "sets", apiThemeSetList(t, h, owner), []any{apiTestOfficeThemeSetItem, apiTestIllustratedThemeSetItem, apiTestOctopusBThemeSetItem, apiTestOctopusGThemeSetItem})
		})
	}

	t.Run("creating past the hundred-set ceiling is refused, while replacing one of the hundred still works", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		body := func(id string) string {
			return `{"id":"` + id + `","name":{"zh":"` + id + `","en":"` + id + `"},"day_parts":[{"start":"08:00","theme":"office-light"},{"start":"20:00","theme":"office"}]}`
		}
		for i := 0; i < maxCustomThemeSets; i++ {
			id := "s" + string(rune('a'+i/26)) + string(rune('a'+i%26))
			apiPutThemeSet(t, h, owner, id, body(id))
		}

		status, data := apiJSON(t, h, "PUT", "/api/theme-sets/onemore", owner, body("onemore"))
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "at most 100 custom theme sets may be saved — delete one first")
		if got := len(apiThemeSetList(t, h, owner).([]any)); got != 4+maxCustomThemeSets {
			t.Fatalf("listed %d sets, want %d", got, 4+maxCustomThemeSets)
		}
		apiPutThemeSet(t, h, owner, "saa", body("saa"))
	})

	t.Run("an authenticated agent identity answers 403 because this row requires admin_agent", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")

		status, data := apiJSON(t, h, "PUT", "/api/theme-sets/evening", agent, apiTestEveningSet)
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
	})
}

func TestHandleDeleteThemeSetApiThemeSetsSetIdDelete(t *testing.T) {
	t.Run("deleting a set nobody follows takes it off the list and fans no settings delta", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiPutThemeSet(t, h, owner, "evening", apiTestEveningSet)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/theme-sets/evening", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"id": "evening", "deleted": true, "display_theme_set": "officraft-illustrated"})
		dashboard.wantFrames()
		apiWantValue(t, "sets", apiThemeSetList(t, h, owner), []any{apiTestOfficeThemeSetItem, apiTestIllustratedThemeSetItem, apiTestOctopusBThemeSetItem, apiTestOctopusGThemeSetItem})
	})

	t.Run("deleting the followed set resets display_theme_set and keeps its day parts as the owner's schedule, also after a restart", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiPutThemeSet(t, h, owner, "evening", apiTestEveningSet)
		if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"display_theme_set":"evening"}`); status != 200 {
			t.Fatalf("follow the set: %d %v", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/theme-sets/evening", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"id": "evening", "deleted": true, "display_theme_set": ""})
		dashboard.wantFrames(apiTestSettingsFrame(2, "owner"))
		parts := []any{
			map[string]any{"start": "08:00", "theme": "office-light"},
			map[string]any{"start": "21:00", "theme": "office"},
		}
		_, restarted, _, _ := apiTestStackOn(t, d, true)
		_, view := apiJSON(t, restarted, "GET", "/api/settings", owner, "")
		apiWantValue(t, "display_theme_set", view["display_theme_set"], any(""))
		apiWantValue(t, "display_theme_schedule", view["display_theme_schedule"], any(parts))
	})

	t.Run("a built-in set id answers 422 and an unknown id 404, and nothing changes", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/theme-sets/office", owner, "")
		if status != 422 {
			t.Fatalf("built-in: want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", `"office" is a built-in theme set and cannot be deleted`)
		status, data = apiJSON(t, h, "DELETE", "/api/theme-sets/harbour", owner, "")
		if status != 404 {
			t.Fatalf("unknown: want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "theme set 'harbour' not found")
		dashboard.wantFrames()
		apiWantValue(t, "sets", apiThemeSetList(t, h, owner), []any{apiTestOfficeThemeSetItem, apiTestIllustratedThemeSetItem, apiTestOctopusBThemeSetItem, apiTestOctopusGThemeSetItem})
	})
}

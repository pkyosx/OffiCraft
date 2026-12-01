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

func TestHandleListThemeSetsApiThemeSetsGet(t *testing.T) {
	t.Run("the shipped office set lists with its names and the day parts 00120 writes", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		apiWantValue(t, "body", apiThemeSetList(t, h, owner), []any{apiTestOfficeThemeSet})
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

		apiWantValue(t, "before", apiThemeSetList(t, h, owner), []any{apiTestOfficeThemeSet})

		apiPutTheme(t, h, owner, "dusk", `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"}}`)
		apiWantValue(t, "after", apiThemeSetList(t, h, owner), []any{
			apiTestOfficeThemeSet,
			map[string]any{
				"id":   "dusk-desk",
				"name": map[string]any{"zh": "黃昏桌", "en": "Dusk desk"},
				"day_parts": []any{
					map[string]any{"start": "07:00", "theme": "modern-office-desk-day"},
					map[string]any{"start": "17:00", "theme": "dusk"},
				},
			},
		})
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
	t.Run("the shipped file decodes, and its office set is the schedule 00120 writes", func(t *testing.T) {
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
		{"one day part", `[{"id":"a1","name":{"zh":"甲","en":"A"},"day_parts":[{"start":"08:00","theme":"office"}]}]`, `theme set "a1": display_theme_schedule must have 0 entries, or 2 to 6`},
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
	if err != nil || refusal != `display_theme_schedule theme must be a built-in theme id or an existing custom theme id: "dusk"` {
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

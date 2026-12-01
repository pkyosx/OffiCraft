package main

import (
	"testing"

	"github.com/pressly/goose/v3"
)

const illustratedDefaultSchedule00136 = `[{"start":"06:00","theme":"officraft-illustrated-morning"},{"start":"11:30","theme":"officraft-illustrated-noon"},{"start":"16:00","theme":"officraft-illustrated-dusk"},{"start":"18:30","theme":"officraft-illustrated-night"}]`

func TestMigration00136(t *testing.T) {
	type appearance struct{ set, schedule, theme string }
	illustrated := appearance{"officraft-illustrated", illustratedDefaultSchedule00136, "officraft-illustrated-morning"}
	office := appearance{"office", deskDefaultSchedule00120, "modern-office-desk-day"}
	movedDusk := `[{"start":"06:00","theme":"modern-office-desk-day"},{"start":"17:00","theme":"modern-office-desk-dusk"},{"start":"18:30","theme":"modern-office-desk-night"}]`

	for _, tc := range []struct {
		name   string
		before map[string]string
		want   appearance
	}{
		{"a fresh install starts on the illustrated set", nil, illustrated},
		{"an unclaimed station with an empty password hash starts on the illustrated set",
			map[string]string{"auth.password_hash": ""}, illustrated},
		{"an unclaimed station whose office schedule is spaced differently starts on the illustrated set",
			map[string]string{"display.theme_schedule": `[ {"start":"06:00", "theme":"modern-office-desk-day"}, {"start":"16:00","theme":"modern-office-desk-dusk"}, {"start":"18:30","theme":"modern-office-desk-night"} ]`},
			illustrated},
		{"a claimed station on the office default keeps it",
			map[string]string{"auth.password_hash": "hash"}, office},
		{"an unclaimed station with its own schedule keeps it",
			map[string]string{"display.theme_schedule": movedDusk},
			appearance{"office", movedDusk, "modern-office-desk-day"}},
		{"an unclaimed station on the office set with another theme keeps it",
			map[string]string{"display.theme": "modern-office-desk-night"},
			appearance{"office", deskDefaultSchedule00120, "modern-office-desk-night"}},
		{"an unclaimed station following no set keeps the office schedule",
			map[string]string{"display.theme_set": ""},
			appearance{"", deskDefaultSchedule00120, "modern-office-desk-day"}},
		{"an unclaimed station with an unreadable schedule keeps it",
			map[string]string{"display.theme_schedule": "not json"},
			appearance{"office", "not json", "modern-office-desk-day"}},
		{"a claimed station on the illustrated set keeps it",
			map[string]string{"auth.password_hash": "hash", "display.theme_set": "officraft-illustrated",
				"display.theme_schedule": illustratedDefaultSchedule00136, "display.theme": "officraft-illustrated-night"},
			appearance{"officraft-illustrated", illustratedDefaultSchedule00136, "officraft-illustrated-night"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := openMigratedTo(t, 135)
			for k, v := range tc.before {
				putSetting00120(t, db, k, v)
			}
			if err := goose.UpTo(db, "migrations", 136); err != nil {
				t.Fatalf("goose up to 136: %v", err)
			}
			got := appearance{
				setting00120(t, db, "display.theme_set"),
				setting00120(t, db, "display.theme_schedule"),
				setting00120(t, db, "display.theme"),
			}
			if got != tc.want {
				t.Fatalf("after 00136 = %+v, want %+v", got, tc.want)
			}
		})
	}

	t.Run("the schedule it writes is the illustrated set as theme_sets.json lists it", func(t *testing.T) {
		for _, set := range builtinThemeSets {
			if set.Id == "officraft-illustrated" {
				if got := encodeThemeSchedule(set.DayParts); got != illustratedDefaultSchedule00136 {
					t.Fatalf("theme_sets.json day parts = %s, want %s", got, illustratedDefaultSchedule00136)
				}
				return
			}
		}
		t.Fatal("theme_sets.json lists no officraft-illustrated set")
	})

	t.Run("down leaves the illustrated set in place", func(t *testing.T) {
		db := openMigratedTo(t, 136)
		if err := goose.DownTo(db, "migrations", 135); err != nil {
			t.Fatalf("goose down to 135: %v", err)
		}
		if got := setting00120(t, db, "display.theme_set"); got != "officraft-illustrated" {
			t.Fatalf("display.theme_set after the Down = %q, want officraft-illustrated", got)
		}
	})
}

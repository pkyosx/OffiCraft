package main

import (
	"testing"

	"github.com/pressly/goose/v3"
)

func TestMigration00134(t *testing.T) {
	for _, tc := range []struct {
		name     string
		schedule string
		want     string
	}{
		{"a fresh install follows the office set", "", "office"},
		{"a schedule equal to the office set follows it, spacing aside",
			`[ {"start":"06:00", "theme":"modern-office-desk-day"}, {"start":"16:00","theme":"modern-office-desk-dusk"}, {"start":"18:30","theme":"modern-office-desk-night"} ]`, "office"},
		{"a schedule with one time moved stays the owner's own",
			`[{"start":"06:00","theme":"modern-office-desk-day"},{"start":"17:00","theme":"modern-office-desk-dusk"},{"start":"18:30","theme":"modern-office-desk-night"}]`, "<absent>"},
		{"a schedule with one theme swapped stays the owner's own",
			`[{"start":"06:00","theme":"modern-office-desk-day"},{"start":"16:00","theme":"office"},{"start":"18:30","theme":"modern-office-desk-night"}]`, "<absent>"},
		{"a schedule switched off stays off", `[]`, "<absent>"},
		{"an unparseable schedule stays the owner's own", "not json", "<absent>"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := openMigratedTo(t, 133)
			if tc.schedule != "" {
				putSetting00120(t, db, "display.theme_schedule", tc.schedule)
			}
			before := setting00120(t, db, "display.theme_schedule")
			if err := goose.UpTo(db, "migrations", 134); err != nil {
				t.Fatalf("goose up to 134: %v", err)
			}
			if got := setting00120(t, db, "display.theme_set"); got != tc.want {
				t.Fatalf("display.theme_set = %q, want %q", got, tc.want)
			}
			if got := setting00120(t, db, "display.theme_schedule"); got != before {
				t.Fatalf("display.theme_schedule = %q, want it untouched (%q)", got, before)
			}
		})
	}

	t.Run("a station whose theme kept 00120 off its schedule gets no set", func(t *testing.T) {
		db := openMigratedTo(t, 119)
		putSetting00120(t, db, "display.theme", "midnight")
		if err := goose.UpTo(db, "migrations", 134); err != nil {
			t.Fatalf("goose up to 134: %v", err)
		}
		if got := setting00120(t, db, "display.theme_set"); got != "<absent>" {
			t.Fatalf("display.theme_set = %q, want it absent", got)
		}
	})

	t.Run("down removes the set and leaves the schedule as stored", func(t *testing.T) {
		db := openMigratedTo(t, 134)
		if err := goose.DownTo(db, "migrations", 133); err != nil {
			t.Fatalf("goose down to 133: %v", err)
		}
		if got := setting00120(t, db, "display.theme_set"); got != "<absent>" {
			t.Fatalf("display.theme_set after the Down = %q, want it absent", got)
		}
		if got := setting00120(t, db, "display.theme_schedule"); got != deskDefaultSchedule00120 {
			t.Fatalf("display.theme_schedule after the Down = %q, want the office day parts", got)
		}
		if err := goose.UpTo(db, "migrations", 134); err != nil {
			t.Fatalf("goose up again: %v", err)
		}
		if got := setting00120(t, db, "display.theme_set"); got != "office" {
			t.Fatalf("display.theme_set after up-down-up = %q, want office", got)
		}
	})
}

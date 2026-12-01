package main

import (
	"testing"

	"github.com/pressly/goose/v3"
)

func TestMigration00135(t *testing.T) {
	t.Run("the table refuses a row whose body id is not its key", func(t *testing.T) {
		db := openMigratedTo(t, 135)
		if _, err := db.Exec(`INSERT INTO custom_theme_set (set_id, theme_set, order_idx) VALUES ('a1', '{"id":"b2"}', 0)`); err == nil {
			t.Fatal("a mismatched id was stored")
		}
		if _, err := db.Exec(`INSERT INTO custom_theme_set (set_id, theme_set, order_idx) VALUES ('a1', '{"id":"a1"}', 0)`); err != nil {
			t.Fatalf("a matching row was refused: %v", err)
		}
	})

	t.Run("down drops the table and clears a followed custom set, keeping the schedule and a followed built-in set", func(t *testing.T) {
		for _, tc := range []struct{ followed, want string }{{"evening", ""}, {"office", "office"}} {
			db := openMigratedTo(t, 135)
			if _, err := db.Exec(`INSERT INTO custom_theme_set (set_id, theme_set, order_idx) VALUES ('evening', '{"id":"evening"}', 0)`); err != nil {
				t.Fatalf("insert: %v", err)
			}
			putSetting00120(t, db, "display.theme_set", tc.followed)
			if err := goose.DownTo(db, "migrations", 134); err != nil {
				t.Fatalf("goose down to 134: %v", err)
			}
			want := tc.want
			if want == "" {
				want = "<absent>"
			}
			if got := setting00120(t, db, "display.theme_set"); got != want {
				t.Fatalf("followed %s: display.theme_set after the Down = %q, want %q", tc.followed, got, want)
			}
			if got := setting00120(t, db, "display.theme_schedule"); got != deskDefaultSchedule00120 {
				t.Fatalf("display.theme_schedule after the Down = %q, want it kept", got)
			}
			var n int
			if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE name = 'custom_theme_set'`).Scan(&n); err != nil || n != 0 {
				t.Fatalf("custom_theme_set still exists (n=%d, err=%v)", n, err)
			}
			if err := goose.UpTo(db, "migrations", 135); err != nil {
				t.Fatalf("goose up again: %v", err)
			}
		}
	})
}

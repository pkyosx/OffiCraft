package main

import (
	"database/sql"
	"testing"

	"github.com/pressly/goose/v3"
)

func putTheme00133(t *testing.T, db *sql.DB, id, bundle string) {
	t.Helper()
	if _, err := db.Exec(`INSERT INTO custom_theme (theme_id, bundle, order_idx, updated_at) VALUES (?, ?, 0, 0)`,
		id, bundle); err != nil {
		t.Fatalf("seed %s: %v", id, err)
	}
}

func theme00133(t *testing.T, db *sql.DB, id string) string {
	t.Helper()
	var bundle string
	if err := db.QueryRow(`SELECT bundle FROM custom_theme WHERE theme_id = ?`, id).Scan(&bundle); err != nil {
		t.Fatalf("read %s: %v", id, err)
	}
	return bundle
}

func TestMigration00133(t *testing.T) {
	t.Run("up removes the CEO avatar from stored themes and keeps every other avatar and field", func(t *testing.T) {
		db := openMigratedTo(t, 132)
		putTheme00133(t, db, "dusk",
			`{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"},"avatars":{"owner":"data:image/png;base64,AAAA","staff":"data:image/png;base64,BBBB"}}`)
		putTheme00133(t, db, "solo",
			`{"id":"solo","name":"Solo","colors":{"--color-bg":"#101418"},"avatars":{"owner":"data:image/png;base64,AAAA"}}`)
		putTheme00133(t, db, "plain", `{"id":"plain","name":"Plain","colors":{"--color-bg":"#222222"}}`)

		if err := goose.UpTo(db, "migrations", 133); err != nil {
			t.Fatalf("goose up to 133: %v", err)
		}

		for id, want := range map[string]string{
			"dusk":  `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"},"avatars":{"staff":"data:image/png;base64,BBBB"}}`,
			"solo":  `{"id":"solo","name":"Solo","colors":{"--color-bg":"#101418"},"avatars":{}}`,
			"plain": `{"id":"plain","name":"Plain","colors":{"--color-bg":"#222222"}}`,
		} {
			if got := theme00133(t, db, id); got != want {
				t.Fatalf("theme %s after 00133 = %s, want %s", id, got, want)
			}
		}
	})

	t.Run("down leaves the themes as up left them", func(t *testing.T) {
		db := openMigratedTo(t, 132)
		putTheme00133(t, db, "dusk",
			`{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"},"avatars":{"owner":"data:image/png;base64,AAAA","staff":"data:image/png;base64,BBBB"}}`)
		if err := goose.UpTo(db, "migrations", 133); err != nil {
			t.Fatalf("goose up to 133: %v", err)
		}

		if err := goose.DownTo(db, "migrations", 132); err != nil {
			t.Fatalf("goose down to 132: %v", err)
		}

		want := `{"id":"dusk","name":"Dusk","colors":{"--color-bg":"#101418"},"avatars":{"staff":"data:image/png;base64,BBBB"}}`
		if got := theme00133(t, db, "dusk"); got != want {
			t.Fatalf("theme after the Down = %s, want %s", got, want)
		}
	})
}

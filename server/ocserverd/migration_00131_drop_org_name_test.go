package main

import (
	"database/sql"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/pressly/goose/v3"
)

func openAt130(t *testing.T) *sql.DB {
	t.Helper()
	db, err := openSQLite(filepath.Join(t.TempDir(), "org-name.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	goose.SetBaseFS(embeddedMigrations)
	if err := goose.SetDialect("sqlite3"); err != nil {
		t.Fatalf("goose dialect: %v", err)
	}
	if err := goose.UpTo(db, "migrations", 130); err != nil {
		t.Fatalf("goose up to 130: %v", err)
	}
	return db
}

func settings00131(t *testing.T, db *sql.DB, keys ...string) map[string]string {
	t.Helper()
	out := map[string]string{}
	for _, key := range keys {
		var v string
		err := db.QueryRow(`SELECT value FROM setting WHERE key = ?`, key).Scan(&v)
		if err == sql.ErrNoRows {
			continue
		}
		if err != nil {
			t.Fatalf("read %s: %v", key, err)
		}
		out[key] = v
	}
	return out
}

func TestMigration00131(t *testing.T) {
	keys := []string{"org.name", "owner.name", "auth.totp_secret"}

	t.Run("the studio name row goes and the owner name and an armed TOTP secret stay", func(t *testing.T) {
		db := openAt130(t)
		for k, v := range map[string]string{
			"org.name":         "Studio Nine",
			"owner.name":       "Eva",
			"auth.totp_secret": "JBSWY3DPEHPK3PXP",
		} {
			if _, err := db.Exec(`INSERT INTO setting (key, value, updated_at) VALUES (?, ?, 0)`, k, v); err != nil {
				t.Fatalf("seed %s: %v", k, err)
			}
		}
		if err := goose.UpTo(db, "migrations", 131); err != nil {
			t.Fatalf("goose up to 131: %v", err)
		}
		want := map[string]string{"owner.name": "Eva", "auth.totp_secret": "JBSWY3DPEHPK3PXP"}
		if got := settings00131(t, db, keys...); !reflect.DeepEqual(got, want) {
			t.Fatalf("after 00131 = %v, want %v", got, want)
		}
	})

	t.Run("a station that never named the studio migrates with its settings unchanged", func(t *testing.T) {
		db := openAt130(t)
		if _, err := db.Exec(`INSERT INTO setting (key, value, updated_at) VALUES ('owner.name', 'Eva', 0)`); err != nil {
			t.Fatalf("seed: %v", err)
		}
		if err := goose.UpTo(db, "migrations", 131); err != nil {
			t.Fatalf("goose up to 131: %v", err)
		}
		if got, want := settings00131(t, db, keys...), map[string]string{"owner.name": "Eva"}; !reflect.DeepEqual(got, want) {
			t.Fatalf("after 00131 = %v, want %v", got, want)
		}
	})

	t.Run("down restores no studio name", func(t *testing.T) {
		db := openAt130(t)
		if _, err := db.Exec(`INSERT INTO setting (key, value, updated_at) VALUES ('org.name', 'Studio Nine', 0)`); err != nil {
			t.Fatalf("seed: %v", err)
		}
		if err := goose.UpTo(db, "migrations", 131); err != nil {
			t.Fatalf("goose up to 131: %v", err)
		}
		if err := goose.DownTo(db, "migrations", 130); err != nil {
			t.Fatalf("goose down to 130: %v", err)
		}
		if got := settings00131(t, db, keys...); len(got) != 0 {
			t.Fatalf("after the Down = %v, want no rows", got)
		}
	})
}

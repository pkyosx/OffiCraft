package main

import (
	"path/filepath"
	"reflect"
	"testing"

	"github.com/pressly/goose/v3"
)

func TestMigration00144(t *testing.T) {
	t.Run("the two Codex round rows go and the shared percentages stay", func(t *testing.T) {
		db, err := openSQLite(filepath.Join(t.TempDir(), "codex-rounds.db"))
		if err != nil {
			t.Fatalf("open: %v", err)
		}
		t.Cleanup(func() { db.Close() })
		goose.SetBaseFS(embeddedMigrations)
		if err := goose.SetDialect("sqlite3"); err != nil {
			t.Fatalf("goose dialect: %v", err)
		}
		if err := goose.UpTo(db, "migrations", 143); err != nil {
			t.Fatalf("goose up to 143: %v", err)
		}
		for k, v := range map[string]string{
			"codex.compaction_threshold": "5", "codex.notice_round": "4",
			"ctx.notice_pct": "45", "ctx.handover_pct": "65",
		} {
			if _, err := db.Exec(`INSERT INTO setting (key, value, updated_at) VALUES (?, ?, 0)`, k, v); err != nil {
				t.Fatalf("seed %s: %v", k, err)
			}
		}
		if err := goose.UpTo(db, "migrations", 144); err != nil {
			t.Fatalf("goose up to 144: %v", err)
		}
		want := map[string]string{"ctx.notice_pct": "45", "ctx.handover_pct": "65"}
		got := settings00131(t, db, "codex.compaction_threshold", "codex.notice_round", "ctx.notice_pct", "ctx.handover_pct")
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("after 00144 = %v, want %v", got, want)
		}
	})
}

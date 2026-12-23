package main

import (
	"path/filepath"
	"testing"

	"github.com/pressly/goose/v3"
)

func TestMigration00140(t *testing.T) {
	db, err := openSQLite(filepath.Join(t.TempDir(), "external.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	goose.SetBaseFS(embeddedMigrations)
	if err := goose.SetDialect("sqlite3"); err != nil {
		t.Fatalf("goose dialect: %v", err)
	}
	if err := goose.UpTo(db, "migrations", 139); err != nil {
		t.Fatalf("up to 139: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO reply_card (id, from_member, kind, summary, status, created_ts, answered_ts, answer_text)
		VALUES ('rc-1', 'kip', 'decision', 's', 'answered', 1, 2, 'yes'), ('rc-2', 'kip', 'decision', 's', 'waiting', 3, 0, '')`); err != nil {
		t.Fatalf("seed: %v", err)
	}
	wantOwnerCards := func() {
		t.Helper()
		var answer string
		var cards int
		if err := db.QueryRow(`SELECT (SELECT answer_text FROM reply_card WHERE id = 'rc-1'), (SELECT COUNT(*) FROM reply_card)`).Scan(&answer, &cards); err != nil {
			t.Fatal(err)
		}
		if answer != "yes" || cards != 2 {
			t.Fatalf("answer %q, %d cards; want \"yes\" and 2", answer, cards)
		}
	}
	if err := goose.UpTo(db, "migrations", 140); err != nil {
		t.Fatalf("up: %v", err)
	}
	wantOwnerCards()
	c, err := getReplyCardOn(db, "rc-1")
	if err != nil || c == nil || c.IsExternal || answeredExternally(*c) || c.ExternalMessage != "" || c.InternalNote != "" {
		t.Fatalf("an existing card reads back as %+v, %v; want an owner card", c, err)
	}
	if _, err := db.Exec(`UPDATE reply_card SET external_token = 'same'`); err == nil {
		t.Fatal("two cards took the same link token")
	}
	if err := goose.DownTo(db, "migrations", 139); err != nil {
		t.Fatalf("down: %v", err)
	}
	wantOwnerCards()
	if err := goose.UpTo(db, "migrations", 140); err != nil {
		t.Fatalf("up again: %v", err)
	}
}

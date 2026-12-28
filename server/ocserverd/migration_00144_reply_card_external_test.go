package main

import (
	"path/filepath"
	"testing"

	"github.com/pressly/goose/v3"
)

func TestMigration00144(t *testing.T) {
	db, err := openSQLite(filepath.Join(t.TempDir(), "external.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	goose.SetBaseFS(embeddedMigrations)
	if err := goose.SetDialect("sqlite3"); err != nil {
		t.Fatalf("goose dialect: %v", err)
	}
	if err := goose.UpTo(db, "migrations", 143); err != nil {
		t.Fatalf("up to 143: %v", err)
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
	if err := goose.UpTo(db, "migrations", 144); err != nil {
		t.Fatalf("up: %v", err)
	}
	wantOwnerCards()
	c, err := getReplyCardOn(db, "rc-1")
	if err != nil || c == nil || c.IsExternal || answeredExternally(*c) || c.ExternalWaitingFor != "" ||
		c.ExternalAllowAttachments || c.ExternalAnswerAttachments != nil || c.ExternalLinkRevoked || c.AnswerText != "yes" {
		t.Fatalf("an existing card reads back as %+v, %v; want an owner card", c, err)
	}
	var by string
	if err := db.QueryRow(`SELECT (SELECT answered_by FROM reply_card WHERE id = 'rc-1') || '|' ||
		(SELECT answered_by FROM reply_card WHERE id = 'rc-2')`).Scan(&by); err != nil || by != "owner|" {
		t.Fatalf("answered_by = %q, %v; want the owner on the answered card alone", by, err)
	}
	if _, err := db.Exec(`INSERT INTO reply_card (id, kind, status, is_external, answered_ts, approval_ts, answered_by, answer_text, approval_note, answer_attachments)
		VALUES ('rc-3', 'decision', 'review', 1, 5, 0, 'external', 'theirs', '', '[{"id":"att-theirs"}]'),
			('rc-4', 'decision', 'waiting_external', 1, 0, 0, '', '', '', '[]'),
			('rc-5', 'decision', 'answered', 1, 5, 6, 'external', 'theirs', 'added',
				'[{"id":"att-theirs"},{"by_owner":true,"filename":"seats.txt","id":"att-own-1"},{"by_owner":true,"id":"att-own-2"}]'),
			('rc-6', 'decision', 'answered', 1, 7, 0, 'owner_instead', 'own', '', '[{"id":"att-own-3"}]')`); err != nil {
		t.Fatalf("seed external: %v", err)
	}
	if err := goose.DownTo(db, "migrations", 143); err != nil {
		t.Fatalf("down: %v", err)
	}
	var left string
	if err := db.QueryRow(`SELECT group_concat(status || ':' || answer_text || ':' || answered_ts || ':' || answer_attachments, ' ') FROM
		(SELECT * FROM reply_card WHERE id IN ('rc-3', 'rc-4', 'rc-5', 'rc-6') ORDER BY id)`).Scan(&left); err != nil {
		t.Fatal(err)
	}
	want := `waiting::0.0:[] waiting::0.0:[] ` +
		`answered:added:6.0:[{"filename":"seats.txt","id":"att-own-1"},{"id":"att-own-2"}] ` +
		`answered:own:7.0:[{"id":"att-own-3"}]`
	if left != want {
		t.Fatalf("external cards after down:\n%s\nwant what the owner wrote and attached, and nothing of the external answer:\n%s", left, want)
	}
	if _, err := db.Exec(`DELETE FROM reply_card WHERE id IN ('rc-3', 'rc-4', 'rc-5', 'rc-6')`); err != nil {
		t.Fatal(err)
	}
	wantOwnerCards()
	if err := goose.UpTo(db, "migrations", 144); err != nil {
		t.Fatalf("up again: %v", err)
	}
}

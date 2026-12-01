package main

import (
	"database/sql"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/pressly/goose/v3"
)

func openMigratedTo(t *testing.T, version int64) *sql.DB {
	t.Helper()
	db, err := openSQLite(filepath.Join(t.TempDir(), "station.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	goose.SetBaseFS(embeddedMigrations)
	if err := goose.SetDialect("sqlite3"); err != nil {
		t.Fatalf("goose dialect: %v", err)
	}
	if err := goose.UpTo(db, "migrations", version); err != nil {
		t.Fatalf("goose up to %d: %v", version, err)
	}
	return db
}

func blobIDs00132(t *testing.T, db *sql.DB) []string {
	t.Helper()
	rows, err := db.Query(`SELECT id FROM chat_attachment ORDER BY id`)
	if err != nil {
		t.Fatalf("list blobs: %v", err)
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			t.Fatalf("scan: %v", err)
		}
		out = append(out, id)
	}
	return out
}

func TestMigration00132(t *testing.T) {
	t.Run("up adds a table that holds one image per member and state and refuses any other state", func(t *testing.T) {
		db := openMigratedTo(t, 132)
		if _, err := db.Exec(`INSERT INTO member_avatar_state (member_id, state, attachment_id) VALUES
			('kip', 'idle', 'ava-idle'), ('kip', 'busy', 'ava-busy')`); err != nil {
			t.Fatalf("insert: %v", err)
		}
		if _, err := db.Exec(`INSERT INTO member_avatar_state (member_id, state, attachment_id)
			VALUES ('kip', 'idle', 'ava-second')`); err == nil {
			t.Fatalf("a second idle image for the same member was accepted")
		}
		if _, err := db.Exec(`INSERT INTO member_avatar_state (member_id, state, attachment_id)
			VALUES ('kip', 'offline', 'ava-offline')`); err == nil {
			t.Fatalf("an offline image was accepted")
		}
	})

	t.Run("down deletes the state images' blobs and the table, and leaves the default avatar and other blobs", func(t *testing.T) {
		db := openMigratedTo(t, 132)
		if _, err := db.Exec(`INSERT INTO chat_attachment (id, mime, data) VALUES
			('ava-default', 'image/png', x'89'), ('ava-busy', 'image/gif', x'47'),
			('ava-idle', 'image/png', x'89'), ('att-chat', 'image/png', x'89')`); err != nil {
			t.Fatalf("seed blobs: %v", err)
		}
		if _, err := db.Exec(`INSERT INTO member_avatar_state (member_id, state, attachment_id) VALUES
			('kip', 'busy', 'ava-busy'), ('mira', 'idle', 'ava-idle')`); err != nil {
			t.Fatalf("seed states: %v", err)
		}

		if err := goose.DownTo(db, "migrations", 131); err != nil {
			t.Fatalf("goose down to 131: %v", err)
		}

		if got, want := blobIDs00132(t, db), []string{"att-chat", "ava-default"}; !reflect.DeepEqual(got, want) {
			t.Fatalf("blobs after the Down = %v, want %v", got, want)
		}
		var n int
		if err := db.QueryRow(`SELECT count(*) FROM sqlite_master WHERE name = 'member_avatar_state'`).Scan(&n); err != nil || n != 0 {
			t.Fatalf("member_avatar_state after the Down: count %d, %v", n, err)
		}
	})
}

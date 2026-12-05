package main

import (
	"database/sql"
	"reflect"
	"testing"

	"github.com/pressly/goose/v3"
)

func memberCostRows00138(t *testing.T, db *sql.DB, cols string) [][]any {
	t.Helper()
	rows, err := db.Query(`SELECT id, ` + cols + ` FROM member WHERE id IN ('kip', 'ow-1') ORDER BY id`)
	if err != nil {
		t.Fatalf("read member: %v", err)
	}
	defer rows.Close()
	n := len(dalSplitColumns(cols)) + 1
	var out [][]any
	for rows.Next() {
		vals := make([]any, n)
		ptrs := make([]any, n)
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			t.Fatalf("scan: %v", err)
		}
		out = append(out, vals)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("rows: %v", err)
	}
	return out
}

func TestMigration00138(t *testing.T) {
	seed := func(t *testing.T, db *sql.DB) {
		t.Helper()
		if _, err := db.Exec(`INSERT INTO member (id, name, kind, roster_status, banked_cost, session_boot_ts)
			VALUES ('kip', 'Kip', 'staff', 'active', 12.5, 1700000001),
			       ('ow-1', 'Wren', 'outsource', 'active', 3.25, 0)`); err != nil {
			t.Fatalf("seed at 137: %v", err)
		}
	}

	t.Run("existing rows keep their banked cost and start with no session banked", func(t *testing.T) {
		db := openMigratedTo(t, 137)
		seed(t, db)
		before := memberCostRows00138(t, db, "name, kind, roster_status, banked_cost, session_boot_ts")

		if err := goose.UpTo(db, "migrations", 138); err != nil {
			t.Fatalf("goose up to 138: %v", err)
		}

		if after := memberCostRows00138(t, db, "name, kind, roster_status, banked_cost, session_boot_ts"); !reflect.DeepEqual(after, before) {
			t.Fatalf("rows changed by the migration:\n before %v\n after  %v", before, after)
		}
		got := memberCostRows00138(t, db, "session_cost_banked")
		want := [][]any{{"kip", 0.0}, {"ow-1", 0.0}}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("session_cost_banked = %v, want %v", got, want)
		}
	})

	t.Run("down drops the column and keeps the banked cost", func(t *testing.T) {
		db := openMigratedTo(t, 137)
		seed(t, db)
		if err := goose.UpTo(db, "migrations", 138); err != nil {
			t.Fatalf("goose up to 138: %v", err)
		}
		if err := goose.DownTo(db, "migrations", 137); err != nil {
			t.Fatalf("goose down to 137: %v", err)
		}
		var cols int
		if err := db.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('member') WHERE name = 'session_cost_banked'`).Scan(&cols); err != nil {
			t.Fatalf("pragma_table_info: %v", err)
		}
		if cols != 0 {
			t.Fatalf("after the Down: %d session_cost_banked columns, want 0", cols)
		}
		got := memberCostRows00138(t, db, "banked_cost")
		want := [][]any{{"kip", 12.5}, {"ow-1", 3.25}}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("banked_cost after the Down = %v, want %v", got, want)
		}
	})
}

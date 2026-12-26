package main

import (
	"database/sql"
	"reflect"
	"testing"

	"github.com/pressly/goose/v3"
)

func webhookRows00142(t *testing.T, db *sql.DB) [][]any {
	t.Helper()
	var out [][]any
	for _, q := range []string{
		`SELECT token, member_id, endpoint_id, purpose, status, created_ts, platform, signing_secret,
			last_received_ts, delivered_count, dropped_count, last_drop_reason FROM webhook_endpoint ORDER BY token`,
		`SELECT token, ts, outcome, headers, body, truncated FROM webhook_request_log ORDER BY id`,
	} {
		rows, err := db.Query(q)
		if err != nil {
			t.Fatal(err)
		}
		cols, _ := rows.Columns()
		for rows.Next() {
			vals, ptrs := make([]any, len(cols)), make([]any, len(cols))
			for i := range vals {
				ptrs[i] = &vals[i]
			}
			if err := rows.Scan(ptrs...); err != nil {
				t.Fatal(err)
			}
			out = append(out, vals)
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		rows.Close()
	}
	return out
}

func TestMigration00142(t *testing.T) {
	exec := func(t *testing.T, db *sql.DB, q string) {
		t.Helper()
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	count := func(t *testing.T, db *sql.DB, table string) (n int) {
		t.Helper()
		if err := db.QueryRow(`SELECT count(*) FROM ` + table).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	start := func(t *testing.T) (*sql.DB, [][]any) {
		t.Helper()
		db := openMigratedTo(t, 141)
		exec(t, db, `INSERT INTO member (id, name, kind, roster_status) VALUES ('kip', 'Kip', 'staff', 'active'), ('ann', 'Ann', 'staff', 'active')`)
		exec(t, db, `INSERT INTO webhook_endpoint VALUES
			('t1', 'kip', 'a', 'why', 'enabled', 1.5, 'generic', NULL, 2.5, 3, 4, 'disabled'),
			('t2', 'ann', 'b', '', 'disabled', 5.5, 'slack', 's3cret', 0, 0, 0, '')`)
		exec(t, db, `INSERT INTO webhook_request_log (token, ts, outcome, headers, body, truncated) VALUES ('t1', 6.5, 'delivered', '{}', 'x', 1)`)
		before := webhookRows00142(t, db)
		if len(before) != 3 {
			t.Fatalf("seeded %d rows, want 3", len(before))
		}
		if err := goose.UpTo(db, "migrations", 142); err != nil {
			t.Fatalf("goose up to 142: %v", err)
		}
		return db, before
	}
	connect := func(t *testing.T, db *sql.DB) {
		t.Helper()
		exec(t, db, `INSERT INTO webhook_endpoint (token, member_id, endpoint_id, platform) VALUES ('t3', 'kip', 'c', 'mcp_oauth')`)
		exec(t, db, `INSERT INTO webhook_mcp_connection (id, token, client_hash, access_secret, refresh_hash) VALUES ('mc-1', 't3', 'h', 's', 'r')`)
	}

	t.Run("existing endpoints and their request logs are carried over", func(t *testing.T) {
		db, before := start(t)
		if after := webhookRows00142(t, db); !reflect.DeepEqual(after, before) {
			t.Fatalf("rows changed:\n before %v\n after  %v", before, after)
		}
	})

	t.Run("a member that leaves still takes its endpoints, logs and connections along", func(t *testing.T) {
		for name, leave := range map[string]string{
			"removed": `UPDATE member SET roster_status = 'removed' WHERE id = 'kip'`,
			"deleted": `DELETE FROM member WHERE id = 'kip'`,
		} {
			db, _ := start(t)
			connect(t, db)
			exec(t, db, leave)
			for table, want := range map[string]int{"webhook_endpoint": 1, "webhook_request_log": 0, "webhook_mcp_connection": 0} {
				if got := count(t, db, table); got != want {
					t.Errorf("%s: %d rows in %s, want %d", name, got, table, want)
				}
			}
		}
	})

	t.Run("two endpoints of one member cannot share an id", func(t *testing.T) {
		db, _ := start(t)
		if _, err := db.Exec(`INSERT INTO webhook_endpoint (token, member_id, endpoint_id) VALUES ('t9', 'kip', 'a')`); err == nil {
			t.Fatal("the duplicate was accepted")
		}
	})

	t.Run("down removes the MCP endpoints and keeps the others working", func(t *testing.T) {
		db, before := start(t)
		connect(t, db)
		if err := goose.DownTo(db, "migrations", 141); err != nil {
			t.Fatalf("goose down to 141: %v", err)
		}
		if after := webhookRows00142(t, db); !reflect.DeepEqual(after, before) {
			t.Fatalf("rows after the Down:\n before %v\n after  %v", before, after)
		}
		exec(t, db, `DELETE FROM member WHERE id = 'kip'`)
		if got := count(t, db, "webhook_request_log"); got != 0 {
			t.Errorf("%d log rows left after the member is deleted", got)
		}
	})
}

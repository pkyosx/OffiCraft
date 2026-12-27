package main

import (
	"database/sql"
	"reflect"
	"testing"

	"github.com/pressly/goose/v3"
)

func TestMigration00142NamesActiveOutsourceAfterTheirTask(t *testing.T) {
	db := openMigratedTo(t, 140)
	if _, err := db.Exec(`INSERT INTO member (id, name, kind, roster_status, linked_task_id, codename, created_ts) VALUES
		('ow-first',     'O-1',    'outsource', 'active',  'T-7',            'O-1',    10),
		('ow-z-gone',      'O-2',    'outsource', 'removed', 'T-8',            'O-2',    10),
		('ow-successor', 'O-3',    'outsource', 'active',  'T-8',            'O-3',    20),
		('ow-tie-a',     'O-4',    'outsource', 'active',  'T-9',            'O-4',    10),
		('ow-tie-b',     'O-5',    'outsource', 'active',  'T-9',            'O-5',    10),
		('ow-named',     'T-10',   'outsource', 'active',  'T-10',           'T-10',   10),
		('ow-named-2',   'T-10-2', 'outsource', 'active',  'T-10',           'T-10-2', 20),
		('ow-old-gone',  'O-6',    'outsource', 'removed', 'T-11',           'O-6',    10),
		('ow-kept-3',    'T-11-3', 'outsource', 'active',  'T-11',           'T-11-3', 20),
		('ow-longer',    'T-70',   'outsource', 'active',  'T-7',            'T-70',   20),
		('ow-long-id',   'Wren',   'outsource', 'active',  't-bcd87ef68a3e', 'Wren',   10),
		('ow-holder',    'T-13',   'outsource', 'removed', 'T-99',           'T-13',   10),
		('ow-blocked',   'O-8',    'outsource', 'active',  'T-13',           'O-8',    10),
		('ow-no-task',   'O-9',    'outsource', 'active',  '',               'O-9',    10),
		('kip',          'Kip',    'staff',     'active',  NULL,             NULL,     10)`); err != nil {
		t.Fatalf("seed at 140: %v", err)
	}

	if err := goose.UpTo(db, "migrations", 142); err != nil {
		t.Fatalf("goose up to 142: %v", err)
	}

	want := map[string][2]string{
		"ow-first":     {"T-7", "T-7"},
		"ow-z-gone":    {"O-2", "O-2"},
		"ow-successor": {"T-8-2", "T-8-2"},
		"ow-tie-a":     {"T-9", "T-9"},
		"ow-tie-b":     {"T-9-2", "T-9-2"},
		"ow-named":     {"T-10", "T-10"},
		"ow-named-2":   {"T-10-2", "T-10-2"},
		"ow-old-gone":  {"O-6", "O-6"},
		"ow-kept-3":    {"T-11-3", "T-11-3"},
		"ow-longer":    {"T-7-2", "T-7-2"},
		"ow-long-id":   {"t-bcd87ef68a3e", "t-bcd87ef68a3e"},
		"ow-holder":    {"T-13", "T-13"},
		"ow-blocked":   {"O-8", "O-8"},
		"ow-no-task":   {"O-9", "O-9"},
		"kip":          {"Kip", ""},
	}
	rows, err := db.Query(`SELECT id, name, codename FROM member WHERE id = 'kip' OR id LIKE 'ow-%'`)
	if err != nil {
		t.Fatalf("read members: %v", err)
	}
	defer rows.Close()
	got := map[string][2]string{}
	for rows.Next() {
		var id, name string
		var codename sql.NullString
		if err := rows.Scan(&id, &name, &codename); err != nil {
			t.Fatalf("scan: %v", err)
		}
		got[id] = [2]string{name, codename.String}
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("rows: %v", err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("names after the migration (id: name, codename):\n got  %v\n want %v", got, want)
	}
}

// The next member hired for a task counts the renamed ones, so its name is free.
func TestMigration00142LeavesTheNextNameFree(t *testing.T) {
	db := openMigratedTo(t, 140)
	if _, err := db.Exec(`INSERT INTO member (id, name, kind, roster_status, linked_task_id, codename, created_ts) VALUES
		('ow-9', 'O-1', 'outsource', 'removed', 'T-7', 'O-1', 10),
		('ow-2', 'O-2', 'outsource', 'active',  'T-7', 'O-2', 20)`); err != nil {
		t.Fatalf("seed at 140: %v", err)
	}
	if err := goose.UpTo(db, "migrations", 142); err != nil {
		t.Fatalf("goose up to 142: %v", err)
	}
	earlier, err := countWorkersOfTaskOn(db, "T-7")
	if err != nil {
		t.Fatalf("count: %v", err)
	}
	next := OutsourceCodename("T-7", earlier)
	if _, err := db.Exec(`INSERT INTO member (id, name, kind, roster_status, linked_task_id, codename, created_ts)
		VALUES ('ow-3', ?, 'outsource', 'active', 'T-7', ?, 30)`, next, next); err != nil {
		t.Fatalf("hire %q after the migration: %v", next, err)
	}
	if next != "T-7-3" {
		t.Fatalf("next name = %q, want T-7-3", next)
	}
}

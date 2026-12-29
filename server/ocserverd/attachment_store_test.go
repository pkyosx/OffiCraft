package main

import (
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func attTestOpen(t *testing.T, path string) *DAL {
	t.Helper()
	wdb, err := openSQLite(path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if err := runMigrations(wdb); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	rdb, err := openSQLiteReadPool(path)
	if err != nil {
		t.Fatalf("open read pool: %v", err)
	}
	d := NewDALPools(wdb, rdb)
	d.useAttachments(openAttachmentStore(d, path))
	t.Cleanup(func() { attTestClose(d) })
	return d
}

func attTestClose(d *DAL) {
	d.attachments.Close()
	_ = d.rdb.Close()
	_ = d.wdb.Close()
}

func attTestNew(t *testing.T) (*DAL, string) {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "officraft.db")
	seed, err := openMigratedSQLite(t, path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	seed.Close()
	return attTestOpen(t, path), path
}

func attTestGet(t *testing.T, d *DAL, id string) *ChatAttachment {
	t.Helper()
	a, err := d.GetChatAttachment(id)
	if err != nil {
		t.Fatalf("GetChatAttachment(%s): %v", id, err)
	}
	return a
}

func attTestDelete(t *testing.T, d *DAL, id string) {
	t.Helper()
	if err := d.inTx(func(tx *writeTx) error {
		_, err := deleteChatAttachmentOn(tx, id)
		return err
	}); err != nil {
		t.Fatalf("delete %s: %v", id, err)
	}
}

// attTestMove moves a closed database file with what its last connection may
// have left beside it.
func attTestMove(t *testing.T, from, to string) {
	t.Helper()
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if err := os.Rename(from+suffix, to+suffix); err != nil && !os.IsNotExist(err) {
			t.Fatal(err)
		}
	}
}

func attTestLastUsed(t *testing.T, d *DAL, id string) sql.NullFloat64 {
	t.Helper()
	st, err := d.attachments.state(id)
	if err != nil || st == nil {
		t.Fatalf("state(%s): %v %v", id, st, err)
	}
	return st.lastUsed
}

func TestOpenAttachmentStore(t *testing.T) {
	name := "a.txt"
	stored := ChatAttachment{ID: "att-1", Mime: "text/plain", Data: []byte("hello"), Filename: &name}

	t.Run("a reopened station finds its attachments, in a file as private as the main one", func(t *testing.T) {
		d, path := attTestNew(t)
		if err := d.PutChatAttachment(stored); err != nil {
			t.Fatal(err)
		}
		attTestClose(d)
		if err := os.Chmod(path, 0o600); err != nil {
			t.Fatal(err)
		}
		d = attTestOpen(t, path)
		if got := attTestGet(t, d, "att-1"); !reflect.DeepEqual(got, &stored) {
			t.Fatalf("want %+v, got %+v", stored, got)
		}
		info, err := os.Stat(filepath.Join(filepath.Dir(path), "officraft-attachments.db"))
		if err != nil || info.Mode().Perm() != 0o600 {
			t.Fatalf("want mode 0600, got %v %v", info, err)
		}
	})

	t.Run("a new station's file has the schema of attachment_schema.sql and nothing more", func(t *testing.T) {
		schemaOf := func(db interface {
			Query(string, ...any) (*sql.Rows, error)
		}) (all []string) {
			rows, err := db.Query(`SELECT type || ' ' || name || ' ' || COALESCE(sql, '') FROM sqlite_master ORDER BY 1`)
			if err != nil {
				t.Fatal(err)
			}
			defer rows.Close()
			for rows.Next() {
				var one string
				if err := rows.Scan(&one); err != nil {
					t.Fatal(err)
				}
				all = append(all, one)
			}
			return all
		}
		written, err := os.ReadFile("attachment_schema.sql")
		if err != nil {
			t.Fatal(err)
		}
		plainPath := filepath.Join(t.TempDir(), "plain.db")
		plain, err := openSQLiteDSN(plainPath, sqliteWriteDSN(plainPath))
		if err != nil {
			t.Fatal(err)
		}
		defer plain.Close()
		if _, err := plain.Exec(string(written)); err != nil {
			t.Fatal(err)
		}
		d, _ := attTestNew(t)
		if err := d.attachments.unavailable; err != nil {
			t.Fatal(err)
		}
		if got, want := schemaOf(d.attachments.r), schemaOf(plain); len(want) == 0 || !reflect.DeepEqual(got, want) {
			t.Fatalf("want %q\ngot %q", want, got)
		}
	})

	t.Run("a missing file is reported, not replaced, and works again once put back", func(t *testing.T) {
		d, path := attTestNew(t)
		if err := d.PutChatAttachment(stored); err != nil {
			t.Fatal(err)
		}
		attTestClose(d)
		file, away := attachmentStorePathFor(path), filepath.Join(t.TempDir(), "away.db")
		attTestMove(t, file, away)

		d = attTestOpen(t, path)
		want := "attachments are unavailable: the attachment file " + file + " is missing; put it back and restart the server, " +
			"or, if it is lost, run `ocserverd attachments-reset`"
		if _, err := d.GetChatAttachment("att-1"); !errors.Is(err, errAttachmentStoreUnavailable) || err.Error() != want {
			t.Fatalf("read: want %q, got %v", want, err)
		}
		if err := d.PutChatAttachment(stored); err == nil || err.Error() != want {
			t.Fatalf("write: want %q, got %v", want, err)
		}
		if a, err := d.listedArtifactBlob("att-1"); a != nil || err != nil {
			t.Fatalf("a listing shows the row without its blob: %v %v", a, err)
		}
		if err := d.PutChat(dalChat("m1", "ann", "bob", 1)); err != nil {
			t.Fatalf("a message without attachments is still stored: %v", err)
		}
		if _, err := os.Stat(file); !os.IsNotExist(err) {
			t.Fatalf("no new file may appear: %v", err)
		}
		attTestClose(d)

		attTestMove(t, away, file)
		if got := attTestGet(t, attTestOpen(t, path), "att-1"); !reflect.DeepEqual(got, &stored) {
			t.Fatalf("want %+v, got %+v", stored, got)
		}
	})

	t.Run("a file the station did not use before is refused", func(t *testing.T) {
		d, path := attTestNew(t)
		other, otherPath := attTestNew(t)
		attTestClose(d)
		attTestClose(other)
		attTestMove(t, attachmentStorePathFor(otherPath), attachmentStorePathFor(path))
		_, err := attTestOpen(t, path).GetChatAttachment("att-1")
		if err == nil || !strings.Contains(err.Error(), "is not the one this station last used") {
			t.Fatalf("got %v", err)
		}
	})

	t.Run("a main database from before the file existed takes the file it finds", func(t *testing.T) {
		d, path := attTestNew(t)
		if err := d.PutChatAttachment(stored); err != nil {
			t.Fatal(err)
		}
		if err := d.DeleteSetting(settingAttachmentStoreID); err != nil {
			t.Fatal(err)
		}
		attTestClose(d)
		if got := attTestGet(t, attTestOpen(t, path), "att-1"); !reflect.DeepEqual(got, &stored) {
			t.Fatalf("want %+v, got %+v", stored, got)
		}
	})
}

func TestCmdAttachmentsReset(t *testing.T) {
	d, path := attTestNew(t)
	attTestClose(d)
	env := func(k string) string {
		if k == "OC_DATABASE_URL" {
			return "sqlite:///" + path
		}
		return ""
	}
	reset := func(t *testing.T, want string) {
		t.Helper()
		var out strings.Builder
		if rc := cmdAttachmentsReset(env, &out); rc != 0 || !strings.HasSuffix(out.String(), want+"\n") {
			t.Fatalf("want rc 0 and %q, got rc=%d %s", want, rc, out.String())
		}
	}
	file, away := attachmentStorePathFor(path), filepath.Join(t.TempDir(), "away.db")
	reset(t, file+" is this station's attachment file; nothing was changed")

	d = attTestOpen(t, path)
	dalPutBlobs(t, d, "att-1")
	attTestClose(d)
	attTestMove(t, file, away)
	reset(t, "the server makes a new, empty attachment file at its next start. "+
		"Attachments from the lost file stay unavailable")
	d = attTestOpen(t, path)
	dalPutBlobs(t, d, "att-2")
	attTestClose(d)

	// The lost file turns up after all.
	attTestMove(t, file, filepath.Join(t.TempDir(), "newer.db"))
	attTestMove(t, away, file)
	reset(t, "the server uses "+file+" at its next start")
	if a := attTestGet(t, attTestOpen(t, path), "att-1"); a == nil {
		t.Fatal("the file put back is not used")
	}
}

func TestAttachmentWritesFollowTheMainTransaction(t *testing.T) {
	d, _ := attTestNew(t)
	dalPutBlobs(t, d, "att-old")
	boom := errors.New("boom")
	if err := d.inTx(func(tx *writeTx) error {
		if err := putChatAttachmentOn(tx, ChatAttachment{ID: "att-new", Mime: "text/plain", Data: []byte("x")}); err != nil {
			return err
		}
		if _, err := deleteChatAttachmentOn(tx, "att-old"); err != nil {
			return err
		}
		if a := attTestGet(t, d, "att-new"); a == nil {
			t.Fatal("the transaction reads its own attachment")
		}
		return boom
	}); err != boom {
		t.Fatalf("want boom, got %v", err)
	}
	if got := dalStoredBlobIDs(t, d); !reflect.DeepEqual(got, []string{"att-old"}) {
		t.Fatalf("a rolled-back transaction changes no attachment, got %v", got)
	}
}

func TestNoMessageWithoutItsAttachment(t *testing.T) {
	d, _ := attTestNew(t)
	if err := d.inTx(func(tx *writeTx) error {
		if err := putChatAttachmentOn(tx, ChatAttachment{ID: "att-1", Mime: "image/png", Data: []byte("x")}); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO setting (key, value) VALUES ('refers-to', 'att-1')`); err != nil {
			return err
		}
		return tx.h.att.h.tx.Rollback()
	}); err == nil {
		t.Fatal("the attachments' commit was meant to fail")
	}
	if v, err := d.GetSetting("refers-to"); err != nil || v != nil {
		t.Fatalf("the main database committed without the attachment: %v %v", v, err)
	}
}

func TestAnExpiredTransactionLetsGoOfTheAttachments(t *testing.T) {
	d, _ := attTestNew(t)
	if err := d.inTx(func(tx *writeTx) error {
		if err := putChatAttachmentOn(tx, ChatAttachment{ID: "att-1", Mime: "image/png", Data: []byte("x")}); err != nil {
			return err
		}
		_, err := tx.Exec(`INSERT INTO setting (key, value) VALUES ('refers-to', 'att-1')`)
		// The limit passed, and the main transaction can still commit.
		tx.h.expire()
		return err
	}); err == nil {
		t.Fatal("the transaction was meant to expire")
	}
	if d.attachments.w.mine() != nil {
		t.Fatal("the attachment half is still open and keeps every other upload waiting")
	}
	if v, err := d.GetSetting("refers-to"); err != nil || v != nil {
		t.Fatalf("the main database committed without the attachment: %v %v", v, err)
	}
}

func TestAttachmentLastUsed(t *testing.T) {
	d, _ := attTestNew(t)
	dalPutBlobs(t, d, "att-1", "att-2")
	if _, err := d.GetTaskArtifactBlob("att-1"); err != nil {
		t.Fatal(err)
	}
	if got := attTestLastUsed(t, d, "att-1"); got.Valid {
		t.Fatalf("a listing is not a use, got %v", got)
	}

	before := nowSecs()
	attTestGet(t, d, "att-1")
	if _, _, err := d.GetChatAttachmentDataWithin("att-2", 100); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"att-1", "att-2"} {
		if got := attTestLastUsed(t, d, id); !got.Valid || got.Float64 < before || got.Float64 > nowSecs() {
			t.Fatalf("%s: want now, got %v", id, got)
		}
	}

	set := func(ts float64) {
		if _, err := d.attachments.w.Exec(`UPDATE attachment SET last_used_ts = ? WHERE id = 'att-1'`, ts); err != nil {
			t.Fatal(err)
		}
	}
	recent := nowSecs() - 1800
	set(recent)
	attTestGet(t, d, "att-1")
	if got := attTestLastUsed(t, d, "att-1"); got.Float64 != recent {
		t.Fatalf("within the hour the record stays: want %v, got %v", recent, got)
	}
	set(nowSecs() - 7200)
	attTestGet(t, d, "att-1")
	if got := attTestLastUsed(t, d, "att-1"); got.Float64 < before {
		t.Fatalf("after an hour it moves on, got %v", got)
	}
}

func TestSettleDeletedAttachments(t *testing.T) {
	t.Run("a deleted attachment is not found, and is removed after seven days", func(t *testing.T) {
		d, _ := attTestNew(t)
		dalPutBlobs(t, d, "att-1", "att-2")
		attTestDelete(t, d, "att-1")
		if a := attTestGet(t, d, "att-1"); a != nil {
			t.Fatalf("got %+v", a)
		}
		for _, tc := range []struct {
			after  time.Duration
			purged int
		}{{7*24*time.Hour - time.Minute, 0}, {7*24*time.Hour + time.Minute, 1}} {
			restored, purged, err := d.settleDeletedAttachments(time.Now().Add(tc.after))
			if err != nil || restored != 0 || purged != tc.purged {
				t.Fatalf("after %s: want %d removed, got %d (%d restored) %v", tc.after, tc.purged, purged, restored, err)
			}
		}
		var content int
		if err := d.attachments.r.QueryRow(`SELECT COUNT(*) FROM attachment_content`).Scan(&content); err != nil || content != 1 {
			t.Fatalf("only att-2's bytes are left: %d %v", content, err)
		}
	})

	t.Run("one removed before the move reached it does not come back", func(t *testing.T) {
		d, path := attTestNew(t)
		attTestLegacySet(t, d)
		attTestDelete(t, d, "att-2")
		if _, purged, err := d.settleDeletedAttachments(time.Now().Add(8 * 24 * time.Hour)); err != nil || purged != 1 {
			t.Fatalf("want 1 removed, got %d %v", purged, err)
		}
		if a := attTestGet(t, d, "att-2"); a != nil {
			t.Fatal("the main database's copy is read again")
		}
		if err := d.moveLegacyAttachments(path, 0); err != nil {
			t.Fatal(err)
		}
		if got := dalStoredBlobIDs(t, d); !reflect.DeepEqual(got, []string{"att-1", "att-3"}) {
			t.Fatalf("got %v", got)
		}
	})

	t.Run("a deletion the main database did not commit is undone at the next round", func(t *testing.T) {
		d, path := attTestNew(t)
		dalPutBlobs(t, d, "att-1", "att-2")
		dalPutChats(t, d, dalChatWithAtts("m1", "ann", "bob", 100, dalAttRef("att-1", "image/png", "a.png")))
		attTestDelete(t, d, "att-2")
		if err := d.inTx(func(tx *writeTx) error {
			if _, err := tx.Exec(`DELETE FROM chat_message`); err != nil {
				return err
			}
			_, err := deleteChatAttachmentOn(tx, "att-1")
			_ = tx.h.tx.Rollback()
			return err
		}); err == nil {
			t.Fatal("the main commit was meant to fail")
		}
		if st, err := d.attachments.state("att-1"); err != nil || st == nil || !st.deleted {
			t.Fatalf("the attachments' commit was meant to go through: %+v %v", st, err)
		}
		d.attachmentUpkeepTick(path, time.Now())
		if a := attTestGet(t, d, "att-1"); a == nil || string(a.Data) != "bytes of att-1" {
			t.Fatalf("the message still refers to it, got %+v", a)
		}
		if a := attTestGet(t, d, "att-2"); a != nil {
			t.Fatal("the other one stays deleted")
		}
	})

	t.Run("restoring the main database from a backup brings a deleted attachment back", func(t *testing.T) {
		d, path := attTestNew(t)
		dalPutBlobs(t, d, "att-1")
		dalPutChats(t, d, dalChatWithAtts("m1", "ann", "bob", 100, dalAttRef("att-1", "image/png", "a.png")))
		res, err := runDatabaseBackup(d.wdb, path, backupReasonManual, time.Now(), 2, "")
		if err != nil || res.Path == "" {
			t.Fatalf("backup: %+v %v", res, err)
		}
		if _, err := d.wdb.Exec(`DELETE FROM chat_message`); err != nil {
			t.Fatal(err)
		}
		attTestDelete(t, d, "att-1")
		attTestClose(d)

		for _, suffix := range []string{"", "-wal", "-shm"} {
			if err := os.Remove(path + suffix); err != nil && !os.IsNotExist(err) {
				t.Fatal(err)
			}
		}
		attTestMove(t, res.Path, path)
		d = attTestOpen(t, path)
		// Past the grace period too: what is referred to is never removed.
		restored, purged, err := d.settleDeletedAttachments(time.Now().Add(30 * 24 * time.Hour))
		if err != nil || restored != 1 || purged != 0 {
			t.Fatalf("want 1 restored, got %d restored %d removed %v", restored, purged, err)
		}
		if a := attTestGet(t, d, "att-1"); a == nil || string(a.Data) != "bytes of att-1" {
			t.Fatalf("got %+v", a)
		}
	})
}

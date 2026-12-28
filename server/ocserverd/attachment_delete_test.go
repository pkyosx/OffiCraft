package main

import (
	"os"
	"reflect"
	"testing"
	"time"
)

const (
	delTestNow     = 1_800_000_000.0
	delTestWeek    = 7 * 24 * 3600.0
	delTestMissing = "nothing was deleted: attachment 'att-none' not found"
)

// delTestReferredFile is one stored file and the message that carries it.
func delTestReferredFile(t *testing.T, d *DAL, id string) {
	t.Helper()
	dalPutBlobs(t, d, id)
	dalPutChats(t, d, dalChatWithAtts("c-"+id, "ann", "bob", 100, dalAttRef(id, "image/png", "a.png")))
}

func delTestDelete(t *testing.T, d *DAL, now float64, ids ...string) {
	t.Helper()
	if _, err := d.DeleteAttachments(ids, "mira", now); err != nil {
		t.Fatalf("DeleteAttachments(%v): %v", ids, err)
	}
}

// delTestStoredBytes is every table's copy of the content, by table.
func delTestStoredBytes(t *testing.T, d *DAL, id string) map[string]string {
	t.Helper()
	got := map[string]string{}
	for table, q := range map[string]sqlRowQuerier{
		"chat_attachment": d.rdb, "attachment_content": d.attachments.r, "attachment_deletion_content": d.attachments.r,
	} {
		var data []byte
		err := q.QueryRow(`SELECT COALESCE((SELECT data FROM `+table+` WHERE id = ?), x'')`, id).Scan(&data)
		if err != nil {
			t.Fatal(err)
		}
		if len(data) > 0 {
			got[table] = string(data)
		}
	}
	return got
}

func delTestWantBytes(t *testing.T, d *DAL, id string, want map[string]string) {
	t.Helper()
	if got := delTestStoredBytes(t, d, id); !reflect.DeepEqual(got, want) {
		t.Fatalf("where the bytes of %s are:\n got %v\nwant %v", id, got, want)
	}
}

type delTestRow struct {
	Mime, Filename, Sha256       string
	Size                         int
	CreatedTS, LastUsedTS, Since float64
}

func delTestRowOf(t *testing.T, d *DAL, table, id string) (row delTestRow) {
	t.Helper()
	if err := d.attachments.r.QueryRow(`SELECT mime, COALESCE(filename, ''), sha256, size,
		COALESCE(created_ts, 0), COALESCE(last_used_ts, 0), COALESCE(deleted_ts, 0) FROM `+table+` WHERE id = ?`, id).
		Scan(&row.Mime, &row.Filename, &row.Sha256, &row.Size, &row.CreatedTS, &row.LastUsedTS, &row.Since); err != nil {
		t.Fatalf("%s in %s: %v", id, table, err)
	}
	return row
}

// An older release moves a deleted file in again from a restored backup.
func delTestMovedInAgain(t *testing.T, d *DAL, id string) {
	t.Helper()
	for _, stmt := range []string{
		`INSERT INTO attachment (id, mime, size, sha256) VALUES (?, 'image/png', 5, 'x')`,
		`INSERT INTO attachment_content (id, data) VALUES (?, 'again')`,
	} {
		if _, err := d.attachments.w.Exec(stmt, id); err != nil {
			t.Fatal(err)
		}
	}
}

func TestDeletedFilesMoveOutAndBack(t *testing.T) {
	t.Run("what is known about the file goes along both ways", func(t *testing.T) {
		d, _ := attTestNew(t)
		delTestReferredFile(t, d, "att-1")
		if _, err := d.attachments.w.Exec(
			`UPDATE attachment SET filename = 'a.png', created_ts = 11, last_used_ts = 22`); err != nil {
			t.Fatal(err)
		}
		row := delTestRow{Mime: "image/png", Filename: "a.png", Size: 14, CreatedTS: 11, LastUsedTS: 22,
			Sha256: "ec0f7144b255d4eaea2c7f2933fc1b0efd1fafcf0d2dc4b244c8eb8f4428cafd"}

		delTestDelete(t, d, delTestNow, "att-1")
		deleted := row
		deleted.Since = delTestNow
		if got := delTestRowOf(t, d, "attachment_deletion", "att-1"); got != deleted {
			t.Fatalf("the record:\n got %+v\nwant %+v", got, deleted)
		}
		delTestWantBytes(t, d, "att-1", map[string]string{"attachment_deletion_content": "bytes of att-1"})
		if a := attTestGet(t, d, "att-1"); a != nil {
			t.Fatalf("got %+v", a)
		}

		if _, err := d.RestoreAttachments([]string{"att-1"}, delTestNow+1); err != nil {
			t.Fatal(err)
		}
		if got := delTestRowOf(t, d, "attachment", "att-1"); got != row {
			t.Fatalf("after the restore:\n got %+v\nwant %+v", got, row)
		}
		delTestWantBytes(t, d, "att-1", map[string]string{"attachment_content": "bytes of att-1"})
	})

	t.Run("the restore replaces a copy an older release moved in again", func(t *testing.T) {
		d, _ := attTestNew(t)
		delTestReferredFile(t, d, "att-1")
		delTestDelete(t, d, delTestNow, "att-1")
		delTestMovedInAgain(t, d, "att-1")
		if _, err := d.RestoreAttachments([]string{"att-1"}, delTestNow+1); err != nil {
			t.Fatal(err)
		}
		delTestWantBytes(t, d, "att-1", map[string]string{"attachment_content": "bytes of att-1"})
	})

	t.Run("one the move has not reached yet is deleted and restored too", func(t *testing.T) {
		d, path := attTestNew(t)
		set := attTestLegacySet(t, d)
		dalPutChats(t, d, dalChatWithAtts("c-1", "ann", "bob", 100, dalAttRef("att-2", "text/plain", "")))
		delTestDelete(t, d, delTestNow, "att-2")
		if a := attTestGet(t, d, "att-2"); a != nil {
			t.Fatal("the main database's copy is still read")
		}
		delTestWantBytes(t, d, "att-2", map[string]string{"attachment_deletion_content": "two"})
		if err := d.moveLegacyAttachments(path, 0); err != nil {
			t.Fatal(err)
		}
		if a := attTestGet(t, d, "att-2"); a != nil {
			t.Fatal("the move brought a deleted file back")
		}
		if _, err := d.RestoreAttachments([]string{"att-2"}, delTestNow+1); err != nil {
			t.Fatal(err)
		}
		attTestWantAll(t, d, set)
	})

	t.Run("a deletion between the move's list and its copy is not undone", func(t *testing.T) {
		d, _ := attTestNew(t)
		attTestLegacySet(t, d)
		delTestDelete(t, d, delTestNow, "att-2")
		attTestPutLegacy(t, d, ChatAttachment{ID: "att-2", Mime: "text/plain", Data: []byte("two")})
		if err := d.copyLegacyAttachment("att-2"); err != nil {
			t.Fatal(err)
		}
		if got := dalStoredBlobIDs(t, d); len(got) != 0 {
			t.Fatalf("copied again: %v", got)
		}
	})

	t.Run("it stays deleted although a message refers to it", func(t *testing.T) {
		d, path := attTestNew(t)
		delTestReferredFile(t, d, "att-1")
		delTestDelete(t, d, epochOf(time.Now()), "att-1")
		if restored, purged, err := d.settleDeletedAttachments(time.Now()); err != nil || restored != 0 || purged != 0 {
			t.Fatalf("got %d restored, %d removed, %v", restored, purged, err)
		}
		d.attachmentUpkeepTick(path, time.Now())
		if a := attTestGet(t, d, "att-1"); a != nil {
			t.Fatal("a round of upkeep brought it back")
		}
	})

	t.Run("when the last message that carried it goes, the record stays and restoring is refused", func(t *testing.T) {
		d, _ := attTestNew(t)
		delTestReferredFile(t, d, "att-1")
		attTestPutLegacy(t, d, ChatAttachment{ID: "att-1", Mime: "image/png", Data: []byte("old copy")})
		delTestDelete(t, d, delTestNow, "att-1")
		attTestPutLegacy(t, d, ChatAttachment{ID: "att-1", Mime: "image/png", Data: []byte("old copy")})
		if err := d.inTx(func(tx *writeTx) error {
			if _, err := tx.Exec(`DELETE FROM chat_message`); err != nil {
				return err
			}
			_, err := collectOrphanBlobs(tx, map[string]bool{"att-1": true})
			return err
		}); err != nil {
			t.Fatal(err)
		}
		delTestWantBytes(t, d, "att-1", map[string]string{"attachment_deletion_content": "bytes of att-1"})
		_, err := d.RestoreAttachments([]string{"att-1"}, delTestNow+1)
		if err == nil || err.Error() != "nothing was restored: attachment 'att-1' is not used anywhere any more" {
			t.Fatalf("got %v", err)
		}
	})

	t.Run("one the station already removed as unused counts as unknown", func(t *testing.T) {
		d, _ := attTestNew(t)
		dalPutBlobs(t, d, "att-none")
		attTestDelete(t, d, "att-none")
		if _, err := d.DeleteAttachments([]string{"att-none"}, "mira", delTestNow); err == nil || err.Error() != delTestMissing {
			t.Fatalf("got %v", err)
		}
	})
}

func TestPurgeExpiredAttachmentDeletions(t *testing.T) {
	t.Run("the content goes at seven days sharp, with no unused file waiting, and the record stays", func(t *testing.T) {
		d, path := attTestNew(t)
		delTestReferredFile(t, d, "att-1")
		delTestReferredFile(t, d, "att-2")
		delTestDelete(t, d, delTestNow, "att-1")
		delTestDelete(t, d, delTestNow+1, "att-2")

		at := func(secs float64) time.Time { return time.UnixMicro(int64(secs * 1e6)) }
		d.attachmentUpkeepTick(path, at(delTestNow+delTestWeek-0.001))
		delTestWantBytes(t, d, "att-1", map[string]string{"attachment_deletion_content": "bytes of att-1"})

		d.attachmentUpkeepTick(path, at(delTestNow+delTestWeek))
		delTestWantBytes(t, d, "att-1", map[string]string{})
		delTestWantBytes(t, d, "att-2", map[string]string{"attachment_deletion_content": "bytes of att-2"})
		got, err := d.AttachmentDeletions([]string{"att-1", "att-2", "att-3"})
		want := map[string]AttachmentDeletion{
			"att-1": {ID: "att-1", Mime: "image/png", DeletedBy: "mira", DeletedTS: delTestNow, Purged: true},
			"att-2": {ID: "att-2", Mime: "image/png", DeletedBy: "mira", DeletedTS: delTestNow + 1},
		}
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("the records:\n got %+v %v\nwant %+v", got, err, want)
		}
	})

	t.Run("restoring is refused from seven days on, before the round that clears the content too", func(t *testing.T) {
		d, _ := attTestNew(t)
		delTestReferredFile(t, d, "att-1")
		delTestDelete(t, d, delTestNow, "att-1")
		_, err := d.RestoreAttachments([]string{"att-1"}, delTestNow+delTestWeek)
		if err == nil || err.Error() != "nothing was restored: attachment 'att-1' was deleted more than 7 days ago and is gone for good" {
			t.Fatalf("got %v", err)
		}
		if _, err := d.RestoreAttachments([]string{"att-1"}, delTestNow+delTestWeek-0.001); err != nil {
			t.Fatalf("just before: %v", err)
		}
	})

	t.Run("one restored and deleted anew since it was listed keeps its content", func(t *testing.T) {
		d, _ := attTestNew(t)
		delTestReferredFile(t, d, "att-1")
		delTestDelete(t, d, delTestNow+1, "att-1")
		done, err := d.attachments.purgeDeletion("att-1", delTestNow+delTestWeek)
		if err != nil || done {
			t.Fatalf("got %v %v", done, err)
		}
		delTestWantBytes(t, d, "att-1", map[string]string{"attachment_deletion_content": "bytes of att-1"})
	})

	t.Run("a copy that a restored backup brings back goes, and the main file still gives its space back", func(t *testing.T) {
		d, path := attTestNew(t)
		set := attTestLegacySet(t, d)
		delTestDelete(t, d, delTestNow, "att-1")
		if _, err := d.purgeExpiredAttachmentDeletions(delTestNow + delTestWeek); err != nil {
			t.Fatal(err)
		}
		attTestPutLegacy(t, d, set[0])
		if a := attTestGet(t, d, "att-1"); a != nil {
			t.Fatal("the old copy is read")
		}
		if err := d.moveLegacyAttachments(path, 0); err != nil {
			t.Fatal(err)
		}
		if left := attTestLegacyIDs(t, d); len(left) != 0 {
			t.Fatalf("still in the main database: %v", left)
		}
		if info, err := os.Stat(path); err != nil || info.Size() > 5<<20 {
			t.Fatalf("the main file was not compacted: %v %v", info, err)
		}
		delTestWantBytes(t, d, "att-1", map[string]string{})
		attTestWantAll(t, d, set[1:])
	})

	t.Run("one an older release moved in again is not read, and goes at the next round", func(t *testing.T) {
		d, path := attTestNew(t)
		delTestReferredFile(t, d, "att-1")
		delTestDelete(t, d, delTestNow, "att-1")
		delTestMovedInAgain(t, d, "att-1")
		if a := attTestGet(t, d, "att-1"); a != nil {
			t.Fatalf("got %+v", a)
		}
		d.attachmentUpkeepTick(path, time.UnixMicro(int64(delTestNow*1e6)))
		delTestWantBytes(t, d, "att-1", map[string]string{"attachment_deletion_content": "bytes of att-1"})
	})
}

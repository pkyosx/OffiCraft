package main

import (
	"bytes"
	"crypto/rand"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"
)

// attTestPutLegacy stores an attachment the way releases before the attachment
// file did.
func attTestPutLegacy(t *testing.T, d *DAL, a ChatAttachment) {
	t.Helper()
	if _, err := d.wdb.Exec(`INSERT INTO chat_attachment (id, mime, data, filename) VALUES (?, ?, ?, ?)`,
		a.ID, a.Mime, a.Data, a.Filename); err != nil {
		t.Fatalf("put legacy %s: %v", a.ID, err)
	}
}

func attTestLegacyIDs(t *testing.T, d *DAL) []string {
	t.Helper()
	return dalScanStrings(t, d, `SELECT id FROM chat_attachment ORDER BY id`)
}

func attTestLegacySet(t *testing.T, d *DAL) []ChatAttachment {
	t.Helper()
	big := make([]byte, 5<<20)
	if _, err := rand.Read(big); err != nil {
		t.Fatal(err)
	}
	name := "報告.mp4"
	set := []ChatAttachment{
		{ID: "att-1", Mime: "video/mp4", Data: big, Filename: &name},
		{ID: "att-2", Mime: "text/plain", Data: []byte("two")},
		{ID: "att-3", Mime: "video/mp4", Data: append([]byte("3"), big...)},
	}
	for _, a := range set {
		attTestPutLegacy(t, d, a)
	}
	return set
}

func attTestWantAll(t *testing.T, d *DAL, want []ChatAttachment) {
	t.Helper()
	for _, a := range want {
		got := attTestGet(t, d, a.ID)
		if got == nil || got.Mime != a.Mime || !bytes.Equal(got.Data, a.Data) || !reflect.DeepEqual(got.Filename, a.Filename) {
			t.Fatalf("%s does not read back as it was stored", a.ID)
		}
	}
}

func TestMoveLegacyAttachments(t *testing.T) {
	t.Run("every attachment is readable before and after, and the main file gives its space back", func(t *testing.T) {
		d, path := attTestNew(t)
		set := attTestLegacySet(t, d)
		attTestWantAll(t, d, set)
		if err := d.moveLegacyAttachments(path, 0); err != nil {
			t.Fatal(err)
		}
		attTestWantAll(t, d, set)
		if left := attTestLegacyIDs(t, d); len(left) != 0 {
			t.Fatalf("still in the main database: %v", left)
		}
		if info, err := os.Stat(path); err != nil || info.Size() > 5<<20 {
			t.Fatalf("the main file was not compacted: %v %v", info.Size(), err)
		}
	})

	t.Run("the copies are in the file itself before the main ones go", func(t *testing.T) {
		d, path := attTestNew(t)
		attTestLegacySet(t, d)
		commits := 0
		d.wdb.beforeCommit = func() error {
			commits++
			// Only the note that compacting is due may be in the log by now.
			info, err := os.Stat(attachmentStorePathFor(path) + "-wal")
			if err != nil || info.Size() > 1<<20 {
				t.Errorf("copies still in the write-ahead log: %v %v", info, err)
			}
			return nil
		}
		if err := d.moveLegacyAttachments(path, 0); err != nil {
			t.Fatal(err)
		}
		if commits == 0 {
			t.Fatal("nothing was removed")
		}
	})

	t.Run("a move cut off after some copies goes on from there", func(t *testing.T) {
		d, path := attTestNew(t)
		set := attTestLegacySet(t, d)
		if err := d.copyLegacyAttachment("att-1"); err != nil {
			t.Fatal(err)
		}
		attTestClose(d)
		d = attTestOpen(t, path)
		attTestWantAll(t, d, set)
		if err := d.moveLegacyAttachments(path, 0); err != nil {
			t.Fatal(err)
		}
		attTestWantAll(t, d, set)
		if left := attTestLegacyIDs(t, d); len(left) != 0 {
			t.Fatalf("still in the main database: %v", left)
		}
	})

	t.Run("a copy that differs keeps the main one, and the others still go", func(t *testing.T) {
		d, path := attTestNew(t)
		attTestLegacySet(t, d)
		if err := d.copyLegacyAttachment("att-2"); err != nil {
			t.Fatal(err)
		}
		if _, err := d.attachments.w.Exec(`UPDATE attachment_content SET data = x'00' WHERE id = 'att-2'`); err != nil {
			t.Fatal(err)
		}
		err := d.moveLegacyAttachments(path, 0)
		if err == nil || err.Error() != "1 attachment(s) are still in the main database, so it was not compacted" {
			t.Fatalf("got %v", err)
		}
		if left := attTestLegacyIDs(t, d); !reflect.DeepEqual(left, []string{"att-2"}) {
			t.Fatalf("want only att-2 kept, got %v", left)
		}
	})

	t.Run("one deleted before its copy stays deleted and keeps its bytes for the grace period", func(t *testing.T) {
		d, path := attTestNew(t)
		attTestLegacySet(t, d)
		attTestDelete(t, d, "att-2")
		if a := attTestGet(t, d, "att-2"); a != nil {
			t.Fatal("a deleted attachment must not be read from the main database")
		}
		if err := d.copyLegacyAttachment("att-2"); err != nil {
			t.Fatal(err)
		}
		if err := d.moveLegacyAttachments(path, 0); err != nil {
			t.Fatal(err)
		}
		if a := attTestGet(t, d, "att-2"); a != nil {
			t.Fatal("the move brought a deleted attachment back")
		}
		var data string
		if err := d.attachments.r.QueryRow(`SELECT data FROM attachment_content WHERE id = 'att-2'`).Scan(&data); err != nil || data != "two" {
			t.Fatalf("got %q %v", data, err)
		}
	})

	t.Run("without room for the copies nothing is moved", func(t *testing.T) {
		d, path := attTestNew(t)
		set := attTestLegacySet(t, d)
		orig := freeBytesAt
		t.Cleanup(func() { freeBytesAt = orig })
		freeBytesAt = func(string) (int64, bool) { return 6 << 20, true }
		err := d.moveLegacyAttachments(path, 0)
		if err == nil || !strings.HasPrefix(err.Error(), "only 6 MB free, want ") {
			t.Fatalf("got %v", err)
		}
		if left := attTestLegacyIDs(t, d); len(left) != 3 {
			t.Fatalf("want all three kept, got %v", left)
		}
		attTestWantAll(t, d, set)
	})

	t.Run("a backup taken after the move holds no attachment", func(t *testing.T) {
		d, path := attTestNew(t)
		attTestLegacySet(t, d)
		d.attachmentUpkeepTick(path, time.Now())
		res, err := runDatabaseBackup(d.wdb, path, backupReasonScheduled, time.Now(), 2, "")
		if err != nil || res.Bytes == 0 || res.Bytes > 5<<20 {
			t.Fatalf("got %+v %v", res, err)
		}
	})
}

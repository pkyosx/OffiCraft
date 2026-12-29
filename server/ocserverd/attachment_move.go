package main

// attachment_move.go — takes the attachments that are still in the main
// database's chat_attachment table over to the attachment store, while the
// station serves. Rows get there from a release before the store existed: on
// the first start after the upgrade, after running such a release again, or
// after restoring one of its backups. No release may drop that table while a
// station can still upgrade straight from one of those.

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"path/filepath"
	"time"
)

const (
	// Members reconnect right after a restart, and the station is busy with that
	// for a few minutes.
	attachmentUpkeepStartDelay = 5 * time.Minute

	// How much one transaction removes: it holds the main write connection while
	// it reads both copies, so everyone else's writes wait for it.
	attachmentMoveBatchBytes = 8 << 20

	attachmentMovePause = 5 * time.Millisecond
)

var errAttachmentCopiesDiffer = errors.New("the two copies differ")

// startAttachmentUpkeep is called by serve only. It wakes with the backup
// cadence; a round with nothing to do costs a few indexed lookups and one walk
// over the attachments' ids.
func (s *apiServer) startAttachmentUpkeep(dbPath string) {
	if err := s.dal.attachments.unavailable; err != nil {
		return
	}
	go func() {
		// Before the delay: after restoring a backup, attachments deleted since
		// then are "not found" until this has run.
		surviveLockInTx("attachment upkeep", func() { s.dal.settleAndLogDeletedAttachments(time.Now()) })
		time.Sleep(attachmentUpkeepStartDelay)
		for {
			surviveLockInTx("attachment upkeep", func() { s.dal.attachmentUpkeepTick(dbPath, time.Now()) })
			time.Sleep(backupCadence)
		}
	}()
}

func (d *DAL) attachmentUpkeepTick(dbPath string, now time.Time) {
	if err := d.moveLegacyAttachments(dbPath, attachmentMovePause); err != nil {
		log.Printf("[attachments] moving attachments out of the main database stopped: %v; it continues at the next round", err)
	}
	var marked int
	if err := d.attachments.r.QueryRow(`SELECT COUNT(*) FROM attachment WHERE deleted_ts IS NOT NULL`).Scan(&marked); err != nil {
		log.Printf("[attachments] could not look for deleted attachments: %v", err)
	} else if marked > 0 {
		d.settleAndLogDeletedAttachments(now)
	}
	if purged, err := d.purgeExpiredAttachmentDeletions(epochOf(now)); err != nil {
		log.Printf("[attachments] removing the content of files deleted more than %d days ago: %v",
			int(attachmentDeletedKeep.Hours()/24), err)
	} else if purged > 0 {
		log.Printf("[attachments] removed the content of %d file(s) deleted more than %d days ago",
			purged, int(attachmentDeletedKeep.Hours()/24))
	}
	if err := d.attachments.sweepThumbnails(); err != nil {
		log.Printf("[attachments] removing thumbnails without an attachment: %v", err)
	}
}

func (d *DAL) settleAndLogDeletedAttachments(now time.Time) {
	restored, purged, err := d.settleDeletedAttachments(now)
	if err != nil {
		log.Printf("[attachments] settling deleted attachments: %v", err)
	}
	if restored > 0 || purged > 0 {
		log.Printf("[attachments] %d deleted attachment(s) are in use again and were kept; %d deleted more than %d days ago were removed",
			restored, purged, int(attachmentDeletedKeep.Hours()/24))
	}
}

type legacyAttachment struct {
	id    string
	bytes int64
}

func (d *DAL) legacyAttachments() ([]legacyAttachment, error) {
	rows, err := d.rdb.Query(`SELECT id, length(data) FROM chat_attachment ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []legacyAttachment
	for rows.Next() {
		var l legacyAttachment
		if err := rows.Scan(&l.id, &l.bytes); err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

// moveLegacyAttachments copies every attachment first and removes afterwards,
// so nothing leaves the main database before all of them exist twice. Every
// step can be interrupted: what has been copied is in the store, what has not
// been removed is still listed.
func (d *DAL) moveLegacyAttachments(dbPath string, pause time.Duration) error {
	legacy, err := d.legacyAttachments()
	if err != nil {
		return err
	}
	if len(legacy) > 0 {
		if err := d.copyLegacyAttachments(dbPath, legacy, pause); err != nil {
			return err
		}
		if err := d.attachments.syncToDisk(); err != nil {
			return err
		}
		if err := d.removeLegacyAttachments(legacy, pause); err != nil {
			return err
		}
	}
	return d.shrinkMainDatabase()
}

func (d *DAL) copyLegacyAttachments(dbPath string, legacy []legacyAttachment, pause time.Duration) error {
	var missing []legacyAttachment
	var need int64
	for _, l := range legacy {
		st, err := d.attachments.state(l.id)
		if err != nil {
			return err
		}
		if st == nil {
			missing = append(missing, l)
			need += l.bytes
		}
	}
	if len(missing) == 0 {
		return nil
	}
	if free, ok := freeBytesAt(filepath.Dir(dbPath)); ok && free < need+need/10 {
		return fmt.Errorf("only %d MB free, want %d MB", free>>20, (need+need/10)>>20)
	}
	log.Printf("[attachments] copying %d attachment(s), %d MB, out of the main database", len(missing), need>>20)
	started := time.Now()
	for _, l := range missing {
		if err := d.copyLegacyAttachment(l.id); err != nil {
			return fmt.Errorf("copy %s: %w", l.id, err)
		}
		time.Sleep(pause)
	}
	log.Printf("[attachments] copied %d attachment(s) in %s", len(missing), time.Since(started).Round(time.Second))
	return nil
}

func (d *DAL) copyLegacyAttachment(id string) error {
	a, err := legacyAttachmentOn(d.rdb, id)
	if err != nil || a == nil {
		return err
	}
	tx, err := d.attachments.w.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Deleted since the list was read: the deletion brought it over itself, and
	// writing it again would take the mark off, or bring back what a person deleted.
	var known int
	if err := tx.QueryRow(`SELECT (SELECT COUNT(*) FROM attachment WHERE id = ?1) +
		(SELECT COUNT(*) FROM attachment_deletion WHERE id = ?1)`, id).Scan(&known); err != nil || known > 0 {
		return err
	}
	if err := storeAttachment(tx, *a, nil); err != nil {
		return err
	}
	return tx.Commit()
}

// syncToDisk folds the write-ahead log into the file and flushes it, so that a
// power cut cannot take the only copy left once the main one is removed.
func (s *attachmentStore) syncToDisk() error {
	var busy, logged, done int
	if err := s.w.QueryRow(`PRAGMA wal_checkpoint(TRUNCATE)`).Scan(&busy, &logged, &done); err != nil {
		return err
	}
	if busy != 0 {
		return errors.New("the attachment file is in use and could not be flushed")
	}
	return nil
}

func (d *DAL) removeLegacyAttachments(legacy []legacyAttachment, pause time.Duration) error {
	if _, err := d.attachments.w.Exec(`INSERT INTO meta (key, value) VALUES (?, '1') ON CONFLICT (key) DO NOTHING`,
		attachmentMetaShrinkMain); err != nil {
		return err
	}
	started := time.Now()
	removed, kept := 0, 0
	for len(legacy) > 0 {
		n, size := 0, int64(0)
		for n < len(legacy) && (n == 0 || size+legacy[n].bytes <= attachmentMoveBatchBytes) {
			size += legacy[n].bytes
			n++
		}
		differ, err := d.removeLegacyBatch(legacy[:n])
		if err != nil {
			return err
		}
		for _, id := range differ {
			log.Printf("[attachments] ERROR: %s was not removed from the main database: %v", id, errAttachmentCopiesDiffer)
		}
		removed += n - len(differ)
		kept += len(differ)
		legacy = legacy[n:]
		time.Sleep(pause)
	}
	log.Printf("[attachments] compared and removed %d attachment(s) from the main database in %s; %d differed and were kept",
		removed, time.Since(started).Round(time.Second), kept)
	return nil
}

// removeLegacyBatch compares and deletes in one main write transaction, so the
// main copy cannot change between the two. A copy of what a person deleted (a
// restored backup brings one back) has nothing to be compared with and just goes.
func (d *DAL) removeLegacyBatch(batch []legacyAttachment) (differ []string, err error) {
	err = d.inTx(func(tx *writeTx) error {
		for _, l := range batch {
			recorded, err := attachmentDeletionRecordedOn(d.attachments.r, l.id)
			if err == nil && !recorded {
				err = d.compareAttachmentCopies(tx, l.id)
			}
			if errors.Is(err, errAttachmentCopiesDiffer) {
				differ = append(differ, l.id)
				continue
			}
			if err != nil {
				return err
			}
			if err := removeLegacyCopyOn(tx, l.id); err != nil {
				return err
			}
		}
		return nil
	})
	return differ, err
}

func (d *DAL) compareAttachmentCopies(tx *writeTx, id string) error {
	legacy, err := legacyAttachmentOn(tx, id)
	if err != nil || legacy == nil {
		return err
	}
	var recorded string
	if err := d.attachments.r.QueryRow(`SELECT sha256 FROM attachment WHERE id = ?`, id).Scan(&recorded); err != nil {
		return err
	}
	stored, err := scanChatAttachment(d.attachments.r.QueryRow(`
		SELECT a.id, a.mime, a.filename, c.data
		  FROM attachment a JOIN attachment_content c ON c.id = a.id WHERE a.id = ?`, id))
	if err != nil {
		return err
	}
	if stored == nil {
		return errAttachmentCopiesDiffer
	}
	sum := sha256.Sum256(stored.Data)
	sameName := (stored.Filename == nil) == (legacy.Filename == nil) &&
		(stored.Filename == nil || *stored.Filename == *legacy.Filename)
	if stored.Mime != legacy.Mime || !sameName || !bytes.Equal(stored.Data, legacy.Data) ||
		hex.EncodeToString(sum[:]) != recorded {
		return errAttachmentCopiesDiffer
	}
	return nil
}

// shrinkMainDatabase gives the space of the removed attachments back. Readers
// go on; writes wait until it is done, which takes seconds because it copies
// only what is left. It waits for the last attachment to leave, so that it
// never has to copy the attachments themselves.
func (d *DAL) shrinkMainDatabase() error {
	due, err := d.attachments.metaSet(attachmentMetaShrinkMain)
	if err != nil || !due {
		return err
	}
	var left int
	if err := d.rdb.QueryRow(`SELECT COUNT(*) FROM chat_attachment`).Scan(&left); err != nil {
		return err
	}
	if left > 0 {
		return fmt.Errorf("%d attachment(s) are still in the main database, so it was not compacted", left)
	}
	started := time.Now()
	if _, err := d.wdb.Exec(`VACUUM`); err != nil {
		return fmt.Errorf("compact the main database: %w", err)
	}
	var busy, logged, done int
	if err := d.wdb.QueryRow(`PRAGMA wal_checkpoint(TRUNCATE)`).Scan(&busy, &logged, &done); err != nil {
		return err
	}
	log.Printf("[attachments] compacted the main database in %s", time.Since(started).Round(time.Millisecond))
	_, err = d.attachments.w.Exec(`DELETE FROM meta WHERE key = ?`, attachmentMetaShrinkMain)
	return err
}

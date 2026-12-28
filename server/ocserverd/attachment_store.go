package main

// attachment_store.go — the attachments' own SQLite file, beside the main
// database. It exists so that a database backup does not copy every attachment
// again: backups hold the main database only, so nothing backs this file up
// (owner ruling).
//
// The two files cannot commit together. Everything that writes both goes
// through writeTx.onAttachments, which commits this file FIRST: a crash between
// the two leaves an attachment nobody refers to, or a deletion mark on one that
// is still referred to, and settleDeletedAttachments takes that mark off again.
// The other order would leave a message whose attachment does not exist.
//
// Lock order is main, then attachments. Never ask for the main write
// connection while holding this file's.

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	// The main database remembers which attachment file is its own, so that a
	// file that is gone, or another station's, is reported instead of being
	// replaced by an empty one.
	settingAttachmentStoreID = "attachments.store_id"

	attachmentMetaStoreID = "store_id"
	// attachmentMetaShrinkMain is set before the first row leaves the main
	// database and removed once that file has been compacted.
	attachmentMetaShrinkMain = "shrink_main"

	// A deleted attachment stays this long (owner ruling), so that restoring the
	// main database from a recent backup finds it, and one deleted by a person
	// (attachment_delete.go) can be restored.
	attachmentDeletedKeep = 7 * 24 * time.Hour

	// One video is fetched in many ranges; the record is for telling months apart.
	attachmentLastUsedGrain = time.Hour
)

var errAttachmentStoreUnavailable = errors.New("attachments are unavailable")

type attachmentStore struct {
	path string
	w    *writePool
	r    *readPool
	// unavailable, when set, is what every read and write answers.
	unavailable error
}

func attachmentStorePathFor(dbPath string) string {
	return strings.TrimSuffix(dbPath, filepath.Ext(dbPath)) + "-attachments.db"
}

// auto_vacuum can only be chosen before the first table exists; INCREMENTAL lets
// a later cleanup give space back without rewriting the whole file.
// checkpoint_fullfsync: the main database's copy is removed once this file has
// been checkpointed, and on macOS a plain fsync does not reach the disk itself.
func attachmentStoreDSN(path string) string {
	return "file:" + path + "?_pragma=auto_vacuum(INCREMENTAL)&_pragma=checkpoint_fullfsync(on)" +
		strings.TrimPrefix(sqliteWriteDSN(path), "file:"+path+"?_pragma=busy_timeout(5000)") +
		"&_pragma=busy_timeout(5000)"
}

// Content is a table of its own, so that reading sizes and dates never walks
// through the bytes.
const attachmentStoreSchema = `
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attachment (
    id           TEXT PRIMARY KEY,
    mime         TEXT NOT NULL,
    filename     TEXT,
    size         INTEGER NOT NULL,
    sha256       TEXT NOT NULL,
    created_ts   REAL,
    last_used_ts REAL,
    deleted_ts   REAL
);
CREATE INDEX IF NOT EXISTS idx_attachment_deleted ON attachment(deleted_ts) WHERE deleted_ts IS NOT NULL;
CREATE TABLE IF NOT EXISTS attachment_content (
    id   TEXT PRIMARY KEY,
    data BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS attachment_deletion (
    id           TEXT PRIMARY KEY,
    mime         TEXT NOT NULL,
    filename     TEXT,
    size         INTEGER NOT NULL,
    sha256       TEXT NOT NULL,
    created_ts   REAL,
    last_used_ts REAL,
    deleted_by   TEXT NOT NULL,
    deleted_ts   REAL NOT NULL,
    purged_ts    REAL
);
CREATE INDEX IF NOT EXISTS idx_attachment_deletion_unpurged ON attachment_deletion(deleted_ts) WHERE purged_ts IS NULL;
CREATE TABLE IF NOT EXISTS attachment_deletion_content (
    id   TEXT PRIMARY KEY,
    data BLOB NOT NULL
);`

// openAttachmentStore never fails the station: without its attachments it still
// has every conversation and task. What is wrong is in store.unavailable.
func openAttachmentStore(d *DAL, dbPath string) *attachmentStore {
	path := attachmentStorePathFor(dbPath)
	store, err := openAttachmentStoreFile(d, dbPath, path)
	if err != nil {
		return &attachmentStore{path: path, unavailable: fmt.Errorf("%w: %w", errAttachmentStoreUnavailable, err)}
	}
	return store
}

func openAttachmentStoreFile(d *DAL, dbPath, path string) (*attachmentStore, error) {
	var want string
	if id, err := d.GetSetting(settingAttachmentStoreID); err != nil {
		return nil, err
	} else if id != nil {
		want = *id
	}
	info, err := os.Stat(path)
	exists := err == nil && info.Size() > 0
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if !exists && want != "" {
		return nil, fmt.Errorf("the attachment file %s is missing; put it back and restart the server, "+
			"or, if it is lost, run `ocserverd attachments-reset`", path)
	}
	w, err := openSQLiteDSN(path, attachmentStoreDSN(path))
	if err != nil {
		return nil, err
	}
	id, err := prepareAttachmentStoreFile(w, dbPath, path)
	if err != nil {
		w.Close()
		return nil, fmt.Errorf("open the attachment file %s: %w", path, err)
	}
	if want == "" {
		err = d.PutSetting(settingAttachmentStoreID, id)
	} else if want != id {
		err = fmt.Errorf("the attachment file %s is not the one this station last used; put that one there "+
			"and restart the server, or, to use this one, run `ocserverd attachments-reset`", path)
	}
	if err != nil {
		w.Close()
		return nil, err
	}
	r, err := openSQLiteReadPool(path)
	if err != nil {
		w.Close()
		return nil, err
	}
	wp := newWritePool(w)
	return &attachmentStore{path: path, w: wp, r: &readPool{raw: r, write: wp}}, nil
}

func prepareAttachmentStoreFile(w *sql.DB, dbPath, path string) (id string, err error) {
	if _, err := w.Exec(attachmentStoreSchema); err != nil {
		return "", err
	}
	if info, err := os.Stat(dbPath); err == nil {
		if err := os.Chmod(path, info.Mode().Perm()); err != nil {
			return "", err
		}
	}
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	if _, err := w.Exec(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING`,
		attachmentMetaStoreID, hex.EncodeToString(raw)); err != nil {
		return "", err
	}
	err = w.QueryRow(`SELECT value FROM meta WHERE key = ?`, attachmentMetaStoreID).Scan(&id)
	return id, err
}

func (s *attachmentStore) Close() {
	if s.unavailable == nil {
		_ = s.r.Close()
		_ = s.w.Close()
	}
}

func (s *attachmentStore) metaSet(key string) (bool, error) {
	var n int
	err := s.r.QueryRow(`SELECT COUNT(*) FROM meta WHERE key = ?`, key).Scan(&n)
	return n > 0, err
}

// attachmentWriter is what may write attachments: a main transaction, whose
// attachment writes commit and roll back with it, or the main pool, where each
// call is a transaction of its own.
type attachmentWriter interface {
	sqlExecer
	onAttachments(fn func(att *writeTx) error) error
}

func putChatAttachmentOn(ex attachmentWriter, a ChatAttachment) error {
	return ex.onAttachments(func(att *writeTx) error {
		now := nowSecs()
		return storeAttachment(att, a, &now)
	})
}

// storeAttachment writes a, replacing what the id held. A nil createdTS is an
// attachment from before upload times were recorded.
func storeAttachment(att *writeTx, a ChatAttachment, createdTS *float64) error {
	sum := sha256.Sum256(a.Data)
	data := a.Data
	if data == nil {
		data = []byte{}
	}
	if _, err := att.Exec(`
		INSERT INTO attachment (id, mime, filename, size, sha256, created_ts)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET
			mime = excluded.mime, filename = excluded.filename, size = excluded.size,
			sha256 = excluded.sha256, created_ts = excluded.created_ts,
			last_used_ts = NULL, deleted_ts = NULL`,
		a.ID, a.Mime, a.Filename, len(data), hex.EncodeToString(sum[:]), createdTS); err != nil {
		return err
	}
	_, err := att.Exec(`INSERT INTO attachment_content (id, data) VALUES (?, ?)
		ON CONFLICT (id) DO UPDATE SET data = excluded.data`, a.ID, data)
	return err
}

// deleteChatAttachmentOn marks the attachment; settleDeletedAttachments removes
// it later. One still waiting in the main database is brought over first, or
// the mover would remove its only copy without the grace period. One a person
// deleted already has its own grace period and only loses the copy there.
func deleteChatAttachmentOn(tx *writeTx, id string) (deleted bool, err error) {
	err = tx.onAttachments(func(att *writeTx) error {
		if recorded, err := attachmentDeletionRecordedOn(att, id); err != nil {
			return err
		} else if recorded {
			return removeLegacyCopyOn(tx, id)
		}
		var known int
		if err := att.QueryRow(`SELECT COUNT(*) FROM attachment WHERE id = ?`, id).Scan(&known); err != nil {
			return err
		}
		if known == 0 {
			a, err := legacyAttachmentOn(tx, id)
			if err != nil || a == nil {
				return err
			}
			if err := storeAttachment(att, *a, nil); err != nil {
				return err
			}
		}
		res, err := att.Exec(`UPDATE attachment SET deleted_ts = ? WHERE id = ? AND deleted_ts IS NULL`, nowSecs(), id)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		deleted = n > 0
		return err
	})
	return deleted, err
}

// legacyAttachmentOn reads the main database's own table, which holds only what
// attachment_move.go has not moved yet.
func legacyAttachmentOn(q sqlRowQuerier, id string) (*ChatAttachment, error) {
	return scanChatAttachment(q.QueryRow(
		`SELECT id, mime, filename, data FROM chat_attachment WHERE id = ?`, id))
}

func removeLegacyCopyOn(tx *writeTx, id string) error {
	_, err := tx.Exec(`DELETE FROM chat_attachment WHERE id = ?`, id)
	return err
}

func scanChatAttachment(row *sql.Row) (*ChatAttachment, error) {
	var a ChatAttachment
	var filename sql.NullString
	err := row.Scan(&a.ID, &a.Mime, &filename, &a.Data)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if filename.Valid {
		a.Filename = &filename.String
	}
	return &a, nil
}

type storedAttachmentState struct {
	size     int64
	lastUsed sql.NullFloat64
	deleted  bool
}

// state puts the record of a deletion first: an older release can have moved the
// file in again from a restored backup, and that row must not count.
func (s *attachmentStore) state(id string) (*storedAttachmentState, error) {
	var st storedAttachmentState
	err := s.r.QueryRow(`
		SELECT size, last_used_ts, 1 AS deleted FROM attachment_deletion WHERE id = ?1
		UNION ALL
		SELECT size, last_used_ts, deleted_ts IS NOT NULL FROM attachment WHERE id = ?1
		ORDER BY deleted DESC LIMIT 1`, id).Scan(&st.size, &st.lastUsed, &st.deleted)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return &st, err
}

// readAttachment runs fromStore for an attachment in its own file and fromMain
// for one that has not been moved yet; a deleted or unknown one runs neither.
// The store is asked again when both miss: the mover may have taken the row out
// of the main database between the two reads.
func (d *DAL) readAttachment(id string, fromStore func(s *attachmentStore, st storedAttachmentState) error, fromMain func() (bool, error)) error {
	s := d.attachments
	if s.unavailable != nil {
		return s.unavailable
	}
	for attempt := 0; ; attempt++ {
		st, err := s.state(id)
		if err != nil {
			return err
		}
		if st != nil {
			if st.deleted {
				return nil
			}
			return fromStore(s, *st)
		}
		if attempt == 1 {
			return nil
		}
		if found, err := fromMain(); found || err != nil {
			return err
		}
	}
}

// markUsed never fails the read it belongs to.
func (s *attachmentStore) markUsed(id string, st storedAttachmentState) {
	now := nowSecs()
	if st.lastUsed.Valid && now-st.lastUsed.Float64 < attachmentLastUsedGrain.Seconds() {
		return
	}
	if _, err := s.w.Exec(`UPDATE attachment SET last_used_ts = ? WHERE id = ?`, now, id); err != nil {
		log.Printf("[attachments] could not record the use of %s: %v", id, err)
	}
}

func (d *DAL) GetChatAttachment(id string) (a *ChatAttachment, err error) {
	err = d.readAttachment(id, func(s *attachmentStore, st storedAttachmentState) (err error) {
		a, err = scanChatAttachment(s.r.QueryRow(`
			SELECT a.id, a.mime, a.filename, c.data
			  FROM attachment a JOIN attachment_content c ON c.id = a.id
			 WHERE a.id = ?`, id))
		if err == nil && a != nil {
			s.markUsed(id, st)
		}
		return err
	}, func() (found bool, err error) {
		a, err = legacyAttachmentOn(d.rdb, id)
		return a != nil, err
	})
	return a, err
}

var ErrChatAttachmentTooLarge = errors.New("chat attachment is larger than the caller's limit")

// Not GetChatAttachment on purpose: an attachment can be far larger than
// maxBytes, and an oversized one must never reach memory.
func (d *DAL) GetChatAttachmentDataWithin(id string, maxBytes int64) (data []byte, found bool, err error) {
	err = d.readAttachment(id, func(s *attachmentStore, st storedAttachmentState) error {
		found = true
		if st.size > maxBytes {
			return ErrChatAttachmentTooLarge
		}
		err := s.r.QueryRow(`SELECT data FROM attachment_content WHERE id = ?`, id).Scan(&data)
		if errors.Is(err, sql.ErrNoRows) {
			// Deleted since its state was read.
			found = false
			return nil
		}
		if err == nil {
			s.markUsed(id, st)
		}
		return err
	}, func() (bool, error) {
		var size int64
		err := d.rdb.QueryRow(`
			SELECT length(data), CASE WHEN length(data) <= ? THEN data ELSE NULL END
			  FROM chat_attachment WHERE id = ?`, maxBytes, id).Scan(&size, &data)
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		found = err == nil
		if err == nil && size > maxBytes {
			err = ErrChatAttachmentTooLarge
		}
		return found, err
	})
	return data, found, err
}

const linkTargetMime = "text/uri-list"

// GetTaskArtifactBlob is for listings: it returns bytes only for a link target,
// whose bytes are the address, and does not count as a use.
func (d *DAL) GetTaskArtifactBlob(id string) (a *ChatAttachment, err error) {
	err = d.readAttachment(id, func(s *attachmentStore, _ storedAttachmentState) (err error) {
		a, err = scanChatAttachment(s.r.QueryRow(`
			SELECT a.id, a.mime, a.filename,
			       CASE WHEN a.mime = ? THEN (SELECT data FROM attachment_content WHERE id = a.id) END
			  FROM attachment a WHERE a.id = ?`, linkTargetMime, id))
		return err
	}, func() (found bool, err error) {
		a, err = scanChatAttachment(d.rdb.QueryRow(`
			SELECT id, mime, filename, CASE WHEN mime = ? THEN data END
			  FROM chat_attachment WHERE id = ?`, linkTargetMime, id))
		return a != nil, err
	})
	return a, err
}

// listedArtifactBlob lets a listing show its rows while the attachment file is
// unavailable, the way it already shows a row whose blob is gone.
func (d *DAL) listedArtifactBlob(id string) (*ChatAttachment, error) {
	a, err := d.GetTaskArtifactBlob(id)
	if errors.Is(err, errAttachmentStoreUnavailable) {
		return nil, nil
	}
	return a, err
}

// settleDeletedAttachments decides every marked attachment again. One the main
// database refers to (it was restored from a backup, or the main commit did not
// follow the attachments' one) gets its mark taken off; one marked before the
// grace period is removed.
func (d *DAL) settleDeletedAttachments(now time.Time) (restored, purged int, err error) {
	s := d.attachments
	if s.unavailable != nil {
		return 0, 0, s.unavailable
	}
	var expired []string
	err = d.inTx(func(tx *writeTx) error {
		return tx.onAttachments(func(att *writeTx) error {
			marked, err := markedAttachments(att)
			if err != nil || len(marked) == 0 {
				return err
			}
			referenced := map[string]bool{}
			if err := collectSurvivingBlobRefs(tx, referenced); err != nil {
				return err
			}
			for id, ts := range marked {
				switch {
				case referenced[id]:
					if _, err := att.Exec(`UPDATE attachment SET deleted_ts = NULL WHERE id = ?`, id); err != nil {
						return err
					}
					restored++
				case ts <= epochOf(now.Add(-attachmentDeletedKeep)):
					// Without its mark, a copy still waiting to be moved would
					// be read, and moved, as if it had never been deleted.
					if err := removeLegacyCopyOn(tx, id); err != nil {
						return err
					}
					expired = append(expired, id)
				}
			}
			return nil
		})
	})
	if err != nil {
		return 0, 0, err
	}
	// Outside the transaction, one at a time: nothing can start referring to a
	// marked attachment, because reading it answers "not found".
	for _, id := range expired {
		if err := s.purge(id); err != nil {
			return restored, purged, err
		}
		purged++
	}
	return restored, purged, nil
}

func markedAttachments(att *writeTx) (map[string]float64, error) {
	rows, err := att.Query(`SELECT id, deleted_ts FROM attachment WHERE deleted_ts IS NOT NULL`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	marked := map[string]float64{}
	for rows.Next() {
		var id string
		var ts float64
		if err := rows.Scan(&id, &ts); err != nil {
			return nil, err
		}
		marked[id] = ts
	}
	return marked, rows.Err()
}

func (s *attachmentStore) purge(id string) error {
	tx, err := s.w.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, stmt := range []string{
		`DELETE FROM attachment_content WHERE id = ?`,
		`DELETE FROM attachment WHERE id = ?`,
	} {
		if _, err := tx.Exec(stmt, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

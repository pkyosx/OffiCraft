package main

// attachment_delete.go — files the Owner or an admin agent deleted. The row and
// the content move out of `attachment` and `attachment_content` into two tables
// of their own, so that an older release, which does not know those, cannot open
// the file either. The record stays for good: every screen that shows the file
// goes on saying that it was deleted, and a copy that a restored backup brings
// back into the main database is recognized and dropped.
//
// attachment.deleted_ts is the other deletion, of what nothing refers to any
// more; settleDeletedAttachments takes that mark off whatever is referred to.

import (
	"database/sql"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
)

type AttachmentDeletion struct {
	ID        string
	Mime      string
	Filename  *string
	DeletedBy string
	DeletedTS float64
	Purged    bool
}

// attachmentDeletionExpiry: a deletion from this moment or earlier has had its
// whole grace period.
func attachmentDeletionExpiry(now float64) float64 {
	return now - attachmentDeletedKeep.Seconds()
}

// restorableUntil is nil once the content is gone, or due to go at the next
// upkeep round.
func (a AttachmentDeletion) restorableUntil(now float64) *float64 {
	if a.Purged || a.DeletedTS <= attachmentDeletionExpiry(now) {
		return nil
	}
	until := a.DeletedTS + attachmentDeletedKeep.Seconds()
	return &until
}

func attachmentDeletionRecordedOn(q sqlRowQuerier, id string) (recorded bool, err error) {
	err = q.QueryRow(`SELECT EXISTS (SELECT 1 FROM attachment_deletion WHERE id = ?)`, id).Scan(&recorded)
	return recorded, err
}

func attachmentDeletionsOn(q sqlQuerier, ids []string) (map[string]AttachmentDeletion, error) {
	byID := map[string]AttachmentDeletion{}
	if len(ids) == 0 {
		return byID, nil
	}
	list, err := jsonList(ids)
	if err != nil {
		return nil, err
	}
	rows, err := q.Query(`SELECT id, mime, filename, deleted_by, deleted_ts, purged_ts IS NOT NULL
		FROM attachment_deletion WHERE id`+sqlInJSONList, list)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var a AttachmentDeletion
		if err := rows.Scan(&a.ID, &a.Mime, &a.Filename, &a.DeletedBy, &a.DeletedTS, &a.Purged); err != nil {
			return nil, err
		}
		byID[a.ID] = a
	}
	return byID, rows.Err()
}

// AttachmentDeletions leaves out the ids that are not deleted. Without the
// attachment file it answers none, so that conversations and tasks still show.
func (d *DAL) AttachmentDeletions(ids []string) (map[string]AttachmentDeletion, error) {
	if d.attachments.unavailable != nil {
		return nil, nil
	}
	return attachmentDeletionsOn(d.attachments.r, ids)
}

// bindAttachmentOn stores what a new row is about to refer to, or refuses a file
// that was deleted since the caller looked at it: a deletion commits only while
// it holds the main write connection, which tx holds now.
func (d *DAL) bindAttachmentOn(tx *writeTx, id string, minted *ChatAttachment) error {
	if minted != nil {
		return putChatAttachmentOn(tx, *minted)
	}
	deletions, err := d.AttachmentDeletions([]string{id})
	if err != nil {
		return err
	}
	if len(deletions) > 0 {
		return refuseInTx(http.StatusBadRequest, attachmentDeletedText(id))
	}
	return nil
}

func attachmentDeletedText(id string) string {
	return "attachment '" + id + "' was deleted"
}

type attachmentFile struct {
	mime     string
	filename *string
	// legacy: only the main database has it so far.
	legacy bool
}

// attachmentFilesOn leaves out unknown and deleted ids, and thumbnails. It asks the main
// database first: the mover copies a file before it removes it there, so one it
// moves meanwhile is still found.
func attachmentFilesOn(main, att sqlQuerier, ids []string) (map[string]attachmentFile, error) {
	files := map[string]attachmentFile{}
	list, err := jsonList(slices.DeleteFunc(slices.Clone(ids), isThumbnailID))
	if err != nil {
		return nil, err
	}
	collect := func(q sqlQuerier, query string, legacy bool) error {
		rows, err := q.Query(query+sqlInJSONList, list)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			var gone bool
			f := attachmentFile{legacy: legacy}
			if err := rows.Scan(&id, &f.mime, &f.filename, &gone); err != nil {
				return err
			}
			if gone {
				delete(files, id)
				continue
			}
			files[id] = f
		}
		return rows.Err()
	}
	if err := collect(main, `SELECT id, mime, filename, 0 FROM chat_attachment WHERE id`, true); err != nil {
		return nil, err
	}
	if err := collect(att, `SELECT id, mime, filename, deleted_ts IS NOT NULL FROM attachment WHERE id`, false); err != nil {
		return nil, err
	}
	if err := collect(att, `SELECT id, mime, filename, 1 FROM attachment_deletion WHERE id`, false); err != nil {
		return nil, err
	}
	return files, nil
}

// blobRefsTo names each place once, however often it holds the same id.
func blobRefsTo(q sqlQuerier, ids []string) (map[string][]blobRef, error) {
	wanted := map[string]bool{}
	for _, id := range ids {
		wanted[id] = true
	}
	seen := map[blobRef]bool{}
	byID := map[string][]blobRef{}
	err := eachBlobRef(q, func(ref blobRef) {
		if wanted[ref.AttachmentID] && !seen[ref] {
			seen[ref] = true
			byID[ref.AttachmentID] = append(byID[ref.AttachmentID], ref)
		}
	})
	return byID, err
}

const (
	attachmentBarCollection = "collection"
	attachmentBarAvatar     = "avatar"
	attachmentBarLink       = "link"
	attachmentBarNotFound   = "not_found"
)

// attachmentBar is why a file cannot be deleted or restored.
type attachmentBar struct {
	reason string
	text   string
}

func attachmentNotFoundBar(id string) *attachmentBar {
	return &attachmentBar{attachmentBarNotFound, "attachment '" + id + "' not found"}
}

// attachmentDeletionBar is nil for a file that can be deleted. file is nil for
// an id no file has.
func attachmentDeletionBar(id string, file *attachmentFile, refs []blobRef) *attachmentBar {
	heldBy := func(referrers ...blobReferrer) bool {
		return slices.ContainsFunc(refs, func(r blobRef) bool { return slices.Contains(referrers, r.Referrer) })
	}
	switch {
	case isMemberAvatarAttachmentID(id) || heldBy(blobIsAvatar):
		return &attachmentBar{attachmentBarAvatar, "attachment '" + id + "' is an avatar: it is changed in the avatar settings"}
	case heldBy(blobInSharedDoc, blobInSharedDocOlder):
		return &attachmentBar{attachmentBarCollection, "attachment '" + id + "' is in Collection: the owner must delete it there first, then it can be deleted here"}
	case file == nil:
		return attachmentNotFoundBar(id)
	case attachmentMimeBase(file.mime) == linkTargetMime:
		return &attachmentBar{attachmentBarLink, "attachment '" + id + "' is a link, not a file"}
	}
	return nil
}

// refuseAttachments answers every problem at once: 404 when no id is known, 409
// otherwise.
func refuseAttachments(outcome string, bars []*attachmentBar) error {
	status := http.StatusNotFound
	texts := make([]string, len(bars))
	for i, bar := range bars {
		if bar.reason != attachmentBarNotFound {
			status = http.StatusConflict
		}
		texts[i] = bar.text
	}
	return refuseInTx(status, outcome+": "+strings.Join(texts, "; "))
}

// DeleteAttachments deletes all of ids or, on any problem, none. One that is
// deleted already keeps its first record. It answers where the files it deleted
// now are referred to.
func (d *DAL) DeleteAttachments(ids []string, by string, now float64) (changed []blobRef, err error) {
	err = d.inTx(func(tx *writeTx) error {
		refs, err := blobRefsTo(tx, ids)
		if err != nil {
			return err
		}
		return tx.onAttachments(func(att *writeTx) error {
			recorded, err := attachmentDeletionsOn(att, ids)
			if err != nil {
				return err
			}
			files, err := attachmentFilesOn(tx, att, ids)
			if err != nil {
				return err
			}
			var bars []*attachmentBar
			for _, id := range ids {
				if _, done := recorded[id]; done {
					continue
				}
				var file *attachmentFile
				if f, ok := files[id]; ok {
					file = &f
				}
				if bar := attachmentDeletionBar(id, file, refs[id]); bar != nil {
					bars = append(bars, bar)
				}
			}
			if len(bars) > 0 {
				return refuseAttachments("nothing was deleted", bars)
			}
			for _, id := range ids {
				if _, done := recorded[id]; !done {
					if err := moveAttachmentToDeleted(tx, att, id, files[id].legacy, by, now); err != nil {
						return err
					}
					changed = append(changed, refs[id]...)
				}
				if err := removeLegacyCopyOn(tx, id); err != nil {
					return err
				}
			}
			return nil
		})
	})
	if err != nil {
		return nil, err
	}
	return changed, nil
}

func moveAttachmentToDeleted(tx, att *writeTx, id string, legacy bool, by string, now float64) error {
	if legacy {
		a, err := legacyAttachmentOn(tx, id)
		if err != nil {
			return err
		}
		if a == nil {
			return errors.New("attachment '" + id + "' left the main database meanwhile")
		}
		if err := storeAttachment(att, *a, nil); err != nil {
			return err
		}
	}
	if _, err := att.Exec(`INSERT INTO attachment_deletion
		(id, mime, filename, size, sha256, created_ts, last_used_ts, deleted_by, deleted_ts)
		SELECT id, mime, filename, size, sha256, created_ts, last_used_ts, ?, ? FROM attachment WHERE id = ?`,
		by, now, id); err != nil {
		return err
	}
	if err := deleteThumbnailsOn(att, id); err != nil {
		return err
	}
	return execEach(att, id,
		`INSERT INTO attachment_deletion_content (id, data) SELECT id, data FROM attachment_content WHERE id = ?`,
		`DELETE FROM attachment_content WHERE id = ?`,
		`DELETE FROM attachment WHERE id = ?`)
}

func execEach(ex sqlExecer, id string, statements ...string) error {
	for _, stmt := range statements {
		if _, err := ex.Exec(stmt, id); err != nil {
			return err
		}
	}
	return nil
}

// RestoreAttachments restores all of ids or, on any problem, none. One that is
// not deleted is left as it is. What nothing refers to any more stays deleted:
// no screen would show it, and nothing would ever collect it.
func (d *DAL) RestoreAttachments(ids []string, now float64) (changed []blobRef, err error) {
	err = d.inTx(func(tx *writeTx) error {
		refs, err := blobRefsTo(tx, ids)
		if err != nil {
			return err
		}
		return tx.onAttachments(func(att *writeTx) error {
			recorded, err := attachmentDeletionsOn(att, ids)
			if err != nil {
				return err
			}
			files, err := attachmentFilesOn(tx, att, ids)
			if err != nil {
				return err
			}
			var bars []*attachmentBar
			for _, id := range ids {
				deletion, deleted := recorded[id]
				_, exists := files[id]
				switch {
				case !deleted && !exists:
					bars = append(bars, attachmentNotFoundBar(id))
				case deleted && deletion.restorableUntil(now) == nil:
					bars = append(bars, &attachmentBar{text: "attachment '" + id + "' was deleted more than " +
						attachmentDeletedKeepDays() + " days ago and is gone for good"})
				case deleted && len(refs[id]) == 0:
					bars = append(bars, &attachmentBar{text: "attachment '" + id + "' is not used anywhere any more"})
				}
			}
			if len(bars) > 0 {
				return refuseAttachments("nothing was restored", bars)
			}
			for _, id := range ids {
				if _, deleted := recorded[id]; !deleted {
					continue
				}
				if err := moveAttachmentBack(att, id); err != nil {
					return err
				}
				changed = append(changed, refs[id]...)
			}
			return nil
		})
	})
	if err != nil {
		return nil, err
	}
	return changed, nil
}

func attachmentDeletedKeepDays() string {
	return strconv.Itoa(int(attachmentDeletedKeep.Hours() / 24))
}

func moveAttachmentBack(att *writeTx, id string) error {
	return execEach(att, id,
		// An older release can have moved the file in again from a restored backup.
		`DELETE FROM attachment_content WHERE id = ?`,
		`DELETE FROM attachment WHERE id = ?`,
		`INSERT INTO attachment (id, mime, filename, size, sha256, created_ts, last_used_ts)
			SELECT id, mime, filename, size, sha256, created_ts, last_used_ts FROM attachment_deletion WHERE id = ?`,
		`INSERT INTO attachment_content (id, data) SELECT id, data FROM attachment_deletion_content WHERE id = ?`,
		`DELETE FROM attachment_deletion_content WHERE id = ?`,
		`DELETE FROM attachment_deletion WHERE id = ?`)
}

// purgeExpiredAttachmentDeletions removes the content of files whose grace
// period is over, and keeps their records.
func (d *DAL) purgeExpiredAttachmentDeletions(now float64) (purged int, err error) {
	s := d.attachments
	if s.unavailable != nil {
		return 0, s.unavailable
	}
	expired, err := idsOf(s.r.Query(`SELECT id FROM attachment_deletion
		WHERE purged_ts IS NULL AND deleted_ts <= ? ORDER BY id`, attachmentDeletionExpiry(now)))
	if err != nil {
		return 0, err
	}
	// An older release can have moved a file in again from a restored backup.
	for _, stmt := range []string{
		`DELETE FROM attachment_content WHERE id IN (SELECT id FROM attachment_deletion)`,
		`DELETE FROM attachment WHERE id IN (SELECT id FROM attachment_deletion)`,
	} {
		if _, err := s.w.Exec(stmt); err != nil {
			return 0, err
		}
	}
	for _, id := range expired {
		done, err := s.purgeDeletion(id, now)
		if err != nil {
			return purged, err
		}
		if done {
			purged++
		}
	}
	return purged, nil
}

// purgeDeletion judges the record again: the file can have been restored, and
// deleted anew, since it was listed.
func (s *attachmentStore) purgeDeletion(id string, now float64) (bool, error) {
	tx, err := s.w.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	res, err := tx.Exec(`UPDATE attachment_deletion SET purged_ts = ?
		WHERE id = ? AND purged_ts IS NULL AND deleted_ts <= ?`, now, id, attachmentDeletionExpiry(now))
	if err != nil {
		return false, err
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		return false, err
	}
	if _, err := tx.Exec(`DELETE FROM attachment_deletion_content WHERE id = ?`, id); err != nil {
		return false, err
	}
	return true, tx.Commit()
}

func idsOf(rows *sql.Rows, err error) ([]string, error) {
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

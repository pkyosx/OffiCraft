package main

import (
	"fmt"
	"io"
	"os"
)

// cmdAttachmentsReset makes the station forget which attachment file is its own,
// so that its next start takes the one it finds, or makes an empty one. Until it
// is told so it does neither: the file may only have been left behind.
func cmdAttachmentsReset(env func(string) string, out io.Writer) int {
	d, _, done, rc := openAuthDAL("attachments-reset", env, out)
	defer done()
	if rc != 0 {
		return rc
	}
	const p = "[ocserverd] attachments-reset: "
	dbPath, err := d.filePath()
	if err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: %v\n", err)
		return 1
	}
	path := attachmentStorePathFor(dbPath)
	store, err := openAttachmentStoreFile(d, dbPath, path)
	if err == nil {
		store.Close()
		fmt.Fprintf(out, p+"%s is this station's attachment file; nothing was changed\n", path)
		return 0
	}
	_, statErr := os.Stat(path)
	if err := d.DeleteSetting(settingAttachmentStoreID); err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: forget the lost attachment file: %v\n", err)
		return 1
	}
	if statErr == nil {
		fmt.Fprintf(out, p+"the server uses %s at its next start\n", path)
	} else {
		fmt.Fprintln(out, p+"the server makes a new, empty attachment file at its next start. "+
			"Attachments from the lost file stay unavailable")
	}
	return 0
}

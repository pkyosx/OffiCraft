package main

import (
	"encoding/json"
	"fmt"
	"io"
	"regexp"
)

// Some versions from v1.0.79 on could let browsers join from a page on GitHub
// Pages, and listed the keys of those that did. Nothing else tells those keys
// from the others, and the channel takes any active key, so without this they
// would stay a way in. A station can update from such a version at any time, so
// this has to stay.
const (
	settingGitHubPage     = "transport.console_page"
	settingGitHubPageKeys = "transport.console_page_keys"
)

var channelKeyIDInText = regexp.MustCompile(`\bck-[0-9a-f]{12}\b`)

func (d *DAL) revokeGitHubPageKeys(out io.Writer) error {
	revoked, damaged := 0, false
	err := d.inTx(func(tx *writeTx) error {
		raw, err := getSettingOn(tx, settingGitHubPageKeys)
		if err != nil {
			return err
		}
		if raw != nil {
			var ids []string
			if damaged = json.Unmarshal([]byte(*raw), &ids) != nil; damaged {
				ids = channelKeyIDInText.FindAllString(*raw, -1)
			}
			for _, id := range ids {
				res, err := tx.Exec(`UPDATE channel_client_key SET status = 'revoked' WHERE id = ? AND kind = 'browser' AND status = 'active'`, id)
				if err != nil {
					return err
				}
				n, err := res.RowsAffected()
				if err != nil {
					return err
				}
				revoked += int(n)
			}
		}
		if err := deleteSettingOn(tx, settingGitHubPageKeys); err != nil {
			return err
		}
		return deleteSettingOn(tx, settingGitHubPage)
	})
	if err != nil {
		return fmt.Errorf("revoke the browser keys that joined from the GitHub page: %w", err)
	}
	if revoked > 0 {
		fmt.Fprintf(out, "[ocserverd] the console opens only at this station's own address: the %d browser key(s) that joined from the GitHub page are revoked, which signs those browsers out\n", revoked)
	}
	if damaged {
		fmt.Fprintf(out, "[ocserverd] WARN: the list of the browser keys that joined from the GitHub page (%s) was damaged: only the keys still readable in it were revoked. "+
			"To be sure that no other one is left, run `ocserverd channel-browser-reset`, which revokes every browser's key\n", settingGitHubPageKeys)
	}
	return nil
}

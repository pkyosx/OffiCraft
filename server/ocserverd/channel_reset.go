package main

import (
	"fmt"
	"io"
)

const channelBrowserResetHelp = `usage: ocserverd channel-browser-reset [--all]
  (no flag)  revoke the encrypted-channel key of every browser and drop the
             browsers waiting for approval, for a lost device that had the
             console open; machine keys and the password sign-in stay
  --all      also revoke every machine's key, so the server can make a new
             identity key: it makes one at startup only while no key is left.
             Every machine must then be installed again with a new install command
Every browser joins again afterwards with a new key; a running server keeps the
connections already open until it is restarted.
Like every ocserverd subcommand it acts on the station whose configuration it
reads: $OC_CONFIG, or ./oc.toml when unset. On a host with several stations, set
OC_CONFIG to this station's configuration file.`

// cmdChannelBrowserReset: revoked rather than deleted, so neither a browser
// nor a machine can register the same key again (registerBrowserChannelKey,
// registerMachineChannelKey).
func cmdChannelBrowserReset(args []string, env func(string) string, out io.Writer) int {
	all := false
	switch {
	case len(args) == 0:
	case len(args) == 1 && args[0] == "--all":
		all = true
	case len(args) == 1 && (args[0] == "--help" || args[0] == "-h" || args[0] == "help"):
		fmt.Fprintln(out, channelBrowserResetHelp)
		return 0
	default:
		fmt.Fprintln(out, "[ocserverd] usage: ocserverd channel-browser-reset [--all]")
		return 2
	}
	d, _, done, rc := openAuthDAL("channel-browser-reset", env, out)
	defer done()
	if rc != 0 {
		return rc
	}
	var browsers, pending, machines int64
	if err := d.inTx(func(tx *writeTx) error {
		res, err := tx.Exec(`UPDATE channel_client_key SET status = 'revoked' WHERE kind = 'browser' AND status = 'active'`)
		if err != nil {
			return err
		}
		if browsers, err = res.RowsAffected(); err != nil {
			return err
		}
		const waiting = `SELECT id FROM channel_client_key WHERE kind = 'browser' AND status = 'pending'`
		if _, err := tx.Exec(`DELETE FROM channel_join_request WHERE key_id IN (` + waiting + `)`); err != nil {
			return err
		}
		if res, err = tx.Exec(`DELETE FROM channel_client_key WHERE id IN (` + waiting + `)`); err != nil {
			return err
		}
		if pending, err = res.RowsAffected(); err != nil {
			return err
		}
		if !all {
			return nil
		}
		if res, err = tx.Exec(`UPDATE channel_client_key SET status = 'revoked' WHERE kind = 'machine' AND status != 'revoked'`); err != nil {
			return err
		}
		machines, err = res.RowsAffected()
		return err
	}); err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: reset the channel keys: %v\n", err)
		return 1
	}
	enforce, err := readChannelEnforce(d)
	if err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: read %s: %v\n", settingChannelEnforce, err)
		return 1
	}
	const p = "[ocserverd] channel-browser-reset: "
	if all {
		fmt.Fprintf(out, p+"revoked %d browser key(s) and %d machine key(s) and removed %d browser(s) waiting for approval; the password sign-in is unchanged\n", browsers, machines, pending)
		fmt.Fprintln(out, p+"every machine stays offline until it is installed again with a new install command (Monitor › Machines › Install)")
		fmt.Fprintln(out, p+"no channel key is left: if "+channelIdentityFileName+" is missing when the server starts, it makes a new identity key (move the old file away first if the key itself is the problem)")
	} else {
		fmt.Fprintf(out, p+"revoked %d browser key(s) and removed %d browser(s) waiting for approval; machine keys and the password sign-in are unchanged\n", browsers, pending)
	}
	fmt.Fprintln(out, p+"restart the server: until then, connections those keys already have open stay open")
	fmt.Fprintln(out, p+`each browser joins again with a new key: on its "The console did not load" page press "Join again" (or clear this site's data), then sign in`)
	if enforce {
		fmt.Fprintln(out, p+"enforce mode is on and no browser has joined now, so no browser can approve a new one and none can join directly: "+
			"run `ocserverd channel-enforce off`, sign in from a browser so it joins, then turn enforce mode on again from that browser (Account security › Encrypted channel)")
	}
	return 0
}

package main

import (
	"fmt"
	"io"
)

const channelBrowserResetHelp = `usage: ocserverd channel-browser-reset [--all]
  (no flag)  revoke the encrypted-channel key of every browser, for a lost
             device that had the console open; machine keys and the password
             sign-in stay
  --all      also revoke every machine's key, so the server can make a new
             identity key: it makes one at startup only while no key is left.
             Every machine must then be installed again with a new install command
Every browser joins again afterwards with a new key. A running server refuses
each new request from those keys at once; a request that is already streaming
(an open event stream) keeps going until it ends or the server is restarted.
While enforce mode is on a
browser joins on its page with the password, or with a passkey registered at its
address; when this station cannot join by password yet, the output says how to
let a browser in.
Like every ocserverd subcommand it acts on the station it is installed in:
~/.officraft-lab/bin/ocserverd acts on the station "lab". Set OC_CONFIG to a
configuration file to choose another station. The first line of the output names
the station.`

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
	d, auth, done, rc := openAuthDAL("channel-browser-reset", env, out)
	defer done()
	if rc != 0 {
		return rc
	}
	var browsers, machines int64
	if err := d.inTx(func(tx *writeTx) error {
		res, err := tx.Exec(`UPDATE channel_client_key SET status = 'revoked' WHERE kind = 'browser' AND status = 'active'`)
		if err != nil {
			return err
		}
		if browsers, err = res.RowsAffected(); err != nil {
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
		fmt.Fprintf(out, p+"revoked %d browser key(s) and %d machine key(s); the password sign-in is unchanged\n", browsers, machines)
		fmt.Fprintln(out, p+"every machine stays offline until it is installed again with a new install command (Monitor › Machines, Install in the machine's menu, Reinstall while it is online)")
		fmt.Fprintln(out, p+"no channel key is left: if "+channelIdentityFileName+" is missing when the server starts, it makes a new identity key (move the old file away first if the key itself is the problem)")
	} else {
		fmt.Fprintf(out, p+"revoked %d browser key(s); machine keys and the password sign-in are unchanged\n", browsers)
	}
	fmt.Fprintln(out, p+"a running server refuses every new request from those keys now; an event stream they already have open keeps going until it ends: restart the server to end it at once")
	switch {
	case !enforce:
		fmt.Fprintln(out, p+`each browser joins again with a new key: on its "The console did not load" page press "Join again" (or clear this site's data), then sign in`)
	case passwordJoinReadyOnHost(d, auth.passwordHash):
		fmt.Fprintln(out, p+`each browser joins again with a new key: on its "The console did not load" page press "Join again" (or clear this site's data), then enter the password (and the two-step code, if set) on the sign-in page, or press "Sign in with a passkey" there if a passkey is registered at that address; either also signs it in. If that join fails, run `+"`ocserverd channel-enforce off`"+`, sign in from a browser so it joins, then turn enforce mode on again from that browser (avatar menu › End-to-end protection › Channel encryption)`)
	default:
		fmt.Fprintln(out, p+"enforce mode is on and this station cannot join a browser by password yet (the password has not been used to sign in since this version was installed, or the key material it needs is missing or unreadable), so a browser can join now only with a passkey registered at its address (\"Sign in with a passkey\" on the sign-in page). Without one, "+
			"run `ocserverd channel-enforce off`, sign in from a browser so it joins, then turn enforce mode on again from that browser (avatar menu › End-to-end protection › Channel encryption)")
	}
	return 0
}

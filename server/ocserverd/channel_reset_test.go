package main

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// hostReset runs `ocserverd channel-browser-reset` against this station's
// database and returns what it printed after the lines that say which station
// it opened.
func (js joinedStation) hostReset(t *testing.T, args ...string) string {
	t.Helper()
	cfg := filepath.Join(filepath.Dir(js.dbPath), "absent.toml")
	env := envOf(map[string]string{envConfigPath: cfg, envDatabaseURL: "sqlite:///" + js.dbPath})
	var out strings.Builder
	if rc := cmdChannelBrowserReset(args, env, &out); rc != 0 {
		t.Fatalf("channel-browser-reset %v: rc %d %s", args, rc, out.String())
	}
	preamble := "[ocserverd] channel-browser-reset: config file = none (looked at " + cfg + ", from $OC_CONFIG)\n" +
		"[ocserverd] channel-browser-reset: to point this run at a config file, set OC_CONFIG=/path/to/oc.toml; it is set now, " +
		"but names a file that is not there, and while it is set ./oc.toml is not consulted. Without one, nothing is read " +
		"from oc.toml — $OC_DATABASE_URL and the built-in defaults decide the rest.\n" +
		"[ocserverd] channel-browser-reset: database    = " + js.dbPath + " (DSN sqlite:///" + js.dbPath + "), from $OC_DATABASE_URL\n"
	rest, ok := strings.CutPrefix(out.String(), preamble)
	if !ok {
		t.Fatalf("channel-browser-reset %v: want the output to start with\n%s\ngot\n%s", args, preamble, out.String())
	}
	return strings.TrimPrefix(rest, "[ocserverd] settings: minted a fresh JWT signing secret into DB settings (new install)\n")
}

const (
	resetRestartLine        = "[ocserverd] channel-browser-reset: a running server refuses every new request from those keys now; an event stream they already have open keeps going until it ends: restart the server to end it at once\n"
	resetRejoinLine         = `[ocserverd] channel-browser-reset: each browser joins again with a new key: on its "The console did not load" page press "Join again" (or clear this site's data), then sign in` + "\n"
	resetJoinByPasswordLine = `[ocserverd] channel-browser-reset: each browser joins again with a new key: on its "The console did not load" page press "Join again" (or clear this site's data), ` +
		"then enter the password (and the two-step code, if set) on the sign-in page, or press \"Sign in with a passkey\" there if a passkey is registered at that address; either also signs it in. " +
		"If that join fails, run `ocserverd channel-enforce off`, sign in from a browser so it joins, then turn enforce mode on again from that browser (Account security › Encrypted channel)\n"
	resetNoPasswordJoinLine = "[ocserverd] channel-browser-reset: enforce mode is on and this station cannot join a browser by password yet (the password has not been used to sign in since this version was installed, " +
		"or the key material it needs is missing or unreadable), so a browser can join now only with a passkey registered at its address (\"Sign in with a passkey\" on the sign-in page). Without one, " +
		"run `ocserverd channel-enforce off`, sign in from a browser so it joins, then turn enforce mode on again from that browser (Account security › Encrypted channel)\n"
)

// withPasswordJoin gives the station its OPAQUE key material where serve
// keeps it, beside the database, and signs in once so the record exists.
func (js joinedStation) withPasswordJoin(t *testing.T) {
	t.Helper()
	j, err := loadOrCreateChannelJoin(channelOpaqueKeyPathFor(js.dbPath))
	if err != nil {
		t.Fatal(err)
	}
	js.api.channelJoin = j
	js.signInDirect(t)
	if !js.api.passwordJoinReady() {
		t.Fatal("the password sign-in did not create the OPAQUE record")
	}
}

func TestCmdChannelBrowserReset(t *testing.T) {
	t.Run("every browser is revoked, the one that joined by password too; machines and the password sign-in stay", func(t *testing.T) {
		js := newJoinedStation(t)
		js.withPasswordJoin(t)
		js.hostCLI(t, "on")
		_, spki := newJoinBrowserKey(t)
		joined := browserJoin(t, js.srv.URL, enforceTestPassword, "", spki, relay{})
		if joined.stage != "ok" {
			t.Fatalf("password join: stopped at %s: %d %s", joined.stage, joined.status, joined.body)
		}
		js.hostCLI(t, "off")
		owner := js.signInDirect(t)
		tok := putTestWarden(t, js.api, "m-box")
		boxKey := registerTestMachineKey(t, js.api, "m-box", testP256Key(t, 0x35))

		want := "[ocserverd] channel-browser-reset: revoked 2 browser key(s); machine keys and the password sign-in are unchanged\n" +
			resetRestartLine + resetRejoinLine
		if out := js.hostReset(t); out != want {
			t.Fatalf("channel-browser-reset:\nwant %q\ngot  %q", want, out)
		}
		wantKeyStatus(t, js.dal, js.browserKeyID, channelKeyStatusRevoked)
		wantKeyStatus(t, js.dal, joined.reply.KeyID, channelKeyStatusRevoked)
		wantKeyStatus(t, js.dal, boxKey.ID, channelKeyStatusActive)
		if resp, body, err := channelDo(t, js.channelClientFor(t, 0x21), "GET", loginProtectionPath, owner); err == nil ||
			err.Error() != `Get "https://station`+loginProtectionPath+`": remote error: tls: bad certificate` {
			t.Errorf("the reset browser on a new connection: want the bad-certificate alert, got %v %v %s", resp, err, body)
		}
		if code, body := channelCall(t, channelClient(t, js.srv.URL, testP256Key(t, 0x35), js.api.channelID.spki), "GET", "/api/machines/credential-policy", tok, ""); code != http.StatusOK {
			t.Errorf("m-box after the reset: want 200, got %d %s", code, body)
		}
		code, body, _ := registerBrowser(t, js, nil, js.signInDirect(t), 0x21)
		if want := `{"error":{"code":"conflict","message":"` + channelBrowserKeyRefusedMsg + `"}}`; code != http.StatusConflict || body != want {
			t.Errorf("the reset key registered again: want 409 %s, got %d %s", want, code, body)
		}
		if code, body, res := registerBrowser(t, js, nil, js.signInDirect(t), 0x22); code != http.StatusOK || body != browserKeyBody(res.KeyID) {
			t.Errorf("a browser joining with a new key: want 200 %s, got %d %s", browserKeyBody(res.KeyID), code, body)
		}
	})

	t.Run("--all revokes the machines too, so the server may make a new identity key; with enforce mode on and no password join it says how to get back in", func(t *testing.T) {
		js := newJoinedStation(t)
		putTestWarden(t, js.api, "m-box")
		boxKey := registerTestMachineKey(t, js.api, "m-box", testP256Key(t, 0x35))
		js.turnOnThroughChannel(t, js.signInDirect(t))

		want := "[ocserverd] channel-browser-reset: revoked 1 browser key(s) and 1 machine key(s); the password sign-in is unchanged\n" +
			"[ocserverd] channel-browser-reset: every machine stays offline until it is installed again with a new install command (Monitor › Machines, Install in the machine's menu, Reinstall while it is online)\n" +
			"[ocserverd] channel-browser-reset: no channel key is left: if channel-identity.key is missing when the server starts, it makes a new identity key (move the old file away first if the key itself is the problem)\n" +
			resetRestartLine + resetNoPasswordJoinLine
		if out := js.hostReset(t, "--all"); out != want {
			t.Fatalf("channel-browser-reset --all:\nwant %q\ngot  %q", want, out)
		}
		wantKeyStatus(t, js.dal, js.browserKeyID, channelKeyStatusRevoked)
		wantKeyStatus(t, js.dal, boxKey.ID, channelKeyStatusRevoked)
		if _, err := loadStationChannelIdentity(filepath.Join(t.TempDir(), "officraft.db"), js.dal); err != nil {
			t.Errorf("a missing identity file after the reset: want a new identity key, got %v", err)
		}
	})

	t.Run("with enforce mode on and password join set up, a browser joins with the password", func(t *testing.T) {
		js := newJoinedStation(t)
		js.withPasswordJoin(t)
		js.turnOnThroughChannel(t, js.signInDirect(t))

		want := "[ocserverd] channel-browser-reset: revoked 1 browser key(s); machine keys and the password sign-in are unchanged\n" +
			resetRestartLine + resetJoinByPasswordLine
		if out := js.hostReset(t); out != want {
			t.Fatalf("channel-browser-reset:\nwant %q\ngot  %q", want, out)
		}
		_, spki := newJoinBrowserKey(t)
		if r := browserJoin(t, js.srv.URL, enforceTestPassword, "", spki, relay{}); r.stage != "ok" || r.reply.Token == "" {
			t.Fatalf("a browser joining by password after the reset: stopped at %s: %d %s", r.stage, r.status, r.body)
		}
	})

	t.Run("the password join stops counting as set up when its key material is gone", func(t *testing.T) {
		js := newJoinedStation(t)
		js.withPasswordJoin(t)
		js.turnOnThroughChannel(t, js.signInDirect(t))
		if err := os.Remove(channelOpaqueKeyPathFor(js.dbPath)); err != nil {
			t.Fatal(err)
		}
		want := "[ocserverd] channel-browser-reset: revoked 1 browser key(s); machine keys and the password sign-in are unchanged\n" +
			resetRestartLine + resetNoPasswordJoinLine
		if out := js.hostReset(t); out != want {
			t.Fatalf("channel-browser-reset:\nwant %q\ngot  %q", want, out)
		}
		if _, err := os.Stat(channelOpaqueKeyPathFor(js.dbPath)); !os.IsNotExist(err) {
			t.Errorf("the host command made the key material file: %v", err)
		}
	})

	t.Run("the password join does not count as set up while the server's identity key cannot be read", func(t *testing.T) {
		js := newJoinedStation(t)
		js.withPasswordJoin(t)
		js.turnOnThroughChannel(t, js.signInDirect(t))
		if err := os.WriteFile(channelIdentityPathFor(js.dbPath), []byte("not a key"), 0o600); err != nil {
			t.Fatal(err)
		}
		want := "[ocserverd] channel-browser-reset: revoked 1 browser key(s); machine keys and the password sign-in are unchanged\n" +
			resetRestartLine + resetNoPasswordJoinLine
		if out := js.hostReset(t); out != want {
			t.Fatalf("channel-browser-reset:\nwant %q\ngot  %q", want, out)
		}
	})

	t.Run("help, and a wrong argument", func(t *testing.T) {
		const help = `usage: ocserverd channel-browser-reset [--all]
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
Like every ocserverd subcommand it acts on the station whose configuration it
reads: $OC_CONFIG, or ./oc.toml when unset. On a host with several stations, set
OC_CONFIG to this station's configuration file.
`
		env := func(string) string { t.Fatal("must not read the environment or open a database"); return "" }
		for _, c := range []struct {
			args []string
			rc   int
			want string
		}{
			{[]string{"--help"}, 0, help},
			{[]string{"-h"}, 0, help},
			{[]string{"--machines"}, 2, "[ocserverd] usage: ocserverd channel-browser-reset [--all]\n"},
		} {
			var out strings.Builder
			if rc := cmdChannelBrowserReset(c.args, env, &out); rc != c.rc || out.String() != c.want {
				t.Errorf("%v: want rc %d\n%s\ngot rc %d\n%s", c.args, c.rc, c.want, rc, out.String())
			}
		}
	})
}

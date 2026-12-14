package main

import (
	"net/http"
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
	resetRestartLine = "[ocserverd] channel-browser-reset: restart the server: until then, connections those keys already have open stay open\n"
	resetRejoinLine  = `[ocserverd] channel-browser-reset: each browser joins again with a new key: on its "The console did not load" page press "Join again" (or clear this site's data), then sign in` + "\n"
	resetEnforceLine = "[ocserverd] channel-browser-reset: enforce mode is on and no browser has joined now, so no browser can approve a new one and none can join directly: " +
		"run `ocserverd channel-enforce off`, sign in from a browser so it joins, then turn enforce mode on again from that browser (Account security › Encrypted channel)\n"
)

func TestCmdChannelBrowserReset(t *testing.T) {
	t.Run("browsers are revoked and the waiting ones removed; machines and the password sign-in stay", func(t *testing.T) {
		js := newJoinedStation(t)
		j, err := loadOrCreateChannelJoin(filepath.Join(t.TempDir(), channelOpaqueKeyFileName))
		if err != nil {
			t.Fatal(err)
		}
		js.api.channelJoin = j
		owner := js.signInDirect(t)
		_, spki := newJoinBrowserKey(t)
		waiting := browserJoin(t, js.srv.URL, enforceTestPassword, "", spki, relay{})
		if waiting.stage != "ok" {
			t.Fatalf("password join: stopped at %s: %d %s", waiting.stage, waiting.status, waiting.body)
		}
		tok := putTestWarden(t, js.api, "m-box")
		boxKey := registerTestMachineKey(t, js.api, "m-box", testP256Key(t, 0x35))

		want := "[ocserverd] channel-browser-reset: revoked 1 browser key(s) and removed 1 browser(s) waiting for approval; machine keys and the password sign-in are unchanged\n" +
			resetRestartLine + resetRejoinLine
		if out := js.hostReset(t); out != want {
			t.Fatalf("channel-browser-reset:\nwant %q\ngot  %q", want, out)
		}
		wantKeyStatus(t, js.dal, js.browserKeyID, channelKeyStatusRevoked)
		wantKeyStatus(t, js.dal, boxKey.ID, channelKeyStatusActive)
		if k, err := js.dal.GetChannelClientKey(waiting.reply.KeyID); err != nil || k != nil {
			t.Errorf("the waiting browser's key: want it gone, got %+v %v", k, err)
		}
		if js.api.joinCodeFor(waiting.reply.KeyID) != nil {
			t.Errorf("the waiting browser's join request is still stored")
		}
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

	t.Run("--all revokes the machines too, so the server may make a new identity key; with enforce mode on it says how to get back in", func(t *testing.T) {
		js := newJoinedStation(t)
		putTestWarden(t, js.api, "m-box")
		boxKey := registerTestMachineKey(t, js.api, "m-box", testP256Key(t, 0x35))
		js.turnOnThroughChannel(t, js.signInDirect(t))

		want := "[ocserverd] channel-browser-reset: revoked 1 browser key(s) and 1 machine key(s) and removed 0 browser(s) waiting for approval; the password sign-in is unchanged\n" +
			"[ocserverd] channel-browser-reset: every machine stays offline until it is installed again with a new install command (Monitor › Machines › Install)\n" +
			"[ocserverd] channel-browser-reset: no channel key is left: if channel-identity.key is missing when the server starts, it makes a new identity key (move the old file away first if the key itself is the problem)\n" +
			resetRestartLine + resetRejoinLine + resetEnforceLine
		if out := js.hostReset(t, "--all"); out != want {
			t.Fatalf("channel-browser-reset --all:\nwant %q\ngot  %q", want, out)
		}
		wantKeyStatus(t, js.dal, js.browserKeyID, channelKeyStatusRevoked)
		wantKeyStatus(t, js.dal, boxKey.ID, channelKeyStatusRevoked)
		if _, err := loadStationChannelIdentity(filepath.Join(t.TempDir(), "officraft.db"), js.dal); err != nil {
			t.Errorf("a missing identity file after the reset: want a new identity key, got %v", err)
		}
	})

	t.Run("help, and a wrong argument", func(t *testing.T) {
		const help = `usage: ocserverd channel-browser-reset [--all]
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

package main

import (
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func portOf(t *testing.T, srv *httptest.Server) int {
	t.Helper()
	return srv.Listener.Addr().(*net.TCPAddr).Port
}

func useEnforceFollowTiming(t *testing.T, timing enforceFollowTiming) {
	t.Helper()
	before := enforceFollow
	enforceFollow = timing
	t.Cleanup(func() { enforceFollow = before })
}

func TestCmdChannelEnforceWaitsForTheServer(t *testing.T) {
	followsLine := func(port int) string {
		return fmt.Sprintf("[ocserverd] channel-enforce: the running server on port %d now follows this setting\n", port)
	}

	t.Run("on and off return once the server at its own recheck interval follows", func(t *testing.T) {
		js := newJoinedStationAtDefaultRecheck(t)
		port := portOf(t, js.srv)
		for _, step := range []struct {
			action, printed string
			status          int
		}{
			{"on", cliOnOutput, http.StatusForbidden},
			{"off", cliOffOutput, http.StatusUnauthorized},
		} {
			if rc, out := js.hostCLIOnPort(t, port, step.action); rc != 0 || out != step.printed+followsLine(port) {
				t.Fatalf("%s: rc %d, output\n%s", step.action, rc, out)
			}
			if code, body := js.call(t, "GET", "/api/members", ""); code != step.status {
				t.Fatalf("right after %s: want %d, got %d %s", step.action, step.status, code, body)
			}
		}
	})

	t.Run("after a quick off and on it returns only when the server has dropped the old credentials", func(t *testing.T) {
		js := newJoinedStationAtDefaultRecheck(t)
		port := portOf(t, js.srv)
		if rc, out := js.hostCLIOnPort(t, port, "on"); rc != 0 {
			t.Fatalf("on: rc %d %s", rc, out)
		}
		token := js.signInThroughChannel(t)
		// Read now, so the server still holds "on" and the old keys below.
		js.api.channelEnforce.mu.Lock()
		js.api.channelEnforce.readAt = time.Now()
		js.api.channelEnforce.mu.Unlock()
		js.hostCLI(t, "off")
		if rc, out := js.hostCLIOnPort(t, port, "on"); rc != 0 || out != cliOnOutput+followsLine(port) {
			t.Fatalf("on again: rc %d, output\n%s", rc, out)
		}
		if code, body := channelCall(t, js.browser, "GET", loginProtectionPath, token, ""); code != http.StatusUnauthorized || body != invalidTokenBody {
			t.Fatalf("a credential from before the second on: want 401 %s, got %d %s", invalidTokenBody, code, body)
		}
	})

	t.Run("a station whose config file is missing contacts no port and returns after the server's recheck interval", func(t *testing.T) {
		js := newJoinedStation(t)
		h := newStationsHome(t)
		if err := os.Remove(h.path(".officraft-lab/server/oc.toml")); err != nil {
			t.Fatal(err)
		}
		before := programPath
		programPath = func() (string, error) { return h.path(".officraft-lab/bin/ocserverd"), nil }
		t.Cleanup(func() { programPath = before })
		const settle = 300 * time.Millisecond
		useEnforceFollowTiming(t, enforceFollowTiming{settle: settle, timeout: time.Second, poll: 50 * time.Millisecond})
		for _, action := range []string{"on", "off"} {
			var out strings.Builder
			start := time.Now()
			rc := cmdChannelEnforce([]string{action}, envOf(map[string]string{envDatabaseURL: "sqlite:///" + js.dbPath}), &out)
			want := "[ocserverd] channel-enforce: not checked with the server, because its port is not known without the config file; " +
				"if this station is running, it follows this setting by now, and if not, the setting applies at its next start\n"
			if rc != 0 || !strings.HasSuffix(out.String(), want) {
				t.Fatalf("%s: rc %d, want 0 and the output to end with\n%s\ngot\n%s", action, rc, want, out.String())
			}
			if took := time.Since(start); took < settle {
				t.Fatalf("%s returned after %s, before the server's recheck interval was over", action, took)
			}
		}
	})

	t.Run("a server that does not follow in time gives exit code 3 and keeps the setting", func(t *testing.T) {
		js := newJoinedStation(t)
		useEnforceFollowTiming(t, enforceFollowTiming{settle: 50 * time.Millisecond, timeout: 300 * time.Millisecond, poll: 50 * time.Millisecond})
		stuck := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			writeError(w, http.StatusUnauthorized, "sign in")
		}))
		defer stuck.Close()
		port := portOf(t, stuck)
		want := cliOnOutput + fmt.Sprintf("[ocserverd] WARN: the setting is stored, but the server on port %d did not follow it within 300ms; restart the server to apply it\n", port)
		if rc, out := js.hostCLIOnPort(t, port, "on"); rc != 3 || out != want {
			t.Fatalf("on: want rc 3 and\n%s\ngot rc %d and\n%s", want, rc, out)
		}
		if out := js.hostCLI(t); out != cliStatusOn {
			t.Fatalf("status afterwards: got %q", out)
		}
	})
}

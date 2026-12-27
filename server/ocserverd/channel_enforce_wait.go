package main

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"syscall"
	"time"
)

type enforceFollowTiming struct {
	// Any answer after this long comes from a read made after the change. An
	// earlier one proves nothing: after a quick off and on, the server can answer
	// "on" while it still holds the old signing keys.
	settle  time.Duration
	timeout time.Duration
	poll    time.Duration
}

var enforceFollow = enforceFollowTiming{
	settle:  channelEnforceRecheck + 200*time.Millisecond,
	timeout: 10 * time.Second,
	poll:    200 * time.Millisecond,
}

const enforceNotFollowedExit = 3

// waitForServeToFollowEnforce is called right after the switch is stored.
func waitForServeToFollowEnforce(server ServerConfig, on bool, out io.Writer) int {
	stored, port := time.Now(), server.Port
	client := &http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true}}
	const p = "[ocserverd] channel-enforce: "
	if server.PortUnknown {
		time.Sleep(enforceFollow.settle)
		fmt.Fprintln(out, p+"not checked with the server, because its port is not known without the config file; if this station is running, it follows this setting by now, and if not, the setting applies at its next start")
		return 0
	}
	for {
		got, err := askServeForEnforce(client, port)
		if errors.Is(err, syscall.ECONNREFUSED) {
			fmt.Fprintf(out, p+"no station answers on port %d; if this station is not running, the setting applies at its next start\n", port)
			return 0
		}
		waited := time.Since(stored)
		if err == nil && got == on && waited >= enforceFollow.settle {
			fmt.Fprintf(out, p+"the running server on port %d now follows this setting\n", port)
			return 0
		}
		if waited >= enforceFollow.timeout {
			fmt.Fprintf(out, "[ocserverd] WARN: the setting is stored, but the server on port %d did not follow it within %s; restart the server to apply it\n",
				port, enforceFollow.timeout)
			return enforceNotFollowedExit
		}
		time.Sleep(max(enforceFollow.poll, min(enforceFollow.settle-waited, enforceFollow.timeout-waited)))
	}
}

// askServeForEnforce sends no credential: enforce mode refuses the direct
// connection itself, and without it the request fails for want of a sign-in.
// The request also makes the server read the switch again, so a station with no
// other traffic follows too.
func askServeForEnforce(client *http.Client, port int) (on bool, err error) {
	resp, err := client.Get(fmt.Sprintf("http://%s:%d/api/channel/status", defaultHost, port))
	if err != nil {
		return false, err
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusForbidden && resp.Header.Get(channelRequiredHeader) != "":
		return true, nil
	case resp.StatusCode == http.StatusUnauthorized:
		return false, nil
	}
	return false, fmt.Errorf("unexpected answer: HTTP %d", resp.StatusCode)
}

package main

import (
	"bytes"
	"errors"
	"io/fs"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"
)

const (
	testPlist    = "/Users/eva/Library/LaunchAgents/com.officraft.serve.plist"
	limitedPlist = "<dict><key>Label</key><string>com.officraft.serve</string></dict>"
	fullPlist    = "<dict><key>Label</key><string>com.officraft.serve</string><key>ProcessType</key><string>Interactive</string></dict>"
)

// fakeLaunchd is one machine: its files, and a job that runs the plist it was
// bootstrapped with.
type fakeLaunchd struct {
	files            map[string]string
	loadedPlist      string
	bootstrapFails   int
	neverStarts      bool
	plutilErr        error
	spawnErr         error
	spawned          [][]string
	slept            time.Duration
	bootoutLagsPolls int
	leaving          bool
}

func (m *fakeLaunchd) ops() servicePlistOps {
	return servicePlistOps{
		readFile: func(p string) ([]byte, error) {
			if s, ok := m.files[p]; ok {
				return []byte(s), nil
			}
			return nil, fs.ErrNotExist
		},
		writeFile: func(p string, d []byte, _ os.FileMode) error { m.files[p] = string(d); return nil },
		rename: func(from, to string) error {
			m.files[to] = m.files[from]
			delete(m.files, from)
			return nil
		},
		run:           m.run,
		spawnDetached: func(args ...string) error { m.spawned = append(m.spawned, args); return m.spawnErr },
		sleep:         func(d time.Duration) { m.slept += d },
	}
}

func (m *fakeLaunchd) run(name string, args ...string) (string, error) {
	switch strings.Join(append([]string{name}, args[:len(args)-1]...), " ") {
	case "plutil -insert ProcessType -string Interactive":
		if m.plutilErr != nil {
			return "", m.plutilErr
		}
		p := args[len(args)-1]
		m.files[p] = strings.Replace(m.files[p], "</dict>", "<key>ProcessType</key><string>Interactive</string></dict>", 1)
		return "", nil
	case "launchctl bootout":
		m.leaving = true
		return "", nil
	case "launchctl print":
		if m.leaving {
			if m.bootoutLagsPolls--; m.bootoutLagsPolls < 0 {
				m.leaving, m.loadedPlist = false, ""
			}
		}
		if m.loadedPlist == "" {
			return "Could not find service", errors.New("exit status 113")
		}
		if m.neverStarts && strings.Contains(m.loadedPlist, "ProcessType") {
			return "\tstate = waiting\n", nil
		}
		return "\tstate = running\n\tpid = 4321\n", nil
	case "launchctl bootstrap gui/501":
		if m.loadedPlist != "" {
			return "Bootstrap failed: 5: Input/output error", errors.New("exit status 5")
		}
		if m.bootstrapFails > 0 {
			m.bootstrapFails--
			return "Bootstrap failed: 5: Input/output error", errors.New("exit status 5")
		}
		m.loadedPlist = m.files[args[len(args)-1]]
		return "", nil
	case "launchctl kickstart":
		return "", nil
	}
	return "", errors.New("unexpected command: " + name + " " + strings.Join(args, " "))
}

func TestStationServicePlist(t *testing.T) {
	for _, c := range []struct {
		name, label, home, goos string
		ppid                    int
		want                    string
	}{
		{"the main station's service", "com.officraft.serve", "/Users/eva", "darwin", 1, testPlist},
		{"a namespaced station's service", "com.officraft.serve.beta", "/Users/eva", "darwin", 1, "/Users/eva/Library/LaunchAgents/com.officraft.serve.beta.plist"},
		{"a serve started from a member's shell", "com.officraft.ocwarden", "/Users/eva", "darwin", 1, ""},
		{"a serve started by a child of the station", "com.officraft.serve", "/Users/eva", "darwin", 4242, ""},
		{"a label that only begins the same way", "com.officraft.server-tools", "/Users/eva", "darwin", 1, ""},
		{"a service without HOME", "com.officraft.serve", "", "darwin", 1, ""},
		{"a station on Linux", "com.officraft.serve", "/home/eva", "linux", 1, ""},
	} {
		env := map[string]string{"XPC_SERVICE_NAME": c.label, "HOME": c.home}
		if got := stationServicePlist(func(k string) string { return env[k] }, c.goos, c.ppid); got != c.want {
			t.Errorf("%s: plist = %q, want %q", c.name, got, c.want)
		}
	}
}

func TestReloadServiceWithoutCPULimit(t *testing.T) {
	for _, c := range []struct {
		name     string
		plist    string
		files    map[string]string
		spawnErr error
		spawned  [][]string
		slept    time.Duration
		out      string
		failed   string
	}{
		{name: "a process that is not a station service does nothing"},
		{name: "a plist without the limit is left alone", plist: testPlist, files: map[string]string{testPlist: fullPlist}},
		{name: "a ProcessType somebody chose is left alone", plist: testPlist,
			files: map[string]string{testPlist: "<key>ProcessType</key><string>Background</string>"}},
		{name: "a plist that cannot be read is left alone", plist: testPlist},
		{name: "a plist that limits the CPU starts the reload and waits for it", plist: testPlist,
			files:   map[string]string{testPlist: limitedPlist},
			spawned: [][]string{{"reload-service", testPlist}}, slept: 30 * time.Second,
			failed: "the reload took too long\nRemove this file to allow another attempt.\n",
			out: "[ocserverd] service plist: it limits the CPU; restarting once under a new one\n" +
				"[ocserverd] service plist: the reload did not happen; serving under the old one\n"},
		{name: "a station whose reload was rolled back serves without another attempt", plist: testPlist,
			files: map[string]string{testPlist: limitedPlist, testPlist + ".reload-failed": "x"}, failed: "x",
			out: "[ocserverd] service plist: still limits the CPU; an earlier reload was rolled back (" + testPlist + ".reload-failed)\n"},
		{name: "a reload that cannot be started lets the station serve at once", plist: testPlist,
			files: map[string]string{testPlist: limitedPlist}, spawnErr: errors.New("no such file"),
			spawned: [][]string{{"reload-service", testPlist}},
			out:     "[ocserverd] service plist: could not start the reload: no such file\n"},
	} {
		t.Run(c.name, func(t *testing.T) {
			m := &fakeLaunchd{files: c.files, spawnErr: c.spawnErr}
			var out bytes.Buffer
			reloadServiceWithoutCPULimit(m.ops(), c.plist, &out)
			if !reflect.DeepEqual(m.spawned, c.spawned) || m.slept != c.slept || out.String() != c.out {
				t.Errorf("spawned %v, waited %v, printed %q; want %v, %v, %q", m.spawned, m.slept, out.String(), c.spawned, c.slept, c.out)
			}
			if got := m.files[testPlist+".reload-failed"]; got != c.failed {
				t.Errorf("failure note = %q, want %q", got, c.failed)
			}
		})
	}
}

func TestCmdReloadService(t *testing.T) {
	const failed = testPlist + ".reload-failed"
	const note = "\nRemove this file to allow another attempt.\n"
	for _, c := range []struct {
		name    string
		machine fakeLaunchd
		code    int
		files   map[string]string
		loaded  string
		out     string
		late    bool
	}{
		{name: "the job comes back under a plist without the limit, and the old one is kept",
			machine: fakeLaunchd{bootoutLagsPolls: 3}, code: 0, loaded: fullPlist,
			files: map[string]string{testPlist: fullPlist, testPlist + ".prev": limitedPlist},
			out:   "[reload-service] com.officraft.serve runs without a CPU limit; the previous plist is " + testPlist + ".prev\n"},
		{name: "a bootstrap that fails for a moment is tried again",
			machine: fakeLaunchd{bootstrapFails: 2}, code: 0, loaded: fullPlist,
			files: map[string]string{testPlist: fullPlist, testPlist + ".prev": limitedPlist},
			out:   "[reload-service] com.officraft.serve runs without a CPU limit; the previous plist is " + testPlist + ".prev\n"},
		{name: "a job launchd does not start goes back to the old plist and is not tried again",
			machine: fakeLaunchd{neverStarts: true}, code: 1, loaded: limitedPlist,
			files: map[string]string{testPlist: limitedPlist, testPlist + ".prev": limitedPlist, failed: "launchd did not start com.officraft.serve" + note},
			out: "[reload-service] reload failed: launchd did not start com.officraft.serve — going back to the previous plist\n" +
				"[reload-service] com.officraft.serve runs under the previous plist again\n"},
		{name: "a job launchd refuses goes back to the old plist",
			machine: fakeLaunchd{bootstrapFails: 5}, code: 1, loaded: limitedPlist,
			files: map[string]string{testPlist: limitedPlist, testPlist + ".prev": limitedPlist,
				failed: "launchctl bootstrap: exit status 5 Bootstrap failed: 5: Input/output error" + note},
			out: "[reload-service] reload failed: launchctl bootstrap: exit status 5 Bootstrap failed: 5: Input/output error — going back to the previous plist\n" +
				"[reload-service] com.officraft.serve runs under the previous plist again\n"},
		{name: "a job launchd refuses both times says how to start the station",
			machine: fakeLaunchd{bootstrapFails: 10}, code: 1, loaded: "",
			files: map[string]string{testPlist: limitedPlist, testPlist + ".prev": limitedPlist,
				failed: "launchctl bootstrap: exit status 5 Bootstrap failed: 5: Input/output error" + note},
			out: "[reload-service] reload failed: launchctl bootstrap: exit status 5 Bootstrap failed: 5: Input/output error — going back to the previous plist\n" +
				"[reload-service] CRITICAL: the station is not running: launchctl bootstrap: exit status 5 Bootstrap failed: 5: Input/output error — start it with: launchctl bootstrap gui/501 " + testPlist + "\n"},
		{name: "a reload the station no longer waits for leaves the running job alone", late: true,
			code: 1, loaded: limitedPlist,
			files: map[string]string{testPlist: limitedPlist, testPlist + ".prev": limitedPlist, testPlist + ".new": fullPlist, failed: "late"},
			out:   "[reload-service] the station went on without the reload — nothing was changed\n"},
		{name: "a plist plutil cannot edit leaves the running job alone",
			machine: fakeLaunchd{plutilErr: errors.New("exit status 1")}, code: 1, loaded: limitedPlist,
			files: map[string]string{testPlist: limitedPlist, testPlist + ".new": limitedPlist},
			out:   "[reload-service] plutil could not edit " + testPlist + ".new: exit status 1  — nothing was changed\n"},
	} {
		t.Run(c.name, func(t *testing.T) {
			m := c.machine
			m.files, m.loadedPlist = map[string]string{testPlist: limitedPlist}, limitedPlist
			if c.late {
				m.files[failed] = "late"
			}
			var out bytes.Buffer
			if code := cmdReloadService(m.ops(), 501, testPlist, &out); code != c.code {
				t.Errorf("exit code = %d, want %d", code, c.code)
			}
			if !reflect.DeepEqual(m.files, c.files) {
				t.Errorf("files = %v, want %v", m.files, c.files)
			}
			if m.loadedPlist != c.loaded {
				t.Errorf("launchd runs %q, want %q", m.loadedPlist, c.loaded)
			}
			if out.String() != c.out {
				t.Errorf("printed %q, want %q", out.String(), c.out)
			}
		})
	}
}

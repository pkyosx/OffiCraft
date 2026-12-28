package main

import (
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestNamespaceFromEnv(t *testing.T) {
	cases := []struct {
		name    string
		raw     string
		want    string
		wantErr string
	}{
		{"unset is the main instance", "", "", ""},
		{"lowercase word", "lab", "lab", ""},
		{"digits and dashes", "a-b-9", "a-b-9", ""},
		{"sixteen characters is the limit", "abcdefghijklmnop", "abcdefghijklmnop", ""},
		{"seventeen characters", "abcdefghijklmnopq", "", `OC_NAMESPACE must match [a-z0-9-]{1,16}, got: "abcdefghijklmnopq"`},
		{"uppercase", "Lab", "", `OC_NAMESPACE must match [a-z0-9-]{1,16}, got: "Lab"`},
		{"underscore", "la_b", "", `OC_NAMESPACE must match [a-z0-9-]{1,16}, got: "la_b"`},
		{"dot", "la.b", "", `OC_NAMESPACE must match [a-z0-9-]{1,16}, got: "la.b"`},
		{"slash", "a/b", "", `OC_NAMESPACE must match [a-z0-9-]{1,16}, got: "a/b"`},
		{"whitespace only", " ", "", `OC_NAMESPACE must match [a-z0-9-]{1,16}, got: " "`},
	}
	for _, c := range cases {
		env := func(k string) string {
			if k == "OC_NAMESPACE" {
				return c.raw
			}
			return ""
		}
		got, err := namespaceFromEnv(env)
		if got != c.want {
			t.Errorf("%s: namespace = %q, want %q", c.name, got, c.want)
		}
		switch {
		case c.wantErr == "" && err != nil:
			t.Errorf("%s: err = %v, want nil", c.name, err)
		case c.wantErr != "" && (err == nil || err.Error() != c.wantErr):
			t.Errorf("%s: err = %v, want %q", c.name, err, c.wantErr)
		}
	}
}

func TestWhichStationTheWardenIsFor(t *testing.T) {
	const (
		mainWarden = ".officraft/warden/ocwarden"
		labWarden  = ".officraft-lab/warden/ocwarden"
		downloaded = "tmp/ocwarden"
	)
	noTarget := "nothing says which station this warden is for, and it was not run from a station's warden folder. " +
		"Copy the install command from the console again, or set OC_NAMESPACE=<name>, or pass --canonical for the main station"
	otherStation := func(named, station, folder string) string {
		return `refusing: OC_NAMESPACE="` + named + `", but this program is the warden of the station "` + station + `" (HOME/` + folder +
			"); unset OC_NAMESPACE, or run the program in the folder of the station you mean"
	}
	mainIsLab := func(t *testing.T, home string) {
		if err := os.RemoveAll(home + "/.officraft"); err != nil {
			t.Fatal(err)
		}
		symlink(t, home+"/.officraft-lab", home+"/.officraft")
	}
	for _, tc := range []struct {
		name      string
		program   string
		setup     func(t *testing.T, home string)
		home      string // "" is the home folder of the stations
		noHome    bool
		namespace string
		canonical bool

		want           string // the station install and teardown act on
		wantErr        string
		wantInstallErr string // when only install refuses
		wantService    string // the station run and cutover-anchor act on
	}{
		{name: "main station's warden", program: mainWarden},
		{name: "main station's warden, named as well", program: mainWarden, canonical: true},
		{name: "main station's warden, with a leftover namespace", program: mainWarden, namespace: "lab",
			wantErr: otherStation("lab", "main", ".officraft")},
		{name: "second station's warden", program: labWarden, want: "lab", wantService: "lab"},
		{name: "second station's warden, named as well", program: labWarden, namespace: "lab", want: "lab", wantService: "lab"},
		{name: "second station's warden, with another namespace", program: labWarden, namespace: "other", wantService: "lab",
			wantErr: otherStation("other", "lab", ".officraft-lab")},
		{name: "second station's warden, told it is the main one", program: labWarden, canonical: true, wantService: "lab",
			wantErr: `refusing: --canonical means the main station, but this program is the warden of the station "lab" (HOME/.officraft-lab)`},
		{name: "second station's warden, whose folder is a symlink", program: "disk/warden/ocwarden", want: "lab", wantService: "lab",
			setup: func(t *testing.T, home string) {
				if err := os.Rename(home+"/.officraft-lab", home+"/disk"); err != nil {
					t.Fatal(err)
				}
				symlink(t, home+"/disk", home+"/.officraft-lab")
			}},
		{name: "second station's warden, run through a symlink", program: "tmp/link", want: "lab", wantService: "lab",
			setup: func(t *testing.T, home string) { symlink(t, home+"/"+labWarden, home+"/tmp/link") }},
		{name: "one folder with two stations' names", program: labWarden, namespace: "lab", want: "lab", wantService: "lab",
			setup: func(t *testing.T, home string) { symlink(t, home+"/.officraft-lab", home+"/.officraft-a") }},
		{name: "second station's warden, whose folder has the main station's name too", program: labWarden, namespace: "lab", want: "lab", wantService: "lab",
			setup: mainIsLab},
		{name: "main station's warden, whose folder has a second station's name too", program: labWarden, setup: mainIsLab},
		{name: "main station's warden, whose folder is a symlink in a home that cannot be listed", program: mainWarden,
			setup: func(t *testing.T, home string) {
				if err := os.Rename(home+"/.officraft", home+"/.officraft-data"); err != nil {
					t.Fatal(err)
				}
				symlink(t, home+"/.officraft-data", home+"/.officraft")
				if err := os.Chmod(home, 0o311); err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = os.Chmod(home, 0o755) })
			}},
		{name: "second station's warden without HOME", program: labWarden, noHome: true, want: "lab", wantService: "lab"},
		{name: "second station's warden, HOME is another folder", program: labWarden, home: "tmp",
			wantErr: "this program belongs to the station in HOME/.officraft-lab, but HOME is HOME/tmp; run it with HOME=HOME"},
		{name: "a downloaded warden for the main station", program: downloaded, canonical: true},
		{name: "a downloaded warden for a second station", program: downloaded, namespace: "lab", want: "lab", wantService: "lab"},
		{name: "a downloaded warden for both", program: downloaded, namespace: "lab", canonical: true, wantService: "lab",
			wantErr: `refusing: --canonical conflicts with OC_NAMESPACE="lab"`},
		{name: "a downloaded warden, told nothing", program: downloaded, wantInstallErr: noTarget},
		{name: "the warden a second station hands out, told nothing", program: ".officraft-lab/bin/ocwarden", wantInstallErr: noTarget},
		{name: "a warden built in a member's checkout, told nothing", program: ".officraft/agents/m-1/repo/warden/ocwarden", wantInstallErr: noTarget},
		{name: "a malformed namespace", program: mainWarden, namespace: "Lab", wantErr: `OC_NAMESPACE must match [a-z0-9-]{1,16}, got: "Lab"`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			home, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			for _, f := range []string{mainWarden, labWarden, downloaded} {
				if err := os.MkdirAll(filepath.Dir(filepath.Join(home, f)), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(home, f), nil, 0o755); err != nil {
					t.Fatal(err)
				}
			}
			if tc.setup != nil {
				tc.setup(t, home)
			}
			programBefore, homeBefore := programPath, accountHome
			programPath = func() (string, error) { return filepath.Join(home, tc.program), nil }
			accountHome = func() string { return home }
			defer func() { programPath, accountHome = programBefore, homeBefore }()
			vars := map[string]string{"HOME": filepath.Join(home, tc.home), "OC_NAMESPACE": tc.namespace}
			if tc.noHome {
				vars["HOME"] = ""
			}

			message := func(err error) string {
				if err == nil {
					return ""
				}
				return strings.ReplaceAll(err.Error(), home, "HOME")
			}
			env, err := stationEnv(envMap(vars), tc.canonical)
			if message(err) != tc.wantErr {
				t.Fatalf("error: want %q, got %q", tc.wantErr, message(err))
			}
			if err == nil {
				if got := env("OC_NAMESPACE"); got != tc.want {
					t.Errorf("install and teardown act on %q, want %q", got, tc.want)
				}
				if got := message(requireInstallTarget(env, tc.canonical)); got != tc.wantInstallErr {
					t.Errorf("install: want error %q, got %q", tc.wantInstallErr, got)
				}
			}
			if got := serviceEnv(envMap(vars))("OC_NAMESPACE"); got != tc.wantService {
				t.Errorf("the service acts on %q, want %q", got, tc.wantService)
			}
		})
	}
}

func symlink(t *testing.T, target, link string) {
	t.Helper()
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
}

func putLabWarden(t *testing.T) (home string) {
	t.Helper()
	return putWarden(t, ".officraft-lab")
}

func putWarden(t *testing.T, station string) (home string) {
	t.Helper()
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	program := filepath.Join(home, station, "warden", "ocwarden")
	if err := os.MkdirAll(filepath.Dir(program), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(program, nil, 0o755); err != nil {
		t.Fatal(err)
	}
	before := programPath
	programPath = func() (string, error) { return program, nil }
	t.Cleanup(func() { programPath = before })
	return home
}

// Each command has to ask which station it is for, before it touches anything.
func TestCommandsOfAnotherStationsWardenAreRefused(t *testing.T) {
	home := putLabWarden(t)
	sys := joinedInstallHost(t, home)
	files := len(sys.files)
	env := envMap(map[string]string{"HOME": home, "OC_BASE": "https://station.example", "OC_TOKEN": jwtWardenOne})
	const refusal = `FATAL: refusing: --canonical means the main station, but this program is the warden of the station "lab" (`
	for _, argv := range [][]string{{"install", "--force", "--canonical"}, {"teardown", "--canonical"}} {
		var out strings.Builder
		rc := realMain(argv, env, &out)
		if want := "[ocwarden " + argv[0] + "] " + refusal + filepath.Join(home, ".officraft-lab") + ")\n"; rc != 1 || out.String() != want {
			t.Errorf("%v: rc = %d, out = %q, want 1 and %q", argv, rc, out.String(), want)
		}
	}
	programPath = func() (string, error) { return filepath.Join(home, "ocwarden"), nil }
	var out strings.Builder
	rc := realMain([]string{"install", "--force"}, env, &out)
	if want := "[ocwarden install] FATAL: nothing says which station this warden is for"; rc != 1 || !strings.HasPrefix(out.String(), want) {
		t.Errorf("a downloaded warden, told nothing: rc = %d, out = %q, want 1 and %q", rc, out.String(), want)
	}
	if len(sys.files) != files {
		t.Errorf("a refused command changed the files: %v", sys.files)
	}
}

func TestInstallAndTeardownChangeOnlyTheStationOfTheirFolder(t *testing.T) {
	station := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "OCAGENT-BYTES")
	}))
	defer station.Close()
	service := func(label string) string {
		if runtime.GOOS == "linux" {
			return filepath.Join(".config", "systemd", "user", label+".service")
		}
		return filepath.Join("Library", "LaunchAgents", label+".plist")
	}
	mainFiles := []string{".officraft/warden/exec-warden.tok", service("com.officraft.ocwarden")}
	labFiles := []string{".officraft-lab/warden/exec-warden.tok", service("com.officraft.ocwarden.lab")}
	for _, tc := range []struct {
		folder   string
		argv     []string
		installs bool
		want     []string
	}{
		{".officraft", []string{"install", "--force"}, true, mainFiles},
		{".officraft-lab", []string{"install", "--force"}, true, labFiles},
		{".officraft", []string{"teardown", "--canonical"}, false, labFiles},
		{".officraft-lab", []string{"teardown"}, false, mainFiles},
	} {
		home := putWarden(t, tc.folder)
		sys := joinedInstallHost(t, home)
		all := slices.Concat(mainFiles, labFiles)
		if !tc.installs {
			for _, f := range all {
				sys.files[filepath.Join(home, f)] = "INSTALLED"
			}
		}
		env := envMap(map[string]string{"HOME": home, "OC_BASE": station.URL, "OC_TOKEN": jwtWardenOne})
		var out strings.Builder
		rc := realMain(tc.argv, env, &out)
		var got []string
		for _, f := range all {
			if _, ok := sys.files[filepath.Join(home, f)]; ok {
				got = append(got, f)
			}
		}
		if rc != 0 || !slices.Equal(got, tc.want) {
			t.Errorf("%v in %s: rc = %d, left %v, want 0 and %v\n%s", tc.argv, tc.folder, rc, got, tc.want, out.String())
		}
	}
}

func TestInstallWithAJoinCodeChangesOnlyTheStationOfItsFolder(t *testing.T) {
	station := newFakeStation(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "OCAGENT-BYTES")
	}))
	newFakeJoinStationWithKey(t, `{"token":"tok-new","machine_id":"m-new"}`, station.key)
	home := putLabWarden(t)
	sys := joinedInstallHost(t, home)
	var out strings.Builder
	rc := realMain([]string{"install", "--base", station.srv.URL, "--server-key", hex.EncodeToString(digestOf(station.spki)), "--join-code", "code-123"},
		envMap(map[string]string{"HOME": home}), &out)
	if got := sys.files[home+"/.officraft-lab/warden/exec-warden.tok"]; rc != 0 || got != "tok-new" {
		t.Errorf("rc = %d, this station's credential is %q, want 0 and tok-new\n%s", rc, got, out.String())
	}
	if got, ok := sys.files[home+"/.officraft/warden/exec-warden.tok"]; ok {
		t.Errorf("the main station was given the credential %q", got)
	}
}

// Its service definition may have lost OC_NAMESPACE, or a shell may have left
// another one.
func TestTheServiceOfASecondStationActsOnItsOwnFolder(t *testing.T) {
	for _, namespace := range []string{"", "other"} {
		home := putLabWarden(t)
		bindCutoverOps(t, newCutoverRec())
		blockBefore := gateBlock
		gateBlock = func() {}
		defer func() { gateBlock = blockBefore }()
		env := map[string]string{"HOME": home, "OC_NAMESPACE": namespace}
		// Without a station address, run says so in a file in the station's folder.
		var out strings.Builder
		rc := realMain([]string{"run"}, envMap(env), &out)
		if want := filepath.Join(home, ".officraft-lab", "warden", noBaseSentinelName) + "\n"; rc != 1 || !strings.HasSuffix(out.String(), want) {
			t.Errorf("run with OC_NAMESPACE=%q: rc = %d, out = %q, want 1 and a sentinel at %s", namespace, rc, out.String(), want)
		}
		if runtime.GOOS != "darwin" {
			continue // cutover-anchor converts a launchd job
		}
		env["OC_BASE"], env["OC_TOKEN"] = "https://station.example", jwtWardenOne
		out.Reset()
		rc = realMain([]string{cutoverSubcmd}, envMap(env), &out)
		if want := "ABORT: cannot read current plist " + filepath.Join(home, "Library", "LaunchAgents", "com.officraft.ocwarden.lab.plist"); rc != 1 || !strings.Contains(out.String(), want) {
			t.Errorf("cutover-anchor with OC_NAMESPACE=%q: rc = %d, out = %q, want 1 and %q", namespace, rc, out.String(), want)
		}
	}
}

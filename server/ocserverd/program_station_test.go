package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// stationsHome is a home folder with a main station and the station "lab", and
// a work folder whose oc.toml names no namespace.
type stationsHome struct{ dir string }

func newStationsHome(t *testing.T) stationsHome {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", dir)
	h := stationsHome{dir}
	h.write(t, ".officraft/bin/ocserverd", "")
	h.write(t, ".officraft-lab/bin/ocserverd", "")
	h.write(t, ".officraft-lab/server/oc.toml", "[server]\nnamespace = \"lab\"\nport = 7756\n")
	h.write(t, ".officraft-other/server/oc.toml", "[server]\nnamespace = \"other\"\nport = 7757\n")
	h.write(t, "work/oc.toml", "[server]\nport = 7790\n")
	return h
}

func (h stationsHome) path(rel string) string { return filepath.Join(h.dir, rel) }

func (h stationsHome) write(t *testing.T, rel, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(h.path(rel)), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(h.path(rel), []byte(content), 0o755); err != nil {
		t.Fatal(err)
	}
}

func (h stationsHome) symlink(t *testing.T, target, rel string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(h.path(rel)), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, h.path(rel)); err != nil {
		t.Fatal(err)
	}
}

// resolve runs the shared start of every command that opens the database, with
// the program and the current folder at the given places. HOME in the output is
// the home folder.
func (h stationsHome) resolve(t *testing.T, program, cwd string, env map[string]string) (port int, output string) {
	t.Helper()
	before := programPath
	programPath = func() (string, error) { return h.path(program), nil }
	defer func() { programPath = before }()
	t.Chdir(h.path(cwd))
	var out strings.Builder
	cfg, _, rc := announceResolution("set-password", envOf(env), &out)
	if rc != 0 {
		t.Fatalf("rc %d: %s", rc, out.String())
	}
	return cfg.Server.Port, strings.ReplaceAll(out.String(), h.dir, "HOME")
}

const (
	mainStationLine  = "[ocserverd] set-password: station     = main (HOME/.officraft)\n"
	mainDatabaseLine = "[ocserverd] set-password: database    = HOME/.officraft/server/data/officraft.db (DSN sqlite:///HOME/.officraft/server/data/officraft.db), from the built-in default (no namespace)\n"
	labStationLine   = "[ocserverd] set-password: station     = lab (HOME/.officraft-lab)\n"
	labDatabaseLine  = "[ocserverd] set-password: database    = HOME/.officraft-lab/server/data/officraft.db (DSN sqlite:///HOME/.officraft-lab/server/data/officraft.db), from the built-in default for namespace \"lab\"\n"
	labOutput        = labStationLine +
		"[ocserverd] set-password: config file = HOME/.officraft-lab/server/oc.toml (from the station folder this program is in)\n" +
		labDatabaseLine
	setConfigLine = "[ocserverd] set-password: to point this run at a config file, set OC_CONFIG=/path/to/oc.toml or run from a directory containing oc.toml. " +
		"Without one, nothing is read from oc.toml — $OC_DATABASE_URL and the built-in defaults decide the rest.\n"
	envConfigAbsentLine = "[ocserverd] set-password: to point this run at a config file, set OC_CONFIG=/path/to/oc.toml; it is set now, but names a file that is not there, and while it is set ./oc.toml is not consulted. " +
		"Without one, nothing is read from oc.toml — $OC_DATABASE_URL and the built-in defaults decide the rest.\n"
	cwdConfigLine = "[ocserverd] set-password: config file = oc.toml (from the default filename, resolved against the current directory)\n"
)

func noConfigInLine(dir string) string {
	return "[ocserverd] set-password: config file = none (looked at " + dir + "/oc.toml, from the default filename, resolved against the current directory)\n" + setConfigLine
}

// labMissingConfigOutput is what the station "lab" prints without its config
// file, looked for at the given place.
func labMissingConfigOutput(lookedAt string) string {
	return labStationLine +
		"[ocserverd] set-password: config file = none (looked at " + lookedAt + ")\n" +
		"[ocserverd] set-password: this station's config file is missing: its name and database location are taken from its folder, and serve uses the port this station last used, or 7755 if none is stored. " +
		"Put the file back, or set OC_CONFIG=/path/to/oc.toml; ./oc.toml is not consulted.\n" +
		labDatabaseLine
}

func removeLabConfig(t *testing.T, h stationsHome) {
	t.Helper()
	if err := os.Remove(h.path(".officraft-lab/server/oc.toml")); err != nil {
		t.Fatal(err)
	}
}

func TestAnnounceResolutionByProgramFolder(t *testing.T) {
	for _, tc := range []struct {
		name     string
		setup    func(t *testing.T, h stationsHome)
		program  string
		cwd      string
		env      map[string]string
		wantPort int
		want     string
	}{
		{name: "another station's program, run in the main station's folder",
			program: ".officraft-lab/bin/ocserverd", cwd: ".officraft", wantPort: 7756, want: labOutput},
		{name: "another station's program, run in a third station's folder",
			program: ".officraft-lab/bin/ocserverd", cwd: ".officraft-other/server", wantPort: 7756, want: labOutput},
		{name: "another station's program, run in a folder with an oc.toml",
			program: ".officraft-lab/bin/ocserverd", cwd: "work", wantPort: 7756, want: labOutput},
		{name: "another station's program, run through a symlink",
			setup: func(t *testing.T, h stationsHome) {
				h.symlink(t, h.path(".officraft-lab/bin/ocserverd"), "links/ocserverd")
			},
			program: "links/ocserverd", cwd: "work", wantPort: 7756, want: labOutput},
		{name: "a station folder that is itself a symlink",
			setup: func(t *testing.T, h stationsHome) {
				if err := os.Rename(h.path(".officraft-lab"), h.path("disk")); err != nil {
					t.Fatal(err)
				}
				h.symlink(t, h.path("disk"), ".officraft-lab")
			},
			program: "disk/bin/ocserverd", cwd: "work", wantPort: 7756, want: labOutput},
		{name: "another station whose config file is missing keeps to its own database",
			setup:   removeLabConfig,
			program: ".officraft-lab/bin/ocserverd", cwd: "work", wantPort: 7755,
			want: labMissingConfigOutput("HOME/.officraft-lab/server/oc.toml, from the station folder this program is in")},
		{name: "OC_CONFIG names the station's own config file, which is missing",
			setup:   removeLabConfig,
			program: ".officraft-lab/bin/ocserverd", cwd: ".officraft-lab",
			env: map[string]string{envConfigPath: "~/.officraft-lab/server/oc.toml"}, wantPort: 7755,
			want: labMissingConfigOutput("HOME/.officraft-lab/server/oc.toml, from $OC_CONFIG")},
		{name: "OC_CONFIG names the station's own missing config file, and the server folder is gone too",
			setup: func(t *testing.T, h stationsHome) {
				if err := os.RemoveAll(h.path(".officraft-lab/server")); err != nil {
					t.Fatal(err)
				}
			},
			program: ".officraft-lab/bin/ocserverd", cwd: ".officraft-lab",
			env: map[string]string{envConfigPath: "~/.officraft-lab/server/oc.toml"}, wantPort: 7755,
			want: labMissingConfigOutput("HOME/.officraft-lab/server/oc.toml, from $OC_CONFIG")},
		{name: "OC_CONFIG names the station's own missing config file through a symlinked station folder",
			setup: func(t *testing.T, h stationsHome) {
				removeLabConfig(t, h)
				if err := os.Rename(h.path(".officraft-lab"), h.path("disk")); err != nil {
					t.Fatal(err)
				}
				h.symlink(t, h.path("disk"), ".officraft-lab")
			},
			program: "disk/bin/ocserverd", cwd: "work",
			env: map[string]string{envConfigPath: "~/disk/server/oc.toml"}, wantPort: 7755,
			want: labMissingConfigOutput("HOME/disk/server/oc.toml, from $OC_CONFIG")},
		{name: "OC_CONFIG names a missing file that is not the station's own",
			program: ".officraft-lab/bin/ocserverd", cwd: ".officraft-lab",
			env: map[string]string{envConfigPath: "~/.officraft-lab/server/absent.toml"}, wantPort: 7755,
			want: mainStationLine +
				"[ocserverd] set-password: config file = none (looked at HOME/.officraft-lab/server/absent.toml, from $OC_CONFIG)\n" + envConfigAbsentLine + mainDatabaseLine},
		{name: "OC_CONFIG names another station's missing config file",
			program: ".officraft-lab/bin/ocserverd", cwd: ".officraft-lab",
			env: map[string]string{envConfigPath: "~/.officraft/server/oc.toml"}, wantPort: 7755,
			want: mainStationLine +
				"[ocserverd] set-password: config file = none (looked at HOME/.officraft/server/oc.toml, from $OC_CONFIG)\n" + envConfigAbsentLine + mainDatabaseLine},
		{name: "the main station from source, whose service names its own missing config file",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft/server/repo/.deploy/ocserverd", "")
			},
			program: ".officraft/server/repo/.deploy/ocserverd", cwd: ".officraft/server/repo",
			env: map[string]string{envConfigPath: "~/.officraft/server/oc.toml"}, wantPort: 7755,
			want: mainStationLine +
				strings.TrimSuffix(strings.TrimPrefix(labMissingConfigOutput("HOME/.officraft/server/oc.toml, from $OC_CONFIG"), labStationLine), labDatabaseLine) + mainDatabaseLine},
		{name: "the station comes before a warning about the config file",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft-lab/server/oc.toml", "[server]\nhost = \"0.0.0.0\"\nnamespace = \"lab\"\nport = 7756\n")
			},
			program: ".officraft-lab/bin/ocserverd", cwd: "work", wantPort: 7756,
			want: labStationLine +
				"[ocserverd] WARN: [server].host is retired and ignored — the server always binds 127.0.0.1 (expose via a tunnel); remove the key from HOME/.officraft-lab/server/oc.toml\n" +
				strings.TrimPrefix(labOutput, labStationLine)},
		{name: "OC_CONFIG wins over the program's folder",
			program: ".officraft/bin/ocserverd", cwd: "work",
			env: map[string]string{envConfigPath: "~/.officraft-lab/server/oc.toml"}, wantPort: 7756,
			want: labStationLine +
				"[ocserverd] set-password: config file = HOME/.officraft-lab/server/oc.toml (from $OC_CONFIG)\n" + labDatabaseLine},
		{name: "the main station from a release, run in its folder as its service is",
			program: ".officraft/bin/ocserverd", cwd: ".officraft", wantPort: 7755,
			want: mainStationLine + noConfigInLine("HOME/.officraft") + mainDatabaseLine},
		{name: "the main station from a release reads ./oc.toml",
			program: ".officraft/bin/ocserverd", cwd: "work", wantPort: 7790,
			want: mainStationLine + cwdConfigLine + mainDatabaseLine},
		{name: "the main station from a release does not read an oc.toml left in its folder",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft/server/oc.toml", "[server]\nport = 8770\n[storage]\ndsn = \"sqlite:////elsewhere/old.db\"\n")
			},
			program: ".officraft/bin/ocserverd", cwd: ".officraft", wantPort: 7755,
			want: mainStationLine + noConfigInLine("HOME/.officraft") +
				"[ocserverd] set-password: HOME/.officraft/server/oc.toml is there but is not read: a main station installed from a release uses only $OC_CONFIG or ./oc.toml. " +
				"To use that file, set OC_CONFIG=HOME/.officraft/server/oc.toml\n" + mainDatabaseLine},
		{name: "the main station does not follow an oc.toml that names another station",
			program: ".officraft/bin/ocserverd", cwd: ".officraft-lab/server", wantPort: 7755,
			want: mainStationLine +
				"[ocserverd] set-password: config file = none (HOME/.officraft-lab/server/oc.toml is not used: it belongs to station \"lab\", and this program is the main station's. " +
				"To act on that station, run the program in its folder or set OC_CONFIG=HOME/.officraft-lab/server/oc.toml)\n" + mainDatabaseLine},
		{name: "the main station from source reads the oc.toml in its folder",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft/server/repo/.deploy/ocserverd", "")
				h.write(t, ".officraft/server/oc.toml", "[server]\nport = 8770\n")
			},
			program: ".officraft/server/repo/.deploy/ocserverd", cwd: "work", wantPort: 8770,
			want: mainStationLine +
				"[ocserverd] set-password: config file = HOME/.officraft/server/oc.toml (from the station folder this program is in)\n" + mainDatabaseLine},
		{name: "a program built in a member's checkout is not the main station's",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft/agents/m-1/work/repo/bin/ocserverd", "")
				h.write(t, ".officraft/agents/m-1/work/repo/oc.toml", "[server]\nport = 8791\nnamespace = \"dev\"\n[storage]\ndsn = \"sqlite:///var/e2e.db\"\n")
				h.write(t, ".officraft/server/oc.toml", "[server]\nport = 8770\n")
			},
			program: ".officraft/agents/m-1/work/repo/bin/ocserverd", cwd: ".officraft/agents/m-1/work/repo", wantPort: 8791,
			want: "[ocserverd] set-password: station     = dev (named by the config file; its database is outside the station's own folder)\n" + cwdConfigLine +
				"[ocserverd] set-password: database    = HOME/.officraft/agents/m-1/work/repo/var/e2e.db (DSN sqlite:///var/e2e.db), from [storage].dsn in the config file\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := newStationsHome(t)
			if tc.setup != nil {
				tc.setup(t, h)
			}
			port, got := h.resolve(t, tc.program, tc.cwd, tc.env)
			if port != tc.wantPort || got != tc.want {
				t.Fatalf("want port %d and\n%s\ngot port %d and\n%s", tc.wantPort, tc.want, port, got)
			}
		})
	}
}

func TestPortWithoutConfig(t *testing.T) {
	const fallback = "[ocserverd] serve: port        = 7755, the default, because the port this station last used is not stored; it may be another station's\n"
	for _, tc := range []struct {
		name, stored string
		wantPort     int
		wantOut      string
	}{
		{"nothing is stored", "", 7755, fallback},
		{"a port is stored", "7798", 7798, "[ocserverd] serve: port        = 7798, the one this station last used\n"},
		{"the stored value is not a number", "x", 7755, fallback},
		{"the stored value is not a port", "70000", 7755, fallback},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := newTestDAL(t)
			if tc.stored != "" {
				if err := d.PutSetting("server.last_port", tc.stored); err != nil {
					t.Fatal(err)
				}
			}
			var out strings.Builder
			if port := portWithoutConfig(d, &out); port != tc.wantPort || out.String() != tc.wantOut {
				t.Fatalf("want %d and %q, got %d and %q", tc.wantPort, tc.wantOut, port, out.String())
			}
		})
	}
}

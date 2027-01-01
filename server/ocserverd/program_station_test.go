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

// currentFolderConfig is where a program outside a station looks for its config
// file when nothing names one.
func currentFolderConfig(t *testing.T) string {
	t.Helper()
	dir, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	return filepath.Join(dir, "oc.toml")
}

func moveBehindSymlink(t *testing.T, h stationsHome, from, to string) {
	t.Helper()
	if err := os.Rename(h.path(from), h.path(to)); err != nil {
		t.Fatal(err)
	}
	h.symlink(t, h.path(to), from)
}

func remove(t *testing.T, h stationsHome, rel string) {
	t.Helper()
	if err := os.RemoveAll(h.path(rel)); err != nil {
		t.Fatal(err)
	}
}

const (
	mainProgram    = ".officraft/bin/ocserverd"
	sourceProgram  = ".officraft/server/repo/.deploy/ocserverd"
	labProgram     = ".officraft-lab/bin/ocserverd"
	outsideProgram = "loose/ocserverd"

	fromDatabaseURL   = "$OC_DATABASE_URL"
	fromStationFolder = "the station folder this program is in"
	fromMainConfig    = "[storage].dsn in HOME/.officraft/oc.toml"
	fromLabConfig     = "[storage].dsn in HOME/.officraft-lab/server/oc.toml"

	mainStationLine  = "[ocserverd] CMD: station     = main (HOME/.officraft)\n"
	mainDatabaseLine = "[ocserverd] CMD: database    = HOME/.officraft/server/data/officraft.db (DSN sqlite:///HOME/.officraft/server/data/officraft.db), from the station folder this program is in\n"
	mainNoConfigLine = "[ocserverd] CMD: config file = none (looked at HOME/.officraft/oc.toml, from the station folder this program is in)\n"
	mainOutput       = mainStationLine + mainNoConfigLine + mainDatabaseLine
	labStationLine   = "[ocserverd] CMD: station     = lab (HOME/.officraft-lab)\n"
	labConfigLine    = "[ocserverd] CMD: config file = HOME/.officraft-lab/server/oc.toml (from the station folder this program is in)\n"
	labDatabaseLine  = "[ocserverd] CMD: database    = HOME/.officraft-lab/server/data/officraft.db (DSN sqlite:///HOME/.officraft-lab/server/data/officraft.db), from the station folder this program is in\n"
	labOutput        = labStationLine + labConfigLine + labDatabaseLine
	portUnknownLine  = "[ocserverd] CMD: the config file is missing: serve uses the port this station last used, or 7755 if none is stored. Put the file back to choose the port.\n"
	noStationLine    = "[ocserverd] CMD: station     = not a station folder of this account — see the database below\n"
	noDatabaseOutput = "[ocserverd] FATAL: CMD: nothing says which database to use, and this program is in HOME/loose, which is not a station's folder. " +
		"Run the program of the station you mean, for example ~/.officraft/bin/ocserverd, " +
		"or set OC_DATABASE_URL=sqlite:////absolute/path/officraft.db (the main station's is ~/.officraft/server/data/officraft.db). Nothing was changed.\n"
)

func missingConfigOutput(path string) string {
	return "[ocserverd] FATAL: CMD: $OC_CONFIG names " + path + ", which does not exist; correct the path, put the file back, or unset OC_CONFIG. Nothing was changed.\n"
}

func labForeignConfigOutput(path string) string {
	return "[ocserverd] FATAL: CMD: $OC_CONFIG names " + path + ", but the station \"lab\" only uses its own config file HOME/.officraft-lab/server/oc.toml; unset OC_CONFIG. Nothing was changed.\n"
}

func mainForeignDatabaseOutput(database, source, owner string) string {
	return "[ocserverd] FATAL: CMD: the database " + database + ", from " + source + ", belongs to the station in " + owner +
		", but this program is the station \"main\"'s (HOME/.officraft); to act on that station, run the program in its folder. Nothing was changed.\n"
}

func labForeignDatabaseOutput(database, source string) string {
	return "[ocserverd] FATAL: CMD: the database HOME/" + database + ", from " + source + ", belongs to the station in HOME/.officraft" +
		", but this program is the station \"lab\"'s (HOME/.officraft-lab); to act on that station, run the program in its folder. Nothing was changed.\n"
}

func TestAnnounceResolution(t *testing.T) {
	labMissing := func(lookedAt string) string {
		return labStationLine + "[ocserverd] CMD: config file = none (looked at " + lookedAt + ")\n" + portUnknownLine + labDatabaseLine
	}
	elsewhere := func(t *testing.T, h stationsHome) {
		h.write(t, "elsewhere/main.toml", "[server]\nport = 7801\n[storage]\ndsn = \"sqlite:///"+h.path("elsewhere/main.db")+"\"\n")
	}
	labNamesTheMainDisk := func(t *testing.T, h stationsHome) {
		h.write(t, "disk/officraft.db", "")
		h.symlink(t, h.path("disk"), ".officraft/server/data")
		h.write(t, ".officraft-lab/server/oc.toml", "[server]\nnamespace = \"lab\"\n[storage]\ndsn = \"sqlite:///"+h.path("disk/officraft.db")+"\"\n")
	}
	labNamesARelativePath := func(t *testing.T, h stationsHome) {
		h.write(t, ".officraft-lab/server/oc.toml", "[server]\nnamespace = \"lab\"\nport = 7756\n[storage]\ndsn = \"sqlite:///data/oc.db\"\n")
	}
	const elsewhereOutput = mainStationLine + "[ocserverd] CMD: config file = HOME/elsewhere/main.toml (from $OC_CONFIG)\n" +
		"[ocserverd] CMD: database    = HOME/elsewhere/main.db (DSN sqlite:///HOME/elsewhere/main.db), from [storage].dsn in the config file\n"

	for _, tc := range []struct {
		name    string
		setup   func(t *testing.T, h stationsHome)
		command string // "" is set-password
		program string
		cwd     string
		home    string // "" is the home folder of the stations
		noHome  bool
		env     map[string]string // HOME/ in a value is the home folder

		wantPort        int
		wantPortUnknown bool
		wantRC          int
		want            string // CMD is the command
	}{
		// The second station.
		{name: "second station, run in the main station's folder", program: labProgram, cwd: ".officraft", wantPort: 7756, want: labOutput},
		{name: "second station, run in a third station's folder", program: labProgram, cwd: ".officraft-other/server", wantPort: 7756, want: labOutput},
		{name: "second station, run in a folder with an oc.toml", program: labProgram, cwd: "work", wantPort: 7756, want: labOutput},
		{name: "second station, whose service names its config file", program: labProgram, cwd: ".officraft-lab",
			env: map[string]string{envConfigPath: "~/.officraft-lab/server/oc.toml"}, wantPort: 7756,
			want: labStationLine + "[ocserverd] CMD: config file = HOME/.officraft-lab/server/oc.toml (from $OC_CONFIG)\n" + labDatabaseLine},
		{name: "second station, run through a symlink", program: "links/ocserverd", cwd: "work",
			setup:    func(t *testing.T, h stationsHome) { h.symlink(t, h.path(labProgram), "links/ocserverd") },
			wantPort: 7756, want: labOutput},
		{name: "second station, whose folder is a symlink", program: "disk/bin/ocserverd", cwd: "work",
			setup:    func(t *testing.T, h stationsHome) { moveBehindSymlink(t, h, ".officraft-lab", "disk") },
			wantPort: 7756, want: labOutput},
		{name: "second station, whose config file names no station", program: labProgram, cwd: "work",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft-lab/server/oc.toml", "[server]\nport = 7756\n")
			},
			wantPort: 7756, want: labOutput},
		{name: "second station, whose config file puts the database elsewhere", program: labProgram, cwd: "work",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft-lab/server/oc.toml", "[server]\nport = 7756\n[storage]\ndsn = \"sqlite:///"+h.path("elsewhere/lab.db")+"\"\n")
			}, wantPort: 7756,
			want: labStationLine + labConfigLine + "[ocserverd] CMD: database    = HOME/elsewhere/lab.db (DSN sqlite:///HOME/elsewhere/lab.db), from [storage].dsn in the config file\n"},
		{name: "the station comes before a warning about the config file", program: labProgram, cwd: "work",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft-lab/server/oc.toml", "[server]\nhost = \"0.0.0.0\"\nnamespace = \"lab\"\nport = 7756\n")
			}, wantPort: 7756,
			want: labStationLine +
				"[ocserverd] WARN: [server].host is retired and ignored — the server always binds 127.0.0.1 (expose via a tunnel); remove the key from HOME/.officraft-lab/server/oc.toml\n" +
				labConfigLine + labDatabaseLine},
		{name: "second station without its config file", program: labProgram, cwd: "work",
			setup:    func(t *testing.T, h stationsHome) { remove(t, h, ".officraft-lab/server/oc.toml") },
			wantPort: 7755, wantPortUnknown: true, want: labMissing("HOME/.officraft-lab/server/oc.toml, from the station folder this program is in")},
		{name: "second station, whose service names its missing config file", command: "serve", program: labProgram, cwd: ".officraft-lab",
			setup:    func(t *testing.T, h stationsHome) { remove(t, h, ".officraft-lab/server/oc.toml") },
			env:      map[string]string{envConfigPath: "~/.officraft-lab/server/oc.toml"},
			wantPort: 7755, wantPortUnknown: true, want: labMissing("HOME/.officraft-lab/server/oc.toml, from $OC_CONFIG")},
		{name: "second station, whose server folder is gone too", program: labProgram, cwd: ".officraft-lab",
			setup:    func(t *testing.T, h stationsHome) { remove(t, h, ".officraft-lab/server") },
			env:      map[string]string{envConfigPath: "~/.officraft-lab/server/oc.toml"},
			wantPort: 7755, wantPortUnknown: true, want: labMissing("HOME/.officraft-lab/server/oc.toml, from $OC_CONFIG")},
		{name: "second station, whose missing config file is named through a symlinked station folder", program: "disk/bin/ocserverd", cwd: "work",
			setup: func(t *testing.T, h stationsHome) {
				remove(t, h, ".officraft-lab/server/oc.toml")
				moveBehindSymlink(t, h, ".officraft-lab", "disk")
			},
			env:      map[string]string{envConfigPath: "~/disk/server/oc.toml"},
			wantPort: 7755, wantPortUnknown: true, want: labMissing("HOME/disk/server/oc.toml, from $OC_CONFIG")},
		{name: "second station, given a mistyped path", command: "serve", program: labProgram, cwd: ".officraft-lab",
			env: map[string]string{envConfigPath: "~/.officraft-lab/server/oc.tml"}, wantRC: 1,
			want: labForeignConfigOutput("HOME/.officraft-lab/server/oc.tml, which does not exist")},
		{name: "second station, given a file that only has a port", program: labProgram, cwd: ".officraft-lab",
			env: map[string]string{envConfigPath: "~/work/oc.toml"}, wantRC: 1, want: labForeignConfigOutput("HOME/work/oc.toml")},
		{name: "second station, given a database", program: labProgram, cwd: ".officraft-lab",
			env: map[string]string{envDatabaseURL: "sqlite:///HOME/.officraft/server/data/officraft.db"}, wantRC: 1,
			want: "[ocserverd] FATAL: CMD: $OC_DATABASE_URL is set, but the station \"lab\" only uses the database its own config file names; unset OC_DATABASE_URL, or set [storage].dsn in HOME/.officraft-lab/server/oc.toml. Nothing was changed.\n"},
		{name: "second station, whose config file names the main station's database", program: labProgram, cwd: ".officraft-lab",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft-lab/server/oc.toml", "[storage]\ndsn = \"sqlite:///"+h.path(".officraft/server/data/officraft.db")+"\"\n")
			}, wantRC: 1,
			want: labForeignDatabaseOutput(".officraft/server/data/officraft.db", fromLabConfig)},

		{name: "second station, given the database the main station keeps elsewhere", program: labProgram, cwd: "work",
			setup: func(t *testing.T, h stationsHome) {
				for _, config := range []string{".officraft/oc.toml", ".officraft-lab/server/oc.toml"} {
					h.write(t, config, "[storage]\ndsn = \"sqlite:///"+h.path("elsewhere/main.db")+"\"\n")
				}
			}, wantRC: 1,
			want: labForeignDatabaseOutput("elsewhere/main.db", fromLabConfig)},

		{name: "second station, whose config file names a relative path, run in its own folder", command: "serve", program: labProgram, cwd: ".officraft-lab",
			setup: labNamesARelativePath, wantPort: 7756,
			want: labStationLine + labConfigLine + "[ocserverd] CMD: database    = HOME/.officraft-lab/data/oc.db (DSN sqlite:///data/oc.db), from [storage].dsn in the config file\n"},
		{name: "second station, whose config file names a relative path, run in the main station's folder", program: labProgram, cwd: ".officraft",
			setup: labNamesARelativePath, wantRC: 1, want: labForeignDatabaseOutput(".officraft/data/oc.db", fromLabConfig)},
		{name: "main station, whose oc.toml names a relative path, run in a second station's folder", program: mainProgram, cwd: ".officraft-lab/bin",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft/oc.toml", "[storage]\ndsn = \"sqlite:///data/oc.db\"\n")
			}, wantRC: 1, want: mainForeignDatabaseOutput("HOME/.officraft-lab/bin/data/oc.db", fromMainConfig, "HOME/.officraft-lab")},

		// Backup copies and symlinked data folders.
		{name: "second station with its database elsewhere, next to a copy of its folder", command: "serve", program: labProgram, cwd: "work",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft-lab-bak/bin/ocserverd", "")
				for _, config := range []string{".officraft-lab/server/oc.toml", ".officraft-lab-bak/server/oc.toml"} {
					h.write(t, config, "[server]\nnamespace = \"lab\"\nport = 7756\n[storage]\ndsn = \"sqlite:///"+h.path("elsewhere/lab.db")+"\"\n")
				}
			}, wantPort: 7756,
			want: labStationLine + labConfigLine + "[ocserverd] CMD: database    = HOME/elsewhere/lab.db (DSN sqlite:///HOME/elsewhere/lab.db), from [storage].dsn in the config file\n"},
		{name: "second station with its data folder on another disk, next to a copy of its folder", command: "serve", program: labProgram, cwd: "work",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft-lab-bak/bin/ocserverd", "")
				h.write(t, "disk/officraft.db", "")
				for _, folder := range []string{".officraft-lab", ".officraft-lab-bak"} {
					h.symlink(t, h.path("disk"), folder+"/server/data")
					h.write(t, folder+"/server/oc.toml", "[server]\nport = 7756\n[storage]\ndsn = \"sqlite:///"+h.path(".officraft-lab/server/data/officraft.db")+"\"\n")
				}
			}, wantPort: 7756,
			want: labStationLine + labConfigLine + "[ocserverd] CMD: database    = HOME/.officraft-lab/server/data/officraft.db (DSN sqlite:///HOME/.officraft-lab/server/data/officraft.db), from [storage].dsn in the config file\n"},
		{name: "main station with its data folder on another disk, next to a second one whose config file names its database", command: "serve", program: mainProgram, cwd: ".officraft",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, "disk/officraft.db", "")
				h.symlink(t, h.path("disk"), ".officraft/server/data")
				h.write(t, ".officraft-lab/server/oc.toml", "[storage]\ndsn = \"sqlite:///"+h.path(".officraft/server/data/officraft.db")+"\"\n")
			}, wantPort: 7755, want: mainOutput},
		{name: "main station with its server folder on another disk, next to a copy of its folder", command: "serve", program: mainProgram, cwd: ".officraft",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, "disk/data/officraft.db", "")
				h.write(t, ".officraft-bak/bin/ocserverd", "")
				for _, folder := range []string{".officraft", ".officraft-bak"} {
					h.symlink(t, h.path("disk"), folder+"/server")
				}
			}, wantPort: 7755, want: mainOutput},
		{name: "second station, given the main station's database in a data folder on another disk", program: labProgram, cwd: "work",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, "disk/officraft.db", "")
				h.symlink(t, h.path("disk"), ".officraft/server/data")
				h.write(t, ".officraft-lab/server/oc.toml", "[storage]\ndsn = \"sqlite:///"+h.path(".officraft/server/data/officraft.db")+"\"\n")
			}, wantRC: 1, want: labForeignDatabaseOutput(".officraft/server/data/officraft.db", fromLabConfig)},
		{name: "main station, whose service names its server/oc.toml with the database elsewhere, next to a copy of its folder", command: "serve", program: mainProgram, cwd: ".officraft",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft-bak/bin/ocserverd", "")
				for _, config := range []string{".officraft/server/oc.toml", ".officraft-bak/server/oc.toml"} {
					h.write(t, config, "[storage]\ndsn = \"sqlite:///"+h.path("elsewhere/main.db")+"\"\n")
				}
			},
			env: map[string]string{envConfigPath: "~/.officraft/server/oc.toml"}, wantPort: 7755,
			want: mainStationLine + "[ocserverd] CMD: config file = HOME/.officraft/server/oc.toml (from $OC_CONFIG)\n" +
				"[ocserverd] CMD: database    = HOME/elsewhere/main.db (DSN sqlite:///HOME/elsewhere/main.db), from [storage].dsn in the config file\n"},
		{name: "main station with its data folder on another disk, which a second station's config file names", command: "serve", program: mainProgram, cwd: ".officraft",
			setup: labNamesTheMainDisk, wantPort: 7755, want: mainOutput},
		{name: "second station, whose config file names the disk the main station's data folder is on", program: labProgram, cwd: "work",
			setup: labNamesTheMainDisk, wantRC: 1, want: labForeignDatabaseOutput("disk/officraft.db", fromLabConfig)},
		{name: "main station, given the database on the disk a second station's data folder is on", program: mainProgram, cwd: ".officraft",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, "disk/officraft.db", "")
				h.symlink(t, h.path("disk"), ".officraft-lab/server/data")
			},
			env: map[string]string{envDatabaseURL: "sqlite:///HOME/disk/officraft.db"}, wantRC: 1,
			want: mainForeignDatabaseOutput("HOME/disk/officraft.db", fromDatabaseURL, "HOME/.officraft-lab")},
		{name: "main station, whose own oc.toml names the disk a second station's data folder is on", program: mainProgram, cwd: ".officraft",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, "disk/officraft.db", "")
				h.symlink(t, h.path("disk"), ".officraft-lab/server/data")
				h.write(t, ".officraft/oc.toml", "[storage]\ndsn = \"sqlite:///"+h.path("disk/officraft.db")+"\"\n")
			}, wantRC: 1, want: mainForeignDatabaseOutput("HOME/disk/officraft.db", fromMainConfig, "HOME/.officraft-lab")},
		{name: "second station, whose data folder is a symlink to the main station's", program: labProgram, cwd: "work",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft/server/data/officraft.db", "")
				h.symlink(t, h.path(".officraft/server/data"), ".officraft-lab/server/data")
			}, wantRC: 1, want: labForeignDatabaseOutput(".officraft-lab/server/data/officraft.db", fromStationFolder)},
		{name: "main station with its data folder on another disk, next to a copy of its folder", command: "serve", program: mainProgram, cwd: ".officraft",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, "disk/officraft.db", "")
				h.write(t, ".officraft-bak/bin/ocserverd", "")
				for _, folder := range []string{".officraft", ".officraft-bak"} {
					h.symlink(t, h.path("disk"), folder+"/server/data")
				}
			}, wantPort: 7755, want: mainOutput},
		{name: "main station, whose service names a file outside its folder with the database a second station keeps elsewhere", command: "serve", program: mainProgram, cwd: ".officraft",
			setup: func(t *testing.T, h stationsHome) {
				elsewhere(t, h)
				h.write(t, ".officraft-lab/server/oc.toml", "[server]\nnamespace = \"lab\"\n[storage]\ndsn = \"sqlite:///"+h.path("elsewhere/main.db")+"\"\n")
			},
			env: map[string]string{envConfigPath: "~/elsewhere/main.toml"}, wantRC: 1,
			want: mainForeignDatabaseOutput("HOME/elsewhere/main.db", "[storage].dsn in HOME/elsewhere/main.toml", "HOME/.officraft-lab")},
		{name: "a copy of a second station's folder", program: ".officraft-lab-bak/bin/ocserverd", cwd: "work",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft-lab-bak/bin/ocserverd", "")
				h.write(t, ".officraft-lab-bak/server/oc.toml", "[server]\nnamespace = \"lab\"\nport = 7756\n")
			}, wantRC: 1,
			want: "[ocserverd] FATAL: CMD: HOME/.officraft-lab-bak/server/oc.toml belongs to the station \"lab\", but this program is the station \"lab-bak\"'s (HOME/.officraft-lab-bak); to act on \"lab\", run the program in its folder. Nothing was changed.\n"},
		{name: "main station, whose own oc.toml names a database in a second station's folder", program: mainProgram, cwd: ".officraft",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft/oc.toml", "[storage]\ndsn = \"sqlite:///"+h.path(".officraft-lab/server/data/officraft.db")+"\"\n")
			}, wantRC: 1, want: mainForeignDatabaseOutput("HOME/.officraft-lab/server/data/officraft.db", fromMainConfig, "HOME/.officraft-lab")},
		{name: "second station, whose database file is a symlink to the one the main station keeps elsewhere", program: labProgram, cwd: "work",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, "elsewhere/main.db", "")
				h.write(t, ".officraft/oc.toml", "[storage]\ndsn = \"sqlite:///"+h.path("elsewhere/main.db")+"\"\n")
				h.symlink(t, h.path("elsewhere/main.db"), ".officraft-lab/server/data/officraft.db")
			}, wantRC: 1, want: labForeignDatabaseOutput(".officraft-lab/server/data/officraft.db", fromStationFolder)},

		// The main station, installed from a release.
		{name: "main station, next to a second one whose config file names its database", command: "serve", program: mainProgram, cwd: ".officraft",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft-lab/server/oc.toml", "[storage]\ndsn = \"sqlite:///"+h.path(".officraft/server/data/officraft.db")+"\"\n")
			}, wantPort: 7755, want: mainOutput},
		{name: "main station, whose own oc.toml and a second station's name the same database elsewhere", program: mainProgram, cwd: ".officraft",
			setup: func(t *testing.T, h stationsHome) {
				for _, config := range []string{".officraft/oc.toml", ".officraft-lab/server/oc.toml"} {
					h.write(t, config, "[storage]\ndsn = \"sqlite:///"+h.path("elsewhere/main.db")+"\"\n")
				}
			}, wantPort: 7755,
			want: mainStationLine + "[ocserverd] CMD: config file = HOME/.officraft/oc.toml (from the station folder this program is in)\n" +
				"[ocserverd] CMD: database    = HOME/elsewhere/main.db (DSN sqlite:///HOME/elsewhere/main.db), from [storage].dsn in the config file\n"},
		{name: "main station, given the database of a station installed from source", program: mainProgram, cwd: ".officraft",
			setup: func(t *testing.T, h stationsHome) { h.write(t, ".officraft-src/server/repo/.deploy/ocserverd", "") },
			env:   map[string]string{envDatabaseURL: "sqlite:///HOME/.officraft-src/server/data/officraft.db"}, wantRC: 1,
			want: mainForeignDatabaseOutput("HOME/.officraft-src/server/data/officraft.db", fromDatabaseURL, "HOME/.officraft-src")},
		{name: "main station, given a hard link to the database another station keeps elsewhere", program: mainProgram, cwd: ".officraft",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, "elsewhere/lab.db", "")
				if err := os.Link(h.path("elsewhere/lab.db"), h.path("elsewhere/link.db")); err != nil {
					t.Fatal(err)
				}
				h.write(t, ".officraft-lab/server/oc.toml", "[storage]\ndsn = \"sqlite:///"+h.path("elsewhere/lab.db")+"\"\n")
			},
			env: map[string]string{envDatabaseURL: "sqlite:///HOME/elsewhere/link.db"}, wantRC: 1,
			want: mainForeignDatabaseOutput("HOME/elsewhere/link.db", fromDatabaseURL, "HOME/.officraft-lab")},
		{name: "main station, run in its folder as its service is", command: "serve", program: mainProgram, cwd: ".officraft", wantPort: 7755, want: mainOutput},
		{name: "main station, with an oc.toml in its folder", command: "serve", program: mainProgram, cwd: ".officraft",
			setup:    func(t *testing.T, h stationsHome) { h.write(t, ".officraft/oc.toml", "[server]\nport = 7802\n") },
			wantPort: 7802,
			want:     mainStationLine + "[ocserverd] CMD: config file = HOME/.officraft/oc.toml (from the station folder this program is in)\n" + mainDatabaseLine},
		{name: "main station's command, run in a folder with an oc.toml", program: mainProgram, cwd: "work", wantPort: 7755,
			want: mainStationLine + mainNoConfigLine +
				"[ocserverd] CMD: HOME/work/oc.toml is not read: a station does not depend on the folder a command is run in. To use that file, set OC_CONFIG=HOME/work/oc.toml\n" + mainDatabaseLine},
		{name: "main station, started in a folder with an oc.toml", command: "serve", program: mainProgram, cwd: "work", wantRC: 1,
			want: "[ocserverd] FATAL: CMD: HOME/work/oc.toml is not read, because a station does not depend on the folder it is started in. " +
				"To start with it: OC_CONFIG='HOME/work/oc.toml' 'HOME/.officraft/bin/ocserverd' serve. To start without it, run serve in another folder. Nothing was changed.\n"},
		{name: "main station, whose service names a file that puts the database elsewhere", command: "serve", program: mainProgram, cwd: ".officraft",
			setup: elsewhere, env: map[string]string{envConfigPath: "~/elsewhere/main.toml"}, wantPort: 7801, want: elsewhereOutput},
		{name: "main station, given a database, which wins over the config file", program: mainProgram, cwd: ".officraft",
			setup: elsewhere, env: map[string]string{envConfigPath: "~/elsewhere/main.toml", envDatabaseURL: "sqlite:///HOME/elsewhere/other.db"}, wantPort: 7801,
			want: mainStationLine + "[ocserverd] CMD: config file = HOME/elsewhere/main.toml (from $OC_CONFIG)\n" +
				"[ocserverd] CMD: database    = HOME/elsewhere/other.db (DSN sqlite:///HOME/elsewhere/other.db), from $OC_DATABASE_URL\n"},
		{name: "main station, with an oc.toml left by a source install", program: mainProgram, cwd: ".officraft",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft/server/oc.toml", "[server]\nport = 8770\n[storage]\ndsn = \"sqlite:////elsewhere/old.db\"\n")
			}, wantPort: 7755,
			want: mainStationLine + mainNoConfigLine +
				"[ocserverd] CMD: HOME/.officraft/server/oc.toml is there but is not read: a main station installed from a release uses only $OC_CONFIG or HOME/.officraft/oc.toml. " +
				"To use that file, set OC_CONFIG=HOME/.officraft/server/oc.toml\n" + mainDatabaseLine},
		{name: "main station's command, given a missing file", program: mainProgram, cwd: ".officraft",
			setup: func(t *testing.T, h stationsHome) { h.write(t, ".officraft/server/data/officraft.db", "") },
			env:   map[string]string{envConfigPath: "~/gone.toml"}, wantRC: 1, want: missingConfigOutput("HOME/gone.toml")},
		{name: "main station, whose service names a missing file, with a database", command: "serve", program: mainProgram, cwd: ".officraft",
			setup:    func(t *testing.T, h stationsHome) { h.write(t, ".officraft/server/data/officraft.db", "") },
			env:      map[string]string{envConfigPath: "~/gone.toml"},
			wantPort: 7755, wantPortUnknown: true,
			want: mainStationLine + "[ocserverd] CMD: config file = none (looked at HOME/gone.toml, from $OC_CONFIG)\n" + portUnknownLine + mainDatabaseLine},
		{name: "main station, whose service names a missing file, without a database", command: "serve", program: mainProgram, cwd: ".officraft",
			env: map[string]string{envConfigPath: "~/gone.toml"}, wantRC: 1, want: missingConfigOutput("HOME/gone.toml")},
		{name: "main station, whose service names the missing oc.toml of its folder", command: "serve", program: mainProgram, cwd: ".officraft",
			env: map[string]string{envConfigPath: "~/.officraft/oc.toml"}, wantPort: 7755, wantPortUnknown: true,
			want: mainStationLine + "[ocserverd] CMD: config file = none (looked at HOME/.officraft/oc.toml, from $OC_CONFIG)\n" + portUnknownLine + mainDatabaseLine},
		{name: "main station, given another station's config file", program: mainProgram, cwd: ".officraft",
			env: map[string]string{envConfigPath: "~/.officraft-lab/server/oc.toml"}, wantRC: 1,
			want: "[ocserverd] FATAL: CMD: HOME/.officraft-lab/server/oc.toml belongs to the station \"lab\", but this program is the station \"main\"'s (HOME/.officraft); to act on \"lab\", run the program in its folder. Nothing was changed.\n"},
		{name: "main station, given another station's database", program: mainProgram, cwd: ".officraft",
			env: map[string]string{envDatabaseURL: "sqlite:///HOME/.officraft-lab/server/data/officraft.db"}, wantRC: 1,
			want: mainForeignDatabaseOutput("HOME/.officraft-lab/server/data/officraft.db", fromDatabaseURL, "HOME/.officraft-lab")},
		{name: "main station, given an extra database in another station's folder", program: mainProgram, cwd: ".officraft",
			env: map[string]string{envDatabaseURL: "sqlite:///HOME/.officraft-lab/server/data/restored.db"}, wantRC: 1,
			want: mainForeignDatabaseOutput("HOME/.officraft-lab/server/data/restored.db", fromDatabaseURL, "HOME/.officraft-lab")},
		{name: "main station, given another station's database through a symlink to the file", program: mainProgram, cwd: ".officraft",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft-lab/server/data/officraft.db", "")
				h.symlink(t, h.path(".officraft-lab/server/data/officraft.db"), "links/lab.db")
			},
			env: map[string]string{envDatabaseURL: "sqlite:///HOME/links/lab.db"}, wantRC: 1,
			want: mainForeignDatabaseOutput("HOME/links/lab.db", fromDatabaseURL, "HOME/.officraft-lab")},
		{name: "main station, given the database another station keeps elsewhere", program: mainProgram, cwd: ".officraft",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft-lab/server/oc.toml", "[storage]\ndsn = \"sqlite:///"+h.path("elsewhere/lab.db")+"\"\n")
			},
			env: map[string]string{envDatabaseURL: "sqlite:///HOME/elsewhere/lab.db"}, wantRC: 1,
			want: mainForeignDatabaseOutput("HOME/elsewhere/lab.db", fromDatabaseURL, "HOME/.officraft-lab")},
		{name: "main station, with its data in a folder that only has a station's name", program: mainProgram, cwd: ".officraft",
			env: map[string]string{envDatabaseURL: "sqlite:///HOME/.officraft-data/server/officraft.db"}, wantPort: 7755,
			setup: func(t *testing.T, h stationsHome) { h.write(t, ".officraft-data/server/officraft.db", "") },
			want: mainStationLine + mainNoConfigLine +
				"[ocserverd] CMD: database    = HOME/.officraft-data/server/officraft.db (DSN sqlite:///HOME/.officraft-data/server/officraft.db), from $OC_DATABASE_URL\n"},
		{name: "second station, with its data in a member's folder of the main station", program: labProgram, cwd: "work",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft-lab/server/oc.toml", "[server]\nport = 7756\n[storage]\ndsn = \"sqlite:///"+h.path(".officraft/agents/m-1/trial.db")+"\"\n")
			}, wantPort: 7756,
			want: labStationLine + labConfigLine +
				"[ocserverd] CMD: database    = HOME/.officraft/agents/m-1/trial.db (DSN sqlite:///HOME/.officraft/agents/m-1/trial.db), from [storage].dsn in the config file\n"},

		// The main station, installed from source.
		{name: "source station, started by its service", command: "serve", program: sourceProgram, cwd: ".officraft/server/repo",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft/server/oc.toml", "[server]\nport = 8770\n")
				h.write(t, ".officraft/server/repo/oc.toml", "[server]\nport = 9999\n")
			}, wantPort: 8770,
			want: mainStationLine + "[ocserverd] CMD: config file = HOME/.officraft/server/oc.toml (from the station folder this program is in)\n" + mainDatabaseLine},
		{name: "source station, whose service names its missing config file", command: "serve", program: sourceProgram, cwd: ".officraft/server/repo",
			setup: func(t *testing.T, h stationsHome) { h.write(t, sourceProgram, "") },
			env:   map[string]string{envConfigPath: "~/.officraft/server/oc.toml"}, wantPort: 7755, wantPortUnknown: true,
			want: mainStationLine + "[ocserverd] CMD: config file = none (looked at HOME/.officraft/server/oc.toml, from $OC_CONFIG)\n" + portUnknownLine + mainDatabaseLine},

		// HOME and the program's folder.
		{name: "main station without HOME, given another station's database", program: mainProgram, cwd: ".officraft", noHome: true,
			env: map[string]string{envDatabaseURL: "sqlite:///HOME/.officraft-lab/server/data/officraft.db"}, wantRC: 1,
			want: mainForeignDatabaseOutput("HOME/.officraft-lab/server/data/officraft.db", fromDatabaseURL, "HOME/.officraft-lab")},
		{name: "a home folder that cannot be listed", program: labProgram, cwd: "work",
			setup: func(t *testing.T, h stationsHome) {
				if err := os.Chmod(h.dir, 0o311); err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { os.Chmod(h.dir, 0o755) })
			}, wantPort: 7756, want: labOutput},
		{name: "HOME is another folder", program: labProgram, cwd: "work", home: "work", wantRC: 1,
			want: "[ocserverd] FATAL: CMD: this program belongs to the station in HOME/.officraft-lab, but HOME is HOME/work; run it with HOME=HOME. Nothing was changed.\n"},
		{name: "HOME is a symlink to the home folder", program: mainProgram, cwd: ".officraft", home: "links/home",
			setup: func(t *testing.T, h stationsHome) { h.symlink(t, h.dir, "links/home") }, wantPort: 7755,
			want: strings.ReplaceAll(mainOutput, "HOME/", "HOME/links/home/")},
		{name: "a service without HOME, whose station folder is a symlink", command: "serve", program: "disk/bin/ocserverd", cwd: "work", noHome: true,
			setup:    func(t *testing.T, h stationsHome) { moveBehindSymlink(t, h, ".officraft-lab", "disk") },
			wantPort: 7756, want: labOutput},
		{name: "a service without HOME", command: "serve", program: labProgram, cwd: ".officraft-lab", noHome: true,
			env: map[string]string{envConfigPath: "HOME/.officraft-lab/server/oc.toml"}, wantPort: 7756,
			want: labStationLine + "[ocserverd] CMD: config file = HOME/.officraft-lab/server/oc.toml (from $OC_CONFIG)\n" + labDatabaseLine},

		// A program outside every station folder.
		{name: "outside program, given nothing", command: "serve", program: outsideProgram, cwd: ".officraft", wantRC: 1, want: noDatabaseOutput},
		{name: "outside program, in a folder whose oc.toml only has a port", program: outsideProgram, cwd: "work", wantRC: 1, want: noDatabaseOutput},
		{name: "outside program, given a missing file", program: outsideProgram, cwd: "work",
			env: map[string]string{envConfigPath: "~/gone.toml", envDatabaseURL: "sqlite:///HOME/x.db"}, wantRC: 1, want: missingConfigOutput("HOME/gone.toml")},
		{name: "outside program, given a database", program: outsideProgram, cwd: ".officraft",
			env: map[string]string{envDatabaseURL: "sqlite:///HOME/x.db"}, wantPort: 7755,
			want: noStationLine + "[ocserverd] CMD: config file = none (looked at HOME/.officraft/oc.toml, from the default filename, resolved against the current directory)\n" +
				"[ocserverd] CMD: database    = HOME/x.db (DSN sqlite:///HOME/x.db), from $OC_DATABASE_URL\n"},
		{name: "outside program, given a station's config file", program: outsideProgram, cwd: "work",
			env: map[string]string{envConfigPath: "~/.officraft-lab/server/oc.toml"}, wantPort: 7756,
			want: labStationLine + "[ocserverd] CMD: config file = HOME/.officraft-lab/server/oc.toml (from $OC_CONFIG)\n" +
				"[ocserverd] CMD: database    = HOME/.officraft-lab/server/data/officraft.db (DSN sqlite:///HOME/.officraft-lab/server/data/officraft.db), from the folder of the station \"lab\", which the config file names\n"},
		{name: "a program built in a member's checkout", program: ".officraft/agents/m-1/work/repo/bin/ocserverd", cwd: ".officraft/agents/m-1/work/repo",
			setup: func(t *testing.T, h stationsHome) {
				h.write(t, ".officraft/agents/m-1/work/repo/oc.toml", "[server]\nport = 8791\nnamespace = \"dev\"\n[storage]\ndsn = \"sqlite:///var/e2e.db\"\n")
			}, wantPort: 8791,
			want: "[ocserverd] CMD: station     = dev (named by the config file; its database is outside the station's own folder)\n" +
				"[ocserverd] CMD: config file = oc.toml (from the default filename, resolved against the current directory)\n" +
				"[ocserverd] CMD: database    = HOME/.officraft/agents/m-1/work/repo/var/e2e.db (DSN sqlite:///var/e2e.db), from [storage].dsn in the config file\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := newStationsHome(t)
			if tc.setup != nil {
				tc.setup(t, h)
			}
			if tc.home != "" {
				t.Setenv("HOME", h.path(tc.home))
			}
			if tc.noHome {
				t.Setenv("HOME", "")
			}
			command := tc.command
			if command == "" {
				command = "set-password"
			}
			env := map[string]string{}
			for k, v := range tc.env {
				env[k] = strings.ReplaceAll(v, "HOME/", h.dir+"/")
			}
			programBefore, homeBefore := programPath, accountHome
			programPath = func() (string, error) { return h.path(tc.program), nil }
			accountHome = func() string { return h.dir }
			defer func() { programPath, accountHome = programBefore, homeBefore }()
			t.Chdir(h.path(tc.cwd))

			var out strings.Builder
			cfg, _, rc := announceResolution(command, envOf(env), &out)

			got := strings.ReplaceAll(out.String(), h.dir, "HOME")
			want := strings.ReplaceAll(tc.want, "CMD", command)
			if rc != tc.wantRC || got != want {
				t.Fatalf("want rc %d and\n%s\ngot rc %d and\n%s", tc.wantRC, want, rc, got)
			}
			if rc == 0 && (cfg.Server.Port != tc.wantPort || cfg.Server.PortUnknown != tc.wantPortUnknown) {
				t.Fatalf("want port %d (unknown: %v), got %d (unknown: %v)", tc.wantPort, tc.wantPortUnknown, cfg.Server.Port, cfg.Server.PortUnknown)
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

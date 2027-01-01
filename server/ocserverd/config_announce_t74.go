package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"shared"
)

// Every command says which station, config file and database it resolved, and
// where each answer came from, before it opens anything.
//
// Owner ruling: an installed station without a config file always starts (a
// normal install has none, and the rescue commands would be blocked).

type configChoice struct {
	path   string
	exists bool
	from   string
	// unread is an ./oc.toml that the station does not read.
	unread string
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func absolutePath(path string) string {
	if abs, err := filepath.Abs(path); err == nil {
		return abs
	}
	return path
}

func chooseConfig(command string, env func(string) string, st *installedStation) (configChoice, error) {
	named := expandHome(env(envConfigPath))
	if st == nil {
		c := configChoice{path: "oc.toml", from: "the default filename, resolved against the current directory"}
		if named != "" {
			c = configChoice{path: named, from: "$" + envConfigPath}
		}
		c.exists = fileExists(c.path)
		if named != "" && !c.exists {
			return c, missingConfigError(named)
		}
		return c, nil
	}
	if st.namespace != "" {
		if env(envDatabaseURL) != "" {
			return configChoice{}, fmt.Errorf("$%s is set, but the station %q only uses the database its own config file names; unset %s, or set [storage].dsn in %s",
				envDatabaseURL, st.namespace, envDatabaseURL, st.configPath())
		}
		if named != "" && !st.isConfigPath(named) {
			state := ""
			if !fileExists(named) {
				state = ", which does not exist"
			}
			return configChoice{}, fmt.Errorf("$%s names %s%s, but the station %q only uses its own config file %s; unset %s",
				envConfigPath, absolutePath(named), state, st.namespace, st.configPath(), envConfigPath)
		}
	}
	if named != "" {
		return configChoice{path: named, exists: fileExists(named), from: "$" + envConfigPath}, nil
	}
	c := configChoice{path: st.configPath(), exists: fileExists(st.configPath()), from: "the station folder this program is in"}
	if st.namespace == "" && !st.fromSource && fileExists("oc.toml") && !shared.SameFile("oc.toml", c.path) {
		c.unread = absolutePath("oc.toml")
		if command == "serve" {
			return c, fmt.Errorf("%s is not read, because a station does not depend on the folder it is started in. To start with it: %s='%s' '%s' serve. To start without it, run serve in another folder",
				c.unread, envConfigPath, c.unread, filepath.Join(st.root, "bin", "ocserverd"))
		}
	}
	return c, nil
}

func missingConfigError(path string) error {
	return fmt.Errorf("$%s names %s, which does not exist; correct the path, put the file back, or unset %s", envConfigPath, absolutePath(path), envConfigPath)
}

// resolveStart decides the station, the config file and the database of one
// command. PortUnknown is set when serve goes on without the file that names
// its port.
func resolveStart(command string, env func(string) string, st *installedStation) (choice configChoice, cfg Config, warnings []string, dsn string, err error) {
	if choice, err = chooseConfig(command, env, st); err != nil {
		return
	}
	if cfg, warnings, err = loadConfig(choice.path); err != nil {
		return
	}
	if st != nil {
		if cfg.Server.Namespace != "" && cfg.Server.Namespace != st.namespace {
			err = fmt.Errorf("%s belongs to the station %q, but this program is the station %q's (%s); to act on %q, run the program in its folder",
				absolutePath(choice.path), cfg.Server.Namespace, st.displayName(), st.root, cfg.Server.Namespace)
			return
		}
		cfg.Server.Namespace = st.namespace
	}
	dsn = resolveDSN(env, cfg, st)
	if dsn == "" {
		err = errors.New("nothing says which database to use, and this program is in " + programFolder() + ", which is not a station's folder. " +
			"Run the program of the station you mean, for example ~/.officraft/bin/ocserverd, " +
			"or set " + envDatabaseURL + "=sqlite:////absolute/path/officraft.db (the main station's is ~/.officraft/server/data/officraft.db)")
		return
	}
	database, isFile := sqliteFilePath(dsn)
	if st == nil {
		return
	}
	if isFile {
		if owner := st.stationOwning(database, choice.path); owner != "" {
			err = fmt.Errorf("the database %s, from %s, belongs to the station in %s, but this program is the station %q's (%s); to act on that station, run the program in its folder",
				absolutePath(database), dsnSource(env, cfg, st, absolutePath(choice.path)), owner, st.displayName(), st.root)
			return
		}
	}
	if choice.exists {
		return
	}
	if st.isConfigPath(choice.path) {
		cfg.Server.PortUnknown = st.namespace != "" || st.fromSource || env(envConfigPath) != ""
		return
	}
	// The main station's service may have run for long without the file it
	// names. It goes on only with a database that is there: a new empty one
	// would look like lost data.
	if command != "serve" || !isFile || !fileExists(database) {
		err = missingConfigError(choice.path)
		return
	}
	cfg.Server.PortUnknown = true
	return
}

// Branch for branch the same as resolveDSN; edit both in the same commit.
func dsnSource(env func(string) string, cfg Config, st *installedStation, configFile string) string {
	switch {
	case env(envDatabaseURL) != "":
		return "$" + envDatabaseURL
	case cfg.StorageDSN != "":
		return "[storage].dsn in " + configFile
	case st != nil:
		return "the station folder this program is in"
	}
	return fmt.Sprintf("the folder of the station %q, which the config file names", cfg.Server.Namespace)
}

// Announces the FILE, not just the DSN: `sqlite:///data/oc.db` (relative) and
// `sqlite:////data/oc.db` (absolute) differ by one character, and the same
// relative DSN run from two directories acts on two different databases.
func announcedTarget(dsn string) string {
	path, ok := sqliteFilePath(dsn)
	if !ok {
		return fmt.Sprintf("%s (not a sqlite DSN — no local file)", dsn)
	}
	return fmt.Sprintf("%s (DSN %s)", absolutePath(path), dsn)
}

// announcedStation goes by the database for a program outside a station: the
// database is what a command changes.
func announcedStation(dsn string, cfg Config, st *installedStation) string {
	if st != nil {
		return fmt.Sprintf("%s (%s)", st.displayName(), st.root)
	}
	path, ok := sqliteFilePath(dsn)
	if home, err := os.UserHomeDir(); ok && err == nil && home != "" {
		abs := absolutePath(path)
		root := filepath.Dir(filepath.Dir(filepath.Dir(abs)))
		ns, isStation := shared.NamespaceOfFolderName(filepath.Base(root))
		if isStation && filepath.Dir(root) == filepath.Clean(home) && abs == filepath.Join(root, "server", "data", "officraft.db") {
			return fmt.Sprintf("%s (%s)", (&installedStation{namespace: ns}).displayName(), root)
		}
	}
	if cfg.Server.Namespace != "" {
		return cfg.Server.Namespace + " (named by the config file; its database is outside the station's own folder)"
	}
	return "not a station folder of this account — see the database below"
}

// Bundles the resolution with its announcement so a caller cannot resolve a DSN
// without announcing it (TestEveryDSNResolutionIsAnnounced).
func announceResolution(name string, env func(string) string, out io.Writer) (cfg Config, dsn string, rc int) {
	st, err := programStation()
	var choice configChoice
	var warnings []string
	if err == nil {
		choice, cfg, warnings, dsn, err = resolveStart(name, env, st)
	}
	if err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: %s: %v. Nothing was changed.\n", name, err)
		return cfg, "", 1
	}
	fmt.Fprintf(out, "[ocserverd] %s: station     = %s\n", name, announcedStation(dsn, cfg, st))
	for _, w := range warnings {
		fmt.Fprintf(out, "[ocserverd] WARN: %s\n", w)
	}
	if choice.exists {
		fmt.Fprintf(out, "[ocserverd] %s: config file = %s (from %s)\n", name, choice.path, choice.from)
	} else {
		// Deliberately not "ERROR"/"WARN": on a normal install this is the expected
		// state, and crying wolf teaches people to ignore this very line.
		fmt.Fprintf(out, "[ocserverd] %s: config file = none (looked at %s, from %s)\n", name, absolutePath(choice.path), choice.from)
	}
	if cfg.Server.PortUnknown {
		fmt.Fprintf(out, "[ocserverd] %s: the config file is missing: serve uses the port this station last used, or %d if none is stored. Put the file back to choose the port.\n", name, defaultPort)
	}
	if choice.unread != "" {
		fmt.Fprintf(out, "[ocserverd] %s: %s is not read: a station does not depend on the folder a command is run in. To use that file, set %s=%s\n", name, choice.unread, envConfigPath, choice.unread)
	}
	if st != nil && env(envConfigPath) == "" && st.configPath() != st.serverConfigPath() && fileExists(st.serverConfigPath()) {
		fmt.Fprintf(out, "[ocserverd] %s: %s is there but is not read: a main station installed from a release uses only $%s or %s. To use that file, set %s=%s\n",
			name, st.serverConfigPath(), envConfigPath, st.configPath(), envConfigPath, st.serverConfigPath())
	}
	fmt.Fprintf(out, "[ocserverd] %s: database    = %s, from %s\n", name, announcedTarget(dsn), dsnSource(env, cfg, st, "the config file"))
	return cfg, dsn, 0
}

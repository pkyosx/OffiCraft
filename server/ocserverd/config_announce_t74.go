package main

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
)

// Owner ruling rc-d961ee5e790c [0]: never refuse to start without a config file
// (a normal install has none, and the rescue commands `mfa-disable` / `backup`
// would be blocked) — instead SAY which config file and database were resolved,
// and where each answer came from. A no-op on behaviour by construction: it
// opens nothing, writes nothing and never changes an exit code.

type configChoice struct {
	path    string
	exists  bool
	from    string
	fromEnv bool
	station *installedStation
}

func configSource(env func(string) string) configChoice {
	c := configChoice{fromEnv: env(envConfigPath) != "", station: programStation()}
	c.path = configPath(env, c.station)
	switch {
	case c.fromEnv:
		c.from = "$" + envConfigPath
	case c.station.keepsItsConfig():
		c.from = "the station folder this program is in"
	default:
		c.from = "the default filename, resolved against the current directory"
	}
	if _, err := os.Stat(c.path); err == nil {
		c.exists = true
	}
	return c
}

// stationOwnFile: the path is the configuration file of the station this
// program is installed in, whether or not it is there.
func (c configChoice) stationOwnFile() bool {
	return c.station.ownsConfigPath(c.path)
}

// A main station keeps reading ./oc.toml, but one that names a namespace
// belongs to another station.
func (c configChoice) belongsToAnotherStation(cfg Config) bool {
	return !c.fromEnv && c.station != nil && !c.station.keepsItsConfig() && cfg.Server.Namespace != ""
}

// A second reading of config.go's resolveDSN, branch for branch INCLUDING the
// no-home fallback (which drops the namespace). If you edit resolveDSN's branch
// order, edit this one in the same commit.
func dsnSource(env func(string) string, cfg Config) string {
	if v := env(envDatabaseURL); v != "" {
		return "$" + envDatabaseURL
	}
	if cfg.StorageDSN != "" {
		return "[storage].dsn in the config file"
	}
	if home, err := os.UserHomeDir(); err != nil || home == "" {
		return "the no-home fallback — the namespace is IGNORED on this path"
	}
	if cfg.Server.Namespace != "" {
		return fmt.Sprintf("the built-in default for namespace %q", cfg.Server.Namespace)
	}
	return "the built-in default (no namespace)"
}

// Announces the FILE, not just the DSN: `sqlite:///data/oc.db` (relative) and
// `sqlite:////data/oc.db` (absolute) differ by one character, and the same
// relative DSN run from two directories acts on two different databases.
func announcedTarget(dsn string) string {
	path, ok := sqliteFilePath(dsn)
	if !ok {
		return fmt.Sprintf("%s (not a sqlite DSN — no local file)", dsn)
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		abs = path
	}
	return fmt.Sprintf("%s (DSN %s)", abs, dsn)
}

func howToPointAtAConfigFile(c configChoice) string {
	const tail = "Without one, nothing is read from oc.toml — $" + envDatabaseURL + " and the built-in defaults decide the rest."
	if c.stationOwnFile() {
		return fmt.Sprintf("this station's config file is missing: its name and database location are taken from its folder, and serve uses the port this station last used, or %d if none is stored. Put the file back, or set %s=/path/to/oc.toml; ./oc.toml is not consulted.", defaultPort, envConfigPath)
	}
	if c.fromEnv {
		return fmt.Sprintf("to point this run at a config file, set %s=/path/to/oc.toml; it is set now, but names a file that is not there, and while it is set ./oc.toml is not consulted. %s", envConfigPath, tail)
	}
	return fmt.Sprintf("to point this run at a config file, set %s=/path/to/oc.toml or run from a directory containing oc.toml. %s", envConfigPath, tail)
}

// announcedStation goes by the database, not by the program or the config
// file: the database is what a command changes.
func announcedStation(dsn string, cfg Config) string {
	path, ok := sqliteFilePath(dsn)
	if home, err := os.UserHomeDir(); ok && err == nil && home != "" {
		if abs, err := filepath.Abs(path); err == nil {
			root := filepath.Dir(filepath.Dir(filepath.Dir(abs)))
			ns, isStation := namespaceOfStationFolder(filepath.Base(root))
			if isStation && filepath.Dir(root) == filepath.Clean(home) && abs == filepath.Join(root, "server", "data", "officraft.db") {
				if ns == "" {
					ns = "main"
				}
				return fmt.Sprintf("%s (%s)", ns, root)
			}
		}
	}
	if cfg.Server.Namespace != "" {
		return cfg.Server.Namespace + " (named by the config file; its database is outside the station's own folder)"
	}
	return "not a station folder of this account — see the database below"
}

// Bundles loadConfig + resolveDSN + the announcement so a caller cannot resolve
// a DSN without announcing it (TestEveryDSNResolutionIsAnnounced).
func announceResolution(name string, env func(string) string, out io.Writer) (cfg Config, dsn string, rc int) {
	choice := configSource(env)
	cfg, warnings, err := loadConfig(choice.path)
	if err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: %v\n", err)
		return cfg, "", 1
	}
	ignoredNamespace := ""
	if choice.belongsToAnotherStation(cfg) {
		ignoredNamespace = cfg.Server.Namespace
		cfg, warnings, choice.exists = defaultConfig(), nil, false
	}
	if choice.stationOwnFile() && !choice.exists {
		cfg.Server.Namespace, cfg.Server.PortUnknown = choice.station.namespace, true
	}
	dsn = resolveDSN(env, cfg)

	fmt.Fprintf(out, "[ocserverd] %s: station     = %s\n", name, announcedStation(dsn, cfg))
	for _, w := range warnings {
		fmt.Fprintf(out, "[ocserverd] WARN: %s\n", w)
	}
	where := choice.path
	if abs, err := filepath.Abs(where); err == nil && !choice.exists {
		where = abs
	}
	switch {
	case choice.exists:
		fmt.Fprintf(out, "[ocserverd] %s: config file = %s (from %s)\n", name, where, choice.from)
	case ignoredNamespace != "":
		fmt.Fprintf(out, "[ocserverd] %s: config file = none (%s is not used: it belongs to station %q, and this program is the main station's. To act on that station, run the program in its folder or set %s=%s)\n",
			name, where, ignoredNamespace, envConfigPath, where)
	default:
		// Deliberately not "ERROR"/"WARN": on a normal install this is the expected
		// state, and crying wolf teaches people to ignore this very line.
		fmt.Fprintf(out, "[ocserverd] %s: config file = none (looked at %s, from %s)\n", name, where, choice.from)
		fmt.Fprintf(out, "[ocserverd] %s: %s\n", name, howToPointAtAConfigFile(choice))
	}
	if st := choice.station; !choice.fromEnv && st != nil && !st.keepsItsConfig() {
		if _, err := os.Stat(st.configPath()); err == nil {
			fmt.Fprintf(out, "[ocserverd] %s: %s is there but is not read: a main station installed from a release uses only $%s or ./oc.toml. To use that file, set %s=%s\n",
				name, st.configPath(), envConfigPath, envConfigPath, st.configPath())
		}
	}
	fmt.Fprintf(out, "[ocserverd] %s: database    = %s, from %s\n", name, announcedTarget(dsn), dsnSource(env, cfg))
	return cfg, dsn, 0
}

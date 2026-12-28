package main

import (
	"fmt"
	"io"
	"os"
	"os/user"
	"path/filepath"
	"shared"
	"strconv"
	"strings"
)

// programPath is a variable so a test can put the program in a station folder.
var programPath = os.Executable

// accountHome is the home folder the system has on record, for a program
// started without HOME. A variable for the same reason.
var accountHome = func() string {
	if account, err := user.Current(); err == nil {
		return account.HomeDir
	}
	return ""
}

// installedStation is the station whose folder a program was installed into.
type installedStation struct {
	root       string
	namespace  string
	fromSource bool
}

func (st *installedStation) displayName() string {
	if st.namespace == "" {
		return "main"
	}
	return st.namespace
}

// configPath is the file a station reads when $OC_CONFIG is not set. A
// release-installed main station has its service started in its folder, so the
// service reads the oc.toml there. ⚠️ Its server/oc.toml was left by an earlier
// source install and must stay unread: the running service never read it.
func (st *installedStation) configPath() string {
	if st.namespace == "" && !st.fromSource {
		return filepath.Join(st.root, "oc.toml")
	}
	return st.serverConfigPath()
}

func (st *installedStation) serverConfigPath() string {
	return filepath.Join(st.root, "server", "oc.toml")
}

// isConfigPath also holds when the file is not there: the background service
// of a station names it in $OC_CONFIG, and the station starts without it.
func (st *installedStation) isConfigPath(path string) bool {
	if sameFile(path, st.configPath()) {
		return true
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return false
	}
	rel, err := filepath.Rel(st.root, st.configPath())
	if err != nil {
		return false
	}
	folder, found := strings.CutSuffix(abs, string(filepath.Separator)+rel)
	return found && sameFile(folder, st.root)
}

func sameFile(a, b string) bool {
	aInfo, err := os.Stat(a)
	if err != nil {
		return false
	}
	bInfo, err := os.Stat(b)
	return err == nil && os.SameFile(aInfo, bInfo)
}

// programFolder follows symlinks: a program may be run through one.
func programFolder() string {
	exe, err := programPath()
	if err != nil {
		return ""
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	return filepath.Dir(exe)
}

// programStation is nil for a program that is not installed in a station.
// ⚠️ "Somewhere below ~/.officraft" is not enough: members keep their checkouts
// in ~/.officraft/agents, and a program built there must not act on the main
// station.
func programStation() (*installedStation, error) {
	dir := programFolder()
	if dir == "" {
		return nil, nil
	}
	root, fromSource := filepath.Dir(dir), false
	if sourceDir := filepath.Join("server", "repo", ".deploy"); strings.HasSuffix(dir, string(filepath.Separator)+sourceDir) {
		root, fromSource = strings.TrimSuffix(dir, string(filepath.Separator)+sourceDir), true
	} else if filepath.Base(dir) != "bin" {
		return nil, nil
	}
	home := os.Getenv("HOME")
	lookIn := home
	if home == "" {
		lookIn = accountHome()
	}
	// Named directly as well: a home folder may refuse to be listed.
	for _, folder := range append(stationFolders(lookIn), filepath.Join(lookIn, filepath.Base(root))) {
		// Compared as files: the station folder itself may be a symlink.
		if ns, ok := namespaceOfStationFolder(filepath.Base(folder)); ok && sameFile(folder, root) {
			return &installedStation{root: folder, namespace: ns, fromSource: fromSource}, nil
		}
	}
	ns, ok := namespaceOfStationFolder(filepath.Base(root))
	if !ok {
		return nil, nil
	}
	if home != "" {
		// Following either one could change a station nobody meant.
		return nil, fmt.Errorf("this program belongs to the station in %s, but HOME is %s; run it with HOME=%s", root, home, filepath.Dir(root))
	}
	return &installedStation{root: root, namespace: ns, fromSource: fromSource}, nil
}

// The name alone does not make a folder a station, see hasServerProgram.
func stationFolders(home string) []string {
	entries, err := os.ReadDir(home)
	if err != nil {
		return nil
	}
	var folders []string
	for _, e := range entries {
		if _, ok := namespaceOfStationFolder(e.Name()); ok {
			folders = append(folders, filepath.Join(home, e.Name()))
		}
	}
	return folders
}

func hasServerProgram(folder string) bool {
	return fileExists(filepath.Join(folder, "bin", "ocserverd")) ||
		fileExists(filepath.Join(folder, "server", "repo", ".deploy", "ocserverd"))
}

// stationOwning returns the folder of the other station that the database
// belongs to, or "". Config is the file this station was started with.
//
// Where a database is decides before what a config file says: a config file is
// only a claim, and another station's wrong one must not stop this station from
// using its own data. ⚠️ The order matters: a copy of a station folder brings
// the original's symlinks and config file along.
//
// ⚠️ A relative path depends on the folder a command is run in, so there it may
// lead anywhere in another station's folder. An absolute one there may be meant:
// members keep trial databases in ~/.officraft/agents.
func (st *installedStation) stationOwning(database, config string) string {
	relative := !filepath.IsAbs(database)
	database = resolveExisting(database)
	if isBelow(database, filepath.Join(st.root, "server")) {
		return ""
	}
	var others []string
	for _, folder := range stationFolders(filepath.Dir(st.root)) {
		if sameFile(folder, st.root) || !hasServerProgram(folder) {
			continue
		}
		if isBelow(database, filepath.Join(folder, "server")) || (relative && isBelow(database, folder)) {
			return folder
		}
		others = append(others, folder)
	}
	if sameDatabase(defaultDatabaseIn(st.root), database) {
		return ""
	}
	for _, folder := range others {
		if sameDatabase(defaultDatabaseIn(folder), database) {
			return folder
		}
	}
	// ⚠️ Only for the main station: a second station whose own config file names
	// the main station's database is the mistake to stop.
	if st.namespace == "" && (sameFile(config, st.configPath()) || sameFile(config, st.serverConfigPath())) {
		if own, _, ok := databaseNamedIn(config); ok && sameDatabase(own, database) {
			return ""
		}
	}
	for _, folder := range others {
		ns, _ := namespaceOfStationFolder(filepath.Base(folder))
		configs := []string{filepath.Join(folder, "server", "oc.toml")}
		if ns == "" {
			configs = append(configs, filepath.Join(folder, "oc.toml"))
		}
		for _, c := range configs {
			claimed, claimedBy, ok := databaseNamedIn(c)
			isCopy := claimedBy != "" && claimedBy != ns
			if ok && !isCopy && sameDatabase(claimed, database) {
				return folder
			}
		}
	}
	return ""
}

// defaultDatabaseIn follows a data folder that is a symlink to another disk, but
// not a database file that is one: that file is somebody else's.
func defaultDatabaseIn(root string) string {
	path := filepath.Join(resolveExisting(filepath.Join(root, "server", "data")), "officraft.db")
	if info, err := os.Lstat(path); err == nil && info.Mode()&os.ModeSymlink != 0 {
		return ""
	}
	return path
}

func databaseNamedIn(config string) (database, namespace string, ok bool) {
	cfg, _, err := loadConfig(config)
	if err != nil {
		return "", "", false
	}
	database, ok = sqliteFilePath(cfg.StorageDSN)
	return database, cfg.Server.Namespace, ok && filepath.IsAbs(database)
}

func sameDatabase(named, resolved string) bool {
	return named != "" && (resolveExisting(named) == resolved || sameFile(named, resolved))
}

// resolveExisting follows the symlinks of the part of the path that exists: a
// database may not be there yet.
func resolveExisting(path string) string {
	abs, err := filepath.Abs(path)
	if err != nil {
		return path
	}
	if resolved, err := filepath.EvalSymlinks(abs); err == nil {
		return resolved
	}
	parent := filepath.Dir(abs)
	if parent == abs {
		return abs
	}
	return filepath.Join(resolveExisting(parent), filepath.Base(abs))
}

func isBelow(path, folder string) bool {
	folder = resolveExisting(folder)
	for dir := filepath.Dir(path); ; dir = filepath.Dir(dir) {
		if dir == folder || sameFile(dir, folder) {
			return true
		}
		if dir == filepath.Dir(dir) {
			return false
		}
	}
}

func namespaceOfStationFolder(name string) (ns string, ok bool) {
	if name == shared.OfficraftRootFor("", "") {
		return "", true
	}
	ns, ok = strings.CutPrefix(name, shared.OfficraftRootFor("", "")+"-")
	return ns, ok && shared.ValidNamespace(ns)
}

// portWithoutConfig answers for a station whose own config file is missing. The
// default port is usually the main station's, and a station that takes it keeps
// the main one from starting.
func portWithoutConfig(d *DAL, out io.Writer) int {
	stored, err := d.GetSetting(settingServerLastPort)
	if err != nil {
		fmt.Fprintf(out, "[ocserverd] WARN: read the port this station last used: %v\n", err)
	}
	if stored != nil {
		if port, err := strconv.Atoi(*stored); err == nil && port > 0 && port <= 65535 {
			fmt.Fprintf(out, "[ocserverd] serve: port        = %d, the one this station last used\n", port)
			return port
		}
	}
	fmt.Fprintf(out, "[ocserverd] serve: port        = %d, the default, because the port this station last used is not stored; it may be another station's\n", defaultPort)
	return defaultPort
}

func rememberPort(d *DAL, port int, out io.Writer) {
	if err := d.PutSetting(settingServerLastPort, strconv.Itoa(port)); err != nil {
		fmt.Fprintf(out, "[ocserverd] WARN: store the port this station uses: %v\n", err)
	}
}

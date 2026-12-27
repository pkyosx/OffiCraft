package main

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"shared"
	"strconv"
	"strings"
)

// programPath is a variable so a test can put the program in a station folder.
var programPath = os.Executable

// installedStation is the station whose folder a program was installed into.
type installedStation struct {
	root       string
	namespace  string
	fromSource bool
}

// A release-installed main station is the one kind that never had a
// configuration file in its folder: bin/install.sh takes $OC_CONFIG or
// ./oc.toml. A server/oc.toml there was left by an earlier source install, and
// the running service does not read it.
func (st *installedStation) keepsItsConfig() bool {
	return st != nil && (st.namespace != "" || st.fromSource)
}

func (st *installedStation) configPath() string {
	return filepath.Join(st.root, "server", "oc.toml")
}

// ownsConfigPath also holds when the file is not there: the background service
// of a station names it in $OC_CONFIG, and without this a missing file would
// make the service open and migrate the main station's database.
func (st *installedStation) ownsConfigPath(path string) bool {
	if !st.keepsItsConfig() {
		return false
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return false
	}
	root := filepath.Dir(filepath.Dir(abs))
	if abs != filepath.Join(root, "server", "oc.toml") {
		return false
	}
	// Compared as files: either path may go through a symlink.
	info, err := os.Stat(root)
	if err != nil {
		return false
	}
	own, err := os.Stat(st.root)
	return err == nil && os.SameFile(info, own)
}

// programStation is nil for a program that is not installed in a station.
// ⚠️ "Somewhere below ~/.officraft" is not enough: members keep their checkouts
// in ~/.officraft/agents, and a program built there must not act on the main
// station.
func programStation() *installedStation {
	exe, err := programPath()
	if err != nil {
		return nil
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	dir := filepath.Dir(exe)
	root, fromSource := filepath.Dir(dir), false
	if sourceDir := filepath.Join("server", "repo", ".deploy"); strings.HasSuffix(dir, string(filepath.Separator)+sourceDir) {
		root, fromSource = strings.TrimSuffix(dir, string(filepath.Separator)+sourceDir), true
	} else if filepath.Base(dir) != "bin" {
		return nil
	}
	rootInfo, err := os.Stat(root)
	if err != nil {
		return nil
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return nil
	}
	entries, err := os.ReadDir(home)
	if err != nil {
		return nil
	}
	for _, e := range entries {
		ns, ok := namespaceOfStationFolder(e.Name())
		if !ok {
			continue
		}
		// Compared as files: the station folder itself may be a symlink.
		folder := filepath.Join(home, e.Name())
		if info, err := os.Stat(folder); err == nil && os.SameFile(info, rootInfo) {
			return &installedStation{root: folder, namespace: ns, fromSource: fromSource}
		}
	}
	return nil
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

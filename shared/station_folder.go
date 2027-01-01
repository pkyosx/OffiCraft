package shared

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// NamespaceOfFolderName answers for the name of a station folder, for example
// .officraft or .officraft-lab.
func NamespaceOfFolderName(name string) (ns string, ok bool) {
	if name == OfficraftRootFor("", "") {
		return "", true
	}
	ns, ok = strings.CutPrefix(name, OfficraftRootFor("", "")+"-")
	return ns, ok && ValidNamespace(ns)
}

// StationFolders lists the folders in home that have a station's name. The name
// alone does not make a folder a station.
func StationFolders(home string) []string {
	entries, err := os.ReadDir(home)
	if err != nil {
		return nil
	}
	var folders []string
	for _, e := range entries {
		if _, ok := NamespaceOfFolderName(e.Name()); ok {
			folders = append(folders, filepath.Join(home, e.Name()))
		}
	}
	return folders
}

func SameFile(a, b string) bool {
	aInfo, err := os.Stat(a)
	if err != nil {
		return false
	}
	bInfo, err := os.Stat(b)
	return err == nil && os.SameFile(aInfo, bInfo)
}

// StationOfFolder says which station root is the folder of; folder is "" when
// it is no station's. Home is $HOME, and accountHome answers when that is empty.
// Named, "" for the main station, settles which one it is when symlinks give
// one folder two stations' names.
func StationOfFolder(root, home, named string, accountHome func() string) (folder, ns string, err error) {
	lookIn := home
	if home == "" {
		lookIn = accountHome()
	}
	// The folder's own name as well: a home folder may refuse to be listed.
	candidates := append(StationFolders(lookIn), filepath.Join(lookIn, filepath.Base(root)))
	if named == "" || ValidNamespace(named) {
		candidates = append([]string{OfficraftRootFor(lookIn, named)}, candidates...)
	}
	for _, folder := range candidates {
		// Compared as files: the station folder itself may be a symlink.
		if ns, ok := NamespaceOfFolderName(filepath.Base(folder)); ok && SameFile(folder, root) {
			return folder, ns, nil
		}
	}
	ns, ok := NamespaceOfFolderName(filepath.Base(root))
	if !ok {
		return "", "", nil
	}
	if home != "" {
		// Following either one could change a station nobody meant.
		return "", "", fmt.Errorf("this program belongs to the station in %s, but HOME is %s; run it with HOME=%s", root, home, filepath.Dir(root))
	}
	return root, ns, nil
}

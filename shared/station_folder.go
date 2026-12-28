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
func StationOfFolder(root, home string, accountHome func() string) (folder, ns string, err error) {
	lookIn := home
	if home == "" {
		lookIn = accountHome()
	}
	// Named directly as well: a home folder may refuse to be listed.
	for _, folder := range append(StationFolders(lookIn), filepath.Join(lookIn, filepath.Base(root))) {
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

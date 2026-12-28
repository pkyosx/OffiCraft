// namespace.go — which station this warden acts for; the derivations (root,
// label, socket, tokfile) are in shared/namespace.go. One in a station's warden
// folder is that station's. Any other, such as the copy an install command
// downloads, is told by OC_NAMESPACE or --canonical. Everything else reads
// OC_NAMESPACE, which stationEnv has settled by then, so root / label / socket /
// agent home can never disagree.
//
// A value outside the charset is REFUSED: silently folding back to the main
// instance's paths would be far worse than a hard error.
package main

import (
	"errors"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"shared"
)

// Variables so a test can put the program in a station folder.
var (
	programPath = os.Executable
	accountHome = func() string {
		if account, err := user.Current(); err == nil {
			return account.HomeDir
		}
		return ""
	}
)

func stationOfProgram(env func(string) string) (folder, ns string, err error) {
	exe, err := programPath()
	if err != nil {
		return "", "", nil
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	dir := filepath.Dir(exe)
	if filepath.Base(dir) != "warden" {
		return "", "", nil
	}
	return shared.StationOfFolder(filepath.Dir(dir), env("HOME"), env(shared.NamespaceEnv), accountHome)
}

func withNamespace(env func(string) string, ns string) func(string) string {
	return func(k string) string {
		if k == shared.NamespaceEnv {
			return ns
		}
		return env(k)
	}
}

// serviceEnv is for the commands the background service runs. They go on
// whatever the environment says: refusing would take the machine offline.
func serviceEnv(env func(string) string) func(string) string {
	folder, ns, err := stationOfProgram(env)
	if err != nil || folder == "" {
		return env
	}
	return withNamespace(env, ns)
}

// stationEnv is for the commands a person or a script runs, install and
// teardown: a station they did not mean must not be changed.
func stationEnv(env func(string) string, canonical bool) (func(string) string, error) {
	named, err := namespaceFromEnv(env)
	if err != nil {
		return nil, err
	}
	if named != "" && canonical {
		return nil, fmt.Errorf("refusing: --canonical conflicts with OC_NAMESPACE=%q", named)
	}
	folder, ns, err := stationOfProgram(env)
	if err != nil || folder == "" {
		return env, err
	}
	if canonical && ns != "" {
		return nil, fmt.Errorf("refusing: --canonical means the main station, but this program is the warden of the station %q (%s)", ns, folder)
	}
	if named != "" && named != ns {
		station := "main"
		if ns != "" {
			station = ns
		}
		return nil, fmt.Errorf("refusing: OC_NAMESPACE=%q, but this program is the warden of the station %q (%s); unset OC_NAMESPACE, or run the program in the folder of the station you mean", named, station, folder)
	}
	return withNamespace(env, ns), nil
}

// requireInstallTarget: a lost OC_NAMESPACE would otherwise replace the main
// station's warden.
func requireInstallTarget(env func(string) string, canonical bool) error {
	if folder, _, err := stationOfProgram(env); err != nil || folder != "" || canonical || env(shared.NamespaceEnv) != "" {
		return err
	}
	return errors.New("nothing says which station this warden is for, and it was not run from a station's warden folder. " +
		"Copy the install command from the console again, or set OC_NAMESPACE=<name>, or pass --canonical for the main station")
}

func namespaceFromEnv(env func(string) string) (string, error) {
	ns := env(shared.NamespaceEnv)
	if ns == "" {
		return "", nil
	}
	if !shared.ValidNamespace(ns) {
		return "", fmt.Errorf("OC_NAMESPACE must match [a-z0-9-]{1,16}, got: %q", ns)
	}
	return ns, nil
}

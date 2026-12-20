// The derivation point for OC_NAMESPACE multi-instance namespacing. The EMPTY
// namespace MUST derive values byte-identical to the historical constants: every
// installed main instance already lives at them.
//
// The charset is the strict intersection of what a launchd label, a path
// component and a tmux -L socket name all accept. bin/install.sh and bin/ocserver
// carry their own copy of the charset and of the root/label derivation
// (shell cannot import this); bin/tests/namespace-mirror-guard.sh compares them
// with this file.
package shared

import (
	"path/filepath"
	"regexp"
)

const (
	NamespaceEnv = "OC_NAMESPACE"
	WardenLabel  = "com.officraft.ocwarden"
)

var namespaceShape = regexp.MustCompile(`^[a-z0-9-]{1,16}$`)

// ValidNamespace reports whether ns is a non-empty namespace in the charset. A
// caller that gets false for a non-empty value must refuse it: silently folding
// back to the main instance's paths would be far worse than a hard error.
func ValidNamespace(ns string) bool {
	return namespaceShape.MatchString(ns)
}

func WardenLabelFor(ns string) string {
	if ns == "" {
		return WardenLabel
	}
	return WardenLabel + "." + ns
}

func OfficraftRootFor(home, ns string) string {
	if ns == "" {
		return filepath.Join(home, ".officraft")
	}
	return filepath.Join(home, ".officraft-"+ns)
}

func WardenTokfileFor(home, ns string) string {
	return filepath.Join(OfficraftRootFor(home, ns), "warden", "exec-warden.tok")
}

func AgentsHomeFor(home, ns string) string {
	return filepath.Join(OfficraftRootFor(home, ns), "agents")
}

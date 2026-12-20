// namespace.go — reads OC_NAMESPACE for multi-instance namespacing; the
// derivations (root, label, socket, tokfile) are in shared/namespace.go. The
// namespace arrives ONLY via the OC_NAMESPACE env (stamped into the warden plist
// by `ocwarden install`, which receives it from the server's install.sh /
// bootstrap-here line); nothing else may invent a suffix, so root / label /
// socket / agent home can never disagree.
//
// A value outside the charset is REFUSED: silently folding back to the main
// instance's paths would be far worse than a hard error.
package main

import (
	"fmt"
	"shared"
)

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

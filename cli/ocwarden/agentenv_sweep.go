package main

import (
	"context"
	"os"
	"path/filepath"
	"time"
)

// A render younger than this may belong to a start that has not read it yet.
const staleAgentEnvAge = time.Hour

// sweepStaleAgentEnvs removes the env renders (each a 0600 copy of the owner's
// credentials) that member workdirs still hold: a warden older than the
// self-deleting launch line left one per member, removed members included, and a
// start cut short can leave one now. A running member has already read its own.
// Only regular files named agentEnvRenderedName directly in a workdir are touched.
func sweepStaleAgentEnvs(agentHome string, now time.Time, logf func(string, ...any)) {
	entries, err := os.ReadDir(agentHome)
	if err != nil {
		if !os.IsNotExist(err) {
			logf("[ocwarden] agent env: could not list %s (%v)", agentHome, err)
		}
		return
	}
	removed := 0
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		path := filepath.Join(agentHome, e.Name(), agentEnvRenderedName)
		fi, err := os.Lstat(path)
		if err != nil || !fi.Mode().IsRegular() || now.Sub(fi.ModTime()) <= staleAgentEnvAge {
			continue
		}
		if err := os.Remove(path); err != nil {
			logf("[ocwarden] agent env: could not remove %s (%v)", path, err)
			continue
		}
		removed++
	}
	if removed > 0 {
		logf("[ocwarden] agent env: removed %d leftover env file(s) from member folders", removed)
	}
}

// keepAgentEnvsSwept repeats the sweep: a render written minutes before this
// process replaced an older warden is too young for the first one.
func keepAgentEnvsSwept(ctx context.Context, agentHome string, sleep func(context.Context, time.Duration) bool,
	logf func(string, ...any)) {
	for {
		sweepStaleAgentEnvs(agentHome, time.Now(), logf)
		if !sleep(ctx, staleAgentEnvAge) {
			return
		}
	}
}

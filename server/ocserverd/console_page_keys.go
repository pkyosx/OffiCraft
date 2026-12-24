package main

import (
	"log"

	"ocserverd/txguard"
)

// consolePageKeyWatch remembers which keys were on the stored list, so that
// serve notices the ones the host CLI took off it: that process cannot close a
// connection held here.
type consolePageKeyWatch struct {
	dal *DAL
	// closeConns closes what the given keys have open; nil when no channel is
	// bound.
	closeConns func(ids []string)

	// Held across this process's own changes to the list, so that sync never
	// takes one of them for the host CLI's: it would cut the connection that
	// carries the answer to the change.
	mu    txguard.Mutex
	known map[string]bool
}

func (k *consolePageKeyWatch) add(register func() (recordedID string, err error)) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	id, err := register()
	if err == nil && id != "" {
		k.known[id] = true
	}
	return err
}

func (k *consolePageKeyWatch) change(apply func() (revoked []string, err error)) ([]string, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	revoked, err := apply()
	for _, id := range revoked {
		delete(k.known, id)
	}
	return revoked, err
}

// sync never waits: every request passes here, and the change holding mu may
// itself be waiting for the database. The next recheck looks again.
func (k *consolePageKeyWatch) sync() {
	if !k.mu.TryLock() {
		return
	}
	defer k.mu.Unlock()
	ids, err := readConsolePageKeys(k.dal.rdb)
	if err != nil {
		log.Printf("[channel] WARN: console page keys unreadable: %v", err)
		return
	}
	stored := make(map[string]bool, len(ids))
	for _, id := range ids {
		stored[id] = true
	}
	var gone []string
	for id := range k.known {
		if !stored[id] {
			gone = append(gone, id)
		}
	}
	k.known = stored
	if len(gone) > 0 && k.closeConns != nil {
		go k.closeConns(gone)
	}
}

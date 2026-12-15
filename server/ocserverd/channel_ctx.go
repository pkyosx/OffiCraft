package main

import (
	"context"
	"net/http"
	"time"

	"ocserverd/txguard"
)

// channelPeer says a request arrived decrypted out of the encrypted channel
// and which registered client key the TLS handshake proved. It rides only in
// the request context: a header or a host name can be sent by anything in
// front of the loopback listener (a tunnel, a relay), a context value can only
// be set by this process. In-process re-dispatch (mcp.go loopbackCall) inherits
// the context, so a tool call keeps its outer request's channel status.
type channelPeer struct {
	KeyID     string
	KeyKind   string
	MachineID string // empty for a browser key
}

type channelPeerKey struct{}

func withChannelPeer(ctx context.Context, p channelPeer) context.Context {
	return context.WithValue(ctx, channelPeerKey{}, p)
}

func channelPeerFrom(ctx context.Context) (channelPeer, bool) {
	p, ok := ctx.Value(channelPeerKey{}).(channelPeer)
	return p, ok
}

func requestViaChannel(r *http.Request) bool {
	_, ok := channelPeerFrom(r.Context())
	return ok
}

// transportObservation is how an identity's most recent authenticated request
// arrived. In memory only: it describes live processes, so a restart that
// forgets it is correct (nobody has been seen yet).
type transportObservation struct {
	ViaChannel bool
	KeyID      string
	At         time.Time
}

type transportTracker struct {
	mu   txguard.Mutex
	last map[string]transportObservation
}

// Keyed by the verified token sub: a member id, or a machine id for a warden.
// Process-global because gateAuth is built without the apiServer; one process
// serves one station.
var transportPaths = &transportTracker{last: map[string]transportObservation{}}

func (t *transportTracker) note(sub string, r *http.Request) {
	if sub == "" {
		return
	}
	obs := transportObservation{At: time.Now()}
	if p, ok := channelPeerFrom(r.Context()); ok {
		obs.ViaChannel = true
		obs.KeyID = p.KeyID
	}
	t.mu.Lock()
	t.last[sub] = obs
	t.mu.Unlock()
}

// lastTransportOf answers ok=false when the identity has not made an
// authenticated request since this process started.
func lastTransportOf(sub string) (transportObservation, bool) {
	transportPaths.mu.Lock()
	defer transportPaths.mu.Unlock()
	obs, ok := transportPaths.last[sub]
	return obs, ok
}

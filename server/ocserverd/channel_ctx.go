package main

import (
	"context"
	"net/http"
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

package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const (
	// Dead-peer detection for everything inside one channel connection. The
	// listener's TCP keep-alive only sees the WebSocket's socket, and through a
	// relay that socket can stay up while the far end is gone, which would pin
	// a member online (and its reconnect at 409) until the relay times out.
	channelPingInterval = 20 * time.Second
	channelPingTimeout  = 15 * time.Second
	channelTouchEvery   = 60 * time.Second
)

// channelGateway turns each accepted WebSocket into one TLS 1.3 server
// connection and serves the HTTP requests inside it with the station's own
// handler, marked with the peer's registered key.
type channelGateway struct {
	api  *apiServer
	conf *tls.Config
	ln   *chanListener
	srv  *http.Server

	mu      sync.Mutex
	touched map[string]time.Time
	started bool
}

func newChannelGateway(api *apiServer) *channelGateway {
	g := &channelGateway{api: api, ln: newChanListener(), touched: map[string]time.Time{}}
	g.conf = &tls.Config{
		MinVersion:             tls.VersionTLS13,
		MaxVersion:             tls.VersionTLS13,
		Certificates:           []tls.Certificate{api.channelID.cert},
		ClientAuth:             tls.RequireAnyClientCert,
		NextProtos:             []string{"http/1.1"},
		SessionTicketsDisabled: true,
		VerifyConnection:       g.verifyConnection,
	}
	g.srv = &http.Server{
		Handler:           http.HandlerFunc(g.serveInner),
		ReadHeaderTimeout: 30 * time.Second,
		IdleTimeout:       10 * time.Minute,
		ErrorLog:          log.New(channelLogWriter{}, "", 0),
	}
	return g
}

// start serves the channel under the station context so SSE handlers inside
// it see a station shutdown the same way direct ones do. Safe to call more
// than once; tests that never call it get a gateway that starts on first use.
func (g *channelGateway) start(base context.Context) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.started {
		return
	}
	g.started = true
	if base != nil {
		g.srv.BaseContext = func(net.Listener) context.Context { return base }
	}
	go func() { _ = g.srv.Serve(g.ln) }()
}

// close ends every channel connection: hijacked WebSockets are invisible to
// the main http.Server's Shutdown.
func (g *channelGateway) close() {
	g.ln.Close()
	_ = g.srv.Close()
}

func (g *channelGateway) activeKey(spki []byte) (*ChannelClientKey, error) {
	k, err := g.api.dal.GetChannelClientKeyByPublicKey(spki)
	if err != nil {
		return nil, err
	}
	if k == nil {
		return nil, fmt.Errorf("client key %s… is not registered", channelKeyFingerprint(spki)[:16])
	}
	if k.Status != channelKeyStatusActive {
		return nil, fmt.Errorf("client key %s is %s", k.ID, k.Status)
	}
	return k, nil
}

func (g *channelGateway) verifyConnection(cs tls.ConnectionState) error {
	if len(cs.PeerCertificates) == 0 {
		return errors.New("no client certificate")
	}
	if _, err := g.activeKey(cs.PeerCertificates[0].RawSubjectPublicKeyInfo); err != nil {
		log.Printf("[channel] REFUSED handshake: %v", err)
		return err
	}
	return nil
}

func (g *channelGateway) serveInner(w http.ResponseWriter, r *http.Request) {
	if r.TLS == nil || len(r.TLS.PeerCertificates) == 0 {
		writeError(w, http.StatusForbidden, "no client key")
		return
	}
	// Looked up per request, not per connection: a revoke must cut a
	// long-lived keep-alive connection at its next request. A request already
	// streaming is not cut.
	k, err := g.activeKey(r.TLS.PeerCertificates[0].RawSubjectPublicKeyInfo)
	if err != nil {
		// Closing makes the peer's next request redo the handshake, where a
		// warden recognises the refusal and stops presenting this key.
		w.Header().Set("Connection", "close")
		writeError(w, http.StatusForbidden, "channel client key refused: "+err.Error())
		return
	}
	g.touch(k.ID)
	h := g.api.loopback
	if h == nil {
		writeError(w, http.StatusServiceUnavailable, channelUnavailableMsg)
		return
	}
	ctx := withChannelPeer(r.Context(), channelPeer{KeyID: k.ID, KeyKind: k.Kind, MachineID: k.MachineID})
	h.ServeHTTP(w, r.WithContext(ctx))
}

func (g *channelGateway) touch(keyID string) {
	now := time.Now()
	g.mu.Lock()
	last := g.touched[keyID]
	due := now.Sub(last) >= channelTouchEvery
	if due {
		g.touched[keyID] = now
	}
	g.mu.Unlock()
	if due {
		if err := g.api.dal.TouchChannelClientKey(keyID, nowSecs()); err != nil {
			log.Printf("[channel] WARN: last-seen for %s: %v", keyID, err)
		}
	}
}

func (s *apiServer) HandleChannelApiChannelGet(w http.ResponseWriter, r *http.Request) {
	if requestViaChannel(r) {
		writeError(w, http.StatusBadRequest, "the channel cannot be opened from inside the channel")
		return
	}
	g := s.channel
	if g == nil {
		writeError(w, http.StatusServiceUnavailable, channelUnavailableMsg)
		return
	}
	if !isWebSocketUpgrade(r) {
		writeError(w, http.StatusUpgradeRequired, "this entry only accepts a WebSocket upgrade")
		return
	}
	g.start(nil)
	// No Origin check: the WebSocket is only a byte pipe, and nothing inside
	// it is reachable without a registered client key in the TLS handshake.
	c, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		log.Printf("[channel] websocket accept failed: %v", err)
		return
	}
	// No SetReadLimit: NetConn resets it to unlimited. Memory stays bounded
	// anyway: NetConn streams each frame into tls.Conn, which reads one record
	// at a time and refuses a record over 16 KiB.
	ctx, cancel := context.WithCancel(context.Background())
	nc := pipedConn(websocket.NetConn(ctx, c, websocket.MessageBinary), cancel)
	go pingUntilDead(ctx, c, cancel)
	g.ln.Push(tls.Server(nc, g.conf))
}

func isWebSocketUpgrade(r *http.Request) bool {
	return strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
}

func pingUntilDead(ctx context.Context, c *websocket.Conn, cancel context.CancelFunc) {
	t := time.NewTicker(channelPingInterval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		pctx, pcancel := context.WithTimeout(ctx, channelPingTimeout)
		err := c.Ping(pctx)
		pcancel()
		if err != nil {
			if ctx.Err() == nil {
				log.Printf("[channel] peer stopped answering pings; closing: %v", err)
			}
			cancel()
			c.CloseNow()
			return
		}
	}
}

// pipedConn puts a net.Pipe in front of the WebSocket net.Conn.
// Trap: net/http.Server sets a past read deadline after every request to stop
// its background read, then clears it and keeps the connection. On a
// coder/websocket NetConn a deadline that fires during a read kills the
// WebSocket for good, so each channel would serve exactly one request. A pipe
// has ordinary deadline semantics (the SSE write deadlines rely on them too);
// the copy goroutines never see deadlines.
func pipedConn(ws net.Conn, cancel context.CancelFunc) net.Conn {
	a, b := net.Pipe()
	go func() {
		_, _ = io.Copy(b, ws)
		b.Close()
		cancel()
	}()
	go func() {
		buf := make([]byte, 64<<10)
		_, _ = io.CopyBuffer(ws, b, buf)
		ws.Close()
		cancel()
	}()
	return a
}

// chanListener feeds connections accepted on individual WebSockets to one
// http.Server.
type chanListener struct {
	ch     chan net.Conn
	closed chan struct{}
	once   sync.Once
}

func newChanListener() *chanListener {
	return &chanListener{ch: make(chan net.Conn), closed: make(chan struct{})}
}

func (l *chanListener) Push(c net.Conn) {
	select {
	case l.ch <- c:
	case <-l.closed:
		c.Close()
	}
}

func (l *chanListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.ch:
		return c, nil
	case <-l.closed:
		return nil, net.ErrClosed
	}
}

func (l *chanListener) Close() error {
	l.once.Do(func() { close(l.closed) })
	return nil
}

func (l *chanListener) Addr() net.Addr { return channelAddr{} }

type channelAddr struct{}

func (channelAddr) Network() string { return "websocket" }
func (channelAddr) String() string  { return "channel" }

type channelLogWriter struct{}

func (channelLogWriter) Write(p []byte) (int, error) {
	log.Printf("[channel] %s", strings.TrimRight(string(p), "\n"))
	return len(p), nil
}

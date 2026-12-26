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
	"shared"
	"slices"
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

	// A browser sends all its requests on one HTTP/2 connection. Past
	// channelMaxStreams at once it opens another WebSocket, which takes it a
	// second or more through a CDN.
	channelMaxStreams = 1000
	// How much of the uploads a connection takes in before its handlers read
	// them. With net/http's defaults both are 1 MiB, so one upload nobody reads
	// uses up the connection's window and stops every other request with a body.
	// channelStreamWindow also caps one upload at this much per round trip.
	channelStreamWindow = 1 << 20
	channelConnWindow   = 4<<20 - 1 // net/http documents: less than 4 MiB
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
	// conns: every open connection, so a revoked key's can be closed at once.
	conns map[net.Conn]channelConnState
	// lookUpKey is the database read; a test makes it wait.
	lookUpKey func(spki []byte) (*ChannelClientKey, error)
	// closing and handlers let close wait for the handlers still running:
	// http.Server.Close does not, and an SSE handler's detach still writes
	// the database, which serve closes right after.
	closing  bool
	handlers sync.WaitGroup
}

type channelConnKey struct{}

type channelConnState struct {
	peer channelPeer // the key that has made a request on it; zero until then
	// checked: the key was found active after peer was noted. From then on a
	// revoke finds the connection.
	checked bool
}

func newChannelGateway(api *apiServer) *channelGateway {
	g := &channelGateway{api: api, ln: newChanListener(), touched: map[string]time.Time{}, conns: map[net.Conn]channelConnState{},
		lookUpKey: api.dal.GetChannelClientKeyByPublicKey}
	g.conf = &tls.Config{
		MinVersion:   tls.VersionTLS13,
		MaxVersion:   tls.VersionTLS13,
		Certificates: []tls.Certificate{api.channelID.cert},
		ClientAuth:   tls.RequireAnyClientCert,
		// Server preference: h2 for a client that offers it (a browser), http/1.1
		// for the other ordinary ones (a warden, an older browser); only a client
		// that offers nothing but the join protocol gets a join connection (see
		// api_machine_join.go).
		NextProtos:             []string{"h2", "http/1.1", shared.ChannelJoinALPN},
		SessionTicketsDisabled: true,
		VerifyConnection:       g.verifyConnection,
	}
	g.srv = &http.Server{
		Handler:           g.tracked(g.serveInner),
		ReadHeaderTimeout: 30 * time.Second,
		IdleTimeout:       10 * time.Minute,
		ErrorLog:          log.New(channelLogWriter{}, "", 0),
		ConnContext: func(ctx context.Context, c net.Conn) context.Context {
			return context.WithValue(ctx, channelConnKey{}, c)
		},
		ConnState: func(c net.Conn, st http.ConnState) {
			g.mu.Lock()
			defer g.mu.Unlock()
			switch st {
			case http.StateNew:
				g.conns[c] = channelConnState{}
			case http.StateClosed, http.StateHijacked:
				delete(g.conns, c)
			}
		},
		// Trap: net/http closes a TLS connection whose ALPN protocol has no
		// entry here instead of falling back to HTTP/1.1.
		TLSNextProto: map[string]func(*http.Server, *tls.Conn, http.Handler){
			shared.ChannelJoinALPN: g.serveJoinConn,
		},
		// Trap: a TLSNextProto without "h2" turns HTTP/2 off unless Protocols asks
		// for it.
		Protocols: new(http.Protocols),
		HTTP2: &http.HTTP2Config{
			MaxConcurrentStreams:          channelMaxStreams,
			MaxReceiveBufferPerConnection: channelConnWindow,
			MaxReceiveBufferPerStream:     channelStreamWindow,
		},
	}
	g.srv.Protocols.SetHTTP1(true)
	g.srv.Protocols.SetHTTP2(true)
	return g
}

// serveJoinConn serves the HTTP/1.1 requests of one join connection, each
// confined to the join route by serveJoin. It must not return before the
// connection is done: the caller closes the connection when it returns.
func (g *channelGateway) serveJoinConn(_ *http.Server, c *tls.Conn, _ http.Handler) {
	srv := &http.Server{
		Handler:           g.tracked(g.serveJoin),
		ReadHeaderTimeout: 30 * time.Second,
		IdleTimeout:       time.Minute,
		ErrorLog:          log.New(channelLogWriter{}, "", 0),
		ConnContext: func(ctx context.Context, _ net.Conn) context.Context {
			return context.WithValue(ctx, channelConnKey{}, c)
		},
	}
	// Not a *tls.Conn any more, so the inner server does not look at the ALPN
	// protocol again; ConnectionState still fills r.TLS.
	jc := &joinConn{Conn: c, done: make(chan struct{})}
	_ = srv.Serve(&oneConnListener{c: jc})
}

type joinConn struct {
	*tls.Conn
	once sync.Once
	done chan struct{}
}

func (c *joinConn) Close() error {
	c.once.Do(func() { close(c.done) })
	return c.Conn.Close()
}

// oneConnListener hands out its one connection, then blocks until it closed.
type oneConnListener struct {
	mu     sync.Mutex
	c      *joinConn
	handed bool
}

func (l *oneConnListener) Accept() (net.Conn, error) {
	l.mu.Lock()
	if !l.handed {
		l.handed = true
		l.mu.Unlock()
		return l.c, nil
	}
	l.mu.Unlock()
	<-l.c.done
	return nil, net.ErrClosed
}

func (l *oneConnListener) Close() error   { return nil }
func (l *oneConnListener) Addr() net.Addr { return channelAddr{} }

// start serves the channel under the station context so SSE handlers inside
// it see a station shutdown the same way direct ones do.
func (g *channelGateway) start(base context.Context) {
	g.srv.BaseContext = func(net.Listener) context.Context { return base }
	go func() { _ = g.srv.Serve(g.ln) }()
}

// close ends every channel connection: hijacked WebSockets are invisible to
// the main http.Server's Shutdown. It returns once the handlers that were
// running have returned, or after stationShutdownTimeout, whichever is first.
func (g *channelGateway) close() {
	g.ln.Close()
	_ = g.srv.Close()
	g.mu.Lock()
	g.closing = true
	g.mu.Unlock()
	drained := make(chan struct{})
	go func() {
		g.handlers.Wait()
		close(drained)
	}()
	// Bounded like the main station's Shutdown: one handler that ignores its
	// cancelled context must not hold serve's exit forever.
	timer := time.NewTimer(stationShutdownTimeout)
	defer timer.Stop()
	select {
	case <-drained:
	case <-timer.C:
		log.Printf("[channel] WARN: gave up waiting for channel handlers after %s", stationShutdownTimeout)
	}
}

func (g *channelGateway) tracked(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		g.mu.Lock()
		if g.closing {
			g.mu.Unlock()
			writeError(w, http.StatusServiceUnavailable, "the station is shutting down")
			return
		}
		g.handlers.Add(1)
		g.mu.Unlock()
		defer g.handlers.Done()
		h(w, r)
	}
}

const channelKeyRefusedMsgPrefix = "channel client key refused: "

const channelKeyLookupFailedMsg = "the station could not check this channel client key just now; try again shortly"

// channelKeyRefusal is the station's decision against a key. Any other error
// from usableKey is a failed lookup, which decides nothing about the key.
type channelKeyRefusal struct{ error }

func refuseChannelKey(format string, args ...any) error {
	return channelKeyRefusal{fmt.Errorf(format, args...)}
}

func (g *channelGateway) usableKey(spki []byte) (*ChannelClientKey, error) {
	k, err := g.lookUpKey(spki)
	if err != nil {
		return nil, err
	}
	if k == nil {
		return nil, refuseChannelKey("client key %s… is not registered", channelKeyFingerprint(spki)[:16])
	}
	if k.Status != channelKeyStatusActive {
		return nil, refuseChannelKey("client key %s is %s", k.ID, k.Status)
	}
	return k, nil
}

// verifyConnection runs after ALPN, so it can tell a join connection apart:
// there an unknown key is let through the handshake, and serveInner confines
// the connection to the join route.
//
// 🔴 Only a refusal may fail the handshake. Every error returned here reaches
// the peer as the same bad_certificate alert, and a warden reads that alert as
// "the station no longer accepts this machine's key": it sets the key aside for good. A
// failed lookup therefore lets the handshake finish; serveInner looks the key
// up again before every request and answers 503 while it cannot.
func (g *channelGateway) verifyConnection(cs tls.ConnectionState) error {
	if len(cs.PeerCertificates) == 0 {
		return errors.New("no client certificate")
	}
	if cs.NegotiatedProtocol == shared.ChannelJoinALPN {
		return nil
	}
	_, err := g.usableKey(cs.PeerCertificates[0].RawSubjectPublicKeyInfo)
	var refusal channelKeyRefusal
	switch {
	case err == nil:
		return nil
	case errors.As(err, &refusal):
		log.Printf("[channel] REFUSED handshake: %v", err)
		return err
	default:
		log.Printf("[channel] key lookup failed during the handshake; each request will look again: %v", err)
		return nil
	}
}

func (g *channelGateway) serveInner(w http.ResponseWriter, r *http.Request) {
	if r.TLS == nil || len(r.TLS.PeerCertificates) == 0 {
		writeError(w, http.StatusForbidden, "no client key")
		return
	}
	if r.TLS.NegotiatedProtocol == shared.ChannelJoinALPN {
		g.serveJoin(w, r)
		return
	}
	// Looked up per request, not per connection: a revoke must cut a
	// long-lived keep-alive connection at its next request. A request already
	// streaming is not cut.
	spki := r.TLS.PeerCertificates[0].RawSubjectPublicKeyInfo
	k, err := g.usableKey(spki)
	if err == nil && g.noteConnKey(r, k) {
		// Looked up again now that a revoke can find the connection: one that
		// committed after the first look closed nothing here. Every request does
		// so until one has passed: several can be the first on HTTP/2.
		if k, err = g.usableKey(spki); err == nil {
			g.markConnChecked(r)
		}
	}
	var refusal channelKeyRefusal
	if errors.As(err, &refusal) {
		// Closing makes the peer's next request redo the handshake, where a
		// warden recognises the refusal and stops presenting this key.
		w.Header().Set("Connection", "close")
		writeError(w, http.StatusForbidden, channelKeyRefusedMsgPrefix+err.Error())
		return
	}
	if err != nil {
		log.Printf("[channel] WARN: key lookup failed; answered 503: %v", err)
		writeError(w, http.StatusServiceUnavailable, channelKeyLookupFailedMsg)
		return
	}
	g.touch(k.ID)
	h := g.api.loopback
	if h == nil {
		writeError(w, http.StatusServiceUnavailable, channelUnavailableMsg)
		return
	}
	ctx := withChannelPeer(r.Context(), peerOfKey(k))
	h.ServeHTTP(w, r.WithContext(ctx))
}

func peerOfKey(k *ChannelClientKey) channelPeer {
	return channelPeer{KeyID: k.ID, KeyKind: k.Kind, MachineID: k.MachineID}
}

// noteConnKey answers whether the key must be looked up once more.
func (g *channelGateway) noteConnKey(r *http.Request, k *ChannelClientKey) bool {
	c, _ := r.Context().Value(channelConnKey{}).(net.Conn)
	g.mu.Lock()
	defer g.mu.Unlock()
	st, open := g.conns[c]
	if !open || st.checked {
		return false
	}
	g.conns[c] = channelConnState{peer: peerOfKey(k)}
	return true
}

func (g *channelGateway) markConnChecked(r *http.Request) {
	c, _ := r.Context().Value(channelConnKey{}).(net.Conn)
	g.mu.Lock()
	defer g.mu.Unlock()
	if st, open := g.conns[c]; open {
		st.checked = true
		g.conns[c] = st
	}
}

// joinConnPaths: a join connection's key is unknown by definition, so it
// reaches these routes and nothing else.
var joinConnPaths = map[string]bool{
	channelJoinPath:                    true,
	"/api/channel/join/passkey/start":  true,
	"/api/channel/join/passkey/finish": true,
}

const joinConnRefusedMsg = "a join connection can only join: POST " + channelJoinPath +
	", /api/channel/join/passkey/start or /api/channel/join/passkey/finish"

// serveJoin carries no channelPeer: nothing that trusts requestViaChannel may
// see an unregistered key.
func (g *channelGateway) serveJoin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Connection", "close")
	// RawPath too: routing matches the escaped path, so an escaped spelling of
	// another route must not pass a check made on the decoded one.
	if r.Method != http.MethodPost || !joinConnPaths[r.URL.Path] || r.URL.RawPath != "" {
		writeError(w, http.StatusForbidden, joinConnRefusedMsg)
		return
	}
	h := g.api.loopback
	if h == nil {
		writeError(w, http.StatusServiceUnavailable, channelUnavailableMsg)
		return
	}
	spki := r.TLS.PeerCertificates[0].RawSubjectPublicKeyInfo
	ctx := context.WithValue(r.Context(), channelJoinPeerKey{}, channelJoinPeer{SPKI: spki})
	h.ServeHTTP(w, r.WithContext(ctx))
}

func (g *channelGateway) closeMachineConns(machineID string) {
	if n := g.closeConns(func(_ net.Conn, p channelPeer) bool { return p.MachineID == machineID }); n > 0 {
		log.Printf("[channel] closed %d connection(s) of deleted machine %s", n, machineID)
	}
}

// closeKeyConns leaves except open; nil: none.
func (g *channelGateway) closeKeyConns(keyIDs []string, except net.Conn) {
	if n := g.closeConns(func(c net.Conn, p channelPeer) bool { return c != except && slices.Contains(keyIDs, p.KeyID) }); n > 0 {
		log.Printf("[channel] closed %d connection(s) of revoked browser keys", n)
	}
}

// closeConns closes the matching connections. Closing rather than waiting for
// the next request also ends a request still streaming on one (an event
// stream). All at once: closing one whose peer stopped reading takes seconds.
func (g *channelGateway) closeConns(match func(net.Conn, channelPeer) bool) int {
	g.mu.Lock()
	var conns []net.Conn
	for c, st := range g.conns {
		if st.peer.KeyID != "" && match(c, st.peer) {
			conns = append(conns, c)
		}
	}
	g.mu.Unlock()
	var closing sync.WaitGroup
	for _, c := range conns {
		closing.Go(func() { _ = c.Close() })
	}
	closing.Wait()
	return len(conns)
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
		w.Header().Set("Upgrade", "websocket")
		w.Header().Set("Connection", "Upgrade")
		writeError(w, http.StatusUpgradeRequired, "this entry only accepts a WebSocket upgrade")
		return
	}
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
	hangUp := func() { _ = c.Close(websocket.StatusNormalClosure, "") }
	nc := pipedConn(websocket.NetConn(ctx, c, websocket.MessageBinary), hangUp, cancel)
	if origin := r.Header.Get("Origin"); origin != "" {
		nc = browserOriginConn{Conn: nc, origin: origin, own: originIsOwn(origin, r.Host)}
	}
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
//
// When the station closes its end, hangUp must close ws the polite way: take in
// what the peer still sends until it answers the close. The station's last record
// may be the refusal of the peer's key, and closing with unread bytes makes the
// peer's system throw that record away, so a browser would report a station it
// cannot reach instead of a refused key.
func pipedConn(ws net.Conn, hangUp func(), cancel context.CancelFunc) net.Conn {
	a, b := net.Pipe()
	sent := make(chan struct{})
	go func() {
		_, err := io.Copy(b, ws)
		b.Close()
		if errors.Is(err, io.ErrClosedPipe) {
			<-sent // the station closed its end: cancel would cut hangUp short
		}
		cancel()
	}()
	go func() {
		defer close(sent)
		buf := make([]byte, 64<<10)
		_, _ = io.CopyBuffer(ws, b, buf)
		hangUp()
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

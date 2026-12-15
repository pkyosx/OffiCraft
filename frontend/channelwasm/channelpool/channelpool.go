// Package channelpool sends a browser's requests over the connections it keeps
// open to the encrypted channel.
package channelpool

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptrace"
	"sync"
	"sync/atomic"
	"time"

	"channelwasm/channelclient"
)

const (
	// DialTimeout covers opening a connection and its handshake, counted from
	// its turn to open.
	DialTimeout = 15 * time.Second

	// MaxHTTP1Conns bounds how many requests run at once on a station that
	// speaks only HTTP/1.1: there a request takes a connection for itself, and
	// every open tab's event stream holds one for as long as the tab is open.
	// With all of them held by event streams, every other request of the browser
	// waits forever.
	MaxHTTP1Conns = 16

	// A connection that died silently sends nothing: ping when no frame arrived
	// for PingAfter, and drop the connection when PingTimeout passes without an
	// answer. Every request on it fails then.
	PingAfter   = 15 * time.Second
	PingTimeout = 10 * time.Second

	// StreamReceiveWindow is what one download may have on its way. All of it
	// sits in front of the next small answer on the same connection; it also caps
	// one download at this much per round trip.
	StreamReceiveWindow = 1536 << 10 // net/http documents: less than 4 MiB

	// maxRepeats bounds how often a GET or HEAD is sent again after its
	// connection died.
	maxRepeats = 2
	// maxSwitches bounds how often one request starts over because the station
	// turned out to speak the other HTTP version.
	maxSwitches = 2

	// The station drops an HTTP/2 connection that says nothing for ten seconds.
	spareLifetime = 5 * time.Second

	lastWordTimeout = time.Second
)

// Transport sends every request on one HTTP/2 connection, opening another only
// when the station's limit of requests at once is reached. A station that speaks
// only HTTP/1.1 gets up to MaxHTTP1Conns connections instead. It asks again with
// every connection it opens, so a station that changes version while the browser
// stays open is followed.
type Transport struct {
	open      func(context.Context) (net.Conn, error)
	handshake func(context.Context, net.Conn) (net.Conn, error)
	h2, h1    *http.Transport

	// turn: a browser opens WebSockets to one host one after another, so an open
	// that started its timeout while still waiting for its turn would fail
	// whenever the ones ahead are slow. Handshakes do not wait for each other;
	// queueing them too would slow down the first seconds of a page.
	turn chan struct{}

	mu       sync.Mutex
	useHTTP1 bool
	spare    net.Conn // opened for one protocol, negotiated the other
	spareAt  time.Time
	failures int
	failure  error
}

// errOtherProtocol: nothing was sent yet, the request starts over.
var errOtherProtocol = errors.New("the station speaks the other HTTP version")

// failuresSeenKey carries how many failures there were when a request started.
type failuresSeenKey struct{}

func NewTransport(
	open func(context.Context) (net.Conn, error),
	handshake func(context.Context, net.Conn) (net.Conn, error),
) *Transport {
	t := &Transport{open: open, handshake: handshake, turn: make(chan struct{}, 1)}
	base := func(h2 bool, maxConns int) *http.Transport {
		return &http.Transport{
			DialTLSContext:     func(ctx context.Context, _, _ string) (net.Conn, error) { return t.dial(ctx, h2) },
			DisableCompression: true,
			// A tunnel that died silently (no close frame) would otherwise hang an
			// HTTP/1.1 request forever. The event stream sends its headers at once.
			ResponseHeaderTimeout: 60 * time.Second,
			IdleConnTimeout:       5 * time.Minute,
			MaxIdleConnsPerHost:   maxConns,
			MaxConnsPerHost:       maxConns,
		}
	}
	t.h1 = base(false, MaxHTTP1Conns)
	// 1: net/http opens one connection per request until it knows that they can
	// share one. A connection that is full does not count towards the limit.
	t.h2 = base(true, 1)
	t.h2.HTTP2 = &http.HTTP2Config{
		SendPingTimeout:           PingAfter,
		PingTimeout:               PingTimeout,
		MaxReceiveBufferPerStream: StreamReceiveWindow,
	}
	// 🔴 "Unencrypted" is net/http's name for "speak HTTP/2 on whatever connection
	// the dial returns"; this one is inside TLS already. SetHTTP2 works only on a
	// bare *tls.Conn, which would lose the station's refusal of this browser's
	// key. net/http documents the option for http:// URLs only, but those would
	// make the station see a request without TLS and refuse it.
	t.h2.Protocols = new(http.Protocols)
	t.h2.Protocols.SetUnencryptedHTTP2(true)
	return t
}

func (t *Transport) CloseIdleConnections() {
	t.mu.Lock()
	t.dropSpare()
	t.mu.Unlock()
	t.h2.CloseIdleConnections()
	t.h1.CloseIdleConnections()
}

func (t *Transport) RoundTrip(req *http.Request) (*http.Response, error) {
	for repeats, switches := 0, 0; ; {
		var used *conn
		ctx := httptrace.WithClientTrace(req.Context(), &httptrace.ClientTrace{
			GotConn: func(info httptrace.GotConnInfo) { used, _ = info.Conn.(*conn) },
		})
		t.mu.Lock()
		ctx = context.WithValue(ctx, failuresSeenKey{}, t.failures)
		h2 := !t.useHTTP1
		t.mu.Unlock()
		tr := t.h1
		if h2 {
			tr = t.h2
		}
		resp, err := tr.RoundTrip(req.WithContext(ctx))
		if err == nil {
			return resp, nil
		}
		if used != nil {
			// net/http reports some refused connections in words of its own.
			if refusal := used.refusal(); refusal != nil {
				return nil, refusal
			}
		}
		switch {
		case req.Context().Err() != nil:
			return nil, err
		case errors.Is(err, errOtherProtocol) && switches < maxSwitches:
			switches++
		case h2 && repeats < maxRepeats && connectionDied(err) &&
			(req.Method == http.MethodGet || req.Method == http.MethodHead):
			// net/http does this itself on HTTP/1.1. Never for a request that
			// writes: the station may already have acted on it.
			repeats++
		default:
			return nil, err
		}
		if req.Body != nil && req.Body != http.NoBody {
			if req.GetBody == nil {
				return nil, err
			}
			body, bodyErr := req.GetBody()
			if bodyErr != nil {
				return nil, err
			}
			req = req.Clone(req.Context())
			req.Body = body
		}
	}
}

// connectionDied tells an open connection that broke apart from one that did
// not open (a channelclient.Failure) and from a station that took too long.
func connectionDied(err error) bool {
	var f *channelclient.Failure
	var timeout net.Error
	return !errors.As(err, &f) && !errors.Is(err, errOtherProtocol) &&
		!(errors.As(err, &timeout) && timeout.Timeout())
}

// dial returns a connection that speaks HTTP/2 (h2) or HTTP/1.1 (!h2), or
// errOtherProtocol.
func (t *Transport) dial(ctx context.Context, h2 bool) (net.Conn, error) {
	select {
	case t.turn <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	release := sync.OnceFunc(func() { <-t.turn })
	defer release()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if c, err := t.settled(ctx, h2); c != nil || err != nil {
		return c, err
	}

	ctx, cancel := context.WithTimeout(ctx, DialTimeout)
	defer cancel()
	raw, err := t.open(ctx)
	if err != nil {
		return nil, t.dialFailed(ctx, h2, err)
	}
	release()
	c, err := t.handshake(ctx, raw)
	if err != nil {
		return nil, t.dialFailed(ctx, h2, err)
	}
	return t.keep(c, h2)
}

// settled answers a dial from what happened while it waited for its turn.
func (t *Transport) settled(ctx context.Context, h2 bool) (net.Conn, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if seen, ok := ctx.Value(failuresSeenKey{}).(int); ok && t.failures != seen {
		return nil, t.failure
	}
	if h2 == t.useHTTP1 {
		return nil, errOtherProtocol
	}
	if t.spare == nil {
		return nil, nil
	}
	if time.Since(t.spareAt) > spareLifetime {
		t.dropSpare()
		return nil, nil
	}
	c := t.spare
	t.spare = nil
	return c, nil
}

// dropSpare needs t.mu held. Closing can wait for the far end, hence the go.
func (t *Transport) dropSpare() {
	if t.spare != nil {
		go t.spare.Close()
		t.spare = nil
	}
}

// dialFailed makes a failure the answer of every request that was already
// waiting: one after another, the last of a page's requests would hang for
// minutes. On HTTP/1.1 only a station that does not answer counts; a connection
// it turned away fails alone, as each request wanted a connection of its own.
func (t *Transport) dialFailed(ctx context.Context, h2 bool, err error) error {
	switch ctx.Err() {
	case context.Canceled: // nobody waits for this connection any more
	case context.DeadlineExceeded:
		t.noteFailure(err)
	default:
		if h2 {
			t.noteFailure(err)
		}
	}
	return err
}

func (t *Transport) noteFailure(err error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.failures++
	t.failure = err
}

// keep hands c to the dial that opened it, or, when the station chose the other
// HTTP version, to the next dial for that one.
func (t *Transport) keep(c net.Conn, h2 bool) (net.Conn, error) {
	tc, ok := c.(interface{ ConnectionState() tls.ConnectionState })
	if !ok {
		go c.Close()
		return nil, fmt.Errorf("channel connection of type %T does not tell its protocol", c)
	}
	speaksH2 := tc.ConnectionState().NegotiatedProtocol == "h2"
	kept := &conn{Conn: c, h2: speaksH2, refused: t.noteFailure, readEnded: make(chan struct{})}
	t.mu.Lock()
	defer t.mu.Unlock()
	changed := t.useHTTP1 == speaksH2
	if changed {
		t.useHTTP1 = !speaksH2
		t.dropSpare()
	}
	if speaksH2 == h2 {
		return kept, nil
	}
	if changed {
		t.spare, t.spareAt = kept, time.Now()
	} else {
		go c.Close()
	}
	return nil, errOtherProtocol
}

// conn remembers that the station refused this browser's key on it.
type conn struct {
	net.Conn
	h2      bool
	refused func(error)

	readStarted atomic.Bool
	endOnce     sync.Once
	readEnded   chan struct{}
	readErr     error // set before readEnded closes
}

func (c *conn) Read(p []byte) (int, error) {
	c.readStarted.Store(true)
	n, err := c.Conn.Read(p)
	if err != nil {
		c.endOnce.Do(func() {
			if channelclient.KindOf(err) == channelclient.KeyRefused {
				c.refused(err)
			}
			c.readErr = err
			close(c.readEnded)
		})
	}
	return n, err
}

// Write fails with the station's refusal when that is why it fails: the refusal
// comes just before the station hangs up, and a write can notice the hang-up
// first. net/http starts reading an HTTP/2 connection only after a write to it
// worked, so the refusal would never be read.
func (c *conn) Write(p []byte) (int, error) {
	n, err := c.Conn.Write(p)
	if err != nil {
		if c.h2 && !c.readStarted.Load() {
			go func() { _, _ = c.Read(make([]byte, 1)) }()
		}
		select {
		case <-c.readEnded:
		case <-time.After(lastWordTimeout):
		}
		if refusal := c.refusal(); refusal != nil {
			return n, refusal
		}
	}
	return n, err
}

func (c *conn) refusal() error {
	select {
	case <-c.readEnded:
		if channelclient.KindOf(c.readErr) == channelclient.KeyRefused {
			return c.readErr
		}
	default:
	}
	return nil
}

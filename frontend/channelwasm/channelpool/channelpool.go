// Package channelpool holds the connections a browser keeps open to the
// encrypted channel.
package channelpool

import (
	"context"
	"net"
	"net/http"
	"sync"
	"time"
)

const (
	// MaxConns bounds how many requests run at once: the channel speaks
	// HTTP/1.1, so a request takes a connection for itself, and every open tab's
	// event stream holds one for as long as the tab is open. With all of them
	// held by event streams, every other request of the browser waits forever.
	MaxConns = 16

	DialTimeout = 15 * time.Second
)

// NewTransport opens one connection at a time, because a browser opens
// WebSockets to one host one after another: an open that started its timeout
// while still waiting for its turn would fail whenever the ones ahead are slow.
// When an open times out, the ones waiting behind it fail with it: the station is
// not answering, and timing out one after another would keep the last request
// hanging for minutes.
// Handshakes do not wait for each other; queueing them too would slow down the
// first seconds of a page.
func NewTransport(
	open func(context.Context) (net.Conn, error),
	handshake func(context.Context, net.Conn) (net.Conn, error),
) *http.Transport {
	q := openQueue{turn: make(chan struct{}, 1), timedOut: make(chan struct{})}
	return &http.Transport{
		DialTLSContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			if err := q.wait(ctx); err != nil {
				return nil, err
			}
			ctx, cancel := context.WithTimeout(ctx, DialTimeout)
			defer cancel()
			c, err := open(ctx)
			q.done(ctx.Err() == context.DeadlineExceeded && err != nil)
			if err != nil {
				return nil, err
			}
			return handshake(ctx, c)
		},
		ForceAttemptHTTP2:  false,
		DisableCompression: true,
		// A tunnel that died silently (no close frame) would otherwise hang a
		// request forever. The event stream sends its headers at once.
		ResponseHeaderTimeout: 60 * time.Second,
		IdleConnTimeout:       5 * time.Minute,
		MaxIdleConnsPerHost:   MaxConns,
		MaxConnsPerHost:       MaxConns,
	}
}

type openQueue struct {
	turn chan struct{}

	mu       sync.Mutex
	timedOut chan struct{} // closed, and replaced, when an open times out
}

func (q *openQueue) wait(ctx context.Context) error {
	q.mu.Lock()
	timedOut := q.timedOut
	q.mu.Unlock()
	select {
	case q.turn <- struct{}{}:
		return nil
	case <-timedOut:
		return context.DeadlineExceeded
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (q *openQueue) done(timedOut bool) {
	if timedOut {
		q.mu.Lock()
		close(q.timedOut)
		q.timedOut = make(chan struct{})
		q.mu.Unlock()
	}
	<-q.turn
}

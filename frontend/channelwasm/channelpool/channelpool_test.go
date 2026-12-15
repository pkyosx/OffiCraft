package channelpool

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

func TestNewTransport(t *testing.T) {
	t.Run("sixteen requests run at once and the seventeenth gets the first connection that frees up", func(t *testing.T) {
		started := make(chan struct{}, 17)
		release := make(chan struct{})
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			started <- struct{}{}
			<-release
			fmt.Fprint(w, "ok")
		}))
		defer srv.Close()
		// Close waits for the requests still held.
		finish := sync.OnceFunc(func() { close(release) })
		defer finish()
		tr := NewTransport(func(ctx context.Context) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "tcp", srv.Listener.Addr().String())
		}, ready)
		defer tr.CloseIdleConnections()

		codes := make(chan string, 17)
		for range 17 {
			go func() { codes <- get(tr) }()
		}
		for i := range 16 {
			select {
			case <-started:
			case <-time.After(5 * time.Second):
				t.Fatalf("only %d requests were running at once, want 16", i)
			}
		}
		select {
		case <-started:
			t.Fatal("a seventeenth request was running while sixteen were still open")
		case <-time.After(200 * time.Millisecond):
		}
		release <- struct{}{}
		select {
		case <-started:
		case <-time.After(5 * time.Second):
			t.Fatal("the seventeenth request did not start after one finished")
		}
		finish()
		for range 17 {
			if got := <-codes; got != "200" {
				t.Errorf("request: got %s, want 200", got)
			}
		}
	})

	t.Run("connections open one at a time, and waiting for a turn does not use up the fifteen seconds to open", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			var mu sync.Mutex
			opening, most := 0, 0
			tr := NewTransport(func(ctx context.Context) (net.Conn, error) {
				mu.Lock()
				opening++
				most = max(most, opening)
				mu.Unlock()
				defer func() { mu.Lock(); opening--; mu.Unlock() }()
				select {
				case <-time.After(10 * time.Second):
				case <-ctx.Done():
					return nil, ctx.Err()
				}
				return heldConn(), nil
			}, ready)
			start := time.Now()
			errs := make(chan error, 3)
			for range 3 {
				go func() {
					_, err := tr.DialTLSContext(t.Context(), "tcp", "station:443")
					errs <- err
				}()
			}
			for range 3 {
				if err := <-errs; err != nil {
					t.Errorf("open: %v", err)
				}
			}
			if took := time.Since(start); took != 30*time.Second || most != 1 {
				t.Errorf("three connections of 10s each: took %v with %d opening at once, want 30s and 1", took, most)
			}
		})
	})

	t.Run("the next connection opens while the one before it is still shaking hands", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			tr := NewTransport(func(context.Context) (net.Conn, error) {
				time.Sleep(time.Second)
				return heldConn(), nil
			}, func(_ context.Context, c net.Conn) (net.Conn, error) {
				time.Sleep(4 * time.Second)
				return c, nil
			})
			start := time.Now()
			errs := make(chan error, 3)
			for range 3 {
				go func() {
					_, err := tr.DialTLSContext(t.Context(), "tcp", "station:443")
					errs <- err
				}()
			}
			for range 3 {
				if err := <-errs; err != nil {
					t.Errorf("open: %v", err)
				}
			}
			if took := time.Since(start); took != 7*time.Second {
				t.Errorf("three connections, 1s to open and 4s to shake hands: took %v, want 7s", took)
			}
		})
	})

	t.Run("while the station does not answer, the connections waiting for their turn fail together after fifteen seconds, and the next one opens", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			answering := false
			tr := NewTransport(func(ctx context.Context) (net.Conn, error) {
				if !answering {
					<-ctx.Done()
					return nil, ctx.Err()
				}
				return heldConn(), nil
			}, ready)
			start := time.Now()
			errs := make(chan error, 16)
			for range 16 {
				go func() {
					_, err := tr.DialTLSContext(t.Context(), "tcp", "station:443")
					errs <- err
				}()
			}
			for i := range 16 {
				err := <-errs
				if took := time.Since(start); err != context.DeadlineExceeded || took != 15*time.Second {
					t.Errorf("connection %d: got %v after %v, want %v after 15s", i+1, err, took, context.DeadlineExceeded)
				}
			}
			answering = true
			if _, err := tr.DialTLSContext(t.Context(), "tcp", "station:443"); err != nil {
				t.Errorf("once the station answers: %v", err)
			}
		})
	})

	t.Run("a connection the station turns away fails alone", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			turnedAway := errors.New("turned away")
			calls := 0
			tr := NewTransport(func(context.Context) (net.Conn, error) {
				calls++
				time.Sleep(time.Second)
				if calls == 1 {
					return nil, turnedAway
				}
				return heldConn(), nil
			}, ready)
			errs := make(chan error, 3)
			for range 3 {
				go func() {
					_, err := tr.DialTLSContext(t.Context(), "tcp", "station:443")
					errs <- err
				}()
			}
			got := []error{<-errs, <-errs, <-errs}
			if got[0] != turnedAway || got[1] != nil || got[2] != nil {
				t.Errorf("got %v, want the first turned away and the other two open", got)
			}
		})
	})

	t.Run("a connection that does not open in fifteen seconds fails and lets the next one open", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			calls := 0
			tr := NewTransport(func(ctx context.Context) (net.Conn, error) {
				calls++
				if calls == 1 {
					<-ctx.Done()
					return nil, ctx.Err()
				}
				return heldConn(), nil
			}, ready)
			start := time.Now()
			_, err := tr.DialTLSContext(t.Context(), "tcp", "station:443")
			if err != context.DeadlineExceeded || time.Since(start) != 15*time.Second {
				t.Errorf("stuck connection: got %v after %v, want %v after 15s", err, time.Since(start), context.DeadlineExceeded)
			}
			if _, err := tr.DialTLSContext(t.Context(), "tcp", "station:443"); err != nil {
				t.Errorf("the next connection: %v", err)
			}
		})
	})
}

func get(tr *http.Transport) string {
	req, err := http.NewRequest(http.MethodGet, "https://station/", nil)
	if err != nil {
		return err.Error()
	}
	resp, err := tr.RoundTrip(req)
	if err != nil {
		return err.Error()
	}
	defer resp.Body.Close()
	return fmt.Sprint(resp.StatusCode)
}

func ready(_ context.Context, c net.Conn) (net.Conn, error) { return c, nil }

func heldConn() net.Conn {
	c, _ := net.Pipe()
	return c
}

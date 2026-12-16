package channelpool

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"channelwasm/channelclient"
)

var (
	today  = []string{"h2", "http/1.1"}
	before = []string{"http/1.1"}
)

func TestTransportRoundTrip(t *testing.T) {
	t.Run("the 27 requests of a page that just opened all run at once on one connection, inside TLS", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			s, tr := newStation(t, today)
			s.openTakes = time.Second
			together := s.heldUntil(27)
			s.handle(func(w http.ResponseWriter, r *http.Request) {
				together(r)
				fmt.Fprintf(w, "%s tls=%v", r.Proto, r.TLS != nil)
			})
			for _, got := range atOnce(27, func(int) string { return call(tr, "GET", "") }) {
				if got != "200 HTTP/2.0 tls=true" {
					t.Errorf("got %s, want 200 HTTP/2.0 tls=true", got)
				}
			}
			if n := s.opens.Load(); n != 1 {
				t.Errorf("opened %d connections, want 1", n)
			}
		})
	})

	t.Run("more requests at once than the station takes on one connection all run, on further connections", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			s, tr := newStation(t, today)
			s.srv.HTTP2 = &http.HTTP2Config{MaxConcurrentStreams: 10}
			together := s.heldUntil(25)
			s.handle(func(_ http.ResponseWriter, r *http.Request) { together(r) })
			for _, got := range atOnce(25, func(int) string { return call(tr, "GET", "") }) {
				if got != "200 " {
					t.Errorf("got %s, want 200", got)
				}
			}
			// 3 hold them all. A new connection takes more than its limit until the
			// station has told it, which can cost a few extra.
			if n := s.opens.Load(); n < 3 || n > 6 {
				t.Errorf("opened %d connections, want 3 to 6", n)
			}
		})
	})

	t.Run("when the connection breaks, a waiting GET or HEAD is answered on a new one, and a waiting POST fails having reached the station once", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			s, tr := newStation(t, today)
			arrived := s.count()
			broken := false
			s.handle(func(_ http.ResponseWriter, r *http.Request) {
				body, _ := io.ReadAll(r.Body)
				arrived(r.Method + " " + string(body))
				if !broken {
					<-r.Context().Done()
				}
			})
			got := make(chan string, 3)
			for _, method := range []string{"GET", "HEAD", "POST"} {
				go func() { got <- method + " " + call(tr, method, "x") }()
			}
			synctest.Wait()
			broken = true
			s.breakConnections()
			answers := []string{<-got, <-got, <-got}
			slices.Sort(answers)
			want := []string{"GET 200 ", "HEAD 200 ", "POST unreachable: unexpected EOF"}
			if !slices.Equal(answers, want) {
				t.Errorf("got %q, want %q", answers, want)
			}
			if n := arrived(""); n != "GET x=2 HEAD x=2 POST x=1" {
				t.Errorf("reached the station: %s, want GET x=2 HEAD x=2 POST x=1", n)
			}
			if got := call(tr, "POST", "x"); got != "200 " {
				t.Errorf("the next POST: got %s, want 200", got)
			}
		})
	})

	t.Run("a GET whose connection breaks every time is sent three times, then fails", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			s, tr := newStation(t, today)
			arrived := s.count()
			s.handle(func(_ http.ResponseWriter, r *http.Request) {
				arrived(r.Method)
				s.breakConnections()
			})
			if got := call(tr, "GET", ""); got != "unreachable: unexpected EOF" {
				t.Errorf("got %s, want unreachable: unexpected EOF", got)
			}
			if n := arrived(""); n != "GET=3" {
				t.Errorf("reached the station: %s, want GET=3", n)
			}
		})
	})

	t.Run("a GET the station leaves without an answer fails after a minute, having been sent once", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			s, tr := newStation(t, today)
			arrived := s.count()
			s.handle(func(_ http.ResponseWriter, r *http.Request) {
				arrived(r.Method)
				<-r.Context().Done()
			})
			start := time.Now()
			got := call(tr, "GET", "")
			if took := time.Since(start); got != "unreachable: http2: timeout awaiting response headers" || took != time.Minute {
				t.Errorf("got %s after %v, want a timeout awaiting the response after 1m", got, took)
			}
			if n := arrived(""); n != "GET=1" {
				t.Errorf("reached the station: %s, want GET=1", n)
			}
		})
	})

	t.Run("a line that goes silent fails its requests in a bounded time, and requests work again once it is back", func(t *testing.T) {
		const noOpen = "unreachable: websocket: context deadline exceeded"
		for _, c := range []struct {
			name, method string
			speaks       []string
			want         string
			after        time.Duration
		}{
			{"HTTP/2, POST", "POST", today, "unreachable: http2: client connection lost", 25 * time.Second},
			// 25 s to notice, 15 s for the new connection that does not open.
			{"HTTP/2, GET", "GET", today, noOpen, 40 * time.Second},
			{"HTTP/1.1, POST", "POST", before, "unreachable: net/http: timeout awaiting response headers", time.Minute},
		} {
			t.Run(c.name, func(t *testing.T) {
				synctest.Test(t, func(t *testing.T) {
					s, tr := newStation(t, c.speaks)
					if got := call(tr, "GET", ""); got != "200 " {
						t.Fatalf("before: got %s, want 200", got)
					}
					s.lineSilent.Store(true)
					start := time.Now()
					got := call(tr, c.method, "x")
					if took := time.Since(start); got != c.want || took != c.after {
						t.Errorf("got %s after %v, want %s after %v", got, took, c.want, c.after)
					}
					s.breakConnections()
					s.lineSilent.Store(false)
					if got := call(tr, "POST", "x"); got != "200 " {
						t.Errorf("once the line is back: got %s, want 200", got)
					}
				})
			})
		}
	})

	t.Run("while the station does not answer, the 27 requests of a page fail together after fifteen seconds with the same reason, and the next one works once it answers", func(t *testing.T) {
		for _, c := range []struct {
			name   string
			speaks []string
			silent func(*station) *atomic.Bool
			want   string
			opens  int32
		}{
			{"the connection does not open", today, func(s *station) *atomic.Bool { return &s.lineSilent }, "unreachable: websocket: context deadline exceeded", 1},
			{"the handshake gets no answer", today, func(s *station) *atomic.Bool { return &s.handshakeSilent },
				"unreachable: encrypted channel handshake failed: context deadline exceeded", 1},
			{"HTTP/1.1, the connection does not open", before, func(s *station) *atomic.Bool { return &s.lineSilent }, "unreachable: websocket: context deadline exceeded", 1},
			{"HTTP/1.1, the handshake gets no answer", before, func(s *station) *atomic.Bool { return &s.handshakeSilent },
				"unreachable: encrypted channel handshake failed: context deadline exceeded", 16},
		} {
			t.Run(c.name, func(t *testing.T) {
				synctest.Test(t, func(t *testing.T) {
					s, tr := newStation(t, c.speaks)
					call(tr, "GET", "")
					s.breakConnections()
					synctest.Wait()
					s.opens.Store(0)
					c.silent(s).Store(true)
					start := time.Now()
					for _, got := range atOnce(27, func(int) string { return call(tr, "GET", "") }) {
						if got != c.want {
							t.Errorf("got %s, want %s", got, c.want)
						}
					}
					if took, n := time.Since(start), s.opens.Load(); took != 15*time.Second || n != c.opens {
						t.Errorf("the last one failed after %v, with %d connections tried; want 15s and %d", took, n, c.opens)
					}
					c.silent(s).Store(false)
					if got := call(tr, "POST", "x"); got != "200 " {
						t.Errorf("once the station answers: got %s, want 200", got)
					}
				})
			})
		}
	})

	t.Run("a key the station does not accept is reported as refused to every request", func(t *testing.T) {
		const refused = "key_refused: the station refused this browser's key: remote error: tls: bad certificate"
		for _, c := range []struct {
			name   string
			speaks []string
			// between the handshake and the first request, long enough for the
			// station to have refused and hung up
			pause time.Duration
			opens int32
		}{
			{"HTTP/2", today, 0, 1},
			{"HTTP/2, the station hung up before the first request", today, 100 * time.Millisecond, 1},
			{"HTTP/1.1", before, 0, 16},
			{"HTTP/1.1, the station hung up before the first request", before, 100 * time.Millisecond, 16},
		} {
			t.Run(c.name, func(t *testing.T) {
				synctest.Test(t, func(t *testing.T) {
					s, tr := newStation(t, c.speaks)
					call(tr, "GET", "")
					s.breakConnections()
					synctest.Wait()
					s.opens.Store(0)
					s.openTakes, s.handshakePause = time.Second, c.pause
					s.refuses.Store(true)
					for i, got := range atOnce(30, func(i int) string { return call(tr, []string{"GET", "POST"}[i%2], "x") }) {
						if got != refused {
							t.Errorf("request %d: got %s, want %s", i, got, refused)
						}
					}
					if n := s.opens.Load(); n > c.opens {
						t.Errorf("opened %d connections, want at most %d", n, c.opens)
					}
				})
			})
		}

		t.Run("HTTP/2, on a connection opened for a request that was given up", func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				s, tr := newStation(t, today)
				s.openTakes = time.Second
				s.refuses.Store(true)
				ctx, cancel := context.WithCancel(t.Context())
				time.AfterFunc(500*time.Millisecond, cancel)
				callWith(ctx, tr, "GET", "")
				time.Sleep(time.Second)
				if got := call(tr, "POST", "x"); got != refused {
					t.Errorf("got %s, want %s", got, refused)
				}
			})
		})
	})

	t.Run("a station with another key than the remembered one is reported to every request as a server key mismatch", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			s, tr := newStation(t, today)
			s.key = newIdentity(t)
			for _, got := range atOnce(5, func(int) string { return call(tr, "GET", "") }) {
				if !strings.HasPrefix(got, "server_key_mismatch: server identity mismatch") {
					t.Errorf("got %s, want server_key_mismatch", got)
				}
			}
		})
	})

	t.Run("a station that changes version under an open page answers the requests after it, each reaching it once with its body", func(t *testing.T) {
		for _, c := range []struct {
			name         string
			first, later []string
			want         string
		}{
			{"upgraded", before, today, "200 HTTP/2.0 hello"},
			{"rolled back", today, before, "200 HTTP/1.1 hello"},
		} {
			t.Run(c.name, func(t *testing.T) {
				synctest.Test(t, func(t *testing.T) {
					s, tr := newStation(t, c.first)
					arrived := s.count()
					s.handle(func(w http.ResponseWriter, r *http.Request) {
						arrived(r.Method)
						body, _ := io.ReadAll(r.Body)
						fmt.Fprintf(w, "%s %s", r.Proto, body)
					})
					atOnce(20, func(int) string { return call(tr, "GET", "") })
					synctest.Wait()
					s.speaks = c.later
					s.breakConnections()
					synctest.Wait()
					for _, got := range atOnce(20, func(int) string { return call(tr, "POST", "hello") }) {
						if got != c.want {
							t.Errorf("got %s, want %s", got, c.want)
						}
					}
					if n := arrived(""); n != "GET=20 POST=20" {
						t.Errorf("reached the station: %s, want GET=20 POST=20", n)
					}
				})
			})
		}
	})

	t.Run("a request given up while the station's version was being found out does not spoil one sent a minute later", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			s, tr := newStation(t, before)
			call(tr, "GET", "")
			s.speaks = today
			s.breakConnections()
			synctest.Wait()
			s.openTakes = time.Second
			ctx, cancel := context.WithCancel(t.Context())
			time.AfterFunc(500*time.Millisecond, cancel)
			callWith(ctx, tr, "GET", "")
			time.Sleep(time.Minute)
			if got := call(tr, "POST", "x"); got != "200 " {
				t.Errorf("got %s, want 200", got)
			}
		})
	})

	t.Run("while a large download fills a slow line, a small request is answered within half a second", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			s, tr := newStation(t, today)
			s.handle(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/download" {
					_, _ = w.Write(make([]byte, 20<<20))
				}
			})
			s.bytesPerSecond = 2.5e6
			req, _ := http.NewRequest("GET", "https://station/download", nil)
			resp, err := tr.RoundTrip(req)
			if err != nil {
				t.Fatal(err)
			}
			done := make(chan int64)
			go func() {
				n, _ := io.Copy(io.Discard, resp.Body)
				done <- n
			}()
			time.Sleep(2 * time.Second)
			start := time.Now()
			got := call(tr, "GET", "")
			if took := time.Since(start); got != "200 " || took > 500*time.Millisecond {
				t.Errorf("got %s after %v, want 200 within 500ms", got, took)
			}
			if n := <-done; n != 20<<20 {
				t.Errorf("downloaded %d bytes, want %d", n, 20<<20)
			}
		})
	})

	t.Run("a 25 MiB download over a line with a 300 ms round trip takes at most eight seconds", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			s, tr := newStation(t, today)
			s.handle(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(make([]byte, 25<<20)) })
			s.oneWay = 150 * time.Millisecond
			call(tr, "HEAD", "")
			req, _ := http.NewRequest("GET", "https://station/download", nil)
			start := time.Now()
			resp, err := tr.RoundTrip(req)
			if err != nil {
				t.Fatal(err)
			}
			n, err := io.Copy(io.Discard, resp.Body)
			if took := time.Since(start); n != 25<<20 || err != nil || took > 8*time.Second {
				t.Errorf("got %d bytes, error %v, after %v; want %d within 8s", n, err, took, 25<<20)
			}
		})
	})

	t.Run("on HTTP/1.1 sixteen requests run at once and the seventeenth gets the first connection that frees up", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			s, tr := newStation(t, before)
			var running atomic.Int32
			release := make(chan struct{})
			s.handle(func(http.ResponseWriter, *http.Request) {
				running.Add(1)
				<-release
			})
			answers := make(chan string, 17)
			for range 17 {
				go func() { answers <- call(tr, "GET", "") }()
			}
			synctest.Wait()
			if n := running.Load(); n != 16 {
				t.Errorf("%d requests ran at once, want 16", n)
			}
			release <- struct{}{}
			synctest.Wait()
			if n := running.Load(); n != 17 {
				t.Errorf("after one finished %d requests had started, want 17", n)
			}
			close(release)
			for range 17 {
				if got := <-answers; got != "200 " {
					t.Errorf("got %s, want 200", got)
				}
			}
			if n := s.opens.Load(); n != 16 {
				t.Errorf("opened %d connections, want 16", n)
			}
		})
	})

	t.Run("on HTTP/1.1 connections open one at a time, and waiting for a turn does not use up the fifteen seconds to open", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			s, tr := newStation(t, before)
			s.openTakes = 10 * time.Second
			together := s.heldUntil(3)
			s.handle(func(_ http.ResponseWriter, r *http.Request) { together(r) })
			start := time.Now()
			for _, got := range atOnce(3, func(int) string { return call(tr, "GET", "") }) {
				if got != "200 " {
					t.Errorf("got %s, want 200", got)
				}
			}
			if took, most := time.Since(start), s.mostOpening.Load(); took != 30*time.Second || most != 1 {
				t.Errorf("three connections of 10s each: took %v with %d opening at once, want 30s and 1", took, most)
			}
		})
	})

	t.Run("on HTTP/1.1 the next connection opens while the one before it is still shaking hands", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			s, tr := newStation(t, before)
			s.openTakes, s.handshakeTakes = time.Second, 4*time.Second
			together := s.heldUntil(3)
			s.handle(func(_ http.ResponseWriter, r *http.Request) { together(r) })
			start := time.Now()
			atOnce(3, func(int) string { return call(tr, "GET", "") })
			// 5 s until the first handshake tells the version, then the other two
			// open at 6 s and 7 s.
			if took := time.Since(start); took != 11*time.Second {
				t.Errorf("three connections, 1s to open and 4s to shake hands: took %v, want 11s", took)
			}
		})
	})

	t.Run("on HTTP/1.1 a connection the station turns away fails alone", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			s, tr := newStation(t, before)
			call(tr, "GET", "")
			s.breakConnections()
			synctest.Wait()
			s.openTakes = time.Second
			s.turnsAway.Store(1)
			together := s.heldUntil(2)
			s.handle(func(_ http.ResponseWriter, r *http.Request) { together(r) })
			got := atOnce(3, func(int) string { return call(tr, "GET", "") })
			slices.Sort(got)
			if want := []string{"200 ", "200 ", "unreachable: websocket: turned away"}; !slices.Equal(got, want) {
				t.Errorf("got %q, want %q", got, want)
			}
		})
	})

	t.Run("on HTTP/1.1 a request given up while it waits for its turn opens no connection", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			s, tr := newStation(t, before)
			call(tr, "GET", "")
			s.breakConnections()
			synctest.Wait()
			s.opens.Store(0)
			s.openTakes = 10 * time.Second
			first := make(chan string)
			go func() { first <- call(tr, "GET", "") }()
			synctest.Wait()
			ctx, cancel := context.WithCancel(t.Context())
			second := make(chan string)
			go func() { second <- callWith(ctx, tr, "GET", "") }()
			synctest.Wait()
			cancel()
			if got := <-second; got != "unreachable: context canceled" {
				t.Errorf("the request given up: got %s", got)
			}
			tr.CloseIdleConnections()
			if got := <-first; got != "200 " {
				t.Errorf("the request ahead of it: got %s, want 200", got)
			}
			synctest.Wait()
			if n := s.opens.Load(); n != 1 {
				t.Errorf("opened %d connections, want 1", n)
			}
		})
	})
}

// station is the far end of the channel as channel_gateway.go builds it, reached
// through connections whose timing and failures a test sets. Everything is in
// memory, so it runs on synctest's clock.
type station struct {
	key    identity
	speaks []string
	srv    *http.Server
	ln     listener

	openTakes, handshakeTakes   time.Duration
	handshakePause              time.Duration // after the handshake
	bytesPerSecond              float64       // 0: unlimited
	oneWay                      time.Duration // how long the line takes to carry a byte
	lineSilent, handshakeSilent atomic.Bool
	refuses                     atomic.Bool
	turnsAway                   atomic.Int32 // how many of the next connections

	opens, opening, mostOpening atomic.Int32

	carriers sync.WaitGroup

	mu      sync.Mutex
	handler http.HandlerFunc
	ends    []net.Conn
}

func newStation(t *testing.T, speaks []string) (*station, *Transport) {
	t.Helper()
	s := &station{key: newIdentity(t), speaks: speaks, ln: listener{conns: make(chan net.Conn), closed: make(chan struct{})}}
	s.handle(func(http.ResponseWriter, *http.Request) {})
	s.srv = &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			s.mu.Lock()
			h := s.handler
			s.mu.Unlock()
			h(w, r)
		}),
		Protocols: new(http.Protocols),
		ErrorLog:  log.New(io.Discard, "", 0),
	}
	s.srv.Protocols.SetHTTP1(true)
	s.srv.Protocols.SetHTTP2(true)

	conf, err := channelclient.ClientConfig(s.key.spki, newIdentity(t).cert)
	if err != nil {
		t.Fatal(err)
	}
	tr := NewTransport(s.open, func(ctx context.Context, c net.Conn) (net.Conn, error) {
		time.Sleep(s.handshakeTakes)
		defer time.Sleep(s.handshakePause)
		return channelclient.Handshake(ctx, c, conf)
	})
	served := make(chan struct{})
	started := sync.OnceFunc(func() {
		go func() {
			defer close(served)
			_ = s.srv.Serve(&s.ln)
		}()
	})
	s.ln.start = started
	t.Cleanup(func() {
		tr.CloseIdleConnections()
		started()
		_ = s.srv.Close()
		s.breakConnections()
		<-served
		s.carriers.Wait()
	})
	return s, tr
}

func (s *station) handle(h http.HandlerFunc) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.handler = h
}

// heldUntil holds each request until n of them are running.
func (s *station) heldUntil(n int32) func(*http.Request) {
	var running atomic.Int32
	all := make(chan struct{})
	return func(r *http.Request) {
		if running.Add(1) == n {
			close(all)
		}
		select {
		case <-all:
		case <-r.Context().Done():
		}
	}
}

// count counts requests by name; called with "" it tells the counts.
func (s *station) count() func(name string) string {
	var mu sync.Mutex
	n := map[string]int{}
	return func(name string) string {
		mu.Lock()
		defer mu.Unlock()
		if name != "" {
			n[name]++
		}
		var out []string
		for name, c := range n {
			out = append(out, fmt.Sprintf("%s=%d", name, c))
		}
		slices.Sort(out)
		return strings.Join(out, " ")
	}
}

func (s *station) open(ctx context.Context) (net.Conn, error) {
	s.opens.Add(1)
	if now := s.opening.Add(1); now > s.mostOpening.Load() {
		s.mostOpening.Store(now)
	}
	defer s.opening.Add(-1)
	fail := func(err error) (net.Conn, error) {
		return nil, &channelclient.Failure{Kind: channelclient.Unreachable, Err: fmt.Errorf("websocket: %w", err)}
	}
	if s.lineSilent.Load() {
		<-ctx.Done()
		return fail(ctx.Err())
	}
	select {
	case <-time.After(s.openTakes):
	case <-ctx.Done():
		return fail(ctx.Err())
	}
	if s.turnsAway.Add(-1) >= 0 {
		return fail(errors.New("turned away"))
	}

	browser, browserFar := net.Pipe()
	far, farNear := net.Pipe()
	s.mu.Lock()
	s.ends = append(s.ends, browserFar, far, farNear)
	s.mu.Unlock()
	ws := &webSocket{Conn: browser}
	s.carriers.Go(func() { s.carry(browserFar, farNear) })
	s.carriers.Go(func() {
		defer ws.hungUp.Store(true)
		s.carry(farNear, browserFar)
	})
	s.ln.start()
	s.ln.accept(tls.Server(far, &tls.Config{
		MinVersion:   tls.VersionTLS13,
		Certificates: []tls.Certificate{s.key.cert},
		ClientAuth:   tls.RequireAnyClientCert,
		NextProtos:   s.speaks,
		VerifyConnection: func(tls.ConnectionState) error {
			if s.refuses.Load() {
				return errors.New("client key is revoked")
			}
			return nil
		},
	}))
	return ws, nil
}

// webSocket is a browser's: once the far end hung up it takes no more writes,
// while what came before is still there to read.
type webSocket struct {
	net.Conn
	hungUp atomic.Bool
}

func (w *webSocket) Write(p []byte) (int, error) {
	if w.hungUp.Load() {
		return 0, net.ErrClosed
	}
	return w.Conn.Write(p)
}

// carry moves bytes from one end to the other without making the sender wait,
// as a tunnel's buffers do.
func (s *station) carry(from, to net.Conn) {
	type sent struct {
		b  []byte
		at time.Time
	}
	buffered := make(chan sent, 1<<16)
	s.carriers.Go(func() {
		for m := range buffered {
			b := m.b
			time.Sleep(time.Until(m.at.Add(s.oneWay)))
			if s.bytesPerSecond > 0 {
				time.Sleep(time.Duration(float64(len(b)) / s.bytesPerSecond * float64(time.Second)))
			}
			if s.lineSilent.Load() || s.handshakeSilent.Load() {
				continue
			}
			_, _ = to.Write(b)
		}
		to.Close()
	})
	defer close(buffered)
	for {
		b := make([]byte, 16<<10)
		n, err := from.Read(b)
		if err != nil {
			return
		}
		buffered <- sent{b[:n], time.Now()}
	}
}

func (s *station) breakConnections() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, c := range s.ends {
		c.Close()
	}
	s.ends = nil
}

type listener struct {
	conns  chan net.Conn
	closed chan struct{}
	once   sync.Once
	start  func()
}

func (l *listener) accept(c net.Conn) {
	select {
	case l.conns <- c:
	case <-l.closed:
		c.Close()
	}
}

func (l *listener) Accept() (net.Conn, error) {
	select {
	case c := <-l.conns:
		return c, nil
	case <-l.closed:
		return nil, net.ErrClosed
	}
}
func (l *listener) Close() error   { l.once.Do(func() { close(l.closed) }); return nil }
func (l *listener) Addr() net.Addr { return &net.TCPAddr{} }

func atOnce(n int, do func(i int) string) []string {
	out := make([]string, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Go(func() { out[i] = do(i) })
	}
	wg.Wait()
	return out
}

// call tells the status and body answered, or the kind of failure and its text.
func call(tr *Transport, method, body string) string {
	return callWith(context.Background(), tr, method, body)
}

func callWith(ctx context.Context, tr *Transport, method, body string) string {
	var rb io.Reader
	if body != "" {
		rb = strings.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, "https://station/", rb)
	if err != nil {
		return err.Error()
	}
	resp, err := tr.RoundTrip(req)
	if err != nil {
		return fmt.Sprintf("%s: %v", channelclient.KindOf(err), err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		return err.Error()
	}
	return fmt.Sprintf("%d %s", resp.StatusCode, b)
}

type identity struct {
	spki []byte
	cert tls.Certificate
}

type pageKey struct{ ed25519.PrivateKey }

func (pageKey) Extractable() bool                 { return false }
func (k pageKey) Sign(msg []byte) ([]byte, error) { return ed25519.Sign(k.PrivateKey, msg), nil }

func newIdentity(t *testing.T) identity {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	spki, err := x509.MarshalPKIXPublicKey(priv.Public())
	if err != nil {
		t.Fatal(err)
	}
	signer, err := channelclient.NewSigner(pageKey{priv}, spki)
	if err != nil {
		t.Fatal(err)
	}
	cert, err := channelclient.ClientCertificate(signer)
	if err != nil {
		t.Fatal(err)
	}
	return identity{spki: spki, cert: cert}
}

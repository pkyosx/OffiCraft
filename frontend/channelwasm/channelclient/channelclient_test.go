package channelclient

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

type identity struct {
	priv ed25519.PrivateKey
	spki []byte
	cert tls.Certificate
}

// pageKey stands in for the page's WebCrypto key handle.
type pageKey struct {
	priv        ed25519.PrivateKey
	extractable bool
}

func (k pageKey) Extractable() bool               { return k.extractable }
func (k pageKey) Sign(msg []byte) ([]byte, error) { return ed25519.Sign(k.priv, msg), nil }

// newIdentity signs its certificate through Signer, the way the browser does.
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
	signer, err := NewSigner(pageKey{priv: priv}, spki)
	if err != nil {
		t.Fatal(err)
	}
	cert, err := ClientCertificate(signer)
	if err != nil {
		t.Fatal(err)
	}
	return identity{priv: priv, spki: spki, cert: cert}
}

// station answers one connection the way channel_gateway.go does: TLS 1.3,
// a client certificate required, and refused when its key is not accepted.
func station(t *testing.T, conn net.Conn, id identity, accepts func(spki []byte) bool) {
	t.Helper()
	stationServing(t, conn, id, accepts, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "station says hello")
	})
}

func stationServing(t *testing.T, conn net.Conn, id identity, accepts func(spki []byte) bool, handler http.HandlerFunc) {
	t.Helper()
	srv := tls.Server(conn, &tls.Config{
		MinVersion:   tls.VersionTLS13,
		Certificates: []tls.Certificate{id.cert},
		ClientAuth:   tls.RequireAnyClientCert,
		NextProtos:   []string{"http/1.1"},
		VerifyConnection: func(cs tls.ConnectionState) error {
			if !accepts(cs.PeerCertificates[0].RawSubjectPublicKeyInfo) {
				return errors.New("client key is revoked")
			}
			return nil
		},
	})
	go func() {
		defer srv.Close()
		if srv.Handshake() != nil {
			return
		}
		_ = http.Serve(&oneConn{c: srv}, handler)
	}()
}

type oneConn struct {
	c    net.Conn
	done bool
}

func (l *oneConn) Accept() (net.Conn, error) {
	if l.done {
		select {}
	}
	l.done = true
	return l.c, nil
}
func (l *oneConn) Close() error   { return nil }
func (l *oneConn) Addr() net.Addr { return &net.TCPAddr{} }

// get sends one request over a fresh loopback connection to a station, through
// the same transport shape main.go builds. Loopback rather than net.Pipe: an
// unbuffered pipe deadlocks when one side stops reading mid-handshake.
func get(t *testing.T, pinned []byte, browser identity, serve func(net.Conn)) (string, error) {
	t.Helper()
	conf, err := ClientConfig(pinned, browser.cert)
	if err != nil {
		t.Fatal(err)
	}
	tr := &http.Transport{
		DialTLSContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			ln, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				return nil, err
			}
			defer ln.Close()
			go func() {
				if server, err := ln.Accept(); err == nil {
					serve(server)
				}
			}()
			client, err := net.Dial("tcp", ln.Addr().String())
			if err != nil {
				return nil, err
			}
			return Handshake(ctx, client, conf)
		},
		DisableKeepAlives: true,
	}
	defer tr.CloseIdleConnections()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, "https://station/api/auth/status", nil)
	resp, err := tr.RoundTrip(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	return string(b), err
}

func TestAcceptedKeyAndPinnedServerGetAnAnswer(t *testing.T) {
	srv, browser := newIdentity(t), newIdentity(t)
	got, err := get(t, srv.spki, browser, func(c net.Conn) {
		station(t, c, srv, func([]byte) bool { return true })
	})
	if err != nil || got != "station says hello" {
		t.Fatalf("got (%q, %v), want the station's answer", got, err)
	}
}

func TestAStationWithAnotherKeyIsAServerKeyMismatch(t *testing.T) {
	pinned, impostor, browser := newIdentity(t), newIdentity(t), newIdentity(t)
	_, err := get(t, pinned.spki, browser, func(c net.Conn) {
		station(t, c, impostor, func([]byte) bool { return true })
	})
	if KindOf(err) != ServerKeyMismatch || !errors.Is(err, ErrServerIdentityMismatch) {
		t.Fatalf("got %v (kind %q), want %q", err, KindOf(err), ServerKeyMismatch)
	}
}

func TestTheVerifiedStationRefusingThisBrowsersKeyIsKeyRefused(t *testing.T) {
	srv, browser := newIdentity(t), newIdentity(t)
	_, err := get(t, srv.spki, browser, func(c net.Conn) {
		station(t, c, srv, func(spki []byte) bool { return !bytes.Equal(spki, browser.spki) })
	})
	if KindOf(err) != KeyRefused {
		t.Fatalf("got %v (kind %q), want %q", err, KindOf(err), KeyRefused)
	}
}

// Someone in between answers the ClientHello with a plaintext bad_certificate
// alert, before any server key was verified.
func TestAnAlertBeforeTheServerKeyIsVerifiedIsOnlyUnreachable(t *testing.T) {
	srv, browser := newIdentity(t), newIdentity(t)
	_, err := get(t, srv.spki, browser, func(c net.Conn) {
		go func() {
			defer c.Close()
			buf := make([]byte, 4096)
			_, _ = c.Read(buf)
			_, _ = c.Write([]byte{0x15, 0x03, 0x03, 0x00, 0x02, 0x02, 0x2a})
		}()
	})
	if KindOf(err) != Unreachable {
		t.Fatalf("got %v (kind %q), want %q", err, KindOf(err), Unreachable)
	}
}

// Someone in between relays an honest handshake, then answers the request
// with a plaintext bad_certificate alert of their own: it is not authenticated
// under the session key, so it says nothing about this browser's key.
func TestAnAlertInjectedAfterTheHandshakeIsOnlyUnreachable(t *testing.T) {
	srv, browser := newIdentity(t), newIdentity(t)
	_, err := get(t, srv.spki, browser, func(c net.Conn) {
		requested := make(chan struct{})
		toStation, fromRelay := loopbackPair(t)
		stationServing(t, toStation, srv, func([]byte) bool { return true }, func(http.ResponseWriter, *http.Request) {
			close(requested)
			select {}
		})
		var mu sync.Mutex
		go func() { _, _ = io.Copy(fromRelay, c) }()
		go func() {
			buf := make([]byte, 4096)
			for {
				n, err := fromRelay.Read(buf)
				mu.Lock()
				if n > 0 {
					_, _ = c.Write(buf[:n])
				}
				mu.Unlock()
				if err != nil {
					return
				}
			}
		}()
		go func() {
			<-requested
			mu.Lock()
			_, _ = c.Write([]byte{0x15, 0x03, 0x03, 0x00, 0x02, 0x02, 0x2a})
			_ = c.Close()
		}()
	})
	if err == nil || KindOf(err) != Unreachable || err.Error() != "local error: tls: bad record MAC" {
		t.Fatalf("got %v (kind %q), want %q: local error: tls: bad record MAC", err, KindOf(err), Unreachable)
	}
}

func loopbackPair(t *testing.T) (net.Conn, net.Conn) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	accepted := make(chan net.Conn, 1)
	go func() {
		c, _ := ln.Accept()
		accepted <- c
	}()
	dialed, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	return <-accepted, dialed
}

func TestAClosedPipeIsUnreachable(t *testing.T) {
	srv, browser := newIdentity(t), newIdentity(t)
	_, err := get(t, srv.spki, browser, func(c net.Conn) { _ = c.Close() })
	if KindOf(err) != Unreachable {
		t.Fatalf("got %v (kind %q), want %q", err, KindOf(err), Unreachable)
	}
}

func TestNewSignerRefusesAKeyThePageCouldExport(t *testing.T) {
	browser := newIdentity(t)
	if _, err := NewSigner(pageKey{priv: browser.priv, extractable: true}, browser.spki); err == nil || err.Error() != "refusing an extractable browser key" {
		t.Fatalf("extractable key: got %v, want the refusal", err)
	}
	s, err := NewSigner(pageKey{priv: browser.priv}, browser.spki)
	if err != nil || !bytes.Equal(s.Public().(ed25519.PublicKey), browser.priv.Public().(ed25519.PublicKey)) {
		t.Fatalf("non-extractable key: got (%v, %v), want the browser's public key", s.Public(), err)
	}
}

func TestTakeRefusal(t *testing.T) {
	long := `{"error":{"code":"forbidden","message":"not yours"}}` + strings.Repeat(" ", 5000)
	cases := []struct {
		name     string
		status   int
		body     string
		wantErr  string
		wantBody string
	}{
		{"the station refusing this browser's key", 403,
			`{"error":{"code":"forbidden","message":"channel client key refused: client key ck-1 is revoked"}}`,
			`{"error":{"code":"forbidden","message":"channel client key refused: client key ck-1 is revoked"}}`, ""},
		{"another 403 from the station", 403,
			`{"error":{"code":"forbidden","message":"this browser is waiting for approval on a device that has already joined"}}`,
			"", `{"error":{"code":"forbidden","message":"this browser is waiting for approval on a device that has already joined"}}`},
		{"a 403 longer than what is read to tell", 403, long, "", long},
		{"a 403 that is not JSON", 403, "not json", "", "not json"},
		{"the refusal's words under another status", 200,
			`{"error":{"message":"channel client key refused: x"}}`, "", `{"error":{"message":"channel client key refused: x"}}`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			resp := &http.Response{StatusCode: c.status, Body: io.NopCloser(strings.NewReader(c.body))}
			err := TakeRefusal(resp)
			if c.wantErr != "" {
				if err == nil || KindOf(err) != KeyRefused || err.Error() != c.wantErr {
					t.Fatalf("got %v (kind %q), want KeyRefused %q", err, KindOf(err), c.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("got %v, want the response handed over", err)
			}
			got, _ := io.ReadAll(resp.Body)
			if string(got) != c.wantBody {
				t.Fatalf("body handed over: got %q, want %q", got, c.wantBody)
			}
		})
	}
}

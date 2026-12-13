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
	"testing"
	"time"
)

type identity struct {
	priv ed25519.PrivateKey
	spki []byte
	cert tls.Certificate
}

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
	cert, err := ClientCertificate(priv)
	if err != nil {
		t.Fatal(err)
	}
	return identity{priv: priv, spki: spki, cert: cert}
}

// station answers one connection the way channel_gateway.go does: TLS 1.3,
// a client certificate required, and refused when its key is not accepted.
func station(t *testing.T, conn net.Conn, id identity, accepts func(spki []byte) bool) {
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
		_ = http.Serve(&oneConn{c: srv}, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, "station says hello")
		}))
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

func TestAClosedPipeIsUnreachable(t *testing.T) {
	srv, browser := newIdentity(t), newIdentity(t)
	_, err := get(t, srv.spki, browser, func(c net.Conn) { _ = c.Close() })
	if KindOf(err) != Unreachable {
		t.Fatalf("got %v (kind %q), want %q", err, KindOf(err), Unreachable)
	}
}

func TestBrowserPublicKeyRefusesAnExtractableKey(t *testing.T) {
	browser := newIdentity(t)
	if _, err := BrowserPublicKey(browser.spki, true); err == nil || err.Error() != "refusing an extractable browser key" {
		t.Fatalf("extractable key: got %v, want the refusal", err)
	}
	pub, err := BrowserPublicKey(browser.spki, false)
	if err != nil || !bytes.Equal(pub, browser.priv.Public().(ed25519.PublicKey)) {
		t.Fatalf("non-extractable key: got (%x, %v), want the browser's public key", pub, err)
	}
}

func TestRefusedResponse(t *testing.T) {
	cases := []struct {
		status int
		body   string
		want   bool
	}{
		{403, `{"error":{"code":"forbidden","message":"channel client key refused: client key ck-1 is revoked"}}`, true},
		{403, `{"error":{"code":"forbidden","message":"this browser is waiting for approval on a device that has already joined"}}`, false},
		{403, `not json`, false},
		{200, `{"error":{"message":"channel client key refused: x"}}`, false},
	}
	for _, c := range cases {
		if got := RefusedResponse(c.status, []byte(c.body)); got != c.want {
			t.Errorf("RefusedResponse(%d, %s) = %v, want %v", c.status, c.body, got, c.want)
		}
	}
}

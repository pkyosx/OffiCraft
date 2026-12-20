package passkeyjoin

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net"
	"net/http"
	"reflect"
	"shared"
	"sync"
	"testing"
	"time"

	"channelwasm/channelclient"
	"channelwasm/joinproto"
)

type identity struct {
	spki []byte
	cert tls.Certificate
}

type pageKey struct{ priv ed25519.PrivateKey }

func (k pageKey) Extractable() bool               { return false }
func (k pageKey) Sign(msg []byte) ([]byte, error) { return ed25519.Sign(k.priv, msg), nil }

// newBrowser signs its certificate through channelclient.Signer, as the page's
// WebCrypto key does.
func newBrowser(t *testing.T) identity {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	spki, _ := x509.MarshalPKIXPublicKey(priv.Public())
	s, err := channelclient.NewSigner(pageKey{priv}, spki)
	if err != nil {
		t.Fatal(err)
	}
	cert, err := channelclient.ClientCertificate(s)
	if err != nil {
		t.Fatal(err)
	}
	return identity{spki: spki, cert: cert}
}

func newStationIdentity(t *testing.T) identity {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: shared.ChannelServerName},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, priv.Public(), priv)
	if err != nil {
		t.Fatal(err)
	}
	spki, _ := x509.MarshalPKIXPublicKey(priv.Public())
	return identity{spki: spki, cert: tls.Certificate{Certificate: [][]byte{der}, PrivateKey: priv}}
}

// fakeStation answers the two passkey join steps the way
// server/ocserverd/channel_join_passkey.go does; each field set alters one
// thing, as a relay in between could.
type fakeStation struct {
	id identity
	// answerKey is the server key the start answer names instead of id's.
	answerKey []byte
	// challengeKey is the browser key the challenge is made with instead of
	// the handshake's.
	challengeKey []byte
	// challengeServer is the server key the challenge is made with instead of
	// id's.
	challengeServer []byte
	// replyKey is the server key the finish answer names instead of id's.
	replyKey []byte

	mu       sync.Mutex
	finished map[string]any
	nonce    []byte
}

func (f *fakeStation) handler(w http.ResponseWriter, r *http.Request) {
	peer := r.TLS.PeerCertificates[0].RawSubjectPublicKeyInfo
	w.Header().Set("Content-Type", "application/json")
	switch r.URL.Path {
	case startPath:
		nonce := make([]byte, 32)
		_, _ = rand.Read(nonce)
		server, browser := f.id.spki, peer
		if f.challengeKey != nil {
			browser = f.challengeKey
		}
		if f.challengeServer != nil {
			server = f.challengeServer
		}
		named := f.id.spki
		if f.answerKey != nil {
			named = f.answerKey
		}
		f.mu.Lock()
		f.nonce = nonce
		f.mu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]any{
			"join_id": "join-1", "expires_in": 300,
			"nonce":             base64.StdEncoding.EncodeToString(nonce),
			"server_public_key": base64.StdEncoding.EncodeToString(named),
			"options": map[string]any{
				"challenge":        base64.RawURLEncoding.EncodeToString(joinproto.PasskeyJoinChallenge(nonce, server, browser)),
				"timeout":          300000,
				"rpId":             "office.example.com",
				"userVerification": "required",
			},
		})
	case finishPath:
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		f.mu.Lock()
		f.finished = body
		f.mu.Unlock()
		named := f.id.spki
		if f.replyKey != nil {
			named = f.replyKey
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"key_id": "ck-0f1e2d3c4b5a", "status": "active",
			"server_public_key": base64.StdEncoding.EncodeToString(named),
			"token":             "owner-token", "expires_in": 7200,
		})
	default:
		w.WriteHeader(http.StatusForbidden)
		_, _ = io.WriteString(w, `{"error":{"code":"forbidden","message":"a join connection can only join"}}`)
	}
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

// dial opens a loopback connection to the station. Loopback rather than
// net.Pipe: an unbuffered pipe deadlocks when one side stops reading
// mid-handshake.
func (f *fakeStation) dial() Dial {
	return func(ctx context.Context, conf *tls.Config) (net.Conn, error) {
		id := f.id
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			return nil, err
		}
		defer ln.Close()
		go func() {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			srv := tls.Server(c, &tls.Config{
				MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{id.cert},
				ClientAuth: tls.RequireAnyClientCert, NextProtos: []string{"http/1.1", shared.ChannelJoinALPN},
			})
			if srv.Handshake() != nil || srv.ConnectionState().NegotiatedProtocol != shared.ChannelJoinALPN {
				srv.Close()
				return
			}
			// Not a *tls.Conn, or net/http would close a connection whose ALPN
			// protocol it has no handler for; r.TLS is still filled.
			_ = http.Serve(&oneConn{c: struct{ *tls.Conn }{srv}}, http.HandlerFunc(f.handler))
		}()
		client, err := net.Dial("tcp", ln.Addr().String())
		if err != nil {
			return nil, err
		}
		return channelclient.Handshake(ctx, client, conf)
	}
}

func TestStart(t *testing.T) {
	t.Run("an honest station's answer comes back with the key its handshake presented", func(t *testing.T) {
		f := &fakeStation{id: newStationIdentity(t)}
		browser := newBrowser(t)

		b, err := Start(context.Background(), f.dial(), browser.cert, browser.spki, "office.example.com")
		if err != nil {
			t.Fatal(err)
		}
		want := Begun{JoinID: "join-1", ExpiresIn: 300, ServerSPKI: f.id.spki, Options: b.Options}
		if !reflect.DeepEqual(b, want) {
			t.Fatalf("got %+v, want %+v", b, want)
		}
		var opts map[string]any
		if err := json.Unmarshal(b.Options, &opts); err != nil {
			t.Fatal(err)
		}
		wantOpts := map[string]any{
			"challenge":        base64.RawURLEncoding.EncodeToString(joinproto.PasskeyJoinChallenge(f.nonce, f.id.spki, browser.spki)),
			"timeout":          float64(300000),
			"rpId":             "office.example.com",
			"userVerification": "required",
		}
		if !reflect.DeepEqual(opts, wantOpts) {
			t.Fatalf("options %v, want %v", opts, wantOpts)
		}
	})

	for _, c := range []struct {
		name  string
		alter func(f *fakeStation, browser identity)
		want  *joinproto.Error
	}{
		{"an answer naming another server key is join_server_key", func(f *fakeStation, _ identity) { f.answerKey = newStationIdentity(t).spki }, joinproto.ErrServerKey},
		{"a challenge made for another browser key is join_reply", func(f *fakeStation, _ identity) { f.challengeKey = newBrowser(t).spki }, joinproto.ErrReply},
		{"a challenge made for another server key is join_reply", func(f *fakeStation, _ identity) { f.challengeServer = newStationIdentity(t).spki }, joinproto.ErrReply},
	} {
		t.Run(c.name, func(t *testing.T) {
			f := &fakeStation{id: newStationIdentity(t)}
			browser := newBrowser(t)
			c.alter(f, browser)

			_, err := Start(context.Background(), f.dial(), browser.cert, browser.spki, "office.example.com")
			var je *joinproto.Error
			if !errors.As(err, &je) || je != c.want {
				t.Fatalf("got %v, want %v (%s)", err, c.want, c.want.Kind)
			}
		})
	}
}

func TestFinish(t *testing.T) {
	credential := json.RawMessage(`{"id":"cred","type":"public-key"}`)

	t.Run("the assertion goes to the pinned station and its answer comes back", func(t *testing.T) {
		f := &fakeStation{id: newStationIdentity(t)}
		browser := newBrowser(t)

		r, err := Finish(context.Background(), f.dial(), browser.cert, f.id.spki, "office.example.com", "join-1", credential, "Safari on iOS")
		if err != nil {
			t.Fatal(err)
		}
		want := Joined{KeyID: "ck-0f1e2d3c4b5a", Status: "active", ServerSPKI: f.id.spki, Token: "owner-token", ExpiresIn: 7200}
		if !reflect.DeepEqual(r, want) {
			t.Fatalf("got %+v, want %+v", r, want)
		}
		wantBody := map[string]any{"join_id": "join-1", "credential": map[string]any{"id": "cred", "type": "public-key"}, "label": "Safari on iOS"}
		if !reflect.DeepEqual(f.finished, wantBody) {
			t.Fatalf("finish body %v, want %v", f.finished, wantBody)
		}
	})

	t.Run("a finish connection answered by another server key is join_server_key and sends nothing", func(t *testing.T) {
		f := &fakeStation{id: newStationIdentity(t)}
		browser := newBrowser(t)
		pinned := newStationIdentity(t)

		_, err := Finish(context.Background(), f.dial(), browser.cert, pinned.spki, "office.example.com", "join-1", credential, "Safari on iOS")
		var je *joinproto.Error
		if !errors.As(err, &je) || je != joinproto.ErrServerKey {
			t.Fatalf("got %v, want %v", err, joinproto.ErrServerKey)
		}
		if f.finished != nil {
			t.Fatalf("the assertion reached the other station: %v", f.finished)
		}
	})

	t.Run("an answer naming another server key is join_server_key", func(t *testing.T) {
		f := &fakeStation{id: newStationIdentity(t)}
		f.replyKey = newStationIdentity(t).spki
		browser := newBrowser(t)

		_, err := Finish(context.Background(), f.dial(), browser.cert, f.id.spki, "office.example.com", "join-1", credential, "Safari on iOS")
		var je *joinproto.Error
		if !errors.As(err, &je) || je != joinproto.ErrServerKey {
			t.Fatalf("got %v, want %v", err, joinproto.ErrServerKey)
		}
	})
}

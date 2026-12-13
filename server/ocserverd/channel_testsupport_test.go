package main

import (
	"bytes"
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// Shared by every test that talks to the station through the encrypted
// channel.

// channelGatewayStack is channelStack served over a real listener with the
// channel entry wired, as serve wires it.
func channelGatewayStack(t *testing.T) (*httptest.Server, *apiServer) {
	t.Helper()
	api := channelStack(t)
	api.channel = newChannelGateway(api)
	api.channel.start(context.Background())
	srv := httptest.NewServer(api.loopback)
	t.Cleanup(srv.Close)
	t.Cleanup(api.channel.close)
	return srv, api
}

// testChannelServerSPKI is testChannelServerPublicKey decoded: what a client
// pins after registering.
func testChannelServerSPKI(t *testing.T) []byte {
	t.Helper()
	b, err := base64.StdEncoding.DecodeString(testChannelServerPublicKey)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// testP256Key builds a P-256 key whose private scalar is 32 bytes of b: fixed,
// so a fingerprint can be a literal, and plainly not a real secret.
func testP256Key(t *testing.T, b byte) *ecdsa.PrivateKey {
	t.Helper()
	return testECDSAKeyOn(t, elliptic.P256(), b)
}

func testECDSAKeyOn(t *testing.T, curve elliptic.Curve, b byte) *ecdsa.PrivateKey {
	t.Helper()
	k, err := ecdsa.ParseRawPrivateKey(curve, bytes.Repeat([]byte{b}, (curve.Params().BitSize+7)/8))
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func testEd25519Key(b byte) ed25519.PrivateKey {
	return ed25519.NewKeyFromSeed(bytes.Repeat([]byte{b}, ed25519.SeedSize))
}

// registerTestChannelKey registers key for the warden through the real
// registration route and returns the key id.
func registerTestChannelKey(t *testing.T, api *apiServer, wardenToken string, key crypto.Signer) string {
	t.Helper()
	code, body := registerChannelKey(t, api, wardenToken, `{"public_key":"`+encodeTestPublicKey(t, key.Public())+`"}`)
	if code != http.StatusOK {
		t.Fatalf("register channel key: want 200, got %d %s", code, body)
	}
	return decodeChannelKeyResult(t, body).KeyID
}

// channelTLSConfig is the client half the warden runs: TLS 1.3 presenting key,
// the server key compared in full against pinnedSPKI.
func channelTLSConfig(t *testing.T, key crypto.Signer, pinnedSPKI []byte) *tls.Config {
	t.Helper()
	cert, err := selfSignedChannelCert(key, "test-client")
	if err != nil {
		t.Fatal(err)
	}
	return &tls.Config{
		MinVersion:         tls.VersionTLS13,
		InsecureSkipVerify: true, // replaced by the full-key comparison below
		NextProtos:         []string{"http/1.1"},
		Certificates:       []tls.Certificate{cert},
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 || !bytes.Equal(cs.PeerCertificates[0].RawSubjectPublicKeyInfo, pinnedSPKI) {
				return errors.New("server identity mismatch")
			}
			return nil
		},
	}
}

// channelDial opens the WebSocket to /api/channel and runs the TLS handshake
// inside it.
func channelDial(ctx context.Context, stationURL string, conf *tls.Config) (*tls.Conn, error) {
	wsURL := "ws" + strings.TrimPrefix(stationURL, "http") + "/api/channel"
	c, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		return nil, err
	}
	tc := tls.Client(websocket.NetConn(context.Background(), c, websocket.MessageBinary), conf)
	if err := tc.HandshakeContext(ctx); err != nil {
		tc.Close()
		return nil, err
	}
	return tc, nil
}

// channelTestClient sends HTTP requests through the channel, reusing one
// channel connection while it stays open; dials counts the connections opened.
func channelTestClient(t *testing.T, stationURL string, conf *tls.Config) (c *http.Client, dials *atomic.Int32) {
	t.Helper()
	dials = new(atomic.Int32)
	tr := &http.Transport{
		DialTLSContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			dials.Add(1)
			return channelDial(ctx, stationURL, conf)
		},
	}
	t.Cleanup(tr.CloseIdleConnections)
	return &http.Client{Transport: tr, Timeout: 10 * time.Second}, dials
}

// channelDo sends one request through the channel; the host part of the URL
// is never dialled.
func channelDo(t *testing.T, c *http.Client, method, path, token string) (*http.Response, string, error) {
	t.Helper()
	req, err := http.NewRequest(method, "https://station"+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := c.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp, string(b), nil
}

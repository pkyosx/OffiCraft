package main

import (
	"bytes"
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// Shared by every test that talks to the station through the encrypted
// channel.

// testChannelIdentity loads the P-256 identity whose private scalar is 32
// bytes of 0x11 (public half: testChannelServerPublicKey). Built at run time
// rather than committed as PEM: the secret scan flags any PEM private key.
func testChannelIdentity(t *testing.T) *channelIdentity {
	t.Helper()
	return testChannelIdentityIn(t, t.TempDir())
}

// testChannelIdentityIn writes the identity file into dir, where the host
// commands look for it beside the database.
func testChannelIdentityIn(t *testing.T, dir string) *channelIdentity {
	t.Helper()
	der, err := x509.MarshalPKCS8PrivateKey(testP256Key(t, 0x11))
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, channelIdentityFileName)
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), 0o600); err != nil {
		t.Fatal(err)
	}
	id, err := loadOrCreateChannelIdentity(path, func() (bool, error) { return false, nil })
	if err != nil {
		t.Fatalf("identity: %v", err)
	}
	return id
}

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

// eachChannelProtocol runs test for each HTTP version an ordinary client speaks
// inside the channel: a warden and an older browser HTTP/1.1, a browser HTTP/2.
func eachChannelProtocol(t *testing.T, test func(t *testing.T, proto string, offer func(*tls.Config) *tls.Config)) {
	t.Helper()
	for proto, alpn := range map[string][]string{"HTTP/1.1": {"http/1.1"}, "HTTP/2.0": {"h2", "http/1.1"}} {
		t.Run(proto, func(t *testing.T) {
			test(t, proto, func(conf *tls.Config) *tls.Config {
				conf.NextProtos = alpn
				return conf
			})
		})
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
		ForceAttemptHTTP2: true,
	}
	t.Cleanup(tr.CloseIdleConnections)
	// Only there to end a hung test. Turning enforce mode on hashes the password
	// twice, which under -race on a busy machine takes many seconds.
	return &http.Client{Transport: tr, Timeout: 2 * time.Minute}, dials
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

// refusedWithBadCertificate tells whether the station refused the client's key
// with a bad-certificate alert. It reads the alert itself: net/http sometimes
// puts words of its own in front of it, depending on where it meets the alert.
func refusedWithBadCertificate(err error) bool {
	var op *net.OpError
	return errors.As(err, &op) && op.Error() == "remote error: tls: bad certificate"
}

// channelCall sends one request through the channel and fails the test when
// the channel itself cannot carry it.
func channelCall(t *testing.T, c *http.Client, method, path, token, body string) (int, string) {
	t.Helper()
	req, err := http.NewRequest(method, "https://station"+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.Do(req)
	if err != nil {
		t.Fatalf("%s %s through the channel: %v", method, path, err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

// channelClient is channelTestClient for a test that does not count dials.
func channelClient(t *testing.T, stationURL string, key crypto.Signer, pinnedSPKI []byte) *http.Client {
	t.Helper()
	c, _ := channelTestClient(t, stationURL, channelTLSConfig(t, key, pinnedSPKI))
	return c
}

// newTestP256Key is a fresh client key for a test that never prints it.
func newTestP256Key(t *testing.T) *ecdsa.PrivateKey {
	t.Helper()
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return k
}

// registerTestMachineKey registers key for machineID through the registration
// route, with the machine's own warden credential, and returns the stored row.
func registerTestMachineKey(t *testing.T, api *apiServer, machineID string, key crypto.Signer) ChannelClientKey {
	t.Helper()
	tok, err := api.mintWardenToken(Member{ID: machineID, Kind: KindWarden})
	if err != nil {
		t.Fatal(err)
	}
	id := registerTestChannelKey(t, api, tok, key)
	k, err := api.dal.GetChannelClientKey(id)
	if err != nil || k == nil {
		t.Fatalf("registered key %s not stored: %v", id, err)
	}
	return *k
}

// InsertChannelClientKey seeds a key row directly, for keys whose own
// registration path is not what the test is about.
func (d *DAL) InsertChannelClientKey(k ChannelClientKey) error {
	return insertChannelClientKeyOn(d.wdb, k)
}

// ListChannelClientKeys is every stored key, for tests that look at the
// table as a whole.
func (d *DAL) ListChannelClientKeys() ([]ChannelClientKey, error) {
	rows, err := d.rdb.Query(`SELECT ` + channelClientKeyColumns + ` FROM channel_client_key ORDER BY created_ts, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ChannelClientKey
	for rows.Next() {
		k, err := scanChannelClientKey(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, k)
	}
	return out, rows.Err()
}

// revokeTestChannelKey marks a key revoked, the state a machine delete, a
// newer install or the host's reset leaves it in.
func revokeTestChannelKey(t *testing.T, api *apiServer, keyID string) {
	t.Helper()
	res, err := api.dal.wdb.Exec(`UPDATE channel_client_key SET status = 'revoked' WHERE id = ?`, keyID)
	if err != nil {
		t.Fatal(err)
	}
	if n, _ := res.RowsAffected(); n != 1 {
		t.Fatalf("revoke channel key %s: no such key", keyID)
	}
}

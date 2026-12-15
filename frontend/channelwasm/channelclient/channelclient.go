// Package channelclient holds the browser channel client's TLS decisions —
// pinning the server key, refusing an extractable browser key, and telling a
// refused key apart from an unreachable station — in plain Go, so they are
// tested without a JavaScript host. The js/wasm glue is ../main.go.
package channelclient

import (
	"bytes"
	"context"
	"crypto"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// ErrServerIdentityMismatch: the station presented a key other than the pinned one.
var ErrServerIdentityMismatch = errors.New("server identity mismatch: the station presented a key different from the one this browser remembers")

// FailureKind names why the channel failed, as the console tells it apart.
type FailureKind string

const (
	// KeyRefused: the station, already authenticated by its pinned key, refused
	// this browser's key (revoked or never registered).
	KeyRefused FailureKind = "key_refused"
	// ServerKeyMismatch: whoever answered did not hold the pinned server key.
	ServerKeyMismatch FailureKind = "server_key_mismatch"
	// Unreachable: anything else, including every failure before the server key
	// was verified.
	Unreachable FailureKind = "unreachable"
)

// Failure carries a FailureKind along with the underlying error.
type Failure struct {
	Kind FailureKind
	Err  error
}

func (f *Failure) Error() string { return f.Err.Error() }
func (f *Failure) Unwrap() error { return f.Err }

// KindOf reports the FailureKind carried by err; an error without one is Unreachable.
func KindOf(err error) FailureKind {
	var f *Failure
	if errors.As(err, &f) {
		return f.Kind
	}
	return Unreachable
}

// KeyHandle is this browser's WebCrypto key as Go sees it: a handle that can
// sign, never the key bytes.
type KeyHandle interface {
	Extractable() bool
	Sign(msg []byte) ([]byte, error)
}

// Signer is the crypto.Signer TLS uses for this browser's key.
type Signer struct {
	key KeyHandle
	pub ed25519.PublicKey
}

// NewSigner refuses a key the page could export: the whole point of the
// browser key is that no script can carry it away.
func NewSigner(key KeyHandle, spki []byte) (Signer, error) {
	pub, err := x509.ParsePKIXPublicKey(spki)
	if err != nil {
		return Signer{}, fmt.Errorf("browser public key: %w", err)
	}
	ed, ok := pub.(ed25519.PublicKey)
	if !ok {
		return Signer{}, errors.New("browser key must be Ed25519")
	}
	if key.Extractable() {
		return Signer{}, errors.New("refusing an extractable browser key")
	}
	return Signer{key: key, pub: ed}, nil
}

func (s Signer) Public() crypto.PublicKey { return s.pub }

// Sign takes the whole message: WebCrypto Ed25519 cannot sign a digest.
func (s Signer) Sign(_ io.Reader, msg []byte, opts crypto.SignerOpts) ([]byte, error) {
	if opts != nil && opts.HashFunc() != 0 {
		return nil, fmt.Errorf("webcrypto Ed25519 signer: pre-hashed input (%v) not supported", opts.HashFunc())
	}
	sig, err := s.key.Sign(msg)
	if err != nil {
		return nil, fmt.Errorf("webcrypto sign: %w", err)
	}
	if len(sig) != ed25519.SignatureSize {
		return nil, fmt.Errorf("webcrypto sign: unexpected signature length %d", len(sig))
	}
	return sig, nil
}

// ClientCertificate wraps the browser key in the self-signed certificate TLS
// needs; the station looks only at the public key inside it.
func ClientCertificate(s crypto.Signer) (tls.Certificate, error) {
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 120))
	if err != nil {
		return tls.Certificate{}, err
	}
	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: "officraft-browser"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(20 * 365 * 24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, s.Public(), s)
	if err != nil {
		return tls.Certificate{}, err
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: s}, nil
}

// ClientConfig is TLS 1.3 with the server key pinned in full; no CA is involved.
func ClientConfig(serverSPKI []byte, cert tls.Certificate) (*tls.Config, error) {
	if _, err := x509.ParsePKIXPublicKey(serverSPKI); err != nil {
		return nil, fmt.Errorf("pinned server key: %w", err)
	}
	pin := bytes.Clone(serverSPKI)
	return &tls.Config{
		MinVersion:         tls.VersionTLS13,
		MaxVersion:         tls.VersionTLS13,
		InsecureSkipVerify: true, // replaced by the full-key comparison below
		NextProtos:         []string{"h2", "http/1.1"},
		ServerName:         "officraft-station",
		Certificates:       []tls.Certificate{cert},
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 || !bytes.Equal(cs.PeerCertificates[0].RawSubjectPublicKeyInfo, pin) {
				return ErrServerIdentityMismatch
			}
			return nil
		},
	}, nil
}

// JoinALPN is the only protocol a join connection offers; the station lets a
// key it does not know through such a handshake and confines the connection
// to the join routes.
const JoinALPN = "officraft-join/1"

// SeenKey is the server key a join connection's handshake presented.
type SeenKey struct {
	mu   sync.Mutex
	spki []byte
}

func (s *SeenKey) Get() []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	return bytes.Clone(s.spki)
}

// JoinConfig is ClientConfig for a join connection. With pin nil it takes any
// server key and records it in the SeenKey: a browser that has not joined has
// nothing to compare it with yet. With a pin it compares in full, as
// ClientConfig does.
func JoinConfig(pin []byte, cert tls.Certificate) (*tls.Config, *SeenKey, error) {
	if pin != nil {
		if _, err := x509.ParsePKIXPublicKey(pin); err != nil {
			return nil, nil, fmt.Errorf("pinned server key: %w", err)
		}
		pin = bytes.Clone(pin)
	}
	seen := &SeenKey{}
	return &tls.Config{
		MinVersion:         tls.VersionTLS13,
		MaxVersion:         tls.VersionTLS13,
		InsecureSkipVerify: true, // replaced by VerifyConnection below
		NextProtos:         []string{JoinALPN},
		ServerName:         "officraft-station",
		Certificates:       []tls.Certificate{cert},
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 {
				return ErrServerIdentityMismatch
			}
			got := cs.PeerCertificates[0].RawSubjectPublicKeyInfo
			if pin != nil && !bytes.Equal(got, pin) {
				return ErrServerIdentityMismatch
			}
			seen.mu.Lock()
			seen.spki = bytes.Clone(got)
			seen.mu.Unlock()
			return nil
		},
	}, seen, nil
}

// Handshake runs the client handshake over raw. A TLS 1.3 client finishes
// before the station has looked at its key, so the station's refusal arrives
// on the first read; the returned conn reports that read as KeyRefused.
func Handshake(ctx context.Context, raw net.Conn, conf *tls.Config) (net.Conn, error) {
	tc := tls.Client(raw, conf)
	if err := tc.HandshakeContext(ctx); err != nil {
		go tc.Close()
		if errors.Is(err, ErrServerIdentityMismatch) {
			return nil, &Failure{Kind: ServerKeyMismatch, Err: ErrServerIdentityMismatch}
		}
		// 🔴 Never KeyRefused here: an alert before the server key is verified
		// can come from anyone in between, and "your key was removed" leads the
		// user to join again in the clear.
		return nil, &Failure{Kind: Unreachable, Err: fmt.Errorf("encrypted channel handshake failed: %w", err)}
	}
	return &verifiedConn{Conn: tc}, nil
}

type verifiedConn struct{ *tls.Conn }

func (c *verifiedConn) Read(p []byte) (int, error) {
	n, err := c.Conn.Read(p)
	if err != nil && isBadCertificateAlert(err) {
		err = &Failure{Kind: KeyRefused, Err: fmt.Errorf("the station refused this browser's key: %w", err)}
	}
	return n, err
}

func isBadCertificateAlert(err error) bool {
	var op *net.OpError
	return errors.As(err, &op) && op.Op == "remote error" && op.Err != nil && op.Err.Error() == "tls: bad certificate"
}

// refusedPrefix is the start of the station's refusal message for a key it no
// longer accepts on a connection that was already open (channel_gateway.go).
const refusedPrefix = "channel client key refused"

// refusalPeek bounds what is read of a 403 to tell: the refusal is a short
// error envelope, and any other 403 is handed over whole.
const refusalPeek = 4 << 10

// TakeRefusal turns the station refusing this browser's key on an already open
// connection into a KeyRefused failure, closing resp. Any other response
// comes back as nil with its body intact. A 403 can only reach here from
// inside the verified TLS stream, so nobody in between can forge it.
func TakeRefusal(resp *http.Response) error {
	if resp.StatusCode != http.StatusForbidden {
		return nil
	}
	head, _ := io.ReadAll(io.LimitReader(resp.Body, refusalPeek))
	var env struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(head, &env) == nil && strings.HasPrefix(env.Error.Message, refusedPrefix) {
		resp.Body.Close()
		return &Failure{Kind: KeyRefused, Err: errors.New(string(head))}
	}
	resp.Body = struct {
		io.Reader
		io.Closer
	}{io.MultiReader(bytes.NewReader(head), resp.Body), resp.Body}
	return nil
}

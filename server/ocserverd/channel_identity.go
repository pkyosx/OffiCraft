package main

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"math/big"
	"os"
	"path/filepath"
	"shared"
	"time"
)

// Same handling as vault.key, beside it: never in the database or a database
// backup; moving the station means moving this file too. Regenerating it would
// make every pinned client refuse the server ("server identity mismatch"), so
// it is created only while no client key is registered.
const channelIdentityFileName = "channel-identity.key"

var errChannelIdentityMissing = errors.New("channel identity key file is missing while client keys are registered; " +
	"every joined machine and browser pins the old key and would refuse a new one. Restore " +
	channelIdentityFileName + " into the data dir, or revoke all channel client keys and rejoin")

type channelIdentity struct {
	key  *ecdsa.PrivateKey
	spki []byte // DER SubjectPublicKeyInfo, what clients pin
	cert tls.Certificate
}

func channelIdentityPathFor(dbPath string) string {
	return filepath.Join(filepath.Dir(dbPath), channelIdentityFileName)
}

// loadStationChannelIdentity may mint the key only while no live client key is
// registered: a revoked key pins nothing anyone still uses.
func loadStationChannelIdentity(dbPath string, dal *DAL) (*channelIdentity, error) {
	return loadOrCreateChannelIdentity(channelIdentityPathFor(dbPath), func() (bool, error) {
		n, err := dal.CountChannelClientKeys()
		return n == 0, err
	})
}

// loadOrCreateChannelIdentity reads the key, or mints it when mayCreate says
// no client depends on it yet.
func loadOrCreateChannelIdentity(path string, mayCreate func() (bool, error)) (*channelIdentity, error) {
	raw, err := readOwnerOnlyFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		ok, cerr := mayCreate()
		if cerr != nil {
			return nil, cerr
		}
		if !ok {
			return nil, errChannelIdentityMissing
		}
		raw, err = createChannelIdentityFile(path)
	}
	if err != nil {
		return nil, err
	}
	id, err := parseChannelIdentity(raw)
	if err != nil {
		// Not replaced on purpose: a new key would make every joined machine
		// and browser refuse the station, while the original may still exist.
		return nil, fmt.Errorf("%s could not be read (%v). The station does not replace it by itself. "+
			"Put the original file back into %s and restart the server; without a copy, make a new key as described "+
			"under \"The server log says the encrypted channel is disabled\" in Troubleshooting and FAQ of the user guide (docs/guide/troubleshooting.md)",
			path, err, filepath.Dir(path))
	}
	return id, nil
}

func parseChannelIdentity(pemBytes []byte) (*channelIdentity, error) {
	block, _ := pem.Decode(pemBytes)
	if block == nil || block.Type != "PRIVATE KEY" {
		return nil, fmt.Errorf("channel identity key: not a PEM PRIVATE KEY")
	}
	k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("channel identity key: %w", err)
	}
	ec, ok := k.(*ecdsa.PrivateKey)
	if !ok {
		return nil, fmt.Errorf("channel identity key: not an ECDSA key")
	}
	return newChannelIdentity(ec)
}

func newChannelIdentity(key *ecdsa.PrivateKey) (*channelIdentity, error) {
	spki, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		return nil, err
	}
	cert, err := selfSignedChannelCert(key, shared.ChannelServerName)
	if err != nil {
		return nil, err
	}
	return &channelIdentity{key: key, spki: spki, cert: cert}, nil
}

// The certificate is a wrapper TLS needs; nobody verifies it against a CA.
// Clients compare its full public key, so it is rebuilt at every start.
func selfSignedChannelCert(key crypto.Signer, cn string) (tls.Certificate, error) {
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 120))
	if err != nil {
		return tls.Certificate{}, err
	}
	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: cn},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(20 * 365 * 24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, key.Public(), key)
	if err != nil {
		return tls.Certificate{}, err
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		return tls.Certificate{}, err
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key, Leaf: leaf}, nil
}

func readOwnerOnlyFile(path string) ([]byte, error) {
	st, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() {
		return nil, fmt.Errorf("%s is not a regular file", path)
	}
	if st.Mode().Perm()&0o077 != 0 {
		if err := os.Chmod(path, 0o600); err != nil {
			return nil, fmt.Errorf("%s is readable by others (%o) and could not be narrowed: %w", path, st.Mode().Perm(), err)
		}
		log.Printf("[channel] WARNING: %s had mode %o; narrowed to 600", path, st.Mode().Perm())
	}
	return os.ReadFile(path)
}

func createChannelIdentityFile(path string) ([]byte, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return nil, err
	}
	raw, created, err := createOwnerOnlyFile(path, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
	if created {
		log.Printf("[channel] created server identity key %s", path)
	}
	return raw, err
}

// createOwnerOnlyFile writes a new key file that only the owner can read.
// link(2) refuses to replace an existing file, so two racing creators cannot
// leave two different keys: the loser answers the winner's bytes, created=false.
func createOwnerOnlyFile(path string, data []byte) (out []byte, created bool, err error) {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return nil, false, err
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return nil, false, err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return nil, false, err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return nil, false, err
	}
	if err := tmp.Close(); err != nil {
		return nil, false, err
	}
	if err := os.Link(tmpPath, path); err != nil {
		if errors.Is(err, fs.ErrExist) {
			out, err := readOwnerOnlyFile(path)
			return out, false, err
		}
		return nil, false, err
	}
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		d.Close()
	}
	return data, true, nil
}

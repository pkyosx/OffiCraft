// Package signedfilestest signs lists the way a release does, with keys made for
// one test. Only tests import it.
package signedfilestest

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"testing"

	"shared"
)

type Signer struct{ key *ecdsa.PrivateKey }

func NewSigner(t testing.TB) Signer {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return Signer{key: key}
}

// Keys is what a program that trusts these signers was built with.
func Keys(signers ...Signer) shared.SignatureKeys {
	keys := shared.SignatureKeys{}
	for _, s := range signers {
		keys = append(keys, &s.key.PublicKey)
	}
	return keys
}

func (s Signer) Release(t testing.TB, version string, files map[string]string) []byte {
	t.Helper()
	return s.Sign(t, map[string]any{"kind": "officraft-release", "version": version, "files": files})
}

func (s Signer) Members(t testing.TB, files map[string]string) []byte {
	t.Helper()
	return s.Sign(t, map[string]any{"kind": "officraft-members", "files": files})
}

// Sign signs any body, so that a test can sign one that is wrong.
func (s Signer) Sign(t testing.TB, body any) []byte {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(raw)
	r, sig, err := ecdsa.Sign(rand.Reader, s.key, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	signature := make([]byte, 64)
	r.FillBytes(signature[:32])
	sig.FillBytes(signature[32:])
	return append([]byte(base64.StdEncoding.EncodeToString(signature)+"\n"), raw...)
}

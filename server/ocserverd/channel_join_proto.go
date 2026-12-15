package main

// The password-based browser join (OPAQUE), wire half. The browser half is
// frontend/channelwasm/joinproto, another Go module; the two meet in the
// vectors in its testdata/ (TestPasswordJoinVectors here, TestJoinVectors
// there). A change to either half's derivations, OPAQUE settings, sealing or
// payload fields fails that half's test until its vectors are rewritten, and
// then the other half's test unless both changed alike.

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"

	"github.com/bytemare/opaque"
)

const (
	joinProtoLabel = "officraft-join-v1"
	// Bound into the OPAQUE envelope and AKE transcript on both sides.
	joinOpaqueClientID = "owner"
	joinOpaqueServerID = "officraft-station"
)

// joinOpaqueContext binds the AKE to this application; the wasm client sets
// the same bytes (frontend/channelwasm/joinproto).
const joinOpaqueContext = "officraft-join-v1"

func joinOpaqueConf() *opaque.Configuration {
	c := opaque.DefaultConfiguration()
	c.Context = []byte(joinOpaqueContext)
	return c
}

func joinLP(b []byte) []byte {
	out := make([]byte, 4, 4+len(b))
	binary.BigEndian.PutUint32(out, uint32(len(b)))
	return append(out, b...)
}

// joinTranscript hashes everything the relay carried in the clear before
// finish; every key below is salted with it, so a server key swapped on the
// way makes the two sides' keys differ.
func joinTranscript(ke1, ke2, serverSPKI []byte) []byte {
	h := sha256.New()
	h.Write([]byte(joinProtoLabel))
	for _, b := range [][]byte{ke1, ke2, serverSPKI} {
		h.Write(joinLP(b))
	}
	return h.Sum(nil)
}

func joinKey(session, transcript []byte, dir string) ([]byte, error) {
	return hkdf.Key(sha256.New, session, transcript, joinProtoLabel+" "+dir, 32)
}

func joinSeal(session, transcript []byte, dir string, v any) ([]byte, error) {
	nonce := make([]byte, joinGCMNonceLen)
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return joinSealWithNonce(session, transcript, dir, nonce, v)
}

const joinGCMNonceLen = 12

func joinSealWithNonce(session, transcript []byte, dir string, nonce []byte, v any) ([]byte, error) {
	k, err := joinKey(session, transcript, dir)
	if err != nil {
		return nil, err
	}
	pt, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	b, err := aes.NewCipher(k)
	if err != nil {
		return nil, err
	}
	g, err := cipher.NewGCM(b)
	if err != nil {
		return nil, err
	}
	if len(nonce) != g.NonceSize() {
		return nil, errors.New("join seal nonce has the wrong length")
	}
	return g.Seal(append([]byte(nil), nonce...), nonce, pt, []byte(joinProtoLabel+" "+dir)), nil
}

var errJoinSealed = errors.New("sealed join payload failed authentication")

func joinOpen(session, transcript []byte, dir string, ct []byte, v any) error {
	k, err := joinKey(session, transcript, dir)
	if err != nil {
		return err
	}
	b, err := aes.NewCipher(k)
	if err != nil {
		return err
	}
	g, err := cipher.NewGCM(b)
	if err != nil {
		return err
	}
	if len(ct) < g.NonceSize() {
		return errJoinSealed
	}
	pt, err := g.Open(nil, ct[:g.NonceSize()], ct[g.NonceSize():], []byte(joinProtoLabel+" "+dir))
	if err != nil {
		return errJoinSealed
	}
	return json.Unmarshal(pt, v)
}

// Sealed client→server inside the OPAQUE-keyed exchange.
type joinClientPayload struct {
	Code      string `json:"code"`
	Label     string `json:"label"`
	PublicKey []byte `json:"public_key"` // DER SubjectPublicKeyInfo
}

// Sealed server→client.
type joinServerPayload struct {
	KeyID           string `json:"key_id"`
	Status          string `json:"status"`
	ServerPublicKey []byte `json:"server_public_key"` // must equal the key sent with KE2
	Token           string `json:"token"`             // an owner token: the join is a sign-in
	ExpiresIn       int64  `json:"expires_in"`
}

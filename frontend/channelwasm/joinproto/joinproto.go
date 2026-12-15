// Package joinproto is the browser half of the password join (OPAQUE). The
// station half is server/ocserverd/channel_join_proto.go, another Go module;
// the two meet in the vectors in testdata/ (see TestJoinVectors).
//
// What crosses the relay in the clear: KE1, KE2 with the station's public key,
// KE3 (OPAQUE messages, no password) and two AES-GCM blobs keyed by the OPAQUE
// session secret; the station's answer carries an owner token.
package joinproto

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"

	"github.com/bytemare/opaque"
)

const (
	label    = "officraft-join-v1"
	clientID = "owner"
	serverID = "officraft-station"
)

// Error is a join failure this browser detected itself. Kind travels to the
// console, which shows its own sentence for it in the language on screen.
type Error struct {
	Kind string
	msg  string
}

func (e *Error) Error() string { return e.msg }

var (
	ErrAuth      = &Error{"join_auth", "the password is wrong, or the station's answer was altered on the way"}
	ErrReply     = &Error{"join_reply", "the station's join answer failed authentication"}
	ErrServerKey = &Error{"join_server_key", "the station's key changed during the join"}
)

func lp(b []byte) []byte {
	out := make([]byte, 4, 4+len(b))
	binary.BigEndian.PutUint32(out, uint32(len(b)))
	return append(out, b...)
}

func Transcript(ke1, ke2, serverSPKI []byte) []byte {
	h := sha256.New()
	h.Write([]byte(label))
	for _, b := range [][]byte{ke1, ke2, serverSPKI} {
		h.Write(lp(b))
	}
	return h.Sum(nil)
}

func aead(session, transcript []byte, dir string) (cipher.AEAD, error) {
	k, err := hkdf.Key(sha256.New, session, transcript, label+" "+dir, 32)
	if err != nil {
		return nil, err
	}
	b, err := aes.NewCipher(k)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(b)
}

func Seal(session, transcript []byte, dir string, v any) ([]byte, error) {
	g, err := aead(session, transcript, dir)
	if err != nil {
		return nil, err
	}
	pt, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, g.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return g.Seal(nonce, nonce, pt, []byte(label+" "+dir)), nil
}

func Open(session, transcript []byte, dir string, ct []byte, v any) error {
	g, err := aead(session, transcript, dir)
	if err != nil {
		return err
	}
	if len(ct) < g.NonceSize() {
		return ErrReply
	}
	pt, err := g.Open(nil, ct[:g.NonceSize()], ct[g.NonceSize():], []byte(label+" "+dir))
	if err != nil {
		return ErrReply
	}
	return json.Unmarshal(pt, v)
}

type clientPayload struct {
	Code      string `json:"code"`
	Label     string `json:"label"`
	PublicKey []byte `json:"public_key"`
}

// Reply is what the station sealed back: the joined key and an owner token,
// because the join signs this browser in.
type Reply struct {
	KeyID           string `json:"key_id"`
	Status          string `json:"status"`
	ServerPublicKey []byte `json:"server_public_key"`
	Token           string `json:"token"`
	ExpiresIn       int64  `json:"expires_in"`
}

type Joiner struct {
	cli        *opaque.Client
	ke1        []byte
	browser    []byte
	server     []byte
	session    []byte
	transcript []byte
}

// Start makes KE1, which goes to join/start.
func Start(password string, browserSPKI []byte) (j *Joiner, ke1 []byte, err error) {
	cli, err := conf().Client()
	if err != nil {
		return nil, nil, err
	}
	k1, err := cli.GenerateKE1([]byte(password))
	if err != nil {
		return nil, nil, err
	}
	j = &Joiner{cli: cli, ke1: k1.Serialize(), browser: browserSPKI}
	return j, j.ke1, nil
}

// opaqueContext must equal joinOpaqueContext in the station.
const opaqueContext = "officraft-join-v1"

func conf() *opaque.Configuration {
	c := opaque.DefaultConfiguration()
	c.Context = []byte(opaqueContext)
	return c
}

// Finish takes the start answer (KE2 and the station's key) and answers KE3
// and the sealed payload (2FA code, label, browser key).
func (j *Joiner) Finish(ke2Raw, serverSPKI []byte, code, deviceLabel string) (ke3, sealed []byte, err error) {
	// The OPAQUE client keeps a copy of the password until cleared.
	defer j.cli.ClearState()
	if len(serverSPKI) == 0 {
		return nil, nil, ErrAuth
	}
	ke2, err := j.cli.Deserialize.KE2(ke2Raw)
	if err != nil {
		return nil, nil, ErrAuth
	}
	k3, session, _, err := j.cli.GenerateKE3(ke2, []byte(clientID), []byte(serverID))
	if err != nil {
		return nil, nil, ErrAuth
	}
	j.server, j.session = serverSPKI, session
	j.transcript = Transcript(j.ke1, ke2Raw, serverSPKI)
	sealed, err = Seal(session, j.transcript, "c2s", clientPayload{Code: code, Label: deviceLabel, PublicKey: j.browser})
	if err != nil {
		return nil, nil, err
	}
	return k3.Serialize(), sealed, nil
}

// OpenReply opens the station's answer; the key to pin is the one that came
// with KE2, so a reply naming another is refused.
func (j *Joiner) OpenReply(sealed []byte) (Reply, error) {
	var r Reply
	if err := Open(j.session, j.transcript, "s2c", sealed, &r); err != nil {
		return r, err
	}
	if !bytes.Equal(r.ServerPublicKey, j.server) {
		return r, ErrServerKey
	}
	return r, nil
}

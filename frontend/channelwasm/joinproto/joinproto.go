// Package joinproto is the browser half of the password join (OPAQUE). The
// station half is server/ocserverd/channel_join_proto.go, another Go module;
// the two meet in the vectors in testdata/ (see TestJoinVectors).
//
// What crosses the relay in the clear: KE1 with the browser's commitment, KE2
// with the station's public key and nonce, KE3 (OPAQUE messages, no password)
// and two AES-GCM blobs keyed by the OPAQUE session secret.
//
// The confirmation code is a commit-then-reveal short authentication string:
// the browser commits to its key and nonce before seeing anything from the
// station, the station fixes its key and nonce before the browser reveals, so
// a relay that knows the password cannot grind a key until the codes agree.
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
	"fmt"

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
	ErrAuth         = &Error{"join_auth", "the password is wrong, or the station's answer was altered on the way"}
	ErrReply        = &Error{"join_reply", "the station's join answer failed authentication"}
	ErrCodeMismatch = &Error{"join_code_mismatch", "the confirmation code the station sent differs from this browser's"}
	ErrServerKey    = &Error{"join_server_key", "the station's key changed during the join"}
)

const nonceLen = 32

func lp(b []byte) []byte {
	out := make([]byte, 4, 4+len(b))
	binary.BigEndian.PutUint32(out, uint32(len(b)))
	return append(out, b...)
}

func Commitment(clientNonce, browserSPKI []byte) []byte {
	h := sha256.New()
	h.Write([]byte(label + " commit"))
	h.Write(lp(clientNonce))
	h.Write(lp(browserSPKI))
	return h.Sum(nil)
}

func Transcript(ke1, commitment, ke2, serverSPKI, serverNonce []byte) []byte {
	h := sha256.New()
	h.Write([]byte(label))
	for _, b := range [][]byte{ke1, commitment, ke2, serverSPKI, serverNonce} {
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

// ConfirmationCode: keyed by the OPAQUE session secret over the transcript,
// both nonces and both public keys.
func ConfirmationCode(session, transcript, clientNonce, serverNonce, browserSPKI, serverSPKI []byte) (string, error) {
	info := []byte(label + " confirm")
	for _, b := range [][]byte{clientNonce, serverNonce, browserSPKI, serverSPKI} {
		info = append(info, lp(b)...)
	}
	raw, err := hkdf.Key(sha256.New, session, transcript, string(info), 4)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%06d", binary.BigEndian.Uint32(raw)%1000000), nil
}

type clientPayload struct {
	Code      string `json:"code"`
	Label     string `json:"label"`
	PublicKey []byte `json:"public_key"`
	Nonce     []byte `json:"nonce"`
}

// Reply is what the station sealed back.
type Reply struct {
	KeyID            string `json:"key_id"`
	Status           string `json:"status"`
	ServerPublicKey  []byte `json:"server_public_key"`
	ConfirmationCode string `json:"confirmation_code"`
}

type Joiner struct {
	cli         *opaque.Client
	ke1         []byte
	nonce       []byte
	commitment  []byte
	browser     []byte
	server      []byte
	serverNonce []byte
	session     []byte
	transcript  []byte
}

// Start makes KE1 and the commitment to this browser's key; both go to
// join/start.
func Start(password string, browserSPKI []byte) (j *Joiner, ke1, commitment []byte, err error) {
	nonce := make([]byte, nonceLen)
	if _, err := rand.Read(nonce); err != nil {
		return nil, nil, nil, err
	}
	return start(password, browserSPKI, nonce)
}

func start(password string, browserSPKI, nonce []byte) (*Joiner, []byte, []byte, error) {
	cli, err := conf().Client()
	if err != nil {
		return nil, nil, nil, err
	}
	ke1, err := cli.GenerateKE1([]byte(password))
	if err != nil {
		return nil, nil, nil, err
	}
	j := &Joiner{cli: cli, ke1: ke1.Serialize(), nonce: nonce, browser: browserSPKI, commitment: Commitment(nonce, browserSPKI)}
	return j, j.ke1, j.commitment, nil
}

// opaqueContext must equal joinOpaqueContext in the station.
const opaqueContext = "officraft-join-v1"

func conf() *opaque.Configuration {
	c := opaque.DefaultConfiguration()
	c.Context = []byte(opaqueContext)
	return c
}

// Finish takes the start answer (KE2, the station's key and nonce) and
// answers KE3 and the sealed payload (2FA code, label, browser key, nonce).
func (j *Joiner) Finish(ke2Raw, serverSPKI, serverNonce []byte, code, deviceLabel string) (ke3, sealed []byte, err error) {
	// The OPAQUE client keeps a copy of the password until cleared.
	defer j.cli.ClearState()
	if len(serverSPKI) == 0 || len(serverNonce) != nonceLen {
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
	j.server, j.serverNonce, j.session = serverSPKI, serverNonce, session
	j.transcript = Transcript(j.ke1, j.commitment, ke2Raw, serverSPKI, serverNonce)
	sealed, err = Seal(session, j.transcript, "c2s", clientPayload{Code: code, Label: deviceLabel, PublicKey: j.browser, Nonce: j.nonce})
	if err != nil {
		return nil, nil, err
	}
	return k3.Serialize(), sealed, nil
}

// OpenReply opens the station's answer and derives the code locally from the
// station key received with KE2; the code the browser shows is its own, never
// the station's word for it.
func (j *Joiner) OpenReply(sealed []byte) (Reply, error) {
	var r Reply
	if err := Open(j.session, j.transcript, "s2c", sealed, &r); err != nil {
		return r, err
	}
	if !bytes.Equal(r.ServerPublicKey, j.server) {
		return r, ErrServerKey
	}
	local, err := ConfirmationCode(j.session, j.transcript, j.nonce, j.serverNonce, j.browser, j.server)
	if err != nil {
		return r, err
	}
	if local != r.ConfirmationCode {
		return r, ErrCodeMismatch
	}
	return r, nil
}

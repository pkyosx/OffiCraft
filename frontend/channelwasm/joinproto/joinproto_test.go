package joinproto

import (
	"bytes"
	"crypto/sha512"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"testing/cryptotest"

	"github.com/bytemare/opaque"
)

func kaCode(t *testing.T, session, clientNonce, browser, serverNonce, server []byte) string {
	t.Helper()
	tr := Transcript([]byte("ke1"), Commitment(clientNonce, browser), []byte("ke2"), server, serverNonce)
	code, err := ConfirmationCode(session, tr, clientNonce, serverNonce, browser, server)
	if err != nil {
		t.Fatal(err)
	}
	return code
}

func TestConfirmationCodeKnownAnswers(t *testing.T) {
	// Same inputs and answers as server/ocserverd/channel_join_proto_test.go.
	s7, s8 := bytes.Repeat([]byte{7}, 64), bytes.Repeat([]byte{8}, 64)
	n := func(b byte) []byte { return bytes.Repeat([]byte{b}, 32) }
	if got := kaCode(t, s7, n(1), []byte("browser-spki"), n(2), []byte("server-spki")); got != "986297" {
		t.Fatalf("honest: got %q, want 986297", got)
	}
	// A relay's two sessions, every input fixed before either reveal.
	victim := kaCode(t, s7, n(1), []byte("browser-spki"), n(3), []byte("relay-server-spki"))
	station := kaCode(t, s8, n(4), []byte("relay-browser-spki"), n(2), []byte("server-spki"))
	if victim != "560442" || station != "006102" {
		t.Fatalf("relay: victim %q station %q, want 560442 006102", victim, station)
	}
}

// station plays the server half with the library, the way ocserverd does.
type station struct {
	srv *opaque.Server
	rec *opaque.ClientRecord
}

func newStation(t *testing.T, password string) station {
	return newStationWith(t, conf(), password)
}

func newStationWith(t *testing.T, c *opaque.Configuration, password string) station {
	sk, pk := c.KeyGen()
	skm := &opaque.ServerKeyMaterial{Identity: []byte(serverID), PrivateKey: sk, PublicKeyBytes: pk.Encode(), OPRFGlobalSeed: c.GenerateOPRFSeed()}
	srv, _ := c.Server()
	if err := srv.SetKeyMaterial(skm); err != nil {
		t.Fatal(err)
	}
	cli, _ := c.Client()
	req, _ := cli.RegistrationInit([]byte(password))
	cred := opaque.RandomBytes(32)
	resp, err := srv.RegistrationResponse(req, cred, nil)
	if err != nil {
		t.Fatal(err)
	}
	rec, _, err := cli.RegistrationFinalize(resp, []byte(clientID), []byte(serverID))
	if err != nil {
		t.Fatal(err)
	}
	return station{srv: srv, rec: &opaque.ClientRecord{RegistrationRecord: rec, CredentialIdentifier: cred, ClientIdentity: []byte(clientID)}}
}

type tamper struct{ ke2, reply, serverKey bool }

func run(t *testing.T, st station, password string, tm tamper) (Reply, error) {
	browser := []byte("browser-spki")
	j, ke1Raw, commitment, err := Start(password, browser)
	if err != nil {
		t.Fatal(err)
	}
	ke1, _ := st.srv.Deserialize.KE1(ke1Raw)
	ke2, out, err := st.srv.GenerateKE2(ke1, st.rec)
	if err != nil {
		t.Fatal(err)
	}
	ke2Raw := ke2.Serialize()
	server, serverNonce := []byte("server-spki"), bytes.Repeat([]byte{2}, 32)
	tr := Transcript(ke1Raw, commitment, ke2Raw, server, serverNonce)
	if tm.ke2 {
		ke2Raw[len(ke2Raw)-1] ^= 1
	}
	ke3Raw, sealed, err := j.Finish(ke2Raw, server, serverNonce, "123456", "label")
	if err != nil {
		return Reply{}, err
	}
	ke3, _ := st.srv.Deserialize.KE3(ke3Raw)
	if err := st.srv.LoginFinish(ke3, out.ClientMAC); err != nil {
		t.Fatalf("server refused an honest KE3: %v", err)
	}
	var p clientPayload
	if err := Open(out.SessionSecret, tr, "c2s", sealed, &p); err != nil || p.Code != "123456" || !bytes.Equal(p.PublicKey, browser) {
		t.Fatalf("server side open: %v %+v", err, p)
	}
	if !bytes.Equal(Commitment(p.Nonce, p.PublicKey), commitment) {
		t.Fatal("the revealed nonce and key do not open the commitment")
	}
	code, _ := ConfirmationCode(out.SessionSecret, tr, p.Nonce, serverNonce, p.PublicKey, server)
	replyKey := server
	if tm.serverKey {
		replyKey = []byte("relay-spki")
	}
	reply, _ := Seal(out.SessionSecret, tr, "s2c", Reply{KeyID: "ck-1", Status: "pending", ServerPublicKey: replyKey, ConfirmationCode: code})
	if tm.reply {
		reply[len(reply)-1] ^= 1
	}
	return j.OpenReply(reply)
}

func TestJoinRoundTrip(t *testing.T) {
	st := newStation(t, "pw-123456")
	r, err := run(t, st, "pw-123456", tamper{})
	if err != nil || r.Status != "pending" || len(r.ConfirmationCode) != 6 {
		t.Fatalf("honest join: %+v %v", r, err)
	}
	if _, err := run(t, st, "wrong-password", tamper{}); !errors.Is(err, ErrAuth) {
		t.Fatalf("wrong password: want ErrAuth, got %v", err)
	}
	if _, err := run(t, st, "pw-123456", tamper{ke2: true}); !errors.Is(err, ErrAuth) {
		t.Fatalf("altered KE2: want ErrAuth, got %v", err)
	}
	if _, err := run(t, st, "pw-123456", tamper{reply: true}); !errors.Is(err, ErrReply) {
		t.Fatalf("altered reply: want ErrReply, got %v", err)
	}
	// The key to pin is the one that came with KE2, before the reveal.
	if _, err := run(t, st, "pw-123456", tamper{serverKey: true}); !errors.Is(err, ErrServerKey) {
		t.Fatalf("server key changed in the reply: want ErrServerKey, got %v", err)
	}
}

func TestOpaqueContextMustMatch(t *testing.T) {
	// A station without the context does not complete the AKE with this client.
	if _, err := run(t, newStationWith(t, opaque.DefaultConfiguration(), "pw-123456"), "pw-123456", tamper{}); !errors.Is(err, ErrAuth) {
		t.Fatalf("station without the context: want ErrAuth, got %v", err)
	}
}

func TestAJoinerFinishesOnce(t *testing.T) {
	st := newStation(t, "pw-123456")
	j, ke1Raw, _, err := Start("pw-123456", []byte("browser-spki"))
	if err != nil {
		t.Fatal(err)
	}
	ke1, _ := st.srv.Deserialize.KE1(ke1Raw)
	ke2, _, err := st.srv.GenerateKE2(ke1, st.rec)
	if err != nil {
		t.Fatal(err)
	}
	nonce := bytes.Repeat([]byte{2}, 32)
	if _, _, err := j.Finish(ke2.Serialize(), []byte("server-spki"), nonce, "", "label"); err != nil {
		t.Fatalf("first finish: %v", err)
	}
	// The OPAQUE state, the password with it, is gone after the first.
	if _, _, err := j.Finish(ke2.Serialize(), []byte("server-spki"), nonce, "", "label"); !errors.Is(err, ErrAuth) {
		t.Fatalf("second finish: want ErrAuth, got %v", err)
	}
}

// The station half (server/ocserverd) is another Go module, so the two halves
// meet in vectors committed in testdata/: each half writes its own file and
// checks its current code still reproduces it, and opens the other's.
// OC_WRITE_JOIN_VECTORS=1 rewrites browser.json instead of checking it.
var writeJoinVectors = os.Getenv("OC_WRITE_JOIN_VECTORS") != ""

type stationVectors struct {
	Password string `json:"password"`
	Record   []byte `json:"record"`
	CredID   []byte `json:"cred_id"`
	S2C      []byte `json:"s2c"`
}

type browserVectors struct {
	Note       string `json:"_note"`
	KE1        []byte `json:"ke1"`
	Commitment []byte `json:"commitment"`
	KE2        []byte `json:"ke2"`
	KE3        []byte `json:"ke3"`
	Session    []byte `json:"session"`
	C2S        []byte `json:"c2s"`
}

const browserVectorsNote = "Password-join vectors, browser half: a join by frontend/channelwasm/joinproto with fixed " +
	"randomness against station.json's record and the key material both halves derive from fixed strings. Its station answers KE1 " +
	"with the fixed KE2 inputs both halves write out (vectorKE2Options / joinVectorKE2Options). Written after station.json by " +
	"OC_WRITE_JOIN_VECTORS=1 go test -run TestJoinVectors ./joinproto/ in frontend/channelwasm. " +
	"server/ocserverd answers ke1 with its own OPAQUE server and those inputs, must produce ke2 byte for byte, accept ke3 " +
	"and arrive at session, then opens c2s with its own session, transcript and keys."

// vectorKeyMaterial is the station key material station.json's record was
// made with, derived from the same fixed strings as the station's
// joinVectorKeyMaterial.
func vectorKeyMaterial() *opaque.ServerKeyMaterial {
	g := conf().AKE.Group()
	sk := g.HashToScalar([]byte("officraft password-join vectors"), []byte("officraft-join-vectors-key"))
	seed := sha512.Sum512([]byte("officraft password-join vectors: OPRF seed"))
	return &opaque.ServerKeyMaterial{Identity: []byte(serverID), PrivateKey: sk,
		PublicKeyBytes: g.Base().Multiply(sk).Encode(), OPRFGlobalSeed: seed[:]}
}

// vectorKE2Options are the station's random KE2 inputs, fixed, the same as the
// station's joinVectorKE2Options: with them the station's own server reproduces
// the KE2 this browser finished, which is what makes a difference in AKE-only
// settings (the context) between the two halves fail.
func vectorKE2Options() *opaque.ServerOptions {
	return &opaque.ServerOptions{
		MaskingNonce: bytes.Repeat([]byte{5}, 32),
		AKE: &opaque.AKEOptions{Nonce: bytes.Repeat([]byte{6}, 32),
			SecretKeyShareSeed: []byte("officraft password-join vectors: station key share")},
	}
}

func readVectors(t *testing.T, name string, v any) {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, v); err != nil {
		t.Fatalf("%s: %v", name, err)
	}
}

func TestJoinVectors(t *testing.T) {
	var st stationVectors
	readVectors(t, "station.json", &st)
	srv, _ := conf().Server()
	if err := srv.SetKeyMaterial(vectorKeyMaterial()); err != nil {
		t.Fatal(err)
	}
	reg, err := srv.Deserialize.RegistrationRecord(st.Record)
	if err != nil {
		t.Fatal(err)
	}
	rec := &opaque.ClientRecord{RegistrationRecord: reg, CredentialIdentifier: st.CredID, ClientIdentity: []byte(clientID)}
	browser, server, serverNonce := []byte("browser-spki"), []byte("server-spki"), bytes.Repeat([]byte{2}, 32)

	t.Run("this browser joins with the record the station made", func(t *testing.T) {
		cryptotest.SetGlobalRandom(t, 1)
		j, ke1Raw, commitment, err := Start(st.Password, browser)
		if err != nil {
			t.Fatal(err)
		}
		ke1, _ := srv.Deserialize.KE1(ke1Raw)
		ke2, out, err := srv.GenerateKE2(ke1, rec, vectorKE2Options())
		if err != nil {
			t.Fatal(err)
		}
		ke3Raw, sealed, err := j.Finish(ke2.Serialize(), server, serverNonce, "123456", "iPhone Safari")
		if err != nil {
			t.Fatalf("finish against station.json's record: %v", err)
		}
		ke3, _ := srv.Deserialize.KE3(ke3Raw)
		if err := srv.LoginFinish(ke3, out.ClientMAC); err != nil {
			t.Fatalf("the station refused this browser's KE3: %v", err)
		}
		got := browserVectors{Note: browserVectorsNote, KE1: ke1Raw, Commitment: commitment, KE2: ke2.Serialize(), KE3: ke3Raw, Session: j.session, C2S: sealed}
		if writeJoinVectors {
			out, _ := json.MarshalIndent(got, "", "  ")
			if err := os.WriteFile(filepath.Join("testdata", "browser.json"), append(out, '\n'), 0o644); err != nil {
				t.Fatal(err)
			}
			return
		}
		var want browserVectors
		readVectors(t, "browser.json", &want)
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("this join no longer reproduces testdata/browser.json, which the station's tests open:\n got %+v\nwant %+v", got, want)
		}
		code, err := ConfirmationCode(j.session, j.transcript, j.nonce, serverNonce, browser, server)
		if err != nil {
			t.Fatal(err)
		}
		if code != "318172" {
			t.Fatalf("confirmation code: want 318172 (the station's tests pin the same), got %s", code)
		}
	})

	t.Run("this browser opens the answer the station sealed", func(t *testing.T) {
		n1 := bytes.Repeat([]byte{1}, 32)
		j := &Joiner{
			session:    bytes.Repeat([]byte{7}, 64),
			transcript: Transcript([]byte("ke1"), Commitment(n1, browser), []byte("ke2"), server, serverNonce),
			nonce:      n1, serverNonce: serverNonce, browser: browser, server: server,
		}
		r, err := j.OpenReply(st.S2C)
		want := Reply{KeyID: "ck-0f1e2d3c4b5a", Status: "pending", ServerPublicKey: server, ConfirmationCode: "986297"}
		if err != nil || !reflect.DeepEqual(r, want) {
			t.Fatalf("station.json's s2c: want %+v, got %+v %v", want, r, err)
		}
	})
}

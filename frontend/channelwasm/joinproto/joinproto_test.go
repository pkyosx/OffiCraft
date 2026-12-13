package joinproto

import (
	"bytes"
	"errors"
	"testing"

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
	// Same inputs and answers as server/ocserverd/channel_join_test.go.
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
	if string(conf().Context) != "officraft-join-v1" {
		t.Fatalf("context %q, want the station's officraft-join-v1", conf().Context)
	}
	// A station without the context does not complete the AKE with this client.
	if _, err := run(t, newStationWith(t, opaque.DefaultConfiguration(), "pw-123456"), "pw-123456", tamper{}); !errors.Is(err, ErrAuth) {
		t.Fatalf("station without the context: want ErrAuth, got %v", err)
	}
}

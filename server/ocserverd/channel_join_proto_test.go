package main

import (
	"bytes"
	"crypto/sha512"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/bytemare/opaque"
)

// Fixed inputs, the same in frontend/channelwasm/joinproto's tests.
var (
	kaSession     = bytes.Repeat([]byte{7}, 64)
	kaClientNonce = bytes.Repeat([]byte{1}, 32)
	kaServerNonce = bytes.Repeat([]byte{2}, 32)
)

func kaCode(t *testing.T, session, clientNonce, browser, serverNonce, server []byte) string {
	t.Helper()
	c := joinCommitment(clientNonce, browser)
	tr := joinTranscript([]byte("ke1"), c, []byte("ke2"), server, serverNonce)
	code, err := joinConfirmationCode(session, tr, clientNonce, serverNonce, browser, server)
	if err != nil {
		t.Fatal(err)
	}
	return code
}

func TestJoinConfirmationCodeKnownAnswers(t *testing.T) {
	honest := kaCode(t, kaSession, kaClientNonce, []byte("browser-spki"), kaServerNonce, []byte("server-spki"))
	if honest != "986297" {
		t.Fatalf("known-answer code drifted: %s", honest)
	}
	// A relay in the middle runs two sessions. Victim side: the victim's key
	// and nonce, the relay's server key and nonce. Station side: the relay's
	// browser key and nonce, the station's key and nonce. All fixed before
	// either reveal, so the two codes agree only by chance.
	victim := kaCode(t, kaSession, kaClientNonce, []byte("browser-spki"), bytes.Repeat([]byte{3}, 32), []byte("relay-server-spki"))
	station := kaCode(t, bytes.Repeat([]byte{8}, 64), bytes.Repeat([]byte{4}, 32), []byte("relay-browser-spki"), kaServerNonce, []byte("server-spki"))
	if victim != "560442" || station != "006102" {
		t.Fatalf("relay vectors drifted: victim %s station %s", victim, station)
	}
	for name, other := range map[string]string{
		"browser key":  kaCode(t, kaSession, kaClientNonce, []byte("relay-spki"), kaServerNonce, []byte("server-spki")),
		"server key":   kaCode(t, kaSession, kaClientNonce, []byte("browser-spki"), kaServerNonce, []byte("relay-spki")),
		"client nonce": kaCode(t, kaSession, bytes.Repeat([]byte{9}, 32), []byte("browser-spki"), kaServerNonce, []byte("server-spki")),
		"server nonce": kaCode(t, kaSession, kaClientNonce, []byte("browser-spki"), bytes.Repeat([]byte{9}, 32), []byte("server-spki")),
		"session":      kaCode(t, bytes.Repeat([]byte{8}, 64), kaClientNonce, []byte("browser-spki"), kaServerNonce, []byte("server-spki")),
	} {
		if other == honest {
			t.Errorf("changing the %s left the code at %s", name, honest)
		}
	}
}

// The browser half (frontend/channelwasm/joinproto) is another Go module, so
// the two halves meet in vectors committed beside it: each half writes its own
// file and checks its current code still reproduces it, and opens the other's.
const joinVectorsDir = "../../frontend/channelwasm/joinproto/testdata"

// OC_WRITE_JOIN_VECTORS=1 rewrites station.json instead of checking it.
var writeJoinVectors = os.Getenv("OC_WRITE_JOIN_VECTORS") != ""

type joinStationVectors struct {
	Note     string `json:"_note"`
	Password string `json:"password"`
	Record   []byte `json:"record"`
	CredID   []byte `json:"cred_id"`
	Conf     string `json:"conf"`
	S2C      []byte `json:"s2c"`
}

type joinBrowserVectors struct {
	KE1        []byte `json:"ke1"`
	Commitment []byte `json:"commitment"`
	KE2        []byte `json:"ke2"`
	KE3        []byte `json:"ke3"`
	Session    []byte `json:"session"`
	C2S        []byte `json:"c2s"`
}

const joinStationVectorsNote = "Password-join vectors, station half. Written by server/ocserverd: " +
	"OC_WRITE_JOIN_VECTORS=1 go test -run TestPasswordJoinVectors . (record and seal nonce are random each time). " +
	"Both halves derive the station key material from the fixed strings in joinVectorKeyMaterial / vectorKeyMaterial, so no key is stored here. " +
	"frontend/channelwasm/joinproto joins against that key material and record and opens s2c; ocserverd checks the record " +
	"still serves a join and that its seal reproduces s2c, and answers browser.json's ke1 with its own OPAQUE server and the " +
	"fixed KE2 inputs both halves write out (joinVectorKE2Options / vectorKE2Options): it must reproduce browser.json's ke2 " +
	"and accept its ke3, so a setting only one half changed fails even after both files are rewritten. After rewriting this " +
	"file, rewrite browser.json, then the expected values the two tests write out (the confirmation code changes with every " +
	"rewrite, as the record does)."

// joinVectorKeyMaterial is derived from fixed strings, the same in
// frontend/channelwasm/joinproto's vectorKeyMaterial: a test key that the
// secret scan rightly would not accept as a committed blob.
func joinVectorKeyMaterial() []byte {
	g := joinOpaqueConf().AKE.Group()
	sk := g.HashToScalar([]byte("officraft password-join vectors"), []byte("officraft-join-vectors-key"))
	seed := sha512.Sum512([]byte("officraft password-join vectors: OPRF seed"))
	skm := opaque.ServerKeyMaterial{Identity: []byte(joinOpaqueServerID), PrivateKey: sk,
		PublicKeyBytes: g.Base().Multiply(sk).Encode(), OPRFGlobalSeed: seed[:]}
	return skm.Encode()
}

// joinVectorKE2Options are the station's random KE2 inputs, fixed, the same as
// frontend/channelwasm/joinproto's vectorKE2Options. With them this station's
// own server must answer the browser's KE1 with the very KE2 the browser
// finished: the context and the other AKE-only settings sit in no envelope and
// no sealed blob, so nothing else would notice the halves disagreeing on them.
func joinVectorKE2Options() *opaque.ServerOptions {
	return &opaque.ServerOptions{
		MaskingNonce: bytes.Repeat([]byte{5}, 32),
		AKE: &opaque.AKEOptions{Nonce: bytes.Repeat([]byte{6}, 32),
			SecretKeyShareSeed: []byte("officraft password-join vectors: station key share")},
	}
}

// joinVectorStack is a station holding station.json's record under the key
// material both halves derive.
func joinVectorStack(t *testing.T, st joinStationVectors) enforceStack {
	t.Helper()
	keyPath := filepath.Join(t.TempDir(), channelOpaqueKeyFileName)
	if err := os.WriteFile(keyPath, joinVectorKeyMaterial(), 0o600); err != nil {
		t.Fatal(err)
	}
	stk := passwordJoinStackOn(t, keyPath)
	blob, _ := json.Marshal(storedOpaqueRecord{Record: st.Record, CredID: st.CredID, SKMFP: stk.api.channelJoin.skmFP,
		PHCFP: phcFingerprint(stk.api.passwordHash), Conf: st.Conf})
	if err := stk.dal.PutSetting(settingOpaqueRecord, string(blob)); err != nil {
		t.Fatal(err)
	}
	return stk
}

func readJoinVectors(t *testing.T, name string, v any) {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(joinVectorsDir, name))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, v); err != nil {
		t.Fatalf("%s: %v", name, err)
	}
}

func TestPasswordJoinVectors(t *testing.T) {
	browser, server := []byte("browser-spki"), []byte("server-spki")
	kaTranscript := joinTranscript([]byte("ke1"), joinCommitment(kaClientNonce, browser), []byte("ke2"), server, kaServerNonce)
	reply := joinServerPayload{KeyID: "ck-0f1e2d3c4b5a", Status: "pending", ServerPublicKey: server, ConfirmationCode: "986297"}
	if writeJoinVectors {
		writeStationJoinVectors(t, kaTranscript, reply)
		return
	}
	var st joinStationVectors
	readJoinVectors(t, "station.json", &st)

	t.Run("the record it made still serves a join", func(t *testing.T) {
		stk := joinVectorStack(t, st)
		_, spki := newJoinBrowserKey(t)
		if r := browserJoin(t, stk.srv.URL, st.Password, "", spki, relay{}); r.stage != "ok" {
			t.Fatalf("join against station.json's record: stopped at %s: %d %s", r.stage, r.status, r.body)
		}
	})

	t.Run("its seal reproduces the answer the browser opens", func(t *testing.T) {
		got, err := joinSealWithNonce(kaSession, kaTranscript, "s2c", st.S2C[:joinGCMNonceLen], reply)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(got, st.S2C) {
			t.Fatalf("the sealed reply differs from station.json's s2c, which the browser's tests open: %x", got)
		}
	})

	t.Run("it finishes the browser's AKE and opens what the browser sealed, with its own session, transcript and keys", func(t *testing.T) {
		var bv joinBrowserVectors
		readJoinVectors(t, "browser.json", &bv)
		stk := joinVectorStack(t, st)
		rec, err := stk.api.currentOpaqueRecord()
		if err != nil || rec == nil {
			t.Fatalf("station.json's record: %v %v", rec, err)
		}
		srv, err := stk.api.channelJoin.server()
		if err != nil {
			t.Fatal(err)
		}
		ke1, err := srv.Deserialize.KE1(bv.KE1)
		if err != nil {
			t.Fatalf("browser.json's ke1: %v", err)
		}
		ke2, out, err := srv.GenerateKE2(ke1, rec, joinVectorKE2Options())
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(ke2.Serialize(), bv.KE2) {
			t.Fatalf("this station answers browser.json's ke1 with a ke2 other than the one the browser finished:\n got %x\nwant %x", ke2.Serialize(), bv.KE2)
		}
		ke3, err := srv.Deserialize.KE3(bv.KE3)
		if err != nil || srv.LoginFinish(ke3, out.ClientMAC) != nil {
			t.Fatalf("this station refuses browser.json's ke3: %v", err)
		}
		if !bytes.Equal(out.SessionSecret, bv.Session) {
			t.Fatalf("session: this station %x, browser.json %x", out.SessionSecret, bv.Session)
		}
		tr := joinTranscript(bv.KE1, bv.Commitment, bv.KE2, server, kaServerNonce)
		var p joinClientPayload
		if err := joinOpen(out.SessionSecret, tr, "c2s", bv.C2S, &p); err != nil {
			t.Fatalf("open browser.json's c2s: %v", err)
		}
		nonce, _ := hex.DecodeString("6ae6783f4fbde91b6eb88b73a48ed247dbe5882e2579683432c1bfc525454add")
		want := joinClientPayload{Code: "123456", Label: "iPhone Safari", PublicKey: browser, Nonce: nonce}
		if !reflect.DeepEqual(p, want) {
			t.Fatalf("browser payload: want %+v, got %+v", want, p)
		}
		if !bytes.Equal(joinCommitment(p.Nonce, p.PublicKey), bv.Commitment) {
			t.Fatal("the revealed nonce and key do not open the browser's commitment")
		}
		code, err := joinConfirmationCode(out.SessionSecret, tr, p.Nonce, kaServerNonce, p.PublicKey, server)
		if err != nil {
			t.Fatal(err)
		}
		if code != "318172" {
			t.Fatalf("confirmation code: want 318172 (the browser's tests pin the same), got %s", code)
		}
	})
}

func writeStationJoinVectors(t *testing.T, transcript []byte, reply joinServerPayload) {
	t.Helper()
	keyPath := filepath.Join(t.TempDir(), channelOpaqueKeyFileName)
	if err := os.WriteFile(keyPath, joinVectorKeyMaterial(), 0o600); err != nil {
		t.Fatal(err)
	}
	j, err := loadOrCreateChannelJoin(keyPath)
	if err != nil {
		t.Fatal(err)
	}
	blob, err := j.buildOpaqueRecord(joinTestPassword, "phc")
	if err != nil {
		t.Fatal(err)
	}
	var rec storedOpaqueRecord
	if err := json.Unmarshal([]byte(blob), &rec); err != nil {
		t.Fatal(err)
	}
	s2c, err := joinSeal(kaSession, transcript, "s2c", reply)
	if err != nil {
		t.Fatal(err)
	}
	out, _ := json.MarshalIndent(joinStationVectors{Note: joinStationVectorsNote, Password: joinTestPassword,
		Record: rec.Record, CredID: rec.CredID, Conf: rec.Conf, S2C: s2c}, "", "  ")
	if err := os.WriteFile(filepath.Join(joinVectorsDir, "station.json"), append(out, '\n'), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Logf("wrote %s", strings.TrimPrefix(filepath.Join(joinVectorsDir, "station.json"), "../../"))
}

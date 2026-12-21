package main

import (
	"bytes"
	"crypto/sha512"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"shared"
	"strings"
	"testing"

	"github.com/bytemare/opaque"
)

// Fixed inputs, the same in frontend/channelwasm/joinproto's tests.
var kaSession = bytes.Repeat([]byte{7}, 64)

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
	KE1     []byte `json:"ke1"`
	KE2     []byte `json:"ke2"`
	KE3     []byte `json:"ke3"`
	Session []byte `json:"session"`
	C2S     []byte `json:"c2s"`
}

const joinStationVectorsNote = "Password-join vectors, station half. Written by server/ocserverd: " +
	"OC_WRITE_JOIN_VECTORS=1 go test -run TestPasswordJoinVectors . (record and seal nonce are random each time). " +
	"Both halves derive the station key material from the fixed strings in joinVectorKeyMaterial / vectorKeyMaterial, so no key is stored here. " +
	"frontend/channelwasm/joinproto joins against that key material and record and opens s2c; ocserverd checks the record " +
	"still serves a join and that its seal reproduces s2c, and answers browser.json's ke1 with its own OPAQUE server and the " +
	"fixed KE2 inputs both halves write out (joinVectorKE2Options / vectorKE2Options): it must reproduce browser.json's ke2 " +
	"and accept its ke3, so a setting only one half changed fails even after both files are rewritten. After rewriting this " +
	"file, rewrite browser.json."

// joinVectorKeyMaterial is derived from fixed strings, the same in
// frontend/channelwasm/joinproto's vectorKeyMaterial: a test key that the
// secret scan rightly would not accept as a committed blob.
func joinVectorKeyMaterial() []byte {
	g := joinOpaqueConf().AKE.Group()
	sk := g.HashToScalar([]byte("officraft password-join vectors"), []byte("officraft-join-vectors-key"))
	seed := sha512.Sum512([]byte("officraft password-join vectors: OPRF seed"))
	skm := opaque.ServerKeyMaterial{Identity: []byte(shared.ChannelServerName), PrivateKey: sk,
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
	setEnforceSwitch(t, stk, true)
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
	kaTranscript := joinTranscript([]byte("ke1"), []byte("ke2"), server)
	reply := joinServerPayload{KeyID: "ck-0f1e2d3c4b5a", Status: "active", ServerPublicKey: server, Token: "owner-token-vector", ExpiresIn: 7200}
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
		got, err := joinSealWithNonce(kaSession, kaTranscript, shared.ChannelJoinToBrowser, st.S2C[:joinGCMNonceLen], reply)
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
		tr := joinTranscript(bv.KE1, bv.KE2, server)
		var p joinClientPayload
		if err := joinOpen(out.SessionSecret, tr, shared.ChannelJoinToStation, bv.C2S, &p); err != nil {
			t.Fatalf("open browser.json's c2s: %v", err)
		}
		want := joinClientPayload{Code: "123456", Label: "iPhone Safari", PublicKey: browser}
		if !reflect.DeepEqual(p, want) {
			t.Fatalf("browser payload: want %+v, got %+v", want, p)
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
	s2c, err := joinSeal(kaSession, transcript, shared.ChannelJoinToBrowser, reply)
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

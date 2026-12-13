package main

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// fakeJoinStation answers one join connection on a loopback socket the way
// the station does: TLS 1.3, join ALPN, any client key. It records the body
// it received (if any) and the client key the handshake proved.
type fakeJoinStation struct {
	spki      []byte
	conf      *tls.Config
	gotBody   chan string
	gotClient chan []byte
	done      chan struct{}
}

func newFakeJoinStation(t *testing.T, answer string) *fakeJoinStation {
	t.Helper()
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	cert, err := selfSignedCert(k)
	if err != nil {
		t.Fatal(err)
	}
	spki, _ := x509.MarshalPKIXPublicKey(&k.PublicKey)
	f := &fakeJoinStation{
		spki: spki,
		conf: &tls.Config{
			MinVersion:   tls.VersionTLS13,
			Certificates: []tls.Certificate{cert},
			ClientAuth:   tls.RequireAnyClientCert,
			NextProtos:   []string{"http/1.1", channelJoinALPN},
		},
		gotBody: make(chan string, 1), gotClient: make(chan []byte, 1), done: make(chan struct{}),
	}
	// A loopback socket, not net.Pipe: an unbuffered pipe deadlocks the TLS
	// alert a refusing client sends.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		c, err := ln.Accept()
		if err != nil {
			close(f.done)
			return
		}
		f.serve(c, answer)
	}()
	prev := joinDial
	joinDial = func(ctx context.Context, base string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", ln.Addr().String())
	}
	t.Cleanup(func() { joinDial = prev })
	return f
}

func (f *fakeJoinStation) serve(c net.Conn, answer string) {
	defer close(f.done)
	tc := tls.Server(c, f.conf)
	defer tc.Close()
	if err := tc.Handshake(); err != nil {
		return
	}
	f.gotClient <- tc.ConnectionState().PeerCertificates[0].RawSubjectPublicKeyInfo
	req, err := http.ReadRequest(bufio.NewReader(tc))
	if err != nil {
		return
	}
	b, _ := io.ReadAll(req.Body)
	f.gotBody <- req.Method + " " + req.URL.Path + " " + string(b)
	_, _ = io.WriteString(tc, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: "+
		strconv.Itoa(len(answer))+"\r\n\r\n"+answer)
}

func digestOf(spki []byte) []byte {
	s := sha256.Sum256(spki)
	return s[:]
}

func TestParsePinnedServerKeyWantsTheFullDigest(t *testing.T) {
	full := "24964ac2f4a5d2f9b95149c4ba99cfd949acc6463259e363e6b11142337637ea"
	for _, in := range []string{full, "sha256:" + full, strings.ToUpper(full)} {
		b, err := parsePinnedServerKey(in)
		if err != nil || len(b) != 32 || b[0] != 0x24 || b[31] != 0xea {
			t.Errorf("parsePinnedServerKey(%q) = %x, %v; want the 32 digest bytes", in, b, err)
		}
	}
	for _, in := range []string{"", full[:16], full[:63], full + "00", "zz" + full[2:]} {
		if _, err := parsePinnedServerKey(in); err == nil || err.Error() != "--server-key must be the 64-hex SHA-256 of the station's identity key" {
			t.Errorf("parsePinnedServerKey(%q): want refusal, got %v", in, err)
		}
	}
}

func TestJoinWithCodeSendsTheCodeOnlyToThePinnedStationAndRemembersItsKey(t *testing.T) {
	st := newFakeJoinStation(t, `{"token":"tok-new","expires_in":60,"machine_id":"m-new"}`)
	dir := t.TempDir()
	// A previous install's key: a rejoin must replace it, not reuse it.
	if err := os.WriteFile(filepath.Join(dir, channelKeyFile), []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	res, err := joinWithCode("https://station.example", digestOf(st.spki), "code-123", "box", dir)
	if err != nil {
		t.Fatalf("join: %v", err)
	}
	if res.Token != "tok-new" || res.MachineID != "m-new" {
		t.Fatalf("join result %+v, want tok-new / m-new", res)
	}
	<-st.done
	if body := <-st.gotBody; body != `POST /api/machines/channel-join {"join_code":"code-123","label":"box"}` {
		t.Errorf("station received %q", body)
	}
	pub, err := os.ReadFile(filepath.Join(dir, channelServerFile))
	if err != nil || string(pub) != base64.StdEncoding.EncodeToString(st.spki)+"\n" {
		t.Errorf("remembered station key %q (%v), want the full key the station presented", pub, err)
	}
	raw, _ := os.ReadFile(filepath.Join(dir, channelKeyFile))
	block, _ := pem.Decode(raw)
	if block == nil {
		t.Fatalf("key file is not PEM: %q", raw)
	}
	k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	spki, _ := x509.MarshalPKIXPublicKey(&k.(*ecdsa.PrivateKey).PublicKey)
	if got := <-st.gotClient; string(got) != string(spki) {
		t.Error("the key on disk is not the key the join registered")
	}
	if info, _ := os.Stat(filepath.Join(dir, channelKeyFile)); info.Mode().Perm() != 0o600 {
		t.Errorf("key file mode %v, want 0600", info.Mode().Perm())
	}
	// The warden's ordinary channel state loads what the join left behind.
	cs, err := loadChannelState(dir)
	if err != nil || string(cs.serverKey) != string(st.spki) || string(cs.spki) != string(spki) {
		t.Errorf("loadChannelState after join: %v", err)
	}
}

func TestJoinWithCodeRefusesAStationWithAnotherKeyBeforeSendingTheCode(t *testing.T) {
	st := newFakeJoinStation(t, `{"token":"tok","machine_id":"m"}`)
	dir := t.TempDir()
	other, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	otherSPKI, _ := x509.MarshalPKIXPublicKey(&other.PublicKey)

	_, err := joinWithCode("https://station.example", digestOf(otherSPKI), "code-secret", "box", dir)
	if !errors.Is(err, errJoinServerKeyMismatch) {
		t.Fatalf("join against a station with another key: want errJoinServerKeyMismatch, got %v", err)
	}
	<-st.done
	select {
	case body := <-st.gotBody:
		t.Fatalf("the station received a request after a key mismatch: %q", body)
	default:
	}
	for _, f := range []string{channelKeyFile, channelServerFile} {
		if _, err := os.Stat(filepath.Join(dir, f)); !os.IsNotExist(err) {
			t.Errorf("%s written after a refused join (stat err %v)", f, err)
		}
	}
}

func TestJoinTLSConfigComparesTheWholeKeyDigestAndWantsTheJoinProtocol(t *testing.T) {
	k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	cert, _ := selfSignedCert(k)
	leaf, _ := x509.ParseCertificate(cert.Certificate[0])
	good := digestOf(leaf.RawSubjectPublicKeyInfo)
	flipped := append([]byte(nil), good...)
	flipped[31] ^= 1

	var got []byte
	conf := joinTLSConfig(cert, good, &got)
	if err := conf.VerifyConnection(tls.ConnectionState{PeerCertificates: []*x509.Certificate{leaf}, NegotiatedProtocol: channelJoinALPN}); err != nil || string(got) != string(leaf.RawSubjectPublicKeyInfo) {
		t.Errorf("matching key: err %v", err)
	}
	if err := joinTLSConfig(cert, flipped, &got).VerifyConnection(tls.ConnectionState{PeerCertificates: []*x509.Certificate{leaf}, NegotiatedProtocol: channelJoinALPN}); !errors.Is(err, errJoinServerKeyMismatch) {
		t.Errorf("one bit off: want mismatch, got %v", err)
	}
	if err := conf.VerifyConnection(tls.ConnectionState{}); !errors.Is(err, errJoinServerKeyMismatch) {
		t.Errorf("no server certificate: want mismatch, got %v", err)
	}
	err := conf.VerifyConnection(tls.ConnectionState{PeerCertificates: []*x509.Certificate{leaf}, NegotiatedProtocol: "http/1.1"})
	if err == nil || err.Error() != "the station does not accept joining with an install command (upgrade the station)" {
		t.Errorf("station that did not take the join protocol: got %v", err)
	}
	if len(conf.NextProtos) != 1 || conf.NextProtos[0] != "officraft-join/1" {
		t.Errorf("NextProtos = %v, want only officraft-join/1", conf.NextProtos)
	}
}

func TestParseInstallArgs(t *testing.T) {
	noEnv := func(string) string { return "" }
	a, err := parseInstallArgs([]string{"--force", "--base", "https://s.example", "--server-key=abc", "--join-code", "c"}, noEnv)
	if err != nil || !a.force || a.base != "https://s.example" || a.serverKey != "abc" || a.joinCode != "c" {
		t.Errorf("full form: %+v %v", a, err)
	}
	if a, err := parseInstallArgs([]string{"--force"}, noEnv); err != nil || !a.force || a.joinCode != "" {
		t.Errorf("classic form: %+v %v", a, err)
	}
	staleEnv := func(k string) string { return map[string]string{"OC_JOIN_CODE": "stale"}[k] }
	a, err = parseInstallArgs([]string{"--force", "--base", "https://s.example", "--server-key", "abc", "--join-code", "fresh"}, staleEnv)
	if want := (installArgs{force: true, base: "https://s.example", serverKey: "abc", joinCode: "fresh"}); err != nil || a != want {
		t.Errorf("flag and OC_JOIN_CODE both set: got %+v %v, want %+v (the flag)", a, err, want)
	}
	for _, args := range [][]string{
		{"--join-code", "c"},
		{"--base", "https://s", "--join-code", "c"},
		{"--join-code"},
		{"--bogus", "x"},
	} {
		if _, err := parseInstallArgs(args, noEnv); err == nil {
			t.Errorf("parseInstallArgs(%q): want an error", args)
		}
	}
}

// The install after a successful join builds the real host seam, which a test
// binary must never reach (see hostSeam), so the station here answers no
// credential: what is observed is that the code from the environment is what
// reached the station.
func TestInstallSendsTheJoinCodeFromTheEnvironment(t *testing.T) {
	st := newFakeJoinStation(t, `{}`)
	env := func(k string) string {
		return map[string]string{"HOME": t.TempDir(), "OC_JOIN_CODE": "code-from-env"}[k]
	}
	var out strings.Builder
	rc := realMain([]string{"install", "--force", "--base", "https://station.example", "--server-key", hex.EncodeToString(digestOf(st.spki))}, env, &out)
	// realMain has returned, so a join it made is already answered.
	select {
	case body := <-st.gotBody:
		if body != `POST /api/machines/channel-join {"join_code":"code-from-env","label":"`+hostnameForTest(t)+`"}` {
			t.Errorf("station received %q", body)
		}
	case <-time.After(5 * time.Second):
		t.Errorf("the station received no join; install printed %q", out.String())
	}
	want := "[ocwarden install] FATAL: joining the station failed: the station answered no usable credential\n" +
		"[ocwarden install] Get a fresh install command from the console (Monitor › Machines) and run it again; a join code works once, for 10 minutes.\n"
	if rc != 1 || out.String() != want {
		t.Errorf("install: want rc 1 and\n%s\ngot rc %d and\n%s", want, rc, out.String())
	}
}

func hostnameForTest(t *testing.T) string {
	t.Helper()
	h, err := os.Hostname()
	if err != nil {
		t.Fatal(err)
	}
	return h
}

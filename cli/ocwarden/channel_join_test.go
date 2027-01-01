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
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"shared"
	"slices"
	"strconv"
	"strings"
	"sync"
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
	return newFakeJoinStationWithKey(t, answer, k)
}

// newFakeJoinStationWithKey presents k, so the join can be followed by the
// channel of a fakeStation holding the same identity key.
func newFakeJoinStationWithKey(t *testing.T, answer string, k *ecdsa.PrivateKey) *fakeJoinStation {
	t.Helper()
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
			NextProtos:   []string{"http/1.1", shared.ChannelJoinALPN},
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
	if err := conf.VerifyConnection(tls.ConnectionState{PeerCertificates: []*x509.Certificate{leaf}, NegotiatedProtocol: shared.ChannelJoinALPN}); err != nil || string(got) != string(leaf.RawSubjectPublicKeyInfo) {
		t.Errorf("matching key: err %v", err)
	}
	if err := joinTLSConfig(cert, flipped, &got).VerifyConnection(tls.ConnectionState{PeerCertificates: []*x509.Certificate{leaf}, NegotiatedProtocol: shared.ChannelJoinALPN}); !errors.Is(err, errJoinServerKeyMismatch) {
		t.Errorf("one bit off: want mismatch, got %v", err)
	}
	if err := conf.VerifyConnection(tls.ConnectionState{}); !errors.Is(err, errJoinServerKeyMismatch) {
		t.Errorf("no server certificate: want mismatch, got %v", err)
	}
	err := conf.VerifyConnection(tls.ConnectionState{PeerCertificates: []*x509.Certificate{leaf}, NegotiatedProtocol: "http/1.1"})
	if err == nil || err.Error() != "the station does not accept joining with an install command (upgrade the station)" {
		t.Errorf("station that did not take the join protocol: got %v", err)
	}
	if len(conf.NextProtos) != 1 || conf.NextProtos[0] != shared.ChannelJoinALPN {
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
	if a, err := parseInstallArgs([]string{"--force"}, staleEnv); err != nil || a != (installArgs{force: true}) {
		t.Errorf("classic form with a leftover OC_JOIN_CODE: got %+v %v, want the classic install", a, err)
	}
	together := "--base, --server-key and --join-code (or OC_JOIN_CODE) go together (copy the whole install command)"
	for _, tc := range []struct {
		args []string
		want string
	}{
		{[]string{"--join-code", "c"}, together},
		{[]string{"--base", "https://s", "--join-code", "c"}, together},
		{[]string{"--join-code"}, "--join-code needs a value"},
		{[]string{"--bogus", "x"}, `unknown flag "--bogus"`},
		{[]string{"--force=no"}, `unknown flag "--force=no"`},
		{[]string{"--force", "now"}, `unexpected argument "now"`},
	} {
		if _, err := parseInstallArgs(tc.args, noEnv); err == nil || err.Error() != tc.want {
			t.Errorf("parseInstallArgs(%q): got error %v, want %q", tc.args, err, tc.want)
		}
	}
}

const wantInstallUsage = "usage: ocwarden install [--force] [--canonical] [--base <url> --server-key <sha256> --join-code <code>]\n" +
	"  Installs and starts the warden service on this machine (launchd on macOS, systemd --user on Linux).\n" +
	"  --force       replace a warden already installed here, also one that belongs to another machine.\n" +
	"                An install with a join code always does.\n" +
	"  --canonical   this warden is the main station's. For another station set OC_NAMESPACE=<name>. A warden\n" +
	"                run from a station's warden folder needs neither.\n" +
	"  --base        the station's address.\n" +
	"  --server-key  the 64-hex SHA-256 of the station's identity key.\n" +
	"  --join-code   the one-time code from the console (or set OC_JOIN_CODE).\n" +
	"  --base, --server-key and the join code go together. Without them, set OC_BASE and OC_TOKEN.\n" +
	"  -h, --help    print this and install nothing.\n"

// The environment holds everything an install needs, as a member's does.
func TestInstallHelpAndRefusedArgumentsInstallNothing(t *testing.T) {
	for _, tc := range []struct {
		args []string
		rc   int
		want string
	}{
		{[]string{"--help"}, 0, wantInstallUsage},
		{[]string{"-h"}, 0, wantInstallUsage},
		{[]string{"--force", "--help"}, 0, wantInstallUsage},
		{[]string{"--base", "https://station.example", "--server-key", strings.Repeat("ab", 32), "--join-code", "c", "--help"}, 0, wantInstallUsage},
		{[]string{"--yolo"}, 2, "[ocwarden install] FATAL: unknown flag \"--yolo\"\n" + wantInstallUsage},
		{[]string{"--force", "help"}, 2, "[ocwarden install] FATAL: unexpected argument \"help\"\n" + wantInstallUsage},
	} {
		t.Run(strings.Join(tc.args, " "), func(t *testing.T) {
			home := t.TempDir()
			sys := joinedInstallHost(t, home)
			dials := countJoinDials(t)
			env := func(k string) string {
				return map[string]string{"HOME": home, "OC_BASE": "https://station.example", "OC_TOKEN": jwtWardenOne}[k]
			}
			var out strings.Builder
			rc := realMain(append([]string{"install"}, tc.args...), env, &out)
			if rc != tc.rc || out.String() != tc.want {
				t.Errorf("want rc %d and\n%s\ngot rc %d and\n%s", tc.rc, tc.want, rc, out.String())
			}
			if len(sys.calls) != 0 || *dials != 0 {
				t.Errorf("host calls %v, connections to the station %d; want none", sys.calls, *dials)
			}
			if left, err := os.ReadDir(home); err != nil || len(left) != 0 {
				t.Errorf("HOME holds %v (err %v), want it empty", left, err)
			}
		})
	}
}

// joinInstallSeam stands in for the host the install runs on: claude is the
// path the runtime lookup finds ("" = none), the ocagent download fails the
// test if it is reached, and on Linux systemd is booted with linger on.
func joinInstallSeam(t *testing.T, claude string) *sysRecorder {
	t.Helper()
	sys := newSysRecorder()
	sys.perms[systemdBootedMarker] = 0o755
	sys.run = func(argv string, _ int) (string, error) {
		if strings.HasPrefix(argv, "loginctl show-user ") {
			return "yes\n", nil
		}
		return "", nil
	}
	prev := newHostSeam
	newHostSeam = func() hostSeam {
		return hostSeam{
			sys:          sys.ops(),
			versionProbe: func(string, string, string) error { return nil },
			findClaude:   func(func(string) string) string { return claude },
			findCodex:    func(func(string) string) string { return "" },
			agentGet: func(string, string) getter {
				return func(path string) (int, []byte, error) {
					t.Errorf("the install downloaded %s", path)
					return 0, nil, errors.New("no download in this test")
				}
			},
			agentProbe: func(string) error { return nil },
		}
	}
	t.Cleanup(func() { newHostSeam = prev })
	return sys
}

// countJoinDials wraps whatever joinDial is now and reports how often the
// install opened a connection to the station.
func countJoinDials(t *testing.T) *int {
	t.Helper()
	n := 0
	prev := joinDial
	joinDial = func(ctx context.Context, base string) (net.Conn, error) {
		n++
		return prev(ctx, base)
	}
	t.Cleanup(func() { joinDial = prev })
	return &n
}

// testExe is the path the install copies itself from: this test binary.
func testExe(t *testing.T) string {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if r, err := filepath.EvalSymlinks(exe); err == nil {
		exe = r
	}
	return exe
}

// preflightLog is what the install prints before the join on this test's
// host: HOME=home, station base, claude at claude ("" = none found).
func preflightLog(t *testing.T, base, home, claude string, joining bool) string {
	t.Helper()
	exe := testExe(t)
	agentURL := base + "/api/agent/binary?os=" + runtime.GOOS + "&arch=" + runtime.GOARCH
	download := "DOWNLOAD " + agentURL
	if joining {
		download = "WILL DOWNLOAD " + agentURL + " through the encrypted channel after joining"
	}
	if runtime.GOOS == "linux" {
		log := "[ocwarden install] resolved: ROOT=" + home + "/.officraft HOME=" + home + " OC_BASE=" + base + " OC_ID=<derive-from-token-sub>\n" +
			"[ocwarden install] targets:  TOKFILE=" + home + "/.officraft/warden/exec-warden.tok UNIT=" + home + "/.config/systemd/user/com.officraft.ocwarden.service BIN=" + home + "/.officraft/warden/ocwarden SRC=" + exe + "\n" +
			"[ocwarden install] ocagent:  " + download + " -> BIN=" + home + "/.officraft/warden/ocagent (home sibling; runtime-discovered, not in unit)\n"
		if claude != "" {
			log += "[ocwarden install] claude:   " + claude + " (stamped OC_CLAUDE_BIN into the unit)\n" +
				"[ocwarden install] --force: skipping one-warden-per-machine guard\n" +
				"[ocwarden install] linger already on for uid " + strconv.Itoa(os.Getuid()) + "\n"
		}
		return log
	}
	log := "[ocwarden install] resolved: ROOT=" + home + "/.officraft HOME=" + home + " OC_BASE=" + base + " OC_ID=<derive-from-token-sub>\n" +
		"[ocwarden install] targets:  TOKFILE=" + home + "/.officraft/warden/exec-warden.tok PLIST=" + home + "/Library/LaunchAgents/com.officraft.ocwarden.plist BIN=" + home + "/.officraft/warden/ocwarden SRC=" + exe + "\n" +
		"[ocwarden install] ocagent:  " + download + " -> BIN=" + home + "/.officraft/warden/ocagent (home sibling; runtime-discovered, not in plist)\n"
	if claude != "" {
		log += "[ocwarden install] claude:   " + claude + " (stamped OC_CLAUDE_BIN into the plist)\n" +
			"[ocwarden install] --force: skipping one-warden-per-machine guard\n"
	}
	return log
}

func TestInstallSendsTheJoinCodeFromTheEnvironment(t *testing.T) {
	st := newFakeJoinStation(t, `{}`)
	joinInstallSeam(t, "/opt/claude")
	home := t.TempDir()
	env := func(k string) string {
		return map[string]string{"HOME": home, "OC_JOIN_CODE": "code-from-env"}[k]
	}
	var out strings.Builder
	rc := realMain([]string{"install", "--force", "--canonical", "--base", "https://station.example", "--server-key", hex.EncodeToString(digestOf(st.spki))}, env, &out)
	// realMain has returned, so a join it made is already answered.
	select {
	case body := <-st.gotBody:
		if body != `POST /api/machines/channel-join {"join_code":"code-from-env","label":"`+hostnameForTest(t)+`"}` {
			t.Errorf("station received %q", body)
		}
	case <-time.After(5 * time.Second):
		t.Errorf("the station received no join; install printed %q", out.String())
	}
	want := preflightLog(t, "https://station.example", home, "/opt/claude", true) +
		"[ocwarden install] FATAL: joining the station failed: the station answered no usable credential\n" +
		"[ocwarden install] Get a fresh install command from the console (Monitor › Machines) and run it again; a join code works once, for 10 minutes.\n"
	if rc != 1 || out.String() != want {
		t.Errorf("install: want rc 1 and\n%s\ngot rc %d and\n%s", want, rc, out.String())
	}
}

func TestInstallOnAMachineWithoutClaudeOrCodexKeepsTheJoinCodeAndRegistersNothing(t *testing.T) {
	st := newFakeJoinStation(t, `{"token":"tok-new","machine_id":"m-new"}`)
	dials := countJoinDials(t)
	sys := joinInstallSeam(t, "")
	home := t.TempDir()
	env := func(k string) string { return map[string]string{"HOME": home}[k] }
	var out strings.Builder
	rc := realMain([]string{"install", "--force", "--canonical", "--base", "https://station.example", "--server-key", hex.EncodeToString(digestOf(st.spki)), "--join-code", "code-123"}, env, &out)

	want := preflightLog(t, "https://station.example", home, "", true) +
		"[ocwarden install] FATAL: neither Claude Code nor Codex is installed on this machine — NOTHING was installed\n" +
		"[ocwarden install] FATAL: install one of them and run it once to sign in:\n" +
		"[ocwarden install] FATAL:   Claude Code: curl -fsSL https://claude.ai/install.sh | bash   (then sign in: claude)\n" +
		"[ocwarden install] FATAL:   Codex:       curl -fsSL https://chatgpt.com/codex/install.sh | sh   (then sign in: codex)\n" +
		"[ocwarden install] FATAL:   already installed elsewhere? set OC_CLAUDE_BIN or OC_CODEX_BIN to its absolute path\n" +
		"[ocwarden install] FATAL: runtime_bin_unresolved: install Claude Code or Codex, or set OC_CLAUDE_BIN/OC_CODEX_BIN\n" +
		"[ocwarden install] The join code in this command was NOT used and this machine registered nothing with the station: once the problem above is fixed, run the same command again (it works until 10 minutes after it was generated, unless the station restarts before then) or get a fresh one from the console (Monitor › Machines).\n"
	if rc != 1 || out.String() != want {
		t.Errorf("install: want rc 1 and\n%s\ngot rc %d and\n%s", want, rc, out.String())
	}
	if *dials != 0 {
		t.Errorf("the install opened %d connection(s) to the station; want none, so the join code stays unused", *dials)
	}
	if len(sys.calls) != 0 {
		t.Errorf("the refused install touched the host: %v", sys.calls)
	}
	for _, f := range []string{channelKeyFile, channelServerFile} {
		if _, err := os.Stat(filepath.Join(home, ".officraft", "warden", f)); !os.IsNotExist(err) {
			t.Errorf("%s exists after a refused install (stat err %v)", f, err)
		}
	}
}

func TestInstallThatFailsAfterJoiningSaysTheMachineJoinedAndTheCodeIsSpent(t *testing.T) {
	st := newFakeJoinStation(t, `{"token":"tok-new","machine_id":"m-new"}`)
	sys := joinInstallSeam(t, "/opt/claude")
	home := t.TempDir()
	sys.fail["mkdir "+home+"/.officraft/warden 755"] = errors.New("read-only file system")
	env := func(k string) string { return map[string]string{"HOME": home}[k] }
	var out strings.Builder
	rc := realMain([]string{"install", "--force", "--canonical", "--base", "https://station.example", "--server-key", hex.EncodeToString(digestOf(st.spki)), "--join-code", "code-123"}, env, &out)

	if body := <-st.gotBody; body != `POST /api/machines/channel-join {"join_code":"code-123","label":"`+hostnameForTest(t)+`"}` {
		t.Errorf("station received %q", body)
	}
	want := preflightLog(t, "https://station.example", home, "/opt/claude", true) +
		"[ocwarden install] joined the station as machine m-new; station key remembered in " + home + "/.officraft/warden/channel-server.pub\n" +
		"[ocwarden install] FATAL: mkdir bin dir " + home + "/.officraft/warden: read-only file system\n" +
		"[ocwarden install] This machine HAS joined the station as machine m-new: its new key is registered there and the join code in this command is used up, so running this command again fails. " +
		"The install stopped at the error above, so the warden may not be running. " +
		"Fix the problem, then get a fresh install command from the console (Monitor › Machines, \"Install\" in this machine's menu, \"Reinstall\" while it is online) and run it; it replaces this key with a new one.\n"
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

// joinedInstallHost is a host the whole install succeeds on: claude at
// /opt/claude, the service manager starts the warden and it stays up. Its
// ocagent getter goes to the station directly, like the real host seam's.
func joinedInstallHost(t *testing.T, home string) *sysRecorder {
	t.Helper()
	sys := newSysRecorder()
	exe := testExe(t)
	sys.files[exe] = "OCWARDEN-BYTES"
	sys.files[filepath.Join(filepath.Dir(exe), "officraft")] = "ANCHOR-BYTES"
	uid := strconv.Itoa(os.Getuid())
	if runtime.GOOS == "linux" {
		m := newFakeUserManager(sys)
		m.unitDir, m.runtimeDir, m.uid, m.linger = home+"/.config/systemd/user", "/run/user/"+uid, uid, true
	} else {
		target := "gui/" + uid + "/com.officraft.ocwarden"
		sys.run = func(argv string, nth int) (string, error) {
			if strings.HasPrefix(argv, "launchctl print "+target) && nth == 0 {
				return "", errors.New("Could not find service in domain")
			}
			return "\tpid = 4242\n", nil
		}
	}
	prev := newHostSeam
	newHostSeam = func() hostSeam {
		return hostSeam{
			sys:          sys.ops(),
			versionProbe: func(string, string, string) error { return nil },
			findClaude:   func(func(string) string) string { return "/opt/claude" },
			findCodex:    func(func(string) string) string { return "" },
			agentGet: func(base, token string) getter {
				return httpGetter(&http.Client{Timeout: 5 * time.Second}, base, token)
			},
			agentProbe: func(string) error { return nil },
		}
	}
	t.Cleanup(func() { newHostSeam = prev })
	return sys
}

func TestInstallWithAJoinCodeInstallsWithTheJoinedCredentialAndFetchesOcagentThroughTheChannel(t *testing.T) {
	var mu sync.Mutex
	var seen []string
	station := newFakeStation(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		via := "direct"
		if r.TLS != nil && len(r.TLS.PeerCertificates) == 1 {
			via = "channel"
		}
		mu.Lock()
		seen = append(seen, r.Method+" "+r.URL.RequestURI()+" "+r.Header.Get("Authorization")+" via "+via)
		mu.Unlock()
		_, _ = io.WriteString(w, "OCAGENT-BYTES")
	}))
	join := newFakeJoinStationWithKey(t, `{"token":"tok-new","machine_id":"m-new"}`, station.key)
	home := t.TempDir()
	sys := joinedInstallHost(t, home)
	env := func(k string) string { return map[string]string{"HOME": home}[k] }
	var out strings.Builder
	rc := realMain([]string{"install", "--force", "--canonical", "--base", station.srv.URL, "--server-key", hex.EncodeToString(digestOf(station.spki)), "--join-code", "code-123"}, env, &out)

	if body := <-join.gotBody; body != `POST /api/machines/channel-join {"join_code":"code-123","label":"`+hostnameForTest(t)+`"}` {
		t.Errorf("station received %q", body)
	}
	w := home + "/.officraft/warden"
	agentPath := "/api/agent/binary?os=" + runtime.GOOS + "&arch=" + runtime.GOARCH
	service := "[ocwarden install] plist rendered + lint-clean: " + home + "/Library/LaunchAgents/com.officraft.ocwarden.plist\n" +
		"[ocwarden install] bootstrapped + kickstarted com.officraft.ocwarden (exact label; python warden untouched)\n" +
		"[ocwarden install] verifying com.officraft.ocwarden is alive AND STABLE...\n" +
		"[ocwarden install] SUCCESS: com.officraft.ocwarden is running and STABLE (pid=4242 held >=6s). Logs: " + w + "/log/ocwarden.{out,err}.log\n"
	if runtime.GOOS == "linux" {
		service = "[ocwarden install] unit rendered: " + home + "/.config/systemd/user/com.officraft.ocwarden.service\n" +
			"[ocwarden install] enabled + restarted com.officraft.ocwarden.service (exact unit)\n" +
			"[ocwarden install] verifying com.officraft.ocwarden is alive AND STABLE...\n" +
			"[ocwarden install] SUCCESS: com.officraft.ocwarden is running and STABLE (pid=4001 held >=6s). Logs: " + w + "/log/ocwarden.{out,err}.log\n"
	}
	want := preflightLog(t, station.srv.URL, home, "/opt/claude", true) +
		"[ocwarden install] joined the station as machine m-new; station key remembered in " + w + "/channel-server.pub\n" +
		"[ocwarden install] installed binary (0755): " + w + "/ocwarden\n" +
		"[ocwarden install] installed fixed identity anchor (0755): " + w + "/officraft\n" +
		"[ocwarden install] downloading ocagent from " + station.srv.URL + agentPath + " ...\n" +
		"[ocwarden install] installed ocagent (0755): " + w + "/ocagent\n" +
		"[ocwarden install] wrote tokfile (0600): " + w + "/exec-warden.tok\n" +
		service
	if rc != 0 || out.String() != want {
		t.Errorf("install: want rc 0 and\n%s\ngot rc %d and\n%s", want, rc, out.String())
	}
	if got := sys.files[w+"/exec-warden.tok"]; got != "tok-new" || sys.perms[w+"/exec-warden.tok"] != 0o600 {
		t.Errorf("tokfile holds %q (mode %o), want the credential the join answered, tok-new, mode 600", got, sys.perms[w+"/exec-warden.tok"])
	}
	if got := sys.files[w+"/ocagent"]; got != "OCAGENT-BYTES" {
		t.Errorf("installed ocagent holds %q, want the station's OCAGENT-BYTES", got)
	}
	mu.Lock()
	defer mu.Unlock()
	if want := []string{"GET " + agentPath + " Bearer tok-new via channel"}; !slices.Equal(seen, want) {
		t.Errorf("station served %q, want %q", seen, want)
	}
	if n := station.direct.Load(); n != 0 {
		t.Errorf("%d request(s) reached the station directly", n)
	}
}

func TestInstallWithoutAJoinCodeInstallsWithOcTokenAndFetchesOcagentDirectly(t *testing.T) {
	var mu sync.Mutex
	var seen []string
	station := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seen = append(seen, r.Method+" "+r.URL.RequestURI()+" "+r.Header.Get("Authorization"))
		mu.Unlock()
		_, _ = io.WriteString(w, "OCAGENT-BYTES")
	}))
	t.Cleanup(station.Close)
	home := t.TempDir()
	sys := joinedInstallHost(t, home)
	env := func(k string) string {
		return map[string]string{"HOME": home, "OC_BASE": station.URL, "OC_TOKEN": jwtWardenOne}[k]
	}
	var out strings.Builder
	rc := realMain([]string{"install", "--force", "--canonical"}, env, &out)

	w := home + "/.officraft/warden"
	agentPath := "/api/agent/binary?os=" + runtime.GOOS + "&arch=" + runtime.GOARCH
	service := "[ocwarden install] plist rendered + lint-clean: " + home + "/Library/LaunchAgents/com.officraft.ocwarden.plist\n" +
		"[ocwarden install] bootstrapped + kickstarted com.officraft.ocwarden (exact label; python warden untouched)\n" +
		"[ocwarden install] verifying com.officraft.ocwarden is alive AND STABLE...\n" +
		"[ocwarden install] SUCCESS: com.officraft.ocwarden is running and STABLE (pid=4242 held >=6s). Logs: " + w + "/log/ocwarden.{out,err}.log\n"
	if runtime.GOOS == "linux" {
		service = "[ocwarden install] unit rendered: " + home + "/.config/systemd/user/com.officraft.ocwarden.service\n" +
			"[ocwarden install] enabled + restarted com.officraft.ocwarden.service (exact unit)\n" +
			"[ocwarden install] verifying com.officraft.ocwarden is alive AND STABLE...\n" +
			"[ocwarden install] SUCCESS: com.officraft.ocwarden is running and STABLE (pid=4001 held >=6s). Logs: " + w + "/log/ocwarden.{out,err}.log\n"
	}
	want := preflightLog(t, station.URL, home, "/opt/claude", false) +
		"[ocwarden install] installed binary (0755): " + w + "/ocwarden\n" +
		"[ocwarden install] installed fixed identity anchor (0755): " + w + "/officraft\n" +
		"[ocwarden install] downloading ocagent from " + station.URL + agentPath + " ...\n" +
		"[ocwarden install] installed ocagent (0755): " + w + "/ocagent\n" +
		"[ocwarden install] wrote tokfile (0600): " + w + "/exec-warden.tok\n" +
		service
	if rc != 0 || out.String() != want {
		t.Errorf("install: want rc 0 and\n%s\ngot rc %d and\n%s", want, rc, out.String())
	}
	if got := sys.files[w+"/exec-warden.tok"]; got != jwtWardenOne || sys.perms[w+"/exec-warden.tok"] != 0o600 {
		t.Errorf("tokfile holds %q (mode %o), want OC_TOKEN, %s, mode 600", got, sys.perms[w+"/exec-warden.tok"], jwtWardenOne)
	}
	if got := sys.files[w+"/ocagent"]; got != "OCAGENT-BYTES" {
		t.Errorf("installed ocagent holds %q, want the station's OCAGENT-BYTES", got)
	}
	mu.Lock()
	defer mu.Unlock()
	if want := []string{"GET " + agentPath + " Bearer " + jwtWardenOne}; !slices.Equal(seen, want) {
		t.Errorf("station served %q, want %q", seen, want)
	}
}

func TestInstallThatCannotOpenTheChannelAfterJoiningSaysWhyAndThatTheMachineJoined(t *testing.T) {
	st := newFakeJoinStation(t, `{"token":"tok-new","machine_id":"m-new"}`)
	sys := joinInstallSeam(t, "/opt/claude")
	prev := loadJoinedChannelState
	loadJoinedChannelState = func(dir string) (*channelState, error) {
		return nil, errors.New("open " + dir + "/channel-client.key: input/output error")
	}
	t.Cleanup(func() { loadJoinedChannelState = prev })
	home := t.TempDir()
	env := func(k string) string { return map[string]string{"HOME": home}[k] }
	var out strings.Builder
	rc := realMain([]string{"install", "--force", "--canonical", "--base", "https://station.example", "--server-key", hex.EncodeToString(digestOf(st.spki)), "--join-code", "code-123"}, env, &out)

	if body := <-st.gotBody; body != `POST /api/machines/channel-join {"join_code":"code-123","label":"`+hostnameForTest(t)+`"}` {
		t.Errorf("station received %q", body)
	}
	want := preflightLog(t, "https://station.example", home, "/opt/claude", true) +
		"[ocwarden install] joined the station as machine m-new; station key remembered in " + home + "/.officraft/warden/channel-server.pub\n" +
		"[ocwarden install] FATAL: cannot open the encrypted channel after joining: open " + home + "/.officraft/warden/channel-client.key: input/output error\n" +
		"[ocwarden install] This machine HAS joined the station as machine m-new: its new key is registered there and the join code in this command is used up, so running this command again fails. " +
		"The install stopped at the error above, so the warden may not be running. " +
		"Fix the problem, then get a fresh install command from the console (Monitor › Machines, \"Install\" in this machine's menu, \"Reinstall\" while it is online) and run it; it replaces this key with a new one.\n"
	if rc != 1 || out.String() != want {
		t.Errorf("install: want rc 1 and\n%s\ngot rc %d and\n%s", want, rc, out.String())
	}
	if len(sys.files) != 0 {
		t.Errorf("the install wrote %v without a channel to fetch ocagent through", slices.Sorted(maps.Keys(sys.files)))
	}
}

func TestJoinedChannelTransportSaysWhyItCannotBuildTheDialer(t *testing.T) {
	_, err := joinedChannelTransport("ftp://station.example", t.TempDir())
	if err == nil || err.Error() != `station base "ftp://station.example": no http(s) scheme` {
		t.Errorf("err = %v, want the dialer's own reason", err)
	}
}

func TestInstallWithoutAJoinCodeChecksTheMachineBeforeTouchingIt(t *testing.T) {
	sys := joinInstallSeam(t, "")
	home := t.TempDir()
	env := func(k string) string {
		return map[string]string{"HOME": home, "OC_BASE": "https://station.example", "OC_TOKEN": jwtWardenOne}[k]
	}
	var out strings.Builder
	rc := realMain([]string{"install", "--force", "--canonical"}, env, &out)

	want := preflightLog(t, "https://station.example", home, "", false) +
		"[ocwarden install] FATAL: neither Claude Code nor Codex is installed on this machine — NOTHING was installed\n" +
		"[ocwarden install] FATAL: runtime_bin_unresolved: install one of them and run it once to sign in, then get a fresh install command from the control panel's \"Install machine\" dialog and run it (a station install via install.sh can simply be re-run):\n" +
		"[ocwarden install] FATAL:   Claude Code: curl -fsSL https://claude.ai/install.sh | bash   (then sign in: claude)\n" +
		"[ocwarden install] FATAL:   Codex:       curl -fsSL https://chatgpt.com/codex/install.sh | sh   (then sign in: codex)\n" +
		"[ocwarden install] FATAL:   already installed elsewhere? set OC_CLAUDE_BIN or OC_CODEX_BIN to its absolute path\n" +
		"[ocwarden install] FATAL: runtime_bin_unresolved: install Claude Code or Codex, or set OC_CLAUDE_BIN/OC_CODEX_BIN (re-run is safe — idempotent)\n"
	if rc != 1 || out.String() != want {
		t.Errorf("install: want rc 1 and\n%s\ngot rc %d and\n%s", want, rc, out.String())
	}
	if len(sys.calls) != 0 {
		t.Errorf("the refused install touched the host: %v", sys.calls)
	}
}

func TestReinstallingAMachineWhoseKeyWasRemovedClearsTheMarkAndTheWardenUsesTheChannelAgain(t *testing.T) {
	var mu sync.Mutex
	var seen []string
	station := newFakeStation(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		via := "direct"
		if r.TLS != nil && len(r.TLS.PeerCertificates) == 1 {
			via = "channel"
		}
		mu.Lock()
		seen = append(seen, r.Method+" "+r.URL.Path+" via "+via)
		mu.Unlock()
		_, _ = io.WriteString(w, "OCAGENT-BYTES")
	}))
	join := newFakeJoinStationWithKey(t, `{"token":"tok-new","machine_id":"m-1"}`, station.key)
	home := plainTempDir(t)
	w := wardenDirOf(home)
	writeOwnerOnly(t, filepath.Join(w, channelKeyFile+".revoked-20260101T000000Z"), "old key\n")
	writeOwnerOnly(t, filepath.Join(w, channelServerFile+".revoked-20260101T000000Z"), "old station key\n")
	sys := joinedInstallHost(t, home)
	mark := filepath.Join(w, channelRevokedFile)
	sys.files[mark] = "2026-01-01T00:00:00Z\n"
	env := func(k string) string { return map[string]string{"HOME": home}[k] }
	var out strings.Builder

	rc := realMain([]string{"install", "--force", "--canonical", "--base", station.srv.URL, "--server-key", hex.EncodeToString(digestOf(station.spki)), "--join-code", "code-123"}, env, &out)

	if rc != 0 {
		t.Fatalf("install rc = %d, output:\n%s", rc, out.String())
	}
	<-join.done
	if _, ok := sys.files[mark]; ok {
		t.Errorf("the reinstall left %s in place", channelRevokedFile)
	}
	if got, want := readTestFile(t, filepath.Join(w, channelServerFile)), base64.StdEncoding.EncodeToString(station.spki)+"\n"; got != want {
		t.Fatalf("remembered station key %q, want %q", got, want)
	}

	logs := &logLines{}
	ch := startWarden(t, station.srv.URL, home, logs)

	if ch == nil || ch.entry == nil || memberChannel != ch {
		t.Fatalf("setup = %+v, memberChannel = %+v; want the channel with a local entry members use", ch, memberChannel)
	}
	port := strings.TrimSpace(readTestFile(t, filepath.Join(w, channelPortFile)))
	if got, want := logs.get(), []string{"[ocwarden] channel: local entry http://127.0.0.1:" + port + "; new members connect through it"}; !slices.Equal(got, want) {
		t.Errorf("logs =\n%q\nwant\n%q", got, want)
	}
	mu.Lock()
	seen = nil
	mu.Unlock()
	if code, body, err := wardenGet(station.srv.URL + "/api/machines/heartbeat"); err != nil || code != http.StatusOK || body != "OCAGENT-BYTES" {
		t.Fatalf("warden request: %d %q %v, want the station's answer through the channel", code, body, err)
	}
	mu.Lock()
	defer mu.Unlock()
	if want := []string{"GET /api/machines/heartbeat via channel"}; !slices.Equal(seen, want) {
		t.Errorf("station served %q, want %q", seen, want)
	}
	if station.direct.Load() != 0 || station.joins.Load() != 0 {
		t.Errorf("direct %d, joins %d; want neither (the join code made the new key this machine's)", station.direct.Load(), station.joins.Load())
	}
}

func TestInstallRunFromAnotherStationsEnvironmentKeepsItsKeyWhereItsOwnWardenReadsIt(t *testing.T) {
	station := newFakeStation(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "OCAGENT-BYTES")
	}))
	join := newFakeJoinStationWithKey(t, `{"token":"tok-new","machine_id":"m-1"}`, station.key)
	home := plainTempDir(t)
	other := filepath.Join(home, ".officraft-other", "warden")
	otherFiles := map[string]string{
		"exec-warden.tok":  "other token\n",
		channelKeyFile:     "other key\n",
		channelServerFile:  "other station key\n",
		channelRevokedFile: "other mark\n",
	}
	for name, body := range otherFiles {
		writeOwnerOnly(t, filepath.Join(other, name), body)
	}
	sys := joinedInstallHost(t, home)
	env := func(k string) string {
		return map[string]string{"HOME": home, "OC_WARDEN_TOKFILE": filepath.Join(other, "exec-warden.tok")}[k]
	}
	var out strings.Builder
	rc := realMain([]string{"install", "--force", "--canonical", "--base", station.srv.URL, "--server-key", hex.EncodeToString(digestOf(station.spki)), "--join-code", "code-123"}, env, &out)
	if rc != 0 {
		t.Fatalf("install rc = %d, output:\n%s", rc, out.String())
	}
	<-join.done

	left, err := os.ReadDir(other)
	if err != nil || len(left) != len(otherFiles) {
		t.Errorf("the other station's folder holds %v (err %v), want only its own files", left, err)
	}
	for name, want := range otherFiles {
		if got := readTestFile(t, filepath.Join(other, name)); got != want {
			t.Errorf("the other station's %s holds %q, want %q", name, got, want)
		}
	}

	service := sys.files[home+"/Library/LaunchAgents/com.officraft.ocwarden.plist"]
	tokfileIn := regexp.MustCompile(`<key>OC_WARDEN_TOKFILE</key><string>([^<]+)</string>`)
	if runtime.GOOS == "linux" {
		service = sys.files[home+"/.config/systemd/user/com.officraft.ocwarden.service"]
		tokfileIn = regexp.MustCompile(`(?m)^Environment="?OC_WARDEN_TOKFILE=([^"\n]+)"?$`)
	}
	m := tokfileIn.FindStringSubmatch(service)
	if m == nil {
		t.Fatalf("the service definition names no OC_WARDEN_TOKFILE:\n%s", service)
	}
	wardenEnv := func(k string) string {
		return map[string]string{"HOME": home, "OC_WARDEN_TOKFILE": m[1]}[k]
	}
	logs := &logLines{}
	ch := startWardenWithEnv(t, station.srv.URL, wardenEnv, logs)
	if ch == nil || ch.entry == nil {
		t.Fatalf("the installed warden did not open the channel; logs:\n%q", logs.get())
	}
	if code, body, err := wardenGet(station.srv.URL + "/api/machines/heartbeat"); err != nil || code != http.StatusOK || body != "OCAGENT-BYTES" {
		t.Errorf("warden request: %d %q %v, want the station's answer", code, body, err)
	}
	if station.direct.Load() != 0 || station.joins.Load() != 0 {
		t.Errorf("direct %d, joins %d; want neither: the warden uses the key the install registered", station.direct.Load(), station.joins.Load())
	}
}

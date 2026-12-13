package main

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// fakeStation is the station half of the channel, written independently of
// server/ocserverd (separate module): join endpoint + /api/channel.
type fakeStation struct {
	srv        *httptest.Server
	key        *ecdsa.PrivateKey
	spki       []byte
	joinStatus int
	joinBody   map[string]string
	direct     atomic.Int32 // requests that reached anything but the channel entry
	inner      http.Handler
	ln         *testChanListener
	refuse     atomic.Bool  // reject every client key, as for one the Owner removed
	accepted   atomic.Int32 // channel WebSockets opened
}

func newFakeStation(t *testing.T, inner http.Handler) *fakeStation {
	t.Helper()
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	spki, _ := x509.MarshalPKIXPublicKey(&k.PublicKey)
	cert, err := selfSignedCert(k)
	if err != nil {
		t.Fatal(err)
	}
	fs := &fakeStation{key: k, spki: spki, joinStatus: http.StatusOK, inner: inner, ln: &testChanListener{ch: make(chan net.Conn), done: make(chan struct{})}}
	conf := &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{cert},
		ClientAuth: tls.RequireAnyClientCert, NextProtos: []string{"http/1.1"}}
	conf.VerifyPeerCertificate = func([][]byte, [][]*x509.Certificate) error {
		if fs.refuse.Load() {
			return errors.New("client key ck-1 is revoked")
		}
		return nil
	}
	innerSrv := &http.Server{Handler: inner}
	go func() { _ = innerSrv.Serve(fs.ln) }()
	t.Cleanup(func() { innerSrv.Close() })
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+channelPath, func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		fs.accepted.Add(1)
		fs.ln.Push(tls.Server(testPipedConn(websocket.NetConn(context.Background(), c, websocket.MessageBinary)), conf))
	})
	mux.HandleFunc("POST "+channelKeyPath, func(w http.ResponseWriter, r *http.Request) {
		fs.direct.Add(1)
		_ = json.NewDecoder(r.Body).Decode(&fs.joinBody)
		if fs.joinStatus != http.StatusOK {
			http.Error(w, `{"detail":"refused"}`, fs.joinStatus)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{
			"key_id": "ck-1", "machine_id": "m-1", "status": "active",
			"server_public_key": base64.StdEncoding.EncodeToString(spki),
		})
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		fs.direct.Add(1)
		http.Error(w, "direct path used", http.StatusTeapot)
	})
	fs.srv = httptest.NewServer(mux)
	t.Cleanup(fs.srv.Close)
	return fs
}

// Close must make Accept return: http.Server.Close waits for Serve to exit.
type testChanListener struct {
	ch   chan net.Conn
	done chan struct{}
	once sync.Once
}

func (l *testChanListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.ch:
		return c, nil
	case <-l.done:
		return nil, net.ErrClosed
	}
}
func (l *testChanListener) Close() error { l.once.Do(func() { close(l.done) }); return nil }
func (l *testChanListener) Push(c net.Conn) {
	select {
	case l.ch <- c:
	case <-l.done:
		c.Close()
	}
}
func (l *testChanListener) Addr() net.Addr { return &net.TCPAddr{} }

func testPipedConn(ws net.Conn) net.Conn {
	a, b := net.Pipe()
	go func() { _, _ = io.Copy(b, ws); b.Close() }()
	go func() { _, _ = io.Copy(ws, b); ws.Close() }()
	return a
}

func TestJoinSendsThisMachinesKeyAndRemembersTheStationKey(t *testing.T) {
	station := newFakeStation(t, http.NotFoundHandler())
	dir := t.TempDir()
	st, err := loadChannelState(dir)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(filepath.Join(dir, channelKeyFile))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("private key file: %v mode %v, want 0600", err, info.Mode().Perm())
	}
	outcome, err := st.join(directHTTPClient, station.srv.URL, "machine-cred", "box")
	if outcome != joinOK || err != nil {
		t.Fatalf("join: outcome %d err %v", outcome, err)
	}
	if station.joinBody["public_key"] != base64.StdEncoding.EncodeToString(st.spki) || station.joinBody["label"] != "box" {
		t.Errorf("join body = %v", station.joinBody)
	}
	again, err := loadChannelState(dir)
	if err != nil {
		t.Fatal(err)
	}
	if string(again.serverKey) != string(station.spki) {
		t.Errorf("station key not remembered across restarts")
	}
	if string(again.spki) != string(st.spki) {
		t.Errorf("machine key changed across restarts")
	}
	if info, _ := os.Stat(filepath.Join(dir, channelServerFile)); info.Mode().Perm() != 0o600 {
		t.Errorf("station key file mode %v, want 0600", info.Mode().Perm())
	}
}

func TestJoinOutcomesForAnOldStationAndAConflict(t *testing.T) {
	station := newFakeStation(t, http.NotFoundHandler())
	for _, tc := range []struct {
		status int
		want   joinOutcome
	}{{http.StatusNotFound, joinUnsupported}, {http.StatusConflict, joinConflict}, {http.StatusInternalServerError, joinFailed}} {
		station.joinStatus = tc.status
		dir := t.TempDir()
		st, _ := loadChannelState(dir)
		outcome, _ := st.join(directHTTPClient, station.srv.URL, "machine-cred", "box")
		if outcome != tc.want {
			t.Errorf("HTTP %d: outcome %d, want %d", tc.status, outcome, tc.want)
		}
		if _, err := os.Stat(filepath.Join(dir, channelServerFile)); err == nil {
			t.Errorf("HTTP %d: a station key was remembered from a refused join", tc.status)
		}
	}
}

func joinedEntry(t *testing.T, station *fakeStation, pin []byte) *localEntry {
	t.Helper()
	return joinedEntryAt(t, station, pin, t.TempDir(), t.TempDir())
}

func joinedEntryAt(t *testing.T, station *fakeStation, pin []byte, dir, agentHome string) *localEntry {
	t.Helper()
	st, err := loadChannelState(dir)
	if err != nil {
		t.Fatal(err)
	}
	st.serverKey = pin
	d, err := newChannelDialer(station.srv.URL, st, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	e, err := newLocalEntry(dir, station.srv.URL, agentHome, d, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(e.close)
	return e
}

func entryRequest(t *testing.T, e *localEntry, host string, mutate func(*http.Request)) *http.Response {
	t.Helper()
	req, _ := http.NewRequest("GET", e.base()+"/api/version", nil)
	req.Host = host
	req.Header.Set("Authorization", "Bearer member-cred")
	req.Header.Set(localSecretHeader, e.secret)
	if mutate != nil {
		mutate(req)
	}
	resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func TestLocalEntryForwardsThroughTheChannelAndGuardsItsDoor(t *testing.T) {
	var mu sync.Mutex
	var seen *http.Request
	station := newFakeStation(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seen = r.Clone(context.Background())
		mu.Unlock()
		w.Write([]byte("inside"))
	}))
	e := joinedEntry(t, station, station.spki)
	port := strconv.Itoa(e.port)

	resp := entryRequest(t, e, "127.0.0.1:"+port, nil)
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || string(body) != "inside" {
		t.Fatalf("through the entry: %d %q", resp.StatusCode, body)
	}
	mu.Lock()
	if seen.Header.Get("Authorization") != "Bearer member-cred" {
		t.Errorf("member credential not forwarded: %q", seen.Header.Get("Authorization"))
	}
	if seen.Header.Get(localSecretHeader) != "" {
		t.Errorf("the local secret leaked to the station")
	}
	if seen.TLS == nil || len(seen.TLS.PeerCertificates) == 0 {
		t.Errorf("request did not arrive inside mutual TLS")
	}
	mu.Unlock()
	if station.direct.Load() != 0 {
		t.Errorf("%d request(s) took the direct path", station.direct.Load())
	}

	if resp := entryRequest(t, e, "localhost:"+port, nil); resp.StatusCode != http.StatusOK {
		t.Errorf("localhost Host: want 200, got %d", resp.StatusCode)
	}
	for name, tc := range map[string]struct {
		host   string
		mutate func(*http.Request)
		want   int
	}{
		"rebinding host": {"evil.example:" + port, nil, http.StatusMisdirectedRequest},
		"web origin":     {"127.0.0.1:" + port, func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") }, http.StatusForbidden},
		"no secret":      {"127.0.0.1:" + port, func(r *http.Request) { r.Header.Del(localSecretHeader) }, http.StatusForbidden},
		"wrong secret":   {"127.0.0.1:" + port, func(r *http.Request) { r.Header.Set(localSecretHeader, "nope") }, http.StatusForbidden},
	} {
		resp := entryRequest(t, e, tc.host, tc.mutate)
		resp.Body.Close()
		if resp.StatusCode != tc.want {
			t.Errorf("%s: want %d, got %d", name, tc.want, resp.StatusCode)
		}
	}
}

func TestLocalEntryStreamsEventsFrameByFrame(t *testing.T) {
	release := make(chan struct{})
	station := newFakeStation(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Write([]byte(": connected\n\n"))
		w.(http.Flusher).Flush()
		<-release
	}))
	defer close(release)
	e := joinedEntry(t, station, station.spki)
	resp := entryRequest(t, e, "127.0.0.1:"+strconv.Itoa(e.port), nil)
	defer resp.Body.Close()
	done := make(chan string, 1)
	go func() {
		line, _ := bufio.NewReader(resp.Body).ReadString('\n')
		done <- line
	}()
	select {
	case line := <-done:
		if line != ": connected\n" {
			t.Fatalf("first line %q", line)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the first event did not arrive while the stream was still open")
	}
}

func TestEntryRefusesAStationWhoseKeyDiffersAndNeverFallsBackToDirect(t *testing.T) {
	station := newFakeStation(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("an impostor station must not receive the request")
	}))
	other, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	otherSPKI, _ := x509.MarshalPKIXPublicKey(&other.PublicKey)
	e := joinedEntry(t, station, otherSPKI)
	resp := entryRequest(t, e, "127.0.0.1:"+strconv.Itoa(e.port), nil)
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadGateway || !strings.Contains(string(body), "server identity mismatch") {
		t.Fatalf("want 502 naming the identity mismatch, got %d %q", resp.StatusCode, body)
	}
	if station.direct.Load() != 0 {
		t.Fatalf("%d request(s) fell back to the direct path", station.direct.Load())
	}
}

func TestNewMembersArePointedAtTheLocalEntry(t *testing.T) {
	station := newFakeStation(t, http.NotFoundHandler())
	e := joinedEntry(t, station, station.spki)
	cfg := Config{Base: station.srv.URL, Token: "w", ID: "m-1"}
	if memberBase(cfg) != station.srv.URL || memberLocalSecret() != "" {
		t.Fatal("an unjoined warden must leave members on the direct base")
	}
	memberChannel = &channelSetup{entry: e, secretFile: "/tmp/oc-secret-file"}
	defer func() { memberChannel = nil }()

	if memberBase(cfg) != e.base() {
		t.Errorf("member base = %q, want the local entry %q", memberBase(cfg), e.base())
	}
	mcp := buildMCPConfig(memberBase(cfg), "member-cred")
	var parsed struct {
		MCPServers map[string]struct {
			URL     string            `json:"url"`
			Headers map[string]string `json:"headers"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal([]byte(mcp), &parsed); err != nil {
		t.Fatalf("MCP config is not JSON: %v\n%s", err, mcp)
	}
	oc := parsed.MCPServers["officraft"]
	if oc.URL != e.base()+"/api/mcp" || oc.Headers[localSecretHeader] != e.secret || oc.Headers["Authorization"] != "Bearer member-cred" {
		t.Errorf("MCP config = %+v", oc)
	}
	exp := localSecretExport(e.base())
	if len(exp) != 1 || exp[0] != `OC_LOCAL_SECRET="$(/bin/cat /tmp/oc-secret-file)"` {
		t.Errorf("launch export = %v", exp)
	}
	if got := localSecretExport(station.srv.URL); got != nil {
		t.Errorf("a member on the direct base must not get the secret, got %v", got)
	}
}

func TestLocalEntryRefusesChannelIdentityRoutesToMembers(t *testing.T) {
	var forwarded atomic.Int32
	station := newFakeStation(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		forwarded.Add(1)
		w.Write([]byte(`{"token":"x"}`))
	}))
	e := joinedEntry(t, station, station.spki)
	host := "127.0.0.1:" + strconv.Itoa(e.port)
	for _, p := range []string{
		channelMachineCredentialPath,
		channelMemberCredentialPath,
		"/api/channel/anything-new",
		"/api/machines/channel-key",
		"/api/x/../channel/machine-credential",
		"//api/channel/member-credential",
	} {
		resp := entryRequest(t, e, host, func(r *http.Request) {
			r.Method = "POST"
			r.URL.Path = p
		})
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Errorf("POST %s through the entry: want 403, got %d", p, resp.StatusCode)
		}
	}
	if n := forwarded.Load(); n != 0 {
		t.Errorf("%d refused request(s) still reached the station", n)
	}
	if resp := entryRequest(t, e, host, nil); resp.StatusCode != http.StatusOK {
		t.Errorf("an ordinary member request must still pass: got %d", resp.StatusCode)
	}
}

func TestARemovedKeyIsSetAsideOnceAndNotPresentedAgain(t *testing.T) {
	station := newFakeStation(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "ok")
	}))
	dir := t.TempDir()
	var mu sync.Mutex
	var logs []string
	logf := func(f string, a ...any) { mu.Lock(); logs = append(logs, fmt.Sprintf(f, a...)); mu.Unlock() }
	st, err := loadChannelState(dir)
	if err != nil {
		t.Fatal(err)
	}
	st.serverKey = station.spki
	if err := os.WriteFile(filepath.Join(dir, channelServerFile), []byte("x\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	d, err := newChannelDialer(station.srv.URL, st, logf)
	if err != nil {
		t.Fatal(err)
	}
	tr := &http.Transport{}
	d.route(tr)
	client := &http.Client{Transport: tr, Timeout: 10 * time.Second}

	station.refuse.Store(true)
	if _, err := client.Get(station.srv.URL + "/api/version"); err == nil {
		t.Fatal("a refused key still got an answer")
	}
	if !d.isRevoked() {
		t.Fatal("the refusal was not recognised as a removed key")
	}
	for _, name := range []string{channelKeyFile, channelServerFile} {
		if _, err := os.Stat(filepath.Join(dir, name)); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s is still in place: %v", name, err)
		}
		if m, _ := filepath.Glob(filepath.Join(dir, name+".revoked-*")); len(m) != 1 {
			t.Errorf("%s was not moved aside with a .revoked-<timestamp> suffix: %v", name, m)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, channelRevokedFile)); err != nil {
		t.Errorf("no removed-key mark: %v", err)
	}

	before := station.accepted.Load()
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, err := d.dial(ctx); !errors.Is(err, errChannelKeyRemoved) {
		t.Errorf("dial after removal = %v, want errChannelKeyRemoved", err)
	}
	if station.accepted.Load() != before {
		t.Errorf("the removed key was presented again")
	}
	mu.Lock()
	defer mu.Unlock()
	n := 0
	for _, l := range logs {
		if strings.Contains(l, "the Owner removed it") {
			n++
			if !strings.Contains(l, "get a new install command in the console") {
				t.Errorf("the log line does not say how to rejoin: %q", l)
			}
		}
	}
	if n != 1 {
		t.Errorf("want exactly one removal line, got %d: %v", n, logs)
	}
}

func TestARestartedWardenDoesNotMintANewKeyAfterRemoval(t *testing.T) {
	station := newFakeStation(t, http.NotFoundHandler())
	home := t.TempDir()
	env := func(k string) string {
		if k == "HOME" {
			return home
		}
		return ""
	}
	dir := channelDirFor(env)
	if dir == "" {
		t.Skip("no tokfile path for this env")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, channelRevokedFile), []byte("x\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	var logs []string
	got := setupChannel(Config{Base: station.srv.URL, Token: "old-cred"}, env, func(f string, a ...any) {
		logs = append(logs, fmt.Sprintf(f, a...))
	})
	if got != nil {
		t.Fatal("a warden whose key was removed joined again without a reinstall")
	}
	if _, err := os.Stat(filepath.Join(dir, channelKeyFile)); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("a new key was minted under the old credential: %v", err)
	}
	if station.direct.Load() != 0 {
		t.Errorf("the join endpoint was called")
	}
	if len(logs) != 1 || !strings.Contains(logs[0], "reinstall the warden") {
		t.Errorf("logs = %v", logs)
	}
}

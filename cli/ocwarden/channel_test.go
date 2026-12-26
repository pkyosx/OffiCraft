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
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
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
	refuse     atomic.Bool  // reject every client key, as for one the station no longer accepts
	accepted   atomic.Int32 // channel WebSockets opened
	joins      atomic.Int32 // join requests (they go direct by design)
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
		fs.joins.Add(1)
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

func joinedEntry(t *testing.T, station *fakeStation) *localEntry {
	t.Helper()
	return joinedEntryAt(t, station, station, t.TempDir(), t.TempDir())
}

// joinedEntryAt joins joinTo through its join route, then opens the local
// entry towards serve: a serve other than joinTo presents a key this machine
// does not remember.
func joinedEntryAt(t *testing.T, joinTo, serve *fakeStation, dir, agentHome string) *localEntry {
	t.Helper()
	st, err := loadChannelState(dir)
	if err != nil {
		t.Fatal(err)
	}
	if outcome, err := st.join(directHTTPClient, joinTo.srv.URL, "machine-cred", "box"); outcome != joinOK {
		t.Fatalf("join: outcome %d err %v", outcome, err)
	}
	d, err := newChannelDialer(serve.srv.URL, st, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	e, err := newLocalEntry(dir, serve.srv.URL, agentHome, d, t.Logf)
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
	e := joinedEntry(t, station)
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

	for name, tc := range map[string]struct {
		host     string
		mutate   func(*http.Request)
		want     int
		wantBody string
	}{
		"localhost host": {"localhost:" + port, nil, http.StatusOK, "inside"},
		"rebinding host": {"evil.example:" + port, nil, http.StatusMisdirectedRequest, "ocwarden local entry: wrong Host\n"},
		"web origin": {"127.0.0.1:" + port, func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") },
			http.StatusForbidden, "ocwarden local entry: web pages may not use this entry\n"},
		"no secret": {"127.0.0.1:" + port, func(r *http.Request) { r.Header.Del(localSecretHeader) },
			http.StatusForbidden, "ocwarden local entry: missing or wrong X-OC-Local-Secret\n"},
		"wrong secret": {"127.0.0.1:" + port, func(r *http.Request) { r.Header.Set(localSecretHeader, "nope") },
			http.StatusForbidden, "ocwarden local entry: missing or wrong X-OC-Local-Secret\n"},
	} {
		resp := entryRequest(t, e, tc.host, tc.mutate)
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != tc.want || string(b) != tc.wantBody {
			t.Errorf("%s: want %d %q, got %d %q", name, tc.want, tc.wantBody, resp.StatusCode, b)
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
	e := joinedEntry(t, station)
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
	joined := newFakeStation(t, http.NotFoundHandler())
	impostor := newFakeStation(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("an impostor station must not receive the request")
	}))
	e := joinedEntryAt(t, joined, impostor, t.TempDir(), t.TempDir())
	resp := entryRequest(t, e, "127.0.0.1:"+strconv.Itoa(e.port), nil)
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	want := "ocwarden local entry: request NOT sent (encrypted channel unavailable, no direct fallback): " +
		"server identity mismatch: the station presented a key different from the one this machine remembers; " +
		"refusing to talk to it. If the station key was deliberately replaced, reinstall this machine with a fresh install command\n"
	if resp.StatusCode != http.StatusBadGateway || string(body) != want {
		t.Fatalf("want 502 %q, got %d %q", want, resp.StatusCode, body)
	}
	if impostor.direct.Load() != 0 {
		t.Fatalf("%d request(s) fell back to the direct path", impostor.direct.Load())
	}
}

func TestLocalEntryRefusesChannelIdentityRoutesToMembers(t *testing.T) {
	var forwarded atomic.Int32
	station := newFakeStation(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		forwarded.Add(1)
		w.Write([]byte(`{"token":"x"}`))
	}))
	e := joinedEntry(t, station)
	host := "127.0.0.1:" + strconv.Itoa(e.port)
	for _, tc := range []struct{ path, cleaned string }{
		{channelMachineCredentialPath, channelMachineCredentialPath},
		{channelMemberCredentialPath, channelMemberCredentialPath},
		{"/api/channel/anything-new", "/api/channel/anything-new"},
		{"/api/machines/channel-key", "/api/machines/channel-key"},
		{"/api/x/../channel/machine-credential", "/api/x/../channel/machine-credential"},
		{"//api/channel/member-credential", "//api/channel/member-credential"},
	} {
		resp := entryRequest(t, e, host, func(r *http.Request) {
			r.Method = "POST"
			r.URL.Path = tc.path
		})
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		want := "ocwarden local entry: " + tc.cleaned + " is not available to members (it hands out this machine's channel identity)\n"
		if resp.StatusCode != http.StatusForbidden || string(b) != want {
			t.Errorf("POST %s through the entry: want 403 %q, got %d %q", tc.path, want, resp.StatusCode, b)
		}
	}
	if n := forwarded.Load(); n != 0 {
		t.Errorf("%d refused request(s) still reached the station", n)
	}
	if resp := entryRequest(t, e, host, nil); resp.StatusCode != http.StatusOK {
		t.Errorf("an ordinary member request must still pass: got %d", resp.StatusCode)
	}
}

// The transports a newly started warden process has: setupChannel rewires the
// live ones in place, so each simulated start begins from copies of these.
var (
	pristineDefaultTransport    = http.DefaultTransport.(*http.Transport).Clone()
	pristineSelfUpdateTransport = selfUpdateTransport.Clone()
)

// testWardenToken is a machine credential whose sub is m-1.
const testWardenToken = "x.eyJzdWIiOiJtLTEifQ.y"

// testLocalSecret is a well-formed local entry secret a test writes itself.
var testLocalSecret = strings.Repeat("ab", 32)

func homeEnv(home string) func(string) string {
	return func(k string) string {
		if k == "HOME" {
			return home
		}
		return ""
	}
}

// plainTempDir has no spaces or quotes, so launch lines quote nothing in it.
func plainTempDir(t *testing.T) string {
	t.Helper()
	d, err := os.MkdirTemp("", "ocw-channel-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(d) })
	d, err = filepath.EvalSymlinks(d)
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func wardenDirOf(home string) string { return filepath.Join(home, ".officraft", "warden") }

type logLines struct {
	mu    sync.Mutex
	lines []string
}

func (l *logLines) logf(f string, a ...any) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.lines = append(l.lines, fmt.Sprintf(f, a...))
}

func (l *logLines) get() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.lines...)
}

// useFreshTransports gives the test the transports a newly started warden has,
// and puts the test binary's own back afterwards.
func useFreshTransports(t *testing.T) {
	t.Helper()
	def, sut, rc, dc := http.DefaultTransport, selfUpdateTransport, selfUpdateRequestClient, selfUpdateDownloadClient
	sse, wrap, mc := sseTransportRoute, wardenRoundTripWrap, memberChannel
	t.Cleanup(func() {
		http.DefaultTransport, selfUpdateTransport, selfUpdateRequestClient, selfUpdateDownloadClient = def, sut, rc, dc
		sseTransportRoute, wardenRoundTripWrap, memberChannel = sse, wrap, mc
	})
	http.DefaultTransport = pristineDefaultTransport.Clone()
	selfUpdateTransport = pristineSelfUpdateTransport.Clone()
	selfUpdateRequestClient = &http.Client{Timeout: selfUpdateRequestBudget, Transport: selfUpdateTransport}
	selfUpdateDownloadClient = &http.Client{Transport: selfUpdateTransport}
	sseTransportRoute, wardenRoundTripWrap, memberChannel = nil, nil, nil
}

// startWarden runs setupChannel the way a freshly started warden does.
func startWarden(t *testing.T, base, home string, logs *logLines) *channelSetup {
	t.Helper()
	return startWardenWithEnv(t, base, homeEnv(home), logs)
}

func startWardenWithEnv(t *testing.T, base string, env func(string) string, logs *logLines) *channelSetup {
	t.Helper()
	useFreshTransports(t)
	ch := setupChannel(Config{Base: base, Token: testWardenToken, ID: "m-1"}, env, logs.logf)
	if ch != nil && ch.entry != nil {
		t.Cleanup(ch.entry.close)
	}
	return ch
}

// joinedHome is a machine that has joined station and whose warden then
// stopped; it holds testLocalSecret.
func joinedHome(t *testing.T, station *fakeStation) string {
	t.Helper()
	home := plainTempDir(t)
	writeOwnerOnly(t, filepath.Join(wardenDirOf(home), channelSecretFile), testLocalSecret+"\n")
	ch := startWarden(t, station.srv.URL, home, &logLines{})
	if ch == nil || ch.entry == nil {
		t.Fatal("the machine did not join")
	}
	ch.entry.close()
	// Forget the port: an outgoing connection can take it before the restart,
	// which then logs an extra "remembered port is taken" line.
	if err := os.Remove(filepath.Join(wardenDirOf(home), channelPortFile)); err != nil {
		t.Fatal(err)
	}
	return home
}

func writeOwnerOnly(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func readTestFile(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func wardenGet(url string) (int, string, error) {
	resp, err := (&http.Client{Timeout: 10 * time.Second}).Get(url)
	if err != nil {
		return 0, "", err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b), nil
}

// pathRecorder is a station's inner handler that notes each request it gets
// and whether it arrived inside the channel's mutual TLS.
type pathRecorder struct {
	mu   sync.Mutex
	seen []string
}

func (p *pathRecorder) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	via := "direct"
	if r.TLS != nil && len(r.TLS.PeerCertificates) == 1 {
		via = "channel"
	}
	p.mu.Lock()
	p.seen = append(p.seen, r.Method+" "+r.URL.Path+" "+via)
	p.mu.Unlock()
	_, _ = io.WriteString(w, "ok")
}

func (p *pathRecorder) get() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]string(nil), p.seen...)
}

func TestSetupChannel(t *testing.T) {
	t.Run("an upgraded machine joins and sends all of the warden's own traffic through the channel", func(t *testing.T) {
		rec := &pathRecorder{}
		station := newFakeStation(t, rec)
		home := plainTempDir(t)
		dir := wardenDirOf(home)
		logs := &logLines{}

		ch := startWarden(t, station.srv.URL, home, logs)

		if ch == nil || ch.entry == nil || memberChannel != ch {
			t.Fatalf("setup = %+v, memberChannel = %+v; want a channel with a local entry members use", ch, memberChannel)
		}
		port := strings.TrimSpace(readTestFile(t, filepath.Join(dir, channelPortFile)))
		wantLogs := []string{
			"[ocwarden] channel: joined; station key remembered in " + dir + "/channel-server.pub",
			"[ocwarden] channel: local entry http://127.0.0.1:" + port + "; new members connect through it",
		}
		if got := logs.get(); !slices.Equal(got, wantLogs) {
			t.Errorf("logs =\n%q\nwant\n%q", got, wantLogs)
		}
		if got := ch.entry.ln.Addr().String(); got != "127.0.0.1:"+port {
			t.Errorf("the local entry listens on %s, want 127.0.0.1:%s only", got, port)
		}
		if got, want := readTestFile(t, filepath.Join(dir, channelServerFile)), base64.StdEncoding.EncodeToString(station.spki)+"\n"; got != want {
			t.Errorf("remembered station key %q, want %q", got, want)
		}
		for _, name := range []string{channelKeyFile, channelServerFile, channelSecretFile, channelPortFile} {
			if info, err := os.Stat(filepath.Join(dir, name)); err != nil || info.Mode().Perm() != 0o600 {
				t.Errorf("%s: %v, want mode 0600", name, err)
			}
		}

		for _, c := range []struct {
			path   string
			client *http.Client
		}{
			{"/api/machines/heartbeat", &http.Client{Timeout: 10 * time.Second}},
			{"/api/version", selfUpdateRequestClient},
			{"/api/warden/binary", selfUpdateDownloadClient},
			{"/api/events", newSSEClient()},
		} {
			resp, err := c.client.Get(station.srv.URL + c.path)
			if err != nil {
				t.Fatalf("GET %s: %v", c.path, err)
			}
			resp.Body.Close()
		}
		want := []string{
			"GET /api/machines/heartbeat channel",
			"GET /api/version channel",
			"GET /api/warden/binary channel",
			"GET /api/events channel",
		}
		if got := rec.get(); !slices.Equal(got, want) {
			t.Errorf("the station saw %q, want %q", got, want)
		}
		if n := station.direct.Load(); n != 0 {
			t.Errorf("%d warden request(s) went to the station directly", n)
		}
		if n := station.joins.Load(); n != 1 {
			t.Errorf("join requests = %d, want 1", n)
		}
	})

	t.Run("a refused warden credential is replaced through the channel and saved", func(t *testing.T) {
		const fresh = "x.eyJzdWIiOiJtLTEiLCJpYXQiOjJ9.z"
		rec := &pathRecorder{}
		station := newFakeStation(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch {
			case r.URL.Path == channelMachineCredentialPath && r.Header.Get("Authorization") == "":
				_, _ = io.WriteString(w, `{"token":"`+fresh+`","expires_in":2592000,"machine_id":"m-1"}`)
				rec.ServeHTTP(httptest.NewRecorder(), r)
			case r.Header.Get("Authorization") == "Bearer "+fresh:
				rec.ServeHTTP(w, r)
			default:
				http.Error(w, `{"error":{"message":"invalid token"}}`, http.StatusUnauthorized)
			}
		}))
		home := plainTempDir(t)
		if ch := startWarden(t, station.srv.URL, home, &logLines{}); ch == nil {
			t.Fatal("the machine did not join")
		}

		req, _ := http.NewRequest("GET", station.srv.URL+"/api/machines/heartbeat", nil)
		req.Header.Set("Authorization", "Bearer "+testWardenToken)
		resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK || string(body) != "ok" {
			t.Fatalf("heartbeat with the refused credential: %d %q, want 200 ok after the swap", resp.StatusCode, body)
		}
		want := []string{"POST " + channelMachineCredentialPath + " channel", "GET /api/machines/heartbeat channel"}
		if got := rec.get(); !slices.Equal(got, want) {
			t.Errorf("the station saw %q, want %q", got, want)
		}
		tok := filepath.Join(wardenDirOf(home), "exec-warden.tok")
		if info, err := os.Stat(tok); err != nil || info.Mode().Perm() != 0o600 || readTestFile(t, tok) != fresh {
			t.Errorf("token file: %v, want %q with mode 0600", err, fresh)
		}
		if station.direct.Load() != 0 {
			t.Errorf("%d request(s) went to the station directly", station.direct.Load())
		}
	})

	t.Run("a key left by a join that never completed is not a join record", func(t *testing.T) {
		station := newFakeStation(t, http.NotFoundHandler())
		home := plainTempDir(t)
		dir := wardenDirOf(home)
		writeOwnerOnly(t, filepath.Join(dir, channelKeyFile), "not a key\n")
		logs := &logLines{}

		if ch := startWarden(t, station.srv.URL, home, logs); ch != nil {
			t.Fatalf("setup = %+v, want the direct connection", ch)
		}
		want := []string{"[ocwarden] channel: cannot load this machine's key: " + dir + "/channel-client.key: not PEM; staying on the direct connection"}
		if got := logs.get(); !slices.Equal(got, want) {
			t.Errorf("logs = %q, want %q", got, want)
		}
		if station.joins.Load() != 0 || station.accepted.Load() != 0 {
			t.Errorf("joins %d, channel connections %d; want none", station.joins.Load(), station.accepted.Load())
		}
	})

	t.Run("a joined machine whose channel files cannot be read does not fall back to the direct connection", func(t *testing.T) {
		for _, tc := range []struct {
			name   string
			breakF func(t *testing.T, dir string)
			cause  func(dir string) string
		}{
			{"garbled station key",
				func(t *testing.T, dir string) {
					writeOwnerOnly(t, filepath.Join(dir, channelServerFile), "%%% not base64\n")
				},
				func(string) string { return "channel-server.pub: illegal base64 data at input byte 0" }},
			{"machine key gone",
				func(t *testing.T, dir string) {
					if err := os.Remove(filepath.Join(dir, channelKeyFile)); err != nil {
						t.Fatal(err)
					}
				},
				func(dir string) string {
					return dir + "/channel-client.key is missing although channel-server.pub is present"
				}},
			{"unreadable station key",
				func(t *testing.T, dir string) {
					if os.Geteuid() == 0 {
						t.Skip("root reads a mode-000 file")
					}
					if err := os.Chmod(filepath.Join(dir, channelServerFile), 0); err != nil {
						t.Fatal(err)
					}
				},
				func(dir string) string { return "open " + dir + "/channel-server.pub: permission denied" }},
			{"warden folder cannot be entered",
				func(t *testing.T, dir string) {
					if os.Geteuid() == 0 {
						t.Skip("root enters a mode-600 folder")
					}
					if err := os.Chmod(dir, 0o600); err != nil {
						t.Fatal(err)
					}
					t.Cleanup(func() { os.Chmod(dir, 0o700) })
				},
				func(dir string) string { return "open " + dir + "/channel-client.key: permission denied" }},
		} {
			t.Run(tc.name, func(t *testing.T) {
				station := newFakeStation(t, http.NotFoundHandler())
				home := joinedHome(t, station)
				dir := wardenDirOf(home)
				tc.breakF(t, dir)
				joins, accepted := station.joins.Load(), station.accepted.Load()
				logs := &logLines{}

				ch := startWarden(t, station.srv.URL, home, logs)

				down := "this machine joined the encrypted channel but cannot read its channel files (" + tc.cause(dir) + "); " +
					"not connecting to the station. Restore the file, or run a new install command from the console " +
					"(Monitor › Machines, Install in this machine's menu, Reinstall while it is online) on this machine, then restart the warden"
				wantLogs := []string{"[ocwarden] channel: " + down}
				if tc.name == "warden folder cannot be entered" {
					if ch == nil || ch.entry != nil || memberChannel != ch {
						t.Fatalf("setup = %+v, memberChannel = %+v; want station traffic held in the channel and no local entry", ch, memberChannel)
					}
					wantLogs = append(wantLogs, "[ocwarden] channel: local entry failed: open "+dir+"/channel-local.secret: permission denied; members started now cannot connect")
					if got := memberBase(Config{Base: station.srv.URL}); got != "http://127.0.0.1:0" {
						t.Errorf("members are pointed at %q, want http://127.0.0.1:0", got)
					}
				} else {
					if ch == nil || ch.entry == nil || memberChannel != ch {
						t.Fatalf("setup = %+v, memberChannel = %+v; want station traffic held in the channel and a local entry for members", ch, memberChannel)
					}
					port := strings.TrimSpace(readTestFile(t, filepath.Join(dir, channelPortFile)))
					wantLogs = append(wantLogs, "[ocwarden] channel: local entry http://127.0.0.1:"+port+
						"; members started now connect to it, and it sends nothing to the station while this warden is offline")
					resp := entryRequest(t, ch.entry, "127.0.0.1:"+port, nil)
					body, _ := io.ReadAll(resp.Body)
					resp.Body.Close()
					want := "ocwarden local entry: request NOT sent (encrypted channel unavailable, no direct fallback): " + down + "\n"
					if resp.StatusCode != http.StatusBadGateway || string(body) != want {
						t.Errorf("member request: want 502 %q, got %d %q", want, resp.StatusCode, body)
					}
				}
				if got := logs.get(); !slices.Equal(got, wantLogs) {
					t.Errorf("logs =\n%q\nwant\n%q", got, wantLogs)
				}
				url := station.srv.URL + "/api/machines/heartbeat"
				if _, _, err := wardenGet(url); err == nil || err.Error() != `Get "`+url+`": `+down {
					t.Errorf("warden request error = %v, want %q", err, down)
				}
				if station.direct.Load() != 0 || station.joins.Load() != joins || station.accepted.Load() != accepted {
					t.Errorf("direct %d, joins %d→%d, channel connections %d→%d; want the station left alone",
						station.direct.Load(), joins, station.joins.Load(), accepted, station.accepted.Load())
				}
				if err := os.Chmod(dir, 0o700); err != nil {
					t.Fatal(err)
				}
				if _, err := os.Stat(filepath.Join(dir, channelRevokedFile)); !errors.Is(err, fs.ErrNotExist) {
					t.Errorf("removed-key mark: %v, want none", err)
				}
			})
		}
	})

	t.Run("a warden whose key was removed stays offline after a restart and mints no key", func(t *testing.T) {
		for _, tc := range []struct {
			name string
			home func(t *testing.T, station *fakeStation) string
		}{
			{"key files already moved aside", func(t *testing.T, _ *fakeStation) string {
				home := plainTempDir(t)
				writeOwnerOnly(t, filepath.Join(wardenDirOf(home), channelSecretFile), testLocalSecret+"\n")
				return home
			}},
			{"stopped after the mark, before the key files moved", joinedHome},
		} {
			t.Run(tc.name, func(t *testing.T) {
				rec := &pathRecorder{}
				station := newFakeStation(t, rec)
				home := tc.home(t, station)
				dir := wardenDirOf(home)
				writeOwnerOnly(t, filepath.Join(dir, channelRevokedFile), "2026-01-01T00:00:00Z\n")
				before := channelFilesIn(t, dir)
				joins, accepted := station.joins.Load(), station.accepted.Load()
				logs := &logLines{}

				ch := startWarden(t, station.srv.URL, home, logs)

				if ch == nil || ch.entry == nil || memberChannel != ch {
					t.Fatalf("setup = %+v, memberChannel = %+v; want station traffic held in the channel and a local entry for members", ch, memberChannel)
				}
				port := strings.TrimSpace(readTestFile(t, filepath.Join(dir, channelPortFile)))
				want := []string{
					"[ocwarden] channel: the station refused this machine's channel key earlier, so this warden stays offline: " +
						"it connects to the station neither directly nor through the channel and sends it no credential. " +
						"To rejoin, run a new install command from the console on this machine; it joins with a new key. For a machine still listed under Monitor › Machines, choose Install in its menu (Reinstall while it is online); for a machine deleted from the console, add it again there (Add machine / onboard) and run the install command that comes with it",
					"[ocwarden] channel: local entry http://127.0.0.1:" + port +
						"; members started now connect to it, and it sends nothing to the station while this warden is offline",
				}
				if got := logs.get(); !slices.Equal(got, want) {
					t.Errorf("logs =\n%q\nwant\n%q", got, want)
				}
				removed := "the station no longer accepts this machine's channel key (the machine was deleted in the console, its key was replaced by a newer install, its key was reset on the server host (`ocserverd channel-browser-reset --all`), or the station's database no longer has it); reinstall the warden on this machine to rejoin"
				assertWardenHeldOffline(t, station.srv.URL, removed)
				h := newSpawnHarness()
				d := h.deps()
				d.Base = memberBase(Config{Base: station.srv.URL})
				if got := d.start(startParamsM1()); !got.OK {
					t.Fatalf("member start outcome = %+v, want OK", got)
				}
				wantLaunch := "tmux -L officraft new-session -d -s member-m1 -x 160 -y 50 " +
					`cd /w/m1; ` + goldenClaudePurge + `unset CLAUDE_CONFIG_DIR; export OC_TOKEN="$(/bin/cat /w/m1/.oc-token)" ` +
					`OC_LOCAL_SECRET="$(/bin/cat ` + dir + `/channel-local.secret)" ` +
					`OC_BASE=http://127.0.0.1:` + port + ` OC_SESSION=member-m1 OC_TMUX_SOCKET=officraft ` +
					`HOME=/Users/wardenowner CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1 CLAUDE_CODE_RETRY_WATCHDOG=1; ` +
					`export PATH=/w/m1:"$PATH"; ` +
					`exec /usr/local/bin/claude --dangerously-skip-permissions ` +
					`--disallowedTools AskUserQuestion --mcp-config /w/m1/officraft-mcp.json --effort medium ` +
					`--append-system-prompt-file /w/m1/system-prompt.md --settings ` + shellQuote(goldenInlineSettings) +
					` --plugin-dir /w/m1/.officraft-mod`
				if !slices.Contains(h.runner.calls, wantLaunch) {
					t.Errorf("calls =\n%q\nwant the launch\n%q", h.runner.calls, wantLaunch)
				}
				resp := entryRequest(t, ch.entry, "127.0.0.1:"+port, nil)
				body, _ := io.ReadAll(resp.Body)
				resp.Body.Close()
				wantBody := "ocwarden local entry: request NOT sent (encrypted channel unavailable, no direct fallback): " + removed + "\n"
				if resp.StatusCode != http.StatusBadGateway || string(body) != wantBody {
					t.Errorf("member request: want 502 %q, got %d %q", wantBody, resp.StatusCode, body)
				}

				if got := rec.get(); len(got) != 0 {
					t.Errorf("the station served %q, want nothing", got)
				}
				if station.direct.Load() != 0 || station.joins.Load() != joins || station.accepted.Load() != accepted {
					t.Errorf("direct %d, joins %d→%d, channel connections %d→%d; want the station left alone",
						station.direct.Load(), joins, station.joins.Load(), accepted, station.accepted.Load())
				}
				if got := channelFilesIn(t, dir); !maps.Equal(got, before) {
					t.Errorf("channel files changed:\n%q\nwant\n%q", got, before)
				}
			})
		}
	})

	t.Run("a removed key whose warden cannot open a local entry points members at an address nothing listens on", func(t *testing.T) {
		station := newFakeStation(t, http.NotFoundHandler())
		home := plainTempDir(t)
		dir := wardenDirOf(home)
		writeOwnerOnly(t, filepath.Join(dir, channelSecretFile), "\n")
		writeOwnerOnly(t, filepath.Join(dir, channelRevokedFile), "2026-01-01T00:00:00Z\n")
		logs := &logLines{}

		ch := startWarden(t, station.srv.URL, home, logs)

		if ch == nil || ch.entry != nil || memberChannel != ch {
			t.Fatalf("setup = %+v, memberChannel = %+v; want station traffic held in the channel and no local entry", ch, memberChannel)
		}
		want := []string{
			"[ocwarden] channel: the station refused this machine's channel key earlier, so this warden stays offline: " +
				"it connects to the station neither directly nor through the channel and sends it no credential. " +
				"To rejoin, run a new install command from the console on this machine; it joins with a new key. For a machine still listed under Monitor › Machines, choose Install in its menu (Reinstall while it is online); for a machine deleted from the console, add it again there (Add machine / onboard) and run the install command that comes with it",
			"[ocwarden] channel: local entry failed: " + dir + "/channel-local.secret is empty or malformed; " +
				"delete it and restart the warden to make a new one; members started now cannot connect",
		}
		if got := logs.get(); !slices.Equal(got, want) {
			t.Errorf("logs =\n%q\nwant\n%q", got, want)
		}
		base := memberBase(Config{Base: station.srv.URL})
		if base != "http://127.0.0.1:0" {
			t.Fatalf("members are pointed at %q, want http://127.0.0.1:0", base)
		}
		if code, body, err := wardenGet(base + "/api/version"); err == nil {
			t.Errorf("a member request to %s got an answer: %d %q", base, code, body)
		}
		assertWardenHeldOffline(t, station.srv.URL, "the station no longer accepts this machine's channel key (the machine was deleted in the console, its key was replaced by a newer install, its key was reset on the server host (`ocserverd channel-browser-reset --all`), or the station's database no longer has it); reinstall the warden on this machine to rejoin")
		if station.direct.Load() != 0 || station.joins.Load() != 0 || station.accepted.Load() != 0 {
			t.Errorf("direct %d, joins %d, channel connections %d; want the station left alone",
				station.direct.Load(), station.joins.Load(), station.accepted.Load())
		}
	})

	t.Run("a joined warden whose local entry cannot open stays on the channel and points members at an address nothing listens on", func(t *testing.T) {
		rec := &pathRecorder{}
		station := newFakeStation(t, rec)
		home := joinedHome(t, station)
		dir := wardenDirOf(home)
		writeOwnerOnly(t, filepath.Join(dir, channelSecretFile), "\n")
		logs := &logLines{}

		ch := startWarden(t, station.srv.URL, home, logs)

		if ch == nil || ch.entry != nil || memberChannel != ch {
			t.Fatalf("setup = %+v, memberChannel = %+v; want the channel with no local entry, and members held to it", ch, memberChannel)
		}
		want := []string{
			"[ocwarden] channel: local entry failed: " + dir + "/channel-local.secret is empty or malformed; delete it and restart the warden " +
				"to make a new one; members started now cannot connect: they get an address nothing listens on, so none sends its " +
				"credential to the station directly. This warden itself stays on the encrypted channel. Fix the cause and restart " +
				"the warden to bring the local entry up",
		}
		if got := logs.get(); !slices.Equal(got, want) {
			t.Errorf("logs =\n%q\nwant\n%q", got, want)
		}
		base := memberBase(Config{Base: station.srv.URL})
		if base != unreachableMemberBase {
			t.Fatalf("members are pointed at %q, want %q", base, unreachableMemberBase)
		}
		if code, body, err := wardenGet(base + "/api/version"); err == nil {
			t.Errorf("a member request to %s got an answer: %d %q", base, code, body)
		}
		direct := station.direct.Load()
		resp, err := (&http.Client{Timeout: 10 * time.Second}).Get(station.srv.URL + "/api/machines/heartbeat")
		if err != nil {
			t.Fatalf("warden request: %v", err)
		}
		resp.Body.Close()
		if got := rec.get(); !slices.Equal(got, []string{"GET /api/machines/heartbeat channel"}) {
			t.Errorf("the station saw %q, want the warden's request through the channel", got)
		}
		if station.direct.Load() != direct {
			t.Errorf("a request went to the station directly")
		}
	})

	t.Run("a joined warden whose station address cannot carry the channel stays offline", func(t *testing.T) {
		station := newFakeStation(t, http.NotFoundHandler())
		home := joinedHome(t, station)
		dir := wardenDirOf(home)
		base := "ftp" + strings.TrimPrefix(station.srv.URL, "http")
		before := channelFilesIn(t, dir)
		joins, accepted := station.joins.Load(), station.accepted.Load()
		logs := &logLines{}

		ch := startWarden(t, base, home, logs)

		if ch == nil || ch.entry == nil || memberChannel != ch {
			t.Fatalf("setup = %+v, memberChannel = %+v; want station traffic held in the channel and a local entry for members", ch, memberChannel)
		}
		port := strings.TrimSpace(readTestFile(t, filepath.Join(dir, channelPortFile)))
		want := []string{
			"[ocwarden] channel: this machine joined the encrypted channel but cannot open it (station base \"" + base + "\": no http(s) scheme); " +
				"not connecting to the station. Run a new install command from the console (Monitor › Machines, Install in this machine's menu, Reinstall while it is online) on this machine",
			"[ocwarden] channel: local entry http://127.0.0.1:" + port +
				"; members started now connect to it, and it sends nothing to the station while this warden is offline",
		}
		if got := logs.get(); !slices.Equal(got, want) {
			t.Errorf("logs =\n%q\nwant\n%q", got, want)
		}
		if got := memberBase(Config{Base: base}); got != "http://127.0.0.1:"+port {
			t.Errorf("members are pointed at %q, want the local entry http://127.0.0.1:%s", got, port)
		}
		resp := entryRequest(t, ch.entry, "127.0.0.1:"+port, nil)
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		wantBody := "ocwarden local entry: request NOT sent (encrypted channel unavailable, no direct fallback): unsupported protocol scheme \"ftp\"\n"
		if resp.StatusCode != http.StatusBadGateway || string(body) != wantBody {
			t.Errorf("member request: want 502 %q, got %d %q", wantBody, resp.StatusCode, body)
		}
		if station.direct.Load() != 0 || station.joins.Load() != joins || station.accepted.Load() != accepted {
			t.Errorf("direct %d, joins %d→%d, channel connections %d→%d; want the station left alone",
				station.direct.Load(), joins, station.joins.Load(), accepted, station.accepted.Load())
		}
		if got := channelFilesIn(t, dir); !maps.Equal(got, before) {
			t.Errorf("channel files changed:\n%q\nwant\n%q", got, before)
		}
	})

	t.Run("a machine that never joined stays on the direct connection when the station refuses the join", func(t *testing.T) {
		for _, tc := range []struct {
			status int
			log    string
		}{
			{http.StatusNotFound, "station has no channel (HTTP 404); staying on the direct connection until the station is upgraded"},
			{http.StatusMethodNotAllowed, "station has no channel (HTTP 405); staying on the direct connection until the station is upgraded"},
			{http.StatusConflict, "the station refused to register this machine's key (station refused: {\"detail\":\"refused\"}): another key already holds " +
				"this machine, or this machine's keys were revoked. Staying on the direct connection; reinstall this machine " +
				"with a fresh install command"},
		} {
			t.Run(strconv.Itoa(tc.status), func(t *testing.T) {
				station := newFakeStation(t, http.NotFoundHandler())
				station.joinStatus = tc.status
				home := plainTempDir(t)
				logs := &logLines{}

				if ch := startWarden(t, station.srv.URL, home, logs); ch != nil || memberChannel != nil {
					t.Fatalf("setup = %+v, memberChannel = %+v; want the direct connection", ch, memberChannel)
				}
				if got, want := logs.get(), []string{"[ocwarden] channel: " + tc.log}; !slices.Equal(got, want) {
					t.Errorf("logs =\n%q\nwant\n%q", got, want)
				}
				if got := memberBase(Config{Base: station.srv.URL}); got != station.srv.URL {
					t.Errorf("members are pointed at %q, want the station %q", got, station.srv.URL)
				}
				code, body, err := wardenGet(station.srv.URL + "/api/machines/heartbeat")
				if err != nil || code != http.StatusTeapot || body != "direct path used\n" {
					t.Errorf("warden request: %d %q %v, want the station's direct answer", code, body, err)
				}
				if station.direct.Load() != 1 || station.joins.Load() != 1 || station.accepted.Load() != 0 {
					t.Errorf("direct %d, joins %d, channel connections %d; want 1, 1, 0",
						station.direct.Load(), station.joins.Load(), station.accepted.Load())
				}
				if _, err := os.Stat(filepath.Join(wardenDirOf(home), channelRevokedFile)); !errors.Is(err, fs.ErrNotExist) {
					t.Errorf("removed-key mark: %v, want none", err)
				}
			})
		}
	})
}

// assertWardenHeldOffline sends a request carrying the warden's credential
// through each of the warden's clients and wants every one to fail with down.
func assertWardenHeldOffline(t *testing.T, base, down string) {
	t.Helper()
	for _, c := range []struct {
		path   string
		client *http.Client
	}{
		{"/api/machines/heartbeat", &http.Client{Timeout: 10 * time.Second}},
		{"/api/version", selfUpdateRequestClient},
		{"/api/warden/binary", selfUpdateDownloadClient},
		{"/api/events", newSSEClient()},
	} {
		url := base + c.path
		req, _ := http.NewRequest("GET", url, nil)
		req.Header.Set("Authorization", "Bearer "+testWardenToken)
		resp, err := c.client.Do(req)
		if err == nil {
			resp.Body.Close()
			t.Errorf("GET %s got %d, want no connection", c.path, resp.StatusCode)
			continue
		}
		if err.Error() != `Get "`+url+`": `+down {
			t.Errorf("GET %s: %v, want %q", c.path, err, down)
		}
	}
}

// channelFilesIn maps each channel file in dir (the port file aside) to its
// content; a link is recorded by its target.
func channelFilesIn(t *testing.T, dir string) map[string]string {
	t.Helper()
	out := map[string]string{}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if !strings.HasPrefix(e.Name(), "channel-") || e.Name() == channelPortFile {
			continue
		}
		p := filepath.Join(dir, e.Name())
		if e.Type()&fs.ModeSymlink != 0 {
			target, err := os.Readlink(p)
			if err != nil {
				t.Fatal(err)
			}
			out[e.Name()] = "-> " + target
			continue
		}
		out[e.Name()] = readTestFile(t, p)
	}
	return out
}

// testRelay stands where a tunnel or CDN would, between the warden and the
// station, and can write whatever it likes on the WebSocket.
type testRelay struct {
	srv      *httptest.Server
	accepted atomic.Int32
	direct   atomic.Int32
	forge    atomic.Bool
	tamper   atomic.Bool
	forged   atomic.Int32
}

func newTestRelay(t *testing.T, channel func(r *testRelay, c *websocket.Conn)) *testRelay {
	t.Helper()
	r := &testRelay{}
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+channelPath, func(w http.ResponseWriter, req *http.Request) {
		c, err := websocket.Accept(w, req, nil)
		if err != nil {
			return
		}
		r.accepted.Add(1)
		channel(r, c)
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, req *http.Request) {
		r.direct.Add(1)
		http.Error(w, "direct path used", http.StatusTeapot)
	})
	r.srv = httptest.NewServer(mux)
	t.Cleanup(r.srv.Close)
	return r
}

// newAlertRelay answers the ClientHello itself with a TLS bad_certificate
// alert record: no station has proved anything yet.
func newAlertRelay(t *testing.T) *testRelay {
	return newTestRelay(t, func(_ *testRelay, c *websocket.Conn) {
		ctx := context.Background()
		if _, _, err := c.Read(ctx); err != nil {
			return
		}
		_ = c.Write(ctx, websocket.MessageBinary, []byte{0x15, 0x03, 0x03, 0x00, 0x02, 0x02, 0x2a})
		for {
			if _, _, err := c.Read(ctx); err != nil {
				return
			}
		}
	})
}

// newPipeRelay carries the channel to station faithfully until forge or
// tamper is set. forge ends the next connection that sends anything with a
// WebSocket close whose reason reads like the station's refusal. tamper flips
// the last byte of the next connection's second message from the warden (the
// flight that ends its handshake), so the station itself answers with an
// encrypted alert that is not bad_certificate.
func newPipeRelay(t *testing.T, station *fakeStation) *testRelay {
	upstream := "ws" + strings.TrimPrefix(station.srv.URL, "http") + channelPath
	return newTestRelay(t, func(r *testRelay, c *websocket.Conn) {
		ctx := context.Background()
		up, _, err := websocket.Dial(ctx, upstream, nil)
		if err != nil {
			c.CloseNow()
			return
		}
		up.SetReadLimit(-1)
		c.SetReadLimit(-1)
		go func() {
			for {
				typ, b, err := up.Read(ctx)
				if err != nil || c.Write(ctx, typ, b) != nil {
					c.CloseNow()
					return
				}
			}
		}()
		for sent := 1; ; sent++ {
			typ, b, err := c.Read(ctx)
			if err != nil {
				up.CloseNow()
				return
			}
			if sent == 2 && r.tamper.Load() && r.forged.CompareAndSwap(0, 1) {
				b[len(b)-1] ^= 1
			}
			if r.forge.Load() && r.forged.CompareAndSwap(0, 1) {
				_ = c.Close(websocket.StatusPolicyViolation, "remote error: tls: bad certificate")
				up.CloseNow()
				return
			}
			if up.Write(ctx, typ, b) != nil {
				return
			}
		}
	})
}

func TestOnlyTheVerifiedStationMarksThisMachinesKeyRemoved(t *testing.T) {
	t.Run("the station refuses the key after the handshake", func(t *testing.T) {
		station := newFakeStation(t, &pathRecorder{})
		home := plainTempDir(t)
		dir := wardenDirOf(home)
		writeOwnerOnly(t, filepath.Join(dir, channelSecretFile), testLocalSecret+"\n")
		logs := &logLines{}
		ch := startWarden(t, station.srv.URL, home, logs)
		if ch == nil || ch.entry == nil {
			t.Fatal("the machine did not join")
		}
		before := channelFilesIn(t, dir)

		station.refuse.Store(true)
		url := station.srv.URL + "/api/machines/heartbeat"
		if code, body, err := wardenGet(url); err == nil {
			t.Fatalf("a refused key still got an answer: %d %q", code, body)
		}
		accepted := station.accepted.Load()
		removed := "the station no longer accepts this machine's channel key (the machine was deleted in the console, its key was replaced by a newer install, its key was reset on the server host (`ocserverd channel-browser-reset --all`), or the station's database no longer has it); reinstall the warden on this machine to rejoin"
		if _, _, err := wardenGet(url); err == nil || err.Error() != `Get "`+url+`": `+removed {
			t.Errorf("request after the removal: %v, want %q", err, removed)
		}
		if station.accepted.Load() != accepted {
			t.Errorf("the removed key was presented again")
		}

		for _, name := range []string{channelKeyFile, channelServerFile} {
			if _, err := os.Stat(filepath.Join(dir, name)); !errors.Is(err, fs.ErrNotExist) {
				t.Errorf("%s is still in place: %v", name, err)
			}
			m, _ := filepath.Glob(filepath.Join(dir, name+".revoked-*"))
			if len(m) != 1 || readTestFile(t, m[0]) != before[name] {
				t.Errorf("%s was not moved aside unchanged with a .revoked-<timestamp> suffix: %v", name, m)
			}
		}
		mark := filepath.Join(dir, channelRevokedFile)
		if info, err := os.Stat(mark); err != nil || info.Mode().Perm() != 0o600 {
			t.Fatalf("removed-key mark: %v, want mode 0600", err)
		}
		stamp, key, _ := strings.Cut(readTestFile(t, mark), "\n")
		if _, err := time.Parse(time.RFC3339, stamp); err != nil || key != "key "+fingerprintOfKeyPEM(t, before[channelKeyFile])+"\n" {
			t.Errorf("removed-key mark content: %q, %v; want the time and the refused key's fingerprint", readTestFile(t, mark), err)
		}

		port := strings.TrimSpace(readTestFile(t, filepath.Join(dir, channelPortFile)))
		ch.entry.close()
		station.refuse.Store(false)
		accepted = station.accepted.Load()
		again := startWarden(t, station.srv.URL, home, logs)
		if again == nil || again.entry == nil || memberChannel != again {
			t.Fatalf("after a restart: setup = %+v, memberChannel = %+v; want the warden held offline with a local entry", again, memberChannel)
		}
		if _, err := os.Stat(filepath.Join(dir, channelKeyFile)); !errors.Is(err, fs.ErrNotExist) {
			t.Errorf("a new key was minted under the old credential: %v", err)
		}
		assertWardenHeldOffline(t, station.srv.URL, removed)
		if station.accepted.Load() != accepted || station.direct.Load() != 0 || station.joins.Load() != 1 {
			t.Errorf("after a restart: channel connections %d→%d, direct %d, joins %d; want no new connection and the one first join",
				accepted, station.accepted.Load(), station.direct.Load(), station.joins.Load())
		}
		want := []string{
			"[ocwarden] channel: joined; station key remembered in " + dir + "/channel-server.pub",
			"[ocwarden] channel: local entry http://127.0.0.1:" + port + "; new members connect through it",
			"[ocwarden] channel: the station refused this machine's channel key: it no longer accepts it (the machine was deleted in the console, its key was replaced by a newer install, its key was reset on the server host (`ocserverd channel-browser-reset --all`), or the station's database no longer has it). " +
				"This warden no longer reaches the station and stays offline, also after a restart, until this machine is reinstalled. " +
				"To rejoin, run a new install command from the console on this machine; it joins with a new key. For a machine still listed under Monitor › Machines, choose Install in its menu (Reinstall while it is online); for a machine deleted from the console, add it again there (Add machine / onboard) and run the install command that comes with it",
			"[ocwarden] channel: the station refused this machine's channel key earlier, so this warden stays offline: " +
				"it connects to the station neither directly nor through the channel and sends it no credential. " +
				"To rejoin, run a new install command from the console on this machine; it joins with a new key. For a machine still listed under Monitor › Machines, choose Install in its menu (Reinstall while it is online); for a machine deleted from the console, add it again there (Add machine / onboard) and run the install command that comes with it",
			"[ocwarden] channel: local entry http://127.0.0.1:" + port +
				"; members started now connect to it, and it sends nothing to the station while this warden is offline",
		}
		if got := logs.get(); !slices.Equal(got, want) {
			t.Errorf("logs =\n%q\nwant\n%q", got, want)
		}
	})

	t.Run("a relay answers the ClientHello with a refusal before the station proved itself", func(t *testing.T) {
		station := newFakeStation(t, http.NotFoundHandler())
		home := joinedHome(t, station)
		dir := wardenDirOf(home)
		before := channelFilesIn(t, dir)
		relay := newAlertRelay(t)
		logs := &logLines{}

		ch := startWarden(t, relay.srv.URL, home, logs)
		if ch == nil || ch.entry == nil {
			t.Fatal("the joined machine did not bring up its channel")
		}
		url := relay.srv.URL + "/api/machines/heartbeat"
		for range 2 {
			if code, body, err := wardenGet(url); err == nil {
				t.Fatalf("the relay's refusal produced an answer: %d %q", code, body)
			}
		}

		if n := relay.accepted.Load(); n != 2 {
			t.Errorf("channel connections tried = %d, want 2 (the key stays in use)", n)
		}
		if got := channelFilesIn(t, dir); !maps.Equal(got, before) {
			t.Errorf("channel files changed:\n%q\nwant\n%q", got, before)
		}
		if relay.direct.Load() != 0 {
			t.Errorf("%d request(s) went direct", relay.direct.Load())
		}
		port := strings.TrimSpace(readTestFile(t, filepath.Join(dir, channelPortFile)))
		want := []string{
			"[ocwarden] channel: local entry http://127.0.0.1:" + port + "; new members connect through it",
			"[ocwarden] channel: encrypted channel handshake failed: remote error: tls: bad certificate; " +
				"refused before the station proved who it is, so this machine keeps its key and retries (no direct fallback)",
		}
		if got := logs.get(); !slices.Equal(got, want) {
			t.Errorf("logs =\n%q\nwant\n%q", got, want)
		}

		ch.entry.close()
		if again := startWarden(t, relay.srv.URL, home, &logLines{}); again == nil || again.entry == nil || memberChannel != again {
			t.Errorf("after a restart: setup = %+v, want the channel with its local entry", again)
		}
	})

	t.Run("a relay closes the WebSocket with the refusal text after the handshake", func(t *testing.T) {
		station := newFakeStation(t, &pathRecorder{})
		home := joinedHome(t, station)
		dir := wardenDirOf(home)
		before := channelFilesIn(t, dir)
		relay := newPipeRelay(t, station)
		logs := &logLines{}
		if ch := startWarden(t, relay.srv.URL, home, logs); ch == nil || ch.entry == nil {
			t.Fatal("the joined machine did not bring up its channel")
		}
		url := relay.srv.URL + "/api/machines/heartbeat"
		if code, body, err := wardenGet(url); err != nil || code != http.StatusOK || body != "ok" {
			t.Fatalf("through the relay: %d %q %v", code, body, err)
		}

		relay.forge.Store(true)
		_, _, _ = wardenGet(url)
		if relay.forged.Load() != 1 {
			t.Fatal("the relay did not get to forge a close")
		}
		if code, body, err := wardenGet(url); err != nil || code != http.StatusOK || body != "ok" {
			t.Errorf("after the forged close: %d %q %v, want the channel still in use", code, body, err)
		}
		if got := channelFilesIn(t, dir); !maps.Equal(got, before) {
			t.Errorf("channel files changed:\n%q\nwant\n%q", got, before)
		}
		port := strings.TrimSpace(readTestFile(t, filepath.Join(dir, channelPortFile)))
		want := []string{"[ocwarden] channel: local entry http://127.0.0.1:" + port + "; new members connect through it"}
		if got := logs.get(); !slices.Equal(got, want) {
			t.Errorf("logs =\n%q\nwant\n%q", got, want)
		}
	})

	t.Run("a relay corrupts the warden's encrypted flight and the station answers with another alert", func(t *testing.T) {
		station := newFakeStation(t, &pathRecorder{})
		home := joinedHome(t, station)
		dir := wardenDirOf(home)
		before := channelFilesIn(t, dir)
		relay := newPipeRelay(t, station)
		relay.tamper.Store(true)
		logs := &logLines{}
		if ch := startWarden(t, relay.srv.URL, home, logs); ch == nil || ch.entry == nil {
			t.Fatal("the joined machine did not bring up its channel")
		}
		url := relay.srv.URL + "/api/machines/heartbeat"

		if code, body, err := wardenGet(url); err == nil {
			t.Fatalf("the corrupted flight produced an answer: %d %q", code, body)
		}
		if relay.forged.Load() != 1 {
			t.Fatal("the relay did not get to corrupt a flight")
		}
		if code, body, err := wardenGet(url); err != nil || code != http.StatusOK || body != "ok" {
			t.Errorf("the retry: %d %q %v, want the channel still in use", code, body, err)
		}
		if got := channelFilesIn(t, dir); !maps.Equal(got, before) {
			t.Errorf("channel files changed:\n%q\nwant\n%q", got, before)
		}
		if n := relay.accepted.Load(); n != 2 {
			t.Errorf("channel connections = %d, want 2 (the key stays in use)", n)
		}
		port := strings.TrimSpace(readTestFile(t, filepath.Join(dir, channelPortFile)))
		want := []string{"[ocwarden] channel: local entry http://127.0.0.1:" + port + "; new members connect through it"}
		if got := logs.get(); !slices.Equal(got, want) {
			t.Errorf("logs =\n%q\nwant\n%q", got, want)
		}
	})

	t.Run("the removed-key mark cannot be written: the key files stay and a restart joins nothing new", func(t *testing.T) {
		station := newFakeStation(t, &pathRecorder{})
		home := joinedHome(t, station)
		dir := wardenDirOf(home)
		mark := filepath.Join(dir, channelRevokedFile)
		if err := os.Symlink(filepath.Join(dir, "gone", "mark"), mark); err != nil {
			t.Fatal(err)
		}
		before := channelFilesIn(t, dir)
		joins := station.joins.Load()
		logs := &logLines{}
		ch := startWarden(t, station.srv.URL, home, logs)
		if ch == nil || ch.entry == nil {
			t.Fatal("the joined machine did not bring up its channel")
		}

		station.refuse.Store(true)
		if code, body, err := wardenGet(station.srv.URL + "/api/machines/heartbeat"); err == nil {
			t.Fatalf("a refused key still got an answer: %d %q", code, body)
		}

		if got := channelFilesIn(t, dir); !maps.Equal(got, before) {
			t.Errorf("channel files changed:\n%q\nwant\n%q", got, before)
		}
		port := strings.TrimSpace(readTestFile(t, filepath.Join(dir, channelPortFile)))
		want := []string{
			"[ocwarden] channel: local entry http://127.0.0.1:" + port + "; new members connect through it",
			"[ocwarden] channel: the station refused this machine's channel key: it no longer accepts it (the machine was deleted in the console, its key was replaced by a newer install, its key was reset on the server host (`ocserverd channel-browser-reset --all`), or the station's database no longer has it). " +
				"This warden no longer reaches the station and stays offline, also after a restart, until this machine is reinstalled. " +
				"To rejoin, run a new install command from the console on this machine; it joins with a new key. For a machine still listed under Monitor › Machines, choose Install in its menu (Reinstall while it is online); for a machine deleted from the console, add it again there (Add machine / onboard) and run the install command that comes with it",
			"[ocwarden] channel: could not set the refused key aside: open " + mark + ": no such file or directory",
		}
		if got := logs.get(); !slices.Equal(got, want) {
			t.Errorf("logs =\n%q\nwant\n%q", got, want)
		}

		ch.entry.close()
		if again := startWarden(t, station.srv.URL, home, &logLines{}); again == nil || again.entry == nil {
			t.Errorf("after a restart: setup = %+v, want the channel with the same key", again)
		}
		if got := channelFilesIn(t, dir); !maps.Equal(got, before) {
			t.Errorf("after a restart, channel files changed:\n%q\nwant\n%q", got, before)
		}
		if n := station.joins.Load(); n != joins {
			t.Errorf("join requests %d→%d; want no new key joined under the old credential", joins, n)
		}
	})
}

func fingerprintOfKeyPEM(t *testing.T, keyPEM string) string {
	t.Helper()
	k, err := parseChannelKey([]byte(keyPEM))
	if err != nil {
		t.Fatal(err)
	}
	spki, err := x509.MarshalPKIXPublicKey(&k.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	return spkiFingerprint(spki)
}

func newKeyPEM(t *testing.T) []byte {
	t.Helper()
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(k)
	if err != nil {
		t.Fatal(err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})
}

// The install writing a new key and a refused warden comparing the key on disk
// and moving it aside exclude each other: whichever starts while the other
// holds the directory lock waits for it.
func TestChannelKeyWritesWaitForTheDirectoryLock(t *testing.T) {
	const stillWaiting = 300 * time.Millisecond
	keyAndSPKI := func(t *testing.T) ([]byte, []byte) {
		t.Helper()
		keyPEM := newKeyPEM(t)
		k, err := parseChannelKey(keyPEM)
		if err != nil {
			t.Fatal(err)
		}
		spki, err := x509.MarshalPKIXPublicKey(&k.PublicKey)
		if err != nil {
			t.Fatal(err)
		}
		return keyPEM, spki
	}
	stationSPKI := []byte{48, 42}

	t.Run("a refused warden waits for an install holding the lock, then leaves the key it wrote", func(t *testing.T) {
		dir := t.TempDir()
		oldKey, oldSPKI := keyAndSPKI(t)
		writeOwnerOnly(t, filepath.Join(dir, channelKeyFile), string(oldKey))
		unlock, err := lockChannelDir(dir)
		if err != nil {
			t.Fatal(err)
		}
		type result struct {
			replaced bool
			err      error
		}
		done := make(chan result, 1)
		go func() {
			replaced, err := setAsideRevokedChannelKey(dir, oldSPKI, time.Now())
			done <- result{replaced, err}
		}()
		select {
		case r := <-done:
			unlock()
			t.Fatalf("the warden did not wait for the lock: %+v", r)
		case <-time.After(stillWaiting):
		}
		newKey, _ := keyAndSPKI(t)
		if err := replaceOwnerOnly(filepath.Join(dir, channelKeyFile), newKey); err != nil {
			t.Fatal(err)
		}
		unlock()
		select {
		case r := <-done:
			if !r.replaced || r.err != nil {
				t.Errorf("setAside = %+v; want replaced, no error", r)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("the warden still waits after the lock was released")
		}
		if got := readTestFile(t, filepath.Join(dir, channelKeyFile)); got != string(newKey) {
			t.Errorf("the key on disk is not the one the install wrote")
		}
		if _, err := os.Stat(filepath.Join(dir, channelRevokedFile)); !errors.Is(err, fs.ErrNotExist) {
			t.Errorf("a refused-key mark was written over the install's key: %v", err)
		}
	})

	t.Run("an install waits for a warden holding the lock", func(t *testing.T) {
		dir := t.TempDir()
		oldKey, _ := keyAndSPKI(t)
		writeOwnerOnly(t, filepath.Join(dir, channelKeyFile), string(oldKey))
		unlock, err := lockChannelDir(dir)
		if err != nil {
			t.Fatal(err)
		}
		newKey, _ := keyAndSPKI(t)
		done := make(chan error, 1)
		go func() { done <- writeJoinedChannelFiles(dir, newKey, stationSPKI) }()
		select {
		case err := <-done:
			unlock()
			t.Fatalf("the install did not wait for the lock: %v", err)
		case <-time.After(stillWaiting):
		}
		if got := readTestFile(t, filepath.Join(dir, channelKeyFile)); got != string(oldKey) {
			t.Errorf("the install wrote its key while the warden held the lock")
		}
		unlock()
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("the install still waits after the lock was released")
		}
		if got := readTestFile(t, filepath.Join(dir, channelKeyFile)); got != string(newKey) {
			t.Errorf("the key on disk is not the one the install wrote")
		}
	})
}

// The lock is held for the whole of each side, not only taken: a warden paused
// after it has compared, marked and moved the key aside keeps the install
// waiting, and an install paused after writing its files and dropping the mark
// keeps the warden waiting.
func TestChannelKeyWritesHoldTheDirectoryLockUntilDone(t *testing.T) {
	const stillWaiting = 300 * time.Millisecond
	keyAndSPKI := func(t *testing.T) ([]byte, []byte) {
		t.Helper()
		keyPEM := newKeyPEM(t)
		k, err := parseChannelKey(keyPEM)
		if err != nil {
			t.Fatal(err)
		}
		spki, err := x509.MarshalPKIXPublicKey(&k.PublicKey)
		if err != nil {
			t.Fatal(err)
		}
		return keyPEM, spki
	}
	// pauseAt makes *hook block until release is called; reached closes when
	// the code gets there.
	pauseAt := func(t *testing.T, hook *func()) (reached <-chan struct{}, release func()) {
		t.Helper()
		r := make(chan struct{})
		goOn := make(chan struct{})
		saved := *hook
		*hook = func() {
			close(r)
			<-goOn
		}
		var once sync.Once
		release = func() { once.Do(func() { close(goOn) }) }
		t.Cleanup(func() {
			release()
			*hook = saved
		})
		return r, release
	}
	waitReached := func(t *testing.T, reached <-chan struct{}, what string) {
		t.Helper()
		select {
		case <-reached:
		case <-time.After(10 * time.Second):
			t.Fatalf("%s never got there", what)
		}
	}
	stationSPKI := []byte{48, 42}

	t.Run("an install waits until a refused warden has moved the key aside and let go", func(t *testing.T) {
		dir := t.TempDir()
		oldKey, oldSPKI := keyAndSPKI(t)
		writeOwnerOnly(t, filepath.Join(dir, channelKeyFile), string(oldKey))
		reached, release := pauseAt(t, &refusedKeySetAsideBeforeUnlock)
		setAside := make(chan error, 1)
		go func() {
			_, err := setAsideRevokedChannelKey(dir, oldSPKI, time.Now())
			setAside <- err
		}()
		waitReached(t, reached, "the warden")

		newKey, _ := keyAndSPKI(t)
		install := make(chan error, 1)
		go func() { install <- writeJoinedChannelFiles(dir, newKey, stationSPKI) }()
		select {
		case err := <-install:
			release()
			t.Fatalf("the install wrote before the warden let go of the lock: %v", err)
		case <-time.After(stillWaiting):
		}
		release()
		for _, done := range []chan error{setAside, install} {
			select {
			case err := <-done:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(10 * time.Second):
				t.Fatal("still waiting after the release")
			}
		}
		if got := readTestFile(t, filepath.Join(dir, channelKeyFile)); got != string(newKey) {
			t.Errorf("the key on disk is not the one the install wrote")
		}
		if _, err := os.Stat(filepath.Join(dir, channelRevokedFile)); !errors.Is(err, fs.ErrNotExist) {
			t.Errorf("the refused-key mark outlived the install: %v", err)
		}
	})

	t.Run("a refused warden waits until an install has written its files and let go", func(t *testing.T) {
		dir := t.TempDir()
		oldKey, oldSPKI := keyAndSPKI(t)
		writeOwnerOnly(t, filepath.Join(dir, channelKeyFile), string(oldKey))
		reached, release := pauseAt(t, &joinedKeyWrittenBeforeUnlock)
		newKey, _ := keyAndSPKI(t)
		install := make(chan error, 1)
		go func() { install <- writeJoinedChannelFiles(dir, newKey, stationSPKI) }()
		waitReached(t, reached, "the install")

		type result struct {
			replaced bool
			err      error
		}
		setAside := make(chan result, 1)
		go func() {
			replaced, err := setAsideRevokedChannelKey(dir, oldSPKI, time.Now())
			setAside <- result{replaced, err}
		}()
		select {
		case r := <-setAside:
			release()
			t.Fatalf("the warden ran before the install let go of the lock: %+v", r)
		case <-time.After(stillWaiting):
		}
		release()
		select {
		case err := <-install:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("the install still waits after the release")
		}
		select {
		case r := <-setAside:
			if !r.replaced || r.err != nil {
				t.Errorf("setAside = %+v; want replaced, no error", r)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("the warden still waits after the install finished")
		}
		if got := readTestFile(t, filepath.Join(dir, channelKeyFile)); got != string(newKey) {
			t.Errorf("the key on disk is not the one the install wrote")
		}
	})
}

// A machine reinstalled while its warden runs: the install registers and writes
// a new key, the station then refuses the old key the running warden still
// presents. That warden must not take the new key with it.
func TestAWardenRefusedAfterANewerInstallLeavesTheNewKey(t *testing.T) {
	t.Run("the running warden only stops; the warden the install starts uses the new key", func(t *testing.T) {
		station := newFakeStation(t, &pathRecorder{})
		home := joinedHome(t, station)
		dir := wardenDirOf(home)
		logs := &logLines{}
		ch := startWarden(t, station.srv.URL, home, logs)
		if ch == nil || ch.entry == nil {
			t.Fatal("the joined machine did not bring up its channel")
		}
		writeOwnerOnly(t, filepath.Join(dir, channelRevokedFile), "2026-01-01T00:00:00Z\nkey 00\n")
		if err := writeJoinedChannelFiles(dir, newKeyPEM(t), station.spki); err != nil {
			t.Fatal(err)
		}
		installed := channelFilesIn(t, dir)
		if _, ok := installed[channelRevokedFile]; ok {
			t.Fatalf("the install left the mark of an earlier refused key: %q", installed)
		}

		station.refuse.Store(true)
		if code, body, err := wardenGet(station.srv.URL + "/api/machines/heartbeat"); err == nil {
			t.Fatalf("the old key still got an answer: %d %q", code, body)
		}
		if got := channelFilesIn(t, dir); !maps.Equal(got, installed) {
			t.Errorf("channel files changed:\n%q\nwant\n%q", got, installed)
		}
		port := strings.TrimSpace(readTestFile(t, filepath.Join(dir, channelPortFile)))
		want := []string{
			"[ocwarden] channel: local entry http://127.0.0.1:" + port + "; new members connect through it",
			"[ocwarden] channel: the station refused the channel key this warden started with; this machine already has a newer key on disk " +
				"(a newer install wrote it). This warden stops using the channel and leaves that key alone; the warden that install starts uses it",
		}
		if got := logs.get(); !slices.Equal(got, want) {
			t.Errorf("logs =\n%q\nwant\n%q", got, want)
		}

		ch.entry.close()
		station.refuse.Store(false)
		again := startWarden(t, station.srv.URL, home, &logLines{})
		if again == nil || again.entry == nil || memberChannel != again {
			t.Fatalf("the warden the install starts: setup = %+v; want the channel with its local entry", again)
		}
		if code, body, err := wardenGet(station.srv.URL + "/api/machines/heartbeat"); err != nil || code != http.StatusOK {
			t.Errorf("the new warden: %d %q %v, want the station's answer through the channel", code, body, err)
		}
	})

	t.Run("a mark naming an earlier key is dropped when another key is on disk; one naming no key still holds the warden offline", func(t *testing.T) {
		station := newFakeStation(t, &pathRecorder{})
		home := joinedHome(t, station)
		dir := wardenDirOf(home)
		mark := filepath.Join(dir, channelRevokedFile)

		writeOwnerOnly(t, mark, "2026-01-01T00:00:00Z\n")
		held := startWarden(t, station.srv.URL, home, &logLines{})
		if held == nil || held.entry == nil || held.dialer.downErr() == nil {
			t.Fatalf("a mark naming no key: setup = %+v; want the warden held offline", held)
		}
		held.entry.close()

		if err := os.WriteFile(mark, []byte("2026-01-01T00:00:00Z\nkey "+strings.Repeat("ab", 32)+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		logs := &logLines{}
		ch := startWarden(t, station.srv.URL, home, logs)
		if ch == nil || ch.entry == nil || ch.dialer.downErr() != nil {
			t.Fatalf("a mark naming another key: setup = %+v; want the channel up", ch)
		}
		if _, err := os.Stat(mark); !errors.Is(err, fs.ErrNotExist) {
			t.Errorf("the stale mark is still there: %v", err)
		}
		if got := logs.get(); len(got) == 0 || got[0] != "[ocwarden] channel: the station refused an earlier key of this machine; "+
			"a newer install has put another key in place, so that refusal no longer applies" {
			t.Errorf("logs = %q", got)
		}
	})
}

func TestTheLocalEntrySecret(t *testing.T) {
	t.Run("a missing secret is created owner-only and is the only one the entry accepts", func(t *testing.T) {
		station := newFakeStation(t, &pathRecorder{})
		home := plainTempDir(t)
		path := filepath.Join(wardenDirOf(home), channelSecretFile)

		ch := startWarden(t, station.srv.URL, home, &logLines{})
		if ch == nil || ch.entry == nil {
			t.Fatal("no local entry")
		}
		info, err := os.Stat(path)
		if err != nil || info.Mode().Perm() != 0o600 {
			t.Fatalf("secret file: %v, want mode 0600", err)
		}
		raw := readTestFile(t, path)
		secret := strings.TrimSuffix(raw, "\n")
		if b, err := hex.DecodeString(secret); err != nil || len(b) != 32 || raw != secret+"\n" {
			t.Fatalf("secret file %q, want 64 hex digits and a newline", raw)
		}
		host := "127.0.0.1:" + strconv.Itoa(ch.entry.port)
		for _, tc := range []struct {
			name, secret string
			want         int
			wantBody     string
		}{
			{"the file's secret", secret, http.StatusOK, "ok"},
			{"no secret", "", http.StatusForbidden, "ocwarden local entry: missing or wrong X-OC-Local-Secret\n"},
		} {
			resp := entryRequest(t, ch.entry, host, func(r *http.Request) { r.Header.Set(localSecretHeader, tc.secret) })
			b, _ := io.ReadAll(resp.Body)
			resp.Body.Close()
			if resp.StatusCode != tc.want || string(b) != tc.wantBody {
				t.Errorf("%s: want %d %q, got %d %q", tc.name, tc.want, tc.wantBody, resp.StatusCode, b)
			}
		}
	})

	t.Run("an empty or malformed secret keeps the entry closed", func(t *testing.T) {
		for _, tc := range []struct{ name, content string }{
			{"empty", ""},
			{"blank", " \n"},
			{"not hex", strings.Repeat("zz", 32) + "\n"},
			{"too short", "abcd\n"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				station := newFakeStation(t, http.NotFoundHandler())
				home := plainTempDir(t)
				dir := wardenDirOf(home)
				path := filepath.Join(dir, channelSecretFile)
				writeOwnerOnly(t, path, tc.content)
				logs := &logLines{}

				ch := startWarden(t, station.srv.URL, home, logs)

				if ch == nil || ch.entry != nil || memberChannel != ch {
					t.Fatalf("setup = %+v, memberChannel = %+v; want the channel for the warden and no local entry", ch, memberChannel)
				}
				want := []string{
					"[ocwarden] channel: joined; station key remembered in " + dir + "/channel-server.pub",
					"[ocwarden] channel: local entry failed: " + path + " is empty or malformed; " +
						"delete it and restart the warden to make a new one; members started now cannot connect: they get an address " +
						"nothing listens on, so none sends its credential to the station directly. This warden itself stays on the " +
						"encrypted channel. Fix the cause and restart the warden to bring the local entry up",
				}
				if got := logs.get(); !slices.Equal(got, want) {
					t.Errorf("logs =\n%q\nwant\n%q", got, want)
				}
				direct := station.direct.Load()
				h := newSpawnHarness()
				d := h.deps()
				d.Base = memberBase(Config{Base: station.srv.URL})
				if d.Base != "http://127.0.0.1:0" {
					t.Fatalf("members are pointed at %q, want http://127.0.0.1:0", d.Base)
				}
				if got := d.start(startParamsM1()); !got.OK {
					t.Fatalf("member start outcome = %+v, want OK", got)
				}
				wantLaunch := "tmux -L officraft new-session -d -s member-m1 -x 160 -y 50 " +
					`cd /w/m1; ` + goldenClaudePurge + `unset CLAUDE_CONFIG_DIR; export OC_TOKEN="$(/bin/cat /w/m1/.oc-token)" ` +
					`OC_BASE=http://127.0.0.1:0 OC_SESSION=member-m1 OC_TMUX_SOCKET=officraft ` +
					`HOME=/Users/wardenowner CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1 CLAUDE_CODE_RETRY_WATCHDOG=1; ` +
					`export PATH=/w/m1:"$PATH"; ` +
					`exec /usr/local/bin/claude --dangerously-skip-permissions ` +
					`--disallowedTools AskUserQuestion --mcp-config /w/m1/officraft-mcp.json --effort medium ` +
					`--append-system-prompt-file /w/m1/system-prompt.md --settings ` + shellQuote(goldenInlineSettings) +
					` --plugin-dir /w/m1/.officraft-mod`
				if !slices.Contains(h.runner.calls, wantLaunch) {
					t.Errorf("calls =\n%q\nwant the launch\n%q", h.runner.calls, wantLaunch)
				}
				if code, body, err := wardenGet(d.Base + "/api/version"); err == nil {
					t.Errorf("a member request to %s got an answer: %d %q", d.Base, code, body)
				}
				if got := station.direct.Load(); got != direct {
					t.Errorf("direct requests to the station: %d → %d, want none from members", direct, got)
				}
				if got := readTestFile(t, path); got != tc.content {
					t.Errorf("secret file rewritten to %q", got)
				}
				if _, err := os.Stat(filepath.Join(dir, channelPortFile)); !errors.Is(err, fs.ErrNotExist) {
					t.Errorf("port file: %v, want none (nothing listens)", err)
				}
			})
		}
	})
}

func TestMembersStartedAfterTheJoinUseTheLocalEntry(t *testing.T) {
	station := newFakeStation(t, http.NotFoundHandler())
	home := plainTempDir(t)
	dir := wardenDirOf(home)
	writeOwnerOnly(t, filepath.Join(dir, channelSecretFile), testLocalSecret+"\n")
	if ch := startWarden(t, station.srv.URL, home, &logLines{}); ch == nil || ch.entry == nil {
		t.Fatal("no local entry")
	}
	port := strings.TrimSpace(readTestFile(t, filepath.Join(dir, channelPortFile)))
	cfg := Config{Base: station.srv.URL, Token: testWardenToken, ID: "m-1"}
	secretExport := `OC_LOCAL_SECRET="$(/bin/cat ` + dir + `/channel-local.secret)" `

	t.Run("claude", func(t *testing.T) {
		h := newSpawnHarness()
		d := h.deps()
		d.Base = memberBase(cfg)

		if got := d.start(startParamsM1()); !got.OK {
			t.Fatalf("outcome = %+v, want OK", got)
		}
		wantLaunch := "tmux -L officraft new-session -d -s member-m1 -x 160 -y 50 " +
			`cd /w/m1; ` + goldenClaudePurge + `unset CLAUDE_CONFIG_DIR; export OC_TOKEN="$(/bin/cat /w/m1/.oc-token)" ` + secretExport +
			`OC_BASE=http://127.0.0.1:` + port + ` OC_SESSION=member-m1 OC_TMUX_SOCKET=officraft ` +
			`HOME=/Users/wardenowner CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1 CLAUDE_CODE_RETRY_WATCHDOG=1; ` +
			`export PATH=/w/m1:"$PATH"; ` +
			`exec /usr/local/bin/claude --dangerously-skip-permissions ` +
			`--disallowedTools AskUserQuestion --mcp-config /w/m1/officraft-mcp.json --effort medium ` +
			`--append-system-prompt-file /w/m1/system-prompt.md --settings ` + shellQuote(goldenInlineSettings) +
			` --plugin-dir /w/m1/.officraft-mod`
		if !slices.Contains(h.runner.calls, wantLaunch) {
			t.Errorf("calls =\n%q\nwant the launch\n%q", h.runner.calls, wantLaunch)
		}
		wantMCP := writtenFile{"/w/m1/officraft-mcp.json", "{\n" +
			"  \"mcpServers\": {\n" +
			"    \"officraft\": {\n" +
			"      \"type\": \"http\",\n" +
			"      \"url\": \"http://127.0.0.1:" + port + "/api/mcp\",\n" +
			"      \"headers\": {\n" +
			"        \"Authorization\": \"Bearer jwt-m1\",\n" +
			"        \"X-OC-Local-Secret\": \"" + testLocalSecret + "\"\n" +
			"      }\n" +
			"    }\n" +
			"  }\n" +
			"}", 0o600}
		if !slices.Contains(h.writes, wantMCP) {
			t.Errorf("writes = %+v, want %+v", h.writes, wantMCP)
		}
	})

	t.Run("codex", func(t *testing.T) {
		h := newSpawnHarness()
		d := h.deps()
		d.Base = memberBase(cfg)
		d.CodexBin = "/usr/local/bin/codex"
		d.WardenBin = "/Users/eva/.officraft/warden/ocwarden"
		p := startParamsM1()
		p.Runtime = "codex"
		p.Model = "gpt-5"
		p.Effort = "high"

		if got := d.start(p); !got.OK {
			t.Fatalf("outcome = %+v, want OK", got)
		}
		wantLaunch := "tmux -L officraft new-session -d -s member-m1 -x 160 -y 50 " +
			`cd /w/m1; export OC_TOKEN="$(/bin/cat /w/m1/.oc-token)" ` + secretExport +
			`OC_BASE=http://127.0.0.1:` + port + ` OC_ID=m1 OC_SESSION=member-m1 OC_TMUX_SOCKET=officraft; ` +
			`export PATH=/w/m1:"$PATH"; ` +
			`exec /Users/eva/.officraft/warden/ocwarden codex-session ` +
			`--codex-bin /usr/local/bin/codex --workdir /w/m1 --persona /w/m1/persona.md ` +
			`--agent-id m1 --model gpt-5 --effort high`
		if !slices.Contains(h.runner.calls, wantLaunch) {
			t.Errorf("calls =\n%q\nwant the launch\n%q", h.runner.calls, wantLaunch)
		}
	})
}

// The same hand-written cases sit in cli/ocagent's copy of localSecretRT.
func TestLocalSecretRT(t *testing.T) {
	for _, tc := range []struct {
		url, want string
	}{
		{"http://127.0.0.1:7755/api/events", "s3"},
		{"http://localhost:7755/api/events", "s3"},
		{"http://LOCALHOST/api/events", "s3"},
		{"http://[::1]:7755/api/events", ""},
		{"https://station.example/api/events", ""},
		{"http://127.0.0.1.evil.example:7755/api/events", ""},
	} {
		var got string
		rt := localSecretRT{secret: "s3", next: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			got = r.Header.Get(localSecretHeader)
			return &http.Response{StatusCode: http.StatusNoContent, Body: http.NoBody, Request: r}, nil
		})}
		req, _ := http.NewRequest("GET", tc.url, nil)
		if _, err := rt.RoundTrip(req); err != nil {
			t.Fatal(err)
		}
		if got != tc.want || req.Header.Get(localSecretHeader) != "" {
			t.Errorf("%s: sent secret %q (caller's request now %q), want %q and the caller's request untouched",
				tc.url, got, req.Header.Get(localSecretHeader), tc.want)
		}
	}
}

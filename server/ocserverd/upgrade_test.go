// Skeleton generated from server/ocserverd/upgrade.go by gen_test_skeletons.py.
// Every case is a t.Skip placeholder: fill the body, keep or rewrite the name.

package main

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"testing/synctest"
	"time"

	"shared"
	"shared/signedfilestest"
)

// upgradeTestTarball writes a gzip tarball at <dir>/release.tar.gz carrying one
// regular member per entry, and answers its path.
func upgradeTestTarball(t *testing.T, dir string, members map[string]string) string {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for name, body := range members {
		if err := tw.WriteHeader(&tar.Header{
			Name: name, Mode: 0o644, Size: int64(len(body)), Typeflag: tar.TypeReg,
		}); err != nil {
			t.Fatalf("tar header: %v", err)
		}
		if _, err := tw.Write([]byte(body)); err != nil {
			t.Fatalf("tar write: %v", err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatalf("tar close: %v", err)
	}
	if err := gz.Close(); err != nil {
		t.Fatalf("gzip close: %v", err)
	}
	path := filepath.Join(dir, "release.tar.gz")
	if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
		t.Fatalf("write tarball: %v", err)
	}
	return path
}

// upgradeTestDirEntries answers the names dir holds, so a failure that promises
// "nothing was changed" can be held to it.
func upgradeTestDirEntries(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	names := []string{}
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names
}

// upgradeTestKnownRelease puts the server in the state a successful check
// leaves it in: GitHub answered, and the newest release it named is tag.
func upgradeTestKnownRelease(t *testing.T, api *apiServer, tag string) {
	t.Helper()
	api.updateMu.Lock()
	defer api.updateMu.Unlock()
	api.updateCheck = updateCheckState{
		checkedAt: time.Now(),
		lastOKAt:  time.Now(),
		ok:        true,
		tag:       tag,
	}
}

// upgradeTestReleasePlatform is not the host's, so an upgrade that ignores the
// platform it was given asks for a tarball upgradeTestReleaseServer never serves.
var upgradeTestReleasePlatform = binPlatform{os: "linux", arch: "riscv64"}

const upgradeTestTarballName = "officraft-v1.2.3-linux-riscv64.tar.gz"

// upgradeTestSite serves github.com's release pages for the one release it
// marks Latest; publish replaces it.
type upgradeTestSite struct {
	*httptest.Server
	latest atomic.Pointer[upgradeTestRelease]
}

type upgradeTestRelease struct {
	tag    string
	assets map[string]http.HandlerFunc
}

func (site *upgradeTestSite) publish(tag string, assets map[string]http.HandlerFunc) {
	site.latest.Store(&upgradeTestRelease{tag: tag, assets: assets})
}

func newUpgradeTestSite(t *testing.T, tag string, assets map[string]http.HandlerFunc) *upgradeTestSite {
	t.Helper()
	site := &upgradeTestSite{}
	site.publish(tag, assets)
	site.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		release := site.latest.Load()
		if r.URL.Path == "/pkyosx/OffiCraft/releases/latest" {
			http.Redirect(w, r, "https://github.com/pkyosx/OffiCraft/releases/tag/"+release.tag, http.StatusFound)
			return
		}
		name, ok := strings.CutPrefix(r.URL.Path, "/pkyosx/OffiCraft/releases/download/"+release.tag+"/")
		if serve, found := release.assets[name]; ok && found {
			serve(w, r)
			return
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(site.Close)
	return site
}

func upgradeTestFile(body []byte) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(body) }
}

// upgradeTestCutOff sends all of body and then drops the connection one byte
// short of the length it announced.
func upgradeTestCutOff(body []byte) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", fmt.Sprint(len(body)+1))
		_, _ = w.Write(body)
	}
}

func upgradeTestServerTarball(t *testing.T, binary string) []byte {
	t.Helper()
	tarball, err := os.ReadFile(upgradeTestTarball(t, t.TempDir(), map[string]string{"release/" + serverBinaryName: binary}))
	if err != nil {
		t.Fatalf("read tarball: %v", err)
	}
	return tarball
}

// upgradeTestReleaseServer serves a signed release, carrying every asset except the
// names in missing, and answers the keys that accept it.
func upgradeTestReleaseServer(t *testing.T, tag, binary string, missing ...string) (*upgradeTestSite, shared.SignatureKeys) {
	t.Helper()
	signer := signedfilestest.NewSigner(t)
	tarball := upgradeTestServerTarball(t, binary)
	name := "officraft-" + tag + "-linux-riscv64.tar.gz"
	assets := map[string]http.HandlerFunc{
		"release.signed": upgradeTestFile(signer.Release(t, tag, map[string]string{name: shared.SHA256Hex(tarball)})),
		name:             upgradeTestFile(tarball),
	}
	for _, name := range missing {
		delete(assets, name)
	}
	return newUpgradeTestSite(t, tag, assets), signedfilestest.Keys(signer)
}

func TestPinUpgradeRelease(t *testing.T) {
	t.Run("pins the tag GitHub marks Latest from a fresh read of /releases/latest", func(t *testing.T) {
		var gotPath string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotPath = r.URL.RequestURI()
			http.Redirect(w, r, "https://github.com/pkyosx/OffiCraft/releases/tag/v1.2.3", http.StatusFound)
		}))
		defer srv.Close()

		api := &apiServer{releaseSiteBase: srv.URL}
		tag, fail := api.pinUpgradeRelease()

		if fail != nil {
			t.Fatalf("want no failure, got %d %q", fail.status, fail.message)
		}
		if tag != "v1.2.3" {
			t.Fatalf("pinned tag: %q", tag)
		}
		if gotPath != "/pkyosx/OffiCraft/releases/latest" {
			t.Fatalf("request path: %q", gotPath)
		}
	})

	t.Run("a GitHub 404 is reported as no published release", func(t *testing.T) {
		srv := httptest.NewServer(http.NotFoundHandler())
		defer srv.Close()

		api := &apiServer{releaseSiteBase: srv.URL}
		tag, fail := api.pinUpgradeRelease()

		if tag != "" {
			t.Fatalf("tag: %q", tag)
		}
		if fail == nil || fail.status != http.StatusConflict || fail.Error() != "no release is published on GitHub — nothing to install" {
			t.Fatalf("failure: %#v", fail)
		}
	})
}

func TestReleaseAssetName(t *testing.T) {
	for _, c := range []struct {
		platform binPlatform
		want     string
	}{
		{binPlatform{os: "darwin", arch: "arm64"}, "officraft-v1.2.3-darwin-arm64.tar.gz"},
		{binPlatform{os: "linux", arch: "amd64"}, "officraft-v1.2.3-linux-amd64.tar.gz"},
		{binPlatform{os: "linux", arch: "arm64"}, "officraft-v1.2.3-linux-arm64.tar.gz"},
	} {
		if got := releaseAssetName("v1.2.3", c.platform); got != c.want {
			t.Errorf("releaseAssetName(v1.2.3, %v) = %q, want %q", c.platform, got, c.want)
		}
	}
}

func TestPinnedReleaseAsset(t *testing.T) {
	for _, want := range []releaseAsset{
		{
			tag:  "v1.2.3",
			name: "officraft-v1.2.3-darwin-arm64.tar.gz",
			url:  "https://github.com/pkyosx/OffiCraft/releases/download/v1.2.3/officraft-v1.2.3-darwin-arm64.tar.gz",
		},
		{
			tag:  "v1.0.0+build/arm 64",
			name: "release.signed",
			url:  "https://github.com/pkyosx/OffiCraft/releases/download/v1.0.0+build%2Farm%2064/release.signed",
		},
	} {
		if got := pinnedReleaseAsset("https://github.com", want.tag, want.name); got != want {
			t.Errorf("asset = %#v, want %#v", got, want)
		}
	}
}

func TestHttpGetAsset(t *testing.T) {
	t.Run("follows a redirect and returns the successful response", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/redirect" {
				http.Redirect(w, r, "/asset", http.StatusFound)
				return
			}
			_, _ = io.WriteString(w, "release bytes")
		}))
		defer srv.Close()

		resp, fail := httpGetAsset(releaseAsset{tag: "v1.2.3", name: "release.tar.gz", url: srv.URL + "/redirect"}, upgradeBodyBudget)
		if fail != nil {
			t.Fatalf("want no failure, got %d %q", fail.status, fail.message)
		}
		defer resp.Body.Close()
		body, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatalf("read body: %v", err)
		}
		if string(body) != "release bytes" {
			t.Fatalf("body: %q", body)
		}
	})

	for _, tc := range []struct {
		name    string
		status  int
		message string
	}{
		{
			name:    "a non-200 answer is refused and its body is closed",
			status:  http.StatusServiceUnavailable,
			message: "the asset download answered 503 for https://example.invalid/missing — nothing was changed",
		},
		{
			name:    "a 404 answer is refused as a release missing that asset and its body is closed",
			status:  http.StatusNotFound,
			message: `release v1.2.3 carries no "missing" asset — refusing an unverifiable install; nothing was changed`,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				pipeAssetServer(t, pacedAssetServer(tc.status, len("unavailable"), 0, 0, []string{"unavailable"}))
				closed := spyAssetBodyClose(t)

				resp, fail := httpGetAsset(releaseAsset{tag: "v1.2.3", name: "missing", url: "https://example.invalid/missing"}, upgradeBodyBudget)
				if resp != nil {
					t.Fatalf("response: %#v", resp)
				}
				if fail == nil || fail.status != http.StatusBadGateway || fail.Error() != tc.message {
					t.Fatalf("failure: %#v", fail)
				}
				if !closed.Load() {
					t.Error("the refused response's body was left open")
				}
			})
		})
	}

	t.Run("the shared client dials with upgradeDialer, resolves proxies from the environment and negotiates HTTP/2 with a server that offers it", func(t *testing.T) {
		tr, ok := upgradeAssetClient().Transport.(*http.Transport)
		if !ok {
			t.Fatalf("Transport = %T, want *http.Transport", upgradeAssetClient().Transport)
		}
		if tr.DialContext == nil ||
			reflect.ValueOf(tr.DialContext).Pointer() != reflect.ValueOf(upgradeDialer.DialContext).Pointer() {
			t.Error("the transport does not dial with upgradeDialer itself, but a wrapper — which may put its own deadline on the connection and cut a download the stall guard would let finish")
		}
		// Identity, not non-nil: a function that resolves no proxy at all passes a nil check.
		if tr.Proxy == nil ||
			reflect.ValueOf(tr.Proxy).Pointer() != reflect.ValueOf(http.ProxyFromEnvironment).Pointer() {
			t.Error("Proxy is not http.ProxyFromEnvironment — a machine behind a corporate proxy would fail to download, silently")
		}
		if a, b := upgradeAssetClient(), upgradeAssetClient(); a.Transport != b.Transport {
			t.Error("each call builds its own Transport — every upgrade leaves an orphan behind, holding idle connections and their read loops")
		}

		srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.WriteString(w, "release bytes")
		}))
		srv.EnableHTTP2 = true
		srv.StartTLS()
		defer srv.Close()
		defer func(c *tls.Config) {
			tr.CloseIdleConnections()
			tr.TLSClientConfig = c
		}(tr.TLSClientConfig)
		cfg := &tls.Config{}
		if tr.TLSClientConfig != nil {
			cfg = tr.TLSClientConfig.Clone()
		}
		cfg.RootCAs = srv.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
		// The Transport adds h2 to its TLS config only once, on first use, so a
		// config swapped in by an earlier test may not carry it.
		cfg.NextProtos = []string{"h2", "http/1.1"}
		tr.TLSClientConfig = cfg

		resp, fail := httpGetAsset(releaseAsset{tag: "v1.2.3", name: "asset", url: srv.URL + "/asset"}, upgradeMetaBudget)
		if fail != nil {
			t.Fatalf("want no failure, got %d %q", fail.status, fail.message)
		}
		defer resp.Body.Close()
		body, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatalf("read body: %v", err)
		}
		if resp.ProtoMajor != 2 || string(body) != "release bytes" {
			t.Fatalf("protocol %s, body %q — want HTTP/2, which this path had through http.DefaultTransport", resp.Proto, body)
		}
	})
}

func TestStallGuard(t *testing.T) {
	t.Run("a read that returns no bytes is not progress", func(t *testing.T) {
		const every = 60 * time.Millisecond
		fired := make(chan struct{})
		released := make(chan struct{})
		defer close(released)
		body := newStallGuard(io.NopCloser(emptyReader{released: released}), func() { close(fired) }, every)
		go func() { _, _ = io.ReadAll(body) }()
		select {
		case <-fired:
		case <-time.After(3 * time.Second):
			t.Fatal("never cancelled — empty reads are being treated as progress")
		}
	})

	t.Run("Close releases the request context", func(t *testing.T) {
		var released atomic.Bool
		body := newStallGuard(io.NopCloser(strings.NewReader("x")),
			func() { released.Store(true) }, time.Hour)
		if err := body.Close(); err != nil {
			t.Fatalf("close: %v", err)
		}
		if !released.Load() {
			t.Error("Close did not release the request context — every fetch would leak one, plus an armed timer")
		}
	})
}

// emptyReader answers (0, nil) — a read that legally delivered nothing — for as
// long as the stream is open, and EOF once released. It must not end on its own:
// a stream that ends stops the reads, and a timer renewed by every read would
// then fire anyway and pass for one that ignores empty reads.
type emptyReader struct{ released <-chan struct{} }

func (r emptyReader) Read(p []byte) (int, error) {
	select {
	case <-r.released:
		return 0, io.EOF
	case <-time.After(5 * time.Millisecond):
		return 0, nil
	}
}

// upgradeTestPhaseFloor and upgradeTestSilenceFloor are RFC 6298's backoff
// after two and four losses from its 1s minimum retransmission timeout.
const (
	upgradeTestPhaseFloor   = 3 * time.Second
	upgradeTestSilenceFloor = 15 * time.Second
)

// pipeAssetServer routes every asset fetch for the rest of the test to serve
// over an in-memory connection. Only the byte source is replaced: the shipped
// Transport still runs its own TLS handshake, header wait and body framing,
// on the synctest clock. Proxies are switched off, or a proxy in the
// environment would be sent a CONNECT this server does not speak.
func pipeAssetServer(t *testing.T, serve func(conn net.Conn)) {
	t.Helper()
	tr := upgradeAssetSharedClient.Transport.(*http.Transport)
	dial, shipped, proxy := tr.DialContext, tr.TLSClientConfig, tr.Proxy
	tr.Proxy = nil
	tr.DialContext = func(context.Context, string, string) (net.Conn, error) {
		client, server := net.Pipe()
		go serve(server)
		return client, nil
	}
	cfg := &tls.Config{}
	if shipped != nil {
		cfg = shipped.Clone()
	}
	_, cfg.RootCAs = upgradeTestPipeCert()
	cfg.ServerName = "example.invalid"
	tr.TLSClientConfig = cfg
	t.Cleanup(func() {
		tr.CloseIdleConnections()
		tr.DialContext, tr.TLSClientConfig, tr.Proxy = dial, shipped, proxy
	})
}

var upgradeTestPipeCert = sync.OnceValues(func() (tls.Certificate, *x509.CertPool) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		panic(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		DNSNames:     []string{"example.invalid"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(100 * 365 * 24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		panic(err)
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		panic(err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(leaf)
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key, Leaf: leaf}, pool
})

// acceptPipeRequest completes the server side of the TLS handshake and reads
// the request, answering false once the client has gone.
func acceptPipeRequest(conn net.Conn) (net.Conn, bool) {
	cert, _ := upgradeTestPipeCert()
	tc := tls.Server(conn, &tls.Config{Certificates: []tls.Certificate{cert}})
	if _, err := http.ReadRequest(bufio.NewReader(tc)); err != nil {
		return nil, false
	}
	return tc, true
}

// pacedAssetServer answers status headerDelay after the request, with a body
// framed by Content-Length, or chunked when length is negative, and writes
// chunks gap apart, each gap preceding its chunk. Whatever the framing still
// owes is never sent.
func pacedAssetServer(status, length int, headerDelay, gap time.Duration, chunks []string) func(net.Conn) {
	framing := fmt.Sprintf("Content-Length: %d", length)
	if length < 0 {
		framing = "Transfer-Encoding: chunked"
	}
	return func(conn net.Conn) {
		defer conn.Close()
		tc, gone, ok := answerPipeRequestAfter(conn, headerDelay)
		if !ok {
			return
		}
		if _, err := fmt.Fprintf(tc, "HTTP/1.1 %d %s\r\n%s\r\n\r\n", status, http.StatusText(status), framing); err != nil {
			return
		}
		for _, c := range chunks {
			select {
			case <-gone:
				return
			case <-time.After(gap):
			}
			if length < 0 {
				c = fmt.Sprintf("%x\r\n%s\r\n", len(c), c)
			}
			if _, err := io.WriteString(tc, c); err != nil {
				return
			}
		}
		<-gone
	}
}

// answerPipeRequestAfter accepts the request and holds it for delay before the
// caller answers. gone closes once the client has left.
func answerPipeRequestAfter(conn net.Conn, delay time.Duration) (net.Conn, <-chan struct{}, bool) {
	tc, ok := acceptPipeRequest(conn)
	if !ok {
		return nil, nil, false
	}
	// A pipe has no buffer: unless something keeps reading, the client's
	// close_notify blocks behind our write and the bubble never drains.
	gone := make(chan struct{})
	go func() {
		_, _ = io.Copy(io.Discard, tc)
		close(gone)
	}()
	select {
	case <-gone:
		return nil, nil, false
	case <-time.After(delay):
	}
	return tc, gone, true
}

// redirectFirstHop answers the first connection with a 302, headerDelay after
// its request, to a second host — which the Transport must dial afresh — and
// hands every later connection to next.
func redirectFirstHop(headerDelay time.Duration, next func(net.Conn)) func(net.Conn) {
	var dials atomic.Int32
	return func(conn net.Conn) {
		if dials.Add(1) > 1 {
			next(conn)
			return
		}
		defer conn.Close()
		tc, gone, ok := answerPipeRequestAfter(conn, headerDelay)
		if !ok {
			return
		}
		if _, err := io.WriteString(tc, "HTTP/1.1 302 Found\r\nLocation: https://cdn.example.invalid/release.tar.gz\r\nContent-Length: 0\r\n\r\n"); err != nil {
			return
		}
		<-gone
	}
}

// spyAssetBodyClose reports whether the body of the response the shipped
// Transport returned was closed.
func spyAssetBodyClose(t *testing.T) *atomic.Bool {
	t.Helper()
	closed := &atomic.Bool{}
	shipped := upgradeAssetSharedClient.Transport
	upgradeAssetSharedClient.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		resp, err := shipped.RoundTrip(req)
		if resp != nil {
			resp.Body = &closeSpyBody{ReadCloser: resp.Body, closed: closed}
		}
		return resp, err
	})
	t.Cleanup(func() { upgradeAssetSharedClient.Transport = shipped })
	return closed
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

type closeSpyBody struct {
	io.ReadCloser
	closed *atomic.Bool
}

func (b *closeSpyBody) Close() error {
	b.closed.Store(true)
	return b.ReadCloser.Close()
}

func byteChunks(s string) []string {
	chunks := make([]string, len(s))
	for i := range s {
		chunks[i] = s[i : i+1]
	}
	return chunks
}

// wantCutAt requires a fetch to have been cut at bound: not before it, and not
// a second or more after.
func wantCutAt(t *testing.T, elapsed, bound time.Duration) {
	t.Helper()
	const slack = time.Second
	if elapsed < bound {
		t.Errorf("cut after %v, before its bound of %v", elapsed, bound)
	} else if elapsed >= bound+slack {
		t.Errorf("cut after %v, %v or more past its bound of %v", elapsed, slack, bound)
	}
}

func TestFetchReleaseFiles(t *testing.T) {
	const digest = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	signer := signedfilestest.NewSigner(t)
	api := &apiServer{releaseKeys: signedfilestest.Keys(signer)}
	list := releaseAsset{tag: "v1.2.3", name: "release.signed", url: "https://example.invalid/release.signed"}
	signed := string(signer.Release(t, "v1.2.3", map[string]string{"target.tar.gz": digest}))

	t.Run("a list that keeps arriving within the metadata budget yields its files", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			const gap = 50 * time.Second
			pipeAssetServer(t, pacedAssetServer(http.StatusOK, len(signed), 0, gap, []string{signed[:40], signed[40:]}))

			started := time.Now()
			files, fail := api.fetchReleaseFiles(list)
			elapsed := time.Since(started)

			if fail != nil {
				t.Fatalf("a list taking %v, never silent for more than %v, was cut: %d %q", elapsed, gap, fail.status, fail.message)
			}
			if want := map[string]string{"target.tar.gz": digest}; !reflect.DeepEqual(files, want) {
				t.Fatalf("files: %v, want %v", files, want)
			}
			if elapsed < 2*gap {
				t.Fatalf("the fetch took %v, not the paced %v — this case proves nothing", elapsed, 2*gap)
			}
		})
	})

	wantBroken := func(t *testing.T, fail *upgradeFailure) {
		t.Helper()
		if fail == nil || fail.status != http.StatusBadGateway || fail.signature != "" ||
			fail.message != "the download of release.signed broke mid-stream — nothing was changed" {
			t.Fatalf("failure: %#v", fail)
		}
	}

	t.Run("a list that never finishes is cut at the metadata budget, not before", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			const gap = 30 * time.Second
			trickle := byteChunks(strings.Repeat("x", int(2*upgradeMetaBudget/gap)))
			pipeAssetServer(t, pacedAssetServer(http.StatusOK, len(trickle)+1, 0, gap, trickle))

			started := time.Now()
			_, fail := api.fetchReleaseFiles(list)

			wantBroken(t, fail)
			wantCutAt(t, time.Since(started), upgradeMetaBudget)
		})
	})

	t.Run("a list that sends its headers and then nothing is cut at the stall timeout, not before", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			pipeAssetServer(t, pacedAssetServer(http.StatusOK, len(signed), 0, 0, nil))

			started := time.Now()
			_, fail := api.fetchReleaseFiles(list)

			wantBroken(t, fail)
			wantCutAt(t, time.Since(started), upgradeStallTimeout)
		})
	})
}

func TestUpgradeTargetPath(t *testing.T) {
	t.Run("uses the explicit test seam", func(t *testing.T) {
		api := &apiServer{upgradeExeOverride: filepath.Join(t.TempDir(), "ocserverd")}
		got, err := api.upgradeTargetPath()
		if err != nil {
			t.Fatalf("upgradeTargetPath: %v", err)
		}
		if got != api.upgradeExeOverride {
			t.Fatalf("target: %q", got)
		}
	})

	t.Run("resolves the running executable when no seam is set", func(t *testing.T) {
		api := &apiServer{}
		got, err := api.upgradeTargetPath()
		if err != nil {
			t.Fatalf("upgradeTargetPath: %v", err)
		}
		exe, err := os.Executable()
		if err != nil {
			t.Fatalf("os.Executable: %v", err)
		}
		want, err := filepath.EvalSymlinks(exe)
		if err != nil {
			want = exe
		}
		if got != want {
			t.Fatalf("target: want %q, got %q", want, got)
		}
	})
}

func TestDownloadUpgradeTarball(t *testing.T) {
	const body = "verified release bytes"
	tarball := releaseAsset{tag: "v1.2.3", name: "release.tar.gz", url: "https://example.invalid/release.tar.gz"}

	t.Run("streams the body into the requested directory and answers its digest", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.WriteString(w, body)
		}))
		defer srv.Close()
		dir := t.TempDir()

		path, sha, fail := downloadUpgradeTarball(releaseAsset{
			tag: "v1.2.3", name: "release.tar.gz", url: srv.URL,
		}, dir)

		if fail != nil {
			t.Fatalf("want no failure, got %d %q", fail.status, fail.message)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("read staged body: %v", err)
		}
		if string(data) != body {
			t.Fatalf("staged body: %q", data)
		}
		if sha != "783559651bb22d0eda76ae7f87c7a7d3f91264cf5d8f20c4bb5238bce5d20234" {
			t.Fatalf("sha256: %q", sha)
		}
		if filepath.Dir(path) != dir || !strings.HasPrefix(filepath.Base(path), ".officraft-upgrade-") {
			t.Fatalf("staged path: %q", path)
		}
	})

	t.Run("a tarball that keeps arriving until just short of the body budget completes", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			const gap = 30 * time.Second
			payload := strings.Repeat("r", int((upgradeBodyBudget-time.Minute)/gap))
			pipeAssetServer(t, pacedAssetServer(http.StatusOK, len(payload), 0, gap, byteChunks(payload)))
			dir := t.TempDir()

			started := time.Now()
			path, _, fail := downloadUpgradeTarball(tarball, dir)
			elapsed := time.Since(started)

			if fail != nil {
				t.Fatalf("a download taking %v, never silent for more than %v, was cut: %d %q", elapsed, gap, fail.status, fail.message)
			}
			if want := time.Duration(len(payload)) * gap; elapsed < want {
				t.Fatalf("the download took %v, not the paced %v — this case proves nothing", elapsed, want)
			}
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatalf("read staged body: %v", err)
			}
			if string(data) != payload {
				t.Fatalf("staged body: %q", data)
			}
		})
	})

	t.Run("a tarball that never finishes is cut at the body budget, not before, and stages nothing", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			const gap = 30 * time.Second
			trickle := byteChunks(strings.Repeat("r", int(2*upgradeBodyBudget/gap)))
			pipeAssetServer(t, pacedAssetServer(http.StatusOK, len(trickle)+1, 0, gap, trickle))
			dir := t.TempDir()

			started := time.Now()
			path, _, fail := downloadUpgradeTarball(tarball, dir)

			if path != "" || fail == nil || fail.status != http.StatusBadGateway {
				t.Fatalf("path %q, failure %#v", path, fail)
			}
			wantCutAt(t, time.Since(started), upgradeBodyBudget)
			if got := upgradeTestDirEntries(t, dir); len(got) != 0 {
				t.Fatalf("staging directory: %v", got)
			}
		})
	})

	// Each hop's headers arrive this long after its request — inside the header
	// timeout, so the stall timer, which starts at the final hop's headers, is
	// the only bound left to cut these.
	const hopDelay = 20 * time.Second
	for _, tc := range []struct {
		name     string
		length   int
		sent     []string
		redirect bool
	}{
		{name: "a tarball that sends its headers and then nothing is cut at the stall timeout after its headers, not before", length: len(body)},
		{name: "a tarball that goes silent part way is cut at the stall timeout after its headers, not before", length: len(body), sent: []string{body[:4]}},
		{name: "a chunked tarball that goes silent part way is cut at the stall timeout after its headers, not before", length: -1, sent: []string{body[:4]}},
		{name: "a redirected tarball that sends its headers and then nothing is cut at the stall timeout after the final hop's headers, not before", length: len(body), redirect: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				serve, hops := pacedAssetServer(http.StatusOK, tc.length, hopDelay, 0, tc.sent), 1
				if tc.redirect {
					serve, hops = redirectFirstHop(hopDelay, serve), 2
				}
				pipeAssetServer(t, serve)

				started := time.Now()
				path, _, fail := downloadUpgradeTarball(tarball, t.TempDir())

				if path != "" || fail == nil || fail.status != http.StatusBadGateway {
					t.Fatalf("path %q, failure %#v", path, fail)
				}
				wantCutAt(t, time.Since(started)-time.Duration(hops)*hopDelay, upgradeStallTimeout)
			})
		})
	}

	t.Run("a server that never answers the request is cut at the response header timeout, not before", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			pipeAssetServer(t, func(conn net.Conn) {
				defer conn.Close()
				if tc, ok := acceptPipeRequest(conn); ok {
					_, _ = io.Copy(io.Discard, tc)
				}
			})

			started := time.Now()
			path, _, fail := downloadUpgradeTarball(tarball, t.TempDir())

			if path != "" || fail == nil || fail.status != http.StatusBadGateway {
				t.Fatalf("path %q, failure %#v", path, fail)
			}
			wantCutAt(t, time.Since(started), upgradeHeaderTimeout)
		})
	})

	t.Run("a TLS handshake that never completes is cut at the TLS handshake timeout, not before", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			pipeAssetServer(t, func(conn net.Conn) {
				defer conn.Close()
				_, _ = io.Copy(io.Discard, conn)
			})

			started := time.Now()
			path, _, fail := downloadUpgradeTarball(tarball, t.TempDir())

			if path != "" || fail == nil || fail.status != http.StatusBadGateway {
				t.Fatalf("path %q, failure %#v", path, fail)
			}
			wantCutAt(t, time.Since(started), upgradeTLSHandshakeTimeout)
		})
	})

	t.Run("a connect that never completes is abandoned at the dial timeout, not before", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			defer func(c func(context.Context, string, string, syscall.RawConn) error) {
				upgradeDialer.ControlContext = c
			}(upgradeDialer.ControlContext)
			upgradeDialer.ControlContext = func(ctx context.Context, _, _ string, _ syscall.RawConn) error {
				<-ctx.Done()
				return ctx.Err()
			}

			started := time.Now()
			path, _, fail := downloadUpgradeTarball(releaseAsset{
				tag: "v1.2.3", name: "release.tar.gz", url: "http://127.0.0.1:1/release.tar.gz",
			}, t.TempDir())

			if path != "" || fail == nil || fail.status != http.StatusBadGateway {
				t.Fatalf("path %q, failure %#v", path, fail)
			}
			wantCutAt(t, time.Since(started), upgradeDialTimeout)
		})
	})
}

func TestUpgradeShippedBounds(t *testing.T) {
	t.Run("silence is caught first, the metadata fetch next, the tarball last", func(t *testing.T) {
		// Let the metadata budget grow past the tarball's backstop and a dribbling
		// signed list may hold runUpgrade's lock as long as a whole download.
		if upgradeStallTimeout >= upgradeMetaBudget {
			t.Errorf("upgradeStallTimeout = %v, upgradeMetaBudget = %v — silence must be caught before either fetch's budget expires, or the stall guard never gets to act",
				upgradeStallTimeout, upgradeMetaBudget)
		}
		if upgradeMetaBudget >= upgradeBodyBudget {
			t.Errorf("upgradeMetaBudget = %v, upgradeBodyBudget = %v — the few-hundred-byte fetch must be bounded more tightly than the multi-megabyte one, which is the whole reason they are two budgets",
				upgradeMetaBudget, upgradeBodyBudget)
		}
	})

	t.Run("silence and the metadata fetch are bounded in minutes, not hours", func(t *testing.T) {
		const ceiling = 5 * time.Minute
		if upgradeStallTimeout > ceiling {
			t.Errorf("upgradeStallTimeout = %v, want at most %v — a dead source would wedge the upgrade for that long", upgradeStallTimeout, ceiling)
		}
		if upgradeMetaBudget > ceiling {
			t.Errorf("upgradeMetaBudget = %v, want at most %v — a trickling signed list would wedge the upgrade for that long", upgradeMetaBudget, ceiling)
		}
	})

	t.Run("a release of upgradeMaxBytes finishes within the tarball budget at the 2026-09-14 link rate", func(t *testing.T) {
		const incidentBytesPerSecond = 198 * 1000
		need := time.Duration(upgradeMaxBytes) * time.Second / incidentBytesPerSecond
		if upgradeBodyBudget < need {
			t.Errorf("upgradeBodyBudget = %v, want at least %v — the largest release this path accepts would be cut mid-download on the 2026-09-14 link", upgradeBodyBudget, need)
		}
	})

	t.Run("the metadata budget covers the connect, TLS and header phases of both the asset URL and its redirect hop", func(t *testing.T) {
		if hop := upgradeDialTimeout + upgradeTLSHandshakeTimeout + upgradeHeaderTimeout; upgradeMetaBudget < 2*hop {
			t.Errorf("upgradeMetaBudget = %v, want at least 2 × (dial %v + TLS %v + header %v) — each phase timeout applies again on the CDN hop GitHub redirects to while the budget spans both, so it would cut a fetch its own phases still allow",
				upgradeMetaBudget, upgradeDialTimeout, upgradeTLSHandshakeTimeout, upgradeHeaderTimeout)
		}
	})

	t.Run("no bound gives up inside TCP's retransmission backoff", func(t *testing.T) {
		for _, b := range []struct {
			name  string
			got   time.Duration
			floor time.Duration
		}{
			{"upgradeDialTimeout", upgradeDialTimeout, upgradeTestPhaseFloor},
			{"upgradeTLSHandshakeTimeout", upgradeTLSHandshakeTimeout, upgradeTestPhaseFloor},
			{"upgradeHeaderTimeout", upgradeHeaderTimeout, upgradeTestPhaseFloor},
			{"upgradeStallTimeout", upgradeStallTimeout, upgradeTestSilenceFloor},
		} {
			if b.got < b.floor {
				t.Errorf("%s = %v, want at least %v — a lossy but working link would fail the upgrade", b.name, b.got, b.floor)
			}
		}
	})
}

func TestExtractServerBinary(t *testing.T) {
	t.Run("the ocserverd member is extracted as an executable at any depth", func(t *testing.T) {
		dir := t.TempDir()
		tarPath := upgradeTestTarball(t, dir, map[string]string{
			"officraft-v1.2.3/ocserverd": "candidate binary",
		})

		path, fail := extractServerBinary(tarPath, dir)

		if fail != nil {
			t.Fatalf("want no failure, got %d %q", fail.status, fail.message)
		}
		if filepath.Dir(path) != dir {
			t.Fatalf("path: %q", path)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("read: %v", err)
		}
		if string(data) != "candidate binary" {
			t.Fatalf("extracted: %q", data)
		}
		info, err := os.Stat(path)
		if err != nil {
			t.Fatalf("stat: %v", err)
		}
		if info.Mode().Perm() != 0o755 {
			t.Fatalf("mode: %v", info.Mode().Perm())
		}
	})

	t.Run("a tarball carrying no ocserverd member refuses with 502 and stages nothing", func(t *testing.T) {
		dir := t.TempDir()
		tarPath := upgradeTestTarball(t, dir, map[string]string{"README.md": "not a binary"})

		path, fail := extractServerBinary(tarPath, dir)

		if path != "" {
			t.Fatalf("path: %q", path)
		}
		if fail == nil {
			t.Fatalf("want a failure")
		}
		if fail.status != 502 {
			t.Fatalf("status: %d", fail.status)
		}
		if fail.Error() != `the release tarball carries no "ocserverd" member — nothing was changed` {
			t.Fatalf("message: %q", fail.Error())
		}
		if got := upgradeTestDirEntries(t, dir); !reflect.DeepEqual(got, []string{"release.tar.gz"}) {
			t.Fatalf("staging directory: %v", got)
		}
	})

	t.Run("an asset that is not a gzip tarball refuses with 502 and stages nothing", func(t *testing.T) {
		dir := t.TempDir()
		tarPath := filepath.Join(dir, "release.tar.gz")
		if err := os.WriteFile(tarPath, []byte("this is not a tarball"), 0o644); err != nil {
			t.Fatalf("write: %v", err)
		}

		path, fail := extractServerBinary(tarPath, dir)

		if path != "" {
			t.Fatalf("path: %q", path)
		}
		if fail == nil {
			t.Fatalf("want a failure")
		}
		if fail.status != 502 {
			t.Fatalf("status: %d", fail.status)
		}
		if fail.Error() != "the downloaded asset is not a gzip tarball — nothing was changed: gzip: invalid header" {
			t.Fatalf("message: %q", fail.Error())
		}
		if got := upgradeTestDirEntries(t, dir); !reflect.DeepEqual(got, []string{"release.tar.gz"}) {
			t.Fatalf("staging directory: %v", got)
		}
	})

	t.Run("a tarball that is not on disk refuses with 500", func(t *testing.T) {
		dir := t.TempDir()
		missing := filepath.Join(dir, "release.tar.gz")

		path, fail := extractServerBinary(missing, dir)

		if path != "" {
			t.Fatalf("path: %q", path)
		}
		if fail == nil {
			t.Fatalf("want a failure")
		}
		if fail.status != 500 {
			t.Fatalf("status: %d", fail.status)
		}
		if fail.Error() != "cannot reopen the downloaded tarball — nothing was changed: open "+missing+": no such file or directory" {
			t.Fatalf("message: %q", fail.Error())
		}
	})
}

func TestSmokeTestBinary(t *testing.T) {
	t.Run("a candidate whose --help exits 0 passes", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "ocserverd")
		if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
			t.Fatalf("write: %v", err)
		}

		if fail := smokeTestBinary(path); fail != nil {
			t.Fatalf("want no failure, got %d %q", fail.status, fail.message)
		}
	})

	t.Run("a candidate whose --help exits non-zero is refused with 502", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "ocserverd")
		if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 3\n"), 0o755); err != nil {
			t.Fatalf("write: %v", err)
		}

		fail := smokeTestBinary(path)

		if fail == nil {
			t.Fatalf("want a failure")
		}
		if fail.status != 502 {
			t.Fatalf("status: %d", fail.status)
		}
		if fail.Error() != "the downloaded binary failed its --help smoke test — refusing to install it; nothing was changed: exit status 3" {
			t.Fatalf("message: %q", fail.Error())
		}
	})

	t.Run("a candidate that cannot start on this machine is refused with 502", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "ocserverd")
		if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 0\n"), 0o644); err != nil {
			t.Fatalf("write: %v", err)
		}

		fail := smokeTestBinary(path)

		if fail == nil {
			t.Fatalf("want a failure")
		}
		if fail.status != 502 {
			t.Fatalf("status: %d", fail.status)
		}
		if fail.Error() != "the downloaded binary cannot start on this machine (wrong platform build?) — nothing was changed: fork/exec "+path+": permission denied" {
			t.Fatalf("message: %q", fail.Error())
		}
	})
}

func TestExecuteUpgrade(t *testing.T) {
	t.Run("verifies, smoke-tests, backs up, and atomically swaps the running binary", func(t *testing.T) {
		srv, keys := upgradeTestReleaseServer(t, "v1.2.3", "#!/bin/sh\nexit 0\n")
		dir := t.TempDir()
		exe := filepath.Join(dir, "ocserverd")
		if err := os.WriteFile(exe, []byte("running binary"), 0o755); err != nil {
			t.Fatalf("write old binary: %v", err)
		}
		api := &apiServer{releaseSiteBase: srv.URL, releaseKeys: keys, releasePlatform: upgradeTestReleasePlatform, upgradeExeOverride: exe}

		version, swapped, fail := api.executeUpgrade()

		if fail != nil {
			t.Fatalf("want no failure, got %d %q", fail.status, fail.message)
		}
		if version != "v1.2.3" || swapped != exe {
			t.Fatalf("result: version=%q swapped=%q", version, swapped)
		}
		newBinary, err := os.ReadFile(exe)
		if err != nil {
			t.Fatalf("read new binary: %v", err)
		}
		if string(newBinary) != "#!/bin/sh\nexit 0\n" {
			t.Fatalf("new binary: %q", newBinary)
		}
		backup, err := os.ReadFile(exe + ".bak")
		if err != nil {
			t.Fatalf("read backup: %v", err)
		}
		if string(backup) != "running binary" {
			t.Fatalf("backup: %q", backup)
		}
		if got := upgradeTestDirEntries(t, dir); !reflect.DeepEqual(got, []string{"ocserverd", "ocserverd.bak"}) {
			t.Fatalf("binary directory: %v", got)
		}
	})

	for _, tc := range []struct {
		name    string
		missing string
		message string
	}{
		{
			name:    "a release whose tarball is not downloadable refuses and leaves the running binary alone",
			missing: "officraft-v1.2.3-linux-riscv64.tar.gz",
			message: `release v1.2.3 carries no "officraft-v1.2.3-linux-riscv64.tar.gz" asset — refusing an unverifiable install; nothing was changed`,
		},
		{
			name:    "a release without a signed list refuses and leaves the running binary alone",
			missing: "release.signed",
			message: "The station did not install v1.2.3: the release page has no signature file for it yet, possibly because it is still being uploaded. Try again later. The station still runs 0.0.0 and nothing was changed.",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv, keys := upgradeTestReleaseServer(t, "v1.2.3", "#!/bin/sh\nexit 0\n", tc.missing)
			dir := t.TempDir()
			exe := filepath.Join(dir, "ocserverd")
			if err := os.WriteFile(exe, []byte("running binary"), 0o755); err != nil {
				t.Fatalf("write old binary: %v", err)
			}
			api := &apiServer{releaseSiteBase: srv.URL, releaseKeys: keys, releasePlatform: upgradeTestReleasePlatform, upgradeExeOverride: exe}

			version, swapped, fail := api.executeUpgrade()

			if version != "" || swapped != "" {
				t.Fatalf("version: %q", version)
			}
			if fail == nil || fail.status != http.StatusBadGateway || fail.Error() != tc.message {
				t.Fatalf("failure: %#v", fail)
			}
			if got := upgradeTestDirEntries(t, dir); !reflect.DeepEqual(got, []string{"ocserverd"}) {
				t.Fatalf("binary directory: %v", got)
			}
			if data, err := os.ReadFile(exe); err != nil || string(data) != "running binary" {
				t.Fatalf("running binary: %q, %v", data, err)
			}
		})
	}

	t.Run("a pinned release that is not newer leaves the running binary alone", func(t *testing.T) {
		srv, keys := upgradeTestReleaseServer(t, "v0.0.0", "#!/bin/sh\nexit 0\n")
		dir := t.TempDir()
		exe := filepath.Join(dir, "ocserverd")
		if err := os.WriteFile(exe, []byte("running binary"), 0o755); err != nil {
			t.Fatalf("write old binary: %v", err)
		}
		api := &apiServer{releaseSiteBase: srv.URL, releaseKeys: keys, releasePlatform: upgradeTestReleasePlatform, upgradeExeOverride: exe}

		version, swapped, fail := api.executeUpgrade()

		if version != "" || swapped != "" {
			t.Fatalf("version: %q", version)
		}
		if fail == nil || fail.status != http.StatusConflict || fail.Error() != "GitHub's current latest (v0.0.0) is not newer than the running build (0.0.0) — nothing newer to install" {
			t.Fatalf("failure: %#v", fail)
		}
		if got := upgradeTestDirEntries(t, dir); !reflect.DeepEqual(got, []string{"ocserverd"}) {
			t.Fatalf("binary directory: %v", got)
		}
	})
}

// signedUpdateStation is a running station that trusts ours and spare, told that
// v1.2.3 is out.
type signedUpdateStation struct {
	api         *apiServer
	h           http.Handler
	d           *DAL
	owner       string
	exe         string
	site        *upgradeTestSite
	ours, spare signedfilestest.Signer
	restarted   chan string
}

func newSignedUpdateStation(t *testing.T, lang string) *signedUpdateStation {
	t.Helper()
	st := &signedUpdateStation{ours: signedfilestest.NewSigner(t), spare: signedfilestest.NewSigner(t), restarted: make(chan string, 1)}
	st.api, st.h, st.d, st.owner = newAPITestServer(t)
	st.exe = filepath.Join(t.TempDir(), "ocserverd")
	if err := os.WriteFile(st.exe, []byte("running binary"), 0o755); err != nil {
		t.Fatalf("write old binary: %v", err)
	}
	st.site = newUpgradeTestSite(t, "v1.2.3", nil)
	st.api.displayLanguage = lang
	st.api.updaterAutoUpdate = true
	st.api.releaseSiteBase = st.site.URL
	st.api.releaseKeys = signedfilestest.Keys(st.ours, st.spare)
	st.api.releasePlatform = upgradeTestReleasePlatform
	st.api.upgradeExeOverride = st.exe
	st.api.upgradeRestart = func(path string, _ []string) { st.restarted <- path }
	upgradeTestKnownRelease(t, st.api, "v1.2.3")
	return st
}

func (st *signedUpdateStation) clickUpgrade(t *testing.T) (int, map[string]any) {
	t.Helper()
	return apiJSON(t, st.h, "POST", "/api/update/upgrade", st.owner, "")
}

// wantBinary requires the station's program to be the one named, with the old
// one kept beside it only after an install, and nothing else left behind.
func (st *signedUpdateStation) wantBinary(t *testing.T, installed bool) {
	t.Helper()
	want := map[string]string{"ocserverd": "running binary"}
	if installed {
		want = map[string]string{"ocserverd": upgradeTestNewBinary, "ocserverd.bak": "running binary"}
	}
	got := map[string]string{}
	for _, name := range upgradeTestDirEntries(t, filepath.Dir(st.exe)) {
		data, err := os.ReadFile(filepath.Join(filepath.Dir(st.exe), name))
		if err != nil {
			t.Fatal(err)
		}
		got[name] = string(data)
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("binary directory: %q, want %q", got, want)
	}
}

const upgradeTestNewBinary = "#!/bin/sh\nexit 0\n"

const (
	upgradeTestMissingEN = "The station did not install v1.2.3: the release page has no signature file for it yet, possibly because it is still being uploaded. Try again later. The station still runs 0.0.0 and nothing was changed."
	upgradeTestMissingZH = "站台沒有安裝 v1.2.3：發佈頁上還沒有這個版本的簽章檔，可能還在上傳，請稍後再試。站台仍在執行 0.0.0，沒有任何變動。"
	upgradeTestBadEN     = "The station did not install v1.2.3: it did not pass OffiCraft's signature check, so its files may have been replaced. The station still runs 0.0.0 and nothing was changed. Do not reinstall with the install command for now; it does not check signatures."
	upgradeTestBadZH     = "站台沒有安裝 v1.2.3：這個版本沒有通過 OffiCraft 的簽章檢查，檔案可能被人換過。站台仍在執行 0.0.0，沒有任何變動。請先不要用安裝指令重裝，那個方式不檢查簽章。"
)

// signedReleaseCases are the release pages a station can meet, and what the
// Owner's click is answered. {site} stands for the page's own address.
var signedReleaseCases = []struct {
	name string
	// assets are the files on the page; good is the tarball the station wants.
	assets func(t *testing.T, st *signedUpdateStation, good []byte) map[string]http.HandlerFunc
	// message is empty when the release is installed.
	message string
}{
	{
		name: "a release signed with the main key is installed",
		assets: func(t *testing.T, st *signedUpdateStation, good []byte) map[string]http.HandlerFunc {
			return signedRelease(t, st.ours, "v1.2.3", good, good)
		},
	},
	{
		name: "a release signed with the spare key is installed",
		assets: func(t *testing.T, st *signedUpdateStation, good []byte) map[string]http.HandlerFunc {
			return signedRelease(t, st.spare, "v1.2.3", good, good)
		},
	},
	{
		name: "a release signed with a key the station does not have is refused",
		assets: func(t *testing.T, _ *signedUpdateStation, good []byte) map[string]http.HandlerFunc {
			return signedRelease(t, signedfilestest.NewSigner(t), "v1.2.3", good, good)
		},
		message: upgradeTestBadEN,
	},
	{
		name: "a replaced tarball is refused although checksums.txt was replaced with it",
		assets: func(t *testing.T, st *signedUpdateStation, good []byte) map[string]http.HandlerFunc {
			fake := upgradeTestServerTarball(t, "#!/bin/sh\n# not ours\nexit 0\n")
			assets := signedRelease(t, st.ours, "v1.2.3", good, fake)
			assets["checksums.txt"] = upgradeTestFile([]byte(shared.SHA256Hex(fake) + "  " + upgradeTestTarballName + "\n"))
			return assets
		},
		message: upgradeTestBadEN,
	},
	{
		name: "a replaced file that cannot be unpacked is refused by the check, before it is opened",
		assets: func(t *testing.T, st *signedUpdateStation, good []byte) map[string]http.HandlerFunc {
			return signedRelease(t, st.ours, "v1.2.3", good, []byte("not a tarball"))
		},
		message: upgradeTestBadEN,
	},
	{
		name: "an older release under the new version's address is refused",
		assets: func(t *testing.T, st *signedUpdateStation, good []byte) map[string]http.HandlerFunc {
			return signedRelease(t, st.ours, "v1.2.2", good, good)
		},
		message: upgradeTestBadEN,
	},
	{
		name: "a signed list of member programs does not pass for a release's",
		assets: func(t *testing.T, st *signedUpdateStation, good []byte) map[string]http.HandlerFunc {
			assets := signedRelease(t, st.ours, "v1.2.3", good, good)
			assets["release.signed"] = upgradeTestFile(st.ours.Members(t, map[string]string{upgradeTestTarballName: shared.SHA256Hex(good)}))
			return assets
		},
		message: upgradeTestBadEN,
	},
	{
		name: "a signed list without this platform's tarball is refused, not taken for a failed download",
		assets: func(t *testing.T, st *signedUpdateStation, good []byte) map[string]http.HandlerFunc {
			return map[string]http.HandlerFunc{
				"release.signed": upgradeTestFile(st.ours.Release(t, "v1.2.3", map[string]string{"install.sh": shared.SHA256Hex(good)})),
			}
		},
		message: upgradeTestBadEN,
	},
	{
		name: "a release with only checksums.txt is not installed",
		assets: func(t *testing.T, st *signedUpdateStation, good []byte) map[string]http.HandlerFunc {
			return map[string]http.HandlerFunc{
				upgradeTestTarballName: upgradeTestFile(good),
				"checksums.txt":        upgradeTestFile([]byte(shared.SHA256Hex(good) + "  " + upgradeTestTarballName + "\n")),
			}
		},
		message: upgradeTestMissingEN,
	},
	{
		name: "a signed list that breaks off is a failed download",
		assets: func(t *testing.T, st *signedUpdateStation, good []byte) map[string]http.HandlerFunc {
			assets := signedRelease(t, st.ours, "v1.2.3", good, good)
			assets["release.signed"] = upgradeTestCutOff(st.ours.Release(t, "v1.2.3", map[string]string{upgradeTestTarballName: shared.SHA256Hex(good)}))
			return assets
		},
		message: "the download of release.signed broke mid-stream — nothing was changed",
	},
	{
		name: "a signed list the page answers an error for is a failed download",
		assets: func(t *testing.T, st *signedUpdateStation, good []byte) map[string]http.HandlerFunc {
			assets := signedRelease(t, st.ours, "v1.2.3", good, good)
			assets["release.signed"] = func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusServiceUnavailable) }
			return assets
		},
		message: "the asset download answered 503 for {site}/pkyosx/OffiCraft/releases/download/v1.2.3/release.signed — nothing was changed",
	},
	{
		name: "a tarball that breaks off is a failed download",
		assets: func(t *testing.T, st *signedUpdateStation, good []byte) map[string]http.HandlerFunc {
			assets := signedRelease(t, st.ours, "v1.2.3", good, good)
			assets[upgradeTestTarballName] = upgradeTestCutOff(good)
			return assets
		},
		message: "the download of " + upgradeTestTarballName + " broke mid-stream — nothing was changed",
	},
}

// signedRelease lists listed's hash for the tarball and serves served.
func signedRelease(t *testing.T, signer signedfilestest.Signer, version string, listed, served []byte) map[string]http.HandlerFunc {
	t.Helper()
	return map[string]http.HandlerFunc{
		"release.signed": upgradeTestFile(signer.Release(t, version, map[string]string{
			"install.sh": strings.Repeat("0", 64), upgradeTestTarballName: shared.SHA256Hex(listed),
		})),
		upgradeTestTarballName: upgradeTestFile(served),
	}
}

func TestRestartIntoUpgradedBinary(t *testing.T) {
	if os.Getenv("UPGRADE_RESTART_HELPER") == "1" {
		restartIntoUpgradedBinary(os.Getenv("UPGRADE_RESTART_TARGET"),
			append(os.Environ(), "UPGRADE_RESTART_MARKER="+os.Getenv("UPGRADE_RESTART_HELPER_MARKER")))
		return
	}

	dir := t.TempDir()
	marker := filepath.Join(dir, "restart.txt")
	target := filepath.Join(dir, "replacement.sh")
	if err := os.WriteFile(target, []byte("#!/bin/sh\nprintf '%s' \"$*\" > \"$UPGRADE_RESTART_MARKER\"\n"), 0o755); err != nil {
		t.Fatalf("write replacement: %v", err)
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestRestartIntoUpgradedBinary$", "-test.v")
	cmd.Env = append(os.Environ(),
		"UPGRADE_RESTART_HELPER=1",
		"UPGRADE_RESTART_TARGET="+target,
		// Only the env handed to restartIntoUpgradedBinary names the marker,
		// so the marker appearing proves that env reached the exec.
		"UPGRADE_RESTART_HELPER_MARKER="+marker,
	)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("restart helper: %v\n%s", err, output)
	}
	data, err := os.ReadFile(marker)
	if err != nil {
		t.Fatalf("read restart marker: %v", err)
	}
	if !strings.Contains(string(data), "-test.run=^TestRestartIntoUpgradedBinary$") {
		t.Fatalf("re-exec arguments: %q", data)
	}
}

// upgradeTestLinuxExecutable stands in for os.Executable on Linux, where
// /proc/self/exe follows a rename of the running file: once exe has been moved
// to exe.bak, it answers exe.bak.
func upgradeTestLinuxExecutable(exe string) func() (string, error) {
	return func() (string, error) {
		if _, err := os.Stat(exe + ".bak"); err == nil {
			return exe + ".bak", nil
		}
		return exe, nil
	}
}

func TestRunUpgrade(t *testing.T) {
	t.Run("on Linux the restart execs the path that was swapped, not where the running file moved", func(t *testing.T) {
		srv, keys := upgradeTestReleaseServer(t, "v1.2.3", "#!/bin/sh\nexit 0\n")
		dir, err := filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatalf("EvalSymlinks: %v", err)
		}
		exe := filepath.Join(dir, "ocserverd")
		if err := os.WriteFile(exe, []byte("running binary"), 0o755); err != nil {
			t.Fatalf("write old binary: %v", err)
		}
		api := &apiServer{releaseSiteBase: srv.URL, releaseKeys: keys, releasePlatform: upgradeTestReleasePlatform,
			upgradeExecutable: upgradeTestLinuxExecutable(exe), updaterCheckIntervalSecs: 300}
		upgradeTestKnownRelease(t, api, "v1.2.3")

		version, path, fail := api.runUpgrade(false)

		if fail != nil {
			t.Fatalf("want no failure, got %d %q", fail.status, fail.message)
		}
		if version != "v1.2.3" || path != exe {
			t.Fatalf("result: version=%q path=%q, want path %q", version, path, exe)
		}
		if data, err := os.ReadFile(path); err != nil || string(data) != "#!/bin/sh\nexit 0\n" {
			t.Fatalf("exec target holds %q, %v", data, err)
		}
		if got := upgradeTestDirEntries(t, dir); !reflect.DeepEqual(got, []string{"ocserverd", "ocserverd.bak"}) {
			t.Fatalf("binary directory: %v", got)
		}
	})

	for _, tc := range []struct {
		name, running string
		before        map[string]string
		after         map[string]string
	}{
		{
			name:    "running from ocserverd.bak upgrades the ocserverd beside it",
			running: "ocserverd.bak",
			before:  map[string]string{"ocserverd": "installed, never loaded", "ocserverd.bak": "running binary"},
			after:   map[string]string{"ocserverd": "#!/bin/sh\nexit 0\n", "ocserverd.bak": "installed, never loaded"},
		},
		{
			name:    "running from ocserverd.bak.bak upgrades ocserverd and leaves the chain alone",
			running: "ocserverd.bak.bak",
			before:  map[string]string{"ocserverd": "installed, never loaded", "ocserverd.bak": "older", "ocserverd.bak.bak": "running binary"},
			after:   map[string]string{"ocserverd": "#!/bin/sh\nexit 0\n", "ocserverd.bak": "installed, never loaded", "ocserverd.bak.bak": "running binary"},
		},
		{
			name:    "running from ocserverd.bak with no ocserverd installs it and keeps the running file",
			running: "ocserverd.bak",
			before:  map[string]string{"ocserverd.bak": "running binary"},
			after:   map[string]string{"ocserverd": "#!/bin/sh\nexit 0\n", "ocserverd.bak": "running binary"},
		},
		{
			name:    "a binary with another name is upgraded in place",
			running: "ocserverd-dev",
			before:  map[string]string{"ocserverd-dev": "running binary"},
			after:   map[string]string{"ocserverd-dev": "#!/bin/sh\nexit 0\n", "ocserverd-dev.bak": "running binary"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv, keys := upgradeTestReleaseServer(t, "v1.2.3", "#!/bin/sh\nexit 0\n")
			dir, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil {
				t.Fatalf("EvalSymlinks: %v", err)
			}
			for name, body := range tc.before {
				if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o755); err != nil {
					t.Fatalf("write %s: %v", name, err)
				}
			}
			running := filepath.Join(dir, tc.running)
			api := &apiServer{releaseSiteBase: srv.URL, releaseKeys: keys, releasePlatform: upgradeTestReleasePlatform,
				upgradeExecutable: func() (string, error) { return running, nil }, updaterCheckIntervalSecs: 300}
			upgradeTestKnownRelease(t, api, "v1.2.3")

			version, path, fail := api.runUpgrade(false)

			if fail != nil {
				t.Fatalf("want no failure, got %d %q", fail.status, fail.message)
			}
			wantPath := filepath.Join(dir, "ocserverd")
			if tc.running == "ocserverd-dev" {
				wantPath = running
			}
			if version != "v1.2.3" || path != wantPath {
				t.Fatalf("result: version=%q path=%q, want path %q", version, path, wantPath)
			}
			got := map[string]string{}
			for _, name := range upgradeTestDirEntries(t, dir) {
				data, err := os.ReadFile(filepath.Join(dir, name))
				if err != nil {
					t.Fatalf("read %s: %v", name, err)
				}
				got[name] = string(data)
			}
			if !reflect.DeepEqual(got, tc.after) {
				t.Fatalf("binary directory:\n got %q\nwant %q", got, tc.after)
			}
		})
	}

	srv, keys := upgradeTestReleaseServer(t, "v1.2.3", "#!/bin/sh\nexit 0\n")
	dir := t.TempDir()
	exe := filepath.Join(dir, "ocserverd")
	if err := os.WriteFile(exe, []byte("running binary"), 0o755); err != nil {
		t.Fatalf("write old binary: %v", err)
	}
	api := &apiServer{releaseSiteBase: srv.URL, releaseKeys: keys, releasePlatform: upgradeTestReleasePlatform, upgradeExeOverride: exe, updaterCheckIntervalSecs: 300}
	upgradeTestKnownRelease(t, api, "v1.2.3")

	version, path, fail := api.runUpgrade(false)

	if fail != nil {
		t.Fatalf("want no failure, got %d %q", fail.status, fail.message)
	}
	if version != "v1.2.3" || path != exe {
		t.Fatalf("result: version=%q path=%q", version, path)
	}
}

func TestUpgradeTargetFromLeftover(t *testing.T) {
	for _, tc := range []struct{ running, want string }{
		{"/home/u/.officraft/bin/ocserverd", "/home/u/.officraft/bin/ocserverd"},
		{"/home/u/.officraft/bin/ocserverd.bak", "/home/u/.officraft/bin/ocserverd"},
		{"/home/u/.officraft-lab/bin/ocserverd.bak.bak.bak", "/home/u/.officraft-lab/bin/ocserverd"},
		{"/home/u/src/ocserverd-dev", "/home/u/src/ocserverd-dev"},
		{"/home/u/src/ocserverd.backup", "/home/u/src/ocserverd.backup"},
		{"/home/u/src/ocserverd.bak.old", "/home/u/src/ocserverd.bak.old"},
		{"/home/u/src/myocserverd.bak", "/home/u/src/myocserverd.bak"},
	} {
		running := tc.running
		api := &apiServer{upgradeExecutable: func() (string, error) { return running, nil }}
		got, err := api.upgradeTargetPath()
		if err != nil || got != tc.want {
			t.Errorf("running %q: target %q, %v; want %q", tc.running, got, err, tc.want)
		}
	}
}

func TestScheduleUpgradeRestart(t *testing.T) {
	t.Run("the restart seam runs under the shutdown marker with the handoff env, and the marker is cleared when it returns", func(t *testing.T) {
		called := make(chan string, 1)
		api := &apiServer{}
		var gotEnv []string
		api.upgradeRestart = func(path string, env []string) {
			if !api.stationShuttingDown.Load() {
				t.Errorf("restart seam ran before shutdown marker was set")
			}
			gotEnv = env
			called <- path
		}
		t.Setenv(upgradeHandoffEnvKey, "stale v0.0.1")

		api.scheduleUpgradeRestart("/tmp/ocserverd", "v1.2.3")
		select {
		case got := <-called:
			if got != "/tmp/ocserverd" {
				t.Fatalf("restart path: %q", got)
			}
			var handoffs []string
			for _, kv := range gotEnv {
				if strings.HasPrefix(kv, upgradeHandoffEnvKey+"=") {
					handoffs = append(handoffs, kv)
				}
			}
			if want := []string{upgradeHandoffEnvKey + "=" + appVersion + " v1.2.3"}; !reflect.DeepEqual(handoffs, want) {
				t.Fatalf("handoff env: %v, want %v", handoffs, want)
			}
		case <-time.After(time.Second):
			t.Fatal("restart seam was not called")
		}
		if api.stationShuttingDown.Load() {
			t.Fatal("shutdown marker was not cleared after restart seam returned")
		}
	})

	t.Run("a session that ends with the old process has everything it reported banked", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		infraTestReportCost(t, h, agent, 4)
		api.onLastDisconnect("kip")
		infraTestReportCost(t, h, agent, 7)
		restarted := make(chan struct{})
		api.upgradeRestart = func(string, []string) { close(restarted) }

		api.scheduleUpgradeRestart("/tmp/ocserverd", "v1.2.3")

		select {
		case <-restarted:
		case <-time.After(5 * time.Second):
			t.Fatal("the restart seam never ran")
		}
		_, h, _, _ = apiTestStackOn(t, d, true)
		want := apiTestMonitoringSession("kip", "Kip", "")
		want["banked_cost"] = 7
		apiWantBody(t, apiTestSession(t, h, owner, "kip"), want)
	})
}

func TestHandleUpgradeApiUpdateUpgradePost(t *testing.T) {
	t.Run("a trigger with no newer release known answers 409", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/update/upgrade", owner, "")

		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict",
			"no newer release is known — the running build is the latest published on GitHub (use Check for updates to re-check)")
		dashboard.wantFrames()
	})

	t.Run("a trigger while an upgrade is already running answers 409", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		upgradeTestKnownRelease(t, api, "v9.9.9")
		api.upgradeMu.Lock()
		defer api.upgradeMu.Unlock()
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/update/upgrade", owner, "")

		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict", "an upgrade is already in progress")
		dashboard.wantFrames()
	})

	t.Run("a trigger that cannot reach GitHub answers 502 and leaves the binary alone", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dir := t.TempDir()
		exe := filepath.Join(dir, "ocserverd")
		if err := os.WriteFile(exe, []byte("running binary"), 0o755); err != nil {
			t.Fatalf("write: %v", err)
		}
		api.upgradeExeOverride = exe
		api.releaseSiteBase = "http://127.0.0.1:1"
		upgradeTestKnownRelease(t, api, "v9.9.9")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/update/upgrade", owner, "")

		if status != 502 {
			t.Fatalf("want 502, got %d (%v)", status, data)
		}
		apiWantError(t, data, "internal_error",
			"cannot reach GitHub to pin the release — nothing was changed: "+
				`Get "http://127.0.0.1:1/pkyosx/OffiCraft/releases/latest": `+
				"dial tcp 127.0.0.1:1: connect: connection refused")
		if got := upgradeTestDirEntries(t, dir); !reflect.DeepEqual(got, []string{"ocserverd"}) {
			t.Fatalf("binary directory: %v", got)
		}
		data0, err := os.ReadFile(exe)
		if err != nil {
			t.Fatalf("read: %v", err)
		}
		if string(data0) != "running binary" {
			t.Fatalf("binary: %q", data0)
		}
		dashboard.wantFrames()
	})

	t.Run("a well-formed POST /api/update/upgrade answers 200 after the swap lands", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		srv, keys := upgradeTestReleaseServer(t, "v1.2.3", "#!/bin/sh\nexit 0\n")
		dir := t.TempDir()
		exe := filepath.Join(dir, "ocserverd")
		if err := os.WriteFile(exe, []byte("running binary"), 0o755); err != nil {
			t.Fatalf("write old binary: %v", err)
		}
		api.releaseSiteBase = srv.URL
		api.releaseKeys = keys
		api.releasePlatform = upgradeTestReleasePlatform
		api.upgradeExeOverride = exe
		upgradeTestKnownRelease(t, api, "v1.2.3")
		restarted := make(chan string, 1)
		api.upgradeRestart = func(path string, _ []string) { restarted <- path }
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/update/upgrade", owner, "")

		if status != http.StatusOK {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"status":         "restarting",
			"target_version": "v1.2.3",
		})
		select {
		case got := <-restarted:
			if got != exe {
				t.Fatalf("restart path: %q", got)
			}
		case <-time.After(time.Second):
			t.Fatal("restart seam was not called")
		}
		dashboard.wantFrames()
	})

	for _, tc := range signedReleaseCases {
		t.Run(tc.name, func(t *testing.T) {
			st := newSignedUpdateStation(t, "en")
			st.site.publish("v1.2.3", tc.assets(t, st, upgradeTestServerTarball(t, upgradeTestNewBinary)))

			status, data := st.clickUpgrade(t)

			if tc.message == "" {
				if status != http.StatusOK {
					t.Fatalf("want 200, got %d (%v)", status, data)
				}
				apiWantBody(t, data, map[string]any{"status": "restarting", "target_version": "v1.2.3"})
				<-st.restarted
			} else {
				if status != http.StatusBadGateway {
					t.Fatalf("want 502, got %d (%v)", status, data)
				}
				apiWantError(t, data, "internal_error", strings.ReplaceAll(tc.message, "{site}", st.site.URL))
			}
			st.wantBinary(t, tc.message == "")
			if got := relayedToAssistant(t, st.d); len(got) != 0 {
				t.Errorf("a click the page already answered also sent %q", got)
			}
		})
	}

	t.Run("a station displayed in Chinese says in Chinese that the signature is missing or does not hold", func(t *testing.T) {
		st := newSignedUpdateStation(t, "zh")
		_, data := st.clickUpgrade(t)
		apiWantError(t, data, "internal_error", upgradeTestMissingZH)

		good := upgradeTestServerTarball(t, upgradeTestNewBinary)
		st.site.publish("v1.2.3", signedRelease(t, signedfilestest.NewSigner(t), "v1.2.3", good, good))
		_, data = st.clickUpgrade(t)
		apiWantError(t, data, "internal_error", upgradeTestBadZH)
		st.wantBinary(t, false)
	})

	t.Run("a station that was given no keys of its own accepts only OffiCraft's", func(t *testing.T) {
		st := newSignedUpdateStation(t, "en")
		st.api.releaseKeys = newAPIServer(st.d, NewHub(), st.api.keys, 3600, "../..").releaseKeys
		good := upgradeTestServerTarball(t, upgradeTestNewBinary)
		st.site.publish("v1.2.3", signedRelease(t, st.ours, "v1.2.3", good, good))

		_, data := st.clickUpgrade(t)

		apiWantError(t, data, "internal_error", upgradeTestBadEN)
		if !reflect.DeepEqual(st.api.releaseKeys, shared.ReleaseKeys) || len(shared.ReleaseKeys) != 2 {
			t.Error("the station does not trust the main and the spare release key")
		}
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)
		status, data := apiJSON(t, h, "POST", "/api/update/upgrade", "", "")
		if status != http.StatusUnauthorized {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
	})

	t.Run("a plain authenticated agent answers 403", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		status, data := apiJSON(t, h, "POST", "/api/update/upgrade", agent, "")
		if status != http.StatusForbidden {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
	})

	t.Run("the POST path reaches the upgrade handler and returns its domain conflict", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		status, data := apiJSON(t, h, "POST", "/api/update/upgrade", owner, "")
		if status != http.StatusConflict {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict",
			"no newer release is known — the running build is the latest published on GitHub (use Check for updates to re-check)")
	})

	t.Run("an ignored request body does not change the latest-release conflict", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/update/upgrade", owner, "{{{")
		if status != http.StatusConflict {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict",
			"no newer release is known — the running build is the latest published on GitHub (use Check for updates to re-check)")
	})
}

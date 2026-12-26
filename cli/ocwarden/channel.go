package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math/big"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"shared"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/coder/websocket"
)

// The channel client is duplicated in each Go module that needs it (modules
// share no code: frontend/channelwasm/main.go, channel_join.go here); keep the
// wire facts in step with server/ocserverd/channel_gateway.go.
const (
	channelPath         = "/api/channel"
	channelKeyPath      = "/api/machines/channel-key"
	channelOffEnv       = "OC_CHANNEL" // "off" keeps this warden on the direct connection
	localSecretEnv      = "OC_LOCAL_SECRET"
	localSecretHeader   = "X-OC-Local-Secret"
	channelKeyFile      = "channel-client.key"
	channelServerFile   = "channel-server.pub"
	channelSecretFile   = "channel-local.secret"
	channelPortFile     = "channel-local.port"
	channelRevokedFile  = "channel-revoked" // present until `ocwarden install` runs again
	channelLockFile     = "channel.lock"
	channelDialTimeout  = 15 * time.Second
	channelPingInterval = 20 * time.Second
	channelPingTimeout  = 15 * time.Second
)

var errServerIdentityMismatch = errors.New("server identity mismatch: the station presented a key different from the one this machine remembers; " +
	"refusing to talk to it. If the station key was deliberately replaced, reinstall this machine with a fresh install command")

// channelState is what this machine remembers: its own private key (never
// leaves the machine) and the station key it pins.
type channelState struct {
	dir       string
	key       *ecdsa.PrivateKey
	cert      tls.Certificate
	spki      []byte
	serverKey []byte // nil until joined
}

func channelDirFor(env func(string) string) string {
	p := tokfilePath(env)
	if p == "" {
		return ""
	}
	return filepath.Dir(p)
}

func loadChannelState(dir string) (*channelState, error) {
	st := &channelState{dir: dir}
	keyPath := filepath.Join(dir, channelKeyFile)
	raw, err := os.ReadFile(keyPath)
	if errors.Is(err, fs.ErrNotExist) {
		// A key minted now would not be the one the station registered.
		if channelJoined(dir) {
			return nil, fmt.Errorf("%s is missing although %s is present", keyPath, channelServerFile)
		}
		raw, err = createChannelKey(keyPath)
	}
	if err != nil {
		return nil, err
	}
	ec, err := parseChannelKey(raw)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", keyPath, err)
	}
	st.key = ec
	if st.spki, err = x509.MarshalPKIXPublicKey(&ec.PublicKey); err != nil {
		return nil, err
	}
	if st.cert, err = selfSignedCert(ec); err != nil {
		return nil, err
	}
	if b, err := os.ReadFile(filepath.Join(dir, channelServerFile)); err == nil {
		der, derr := base64.StdEncoding.DecodeString(strings.TrimSpace(string(b)))
		if derr != nil {
			return nil, fmt.Errorf("%s: %w", channelServerFile, derr)
		}
		st.serverKey = der
	} else if !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	return st, nil
}

func parseChannelKey(raw []byte) (*ecdsa.PrivateKey, error) {
	block, _ := pem.Decode(raw)
	if block == nil {
		return nil, errors.New("not PEM")
	}
	k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	ec, ok := k.(*ecdsa.PrivateKey)
	if !ok {
		return nil, errors.New("not an ECDSA key")
	}
	return ec, nil
}

// channelKeyFingerprintOnDisk is the SHA-256 (hex) of the public half of the
// key in dir; "" when there is none or it cannot be read.
func channelKeyFingerprintOnDisk(dir string) string {
	raw, err := os.ReadFile(filepath.Join(dir, channelKeyFile))
	if err != nil {
		return ""
	}
	ec, err := parseChannelKey(raw)
	if err != nil {
		return ""
	}
	spki, err := x509.MarshalPKIXPublicKey(&ec.PublicKey)
	if err != nil {
		return ""
	}
	return spkiFingerprint(spki)
}

func spkiFingerprint(spki []byte) string {
	sum := sha256.Sum256(spki)
	return hex.EncodeToString(sum[:])
}

// lockChannelDir serializes the writes to this machine's channel key files
// between a running warden setting a refused key aside and an install writing
// a new key: the old warden must never move the key the install just wrote.
func lockChannelDir(dir string) (func(), error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(filepath.Join(dir, channelLockFile), os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		f.Close()
		return nil, err
	}
	return func() {
		_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
		f.Close()
	}, nil
}

// channelJoined: the remembered station key is the join record. A machine key
// alone is not: a join that failed or conflicted leaves one behind on a
// machine that never used the channel. An unreadable answer counts as joined.
func channelJoined(dir string) bool {
	_, err := os.Lstat(filepath.Join(dir, channelServerFile))
	return !errors.Is(err, fs.ErrNotExist)
}

func createChannelKey(path string) ([]byte, error) {
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	der, err := x509.MarshalPKCS8PrivateKey(k)
	if err != nil {
		return nil, err
	}
	raw := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})
	if err := writeOwnerOnlyExclusive(path, raw); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return os.ReadFile(path)
		}
		return nil, err
	}
	return raw, nil
}

// O_EXCL: a key already on disk is never overwritten — replacing it would
// orphan the registration the station holds for this machine.
func writeOwnerOnlyExclusive(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		os.Remove(path)
		return err
	}
	return f.Close()
}

func selfSignedCert(key *ecdsa.PrivateKey) (tls.Certificate, error) {
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 120))
	if err != nil {
		return tls.Certificate{}, err
	}
	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: "officraft-machine"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(20 * 365 * 24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		return tls.Certificate{}, err
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, nil
}

type joinOutcome int

const (
	joinOK          joinOutcome = iota
	joinUnsupported             // station predates the channel: stay direct
	joinConflict                // refused: another key holds this machine, or its keys were revoked
	joinFailed
)

// join registers this machine's key with its existing credential over the
// connection it already has, and remembers the station key it is told.
func (st *channelState) join(client *http.Client, base, token, label string) (joinOutcome, error) {
	body, _ := json.Marshal(map[string]string{
		"public_key": base64.StdEncoding.EncodeToString(st.spki),
		"label":      label,
	})
	req, err := http.NewRequest(http.MethodPost, base+channelKeyPath, bytes.NewReader(body))
	if err != nil {
		return joinFailed, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", userAgent)
	resp, err := client.Do(req)
	if err != nil {
		return joinFailed, err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusNotFound, http.StatusMethodNotAllowed:
		return joinUnsupported, fmt.Errorf("station has no channel (HTTP %d)", resp.StatusCode)
	case http.StatusConflict:
		return joinConflict, fmt.Errorf("station refused: %s", strings.TrimSpace(string(raw)))
	default:
		return joinFailed, fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	var out struct {
		ServerPublicKey string `json:"server_public_key"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return joinFailed, err
	}
	der, err := base64.StdEncoding.DecodeString(out.ServerPublicKey)
	if err != nil || len(der) == 0 {
		return joinFailed, fmt.Errorf("station answered no usable server_public_key")
	}
	if _, err := x509.ParsePKIXPublicKey(der); err != nil {
		return joinFailed, fmt.Errorf("server_public_key: %w", err)
	}
	if err := writeOwnerOnlyExclusive(filepath.Join(st.dir, channelServerFile),
		[]byte(base64.StdEncoding.EncodeToString(der)+"\n")); err != nil && !errors.Is(err, fs.ErrExist) {
		return joinFailed, err
	}
	st.serverKey = der
	return joinOK, nil
}

func (st *channelState) tlsConfig() *tls.Config {
	pinned := st.serverKey
	return &tls.Config{
		MinVersion:         tls.VersionTLS13,
		MaxVersion:         tls.VersionTLS13,
		InsecureSkipVerify: true, // replaced by the full-key comparison below; no CA is involved
		NextProtos:         []string{"http/1.1"},
		ServerName:         shared.ChannelServerName,
		Certificates:       []tls.Certificate{st.cert},
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 || !bytes.Equal(cs.PeerCertificates[0].RawSubjectPublicKeyInfo, pinned) {
				return errServerIdentityMismatch
			}
			return nil
		},
	}
}

type channelDialer struct {
	wsURL  string
	remote string // host:port the station's URL names
	conf   *tls.Config
	logf   func(string, ...any)
	dir    string // where this machine's channel files live; "" = never set them aside
	spki   []byte // the public half of the key this dialer presents

	mu       sync.Mutex
	lastErr  string
	lastNote time.Time
	// down, once set, is every later dial's answer; the station is not tried.
	down error
}

const rejoinAdvice = "To rejoin, run a new install command from the console on this machine; it joins with a new key. " +
	"For a machine still listed under Monitor › Machines, choose Install in its menu (Reinstall while it is online); for a machine deleted from " +
	"the console, add it again there (Add machine / onboard) and run the install command that comes with it"

const channelKeyRefusedCauses = "the machine was deleted in the console, its key was replaced by a newer install, " +
	"its key was reset on the server host (`ocserverd channel-browser-reset --all`), or the station's database no longer has it"

var errChannelKeyRefused = errors.New("the station no longer accepts this machine's channel key (" + channelKeyRefusedCauses +
	"); reinstall the warden on this machine to rejoin")

// isChannelKeyRefused may only judge an error read after the handshake
// completed: before that, whoever relays the WebSocket can send this alert,
// and the station's own refusal always comes later (TLS 1.3 lets the client
// finish first). Matched by type, not text: a WebSocket close reason is text
// the relay writes.
func isChannelKeyRefused(err error) bool {
	var op *net.OpError
	// crypto/tls exports no type for a received alert; this is its fixed text.
	return errors.As(err, &op) && op.Op == "remote error" && op.Err != nil && op.Err.Error() == "tls: bad certificate"
}

// keyRefused sets the refused key aside once, so it is never presented again,
// and leaves a mark that keeps a restarted warden offline instead of minting a
// new key under the old credential: only `ocwarden install` clears it. When a
// newer install has already put another key on disk, this warden only stops.
func (d *channelDialer) keyRefused() {
	d.mu.Lock()
	first := d.down == nil
	if first {
		d.down = errChannelKeyRefused
	}
	d.mu.Unlock()
	if !first {
		return
	}
	logf := d.logf
	if logf == nil {
		logf = func(string, ...any) {}
	}
	if d.dir != "" && len(d.spki) > 0 {
		if replaced, err := setAsideRevokedChannelKey(d.dir, d.spki, time.Now()); err == nil && replaced {
			logf("[ocwarden] channel: the station refused the channel key this warden started with; this machine " +
				"already has a newer key on disk (a newer install wrote it). This warden stops using the channel and " +
				"leaves that key alone; the warden that install starts uses it")
			return
		} else if err != nil {
			defer logf("[ocwarden] channel: could not set the refused key aside: %v", err)
		}
	}
	logf("[ocwarden] channel: the station refused this machine's channel key: it no longer accepts it (" + channelKeyRefusedCauses + "). " +
		"This warden no longer reaches the station and stays offline, also after a restart, until this machine is reinstalled. " +
		rejoinAdvice)
}

// Tests pause the warden and the install here, at the end of each one's work
// and before it lets go of the directory lock, to check that the lock covers
// everything from the comparison or first write up to that point.
var (
	refusedKeySetAsideBeforeUnlock = func() {}
	joinedKeyWrittenBeforeUnlock   = func() {}
)

// setAsideRevokedChannelKey moves the refused key aside, and marks which key
// it was, only while the key on disk is still the refused one; replaced: the
// key on disk is another one, left untouched. The mark is written before the
// key files move: with the files moved and no mark, a restarted warden would
// take the machine for one that never joined and mint a new key under the old
// credential.
func setAsideRevokedChannelKey(dir string, refusedSPKI []byte, now time.Time) (replaced bool, err error) {
	unlock, err := lockChannelDir(dir)
	if err != nil {
		return false, err
	}
	defer unlock()
	refused := spkiFingerprint(refusedSPKI)
	if onDisk := channelKeyFingerprintOnDisk(dir); onDisk != "" && onDisk != refused {
		return true, nil
	}
	mark := now.UTC().Format(time.RFC3339) + "\nkey " + refused + "\n"
	if err := os.WriteFile(filepath.Join(dir, channelRevokedFile), []byte(mark), 0o600); err != nil {
		return false, err
	}
	suffix := ".revoked-" + now.UTC().Format("20060102T150405Z")
	for _, name := range []string{channelKeyFile, channelServerFile} {
		p := filepath.Join(dir, name)
		if err := os.Rename(p, p+suffix); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return false, err
		}
	}
	refusedKeySetAsideBeforeUnlock()
	return false, nil
}

// revokedMarkIsStale: the mark names the key that was refused, and the key now
// on disk is another one (a later install wrote it). A mark that names no key
// (written by an earlier version) or a key that cannot be read keeps the mark.
func revokedMarkIsStale(dir string) bool {
	raw, err := os.ReadFile(filepath.Join(dir, channelRevokedFile))
	if err != nil {
		return false
	}
	refused := ""
	for _, line := range strings.Split(string(raw), "\n") {
		if v, ok := strings.CutPrefix(line, "key "); ok {
			refused = strings.TrimSpace(v)
		}
	}
	onDisk := channelKeyFingerprintOnDisk(dir)
	return refused != "" && onDisk != "" && onDisk != refused
}

func (d *channelDialer) downErr() error {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.down
}

// refusalWatch wraps only connections whose handshake completed.
type refusalWatch struct {
	net.Conn
	d *channelDialer
}

func (c refusalWatch) Read(b []byte) (int, error) {
	n, err := c.Conn.Read(b)
	if isChannelKeyRefused(err) {
		c.d.keyRefused()
	}
	return n, err
}

func newChannelDialer(base string, st *channelState, logf func(string, ...any)) (*channelDialer, error) {
	u, err := url.Parse(base)
	if err != nil {
		return nil, err
	}
	wsURL, err := channelWebSocketURL(u)
	if err != nil {
		return nil, fmt.Errorf("station base %q: %w", base, err)
	}
	return &channelDialer{wsURL: wsURL, remote: hostPortOf(u), conf: st.tlsConfig(), logf: logf, dir: st.dir, spki: st.spki}, nil
}

func channelWebSocketURL(u *url.URL) (string, error) {
	ws := *u
	switch u.Scheme {
	case "http":
		ws.Scheme = "ws"
	case "https":
		ws.Scheme = "wss"
	default:
		return "", errors.New("no http(s) scheme")
	}
	ws.Path, ws.RawPath, ws.RawQuery = channelPath, "", ""
	return ws.String(), nil
}

func hostPortOf(u *url.URL) string {
	port := u.Port()
	if port == "" {
		port = "80"
		if u.Scheme == "https" {
			port = "443"
		}
	}
	return net.JoinHostPort(u.Hostname(), port)
}

func (d *channelDialer) dial(ctx context.Context) (net.Conn, error) {
	if err := d.downErr(); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, channelDialTimeout)
	defer cancel()
	// The WebSocket itself goes out over a plain transport: it must never be
	// routed back into the channel.
	c, resp, err := websocket.Dial(ctx, d.wsURL, &websocket.DialOptions{HTTPClient: directHTTPClient})
	if err != nil {
		code := 0
		if resp != nil {
			code = resp.StatusCode
		}
		return nil, d.note(fmt.Errorf("encrypted channel unavailable (websocket HTTP %d): %w", code, err))
	}
	// No SetReadLimit: NetConn resets it to unlimited. Memory stays bounded
	// anyway: NetConn streams each frame into tls.Conn, which reads one record
	// at a time and refuses a record over 16 KiB.
	wsCtx, wsCancel := context.WithCancel(context.Background())
	go func() {
		t := time.NewTicker(channelPingInterval)
		defer t.Stop()
		for {
			select {
			case <-wsCtx.Done():
				return
			case <-t.C:
			}
			pctx, pcancel := context.WithTimeout(wsCtx, channelPingTimeout)
			err := c.Ping(pctx)
			pcancel()
			if err != nil {
				wsCancel()
				c.CloseNow()
				return
			}
		}
	}()
	nc := &cancelOnClose{Conn: websocket.NetConn(wsCtx, c, websocket.MessageBinary), cancel: wsCancel}
	tc := tls.Client(nc, d.conf)
	if err := tc.HandshakeContext(ctx); err != nil {
		tc.Close()
		if errors.Is(err, errServerIdentityMismatch) {
			return nil, d.note(errServerIdentityMismatch)
		}
		var op *net.OpError
		if errors.As(err, &op) && op.Op == "remote error" {
			// Not the station's verdict (see isChannelKeyRefused): keep the key.
			return nil, d.note(fmt.Errorf("encrypted channel handshake failed: %w; "+
				"refused before the station proved who it is, so this machine keeps its key and retries", err))
		}
		return nil, d.note(fmt.Errorf("encrypted channel handshake failed: %w", err))
	}
	return refusalWatch{Conn: tc, d: d}, nil
}

// note logs a channel failure once per distinct message per minute, so a
// station that is down does not flood the log while every caller retries.
func (d *channelDialer) note(err error) error {
	d.mu.Lock()
	msg := err.Error()
	loud := msg != d.lastErr || time.Since(d.lastNote) > time.Minute
	if loud {
		d.lastErr, d.lastNote = msg, time.Now()
	}
	d.mu.Unlock()
	if loud && d.logf != nil {
		d.logf("[ocwarden] channel: %v (no direct fallback)", err)
	}
	return err
}

type cancelOnClose struct {
	net.Conn
	cancel context.CancelFunc
}

func (c *cancelOnClose) Close() error {
	c.cancel()
	return c.Conn.Close()
}

// directHTTPClient is the one client that talks to the station without the
// channel: the WebSocket under the channel and the join before it.
var directHTTPClient = &http.Client{Transport: &http.Transport{
	Proxy:               http.ProxyFromEnvironment,
	DialContext:         (&net.Dialer{Timeout: channelDialTimeout, KeepAlive: 15 * time.Second}).DialContext,
	TLSHandshakeTimeout: channelDialTimeout,
}}

// route makes t send every connection to the station through the channel.
// Other hosts keep their ordinary dial (none are expected). For an http://
// base the transport speaks plain HTTP/1.1 over the already-encrypted conn.
func (d *channelDialer) route(t *http.Transport) {
	plain := (&net.Dialer{Timeout: channelDialTimeout}).DialContext
	t.Proxy = nil
	t.ForceAttemptHTTP2 = false
	t.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		if addr == d.remote {
			return d.dial(ctx)
		}
		return plain(ctx, network, addr)
	}
	t.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		if addr == d.remote {
			conn, err := d.dial(ctx)
			return conn, err
		}
		return nil, fmt.Errorf("ocwarden: unexpected TLS dial to %s", addr)
	}
}

// localEntry is the loopback-only listener members talk to. It forwards to
// the station through the channel and never adds the warden's own credential.
type localEntry struct {
	port   int
	secret string
	proxy  *httputil.ReverseProxy
	ln     net.Listener
	srv    *http.Server
	creds  *memberCredSwap
	// wardenSub is this machine's id; a member token is never refreshed under it.
	wardenSub string
}

// The previous warden can hold the remembered port for a moment after launchd
// starts this one. Moving to another port at once would cut off every running member
// until it is restarted, so the warden first waits this long for the port.
var (
	rememberedPortWait  = 30 * time.Second
	rememberedPortRetry = 100 * time.Millisecond
)

func listenOnRememberedPort(port int, logf func(string, ...any)) (net.Listener, error) {
	addr := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	deadline := time.Now().Add(rememberedPortWait)
	for waiting := false; ; time.Sleep(rememberedPortRetry) {
		ln, err := net.Listen("tcp", addr)
		if !errors.Is(err, syscall.EADDRINUSE) || time.Now().After(deadline) {
			return ln, err
		}
		if !waiting {
			waiting = true
			logf("[ocwarden] local entry: remembered port %d is in use; waiting up to %s for it", port, rememberedPortWait)
		}
	}
}

func newLocalEntry(dir, stationBase, agentHome string, d *channelDialer, logf func(string, ...any)) (*localEntry, error) {
	secret, err := loadOrCreateLocalSecret(filepath.Join(dir, channelSecretFile))
	if err != nil {
		return nil, err
	}
	// The port is remembered: members spawned earlier keep their OC_BASE
	// across a warden restart (self-update execs in place).
	portPath := filepath.Join(dir, channelPortFile)
	want := 0
	if b, err := os.ReadFile(portPath); err == nil {
		want, _ = strconv.Atoi(strings.TrimSpace(string(b)))
	}
	ln, err := listenOnRememberedPort(want, logf)
	if err != nil && want != 0 {
		logf("[ocwarden] local entry: remembered port %d is taken (%v); members started before this restart lose their connection until restarted", want, err)
		ln, err = net.Listen("tcp", "127.0.0.1:0")
	}
	if err != nil {
		return nil, err
	}
	port := ln.Addr().(*net.TCPAddr).Port
	if port != want {
		_ = os.WriteFile(portPath, []byte(strconv.Itoa(port)+"\n"), 0o600)
	}
	target, err := url.Parse(stationBase)
	if err != nil {
		ln.Close()
		return nil, err
	}
	tr := &http.Transport{MaxIdleConnsPerHost: 16, IdleConnTimeout: 5 * time.Minute, DisableCompression: true}
	d.route(tr)
	e := &localEntry{port: port, secret: secret, ln: ln}
	issueClient := &http.Client{Transport: tr, Timeout: credIssueTimeout}
	e.creds = newMemberCredSwap(func() string { return e.wardenSub }, memberTokenOnRecord(agentHome),
		func(ctx context.Context, memberID string) (string, error) {
			return issueChannelCredential(ctx, issueClient, stationBase, channelMemberCredentialPath,
				map[string]string{"member_id": memberID})
		}, logf)
	e.proxy = &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			pr.Out.Header.Del(localSecretHeader)
		},
		Transport:     e.creds.wrap(tr),
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			// 502, never 401/409: ocagent ends its own session on 409, so a
			// channel outage must read as a network error and be retried.
			http.Error(w, "ocwarden local entry: request NOT sent (encrypted channel unavailable, no direct fallback): "+err.Error(),
				http.StatusBadGateway)
		},
	}
	e.srv = &http.Server{Handler: e, ReadHeaderTimeout: 30 * time.Second}
	go func() { _ = e.srv.Serve(ln) }()
	return e, nil
}

func (e *localEntry) base() string { return "http://127.0.0.1:" + strconv.Itoa(e.port) }

func (e *localEntry) close() { _ = e.srv.Close() }

// launchd kills the anchor when a stop takes longer than 5 seconds, and starts
// the next warden while this one can still be running. That warden needs the
// port, so free it before the rest of the shutdown, which can be slow.
func freeEntryPortOnStop(ctx context.Context, e *localEntry) {
	if e != nil {
		context.AfterFunc(ctx, e.close)
	}
}

// Only the two loopback Host names (a DNS-rebinding page sends its own name),
// no web Origin (a page in a browser on this machine), and the per-machine
// secret members are given at spawn.
func (e *localEntry) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	p := strconv.Itoa(e.port)
	if r.Host != "127.0.0.1:"+p && r.Host != "localhost:"+p {
		http.Error(w, "ocwarden local entry: wrong Host", http.StatusMisdirectedRequest)
		return
	}
	if r.Header.Get("Origin") != "" {
		http.Error(w, "ocwarden local entry: web pages may not use this entry", http.StatusForbidden)
		return
	}
	got := r.Header.Get(localSecretHeader)
	if subtle.ConstantTimeCompare([]byte(got), []byte(e.secret)) != 1 {
		http.Error(w, "ocwarden local entry: missing or wrong "+localSecretHeader, http.StatusForbidden)
		return
	}
	if memberForbiddenPath(r.URL.Path) {
		http.Error(w, "ocwarden local entry: "+r.URL.Path+" is not available to members (it hands out this machine's channel identity)",
			http.StatusForbidden)
		return
	}
	if err := bufferForReplay(r); err != nil {
		http.Error(w, "ocwarden local entry: reading the request body: "+err.Error(), http.StatusBadRequest)
		return
	}
	e.proxy.ServeHTTP(w, r)
}

// The station answers these on the strength of the channel key alone, so a
// member reaching them through the entry would get this machine's credential
// or another member's. The warden's own calls go straight to the channel.
func memberForbiddenPath(p string) bool {
	p = path.Clean("/" + p)
	return p == "/api/channel" || strings.HasPrefix(p, "/api/channel/") || p == "/api/machines/channel-key"
}

// loadOrCreateLocalSecret refuses a secret it did not write the shape of: an
// empty one would let every request through the entry's comparison.
func loadOrCreateLocalSecret(path string) (string, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		raw := make([]byte, 32)
		if _, err := rand.Read(raw); err != nil {
			return "", err
		}
		s := hex.EncodeToString(raw)
		err = writeOwnerOnlyExclusive(path, []byte(s+"\n"))
		if err == nil {
			return s, nil
		}
		if !errors.Is(err, fs.ErrExist) {
			return "", err
		}
		b, err = os.ReadFile(path)
	}
	if err != nil {
		return "", err
	}
	s := strings.TrimSpace(string(b))
	if raw, herr := hex.DecodeString(s); herr != nil || len(raw) != 32 {
		return "", fmt.Errorf("%s is empty or malformed; delete it and restart the warden to make a new one", path)
	}
	return s, nil
}

type channelSetup struct {
	dialer *channelDialer
	entry  *localEntry
	// secretFile is read by the member launch line at exec time, like the
	// token file, so the secret never sits on a command line.
	secretFile string
}

// memberChannel is set once a warden has joined, or when it holds itself
// offline; spawn reads it to point new members at the entry, or, with no entry,
// at an address nothing listens on. Nil = members talk to cfg.Base.
var memberChannel *channelSetup

// setupChannel joins (first time) and brings up the channel. A nil result
// means this warden stays on the direct connection: the station predates the
// channel, this machine's registration conflicts, the join failed, or
// OC_CHANNEL=off. Once a station key is remembered, or the station refused this
// machine's key, there is no direct path for station traffic, even when the
// channel cannot be opened.
func setupChannel(cfg Config, env func(string) string, logf func(string, ...any)) *channelSetup {
	if strings.EqualFold(env(channelOffEnv), "off") {
		logf("[ocwarden] channel: disabled by %s=off; staying on the direct connection", channelOffEnv)
		return nil
	}
	dir := channelDirFor(env)
	if dir == "" || cfg.Token == "" || cfg.Base == "" {
		return nil
	}
	if _, err := os.Stat(filepath.Join(dir, channelRevokedFile)); err == nil && revokedMarkIsStale(dir) {
		logf("[ocwarden] channel: the station refused an earlier key of this machine; a newer install has put " +
			"another key in place, so that refusal no longer applies")
		if err := os.Remove(filepath.Join(dir, channelRevokedFile)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			logf("[ocwarden] channel: could not remove the mark of the earlier refused key: %v", err)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, channelRevokedFile)); err == nil {
		logf("[ocwarden] channel: the station refused this machine's channel key earlier, so this warden stays offline: " +
			"it connects to the station neither directly nor through the channel and sends it no credential. " + rejoinAdvice)
		return holdOffline(cfg, env, dir, errChannelKeyRefused, logf)
	}
	st, err := loadChannelState(dir)
	if err != nil {
		if channelJoined(dir) {
			return channelFilesUnreadable(cfg, env, dir, err, logf)
		}
		logf("[ocwarden] channel: cannot load this machine's key: %v; staying on the direct connection", err)
		return nil
	}
	if st.serverKey == nil {
		host, _ := os.Hostname()
		outcome, err := st.join(directHTTPClient, cfg.Base, cfg.Token, host)
		switch outcome {
		case joinOK:
			logf("[ocwarden] channel: joined; station key remembered in %s", filepath.Join(dir, channelServerFile))
		case joinUnsupported:
			logf("[ocwarden] channel: %v; staying on the direct connection until the station is upgraded", err)
			return nil
		case joinConflict:
			logf("[ocwarden] channel: the station refused to register this machine's key (%v): another key already holds "+
				"this machine, or this machine's keys were revoked. Staying on the direct connection; reinstall this machine "+
				"with a fresh install command", err)
			return nil
		default:
			logf("[ocwarden] channel: join failed (%v); staying on the direct connection, will retry at next start", err)
			return nil
		}
	}
	d, err := newChannelDialer(cfg.Base, st, logf)
	if err != nil {
		down := fmt.Errorf("this machine joined the encrypted channel but cannot open it (%v); not connecting to the station. "+
			"Run a new install command from the console (Monitor › Machines, Install in this machine's menu, Reinstall while it is online) on this machine", err)
		logf("[ocwarden] channel: %v", down)
		return holdOffline(cfg, env, dir, down, logf)
	}
	entry, err := newLocalEntry(dir, cfg.Base, defaultAgentHome(env), d, logf)
	if err != nil {
		// Joined but no local entry: the warden's own traffic still goes
		// through the channel; members get an address nothing listens on
		// (memberBase), as under holdOffline, never the station's.
		logf("[ocwarden] channel: local entry failed: %v; members started now cannot connect: they get an address "+
			"nothing listens on, so none sends its credential to the station directly. This warden itself stays on the "+
			"encrypted channel. Fix the cause and restart the warden to bring the local entry up", err)
	}
	setup := &channelSetup{dialer: d, entry: entry, secretFile: filepath.Join(dir, channelSecretFile)}
	routeWardenTrafficThroughChannel(d)
	installWardenCredSwap(cfg, tokfilePath(env), logf)
	memberChannel = setup
	if entry != nil {
		entry.wardenSub = jwtSub(cfg.Token)
		logf("[ocwarden] channel: local entry %s; new members connect through it", entry.base())
	}
	return setup
}

func channelFilesUnreadable(cfg Config, env func(string) string, dir string, cause error, logf func(string, ...any)) *channelSetup {
	down := fmt.Errorf("this machine joined the encrypted channel but cannot read its channel files (%v); "+
		"not connecting to the station. Restore the file, or run a new install command from the console "+
		"(Monitor › Machines, Install in this machine's menu, Reinstall while it is online) on this machine, then restart the warden", cause)
	logf("[ocwarden] channel: %v", down)
	return holdOffline(cfg, env, dir, down, logf)
}

// holdOffline routes the warden's station traffic into a dialer that always
// fails with down, and points the members it starts at a local entry over the
// same dialer, so neither carries a credential to the station directly.
func holdOffline(cfg Config, env func(string) string, dir string, down error, logf func(string, ...any)) *channelSetup {
	u, _ := url.Parse(cfg.Base)
	if u == nil {
		u = &url.URL{}
	}
	stuck := &channelDialer{remote: hostPortOf(u), logf: logf, down: down}
	routeWardenTrafficThroughChannel(stuck)
	setup := &channelSetup{dialer: stuck, secretFile: filepath.Join(dir, channelSecretFile)}
	if entry, err := newLocalEntry(dir, cfg.Base, defaultAgentHome(env), stuck, logf); err != nil {
		logf("[ocwarden] channel: local entry failed: %v; members started now cannot connect", err)
	} else {
		entry.wardenSub = jwtSub(cfg.Token)
		setup.entry = entry
		logf("[ocwarden] channel: local entry %s; members started now connect to it, and it sends nothing to the station while this warden is offline", entry.base())
	}
	memberChannel = setup
	return setup
}

var sseTransportRoute func(*http.Transport)

var wardenRoundTripWrap func(http.RoundTripper) http.RoundTripper

// installWardenCredSwap is called after the transports are routed, so the
// issue request rides the channel and can never fall back to direct.
func installWardenCredSwap(cfg Config, tokPath string, logf func(string, ...any)) {
	routed := http.DefaultTransport
	issueClient := &http.Client{Transport: routed, Timeout: credIssueTimeout}
	swap := &wardenCredSwap{
		stale: cfg.Token,
		issue: func(ctx context.Context) (string, error) {
			return issueChannelCredential(ctx, issueClient, cfg.Base, channelMachineCredentialPath, nil)
		},
		persist: func(token string) error {
			if tokPath == "" {
				return fmt.Errorf("the token file path does not resolve")
			}
			return osTokfileWriter().write(tokPath, token)
		},
		logf:  logf,
		sleep: time.Sleep,
		now:   time.Now,
	}
	http.DefaultTransport = swap.wrap(routed)
	selfUpdateRequestClient.Transport = swap.wrap(selfUpdateTransport)
	selfUpdateDownloadClient.Transport = swap.wrap(selfUpdateTransport)
	wardenRoundTripWrap = swap.wrap
}

func routeWardenTrafficThroughChannel(d *channelDialer) {
	if t, ok := http.DefaultTransport.(*http.Transport); ok {
		d.route(t)
	}
	d.route(selfUpdateTransport)
	sseTransportRoute = d.route
}

// localSecretRT: the codex sidecar runs as its own process and reads the
// secret from the env. cli/ocagent/localsecret.go is a copy; keep them alike.
type localSecretRT struct {
	next   http.RoundTripper
	secret string
}

func (t localSecretRT) RoundTrip(r *http.Request) (*http.Response, error) {
	if shared.IsLoopbackHost(r.URL.Host) {
		r = r.Clone(r.Context())
		r.Header.Set(localSecretHeader, t.secret)
	}
	return t.next.RoundTrip(r)
}

func withLocalSecretFromEnv(env func(string) string, next http.RoundTripper) http.RoundTripper {
	if s := env(localSecretEnv); s != "" {
		return localSecretRT{next: next, secret: s}
	}
	return next
}

// unreachableMemberBase is where members go when the warden has joined or is
// offline but has no local entry: nothing can listen on port 0, so they fail
// to connect.
const unreachableMemberBase = "http://127.0.0.1:0"

func memberBase(cfg Config) string {
	switch {
	case memberChannel == nil:
		return cfg.Base
	case memberChannel.entry != nil:
		return memberChannel.entry.base()
	default:
		return unreachableMemberBase
	}
}

func memberLocalSecret() string {
	if memberChannel != nil && memberChannel.entry != nil {
		return memberChannel.entry.secret
	}
	return ""
}

// localSecretExport reads the secret file at exec time (the tmux command line
// is visible machine-wide via ps), and only for a member pointed at the entry.
func localSecretExport(base string) []string {
	if memberChannel == nil || memberChannel.entry == nil || base != memberChannel.entry.base() {
		return nil
	}
	return []string{localSecretEnv + `="$(/bin/cat ` + shellQuote(memberChannel.secretFile) + `)"`}
}

func codexMCPHeaders(token, localSecret string) map[string]any {
	h := map[string]any{"Authorization": "Bearer " + token}
	if localSecret != "" {
		h[localSecretHeader] = localSecret
	}
	return h
}

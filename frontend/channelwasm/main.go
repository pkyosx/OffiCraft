//go:build js && wasm

// Command channelwasm is the browser half of the encrypted channel, compiled
// with GOOS=js GOARCH=wasm and run inside the console's service worker
// (frontend/public/sw.js). Same wire as the warden (cli/ocwarden/channel.go):
// a WebSocket to /api/channel carrying TLS 1.3, the server's full public key
// pinned, this browser's key as the client certificate.
//
// The browser key is a non-extractable WebCrypto Ed25519 key; Go holds only a
// handle and signs through crypto.subtle.sign. ECDSA would not work here:
// crypto/tls hands a Signer the SHA-256 digest, and WebCrypto ECDSA only signs
// whole messages.
//
// globalThis.__occhannel:
//
//	load(origin, serverSPKI Uint8Array, privateKey CryptoKey, publicSPKI Uint8Array) -> Promise<true>
//	fetch(method, pathAndQuery, [[k,v],...], body Uint8Array|null) -> Promise<{status, statusText, headers, body: {read, cancel}}>
//	stats() -> {dials, dial_errors, last_dial_ms, last_error}
//	closeIdle() -> Promise<true>
//	join(origin, password, code, label, publicSPKI Uint8Array) -> Promise<{key_id, status, server_public_key, confirmation_code}> (join_js.go)
package main

import (
	"bytes"
	"context"
	"crypto"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"syscall/js"
	"time"

	"github.com/coder/websocket"
)

const (
	channelPath        = "/api/channel"
	channelDialTimeout = 15 * time.Second
	// A new socket through a CDN can take 5-13 s to open, so the page's burst of
	// concurrent requests queues for one of a few kept connections instead of
	// dialing one each. The event stream holds one of them for as long as it is open.
	channelMaxConns = 6
)

var errServerIdentityMismatch = errors.New("server identity mismatch: the station presented a key different from the one this browser remembers")

// ---- JS promise glue -------------------------------------------------------

// await blocks the calling goroutine until p settles. Never call it on the
// goroutine running a js.FuncOf callback, or the event loop deadlocks; every
// exported entry point therefore does its work in `go`. Closing a WebSocket
// waits for the JS onclose event, so it has the same rule.
func await(p js.Value) (js.Value, error) {
	type res struct {
		v   js.Value
		err error
	}
	ch := make(chan res, 1)
	then := js.FuncOf(func(_ js.Value, a []js.Value) any {
		ch <- res{v: arg0(a)}
		return nil
	})
	catch := js.FuncOf(func(_ js.Value, a []js.Value) any {
		msg := "promise rejected"
		if v := arg0(a); v.Truthy() {
			msg = v.Call("toString").String()
		}
		ch <- res{err: errors.New(msg)}
		return nil
	})
	p.Call("then", then, catch)
	r := <-ch
	then.Release()
	catch.Release()
	return r.v, r.err
}

func arg0(a []js.Value) js.Value {
	if len(a) == 0 {
		return js.Undefined()
	}
	return a[0]
}

func promise(fn func() (any, error)) js.Value {
	var exec js.Func
	exec = js.FuncOf(func(_ js.Value, a []js.Value) any {
		resolve, reject := a[0], a[1]
		go func() {
			v, err := fn()
			if err != nil {
				jsErr := js.Global().Get("Error").New(err.Error())
				var hs interface{ HTTPStatus() int }
				if errors.As(err, &hs) {
					jsErr.Set("status", hs.HTTPStatus())
				}
				reject.Invoke(jsErr)
				return
			}
			resolve.Invoke(v)
		}()
		return nil
	})
	p := js.Global().Get("Promise").New(exec)
	exec.Release()
	return p
}

func bytesFromJS(v js.Value) []byte {
	if !v.Truthy() {
		return nil
	}
	if v.InstanceOf(js.Global().Get("ArrayBuffer")) {
		v = js.Global().Get("Uint8Array").New(v)
	}
	b := make([]byte, v.Get("byteLength").Int())
	js.CopyBytesToGo(b, v)
	return b
}

func bytesToJS(b []byte) js.Value {
	u := js.Global().Get("Uint8Array").New(len(b))
	js.CopyBytesToJS(u, b)
	return u
}

// ---- WebCrypto-backed crypto.Signer ---------------------------------------

type webSigner struct {
	key js.Value
	pub ed25519.PublicKey
}

func (s webSigner) Public() crypto.PublicKey { return s.pub }

func (s webSigner) Sign(_ io.Reader, msg []byte, opts crypto.SignerOpts) ([]byte, error) {
	if opts != nil && opts.HashFunc() != 0 {
		return nil, fmt.Errorf("webcrypto Ed25519 signer: pre-hashed input (%v) not supported", opts.HashFunc())
	}
	v, err := await(js.Global().Get("crypto").Get("subtle").Call("sign", "Ed25519", s.key, bytesToJS(msg)))
	if err != nil {
		return nil, fmt.Errorf("webcrypto sign: %w", err)
	}
	sig := bytesFromJS(v)
	if len(sig) != ed25519.SignatureSize {
		return nil, fmt.Errorf("webcrypto sign: unexpected signature length %d", len(sig))
	}
	return sig, nil
}

func newSigner(key js.Value, spki []byte) (webSigner, error) {
	pub, err := x509.ParsePKIXPublicKey(spki)
	if err != nil {
		return webSigner{}, fmt.Errorf("browser public key: %w", err)
	}
	ed, ok := pub.(ed25519.PublicKey)
	if !ok {
		return webSigner{}, errors.New("browser key must be Ed25519")
	}
	if key.Get("extractable").Bool() {
		return webSigner{}, errors.New("refusing an extractable browser key")
	}
	return webSigner{key: key, pub: ed}, nil
}

func clientCert(s webSigner) (tls.Certificate, error) {
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 120))
	if err != nil {
		return tls.Certificate{}, err
	}
	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: "officraft-browser"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(20 * 365 * 24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, s.pub, s)
	if err != nil {
		return tls.Certificate{}, err
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: s}, nil
}

// ---- the layer -------------------------------------------------------------

type layer struct {
	mu   sync.Mutex
	tr   *http.Transport
	host string // the page's host: handlers such as passkeys read r.Host

	dials, dialErrs atomic.Int64
	lastDialMS      atomic.Int64
	lastErr         atomic.Value // string
}

func wsURLFor(origin string) (string, error) {
	switch {
	case strings.HasPrefix(origin, "https://"):
		return "wss://" + strings.TrimPrefix(origin, "https://") + channelPath, nil
	case strings.HasPrefix(origin, "http://"):
		return "ws://" + strings.TrimPrefix(origin, "http://") + channelPath, nil
	}
	return "", fmt.Errorf("origin %q has no http(s) scheme", origin)
}

func (l *layer) load(origin string, serverSPKI []byte, s webSigner) error {
	wsURL, err := wsURLFor(origin)
	if err != nil {
		return err
	}
	if _, err := x509.ParsePKIXPublicKey(serverSPKI); err != nil {
		return fmt.Errorf("pinned server key: %w", err)
	}
	cert, err := clientCert(s)
	if err != nil {
		return fmt.Errorf("browser certificate: %w", err)
	}
	conf := &tls.Config{
		MinVersion:         tls.VersionTLS13,
		MaxVersion:         tls.VersionTLS13,
		InsecureSkipVerify: true, // replaced by the full-key comparison below; no CA is involved
		NextProtos:         []string{"http/1.1"},
		ServerName:         "officraft-station",
		Certificates:       []tls.Certificate{cert},
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 || !bytes.Equal(cs.PeerCertificates[0].RawSubjectPublicKeyInfo, serverSPKI) {
				return errServerIdentityMismatch
			}
			return nil
		},
	}
	tr := &http.Transport{
		DialTLSContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			t0 := time.Now()
			c, err := l.dial(ctx, wsURL, conf)
			if err != nil {
				l.dialErrs.Add(1)
				l.lastErr.Store(err.Error())
				return nil, err
			}
			l.dials.Add(1)
			l.lastDialMS.Store(time.Since(t0).Milliseconds())
			return c, nil
		},
		ForceAttemptHTTP2:  false,
		DisableCompression: true,
		// A tunnel that died silently (no close frame) would otherwise hang a
		// request forever. The event stream sends its headers at once.
		ResponseHeaderTimeout: 60 * time.Second,
		IdleConnTimeout:       5 * time.Minute,
		MaxIdleConnsPerHost:   channelMaxConns,
		MaxConnsPerHost:       channelMaxConns,
	}
	l.mu.Lock()
	if l.tr != nil {
		old := l.tr
		go old.CloseIdleConnections()
	}
	l.tr = tr
	l.host = strings.SplitN(strings.SplitN(origin, "://", 2)[1], "/", 2)[0]
	l.mu.Unlock()
	return nil
}

func (l *layer) dial(ctx context.Context, wsURL string, conf *tls.Config) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(ctx, channelDialTimeout)
	defer cancel()
	c, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		return nil, fmt.Errorf("encrypted channel unavailable (websocket): %w", err)
	}
	// No SetReadLimit: NetConn resets it to unlimited, and here the browser has
	// already buffered each whole message before Go sees it. The server writes
	// one TLS record (at most ~16 KiB) per message.
	tc := tls.Client(websocket.NetConn(context.Background(), c, websocket.MessageBinary), conf)
	if err := tc.HandshakeContext(ctx); err != nil {
		go tc.Close()
		if errors.Is(err, errServerIdentityMismatch) {
			return nil, errServerIdentityMismatch
		}
		return nil, fmt.Errorf("encrypted channel handshake failed: %w", err)
	}
	// No client-side ping: in the browser build Ping returns nil without
	// sending anything (the WebSocket API cannot send pings). The server pings
	// every connection every 20 s and the browser answers by itself, which
	// keeps a proxy's idle timeout from dropping it and lets the server close a
	// dead one. Here a dead connection shows up as a read or write error on
	// the TLS stream (or ResponseHeaderTimeout), and the transport drops it.
	return tc, nil
}

func (l *layer) transport() (*http.Transport, string, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.tr == nil {
		return nil, "", errors.New("this browser has not joined the encrypted channel")
	}
	return l.tr, l.host, nil
}

var hopHeaders = map[string]bool{
	"host": true, "connection": true, "keep-alive": true, "transfer-encoding": true,
	"upgrade": true, "te": true, "trailer": true, "proxy-connection": true, "content-length": true,
}

func (l *layer) fetch(method, pathQ string, hdrs js.Value, body []byte) (any, error) {
	tr, host, err := l.transport()
	if err != nil {
		return nil, err
	}
	if !strings.HasPrefix(pathQ, "/") || strings.HasPrefix(pathQ, "//") {
		return nil, fmt.Errorf("refusing non-path target %q", pathQ)
	}
	var rb io.Reader
	if body != nil {
		rb = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(context.Background(), method, "https://"+host+pathQ, rb)
	if err != nil {
		return nil, err
	}
	for i := 0; i < hdrs.Length(); i++ {
		kv := hdrs.Index(i)
		k := kv.Index(0).String()
		if hopHeaders[strings.ToLower(k)] {
			continue
		}
		req.Header.Add(k, kv.Index(1).String())
	}
	resp, err := tr.RoundTrip(req)
	if err != nil {
		l.lastErr.Store(err.Error())
		return nil, err
	}
	out := js.Global().Get("Object").New()
	out.Set("status", resp.StatusCode)
	out.Set("statusText", strings.TrimSpace(strings.TrimPrefix(resp.Status, fmt.Sprint(resp.StatusCode))))
	h := []any{}
	for k, vs := range resp.Header {
		for _, v := range vs {
			h = append(h, []any{k, v})
		}
	}
	out.Set("headers", js.ValueOf(h))
	out.Set("body", bodyReader(resp.Body))
	return out, nil
}

func (l *layer) stats() js.Value {
	o := js.Global().Get("Object").New()
	o.Set("dials", l.dials.Load())
	o.Set("dial_errors", l.dialErrs.Load())
	o.Set("last_dial_ms", l.lastDialMS.Load())
	if s, ok := l.lastErr.Load().(string); ok {
		o.Set("last_error", s)
	} else {
		o.Set("last_error", js.Null())
	}
	return o
}

// bodyReader exposes the response body as {read() -> Promise<Uint8Array|null>, cancel()}.
// A TLS record that fails authentication surfaces as a rejected read, never as
// bytes, so the worker errors the stream instead of delivering altered data.
func bodyReader(rc io.ReadCloser) js.Value {
	obj := js.Global().Get("Object").New()
	var once sync.Once
	release := func() { once.Do(func() { rc.Close() }) }
	buf := make([]byte, 64<<10)
	obj.Set("read", js.FuncOf(func(js.Value, []js.Value) any {
		return promise(func() (any, error) {
			n, err := rc.Read(buf)
			if n > 0 {
				return bytesToJS(buf[:n]), nil
			}
			if err == io.EOF {
				release()
				return js.Null(), nil
			}
			if err != nil {
				release()
				return nil, err
			}
			return bytesToJS(nil), nil
		})
	}))
	obj.Set("cancel", js.FuncOf(func(js.Value, []js.Value) any {
		go release()
		return nil
	}))
	return obj
}

func main() {
	l := &layer{}
	api := js.Global().Get("Object").New()
	api.Set("load", js.FuncOf(func(_ js.Value, a []js.Value) any {
		origin, serverSPKI, key, pubSPKI := a[0].String(), bytesFromJS(a[1]), a[2], bytesFromJS(a[3])
		return promise(func() (any, error) {
			s, err := newSigner(key, pubSPKI)
			if err != nil {
				return nil, err
			}
			if err := l.load(origin, serverSPKI, s); err != nil {
				return nil, err
			}
			return true, nil
		})
	}))
	api.Set("fetch", js.FuncOf(func(_ js.Value, a []js.Value) any {
		method, pathQ, hdrs, body := a[0].String(), a[1].String(), a[2], bytesFromJS(a[3])
		return promise(func() (any, error) { return l.fetch(method, pathQ, hdrs, body) })
	}))
	api.Set("stats", js.FuncOf(func(js.Value, []js.Value) any { return l.stats() }))
	api.Set("closeIdle", js.FuncOf(func(js.Value, []js.Value) any {
		return promise(func() (any, error) {
			if tr, _, err := l.transport(); err == nil {
				tr.CloseIdleConnections()
			}
			return true, nil
		})
	}))
	registerJoin(api)
	js.Global().Set("__occhannel", api)
	if cb := js.Global().Get("__occhannel_ready"); cb.Type() == js.TypeFunction {
		cb.Invoke()
	}
	select {}
}

package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto"
	"crypto/elliptic"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"shared"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/coder/websocket"
)

// channelLogLines waits until want lines starting with "[channel] " were
// logged (handshake failures are logged by the gateway's own goroutines) and
// returns all of them.
func channelLogLines(t *testing.T, logs *lockedLogBuffer, want int) string {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		var lines []string
		for _, line := range strings.SplitAfter(logs.String(), "\n") {
			if strings.HasPrefix(line, "[channel] ") {
				lines = append(lines, line)
			}
		}
		if len(lines) >= want || time.Now().After(deadline) {
			return strings.Join(lines, "")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func fmtOptionalTS(ts *float64) string {
	if ts == nil {
		return "nil"
	}
	return strconv.FormatFloat(*ts, 'f', -1, 64)
}

func TestChannelEntry(t *testing.T) {
	t.Run("a registered key reaches the API through TLS 1.3 inside the WebSocket, against the server's identity key", func(t *testing.T) {
		eachChannelProtocol(t, func(t *testing.T, proto string, offer func(*tls.Config) *tls.Config) {
			srv, api := channelGatewayStack(t)
			tok := putTestWarden(t, api, "m-chan")
			key := testP256Key(t, 0x44)
			keyID := registerTestChannelKey(t, api, tok, key)
			otherKeyID := registerTestChannelKey(t, api, putTestWarden(t, api, "m-other"), testP256Key(t, 0x55))
			before := float64(time.Now().Unix())

			tc, err := channelDial(context.Background(), srv.URL, offer(channelTLSConfig(t, key, testChannelServerSPKI(t))))
			if err != nil {
				t.Fatalf("channel handshake: %v", err)
			}
			cs := tc.ConnectionState()
			tc.Close()
			if cs.Version != tls.VersionTLS13 {
				t.Errorf("negotiated TLS version %#x, want TLS 1.3 (%#x)", cs.Version, tls.VersionTLS13)
			}

			c, dials := channelTestClient(t, srv.URL, offer(channelTLSConfig(t, key, testChannelServerSPKI(t))))
			// Twice on one kept-alive connection: net/http's post-request read
			// deadline used to kill the WebSocket after the first request.
			for i := 0; i < 2; i++ {
				resp, body, err := channelDo(t, c, "GET", "/api/machines/credential-policy", tok)
				if err != nil {
					t.Fatalf("request %d: %v", i, err)
				}
				if resp.StatusCode != http.StatusOK || body != `{"lifetime_secs":2592000}` {
					t.Fatalf("request %d: want 200 {\"lifetime_secs\":2592000}, got %d %s", i, resp.StatusCode, body)
				}
				if resp.Proto != proto {
					t.Errorf("request %d was served over %s, want %s", i, resp.Proto, proto)
				}
			}
			if n := dials.Load(); n != 1 {
				t.Errorf("two requests opened %d channel connections, want 1", n)
			}
			after := float64(time.Now().Unix() + 1)
			got, err := api.dal.GetChannelClientKey(keyID)
			if err != nil || got == nil {
				t.Fatalf("key in use: %+v (err %v)", got, err)
			}
			if got.LastSeenTS == nil || *got.LastSeenTS < before || *got.LastSeenTS > after {
				t.Errorf("last_seen_ts of the key in use: got %s, want unix seconds between %v and %v", fmtOptionalTS(got.LastSeenTS), before, after)
			}
			other, err := api.dal.GetChannelClientKey(otherKeyID)
			if err != nil || other == nil {
				t.Fatalf("another machine's key: %+v (err %v)", other, err)
			}
			if other.LastSeenTS != nil {
				t.Errorf("last_seen_ts of another machine's unused key: got %s, want nil", fmtOptionalTS(other.LastSeenTS))
			}
		})
	})

	t.Run("using the machine's current key stamps that key only, not the removed key it replaced", func(t *testing.T) {
		srv, api := channelGatewayStack(t)
		tok := putTestWarden(t, api, "m-chan")
		oldKeyID := registerTestChannelKey(t, api, tok, testP256Key(t, 0x44))
		revokeTestChannelKey(t, api, oldKeyID)
		// A machine whose key was removed rejoins with a join code.
		code, err := api.channelJoinCodes.mint("m-chan", time.Now())
		if err != nil {
			t.Fatal(err)
		}
		key := testP256Key(t, 0x45)
		if status, body := channelCall(t, joinClient(t, srv.URL, key, testChannelServerSPKI(t), shared.ChannelJoinALPN), "POST", channelJoinPath, "",
			`{"join_code":"`+code+`"}`); status != http.StatusOK {
			t.Fatalf("rejoin with a join code: want 200, got %d %s", status, body)
		}
		spki, err := x509.MarshalPKIXPublicKey(key.Public())
		if err != nil {
			t.Fatal(err)
		}
		current, err := api.dal.GetChannelClientKeyByPublicKey(spki)
		if err != nil || current == nil {
			t.Fatalf("the rejoined key: %+v (err %v)", current, err)
		}
		keyID := current.ID
		before := float64(time.Now().Unix())

		c, _ := channelTestClient(t, srv.URL, channelTLSConfig(t, key, testChannelServerSPKI(t)))
		resp, body, err := channelDo(t, c, "GET", "/api/machines/credential-policy", tok)
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != http.StatusOK || body != `{"lifetime_secs":2592000}` {
			t.Fatalf("want 200 {\"lifetime_secs\":2592000}, got %d %s", resp.StatusCode, body)
		}
		after := float64(time.Now().Unix() + 1)
		got, err := api.dal.GetChannelClientKey(keyID)
		if err != nil || got == nil {
			t.Fatalf("current key: %+v (err %v)", got, err)
		}
		if got.LastSeenTS == nil || *got.LastSeenTS < before || *got.LastSeenTS > after {
			t.Errorf("last_seen_ts of the current key: got %s, want unix seconds between %v and %v", fmtOptionalTS(got.LastSeenTS), before, after)
		}
		old, err := api.dal.GetChannelClientKey(oldKeyID)
		if err != nil || old == nil {
			t.Fatalf("removed key: %+v (err %v)", old, err)
		}
		if old.Status != "revoked" || old.LastSeenTS != nil {
			t.Errorf("removed key: got status %s last_seen_ts %s, want revoked nil", old.Status, fmtOptionalTS(old.LastSeenTS))
		}
	})

	t.Run("every key type the registration accepts can open the channel", func(t *testing.T) {
		for _, tc := range []struct {
			name string
			key  crypto.Signer
		}{
			{"Ed25519", testEd25519Key(0x45)},
			{"ECDSA P-384", testECDSAKeyOn(t, elliptic.P384(), 0x46)},
			{"ECDSA P-521", testECDSAKeyOn(t, elliptic.P521(), 0x01)},
		} {
			t.Run(tc.name, func(t *testing.T) {
				srv, api := channelGatewayStack(t)
				tok := putTestWarden(t, api, "m-chan")
				registerTestChannelKey(t, api, tok, tc.key)
				c, _ := channelTestClient(t, srv.URL, channelTLSConfig(t, tc.key, testChannelServerSPKI(t)))
				resp, body, err := channelDo(t, c, "GET", "/api/machines/credential-policy", tok)
				if err != nil {
					t.Fatalf("through the channel: %v", err)
				}
				if resp.StatusCode != http.StatusOK || body != `{"lifetime_secs":2592000}` {
					t.Fatalf("want 200 {\"lifetime_secs\":2592000}, got %d %s", resp.StatusCode, body)
				}
			})
		}
	})

	t.Run("requests inside the channel pass the same credential and authorization checks as direct ones", func(t *testing.T) {
		srv, api := channelGatewayStack(t)
		tok := putTestWarden(t, api, "m-chan")
		key := testP256Key(t, 0x44)
		registerTestChannelKey(t, api, tok, key)
		c, _ := channelTestClient(t, srv.URL, channelTLSConfig(t, key, testChannelServerSPKI(t)))

		resp, body, err := channelDo(t, c, "GET", "/api/machines/credential-policy", "not-a-token")
		if err != nil {
			t.Fatal(err)
		}
		if want := `{"error":{"code":"unauthorized","message":"invalid token"}}`; resp.StatusCode != http.StatusUnauthorized || body != want {
			t.Errorf("bad bearer: want 401 %s, got %d %s", want, resp.StatusCode, body)
		}
		resp, body, err = channelDo(t, c, "GET", "/api/auth/signing-keys", tok)
		if err != nil {
			t.Fatal(err)
		}
		if want := `{"error":{"code":"forbidden","message":"principal not permitted"}}`; resp.StatusCode != http.StatusForbidden || body != want {
			t.Errorf("warden on an owner route: want 403 %s, got %d %s", want, resp.StatusCode, body)
		}
	})

	t.Run("an event stream arrives while it is open, and closing it disconnects the caller", func(t *testing.T) {
		eachChannelProtocol(t, func(t *testing.T, proto string, offer func(*tls.Config) *tls.Config) {
			srv, api := channelGatewayStack(t)
			tok := putTestWarden(t, api, "m-chan")
			key := testP256Key(t, 0x44)
			registerTestChannelKey(t, api, tok, key)
			c, dials := channelTestClient(t, srv.URL, offer(channelTLSConfig(t, key, testChannelServerSPKI(t))))
			c.Timeout = 0

			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			req, _ := http.NewRequestWithContext(ctx, "GET", "https://station/api/events", nil)
			req.Header.Set("Authorization", "Bearer "+tok)
			resp, err := c.Do(req)
			if err != nil {
				t.Fatalf("events through the channel: %v", err)
			}
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("events: want 200, got %d", resp.StatusCode)
			}
			line, err := bufio.NewReader(resp.Body).ReadString('\n')
			if err != nil || line != ": connected\n" {
				t.Fatalf("first SSE line = %q (err %v), want %q", line, err, ": connected\n")
			}
			deadline := time.Now().Add(5 * time.Second)
			for !api.hub.IsOnline("m-chan") {
				if time.Now().After(deadline) {
					t.Fatal("warden stream through the channel did not register as online")
				}
				time.Sleep(20 * time.Millisecond)
			}
			cancel()
			for api.hub.IsOnline("m-chan") {
				if time.Now().After(deadline) {
					t.Fatal("closing the stream inside the channel did not disconnect the warden")
				}
				time.Sleep(20 * time.Millisecond)
			}
			if resp, body, err := channelDo(t, c, "GET", "/api/machines/credential-policy", tok); err != nil || resp.StatusCode != http.StatusOK {
				t.Fatalf("after the stream was closed: want 200, got %v %v %s", resp, err, body)
			}
			// HTTP/1.1 can only end a response by closing its connection.
			if n, want := dials.Load(), map[string]int32{"HTTP/1.1": 2, "HTTP/2.0": 1}[proto]; n != want {
				t.Errorf("the stream and the request after it opened %d channel connections, want %d", n, want)
			}
		})
	})

	t.Run("an unregistered key fails the handshake while another key of its curve is active, is logged, and the server closes the WebSocket", func(t *testing.T) {
		for _, alpn := range [][]string{{"http/1.1"}, {"h2", "http/1.1"}, {shared.ChannelJoinALPN, "h2"}, {shared.ChannelJoinALPN, "http/1.1"}} {
			t.Run(strings.Join(alpn, ","), func(t *testing.T) {
				srv, api := channelGatewayStack(t)
				registerTestChannelKey(t, api, putTestWarden(t, api, "m-chan"), testP256Key(t, 0x44))
				logs := apiCaptureStandardLog(t)
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				ws, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+"/api/channel", nil)
				if err != nil {
					t.Fatal(err)
				}
				defer ws.CloseNow()
				raw := websocket.NetConn(context.Background(), ws, websocket.MessageBinary)
				// Scalar 33…33; 93ee3e6de5002858 is the start of sha256 of its SPKI DER, via openssl.
				conf := channelTLSConfig(t, testP256Key(t, 0x33), testChannelServerSPKI(t))
				conf.NextProtos = alpn
				tc := tls.Client(raw, conf)
				// A TLS 1.3 client finishes its side before the server judges its
				// certificate; the refusal arrives as an alert on the first read.
				_ = tc.HandshakeContext(ctx)
				_ = raw.SetReadDeadline(time.Now().Add(2 * time.Second))
				if _, err := tc.Read(make([]byte, 1)); err == nil || err.Error() != "remote error: tls: bad certificate" {
					t.Errorf("unregistered key: want the server's bad-certificate alert, got %v", err)
				}
				// The server may end the WebSocket with a close frame or by dropping
				// the connection; either is a close. Only the read deadline running
				// out means it stayed open.
				if n, err := raw.Read(make([]byte, 1)); n != 0 || err == nil || errors.Is(err, context.Canceled) {
					t.Errorf("WebSocket after the refused handshake: want the server to end it within 2s, got (%d, %v)", n, err)
				}
				want := "[channel] REFUSED handshake: client key 93ee3e6de5002858… is not registered\n" +
					"[channel] http: TLS handshake error from pipe: client key 93ee3e6de5002858… is not registered\n"
				if got := channelLogLines(t, logs, 2); got != want {
					t.Errorf("channel log = %q, want %q", got, want)
				}
			})
		}
	})

	t.Run("a client whose key is refused while it is still sending is not cut off before it reads the refusal", func(t *testing.T) {
		srv, _ := channelGatewayStack(t)
		for i := range 20 {
			tc, err := channelDial(context.Background(), srv.URL, channelTLSConfig(t, testP256Key(t, 0x33), testChannelServerSPKI(t)))
			if err != nil {
				t.Fatal(err)
			}
			// A browser drops what it received and did not read yet once a send
			// fails, so the sends have to keep working.
			// Sending without a break, and only once the station has hung up.
			pause := time.Duration(i%2) * 3 * time.Millisecond
			for start := time.Now(); time.Since(start) < 20*time.Millisecond; {
				time.Sleep(pause)
				if _, err := tc.Write(make([]byte, 100)); err != nil {
					t.Errorf("connection %d: sending after the refusal: %v", i, err)
					break
				}
			}
			if _, err := tc.Read(make([]byte, 1)); err == nil || err.Error() != "remote error: tls: bad certificate" {
				t.Errorf("connection %d: want the server's bad-certificate alert, got %v", i, err)
			}
			tc.Close()
		}
	})

	t.Run("a revoked key is refused on its open connection at the next request, and at the handshake after that", func(t *testing.T) {
		eachChannelProtocol(t, func(t *testing.T, proto string, offer func(*tls.Config) *tls.Config) {
			srv, api := channelGatewayStack(t)
			tok := putTestWarden(t, api, "m-chan")
			key := testP256Key(t, 0x44)
			keyID := registerTestChannelKey(t, api, tok, key)
			c, dials := channelTestClient(t, srv.URL, offer(channelTLSConfig(t, key, testChannelServerSPKI(t))))
			if resp, body, err := channelDo(t, c, "GET", "/api/machines/credential-policy", tok); err != nil || resp.StatusCode != http.StatusOK {
				t.Fatalf("before the revoke: want 200, got %v %v %s", resp, err, body)
			}
			revokeTestChannelKey(t, api, keyID)
			logs := apiCaptureStandardLog(t)

			resp, body, err := channelDo(t, c, "GET", "/api/machines/credential-policy", tok)
			if err != nil {
				t.Fatal(err)
			}
			want := `{"error":{"code":"forbidden","message":"channel client key refused: client key ` + keyID + ` is revoked"}}`
			if resp.StatusCode != http.StatusForbidden || body != want || (proto == "HTTP/1.1" && !resp.Close) {
				t.Errorf("revoked key on its open connection: want 403 %s closing the connection, got %d %s close=%v", want, resp.StatusCode, body, resp.Close)
			}
			if resp, body, err := channelDo(t, c, "GET", "/api/machines/credential-policy", tok); err == nil {
				t.Fatalf("revoked key on a new connection: request went through with %d %s", resp.StatusCode, body)
			}
			if n := dials.Load(); n != 2 {
				t.Errorf("channel connections opened: got %d, want 2 (the second because the refusal closed the first)", n)
			}
			wantLog := "[channel] REFUSED handshake: client key " + keyID + " is revoked\n" +
				"[channel] http: TLS handshake error from pipe: client key " + keyID + " is revoked\n"
			if got := channelLogLines(t, logs, 2); got != wantLog {
				t.Errorf("channel log = %q, want %q", got, wantLog)
			}
		})
	})

	t.Run("a key revoked while the first two requests of one HTTP/2 connection are let in: both are refused, whichever the revoke missed", func(t *testing.T) {
		srv, api := channelGatewayStack(t)
		tok := putTestWarden(t, api, "m-chan")
		key := testP256Key(t, 0x44)
		keyID := registerTestChannelKey(t, api, tok, key)
		lookUp := api.channel.lookUpKey
		var lookups atomic.Int32
		revoked := make(chan struct{})
		bothFound := make(chan struct{})
		api.channel.lookUpKey = func(spki []byte) (*ChannelClientKey, error) {
			k, err := lookUp(spki)
			// The first is the handshake's; the next two are the first look of each request.
			switch lookups.Add(1) {
			case 3:
				close(bothFound)
				<-revoked
			case 2:
				<-revoked
			}
			return k, err
		}
		conf := channelTLSConfig(t, key, testChannelServerSPKI(t))
		conf.NextProtos = []string{"h2"}
		tc, err := channelDial(t.Context(), srv.URL, conf)
		if err != nil {
			t.Fatal(err)
		}
		c := &http.Client{Timeout: time.Minute, Transport: &http.Transport{ForceAttemptHTTP2: true, MaxConnsPerHost: 1,
			DialTLSContext: func(context.Context, string, string) (net.Conn, error) { return tc, nil }}}
		answers := make(chan string, 2)
		for range 2 {
			go func() {
				req, _ := http.NewRequest("GET", "https://station/api/events", nil)
				req.Header.Set("Authorization", "Bearer "+tok)
				resp, err := c.Do(req)
				if err != nil {
					answers <- err.Error()
					return
				}
				defer resp.Body.Close()
				if resp.StatusCode == http.StatusOK {
					answers <- "200, streaming"
					return
				}
				b, _ := io.ReadAll(resp.Body)
				answers <- strconv.Itoa(resp.StatusCode) + " " + string(b)
			}()
		}
		select {
		case <-bothFound:
		case <-time.After(30 * time.Second):
			t.Fatal("the two requests did not reach their key lookup")
		}
		revokeTestChannelKey(t, api, keyID)
		api.channel.closeKeyConns([]string{keyID}, nil)
		close(revoked)
		want := `403 {"error":{"code":"forbidden","message":"channel client key refused: client key ` + keyID + ` is revoked"}}`
		for range 2 {
			if got := <-answers; got != want {
				t.Errorf("a first request: want %s, got %s", want, got)
			}
		}
	})

	t.Run("while the key cannot be read the key is not refused and no request is served; once it can, the same key works", func(t *testing.T) {
		eachChannelProtocol(t, func(t *testing.T, proto string, offer func(*tls.Config) *tls.Config) {
			srv, api := channelGatewayStack(t)
			tok := putTestWarden(t, api, "m-chan")
			key := testP256Key(t, 0x44)
			keyID := registerTestChannelKey(t, api, tok, key)
			if _, err := api.dal.wdb.Exec(`ALTER TABLE channel_client_key RENAME TO channel_client_key_away`); err != nil {
				t.Fatal(err)
			}
			logs := apiCaptureStandardLog(t)

			c, dials := channelTestClient(t, srv.URL, offer(channelTLSConfig(t, key, testChannelServerSPKI(t))))
			resp, body, err := channelDo(t, c, "GET", "/api/machines/credential-policy", tok)
			if err != nil {
				// A refused key arrives here as "remote error: tls: bad certificate".
				t.Fatalf("while the key table cannot be read: want an answer through the channel, got %v", err)
			}
			want := `{"error":{"code":"service_unavailable","message":"the station could not check this channel client key just now; try again shortly"}}`
			if resp.StatusCode != http.StatusServiceUnavailable || body != want || resp.Close {
				t.Errorf("while the key table cannot be read: want 503 %s keeping the connection, got %d %s close=%v", want, resp.StatusCode, body, resp.Close)
			}
			wantLog := "[channel] key lookup failed during the handshake; each request will look again: SQL logic error: no such table: channel_client_key (1)\n" +
				"[channel] WARN: key lookup failed; answered 503: SQL logic error: no such table: channel_client_key (1)\n"
			if got := channelLogLines(t, logs, 2); got != wantLog {
				t.Errorf("channel log = %q, want %q", got, wantLog)
			}

			if _, err := api.dal.wdb.Exec(`ALTER TABLE channel_client_key_away RENAME TO channel_client_key`); err != nil {
				t.Fatal(err)
			}
			resp, body, err = channelDo(t, c, "GET", "/api/machines/credential-policy", tok)
			if err != nil || resp.StatusCode != http.StatusOK || body != `{"lifetime_secs":2592000}` {
				t.Fatalf("once the key table reads again: want 200 {\"lifetime_secs\":2592000}, got %v %v %s", resp, err, body)
			}
			if n := dials.Load(); n != 1 {
				t.Errorf("the two requests opened %d channel connections, want 1", n)
			}
			got, err := api.dal.GetChannelClientKey(keyID)
			if err != nil || got == nil || got.Status != "active" {
				t.Errorf("the key after the failed lookups: got %+v (err %v), want it still active", got, err)
			}
		})
	})

	t.Run("an offer of TLS 1.2 fails the handshake", func(t *testing.T) {
		srv, api := channelGatewayStack(t)
		tok := putTestWarden(t, api, "m-chan")
		key := testP256Key(t, 0x44)
		registerTestChannelKey(t, api, tok, key)
		logs := apiCaptureStandardLog(t)
		conf := channelTLSConfig(t, key, testChannelServerSPKI(t))
		conf.MinVersion, conf.MaxVersion = tls.VersionTLS12, tls.VersionTLS12
		if tc, err := channelDial(context.Background(), srv.URL, conf); err == nil {
			tc.Close()
			t.Fatal("TLS 1.2 handshake succeeded")
		} else if err.Error() != "remote error: tls: protocol version not supported" {
			t.Errorf("TLS 1.2: want the server's protocol-version alert, got %v", err)
		}
		want := "[channel] http: TLS handshake error from pipe: tls: client offered only unsupported versions: [303]\n"
		if got := channelLogLines(t, logs, 1); got != want {
			t.Errorf("channel log = %q, want %q", got, want)
		}
	})

	t.Run("the inside-the-channel mark is set only by the channel, never by request headers", func(t *testing.T) {
		srv, api := channelGatewayStack(t)
		tok := putTestWarden(t, api, "m-chan")
		key := testP256Key(t, 0x44)
		registerTestChannelKey(t, api, tok, key)
		c, _ := channelTestClient(t, srv.URL, channelTLSConfig(t, key, testChannelServerSPKI(t)))

		req, _ := http.NewRequest("GET", "https://station/api/channel", nil)
		req.Header.Set("Upgrade", "websocket")
		resp, err := c.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var b strings.Builder
		_, _ = bufio.NewReader(resp.Body).WriteTo(&b)
		resp.Body.Close()
		if want := `{"error":{"code":"validation_error","message":"the channel cannot be opened from inside the channel"}}`; resp.StatusCode != http.StatusBadRequest || strings.TrimSpace(b.String()) != want {
			t.Errorf("opening the channel from inside it: want 400 %s, got %d %s", want, resp.StatusCode, b.String())
		}

		// What a relay in front of the station could add to a direct request.
		h := http.Header{}
		h.Set("X-OC-Channel", "1")
		h.Set("X-Forwarded-Proto", "https")
		h.Set("Forwarded", "for=127.0.0.1;proto=https")
		h.Set("Via", "1.1 channel")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		ws, wsResp, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+"/api/channel", &websocket.DialOptions{HTTPHeader: h, Host: "localhost"})
		if err != nil {
			t.Fatalf("direct open with relay headers: want the WebSocket upgrade, got %v (response %+v)", err, wsResp)
		}
		ws.CloseNow()
		if wsResp.StatusCode != http.StatusSwitchingProtocols {
			t.Errorf("direct open with relay headers: want 101, got %d", wsResp.StatusCode)
		}
	})

	t.Run("a plain request to the entry is refused, naming the protocol to upgrade to", func(t *testing.T) {
		srv, _ := channelGatewayStack(t)
		resp, err := http.Get(srv.URL + "/api/channel")
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if want := `{"error":{"code":"client_error","message":"this entry only accepts a WebSocket upgrade"}}`; resp.StatusCode != http.StatusUpgradeRequired || strings.TrimSpace(string(b)) != want {
			t.Errorf("plain GET: want 426 %s, got %d %s", want, resp.StatusCode, b)
		}
		if up, conn := resp.Header.Values("Upgrade"), resp.Header.Values("Connection"); len(up) != 1 || up[0] != "websocket" || len(conn) != 1 || conn[0] != "Upgrade" {
			t.Errorf("plain GET: want headers Upgrade: websocket and Connection: Upgrade, got Upgrade %q Connection %q", up, conn)
		}
	})

	t.Run("without a loaded identity key the entry answers 503", func(t *testing.T) {
		srv, _, _ := revokeStack(t)
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_, resp, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+"/api/channel", nil)
		if err == nil || resp == nil {
			t.Fatalf("want a refused upgrade, got err %v resp %+v", err, resp)
		}
		var b strings.Builder
		_, _ = bufio.NewReader(resp.Body).WriteTo(&b)
		want := `{"error":{"code":"service_unavailable","message":"the encrypted channel is not available on this server (identity key not loaded)"}}`
		if resp.StatusCode != http.StatusServiceUnavailable || strings.TrimSpace(b.String()) != want {
			t.Errorf("want 503 %s, got %d %s", want, resp.StatusCode, b.String())
		}
	})

	t.Run("a browser's event stream and 300 requests at once share one HTTP/2 connection", func(t *testing.T) {
		srv, api := channelGatewayStack(t)
		tok := putTestWarden(t, api, "m-chan")
		key := testP256Key(t, 0x44)
		registerTestChannelKey(t, api, tok, key)
		var running atomic.Int32
		together := make(chan struct{})
		channelStubRoute(api, "/stub/together", func(w http.ResponseWriter, r *http.Request) {
			if running.Add(1) == 300 {
				close(together)
			}
			select {
			case <-together:
			case <-r.Context().Done():
			}
		})
		conf := channelTLSConfig(t, key, testChannelServerSPKI(t))
		conf.NextProtos = []string{"h2", "http/1.1"}
		c, dials := channelTestClient(t, srv.URL, conf)
		openEventStream(t, c, "https://station/api/events", tok)
		var wg sync.WaitGroup
		for range 300 {
			wg.Go(func() {
				resp, err := c.Get("https://station/stub/together")
				if err != nil {
					t.Errorf("one of 300 requests at once: %v", err)
					return
				}
				resp.Body.Close()
			})
		}
		wg.Wait()
		if n := dials.Load(); n != 1 {
			t.Errorf("opened %d channel connections, want 1", n)
		}
	})

	t.Run("three uploads nobody reads do not hold up another upload on the same HTTP/2 connection", func(t *testing.T) {
		srv, api := channelGatewayStack(t)
		tok := putTestWarden(t, api, "m-chan")
		key := testP256Key(t, 0x44)
		registerTestChannelKey(t, api, tok, key)
		channelStubRoute(api, "/stub/unread", func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() })
		channelStubRoute(api, "/stub/read", func(w http.ResponseWriter, r *http.Request) {
			n, _ := io.Copy(io.Discard, r.Body)
			fmt.Fprint(w, n)
		})
		conf := channelTLSConfig(t, key, testChannelServerSPKI(t))
		conf.NextProtos = []string{"h2", "http/1.1"}
		c, dials := channelTestClient(t, srv.URL, conf)
		c.Timeout = 0 // the unread upload stays until the test ends

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		for range 3 {
			unread := &countingReader{r: bytes.NewReader(make([]byte, 4<<20))}
			req, _ := http.NewRequestWithContext(ctx, "POST", "https://station/stub/unread", unread)
			go func() {
				if resp, err := c.Do(req); err == nil {
					resp.Body.Close()
				}
			}()
			// The upload has used up what it may once it stops moving.
			for last := int64(-1); last != unread.n.Load() || last == 0; time.Sleep(200 * time.Millisecond) {
				last = unread.n.Load()
			}
		}

		beside := &http.Client{Transport: c.Transport, Timeout: 5 * time.Second}
		if code, body := channelCall(t, beside, "POST", "/stub/read", "", strings.Repeat("x", 200<<10)); code != http.StatusOK || body != "204800" {
			t.Errorf("a 200 KiB upload beside them: want 200 with 204800 bytes read, got %d %s", code, body)
		}
		if n := dials.Load(); n != 1 {
			t.Errorf("opened %d channel connections, want 1", n)
		}
	})

	t.Run("the first mebibyte of an upload is sent without waiting for the station to read", func(t *testing.T) {
		srv, api := channelGatewayStack(t)
		tok := putTestWarden(t, api, "m-chan")
		key := testP256Key(t, 0x44)
		registerTestChannelKey(t, api, tok, key)
		channelStubRoute(api, "/stub/unread", func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() })
		conf := channelTLSConfig(t, key, testChannelServerSPKI(t))
		conf.NextProtos = []string{"h2", "http/1.1"}
		c, _ := channelTestClient(t, srv.URL, conf)

		// Opening the connection sends a request of its own, which the trace below
		// would take for the upload.
		channelCall(t, c, "GET", "/api/version", "", "")

		sent := make(chan error, 1)
		ctx, cancel := context.WithCancel(httptrace.WithClientTrace(context.Background(), &httptrace.ClientTrace{
			WroteRequest: func(info httptrace.WroteRequestInfo) { sent <- info.Err },
		}))
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, "POST", "https://station/stub/unread", bytes.NewReader(make([]byte, 1<<20)))
		go func() {
			if resp, err := c.Do(req); err == nil {
				resp.Body.Close()
			}
		}()
		select {
		case err := <-sent:
			if err != nil {
				t.Errorf("sending 1 MiB: %v", err)
			}
		case <-time.After(5 * time.Second):
			t.Error("1 MiB was not sent within 5s")
		}
	})
}

type countingReader struct {
	r io.Reader
	n atomic.Int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n.Add(int64(n))
	return n, err
}

// channelStubRoute answers path inside the channel with h; every other request
// goes on to the station. Call it before the first request.
func channelStubRoute(api *apiServer, path string, h http.HandlerFunc) {
	station := api.loopback
	api.loopback = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == path {
			h(w, r)
			return
		}
		station.ServeHTTP(w, r)
	})
}

func TestPipedConn(t *testing.T) {
	t.Run("what the station wrote last reaches a peer that is still sending when the station hangs up, and the connection is then given up", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			peer := &sendingPeer{ctx: ctx}
			station := pipedConn(peer, func() {}, cancel)
			if _, err := station.Write([]byte("key refused")); err != nil {
				t.Fatal(err)
			}
			station.Close()
			<-ctx.Done()
			synctest.Wait()
			if got := peer.got.String(); got != "key refused" {
				t.Errorf("the peer received %q, want %q", got, "key refused")
			}
		})
	})
}

// sendingPeer is a WebSocket whose far end never stops sending; what is written
// to it takes a moment to leave, and is lost once ctx ends.
type sendingPeer struct {
	net.Conn
	ctx context.Context
	got strings.Builder
}

func (p *sendingPeer) Read(b []byte) (int, error) {
	if err := p.ctx.Err(); err != nil {
		return 0, err
	}
	return len(b), nil
}

func (p *sendingPeer) Write(b []byte) (int, error) {
	select {
	case <-time.After(100 * time.Millisecond):
		return p.got.Write(b)
	case <-p.ctx.Done():
		return 0, p.ctx.Err()
	}
}

func (p *sendingPeer) Close() error { return nil }

func TestChannelGatewayClose(t *testing.T) {
	t.Run("a handler that ignores cancellation holds close for stationShutdownTimeout and no longer", func(t *testing.T) {
		id := testChannelIdentity(t)
		synctest.Test(t, func(t *testing.T) {
			g := newChannelGateway(&apiServer{channelID: id})
			release := make(chan struct{})
			stuck := g.tracked(func(http.ResponseWriter, *http.Request) { <-release })
			go stuck(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/channel/status", nil))
			synctest.Wait()

			start := time.Now()
			g.close()
			if waited := time.Since(start); waited != stationShutdownTimeout {
				t.Errorf("close returned after %s, want %s", waited, stationShutdownTimeout)
			}

			late := httptest.NewRecorder()
			g.tracked(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })(late, httptest.NewRequest(http.MethodGet, "/api/channel/status", nil))
			if late.Code != http.StatusServiceUnavailable {
				t.Errorf("a request after close got %d, want %d", late.Code, http.StatusServiceUnavailable)
			}

			close(release)
			synctest.Wait()
		})
	})

	t.Run("close returns as soon as the running handler does, not at the timeout", func(t *testing.T) {
		id := testChannelIdentity(t)
		synctest.Test(t, func(t *testing.T) {
			g := newChannelGateway(&apiServer{channelID: id})
			release := make(chan struct{})
			running := g.tracked(func(http.ResponseWriter, *http.Request) { <-release })
			go running(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/channel/status", nil))
			synctest.Wait()

			start := time.Now()
			var waited time.Duration
			closed := make(chan struct{})
			go func() {
				g.close()
				waited = time.Since(start)
				close(closed)
			}()
			time.Sleep(time.Second)
			synctest.Wait()
			select {
			case <-closed:
				t.Fatalf("close returned after %s, before the handler did", waited)
			default:
			}

			close(release)
			<-closed
			if waited != time.Second {
				t.Errorf("close returned after %s, want 1s (when the handler returned)", waited)
			}
		})
	})
}

// TestChannelGatewayCloseWaitsForRealRequests drives the requests through a
// real channel connection, so a handler that is not counted (one of the two
// http.Servers built without tracked) makes close return while it still runs.
func TestChannelGatewayCloseWaitsForRealRequests(t *testing.T) {
	for _, tc := range []struct {
		name string
		send func(t *testing.T, srv *httptest.Server, api *apiServer)
	}{
		{
			name: "a request from a registered key",
			send: func(t *testing.T, srv *httptest.Server, api *apiServer) {
				key := testP256Key(t, 0x44)
				registerTestChannelKey(t, api, putTestWarden(t, api, "m-chan"), key)
				c := channelClient(t, srv.URL, key, testChannelServerSPKI(t))
				go func() { _, _, _ = channelDo(t, c, "GET", "/api/test-blocked", "") }()
			},
		},
		{
			name: "a request on a join connection",
			send: func(t *testing.T, srv *httptest.Server, _ *apiServer) {
				c := joinClient(t, srv.URL, testP256Key(t, 0x45), testChannelServerSPKI(t), shared.ChannelJoinALPN)
				go func() {
					req, err := http.NewRequest("POST", "https://station"+channelJoinPath, strings.NewReader(`{}`))
					if err != nil {
						return
					}
					if resp, err := c.Do(req); err == nil {
						resp.Body.Close()
					}
				}()
			},
		},
	} {
		t.Run(tc.name+" holds close until its handler returns", func(t *testing.T) {
			srv, api := channelGatewayStack(t)
			entered := make(chan string, 1)
			release := make(chan struct{})
			real := api.loopback
			// Swapped after channelGatewayStack: the outer test server keeps the
			// real handler, only the gateway reads api.loopback per request.
			api.loopback = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/api/test-blocked" && r.URL.Path != channelJoinPath {
					real.ServeHTTP(w, r)
					return
				}
				entered <- r.URL.Path
				// Ignores its cancelled context on purpose: close must wait for
				// the handler itself, not for the connection to drop.
				<-release
			})
			tc.send(t, srv, api)
			select {
			case <-entered:
			case <-time.After(10 * time.Second):
				t.Fatal("the request never reached the handler")
			}

			start := time.Now()
			closed := make(chan struct{})
			go func() {
				api.channel.close()
				close(closed)
			}()
			// Can only fail spuriously in the safe direction: a counted handler
			// holds close for stationShutdownTimeout (5 s), far past this window,
			// while an uncounted one lets close return in microseconds.
			select {
			case <-closed:
				close(release)
				t.Fatalf("close returned after %s while the handler was still running", time.Since(start))
			case <-time.After(300 * time.Millisecond):
			}

			close(release)
			select {
			case <-closed:
			case <-time.After(10 * time.Second):
				t.Fatal("close did not return after the handler did")
			}
			if waited := time.Since(start); waited >= stationShutdownTimeout {
				t.Errorf("close returned after %s, want it as soon as the handler returned, before %s", waited, stationShutdownTimeout)
			}
		})
	}
}

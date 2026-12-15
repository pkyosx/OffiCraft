// Package passkeyjoin is the browser half of the passkey join, in plain Go so
// it is tested without a JavaScript host. Each step runs on its own join
// connection (channelclient.JoinConfig); the js/wasm glue is
// ../passkey_join_js.go and the station half server/ocserverd's
// channel_join_passkey.go.
//
// ⚠️ The first step takes whatever server key the handshake presents: a
// browser that has not joined has nothing to compare it with. What this
// package guards is that the station's answer names that same key, that the
// challenge it hands the authenticator is bound to this browser's key and that
// key, and that the second step reaches the same key.
package passkeyjoin

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"

	"channelwasm/channelclient"
	"channelwasm/joinproto"
)

const (
	startPath  = "/api/channel/join/passkey/start"
	finishPath = "/api/channel/join/passkey/finish"
	// Bounds one step: a WebSocket through a CDN can take seconds to open.
	stepTimeout = 60 * time.Second
)

// Dial opens a transport to the station (the WebSocket in the browser) and
// runs the TLS handshake over it with conf; channelclient.Handshake does the
// second half.
type Dial func(ctx context.Context, conf *tls.Config) (net.Conn, error)

// HTTPError is a station answer other than 200; its text is the station's
// message alone, shown to the user as is.
type HTTPError struct {
	Status int
	Msg    string
}

func (e *HTTPError) Error() string {
	if e.Msg != "" {
		return e.Msg
	}
	return fmt.Sprintf("HTTP %d %s", e.Status, http.StatusText(e.Status))
}

func (e *HTTPError) HTTPStatus() int { return e.Status }

// Begun is the checked start answer. ServerSPKI is the key the handshake
// presented, to be pinned by Finish and kept by the page.
type Begun struct {
	JoinID     string
	ExpiresIn  int
	Options    json.RawMessage
	ServerSPKI []byte
}

// Joined is the station's finish answer.
type Joined struct {
	KeyID      string
	Status     string
	ServerSPKI []byte
	Token      string
	ExpiresIn  int64
}

func post(ctx context.Context, dial Dial, conf *tls.Config, host, path string, body []byte, out any) error {
	ctx, cancel := context.WithTimeout(ctx, stepTimeout)
	defer cancel()
	tr := &http.Transport{
		DialTLSContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return dial(ctx, conf)
		},
		DisableKeepAlives:  true,
		DisableCompression: true,
	}
	defer tr.CloseIdleConnections()
	var rb io.Reader
	if body != nil {
		rb = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://"+host+path, rb)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := tr.RoundTrip(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<16))
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusOK {
		var env struct {
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		msg := strings.TrimSpace(string(raw))
		if json.Unmarshal(raw, &env) == nil && env.Error.Message != "" {
			msg = env.Error.Message
		}
		return &HTTPError{Status: resp.StatusCode, Msg: msg}
	}
	if json.Unmarshal(raw, out) != nil {
		return joinproto.ErrReply
	}
	return nil
}

// Start asks for request options on a join connection that takes the server
// key on first use, and refuses an answer that names another server key or
// carries a challenge not bound to this browser's key and that server key:
// an authenticator signs whatever challenge it is handed.
func Start(ctx context.Context, dial Dial, cert tls.Certificate, browserSPKI []byte, host string) (Begun, error) {
	conf, seen, err := channelclient.JoinConfig(nil, cert)
	if err != nil {
		return Begun{}, err
	}
	var a struct {
		JoinID          string          `json:"join_id"`
		ExpiresIn       int             `json:"expires_in"`
		Nonce           string          `json:"nonce"`
		ServerPublicKey string          `json:"server_public_key"`
		Options         json.RawMessage `json:"options"`
	}
	if err := post(ctx, dial, conf, host, startPath, nil, &a); err != nil {
		return Begun{}, err
	}
	server := seen.Get()
	named, err := base64.StdEncoding.DecodeString(a.ServerPublicKey)
	if err != nil || len(server) == 0 || !bytes.Equal(named, server) {
		return Begun{}, joinproto.ErrServerKey
	}
	nonce, err := base64.StdEncoding.DecodeString(a.Nonce)
	if err != nil || len(nonce) == 0 || a.JoinID == "" {
		return Begun{}, joinproto.ErrReply
	}
	var opts struct {
		Challenge string `json:"challenge"`
	}
	if json.Unmarshal(a.Options, &opts) != nil {
		return Begun{}, joinproto.ErrReply
	}
	got, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(opts.Challenge, "="))
	if err != nil || !bytes.Equal(got, joinproto.PasskeyJoinChallenge(nonce, server, browserSPKI)) {
		return Begun{}, joinproto.ErrReply
	}
	return Begun{JoinID: a.JoinID, ExpiresIn: a.ExpiresIn, Options: a.Options, ServerSPKI: server}, nil
}

// Finish sends the assertion on a second join connection pinned to the server
// key Start saw, so the token goes nowhere else.
func Finish(ctx context.Context, dial Dial, cert tls.Certificate, serverSPKI []byte, host, joinID string, credential json.RawMessage, label string) (Joined, error) {
	if len(serverSPKI) == 0 {
		return Joined{}, joinproto.ErrServerKey
	}
	conf, _, err := channelclient.JoinConfig(serverSPKI, cert)
	if err != nil {
		return Joined{}, err
	}
	body, err := json.Marshal(map[string]any{"join_id": joinID, "credential": credential, "label": label})
	if err != nil {
		return Joined{}, err
	}
	var r struct {
		KeyID           string `json:"key_id"`
		Status          string `json:"status"`
		ServerPublicKey string `json:"server_public_key"`
		Token           string `json:"token"`
		ExpiresIn       int64  `json:"expires_in"`
	}
	if err := post(ctx, dial, conf, host, finishPath, body, &r); err != nil {
		if channelclient.KindOf(err) == channelclient.ServerKeyMismatch {
			return Joined{}, joinproto.ErrServerKey
		}
		return Joined{}, err
	}
	named, err := base64.StdEncoding.DecodeString(r.ServerPublicKey)
	if err != nil || !bytes.Equal(named, serverSPKI) {
		return Joined{}, joinproto.ErrServerKey
	}
	if r.Token == "" || r.KeyID == "" {
		return Joined{}, joinproto.ErrReply
	}
	return Joined{KeyID: r.KeyID, Status: r.Status, ServerSPKI: bytes.Clone(serverSPKI), Token: r.Token, ExpiresIn: r.ExpiresIn}, nil
}

//go:build js && wasm

package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"net"
	"strings"
	"syscall/js"

	"github.com/coder/websocket"

	"channelwasm/channelclient"
	"channelwasm/channelpool"
	"channelwasm/passkeyjoin"
)

func joinDialer(origin string) (passkeyjoin.Dial, string, error) {
	wsURL, err := wsURLFor(origin)
	if err != nil {
		return nil, "", err
	}
	host := strings.SplitN(strings.SplitN(origin, "://", 2)[1], "/", 2)[0]
	return func(ctx context.Context, conf *tls.Config) (net.Conn, error) {
		ctx, cancel := context.WithTimeout(ctx, channelpool.DialTimeout)
		defer cancel()
		c, _, err := websocket.Dial(ctx, wsURL, nil)
		if err != nil {
			return nil, &channelclient.Failure{Kind: channelclient.Unreachable, Err: fmt.Errorf("encrypted channel unavailable (websocket): %w", err)}
		}
		return channelclient.Handshake(ctx, websocket.NetConn(context.Background(), c, websocket.MessageBinary), conf)
	}, host, nil
}

func browserCert(key js.Value, publicSPKI []byte) (tls.Certificate, error) {
	s, err := channelclient.NewSigner(webKey{key}, publicSPKI)
	if err != nil {
		return tls.Certificate{}, err
	}
	cert, err := channelclient.ClientCertificate(s)
	if err != nil {
		return tls.Certificate{}, fmt.Errorf("browser certificate: %w", err)
	}
	return cert, nil
}

func passkeyJoinStart(origin string, key js.Value, publicSPKI []byte) (any, error) {
	dial, host, err := joinDialer(origin)
	if err != nil {
		return nil, err
	}
	cert, err := browserCert(key, publicSPKI)
	if err != nil {
		return nil, err
	}
	b, err := passkeyjoin.Start(context.Background(), dial, cert, publicSPKI, host)
	if err != nil {
		return nil, err
	}
	out := js.Global().Get("Object").New()
	out.Set("join_id", b.JoinID)
	out.Set("expires_in", b.ExpiresIn)
	out.Set("options", js.Global().Get("JSON").Call("parse", string(b.Options)))
	out.Set("server_public_key", bytesToJS(b.ServerSPKI))
	return out, nil
}

func passkeyJoinFinish(origin string, key js.Value, publicSPKI, serverSPKI []byte, joinID, credentialJSON, label string) (any, error) {
	dial, host, err := joinDialer(origin)
	if err != nil {
		return nil, err
	}
	cert, err := browserCert(key, publicSPKI)
	if err != nil {
		return nil, err
	}
	if !json.Valid([]byte(credentialJSON)) {
		return nil, fmt.Errorf("the passkey credential is not JSON")
	}
	r, err := passkeyjoin.Finish(context.Background(), dial, cert, serverSPKI, host, joinID, json.RawMessage(credentialJSON), label)
	if err != nil {
		return nil, err
	}
	out := js.Global().Get("Object").New()
	out.Set("key_id", r.KeyID)
	out.Set("status", r.Status)
	out.Set("server_public_key", bytesToJS(r.ServerSPKI))
	out.Set("token", r.Token)
	out.Set("expires_in", r.ExpiresIn)
	return out, nil
}

// passkeyJoinStart(origin, privateKey CryptoKey, publicSPKI Uint8Array) ->
// Promise<{join_id, expires_in, options, server_public_key: Uint8Array}>
//
// passkeyJoinFinish(origin, privateKey CryptoKey, publicSPKI Uint8Array,
// serverSPKI Uint8Array, joinID, credentialJSON string, label) ->
// Promise<{key_id, status, server_public_key: Uint8Array, token, expires_in}>
func registerPasskeyJoin(api js.Value) {
	api.Set("passkeyJoinStart", js.FuncOf(func(_ js.Value, a []js.Value) any {
		origin, key, spki := a[0].String(), a[1], bytesFromJS(a[2])
		return promise(func() (any, error) { return passkeyJoinStart(origin, key, spki) })
	}))
	api.Set("passkeyJoinFinish", js.FuncOf(func(_ js.Value, a []js.Value) any {
		origin, key, spki, server := a[0].String(), a[1], bytesFromJS(a[2]), bytesFromJS(a[3])
		joinID, credential, label := a[4].String(), a[5].String(), a[6].String()
		return promise(func() (any, error) {
			return passkeyJoinFinish(origin, key, spki, server, joinID, credential, label)
		})
	}))
}

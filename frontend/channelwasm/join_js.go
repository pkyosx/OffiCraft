//go:build js && wasm

package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"syscall/js"

	"channelwasm/joinproto"
)

// joinPost is a plain request, outside the channel: these two entries carry
// only OPAQUE messages and blobs sealed under the OPAQUE session key.
func joinPost(origin, path string, body any, out any) error {
	raw, _ := json.Marshal(body)
	resp, err := http.Post(origin+path, "application/json", bytes.NewReader(raw))
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<16))
	if resp.StatusCode != http.StatusOK {
		var env struct {
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		msg := string(b)
		if json.Unmarshal(b, &env) == nil && env.Error.Message != "" {
			msg = env.Error.Message
		}
		return &joinHTTPError{Status: resp.StatusCode, Msg: msg}
	}
	return json.Unmarshal(b, out)
}

// joinHTTPError's text is shown to the user as is ("Not joined: <text>"), so
// it is the server's message alone; Status is for code that needs the status.
type joinHTTPError struct {
	Status int
	Msg    string
}

func (e *joinHTTPError) Error() string {
	if e.Msg != "" {
		return e.Msg
	}
	return fmt.Sprintf("HTTP %d %s", e.Status, http.StatusText(e.Status))
}

func (e *joinHTTPError) HTTPStatus() int { return e.Status }

func passwordJoin(origin, password, code, label string, browserSPKI []byte) (any, error) {
	j, ke1, commitment, err := joinproto.Start(password, browserSPKI)
	if err != nil {
		return nil, err
	}
	var start struct {
		JoinID          string `json:"join_id"`
		KE2             string `json:"ke2"`
		ServerPublicKey string `json:"server_public_key"`
		ServerNonce     string `json:"server_nonce"`
	}
	if err := joinPost(origin, "/api/channel/join/start", map[string]string{
		"ke1":        base64.StdEncoding.EncodeToString(ke1),
		"commitment": base64.StdEncoding.EncodeToString(commitment),
	}, &start); err != nil {
		return nil, err
	}
	ke2, err1 := base64.StdEncoding.DecodeString(start.KE2)
	serverSPKI, err2 := base64.StdEncoding.DecodeString(start.ServerPublicKey)
	serverNonce, err3 := base64.StdEncoding.DecodeString(start.ServerNonce)
	if err1 != nil || err2 != nil || err3 != nil {
		return nil, joinproto.ErrAuth
	}
	ke3, sealed, err := j.Finish(ke2, serverSPKI, serverNonce, code, label)
	if err != nil {
		return nil, err
	}
	var fin struct {
		Sealed string `json:"sealed"`
	}
	if err := joinPost(origin, "/api/channel/join/finish", map[string]string{
		"join_id": start.JoinID,
		"ke3":     base64.StdEncoding.EncodeToString(ke3),
		"sealed":  base64.StdEncoding.EncodeToString(sealed),
	}, &fin); err != nil {
		return nil, err
	}
	raw, err := base64.StdEncoding.DecodeString(fin.Sealed)
	if err != nil {
		return nil, joinproto.ErrReply
	}
	r, err := j.OpenReply(raw)
	if err != nil {
		return nil, err
	}
	out := js.Global().Get("Object").New()
	out.Set("key_id", r.KeyID)
	out.Set("status", r.Status)
	out.Set("server_public_key", bytesToJS(r.ServerPublicKey))
	out.Set("confirmation_code", r.ConfirmationCode)
	return out, nil
}

// join(origin, password, code, label, publicSPKI Uint8Array) ->
// Promise<{key_id, status, server_public_key: Uint8Array, confirmation_code}>
func registerJoin(api js.Value) {
	api.Set("join", js.FuncOf(func(_ js.Value, a []js.Value) any {
		origin, password, code, label, spki := a[0].String(), a[1].String(), a[2].String(), a[3].String(), bytesFromJS(a[4])
		return promise(func() (any, error) { return passwordJoin(origin, password, code, label, spki) })
	}))
}

package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"testing"
	"time"
)

const browserKeyPath = "/api/channel/browser-key"

func TestBrowserChannelKeyOwnerJoinsThenTheChannelAcceptsTheEd25519Key(t *testing.T) {
	srv, api := channelGatewayStack(t)
	owner, err := mintJWT(wireOwnerID, "owner", 3600, api.keys.signingSecret(), time.Now().Unix(), "")
	if err != nil {
		t.Fatal(err)
	}
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	spki, _ := x509.MarshalPKIXPublicKey(pub)
	b64 := base64.StdEncoding.EncodeToString(spki)

	code, body := revokeCall(t, "POST", srv.URL+browserKeyPath, owner, `{"public_key":"`+b64+`","label":"Firefox on Mac"}`)
	if code != http.StatusOK {
		t.Fatalf("owner registration: want 200, got %d %s", code, body)
	}
	var res channelBrowserKeyResultDTO
	if err := json.Unmarshal([]byte(body), &res); err != nil {
		t.Fatal(err)
	}
	if res.Status != "active" || res.ServerFingerprint != channelKeyFingerprint(api.channelID.spki) ||
		res.ServerPublicKey != base64.StdEncoding.EncodeToString(api.channelID.spki) {
		t.Fatalf("unexpected result %+v", res)
	}
	k, _ := api.dal.GetChannelClientKey(res.KeyID)
	if k == nil || k.Kind != channelKeyKindBrowser || k.MachineID != "" || k.Label != "Firefox on Mac" {
		t.Fatalf("stored key %+v, want a browser key with the label", k)
	}

	code, body = revokeCall(t, "POST", srv.URL+browserKeyPath, owner, `{"public_key":"`+b64+`"}`)
	var again channelBrowserKeyResultDTO
	_ = json.Unmarshal([]byte(body), &again)
	if code != http.StatusOK || again.KeyID != res.KeyID {
		t.Fatalf("same key again: want 200 with key %s, got %d %s", res.KeyID, code, body)
	}

	c := channelClient(t, srv.URL, priv, api.channelID.spki)
	if code, body := channelCall(t, c, "GET", "/api/auth/status", owner, ""); code != http.StatusOK {
		t.Fatalf("through the channel with the browser key: want 200, got %d %s", code, body)
	}

	if _, err := api.dal.SetChannelClientKeyStatus(res.KeyID, channelKeyStatusRevoked); err != nil {
		t.Fatal(err)
	}
	if code, body := revokeCall(t, "POST", srv.URL+browserKeyPath, owner, `{"public_key":"`+b64+`"}`); code != http.StatusConflict {
		t.Fatalf("re-registering a removed key: want 409, got %d %s", code, body)
	}
}

func TestBrowserChannelKeyIsOwnerOnly(t *testing.T) {
	srv, api := channelGatewayStack(t)
	tok := putTestWarden(t, api, "m-box")
	b64 := newTestChannelKey(t)
	if code, body := revokeCall(t, "POST", srv.URL+browserKeyPath, tok, `{"public_key":"`+b64+`"}`); code != http.StatusForbidden {
		t.Fatalf("warden: want 403, got %d %s", code, body)
	}
	if code, _ := revokeCall(t, "POST", srv.URL+browserKeyPath, "", `{"public_key":"`+b64+`"}`); code != http.StatusUnauthorized {
		t.Fatalf("anonymous: want 401, got %d", code)
	}
}

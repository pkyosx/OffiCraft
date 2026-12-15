package joinproto

import (
	"bytes"
	"encoding/base64"
	"testing"
)

func TestPasskeyJoinChallenge(t *testing.T) {
	var v struct {
		Nonce       []byte `json:"nonce"`
		ServerSPKI  []byte `json:"server_spki"`
		BrowserSPKI []byte `json:"browser_spki"`
		Challenge   []byte `json:"challenge"`
	}
	readVectors(t, "passkey_join.json", &v)
	if got := PasskeyJoinChallenge(v.Nonce, v.ServerSPKI, v.BrowserSPKI); !bytes.Equal(got, v.Challenge) {
		t.Fatalf("challenge %x, want testdata/passkey_join.json's %x (the station's passkeyJoinChallenge wrote it)", got, v.Challenge)
	}
	if want := "7IHyn3VsUO_oAFkqlrkyXoba2zjWpBq_DYWGA5I19lc"; base64.RawURLEncoding.EncodeToString(v.Challenge) != want {
		t.Fatalf("testdata/passkey_join.json's challenge %s, want %s", base64.RawURLEncoding.EncodeToString(v.Challenge), want)
	}
}

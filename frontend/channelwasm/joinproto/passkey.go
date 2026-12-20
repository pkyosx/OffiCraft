package joinproto

import (
	"crypto/sha256"
	"shared"
)

// PasskeyJoinChallenge is the WebAuthn challenge of a passkey join. The
// station half is passkeyJoinChallenge in server/ocserverd; the two meet in
// testdata/passkey_join.json.
func PasskeyJoinChallenge(nonce, serverSPKI, browserSPKI []byte) []byte {
	h := sha256.New()
	h.Write([]byte(shared.ChannelPasskeyJoinLabel))
	for _, b := range [][]byte{nonce, serverSPKI, browserSPKI} {
		h.Write(lp(b))
	}
	return h.Sum(nil)
}

package main

// The passkey join: a browser that has not joined the encrypted channel joins
// and signs in with a registered owner passkey. Both steps run inside a join
// connection (api_machine_join.go): the browser key is the one the TLS
// handshake proved, and the token goes back inside that TLS connection.
//
// 🔴 No password and no TOTP code, and user verification is required: the
// same gate as a passkey sign-in (api_auth_passkey.go), by owner ruling. Do
// not add a TOTP step here, and do not relax user verification.
//
// ⚠️ It cannot prove the server to the browser: a relay that answers the
// handshake with its own key gets the browser to trust that key (first use).
// The challenge binds the browser key, so such a relay cannot carry the
// assertion on to this station. The owner accepted that difference from the
// password join.

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"log"
	"net/http"
	"shared"
	"strings"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
)

const (
	passkeyJoinNonceBytes = 32

	channelPasskeyJoinDirectMsg     = "a passkey join is only accepted inside a join connection of the encrypted channel"
	channelPasskeyJoinEnforceOffMsg = "enforce mode is off on this station: sign in instead (the browser joins the encrypted channel after the sign-in)"
	channelPasskeyJoinRefusedMsg    = "passkey join failed"
)

// passkeyJoinChallenge is the WebAuthn challenge of a passkey join. The browser
// half is frontend/channelwasm/joinproto; the two meet in
// testdata/passkey_join.json there.
func passkeyJoinChallenge(nonce, serverSPKI, browserSPKI []byte) []byte {
	h := sha256.New()
	h.Write([]byte(shared.ChannelPasskeyJoinLabel))
	for _, b := range [][]byte{nonce, serverSPKI, browserSPKI} {
		h.Write(joinLP(b))
	}
	return h.Sum(nil)
}

// passkeyJoinAvailable says nothing about whether a passkey is registered.
func (s *apiServer) passkeyJoinAvailable(r *http.Request) bool {
	if !s.channelEnforceOn() || s.channelID == nil {
		return false
	}
	_, refusal := s.passkeyRPIDOf(r.Host)
	return refusal == ""
}

func (s *apiServer) passkeyJoinPeer(w http.ResponseWriter, r *http.Request) (channelJoinPeer, bool) {
	peer, ok := channelJoinPeerFrom(r)
	switch {
	case !ok:
		writeError(w, http.StatusConflict, channelPasskeyJoinDirectMsg)
	case !s.channelEnforceOn():
		writeError(w, http.StatusConflict, channelPasskeyJoinEnforceOffMsg)
	case s.channelID == nil:
		writeError(w, http.StatusServiceUnavailable, channelUnavailableMsg)
	default:
		return peer, true
	}
	return channelJoinPeer{}, false
}

// No throttle slot, as passkey-login/begin: it does no credential work, and
// allowCredentials stays empty, so the answer is the same with or without a
// passkey.
func (s *apiServer) HandleChannelPasskeyJoinStartApiChannelJoinPasskeyStartPost(w http.ResponseWriter, r *http.Request) {
	peer, ok := s.passkeyJoinPeer(w, r)
	if !ok {
		return
	}
	if len(s.keys.signingSecret()) == 0 {
		writeError(w, http.StatusUnauthorized, "auth not configured")
		return
	}
	rpID, refusal := s.passkeyRPIDOf(r.Host)
	if refusal != "" {
		writeError(w, http.StatusBadRequest, refusal)
		return
	}
	origin, err := s.passkeyOriginOf(r)
	if err != nil {
		writePasskeyOriginError(w, err)
		return
	}
	if _, refusal := parseChannelPublicKey(base64.StdEncoding.EncodeToString(peer.SPKI)); refusal != "" {
		writeError(w, http.StatusUnprocessableEntity, refusal)
		return
	}
	nonce := make([]byte, passkeyJoinNonceBytes)
	if _, err := rand.Read(nonce); err != nil {
		internalError(w, err)
		return
	}
	serverSPKI := s.channelID.spki
	rp, err := s.passkeyRP(rpID, origin)
	if err != nil {
		internalError(w, err)
		return
	}
	assertion, session, err := rp.BeginDiscoverableLogin(
		webauthn.WithUserVerification(protocol.VerificationRequired),
		webauthn.WithChallenge(passkeyJoinChallenge(nonce, serverSPKI, peer.SPKI)))
	if err != nil {
		internalError(w, err)
		return
	}
	id, err := s.passkeyCeremonies.put(passkeyCeremony{
		purpose: passkeyPurposeJoin, rpID: rpID, origin: origin, session: *session,
		browserSPKI: bytes.Clone(peer.SPKI), serverSPKI: bytes.Clone(serverSPKI),
	}, time.Now())
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, channelPasskeyJoinStartResultDTO{
		JoinID:          id,
		ExpiresIn:       int(passkeyCeremonyTTL.Seconds()),
		Nonce:           base64.StdEncoding.EncodeToString(nonce),
		ServerPublicKey: base64.StdEncoding.EncodeToString(serverSPKI),
		Options:         assertion.Response,
	})
}

// 🔴 Every refusal is the same 401 after the floor, in the password join's
// pool. It must NOT call noteFactorRefusedAfterCorrectPassword nor count an
// unfinished join: a refused passkey says nothing about the password, and an
// anonymous caller could raise either at will.
func (s *apiServer) HandleChannelPasskeyJoinFinishApiChannelJoinPasskeyFinishPost(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	peer, ok := s.passkeyJoinPeer(w, r)
	if !ok {
		return
	}
	var body channelPasskeyJoinFinishBody
	if !decodeJSONBodyRequired(w, r, &body, "join_id", "credential") {
		return
	}
	release, wait, blocked := s.joinThrottle.beginUpTo(channelJoinMaxInFlight)
	if blocked {
		writeThrottled(w, wait)
		return
	}
	defer release()
	c, ok := s.passkeyCeremonies.take(body.JoinID, passkeyPurposeJoin, time.Now())
	// Asked again: the console page may have been turned off since the start, and
	// this can be another connection than the start's.
	origin, err := s.passkeyOriginOf(r)
	pageOff := errors.Is(err, errConsolePagePasskeyOff)
	if err != nil && !pageOff {
		internalError(w, err)
		return
	}
	var signer *Passkey
	// The server key is compared too although it is fixed for the life of the
	// process: a ceremony must never outlive the identity it was made under.
	if ok && !pageOff && bytes.Equal(c.browserSPKI, peer.SPKI) && bytes.Equal(c.serverSPKI, s.channelID.spki) {
		signer = s.verifyPasskeyAssertion(r.Host, origin, c, body.Credential)
	}
	if signer == nil {
		s.holdFailureFloor(started)
		writeError(w, http.StatusUnauthorized, channelPasskeyJoinRefusedMsg)
		return
	}
	label := "browser"
	if body.Label != nil {
		if l := strings.TrimSpace(*body.Label); l != "" {
			label = truncateRunes(l, channelKeyLabelMaxRunes)
		}
	}
	from := s.browserKeySourceOf(r)
	if passkeyFromConsolePage(r) {
		from.consolePageOrigin = origin
	}
	key, token, ttl, err := s.joinBrowser(peer.SPKI, label, from)
	if err != nil {
		writeBrowserKeyError(w, err)
		return
	}
	log.Printf("[channel] browser key %s (%s…) %q joined by passkey %s", key.ID, channelKeyFingerprint(peer.SPKI)[:16], label, signer.ID)
	writeJSON(w, http.StatusOK, channelPasskeyJoinResultDTO{
		KeyID: key.ID, Status: key.Status, ServerPublicKey: base64.StdEncoding.EncodeToString(c.serverSPKI),
		Token: token, ExpiresIn: ttl,
	})
	s.tellAssistantBrowserJoined(browserJoinByPasskey, key, signer.Name, time.Now())
}

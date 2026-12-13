package main

import (
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base64"
	"log"
	"net/http"
	"strings"
)

const (
	channelKeyNotAWardenMsg   = "only a machine (warden) credential can register a machine channel key"
	channelKeyConflictMsg     = "this machine already has a different channel key registered, or this key was removed; the attempt is recorded and the machine is marked"
	channelUnavailableMsg     = "the encrypted channel is not available on this server (identity key not loaded)"
	channelKeyLabelMaxRunes   = 128
	channelKeyMaxEncodedBytes = 1024
)

// parseChannelPublicKey accepts the client key types crypto/tls can present in
// TLS 1.3 (ECDSA P-256/P-384, Ed25519) and returns its canonical DER SPKI.
func parseChannelPublicKey(b64 string) ([]byte, string) {
	b64 = strings.TrimSpace(b64)
	if b64 == "" || len(b64) > channelKeyMaxEncodedBytes {
		return nil, "public_key must be base64 of a DER SubjectPublicKeyInfo"
	}
	der, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		return nil, "public_key is not valid base64 (standard alphabet)"
	}
	pub, err := x509.ParsePKIXPublicKey(der)
	if err != nil {
		return nil, "public_key is not a DER SubjectPublicKeyInfo"
	}
	switch pub.(type) {
	case *ecdsa.PublicKey, ed25519.PublicKey:
	default:
		return nil, "public_key must be an ECDSA or Ed25519 key"
	}
	canon, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		return nil, "public_key could not be re-encoded"
	}
	return canon, ""
}

// The caller authenticates with the machine credential it already holds, over
// whatever connection it has today; the server is the one deciding to trust
// the key (no client-minted identity). First registration wins; see
// registerMachineChannelKey for the conflict rule.
func (s *apiServer) HandleRegisterMachineChannelKeyApiMachinesChannelKeyPost(w http.ResponseWriter, r *http.Request) {
	machine, err := s.resolveMachine(currentActor(r))
	if err != nil {
		writeError(w, http.StatusForbidden, channelKeyNotAWardenMsg)
		return
	}
	var body channelKeyRegisterDTO
	if !decodeJSONBodyRequired(w, r, &body, "public_key") {
		return
	}
	spki, refusal := parseChannelPublicKey(body.PublicKey)
	if refusal != "" {
		writeError(w, http.StatusUnprocessableEntity, refusal)
		return
	}
	label := ""
	if body.Label != nil {
		label = truncateRunes(strings.TrimSpace(*body.Label), channelKeyLabelMaxRunes)
	}
	if s.channelID == nil {
		writeError(w, http.StatusServiceUnavailable, channelUnavailableMsg)
		return
	}
	key, verdict, err := s.dal.registerMachineChannelKey(machine.ID, spki, label, nowSecs())
	if err != nil {
		internalError(w, err)
		return
	}
	fp := channelKeyFingerprint(spki)
	switch verdict {
	case machineKeyConflict:
		log.Printf("[channel] REFUSED key registration for machine %s: a different key (%s…) already holds it; "+
			"presented %s…. Machine marked: two keys tried to register.", machine.ID,
			channelKeyFingerprint(key.PublicKey)[:16], fp[:16])
		writeError(w, http.StatusConflict, channelKeyConflictMsg)
		return
	case machineKeyRevoked:
		log.Printf("[channel] REFUSED key registration for machine %s: key %s… was removed by the Owner and is not "+
			"reactivated. Machine marked.", machine.ID, fp[:16])
		writeError(w, http.StatusConflict, channelKeyConflictMsg)
		return
	case machineKeyRegistered:
		log.Printf("[channel] registered machine key %s for %s (%s…)", key.ID, machine.ID, fp[:16])
	}
	writeJSON(w, http.StatusOK, channelKeyRegisterResultDTO{
		KeyID:           key.ID,
		MachineID:       machine.ID,
		ServerPublicKey: base64.StdEncoding.EncodeToString(s.channelID.spki),
		Status:          key.Status,
	})
}

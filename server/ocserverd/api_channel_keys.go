package main

import (
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"log"
	"net/http"
	"strings"
)

const (
	channelKeyNotAWardenMsg   = "only a machine (warden) credential can register a machine channel key"
	channelKeyConflictMsg     = "this key cannot be registered for this machine: the machine already has a different channel key, its keys were revoked, or this key was revoked or is registered to another identity; the attempt is recorded and the machine is marked"
	channelUnavailableMsg     = "the encrypted channel is not available on this server (identity key not loaded)"
	channelKeyTypeMsg         = "public_key must be an Ed25519 key or an ECDSA key on P-256, P-384 or P-521"
	channelKeyLabelMaxRunes   = 128
	channelKeyMaxEncodedBytes = 1024
)

// parseChannelPublicKey accepts only the key types the channel's TLS 1.3 can
// sign with (Ed25519; ECDSA on P-256, P-384, P-521) and returns its canonical
// DER SPKI. Anything else must be refused here: the first key registered holds
// the machine, so a key TLS cannot use would lock the machine out of the
// channel until it is reinstalled.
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
	switch k := pub.(type) {
	case ed25519.PublicKey:
	case *ecdsa.PublicKey:
		if k.Curve != elliptic.P256() && k.Curve != elliptic.P384() && k.Curve != elliptic.P521() {
			return nil, channelKeyTypeMsg
		}
	default:
		return nil, channelKeyTypeMsg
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
	if errors.Is(err, errNotFound) {
		writeError(w, http.StatusForbidden, channelKeyNotAWardenMsg)
		return
	}
	if err != nil {
		internalError(w, err)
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
	if errors.Is(err, errNotFound) {
		writeError(w, http.StatusForbidden, channelKeyNotAWardenMsg)
		return
	}
	if err != nil {
		internalError(w, err)
		return
	}
	fp := channelKeyFingerprint(spki)
	// Every refusal answers the same body: the caller is never told which
	// machine holds a key, only the server log names it.
	switch verdict {
	case machineKeyHeldElsewhere:
		holder := "machine " + key.MachineID
		if key.MachineID == "" {
			holder = key.Kind + " key " + key.ID
		}
		log.Printf("[channel] REFUSED key registration for machine %s: key %s… is already registered to %s. "+
			"Machine marked: one key presented for two identities.", machine.ID, fp[:16], holder)
		writeError(w, http.StatusConflict, channelKeyConflictMsg)
		return
	case machineKeyConflict:
		log.Printf("[channel] REFUSED key registration for machine %s: a different key (%s…) already holds it; "+
			"presented %s…. Machine marked: two keys tried to register.", machine.ID,
			channelKeyFingerprint(key.PublicKey)[:16], fp[:16])
		writeError(w, http.StatusConflict, channelKeyConflictMsg)
		return
	case machineKeyRevoked:
		marked := ""
		if key.MachineID != machine.ID {
			marked = " Machine marked: the key belonged to another identity."
		}
		log.Printf("[channel] REFUSED key registration for machine %s: key %s… was revoked (a deleted machine's key, "+
			"one a newer install replaced, or one reset on the server host) and is not reactivated.%s", machine.ID, fp[:16], marked)
		writeError(w, http.StatusConflict, channelKeyConflictMsg)
		return
	case machineKeyAfterRevocation:
		log.Printf("[channel] REFUSED key registration for machine %s: its channel keys were revoked, and only a new "+
			"install command joins it again; presented %s….", machine.ID, fp[:16])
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

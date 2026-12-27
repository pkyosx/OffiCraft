package main

import (
	"bytes"
	"encoding/base64"
	"errors"
	"log"
	"net/http"
	"strings"
)

const channelBrowserKeyRefusedMsg = "this key cannot be registered for a browser: it was revoked, or it belongs to a machine. Clear this site's data in the browser to create a new key"

var errChannelBrowserKeyRefused = errors.New(channelBrowserKeyRefusedMsg)

// Owner-only browser join after an ordinary login. The browser key goes
// straight to active: the owner credential already proves who is asking.
func (s *apiServer) HandleRegisterBrowserChannelKeyApiChannelBrowserKeyPost(w http.ResponseWriter, r *http.Request) {
	var body channelKeyRegisterDTO
	if !decodeJSONBodyRequired(w, r, &body, "public_key") {
		return
	}
	spki, refusal := parseChannelPublicKey(body.PublicKey)
	if refusal != "" {
		writeError(w, http.StatusUnprocessableEntity, refusal)
		return
	}
	if s.channelID == nil {
		writeError(w, http.StatusServiceUnavailable, channelUnavailableMsg)
		return
	}
	label := "browser"
	if body.Label != nil && strings.TrimSpace(*body.Label) != "" {
		label = truncateRunes(strings.TrimSpace(*body.Label), channelKeyLabelMaxRunes)
	}
	key, created, err := s.dal.registerBrowserChannelKey(spki, label, nowSecs(), channelPeerKeyID(r))
	if err != nil {
		writeBrowserKeyError(w, err)
		return
	}
	if created {
		log.Printf("[channel] registered browser key %s (%s…) %q", key.ID, channelKeyFingerprint(spki)[:16], label)
	}
	res := channelBrowserKeyResultDTO{
		KeyID:             key.ID,
		ServerPublicKey:   base64.StdEncoding.EncodeToString(s.channelID.spki),
		ServerFingerprint: channelKeyFingerprint(s.channelID.spki),
		Status:            key.Status,
	}
	// Only a key presented through the channel it opens: the token this answer
	// then carries must not cross a direct connection, where whoever relays it
	// could read it.
	turnedOn := false
	if peer, ok := channelPeerFrom(r.Context()); ok && peer.KeyID == key.ID {
		if turnedOn, err = s.autoEnforceOnFirstBrowser(); err != nil {
			internalError(w, err)
			return
		}
	}
	if turnedOn {
		token, ttl, err := s.freshOwnerToken()
		if err != nil {
			internalError(w, err)
			return
		}
		res.Enforce, res.Token, res.ExpiresIn = &turnedOn, token, ttl
	}
	writeJSON(w, http.StatusOK, res)
}

func channelPeerKeyID(r *http.Request) string {
	peer, _ := channelPeerFrom(r.Context())
	return peer.KeyID
}

func writeBrowserKeyError(w http.ResponseWriter, err error) {
	var peerRefusal channelKeyRefusal
	switch {
	case errors.As(err, &peerRefusal):
		writeError(w, http.StatusForbidden, channelKeyRefusedMsgPrefix+err.Error())
	case errors.Is(err, errChannelBrowserKeyRefused):
		writeError(w, http.StatusConflict, channelBrowserKeyRefusedMsg)
	default:
		internalError(w, err)
	}
}

// peerKeyActiveOn: the key was looked up when the request was let in, and a
// revoke may have committed since.
func peerKeyActiveOn(tx *writeTx, keyID string) error {
	peer, err := oneChannelClientKey(tx.QueryRow(`SELECT `+channelClientKeyColumns+`
		FROM channel_client_key WHERE id = ?`, keyID))
	if err != nil {
		return err
	}
	if peer == nil {
		return refuseChannelKey("client key %s is not registered", keyID)
	}
	if peer.Status != channelKeyStatusActive {
		return refuseChannelKey("client key %s is %s", peer.ID, peer.Status)
	}
	return nil
}

// peerKeyID is the channel key the request came through, "" for none.
func (d *DAL) registerBrowserChannelKey(spki []byte, label string, now float64, peerKeyID string) (ChannelClientKey, bool, error) {
	var out ChannelClientKey
	created := false
	err := d.inTx(func(tx *writeTx) error {
		if peerKeyID != "" {
			if err := peerKeyActiveOn(tx, peerKeyID); err != nil {
				return err
			}
		}
		cur, err := oneChannelClientKey(tx.QueryRow(`SELECT `+channelClientKeyColumns+`
			FROM channel_client_key WHERE public_key = ?`, spki))
		if err != nil {
			return err
		}
		if cur != nil {
			// A revoked browser key stays revoked: the same page registering it
			// again would undo the server host's reset unnoticed.
			if cur.MachineID != "" || cur.Status != channelKeyStatusActive || !bytes.Equal(cur.PublicKey, spki) {
				return errChannelBrowserKeyRefused
			}
			out = *cur
			return nil
		}
		out = ChannelClientKey{
			ID:        "ck-" + newHexID(12),
			PublicKey: spki,
			Kind:      channelKeyKindBrowser,
			Label:     label,
			Status:    channelKeyStatusActive,
			CreatedTS: now,
		}
		created = true
		return insertChannelClientKeyOn(tx, out)
	})
	return out, created, err
}

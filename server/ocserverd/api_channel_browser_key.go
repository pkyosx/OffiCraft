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
	key, created, err := s.dal.registerBrowserChannelKey(spki, label, nowSecs())
	if errors.Is(err, errChannelBrowserKeyRefused) {
		writeError(w, http.StatusConflict, channelBrowserKeyRefusedMsg)
		return
	}
	if err != nil {
		internalError(w, err)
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

func (d *DAL) registerBrowserChannelKey(spki []byte, label string, now float64) (ChannelClientKey, bool, error) {
	var out ChannelClientKey
	created := false
	err := d.inTx(func(tx *writeTx) error {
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

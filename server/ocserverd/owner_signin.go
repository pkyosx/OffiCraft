package main

import (
	"log"
	"net/http"
	"slices"
	"time"
)

// An owner token given to a browser that came from the console page is tied to
// that browser's channel key: it carries the key's id and is refused once the
// key is not active, so turning the page off ends the sign-in on every path.
//
// 🔴 Every owner token is issued through this file. One issued elsewhere without
// the claim would outlive the page it was given to.

// ownerTokenKeyID: tied is also true for a claim that names no usable key, which
// the gate then refuses.
func ownerTokenKeyID(claims map[string]any) (keyID string, tied bool) {
	if scope, _ := claims["scope"].(string); scope != "owner" {
		return "", false
	}
	raw, tied := claims["channel_key_id"]
	keyID, _ = raw.(string)
	return keyID, tied
}

func (s *apiServer) channelKeyActive(keyID string) bool {
	key, err := s.dal.GetChannelClientKey(keyID)
	if err != nil {
		log.Printf("[auth] WARN: channel key %s could not be read; an owner token tied to it counts as revoked: %v", keyID, err)
		return false
	}
	return key != nil && key.Status == channelKeyStatusActive
}

// presentedTokenKeyID also reads the token on a public route, which passes no
// auth gate.
func (s *apiServer) presentedTokenKeyID(r *http.Request) string {
	claims := claimsFromContext(r.Context())
	if token := extractToken(r); claims == nil && token != "" {
		claims, _, _ = verifyJWTAnyKey(s.keys, token, time.Now().Unix())
	}
	keyID, _ := ownerTokenKeyID(claims)
	return keyID
}

// ownerTokenKeyFor is the key that an owner token issued on r is tied to, or "".
// The presented token comes first: otherwise a page's session could swap itself
// for an untied one through any other channel key.
func (s *apiServer) ownerTokenKeyFor(r *http.Request) (string, error) {
	if keyID := s.presentedTokenKeyID(r); keyID != "" {
		return keyID, nil
	}
	peer, ok := channelPeerFrom(r.Context())
	if !ok || peer.KeyKind != channelKeyKindBrowser {
		return "", nil
	}
	return s.ifConsolePageKey(peer.KeyID)
}

func (s *apiServer) ifConsolePageKey(keyID string) (string, error) {
	ids, err := readConsolePageKeys(s.dal.rdb)
	unreadable := isUnreadableSetting(err)
	if err != nil && !unreadable {
		return "", err
	}
	// 🔴 The key's status is read after the list: turning the page off takes the
	// key off the list as it revokes it, and one revoked since the request was let
	// in must not get an untied sign-in.
	// With a damaged list any key may be the page's. Tying one that is not only
	// ends its sign-in together with the key.
	if unreadable || slices.Contains(ids, keyID) || !s.channelKeyActive(keyID) {
		return keyID, nil
	}
	return "", nil
}

func (s *apiServer) mintOwnerToken(ttl, now int64, channelKeyID string) (string, error) {
	exp := now + ttl
	return mintJWTClaims(jwtClaims{Sub: wireOwnerID, Scope: "owner", Iat: now, Exp: &exp, ChannelKeyID: channelKeyID}, s.keys.signingSecret())
}

func (s *apiServer) writeOwnerToken(w http.ResponseWriter, r *http.Request, ttl, now int64) {
	if len(s.keys.signingSecret()) == 0 {
		writeError(w, http.StatusUnauthorized, "auth not configured")
		return
	}
	keyID, err := s.ownerTokenKeyFor(r)
	if err != nil {
		internalError(w, err)
		return
	}
	token, err := s.mintOwnerToken(ttl, now, keyID)
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, tokenDTO{
		Token:     token,
		TokenType: "bearer",
		ExpiresIn: ttl,
		OwnerID:   wireOwnerID,
	})
}

// freshOwnerToken is the credential handed back to the browser whose request
// turned enforce mode on: every token it held stopped verifying.
func (s *apiServer) freshOwnerToken(r *http.Request) (string, int64, error) {
	keyID, err := s.ownerTokenKeyFor(r)
	if err != nil {
		return "", 0, err
	}
	ttl := s.ownerTokenTTLValue()
	token, err := s.mintOwnerToken(ttl, time.Now().Unix(), keyID)
	return token, ttl, err
}

// joinBrowser stores the key of a browser that joins and signs it in.
func (s *apiServer) joinBrowser(spki []byte, label string, from ...browserKeySource) (key ChannelClientKey, token string, ttl int64, err error) {
	// Before the key is stored: a station that cannot sign must not store a key
	// it cannot hand a session to.
	if len(s.keys.signingSecret()) == 0 {
		return key, "", 0, errNoSigningKey
	}
	key, _, err = s.registerBrowserKey(spki, label, from...)
	if err != nil {
		return key, "", 0, err
	}
	tiedTo, err := s.ifConsolePageKey(key.ID)
	if err != nil {
		return key, "", 0, err
	}
	ttl = s.ownerTokenTTLValue()
	token, err = s.mintOwnerToken(ttl, time.Now().Unix(), tiedTo)
	return key, token, ttl, err
}

package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
)

// The one page browsers may join from. A var so bin/build can stamp another one
// at link time (OC_CONSOLE_PAGE_URL): only the page of whoever signs a console
// opens it, so a build signed with other keys needs its own.
var consolePageURL = "https://pkyosx.github.io/OffiCraft/"

const (
	// 🔴 Keep both out of GET/PATCH /api/settings, for the reason
	// settingChannelEnforce gives.
	settingConsolePage = "transport.console_page"
	// The ids of the browser keys that joined from the console page. The list
	// and the keys' status change only together, in one transaction: a key
	// missing here outlives turning the page off.
	settingConsolePageKeys = "transport.console_page_keys"

	consolePagePreflightMaxAge = "600"
	// How long the connection that carried the call stays open when its own key
	// was revoked by it: the answer still has to cross the relay to the browser.
	consolePageCallerCloseDelay = 2 * time.Second

	consolePageNeedsEnforceMsg = "the console page can be turned on only while enforce mode is on: turn enforce mode on first"
	consolePageOffJoinMsg      = "a browser cannot join from the console page while that page is turned off"
	consolePageJoinRefusedMsg  = "the join did not complete: the console page was turned off meanwhile"

	consolePagePasskeyRegisterMsg = "a passkey cannot be added from a browser that joined from the console page on another web address: open the station at its own address to add one"
	consolePagePasskeyOffMsg      = "a passkey cannot be used from the console page while that page is turned off"
)

var (
	errConsolePageNeedsEnforce = errors.New(consolePageNeedsEnforceMsg)
	errConsolePageJoinRefused  = errors.New(consolePageJoinRefusedMsg)
	errConsolePagePasskeyOff   = errors.New(consolePagePasskeyOffMsg)
)

type consolePageSetting struct {
	Enabled bool `json:"enabled"`
	// The page the recorded keys joined from. It differs from consolePageURL only
	// until adoptConsolePageURL has run.
	URL string `json:"url"`
}

func (p consolePageSetting) dto() ChannelConsolePageStateDTO {
	return ChannelConsolePageStateDTO{Enabled: p.Enabled, Url: consolePageURL}
}

// unreadableSettingError: the value was read but makes no sense, unlike a
// database that could not be read. The caller may go on as if it were not set.
type unreadableSettingError struct{ error }

func unreadableSetting(key string, err error) error {
	return unreadableSettingError{fmt.Errorf("settings %s: not valid JSON: %v", key, err)}
}

func isUnreadableSetting(err error) bool {
	var unreadable unreadableSettingError
	return errors.As(err, &unreadable)
}

// readConsolePage answers the page as never set beside an unreadableSettingError.
func readConsolePage(q sqlRowQuerier) (consolePageSetting, error) {
	neverSet := consolePageSetting{URL: consolePageURL}
	raw, err := getSettingOn(q, settingConsolePage)
	if err != nil || raw == nil {
		return neverSet, err
	}
	out := neverSet
	if err := json.Unmarshal([]byte(*raw), &out); err != nil {
		return neverSet, unreadableSetting(settingConsolePage, err)
	}
	return out, nil
}

func putConsolePageOn(tx *writeTx, p consolePageSetting) error {
	blob, err := json.Marshal(p)
	if err != nil {
		return err
	}
	return putSettingOn(tx, settingConsolePage, string(blob))
}

var channelKeyIDInText = regexp.MustCompile(`\bck-[0-9a-f]{12}\b`)

// readConsolePageKeys answers, beside an unreadableSettingError, the ids that
// can still be made out in the damaged value.
func readConsolePageKeys(q sqlRowQuerier) ([]string, error) {
	raw, err := getSettingOn(q, settingConsolePageKeys)
	if err != nil || raw == nil {
		return nil, err
	}
	var ids []string
	if err := json.Unmarshal([]byte(*raw), &ids); err != nil {
		return channelKeyIDInText.FindAllString(*raw, -1), unreadableSetting(settingConsolePageKeys, err)
	}
	return ids, nil
}

func recordConsolePageKeyOn(tx *writeTx, keyID string) error {
	ids, err := readConsolePageKeys(tx)
	if err != nil || slices.Contains(ids, keyID) {
		return err
	}
	blob, err := json.Marshal(append(ids, keyID))
	if err != nil {
		return err
	}
	return putSettingOn(tx, settingConsolePageKeys, string(blob))
}

func onConsolePageKeyListOn(tx *writeTx, keyID string) (bool, error) {
	ids, err := readConsolePageKeys(tx)
	if isUnreadableSetting(err) {
		// Refusing would stop browsers that never saw the page. A key missing from
		// the damaged list outlives the page itself already.
		log.Printf("[channel] WARN: %v", err)
		err = nil
	}
	return slices.Contains(ids, keyID), err
}

// revokeConsolePageKeysOn returns every key it took off the list. unreadable:
// the list was damaged, so a key that joined from the page may be left active.
func revokeConsolePageKeysOn(tx *writeTx) (ids []string, unreadable bool, err error) {
	ids, err = readConsolePageKeys(tx)
	unreadable = isUnreadableSetting(err)
	if err != nil && !unreadable {
		return nil, false, err
	}
	for _, id := range ids {
		if _, err := tx.Exec(`UPDATE channel_client_key SET status = 'revoked' WHERE id = ? AND kind = 'browser' AND status = 'active'`, id); err != nil {
			return nil, unreadable, err
		}
	}
	return ids, unreadable, deleteSettingOn(tx, settingConsolePageKeys)
}

func channelEnforceStoredOn(q sqlRowQuerier) (bool, error) {
	v, err := getSettingOn(q, settingChannelEnforce)
	return v != nil && *v == "true", err
}

// storeConsolePageOn revokes the keys recorded so far and returns them.
func storeConsolePageOn(tx *writeTx, p consolePageSetting) ([]string, error) {
	if err := putConsolePageOn(tx, p); err != nil {
		return nil, err
	}
	revoked, unreadable, err := revokeConsolePageKeysOn(tx)
	if unreadable {
		log.Printf("[channel] WARN: %s", consolePageKeysUnreadableMsg)
	}
	return revoked, err
}

// adoptConsolePageURL cuts off the browsers that joined from the page of an
// earlier build, or from one the Owner could still set in an earlier version:
// this build lets nobody join there. The page stays on or off. earlier is ""
// when there was no other page.
func (d *DAL) adoptConsolePageURL() (earlier string, revoked int, err error) {
	err = d.inTx(func(tx *writeTx) error {
		cur, err := readConsolePage(tx)
		if isUnreadableSetting(err) {
			// It counts as off, and saving it again revokes the keys.
			log.Printf("[channel] WARN: %v", err)
			return nil
		}
		if err != nil || cur.URL == consolePageURL {
			return err
		}
		ids, err := storeConsolePageOn(tx, consolePageSetting{Enabled: cur.Enabled, URL: consolePageURL})
		earlier, revoked = cur.URL, len(ids)
		return err
	})
	return earlier, revoked, err
}

// changeConsolePage turns the page on or off and, when that changes anything,
// revokes the keys recorded so far and returns them.
// callerKeyIDs are the channel key the request came through and the one its owner
// token is tied to, "" for none: without them, a save the page had waiting would
// turn it on again right after the Owner turned it off.
func (d *DAL) changeConsolePage(enabled bool, callerKeyIDs ...string) (revoked []string, err error) {
	want := consolePageSetting{Enabled: enabled, URL: consolePageURL}
	err = d.inTx(func(tx *writeTx) error {
		for _, id := range callerKeyIDs {
			if id == "" {
				continue
			}
			if err := peerKeyActiveOn(tx, id); err != nil {
				return err
			}
		}
		if enabled {
			on, err := channelEnforceStoredOn(tx)
			if err != nil {
				return err
			}
			if !on {
				return errConsolePageNeedsEnforce
			}
		}
		cur, err := readConsolePage(tx)
		if isUnreadableSetting(err) {
			log.Printf("[channel] WARN: replacing the console page setting: %v", err)
		} else if err != nil || cur == want {
			return err
		}
		revoked, err = storeConsolePageOn(tx, want)
		return err
	})
	if err != nil {
		return nil, err
	}
	return revoked, nil
}

const consolePageKeysUnreadableMsg = "the list of the browser keys that joined from the console page (" + settingConsolePageKeys + ") was damaged: " +
	"only the keys still readable in it were revoked. To be sure that no other one is left, run `ocserverd channel-browser-reset`, which revokes every browser's key"

// consolePageTurnedOff is what `channel-enforce off` did about the console page.
type consolePageTurnedOff struct {
	page           consolePageSetting // as it was before
	pageUnreadable bool
	revoked        int
	keysUnreadable bool
}

// turnConsolePageOffOn is the host CLI's half. It is the way out of a lockout,
// so a damaged value must not stop it.
func turnConsolePageOffOn(tx *writeTx) (off consolePageTurnedOff, err error) {
	off.page, err = readConsolePage(tx)
	switch {
	case isUnreadableSetting(err):
		off.pageUnreadable = true
		err = deleteSettingOn(tx, settingConsolePage)
	case err == nil && off.page.Enabled:
		err = putConsolePageOn(tx, consolePageSetting{URL: off.page.URL})
	}
	if err != nil {
		return off, err
	}
	ids, unreadable, err := revokeConsolePageKeysOn(tx)
	if err != nil {
		return off, err
	}
	off.revoked, off.keysUnreadable = len(ids), unreadable
	return off, nil
}

// consolePageAllowsOn answers from the stored switches, so that a join and the
// page being turned off, in this process or by the host CLI, are ordered by
// their transactions.
func consolePageAllowsOn(q sqlRowQuerier, origin string) (bool, error) {
	if origin != consolePageOrigin() {
		return false, nil
	}
	page, err := readConsolePage(q)
	if isUnreadableSetting(err) {
		log.Printf("[channel] WARN: console page counted as off: %v", err)
		return false, nil
	}
	if err != nil || !page.Enabled {
		return false, err
	}
	return channelEnforceStoredOn(q)
}

// GET /.well-known/webauthn
func (s *apiServer) HandleWebauthnRelatedOriginsWellKnownWebauthnGet(w http.ResponseWriter, r *http.Request) {
	origin := consolePageOrigin()
	allowed, err := consolePageAllowsOn(s.dal.rdb, origin)
	if err != nil {
		internalError(w, err)
		return
	}
	// A kept answer would outlive the switch.
	w.Header().Set("Cache-Control", "no-store")
	if !allowed {
		writeError(w, http.StatusNotFound, "no other origin may use this station's passkeys")
		return
	}
	writeJSON(w, http.StatusOK, WebauthnRelatedOriginsDTO{Origins: []string{origin}})
}

var consolePageURLForm = regexp.MustCompile(`^(https?)://([a-z0-9.-]+(?::[0-9]+)?)/(?:[^?#\\\s]*/)?$`)

// consolePageOrigin is the page's origin exactly as a browser sends it in
// Origin, or "" when the binary was built with an address no browser matches.
func consolePageOrigin() string {
	m := consolePageURLForm.FindStringSubmatch(consolePageURL)
	if m == nil || m[1]+"://"+m[2] != browserOriginOf(m[2]) {
		return ""
	}
	return m[1] + "://" + m[2]
}

// browserOriginOf writes the origin of a Host header the way browsers do.
func browserOriginOf(host string) string {
	origin := strings.ToLower(baseURLForHost(host))
	if strings.HasPrefix(origin, "https:") {
		return strings.TrimSuffix(origin, ":443")
	}
	return strings.TrimSuffix(origin, ":80")
}

// consolePagePaths is everything the console page asks of the API on a direct
// connection, with its one method: what it needs to join the encrypted
// channel. (The signed console it runs is public: console_bundle.go.) 🔴 Never add a path that answers to a credential: everything else
// that page does goes through /api/channel, and a CORS grant here would open
// that path to the page outside the channel.
var consolePagePaths = map[string]string{
	"/api/auth/status":         http.MethodGet,
	"/api/channel/join/start":  http.MethodPost,
	"/api/channel/join/finish": http.MethodPost,
}

type consolePageOriginKey struct{}

// consolePageOriginOf is the console page the request came from, or "".
func consolePageOriginOf(r *http.Request) string {
	origin, _ := r.Context().Value(consolePageOriginKey{}).(string)
	return origin
}

// consolePageCORS stands outside the enforce gate, which would refuse the
// preflight: a browser sends that without any of the request's own proof.
func (s *apiServer) consolePageCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, ok := consolePagePaths[r.URL.Path]
		if !ok {
			next.ServeHTTP(w, r)
			return
		}
		h := w.Header()
		h.Add("Vary", "Origin")
		origin := r.Header.Get("Origin")
		if origin == "" || originIsOwn(origin, r.Host) || !s.consolePageAllows(origin) {
			next.ServeHTTP(w, r)
			return
		}
		h.Set("Access-Control-Allow-Origin", origin)
		if r.Method == http.MethodOptions && r.Header.Get("Access-Control-Request-Method") != "" {
			h.Set("Access-Control-Allow-Methods", method)
			h.Set("Access-Control-Allow-Headers", "Content-Type")
			h.Set("Access-Control-Max-Age", consolePagePreflightMaxAge)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), consolePageOriginKey{}, origin)))
	})
}

// browserOriginConn is a channel connection whose WebSocket request named the
// page that opened it. own: that page is this station's, by the request's Host.
type browserOriginConn struct {
	net.Conn
	origin string
	own    bool
}

// passkeyOriginOf is the origin a passkey ceremony on r has to be signed at:
// the station's own, or the console page's for a ceremony from there, with
// errConsolePagePasskeyOff while that page is off.
//
// The WebSocket's Origin crosses the relay readable and can be altered there.
// That gains nothing: the browser signs its page's real origin into the answer.
func (s *apiServer) passkeyOriginOf(r *http.Request) (string, error) {
	if !passkeyFromConsolePage(r) {
		return baseURLForHost(r.Host), nil
	}
	origin := consolePageOrigin()
	allowed, err := consolePageAllowsOn(s.dal.rdb, origin)
	if err == nil && !allowed {
		err = errConsolePagePasskeyOff
	}
	return origin, err
}

// passkeyFromConsolePage holds while the page is off too, and for a request that
// names the page only in Host: a passkey made at the page's own address must not
// stay a way in after the page was turned off.
// Only an origin that is the page's counts: behind a proxy that rewrites Host,
// the station's own address does not look like its own either.
func passkeyFromConsolePage(r *http.Request) bool {
	// Not requestViaChannel: a join connection has no registered key yet.
	c, ok := r.Context().Value(channelConnKey{}).(*tls.Conn)
	if !ok {
		return false
	}
	opened, _ := c.NetConn().(browserOriginConn)
	pageOrigin := consolePageOrigin()
	if opened.origin == pageOrigin {
		return !opened.own
	}
	return browserOriginOf(r.Host) == pageOrigin
}

func writePasskeyOriginError(w http.ResponseWriter, err error) {
	if errors.Is(err, errConsolePagePasskeyOff) {
		writeError(w, http.StatusForbidden, consolePagePasskeyOffMsg)
		return
	}
	internalError(w, err)
}

// passwordJoinSourceOf names the page also while it is off. The browser
// refuses the page the answer then, but not when a proxy in front of the station
// adds CORS headers of its own.
func (s *apiServer) passwordJoinSourceOf(r *http.Request) browserKeySource {
	from := s.browserKeySourceOf(r)
	origin := r.Header.Get("Origin")
	if origin != "" && !originIsOwn(origin, r.Host) && origin == consolePageOrigin() {
		from.consolePageOrigin = origin
	}
	return from
}

// refusePasskeyFromConsolePageOn: a passkey would let its page back in after it
// was turned off, and no revoke reaches it.
func refusePasskeyFromConsolePageOn(tx *writeTx, from browserKeySource) error {
	fromPage, err := from.comesFromConsolePageOn(tx)
	var peerRefusal channelKeyRefusal
	if errors.As(err, &peerRefusal) {
		return refuseInTx(http.StatusForbidden, channelKeyRefusedMsgPrefix+err.Error())
	}
	if err == nil && fromPage {
		return refuseInTx(http.StatusForbidden, consolePagePasskeyRegisterMsg)
	}
	return err
}

func originIsOwn(origin, host string) bool {
	_, originHost, _ := strings.Cut(origin, "://")
	return strings.EqualFold(originHost, host)
}

func (s *apiServer) consolePageAllows(origin string) bool {
	allowed, err := consolePageAllowsOn(s.dal.rdb, origin)
	if err != nil {
		log.Printf("[channel] WARN: console page setting unreadable; no cross-origin answer: %v", err)
	}
	return allowed && err == nil
}

// POST /api/channel/console-page
func (s *apiServer) HandleChannelConsolePageApiChannelConsolePagePost(w http.ResponseWriter, r *http.Request) {
	var body ChannelConsolePageDTO
	if !decodeJSONBodyRequired(w, r, &body, "enabled") {
		return
	}
	peer, _ := channelPeerFrom(r.Context())
	revoked, err := s.changeConsolePage(body.Enabled, peer.KeyID, s.presentedTokenKeyID(r))
	if errors.Is(err, errConsolePageNeedsEnforce) {
		writeError(w, http.StatusConflict, consolePageNeedsEnforceMsg)
		return
	}
	var callerRefusal channelKeyRefusal
	if errors.As(err, &callerRefusal) {
		writeError(w, http.StatusForbidden, channelKeyRefusedMsgPrefix+err.Error())
		return
	}
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, consolePageSetting{Enabled: body.Enabled}.dto())
	s.closeRevokedConsolePageConns(r, revoked)
}

func (s *apiServer) closeRevokedConsolePageConns(r *http.Request, revoked []string) {
	if len(revoked) == 0 || s.channel == nil {
		return
	}
	log.Printf("[channel] console page setting changed: revoked %d browser key(s) that joined from it", len(revoked))
	caller, _ := r.Context().Value(channelConnKey{}).(net.Conn)
	go s.channel.closeKeyConns(revoked, caller)
	time.AfterFunc(consolePageCallerCloseDelay, func() { s.channel.closeKeyConns(revoked, nil) })
}

func (s *apiServer) changeConsolePage(enabled bool, callerKeyIDs ...string) ([]string, error) {
	if s.channelEnforce == nil {
		return s.dal.changeConsolePage(enabled, callerKeyIDs...)
	}
	return s.channelEnforce.consolePageKeys.change(func() ([]string, error) { return s.dal.changeConsolePage(enabled, callerKeyIDs...) })
}

// registerBrowserKey is the one way a browser key is stored by this process.
func (s *apiServer) registerBrowserKey(spki []byte, label string, from ...browserKeySource) (ChannelClientKey, bool, error) {
	if s.channelEnforce == nil {
		key, created, _, err := s.dal.registerBrowserChannelKey(spki, label, nowSecs(), from...)
		return key, created, err
	}
	var key ChannelClientKey
	var created bool
	err := s.channelEnforce.consolePageKeys.add(func() (string, error) {
		var recorded bool
		var err error
		key, created, recorded, err = s.dal.registerBrowserChannelKey(spki, label, nowSecs(), from...)
		if !recorded {
			return "", err
		}
		return key.ID, err
	})
	return key, created, err
}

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
	"net/netip"
	"net/url"
	"regexp"
	"shared"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	// 🔴 Keep both out of GET/PATCH /api/settings, for the reason
	// settingChannelEnforce gives.
	settingConsolePage = "transport.console_page"
	// The ids of the browser keys that joined from the console page. The list
	// and the keys' status change only together, in one transaction: a key
	// missing here outlives turning the page off.
	settingConsolePageKeys = "transport.console_page_keys"

	consolePageDefaultURL  = "https://pkyosx.github.io/OffiCraft/"
	consolePageURLMaxBytes = 2048

	consolePagePreflightMaxAge = "600"
	// How long the connection that carried the call stays open when its own key
	// was revoked by it: the answer still has to cross the relay to the browser.
	consolePageCallerCloseDelay = 2 * time.Second

	consolePageNeedsEnforceMsg = "the console page can be turned on only while enforce mode is on: turn enforce mode on first"
	consolePageOffJoinMsg      = "a browser cannot join from the console page while that page is turned off"
	consolePageJoinRefusedMsg  = "the join did not complete: the console page was turned off or its address changed meanwhile"

	consolePagePasskeyRegisterMsg = "a passkey cannot be added from a browser that joined from the console page on another web address: open the station at its own address to add one"
	consolePagePasskeyJoinMsg     = "a passkey cannot join from the console page on another web address: join with the password, or open the station at its own address"
)

var (
	errConsolePageNeedsEnforce = errors.New(consolePageNeedsEnforceMsg)
	errConsolePageJoinRefused  = errors.New(consolePageJoinRefusedMsg)
)

type consolePageSetting struct {
	Enabled bool   `json:"enabled"`
	URL     string `json:"url"`
}

func (p consolePageSetting) dto() ChannelConsolePageStateDTO {
	return ChannelConsolePageStateDTO{Enabled: p.Enabled, Url: p.URL, DefaultUrl: consolePageDefaultURL}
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
	neverSet := consolePageSetting{URL: consolePageDefaultURL}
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

// changeConsolePage stores want and, when that changes anything, revokes the
// keys recorded so far and returns them.
// callerKeyIDs are the channel key the request came through and the one its owner
// token is tied to, "" for none: without them, a save the page had waiting would
// turn it on again right after the Owner turned it off.
func (d *DAL) changeConsolePage(want consolePageSetting, callerKeyIDs ...string) (revoked []string, err error) {
	err = d.inTx(func(tx *writeTx) error {
		for _, id := range callerKeyIDs {
			if id == "" {
				continue
			}
			if err := peerKeyActiveOn(tx, id); err != nil {
				return err
			}
		}
		if want.Enabled {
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
		if err := putConsolePageOn(tx, want); err != nil {
			return err
		}
		var unreadable bool
		if revoked, unreadable, err = revokeConsolePageKeysOn(tx); err != nil {
			return err
		}
		if unreadable {
			log.Printf("[channel] WARN: %s", consolePageKeysUnreadableMsg)
		}
		return nil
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
	page, err := readConsolePage(q)
	if err != nil || !page.Enabled || consolePageOrigin(page.URL) != origin {
		return false, err
	}
	return channelEnforceStoredOn(q)
}

var (
	consolePageHost   = regexp.MustCompile(`^[a-z0-9_-]+(\.[a-z0-9_-]+)*\.?$`)
	numberAsLastLabel = regexp.MustCompile(`(^|\.)([0-9]+|0x[0-9a-f]*)\.?$`)
)

// parseConsolePageURL answers the address as stored and its origin exactly as
// a browser sends it in Origin: any other spelling would never match and would
// look configured. refusal is "" when raw is accepted.
func parseConsolePageURL(raw string) (page, origin, refusal string) {
	if len(raw) > consolePageURLMaxBytes {
		return "", "", fmt.Sprintf("url must be at most %d bytes", consolePageURLMaxBytes)
	}
	// Looked for in the text: net/url drops an empty query or fragment, and
	// browsers read a backslash as a slash.
	if strings.ContainsAny(raw, `?#\`) {
		return "", "", "url must not have a query, a fragment or a backslash"
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Opaque != "" {
		return "", "", "url must be a full address like " + consolePageDefaultURL
	}
	if u.User != nil {
		return "", "", "url must not have a user name or password"
	}
	host, port, portOK := consolePageHostPort(strings.ToLower(u.Host))
	if !portOK {
		return "", "", "url has a port that is not a number from 1 to 65535"
	}
	if !consolePageHost.MatchString(host) || !browserKeepsHostAsWritten(host) {
		return "", "", "url must name its host in plain letters, digits, dots and hyphens (an international name in its xn-- form)"
	}
	defaultPort := "443"
	switch {
	case u.Scheme == "https":
	case u.Scheme == "http" && shared.IsLoopbackHost(host):
		defaultPort = "80"
	default:
		return "", "", "url must use https (http only for localhost and 127.0.0.1)"
	}
	origin = u.Scheme + "://" + host
	if port != "" && port != defaultPort {
		origin += ":" + port
	}
	path := u.EscapedPath()
	if dir, ok := strings.CutSuffix(path, "/index.html"); ok {
		path = dir
	}
	if !strings.HasSuffix(path, "/") {
		path += "/"
	}
	return origin + path, origin, ""
}

func consolePageHostPort(hostport string) (host, port string, ok bool) {
	host, port, hasPort := strings.Cut(hostport, ":")
	if !hasPort {
		return host, "", true
	}
	n, err := strconv.ParseUint(port, 10, 16)
	if err != nil || n == 0 {
		return host, "", false
	}
	return host, strconv.FormatUint(n, 10), true
}

// browserKeepsHostAsWritten: a browser reads a host whose last label is a
// number as an IPv4 address and rewrites it (127.1 becomes 127.0.0.1).
func browserKeepsHostAsWritten(host string) bool {
	if !numberAsLastLabel.MatchString(host) {
		return true
	}
	addr, err := netip.ParseAddr(host)
	return err == nil && addr.Is4()
}

func consolePageOrigin(pageURL string) string {
	_, origin, _ := parseConsolePageURL(pageURL)
	return origin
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

// stationOriginConn is a channel connection opened by a page of this station's
// own: its WebSocket request named the same host in Origin and in Host.
type stationOriginConn struct {
	net.Conn
	origin string
}

func stationOriginOf(ctx context.Context) string {
	c, ok := ctx.Value(channelConnKey{}).(*tls.Conn)
	if !ok {
		return ""
	}
	own, _ := c.NetConn().(stationOriginConn)
	return own.origin
}

// passkeyJoinFromConsolePage is asked while the page is off too: turning it off
// must not leave a passkey made on it as a way in. The Host inside the channel
// can be trusted for this: the browser signs its page's origin into the passkey
// answer, and it has to match that Host.
// Only an origin that is the stored page's is refused: behind a proxy that
// rewrites Host, the station's own address does not look like its own either.
func (s *apiServer) passkeyJoinFromConsolePage(r *http.Request) (bool, error) {
	page, err := readConsolePage(s.dal.rdb)
	if isUnreadableSetting(err) {
		log.Printf("[channel] WARN: %v", err)
		return false, nil
	}
	if err != nil {
		return false, err
	}
	pageOrigin := consolePageOrigin(page.URL)
	return pageOrigin != "" && consolePageOrigin(baseURLForHost(r.Host)) == pageOrigin && stationOriginOf(r.Context()) != pageOrigin, nil
}

// passwordJoinSourceOf names the stored page also while it is off. The browser
// refuses the page the answer then, but not when a proxy in front of the station
// adds CORS headers of its own.
func (s *apiServer) passwordJoinSourceOf(r *http.Request) (browserKeySource, error) {
	from := s.browserKeySourceOf(r)
	origin := r.Header.Get("Origin")
	if from.consolePageOrigin != "" || origin == "" || originIsOwn(origin, r.Host) {
		return from, nil
	}
	page, err := readConsolePage(s.dal.rdb)
	if isUnreadableSetting(err) {
		log.Printf("[channel] WARN: %v", err)
		return from, nil
	}
	if err == nil && consolePageOrigin(page.URL) == origin {
		from.consolePageOrigin = origin
	}
	return from, err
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
	if !decodeJSONBodyRequired(w, r, &body, "enabled", "url") {
		return
	}
	page, _, refusal := parseConsolePageURL(body.Url)
	if refusal != "" {
		writeError(w, http.StatusUnprocessableEntity, refusal)
		return
	}
	want := consolePageSetting{Enabled: body.Enabled, URL: page}
	peer, _ := channelPeerFrom(r.Context())
	revoked, err := s.changeConsolePage(want, peer.KeyID, s.presentedTokenKeyID(r))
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
	writeJSON(w, http.StatusOK, want.dto())
	s.closeRevokedConsolePageConns(r, revoked)
}

func (s *apiServer) closeRevokedConsolePageConns(r *http.Request, revoked []string) {
	if len(revoked) == 0 || s.channel == nil {
		return
	}
	log.Printf("[channel] console page turned off or changed: revoked %d browser key(s) that joined from it", len(revoked))
	caller, _ := r.Context().Value(channelConnKey{}).(net.Conn)
	go s.channel.closeKeyConns(revoked, caller)
	time.AfterFunc(consolePageCallerCloseDelay, func() { s.channel.closeKeyConns(revoked, nil) })
}

func (s *apiServer) changeConsolePage(want consolePageSetting, callerKeyIDs ...string) ([]string, error) {
	if s.channelEnforce == nil {
		return s.dal.changeConsolePage(want, callerKeyIDs...)
	}
	return s.channelEnforce.consolePageKeys.change(func() ([]string, error) { return s.dal.changeConsolePage(want, callerKeyIDs...) })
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

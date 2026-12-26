package main

// The OAuth server for AI tools (api_mcp_inlet.go). The Allow page, where the
// owner also chooses the members, is the console's (frontend/src/components/McpConsentPage.tsx).

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"ocserverd/txguard"
)

const (
	mcpAccessTTL = time.Hour
	mcpCodeTTL   = 5 * time.Minute
	// A client that lost the answer to a refresh may repeat it with the old token.
	mcpRefreshGrace = time.Minute

	mcpOauthMaxBytes      = 64 << 10
	mcpClientIDMaxBytes   = 4 << 10
	mcpClientNameMaxRunes = 60
)

func mcpRandom(n int) string {
	raw := make([]byte, n)
	if _, err := rand.Read(raw); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(raw)
}

func mcpHash(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func mcpMAC(key []byte, message string) string {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(message))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func mcpSame(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

// ---- discovery ----

func (s *apiServer) HandleMcpResourceMetadataWellKnownOauthProtectedResourceMcpGet(w http.ResponseWriter, r *http.Request) {
	base := requestBaseURL(r)
	writeJSON(w, http.StatusOK, map[string]any{
		"resource":                 base + "/mcp",
		"authorization_servers":    []string{base + "/oauth"},
		"bearer_methods_supported": []string{"header"},
		"resource_name":            "OffiCraft",
	})
}

func (s *apiServer) HandleMcpIssuerMetadataWellKnownOauthAuthorizationServerOauthGet(w http.ResponseWriter, r *http.Request) {
	issuer := requestBaseURL(r) + "/oauth"
	writeJSON(w, http.StatusOK, map[string]any{
		"issuer":                                issuer,
		"authorization_endpoint":                issuer + "/authorize",
		"token_endpoint":                        issuer + "/token",
		"registration_endpoint":                 issuer + "/register",
		"response_types_supported":              []string{"code"},
		"grant_types_supported":                 []string{"authorization_code", "refresh_token"},
		"token_endpoint_auth_methods_supported": []string{"none"},
		"code_challenge_methods_supported":      []string{"S256"},
	})
}

// ---- client registration ----

func writeOauthError(w http.ResponseWriter, code, description string) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusBadRequest, map[string]any{"error": code, "error_description": description})
}

type mcpClient struct {
	Name         string   `json:"n"`
	RedirectURIs []string `json:"r"`
}

func mcpClientMAC(secret []byte, body string) string { return mcpMAC(secret, "mcp-client\n"+body) }

// A client_id carries its own registration, signed: registration is open to
// anyone who can reach the station, so it must not fill the database.
func (s *apiServer) sealMcpClient(c mcpClient) (string, error) {
	raw, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	body := base64.RawURLEncoding.EncodeToString(raw)
	return body + "." + mcpClientMAC(s.keys.signingSecret(), body), nil
}

func (s *apiServer) openMcpClient(id string) *mcpClient {
	body, sig, ok := strings.Cut(id, ".")
	if !ok {
		return nil
	}
	// The share keys too: a tool keeps its client_id across turning on enforce
	// mode, and a registration grants nothing until the owner presses Allow.
	for _, secret := range s.keys.shareVerifySecrets() {
		if !mcpSame(sig, mcpClientMAC(secret, body)) {
			continue
		}
		raw, err := base64.RawURLEncoding.DecodeString(body)
		var c mcpClient
		if err != nil || json.Unmarshal(raw, &c) != nil {
			return nil
		}
		return &c
	}
	return nil
}

func isLoopbackRedirect(u *url.URL) bool {
	host := u.Hostname()
	return u.Scheme == "http" && (host == "localhost" || host == "127.0.0.1" || host == "::1")
}

func validMcpRedirect(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Fragment != "" || u.User != nil {
		return false
	}
	return u.Scheme == "https" || isLoopbackRedirect(u)
}

// sameMcpRedirect ignores the port on loopback: a CLI client picks a free one
// each time (RFC 8252 §7.3).
func sameMcpRedirect(registered, asked string) bool {
	if registered == asked {
		return true
	}
	a, errA := url.Parse(registered)
	b, errB := url.Parse(asked)
	return errA == nil && errB == nil && validMcpRedirect(asked) && isLoopbackRedirect(a) && isLoopbackRedirect(b) &&
		a.Hostname() == b.Hostname() && a.Path == b.Path && a.RawQuery == b.RawQuery
}

func (s *apiServer) HandleMcpRegisterOauthRegisterPost(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name         string   `json:"client_name"`
		RedirectURIs []string `json:"redirect_uris"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, mcpOauthMaxBytes)).Decode(&in) != nil || len(in.RedirectURIs) == 0 {
		writeOauthError(w, "invalid_client_metadata", "redirect_uris is required")
		return
	}
	for _, u := range in.RedirectURIs {
		if !validMcpRedirect(u) {
			writeOauthError(w, "invalid_redirect_uri", "redirect_uris must be https, or http on this computer")
			return
		}
	}
	name := trimString(in.Name)
	if utf8.RuneCountInString(name) > mcpClientNameMaxRunes {
		name = string([]rune(name)[:mcpClientNameMaxRunes])
	}
	id, err := s.sealMcpClient(mcpClient{Name: name, RedirectURIs: in.RedirectURIs})
	if err != nil {
		writeWebhookInternalError(w, err)
		return
	}
	// The id travels in the Allow page's address.
	if len(id) > mcpClientIDMaxBytes {
		writeOauthError(w, "invalid_client_metadata", "the registration is too large")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusCreated, map[string]any{
		"client_id": id, "client_name": name, "redirect_uris": in.RedirectURIs,
		"token_endpoint_auth_method": "none",
		"grant_types":                []string{"authorization_code", "refresh_token"},
		"response_types":             []string{"code"},
	})
}

// ---- the owner's answer ----

func (s *apiServer) HandleAnswerMcpConsentApiMcpConsentsPost(w http.ResponseWriter, r *http.Request) {
	var body McpConsentRequestDTO
	if !decodeJSONBodyRequired(w, r, &body, "query") {
		return
	}
	decision := ""
	if body.Decision != nil {
		decision = string(*body.Decision)
	}
	if decision != "" && decision != "allow" && decision != "deny" {
		writeError(w, http.StatusUnprocessableEntity, "decision must be one of ['allow' 'deny']; got '"+decision+"'")
		return
	}
	members, err := s.mcpChoosableMembers()
	if err != nil {
		internalError(w, err)
		return
	}
	q, err := url.ParseQuery(strings.TrimPrefix(body.Query, "?"))
	clientID, redirect := q.Get("client_id"), q.Get("redirect_uri")
	client := s.openMcpClient(clientID)
	known := false
	if client != nil {
		for _, u := range client.RedirectURIs {
			known = known || sameMcpRedirect(u, redirect)
		}
	}
	back, backErr := url.Parse(redirect)
	// Until the redirect is known to be the client's own, nothing may be sent to it.
	if err != nil || backErr != nil || !known {
		writeError(w, http.StatusBadRequest, "the request is incomplete or was not registered here")
		return
	}
	if q.Get("response_type") != "code" || q.Get("code_challenge_method") != "S256" || len(q.Get("code_challenge")) != 43 ||
		!mcpResourceMatches(q.Get("resource")) {
		writeError(w, http.StatusBadRequest, "the tool asked for a way to sign in that is not supported")
		return
	}
	out := mcpConsentDTO{ClientName: client.Name, Members: mcpMemberDTOs(members), RedirectHost: back.Host}
	chosen := []string{}
	if body.MemberIds != nil {
		chosen = *body.MemberIds
	}
	if decision == "allow" {
		if unknown := unknownMcpMember(members, chosen); unknown != "" {
			writeError(w, http.StatusUnprocessableEntity, "member_ids: no member '"+unknown+"'")
			return
		}
		if len(chosen) == 0 {
			writeError(w, http.StatusUnprocessableEntity, "member_ids: choose at least one member")
			return
		}
	}
	if decision != "" {
		v := back.Query()
		if state := q.Get("state"); state != "" {
			v.Set("state", state)
		}
		if decision == "allow" {
			v.Set("code", s.mcpCodes.put(mcpCode{
				memberIDs: chosen, clientID: clientID, clientName: client.Name,
				redirectURI: redirect, challenge: q.Get("code_challenge"),
				permissions: McpPermissions{Send: isTrue(body.CanSend), ReadMessages: isTrue(body.CanReadMessages), ReadCards: isTrue(body.CanReadCards)},
			}, time.Now()))
		} else {
			v.Set("error", "access_denied")
		}
		back.RawQuery = v.Encode()
		out.RedirectURL = back.String()
	}
	writeJSON(w, http.StatusOK, out)
}

// mcpResourceMatches compares the path only: the owner may answer through
// another of the station's host names than the one the tool was given.
func mcpResourceMatches(resource string) bool {
	if resource == "" {
		return true
	}
	u, err := url.Parse(resource)
	return err == nil && strings.TrimSuffix(u.Path, "/") == "/mcp"
}

type mcpCode struct {
	clientID, clientName, redirectURI, challenge string
	memberIDs                                    []string
	permissions                                  McpPermissions
	expires                                      time.Time
}

// mcpCodeStore holds the one-time codes between the owner's Allow and the
// tool's exchange. A restart loses them; the tool then connects again.
type mcpCodeStore struct {
	mu    txguard.Mutex
	codes map[string]mcpCode
}

func newMcpCodeStore() *mcpCodeStore { return &mcpCodeStore{codes: map[string]mcpCode{}} }

func (st *mcpCodeStore) put(c mcpCode, now time.Time) string {
	code := mcpRandom(32)
	c.expires = now.Add(mcpCodeTTL)
	st.mu.Lock()
	defer st.mu.Unlock()
	for k, old := range st.codes {
		if now.After(old.expires) {
			delete(st.codes, k)
		}
	}
	st.codes[code] = c
	return code
}

// take spends the code whether or not the rest of the request is right.
func (st *mcpCodeStore) take(code string, now time.Time) (mcpCode, bool) {
	st.mu.Lock()
	defer st.mu.Unlock()
	c, ok := st.codes[code]
	delete(st.codes, code)
	return c, ok && now.Before(c.expires)
}

// ---- tokens ----

func (s *apiServer) HandleMcpTokenOauthTokenPost(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, mcpOauthMaxBytes)
	if r.ParseForm() != nil {
		writeOauthError(w, "invalid_request", "the form could not be read")
		return
	}
	f := r.PostForm
	switch f.Get("grant_type") {
	case "authorization_code":
		c, ok := s.mcpCodes.take(f.Get("code"), time.Now())
		sum := sha256.Sum256([]byte(f.Get("code_verifier")))
		if !ok || c.clientID != f.Get("client_id") || c.redirectURI != f.Get("redirect_uri") ||
			!mcpSame(base64.RawURLEncoding.EncodeToString(sum[:]), c.challenge) {
			writeOauthError(w, "invalid_grant", "the code is invalid or has expired")
			return
		}
		refresh := mcpRandom(32)
		conn := McpConnection{
			ID: "mc-" + newHexID(12), McpPermissions: c.permissions, ClientHash: mcpHash(c.clientID), ClientName: c.clientName,
			AccessSecret: mcpRandom(32), RefreshHash: mcpHash(refresh), CreatedTS: nowSecs(),
		}
		if err := s.dal.InsertMcpConnection(conn, c.memberIDs); err != nil {
			writeWebhookInternalError(w, err)
			return
		}
		writeMcpTokens(w, conn, refresh)
	case "refresh_token":
		now, given := nowSecs(), f.Get("refresh_token")
		conn, err := s.dal.McpConnectionOfRefresh(mcpHash(f.Get("client_id")), mcpHash(given), now-mcpRefreshGrace.Seconds())
		if err != nil {
			writeWebhookInternalError(w, err)
			return
		}
		if conn == nil {
			writeOauthError(w, "invalid_grant", "the refresh token is invalid")
			return
		}
		// Derived, not random: a tool that refreshes twice at once gets the same
		// token in both answers, so it does not matter which one it keeps.
		refresh := mcpMAC([]byte(conn.AccessSecret), "refresh\n"+given)
		if err := s.dal.RotateMcpRefresh(conn.ID, mcpHash(given), mcpHash(refresh), now); err != nil {
			writeWebhookInternalError(w, err)
			return
		}
		writeMcpTokens(w, *conn, refresh)
	default:
		writeOauthError(w, "unsupported_grant_type", "use authorization_code or refresh_token")
	}
}

func writeMcpTokens(w http.ResponseWriter, c McpConnection, refresh string) {
	expires := strconv.FormatInt(time.Now().Add(mcpAccessTTL).Unix(), 10)
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{
		"access_token": c.ID + "." + expires + "." + mcpAccessMAC(c, expires), "token_type": "Bearer",
		"expires_in": int(mcpAccessTTL.Seconds()), "refresh_token": refresh,
	})
}

func mcpAccessMAC(c McpConnection, expires string) string {
	return mcpMAC([]byte(c.AccessSecret), c.ID+"."+expires)
}

// mcpConnectionOfRequest is the connection whose valid access token the request
// carries, or nil.
func (s *apiServer) mcpConnectionOfRequest(r *http.Request) (*McpConnection, error) {
	scheme, given, _ := strings.Cut(strings.TrimSpace(r.Header.Get("Authorization")), " ")
	parts := strings.Split(strings.TrimSpace(given), ".")
	if !strings.EqualFold(scheme, "bearer") || len(parts) != 3 {
		return nil, nil
	}
	expires, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil || time.Now().Unix() >= expires {
		return nil, nil
	}
	c, err := s.dal.GetMcpConnection(parts[0])
	if err != nil || c == nil || !mcpSame(parts[2], mcpAccessMAC(*c, parts[1])) {
		return nil, err
	}
	return c, nil
}

// ---- the owner's list ----

// mcpChoosableMembers leaves out machines, and outsource members, who are gone
// when their task is.
func (s *apiServer) mcpChoosableMembers() ([]Member, error) {
	all, err := s.dal.ListMembers()
	if err != nil {
		return nil, err
	}
	out := []Member{}
	for _, m := range all {
		if m.RosterStatus == RosterStatusActive && m.Kind == KindStaff {
			out = append(out, m)
		}
	}
	return out, nil
}

func mcpMemberDTOs(members []Member) []mcpMemberDTO {
	out := []mcpMemberDTO{}
	for _, m := range members {
		out = append(out, mcpMemberDTO{ID: m.ID, Name: m.Name})
	}
	return out
}

func (s *apiServer) HandleListMcpConnectionsApiMcpConnectionsGet(w http.ResponseWriter, r *http.Request) {
	list, err := s.dal.ListMcpConnections()
	if err != nil {
		internalError(w, err)
		return
	}
	out := []mcpConnectionDTO{}
	for _, c := range list {
		dto, err := s.mcpConnectionDTO(c)
		if err != nil {
			internalError(w, err)
			return
		}
		out = append(out, dto)
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *apiServer) mcpConnectionDTO(c McpConnection) (mcpConnectionDTO, error) {
	members, err := s.dal.McpConnectionMembers(c.ID)
	return mcpConnectionDTO{ID: c.ID, ClientName: c.ClientName, CanSend: c.Send, CanReadMessages: c.ReadMessages,
		CanReadCards: c.ReadCards, Members: mcpMemberDTOs(members), CreatedTS: c.CreatedTS, LastUsedTS: c.LastUsedTS}, err
}

func isTrue(b *bool) bool { return b != nil && *b }

func unknownMcpMember(members []Member, ids []string) string {
	known := map[string]bool{}
	for _, m := range members {
		known[m.ID] = true
	}
	for _, id := range ids {
		if !known[id] {
			return id
		}
	}
	return ""
}

func (s *apiServer) HandleUpdateMcpConnectionApiMcpConnectionsConnectionIdPatch(w http.ResponseWriter, r *http.Request, connectionId string) {
	var body McpConnectionUpdateDTO
	if !decodeJSONBodyRequired(w, r, &body) {
		return
	}
	conn, err := s.dal.GetMcpConnection(connectionId)
	if err != nil {
		internalError(w, err)
		return
	}
	if conn == nil {
		writeResolveError(w, errNotFound, "connection", connectionId)
		return
	}
	if body.MemberIds != nil {
		members, err := s.mcpChoosableMembers()
		if err != nil {
			internalError(w, err)
			return
		}
		if unknown := unknownMcpMember(members, *body.MemberIds); unknown != "" {
			writeError(w, http.StatusUnprocessableEntity, "member_ids: no member '"+unknown+"'")
			return
		}
	}
	p := conn.McpPermissions
	for to, from := range map[*bool]*bool{&p.Send: body.CanSend, &p.ReadMessages: body.CanReadMessages, &p.ReadCards: body.CanReadCards} {
		if from != nil {
			*to = *from
		}
	}
	if _, err := s.dal.UpdateMcpConnection(connectionId, p, body.MemberIds); err != nil {
		internalError(w, err)
		return
	}
	conn.McpPermissions = p
	dto, err := s.mcpConnectionDTO(*conn)
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, dto)
}

func (s *apiServer) HandleDisconnectMcpToolApiMcpConnectionsConnectionIdDelete(w http.ResponseWriter, r *http.Request, connectionId string) {
	found, err := s.dal.DeleteMcpConnection(connectionId)
	if err != nil {
		internalError(w, err)
		return
	}
	if !found {
		writeResolveError(w, errNotFound, "connection", connectionId)
		return
	}
	s.HandleListMcpConnectionsApiMcpConnectionsGet(w, r)
}

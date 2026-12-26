package main

// The MCP face of a webhook endpoint: one address per endpoint, one tool, one
// chat message per call. It never reads anything back out of the station.
//
//	/mcp/{member}/{endpoint}               the MCP server (Streamable HTTP, stateless)
//	/oauth/{member}/{endpoint}/...         that endpoint's own OAuth server (mcp_oauth)
//	/.well-known/oauth-*/...               its discovery documents
//
// Every endpoint is its own OAuth issuer, so the address alone says which member
// the owner is asked about, whether or not a client sends `resource`.

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	mcpInletMaxBytes = 256 << 10

	mcpAccessTTL = time.Hour
	mcpCodeTTL   = 5 * time.Minute
	// A client that lost the answer to a refresh may repeat it with the old token.
	mcpRefreshGrace = time.Minute

	mcpClientMaxBytes = 4 << 10
)

var mcpInletVersions = []string{"2025-11-25", "2025-06-18", "2025-03-26"}

func isMcpPlatform(platform string) bool {
	return platform == WebhookPlatformMcpKey || platform == WebhookPlatformMcpOauth
}

type mcpInlet struct {
	api *apiServer
	// approve is the consent call behind the console's own owner gate.
	approve http.Handler

	mu    sync.Mutex
	codes map[string]mcpCode
}

type mcpCode struct {
	endpointToken, clientID, clientName, redirectURI, challenge string
	expires                                                     time.Time
}

func newMcpInlet(api *apiServer, lookup func(id string) (*Member, error)) *mcpInlet {
	m := &mcpInlet{api: api, codes: map[string]mcpCode{}}
	var approve http.Handler = http.HandlerFunc(m.handleApprove)
	approve = requirePrincipalClass(principalOwner, lookup, approve)
	m.approve = gateAuth(api.keys, api.authPasswordChangedAt, lookup, false, approve)
	return m
}

// wrap answers the inlet's own paths and leaves the rest to the station. The
// consent call goes through `gated`, so encryption enforcement applies to it like
// to every other owner request; the client-facing paths are exempt, as /in is.
func (m *mcpInlet) wrap(enforce func(http.Handler) http.Handler, next http.Handler) http.Handler {
	approve := enforce(m.approve)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
		switch {
		case len(parts) == 3 && parts[0] == "mcp":
			m.serveMcp(w, r, parts[1], parts[2])
		case len(parts) == 4 && parts[0] == "oauth" && parts[3] == "approve":
			approve.ServeHTTP(w, r)
		case len(parts) == 4 && parts[0] == "oauth":
			m.serveOauth(w, r, parts[1], parts[2], parts[3])
		case parts[0] == ".well-known":
			m.serveDiscovery(w, r, parts)
		default:
			next.ServeHTTP(w, r)
		}
	})
}

// endpoint is the enabled MCP endpoint at an address, or nil.
func (m *mcpInlet) endpoint(memberID, endpointID string) (*WebhookEndpoint, error) {
	e, err := m.api.dal.GetWebhookByMemberEndpoint(memberID, endpointID)
	if err != nil || e == nil || e.Status != WebhookStatusEnabled || !isMcpPlatform(e.Platform) {
		return nil, err
	}
	return e, nil
}

func (m *mcpInlet) oauthEndpoint(memberID, endpointID string) (*WebhookEndpoint, error) {
	e, err := m.endpoint(memberID, endpointID)
	if err != nil || e == nil || e.Platform != WebhookPlatformMcpOauth {
		return nil, err
	}
	return e, nil
}

func mcpAddress(e *WebhookEndpoint) string { return e.MemberID + "/" + e.EndpointID }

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

func mcpSame(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

// ---- the MCP server ----

func (m *mcpInlet) serveMcp(w http.ResponseWriter, r *http.Request, memberID, endpointID string) {
	e, err := m.endpoint(memberID, endpointID)
	if err != nil {
		writeWebhookInternalError(w, err)
		return
	}
	sender, ok, err := m.authorize(e, r)
	if err != nil {
		writeWebhookInternalError(w, err)
		return
	}
	if !ok {
		if e != nil && e.Platform == WebhookPlatformMcpOauth {
			w.Header().Set("WWW-Authenticate", `Bearer resource_metadata="`+requestBaseURL(r)+
				`/.well-known/oauth-protected-resource/mcp/`+mcpAddress(e)+`"`)
		}
		writeError(w, http.StatusUnauthorized, "missing or invalid credentials")
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeError(w, http.StatusMethodNotAllowed, "only POST is supported")
		return
	}
	payload, err := io.ReadAll(io.LimitReader(r.Body, mcpInletMaxBytes+1))
	if err != nil {
		writeError(w, http.StatusBadRequest, "the request body could not be read")
		return
	}
	if len(payload) > mcpInletMaxBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "request is too large")
		return
	}
	var msg struct {
		ID     json.RawMessage `json:"id"`
		Method string          `json:"method"`
		Params json.RawMessage `json:"params"`
	}
	if json.Unmarshal(payload, &msg) != nil {
		writeError(w, http.StatusBadRequest, "the body must be one JSON-RPC message")
		return
	}
	if len(msg.ID) == 0 || string(msg.ID) == "null" {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	result, rpcErr := m.answer(e, sender, r, msg.Method, msg.Params)
	out := map[string]any{"jsonrpc": "2.0", "id": msg.ID}
	if rpcErr != nil {
		out["error"] = rpcErr
	} else {
		out["result"] = result
	}
	writeJSON(w, http.StatusOK, out)
}

// authorize answers who is calling, for the message's source line.
func (m *mcpInlet) authorize(e *WebhookEndpoint, r *http.Request) (string, bool, error) {
	if e == nil {
		return "", false, nil
	}
	given := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(given) > 7 && strings.EqualFold(given[:7], "bearer ") {
		given = strings.TrimSpace(given[7:])
	}
	if e.Platform == WebhookPlatformMcpKey {
		if given == "" {
			given = strings.TrimSpace(r.Header.Get("X-API-Key"))
		}
		agent, _, _ := strings.Cut(r.UserAgent(), "/")
		return agent, given != "" && mcpSame(given, e.Token), nil
	}
	g, err := m.grantOfAccessToken(given)
	if err != nil || g == nil || g.token != e.Token {
		return "", false, err
	}
	return g.clientName, true, nil
}

func (m *mcpInlet) answer(e *WebhookEndpoint, sender string, r *http.Request, method string, params json.RawMessage) (any, any) {
	switch method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(params, &p)
		version := mcpInletVersions[0]
		for _, v := range mcpInletVersions {
			if v == p.ProtocolVersion {
				version = v
			}
		}
		name := "OffiCraft"
		if member, err := m.api.dal.GetMember(e.MemberID); err == nil && member != nil {
			name += " · " + member.Name
		}
		return map[string]any{
			"protocolVersion": version,
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": name, "version": "1"},
		}, nil
	case "ping":
		return map[string]any{}, nil
	case "tools/list":
		return map[string]any{"tools": []any{mcpInletTool(e.Purpose)}}, nil
	case "tools/call":
		var p struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		_ = json.Unmarshal(params, &p)
		if p.Name != mcpInletToolName {
			return nil, map[string]any{"code": -32602, "message": "Unknown tool"}
		}
		text, problem := renderMcpMessage(sender, p.Arguments)
		if problem == "" {
			problem = m.deliver(e, r, text)
		}
		said := "Delivered to the member's messages in OffiCraft."
		if problem != "" {
			said = problem
		}
		return map[string]any{
			"content": []any{map[string]any{"type": "text", "text": said}},
			"isError": problem != "",
		}, nil
	}
	return nil, map[string]any{"code": -32601, "message": "Method not found"}
}

const mcpInletToolName = "send_message"

func mcpInletTool(purpose string) map[string]any {
	text := func(d string) map[string]any { return map[string]any{"type": "string", "description": d} }
	description := "Send one message to the user's OffiCraft member. Use it when the user asks to send, save or " +
		"hand something over to OffiCraft, for example 「把結論送到 OffiCraft」. When it is the conclusion of a " +
		"discussion, fill decisions and open_questions. Write in the language of the discussion; for Chinese use " +
		"Traditional Chinese as written in Taiwan (繁體中文), never Simplified. Include only what was really said. " +
		"This only delivers a message: it cannot read anything from OffiCraft."
	if strings.TrimSpace(purpose) != "" {
		description += " The user set this up for: " + strings.TrimSpace(purpose)
	}
	return map[string]any{
		"name":        mcpInletToolName,
		"title":       "Send to OffiCraft",
		"description": description,
		"inputSchema": map[string]any{
			"type": "object",
			"properties": map[string]any{
				"topic":   text("What this is about, in one line."),
				"message": text("The message itself: a summary the member can understand without the discussion."),
				"decisions": map[string]any{
					"type":        "array",
					"description": "What was decided, one item per decision. Leave out when nothing was.",
					"items": map[string]any{
						"type": "object",
						"properties": map[string]any{
							"decision": text("What was decided."),
							"reason":   text("Why it was decided."),
						},
						"required":             []string{"decision", "reason"},
						"additionalProperties": false,
					},
				},
				"open_questions": map[string]any{
					"type":        "array",
					"items":       map[string]any{"type": "string"},
					"description": "What is still undecided. Empty when nothing is.",
				},
			},
			"required":             []string{"topic", "message"},
			"additionalProperties": false,
		},
		"annotations": map[string]any{
			"readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false,
		},
	}
}

// renderMcpMessage is the chat text of one call, or what the client must correct.
func renderMcpMessage(sender string, raw json.RawMessage) (text, problem string) {
	var a struct {
		Topic     string `json:"topic"`
		Message   string `json:"message"`
		Decisions []struct {
			Decision string `json:"decision"`
			Reason   string `json:"reason"`
		} `json:"decisions"`
		OpenQuestions *[]string `json:"open_questions"`
	}
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&a); err != nil {
		return "", "The arguments do not match the tool's schema; nothing was sent."
	}
	if trimString(a.Topic) == "" || trimString(a.Message) == "" {
		return "", "topic and message are required; nothing was sent."
	}
	if sender == "" {
		sender = "MCP"
	}
	var b strings.Builder
	b.WriteString("來源：" + sender + "（由 AI 整理後送出）\n\n主題：" + trimString(a.Topic) + "\n\n" + trimString(a.Message) + "\n")
	if len(a.Decisions) > 0 {
		b.WriteString("\n決定了什麼、為什麼：\n")
		for i, d := range a.Decisions {
			if trimString(d.Decision) == "" || trimString(d.Reason) == "" {
				return "", "Every decision needs both decision and reason; nothing was sent."
			}
			b.WriteString(strconv.Itoa(i+1) + ". " + trimString(d.Decision) + "（原因：" + trimString(d.Reason) + "）\n")
		}
	}
	if a.OpenQuestions != nil {
		b.WriteString("\n還沒決定：\n")
		if len(*a.OpenQuestions) == 0 {
			b.WriteString("（沒有）\n")
		}
		for _, q := range *a.OpenQuestions {
			b.WriteString("- " + trimString(q) + "\n")
		}
	}
	return strings.TrimSpace(b.String()), ""
}

// deliver answers "" once the message is stored, or what to tell the client.
func (m *mcpInlet) deliver(e *WebhookEndpoint, r *http.Request, text string) string {
	logged := r.Clone(r.Context())
	logged.Header.Del("Authorization")
	logged.Header.Del("X-Api-Key")
	var answer webhookInletAnswer
	err := m.api.dal.inTx(func(tx *writeTx) error {
		now, err := getWebhookByTokenOn(tx, e.Token)
		if err != nil || now == nil || now.Status != WebhookStatusEnabled {
			return err
		}
		answer, err = deliverWebhookOn(tx, now, logged, []byte(text), nowSecs())
		return err
	})
	if err != nil {
		return "OffiCraft could not store the message; nothing was sent."
	}
	if answer.delivered == nil {
		return "This OffiCraft endpoint no longer accepts messages; nothing was sent."
	}
	m.api.publishWebhookChat(answer.delivered)
	return ""
}

// ---- discovery ----

func (m *mcpInlet) serveDiscovery(w http.ResponseWriter, r *http.Request, parts []string) {
	if len(parts) == 5 {
		e, err := m.oauthEndpoint(parts[3], parts[4])
		if err != nil {
			writeWebhookInternalError(w, err)
			return
		}
		base := requestBaseURL(r)
		if e != nil {
			issuer := base + "/oauth/" + mcpAddress(e)
			switch parts[1] + "/" + parts[2] {
			case "oauth-protected-resource/mcp":
				writeJSON(w, http.StatusOK, map[string]any{
					"resource":                 base + "/mcp/" + mcpAddress(e),
					"authorization_servers":    []string{issuer},
					"bearer_methods_supported": []string{"header"},
					"resource_name":            "OffiCraft",
				})
				return
			case "oauth-authorization-server/oauth":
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
				return
			}
		}
	}
	// The console's fallback answers 200 with a page here, which a client would
	// try to read as a discovery document.
	writeError(w, http.StatusNotFound, "not found")
}

// ---- the OAuth server ----

func oauthError(w http.ResponseWriter, status int, code, description string) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, status, map[string]any{"error": code, "error_description": description})
}

func (m *mcpInlet) serveOauth(w http.ResponseWriter, r *http.Request, memberID, endpointID, action string) {
	e, err := m.oauthEndpoint(memberID, endpointID)
	if err != nil {
		writeWebhookInternalError(w, err)
		return
	}
	if e == nil {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	switch r.Method + " " + action {
	case "GET authorize":
		m.serveConsentPage(w)
	case "POST register":
		m.handleRegister(w, r, e)
	case "POST token":
		m.handleToken(w, r, e)
	default:
		writeError(w, http.StatusNotFound, "not found")
	}
}

type mcpClient struct {
	Name         string   `json:"n"`
	RedirectURIs []string `json:"r"`
	Address      string   `json:"a"`
}

// A client_id carries its own registration, signed: registration is open to
// anyone who can reach the station, so it must not fill the database.
func (m *mcpInlet) sealClient(c mcpClient) string {
	raw, _ := json.Marshal(c)
	body := base64.RawURLEncoding.EncodeToString(raw)
	return body + "." + m.clientMac(m.api.keys.signingSecret(), body)
}

func (m *mcpInlet) clientMac(secret []byte, body string) string {
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte("mcp-client\n" + body))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (m *mcpInlet) openClient(id string, e *WebhookEndpoint) *mcpClient {
	body, sig, ok := strings.Cut(id, ".")
	if !ok {
		return nil
	}
	for _, secret := range m.api.keys.verifySecrets() {
		if !mcpSame(sig, m.clientMac(secret, body)) {
			continue
		}
		raw, err := base64.RawURLEncoding.DecodeString(body)
		var c mcpClient
		if err != nil || json.Unmarshal(raw, &c) != nil || c.Address != mcpAddress(e) {
			return nil
		}
		return &c
	}
	return nil
}

func validMcpRedirect(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Fragment != "" || u.User != nil {
		return false
	}
	host := u.Hostname()
	loopback := host == "localhost" || host == "127.0.0.1" || host == "::1"
	return u.Scheme == "https" || (u.Scheme == "http" && loopback)
}

// sameMcpRedirect ignores the port on loopback: a CLI client picks a free one
// each time (RFC 8252 §7.3).
func sameMcpRedirect(registered, asked string) bool {
	if registered == asked {
		return true
	}
	a, errA := url.Parse(registered)
	b, errB := url.Parse(asked)
	if errA != nil || errB != nil || a.Scheme != "http" || b.Scheme != "http" || !validMcpRedirect(asked) {
		return false
	}
	return a.Hostname() == b.Hostname() && a.Path == b.Path && a.RawQuery == b.RawQuery
}

func (m *mcpInlet) handleRegister(w http.ResponseWriter, r *http.Request, e *WebhookEndpoint) {
	var in struct {
		Name         string   `json:"client_name"`
		RedirectURIs []string `json:"redirect_uris"`
	}
	if json.NewDecoder(r.Body).Decode(&in) != nil || len(in.RedirectURIs) == 0 {
		oauthError(w, http.StatusBadRequest, "invalid_client_metadata", "redirect_uris is required")
		return
	}
	for _, u := range in.RedirectURIs {
		if !validMcpRedirect(u) {
			oauthError(w, http.StatusBadRequest, "invalid_redirect_uri", "redirect_uris must be https, or http on this computer")
			return
		}
	}
	name := trimString(in.Name)
	if utf8.RuneCountInString(name) > 60 {
		name = string([]rune(name)[:60])
	}
	id := m.sealClient(mcpClient{Name: name, RedirectURIs: in.RedirectURIs, Address: mcpAddress(e)})
	if len(id) > mcpClientMaxBytes {
		oauthError(w, http.StatusBadRequest, "invalid_client_metadata", "the registration is too large")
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

// handleApprove answers the consent page, behind the owner gate: first what is
// being asked (decision ""), then the redirect for "allow" or "deny".
func (m *mcpInlet) handleApprove(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "only POST is supported")
		return
	}
	e, err := m.oauthEndpoint(parts[1], parts[2])
	if err != nil {
		writeWebhookInternalError(w, err)
		return
	}
	if e == nil {
		writeError(w, http.StatusNotFound, "這個端點不存在或已停用")
		return
	}
	var in struct {
		Query    string `json:"query"`
		Decision string `json:"decision"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&in) != nil {
		writeError(w, http.StatusBadRequest, "invalid request")
		return
	}
	q, err := url.ParseQuery(strings.TrimPrefix(in.Query, "?"))
	client := m.openClient(q.Get("client_id"), e)
	redirect := q.Get("redirect_uri")
	known := false
	if client != nil {
		for _, u := range client.RedirectURIs {
			known = known || sameMcpRedirect(u, redirect)
		}
	}
	// Until the redirect is known to be the client's own, nothing may be sent to it.
	if err != nil || !known {
		writeError(w, http.StatusBadRequest, "這個連接請求不完整或已失效，請回到原本的工具重新連接")
		return
	}
	resource := strings.TrimSuffix(q.Get("resource"), "/")
	if q.Get("response_type") != "code" || q.Get("code_challenge_method") != "S256" || len(q.Get("code_challenge")) != 43 ||
		(resource != "" && resource != requestBaseURL(r)+"/mcp/"+mcpAddress(e)) {
		writeError(w, http.StatusBadRequest, "這個工具用的登入方式不支援")
		return
	}
	back, _ := url.Parse(redirect)
	if in.Decision == "" {
		member, err := m.api.dal.GetMember(e.MemberID)
		if err != nil || member == nil {
			writeError(w, http.StatusNotFound, "這位成員已不存在")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"client": client.Name, "host": back.Host, "member": member.Name,
			"endpoint": e.EndpointID, "purpose": e.Purpose,
		})
		return
	}
	v := back.Query()
	if state := q.Get("state"); state != "" {
		v.Set("state", state)
	}
	if in.Decision == "allow" {
		code := mcpRandom(32)
		m.putCode(code, mcpCode{
			endpointToken: e.Token, clientID: q.Get("client_id"), clientName: client.Name,
			redirectURI: redirect, challenge: q.Get("code_challenge"), expires: time.Now().Add(mcpCodeTTL),
		})
		v.Set("code", code)
	} else {
		v.Set("error", "access_denied")
	}
	back.RawQuery = v.Encode()
	writeJSON(w, http.StatusOK, map[string]any{"redirect": back.String()})
}

func (m *mcpInlet) putCode(code string, c mcpCode) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for k, old := range m.codes {
		if time.Now().After(old.expires) {
			delete(m.codes, k)
		}
	}
	m.codes[mcpHash(code)] = c
}

// takeCode spends the code whether or not the rest of the request is right.
func (m *mcpInlet) takeCode(code string) (mcpCode, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	c, ok := m.codes[mcpHash(code)]
	delete(m.codes, mcpHash(code))
	return c, ok && time.Now().Before(c.expires)
}

func (m *mcpInlet) handleToken(w http.ResponseWriter, r *http.Request, e *WebhookEndpoint) {
	if r.ParseForm() != nil {
		oauthError(w, http.StatusBadRequest, "invalid_request", "the form could not be read")
		return
	}
	f := r.PostForm
	switch f.Get("grant_type") {
	case "authorization_code":
		c, ok := m.takeCode(f.Get("code"))
		sum := sha256.Sum256([]byte(f.Get("code_verifier")))
		if !ok || c.endpointToken != e.Token || c.clientID != f.Get("client_id") || c.redirectURI != f.Get("redirect_uri") ||
			!mcpSame(base64.RawURLEncoding.EncodeToString(sum[:]), c.challenge) {
			oauthError(w, http.StatusBadRequest, "invalid_grant", "the code is invalid or has expired")
			return
		}
		g := mcpGrant{id: newHexID(16), token: e.Token, clientID: c.clientID, clientName: c.clientName, accessSecret: mcpRandom(32)}
		refresh := mcpRandom(32)
		_, err := m.api.dal.wdb.Exec(`INSERT INTO webhook_mcp_grant
			(id, token, client_id, client_name, access_secret, refresh_hash, created_ts) VALUES (?, ?, ?, ?, ?, ?, ?)`,
			g.id, g.token, g.clientID, g.clientName, g.accessSecret, mcpHash(refresh), nowSecs())
		if err != nil {
			writeWebhookInternalError(w, err)
			return
		}
		writeMcpTokens(w, g, refresh)
	case "refresh_token":
		g, refresh, err := m.rotate(e, f.Get("client_id"), f.Get("refresh_token"))
		if err != nil {
			writeWebhookInternalError(w, err)
			return
		}
		if g == nil {
			oauthError(w, http.StatusBadRequest, "invalid_grant", "the refresh token is invalid")
			return
		}
		writeMcpTokens(w, *g, refresh)
	default:
		oauthError(w, http.StatusBadRequest, "unsupported_grant_type", "use authorization_code or refresh_token")
	}
}

type mcpGrant struct {
	id, token, clientID, clientName, accessSecret string
}

func scanMcpGrant(row *sql.Row) (*mcpGrant, error) {
	var g mcpGrant
	err := row.Scan(&g.id, &g.token, &g.clientID, &g.clientName, &g.accessSecret)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &g, nil
}

const mcpGrantColumns = `id, token, client_id, client_name, access_secret`

func (m *mcpInlet) rotate(e *WebhookEndpoint, clientID, given string) (g *mcpGrant, refresh string, err error) {
	err = m.api.dal.inTx(func(tx *writeTx) error {
		hash := mcpHash(given)
		g, err = scanMcpGrant(tx.QueryRow(`SELECT `+mcpGrantColumns+` FROM webhook_mcp_grant
			WHERE token = ? AND client_id = ? AND (refresh_hash = ? OR (prev_refresh_hash = ? AND rotated_ts > ?))`,
			e.Token, clientID, hash, hash, nowSecs()-mcpRefreshGrace.Seconds()))
		if err != nil || g == nil {
			return err
		}
		refresh = mcpRandom(32)
		_, err = tx.Exec(`UPDATE webhook_mcp_grant SET refresh_hash = ?, prev_refresh_hash = ?, rotated_ts = ? WHERE id = ?`,
			mcpHash(refresh), hash, nowSecs(), g.id)
		return err
	})
	return g, refresh, err
}

func writeMcpTokens(w http.ResponseWriter, g mcpGrant, refresh string) {
	w.Header().Set("Cache-Control", "no-store")
	expires := strconv.FormatInt(time.Now().Add(mcpAccessTTL).Unix(), 10)
	writeJSON(w, http.StatusOK, map[string]any{
		"access_token": g.id + "." + expires + "." + g.sign(expires), "token_type": "Bearer",
		"expires_in": int(mcpAccessTTL.Seconds()), "refresh_token": refresh,
	})
}

func (g mcpGrant) sign(expires string) string {
	mac := hmac.New(sha256.New, []byte(g.accessSecret))
	mac.Write([]byte(g.id + "." + expires))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (m *mcpInlet) grantOfAccessToken(given string) (*mcpGrant, error) {
	parts := strings.Split(given, ".")
	if len(parts) != 3 {
		return nil, nil
	}
	expires, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil || time.Now().Unix() >= expires {
		return nil, nil
	}
	g, err := scanMcpGrant(m.api.dal.rdb.QueryRow(
		`SELECT `+mcpGrantColumns+` FROM webhook_mcp_grant WHERE id = ?`, parts[0]))
	if err != nil || g == nil || !mcpSame(parts[2], g.sign(parts[1])) {
		return nil, err
	}
	return g, nil
}

// serveConsentPage says nothing about the member until the owner's own session
// has asked for it.
func (m *mcpInlet) serveConsentPage(w http.ResponseWriter) {
	nonce := mcpRandom(16)
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Content-Security-Policy", "default-src 'none'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; "+
		"style-src 'nonce-"+nonce+"'; script-src 'nonce-"+nonce+"'")
	_, _ = io.WriteString(w, strings.ReplaceAll(mcpConsentHTML, "{{nonce}}", nonce))
}

const mcpConsentHTML = `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>OffiCraft</title>
<style nonce="{{nonce}}">
:root{color-scheme:light dark;--bg:#f6f1ea;--card:#fffdf9;--ink:#3b2140;--dim:#75607a;--line:#e4d6d2;--go:#a93560}
@media(prefers-color-scheme:dark){:root{--bg:#1d1820;--card:#2a232e;--ink:#f3eaf2;--dim:#b9a8bc;--line:#463a4b;--go:#c44d78}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:var(--bg);color:var(--ink);
font:16px/1.6 -apple-system,system-ui,"PingFang TC","Noto Sans TC",sans-serif}
main{width:100%;max-width:440px;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:28px 24px}
h1{font-size:21px;line-height:1.4;margin:0 0 12px;overflow-wrap:anywhere}
p{margin:0 0 12px;color:var(--dim);overflow-wrap:anywhere}
.row{display:flex;gap:12px;margin-top:20px}
button,a.btn{flex:1;min-height:46px;border-radius:12px;border:1px solid var(--line);background:none;color:var(--ink);
font:inherit;cursor:pointer;display:grid;place-items:center;text-decoration:none}
button.go,a.go{background:var(--go);border-color:var(--go);color:#fff}
button:disabled{opacity:.6}[hidden]{display:none!important}
</style></head><body><main>
<h1 id="title">讀取中…</h1><p id="what"></p><p id="where"></p>
<div class="row" id="ask" hidden><button id="deny">不允許</button><button id="allow" class="go">允許</button></div>
<div class="row" id="login" hidden><a class="btn" href="/" target="_blank" rel="noopener">登入 OffiCraft</a>
<button id="again" class="go">我登入了，繼續</button></div>
</main><script nonce="{{nonce}}">
const $=id=>document.getElementById(id);
const show=(title,what,where)=>{$("title").textContent=title;$("what").textContent=what||"";$("where").textContent=where||""};
async function call(decision){
  let token="";try{token=localStorage.getItem("oc_token")||""}catch{}
  const r=await fetch(location.pathname.replace(/authorize\/?$/,"approve"),{method:"POST",
    headers:{"Content-Type":"application/json","Authorization":"Bearer "+(token||"none")},
    body:JSON.stringify({query:location.search,decision})});
  return {status:r.status,body:await r.json().catch(()=>({}))};
}
function failed(r){
  $("ask").hidden=true;$("login").hidden=true;
  if(r.status===401||r.status===403){
    show("請先登入 OffiCraft","要先確認是你本人，才能決定要不要允許。登入後回到這一頁按「繼續」。");$("login").hidden=false;return}
  show("沒有連接",(r.body.error&&r.body.error.message)||"發生錯誤，請回到原本的工具重新連接。");
}
async function start(){
  $("login").hidden=true;
  const r=await call("");if(r.status!==200)return failed(r);
  const b=r.body;
  show("允許「"+(b.client||"未命名的工具")+"」送訊息給「"+b.member+"」？",
    "它只能送訊息給這位成員，不能讀取資料、操作任務或回請示卡。要中斷時，停用或刪除回呼端點「"+b.endpoint+"」就立刻失效。",
    "按「允許」後會回到 "+b.host+"。不是你剛才開始的連接，請按「不允許」。");
  $("ask").hidden=false;
}
async function decide(d){
  $("allow").disabled=$("deny").disabled=true;
  const r=await call(d).catch(()=>({status:0,body:{}}));
  $("allow").disabled=$("deny").disabled=false;
  if(r.status!==200)return failed(r);
  location.replace(r.body.redirect);
}
$("allow").onclick=()=>decide("allow");$("deny").onclick=()=>decide("deny");$("again").onclick=start;
start().catch(()=>failed({status:0,body:{}}));
</script></body></html>`

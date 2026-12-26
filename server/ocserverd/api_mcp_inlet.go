package main

// The MCP face of an mcp_oauth webhook endpoint: one tool, one chat message per
// call, nothing read back out of the station. How a tool gets its access token
// is in api_mcp_oauth.go.

import (
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
)

const mcpInletMaxBytes = 256 << 10

// The first one is offered when a client asks for a version not listed here.
var mcpInletVersions = []string{"2025-11-25", "2025-06-18", "2025-03-26"}

// mcpEndpoint is the enabled MCP endpoint at an address, or nil. Its member is
// matched by exact id: the address is also the OAuth issuer, so it has one
// spelling only.
func (s *apiServer) mcpEndpoint(memberID, endpointID string) (*WebhookEndpoint, error) {
	e, err := s.dal.GetWebhookByMemberEndpoint(memberID, endpointID)
	if err != nil || e == nil || e.Status != WebhookStatusEnabled || e.Platform != WebhookPlatformMcpOauth {
		return nil, err
	}
	return e, nil
}

// servedMcpEndpoint answers the request itself when there is no such endpoint.
// 404, not 401: a tool drops its credentials on a 401, and re-enabling the
// endpoint must bring its connections back.
func (s *apiServer) servedMcpEndpoint(w http.ResponseWriter, memberID, endpointID string) *WebhookEndpoint {
	e, err := s.mcpEndpoint(memberID, endpointID)
	switch {
	case err != nil:
		writeWebhookInternalError(w, err)
	case e == nil:
		writeError(w, http.StatusNotFound, "not found")
	}
	return e
}

func mcpAddress(e *WebhookEndpoint) string { return e.MemberID + "/" + e.EndpointID }

func (s *apiServer) HandleMcpInletMcpMemberIdEndpointIdPost(w http.ResponseWriter, r *http.Request, memberId, endpointId string) {
	e := s.servedMcpEndpoint(w, memberId, endpointId)
	if e == nil {
		return
	}
	conn, err := s.mcpConnectionOfRequest(e, r)
	if err != nil {
		writeWebhookInternalError(w, err)
		return
	}
	if conn == nil {
		w.Header().Set("WWW-Authenticate", `Bearer resource_metadata="`+requestBaseURL(r)+
			`/.well-known/oauth-protected-resource/mcp/`+mcpAddress(e)+`"`)
		writeError(w, http.StatusUnauthorized, "missing or invalid credentials")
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
	result, rpcErr := s.answerMcp(e, conn, r, msg.Method, msg.Params)
	out := map[string]any{"jsonrpc": "2.0", "id": msg.ID}
	if rpcErr != nil {
		out["error"] = rpcErr
	} else {
		out["result"] = result
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *apiServer) answerMcp(e *WebhookEndpoint, conn *McpConnection, r *http.Request, method string, params json.RawMessage) (result, rpcErr map[string]any) {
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
		if member, err := s.dal.GetMember(e.MemberID); err == nil && member != nil {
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
		text, problem := renderMcpMessage(conn.ClientName, p.Arguments, s.displayLanguageSnapshot())
		if problem == "" {
			problem = s.deliverMcp(e, conn, r, text)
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

type mcpMessageWords struct {
	source, summarized, topic, decisions, reason, open, none string
}

func mcpMessageWordsFor(displayLanguage string) mcpMessageWords {
	if displayLanguage == "zh" {
		return mcpMessageWords{
			source: "來源：", summarized: "（由 AI 整理後送出）", topic: "主題：",
			decisions: "決定了什麼、為什麼：", reason: "原因：", open: "還沒決定：", none: "（沒有）",
		}
	}
	return mcpMessageWords{
		source: "Source: ", summarized: " (written by AI)", topic: "Topic: ",
		decisions: "Decided, and why:", reason: "Reason: ", open: "Still undecided:", none: "(nothing)",
	}
}

// renderMcpMessage is the chat text of one call, or what the client must correct.
func renderMcpMessage(clientName string, raw json.RawMessage, displayLanguage string) (text, problem string) {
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
	topic, message := trimString(a.Topic), trimString(a.Message)
	if topic == "" || message == "" {
		return "", "topic and message are required; nothing was sent."
	}
	if clientName == "" {
		clientName = "MCP"
	}
	words := mcpMessageWordsFor(displayLanguage)
	parts := []string{words.source + clientName + words.summarized, words.topic + topic, message}
	if len(a.Decisions) > 0 {
		lines := []string{words.decisions}
		for i, d := range a.Decisions {
			decision, reason := trimString(d.Decision), trimString(d.Reason)
			if decision == "" || reason == "" {
				return "", "Every decision needs both decision and reason; nothing was sent."
			}
			lines = append(lines, strconv.Itoa(i+1)+". "+decision+"\n   "+words.reason+reason)
		}
		parts = append(parts, strings.Join(lines, "\n"))
	}
	if a.OpenQuestions != nil {
		lines := []string{words.open}
		for _, q := range *a.OpenQuestions {
			lines = append(lines, "- "+trimString(q))
		}
		if len(lines) == 1 {
			lines = append(lines, words.none)
		}
		parts = append(parts, strings.Join(lines, "\n"))
	}
	return strings.Join(parts, "\n\n"), ""
}

// deliverMcp answers "" once the message is stored, or what to tell the client.
func (s *apiServer) deliverMcp(e *WebhookEndpoint, conn *McpConnection, r *http.Request, text string) string {
	// The request log is shown in the console: it must not hold a working token.
	logged := r.Clone(r.Context())
	logged.Header.Del("Authorization")
	var answer webhookInletAnswer
	err := s.dal.inTx(func(tx *writeTx) error {
		now, err := getWebhookByTokenOn(tx, e.Token)
		if err != nil || now == nil || now.Status != WebhookStatusEnabled {
			return err
		}
		ts := nowSecs()
		connected, err := touchMcpConnectionOn(tx, conn.ID, ts)
		if err != nil || !connected {
			return err
		}
		answer, err = deliverWebhookOn(tx, now, logged, []byte(text), ts)
		return err
	})
	if err != nil {
		return "OffiCraft could not store the message; nothing was sent."
	}
	if answer.delivered == nil {
		return "This OffiCraft endpoint no longer accepts messages; nothing was sent."
	}
	s.publishWebhookChat(answer.delivered)
	return ""
}

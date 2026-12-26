package main

// The MCP server for AI tools the owner allowed (T-1079 trial): the owner talks
// to a member through the tool, by voice for example. How a tool gets its access
// token is in api_mcp_oauth.go.

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"
)

const (
	mcpInletMaxBytes = 256 << 10
	mcpReplyPoll     = 500 * time.Millisecond
	mcpRecentReplies = 5
	mcpReplyMaxRunes = 1500
)

// Below the 125 s after which Cloudflare gives up on an answer.
var mcpReplyWait = 90 * time.Second

// The first one is offered when a client asks for a version not listed here.
var mcpInletVersions = []string{"2025-11-25", "2025-06-18", "2025-03-26"}

const mcpInletInstructions = "OffiCraft is the user's office of AI members. This server puts the user through to one " +
	"member at a time, like a phone call. When the user asks to be connected to a member, call connect_member. From then " +
	"on, pass on what the user says to that member with send_message, and tell the user the member's reply, until the " +
	"user asks for another member or says to stop. Keep what you say short: the user is often listening, not reading."

func (s *apiServer) HandleMcpInletMcpPost(w http.ResponseWriter, r *http.Request) {
	conn, err := s.mcpConnectionOfRequest(r)
	if err != nil {
		writeWebhookInternalError(w, err)
		return
	}
	if conn == nil {
		w.Header().Set("WWW-Authenticate", `Bearer resource_metadata="`+requestBaseURL(r)+`/.well-known/oauth-protected-resource/mcp"`)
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
	result, rpcErr := s.answerMcp(conn, r, msg.Method, msg.Params)
	out := map[string]any{"jsonrpc": "2.0", "id": msg.ID}
	if rpcErr != nil {
		out["error"] = rpcErr
	} else {
		out["result"] = result
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *apiServer) answerMcp(conn *McpConnection, r *http.Request, method string, params json.RawMessage) (result, rpcErr map[string]any) {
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
		return map[string]any{
			"protocolVersion": version,
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": "OffiCraft", "version": "1"},
			"instructions":    mcpInletInstructions,
		}, nil
	case "ping":
		return map[string]any{}, nil
	case "tools/list":
		members, err := s.dal.McpConnectionMembers(conn.ID)
		if err != nil {
			return nil, map[string]any{"code": -32603, "message": "Internal error"}
		}
		return map[string]any{"tools": mcpInletTools(conn.CanRead, mcpMemberNames(members))}, nil
	case "tools/call":
		var p struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		_ = json.Unmarshal(params, &p)
		said, ok, known := s.callMcpTool(conn, r, p.Name, p.Arguments)
		if !known {
			return nil, map[string]any{"code": -32602, "message": "Unknown tool"}
		}
		return map[string]any{
			"content": []any{map[string]any{"type": "text", "text": said}},
			"isError": !ok,
		}, nil
	}
	return nil, map[string]any{"code": -32601, "message": "Method not found"}
}

func mcpInletTools(canRead bool, names string) []any {
	text := func(d string) map[string]any { return map[string]any{"type": "string", "description": d} }
	member := text("Name of the member. One of: " + names + ".")
	tool := func(name, title, description string, readOnly bool, required []string, properties map[string]any) any {
		return map[string]any{
			"name": name, "title": title, "description": description,
			"inputSchema": map[string]any{
				"type": "object", "properties": properties, "required": required, "additionalProperties": false,
			},
			"annotations": map[string]any{
				"readOnlyHint": readOnly, "destructiveHint": false, "idempotentHint": readOnly, "openWorldHint": false,
			},
		}
	}
	wait := map[string]any{"type": "boolean", "description": "Hold until the member replies, for up to 90 seconds. Default true."}
	send := "Say something to an OffiCraft member for the user. Pass on what the user said, in the user's own words and " +
		"language, without adding to it; write Chinese in Traditional Chinese as used in Taiwan (繁體中文). "
	if canRead {
		send += "It waits for the reply and returns it: tell the user what the member said. If there is no reply yet, say so " +
			"and call read_replies when the user wants to know."
	} else {
		send += "This connection may not read replies: the user reads them in OffiCraft."
	}
	sendArgs := map[string]any{"member": member, "message": text("What the user said.")}
	if canRead {
		sendArgs["wait"] = wait
	}
	tools := []any{
		tool("connect_member", "Connect to a member",
			"Put the user through to an OffiCraft member. Call it when the user says something like 「請幫我接上 OffiCraft Mira」, "+
				"\"connect me to Mira\", or 「改接…」 to switch. It returns the member's latest messages to the user, when this "+
				"connection may read them: tell the user briefly who they are connected to and what is new. Then pass on "+
				"everything the user says to this member with send_message, without asking each time.",
			true, []string{"member"}, map[string]any{"member": member}),
		tool("send_message", "Send to a member", send, false, []string{"member", "message"}, sendArgs),
	}
	if canRead {
		tools = append(tools, tool("read_replies", "Read a member's replies",
			"Read what a member wrote to the user, and the questions (reply cards) that wait for the user's answer. Call it when "+
				"the user asks whether the member replied. A reply card can only be answered in OffiCraft, not here.",
			true, []string{"member"}, map[string]any{
				"member": member,
				"after":  text("The last_message_id of the previous result: only newer messages are returned. Leave out for the latest ones."),
				"wait":   wait,
			}))
	}
	return tools
}

func mcpMemberNames(members []Member) string {
	names := []string{}
	for _, m := range members {
		names = append(names, m.Name)
	}
	if len(names) == 0 {
		return "(none)"
	}
	return strings.Join(names, ", ")
}

// pickMcpMember matches a spoken name: exact first, then the one member whose
// name contains it or is contained in it.
func pickMcpMember(members []Member, asked string) *Member {
	fold := func(s string) string { return strings.ToLower(strings.Join(strings.Fields(s), "")) }
	want := fold(asked)
	if want == "" {
		return nil
	}
	var near []*Member
	for i := range members {
		name := fold(members[i].Name)
		if name == want || members[i].ID == trimString(asked) {
			return &members[i]
		}
		if name != "" && (strings.Contains(name, want) || strings.Contains(want, name)) {
			near = append(near, &members[i])
		}
	}
	if len(near) == 1 {
		return near[0]
	}
	return nil
}

func (s *apiServer) callMcpTool(conn *McpConnection, r *http.Request, name string, raw json.RawMessage) (said string, ok, known bool) {
	if name != "connect_member" && name != "send_message" && (name != "read_replies" || !conn.CanRead) {
		return "", false, false
	}
	var a struct {
		Member  string `json:"member"`
		Message string `json:"message"`
		After   string `json:"after"`
		Wait    *bool  `json:"wait"`
	}
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if dec.Decode(&a) != nil {
		return "The arguments do not match the tool's schema; nothing was done.", false, true
	}
	const broken = "OffiCraft could not do this right now; nothing was sent."
	members, err := s.dal.McpConnectionMembers(conn.ID)
	if err != nil {
		return broken, false, true
	}
	m := pickMcpMember(members, a.Member)
	if m == nil {
		return "The user has not allowed this connection to talk to \"" + a.Member + "\", or the name is not clear. It can talk to: " +
			mcpMemberNames(members) + ". To add a member, the user connects again in the AI tool and chooses more members.", false, true
	}
	wait := a.Wait == nil || *a.Wait
	switch name {
	case "connect_member":
		said = "Connected to " + m.Name + s.mcpPresence(m) + "."
		if !conn.CanRead {
			return said + " This connection may not read replies.", true, true
		}
		read, err := s.mcpReplies(m, nil)
		if err != nil {
			return broken, false, true
		}
		return said + "\n\n" + read, true, true
	case "send_message":
		message := trimString(a.Message)
		if message == "" {
			return "message is required; nothing was sent.", false, true
		}
		sent, err := s.deliverMcp(conn, m, message)
		if err != nil {
			return broken, false, true
		}
		if sent == nil {
			return "This connection no longer reaches " + m.Name + "; nothing was sent.", false, true
		}
		said = "Sent to " + m.Name + s.mcpPresence(m) + "."
		if !conn.CanRead {
			return said, true, true
		}
		return said + "\n\n" + s.awaitMcpReplies(conn, r, m, sent, wait), true, true
	}
	var after *ChatMessage
	if a.After != "" {
		found, err := s.dal.ListChatByIDs([]string{a.After})
		if err != nil || len(found) != 1 {
			return "after is not a message id from an earlier result.", false, true
		}
		after = &found[0]
	}
	if after == nil {
		read, err := s.mcpReplies(m, nil)
		if err != nil {
			return broken, false, true
		}
		return read, true, true
	}
	return s.awaitMcpReplies(conn, r, m, after, wait), true, true
}

func (s *apiServer) mcpPresence(m *Member) string {
	if s.hub.IsOnline(m.ID) {
		return " (online)"
	}
	return " (offline: they see messages when they are back, so no reply comes now)"
}

// awaitMcpReplies holds the call until the member wrote to the owner after a
// message. The connection is read again when a reply is there: a tool cut off
// meanwhile gets nothing.
func (s *apiServer) awaitMcpReplies(conn *McpConnection, r *http.Request, m *Member, after *ChatMessage, wait bool) string {
	deadline := time.Now().Add(mcpReplyWait)
	for {
		got, err := s.dal.ListChatToOwnerAfter(m.ID, after.TS, after.ID, 1)
		if err != nil {
			return "The reply could not be read."
		}
		if len(got) > 0 {
			break
		}
		if !wait || !s.hub.IsOnline(m.ID) || time.Now().Add(mcpReplyPoll).After(deadline) {
			return "No reply yet. Call read_replies later with after=\"" + after.ID + "\".\nlast_message_id: " + after.ID
		}
		select {
		case <-r.Context().Done():
			return ""
		case <-time.After(mcpReplyPoll):
		}
	}
	members, err := s.dal.McpConnectionMembers(conn.ID)
	if err != nil || pickMcpMember(members, m.ID) == nil {
		return "This connection was cut off."
	}
	read, err := s.mcpReplies(m, after)
	if err != nil {
		return "The reply could not be read."
	}
	return read
}

func mcpCut(text string) string {
	if r := []rune(text); len(r) > mcpReplyMaxRunes {
		return string(r[:mcpReplyMaxRunes]) + "… (cut; the rest is in OffiCraft)"
	}
	return text
}

// mcpReplies is what the member wrote to the owner after a message (nil: the
// latest few) and the cards that wait for the owner.
func (s *apiServer) mcpReplies(m *Member, after *ChatMessage) (string, error) {
	var ts float64
	id := ""
	if after != nil {
		ts, id = after.TS, after.ID
	}
	messages, err := s.dal.ListChatToOwnerAfter(m.ID, ts, id, mcpRecentReplies)
	if err != nil {
		return "", err
	}
	cards, err := s.dal.ListWaitingReplyCards()
	if err != nil {
		return "", err
	}
	b := strings.Builder{}
	if after != nil {
		b.WriteString("Reply from " + m.Name + ":\n")
	} else {
		b.WriteString("Latest messages from " + m.Name + " to the user, oldest first:\n")
	}
	if len(messages) == 0 {
		b.WriteString("(none)\n")
	}
	for _, msg := range messages {
		id = msg.ID
		kind := ""
		if _, card := msg.Meta["reply_card_id"]; card {
			kind = ", a reply card"
		}
		fmt.Fprintf(&b, "- [%s ago%s] %s\n", time.Since(time.Unix(int64(msg.TS), 0)).Round(time.Second), kind, mcpCut(msg.Body))
	}
	n := 0
	for _, c := range cards {
		if c.FromMember != m.ID {
			continue
		}
		if n++; n == 1 {
			b.WriteString("\nReply cards that wait for the user's answer (answered in OffiCraft only):\n")
		}
		b.WriteString("- " + c.Summary + "\n")
		if body := trimString(c.Body); body != "" {
			b.WriteString("  " + strings.ReplaceAll(mcpCut(body), "\n", "\n  ") + "\n")
		}
		for _, o := range c.Options {
			b.WriteString("  * option: " + o.Text + "\n")
		}
	}
	if id != "" {
		b.WriteString("\nlast_message_id: " + id)
	}
	return b.String(), nil
}

var mcpSenderDrop = regexp.MustCompile(`[^\p{L}\p{N}._-]+`)

// The sender says it came through a tool; it is never the owner's own id.
func mcpSender(clientName string) string {
	name := mcpSenderDrop.ReplaceAllString(clientName, "-")
	if name = strings.Trim(name, "-"); name == "" {
		name = "ai-tool"
	}
	return "hook:owner-via-" + name
}

// mcpPurpose is what the member is told about every such message, in the place
// of a webhook endpoint's purpose. ocagent shows its first 200 characters.
func mcpPurpose(displayLanguage string) string {
	if displayLanguage == "zh" {
		return "Owner 透過 AI 工具（例如語音）說的話，由工具轉述，對方正在等。馬上用 post_chat 回給 owner，口語、簡短，會被唸出來。" +
			"可以回答問題與回報狀況；要動手做事先開請示卡。"
	}
	return "What the owner said through an AI tool (by voice, for example), passed on by the tool; they are waiting. Reply to " +
		"owner with post_chat at once, short and spoken. You may answer and report; to act, open a reply card first."
}

// deliverMcp stores one message; nil when the connection may no longer reach
// the member.
func (s *apiServer) deliverMcp(conn *McpConnection, m *Member, text string) (*ChatMessage, error) {
	var sent *ChatMessage
	err := s.dal.inTx(func(tx *writeTx) error {
		ts := nowSecs()
		allowed, err := touchMcpConnectionOn(tx, conn.ID, m.ID, ts)
		if err != nil || !allowed {
			return err
		}
		msg := ChatMessage{
			ID: "c-" + newHexID(12), Sender: mcpSender(conn.ClientName), Recipient: m.ID, Body: text, TS: ts,
			Meta: map[string]any{chatWebhookMetaKey: map[string]any{
				"endpoint_id": strings.TrimPrefix(mcpSender(conn.ClientName), "hook:"),
				"purpose":     mcpPurpose(s.displayLanguageSnapshot()),
			}},
		}
		if err := putChatOn(tx, msg); err != nil {
			return err
		}
		sent = &msg
		return nil
	})
	if err != nil {
		return nil, err
	}
	if sent != nil {
		s.hub.Publish("chat", "patch", "chat", wireOwnerID+"::"+sent.ID,
			map[string]any{"id": sent.ID, "from": sent.Sender, "to": sent.Recipient},
			audienceMembers(sent.Sender, sent.Recipient), triggerServer)
	}
	return sent, nil
}

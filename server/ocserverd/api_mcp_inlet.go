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
		return map[string]any{"tools": mcpInletTools(mcpMemberNames(members))}, nil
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

func mcpInletTools(names string) []any {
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
	after := text("The last_message_id you got last for this member. Everything newer comes back, so nothing the member added meanwhile is missed.")
	return []any{
		tool("connect_member", "Connect to a member",
			"Put the user through to an OffiCraft member, like a phone call. Call it when the user says something like "+
				"「請幫我接上 OffiCraft Mira」, \"connect me to Mira\", or 「改接…」 to switch. It returns the member's latest messages "+
				"to the user: say in a sentence who is on the line and what is new. Then pass on everything the user says to this "+
				"member with send_message, without asking each time.",
			true, []string{"member"}, map[string]any{"member": member}),
		tool("send_message", "Send to a member",
			"Say something to an OffiCraft member for the user, and wait for the reply. Pass on what the user said, in the user's "+
				"own words and language, without adding to it; write Chinese in Traditional Chinese as used in Taiwan (繁體中文). "+
				"Tell the user the reply. When the member says they will look something up, tell the user, then call read_replies "+
				"with after to wait for the rest.",
			false, []string{"member", "message"}, map[string]any{"member": member, "message": text("What the user said."), "after": after, "wait": wait}),
		tool("read_replies", "Read a member's replies",
			"Read what a member wrote to the user, and the questions (reply cards) that wait for the user's answer. Call it to wait "+
				"for the rest of an answer, or when the user asks whether the member replied. A reply card can only be answered in "+
				"OffiCraft, not here.",
			true, []string{"member"}, map[string]any{"member": member, "after": after, "wait": wait}),
	}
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
	if name != "connect_member" && name != "send_message" && name != "read_replies" {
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
			mcpMemberNames(members) + ". The user can add members in OffiCraft under Settings > Integrations > Connect to OffiCraft via MCP (設定 → 整合 → 透過 MCP 連接 OffiCraft).", false, true
	}
	var after *ChatMessage
	if a.After != "" {
		found, err := s.dal.ListChatByIDs([]string{a.After})
		if err != nil || len(found) != 1 {
			return "after is not a message id from an earlier result; nothing was sent.", false, true
		}
		after = &found[0]
	}
	wait := a.Wait == nil || *a.Wait
	switch name {
	case "connect_member":
		read, err := s.mcpReplies(conn, m, nil)
		if err != nil {
			return broken, false, true
		}
		return "Connected to " + m.Name + s.mcpPresence(m) + ".\n\n" + read, true, true
	case "send_message":
		if !conn.Send {
			return mcpNotAllowed("send messages") + " Nothing was sent.", false, true
		}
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
		if !conn.ReadMessages {
			return said + " " + mcpNotAllowed("read the members' messages") + " The user reads the reply in OffiCraft.", true, true
		}
		if after == nil {
			after = sent
		}
		return said + "\n\n" + s.awaitMcpReplies(conn, r, m, sent, after, wait), true, true
	}
	if !conn.ReadMessages && !conn.ReadCards {
		return mcpNotAllowed("read the members' messages or reply cards"), false, true
	}
	if after == nil || !conn.ReadMessages {
		read, err := s.mcpReplies(conn, m, nil)
		if err != nil {
			return broken, false, true
		}
		return read, true, true
	}
	return s.awaitMcpReplies(conn, r, m, after, after, wait), true, true
}

// mcpNotAllowed is what a tool passes on when the owner has not turned
// something on for its connection.
func mcpNotAllowed(what string) string {
	return "The user has not let this connection " + what + ". They can turn it on in OffiCraft under Settings > Integrations > Connect to OffiCraft via MCP (設定 → 整合 → 透過 MCP 連接 OffiCraft)."
}

func (s *apiServer) mcpPresence(m *Member) string {
	if s.hub.IsOnline(m.ID) {
		return " (online)"
	}
	return " (offline: they see messages when they are back, so no reply comes now)"
}

// awaitMcpReplies holds the call until the member wrote to the owner after
// since, then answers everything after seen. The connection is read again when a
// reply is there: a tool cut off meanwhile gets nothing.
func (s *apiServer) awaitMcpReplies(conn *McpConnection, r *http.Request, m *Member, since, seen *ChatMessage, wait bool) string {
	deadline := time.Now().Add(mcpReplyWait)
	for {
		got, err := s.dal.ListChatToOwnerAfter(m.ID, since.TS, since.ID, 1)
		if err != nil {
			return "The reply could not be read."
		}
		if len(got) > 0 {
			break
		}
		if !wait || !s.hub.IsOnline(m.ID) || time.Now().Add(mcpReplyPoll).After(deadline) {
			return "No reply yet. Tell the user, and call read_replies with after=\"" + seen.ID + "\" to keep waiting.\nlast_message_id: " + seen.ID
		}
		select {
		case <-r.Context().Done():
			return ""
		case <-time.After(mcpReplyPoll):
		}
	}
	conn, err := s.dal.GetMcpConnection(conn.ID)
	if err != nil || conn == nil || !conn.ReadMessages {
		return "This connection may no longer read."
	}
	members, err := s.dal.McpConnectionMembers(conn.ID)
	if err != nil || pickMcpMember(members, m.ID) == nil {
		return "This connection no longer reaches " + m.Name + "."
	}
	read, err := s.mcpReplies(conn, m, seen)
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
// latest few) and the cards since then that wait for the owner (nil: all), as
// far as the owner let the connection read them. A card repeated with every
// reply would be read out again in every turn of a voice call.
func (s *apiServer) mcpReplies(conn *McpConnection, m *Member, after *ChatMessage) (string, error) {
	b := strings.Builder{}
	last := ""
	if conn.ReadMessages {
		var ts float64
		if after != nil {
			ts, last = after.TS, after.ID
			b.WriteString("Reply from " + m.Name + ":\n")
		} else {
			b.WriteString("Latest messages from " + m.Name + " to the user, oldest first:\n")
		}
		messages, err := s.dal.ListChatToOwnerAfter(m.ID, ts, last, mcpRecentReplies)
		if err != nil {
			return "", err
		}
		if len(messages) == 0 {
			b.WriteString("(none)\n")
		}
		for _, msg := range messages {
			last = msg.ID
			kind := ""
			if _, card := msg.Meta["reply_card_id"]; card {
				kind = ", a reply card"
			}
			fmt.Fprintf(&b, "- [%s ago%s] %s\n", time.Since(time.Unix(int64(msg.TS), 0)).Round(time.Second), kind, mcpCut(msg.Body))
		}
	} else {
		b.WriteString(mcpNotAllowed("read the members' messages") + "\n")
	}
	if conn.ReadCards {
		cards, err := s.dal.ListWaitingReplyCards()
		if err != nil {
			return "", err
		}
		n := 0
		for _, c := range cards {
			if c.FromMember != m.ID || (after != nil && c.CreatedTS <= after.TS) {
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
		if n == 0 && after == nil {
			b.WriteString("\nNo reply card waits for the user's answer.\n")
		}
	} else if after == nil {
		b.WriteString("\n" + mcpNotAllowed("read the members' reply cards") + "\n")
	}
	if last != "" {
		b.WriteString("\nlast_message_id: " + last)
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
		return "Owner 正在用語音透過 AI 工具跟你講電話，這句由工具轉述，對方在線上等。馬上用 post_chat 回 owner 一兩句口語，會被唸出來。" +
			"要查比較久就先說一聲，查完再傳結果。可以回答問題與回報狀況；要動手做事先開請示卡。"
	}
	return "The owner is on a voice call through an AI tool and waits. Reply to owner with post_chat now: one or" +
		" two spoken sentences. If it takes long, say so first, then send. To act, open a reply card first."
}

// deliverMcp stores one message; nil when the connection may no longer reach
// the member.
func (s *apiServer) deliverMcp(conn *McpConnection, m *Member, text string) (*ChatMessage, error) {
	var sent *ChatMessage
	purpose := mcpPurpose(s.displayLanguageSnapshot())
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
				"purpose":     purpose,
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

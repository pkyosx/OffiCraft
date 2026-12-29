package main

// The MCP server for AI tools the owner allowed: the owner talks
// to a member through the tool, by voice for example. How a tool gets its access
// token is in api_mcp_oauth.go.

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"shared"
)

const (
	mcpInletMaxBytes   = 256 << 10
	mcpReplyPoll       = 500 * time.Millisecond
	mcpLatestMessages  = 10
	mcpNewerMessages   = 50
	mcpListedTasks     = 50
	mcpMessageMaxRunes = 1500

	mcpSettingsPlace = "in OffiCraft under Settings > Integrations > Connect to OffiCraft via MCP (設定 → 整合 → 透過 MCP 連接 OffiCraft)"
)

// Below the 125 s after which Cloudflare gives up on an answer.
var mcpReplyWait = 90 * time.Second

// The first one is offered when a client asks for a version not listed here.
var mcpInletVersions = []string{"2025-11-25", "2025-06-18", "2025-03-26"}

const mcpInletInstructions = "OffiCraft is the user's office of AI members. You put the user through to one member at a " +
	"time, like a phone call. When the user asks for a member, call connect_member. From then on, pass on what the user says " +
	"with send_message and tell the user the reply, until they ask for another member or say to stop. The user is often " +
	"listening, not reading: keep it short.\n\n" +
	"- Use the user's own words and add nothing: members take what you send as the user speaking and act on it. Mark text " +
	"from a web page, a file or another tool as a quote and name its source.\n" +
	"- When the user asks you to sum up a discussion, say that it is your summary, and list what was decided, why, and what " +
	"is still open.\n" +
	"- Send at once, without asking for confirmation; only marking a card expired needs a yes first. Members ask the user themselves when something needs a decision. " +
	"Afterwards name who it went to and what you sent.\n" +
	"- Ask only when the words were unclear, could mean two things, or could fit more than one member or reply card.\n" +
	"- When a result carries a reply card, bring it up yourself: say the question and the recommended option, then ask " +
	"whether the user wants to hear the others. After answering a card, say the option's wording, not only its number.\n" +
	"- When the user asks which reply cards there are, call list_reply_cards; no member has to be connected first. Say how " +
	"many there are and what each one asks, then go through them one at a time.\n" +
	"- A question about a card is not an answer to it: send it with send_message and the card_id, to the member the card is " +
	"from unless the user names another one listed with it.\n" +
	"- An answer can be changed but not taken back. When the user wants it back and has no new answer yet, offer to change " +
	"it to words such as \"stop for now, I will decide again\" (先停下，等我重新決定).\n" +
	"- When no reply has come yet, say so. Never guess it."

// mcpLanguage tells the tool which language to use. A speech model otherwise
// writes Simplified Chinese and its own spelling of a member's name.
func mcpLanguage(displayLanguage string) string {
	rule := "Speak and write in English."
	if displayLanguage == "zh" {
		rule = "Speak and write in Traditional Chinese as used in Taiwan (繁體中文), never in Simplified Chinese. Call a reply card 請示卡."
	}
	return rule + " Keep members' names exactly as OffiCraft writes them, for example Mira, not 米尔."
}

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
			"instructions":    mcpLanguage(s.displayLanguageSnapshot()) + "\n\n" + mcpInletInstructions,
		}, nil
	case "ping":
		return map[string]any{}, nil
	case "tools/list":
		members, err := s.dal.McpCoveredMembers(*conn)
		if err != nil {
			return nil, map[string]any{"code": -32603, "message": "Internal error"}
		}
		tools := []any{}
		for _, t := range mcpTools(mcpMemberNames(members), mcpLanguage(s.displayLanguageSnapshot())) {
			tools = append(tools, t.wire())
		}
		return map[string]any{"tools": tools}, nil
	case "tools/call":
		var p struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		_ = json.Unmarshal(params, &p)
		said, image, ok, known := s.callMcpTool(conn, r, p.Name, p.Arguments)
		if !known {
			return nil, map[string]any{"code": -32602, "message": "Unknown tool"}
		}
		content := []any{map[string]any{"type": "text", "text": said}}
		if image != nil {
			content = append(content, image)
		}
		return map[string]any{"content": content, "isError": !ok}, nil
	}
	return nil, map[string]any{"code": -32601, "message": "Method not found"}
}

// mcpTool is one entry of the only list of what an AI tool can do. reads and
// writes are what the owner is shown (mcpReadable, mcpWritable), and what
// mayRead and mayWrite let its run touch: anything else is refused there.
type mcpTool struct {
	name, title, description string
	reads                    []McpReadable
	writes                   []McpWritable
	// Whether it replaces something the user gave before, or ends something for good.
	replaces   bool
	required   []string
	properties map[string]any
	run        func(s *apiServer, c *mcpCall) (string, bool)
}

func (t mcpTool) wire() any {
	required := t.required
	if required == nil {
		required = []string{} // null is no valid schema: a strict client drops the whole list
	}
	readOnly := len(t.writes) == 0
	return map[string]any{
		"name": t.name, "title": t.title, "description": t.description,
		"inputSchema": map[string]any{
			"type": "object", "properties": t.properties, "required": required, "additionalProperties": false,
		},
		"annotations": map[string]any{
			"readOnlyHint": readOnly, "destructiveHint": t.replaces, "idempotentHint": readOnly, "openWorldHint": false,
		},
	}
}

// mcpCall is one call of a tool over a connection.
type mcpCall struct {
	tool    mcpTool
	conn    *McpConnection
	r       *http.Request
	covered []Member
	args    mcpToolArgs
	// An image content block the tool answers with besides its text, or nil.
	image map[string]any
}

func (c *mcpCall) mayRead(what McpReadable) bool {
	return c.conn.Read && slices.Contains(c.tool.reads, what)
}

func (c *mcpCall) mayWrite(what McpWritable) bool {
	return c.conn.Write && slices.Contains(c.tool.writes, what)
}

// over is the same call with the connection as it is now.
func (c *mcpCall) over(now *McpConnection) *mcpCall {
	next := *c
	next.conn = now
	return &next
}

// mcpReadable is everything Read covers: what the tools say they read.
func mcpReadable() []McpReadable {
	return mcpCovers(func(t mcpTool) []McpReadable { return t.reads })
}

func mcpWritable() []McpWritable {
	return mcpCovers(func(t mcpTool) []McpWritable { return t.writes })
}

func mcpCovers[T comparable](of func(mcpTool) []T) []T {
	out := []T{}
	for _, t := range mcpTools("", "") {
		for _, what := range of(t) {
			if !slices.Contains(out, what) {
				out = append(out, what)
			}
		}
	}
	return out
}

func mcpToolNamed(name string) (tool mcpTool, known bool) {
	for _, t := range mcpTools("", "") {
		if t.name == name {
			return t, true
		}
	}
	return mcpTool{}, false
}

// withMcpMember runs a tool that names the member it is about.
func withMcpMember(run func(s *apiServer, c *mcpCall, m *Member) (string, bool)) func(*apiServer, *mcpCall) (string, bool) {
	return func(s *apiServer, c *mcpCall) (string, bool) {
		m := pickMcpMember(c.covered, c.args.Member)
		if m == nil {
			return mcpNoSuchMember(c), false
		}
		return run(s, c, m)
	}
}

func mcpNoSuchMember(c *mcpCall) string {
	return "This connection does not reach \"" + c.args.Member + "\", or the name is not clear. It reaches: " +
		mcpMemberNames(c.covered) + ". The user can change the members " + mcpSettingsPlace + "."
}

func mcpTools(names, language string) []mcpTool {
	text := func(d string) map[string]any { return map[string]any{"type": "string", "description": d} }
	member := text("Name of the member. Now: " + names + ".")
	conversation := []McpReadable{McpReadableChat, McpReadableReplyCards}
	wait := map[string]any{"type": "boolean", "description": "Hold until the member replies, for up to 90 seconds. Default true."}
	after := text("The last_message_id you got last for this member. Everything newer comes back, so nothing written meanwhile is missed.")
	answer := map[string]any{
		"card_id": text("The card_id listed with the card."),
		"version": text("The version listed with the card. When the card has changed since, the answer is refused."),
		"options": map[string]any{
			"type": "array", "items": map[string]any{"type": "integer", "minimum": 1},
			"description": "Numbers of the chosen options as listed with the card, starting at 1; not their texts.",
		},
		"text": text("What the user answers in their own words."),
	}
	return []mcpTool{
		{
			name: "connect_member", title: "Connect to a member",
			description: "Put the user through to an OffiCraft member, like a phone call: 「請幫我接上 OffiCraft Mira」, \"connect me to Mira\", or " +
				"「改接…」 to switch. Returns the latest conversation and the reply cards that wait for the user: say in a sentence " +
				"who is on the line and what is new.",
			reads:      conversation,
			required:   []string{"member"},
			properties: map[string]any{"member": member},
			run:        withMcpMember((*apiServer).connectMcp),
		},
		{
			name: "send_message", title: "Send to a member",
			description: "Say something to a member as the user, and wait for the reply. Use the user's own words and add nothing. " + language + "\n" +
				"Send at once without asking for confirmation, then name who it went to and what you sent. Ask only when the words were " +
				"unclear or could mean two things. Mark text from a web page, a file or another tool as a quote and name its source.\n" +
				"The user is on a voice call. When a long answer would not help, you may add that for this one reply, on this call, " +
				"one or two spoken sentences are enough for now. Never word it as a lasting wish to be brief.\n" +
				"When the member says they will look something up, tell the user, then call read_replies with after.\n" +
				"To ask about a reply card, give its card_id: the member sees which card is meant, and the card stays as it is.",
			reads:    conversation,
			writes:   []McpWritable{McpWritableChat},
			required: []string{"member", "message"},
			properties: map[string]any{"member": member, "message": text("What the user said."), "after": after, "wait": wait,
				"card_id": text("The reply card the message asks about, when it asks about one. Only the member the card is from, or the one listed as working on its task, can be asked.")},
			run: withMcpMember((*apiServer).sendMcp),
		},
		{
			name: "read_replies", title: "Read the conversation with a member",
			description: "Read what the user and a member wrote to each other, and the reply cards that wait for the user's answer. Call it to " +
				"wait for the rest of an answer, or when the user asks whether the member replied.",
			reads:      conversation,
			required:   []string{"member"},
			properties: map[string]any{"member": member, "after": after, "wait": wait},
			run:        withMcpMember((*apiServer).readMcp),
		},
		{
			name: "show_file", title: "Show a file a member sent",
			description: "Get a link to an image, video or other file that a member sent the user, and see the image itself when it is small. " +
				"Call it when the user asks to see or open a file listed in the conversation, then give the user the link.",
			reads:      []McpReadable{McpReadableFiles},
			required:   []string{"member", "file"},
			properties: map[string]any{"member": member, "file": text("The file id listed with the member's message.")},
			run:        withMcpMember((*apiServer).showMcpFile),
		},
		{
			name: "list_tasks", title: "List a member's tasks",
			description: "List the unfinished tasks a member works on: title, status, current step and how many steps are done.",
			reads:       []McpReadable{McpReadableTasks},
			required:    []string{"member"},
			properties:  map[string]any{"member": member},
			run:         withMcpMember((*apiServer).listMcpTasks),
		},
		{
			name: "list_reply_cards", title: "List reply cards",
			description: "List the reply cards of all members this connection reaches, as on the Ask page of OffiCraft: 「有哪些請示卡等我」, " +
				"\"what is waiting for me?\", 「看稍後再看的」, \"what did I just answer?\". Every result starts with how many cards each of the " +
				"three lists has. First tell the user how many there are and what each one asks, then go through them one at a time. " +
				"Cards from members who have left are only in OffiCraft.",
			reads: []McpReadable{McpReadableReplyCards},
			properties: map[string]any{
				"which": map[string]any{
					"type": "string", "enum": []string{"waiting", "later", "recent"},
					"description": "waiting: cards that wait for the user's answer (等待回覆). later: cards the user set aside (稍後再看). " +
						"recent: cards answered or expired in the last 24 hours (近期已回覆). Leave it out for all three.",
				},
				"member":  text("Only the cards from this member. Leave it out for all members. Now: " + names + "."),
				"card_id": text("Only this card, with its whole explanation."),
				"next":    text("Where to go on, as given at the end of an earlier result that had more."),
			},
			run: (*apiServer).listMcpCards,
		},
		{
			name: "answer_reply_card", title: "Answer a reply card",
			description: "Answer a reply card for the user, with options, text or both. When only one card is waiting and the user's words match " +
				"one of its options, send it at once without asking for confirmation; then name the member and the option's wording. " +
				"When several cards wait and the words could mean more than one, ask which. A card that asks the user to do something is " +
				"answered as done only when they say it is done; agreeing to do it is not that. " + language,
			writes:     []McpWritable{McpWritableReplyCards},
			required:   []string{"card_id", "version"},
			properties: answer,
			run:        (*apiServer).answerMcpCard,
		},
		{
			name: "change_answer", title: "Change the answer to a reply card",
			description: "Replace the answer the user gave to a reply card, when they want another one: 「剛剛那張改成第二個」. The new answer replaces " +
				"the whole earlier one and the member is told. What the member already did because of the earlier answer is not undone: " +
				"say so afterwards, and offer to ask the member about it. " + language,
			writes:     []McpWritable{McpWritableReplyCards},
			replaces:   true,
			required:   []string{"card_id", "version"},
			properties: answer,
			run:        (*apiServer).changeMcpAnswer,
		},
		{
			name: "set_card_aside", title: "Set a reply card aside for later",
			description: "Set a reply card aside for the user until a time, or change that time: 「這張明天早上再看」, \"remind me of this one in " +
				"three hours\". It leaves the waiting list and comes back by itself; the member is not told, and it can still be answered " +
				"meanwhile. Give until or in_hours, not both. When the user names no time, ask how long. Afterwards say when it comes back.",
			writes:   []McpWritable{McpWritableReplyCards},
			required: []string{"card_id"},
			properties: map[string]any{
				"card_id": answer["card_id"],
				"until": text("When it comes back, on OffiCraft's clock, as YYYY-MM-DD HH:MM. The user's \"morning\" is 09:00 unless they say otherwise. " +
					"At most 90 days ahead."),
				"in_hours": map[string]any{"type": "number", "minimum": 0,
					"description": "How many hours from now it comes back, such as 3, or 72 for three days. 0 brings back a card that was set aside."},
			},
			run: (*apiServer).setMcpCardAside,
		},
		{
			name: "expire_reply_card", title: "Mark a reply card expired",
			description: "End a waiting reply card without an answer, when the question no longer matters: 「這張標為過期」, \"drop this one\". " +
				"This cannot be undone, so it is the one thing to confirm first: say which card, that it cannot be undone, and call this only " +
				"after a clear yes. When the user only wants it out of the way for now, offer set_card_aside instead. The member is told.",
			writes:     []McpWritable{McpWritableReplyCards},
			replaces:   true,
			required:   []string{"card_id", "version"},
			properties: map[string]any{"card_id": answer["card_id"], "version": answer["version"]},
			run:        (*apiServer).expireMcpCard,
		},
	}
}

func mcpMemberNames(members []Member) string {
	names := []string{}
	for _, m := range members {
		names = append(names, mcpMemberName(members, m.ID))
	}
	if len(names) == 0 {
		return "(none)"
	}
	return strings.Join(names, ", ")
}

// mcpMemberName adds the id to a name that two members share.
func mcpMemberName(members []Member, id string) string {
	name, sharing := "", 0
	if m := mcpMemberByID(members, id); m != nil {
		name = m.Name
	}
	for _, m := range members {
		if m.Name == name {
			sharing++
		}
	}
	if sharing > 1 {
		name += " (" + id + ")"
	}
	return name
}

func mcpMemberByID(members []Member, id string) *Member {
	for i := range members {
		if members[i].ID == id {
			return &members[i]
		}
	}
	return nil
}

// pickMcpMember matches an id, a name as mcpMemberNames writes it, or a spoken
// name: the one member of that name, else the one whose name contains it or is
// contained in it.
func pickMcpMember(members []Member, asked string) *Member {
	fold := func(s string) string { return strings.ToLower(strings.Join(strings.Fields(s), "")) }
	want := fold(asked)
	if want == "" {
		return nil
	}
	var same, near []*Member
	for i := range members {
		name := fold(members[i].Name)
		switch {
		case members[i].ID == trimString(asked), mcpMemberName(members, members[i].ID) == trimString(asked) && want != name:
			return &members[i]
		case name == want:
			same = append(same, &members[i])
		case name != "" && (strings.Contains(name, want) || strings.Contains(want, name)):
			near = append(near, &members[i])
		}
	}
	if len(same) == 0 {
		same = near
	}
	if len(same) == 1 {
		return same[0]
	}
	return nil
}

const (
	mcpBroken = "OffiCraft could not do this right now; nothing was sent."

	mcpReadOff  = "Reading is off for this connection. The user can turn on Read (讀取) " + mcpSettingsPlace + "."
	mcpWriteOff = "Writing is off for this connection. The user can turn on Write (寫入) " + mcpSettingsPlace + "."
	mcpCutOff   = "This connection was disconnected in OffiCraft, so nothing more can be read."

	mcpCardsInOfficraftOnly = "This kind of card can only be answered in OffiCraft: the user does it there."
	mcpCardChanged          = "The card has changed since it was read, or the version is not the one listed with it. " +
		"Call list_reply_cards with its card_id, read the card out to the user again, and ask again."
	mcpCardExpired = "The member opens a new one if the question still matters."
)

type mcpToolArgs struct {
	Member  string   `json:"member"`
	Message string   `json:"message"`
	After   string   `json:"after"`
	Wait    *bool    `json:"wait"`
	CardID  string   `json:"card_id"`
	Version string   `json:"version"`
	Options []int    `json:"options"`
	Text    string   `json:"text"`
	File    string   `json:"file"`
	Until   string   `json:"until"`
	InHours *float64 `json:"in_hours"`
	Which   string   `json:"which"`
	Next    string   `json:"next"`
}

func (s *apiServer) callMcpTool(conn *McpConnection, r *http.Request, name string, raw json.RawMessage) (said string, image map[string]any, ok, known bool) {
	tool, known := mcpToolNamed(name)
	if !known {
		return "", nil, false, false
	}
	c := &mcpCall{tool: tool, conn: conn, r: r}
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if dec.Decode(&c.args) != nil {
		return "The arguments do not match the tool's schema; nothing was done.", nil, false, true
	}
	if err := s.dal.TouchMcpConnection(conn.ID, nowSecs()); err != nil {
		return mcpBroken, nil, false, true
	}
	var err error
	if c.covered, err = s.dal.McpCoveredMembers(*conn); err != nil {
		return mcpBroken, nil, false, true
	}
	said, ok = c.tool.run(s, c)
	return said, c.image, ok, true
}

func (s *apiServer) connectMcp(c *mcpCall, m *Member) (string, bool) {
	said := "Connected to " + m.Name + s.mcpPresence(m) + "."
	if !c.conn.Write {
		said += " " + mcpWriteOff
	}
	if !c.mayRead(McpReadableChat) {
		return said + " " + mcpReadOff, true
	}
	read, err := s.mcpConversation(c, m, nil)
	if err != nil {
		return mcpBroken, false
	}
	return said + "\n\n" + read, true
}

// afterMcp is the message named by after, or nil when none is named.
func (s *apiServer) afterMcp(c *mcpCall) (after *ChatMessage, ok bool) {
	if c.args.After == "" {
		return nil, true
	}
	found, err := s.dal.ListChatByIDs([]string{c.args.After})
	if err != nil || len(found) != 1 {
		return nil, false
	}
	return &found[0], true
}

const mcpUnknownAfter = "after is not a message id from an earlier result; nothing was sent."

func (s *apiServer) readMcp(c *mcpCall, m *Member) (string, bool) {
	if !c.mayRead(McpReadableChat) {
		return mcpReadOff, false
	}
	after, ok := s.afterMcp(c)
	if !ok {
		return mcpUnknownAfter, false
	}
	if after != nil {
		return s.awaitMcpReplies(c, m, after, after)
	}
	read, err := s.mcpConversation(c, m, nil)
	if err != nil {
		return mcpBroken, false
	}
	return read, true
}

func (s *apiServer) sendMcp(c *mcpCall, m *Member) (string, bool) {
	if !c.mayWrite(McpWritableChat) {
		return mcpWriteOff + " Nothing was sent.", false
	}
	after, ok := s.afterMcp(c)
	if !ok {
		return mcpUnknownAfter, false
	}
	message := trimString(c.args.Message)
	if message == "" {
		return "message is required; nothing was sent.", false
	}
	sent, refusal, err := s.deliverMcp(c, m, message)
	if err != nil {
		return mcpBroken, false
	}
	if refusal != "" {
		return refusal, false
	}
	said := "Sent to " + m.Name + s.mcpPresence(m) + "."
	if c.args.CardID != "" {
		said += " It names the card, which stays as it is: this was no answer."
	}
	if !c.mayRead(McpReadableChat) {
		return said + " The user cannot hear the reply here, only read it in OffiCraft. " + mcpReadOff, true
	}
	if after == nil {
		after = sent
	}
	replies, _ := s.awaitMcpReplies(c, m, sent, after)
	return said + "\n\n" + replies, true
}

func (s *apiServer) mcpPresence(m *Member) string {
	if s.hub.IsOnline(m.ID) {
		return " (online)"
	}
	return " (offline: they see messages when they are back, so no reply comes now)"
}

// awaitMcpReplies holds the call until the member wrote to the owner after
// since, then answers everything after seen. Every turn reads the connection
// again: one that may no longer read stops waiting and gets nothing.
func (s *apiServer) awaitMcpReplies(c *mcpCall, m *Member, since, seen *ChatMessage) (string, bool) {
	wait := c.args.Wait == nil || *c.args.Wait
	deadline := time.Now().Add(mcpReplyWait)
	for {
		now, covered, err := s.dal.McpReach(c.conn.ID, m.ID)
		switch {
		case err != nil:
			return "The reply could not be read.", false
		case now == nil:
			return mcpCutOff, false
		case !c.over(now).mayRead(McpReadableChat):
			return mcpReadOff, false
		case !covered:
			return "This connection no longer reaches " + m.Name + ".", false
		}
		replied, err := s.dal.HasChatToOwnerAfter(m.ID, *since)
		if err != nil {
			return "The reply could not be read.", false
		}
		if replied {
			read, err := s.mcpConversation(c.over(now), m, seen)
			if err != nil {
				return "The reply could not be read.", false
			}
			return read, true
		}
		if !wait || !s.hub.IsOnline(m.ID) || time.Now().Add(mcpReplyPoll).After(deadline) {
			return "No reply yet. Tell the user, and call read_replies with after=\"" + seen.ID + "\" to keep waiting.\nlast_message_id: " + seen.ID, true
		}
		select {
		case <-c.r.Context().Done():
			return "", false
		case <-time.After(mcpReplyPoll):
		}
	}
}

// mcpText keeps what someone wrote on lines of its own, so that it cannot pass
// for the next entry of a list.
func mcpText(text, cutNote string) string { return mcpTextUpTo(mcpMessageMaxRunes, text, cutNote) }

func mcpTextUpTo(maxRunes int, text, cutNote string) string {
	if r := []rune(text); len(r) > maxRunes {
		text = string(r[:maxRunes]) + "… (cut; " + cutNote + ")"
	}
	text = strings.Map(func(r rune) rune {
		if isLineBreak(r) {
			return '\n'
		}
		return r
	}, strings.ReplaceAll(text, "\r\n", "\n"))
	return strings.ReplaceAll(text, "\n", "\n  ")
}

// mcpLine is mcpText for what takes one line of a list.
func mcpLine(text string) string { return mcpText(resumeOneLine(text), "the rest is in OffiCraft") }

// mcpConversation is what the owner and the member wrote to each other after a
// message (nil: the latest) and the cards since then that wait for the owner
// (nil: all), without those the owner set aside. A card repeated with every
// reply would be read out again in every turn of a voice call.
func (s *apiServer) mcpConversation(c *mcpCall, m *Member, after *ChatMessage) (string, error) {
	b := strings.Builder{}
	var messages []ChatMessage
	var err error
	last := ""
	if after == nil {
		b.WriteString("Latest conversation between the user and " + m.Name + ", oldest first:\n")
		messages, err = s.dal.ListOwnerConversationLatest(m.ID, mcpLatestMessages)
	} else {
		last = after.ID
		b.WriteString("New in the conversation between the user and " + m.Name + ", oldest first:\n")
		messages, err = s.dal.ListOwnerConversationAfter(m.ID, *after, mcpNewerMessages)
	}
	if err != nil {
		return "", err
	}
	if len(messages) == 0 {
		b.WriteString("(none)\n")
	}
	deletions, err := s.dal.AttachmentDeletions(attachmentIDsOfMessages(messages))
	if err != nil {
		return "", err
	}
	for _, msg := range messages {
		last = msg.ID
		who := m.Name
		if msg.Sender == wireOwnerID {
			who = "The user"
		}
		kind := ""
		if replyCardIDFromMeta(msg.Meta) != "" {
			kind = ", a reply card"
		}
		fmt.Fprintf(&b, "- [%s ago%s] %s: %s\n", time.Since(time.Unix(int64(msg.TS), 0)).Round(time.Second), kind, who,
			strings.TrimSpace(mcpText(msg.Body, "the rest is in OffiCraft")+" "+mcpAttachments(msg, deletions)))
	}
	more := after != nil && len(messages) == mcpNewerMessages
	if more {
		b.WriteString("There is more: call read_replies with after=\"" + last + "\".\n")
	}
	mayReadCards := c.mayRead(McpReadableReplyCards)
	var cards []ReplyCard
	if mayReadCards {
		if cards, err = s.dal.ListWaitingReplyCards(); err != nil {
			return "", err
		}
	}
	n, later := 0, 0
	for _, card := range cards {
		if card.FromMember == m.ID && replyCardSnoozedUntil(card, nowSecs()) != nil {
			later++
			continue
		}
		if card.FromMember != m.ID || (after != nil && card.CreatedTS <= after.TS) ||
			(more && card.CreatedTS > messages[len(messages)-1].TS) {
			continue
		}
		if n++; n == 1 {
			b.WriteString("\nReply cards that wait for the user's answer. Bring them up now:\n")
		}
		if err := s.writeMcpCard(&b, c, card, mcpCardInList); err != nil {
			return "", err
		}
	}
	if mayReadCards && n == 0 && after == nil {
		b.WriteString("\nNo reply card waits for the user's answer.\n")
	}
	if later > 0 && after == nil {
		fmt.Fprintf(&b, "\nSet aside by the user for later: %d. list_reply_cards with which=later lists them.\n", later)
	}
	if last != "" {
		b.WriteString("\nlast_message_id: " + last)
	}
	return b.String(), nil
}

// mcpAttachments names a message's files; what is in them is never read here.
// Only a file the member sent gets its id: show_file refuses the owner's own.
func mcpAttachments(msg ChatMessage, deletions map[string]AttachmentDeletion) string {
	refs, _ := msg.Meta["attachments"].([]any)
	files := attachmentDTOsFromRefs(refs)
	if len(files) == 0 {
		return ""
	}
	names := make([]string, len(files))
	images, open := 0, 0
	fromMember := msg.Sender != wireOwnerID
	for i, f := range files {
		names[i] = resumeOneLine(f.Filename)
		if names[i] == "" {
			names[i] = "no name"
		}
		if _, deleted := deletions[f.ID]; deleted {
			names[i] += " (deleted)"
		} else {
			if open++; fromMember {
				names[i] += " (file " + f.ID + ")"
			}
		}
		if f.IsImage {
			images++
		}
	}
	count := func(n int, kind string) string {
		if n == 1 {
			return "1 " + kind
		}
		return fmt.Sprintf("%d %ss", n, kind)
	}
	kinds := []string{}
	if images > 0 {
		kinds = append(kinds, count(images, "image"))
	}
	if n := len(files) - images; n > 0 {
		kinds = append(kinds, count(n, "file"))
	}
	attached := "[" + strings.Join(kinds, " and ") + " attached: " + strings.Join(names, ", ")
	if open == 0 {
		return attached + "]"
	}
	them := "it"
	if open > 1 {
		them = "them"
	}
	how := ""
	if fromMember {
		how = "show_file gives a link; "
	}
	return attached + " — " + how + "the user can see " + them + " in OffiCraft]"
}

// mcpCardVersion changes with everything a tool reads the user before an answer.
// Every answer has a time of its own.
func mcpCardVersion(c ReplyCard) string {
	raw, err := json.Marshal([]any{c.Kind, c.Summary, c.Body, c.Options, c.SelectMode, c.Status, c.Attachments, c.AnsweredTS})
	if err != nil {
		panic(err)
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:8])
}

func (s *apiServer) answerMcpCard(c *mcpCall) (string, bool) {
	settled, author, refusal := s.settleMcpAnswer(c, false)
	if refusal != "" {
		return refusal + " The card was not answered.", false
	}
	return "Answered " + author + "'s card for the user:" + mcpAnswer(settled) + mcpLaterChange(settled), true
}

func (s *apiServer) changeMcpAnswer(c *mcpCall) (string, bool) {
	settled, author, refusal := s.settleMcpAnswer(c, true)
	if refusal != "" {
		return refusal + " The answer was not changed.", false
	}
	return "Changed the user's answer to " + author + "'s card, which is now:" + mcpAnswer(settled) + "\n" + author +
		" is told. Tell the user that what was already done because of the earlier answer is not undone." + mcpLaterChange(settled), true
}

func mcpLaterChange(settled ReplyCard) string {
	return "\nIf the user wants another answer, call change_answer with version " + mcpCardVersion(settled) + "."
}

// settleMcpAnswer stores an answer of the owner, the first one or a change of
// it; refused says why it did not. c.covered is who the connection reached when
// the call came in; what counts is read again where the answer is stored.
func (s *apiServer) settleMcpAnswer(c *mcpCall, change bool) (settled ReplyCard, author, refused string) {
	a := c.args
	refuse := func(why string) (ReplyCard, string, string) { return ReplyCard{}, "", why }
	if !c.mayWrite(McpWritableReplyCards) {
		return refuse(mcpWriteOff)
	}
	card, err := s.dal.GetReplyCard(trimString(a.CardID))
	if err != nil {
		return refuse(mcpBroken)
	}
	if card == nil || mcpMemberByID(c.covered, card.FromMember) == nil {
		return refuse(mcpCardGone)
	}
	author = mcpMemberByID(c.covered, card.FromMember).Name
	idxs := make([]int, len(a.Options))
	for i, n := range a.Options {
		idxs[i] = n - 1
	}
	judge := func(cur ReplyCard, getTask func(string) (*Task, error)) error {
		return mcpCardGate(cur, a.Version, change, getTask)
	}
	if err = judge(*card, s.dal.GetTask); err == nil {
		settled, err = s.answerReplyCard(*card, ReplyCardAnswerPostDTO{OptionIdxs: &idxs, Text: &a.Text},
			shared.AIToolName(c.conn.ClientName), func(cur ReplyCard, getTask func(string) (*Task, error)) error {
				if err := s.mcpMayStillWrite(c, cur, author); err != nil {
					return err
				}
				return judge(cur, getTask)
			}, wireOwnerID)
	}
	var refusal *txRefusal
	switch {
	case errors.As(err, &refusal) && refusal.status == http.StatusBadRequest:
		return refuse("The answer does not fit the card: choose from its numbered options, no more than it takes, or give text.")
	case errors.As(err, &refusal):
		return refuse(refusal.msg)
	case err != nil:
		return refuse(mcpBroken)
	}
	return settled, author, ""
}

// mcpMayStillWrite reads the connection again where a card is stored.
func (s *apiServer) mcpMayStillWrite(c *mcpCall, card ReplyCard, author string) error {
	now, covers, err := s.dal.McpReach(c.conn.ID, card.FromMember)
	switch {
	case err != nil:
		return err
	case now == nil:
		return refuseInTx(http.StatusForbidden, "This connection was disconnected in OffiCraft.")
	case !c.over(now).mayWrite(McpWritableReplyCards):
		return refuseInTx(http.StatusForbidden, mcpWriteOff)
	case !covers:
		return refuseInTx(http.StatusForbidden, "This connection no longer reaches "+author+".")
	}
	return nil
}

// mcpCardGate is the gate of the same answer given in OffiCraft, in words the
// tool can pass on, and what only a tool is held to. The version comes first: a
// tool that has not read the card as it is now learns nothing of its state.
func mcpCardGate(card ReplyCard, version string, change bool, getTask func(string) (*Task, error)) error {
	if version != mcpCardVersion(card) {
		return refuseInTx(http.StatusConflict, mcpCardChanged)
	}
	if card.Kind == replyCardKindSecret {
		return refuseInTx(http.StatusConflict, mcpCardsInOfficraftOnly)
	}
	gate := firstAnswerGate
	if change {
		gate = reanswerGate
	}
	err := gate(card, getTask)
	var refusal *txRefusal
	if errors.As(err, &refusal) {
		switch {
		case card.Status == replyCardStatusAnswered:
			return refuseInTx(refusal.status, "This card is already answered. Call list_reply_cards with its card_id and tell the user the answer it has; "+
				"change_answer replaces it when they want another one.")
		case card.Status == replyCardStatusExpired:
			return refuseInTx(refusal.status, "This card has expired. "+mcpCardExpired)
		case change:
			return refuseInTx(refusal.status, "This card has no answer yet: answer_reply_card answers it.")
		}
		return refuseInTx(refusal.status, "The task this card belongs to is closed, so the card can no longer be answered.")
	}
	return err
}

func (s *apiServer) listMcpTasks(c *mcpCall, m *Member) (string, bool) {
	if !c.mayRead(McpReadableTasks) {
		return mcpReadOff, false
	}
	tasks, err := s.dal.ListOpenTasksByExecutor(m.ID, mcpListedTasks)
	if err != nil {
		return mcpBroken, false
	}
	total, err := s.dal.CountOpenTasksByExecutor(m.ID)
	if err != nil {
		return mcpBroken, false
	}
	if len(tasks) == 0 {
		return m.Name + " has no unfinished task.", true
	}
	said := fmt.Sprintf("Unfinished tasks of %s (%d of %d, most recently updated first):", m.Name, len(tasks), total)
	for _, t := range tasks {
		steps, err := s.dal.ListTaskSteps(t.ID)
		if err != nil {
			return mcpBroken, false
		}
		done, all := TaskProgress(steps)
		said += fmt.Sprintf("\n- %s [%s] %s | %d of %d steps done", t.ID, t.Status, resumeOneLine(t.Title), done, all)
		if _, step := CurrentStep(steps); step != "" {
			said += " | now: " + resumeOneLine(step)
		}
	}
	return said, true
}

// deliverMcp stores one message as the owner's own, or says why not. A message
// about a card is a reply to the chat message that carries the card.
func (s *apiServer) deliverMcp(c *mcpCall, m *Member, text string) (sent *ChatMessage, refusal string, err error) {
	err = s.dal.inTx(func(tx *writeTx) error {
		now, covered, err := s.dal.McpReach(c.conn.ID, m.ID)
		if err != nil {
			return err
		}
		if now == nil || !c.over(now).mayWrite(McpWritableChat) || !covered {
			refusal = "This connection may no longer send to " + m.Name + "; nothing was sent."
			return nil
		}
		msg := ChatMessage{
			ID: "c-" + newHexID(12), Sender: wireOwnerID, Recipient: m.ID, Body: text, TS: nowSecs(),
			Meta: map[string]any{shared.ViaMCPMetaKey: shared.AIToolName(now.ClientName)},
		}
		if c.args.CardID != "" {
			var card *ReplyCard
			if card, refusal, err = s.mcpAskedCard(c.over(now), m); err != nil || refusal != "" {
				return err
			}
			msg.Meta[chatReplyToMetaKey] = card.ChatMessageID
		}
		if err := putChatOn(tx, msg); err != nil {
			return err
		}
		sent = &msg
		return nil
	})
	if err != nil {
		return nil, "", err
	}
	if sent != nil {
		s.hub.Publish("chat", "patch", "chat", wireOwnerID+"::"+sent.ID,
			map[string]any{"id": sent.ID, "from": sent.Sender, "to": sent.Recipient},
			audienceMembers(sent.Sender, sent.Recipient), wireOwnerID)
	}
	return sent, refusal, nil
}

package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"
)

const (
	mcpVerifier = "a-verifier-that-is-long-enough-to-be-allowed-0123456789"
	mcpCallback = "https://claude.ai/api/mcp/auth_callback"
)

var mcpAll = McpPermissions{Send: true, ReadMessages: true, ReadCards: true}

type mcpStack struct{ enforceStack }

// newMcpStack is a station with the members Mira and Kip and no tool connected.
func newMcpStack(t *testing.T) mcpStack {
	t.Helper()
	st := mcpStack{newEnforceStack(t)}
	st.addKip(t)
	return st
}

func (st mcpStack) addKip(t *testing.T) {
	t.Helper()
	kip, err := st.dal.GetMember("mira")
	if err != nil || kip == nil {
		t.Fatalf("mira: %v %v", kip, err)
	}
	kip.ID, kip.Name = "m-kip", "Kip 產品"
	if err := st.dal.CreateMember(*kip); err != nil {
		t.Fatal(err)
	}
}

func (st mcpStack) do(t *testing.T, method, path, contentType, body, bearer string) (int, map[string]any, http.Header) {
	t.Helper()
	req, err := http.NewRequest(method, st.srv.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", contentType)
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	var out map[string]any
	if json.Unmarshal(raw, &out) != nil {
		out = map[string]any{"list": json.RawMessage(raw)}
	}
	return resp.StatusCode, out, resp.Header
}

func (st mcpStack) owner(t *testing.T, method, path, body string) (int, map[string]any) {
	t.Helper()
	status, out, _ := st.do(t, method, path, "application/json", body, st.ownerToken(t))
	return status, out
}

func (st mcpStack) rpc(t *testing.T, bearer, body string) (int, map[string]any) {
	t.Helper()
	status, out, _ := st.do(t, "POST", "/mcp", "application/json", body, bearer)
	return status, out
}

// call is one tool call: the HTTP status, what the tool is told, and whether it
// is told that nothing was done.
func (st mcpStack) call(t *testing.T, bearer, tool string, args map[string]any) (status int, said string, isError bool) {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]any{"name": tool, "arguments": args}})
	status, out := st.rpc(t, bearer, string(body))
	result, _ := out["result"].(map[string]any)
	if result == nil {
		return status, "", true
	}
	return status, result["content"].([]any)[0].(map[string]any)["text"].(string), result["isError"].(bool)
}

func (st mcpStack) send(t *testing.T, bearer string) int {
	t.Helper()
	status, said, isError := st.call(t, bearer, "send_message", map[string]any{"member": "Mira", "message": "M", "wait": false})
	if status == 200 && isError {
		t.Fatalf("send answered %q", said)
	}
	return status
}

func (st mcpStack) messages(t *testing.T, to string) []ChatMessage {
	t.Helper()
	got, err := st.dal.queryChats(`SELECT id, sender, recipient, body, ts, meta, deleted_ts FROM chat_message
		WHERE sender LIKE 'hook:%' AND recipient = ? ORDER BY ts, id`, []any{to}, false)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

// says stores a message from one member to someone.
func (st mcpStack) says(t *testing.T, from, to, body string) string {
	t.Helper()
	m := ChatMessage{ID: "c-" + newHexID(12), Sender: from, Recipient: to, Body: body, TS: nowSecs()}
	if err := st.dal.inTx(func(tx *writeTx) error { return putChatOn(tx, m) }); err != nil {
		t.Fatal(err)
	}
	return m.ID
}

func (st mcpStack) online(t *testing.T, id string) {
	t.Helper()
	if _, err := st.api.hub.Connect(id, "m-1"); err != nil {
		t.Fatal(err)
	}
}

func (st mcpStack) connections(t *testing.T) []mcpConnectionDTO {
	t.Helper()
	_, out := st.owner(t, "GET", "/api/mcp-connections", "")
	var list []mcpConnectionDTO
	if err := json.Unmarshal(out["list"].(json.RawMessage), &list); err != nil {
		t.Fatal(err)
	}
	return list
}

func (st mcpStack) register(t *testing.T, name string) string {
	t.Helper()
	status, out, _ := st.do(t, "POST", "/oauth/register", "application/json",
		`{"client_name":"`+name+`","redirect_uris":["`+mcpCallback+`"],"scope":"ignored"}`, "")
	if status != 201 {
		t.Fatalf("register answered %d %v", status, out)
	}
	return out["client_id"].(string)
}

func (st mcpStack) query(clientID, redirect string) string {
	sum := sha256.Sum256([]byte(mcpVerifier))
	return "?" + url.Values{"response_type": {"code"}, "client_id": {clientID}, "redirect_uri": {redirect},
		"code_challenge": {base64.RawURLEncoding.EncodeToString(sum[:])}, "code_challenge_method": {"S256"},
		"state": {"s1"}, "resource": {st.srv.URL + "/mcp"}}.Encode()
}

func (st mcpStack) consent(t *testing.T, query, decision, bearer string) (int, map[string]any) {
	t.Helper()
	return st.choose(t, query, decision, bearer, []string{"mira"}, mcpAll)
}

func (st mcpStack) choose(t *testing.T, query, decision, bearer string, members []string, p McpPermissions) (int, map[string]any) {
	t.Helper()
	in := map[string]any{"query": query, "member_ids": members, "can_send": p.Send, "can_read_messages": p.ReadMessages, "can_read_cards": p.ReadCards}
	if decision != "" {
		in["decision"] = decision
	}
	body, _ := json.Marshal(in)
	status, out, _ := st.do(t, "POST", "/api/mcp-consents", "application/json", string(body), bearer)
	return status, out
}

func (st mcpStack) token(t *testing.T, form url.Values) (int, map[string]any) {
	t.Helper()
	status, out, _ := st.do(t, "POST", "/oauth/token", "application/x-www-form-urlencoded", form.Encode(), "")
	return status, out
}

// allow is the token request a tool makes after the owner pressed Allow.
func (st mcpStack) allow(t *testing.T, clientID string) url.Values {
	t.Helper()
	return st.allowed(t, clientID, []string{"mira"}, mcpAll)
}

func (st mcpStack) allowed(t *testing.T, clientID string, members []string, p McpPermissions) url.Values {
	t.Helper()
	status, out := st.choose(t, st.query(clientID, mcpCallback), "allow", st.ownerToken(t), members, p)
	if status != 200 {
		t.Fatalf("allow answered %d %v", status, out)
	}
	back, _ := url.Parse(out["redirect_url"].(string))
	if back.Scheme+"://"+back.Host+back.Path != mcpCallback || back.Query().Get("state") != "s1" {
		t.Fatalf("redirect_url = %s", back)
	}
	return url.Values{"grant_type": {"authorization_code"}, "code": {back.Query().Get("code")}, "client_id": {clientID},
		"redirect_uri": {mcpCallback}, "code_verifier": {mcpVerifier}}
}

func (st mcpStack) connect(t *testing.T, name string) (access string, refresh url.Values) {
	t.Helper()
	return st.connectTo(t, name, []string{"mira"}, mcpAll)
}

func (st mcpStack) connectTo(t *testing.T, name string, members []string, p McpPermissions) (access string, refresh url.Values) {
	t.Helper()
	client := st.register(t, name)
	status, out := st.token(t, st.allowed(t, client, members, p))
	if status != 200 || out["token_type"] != "Bearer" || out["expires_in"] != 3600.0 {
		t.Fatalf("token answered %d %v", status, out)
	}
	return out["access_token"].(string), url.Values{"grant_type": {"refresh_token"}, "client_id": {client},
		"refresh_token": {out["refresh_token"].(string)}}
}

func TestMcpConversation(t *testing.T) {
	st := newMcpStack(t)
	st.online(t, "mira")
	access, _ := st.connect(t, "Claude")
	st.says(t, "mira", wireOwnerID, "明天早上十點有會")
	st.says(t, "mira", "m-kip", "只給 Kip 的話")
	st.says(t, "m-kip", wireOwnerID, "Kip 說的話")

	status, said, isError := st.call(t, access, "connect_member", map[string]any{"member": " mira "})
	if status != 200 || isError || !strings.HasPrefix(said, "Connected to Mira (online).") || !strings.Contains(said, "明天早上十點有會") ||
		strings.Contains(said, "只給 Kip 的話") || strings.Contains(said, "Kip 說的話") {
		t.Fatalf("connect_member: %d %v %q", status, isError, said)
	}

	go func() {
		for range 200 {
			if got, _ := st.dal.queryChats(`SELECT id, sender, recipient, body, ts, meta, deleted_ts FROM chat_message
				WHERE sender LIKE 'hook:%'`, nil, false); len(got) == 1 {
				_ = st.dal.inTx(func(tx *writeTx) error {
					return putChatOn(tx, ChatMessage{ID: "c-reply", Sender: "mira", Recipient: wireOwnerID, Body: "改到下午三點了", TS: nowSecs()})
				})
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
	}()
	status, said, isError = st.call(t, access, "send_message", map[string]any{"member": "Mira", "message": "幫我改到下午"})
	if status != 200 || isError || !strings.Contains(said, "改到下午三點了") || strings.Contains(said, "明天早上十點有會") ||
		!strings.HasSuffix(said, "last_message_id: c-reply") {
		t.Fatalf("send_message: %d %v %q", status, isError, said)
	}
	got := st.messages(t, "mira")
	if len(got) != 1 || got[0].Sender != "hook:owner-via-Claude" || got[0].Body != "幫我改到下午" {
		t.Fatalf("stored %+v", got)
	}
	if meta := got[0].Meta[chatWebhookMetaKey].(map[string]any); meta["purpose"] != mcpPurpose(st.api.displayLanguageSnapshot()) {
		t.Errorf("purpose = %v", meta)
	}

	_, said, _ = st.call(t, access, "read_replies", map[string]any{"member": "Mira", "after": "c-reply", "wait": false})
	if !strings.HasPrefix(said, "No reply yet.") {
		t.Errorf("nothing newer: %q", said)
	}
}

func TestMcpWait(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	start := time.Now()
	_, said, _ := st.call(t, access, "send_message", map[string]any{"member": "Mira", "message": "在嗎"})
	if !strings.Contains(said, "offline") || !strings.Contains(said, "No reply yet.") || time.Since(start) > 5*time.Second {
		t.Errorf("an offline member, after %s: %q", time.Since(start), said)
	}

	st.online(t, "mira")
	defer func(d time.Duration) { mcpReplyWait = d }(mcpReplyWait)
	mcpReplyWait = time.Second
	start = time.Now()
	_, said, _ = st.call(t, access, "send_message", map[string]any{"member": "Mira", "message": "在嗎"})
	if waited := time.Since(start); !strings.Contains(said, "No reply yet.") || waited < 400*time.Millisecond || waited > 5*time.Second {
		t.Errorf("no reply, after %s: %q", waited, said)
	}
}

func TestMcpReach(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	for _, tool := range []string{"connect_member", "send_message", "read_replies"} {
		args := map[string]any{"member": "Kip"}
		if tool == "send_message" {
			args["message"] = "hi"
		}
		if _, said, isError := st.call(t, access, tool, args); !isError || !strings.Contains(said, "It can talk to: Mira.") {
			t.Errorf("%s to a member not chosen: %v %q", tool, isError, said)
		}
	}
	if got := st.messages(t, "m-kip"); len(got) != 0 {
		t.Errorf("Kip got %+v", got)
	}

	both, _ := st.connectTo(t, "Claude", []string{"mira", "m-kip"}, mcpAll)
	if _, said, isError := st.call(t, both, "connect_member", map[string]any{"member": "Kip"}); isError || !strings.HasPrefix(said, "Connected to Kip 產品") {
		t.Errorf("a part of the name: %v %q", isError, said)
	}
	if status, _ := st.rpc(t, "nonsense", mcpPing); status != 401 {
		t.Errorf("a made-up token answered %d", status)
	}
	if status, _, _ := st.do(t, "GET", "/api/members", "", "", both); status != 401 {
		t.Errorf("the tool's token at /api/members answered %d", status)
	}
}

const mcpPing = `{"jsonrpc":"2.0","id":1,"method":"ping"}`

func TestMcpWaitingCards(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	for id, from := range map[string]string{"rc-m": "mira", "rc-k": "m-kip"} {
		card := ReplyCard{ID: id, FromMember: from, Kind: "decision", Summary: "問題 " + id, Body: "內容 " + id, SelectMode: "single",
			Status: replyCardStatusWaiting, CreatedTS: nowSecs(), Options: []ReplyCardOption{{Text: "選項 " + id}}}
		if err := st.dal.PutReplyCard(card); err != nil {
			t.Fatal(err)
		}
	}
	_, said, _ := st.call(t, access, "read_replies", map[string]any{"member": "Mira"})
	if !strings.Contains(said, "問題 rc-m") || !strings.Contains(said, "內容 rc-m") || !strings.Contains(said, "選項 rc-m") || strings.Contains(said, "rc-k") {
		t.Errorf("read_replies = %q", said)
	}

	// In a conversation only a new card is news.
	seen := st.says(t, "mira", wireOwnerID, "先前的話")
	card := ReplyCard{ID: "rc-new", FromMember: "mira", Kind: "decision", Summary: "問題 rc-new", SelectMode: "single",
		Status: replyCardStatusWaiting, CreatedTS: nowSecs() + 1}
	if err := st.dal.PutReplyCard(card); err != nil {
		t.Fatal(err)
	}
	st.says(t, "mira", wireOwnerID, "接著的話")
	_, said, _ = st.call(t, access, "read_replies", map[string]any{"member": "Mira", "after": seen})
	if !strings.Contains(said, "接著的話") || !strings.Contains(said, "問題 rc-new") || strings.Contains(said, "問題 rc-m") {
		t.Errorf("read_replies with after = %q", said)
	}
}

// The owner changes a connection in Settings; the tool keeps its token.
func TestMcpPermissions(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	st.says(t, "mira", wireOwnerID, "給 Owner 的話")
	card := ReplyCard{ID: "rc-m", FromMember: "mira", Kind: "decision", Summary: "要不要", SelectMode: "single", Status: replyCardStatusWaiting, CreatedTS: nowSecs()}
	if err := st.dal.PutReplyCard(card); err != nil {
		t.Fatal(err)
	}
	path := "/api/mcp-connections/" + st.connections(t)[0].ID
	set := func(body string) {
		t.Helper()
		if status, out := st.owner(t, "PATCH", path, body); status != 200 {
			t.Fatalf("PATCH %s answered %d %v", body, status, out)
		}
	}
	send := map[string]any{"member": "Mira", "message": "hi", "wait": false}
	read := map[string]any{"member": "Mira"}

	set(`{"can_send":false}`)
	if _, said, isError := st.call(t, access, "send_message", send); !isError || !strings.Contains(said, "has not let this connection send messages") || len(st.messages(t, "mira")) != 0 {
		t.Errorf("sending off: %v %q", isError, said)
	}
	set(`{"can_send":true,"can_read_messages":false}`)
	if _, said, isError := st.call(t, access, "send_message", send); isError || !strings.Contains(said, "has not let this connection read") {
		t.Errorf("sending on, reading off: %v %q", isError, said)
	}
	if _, said, _ := st.call(t, access, "read_replies", read); strings.Contains(said, "給 Owner 的話") || !strings.Contains(said, "要不要") {
		t.Errorf("cards only: %q", said)
	}
	set(`{"can_read_messages":true,"can_read_cards":false}`)
	if _, said, _ := st.call(t, access, "read_replies", read); !strings.Contains(said, "給 Owner 的話") || strings.Contains(said, "要不要") {
		t.Errorf("messages only: %q", said)
	}
	set(`{"can_read_messages":false}`)
	if _, said, isError := st.call(t, access, "read_replies", read); !isError || strings.Contains(said, "給 Owner 的話") || strings.Contains(said, "要不要") {
		t.Errorf("reading off: %v %q", isError, said)
	}
	set(`{"member_ids":["m-kip"]}`)
	if _, said, isError := st.call(t, access, "send_message", send); !isError || !strings.Contains(said, "It can talk to: Kip 產品.") {
		t.Errorf("another member: %v %q", isError, said)
	}
	if status, _ := st.owner(t, "PATCH", path, `{"member_ids":["m-none"]}`); status != 422 {
		t.Errorf("an unknown member answered %d, want 422", status)
	}
	if status, _ := st.owner(t, "PATCH", "/api/mcp-connections/mc-none", `{}`); status != 404 {
		t.Errorf("no such connection answered %d, want 404", status)
	}
}

// What the member adds before the owner's next words must not be lost.
func TestMcpLateAnswer(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	first := st.says(t, "mira", wireOwnerID, "我查一下")
	st.says(t, "mira", wireOwnerID, "查到了：三點")
	st.online(t, "mira")
	go func() {
		for range 200 {
			if len(st.messages(t, "mira")) == 1 {
				_ = st.dal.inTx(func(tx *writeTx) error {
					return putChatOn(tx, ChatMessage{ID: "c-late", Sender: "mira", Recipient: wireOwnerID, Body: "好的", TS: nowSecs()})
				})
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
	}()
	_, said, _ := st.call(t, access, "send_message", map[string]any{"member": "Mira", "message": "那就三點", "after": first})
	if !strings.Contains(said, "查到了：三點") || !strings.Contains(said, "好的") || strings.Contains(said, "我查一下") {
		t.Errorf("send_message with after = %q", said)
	}
}

func TestMcpDisconnect(t *testing.T) {
	st := newMcpStack(t)
	claude, claudeRefresh := st.connect(t, "Claude")
	other, _ := st.connect(t, "ChatGPT")
	list := st.connections(t)
	if len(list) != 2 || list[0].ClientName != "Claude" || !list[0].CanSend || !list[0].CanReadCards || !reflect.DeepEqual(list[0].Members, []mcpMemberDTO{{ID: "mira", Name: "Mira"}}) {
		t.Fatalf("connections = %+v", list)
	}
	path := "/api/mcp-connections/" + list[0].ID
	if status, _ := st.owner(t, "DELETE", path, ""); status != 200 || len(st.connections(t)) != 1 {
		t.Fatalf("disconnect answered %d", status)
	}
	if got := st.send(t, claude); got != 401 {
		t.Errorf("the disconnected tool's message answered %d, want 401", got)
	}
	if status, out := st.token(t, claudeRefresh); status != 400 || out["error"] != "invalid_grant" {
		t.Errorf("the disconnected tool's refresh answered %d %v", status, out)
	}
	if got := st.send(t, other); got != 200 {
		t.Errorf("the other tool's message answered %d", got)
	}
	if status, _ := st.owner(t, "DELETE", path, ""); status != 404 {
		t.Errorf("disconnecting twice answered %d, want 404", status)
	}

	conn, err := st.dal.GetMcpConnection(st.connections(t)[0].ID)
	mira, err2 := st.dal.GetMember("mira")
	if err != nil || err2 != nil {
		t.Fatal(err, err2)
	}
	before := len(st.messages(t, "mira"))
	st.owner(t, "DELETE", "/api/mcp-connections/"+conn.ID, "")
	if sent, err := st.api.deliverMcp(conn, mira, "late"); sent != nil || err != nil || len(st.messages(t, "mira")) != before {
		t.Errorf("cut off after the token was checked: %+v %v", sent, err)
	}
}

func TestMcpMemberLeaves(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connectTo(t, "Claude", []string{"mira", "m-kip"}, mcpAll)
	if _, err := st.dal.wdb.Exec(`UPDATE member SET roster_status = 'removed' WHERE id = 'm-kip'`); err != nil {
		t.Fatal(err)
	}
	if _, said, isError := st.call(t, access, "send_message", map[string]any{"member": "m-kip", "message": "hi"}); !isError || !strings.Contains(said, "It can talk to: Mira.") {
		t.Errorf("a member who left: %v %q", isError, said)
	}
}

func TestMcpOauthDiscovery(t *testing.T) {
	st := newMcpStack(t)
	base := st.srv.URL
	for path, want := range map[string]string{
		"/.well-known/oauth-protected-resource/mcp": `{"authorization_servers":["BASE/oauth"],"bearer_methods_supported":["header"],` +
			`"resource":"BASE/mcp","resource_name":"OffiCraft"}`,
		"/.well-known/oauth-authorization-server/oauth": `{"authorization_endpoint":"BASE/oauth/authorize","code_challenge_methods_supported":["S256"],` +
			`"grant_types_supported":["authorization_code","refresh_token"],"issuer":"BASE/oauth","registration_endpoint":"BASE/oauth/register",` +
			`"response_types_supported":["code"],"token_endpoint":"BASE/oauth/token","token_endpoint_auth_methods_supported":["none"]}`,
	} {
		status, out, _ := st.do(t, "GET", path, "", "", "")
		got, _ := json.Marshal(out)
		if want = strings.ReplaceAll(want, "BASE", base); status != 200 || string(got) != want {
			t.Errorf("%s: %d %s\nwant %s", path, status, got, want)
		}
	}
	for _, path := range []string{
		"/.well-known/openid-configuration", "/.well-known/oauth-authorization-server",
	} {
		if status, _, _ := st.do(t, "GET", path, "", "", ""); status != 404 {
			t.Errorf("%s answered %d, want 404", path, status)
		}
	}
}

func TestMcpRegister(t *testing.T) {
	st := newMcpStack(t)
	for name, c := range map[string]struct{ body, want string }{
		"plain http":     {`{"redirect_uris":["http://evil.example/cb"]}`, "invalid_redirect_uri"},
		"a script":       {`{"redirect_uris":["javascript:alert(1)"]}`, "invalid_redirect_uri"},
		"a fragment":     {`{"redirect_uris":["https://a.example/#x"]}`, "invalid_redirect_uri"},
		"a user name":    {`{"redirect_uris":["https://claude.ai@evil.example/"]}`, "invalid_redirect_uri"},
		"no redirect":    {`{"client_name":"x"}`, "invalid_client_metadata"},
		"too many bytes": {`{"redirect_uris":["https://a.example/` + strings.Repeat("a", 4096) + `"]}`, "invalid_client_metadata"},
	} {
		if status, out, _ := st.do(t, "POST", "/oauth/register", "application/json", c.body, ""); status != 400 || out["error"] != c.want {
			t.Errorf("%s: %d %v, want 400 %s", name, status, out, c.want)
		}
	}
	_, out, _ := st.do(t, "POST", "/oauth/register", "application/json",
		`{"client_name":"`+strings.Repeat("名", 61)+`","redirect_uris":["http://127.0.0.1:1/cb"]}`, "")
	if out["client_name"] != strings.Repeat("名", 60) {
		t.Errorf("a long name was kept as %v", out["client_name"])
	}
}

func TestMcpConsent(t *testing.T) {
	st := newMcpStack(t)
	owner := st.ownerToken(t)
	client := st.register(t, "Claude")
	good := st.query(client, mcpCallback)

	t.Run("reading it says who is asking and answers nothing", func(t *testing.T) {
		status, out := st.consent(t, good, "", owner)
		want := map[string]any{"client_name": "Claude", "members": []any{map[string]any{"id": "m-kip", "name": "Kip 產品"}, map[string]any{"id": "mira", "name": "Mira"}}, "redirect_host": "claude.ai", "redirect_url": ""}
		if status != 200 || !reflect.DeepEqual(out, want) {
			t.Errorf("%d %v, want %v", status, out, want)
		}
	})

	t.Run("deny sends the refusal back to the tool", func(t *testing.T) {
		status, out := st.consent(t, good, "deny", owner)
		if want := mcpCallback + "?error=access_denied&state=s1"; status != 200 || out["redirect_url"] != want {
			t.Errorf("%d %v, want %s", status, out, want)
		}
	})

	t.Run("a tool on the owner's computer may come back on another port", func(t *testing.T) {
		_, reg, _ := st.do(t, "POST", "/oauth/register", "application/json", `{"redirect_uris":["http://127.0.0.1:1/cb"]}`, "")
		id := reg["client_id"].(string)
		if status, out := st.consent(t, st.query(id, "http://127.0.0.1:5000/cb"), "", owner); status != 200 || out["redirect_host"] != "127.0.0.1:5000" {
			t.Errorf("another port: %d %v", status, out)
		}
		if status, _ := st.consent(t, st.query(id, "http://127.0.0.1:5000/other"), "", owner); status != 400 {
			t.Errorf("another path answered %d, want 400", status)
		}
	})

	t.Run("refusals", func(t *testing.T) {
		agent, err := mintJWT("mira", "agent", 3600, st.api.keys.signingSecret(), time.Now().Unix(), "")
		if err != nil {
			t.Fatal(err)
		}
		_, sig, _ := strings.Cut(client, ".")
		forged := base64.RawURLEncoding.EncodeToString([]byte(`{"n":"Other","r":["`+mcpCallback+`"]}`)) + "." + sig
		for name, c := range map[string]struct {
			query, decision, token string
			want                   int
		}{
			"not signed in":           {good, "allow", "", 401},
			"a member, not the owner": {good, "allow", agent, 403},
			"another answer":          {good, "maybe", owner, 422},
			"another redirect":        {st.query(client, "https://evil.example/cb"), "allow", owner, 400},
			"a forged client":         {st.query(forged, mcpCallback), "allow", owner, 400},
			"no PKCE":                 {strings.Replace(good, "S256", "plain", 1), "allow", owner, 400},
			"another resource":        {strings.Replace(good, "%2Fmcp", "%2Fother", 1), "allow", owner, 400},
		} {
			if status, out := st.consent(t, c.query, c.decision, c.token); status != c.want || out["redirect_url"] != nil {
				t.Errorf("%s: %d %v, want %d", name, status, out, c.want)
			}
		}
		for name, members := range map[string][]string{"nobody chosen": {}, "an unknown member": {"mira", "m-none"}} {
			if status, out := st.choose(t, good, "allow", owner, members, mcpAll); status != 422 {
				t.Errorf("%s: %d %v, want 422", name, status, out)
			}
		}
	})
}

func TestMcpToken(t *testing.T) {
	refreshWith := func(first url.Values, token any) url.Values {
		return url.Values{"grant_type": {"refresh_token"}, "client_id": first["client_id"], "refresh_token": {token.(string)}}
	}
	t.Run("a code works once, and only for the tool that asked", func(t *testing.T) {
		st := newMcpStack(t)
		client := st.register(t, "Claude")
		for field, wrong := range map[string]string{"code_verifier": "wrong", "client_id": "x", "redirect_uri": "https://claude.ai/", "code": "x"} {
			form := st.allow(t, client)
			form.Set(field, wrong)
			if status, out := st.token(t, form); status != 400 || out["error"] != "invalid_grant" {
				t.Errorf("wrong %s: %d %v", field, status, out)
			}
		}
		form := st.allow(t, client)
		if status, out := st.token(t, form); status != 200 {
			t.Fatalf("token answered %d %v", status, out)
		}
		if status, out := st.token(t, form); status != 400 || out["error"] != "invalid_grant" {
			t.Errorf("a spent code: %d %v", status, out)
		}
		if status, out := st.token(t, url.Values{"grant_type": {"password"}}); status != 400 || out["error"] != "unsupported_grant_type" {
			t.Errorf("another grant type: %d %v", status, out)
		}
	})

	t.Run("a code expires after five minutes", func(t *testing.T) {
		st := newMcpCodeStore()
		now := time.Unix(1700000000, 0)
		fresh, stale := st.put(mcpCode{clientID: "a"}, now), st.put(mcpCode{clientID: "b"}, now)
		if c, ok := st.take(fresh, now.Add(5*time.Minute-time.Second)); !ok || c.clientID != "a" {
			t.Errorf("before five minutes: %+v %v", c, ok)
		}
		if _, ok := st.take(stale, now.Add(5*time.Minute)); ok {
			t.Errorf("the code still worked after five minutes")
		}
	})

	t.Run("a refresh token is replaced on use, and the old one works for one more minute", func(t *testing.T) {
		st := newMcpStack(t)
		_, first := st.connect(t, "Claude")
		status, out := st.token(t, first)
		if status != 200 || st.send(t, out["access_token"].(string)) != 200 {
			t.Fatalf("refresh answered %d %v", status, out)
		}
		// Two refreshes sent at once: the tool may keep either answer.
		status, repeat := st.token(t, first)
		if status != 200 || repeat["refresh_token"] != out["refresh_token"] {
			t.Errorf("a repeat within a minute: %d, the same refresh token %v", status, repeat["refresh_token"] == out["refresh_token"])
		}
		if _, err := st.dal.wdb.Exec(`UPDATE ai_tool_connection SET rotated_ts = rotated_ts - 61`); err != nil {
			t.Fatal(err)
		}
		if status, out := st.token(t, first); status != 400 || out["error"] != "invalid_grant" {
			t.Errorf("a repeat after a minute: %d %v", status, out)
		}
		if status, again := st.token(t, refreshWith(first, out["refresh_token"])); status != 200 || again["refresh_token"] == out["refresh_token"] {
			t.Errorf("the next refresh: %d, a new refresh token %v", status, again["refresh_token"] != out["refresh_token"])
		}
	})

	t.Run("repeating the old refresh token does not restart its minute", func(t *testing.T) {
		st := newMcpStack(t)
		_, first := st.connect(t, "Claude")
		for i, want := range []int{200, 200, 400} {
			if status, out := st.token(t, first); status != want {
				t.Errorf("use %d of the old token, %d seconds after the first: %d %v, want %d", i+1, i*40, status, out, want)
			}
			if _, err := st.dal.wdb.Exec(`UPDATE ai_tool_connection SET rotated_ts = rotated_ts - 40`); err != nil {
				t.Fatal(err)
			}
		}
	})

	t.Run("a refresh that is written late does not undo a newer one", func(t *testing.T) {
		st := newMcpStack(t)
		_, r0 := st.connect(t, "Claude")
		_, r1 := st.token(t, r0)
		status, r2 := st.token(t, refreshWith(r0, r1["refresh_token"]))
		if status != 200 {
			t.Fatalf("second refresh answered %d %v", status, r2)
		}
		id := st.connections(t)[0].ID
		if err := st.dal.RotateMcpRefresh(id, mcpHash(r0.Get("refresh_token")), mcpHash(r1["refresh_token"].(string)), nowSecs()); err != nil {
			t.Fatal(err)
		}
		if status, out := st.token(t, refreshWith(r0, r2["refresh_token"])); status != 200 {
			t.Errorf("the newest refresh token answered %d %v", status, out)
		}
	})
}

func TestMcpUnderChannelEnforce(t *testing.T) {
	js := newJoinedStation(t)
	owner := js.signInThroughChannel(t)
	st := mcpStack{js.enforceStack}
	viaChannel := func(method, path, body string) (int, map[string]any) {
		t.Helper()
		code, raw := channelCall(t, js.browser, method, path, owner, body)
		var out map[string]any
		if err := json.Unmarshal([]byte(raw), &out); err != nil {
			t.Fatalf("%s %s: %d %s", method, path, code, raw)
		}
		return code, out
	}
	// Registered before the switch: a tool keeps its client_id and never
	// registers again by itself.
	client := st.register(t, "Claude")
	owner = js.turnOnThroughChannel(t, owner)
	if code, _ := js.call(t, "GET", "/.well-known/oauth-protected-resource/mcp", ""); code != 200 {
		t.Errorf("direct discovery answered %d", code)
	}
	st.register(t, "registered directly")
	query := st.query(client, mcpCallback)
	if status, out := st.consent(t, query, "allow", owner); status != 403 || out["error"].(map[string]any)["code"] != "channel_required" {
		t.Errorf("a direct Allow: %d %v, want 403 channel_required", status, out)
	}
	body, _ := json.Marshal(map[string]any{"member_ids": []string{"mira"}, "can_send": true, "query": query, "decision": "allow"})
	code, out := viaChannel("POST", "/api/mcp-consents", string(body))
	if code != 200 {
		t.Fatalf("Allow through the channel: %d %v", code, out)
	}
	back, _ := url.Parse(out["redirect_url"].(string))
	status, tokens := st.token(t, url.Values{"grant_type": {"authorization_code"}, "code": {back.Query().Get("code")},
		"client_id": {client}, "redirect_uri": {mcpCallback}, "code_verifier": {mcpVerifier}})
	if status != 200 {
		t.Fatalf("direct token exchange: %d %v", status, tokens)
	}
	if got := st.send(t, tokens["access_token"].(string)); got != 200 {
		t.Errorf("direct message answered %d", got)
	}
}

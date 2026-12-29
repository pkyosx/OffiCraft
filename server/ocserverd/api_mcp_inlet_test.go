package main

import (
	"cmp"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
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
	st.addMember(t, "m-kip", "Kip 產品", KindStaff)
}

func (st mcpStack) addMember(t *testing.T, id, name, kind string) {
	t.Helper()
	m, err := st.dal.GetMember("mira")
	if err != nil || m == nil {
		t.Fatalf("mira: %v %v", m, err)
	}
	m.ID, m.Name, m.Kind = id, name, kind
	if err := st.dal.CreateMember(*m); err != nil {
		t.Fatal(err)
	}
}

func (st mcpStack) removeMember(t *testing.T, id string) {
	t.Helper()
	if _, err := st.dal.wdb.Exec(`UPDATE member SET roster_status = 'removed' WHERE id = ?`, id); err != nil {
		t.Fatal(err)
	}
}

// set changes the only connection as the Settings page does.
func (st mcpStack) set(t *testing.T, body string) mcpConnectionDTO {
	t.Helper()
	if status, out := st.owner(t, "PATCH", "/api/mcp-connections/"+st.connections(t)[0].ID, body); status != 200 {
		t.Fatalf("PATCH %s answered %d %v", body, status, out)
	}
	return st.connections(t)[0]
}

func (st mcpStack) card(t *testing.T, c ReplyCard) ReplyCard {
	t.Helper()
	if c.Kind == "" {
		c.Kind = "decision"
	}
	if c.SelectMode == "" {
		c.SelectMode = "single"
	}
	if c.Status == "" {
		c.Status = replyCardStatusWaiting
	}
	if c.CreatedTS == 0 {
		c.CreatedTS = nowSecs()
	}
	if err := st.dal.PutReplyCard(c); err != nil {
		t.Fatal(err)
	}
	return st.storedCard(t, c.ID)
}

func (st mcpStack) storedCard(t *testing.T, id string) ReplyCard {
	t.Helper()
	c, err := st.dal.GetReplyCard(id)
	if err != nil || c == nil {
		t.Fatalf("card %s: %v %v", id, c, err)
	}
	return *c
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
		WHERE sender = 'owner' AND recipient = ? ORDER BY ts, id`, []any{to}, false)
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
	quoted, _ := json.Marshal(name)
	status, out, _ := st.do(t, "POST", "/oauth/register", "application/json",
		`{"client_name":`+string(quoted)+`,"redirect_uris":["`+mcpCallback+`"],"scope":"ignored"}`, "")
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
	in := map[string]any{"query": query}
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
	status, out := st.consent(t, st.query(clientID, mcpCallback), "allow", st.ownerToken(t))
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
	client := st.register(t, name)
	status, out := st.token(t, st.allow(t, client))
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
	if status != 200 || isError || !strings.HasPrefix(said, "Connected to Mira (online).\n") || !strings.Contains(said, "] Mira: 明天早上十點有會\n") ||
		strings.Contains(said, "只給 Kip 的話") || strings.Contains(said, "Kip 說的話") {
		t.Fatalf("connect_member: %d %v %q", status, isError, said)
	}

	go func() {
		for range 200 {
			if got, _ := st.dal.queryChats(`SELECT id, sender, recipient, body, ts, meta, deleted_ts FROM chat_message
				WHERE sender = 'owner'`, nil, false); len(got) == 1 {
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
	if len(got) != 1 || got[0].Sender != "owner" || got[0].Body != "幫我改到下午" || !reflect.DeepEqual(got[0].Meta, map[string]any{"via_mcp": "Claude"}) {
		t.Fatalf("stored %+v", got)
	}

	// The other direction is part of the conversation.
	_, said, _ = st.call(t, access, "connect_member", map[string]any{"member": "Mira"})
	if !strings.Contains(said, "] The user: 幫我改到下午\n") || !strings.Contains(said, "] Mira: 改到下午三點了\n") ||
		strings.Index(said, "幫我改到下午") > strings.Index(said, "改到下午三點了") {
		t.Errorf("both directions: %q", said)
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
	names := func() string {
		t.Helper()
		_, said, isError := st.call(t, access, "connect_member", map[string]any{"member": "nobody"})
		if _, rest, found := strings.Cut(said, "It reaches: "); isError && found {
			list, _, _ := strings.Cut(rest, ". The user can")
			return list
		}
		t.Fatalf("a name nobody has: %v %q", isError, said)
		return ""
	}
	if got := names(); got != "Kip 產品, Mira" {
		t.Errorf("after Allow it reaches %q", got)
	}

	st.addMember(t, "m-new", "Nia", KindStaff)
	st.addMember(t, "ow-new", "Otto", KindOutsource)
	st.addMember(t, "wd-new", "Warden", KindWarden)
	if got := names(); got != "Kip 產品, Mira, Nia, Otto" {
		t.Errorf("with members added after Allow it reaches %q", got)
	}
	if _, said, isError := st.call(t, access, "send_message", map[string]any{"member": "Otto", "message": "hi", "wait": false}); isError || len(st.messages(t, "ow-new")) != 1 {
		t.Errorf("to an outsource member: %v %q", isError, said)
	}
	st.removeMember(t, "ow-new")
	if got := names(); got != "Kip 產品, Mira, Nia" {
		t.Errorf("with Otto gone it reaches %q", got)
	}
	if _, _, isError := st.call(t, access, "send_message", map[string]any{"member": "ow-new", "message": "hi"}); !isError || len(st.messages(t, "ow-new")) != 1 {
		t.Errorf("a member who left was still reached")
	}

	st.addMember(t, "ow-two", "Pia", KindOutsource)
	st.set(t, `{"all_members":false,"member_ids":["m-kip"]}`)
	if got := names(); got != "Kip 產品" {
		t.Errorf("one picked it reaches %q", got)
	}
	if c := st.set(t, `{"all_outsource":true}`); !c.AllOutsource || c.AllMembers || names() != "Kip 產品, Pia" {
		t.Errorf("with outsource members on it reaches %q: %+v", names(), c)
	}
	st.addMember(t, "ow-three", "Quin", KindOutsource)
	if got := names(); got != "Kip 產品, Pia, Quin" {
		t.Errorf("with an outsource member added later it reaches %q", got)
	}
	if _, said, isError := st.call(t, access, "send_message", map[string]any{"member": "Quin", "message": "hi", "wait": false}); isError || len(st.messages(t, "ow-three")) != 1 {
		t.Errorf("to an outsource member added later: %v %q", isError, said)
	}
	st.removeMember(t, "ow-three")
	if _, said, isError := st.call(t, access, "connect_member", map[string]any{"member": "Kip"}); isError || !strings.HasPrefix(said, "Connected to Kip 產品") {
		t.Errorf("a part of the name: %v %q", isError, said)
	}
	for tool, args := range map[string]map[string]any{"connect_member": {"member": "Mira"}, "read_replies": {"member": "Mira"},
		"list_tasks": {"member": "Mira"}, "send_message": {"member": "Mira", "message": "hi"}} {
		if _, said, isError := st.call(t, access, tool, args); !isError || !strings.Contains(said, "It reaches: Kip 產品, Pia.") {
			t.Errorf("%s to a member not picked: %v %q", tool, isError, said)
		}
	}
	if got := st.messages(t, "mira"); len(got) != 0 {
		t.Errorf("Mira got %+v", got)
	}
	picked := []mcpMemberDTO{{ID: "m-kip", Name: "Kip 產品"}}

	// Turning "all" on and off again keeps the picks.
	if c := st.set(t, `{"all_members":true}`); !c.AllOutsource || !reflect.DeepEqual(c.Members, picked) || names() != "Kip 產品, Mira, Nia, Pia" {
		t.Errorf("all, with outsource members on underneath: %+v", c)
	}
	if st.set(t, `{"all_members":false}`); names() != "Kip 產品, Pia" {
		t.Errorf("back to the picks and the outsource members it reaches %q", names())
	}
	if c := st.set(t, `{"all_outsource":false}`); !reflect.DeepEqual(c.Members, picked) || names() != "Kip 產品" {
		t.Errorf("with outsource members off it reaches %q: %+v", names(), c)
	}
	if c := st.set(t, `{"all_members":true}`); !c.AllMembers || !reflect.DeepEqual(c.Members, picked) || names() != "Kip 產品, Mira, Nia, Pia" {
		t.Errorf("all again: %+v", c)
	}
	if st.set(t, `{"all_members":false}`); names() != "Kip 產品" {
		t.Errorf("back to the picks it reaches %q", names())
	}
	st.set(t, `{"member_ids":["m-kip","m-new"]}`)
	st.removeMember(t, "m-new")
	if c := st.connections(t)[0]; !reflect.DeepEqual(c.Members, picked) || names() != "Kip 產品" {
		t.Errorf("a picked member who left: %+v", c)
	}
	if st.set(t, `{"member_ids":[]}`); names() != "(none)" {
		t.Errorf("nobody picked, yet it reaches %q", names())
	}

	for _, id := range []string{"m-none", "wd-new", "ow-new", "ow-two"} {
		if status, _ := st.owner(t, "PATCH", "/api/mcp-connections/"+st.connections(t)[0].ID, `{"member_ids":["`+id+`"]}`); status != 422 {
			t.Errorf("picking %s answered %d, want 422", id, status)
		}
	}
	if status, _ := st.owner(t, "PATCH", "/api/mcp-connections/mc-none", `{}`); status != 404 {
		t.Errorf("no such connection answered %d, want 404", status)
	}
}

func TestMcpRename(t *testing.T) {
	st := newMcpStack(t)
	st.online(t, "mira")
	first, _ := st.connect(t, "Claude")
	second, _ := st.connect(t, "Claude")
	id := st.connections(t)[0].ID
	names := func() []string {
		out := []string{}
		for _, c := range st.connections(t) {
			out = append(out, c.ClientName)
		}
		return out
	}
	rename := func(name string) (int, map[string]any) {
		body, _ := json.Marshal(map[string]string{"client_name": name})
		return st.owner(t, "PATCH", "/api/mcp-connections/"+id, string(body))
	}
	sentAs := func() []any {
		out := []any{}
		for _, m := range st.messages(t, "mira") {
			out = append(out, m.Meta["via_mcp"])
		}
		return out
	}

	st.send(t, first)
	if status, out := rename("  Seth 的 Claude "); status != 200 || out["client_name"] != "Seth 的 Claude" || out["can_read"] != true || out["all_members"] != true {
		t.Fatalf("rename answered %d %v", status, out)
	}
	if got := names(); !reflect.DeepEqual(got, []string{"Seth 的 Claude", "Claude"}) {
		t.Errorf("names %v", got)
	}
	st.send(t, first)
	st.send(t, second)
	if got := sentAs(); !reflect.DeepEqual(got, []any{"Claude", "Seth 的 Claude", "Claude"}) {
		t.Errorf("messages were sent as %v", got)
	}

	st.card(t, ReplyCard{ID: "rc-1", FromMember: "mira", Summary: "Q", Options: []ReplyCardOption{{Text: "A"}}})
	if _, said, isError := st.call(t, first, "answer_reply_card", map[string]any{"card_id": "rc-1", "version": mcpCardVersion(st.storedCard(t, "rc-1")), "options": []int{1}}); isError {
		t.Fatalf("answer: %q", said)
	}
	if got := st.storedCard(t, "rc-1").AnsweredVia; got != "Seth 的 Claude" {
		t.Errorf("answered via %q", got)
	}

	if status, _ := rename("Claude"); status != 200 || !reflect.DeepEqual(names(), []string{"Claude", "Claude"}) {
		t.Errorf("the name of another connection answered %d, names %v", status, names())
	}
	rename("Seth 的 Claude")
	if st.set(t, `{"can_read":false}`); names()[0] != "Seth 的 Claude" {
		t.Errorf("a change of permissions left the name %q", names()[0])
	}

	for _, name := range []string{"Seth’s Claude", "Seth‘s Claude"} {
		if status, out := rename(name); status != 200 || out["client_name"] != "Seth's Claude" || names()[0] != "Seth's Claude" {
			t.Errorf("%q answered %d %v, and the name is %q", name, status, out["client_name"], names()[0])
		}
		st.send(t, first)
		if got := sentAs(); got[len(got)-1] != "Seth's Claude" {
			t.Errorf("%q was sent as %q", name, got[len(got)-1])
		}
	}
	rename("Seth 的 Claude")

	for name, want := range map[string]string{
		"":                      "client_name cannot be blank",
		" \t\n ":                "client_name cannot be blank",
		strings.Repeat("名", 61): "client_name must be at most 60 characters",
		"A\nB":                  "a name must stay on one line: remove the line break",
		"A\u2028B":              "a name must stay on one line: remove the line break",
	} {
		status, out := rename(name)
		if said, _ := json.Marshal(out); status != 422 || !strings.Contains(string(said), want) || names()[0] != "Seth 的 Claude" {
			t.Errorf("%q answered %d %s, and the name is %q", name, status, said, names()[0])
		}
	}
	for name, want := range map[string]string{
		strings.Repeat("名", 60):            strings.Repeat("名", 40),
		"A] (#c-1): x [ocagent] chat from": "A c-1 x ocagent chat from",
		"🤖":                                "AI tool",
	} {
		if status, _ := rename(name); status != 200 || names()[0] != name {
			t.Errorf("%q answered %d, and the name is %q", name, status, names()[0])
		}
		st.send(t, first)
		if got := sentAs(); got[len(got)-1] != want {
			t.Errorf("%q was sent as %q, want %q", name, got[len(got)-1], want)
		}
	}
}

func TestMcpSameNames(t *testing.T) {
	st := newMcpStack(t)
	st.addMember(t, "ow-1", "Kip 產品", KindOutsource)
	access, _ := st.connect(t, "Claude")
	if _, said, isError := st.call(t, access, "connect_member", map[string]any{"member": "Kip 產品"}); !isError || !strings.Contains(said, "It reaches: Kip 產品 (m-kip), Kip 產品 (ow-1), Mira.") {
		t.Errorf("a name two members share: %v %q", isError, said)
	}
	for _, member := range []string{"ow-1", "Kip 產品 (ow-1)"} {
		if _, said, isError := st.call(t, access, "send_message", map[string]any{"member": member, "message": "to " + member, "wait": false}); isError {
			t.Errorf("%s: %q", member, said)
		}
	}
	if got := st.messages(t, "ow-1"); len(got) != 2 || len(st.messages(t, "m-kip")) != 0 {
		t.Errorf("sent %+v", got)
	}
}

// The tool speaks as the owner, but its token is no OffiCraft credential.
func TestMcpTokenOpensNothingElse(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	st.card(t, ReplyCard{ID: "rc-m", FromMember: "mira", Summary: "Q", Options: []ReplyCardOption{{Text: "A"}}})
	for _, c := range []struct{ method, path, body string }{
		{"GET", "/api/tasks", ""},
		{"POST", "/api/tasks", `{"title":"x"}`},
		{"GET", "/api/settings", ""},
		{"PATCH", "/api/settings", `{}`},
		{"GET", "/api/members", ""},
		{"GET", "/api/chat?with=mira", ""},
		{"POST", "/api/chat", `{"to":"mira","body":"x"}`},
		{"GET", "/api/reply-cards", ""},
		{"GET", "/api/reply-cards/rc-m", ""},
		{"POST", "/api/reply-cards/rc-m/answer", `{"text":"x"}`},
		{"PUT", "/api/reply-cards/rc-m/answer", `{"text":"x"}`},
		{"GET", "/api/mcp-connections", ""},
		{"POST", "/api/mcp", mcpPing},
	} {
		if status, out, _ := st.do(t, c.method, c.path, "application/json", c.body, access); status != 401 {
			t.Errorf("%s %s answered %d %v, want 401", c.method, c.path, status, out)
		}
	}
	if status, _ := st.rpc(t, "nonsense", mcpPing); status != 401 {
		t.Errorf("a made-up token at /mcp answered %d", status)
	}
	if status, _ := st.rpc(t, access, mcpPing); status != 200 {
		t.Errorf("its own token at /mcp answered %d", status)
	}
	if status, out := st.rpc(t, access, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"create_task","arguments":{}}}`); status != 200 || out["error"].(map[string]any)["code"] != -32602.0 {
		t.Errorf("a tool that is not offered: %d %v", status, out)
	}
}

func TestMcpToolList(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	_, out := st.rpc(t, access, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)
	got := map[string]any{}
	for _, raw := range out["result"].(map[string]any)["tools"].([]any) {
		tool := raw.(map[string]any)
		hints := tool["annotations"].(map[string]any)
		got[tool["name"].(string)] = []any{tool["inputSchema"].(map[string]any)["required"], hints["readOnlyHint"], hints["destructiveHint"]}
	}
	want := map[string]any{
		"connect_member":    []any{[]any{"member"}, true, false},
		"read_replies":      []any{[]any{"member"}, true, false},
		"list_tasks":        []any{[]any{"member"}, true, false},
		"show_file":         []any{[]any{"member", "file"}, true, false},
		"send_message":      []any{[]any{"member", "message"}, false, false},
		"list_reply_cards":  []any{[]any{}, true, false},
		"answer_reply_card": []any{[]any{"card_id", "version"}, false, false},
		"change_answer":     []any{[]any{"card_id", "version"}, false, true},
		"set_card_aside":    []any{[]any{"card_id"}, false, false},
		"expire_reply_card": []any{[]any{"card_id", "version"}, false, true},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("tools = %v, want %v", got, want)
	}
}

const mcpPing = `{"jsonrpc":"2.0","id":1,"method":"ping"}`

func TestMcpWaitingCards(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	first := st.card(t, ReplyCard{ID: "rc-m", FromMember: "mira", Summary: "問題 rc-m", Body: "內容 rc-m", Options: []ReplyCardOption{{Text: "甲"}, {Text: "乙", AIPick: true}}})
	st.card(t, ReplyCard{ID: "rc-k", FromMember: "m-kip", Summary: "問題 rc-k"})
	st.card(t, ReplyCard{ID: "rc-s", FromMember: "mira", Kind: "secret", Summary: "金鑰"})
	_, said, _ := st.call(t, access, "read_replies", map[string]any{"member": "Mira"})
	if !strings.Contains(said, "- card_id rc-m, version "+mcpCardVersion(first)+", from Mira: 問題 rc-m\n    內容 rc-m\n  Options:\n  1. 甲\n  2. 乙 (recommended)\n  The user can answer it here, with answer_reply_card: one option, text, or both.\n") ||
		!strings.Contains(said, "金鑰\n  This kind of card can only be answered in OffiCraft: the user does it there.\n") || strings.Contains(said, "rc-k") {
		t.Errorf("read_replies = %q", said)
	}

	// In a conversation only a new card is news.
	seen := st.says(t, "mira", wireOwnerID, "先前的話")
	st.card(t, ReplyCard{ID: "rc-new", FromMember: "mira", Summary: "問題 rc-new", CreatedTS: nowSecs() + 1})
	st.says(t, "mira", wireOwnerID, "接著的話")
	_, said, _ = st.call(t, access, "read_replies", map[string]any{"member": "Mira", "after": seen})
	if !strings.Contains(said, "接著的話") || !strings.Contains(said, "問題 rc-new") || strings.Contains(said, "問題 rc-m") {
		t.Errorf("read_replies with after = %q", said)
	}
}

// A card opened while the tool waits ends the wait, and the reply carries it whole.
func TestMcpCardDuringConversation(t *testing.T) {
	for name, c := range map[string]struct{ setting, kind, options, want string }{
		"answerable": {`{}`, "decision", `[{"text":"今天"},{"text":"明天","ai_pick":true}]`,
			"  Options:\n  1. 今天\n  2. 明天 (recommended)\n  The user can answer it here, with answer_reply_card: one option, text, or both.\n"},
		"writing off": {`{"can_write":false}`, "decision", `[{"text":"今天"},{"text":"明天"}]`,
			"  Options:\n  1. 今天\n  2. 明天\n  The user answers this card in OffiCraft: writing is off for this connection.\n"},
		"action": {`{}`, "action", `[{"text":"做好了"}]`,
			"  Options:\n  1. 做好了\n  The user can answer it here, with answer_reply_card: one option, text, or both. It asks them to do something: answer that it is done only when they say it is. Agreeing to do it is not that.\n"},
		"secret": {`{}`, "secret", `[]`,
			"  This kind of card can only be answered in OffiCraft: the user does it there.\n"},
	} {
		t.Run(name, func(t *testing.T) {
			st := newMcpStack(t)
			access, _ := st.connect(t, "Claude")
			st.online(t, "mira")
			seen := st.says(t, "mira", wireOwnerID, "我想一下")
			agent, err := mintJWT("mira", "agent", 3600, st.api.keys.signingSecret(), time.Now().Unix(), "")
			if err != nil {
				t.Fatal(err)
			}
			st.set(t, c.setting)
			tool, args := "send_message", map[string]any{"member": "Mira", "message": "哪天搬好？"}
			if name == "writing off" {
				tool, args = "read_replies", map[string]any{"member": "Mira", "after": seen}
			}
			start, openedAt := time.Now(), time.Time{}
			opened, unstored := make(chan int, 1), ""
			go func() {
				// A card that is older than the message does not answer it.
				sent, err := tool != "send_message", error(nil)
				for !sent && time.Since(start) < windowRequestDeadline {
					time.Sleep(time.Millisecond)
					err = st.dal.rdb.QueryRow(`SELECT EXISTS (SELECT 1 FROM chat_message WHERE sender = 'owner' AND recipient = 'mira')`).Scan(&sent)
				}
				if !sent {
					unstored = fmt.Sprintf("the message was not stored within %s (last read: %v)", windowRequestDeadline, err)
				}
				openedAt = time.Now()
				req, _ := http.NewRequest("POST", st.srv.URL+"/api/reply-cards", strings.NewReader(
					`{"kind":"`+c.kind+`","summary":"哪天搬？","body":"車都有空","linked_task":null,"options":`+c.options+`}`))
				req.Header.Set("Content-Type", "application/json")
				req.Header.Set("Authorization", "Bearer "+agent)
				resp, err := http.DefaultClient.Do(req)
				if err != nil {
					opened <- 0
					return
				}
				resp.Body.Close()
				opened <- resp.StatusCode
			}()
			_, said, isError := st.call(t, access, tool, args)
			answered := time.Now()
			if status := <-opened; status != 200 {
				t.Fatalf("opening the card answered %d", status)
			}
			if unstored != "" {
				t.Error(unstored)
			}
			cards, err := st.dal.ListWaitingReplyCards()
			if err != nil || len(cards) != 1 {
				t.Fatalf("cards %+v %v", cards, err)
			}
			want := "\nReply cards that wait for the user's answer. Bring them up now:\n- card_id " + cards[0].ID + ", version " +
				mcpCardVersion(cards[0]) + ", from Mira: 哪天搬？\n    車都有空\n" + c.want
			if isError || !strings.Contains(said, want) || answered.Sub(openedAt) > 5*time.Second {
				t.Errorf("%s answered %s after the card: %v %q\nwant %q", tool, answered.Sub(openedAt), isError, said, want)
			}
		})
	}
}

func TestMcpLanguage(t *testing.T) {
	st := newMcpStack(t)
	st.online(t, "mira")
	access, _ := st.connect(t, "Claude")
	for language, want := range map[string]string{
		"zh": "Speak and write in Traditional Chinese as used in Taiwan (繁體中文), never in Simplified Chinese. Call a reply card 請示卡. Keep members' names exactly as OffiCraft writes them, for example Mira, not 米尔.",
		"en": "Speak and write in English. Keep members' names exactly as OffiCraft writes them, for example Mira, not 米尔.",
	} {
		if status, out := st.owner(t, "PATCH", "/api/settings", `{"display_language":"`+language+`"}`); status != 200 {
			t.Fatalf("display_language %s answered %d %v", language, status, out)
		}
		_, out := st.rpc(t, access, `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`)
		if got := out["result"].(map[string]any)["instructions"].(string); !strings.HasPrefix(got, want+"\n\n") {
			t.Errorf("%s: instructions = %q", language, got)
		}
		_, out = st.rpc(t, access, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)
		for _, raw := range out["result"].(map[string]any)["tools"].([]any) {
			tool := raw.(map[string]any)
			writes := tool["name"] == "send_message" || tool["name"] == "answer_reply_card" || tool["name"] == "change_answer"
			if got := tool["description"].(string); strings.Contains(got, want) != writes {
				t.Errorf("%s: %v says %q", language, tool["name"], got)
			}
		}
		if got := st.send(t, access); got != 200 {
			t.Errorf("%s: sending answered %d", language, got)
		}
	}
}

// The owner changes a connection in Settings; the tool keeps its token.
func TestMcpPermissions(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	st.says(t, "mira", wireOwnerID, "給 Owner 的話")
	card := st.card(t, ReplyCard{ID: "rc-m", FromMember: "mira", Summary: "要不要", Options: []ReplyCardOption{{Text: "要"}}})
	st.task(t, Task{ID: "T-1", Title: "搬家", ExecutorID: "mira"})
	send := map[string]any{"member": "Mira", "message": "hi", "wait": false}
	read := map[string]any{"member": "Mira"}
	answer := map[string]any{"card_id": "rc-m", "version": mcpCardVersion(card), "options": []int{1}}
	leaks := func(said string) bool {
		return strings.Contains(said, "給 Owner 的話") || strings.Contains(said, "要不要") || strings.Contains(said, "搬家")
	}

	if c := st.set(t, `{"can_write":false}`); !c.CanRead || c.CanWrite || !c.AllMembers {
		t.Errorf("saved %+v", c)
	}
	for tool, args := range map[string]map[string]any{"send_message": send, "answer_reply_card": answer} {
		if _, said, isError := st.call(t, access, tool, args); !isError || !strings.Contains(said, "can turn on Write (寫入) in OffiCraft under Settings > Integrations > Connect to OffiCraft via MCP") {
			t.Errorf("%s with writing off: %v %q", tool, isError, said)
		}
	}
	if got := st.storedCard(t, "rc-m"); len(st.messages(t, "mira")) != 0 || got.Status != "waiting" {
		t.Errorf("writing off still wrote: %+v", got)
	}
	for tool, want := range map[string]string{"connect_member": "給 Owner 的話", "read_replies": "要不要", "list_tasks": "搬家"} {
		if _, said, isError := st.call(t, access, tool, read); isError || !strings.Contains(said, want) {
			t.Errorf("%s with only reading on: %v %q", tool, isError, said)
		}
	}

	st.set(t, `{"can_write":true,"can_read":false}`)
	for _, tool := range []string{"read_replies", "list_tasks"} {
		if _, said, isError := st.call(t, access, tool, read); !isError || leaks(said) || !strings.Contains(said, "can turn on Read (讀取) in OffiCraft") {
			t.Errorf("%s with reading off: %v %q", tool, isError, said)
		}
	}
	if _, said, isError := st.call(t, access, "connect_member", read); isError || leaks(said) || !strings.Contains(said, "Reading is off") {
		t.Errorf("connect_member with reading off: %v %q", isError, said)
	}
	if _, said, isError := st.call(t, access, "send_message", send); isError || leaks(said) || len(st.messages(t, "mira")) != 1 ||
		!strings.Contains(said, "The user cannot hear the reply here, only read it in OffiCraft. Reading is off") {
		t.Errorf("send_message with only writing on: %v %q", isError, said)
	}
	if _, said, isError := st.call(t, access, "answer_reply_card", answer); isError || st.storedCard(t, "rc-m").Status != "answered" {
		t.Errorf("answer_reply_card with only writing on: %v %q", isError, said)
	}
}

func (st mcpStack) task(t *testing.T, task Task, steps ...TaskStep) {
	t.Helper()
	if task.Status == "" {
		task.Status = TaskStatusInProgress
	}
	task.Priority, task.ExecutorKind = TaskPriorityMid, KindStaff
	if err := st.dal.PutTask(task); err != nil {
		t.Fatal(err)
	}
	for i, step := range steps {
		step.TaskID, step.OrderIdx = task.ID, i
		if err := st.dal.PutTaskStep(step); err != nil {
			t.Fatal(err)
		}
	}
}

func TestMcpTasks(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	st.task(t, Task{ID: "T-1", Title: "搬家", ExecutorID: "mira", Status: TaskStatusWaitingExternal, Description: "祕密說明", WaitingReason: "等房東"},
		TaskStep{ID: "ts-1", Name: "打包", Status: StepStatusDone, Note: "步驟筆記"},
		TaskStep{ID: "ts-2", Name: "找車", Status: StepStatusWaitingExternal, DoD: "完成條件", WaitingReason: "等房東"},
		TaskStep{ID: "ts-3", Name: "入住", Status: StepStatusPending})
	st.task(t, Task{ID: "T-2", Title: "做完的事", ExecutorID: "mira", Status: TaskStatusDone})
	st.task(t, Task{ID: "T-3", Title: "Kip 的事", ExecutorID: "m-kip"})
	_, said, isError := st.call(t, access, "list_tasks", map[string]any{"member": "Mira"})
	if want := "Unfinished tasks of Mira (1 of 1, most recently updated first):\n- T-1 [waiting_external] 搬家 | 1 of 3 steps done | now: 找車"; isError || said != want {
		t.Errorf("list_tasks = %v %q\nwant %q", isError, said, want)
	}
	st.addMember(t, "m-idle", "Ida", KindStaff)
	if _, said, _ := st.call(t, access, "list_tasks", map[string]any{"member": "Ida"}); said != "Ida has no unfinished task." {
		t.Errorf("nobody's tasks = %q", said)
	}
}

func TestMcpAnswer(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	abc := []ReplyCardOption{{Text: "甲"}, {Text: "乙"}, {Text: "丙"}}
	answer := func(c ReplyCard, args map[string]any) (string, bool) {
		t.Helper()
		all := map[string]any{"card_id": c.ID, "version": mcpCardVersion(c)}
		for k, v := range args {
			all[k] = v
		}
		_, said, isError := st.call(t, access, "answer_reply_card", all)
		return said, isError
	}

	t.Run("options and text are stored with the tool's name", func(t *testing.T) {
		for _, c := range []struct {
			card ReplyCard
			args map[string]any
			idxs []int
			text string
			said string
		}{
			{ReplyCard{ID: "rc-1", FromMember: "mira", Options: abc}, map[string]any{"options": []int{2}}, []int{1}, "", "Answered Mira's card for the user:\n- 乙"},
			{ReplyCard{ID: "rc-2", FromMember: "mira", Options: abc}, map[string]any{"text": " 都不要 "}, nil, "都不要", "Answered Mira's card for the user:\n- in words: 都不要"},
			{ReplyCard{ID: "rc-3", FromMember: "m-kip", Options: abc, SelectMode: "multi"}, map[string]any{"options": []int{3, 1}, "text": "先這樣"}, []int{0, 2}, "先這樣",
				"Answered Kip 產品's card for the user:\n- 甲\n- 丙\n- in words: 先這樣"},
		} {
			said, isError := answer(st.card(t, c.card), c.args)
			got := st.storedCard(t, c.card.ID)
			if isError || said != c.said+"\nIf the user wants another answer, call change_answer with version "+mcpCardVersion(got)+"." || got.Status != "answered" || got.AnsweredTS == 0 || got.AnsweredVia != "Claude" ||
				!reflect.DeepEqual(got.AnswerOptionIdxs, c.idxs) || got.AnswerText != c.text {
				t.Errorf("%s: %v %q, stored %+v", c.card.ID, isError, said, got)
			}
		}
	})

	t.Run("the source is on both answer shapes until the owner revises it", func(t *testing.T) {
		via := func() (full, light any) {
			t.Helper()
			_, card := st.owner(t, "GET", "/api/reply-cards/rc-1", "")
			_, out := st.owner(t, "GET", "/api/reply-cards?status=answered", "")
			var rows []map[string]any
			if err := json.Unmarshal(out["list"].(json.RawMessage), &rows); err != nil {
				t.Fatal(err)
			}
			for _, row := range rows {
				if row["id"] == "rc-1" {
					return card["answer"].(map[string]any)["answered_via"], row["answer"].(map[string]any)["answered_via"]
				}
			}
			t.Fatal("rc-1 is not listed")
			return nil, nil
		}
		if full, light := via(); full != "Claude" || light != "Claude" {
			t.Errorf("answered_via = %v and %v", full, light)
		}
		if status, out := st.owner(t, "PUT", "/api/reply-cards/rc-1/answer", `{"option_idxs":[0]}`); status != 200 {
			t.Fatalf("revision answered %d %v", status, out)
		}
		if full, light := via(); full != nil || light != nil || st.storedCard(t, "rc-1").AnsweredVia != "" {
			t.Errorf("after a revision in OffiCraft answered_via = %v and %v", full, light)
		}
	})

	t.Run("refused answers store nothing", func(t *testing.T) {
		st.task(t, Task{ID: "T-closed", Title: "x", ExecutorID: "mira", Status: TaskStatusDone})
		one := map[string]any{"options": []int{1}}
		for name, c := range map[string]struct {
			card ReplyCard
			args map[string]any
			want string
		}{
			"secret":            {ReplyCard{Kind: "secret"}, map[string]any{"text": "x"}, "This kind of card can only be answered in OffiCraft: the user does it there."},
			"answered":          {ReplyCard{Options: abc, Status: "answered", AnsweredTS: 5, AnswerText: "先前"}, one, "This card is already answered. Call list_reply_cards with its card_id and tell the user the answer it has; change_answer replaces it when they want another one."},
			"expired":           {ReplyCard{Options: abc, Status: "expired", ExpiredTS: 5}, one, "This card has expired. The member opens a new one if the question still matters."},
			"orphaned":          {ReplyCard{Options: abc, TaskID: "T-closed"}, one, "The task this card belongs to is closed, so the card can no longer be answered."},
			"two on a single":   {ReplyCard{Options: abc}, map[string]any{"options": []int{1, 2}}, "The answer does not fit the card: choose from its numbered options, no more than it takes, or give text."},
			"option 0":          {ReplyCard{Options: abc}, map[string]any{"options": []int{0}}, "The answer does not fit the card: choose from its numbered options, no more than it takes, or give text."},
			"option 4 of 3":     {ReplyCard{Options: abc}, map[string]any{"options": []int{4}}, "The answer does not fit the card: choose from its numbered options, no more than it takes, or give text."},
			"nothing":           {ReplyCard{Options: abc}, nil, "The answer does not fit the card: choose from its numbered options, no more than it takes, or give text."},
			"no version":        {ReplyCard{Options: abc}, map[string]any{"options": []int{1}, "version": ""}, "The card has changed since it was read, or the version is not the one listed with it. Call list_reply_cards with its card_id, read the card out to the user again, and ask again."},
			"a warden's card":   {ReplyCard{FromMember: "wd-1", Options: abc}, one, "None of the members this connection reaches has a card with this card_id."},
			"no card like that": {ReplyCard{Options: abc}, map[string]any{"options": []int{1}, "card_id": "rc-none"}, "None of the members this connection reaches has a card with this card_id."},
		} {
			c.card.ID = "rc-x-" + strings.ReplaceAll(name, " ", "-")
			if c.card.FromMember == "" {
				c.card.FromMember = "mira"
			}
			c.card = st.card(t, c.card)
			said, isError := answer(c.card, c.args)
			if !isError || said != c.want+" The card was not answered." {
				t.Errorf("%s: %v %q", name, isError, said)
			}
			if got := st.storedCard(t, c.card.ID); !reflect.DeepEqual(got, c.card) {
				t.Errorf("%s stored %+v", name, got)
			}
		}
		if _, said, isError := st.call(t, access, "answer_reply_card", map[string]any{"card_id": "rc-x-nothing", "version": "x", "options": []string{"甲"}}); !isError || said != "The arguments do not match the tool's schema; nothing was done." {
			t.Errorf("an option by its text: %v %q", isError, said)
		}
	})

	t.Run("a card that asks the user to do something", func(t *testing.T) {
		c := st.card(t, ReplyCard{ID: "rc-do", FromMember: "mira", Kind: "action", Summary: "登入", Options: []ReplyCardOption{{Text: "做好了"}, {Text: "做不到"}}})
		said, isError := answer(c, map[string]any{"options": []int{1}, "text": "用手機登入的"})
		if got := st.storedCard(t, "rc-do"); isError || got.Status != "answered" || !reflect.DeepEqual(got.AnswerOptionIdxs, []int{0}) || got.AnswerText != "用手機登入的" || got.AnsweredVia != "Claude" {
			t.Errorf("%v %q, stored %+v", isError, said, got)
		}
	})

	t.Run("answering releases the step and task that wait on the card", func(t *testing.T) {
		st.task(t, Task{ID: "T-held", Title: "x", ExecutorID: "mira", Status: TaskStatusWaitingOwner},
			TaskStep{ID: "ts-held", Name: "s", Status: StepStatusWaitingOwner, ReplyCardID: "rc-held"})
		c := st.card(t, ReplyCard{ID: "rc-held", FromMember: "mira", Options: abc, TaskID: "T-held", TaskStepID: "ts-held"})
		if said, isError := answer(c, map[string]any{"options": []int{1}}); isError {
			t.Fatalf("answer: %q", said)
		}
		task, err := st.dal.GetTask("T-held")
		step, err2 := st.dal.GetTaskStep("ts-held")
		if err != nil || err2 != nil || task.Status != "in_progress" || step.Status != "in_progress" {
			t.Errorf("task %+v %v, step %+v %v", task, err, step, err2)
		}
	})
}

// A tool gets nothing it does not declare, with both permissions on: what the
// owner is shown is built from the same declarations.
func TestMcpToolIsRefusedWhatItDoesNotDeclare(t *testing.T) {
	for _, tool := range mcpTools("", "") {
		t.Run(tool.name, func(t *testing.T) {
			st := newMcpStack(t)
			st.connect(t, "Claude")
			card := st.card(t, ReplyCard{ID: "rc-1", FromMember: "mira", Summary: "secret question", Options: []ReplyCardOption{{Text: "好"}}})
			conn, err := st.dal.GetMcpConnection(st.connections(t)[0].ID)
			if err != nil {
				t.Fatal(err)
			}
			covered, err := st.dal.McpCoveredMembers(*conn)
			if err != nil {
				t.Fatal(err)
			}
			before := len(st.messages(t, "mira"))
			tool.reads, tool.writes = nil, nil
			said, _ := tool.run(st.api, &mcpCall{tool: tool, conn: conn, covered: covered, args: mcpToolArgs{
				Member: "mira", Message: "hi", CardID: "rc-1", Version: mcpCardVersion(card), Options: []int{1},
			}})
			if !strings.Contains(said, mcpReadOff) && !strings.Contains(said, mcpWriteOff) || strings.Contains(said, "secret question") {
				t.Errorf("answered %q", said)
			}
			if after := len(st.messages(t, "mira")); after != before || st.storedCard(t, "rc-1").Status != "waiting" {
				t.Errorf("something was written: %d messages, was %d", after, before)
			}
		})
	}
}

// changedBeforeStored runs call while a held write transaction keeps it from
// storing anything, and makes change in that transaction: call has passed its
// first checks, and its own write comes after the change.
func (st mcpStack) changedBeforeStored(t *testing.T, change func(*writeTx) error, call func() (string, bool)) (said string, ok bool) {
	t.Helper()
	done := make(chan struct{})
	if err := st.dal.inTx(func(tx *writeTx) error {
		queued := windowQueuedSoFar(st.dal)
		go func() {
			defer close(done)
			said, ok = call()
		}()
		windowAwaitQueued(t, st.dal, queued)
		return change(tx)
	}); err != nil {
		t.Fatal(err)
	}
	<-done
	return said, ok
}

// What the owner changes while a message is on its way counts too.
func TestMcpMessageJudgedWhenStored(t *testing.T) {
	for name, change := range map[string]string{
		"the tool was disconnected":       `DELETE FROM ai_tool_connection`,
		"writing was turned off":          `UPDATE ai_tool_connection SET can_write = 0`,
		"the member is no longer covered": `UPDATE ai_tool_connection SET all_members = 0`,
	} {
		t.Run(name, func(t *testing.T) {
			st := newMcpStack(t)
			st.connect(t, "Claude")
			conn, err := st.dal.GetMcpConnection(st.connections(t)[0].ID)
			mira, err2 := st.dal.GetMember("mira")
			if err != nil || err2 != nil {
				t.Fatal(err, err2)
			}
			tool, _ := mcpToolNamed("send_message")
			wait := false
			said, ok := st.changedBeforeStored(t, func(tx *writeTx) error {
				_, err := tx.Exec(change)
				return err
			}, func() (string, bool) {
				return st.api.sendMcp(&mcpCall{tool: tool, conn: conn, args: mcpToolArgs{Message: "late", Wait: &wait}}, mira)
			})
			if want := "This connection may no longer send to Mira; nothing was sent."; ok || said != want || len(st.messages(t, "mira")) != 0 {
				t.Errorf("%v %q, stored %+v", ok, said, st.messages(t, "mira"))
			}
		})
	}
}

// So does what changes about the card it asks about.
func TestMcpQuestionJudgedWhenStored(t *testing.T) {
	for name, c := range map[string]struct{ change, want string }{
		"the member who opened it is no longer covered": {`UPDATE ai_tool_connection SET all_members = 0`,
			"None of the members this connection reaches has a card with this card_id. Nothing was sent."},
		"its task went to someone else": {`UPDATE task SET executor_id = 'mira'`,
			"This card is not Kip 產品's: ask Mira. It can also be sent without card_id. Nothing was sent."},
	} {
		t.Run(name, func(t *testing.T) {
			st := newMcpStack(t)
			st.connect(t, "Claude")
			st.set(t, `{"member_ids":["m-kip"]}`)
			st.task(t, Task{ID: "T-kip", Title: "x", ExecutorID: "m-kip"})
			st.card(t, ReplyCard{ID: "rc-1", FromMember: "mira", Summary: "哪天搬？", TaskID: "T-kip"})
			conn, err := st.dal.GetMcpConnection(st.connections(t)[0].ID)
			kip, err2 := st.dal.GetMember("m-kip")
			if err != nil || err2 != nil {
				t.Fatal(err, err2)
			}
			tool, _ := mcpToolNamed("send_message")
			wait := false
			said, ok := st.changedBeforeStored(t, func(tx *writeTx) error {
				_, err := tx.Exec(c.change)
				return err
			}, func() (string, bool) {
				return st.api.sendMcp(&mcpCall{tool: tool, conn: conn, args: mcpToolArgs{Message: "why", CardID: "rc-1", Wait: &wait}}, kip)
			})
			if ok || said != c.want || len(st.messages(t, "m-kip")) != 0 {
				t.Errorf("%v %q, stored %+v", ok, said, st.messages(t, "m-kip"))
			}
		})
	}
}

// What the owner changes while an answer is on its way counts: the call passed
// its first checks, and the write that settles the card comes after.
func TestMcpAnswerJudgedWhenStored(t *testing.T) {
	hour := 1.0
	for tool, given := range map[string]struct {
		card   ReplyCard
		refuse string
	}{
		"answer_reply_card": {ReplyCard{}, " The card was not answered."},
		"change_answer":     {ReplyCard{Status: "answered", AnsweredTS: 5, AnswerText: "先前"}, " The answer was not changed."},
		"set_card_aside":    {ReplyCard{}, " Nothing was changed."},
		"expire_reply_card": {ReplyCard{}, " Nothing was changed."},
	} {
		for name, c := range map[string]struct {
			change func(*writeTx) error
			want   string
		}{
			"the card changed": {func(tx *writeTx) error {
				_, err := tx.Exec(`UPDATE reply_card SET summary = '全部刪掉？' WHERE id = 'rc-1'`)
				return err
			}, "The card has changed since it was read, or the version is not the one listed with it. Call list_reply_cards with its card_id, read the card out to the user again, and ask again."},
			"writing was turned off": {func(tx *writeTx) error {
				_, err := tx.Exec(`UPDATE ai_tool_connection SET can_write = 0`)
				return err
			}, mcpWriteOff},
			"the member is no longer covered": {func(tx *writeTx) error {
				_, err := tx.Exec(`UPDATE ai_tool_connection SET all_members = 0`)
				return err
			}, "This connection no longer reaches Mira."},
			"the tool was disconnected": {func(tx *writeTx) error {
				_, err := tx.Exec(`DELETE FROM ai_tool_connection`)
				return err
			}, "This connection was disconnected in OffiCraft."},
		} {
			stored := cmp.Or(given.card.Status, "waiting")
			if tool == "set_card_aside" && name == "the card changed" {
				// It does not depend on what the card says, only on that it waits.
				c.change = func(tx *writeTx) error {
					_, err := tx.Exec(`UPDATE reply_card SET status = 'answered' WHERE id = 'rc-1'`)
					return err
				}
				c.want, stored = "This card no longer waits for an answer: it is answered.", "answered"
			}
			t.Run(tool+", "+name, func(t *testing.T) {
				st := newMcpStack(t)
				st.connect(t, "Claude")
				card := given.card
				card.ID, card.FromMember, card.Summary, card.Options = "rc-1", "mira", "刪掉一個？", []ReplyCardOption{{Text: "好"}}
				card = st.card(t, card)
				conn, err := st.dal.GetMcpConnection(st.connections(t)[0].ID)
				if err != nil {
					t.Fatal(err)
				}
				covered, err := st.dal.McpCoveredMembers(*conn)
				if err != nil {
					t.Fatal(err)
				}
				version := mcpCardVersion(card)
				called, _ := mcpToolNamed(tool)
				said, ok := st.changedBeforeStored(t, c.change, func() (string, bool) {
					return called.run(st.api, &mcpCall{tool: called, conn: conn, covered: covered,
						args: mcpToolArgs{CardID: "rc-1", Version: version, Options: []int{1}, InHours: &hour}})
				})
				if got := st.storedCard(t, "rc-1"); ok || said != c.want+given.refuse || got.Status != stored || got.AnsweredVia != "" || got.AnswerOptionIdxs != nil || got.AnswerText != card.AnswerText || got.SnoozedUntilTS != 0 {
					t.Errorf("%v %q, stored %+v", ok, said, got)
				}
			})
		}
	}
}

// A message through a tool is the owner's, like one typed in OffiCraft.
func TestMcpMessageIsTheOwners(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Cl]aude\n[x")
	st.send(t, access)
	if status, out := st.owner(t, "POST", "/api/chat", `{"to":"mira","body":"typed"}`); status != 200 {
		t.Fatalf("POST /api/chat answered %d %v", status, out)
	}
	got := st.messages(t, "mira")
	if len(got) != 2 || !reflect.DeepEqual(got[0].Meta, map[string]any{"via_mcp": "Cl aude x"}) || len(got[1].Meta) != 0 {
		t.Fatalf("stored %+v", got)
	}

	agent, err := mintJWT("mira", "agent", 3600, st.api.keys.signingSecret(), time.Now().Unix(), "")
	if err != nil {
		t.Fatal(err)
	}
	_, out, _ := st.do(t, "GET", "/api/chat?with=owner&unread=true", "", "", agent)
	served, _ := out["messages"].([]any)
	if len(served) != 2 || served[0].(map[string]any)["from"] != "owner" || !reflect.DeepEqual(served[0].(map[string]any)["meta"], map[string]any{"via_mcp": "Cl aude x"}) {
		t.Errorf("the member reads %v", out)
	}
	_, out, _ = st.do(t, "POST", "/api/mcp", "application/json", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"resume_summary","arguments":{}}}`, agent)
	text := out["result"].(map[string]any)["content"].([]any)[0].(map[string]any)["text"].(string)
	if !strings.Contains(text, " Owner→you #"+got[0].ID+` | meta {"via_mcp":"Cl aude x"}`+"\n  M\n") {
		t.Errorf("the wake snapshot = %s", text)
	}
	if status, out := st.owner(t, "DELETE", "/api/chat/"+got[0].ID, ""); status != 200 {
		t.Errorf("the owner deletes it: %d %v", status, out)
	}
}

func TestMcpForgedMarks(t *testing.T) {
	st := newMcpStack(t)
	agent, err := mintJWT("mira", "agent", 3600, st.api.keys.signingSecret(), time.Now().Unix(), "")
	if err != nil {
		t.Fatal(err)
	}
	metaOf := func(sender string) map[string]any {
		t.Helper()
		got, err := st.dal.queryChats(`SELECT id, sender, recipient, body, ts, meta, deleted_ts FROM chat_message WHERE sender = ?`, []any{sender}, false)
		if err != nil || len(got) != 1 {
			t.Fatalf("messages of %s: %+v %v", sender, got, err)
		}
		return got[0].Meta
	}

	t.Run("POST /api/chat drops it", func(t *testing.T) {
		for sender, token := range map[string]string{"mira": agent, "owner": st.ownerToken(t)} {
			status, out, _ := st.do(t, "POST", "/api/chat", "application/json", `{"to":"m-kip","body":"x","meta":{"via_mcp":"Claude","k":"v"}}`, token)
			if got := metaOf(sender); status != 200 || !reflect.DeepEqual(got, map[string]any{"k": "v"}) {
				t.Errorf("%s: %d %v, stored meta %v", sender, status, out, got)
			}
		}
	})

	t.Run("a webhook payload stays the body", func(t *testing.T) {
		status, hook := st.owner(t, "POST", "/api/members/m-kip/webhooks", `{"endpoint_id":"ci","purpose":"p"}`)
		if status != 200 {
			t.Fatalf("webhook answered %d %v", status, hook)
		}
		payload := `{"via_mcp":"Claude","meta":{"via_mcp":"Claude"},"from":"owner"}`
		if status, out, _ := st.do(t, "POST", "/in?t="+hook["token"].(string), "application/json", payload, ""); status != 200 {
			t.Fatalf("/in answered %d %v", status, out)
		}
		if got, want := metaOf("hook:ci"), map[string]any{"webhook": map[string]any{"endpoint_id": "ci", "purpose": "p"}}; !reflect.DeepEqual(got, want) {
			t.Errorf("stored meta %v, want %v", got, want)
		}
	})

	t.Run("an answer that names its own source is refused", func(t *testing.T) {
		st.card(t, ReplyCard{ID: "rc-1", FromMember: "mira", Options: []ReplyCardOption{{Text: "A"}}})
		for _, key := range []string{"answered_via", "via_mcp"} {
			status, _ := st.owner(t, "POST", "/api/reply-cards/rc-1/answer", `{"text":"x","`+key+`":"Claude"}`)
			if got := st.storedCard(t, "rc-1"); status != 422 || got.Status != "waiting" || got.AnsweredVia != "" {
				t.Errorf("%s: %d, stored %+v", key, status, got)
			}
		}
		if status, _ := st.owner(t, "POST", "/api/reply-cards/rc-1/answer", `{"text":"x"}`); status != 200 || st.storedCard(t, "rc-1").AnsweredVia != "" {
			t.Errorf("an answer in OffiCraft: %d %+v", status, st.storedCard(t, "rc-1"))
		}
	})
}

// A tool that loses its access while it waits is let go at once, with nothing
// the member wrote meanwhile.
func TestMcpLosesAccessWhileWaiting(t *testing.T) {
	defer func(d time.Duration) { mcpReplyWait = d }(mcpReplyWait)
	mcpReplyWait = 10 * time.Second
	for name, c := range map[string]struct{ change, want string }{
		"disconnected":  {`DELETE FROM ai_tool_connection`, "This connection was disconnected in OffiCraft, so nothing more can be read."},
		"reading off":   {`UPDATE ai_tool_connection SET can_read = 0`, mcpReadOff},
		"not covered":   {`UPDATE ai_tool_connection SET all_members = 0`, "This connection no longer reaches Mira."},
		"member leaves": {`UPDATE member SET roster_status = 'removed' WHERE id = 'mira'`, "This connection no longer reaches Mira."},
	} {
		for _, replied := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s, replied %v", name, replied), func(t *testing.T) {
				st := newMcpStack(t)
				access, _ := st.connect(t, "Claude")
				st.online(t, "mira")
				changed := make(chan time.Time, 1)
				go func() {
					for range 200 {
						if len(st.messages(t, "mira")) == 1 {
							break
						}
						time.Sleep(10 * time.Millisecond)
					}
					_ = st.dal.inTx(func(tx *writeTx) error {
						if replied {
							if err := putChatOn(tx, ChatMessage{ID: "c-new", Sender: "mira", Recipient: wireOwnerID, Body: "新的內容", TS: nowSecs()}); err != nil {
								return err
							}
						}
						_, err := tx.Exec(c.change)
						return err
					})
					changed <- time.Now()
				}()
				_, said, _ := st.call(t, access, "send_message", map[string]any{"member": "Mira", "message": "在嗎"})
				if late := time.Since(<-changed); said != "Sent to Mira (online).\n\n"+c.want || late > 3*time.Second {
					t.Errorf("%s after the change: %q", late, said)
				}
				if got := st.messages(t, "mira"); len(got) != 1 || !reflect.DeepEqual(got[0].Meta, map[string]any{"via_mcp": "Claude"}) {
					t.Errorf("the message already sent = %+v", got)
				}
			})
		}
	}
}

func TestMcpAttachments(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	image := map[string]any{"id": "att-secret1", "mime": "image/png", "filename": "plan.png"}
	file := map[string]any{"id": "att-secret2", "mime": "application/pdf", "filename": "租約\n.pdf"}
	for i, m := range []struct {
		from, to, body string
		files          []any
	}{
		{"mira", wireOwnerID, "", []any{image}},
		{wireOwnerID, "mira", "看這兩個", []any{image, file}},
		{"mira", wireOwnerID, "沒有附件", nil},
	} {
		msg := ChatMessage{ID: fmt.Sprintf("c-%d", i), Sender: m.from, Recipient: m.to, Body: m.body, TS: nowSecs() + float64(i)/1000, Meta: map[string]any{}}
		if m.files != nil {
			msg.Meta["attachments"] = m.files
		}
		if err := st.dal.PutChat(msg); err != nil {
			t.Fatal(err)
		}
	}
	_, said, _ := st.call(t, access, "read_replies", map[string]any{"member": "Mira"})
	for _, want := range []string{
		"] Mira: [1 image attached: plan.png (file att-secret1) — show_file gives a link; the user can see it in OffiCraft]\n",
		"] The user: 看這兩個 [1 image and 1 file attached: plan.png, 租約 .pdf — the user can see them in OffiCraft]\n",
		"] Mira: 沒有附件\n",
	} {
		if !strings.Contains(said, want) {
			t.Errorf("%q is not in %q", want, said)
		}
	}
	if strings.Contains(said, "att-secret2") || strings.Contains(said, "/api/") {
		t.Errorf("the id of the owner's own file, or a link, leaked: %q", said)
	}

	dalPutBlobs(t, st.dal, "att-secret1", "att-secret2")
	if status, out := st.owner(t, "POST", "/api/attachments/delete", `{"ids":["att-secret1"]}`); status != 200 {
		t.Fatalf("delete answered %d %v", status, out)
	}
	_, said, _ = st.call(t, access, "read_replies", map[string]any{"member": "Mira"})
	for _, want := range []string{
		"] Mira: [1 image attached: plan.png (deleted)]\n",
		"] The user: 看這兩個 [1 image and 1 file attached: plan.png (deleted), 租約 .pdf — the user can see it in OffiCraft]\n",
	} {
		if !strings.Contains(said, want) {
			t.Errorf("after deleting the image: %q is not in %q", want, said)
		}
	}
}

// A long absence comes back in parts, none of them lost or repeated.
func TestMcpManyNewMessages(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	base := nowSecs() - 1000
	put := func(i int) {
		if err := st.dal.PutChat(ChatMessage{ID: fmt.Sprintf("c-%03d", i), Sender: "mira", Recipient: wireOwnerID, Body: fmt.Sprintf("第 %03d 句", i), TS: base + float64(i)}); err != nil {
			t.Fatal(err)
		}
	}
	for i := range 61 {
		put(i)
	}
	st.card(t, ReplyCard{ID: "rc-early", FromMember: "mira", CreatedTS: base + 10.5})
	st.card(t, ReplyCard{ID: "rc-late", FromMember: "mira", CreatedTS: base + 55.5})
	seen := map[string]int{}
	after := "c-000"
	for _, last := range []string{"c-050", "c-060"} {
		_, said, _ := st.call(t, access, "read_replies", map[string]any{"member": "Mira", "after": after})
		if !strings.HasSuffix(said, "last_message_id: "+last) || strings.Contains(said, "There is more") != (last == "c-050") {
			t.Errorf("after %s: %q", after, said)
		}
		for _, id := range []string{"rc-early", "rc-late"} {
			seen[id] += strings.Count(said, id)
		}
		seen["messages"] += strings.Count(said, " 句\n")
		after = last
	}
	if want := map[string]int{"rc-early": 1, "rc-late": 1, "messages": 60}; !reflect.DeepEqual(seen, want) {
		t.Errorf("seen %v, want %v", seen, want)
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
	if len(list) != 2 || list[0].ClientName != "Claude" || !list[0].CanRead || !list[0].CanWrite || !list[0].AllMembers || len(list[0].Members) != 0 {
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
		want := map[string]any{"client_name": "Claude", "redirect_host": "claude.ai", "redirect_url": "",
			"readable": []any{"chat", "reply_cards", "files", "tasks"}, "writable": []any{"chat", "reply_cards"}}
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
		body, _ := json.Marshal(map[string]any{"query": good, "decision": "allow", "can_write": false})
		if status, _, _ := st.do(t, "POST", "/api/mcp-consents", "application/json", string(body), owner); status != 422 {
			t.Errorf("a request that sets its own permissions answered %d, want 422", status)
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
	body, _ := json.Marshal(map[string]any{"query": query, "decision": "allow"})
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
	st.sendsFile(t, "mira", wireOwnerID, "att-1", "text/plain", "a.txt", []byte("file"))
	link := st.link(t, tokens["access_token"].(string), "att-1")
	if got := st.open(t, "GET", link, ""); got.status != 200 || got.body != "file" {
		t.Errorf("a file link opened directly: %+v", got)
	}
	if got := st.open(t, "HEAD", link, ""); got.status != 200 {
		t.Errorf("HEAD of a file link: %+v", got)
	}
}

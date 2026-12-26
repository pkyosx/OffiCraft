package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"
)

const (
	mcpVerifier = "a-verifier-that-is-long-enough-to-be-allowed-0123456789"
	mcpCallback = "https://claude.ai/api/mcp/auth_callback"
	mcpSendCall = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"send_message","arguments":` +
		`{"topic":"T","message":"M","decisions":[{"decision":"D","reason":"R"}],"open_questions":["Q"]}}}`
)

// mcpStack is a station with the MCP endpoints "o" and "p" on the member mira.
type mcpStack struct{ enforceStack }

func newMcpStack(t *testing.T) mcpStack {
	t.Helper()
	st := mcpStack{newEnforceStack(t)}
	for _, id := range []string{"o", "p"} {
		status, out := st.owner(t, "POST", "/api/members/mira/webhooks", `{"endpoint_id":"`+id+`","platform":"mcp_oauth","purpose":"why"}`)
		if status != 200 {
			t.Fatalf("create endpoint %s: %d %v", id, status, out)
		}
	}
	return st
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

func (st mcpStack) rpc(t *testing.T, endpoint, bearer, body string) (int, map[string]any) {
	t.Helper()
	status, out, _ := st.do(t, "POST", "/mcp/mira/"+endpoint, "application/json", body, bearer)
	return status, out
}

func (st mcpStack) send(t *testing.T, endpoint, bearer string) int {
	t.Helper()
	status, out := st.rpc(t, endpoint, bearer, mcpSendCall)
	if status == 200 {
		if result, _ := out["result"].(map[string]any); result == nil || result["isError"] != false {
			t.Fatalf("send answered %v", out)
		}
	}
	return status
}

func (st mcpStack) messages(t *testing.T) []string {
	t.Helper()
	rows, err := st.dal.rdb.Query(`SELECT body FROM chat_message WHERE sender LIKE 'hook:%' AND recipient = 'mira' ORDER BY ts`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var b string
		if err := rows.Scan(&b); err != nil {
			t.Fatal(err)
		}
		out = append(out, b)
	}
	return out
}

func (st mcpStack) connections(t *testing.T, endpoint string) []mcpConnectionDTO {
	t.Helper()
	_, out := st.owner(t, "GET", "/api/members/mira/webhooks", "")
	var list []webhookEndpointDTO
	if err := json.Unmarshal(out["list"].(json.RawMessage), &list); err != nil {
		t.Fatal(err)
	}
	for _, e := range list {
		if e.EndpointID == endpoint {
			return e.Connections
		}
	}
	t.Fatalf("no endpoint %s in %+v", endpoint, list)
	return nil
}

func (st mcpStack) register(t *testing.T, name string) string {
	t.Helper()
	status, out, _ := st.do(t, "POST", "/oauth/mira/o/register", "application/json",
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
		"state": {"s1"}, "resource": {st.srv.URL + "/mcp/mira/o"}}.Encode()
}

func (st mcpStack) consent(t *testing.T, query, decision, bearer string) (int, map[string]any) {
	t.Helper()
	in := map[string]string{"member_id": "mira", "endpoint_id": "o", "query": query}
	if decision != "" {
		in["decision"] = decision
	}
	body, _ := json.Marshal(in)
	status, out, _ := st.do(t, "POST", "/api/mcp-consents", "application/json", string(body), bearer)
	return status, out
}

func (st mcpStack) token(t *testing.T, form url.Values) (int, map[string]any) {
	t.Helper()
	status, out, _ := st.do(t, "POST", "/oauth/mira/o/token", "application/x-www-form-urlencoded", form.Encode(), "")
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

func TestMcpInlet(t *testing.T) {
	t.Run("a connected tool's message reaches the member with its source, and the request log holds no token", func(t *testing.T) {
		st := newMcpStack(t)
		access, _ := st.connect(t, "Claude")
		if got := st.connections(t, "o"); len(got) != 1 || got[0].ClientName != "Claude" || got[0].CreatedTS <= 0 || got[0].LastUsedTS != 0 {
			t.Fatalf("connections before the first message = %+v", got)
		}
		st.api.displayLanguage = "zh"
		if got := st.send(t, "o", access); got != 200 {
			t.Fatalf("send answered %d", got)
		}
		st.api.displayLanguage = "en"
		if got := st.send(t, "o", access); got != 200 {
			t.Fatalf("send answered %d", got)
		}
		want := []string{
			"來源：Claude（由 AI 整理後送出）\n\n主題：T\n\nM\n\n決定了什麼、為什麼：\n1. D\n   原因：R\n\n還沒決定：\n- Q",
			"Source: Claude (written by AI)\n\nTopic: T\n\nM\n\nDecided, and why:\n1. D\n   Reason: R\n\nStill undecided:\n- Q",
		}
		if got := st.messages(t); !reflect.DeepEqual(got, want) {
			t.Errorf("messages = %q\nwant %q", got, want)
		}
		if got := st.connections(t, "o"); len(got) != 1 || got[0].LastUsedTS <= 0 {
			t.Errorf("connections after a message = %+v", got)
		}
		e, err := st.dal.GetWebhookByMemberEndpoint("mira", "o")
		if err != nil {
			t.Fatal(err)
		}
		logs, err := st.dal.ListWebhookRequestLogs(e.Token)
		if err != nil || len(logs) != 2 || logs[0].Outcome != "delivered" || strings.Contains(logs[0].Headers, "Bearer") {
			t.Errorf("request log = %+v, %v", logs, err)
		}
	})

	t.Run("the tool list has one tool, which names the purpose", func(t *testing.T) {
		st := newMcpStack(t)
		access, _ := st.connect(t, "Claude")
		_, out := st.rpc(t, "o", access, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)
		tools := out["result"].(map[string]any)["tools"].([]any)
		if len(tools) != 1 {
			t.Fatalf("tools = %v", tools)
		}
		tool := tools[0].(map[string]any)
		if tool["name"] != "send_message" || !strings.HasSuffix(tool["description"].(string), "The user set this up for: why") {
			t.Errorf("tool = %v", tool)
		}
	})

	t.Run("protocol answers", func(t *testing.T) {
		st := newMcpStack(t)
		access, _ := st.connect(t, "Claude")
		for name, c := range map[string]struct {
			body   string
			status int
			want   string
		}{
			"a listed version is kept": {`{"jsonrpc":"2.0","id":"a","method":"initialize","params":{"protocolVersion":"2025-06-18"}}`, 200,
				`{"id":"a","jsonrpc":"2.0","result":{"capabilities":{"tools":{}},"protocolVersion":"2025-06-18","serverInfo":{"name":"OffiCraft · Mira","version":"1"}}}`},
			"an unknown version gets the newest": {`{"jsonrpc":"2.0","id":2,"method":"initialize","params":{"protocolVersion":"1999-01-01"}}`, 200,
				`{"id":2,"jsonrpc":"2.0","result":{"capabilities":{"tools":{}},"protocolVersion":"2025-11-25","serverInfo":{"name":"OffiCraft · Mira","version":"1"}}}`},
			"ping":           {`{"jsonrpc":"2.0","id":3,"method":"ping"}`, 200, `{"id":3,"jsonrpc":"2.0","result":{}}`},
			"another method": {`{"jsonrpc":"2.0","id":4,"method":"resources/list"}`, 200, `{"error":{"code":-32601,"message":"Method not found"},"id":4,"jsonrpc":"2.0"}`},
			"another tool": {`{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"get_chat","arguments":{}}}`, 200,
				`{"error":{"code":-32602,"message":"Unknown tool"},"id":5,"jsonrpc":"2.0"}`},
			"no message": {`{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"send_message","arguments":{"topic":"T"}}}`, 200,
				`{"id":6,"jsonrpc":"2.0","result":{"content":[{"text":"topic and message are required; nothing was sent.","type":"text"}],"isError":true}}`},
			"an unknown argument": {`{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"send_message","arguments":{"topic":"T","message":"M","to":"x"}}}`, 200,
				`{"id":7,"jsonrpc":"2.0","result":{"content":[{"text":"The arguments do not match the tool's schema; nothing was sent.","type":"text"}],"isError":true}}`},
			"a decision without its reason": {`{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"send_message","arguments":{"topic":"T","message":"M","decisions":[{"decision":"D","reason":" "}]}}}`, 200,
				`{"id":8,"jsonrpc":"2.0","result":{"content":[{"text":"Every decision needs both decision and reason; nothing was sent.","type":"text"}],"isError":true}}`},
			"a notification": {`{"jsonrpc":"2.0","method":"notifications/initialized"}`, 202, ``},
			"not JSON":       {`x`, 400, `{"error":{"code":"validation_error","message":"the body must be one JSON-RPC message"}}`},
			"too large":      {strings.Repeat(" ", 256<<10) + "{}", 413, `{"error":{"code":"client_error","message":"request is too large"}}`},
		} {
			status, out := st.rpc(t, "o", access, c.body)
			got, _ := json.Marshal(out)
			if raw, ok := out["list"].(json.RawMessage); ok {
				got = raw
			}
			if status != c.status || string(got) != c.want {
				t.Errorf("%s: %d %s\nwant %d %s", name, status, got, c.status, c.want)
			}
		}
		if got := st.messages(t); len(got) != 0 {
			t.Errorf("delivered %q", got)
		}
	})

	t.Run("a call without a valid token is sent to the sign-in documents", func(t *testing.T) {
		st := newMcpStack(t)
		access, _ := st.connect(t, "Claude")
		meta := st.srv.URL + "/.well-known/oauth-protected-resource/mcp/mira/"
		for name, c := range map[string]struct{ endpoint, bearer string }{
			"none": {"o", ""}, "made up": {"o", "mc-0.9999999999.x"}, "the owner's": {"o", st.ownerToken(t)}, "another endpoint's": {"p", access},
		} {
			status, _, h := st.do(t, "POST", "/mcp/mira/"+c.endpoint, "application/json", mcpSendCall, c.bearer)
			if want := `Bearer resource_metadata="` + meta + c.endpoint + `"`; status != 401 || h.Get("WWW-Authenticate") != want {
				t.Errorf("%s: %d %q, want 401 %q", name, status, h.Get("WWW-Authenticate"), want)
			}
		}
		if status, _ := st.call(t, "GET", "/api/members", access); status != 401 {
			t.Errorf("the token opened the API: %d", status)
		}
	})

	t.Run("an expired token, and one with a changed expiry, are refused", func(t *testing.T) {
		st := newMcpStack(t)
		st.connect(t, "Claude")
		var c McpConnection
		if err := st.dal.rdb.QueryRow(`SELECT id, access_secret FROM webhook_mcp_connection`).Scan(&c.ID, &c.AccessSecret); err != nil {
			t.Fatal(err)
		}
		if got := st.send(t, "o", c.ID+".1700000000."+mcpAccessMAC(c, "1700000000")); got != 401 {
			t.Errorf("an expired token answered %d, want 401", got)
		}
		if got := st.send(t, "o", c.ID+".9999999999."+mcpAccessMAC(c, "1700000000")); got != 401 {
			t.Errorf("a token with a changed expiry answered %d, want 401", got)
		}
	})

	t.Run("the endpoint's own token delivers nothing on /in", func(t *testing.T) {
		st := newMcpStack(t)
		e, err := st.dal.GetWebhookByMemberEndpoint("mira", "o")
		if err != nil {
			t.Fatal(err)
		}
		if status, _, _ := st.do(t, "POST", "/in?t="+e.Token, "text/plain", "x", ""); status != 200 {
			t.Fatalf("/in answered %d", status)
		}
		if got := st.messages(t); len(got) != 0 {
			t.Errorf("/in delivered %q", got)
		}
	})
}

func TestMcpDisconnect(t *testing.T) {
	t.Run("one tool is cut off at once, for good, and the other stays", func(t *testing.T) {
		st := newMcpStack(t)
		claude, claudeRefresh := st.connect(t, "Claude")
		other, _ := st.connect(t, "ChatGPT")
		list := st.connections(t, "o")
		if len(list) != 2 || list[0].ClientName != "Claude" || list[1].ClientName != "ChatGPT" {
			t.Fatalf("connections = %+v", list)
		}
		path := "/api/members/mira/webhooks/o/connections/" + list[0].ID
		status, out := st.owner(t, "DELETE", path, "")
		if left, _ := out["connections"].([]any); status != 200 || len(left) != 1 || left[0].(map[string]any)["client_name"] != "ChatGPT" {
			t.Fatalf("disconnect answered %d %v", status, out)
		}
		if got := st.send(t, "o", claude); got != 401 {
			t.Errorf("the disconnected tool's message answered %d, want 401", got)
		}
		if status, out := st.token(t, claudeRefresh); status != 400 || out["error"] != "invalid_grant" {
			t.Errorf("the disconnected tool's refresh answered %d %v", status, out)
		}
		if got := st.send(t, "o", other); got != 200 {
			t.Errorf("the other tool's message answered %d", got)
		}
		if status, _ := st.owner(t, "DELETE", path, ""); status != 404 {
			t.Errorf("disconnecting twice answered %d, want 404", status)
		}
	})

	t.Run("disabling refuses every tool, and enabling brings them back", func(t *testing.T) {
		st := newMcpStack(t)
		access, refresh := st.connect(t, "Claude")
		st.owner(t, "PATCH", "/api/members/mira/webhooks/o", `{"status":"disabled"}`)
		if got := st.send(t, "o", access); got != 404 {
			t.Errorf("disabled: message answered %d, want 404", got)
		}
		if status, _ := st.token(t, refresh); status != 404 {
			t.Errorf("disabled: refresh answered %d, want 404", status)
		}
		st.owner(t, "PATCH", "/api/members/mira/webhooks/o", `{"status":"enabled"}`)
		if got := st.send(t, "o", access); got != 200 {
			t.Errorf("enabled again: message answered %d", got)
		}
	})

	// The moment between checking the token and storing the message.
	for name, cut := range map[string]func(t *testing.T, st mcpStack, id string){
		"disconnected": func(t *testing.T, st mcpStack, id string) {
			if status, _ := st.owner(t, "DELETE", "/api/members/mira/webhooks/o/connections/"+id, ""); status != 200 {
				t.Fatalf("disconnect answered %d", status)
			}
		},
		"disabled": func(t *testing.T, st mcpStack, _ string) {
			if status, _ := st.owner(t, "PATCH", "/api/members/mira/webhooks/o", `{"status":"disabled"}`); status != 200 {
				t.Fatalf("disable answered %d", status)
			}
		},
	} {
		t.Run(name+" after the token was checked: nothing is stored", func(t *testing.T) {
			st := newMcpStack(t)
			st.connect(t, "Claude")
			e, err := st.dal.GetWebhookByMemberEndpoint("mira", "o")
			if err != nil || e == nil {
				t.Fatalf("endpoint: %v %v", e, err)
			}
			conns, err := st.dal.ListMcpConnections(e.Token)
			if err != nil || len(conns) != 1 {
				t.Fatalf("connections: %+v %v", conns, err)
			}
			cut(t, st, conns[0].ID)
			req := httptest.NewRequest("POST", "/mcp/mira/o", nil)
			if got := st.api.deliverMcp(e, &conns[0], req, "late"); !strings.Contains(got, "no longer accepts messages") {
				t.Errorf("the tool is told %q", got)
			}
			if got := st.messages(t); len(got) != 0 {
				t.Errorf("messages stored = %q", got)
			}
		})
	}

	for name, leave := range map[string]func(t *testing.T, st mcpStack){
		"deleting the endpoint": func(t *testing.T, st mcpStack) {
			if status, _ := st.owner(t, "DELETE", "/api/members/mira/webhooks/o", ""); status != 200 {
				t.Fatalf("delete answered %d", status)
			}
		},
		"the member leaving": func(t *testing.T, st mcpStack) {
			if _, err := st.dal.wdb.Exec(`UPDATE member SET roster_status = 'removed' WHERE id = 'mira'`); err != nil {
				t.Fatal(err)
			}
		},
	} {
		t.Run(name+" deletes its connections", func(t *testing.T) {
			st := newMcpStack(t)
			access, _ := st.connect(t, "Claude")
			leave(t, st)
			var left int
			if err := st.dal.rdb.QueryRow(`SELECT count(*) FROM webhook_mcp_connection`).Scan(&left); err != nil || left != 0 {
				t.Errorf("%d connections left, %v", left, err)
			}
			if got := st.send(t, "o", access); got != 404 {
				t.Errorf("message answered %d, want 404", got)
			}
		})
	}
}

func TestMcpOauthDiscovery(t *testing.T) {
	st := newMcpStack(t)
	base := st.srv.URL
	for path, want := range map[string]string{
		"/.well-known/oauth-protected-resource/mcp/mira/o": `{"authorization_servers":["BASE/oauth/mira/o"],"bearer_methods_supported":["header"],` +
			`"resource":"BASE/mcp/mira/o","resource_name":"OffiCraft"}`,
		"/.well-known/oauth-authorization-server/oauth/mira/o": `{"authorization_endpoint":"BASE/oauth/mira/o/authorize","code_challenge_methods_supported":["S256"],` +
			`"grant_types_supported":["authorization_code","refresh_token"],"issuer":"BASE/oauth/mira/o","registration_endpoint":"BASE/oauth/mira/o/register",` +
			`"response_types_supported":["code"],"token_endpoint":"BASE/oauth/mira/o/token","token_endpoint_auth_methods_supported":["none"]}`,
	} {
		status, out, _ := st.do(t, "GET", path, "", "", "")
		got, _ := json.Marshal(out)
		if want = strings.ReplaceAll(want, "BASE", base); status != 200 || string(got) != want {
			t.Errorf("%s: %d %s\nwant %s", path, status, got, want)
		}
	}
	for _, path := range []string{
		"/.well-known/oauth-protected-resource/mcp/mira/none", "/.well-known/oauth-authorization-server/oauth/mira/none",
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
		if status, out, _ := st.do(t, "POST", "/oauth/mira/o/register", "application/json", c.body, ""); status != 400 || out["error"] != c.want {
			t.Errorf("%s: %d %v, want 400 %s", name, status, out, c.want)
		}
	}
	_, out, _ := st.do(t, "POST", "/oauth/mira/o/register", "application/json",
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
		want := map[string]any{"client_name": "Claude", "member_name": "Mira", "redirect_host": "claude.ai", "redirect_url": ""}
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
		_, reg, _ := st.do(t, "POST", "/oauth/mira/o/register", "application/json", `{"redirect_uris":["http://127.0.0.1:1/cb"]}`, "")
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
		forged := base64.RawURLEncoding.EncodeToString([]byte(`{"n":"Other","r":["`+mcpCallback+`"],"a":"mira/o"}`)) + "." + sig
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
			"another resource":        {strings.Replace(good, "%2Fmira%2Fo", "%2Fmira%2Fp", 1), "allow", owner, 400},
		} {
			if status, out := st.consent(t, c.query, c.decision, c.token); status != c.want || out["redirect_url"] != nil {
				t.Errorf("%s: %d %v, want %d", name, status, out, c.want)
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
		if status != 200 || st.send(t, "o", out["access_token"].(string)) != 200 {
			t.Fatalf("refresh answered %d %v", status, out)
		}
		// Two refreshes sent at once: the tool may keep either answer.
		status, repeat := st.token(t, first)
		if status != 200 || repeat["refresh_token"] != out["refresh_token"] {
			t.Errorf("a repeat within a minute: %d, the same refresh token %v", status, repeat["refresh_token"] == out["refresh_token"])
		}
		if _, err := st.dal.wdb.Exec(`UPDATE webhook_mcp_connection SET rotated_ts = rotated_ts - 61`); err != nil {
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
			if _, err := st.dal.wdb.Exec(`UPDATE webhook_mcp_connection SET rotated_ts = rotated_ts - 40`); err != nil {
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
		id := st.connections(t, "o")[0].ID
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
	if code, out := viaChannel("POST", "/api/members/mira/webhooks", `{"endpoint_id":"o","platform":"mcp_oauth"}`); code != 200 {
		t.Fatalf("create: %d %v", code, out)
	}
	// Registered before the switch: a tool keeps its client_id and never
	// registers again by itself.
	client := st.register(t, "Claude")
	owner = js.turnOnThroughChannel(t, owner)
	if code, _ := js.call(t, "GET", "/.well-known/oauth-protected-resource/mcp/mira/o", ""); code != 200 {
		t.Errorf("direct discovery answered %d", code)
	}
	st.register(t, "registered directly")
	query := st.query(client, mcpCallback)
	if status, out := st.consent(t, query, "allow", owner); status != 403 || out["error"].(map[string]any)["code"] != "channel_required" {
		t.Errorf("a direct Allow: %d %v, want 403 channel_required", status, out)
	}
	body, _ := json.Marshal(map[string]string{"member_id": "mira", "endpoint_id": "o", "query": query, "decision": "allow"})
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
	if got := st.send(t, "o", tokens["access_token"].(string)); got != 200 {
		t.Errorf("direct message answered %d", got)
	}
}

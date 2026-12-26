package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

type mcpStack struct {
	enforceStack
	key, oauth WebhookEndpoint
}

func newMcpStack(t *testing.T) mcpStack {
	t.Helper()
	st := mcpStack{enforceStack: newEnforceStack(t)}
	st.key = WebhookEndpoint{Token: newWebhookToken(), MemberID: "mira", EndpointID: "k", Purpose: "p",
		Status: WebhookStatusEnabled, Platform: WebhookPlatformMcpKey}
	st.oauth = WebhookEndpoint{Token: newWebhookToken(), MemberID: "mira", EndpointID: "o",
		Status: WebhookStatusEnabled, Platform: WebhookPlatformMcpOauth}
	for _, e := range []WebhookEndpoint{st.key, st.oauth} {
		if err := st.dal.PutWebhookEndpoint(e); err != nil {
			t.Fatal(err)
		}
	}
	return st
}

func (st mcpStack) do(t *testing.T, method, path, contentType, body string, headers ...string) (int, map[string]any, http.Header) {
	t.Helper()
	req, err := http.NewRequest(method, st.srv.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", contentType)
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	return resp.StatusCode, out, resp.Header
}

const mcpSendCall = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"send_message","arguments":` +
	`{"topic":"T","message":"M","decisions":[{"decision":"D","reason":"R"}],"open_questions":["Q"]}}}`

func (st mcpStack) send(t *testing.T, endpoint, credential string) int {
	t.Helper()
	headers := []string{}
	if credential != "" {
		headers = []string{"Authorization", "Bearer " + credential}
	}
	status, out, _ := st.do(t, "POST", "/mcp/mira/"+endpoint, "application/json", mcpSendCall, headers...)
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
	var out []string
	for rows.Next() {
		var b string
		if err := rows.Scan(&b); err != nil {
			t.Fatal(err)
		}
		out = append(out, b)
	}
	return out
}

func TestMcpKeyEndpointTakesOnlyItsOwnKey(t *testing.T) {
	st := newMcpStack(t)
	for name, credential := range map[string]string{"none": "", "wrong": newWebhookToken(), "another endpoint's": st.oauth.Token} {
		if got := st.send(t, "k", credential); got != 401 {
			t.Errorf("%s key answered %d, want 401", name, got)
		}
	}
	if got := st.send(t, "k", st.key.Token); got != 200 {
		t.Fatalf("the right key answered %d", got)
	}
	got := st.messages(t)
	if len(got) != 1 {
		t.Fatalf("delivered %d messages, want 1", len(got))
	}
	for _, want := range []string{"來源：Go-http-client", "主題：T", "M", "D（原因：R）", "- Q"} {
		if !strings.Contains(got[0], want) {
			t.Errorf("message lacks %q:\n%s", want, got[0])
		}
	}
	logs, _ := st.dal.ListWebhookRequestLogs(st.key.Token)
	if len(logs) != 1 || strings.Contains(logs[0].Headers, st.key.Token) {
		t.Errorf("request log = %+v, want one row without the key", logs)
	}
}

func TestMcpEndpointKeyDoesNotOpenTheWebhookInlet(t *testing.T) {
	st := newMcpStack(t)
	if status, _, _ := st.do(t, "POST", "/in?t="+st.key.Token, "text/plain", "x"); status != 200 {
		t.Fatalf("/in answered %d", status)
	}
	if got := st.messages(t); len(got) != 0 {
		t.Errorf("/in delivered %v", got)
	}
}

func TestMcpListsOneTool(t *testing.T) {
	st := newMcpStack(t)
	_, out, _ := st.do(t, "POST", "/mcp/mira/k", "application/json", `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`,
		"X-API-Key", st.key.Token)
	tools := out["result"].(map[string]any)["tools"].([]any)
	if len(tools) != 1 || tools[0].(map[string]any)["name"] != "send_message" {
		t.Errorf("tools = %v", tools)
	}
}

const (
	mcpVerifier = "a-verifier-that-is-long-enough-to-be-allowed-0123456789"
	mcpCallback = "https://claude.ai/api/mcp/auth_callback"
)

func (st mcpStack) register(t *testing.T) string {
	t.Helper()
	status, out, _ := st.do(t, "POST", "/oauth/mira/o/register", "application/json",
		`{"client_name":"Claude","redirect_uris":["`+mcpCallback+`"]}`)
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

func (st mcpStack) approve(t *testing.T, query, decision, token string) (int, map[string]any) {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"query": query, "decision": decision})
	status, out, _ := st.do(t, "POST", "/oauth/mira/o/approve", "application/json", string(body), "Authorization", "Bearer "+token)
	return status, out
}

func (st mcpStack) token(t *testing.T, form url.Values) (int, map[string]any) {
	t.Helper()
	status, out, _ := st.do(t, "POST", "/oauth/mira/o/token", "application/x-www-form-urlencoded", form.Encode())
	return status, out
}

func (st mcpStack) allow(t *testing.T, clientID string) url.Values {
	t.Helper()
	status, out := st.approve(t, st.query(clientID, mcpCallback), "allow", st.ownerToken(t))
	if status != 200 {
		t.Fatalf("approve answered %d %v", status, out)
	}
	back, _ := url.Parse(out["redirect"].(string))
	if back.Host != "claude.ai" || back.Query().Get("state") != "s1" {
		t.Fatalf("redirect = %s", back)
	}
	return url.Values{"grant_type": {"authorization_code"}, "code": {back.Query().Get("code")}, "client_id": {clientID},
		"redirect_uri": {mcpCallback}, "code_verifier": {mcpVerifier}}
}

func TestMcpOauthFromDiscoveryToRevocation(t *testing.T) {
	st := newMcpStack(t)
	status, _, h := st.do(t, "POST", "/mcp/mira/o", "application/json", mcpSendCall)
	meta := st.srv.URL + "/.well-known/oauth-protected-resource/mcp/mira/o"
	if status != 401 || h.Get("WWW-Authenticate") != `Bearer resource_metadata="`+meta+`"` {
		t.Fatalf("unsigned call: %d %q", status, h.Get("WWW-Authenticate"))
	}
	_, res, _ := st.do(t, "GET", strings.TrimPrefix(meta, st.srv.URL), "", "")
	issuer := st.srv.URL + "/oauth/mira/o"
	if res["resource"] != st.srv.URL+"/mcp/mira/o" || res["authorization_servers"].([]any)[0] != issuer {
		t.Fatalf("resource metadata = %v", res)
	}
	_, as, _ := st.do(t, "GET", "/.well-known/oauth-authorization-server/oauth/mira/o", "", "")
	if as["issuer"] != issuer || as["token_endpoint"] != issuer+"/token" {
		t.Fatalf("server metadata = %v", as)
	}

	client := st.register(t)
	form := st.allow(t, client)
	status, tokens := st.token(t, form)
	if status != 200 {
		t.Fatalf("token answered %d %v", status, tokens)
	}
	access := tokens["access_token"].(string)
	if got := st.send(t, "o", access); got != 200 {
		t.Fatalf("send answered %d", got)
	}
	if got := st.messages(t); len(got) != 1 || !strings.Contains(got[0], "來源：Claude") {
		t.Fatalf("messages = %v", got)
	}
	if got := st.send(t, "k", access); got != 401 {
		t.Errorf("the token opened another endpoint: %d", got)
	}
	if status, _ := st.call(t, "GET", "/api/members", access); status != 401 {
		t.Errorf("the token opened the API: %d", status)
	}
	if status, _ := st.token(t, form); status != 400 {
		t.Errorf("a spent code answered %d, want 400", status)
	}

	refresh := url.Values{"grant_type": {"refresh_token"}, "client_id": {client}, "refresh_token": {tokens["refresh_token"].(string)}}
	status, renewed := st.token(t, refresh)
	if status != 200 || st.send(t, "o", renewed["access_token"].(string)) != 200 {
		t.Fatalf("refresh answered %d %v", status, renewed)
	}
	if _, err := st.dal.wdb.Exec(`UPDATE webhook_mcp_grant SET rotated_ts = rotated_ts - 61`); err != nil {
		t.Fatal(err)
	}
	if status, _ := st.token(t, refresh); status != 400 {
		t.Errorf("the replaced refresh token still answered %d after the grace", status)
	}

	if err := st.dal.SetWebhookStatus(st.oauth.Token, WebhookStatusDisabled); err != nil {
		t.Fatal(err)
	}
	if got := st.send(t, "o", renewed["access_token"].(string)); got != 401 {
		t.Errorf("disabled endpoint answered %d, want 401", got)
	}
	if err := st.dal.DeleteWebhookEndpoint(st.oauth.Token); err != nil {
		t.Fatal(err)
	}
	var grants int
	if err := st.dal.rdb.QueryRow(`SELECT count(*) FROM webhook_mcp_grant`).Scan(&grants); err != nil || grants != 0 {
		t.Errorf("grants left after the endpoint is deleted: %d %v", grants, err)
	}
}

func TestMcpOauthRefusals(t *testing.T) {
	st := newMcpStack(t)
	client := st.register(t)
	agent, err := mintJWT("mira", "agent", 3600, st.api.keys.signingSecret(), time.Now().Unix(), "")
	if err != nil {
		t.Fatal(err)
	}
	good := st.query(client, mcpCallback)
	for name, c := range map[string]struct {
		query, token string
		want         int
	}{
		"not signed in":           {good, "none", 401},
		"a member, not the owner": {good, agent, 403},
		"another redirect":        {st.query(client, "https://evil.example/cb"), st.ownerToken(t), 400},
		"a forged client":         {st.query("e30.AAAA", mcpCallback), st.ownerToken(t), 400},
		"no PKCE":                 {strings.Replace(good, "S256", "plain", 1), st.ownerToken(t), 400},
		"another resource":        {strings.Replace(good, "%2Fmira%2Fo", "%2Fmira%2Fk", 1), st.ownerToken(t), 400},
	} {
		if status, out := st.approve(t, c.query, "allow", c.token); status != c.want || out["redirect"] != nil {
			t.Errorf("%s: %d %v, want %d", name, status, out, c.want)
		}
	}
	form := st.allow(t, client)
	form.Set("code_verifier", "wrong")
	if status, _ := st.token(t, form); status != 400 {
		t.Errorf("wrong verifier answered %d", status)
	}
	status, out := st.approve(t, good, "deny", st.ownerToken(t))
	if status != 200 || !strings.Contains(out["redirect"].(string), "error=access_denied") {
		t.Errorf("deny = %d %v", status, out)
	}
	for _, redirect := range []string{"http://evil.example/cb", "javascript:alert(1)", "https://a.example/#x"} {
		if status, _, _ := st.do(t, "POST", "/oauth/mira/o/register", "application/json", `{"redirect_uris":["`+redirect+`"]}`); status != 400 {
			t.Errorf("register took %s: %d", redirect, status)
		}
	}
}

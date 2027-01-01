package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

// lockedBuffer is a bytes.Buffer safe for the two writers runCodexSession gives
// it in a test: the sidecar itself, and the goroutine os/exec starts to copy the
// child's stderr into any writer that is not an *os.File.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// codexPipe is the App Server's stdin as a test sees it: everything the sidecar
// wrote, verbatim.
type codexPipe struct{ *bytes.Buffer }

func (codexPipe) Close() error { return nil }

// codexTestSession is a sidecar wired to in-memory pipes: `in` collects the
// JSON-RPC bytes it sends the App Server, `pane` the tmux-visible activity log,
// and `acks` the listener verdicts.
type codexTestSession struct {
	*codexSession
	in   *bytes.Buffer
	pane *bytes.Buffer
	acks *bytes.Buffer
}

func newCodexTestSession() *codexTestSession {
	in, pane, acks := &bytes.Buffer{}, &bytes.Buffer{}, &bytes.Buffer{}
	return &codexTestSession{
		codexSession: &codexSession{
			in: codexPipe{in}, out: pane, ackTo: acks,
			threadID: "th_1", effort: "medium",
		},
		in: in, pane: pane, acks: acks,
	}
}

// sent decodes every JSON-RPC message the sidecar wrote to the App Server.
func (s *codexTestSession) sent(t *testing.T) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, line := range strings.Split(strings.TrimSpace(s.in.String()), "\n") {
		if line == "" {
			continue
		}
		var msg map[string]any
		if err := json.Unmarshal([]byte(line), &msg); err != nil {
			t.Fatalf("the sidecar wrote a line that is not JSON: %q (%v)", line, err)
		}
		out = append(out, msg)
	}
	return out
}

// paneLines strips the wall-clock stamp every activity line carries so the text
// itself can be compared literally.
func (s *codexTestSession) paneLines(t *testing.T) []string {
	t.Helper()
	stamp := regexp.MustCompile(`^\d{2}:\d{2}:\d{2} \[codex\] `)
	var out []string
	for _, line := range strings.Split(strings.TrimSuffix(s.pane.String(), "\n"), "\n") {
		if line == "" {
			continue
		}
		if !stamp.MatchString(line) {
			t.Fatalf("activity line %q is not stamped `HH:MM:SS [codex] `", line)
		}
		out = append(out, stamp.ReplaceAllString(line, ""))
	}
	return out
}

func TestBuildCodexLaunchCommand(t *testing.T) {
	build := func(effort string) (string, []string) {
		var logged []string
		cmd := buildCodexLaunchCommand(
			"/usr/local/bin/ocwarden", "/opt/homebrew/bin/codex", "/Users/seth/work/ow-1",
			"/Users/seth/work/ow-1/PERSONA.md", "/Users/seth/work/ow-1/.token",
			"ow-1", "https://officraft.example", "oc-ow-1", "/tmp/oc.sock",
			"gpt-5-codex", effort,
			[][2]string{{"OC_ROLE", "builder"}, {"OC_NOTE", "it's fine"}},
			"/Users/seth/work/ow-1/.env",
			func(format string, a ...any) { logged = append(logged, fmt.Sprintf(format, a...)) },
		)
		return cmd, logged
	}

	const goldenPrefix = "cd /Users/seth/work/ow-1; " +
		"[ -f /Users/seth/work/ow-1/.env ] && . /Users/seth/work/ow-1/.env; /bin/rm -f /Users/seth/work/ow-1/.env; " +
		`export OC_TOKEN="$(/bin/cat /Users/seth/work/ow-1/.token)" ` +
		"OC_BASE=https://officraft.example OC_ID=ow-1 OC_SESSION=oc-ow-1 " +
		"OC_TMUX_SOCKET=/tmp/oc.sock OC_ROLE=builder OC_NOTE='it'\"'\"'s fine'; " +
		`export PATH=/Users/seth/work/ow-1:"$PATH"; ` +
		"exec /usr/local/bin/ocwarden codex-session " +
		"--codex-bin /opt/homebrew/bin/codex " +
		"--workdir /Users/seth/work/ow-1 " +
		"--persona /Users/seth/work/ow-1/PERSONA.md " +
		"--agent-id ow-1 --model gpt-5-codex --effort "

	const unknownEffortLog = `codex launch: effort "extreme" is not a level this warden knows; ` +
		`launching at "medium". The cockpit will keep showing "extreme", so this line is the ` +
		`only place the difference is visible — upgrade the warden if the server has grown a level.`

	t.Run("an effort this warden does not know still launches, at medium, and is announced once", func(t *testing.T) {
		got, logged := build("extreme")

		if want := goldenPrefix + "medium"; got != want {
			t.Errorf("buildCodexLaunchCommand =\n%q\nwant\n%q", got, want)
		}
		if want := []string{unknownEffortLog}; !reflect.DeepEqual(logged, want) {
			t.Errorf("diagnostics =\n%q\nwant\n%q", logged, want)
		}
	})

	t.Run("every effort this warden knows reaches the sidecar verbatim and silently", func(t *testing.T) {
		for _, tc := range []struct{ in, want string }{
			{"low", "low"},
			{"medium", "medium"},
			{"high", "high"},
			{"xhigh", "xhigh"},
			{"max", "max"},
			{"  high  ", "high"},
			{"", "medium"},
		} {
			got, logged := build(tc.in)

			if want := goldenPrefix + tc.want; got != want {
				t.Errorf("effort %q: buildCodexLaunchCommand =\n%q\nwant\n%q", tc.in, got, want)
			}
			if len(logged) != 0 {
				t.Errorf("effort %q is a level this warden knows, but it announced %q", tc.in, logged)
			}
		}
	})

	t.Run("a launch without a diagnostic channel survives an effort this warden does not know", func(t *testing.T) {
		got := buildCodexLaunchCommand(
			"/usr/local/bin/ocwarden", "/opt/homebrew/bin/codex", "/w", "/w/P.md", "/w/.token",
			"ow-2", "https://x.test", "oc-ow-2", "/tmp/s.sock", "", "extreme", nil, "", nil,
		)

		want := "cd /w; " +
			`export OC_TOKEN="$(/bin/cat /w/.token)" OC_BASE=https://x.test OC_ID=ow-2 ` +
			"OC_SESSION=oc-ow-2 OC_TMUX_SOCKET=/tmp/s.sock; " +
			`export PATH=/w:"$PATH"; ` +
			"exec /usr/local/bin/ocwarden codex-session --codex-bin /opt/homebrew/bin/codex " +
			"--workdir /w --persona /w/P.md --agent-id ow-2 --model '' --effort medium"
		if got != want {
			t.Errorf("buildCodexLaunchCommand =\n%q\nwant\n%q", got, want)
		}
	})
}

func TestNormalizeCodexEffort(t *testing.T) {
	cases := []struct {
		in    string
		want  string
		known bool
	}{
		{"low", "low", true},
		{"medium", "medium", true},
		{"high", "high", true},
		{"xhigh", "xhigh", true},
		{"max", "max", true},
		{"  high  ", "high", true},
		{"", "medium", true},
		{"   ", "medium", true},
		{"HIGH", "medium", false},
		{"extreme", "medium", false},
		{"minimal", "medium", false},
	}
	for _, tc := range cases {
		got, known := normalizeCodexEffort(tc.in)
		if got != tc.want || known != tc.known {
			t.Errorf("normalizeCodexEffort(%q) = (%q, %v), want (%q, %v)",
				tc.in, got, known, tc.want, tc.known)
		}
	}
}

func TestCodexPersonaInstruction(t *testing.T) {
	const head = "Everything after the \"---\" line below is your OffiCraft boot file, in full " +
		"(the same text as /w/PERSONA.md). It is already in your context: do not read that " +
		"file with your shell. It is your OffiCraft identity and operating context. " +
		"Never use request_user_input for normal questions; create an OffiCraft reply card instead. "
	const persona = "# 身分\n第一行\n\n# 啟動步驟（Boot Sequence）\n最後一行 `$HOME` \"q\" \\ $(x)\n"

	explicit := head + "The explicit OffiCraft launch model is gpt-5-codex. If your role's boot steps call " +
		"report_waking, pass that exact value as its model argument. Follow your role-specific " +
		"boot steps when they say not to call report_waking.\n---\n" + persona
	if got := codexPersonaInstruction("/w/PERSONA.md", persona, "gpt-5-codex"); got != explicit {
		t.Errorf("codexPersonaInstruction with an explicit model =\n%q\nwant\n%q", got, explicit)
	}

	blank := head + "The OffiCraft launch model setting is blank, so the machine's Codex default " +
		"applies. If your role's boot steps call report_waking, omit its optional model " +
		"argument; never guess or persist a model name.\n---\n" + persona
	if got := codexPersonaInstruction("/w/PERSONA.md", persona, ""); got != blank {
		t.Errorf("codexPersonaInstruction with a blank model =\n%q\nwant\n%q", got, blank)
	}
	if got := codexPersonaInstruction("/w/PERSONA.md", persona, "   "); got != blank {
		t.Errorf("codexPersonaInstruction with a whitespace model =\n%q\nwant\n%q", got, blank)
	}
}

// codexIDToken assembles a JWT-shaped id_token around a payload; the signature
// is never verified so any third segment does.
func codexIDToken(payload string) string {
	return "eyJhbGciOiJSUzI1NiJ9." +
		base64.RawURLEncoding.EncodeToString([]byte(payload)) + ".sig"
}

// The digest of "officraft-codex-account-v2:user_abc123".
const codexKeyForUserABC = "codex:0b7f6a11d109c50695fe9b42805f49d0bbeede516fc7864f03554d271ebac76b"

func TestCodexUserIDFromIDToken(t *testing.T) {
	cases := []struct{ name, token, want string }{
		{name: "empty", token: ""},
		{name: "not three segments", token: "a.b"},
		{name: "four segments", token: "a.b.c.d"},
		{name: "payload is not base64url", token: "a.!!!.c"},
		{name: "payload is not json", token: "a." + base64.RawURLEncoding.EncodeToString([]byte("nope")) + ".c"},
		{name: "payload is not an object", token: codexIDToken(`["user_abc123"]`)},
		{name: "the auth claim is missing", token: codexIDToken(`{"sub":"google-oauth2|1","email":"seth@x.test"}`)},
		{name: "the auth claim carries no user id", token: codexIDToken(
			`{"https://api.openai.com/auth":{"chatgpt_account_id":"acct_1"}}`)},
		{name: "a blank user id is no user id", token: codexIDToken(
			`{"https://api.openai.com/auth":{"chatgpt_user_id":"   "}}`)},
		{
			name: "the per-person claim",
			token: codexIDToken(`{"https://api.openai.com/auth":{"chatgpt_user_id":" user_abc123 ",` +
				`"chatgpt_account_id":"acct_shared","user_id":"user_abc123"},"sub":"google-oauth2|1"}`),
			want: "user_abc123",
		},
		{
			name:  "padded base64 is still decoded",
			token: "h." + base64.URLEncoding.EncodeToString([]byte(`{"https://api.openai.com/auth":{"chatgpt_user_id":"user_abc123"}}`)) + ".s",
			want:  "user_abc123",
		},
		{
			name:  "surrounding whitespace on the token itself",
			token: "  " + codexIDToken(`{"https://api.openai.com/auth":{"chatgpt_user_id":"user_abc123"}}`) + "\n",
			want:  "user_abc123",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := codexUserIDFromIDToken(tc.token); got != tc.want {
				t.Errorf("codexUserIDFromIDToken = %q, want %q", got, tc.want)
			}
		})
	}
}

// stageCodexAuth writes home/.codex/auth.json and returns home.
func stageCodexAuth(t *testing.T, body string) string {
	t.Helper()
	home := t.TempDir()
	if err := os.MkdirAll(filepath.Join(home, ".codex"), 0o700); err != nil {
		t.Fatalf("stage .codex: %v", err)
	}
	if err := os.WriteFile(filepath.Join(home, ".codex", "auth.json"), []byte(body), 0o600); err != nil {
		t.Fatalf("stage auth.json: %v", err)
	}
	return home
}

func TestCodexAccountKeyForHome(t *testing.T) {
	valid := `{"tokens":{"id_token":"` +
		codexIDToken(`{"https://api.openai.com/auth":{"chatgpt_user_id":"user_abc123"}}`) +
		`","account_id":"acct_shared"}}`

	t.Run("the same person hashes to the same key on any machine", func(t *testing.T) {
		one := codexAccountKeyForHome(stageCodexAuth(t, valid))
		two := codexAccountKeyForHome(stageCodexAuth(t, valid))
		if one != codexKeyForUserABC || two != codexKeyForUserABC {
			t.Errorf("codexAccountKeyForHome = %q and %q, want %q on both", one, two, codexKeyForUserABC)
		}
	})

	t.Run("a different person hashes to a different key", func(t *testing.T) {
		other := `{"tokens":{"id_token":"` +
			codexIDToken(`{"https://api.openai.com/auth":{"chatgpt_user_id":"user_zzz999"}}`) + `"}}`
		got := codexAccountKeyForHome(stageCodexAuth(t, other))
		want := "codex:d58f2de4c03c791a9ba9b513e84fd283afc887189fd752fdbbbc6c727cea0d33"
		if got != want {
			t.Errorf("codexAccountKeyForHome = %q, want %q", got, want)
		}
	})

	t.Run("every unreadable shape reports no account", func(t *testing.T) {
		cases := []struct{ name, body string }{
			{name: "auth.json is not json", body: "not json"},
			{name: "no tokens object", body: `{"other":1}`},
			{name: "no id_token", body: `{"tokens":{"account_id":"acct_shared"}}`},
			{name: "id_token is not a jwt", body: `{"tokens":{"id_token":"garbage"}}`},
			{name: "the workspace id is never a fallback", body: `{"tokens":{"id_token":"` +
				codexIDToken(`{"https://api.openai.com/auth":{"chatgpt_account_id":"acct_shared"}}`) + `"}}`},
		}
		for _, tc := range cases {
			if got := codexAccountKeyForHome(stageCodexAuth(t, tc.body)); got != "" {
				t.Errorf("%s: codexAccountKeyForHome = %q, want empty", tc.name, got)
			}
		}
	})

	t.Run("a home with no auth.json reports no account", func(t *testing.T) {
		if got := codexAccountKeyForHome(t.TempDir()); got != "" {
			t.Errorf("codexAccountKeyForHome = %q, want empty", got)
		}
	})
}

func TestCodexAccountKey(t *testing.T) {
	valid := `{"tokens":{"id_token":"` +
		codexIDToken(`{"https://api.openai.com/auth":{"chatgpt_user_id":"user_abc123"}}`) + `"}}`
	t.Setenv("HOME", stageCodexAuth(t, valid))
	if got := codexAccountKey(); got != codexKeyForUserABC {
		t.Errorf("codexAccountKey = %q, want %q", got, codexKeyForUserABC)
	}

	t.Setenv("HOME", t.TempDir())
	if got := codexAccountKey(); got != "" {
		t.Errorf("codexAccountKey on a machine with no Codex login = %q, want empty", got)
	}
}

func TestCodexSessionActivity(t *testing.T) {
	s := newCodexTestSession()

	s.activity("thread ready · booting agent")
	s.activity("context %.0f%% · compact %d", 41.4, 2)

	want := []string{"thread ready · booting agent", "context 41% · compact 2"}
	if got := s.paneLines(t); !reflect.DeepEqual(got, want) {
		t.Errorf("the pane shows %q, want %q", got, want)
	}

	quiet := &codexSession{}
	quiet.activity("nowhere to write this")
}

func TestCodexSessionSend(t *testing.T) {
	s := newCodexTestSession()

	first := s.send("initialize", map[string]any{"capabilities": map[string]any{"experimentalApi": true}})
	second := s.send("account/rateLimits/read", nil)

	if first != 1 || second != 2 {
		t.Errorf("send returned ids %d then %d, want 1 then 2", first, second)
	}
	want := []map[string]any{
		{"id": float64(1), "method": "initialize",
			"params": map[string]any{"capabilities": map[string]any{"experimentalApi": true}}},
		{"id": float64(2), "method": "account/rateLimits/read", "params": nil},
	}
	if got := s.sent(t); !reflect.DeepEqual(got, want) {
		t.Errorf("the sidecar sent %v, want %v", got, want)
	}
}

func TestCodexSessionNotify(t *testing.T) {
	s := newCodexTestSession()

	s.notify("initialized", map[string]any{})
	id := s.send("initialize", nil)

	if id != 1 {
		t.Errorf("a notification consumed request id %d; send returned %d, want 1", id-1, id)
	}
	want := []map[string]any{
		{"method": "initialized", "params": map[string]any{}},
		{"id": float64(1), "method": "initialize", "params": nil},
	}
	if got := s.sent(t); !reflect.DeepEqual(got, want) {
		t.Errorf("the sidecar sent %v, want %v", got, want)
	}
}

func TestMessageID(t *testing.T) {
	cases := []struct {
		name string
		msg  appServerMessage
		want int
	}{
		{name: "a decoded json number", msg: appServerMessage{"id": float64(7)}, want: 7},
		{name: "a native int", msg: appServerMessage{"id": 7}, want: 7},
		{name: "no id at all", msg: appServerMessage{"method": "turn/started"}},
		{name: "a string id is not a number we track", msg: appServerMessage{"id": "req-7"}},
		{name: "a null id", msg: appServerMessage{"id": nil}},
		{name: "a fractional id truncates", msg: appServerMessage{"id": 7.9}, want: 7},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := messageID(tc.msg); got != tc.want {
				t.Errorf("messageID(%v) = %d, want %d", tc.msg, got, tc.want)
			}
		})
	}
}

func TestNestedString(t *testing.T) {
	msg := map[string]any{
		"result": map[string]any{
			"thread": map[string]any{"id": "th_42", "count": float64(1)},
			"empty":  map[string]any{},
		},
	}
	cases := []struct {
		name string
		keys []string
		want string
	}{
		{name: "the whole path", keys: []string{"result", "thread", "id"}, want: "th_42"},
		{name: "no keys at all", keys: nil},
		{name: "an absent leaf", keys: []string{"result", "thread", "missing"}},
		{name: "an absent branch", keys: []string{"result", "nothing", "id"}},
		{name: "the leaf is not a string", keys: []string{"result", "thread", "count"}},
		{name: "the path stops at an object", keys: []string{"result", "empty"}},
		{name: "descending through a string", keys: []string{"result", "thread", "id", "more"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := nestedString(msg, tc.keys...); got != tc.want {
				t.Errorf("nestedString(%v) = %q, want %q", tc.keys, got, tc.want)
			}
		})
	}
}

func TestCodexSessionWaitResponse(t *testing.T) {
	t.Run("the answer to our own id, past everything else", func(t *testing.T) {
		messages := make(chan appServerMessage, 4)
		messages <- appServerMessage{"method": "turn/started", "params": map[string]any{}}
		messages <- appServerMessage{"id": float64(1), "result": map[string]any{"other": true}}
		messages <- appServerMessage{"id": float64(2), "result": map[string]any{"thread": map[string]any{"id": "th_42"}}}
		s := &codexSession{messages: messages}

		got, err := s.waitResponse(2)

		if err != nil {
			t.Fatalf("waitResponse returned %v, want no error", err)
		}
		want := appServerMessage{"id": float64(2), "result": map[string]any{"thread": map[string]any{"id": "th_42"}}}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("waitResponse returned %v, want %v", got, want)
		}
		if len(messages) != 0 {
			t.Errorf("%d message(s) left unread, want the stream drained up to the answer", len(messages))
		}
	})

	t.Run("an error response is an error", func(t *testing.T) {
		messages := make(chan appServerMessage, 1)
		messages <- appServerMessage{"id": float64(3), "error": map[string]any{
			"code": float64(-32600), "message": "thread not found"}}
		s := &codexSession{messages: messages}

		got, err := s.waitResponse(3)

		if got != nil {
			t.Errorf("waitResponse returned %v, want nil alongside the error", got)
		}
		if err == nil || err.Error() != "app-server request failed: thread not found" {
			t.Errorf("waitResponse returned error %v, want app-server request failed: thread not found", err)
		}
	})

	t.Run("a closed stream is an error", func(t *testing.T) {
		messages := make(chan appServerMessage)
		close(messages)
		s := &codexSession{messages: messages}

		got, err := s.waitResponse(1)

		if got != nil {
			t.Errorf("waitResponse returned %v, want nil alongside the error", got)
		}
		if err == nil || err.Error() != "app-server exited before responding" {
			t.Errorf("waitResponse returned error %v, want app-server exited before responding", err)
		}
	})
}

func TestCodexAppReader(t *testing.T) {
	stream := strings.Join([]string{
		`{"id":1,"result":{"ok":true}}`,
		`not json at all`,
		`123`,
		`{"method":"turn/started","params":{"turn":{"id":"t_1"}}}`,
		``,
		`{"method":"turn/completed"}`,
	}, "\n") + "\n"

	messages := codexAppReader(strings.NewReader(stream))

	var got []appServerMessage
	for msg := range messages {
		got = append(got, msg)
	}
	want := []appServerMessage{
		{"id": float64(1), "result": map[string]any{"ok": true}},
		{"method": "turn/started", "params": map[string]any{"turn": map[string]any{"id": "t_1"}}},
		{"method": "turn/completed"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("codexAppReader produced %v, want %v", got, want)
	}
}

func TestCodexDeliveryLabel(t *testing.T) {
	long := strings.Repeat("あ", 100)
	cases := []struct{ name, in, want string }{
		{name: "a short line is passed through", in: "  hello  ", want: "hello"},
		{name: "only the first line", in: "first line\nsecond line\nthird", want: "first line"},
		{name: "empty stays empty", in: "   \n  ", want: ""},
		{name: "exactly 80 runes is not truncated", in: strings.Repeat("b", 80), want: strings.Repeat("b", 80)},
		{name: "81 runes is truncated with an ellipsis", in: strings.Repeat("b", 81), want: strings.Repeat("b", 80) + "…"},
		{name: "truncation counts runes, not bytes", in: long, want: strings.Repeat("あ", 80) + "…"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := codexDeliveryLabel(tc.in); got != tc.want {
				t.Errorf("codexDeliveryLabel(%q) = %q, want %q", tc.in, got, tc.want)
			}
		})
	}
}

func TestCodexBatchToken(t *testing.T) {
	cases := []struct {
		name  string
		line  string
		token string
		ok    bool
	}{
		{name: "the marker", line: "[ocagent] listen: batch b-17", token: "b-17", ok: true},
		{name: "the listener's trailing stamp is not part of the token",
			line: "[ocagent] listen: batch b-17 [ts=2026-09-07T12:00:00 local]", token: "b-17", ok: true},
		{name: "leading whitespace", line: "   [ocagent] listen: batch b-17\t", token: "b-17", ok: true},
		{name: "a marker with no token", line: "[ocagent] listen: batch "},
		{name: "a marker with only whitespace after it", line: "[ocagent] listen: batch    "},
		{name: "another transport line", line: "[ocagent] listen: connected"},
		{name: "an ordinary chat line", line: "batch b-17"},
		{name: "empty", line: ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			token, ok := codexBatchToken(tc.line)
			if token != tc.token || ok != tc.ok {
				t.Errorf("codexBatchToken(%q) = %q, %v, want %q, %v", tc.line, token, ok, tc.token, tc.ok)
			}
		})
	}
}

func TestActionableCodexListenerLine(t *testing.T) {
	cases := []struct {
		name string
		line string
		want bool
	}{
		{name: "an OffiCraft chat event", line: "[chat] owner: 早安", want: true},
		{name: "an empty line", line: "", want: true},
		{name: "the first failure of an outage",
			line: "[ocagent] listen: disconnected — stream ended: EOF", want: true},
		{name: "back up again", line: "[ocagent] listen: connected (station oc-1)", want: true},
		{name: "the retry loop really stopped",
			line: "[ocagent] listen: giving up after 40 attempts", want: true},
		{name: "a notice with leading whitespace", line: "   [ocagent] listen: connected", want: true},
		{name: "mid-outage retry chatter", line: "[ocagent] listen: retry 3 in 8s"},
		{name: "the batch marker is protocol, not transcript", line: "[ocagent] listen: batch b-17"},
		{name: "the quiet-reconnect marker is protocol, not transcript",
			line: "[ocagent] listen: resumed [ts=1787148244.000 local]"},
		{name: "any other transport diagnostic", line: "[ocagent] listen: stream ended: EOF"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := actionableCodexListenerLine(tc.line); got != tc.want {
				t.Errorf("actionableCodexListenerLine(%q) = %v, want %v", tc.line, got, tc.want)
			}
		})
	}
}

func TestCodexListenerActions(t *testing.T) {
	cases := []struct {
		name          string
		line          string
		alreadySent   bool
		wake, forward bool
	}{
		{name: "the boot connect wakes and is not forwarded",
			line: "[ocagent] listen: connected", wake: true},
		{name: "a later connect is forwarded and wakes nothing",
			line: "[ocagent] listen: connected", alreadySent: true, forward: true},
		{name: "a disconnect is forwarded", line: "[ocagent] listen: disconnected — EOF", forward: true},
		{name: "giving up is forwarded", line: "[ocagent] listen: giving up", forward: true},
		{name: "retry chatter does neither", line: "[ocagent] listen: retry 3 in 8s"},
		{name: "the quiet-reconnect marker does neither, even before the boot connect",
			line: "[ocagent] listen: resumed"},
		{name: "an OffiCraft event is forwarded", line: "[chat] owner: 早安", forward: true},
		{name: "an OffiCraft event never wakes, even before the boot connect",
			line: "[task] ow-1 assigned", forward: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			wake, forward := codexListenerActions(tc.line, tc.alreadySent)
			if wake != tc.wake || forward != tc.forward {
				t.Errorf("codexListenerActions(%q, %v) = wake %v, forward %v, want wake %v, forward %v",
					tc.line, tc.alreadySent, wake, forward, tc.wake, tc.forward)
			}
		})
	}
}

func TestRateLimitSnapshot(t *testing.T) {
	nested := map[string]any{"primary": map[string]any{"usedPercent": float64(1)}}
	cases := []struct {
		name   string
		result map[string]any
		want   map[string]any
	}{
		{name: "the notification's nested form",
			result: map[string]any{"rateLimits": nested, "other": true}, want: nested},
		{name: "the flat form some versions answer with", result: nested, want: nested},
		{name: "a null rateLimits falls back to the result itself",
			result: map[string]any{"rateLimits": nil}, want: map[string]any{"rateLimits": nil}},
		{name: "an empty result", result: map[string]any{}, want: map[string]any{}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := rateLimitSnapshot(tc.result); !reflect.DeepEqual(got, tc.want) {
				t.Errorf("rateLimitSnapshot(%v) = %v, want %v", tc.result, got, tc.want)
			}
		})
	}
}

func TestCodexOpenYourOwnCardMessage(t *testing.T) {
	const refusal = "OffiCraft does not open reply cards on your behalf. Open it yourself with the " +
		"create_reply_card tool, then end this turn and wait for its SSE answer event. " +
		"linked_task is required: send {\"task_id\": ..., \"step_id\": ...} for the step this " +
		"question is about, or null if it is not about a task (add about_task_id to name a task " +
		"you do not execute)."

	cases := []struct {
		name     string
		question map[string]any
		want     string
	}{
		{name: "an ordinary question", question: map[string]any{"id": "q1"}, want: refusal},
		{name: "isSecret false", question: map[string]any{"isSecret": false}, want: refusal},
		{name: "isSecret is not a bool", question: map[string]any{"isSecret": "yes"}, want: refusal},
		{
			name:     "a credential ask carries the do-not-paste warning",
			question: map[string]any{"id": "q1", "isSecret": true},
			want:     refusal + " This is a request for secret data: open a reply card of type `secret`, and do not paste the secret into an ordinary card or message.",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := codexOpenYourOwnCardMessage(tc.question); got != tc.want {
				t.Errorf("codexOpenYourOwnCardMessage(%v) =\n%q\nwant\n%q", tc.question, got, tc.want)
			}
		})
	}
}

func TestCodexSessionStartTurn(t *testing.T) {
	s := newCodexTestSession()
	s.effort = "high"
	batch := &codexBatch{token: "b-1"}

	s.startTurn("開始。", batch)

	want := []map[string]any{{
		"id": float64(1), "method": "turn/start",
		"params": map[string]any{
			"threadId": "th_1", "effort": "high",
			"input": []any{map[string]any{"type": "text", "text": "開始。"}},
		},
	}}
	if got := s.sent(t); !reflect.DeepEqual(got, want) {
		t.Errorf("startTurn sent %v, want %v", got, want)
	}
	if got, want := s.paneLines(t), []string{"turn started"}; !reflect.DeepEqual(got, want) {
		t.Errorf("the pane shows %q, want %q", got, want)
	}
	if d := s.pending[1]; d == nil || d.method != "turn/start" || d.text != "開始。" || d.batch != batch {
		t.Errorf("startTurn registered %+v as request 1, want a turn/start carrying the text and batch", d)
	}
	if batch.outstanding != 1 {
		t.Errorf("the batch counts %d outstanding deliveries, want 1", batch.outstanding)
	}
	if s.acks.Len() != 0 {
		t.Errorf("startTurn wrote %q to the listener, want nothing yet", s.acks.String())
	}
}

func TestCodexSessionSteerOrStart(t *testing.T) {
	t.Run("a live turn is steered", func(t *testing.T) {
		s := newCodexTestSession()
		s.active, s.turnID = true, "t_9"
		batch := &codexBatch{}

		s.steerOrStart("  [chat] owner: 早安  ", batch)

		want := []map[string]any{{
			"id": float64(1), "method": "turn/steer",
			"params": map[string]any{
				"threadId": "th_1", "expectedTurnId": "t_9",
				"input": []any{map[string]any{"type": "text", "text": "  [chat] owner: 早安  "}},
			},
		}}
		if got := s.sent(t); !reflect.DeepEqual(got, want) {
			t.Errorf("steerOrStart sent %v, want %v", got, want)
		}
		if got, want := s.paneLines(t), []string{"turn steered by OffiCraft event"}; !reflect.DeepEqual(got, want) {
			t.Errorf("the pane shows %q, want %q", got, want)
		}
		if d := s.pending[1]; d == nil || d.method != "turn/steer" || d.text != "  [chat] owner: 早安  " {
			t.Errorf("steerOrStart registered %+v, want a turn/steer carrying the exact text", d)
		}
		if batch.outstanding != 1 {
			t.Errorf("the batch counts %d outstanding deliveries, want 1", batch.outstanding)
		}
	})

	t.Run("an idle session opens a fresh turn instead", func(t *testing.T) {
		s := newCodexTestSession()
		s.active, s.turnID = false, "t_9"

		s.steerOrStart("[chat] owner: 早安", nil)

		got := s.sent(t)
		if len(got) != 1 || got[0]["method"] != "turn/start" {
			t.Fatalf("steerOrStart sent %v, want a single turn/start", got)
		}
		if got, want := s.paneLines(t), []string{"turn started"}; !reflect.DeepEqual(got, want) {
			t.Errorf("the pane shows %q, want %q", got, want)
		}
	})

	t.Run("an active turn with no id opens a fresh turn", func(t *testing.T) {
		s := newCodexTestSession()
		s.active, s.turnID = true, ""

		s.steerOrStart("[chat] owner: 早安", nil)

		got := s.sent(t)
		if len(got) != 1 || got[0]["method"] != "turn/start" {
			t.Fatalf("steerOrStart sent %v, want a single turn/start", got)
		}
	})

	t.Run("blank text is not a delivery", func(t *testing.T) {
		s := newCodexTestSession()
		s.active, s.turnID = true, "t_9"
		batch := &codexBatch{}

		s.steerOrStart("   \n\t ", batch)

		if s.in.Len() != 0 || s.pane.Len() != 0 {
			t.Errorf("blank text sent %q and logged %q, want neither", s.in.String(), s.pane.String())
		}
		if len(s.pending) != 0 || batch.outstanding != 0 {
			t.Errorf("blank text registered %d pending deliveries (batch %d), want 0",
				len(s.pending), batch.outstanding)
		}
	})
	t.Run("messages arriving before turn started are delivered in order and acknowledged only after every delivery", func(t *testing.T) {
		s := newCodexTestSession()
		batch := s.currentBatch()
		s.steerOrStart("first\n  last", batch)
		s.steerOrStart("second", batch)
		s.steerOrStart("third", batch)
		s.closeBatch("b-1")
		if got := s.sent(t); len(got) != 1 || got[0]["method"] != "turn/start" {
			t.Fatalf("before started: %v", got)
		}
		if s.acks.Len() != 0 {
			t.Fatalf("premature ack: %q", s.acks.String())
		}
		s.active, s.turnID = true, "live"
		s.confirmStartedTurn()
		want := []map[string]any{
			{"id": float64(1), "method": "turn/start", "params": map[string]any{"threadId": "th_1", "effort": "medium", "input": []any{map[string]any{"type": "text", "text": "first\n  last"}}}},
			{"id": float64(2), "method": "turn/steer", "params": map[string]any{"threadId": "th_1", "expectedTurnId": "live", "input": []any{map[string]any{"type": "text", "text": "second"}}}},
			{"id": float64(3), "method": "turn/steer", "params": map[string]any{"threadId": "th_1", "expectedTurnId": "live", "input": []any{map[string]any{"type": "text", "text": "third"}}}},
		}
		if got := s.sent(t); !reflect.DeepEqual(got, want) {
			t.Fatalf("sent = %v, want %v", got, want)
		}
		s.resolveResponse(2, appServerMessage{"result": map[string]any{}})
		if s.acks.Len() != 0 {
			t.Fatalf("premature ack: %q", s.acks.String())
		}
		s.resolveResponse(3, appServerMessage{"result": map[string]any{}})
		if s.acks.String() != "ack b-1\n" {
			t.Fatalf("acks = %q", s.acks.String())
		}
	})

}

func TestCodexSessionTrack(t *testing.T) {
	s := newCodexTestSession()
	batch := &codexBatch{}
	steer := &codexDelivery{method: "turn/steer", text: "hi", batch: batch}

	s.track(0, &codexDelivery{method: "turn/start", text: "dropped", batch: batch})
	s.track(4, steer)

	want := map[int]*codexDelivery{4: steer}
	if !reflect.DeepEqual(s.pending, want) {
		t.Errorf("pending = %v, want only request 4", s.pending)
	}
	if batch.outstanding != 1 {
		t.Errorf("the batch counts %d outstanding deliveries, want 1 (the unsent request must not count)",
			batch.outstanding)
	}
}

func TestCodexSessionResolveResponse(t *testing.T) {
	t.Run("a delivered turn acks its closed batch", func(t *testing.T) {
		s := newCodexTestSession()
		batch := s.currentBatch()
		s.startTurn("[chat] owner: 早安", batch)
		s.closeBatch("b-1")
		s.pane.Reset()

		s.resolveResponse(1, appServerMessage{"id": float64(1), "result": map[string]any{}})

		if got, want := s.paneLines(t), []string{"delivered to the conversation: [chat] owner: 早安"}; !reflect.DeepEqual(got, want) {
			t.Errorf("the pane shows %q, want %q", got, want)
		}
		if got, want := s.acks.String(), "ack b-1\n"; got != want {
			t.Errorf("the listener was told %q, want %q", got, want)
		}
		if len(s.pending) != 0 {
			t.Errorf("%d delivery/deliveries still pending, want 0", len(s.pending))
		}
	})

	t.Run("a rejected steer retries the complete text once as a new turn", func(t *testing.T) {
		s := newCodexTestSession()
		s.active, s.turnID = true, "live"
		s.steerOrStart("first\n  last", s.currentBatch())
		s.closeBatch("b-1")
		s.resolveResponse(1, appServerMessage{"error": map[string]any{"message": "expectedTurnId is stale"}})
		want := []map[string]any{
			{"id": float64(1), "method": "turn/steer", "params": map[string]any{"threadId": "th_1", "expectedTurnId": "live", "input": []any{map[string]any{"type": "text", "text": "first\n  last"}}}},
			{"id": float64(2), "method": "turn/start", "params": map[string]any{"threadId": "th_1", "effort": "medium", "input": []any{map[string]any{"type": "text", "text": "first\n  last"}}}},
		}
		if got := s.sent(t); !reflect.DeepEqual(got, want) {
			t.Fatalf("sent=%v, want=%v", got, want)
		}
		if s.acks.Len() != 0 {
			t.Fatalf("premature ack: %q", s.acks.String())
		}
		s.resolveResponse(2, appServerMessage{"error": map[string]any{"message": "thread is busy"}})
		if got := s.sent(t); !reflect.DeepEqual(got, want) {
			t.Fatalf("retried more than once: %v", got)
		}
		if got := s.acks.String(); got != "nack b-1\n" {
			t.Fatalf("acks=%q", got)
		}
		s.steerOrStart("next", s.currentBatch())
		if got := s.sent(t); len(got) != 3 || got[2]["method"] != "turn/steer" || got[2]["params"].(map[string]any)["expectedTurnId"] != "live" {
			t.Fatalf("after rejected retry: %v", got)
		}
	})

	t.Run("rejected steers wait behind the starting turn and each retry is delivered once", func(t *testing.T) {
		s := newCodexTestSession()
		s.active, s.turnID = true, "old"
		batch := s.currentBatch()
		s.steerOrStart("first", batch)
		s.steerOrStart("second\n  last", batch)
		s.closeBatch("b-2")
		s.resolveResponse(1, appServerMessage{"error": map[string]any{"message": "stale"}})
		s.resolveResponse(2, appServerMessage{"error": map[string]any{"message": "stale"}})
		if got := s.sent(t); len(got) != 3 || got[2]["method"] != "turn/start" {
			t.Fatalf("before retry lands: %v", got)
		}
		if s.acks.Len() != 0 {
			t.Fatalf("premature ack: %q", s.acks.String())
		}
		s.steerOrStart("third", batch)
		s.resolveResponse(3, appServerMessage{"result": map[string]any{"turn": map[string]any{"id": "new"}}})
		want := []map[string]any{
			{"id": float64(1), "method": "turn/steer", "params": map[string]any{"threadId": "th_1", "expectedTurnId": "old", "input": []any{map[string]any{"type": "text", "text": "first"}}}},
			{"id": float64(2), "method": "turn/steer", "params": map[string]any{"threadId": "th_1", "expectedTurnId": "old", "input": []any{map[string]any{"type": "text", "text": "second\n  last"}}}},
			{"id": float64(3), "method": "turn/start", "params": map[string]any{"threadId": "th_1", "effort": "medium", "input": []any{map[string]any{"type": "text", "text": "first"}}}},
			{"id": float64(4), "method": "turn/start", "params": map[string]any{"threadId": "th_1", "effort": "medium", "input": []any{map[string]any{"type": "text", "text": "second\n  last"}}}},
		}
		if got := s.sent(t); !reflect.DeepEqual(got, want) {
			t.Fatalf("sent=%v, want=%v", got, want)
		}
		s.resolveResponse(4, appServerMessage{"error": map[string]any{"message": "busy"}})
		want = append(want, map[string]any{"id": float64(5), "method": "turn/steer", "params": map[string]any{"threadId": "th_1", "expectedTurnId": "new", "input": []any{map[string]any{"type": "text", "text": "third"}}}})
		if got := s.sent(t); !reflect.DeepEqual(got, want) {
			t.Fatalf("sent=%v, want=%v", got, want)
		}
		if s.acks.Len() != 0 {
			t.Fatalf("premature ack: %q", s.acks.String())
		}
		s.resolveResponse(5, appServerMessage{"result": map[string]any{}})
		if got := s.acks.String(); got != "nack b-2\n" {
			t.Fatalf("acks=%q", got)
		}
	})

	t.Run("a refused turn/start nacks the whole batch", func(t *testing.T) {
		s := newCodexTestSession()
		batch := s.currentBatch()
		s.startTurn(strings.Repeat("あ", 100), batch)
		s.closeBatch("b-1")
		s.in.Reset()
		s.pane.Reset()

		s.resolveResponse(1, appServerMessage{"id": float64(1),
			"error": map[string]any{"message": "thread is busy"}})

		if s.in.Len() != 0 {
			t.Errorf("a refused turn/start re-sent %q, want no retry", s.in.String())
		}
		wantPane := []string{
			"⚠️ could not deliver (thread is busy): " + strings.Repeat("あ", 80) + "… — this content did not reach the member's conversation; " +
				"the member will not know anyone said it",
			"batch b-1 could not be delivered to the conversation — told the listener not to mark it read; the next round will reprint it",
		}
		if got := s.paneLines(t); !reflect.DeepEqual(got, wantPane) {
			t.Errorf("the pane shows %q, want %q", got, wantPane)
		}
		if got, want := s.acks.String(), "nack b-1\n"; got != want {
			t.Errorf("the listener was told %q, want %q", got, want)
		}
	})

	t.Run("one failure nacks a group that also delivered", func(t *testing.T) {
		s := newCodexTestSession()
		batch := s.currentBatch()
		s.startTurn("first", batch)
		s.startTurn("second", batch)
		s.closeBatch("b-2")

		s.resolveResponse(1, appServerMessage{"id": float64(1), "result": map[string]any{"turn": map[string]any{"id": "live"}}})
		want := []map[string]any{
			{"id": float64(1), "method": "turn/start", "params": map[string]any{"threadId": "th_1", "effort": "medium", "input": []any{map[string]any{"type": "text", "text": "first"}}}},
			{"id": float64(2), "method": "turn/steer", "params": map[string]any{"threadId": "th_1", "expectedTurnId": "live", "input": []any{map[string]any{"type": "text", "text": "second"}}}},
		}
		if got := s.sent(t); !reflect.DeepEqual(got, want) {
			t.Fatalf("sent=%v, want=%v", got, want)
		}
		if s.acks.Len() != 0 {
			t.Errorf("the listener was told %q with a delivery still open, want nothing", s.acks.String())
		}
		s.resolveResponse(2, appServerMessage{"id": float64(2),
			"error": map[string]any{"message": "thread is busy"}})
		s.resolveResponse(3, appServerMessage{"error": map[string]any{"message": "thread is busy"}})

		if got, want := s.acks.String(), "nack b-2\n"; got != want {
			t.Errorf("the listener was told %q, want %q", got, want)
		}
	})

	t.Run("a response to an id nobody tracks is skipped", func(t *testing.T) {
		s := newCodexTestSession()
		batch := s.currentBatch()
		s.startTurn("[chat] owner: 早安", batch)
		s.closeBatch("b-1")
		s.pane.Reset()

		s.resolveResponse(99, appServerMessage{"id": float64(99), "result": map[string]any{}})
		s.resolveResponse(99, appServerMessage{"id": float64(99),
			"error": map[string]any{"message": "boom"}})

		if s.pane.Len() != 0 || s.acks.Len() != 0 {
			t.Errorf("an untracked response logged %q and told the listener %q, want neither",
				s.pane.String(), s.acks.String())
		}
		if len(s.pending) != 1 || batch.outstanding != 1 {
			t.Errorf("pending=%d batch.outstanding=%d, want 1 and 1", len(s.pending), batch.outstanding)
		}
	})
	t.Run("a rejected start releases the next complete message and keeps batch verdicts separate", func(t *testing.T) {
		s := newCodexTestSession()
		s.steerOrStart("first", s.currentBatch())
		s.closeBatch("first-batch")
		s.steerOrStart("second\n  last", s.currentBatch())
		s.closeBatch("second-batch")
		s.resolveResponse(1, appServerMessage{"error": map[string]any{"message": "refused"}})
		if got := s.acks.String(); got != "nack first-batch\n" {
			t.Fatalf("acks=%q", got)
		}
		want := []map[string]any{
			{"id": float64(1), "method": "turn/start", "params": map[string]any{"threadId": "th_1", "effort": "medium", "input": []any{map[string]any{"type": "text", "text": "first"}}}},
			{"id": float64(2), "method": "turn/start", "params": map[string]any{"threadId": "th_1", "effort": "medium", "input": []any{map[string]any{"type": "text", "text": "second\n  last"}}}},
		}
		if got := s.sent(t); !reflect.DeepEqual(got, want) {
			t.Fatalf("sent=%v, want=%v", got, want)
		}
		s.resolveResponse(2, appServerMessage{"result": map[string]any{"turn": map[string]any{"id": "live"}}})
		if got := s.acks.String(); got != "nack first-batch\nack second-batch\n" {
			t.Fatalf("acks=%q", got)
		}
	})

	t.Run("a sub-agent wake's response leaves the main thread's delivery state alone", func(t *testing.T) {
		s := newCodexTestSession()
		s.subagentParent = map[string]string{"th_grand": "th_mid"}
		s.steerOrStart("[chat] owner: 早安", s.currentBatch())
		s.closeBatch("b-1")
		s.handleTurnCompleted(map[string]any{"threadId": "th_grand", "turn": map[string]any{"id": "t_grand", "status": "completed"}})

		s.resolveResponse(2, appServerMessage{"id": float64(2), "result": map[string]any{"turn": map[string]any{"id": "t_mid"}}})

		if s.active || s.turnID != "" || !s.starting {
			t.Errorf("active=%v turnID=%q starting=%v, want the main thread still starting its own turn", s.active, s.turnID, s.starting)
		}
		if len(s.pending) != 1 || s.pending[1] == nil || s.pending[1].text != "[chat] owner: 早安" {
			t.Errorf("pending = %v, want only the main thread's turn/start", s.pending)
		}
		if s.acks.Len() != 0 {
			t.Errorf("the listener was told %q, want nothing yet", s.acks.String())
		}

		s.resolveResponse(1, appServerMessage{"id": float64(1), "result": map[string]any{"turn": map[string]any{"id": "t_main"}}})

		if !s.active || s.turnID != "t_main" || s.starting {
			t.Errorf("active=%v turnID=%q starting=%v, want the main turn live as t_main", s.active, s.turnID, s.starting)
		}
		if got, want := s.acks.String(), "ack b-1\n"; got != want {
			t.Errorf("the listener was told %q, want %q", got, want)
		}
	})

	t.Run("a refused sub-agent wake is reported and dropped, and the next child's end tries again", func(t *testing.T) {
		s := newCodexTestSession()
		s.subagentParent = map[string]string{"th_grand": "th_mid"}
		grandDone := map[string]any{"threadId": "th_grand", "turn": map[string]any{"id": "t_grand", "status": "completed"}}
		s.handleTurnCompleted(grandDone)
		s.pane.Reset()

		s.resolveResponse(1, appServerMessage{"id": float64(1), "error": map[string]any{"message": "thread not found: th_mid"}})

		wake := func(id float64) map[string]any {
			return map[string]any{"id": id, "method": "turn/start", "params": map[string]any{
				"threadId": "th_mid",
				"input": []any{map[string]any{"type": "text",
					"text": "[OffiCraft sidecar] A sub-agent you started has finished, and its result is already in the conversation; continue your work from its result."}},
			}}
		}
		if got, want := s.sent(t), []map[string]any{wake(1)}; !reflect.DeepEqual(got, want) {
			t.Fatalf("sent %v, want no retry of %v", got, want)
		}
		if got, want := s.paneLines(t), []string{
			"⚠️ could not wake sub-agent th_mid (thread not found: th_mid) — it will see the results of the sub-agents under it only on its next turn",
		}; !reflect.DeepEqual(got, want) {
			t.Errorf("the pane shows %q, want %q", got, want)
		}
		if s.active || s.starting || len(s.pending) != 0 || s.acks.Len() != 0 {
			t.Errorf("active=%v starting=%v pending=%v acks=%q, want the main thread untouched",
				s.active, s.starting, s.pending, s.acks.String())
		}

		s.handleTurnCompleted(grandDone)

		if got, want := s.sent(t), []map[string]any{wake(1), wake(2)}; !reflect.DeepEqual(got, want) {
			t.Errorf("sent %v, want %v", got, want)
		}
	})

	t.Run("an accepted sub-agent wake still holds off a second wake until its turn starts", func(t *testing.T) {
		s := newCodexTestSession()
		s.subagentParent = map[string]string{"th_grand": "th_mid", "th_grand2": "th_mid"}
		s.handleTurnCompleted(map[string]any{"threadId": "th_grand", "turn": map[string]any{"id": "t_grand", "status": "completed"}})

		s.resolveResponse(1, appServerMessage{"id": float64(1), "result": map[string]any{"turn": map[string]any{"id": "t_mid"}}})
		s.handleTurnCompleted(map[string]any{"threadId": "th_grand2", "turn": map[string]any{"id": "t_grand2", "status": "completed"}})

		want := []map[string]any{{"id": float64(1), "method": "turn/start", "params": map[string]any{
			"threadId": "th_mid",
			"input": []any{map[string]any{"type": "text",
				"text": "[OffiCraft sidecar] A sub-agent you started has finished, and its result is already in the conversation; continue your work from its result."}},
		}}}
		if got := s.sent(t); !reflect.DeepEqual(got, want) {
			t.Errorf("sent %v, want %v", got, want)
		}
	})

	t.Run("a refused main-thread wake is reported and dropped, and the next child's end tries again", func(t *testing.T) {
		s := newCodexTestSession()
		s.handleTurnCompleted(map[string]any{"threadId": "th_a", "turn": map[string]any{"id": "t_a", "status": "completed"}})
		s.pane.Reset()

		s.resolveResponse(1, appServerMessage{"id": float64(1), "error": map[string]any{"message": "thread is busy"}})

		const text = "[OffiCraft sidecar] A sub-agent you started has finished, and its result is already in the conversation; continue your work from its result."
		if got, want := s.paneLines(t), []string{
			"⚠️ could not deliver (thread is busy): " + string([]rune(text)[:80]) + "… — this content did not reach the member's conversation; the member will not know anyone said it",
		}; !reflect.DeepEqual(got, want) {
			t.Errorf("the pane shows %q, want %q", got, want)
		}
		if s.starting || len(s.pending) != 0 || s.acks.Len() != 0 {
			t.Errorf("starting=%v pending=%v acks=%q, want the refused wake settled and no listener verdict",
				s.starting, s.pending, s.acks.String())
		}

		s.handleTurnCompleted(map[string]any{"threadId": "th_b", "turn": map[string]any{"id": "t_b", "status": "completed"}})

		wake := func(id float64) map[string]any {
			return map[string]any{"id": id, "method": "turn/start", "params": map[string]any{
				"threadId": "th_1", "effort": "medium",
				"input": []any{map[string]any{"type": "text", "text": text}},
			}}
		}
		if got, want := s.sent(t), []map[string]any{wake(1), wake(2)}; !reflect.DeepEqual(got, want) {
			t.Errorf("sent %v, want %v", got, want)
		}
	})

	t.Run("a refused notice about an idle v2 parent is reported, and that parent's next finished child is reported again", func(t *testing.T) {
		interceptCodexPosts(t, http.StatusOK, nil)
		s := newCodexTestSession()
		item := func(on, agent, path string) map[string]any {
			return map[string]any{"threadId": on, "item": map[string]any{
				"type": "subAgentActivity", "kind": "started", "agentThreadId": agent, "agentPath": path}}
		}
		s.trackActivity("item/completed", item("th_1", "th_mid", "/root/mid"))
		s.trackActivity("item/completed", item("th_mid", "th_grand", "/root/mid/grand"))
		s.trackActivity("item/completed", item("th_mid", "th_grand2", "/root/mid/grand2"))
		s.handleTurnCompleted(map[string]any{"threadId": "th_grand", "turn": map[string]any{"id": "t_grand", "status": "completed"}})
		s.pane.Reset()

		s.resolveResponse(1, appServerMessage{"id": float64(1), "error": map[string]any{"message": "thread is busy"}})

		if got, want := s.paneLines(t), []string{
			"⚠️ could not deliver (thread is busy): [OffiCraft sidecar] sub-agent /root/mid/grand, started by sub-agent /root/mid, h…" +
				" — this content did not reach the member's conversation; the member will not know anyone said it",
		}; !reflect.DeepEqual(got, want) {
			t.Errorf("the pane shows %q, want %q", got, want)
		}

		s.handleTurnCompleted(map[string]any{"threadId": "th_grand2", "turn": map[string]any{"id": "t_grand2", "status": "completed"}})

		notice := func(id float64, text string) map[string]any {
			return map[string]any{"id": id, "method": "turn/start", "params": map[string]any{
				"threadId": "th_1", "effort": "medium",
				"input": []any{map[string]any{"type": "text", "text": text}},
			}}
		}
		want := []map[string]any{
			notice(1, "[OffiCraft sidecar] sub-agent /root/mid/grand, started by sub-agent /root/mid, has finished and its result was sent to /root/mid, "+
				"but /root/mid is idle right now and will not read it on its own; when it needs to carry on from there, use followup_task to tell /root/mid to continue."),
			notice(2, "[OffiCraft sidecar] sub-agent /root/mid/grand2, started by sub-agent /root/mid, has finished and its result was sent to /root/mid, "+
				"but /root/mid is idle right now and will not read it on its own; when it needs to carry on from there, use followup_task to tell /root/mid to continue."),
		}
		if got := s.sent(t); !reflect.DeepEqual(got, want) {
			t.Errorf("sent %v, want %v", got, want)
		}
	})

}

func TestCodexSessionConfirmStartedTurn(t *testing.T) {
	t.Run("the started delivery is confirmed and waiting messages steer the known turn", func(t *testing.T) {
		s := newCodexTestSession()
		batch := s.currentBatch()
		s.active, s.turnID = true, "t_9"
		s.steerOrStart("steered", batch)
		s.active = false
		s.startTurn("older", batch)
		s.startTurn("newer", batch)
		s.closeBatch("b-1")
		s.pane.Reset()

		s.active, s.turnID = true, "t_new"
		s.confirmStartedTurn()

		if got, want := s.paneLines(t), []string{"delivered to the conversation: older", "turn steered by OffiCraft event"}; !reflect.DeepEqual(got, want) {
			t.Errorf("the pane shows %q, want %q", got, want)
		}
		if _, still := s.pending[2]; still {
			t.Error("the confirmed turn/start is still pending")
		}
		if len(s.pending) != 2 || s.pending[1].method != "turn/steer" || s.pending[3].method != "turn/steer" || s.pending[3].text != "newer" {
			t.Errorf("pending = %v, want the earlier turn/steer and the newly steered waiting message", s.pending)
		}
		if batch.outstanding != 2 {
			t.Errorf("the batch counts %d outstanding deliveries, want 2", batch.outstanding)
		}
		if s.acks.Len() != 0 {
			t.Errorf("the listener was told %q with deliveries still open, want nothing", s.acks.String())
		}
	})

	t.Run("nothing pending is a no-op", func(t *testing.T) {
		s := newCodexTestSession()

		s.confirmStartedTurn()

		if s.pane.Len() != 0 || s.acks.Len() != 0 {
			t.Errorf("confirmStartedTurn logged %q and told the listener %q, want neither",
				s.pane.String(), s.acks.String())
		}
	})

	t.Run("a turn/started never confirms a turn/steer", func(t *testing.T) {
		s := newCodexTestSession()
		s.active, s.turnID = true, "t_9"
		s.steerOrStart("steered", nil)
		s.pane.Reset()

		s.confirmStartedTurn()

		if s.pane.Len() != 0 {
			t.Errorf("confirmStartedTurn logged %q, want nothing", s.pane.String())
		}
		if len(s.pending) != 1 {
			t.Errorf("pending = %v, want the turn/steer left alone", s.pending)
		}
	})
}

func TestCodexSessionCloseBatch(t *testing.T) {
	t.Run("a marker that closed an empty window is acked at once", func(t *testing.T) {
		s := newCodexTestSession()

		s.closeBatch("b-1")

		if got, want := s.acks.String(), "ack b-1\n"; got != want {
			t.Errorf("the listener was told %q, want %q", got, want)
		}
		if s.batch != nil {
			t.Errorf("the closed batch is still current: %+v", *s.batch)
		}
	})

	t.Run("a marker with a delivery still in flight waits", func(t *testing.T) {
		s := newCodexTestSession()
		s.startTurn("[chat] owner: 早安", s.currentBatch())

		s.closeBatch("b-1")

		if s.acks.Len() != 0 {
			t.Errorf("the listener was told %q before the delivery landed, want nothing", s.acks.String())
		}
		if s.batch != nil {
			t.Errorf("the closed batch is still current: %+v", *s.batch)
		}

		s.resolveResponse(1, appServerMessage{"id": float64(1), "result": map[string]any{}})
		if got, want := s.acks.String(), "ack b-1\n"; got != want {
			t.Errorf("the listener was told %q, want %q", got, want)
		}
	})

	t.Run("the next window is a new group", func(t *testing.T) {
		s := newCodexTestSession()
		first := s.currentBatch()
		s.closeBatch("b-1")
		second := s.currentBatch()

		if first == second {
			t.Error("the second window joined the already-closed batch")
		}
		s.startTurn("later", second)
		s.closeBatch("b-2")
		s.resolveResponse(1, appServerMessage{"id": float64(1), "result": map[string]any{}})
		if got, want := s.acks.String(), "ack b-1\nack b-2\n"; got != want {
			t.Errorf("the listener was told %q, want %q", got, want)
		}
	})
}

func TestCodexSessionSettleBatch(t *testing.T) {
	t.Run("only a closed, quiet, unanswered group produces a verdict", func(t *testing.T) {
		cases := []struct {
			name  string
			group *codexBatch
			want  string
		}{
			{name: "no group at all"},
			{name: "still open", group: &codexBatch{token: "b-1"}},
			{name: "still waiting on a delivery",
				group: &codexBatch{token: "b-1", closed: true, outstanding: 1}},
			{name: "already answered",
				group: &codexBatch{token: "b-1", closed: true, answered: true}},
			{name: "closed and quiet", group: &codexBatch{token: "b-1", closed: true}, want: "ack b-1\n"},
			{name: "closed, quiet and failed",
				group: &codexBatch{token: "b-1", closed: true, failed: true}, want: "nack b-1\n"},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				s := newCodexTestSession()

				s.settleBatch(tc.group)

				if got := s.acks.String(); got != tc.want {
					t.Errorf("the listener was told %q, want %q", got, tc.want)
				}
			})
		}
	})

	t.Run("the verdict is written once", func(t *testing.T) {
		s := newCodexTestSession()
		group := &codexBatch{token: "b-1", closed: true}

		s.settleBatch(group)
		s.settleBatch(group)

		if got, want := s.acks.String(), "ack b-1\n"; got != want {
			t.Errorf("the listener was told %q, want %q", got, want)
		}
	})

	t.Run("with no listener the verdict is dropped, and the group stays answered", func(t *testing.T) {
		s := newCodexTestSession()
		s.ackTo = nil
		group := &codexBatch{token: "b-1", closed: true, failed: true}

		s.settleBatch(group)

		if !group.answered {
			t.Error("the group is not marked answered, so a later settle would write a second verdict")
		}
		wantPane := []string{"batch b-1 could not be delivered to the conversation — told the listener not to mark it read; the next round will reprint it"}
		if got := s.paneLines(t); !reflect.DeepEqual(got, wantPane) {
			t.Errorf("the pane shows %q, want %q", got, wantPane)
		}
	})
}

func TestCodexSessionOpenListenerTurn(t *testing.T) {
	t.Run("the post-boot wake announces itself as the wake", func(t *testing.T) {
		s := newCodexTestSession()

		s.openListenerTurn(codexPostBootWake)

		want := []map[string]any{{
			"id": float64(1), "method": "turn/start",
			"params": map[string]any{
				"threadId": "th_1", "effort": "medium",
				"input": []any{map[string]any{"type": "text", "text": codexPostBootWake}},
			},
		}}
		if got := s.sent(t); !reflect.DeepEqual(got, want) {
			t.Errorf("openListenerTurn sent %v, want %v", got, want)
		}
		wantPane := []string{"waking the session now that SSE is up", "turn started"}
		if got := s.paneLines(t); !reflect.DeepEqual(got, wantPane) {
			t.Errorf("the pane shows %q, want %q", got, wantPane)
		}
	})

	t.Run("everything else is announced as an OffiCraft event", func(t *testing.T) {
		s := newCodexTestSession()

		s.openListenerTurn("[chat] owner: 早安")

		wantPane := []string{"OffiCraft event: [chat] owner: 早安", "turn started"}
		if got := s.paneLines(t); !reflect.DeepEqual(got, wantPane) {
			t.Errorf("the pane shows %q, want %q", got, wantPane)
		}
	})

	t.Run("every message since the last marker joins one group", func(t *testing.T) {
		s := newCodexTestSession()

		s.openListenerTurn("[chat] owner: 早安")
		s.openListenerTurn("[task] ow-1 assigned")
		group := s.batch
		s.closeBatch("b-3")

		if group == nil || group.outstanding != 2 {
			t.Fatalf("the group is %+v, want both deliveries counted into one batch", group)
		}
		if s.acks.Len() != 0 {
			t.Errorf("the listener was told %q before both landed, want nothing", s.acks.String())
		}
		s.resolveResponse(1, appServerMessage{"id": float64(1), "result": map[string]any{"turn": map[string]any{"id": "live"}}})
		s.resolveResponse(2, appServerMessage{"id": float64(2), "result": map[string]any{}})
		if got, want := s.acks.String(), "ack b-3\n"; got != want {
			t.Errorf("the listener was told %q, want %q", got, want)
		}
	})
}

func TestCodexListenerStateHandleListenerLine(t *testing.T) {
	type effects struct {
		connects int
		turns    []string
		batches  []string
	}
	run := func(state *codexListenerState, lines ...string) effects {
		var got effects
		for _, line := range lines {
			raw, err := json.Marshal(map[string]string{"text": line})
			if err != nil {
				t.Fatal(err)
			}
			state.handleListenerLine(string(raw),
				func() { got.connects++ },
				func(text string) { got.turns = append(got.turns, text) },
				func(token string) { got.batches = append(got.batches, token) })
		}
		return got
	}

	t.Run("the boot connect wakes once and reports the connection", func(t *testing.T) {
		state := &codexListenerState{}

		got := run(state, "[ocagent] listen: connected (station oc-1)")

		want := effects{connects: 1, turns: []string{codexPostBootWake}}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("the line produced %+v, want %+v", got, want)
		}
		if !state.wakeSent {
			t.Error("the wake flag was not written, so the next reconnect would wake again")
		}
	})

	t.Run("a reconnect reports the connection and is forwarded as a notice", func(t *testing.T) {
		state := &codexListenerState{wakeSent: true}

		got := run(state, "[ocagent] listen: connected (station oc-2)")

		want := effects{connects: 1, turns: []string{"[ocagent] listen: connected (station oc-2)"}}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("the line produced %+v, want %+v", got, want)
		}
	})

	t.Run("a whole session in order", func(t *testing.T) {
		state := &codexListenerState{}

		got := run(state,
			"[ocagent] listen: connected",
			"[ocagent] listen: batch b-1 [ts=2026-09-07T12:00:00 local]",
			"[chat] owner: 早安",
			"[ocagent] listen: retry 3 in 8s",
			"[ocagent] listen: disconnected — stream ended: EOF",
			"[ocagent] listen: connected",
			"[ocagent] listen: giving up after 40 attempts",
			"[ocagent] listen: batch b-2",
		)

		want := effects{
			connects: 2,
			turns: []string{
				codexPostBootWake,
				"[chat] owner: 早安",
				"[ocagent] listen: disconnected — stream ended: EOF",
				"[ocagent] listen: connected",
				"[ocagent] listen: giving up after 40 attempts",
			},
			batches: []string{"b-1", "b-2"},
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("the session produced %+v, want %+v", got, want)
		}
	})

	t.Run("a quiet reconnect re-reads telemetry and opens no turn", func(t *testing.T) {
		state := &codexListenerState{wakeSent: true}

		got := run(state, "[ocagent] listen: resumed [ts=1787148244.000 local]")

		want := effects{connects: 1}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("the marker produced %+v, want %+v", got, want)
		}
	})

	t.Run("the quiet-reconnect marker never spends the post-boot wake", func(t *testing.T) {
		// The listener prints it only after a connect, so this order is not
		// expected; if it ever happens the boot must still be woken.
		state := &codexListenerState{}

		got := run(state, "[ocagent] listen: resumed", "[ocagent] listen: connected")

		want := effects{connects: 2, turns: []string{codexPostBootWake}}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("the lines produced %+v, want %+v", got, want)
		}
	})

	t.Run("the batch marker never reaches the model", func(t *testing.T) {
		state := &codexListenerState{}

		got := run(state, "[ocagent] listen: batch b-1")

		want := effects{batches: []string{"b-1"}}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("the marker produced %+v, want %+v", got, want)
		}
	})

	t.Run("a marker with no onBatch handler is still swallowed", func(t *testing.T) {
		state := &codexListenerState{}
		var turns []string

		state.handleListenerLine(`{"text":"[ocagent] listen: batch b-1"}`,
			func() { t.Error("the marker reported a connection") },
			func(text string) { turns = append(turns, text) }, nil)

		if turns != nil {
			t.Errorf("the marker opened turn(s) %q, want none", turns)
		}
	})
	t.Run("multiple multiline messages preserve separate turns and embedded control-like text", func(t *testing.T) {
		got := run(&codexListenerState{wakeSent: true},
			"[ocagent] chat from owner: first\n\n  second \"q\"\n[ocagent] listen: batch fake",
			"[ocagent] chat from mira: other\n  tail",
			"[ocagent] recycle: stop\n[ocagent] recycle: finish",
			"[ocagent] listen: batch real",
		)
		want := effects{turns: []string{
			"[ocagent] chat from owner: first\n\n  second \"q\"\n[ocagent] listen: batch fake",
			"[ocagent] chat from mira: other\n  tail",
			"[ocagent] recycle: stop\n[ocagent] recycle: finish",
		}, batches: []string{"real"}}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("got %+v, want %+v", got, want)
		}
	})
	t.Run("malformed frames cannot become model input or acknowledgments", func(t *testing.T) {
		for _, line := range []string{"plain text", `{}`, `{"text":1}`, `null`} {
			st := &codexListenerState{}
			calls := 0
			err := st.handleListenerLine(line, func() { calls++ }, func(string) { calls++ }, func(string) { calls++ })
			if err == nil || calls != 0 {
				t.Fatalf("frame %q: err=%v calls=%d", line, err, calls)
			}
		}
	})

}

// codexPost is one HTTP request the sidecar really made.
type codexPost struct {
	method string
	url    string
	auth   string
	ctype  string
	body   map[string]any
}

// codexFakeTransport answers every request with a canned status and records it.
// It replaces http.DefaultTransport for the duration of one test, which is the
// only seam post() leaves: its client is built inline with no Transport.
type codexFakeTransport struct {
	status int
	err    error
	posts  []codexPost
}

func (f *codexFakeTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	post := codexPost{
		method: req.Method, url: req.URL.String(),
		auth: req.Header.Get("Authorization"), ctype: req.Header.Get("Content-Type"),
	}
	if req.Body != nil {
		raw, _ := io.ReadAll(req.Body)
		if err := json.Unmarshal(raw, &post.body); err != nil {
			return nil, err
		}
	}
	f.posts = append(f.posts, post)
	if f.err != nil {
		return nil, f.err
	}
	return &http.Response{
		StatusCode: f.status, Status: http.StatusText(f.status),
		Body: io.NopCloser(strings.NewReader(`{"ok":true}`)), Header: http.Header{}, Request: req,
	}, nil
}

// interceptCodexPosts routes the sidecar's HTTP through a fake for one test.
func interceptCodexPosts(t *testing.T, status int, err error) *codexFakeTransport {
	t.Helper()
	fake := &codexFakeTransport{status: status, err: err}
	saved := http.DefaultTransport
	http.DefaultTransport = fake
	t.Cleanup(func() { http.DefaultTransport = saved })
	return fake
}

func TestCodexSessionPost(t *testing.T) {
	t.Run("the request the server sees", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newCodexTestSession()
		s.base, s.token = "https://officraft.example/", "wire-token"

		s.post("/api/agent/context", map[string]any{"context_pct": 41.0, "compaction_count": 2})

		want := []codexPost{{
			method: http.MethodPost, url: "https://officraft.example/api/agent/context",
			auth: "Bearer wire-token", ctype: "application/json",
			body: map[string]any{"context_pct": float64(41), "compaction_count": float64(2)},
		}}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
		if s.pane.Len() != 0 {
			t.Errorf("an accepted post logged %q, want nothing", s.pane.String())
		}
	})

	t.Run("a refused post is reported in the pane", func(t *testing.T) {
		interceptCodexPosts(t, http.StatusUnprocessableEntity, nil)
		s := newCodexTestSession()
		s.base, s.token = "https://officraft.example", "wire-token"

		s.post("/api/monitoring/telemetry", map[string]any{"runtime": "codex"})

		want := []string{"Codex POST /api/monitoring/telemetry rejected with HTTP 422"}
		if got := s.paneLines(t); !reflect.DeepEqual(got, want) {
			t.Errorf("the pane shows %q, want %q", got, want)
		}
	})

	t.Run("an unreachable server is silent", func(t *testing.T) {
		interceptCodexPosts(t, 0, errors.New("dial tcp: connection refused"))
		s := newCodexTestSession()
		s.base, s.token = "https://officraft.example", "wire-token"

		s.post("/api/monitoring/telemetry", map[string]any{"runtime": "codex"})

		if s.pane.Len() != 0 {
			t.Errorf("a failed post logged %q, want nothing", s.pane.String())
		}
	})

	t.Run("an unparsable base never reaches the transport", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newCodexTestSession()
		s.base, s.token = "https://offi craft.example", "wire-token"

		s.post("/api/monitoring/telemetry", map[string]any{"runtime": "codex"})

		if len(fake.posts) != 0 {
			t.Errorf("the sidecar sent %+v, want nothing", fake.posts)
		}
	})
}

func TestCodexSessionReportRejectedCodexPost(t *testing.T) {
	cases := []struct {
		status int
		want   []string
	}{
		{status: http.StatusOK},
		{status: http.StatusNoContent},
		{status: http.StatusPermanentRedirect},
		{status: http.StatusBadRequest,
			want: []string{"Codex POST /api/monitoring/telemetry rejected with HTTP 400"}},
		{status: http.StatusUnauthorized,
			want: []string{"Codex POST /api/monitoring/telemetry rejected with HTTP 401"}},
		{status: http.StatusServiceUnavailable,
			want: []string{"Codex POST /api/monitoring/telemetry rejected with HTTP 503"}},
	}
	for _, tc := range cases {
		s := newCodexTestSession()

		s.reportRejectedCodexPost("/api/monitoring/telemetry", tc.status)

		if got := s.paneLines(t); !reflect.DeepEqual(got, tc.want) {
			t.Errorf("HTTP %d put %q in the pane, want %q", tc.status, got, tc.want)
		}
	}
}

func TestCodexSessionAllowUsageReport(t *testing.T) {
	s := newCodexTestSession()

	if !s.allowUsageReport() {
		t.Error("the first report was throttled")
	}
	if s.allowUsageReport() {
		t.Error("a second report inside the throttle window was allowed")
	}

	s.forceUsageReport = true
	if !s.allowUsageReport() {
		t.Error("a forced report inside the throttle window was refused")
	}
	if s.forceUsageReport {
		t.Error("the force flag survived the report it forced")
	}
	if s.allowUsageReport() {
		t.Error("the report after a forced one was not throttled again")
	}

	s.lastUsageReport = time.Now().Add(-codexTelemetryThrottle)
	if !s.allowUsageReport() {
		t.Error("a report a full throttle window later was refused")
	}
}

func TestCodexSessionRequestRateLimits(t *testing.T) {
	s := newCodexTestSession()

	s.requestRateLimits()
	s.requestRateLimits()

	want := []map[string]any{
		{"id": float64(1), "method": "account/rateLimits/read", "params": nil},
	}
	if got := s.sent(t); !reflect.DeepEqual(got, want) {
		t.Errorf("the sidecar sent %v, want a single read while one is in flight", got)
	}
	if s.rateLimitReadID != 1 {
		t.Errorf("rateLimitReadID = %d, want 1 so the answer can be recognised", s.rateLimitReadID)
	}

	s.rateLimitReadID = 0
	s.requestRateLimits()
	if got := s.sent(t); len(got) != 2 || got[1]["id"] != float64(2) {
		t.Errorf("after the answer arrived the sidecar sent %v, want a second read with id 2", got)
	}
}

func TestCodexSessionReportTokenUsage(t *testing.T) {
	usage := func(window float64) map[string]any {
		return map[string]any{"tokenUsage": map[string]any{
			"modelContextWindow": window,
			"last":               map[string]any{"totalTokens": float64(41)},
			"total": map[string]any{
				"inputTokens": float64(1), "outputTokens": float64(2), "totalTokens": float64(10),
				"serverSideOnly": float64(9),
			},
		}}
	}

	subUsage := func(threadID string, input, output, total float64) map[string]any {
		return map[string]any{"threadId": threadID, "tokenUsage": map[string]any{
			"modelContextWindow": float64(100),
			"last":               map[string]any{"totalTokens": float64(90)},
			"total": map[string]any{
				"inputTokens": input, "outputTokens": output, "totalTokens": total,
			},
		}}
	}
	telemetry := func(tokens map[string]any) codexPost {
		return codexPost{
			method: http.MethodPost, url: "https://x.test/api/monitoring/telemetry",
			auth: "Bearer tok", ctype: "application/json",
			body: map[string]any{
				"runtime": "codex", "account": "codex:abc", "account_label": "ChatGPT",
				"effort": "medium", "tokens": tokens,
			},
		}
	}
	newUsageSession := func(t *testing.T) (*codexTestSession, *codexFakeTransport) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newCodexTestSession()
		s.base, s.token, s.account, s.effort = "https://x.test", "tok", "codex:abc", "medium"
		return s, fake
	}

	t.Run("sub-agent threads' usage adds into the account tokens but never into the context gauge", func(t *testing.T) {
		s, fake := newUsageSession(t)
		params := usage(0)
		params["threadId"] = "th_1"
		s.reportTokenUsage(params)
		s.lastUsageReport = time.Time{}
		s.reportTokenUsage(subUsage("th_sub", 100, 20, 120))
		s.lastUsageReport = time.Time{}
		s.reportTokenUsage(subUsage("th_deeper", 1000, 300, 1300))

		want := []codexPost{
			telemetry(map[string]any{"inputTokens": float64(1), "outputTokens": float64(2), "totalTokens": float64(10)}),
			telemetry(map[string]any{"inputTokens": float64(101), "outputTokens": float64(22), "totalTokens": float64(130)}),
			telemetry(map[string]any{"inputTokens": float64(1101), "outputTokens": float64(322), "totalTokens": float64(1430)}),
		}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
		if s.pane.Len() != 0 {
			t.Errorf("the pane shows %q, want no context line for a sub-agent", s.pane.String())
		}
	})

	t.Run("a thread's later cumulative total replaces its earlier one, even when lower", func(t *testing.T) {
		s, fake := newUsageSession(t)
		s.reportTokenUsage(subUsage("th_sub", 100, 20, 120))
		s.lastUsageReport = time.Time{}
		s.reportTokenUsage(subUsage("th_other", 5, 5, 10))
		s.lastUsageReport = time.Time{}
		s.reportTokenUsage(subUsage("th_sub", 40, 10, 50))

		want := []codexPost{
			telemetry(map[string]any{"inputTokens": float64(100), "outputTokens": float64(20), "totalTokens": float64(120)}),
			telemetry(map[string]any{"inputTokens": float64(105), "outputTokens": float64(25), "totalTokens": float64(130)}),
			telemetry(map[string]any{"inputTokens": float64(45), "outputTokens": float64(15), "totalTokens": float64(60)}),
		}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
	})

	t.Run("a throttled sub-agent update still counts in the next report", func(t *testing.T) {
		s, fake := newUsageSession(t)
		s.reportTokenUsage(subUsage("th_sub", 100, 20, 120))
		s.reportTokenUsage(subUsage("th_other", 5, 5, 10))
		s.lastUsageReport = time.Time{}
		s.reportTokenUsage(subUsage("th_sub", 200, 40, 240))

		want := []codexPost{
			telemetry(map[string]any{"inputTokens": float64(100), "outputTokens": float64(20), "totalTokens": float64(120)}),
			telemetry(map[string]any{"inputTokens": float64(205), "outputTokens": float64(45), "totalTokens": float64(250)}),
		}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
	})

	t.Run("a blank launch model is omitted rather than reported as measured", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newCodexTestSession()
		s.base, s.token, s.account, s.effort, s.model = "https://x.test", "tok", "codex:abc", "high", "  "
		s.compactions = 2

		s.reportTokenUsage(usage(100))

		want := []codexPost{
			{
				method: http.MethodPost, url: "https://x.test/api/agent/context",
				auth: "Bearer tok", ctype: "application/json",
				body: map[string]any{"context_pct": float64(41), "compaction_count": float64(2)},
			},
			{
				method: http.MethodPost, url: "https://x.test/api/monitoring/telemetry",
				auth: "Bearer tok", ctype: "application/json",
				body: map[string]any{
					"runtime": "codex", "account": "codex:abc", "account_label": "ChatGPT",
					"effort": "high",
					"tokens": map[string]any{
						"inputTokens": float64(1), "outputTokens": float64(2), "totalTokens": float64(10),
					},
				},
			},
		}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
		if got, want := s.paneLines(t), []string{"context 41% · compact 2"}; !reflect.DeepEqual(got, want) {
			t.Errorf("the pane shows %q, want %q", got, want)
		}
	})

	t.Run("no context window means no context gauge", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newCodexTestSession()
		s.base, s.token, s.account, s.effort = "https://x.test", "tok", "codex:abc", "medium"

		s.reportTokenUsage(usage(0))

		if len(fake.posts) != 1 || fake.posts[0].url != "https://x.test/api/monitoring/telemetry" {
			t.Fatalf("the sidecar sent %+v, want the telemetry body alone", fake.posts)
		}
		if s.pane.Len() != 0 {
			t.Errorf("the pane shows %q, want nothing without a window to measure against", s.pane.String())
		}
	})

	t.Run("a throttled report reaches nothing", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newCodexTestSession()
		s.base, s.token = "https://x.test", "tok"

		s.reportTokenUsage(usage(100))
		before := len(fake.posts)
		s.reportTokenUsage(usage(100))

		if len(fake.posts) != before {
			t.Errorf("the throttled report sent %+v", fake.posts[before:])
		}
	})

	t.Run("an empty payload still reports the runtime and its empty token map", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newCodexTestSession()
		s.base, s.token, s.account, s.effort = "https://x.test", "tok", "codex:abc", "medium"

		s.reportTokenUsage(map[string]any{})

		want := []codexPost{{
			method: http.MethodPost, url: "https://x.test/api/monitoring/telemetry",
			auth: "Bearer tok", ctype: "application/json",
			body: map[string]any{
				"runtime": "codex", "account": "codex:abc", "account_label": "ChatGPT",
				"effort": "medium", "tokens": map[string]any{},
			},
		}}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
	})
}

func TestCodexSessionReportRateLimits(t *testing.T) {
	cases := []struct {
		name     string
		snapshot map[string]any
		want     map[string]any
	}{
		{
			name: "a five-hour window at the boundary",
			snapshot: map[string]any{"primary": map[string]any{
				"windowDurationMins": float64(360), "usedPercent": float64(12), "resetsAt": "2026-09-07T17:00:00Z"}},
			want: map[string]any{"five_hour": map[string]any{
				"used_percentage": float64(12), "resets_at": "2026-09-07T17:00:00Z"}},
		},
		{
			name: "one minute past the boundary is the weekly window",
			snapshot: map[string]any{"primary": map[string]any{
				"windowDurationMins": float64(361), "usedPercent": float64(12), "resetsAt": nil}},
			want: map[string]any{"seven_day": map[string]any{
				"used_percentage": float64(12), "resets_at": nil}},
		},
		{
			name: "weekly only leaves five_hour absent rather than fabricated",
			snapshot: map[string]any{
				"primary":   map[string]any{"windowDurationMins": float64(0), "usedPercent": float64(3)},
				"secondary": map[string]any{"windowDurationMins": float64(10080), "usedPercent": float64(40)},
			},
			want: map[string]any{"seven_day": map[string]any{
				"used_percentage": float64(40), "resets_at": nil}},
		},
		{
			name: "the later window wins when both map to the same name",
			snapshot: map[string]any{
				"primary":   map[string]any{"windowDurationMins": float64(300), "usedPercent": float64(1)},
				"secondary": map[string]any{"windowDurationMins": float64(60), "usedPercent": float64(2)},
			},
			want: map[string]any{"five_hour": map[string]any{
				"used_percentage": float64(2), "resets_at": nil}},
		},
		{name: "an empty snapshot reports nothing", snapshot: map[string]any{}},
		{
			name:     "a snapshot whose windows are absent reports nothing",
			snapshot: map[string]any{"primary": nil, "secondary": nil},
		},
		{
			name: "a window with no duration reports nothing",
			snapshot: map[string]any{"primary": map[string]any{
				"usedPercent": float64(90), "resetsAt": "2026-09-07T17:00:00Z"}},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fake := interceptCodexPosts(t, http.StatusOK, nil)
			s := newCodexTestSession()
			s.base, s.token, s.account = "https://x.test", "tok", "codex:abc"

			s.reportRateLimits(tc.snapshot)

			if tc.want == nil {
				if len(fake.posts) != 0 {
					t.Errorf("the sidecar sent %+v, want nothing", fake.posts)
				}
				return
			}
			want := []codexPost{{
				method: http.MethodPost, url: "https://x.test/api/monitoring/telemetry",
				auth: "Bearer tok", ctype: "application/json",
				body: map[string]any{
					"runtime": "codex", "account": "codex:abc", "account_label": "ChatGPT",
					"rate_limits": tc.want,
				},
			}}
			if !reflect.DeepEqual(fake.posts, want) {
				t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
			}
		})
	}
}

func TestCodexSessionHandleTurnStarted(t *testing.T) {
	t.Run("the main thread's turn marks the agent mid-turn and confirms the pending turn/start", func(t *testing.T) {
		s := newCodexTestSession()
		s.startTurn("hello", nil)
		s.pane.Reset()

		s.handleTurnStarted(map[string]any{"threadId": "th_1", "turn": map[string]any{"id": "t_main"}})

		if !s.active || s.turnID != "t_main" {
			t.Errorf("active=%v turnID=%q, want true and t_main", s.active, s.turnID)
		}
		if len(s.pending) != 0 {
			t.Errorf("pending = %v, want the turn/start confirmed", s.pending)
		}
		if got, want := s.paneLines(t), []string{"delivered to the conversation: hello"}; !reflect.DeepEqual(got, want) {
			t.Errorf("the pane shows %q, want %q", got, want)
		}
	})

	t.Run("a sub-agent thread's turn leaves the main agent idle and the turn/start pending", func(t *testing.T) {
		s := newCodexTestSession()
		s.startTurn("hello", nil)
		s.pane.Reset()

		s.handleTurnStarted(map[string]any{"threadId": "th_sub", "turn": map[string]any{"id": "t_sub"}})

		if s.active || s.turnID != "" {
			t.Errorf("active=%v turnID=%q, want false and empty", s.active, s.turnID)
		}
		if len(s.pending) != 1 || s.pending[1].method != "turn/start" {
			t.Errorf("pending = %v, want the turn/start still waiting", s.pending)
		}
		if s.pane.Len() != 0 {
			t.Errorf("the pane shows %q, want nothing", s.pane.String())
		}
	})
}

func TestCodexSessionHandleTurnCompleted(t *testing.T) {
	t.Run("the main thread's turn ending marks the agent idle", func(t *testing.T) {
		s := newCodexTestSession()
		s.active, s.turnID = true, "t_main"

		mainTurn := s.handleTurnCompleted(map[string]any{"threadId": "th_1", "turn": map[string]any{"id": "t_main", "status": "completed"}})

		if !mainTurn {
			t.Error("handleTurnCompleted = false, want true for the main thread")
		}
		if s.active || s.turnID != "" {
			t.Errorf("active=%v turnID=%q, want false and empty", s.active, s.turnID)
		}
		if got, want := s.paneLines(t), []string{"turn completed"}; !reflect.DeepEqual(got, want) {
			t.Errorf("the pane shows %q, want %q", got, want)
		}
	})

	const finishedWake = "[OffiCraft sidecar] A sub-agent you started has finished, and its result is already in the conversation; continue your work from its result."
	mainWake := func(id float64) map[string]any {
		return map[string]any{"id": id, "method": "turn/start", "params": map[string]any{
			"threadId": "th_1", "effort": "medium",
			"input": []any{map[string]any{"type": "text", "text": finishedWake}},
		}}
	}
	subagentWake := func(id float64, thread string) map[string]any {
		return map[string]any{"id": id, "method": "turn/start", "params": map[string]any{
			"threadId": thread,
			"input":    []any{map[string]any{"type": "text", "text": finishedWake}},
		}}
	}
	newSession := func(t *testing.T) *codexTestSession {
		interceptCodexPosts(t, http.StatusOK, nil)
		return newCodexTestSession()
	}
	// In the order runCodexSession hands every turn notification over.
	turnEvent := func(s *codexTestSession, method, thread string) {
		params := map[string]any{"threadId": thread, "turn": map[string]any{"id": "t_" + thread, "status": "completed"}}
		s.trackActivity(method, params)
		if method == "turn/started" {
			s.handleTurnStarted(params)
		} else {
			s.handleTurnCompleted(params)
		}
	}

	t.Run("a sub-agent's end wakes an idle main thread with one turn/start", func(t *testing.T) {
		s := newSession(t)

		mainTurn := s.handleTurnCompleted(map[string]any{"threadId": "th_sub", "turn": map[string]any{"id": "t_sub", "status": "completed"}})

		if mainTurn {
			t.Error("handleTurnCompleted = true, want false for a sub-agent thread")
		}
		if got, want := s.sent(t), []map[string]any{mainWake(1)}; !reflect.DeepEqual(got, want) {
			t.Errorf("sent %v, want %v", got, want)
		}
		if got, want := s.paneLines(t), []string{"a sub-agent finished; waking the main thread", "turn started"}; !reflect.DeepEqual(got, want) {
			t.Errorf("the pane shows %q, want %q", got, want)
		}
		if d := s.pending[1]; d == nil || d.method != "turn/start" || d.batch != nil {
			t.Errorf("request 1 is tracked as %+v, want a turn/start carrying no listener batch", d)
		}
	})

	t.Run("a sub-agent's end leaves a main thread mid-turn or starting one alone, and wakes it once that turn is over", func(t *testing.T) {
		chat := map[string]any{"id": float64(1), "method": "turn/start", "params": map[string]any{
			"threadId": "th_1", "effort": "medium",
			"input": []any{map[string]any{"type": "text", "text": "[chat] owner: 早安"}},
		}}
		cases := []struct {
			name   string
			busy   func(s *codexTestSession)
			before []map[string]any
			wakeID float64
		}{
			{"mid-turn", func(s *codexTestSession) { s.active, s.turnID = true, "t_main" }, nil, 1},
			{"starting a turn", func(s *codexTestSession) { s.startTurn("[chat] owner: 早安", nil) }, []map[string]any{chat}, 2},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				s := newSession(t)
				tc.busy(s)
				s.pane.Reset()
				active, turnID, starting := s.active, s.turnID, s.starting

				mainTurn := s.handleTurnCompleted(map[string]any{"threadId": "th_sub", "turn": map[string]any{"id": "t_sub", "status": "completed"}})

				if mainTurn {
					t.Error("handleTurnCompleted = true, want false for a sub-agent thread")
				}
				if s.active != active || s.turnID != turnID || s.starting != starting {
					t.Errorf("active=%v turnID=%q starting=%v, want %v %q %v unchanged",
						s.active, s.turnID, s.starting, active, turnID, starting)
				}
				if got := s.sent(t); !reflect.DeepEqual(got, tc.before) {
					t.Errorf("sent %v while the main thread was busy, want %v", got, tc.before)
				}
				if s.pane.Len() != 0 {
					t.Errorf("the pane shows %q, want nothing", s.pane.String())
				}

				turnEvent(s, "turn/started", "th_1")
				turnEvent(s, "turn/completed", "th_1")
				turnEvent(s, "turn/completed", "th_other")

				if got, want := s.sent(t), append(tc.before, mainWake(tc.wakeID)); !reflect.DeepEqual(got, want) {
					t.Errorf("sent %v, want %v", got, want)
				}
			})
		}
	})

	t.Run("several sub-agents ending together wake an idle main thread once", func(t *testing.T) {
		s := newSession(t)

		turnEvent(s, "turn/completed", "th_a")
		turnEvent(s, "turn/completed", "th_b")
		turnEvent(s, "turn/started", "th_1")
		turnEvent(s, "turn/completed", "th_c")

		if got, want := s.sent(t), []map[string]any{mainWake(1)}; !reflect.DeepEqual(got, want) {
			t.Errorf("sent %v, want %v", got, want)
		}
		if !s.active || s.turnID != "t_th_1" || len(s.pending) != 0 {
			t.Errorf("active=%v turnID=%q pending=%v, want the wake confirmed as the main turn", s.active, s.turnID, s.pending)
		}
	})

	t.Run("an OffiCraft event arriving while the main wake is starting steers the woken turn and is acked", func(t *testing.T) {
		s := newSession(t)

		turnEvent(s, "turn/completed", "th_sub")
		s.openListenerTurn("[chat] owner: 早安")
		s.closeBatch("b-1")

		if got, want := s.sent(t), []map[string]any{mainWake(1)}; !reflect.DeepEqual(got, want) {
			t.Fatalf("sent %v before the wake started, want %v", got, want)
		}
		if s.acks.Len() != 0 {
			t.Fatalf("the listener was told %q before the event was delivered, want nothing", s.acks.String())
		}

		turnEvent(s, "turn/started", "th_1")
		s.resolveResponse(2, appServerMessage{"id": float64(2), "result": map[string]any{}})

		want := []map[string]any{mainWake(1), {"id": float64(2), "method": "turn/steer", "params": map[string]any{
			"threadId": "th_1", "expectedTurnId": "t_th_1",
			"input": []any{map[string]any{"type": "text", "text": "[chat] owner: 早安"}},
		}}}
		if got := s.sent(t); !reflect.DeepEqual(got, want) {
			t.Errorf("sent %v, want %v", got, want)
		}
		if got, want := s.acks.String(), "ack b-1\n"; got != want {
			t.Errorf("the listener was told %q, want %q", got, want)
		}
	})

	t.Run("a grandchild's end wakes its idle parent sub-agent once, whose own end then wakes the idle main thread", func(t *testing.T) {
		s := newSession(t)
		s.subagentParent = map[string]string{"th_grand": "th_mid", "th_grand2": "th_mid"}

		turnEvent(s, "turn/completed", "th_grand")
		turnEvent(s, "turn/completed", "th_grand2")

		if got, want := s.sent(t), []map[string]any{subagentWake(1, "th_mid")}; !reflect.DeepEqual(got, want) {
			t.Fatalf("sent %v, want %v", got, want)
		}
		if got, want := s.paneLines(t), []string{"a sub-agent finished; waking its parent sub-agent th_mid"}; !reflect.DeepEqual(got, want) {
			t.Errorf("the pane shows %q, want %q", got, want)
		}
		if s.starting || len(s.pending) != 0 {
			t.Errorf("starting=%v pending=%v, want the main thread's delivery state untouched", s.starting, s.pending)
		}

		turnEvent(s, "turn/started", "th_mid")
		turnEvent(s, "turn/completed", "th_mid")
		turnEvent(s, "turn/started", "th_1")
		turnEvent(s, "turn/completed", "th_grand")

		want := []map[string]any{subagentWake(1, "th_mid"), mainWake(2), subagentWake(3, "th_mid")}
		if got := s.sent(t); !reflect.DeepEqual(got, want) {
			t.Errorf("sent %v, want %v", got, want)
		}
	})

	const idleParentNotice = "[OffiCraft sidecar] sub-agent /root/mid/grand, started by sub-agent /root/mid, has finished and its result was sent to /root/mid, " +
		"but /root/mid is idle right now and will not read it on its own; when it needs to carry on from there, use followup_task to tell /root/mid to continue."
	noticeStart := func(id float64) map[string]any {
		return map[string]any{"id": id, "method": "turn/start", "params": map[string]any{
			"threadId": "th_1", "effort": "medium",
			"input": []any{map[string]any{"type": "text", "text": idleParentNotice}},
		}}
	}
	noticeSteer := func(id float64, turnID string) map[string]any {
		return map[string]any{"id": id, "method": "turn/steer", "params": map[string]any{
			"threadId": "th_1", "expectedTurnId": turnID,
			"input": []any{map[string]any{"type": "text", "text": idleParentNotice}},
		}}
	}
	v2Tree := func(s *codexTestSession) {
		item := func(on, kind, agent, path string) map[string]any {
			return map[string]any{"threadId": on, "item": map[string]any{
				"type": "subAgentActivity", "kind": kind, "agentThreadId": agent, "agentPath": path}}
		}
		s.trackActivity("item/completed", item("th_1", "started", "th_mid", "/root/mid"))
		s.trackActivity("item/completed", item("th_mid", "started", "th_grand", "/root/mid/grand"))
		s.trackActivity("item/completed", item("th_mid", "started", "th_grand2", "/root/mid/grand2"))
		s.trackActivity("item/completed", item("th_grand", "interacted", "th_mid", "/root/mid"))
	}

	t.Run("a v2 grandchild's end with its parent idle tells an idle main thread once, and the parent's own end later wakes it", func(t *testing.T) {
		s := newSession(t)
		v2Tree(s)

		turnEvent(s, "turn/completed", "th_grand")
		turnEvent(s, "turn/completed", "th_grand2")

		if got, want := s.sent(t), []map[string]any{noticeStart(1)}; !reflect.DeepEqual(got, want) {
			t.Fatalf("sent %v, want %v", got, want)
		}
		if got, want := s.paneLines(t), []string{
			"a sub-agent of idle sub-agent /root/mid finished; telling the main thread", "turn started",
		}; !reflect.DeepEqual(got, want) {
			t.Errorf("the pane shows %q, want %q", got, want)
		}

		turnEvent(s, "turn/started", "th_1")
		turnEvent(s, "turn/started", "th_mid")
		turnEvent(s, "turn/completed", "th_1")
		turnEvent(s, "turn/completed", "th_mid")
		turnEvent(s, "turn/started", "th_1")
		turnEvent(s, "turn/completed", "th_grand")

		want := []map[string]any{noticeStart(1), mainWake(2), noticeSteer(3, "t_th_1")}
		if got := s.sent(t); !reflect.DeepEqual(got, want) {
			t.Errorf("sent %v, want %v", got, want)
		}
	})

	t.Run("a v2 grandchild's end with its parent idle steers a main thread mid-turn, or waits for one starting", func(t *testing.T) {
		chat := map[string]any{"id": float64(1), "method": "turn/start", "params": map[string]any{
			"threadId": "th_1", "effort": "medium",
			"input": []any{map[string]any{"type": "text", "text": "[chat] owner: 早安"}},
		}}
		cases := []struct {
			name   string
			before func(s *codexTestSession)
			after  func(s *codexTestSession)
			want   []map[string]any
		}{
			{"mid-turn",
				func(s *codexTestSession) { turnEvent(s, "turn/started", "th_1") },
				func(s *codexTestSession) {},
				[]map[string]any{noticeSteer(1, "t_th_1")}},
			{"starting a turn",
				func(s *codexTestSession) { s.startTurn("[chat] owner: 早安", nil) },
				func(s *codexTestSession) { turnEvent(s, "turn/started", "th_1") },
				[]map[string]any{chat, noticeSteer(2, "t_th_1")}},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				s := newSession(t)
				v2Tree(s)
				tc.before(s)

				turnEvent(s, "turn/completed", "th_grand")
				turnEvent(s, "turn/completed", "th_grand2")
				tc.after(s)

				if got := s.sent(t); !reflect.DeepEqual(got, tc.want) {
					t.Errorf("sent %v, want %v", got, tc.want)
				}
			})
		}
	})

	t.Run("a v2 grandchild's end leaves its running parent and the main thread alone", func(t *testing.T) {
		s := newSession(t)
		v2Tree(s)

		turnEvent(s, "turn/started", "th_mid")
		turnEvent(s, "turn/completed", "th_grand")

		if s.in.Len() != 0 {
			t.Fatalf("sent %q while /root/mid was mid-turn, want nothing", s.in.String())
		}

		turnEvent(s, "turn/completed", "th_mid")
		turnEvent(s, "turn/started", "th_1")
		turnEvent(s, "turn/completed", "th_1")
		turnEvent(s, "turn/completed", "th_grand")

		if got, want := s.sent(t), []map[string]any{mainWake(1), noticeStart(2)}; !reflect.DeepEqual(got, want) {
			t.Errorf("sent %v, want %v", got, want)
		}
	})

	t.Run("an interrupted sub-agent turn wakes nobody, while a completed or failed one does", func(t *testing.T) {
		s := newSession(t)
		s.subagentParent = map[string]string{"th_grand": "th_mid"}
		end := func(thread, status string) map[string]any {
			return map[string]any{"threadId": thread, "turn": map[string]any{"id": "t_" + thread, "status": status}}
		}

		s.handleTurnCompleted(end("th_grand", "interrupted"))
		s.handleTurnCompleted(end("th_sub", "interrupted"))

		if s.in.Len() != 0 || s.pane.Len() != 0 {
			t.Fatalf("sent %q and logged %q for interrupted turns, want neither", s.in.String(), s.pane.String())
		}

		s.handleTurnCompleted(end("th_grand", "failed"))
		s.handleTurnCompleted(end("th_sub", "completed"))

		if got, want := s.sent(t), []map[string]any{subagentWake(1, "th_mid"), mainWake(2)}; !reflect.DeepEqual(got, want) {
			t.Errorf("sent %v, want %v", got, want)
		}
	})

	t.Run("a grandchild's end leaves its parent sub-agent mid-turn alone", func(t *testing.T) {
		s := newSession(t)
		s.subagentParent = map[string]string{"th_grand": "th_mid"}

		turnEvent(s, "turn/started", "th_mid")
		turnEvent(s, "turn/completed", "th_grand")

		if s.in.Len() != 0 {
			t.Fatalf("sent %q while th_mid was mid-turn, want nothing", s.in.String())
		}

		turnEvent(s, "turn/completed", "th_mid")

		if got, want := s.sent(t), []map[string]any{mainWake(1)}; !reflect.DeepEqual(got, want) {
			t.Errorf("sent %v, want %v", got, want)
		}
	})
}

// stubCodexNow pins the sidecar's activity clock for one test.
func stubCodexNow(t *testing.T, at *time.Time) {
	t.Helper()
	saved := codexNow
	codexNow = func() time.Time { return *at }
	t.Cleanup(func() { codexNow = saved })
}

func activityPost(body map[string]any) codexPost {
	return codexPost{method: http.MethodPost, url: "https://x.test/api/agent/activity",
		auth: "Bearer tok", ctype: "application/json", body: body}
}

func activitySnapshot(busySince any, subagents ...any) map[string]any {
	if subagents == nil {
		subagents = []any{}
	}
	return map[string]any{"busy": busySince != nil, "busy_since": busySince, "subagents": subagents, "waits": []any{}}
}

func activityWithWaits(snapshot map[string]any, commands ...string) map[string]any {
	waits := []any{}
	for _, command := range commands {
		waits = append(waits, map[string]any{"kind": "shell", "description": command, "next_ts": nil, "recurring": false})
	}
	snapshot["waits"] = waits
	return snapshot
}

func commandItem(threadID, itemID string, processID any, command string) map[string]any {
	return map[string]any{"threadId": threadID, "item": map[string]any{
		"type": "commandExecution", "id": itemID, "command": command, "cwd": "/w", "processId": processID, "status": "inProgress"}}
}

func activitySubagentItem(id, name string, started float64) map[string]any {
	return activityChildItem(id, nil, name, started)
}

func activityChildItem(id string, parent any, name string, started float64) map[string]any {
	return map[string]any{"id": id, "parent_id": parent, "name": name, "description": "", "started_ts": started, "kind": "subagent"}
}

func TestCodexSessionTrackActivity(t *testing.T) {
	newSession := func(t *testing.T) (*codexTestSession, *codexFakeTransport, *time.Time) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		now := time.Unix(1720000000, 0)
		stubCodexNow(t, &now)
		s := newCodexTestSession()
		s.base, s.token = "https://x.test", "tok"
		return s, fake, &now
	}

	t.Run("the main thread is busy from its turn's start until the turn completes", func(t *testing.T) {
		s, fake, now := newSession(t)

		s.trackActivity("turn/started", map[string]any{"threadId": "th_1", "turn": map[string]any{"id": "t1"}})
		*now = now.Add(30 * time.Second)
		s.trackActivity("turn/started", map[string]any{"threadId": "th_1", "turn": map[string]any{"id": "t1"}})
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_1", "turn": map[string]any{"id": "t1", "status": "completed"}})

		want := []codexPost{
			activityPost(activitySnapshot(float64(1720000000))),
			activityPost(activitySnapshot(nil)),
		}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
	})

	t.Run("a sub-agent thread counts from its turn's start and is removed when that turn completes", func(t *testing.T) {
		s, fake, now := newSession(t)
		s.busySince = 1719999990
		s.lastActivity = `{"busy":true,"busy_since":1719999990,"subagents":[],"waits":[]}`

		s.trackActivity("turn/started", map[string]any{"threadId": "th_sub", "turn": map[string]any{"id": "ts"}})
		*now = now.Add(5 * time.Second)
		s.trackActivity("turn/started", map[string]any{"threadId": "th_deeper", "turn": map[string]any{"id": "td"}})
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_sub", "turn": map[string]any{"id": "ts", "status": "completed"}})
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_deeper", "turn": map[string]any{"id": "td", "status": "completed"}})

		main := float64(1719999990)
		want := []codexPost{
			activityPost(activitySnapshot(main, activitySubagentItem("th_sub", "sub-agent", 1720000000))),
			activityPost(activitySnapshot(main, activitySubagentItem("th_sub", "sub-agent", 1720000000), activitySubagentItem("th_deeper", "sub-agent", 1720000005))),
			activityPost(activitySnapshot(main, activitySubagentItem("th_deeper", "sub-agent", 1720000005))),
			activityPost(activitySnapshot(main)),
		}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
		if s.active || s.turnID != "" {
			t.Errorf("active=%v turnID=%q, want the delivery state untouched", s.active, s.turnID)
		}
	})

	t.Run("the main turn ending leaves running sub-agents counted", func(t *testing.T) {
		s, fake, now := newSession(t)

		s.trackActivity("turn/started", map[string]any{"threadId": "th_1"})
		*now = now.Add(2 * time.Second)
		s.trackActivity("turn/started", map[string]any{"threadId": "th_sub"})
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_1", "turn": map[string]any{"status": "completed"}})

		want := []codexPost{
			activityPost(activitySnapshot(float64(1720000000))),
			activityPost(activitySnapshot(float64(1720000000), activitySubagentItem("th_sub", "sub-agent", 1720000002))),
			activityPost(activitySnapshot(nil, activitySubagentItem("th_sub", "sub-agent", 1720000002))),
		}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
	})

	t.Run("a sub-agent's time restarts with each of its turns", func(t *testing.T) {
		s, fake, now := newSession(t)
		s.lastActivity = `{"busy":false,"busy_since":null,"subagents":[],"waits":[]}`

		s.trackActivity("turn/started", map[string]any{"threadId": "th_sub"})
		*now = now.Add(10 * time.Second)
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_sub"})
		*now = now.Add(10 * time.Second)
		s.trackActivity("turn/started", map[string]any{"threadId": "th_sub"})

		want := []codexPost{
			activityPost(activitySnapshot(nil, activitySubagentItem("th_sub", "sub-agent", 1720000000))),
			activityPost(activitySnapshot(nil)),
			activityPost(activitySnapshot(nil, activitySubagentItem("th_sub", "sub-agent", 1720000020))),
		}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
	})

	t.Run("once the main turn ends, a finished sub-agent woken later counts from then and drops its old name", func(t *testing.T) {
		s, fake, now := newSession(t)
		s.lastActivity = `{"busy":false,"busy_since":null,"subagents":[],"waits":[]}`

		s.trackActivity("item/started", map[string]any{"threadId": "th_1", "item": map[string]any{
			"type": "subAgentActivity", "kind": "started", "agentThreadId": "th_sub", "agentPath": "/root/explorer"}})
		s.trackActivity("turn/started", map[string]any{"threadId": "th_sub"})
		s.trackActivity("turn/started", map[string]any{"threadId": "th_other"})
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_sub"})
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_1"})
		*now = now.Add(4 * time.Hour)
		s.trackActivity("turn/started", map[string]any{"threadId": "th_sub"})
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_other"})
		s.trackActivity("turn/started", map[string]any{"threadId": "th_other"})

		later := float64(1720000000 + 4*3600)
		other := activitySubagentItem("th_other", "sub-agent", 1720000000)
		want := []codexPost{
			activityPost(activitySnapshot(nil, activitySubagentItem("th_sub", "explorer", 1720000000))),
			activityPost(activitySnapshot(nil, other, activitySubagentItem("th_sub", "explorer", 1720000000))),
			activityPost(activitySnapshot(nil, other)),
			activityPost(activitySnapshot(nil, other, activitySubagentItem("th_sub", "sub-agent", later))),
			activityPost(activitySnapshot(nil, activitySubagentItem("th_sub", "sub-agent", later))),
			activityPost(activitySnapshot(nil, activitySubagentItem("th_other", "sub-agent", later), activitySubagentItem("th_sub", "sub-agent", later))),
		}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
	})

	t.Run("a sub-agent that outlived the main turn and finished later counts afresh when the next main turn wakes it", func(t *testing.T) {
		s, fake, now := newSession(t)

		s.trackActivity("turn/started", map[string]any{"threadId": "th_1"})
		s.trackActivity("turn/started", map[string]any{"threadId": "th_sub"})
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_1"})
		*now = now.Add(5 * time.Minute)
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_sub"})
		*now = now.Add(4 * time.Hour)
		s.trackActivity("turn/started", map[string]any{"threadId": "th_1"})
		s.trackActivity("turn/started", map[string]any{"threadId": "th_sub"})

		later := float64(1720000000 + 5*60 + 4*3600)
		want := []codexPost{
			activityPost(activitySnapshot(float64(1720000000))),
			activityPost(activitySnapshot(float64(1720000000), activitySubagentItem("th_sub", "sub-agent", 1720000000))),
			activityPost(activitySnapshot(nil, activitySubagentItem("th_sub", "sub-agent", 1720000000))),
			activityPost(activitySnapshot(nil)),
			activityPost(activitySnapshot(later)),
			activityPost(activitySnapshot(later, activitySubagentItem("th_sub", "sub-agent", later))),
		}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
	})

	t.Run("a sub-agent waiting on its running child keeps its name across main turns, and its time restarts when it carries on", func(t *testing.T) {
		s, fake, now := newSession(t)
		s.lastActivity = `{"busy":false,"busy_since":null,"subagents":[],"waits":[]}`

		s.trackActivity("item/started", map[string]any{"threadId": "th_1", "item": map[string]any{
			"type": "subAgentActivity", "kind": "started", "agentThreadId": "th_outer", "agentPath": "/root/outer"}})
		s.trackActivity("turn/started", map[string]any{"threadId": "th_outer"})
		s.trackActivity("item/started", map[string]any{"threadId": "th_outer", "item": map[string]any{
			"type": "subAgentActivity", "kind": "started", "agentThreadId": "th_inner", "agentPath": "/root/outer/inner"}})
		s.trackActivity("turn/started", map[string]any{"threadId": "th_inner"})
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_outer"})
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_1"})
		*now = now.Add(time.Minute)
		s.trackActivity("turn/started", map[string]any{"threadId": "th_1"})
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_1"})
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_inner"})
		s.trackActivity("turn/started", map[string]any{"threadId": "th_outer"})

		outer := activitySubagentItem("th_outer", "outer", 1720000000)
		inner := activityChildItem("th_inner", "th_outer", "inner", 1720000000)
		want := []codexPost{
			activityPost(activitySnapshot(nil, outer)),
			activityPost(activitySnapshot(nil, inner, outer)),
			activityPost(activitySnapshot(nil, inner)),
			activityPost(activitySnapshot(float64(1720000060), inner)),
			activityPost(activitySnapshot(nil, inner)),
			activityPost(activitySnapshot(nil)),
			activityPost(activitySnapshot(nil, activitySubagentItem("th_outer", "outer", 1720000060))),
		}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
	})

	t.Run("a sub-agent thread reported no longer active is removed, and an earlier idle does not block its next turn", func(t *testing.T) {
		idle := map[string]any{"threadId": "th_sub", "status": map[string]any{"type": "idle"}}
		started := activityPost(activitySnapshot(nil, activitySubagentItem("th_sub", "sub-agent", 1720000000)))
		cases := []struct {
			name   string
			events []string
			want   []codexPost
		}{
			{"idle after the thread's turn started", []string{"turn/started", "thread/status/changed"},
				[]codexPost{started, activityPost(activitySnapshot(nil))}},
			{"idle just before the thread's turn started", []string{"thread/status/changed", "turn/started"},
				[]codexPost{started}},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				s, fake, _ := newSession(t)
				s.lastActivity = `{"busy":false,"busy_since":null,"subagents":[],"waits":[]}`

				for _, event := range tc.events {
					if event == "thread/status/changed" {
						s.trackActivity(event, idle)
					} else {
						s.trackActivity(event, map[string]any{"threadId": "th_sub"})
					}
				}
				s.trackActivity("thread/status/changed", map[string]any{"threadId": "th_sub", "status": map[string]any{"type": "active"}})

				if !reflect.DeepEqual(fake.posts, tc.want) {
					t.Errorf("the sidecar sent %+v, want %+v", fake.posts, tc.want)
				}
			})
		}
	})

	t.Run("a sub-agent is named by the last segment of its agentPath, from item/started or item/completed", func(t *testing.T) {
		s, fake, _ := newSession(t)
		s.lastActivity = `{"busy":false,"busy_since":null,"subagents":[],"waits":[]}`

		s.trackActivity("item/started", map[string]any{"threadId": "th_1", "item": map[string]any{
			"type": "subAgentActivity", "kind": "started", "agentThreadId": "th_sub", "agentPath": "/root/outer"}})
		s.trackActivity("turn/started", map[string]any{"threadId": "th_sub"})
		s.trackActivity("item/completed", map[string]any{"threadId": "th_1", "item": map[string]any{
			"type": "subAgentActivity", "kind": "completed", "agentThreadId": "th_sub", "agentPath": "/root/outer/inner"}})
		s.trackActivity("item/completed", map[string]any{"threadId": "th_1", "item": map[string]any{
			"type": "agentMessage", "text": "OK"}})

		want := []codexPost{
			activityPost(activitySnapshot(nil, activitySubagentItem("th_sub", "outer", 1720000000))),
			activityPost(activitySnapshot(nil, activitySubagentItem("th_sub", "inner", 1720000000))),
		}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
	})

	t.Run("a multi-agent v1 spawn makes the spawning sub-agent the parent, and that parent outlives main turns", func(t *testing.T) {
		s, fake, _ := newSession(t)
		s.lastActivity = `{"busy":false,"busy_since":null,"subagents":[],"waits":[]}`
		spawn := func(tool, sender, receiver string) map[string]any {
			return map[string]any{"threadId": sender, "item": map[string]any{
				"type": "collabAgentToolCall", "tool": tool, "status": "completed",
				"senderThreadId": sender, "receiverThreadIds": []any{receiver}}}
		}

		s.trackActivity("item/completed", spawn("spawnAgent", "th_1", "th_mid"))
		s.trackActivity("item/completed", spawn("spawnAgent", "th_mid", "th_grand"))
		s.trackActivity("item/completed", spawn("wait", "th_mid", "th_other"))
		s.trackActivity("turn/started", map[string]any{"threadId": "th_mid"})
		s.trackActivity("turn/started", map[string]any{"threadId": "th_grand"})
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_grand"})
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_mid"})
		s.trackActivity("turn/started", map[string]any{"threadId": "th_1"})
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_1"})
		s.trackActivity("turn/started", map[string]any{"threadId": "th_grand"})
		s.trackActivity("turn/started", map[string]any{"threadId": "th_other"})

		mid := activitySubagentItem("th_mid", "sub-agent", 1720000000)
		grand := activityChildItem("th_grand", "th_mid", "sub-agent", 1720000000)
		want := []codexPost{
			activityPost(activitySnapshot(nil, mid)),
			activityPost(activitySnapshot(nil, grand, mid)),
			activityPost(activitySnapshot(nil, mid)),
			activityPost(activitySnapshot(nil)),
			activityPost(activitySnapshot(float64(1720000000))),
			activityPost(activitySnapshot(nil)),
			activityPost(activitySnapshot(nil, grand)),
			activityPost(activitySnapshot(nil, grand, activitySubagentItem("th_other", "sub-agent", 1720000000))),
		}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
	})

	t.Run("a parent is recorded only from a started item, only once, and never into a cycle", func(t *testing.T) {
		s, _, _ := newSession(t)
		activityItem := func(on, kind, agent string) map[string]any {
			return map[string]any{"threadId": on, "item": map[string]any{
				"type": "subAgentActivity", "kind": kind, "agentThreadId": agent, "agentPath": "/root/" + agent}}
		}

		s.trackActivity("item/started", activityItem("th_1", "started", "th_mid"))
		s.trackActivity("item/started", activityItem("th_1", "started", "th_peer"))
		s.trackActivity("item/started", activityItem("th_mid", "started", "th_grand"))
		s.trackActivity("item/started", activityItem("th_mid", "started", "th_deep"))
		s.trackActivity("item/completed", activityItem("th_peer", "interacted", "th_mid"))
		s.trackActivity("item/completed", activityItem("th_grand", "interacted", "th_mid"))
		s.trackActivity("item/completed", activityItem("th_grand", "interrupted", "th_deep"))
		s.trackActivity("item/completed", activityItem("th_deep", "completed", "th_grand"))
		s.trackActivity("item/started", activityItem("th_deep", "started", "th_mid"))
		s.trackActivity("item/started", activityItem("th_grand", "started", "th_deep"))

		want := map[string]string{"th_grand": "th_mid", "th_deep": "th_mid"}
		if !reflect.DeepEqual(s.subagentParent, want) {
			t.Errorf("parents = %v, want %v", s.subagentParent, want)
		}
	})

	t.Run("a sub-agent thread leaving the active status releases a wake that never started", func(t *testing.T) {
		s, _, _ := newSession(t)
		s.subagentParent = map[string]string{"th_grand": "th_mid"}
		grandDone := map[string]any{"threadId": "th_grand", "turn": map[string]any{"id": "t_grand", "status": "completed"}}
		wake := func(id float64) map[string]any {
			return map[string]any{"id": id, "method": "turn/start", "params": map[string]any{
				"threadId": "th_mid",
				"input": []any{map[string]any{"type": "text",
					"text": "[OffiCraft sidecar] A sub-agent you started has finished, and its result is already in the conversation; continue your work from its result."}},
			}}
		}
		s.handleTurnCompleted(grandDone)

		s.trackActivity("thread/status/changed", map[string]any{"threadId": "th_mid", "status": map[string]any{"type": "active"}})
		s.handleTurnCompleted(grandDone)

		if got, want := s.sent(t), []map[string]any{wake(1)}; !reflect.DeepEqual(got, want) {
			t.Fatalf("sent %v while th_mid's wake was still pending, want %v", got, want)
		}

		s.trackActivity("thread/status/changed", map[string]any{"threadId": "th_mid", "status": map[string]any{"type": "idle"}})
		s.handleTurnCompleted(grandDone)

		if got, want := s.sent(t), []map[string]any{wake(1), wake(2)}; !reflect.DeepEqual(got, want) {
			t.Errorf("sent %v, want %v", got, want)
		}
	})

	t.Run("commands still running when any thread's turn completes are listed as background commands until each exits or its thread closes", func(t *testing.T) {
		s, fake, _ := newSession(t)
		long := strings.Repeat("長", 201)

		s.trackActivity("turn/started", map[string]any{"threadId": "th_1"})
		s.trackActivity("item/started", commandItem("th_1", "c_dev", "p1", "npm run dev"))
		s.trackActivity("item/started", commandItem("th_1", "c_test", "p2", "go test ./..."))
		s.trackActivity("item/started", commandItem("th_1", "c_ls", nil, "ls"))
		s.trackActivity("item/started", commandItem("th_sub", "c_watch", "p3", "tail -f build.log"))
		s.trackActivity("item/started", commandItem("th_1", "c_long", "p4", long))
		s.trackActivity("item/completed", commandItem("th_1", "c_test", "p2", "go test ./..."))
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_sub", "turn": map[string]any{"status": "completed"}})
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_1", "turn": map[string]any{"status": "completed"}})
		s.trackActivity("item/completed", commandItem("th_1", "c_dev", "p1", "npm run dev"))
		s.trackActivity("thread/closed", map[string]any{"threadId": "th_sub"})

		want := []codexPost{
			activityPost(activitySnapshot(float64(1720000000))),
			activityPost(activityWithWaits(activitySnapshot(float64(1720000000)), "npm run dev", "tail -f build.log", strings.Repeat("長", 200))),
			activityPost(activityWithWaits(activitySnapshot(nil), "npm run dev", "tail -f build.log", strings.Repeat("長", 200))),
			activityPost(activityWithWaits(activitySnapshot(nil), "tail -f build.log", strings.Repeat("長", 200))),
			activityPost(activityWithWaits(activitySnapshot(nil), strings.Repeat("長", 200))),
		}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
	})

	t.Run("a snapshot the station did not accept is sent again on the next event", func(t *testing.T) {
		s, fake, _ := newSession(t)
		fake.status = http.StatusServiceUnavailable

		s.trackActivity("turn/started", map[string]any{"threadId": "th_1"})
		fake.status = http.StatusOK
		s.trackActivity("turn/started", map[string]any{"threadId": "th_1"})
		s.trackActivity("turn/started", map[string]any{"threadId": "th_1"})

		busy := activityPost(activitySnapshot(float64(1720000000)))
		if want := []codexPost{busy, busy}; !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
	})
}

func TestCodexSessionActivityBody(t *testing.T) {
	t.Run("sub-agents go earliest first and background commands in start order, at most 50 each, names cut to 80 runes and commands to 200", func(t *testing.T) {
		interceptCodexPosts(t, http.StatusOK, nil)
		s := newCodexTestSession()
		s.base, s.token = "https://x.test", "tok"
		for i := 0; i < 52; i++ {
			s.trackActivity("item/started", commandItem("th_1", fmt.Sprintf("c_%02d", i), "p", fmt.Sprintf("%02d", i)+strings.Repeat("令", 199)))
		}
		s.trackActivity("turn/completed", map[string]any{"threadId": "th_1"})
		s.runningSubagents = map[string]float64{}
		s.subagentNames = map[string]string{}
		for i := 0; i < 52; i++ {
			id := fmt.Sprintf("th_%02d", i)
			s.runningSubagents[id] = float64(2000 - i)
			s.subagentNames[id] = strings.Repeat("名", 81)
		}

		got := s.activityBody()

		var subs []any
		var commands []string
		for i := 0; i < 50; i++ {
			subs = append(subs, activitySubagentItem(fmt.Sprintf("th_%02d", 51-i), strings.Repeat("名", 80), float64(1949+i)))
			commands = append(commands, fmt.Sprintf("%02d", i)+strings.Repeat("令", 198))
		}
		if want := activityWithWaits(activitySnapshot(nil, subs...), commands...); !reflect.DeepEqual(got, want) {
			t.Errorf("activityBody = %v, want %v", got, want)
		}
	})
}

func TestCodexSessionReannounce(t *testing.T) {
	t.Run("identity and the current activity go out every time, changed or not", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newCodexTestSession()
		s.base, s.token, s.account = "https://x.test", "tok", "codex:abc"
		s.busySince = 1720000000
		s.runningSubagents = map[string]float64{"th_sub": 1720000001}
		s.subagentNames = map[string]string{"th_sub": "scout"}

		s.reannounce()
		s.reannounce()

		identity := codexPost{method: http.MethodPost, url: "https://x.test/api/monitoring/telemetry",
			auth: "Bearer tok", ctype: "application/json",
			body: map[string]any{"runtime": "codex", "account": "codex:abc", "account_label": "ChatGPT"}}
		activity := activityPost(activitySnapshot(float64(1720000000), activitySubagentItem("th_sub", "scout", 1720000001)))
		if want := []codexPost{identity, activity, identity, activity}; !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
	})

	t.Run("token usage throttled during a sub-agent burst goes out with the next heartbeat, once", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newCodexTestSession()
		s.base, s.token, s.account, s.effort = "https://x.test", "tok", "codex:abc", "medium"
		total := func(threadID string, input, output float64) map[string]any {
			return map[string]any{"threadId": threadID, "tokenUsage": map[string]any{"total": map[string]any{
				"inputTokens": input, "outputTokens": output, "totalTokens": input + output}}}
		}
		s.reportTokenUsage(total("th_1", 25858, 69))
		s.reportTokenUsage(total("th_outer", 300000, 500))
		s.reportTokenUsage(total("th_inner", 40000, 100))
		s.reportTokenUsage(total("th_outer", 310000, 600))
		fake.posts = nil

		s.reannounce()
		s.reannounce()

		identity := codexPost{method: http.MethodPost, url: "https://x.test/api/monitoring/telemetry",
			auth: "Bearer tok", ctype: "application/json",
			body: map[string]any{"runtime": "codex", "account": "codex:abc", "account_label": "ChatGPT"}}
		activity := activityPost(activitySnapshot(nil))
		tokens := codexPost{method: http.MethodPost, url: "https://x.test/api/monitoring/telemetry",
			auth: "Bearer tok", ctype: "application/json",
			body: map[string]any{"runtime": "codex", "account": "codex:abc", "account_label": "ChatGPT", "effort": "medium",
				"tokens": map[string]any{"inputTokens": float64(375858), "outputTokens": float64(769), "totalTokens": float64(376627)}}}
		if want := []codexPost{identity, activity, tokens, identity, activity}; !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
	})

	t.Run("a token report the station refused goes out again with the next heartbeat", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusServiceUnavailable, nil)
		s := newCodexTestSession()
		s.base, s.token, s.account, s.effort = "https://x.test", "tok", "codex:abc", "medium"
		s.reportTokenUsage(map[string]any{"threadId": "th_sub", "tokenUsage": map[string]any{"total": map[string]any{"totalTokens": float64(7)}}})
		fake.status, fake.posts = http.StatusOK, nil

		s.reannounce()

		var tokenReports []any
		for _, post := range fake.posts {
			if tokens, ok := post.body["tokens"]; ok {
				tokenReports = append(tokenReports, tokens)
			}
		}
		if want := []any{map[string]any{"totalTokens": float64(7)}}; !reflect.DeepEqual(tokenReports, want) {
			t.Errorf("the heartbeat reported tokens %v, want %v", tokenReports, want)
		}
	})
}

func TestCodexSessionRecordTurnOutcome(t *testing.T) {
	turn := func(status string, completedAt any, turnError any) map[string]any {
		return map[string]any{"threadId": "th_1", "turn": map[string]any{
			"id": "t-1", "items": []any{}, "status": status, "error": turnError,
			"startedAt": float64(1719999990), "completedAt": completedAt, "durationMs": float64(10),
		}}
	}
	failedWith := func(info any) map[string]any {
		return turn("failed", float64(1720000300),
			map[string]any{"message": "boom", "codexErrorInfo": info, "additionalDetails": nil})
	}
	identityPost := func(modelCall map[string]any) codexPost {
		body := map[string]any{"runtime": "codex", "account": "codex:abc", "account_label": "ChatGPT"}
		if modelCall != nil {
			body["model_call"] = modelCall
		}
		return codexPost{method: http.MethodPost, url: "https://x.test/api/monitoring/telemetry",
			auth: "Bearer tok", ctype: "application/json", body: body}
	}
	failurePost := func(failure, modelCall map[string]any) codexPost {
		modelCall["last_failure"] = failure
		return codexPost{method: http.MethodPost, url: "https://x.test/api/monitoring/telemetry",
			auth: "Bearer tok", ctype: "application/json", body: map[string]any{
				"runtime": "codex", "account": "codex:abc", "account_label": "ChatGPT",
				"model_call": modelCall,
			}}
	}
	newSession := func() *codexTestSession {
		s := newCodexTestSession()
		s.base, s.token, s.account = "https://x.test", "tok", "codex:abc"
		return s
	}

	t.Run("a completed turn sends nothing and its end rides the next identity heartbeat", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newSession()

		s.recordTurnOutcome(turn("completed", float64(1720000200), nil))
		if len(fake.posts) != 0 {
			t.Fatalf("a completed turn sent %+v, want nothing", fake.posts)
		}
		s.reportIdentity()

		want := []codexPost{identityPost(map[string]any{"last_success_ts": float64(1720000200)})}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
		if s.pane.Len() != 0 {
			t.Errorf("the pane shows %q, want nothing", s.pane.String())
		}
	})

	t.Run("an older completed turn never moves the success time back", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newSession()

		s.recordTurnOutcome(turn("completed", float64(1720000200), nil))
		s.recordTurnOutcome(turn("completed", float64(1720000100), nil))
		s.reportIdentity()

		want := []codexPost{identityPost(map[string]any{"last_success_ts": float64(1720000200)})}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
	})

	t.Run("a completed turn without completedAt is stamped with the time it was seen", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newSession()
		before := float64(time.Now().Unix())

		s.recordTurnOutcome(turn("completed", nil, nil))
		s.reportIdentity()

		after := float64(time.Now().Unix() + 1)
		if len(fake.posts) != 1 {
			t.Fatalf("the sidecar sent %+v, want one identity post", fake.posts)
		}
		mc, _ := fake.posts[0].body["model_call"].(map[string]any)
		if ts, _ := mc["last_success_ts"].(float64); ts < before || ts > after {
			t.Errorf("last_success_ts = %v, want between %v and %v", mc["last_success_ts"], before, after)
		}
	})

	t.Run("a turn that was interrupted or is still running is neither a success nor a failure", func(t *testing.T) {
		for _, status := range []string{"interrupted", "inProgress", ""} {
			t.Run(status, func(t *testing.T) {
				fake := interceptCodexPosts(t, http.StatusOK, nil)
				s := newSession()

				s.recordTurnOutcome(turn(status, float64(1720000200),
					map[string]any{"message": "stopped", "codexErrorInfo": "other", "additionalDetails": nil}))
				if len(fake.posts) != 0 {
					t.Fatalf("a %q turn sent %+v, want nothing", status, fake.posts)
				}
				s.reportIdentity()

				if want := []codexPost{identityPost(nil)}; !reflect.DeepEqual(fake.posts, want) {
					t.Errorf("the heartbeat after a %q turn sent %+v, want %+v", status, fake.posts, want)
				}
				if s.pane.Len() != 0 {
					t.Errorf("the pane shows %q, want nothing", s.pane.String())
				}
			})
		}
	})

	t.Run("a failed turn is reported at once under its kind", func(t *testing.T) {
		cases := []struct {
			name     string
			info     any
			wantKind string
			wantCode string
		}{
			{"unauthorized", "unauthorized", "auth", "unauthorized"},
			{"rate limit with no snapshot", "rateLimitExceeded", "rate_limit", "rateLimitExceeded"},
			{"session budget", "sessionBudgetExceeded", "rate_limit", "sessionBudgetExceeded"},
			{"usage limit", "usageLimitExceeded", "rate_limit", "usageLimitExceeded"},
			{"overloaded", "serverOverloaded", "server", "serverOverloaded"},
			{"internal error", "internalServerError", "server", "internalServerError"},
			{"connection failure carries its name as the code",
				map[string]any{"httpConnectionFailed": map[string]any{"httpStatusCode": float64(502)}},
				"server", "httpConnectionFailed"},
			{"stream connection failure",
				map[string]any{"responseStreamConnectionFailed": map[string]any{"httpStatusCode": nil}},
				"server", "responseStreamConnectionFailed"},
			{"stream disconnected",
				map[string]any{"responseStreamDisconnected": map[string]any{"httpStatusCode": nil}},
				"server", "responseStreamDisconnected"},
			{"too many failed attempts",
				map[string]any{"responseTooManyFailedAttempts": map[string]any{"httpStatusCode": float64(500)}},
				"server", "responseTooManyFailedAttempts"},
			{"any other variant", "contextWindowExceeded", "other", "contextWindowExceeded"},
			{"any other object variant",
				map[string]any{"activeTurnNotSteerable": map[string]any{"turnKind": "review"}},
				"other", "activeTurnNotSteerable"},
			{"no error info", nil, "other", "unknown"},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				fake := interceptCodexPosts(t, http.StatusOK, nil)
				s := newSession()

				s.recordTurnOutcome(failedWith(tc.info))

				want := []codexPost{failurePost(map[string]any{"ts": float64(1720000300), "kind": tc.wantKind,
					"code": tc.wantCode, "resets_at": nil}, map[string]any{})}
				if !reflect.DeepEqual(fake.posts, want) {
					t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
				}
				wantPane := []string{"turn failed · " + tc.wantCode}
				if tc.wantCode == "usageLimitExceeded" {
					wantPane = append(wantPane, "usage limit: waiting for it to lift")
				}
				if got, want := s.paneLines(t), wantPane; !reflect.DeepEqual(got, want) {
					t.Errorf("the pane shows %q, want %q", got, want)
				}
			})
		}
	})

	t.Run("a failure carries the success time already seen", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newSession()

		s.recordTurnOutcome(turn("completed", float64(1720000200), nil))
		s.recordTurnOutcome(failedWith("serverOverloaded"))

		want := []codexPost{failurePost(map[string]any{"ts": float64(1720000300), "kind": "server",
			"code": "serverOverloaded", "resets_at": nil},
			map[string]any{"last_success_ts": float64(1720000200)})}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
	})

	t.Run("a same-second failure stays newer than its completed agent message", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newSession()

		s.handleItemCompleted(map[string]any{
			"completedAtMs": float64(1720000200123),
			"item":          map[string]any{"id": "msg_1", "type": "agentMessage", "text": "Trying a tool."},
		})
		s.recordTurnOutcome(turn("failed", float64(1720000200),
			map[string]any{"codexErrorInfo": "usageLimitExceeded"}))

		if len(fake.posts) != 2 {
			t.Fatalf("the sidecar sent %d reports, want one success and one failure", len(fake.posts))
		}
		modelCall, _ := fake.posts[1].body["model_call"].(map[string]any)
		lastSuccessTs, _ := modelCall["last_success_ts"].(float64)
		failure, _ := modelCall["last_failure"].(map[string]any)
		failureTs, _ := failure["ts"].(float64)
		if failureTs <= lastSuccessTs {
			t.Errorf("failure.ts = %v, want greater than last_success_ts %v", failureTs, lastSuccessTs)
		}

		s.handleItemCompleted(map[string]any{
			"completedAtMs": float64(1720000201123),
			"item":          map[string]any{"id": "msg_2", "type": "agentMessage", "text": "I can continue."},
		})
		if len(fake.posts) != 3 {
			t.Errorf("a success after the newer failure sent %d reports, want an immediate third report", len(fake.posts))
		}
	})

	t.Run("a failed turn without completedAt is stamped with the time it was seen", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newSession()
		before := float64(time.Now().Unix())

		s.recordTurnOutcome(turn("failed", nil,
			map[string]any{"message": "boom", "codexErrorInfo": "serverOverloaded", "additionalDetails": nil}))

		after := float64(time.Now().Unix() + 1)
		if len(fake.posts) != 1 {
			t.Fatalf("the sidecar sent %+v, want one failure post", fake.posts)
		}
		mc, _ := fake.posts[0].body["model_call"].(map[string]any)
		failure, _ := mc["last_failure"].(map[string]any)
		if ts, _ := failure["ts"].(float64); ts < before || ts > after {
			t.Errorf("last_failure.ts = %v, want between %v and %v", failure["ts"], before, after)
		}
	})

	t.Run("a rate limit takes its reset time from the exhausted window of the merged snapshot", func(t *testing.T) {
		cases := []struct {
			name      string
			snapshots []map[string]any
			want      any
		}{
			{
				name: "the exhausted window's reset",
				snapshots: []map[string]any{{
					"primary":   map[string]any{"windowDurationMins": float64(300), "usedPercent": float64(100), "resetsAt": float64(1720003600)},
					"secondary": map[string]any{"windowDurationMins": float64(10080), "usedPercent": float64(40), "resetsAt": float64(1720500000)},
				}},
				want: float64(1720003600),
			},
			{
				name: "both exhausted: the later reset, when the limit actually lifts",
				snapshots: []map[string]any{{
					"primary":   map[string]any{"windowDurationMins": float64(300), "usedPercent": float64(100), "resetsAt": float64(1720003600)},
					"secondary": map[string]any{"windowDurationMins": float64(10080), "usedPercent": float64(100), "resetsAt": float64(1720500000)},
				}},
				want: float64(1720500000),
			},
			{
				name: "a sparse update keeps the window it did not mention",
				snapshots: []map[string]any{
					{
						"primary":   map[string]any{"windowDurationMins": float64(300), "usedPercent": float64(20), "resetsAt": float64(1720003600)},
						"secondary": map[string]any{"windowDurationMins": float64(10080), "usedPercent": float64(100), "resetsAt": float64(1720500000)},
					},
					{"primary": map[string]any{"windowDurationMins": float64(300), "usedPercent": float64(30), "resetsAt": float64(1720003600)}},
				},
				want: float64(1720500000),
			},
			{
				name: "no window exhausted: the reset is unknown",
				snapshots: []map[string]any{{
					"primary": map[string]any{"windowDurationMins": float64(300), "usedPercent": float64(99), "resetsAt": float64(1720003600)},
				}},
				want: nil,
			},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				fake := interceptCodexPosts(t, http.StatusOK, nil)
				s := newSession()
				for _, snapshot := range tc.snapshots {
					s.reportRateLimits(snapshot)
				}
				before := len(fake.posts)

				s.recordTurnOutcome(failedWith("usageLimitExceeded"))

				want := []codexPost{failurePost(map[string]any{"ts": float64(1720000300), "kind": "rate_limit",
					"code": "usageLimitExceeded", "resets_at": tc.want}, map[string]any{})}
				if !reflect.DeepEqual(fake.posts[before:], want) {
					t.Errorf("the sidecar sent %+v, want %+v", fake.posts[before:], want)
				}
			})
		}
	})

	t.Run("a non-rate-limit failure never carries a reset time", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newSession()
		s.reportRateLimits(map[string]any{"primary": map[string]any{
			"windowDurationMins": float64(300), "usedPercent": float64(100), "resetsAt": float64(1720003600)}})
		before := len(fake.posts)

		s.recordTurnOutcome(failedWith("serverOverloaded"))

		want := []codexPost{failurePost(map[string]any{"ts": float64(1720000300), "kind": "server",
			"code": "serverOverloaded", "resets_at": nil}, map[string]any{})}
		if !reflect.DeepEqual(fake.posts[before:], want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts[before:], want)
		}
	})
}

func TestCodexSessionRecordCompaction(t *testing.T) {
	compaction := func(id string) map[string]any {
		return map[string]any{"item": map[string]any{"type": "contextCompaction", "id": id}}
	}

	t.Run("ignored signals", func(t *testing.T) {
		cases := []struct {
			name   string
			params map[string]any
		}{
			{name: "no item", params: map[string]any{}},
			{name: "a null item", params: map[string]any{"item": nil}},
			{name: "another kind of item", params: map[string]any{
				"item": map[string]any{"type": "assistantMessage", "id": "i_1"}}},
			{name: "an anonymous echo", params: compaction("")},
			{name: "an item with no id at all", params: map[string]any{
				"item": map[string]any{"type": "contextCompaction"}}},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				s := newCodexTestSession()

				s.recordCompaction(tc.params)

				if s.compactions != 0 || s.forceUsageReport || s.pane.Len() != 0 {
					t.Errorf("count=%d force=%v pane=%q, want 0, false and nothing",
						s.compactions, s.forceUsageReport, s.pane.String())
				}
			})
		}
	})

	t.Run("a sub-agent thread's compaction is not counted as the main agent's", func(t *testing.T) {
		s := newCodexTestSession()
		params := compaction("i_sub")
		params["threadId"] = "th_sub"

		s.recordCompaction(params)

		if s.compactions != 0 || s.forceUsageReport || s.pane.Len() != 0 {
			t.Errorf("count=%d force=%v pane=%q, want 0, false and nothing",
				s.compactions, s.forceUsageReport, s.pane.String())
		}
	})

	t.Run("each item is counted once, however often it is replayed", func(t *testing.T) {
		s := newCodexTestSession()

		s.recordCompaction(compaction("i_1"))
		if !s.forceUsageReport {
			t.Error("a compaction did not force the next usage report")
		}
		s.recordCompaction(compaction("i_1"))
		s.recordCompaction(compaction("i_2"))
		s.recordCompaction(compaction("i_1"))

		if s.compactions != 2 {
			t.Errorf("compactions = %d, want 2", s.compactions)
		}
		want := []string{"context compacted · count 1", "context compacted · count 2"}
		if got := s.paneLines(t); !reflect.DeepEqual(got, want) {
			t.Errorf("the pane shows %q, want %q", got, want)
		}
	})
}

func TestCodexSessionHandleItemCompleted(t *testing.T) {
	t.Run("a success retries immediately after the preceding success report was not delivered", func(t *testing.T) {
		for _, tc := range []struct {
			name   string
			status int
			err    error
		}{
			{name: "server unavailable", status: http.StatusServiceUnavailable},
			{name: "connection refused", err: errors.New("connection refused")},
		} {
			t.Run(tc.name, func(t *testing.T) {
				fake := interceptCodexPosts(t, tc.status, tc.err)
				s := newCodexTestSession()
				s.base, s.token, s.account = "https://x.test", "tok", "codex:abc"
				s.lastFailureTs = 1720000200
				s.handleItemCompleted(map[string]any{
					"completedAtMs": float64(1720000201123),
					"item":          map[string]any{"id": "msg_1", "type": "agentMessage", "text": "OK"},
				})
				fake.status, fake.err = http.StatusOK, nil
				s.handleItemCompleted(map[string]any{
					"completedAtMs": float64(1720000202123),
					"item":          map[string]any{"id": "msg_2", "type": "agentMessage", "text": "OK"},
				})
				want := []codexPost{
					{method: http.MethodPost, url: "https://x.test/api/monitoring/telemetry", auth: "Bearer tok", ctype: "application/json", body: map[string]any{
						"runtime": "codex", "account": "codex:abc", "account_label": "ChatGPT", "model_call": map[string]any{"last_success_ts": float64(1720000201.123)},
					}},
					{method: http.MethodPost, url: "https://x.test/api/monitoring/telemetry", auth: "Bearer tok", ctype: "application/json", body: map[string]any{
						"runtime": "codex", "account": "codex:abc", "account_label": "ChatGPT", "model_call": map[string]any{"last_success_ts": float64(1720000202.123)},
					}},
				}
				if !reflect.DeepEqual(fake.posts, want) {
					t.Fatalf("the sidecar sent %+v, want %+v", fake.posts, want)
				}
			})
		}
	})
	t.Run("a completed agent message reports its success immediately", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newCodexTestSession()
		s.base, s.token, s.account = "https://x.test", "tok", "codex:abc"

		s.handleItemCompleted(map[string]any{
			"completedAtMs": float64(1720000200123),
			"item":          map[string]any{"id": "msg_1", "type": "agentMessage", "text": "OK"},
		})

		want := []codexPost{{
			method: http.MethodPost, url: "https://x.test/api/monitoring/telemetry",
			auth: "Bearer tok", ctype: "application/json",
			body: map[string]any{
				"runtime": "codex", "account": "codex:abc", "account_label": "ChatGPT",
				"model_call": map[string]any{"last_success_ts": float64(1720000200123) / 1000},
			},
		}}
		if !reflect.DeepEqual(fake.posts, want) {
			t.Errorf("the sidecar sent %+v, want %+v", fake.posts, want)
		}
		if s.lastSuccessTs != float64(1720000200123)/1000 {
			t.Errorf("lastSuccessTs = %v, want %v", s.lastSuccessTs, float64(1720000200123)/1000)
		}
	})

	t.Run("a recent success is carried by the next identity heartbeat", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newCodexTestSession()
		s.base, s.token, s.account = "https://x.test", "tok", "codex:abc"

		for _, completedAtMs := range []float64{1720000200123, 1720000201123} {
			s.handleItemCompleted(map[string]any{
				"completedAtMs": completedAtMs,
				"item":          map[string]any{"id": "msg_1", "type": "agentMessage"},
			})
		}
		if len(fake.posts) != 1 {
			t.Fatalf("two successes inside the throttle window sent %d reports, want one", len(fake.posts))
		}
		if s.lastSuccessTs != float64(1720000201123)/1000 {
			t.Errorf("lastSuccessTs = %v, want the latest item time %v", s.lastSuccessTs, float64(1720000201123)/1000)
		}

		s.reportIdentity()
		if len(fake.posts) != 2 {
			t.Fatalf("the identity heartbeat sent %d reports, want the latest success", len(fake.posts))
		}
		modelCall, _ := fake.posts[1].body["model_call"].(map[string]any)
		if got, want := modelCall["last_success_ts"], float64(1720000201123)/1000; got != want {
			t.Errorf("heartbeat last_success_ts = %v, want %v", got, want)
		}
	})

	t.Run("a success 30 seconds after the last report is sent immediately", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newCodexTestSession()
		s.base, s.token, s.account = "https://x.test", "tok", "codex:abc"

		for _, completedAtMs := range []float64{1720000200000, 1720000230000} {
			s.handleItemCompleted(map[string]any{
				"completedAtMs": completedAtMs,
				"item":          map[string]any{"id": "msg_1", "type": "agentMessage"},
			})
		}
		if len(fake.posts) != 2 {
			t.Errorf("successes spanning 30 seconds sent %d reports, want two", len(fake.posts))
		}
	})

	t.Run("user and tool items do not report a model success", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newCodexTestSession()
		s.base, s.token, s.account = "https://x.test", "tok", "codex:abc"
		s.lastSuccessTs = 1720000100

		for _, itemType := range []string{"userMessage", "commandExecution", "contextCompaction"} {
			s.handleItemCompleted(map[string]any{
				"completedAtMs": float64(1720000200123),
				"item":          map[string]any{"id": "item_1", "type": itemType},
			})
		}

		if s.lastSuccessTs != 1720000100 {
			t.Errorf("lastSuccessTs = %v, want the prior value 1720000100", s.lastSuccessTs)
		}
		if len(fake.posts) != 0 {
			t.Errorf("non-agent items sent telemetry %+v", fake.posts)
		}
		if s.compactions != 1 {
			t.Errorf("compactions = %d, want context compaction to remain recorded", s.compactions)
		}
	})

	t.Run("an older completed agent message never moves success time back", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		s := newCodexTestSession()
		s.base, s.token, s.account = "https://x.test", "tok", "codex:abc"
		s.lastSuccessTs = 1720000300

		s.handleItemCompleted(map[string]any{
			"completedAtMs": float64(1720000200123),
			"item":          map[string]any{"id": "msg_1", "type": "agentMessage"},
		})

		if s.lastSuccessTs != 1720000300 {
			t.Errorf("lastSuccessTs = %v, want the newer value 1720000300", s.lastSuccessTs)
		}
		if len(fake.posts) != 0 {
			t.Errorf("an older success sent telemetry %+v", fake.posts)
		}
	})
}

func TestCodexSessionHandleServerRequest(t *testing.T) {
	cases := []struct {
		name string
		msg  appServerMessage
		want map[string]any
	}{
		{
			name: "a user-input request is refused with the open-it-yourself instruction",
			msg: appServerMessage{"id": "req-7", "method": "item/tool/requestUserInput",
				"params": map[string]any{"questions": []any{
					map[string]any{"id": "q1"},
					map[string]any{"id": "q2", "isSecret": true},
				}}},
			want: map[string]any{"id": "req-7", "result": map[string]any{"answers": map[string]any{
				"q1": map[string]any{"answers": []any{codexOpenYourOwnCardMessage(map[string]any{})}},
				"q2": map[string]any{"answers": []any{
					codexOpenYourOwnCardMessage(map[string]any{"isSecret": true})}},
			}}},
		},
		{
			name: "a request with no questions answers with an empty answer set",
			msg: appServerMessage{"id": float64(4), "method": "item/tool/requestUserInput",
				"params": map[string]any{}},
			want: map[string]any{"id": float64(4),
				"result": map[string]any{"answers": map[string]any{}}},
		},
		{
			name: "an elicitation is declined",
			msg:  appServerMessage{"id": float64(5), "method": "mcpServer/elicitation/request"},
			want: map[string]any{"id": float64(5), "result": map[string]any{"action": "decline"}},
		},
		{
			name: "anything else is answered as unsupported",
			msg:  appServerMessage{"id": float64(6), "method": "session/somethingNew"},
			want: map[string]any{"id": float64(6), "error": map[string]any{
				"code":    float64(-32601),
				"message": "OffiCraft sidecar does not support this server request"}},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := newCodexTestSession()

			s.handleServerRequest(tc.msg)

			if got, want := s.sent(t), []map[string]any{tc.want}; !reflect.DeepEqual(got, want) {
				t.Errorf("the sidecar answered %v, want %v", got, want)
			}
			want := []string{"native user-input request → OffiCraft reply card"}
			if got := s.paneLines(t); !reflect.DeepEqual(got, want) {
				t.Errorf("the pane shows %q, want %q", got, want)
			}
		})
	}
}

func TestRunCodexSession(t *testing.T) {
	env := envMap(map[string]string{"OC_BASE": "https://x.test", "OC_TOKEN": "tok"})

	t.Run("incomplete launch parameters are refused before anything starts", func(t *testing.T) {
		cases := []struct {
			name string
			argv []string
		}{
			{name: "nothing at all", argv: nil},
			{name: "no codex binary", argv: []string{"--workdir", "/w", "--persona", "/w/P.md"}},
			{name: "no workdir", argv: []string{"--codex-bin", "/bin/true", "--persona", "/w/P.md"}},
			{name: "no persona", argv: []string{"--codex-bin", "/bin/true", "--workdir", "/w"}},
			{name: "an unknown flag", argv: []string{"--nope"}},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				out := &bytes.Buffer{}

				code := runCodexSession(tc.argv, env, out)

				if code != 2 {
					t.Errorf("runCodexSession returned %d, want 2", code)
				}
				if !strings.HasSuffix(out.String(), "codex-session: missing required launch parameters\n") {
					t.Errorf("runCodexSession printed %q, want it to end with the missing-parameters line",
						out.String())
				}
			})
		}
	})

	t.Run("a missing or blank boot file is refused before the app server starts", func(t *testing.T) {
		empty, blank := "", " \n\t\n"
		cases := []struct {
			name    string
			content *string
		}{
			{name: "no file", content: nil},
			{name: "an empty file", content: &empty},
			{name: "only whitespace", content: &blank},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				work := t.TempDir()
				persona := filepath.Join(work, "P.md")
				if tc.content != nil {
					if err := os.WriteFile(persona, []byte(*tc.content), 0o600); err != nil {
						t.Fatalf("stage persona: %v", err)
					}
				}
				started := filepath.Join(work, "started")
				codexBin := filepath.Join(work, "codex")
				if err := os.WriteFile(codexBin, []byte("#!/bin/sh\ntouch "+started+"\n"), 0o755); err != nil {
					t.Fatalf("stage codex stub: %v", err)
				}
				out := &lockedBuffer{}

				code := runCodexSession([]string{
					"--codex-bin", codexBin, "--workdir", work, "--persona", persona,
				}, env, out)

				if code != 2 {
					t.Errorf("runCodexSession returned %d, want 2", code)
				}
				if want := "codex-session: no boot file at " + persona + ", refusing to boot without one\n"; out.String() != want {
					t.Errorf("runCodexSession printed %q, want %q", out.String(), want)
				}
				if _, err := os.Stat(started); err == nil {
					t.Error("the app server was started without a boot file")
				}
			})
		}
	})

	t.Run("thread/start carries the whole boot file as developer instructions", func(t *testing.T) {
		t.Setenv("HOME", t.TempDir())
		work := t.TempDir()
		persona := filepath.Join(work, "persona.md")
		personaText := "# 身分\n" + strings.Repeat("一行很長的開機檔內容。\n", 4000) +
			"# 啟動步驟（Boot Sequence）\n最後一行 `$HOME` \"q\" \\ $(x) <b>&\n"
		if err := os.WriteFile(persona, []byte(personaText), 0o600); err != nil {
			t.Fatalf("stage persona: %v", err)
		}
		captured := filepath.Join(work, "thread_start.json")
		script := "#!/bin/sh\n" +
			"while IFS= read -r line; do\n" +
			"  case \"$line\" in\n" +
			"    *'\"method\":\"initialize\"'*) echo '{\"id\":1,\"result\":{}}' ;;\n" +
			"    *'\"method\":\"account/rateLimits/read\"'*) echo '{\"id\":2,\"result\":{}}' ;;\n" +
			"    *'\"method\":\"thread/start\"'*) printf '%s\\n' \"$line\" > " + captured + "; exit 0 ;;\n" +
			"  esac\n" +
			"done\n"
		codexBin := filepath.Join(work, "codex")
		if err := os.WriteFile(codexBin, []byte(script), 0o755); err != nil {
			t.Fatalf("stage codex stub: %v", err)
		}
		out := &lockedBuffer{}

		code := runCodexSession([]string{
			"--codex-bin", codexBin, "--workdir", work, "--persona", persona, "--model", "gpt-5-codex",
		}, env, out)

		if code != 1 {
			t.Errorf("runCodexSession returned %d, want 1 (the stub exits at thread/start)", code)
		}
		raw, err := os.ReadFile(captured)
		if err != nil {
			t.Fatalf("the app server never received thread/start: %v (pane: %q)", err, out.String())
		}
		var msg struct {
			Params struct {
				DeveloperInstructions string `json:"developerInstructions"`
			} `json:"params"`
		}
		if err := json.Unmarshal(raw, &msg); err != nil {
			t.Fatalf("thread/start is not JSON: %v", err)
		}
		got := msg.Params.DeveloperInstructions
		if want := "Everything after the \"---\" line below is your OffiCraft boot file, in full (the same text as " +
			persona + ")."; !strings.HasPrefix(got, want) {
			t.Errorf("developerInstructions =\n%q\nwant it to start with\n%q", got, want)
		}
		if want := "The explicit OffiCraft launch model is gpt-5-codex."; !strings.Contains(got, want) {
			t.Errorf("developerInstructions =\n%q\nwant it to carry %q", got, want)
		}
		if !strings.HasSuffix(got, "\n---\n"+personaText) {
			t.Errorf("developerInstructions does not end with the boot file verbatim: %q", got)
		}
	})

	t.Run("a member pointed at the local entry sends its secret with station requests and MCP calls", func(t *testing.T) {
		t.Setenv("HOME", t.TempDir())
		var mu sync.Mutex
		var seen []string
		entry := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			mu.Lock()
			seen = append(seen, r.Method+" "+r.URL.Path+" secret="+r.Header.Get(localSecretHeader))
			mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		}))
		defer entry.Close()
		work := t.TempDir()
		captured := filepath.Join(work, "thread_start.json")
		script := "#!/bin/sh\n" +
			"while IFS= read -r line; do\n" +
			"  case \"$line\" in\n" +
			"    *'\"method\":\"initialize\"'*) echo '{\"id\":1,\"result\":{}}' ;;\n" +
			"    *'\"method\":\"account/rateLimits/read\"'*) echo '{\"id\":2,\"result\":{}}' ;;\n" +
			"    *'\"method\":\"thread/start\"'*) printf '%s\\n' \"$line\" > " + captured + "; exit 0 ;;\n" +
			"  esac\n" +
			"done\n"
		codexBin := filepath.Join(work, "codex")
		if err := os.WriteFile(codexBin, []byte(script), 0o755); err != nil {
			t.Fatalf("stage codex stub: %v", err)
		}
		entryEnv := envMap(map[string]string{"OC_BASE": entry.URL, "OC_TOKEN": "tok", "OC_LOCAL_SECRET": "s3"})

		runCodexSession([]string{"--codex-bin", codexBin, "--workdir", work, "--persona", stagePersona(t, work)}, entryEnv, &lockedBuffer{})

		mu.Lock()
		got := append([]string(nil), seen...)
		mu.Unlock()
		if want := []string{"POST /api/monitoring/telemetry secret=s3"}; !reflect.DeepEqual(got, want) {
			t.Errorf("the entry saw %q, want %q", got, want)
		}
		var msg struct {
			Params struct {
				Config struct {
					MCPServers map[string]struct {
						URL     string            `json:"url"`
						Headers map[string]string `json:"http_headers"`
					} `json:"mcp_servers"`
				} `json:"config"`
			} `json:"params"`
		}
		if err := json.Unmarshal([]byte(readTestFile(t, captured)), &msg); err != nil {
			t.Fatalf("thread/start is not JSON: %v", err)
		}
		oc := msg.Params.Config.MCPServers["officraft"]
		wantHeaders := map[string]string{"Authorization": "Bearer tok", "X-OC-Local-Secret": "s3"}
		if oc.URL != entry.URL+"/api/mcp" || !reflect.DeepEqual(oc.Headers, wantHeaders) {
			t.Errorf("MCP server = %+v, want %s/api/mcp with headers %v", oc, entry.URL, wantHeaders)
		}
	})

	t.Run("an unlaunchable codex binary is reported", func(t *testing.T) {
		work := t.TempDir()
		out := &lockedBuffer{}

		code := runCodexSession([]string{
			"--codex-bin", filepath.Join(work, "no-such-codex"),
			"--workdir", work, "--persona", stagePersona(t, work),
		}, env, out)

		if code != 1 {
			t.Errorf("runCodexSession returned %d, want 1", code)
		}
		if !strings.HasPrefix(out.String(), "codex-session: start app-server: ") {
			t.Errorf("runCodexSession printed %q, want a start app-server failure", out.String())
		}
	})

	t.Run("an app server that never answers initialize ends the session", func(t *testing.T) {
		t.Setenv("HOME", t.TempDir())
		work := t.TempDir()
		codexBin := filepath.Join(work, "codex")
		script := "#!/bin/sh\nprintf '%s\\n' \"$1\" >&2\nexit 0\n"
		if err := os.WriteFile(codexBin, []byte(script), 0o755); err != nil {
			t.Fatalf("stage codex stub: %v", err)
		}
		out := &lockedBuffer{}

		code := runCodexSession([]string{
			"--codex-bin", codexBin, "--workdir", work,
			"--persona", stagePersona(t, work), "--model", "gpt-5-codex",
		}, env, out)

		if code != 1 {
			t.Errorf("runCodexSession returned %d, want 1", code)
		}
		if !strings.Contains(out.String(),
			"codex-session: initialize: app-server exited before responding\n") {
			t.Errorf("runCodexSession printed %q, want the initialize failure", out.String())
		}
		if !strings.Contains(out.String(), "app-server\n") {
			t.Errorf("the stub was run as %q, want it invoked with the app-server subcommand", out.String())
		}
	})

	t.Run("an --effort this warden does not know runs at medium and is announced in the pane", func(t *testing.T) {
		run := func(effort string) string {
			work := t.TempDir()
			t.Setenv("HOME", work)
			codexBin := filepath.Join(work, "codex")
			if err := os.WriteFile(codexBin, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
				t.Fatalf("stage codex stub: %v", err)
			}
			out := &lockedBuffer{}
			runCodexSession([]string{
				"--codex-bin", codexBin, "--workdir", work,
				"--persona", stagePersona(t, work), "--effort", effort,
			}, env, out)
			return out.String()
		}

		got := run("bogus")
		const wantLine = "[codex] --effort \"bogus\" is not a level this warden knows; running at \"medium\"\n"
		if !strings.Contains(got, wantLine) {
			t.Errorf("runCodexSession printed %q, want it to carry %q", got, wantLine)
		}
		if i, j := strings.Index(got, wantLine), strings.Index(got, "[codex] App Server started"); i < 0 || j < 0 || i > j {
			t.Errorf("runCodexSession printed %q, want the effort announcement before the session even starts", got)
		}
		for _, effort := range []string{"low", "medium", "high", "xhigh", "max", ""} {
			if out := run(effort); strings.Contains(out, "is not a level this warden knows") {
				t.Errorf("effort %q is a level this warden knows, but the pane said %q", effort, out)
			}
		}
	})
	t.Run("the listener child sends complete distinct messages and receives an ack", func(t *testing.T) {
		work := t.TempDir()
		t.Setenv("HOME", work)
		capture := filepath.Join(work, "requests")
		verdict := filepath.Join(work, "ack")
		codexBin := filepath.Join(work, "codex")
		app := "#!/bin/sh\nboot=1\nwhile IFS= read -r line; do\n" +
			" printf '%s\\n' \"$line\" >> " + shellQuote(capture) + "\n" +
			" id=$(printf '%s' \"$line\" | sed -E 's/.*\"id\":([0-9]+).*/\\1/')\n" +
			" case \"$line\" in\n" +
			" *'\"method\":\"initialize\"'*|*'\"method\":\"account/rateLimits/read\"'*) printf '{\"id\":%s,\"result\":{}}\\n' \"$id\" ;;\n" +
			" *'\"method\":\"thread/start\"'*) printf '{\"id\":%s,\"result\":{\"thread\":{\"id\":\"th\"}}}\\n' \"$id\" ;;\n" +
			" *'\"method\":\"turn/start\"'*) echo '{\"method\":\"turn/started\",\"params\":{\"turn\":{\"id\":\"live\"}}}'; if [ \"$boot\" = 1 ]; then boot=0; echo '{\"method\":\"turn/completed\",\"params\":{\"turn\":{\"status\":\"interrupted\"}}}'; fi ;;\n" +
			" *'\"method\":\"turn/steer\"'*) printf '{\"id\":%s,\"result\":{}}\\n' \"$id\" ;;\n" +
			" esac\ndone\n"
		listener := "#!/bin/bash\n[ \"$1\" = listen ] && [ \"$2\" = --deliver-codex ] && [ \"$OC_LISTEN_ACK\" = 1 ] || exit 2\n" +
			"printf '%s\\n' " +
			shellQuote(`{"text":"[ocagent] listen: connected\n"}`) + " " +
			shellQuote(`{"text":"[ocagent] chat from owner: single\n"}`) + " " +
			shellQuote(`{"text":"[ocagent] chat from mira: first\n\n    last \"q\"\n"}`) + " " +
			shellQuote(`{"text":"[ocagent] recycle: stop\n[ocagent] recycle: finish\n"}`) + " " +
			shellQuote(`{"text":"[ocagent] listen: batch b-1\n"}`) + "\n" +
			"IFS= read -r -t 3 ack || exit 3\nprintf '%s\\n' \"$ack\" > " + shellQuote(verdict) + "\n"
		for name, body := range map[string]string{codexBin: app, filepath.Join(work, "ocagent"): listener} {
			if err := os.WriteFile(name, []byte(body), 0o755); err != nil {
				t.Fatal(err)
			}
		}
		out := &lockedBuffer{}
		code := runCodexSession([]string{"--codex-bin", codexBin, "--workdir", work, "--persona", stagePersona(t, work)}, envMap(map[string]string{"OC_BASE": "://invalid", "OC_TOKEN": "tok"}), out)
		if code != 1 {
			t.Fatalf("code=%d, out=%q", code, out.String())
		}
		raw, err := os.ReadFile(capture)
		if err != nil {
			t.Fatal(err)
		}
		var texts []string
		for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
			var msg appServerMessage
			if err := json.Unmarshal([]byte(line), &msg); err != nil {
				t.Fatal(err)
			}
			if msg["method"] != "turn/start" && msg["method"] != "turn/steer" {
				continue
			}
			params := msg["params"].(map[string]any)
			input := params["input"].([]any)
			if len(input) != 1 {
				t.Fatalf("input=%v", input)
			}
			texts = append(texts, input[0].(map[string]any)["text"].(string))
		}
		want := []string{"Start.", "[OffiCraft sidecar] Your event stream (SSE) is now connected. Continue with the steps in your boot instructions that come after SSE is connected (take stock of the tasks in your hands that are not finished yet, and start moving them forward).", "[ocagent] chat from owner: single", "[ocagent] chat from mira: first\n\n    last \"q\"", "[ocagent] recycle: stop\n[ocagent] recycle: finish"}
		if !reflect.DeepEqual(texts, want) {
			t.Fatalf("texts=%q, want=%q; out=%q", texts, want, out.String())
		}
		ack, err := os.ReadFile(verdict)
		if err != nil {
			t.Fatal(err)
		}
		if string(ack) != "ack b-1\n" {
			t.Fatalf("ack=%q", ack)
		}
	})

	t.Run("a completed assistant item in the app-server stream reports success immediately", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		work := t.TempDir()
		t.Setenv("HOME", work)
		codexBin := filepath.Join(work, "codex")
		script := "#!/bin/sh\n" +
			"while IFS= read -r line; do\n" +
			"  case \"$line\" in\n" +
			"    *'\"method\":\"initialize\"'*) echo '{\"id\":1,\"result\":{}}' ;;\n" +
			"    *'\"method\":\"account/rateLimits/read\"'*) echo '{\"id\":2,\"result\":{}}' ;;\n" +
			"    *'\"method\":\"thread/start\"'*) echo '{\"id\":3,\"result\":{\"thread\":{\"id\":\"th_1\"}}}' ;;\n" +
			"    *'\"method\":\"turn/start\"'*) echo '{\"method\":\"item/completed\",\"params\":{\"item\":{\"type\":\"agentMessage\"},\"completedAtMs\":1720000200123}}'; exit 0 ;;\n" +
			"  esac\n" +
			"done\n"
		if err := os.WriteFile(codexBin, []byte(script), 0o755); err != nil {
			t.Fatalf("stage codex stub: %v", err)
		}
		out := &lockedBuffer{}

		code := runCodexSession([]string{
			"--codex-bin", codexBin, "--workdir", work,
			"--persona", stagePersona(t, work), "--model", "gpt-6-luna",
		}, env, out)

		if code != 1 {
			t.Errorf("runCodexSession returned %d, want 1 after the fake app server exits", code)
		}
		var successReports []codexPost
		for _, post := range fake.posts {
			modelCall, _ := post.body["model_call"].(map[string]any)
			if _, ok := modelCall["last_success_ts"]; ok {
				successReports = append(successReports, post)
			}
		}
		if len(successReports) != 1 {
			t.Fatalf("the sidecar sent %d success telemetry reports in %+v, want one", len(successReports), fake.posts)
		}
		if ts := successReports[0].body["model_call"].(map[string]any)["last_success_ts"]; ts != float64(1720000200123)/1000 {
			t.Errorf("last_success_ts = %v, want %v", ts, float64(1720000200123)/1000)
		}
	})

	t.Run("activity follows main and sub-agent turns and goes out again when the listener connects", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		now := time.Unix(1720000000, 0)
		stubCodexNow(t, &now)
		work := t.TempDir()
		t.Setenv("HOME", work)
		app := "#!/bin/sh\nboot=1\nwhile IFS= read -r line; do\n" +
			" id=$(printf '%s' \"$line\" | sed -E 's/.*\"id\":([0-9]+).*/\\1/')\n" +
			" case \"$line\" in\n" +
			" *'\"method\":\"initialize\"'*|*'\"method\":\"account/rateLimits/read\"'*) printf '{\"id\":%s,\"result\":{}}\\n' \"$id\" ;;\n" +
			" *'\"method\":\"thread/start\"'*) printf '{\"id\":%s,\"result\":{\"thread\":{\"id\":\"th_1\"}}}\\n' \"$id\" ;;\n" +
			" *'\"method\":\"turn/start\"'*) if [ \"$boot\" = 1 ]; then boot=0\n" +
			"   echo '{\"method\":\"turn/started\",\"params\":{\"threadId\":\"th_1\",\"turn\":{\"id\":\"t1\"}}}'\n" +
			"   echo '{\"method\":\"turn/started\",\"params\":{\"threadId\":\"th_sub\",\"turn\":{\"id\":\"ts\"}}}'\n" +
			"   echo '{\"method\":\"item/started\",\"params\":{\"threadId\":\"th_1\",\"item\":{\"type\":\"subAgentActivity\",\"kind\":\"started\",\"agentThreadId\":\"th_sub\",\"agentPath\":\"/root/scout\"}}}'\n" +
			"   echo '{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th_sub\",\"turn\":{\"id\":\"ts\",\"status\":\"completed\"}}}'\n" +
			"   echo '{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th_1\",\"turn\":{\"id\":\"t1\",\"status\":\"interrupted\"}}}'\n" +
			" fi ;;\n" +
			" esac\ndone\n"
		listener := "#!/bin/sh\nprintf '%s\\n' " + shellQuote(`{"text":"[ocagent] listen: connected\n"}`) + "\n"
		codexBin := filepath.Join(work, "codex")
		for name, body := range map[string]string{codexBin: app, filepath.Join(work, "ocagent"): listener} {
			if err := os.WriteFile(name, []byte(body), 0o755); err != nil {
				t.Fatal(err)
			}
		}
		out := &lockedBuffer{}

		code := runCodexSession([]string{"--codex-bin", codexBin, "--workdir", work, "--persona", stagePersona(t, work)},
			envMap(map[string]string{"OC_BASE": "https://x.test", "OC_TOKEN": "tok"}), out)

		if code != 1 {
			t.Fatalf("code=%d, out=%q", code, out.String())
		}
		var got []codexPost
		for _, post := range fake.posts {
			if post.url == "https://x.test/api/agent/activity" {
				got = append(got, post)
			}
		}
		main := float64(1720000000)
		want := []codexPost{
			activityPost(activitySnapshot(main)),
			activityPost(activitySnapshot(main, activitySubagentItem("th_sub", "sub-agent", main))),
			activityPost(activitySnapshot(main, activitySubagentItem("th_sub", "scout", main))),
			activityPost(activitySnapshot(main)),
			activityPost(activitySnapshot(nil)),
			activityPost(activitySnapshot(nil)),
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("the sidecar sent activity\n  %+v\nwant\n  %+v\nout=%q", got, want, out.String())
		}
	})

	t.Run("the cost prices the main thread and each sub-agent at the model Codex started it with, and goes out with the next heartbeat", func(t *testing.T) {
		fake := interceptCodexPosts(t, http.StatusOK, nil)
		work := t.TempDir()
		t.Setenv("HOME", work)
		usage := func(threadID string, input, cached, output float64) string {
			raw, _ := json.Marshal(map[string]any{"method": "thread/tokenUsage/updated", "params": map[string]any{
				"threadId": threadID, "tokenUsage": map[string]any{
					"last":  codexTestCall(input, cached, output),
					"total": map[string]any{"totalTokens": input + output},
				}}})
			return "   echo " + shellQuote(string(raw)) + "\n"
		}
		app := "#!/bin/sh\nwhile IFS= read -r line; do\n" +
			" id=$(printf '%s' \"$line\" | sed -E 's/.*\"id\":([0-9]+).*/\\1/')\n" +
			" case \"$line\" in\n" +
			" *'\"method\":\"initialize\"'*|*'\"method\":\"account/rateLimits/read\"'*) printf '{\"id\":%s,\"result\":{}}\\n' \"$id\" ;;\n" +
			" *'\"method\":\"thread/start\"'*) printf '{\"id\":%s,\"result\":{\"thread\":{\"id\":\"th_1\"},\"model\":\"gpt-6.2-sol\"}}\\n' \"$id\" ;;\n" +
			" *'\"method\":\"turn/start\"'*)\n" +
			usage("th_1", 100_000, 80_000, 2_000) +
			"   echo '{\"method\":\"item/completed\",\"params\":{\"threadId\":\"th_1\",\"item\":{\"type\":\"subAgentActivity\",\"kind\":\"started\",\"agentThreadId\":\"th_v2\",\"agentPath\":\"/root/scout\",\"model\":\"gpt-6.1-terra\"}}}'\n" +
			usage("th_v2", 10_000, 0, 1_000) +
			"   echo '{\"method\":\"item/completed\",\"params\":{\"threadId\":\"th_1\",\"item\":{\"type\":\"collabAgentToolCall\",\"tool\":\"spawnAgent\",\"senderThreadId\":\"th_1\",\"receiverThreadIds\":[\"th_v1\"],\"model\":\"gpt-6-luna\"}}}'\n" +
			usage("th_v1", 100_000, 80_000, 2_000) +
			"   echo '{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th_1\",\"turn\":{\"id\":\"t1\",\"status\":\"completed\"}}}' ;;\n" +
			" esac\ndone\n"
		listener := "#!/bin/sh\nprintf '%s\\n' " + shellQuote(`{"text":"[ocagent] listen: connected\n"}`) + "\n"
		codexBin := filepath.Join(work, "codex")
		for name, body := range map[string]string{codexBin: app, filepath.Join(work, "ocagent"): listener} {
			if err := os.WriteFile(name, []byte(body), 0o755); err != nil {
				t.Fatal(err)
			}
		}
		out := &lockedBuffer{}

		runCodexSession([]string{"--codex-bin", codexBin, "--workdir", work, "--persona", stagePersona(t, work)},
			envMap(map[string]string{"OC_BASE": "https://x.test", "OC_TOKEN": "tok"}), out)

		var costs []float64
		for _, post := range fake.posts {
			if cost, ok := post.body["cost"].(float64); ok {
				costs = append(costs, cost)
			}
		}
		if len(costs) != 2 {
			t.Fatalf("the sidecar reported costs %v, want one on the first usage and one on the reconnect; out=%q", costs, out.String())
		}
		codexWantUSD(t, costs[0], 0.068)
		codexWantUSD(t, costs[1], 0.068+0.015+0.0038)
	})

	t.Run("a member at its usage limit gets everything it missed in one turn once the limit lifts", func(t *testing.T) {
		savedTick, savedJitter := codexUsageLimitTick, codexResumeJitter
		codexUsageLimitTick, codexResumeJitter = 20*time.Millisecond, func() time.Duration { return 0 }
		t.Cleanup(func() { codexUsageLimitTick, codexResumeJitter = savedTick, savedJitter })
		work := t.TempDir()
		t.Setenv("HOME", work)
		held := `[{"received_ts":1720000000,"text":"[ocagent] chat from owner: before the restart"}]`
		if err := os.WriteFile(filepath.Join(work, "codex-held-events.json"), []byte(held), 0o600); err != nil {
			t.Fatal(err)
		}
		capture := filepath.Join(work, "requests")
		resetsAt := time.Now().Unix() + 3
		full := fmt.Sprintf(`{"rateLimits":{"primary":{"usedPercent":100,"windowDurationMins":300,"resetsAt":%d}}}`, resetsAt)
		free := fmt.Sprintf(`{"rateLimits":{"primary":{"usedPercent":1,"windowDurationMins":300,"resetsAt":%d}}}`, resetsAt+18000)
		app := "#!/bin/sh\nboots=0\nwhile IFS= read -r line; do\n" +
			" id=$(printf '%s' \"$line\" | sed -E 's/.*\"id\":([0-9]+).*/\\1/')\n" +
			" case \"$line\" in\n" +
			" *'\"method\":\"initialize\"'*) printf '{\"id\":%s,\"result\":{}}\\n' \"$id\" ;;\n" +
			" *'\"method\":\"account/rateLimits/read\"'*) if [ \"$(date +%s)\" -lt " + fmt.Sprint(resetsAt) + " ]; then usage=" + shellQuote(full) + "; else usage=" + shellQuote(free) + "; fi\n" +
			"   printf '{\"id\":%s,\"result\":%s}\\n' \"$id\" \"$usage\" ;;\n" +
			" *'\"method\":\"thread/start\"'*) printf '{\"id\":%s,\"result\":{\"thread\":{\"id\":\"th_1\"}}}\\n' \"$id\" ;;\n" +
			" *'\"method\":\"turn/start\"'*) printf '%s\\n' \"$line\" >> " + shellQuote(capture) + "\n" +
			"   echo '{\"method\":\"turn/started\",\"params\":{\"threadId\":\"th_1\",\"turn\":{\"id\":\"t\"}}}'\n" +
			"   case \"$boots\" in\n" +
			"   0) echo '{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th_1\",\"turn\":{\"id\":\"t\",\"status\":\"failed\",\"error\":{\"codexErrorInfo\":\"usageLimitExceeded\"}}}}' ;;\n" +
			"   1) echo '{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th_1\",\"turn\":{\"id\":\"t\",\"status\":\"completed\"}}}' ;;\n" +
			"   *) exit 0 ;;\n" +
			"   esac; boots=$((boots+1)) ;;\n" +
			" esac\ndone\n"
		listener := "#!/bin/sh\nprintf '%s\\n' " + shellQuote(`{"text":"[ocagent] listen: connected\n"}`) + " " +
			shellQuote(`{"text":"[ocagent] chat from owner: during the limit\n"}`) + " " +
			shellQuote(`{"text":"[ocagent] listen: batch 1\n"}`) + "\nexec sleep 30\n"
		codexBin := filepath.Join(work, "codex")
		for name, body := range map[string]string{codexBin: app, filepath.Join(work, "ocagent"): listener} {
			if err := os.WriteFile(name, []byte(body), 0o755); err != nil {
				t.Fatal(err)
			}
		}
		out := &lockedBuffer{}

		runCodexSession([]string{"--codex-bin", codexBin, "--workdir", work, "--persona", stagePersona(t, work)},
			envMap(map[string]string{"OC_BASE": "://invalid", "OC_TOKEN": "tok"}), out)

		raw, err := os.ReadFile(capture)
		if err != nil {
			t.Fatal(err)
		}
		var texts []string
		for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
			var msg struct {
				Params struct{ Input []struct{ Text string } }
			}
			if err := json.Unmarshal([]byte(line), &msg); err != nil || len(msg.Params.Input) != 1 {
				t.Fatalf("turn/start %q: %v", line, err)
			}
			texts = append(texts, regexp.MustCompile(`Received \S+ \S+ \S+`).ReplaceAllString(msg.Params.Input[0].Text, "Received <time>"))
		}
		want := []string{"Start.", "Start.", limitTestResume +
			"\n\nReceived <time>\n[ocagent] chat from owner: before the restart" +
			"\n\nReceived <time>\n[OffiCraft sidecar] Your event stream (SSE) is now connected. Continue with the steps in your boot instructions that come after SSE is connected (take stock of the tasks in your hands that are not finished yet, and start moving them forward)." +
			"\n\nReceived <time>\n[ocagent] chat from owner: during the limit"}
		if !reflect.DeepEqual(texts, want) {
			t.Errorf("the App Server was sent turns\n%q\nwant\n%q\nout=%q", texts, want, out.String())
		}
	})

	t.Run("a sub-agent finishing after the main turn ended wakes the main thread with one turn/start", func(t *testing.T) {
		work := t.TempDir()
		t.Setenv("HOME", work)
		capture := filepath.Join(work, "requests")
		app := "#!/bin/sh\nboot=1\nwhile IFS= read -r line; do\n" +
			" id=$(printf '%s' \"$line\" | sed -E 's/.*\"id\":([0-9]+).*/\\1/')\n" +
			" case \"$line\" in\n" +
			" *'\"method\":\"initialize\"'*|*'\"method\":\"account/rateLimits/read\"'*) printf '{\"id\":%s,\"result\":{}}\\n' \"$id\" ;;\n" +
			" *'\"method\":\"thread/start\"'*) printf '{\"id\":%s,\"result\":{\"thread\":{\"id\":\"th_1\"}}}\\n' \"$id\" ;;\n" +
			" *'\"method\":\"turn/start\"'*) printf '%s\\n' \"$line\" >> " + shellQuote(capture) + "\n" +
			"   if [ \"$boot\" = 1 ]; then boot=0\n" +
			"   echo '{\"method\":\"turn/started\",\"params\":{\"threadId\":\"th_1\",\"turn\":{\"id\":\"t1\"}}}'\n" +
			"   echo '{\"method\":\"item/completed\",\"params\":{\"threadId\":\"th_1\",\"item\":{\"type\":\"collabAgentToolCall\",\"tool\":\"spawnAgent\",\"senderThreadId\":\"th_1\",\"receiverThreadIds\":[\"th_sub\"]}}}'\n" +
			"   echo '{\"method\":\"turn/started\",\"params\":{\"threadId\":\"th_sub\",\"turn\":{\"id\":\"ts\"}}}'\n" +
			"   echo '{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th_1\",\"turn\":{\"id\":\"t1\",\"status\":\"completed\"}}}'\n" +
			"   echo '{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"th_sub\",\"turn\":{\"id\":\"ts\",\"status\":\"completed\"}}}'\n" +
			"   else exit 0; fi ;;\n" +
			" esac\ndone\n"
		codexBin := filepath.Join(work, "codex")
		for name, body := range map[string]string{codexBin: app, filepath.Join(work, "ocagent"): "#!/bin/sh\nexec sleep 30\n"} {
			if err := os.WriteFile(name, []byte(body), 0o755); err != nil {
				t.Fatal(err)
			}
		}
		out := &lockedBuffer{}

		code := runCodexSession([]string{"--codex-bin", codexBin, "--workdir", work, "--persona", stagePersona(t, work)},
			envMap(map[string]string{"OC_BASE": "://invalid", "OC_TOKEN": "tok"}), out)

		if code != 1 {
			t.Fatalf("code=%d, out=%q", code, out.String())
		}
		raw, err := os.ReadFile(capture)
		if err != nil {
			t.Fatal(err)
		}
		var got []map[string]any
		for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
			var msg map[string]any
			if err := json.Unmarshal([]byte(line), &msg); err != nil {
				t.Fatal(err)
			}
			got = append(got, msg)
		}
		want := []map[string]any{
			{"id": float64(4), "method": "turn/start", "params": map[string]any{
				"threadId": "th_1", "effort": "medium",
				"input": []any{map[string]any{"type": "text", "text": "Start."}},
			}},
			{"id": float64(5), "method": "turn/start", "params": map[string]any{
				"threadId": "th_1", "effort": "medium",
				"input": []any{map[string]any{"type": "text",
					"text": "[OffiCraft sidecar] A sub-agent you started has finished, and its result is already in the conversation; continue your work from its result."}},
			}},
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("the app server received\n  %v\nwant\n  %v\nout=%q", got, want, out.String())
		}
	})
}

func stagePersona(t *testing.T, dir string) string {
	t.Helper()
	path := filepath.Join(dir, "P.md")
	if err := os.WriteFile(path, []byte("# persona\n"), 0o600); err != nil {
		t.Fatalf("stage persona: %v", err)
	}
	return path
}

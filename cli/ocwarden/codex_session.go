package main

// codex_session.go is the Codex counterpart to Claude's direct TUI launch: an
// ocwarden sidecar owns one stdio Codex App Server and turns `ocagent listen`
// output into turn/start or turn/steer calls, keeping lifecycle and SSE
// ownership identical to the Claude design.

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"shared"
	"sort"
	"strings"
	"sync"
	"time"
)

func (s *codexSession) reportRejectedCodexPost(path string, status int) {
	if status >= http.StatusBadRequest {
		s.activity("Codex POST %s rejected with HTTP %d", path, status)
	}
}

func buildCodexLaunchCommand(wardenBin, codexBin, workdir, personaFile, tokenFile,
	agentID, base, session, socket, model, effort string, extraEnv [][2]string,
	envRendered string, logf func(string, ...any)) string {
	cd := codexChildEnvPrologue(workdir, envRendered)
	pairs := [][2]string{
		{shared.BaseEnv, base},
		{shared.IDEnv, agentID},
		{shared.SessionEnv, session},
		{shared.TmuxSocketEnv, socket},
	}
	pairs = append(pairs, extraEnv...)
	kvs := []string{shared.TokenEnv + `="$(/bin/cat ` + shellQuote(tokenFile) + `)"`}
	kvs = append(kvs, localSecretExport(base)...)
	for _, pair := range pairs {
		kvs = append(kvs, pair[0]+"="+shellQuote(pair[1]))
	}
	exports := "export " + strings.Join(kvs, " ") + "; "
	exports += "export PATH=" + shellQuote(workdir) + `:"$PATH"; `
	launchEffort, recognised := normalizeCodexEffort(effort)
	if !recognised && logf != nil {
		logf("codex launch: effort %q is not a level this warden knows; launching at %q. "+
			"The cockpit will keep showing %q, so this line is the only place the "+
			"difference is visible — upgrade the warden if the server has grown a level.",
			effort, launchEffort, effort)
	}
	parts := []string{
		shellQuote(wardenBin), "codex-session",
		"--codex-bin", shellQuote(codexBin),
		"--workdir", shellQuote(workdir),
		"--persona", shellQuote(personaFile),
		"--agent-id", shellQuote(agentID),
		"--model", shellQuote(model),
		"--effort", shellQuote(launchEffort),
	}
	return cd + exports + "exec " + strings.Join(parts, " ")
}

// codexChildEnvPrologue is the environment every codex the warden runs starts
// from: the member's sidecar (and through it the App Server) and the runtime
// login. 🔴 codex stores the login under $CODEX_HOME, which the env render may
// set, so a login run under any other prologue logs in a home members never read.
func codexChildEnvPrologue(workdir, envRendered string) string {
	return "cd " + shellQuote(workdir) + "; " + sourceAgentEnvFragment(envRendered)
}

// Coerces rather than refuses: a warden is upgraded separately from the
// server, so a server that has grown a level runs ahead of some warden for a
// while, and refusing would turn "wrong effort" into "cannot boot at all". The
// second return exists so the caller says the coercion out loud.
func normalizeCodexEffort(effort string) (string, bool) {
	switch strings.TrimSpace(effort) {
	case "low", "medium", "high", "xhigh", "max":
		return strings.TrimSpace(effort), true
	case "":
		// Not a coercion: an omitted effort has always meant medium, and an old
		// frame's launch line must stay byte-identical.
		return "medium", true
	default:
		return "medium", false
	}
}

// The whole boot file rides developerInstructions because Codex re-injects them
// after every compaction, while a file read through the shell is a tool output
// and is dropped.
func codexPersonaInstruction(personaFile, persona, model string) string {
	instruction := "Everything after the \"---\" line below is your OffiCraft boot file, in full " +
		"(the same text as " + personaFile + "). It is already in your context: do not read that " +
		"file with your shell. It is your OffiCraft identity and operating context. " +
		"Never use request_user_input for normal questions; create an OffiCraft reply card instead. "
	if strings.TrimSpace(model) == "" {
		instruction += "The OffiCraft launch model setting is blank, so the machine's Codex default applies. " +
			"If your role's boot steps call report_waking, omit its optional model argument; " +
			"never guess or persist a model name."
	} else {
		instruction += "The explicit OffiCraft launch model is " + model +
			". If your role's boot steps call report_waking, pass that exact value as its model argument. " +
			"Follow your role-specific boot steps when they say not to call report_waking."
	}
	return instruction + "\n---\n" + persona
}

type appServerMessage map[string]any

type codexSession struct {
	localSecret      string
	in               io.WriteCloser
	messages         <-chan appServerMessage
	writeMu          sync.Mutex
	nextID           int
	threadID         string
	turnID           string
	active           bool
	base             string
	token            string
	workdir          string
	model            string
	effort           string
	account          string
	out              io.Writer
	compactions      int
	telemetryMu      sync.Mutex
	lastUsageReport  time.Time
	forceUsageReport bool
	rateLimitReadID  int
	rateLimitReadAt  time.Time
	// Replayed item/completed notifications must not look like fresh
	// compactions and recycle a just-booted agent.
	completedCompactions map[string]struct{}
	// The heartbeat carries the latest success when an item report is throttled.
	lastSuccessTs         float64
	lastReportedSuccessTs float64
	lastFailureTs         float64
	// Merged across sparse account/rateLimits/updated notifications: a turn
	// error never says when the limit lifts, only the snapshot does.
	rateLimitWindows map[string]map[string]any
	// Paid credits keep an account working past a full window.
	creditsUsable bool
	limit         codexUsageLimitWait
	// A main turn has completed, so the boot steps have run.
	booted bool

	// What the owner sees as this member's activity.
	busySince        float64
	runningSubagents map[string]float64
	// Sub-agent threads that have started a turn, kept across their turns
	// until forgetFinishedSubagents drops their name.
	subagentsSeen map[string]bool
	subagentNames map[string]string
	// A missing entry means the main thread. Never forgotten: a finished
	// sub-agent woken again later must still wake the thread that spawned it.
	subagentParent map[string]string
	// The agentPath of every multi-agent v2 sub-agent, from its spawn item.
	// Codex refuses direct input to these, so they cannot be woken like v1 ones.
	v2SubagentPaths map[string]string
	lastActivity    string
	// Commands of any thread whose process is still alive, by item id. Only
	// those open when a turn last completed are listed as waits.
	backgroundCommands map[string]*codexBackgroundCommand
	backgroundSeq      int
	threadTokenTotals  map[string]map[string]any
	lastReportedTokens string
	costs              codexCostMeter

	starting bool
	queued   []*codexDelivery
	pending  map[int]*codexDelivery
	batch    *codexBatch
	ackTo    io.Writer

	// Sub-agent threads sent a wake (v1) or reported idle to the main thread
	// (v2) whose next turn has not started yet, and the request id of each v1
	// wake's turn/start. The main thread's wake rides starting/pending instead.
	wakingSubagents map[string]bool
	subagentWakes   map[int]string
	// Notice text → the idle v2 parent it reports, so a refused delivery
	// releases that parent for the next notice.
	v2ParentNotices map[string]string
}

type codexBackgroundCommand struct {
	thread, command string
	seq             int
	listed          bool
}

type codexDelivery struct {
	method string
	text   string
	batch  *codexBatch
}

// The listener is BLOCKED on this batch's verdict: until it arrives it files no
// read receipt, so a batch that never lands is printed again on the next drain.
// One failed delivery nacks the whole batch — a re-print is the safe direction.
type codexBatch struct {
	token       string
	closed      bool
	outstanding int
	failed      bool
	answered    bool
}

const codexTelemetryThrottle = 30 * time.Second
const codexAppResponseTimeout = 30 * time.Second

// A read that never answers must not end all later ones.
const codexRateLimitReadTimeout = 2 * time.Minute

func (s *codexSession) allowUsageReport() bool {
	s.telemetryMu.Lock()
	defer s.telemetryMu.Unlock()
	now := time.Now()
	if !s.lastUsageReport.IsZero() && !s.forceUsageReport && now.Sub(s.lastUsageReport) < codexTelemetryThrottle {
		return false
	}
	s.lastUsageReport = now
	s.forceUsageReport = false
	return true
}

// Versions the hash's input semantics (v1 hashed the workspace id, v2 hashes
// the person) so the two generations never merge into one row. A mixed fleet
// shows one person as TWO rows until the last warden is upgraded, and the
// owner's `account_alias` rows keyed on v1 become orphans that must be
// re-aliased once.
const codexAccountKeyVersion = "officraft-codex-account-v2:"

// Keyed on the id_token claim `https://api.openai.com/auth`.`chatgpt_user_id`:
// per person, identical on every machine, unchanged by token refresh. Rejected:
// account_id / chatgpt_account_id (workspace-scoped — everyone in a workspace
// collapsed into one row), email / name (mutable, PII), `sub` (changes with the
// login connection), sid / jti / at_hash (per token). The workspace id is
// deliberately NOT mixed in. The raw claim is never returned, logged, or posted.
func codexAccountKey() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return codexAccountKeyForHome(home)
}

// Tests must never point this at a real home: ~/.codex/auth.json holds live
// credentials.
func codexAccountKeyForHome(home string) string {
	raw, err := os.ReadFile(filepath.Join(home, ".codex", "auth.json"))
	if err != nil {
		return ""
	}
	var auth struct {
		Tokens struct {
			IDToken string `json:"id_token"`
		} `json:"tokens"`
	}
	if json.Unmarshal(raw, &auth) != nil {
		return ""
	}
	user := codexUserIDFromIDToken(auth.Tokens.IDToken)
	if user == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(codexAccountKeyVersion + user))
	return "codex:" + fmt.Sprintf("%x", sum[:])
}

// The signature is deliberately not verified: this is Codex's own local
// credential store, not a trust boundary.
//
// Every failure returns "" — never fall back to the workspace id, which would
// silently restore the v1 collision. Accepted trade-off: the server treats an
// empty account as a no-op, so a machine that stops reading the claim keeps its
// last key until the server restarts; if that needs solving, solve it
// server-side.
func codexUserIDFromIDToken(idToken string) string {
	parts := strings.Split(strings.TrimSpace(idToken), ".")
	if len(parts) != 3 {
		return ""
	}
	payload, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(parts[1], "="))
	if err != nil {
		return ""
	}
	var claims struct {
		OpenAI struct {
			ChatGPTUserID string `json:"chatgpt_user_id"`
		} `json:"https://api.openai.com/auth"`
	}
	if json.Unmarshal(payload, &claims) != nil {
		return ""
	}
	return strings.TrimSpace(claims.OpenAI.ChatGPTUserID)
}

// Lifecycle only — never raw model prompts, tool arguments, or response
// bodies.
func (s *codexSession) activity(format string, args ...any) {
	if s.out == nil {
		return
	}
	fmt.Fprintf(s.out, "%s [codex] %s\n", time.Now().Format("15:04:05"), fmt.Sprintf(format, args...))
}

func (s *codexSession) send(method string, params map[string]any) int {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	s.nextID++
	id := s.nextID
	_ = json.NewEncoder(s.in).Encode(appServerMessage{
		"id": id, "method": method, "params": params,
	})
	return id
}

func (s *codexSession) notify(method string, params map[string]any) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_ = json.NewEncoder(s.in).Encode(appServerMessage{"method": method, "params": params})
}

func messageID(msg appServerMessage) int {
	switch value := msg["id"].(type) {
	case float64:
		return int(value)
	case int:
		return value
	default:
		return 0
	}
}

func nestedString(obj map[string]any, keys ...string) string {
	var current any = obj
	for _, key := range keys {
		m, ok := current.(map[string]any)
		if !ok {
			return ""
		}
		current = m[key]
	}
	text, _ := current.(string)
	return text
}

func (s *codexSession) waitResponse(id int) (appServerMessage, error) {
	timer := time.NewTimer(codexAppResponseTimeout)
	defer timer.Stop()
	for {
		select {
		case <-timer.C:
			return nil, fmt.Errorf("app-server request %d timed out after %s", id, codexAppResponseTimeout)
		case msg, ok := <-s.messages:
			if !ok {
				return nil, errors.New("app-server exited before responding")
			}
			if messageID(msg) != id {
				continue
			}
			if problem, ok := msg["error"].(map[string]any); ok {
				return nil, fmt.Errorf("app-server request failed: %v", problem["message"])
			}
			return msg, nil
		}
	}
}

func (s *codexSession) startTurn(text string, batch *codexBatch) {
	if s.starting {
		s.queueTurn(&codexDelivery{text: text, batch: batch})
		return
	}
	if s.holdsNewTurns() {
		s.holdUntilLimitLifts(&codexDelivery{text: text, batch: batch})
		return
	}
	s.starting = true
	s.activity("turn started")
	params := map[string]any{
		"threadId": s.threadID,
		"input":    []any{map[string]any{"type": "text", "text": text}},
		"effort":   s.effort,
	}
	s.track(s.send("turn/start", params), &codexDelivery{
		method: "turn/start", text: text, batch: batch,
	})
}

func (s *codexSession) steerOrStart(text string, batch *codexBatch) {
	if strings.TrimSpace(text) == "" {
		return
	}
	if s.active && s.turnID != "" && !s.starting {
		s.activity("turn steered by OffiCraft event")
		s.track(s.send("turn/steer", map[string]any{
			"threadId": s.threadID, "expectedTurnId": s.turnID,
			"input": []any{map[string]any{"type": "text", "text": text}},
		}), &codexDelivery{method: "turn/steer", text: text, batch: batch})
		return
	}
	s.startTurn(text, batch)
}

func (s *codexSession) queueTurn(d *codexDelivery) {
	s.queued = append(s.queued, d)
	if d.batch != nil {
		d.batch.outstanding++
	}
}

func (s *codexSession) drainQueuedTurns() {
	for len(s.queued) > 0 && !s.starting {
		d := s.queued[0]
		s.queued = s.queued[1:]
		if d.batch != nil {
			d.batch.outstanding--
		}
		if d.method == "turn/start" {
			s.startTurn(d.text, d.batch)
		} else {
			s.steerOrStart(d.text, d.batch)
		}
	}
}

func (s *codexSession) track(id int, d *codexDelivery) {
	if id == 0 {
		return
	}
	if s.pending == nil {
		s.pending = map[int]*codexDelivery{}
	}
	s.pending[id] = d
	if d.batch != nil {
		d.batch.outstanding++
	}
}

func (s *codexSession) resolveResponse(id int, msg appServerMessage) {
	if thread, ok := s.subagentWakes[id]; ok {
		s.resolveSubagentWake(id, thread, msg)
		return
	}
	d, ok := s.pending[id]
	if !ok {
		return
	}
	delete(s.pending, id)
	if d.batch != nil {
		d.batch.outstanding--
	}
	problem, failed := msg["error"].(map[string]any)
	if !failed {
		if d.method == "turn/start" {
			if id := nestedString(msg, "result", "turn", "id"); id != "" {
				s.starting = false
				s.active, s.turnID = true, id
			}
		}
		s.confirmDelivered(d)
		s.drainQueuedTurns()
		return
	}
	detail := strings.TrimSpace(fmt.Sprintf("%v", problem["message"]))
	if d.method == "turn/steer" {
		s.activity("turn/steer refused (%s) — starting a new turn to resend the same content", detail)
		d.method = "turn/start"
		if s.starting {
			s.queueTurn(d)
		} else {
			s.startTurn(d.text, d.batch)
		}
		return
	}
	s.activity("⚠️ could not deliver (%s): %s — this content did not reach the member's conversation; "+
		"the member will not know anyone said it", detail, codexDeliveryLabel(d.text))
	if d.batch != nil {
		d.batch.failed = true
	}
	if parent, ok := s.v2ParentNotices[d.text]; ok {
		delete(s.v2ParentNotices, d.text)
		delete(s.wakingSubagents, parent)
	}
	if d.method == "turn/start" {
		s.starting = false
		s.noteTurnFailed("")
	}
	s.settleBatch(d.batch)
	s.drainQueuedTurns()
}

// Why a second piece of evidence: the listener blocks on this sidecar's
// verdict, and turn/start's response may only arrive when the turn ENDS, which
// would leave the member deaf for the whole turn. `turn/started` suffices;
// whichever evidence arrives first settles the delivery.
func (s *codexSession) confirmStartedTurn() {
	s.starting = false
	defer s.drainQueuedTurns()
	oldest := 0
	for id, d := range s.pending {
		if d.method != "turn/start" {
			continue
		}
		if oldest == 0 || id < oldest {
			oldest = id
		}
	}
	if oldest == 0 {
		return
	}
	d := s.pending[oldest]
	delete(s.pending, oldest)
	if d.batch != nil {
		d.batch.outstanding--
	}
	s.confirmDelivered(d)
}

func (s *codexSession) confirmDelivered(d *codexDelivery) {
	delete(s.v2ParentNotices, d.text)
	s.activity("delivered to the conversation: %s", codexDeliveryLabel(d.text))
	if d.batch != nil {
		s.keepUnfinishedEvent(d.text, d.batch)
	}
	s.settleBatch(d.batch)
}

func codexDeliveryLabel(text string) string {
	text = strings.TrimSpace(text)
	if i := strings.IndexByte(text, '\n'); i >= 0 {
		text = text[:i]
	}
	if runes := []rune(text); len(runes) > 80 {
		return string(runes[:80]) + "…"
	}
	return text
}

func (s *codexSession) closeBatch(token string) {
	group := s.batch
	s.batch = nil
	if group == nil {
		// An empty batch is confirmed, not left open: the listener is blocked on
		// this line.
		group = &codexBatch{}
	}
	group.token = token
	group.closed = true
	s.settleBatch(group)
}

func (s *codexSession) currentBatch() *codexBatch {
	if s.batch == nil {
		s.batch = &codexBatch{}
	}
	return s.batch
}

func (s *codexSession) settleBatch(group *codexBatch) {
	if group == nil || !group.closed || group.answered || group.outstanding > 0 {
		return
	}
	group.answered = true
	verb := "ack"
	if group.failed {
		verb = "nack"
	}
	if group.failed {
		s.activity("batch %s could not be delivered to the conversation — told the listener not to mark it read; the next round will reprint it", group.token)
	}
	if s.ackTo == nil {
		return
	}
	_, _ = fmt.Fprintf(s.ackTo, "%s %s\n", verb, group.token)
}

func codexAppReader(r io.Reader) <-chan appServerMessage {
	out := make(chan appServerMessage, 64)
	go func() {
		defer close(out)
		scanner := bufio.NewScanner(r)
		scanner.Buffer(make([]byte, 64*1024), 8<<20)
		for scanner.Scan() {
			var msg appServerMessage
			if json.Unmarshal(scanner.Bytes(), &msg) == nil {
				out <- msg
			}
		}
	}()
	return out
}

func jsonNumber(value any) float64 {
	number, _ := value.(float64)
	return number
}

func (s *codexSession) post(path string, payload map[string]any) bool {
	raw, _ := json.Marshal(payload)
	req, err := http.NewRequest(http.MethodPost, strings.TrimRight(s.base, "/")+path,
		bytes.NewReader(raw))
	if err != nil {
		return false
	}
	req.Header.Set("Authorization", "Bearer "+s.token)
	req.Header.Set("Content-Type", "application/json")
	if s.localSecret != "" && shared.IsLoopbackHost(req.URL.Host) {
		req.Header.Set(localSecretHeader, s.localSecret)
	}
	resp, err := (&http.Client{Timeout: 5 * time.Second}).Do(req)
	if err != nil {
		return false
	}
	s.reportRejectedCodexPost(path, resp.StatusCode)
	_ = resp.Body.Close()
	return resp.StatusCode >= 200 && resp.StatusCode < 300
}

func (s *codexSession) reportIdentity() {
	identity := map[string]any{"runtime": "codex", "account": s.account, "account_label": "ChatGPT"}
	if s.lastSuccessTs > 0 {
		identity["model_call"] = map[string]any{"last_success_ts": s.lastSuccessTs}
	}
	if s.post("/api/monitoring/telemetry", identity) {
		s.recordReportedSuccess()
	}
}

// The station keeps identity and activity in memory only, so both go out again
// on the heartbeat and on every listener reconnect.
// Tokens go too when their sum changed since the last accepted report: usage
// that landed inside the throttle window is otherwise never sent once the
// threads go quiet, which is how a sub-agent burst ends.
func (s *codexSession) reannounce() {
	s.reportIdentity()
	s.reportActivity()
	if raw, _ := json.Marshal(s.tokenSum()); len(s.threadTokenTotals) > 0 && string(raw) != s.lastReportedTokens {
		s.reportTokens()
	}
}

const codexActivityNameMax = 80
const codexActivityListMax = 50
const codexActivityDescriptionMax = 200

var codexNow = time.Now

func codexActivityNow() float64 {
	return float64(codexNow().UnixNano()) / 1e9
}

// Sub-agent threads of any depth run their own turns over this connection; the
// name arrives separately, as a subAgentActivity item on the parent's thread.
func (s *codexSession) trackActivity(method string, params map[string]any) {
	threadID, _ := params["threadId"].(string)
	switch method {
	case "turn/started":
		if s.isMainThread(params) {
			if s.busySince == 0 {
				s.busySince = codexActivityNow()
			}
			s.forgetFinishedSubagents()
		} else if _, running := s.runningSubagents[threadID]; !running {
			if s.runningSubagents == nil {
				s.runningSubagents = map[string]float64{}
			}
			if s.subagentsSeen == nil {
				s.subagentsSeen = map[string]bool{}
			}
			s.subagentsSeen[threadID] = true
			s.runningSubagents[threadID] = codexActivityNow()
		}
	case "turn/completed":
		if s.isMainThread(params) {
			s.busySince = 0
			s.forgetFinishedSubagents()
		} else {
			delete(s.runningSubagents, threadID)
		}
		for _, command := range s.backgroundCommands {
			command.listed = true
		}
	// In case a sub-agent thread stops without sending turn/completed.
	case "thread/status/changed":
		if statusType := nestedString(params, "status", "type"); statusType == "active" || statusType == "" {
			return
		}
		delete(s.runningSubagents, threadID)
		delete(s.wakingSubagents, threadID)
	// Closing a thread terminates its processes, and nothing guarantees their
	// item/completed still reaches this connection afterwards.
	case "thread/closed":
		for itemID, command := range s.backgroundCommands {
			if command.thread == threadID {
				delete(s.backgroundCommands, itemID)
			}
		}
	case "item/started", "item/completed":
		item, _ := params["item"].(map[string]any)
		switch {
		case item == nil:
			return
		// Multi-agent v1 declares a spawn only through this item; v2 through subAgentActivity.
		case item["type"] == "collabAgentToolCall" && item["tool"] == "spawnAgent":
			sender, _ := item["senderThreadId"].(string)
			receivers, _ := item["receiverThreadIds"].([]any)
			for _, raw := range receivers {
				if child, _ := raw.(string); child != "" {
					s.recordSubagentParent(child, sender)
					model, _ := item["model"].(string)
					s.costs.setModel(child, model)
				}
			}
		// Only a unified-exec command has a process id, and its process can
		// outlive the turn that started it; item/completed comes when it exits.
		case item["type"] == "commandExecution":
			itemID, _ := item["id"].(string)
			if itemID == "" {
				return
			}
			if method == "item/completed" {
				delete(s.backgroundCommands, itemID)
				break
			}
			if processID, _ := item["processId"].(string); processID == "" {
				return
			}
			if _, known := s.backgroundCommands[itemID]; known {
				return
			}
			if s.backgroundCommands == nil {
				s.backgroundCommands = map[string]*codexBackgroundCommand{}
			}
			command, _ := item["command"].(string)
			s.backgroundSeq++
			s.backgroundCommands[itemID] = &codexBackgroundCommand{thread: threadID, command: command, seq: s.backgroundSeq}
		case item["type"] == "subAgentActivity":
			agentThreadID, _ := item["agentThreadId"].(string)
			agentPath, _ := item["agentPath"].(string)
			name := agentPath[strings.LastIndex(agentPath, "/")+1:]
			if agentThreadID == "" || name == "" {
				return
			}
			if s.subagentNames == nil {
				s.subagentNames = map[string]string{}
			}
			s.subagentNames[agentThreadID] = name
			// Interacted, interrupted and completed items sit on whichever thread
			// talked to the agent, which need not be the one that spawned it.
			if item["kind"] == "started" {
				parent, _ := params["threadId"].(string)
				s.recordSubagentParent(agentThreadID, parent)
				model, _ := item["model"].(string)
				s.costs.setModel(agentThreadID, model)
				if s.v2SubagentPaths == nil {
					s.v2SubagentPaths = map[string]string{}
				}
				s.v2SubagentPaths[agentThreadID] = agentPath
			}
		default:
			return
		}
	default:
		return
	}
	if raw, _ := json.Marshal(s.activityBody()); string(raw) != s.lastActivity {
		s.reportActivity()
	}
}

// First write wins: a thread's spawner never changes. A cycle is refused
// because wakeIdleParent would follow it forever.
func (s *codexSession) recordSubagentParent(child, parent string) {
	if parent == "" || parent == s.threadID || s.subagentParent[child] != "" {
		return
	}
	for ancestor := parent; ancestor != ""; ancestor = s.subagentParent[ancestor] {
		if ancestor == child {
			return
		}
	}
	if s.subagentParent == nil {
		s.subagentParent = map[string]string{}
	}
	s.subagentParent[child] = parent
}

// At either end of a main turn: a finished sub-agent a later main turn wakes
// again is named afresh. One whose own child is still running is waiting on
// it, not finished, and keeps its name.
func (s *codexSession) forgetFinishedSubagents() {
	waiting := map[string]bool{}
	for id := range s.runningSubagents {
		for parent := s.subagentParent[id]; parent != "" && !waiting[parent]; parent = s.subagentParent[parent] {
			waiting[parent] = true
		}
	}
	for id := range s.subagentsSeen {
		if _, running := s.runningSubagents[id]; !running && !waiting[id] {
			delete(s.subagentsSeen, id)
			delete(s.subagentNames, id)
		}
	}
}

func (s *codexSession) activityWaits() []any {
	listed := make([]*codexBackgroundCommand, 0, len(s.backgroundCommands))
	for _, command := range s.backgroundCommands {
		if command.listed {
			listed = append(listed, command)
		}
	}
	sort.Slice(listed, func(i, j int) bool { return listed[i].seq < listed[j].seq })
	waits := []any{}
	for _, command := range listed {
		if len(waits) == codexActivityListMax {
			break
		}
		description := command.command
		if runes := []rune(description); len(runes) > codexActivityDescriptionMax {
			description = string(runes[:codexActivityDescriptionMax])
		}
		waits = append(waits, map[string]any{
			"kind": "shell", "description": description, "next_ts": nil, "recurring": false,
		})
	}
	return waits
}

func (s *codexSession) activityBody() map[string]any {
	ids := make([]string, 0, len(s.runningSubagents))
	for id := range s.runningSubagents {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool {
		if s.runningSubagents[ids[i]] != s.runningSubagents[ids[j]] {
			return s.runningSubagents[ids[i]] < s.runningSubagents[ids[j]]
		}
		return ids[i] < ids[j]
	})
	subagents := []any{}
	for _, id := range ids {
		if len(subagents) == codexActivityListMax {
			break
		}
		name := s.subagentNames[id]
		if name == "" {
			name = "sub-agent"
		}
		if runes := []rune(name); len(runes) > codexActivityNameMax {
			name = string(runes[:codexActivityNameMax])
		}
		var parent any
		if p := s.subagentParent[id]; p != "" {
			parent = p
		}
		subagents = append(subagents, map[string]any{
			"id": id, "parent_id": parent, "name": name, "description": "", "started_ts": s.runningSubagents[id], "kind": "subagent",
		})
	}
	var busySince any
	if s.busySince > 0 {
		busySince = s.busySince
	}
	return map[string]any{
		"busy": s.busySince > 0, "busy_since": busySince, "subagents": subagents, "waits": s.activityWaits(),
	}
}

func (s *codexSession) reportActivity() {
	snapshot := s.activityBody()
	raw, _ := json.Marshal(snapshot)
	if s.post("/api/agent/activity", snapshot) {
		s.lastActivity = string(raw)
	}
}

func (s *codexSession) recordReportedSuccess() {
	if s.lastSuccessTs > s.lastReportedSuccessTs {
		s.lastReportedSuccessTs = s.lastSuccessTs
	}
}

var codexModelCallKinds = map[string]string{
	"unauthorized":                   "auth",
	"usageLimitExceeded":             "rate_limit",
	"rateLimitExceeded":              "rate_limit",
	"sessionBudgetExceeded":          "rate_limit",
	"serverOverloaded":               "server",
	"internalServerError":            "server",
	"httpConnectionFailed":           "server",
	"responseStreamConnectionFailed": "server",
	"responseStreamDisconnected":     "server",
	"responseTooManyFailedAttempts":  "server",
}

// codexErrorInfo is a bare variant name or a one-key object such as
// {"httpConnectionFailed":{"httpStatusCode":502}}; the key is the code.
func codexModelCallCode(turnError map[string]any) string {
	switch info := turnError["codexErrorInfo"].(type) {
	case string:
		if info != "" {
			return info
		}
	case map[string]any:
		if len(info) == 1 {
			for key := range info {
				return key
			}
		}
	}
	return "unknown"
}

// Sub-agent threads share this app-server connection and send their own turn,
// usage and compaction notifications; only the main thread's describe this agent.
func (s *codexSession) isMainThread(params map[string]any) bool {
	threadID, _ := params["threadId"].(string)
	return threadID == "" || threadID == s.threadID
}

func (s *codexSession) handleTurnStarted(params map[string]any) {
	if !s.isMainThread(params) {
		threadID, _ := params["threadId"].(string)
		delete(s.wakingSubagents, threadID)
		return
	}
	s.active = true
	s.turnID = nestedString(params, "turn", "id")
	s.confirmStartedTurn()
}

// Reports whether the turn that ended was the main thread's.
func (s *codexSession) handleTurnCompleted(params map[string]any) bool {
	if !s.isMainThread(params) {
		// An interrupted sub-agent leaves no result in its parent's history.
		if nestedString(params, "turn", "status") != "interrupted" {
			threadID, _ := params["threadId"].(string)
			s.wakeIdleParent(threadID)
		}
		return false
	}
	s.active = false
	s.turnID = ""
	s.activity("turn completed")
	s.recordTurnOutcome(params)
	return true
}

// Codex puts a finished sub-agent's result into its parent's history but never
// starts a turn for it, so an idle parent would not see it until something else
// woke it. A busy parent needs nothing: the result lands in its running turn.
func (s *codexSession) wakeIdleParent(child string) {
	parent := s.subagentParent[child]
	if parent == "" {
		if s.active || s.starting {
			return
		}
		s.activity("a sub-agent finished; waking the main thread")
		s.startTurn(codexSubagentFinishedWake, nil)
		return
	}
	if _, running := s.runningSubagents[parent]; running || s.wakingSubagents[parent] {
		return
	}
	if _, v2 := s.v2SubagentPaths[parent]; !v2 && s.holdsNewTurns() {
		s.limit.finishedSubagents = append(s.limit.finishedSubagents, child)
		return
	}
	if s.wakingSubagents == nil {
		s.wakingSubagents = map[string]bool{}
		s.subagentWakes = map[int]string{}
	}
	s.wakingSubagents[parent] = true
	// Only another agent's followup_task can make an idle v2 sub-agent read its
	// mailbox, so the main agent is told even mid-turn: nothing else would tell it.
	if parentPath, v2 := s.v2SubagentPaths[parent]; v2 {
		s.activity("a sub-agent of idle sub-agent %s finished; telling the main thread", parentPath)
		notice := codexIdleV2ParentNotice(parentPath, s.v2SubagentPaths[child])
		if s.v2ParentNotices == nil {
			s.v2ParentNotices = map[string]string{}
		}
		s.v2ParentNotices[notice] = parent
		s.steerOrStart(notice, nil)
		return
	}
	s.activity("a sub-agent finished; waking its parent sub-agent %s", parent)
	// No effort: on a sub-agent thread it would override the effort it was spawned with.
	id := s.send("turn/start", map[string]any{
		"threadId": parent,
		"input":    []any{map[string]any{"type": "text", "text": codexSubagentFinishedWake}},
	})
	s.subagentWakes[id] = parent
}

func codexIdleV2ParentNotice(parentPath, childPath string) string {
	return "[OffiCraft sidecar] sub-agent " + childPath + ", started by sub-agent " + parentPath +
		", has finished and its result was sent to " + parentPath + ", but " + parentPath + " is idle right now and will not read it on its own; " +
		"when it needs to carry on from there, use followup_task to tell " + parentPath + " to continue."
}

func (s *codexSession) resolveSubagentWake(id int, thread string, msg appServerMessage) {
	delete(s.subagentWakes, id)
	problem, failed := msg["error"].(map[string]any)
	if !failed {
		return
	}
	delete(s.wakingSubagents, thread)
	s.activity("⚠️ could not wake sub-agent %s (%v) — it will see the results of the sub-agents under it only on its next turn",
		thread, problem["message"])
}

// An interrupted turn counts as neither a success nor a failure.
func (s *codexSession) recordTurnOutcome(params map[string]any) {
	turn, _ := params["turn"].(map[string]any)
	ended := jsonNumber(turn["completedAt"])
	if ended <= 0 {
		ended = float64(time.Now().UnixNano()) / 1e9
	}
	switch turn["status"] {
	case "completed":
		if ended > s.lastSuccessTs {
			s.lastSuccessTs = ended
		}
		s.noteTurnCompleted()
	case "interrupted":
		s.noteTurnInterrupted()
	case "failed":
		if s.lastSuccessTs > 0 && ended <= s.lastSuccessTs {
			// Turn timestamps have second precision while item timestamps carry milliseconds.
			ended = math.Nextafter(s.lastSuccessTs, math.Inf(1))
		}
		if ended > s.lastFailureTs {
			s.lastFailureTs = ended
		}
		turnError, _ := turn["error"].(map[string]any)
		code := codexModelCallCode(turnError)
		kind, known := codexModelCallKinds[code]
		if !known {
			kind = "other"
		}
		failure := map[string]any{"ts": ended, "kind": kind, "code": code, "resets_at": nil}
		if kind == "rate_limit" {
			if resetsAt := s.exhaustedWindowResetsAt(); resetsAt > 0 {
				failure["resets_at"] = resetsAt
			}
		}
		modelCall := map[string]any{"last_failure": failure}
		if s.lastSuccessTs > 0 {
			modelCall["last_success_ts"] = s.lastSuccessTs
		}
		s.activity("turn failed · %s", code)
		failureReport := map[string]any{
			"runtime": "codex", "account": s.account, "account_label": "ChatGPT", "model_call": modelCall,
		}
		if s.post("/api/monitoring/telemetry", failureReport) {
			s.recordReportedSuccess()
		}
		s.noteTurnFailed(code)
	}
}

func (s *codexSession) recordModelCallSuccess(params map[string]any) {
	item, _ := params["item"].(map[string]any)
	if item == nil || item["type"] != "agentMessage" {
		return
	}
	ended := jsonNumber(params["completedAtMs"]) / 1000
	if ended <= 0 {
		ended = float64(time.Now().UnixNano()) / 1e9
	}
	if ended <= s.lastSuccessTs {
		return
	}
	s.lastSuccessTs = ended
	if s.lastReportedSuccessTs <= 0 ||
		ended-s.lastReportedSuccessTs >= codexTelemetryThrottle.Seconds() ||
		s.lastFailureTs > s.lastReportedSuccessTs {
		s.reportIdentity()
	}
}

// The limit lifts when the LAST exhausted window resets, so the latest one wins.
// No window at 100% means the snapshot cannot say which limit refused the call.
func (s *codexSession) exhaustedWindowResetsAt() float64 {
	latest := 0.0
	for _, w := range s.rateLimitWindows {
		if jsonNumber(w["usedPercent"]) < 100 {
			continue
		}
		if resetsAt := jsonNumber(w["resetsAt"]); resetsAt > latest {
			latest = resetsAt
		}
	}
	return latest
}

func (s *codexSession) requestRateLimits() {
	if s.rateLimitReadID == 0 || codexNow().Sub(s.rateLimitReadAt) >= codexRateLimitReadTimeout {
		s.rateLimitReadAt = codexNow()
		s.rateLimitReadID = s.send("account/rateLimits/read", nil)
	}
}

// App Server versions have returned the snapshot both directly and nested in
// `rateLimits`; notifications always use the nested form.
func rateLimitSnapshot(result map[string]any) map[string]any {
	if nested, _ := result["rateLimits"].(map[string]any); nested != nil {
		return nested
	}
	return result
}

var codexTokenKeys = []string{
	"inputTokens", "cachedInputTokens", "outputTokens",
	"reasoningOutputTokens", "totalTokens",
}

// Account usage counts every thread, sub-agents included (owner ruling); the
// context gauge is the main agent's alone. Each thread's "total" is cumulative,
// so the latest replaces that thread's previous one, and a thread that ends
// keeps its share. Recorded before the throttle, so a throttled update still
// counts in the next report.
func (s *codexSession) reportTokenUsage(params map[string]any) {
	usage, _ := params["tokenUsage"].(map[string]any)
	if total, ok := usage["total"].(map[string]any); ok {
		threadID, _ := params["threadId"].(string)
		if s.isMainThread(params) {
			threadID = s.threadID
		}
		if s.threadTokenTotals == nil {
			s.threadTokenTotals = map[string]map[string]any{}
		}
		s.threadTokenTotals[threadID] = total
		s.costs.record(threadID, usage)
	}
	if !s.allowUsageReport() {
		return
	}
	last, _ := usage["last"].(map[string]any)
	window := jsonNumber(usage["modelContextWindow"])
	// "total" is cumulative across the thread and can exceed one context
	// window; "last" is the current turn's context gauge.
	used := jsonNumber(last["totalTokens"])
	if window > 0 && s.isMainThread(params) {
		s.activity("context %.0f%% · compact %d", used/window*100, s.compactions)
		s.post("/api/agent/context", map[string]any{
			"context_pct":      used / window * 100,
			"compaction_count": s.compactions,
		})
	}
	s.reportTokens()
}

func (s *codexSession) tokenSum() map[string]any {
	tokens := map[string]any{}
	for _, total := range s.threadTokenTotals {
		for _, key := range codexTokenKeys {
			if value, ok := total[key]; ok {
				sum, _ := tokens[key].(float64)
				tokens[key] = sum + jsonNumber(value)
			}
		}
	}
	return tokens
}

func (s *codexSession) reportTokens() {
	tokens := s.tokenSum()
	body := map[string]any{
		"runtime": "codex", "tokens": tokens, "effort": s.effort,
		"account": s.account, "account_label": "ChatGPT",
	}
	// A blank model is OMITTED, not sent as "": it means the machine's Codex
	// default is in force and the name is unknown, and "" would record that
	// unknown as a reported blank.
	if m := strings.TrimSpace(s.model); m != "" {
		body["model"] = m
	}
	if cost, ok := s.costs.cost(s.threadID); ok {
		body["cost"] = cost
	}
	raw, _ := json.Marshal(tokens)
	if s.post("/api/monitoring/telemetry", body) {
		s.lastReportedTokens = string(raw)
	}
}

func (s *codexSession) reportRateLimits(snapshot map[string]any) {
	if credits, _ := snapshot["credits"].(map[string]any); credits != nil {
		s.creditsUsable = credits["hasCredits"] == true || credits["unlimited"] == true
	}
	windows := map[string]any{}
	for _, key := range []string{"primary", "secondary"} {
		w, _ := snapshot[key].(map[string]any)
		if w != nil {
			if s.rateLimitWindows == nil {
				s.rateLimitWindows = map[string]map[string]any{}
			}
			s.rateLimitWindows[key] = w
		}
		mins := jsonNumber(w["windowDurationMins"])
		used := jsonNumber(w["usedPercent"])
		if w == nil || mins <= 0 {
			continue
		}
		name := "seven_day"
		if mins <= 360 {
			name = "five_hour"
		}
		windows[name] = map[string]any{"used_percentage": used, "resets_at": w["resetsAt"]}
	}
	if len(windows) == 0 {
		return
	}
	s.post("/api/monitoring/telemetry", map[string]any{
		"runtime": "codex", "account": s.account, "account_label": "ChatGPT", "rate_limits": windows,
	})
}

// Compaction is an item, not a turn; the deprecated thread/compacted echo is
// intentionally ignored.
func (s *codexSession) recordCompaction(params map[string]any) {
	if !s.isMainThread(params) {
		return
	}
	item, _ := params["item"].(map[string]any)
	if item == nil || item["type"] != "contextCompaction" {
		return
	}
	id, _ := item["id"].(string)
	if id == "" {
		return
	}
	if s.completedCompactions == nil {
		s.completedCompactions = make(map[string]struct{})
	}
	if _, seen := s.completedCompactions[id]; seen {
		return
	}
	s.completedCompactions[id] = struct{}{}
	s.compactions++
	s.telemetryMu.Lock()
	s.forceUsageReport = true
	s.telemetryMu.Unlock()
	s.activity("context compacted · count %d", s.compactions)
}

func (s *codexSession) handleItemCompleted(params map[string]any) {
	s.recordModelCallSuccess(params)
	s.recordCompaction(params)
	s.noteModelAnswered(params)
}

// 🔴 The secret warning must ride in THIS text: the warden no longer opens the
// card, so nothing else tells Codex not to type a secret into the card body.
func codexOpenYourOwnCardMessage(question map[string]any) string {
	message := "OffiCraft does not open reply cards on your behalf. Open it yourself with the " +
		"create_reply_card tool, then end this turn and wait for its SSE answer event. " +
		"linked_task is required: send {\"task_id\": ..., \"step_id\": ...} for the step this " +
		"question is about, or null if it is not about a task (add about_task_id to name a task " +
		"you do not execute)."
	if secret, _ := question["isSecret"].(bool); secret {
		message += " This is a request for secret data: open a reply card of type `secret`, and do not paste the secret into an ordinary card or message."
	}
	return message
}

func (s *codexSession) handleServerRequest(msg appServerMessage) {
	method, _ := msg["method"].(string)
	s.activity("native user-input request → OffiCraft reply card")
	// App Server RequestId is string | int64. Echo the exact JSON value back;
	// coercing a string id to zero would leave Codex waiting forever.
	id := msg["id"]
	params, _ := msg["params"].(map[string]any)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	enc := json.NewEncoder(s.in)
	switch method {
	case "item/tool/requestUserInput":
		// The warden does not open the card on Codex's behalf: it holds no
		// task_id / step_id, and create_reply_card requires linked_task. Answer
		// with text rather than parking the model on a terminal round-trip.
		answers := map[string]any{}
		questions, _ := params["questions"].([]any)
		for _, raw := range questions {
			question, _ := raw.(map[string]any)
			qid, _ := question["id"].(string)
			message := codexOpenYourOwnCardMessage(question)
			answers[qid] = map[string]any{"answers": []string{message}}
		}
		_ = enc.Encode(appServerMessage{"id": id, "result": map[string]any{"answers": answers}})
	case "mcpServer/elicitation/request":
		_ = enc.Encode(appServerMessage{"id": id, "result": map[string]any{"action": "decline"}})
	default:
		_ = enc.Encode(appServerMessage{"id": id, "error": map[string]any{
			"code": -32601, "message": "OffiCraft sidecar does not support this server request",
		}})
	}
}

type codexListenerState struct{ wakeSent bool }

func (st *codexListenerState) handleListenerLine(
	line string, onConnect func(), openTurn func(string), onBatch func(string),
) error {
	var frame struct {
		Text *string `json:"text"`
	}
	if err := json.Unmarshal([]byte(line), &frame); err != nil {
		return err
	}
	if frame.Text == nil {
		return errors.New("listener frame has no text")
	}
	line = strings.TrimSuffix(*frame.Text, "\n")
	if token, ok := codexBatchToken(line); ok {
		if onBatch != nil {
			onBatch(token)
		}
		return nil
	}
	wake, forward := codexListenerActions(line, st.wakeSent)
	trimmed := strings.TrimSpace(line)
	if strings.HasPrefix(trimmed, noticeResumedPrefix) {
		// A reconnect the listener kept from the agent: telemetry only. It is
		// never the boot connect (the listener prints it only after one).
		onConnect()
		return nil
	}
	if strings.HasPrefix(trimmed, noticeConnectedPrefix) {
		onConnect()
	}
	// ONCE per session, not on reconnects: the wake continues an unfinished
	// boot, and re-opening it on every blip would re-do work and interrupt
	// the agent. A later connect is forwarded as the reconnect notice
	// instead (owner's disconnect-notice policy, 2026-08-30).
	if wake {
		st.wakeSent = true
		openTurn(codexPostBootWake)
	}
	if forward {
		openTurn(line)
	}
	return nil
}

// A named method, not a closure inside the loop, so a test can drive the
// delivery: replacing it with a no-op inside the loop left every suite green.
func (s *codexSession) openListenerTurn(text string) {
	if text == codexPostBootWake {
		s.activity("waking the session now that SSE is up")
	} else {
		s.activity("OffiCraft event: %s", text)
	}
	s.steerOrStart(text, s.currentBatch())
}

// The ack-mode flag: a listener child started without it looks healthy and
// loses mail silently.
func codexListenerEnv(base []string) []string {
	return append(append([]string{}, base...), shared.ListenAckEnv+"=1")
}

func codexBatchToken(line string) (string, bool) {
	rest, ok := strings.CutPrefix(strings.TrimSpace(line), noticeBatchPrefix)
	if !ok {
		return "", false
	}
	// The listener stamps every transcript line with a trailing `[ts=… local]`,
	// so the token is the FIRST field of the remainder.
	fields := strings.Fields(rest)
	if len(fields) == 0 {
		return "", false
	}
	return fields[0], true
}

func codexListenerActions(line string, wakeAlreadySent bool) (wake, forward bool) {
	connected := strings.HasPrefix(strings.TrimSpace(line), noticeConnectedPrefix)
	wake = connected && !wakeAlreadySent
	return wake, actionableCodexListenerLine(line) && !wake
}

// Owner's disconnect-notice policy (2026-08-30): tell the agent at the first
// disconnect and when the stream is back, not on every retry. The give-up line
// is included so the agent can tell 還在重試 from 已經放棄.
//
// The lines are printed by ocagent's listener; both sides build them from shared.
const (
	noticeDisconnectedPrefix = shared.AgentLinePrefix + shared.NoticeDisconnected
	noticeConnectedPrefix    = shared.AgentLinePrefix + shared.NoticeConnected
	noticeGivingUpPrefix     = shared.AgentLinePrefix + shared.NoticeGivingUp

	// Protocol between the two processes — NOT on listenerNoticePrefixes and
	// never may be; it wears the transport head so the blanket filter swallows it.
	// The trailing space separates the batch token the listener prints.
	noticeBatchPrefix = shared.AgentLinePrefix + shared.NoticeBatch + " "
	// Same rule as the batch marker: not on listenerNoticePrefixes.
	noticeResumedPrefix = shared.AgentLinePrefix + shared.NoticeResumed

	// The blanket filter's head: every notice above starts with it, so a
	// listener line it does not recognise is dropped rather than becoming a turn.
	noticeTransportHead = shared.AgentLinePrefix + shared.ListenNoticeHead
)

var listenerNoticePrefixes = []string{
	noticeDisconnectedPrefix,
	noticeConnectedPrefix,
	noticeGivingUpPrefix,
}

func actionableCodexListenerLine(line string) bool {
	trimmed := strings.TrimSpace(line)
	if !strings.HasPrefix(trimmed, noticeTransportHead) {
		return true
	}
	for _, prefix := range listenerNoticePrefixes {
		if strings.HasPrefix(trimmed, prefix) {
			return true
		}
	}
	return false
}

// Without this wake the boot ends in a dead stop: the codex agent must not
// mount its own listener, it runs only when a listener line becomes a turn,
// and the first connected line opens this wake instead of being forwarded —
// so the post-SSE boot steps would never run. The text names the STEP rather
// than copying the owner's boot document, which moves.
const codexPostBootWake = "[OffiCraft sidecar] Your event stream (SSE) is now connected. " +
	"Continue with the steps in your boot instructions that come after SSE is connected (take stock of the tasks in your hands that are not finished yet, and start moving them forward)."

const codexBootPrompt = "Start."

const codexSubagentFinishedWake = "[OffiCraft sidecar] A sub-agent you started has finished, and its result is already in the conversation; continue your work from its result."

func runCodexSession(argv []string, env func(string) string, out io.Writer) int {
	fs := flag.NewFlagSet("ocwarden codex-session", flag.ContinueOnError)
	fs.SetOutput(out)
	codexBin := fs.String("codex-bin", "", "")
	workdir := fs.String("workdir", "", "")
	persona := fs.String("persona", "", "")
	agentID := fs.String("agent-id", "", "")
	model := fs.String("model", "", "")
	effort := fs.String("effort", "medium", "")
	if fs.Parse(argv) != nil || *codexBin == "" || *workdir == "" || *persona == "" {
		fmt.Fprintln(out, "codex-session: missing required launch parameters")
		return 2
	}
	personaBytes, err := os.ReadFile(*persona)
	if err != nil || strings.TrimSpace(string(personaBytes)) == "" {
		fmt.Fprintf(out, "codex-session: no boot file at %s, refusing to boot without one\n", *persona)
		return 2
	}
	cmd := exec.Command(*codexBin, "app-server")
	cmd.Dir = *workdir
	stdin, err := cmd.StdinPipe()
	if err != nil {
		fmt.Fprintf(out, "codex-session: stdin: %v\n", err)
		return 1
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		fmt.Fprintf(out, "codex-session: stdout: %v\n", err)
		return 1
	}
	cmd.Stderr = out
	markDescriptorsCloseOnExec()
	if err := cmd.Start(); err != nil {
		fmt.Fprintf(out, "codex-session: start app-server: %v\n", err)
		return 1
	}
	defer func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	}()
	// Normalised again on purpose: --effort can come from anywhere, not only
	// buildCodexLaunchCommand.
	sessionEffort, recognisedEffort := normalizeCodexEffort(*effort)
	s := &codexSession{
		in: stdin, messages: codexAppReader(stdout), nextID: 0,
		base: shared.NormalizeBase(env(shared.BaseEnv)), token: env(shared.TokenEnv), localSecret: env(localSecretEnv), workdir: *workdir,
		model: *model, effort: sessionEffort, account: codexAccountKey(), out: out,
	}
	if !recognisedEffort {
		s.activity("--effort %q is not a level this warden knows; running at %q",
			*effort, sessionEffort)
	}
	s.activity("App Server started · model %s", func() string {
		if *model == "" {
			return "machine default"
		}
		return *model
	}())
	initializeID := s.send("initialize", map[string]any{
		"clientInfo": map[string]any{
			"name": "officraft", "title": "OffiCraft", "version": "0.1.0",
		},
		"capabilities": map[string]any{"experimentalApi": true},
	})
	if _, err := s.waitResponse(initializeID); err != nil {
		fmt.Fprintf(out, "codex-session: initialize: %v\n", err)
		return 1
	}
	s.notify("initialized", map[string]any{})
	s.reportIdentity()
	rateID := s.send("account/rateLimits/read", nil)
	if response, rateErr := s.waitResponse(rateID); rateErr == nil {
		if snapshot, _ := response["result"].(map[string]any); snapshot != nil {
			s.reportRateLimits(rateLimitSnapshot(snapshot))
		}
	}
	threadParams := map[string]any{
		"cwd": *workdir, "approvalPolicy": "never", "sandbox": "danger-full-access",
		"developerInstructions": codexPersonaInstruction(*persona, string(personaBytes), *model),
		"config": map[string]any{
			"features": map[string]any{"default_mode_request_user_input": false},
			"mcp_servers": map[string]any{"officraft": map[string]any{
				"url":          strings.TrimRight(s.base, "/") + "/api/mcp",
				"http_headers": codexMCPHeaders(s.token, env(localSecretEnv)),
			}},
		},
	}
	if *model != "" {
		threadParams["model"] = *model
	}
	threadStartID := s.send("thread/start", threadParams)
	threadResp, err := s.waitResponse(threadStartID)
	if err != nil {
		fmt.Fprintf(out, "codex-session: thread/start: %v\n", err)
		return 1
	}
	s.threadID = nestedString(threadResp, "result", "thread", "id")
	if s.threadID == "" {
		fmt.Fprintln(out, "codex-session: thread/start returned no thread id")
		return 1
	}
	s.costs.setModel(s.threadID, nestedString(threadResp, "result", "model"))
	s.activity("thread ready · booting agent")
	s.startTurn(codexBootPrompt, nil)
	s.loadHeldEvents()

	listenerLines := make(chan string, 32)
	listenerStarted := false
	listenerState := &codexListenerState{}
	// Server telemetry is in-memory, so a quiet thread must re-announce its
	// identity after a server restart.
	identityHeartbeat := time.NewTicker(codexTelemetryThrottle)
	defer identityHeartbeat.Stop()
	usageLimitTick := time.NewTicker(codexUsageLimitTick)
	defer usageLimitTick.Stop()
	var listenerCmd *exec.Cmd
	defer func() {
		if listenerCmd != nil && listenerCmd.Process != nil {
			_ = listenerCmd.Process.Kill()
		}
	}()
	for s.messages != nil {
		select {
		case <-identityHeartbeat.C:
			s.reannounce()
		case <-usageLimitTick.C:
			s.readUsageIfDue()
		case line, ok := <-listenerLines:
			if !ok {
				fmt.Fprintln(out, "codex-session: ocagent listen exited; ending session for reconciliation")
				return 1
			}
			if err := listenerState.handleListenerLine(line,
				func() {
					s.reannounce()
					s.requestRateLimits()
					identityHeartbeat.Reset(codexTelemetryThrottle)
				},
				s.openListenerTurn, s.closeBatch); err != nil {
				s.activity("invalid listener frame; ending session without acknowledging delivery: %v", err)
				return 1
			}
		case msg, ok := <-s.messages:
			if !ok {
				s.messages = nil
				continue
			}
			if id := messageID(msg); id != 0 && id == s.rateLimitReadID {
				s.rateLimitReadID = 0
				if result, _ := msg["result"].(map[string]any); result != nil {
					s.reportRateLimits(rateLimitSnapshot(result))
				}
				s.resumeIfLimitLifted()
				continue
			}
			if _, hasID := msg["id"]; hasID {
				if _, hasMethod := msg["method"]; hasMethod {
					s.handleServerRequest(msg)
					continue
				}
				s.resolveResponse(messageID(msg), msg)
				continue
			}
			method, _ := msg["method"].(string)
			params, _ := msg["params"].(map[string]any)
			s.trackActivity(method, params)
			switch method {
			case "turn/started":
				s.handleTurnStarted(params)
			case "turn/completed":
				if !s.handleTurnCompleted(params) {
					continue
				}
				if !listenerStarted {
					listenerStarted = true
					listenerCmd = exec.Command(filepath.Join(*workdir, "ocagent"), "listen", "--"+shared.ListenCodexFlag)
					listenerCmd.Dir = *workdir
					listenerCmd.Stderr = out
					// The one runtime signal that this listener's stdout is not an
					// agent transcript: every guess the listener could make is wrong
					// in some configuration, and a wrong guess is a drain that waits
					// forever for an ack.
					listenerCmd.Env = codexListenerEnv(os.Environ())
					pipe, pipeErr := listenerCmd.StdoutPipe()
					if pipeErr != nil {
						fmt.Fprintf(out, "codex-session: ocagent listen stdout: %v\n", pipeErr)
						return 1
					}
					ackPipe, ackErr := listenerCmd.StdinPipe()
					if ackErr != nil {
						fmt.Fprintf(out, "codex-session: ocagent listen stdin: %v\n", ackErr)
						return 1
					}
					s.ackTo = ackPipe
					markDescriptorsCloseOnExec()
					if startErr := listenerCmd.Start(); startErr != nil {
						fmt.Fprintf(out, "codex-session: start ocagent listen: %v\n", startErr)
						return 1
					}
					s.activity("listening for OffiCraft events")
					go func(listener *exec.Cmd) {
						scanner := bufio.NewScanner(pipe)
						scanner.Buffer(make([]byte, 64*1024), 8<<20)
						for scanner.Scan() {
							listenerLines <- scanner.Text()
						}
						_ = listener.Wait()
						close(listenerLines)
					}(listenerCmd)
				}
			case "thread/tokenUsage/updated":
				s.reportTokenUsage(params)
			case "account/rateLimits/updated":
				if snapshot, _ := params["rateLimits"].(map[string]any); snapshot != nil {
					s.reportRateLimits(snapshot)
				}
			case "item/completed":
				s.handleItemCompleted(params)
			case "item/tool/requestUserInput", "mcpServer/elicitation/request":
				s.handleServerRequest(msg)
			}
		}
	}
	_ = agentID // retained in argv for diagnostics and future thread metadata
	return 1
}

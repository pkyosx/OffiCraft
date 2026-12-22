package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"shared"
	"strings"
	"syscall"
	"time"
)

type listener struct {
	cfg          Config
	api          httpClient
	streamClient *http.Client

	sleep           func(time.Duration)
	backoffStart    time.Duration
	backoffCap      time.Duration
	idleReadTimeout time.Duration
	jitter          func() float64
	out             io.Writer

	stamper *eventStamper

	probe func() probeVerdict
	miss  int

	clock             func() time.Time
	unknowns          int
	firstUnknownAt    time.Time
	probeUnknownGrace time.Duration
	refusals          int
	firstRefusalAt    time.Time
	refusalGrace      time.Duration
	selfTerminate     func()

	inOutage    bool
	sawConnect  bool
	lastStation string
	// Non-empty while a disconnect notice is held back (see quietReconnectWindow).
	heldDisconnect string
	outageSince    time.Time

	sseCursorPath string
	winddown      *windDownHook
	recycle       *recycleHook
	// Not a chat ledger (owner ruling rc-224dee5770dd): the server's unread set
	// is the only record of what this listener has surfaced.
	drainWarn *drainWarner
	// Non-nil only under OC_LISTEN_ACK (the codex sidecar, the claude
	// notification mod). nil ⇒ a printed line counts as delivered.
	ack       *ackGate
	replySeen *replyCardSeen
	taskSnaps map[string]taskSnap
	// True once taskSnaps holds the member's open tasks from a list, so a quiet
	// re-check can tell a new task from one it simply never had an event for.
	taskBaseline bool
	once         bool
	// False under the Codex sidecar, which reports activity itself.
	activityHooks      bool
	activityAPI        httpClient
	activityFlushEvery time.Duration
}

// Copy-twin of ocwarden newSSEClient.
func newSSEStreamClient() *http.Client {
	return &http.Client{
		Timeout: 0,
		Transport: withLocalSecret(&http.Transport{
			Proxy:                 http.ProxyFromEnvironment,
			DialContext:           (&net.Dialer{Timeout: listenDialTimeout}).DialContext,
			TLSHandshakeTimeout:   listenDialTimeout,
			ResponseHeaderTimeout: listenHeaderTimeout,
		}),
	}
}

func (l *listener) logf(format string, args ...any) {
	fmt.Fprintf(l.out, shared.AgentLinePrefix+format+"\n", args...)
}

// GONE trips fast (sessionMissLimit misses); UNKNOWN (cannot probe) never
// fast-kills — a flaky probe must not kill a healthy listener — yet is
// FAIL-CLOSED after probeUnknownMin probes AND probeUnknownGrace, because
// "cannot probe ⇒ alive" is how a zombie lived forever. Mirrors Python
// _fold_session_probe + note_session_probe.
func (l *listener) foldProbe() bool {
	if l.probe == nil {
		return false
	}
	verdict := probeUnknown
	func() {
		defer func() { _ = recover() }()
		verdict = l.probe()
	}()
	switch verdict {
	case probeAlive:
		l.miss = 0
		l.unknowns = 0
		l.firstUnknownAt = time.Time{}
		return false
	case probeGone:
		l.unknowns = 0
		l.firstUnknownAt = time.Time{}
		l.miss++
		if l.miss >= sessionMissLimit {
			l.logf("listen: tmux session gone (%d consecutive misses) — self-exiting so "+
				"no orphan holds the SSE.", l.miss)
			return true
		}
		return false
	default:
		l.miss = 0
		now := l.clock()
		if l.unknowns == 0 {
			l.firstUnknownAt = now
		}
		l.unknowns++
		if l.unknowns >= probeUnknownMin && now.Sub(l.firstUnknownAt) >= l.probeUnknownGrace {
			l.logf("listen: session unverifiable for %d consecutive probes over %s — "+
				"fail-closed self-exit (an unprobeable listener must not hold the SSE forever).",
				l.unknowns, now.Sub(l.firstUnknownAt).Round(time.Second))
			return true
		}
		return false
	}
}

func (l *listener) foldRefusal() bool {
	now := l.clock()
	if l.refusals == 0 {
		l.firstRefusalAt = now
	}
	l.refusals++
	return l.refusals >= sseRefusalMin && now.Sub(l.firstRefusalAt) >= l.refusalGrace
}

func (l *listener) resetRefusals() {
	l.refusals = 0
	l.firstRefusalAt = time.Time{}
}

// 🔴 Disconnect-notice ruling (owner, 2026-08-30): tell the agent at the first
// disconnect and at the reconnect, stay silent in between, and do NOT slow the
// retries — it is a transcript rule, never a backoff change. Every exit from the
// retry loop prints (stopRetrying), so the silence can only mean 「還在重試」.
//
// Once the stream has been up, the disconnect notice is held for
// quietReconnectWindow and dropped, together with the reconnect line, if the
// stream comes back in time (owner ruling rc-843ff079e1dc).
//
// ⚠️ Before the first connect nothing is held: the notify mod marks itself
// loaded on the first connected/disconnected line, and the warden gives up on a
// member that shows neither within its 30 s wait.
func (l *listener) noteDisconnect(format string, args ...any) {
	if l.inOutage {
		l.announceHeldDisconnectIfDue()
		return
	}
	l.inOutage = true
	// 🔴 The origin segment belongs here too: an unconfigured listener off the
	// station host dials the invented loopback, never connects, and this is the
	// only transport line it ever prints. ⚠️ It is an ARGUMENT, not format text:
	// a `%` in its wording would print `%!(NOVERB)` into agent transcripts.
	notice := fmt.Sprintf(shared.NoticeDisconnected+" — "+format+"%s"+
		" (retrying on the same schedule, quietly; the next transport line you see "+
		"is either the reconnect or a give-up)",
		append(append([]any{}, args...), baseAddressOrigin(l.cfg))...)
	if !l.sawConnect {
		l.logf("%s", notice)
		return
	}
	l.heldDisconnect = notice
	l.outageSince = l.clock()
}

// A station changeover drops every stream at once for about a minute; waking
// the whole fleet twice for it tells nobody anything.
const quietReconnectWindow = 3 * time.Minute

func (l *listener) announceHeldDisconnectIfDue() {
	if l.heldDisconnect != "" && l.clock().Sub(l.outageSince) >= quietReconnectWindow {
		l.announceHeldDisconnect()
	}
}

func (l *listener) announceHeldDisconnect() {
	if l.heldDisconnect == "" {
		return
	}
	l.logf("%s", l.heldDisconnect)
	l.heldDisconnect = ""
}

func (l *listener) stopRetrying(reason string) int {
	if l.inOutage {
		l.inOutage = false
		l.announceHeldDisconnect()
		l.logf(shared.NoticeGivingUp+" — %s. No further reconnect attempts from THIS "+
			"listener; I am NOT still retrying.", reason)
	}
	return 0
}

// Avoids the bytes "[station", which the sha segment owns and the station-sha
// tests match on.
func stationVerdict(prev, cur string, firstConnect bool) string {
	if firstConnect || prev == "" || cur == "" {
		return ""
	}
	if prev == cur {
		return " [same station]"
	}
	return " [new station — was " + prev + "]"
}

// 🔴 The predicate is BaseConfigured (was the fallback TAKEN), never
// `Base == defaultBase` (cli/AGENTS.md): loadConfig fills defaultBase so Base is
// never empty, and loopback alone is no tell — cli/ocwarden/testdata/
// golden_launch.txt exports OC_BASE=http://127.0.0.1:7755 on purpose.
// 🔴 Text only, never a refusal or exit (owner ruling rc-55a969718c98, option [1]).
// That covers a malformed base too.
func baseAddressOrigin(cfg Config) string {
	if !cfg.BaseConfigured {
		return " [⚠ address GUESSED — OC_BASE is not set, so nobody chose this station]"
	}
	if cfg.BaseMalformed {
		return " [⚠ address MALFORMED — OC_BASE must be http:// or https:// followed by a host]"
	}
	return ""
}

// Echo suppression (spec/sse.md §2.3): an agent connection only receives frames
// addressed to itself, so trigger == my id is my own action bounced back —
// dropped, or the member gets its own work read back. Blank trigger processes
// (fail-open: older servers must not lose wakes). Exempt:
//   - member: restart_self's recycle rides a SELF-triggered member delta.
//   - chat (owner ruling c-75113935a255): a self-sent note prints nothing
//     (drainChat drops sender == self) but is receipted as read right away.
//
// R7 (spec): every delta payload only routes; what is printed comes from a
// refetch, never from merging the payload.
func (l *listener) dispatch(payload []byte) {
	frame, _ := safeJSON(string(payload)).(map[string]any)
	defer l.stamper.enter(frame)()
	topic, _ := frame["topic"].(string)
	trigger := frameTrigger(frame)
	if isSelfEcho(trigger, l.cfg.MemberID) && topic != memberTopic && topic != chatTopic {
		return
	}
	switch topic {
	case chatTopic:
		l.drainChatNow()
	case replyCardTopic:
		handleReplyCard(l.api, l.cfg, frame, l.replySeen, trigger, l.out)
	case taskTopic:
		if l.taskSnaps == nil {
			l.taskSnaps = map[string]taskSnap{}
		}
		handleTaskEvent(l.api, l.cfg, frame, l.taskSnaps, trigger, l.out)
	case memberTopic:
		// Offline vs online intent: the two hooks are mutually exclusive.
		l.winddown.maybeWindDown(frame)
		l.recycle.maybeRecycle(frame)
	default:
		if directedBandTopics[topic] {
			handleDirectedBand(frame, l.out)
			return
		}
		if shouldDispatch(frame) {
			printWake(frame, trigger, l.out)
		}
	}
}

// Only a STANDING refusal may count toward the fail-closed self-terminate; for a
// restart, deploy, 5xx or a 401 while the secret is not loaded the right answer
// is to retry forever, and killing the tmux session would turn a blip into
// fleet-wide data loss. Standing:
//   - 409: the zombie stop gate or the dual-SSE single-session guard.
//   - 401 with X-OC-Auth-Refusal: agent-superseded — the member's credential
//     floor only rises (server authz.go agentIatFloorRefusal), so this never
//     resolves; without it the superseded session re-dials forever as an orphan.
//
// 🔴 A BARE 401 IS DELIBERATELY NOT AUTHORITATIVE: status alone cannot tell
// "replaced" from "server blip" or "token expired"; only the server's marker can.
func authoritativeRefusal(resp *http.Response) string {
	switch {
	case resp.StatusCode == http.StatusConflict:
		return "409 stop gate / dual-SSE guard"
	case resp.StatusCode == http.StatusUnauthorized &&
		strings.TrimSpace(resp.Header.Get(authRefusalHeader)) == refusalAgentSuperseded:
		return "401 superseded — a newer generation of this member has reported waking"
	default:
		return ""
	}
}

// selfExit comes from the heartbeat-line session probe (onComment → foldProbe),
// not from the server. Copy-twin of ocwarden connectOnce; resetting backoff on
// activity mirrors Python's per-line reset.
func (l *listener) connectOnce(ctx context.Context) (opened, activity, selfExit bool, err error) {
	connCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	req, err := http.NewRequestWithContext(connCtx, http.MethodGet, l.cfg.Base+eventsPath, nil)
	if err != nil {
		return false, false, false, err
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("Cache-Control", "no-cache")
	if l.cfg.Token != "" {
		req.Header.Set("Authorization", "Bearer "+l.cfg.Token)
	}
	// The server never reads Last-Event-ID (no replay).
	if cursor := readSSECursor(l.sseCursorPath); cursor != "" {
		req.Header.Set("Last-Event-ID", cursor)
	}

	resp, err := l.streamClient.Do(req)
	if err != nil {
		return false, false, false, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		if reason := authoritativeRefusal(resp); reason != "" {
			snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
			_, _ = io.Copy(io.Discard, resp.Body)
			return false, false, false, fmt.Errorf("%w [%s]: %s",
				errSSERefused, reason, strings.TrimSpace(string(snippet)))
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		return false, false, false, fmt.Errorf("unexpected status %d", resp.StatusCode)
	}
	// The station sha rides the SSE response headers, not a second request: a
	// changeover reconnects the whole fleet at once, the station's most fragile
	// moment.
	//
	// 🔴 SUFFIXES ONLY; THE PREFIX DOES NOT MOVE. Three sidecar functions in
	// cli/ocwarden/codex_session.go TrimSpace+HasPrefix this line:
	// actionableCodexListenerLine ("[ocagent] listen:", keeps transport chatter
	// out of the model), codexListenerActions and handleListenerLine
	// ("[ocagent] listen: connected": the one post-boot wake, and onConnect
	// telemetry). The sidecar tests feed hand-written constants and stay green
	// through a moved prefix; only the station-sha and agent-sha tests pin the
	// real printed line.
	//
	// ⚠️ These segments are not the very end of the line: runListen's stampWriter
	// inserts " [ts=… local]" before the newline, to their right.
	// The sha rides the SSE response so learning it costs no request: a version
	// change reconnects the whole fleet at once, and a separate version request
	// would hit the station N times at the worst moment.
	station, stationSHA := "", ""
	if sha := strings.TrimSpace(resp.Header.Get(shared.StationSHAHeader)); sha != "" {
		stationSHA = sha
		station = " [station " + sha + "]"
	}
	agent := ""
	if sha := strings.TrimSpace(buildSHA); sha != "" {
		agent = " [agent " + sha + "]"
	}
	l.announceHeldDisconnectIfDue()
	quiet := l.heldDisconnect != ""
	// ⚠️ The verdict goes BEFORE the sha segments: the station-sha tests compare
	// the whole line and expect the sha segments last.
	verdict := stationVerdict(l.lastStation, stationSHA, !l.sawConnect)
	l.sawConnect = true
	// Only a printed sha moves the baseline: the verdict answers "changed since
	// the last line you saw", and a quiet reconnect showed the agent nothing.
	if stationSHA != "" && !quiet {
		l.lastStation = stationSHA
	}
	l.inOutage = false
	l.heldDisconnect = ""
	if quiet {
		// The codex sidecar re-reads the telemetry a restarted station lost
		// (rate limits above all) only when it sees a transport line; with
		// nothing printed that waits for the next outage long enough to show.
		// The claude route drops this line (forwardToMember).
		l.logf("%s", shared.NoticeResumed)
	} else {
		l.logf(shared.NoticeConnected+" — streaming %s%s%s (⇒ online while held)%s%s%s",
			l.cfg.Base, eventsPath, baseAddressOrigin(l.cfg), verdict, station, agent)
	}

	if l.activityHooks {
		reannounceActivity(l.activityAPI, l.cfg, float64(l.clock().UnixNano())/1e9)
	}
	drainReplyCards(l.api, l.cfg, l.replySeen, l.out)
	l.drainChatNow()
	if quiet {
		l.recheckTasks()
	} else {
		l.seedTaskSnaps()
	}

	onAct := func() { activity = true }
	if l.idleReadTimeout > 0 {
		watchdog := time.AfterFunc(l.idleReadTimeout, cancel)
		defer watchdog.Stop()
		onAct = func() { activity = true; watchdog.Reset(l.idleReadTimeout) }
	}
	sink := sseSink{
		onActivity: onAct,
		onData:     l.dispatch,
		onID:       func(id string) { writeSSECursor(l.sseCursorPath, id) },
		onComment:  l.foldProbe, // SSE comment lines are the server heartbeats
	}
	err = scanSSE(resp.Body, sink)
	if errors.Is(err, errSelfExit) {
		return true, activity, true, err
	}
	return true, activity, false, err
}

func (l *listener) drainChatNow() int {
	if l.drainWarn == nil {
		l.drainWarn = &drainWarner{}
	}
	return drainChat(l.api, l.cfg, l.out, l.drainWarn, l.ack, l.clock)
}

// Mirrors Python cmd_listen.
func (l *listener) run(ctx context.Context) int {
	// 🔴 No chat drain at process start — only on connect (owner ruling
	// 2026-09-02): a boot drain makes a machine whose stream never opens look healthy.
	if l.activityHooks && l.activityFlushEvery > 0 {
		flushCtx, stopFlush := context.WithCancel(ctx)
		flushed := make(chan struct{})
		go func() {
			l.flushActivityEvery(flushCtx)
			close(flushed)
		}()
		defer func() {
			stopFlush()
			<-flushed
		}()
	}
	backoff := l.backoffStart
	for {
		if ctx.Err() != nil {
			return l.stopRetrying("this process is shutting down")
		}
		if l.foldProbe() {
			return l.stopRetrying("the session probe says I should no longer be here")
		}

		opened, activity, selfExit, err := l.connectOnce(ctx)
		if selfExit {
			// the heartbeat-line probe self-exited
			return l.stopRetrying("the server told this listener to stand down")
		}
		if ctx.Err() != nil {
			return l.stopRetrying("this process is shutting down")
		}
		if opened {
			if activity {
				backoff = l.backoffStart
			}
			l.resetRefusals()
			l.noteDisconnect("stream ended: %v", err)
		} else if errors.Is(err, errSSERefused) {
			l.noteDisconnect("connect refused: %v", err)
			if l.foldRefusal() {
				l.announceHeldDisconnect()
				l.logf("listen: server refused the SSE %d consecutive times over %s — "+
					"fail-closed: self-terminating instead of retrying forever "+
					"(a refused listener is a zombie, not a client with bad luck).",
					l.refusals, l.clock().Sub(l.firstRefusalAt).Round(time.Second))
				// 🔴 Give-up line BEFORE the kill: a successful selfTerminate SIGHUPs
				// this process and never returns (suicide.go), and
				// seeds/boot_sequence.md tells the fleet that only this line means
				// the connection has stopped.
				rc := l.stopRetrying("the server refused this listener authoritatively " +
					"for the whole grace window")
				if l.selfTerminate != nil {
					l.selfTerminate()
				}
				return rc
			}
		} else {
			l.resetRefusals()
			l.noteDisconnect("connect failed: %v", err)
		}

		if l.once {
			return l.stopRetrying("--once was set: this run makes a single attempt")
		}
		if !sleepCtx(ctx, l.sleep, backoff) {
			return l.stopRetrying("this process is shutting down")
		}
		backoff = nextBackoff(backoff, l.backoffStart, l.backoffCap, l.jitter())
	}
}

func (l *listener) flushActivityEvery(ctx context.Context) {
	ticker := time.NewTicker(l.activityFlushEvery)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			flushActivity(l.activityAPI, l.cfg, float64(l.clock().UnixNano())/1e9)
		}
	}
}

// Copy-twin of ocwarden sleepCtx.
func sleepCtx(ctx context.Context, sleep func(time.Duration), d time.Duration) bool {
	if ctx.Err() != nil {
		return false
	}
	sleep(d)
	return ctx.Err() == nil
}

// A mis-wire (no OC_ID/OC_TOKEN) exits 0 quietly, mirroring Python cmd_listen.
func runListen(cfg Config, env func(string) string, once bool, out io.Writer) int {
	// Wrap before the first print: the mis-wire line below must be stamped too.
	activityHooks := runsActivityHooks(out)
	stamper := &eventStamper{clock: time.Now}
	out = &stampWriter{inner: out, stamp: stamper.suffix}

	// OC_BASE CLASSIFICATION: ANNOUNCED, NEVER REFUSED — the only subcommand in
	// that category: an unset or malformed OC_BASE is named on the connect and disconnect lines
	// (baseAddressOrigin), never refused.
	//
	// 🔴 Not refusing IS the owner ruling (rc-55a969718c98, option [1]): here a
	// refusal is an exit, and an exited member looks dead. The tests will not stop
	// a reversal — each checks one printed line, so a mutant that prints it and
	// then leaves stays green. Hence also not a warnMissingBase caller, and never will
	// be: that caller list is not the list of subcommands that care about OC_BASE.
	if cfg.MemberID == "" || cfg.Token == "" {
		fmt.Fprint(out, "[ocagent] listen: no OC_ID/OC_TOKEN — nothing to do; exiting.\n")
		return 0
	}
	return newListener(cfg, env, out, once, stamper, activityHooks).run(rootCtx())
}

// 🔴 A separate function so the wiring can be pinned: review set
// cfg.BaseConfigured to a constant inside runListen and every test that builds
// its listener directly stayed green while the feature was gone.
func newListener(cfg Config, env func(string) string, out io.Writer, once bool, stamper *eventStamper, activityHooks bool) *listener {
	api := defaultHTTPClient()
	return &listener{
		stamper:           stamper,
		cfg:               cfg,
		api:               api,
		streamClient:      newSSEStreamClient(),
		sleep:             time.Sleep,
		backoffStart:      listenBackoffStart,
		backoffCap:        listenBackoffCap,
		idleReadTimeout:   listenIdleReadTimeout,
		jitter:            defaultJitter,
		out:               out,
		probe:             makeSessionProbe(env),
		clock:             time.Now,
		probeUnknownGrace: probeUnknownGrace,
		refusalGrace:      sseRefusalGrace,
		selfTerminate:     func() { cmdSuicide(cfg, env, out) },
		sseCursorPath:     sseCursorPath(cfg),
		winddown:          newWindDownHook(api, cfg, out),
		recycle:           newRecycleHook(api, cfg, out),
		drainWarn:         &drainWarner{},
		ack:               newAckGate(env, os.Stdin, os.Stderr),
		replySeen:         loadReplyCardSeen(replyCardSeenPath(cfg)),
		taskSnaps:         map[string]taskSnap{},
		once:              once,

		activityHooks:      activityHooks,
		activityAPI:        newActivityClient(),
		activityFlushEvery: activityFlushInterval,
	}
}

func runsActivityHooks(out io.Writer) bool {
	_, codex := out.(*codexFrameWriter)
	return !codex
}

func rootCtx() context.Context {
	ctx, _ := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	return ctx
}

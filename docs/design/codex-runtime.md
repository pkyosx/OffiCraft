# Codex runtime — provider adapter design

> Status: implemented and validated end-to-end on isolated `host-m1`. Claude remains
> the backward-compatible default.

## Goal and compatibility boundary

OffiCraft selects an AI CLI runtime per permanent member and per outsource worker:
`claude | codex`. Existing rows, clients, task manuals, and warden `start` frames that omit
the field fold to `claude`. The existing Claude launch path and legacy Claude telemetry
fields remain intact.

The server stays provider-neutral. It persists the selection, folds the existing
`persona_context`, chooses a runtime-capable machine, and sends one common `start` frame.
The warden owns the provider adapter:

```text
member / outsource runtime
          |
server: persona + JWT + lifecycle
          |
warden start {runtime, model, effort, ...}
          |
     +----+----+
     |         |
  Claude    Codex App Server
  adapter   adapter + ocagent listener
```

## Codex adapter

The Codex correctness path is a warden-managed `codex app-server` plus the existing
`ocagent listen` lifecycle listener. A TUI may attach remotely for observation or manual
interaction, but TUI presence is not a liveness dependency. The App Server and listener
survive TUI disconnects and preserve the same OffiCraft member identity.

The adapter reuses the Claude persona mechanism:

1. write the server-folded context to the member's private `persona.md`;
2. configure the same OffiCraft MCP endpoint and member JWT;
3. pass the persona file's whole text, behind a short header, as the App Server
   developer instructions. Codex re-injects developer instructions after every
   compaction and drops tool outputs, so a persona read through the shell would be
   lost at the first compaction.

No generated `AGENTS.md`, duplicate prompt fold, or per-member `CODEX_HOME` is introduced.
Codex uses the machine user's existing login/config, just as Claude uses the shared machine
user's existing login.

The adapter uses App Server's stdio JSON-RPC transport. App Server is still an evolving
upstream surface, so protocol/version handling stays isolated in the sidecar and a failed
initialize/thread start terminates the session visibly for normal OffiCraft reconciliation.

## Global context: one policy, runtime-selected boot tails

OffiCraft keeps one canonical Global Context. Governance, identity, MCP, chat, reply cards,
tasks, manuals, lifecycle semantics, and `ocagent` commands are provider-neutral
and must not be copied into separate Claude and Codex personas. Only the small, read-only
Boot Sequence is runtime-specific, because listener ownership and the readiness boundary
genuinely differ:

```text
shared Global Context
  + role / insight / owner additions
  + actor boot semantics (member or outsource)
  + runtime boot sequence (Claude or Codex)
```

This is composition across two independent axes, not four persona copies:

- **Actor semantics** remain the existing member vs outsource distinction:
  members report waking and recover their resume snapshot; workers claim their one task.
- **Runtime mechanics** describe only who owns the listener, context reporting,
  interactive-question behavior, and model-call outcome reporting.

On both runtimes the agent never starts the listener. On Claude, the notification mod submits
the boot prompt, then runs `ocagent listen --deliver-mod` as a child of the member's Claude Code and
submits each event it prints into the main conversation. Claude `statusLine` feeds context
telemetry and `AskUserQuestion` stays disabled.

The Codex member boot sequence changes only execution ownership:

1. The sidecar starts a boot-only App Server turn. The member performs
   `report_waking` + resume recovery (T-4595: a worker walks the SAME sequence — its
   `report_waking` is also the assigned → active claim), then completes
   that turn.
2. `turn/completed` is the readiness boundary. Only then does the sidecar launch
   `ocagent listen --deliver-codex` and consume its JSON-framed stdout; the model must
   not launch a second listener.
   Every `turn/completed`, this one included, also records the turn's model-call outcome:
   `completed` is a success, `failed` is a failure, `interrupted` counts as neither.
   A rejected steer retries the same complete input once as `turn/start`, waiting in
   the queue if another start is pending. Only a rejected start nacks its batch.
   The known turn identity is retained until new turn evidence or `turn/completed`;
   while starting, subsequent inputs wait rather than steer the previous turn.
   Within an active turn, each completed `agentMessage` item also reports its
   `completedAtMs` as the success time. The sidecar reports it immediately when no
   success has been reported yet, a newer failure needs clearing, or at least 30
   seconds have passed; otherwise the next identity heartbeat carries the success.
   User and tool items do not count. A failed turn's second-resolution end time is
   advanced by one representable float when needed to keep it newer than the latest
   success; an interrupted turn remains neither success nor failure.
3. The sidecar converts listener events into the established idle `turn/start` / active
   `turn/steer` policy. Thus SSE presence still means ready/online and false-online during
   boot remains impossible.
4. The moment the listener reports its stream is up, the sidecar opens ONE turn it authors
   itself, telling the agent to carry on with the post-SSE steps of its boot document.
   Without it the boot ends in a dead stop: this runtime's agent must not mount its own
   listener, so it hands control back after step 1 — and it only ever runs when a listener
   line becomes a turn, and until the disconnect-notice policy below the `connected` line
   was exactly the one the forwarding filter dropped. The wake fires ONCE per session and
   deliberately not on reconnects, which are network blips whose only effect would be to
   re-issue a boot instruction into work already under way — a reconnect now reaches the
   agent as the short transport notice instead, never as this turn. Its text
   NAMES the step instead of restating it: the boot document belongs to the owner and
   moves, and a copy of its wording here would be a second source of truth.
5. App Server `thread/tokenUsage/updated` supplies the current turn's usage (`last`), the
   thread's cumulative usage (`total`) and `modelContextWindow`. The sidecar computes the
   context percentage from `last.totalTokens / modelContextWindow` and posts it as the same
   gauge Claude's `statusLine` reports; `total` can exceed one context window and feeds only
   the token totals. Existing warning/handover thresholds remain server-owned and unchanged.
6. `request_user_input` is disabled and bridged to reply cards as described below.
7. Sub-agents (any nesting level) run on their own threads over the same App Server
   connection and send their own `turn/started`, `turn/completed`,
   `thread/tokenUsage/updated` and `contextCompaction` items. Only the main thread's
   (the id `thread/start` returned) turn events drive steering and the turn outcome, and
   only its usage and compaction items drive the context percentage and the compaction
   count. A sub-agent's completed `agentMessage` still counts as a model-call success.
   Sub-agent turns also feed the member's activity report (`POST /api/agent/activity`),
   named from the parent's `subAgentActivity` item. The report's waits are the session's
   background terminals: a `commandExecution` item with a `processId` (unified exec, whose
   process can outlive its turn) is open from its `item/started` until its
   `item/completed`, which Codex sends when the process exits, even after the turn ended,
   or until its thread's `thread/closed` (closing terminates the thread's processes, and
   their `item/completed` is not guaranteed to arrive afterwards).
   Commands of every thread in the session count, sub-agents included, as Claude Code
   lists the whole session's background tasks. Like Claude Code's, the waits reflect the
   moment a turn last completed: a command started mid-turn is listed once a turn
   completes while it is still running, and drops out as soon as it exits. Each is a
   `shell` wait described by its command line (cut to 200 characters), at
   most 50 of them.
   The sidecar never resumes a thread, so these items alone give the full set.
   Sub-agent token usage is counted into
   the account's `tokens` (`POST /api/monitoring/telemetry`): the sidecar keeps the latest
   cumulative `total` of every thread seen this session, main and sub-agents, kept after
   a thread ends, and reports the per-key sum (owner ruling).
   The same report carries `cost`, the session's running estimate at OpenAI's Standard
   list prices (`codex_cost.go`), in the field Claude members use. Each update's `last` is
   priced on its own, because the long-context rates depend on the size of a single call.
   The main thread's model is the one `thread/start` answers, and a sub-agent's the one on
   the item that spawned it. A main model without a list price sends no `cost`; a sub-agent
   whose model is unknown or unpriced is left out. A compaction's update repeats `total`
   with an empty `last`, so what the compaction used is not counted.
   Codex writes a finished sub-agent's result into its parent's history (v1) or mailbox
   (v2) but never starts a parent turn for it, so an idle parent would sit on the result
   until some other input woke it. The sidecar acts on a sub-agent thread's
   `turn/completed` with any status but `interrupted` (an interrupt leaves no result).
   The parent is the thread that declared the spawn — the `collabAgentToolCall`
   `spawnAgent` item's `senderThreadId` (multi-agent v1) or the thread carrying the
   `subAgentActivity` item of kind `started` (v2; its other kinds sit on whichever thread
   talked to the agent, and the `started` item also gives the v2 agent's `agentPath`) —
   and no recorded parent means the main thread. The first recorded parent stands, and
   one that would close a cycle is refused.

   - A parent with a turn running, or already woken or reported (until its next
     `turn/started` or its thread leaving the active status), gets nothing: the result
     reaches its running turn natively, so several children ending together cost one
     action and nobody is interrupted.
   - Idle main thread: one sidecar-authored `turn/start` saying a sub-agent finished and
     to continue from its result.
   - Idle v1 sub-agent: the same `turn/start` sent on that sub-agent's thread, without
     `effort` (it would override the one the sub-agent was spawned with), tracked apart
     from the main thread's delivery state.
   - Idle v2 sub-agent: the App Server refuses direct input to v2 sub-agents, and only
     another agent's `followup_task` makes an idle one read its mailbox. So the sidecar
     leaves it alone and tells the main thread instead, naming both agent paths and
     asking it to `followup_task` the parent if the result needs handling — as a new
     turn when the main thread is idle, steered into its running turn when busy (the one
     case a busy main thread is sent anything, because nothing else would tell it), or
     queued behind a turn that is starting. Members' models run v2, so this is the
     common nested path. A v2 parent in a durable sleep is woken by Codex itself when the
     child's mail arrives, so the notice to the main thread is then a harmless extra. A
     refused notice releases that parent, so its next finished child is reported again.

   Nesting follows from the same rule: once an intermediate sub-agent runs and finishes,
   its own end wakes the main thread. Main-thread messages are ordinary deliveries without
   a listener batch, so OffiCraft events arriving meanwhile wait for and steer the woken
   turn. A refused wake is logged in the pane and dropped.

### Usage limit

A turn refused with `usageLimitExceeded` ends for good, and the listener has filed its
events as read at `turn/started`. Claude Code waits out the limit and retries by itself;
for Codex the sidecar does the waiting (`cli/ocwarden/codex_usage_limit.go`):

- It keeps the events of every turn that has not completed. A completed or an interrupted
  turn clears them.
- From the refusal on, no main-thread turn starts. Listener events, the post-boot wake and
  sub-agent wakes are held. Listener events are written to `codex-held-events.json` in the
  member's working directory before their batch is acked; a failed write nacks the batch,
  and its chat is dropped here because the listener prints it again. Notices meant only for
  the running session (stop, refocus, context-high, token-expiry, transport) are never written.
- `account/rateLimits/read`, which calls no model, is read every 5 minutes and at the known
  reset time, so an early reset, another login or bought credits are noticed.
- When the reading shows the limit lifted, the member waits a random 0 to 5 minutes, reads
  once more, and resumes. When no reading shows what refused the turn (credits or a spend
  cap), it tries after 15, 30 and then every 60 minutes. The same spacing is the minimum
  after a resume that was itself refused, or that failed for any reason before the model
  answered. After the model has answered, only another usage limit starts a new wait.
- The resume is one turn: a short notice and every held event with the time it was received.
  A member whose boot turn never completed gets `Start.` again first.
- The file is deleted once the model has answered in the resume turn, so a stop or refocus
  after that does not hand the events over twice. A new session on the same machine
  picks up a file that is still there. It does not follow a member to another machine or to
  Claude.

`rateLimitExceeded` (Codex retries it by itself), `sessionBudgetExceeded` (OffiCraft sets no
session budget), server errors and lost connections start no wait: such a turn is reported and
its events are not sent again.

### Context compaction and refocus

Claude's percentage-based handover remains unchanged. Codex App Server keeps a durable
thread and can compact that thread without ending the session, so a transient context
percentage is not its useful handover signal. The sidecar counts completed
`contextCompaction` items and includes the current count in context telemetry. Once a live
session reaches the owner-settable round (`codex_compaction_threshold`, with
`codex_notice_round` the earlier warning), the existing graceful refocus flow runs; a real
session boundary clears the count before the replacement thread reports again. Monitoring
renders the count with no denominator (`context N% (compact: K)`); Claude remains
percentage-only.

The cockpit's Global Context editor remains a single shared owner-additions block. The
read-only Claude and Codex Boot Sequence variants are shown together in the preview. A
worker is handed exactly one of those two variants — the one for the runtime it is
actually running — and that seed's own execution-environment section is where the
listener owner and the interactive-question guard come from. Context telemetry needs
nothing from the member on either runtime, so neither seed mentions it. Thus no
recipient is asked to ignore another provider's instructions.

T-4595 removed the hand-written outsource-only tail that used to carry the runtime
notes after the seed. It was a second copy of one instruction for an audience staff does
not have, and two copies can only drift; the earlier regression in this area was a codex
worker being handed the Claude seed, which is the same failure one level up.

## Wake and steering policy

OffiCraft events are typed wake signals. An entity delta for chat, reply cards and tasks
names only the changed record and a few routing fields (a chat delta is `{id, from, to}`);
`ocagent listen` fetches the record over REST, prints the notice (for chat, the message
itself), and marks chat read through `POST /api/chat/mark-read` only after the delivery is
acknowledged. The wind-down notice on a member delta (`offboard_notice`, the whole Stop or
Accelerated stop document) and the directed bands (`context-high`, `token-expiry`) carry
their own text, which the listener prints without a refetch (spec/sse.md §2.2, §6, §6.1). The
agent acts on what it reads through MCP.

- Each Codex listener frame carries one complete notice in its `text` field, including
  all continuation lines. A chat drain can contain several notices; its batch marker
  closes the delivery acknowledgment window, not an individual message. Offboard and
  recycle notices retain their existing text and timestamps inside a single frame.
  Claude delivery routes keep their existing output.
- Idle thread: a complete notice starts a new turn. Events arriving before the
  start is confirmed wait in order; once the turn id is known, they steer that turn.
  A batch is acknowledged only after every queued or in-flight delivery is accepted.
- Active thread: steer the active turn.
- Listener transport, per the owner's disconnect-notice policy: an outage interrupts the
  agent at most twice — once when it starts and once when it ends — and every retry in
  between is swallowed. Once the stream has been up, ocagent holds the disconnect line for
  a few minutes and prints neither line if the stream is back by then, so a station
  version change (about a minute) interrupts nobody. The retry cadence itself is untouched; only the narration is. A
  third line is owed when the retry loop actually STOPS, because otherwise "still
  retrying" and "given up" are the same silence and the agent cannot tell which one it is
  sitting in. So the sidecar forwards exactly the disconnect, the reconnect (which also
  says whether the station changed) and the give-up line, and drops the rest of the
  chatter. The FIRST connected line of a session is the one exception: it opens the
  sidecar-authored post-boot wake turn described above INSTEAD of being forwarded, so one
  line never produces two turns. A reconnect kept quiet prints `[ocagent] listen: resumed`
  instead; the sidecar re-reads rate limits and re-announces identity on it (a restarted
  station has lost both), and like the batch marker it never becomes a turn. ocagent
  prints it only after a connect, so it never stands in for the post-boot wake. Both runtimes are held to this same policy; ocagent
  decides what is printed, and this filter decides what a codex member is shown.
- Listener or App Server exit: terminate the sidecar. The listener child is killed/reaped,
  SSE presence drops honestly, and existing OffiCraft reconciliation restarts the selected
  runtime. Durable server state and the existing `ocagent` cursor remain authoritative.

This matches the existing Claude mechanism at the architectural level: one private persona,
one lifecycle listener, one provider launch adapter, and MCP as the authority.

### User-input requests become OffiCraft ask cards

Codex command approvals and Codex user-input requests are separate mechanisms.
`approval_policy = "never"` removes approval prompts, but the App Server protocol may still
emit `item/tool/requestUserInput`. OffiCraft must bridge that request into the existing
reply-card mechanism instead of waiting for an unattended TUI:

1. Prefer prevention: start Codex in default collaboration mode with
   `features.default_mode_request_user_input=false`, and instruct it to use OffiCraft
   `create_reply_card` whenever owner input is required. This is the Codex equivalent of
   Claude's `--disallowedTools AskUserQuestion`; the explicit feature override pins the
   current default against version/config drift.
2. If App Server nevertheless emits `item/tool/requestUserInput`, the sidecar REFUSES to
   open the card on Codex's behalf (T-18) and answers each question with an instruction to
   open it itself through `create_reply_card`. The warden holds no `task_id` and no
   `step_id`, so every card it minted here relied on the server inferring a binding — and
   an inference that missed produced a card with no `等我回覆` hold that the owner's answer
   would later be refused for. `create_reply_card` now requires an explicit `linked_task`,
   and the only party that knows what the question is about is Codex.
3. That refusal text CARRIES the secret warning. While the warden opened the card it read
   `question.isSecret` and put a warning into the card body; nothing executes that path any
   more, so the warning moved into the refusal. Without it, Codex would open a card for a
   credential with nothing telling it to use a `secret` card rather than type the secret
   into a body.
4. The sidecar immediately completes the App Server request with that text and instructs the
   active Codex turn to yield. It MUST NOT leave the JSON-RPC request pending, because that
   request belongs to one App Server client connection and would be fragile across
   reconnects.
5. The answer or expiry arrives through the existing directed `reply_card` SSE
   delta. The durable wake starts the next idle Codex turn, which reads the authoritative
   card(s) with `get_reply_card` and continues once the required answers are settled, or
   replans after expiry.
6. Never wait for TUI input. A sidecar restart creates a fresh App Server thread, while cards
   already committed remain authoritative OffiCraft state.

MCP `mcpServer/elicitation/request` remains disabled/declined unless it is deliberately
given a separate product mapping. It must never silently become a TUI dependency.

## Capability, installation, and placement

Install resolves and stamps both `OC_CLAUDE_BIN` and `OC_CODEX_BIN` when available. An
installation is usable when at least one provider resolves; selecting a missing or
logged-out provider fails that spawn clearly without breaking the other provider.

Warden telemetry adds a provider-neutral `runtimes` map:

```json
{
  "claude": {"installed": true, "logged_in": true, "version": "…"},
  "codex": {"installed": true, "logged_in": true, "version": "…"}
}
```

The map contains readiness only—never tokens, credential values, or credential paths.
Legacy Claude probe fields stay for existing clients. Codex placement always requires an
explicit `installed == true`. Neither runtime's `logged_in` gates placement (owner ruling
2026-10-01): it only drives the logged-out mark on the member and the monitor page. The
login check that refuses a start runs on the machine, when the START arrives — the same
check the heartbeat reports (`claude auth status` / `codex login status`), run on the spot:
logged in launches; an explicit logged out refuses with `claude_not_logged_in` /
`codex_not_logged_in`; unknown (an unreadable keychain, a timeout, output that does not
parse, a `codex` that would not start) launches. The verdict replaces the machine's login
report at once and the heartbeat is sent immediately. `OC_CLAUDE_CRED_CHECK=0` switches the
Claude half of that spawn-time check off. A completely absent capability map preserves
legacy Claude placement; after any map is reported, Claude placement needs a `claude` entry
but does not gate on its `installed` value. Placement is an explicit decision (owner ruling 2026-07-25): a placement
that is offline or lacks the selected runtime is NOT substituted by another host, and
there is no automatic placement to fall back on — a machine nobody named is no placement
at all. Either way no `start` is dispatched; the stall is named on the row the cockpit
reads (`last_op_reason` — `no_machine_selected`, and `machine_unavailable` when the named
machine cannot take it, for staff and outsource alike), and reconcile retries after
telemetry or placement changes. A machine-side not-logged-in refusal is folded into
`<code>: machine '<id>' is not logged in to <runtime>` (the id is the reporting machine,
stamped at the server's receipt time) and is not overwritten by the wake_timeout or back-off
of the start it refused. A machine-side `notify_claude_too_old` refusal (Claude Code below the
notification mod's minimum) is kept the same way, with the warden's own text.

### An UNSET runtime is resolved at placement, from that machine

A member row may hold NO runtime at all. That is a durable third state, distinct from
"the owner picked claude" (T-b3d0): `seedOutOfBox` writes Mira with no runtime, and the
two creation paths that mint a member — `hire_member` (`POST /api/members`) and
`POST /api/roles`, the cockpit's 招攬新成員 — leave it empty when the caller names none
(T-ae8b). `resolveEmptyRuntimeForPlacement` (`server/ocserverd/reconcile.go`) fills it at
the first START dispatch, from the target machine's reported `runtimes` map, and persists
the choice on the roster row: claude if ready, else codex if ready, else nothing is
persisted — the resolver refuses to freeze a guess onto the row. It does NOT follow that
an unready box is refused: the runtime stays unset, `NormalizeRuntime` folds it to
`claude`, and `runtimePlacementRefusal`'s claude arm does not gate on `installed`
(`api_machines.go`), so the START is still dispatched and the failure surfaces at spawn
time, not at the gate. A member whose
runtime is already set is never touched; the owner's choice always wins. No capability
map reported yet leaves it unset, which is today's legacy behaviour
(`NormalizeRuntime("") == claude`).

**A claude `logged_in: false` does not make the resolver choose codex.** The warden
measures Claude login with `claude auth status`, run in the environment members launch
with and re-run every `runtime_login_check_interval_secs` (an org setting, default 300 s)
while it reads logged in, and every `runtime_login_recheck_interval_secs` (default 30 s,
i.e. every heartbeat) while it reads logged out or unknown, each runtime on its own
(both delivered in the heartbeat reply): `true` when it reports logged in, `false` only when it
reports logged out, the owner's interactive shell environment was in hand (the one the
last spawn captured, or before any spawn one the check captures itself; without it a
credential exported from `~/.zshrc` goes unseen, so that case stays absent — except when
the owner has switched capture off with `OC_AGENT_ENV_INHERIT=0`, since members then
launch without that shell too and the `false` is accurate) and, on
macOS, the warden can read the login keychain (a locked keychain makes a signed-in
claude report logged out, so that case stays absent too), and absent on a timeout or
unparseable output. Wardens older than v0.5.211-beta.1 also sent a
`false` that was a guess, and the reading is a single moment of one host. Persisting codex
on it would pin the member permanently: that already cost one machine once, with no
backfill to undo it, and every hire is born UNSET, so it would reach every future member
on that machine. So the resolver declines to choose, leaves the runtime unset, and logs
why and what to do about it (sign Claude in on that machine, or set the member's 執行環境
by hand). The START goes out, and the machine's own check at spawn either launches it or
refuses it with `claude_not_logged_in`. A visible, reversible failure is preferred to an
invisible irreversible switch.

🔴 **The consequence, which is deliberate and owner-known: hiring is not a pure
function of the request.** The same `hire_member` call yields a Claude member on one
machine and a Codex member on another, because the answer is read from the machine at
placement time, not from the request. This is the point — a codex-only box must be able
to hire without first installing Claude Code — but it means the runtime a new member ends
up on **cannot be predicted from the request alone**. A caller who needs a specific
runtime must name it explicitly; naming it also pins it permanently.

Nothing about this is visible on the wire. Every DTO runs `NormalizeRuntime`, so an unset
row is reported as `claude` in API responses and in the cockpit, exactly as before; only
the persisted value changed. One trap follows from that pairing: the cockpit's 喚醒／更改
dialog seeds its runtime cell from the normalized value (`member.runtime || "claude"`,
`MemberDetailPanel.tsx`). Confirming it UNCHANGED is safe — both submit paths compute
`launchChanged` over runtime/model/effort first and skip `patchMember` when nothing moved,
and the offline wake branch sits outside that guard — so an untouched dialog writes no
runtime. That left a narrower trap, and it is now CLOSED: editing **model or effort**
makes `launchChanged` true, and the seeded runtime cell used to ride along in the same
PATCH — writing a concrete `claude` onto a member nobody chose one for and permanently
disabling the resolution above, from a dialog where the owner never touched the runtime
control.

The panel now sends `runtime` only when that control actually MOVED off what it was
showing (`runtimeChanged`); an unsupplied field leaves the stored value untouched, and `""`
cannot be sent instead because `ValidRuntime` 422s it. Pinned by
`MemberDetailPanel.runtime-unset-not-submitted.test.tsx`, whose fourth case is the positive
control that the panel still emits `runtime` for a real pick.

⚠️ The cost, stated so nobody re-opens it as a bug: an owner looking at an unset member sees
`claude` and cannot deliberately pin THAT claude from this dialog, because re-choosing the
value already on screen is indistinguishable from not choosing at all. Only one of the two
readings can be honoured and honouring the silent one is what broke resolution. A dirty-flag
on the control would not fix this either — a native select re-choosing its current option
fires no change event, so it would be a rule that only sometimes works.

## Launch policy

The selected adapter receives the shared launch knobs:

- `model`: provider-specific free string; blank uses that provider's default. For Codex it may
  also be a model family (`astra`, `sol`, `terra`, `luna`), resolved per start as below.
- `effort`: exact shared vocabulary `low | medium | high | xhigh | max`; omitted uses `medium`.
- Codex sandbox: `danger-full-access`.
- Codex approvals: `never`.

For a blank Codex model, the sidecar's developer instructions tell the agent to omit
`report_waking.model`.
The model must not guess its own identifier and persist that guess, because the persisted
value becomes an explicit override on the next wake and would replace the machine's Codex
default. An explicit OffiCraft model is reported back verbatim.

A family word is resolved by the warden at spawn, after the `codex login status` gate and
before the launch line is built: it asks that machine's Codex App Server for `model/list`
(no thread is started), keeps the non-hidden ids that are exactly `gpt-<version>-<family>`,
and launches the one with the highest version, compared numerically part by part (6.1 > 6 >
5.6). The sidecar, `thread/start`, the `report_waking` instruction and telemetry only ever
see that full id, so `actual_model` is the id the member landed on and can differ between
machines or across a Codex upgrade. A full id or a blank never reaches this step. When the
list names no model of the family, or cannot be read, the spawn is refused with
`codex_model_family_unavailable` and the member's 最近操作 says which Codex version was asked
and what it lists; the member is never started on the bare word. The warden advertises this
ability as `runtimes.codex.model_families: true` in its heartbeat, and placement does not
send a member whose model is a family word to a machine without it (the reason lands on the
member or worker row as `machine_unavailable`).

These settings intentionally favor capability for this trusted-machine deployment. They do
not expand OffiCraft authorization: member identity, MCP scope, task governance, and
server-side validation remain unchanged.

## Account attribution is runtime-paired

An account key is a *runtime-specific* identity: Codex obtains a ChatGPT account, Claude
obtains its own OAuth account, and the two live in different identity spaces. Telemetry,
however, is ONE shared per-actor entry that every reporter partial-merges into. Without a
rule, a member that changed runtime (or whose machine hosts both) was displayed with
whichever account key happened to be in that entry — the member panel showed a `claude`
member holding the machine's `codex` account.

The rule, implemented in `server/ocserverd/account_display.go`:

- the account key, its provenance stamp (`account_runtime`, internal to the in-memory
  entry — deliberately **not** on any DTO, so no wire surface changes) and the reporter's
  `account_label` move as **one atomic unit**. `applyAccountReport` is their only writer;
- a report whose runtime disagrees with the stored stamp **retires** the stored pairing —
  that key belonged to the runtime the actor just left, and the member row's runtime may
  lag a live switch;
- an account reported **without** a runtime is unprovable: it is neither stored nor
  allowed to leave the previous pairing standing. "Missing runtime" must never degrade
  into "some older runtime". Every shipped reporter already sends `runtime` alongside
  `account` (`cli/ocagent/contextreport.go`, `cli/ocwarden/codex_session.go`), so this
  costs nothing in practice and self-heals on the next report;
- the read side (`telemetryAccount`, used by the monitoring session/machine folds and by
  `foldActorRuntime` for the outsource-worker DTO) admits the key only when the stamp
  matches the actor's runtime. It never falls back to the entry's ordinary `runtime`
  field, which every later heartbeat rewrites.

Withholding is scoped, not global: the owner's **accounts overview** still lists every
reported key (it is global observability and the surface where the owner aliases a key);
only the per-actor session/machine attribution cells go honestly empty. Display naming is
unchanged and orthogonal — the owner's hand-set alias stays visible to every caller rank,
while the reporter-supplied `account_label` stays owner-only PII (T-260e).

### The Codex account key identifies a person, not a workspace (v2)

`codexAccountKey` (`cli/ocwarden/codex_session.go`) hashes the id_token claim
`https://api.openai.com/auth`.`chatgpt_user_id` under the versioned prefix
`officraft-codex-account-v2:`.

v1 hashed `tokens.account_id` from `~/.codex/auth.json`, which is the ChatGPT
**workspace/organization** id — byte-identical to the id_token's `chatgpt_account_id`
claim (verified on a live machine). Its comment claimed only the half it got right
("equal ChatGPT accounts on separate machines map to the same monitoring account") and
was silent on the half it broke: two *different* people in one workspace also mapped to
one key. Measured consequence: two machines logged in as different humans produced the
identical key `codex:12345678…`, so their spend summed into one row and their separate
5h/7d windows overwrote each other — the "latest report wins" rule for usage windows
assumes one key means one quota, and for Codex that assumption did not hold.

The version prefix moved to `v2` because the *input semantics* changed; v1 and v2 keys
must not merge into one row. Rejected identifiers and the reasoning (email/name are
mutable PII, `sub` is IdP-connection scoped, `sid`/`jti` are per-token) live in the
function comment, which is the authority.

**What the version bump actually does on upgrade.** The accounts fold groups by the key
an actor is reporting *right now*, and `banked_cost` is a durable per-actor column that
the fold adds under that current key. So the v1 row does **not** freeze: nobody reports
it any more, so it disappears from `/api/monitoring`, and each actor's banked history
re-attaches to its machine's v2 personal key — money that used to sit in the shared
workspace row is re-credited to whoever is logged in on that machine now. What genuinely
is stranded is the owner's hand-set alias: `account_alias` rows are keyed on the v1
string and become orphans, so the owner re-aliases the new key once; until then the
accounts row shows a bare `codex:…` digest. During a *mixed* fleet one person appears as
two rows (old wardens send v1, new ones send v2) and converges only when the last warden
is upgraded — upgrade the fleet in one pass.

**Known trade-off: fail-empty is silent on the wire.** `applyAccountReport` treats
"account empty + runtime present" as a no-op — it neither stores nor clears the pairing —
so a machine that stops being able to read the claim keeps being served under its last
successfully reported key until the server restarts, and no telemetry field separates
"no Codex account here" from "could not read one". Accepted deliberately: the obvious
remedy (fall back to the workspace id) is the defect being removed. If it ever needs
solving, solve it server-side with an explicit unknown-account signal.

Degradation is deliberately fail-empty: no `auth.json`, unparsable JSON, a malformed or
undecodable id_token, or a missing/blank claim all yield `""` ("this machine has no
identifiable Codex account"). It never falls back to the workspace id, because that
would silently restore the v1 collision on exactly the machines whose token could not be
read, with nothing in the telemetry to show which ones. Sentinels for both directions
(different people → different keys; one person on two machines → one key) and for every
degradation branch are in `cli/ocwarden/codex_session_test.go`; they run against
`codexAccountKeyForHome(t.TempDir())` fixtures and never read the real home directory,
which holds live credentials.

## Attribution

OffiCraft-authored Codex commits use the human git author only and do not add a Codex
co-author trailer. Existing Claude attribution behavior is unchanged.

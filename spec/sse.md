# spec/sse.md — the `/api/events` SSE contract (M1 wire freeze)

> Status: **frozen** (M1 spec freeze). This document is the behavioural contract for the
> server-sent-events surface that `spec/openapi.json` cannot express: frame shapes, topic
> vocabulary, connection-lifecycle side effects, and the presence projection. A replacement
> implementation (the Go rewrite) MUST satisfy every MUST/MUST NOT assertion here; anything
> explicitly marked *implementation detail* is free.
>
> Source of truth at freeze time: commit `6dd7280`. The assertions are normative and
> self-contained.

## 1. Endpoint

- `GET /api/events` — **gated** (bearer JWT; see spec/lifecycle.md §1). An unauthenticated
  request MUST be refused `401` before any stream bytes are sent, and so MUST a credential
  a revocation cut refuses (spec/lifecycle.md §1.3) — except a member that has left the
  roster: its handshake is refused `409` `conflict` by the stop gate, pre-stream, the
  refusal an agent listener exits on (spec/lifecycle.md §1.3 cut 5).
- The response MUST be `Content-Type: text/event-stream` and MUST carry
  `Cache-Control: no-cache` and `X-Accel-Buffering: no` headers.
- The stream MUST begin with the comment line `: connected\n\n`.
- **Heartbeat**: whenever the stream has been quiet for **15 seconds**, the server MUST emit
  a heartbeat. The 0.25 s internal poll cadence is an implementation detail; the 15 s heartbeat period is contract (client
  watchdogs and proxies are tuned to it). Its form depends on the connection:
  - an **owner** connection (no member identity — the browser cockpit) gets the NAMED event
    `event: heartbeat\ndata: {}\n\n`. A comment never reaches `EventSource` script, so a
    comment cannot prove liveness to a browser; a named event never reaches `onmessage`, so it
    is not a delta and MUST NOT cause a refetch.
  - an **agent / warden** connection keeps the comment `: heartbeat\n\n`. Their parsers ignore
    `event:` and dispatch every `data:` line as a frame, so they MUST NOT be sent the named
    form.
- **Client stall watchdog** (browser): any received event (heartbeat, delta, or the open)
  counts as liveness. If nothing has arrived for **45 s** (3 heartbeats) on a stream that is
  not CLOSED, the client treats it as half-open — `EventSource` has no read timeout, and a
  dead path can stay OPEN indefinitely — closes it and rebuilds through the same path as a
  permanent failure (§2.1), so the rebuilt stream's first open full-resyncs.
- One connection serves exactly one owner scope (the token's owner); a listener MUST receive
  only frames addressed to its owner (or a system broadcast, §4).

## 2. Delta frame shape

Every entity delta MUST be emitted as one SSE event of exactly this shape:

```
id: <seq>
data: {"seq":42,"topic":"member","op":"patch","data":{"entity":"member","key":"owner::m-1a2b3c","epoch":42,"deleted":false,"payload":{"id":"m-1a2b3c","name":"kyle","status":"active","desired_state":"online","owner_id":"owner"}},"ts":1752192000.123,"trigger":"owner"}
```

- The `id:` field MUST equal the frame's `seq`.
- The `data:` JSON object MUST carry exactly `{seq, topic, op, data, ts, trigger}` where
  `data = {entity, key, epoch, deleted, payload}` (`trigger` joined the envelope in the
  T-f39c listen-readability batch, owner-approved 方案 A — an ADDITIVE envelope field; a
  client MUST tolerate a frame without it, reading an absent/blank trigger as unknown and
  never suppressing on it).
- `ts` is a float unix-epoch timestamp. Compact JSON separators (`,`/`:`) are an
  implementation detail; field presence and values are contract.
- `trigger` names WHO caused the durable write the delta reports — see §2.3.
- `epoch` MUST equal `seq` (a single process-local counter serves both).
- When `deleted` is `true`, `payload` MUST be `null` and `op` MUST be
  `"remove"`.

### 2.1 `seq` semantics — restart rollback is allowed

- `seq` MUST be strictly monotonically increasing **within one server process**
  (pre-increment per publish, starting at 1). The counter is a single process-local
  sequence shared across all connections; because fan-out is per-recipient (§4), a filtered
  connection observes a monotonic **subsequence** of it — the `seq` values it sees increase
  but are not contiguous (gaps mark frames addressed to other members). Gaps are expected and
  MUST NOT be treated as loss: there is no replay, and a client full-resyncs on reconnect.
- `seq`/`epoch`/`id` carry **no cross-restart guarantee**: the counter is process-local and
  resets to 0 on restart (in-memory state inventory #8). A client MUST NOT treat a lower
  `seq` after reconnect as an error, MUST NOT use `Last-Event-ID` for replay (the server
  implements no replay), and MUST perform a full resync (refetch) on every reconnect.
- A future implementation MUST NOT "helpfully" persist the counter — clients are contracted
  to tolerate rollback, and persistence would be an observable behaviour change.
- **"Every reconnect" includes the ones the transport will not make for you.** A browser
  `EventSource` retries a dropped stream by itself, but on a non-200 response, a `401`, or a
  wrong `Content-Type` it FAILS the connection permanently and never retries. That is not a
  server-side event and produces no frame, so a client that leans on the transport's own
  retry simply stops receiving — indistinguishable, on screen, from an owner scope where
  nothing is happening. A client MUST detect that terminal state, rebuild the connection
  itself, and full-resync on the rebuilt one (a rebuild WITHOUT the resync is worse than no
  rebuild: the gap is then silently permanent). A client that answered `401` by reconnecting
  in a loop would be wrong twice over — the session is dead, so it MUST stop and re-
  authenticate instead of retrying. Because the failure is invisible by construction, a
  client SHOULD also surface the not-connected state to its user rather than recover in
  silence.

### 2.2 Reconcile-by-refetch (the client contract)

- A delta means "this topic changed → refetch its list/snapshot".
- `payload` is carried **for convenience only**; a client MUST NOT merge it in place — it
  lacks server-derived DTO fields. Payloads are deliberately partial. **Two fields break that
  rule and are named as exceptions**: `offboard_notice` (below) is the only payload key that
  a refetch CANNOT recover — no DTO carries it; and `deleted_ts` on a `chat` delete delta
  (below) may be applied to a held message straight off the delta, because a delete cannot be
  undone and so the value can never go stale. These are the only things a client may act on
  straight off the delta:
  - `member`: `{id, name, status, desired_state, owner_id}` for staff lifecycle and
    outsource assignment / claim / release, plus `offboard_notice` on
    the deltas that carry a collection order (T-c9c0). That field is the sentence telling
    the agent it is being collected, `\n`-joined with the WHOLE 〈停止〉 document as the
    server holds it — the server PUSHES the checklist; the agent never fetches it back.
    Staff and outsource members get the same text: nothing follows the document. 🔴 The
    〈任務結案〉 body is not appended for an outsource worker — a stop is a hand-off, and
    that body tells a worker to remove its external resources and stop updating the
    task, which is only right once the ticket has closed (the close notice, §8).
    Present ONLY while `offboardKindOf` says this member is being collected, and inside
    those states it rides **every** write to that row, not just the first — **the client is
    what de-duplicates**, by keying on the sentence it last printed (a server-side "only
    once" would lose the soft→final upgrade, which is a different sentence).
    A server MUST OMIT the key rather than send `""`: an empty string reads as "a notice
    arrived and it said nothing". Omission does NOT make the cases separable — a client
    cannot tell "this server is too old to push" from "there was nothing to say", and it is
    not meant to: both collapse onto the ONE thing it must do. A client MUST arm its "I am
    being collected but the checklist did not arrive" fallback on the key being **absent or
    blank** — losing the checklist is survivable, being collected without knowing it is not.
    The `context-high` directed band (§6) carries the same document through the same
    composer, but it is **not the same string**: `where`, the closer verb and the final-call
    clause are computed per path, and that band's `reason` wording is explicitly not
    contract. Audience is the member itself and — like every delta — any owner/dashboard
    connection, which reads no key of it.
  - `chat` (new message, or the owner deleting one): `{id, from, to}`; the delete's
    delta adds `deleted_ts` (epoch seconds), so an owner tab holding the row can mark it
    without a refetch. A delete also appends a `system` notice to the recipient, which
    emits its own `chat` delta `{id, from, to}`
  - `chat` (files deleted or restored): `{from, to, files_changed_in}` and no `id`. One delta
    per conversation and call, whatever the number of files. `from` and `to` are the two
    participants in no particular order; `files_changed_in` lists the ids of the messages
    whose files changed, sent by either side. No message was added and nothing was read, so a
    client needs to refetch only the listed messages it holds
  - `chat_read`: `{reader, peer, last_read_ts}`
  - `chat_group`: `payload` is `null`; refetch `GET /api/chat/groups`
  - `chat_suggested_reply`: `payload` is `null`; refetch `GET /api/chat/suggested-replies`
  - `settings`: `payload` is `null`; refetch `GET /api/settings` (and, for the display
    preferences, `GET /api/themes`)
  - `reply_card`: `{id, from, status, task_executor}` (create / answer / answer revision /
    expire / the owner's snooze all ride `patch`; refetch the card for the full context — the payload never
    carries the answer). `task_executor` is the acting executor of the card's task while
    that task is open, `""` otherwise
  - `task`: `{id, status, priority}` (any durable task write — status/priority/plan/
    steps/deps/executor; one topic per task entity, the member granularity). One
    exception: a change to the workspace setting `task_due_soon_lead_minutes` rides `task`
    with `payload` `null`, owner-only, because it moves every task's due-soon state at
    once without writing a task
  - `reminder`: `payload` is `null`; refetch `GET /api/reminders`
  - `task_manual`: `payload` is `null` (manual create/edit/delete)
  - `task_manual_suggested_reply`: `payload` is `null`; refetch `GET /api/task-manual-suggested-replies`
  - `shared_doc`: `{id}`; refetch `GET /api/shared-docs/{doc_id}`. A permanent delete rides `remove` with `deleted` true
  - `global_context` / `role_def`: `payload` is `null`
  - `context` / `monitoring` signals: `payload` is `null`
- `key` MUST be treated as an **opaque change hint**. Current key formats (clients MUST NOT
  parse them): `{owner}::{id}` for member/chat/reply_card/task/role_def,
  `{owner}::{type_key}` for task_manual, `{owner}::{doc_id}` for shared_doc, `{owner}::task.due_soon_lead_minutes` for the
  due-soon lead change on task,
  `{owner}::{participant}::{participant}` for a chat delta that carries `files_changed_in`,
  `{owner}::{reader}::{peer}` for chat_read, the bare owner id for chat_group, chat_suggested_reply, task_manual_suggested_reply, reminder and settings,
  `{owner}::{role_key}` for insight, the bare owner id for global_context, the bare agent id for context/monitoring signals.

### 2.3 `trigger` — actor attribution (and the client-side echo rules)

- `trigger` is the verified identity of the principal whose action caused the durable
  write this delta reports. Closed vocabulary of forms:
  - `"owner"` — an owner-scope request (the cockpit / owner API);
  - `"server"` — a server-internal producer with no acting request (reconcile,
    the outsource scheduler, an inbound webhook fold);
  - otherwise an **agent-scope token `sub`** — a member id (`m-…`), an outsource worker
    id (`ow-…`), or a warden member id.
- The value is taken from the verified token `sub` / scope of the request that performed
  the write (the caller-identity convention — never a client-supplied field). The SSE
  connect/disconnect edge writes (§5.2 waking-clear / cost-bank) attribute to the member
  whose connection edge fired them.
- `trigger` is **attribution metadata only**: it MUST NOT change fan-out. §4 audiences
  are computed exactly as before, and the owner/dashboard connection remains 全量 —
  the cockpit sees every frame regardless of trigger.
- **Echo suppression is a CLIENT-side rule** (the `ocagent listen` contract, owner-approved
  方案 A): an agent listener SHOULD silently drop a delta whose `trigger` equals its own
  member id — an agent connection only ever receives frames addressed to itself (§4), so
  `trigger == self` is by construction its own action echoed back (e.g. its own
  `update_step_status` fanning its own task delta), pure token burn. Frames triggered by
  the owner, the server, or ANY other member MUST still be processed; an absent/blank
  trigger MUST be processed (fail-open — old producer, unknown actor). **TWO topics are
  exempt from the frame-layer rule.**
  - **`member`** — a member delta naming self is a lifecycle NUDGE (wind-down / recycle
    hooks), not printed content, and the self-requested recycle (`restart_self`, T-4c71)
    deliberately rides a SELF-triggered member delta whose handover wake must still land;
    suppressing it would break graceful handover for zero token gain.
  - **`chat`** (T-48, owner ruling 2026-09-03) — a self-triggered chat delta MUST still
    drive the drain. Dropping the frame does not avoid the work, it POSTPONES it: the
    message the delta announced stays unread server-side until some other actor's delta
    happens to flush it, which is the defect the paragraph below already describes. The
    token saving the frame rule was after is delivered by the message layer instead: the
    drain declines to PRINT a message whose sender is the listener itself, while still
    filing its read receipt — the one place in T-48 where something is marked read without
    being shown, and it is deliberate because the reader wrote it. One self-send costs one
    extra `GET /api/chat`, and the audience of a self-addressed write is a set, so it is
    one frame and one drain, never a fan of them. Marking read fans only `chat_read`,
    which this listener does not act on, so the two cannot form a loop.
- **The echo rule has a SECOND layer, on the refetched message's `from`.** The frame layer
  above is necessary but NOT sufficient, because on its own it can only ever DELAY a self
  echo: a suppressed chat delta never drives the listener's chat drain, so the message that
  delta announced is never marked seen. It stays in the unread window until something else
  drives a drain — a chat delta from some OTHER actor, which then flushes the whole
  self-sent backlog alongside the message that actually arrived, or the silent boot
  baseline of a listener restart. Closing that half means applying the same predicate one
  layer down, to the sender of each refetched message. A listener that suppresses at the
  frame layer MUST therefore also suppress at this one — adopting half of the rule is the
  bug above, not a partial fix:
  - a message whose `from` equals the listener's own id MUST NOT be printed, and MUST NOT
    count toward the unread total the drain reports;
  - it MUST still **be recorded in the listener's persisted seen cursor**. This half is the
    entire point: skipping without recording leaves the message permanently unread and merely
    changes the bug's shape. The rule is stated as an outcome, not a mechanism — a listener
    that rebuilds its seen set from the refetched authority satisfies it without a separate
    assignment, provided the rebuild is keyed on the recipient and does NOT itself exclude
    self-sent messages;
  - the **silent boot baseline** obeys both halves — nothing prints, the cursor still
    advances;
  - **fail-open, exactly as at the frame layer**: a blank or missing sender is NEVER an echo.
    Unknown attribution MUST cost a printed line, never a dropped message;
  - it is the SAME predicate (case-insensitive on the id, both sides trimmed) applied to a
    DIFFERENT field, because the two fields attribute different things: `trigger` attributes
    a FRAME, `from` attributes a MESSAGE — and a self-sent message can reach the drain along
    a frame somebody else triggered. The drain only ever sees messages already addressed to
    the listener (`to == self`), so in practice this fires on self→self messages, such as the
    handover baton an agent posts to itself;
  - the cursor half is written MUST where the frame layer is only SHOULD, deliberately: frame
    suppression is a pure token-burn optimisation, but a listener that skips a message without
    marking it loses that message, which is a correctness failure. The not-printed and
    not-counted halves are stated MUST because they come as one rule with the cursor half —
    a listener cannot advance the cursor past a message and still print it as unread;
  - the `member`-topic exemption above is frame-level ONLY. There is no message-level
    exemption: a chat message is printed content, not a lifecycle nudge;
  - *provenance* — this layer was implemented first (PR #24, in `drainChat`); the doc gap was
    escalated rather than settled by whoever noticed it, per the M1-freeze note closing §3.1
    below and `seeds/system_interaction.md` §1, "When sources conflict", and the owner adjudicated on 2026-07-29 that
    it be written into this spec. The adjudication came over Slack and reached this edit
    relayed, not first-hand, through task T-c98f — which is the record to follow back, as
    there is no reply card to cite.

## 3. Topic and op vocabulary

### 3.1 Topics — the closed set

The server MUST emit deltas on exactly these topics and no others (`reply_card`
joined the set in the M2 reply-card batch; `task` / `task_manual` joined in the
M3 task batch — the owner-tasked M3 scope [SPEC.md
M3 任務系統] covers the task surface wholesale, these are its necessary
delta topics; `insight` joined in T-3809, which split the role journal's judgement
block into its own document and therefore needed its own delta rather than
riding a topic that names a different document; `runtime_login` joined in T-309, the
machine runtime-login relay; `runtime_upgrade` joined with the machine runtime-upgrade
relay; `chat_group` joined with the owner's chat-list groups; `chat_suggested_reply` joined with
the owner's per-member chat suggested replies; `task_manual_suggested_reply` joined with the
owner's per-task-type suggested replies; `settings` joined so another open
browser or device follows a settings change, the display preferences above all; `shared_doc` joined
with shared documents; `reminder` joined with one-time reminders; everything else
is the M1 freeze):

| topic | trigger | op |
|---|---|---|
| `member` | any roster write, including outsource assignment / claim / release; a telemetry ingest that changes a member's derived warnings (`runtime_login_warnings`, `model_call_warnings`); an activity report that changes a member's derived `activity` (owner-only); a usage-limit reset timer firing at a reported `resets_at`; a member or machine coming online or going offline (owner-only); a wake that passes its time limit (owner-only) | patch / remove |
| `chat` | message append; the owner deleting a message (`DELETE /api/chat/{message_id}`); deleting or restoring files that messages carry (`POST /api/attachments/delete`, `POST /api/attachments/restore`) | patch |
| `chat_read` | read-watermark advance | patch |
| `chat_group` | group set replaced (`PUT /api/chat/groups`); a new outsource worker auto-joined to a group by its task type | patch |
| `chat_suggested_reply` | one member's list replaced (`PUT /api/chat/suggested-replies/{member_id}`) | patch |
| `settings` | a `PATCH /api/settings` that stored at least one field; a `PUT /api/owner/avatar`, or a `DELETE /api/owner/avatar` that removed one; a theme delete that also cleared `display_theme` or rewrote `display_theme_schedule` (`DELETE /api/themes/{theme_id}`). Creating, editing or deleting a theme without touching those two settings does NOT emit it — a theme list is re-read when the theme settings are opened | patch |
| `reply_card` | reply-card create / answer / answer revision / expire / the owner's snooze or unsnooze; deleting or restoring a file the card or its answer carries | patch |
| `task` | any durable task write (create / status / priority / plan / step / deps / executor assignment / terminate); a change to the workspace due-soon lead; deleting or restoring a file that a deliverable or one of its earlier versions holds | patch |
| `reminder` | reminder create / change / cancel; a reminder sent; a task close that cancelled its reminders; a change of who executes a task that has some, or of its title | patch |
| `task_manual` | manual create / edit / delete | patch |
| `task_manual_suggested_reply` | one task type's list replaced (`PUT /api/task-manual-suggested-replies/{type_key}`); a manual delete that removed that type's list | patch |
| `shared_doc` | shared-document create / replace / restore; the owner's permanent delete | patch / remove |
| `global_context` | user-context overlay write/reset | patch |
| `role_def` | role overlay write/reset/delete | patch |
| `insight` | insight overlay write (replace / patch / reset) / restore / cascade delete | patch |
| `context` | agent context-gauge ingest (`POST /api/agent/context`) | signal |
| `monitoring` | warden telemetry ingest (`POST /api/monitoring/telemetry`); a reported usage limit reaching its reset time | signal |
| `runtime_login` | runtime-login start / code / cancel, warden report (`POST /api/monitoring/runtime-login`), drop after terminal | signal |
| `runtime_upgrade` | runtime-upgrade start, warden report (`POST /api/monitoring/runtime-upgrade`), expiry, drop after terminal | signal |

⚠️ **Known code-internal inconsistency at freeze, resolved in favour of the wire**: the
frozen implementation's internal topic lists were incomplete (its declared topic constant
and docs listed fewer topics, and the publish seam never validated against them) —
the actual wire emitted all of the above except `reply_card` (added M2). This spec froze
the **observed wire** (7 topics at M1; 8 with the approved M2 addition; 11 with the M3
task batch; 12 with T-3809's `insight`). The
directed band topics `context-high`, `token-expiry`, and `warden-command` (§6, §6.1,
§7) are a separate envelope family, not entity-delta topics.
**"Resolved in favour of the wire" is the record of THIS one adjudication, made at the M1
freeze — not a standing rule that the wire (or the code) beats the docs whenever they
disagree.** A discrepancy found today goes to the owner instead of being decided in place;
see `seeds/system_interaction.md` §1, "When sources conflict".

- A delta build MUST never raise into the durable write it follows:
  fan-out failure must not fail the HTTP write that triggered it.

### 3.2 Ops — closed vocabulary

`op ∈ {patch, remove, signal}`:

- `patch` — the topic's data changed; refetch. Note: an overlay **reset** (tombstone back to
  seed) rides as `patch`, not `remove` — the doc still exists, it fell back to the seed.
- `remove` — the entity was deleted (`deleted: true`, `payload: null`).
- `signal` — a volatile in-memory store changed (`context`, `monitoring`, `runtime_login`,
  `runtime_upgrade`); no
  durable entity behind it, `payload` always `null`.

## 4. Per-recipient fan-out

Every delta is ADDRESSED. The publish seam MUST deliver a frame to a listener iff one of:

- the listener is an **owner/dashboard connection** (projects no member online, §5) — it
  receives **every** frame (the全局 cockpit view; this is the single-owner degenerate of the
  historical `frame.owner_id is None || == listener.owner_id` broadcast rule); OR
- the listener is an **agent connection** whose member id is in the frame's **audience** (the
  set of member ids the delta concerns).

A frame with an empty agent audience still fans to the owner connection(s); an agent's stream
receives **only** the frames addressed to it. Fan-out is buffer-backed per listener; delivery
order per connection MUST be publish order.

### 4.1 Audience per topic

The audience of each delta topic is fixed by the entity it concerns — computed from the
written entity's own fields (the one exception, `reply_card`'s task executor, is stated in its row), never a subscription and never a dependency walk (coordination
between agents is done by pulling — `list_tasks` / `get_task` / `get_chat` — and by the
server's own deps-fulfill, not by eavesdropping on another member's stream):

| topic | agent audience (owner always receives) |
|---|---|
| `member` | the subject member, including an outsource worker (its own delta drives the wind-down / recycle hooks) — **except** while the subject is wanted online and its `refocus_since` is earlier than the `iat` of the credential that opened the stream holding it online (§5.3): the frame is then owner-only, because that hand-off belongs to the generation the connected session replaces. The online/offline and wake time-out deltas of §5.2 are owner-only as well. |
| `chat` | the sender and the recipient |
| `chat_read` | — (no agent consumes it; owner cockpit only) |
| `chat_group` | — (owner cockpit only) |
| `chat_suggested_reply` | — (owner cockpit only) |
| `settings` | — (owner cockpit only) |
| `reply_card` | the initiator (`from`) and, while the card's task is open, that task's acting executor (`task_executor`) — the one audience read from another row: the card stores only the task id, and a stored executor would go stale on reassignment. The owner's snooze or unsnooze is owner cockpit only: it changes nothing an agent acts on. A snooze running out writes nothing and emits nothing; the cockpit refetches at `waiting_next_change_ts` |
| `task` | the executor ONLY (NOT the creator, NOT dependents); a reassign additionally fans one delta to the OLD executor — the row's executor just changed, so the person unassigned would otherwise be silently dropped from the audience |
| `reminder` | — (owner cockpit only) |
| `task_manual` | — (owner cockpit only) |
| `task_manual_suggested_reply` | — (owner cockpit only) |
| `shared_doc` | every agent connection (system broadcast): a shared document belongs to no one member |
| `global_context` / `role_def` / `insight` | — (owner cockpit only) |
| `context` / `monitoring` | — (owner cockpit only; `context` also drives the server-side §6 band) |
| `runtime_login` | — (owner cockpit only; refetch `GET /api/machines/{machine_id}/runtime-login/{login_id}`) |
| `runtime_upgrade` | — (owner cockpit only; the frame's id is the upgrade id; refetch `GET /api/machines/{machine_id}/runtime-upgrade/{upgrade_id}`) |

A blank id in an audience (an unassigned executor) is dropped — it narrows the
set, never widens it. An implementation MAY carry a
system-broadcast audience (reaches every agent); `shared_doc` is the only producer that
emits one.

Deleting or restoring a file (`POST /api/attachments/delete`, `POST /api/attachments/restore`) emits
one `chat` delta for every conversation (`files_changed_in`, §2.2), and one `reply_card` or `task`
delta, with that topic's usual payload, for every card and task that shows the file. These are owner cockpit only: members act on these topics, and a
deleted file gives them nothing to do. They see it when they read the message, card or task.

## 5. Presence = pure connection projection

Presence is **derived from live SSE connections only** — never stored, never reported
(docs/design/state-model.md 原則 1; the `member.online` and `current_machine_id` DB columns
were dropped).

- **Who projects online**: a connection authenticated with an **agent-scope** token projects
  its token `sub` online for the connection's lifetime. This applies uniformly to ordinary agents AND wardens (a warden
  connects with its own agent-scoped token — no infra exemption). An owner/dashboard
  connection projects **no** member online (a viewer is not an online member).
- `is_online(owner, member_id)` MUST be true iff ≥1 live listener carries that
  `(owner_id, member_id)`. First connect → true; last disconnect →
  false. This is the **single** source of online truth (reconcile, monitoring, and the FE
  roster all read it).
- **Observed position** (`machine_of`): the machine an agent runs on is projected live from
  its connection's token `machine_id` placement claim. No live
  connection, or a connection without the claim (warden tokens carry none) → unknown
  (`null`). Rebuilt on reconnect; MUST NOT be persisted.
- `agents_on_machine(owner, machine_id)` MUST return exactly the member ids of live agent
  listeners whose `machine_id` claim matches — the teardown guard's input. Warden and dashboard connections MUST be excluded.

### 5.1 Dual-SSE takeover (single listener per member; owner rc-39de4270b280)

- A member is single-session: at most one live listener per `(owner, member_id)` at any
  instant. Opening a second live listener for the same member MUST **take over**: the new
  connection is admitted and the old listener is replaced **atomically** (removed from the
  registry and instructed to terminate in the same critical section the new listener is
  inserted in). At no instant does the member hold zero or two registered listeners, so the
  §5 online projection never flickers across the handover and every published delta is
  delivered to exactly one of the two connections. The new connection MUST NOT wait for the
  displaced handler to finish.
- The displaced connection's stream MUST be terminated promptly by the server (no further
  frames are delivered to it; its close MUST NOT fire the §5.2 last-disconnect hooks while
  the new listener keeps the member online).
- **Anti-flap throttle**: to stop two live clients from flapping one member's slot, an
  implementation MUST clamp takeovers per member — at most a bounded burst within a sliding
  window (this implementation: 3 takeovers per 60 s). An over-budget connect attempt MUST be
  refused with HTTP **409** (`{"error":{"code":"conflict","message":"member 'm-…' already
  holds a live SSE connection (takeover throttled: …)"}}` — envelope per
  docs/design/api-error-envelope.md). The window MUST be shorter than the ocagent listener's
  refusal self-terminate grace (120 s), so a single legitimate client sliding out of the
  window always gets a successful takeover before it could self-terminate on an unbroken
  409 run.
- The 409 MUST surface as a proper HTTP status **before** stream headers are sent (the
  listener is opened synchronously in the endpoint).
- Owner/dashboard connections (no projected member) are exempt — any number may be open;
  they never take over one another and never enter the throttle accounting.
- Message wording and the burst/window sizes are not contract (beyond window < client
  grace); the takeover semantics, the throttle's 409 status and its pre-stream timing are.

### 5.2 Connect/disconnect edge hooks — exactly once per edge

Three side effects are bound to the presence edges. These are
**behavioural contract**, the most easily lost part of a rewrite:

- **First-connect (offline→online)**: the instant a member's FIRST listener opens, the
  server MUST clear that member's `waking_since` (set to 0.0) iff it is > 0. The wake is complete when the agent holds `/api/events` — no liveness
  report is involved. The roster write fans one `member` delta. MUST fire exactly once per
  online span (guarded on the first-listener fact); a member with no
  roster row or not waking is a no-op. Best-effort: a failure MUST NOT break the connection
  setup.
- **Last-disconnect (online→offline)**: the instant a member's LAST listener drops, the
  server MUST fold the part of the member's live telemetry `cost` this session has not
  banked yet (from the in-memory telemetry store, see spec/lifecycle.md §3 and inventory
  #5) into the durable `member.banked_cost`, recording in the same write how much of the
  session is now banked (`member.session_cost_banked`, spec/lifecycle.md §3). The live
  `cost` entry is **popped** before that write, so a re-fired edge cannot double-bank.
  Edge-safe: the hook fires only when the close actually removed a live listener AND no
  other listener keeps the member online; an idempotent/repeated close
  MUST NOT re-fire it. No telemetry entry → skip. Best-effort: never raises into teardown.
- **boot_ts stamp**: opening an agent connection MUST stamp `boot_ts = now` into that
  agent's context-gauge entry, merging (never clobbering) other gauge fields. This anchors the context-high stale-pct guard (§6).
- **Both edges**: presence is not stored, so no write announces the change. For every member that is not removed (staff, outsource members and machines), the server MUST publish one `member` delta to the owner cockpit only. The member itself does not receive it. When a roster write on the same edge has already sent a `member` delta, that delta serves and no second one is sent; its audience follows §4.1. A wake that passes its time limit sends one owner-only delta in the same way.

### 5.3 The live stream's credential

The server records, per listener, the `iat` of the credential that opened it (0 when the
credential carries none); with one listener per member (§5.1) that is the credential of
the session holding the member online. A START's credential is handed to no process when
the warden refuses the start (a session already holds the slot), so a stream presenting a
credential proves a session was launched on it.

Two decisions read it against the member's `refocus_since`, strictly earlier counting as
"stamped for an earlier generation":

- the `member` audience exception of §4.1 — the replacement is not woken by its
  predecessor's hand-off (the agent's recycle hook wakes on ANY self frame while the row
  carries `refocus_since > 0`, so withholding only `offboard_notice` would still wake it);
- the reconcile recycle arm (spec/lifecycle.md §4.5) leaves such a replacement running for
  `WakingTTLSecs` from that `iat` while it has not reported waking.

Neither clears the hand-off: it completes on the replacement's `report_waking` alone
(owner ruling rc-10cc6f9b2572 — a connected listener is not yet a session that can take
over, and the cockpit must keep showing the generation change as unfinished).

## 6. Context-high band (directed signal, agent connections only)

A directed reminder pushed down an **agent's own** connection when its reported context
percentage fills.
Owner/dashboard connections MUST never receive it.

- Frame shape — a bare `data:` event, **no `id:` line** (not part of the replayable delta
  stream):

```
data: {"topic":"context-high","data":{"topic":"context-high","to":"m-1a2b3c","level":"warn","pct":55,"reason":"context 55% — 65% is the handover ceiling, and this is the ONLY notice ..."}}
```

  The inner payload duplicates `topic` and carries `{topic, to, level, pct, reason}`.
  `reason` wording is not contract;
  the envelope shape, `to` (the target agent id) and `level` are.
- **Only `level:"warn"` is ever emitted on the wire.** The HANDOVER band (≥ handover_pct)
  MUST NOT emit an SSE signal — it is owned by the server-side producer auto-recycle
  (spec/lifecycle.md §4.5).
- **Exactly ONE notice per agent SESSION** (T-c382). Not one per connection: the
  dedup key MUST be the session anchor (`boot_ts`), which is restored across an
  SSE reconnect, so a mid-session flap MUST NOT re-notify. A genuinely new
  session (new `boot_ts`) is entitled to its own single notice.
- **The notice point is a SETTING the owner sets, as one half of a PAIR**
  (`ctx.notice_pct` / `ctx.handover_pct`; codex: `codex.notice_round` /
  `codex.compaction_threshold`). The first is where the soft notice fires, the
  second is both the final call and the handover itself, and the pair is refused
  unless the first is strictly below the second (T-a9d6).
  🔴 This SUPERSEDES the rule that stood here before — "the notice point is
  DERIVED from the handover threshold; there MUST NOT be a second,
  independently-set warn threshold". That rule was written against
  `ctx.warn_pct`, a threshold with no UI that drifted from the only number the
  owner could see (T-c382). What replaced it is not that: both numbers are set
  by the owner, in the same place, and neither can silently drift from the
  other. `ctx.warn_pct` and `ctx.remind_step_pct` stay retired and unread.
- Decision inputs and guards (all MUST hold for an emit):
  - the gauge pct is **actionable**: `context_pct_ts` present and strictly >
    the connection's `boot_ts` (stale-pct guard) — a predecessor
    session's leftover pct MUST NOT trigger;
  - `handover_pct` (default 50, DB setting `ctx.handover_pct`, owner-settable
    40–90); ≤ 0 disables the band, and with it the notice (kill-switch);
  - **claude**: notify at `handover_pct - 10`. A lead landing at or below 0%
    MUST produce no notice.
  - **codex**: a codex session hands over on compaction count, not percent, so
    the percentage rule MUST NOT be applied to it. Notify during the round
    BEFORE its ceiling (`compaction_count == codex.compaction_threshold - 1`)
    once that round is ≥ 60% through its context.
- The notice MUST state the agent's own ceiling (it cannot read its own context
  percentage) and MUST tell it to close out while it still has room. Its wording
  is not contract; carrying the ceiling and the close-out instruction is.
- Notice state is **in-memory**, keyed by agent id and session anchor
  (inventory #4); it MUST NOT be persisted. A server restart therefore permits
  one repeat, which is the accepted failure direction.
- Fail-safe: a missing/non-numeric/stale pct, a missing session anchor, or any
  internal error MUST emit nothing and MUST NOT disturb the delta stream.

### 6.1 Token-expiry reminder (directed signal, restartable agent connections only)

When the verified JWT on an assistant or outsource agent's live SSE connection has
**30 minutes or less** remaining, the server MUST direct that connection to checkpoint
its current turn and call `restart_self`. This is deliberately an advance warning, not
a token refresh route: the standard restart lifecycle mints the replacement credential.
Warden connections are excluded because their credential lifecycle is machine governance,
not `restart_self`.

- Frame shape — a bare `data:` event with no `id:` line:

```
data: {"topic":"token-expiry","data":{"topic":"token-expiry","to":"m-1a2b3c","expires_in":1800,"reason":"agent token expires in 1800s; checkpoint this turn, then call restart_self to receive a fresh token"}}
```

  The inner payload is exactly `{topic, to, expires_in, reason}`. `expires_in` is the
  remaining whole seconds and `reason` wording is not contract; the envelope shape,
  target, and `expires_in` are.
- This is a **pending condition, not a one-shot notification**. The server MUST repeat
  the frame at most once every 30 seconds while the same expiring session remains live.
  It settles only when that session is replaced (normally by `restart_self`) or expires;
  a reconnect before restart receives a fresh pending reminder.
- The server MUST NOT send the reminder before `restart_self` can work: a session whose
  authoritative `boot_ts` is still inside the 10-minute minimum-liveness guard stays
  quiet. It MUST also stay quiet once the member is already in a refocus/handover.
- Fail-safe: absent/malformed expiry claims, an already-expired token, an unknown member,
  or a member lookup error MUST emit nothing and MUST NOT disturb the delta stream.

## 7. Warden-command band (directed commands, warden connections only)

The NAT transport: the server cannot dial into a warden, so server→warden commands ride the
warden's outbound SSE.

- **Eligibility**: a connection drains command frames iff it authenticated with an
  agent-scope token whose `sub` resolves to a member of `kind == "warden"`. The addressing key is that warden **member id** (the verified token
  `sub`) — never a client-supplied host. Any other connection MUST never touch the queue.
- Frame shape — bare `data:` event, no `id:` line:

```
data: {"topic":"warden-command","data":{"rpc":"start","args":{"member_id":"m-1a2b3c","persona_context":"…","member_token":"<jwt>","role":"assistant","runtime":"claude","model":"","effort":"","session_name":""}}}
```

- `rpc` vocabulary and `args` shapes:
  - `start`: `{member_id, persona_context, member_token, role, runtime, model, effort, session_name}`.
    `task_type` was carried here until T-2 as a parity-only field; the server no
    longer sends it.
    `runtime` is the closed vocabulary `claude | codex`; absent/blank means `claude` for
    compatibility with older servers. Blank `effort`/`model`/`session_name` mean the
    selected runtime's defaults; `session_name` is always `""` today — the warden derives
    `member-<id>`.
    - Claude execution removes a `.mcp.json` left in the workdir by an older warden (Claude Code
      would hold that file name behind a project-server approval dialog), then writes the
      private `persona.md` + `officraft-mcp.json` + `settings.json` and a `system-prompt.md` (a short header plus the whole persona), passed with
      `--append-system-prompt-file`; a claude that does not take that flag gets an
      inline pointer to `persona.md` instead.
    - Codex execution writes the same private `persona.md`, starts a warden-managed
      `codex app-server` sidecar, and gives App Server the whole persona (behind a
      short header) as its developer instructions. App Server is the correctness path; an attached Codex TUI is
      optional and may disconnect/reconnect without ending the agent.
    - Server lifecycle events are wake signals, never raw prompt interpolation. While the
      Codex thread is idle, a durable pending wake starts a turn. During an active turn,
      urgent lifecycle events may steer that turn; routine events are durably coalesced
      and start the next idle turn. The listener must retain pending work across App
      Server/TUI reconnects.
    - Codex `item/tool/requestUserInput` never waits on the optional TUI. The sidecar
      does NOT open the card itself (T-18): it holds no task_id or step_id, and
      `create_reply_card` requires an explicit `linked_task`, so it immediately resolves
      the App Server request with text telling Codex to open its own card through the
      tool — carrying the no-secret warning for an `isSecret` question — and yields the
      turn. Codex opens the SAME durable OffiCraft reply card used by Claude, one
      question per card, naming the step the question is about. The existing directed `reply_card` delta on owner
      answer/expiry wakes the next idle turn; Codex then reads the authoritative card(s)
      through MCP. A durable
      `(thread_id, turn_id, item_id) -> reply_card_ids[]` mapping makes reconnect/replay
      idempotent. Secret-input requests become action cards and MUST NOT solicit the
      secret value in card text or answers.
  - `stop`: `{member_id}` — the single ROBUST stop; the warden self-escalates the kill.
    The server addresses it to ONE warden whenever anything names the machine the
    session is on; when nothing does, it MAY fan the same frame out to every online
    warden instead. Since T-253 that applies to **both** populations — a staff
    member's stop is broadcast on the same terms an outsource worker's always could
    be (see the outsource bullet below), and the two now resolve their target
    through one ordered chain. The fan-out is safe for the reason redundant delivery
    is safe at all: the frame names the SUBJECT's own derived session, so a warden
    that never hosted it has nothing matching to kill and answers a clean no-op.
    Nothing else can be killed by a stop aimed this way.
  - `uninstall`: `{member_id}` — the warden removes itself from its box.
  - `update` (T-5f01 — the owner's one-click machine upgrade, pushed by
    `POST /api/machines/{member_id}/upgrade`): `{member_id}` — the warden kicks its OWN
    self-update reconcile NOW (the T-c93d event-driven seam: download + verify-before-swap
    + atomic swap + exec-in-place) instead of waiting out its poll backstop. Fire-and-forget
    and idempotent by the content-hash swap oracle: no receipt rides back — the swap
    announces itself through the telemetry `self_update` field and convergence shows as the
    next heartbeat's `binaries` fingerprints flipping the machine row's `bin_status` to
    `current`; a warden that did not take the programs reports `self_update.refused` instead. `member_id` is informational addressing only (the frame already rides the
    warden's own connection). A warden build that predates this verb MUST treat it as any
    unknown rpc: log + skip, reader loop unharmed — which is what makes shipping the verb
    fleet-wide non-breaking.
  - `renew` (T-80 — the station has observed this machine still presenting a credential
    signed by a key that is no longer the signing key): `{member_id}` — the warden runs
    its OWN credential renewal NOW (`POST /api/machines/renew-credential` → subject check
    → present the candidate at a read-only endpoint → atomic 0600 write → exec-in-place)
    instead of waiting for the credential to age into its own renewal window — a wait that
    answers nothing here, since a credential signed by a retired key is worthless at
    whatever age it happens to be (and one minted before §1.6 has no expiry at all).
    🔴 **THE FRAME CARRIES NO CREDENTIAL AND MUST NEVER BE GIVEN ONE.** The server says
    GO and nothing else; the machine asks for its own credential over its own
    authenticated connection. A frame able to carry a credential would be a channel that
    rewrites any host's identity on the server's say-so, and the whole point of this verb
    is that no such channel exists (owner ruling, option A). `member_id` is informational
    addressing only, as with `update`.
    No receipt rides back, and that is not fire-and-forget carelessness but the stronger
    evidence: what settles whether a machine converged is the KEY ID THE SERVER OBSERVES
    on that machine's next authenticated request, which a warden that answered politely
    and did nothing cannot forge. A warden build that predates this verb MUST treat it as
    any unknown rpc: log + skip, reader loop unharmed.
  - `login_start` / `login_code` / `login_cancel` (T-309 — the runtime-login relay behind
    `POST /api/machines/{machine_id}/runtime-login[/{login_id}/code|/cancel]`):
    `login_start` `{member_id, login_id, runtime}` makes the warden run the runtime's CLI
    login (`runtime` is `claude` or `codex`) and report its progress through
    `POST /api/monitoring/runtime-login`; `login_code` `{member_id, login_id, code}` hands the
    owner-pasted code to that waiting login process (`claude` only — a `codex` device-code
    login completes on the machine by itself, so the server never sends `login_code` for it);
    `login_cancel` `{member_id, login_id}` kills it. A package-1 warden (`claude` only) answers a
    `codex` `login_start` with a `failed` report naming the runtime it cannot log in. `member_id` is informational addressing only, as with `update`. All three are
    at-most-once and never durably mirrored: a lost `login_start` leaves the login `starting`
    until the UI gives up (30s), and the owner starts over. A warden build that predates these
    verbs MUST treat them as any unknown rpc: log + skip, reader loop unharmed — which is
    exactly the `starting`-forever case the UI timeout covers.
  - `runtime_upgrade` (the Claude Code and Codex upgrade and install relay behind
    `POST /api/machines/{machine_id}/runtime-upgrade`; not the warden's own `update` /
    `upgrade`): `{member_id, upgrade_id, runtime}` makes the warden read the
    runtime's `--version` and look up the latest published version. When the installed version
    is already the latest, the warden runs nothing and reports `succeeded` without a `running`
    first. Otherwise, or when it cannot tell, it runs the runtime's own update command
    (`claude update` or `codex update`) with the binary and environment it launches members
    with, reads `--version` again, and reports through
    `POST /api/monitoring/runtime-upgrade` (`running`, then `succeeded` or `failed`).
    `runtime` is `claude` or `codex`; a warden that
    supports only `claude` answers a `codex` one with `failed`. When the machine does not have
    the runtime, the warden runs its official installer instead and reports no `from_version`;
    a warden that cannot install answers with `failed`. Members already running keep
    their process. `member_id` is informational addressing only, as with `update`. At-most-once
    and never durably mirrored: a lost frame leaves the upgrade `starting` until the UI gives
    up (30s) and the server later expires it; the owner starts over. A warden build that
    predates this verb MUST treat it as any unknown rpc: log + skip, reader loop unharmed.
  - **Outsource workers ride the SAME `start`/`stop` verbs** (A案 P5b naming
    convergence — the former `worker_start`/`worker_stop` verbs are RETIRED):
    a worker spawn is a plain `start` with `member_id == <ow-id>`,
    `role == "outsource-worker"`, and a server-minted token (JWT `sub == ow-id`,
    agent-class floor) — the warden derives session `member-<ow-id>` under the
    agents/ workdir root, indistinguishable from a member spawn by mechanism. A
    worker kill/reclaim is a plain `stop` `{member_id: <ow-id>}` (MAY be
    re-pushed / broadcast to several wardens — stopping an absent session is a
    clean no-op, so redundant delivery is harmless by design).
  - **P5b transition guard (legacy `worker-<ow-id>` residuals)**: sessions
    spawned by a pre-P5b build live under the retired `worker-*` namespace. A
    `stop` whose `member_id` carries the `ow-` prefix ALSO reaps the exact
    derived `worker-<ow-id>` session (never a pattern), and the warden keeps
    accepting the legacy `worker_stop` `{worker_id}` verb as an alias for one
    transition window (an old server reclaiming through a new warden). The
    retired `worker_start` is refused as unknown-rpc (logged + skipped, reader
    loop unharmed).
- **Confidentiality**: `member_token` / `worker_token` and `login_code`'s `code` are secrets
  riding inside `args`. A command frame MUST be written only onto the addressed warden's
  connection — never the owner-scope entity fan-out. The server keeps no copy of `code` beyond
  the queued frame itself.
- **Queue semantics**:
  - per-warden FIFO; drain MUST pop all pending frames in FIFO order;
  - delivery is **at-most-once** onto the downstream (fire-and-forget) **for every verb except
    `update`**. A frame drained into a dying connection is lost by design — recovery is NOT
    redelivery but re-decision from presence on the next reconcile tick (the zero-field
    declarative guarantee; spec/lifecycle.md §4.6). `update` is the single exception, because
    it is the single verb with no re-decision to recover it: see the `update` bullet below,
    which is normative and overrides this sentence for that verb alone;
  - **the loss MUST NOT be silent** (T-66a2): a drain pops the whole FIFO, so frames the
    stream loop could not write are in nobody's hands but the server's. Each such frame MUST
    be accounted for — one server log line naming warden + verb + addressed member (never
    the frame body: `args` carries the token) — so an outside observer can tell "the order
    was lost" from "no order was ever sent". Those two used to be indistinguishable, which
    is the whole reason a delivery failure had no owner-visible explanation;
  - **`update` is the one verb that IS re-enqueued** when it fails to reach the socket. Every
    other verb has a compensating re-decision (reconcile re-derives START/STOP/UNINSTALL from
    observed presence within one cadence); nothing anywhere re-derives "the owner asked this
    machine to upgrade", and the upgrade endpoint deliberately re-execs the server, so this
    verb is the most likely to be in flight when the stream dies. The retry is safe because
    the warden's self-update is idempotent (content-hash swap oracle); the requeue de-dups on
    frame identity, so a flapping warden accumulates ONE pending update, not one per flap;
  - the queue lives in memory, with a **durable mirror for `update` alone** (T-66a2 L3;
    `warden_command_queue`). A restart still drops every other pending frame, which is
    harmless **precisely because the reconcile producer re-derives them** — START / STOP /
    UNINSTALL are re-folded and re-enqueued from observed presence within one cadence, so a
    restart costs at most one tick, and replaying a pre-restart STOP after the world moved on
    would be worse than losing it. `update` has no such re-decision, and
    `POST /api/update/upgrade` deliberately re-execs the server, which makes "restart between
    enqueue and drain" a designed-in event rather than a hypothetical; the in-process requeue
    above does not cover it (it survives a dead connection, not a dead process). So an
    `update` is written to the store on enqueue, restored into the FIFO when the server is
    reassembled, and forgotten when it is WRITTEN to the warden's socket. START is
    additionally excluded because its `args` carry a live `member_token`: a secret that must
    not be written at rest and would be expired by any replay;
  - **what persistence does NOT provide**: there is still no ack in this band, so "written to
    the socket" is the strongest event the server can observe and is what clears the durable
    row. A restored frame therefore means "nobody has managed to write this yet", never "this
    has not been carried out". A crash between the write and the clear replays the command on
    the next boot — safe only because the `update` kick is idempotent (content-hash swap
    oracle), which is itself part of why this verb is the only one stored;
  - **bounds**: the durable queue's natural key is (warden, verb, target), so a machine holds
    at most ONE pending `update` however often it flaps — the queue is bounded by the roster,
    not by traffic. Rows also EXPIRE (24h, swept at assembly): a day-old upgrade click names a
    build that has been superseded and the warden's own 15-minute self-update poll has had
    ~96 chances to converge, so replaying it would be archaeology. A re-enqueue does not
    refresh the expiry anchor, so a repeatedly-requeued command still ages out;
  - a durable write that FAILS never fails the dispatch (the in-memory FIFO has already
    accepted the frame and will deliver it if the process survives), but it MUST be named on
    the same stderr channel as the undelivered accounting — the loss of restart insurance is
    exactly the kind of silently-missing guarantee this band's history is made of;
  - **the store must never be reached while holding the hub's lock.** That lock also guards
    the listener registry, so a contended durable write would stall every `Publish` (the exit
    of every durable-write handler) and every `Connect` — measured at 4.9s server-wide before
    this rule was applied. Durable writes are planned inside the critical section and executed
    outside it; the dispatching caller alone waits for its own write;
  - **restore does not re-check reachability.** The dispatch path refuses to enqueue for an
    offline warden, but a frame restored at boot skips that gate: it was accepted by a live
    dispatch before the restart, and no warden has reconnected yet for the question to be
    answerable. A command for a machine removed from the roster while the server was down is
    therefore still rehydrated. It is inert (nobody drains it) and the TTL sweep clears it
    within a day, but no roster removal prunes it today;
  - **restoring is a side effect of server assembly**, so two servers assembled over one live
    store both restore the same rows into their own queues. Production assembles exactly once;
    this is a constraint on future code, not a live defect;
  - the restored FIFO MUST preserve enqueue order — the drain's FIFO requirement above applies
    to a queue rebuilt after a crash exactly as it does to one built by live dispatches;
  - the in-memory queue is unbounded by default; a configured positive cap makes enqueue fail
    (→ dispatch reports not-accepted → retry next tick) rather than grow a wedged backlog.
- Band evaluation happens on quiet ticks only (buffered entity deltas drain first); relative priority among bands is an implementation detail.

## 8. Task-close nudge — RETIRED AS AN SSE BAND (T-91)

🔴 **There is no `task-close` frame on the wire any more.** The nudge still exists; it is
a **durable chat row** written to the task's executor by `closeTask`, not a directed SSE
signal. This section is kept — rather than deleted — because the reason it moved is the
reason nobody should put it back.

**What it was.** A directed reminder pushed down the task executor's own connection when
its task landed in a terminal status: walk the close-out (clean the task's scratch, then
report it). Best-effort at-most-once, no queue, no replay. ⚠️ T-182 later moved the
close-out itself EARLIER — it now happens in `ready_for_done`, BEFORE the task is closed —
and removed the separate report tool; the notice below is still sent by `closeTask`, but it
now arrives after the close-out rather than asking for one.

**Why it moved.** "Best-effort at-most-once onto a live connection" means an executor that
was not connected at the instant its task closed was never told — and an executor whose
task somebody ELSE terminated is very often exactly that. It was the only lifecycle notice
in the system with no durable copy, so the one thing an agent could silently miss was the
news that every write it makes from now on will 409.

**What it is now.**
- A server-authored chat row (`sender` = the system sender) addressed to the executor,
  carrying the task linkage in `meta` (`task_id` / `task_title` / `task_type`) plus
  `closed_by` — the verified trigger of the write that closed the task. It reaches the
  recipient through the ordinary chat surfaces, including the wake snapshot, so the
  delivery guarantee is **"readable at the recipient's next wake"**, not "delivered if
  connected".
- Its text is still **rendered from the 〈任務收尾〉 boot document**, not composed in Go
  (T-7870), and a document that cannot be rendered still sends **nothing** rather than a
  substitute.
- Emission rules, both of which MUST hold:
  - the task just entered a **terminal** status — `done`, `terminated` AND `duplicated`
    all nudge;
  - the task **has an executor** — an unassigned task has nobody to address.

  ⚠️ The old rules also required a non-blank `type_key` and excluded `duplicated`. Both
  were removed by owner ruling in T-91: they asked whether the task had anything worth
  folding into a manual, when what the recipient actually needs to know is that its ticket
  is closed. They silenced the two shapes where the close is most likely to have been
  somebody else's decision.
- Fail-safe unchanged: the notice MUST NOT fail the terminal-status write it follows.

## 9. What is deliberately NOT in this contract

- The internal buffer/queue/poll mechanics and the 0.25 s poll cadence
  — implementation-free (any concurrency model is fine) provided §1–§8 hold.
- Topic-list validation as a mechanism — an implementation MAY enforce the closed set at
  the publish seam (recommended), so long as every topic of §3.1 passes.
- Frame ordering **across** connections, and timing between a durable commit and its frame's
  arrival (only per-connection publish order is contract, §4).

## Appendix A — in-memory state covered by this document

From the migration inventory (§0.5), items assigned to spec/sse.md:

| # | item | section |
|---|---|---|
| 1 | presence projection (`is_online`/`online_members`) | §5 |
| 2 | observed position (`machine_of`, token machine claim) | §5 (claim shape: lifecycle §1) |
| — | live stream's credential `iat` | §5.3 |
| 4 | context-high per-connection band state | §6 |
| 6 | warden-command FIFO (in-memory except the durable `update` mirror — §7) | §7 |
| 8 | seq/epoch counter, restart rollback | §2.1 |

(#3 context gauge and #5 telemetry/bank edge live in spec/lifecycle.md; the disconnect-bank
edge itself is §5.2 here because it is a connection-lifecycle fact.)

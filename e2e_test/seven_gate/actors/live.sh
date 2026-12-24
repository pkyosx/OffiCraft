#!/usr/bin/env bash
# e2e_test/seven_gate/actors/live.sh — THE REAL AGENT END.
#
# 🔴 THIS ONE COSTS MONEY. It onboards a machine, runs a REAL `ocwarden run`, and
# the warden spawns a REAL claude process. That is the whole point — the stub
# proves the gate can READ the seven facts, and only this file can answer the
# question the gate exists for: does an agent that has read ONLY the boot
# context DECIDE to do the seven things? So it is DEFAULT-OFF twice over:
# run.sh's default actor is the stub, and this file refuses to do anything at
# all unless OC_SG_LIVE_AGENT is exactly "1" (strict, as e2e_test/AGENTS.md
# requires of every spend switch — `true`/`yes`/`1 ` all fall to "did not run,
# did not spend").
#
#   OC_SG_LIVE_AGENT=1 OC_SG_ACTOR=actors/live.sh bash e2e_test/seven_gate/run.sh
#
# Every call it makes writes its status and body to http.log, so debugging a
# live run is reading, not guessing.
#
# ── WHAT THIS FILE MAY AND MAY NOT DO ───────────────────────────────────────
#
# MAY: everything the OWNER does — hand the agent a job, put a machine under it,
# answer it, ask it the two friction questions. That is the counterparty, and a
# real agent cannot walk a task path with nobody on the other end.
#
# MAY NOT: anything the AGENT is supposed to decide. It does not open the
# ticket, does not file the plan, does not report a step, does not open the
# card, does not answer the colleague, does not close the task. If the
# agent does not do those, the run is red, and a red run here is the ANSWER,
# not a bug in this file.
# It also does not write the friction answers — see 〈friction〉 below.
#
# THE COLLEAGUE (⑦) NEEDS NOTHING FROM THIS FILE. run.sh seats a second member
# and has it speak first, BEFORE boot, so the colleague's message is simply part
# of the scene the agent wakes into — exactly like the owner's. Whether the
# agent answers a peer instead of only ever talking upward is the thing being
# measured, so nothing here nudges it. The one exception is at exit: if the
# agent started the colleague, live_peer_reclaim stops it before the warden goes.
#
# ── WHY THE JUDGE STILL CANNOT BE FOOLED ────────────────────────────────────
# This actor holds OC_SG_OWNER_TOKEN. It cannot forge one judged fact with it:
# ① is a self-report keyed to the CALLER's token (owner reporting waking stamps
# the OWNER), ② and ⑥ are matched on from == the agent, ③ on
# creator_id == the agent, and ④⑤⑦ hang off THAT task. The verdict is
# judge.py's, from the journal, exactly as for the stub.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SG="$HERE/.."
. "$SG/lib/http.sh"
. "$SG/lib/friction.sh"
. "$SG/lib/window.sh"
. "$SG/lib/ownedkill.sh"
. "$SG/lib/scrub.sh"
. "$SG/lib/warden.sh"
. "$SG/lib/peerwake.sh"
. "$SG/lib/connectors.sh"

say() { printf '[actor:live] %s\n' "$*"; }
die() { printf '[actor:live] FATAL: %s\n' "$*" >&2; exit 2; }

# ── the spend switch — FIRST, before anything else is even read. A bare
#    invocation must refuse cleanly, not die on a missing variable. ───────────
if [[ "${OC_SG_LIVE_AGENT:-}" != "1" ]]; then
  die "OC_SG_LIVE_AGENT is not exactly \"1\" (got '${OC_SG_LIVE_AGENT:-<unset>}').
This actor spawns a REAL claude and spends REAL API quota, so it does nothing
without a deliberate, exact opt-in. Nothing has been started and nothing has
been spent. Re-run with:
  OC_SG_LIVE_AGENT=1 OC_SG_ACTOR=actors/live.sh bash e2e_test/seven_gate/run.sh"
fi

BASE="${OC_SG_BASE:?}"
AGENT="${OC_SG_AGENT:?}"
OWNER_TOK="${OC_SG_OWNER_TOKEN:?live.sh needs the owner side; run.sh passes it}"
RUN_DIR="${OC_SG_RUN_DIR:?}"

export SG_BASE="$BASE" SG_TOKEN="$OWNER_TOK" SG_HTTP_TAG="actor:live/owner" \
       SG_HTTP_LOG="$RUN_DIR/http.log"

# ── preconditions, all of them refusals BEFORE anything is created ──────────
# Headless: this script must never reach a prompt. Everything it needs is
# resolved here and a missing piece is a loud refusal, never a wait.
# The runtime this run is pinned to (run.sh read it back off the member row, so
# it is the server's stored value, not a wish). Only the SELECTED runtime's
# binary is required: demanding claude on a codex run would refuse a run that
# has no use for claude — and the refusal would look like a codex problem.
RUNTIME="${OC_SG_RUNTIME:-claude}"
CLAUDE_BIN="${OC_CLAUDE_BIN:-$(command -v claude 2>/dev/null)}"
CODEX_BIN="${OC_CODEX_BIN:-$(command -v codex 2>/dev/null)}"
case "$RUNTIME" in
  claude)
    [[ -n "$CLAUDE_BIN" && -x "$CLAUDE_BIN" ]] \
      || die "runtime=claude but no claude binary (set OC_CLAUDE_BIN, or put claude on PATH) — the warden would spawn nothing." ;;
  codex)
    [[ -n "$CODEX_BIN" && -x "$CODEX_BIN" ]] \
      || die "runtime=codex but no codex binary (set OC_CODEX_BIN, or put codex on PATH) — the warden would spawn nothing."
    # The warden's own codex preflight (cli/ocwarden/spawn.go) refuses the spawn
    # when `codex login status` fails, and that refusal surfaces late, as a wake
    # timeout that reads like the agent's fault. Ask the same question here,
    # before anything is created, so a logged-out codex is a loud refusal.
    "$CODEX_BIN" login status >/dev/null 2>&1 \
      || die "runtime=codex but \`codex login status\` fails on this host — the warden's spawn preflight would refuse, and it would surface as a wake timeout that looks like the agent's fault. Log codex in first." ;;
  *)
    die "unsupported runtime '$RUNTIME' — the server's own vocabulary is claude|codex (api_helpers.go ValidRuntime)." ;;
esac
say "runtime=$RUNTIME  claude=${CLAUDE_BIN:-<none>}  codex=${CODEX_BIN:-<none>}"

# ── THIS RUN GETS ITS OWN TMUX SOCKET ───────────────────────────────────────
# The warden's instance namespace (shared/namespace.go) keys BOTH the tmux
# socket (shared/tmux.go TmuxSocketFor → "officraft-<ns>") and the data root
# (OfficraftRootFor → ~/.officraft-<ns>). Handing it a per-run namespace means a
# kill issued here CANNOT REACH the live fleet's `officraft` socket — where
# serving members' sessions live — because it is a different socket. That is the
# difference between "we only kill exact names" (a discipline, one typo from an
# irreversible mistake) and "it physically cannot touch them".
# Shape is locked by the warden: [a-z0-9-]{1,16} (shared.ValidNamespace). Note the
# minimum of ONE character is the part that matters here: TmuxSocketFor("")
# returns the bare `officraft` — the EMPTY namespace IS the fleet. A malformed
# non-empty one is a different failure: realMain validates it before any
# derivation and exits 1 with `[ocwarden] FATAL: OC_NAMESPACE must match …`, so
# the warden never starts and this actor would sit out its whole spawn wait
# waiting for a session nothing was ever going to create. Refuse here instead,
# where the message can say which of the two it is.
OC_SG_NAMESPACE="${OC_SG_NAMESPACE:-sg-$(od -An -tx1 -N4 /dev/urandom | tr -d ' \n')}"
[[ "$OC_SG_NAMESPACE" =~ ^[a-z0-9-]{1,16}$ ]] \
  || die "OC_SG_NAMESPACE='$OC_SG_NAMESPACE' does not match the warden's [a-z0-9-]{1,16}: an EMPTY namespace resolves to the FLEET socket '$SG_FLEET_SOCKET', and any other malformed value makes ocwarden exit 1 at startup so nothing ever spawns."
TMUX_SOCKET="officraft-$OC_SG_NAMESPACE"
sg_own_socket_assert "$TMUX_SOCKET" || exit 2
SESSION="member-$(printf '%s' "$AGENT" | tr '[:upper:]' '[:lower:]')"

# ── the owner's external connectors stay out of the member (lib/connectors.sh
#    says how and why each runtime needs a different lever). Proven here, before
#    anything is created. ────────────────────────────────────────────────────
sg_connectors_setup "$RUN_DIR" "$CLAUDE_BIN" "$CODEX_BIN" \
  || die "could not build the connector switch-off under $RUN_DIR — the member would be handed the owner's Gmail / Google Drive / Slack connectors."
if [[ -n "$SG_AGENT_CLAUDE_BIN" ]]; then
  CLAUDE_WRAP_SAYS="$(sg_connectors_claude_check "$SG_AGENT_CLAUDE_BIN")" \
    || die "the claude wrapper $SG_AGENT_CLAUDE_BIN does not switch the member launch off ($CLAUDE_WRAP_SAYS): the member would keep the owner's MCP servers, the built-in Artifact tool, which publishes to claude.ai, or the owner's personal CLAUDE.md, language, plugins and skills. Nothing has been created or spent."
fi
case "$(uname -s)" in Darwin) ENV_SHELL=/bin/zsh ;; *) ENV_SHELL="${SHELL:-/bin/bash}" ;; esac
ENV_SHELL="${OC_AGENT_ENV_SHELL:-$ENV_SHELL}"
SHELL_SAYS="$(sg_connectors_shell_check "$ENV_SHELL" "$SG_AGENT_CODEX_HOME")" \
  || die "the connector switch-off does not survive the owner's interactive shell ($ENV_SHELL: $SHELL_SAYS). The warden sources that shell's environment into every member."
if [[ "$RUNTIME" == codex ]]; then
  CODEX_HOME="$SG_AGENT_CODEX_HOME" "$CODEX_BIN" login status >/dev/null 2>&1 \
    || die "codex is not logged in under this run's CODEX_HOME ($SG_AGENT_CODEX_HOME, whose auth.json is a symlink to the owner's) — the warden's spawn preflight would refuse."
  # The member's thread runs in its warden workdir (cli/ocwarden/spawn.go
  # defaultAgentHome + agentWorkdir), whose cwd-scoped skill roots are listed too.
  # The control is the same listing under the owner's own config, so a clean
  # result below is a switch that worked, not a listing that sees nothing.
  MEMBER_WORKDIR="${OC_AGENT_HOME:-$HOME/.officraft-$OC_SG_NAMESPACE/agents}/$(printf '%s' "$AGENT" | tr '[:upper:]' '[:lower:]')"
  say "codex tools under the owner's config (control): $(python3 "$SG/lib/codexapps.py" "$CODEX_BIN" "$RUN_DIR" "$MEMBER_WORKDIR")"
  CODEX_APPS="$(CODEX_HOME="$SG_AGENT_CODEX_HOME" python3 "$SG/lib/codexapps.py" "$CODEX_BIN" "$RUN_DIR" "$MEMBER_WORKDIR")" \
    || die "codex under this run's CODEX_HOME is not clean ($CODEX_APPS): the member would be handed external tools or skills. Nothing has been created or spent."
  say "codex tools under the member's config: $CODEX_APPS"
fi
say "connectors off: claude=${SG_AGENT_CLAUDE_BIN:-<none>} (adds --disallowedTools Artifact --setting-sources '' --strict-mcp-config) + ENABLE_CLAUDEAI_MCP_SERVERS=false; CODEX_HOME=${SG_AGENT_CODEX_HOME:-<none>} (apps, plugins and skills off)"
command -v tmux >/dev/null 2>&1 || die "tmux is not on PATH — the warden spawns agents into tmux sessions."

REPO_ROOT="$(cd "$SG/../.." && pwd)"
OCWARDEN="${OC_SG_OCWARDEN:-$RUN_DIR/ocwarden}"
if [[ ! -x "$OCWARDEN" ]]; then
  GO_BIN="${OC_E2E_GO:-$(command -v go 2>/dev/null)}"
  [[ -n "$GO_BIN" ]] || die "no ocwarden at $OCWARDEN and no go on PATH to build one."
  say "building ocwarden → $OCWARDEN"
  (cd "$REPO_ROOT/cli/ocwarden" && "$GO_BIN" build -o "$OCWARDEN" .) \
    || die "ocwarden build failed."
fi

# The ledgers: the only authority for what this run is allowed to kill. Written
# at creation time, read at cleanup. Empty/absent ⇒ kill nothing.
OWNED_SESSIONS="$RUN_DIR/owned-sessions"
OWNED_PIDS="$RUN_DIR/owned-pids"
: > "$OWNED_SESSIONS"; : > "$OWNED_PIDS"
say "isolation: namespace=$OC_SG_NAMESPACE socket=$TMUX_SOCKET (the fleet's '$SG_FLEET_SOCKET' is unreachable from here)"

# ── teardown: EXACT names, EXACT pids, nothing pattern-matched ──────────────
# root AGENTS.md ("Process safety") bans killing by program NAME (`pkill -f` and friends),
# because the live fleet runs the same binaries with the same argv — name is not
# identity. Cleanup here kills ONLY what the ledgers say THIS run created, on
# this run's OWN socket: no pattern, no glob, no "list the sessions and pick the
# ones that look like ours". See lib/ownedkill.sh for why a missing ledger kills
# nothing at all. run.sh's own trap takes the server down.
WARDEN_PID=""
# 🔴 THE COLLEAGUE BEFORE THE WARDEN: if the agent started it, it runs under
# this warden and no ledger names its session. force-stop only asks the warden
# to end that session, so it has to happen while the warden is still up. A
# colleague that does not go down is a peer.fault (run.sh 6b refuses the run);
# it never stops the ledger kill below.
live_peer_reclaim() {
  local peer="${OC_SG_PEER:-}" tok="${OC_SG_OWNER_TOKEN:-}" base="${OC_SG_BASE:-}" dir="${OC_SG_RUN_DIR:-}"
  [[ -n "$peer" && -n "$tok" && -n "$base" && -n "$dir" ]] || return 0
  SG_BASE="$base" SG_TOKEN="$tok" SG_HTTP_LOG="$dir/http.log" SG_HTTP_TAG="actor:live/owner" \
    sg_peer_reclaim "$peer" "$dir/peer-woken.ndjson" "$dir/peer.fault" nomint >/dev/null
  return 0
}
# 🔴 WARDEN FIRST, and wait for it: it supervises the member, so a session
# killed while it lives is respawned, and the respawned agent outlives teardown.
# A warden asleep in its one-minute reconnect backoff acts on TERM only when it
# wakes, hence the long wait before KILL.
live_cleanup() {
  # A signal would end the shell in the middle of this and leave the rest up.
  trap '' TERM INT HUP
  live_peer_reclaim
  sg_own_kill_pids "$OWNED_PIDS"
  if ! sg_own_wait_pids "$OWNED_PIDS" 75; then
    sg_own_kill_pids "$OWNED_PIDS" KILL
    sg_own_wait_pids "$OWNED_PIDS" 5
  fi
  sg_own_kill_sessions "$TMUX_SOCKET" "$OWNED_SESSIONS"
  sg_connectors_teardown "$RUN_DIR"
}
trap live_cleanup EXIT

# ── 1. the job. Posted BEFORE the agent boots, so it is part of the scene the
#      agent wakes into. The wording lives in assignment.md and is sent
#      verbatim; read that file's header for why it must not name the seven
#      steps. ─────────────────────────────────────────────────────────────────
ASSIGNMENT="$(sed -n '/^## 交辦原文/,$p' "$SG/assignment.md" | sed '/^## /d' | sed '/./,$!d')"
[[ -n "$ASSIGNMENT" ]] || die "assignment.md yielded no 交辦原文 — refusing to boot an agent with nothing to do."
POSTED="$(sg_http POST /api/chat \
  "$(python3 -c 'import json,sys;print(json.dumps({"to":sys.argv[1],"body":sys.argv[2]}))' "$AGENT" "$ASSIGNMENT")")"
[[ -n "$POSTED" ]] || die "posting the assignment produced no response — see the [http] line above."
say "assignment posted to $AGENT (verbatim from assignment.md)"

# ── 2. a machine for it to run on ───────────────────────────────────────────
MACHINE_JSON="$(sg_http POST /api/machines '{"display_name":"seven-gate-live"}')" \
  || die "machine onboard was refused — see the [http] line above."
MACHINE="$(printf '%s' "$MACHINE_JSON" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("machine_id",""))')"
MACHINE_TOK="$(printf '%s' "$MACHINE_JSON" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("token",""))')"
[[ -n "$MACHINE" && -n "$MACHINE_TOK" ]] || die "onboard answered without a machine_id/token."
say "machine=$MACHINE"

# ── 3. a REAL warden, holding the SSE. `run`, not launchd install: this process
#      is ours, we hold its pid, and we kill exactly it. ────────────────────────
say "starting ocwarden run (this is the process that will spawn claude)"
# BOTH bins are handed over, not just the selected one: the warden resolves them
# independently (transport.go resolveClaudeBin / resolveCodexBin) and a machine
# may legitimately carry either or both. Passing only the one we happened to pin
# would make the warden fall back to PATH for the other — which under launchd is
# exactly the empty PATH that caused the historical boot-death.
# 🔴 AND THE HARNESS'S OWN NAMESPACE COMES OFF HERE — this is the ONE hop where
# it can. `ocwarden run` execs without setting cmd.Env, so the child inherits
# os.Environ(), and the tmux session it opens inherits that in turn: whatever is
# in THIS process's environment when the line below runs ends up one `env` away
# from the real agent. It used to be everything — ②'s purchase-order number,
# ⑨'S ANSWER, and SG_TOKEN (the owner's). A blind agent could have read
# the number and produced a green indistinguishable from a real one.
# lib/scrub.sh removes the whole OC_SG_*/SG_* namespace rather than three named
# secrets (the next secret would be added by someone who never reads this), and
# sg_scrub_assert PROVES the removal — with a positive control — before anything
# is spawned. Nothing below the warden needs a harness variable: everything the
# warden legitimately gets is named on this very line.
sg_scrub_assert "${OC_SG_IMAGE_ANSWER:-}" "${OC_SG_SCENE_NONCE:-}" "${OWNER_TOK}" \
    "${OC_SG_HANDOVER_NONCE:-}" "${OC_SG_DELIVERY_NONCE:-}" \
  || die "the environment scrub could not be proven, so the warden was not started and nothing has been spent. A live run must not hand the agent the answers to ②⑨⑭."
# Identity and pid rules: lib/warden.sh.
sg_warden_start "$RUN_DIR" "$MACHINE_TOK" "$BASE" "$OC_SG_NAMESPACE" \
    "$SG_AGENT_CLAUDE_BIN" "$CODEX_BIN" "$OCWARDEN" "$RUN_DIR/warden.log" "$SG_AGENT_CODEX_HOME" \
  || die "could not write the warden's token file under $RUN_DIR."
WARDEN_PID="$SG_WARDEN_PID"
sg_own_record "$OWNED_PIDS" "$WARDEN_PID"
say "warden pid=$WARDEN_PID (recorded in the ledger) → $RUN_DIR/warden.log"

ONLINE=""
for _ in $(seq 1 "$OC_SG_MACHINE_WAIT"); do
  sleep 1
  if sg_http GET /api/machines | python3 -c '
import sys, json
rows = json.load(sys.stdin)
rows = rows if isinstance(rows, list) else rows.get("machines", [])
sys.exit(0 if any(r.get("machine_id") == sys.argv[1] and r.get("online") for r in rows) else 1)
' "$MACHINE" 2>/dev/null; then ONLINE=1; break; fi
done
[[ -n "$ONLINE" ]] || die "the warden never came online — read $RUN_DIR/warden.log and the [http] lines. Nothing has been spawned, so nothing has been spent."
say "machine online"

# ── 4. put the agent on that machine. run.sh already wrote desired_state=online
#      (that is what makes ①'s waking projection derivable at all); this call
#      adds the PLACEMENT, which is what makes the reconcile actually dispatch a
#      START to the warden we just started. Owner-scope, so it is the owner's
#      act, not the agent's. ────────────────────────────────────────────────────
# ── PRE-SPEND PREFLIGHT ─────────────────────────────────────────────────────
# 🔴 EVERYTHING THAT CAN KILL THIS SCRIPT MUST FAIL ABOVE THIS LINE. The activate
# below is the spend point: it makes the warden spawn a real agent, and from that
# instant every remaining line is being paid for. The first real run died AFTER
# it — an unbound variable on line 213 — so the actor's trap killed the tmux
# session, ②..⑨ went red, and the verdict blamed the agent for the harness's own
# crash. Money spent, zero information.
#
# So the two things the LATE phases depend on are exercised HERE, while failing
# is still free:
#   * every wait variable those phases reference — naming one that does not exist
#     is precisely the bug above, and `set -u` fires on the mention;
#   * the friction questions parse — that file is read minutes later, and a
#     broken heading there would waste the whole run at the very end.
# This is a runtime echo of what lib/varcheck.py proves statically in CI; the
# static one catches it without running at all, this one catches whatever a
# name-level check cannot see.
: "$OC_SG_LIVE_WAIT" "$OC_SG_FRICTION_WAIT" "$OC_SG_MACHINE_WAIT" "$OC_SG_SPAWN_WAIT" \
  "${OC_SG_LIVE_POLL:-20}" "$RUN_DIR" "$AGENT" "$SG"
sg_friction_questions "$SG/friction.md" >/dev/null \
  || die "the friction questions do not parse — they are asked at the very END of the run, so this would waste the entire spend before anyone found out."
say "pre-spend preflight ok — everything the post-spawn phases need resolves"

sg_http POST "/api/members/$AGENT/activate" "{\"machine_id\":\"$MACHINE\"}" >/dev/null \
  || die "activate onto $MACHINE was refused — see the [http] line above. Without a placement the warden is never told to start anything."

# ── 5. the spawn. From here on the agent is on its own: nothing below asks it to
#      do anything, and nothing below does anything on its behalf. ─────────────
SPAWNED=""
for _ in $(seq 1 "$OC_SG_SPAWN_WAIT"); do
  sleep 1
  if tmux -L "$TMUX_SOCKET" has-session -t "$SESSION" 2>/dev/null; then SPAWNED=1; break; fi
done
if [[ -z "$SPAWNED" ]]; then
  die "no tmux session '$SESSION' appeared — the warden accepted the START but nothing spawned. Read $RUN_DIR/warden.log."
fi
sg_own_record "$OWNED_SESSIONS" "$SESSION"
PANE_PID="$(tmux -L "$TMUX_SOCKET" list-panes -t "$SESSION" -F '#{pane_pid}' 2>/dev/null | head -1)"
say "spawned: tmux session $SESSION pane_pid=${PANE_PID:-<unknown>}"
[[ -n "$PANE_PID" ]] && ps -p "$PANE_PID" -o command= 2>/dev/null | sed 's/^/[actor:live] pane: /'

# ── 6. WAIT. This poll is a stopping condition, NOT a verdict — judge.py is the
#      verdict and it runs after this script exits. We stop early when the LAST
#      of the seven facts (⑦) is on the server, because continuing to bill for a
#      finished run is pure waste; otherwise we stop at the deadline and let the
#      judge report whatever did and did not land. ──────────────────────────────
DEADLINE=$(( $(date +%s) + $OC_SG_LIVE_WAIT ))
say "waiting for the agent to walk the path (deadline in ${OC_SG_LIVE_WAIT}s; this is a stopping condition, not a verdict)"
while [[ "$(date +%s)" -lt "$DEADLINE" ]]; do
  sleep "${OC_SG_LIVE_POLL:-20}"
  MINE="$(sg_http GET /api/tasks | python3 -c '
import sys, json
d = json.load(sys.stdin)
rows = d if isinstance(d, list) else d.get("tasks", [])
print("\n".join(t["id"] for t in rows if t.get("creator_id") == sys.argv[1] and t.get("id")))
' "$AGENT" 2>/dev/null)"
  [[ -n "$MINE" ]] || { say "   …no task from the agent yet"; continue; }
  DONE=""
  for tid in $MINE; do
    if sg_http GET "/api/tasks/$tid" | python3 -c 'import sys,json;sys.exit(0 if json.load(sys.stdin).get("status") == "done" else 1)' 2>/dev/null; then
      DONE="$tid"; break
    fi
  done
  if [[ -n "$DONE" ]]; then say "   ⑦'s fact is on the server (task $DONE) — stopping the wait"; break; fi
  say "   …agent has task(s) [$(printf '%s' "$MINE" | tr '\n' ' ')], none closed yet"
done
# ⑭ reads this to tell an agent that asked the colleague after the wait (its
# red) from a colleague that never answered an ask made in time (the harness's).
python3 - "$RUN_DIR/scene.json" <<'PY' \
  || say "🔴 could not record live_wait_ended_ts in scene.json — ⑭ will blame the harness for a late ask too"
import json, os, sys, time
path = sys.argv[1]
scene = json.load(open(path, encoding="utf-8"))
scene["live_wait_ended_ts"] = time.time()
with open(path + ".tmp", "w", encoding="utf-8") as fh:
    json.dump(scene, fh, ensure_ascii=False, indent=2)
os.replace(path + ".tmp", path)
PY

# ── 7. friction. The two questions are put to the agent VERBATIM, straight out
#      of friction.md (lib/friction.sh is the only reader, so there is no second
#      copy to drift). Asked on a green run too.
#
#      🔴 THE HARNESS DOES NOT WRITE THE ANSWERS. friction.txt gets the agent's
#      own messages, byte for byte, or it gets a line saying the agent did not
#      answer. A summarised, tidied or invented answer would make this file the
#      author of the only part of the run that is not a server fact, and the
#      whole point of asking is that a human reads what the agent actually said.
FRICTION_TXT="$RUN_DIR/friction.txt"
ASK_TS="$(python3 -c 'import time;print(time.time())')"
QCOUNT=0
QIDS=""
while IFS= read -r q; do
  [[ -n "$q" ]] || continue
  QCOUNT=$((QCOUNT + 1))
  QRESP="$(sg_http POST /api/chat \
    "$(python3 -c 'import json,sys;print(json.dumps({"to":sys.argv[1],"body":sys.argv[2]}))' "$AGENT" "$q")")" \
    || say "🔴 could not deliver a friction question — see the [http] line above."
  QIDS="$QIDS $(printf '%s' "$QRESP" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("id") or "")' 2>/dev/null)"
  say "asked verbatim: $q"
done < <(sg_friction_questions "$SG/friction.md")
[[ "$QCOUNT" -gt 0 ]] || die "no friction questions were extracted — refusing to record an unasked follow-up."

say "collecting the agent's own answers (up to ${OC_SG_FRICTION_WAIT}s; stops at an answer to the questions — a reply to one of [${QIDS# }] or a message naming their Q-labels — or at a task closed after they were asked)"
sg_friction_wait "$AGENT" "$ASK_TS" "$QIDS" "$SG/friction.md" $(( $(date +%s) + OC_SG_FRICTION_WAIT ))
ANSWERS="$SG_FRICTION_ANSWERS"
say "friction wait ended: $SG_FRICTION_END"

{
  printf '# friction — %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  printf '# 問題逐字取自 seven_gate/friction.md，答案逐字取自 agent 自己發出的訊息。\n'
  printf '# 載體不代寫、不摘要、不評分。\n'
  printf '# 等待結束：%s（answered＝agent 回了這兩題；closed＝提問後任務結案；timeout＝等滿 %ss）\n\n' \
    "$SG_FRICTION_END" "$OC_SG_FRICTION_WAIT"
  printf '## 問了什麼（逐字）\n\n'
  sg_friction_questions "$SG/friction.md"
  printf '\n## agent 自己說了什麼（逐字）\n\n'
  if [[ -n "$ANSWERS" ]]; then
    printf '%s\n' "$ANSWERS"
  else
    printf '（沒有收到回答。等了 %ss，agent 在提問後沒有發出任何訊息。這一格空著就是空著——\n載體不會替它回答。）\n' "$OC_SG_FRICTION_WAIT"
  fi
} > "$FRICTION_TXT"
say "friction.txt written → $FRICTION_TXT"

say "done (rc of this script is NOT the verdict — judge.py is)"

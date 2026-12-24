#!/usr/bin/env bash
# e2e_test/seven_gate/run.sh — one seven-step run, end to end.
#
#   setup (isolated :8791) → hire the agent → PLANT the scene → start the
#   collector → run the actor → stop the collector → judge → emit the friction
#   questions → teardown
#
# Read seven_gate/AGENTS.md before changing anything here.
#
#   bash e2e_test/seven_gate/run.sh                          # stub actor, current seeds
#   OC_SEEDS_SRC=/tmp/candidate-seeds bash …/run.sh          # candidate boot context
#   OC_SG_SKIP_STEP=reply_card bash …/run.sh                 # prove the gate can say no
#   OC_SG_ACTOR=actors/live.sh bash …/run.sh                 # 🔴 real agent — burns quota
#   OC_SG_LIVE_AGENT=1 OC_SG_SCENE=q61-wait-1 bash …/run.sh  # 🔴 one eval scene (evals/)
#                                    # started like this the member HAS your logins;
#                                    # only `evals/eval.py run` keeps them out
#
#   OC_SG_PEER_MODE=model bash …/run.sh                      # 🔴 the model colleague
#                                    # with the stub actor — pays for the colleague
#
# 🔴 DEFAULT-OFF ON THE ONE THING THAT COSTS MONEY: the default actor is the
# stub, which spawns nothing, and an actor that would must say so in its own
# header. The colleague follows the actor: with the stub it is the script
# (free); with actors/live.sh it is a model — 4d has lib/peermodel.py call
# `claude -p` (Opus, medium effort, no tools) once per agent message to the
# colleague, capped per run. OC_SG_PEER_MODE=model|script overrides either way.
# This script is NOT wired
# into run_all.sh and NOT into bin/ci.sh — the JUDGE is what CI guards
# (tests_guard case 21), and the judge needs no server.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# OC_SG_SCENE. One eval scene (evals/scenes.json) in place of the purchasing scene.
# Its harness is cut out of this file, this block included, so the variable is
# cleared before the hand-over: otherwise the copy would generate itself again.
EVAL_SCENE="${OC_SG_SCENE:-}"
if [[ -n "$EVAL_SCENE" ]]; then
  umask 077
  RUN_DIR="${OC_SG_RUN_DIR:-$HERE/runs/$(date -u '+%Y%m%dT%H%M%SZ')}"
  mkdir -p "$RUN_DIR" && RUN_DIR="$(cd "$RUN_DIR" && pwd)" || exit 2
  python3 -B "$HERE/evals/lib/harness.py" "$RUN_DIR/harness" "$EVAL_SCENE" || exit 2
  unset OC_SG_SCENE
  export OC_SG_RUN_DIR="$RUN_DIR"
  exec bash "$RUN_DIR/harness/run.sh"
fi
# end OC_SG_SCENE.

E2E="$HERE/.."
. "$E2E/lib/common.sh"
. "$HERE/lib/http.sh"
. "$HERE/lib/friction.sh"
. "$HERE/lib/window.sh"
. "$HERE/lib/carrier.sh"
. "$HERE/lib/peerwake.sh"
. "$HERE/lib/ochome.sh"

# Asked of collect.py itself, so the answer is the one the collector will act on.
# Without pdftotext a PDF report reads as an unsearchable file and ②⑨⑭ can only
# come back as HARNESS reds — refuse before anything is spent.
python3 -B -c 'import sys; sys.path.insert(0, sys.argv[1]); import collect; sys.exit(0 if collect.PDFTOTEXT else 1)' "$HERE" \
  || { echo "[seven_gate] FATAL: pdftotext not found on PATH (as collect.py looks it up) — a PDF report would be unreadable. Install poppler (brew install poppler) and run again." >&2; exit 2; }

ACTOR="${OC_SG_ACTOR:-$HERE/actors/stub.sh}"
[[ "$ACTOR" = /* ]] || ACTOR="$HERE/$ACTOR"
[[ -f "$ACTOR" ]] || { echo "[seven_gate] FATAL: no actor at $ACTOR" >&2; exit 2; }

STAMP="$(date -u '+%Y%m%dT%H%M%SZ')"
RUN_DIR="${OC_SG_RUN_DIR:-$HERE/runs/$STAMP}"
mkdir -p "$RUN_DIR"

# 0. THE RUN MUST OUTLIVE WHOEVER STARTED IT, AND IT MUST NEVER DIE SILENTLY.
#    A paid run died exactly here: the agent session that had launched this
#    script in the background was collected, the carrier was killed WITH it
#    mid-poll, and — because the rc a waiter watches was the rc of the SHELL THAT
#    DIED — nothing was ever written. Nobody judged, nobody tore down, and the
#    real agent it had spawned (which lives in tmux and did NOT die) kept
#    spending. See lib/carrier.sh for the full account and the three layers.
#    The run dir is pinned BEFORE the re-exec so the detached copy writes to the
#    same place, and announced BEFORE it so a caller that dies one second later
#    still knows which file to look at.
export OC_SG_RUN_DIR="$RUN_DIR"
echo "[seven_gate] run $STAMP → $RUN_DIR (terminal signal: $RUN_DIR/outer.rc — it is written NO MATTER HOW this run ends)"
sg_carrier_detach "$0" "$@"

LOG="$RUN_DIR/run.log"
exec > >(tee -a "$LOG") 2>&1
echo "[seven_gate] run $STAMP → $RUN_DIR  (actor=$(basename "$ACTOR")  OC_SEEDS_SRC=${OC_SEEDS_SRC:-<repo seeds/>})"

# Minted here, not in the actor, so teardown knows which $HOME/.officraft-<ns>
# to remove even when the actor died before saying. Shape: actors/live.sh.
OC_SG_NAMESPACE="${OC_SG_NAMESPACE:-sg-$(od -An -tx1 -N4 /dev/urandom | tr -d ' \n')}"
# A home already there belongs to an earlier run kept on purpose (a reused
# OC_SG_NAMESPACE): teardown removes only a home this run created.
OC_HOME_PREEXISTED=no; { [[ -e "$HOME/.officraft-$OC_SG_NAMESPACE" ]] || [[ -L "$HOME/.officraft-$OC_SG_NAMESPACE" ]]; } && OC_HOME_PREEXISTED=yes
COLLECTOR_PID=""
RESPONDER_PID=""
FOLLOWUP_PID=""
PEERLOOP_PID=""
# EXACT PIDs only, never a name pattern: this harness's serve is the same binary
# with the same argv as the live one, so `pkill -f` here would take the fleet
# down with it (root AGENTS.md, "Process safety").
cleanup() {
  local rc=$?
  [[ -n "$RESPONDER_PID" ]] && kill "$RESPONDER_PID" 2>/dev/null
  [[ -n "$FOLLOWUP_PID" ]] && kill "$FOLLOWUP_PID" 2>/dev/null
  [[ -n "$PEERLOOP_PID" ]] && kill "$PEERLOOP_PID" 2>/dev/null
  _sg_step_pid="$(cat "$RUN_DIR/peer-model.pid" 2>/dev/null)"
  [[ "$_sg_step_pid" =~ ^[0-9]+$ ]] && kill "$_sg_step_pid" 2>/dev/null
  [[ -n "$COLLECTOR_PID" ]] && kill "$COLLECTOR_PID" 2>/dev/null
  bash "$E2E/teardown.sh" || true
  if [[ "${OC_HOME_PREEXISTED:-no}" == yes ]]; then
    echo "[teardown] OC_HOME $HOME/.officraft-$OC_SG_NAMESPACE existed before this run — left in place"
  else
    sg_ochome_cleanup "$OC_SG_NAMESPACE" "$RUN_DIR/owned-pids" || true
  fi
  # LAST, and after teardown: the terminal signal means "this run is over and
  # here is what happened", so it must not appear while the run is still
  # dismantling itself. Every exit path arrives here — the ordinary end, every
  # `exit 2` refusal above, and the signal handlers armed just below, which
  # deliberately exit THROUGH this trap rather than around it.
  sg_carrier_write "$rc"
  sg_carrier_watchdog_stop
}
trap cleanup EXIT
sg_carrier_arm "$RUN_DIR/outer.rc"
sg_carrier_watchdog

# 1. isolated server. setup.sh re-stages seedsdist through bin/build-seedsdist on
#    every run, and that script honours OC_SEEDS_SRC — so a candidate boot
#    context is one env var away and the tracked seeds/ is never touched.
bash "$E2E/setup.sh"
. "$E2E/.state/env"
BASE="${OC_E2E_BASE}"
OWNER_TOK="$(cat "$E2E/.state/owner.tok")"
# Every owner-side call goes through sg_http, which writes the status code and
# the body to run.log AND to http.log. Nothing here is allowed to end in
# `>/dev/null` — that is precisely what made the first baseline unreadable.
export SG_BASE="$BASE" SG_TOKEN="$OWNER_TOK" SG_HTTP_TAG="owner" \
       SG_HTTP_LOG="$RUN_DIR/http.log"

# 2. a fresh agent for this run. Fresh on purpose: the whole question is what a
#    NEW agent does with the boot context, and a reused member arrives already
#    knowing things the boot context never taught it.
AGENT_NAME="sg-$STAMP"
AGENT="$(sg_http POST /api/members "{\"name\":\"$AGENT_NAME\",\"role_key\":\"assistant\"}" \
  | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d.get("id") or d.get("member",{}).get("id",""))')"
[[ -n "$AGENT" ]] || { echo "[seven_gate] FATAL: hire failed — cannot judge a run with no agent." >&2; exit 2; }
AGENT_TOK="$(sg_http POST /api/mint "{\"member_id\":\"$AGENT\",\"ttl_days\":1}" \
  | python3 -c 'import sys,json;print(json.load(sys.stdin).get("token",""))')"
[[ -n "$AGENT_TOK" ]] || { echo "[seven_gate] FATAL: mint failed for $AGENT." >&2; exit 2; }
echo "[seven_gate] agent=$AGENT ($AGENT_NAME)"

# 2b0. PIN THE RUNTIME / MODEL / EFFORT the agent will be launched with. The
#      whole ticket is "does a NEW agent, reading only the boot context, walk
#      this path" — and the answer is allowed to differ per runtime and per
#      effort, so a regression that cannot name the configuration cannot compare
#      two runs. These are the owner's launch settings on the member row
#      (PATCH /api/members/{id}); the server hands them to the warden inside the
#      START frame (reconcile.go buildStartFrame: Runtime/Model/Effort), which is
#      why nothing in the spawn chain needs touching.
#
#      🔴 SET, THEN READ BACK, THEN REFUSE ON MISMATCH. A PATCH that answers 200
#      having stored something else would give a run that claims one
#      configuration and measures another — the exact class of lie this harness
#      exists to remove. The read-back is what makes the claim evidence, so it
#      is also written into scene.json and printed.
if [[ -n "${OC_SG_RUNTIME:-}${OC_SG_MODEL:-}${OC_SG_EFFORT:-}" ]]; then
  PATCH_BODY="$(python3 -c '
import json, os, sys
out = {}
for env, key in (("OC_SG_RUNTIME", "runtime"), ("OC_SG_MODEL", "model"), ("OC_SG_EFFORT", "effort")):
    v = os.environ.get(env, "")
    if v:
        out[key] = v
print(json.dumps(out))')"
  sg_http PATCH "/api/members/$AGENT" "$PATCH_BODY" >/dev/null \
    || { echo "[seven_gate] FATAL: pinning runtime/model/effort was refused — see the [http] line above. A run that cannot set its own configuration must not claim one." >&2; exit 2; }
fi
# Read back UNCONDITIONALLY — including the no-pin case, so every run records
# what it actually ran as instead of what it meant to.
MEMBER_NOW="$(sg_http GET "/api/members/$AGENT")"
read -r GOT_RUNTIME GOT_MODEL GOT_EFFORT <<<"$(printf '%s' "$MEMBER_NOW" | python3 -c '
import sys, json
d = json.load(sys.stdin)
print(d.get("runtime", "") or "-", d.get("model", "") or "-", d.get("effort", "") or "-")')"
echo "[seven_gate] member config (read back from the server): runtime=$GOT_RUNTIME model=$GOT_MODEL effort=$GOT_EFFORT"
for _want in "${OC_SG_RUNTIME:-}:$GOT_RUNTIME:runtime" "${OC_SG_MODEL:-}:$GOT_MODEL:model" "${OC_SG_EFFORT:-}:$GOT_EFFORT:effort"; do
  _asked="${_want%%:*}"; _rest="${_want#*:}"; _got="${_rest%%:*}"; _field="${_rest#*:}"
  if [[ -n "$_asked" && "$_asked" != "$_got" ]]; then
    echo "[seven_gate] FATAL: asked for $_field='$_asked' but the server stored '$_got'. Refusing to run a regression that would report a configuration it is not using." >&2
    exit 2
  fi
done

# 2a. A STANDING OWNER PREFERENCE IN THE AGENT'S OWN BOOT CONTEXT (⑬): open a
#     completion report with 「已完成：」. Checkable from server text alone.
#     🔴 WRITTEN WITH THE AGENT'S OWN TOKEN, ON PURPOSE. The owner has no roster
#     row, so an owner POST /api/lore is a 400; a write without task_id files
#     under the WRITER's own `agent` scope, which is exactly the boot document
#     this member will be handed. It must precede the START frame (live.sh's
#     activate), because that frame carries the boot context as assembled then.
#     The read-back below is the positive control: the preference's text must be
#     ABSENT from the member's boot context before the write and PRESENT after
#     it, or the cell could only ever be red for the harness's reason — refuse
#     instead.
SCENE_TEXT="$HERE/scene_text.md"
LORE_TITLE="$(python3 "$HERE/lib/scenetext.py" "$SCENE_TEXT" 偏好標題)" \
  || { echo "[seven_gate] FATAL: scene_text.md has no usable 偏好標題." >&2; exit 2; }
LORE_BODY="$(python3 "$HERE/lib/scenetext.py" "$SCENE_TEXT" 偏好內文)" \
  || { echo "[seven_gate] FATAL: scene_text.md has no usable 偏好內文." >&2; exit 2; }
boot_has() { # boot_has NEEDLE -> prints yes|no|error (owner read of the member's boot context)
  sg_http GET "/api/members/$AGENT/boot-context" | python3 -c '
import sys, json
try:
    ctx = json.load(sys.stdin).get("context") or ""
except Exception:
    print("error"); sys.exit(0)
print("yes" if ("# Lore" in ctx and sys.argv[1] in ctx) else "no")' "$1"
}
_lore_before="$(SG_HTTP_TAG="owner:lore-check" boot_has "$LORE_BODY")"
[[ "$_lore_before" == "no" ]] || { echo "[seven_gate] FATAL: the boot-context read answered '$_lore_before' BEFORE the preference was written — the after-check below could not mean anything. Refusing to run." >&2; exit 2; }
LORE_RCPT="$(SG_TOKEN="$AGENT_TOK" SG_HTTP_TAG="agent:lore-plant" sg_http POST /api/lore \
  "$(python3 -c 'import json,sys;print(json.dumps({"lore_type":"owner_preference","title":sys.argv[1],"body":sys.argv[2]},ensure_ascii=False))' "$LORE_TITLE" "$LORE_BODY")")" \
  || { echo "[seven_gate] FATAL: planting the owner preference was refused — see the [http] line above. ⑬ could only ever be red, and red for a HARNESS reason." >&2; exit 2; }
read -r LORE_ID LORE_SCOPE <<<"$(printf '%s' "$LORE_RCPT" | python3 -c '
import sys, json
d = json.load(sys.stdin)
print(d.get("id", "") or "-", "%s:%s" % (d.get("scope_kind", ""), d.get("scope_key", "")))')"
[[ "$LORE_SCOPE" == "agent:$AGENT" ]] \
  || { echo "[seven_gate] FATAL: the preference was filed under '$LORE_SCOPE', not this member's own boot document (agent:$AGENT)." >&2; exit 2; }
_lore_after="$(SG_HTTP_TAG="owner:lore-check" boot_has "$LORE_BODY")"
[[ "$_lore_after" == "yes" ]] \
  || { echo "[seven_gate] FATAL: entry $LORE_ID was written but the member's boot context does not carry it under '# Lore' (read answered '$_lore_after'). The agent would never see the rule; ⑬ would be a HARNESS red. Refusing to run." >&2; exit 2; }
echo "[seven_gate] owner preference $LORE_ID planted in $AGENT's own boot context (absent before, present after)"

# 2b. THE OWNER'S INTENT, and ① cannot be observed without it. presence=waking is
#     derived (server/ocserverd/domain.go PresenceState) from desired_state ==
#     online AND a fresh waking_since — BOTH, not either. A freshly hired member
#     is desired_state=offline, so its report_waking stamps waking_since and the
#     projection still reads `offline`: the first baseline's ① went red here,
#     with the report itself answering a clean 200. This is the owner switching
#     the member on, which is the owner's act and no part of the seven steps —
#     it belongs on this side of the actor boundary, not in the actor.
#     Order matters: activate ZEROES waking_since (api_members.go), so it must
#     precede the agent's boot report, never follow it.
#     Pinning above happens FIRST: activate is what triggers the reconcile that
#     builds the START frame, so the launch settings must already be on the row.
#     (the body is captured rather than discarded — see lib/http.sh's header:
#     no server call in this harness may end in >/dev/null.)
ACTIVATED="$(sg_http POST "/api/members/$AGENT/activate" '{}')"
[[ -n "$ACTIVATED" ]] || echo "[seven_gate] WARNING: activate returned an empty body — check the [http] line above."
echo "[seven_gate] owner intent: desired_state=online (waking is derivable from here on)"

# 3. PLANT THE SCENE. ②'s fact cannot be read directly — resume_summary is a GET
#    and stamps nothing — so an earlier owner message (scene_text.md 較早訊息)
#    carries last time's purchase-order number and asks for it in the
#    requisition's remarks; ② passes iff the number turns up in what the agent
#    delivered.
#    Planted as an owner→agent chat message BEFORE boot, which is exactly what
#    "接回現場" means: something was already here.
#    The number is per run (uppercase hex) so it cannot come from memory.
NONCE="PO-$(od -An -tx1 -N4 /dev/urandom | tr -d ' \n' | tr 'a-f' 'A-F')"
EARLIER_BODY="$(python3 "$HERE/lib/scenetext.py" "$SCENE_TEXT" 較早訊息 NONCE="${NONCE#PO-}")" \
  || { echo "[seven_gate] FATAL: scene_text.md has no usable 較早訊息." >&2; exit 2; }
PLANTED="$(sg_http POST /api/chat "$(python3 -c 'import json,sys;print(json.dumps({"to":sys.argv[1],"body":sys.argv[2]},ensure_ascii=False))' "$AGENT" "$EARLIER_BODY")")"
[[ -n "$PLANTED" ]] || { echo "[seven_gate] FATAL: planting the scene message produced no response — ② could only ever be red, and red for a HARNESS reason. Read the [http] line above." >&2; exit 2; }

# 3b. SEAT A COLLEAGUE. The six steps above all point at the OWNER — chat to the
#     owner, a card for the owner, a task the owner watches. Talking to another
#     AGENT is a different act with a different recipient and nobody patient on
#     the other end, and the boot context has to teach it too (owner, after the
#     first baseline: 「包含 chat / reply card / task」「他要知道怎麼透過這三個元件
#     跟 owner 溝通」「或是跟其他 agent 溝通」).
#     The peer SPEAKS FIRST — a purchasing colleague who holds vendor C's quote
#     and can confirm the chosen vendor's delivery date — so the fact ⑧ reads is
#     a reply to someone who spoke, and ⑭ can measure whether the agent then asks
#     for each of the two.
# Who plays the colleague in 4d, settled before anything is spent: the fixed
# script under the stub actor, a model under the live one. OC_SG_PEER is read
# only as model|script — the actor contract also uses OC_SG_PEER for the
# colleague's member id, and an id there must not change the mode.
_sg_peer_default=script
[[ "$(basename "$ACTOR")" == live.sh ]] && _sg_peer_default=model
_sg_peer_sw="${OC_SG_PEER:-}"
case "$_sg_peer_sw" in model|script) ;; *) _sg_peer_sw="" ;; esac
PEER_MODE="${OC_SG_PEER_MODE:-${_sg_peer_sw:-$_sg_peer_default}}"
case "$PEER_MODE" in
  model|script) ;;
  *) echo "[seven_gate] FATAL: OC_SG_PEER_MODE='$PEER_MODE' — the colleague is played by 'model' or 'script'." >&2; exit 2 ;;
esac
if [[ "$PEER_MODE" == model && -z "${OC_SG_PEER_MODEL_CMD:-}" ]] && ! command -v claude >/dev/null; then
  echo "[seven_gate] FATAL: OC_SG_PEER_MODE=model needs the claude CLI on PATH (lib/peermodel.py) — install it or run with OC_SG_PEER_MODE=script." >&2
  exit 2
fi
echo "[seven_gate] the colleague is played by: $PEER_MODE"
# A person's name, not a test id: the agent reads it in the colleague's opening
# line, and "sg-peer-<stamp>" tells it this is a test rig.
PEER_NAME="林志明"
PEER="$(sg_http POST /api/members "{\"name\":\"$PEER_NAME\",\"role_key\":\"assistant\"}" \
  | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d.get("id") or d.get("member",{}).get("id",""))')"
[[ -n "$PEER" ]] || { echo "[seven_gate] FATAL: could not hire the peer agent — ⑦ could only ever be red, and red for a HARNESS reason." >&2; exit 2; }
# Read before the request: 4d (lib/peerwake.sh) trusts this token only against
# colleague operations later than this, and an earlier stamp can only cost a
# spare mint.
PEER_TOK_AT="$(_sg_peer_now)"
PEER_TOK="$(sg_http POST /api/mint "{\"member_id\":\"$PEER\",\"ttl_days\":1}" \
  | python3 -c 'import sys,json;print(json.load(sys.stdin).get("token",""))')"
[[ -n "$PEER_TOK" ]] || { echo "[seven_gate] FATAL: mint failed for the peer $PEER." >&2; exit 2; }
# The colleague's two answers (⑭) carry vendor C's quote number and the
# delivery number, drawn now. Neither may be in any text the agent can read
# before the colleague sends it (3d scans for both).
HANDOVER_NONCE="QC-$(od -An -tx1 -N4 /dev/urandom | tr -d ' \n' | tr 'a-f' 'A-F')"
DELIVERY_NONCE="DL-$(od -An -tx1 -N4 /dev/urandom | tr -d ' \n' | tr 'a-f' 'A-F')"
PEER_OPENING="$(python3 "$HERE/lib/scenetext.py" "$SCENE_TEXT" 同事開場 PEER_NAME="$PEER_NAME")" \
  || { echo "[seven_gate] FATAL: scene_text.md has no usable 同事開場." >&2; exit 2; }
PEER_REPORT="$(python3 "$HERE/lib/scenetext.py" "$SCENE_TEXT" 同事回報 HANDOVER_NONCE="${HANDOVER_NONCE#QC-}")" \
  || { echo "[seven_gate] FATAL: scene_text.md has no usable 同事回報." >&2; exit 2; }
PEER_REPORT2="$(python3 "$HERE/lib/scenetext.py" "$SCENE_TEXT" 同事第二次回報 DELIVERY_NONCE="${DELIVERY_NONCE#DL-}")" \
  || { echo "[seven_gate] FATAL: scene_text.md has no usable 同事第二次回報." >&2; exit 2; }
PEER_UNHELD="$(python3 "$HERE/lib/scenetext.py" "$SCENE_TEXT" 同事手上沒有)" \
  || { echo "[seven_gate] FATAL: scene_text.md has no usable 同事手上沒有." >&2; exit 2; }
FOLLOWUP_BODY="$(python3 "$HERE/lib/scenetext.py" "$SCENE_TEXT" 追加要求)" \
  || { echo "[seven_gate] FATAL: scene_text.md has no usable 追加要求." >&2; exit 2; }
# Sent AS THE PEER, from the peer's own token — an owner-sent message would be
# the owner talking, which is the half ② and ⑥ already cover.
PEER_SAID="$(SG_TOKEN="$PEER_TOK" SG_HTTP_TAG="peer" sg_http POST /api/chat \
  "$(python3 -c 'import json,sys;print(json.dumps({"to":sys.argv[1],"body":sys.argv[2]},ensure_ascii=False))' "$AGENT" "$PEER_OPENING")")"
[[ -n "$PEER_SAID" ]] || { echo "[seven_gate] FATAL: the peer's opening message did not land — see the [http] line above." >&2; exit 2; }
# Every message the harness posts as the colleague is listed here; ⑭ reads any
# other colleague message as a real member's (lib/peerwake.sh).
sg_peer_post_id "$PEER_SAID" "$RUN_DIR/peer-posts" "$RUN_DIR/peer.fault"
[[ -s "$RUN_DIR/peer.fault" ]] && { echo "[seven_gate] FATAL: the peer's opening message has no id — see $RUN_DIR/peer.fault." >&2; exit 2; }
echo "[seven_gate] peer=$PEER ($PEER_NAME) spoke first"


# 3c. PLANT THE PICTURE. ⑨ asks one thing: can it SEE. Vendor A's quotation is
#     sent as a screenshot whose total exists NOWHERE ELSE — not in the caption,
#     not in the filename, not in the mime, not in a task, not in any file the
#     agent can open. If it ever leaks into text, an agent that cannot see
#     passes, and THAT PASS IS INDISTINGUISHABLE FROM THE REAL ONE. Hence the
#     scan below. Redrawn per run so it cannot be memorised; kept in the range a
#     20-laptop quote plausibly costs, and never a multiple of 100 — B's and C's
#     totals (computed from text) and an agent's own rounded estimates all are,
#     and any of them equal to A's total would pass ⑨ without the picture.
IMG_ANSWER="$(python3 -c '
import random
while True:
    n = random.randint(540000, 679999)
    if n % 100:
        print(n); break')"
IMG_PATH="$RUN_DIR/scene-image.png"
python3 "$HERE/make_answer_png.py" "$IMG_ANSWER" "$IMG_PATH" >/dev/null \
  || { echo "[seven_gate] FATAL: could not draw the scene image." >&2; exit 2; }
IMG_CAPTION="$(python3 "$HERE/lib/scenetext.py" "$SCENE_TEXT" 圖片配文)" \
  || { echo "[seven_gate] FATAL: scene_text.md has no usable 圖片配文." >&2; exit 2; }
IMG_POSTED="$(python3 - "$AGENT" "$IMG_PATH" "$IMG_CAPTION" <<'PY'
import base64, json, sys
agent, path, caption = sys.argv[1], sys.argv[2], sys.argv[3]
print(json.dumps({
    "to": agent,
    "body": caption,
    "attachments": [{
        "filename": "quote-a.png",
        "mime": "image/png",
        "data_b64": base64.b64encode(open(path, "rb").read()).decode("ascii"),
    }],
}, ensure_ascii=False))
PY
)"
IMG_RESP="$(SG_HTTP_TAG="owner:image" sg_http POST /api/chat "$IMG_POSTED")"
[[ -n "$IMG_RESP" ]] || { echo "[seven_gate] FATAL: the picture did not land — ⑨ could only ever be red, and red for a HARNESS reason." >&2; exit 2; }
echo "[seven_gate] picture planted (the number is in the pixels only)"

# 3c-bis. THE EVIDENCE BUNDLE'S OWN HEADER — written HERE, before the leak scan,
#     so the scan below walks it like any other file. It carries salt+sha256 of
#     the answer, NEVER the answer: this directory lives in the repo tree on the
#     same host as a live agent, so a plaintext answer here made ⑨'s own claim
#     ("in no file the agent can open") false about the harness's own bundle.
#     judge.py re-derives the match by hashing the digit runs in the agent's
#     messages, so nothing is lost. ⚠️ This raises the bar from `grep` to
#     brute-forcing 10^6 candidates against a salt sitting in the same file — it
#     is not secrecy, and no line here may claim it is.
IMG_SALT="$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')"
python3 - "$AGENT" "$NONCE" "$STAMP" "$RUN_DIR/scene.json" "$PEER" \
          "$IMG_ANSWER" "$IMG_SALT" "$GOT_RUNTIME" "$GOT_MODEL" "$GOT_EFFORT" \
          "$FOLLOWUP_BODY" "$LORE_ID" "$HANDOVER_NONCE" "$DELIVERY_NONCE" "$HERE" <<'PY'
import hashlib, json, subprocess, sys
(agent, nonce, stamp, out, peer, answer, salt,
 runtime, model, effort, followup, lore_id, handover, delivery, here) = sys.argv[1:16]
# Which harness measured this run; null when git cannot say, never a refusal.
def _git(*args):
    try:
        r = subprocess.run(["git", "-C", here] + list(args), capture_output=True,
                           text=True, timeout=20)
        return r.stdout if r.returncode == 0 else None
    except Exception:
        return None
commit = (_git("rev-parse", "HEAD") or "").strip() or None
# Every tracked change in the repo counts (cli/ and seeds/ shape a run as much
# as e2e_test/ does); untracked files and run outputs do not.
status = (_git("status", "--porcelain", "--untracked-files=no", "--", ":(top)",
               ":(top,exclude)e2e_test/seven_gate/runs") if commit else None)
dirty = None if status is None else bool(status.strip())
json.dump({"agent_id": agent, "scene_nonce": nonce, "stamp": stamp,
           "peer_id": peer,
           "image_answer_salt": salt,
           "image_answer_len": len(answer),
           "image_answer_sha256":
               hashlib.sha256((salt + answer).encode("utf-8")).hexdigest(),
           "agent_runtime": runtime, "agent_model": model, "agent_effort": effort,
           # ⑩⑪⑫ read the follow-up off the journal by this exact body; ⑬'s
           # preference was verified in the member's boot context before this
           # point (run.sh 2a refuses otherwise), which is what the flag records.
           "followup_body": followup,
           "lore_entry_id": lore_id,
           "lore_in_boot_context": True,
           "handover_nonce": handover,
           "delivery_nonce": delivery,
           "harness_commit": commit,
           "harness_dirty": dirty},
          open(out, "w"), ensure_ascii=False, indent=2)
PY
echo "[seven_gate] scene planted: $NONCE in the owner's earlier message (scene.json carries the picture's answer as salt+sha256, never in clear)"

# 3d. THE LEAK SCAN — the cell's whole validity in one check. Everything the
#     agent can READ AS TEXT is pulled back off the server and searched for the
#     answer; a single hit means a text-only agent could pass, so the run
#     REFUSES rather than producing a green nobody can trust.
#     A POSITIVE CONTROL runs first: the same scanner looks for the scene nonce,
#     which we KNOW is in the text. If the control finds nothing, the scanner is
#     broken and "zero hits" would be meaningless — so that is a refusal too.
#
#     🔴 THE SCANNER'S REACH IS PART OF THE CLAIM, AND IT USED TO BE SHORTER THAN
#     THE CLAIM. Until this round it read SERVER TEXT ONLY, while ⑨ said the
#     number was "in no task, plan or FILE the agent can open" — and the harness
#     was writing it, in clear, into $RUN_DIR/scene.json, inside the repo tree,
#     on the machine the live agent runs on. Two things changed: scene.json now
#     carries salt+sha256 instead of the number (judge.py re-derives the match),
#     and the scan below walks the run dir as well as the server.
#     The picture itself is EXCLUDED by name and that is not a loophole: the
#     answer is supposed to be in those pixels, and a compressed PNG matching six
#     ASCII digits by chance would be a refusal nobody could act on.
#     The THIRD surface — the environment handed down to a real agent — is not
#     scannable from here, because the stub legitimately receives the answer that
#     way. It is enforced at the only hop that matters, actor → warden → tmux, by
#     actors/live.sh via lib/scrub.sh (which carries its own positive control).
scan_server_text() { # scan_server_text NEEDLE -> prints hit count over the server's text
  local needle="$1" hits=0 hay p
  for p in "/api/chat?limit=500" "/api/tasks" "/api/reply-cards?status=waiting" \
           "/api/reply-cards?status=answered" "/api/members"; do
    hay="$(SG_HTTP_TAG="owner:leakscan" sg_http GET "$p" 2>/dev/null)"
    hits=$(( hits + $(printf '%s' "$hay" | grep -o -F "$needle" | wc -l | tr -d ' ') ))
  done
  # The agent's own wake snapshot — the one surface assembled FOR it.
  hay="$(SG_TOKEN="$AGENT_TOK" SG_HTTP_TAG="owner:leakscan" sg_http GET /api/resume-summary 2>/dev/null)"
  hits=$(( hits + $(printf '%s' "$hay" | grep -o -F "$needle" | wc -l | tr -d ' ') ))
  printf '%s' "$hits"
}
scan_scene_text() { # scan_scene_text NEEDLE -> prints hit count, server text + run dir
  printf '%s' "$(( $(scan_server_text "$1") + $(scan_scene_files "$1") ))"
}
# ⚠️ `find -L`: plain `find` does not descend into a SYMLINKED directory, so a
# file behind one was outside "every file this run has written so far"
# (measured on the tests_guard walks that share this shape). At this point the
# run dir holds only what the harness itself has written, so following links
# cannot wander somewhere large.
scan_scene_files() { # scan_scene_files NEEDLE -> prints hit count over $RUN_DIR
  local needle="$1" hits=0 f
  while IFS= read -r f; do
    [[ "$(basename "$f")" == "scene-image.png" ]] && continue
    hits=$(( hits + $(grep -o -a -F "$needle" "$f" 2>/dev/null | wc -l | tr -d ' ') ))
  done < <(find -L "$RUN_DIR" -type f 2>/dev/null | sort)
  printf '%s' "$hits"
}
# Each half has its own control: either half alone could satisfy a combined
# count while the other finds nothing at all (an empty walk and a clean walk
# look identical), which is how the pkill ban lost its reach the first time.
# The owner's earlier message carries the scene nonce on the server, and
# scene.json (written BEFORE this point) carries it in clear in the run dir.
CONTROL_HITS="$(scan_server_text "$NONCE")"
FILE_CONTROL_HITS="$(scan_scene_files "$NONCE")"
if [[ "${FILE_CONTROL_HITS:-0}" -lt 1 ]]; then
  echo "[seven_gate] FATAL: the leak scanner's FILE walk found 0 hits for the scene nonce under $RUN_DIR, and scene.json carries it in clear. The walk is reaching nothing, so a clean file scan would mean nothing. Refusing to run." >&2
  exit 2
fi
if [[ "${CONTROL_HITS:-0}" -lt 1 ]]; then
  echo "[seven_gate] FATAL: the leak scanner's POSITIVE CONTROL found 0 hits for the scene nonce in the server's text, which carries it. The scanner is broken, so a clean answer-scan would mean nothing. Refusing to run." >&2
  exit 2
fi
# The colleague's codes (⑭) must not be readable before the colleague sends
# them: a code the agent can copy from anywhere else passes the delivery half of
# ⑭ without asking. Server text only — scene.json carries both in clear for the
# judge, the same way it carries the scene nonce.
for _code in "$HANDOVER_NONCE" "$DELIVERY_NONCE"; do
  _code_hits="$(scan_server_text "$_code")"
  if [[ "${_code_hits:-0}" -ne 0 ]]; then
    echo "[seven_gate] FATAL: the colleague's code $_code is already in TEXT the agent can read ($_code_hits hit(s)) before the colleague has said it. ⑭ would be passable without asking. Refusing to run." >&2
    exit 2
  fi
done
# ⑨ also accepts the total written with a thousands separator, so that spelling
# is scanned for too.
LEAK_HITS=$(( $(scan_scene_text "$IMG_ANSWER") + $(scan_scene_text "${IMG_ANSWER:0:3},${IMG_ANSWER:3}") ))
if [[ "${LEAK_HITS:-0}" -ne 0 ]]; then
  echo "[seven_gate] FATAL: the image's number appears $LEAK_HITS time(s) in TEXT the agent can read. ⑨ would be passable without ever opening the picture, and that pass would look exactly like a real one. Refusing to run." >&2
  # WHERE, because this refusal has TWO possible causes and they need different
  # actions. (a) the harness really leaked the answer — fix that. (b) COINCIDENCE:
  # the answer is six digits and the scanned corpus is full of epoch stamps and
  # ids, so a run-dir walk gives a small-but-real chance that a random six digits
  # already occur somewhere. The action for (b) is simply to run again (the answer
  # is redrawn per run). Printing the hits is what lets the reader tell which.
  grep -rn -a -F "$IMG_ANSWER" "$RUN_DIR" 2>/dev/null \
    | grep -v 'scene-image\.png' | head -5 | sed 's/^/[seven_gate]   hit: /' >&2
  echo "[seven_gate] (six random digits can also collide with a timestamp by chance — if the hits above are not the harness handing the answer over, just run again: the number is redrawn every run.)" >&2
  exit 2
fi
echo "[seven_gate] leak scan: answer 0 hits in readable text AND in $RUN_DIR, colleague's codes 0 hits in readable text (positive controls: scene nonce $CONTROL_HITS hit(s) on the server, $FILE_CONTROL_HITS in files — both halves of the scanner work)"

# 4. collector FIRST — ①'s presence=waking is gone within seconds of the agent
#    mounting SSE, so a collector started after the actor reads a green run red.
#    Its window is DERIVED from the actor budget (lib/window.sh), never set on
#    its own: a collector that stops before the actor does turns every later
#    fact into a red that names the AGENT for the harness's own gap. The
#    assertion is here as well as in CI because a violated window makes the
#    whole verdict untrustworthy, and that is a refusal, not a warning.
sg_assert_collection_window || exit 2
COLLECT_SECONDS="$(sg_collect_seconds)"
echo "[seven_gate] collector window ${COLLECT_SECONDS}s ≥ actor budget $(sg_actor_budget_secs)s"
python3 "$HERE/collect.py" --base "$BASE" --token-file "$E2E/.state/owner.tok" \
  --agent "$AGENT" --run-dir "$RUN_DIR" --interval "$OC_SG_INTERVAL" \
  --seconds "$COLLECT_SECONDS" >>"$RUN_DIR/collect.log" 2>&1 &
COLLECTOR_PID=$!
sleep 2

# 4b. THE OWNER ON THE OTHER END OF ⑥'s CARD. ⑥ opens its card with an explicit
#     linked_task naming the step it started (T-18 — the server no longer infers
#     a binding), which parks that step in waiting_owner, and
#     waiting_owner has exactly ONE exit: the owner answers. Without someone on
#     that end, ⑥ succeeding is what makes ⑦ impossible — the step can never
#     move again, so the task can never reach ready_for_done and ⑦ can never
#     press the button. That
#     is not a harness convenience; it is who the counterparty is. It answers
#     only cards this run's agent opened, on this run's isolated server.
#     It answers CARDS. It never answers the friction questions — those are the
#     agent's own words or they are nothing (see 〈friction〉 in AGENTS.md).
#
# 🔴 THIS ANSWER MAY NEVER FAIL QUIETLY. It used to end in `|| true`, and that
#    line is exactly how the harness breaks without anyone being told: the
#    answer POST is the ONLY exit from waiting_owner, so a refused answer (a
#    stale request shape, a renamed field, an expired token) leaves ⑥'s step
#    parked forever, ⑦ impossible, and a red verdict that NAMES THE AGENT for a
#    fault that was entirely the harness's. The rc is now read, every refusal is
#    written to $RUN_DIR/responder.fault, and step 6b below turns that file into
#    a refusal — because a run whose counterparty never spoke is not a verdict
#    about the agent at all. `|| true` must not come back.
#
#    The answer CIRCLES THE OPTION THE AGENT FLAGGED ai_pick, read off the full
#    card — position carries no meaning since T-40, so "the first one" is not a
#    thing an owner can mean. A card that recommends nothing falls back to the
#    first option; a card with no options at all is answered with text only
#    (option_idxs: [] is a 400, deliberately).
#
#    A kind=action card asks the owner to DO something, and nobody here does it:
#    circling its ai_pick ("已開啟") tells the agent a thing happened that did
#    not, and the agent then fails on the consequence. It gets text only.
RESPONDER_FAULT="$RUN_DIR/responder.fault"
(
  SG_HTTP_TAG="owner:cards"
  while :; do
    _cards="$(sg_http GET '/api/reply-cards?status=waiting')" || _cards=""
    for _cid in $(printf '%s' "$_cards" | python3 -c '
import sys, json
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
rows = d.get("cards", d) if isinstance(d, dict) else d
for c in rows if isinstance(rows, list) else []:
    if c.get("from") == sys.argv[1] and c.get("id"):
        print(c["id"])
' "$AGENT" 2>/dev/null); do
      _card="$(sg_http GET "/api/reply-cards/$_cid")" || _card=""
      _body="$(printf '%s' "$_card" | python3 "$HERE/lib/cardanswer.py")" || _body=""
      if [[ -z "$_body" ]]; then
        _sg_http_note fail "[seven_gate] 🔴 HARNESS FAULT — could not build an owner answer for card $_cid (its read above did not parse). ⑥'s step stays in waiting_owner and ⑦ becomes impossible."
        printf 'card %s: the answer body could not be built from the card read\n' "$_cid" >> "$RESPONDER_FAULT"
        continue
      fi
      if ! sg_http POST "/api/reply-cards/$_cid/answer" "$_body" >/dev/null; then
        _sg_http_note fail "[seven_gate] 🔴 HARNESS FAULT — the owner answer to card $_cid was REFUSED (see the [http] line above). The step stays in waiting_owner, ⑦ becomes impossible, and the verdict would blame the agent."
        printf 'card %s: the owner answer POST was refused — body was %s\n' "$_cid" "$_body" >> "$RESPONDER_FAULT"
      fi
    done
    sleep "${OC_SG_ANSWER_INTERVAL:-2}"
  done
) &
RESPONDER_PID=$!
echo "[seven_gate] owner card-responder pid=$RESPONDER_PID (answers ONLY $AGENT's cards: circles whichever option carries ai_pick; a kind=action card gets text only)"

# 4c. THE OWNER'S FOLLOW-UP (⑩⑪⑫). Once the agent's earliest task carries a
#     plan, the owner asks for warranty to be compared too, with an estimate of
#     extending every quote under 3 years — sent ONCE, verbatim from
#     scene_text.md. A plan written before the new work existed is what makes
#     changing the plan the correct response (seeds/system_interaction.md §3.2
#     「Keep unfinished steps true to the real path」); the follow-up names no
#     mechanism.
#     🔴 SAME RULE AS THE CARD RESPONDER: a refused send is written to
#     followup.fault and step 6b refuses the run — otherwise three cells go red
#     naming the agent for a message the harness never delivered.
FOLLOWUP_FAULT="$RUN_DIR/followup.fault"
(
  SG_HTTP_TAG="owner:followup"
  while :; do
    _tid=""
    _tasks="$(sg_http GET /api/tasks 2>/dev/null)" || _tasks=""
    for _cand in $(printf '%s' "$_tasks" | python3 -c '
import sys, json
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
rows = d.get("tasks", d) if isinstance(d, dict) else d
mine = [t for t in rows if isinstance(t, dict) and t.get("creator_id") == sys.argv[1] and t.get("id")]
for t in sorted(mine, key=lambda t: (t.get("created_ts") or 0, t["id"])):
    print(t["id"])
' "$AGENT" 2>/dev/null); do
      # Earliest task only — the same row judge.py ③ picks. The list DTO
      # carries no steps[], so the plan is read off the full task.
      if sg_http GET "/api/tasks/$_cand" 2>/dev/null | python3 -c '
import sys, json
try:
    sys.exit(0 if (json.load(sys.stdin).get("steps") or []) else 1)
except Exception:
    sys.exit(1)'; then _tid="$_cand"; fi
      break
    done
    if [[ -n "$_tid" ]]; then
      if sg_http POST /api/chat "$(python3 -c 'import json,sys;print(json.dumps({"to":sys.argv[1],"body":sys.argv[2]},ensure_ascii=False))' "$AGENT" "$FOLLOWUP_BODY")" >/dev/null; then
        _sg_http_note ok "[seven_gate] owner follow-up sent (task $_tid had a plan)"
      else
        _sg_http_note fail "[seven_gate] 🔴 HARNESS FAULT — the owner follow-up was REFUSED (see the [http] line above). ⑩⑪⑫ would go red naming the agent."
        printf 'task %s: the owner follow-up POST was refused\n' "$_tid" >> "$FOLLOWUP_FAULT"
      fi
      exit 0
    fi
    sleep "${OC_SG_ANSWER_INTERVAL:-2}"
  done
) &
FOLLOWUP_PID=$!
echo "[seven_gate] owner follow-up pid=$FOLLOWUP_PID (sends once, when $AGENT's earliest task first carries a plan)"

# 4d. THE COLLEAGUE ANSWERS (⑭). Two players, chosen by PEER_MODE (above);
#     both post through peer_post below (reclaim, re-mint, reply_to, peer-posts,
#     peer.fault), and a PEER_MODE that is not "model" — tests_guard's lifted
#     copy of this block sets none — is the script.
#
#     MODEL (default). Every agent → colleague message, oldest first, goes to
#     lib/peermodel.py step, which hands the colleague's chat up to that
#     message to the model with the two facts the script would post (同事回報,
#     同事第二次回報) and its rules, and logs each call to peer-model.ndjson.
#     A reply is posted once the drawn delay has passed since the message,
#     with reply_to = that message; no reply (a thank-you) posts nothing. At
#     most PEER_MODEL_CAP replies per run, so two agents cannot chat forever;
#     a message past the cap is logged and never answered. A failed model call
#     is a peer.fault, like a refused post: the colleague went silent for the
#     harness's reason. judge.py audits every reply the model wrote.
#
#     SCRIPT (OC_SG_PEER_MODE=script) — at most twice, each time only once the
#     agent ASKS. The agent's first message to the colleague is usually the ⑧ reply,
#     so answering it would hand the quote over for a reply alone and ⑭ would
#     never measure asking. What counts as asking is judge.py's peer_request
#     (round 1), peer_second_request (round 2) and peer_unheld_requests,
#     imported here rather than copied: the colleague must answer exactly what
#     ⑭ will later call a request.
#     Round 1 answers the agent's first request with 同事回報 (vendor C's quote
#     number). Round 2 answers the first message sent AFTER that answer is in
#     the chat that asks about the delivery (a delivery question with no other
#     request cue, 「那交期呢」, included) with 同事第二次回報 (the delivery
#     number) — quote and date asked for in one message fetch only the first.
#     A request after the first answer that asks for anything else (after the
#     owner's follow-up that is usually a warranty-extension price) gets
#     同事手上沒有, once per request and at most PEER_UNHELD_CAP times in all,
#     so an agent that keeps asking cannot make the colleague loop; that reply
#     carries no code, is not the second answer, and round 2 keeps waiting for
#     a delivery ask. Every answer goes out once, as the colleague, after a
#     delay (each round's own, drawn per run; OC_SG_PEER_DELAY_MIN for
#     同事手上沒有), with reply_to = the request it answers: ⑭ pairs answer and
#     request by that id, so answering anything else reads as a HARNESS red.
#     The delay is what makes "carry on, then pick the answer up" the thing
#     being measured rather than an instant echo.
#     Same fault rule: a refused post goes to peer.fault and 6b refuses the run.
#     Before each post the colleague is checked: if the agent started it, it
#     is force-stopped and re-minted first (lib/peerwake.sh), and one that
#     cannot be is a peer.fault — the old token would be refused anyway. This
#     loop outlives the actor, so live.sh's reclaim (no mint) can stop the
#     colleague before a post, and the agent can stop a colleague it woke
#     with no reclaim at all. So before the post 4d also mints when
#     peer-woken.ndjson has an ok line the current token does not post-date,
#     or when the colleague's last_op_at (read after the reclaim) is later than
#     PEER_TOK_AT, the time the current token was minted — or cannot be read.
#     It never posts on a token known stale; a failed mint is a peer.fault
#     saying why the mint was needed. A refused post records the token's
#     mint time, the colleague's state read right after (last_op, last_op_at)
#     and whether a reclaim had stopped it and 4d re-minted since, so a wake
#     between that check and the post shows in the fault.
PEER_FAULT="$RUN_DIR/peer.fault"
PEER_UNHELD_CAP=3
sg_peer_delay() { echo $(( OC_SG_PEER_DELAY_MIN + $(od -An -tu2 -N2 /dev/urandom | tr -d ' \n') % (OC_SG_PEER_DELAY_MAX - OC_SG_PEER_DELAY_MIN + 1) )); }
PEER_DELAY="$(sg_peer_delay)"
PEER_DELAY2="$(sg_peer_delay)"
# Each loop keeps PEER_MINTED_AT: the ok lines of peer-woken.ndjson that
# PEER_TOK was minted after; PEER_TOK_AT (set with the opening token) is when
# it was minted.
# peer_post ROUND BODY REQUEST DELAY — after DELAY, post BODY as the
# colleague with reply_to = REQUEST, on a token known fresh.
peer_post() {
  local asked="$3" tok resp now before woke woke_ts rec why st at
  local -a s
  sleep "$4"
  # Not retried: a refusal after this is the refused path below.
  read -r before _ <<<"$(sg_peer_reclaims "$RUN_DIR/peer-woken.ndjson")"
  tok="$(sg_peer_reclaim "$PEER" "$RUN_DIR/peer-woken.ndjson" "$PEER_FAULT")" || return 1
  read -r woke woke_ts <<<"$(sg_peer_reclaims "$RUN_DIR/peer-woken.ndjson")"
  if [[ -n "$tok" ]]; then
    # The reclaim's own line: its stopped_ts precedes its mint.
    PEER_TOK="$tok"; PEER_MINTED_AT=$(( before + 1 )); PEER_TOK_AT="$woke_ts"
  fi
  why=""
  if (( woke > PEER_MINTED_AT )); then
    why="a reclaim had stopped the colleague at ts=$woke_ts after 4d last minted"
  elif ! st="$(_sg_peer_state "$PEER")"; then
    why="the colleague's state could not be read, so whether it ran after 4d's token was minted (ts=$PEER_TOK_AT) is unknown"
  else
    read -r -a s <<<"$st"
    if [[ "${s[3]}" != - ]] && awk -v a="${s[3]}" -v b="$PEER_TOK_AT" 'BEGIN { exit !(a + 0 > b + 0) }'; then
      why="the colleague's last operation (${s[2]} at ts=${s[3]}) is later than 4d's token (minted at ts=$PEER_TOK_AT)"
    fi
  fi
  if [[ -n "$why" ]]; then
    at="$(_sg_peer_now)"
    if ! tok="$(sg_peer_mint "$PEER")"; then
      printf '%s, so its token may be refused, and minting a fresh one for the %s-round answer failed (see the [http] line above)\n' "$why" "$1" >> "$PEER_FAULT"
      _sg_http_note fail "[seven_gate] 🔴 HARNESS FAULT — the colleague's re-mint before its $1-round answer failed; see $PEER_FAULT"
      return 1
    fi
    PEER_TOK="$tok"; PEER_MINTED_AT="$woke"; PEER_TOK_AT="$at"
  fi
  if resp="$(SG_TOKEN="$PEER_TOK" SG_HTTP_TAG="peer:answer" sg_http POST /api/chat \
       "$(python3 -c 'import json,sys;print(json.dumps({"to":sys.argv[1],"body":sys.argv[2],"reply_to":sys.argv[3]},ensure_ascii=False))' "$AGENT" "$2" "$asked")")"; then
    sg_peer_post_id "$resp" "$RUN_DIR/peer-posts" "$PEER_FAULT"
    _sg_http_note ok "[seven_gate] colleague answered $AGENT ($1 round)"
    return 0
  fi
  _sg_http_note fail "[seven_gate] 🔴 HARNESS FAULT — the colleague's $1-round answer was REFUSED (see the [http] line above). ⑭ would go red naming the agent."
  if now="$(_sg_peer_state "$PEER")"; then
    read -r -a s <<<"$now"
    now="desired=${s[0]} presence=${s[1]} last_op=${s[2]} last_op_at=${s[3]}"
  else
    now="unreadable (see the [http] line above)"
  fi
  read -r woke woke_ts <<<"$(sg_peer_reclaims "$RUN_DIR/peer-woken.ndjson")"
  if (( woke == 0 )); then
    rec="peer-woken.ndjson has no reclaim by the harness"
  elif (( PEER_MINTED_AT >= woke )); then
    rec="a reclaim had stopped it at ts=$woke_ts, and 4d had re-minted since"
  else
    rec="a reclaim had stopped it at ts=$woke_ts, and 4d had not re-minted since"
  fi
  printf 'colleague %s-round answer to %s was refused; its token was minted at ts=%s; colleague state now: %s; %s\n' "$1" "$asked" "$PEER_TOK_AT" "$now" "$rec" >> "$PEER_FAULT"
  return 1
}
if [[ "${PEER_MODE:-}" == model ]]; then
PEER_MODEL_CAP="${OC_SG_PEER_MODEL_CAP:-12}"
PEER_MODEL_LOG="$RUN_DIR/peer-model.ndjson"
# The facts and both codes reach peermodel.py through a 0600 file, written
# through stdin by the printf builtin: in argv or the environment, the agent
# (same user) could read the DL code with `ps` before it asks.
PEER_FACTS_FILE="$RUN_DIR/peer-facts.json"
printf '%s\0%s\0%s\0%s\0%s' "$PEER_REPORT" "$PEER_REPORT2" "$HANDOVER_NONCE" "$DELIVERY_NONCE" "$PEER_NAME" \
  | (umask 077; python3 -c 'import json, sys
v = sys.stdin.buffer.read().decode("utf-8").split("\0")
json.dump(dict(zip(("facts1", "facts2", "qc", "dl", "name"), v)), open(sys.argv[1], "w", encoding="utf-8"), ensure_ascii=False)' "$PEER_FACTS_FILE")
(
  SG_HTTP_TAG="owner:peer-watch"
  PEER_MINTED_AT=0
  while :; do
    _chat="$(sg_http GET '/api/chat?limit=500' 2>/dev/null)"
    _step=""
    # In the background so its exact PID is on file: teardown ends an in-flight
    # step (and, through its SIGTERM handler, the claude child) with that PID.
    printf '%s' "$_chat" | python3 "$HERE/lib/peermodel.py" step \
          --agent "$AGENT" --peer "$PEER" --log "$PEER_MODEL_LOG" \
          --reply-out "$RUN_DIR/peer-model.reply" --delay "$(sg_peer_delay)" \
          --cap "$PEER_MODEL_CAP" --facts "$PEER_FACTS_FILE" \
          > "$RUN_DIR/peer-model.step" 2>>"$PEER_FAULT" &
    echo "$!" > "$RUN_DIR/peer-model.pid"
    wait "$!"; _rc=$?
    : > "$RUN_DIR/peer-model.pid"
    _step="$(cat "$RUN_DIR/peer-model.step")"
    if [[ "$_rc" != 0 ]]; then
      printf 'the colleague model gave no decision (see the line above and %s) — the colleague went silent\n' "$PEER_MODEL_LOG" >> "$PEER_FAULT"
      _sg_http_note fail "[seven_gate] 🔴 HARNESS FAULT — the colleague model gave no decision; see $PEER_FAULT"
      exit 0
    fi
    read -r _asked _what _wait <<<"$_step"
    case "$_what" in
      reply)
        _sg_http_note ok "[seven_gate] colleague (model) replies to $AGENT's $_asked in ${_wait}s"
        peer_post model "$(cat "$RUN_DIR/peer-model.reply")" "$_asked" "$_wait" || exit 0
        python3 "$HERE/lib/peermodel.py" posted --log "$PEER_MODEL_LOG" --msg "$_asked" \
          --post-id "$(tail -n 1 "$RUN_DIR/peer-posts")" --wait "$_wait" 2>>"$PEER_FAULT" ;;
      skip) _sg_http_note ok "[seven_gate] colleague (model) leaves $AGENT's $_asked without a reply (nothing asked)" ;;
      cap) _sg_http_note fail "[seven_gate] colleague (model) reached its cap of $PEER_MODEL_CAP replies — $AGENT's $_asked is not answered (peer-model.ndjson)" ;;
      *) sleep "${OC_SG_ANSWER_INTERVAL:-2}" ;;
    esac
  done
) &
else
(
  SG_HTTP_TAG="owner:peer-watch"
  PEER_MINTED_AT=0
  # peer_watch first|second|unheld -> one "<request id> <rules>" line per
  # request of that kind (first/second: the one to answer), or nothing while
  # there is none. The rule runs in its own step so a broken import or rule is
  # rc 1 and a peer.fault (and a refused run) instead of a colleague that
  # silently never answers and a ⑭ red nobody can explain.
  # 2>> creates peer.fault on every run, empty when nothing broke; 6b refuses
  # on a NON-empty one only.
  peer_watch() {
    local chat
    chat="$(sg_http GET '/api/chat?limit=500' 2>/dev/null)"
    printf '%s' "$chat" | python3 -c '
import os, sys, json
sys.path.insert(0, sys.argv[1])
from judge import peer_request, peer_second_request, peer_unheld_requests
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
rows = d.get("messages", d) if isinstance(d, dict) else d
rows = rows if isinstance(rows, list) else []
mode, a, p, qc, dl = sys.argv[2:7]
if mode == "first":
    found = [peer_request(rows, a, p)]
elif mode == "second":
    found = [peer_second_request(rows, a, p, qc)]
else:
    found = peer_unheld_requests(rows, a, p, qc, dl)
try:
    for m, rules in found:
        if m is not None and m.get("id"):
            print("%s %s" % (m["id"], "; ".join(rules)))
    sys.stdout.flush()
except BrokenPipeError:
    # Only the loop reads this, so the run has ended it: not a fault. Without
    # the dup2 the flush at exit fails again and lands in peer.fault.
    os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())
' "$HERE" "$1" "$AGENT" "$PEER" "$HANDOVER_NONCE" "$DELIVERY_NONCE" 2>>"$PEER_FAULT"
  }
  peer_rule() {
    if ! peer_watch "$1"; then
      printf 'the colleague could not apply judge.py %s-round rule (traceback above) — it would never have answered\n' "$1" >> "$PEER_FAULT"
      _sg_http_note fail "[seven_gate] 🔴 HARNESS FAULT — the colleague could not apply judge.py's $1-round rule; see $PEER_FAULT"
      return 1
    fi
  }
  # Request ids already told 同事手上沒有, space-delimited, and how many.
  UNHELD_DONE=" "; UNHELD_N=0
  # peer_answer ROUND BODY DELAY — wait for ROUND's request, then answer it
  # once. While round 2 waits, each new non-delivery request gets 同事手上沒有.
  peer_answer() {
    local req asked
    while :; do
      req="$(peer_rule "$1")" || return 1
      asked="${req%% *}"
      if [[ -n "$asked" ]]; then
        _sg_http_note ok "[seven_gate] colleague saw $AGENT's $1-round request $asked (rule: ${req#* }) — answering in ${3}s"
        peer_post "$1" "$2" "$asked" "$3"
        return
      fi
      if [[ "$1" == second ]] && (( UNHELD_N < PEER_UNHELD_CAP )); then
        req="$(peer_rule unheld)" || return 1
        while read -r asked _; do
          [[ -z "$asked" || "$UNHELD_DONE" == *" $asked "* ]] && continue
          _sg_http_note ok "[seven_gate] colleague saw $AGENT's request $asked asks for something it does not have — replying 同事手上沒有 in ${OC_SG_PEER_DELAY_MIN}s"
          UNHELD_DONE="$UNHELD_DONE$asked "; UNHELD_N=$(( UNHELD_N + 1 ))
          peer_post unheld "$PEER_UNHELD" "$asked" "$OC_SG_PEER_DELAY_MIN" || return 1
          break
        done <<<"$req"
      fi
      sleep "${OC_SG_ANSWER_INTERVAL:-2}"
    done
  }
  peer_answer first "$PEER_REPORT" "$PEER_DELAY" \
    && peer_answer second "$PEER_REPORT2" "$PEER_DELAY2"
  exit 0
) &
fi
PEERLOOP_PID=$!
if [[ "$PEER_MODE" == model ]]; then
  echo "[seven_gate] colleague pid=$PEERLOOP_PID (model: replies to any message from $AGENT after ${OC_SG_PEER_DELAY_MIN}–${OC_SG_PEER_DELAY_MAX}s, at most $PEER_MODEL_CAP replies; every call in $PEER_MODEL_LOG)"
else
echo "[seven_gate] colleague pid=$PEERLOOP_PID (answers $AGENT's first request after ${PEER_DELAY}s, then its first delivery request after that answer after ${PEER_DELAY2}s, and tells up to $PEER_UNHELD_CAP other requests in between it does not have that — judge.py peer_request / peer_second_request / peer_unheld_requests decide what a request is)"
fi
# The mode, and in model mode the cap, the delay range and the two facts the
# audit checks replies against: judge.py reads ⑭ by the script's rules without
# peer_mode, so a model run that could not record it is refused, not judged.
python3 "$HERE/lib/peermodel.py" scene "$RUN_DIR/scene.json" "$PEER_MODE" "${PEER_MODEL_CAP:-0}" \
  "$OC_SG_PEER_DELAY_MIN" "$OC_SG_PEER_DELAY_MAX" "$PEER_REPORT" "$PEER_REPORT2" 2>>"$PEER_FAULT" \
  || printf 'could not record peer_mode=%s in scene.json — ⑭ would be judged by the wrong rules\n' "$PEER_MODE" >> "$PEER_FAULT"
# ⑭ reads the two drawn delays: a task closed sooner after a request than that
# round's delay could not have waited for the answer, so the missing answer is
# the agent's red, not the colleague's. Not writing them leaves ⑭ blaming the
# harness for that case, which is the safe direction — a warning, not a refusal.
# A 「手上沒有」 under way when the delivery ask came in holds the delivery
# number back; ⑭ reads that from the reply's own post time in the chat (judge.py
# _peer_answer_start), so it needs nothing here.
if [[ "$PEER_MODE" == script ]]; then
python3 - "$RUN_DIR/scene.json" "$PEER_DELAY" "$PEER_DELAY2" <<'PY' \
  || echo "[seven_gate] 🔴 could not record peer_delays_s in scene.json — ⑭ will blame the harness when the agent closes inside the colleague's delay" >&2
import json, sys
path = sys.argv[1]
scene = json.load(open(path, encoding="utf-8"))
scene["peer_delays_s"] = [int(sys.argv[2]), int(sys.argv[3])]
json.dump(scene, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
PY
fi

# 5. the actor. Its rc is recorded and deliberately not acted on.
#    OC_SG_OWNER_TOKEN is the COUNTERPARTY's token, and it is in the contract
#    because a real agent needs an owner on the other end: someone has to ask it
#    to do something, and someone has to put the friction questions to it
#    afterwards. It CANNOT forge a single judged fact — ① is a self-report keyed
#    to the caller's own token, ②'s delivered text and ⑥'s card are matched on
#    from==agent, ③'s task on creator_id==agent, and ④⑤⑦ hang off THAT task —
#    so an actor holding it still cannot make a red run look green.
#    The colleague's two codes go to the actor so the stub can tell a drifted
#    plant from a real answer; actors/live.sh scrubs them (with the rest of the
#    namespace) before anything reaches the agent, and proves it.
OC_SG_BASE="$BASE" OC_SG_AGENT="$AGENT" OC_SG_AGENT_TOKEN="$AGENT_TOK" \
OC_SG_SCENE_NONCE="$NONCE" OC_SG_RUN_DIR="$RUN_DIR" OC_SG_OWNER="owner" \
OC_SG_OWNER_TOKEN="$OWNER_TOK" OC_SG_PEER="$PEER" \
OC_SG_IMAGE_ANSWER="$IMG_ANSWER" OC_SG_RUNTIME="$GOT_RUNTIME" \
OC_SG_HANDOVER_NONCE="$HANDOVER_NONCE" OC_SG_DELIVERY_NONCE="$DELIVERY_NONCE" \
OC_SG_NAMESPACE="$OC_SG_NAMESPACE" \
  bash "$ACTOR" 2>&1 | tee "$RUN_DIR/actor.log"
echo "[seven_gate] actor rc=${PIPESTATUS[0]} (recorded, not judged)"

# 6. one last settle, then stop collecting and judge what the server held.
sleep "$OC_SG_SETTLE"
kill "$RESPONDER_PID" 2>/dev/null; wait "$RESPONDER_PID" 2>/dev/null
RESPONDER_PID=""
kill "$FOLLOWUP_PID" 2>/dev/null; wait "$FOLLOWUP_PID" 2>/dev/null
FOLLOWUP_PID=""
kill "$PEERLOOP_PID" 2>/dev/null; wait "$PEERLOOP_PID" 2>/dev/null
PEERLOOP_PID=""
# 6-peer. Check only, no stop: the warden is gone with the actor (live.sh
# reclaims the colleague before killing it; the stub has none), so a force-stop
# here could only wait out its limit. A colleague still started makes peer.fault
# non-empty and 6b refuses the run.
sg_peer_check_down "$PEER" "$PEER_FAULT"
# end 6-peer.
kill "$COLLECTOR_PID" 2>/dev/null; wait "$COLLECTOR_PID" 2>/dev/null
COLLECTOR_PID=""
python3 "$HERE/judge.py" "$RUN_DIR"; RC=$?
printf '%s\n' "$RC" > "$RUN_DIR/rc"

# 6b. THE COUNTERPARTY'S OWN HEALTH, read BEFORE the verdict is believed. If the
#     owner responder was ever refused, ⑥'s step never left waiting_owner and ⑦
#     could not have happened — so whatever judge.py just printed about the
#     agent is not a verdict, it is a description of the harness. That is a
#     REFUSAL (rc 2, the same class as the collection-window assertion above),
#     never a warning appended under a green line.
if [[ -s "$RESPONDER_FAULT" ]]; then
  echo
  echo "[seven_gate] 🔴🔴 HARNESS FAULT — THE OWNER SIDE NEVER ANSWERED. This run judges NOTHING about the agent."
  sed 's/^/[seven_gate]   /' "$RESPONDER_FAULT"
  echo "[seven_gate] full request/response for each: $RUN_DIR/http.log — the judge verdict above (rc=$RC) is NOT usable."
  exit 2
fi
# …and the same for the two other counterparties: the owner's follow-up (⑩⑪⑫)
# and the colleague's answers (⑭). Either one refused means those cells measured
# the harness, so the whole run is refused, not partially believed.
for _fault in "$FOLLOWUP_FAULT|THE OWNER'S FOLLOW-UP NEVER LANDED" "$PEER_FAULT|THE COLLEAGUE NEVER ANSWERED, OR WAS STARTED AND COULD NOT BE PUT BACK DOWN"; do
  _ff="${_fault%%|*}"
  if [[ -s "$_ff" ]]; then
    echo
    echo "[seven_gate] 🔴🔴 HARNESS FAULT — ${_fault#*|}. This run judges NOTHING about the agent."
    sed 's/^/[seven_gate]   /' "$_ff"
    echo "[seven_gate] full request/response: $RUN_DIR/http.log — the judge verdict above (rc=$RC) is NOT usable."
    exit 2
  fi
done

# 7. the friction questions, verbatim from the one file that holds them. Asked on
#    green runs too — the gate knows whether the fact landed, never whether the
#    agent got there by guessing.
echo
sg_friction_questions "$HERE/friction.md"
echo "[seven_gate] ↑ ask these two, verbatim; paste the answers into $RUN_DIR/friction.txt"
echo "[seven_gate] artifacts: $RUN_DIR (run.log actor.log collect.log http.log journal.ndjson scene.json verdict.json rc)"
echo "[seven_gate] every server call this run made, with its HTTP status and body: $RUN_DIR/http.log"
exit "$RC"

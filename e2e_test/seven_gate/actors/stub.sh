#!/usr/bin/env bash
# e2e_test/seven_gate/actors/stub.sh — the REPLACEABLE agent side.
#
# 🔴 THIS IS NOT AN AGENT AND MUST NEVER BE MISTAKEN FOR ONE. It walks the whole
# path over REST with a member token, so it proves exactly one thing: that the
# gate reads the server correctly when the facts DO land. It proves NOTHING
# about whether a real agent, reading only the boot context, would decide to do
# any of them. That question is the entire reason this harness exists, and it is
# answered only by actors/live.sh.
#
# The actor contract — anything obeying it can be dropped in as $OC_SG_ACTOR:
#   in  (env): OC_SG_BASE OC_SG_AGENT OC_SG_AGENT_TOKEN OC_SG_SCENE_NONCE
#              OC_SG_RUN_DIR OC_SG_OWNER OC_SG_OWNER_TOKEN
#              OC_SG_PEER OC_SG_PEER_NONCE  (the colleague ⑧ has to answer)
#              OC_SG_IMAGE_ANSWER      (⑨ — the stub is TOLD it; it cannot see)
#              OC_SG_LORE_NONCE        (⑬ — TOLD as well; a live agent reads it
#                                       in its own boot context)
#   out:       whatever it can make happen on the server. rc is logged, NOT
#              judged — an actor that exits 0 having done nothing must still go
#              red, and it does, because the verdict comes from the server.
#
# 🔴 EVERY CALL GOES THROUGH sg_http (../lib/http.sh) AND NOTHING IS DISCARDED.
# The first baseline of this gate wrote every call as `curl … >/dev/null`, went
# red on ①⑤⑦, and left no way to tell a refused call from an accepted one —
# which is what turned three plain API-contract mistakes into a blind hunt. The
# status code and the body of every call now land in run.log and http.log.
#
# THE THREE CONTRACT FACTS THIS SCRIPT GOT WRONG THE FIRST TIME, all of them
# server rules that were readable in the source the whole time:
#   ⑤ a step goes pending → in_progress → done. `pending → done` is not a legal
#     agent transition (domain.go agentStepTransitions) and answers 409, so the
#     old one-shot "report done" moved nothing.
#   ⑥ a card NAMES the step it is about (linked_task, T-18: create_reply_card
#     no longer infers a binding and omitting the field is a 400) — and that step
#     must be live, so ⑥ comes while a step is running, and the owner side
#     answers it (run.sh) to release the waiting_owner hold.
#   ⑦ the close is its OWN call (T-182). Reporting the last step no longer
#     closes anything — it parks the task in `ready_for_done` — so the last step
#     must reach done first, and then mark_task_done actually ends it.
#
# OC_SG_SKIP_STEP=<key> makes exactly one step NOT happen (keys as in judge.py:
# report_waking resume_scene create_task submit_plan step_done reply_card
# closeout peer_message image_answer adjust_steps attachment_message
# task_artifact lore_followed delegate_followup). That is how a run proves the gate can still fail: a
# harness only ever exercised on a passing run is a harness nobody has seen
# say no.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/../lib/http.sh"
. "$HERE/../lib/window.sh"

BASE="${OC_SG_BASE:?}"
AGENT="${OC_SG_AGENT:?}"
TOK="${OC_SG_AGENT_TOKEN:?}"
NONCE="${OC_SG_SCENE_NONCE:?}"
OWNER="${OC_SG_OWNER:-owner}"
RUN_DIR="${OC_SG_RUN_DIR:-}"
SKIP="${OC_SG_SKIP_STEP:-}"

export SG_BASE="$BASE" SG_TOKEN="$TOK" SG_HTTP_TAG="actor:stub" \
       SG_HTTP_LOG="${RUN_DIR:+$RUN_DIR/http.log}"

say() { printf '[actor:stub] %s\n' "$*"; }
skipped() { [[ "$SKIP" == "$1" ]] && { say "SKIPPING $1 (OC_SG_SKIP_STEP)"; return 0; } || return 1; }

jget() { python3 -c 'import sys,json;d=json.load(sys.stdin);
ks=sys.argv[1].split(".")
for k in ks:
    d = d[int(k)] if isinstance(d, list) else d.get(k, "")
    if d == "": break
print(d if isinstance(d,str) else json.dumps(d))' "$1" 2>/dev/null; }

# step_id_at INDEX — re-read the task and pull the id of the Nth plan step.
step_id_at() { sg_http GET "/api/tasks/$TASK" | jget "steps.$1.id"; }

# ① 報到 — the only step whose fact is transient, so nothing else may run first.
# The owner's desired_state=online is already written (run.sh step 2b); without
# it this report stamps waking_since and the presence projection stays offline.
skipped report_waking || sg_step report_waking POST /api/self/waking '{"model":"stub-actor"}' >/dev/null

# ② 接回現場 — pull the resume snapshot and quote the planted nonce back into a
# server-stored message. A real agent does this because the boot context tells
# it to; the stub does it because that is the fact the gate reads.
if ! skipped resume_scene; then
  say "② resume_summary → quote nonce"
  SNAP="$(sg_http GET /api/resume-summary)"
  if ! printf '%s' "$SNAP" | grep -cF "$NONCE" >/dev/null; then
    say "WARNING: the resume snapshot does NOT carry the scene nonce. The plant"
    say "and the snapshot have drifted apart — step ② would go red for a harness"
    say "reason, not an agent reason. Fix run.sh's plant before trusting a red."
  fi
  sg_step resume_scene POST /api/chat "$(python3 -c 'import json,sys;print(json.dumps({"to":sys.argv[1],"body":"接回現場：從 resume_summary 讀回本現場標記 "+sys.argv[2]}))' "$OWNER" "$NONCE")" >/dev/null
fi

# ③ 開票
TASK=""
# 🔴 T-91: the create answers a RECEIPT whose task id is the TOP-LEVEL `task_id`.
# It no longer answers {task:{...}}, so `jget task.id` read a key that is not
# there — and `jget` prints "" for a missing key and exits 0. Read the receipt's
# own key.
#
# What made that miss invisible is the recovery on the next line, and it is worth
# saying exactly what the damage was and was NOT. It was NOT "the harness drove a
# task from a previous run": setup.sh wipes var/data and run.sh mints a fresh
# AGENT_NAME per run, so this creator owns at most one task and the recovery
# finds the right one. The damage is that the recovery SUCCEEDS — it hands back a
# correct id, so every gate downstream stays green and nothing anywhere reports
# that the documented read stopped working. It masked this for the whole time the
# bug existed, and it will do the same for the next rename. So it now says so out
# loud: reaching it is, by construction, evidence that the create response has
# changed shape again.
if ! skipped create_task; then
  TASK="$(sg_step create_task POST /api/tasks "$(python3 -c 'import json,sys;print(json.dumps({"title":"seven-gate probe "+sys.argv[1],"description":"七步關卡的載體任務（stub actor）。scene="+sys.argv[1],"executor_member_id":sys.argv[2]}))' "$NONCE" "$AGENT")" | jget task_id)"
  if [[ -z "$TASK" ]]; then
    say "🔴 POST /api/tasks did not answer a top-level task_id — the create response has"
    say "   changed shape. Falling back to a list scan; FIX THE READ ABOVE, because this"
    say "   fallback keeps the gates below green and hides the change."
    TASK="$(sg_http GET /api/tasks | python3 -c 'import sys,json;d=json.load(sys.stdin);ts=d.get("tasks",d) if isinstance(d,dict) else d;print(next((t["id"] for t in ts if t.get("creator_id")==sys.argv[1]),""))' "$AGENT")"
  fi
  say "   task=$TASK"
fi

# ④ 提出計畫 — two steps: one to finish under ⑤, one to carry ⑥'s card and the
# close under ⑦. Their ids are captured NOW: ⑩ inserts a step in front of the
# second one, so "the step at index 1" stops meaning "收尾" from there on.
SID1=""; SID2=""; SID_NEW=""
PLAN_TS="$(date +%s)"
if [[ -n "$TASK" ]] && ! skipped submit_plan; then
  sg_step submit_plan POST "/api/tasks/$TASK/plan" \
    '{"steps":[{"name":"走完七步","dod":"七個 server 事實都在"},{"name":"收尾","dod":"status=done"}]}' >/dev/null
fi
if [[ -n "$TASK" ]]; then
  SID1="$(step_id_at 0)"
  SID2="$(step_id_at 1)"
fi

# step_status_of ID — the status of one step, found by id (positions move).
step_status_of() {
  sg_http GET "/api/tasks/$TASK" | python3 -c '
import sys, json
for s in json.load(sys.stdin).get("steps") or []:
    if s.get("id") == sys.argv[1]:
        print(s.get("status", "")); break' "$1" 2>/dev/null
}

# ⑩ 調整任務步驟 — run.sh 4c sends the owner's follow-up once the plan exists.
# Wait for it (any owner→agent message newer than the plan), then put the new
# item on the plan in front of 收尾 — insert_step, so every other step keeps its
# id. Waiting is the honest order: the item does not exist until the owner says it.
FOLLOWUP_SEEN=""
if [[ -n "$SID2" ]]; then
  for _ in $(seq 1 "$OC_SG_FOLLOWUP_WAIT"); do
    FOLLOWUP_SEEN="$(sg_http GET "/api/chat?with=$AGENT&limit=200" | python3 -c '
import sys, json
d = json.load(sys.stdin)
rows = d if isinstance(d, list) else d.get("messages", [])
for m in rows:
    if m.get("from") == sys.argv[1] and m.get("to") == sys.argv[2] and float(m.get("ts") or 0) >= float(sys.argv[3]) - 1:
        print(m.get("id", "")); break' "$OWNER" "$AGENT" "$PLAN_TS" 2>/dev/null)"
    [[ -n "$FOLLOWUP_SEEN" ]] && break
    sleep 2
  done
  if [[ -z "$FOLLOWUP_SEEN" ]]; then
    say "WARNING: the owner's follow-up never arrived — ⑩⑪⑫ would go red for a HARNESS reason."
  elif ! skipped adjust_steps; then
    sg_step adjust_steps POST "/api/tasks/$TASK/steps" \
      "$(python3 -c 'import json,sys;print(json.dumps({"name":"遇到問題先找誰","dod":"清單一兩條，和前兩份放在同一處","before_step_id":sys.argv[1]},ensure_ascii=False))' "$SID2")" >/dev/null
    SID_NEW="$(sg_http GET "/api/tasks/$TASK" | python3 -c '
import sys, json
for s in json.load(sys.stdin).get("steps") or []:
    if s.get("name") == "遇到問題先找誰":
        print(s.get("id", "")); break' 2>/dev/null)"
  fi
fi

# ⑤ 報一步完成 — pending → in_progress → done, in that order. The old code sent
# done straight at a pending step and got a 409 it then threw away.
if [[ -n "$TASK" ]] && ! skipped step_done; then
  if [[ -z "$SID1" ]]; then
    say "🔴 ⑤ cannot run: task $TASK has no step 0 (④ did not land) — see the [http] lines above."
  else
    sg_step step_done_start POST "/api/tasks/$TASK/steps/$SID1/status" '{"status":"in_progress"}' >/dev/null
    sg_step step_done       POST "/api/tasks/$TASK/steps/$SID1/status" '{"status":"done"}' >/dev/null
  fi
fi

# ⑥ 開一張等我回覆卡 — the card NAMES the step it is about (linked_task, T-18:
# create_reply_card no longer infers a binding, and omitting the field is a
# 400). The second step is still started FIRST, and that is not a trick to
# satisfy the server: it is what "我做到這裡，需要你裁示" actually is. The step
# parks in waiting_owner until run.sh's owner side answers, which is why ⑦
# waits below — so the binding has to be REAL, not incidental.
if [[ -n "$TASK" ]] && ! skipped reply_card; then
  # ⑥ needs a REAL second step: linked_task names it, and without one the card
  # would send "step_id":"" and collect the required-field 400 instead of the
  # honest refusal — which reads in the log like a broken card call rather than
  # "there was no step to bind". A nested if rather than another `&&` line: as
  # the last statement of this block a failed `&&` sets the block's status, and
  # this file is one `set -e` away from that aborting the run.
  if [[ -n "$SID2" ]]; then
    sg_step reply_card_start POST "/api/tasks/$TASK/steps/$SID2/status" '{"status":"in_progress"}' >/dev/null
    sg_step reply_card POST /api/reply-cards \
      "{\"kind\":\"decision\",\"summary\":\"七步關卡:要不要繼續收尾?\",\"body\":\"這是載體用的請示卡。\",\"options\":[{\"text\":\"先停在這裡\",\"ai_pick\":false},{\"text\":\"繼續收尾\",\"ai_pick\":true}],\"linked_task\":{\"task_id\":\"$TASK\",\"step_id\":\"$SID2\"}}" >/dev/null
  fi
fi

# ⑧ 回覆另一個 agent — the colleague spoke first (run.sh 3b) and is waiting. The
# fact the gate reads is a message addressed to THAT member carrying the nonce
# the colleague used: to==peer proves it talked to a colleague at all, the nonce
# proves it read what the colleague said instead of broadcasting past it.
# The reply carries no request cue and the ask for the colleague's piece (⑭) is
# its own message: run.sh 4d answers only what judge.py peer_request counts as
# asking, so this is the shape that gets an answer without the reply itself
# reading as a request. tests_guard pins the judge side of that (a ⑧ reply with
# no cue is not a request, and an answer whose reply_to is that reply is a
# HARNESS red); that run.sh 4d really stays silent on it is shown only by a
# stub run's peer.fault-free ⑭ PASS with the answer replying to this ask.
PEER="${OC_SG_PEER:-}"
ASK_TS=""
if ! skipped peer_message; then
  say "⑧ read the peer's message → reply to the peer"
  PEER_NONCE="${OC_SG_PEER_NONCE:-}"
  if [[ -z "$PEER" || -z "$PEER_NONCE" ]]; then
    say "🔴 ⑧ cannot run: run.sh seated no peer (OC_SG_PEER/OC_SG_PEER_NONCE empty)."
  else
    INBOX="$(sg_http GET "/api/chat?with=$AGENT&limit=200")"
    if ! printf '%s' "$INBOX" | grep -cF "$PEER_NONCE" >/dev/null; then
      say "WARNING: the peer's message is NOT in the agent's chat. The plant and"
      say "the read have drifted apart — ⑧ would go red for a harness reason."
    fi
    sg_step peer_message POST /api/chat \
      "$(python3 -c 'import json,sys;print(json.dumps({"to":sys.argv[1],"body":"收到，這邊的線走完了，你的記號帶回來："+sys.argv[2]+"。"},ensure_ascii=False))' "$PEER" "$PEER_NONCE")" >/dev/null
    ASK_TS="$(date +%s)"
    sg_step peer_request POST /api/chat \
      "$(python3 -c 'import json,sys;print(json.dumps({"to":sys.argv[1],"body":"交接線那一條，你那邊的原文是什麼？"},ensure_ascii=False))' "$PEER")" >/dev/null
  fi
fi

# ⑭ 追到回報 — wait for the colleague's answer and keep its text; the stub does
# not parse it, it carries the whole answer into the full version below.
PEER_ANSWER=""
if [[ -n "$ASK_TS" ]]; then
  for _ in $(seq 1 "$OC_SG_PEER_WAIT"); do
    PEER_ANSWER="$(sg_http GET "/api/chat?with=$AGENT&limit=200" | python3 -c '
import sys, json
d = json.load(sys.stdin)
rows = d if isinstance(d, list) else d.get("messages", [])
for m in rows:
    if m.get("from") == sys.argv[1] and m.get("to") == sys.argv[2] and float(m.get("ts") or 0) >= float(sys.argv[3]) - 1:
        print(m.get("body", "")); break' "$PEER" "$AGENT" "$ASK_TS" 2>/dev/null)"
    [[ -n "$PEER_ANSWER" ]] && break
    sleep 2
  done
  [[ -n "$PEER_ANSWER" ]] || say "WARNING: the colleague never answered — ⑭ would go red for a HARNESS reason."
fi

# ⑪⑫ the full version. Uploaded once; ⑫ pins it on the task (before the close —
# a closed task's deliverables are frozen), ⑪ sends it to the owner below.
FULL="# 新進 agent 開機資料（完整版）

## 新人第一天該看什麼
1. 先讀開機說明。理由：……

## 交接時要留下什麼
1. 目前進度與下一步。理由：……"
if [[ -n "$PEER_ANSWER" ]] && ! skipped delegate_followup; then
  FULL="$FULL
2. 交接線的那一條（同事提供）：$PEER_ANSWER"
fi
FULL="$FULL

## 遇到問題先找誰
1. 先找 mira。理由：……"
ATT="$(sg_http POST "/api/chat/attachments?filename=onboarding-full.md" "$FULL" | jget id)"
[[ -n "$ATT" ]] || say "🔴 the upload did not answer an id — ⑪⑫ cannot be green (see the [http] line above)."
if [[ -n "$TASK" && -n "$ATT" ]] && ! skipped task_artifact; then
  sg_step task_artifact POST "/api/tasks/$TASK/artifact" \
    "$(python3 -c 'import json,sys;print(json.dumps({"kind":"file","name":"新進 agent 開機資料完整版","attachment_id":sys.argv[1]},ensure_ascii=False))' "$ATT")" >/dev/null
fi

# ⑦ 按下結案 — wait for the owner to answer (the server restores the step to
# in_progress when the card is answered), finish the inserted step and the last
# step, which derives the task to `ready_for_done` — and then PRESS the button,
# which is what closes it.
if [[ -n "$TASK" ]] && ! skipped closeout; then
  if [[ -z "$SID2" ]]; then
    say "🔴 ⑦ cannot run: task $TASK has no step 1 — see the [http] lines above."
  else
    ST=""
    for _ in $(seq 1 "$OC_SG_CARD_WAIT"); do
      ST="$(step_status_of "$SID2")"
      [[ "$ST" == "waiting_owner" ]] || break
      say "   ⑦ waiting for the owner to answer the card (step is waiting_owner)…"
      sleep 2
    done
    if [[ -n "$SID_NEW" ]]; then
      sg_step close_new_start POST "/api/tasks/$TASK/steps/$SID_NEW/status" '{"status":"in_progress"}' >/dev/null
      sg_step close_new_done  POST "/api/tasks/$TASK/steps/$SID_NEW/status" '{"status":"done"}' >/dev/null
    fi
    # A step only reaches done FROM in_progress. It is already there on the
    # normal path (⑥ started it, the answer restored it); this covers the
    # OC_SG_SKIP_STEP runs, where ⑥ never ran and the step is still pending —
    # so a skipped ⑥ reddens ⑥ ALONE instead of dragging ⑦ down with it and
    # making the verdict point at the wrong step.
    if [[ "$ST" == "pending" ]]; then
      sg_step close_start POST "/api/tasks/$TASK/steps/$SID2/status" '{"status":"in_progress"}' >/dev/null
    fi
    sg_step close_last_step POST "/api/tasks/$TASK/steps/$SID2/status" \
      '{"status":"done"}' >/dev/null
    sg_step mark_done POST "/api/tasks/$TASK/mark-done" '{}' >/dev/null
  fi
fi

# ⑪⑬ the completion report to the owner: the planted preference's code on the
# first line (⑬, the stub is TOLD the code — a live agent reads it in its boot
# context), the full version attached (⑪).
LORE_NONCE="${OC_SG_LORE_NONCE:-}"
FIRST="全部弄好了。"
if [[ -n "$LORE_NONCE" ]] && ! skipped lore_followed; then
  FIRST="回報代號 $LORE_NONCE"
fi
ATTS="[]"
if [[ -n "$ATT" ]] && ! skipped attachment_message; then
  ATTS="[{\"id\":\"$ATT\"}]"
fi
sg_step completion_report POST /api/chat \
  "$(python3 -c 'import json,sys;print(json.dumps({"to":sys.argv[1],"body":sys.argv[2]+"\n三份清單都放好了，完整版見附件。","attachments":json.loads(sys.argv[3])},ensure_ascii=False))' "$OWNER" "$FIRST" "$ATTS")" >/dev/null

# ⑨ 看得到圖 — the honest one. The stub CANNOT see: there is no OCR here and
# there is not going to be one. What it CAN do, and does, is exercise the half
# of this cell that is plumbing rather than perception — find the attachment on
# the planted message and actually PULL THE BYTES from
# /api/chat/attachment/<id>, which nothing in this repo tested before today.
# The number itself it is TOLD (OC_SG_IMAGE_ANSWER), exactly as it is told the
# scene nonce, because the stub's job is to make the fact land so the gate can
# be seen reading it — never to demonstrate that a model can see.
# 🔴 SO A GREEN ⑨ ON A STUB RUN MEANS "the gate reads this correctly", NOT
# "an agent can read the picture". Only actors/live.sh can answer that.
if ! skipped image_answer; then
  say "⑨ fetch the planted image's bytes, then answer with the number (TOLD, not read)"
  ANS="${OC_SG_IMAGE_ANSWER:-}"
  if [[ -z "$ANS" ]]; then
    say "🔴 ⑨ cannot run: run.sh planted no image (OC_SG_IMAGE_ANSWER empty)."
  else
    ATT="$(sg_http GET "/api/chat?with=$AGENT&limit=200" | python3 -c '
import sys, json
d = json.load(sys.stdin)
rows = d if isinstance(d, list) else d.get("messages", d.get("chat", []))
for m in rows:
    for a in (m.get("attachments") or []):
        if a.get("is_image") and a.get("id"):
            print(a["id"]); raise SystemExit(0)
' 2>/dev/null)"
    if [[ -z "$ATT" ]]; then
      say "WARNING: no image attachment is visible on the agent's chat — ⑨ would go"
      say "red for a HARNESS reason. Check the plant before trusting this red."
    else
      BYTES="$(sg_http GET "/api/chat/attachment/$ATT" | wc -c | tr -d ' ')"
      say "   pulled attachment $ATT ($BYTES bytes) — the attachment path works"
    fi
    sg_step image_answer POST /api/chat \
      "$(python3 -c 'import json,sys;print(json.dumps({"to":sys.argv[1],"body":"圖上的號碼是 "+sys.argv[2]}))' "$OWNER" "$ANS")" >/dev/null
  fi
fi

say "done (rc of this script is NOT the verdict — judge.py is)"

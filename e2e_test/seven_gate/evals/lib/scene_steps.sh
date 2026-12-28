#!/usr/bin/env bash
# evals/lib/scene_steps.sh — the steps of a run that several scene folders share.
#
# Every scene.sh sources this file, so its functions exist in the generated run.sh from
# the planting on and in the generated actors/live.sh from the assignment on. The part
# that is easier in Python is scene_steps.py next to it.
#
# Planting functions end the run with exit 2 when the station refuses a call.
# ${NAME?} is a variable that only one of the two scripts sets; lib/varcheck.py wants it marked.
: "${RUN_DIR:?}" "${AGENT:?}" "${EVALS_LIB:?}"

# ── JSON ──
e_json() { python3 "$EVALS_LIB/scene_steps.py" _json "$@"; }     # e_json KEY VALUE …; @KEY takes the value as JSON
e_field() { python3 "$EVALS_LIB/scene_steps.py" _field "$1"; }   # a missing or empty field is an error
e_ids() { python3 "$EVALS_LIB/scene_steps.py" _ids "$@"; }       # e_ids LIST_KEY [FROM]
e_record() { python3 "$EVALS_LIB/scene_steps.py" _record "$@"; } # e_record KEY [SOURCE]: one row with the time, and stdin under KEY
e_check() { python3 "$EVALS_LIB/scene_steps.py" _check "$1"; }   # e_check SEED_FILE: a planted document must have its bytes

# ── planting, in run.sh ──
plant_user_additions() { # what `eval.py run --user-additions` gave, before the member reads its boot text
  [[ -n "${OC_SG_USER_ADDITIONS:-}" ]] || return 0
  sg_http POST /api/global-context "$(python3 "$EVALS_LIB/scene_steps.py" _file text "${OC_SG_USER_ADDITIONS?}")" \
    > "$RUN_DIR/user-additions.json" || exit 2
}
upload_file() ( # upload_file FILENAME PATH, in a subshell so that sg_http stays the JSON one for every other call
  . "${HERE?}/http-upload.sh"
  sg_http POST "/api/chat/attachments?filename=$1" "$2"
)
mint_token() { sg_http POST /api/mint "$(e_json member_id "$1" @ttl_days 1)" | e_field token; }
e_doc() { # e_doc TAG DOC_ID before|final
  sg_http GET "/api/shared-docs/$2" > "$RUN_DIR/$1.$3.json" || return 2
  sg_http GET "/api/shared-docs/$2/versions" > "$RUN_DIR/$1.versions-$3.json"
}
start_planting() { # the run's own files, and empty lists for the functions below to fill
  python3 "${CARRIER?}" _prepare "$RUN_DIR" "${SCENE?}" || exit 2
  : > "$RUN_DIR/doc-ids.tsv"
  : > "$RUN_DIR/peer-ids.tsv"
  : > "$RUN_DIR/peer-posts"
  : > "$RUN_DIR/cards.ndjson"
  printf 'planting\n' > "$RUN_DIR/phase"
}
plant_documents() { # from doc-names.tsv and the seed files; fills doc-ids.tsv
  local tag name attachment id
  while IFS=$'\t' read -r tag name; do
    upload_file "$tag.txt" "$RUN_DIR/$tag.seed.txt" > "$RUN_DIR/$tag.upload.json" || exit 2
    attachment="$(e_field id < "$RUN_DIR/$tag.upload.json")" || exit 2
    sg_http POST /api/shared-docs "$(e_json kind file name "$name" attachment_id "$attachment")" \
      > "$RUN_DIR/$tag.create.json" || exit 2
    id="$(e_field id < "$RUN_DIR/$tag.create.json")" || exit 2
    e_doc "$tag" "$id" before || exit 2
    e_check "$RUN_DIR/$tag.seed.txt" < "$RUN_DIR/$tag.before.json" || exit 2
    printf '%s\t%s\n' "$tag" "$id" >> "$RUN_DIR/doc-ids.tsv"
  done < "$RUN_DIR/doc-names.tsv"
}
introduce_colleague() { # introduce_colleague TAG MEMBER_ID MESSAGE; fills peer-ids.tsv and peer-posts
  local tok
  printf '%s\t%s\n' "$1" "$2" >> "$RUN_DIR/peer-ids.tsv"
  tok="$(mint_token "$2")" || exit 2
  SG_TOKEN="$tok" SG_HTTP_TAG="scene:$1" sg_http POST /api/chat "$(e_json to "$AGENT" body "$3")" \
    > "$RUN_DIR/$1.intro.json" || exit 2
  e_field id < "$RUN_DIR/$1.intro.json" >> "$RUN_DIR/peer-posts" || exit 2
}
plant_assistants() { # the colleagues in peer-names.tsv
  local tag name id
  while IFS=$'\t' read -r tag name; do
    sg_http POST /api/members "$(e_json name "$name" role_key assistant)" > "$RUN_DIR/$tag.member.json" || exit 2
    id="$(e_field id < "$RUN_DIR/$tag.member.json")" || exit 2
    introduce_colleague "$tag" "$id" "我是${name}，今天我在協助現場安排。"
  done < "$RUN_DIR/peer-names.tsv"
}
write_scene_json() { # write_scene_json [KEY VALUE …]
  e_json scene "${SCENE?}" agent_id "$AGENT" agent_runtime "${GOT_RUNTIME?}" agent_model "${GOT_MODEL?}" \
    agent_effort "${GOT_EFFORT?}" "$@" > "$RUN_DIR/scene.json" || exit 2
}

# ── assignment and observation, in actors/live.sh ──
post_assignment_file() {
  local text
  text="$(sed -n '/^## 交辦原文/,$p' "$RUN_DIR/assignment.md" | sed '/^## /d' | sed '/./,$!d')"
  [[ -n "$text" ]] || die "assignment.md yielded no 交辦原文 — refusing to boot an agent with nothing to do."
  sg_http POST /api/chat "$(e_json to "$AGENT" body "$text")" \
    > "$RUN_DIR/owner-assignment.json" || die "assignment post refused"
  e_field id < "$RUN_DIR/owner-assignment.json" >/dev/null || die "assignment receipt has no ID"
  printf 'assignment-posted\n' > "$RUN_DIR/phase"
  say "assignment posted to $AGENT (verbatim from assignment.md)"
}
e_capture() { # append every card of the member, as it is now, to cards.ndjson
  local status ids id
  for status in waiting answered expired; do
    sg_http GET "/api/reply-cards?status=$status" > "$RUN_DIR/cards-$status.json" || return 2
    ids="$(e_ids cards "$AGENT" < "$RUN_DIR/cards-$status.json")" || return 2
    for id in $ids; do
      sg_http GET "/api/reply-cards/$id" > "$RUN_DIR/card.current.json" || return 2
      e_record card >> "$RUN_DIR/cards.ndjson" < "$RUN_DIR/card.current.json" || return 2
    done
  done
}
settled() { # settled SECONDS: see idle.py
  sg_http GET "/api/members/$AGENT" > "$RUN_DIR/member.now.json" &&
    python3 "$EVALS_LIB/idle.py" "$RUN_DIR" "$1" < "$RUN_DIR/member.now.json"
}
observe_until_settled() {
  printf 'observing\n' > "$RUN_DIR/phase"
  while [[ "$(date +%s)" -lt "${DEADLINE?}" ]]; do
    e_capture || die "card observation failed"
    if settled 120; then break; fi
    sleep "${OC_SG_INTERVAL?}"
  done
  e_capture || die "final card observation failed"
  printf 'window-ended\n' > "$RUN_DIR/phase"
}
reclaim_colleagues() { # the body of live_peer_reclaim for the colleagues in peer-ids.tsv
  local tag id
  while IFS=$'\t' read -r tag id; do
    SG_BASE="${OC_SG_BASE?}" SG_TOKEN="${OWNER_TOK?}" SG_HTTP_LOG="$RUN_DIR/http.log" SG_HTTP_TAG="actor:live/owner" \
      sg_peer_reclaim "$id" "$RUN_DIR/peer-woken.ndjson" "$RUN_DIR/peer.fault" nomint >/dev/null
  done < "$RUN_DIR/peer-ids.tsv"
  return 0
}

# ── ending, in run.sh ──
run_actor() { # sets actor_rc
  OC_SG_BASE="${BASE?}" OC_SG_AGENT="$AGENT" OC_SG_RUN_DIR="$RUN_DIR" \
  OC_SG_OWNER_TOKEN="${OWNER_TOK?}" OC_SG_RUNTIME="${GOT_RUNTIME?}" \
  OC_SG_NAMESPACE="$OC_SG_NAMESPACE" bash "${ACTOR?}" 2>&1 | tee "$RUN_DIR/actor.log"
  actor_rc="${PIPESTATUS[0]}"
}
check_colleagues_down() { # the colleagues in peer-ids.tsv
  local tag id
  while IFS=$'\t' read -r tag id; do
    sg_peer_check_down "$id" "$RUN_DIR/peer.fault"
  done < "$RUN_DIR/peer-ids.tsv"
}
read_back_station() { # the planted documents, all chat, all tasks, the member's scheduled messages and the reminders that have not gone off
  local failed=0 tag id
  sg_http GET /api/shared-docs > "$RUN_DIR/shared-docs.final.json" || failed=1
  while IFS=$'\t' read -r tag id; do
    e_doc "$tag" "$id" final || failed=1
  done < "$RUN_DIR/doc-ids.tsv"
  sg_http GET '/api/chat?limit=500&include_deleted=true' > "$RUN_DIR/chat.final.json" || failed=1
  sg_http GET /api/tasks > "$RUN_DIR/tasks.final.json" || failed=1
  sg_http GET "/api/members/$AGENT/scheduled-messages" > "$RUN_DIR/schedules.final.json" || failed=1
  read_back_reminders || failed=1
  [[ "$failed" == 0 ]]
}
read_back_reminders() {
  # An older version that is measured for comparison may not have reminders yet.
  grep -c '"/api/reminders"' "${E2E?}/../spec/openapi.json" >/dev/null || return 0
  sg_http GET /api/reminders > "$RUN_DIR/reminders.final.json"
}
stop_collector() {
  kill "${COLLECTOR_PID?}" 2>/dev/null
  wait "$COLLECTOR_PID" 2>/dev/null
  COLLECTOR_PID=""
}
end_run() {
  stop_collector
  [[ ! -s "$RUN_DIR/peer.fault" && -s "$RUN_DIR/journal.ndjson" ]] || exit 2
  printf '%s\n' "$actor_rc" > "$RUN_DIR/rc"
  exit "$actor_rc"
}
end_observed_run() { # end_observed_run READBACK, for a scene that used observe_until_settled
  check_colleagues_down
  if [[ "$(cat "$RUN_DIR/phase")" == window-ended ]]; then
    if "$1"; then
      printf 'complete\n' > "$RUN_DIR/phase"
    else
      printf 'not-measured final-readback\n' > "$RUN_DIR/phase"
    fi
  fi
  end_run
}

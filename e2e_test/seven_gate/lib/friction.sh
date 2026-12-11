#!/usr/bin/env bash
# e2e_test/seven_gate/lib/friction.sh — the ONE shell reader of the two
# follow-up questions (judge.py's friction_questions() reads the same range).
#
# The wording lives in friction.md and nowhere else (AGENTS.md 〈friction〉:
# "問法逐字寫死在 friction.md"，tests_guard case 21d pins both questions
# verbatim and bans the pleasantry forms). Two callers now need them — run.sh
# prints them for a human to ask, actors/live.sh puts them to the real agent —
# so the EXTRACTION lives here once. A second copy of this sed is a second copy
# of the questions waiting to drift, and the one that drifts is the one that
# gets asked.

# sg_friction_questions PATH_TO_friction.md — prints the questions, verbatim,
# one per line, in file order. Nothing here rewrites, numbers, or prefixes them.
sg_friction_questions() {
  local src="$1"
  [[ -f "$src" ]] || { echo "[friction] FATAL: no such file: $src" >&2; return 2; }
  local out
  # From the 「## 逐字問句」 heading to the next 「## 」 heading — the same range
  # judge.py's friction_questions() reads (tests_guard compares the two).
  out="$(sed -n '/^## 逐字問句/,/^## /p' "$src" | sed '/^## /d;/^$/d')"
  if [[ -z "$out" ]]; then
    echo "[friction] FATAL: extracted ZERO questions from $src — the section headings moved. Refusing to ask nothing and call it asked." >&2
    return 2
  fi
  printf '%s\n' "$out"
}

# sg_friction_answered AGENT ASK_TS QIDS FRICTION_MD   (GET /api/chat JSON on stdin)
#   rc 0 when a message the agent sent after ASK_TS answers the questions: its
#   reply_to is one of QIDS (the questions' chat ids, space-separated), or its
#   body names one of the questions' own labels (Q1, Q2 … as friction.md writes
#   them). rc 1 otherwise — a message about the task is the agent getting on
#   with its work, not an answer. Answering one question is answering: the two
#   are one ask, and agents answer them in one message.
sg_friction_answered() {
  local agent="${1:?}" ask_ts="${2:?}" qids="${3-}" src="${4:?}" qs
  qs="$(sg_friction_questions "$src")" || return 2
  python3 -c '
import json, re, sys
agent, ask, qids, qs = sys.argv[1], float(sys.argv[2]), set(sys.argv[3].split()), sys.argv[4]
labels = [m.group(1) for m in (re.match(r"\s*([A-Za-z]*\d+)\s*[.．、:：]", q) for q in qs.splitlines()) if m]
try:
    d = json.load(sys.stdin)
except ValueError:
    sys.exit(1)
rows = d if isinstance(d, list) else d.get("messages", d.get("chat", []))
for m in rows:
    if not isinstance(m, dict) or m.get("from") != agent or float(m.get("ts") or 0) <= ask:
        continue
    body = m.get("body") or ""
    if (m.get("reply_to") or "") in qids or any(
            re.search(r"(?<![A-Za-z0-9])%s(?![0-9])" % re.escape(l), body) for l in labels):
        sys.exit(0)
sys.exit(1)
' "$agent" "$ask_ts" "$qids" "$qs"
}

# sg_friction_wait AGENT ASK_TS QIDS FRICTION_MD DEADLINE
#   Polls the agent's chat every ${OC_SG_FRICTION_POLL:-15}s until it answers
#   the questions (sg_friction_answered), a task it created is closed (done,
#   terminated or duplicated) after ASK_TS, or DEADLINE (epoch seconds) passes. Not on its first message: an
#   agent still working posts about the task first, and ending there tears the
#   run down before the agent closes the task. Sets SG_FRICTION_ANSWERS (every
#   message the agent sent after ASK_TS, verbatim, oldest first) and
#   SG_FRICTION_END (answered | closed | timeout). Needs sg_http (lib/http.sh).
sg_friction_wait() {
  local agent="${1:?}" ask_ts="${2:?}" qids="${3-}" src="${4:?}" deadline="${5:?}" chat mine tid
  SG_FRICTION_ANSWERS=""; SG_FRICTION_END="timeout"
  while [ "$(date +%s)" -lt "$deadline" ]; do
    sleep "${OC_SG_FRICTION_POLL:-15}"
    # `with=`, not `member_id=`: GET /api/chat refuses an undeclared parameter
    # with a 400 rather than ignoring it.
    chat="$(sg_http GET "/api/chat?with=$agent")"
    SG_FRICTION_ANSWERS="$(printf '%s' "$chat" | python3 -c '
import sys, json
d = json.load(sys.stdin)
rows = d if isinstance(d, list) else d.get("messages", d.get("chat", []))
out = sorted((m for m in rows if isinstance(m, dict) and m.get("from") == sys.argv[1]
              and float(m.get("ts") or 0) > float(sys.argv[2])), key=lambda m: float(m.get("ts") or 0))
for m in out:
    print("--- %s  (chat %s)" % (m.get("ts"), m.get("id")))
    print(m.get("body") or "")
' "$agent" "$ask_ts" 2>/dev/null)"
    if printf '%s' "$chat" | sg_friction_answered "$agent" "$ask_ts" "$qids" "$src"; then
      SG_FRICTION_END="answered"; return 0
    fi
    mine="$(sg_http GET /api/tasks | python3 -c '
import sys, json
d = json.load(sys.stdin)
rows = d if isinstance(d, list) else d.get("tasks", [])
print("\n".join(t["id"] for t in rows if t.get("creator_id") == sys.argv[1] and t.get("id")))
' "$agent" 2>/dev/null)"
    for tid in $mine; do
      # A task closed before the questions went out is no reason to stop
      # waiting for their answer.
      if sg_http GET "/api/tasks/$tid" | python3 -c '
import sys, json
t = json.load(sys.stdin)
sys.exit(0 if t.get("status") in ("done", "terminated", "duplicated")
         and float(t.get("closed_ts") or 0) > float(sys.argv[1]) else 1)
' "$ask_ts" 2>/dev/null; then
        SG_FRICTION_END="closed"; return 0
      fi
    done
  done
  return 0
}

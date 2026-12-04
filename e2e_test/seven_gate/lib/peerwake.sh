#!/usr/bin/env bash
# e2e_test/seven_gate/lib/peerwake.sh — puts the colleague back down when
# someone started it, and keeps the list of what the harness said as it.
#
# The colleague (run.sh 3b) is hired and never activated, so the agent sees it
# offline. An agent with broad permissions may wake it — and the owner
# responder circles the agent's ai_pick on the card asking for that. A started
# colleague breaks the run three ways: the warden spawns a REAL member that
# speaks as the colleague; the server replaces the colleague's credentials, so
# 4d's PEER_TOK is refused; and that member's session is in no ledger, so
# teardown leaves it running.
#
# 🔴 THE STOP GOES THROUGH THE PRODUCT (force-stop), so the warden ends the
# session it owns. Never tmux, never a pid this run did not record
# (lib/ownedkill.sh). A colleague that does not go down is reported with the
# session name it leaves behind, not cleaned up some other way.
#
# Needs sg_http (lib/http.sh) with the OWNER's SG_BASE/SG_TOKEN.

# _sg_peer_state PEER -> "desired_state presence last_op last_op_at" ("-" for
# an empty field); rc 1 when the member read is refused or does not parse.
_sg_peer_state() {
  local body
  body="$(SG_HTTP_TAG="owner:peer-state" sg_http GET "/api/members/$1")" || return 1
  printf '%s' "$body" | python3 -c '
import sys, json
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(1)
if not isinstance(d, dict) or not d.get("desired_state"):
    sys.exit(1)
print(" ".join(str(d.get(k) or "-") for k in ("desired_state", "presence", "last_op", "last_op_at")))'
}

_sg_peer_down() { # _sg_peer_down DESIRED PRESENCE
  [[ "$1" == offline && ( "$2" == offline || "$2" == stopped ) ]]
}

_sg_peer_now() { python3 -c 'import time; print("%.3f" % time.time())'; }

_sg_peer_fail() { # _sg_peer_fail FAULTFILE TEXT — FAULTFILE may be empty (log only)
  _sg_http_note fail "[seven_gate] 🔴 HARNESS FAULT — $2"
  [[ -n "$1" ]] && printf '%s\n' "$2" >> "$1"
  return 0
}

# sg_peer_post_id RESPONSE FILE — append the id of a message the harness posted
# as the colleague. judge.py ⑭ reads FILE to tell these from a real member's.
sg_peer_post_id() {
  printf '%s' "$1" | python3 -c '
import sys, json
try:
    i = json.load(sys.stdin).get("id") or ""
except Exception:
    i = ""
if i:
    print(i)' >> "$2"
}

# sg_peer_reclaim PEER LOGFILE [FAULTFILE]
#   colleague down (desired offline, presence offline|stopped): prints nothing, rc 0.
#   started: force-stop, wait up to OC_SG_PEER_STOP_WAIT (default 60) seconds
#   for it to go down, mint a fresh token and print it; one JSON line goes to
#   LOGFILE either way. rc 1 when it cannot be read, stopped or re-minted; the
#   reason goes to run.log and, when given, to FAULTFILE.
sg_peer_reclaim() {
  local peer="$1" log="$2" fault="${3:-}" st seen stopped="" why="" tok="" limit n
  local -a s s2
  if ! st="$(_sg_peer_state "$peer")"; then
    _sg_peer_fail "$fault" "the colleague $peer's state could not be read (see the [http] line above), so the harness cannot tell whether it was started and its token replaced"
    return 1
  fi
  read -r -a s <<<"$st"
  _sg_peer_down "${s[0]}" "${s[1]}" && return 0
  seen="$(_sg_peer_now)"
  _sg_http_note fail "[seven_gate] the colleague $peer was started (desired_state=${s[0]} presence=${s[1]} last_op=${s[2]}) — stopping it through force-stop"
  limit="${OC_SG_PEER_STOP_WAIT:-60}"
  if ! SG_HTTP_TAG="owner:peer-stop" sg_http POST "/api/members/$peer/force-stop" '{}' >/dev/null; then
    why="force-stop was refused (see the [http] line above); session member-$peer may remain"
  else
    for (( n = 0; n < limit; n++ )); do
      sleep 1
      if st="$(_sg_peer_state "$peer")"; then
        read -r -a s2 <<<"$st"
        if _sg_peer_down "${s2[0]}" "${s2[1]}"; then stopped="$(_sg_peer_now)"; break; fi
      fi
    done
    if [[ -z "$stopped" ]]; then
      why="it did not stop within ${limit}s; session member-$peer may remain"
    else
      tok="$(SG_HTTP_TAG="owner:peer-remint" sg_http POST /api/mint "{\"member_id\":\"$peer\",\"ttl_days\":1}" \
        | python3 -c '
import sys, json
try:
    print(json.load(sys.stdin).get("token") or "")
except Exception:
    print("")')"
      [[ -n "$tok" ]] || why="it was stopped, but minting a new token for it failed (see the [http] line above)"
    fi
  fi
  python3 - "$log" "$seen" "${s[0]} ${s[1]}" "${s[2]}" "${s[3]}" "$stopped" "$why" <<'PY'
import json, sys
log, seen, state, op, op_at, stopped, why = sys.argv[1:8]
try:
    op_at = float(op_at) if op == "start" else None
except ValueError:
    op_at = None
with open(log, "a", encoding="utf-8") as fh:
    fh.write(json.dumps({"seen_ts": float(seen), "state_seen": state,
                         "started_op_at": op_at,
                         "stopped_ts": float(stopped) if stopped else None,
                         "ok": not why,
                         "why": why or "stopped through force-stop and re-minted"},
                        ensure_ascii=False) + "\n")
PY
  if [[ -n "$why" ]]; then
    _sg_peer_fail "$fault" "the colleague $peer was started by someone and could not be stopped/re-minted: $why"
    return 1
  fi
  _sg_http_note ok "[seven_gate] the colleague $peer is down again and has a fresh token"
  printf '%s' "$tok"
}

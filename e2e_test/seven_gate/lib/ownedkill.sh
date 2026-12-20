#!/usr/bin/env bash
# e2e_test/seven_gate/lib/ownedkill.sh — the harness may only kill what it can
# PROVE it created.
#
# 🔴 WHAT THIS PREVENTS. actors/live.sh used to do its teardown on the tmux
# socket named `officraft` — THE LIVE FLEET'S SOCKET. Serving members' sessions
# live there, including the session of whoever is reading this. It killed only
# exact names, so nothing bad happened; but "nothing bad happened" was a property
# of the harness being CORRECT, and this harness has already shipped a one-letter
# typo whose trap killed the agent it had just spawned (tests_guard case 23). On
# the fleet socket, that same class of bug is not a red run. It is an
# irreversible kill of somebody ELSE's live agent.
#
# TWO INDEPENDENT LAYERS, because either alone is one bug away from the fleet:
#
#   1. PHYSICAL. The run gets its OWN tmux socket, via the warden's existing
#      instance namespace (OC_NAMESPACE → tmuxSocketFor → "officraft-<ns>", see
#      cli/ocwarden/namespace.go + tmux.go). A kill issued against
#      `officraft-<ns>` CANNOT REACH a session on `officraft` — not because we
#      are careful, but because they are different sockets.
#   2. OWNERSHIP. Even on our own socket, we kill only names this run WROTE DOWN
#      when it created them. No pattern, no glob, no "list the sessions and pick
#      the ones that look like ours". FAIL-CLOSED: no ledger, or an empty one,
#      means KILL NOTHING — the failure mode of a missing record must be a leaked
#      session (recoverable, visible), never a wrong kill (irreversible).
#
# ONLY LAYER 1 IS GUARDED. tests_guard case (24) still pins the PHYSICAL layer
# with MUT-nosocket — live.sh's TMUX_SOCKET put back to
# `${OC_SG_TMUX_SOCKET:-officraft}` on a COPY, which must make sg_own_socket_assert
# refuse by name before a single tmux command is issued.
#
# 🔴 LAYER 2 HAS NO TEST AT ALL. THIS FILE IS NOT GUARDED BY ANYTHING.
# The ownership half of case 24 was removed by owner ruling: MUT-pgrep,
# MUT-listpick, the positive control on real processes (a recorded pid dies while
# a byte-identical un-recorded one survives), the ledger-is-the-authority and
# fail-closed session assertions, and the directory-wide scan that banned
# `pkill`/`killall`/`pgrep` from every .sh under seven_gate/.
# CONCRETELY, and this is the shape to watch for in review because CI will not
# say it: change the `kill "$pid"` in sg_own_kill_pids to a name match
# (`pkill -f` / `pgrep -f "…"`), or relax the exact `kill-session` in
# sg_own_kill_sessions to "list the sessions and pick the ones that look like
# ours", and THE SUITE STAYS GREEN. Either shape kills processes and sessions
# this run never created; on a fleet host that is somebody else's live agent, or
# the ocserverd that a `pkill -f` took down for 27 seconds on 2026-08-11. The
# socket layer above does NOT cover this — a pid has no socket, and a look-alike
# session name on our own socket is still not ours.
# The only remaining protection is prose: root AGENTS.md "Process safety", and this comment.
# Every assertion this file's rules make is an assertion of ABSENCE, and "safe"
# is trivially achieved by killing nothing — so the positive control that made
# the difference visible is exactly what is gone.

# The live fleet's socket name — cli/ocwarden/tmux.go `tmuxSocket`. Named here
# ONLY so it can be refused; nothing in this harness may ever target it.
SG_FLEET_SOCKET="officraft"

# sg_own_socket_assert SOCKET — refuse the fleet socket, loudly.
# This is the line that turns "we are careful" into "it cannot happen": every
# kill path that NAMES A SOCKET runs through it, so a future edit that points the
# harness back at the fleet dies here instead of taking a live agent with it.
# (sg_own_kill_pids does not, and cannot — a pid has no socket. Its whole
# protection is the ledger, which is why case 24 pins that half on real
# processes rather than on this assert.)
sg_own_socket_assert() {
  local socket="${1:-}"
  if [[ -z "$socket" ]]; then
    echo "[ownedkill] FATAL: empty tmux socket — refusing to operate on tmux's DEFAULT socket, which is shared." >&2
    return 2
  fi
  if [[ "$socket" == "$SG_FLEET_SOCKET" ]]; then
    echo "[ownedkill] FATAL: refusing to act on the LIVE FLEET socket '$SG_FLEET_SOCKET' — serving members' sessions live there. This harness must run on its own namespaced socket (OC_NAMESPACE)." >&2
    return 2
  fi
  return 0
}

# sg_own_record LEDGER VALUE — write down something we just created, at the
# moment we create it. The ledger is the ONLY authority for what may be killed.
sg_own_record() {
  local ledger="${1:?}" value="${2:?}"
  printf '%s\n' "$value" >> "$ledger"
}

# sg_own_kill_sessions SOCKET LEDGER — kill exactly the session names in the
# ledger, on the given socket, one explicit `-t <name>` each.
sg_own_kill_sessions() {
  local socket="${1:-}" ledger="${2:-}"
  sg_own_socket_assert "$socket" || return 2
  if [[ -z "$ledger" || ! -s "$ledger" ]]; then
    echo "[ownedkill] no session ledger at '${ledger:-<unset>}' — killing NOTHING. A leaked session is recoverable; a wrong kill is not." >&2
    return 0
  fi
  local name
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    echo "[ownedkill] kill-session -t $name (socket $socket, from the ledger)" >&2
    tmux -L "$socket" kill-session -t "$name" 2>/dev/null
  done < "$ledger"
  return 0
}

# sg_own_kill_pids LEDGER [SIGNAL] — same rule for processes: exact pids we
# recorded. SIGNAL defaults to TERM.
# Never a name, never a pattern; `pkill -f` / `killall` are banned outright
# because the fleet runs the same binaries with the same argv.
sg_own_kill_pids() {
  local ledger="${1:-}" sig="${2:-TERM}"
  if [[ -z "$ledger" || ! -s "$ledger" ]]; then
    echo "[ownedkill] no pid ledger at '${ledger:-<unset>}' — killing NOTHING." >&2
    return 0
  fi
  local pid
  while IFS= read -r pid; do
    [[ "$pid" =~ ^[0-9]+$ ]] || continue
    echo "[ownedkill] kill -$sig $pid (from the ledger)" >&2
    kill "-$sig" "$pid" 2>/dev/null
  done < "$ledger"
  return 0
}

# sg_own_wait_pids LEDGER SECONDS — wait for the ledger's pids to exit: a
# supervisor still alive after its kill can respawn what the next step removes.
sg_own_wait_pids() {
  local ledger="${1:-}" secs="${2:-15}" pid alive i
  [[ -n "$ledger" && -s "$ledger" ]] || return 0
  for (( i = 0; i < secs; i++ )); do
    alive=0
    while IFS= read -r pid; do
      [[ "$pid" =~ ^[0-9]+$ ]] || continue
      kill -0 "$pid" 2>/dev/null && alive=1
    done < "$ledger"
    [[ "$alive" -eq 0 ]] && return 0
    sleep 1
  done
  echo "[ownedkill] WARN: a ledger pid is still alive ${secs}s after its kill — read $ledger." >&2
  return 1
}

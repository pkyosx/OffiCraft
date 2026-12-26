#!/usr/bin/env bash
# e2e_test/seven_gate/lib/ochome.sh — remove this run's member home at teardown.
#
# The warden's per-run namespace (OC_SG_NAMESPACE, minted by run.sh) keys its
# data root: shared/namespace.go OfficraftRootFor → $HOME/.officraft-<ns>.
# Under it sit agents/<member>/.oc-env (a copy of secret env vars), .oc-token and
# an ocagent copy, so a run that leaves it behind leaves credentials behind.
#
# Deleting it is only safe once nothing can still be writing there, so every
# check below fails CLOSED: a check that cannot answer leaves the directory in
# place with a WARN line. A leaked directory is visible and recoverable; a
# directory removed under a live warden is neither.

SG_OCHOME_PREFIX_NAME=".officraft-sg-"
# shared/namespace.go WardenLabel + WardenLabelFor.
SG_OCHOME_WARDEN_LABEL="com.officraft.ocwarden"

sg_ochome_warn() { echo "[teardown] WARN: OC_HOME NOT removed — $*" >&2; }

# sg_ochome_for NS — the warden's data root for NS.
sg_ochome_for() { printf '%s/.officraft-%s\n' "$HOME" "$1"; }

# sg_ochome_resolve PATH — sets SG_OCHOME_REAL to the physical absolute path and
# returns 0 only if it is a real directory directly under
# <physical $HOME>/.officraft-sg-*; otherwise returns 1 with SG_OCHOME_WHY set.
sg_ochome_resolve() {
  local p="$1" real_home real rest
  SG_OCHOME_REAL=""; SG_OCHOME_WHY=""
  [ -n "$p" ] || { SG_OCHOME_WHY="empty path"; return 1; }
  case "$p" in /*) ;; *) SG_OCHOME_WHY="not an absolute path: '$p'"; return 1 ;; esac
  case "$p/" in */../*|*/./*) SG_OCHOME_WHY="path has a '.' or '..' component: '$p'"; return 1 ;; esac
  if [ -z "${HOME:-}" ] || [ "$HOME" = "/" ]; then SG_OCHOME_WHY="HOME is empty or '/'"; return 1; fi
  real_home="$(cd -P "$HOME" 2>/dev/null && pwd -P)" || real_home=""
  [ -n "$real_home" ] && [ "$real_home" != "/" ] || { SG_OCHOME_WHY="HOME '$HOME' does not resolve"; return 1; }
  # A symlink here would make rm act on wherever it points; refuse it outright
  # rather than resolve it.
  [ -L "${p%/}" ] && { SG_OCHOME_WHY="'$p' is a symlink"; return 1; }
  [ -d "$p" ] || { SG_OCHOME_WHY="'$p' is not a directory"; return 1; }
  real="$(cd -P "$p" 2>/dev/null && pwd -P)" || real=""
  [ -n "$real" ] || { SG_OCHOME_WHY="'$p' does not resolve"; return 1; }
  rest="${real#"$real_home/$SG_OCHOME_PREFIX_NAME"}"
  if [ "$rest" = "$real" ] || [ -z "$rest" ]; then
    SG_OCHOME_WHY="'$real' is not under '$real_home/$SG_OCHOME_PREFIX_NAME'"; return 1
  fi
  case "$rest" in */*) SG_OCHOME_WHY="'$real' is not directly under '$real_home'"; return 1 ;; esac
  SG_OCHOME_REAL="$real"
}

# sg_ochome_open_count REAL — prints how many open-file lines (any process) name
# REAL or something under it. Returns 1 when lsof gave no usable answer in time.
# The listing is unfiltered (`lsof +D` walks the tree and is very slow) and runs
# under a deadline, killed by its exact pid, so teardown cannot hang on it.
sg_ochome_open_count() {
  local real="$1" out pid i=0 limit="${SG_OCHOME_LSOF_TENTHS:-300}"
  command -v lsof >/dev/null 2>&1 || return 1
  out="$(mktemp "${TMPDIR:-/tmp}/sg-ochome-lsof.XXXXXX")" || return 1
  lsof -nPw >"$out" 2>/dev/null &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    i=$((i + 1))
    if [ "$i" -gt "$limit" ]; then
      kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; rm -f "$out"; return 1
    fi
    sleep 0.1
  done
  wait "$pid" 2>/dev/null
  # Every real listing includes lsof's own files, so an empty one is a failure.
  [ -s "$out" ] || { rm -f "$out"; return 1; }
  awk -v r="$real" '
    index($0, r "/") { n++; next }
    length($0) >= length(r) && substr($0, length($0) - length(r) + 1) == r { n++ }
    END { print n + 0 }' "$out"
  rm -f "$out"
}

# sg_ochome_cleanup NS [PID_LEDGER] — remove $HOME/.officraft-NS.
#   0 = removed, or there was nothing to remove
#   1 = left in place; one WARN line on stderr says why
# PID_LEDGER is actors/live.sh's owned-pids file: a recorded pid still alive
# means the warden is not down yet.
sg_ochome_cleanup() {
  local ns="${1:-}" ledger="${2:-}" p label state pid n
  if [ -z "$ns" ]; then sg_ochome_warn "this run has no namespace, so there is no OC_HOME it owns"; return 1; fi
  [[ "$ns" =~ ^[a-z0-9-]{1,16}$ ]] || { sg_ochome_warn "namespace '$ns' is not the warden's [a-z0-9-]{1,16}"; return 1; }
  p="$(sg_ochome_for "$ns")"
  if [ ! -e "$p" ] && [ ! -L "$p" ]; then
    echo "[teardown] OC_HOME $p absent — nothing to remove"; return 0
  fi
  sg_ochome_resolve "$p" || { sg_ochome_warn "refusing $p: $SG_OCHOME_WHY"; return 1; }

  label="$SG_OCHOME_WARDEN_LABEL.$ns"
  if [ "$(uname -s)" = Darwin ]; then
    command -v launchctl >/dev/null 2>&1 \
      || { sg_ochome_warn "launchctl not found, cannot confirm $label is booted out — leaving $SG_OCHOME_REAL"; return 1; }
    if launchctl print "gui/$(id -u)/$label" >/dev/null 2>&1; then
      sg_ochome_warn "launchd label $label is still loaded — leaving $SG_OCHOME_REAL"; return 1
    fi
  else
    # An unknown unit answers "inactive". No answer at all means there is no user manager to ask.
    state="$(XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" \
      systemctl --user show --property=ActiveState --value "$label.service" 2>/dev/null)" || state=""
    case "$state" in
      inactive|failed) ;;
      "") sg_ochome_warn "systemctl --user gave no answer, cannot confirm $label is stopped — leaving $SG_OCHOME_REAL"; return 1 ;;
      *) sg_ochome_warn "systemd unit $label.service is $state — leaving $SG_OCHOME_REAL"; return 1 ;;
    esac
  fi
  if [ -n "$ledger" ] && [ -f "$ledger" ]; then
    while IFS= read -r pid; do
      case "$pid" in ''|*[!0-9]*) continue ;; esac
      if kill -0 "$pid" 2>/dev/null; then
        sg_ochome_warn "warden pid $pid (from $ledger) is still alive — leaving $SG_OCHOME_REAL"; return 1
      fi
    done < "$ledger"
  fi
  n="$(sg_ochome_open_count "$SG_OCHOME_REAL")" \
    || { sg_ochome_warn "lsof gave no answer, cannot confirm nothing uses it — leaving $SG_OCHOME_REAL"; return 1; }
  if [ "${n:-0}" -gt 0 ]; then
    sg_ochome_warn "$n open file(s) under it (lsof) — leaving $SG_OCHOME_REAL"; return 1
  fi

  rm -rf -- "$SG_OCHOME_REAL"
  if [ -e "$SG_OCHOME_REAL" ]; then
    sg_ochome_warn "rm -rf left $SG_OCHOME_REAL behind — remove it by hand"; return 1
  fi
  echo "[teardown] removed this run's OC_HOME $SG_OCHOME_REAL"
}

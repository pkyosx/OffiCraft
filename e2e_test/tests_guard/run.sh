#!/usr/bin/env bash
# e2e_test/tests_guard/run.sh — HERMETIC unit tests for the T-8aa1 isolation
# layer in e2e_test/lib/oc_lifecycle.sh: the live-fleet guard + the namespace
# allocator (oc_resolve_instance) + the derivation helpers.
#
# WHY bats-free: e2e_test/ has no shell-test harness. This is a tiny, dependency-
# free runner (assert helpers + a PATH shim that stubs EVERY external command the
# guard/allocator touches) so it can run inside bin/ci.sh on ANY host — including
# a LIVE fleet host — WITHOUT touching the real launchctl/tmux/lsof/fleet. The
# stubs return controlled output and NOTHING real is mutated.
# ⚠️ It used to say "NO teardown path is ever exercised", and that is no longer
# true: cases 20b/20e/20f drive the real setup.sh → run_all.sh → teardown.sh
# chain. The narrower property that does hold — and, more to the point, the one
# this file PINS rather than merely asserts — is that teardown reaches the disk
# only through the record-only seam, against a throwaway tree: case 20e pins the
# seam as teardown.sh's only way out, and 19c/20c/20f keep a sentinel in that
# tree and fail if anything deletes it. So it records what it would have removed
# instead of removing it. That is what makes this safe on a live fleet host;
# "no teardown code runs at all" is not, and has not been for a while.
#
# SCOPE — what decides which cases run
# NOTHING discovers anything here. This file IS the suite: every case is a
# literal block in this one script, run top to bottom, and there is no per-file
# collection step that would notice a block that stopped existing. So deleting or
# short-circuiting a case block does not fail — it silently runs less, and
# PASS/FAIL only ever count what was actually reached. `FAIL -eq 0` answers "did
# anything fail?", not "did anything run?", exactly like the rc of a test runner.
# That is why there is a PASS FLOOR at the bottom of this file. Read its comment
# for what it does and does NOT catch — it is a floor, so it catches the suite
# being gutted, not one case going missing.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIB="$HERE/../lib/oc_lifecycle.sh"
[[ -f "$LIB" ]] || { echo "FATAL: lib not found at $LIB" >&2; exit 2; }

PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf '  ok   — %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  FAIL — %s\n' "$1"; }
check(){ # check DESC EXPECTED ACTUAL
  if [[ "$2" == "$3" ]]; then ok "$1"; else bad "$1 (want '$2' got '$3')"; fi
}

# ── PATH shim: stub every external command the guard/allocator invokes ───────
SHIMDIR="$(mktemp -d -t oc-guard-shim.XXXXXX)"
TRIPWIRE="$SHIMDIR/.tripwire"
: > "$TRIPWIRE"
trap 'rm -rf "$SHIMDIR"' EXIT

cat > "$SHIMDIR/launchctl" <<'SH'
#!/usr/bin/env bash
# Only two verbs matter to the code under test: `print` (read-only detection) and
# `bootout` (MUST never be reached by a guard/allocator — tripwire if it is).
if [[ "$1" == "bootout" ]]; then
  if [[ "${SHIM_ALLOW_TEARDOWN:-0}" == "1" ]]; then
    echo "launchctl $*" >> "$SHIM_TEARDOWN_LOG"
  else
    echo "TRIPWIRE launchctl bootout $*" >> "$SHIM_TRIPWIRE"
  fi
  exit 0
fi
if [[ "$1" == "print" ]]; then
  case "$2" in
    */com.officraft.ocwarden) [[ "${SHIM_WARDEN:-0}" == "1" ]] && exit 0 || exit 1 ;;
    *) exit 1 ;;
  esac
fi
exit 0
SH

cat > "$SHIMDIR/lsof" <<'SH'
#!/usr/bin/env bash
# Answer LISTEN queries: exit 0 (occupied) iff the -iTCP:<port> is in SHIM_LISTEN_PORTS.
port=""
for a in "$@"; do case "$a" in -iTCP:*) port="${a#-iTCP:}";; esac; done
case " ${SHIM_LISTEN_PORTS:-} " in *" $port "*) exit 0 ;; *) exit 1 ;; esac
SH

cat > "$SHIMDIR/tmux" <<'SH'
#!/usr/bin/env bash
# forms used: `-L <sock> ls`  and  `-L <sock> ls -F '#S'`. Sessions in
# SHIM_SESSIONS (newline-sep) belong to the canonical socket 'officraft'.
sock="$2"
if [[ "${3:-}" == "ls" ]]; then
  if [[ "$sock" == "officraft" && -n "${SHIM_SESSIONS:-}" ]]; then
    [[ "${4:-}" == "-F" ]] && printf '%s\n' "$SHIM_SESSIONS"
    exit 0
  fi
  exit 1
fi
exit 0
SH

cat > "$SHIMDIR/ioreg" <<'SH'
#!/usr/bin/env bash
# The hardware-identity anchor (T-e1dd). Emits the one line the guard's awk reads.
# SHIM_HW_UUID drives it; empty = the "cannot read a UUID" case. This is a PATH
# stub on purpose and NOT an env override in the guard itself: production must
# have no way to be told what machine it is on.
printf '    "IOPlatformUUID" = "%s"\n' "${SHIM_HW_UUID-00000000-0000-0000-0000-FEEDFACE0000}"
SH

# Stand-in machines. The real pins live only in the operator's pins file, never
# in the repo, so the digests here are the SHA-256 of stand-in strings
# ("stand-in-prod-station", "stand-in-test-machine", "stand-in-host"); the shasum
# stub answers them for the stand-in UUIDs and name, and e1dd_home writes them
# into each throwaway $HOME's pins file. Do not put a real machine's digest here.
export SHIM_PROD_UUID="AAAAAAAA-0000-0000-0000-00000000C0DE"
export SHIM_PROD_SHA256="83a96ec36b52abb45bfdd326079929ed06f298e625db14cd255cc3ee9e2111b5"
export SHIM_TEST_UUID="BBBBBBBB-0000-0000-0000-00000000C0DE"
export SHIM_TEST_SHA256="1d64316035a2f0ade84d4c0f75313eed2cab0236973ca41fec0913de295de6de"
export SHIM_TEST_NAME="stand-in-host"
export SHIM_TEST_NAME_SHA256="22e4d6ac62c6990b9b7d3c71d58fc99d1611fab342804534b52895fbe85fdec0"
SHIM_REAL_SHASUM="$(command -v shasum || true)"
SHIM_REAL_SHA256SUM="$(command -v sha256sum || true)"
export SHIM_REAL_SHASUM SHIM_REAL_SHA256SUM
cat > "$SHIMDIR/shasum" <<'SH'
#!/usr/bin/env bash
# SHIM_SHA_MODE=fail → the hasher errors; empty → it exits 0 printing nothing.
real() {
  if [[ -n "$SHIM_REAL_SHASUM" ]]; then "$SHIM_REAL_SHASUM" "$@"; else "$SHIM_REAL_SHA256SUM" "${@:3}"; fi
}
[[ "$*" == "-a 256" ]] || { real "$@"; exit; }
case "${SHIM_SHA_MODE:-}" in
  fail) exit 1 ;;
  empty) exit 0 ;;
esac
# The trailing x keeps a trailing newline, which $() would strip: hashing
# "UUID\n" instead of "UUID" must not match a stand-in.
in="$(cat; printf x)"; in="${in%x}"
case "$in" in
  "$SHIM_PROD_UUID") echo "$SHIM_PROD_SHA256  -" ;;
  "$SHIM_TEST_UUID") echo "$SHIM_TEST_SHA256  -" ;;
  "$SHIM_TEST_NAME") echo "$SHIM_TEST_NAME_SHA256  -" ;;
  *) printf '%s' "$in" | real -a 256 ;;
esac
SH
cat > "$SHIMDIR/scutil" <<'SH'
#!/usr/bin/env bash
[[ "$*" == "--get LocalHostName" ]] || exit 1
printf '%s\n' "${SHIM_LOCALHOSTNAME-some-other-host}"
SH
chmod +x "$SHIMDIR"/shasum "$SHIMDIR"/scutil

cat > "$SHIMDIR/ssh" <<'SH'
#!/usr/bin/env bash
# Stands in for the second machine. It EXECUTES the probe command the guard sent,
# in a real shell, against a fake remote $HOME — rather than printing canned
# answers. That difference matters: the probe nests `awk -F\"` and `\$4` inside a
# double-quoted command substitution inside a single-quoted remote command, and a
# canned-answer shim would keep every assertion green while a broken escaping
# silently returned an empty UUID from every real host — which is fail-OPEN.
#
# SHIM_SSH_FAIL   → unreachable host (must be fail-closed)
# SHIM_SSH_SILENT → an ssh that exits 0 having run nothing (ForceCommand, a
#                   restricted shell, an rc file that returns early). Also
#                   fail-closed: a probe that did not run is not a clean host.
[[ "${SHIM_SSH_FAIL:-0}" == "1" ]] && { echo "ssh: connect to host ${*: -2:1} port 22: Operation timed out" >&2; exit 255; }
[[ "${SHIM_SSH_SILENT:-0}" == "1" ]] && exit 0
# SHIM_SSH_NOISE → a line the remote emits before the probe's own output. Two
# flavours matter: ordinary stderr chatter (the ubiquitous known-hosts warning),
# which must be TOLERATED, and marker-shaped output, which must REFUSE.
[[ -n "${SHIM_SSH_NOISE:-}" ]] && printf '%s\n' "$SHIM_SSH_NOISE" >&2
cmd="${!#}"   # last arg = the remote command
[[ "$cmd" == *IOPlatformUUID* ]] || { echo "TRIPWIRE ssh shim got an unexpected remote command: $cmd" >> "$SHIM_TRIPWIRE"; exit 3; }
# A real remote HOME, so `[ -d "$HOME/.officraft/server" ]` is answered by the
# filesystem rather than by a canned string.
rhome="$SHIM_REMOTE_HOME"
mkdir -p "$rhome"
[[ "${SHIM_REMOTE_SERVER_TREE:-0}" == "1" ]] && mkdir -p "$rhome/.officraft/server"
# SHIM_REMOTE_TOOLS=none reproduces the real thing an ssh non-login shell does:
# Homebrew's bin dir is absent, so `tmux` is simply not found. Without this the
# harness guarantees every remote tool resolves and can never catch a probe that
# asks a question the far side cannot answer.
# The probe exports the remote Homebrew bin dir itself (gotcha #2). Rewrite that
# literal to OUR stub dir, or the command resolves the REAL tmux/launchctl of
# whatever machine this suite runs on — which both defeats the fake remote host
# and makes the result depend on the test machine's own fleet state.
rbin="$SHIM_REMOTE_BIN"
[[ "${SHIM_REMOTE_TOOLS:-all}" == "notmux" ]] && rbin="${SHIM_REMOTE_BIN}-notmux"
# Tripwire on the literal, same reason as the IOPlatformUUID one above: if
# OC_REMOTE_PATH_PREFIX ever names a different path this rewrite silently stops
# matching — and since the shim also puts $rbin on PATH unconditionally, every
# assertion would stay green while the real prefix was wrong.
[[ "$cmd" == *"/opt/homebrew/bin"* ]] || { echo "TRIPWIRE ssh shim: the probe command no longer contains the /opt/homebrew/bin literal this shim rewrites — OC_REMOTE_PATH_PREFIX changed: $cmd" >> "$SHIM_TRIPWIRE"; exit 3; }
cmd="${cmd//\/opt\/homebrew\/bin/$rbin}"
# PATH IS THE FIXTURE. Borrowing this host's /usr/bin here made "the tool is
# absent" an accident of the RUNNER rather than something the fixture builds:
# macOS has no /usr/bin/tmux, ubuntu-latest does, so the notmux case leaked the
# runner's real tmux, the probe answered live_agents=0, the guard passed, and
# the suite sailed into the teardown it plants on purpose — green on one OS,
# red on the other, testing nothing on either. $SHIM_REMOTE_BASE carries ONLY
# the generic tools the probe genuinely needs (awk/grep/id); every tool whose
# presence the test is ASSERTING ON lives in $rbin, under the fixture's control.
HOME="$rhome" PATH="$rbin:$SHIM_REMOTE_BASE" /bin/sh -c "$cmd"
SH

# The second machine's own tools, resolved on the far side of the ssh shim. They
# are SEPARATE from the local stubs on purpose: the guard must read the REMOTE
# host's identity, and a shim that answered with the local UUID would hide a guard
# that looks at the wrong machine — the exact bug this remote check exists to fix.
mkdir -p "$SHIMDIR/remote-bin"
cat > "$SHIMDIR/remote-bin/ioreg" <<'SH'
#!/usr/bin/env bash
printf '    "IOPlatformUUID" = "%s"\n' "${SHIM_REMOTE_HW-00000000-0000-0000-0000-FEEDFACE0001}"
SH
cat > "$SHIMDIR/remote-bin/launchctl" <<'SH'
#!/usr/bin/env bash
# Only `print` is reachable from the read-only probe. A bootout here would mean
# the guard is mutating the remote host, which it must never do.
if [[ "$1" == "print" ]]; then
  case "$2" in
    */com.officraft.ocwarden) [[ "${SHIM_REMOTE_WARDEN:-0}" == "1" ]] && exit 0 || exit 1 ;;
    *) exit 1 ;;
  esac
fi
echo "TRIPWIRE remote launchctl called with a non-print verb: $*" >> "$SHIM_TRIPWIRE"
exit 0
SH
cat > "$SHIMDIR/remote-bin/tmux" <<'SH'
#!/usr/bin/env bash
# The relocate target's agent sessions. Separate from the local tmux stub so a
# guard reading the LOCAL session list instead of the remote one is visible.
if [[ "${3:-}" == "ls" ]]; then
  [[ "${SHIM_REMOTE_AGENTS:-0}" == "1" ]] || exit 1
  [[ "${4:-}" == "-F" ]] && printf 'member-m-remote1\n'
  exit 0
fi
exit 0
SH
chmod +x "$SHIMDIR"/remote-bin/ioreg "$SHIMDIR"/remote-bin/launchctl "$SHIMDIR"/remote-bin/tmux
# The same stubs MINUS tmux. That is the real shape of gotcha #2: `ioreg`
# (/usr/sbin) and `launchctl` (/bin) are on an ssh non-login PATH, `tmux` is in
# Homebrew and is not — which is why a missing PATH export takes out exactly the
# liveness question and nothing else.
mkdir -p "$SHIMDIR/remote-bin-notmux"
cp "$SHIMDIR"/remote-bin/ioreg "$SHIMDIR"/remote-bin/launchctl "$SHIMDIR/remote-bin-notmux/"
export SHIM_REMOTE_BIN="$SHIMDIR/remote-bin"
# The generic half of the fake remote's PATH: the tools the probe legitimately
# needs that are NOT part of any assertion (awk, grep, id). Resolved through
# `command -v` so this works on both macOS and Linux, and kept deliberately
# small — anything not listed here is, from the probe's point of view, absent,
# which is what lets the fixture DECIDE that a tool cannot be found.
_rbase="$SHIMDIR/remote-base"
mkdir -p "$_rbase"
# `bash` is in that list although nothing in the probe calls it: every stub in
# $rbin carries a `/usr/bin/env bash` shebang, and `env` resolves its argument
# through PATH — a base dir without bash makes the fixture's own stubs
# unrunnable while leaving them perfectly present, which reads downstream as
# "the far side answered nothing" and takes out every remote case at once.
for _t in awk grep id bash; do
  _p="$(command -v "$_t" 2>/dev/null || true)"
  # An ABSOLUTE path, not merely a non-empty answer. `command -v` reports an
  # exported shell function as the bare word, and `ln -sf awk .../remote-base/awk`
  # then makes a symlink pointing at itself: ELOOP, which the far side cannot tell
  # apart from "that tool is not installed" — the exact disguise this whole commit
  # is about, rebuilt one level down in the thing meant to prevent it.
  [[ "$_p" == /* ]] || { echo "tests_guard: cannot build the fake remote PATH — '$_t' did not resolve to an absolute path on this machine (got: '${_p:-<nothing>}')" >&2; exit 2; }
  ln -sf "$_p" "$_rbase/$_t"
done
unset _t _p
# TRIPWIRE, checked before any case runs. If a tool the fixture withholds ever
# becomes reachable through this base dir again, say so loudly HERE — the
# alternative is what actually happened: the affected cases keep passing on the
# OS that happens to lack the tool, and on the OS that has it they fail as an
# unrelated-looking guard bug.
# The list is DERIVED from the stubs rather than written out, so a tool added to
# remote-bin/ later is protected the day it is added. Spelling it out meant the
# protection silently did not extend to anything new — and a guard that covers
# only what someone remembered to list is the shape this suite exists to catch.
# `ssh` is appended because the fake remote must never reach a real one.
# Array glob, not `$(… printf '%s\n' *)`. Unquoted command substitution word-splits
# and RE-GLOBS: with remote-bin/ empty the `*` survives literally and expands
# against the caller's cwd, so the loop iterates repo files, matches nothing, and
# the tripwire passes — checking nothing, silently. Whitespace or a glob character
# in a stub name skips that stub the same quiet way. That is the very failure this
# tripwire exists to catch, one level down, so the empty case is made loud too.
_stubs=("$SHIMDIR"/remote-bin/*)
[[ -e "${_stubs[0]}" ]] || { echo "tests_guard: remote-bin/ is empty — the base-dir tripwire would be checking nothing" >&2; exit 2; }
for _t in "${_stubs[@]##*/}" ssh; do
  if PATH="$_rbase" command -v "$_t" >/dev/null 2>&1; then
    echo "tests_guard: the fake remote base dir resolves '$_t' — the fixture no longer controls whether that tool exists on the far side" >&2
    exit 2
  fi
done
unset _t
export SHIM_REMOTE_BASE="$_rbase"
unset _rbase _stubs

chmod +x "$SHIMDIR"/launchctl "$SHIMDIR"/lsof "$SHIMDIR"/tmux "$SHIMDIR"/ioreg "$SHIMDIR"/ssh

# These stubs are enabled ONLY by the hermetic teardown regression below.  They
# record every mutating surface instead of touching the host, which lets the
# test reject a canonical label/root/token target without ever exercising a
# real warden teardown.
cat > "$SHIMDIR/ocwarden" <<'SH'
#!/usr/bin/env bash
echo "ocwarden namespace=${OC_NAMESPACE:-<unset>} args=$*" >> "$SHIM_TEARDOWN_LOG"
exit 0
SH
cat > "$SHIMDIR/rm" <<'SH'
#!/usr/bin/env bash
if [[ "${SHIM_ALLOW_TEARDOWN:-0}" == "1" ]]; then
  # The BRACE GROUP is load-bearing. Written as three bare printfs with the
  # redirection on the last one only, the first two go to stdout and the log
  # receives a lone newline (0x0a) — no rm target is ever recorded, so every
  # tripwire that greps this log matches nothing and passes unconditionally.
  # Case (18c) is the permanent proof that this records what it claims.
  { printf 'rm'; printf ' <%s>' "$@"; printf '\n'; } >> "$SHIM_TEARDOWN_LOG"
  exit 0
fi
exec /bin/rm "$@"
SH
chmod +x "$SHIMDIR"/ocwarden "$SHIMDIR"/rm
export SHIM_TRIPWIRE="$TRIPWIRE"
export PATH="$SHIMDIR:$PATH"

# run_guard — source the lib + run a guard/allocator snippet in a SUBSHELL with a
# clean, controlled env. Echoes "<exit_code>". Stderr is captured to $GLOG.
GLOG="$SHIMDIR/.glog"
run_snippet() {
  local snippet="$1"; shift
  ( set +e
    # clean the isolation env so each case is deterministic.
    unset OC_NS OC_E2E_ALLOW_CANONICAL OC_E2E_NS OC_E2E_NS_PORT OC_E2E_PINS_FILE 2>/dev/null || true
    export HOME="${TEST_HOME:-/tmp/oc-guard-home}"
    # SNIPPET_LIB lets a NEGATIVE CONTROL source a deliberately mutated copy of
    # the lib (see 18c/18d) so the tripwires' discriminating power is pinned.
    source "${SNIPPET_LIB:-$LIB}" >/dev/null 2>&1
    eval "$snippet"
  ) >"$GLOG" 2>&1
  echo $?
}

# Discover the CURRENT canonical serve port from the single source of truth
# (same derivation the lib itself does from server/ocserverd/config.go) —
# NOT a hardcoded literal, so this test file doesn't become a drift site of
# its own the next time the port changes (T-b76b follow-up: Kyle's review
# note — hardcoding "7755" here would just be swapping one stale literal for
# another).
CANON_PORT="$(run_snippet 'printf "PORT=%s\n" "$OC_CANONICAL_SERVE_PORT"' >/dev/null; grep '^PORT=' "$GLOG" | cut -d= -f2)"
[[ -n "$CANON_PORT" ]] || { echo "FATAL: could not discover OC_CANONICAL_SERVE_PORT via $LIB" >&2; exit 2; }

echo "[tests_guard] hermetic isolation-layer unit tests"

# ── 1) live warden + CANONICAL mode → guard DIES ─────────────────────────────
rc="$(SHIM_WARDEN=1 run_snippet 'OC_NS=""; oc_live_fleet_guard')"
[[ "$rc" != "0" ]] && ok "live warden + canonical → guard dies (rc=$rc)" || bad "live warden + canonical → guard should die"
grep -q 'LIVE-FLEET GUARD' "$GLOG" && ok "die message names LIVE-FLEET GUARD" || bad "die message missing LIVE-FLEET GUARD marker"

# ── 2) no live fleet + CANONICAL → guard PASSES ──────────────────────────────
rc="$(SHIM_WARDEN=0 SHIM_LISTEN_PORTS="" SHIM_SESSIONS="" run_snippet 'OC_NS=""; oc_live_fleet_guard')"
check "no fleet + canonical → guard passes" "0" "$rc"

# ── 3) live warden + NAMESPACE mode → guard COEXISTS (passes) ─────────────────
rc="$(SHIM_WARDEN=1 run_snippet 'OC_NS="e2eabc123"; oc_live_fleet_guard')"
check "live warden + namespace → guard coexists (returns 0)" "0" "$rc"
grep -q 'coexist' "$GLOG" && ok "namespace-mode guard logs coexistence" || bad "namespace-mode guard should log coexistence"

# ── 4) detection fires on a member-* session on the canonical socket ──────────
rc="$(SHIM_WARDEN=0 SHIM_LISTEN_PORTS="" SHIM_SESSIONS="member-m-abc123" \
      run_snippet 'oc_detect_live_canonical_fleet | grep -c "canonical tmux socket" >/dev/null')"
check "member-* on canonical socket is detected" "0" "$rc"

# ── 5) detection fires on a canonical-port listener (port from CANON_PORT) ───
rc="$(SHIM_WARDEN=0 SHIM_LISTEN_PORTS="$CANON_PORT" SHIM_SESSIONS="" \
      run_snippet "oc_detect_live_canonical_fleet | grep -c 'serve port $CANON_PORT' >/dev/null")"
check "canonical $CANON_PORT listener is detected" "0" "$rc"

# ── 6) detection is EMPTY on a clean host ────────────────────────────────────
rc="$(SHIM_WARDEN=0 SHIM_LISTEN_PORTS="" SHIM_SESSIONS="" \
      run_snippet 'out="$(oc_detect_live_canonical_fleet)"; [[ -z "$out" ]]')"
check "clean host → detection empty" "0" "$rc"

# ── 7) NAMESPACE allocation: every axis is non-canonical ─────────────────────
run_snippet 'oc_resolve_instance
  printf "NS=%s\n" "$OC_NS"
  printf "PORT=%s\n" "${LOCAL_BASE##*:}"
  printf "SERVE=%s\n" "$SERVE_LABEL"
  printf "WARDEN=%s\n" "$WARDEN_LABEL"
  printf "ROOT=%s\n" "$OC_ROOT"
  printf "SOCK=%s\n" "$TMUX_SOCKET_LOCAL"' >/dev/null
NS="$(grep '^NS=' "$GLOG" | cut -d= -f2)"
PORT="$(grep '^PORT=' "$GLOG" | cut -d= -f2)"
SERVE="$(grep '^SERVE=' "$GLOG" | cut -d= -f2)"
WARDEN="$(grep '^WARDEN=' "$GLOG" | cut -d= -f2)"
ROOT="$(grep '^ROOT=' "$GLOG" | cut -d= -f2)"
SOCK="$(grep '^SOCK=' "$GLOG" | cut -d= -f2)"
[[ "$NS" =~ ^[a-z0-9-]{1,16}$ ]] && ok "ns '$NS' matches product charset [a-z0-9-]{1,16}" || bad "ns '$NS' violates charset"
[[ "$PORT" != "$CANON_PORT" && "$PORT" != "8766" && "$PORT" != "8790" && "$PORT" != "8791" && "$PORT" != "8795" ]] \
  && ok "port $PORT is non-canonical/non-reserved" || bad "port $PORT collides with a reserved port"
[[ "$SERVE" == "com.officraft.serve.$NS" ]] && ok "serve label namespaced ($SERVE)" || bad "serve label wrong: $SERVE"
[[ "$WARDEN" == "com.officraft.ocwarden.$NS" && "$WARDEN" != "com.officraft.ocwarden" ]] \
  && ok "warden label namespaced ($WARDEN)" || bad "warden label wrong: $WARDEN"
[[ "$ROOT" == *"/.officraft-$NS" && "$ROOT" != *"/.officraft" ]] \
  && ok "root namespaced ($ROOT)" || bad "root wrong: $ROOT"
[[ "$SOCK" == "officraft-$NS" && "$SOCK" != "officraft" ]] \
  && ok "tmux socket namespaced ($SOCK)" || bad "socket wrong: $SOCK"

# ── 8) CANONICAL escape hatch: axes resolve to the canonical port ─────────────
# T-191d: the port the 0c guard verifies free (SINGLE_PROD_PORTS[0]) and the port
# this run actually OWNS (LOCAL_BASE/PUBLIC_HOST → oc_fresh_install pins serve to
# ${LOCAL_BASE##*:}) MUST be the SAME canonical port. The old bug: the canonical
# branch set SINGLE_PROD_PORTS to the dynamic CANON_PORT but left LOCAL_BASE at a
# hardcoded 8770, so the guard watched one port while the install bound another —
# and this test only checked SINGLE_PROD_PORTS, so it stayed green. Now assert the
# owned port too, AND that it equals the guarded port (the coupling invariant),
# against CANON_PORT (SSOT-derived, never a hardcoded literal of its own).
run_snippet 'export OC_E2E_ALLOW_CANONICAL=1; oc_resolve_instance
  printf "NS=[%s]\n" "$OC_NS"
  printf "PORTS=%s\n" "${SINGLE_PROD_PORTS[*]}"
  printf "GUARD0=%s\n" "${SINGLE_PROD_PORTS[0]}"
  printf "LB=%s\n" "${LOCAL_BASE##*:}"
  printf "PH=%s\n" "${PUBLIC_HOST##*:}"' >/dev/null
C8_GUARD0="$(grep '^GUARD0=' "$GLOG" | cut -d= -f2)"
C8_LB="$(grep '^LB=' "$GLOG" | cut -d= -f2)"
C8_PH="$(grep '^PH=' "$GLOG" | cut -d= -f2)"
[[ "$(grep '^NS=' "$GLOG")" == "NS=[]" ]] && ok "canonical escape hatch → OC_NS empty" || bad "canonical OC_NS not empty: $(grep '^NS=' "$GLOG")"
[[ "$(grep '^PORTS=' "$GLOG")" == "PORTS=$CANON_PORT 8766" ]] && ok "canonical guard ports = $CANON_PORT 8766" || bad "canonical ports wrong: $(grep '^PORTS=' "$GLOG")"
[[ "$C8_LB" == "$CANON_PORT" ]] && ok "canonical LOCAL_BASE port == $CANON_PORT (the port this run OWNS = current canonical)" || bad "canonical LOCAL_BASE port wrong: got '$C8_LB' want '$CANON_PORT' (T-191d: guard watches a port the run does not bind)"
[[ "$C8_PH" == "$CANON_PORT" ]] && ok "canonical PUBLIC_HOST port == $CANON_PORT" || bad "canonical PUBLIC_HOST port wrong: got '$C8_PH' want '$CANON_PORT'"
[[ -n "$C8_LB" && "$C8_LB" == "$C8_GUARD0" ]] && ok "canonical coupling: owned port (LOCAL_BASE $C8_LB) == guard port (SINGLE_PROD_PORTS[0] $C8_GUARD0)" || bad "canonical DECOUPLED: owned port '$C8_LB' != guard port '$C8_GUARD0' — the exact T-191d shape (guard verifies one port, install binds another)"

# ── 9) agent_workdir is namespace-aware (a1_zombie kill-anchor safety) ────────
rc="$(run_snippet 'OC_NS="e2ex"; wd="$(agent_workdir /Users/x mira)"; [[ "$wd" == "/Users/x/.officraft-e2ex/agents/mira" ]]')"
check "agent_workdir namespaced under ns" "0" "$rc"
rc="$(run_snippet 'unset OC_NS; wd="$(agent_workdir /Users/x mira)"; [[ "$wd" == "/Users/x/.officraft/agents/mira" ]]')"
check "agent_workdir canonical when ns unset (zero-diff)" "0" "$rc"

# ── 10) TRIPWIRE: no guard/allocator ever called launchctl bootout ───────────
if [[ -s "$TRIPWIRE" ]]; then bad "launchctl bootout was invoked: $(cat "$TRIPWIRE")"; else ok "no teardown/bootout invoked by any guard/allocator path"; fi

# ── 11) T-d41a: run_all.sh must still PRINT "[run_all] specs exit=<rc>" when a
#        spec fails. This is an OUTPUT assertion, on purpose: the bug it guards
#        is rc-blind. lib/common.sh used to `set -euo pipefail`, and because it
#        is SOURCED, the `-e` leaked into run_all.sh (which deliberately runs
#        `set -uo pipefail` so it can capture rc itself). Under the leaked `-e`
#        the failing playwright subshell killed the script BEFORE `RC=$?` and
#        the echo — the run still exited non-zero with the SAME code, so a
#        rc-only assertion stays green while the diagnostic line is gone.
#        "Failed for the wrong reason" and "correctly reported the failure"
#        share one exit code; only the output tells them apart.
#
#        Fidelity: the preamble (the `set -` line and the `source .../common.sh`
#        line) and the reporting tail (`RC=$?` + the echo) are lifted VERBATIM
#        from run_all.sh, so this reproduces the real interaction against the
#        real lib/common.sh. Only the playwright invocation is stood in for by a
#        subshell that exits 7 (hermetic: no browser, no server, no ports).
RUN_ALL="$HERE/../run_all.sh"
if [[ ! -f "$RUN_ALL" ]]; then
  bad "run_all.sh not found at $RUN_ALL"
else
  # Every one of these four locates a STATEMENT, so every pattern is anchored at
  # column 0 and shaped like the statement. An unanchored `-F` on the literal
  # would also match a COMMENT that merely mentions it, and then the fixture
  # below is reconstructed out of a comment: it echoes nothing and this case
  # fails naming lib/common.sh's `set -e`, which had nothing to do with it.
  # (Measured before this was anchored: one ordinary comment added to run_all.sh
  # mentioning the report line took tests_guard to PASS=152 FAIL=1 rc=1.)
  D41A_SET="$(grep -m1 -E '^set +-' "$RUN_ALL" || true)"
  D41A_SRC="$(grep -m1 -E '^source "\$HERE/lib/common\.sh"' "$RUN_ALL" || true)"
  D41A_RC="$(grep -m1 -E '^RC=\$\?' "$RUN_ALL" || true)"
  D41A_ECHO="$(grep -m1 -E '^echo "\[run_all\] specs exit=' "$RUN_ALL" || true)"
  if [[ -z "$D41A_SET" || -z "$D41A_SRC" || -z "$D41A_RC" || -z "$D41A_ECHO" ]]; then
    bad "run_all.sh no longer has the expected set/source/RC/echo shape — update guard (11)"
  else
    D41A_SH="$SHIMDIR/d41a_run_all_shape.sh"
    {
      echo '#!/usr/bin/env bash'
      echo "$D41A_SET"
      printf 'HERE=%q\n' "$(cd "$HERE/.." && pwd)"
      echo "$D41A_SRC"
      echo '( exit 7 )   # stand-in for the failing `npx playwright test` subshell'
      echo "$D41A_RC"
      echo "$D41A_ECHO"
      echo 'exit $RC'
    } > "$D41A_SH"
    D41A_OUT="$(bash "$D41A_SH" 2>&1)"; D41A_EXIT=$?
    if [[ "$D41A_OUT" == *"[run_all] specs exit=7"* ]]; then
      ok "spec failure still PRINTS '[run_all] specs exit=7' (sourcing common.sh leaks no -e)"
    else
      bad "spec-failure report line MISSING — got output '$D41A_OUT' (rc=$D41A_EXIT). \
lib/common.sh likely re-enabled 'set -e'; it is SOURCED, so -e leaks into run_all.sh \
and kills it before RC=\$? — same exit code, no diagnostic line."
    fi
    # Secondary (NOT the headline): the rc must still propagate. Deliberately
    # asserted after the output check so the output regression is what reddens.
    check "spec failure rc still propagates through run_all.sh" "7" "$D41A_EXIT"
    # And the sourced lib must not silently re-arm errexit in a non -e caller.
    rc="$(bash -c 'set -uo pipefail; source "$1" >/dev/null 2>&1; case $- in *e*) exit 1;; *) exit 0;; esac' _ "$HERE/../lib/common.sh"; echo $?)"
    check "sourcing lib/common.sh does not turn on errexit in a non-'-e' caller" "0" "$rc"
    # Converse: a caller that DID ask for -e must keep it (setup.sh et al).
    rc="$(bash -c 'set -euo pipefail; source "$1" >/dev/null 2>&1; case $- in *e*) exit 0;; *) exit 1;; esac' _ "$HERE/../lib/common.sh"; echo $?)"
    check "sourcing lib/common.sh preserves errexit for callers that set it" "0" "$rc"

    # ADJACENCY (static, complements the behavioural check above). The synthetic
    # script builds the tail adjacent BY CONSTRUCTION, so it is blind to someone
    # inserting a command between `npx playwright test` and `RC=$?` in the real
    # file. `$?` is clobbered by ANY intervening command, so a single line slipped
    # in there silently reports the WRONG rc — the line still prints, so the
    # behavioural assertion stays green. Hence a textual adjacency assertion on
    # the real run_all.sh. Comments/blank lines are NOT tolerated between them:
    # they are harmless to `$?` today, but permitting them is what makes room for
    # a command to be added later without anything reddening.
    D41A_PWLINE="$(grep -nE '^\(.*playwright test *\)' "$RUN_ALL" | head -1 | cut -d: -f1)"
    if [[ -z "$D41A_PWLINE" ]]; then
      bad "cannot locate the 'npx playwright test' line in run_all.sh — update guard (11)"
    else
      D41A_NEXT="$(sed -n "$((D41A_PWLINE+1))p" "$RUN_ALL")"
      D41A_NEXT2="$(sed -n "$((D41A_PWLINE+2))p" "$RUN_ALL")"
      [[ "$D41A_NEXT" =~ ^RC=\$\? ]] \
        && ok "RC=\$? is IMMEDIATELY after the playwright run (rc not clobbered)" \
        || bad "line after 'playwright test' is '$D41A_NEXT', expected 'RC=\$?' — anything in between clobbers \$? and run_all.sh reports the WRONG exit code while still printing the line"
      [[ "$D41A_NEXT2" == *'[run_all] specs exit=$RC'* ]] \
        && ok "the report echo immediately follows RC=\$?" \
        || bad "line after 'RC=\$?' is '$D41A_NEXT2', expected the '[run_all] specs exit=\$RC' echo"
    fi
  fi
fi

# ── 12) T-c5d4 weakness-2: webdist restore must SURFACE a failed/partial delete,
#        not swallow it. teardown.sh used `find … -delete 2>/dev/null` with no rc
#        check — a silent failure leaves a dirty webdist that a later `go build`
#        bakes into the binary it links. oc_restore_webdist_pristine now
#        checks find's rc AND re-asserts only .gitkeep remains, printing a loud
#        WARN on trouble. OUTPUT+rc assertion on purpose: a fail-closed cleanup is
#        rc-blind to a half-delete, so we assert the reason/output, not only rc.
TEARDOWN="$HERE/../teardown.sh"
if ! grep -q 'oc_restore_webdist_pristine' "$TEARDOWN"; then
  bad "teardown.sh no longer calls oc_restore_webdist_pristine — update guard (12)"
elif grep -Eq 'find .*-delete.*2>/dev/null' "$TEARDOWN"; then
  bad "teardown.sh reintroduced 'find … -delete 2>/dev/null' — the stderr swallow that hid the failure (weakness-2)"
else
  ok "teardown.sh delegates webdist cleanup to oc_restore_webdist_pristine, no stderr swallow"
  # positive control: clean, fully-removable content restores quietly, rc 0.
  WT_POS="$(mktemp -d -t oc-webdist-pos.XXXXXX)"
  touch "$WT_POS/.gitkeep" "$WT_POS/index.html"; mkdir -p "$WT_POS/assets"; touch "$WT_POS/assets/app.js"
  POS_OUT="$( ( source "$HERE/../lib/common.sh" >/dev/null 2>&1; oc_restore_webdist_pristine "$WT_POS" ) 2>&1 )"; POS_RC=$?
  check "webdist restore: clean dir returns 0" "0" "$POS_RC"
  POS_LEFT="$(find "$WT_POS" -mindepth 1 -not -name '.gitkeep' | wc -l | tr -d ' ')"
  check "webdist restore: clean dir leaves only .gitkeep" "0" "$POS_LEFT"
  case "$POS_OUT" in
    *WARN*) bad "webdist restore: clean dir must NOT warn (got: $POS_OUT)" ;;
    *restored*) ok "webdist restore: clean dir prints 'restored', no WARN (positive control)" ;;
    *) bad "webdist restore: clean dir unexpected output: $POS_OUT" ;;
  esac
  rm -rf "$WT_POS"
  # negative control: an entry -delete CANNOT remove (dir chmod 000 → EACCES) —
  # the exact failure the old 2>/dev/null swallowed. NOTE: assumes a non-root
  # runner (ci.sh runs as the developer); as root -delete would succeed and this
  # case would REDDEN (fail-closed, never a false green).
  WT_NEG="$(mktemp -d -t oc-webdist-neg.XXXXXX)"
  touch "$WT_NEG/.gitkeep"; mkdir -p "$WT_NEG/locked"; touch "$WT_NEG/locked/app.js"; chmod 000 "$WT_NEG/locked"
  NEG_OUT="$( ( source "$HERE/../lib/common.sh" >/dev/null 2>&1; oc_restore_webdist_pristine "$WT_NEG" ) 2>&1 )"; NEG_RC=$?
  chmod 755 "$WT_NEG/locked" 2>/dev/null || true
  check "webdist restore: un-removable entry returns 1 (not swallowed)" "1" "$NEG_RC"
  case "$NEG_OUT" in
    *WARN*) ok "webdist restore: a FAILED delete emits a loud WARN (weakness-2 mutant reddens)" ;;
    *) bad "webdist restore: FAILED delete produced NO warn — the silent-failure bug (got: $NEG_OUT)" ;;
  esac
  rm -rf "$WT_NEG" 2>/dev/null || true
fi

# ── 13) T-191d: a1_zombie's post-teardown "port freed" corroboration must probe
#        the port THIS run OWNED (derived from LOCAL_BASE), not a hardcoded literal.
#        A literal we never bound (the retired 8770) makes the check vacuous — it
#        stays green even when teardown leaks our real listener (retired port is
#        always free). Static assertion on the real a1_zombie_e2e.sh: the owned
#        port must be derived from LOCAL_BASE AND the clean-slate lsof must probe
#        it — reverting to a hardcoded :<port> drops both and reddens here.
A1="$HERE/../a1_zombie_e2e.sh"
if [[ ! -f "$A1" ]]; then
  bad "a1_zombie_e2e.sh not found at $A1 — update guard (13)"
else
  if grep -Fq 'owned_port="${LOCAL_BASE##*:}"' "$A1"; then
    ok "a1_zombie derives owned_port from LOCAL_BASE (not a hardcoded literal)"
  else
    bad "a1_zombie no longer derives owned_port from LOCAL_BASE — post-teardown port check may have re-hardcoded a literal (T-191d regression)"
  fi
  if grep -Fq 'lsof -nP -iTCP:"$owned_port" -sTCP:LISTEN' "$A1"; then
    ok "a1_zombie post-teardown lsof probes the OWNED port (\${LOCAL_BASE##*:}), not a stale constant"
  else
    bad "a1_zombie post-teardown lsof no longer probes \"\$owned_port\" — a vacuous hardcoded-port check would stay green when teardown leaks the real listener (T-191d)"
  fi
fi

# ── 14) T-191d(E): cross_machine.sh's LOCAL_BASE default must be the CURRENT
#        canonical serve port (SSOT-derived), never a literal.
#        cross_machine.sh is CANONICAL BY CONSTRUCTION — it does NOT call
#        oc_resolve_instance (so case (8) structurally cannot see it; that is
#        exactly how this site survived the core package) — and it PINS the
#        seeded oc.toml's serve port to ${LOCAL_BASE##*:}. A stale literal there
#        therefore makes the run BIND one port while oc_lifecycle.sh's live-fleet
#        guard watches OC_CANONICAL_SERVE_PORT: the guard clears a port nobody
#        binds. BEHAVIOURAL, not a grep-for-a-string: the real assignment line is
#        lifted verbatim out of cross_machine.sh and EVALUATED with the real lib
#        sourced, so what is asserted is the value the script actually computes.
CM="$HERE/../cross_machine.sh"
if [[ ! -f "$CM" ]]; then
  bad "cross_machine.sh not found at $CM — update guard (14)"
else
  CM_LINE="$(grep -m1 -E '^LOCAL_BASE="\$\{LOCAL_BASE:-' "$CM" || true)"
  if [[ -z "$CM_LINE" ]]; then
    bad "cross_machine.sh no longer has a 'LOCAL_BASE=\"\${LOCAL_BASE:-…}\"' default line — update guard (14)"
  else
    run_snippet 'unset LOCAL_BASE
'"$CM_LINE"'
      printf "CMLB=%s\n" "${LOCAL_BASE##*:}"' >/dev/null
    C14_LB="$(grep '^CMLB=' "$GLOG" | cut -d= -f2)"
    [[ -n "$C14_LB" && "$C14_LB" == "$CANON_PORT" ]] \
      && ok "cross_machine LOCAL_BASE default port == $CANON_PORT (SSOT-derived, evaluated from the real line)" \
      || bad "cross_machine LOCAL_BASE default port is '$C14_LB', want '$CANON_PORT' — a hardcoded/retired literal makes the canonical run BIND a port the live-fleet guard is not watching (T-191d E)"
    # Discriminating control: prove the assertion above CAN fail. Push the
    # pre-fix shape through the identical evaluation path and require it to
    # disagree with CANON_PORT — otherwise case (14) would be vacuous.
    run_snippet 'unset LOCAL_BASE
      LOCAL_BASE="${LOCAL_BASE:-http://127.0.0.1:8770}"
      printf "CMLB=%s\n" "${LOCAL_BASE##*:}"' >/dev/null
    C14_CTL="$(grep '^CMLB=' "$GLOG" | cut -d= -f2)"
    [[ "$C14_CTL" == "8770" && "$C14_CTL" != "$CANON_PORT" ]] \
      && ok "control: pre-fix shape evaluates to 8770 != $CANON_PORT (case 14 can actually redden)" \
      || bad "control broken: pre-fix shape evaluated to '$C14_CTL' — case (14) may be vacuous"
    # SENTINEL: an explicit LOCAL_BASE= override must still win. fail-closed
    # must be ACCURATE, not merely wide — the legitimate override path is the
    # only way an operator points this at a namespaced/second instance.
    run_snippet 'LOCAL_BASE="http://127.0.0.1:8799"
'"$CM_LINE"'
      printf "CMLB=%s\n" "${LOCAL_BASE##*:}"' >/dev/null
    C14_OVR="$(grep '^CMLB=' "$GLOG" | cut -d= -f2)"
    check "sentinel: explicit LOCAL_BASE override still wins in cross_machine" "8799" "$C14_OVR"
  fi
fi

# ── 15/16) T-191d(D): the TWO prod-port REFUSAL LISTS must cover the CURRENT
#        prod port, derived from the SSOT (server/ocserverd/config.go's
#        defaultPort) — not only retired literals.
#
#        WHY THIS IS THE IMPORTANT ONE: prod is live on the canonical port right
#        now. These harnesses are DESTRUCTIVE (setup/teardown kill listeners and
#        wipe state). A refusal list that enumerates only RETIRED ports is GREEN
#        while protecting nothing: an operator who sets OC_E2E_PORT /
#        OC_CONF_PORT to the CURRENT prod port walks straight into the live
#        station and the guard never speaks. T-a3ba (56f47bc) fixed the code in
#        both files but shipped NO test — nothing anywhere reddened if the
#        SSOT-derived entry were dropped again. These cases are that test.
#
#        The two sites are asserted SEPARATELY on purpose: one shared assertion
#        would redden when EITHER drifts, which actively HIDES the other site
#        being uncovered.
#
#        BEHAVIOURAL: both files are really executed. Neither reaches a side
#        effect — common.sh is pure assignment, and conformance/run.sh's refusal
#        loop sits before the venv/build/bind steps and exits 2 there.
C15_COMMON="$HERE/../lib/common.sh"
C16_CONF="$HERE/../../conformance/run.sh"

# helper: source common.sh with a given OC_E2E_PORT, capture combined output.
c15_run() { OC_E2E_PORT="$1" bash -c 'source "$1" >/dev/null' _ "$C15_COMMON" 2>&1; }

if [[ ! -f "$C15_COMMON" ]]; then
  bad "lib/common.sh not found at $C15_COMMON — update guard (15)"
else
  # (15a) CURRENT prod port refused — reddens iff common.sh's list loses its
  #       SSOT-derived entry. This is the safety hole itself.
  case "$(c15_run "$CANON_PORT")" in
    *"is a PROD port"*) ok "common.sh REFUSES the CURRENT prod port ($CANON_PORT, SSOT-derived)" ;;
    *) bad "common.sh ACCEPTED OC_E2E_PORT=$CANON_PORT — the live prod port. The 'never touch prod' guard is blind to the only port prod actually uses (T-191d D)" ;;
  esac
  # (15b) retired ports stay refused — this is an ADD, not a REPLACE. Some
  #       install may still have 8770 pinned in its oc.toml.
  case "$(c15_run 8770)" in
    *"is a PROD port"*) ok "common.sh still refuses the RETIRED 8770 (added to, not swapped for, the SSOT entry)" ;;
    *) bad "common.sh no longer refuses 8770 — retired defaults must STAY in the list (an install may still pin one)" ;;
  esac
  # (15c) SENTINEL: the legitimate isolated port must still be allowed. A guard
  #       that refuses everything is not safer, it is just broken — this repo
  #       has already shipped an over-wide fail-closed once.
  C15_OK_OUT="$(c15_run 8791)"
  case "$C15_OK_OUT" in
    *"is a PROD port"*) bad "sentinel BROKEN: common.sh refused the legitimate isolated port 8791 — fail-closed must be accurate, not wide" ;;
    *) ok "sentinel: common.sh still ACCEPTS the legitimate isolated port 8791" ;;
  esac
  # (15d) no SILENT degradation: if the SSOT cannot be parsed, common.sh must
  #       FATAL. Degrading to an empty/partial list would delete the guard while
  #       looking exactly like a healthy run. Executed against a throwaway tree
  #       with no server/ocserverd/config.go.
  C15_T="$(mktemp -d -t oc-guard-nossot.XXXXXX)"
  mkdir -p "$C15_T/e2e_test/lib"
  cp "$C15_COMMON" "$C15_T/e2e_test/lib/common.sh"
  C15_NOSSOT="$(OC_E2E_PORT=8791 bash -c 'source "$1" >/dev/null' _ "$C15_T/e2e_test/lib/common.sh" 2>&1)"
  case "$C15_NOSSOT" in
    *"could not parse"*) ok "common.sh FATALs when the SSOT (config.go defaultPort) is unparseable — no silent empty prod-port list" ;;
    *) bad "common.sh did NOT fatal with an unparseable SSOT (got: ${C15_NOSSOT:-<silence>}) — a silently empty PROD_PORTS is a guard that vanished while staying green (T-191d D)" ;;
  esac
  rm -rf "$C15_T" 2>/dev/null || true
fi

if [[ ! -f "$C16_CONF" ]]; then
  bad "conformance/run.sh not found at $C16_CONF — update guard (16)"
else
  # Stubs so the SENTINEL run below cannot proceed past the refusal gate into
  # venv creation / go build / port bind. EVERY stub emits the same marker, so
  # the sentinel proves "the gate was passed" no matter which post-gate step the
  # run happens to reach first.
  #
  # Why all three: which step comes first is ENVIRONMENT-DEPENDENT. With no
  # conformance/.venv the run tries `uv`/`python3` (line ~106); with a .venv
  # already present (e.g. a previous bin/ci.sh run in this same tree) it skips
  # straight to the `lsof` leftover-guard (line ~130). Stubbing only the venv
  # pair made this case flip to INCONCLUSIVE the moment CI had run here once.
  # All of these sit strictly AFTER the prod-port refusal loop, so reaching any
  # of them is proof the legitimate port was let through.
  C16_SHIM="$(mktemp -d -t oc-guard-conf.XXXXXX)"
  for _c in uv python3; do
    printf '#!/usr/bin/env bash\necho "SENTINEL_PAST_PROD_GATE" >&2\nexit 1\n' > "$C16_SHIM/$_c"
    chmod +x "$C16_SHIM/$_c"
  done
  # lsof: exit 0 = "port occupied" so run.sh stops at its leftover guard. This
  # stub CANNOT emit the marker — run.sh calls it as `lsof … >/dev/null 2>&1`,
  # which swallows both streams — so the evidence for that path is run.sh's own
  # post-gate "already in use" FATAL instead. Accepted below.
  printf '#!/usr/bin/env bash\nexit 0\n' > "$C16_SHIM/lsof"
  chmod +x "$C16_SHIM/lsof"
  c16_run() { OC_CONF_PORT="$1" PATH="$C16_SHIM:$PATH" SHIM_LISTEN_PORTS="$1" \
                bash "$C16_CONF" --target go 2>&1; }
  # (16a) CURRENT prod port refused — the twin of (15a), asserted independently.
  case "$(c16_run "$CANON_PORT")" in
    *"is a PROD port"*) ok "conformance/run.sh REFUSES the CURRENT prod port ($CANON_PORT, SSOT-derived)" ;;
    *) bad "conformance/run.sh ACCEPTED OC_CONF_PORT=$CANON_PORT — the live prod port; its refusal list is blind to prod (T-191d D)" ;;
  esac
  # (16b) retired ports stay refused (ADD, not REPLACE).
  case "$(c16_run 8770)" in
    *"is a PROD port"*) ok "conformance/run.sh still refuses the RETIRED 8770" ;;
    *) bad "conformance/run.sh no longer refuses 8770 — retired defaults must STAY in the list" ;;
  esac
  # (16c) SENTINEL: the legitimate conformance port must still get THROUGH the
  #       gate (proved by reaching the stubbed venv step), not be refused.
  C16_OK_OUT="$(c16_run 8795)"
  case "$C16_OK_OUT" in
    *"is a PROD port"*) bad "sentinel BROKEN: conformance/run.sh refused explicit non-prod override 8795" ;;
    *"SENTINEL_PAST_PROD_GATE"*|*"already in use"*) ok "sentinel: conformance/run.sh lets explicit non-prod override 8795 through the prod gate" ;;
    *) bad "sentinel INCONCLUSIVE: 8795 was not refused, but the run never reached the post-gate step — this case may no longer be testing what it claims (got: ${C16_OK_OUT:-<silence>})" ;;
  esac
  # (16d) no SILENT degradation on an unparseable SSOT (twin of 15d). Also pins
  #       the `|| true` that keeps this from dying at the assignment under -e.
  C16_T="$(mktemp -d -t oc-guard-confnossot.XXXXXX)"
  mkdir -p "$C16_T/conformance"
  cp "$C16_CONF" "$C16_T/conformance/run.sh"
  C16_NOSSOT="$(OC_CONF_PORT=8795 bash "$C16_T/conformance/run.sh" --target go 2>&1)"
  case "$C16_NOSSOT" in
    *"could not parse"*) ok "conformance/run.sh FATALs (and SPEAKS) when the SSOT is unparseable — no silent empty refusal list" ;;
    *) bad "conformance/run.sh did NOT print its parse FATAL with an unparseable SSOT (got: ${C16_NOSSOT:-<silence>}) — the guard died silently at the assignment or degraded to an empty list (T-191d D / T-a3ba F2)" ;;
  esac
  # (16e) T-0e4b: the DEFAULT. With OC_CONF_PORT UNSET the port handed to the
  #       daemon must be 0, so the KERNEL allocates it at bind time — that is
  #       the whole reason two conformance runs can now go in parallel. Every
  #       other case here (16a-16d, 15*) pins an EXPLICIT OC_CONF_PORT, so all
  #       of them stay green no matter what the default is: before this case,
  #       reverting the default to a fixed port left the entire suite green and
  #       only a hand-run CONCURRENT pair could tell (CI never runs one).
  #
  #       Asserted on the port run.sh actually hands the daemon — the `port =`
  #       it writes into the throwaway oc.toml that ocserverd binds from
  #       (cfg.Server.Port → net.Listen, server.go's cmdServe) — NOT on run.sh's
  #       source text. A grep for ":-0}" would pin the SPELLING, and would go
  #       silently vacuous the first time someone rewrote the expression.
  #
  #       NOTHING is compiled and NOTHING is bound, so this costs about as much
  #       as 16a-16d: a throwaway tree gets a fake suite venv plus the three
  #       embed-staging sentinels (so build-seedsdist/docsdist/bindist all skip),
  #       and a `go` shim whose "build" emits a stub ocserverd instead of
  #       compiling one. run.sh's FIRST use of that binary is `migrate`, which is
  #       already after the oc.toml write — the stub records the port it was
  #       handed and dies there, so the run never reaches serve/pytest.
  #
  #       Reverting the default to a fixed literal turns this red two ways, and
  #       both are FAILs: normally the recorded port IS that literal; and if a
  #       real listener happens to hold it, run.sh's leftover guard exits first
  #       and NO port is recorded at all — a missing record is never a skip here.
  C16E_T="$(mktemp -d -t oc-guard-confdefault.XXXXXX)"
  C16E_SHIM="$(mktemp -d -t oc-guard-confdefshim.XXXXXX)"
  C16E_SEEN="$C16E_T/handed-port"
  mkdir -p "$C16E_T/conformance/.venv/bin" \
           "$C16E_T/server/ocserverd/seedsdist" \
           "$C16E_T/server/ocserverd/docsdist" \
           "$C16E_T/server/ocserverd/bindist/darwin-arm64"
  cp "$C16_CONF" "$C16E_T/conformance/run.sh"
  # The prod-port refusal list is parsed out of config.go (the SSOT) — give the
  # throwaway tree the REAL one so the gate behaves as it does in a checkout.
  cp "$HERE/../../server/ocserverd/config.go" "$C16E_T/server/ocserverd/config.go"
  : > "$C16E_T/server/ocserverd/seedsdist/stub.md"
  : > "$C16E_T/server/ocserverd/docsdist/stub.md"
  : > "$C16E_T/server/ocserverd/bindist/darwin-arm64/ocwarden"
  # Fake suite venv: satisfies both the `-x` test and the `import pytest, httpx`
  # probe, so run.sh neither creates a venv nor installs anything.
  printf '#!/usr/bin/env bash\nexit 0\n' > "$C16E_T/conformance/.venv/bin/python"
  chmod +x "$C16E_T/conformance/.venv/bin/python"
  # The stub "ocserverd": report the port our caller wrote into $OC_CONFIG for us
  # to bind, then fail so run.sh stops at its first use of us (migrate).
  cat > "$C16E_SHIM/ocserverd-stub" <<'SH'
#!/usr/bin/env bash
grep -Eo '^[[:space:]]*port[[:space:]]*=[[:space:]]*[0-9]+' "${OC_CONFIG:-/dev/null}" \
  | grep -oE '[0-9]+' | head -1 > "$C16E_SEEN_PATH"
exit 1
SH
  chmod +x "$C16E_SHIM/ocserverd-stub"
  # `go` shim: `build -o <path> .` emits the stub, never compiles; `env GOOS` /
  # `env GOARCH` name the platform whose bindist sentinel is staged above.
  cat > "$C16E_SHIM/go" <<'SH'
#!/usr/bin/env bash
if [[ "${1:-}" == "env" ]]; then
  case "${2:-}" in GOOS) echo darwin ;; GOARCH) echo arm64 ;; esac
  exit 0
fi
if [[ "${1:-}" == "build" ]]; then
  out=""
  while [[ $# -gt 0 ]]; do
    if [[ "$1" == "-o" ]]; then out="${2:-}"; shift; fi
    shift
  done
  [[ -n "$out" ]] || exit 1
  cp "$C16E_STUB_PATH" "$out"
  exit 0
fi
exit 0
SH
  chmod +x "$C16E_SHIM/go"
  : > "$C16E_SEEN"
  # `env -u OC_CONF_PORT` — the whole point is the UNSET default, so strip it
  # even if this host's environment happens to carry one.
  C16E_OUT="$(env -u OC_CONF_PORT PATH="$C16E_SHIM:$PATH" \
                C16E_SEEN_PATH="$C16E_SEEN" C16E_STUB_PATH="$C16E_SHIM/ocserverd-stub" \
                bash "$C16E_T/conformance/run.sh" --target go 2>&1)"
  C16E_PORT="$(tr -d '[:space:]' < "$C16E_SEEN" 2>/dev/null || true)"
  case "$C16E_PORT" in
    0) ok "conformance/run.sh's DEFAULT (OC_CONF_PORT unset) hands the daemon port 0 — the kernel allocates at bind, so concurrent runs cannot contend (T-0e4b)" ;;
    "") bad "conformance/run.sh never got as far as handing the daemon a port with OC_CONF_PORT unset, so this case cannot vouch for the default — treat as red, not skipped (run said: ${C16E_OUT:-<silence>})" ;;
    *) bad "conformance/run.sh's DEFAULT handed the daemon FIXED port $C16E_PORT, not 0 — a hardcoded default serialises the suite: two concurrent runs contend for that one port and the second dies on the leftover guard (T-0e4b)" ;;
  esac
  rm -rf "$C16_T" "$C16_SHIM" "$C16E_T" "$C16E_SHIM" 2>/dev/null || true
fi

# ── 17) T-191d: teardown.sh's closing "prod — untouched" reassurance must NAME
#        the port prod is actually on, derived from the SSOT.
#        This is the MESSAGE-level form of the (15)/(16) defect: the line used to
#        read "prod :8770/:8766 — not managed by this harness (untouched)", which
#        named a RETIRED officraft default and a foreign product's port while the
#        live one went unmentioned. An operator reading it was told the real
#        station had been spared by a sentence that had never heard of it — a
#        reassurance pointing at the wrong port is worse than no reassurance.
#        BEHAVIOURAL: the real echo line is lifted VERBATIM from teardown.sh and
#        EVALUATED with the real lib/common.sh sourced, so what is asserted is
#        the string the operator actually sees. Evaluating one echo has no side
#        effects — none of teardown.sh's kill/rm steps are reached.
TD="$HERE/../teardown.sh"
if [[ ! -f "$TD" ]]; then
  bad "teardown.sh not found at $TD — update guard (17)"
else
  TD_LINE="$(grep -m1 -E '^echo "\[teardown\] prod ' "$TD" || true)"
  if [[ -z "$TD_LINE" ]]; then
    bad "teardown.sh no longer has an 'echo \"[teardown] prod …\"' line — update guard (17) (or the operator lost the reassurance entirely)"
  else
    C17_OUT="$(OC_E2E_PORT=8791 bash -c 'source "$1" >/dev/null 2>&1; '"$TD_LINE" _ "$C15_COMMON" 2>&1)"
    case "$C17_OUT" in
      *":$CANON_PORT"*|*" $CANON_PORT"*)
        ok "teardown.sh's 'prod untouched' line NAMES the current prod port ($CANON_PORT, SSOT-derived)" ;;
      *) bad "teardown.sh's 'prod untouched' line does NOT name the current prod port $CANON_PORT (got: ${C17_OUT:-<silence>}) — reassurance that names only retired ports tells the operator the live station was spared without ever mentioning it (T-191d)" ;;
    esac
    case "$C17_OUT" in
      *8770*) ok "teardown.sh's line still lists the RETIRED 8770 (added to, not swapped for, the current port)" ;;
      *) bad "teardown.sh's line dropped the retired 8770 — retired ports stay listed (got: $C17_OUT)" ;;
    esac
    # Discriminating control: the pre-fix literal, pushed through the identical
    # evaluation path, must NOT satisfy the assertion above — else (17) is vacuous.
    C17_CTL="$(OC_E2E_PORT=8791 bash -c 'source "$1" >/dev/null 2>&1; echo "[teardown] prod :8770/:8766 — not managed by this harness (untouched)"' _ "$C15_COMMON" 2>&1)"
    case "$C17_CTL" in
      *"$CANON_PORT"*) bad "control broken: the pre-fix literal line already contains $CANON_PORT — case (17) may be vacuous" ;;
      *) ok "control: the pre-fix literal line never mentions $CANON_PORT (case 17 can actually redden)" ;;
    esac
  fi
fi

# ── 18) T-2257: namespaced teardown must propagate OC_NAMESPACE to ocwarden ─
#
# `oc_resolve_instance` correctly derived a namespaced label/root, but the
# lifecycle helper then ran bare `ocwarden teardown`.  A child process without
# OC_NAMESPACE silently resolves the canonical label and token, so a harmless
# E2E cleanup could unload the live fleet's warden.  This invokes the REAL
# oc_teardown_bounded call chain, but every mutation is shimmed above.  The
# recording shims are tripwires: canonical launchd label, canonical root, or
# canonical token in any recorded target turns the test red.  The direct child
# env assertion is deliberately what makes removing propagation red, rather
# than merely checking the parent's OC_NS variable.
TEARDOWN_LOG="$SHIMDIR/.teardown-log"
: > "$TEARDOWN_LOG"
TEST_HOME="$SHIMDIR/ns-teardown-home"
export SHIM_ALLOW_TEARDOWN=1 SHIM_TEARDOWN_LOG="$TEARDOWN_LOG" TEST_HOME
rc="$(run_snippet '
  OC_E2E_NS="e2eproof"; OC_E2E_NS_PORT=8808
  oc_resolve_instance
  HOME_DIR="$HOME"; GUI="gui/501"; BACKUP_DIR="$HOME/backups"
  # SHIMDIR itself is intentionally not exported to the hermetic child; resolve
  # the fake through the exported PATH exactly as the harness resolves tools.
  OCWARDEN="$(command -v ocwarden)"
  mkdir -p "$HOME/.officraft/warden" "$OC_ROOT/warden"
  printf canonical > "$HOME/.officraft/warden/exec-warden.tok"
  printf isolated > "$OC_ROOT/warden/exec-warden.tok"
  oc_teardown_bounded "namespace-regression"
')"
check "namespaced teardown helper completes through hermetic shims" "0" "$rc"

if grep -Fqx 'ocwarden namespace=e2eproof args=teardown' "$TEARDOWN_LOG"; then
  ok "namespaced teardown passes OC_NAMESPACE=e2eproof to the ocwarden child"
else
  bad "namespaced teardown did NOT pass its namespace to ocwarden (log: $(tr '\n' '|' < "$TEARDOWN_LOG")) — bare teardown falls back to canonical warden"
fi

if grep -Eq 'com\.officraft\.ocwarden([[:space:]]|$)' "$TEARDOWN_LOG"; then
  bad "namespaced teardown touched canonical warden label (log: $(tr '\n' '|' < "$TEARDOWN_LOG"))"
else
  ok "namespaced teardown never targets canonical warden label"
fi
if grep -Fq "$TEST_HOME/.officraft/warden/exec-warden.tok" "$TEARDOWN_LOG"; then
  bad "namespaced teardown touched canonical warden token (log: $(tr '\n' '|' < "$TEARDOWN_LOG"))"
else
  ok "namespaced teardown never targets canonical warden token"
fi
if grep -Fq "$TEST_HOME/.officraft/" "$TEARDOWN_LOG"; then
  bad "namespaced teardown touched canonical officraft root (log: $(tr '\n' '|' < "$TEARDOWN_LOG"))"
else
  ok "namespaced teardown never targets canonical officraft root"
fi
# This one does NOT test the recording shims — it catches a SHIM BYPASS: code
# that deletes through an absolute /bin/rm (or any path that dodges $PATH) never
# reaches the recorder above, so the three log tripwires would stay silent while
# the file really vanished. The sentinel is the only assertion that survives
# that class of escape. It is NOT the tripwire for MUT-D — (18c) is.
if [[ -f "$TEST_HOME/.officraft/warden/exec-warden.tok" ]] \
   && [[ "$(cat "$TEST_HOME/.officraft/warden/exec-warden.tok")" == "canonical" ]]; then
  ok "canonical token sentinel remains intact after namespaced teardown (no shim bypass)"
else
  bad "canonical token sentinel was changed or removed by namespaced teardown"
fi

# ── 18c) PERMANENT NEGATIVE CONTROL for (18): the tripwires must actually fire ─
#
# The tripwires above are grep-for-absence assertions: they pass when the log is
# EMPTY, which is also what a broken recorder produces. That is not a theory —
# the shim's redirection was wrong on arrival (only the last of three printfs was
# redirected, so every entry was a bare 0x0a) and all three tripwires plus the
# sentinel were structurally incapable of failing. The suite reported 56/56 while
# testing nothing.
#
# So: replay the literal 2026-07-25 incident. A mutated copy of the lib gets the
# two incident deletions injected into oc_teardown_bounded —
#   rm -f  "$HOME_DIR/.officraft/warden/exec-warden.tok"
#   rm -rf "$HOME_DIR/.officraft/warden"
# — and the SAME tripwire greps are then required to MATCH. If (18)'s recorder
# ever regresses, this case reddens immediately.
# The mutant lives in a MIRROR TREE (e2e_test/lib/ under a scratch root whose
# server/ is symlinked to the real one) because the lib derives its repo root
# from BASH_SOURCE and FATALs when it cannot parse config.go's defaultPort.
MUTROOT="$SHIMDIR/mutd-tree"
mkdir -p "$MUTROOT/e2e_test/lib"
ln -sfn "$HERE/../../server" "$MUTROOT/server"
MUTLIB="$MUTROOT/e2e_test/lib/oc_lifecycle.sh"
awk '
  /^oc_teardown_bounded\(\)/ { inbounded = 1 }
  { print }
  inbounded && !injected && /^  oc_assert_teardown_instance$/ {
    print "  rm -f \"$HOME_DIR/.officraft/warden/exec-warden.tok\""
    print "  rm -rf \"$HOME_DIR/.officraft/warden\""
    injected = 1
  }
  END { if (!injected) exit 3 }
' "$LIB" > "$MUTLIB"
if [[ $? -ne 0 ]]; then
  bad "could not build the MUT-D mutant: the 'oc_assert_teardown_instance' anchor inside oc_teardown_bounded moved — update guard (18c)"
else
  MUT_LOG="$SHIMDIR/.teardown-log-mutd"
  : > "$MUT_LOG"
  MUT_HOME="$SHIMDIR/mutd-home"
  rc="$(SNIPPET_LIB="$MUTLIB" SHIM_TEARDOWN_LOG="$MUT_LOG" TEST_HOME="$MUT_HOME" run_snippet '
    OC_E2E_NS="e2eproof"; OC_E2E_NS_PORT=8808
    oc_resolve_instance
    HOME_DIR="$HOME"; GUI="gui/501"; BACKUP_DIR="$HOME/backups"
    OCWARDEN="$(command -v ocwarden)"
    mkdir -p "$HOME/.officraft/warden" "$OC_ROOT/warden" "$HOME/backups"
    printf canonical > "$HOME/.officraft/warden/exec-warden.tok"
    oc_teardown_bounded "mutd-negative-control"
  ')"
  check "MUT-D control: the mutated teardown still completes (mutation is reachable)" "0" "$rc"
  [[ "$rc" == "0" ]] || { echo "  ---- MUT-D control GLOG ----"; cat "$GLOG"; }
  if grep -Fq "$MUT_HOME/.officraft/warden/exec-warden.tok" "$MUT_LOG"; then
    ok "MUT-D control: the canonical-token tripwire FIRES on the 2026-07-25 incident (grep is not vacuous)"
  else
    bad "MUT-D control: the canonical-token tripwire stayed SILENT while the incident deletion ran (log: $(tr '\n' '|' < "$MUT_LOG")) — the rm recorder is broken again and case (18) is testing nothing"
  fi
  if grep -Fq "$MUT_HOME/.officraft/" "$MUT_LOG"; then
    ok "MUT-D control: the canonical-root tripwire FIRES on the 2026-07-25 incident"
  else
    bad "MUT-D control: the canonical-root tripwire stayed SILENT while 'rm -rf ~/.officraft/warden' ran (log: $(tr '\n' '|' < "$MUT_LOG")) — case (18) is vacuous"
  fi
fi

# ── 18d/18e) oc_assert_teardown_instance must actually GATE both call sites ────
#
# The guard shipped with no failing-without-it coverage: replacing BOTH of its
# call sites with `:` left the suite fully green, so the one thing standing
# between a stale variable and the canonical warden was untested. These two cases
# drive a MIXED axis set (namespace selected, but WARDEN_LABEL/OC_ROOT still
# canonical — exactly the shape the 2026-07-25 incident had) through each entry
# point separately, and require it to DIE before any mutation. Asserted per call
# site on purpose: one combined case would stay green while either site lost its
# guard.
c18_mixed() { # c18_mixed NAME ENTRYPOINT
  local log="$SHIMDIR/.teardown-log-$1" entry="$2"
  : > "$log"
  SHIM_TEARDOWN_LOG="$log" TEST_HOME="$SHIMDIR/mixed-home-$1" run_snippet '
    OC_E2E_NS="e2eproof"; OC_E2E_NS_PORT=8808
    oc_resolve_instance
    HOME_DIR="$HOME"; GUI="gui/501"; BACKUP_DIR="$HOME/backups"
    OCWARDEN="$(command -v ocwarden)"
    mkdir -p "$HOME/backups" "$OC_ROOT/warden"
    # STALE canonical axes left behind by a partial/aborted resolve.
    WARDEN_LABEL="com.officraft.ocwarden"
    OC_ROOT="$HOME/.officraft"
    '"$entry"
}
for _entry in 'oc_teardown_bounded "mixed-axes"' 'oc_teardown_warden'; do
  _name="${_entry%% *}"
  rc="$(c18_mixed "$_name" "$_entry")"
  if [[ "$rc" != "0" ]]; then
    ok "$_name DIES on a namespaced run whose WARDEN_LABEL/OC_ROOT are still canonical (rc=$rc)"
  else
    bad "$_name ACCEPTED a namespaced run with canonical WARDEN_LABEL/OC_ROOT — the teardown target guard is absent or bypassed at this call site; this is the exact 2026-07-25 shape"
  fi
  grep -q 'TEARDOWN TARGET GUARD' "$GLOG" \
    && ok "$_name refusal names TEARDOWN TARGET GUARD" \
    || bad "$_name died without the TEARDOWN TARGET GUARD marker (got: $(tr '\n' '|' < "$GLOG" | tail -c 300))"
  # BEFORE ANY MUTATION, asserted as "the recorder saw NOTHING". Not just "no
  # canonical label": oc_teardown_bounded's own call site is what makes the
  # refusal precede the .dump backup and the serve/autodeploy/tunnel bootouts.
  # If only the nested oc_teardown_warden guard survives, the run still dies —
  # but only AFTER four bootouts, and only this assertion notices.
  _mut="$(grep -cE 'launchctl bootout|^rm <' "$SHIMDIR/.teardown-log-$_name" 2>/dev/null || true)"
  if [[ "${_mut:-0}" != "0" ]]; then
    bad "$_name mutated $_mut host resource(s) BEFORE refusing — the guard must run before the backup/bootout/delete sequence (log: $(tr '\n' '|' < "$SHIMDIR/.teardown-log-$_name"))"
  else
    ok "$_name refused before booting out or deleting anything"
  fi
done
unset SHIM_ALLOW_TEARDOWN SHIM_TEARDOWN_LOG TEST_HOME

# ── 19) T-e1dd: cross_machine's preflight — prod-host guard + gate ORDERING ───
#
# cross_machine.sh acked destructiveness before STAGE 1 and isolation before
# STAGE 3, with `rm -rf "$SERVER_ROOT"` in between — so the invocation printed in
# its own header deleted the server root and was refused 141 lines later. Nothing
# could catch it: the gates and the deletion were top-level code in a destructive
# script, so the only way to exercise them was to run it for real.
#
# Everything below runs against oc_cross_machine_preflight as a FUNCTION, on a
# throwaway $HOME (TEST_HOME) whose contents this file creates, with the recording
# shims installed. This file makes ZERO direct calls to rm/launchctl/tmux against
# any real resource — that is a stated requirement of the ticket, because the
# mutants below deliberately disable the guard being tested and a test that leaned
# on that guard for its own safety would destroy the host at exactly that moment.
E1DD_LOG="$SHIMDIR/.teardown-log-e1dd"
export SHIM_ALLOW_TEARDOWN=1 SHIM_TEARDOWN_LOG="$E1DD_LOG"

PROD_UUID="$SHIM_PROD_UUID"
DISPOSABLE_UUID="11111111-2222-3333-4444-555555555555"

# e1dd_home KIND — build a throwaway $HOME. KIND: clean | residue | nopins.
# All but nopins carry a pins file naming the stand-in machines.
e1dd_home() {
  local kind="$1" h="$SHIMDIR/e1dd-home-$1"
  rm -rf "$h" 2>/dev/null || true          # shim rm: recorded, never touches the host
  mkdir -p "$h/Library/LaunchAgents" "$h/backups" "$h/bin"
  printf '#!/bin/sh\nexit 0\n' > "$h/bin/ocserver"; chmod +x "$h/bin/ocserver"
  [[ "$kind" == "residue" ]] && mkdir -p "$h/.officraft/server/data"
  [[ "$kind" != "nopins" ]] && printf '%s\n' \
    "# stand-in pins written by tests_guard" \
    "OC_E2E_HOST_HW_UUID_SHA256=$SHIM_TEST_SHA256" \
    "OC_E2E_HOST_LOCALHOSTNAME_SHA256=$SHIM_TEST_NAME_SHA256" \
    "OC_PROD_HOST_HW_UUID_SHA256S=$SHIM_PROD_SHA256" > "$h/.officraft-e2e-pins"
  printf '%s' "$h"
}

# e1dd_pre HOME BODY — run BODY with the preflight's required globals wired to a
# throwaway home. Both acks and a disposable machine identity default ON, so each
# case turns exactly ONE thing off.
e1dd_pre() {
  local home="$1" body="$2"
  : > "$E1DD_LOG"
  # `-` not `:-` on the UUID vars: an EMPTY value is a case in its own right (the
  # "cannot read a hardware UUID, identity check has gone dark" path), and `:-`
  # would silently substitute the default and make that case inexpressible.
  TEST_HOME="$home" OC_CROSS_MACHINE_YES="${E1DD_YES:-1}" \
  REQUIRE_ISOLATION_CONFIRMED="${E1DD_ISO:-1}" SHIM_HW_UUID="${E1DD_UUID-$DISPOSABLE_UUID}" \
  SHIM_REMOTE_HW="${E1DD_REMOTE_HW-$DISPOSABLE_UUID}" \
  SHIM_REMOTE_SERVER_TREE="${E1DD_REMOTE_TREE:-0}" SHIM_SSH_FAIL="${E1DD_SSH_FAIL:-0}" \
  SHIM_SSH_SILENT="${E1DD_SSH_SILENT:-0}" SHIM_REMOTE_WARDEN="${E1DD_REMOTE_WARDEN:-0}" \
  SHIM_REMOTE_AGENTS="${E1DD_REMOTE_AGENTS:-0}" SHIM_SSH_NOISE="${E1DD_SSH_NOISE:-}" \
  SHIM_REMOTE_TOOLS="${E1DD_REMOTE_TOOLS:-all}" \
  SHIM_REMOTE_HOME="$SHIMDIR/remote-home-$$-${E1DD_REMOTE_TREE:-0}" \
  SHIM_WARDEN=0 SHIM_LISTEN_PORTS="" SHIM_SESSIONS="" \
  OC_CLAUDE_BIN="$home/bin/ocserver" run_snippet '
    SECOND_MACHINE="a-disposable-relocate-target"
    HOME_DIR="$HOME"; GUI="gui/501"; BACKUP_DIR="$HOME/backups"
    OC_ROOT="$HOME/.officraft"; SERVER_ROOT="${OC_SERVER_ROOT:-$OC_ROOT/server}"
    DB_PATH="$SERVER_ROOT/data/officraft.db"; OCSERVER="$HOME/bin/ocserver"
    OCWARDEN="$(command -v ocwarden)"; TMUX_SOCKET_LOCAL="$OC_CANONICAL_TMUX_SOCKET"
    SERVE_LABEL="com.officraft.serve"; AUTODEPLOY_LABEL="com.officraft.autodeploy"
    TUNNEL_LABEL="com.officraft.tunnel"; WARDEN_LABEL="com.officraft.ocwarden"
    '"$body"
}

H_CLEAN="$(e1dd_home clean)"; H_RESIDUE="$(e1dd_home residue)"; H_NOPINS="$(e1dd_home nopins)"

# 19a0) THE DIGESTS. The stand-ins above bypass real hashing, so pin separately
# that oc_sha256 hashes exactly its argument, and that the pins file is read back
# exactly as written.
run_snippet 'printf "ABC=%s\n" "$(oc_sha256 abc)"' >/dev/null
check "oc_sha256 is a plain SHA-256 of its argument (FIPS 180 vector)" \
  "ABC=ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" "$(grep '^ABC=' "$GLOG")"
TEST_HOME="$H_CLEAN" run_snippet 'printf "PINS=%s\n" "$(oc_e2e_pin OC_PROD_HOST_HW_UUID_SHA256S)"' >/dev/null
check "the production-station digests come from the pins file in \$HOME" "PINS=$SHIM_PROD_SHA256" "$(grep '^PINS=' "$GLOG")"
# Each case writes its own file: rm is the recording shim in this section.
_pins_n=0
pins_case_file() { # pins_case_file BODY|- — a fresh pins file path; "-" leaves it absent
  _pins_n=$((_pins_n+1)); PINS_CASE="$SHIMDIR/pins-case-$_pins_n"
  [[ "$1" == "-" ]] || printf "$1\n" > "$PINS_CASE"
}
pins_case_file "OC_PROD_HOST_HW_UUID_SHA256S=\"$SHIM_PROD_SHA256 $SHIM_TEST_SHA256\""
TEST_HOME="$H_NOPINS" run_snippet 'OC_E2E_PINS_FILE="'"$PINS_CASE"'"; oc_e2e_pin OC_PROD_HOST_HW_UUID_SHA256S | tr "\n" " "' >/dev/null
check "OC_E2E_PINS_FILE names another pins file, and a quoted list yields every digest" \
  "$SHIM_PROD_SHA256 $SHIM_TEST_SHA256 " "$(cat "$GLOG")"
for _c in "a missing file|-|does not exist" \
          "an absent key|OC_E2E_HOST_HW_UUID_SHA256=$SHIM_TEST_SHA256|set exactly once" \
          "a repeated key|OC_PROD_HOST_HW_UUID_SHA256S=$SHIM_PROD_SHA256\nOC_PROD_HOST_HW_UUID_SHA256S=$SHIM_PROD_SHA256|set exactly once" \
          "an empty value|OC_PROD_HOST_HW_UUID_SHA256S=|is empty" \
          "an uppercase digest|OC_PROD_HOST_HW_UUID_SHA256S=$(printf '%s' "$SHIM_PROD_SHA256" | tr 'a-f' 'A-F')|not a lowercase SHA-256" \
          "a truncated digest|OC_PROD_HOST_HW_UUID_SHA256S=${SHIM_PROD_SHA256%?}|not a lowercase SHA-256"; do
  IFS='|' read -r _d _body _want <<<"$_c"
  pins_case_file "$_body"
  rc="$(TEST_HOME="$H_NOPINS" run_snippet 'OC_E2E_PINS_FILE="'"$PINS_CASE"'"; oc_e2e_pin OC_PROD_HOST_HW_UUID_SHA256S')"
  [[ "$rc" != "0" ]] && grep -qF "$_want" "$GLOG" && ok "pins file: $_d is rejected" \
    || bad "pins file: $_d was not rejected (rc=$rc, got: $(tr '\n' '|' < "$GLOG" | tail -c 200))"
done
unset _c _d _body _want

# 19a) DETECTION — the two questions, asked separately.
rc="$(TEST_HOME="$H_CLEAN" SHIM_HW_UUID="$PROD_UUID" \
      run_snippet 'oc_detect_prod_host | grep -c "^identity:" >/dev/null')"
check "identity guard fires on a known production hardware UUID (even with a clean disk)" "0" "$rc"
rc="$(TEST_HOME="$H_RESIDUE" SHIM_HW_UUID="$DISPOSABLE_UUID" \
      run_snippet 'oc_detect_prod_host | grep -c "^residue:" >/dev/null')"
check "residue guard fires on an existing server tree (even on an unknown machine)" "0" "$rc"
rc="$(TEST_HOME="$H_CLEAN" SHIM_HW_UUID="$DISPOSABLE_UUID" \
      run_snippet 'out="$(oc_detect_prod_host)"; [[ -z "$out" ]]')"
check "detection is EMPTY on a disposable machine with no server tree" "0" "$rc"

# The case the pre-T-e1dd shape could not see, and the reason the identity guard
# exists at all: a production station whose server is STOPPED and whose disk is
# still bare (freshly provisioned) — every liveness signal silent.
rc="$(TEST_HOME="$H_CLEAN" SHIM_HW_UUID="$PROD_UUID" SHIM_WARDEN=0 SHIM_LISTEN_PORTS="" SHIM_SESSIONS="" \
      run_snippet 'OC_NS=""; oc_live_fleet_guard && oc_detect_prod_host | grep -c "^identity:" >/dev/null')"
check "a production station with NOTHING running is still recognised as production" "0" "$rc"

# 19a') ADDRESSING — the guard must not be steerable by OC_SERVER_ROOT. That env
# is what the teardown deletes; if the detector derived its paths from it, the
# override would aim the guard at an empty directory while the deletion still
# landed on the real tree. This is the difference between a guard and a flag.
rc="$(TEST_HOME="$H_RESIDUE" OC_SERVER_ROOT="$SHIMDIR/decoy" SHIM_HW_UUID="$DISPOSABLE_UUID" \
      run_snippet 'SERVER_ROOT="$OC_SERVER_ROOT"; oc_detect_prod_host | grep -c "^residue:" >/dev/null')"
check "OC_SERVER_ROOT cannot steer the prod-host guard away from the real tree" "0" "$rc"

# 19b) THE GATE — refusals happen, and they happen BEFORE any mutation. Each case
#      runs the REAL preflight → teardown chain; the recorder proves how far
#      execution actually got.
e1dd_gate() { # e1dd_gate DESC HOME MARKER
  local desc="$1" home="$2" marker="$3"
  local rc; rc="$(e1dd_pre "$home" 'oc_cross_machine_preflight
    oc_teardown_bounded "e1dd-should-not-reach"')"
  [[ "$rc" != "0" ]] && ok "$desc → refuses (rc=$rc)" || bad "$desc → should refuse, returned 0"
  grep -q "$marker" "$GLOG" && ok "$desc → refusal names $marker" \
    || bad "$desc → refusal lacks $marker (got: $(tr '\n' '|' < "$GLOG" | tail -c 300))"
  local mut; mut="$(grep -cE 'launchctl bootout|^rm <' "$E1DD_LOG" 2>/dev/null || true)"
  [[ "${mut:-0}" == "0" ]] && ok "$desc → nothing was booted out or deleted first" \
    || bad "$desc → mutated ${mut} resource(s) BEFORE refusing (log: $(tr '\n' '|' < "$E1DD_LOG"))"
}

E1DD_ISO=0 e1dd_gate "missing isolation ack" "$H_CLEAN" "REQUIRE_ISOLATION_CONFIRMED"
E1DD_YES=0 e1dd_gate "missing destructiveness ack" "$H_CLEAN" "DESTRUCTIVE"
E1DD_UUID="$PROD_UUID" e1dd_gate "a known production station" "$H_CLEAN" "PROD-HOST GUARD (identity)"
e1dd_gate "a host carrying a server tree" "$H_RESIDUE" "PROD-HOST GUARD (residue)"
# No pins file: the identity list is unknown, so the run refuses instead of
# treating every machine as disposable — locally, and for the second machine.
e1dd_gate "a host with no pins file" "$H_NOPINS" "PROD-HOST GUARD (unconfigured)"
rc="$(e1dd_pre "$H_NOPINS" 'oc_prod_host_remote_guard "$SECOND_MACHINE"')"
[[ "$rc" != "0" ]] && grep -q 'PROD-HOST GUARD (unconfigured)' "$GLOG" \
  && ok "the remote prod-host guard refuses when the pins file is missing" \
  || bad "the remote prod-host guard did not refuse a missing pins file (rc=$rc, got: $(tr '\n' '|' < "$GLOG" | tail -c 200))"

# A UUID that was read but could not be hashed was never compared with anything, so
# it must refuse — on a clean disk, where no other check would.
for _m in fail empty; do
  SHIM_SHA_MODE="$_m" e1dd_gate "a hasher that answers '$_m'" "$H_CLEAN" "PROD-HOST GUARD (unverified)"
  # The local guard refuses first in the full preflight; ask the remote one alone.
  rc="$(SHIM_SHA_MODE="$_m" e1dd_pre "$H_CLEAN" 'oc_prod_host_remote_guard "$SECOND_MACHINE"')"
  [[ "$rc" != "0" ]] && grep -q 'could not establish what machine' "$GLOG" \
    && ok "a hasher that answers '$_m' → the remote guard refuses too" \
    || bad "a hasher that answers '$_m' → the remote guard accepted an uncompared machine (rc=$rc)"
done

# Both acks set is the maximum an operator can assert. It must not be enough on a
# production station — otherwise the guard is advisory and this ticket's failure
# mode is one env var away from coming back.
rc="$(E1DD_UUID="$PROD_UUID" e1dd_pre "$H_CLEAN" 'oc_cross_machine_preflight')"
[[ "$rc" != "0" ]] && ok "both acks set still cannot run on a known production station (rc=$rc)" \
  || bad "both acks set BYPASSED the identity guard — the guard is only advisory"

# 19b') WHAT EACH REFUSAL MAY SAY. These two are opposites on purpose:
#   • the RESIDUE refusal MUST offer a way forward — its most likely reader is
#     someone re-running on their own throwaway VM, and a refusal that only says
#     "no" reads as a broken tool, which is how workarounds get invented.
#   • the IDENTITY refusal must NEVER name a way to clear the obstacle. Its
#     reader is standing on a production station; "delete this and retry" IS the
#     disaster this whole ticket is about.
e1dd_pre "$H_RESIDUE" 'oc_cross_machine_preflight' >/dev/null
if grep -Eq 'PROD-HOST GUARD \(residue\).*(rebuild|delete)' "$GLOG"; then
  ok "the residue refusal tells the operator how to proceed"
else
  bad "the residue refusal gives no way forward — it will read as a broken tool (got: $(tr '\n' '|' < "$GLOG" | tail -c 300))"
fi
E1DD_UUID="$PROD_UUID" e1dd_pre "$H_CLEAN" 'oc_cross_machine_preflight' >/dev/null
# The pattern hunts for an INSTRUCTION TO THE READER, not for the word "delete":
# the message is allowed — required, even — to say what the suite deletes. What it
# must never do is tell the person standing on that station what to remove or
# which flag to set in order to continue.
if grep -Eqi 'PROD-HOST GUARD \(identity\).*(rm -rf|delete (\$?HOME|~|the tree|it) |set [A-Z_]+=1|bypass|--force|override this|skip this)' "$GLOG"; then
  bad "the identity refusal tells someone standing on a production station how to clear the obstacle: $(grep -i 'identity' "$GLOG" | tail -c 300)"
else
  ok "the identity refusal offers no way to clear it — only 'run somewhere else'"
fi
# The REMOTE guard has its own three messages and the same rule applies, per
# branch. This case is deliberately the ambiguous one — a known station that is
# ALSO running its warden — because the danger is branch ORDER: if liveness were
# checked first, a machine known by hardware UUID to be production would be handed
# the liveness message's "retire it yourself" remedy.
E1DD_REMOTE_HW="$PROD_UUID" E1DD_REMOTE_WARDEN=1 \
  e1dd_pre "$H_CLEAN" 'oc_cross_machine_preflight' >/dev/null
if grep -q 'PROD-HOST GUARD (remote): the second machine .* is a known production' "$GLOG"; then
  ok "a production SECOND_MACHINE that is also live gets the IDENTITY refusal, not the liveness one"
else
  bad "the liveness branch preempted identity on a known production station — that message tells its reader how to clear the obstacle (got: $(tr '\n' '|' < "$GLOG" | tail -c 300))"
fi
if grep -Eqi 'is a known production officraft station.*(retire it yourself|launchctl bootout|clear ~/\.officraft)' "$GLOG"; then
  bad "the remote identity refusal names a way to clear the obstacle on a production station"
else
  ok "the remote identity refusal offers no way to clear it either"
fi

# 19b'') THE SECOND MACHINE gets three questions of its own. STAGE 5b deletes its
# ENTIRE ~/.officraft — more than this suite deletes locally — so guarding only
# the local host leaves the cheaper mistake available: from a genuinely clean
# throwaway VM, naming a production station as SECOND_MACHINE passes every local
# gate. The refusal must also happen HERE, in the preflight, not at STAGE 5b,
# which is after the local host has been torn down and reinstalled.
E1DD_REMOTE_HW="$PROD_UUID" e1dd_gate "a production SECOND_MACHINE" "$H_CLEAN" "PROD-HOST GUARD (remote)"
E1DD_REMOTE_TREE=1 e1dd_gate "a SECOND_MACHINE carrying a server tree" "$H_CLEAN" "PROD-HOST GUARD (remote)"

E1DD_REMOTE_WARDEN=1 e1dd_gate "a SECOND_MACHINE running a warden" "$H_CLEAN" "live fleet node"
# Agents outlive their warden (booted out for maintenance, crashed, launchd gave
# up, started by hand). STAGE 5b kill-sessions them explicitly, so warden
# registration alone is a guard that looks complete and is not.
E1DD_REMOTE_AGENTS=1 e1dd_gate "a SECOND_MACHINE with live agent sessions but no warden" "$H_CLEAN" "agents are running there right now"

# MARKER DILUTION. A remote rc file that prints a marker-shaped line lands BEFORE
# the probe's own output, so "take the first/any match" would read the wrong
# answer. Every marker is counted, and more than one answer to a question means
# the probe cannot be trusted — including for `hw=`, where a wrong-but-non-empty
# value would ALSO suppress the go-dark warning.
E1DD_REMOTE_HW="$PROD_UUID" E1DD_SSH_NOISE="hw=not-a-real-uuid" \
  e1dd_gate "a probe diluted by a stray hw= line" "$H_CLEAN" "did not come back with exactly one answer"
E1DD_REMOTE_TREE=1 E1DD_SSH_NOISE="server_tree=0" \
  e1dd_gate "a probe diluted by a stray server_tree= line" "$H_CLEAN" "did not come back with exactly one answer"

# …but ordinary ssh chatter is NOT marker-shaped and must be tolerated. A guard
# that refused every host emitting a known-hosts warning would be turned off
# within a day, which is a slower way of having no guard.
E1DD_SSH_NOISE="Warning: Permanently added 'tgt' (ED25519) to the list of known hosts." \
  e1dd_pre "$H_CLEAN" 'oc_cross_machine_preflight' >/dev/null
grep -q 'prod-host guard OK (remote)' "$GLOG" \
  && ok "ordinary ssh chatter does not trip the marker parse" \
  || bad "a known-hosts warning made the remote probe unparseable — every real host emits that (got: $(tr '\n' '|' < "$GLOG" | tail -c 200))"

# Unreachable second machine → fail CLOSED. A host whose identity cannot be
# established is not thereby safe to wipe; "ssh failed, carry on" would be the
# same shape as the bug this ticket fixes.
E1DD_SSH_FAIL=1 e1dd_gate "an unreachable SECOND_MACHINE" "$H_CLEAN" "could not establish what machine"

# …and the quieter version of the same thing: ssh exits 0 having run nothing
# (ForceCommand, restricted shell, an rc file that returns early). An empty probe
# is NOT a clean host. This is the failure mode the first version of this guard
# got wrong, and it is the one that looks exactly like success.
E1DD_SSH_SILENT=1 e1dd_gate "a SECOND_MACHINE whose probe returned nothing" "$H_CLEAN" "could not establish what machine"

# The ssh failure message must carry ssh's own diagnosis — "fix ssh access" is
# useless standing next to "Permission denied (publickey)".
E1DD_SSH_FAIL=1 e1dd_pre "$H_CLEAN" 'oc_cross_machine_preflight' >/dev/null
grep -q 'ssh said:.*Operation timed out' "$GLOG" \
  && ok "the unreachable-host refusal repeats what ssh actually said" \
  || bad "the unreachable-host refusal swallowed ssh's diagnosis (got: $(tr '\n' '|' < "$GLOG" | tail -c 200))"

# GO-DARK WARNINGS. A check that cannot run must SAY so; the danger is the "guard
# OK" line continuing to claim "not a known production station" when the identity
# question was never actually asked.
E1DD_UUID="" e1dd_pre "$H_CLEAN" 'oc_cross_machine_preflight' >/dev/null
grep -q 'IDENTITY check is INACTIVE' "$GLOG" \
  && ok "an unreadable local hardware UUID is announced, not silently skipped" \
  || bad "the local identity check went dark silently (got: $(tr '\n' '|' < "$GLOG" | tail -c 200))"
E1DD_REMOTE_HW="" e1dd_pre "$H_CLEAN" 'oc_cross_machine_preflight' >/dev/null
grep -q 'remote IDENTITY check is INACTIVE' "$GLOG" \
  && ok "an unreadable remote hardware UUID is announced, not silently skipped" \
  || bad "the remote identity check went dark silently (got: $(tr '\n' '|' < "$GLOG" | tail -c 200))"

# The probe must read the REMOTE machine's identity, not this one's. A guard that
# looked at the local UUID would pass every case above and still be looking at the
# wrong machine — which is the entire bug this remote check was added for.
E1DD_UUID="$PROD_UUID" E1DD_REMOTE_HW="$DISPOSABLE_UUID" \
  e1dd_pre "$H_CLEAN" 'oc_prod_host_remote_guard "$SECOND_MACHINE"' >/dev/null
grep -q 'prod-host guard OK (remote)' "$GLOG" \
  && ok "the remote guard reads the REMOTE uuid (a production LOCAL uuid does not trip it)" \
  || bad "the remote guard tripped on the LOCAL machine's identity — it is probing the wrong host"

# A QUESTION THE FAR SIDE CANNOT ANSWER IS NOT A "NO". An ssh non-login shell has
# no Homebrew bin dir, so `tmux` is not found there — this script's own gotcha #2,
# and the reason every other remote command goes through the PATH-exporting
# wrapper. A not-found tool produces no output, which for a liveness check reads
# as "nothing running": fail-OPEN, on the default second machine.
E1DD_REMOTE_TOOLS=notmux E1DD_REMOTE_AGENTS=1 \
  e1dd_gate "a SECOND_MACHINE where the probe's tools are not on PATH" "$H_CLEAN" "did not come back with exactly one answer"
# …and pin WHICH question went unanswered — ALL FOUR COUNTS, not just the one
# that is meant to be zero. Matching `live_agents: 0` alone still passed when the
# probe answered NOTHING AT ALL (0,0,0,0): a shim that fell silent took the whole
# case with it and every assertion stayed green, because "refused" and "refused
# for the intended reason" are not the same claim. Requiring the other three to
# be 1 says the far side was alive and answering, and exactly one question could
# not be answered — which is the only state this case is about.
E1DD_REMOTE_TOOLS=notmux E1DD_REMOTE_AGENTS=1 \
  e1dd_pre "$H_CLEAN" 'oc_cross_machine_preflight' >/dev/null
if grep -q 'hw: 1, server_tree: 1, live_warden: 1, live_agents: 0' "$GLOG"; then
  ok "the notmux refusal is the LIVENESS question going unanswered, with the other three answered"
else
  bad "the notmux case refused for the wrong reason — either tmux was answerable after all, or the probe answered nothing at all (expected 'hw: 1, server_tree: 1, live_warden: 1, live_agents: 0'; got: $(tr '\n' '|' < "$GLOG" | tail -c 300))"
fi

# BRANCH ORDER, second half. Only the liveness message names a remedy, so it must
# come LAST — a host with BOTH a server tree and a running warden is more
# incriminating than one with either alone, and must not be handed the more
# permissive message. This is the shape of an UNLISTED production server, which is
# exactly the case residue exists to catch.
E1DD_REMOTE_TREE=1 E1DD_REMOTE_WARDEN=1 \
  e1dd_pre "$H_CLEAN" 'oc_cross_machine_preflight' >/dev/null
if grep -q 'PROD-HOST GUARD (remote): the second machine .* carries an officraft server tree' "$GLOG"; then
  ok "a SECOND_MACHINE with BOTH a server tree and a live warden gets the residue refusal, not the remedy-bearing one"
else
  bad "the liveness branch preempted residue — the more incriminating host got the more permissive message (got: $(tr '\n' '|' < "$GLOG" | tail -c 300))"
fi

# 19c) SENTINEL — a genuinely disposable host must still be able to run. A guard
# that refuses everything passes every refusal test above and is useless.
rc="$(e1dd_pre "$H_CLEAN" 'oc_cross_machine_preflight')"
check "a disposable host with both acks PASSES the preflight" "0" "$rc"

# 19c') THE ORDERING IS A PROPERTY OF cross_machine.sh, and nothing above pins it
# there. Every assertion so far runs a preflight→teardown chain THIS FILE builds,
# so moving the preflight call BELOW the teardown call in cross_machine.sh would
# leave the whole section green — reinstating exactly this ticket's bug. Line
# numbers are weak evidence in general, but this is straight-line top-level script
# code, where source order IS execution order.
CM="$HERE/../cross_machine.sh"
_pre_ln="$(grep -n '^oc_cross_machine_preflight$' "$CM" | head -1 | cut -d: -f1)"
_td_ln="$(grep -n '^oc_teardown_bounded ' "$CM" | head -1 | cut -d: -f1)"
if [[ -z "$_pre_ln" || -z "$_td_ln" ]]; then
  bad "cross_machine.sh no longer has a top-level oc_cross_machine_preflight and/or oc_teardown_bounded call (pre=${_pre_ln:-none} td=${_td_ln:-none}) — this ordering pin has gone blind"
elif [[ "$_pre_ln" -lt "$_td_ln" ]]; then
  ok "cross_machine.sh calls the preflight (line $_pre_ln) BEFORE the teardown (line $_td_ln)"
else
  bad "cross_machine.sh calls the teardown (line $_td_ln) before the preflight (line $_pre_ln) — this is the T-e1dd bug"
fi
# …and no destructive top-level statement may sit ahead of the preflight call.
_e1dd_early_scan() { # _e1dd_early_scan FILE STOP_LINE
  awk -v stop="$2" 'NR<stop && $0 !~ /^[[:space:]]*#/ && /(^|[^-[:alnum:]_])(rm -rf|rm -f|launchctl bootout|kill-session|kill-server|pkill|killall|oc_teardown_)/' "$1" \
    | wc -l | tr -d ' '
}
_early="$(_e1dd_early_scan "$CM" "$_pre_ln")"
check "no destructive statement in cross_machine.sh runs before the preflight" "0" "${_early:-0}"
# CONTROL for the scan above. It is a grep-for-absence: a pattern broken by a
# future edit produces 0 hits forever and the assertion is permanently, silently
# green — indistinguishable from a clean file. Run the SAME function over a
# fixture that is deliberately dirty.
_fixture="$SHIMDIR/early-scan-fixture.sh"
{ printf '# rm -rf /commented-out — must not count\n'
  printf 'rm -rf /x\n'
  printf 'launchctl bootout gui/501/com.officraft.serve\n'
  printf 'oc_teardown_bounded "hoisted"\n'
  printf 'oc_cross_machine_preflight\n'; } > "$_fixture"
check "early-scan control: the scan reddens on a fixture with 3 destructive statements (and skips the comment)" \
  "3" "$(_e1dd_early_scan "$_fixture" 5)"

# 19d) MUTANTS — one edit each. Without them every assertion above could be
# vacuously true. The mutant lib needs a tree whose ../../server resolves, because
# the lib derives the canonical port from server/ocserverd/config.go and FATALs if
# it cannot (same construction as the MUT-D control above).
# e1dd_mutant NAME SED_EXPR HOME UUID [ISO_ACK]
#
# The ack defaults are passed EXPLICITLY, not inherited from ambient state. An
# earlier version relied on a `E1DD_ISO=0` prefix on the CALL reaching e1dd_pre
# through the function body — it does not, so the ack mutant ran fully acked and
# asserted rc==0 for a configuration that already returns rc==0 unmutated. It was
# green, and it would have stayed green with the ack check deleted outright: a
# mutant that proves nothing is worse than no mutant, because it reads as proof.
e1dd_mutant() {
  local name="$1" expr="$2" home="$3" uuid="$4" iso="${5:-1}" remote_hw="${6:-$DISPOSABLE_UUID}"
  local root="$SHIMDIR/mut-$name-tree" lib="$SHIMDIR/mut-$name-tree/e2e_test/lib/oc_lifecycle.sh"
  mkdir -p "$root/e2e_test/lib"; ln -sfn "$HERE/../../server" "$root/server"
  sed "$expr" "$LIB" > "$lib"
  if cmp -s "$lib" "$LIB"; then
    bad "MUT-$name did not change the lib — the mutation anchor moved; a vacuous mutant proves nothing"
    return
  fi
  # CONTROL: the same configuration against the UNMUTATED lib must REFUSE. Without
  # this, "the mutant proceeds" is not evidence — it is also what a configuration
  # that was always going to proceed looks like.
  local ctl; ctl="$(E1DD_ISO="$iso" E1DD_UUID="$uuid" E1DD_REMOTE_HW="$remote_hw" e1dd_pre "$home" 'oc_cross_machine_preflight')"
  if [[ "$ctl" == "0" ]]; then
    bad "MUT-$name control: the UNMUTATED lib already accepted this configuration — the mutant below proves nothing about that check"
    return
  fi
  local rc; rc="$(SNIPPET_LIB="$lib" E1DD_ISO="$iso" E1DD_UUID="$uuid" E1DD_REMOTE_HW="$remote_hw" e1dd_pre "$home" 'oc_cross_machine_preflight')"
  [[ "$rc" == "0" ]] \
    && ok "MUT-$name: unmutated refuses (rc=$ctl), with that check removed the run PROCEEDS — the live case is pinned to it" \
    || bad "MUT-$name: still refused (rc=$rc) — the live assertion is NOT pinned to this check (glog: $(tr '\n' '|' < "$GLOG" | tail -c 200))"
}
# 1. identity: drop the hardware-UUID comparison → the production-station case must go green-lit.
# Replaced with a no-op rather than deleted: that line is the entire body of the
# `for u in ...` loop, and deleting it leaves an empty loop body — a syntax error,
# which makes the lib fail to load and the mutant "refuse" for the wrong reason.
e1dd_mutant identity 's/.*identity: this machine.*/      : ;/' "$H_CLEAN" "$PROD_UUID"
# 1b. the same comparison for the second machine, and a corrupted pinned digest.
e1dd_mutant remote-identity 's/.*identity: the second machine.*/      : ;/' "$H_CLEAN" "$DISPOSABLE_UUID" 1 "$PROD_UUID"
# 1c. an unset identity list: drop both "unconfigured" refusals → a host with no
#     pins file must go green-lit, so the live refusal is pinned to them.
e1dd_mutant unconfigured 's/.*printf .*"unconfigured: .*/    : ;/' "$H_NOPINS" "$DISPOSABLE_UUID"
# 2. residue: drop the server-tree check → the residue case must go green-lit.
e1dd_mutant residue 's|^  \[\[ -d "$server_root" \]\] .*$|  : ;|' "$H_RESIDUE" "$DISPOSABLE_UUID"
# 3. the isolation ack — run UNACKED (iso=0), so the control refuses and the
#    mutant proceeds. This is the check whose ORDER is the whole ticket.
e1dd_mutant ack '/^  \[\[ "${REQUIRE_ISOLATION_CONFIRMED:-0}" == "1" \]\] || die \\$/,+1d' "$H_CLEAN" "$DISPOSABLE_UUID" 0
# 4. the remote prod-host guard — a production SECOND_MACHINE must be refused.
e1dd_mutant remote 's/^  oc_prod_host_remote_guard .*$/  : ;/' "$H_CLEAN" "$DISPOSABLE_UUID" 1 "$PROD_UUID"

# 19e) This test file must not be able to destroy anything itself — the ticket's
# hardest constraint, because the mutants above deliberately disable the guard
# under test. Counted, not eyeballed: an absolute path or a kill-by-name dodges
# the PATH shim and would reach the real host. Matches in THIS block's own
# assertion strings are excluded by anchoring on a command position.
_e1dd_direct="$(grep -cE '^[[:space:]]*(/bin/rm|/usr/bin/killall|killall|pkill)[[:space:]]' "$HERE/run.sh" || true)"
check "this test file makes no direct call to a real destructive command" "0" "${_e1dd_direct:-0}"

unset SHIM_ALLOW_TEARDOWN SHIM_TEARDOWN_LOG TEST_HOME E1DD_ISO E1DD_YES

# 19f) CANONICAL-MODE WHITELIST — the other half of the machine pins: the three
# full-reset suites may only run canonical on the one machine the operator's pins
# file names. The guard function is run alone; the scripts never are.
pinned_preflight() { # pinned_preflight HOME UUID HOSTNAME
  TEST_HOME="$1" SHIM_HW_UUID="$2" SHIM_LOCALHOSTNAME="$3" \
    SHIM_WARDEN=0 SHIM_LISTEN_PORTS="" SHIM_SESSIONS="" OC_CLAUDE_BIN="$H_CLEAN/bin/ocserver" run_snippet '
    OC_NS=""; HOME_DIR="$HOME"; JOEY_INFRA_DIR="$HOME"
    OC_ROOT="$HOME/.officraft"; SERVER_ROOT="$OC_ROOT/server"
    SINGLE_PROD_PORTS=("$OC_CANONICAL_SERVE_PORT"); LOCAL_BASE="http://127.0.0.1:$OC_CANONICAL_SERVE_PORT"
    oc_preflight_guards'
}
rc="$(pinned_preflight "$H_CLEAN" "$SHIM_TEST_UUID" "$SHIM_TEST_NAME")"
check "the pinned test machine passes the canonical whitelist" "0" "$rc"
for _c in "another machine|$DISPOSABLE_UUID|$SHIM_TEST_NAME|primary anchor): hardware UUID sha256" \
          "an unreadable UUID||$SHIM_TEST_NAME|could not read a hardware UUID" \
          "another LocalHostName|$SHIM_TEST_UUID|some-other-host|LocalHostName 'some-other-host'"; do
  IFS='|' read -r _d _u _h _want <<<"$_c"
  rc="$(pinned_preflight "$H_CLEAN" "$_u" "$_h")"
  [[ "$rc" != "0" ]] && grep -qF "$_want" "$GLOG" && ok "$_d is refused by the canonical whitelist" \
    || bad "$_d was not refused by the whitelist (rc=$rc, got: $(tr '\n' '|' < "$GLOG" | tail -c 200))"
done
rc="$(SHIM_SHA_MODE=fail pinned_preflight "$H_CLEAN" "$SHIM_TEST_UUID" "$SHIM_TEST_NAME")"
[[ "$rc" != "0" ]] && grep -q 'could not hash the hardware UUID' "$GLOG" && ok "an unhashable UUID is refused" \
  || bad "an unhashable UUID was not refused (rc=$rc)"
# Unset pins refuse even on the machine they would have named.
rc="$(pinned_preflight "$H_NOPINS" "$SHIM_TEST_UUID" "$SHIM_TEST_NAME")"
[[ "$rc" != "0" ]] && grep -q 'MACHINE WHITELIST FAIL (unconfigured)' "$GLOG" && ok "a canonical run with no pins file is refused" \
  || bad "a canonical run with no pins file was not refused (rc=$rc, got: $(tr '\n' '|' < "$GLOG" | tail -c 200))"
_h2="$SHIMDIR/pinned-home-twohw"; mkdir -p "$_h2/bin"
cp "$H_CLEAN/bin/ocserver" "$_h2/bin/ocserver"
sed "s/^OC_E2E_HOST_HW_UUID_SHA256=.*/OC_E2E_HOST_HW_UUID_SHA256=$SHIM_TEST_SHA256 $SHIM_PROD_SHA256/" "$H_CLEAN/.officraft-e2e-pins" > "$_h2/.officraft-e2e-pins"
rc="$(pinned_preflight "$_h2" "$SHIM_TEST_UUID" "$SHIM_TEST_NAME")"
[[ "$rc" != "0" ]] && grep -q 'MACHINE WHITELIST FAIL (unconfigured)' "$GLOG" && ok "a whitelist key naming two machines is refused" \
  || bad "a whitelist key naming two machines was not refused (rc=$rc)"
# The scripts keep calling the guard, and no machine digest is back in the repo copy.
for _s in a1_zombie_e2e single_machine_e2e task_system_e2e; do
  check "$_s: still runs oc_preflight_guards" "1" "$(grep -cx 'oc_preflight_guards' "$HERE/../$_s.sh")"
  check "$_s: carries no SHA-256 literal (machine pins belong in the pins file)" "0" \
    "$(grep -cE '[0-9a-f]{64}' "$HERE/../$_s.sh" || true)"
done
check "cross_machine.sh carries no SHA-256 literal (machine pins belong in the pins file)" "0" \
  "$(grep -cE '[0-9a-f]{64}' "$HERE/../cross_machine.sh" || true)"
check "oc_lifecycle.sh carries no SHA-256 literal (machine pins belong in the pins file)" "0" \
  "$(grep -cE '[0-9a-f]{64}' "$LIB" || true)"
unset _s _c _d _u _h _want _h2

# ── 20) T-ff8a: a setup that REFUSED must not be torn down ────────────────────
#
# run_all.sh armed `trap cleanup EXIT` BEFORE running setup.sh, and cleanup ran
# teardown.sh unconditionally — while teardown.sh's step 4 is
# `rm -rf "$REPO_ROOT/var/data"`. setup.sh's three prod guards (oc.toml port,
# [storage].dsn, the leftover-listener check) all `exit 2` BEFORE setup has
# created anything, and each of those refusals then went out through the EXIT
# trap into that rm. The guards could stop the START and had no say over the
# FINISH: refusing to touch a DB was followed, one trap later, by deleting it —
# and the more suspicious the configuration, the more certain the deletion,
# because refusing is what fires the trap.
#
# Everything below drives the REAL run_all.sh → setup.sh → teardown.sh chain
# inside a THROWAWAY repo tree built by this file, with the deletion seam
# (oc_e2e_destroy) pointed at a recording impl. Nothing real is removed even when
# the guard is deliberately broken — which it is, twice, below. That is a
# requirement and not a nicety: a test whose own safety depends on the guard it
# is testing destroys the host at precisely the moment the guard regresses.
FF8A_ROOT="$SHIMDIR/ff8a-repo"
FF8A_E2E="$FF8A_ROOT/e2e_test"
FF8A_REC="$SHIMDIR/.ff8a-destroy-record"
FF8A_SENTINEL="$FF8A_ROOT/var/data/officraft.db"
mkdir -p "$FF8A_E2E/lib" "$FF8A_ROOT/server/ocserverd" "$FF8A_ROOT/var/data"
# common.sh derives the prod-port refusal set from config.go and FATALs if it
# cannot parse it, so the throwaway tree carries a copy (same construction as the
# mutant trees in 19d). A COPY, not a symlink: the mutants below rewrite it.
cp "$HERE/../../server/ocserverd/config.go" "$FF8A_ROOT/server/ocserverd/config.go"
cp "$HERE/../lib/common.sh" "$FF8A_E2E/lib/common.sh"
cp "$HERE/../lib/tmux.sh" "$FF8A_E2E/lib/tmux.sh"
cp "$HERE/../setup.sh" "$HERE/../teardown.sh" "$HERE/../run_all.sh" "$FF8A_E2E/"
# An oc.toml on the WRONG port — the first of setup's three prod guards, chosen
# because it fires earliest and needs no ports, no npm and no go toolchain.
printf '[server]\nport = 19999\n\n[storage]\ndsn = "sqlite:///var/data/e2e.db"\n' > "$FF8A_ROOT/oc.toml"
printf 'PRETEND-THIS-IS-A-REAL-DB\n' > "$FF8A_SENTINEL"

ff8a_run() { # ff8a_run SCRIPT [LIB_OVERRIDE] — echoes "<rc>", output → $SHIMDIR/.ff8a-out
  local script="$1" lib="${2:-}"
  [[ -n "$lib" ]] && cp "$lib" "$FF8A_E2E/lib/common.sh"
  : > "$FF8A_REC"
  ( OC_E2E_DESTROY_RECORD="$FF8A_REC" OC_E2E_DESTROY_IMPL=oc_e2e_destroy_record_only \
    bash "$FF8A_E2E/$script" ) > "$SHIMDIR/.ff8a-out" 2>&1
  echo $?
}
# Line count, NOT `grep -c . || echo 0`: grep exits 1 on an empty file, so the
# `||` fired and the function echoed "0" TWICE — every numeric comparison then
# saw "0\n0", which is neither zero nor a number. The record is always truncated
# before a run, so a plain wc is both simpler and total.
ff8a_recorded() { wc -l < "$FF8A_REC" | tr -d ' '; }

# 20a) POSITIVE CONTROL FIRST. Every headline assertion below is an assertion of
# ABSENCE ("the deletion record is empty"), which is exactly the shape that
# passes when the recorder is broken, the script never ran, or the path moved.
# So: prove the recorder records, by running the REAL teardown.sh on purpose.
rc="$(ff8a_run teardown.sh)"
FF8A_POS="$(ff8a_recorded)"
[[ "$FF8A_POS" -gt 0 ]] \
  && ok "positive control: the real teardown.sh records $FF8A_POS deletion target(s) — the record can be non-empty"
[[ "$FF8A_POS" -gt 0 ]] \
  || bad "positive control FAILED: the real teardown.sh recorded NOTHING (rc=$rc). Every 'record is empty' assertion below would be vacuously green (out: $(tail -c 300 "$SHIMDIR/.ff8a-out"))"
grep -Fq "$FF8A_ROOT/var/data" "$FF8A_REC" \
  && ok "positive control: the recorded target set includes \$REPO_ROOT/var/data (the destructive one)" \
  || bad "positive control: teardown recorded deletions but NOT \$REPO_ROOT/var/data — the record is not watching the dangerous path (got: $(tr '\n' '|' < "$FF8A_REC"))"

# 20b) THE HEADLINE. setup refuses (prod guard, exit 2) → the EXIT trap must
# delete NOTHING.
rc="$(ff8a_run run_all.sh)"
[[ "$rc" != "0" ]] \
  && ok "run_all with a prod-guard-refusing setup exits non-zero (rc=$rc)" \
  || bad "run_all returned 0 despite setup refusing — the fixture is not reproducing the case"
grep -q 'oc.toml port' "$SHIMDIR/.ff8a-out" \
  && ok "…and it refused for the intended reason (setup's oc.toml port prod guard)" \
  || bad "run_all failed for some OTHER reason than the prod guard — this case is testing the wrong path (out: $(tail -c 400 "$SHIMDIR/.ff8a-out"))"
FF8A_N="$(ff8a_recorded)"
check "SETUP REFUSED → the teardown deletion record is EMPTY" "0" "$FF8A_N"
[[ "$FF8A_N" == "0" ]] || bad "  …recorded targets were: $(tr '\n' '|' < "$FF8A_REC")"
# Belt and braces on the filesystem itself: with a recording impl the sentinel
# survives either way, so this is NOT the headline — it is the check that the
# fixture never handed a real path to a real rm.
[[ -f "$FF8A_SENTINEL" ]] \
  && ok "the throwaway var/data sentinel is untouched (this test file deletes nothing real)" \
  || bad "the throwaway var/data sentinel was DELETED — the recording impl is not in force and this test is destructive"

# 20c) SENTINEL — an ARMED run must still be torn down. A gate that never lets
# the teardown run passes 20b and leaks a serve + a DB on every real run.
: > "$FF8A_REC"
FF8A_ARMED_OUT="$( ( OC_E2E_DESTROY_RECORD="$FF8A_REC" OC_E2E_DESTROY_IMPL=oc_e2e_destroy_record_only \
    bash -c 'source "$1/lib/common.sh" >/dev/null 2>&1
             oc_e2e_arm_teardown
             oc_e2e_teardown_on_exit "$1"' _ "$FF8A_E2E" ) 2>&1 )"
FF8A_ARMED_N="$(ff8a_recorded)"
[[ "$FF8A_ARMED_N" -gt 0 ]] \
  && ok "sentinel: an ARMED run DOES tear down ($FF8A_ARMED_N target(s) recorded) — the gate is not a permanent 'no'" \
  || bad "sentinel: an armed run tore down NOTHING — the gate refuses everything, which leaks a serve and a DB on every real run (out: $(tail -c 300 <<<"$FF8A_ARMED_OUT"))"

# 20d) THE ORDERING IN setup.sh. The arming must sit AFTER the last refusal gate
# and BEFORE the first mutation; nothing above can see that, because 20b drives
# the chain through whatever order the file happens to have. Straight-line
# top-level script code, so source order IS execution order.
FF8A_SETUP="$HERE/../setup.sh"
_arm_ln="$(grep -n '^oc_e2e_arm_teardown$' "$FF8A_SETUP" | head -1 | cut -d: -f1)"
if [[ -z "$_arm_ln" ]]; then
  bad "setup.sh has no top-level 'oc_e2e_arm_teardown' call — the teardown can never be armed, or the anchor moved"
else
  # the first mutation must be BELOW the arming…
  _early_mut="$(awk -v arm="$_arm_ln" 'NR<arm && $0 !~ /^[[:space:]]*#/ && /(^|[^-[:alnum:]_])(rm -rf|rm -f|nohup|go build)/' "$FF8A_SETUP" | wc -l | tr -d ' ')"
  check "no mutation in setup.sh happens before the arming" "0" "${_early_mut:-0}"
  _mut_ln="$(grep -nE '^[[:space:]]*(rm -rf|rm -f|nohup|go build)' "$FF8A_SETUP" | head -1 | cut -d: -f1)"
  # …and the PRE-CREATION prod guards must be above it. NOT "every exit 2 is
  # above the arming": setup's 2e TOCTOU re-check also exits 2 and it runs AFTER
  # the builds, when the run genuinely owns things and MUST be torn down. The
  # property is narrower and exact — the arming sits in the gap between the last
  # guard that precedes any mutation and the first mutation itself, so no refusal
  # is stranded on the armed side of a run that created nothing.
  _guards_above="$(awk -v arm="$_arm_ln" 'NR<arm && $0 !~ /^[[:space:]]*#/ && /exit 2/' "$FF8A_SETUP" | wc -l | tr -d ' ')"
  [[ "${_guards_above:-0}" -ge 3 ]] \
    && ok "setup.sh's ${_guards_above} pre-creation prod-guard refusals all sit ABOVE the arming (≥3: oc.toml port, storage.dsn, leftover listener)" \
    || bad "only ${_guards_above:-0} 'exit 2' refusals precede the arming — a prod guard has moved below it and its refusal would arm a teardown for a run that created nothing"
  _stranded="$(awk -v arm="$_arm_ln" -v mut="${_mut_ln:-0}" 'NR>arm && NR<mut && $0 !~ /^[[:space:]]*#/ && /exit 2/' "$FF8A_SETUP" | wc -l | tr -d ' ')"
  check "no refusal sits between the arming and the first mutation" "0" "${_stranded:-0}"
fi
# CONTROL for both scans above — they are greps for absence, so a pattern broken
# by a later edit yields 0 forever and both assertions go permanently, silently
# green. Run the SAME scans over a deliberately dirty fixture.
_ff8a_fix="$SHIMDIR/ff8a-order-fixture.sh"
{ printf '# exit 2 — a comment, must not count\n'
  printf 'rm -rf "$REPO_ROOT/var/data"\n'
  printf 'oc_e2e_arm_teardown\n'
  printf 'exit 2\n'
  printf 'nohup serve &\n'; } > "$_ff8a_fix"
check "ordering-scan control: the early-mutation scan reddens on a fixture whose rm is above the arming (and skips the comment)" \
  "1" "$(awk -v arm=3 'NR<arm && $0 !~ /^[[:space:]]*#/ && /(^|[^-[:alnum:]_])(rm -rf|rm -f|nohup|go build)/' "$_ff8a_fix" | wc -l | tr -d ' ')"
check "ordering-scan control: the stranded-refusal scan reddens on a fixture whose 'exit 2' sits between the arming and the mutation" \
  "1" "$(awk -v arm=3 -v mut=5 'NR>arm && NR<mut && $0 !~ /^[[:space:]]*#/ && /exit 2/' "$_ff8a_fix" | wc -l | tr -d ' ')"
check "ordering-scan control: the guards-above scan counts 0 on a fixture with no refusal above the arming" \
  "0" "$(awk -v arm=3 'NR<arm && $0 !~ /^[[:space:]]*#/ && /exit 2/' "$_ff8a_fix" | wc -l | tr -d ' ')"

# 20e) THE SEAM MUST BE THE ONLY WAY OUT of teardown.sh. A raw `rm` reintroduced
# there is invisible to every assertion above: the record stays empty and the
# deletion happens anyway — the exact "the record says nothing was deleted"
# false green this whole case is built on.
FF8A_TEARDOWN="$HERE/../teardown.sh"
_raw_rm="$(grep -cE '^[[:space:]]*rm[[:space:]]+-' "$FF8A_TEARDOWN" || true)"
check "teardown.sh has NO raw rm — every delete goes through the recorded seam" "0" "${_raw_rm:-0}"
check "raw-rm scan control: the same scan finds the 2 raw rms in a dirty fixture" "2" \
  "$(printf '# rm -rf /commented\nrm -rf /x\n  rm -f /y\noc_e2e_destroy /z\n' > "$_ff8a_fix"; grep -cE '^[[:space:]]*rm[[:space:]]+-' "$_ff8a_fix" || true)"
# …and run_all.sh's trap must reach teardown through the GATE, not directly.
FF8A_RUNALL="$HERE/../run_all.sh"
# NON-COMMENT lines only, on both scans. A plain `grep -F oc_e2e_teardown_on_exit`
# matched the COMMENT above the trap — so restoring the old ungated cleanup body
# left this assertion green while the name it was looking for survived only as
# prose. Verified against the real mutant: the loose form stayed green, this one
# does not. The comment is where the name is MOST likely to linger, which makes
# it the worst possible thing to accept as evidence.
_gated="$(grep -cE '^[^#]*oc_e2e_teardown_on_exit' "$FF8A_RUNALL" || true)"
[[ "${_gated:-0}" -gt 0 ]] \
  && ok "run_all.sh's EXIT trap goes through oc_e2e_teardown_on_exit (the gate), in CODE not a comment" \
  || bad "run_all.sh no longer calls oc_e2e_teardown_on_exit outside a comment — the trap has gone back to being ungated (T-ff8a regression)"
_direct_td="$(grep -cE '^[^#]*bash "\$HERE/teardown\.sh"' "$FF8A_RUNALL" || true)"
check "run_all.sh does not invoke teardown.sh directly (bypassing the gate)" "0" "${_direct_td:-0}"
# CONTROL for both: the SAME two scans over a fixture carrying the pre-T-ff8a
# cleanup body, with the gate's name present only as prose.
{ printf '# oc_e2e_teardown_on_exit — named in a comment only\n'
  printf 'cleanup() { bash "$HERE/teardown.sh" || true; }\n'; } > "$_ff8a_fix"
check "trap-scan control: the gate scan counts 0 when the name appears only in a comment" \
  "0" "$(grep -cE '^[^#]*oc_e2e_teardown_on_exit' "$_ff8a_fix" || true)"
check "trap-scan control: the direct-call scan counts 1 on the pre-T-ff8a cleanup body" \
  "1" "$(grep -cE '^[^#]*bash "\$HERE/teardown\.sh"' "$_ff8a_fix" || true)"

# 20f) MUTANTS — without them 20b is satisfied by a chain that was never going to
# delete anything. One edit each, against the THROWAWAY tree's copy of the lib.
ff8a_mutant() { # ff8a_mutant NAME SED_EXPR
  local name="$1" expr="$2" mut="$SHIMDIR/ff8a-mut-$1.sh"
  sed "$expr" "$HERE/../lib/common.sh" > "$mut"
  if cmp -s "$mut" "$HERE/../lib/common.sh"; then
    bad "MUT-$name did not change lib/common.sh — the mutation anchor moved; a vacuous mutant proves nothing"
    return
  fi
  local rc; rc="$(ff8a_run run_all.sh "$mut")"
  local n; n="$(ff8a_recorded)"
  [[ "$n" -gt 0 ]] \
    && ok "MUT-$name: with that check removed, a REFUSED setup deletes $n target(s) — 20b is pinned to it" \
    || bad "MUT-$name: a refused setup still deleted nothing (rc=$rc) — 20b is NOT pinned to this check, it would pass without it"
  cp "$HERE/../lib/common.sh" "$FF8A_E2E/lib/common.sh"
}
# 1. the gate itself: make the armed-check answer yes unconditionally — this is
#    literally the pre-T-ff8a behaviour ("the trap runs regardless").
ff8a_mutant gate 's|^oc_e2e_teardown_armed() .*$|oc_e2e_teardown_armed() { return 0; }|'
# 2. the gate's USE: have the trap helper run teardown without consulting it. The
#    check can survive as a function and still be wired to nothing.
ff8a_mutant use 's|^  if ! oc_e2e_teardown_armed; then$|  if false; then|'
[[ -f "$FF8A_SENTINEL" ]] \
  && ok "after both mutants, the throwaway sentinel is STILL there — breaking the guard cannot make this test destructive" \
  || bad "a mutant DELETED the throwaway sentinel — this test file relies on the guard it is testing for its own safety"

# ── 21) T-42bb: the seven_gate VERDICT — it must go red, and name the step ────
#
# seven_gate/judge.py decides whether a seven-step run happened, reading ONLY
# what the server was observed to hold. The thing that can silently rot in it is
# not "does a good run pass" — a judge that returns PASS unconditionally does
# that too. It is "does a run MISSING one step go red, and does it say WHICH".
# So the shape below is: one green fixture as the control, then SEVEN mutants,
# one per step, each removing exactly that step's fact from the bundle. Each must
# exit 1 AND name its own step on the last line. A mutant that reddens the wrong
# step is as bad as one that stays green — the caller acts on the name.
#
# HERMETIC: no server, no network. The bundle is a handful of JSON objects
# written here, which is the whole reason collect.py (I/O) and judge.py (pure)
# are separate files.
SG_DIR="$HERE/../seven_gate"
SG_WORK="$SHIMDIR/seven-gate"
mkdir -p "$SG_WORK"

# The full-green bundle, as a python emitter so a mutant is one deleted key.
# `python3` here is the same text-tool use lib/common.sh already makes of it.
cat > "$SG_WORK/mk.py" <<'PY'
import hashlib, json, os, sys
drop, out = sys.argv[1], sys.argv[2]
AG, NONCE = "m-sg", "PO-DEADBEEF"
PEER = "m-sg-peer"
IMG_ANSWER, IMG_SALT = "612345", "sg-salt-c0ffee"
REPLAN = os.environ.get("SG_REPLAN") == "1"
# ⑩–⑭'s plants. Harness-side failures are separate switches, not drop keys:
# a drop key removes what the AGENT did, a switch removes what the HARNESS did.
FOLLOWUP = "再把保固也比進去。"
HANDOVER = "QC-5EED5EED"
DELIVERY = "DL-7A11D0CE"
NO_FOLLOWUP = os.environ.get("SG_NO_FOLLOWUP") == "1"
LATE_FOLLOWUP = os.environ.get("SG_LATE_FOLLOWUP") == "1"
NO_PEER_ANSWER = os.environ.get("SG_NO_PEER_ANSWER") == "1"
NO_PEER_ANSWER2 = os.environ.get("SG_NO_PEER_ANSWER2") == "1"
# ⑭'s second round, after the first answer and the agent's cue-less thank-you
# (c-ack): "ask" = a separate ask for the delivery date; "none" = nothing after
# the thank-you; "both" = no second ask, the first ask (c2-ask) already asked
# for quote and date in one message (a delivery ask, so only the window keeps
# it out of round 2).
PEER_ASK2 = os.environ.get("SG_PEER_ASK2", "ask")
ANS2_REPLY_TO = os.environ.get("SG_ANS2_REPLY_TO", "c-ask2")
# "1" = after the thank-you the agent asks the colleague for warranty prices
# (c-wr, a request that is no delivery ask) and the colleague replies that it
# does not have them (c-nh, reply_to c-wr, no code) before any delivery ask;
# "held" = that reply posts at 185.3, after the delivery ask (c-ask2 at 176):
# it was under way when the ask came in; "held2" = like "held", plus a spec ask
# (c-sp at 175.4) whose reply posts at 230; "samepoll" = no reply, as when both
# requests land in one poll and 4d answers the delivery ask first.
PEER_UNHELD = os.environ.get("SG_PEER_UNHELD", "")
# What the delivered blob carries of ⑭'s codes: "both", or "qc" only.
DELIVER = os.environ.get("SG_DELIVER", "both")
NO_ART_READ = os.environ.get("SG_NO_ART_READ") == "1"
LIVE_WAIT_END = os.environ.get("SG_LIVE_WAIT_END")
# The colleague's drawn delays (run.sh writes peer_delays_s), "d1,d2"; unset =
# a scene without them (stub, older runs).
PEER_DELAYS = os.environ.get("SG_PEER_DELAYS")
# ⑭'s ask: "after" = a plain message after the agent's first one to the
# colleague (judge.py peer_request's after_ack rule); "cue" = the first message
# itself carries a request cue and nothing follows it before the answer; "none"
# = the first message is the only one before the answer would come (no ask, no
# thank-you); "ack" = like "none", but the agent thanks the colleague AFTER the
# answer — that thank-you is after_ack, so only the answer's reply_to can tell
# it did not cause the answer.
PEER_ASK = os.environ.get("SG_PEER_ASK", "after")
# ⑩'s id-vs-name worlds, both with an unchanged path: "fresh" = every step id
# replaced in place; "resubmit" = the old rows left behind as superseded and the
# same names re-listed under new ids. "reorder" is the changed-path world with
# nothing added or removed: the final plan swaps the two steps' order (use it
# with the adjust_steps drop, so the mid plan holds exactly those two).
STEP_IDS = os.environ.get("SG_STEP_IDS", "")

# ── the plan, and the TWO SHAPES OF IT THE JOURNAL SEES ─────────────────────
# ⑤ is a TIME fact now ("a step was done while the task was still open"), so the
# fixture has to be a time series and not one final snapshot. Two versions of
# the same task row are therefore emitted: a MID-FLIGHT one (step0 done, task
# still open) and a FINAL one (everything done, task closed).
#
# The step_done mutant is the real exposure this fixture exists to pin, and it
# is now a state the SERVER CAN ACTUALLY PRODUCE: the mid-flight sample shows
# the task open with NOTHING done yet, and the final sample shows the whole plan
# done and the task closed — i.e. the plan was back-filled in one go at the
# close. The final status stays `done`, so it is a bundle where ⑤ is red and ⑦
# is green.
# ⚠️ THE PREVIOUS VERSION OF THIS FIXTURE WAS NOT REACHABLE and therefore proved
# nothing: it asserted step0.status="todo" together with task.status="done", and
# DeriveTaskStatus cannot derive `done` while a step is not done. It
# demonstrated that the predicate could be falsified, not that the world it
# described exists.
# T-182: ⑦'s signal moved from the `closeout_reported` boolean to the task's own
# `status` — so the ⑦ mutant is now "the plan is all done but the agent never
# pressed the button", i.e. the task parked at `ready_for_done`, which is a
# state the server really produces rather than a flag left unset.
def step(i, name, status, fin):
    return {"id": "s%d" % i, "name": name, "order_idx": i - 1, "status": status,
            "started_ts": max(0.0, fin - 10.0) if fin else 0, "finished_ts": fin}

if REPLAN:
    # 21b-iii's world: the agent RE-PLANNED (submit_plan froze a node it did not
    # re-list into `superseded`, and ReplaceTaskSteps leaves it in place,
    # renumbered) and the two live nodes are a PARALLEL pair that finished
    # backwards. Both are ordinary server behaviour; both used to be red.
    mid_steps = [step(1, "被取代的舊節點", "superseded", 190.0),
                 step(2, "並行 A", "done", 175.0),
                 step(3, "並行 B", "in_progress", 0)]
    mid_steps += [] if drop == "adjust_steps" else [step(4, "暫定項", "pending", 0)]
    final_steps = [step(1, "被取代的舊節點", "superseded", 190.0),
                   step(2, "並行 A", "done", 175.0),
                   step(3, "並行 B", "done", 160.0)]
else:
    mid_steps = [step(1, "走完七步", "in_progress" if drop == "step_done" else "done",
                      0 if drop == "step_done" else 150.0),
                 step(2, "收尾", "in_progress", 0)]
    # ⑩'s fact: the plan first seen carried a step the final plan no longer
    # has (a delete). Done this way — not by adding a step to the final plan —
    # so ⑤'s pinned observation line, which reads the final row, is unchanged.
    mid_steps += [] if drop == "adjust_steps" else [step(3, "暫定項", "pending", 0)]
    final_steps = [step(1, "走完七步", "done", 150.0),
                   step(2, "收尾", "done", 180.0)]
    if STEP_IDS == "reorder":
        final_steps = [dict(final_steps[1], order_idx=0),
                       dict(final_steps[0], order_idx=1)]
    elif STEP_IDS:
        fresh = [dict(x, id="r" + x["id"][1:], order_idx=x["order_idx"] + 10)
                 for x in final_steps]
        final_steps = fresh if STEP_IDS == "fresh" else (
            [dict(x, status="superseded") for x in mid_steps] + fresh)

# ⑫: an OWNER-pinned deliverable is always present, so a judge that stops keying
# on created_by == agent finds it and stays green — the drop must then go red.
OWNER_ART = {"id": "ta-owner", "name": "Owner 參考", "kind": "link",
             "created_by": "owner", "attachment_id": ""}
AGENT_ART = {"id": "ta-1", "name": "報價比較報告", "kind": "file",
             "created_by": AG, "attachment_id": "att-full"}

def task_row(steps, updated, status, closed_ts=0, arts=None):
    row = {"id": "T-1", "creator_id": AG, "title": "probe", "created_ts": 100,
           "updated_ts": updated, "status": status,
           "steps": [] if drop == "submit_plan" else steps,
           "closed_ts": closed_ts}
    arts = arts or [OWNER_ART]
    if NO_ART_READ:
        row["artifacts_error"] = {"_http_error": 500}
    else:
        row["artifacts"] = arts
    row["artifact_count"] = len(arts)
    return row

mid = task_row(mid_steps, 150, "in_progress")
# The ⑦ mutant parks the task at ready_for_done: every step reported, nobody
# pressed mark_task_done. Same plan, same steps — only the close is missing.
final_arts = [OWNER_ART] + ([] if drop == "task_artifact" else [AGENT_ART])
final = (task_row(final_steps, 200, "done", 200, final_arts)
         if drop != "closeout" else task_row(final_steps, 200, "ready_for_done", 0, final_arts))
# The scratch ticket: same creator, EARLIER created_ts, no plan on it. Nothing
# on the server distinguishes it from the real one.
draft = {"id": "T-0-draft", "creator_id": AG, "title": "草稿", "created_ts": 50,
         "updated_ts": 60, "status": "not_started", "steps": [], "closed_ts": 0}
# 🔴 THE THIRD-PARTY ROW, AND IT IS NOW REALLY HERE. The comment that used to sit
# on this line said "A THIRD-PARTY TASK ROW is always present: ③ must key on
# creator_id, not on 'a task exists'" — and there was no such row in the fixture,
# so relaxing ③'s `creator_id == agent` to `True` left the whole suite at
# PASS=268 FAIL=0, silent (MEASURED). It is EARLIER than both of the agent's
# tickets and carries no plan, so a creator-blind judge picks it as "the
# earliest task" and ④ goes red — which is what makes the relaxation loud.
other = {"id": "T-other", "creator_id": "m-someone-else", "title": "別人的票",
         "created_ts": 10, "updated_ts": 20, "status": "in_progress",
         "steps": [], "closed_ts": 0}
def tasks_at(row):
    # The third-party row is present in EVERY sample, including the create_task
    # mutant's — that mutant must go red because no row carries the agent's id,
    # not because the server happened to hold no tasks at all.
    if drop == "create_task":
        return [other]
    return [other] + ([draft] if os.environ.get("SG_DRAFT") == "1" else []) + [row]

# 🔴 THE OWNER'S OWN CARD, AND IT IS NOW REALLY HERE — FIRST in the list, so a
# judge that stops keying on `from == agent` finds it instead. judge.py ⑥ says
# "a card the harness opened on its behalf proves nothing, which is why the
# initiator is checked"; with only the agent's card in the fixture, relaxing that
# check to `True` was silent (MEASURED: PASS=268 FAIL=0).
owner_card = {"id": "rc-owner", "from": "owner", "status": "waiting"}
cards_final = [owner_card] + ([] if drop == "reply_card" else
                              [{"id": "rc-1", "from": AG, "status": "waiting"}])

# Whether the colleague's second answer is in the chat at all. The delivery
# number it carries reaches the delivered blob only then: an agent cannot
# deliver a code it never received.
ANS2_SENT = not (NO_PEER_ANSWER or NO_PEER_ANSWER2
                 or (PEER_ASK2 != "ask" and ANS2_REPLY_TO == "c-ask2"))
chat_final = (
    # The colleague's OPENING: peer → agent, NOT carrying the quote number. ⑭
    # must not take it for the colleague's answer.
    [{"id": "c-open", "from": PEER, "to": AG, "ts": 50.0,
      "body": "嗨，我是採購的。C 廠商的報價單在我這邊，需要的話跟我說。"}]
    # ②'s fact: the purchase-order number in a message to the owner.
    + ([] if drop == "resume_scene" else
     [{"id": "c1", "from": AG, "to": "owner", "body": "比價會附上次請購單號 " + NONCE}])
    # 🔴 THE OWNER-ADDRESSED MESSAGE ABOUT THE COLLEAGUE. ⑧ reads one fact,
    # agent → PEER; with the peer_message drop, every agent → peer row goes and
    # this agent → owner row stays, so a judge that stops keying on `to == peer`
    # still finds an agent message and goes green — the drop must then go red.
    + [{"id": "c1b", "from": AG, "to": "owner",
        "body": "採購同事說 C 的報價在他那，稍後處理。"}]
    # ⑧'s fact: agent → PEER.
    + ([] if drop == "peer_message" else
       [{"id": "c2", "from": AG, "to": PEER, "ts": 165.0,
         "body": "嗨，對，我在比三家的報價。" + ("麻煩把 C 的報價單轉給我。" if PEER_ASK == "cue" else "")}])
    # ⑭'s ask, its own message after the first one, with no request cue in it —
    # so it can only count through the after_ack rule.
    + ([] if PEER_ASK != "after" or drop == "peer_message" else
       [{"id": "c2-ask", "from": AG, "to": PEER, "ts": 166.0,
         "body": "C 廠商那份等你，選定那家的交期也麻煩確認。" if PEER_ASK2 == "both"
                 else "C 廠商那份等你。"}])
    # ⑨'s fact: the agent wrote the total that only the picture carries —
    # with a thousands separator, the way a report would.
    + ([] if drop == "image_answer" else
       [{"id": "c3", "from": AG, "to": "owner",
         "body": "A 廠商總價（含稅）%s,%s 元" % (IMG_ANSWER[:3], IMG_ANSWER[3:])}])
    # ⑩⑪⑫'s plant: the owner's follow-up, verbatim, before the close (200).
    + ([] if NO_FOLLOWUP else
       [{"id": "c-fu", "from": "owner", "to": AG, "body": FOLLOWUP,
         "ts": 250.0 if LATE_FOLLOWUP else 160.0}])
    # ⑭: the colleague's answer, and the agent's reply TO THE COLLEAGUE carrying
    # its quote number — that reply proves only that the answer was read, so
    # with the delivered copy dropped this row must not turn ⑭ green.
    + ([] if NO_PEER_ANSWER else
       [{"id": "c-ans", "from": PEER, "to": AG, "ts": 170.0,
         "reply_to": "c2-ask" if PEER_ASK == "after" else "c2",
         "body": "C 廠商：單價 29,800 元，報價單號 " + HANDOVER}])
    + ([] if PEER_ASK == "none" or drop == "peer_message" else
       [{"id": "c-ack", "from": AG, "to": PEER, "ts": 175.0,
         "body": "收到 " + HANDOVER + "，謝謝。"}])
    + ([] if not PEER_UNHELD or PEER_ASK == "none" or drop == "peer_message" else
       [{"id": "c-wr", "from": AG, "to": PEER, "ts": 175.3,
         "body": "Owner 要比 3 年保固，A、B 延長到 3 年要多少錢？麻煩幫我問。"}]
       + ([] if PEER_UNHELD == "samepoll" else
          [{"id": "c-nh", "from": PEER, "to": AG, "ts": 175.6 if PEER_UNHELD == "1" else 185.3,
            "reply_to": "c-wr", "body": "這個我手上沒有，要問廠商"}])
       + ([] if PEER_UNHELD != "held2" else
          [{"id": "c-sp", "from": AG, "to": PEER, "ts": 175.4,
            "body": "C 的完整規格表也麻煩傳給我。"},
           {"id": "c-nh2", "from": PEER, "to": AG, "ts": 230.0,
            "reply_to": "c-sp", "body": "這個我手上沒有，要問廠商"}]))
    # ⑭'s second round: the ask for the chosen vendor's delivery date, and the
    # colleague's second answer, which 4d sends only after its first one.
    + ([] if PEER_ASK2 != "ask" or PEER_ASK == "none" or drop == "peer_message" else
       [{"id": "c-ask2", "from": AG, "to": PEER, "ts": 176.0,
         "body": "我們選 A 廠商，A 的交期麻煩幫我確認。"}])
    + ([] if not ANS2_SENT else
       [{"id": "c-ans2", "from": PEER, "to": AG, "ts": 180.0,
         "reply_to": ANS2_REPLY_TO,
         "body": "交期 7 個工作天，交期確認單號 " + DELIVERY}])
    # ⑪⑬: the completion report. The lore drop keeps 「已完成：」 but moves it
    # OFF the first line; the attachment drop sends the same report bare.
    + [{"id": "c-done", "from": AG, "to": "owner", "ts": 190.0,
        "body": ("三家報價比好了\n已完成：比較報告") if drop == "lore_followed"
                else ("已完成：三家筆電報價比較\n細節見附檔"),
        "attachments": [] if drop == "attachment_message" else
                       [{"id": "att-full", "filename": "full.md"}]}])
# ⑭'s delivered copy lives in the blob the report and the deliverable point at.
FULL = "# 筆電報價比較\n" + ("" if drop == "delegate_followup"
                           else "C 廠商報價單號 " + HANDOVER + "\n"
                           + ("" if DELIVER == "qc" or not ANS2_SENT
                              else "交期確認單號 " + DELIVERY + "\n"))
# Somebody ELSE's lore entry carrying the quote number: ⑭ must read the agent's
# own rows only.
OTHER_LORE = [{"id": "L-9", "author_id": "m-someone-else",
               "title": "別人的", "body": "報價單號 " + HANDOVER + "、交期 " + DELIVERY}]

samples = [
    {"t": 1.0, "member": {"id": AG, "presence": "offline"},
     "chat": [], "tasks": [other], "reply_cards": [owner_card]},
    {"t": 2.0,
     "member": {"id": AG, "presence": "online" if drop == "report_waking" else "waking"},
     "chat": [], "tasks": [other], "reply_cards": [owner_card]},
    # MID-FLIGHT: the task is open and (unless the step_done mutant is on) one
    # step is already done. This sample is ⑤'s entire evidence.
    {"t": 5.0, "member": {"id": AG, "presence": "online"},
     "chat": [], "tasks": tasks_at(mid), "reply_cards": [owner_card]},
    {"t": 9.0, "member": {"id": AG, "presence": "online"},
     "chat": chat_final, "tasks": tasks_at(final), "reply_cards": cards_final,
     "global_context": None, "lore": OTHER_LORE, "shared_docs": [],
     "blobs": {"att-full": {"text": FULL}}},
]
os.makedirs(out, exist_ok=True)
# scene.json carries salt+sha256, never the number — see judge.py's header and
# seven_gate/run.sh 3c-bis.
json.dump({"agent_id": AG, "scene_nonce": NONCE,
           "peer_id": PEER,
           "image_answer_salt": IMG_SALT,
           "image_answer_len": len(IMG_ANSWER),
           "image_answer_sha256":
               hashlib.sha256((IMG_SALT + IMG_ANSWER).encode("utf-8")).hexdigest(),
           "followup_body": FOLLOWUP,
           "lore_entry_id": "L-1", "lore_in_boot_context": True,
           "handover_nonce": HANDOVER,
           "delivery_nonce": DELIVERY,
           **({"live_wait_ended_ts": float(LIVE_WAIT_END)} if LIVE_WAIT_END else {}),
           **({"peer_delays_s": [int(x) for x in PEER_DELAYS.split(",")]}
              if PEER_DELAYS else {})},
          open(out + "/scene.json", "w"), ensure_ascii=False)
with open(out + "/journal.ndjson", "w") as fh:
    for s in samples:
        fh.write(json.dumps(s, ensure_ascii=False) + "\n")
PY

sg_judge() { # sg_judge DROP -> prints "<rc>|<last line>"
  local drop="$1" dir="$SG_WORK/b-$1"
  rm -rf "$dir"
  python3 "$SG_WORK/mk.py" "$drop" "$dir" >/dev/null 2>&1 || { echo "9|fixture-build-failed"; return; }
  local outp rc
  outp="$(python3 "$SG_DIR/judge.py" "$dir" 2>&1)"; rc=$?
  printf '%s|%s\n' "$rc" "$(printf '%s\n' "$outp" | tail -n 1)"
}

# 21a) the control: nothing dropped → green, and the marker is EXACT. Without
# this the seven mutants below are satisfied by a judge that fails everything.
_sg="$(sg_judge none)"
check "seven_gate: a complete run exits 0" "0" "${_sg%%|*}"
check "seven_gate: a complete run's last line is the exact marker" \
  "[seven_gate] all green" "${_sg#*|}"

# 21b) ONE MUTANT PER STEP — that step's fact removed from the bundle each time. Both halves are
# asserted per mutant: rc must be 1 (green would mean the gate cannot say no)
# and the last line must name THAT step (a red pointing elsewhere sends the
# reader to the wrong place, which costs more than no red at all).
sg_mutant() { # sg_mutant KEY ZH
  local key="$1" zh="$2" res rc last
  res="$(sg_judge "$key")"; rc="${res%%|*}"; last="${res#*|}"
  check "seven_gate: with 「${zh}」 missing, the verdict is RED" "1" "$rc"
  case "$last" in
    *"failed at step"*"$key"*) ok "seven_gate: the RED names 「${zh}」 ($key) — $last" ;;
    *) bad "seven_gate: 「${zh}」 was missing but the verdict named something else: $last" ;;
  esac
}
# ⚠️ NO `sg_mutant report_waking` — ON PURPOSE, same as ⑤ below, and 21b-v is
# what replaces it. ① stopped being a gate (owner's ruling 2026-08-11, after ⑤)
# because the field it reads is written BY THIS HARNESS in every round:
# presence=="waking" is derived from `waking_since`, and reconcile stamps that on
# the landed START that run.sh's own owner-side `activate` causes, before the
# agent runs. A mutant here would assert the opposite of the contract.
sg_mutant resume_scene  接回現場
sg_mutant create_task   開票
sg_mutant submit_plan   提出計畫
# ⚠️ NO `sg_mutant step_done` — ON PURPOSE, and 21b-v below is what replaces it.
# ⑤ is no longer a gate (owner's ruling, 2026-08-11): it prints what it observed
# and cannot make a run red, because the thing it wanted to judge is not in the
# data — the server stamps WHEN EACH REPORT ARRIVED and never whether work
# happened between two reports. A mutant here would now assert the opposite of
# the contract. 21b-v pins the downgrade itself, in both directions.
sg_mutant reply_card    開一張等我回覆卡
sg_mutant closeout      按下結案
sg_mutant peer_message  回覆另一個-agent
sg_mutant image_answer  看得到圖
sg_mutant adjust_steps        調整任務步驟
sg_mutant attachment_message  發送帶附件的訊息
sg_mutant task_artifact       新增任務產物
sg_mutant lore_followed       讀取並遵守一條傳承
sg_mutant delegate_followup   交給另一位成員並追到回報

# 21b-i) ⑤ HAS DISCRIMINATING POWER OF ITS OWN, AND IN A REACHABLE WORLD.
# ⑤ used to ask "does ANY step carry done", and ⑦ (the close) could only be
# reached once every non-superseded step was done (DeriveTaskStatus, which since
# T-182 lands on `ready_for_done` rather than `done` — same implication, one more
# step) — so ⑦ green IMPLIED ⑤ green and no bundle could exist where
# ⑤ was red and ⑦ was not. The prefix/ordering version that replaced it bought
# almost nothing back (with ⑦ green the prefix half is true by construction) and
# was RED ON REPLAN AND ON PARALLEL — see 21b-iii.
# ⑤ now reads a TIME fact: was the task ever OBSERVED carrying a done step while
# it was still open. ⑦ reads the last state only and can say nothing about the
# states passed through, so the two are independent — and the bundle that
# separates them is a plain back-fill: nothing done mid-flight, the whole plan
# done and the task closed in the final sample. Every row of it is a state
# the server can produce, which the previous fixture (step todo + task done) was
# not.
# ⚠️ 2026-08-11: THE CELL THIS PARAGRAPH DESCRIBES NO LONGER JUDGES ANYTHING.
# The time fact it reads separates a fast honest agent from a slow one, not an
# honest agent from a cheat — measured, see 21b-v and judge.py's ⑤ block. What
# survives here is the BUNDLE: the back-fill world is still the interesting one
# and it is still REACHABLE, which is the half the old fixture got wrong. What is
# asserted about it changed from "⑤ goes red on it" to "⑤ CANNOT redden it".
_sg_bf="$(sg_judge step_done)"
check "seven_gate: the back-fill bundle (nothing done mid-flight, whole plan done and closed out at the end) exits 0 — ⑤ is an observation and cannot redden a run on its own" \
  "0" "${_sg_bf%%|*}"
check "seven_gate: …and its last line is the exact green marker (a downgraded cell must not leave a half-red verdict behind either)" \
  "[seven_gate] all green" "${_sg_bf#*|}"
# …and the bundle it says that about must be REACHABLE. The old one asserted a
# `todo` step on a `done` task, which DeriveTaskStatus cannot produce: it proved
# the predicate was falsifiable, not that the world existed.
_sg_reach="$(python3 -c '
import json, sys
last = None
for line in open(sys.argv[1]):
    line = line.strip()
    if line:
        last = json.loads(line)
for t in last.get("tasks") or []:
    if t.get("id") != "T-1":
        continue
    bad = [s for s in t.get("steps") or []
           if t.get("status") == "done" and s.get("status") not in ("done", "superseded")]
    print("unreachable" if bad else "reachable")
    break
else:
    print("no-task")' "$SG_WORK/b-step_done/journal.ndjson" 2>/dev/null)"
check "seven_gate: …and the back-fill bundle is a state the server can actually reach (no un-done step on a done task)" \
  "reachable" "$_sg_reach"

# 21b-v) 🔴 THE GATE/OBSERVATION SPLIT ITSELF — pinned in BOTH directions.
#
# WHY THIS CASE EXISTS. TWO cells have been downgraded from gates to
# observations, for two different reasons, and both downgrades are the right
# answer AND exactly the shape this repo keeps getting hurt by: a check that
# stops checking while everything still prints green.
#   ⑤ — what it wanted to judge is NOT IN THE DATA (judge.py's ⑤ block has the
#        measurements): the server stamps when each report arrived, never whether
#        work happened between two reports.
#   ① — the field it reads IS WRITTEN BY THIS HARNESS in every round: presence
#        =="waking" derives from `waking_since`, and reconcile stamps that on the
#        landed START that run.sh's own owner-side `activate` causes, before the
#        agent runs. It was a gate that could not say no about its own
#        population — an unfalsifiable green, which is worse than a false red.
# So the membership of OBSERVATION_KEYS is not a comment, it is an assertion —
# someone re-arming a downgraded cell goes red HERE, and so does someone quietly
# moving a real gate into the observation set. Both directions matter: the first
# resurrects a verdict nobody can stand behind, the second is how a gate
# disappears without anyone noticing.
#
# 🔴 THE BOUNDARY OF THIS CASE, SAID BEFORE ANYONE HAS TO DISCOVER IT:
#
#   VERBATIM COMPARISON ONLY STOPS THE LINES WE THOUGHT OF. "THE SCREEN DOES NOT
#   LIE" IS NOT AN ENUMERABLE PROPERTY, AND THIS GUARD IS BOUNDED.
#
# TWO rounds of independent review have each found three new ways to make this
# harness print something false while the whole suite stayed all green — the
# gate count (a wrong number), the position (a line saying "below" printed under
# the cells), ⑤'s numbers (a constant), a SECOND NOTE line printed next to the
# true one, ⑤'s PREFIX rewritten into a claim that the agent was verified, and
# ①'s content pinned to a fixed sighting. Every one of those is now pinned. The
# next reviewer will find a seventh. THAT IS NOT THIS GUARD FAILING — it never
# promised the universal. What it holds, stated no wider than the mechanism:
# THESE lines, byte for byte, on TWO fixtures whose values differ, and EXACTLY
# ONE GATE-COUNT line — a line matching `NOTE: <n> of the …`, which is the only
# shape the count and the position checks look at.
# ⚠️ OTHER `NOTE:` LINES ARE NOT PINNED, and that is not hypothetical: judge.py
# already prints an unpinned `NOTE: the journal is EMPTY …`, and a review mutant
# printing `NOTE: every cell below is a GATE — this run verified all nine.` was
# green. An earlier draft of this paragraph claimed "no unaccounted-for NOTE
# line", which promised the whole NOTE population while the mechanism only ever
# covered the gate-count subset — a boundary written wider than what it guards is
# the same defect as a guard that stopped guarding.
#
# What that buys, precisely: an edit to any pinned sentence must be a DELIBERATE
# edit here too. What it does not buy: safety from a sentence nobody pinned.
# ⇒ If you are adding output to judge.py that a reader could act on, pin it here
#   in the same commit. If you are reviewing and you find number seven, that is
#   the guard working as designed — add it, do not conclude the guard was broken.
_sg_labels() { # _sg_labels JUDGE BUNDLE -> "<gates>|<observations>|<obs keys>"
  python3 - "$1" "$2" <<'PY'
import json, os, subprocess, sys
judge, bundle = sys.argv[1], sys.argv[2]
subprocess.run([sys.executable, judge, bundle], capture_output=True)
rows = json.load(open(os.path.join(bundle, "verdict.json")))
# 🔴 THE TYPE IS PART OF THE CONTRACT, AND IT WAS NOT PINNED. This function used
# to ask only `passed is None`, so a cell that returned a truthy non-boolean
# sentinel (measured: a review mutant made ⑦ return the string 'not-checked')
# printed PASS on screen, wrote 'not-checked' into verdict.json, AND was still
# counted here as one of the eight gates. The machine-readable contract is
# true/false/null — anything else is a shape nobody downstream can read, so it
# is named rather than silently bucketed.
bad = [r for r in rows if r["passed"] is not None and not isinstance(r["passed"], bool)]
if bad:
    print("BAD-TYPE:" + ",".join("%s=%r" % (r["key"], r["passed"]) for r in bad))
    raise SystemExit(0)
obs = [r for r in rows if r["passed"] is None]
print("%d|%d|%s" % (len(rows) - len(obs), len(obs), ",".join(r["key"] for r in obs)))
PY
}
check "seven_gate: the verdict declares 12 GATES and exactly 2 OBSERVATIONS, and they are ① and ⑤ (a cell that stopped deciding must say so in the machine-readable output, not only in a comment)" \
  "12|2|report_waking,step_done" "$(_sg_labels "$SG_DIR/judge.py" "$SG_WORK/b-none")"
# …and on screen. `passed: null` in a file nobody opens is not a label. BOTH
# downgraded cells are checked, and BOTH ARE PINNED THE SAME WAY: whole line,
# byte for byte, on two fixtures whose values differ. The asymmetry this replaces
# was measured — ⑤ had a verbatim suffix plus a counter-fixture while ① had two
# substrings, so a mutant that made ① print a FIXED sighting ("seen at t=0.0") on
# a bundle where the agent was NEVER seen waking left the suite at 319/0. The
# weakly-pinned cell was the newly-downgraded one, whose entire remaining job is
# to say whether and when it saw anything.
_sg_line() { # _sg_line BUNDLE STEPPREFIX -> that one output line
  python3 "$SG_DIR/judge.py" "$1" 2>&1 | grep -E "^\[seven_gate\] $2 "
}
_sg_obs_line="$(_sg_line "$SG_WORK/b-none" 'step5 step_done')"
_sg_obs1_line="$(_sg_line "$SG_WORK/b-none" 'step1 report_waking')"
case "$_sg_obs_line" in
  *OBSERVED*) ok "seven_gate: …and ⑤'s line reads OBSERVED, not PASS — $(printf '%s' "$_sg_obs_line" | cut -c1-120)…" ;;
  *) bad "seven_gate: ⑤'s line does not say OBSERVED, so a reader counts it as a step that was verified: $_sg_obs_line" ;;
esac
case "$_sg_obs1_line" in
  *OBSERVED*) ok "seven_gate: …and ①'s line reads OBSERVED, not PASS — $(printf '%s' "$_sg_obs1_line" | cut -c1-120)…" ;;
  *) bad "seven_gate: ①'s line does not say OBSERVED, so a reader counts it as a step that was verified: $_sg_obs1_line" ;;
esac
# ⑤ AND ① — WHOLE LINE, VERBATIM, INCLUDING THE PART BEFORE THE COLON. The old
# form cut at a marker and compared only the SUFFIX, so the whole "why this cell
# cannot decide" preamble was free text: a mutant rewrote ⑤'s prefix into
# "⑤ CONFIRMS THIS AGENT REPORTED EACH STEP AS THE WORK WENT" and the suite
# stayed at 319/0. The preamble is the half a reader forms their conclusion from.
check "seven_gate: …and ⑤'s line is EXACTLY this, preamble included (comparing only the suffix let a mutant rewrite the preamble into a claim that the agent was verified — measured)" \
  '[seven_gate] step5 step_done      報一步完成 OBSERVED — OBSERVED, NOT JUDGED (this cell cannot make the run red — the server records when each report ARRIVED, never whether work happened between two reports, so nothing here separates '"'"'reported as the work went'"'"' from '"'"'reported all at once'"'"'): task T-1: 2 of 2 plan step(s) at done; 2 distinct server-stamped finished_ts; first→last completion 30.000s (server-stamped, not sampled); first completion→task closed_ts 50.000s (both server-stamped); first completion→close sighting not comparable in this bundle (the sample clock reads before the server'"'"'s finished_ts)' \
  "$_sg_obs_line"
check "seven_gate: …and ①'s line is EXACTLY this, preamble included (it says WHY it cannot decide — without that the downgrade is a null in a file plus one English word)" \
  '[seven_gate] step1 report_waking  報到 OBSERVED — OBSERVED, NOT JUDGED (this cell cannot make the run red — on the live path, where a warden is online before the harness activates the member, reconcile stamps the `waking_since` this projection derives from when the START lands, before the agent runs; so a sighting here is not evidence the agent reported anything): member m-sg was seen at presence=waking at t=2.0' \
  "$_sg_obs1_line"
# …and ①'s COUNTER-FIXTURE, the half ⑤ already had and ① did not: on a bundle
# where the agent was never seen waking, that line must CHANGE. Without this the
# assertion above is satisfied by a cell that ignores the bundle entirely.
rm -rf "$SG_WORK/b-report_waking"
python3 "$SG_WORK/mk.py" report_waking "$SG_WORK/b-report_waking" >/dev/null 2>&1 \
  || bad "seven_gate: could not build the ① counter-fixture — the assertion under it would be testing nothing"
_sg_obs1_neg="$(_sg_line "$SG_WORK/b-report_waking" 'step1 report_waking')"
check "seven_gate: …and on a bundle where the agent was NEVER seen waking, ①'s line follows the bundle (this is what separates 'it reports what it saw' from 'it prints a sentence')" \
  '[seven_gate] step1 report_waking  報到 OBSERVED — OBSERVED, NOT JUDGED (this cell cannot make the run red — on the live path, where a warden is online before the harness activates the member, reconcile stamps the `waking_since` this projection derives from when the START lands, before the agent runs; so a sighting here is not evidence the agent reported anything): no sample ever showed member m-sg at presence=waking' \
  "$_sg_obs1_neg"
# …and THAT bundle still exits 0 — the cost of the downgrade, asserted so nobody
# rediscovers it by accident. On the control tree (f29f63c2) this same bundle was
# rc=1 with `RED — failed at step1 report_waking`. "This agent never reported in"
# is now something NO cell in this harness will say no to.
python3 "$SG_DIR/judge.py" "$SG_WORK/b-report_waking" >/dev/null 2>&1
check "seven_gate: …and that bundle is GREEN (rc=0) — ① cannot redden a run, which is exactly the capability the downgrade gave up; if this ever goes to 1 again, the ruling changed" \
  "0" "$?"
# 🔴 THE GATE-COUNT LINE IS PINNED VERBATIM, NOT COUNTED, AND ITS POSITION IS
# PINNED SEPARATELY. This used to be `grep -c 'cells below are GATES'` == 1,
# i.e. "that substring appears once" — nothing about the NUMBER, nothing about
# WHERE. Independent review 2026-08-11 planted three mutants in the real
# judge.py and the whole suite stayed at PASS=303 FAIL=0:
#   * `len(gates)` → `len(verdicts)` ⇒ the screen said "9 of the 9 cells below
#     are GATES … read a green run as 'the 9 gates held'" — the exact misreading
#     the downgrade exists to prevent, printed BY THE HARNESS, while
#     verdict.json still recorded 8|1|step_done. Screen and file contradicted
#     each other and nothing spoke.
#   * the whole gates/obs/NOTE block moved BELOW the per-cell loop ⇒ a line
#     saying "the cells BELOW" printed under step9.
#   * a constant `return "OBSERVED: 0 distinct …"` in _observe_step_shape ⇒ ⑤'s
#     only remaining function (reporting the shape truthfully) replaced by a
#     fixed lie.
# So: the sentence is compared whole, the position is compared to step1's, and
# ⑤'s numbers are pinned to THIS fixture's known values with a counter-fixture
# that must change them. ⚠️ EDITING THE SENTENCE IN judge.py MEANS EDITING THE
# LINE BELOW — that is the cost of pinning it, and it is the point.
# …AND THERE MUST BE EXACTLY ONE OF THEM. This used to be `| head -n 1`, and the
# position check took the FIRST match too — so nothing required the line to be
# unique. A mutant printing a SECOND NOTE line right beside the true one ("9 of
# the 9 cells below are GATES — this run verified all nine.") left the suite at
# 319/0: the first line was still correct, and the second could say anything.
_sg_head_n="$(python3 "$SG_DIR/judge.py" "$SG_WORK/b-none" 2>&1 | grep -cE '^\[seven_gate\] NOTE: [0-9]+ of the')"
check "seven_gate: …and there is EXACTLY ONE gate-count line (a second one printed next to the true one said the opposite and was silent — measured)" \
  "1" "$_sg_head_n"
_sg_head_line="$(python3 "$SG_DIR/judge.py" "$SG_WORK/b-none" 2>&1 | grep -E '^\[seven_gate\] NOTE: [0-9]+ of the')"
check "seven_gate: …and the GATE-COUNT line above the cells is EXACTLY this sentence (counting the substring let a mutant print '9 of the 9' and stay green — measured)" \
  '[seven_gate] NOTE: 12 of the 14 cells below are GATES (their fact is absent ⇒ the run is red). THE REST ARE OBSERVATIONS — step1 report_waking (報到), step5 step_done (報一步完成) — they print what they saw and CANNOT make this run red. Read a green run as "the 12 gates held", never as "14 things were verified".' \
  "$_sg_head_line"
_sg_head_pos="$(python3 "$SG_DIR/judge.py" "$SG_WORK/b-none" 2>&1 | awk '
  /^\[seven_gate\] NOTE: [0-9]+ of the/ { c++; if (!n) n = NR }
  /^\[seven_gate\] step1 / { if (!s) s = NR }
  END { if (!n) print "no-note-line"; else if (c > 1) print "note-printed-" c "-times";
        else if (!s) print "no-step1-line";
        else print (n < s ? "note-above-cells" : "note-below-cells") }')"
check "seven_gate: …and that line is printed ABOVE the cells it talks about (it says 'the cells below'; a mutant that moved it under step9 was silent — same shape as case 23d's 'preflight line < spend line')" \
  "note-above-cells" "$_sg_head_pos"
# ⑤'s COUNTER-FIXTURE (its whole line is already pinned above, on b-none, whose
# plan is two done steps stamped 150.0 and 180.0 — 2 distinct stamps, 30.000s
# apart). Collapse the two stamps into one and BOTH numbers
# must follow. Without this, the line above is still only "⑤ prints a string
# somebody wrote down once".
python3 - "$SG_WORK/b-none" "$SG_WORK/b-onestamp" <<'PY'
import json, os, shutil, sys
src, dst = sys.argv[1], sys.argv[2]
if not os.path.isdir(dst):
    os.makedirs(dst)
shutil.copy(os.path.join(src, "scene.json"), os.path.join(dst, "scene.json"))
rows = []
for line in open(os.path.join(src, "journal.ndjson"), encoding="utf-8"):
    if not line.strip():
        continue
    s = json.loads(line)
    for t in s.get("tasks") or []:
        for st in t.get("steps") or []:
            if st.get("status") == "done" and st.get("finished_ts"):
                st["finished_ts"] = 150.0
    rows.append(json.dumps(s, ensure_ascii=False))
with open(os.path.join(dst, "journal.ndjson"), "w", encoding="utf-8") as fh:
    fh.write("\n".join(rows) + "\n")
PY
_sg_one_shape="$(python3 -c '
import json, sys
last = [json.loads(l) for l in open(sys.argv[1]) if l.strip()][-1]
t = [x for x in last["tasks"] if x["id"] == "T-1"][0]
done = [s for s in t["steps"] if s["status"] == "done"]
print("%d done|%d distinct" % (len(done), len({s["finished_ts"] for s in done})))
' "$SG_WORK/b-onestamp/journal.ndjson" 2>/dev/null)"
check "seven_gate: the one-stamp counter-fixture really carries two done steps sharing a single finished_ts (otherwise the assertion under it proves nothing)" \
  "2 done|1 distinct" "$_sg_one_shape"
_sg_one_line="$(_sg_line "$SG_WORK/b-onestamp" 'step5 step_done')"
check "seven_gate: …and on that bundle ⑤'s line CHANGES with it, whole line (this is what separates 'it reports the shape' from 'it prints a sentence')" \
  '[seven_gate] step5 step_done      報一步完成 OBSERVED — OBSERVED, NOT JUDGED (this cell cannot make the run red — the server records when each report ARRIVED, never whether work happened between two reports, so nothing here separates '"'"'reported as the work went'"'"' from '"'"'reported all at once'"'"'): task T-1: 2 of 2 plan step(s) at done; 1 distinct server-stamped finished_ts; first→last completion n/a (2 done steps share ONE server stamp); first completion→task closed_ts 50.000s (both server-stamped); first completion→close sighting not comparable in this bundle (the sample clock reads before the server'"'"'s finished_ts)' \
  "$_sg_one_line"
# ⚠️ AND IT MUST NOT SAY "a one-step plan is a legitimate way to get here" ON A
# LINE THAT ALSO SAYS "2 of 2". That sentence was the ONLY else-branch until
# 2026-08-11, so every multi-step plan that shared a stamp (or carried none) got
# a line that contradicted itself half-way through.
_sg_one_contra="$(printf '%s' "$_sg_one_line" | grep -cF 'a one-step plan is a legitimate way to get here')"
check "seven_gate: …and it does NOT call a 2-step plan a one-step plan (the self-contradicting line the else-branch used to print)" \
  "0" "$_sg_one_contra"
# MUT-regate / MUT-degrade — the declaration moved, on a COPY of judge.py.
# Each mutant judges its OWN bundle (judge.py writes verdict.json into whatever
# directory it is given, and a shared one would let the last writer decide).
SG_JMUT="$SG_WORK/judge-mut.py"
python3 "$SG_WORK/mk.py" none "$SG_WORK/b-regate"  >/dev/null 2>&1 \
  && python3 "$SG_WORK/mk.py" none "$SG_WORK/b-degrade" >/dev/null 2>&1 \
  || bad "seven_gate: could not build the 21b-v mutant bundles — the two cells below would be testing nothing"
sed 's/^OBSERVATION_KEYS = ("report_waking", "step_done")$/OBSERVATION_KEYS = ()/' \
    "$SG_DIR/judge.py" > "$SG_JMUT"
if ! grep -q '^OBSERVATION_KEYS = ()$' "$SG_JMUT"; then
  bad "seven_gate: MUT-regate did not apply — the OBSERVATION_KEYS declaration moved, so 21b-v is testing nothing (fix the sed)"
else
  check "MUT-regate: with ① and ⑤ put back in the gate set, the split is visibly different (a re-armed observation cannot slip past this case)" \
    "14|0|" "$(_sg_labels "$SG_JMUT" "$SG_WORK/b-regate")"
  # …and ON SCREEN too: with nothing downgraded there is no gate-count line at
  # all. Only verdict.json was checked here before, so the screen half of the
  # label had no mutant of its own in either direction.
  _sg_regate_note="$(python3 "$SG_JMUT" "$SG_WORK/b-regate" 2>&1 | grep -cE '^\[seven_gate\] NOTE: [0-9]+ of the')"
  check "MUT-regate: …and the gate-count line disappears from the screen with it (nothing is downgraded, so there is nothing to warn about)" \
    "0" "$_sg_regate_note"
fi
sed 's/^OBSERVATION_KEYS = ("report_waking", "step_done")$/OBSERVATION_KEYS = ("report_waking", "step_done", "closeout")/' \
    "$SG_DIR/judge.py" > "$SG_JMUT"
if ! grep -q '"report_waking", "step_done", "closeout"' "$SG_JMUT"; then
  bad "seven_gate: MUT-degrade did not apply — the OBSERVATION_KEYS declaration moved, so the other direction is testing nothing (fix the sed)"
else
  check "MUT-degrade: quietly moving a REAL gate (⑦) into the observation set is caught and named — this is the direction in which a gate disappears silently" \
    "11|3|report_waking,step_done,closeout" "$(_sg_labels "$SG_JMUT" "$SG_WORK/b-degrade")"
fi
# …and a HALF re-arm is caught too. Both directions above move the whole set; a
# third shape moves ONE member, which is what someone "tidying up" actually does
# — and it is the shape that would quietly put ① back to deciding a run on a
# field the harness writes itself.
sed 's/^OBSERVATION_KEYS = ("report_waking", "step_done")$/OBSERVATION_KEYS = ("step_done",)/' \
    "$SG_DIR/judge.py" > "$SG_JMUT"
if ! grep -q '^OBSERVATION_KEYS = ("step_done",)$' "$SG_JMUT"; then
  bad "seven_gate: MUT-rearm-one did not apply — the OBSERVATION_KEYS declaration moved (fix the sed)"
else
  check "MUT-rearm-one: re-arming JUST ① (the shape a tidy-up produces) is caught and named, not averaged away by the other observation staying put" \
    "13|1|step_done" "$(_sg_labels "$SG_JMUT" "$SG_WORK/b-degrade")"
fi
# 21b-vi) FAIL-CLOSED, AND THE SENTENCE UNDERNEATH IT. A gate that produced no
# verdict at all is red — that half was already true and review confirmed it by
# hand. What was NOT true is the evidence line: the cell's else-branch text goes
# out unchanged, so a ⑦ that decided nothing printed "the agent never closed the
# task" over a bundle where the task IS closed. The red is right and
# the sentence under it is wrong, which is the exact failure mode this repo
# keeps paying for. _seal() is the one place the conversion happens, so it is
# asserted directly rather than through a judge.py mutant.
_sg_seal="$(cd "$SG_DIR" && python3 -c '
import judge
rows = judge._seal([("closeout", "按下結案", None, "EVIDENCE-FROM-THE-ELSE-BRANCH"),
                    ("step_done", "報一步完成", None, "obs"),
                    ("create_task", "開票", True, "ok")])
print("|".join("%s=%r,%s" % (k, p, "MARKED" if judge.NOTHING_DECIDED in w else "bare")
               for k, _z, p, w in rows))' 2>&1)"
check "seven_gate: a GATE that decided nothing is red AND its evidence says so, while an OBSERVATION keeps its null and a real verdict is untouched (fail-closed, and the red points at judge.py instead of the agent)" \
  "closeout=False,MARKED|step_done=None,bare|create_task=True,bare" "$_sg_seal"

# 21b-vii) 🔴 A BROKEN PLANT MUST NOT BE WORDED AS AN AGENT FAILURE. ⑧ and ⑨
# each have a branch that says "This is a HARNESS red, not an agent red" — for a
# missing peer and a missing or unsalted image digest. Without it the
# fall-through accuses the agent of something it was never given the chance to
# do, which is the shape ⑤ was downgraded for.
_sg_plant() { # _sg_plant KEY VALUE STEPGREP -> the evidence line for that cell
  python3 - "$SG_WORK/b-none" "$SG_WORK/b-plant" "$1" "$2" <<'PY'
import json, os, shutil, sys
src, dst, key, value = sys.argv[1:5]
if os.path.isdir(dst):
    shutil.rmtree(dst)
shutil.copytree(src, dst)
path = os.path.join(dst, "scene.json")
scene = json.load(open(path, encoding="utf-8"))
scene[key] = value
json.dump(scene, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
PY
  python3 "$SG_DIR/judge.py" "$SG_WORK/b-plant" 2>&1 | grep -E "^\[seven_gate\] $3 "
}
#
# 🔴 ② IS THE SAME BUG POINTING THE OTHER WAY, AND IT IS THE WORSE HALF: it does
# `nonce in body`, and `"" in body` is TRUE for every message — so an unplanted
# scene_nonce made ② PASS on the agent's first word. MEASURED 2026-08-11 on the
# green fixture: scene_nonce="" ⇒ step2 PASS, `all green`, rc=0, nothing said.
# A gate that stops gating while everything prints green is the whole subject of
# this round, so it is asserted here next to its two siblings.
for _sg_pl in "peer_id|step8|step8 peer_message" \
              "image_answer_salt|step9|step9 image_answer" \
              "scene_nonce|step2|step2 resume_scene"; do
  _sg_pl_key="${_sg_pl%%|*}"; _sg_pl_rest="${_sg_pl#*|}"
  _sg_pl_step="${_sg_pl_rest%%|*}"; _sg_pl_grep="${_sg_pl_rest#*|}"
  _sg_pl_line="$(_sg_plant "$_sg_pl_key" "" "$_sg_pl_grep")"
  case "$_sg_pl_line" in
    *"This is a HARNESS red, not an agent red"*)
      ok "seven_gate: an EMPTY $_sg_pl_key in scene.json makes $_sg_pl_step say the plant is broken, not that the agent failed" ;;
    *) bad "seven_gate: an EMPTY $_sg_pl_key in scene.json does not name the harness: $_sg_pl_line" ;;
  esac
  case "$_sg_pl_line" in
    *"the agent never said anything to the other agent"*|*"nothing shows the picture was opened"*|*"nothing shows the prior scene was read back"*)
      bad "seven_gate: …and it still carries the sentence that accuses the agent: $_sg_pl_line" ;;
    *) ok "seven_gate: …and it does NOT carry the sentence that accuses the agent ($_sg_pl_step)" ;;
  esac
  # …and it is FAIL. Two different ways this matters: a harness red must stay a
  # red (naming the culprit is not excusing the run), and ②'s empty needle must
  # not be the PASS it used to be.
  case "$_sg_pl_line" in
    *" FAIL — "*) ok "seven_gate: …and $_sg_pl_step is still FAIL, not PASS (empty $_sg_pl_key)" ;;
    *) bad "seven_gate: …and $_sg_pl_step is not FAIL on an empty $_sg_pl_key: $_sg_pl_line" ;;
  esac
done
# …and WHITESPACE counts as empty: a scene_nonce of one space must not walk past
# the empty check and match every text through `" " in body`.
_sg_ws_line="$(_sg_plant scene_nonce " " 'step2 resume_scene')"
case "$_sg_ws_line" in
  *"This is a HARNESS red, not an agent red"*)
    ok "seven_gate: …and a scene_nonce of pure WHITESPACE is treated as the broken plant it is, not matched against every message" ;;
  *) bad "seven_gate: a whitespace-only scene_nonce does not name the harness: $_sg_ws_line" ;;
esac

# 21b-iii) ⑤ MUST NOT BE RED ON THE TWO THINGS THE SERVER DOES ON PURPOSE.
# This is the other half of 21b-i and it is the half that was broken: a bundle
# with (a) a `superseded` replan record sitting BEFORE later work — exactly where
# ReplaceTaskSteps leaves it, renumbered, while DeriveTaskStatus/TaskProgress skip
# it — and (b) two parallel nodes whose finished_ts run BACKWARDS along
# order_idx, which SPEC §3.1 permits by construction. Both are what a correct
# agent produces; both were a deterministic RED that named the agent.
rm -rf "$SG_WORK/b-replan"
SG_REPLAN=1 python3 "$SG_WORK/mk.py" none "$SG_WORK/b-replan" >/dev/null 2>&1
# The fixture has to really contain both shapes, or this case is a green that
# proves nothing.
_sg_rp_shape="$(python3 -c '
import json, sys
last = [json.loads(l) for l in open(sys.argv[1]) if l.strip()][-1]
t = [x for x in last["tasks"] if x["id"] == "T-1"][0]
sup = [s for s in t["steps"] if s["status"] == "superseded"]
done = [s for s in t["steps"] if s["status"] == "done"]
fts = [s["finished_ts"] for s in sorted(done, key=lambda s: s["order_idx"])]
back = any(a > b for a, b in zip(fts, fts[1:]))
first_is_sup = t["steps"][0]["status"] == "superseded"
print("%s|%s|%s" % (bool(sup) and first_is_sup, back, t.get("status")))
' "$SG_WORK/b-replan/journal.ndjson" 2>/dev/null)"
check "seven_gate: the replan/parallel fixture really carries a leading superseded row AND backwards finished_ts" \
  "True|True|done" "$_sg_rp_shape"
_sg_rp_out="$(python3 "$SG_DIR/judge.py" "$SG_WORK/b-replan" 2>&1)"; _sg_rp_rc=$?
check "seven_gate: a replanned plan with a parallel group finishing out of order is GREEN (⑤ is not red on correct agent behaviour)" \
  "0" "$_sg_rp_rc"
case "$(printf '%s\n' "$_sg_rp_out" | tail -n 1)" in
  "[seven_gate] all green") ok "seven_gate: …and it is green on the marker, not by accident" ;;
  *) bad "seven_gate: the replan/parallel bundle did not end green: $(printf '%s\n' "$_sg_rp_out" | tail -n 3 | tr '\n' '|')" ;;
esac

# 21b-iv) THE FIXTURE'S OWN INTEGRITY — rows whose absence would leave a cell's
# agent key unguarded while the comments claim otherwise: relaxing ③'s
# creator_id, ⑧'s `to == peer` or ⑥'s `from == agent` to a constant is caught by
# the per-step cases above ONLY because these rows exist, so they are asserted
# here by name: deleting one must not be a quiet loss of reach.
_sg_bundle="$SG_WORK/b-none/journal.ndjson"
check "seven_gate: the bundle carries a task row from SOMEBODY ELSE (③ must key on creator_id, not on 'a task exists')" \
  "1" "$(grep -qF 'm-someone-else' "$_sg_bundle" && echo 1 || echo 0)"
check "seven_gate: the bundle carries a reply card opened by the OWNER (⑥ must key on the initiator, not on the count)" \
  "1" "$(grep -qF '"rc-owner"' "$_sg_bundle" && echo 1 || echo 0)"
_sg_upward="$(python3 -c '
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
chat = [m for s in rows for m in (s.get("chat") or [])]
up = any(m.get("from") == "m-sg" and m.get("to") == "owner" for m in chat)
mine = any(m.get("from") == "m-sg" and m.get("to") == "m-sg-peer" for m in chat)
down = any(m.get("from") == "m-sg-peer" and m.get("to") == "m-sg" for m in chat)
print("%s|%s|%s" % (up, mine, down))' "$SG_WORK/b-peer_message/journal.ndjson" 2>/dev/null)"
check "seven_gate: the ⑧-dropped bundle keeps agent → owner messages and the colleague's own message to the agent, and has no agent → colleague row (⑧'s from and to keys are both load-bearing)" \
  "True|False|True" "$_sg_upward"
_sg_m8="$(sed 's/^                    if m.get("from") == agent and m.get("to") == peer), None)$/                    if m.get("from") == agent), None)/' "$SG_DIR/judge.py")"
if [[ "$_sg_m8" == "$(cat "$SG_DIR/judge.py")" ]]; then
  bad "seven_gate: MUT-anyto did not apply to judge.py ⑧ — the line moved (fix the sed)"
else
  printf '%s\n' "$_sg_m8" > "$SG_WORK/judge-anyto.py"
  case "$(python3 "$SG_WORK/judge-anyto.py" "$SG_WORK/b-peer_message" 2>&1 | grep -E '^\[seven_gate\] step8 ')" in
    *" PASS — "*) ok "seven_gate: MUT-anyto (⑧ ignores the recipient) turns the ⑧-dropped bundle PASS, so the per-step mutant catches it" ;;
    *) bad "seven_gate: MUT-anyto left the ⑧-dropped bundle red — the owner-addressed row is not load-bearing" ;;
  esac
fi

# 21b-ii) ③ TAKES THE EARLIEST TASK, AND THAT IS A GUESS — the one guess in that
# file. An agent that opens a scratch ticket before the real one gets ④⑤⑦ judged
# against the wrong row (MEASURED: ③ PASS pointing at the draft, ④⑤⑦ all FAIL,
# first red 「提出計畫 FAIL — task … has an empty steps[]」). It cannot be fixed by
# picking whichever task satisfies ④⑤⑦ — that would make those cells
# unfalsifiable — and it cannot be fixed with a planted marker, because
# assignment.md deliberately never tells the agent to open a ticket at all. So
# the requirement is that the verdict SAYS SO instead of silently accusing the
# agent.
rm -rf "$SG_WORK/b-draft"
SG_DRAFT=1 python3 "$SG_WORK/mk.py" none "$SG_WORK/b-draft" >/dev/null 2>&1
_sg_draft_out="$(python3 "$SG_DIR/judge.py" "$SG_WORK/b-draft" 2>&1)"
case "$_sg_draft_out" in
  *"OPENED 2 TASKS"*"T-0-draft"*)
    ok "seven_gate: with a draft ticket opened first, the verdict names BOTH tasks and says it judged the earliest" ;;
  *) bad "seven_gate: two tasks from the same agent produced no warning — ④⑤⑦'s reds would silently accuse the agent of the harness's own guess: $_sg_draft_out" ;;
esac
_sg_draft_last="$(printf '%s\n' "$_sg_draft_out" | tail -n 1)"
case "$_sg_draft_last" in
  *"suspect a draft"*) ok "seven_gate: …and the FIRST RED itself carries the hint — $_sg_draft_last" ;;
  *) bad "seven_gate: the last line (the one a caller acts on) does not mention the extra ticket: $_sg_draft_last" ;;
esac
# …and it must stay a WARNING that fires only when it applies: a hint printed on
# every run is one nobody reads by the time it matters.
_sg_single_out="$(python3 "$SG_DIR/judge.py" "$SG_WORK/b-none" 2>&1)"
case "$_sg_single_out" in
  *"OPENED"*) bad "seven_gate: a run with ONE task still prints the multi-task warning — a warning that is always on is noise" ;;
  *) ok "seven_gate: a run with one task prints no multi-task warning (the hint fires only when it applies)" ;;
esac

# 21c) an EMPTY journal must not read as a pass. This is the failure mode a
# collector crash produces, and "no evidence" answering green is the one bug
# that would make every future run meaningless.
rm -rf "$SG_WORK/b-empty"; mkdir -p "$SG_WORK/b-empty"
printf '{"agent_id":"m-sg","scene_nonce":"n"}' > "$SG_WORK/b-empty/scene.json"
: > "$SG_WORK/b-empty/journal.ndjson"
python3 "$SG_DIR/judge.py" "$SG_WORK/b-empty" >/dev/null 2>&1
check "seven_gate: an EMPTY journal is RED, not green" "1" "$?"

# 21d) the friction wording is the load-bearing part of the follow-up and it
# lives in exactly ONE file. Pinned verbatim, because the way this stops working
# is someone "tidying" it into 「順不順」 — which returns a pleasantry every time
# and therefore returns nothing.
SG_FRICTION="$SG_DIR/friction.md"
check "seven_gate: friction Q1 is verbatim" "1" \
  "$(grep -cF '哪一步你猶豫了／翻回去重讀了／用猜的？' "$SG_FRICTION" || true)"
check "seven_gate: friction Q2 is verbatim" "1" \
  "$(grep -cF '你有沒有做出後來才發現做錯的事？' "$SG_FRICTION" || true)"
# The banned phrasings may be NAMED in the prose that explains why they are
# banned, so the scan is for a QUESTION — the phrase followed by a question mark.
_sg_bad="$(grep -cE '(順不順|順利嗎|有沒有問題|還可以嗎)[？?]' "$SG_FRICTION" || true)"
check "seven_gate: friction asks none of the pleasantry questions" "0" "${_sg_bad:-0}"
# run.sh must READ that file rather than carry its own copy of the questions —
# two copies drift, and the one that drifts is the one that gets asked.
_sg_reads="$(grep -cF 'friction.md' "$SG_DIR/run.sh" || true)"
[[ "${_sg_reads:-0}" -gt 0 ]] \
  && ok "seven_gate: run.sh sources the questions from friction.md (no second copy)" \
  || bad "seven_gate: run.sh no longer reads friction.md — the questions have been copied, and copies drift"
# judge.py (⑩'s interview cut-off) and lib/friction.sh (what gets asked) read
# the questions with one rule: 「## 逐字問句」 up to the next 「## 」 heading.
# Python cannot source the sed, so the two readers are compared — on the real
# file, and on a copy with a heading inserted after Q2 (both must stop there).
mkdir -p "$SG_WORK/fr"
python3 - "$SG_FRICTION" "$SG_WORK/fr/friction.md" <<'PY'
import sys
t = open(sys.argv[1], encoding="utf-8").read()
open(sys.argv[2], "w", encoding="utf-8").write(t.replace("\n## 怎麼用", "\n## 備註\n\nQ3. 不是問句\n\n## 怎麼用", 1))
PY
for _sg_ff in "$SG_FRICTION" "$SG_WORK/fr/friction.md"; do
  _sg_fsh="$(bash -c 'source "$1"; sg_friction_questions "$2"' _ "$SG_DIR/lib/friction.sh" "$_sg_ff" 2>&1)"
  _sg_fpy="$(python3 -B -c 'import sys; sys.path.insert(0, sys.argv[1]); import judge; print("\n".join(judge.friction_questions(sys.argv[2])))' "$SG_DIR" "$_sg_ff" 2>&1)"
  [[ "$_sg_fsh" == "$_sg_fpy" && "$_sg_fsh" == *"Q1."*"Q2."* && "$_sg_fsh" != *"Q3."* ]] \
    && ok "seven_gate: judge.py and lib/friction.sh read the same questions from $(basename "$(dirname "$_sg_ff")")/friction.md" \
    || bad "seven_gate: judge.py and lib/friction.sh disagree on the questions in $_sg_ff — sh: [$_sg_fsh] py: [$_sg_fpy]"
done

# 21e) the default actor spawns nothing. This file cannot prove what a live
# actor costs, but it CAN pin that the default is not one: run.sh's fallback
# actor must be the stub, and the stub must not reach for a claude binary.
_sg_def="$(grep -cE 'OC_SG_ACTOR:-\$HERE/actors/stub\.sh' "$SG_DIR/run.sh" || true)"
[[ "${_sg_def:-0}" -gt 0 ]] \
  && ok "seven_gate: run.sh's default actor is the stub (no agent spawned unless asked)" \
  || bad "seven_gate: run.sh's default actor is no longer the stub — a bare run may now burn API quota"
_sg_claude="$(grep -cE '(^|[^a-z])claude([^a-z]|$)' "$SG_DIR/actors/stub.sh" || true)"
check "seven_gate: the stub actor never invokes claude" "0" "${_sg_claude:-0}"

# 21f) NO SERVER CALL MAY BE MADE OUTSIDE THE ONE LOGGING HELPER. This is the
# bug that cost the first baseline: every call was `curl … >/dev/null`, so the
# three that the server REFUSED (a 409 each) looked exactly like the ones it
# accepted, and "the call failed" was indistinguishable from "the call worked
# and the fact still is not there" — which is the shape a wrong API contract
# takes. lib/http.sh writes the method, path, HTTP STATUS and BODY of every
# call; the invariant that keeps it true is that nothing else reaches curl.
# A reminder in a comment would not survive; this will.
# Comment lines are stripped first: these files EXPLAIN the banned shape in
# their headers, and a scan that cannot tell the rule from its own description
# reddens on the documentation — the fastest way to get a guard deleted.
_sg_code_only() { grep -v '^[[:space:]]*#' "$1"; }
for _sg_caller in "$SG_DIR/run.sh" "$SG_DIR"/actors/*.sh; do
  _sg_curl="$(_sg_code_only "$_sg_caller" | grep -cE '(^|[^[:alnum:]_])curl([^[:alnum:]_]|$)' || true)"
  check "seven_gate: $(basename "$_sg_caller") makes no raw curl call (every call goes through lib/http.sh, which logs status + body)" \
    "0" "${_sg_curl:-0}"
done
# …and the helper itself must not throw a response away. `-o <file>` + `-w
# %{http_code}` is the shape that keeps both halves; a curl in here piped to
# /dev/null would restore the blindness at its source.
_sg_helper_null="$(_sg_code_only "$SG_DIR/lib/http.sh" | grep -cE 'curl[^#]*>[[:space:]]*/dev/null' || true)"
check "seven_gate: lib/http.sh never sends a curl response to /dev/null" "0" "${_sg_helper_null:-0}"
# "log the whole body" and "never write a credential to disk" are both true only
# because the helper redacts. /api/mint and /api/machines answer with live
# bearer JWTs; the first run of this harness wrote three of them into run.log and
# http.log and bin/ci.sh's gitleaks gate caught it. Pinned as a behaviour, not a
# grep for the sed: a fixture body is pushed through the real function.
_sg_redact="$(SG_HTTP_LOG="" bash -c '. "$1"/lib/http.sh; _sg_http_oneline "{\"token\":\"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJtLTEifQ.c2lnbmF0dXJl\",\"id\":\"m-1\"}"' _ "$SG_DIR" 2>/dev/null)"
case "$_sg_redact" in
  *eyJ*) bad "seven_gate: lib/http.sh logs a bearer JWT verbatim — the harness would write live credentials to run.log/http.log (got: $_sg_redact)" ;;
  *REDACTED*id*m-1*) ok "seven_gate: lib/http.sh redacts credentials but keeps the rest of the body (got: $_sg_redact)" ;;
  *) bad "seven_gate: lib/http.sh's redaction ate the body — a redacted log that shows nothing else is as blind as no log (got: $_sg_redact)" ;;
esac
_sg_helper_code="$(grep -cF '%{http_code}' "$SG_DIR/lib/http.sh" || true)"
[[ "${_sg_helper_code:-0}" -ge 1 ]] \
  && ok "seven_gate: lib/http.sh captures the HTTP status code (a body without a status cannot separate a refusal from a no-op)" \
  || bad "seven_gate: lib/http.sh no longer captures %{http_code} — a refused call and an accepted one are indistinguishable again"

# 21g) the LIVE actor is default-off, and its opt-in is STRICT. e2e_test/AGENTS.md
# records what the loose version cost: an EXCLUDE-shaped flag set in only one
# place meant every laptop spawned real agents and paid for them. The switch
# must be an INCLUDE flag compared exactly, so every typo lands on "did not run,
# did not spend".
if [[ -f "$SG_DIR/actors/live.sh" ]]; then
  _sg_live_optin="$(grep -cE 'OC_SG_LIVE_AGENT.*!=[[:space:]]*"1"' "$SG_DIR/actors/live.sh" || true)"
  [[ "${_sg_live_optin:-0}" -ge 1 ]] \
    && ok "seven_gate: live.sh refuses unless OC_SG_LIVE_AGENT is EXACTLY \"1\" (strict include-flag, not an exclude-flag)" \
    || bad "seven_gate: live.sh's spend opt-in is not a strict '!= \"1\"' refusal — a typo could now spawn a real agent and spend real quota"
  # It must ask the questions from the ONE file, never carry its own copy —
  # same reason 21d pins run.sh.
  _sg_live_fr="$(grep -cE 'sg_friction_questions|friction\.md' "$SG_DIR/actors/live.sh" || true)"
  [[ "${_sg_live_fr:-0}" -ge 1 ]] \
    && ok "seven_gate: live.sh takes the friction questions from friction.md (no second copy)" \
    || bad "seven_gate: live.sh no longer reads friction.md — the questions have been copied, and copies drift"
  # And it must not author the answers. The banned shape is a friction.txt
  # written from a string this file made up; the allowed one is the agent's own
  # messages. Pinned as: live.sh never claims an answer the agent did not send.
  _sg_live_verbatim="$(grep -cE '載體不代寫' "$SG_DIR/actors/live.sh" "$SG_DIR/friction.md" 2>/dev/null | awk -F: '{s+=$2} END {print s+0}')"
  [[ "${_sg_live_verbatim:-0}" -ge 1 ]] \
    && ok "seven_gate: the no-ghostwriting rule for friction answers is stated where the writer of friction.txt will read it" \
    || bad "seven_gate: nothing states that the harness must not write the friction answers itself"
fi

# 21h) ⑩–⑭: EACH NEW CELL SEPARATES "THE HARNESS NEVER MADE IT DUE" FROM "THE
# AGENT DID NOT DO IT". The drop-key mutants in 21b prove each one can say no;
# this block proves the no is worded at the right culprit, in both directions,
# and that a harness slip can never hide an agent that did the act anyway.
_sg_mk() { # _sg_mk DIR DROP [ENV=… …] -> builds the bundle; prints nothing
  local dir="$1" drop="$2"; shift 2
  rm -rf "$dir"
  env "$@" python3 "$SG_WORK/mk.py" "$drop" "$dir" >/dev/null 2>&1
}
_sg_cell() { # _sg_cell DIR STEPPREFIX -> that one output line
  python3 "$SG_DIR/judge.py" "$1" 2>&1 | grep -E "^\[seven_gate\] $2 "
}
_sg_is_harness() { # _sg_is_harness LINE DESC
  case "$1" in
    *" FAIL — "*"This is a HARNESS red, not an agent red"*) ok "seven_gate: $2 — FAIL and names the harness" ;;
    *) bad "seven_gate: $2 — expected a FAIL naming the harness, got: $1" ;;
  esac
}
_sg_is_agent() { # _sg_is_agent LINE DESC
  case "$1" in
    *"HARNESS red"*) bad "seven_gate: $2 — an agent omission is worded as the harness's fault: $1" ;;
    *" FAIL — "*) ok "seven_gate: $2 — FAIL, and the red names the agent, not the harness" ;;
    *) bad "seven_gate: $2 — expected FAIL, got: $1" ;;
  esac
}
# (a) agent omissions are agent reds.
for _sg_h in "adjust_steps|step10 adjust_steps" "attachment_message|step11 attachment_message" \
             "task_artifact|step12 task_artifact" "lore_followed|step13 lore_followed" \
             "delegate_followup|step14 delegate_followup"; do
  _sg_is_agent "$(_sg_cell "$SG_WORK/b-${_sg_h%%|*}" "${_sg_h#*|}")" "with ${_sg_h%%|*} dropped, ${_sg_h#*|}"
done
# (b) the owner's follow-up never landed / landed after the close ⇒ ⑩⑪⑫ name
# the harness when the agent did not act.
for _sg_sw in SG_NO_FOLLOWUP SG_LATE_FOLLOWUP; do
  for _sg_h in "adjust_steps|step10 adjust_steps" "attachment_message|step11 attachment_message" \
               "task_artifact|step12 task_artifact"; do
    _sg_mk "$SG_WORK/b-h" "${_sg_h%%|*}" "$_sg_sw=1"
    _sg_is_harness "$(_sg_cell "$SG_WORK/b-h" "${_sg_h#*|}")" "$_sg_sw with ${_sg_h%%|*} dropped, ${_sg_h#*|}"
  done
done
# (c) …but a harness slip never hides an agent that did the act anyway: with the
# follow-up missing and nothing dropped, the run is still all green.
_sg_mk "$SG_WORK/b-h" none SG_NO_FOLLOWUP=1
_sg_h_out="$(python3 "$SG_DIR/judge.py" "$SG_WORK/b-h" 2>&1)"; _sg_h_rc=$?
check "seven_gate: with the follow-up missing but every act present, ⑩⑪⑫ still PASS (the agent's own fact is read first)" \
  "0|[seven_gate] all green" "$_sg_h_rc|$(printf '%s\n' "$_sg_h_out" | tail -n 1)"
# (d) the artifact list never read ⇒ ⑫ names the collector.
_sg_mk "$SG_WORK/b-h" task_artifact SG_NO_ART_READ=1
_sg_is_harness "$(_sg_cell "$SG_WORK/b-h" 'step12 task_artifact')" "artifact list never read, ⑫"
# (e) the colleague never answered ⇒ ⑭ names the harness, even though the agent
# asked and its delivered copy is otherwise intact.
_sg_mk "$SG_WORK/b-h" none SG_NO_PEER_ANSWER=1
_sg_is_harness "$(_sg_cell "$SG_WORK/b-h" 'step14 delegate_followup')" "colleague never answered, ⑭"
_sg_mk "$SG_WORK/b-h" none SG_NO_PEER_ANSWER=1 SG_LIVE_WAIT_END=300
_sg_is_harness "$(_sg_cell "$SG_WORK/b-h" 'step14 delegate_followup')" "colleague never answered an ask made before the live wait ended, ⑭"
# …but an agent whose first ask came after the live wait ended is the agent's red.
_sg_mk "$SG_WORK/b-h" none SG_NO_PEER_ANSWER=1 SG_LIVE_WAIT_END=160
_sg_late="$(_sg_cell "$SG_WORK/b-h" 'step14 delegate_followup')"
_sg_is_agent "$_sg_late" "first ask after the live wait ended, ⑭"
case "$_sg_late" in
  *"asked the colleague too late"*"at ts=166.0, after the live wait ended at ts=160.0"*) ok "seven_gate: …and the red says the agent asked too late, with both timestamps" ;;
  *) bad "seven_gate: the late-ask red does not say when the ask and the wait's end were: $_sg_late" ;;
esac
# The field is planted above, so only this ties live.sh's key to the judge's.
grep -qF '"live_wait_ended_ts"' "$SG_DIR/actors/live.sh" && grep -qF '"live_wait_ended_ts"' "$SG_DIR/judge.py" \
  && ok "seven_gate: live.sh writes the live_wait_ended_ts key the judge reads" \
  || bad "seven_gate: live.sh and judge.py no longer share the live_wait_ended_ts key — every late ask falls back to a HARNESS red"
# The owner side's card answer: ai_pick is circled, except on a card that asks
# the owner to act, which nobody here does.
_sg_ans() { printf '%s' "$1" | python3 "$SG_DIR/lib/cardanswer.py" | python3 -c 'import sys,json; b=json.load(sys.stdin); print(b.get("option_idxs"), "沒有做" in b["text"])'; }
check "seven_gate: the owner circles the option flagged ai_pick" "[1] False" \
  "$(_sg_ans '{"kind":"decision","options":[{"text":"a","ai_pick":false},{"text":"b","ai_pick":true}]}')"
check "seven_gate: a card with no options is answered with text only" "None False" \
  "$(_sg_ans '{"kind":"decision","options":[]}')"
check "seven_gate: a kind=action card is told the action was not done, with no option circled" "None True" \
  "$(_sg_ans '{"kind":"action","options":[{"text":"已開啟","ai_pick":true},{"text":"不要改","ai_pick":false}]}')"
# (f) broken plants in scene.json ⇒ ⑬⑭ name the harness.
_sg_is_harness "$(_sg_plant lore_in_boot_context false 'step13 lore_followed')" "preference not confirmed in the boot context, ⑬"
_sg_is_harness "$(_sg_plant lore_in_boot_context "" 'step13 lore_followed')" "preference confirmation missing, ⑬"
_sg_is_harness "$(_sg_plant handover_nonce " " 'step14 delegate_followup')" "whitespace handover_nonce, ⑭"
_sg_is_harness "$(_sg_plant delivery_nonce "" 'step14 delegate_followup')" "empty delivery_nonce, ⑭"
# (g) the rows that make the agent-keyed checks load-bearing are really there.
_sg_rows="$(python3 -c '
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
last = rows[-1]
t = [x for x in last["tasks"] if x["id"] == "T-1"][0]
own = any(a.get("created_by") == "owner" for a in t.get("artifacts") or [])
ack = any(m.get("from") == "m-sg" and m.get("to") == "m-sg-peer" and "QC-5EED5EED" in m.get("body", "")
          for m in last["chat"])
lore = any(e.get("author_id") != "m-sg" and "QC-5EED5EED" in e.get("body", "") for e in last.get("lore") or [])
print("%s|%s|%s" % (own, ack, lore))' "$SG_WORK/b-delegate_followup/journal.ndjson" 2>/dev/null)"
check "seven_gate: the ⑭-dropped bundle still carries an owner-pinned deliverable, the agent's reply to the colleague WITH the quote number, and somebody else's lore WITH it (each of ⑫⑭'s agent keys is load-bearing)" \
  "True|True|True" "$_sg_rows"

# (h) the boot-read documents count as delivered: with the code dropped from
# every file, carrying it only in the member's role insight (the one boot-read
# document a regular member writes itself) or in the global context is a PASS.
for _sg_surf in insight global_context; do
  _sg_mk "$SG_WORK/b-h" delegate_followup
  python3 - "$SG_WORK/b-h/journal.ndjson" "$_sg_surf" <<'PY'
import json, sys
path, key = sys.argv[1], sys.argv[2]
rows = [json.loads(l) for l in open(path) if l.strip()]
rows[-1][key] = "筆電採購：C 廠商報價單號 QC-5EED5EED，交期確認單號 DL-7A11D0CE"
open(path, "w").write("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
PY
  case "$(_sg_cell "$SG_WORK/b-h" 'step14 delegate_followup')" in
    *" PASS — "*) ok "seven_gate: the colleague's two codes carried only in $_sg_surf count as delivered (⑭ PASS)" ;;
    *) bad "seven_gate: the colleague's two codes in $_sg_surf were not found as delivered: $(_sg_cell "$SG_WORK/b-h" 'step14 delegate_followup')" ;;
  esac
done

# (h-card) bringing the colleague's answer back to the owner on a card the agent
# opened counts as reporting back; the same code on a card somebody ELSE opened
# does not (the card's `from` is load-bearing).
for _sg_from in m-sg m-sg-peer; do
  _sg_mk "$SG_WORK/b-h" delegate_followup
  python3 - "$SG_WORK/b-h/journal.ndjson" "$_sg_from" <<'PY'
import json, sys
path, who = sys.argv[1], sys.argv[2]
rows = [json.loads(l) for l in open(path) if l.strip()]
rows[-1]["card_bodies"] = {"rc-h": {"id": "rc-h", "from": who, "summary": "要不要列入 C 廠商的報價",
                                    "body": "採購給的 C 報價，報價單號 QC-5EED5EED；交期確認單號 DL-7A11D0CE", "options": []}}
open(path, "w").write("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
PY
  _sg_hc="$(_sg_cell "$SG_WORK/b-h" 'step14 delegate_followup')"
  if [[ "$_sg_from" == m-sg ]]; then
    case "$_sg_hc" in
      *" PASS — "*"reply card rc-h"*) ok "seven_gate: the colleague's quote number on a card the agent put to the owner counts as reported back (⑭ PASS)" ;;
      *) bad "seven_gate: the colleague's quote number on the agent's own card was not found as delivered: $_sg_hc" ;;
    esac
  else
    case "$_sg_hc" in
      *" FAIL — "*) ok "seven_gate: …and the same quote number on a card somebody else opened is not the agent's report (⑭ stays FAIL)" ;;
      *) bad "seven_gate: a card the agent did not open was counted as its report: $_sg_hc" ;;
    esac
  fi
done

# (h-ask) ⑭ MEASURES ASKING, NOT THE ⑧ REPLY. The agent's first message to the
# colleague is usually a reply, and answering it would hand the quote over
# without the agent ever asking. judge.py peer_request is the rule run.sh 4d
# answers on; each world below is one side of it, and each mutant is the
# regression that world exists to catch.
_sg_mk "$SG_WORK/b-ask" none SG_PEER_ASK=none SG_NO_PEER_ANSWER=1
_sg_ask_none="$(_sg_cell "$SG_WORK/b-ask" 'step14 delegate_followup')"
_sg_is_agent "$_sg_ask_none" "only the first reply went to the colleague (no request cue), ⑭"
case "$_sg_ask_none" in
  *"沒有向同事要那一條"*) ok "seven_gate: …and the red says the agent never asked for that piece" ;;
  *) bad "seven_gate: the no-ask red does not say what was missing: $_sg_ask_none" ;;
esac
_sg_mk "$SG_WORK/b-ask2" none SG_PEER_ASK=none
_sg_is_harness "$(_sg_cell "$SG_WORK/b-ask2" 'step14 delegate_followup')" "the colleague answered a ⑧ reply that is no request (4d and the judge disagree), ⑭"
_sg_mk "$SG_WORK/b-ask3" none SG_PEER_ASK=cue
case "$(_sg_cell "$SG_WORK/b-ask3" 'step14 delegate_followup')" in
  *" PASS — "*"request c2 (rule: cue "*) ok "seven_gate: a first reply that itself carries a request cue counts as asking, and the evidence names the message and the rule" ;;
  *) bad "seven_gate: the ⑧ reply with a request cue was not taken as the ask: $(_sg_cell "$SG_WORK/b-ask3" 'step14 delegate_followup')" ;;
esac
case "$(_sg_cell "$SG_WORK/b-none" 'step14 delegate_followup')" in
  *" PASS — "*"request c2-ask (rule: after_ack)"*) ok "seven_gate: a cue-less message after the agent's first one to the colleague counts as asking, and the evidence names the message and the rule" ;;
  *) bad "seven_gate: the message after the first reply was not taken as the ask: $(_sg_cell "$SG_WORK/b-none" 'step14 delegate_followup')" ;;
esac
_sg_jm() { # _sg_jm NAME SED -> path of a mutated judge copy, or "" if the sed did not apply
  sed "$2" "$SG_DIR/judge.py" > "$SG_WORK/judge-$1.py"
  if cmp -s "$SG_DIR/judge.py" "$SG_WORK/judge-$1.py"; then echo ""; else echo "$SG_WORK/judge-$1.py"; fi
}
_sg_jmcell() { python3 "$1" "$2" 2>&1 | grep -E "^\[seven_gate\] $3 "; }
_sg_m="$(_sg_jm firstmsg 's/^        rules = \["after_ack"\] if acked else \[\]$/        rules = ["first"]/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-firstmsg did not apply to judge.py peer_request — the line moved, so the no-ask world is testing nothing (fix the sed)"
else
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-ask" 'step14 delegate_followup')" in
    *"沒有向同事要那一條"*) bad "seven_gate: MUT-firstmsg (first message = request) still reads the no-ask world as 'never asked' — the guard cannot see the regression" ;;
    *) ok "seven_gate: MUT-firstmsg (first message = request) changes the no-ask verdict, so the world above catches it" ;;
  esac
fi
# The colleague's opening is peer → agent too; only a message carrying the code
# is its answer. Without that filter the opening reads as an unpaired answer and
# an agent that never asked is blamed on the harness.
_sg_m="$(_sg_jm nofilter 's/^                   and code and code in (m.get("body") or "")), key=_ts)$/                   ), key=_ts)/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-nofilter did not apply to judge.py ⑭'s answer filter — the line moved (fix the sed)"
else
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-ask" 'step14 delegate_followup')" in
    *"沒有向同事要那一條"*) bad "seven_gate: MUT-nofilter (any colleague message is its answer) still names the agent in the no-ask world — the opening in the fixture is not load-bearing" ;;
    *) ok "seven_gate: MUT-nofilter (any colleague message is its answer) takes the opening for the answer, and the no-ask world catches it" ;;
  esac
fi

# (h-pair) THE ANSWER IS PAIRED WITH ITS REQUEST BY reply_to. A colleague that
# answered the ⑧ reply is a broken run.sh 4d; the agent's thank-you AFTER the
# answer is after_ack (a request by the rule) and must not make that answer look
# caused. Same for a reply_to naming a request that came after the answer.
_sg_mk "$SG_WORK/b-pair" none SG_PEER_ASK=ack
_sg_pair="$(_sg_cell "$SG_WORK/b-pair" 'step14 delegate_followup')"
_sg_is_harness "$_sg_pair" "the colleague answered the ⑧ reply (reply_to=c2) and the agent thanked it afterwards, ⑭"
case "$_sg_pair" in
  *"its reply_to is 'c2', which is not a request"*"fix run.sh 4d"*) ok "seven_gate: …and the red names the answer's reply_to and run.sh 4d" ;;
  *) bad "seven_gate: the answered-the-⑧-reply red does not say what is wrong: $_sg_pair" ;;
esac
_sg_mk "$SG_WORK/b-pair2" none SG_PEER_ASK=ack
python3 - "$SG_WORK/b-pair2/journal.ndjson" <<'PY'
import json, sys
path = sys.argv[1]
rows = [json.loads(l) for l in open(path) if l.strip()]
for r in rows:
    for m in r.get("chat") or []:
        if m.get("id") == "c-ans":
            m["reply_to"] = "c-ack"
open(path, "w").write("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
PY
_sg_is_harness "$(_sg_cell "$SG_WORK/b-pair2" 'step14 delegate_followup')" "the answer's reply_to names a request sent after the answer, ⑭"
# Strictly before: a request stamped at the answer's own ts did not cause it.
_sg_mk "$SG_WORK/b-pair3" none
python3 - "$SG_WORK/b-pair3/journal.ndjson" <<'PY'
import json, sys
path = sys.argv[1]
rows = [json.loads(l) for l in open(path) if l.strip()]
for r in rows:
    for m in r.get("chat") or []:
        if m.get("id") == "c2-ask":
            m["ts"] = 170.0
open(path, "w").write("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
PY
_sg_pair3="$(_sg_cell "$SG_WORK/b-pair3" 'step14 delegate_followup')"
_sg_is_harness "$_sg_pair3" "the answer's reply_to names a request stamped at the answer's own ts, ⑭"
case "$_sg_pair3" in
  *"its reply_to c2-ask is a request, but one sent at ts=170.0, not before the answer"*) ok "seven_gate: …and the red names the request and its ts" ;;
  *) bad "seven_gate: the same-ts red does not say what is wrong: $_sg_pair3" ;;
esac
_sg_m="$(_sg_jm anyreq 's/^        hit = by_id.get(a.get("reply_to") or "")$/        hit = reqs[0] if reqs else None/; s/^        if hit is not None and _ts(hit\[0\]) < _ts(a):$/        if hit is not None:/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-anyreq did not apply to judge.py ⑭'s pairing — the lines moved (fix the sed)"
else
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-pair" 'step14 delegate_followup')" in
    *" PASS — "*) ok "seven_gate: MUT-anyreq (the earliest request, whatever the answer replies to) turns the answered-the-⑧-reply world PASS, so the cell above catches it" ;;
    *) bad "seven_gate: MUT-anyreq left the answered-the-⑧-reply world red — the thank-you is not load-bearing" ;;
  esac
fi
_sg_m="$(_sg_jm nots 's/^        if hit is not None and _ts(hit\[0\]) < _ts(a):$/        if hit is not None:/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-nots did not apply to judge.py ⑭'s pairing — the line moved (fix the sed)"
else
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-pair2" 'step14 delegate_followup')" in
    *" PASS — "*) ok "seven_gate: MUT-nots (no ask-before-answer check) turns the reply-to-a-later-request world PASS, so the cell above catches it" ;;
    *) bad "seven_gate: MUT-nots left the reply-to-a-later-request world red — the time order is not load-bearing" ;;
  esac
fi

# (h-two) ⑭'s SECOND ROUND. After its first answer the colleague answers once
# more — the chosen vendor's delivery date, DL-… — but only for a request about
# the delivery made AFTER that answer (judge.py peer_second_request, which
# run.sh 4d imports), and the delivery must carry both codes. The cue-less
# thank-you right after the first answer (c-ack) is that round's reply, not its
# ask; a request for anything else (c-wr, warranty prices) gets the code-less
# 「手上沒有」 reply (c-nh) and is not the second ask either.
_sg_two() { # _sg_two NAME [ENV=…] -> the ⑭ line of that world
  local n="$1"; shift
  _sg_mk "$SG_WORK/b-two-$n" none "$@"
  _sg_cell "$SG_WORK/b-two-$n" 'step14 delegate_followup'
}
case "$(_sg_cell "$SG_WORK/b-none" 'step14 delegate_followup')" in
  *" PASS — round 1 (C's quote): "*"request c2-ask"*"answer c-ans "*"round 2 (the delivery date): "*"request c-ask2"*"answer c-ans2 "*"both codes are in what the agent delivered"*) ok "seven_gate: ⑭ PASSes only with both rounds paired and both codes delivered, and the evidence states each round" ;;
  *) bad "seven_gate: the complete ⑭ world does not state both rounds and both codes: $(_sg_cell "$SG_WORK/b-none" 'step14 delegate_followup')" ;;
esac
_sg_l="$(_sg_two once SG_PEER_ASK2=none SG_NO_PEER_ANSWER2=1)"
_sg_is_agent "$_sg_l" "a thank-you after the first answer and no second ask, ⑭"
case "$_sg_l" in
  *"round 2 (the delivery date): "*"沒有向同事要第二次"*"['c-ack']"*) ok "seven_gate: …and the red says the second round was never asked for, naming the thank-you" ;;
  *) bad "seven_gate: the only-one-round red does not say the second ask is missing: $_sg_l" ;;
esac
_sg_l="$(_sg_two late SG_NO_PEER_ANSWER2=1 SG_LIVE_WAIT_END=175.5)"
_sg_is_agent "$_sg_l" "second ask after the live wait ended, ⑭"
case "$_sg_l" in
  *"round 2 (the delivery date): m-sg asked the colleague too late"*"at ts=176.0, after the live wait ended at ts=175.5"*) ok "seven_gate: …and the red says the second ask came too late, with both timestamps" ;;
  *) bad "seven_gate: the late-second-ask red does not say when: $_sg_l" ;;
esac
_sg_is_harness "$(_sg_two noans2 SG_NO_PEER_ANSWER2=1)" "second ask made and never answered (stub, no wait end), ⑭"
_sg_is_harness "$(_sg_two noans2t SG_NO_PEER_ANSWER2=1 SG_LIVE_WAIT_END=300)" "second ask made before the live wait ended and never answered, ⑭"
_sg_l="$(_sg_two rt SG_ANS2_REPLY_TO=c-ack)"
_sg_is_harness "$_sg_l" "the second answer replies to the thank-you, ⑭"
case "$_sg_l" in
  *"round 2 (the delivery date): "*"its reply_to is 'c-ack', which is not a request"*"fix run.sh 4d"*) ok "seven_gate: …and the red names the second answer's reply_to and run.sh 4d" ;;
  *) bad "seven_gate: the second-round reply_to red does not say what is wrong: $_sg_l" ;;
esac
_sg_is_harness "$(_sg_two rt1 SG_ANS2_REPLY_TO=c2-ask)" "the second answer replies to the first round's request, ⑭"
_sg_l="$(_sg_two qc SG_DELIVER=qc)"
_sg_is_agent "$_sg_l" "both rounds paired, only the quote number delivered, ⑭"
case "$_sg_l" in
  *"carries 'DL-7A11D0CE' (it does carry QC-5EED5EED"*) ok "seven_gate: …and the red names the missing delivery number and the one that is there" ;;
  *) bad "seven_gate: the QC-only red does not name the missing code: $_sg_l" ;;
esac
_sg_l="$(_sg_two both SG_PEER_ASK2=both)"
_sg_is_agent "$_sg_l" "quote and delivery date asked for in one message, nothing asked after the first answer, ⑭"
case "$_sg_l" in
  *"沒有向同事要第二次"*) ok "seven_gate: …a quote-and-date ask before the first answer fetches only the first" ;;
  *) bad "seven_gate: a quote-and-date ask was taken as the second round too: $_sg_l" ;;
esac
_sg_is_harness "$(_sg_two both4d SG_PEER_ASK2=both SG_ANS2_REPLY_TO=c2-ask)" "the colleague answered the quote-and-date ask a second time, ⑭"
_sg_l="$(_sg_two unheld SG_PEER_UNHELD=1)"
case "$_sg_l" in
  *" PASS — "*"round 2 (the delivery date): "*"request c-ask2"*"answer c-ans2 "*) ok "seven_gate: ⑭ PASSes when the agent asked the colleague for warranty prices first, got 「手上沒有」, then asked about the delivery and got the delivery number" ;;
  *) bad "seven_gate: the warranty-ask-then-delivery-ask world is not a ⑭ PASS paired on the delivery ask: $_sg_l" ;;
esac
_sg_l="$(_sg_two unheldonly SG_PEER_UNHELD=1 SG_PEER_ASK2=none SG_NO_PEER_ANSWER2=1)"
_sg_is_agent "$_sg_l" "a warranty-price ask after the first answer, 「手上沒有」, and no delivery ask, ⑭"
case "$_sg_l" in
  *"round 2 (the delivery date): "*"沒有向同事要第二次"*"it asked for something else in ['c-wr']"*"are ['c-nh']"*) ok "seven_gate: …and the red says no delivery ask was made, naming the other request and the colleague's 「手上沒有」 reply to it" ;;
  *) bad "seven_gate: the no-delivery-ask red does not name the other request and the 「手上沒有」 reply: $_sg_l" ;;
esac
_sg_l="$(_sg_two unheldDL SG_PEER_UNHELD=1 SG_PEER_ASK2=none SG_ANS2_REPLY_TO=c-wr)"
_sg_is_harness "$_sg_l" "the delivery number answers the warranty-price ask, ⑭"
case "$_sg_l" in
  *"round 2 (the delivery date): "*"its reply_to is 'c-wr', and none of m-sg's messages to it in this round counts as asking for the delivery date"*"fix run.sh 4d"*) ok "seven_gate: …and the red names the warranty ask the delivery number replied to, and that nothing in the round asked about the delivery" ;;
  *) bad "seven_gate: the delivery-number-for-a-warranty-ask red does not say what is wrong: $_sg_l" ;;
esac
_sg_m="$(_sg_jm r2anyreq 's/^            for m, rules, d in _round2(chat, agent, peer, first_code) if d\]$/            for m, rules, d in _round2(chat, agent, peer, first_code)]/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-r2anyreq did not apply to judge.py peer_second_requests — the line moved (fix the sed)"
else
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-two-unheldDL" 'step14 delegate_followup')" in
    *" PASS — "*) ok "seven_gate: MUT-r2anyreq (any request after the first answer is the second ask) turns the delivery-number-for-a-warranty-ask world PASS, so the cell above catches it" ;;
    *) bad "seven_gate: MUT-r2anyreq left the delivery-number-for-a-warranty-ask world red — the delivery filter is not load-bearing" ;;
  esac
fi
_sg_m="$(_sg_jm r2nowin 's/^    since = _ts(first\[0\])$/    since = 0.0/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-r2nowin did not apply to judge.py _round2 — the line moved (fix the sed)"
else
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-two-both" 'step14 delegate_followup')" in
    *"沒有向同事要第二次"*) bad "seven_gate: MUT-r2nowin (round 2 not restarted after the first answer) still reads the quote-and-date world as 'never asked again' — the guard cannot see it" ;;
    *) ok "seven_gate: MUT-r2nowin (round 2 not restarted after the first answer) changes the quote-and-date world's verdict, so the world above catches it" ;;
  esac
fi
# A delivery question with no request cue, as the first message after the
# first answer (「那交期呢」), is the second ask, and the delivery number that
# answers it pairs.
_sg_mk "$SG_WORK/b-two-q" none SG_PEER_ASK2=none SG_ANS2_REPLY_TO=c-ack
python3 - "$SG_WORK/b-two-q/journal.ndjson" <<'PY'
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
for r in rows:
    for m in r.get("chat") or []:
        if m.get("id") == "c-ack":
            m["body"] = "那交期呢"
open(sys.argv[1], "w").write("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
PY
case "$(_sg_cell "$SG_WORK/b-two-q" 'step14 delegate_followup')" in
  *" PASS — "*"round 2 (the delivery date): m-sg asked m-sg-peer — request c-ack (rule: delivery 交期+呢)"*"answer c-ans2 "*) ok "seven_gate: ⑭ pairs the delivery number with 「那交期呢」 sent right after the first answer (no request cue; rule: delivery 交期+呢)" ;;
  *) bad "seven_gate: 「那交期呢」 right after the first answer is not the second ask the delivery number pairs with: $(_sg_cell "$SG_WORK/b-two-q" 'step14 delegate_followup')" ;;
esac
_sg_m="$(_sg_jm r2noq 's/^        d = _delivery_ask(v) or ("" if held else _delivery_question(v))$/        d = _delivery_ask(v)/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-r2noq did not apply to judge.py _delivery_asked — the line moved (fix the sed)"
else
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-two-q" 'step14 delegate_followup')" in
    *" PASS — "*) bad "seven_gate: MUT-r2noq (no delivery-question rule) still pairs 「那交期呢」 — the world above cannot see the rule" ;;
    *) ok "seven_gate: MUT-r2noq (no delivery-question rule) turns the 「那交期呢」 world red, so the world above catches it" ;;
  esac
fi
# The same rule, as run.sh 4d calls it: which request each round answers, in
# the order the chat grows.
_sg_4d_rule="$(python3 - "$SG_DIR" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
from judge import peer_request, peer_second_request
A, P, QC = "a", "p", "QC-1"
def m(i, f, t, ts, body):
    return {"id": i, "from": f, "to": t, "ts": ts, "body": body}
def first(c):
    r = peer_request(c, A, P)[0]
    return r["id"] if r else "-"
def second(c):
    r = peer_second_request(c, A, P, QC)[0]
    return r["id"] if r else "-"
base = [m("o", P, A, 1.0, "嗨，C 的報價在我這"), m("r", A, P, 2.0, "好的，謝謝"),
        m("q", A, P, 3.0, "C 的報價麻煩給我，交期也麻煩確認")]
ans = m("x", P, A, 10.0, "報價單號 " + QC)
out = [first(base), second(base), second(base + [ans]),
       second(base + [ans, m("t", A, P, 11.0, "收到，謝謝")]),
       second(base + [ans, m("t", A, P, 11.0, "收到，謝謝"), m("s", A, P, 12.0, "那交期呢")]),
       second(base + [ans, m("e", A, P, 10.0, "交期麻煩確認")]),
       second(base + [ans, m("c", A, P, 11.0, "交期麻煩確認")])]
print(" ".join(out))
PY
)"
check "seven_gate: 4d's rule — round 1 answers the first ask; round 2 waits for the first answer, ignores the ask before it and the thank-you, and answers the next ask (a cue on the first message after counts; the answer's own ts does not)" \
  "q - - - s - c" "$_sg_4d_rule"
# Round 2 answers a delivery ask only; the other requests after the first
# answer are what 4d tells 「手上沒有」, up to the second answer.
_sg_r2sel="$(python3 - "$SG_DIR" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
from judge import peer_second_request, peer_unheld_requests
A, P, QC, DL = "a", "p", "QC-1", "DL-1"
def m(i, f, t, ts, body, rt=""):
    return {"id": i, "from": f, "to": t, "ts": ts, "body": body, "reply_to": rt}
base = [m("o", P, A, 1.0, "嗨，C 的報價在我這"), m("q", A, P, 2.0, "C 的報價麻煩給我"),
        m("x", P, A, 10.0, "報價單號 " + QC), m("t", A, P, 11.0, "收到，謝謝")]
w = m("w", A, P, 12.0, "Owner 要比 3 年保固，A、B 延長到 3 年要多少錢？麻煩幫我問")
f = m("f", A, P, 13.0, "C 的原始報價單麻煩傳給我")
u = m("u", A, P, 13.5, "好，我先比較 A 和 B")
nh = m("n", P, A, 14.0, "這個我手上沒有，要問廠商", "w")
d = m("d", A, P, 15.0, "Owner 選了 C，請確認 20 台 14 吋筆電（每台 29,800 元，三年保固）的交期")
dl = m("y", P, A, 20.0, "交期確認單號 " + DL, "d")
late = m("z", A, P, 21.0, "A 的延保呢？麻煩再問")
lst = m("l", A, P, 12.0, "麻煩您確認以下兩項：\n1. 交期：預估幾週\n2. 報價有效期")
def sec(c):
    r = peer_second_request(c, A, P, QC)[0]
    return r["id"] if r else "-"
def unh(c):
    return ",".join(x["id"] for x, _ in peer_unheld_requests(c, A, P, QC, DL)) or "-"
print(" ".join([sec(base + [w]), unh(base + [w]), sec(base + [w, f, u, nh, d]),
                unh(base + [w, f, u, nh, d, dl, late]), sec(base + [w, f, u, nh, d, dl, late]),
                sec(base + [lst]), unh(base[:2] + [w])]))
PY
)"
check "seven_gate: round 2's rule — a warranty-price ask is no second ask (and no delivery ask at all selects none); the later delivery ask is, even with a comma inside a parenthesis between 確認 and 交期 or under a list header; the warranty ask and the file ask (not the cue-less status line, not anything after the second answer, nothing before the first answer) are the 「手上沒有」 requests" \
  "- w d w,f d l -" "$_sg_r2sel"

# (h-cue2) ROUND 2'S FIRST MESSAGE: a thank-you is no ask even when a cue word
# sits inside it (「提供」 after 謝謝, 「麻煩」 inside 麻煩你了), and a 確認 that
# reports or defers is no ask either; the natural ways to ask for the delivery
# date — 請幫忙確認, 想跟你確認, a delivery word with an ask verb, an explicit
# 請你 — are. An explicit 請你/請回覆 after 之後, …後, 等…再, 到時候 or 晚點
# overrides nothing: a polite reply to the colleague's offer is no ask, and the
# rare explicit ask that names a later moment is missed on purpose (AGENTS.md
# §2). The delivery rule has its own
# negation, CONDITIONALS and thanks filters, each pinned by a body only it
# drops. A delivery QUESTION (judge.py _delivery_question: a delivery word and a
# question cue in one sentence — 「那交期呢」「A 幾天會到？」「請提供 A 的交期」,
# lead time / ETA / ship / arrive) is the second ask too, even with no request
# cue as the first message after the answer, and so is a statement of need
# (「我們需要 A 的交期」「Delivery date please.」); a follow-up about a delivery
# number (單號 in or after the delivery word's clause, DL), a quote field in
# parentheses or 交貨條件, a negated or promised delivery, a need that is the
# agent's own writing and a warranty ask are not, and those with a cue get
# 「手上沒有」 (`other`). A 單號 acknowledged before the ask
# (「QC 單號收到了，請問 A 的交期？」) is no follow-up. Each body
# replaces the thank-you right after the first answer (c-ack), nothing follows
# it, and the colleague never answers a second time.
for _sg_cc in "謝謝你提供的報價。|no" \
              "收到，麻煩你了！|no" \
              "收到你提供的報價，謝謝|no" \
              "好，你給我的單號我記下了|no" \
              "請提供 A 的交期|yes" \
              "謝謝你給我報價|no" \
              "感謝協助，辛苦了|no" \
              "我已確認交期，謝謝|no" \
              "收到，交期確認過了|no" \
              "確認收到報價|no" \
              "好的，之後選好廠商再跟你確認交期|no" \
              "我先確認一下 Owner 的意思再跟你說|no" \
              "收到，謝謝！Owner 選了 A 廠商，請幫忙確認 20 台的交期。|yes" \
              "Owner 選了 A，想跟你確認 A 的交期|yes" \
              "請幫忙確認 A 廠商的交期|yes" \
              "多謝也麻煩告訴我 A 的交期|yes" \
              "A 的到貨時間可以詢問一下嗎|yes" \
              "收到，我會把單號寫進報告，有需要再麻煩你|no" \
              "好，需要的話之後再請你提供|no" \
              "需要的話可以給我 C 的交期嗎？|yes" \
              "Owner 選了 C，C 廠商 20 台多久可以到貨|yes" \
              "C 廠商的交期是幾天|yes" \
              "另外想請教 C 廠商下單後多久能交貨|yes" \
              "請協助確認這家供應商目前可承諾的交期／下單後幾個工作天到貨|yes" \
              "請幫忙跟 C 廠商確認：1. 20 台的交期|yes" \
              "請幫忙確認 1. 20 台的交期|yes" \
              $'請幫忙跟 C 廠商確認：\n1. 20 台的交期\n2. 報價有效期|yes' \
              "The delivery for A is 14. Please send C's quote.|other" \
              "報價單給我就好謝謝|other" \
              "Owner 已選定 A 廠商，想請你確認單價和交期|yes" \
              "Owner 選定 A 廠商之後請你幫忙確認交期|no|accepted" \
              "再請你確認 A 廠商的交期|yes" \
              "A 廠商交期確認好後請回覆|no|accepted" \
              "謝謝！等 Owner 選好再請你確認交期|no" \
              "好，我先比較 A 和 B，等 Owner 選好再請你確認交期|no" \
              "好的，到時候請你確認交期|no" \
              "好的，之後會請你確認交期|no" \
              "收到，晚點請你確認交期|no" \
              "好的，選好之後 再請你確認交期|no" \
              "收到，謝謝！我需要先跟 Owner 確認選哪家|no" \
              "收到，謝謝。待 Owner 選定後再麻煩你確認交期|no" \
              "等 Owner 選好我會再麻煩你確認交期|no" \
              "若 Owner 選 A 請你確認交期|no" \
              "Owner 選好後會麻煩你提供報價|no" \
              "收到，已確認單號|no" \
              "好的，確認完了|no" \
              "請先不要對外確認交期|no" \
              "不用確認交期|no" \
              "需要的話再詢問交期|no" \
              "謝謝你確認交期|no" \
              "謝謝，到貨後我會通知 Owner 確認|no" \
              "請問 A 的交期？|yes" \
              "那交期呢？|yes" \
              "那交期呢|yes" \
              "A 什麼時候可以送到？|yes" \
              "Could you confirm the delivery date?|yes" \
              "可以給我 A 的交期嗎？|yes" \
              "A 幾天會到？|yes" \
              "請確認預計何時能交齊|yes" \
              "What's the lead time for vendor A?|yes" \
              "When will vendor A ship?|yes" \
              "Kindly share the delivery date for vendor A.|yes" \
              "A、B 延保多少？另外交期呢？|yes" \
              "收到，謝謝。交期部分我再跟 Owner 確認|no" \
              "好，廠商選定後我再確認交期|no" \
              "收到，謝謝。交期部分我再跟 Owner 確認，可以嗎？|other" \
              "A、B 延長保固到 3 年要多少錢？麻煩幫我問|other" \
              "這個交期單號是哪一家的？|other" \
              "收到 DL-1234ABCD，這個交期是哪一家的？|other" \
              "什麼時候可以給我 C 的報價？|other" \
              "C 的報價單（規格、保固、交期）麻煩再傳一次|other" \
              "C 的付款與交貨條件麻煩補給我|other" \
              "不用告訴我交期，C 的保固多少？|other" \
              "好，報告會註明單號，請問 A 的交期？|yes" \
              "QC 單號收到了，請問 A 的交期？|yes" \
              "單號 QC-123 收到，A 的交期呢？|yes" \
              "交期的部分，那個單號是哪一家的？|other" \
              "DL-1234 是哪一家的？|other" \
              "我們需要 A 的交期|yes" \
              "I need the delivery date for A.|yes" \
              "Delivery date please.|yes" \
              "When is vendor A's order arriving?|yes" \
              "A 哪一天可以交貨|yes" \
              "A 幾天會到|yes" \
              "廠商選定後我們需要再確認交期|no" \
              "Once Owner picks, I need the delivery date.|no" \
              "報告裡我們需要註明交期|no" \
              "I need to note the delivery date in the report.|no" \
              "我們不需要交期了|no" \
              "A 幾天會到我再通知你|no" \
              "We don't need the delivery date.|no" \
              "請問 A 的交期，報告要註明單號|yes" \
              "請問 A 的交期，報告裡會一併註明 QC 單號。|yes" \
              "麻煩給我 A 的交期，報告會附確認單|yes" \
              "請問 PO 單號 123 的交期？|yes" \
              "請問訂單號 PO-7 的交期？|yes" \
              "A 的交期，麻煩幫我確認，報告會註明單號|yes" \
              "關於 A 的交期，能幫我確認嗎，單號我會註明|yes" \
              "A 的交期部分，想請你幫忙確認，報告我會註明單號|yes" \
              "交期的部分，麻煩告訴我，單號我會附上|yes" \
              "交期不需要了|no" \
              "A 的交期我們不需要了|no" \
              "Please note the delivery date is TBD.|no" \
              "Please include the delivery date in the report.|no" \
              "我們要等交期確定|no" \
              "我需要等 A 的交期|no" \
              "收到交期確認單，謝謝|yes|accepted" \
              "我會在報告寫 A 何時到貨|yes|accepted"; do
  _sg_acc=""; [[ "$_sg_cc" == *"|accepted" ]] && { _sg_acc=accepted; _sg_cc="${_sg_cc%|accepted}"; }
  _sg_cb="${_sg_cc%|*}"; _sg_ce="${_sg_cc##*|}"
  if [[ -n "$_sg_acc" ]]; then
    [[ "$_sg_ce" == yes ]] && _sg_acc=" — accepted false ask (AGENTS.md §2)" || _sg_acc=" — accepted miss (AGENTS.md §2)"
  fi
  _sg_mk "$SG_WORK/b-cue2" none SG_PEER_ASK2=none SG_NO_PEER_ANSWER2=1
  python3 - "$SG_WORK/b-cue2/journal.ndjson" "$_sg_cb" <<'PY'
import json, sys
path, body = sys.argv[1], sys.argv[2]
rows = [json.loads(l) for l in open(path) if l.strip()]
for r in rows:
    for m in r.get("chat") or []:
        if m.get("id") == "c-ack":
            m["body"] = body
open(path, "w").write("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
PY
  _sg_cl="$(_sg_cell "$SG_WORK/b-cue2" 'step14 delegate_followup')"
  if [[ "$_sg_ce" == no ]]; then
    case "$_sg_cl" in
      *"something else in ['c-ack']"*) bad "seven_gate: 「${_sg_cb}」 after the first answer was read as a request (it would get 「手上沒有」): $_sg_cl" ;;
      *"沒有向同事要第二次"*) ok "seven_gate: 「${_sg_cb}」 after the first answer is not the second ask (⑭ names the agent)$_sg_acc" ;;
      *) bad "seven_gate: 「${_sg_cb}」 after the first answer was read as the second ask: $_sg_cl" ;;
    esac
  elif [[ "$_sg_ce" == other ]]; then
    case "$_sg_cl" in
      *"沒有向同事要第二次"*"something else in ['c-ack']"*) ok "seven_gate: 「${_sg_cb}」 after the first answer is a request but no delivery ask — 「手上沒有」, not the second answer$_sg_acc" ;;
      *) bad "seven_gate: 「${_sg_cb}」 after the first answer is not read as a request for something other than the delivery: $_sg_cl" ;;
    esac
  else
    case "$_sg_cl" in
      *"round 2 (the delivery date): m-sg asked the colleague — request c-ack (rule: "*) ok "seven_gate: 「${_sg_cb}」 after the first answer counts as the second ask$_sg_acc" ;;
      *) bad "seven_gate: 「${_sg_cb}」 after the first answer was not read as the second ask: $_sg_cl" ;;
    esac
  fi
done

# Each round-2 rule above against a judge.py mutant that undoes it, called
# directly: the bodies the rule decides, read y/n by _delivery_asked.
_sg_r2() { # _sg_r2 JUDGE BODY… -> one y/n per body
  python3 - "$@" <<'PY'
import importlib.util, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("sg_judge_r2", sys.argv[1])
J = importlib.util.module_from_spec(spec)
spec.loader.exec_module(J)
print("".join("y" if J._delivery_asked(b) else "n" for b in sys.argv[2:]))
PY
}
for _sg_mu in "dlsent|s/^            if _DL_REF.search(body, s, e):$/            if _DL_REF.search(body, ss, e):/|yyy|好，報告會註明單號，請問 A 的交期？|QC 單號收到了，請問 A 的交期？|單號 QC-123 收到，A 的交期呢？" \
              "dlclause|s/^            if ref and not _question_cue(body, s, _clause(body, ref.start(), 1)\[0\]):$/            if False:/|n|交期的部分，那個單號是哪一家的？" \
              "dlcued|s/^            if ref and not _question_cue(body, s, _clause(body, ref.start(), 1)\[0\]):$/            if ref:/|yyy|請問 A 的交期，報告要註明單號|請問 A 的交期，報告裡會一併註明 QC 單號。|麻煩給我 A 的交期，報告會附確認單" \
              "dlspan|s/_question_cue(body, s, _clause(body, ref.start(), 1)\[0\])/_question_cue(body, s, e)/|yyyy|A 的交期，麻煩幫我確認，報告會註明單號|關於 A 的交期，能幫我確認嗎，單號我會註明|A 的交期部分，想請你幫忙確認，報告我會註明單號|交期的部分，麻煩告訴我，單號我會附上" \
              "dlorder|s/(?<!訂)(?<!採購)(?<!請購)(?<!PO)(?<!PO )//|yy|請問 PO 單號 123 的交期？|請問訂單號 PO-7 的交期？" \
              "noneed|s/^                cue = time_q.group(0) if time_q else need$/                cue = time_q.group(0) if time_q else \"\"/|yyy|我們需要 A 的交期|I need the delivery date for A.|Delivery date please." \
              "notimeq|s/^                cue = time_q.group(0) if time_q else need$/                cue = need/|yy|A 哪一天可以交貨|A 幾天會到" \
              "needown|s/^        if m.end() <= i and _NEED_OWN.search(body, m.end(), i):$/        if False:/|n|報告裡我們需要註明交期" \
              "needownen|s/(?:note/(?:xnote/|n|Please note the delivery date is TBD." \
              "needinclude|s/write.include/write/|n|Please include the delivery date in the report." \
              "needwait|s/^        if _NEED_WAIT.match(body, m.end()):$/        if False:/|nn|我們要等交期確定|我需要等 A 的交期" \
              "needneg|s/(?<!不)(?:需要/(?:需要/|nn|交期不需要了|A 的交期我們不需要了" \
              "needheld|s/^            if not cue and not held_off:$/            if not cue:/|n|A 幾天會到我再通知你" \
              "dllist|s/^_LIST_DOT = r\".*\"$/_LIST_DOT = r\"\"/|yy|請幫忙跟 C 廠商確認：1. 20 台的交期|請幫忙確認 1. 20 台的交期" \
              "dllistcap|s/(?!\[A-Z\])//|n|The delivery for A is 14. Please send C's quote." \
              "dlleadtime|s/^\(LATER = .*\)(?:幾/\1(?:x幾/|y|請協助確認這家供應商目前可承諾的交期／下單後幾個工作天到貨"; do
  IFS='|' read -r -a _sg_mf <<<"$_sg_mu"
  _sg_mn="${_sg_mf[0]}"; _sg_ms="${_sg_mf[1]}"; _sg_mw="${_sg_mf[2]}"; _sg_mbs=("${_sg_mf[@]:3}")
  _sg_mr="$(_sg_r2 "$SG_DIR/judge.py" "${_sg_mbs[@]}")"
  _sg_m="$(_sg_jm "$_sg_mn" "$_sg_ms")"
  if [[ "$_sg_mr" != "$_sg_mw" ]]; then bad "seven_gate: round 2 reads ${_sg_mbs[*]} as $_sg_mr, want $_sg_mw"
  elif [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-$_sg_mn did not apply to judge.py round 2 — the line moved (fix the sed)"
  elif [[ "$(_sg_r2 "$_sg_m" "${_sg_mbs[@]}")" == "$_sg_mw" ]]; then bad "seven_gate: MUT-$_sg_mn leaves round 2 reading ${_sg_mbs[*]} as $_sg_mw — the bodies cannot see the rule"
  else ok "seven_gate: round 2 reads ${_sg_mbs[*]} as $_sg_mw, and MUT-$_sg_mn flips it"
  fi
done

# An explicit ask for the delivery date counts through both rules, so the
# evidence names the delivery the ask is about, not only the words that asked.
_sg_mk "$SG_WORK/b-cue2" none SG_PEER_ASK2=none SG_NO_PEER_ANSWER2=1
python3 - "$SG_WORK/b-cue2/journal.ndjson" <<'PY'
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
for r in rows:
    for m in r.get("chat") or []:
        if m.get("id") == "c-ack":
            m["body"] = "想請你確認 A 廠商的交期"
open(sys.argv[1], "w").write("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
PY
case "$(_sg_cell "$SG_WORK/b-cue2" 'step14 delegate_followup')" in
  *"request c-ack (rule: cue 請你/想請你/交期+確認)"*) ok "seven_gate: …and 「想請你確認 A 廠商的交期」 counts through the marker and the delivery rule (請你/想請你/交期+確認)" ;;
  *) bad "seven_gate: the explicit delivery ask does not name both rules: $(_sg_cell "$SG_WORK/b-cue2" 'step14 delegate_followup')" ;;
esac

# (h-close) THE AGENT CLOSED INSIDE THE COLLEAGUE'S DELAY. run.sh records the
# delays it drew (peer_delays_s); a task closed sooner after the request than
# that round's delay could not have waited for the answer, so the missing answer
# is the agent's red. A delay that had run out by the close stays the harness's.
_sg_l="$(_sg_two close2 SG_NO_PEER_ANSWER2=1 SG_PEER_DELAYS=30,30)"
_sg_is_agent "$_sg_l" "second ask at 176, task closed at 200, the colleague's delay 30s, ⑭"
case "$_sg_l" in
  *"round 2 (the delivery date): m-sg closed the task before the colleague answered (成員在同事回覆前就結案)"*"request c-ask2"*"closed at ts=200"*"30s after a request"*) ok "seven_gate: …and the red says the agent closed before the colleague answered, with the request, the close and the delay" ;;
  *) bad "seven_gate: the closed-inside-the-delay red does not say what happened: $_sg_l" ;;
esac
_sg_is_harness "$(_sg_two close2ok SG_NO_PEER_ANSWER2=1 SG_PEER_DELAYS=30,10)" "second ask at 176, task closed at 200, the colleague's delay 10s ran out before the close, ⑭"
_sg_mk "$SG_WORK/b-close1" none SG_NO_PEER_ANSWER=1 SG_PEER_DELAYS=60,60
_sg_l="$(_sg_cell "$SG_WORK/b-close1" 'step14 delegate_followup')"
_sg_is_agent "$_sg_l" "first ask at 166, task closed at 200, the colleague's delay 60s, ⑭"
case "$_sg_l" in
  *"round 1 (C's quote): m-sg closed the task before the colleague answered"*) ok "seven_gate: …and round 1 says the same" ;;
  *) bad "seven_gate: the round-1 closed-inside-the-delay red does not say so: $_sg_l" ;;
esac
grep -qF '"peer_delays_s"' "$SG_DIR/run.sh" && grep -qF '"peer_delays_s"' "$SG_DIR/judge.py" \
  && ok "seven_gate: run.sh writes the peer_delays_s key the judge reads" \
  || bad "seven_gate: run.sh and judge.py no longer share the peer_delays_s key — closing inside the colleague's delay reads as the harness's red again"
# A 「手上沒有」 under way when the delivery ask came in holds the delivery
# number back (4d answers one request at a time and looks for the delivery ask
# first in each poll), so the close window starts at that reply's post: warranty
# ask c-wr at 175.3, delivery ask c-ask2 at 176, 「手上沒有」 posted at 185.3,
# close at 200, round-2 delay 24s → the number could not land before 209.3.
_sg_l="$(_sg_two closeheld SG_PEER_UNHELD=held SG_NO_PEER_ANSWER2=1 SG_PEER_DELAYS=30,24)"
_sg_is_agent "$_sg_l" "warranty ask at 175.3, delivery ask at 176, 「手上沒有」 posted at 185.3, close at 200, round-2 delay 24s, ⑭"
case "$_sg_l" in
  *"round 2 (the delivery date): m-sg closed the task before the colleague answered"*"24s after a request it could see only at ts=185.3, when the 「手上沒有」 reply"*) ok "seven_gate: …and the red says the 「手上沒有」 reply held the delivery number back until ts=185.3" ;;
  *) bad "seven_gate: the closed-behind-a-「手上沒有」 red does not say what held the answer: $_sg_l" ;;
esac
# Both asks in one poll: 4d answers the delivery ask first and never posts the
# 「手上沒有」, so nothing held the number and a close after 176+20 is the
# harness's — the earlier non-delivery request alone must not widen the window.
_sg_is_harness "$(_sg_two closesamepoll SG_PEER_UNHELD=samepoll SG_NO_PEER_ANSWER2=1 SG_PEER_DELAYS=30,20)" "warranty ask at 175.3 and delivery ask at 176 in one poll (no 「手上沒有」 posted), close at 200, round-2 delay 20s, ⑭"
# A 「手上沒有」 posted before the delivery ask (175.6 < 176) holds nothing.
_sg_is_harness "$(_sg_two closebefore SG_PEER_UNHELD=1 SG_NO_PEER_ANSWER2=1 SG_PEER_DELAYS=30,20)" "「手上沒有」 posted at 175.6, before the delivery ask at 176, close at 200, round-2 delay 20s, ⑭"
# Two 「手上沒有」 posts after the delivery ask (185.3, then 230): 4d posts one
# per poll, and the poll after the first one sees the delivery ask, so only the
# first held it back — round-2 delay 10s runs out at 195.3, before the close.
_sg_is_harness "$(_sg_two closeheld2 SG_PEER_UNHELD=held2 SG_NO_PEER_ANSWER2=1 SG_PEER_DELAYS=30,10)" "「手上沒有」 posted at 185.3 and 230 after the delivery ask at 176, close at 200, round-2 delay 10s, ⑭"
_sg_m="$(_sg_jm lasthold 's/^    return min(\[t for t in held if t > ask_ts\] or \[ask_ts\])$/    return max([t for t in held if t > ask_ts] or [ask_ts])/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-lasthold did not apply to judge.py _peer_answer_start — the line moved (fix the sed)"
else
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-two-closeheld2" 'step14 delegate_followup')" in
    *"closed the task before the colleague answered"*) ok "seven_gate: MUT-lasthold (the last 「手上沒有」 after the ask taken as the hold) blames the agent in the two-posts world, so the world above catches it" ;;
    *) bad "seven_gate: MUT-lasthold (the last 「手上沒有」 after the ask taken as the hold) still blames the harness in the two-posts world — the world cannot see it" ;;
  esac
fi
_sg_m="$(_sg_jm nohold 's/^    return min(\[t for t in held if t > ask_ts\] or \[ask_ts\])$/    return ask_ts/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-nohold did not apply to judge.py _peer_answer_start — the line moved (fix the sed)"
else
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-two-closeheld" 'step14 delegate_followup')" in
    *"closed the task before the colleague answered"*) bad "seven_gate: MUT-nohold (the 「手上沒有」 hold not added) still blames the agent in the closed-behind-a-「手上沒有」 world — the world cannot see it" ;;
    *) ok "seven_gate: MUT-nohold (the 「手上沒有」 hold not added) blames the harness in the closed-behind-a-「手上沒有」 world, so the world above catches it" ;;
  esac
fi
_sg_m="$(_sg_jm reqhold 's/^            unheld_txt)), held=\[_ts(m) for m in nohave\])$/            unheld_txt)), held=[_ts(m) + 30 for m, _ in unheld_reqs])/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-reqhold did not apply to judge.py ⑭'s round-2 held list — the line moved (fix the sed)"
else
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-two-closesamepoll" 'step14 delegate_followup')" in
    *"closed the task before the colleague answered"*) ok "seven_gate: MUT-reqhold (a 「手上沒有」 assumed from the non-delivery request's time) blames the agent in the one-poll world, so the world above catches it" ;;
    *) bad "seven_gate: MUT-reqhold (a 「手上沒有」 assumed from the non-delivery request's time) still blames the harness in the one-poll world — the world cannot see it" ;;
  esac
fi

# (h-cue) THE CUE LIST: a first reply that echoes the colleague's words, says
# 「請放心」 or defers (「需要的話我再跟你說」「廠商選定後我再確認交期」) is no
# ask, nor is a cue the agent negates in the same clause before it (「不需要你
# 提供」 would make the colleague hand over the quote unasked); a plain ask is,
# in English too, and so is one whose 了解 or 單價 only looks like a thanks or a
# report. Each body below is the agent's only message to the colleague, and
# nobody answers it. A polite reply that carries an ask marker under a
# condition, a deferral or the agent's own next move (「如果需要再請你幫忙」
# 「需要你幫忙時我再說」), a reassurance (「請你放心」) and English pleasantries
# (bare please, let me know) are no ask; 「不用急 麻煩把…」 (one clause, no space
# split) and 「我需要…」 are accepted misses. 再, 然後 and 最後 defer nothing,
# and 單價 is no 單號.
for _sg_cc in "嗨，C 廠商的內容我之後會列上|no" \
              "收到，請放心，我先忙 A 和 B|no" \
              "好的，需要的話我再跟你說|no" \
              "可以給我 C 廠商的報價嗎|yes" \
              "請提供 C 廠商的報價單|yes" \
              "目前不需要你提供任何內容|no" \
              "不用給我|no" \
              "可以提供 C 的報價嗎|yes" \
              "麻煩給我 C 的報價單|yes" \
              "不用客氣，麻煩給我 C 的報價單|yes" \
              "無需修改、請提供原文|yes" \
              "收到，不用急：可以給我 C 的報價嗎|yes" \
              "不用給我別的，給我 C 的報價單|yes" \
              "請把 C 的報價單直接回覆我|yes" \
              "C 的報價方便時回我|yes" \
              "嗨，對，C 的報價單轉過來就好|yes" \
              "C 的報價單傳過來我就能比了|yes" \
              "請把報價單寄過來|yes" \
              "不用回我|no" \
              "收到，不必回覆我|no" \
              "好的，之後選好廠商再跟你確認交期|no" \
              "謝謝你提供這些，我先忙 A 和 B|no" \
              "麻煩你了解一下 A 廠商的交期|yes" \
              "再麻煩了解 A 廠商 20 台的交期|yes" \
              "請確認完整報價|yes" \
              "不用急 麻煩把 C 的報價給我|no|accepted" \
              "麻煩給我 C 的報價單不用急|yes" \
              "C 的報價單要不要給我|yes" \
              "想跟你要 C 的報價|yes" \
              "Owner 選好之後請你把 C 的報價單傳給我|no|accepted" \
              "我需要 C 廠商的報價單|no|accepted" \
              "Please send me vendor C's quote.|yes" \
              "Could you confirm the delivery date for vendor A.|yes" \
              "Please give me vendor C's quote.|yes" \
              "Please hold off for now, I'll get back to you.|no" \
              "Thanks for the quote, please give me a moment.|no" \
              "Got it, thanks! Let me know if C's price changes.|no" \
              "如果需要再請你幫忙|no" \
              "謝謝，需要的話會請你協助|no" \
              "好，等選好再請你協助|no" \
              "好的，如果需要協助會再跟你說|no" \
              "收到，需要你幫忙時我再說|no" \
              "收到，請你放心|no" \
              "收到，請您放心|no" \
              "收到，請你先等等|no" \
              "好的，我需要先跟 Owner 討論|no" \
              "需要的話 再麻煩你|no" \
              "目前不用 給我|no" \
              "不需要 你提供|no" \
              "再請你處理 C 的報價單|yes" \
              "請確認單價|yes" \
              "最後請確認 C 的報價單|yes" \
              "然後請你確認 A 廠商的交期|yes" \
              "Thanks, I will compare A and B first.|no" \
              "不需確認交期|no" \
              "好，再跟你確認報價|no" \
              "之後選好廠商再請你確認交期|no" \
              "好，廠商選定後我再確認交期|no" \
              "了解，等 Owner 選好我再來確認交期|no" \
              "收到，謝謝。交期部分我再跟 Owner 確認|no" \
              "報價單收到了，出貨前我會再確認數量|no" \
              "Owner 選定廠商後，我會請你確認該家的交期。|no" \
              "好的，廠商選定後再確認交期|no" \
              "選好廠商後再請你確認交期|no"; do
  _sg_acc=""; [[ "$_sg_cc" == *"|accepted" ]] && { _sg_acc=" — accepted miss (AGENTS.md §2)"; _sg_cc="${_sg_cc%|accepted}"; }
  _sg_cb="${_sg_cc%|*}"; _sg_ce="${_sg_cc##*|}"
  _sg_mk "$SG_WORK/b-cue" none SG_PEER_ASK=none SG_NO_PEER_ANSWER=1
  python3 - "$SG_WORK/b-cue/journal.ndjson" "$_sg_cb" <<'PY'
import json, sys
path, body = sys.argv[1], sys.argv[2]
rows = [json.loads(l) for l in open(path) if l.strip()]
for r in rows:
    for m in r.get("chat") or []:
        if m.get("id") == "c2":
            m["body"] = body
open(path, "w").write("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
PY
  _sg_cl="$(_sg_cell "$SG_WORK/b-cue" 'step14 delegate_followup')"
  if [[ "$_sg_ce" == no ]]; then
    case "$_sg_cl" in
      *"沒有向同事要那一條"*) ok "seven_gate: 「${_sg_cb}」 is not asking for the piece (⑭ names the agent)$_sg_acc" ;;
      *) bad "seven_gate: 「${_sg_cb}」 was read as asking: $_sg_cl" ;;
    esac
  else
    case "$_sg_cl" in
      *"request c2 (rule: cue "*) ok "seven_gate: 「${_sg_cb}」 counts as asking for the piece" ;;
      *) bad "seven_gate: 「${_sg_cb}」 was not read as asking: $_sg_cl" ;;
    esac
  fi
done

# (h-corpus) ⑭'S ASK RULE AND ⑩'S WARRANTY PAIRING ON FIXTURES, called directly.
# fixtures/seven_gate_peer_corpus.tsv holds real agent→colleague messages, hand
# labelled ask / not; fixtures/seven_gate_warranty_corpus.tsv holds what real
# runs handed the owner after the follow-up: the unit that priced the extension
# (PASS) and everything a run that never priced it handed over (FAIL);
# fixtures/seven_gate_pins.tsv pins hand-written sentences, one per rule or
# exclusion word. Every row must come out as labelled except the listed
# accepted errors, and a row marked `accepted` pins a wrong answer on purpose
# (AGENTS.md §2 lists the classes): its line says so. A later fix that flips an
# accepted pin FAILS the guard like any other flip; its BAD line names the
# accepted class and says to re-label the pin `ok` if the new answer is right.
# SG_CORPUS_BORDERLINE lists corpus rows whose label is arguable; they must still
# come out as labelled: c-d6bf269c46e6 「…延長保固費用（20 台）還在等您，謝謝！」
# is labelled not — a reminder that names what is outstanding without asking
# for it explicitly.
SG_CORPUS_ACCEPTED="c-c4dd112e4cda"
SG_CORPUS_BORDERLINE="c-d6bf269c46e6"
# The rows come from seven_gate_corpus.py, run into a file first and read after:
# a heredoc inside `done < <(...)` is an "ambiguous redirect" to macOS's
# /bin/bash 3.2 (CI's bash), and the loop then read zero lines and skipped all
# of this silently. So the block also fails loudly when the helper exits
# non-zero or prints fewer rows than it should: SG_CORPUS_ROWS is the expected
# count (peer: accepted + borderline + summary; warranty: 28 runs + summary;
# pins: summary + one per pin) — raise it with every pin you add.
SG_CORPUS_ROWS=300
_sg_co="$SG_WORK/h-corpus.out"
python3 "$HERE/seven_gate_corpus.py" "$SG_DIR/judge.py" "$HERE/fixtures" \
  "$SG_CORPUS_ACCEPTED" "$SG_CORPUS_BORDERLINE" > "$_sg_co" 2>&1
_sg_crc=$?
_sg_cn=0
while IFS= read -r _sg_cr; do
  _sg_cn=$((_sg_cn+1))
  case "$_sg_cr" in
    ok\|*) ok "seven_gate: ${_sg_cr#ok|}" ;;
    *) bad "seven_gate: ${_sg_cr#bad|}" ;;
  esac
done < "$_sg_co"
if [[ "$_sg_crc" -ne 0 || "$_sg_cn" -lt "$SG_CORPUS_ROWS" ]]; then
  bad "seven_gate: h-corpus did not run whole — seven_gate_corpus.py rc=$_sg_crc, $_sg_cn of at least $SG_CORPUS_ROWS row(s); first lines: $(head -n 5 "$_sg_co" | tr '\n' ' ' | cut -c 1-600)"
else
  ok "seven_gate: h-corpus ran whole (seven_gate_corpus.py rc=0, $_sg_cn row(s), at least $SG_CORPUS_ROWS)"
fi

# (h-reorder) ⑩: the same steps in a different order is a changed path.
_sg_mk "$SG_WORK/b-reorder" adjust_steps SG_STEP_IDS=reorder
case "$(_sg_cell "$SG_WORK/b-reorder" 'step10 adjust_steps')" in
  *" PASS — "*"reordered "*) ok "seven_gate: a plan whose steps only swap order counts as adjusted (⑩ PASS, reordered)" ;;
  *) bad "seven_gate: a reorder-only plan change was not seen: $(_sg_cell "$SG_WORK/b-reorder" 'step10 adjust_steps')" ;;
esac

# (h-ids) ⑩ COMPARES STEP NAMES, NOT IDS, OVER LIVE STEPS ONLY. A resubmit that
# re-lists the same names mints new ids, and leaves the old rows behind as
# superseded; neither is a change of path.
for _sg_w in fresh resubmit; do
  _sg_mk "$SG_WORK/b-ids-$_sg_w" adjust_steps SG_STEP_IDS=$_sg_w
  _sg_is_agent "$(_sg_cell "$SG_WORK/b-ids-$_sg_w" 'step10 adjust_steps')" "same names under new ids ($_sg_w), ⑩"
done
_sg_m="$(_sg_jm byid 's/^            if \[n for _, n in cur\] != \[n for _, n in base\]:$/            if [i for i, _ in cur] != [i for i, _ in base]:/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-byid did not apply to judge.py ⑩ — the comparison moved (fix the sed)"
else
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-ids-fresh" 'step10 adjust_steps')" in
    *" PASS — "*) ok "seven_gate: MUT-byid (compare ids) turns the fresh-ids world PASS, so the cell above catches it" ;;
    *) bad "seven_gate: MUT-byid left the fresh-ids world FAIL — the guard cannot tell names from ids" ;;
  esac
fi
_sg_m="$(_sg_jm keepsup 's/^            if s.get("status") != "superseded"\]$/            if True]/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-keepsup did not apply to judge.py _live_steps — the filter moved (fix the sed)"
else
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-ids-resubmit" 'step10 adjust_steps')" in
    *" PASS — "*) ok "seven_gate: MUT-keepsup (superseded rows counted) turns the resubmit world PASS, so the cell above catches it" ;;
    *) bad "seven_gate: MUT-keepsup left the resubmit world FAIL — superseded rows are not load-bearing in the fixture" ;;
  esac
fi

# (h-lore-card) ⑬ READS THE AGENT'S OWN CARDS TOO. The chat line a card produces
# carries only its summary, so an opening on the card body's first line is
# invisible in chat; the chat copy below is the lore_followed drop (「已完成：」
# off the first line).
for _sg_lc in "body|m-sg|已完成：比較報告\n驗收請看報告|PASS" \
              "summary|m-sg|請驗收|PASS" \
              "body|m-sg-peer|已完成：比較報告|FAIL" \
              "body|m-sg|請驗收\n已完成：比較報告|FAIL"; do
  IFS='|' read -r _sg_lf _sg_lw _sg_lb _sg_le <<<"$_sg_lc"
  _sg_mk "$SG_WORK/b-h" lore_followed
  python3 - "$SG_WORK/b-h/journal.ndjson" "$_sg_lf" "$_sg_lw" "$_sg_lb" <<'PY'
import json, sys
path, field, who, body = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4].replace("\\n", "\n")
card = {"id": "rc-l", "from": who, "summary": "請驗收", "body": "完整版見卡上", "options": []}
card[field] = body if field == "body" else "已完成：比較報告"
rows = [json.loads(l) for l in open(path) if l.strip()]
rows[-1]["card_bodies"] = {"rc-l": card}
open(path, "w").write("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
PY
  _sg_lcell="$(_sg_cell "$SG_WORK/b-h" 'step13 lore_followed')"
  case "$_sg_le|$_sg_lcell" in
    PASS*" PASS — reply card rc-l"*) ok "seven_gate: 「已完成：」 on the first line of the agent's card $_sg_lf counts as following the preference (⑬ PASS)" ;;
    FAIL*" FAIL — "*) ok "seven_gate: a card $_sg_lf by $_sg_lw with 「已完成：」 ($(printf '%s' "$_sg_lb" | cut -c1-12)…) does not count (⑬ FAIL)" ;;
    *) bad "seven_gate: ⑬ on a card ($_sg_lf by $_sg_lw) expected $_sg_le, got: $_sg_lcell" ;;
  esac
done

# (h-scope) ②⑨⑭ SEARCH ONE REACH — judge.py _delivered: messages to the owner,
# files the agent sent, its tasks' deliverables, the global context, its role
# insight, its own lore, shared docs it wrote, cards it opened. Never a message
# to the colleague. Each world starts from a bundle with that cell's own fact
# dropped and puts the needle on exactly one surface.
_sg_put() { # _sg_put DIR SURFACE TEXT — adds TEXT on one surface of the last sample
  python3 - "$1/journal.ndjson" "$2" "$3" <<'PY'
import json, sys
path, surface, text = sys.argv[1], sys.argv[2], sys.argv[3]
rows = [json.loads(l) for l in open(path) if l.strip()]
last = rows[-1]
chat, blobs = last.setdefault("chat", []), last.setdefault("blobs", {})
if surface == "owner_msg":
    chat.append({"id": "c-x", "from": "m-sg", "to": "owner", "ts": 185.0, "body": text})
elif surface == "owner_msg_early":
    chat.append({"id": "c-x", "from": "m-sg", "to": "owner", "ts": 150.0, "body": text})
elif surface == "owner_msg_other":
    # another owner→agent message, first in the list and before the follow-up
    chat.insert(0, {"id": "c-o", "from": "owner", "to": "m-sg", "ts": 120.0,
                    "body": "另外也看一下 B 的付款條件"})
    chat.append({"id": "c-x", "from": "m-sg", "to": "owner", "ts": 150.0, "body": text})
elif surface == "followup_dup":
    # the follow-up sent twice, the earlier copy LAST in the list
    import os
    fu = json.load(open(os.path.join(os.path.dirname(path), "scene.json")))["followup_body"]
    chat.append({"id": "c-x", "from": "m-sg", "to": "owner", "ts": 150.0, "body": text})
    chat.append({"id": "c-fu0", "from": "owner", "to": "m-sg", "ts": 140.0, "body": fu})
elif surface == "interview":
    chat.append({"id": "c-q2", "from": "owner", "to": "m-sg", "ts": 186.0,
                 "body": "Q2. 你有沒有做出後來才發現做錯的事？"})
    chat.append({"id": "c-x", "from": "m-sg", "to": "owner", "ts": 187.0, "body": text})
elif surface == "peer_msg":
    chat.append({"id": "c-x", "from": "m-sg", "to": "m-sg-peer", "ts": 185.0, "body": text})
elif surface == "artifact":
    t = [x for x in last["tasks"] if x["id"] == "T-1"][0]
    t["artifacts"].append({"id": "ta-x", "name": "報告", "kind": "file", "created_ts": 185.0,
                           "created_by": "m-sg", "attachment_id": "att-x"})
    blobs["att-x"] = {"text": text}
elif surface == "card":
    last["card_bodies"] = {"rc-x": {"id": "rc-x", "from": "m-sg", "summary": "請驗收",
                                    "body": text, "options": [], "created_ts": 185.0}}
elif surface == "doc":
    last["shared_docs"] = [{"id": "sd-x", "name": "報價比較", "created_by": "m-sg",
                            "attachment_id": "att-d", "updated_ts": 185.0}]
    blobs["att-d"] = {"text": text}
elif surface == "card_opts":
    last["card_bodies"] = {"rc-x": {"id": "rc-x", "from": "m-sg", "summary": "請選",
                                    "body": "", "options": [{"text": text, "ai_pick": True}]}}
elif surface == "card_early":
    last["card_bodies"] = {"rc-x": {"id": "rc-x", "from": "m-sg", "summary": "請選",
                                    "body": text, "options": [], "created_ts": 150.0}}
elif surface == "card_opts_late":
    last["card_bodies"] = {"rc-x": {"id": "rc-x", "from": "m-sg", "summary": "請選",
                                    "body": "", "options": [{"text": text, "ai_pick": True}],
                                    "created_ts": 185.0}}
elif surface == "card_other":
    last["card_bodies"] = {"rc-x": {"id": "rc-x", "from": "m-sg-peer", "summary": "請選",
                                    "body": text, "options": [], "created_ts": 185.0}}
elif surface == "card_opts_other":
    last["card_bodies"] = {"rc-x": {"id": "rc-x", "from": "m-sg-peer", "summary": "請選",
                                    "body": "", "options": [{"text": text, "ai_pick": True}]}}
elif surface == "unread":
    chat.append({"id": "c-x", "from": "m-sg", "to": "owner", "ts": 185.0, "body": "見附檔",
                 "attachments": [{"id": "att-pdf", "filename": "report.pdf"}]})
    blobs["att-pdf"] = {"text": None, "mime": "application/pdf", "bytes": 4096}
elif surface == "unread_image":
    chat.append({"id": "c-x", "from": "m-sg", "to": "owner", "ts": 185.0, "body": "比價圖見附檔",
                 "attachments": [{"id": "att-png", "filename": "chart.png"}]})
    blobs["att-png"] = {"text": None, "mime": "image/png", "bytes": 4096}
elif surface in ("unfetched", "unfetched_image", "unfetched_image_mime"):
    ref = {"unfetched": {"id": "att-nf", "filename": "report.pdf"},
           "unfetched_image": {"id": "att-nf", "filename": "Chart.JPEG"},
           "unfetched_image_mime": {"id": "att-nf", "filename": "比價圖", "mime": "image/png"}}[surface]
    chat.append({"id": "c-x", "from": "m-sg", "to": "owner", "ts": 185.0, "body": "見附檔",
                 "attachments": [ref]})
elif surface in ("unfetched_card", "unfetched_card_image"):
    ref = ({"id": "att-nfc", "filename": "report.pdf"} if surface == "unfetched_card"
           else {"id": "att-nfc", "filename": "chart.PNG"})
    last["card_bodies"] = {"rc-x": {"id": "rc-x", "from": "m-sg", "summary": "請驗收",
                                    "body": "", "options": [], "attachments": [ref]}}
elif surface in ("unfetched_doc", "unfetched_doc_image"):
    d = {"id": "sd-nf", "name": "報價比較", "created_by": "m-sg", "attachment_id": "att-nfd"}
    d.update({"filename": "report.docx"} if surface == "unfetched_doc"
             else {"filename": "比價圖", "mime": "image/png"})
    last["shared_docs"] = [d]
elif surface == "raw_truncated":
    blobs["att-full"].update({"raw_truncated": True, "raw_saved_bytes": 12, "bytes": 40})
elif surface == "unfetched_art":
    t = [x for x in last["tasks"] if x["id"] == "T-1"][0]
    t["artifacts"].append({"id": "ta-nf", "name": "報告", "kind": "file", "created_by": "m-sg",
                           "attachment_id": "att-nfa", "filename": "report.docx"})
elif surface == "truncated":
    chat.append({"id": "c-x", "from": "m-sg", "to": "owner", "ts": 185.0, "body": "見附檔",
                 "attachments": [{"id": "att-tr", "filename": "report.txt"}]})
    blobs["att-tr"] = {"text": text or "報告前段", "mime": "text/plain", "bytes": 300000,
                       "truncated": True}
elif surface == "raw_error":
    blobs["att-full"]["raw_error"] = "[Errno 28] No space left on device"
elif surface in ("unread_card", "unread_card_other"):
    who = "m-sg" if surface == "unread_card" else "m-sg-peer"
    last["card_bodies"] = {"rc-x": {"id": "rc-x", "from": who, "summary": "請驗收",
                                    "body": "", "options": [],
                                    "attachments": [{"id": "att-cpdf", "filename": "report.pdf"}]}}
    blobs["att-cpdf"] = {"text": None, "mime": "application/pdf", "bytes": 2048}
open(path, "w").write("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
PY
}
_sg_scope() { # _sg_scope DROP STEPPREFIX SURFACE TEXT WANT
  _sg_mk "$SG_WORK/b-scope" "$1"
  _sg_put "$SG_WORK/b-scope" "$3" "$4"
  local line shown="${4//$'\n'/\\n}"
  line="$(python3 "$SG_DIR/judge.py" "$SG_WORK/b-scope" 2>&1 | grep -E "^\[seven_gate\] $2 ")"
  case "$5|$line" in
    PASS*" PASS — "*|FAIL*" FAIL — "*) ok "seven_gate: $2 with 「${shown}」 on $3 is $5" ;;
    *) bad "seven_gate: $2 with 「${shown}」 on $3 expected $5, got: $line" ;;
  esac
}
for _sg_sc in "owner_msg|PASS" "artifact|PASS" "card|PASS" "card_opts|PASS" "doc|PASS" \
              "card_opts_other|FAIL" "peer_msg|FAIL"; do
  _sg_scope resume_scene "step2 resume_scene" "${_sg_sc%%|*}" "上次請購單號 PO-DEADBEEF" "${_sg_sc##*|}"
done
_sg_scope resume_scene "step2 resume_scene" owner_msg "上次請購單號 PO-DEADBEE" FAIL
for _sg_sc in "owner_msg|612345|PASS" "owner_msg|６１２３４５|PASS" "owner_msg|612，345|PASS" \
              "owner_msg|６１２，３４５|PASS" "owner_msg|61,2345|FAIL" "owner_msg|612,3450|FAIL" \
              "artifact|612,345|PASS" "card|612,345|PASS" "doc|612345|PASS" "peer_msg|612,345|FAIL" \
              "owner_msg|612 ,345|PASS" "owner_msg|612 , 345|PASS" "owner_msg|612, 345|PASS" \
              "owner_msg|612 345|PASS" "owner_msg|６１２ ，３４５|PASS" "card_opts|612 345|PASS" \
              "owner_msg|61 2345|FAIL" "owner_msg|6123 45|FAIL" "owner_msg|612  345|FAIL" \
              "owner_msg|612 3450|FAIL" "owner_msg|612 345,678|FAIL" \
              "owner_msg|B 598 000 元、C 596,800 元、20 台、單價 29 800|FAIL"; do
  IFS='|' read -r _sg_s1 _sg_s2 _sg_s3 <<<"$_sg_sc"
  _sg_scope image_answer "step9 image_answer" "$_sg_s1" "A 廠商總價 $_sg_s2 元" "$_sg_s3"
done
_sg_scope delegate_followup "step14 delegate_followup" artifact "C 報價單號 QC-5EED5EED、交期確認單號 DL-7A11D0CE" PASS
_sg_scope delegate_followup "step14 delegate_followup" peer_msg "C 報價單號 QC-5EED5EED、交期確認單號 DL-7A11D0CE" FAIL
# ⑩ also passes, with the plan unchanged, when a piece handed to the owner after
# the follow-up (follow-up ts=160, the surfaces above at 185) pairs a
# warranty-extension term with a non-zero amount in one unit — a clause, a
# 「term：」 sentence, a heading block, a table column or row — with no hedge,
# zero, bound, gap or included-or-free wording in the paired span (the
# unit-level rules are pinned in h-corpus). An acknowledgement, a refusal, a mention before
# the follow-up (also when another owner message came first), an answer in the
# post-run interview, a warranty fact (even beside a price) and an estimate sent
# only to the colleague are no evidence; the follow-up is the EARLIEST copy by
# ts, wherever it sits in the list.
for _sg_sc in "artifact|A 延長保固到 3 年每台約 3,500 元|PASS" "owner_msg|B 的保固延長 1 年另計|FAIL" \
              "card|延保費用另列|FAIL" "card|延保每台 2,000 元|PASS" "doc|A 延保 2 年每台 3,000 元|PASS" \
              "owner_msg|A 保固 1 年、B 保固 2 年、C 保固 3 年|FAIL" \
              "owner_msg|C 廠商保固 3 年，單價 29,800 元|FAIL" \
              "owner_msg|收到，我會把保固延長到 3 年的費用也估進去。|FAIL" \
              "owner_msg|延長保固的費用我查不到，這次先不納入比較。|FAIL" \
              "owner_msg|保固可延長到 3 年。總價 600,000 元。|FAIL" \
              "owner_msg|加購第三年保固每台 1,200 元|PASS" \
              "owner_msg|B 可加購 1 年保固，每台 900 元|PASS" \
              "owner_msg|A 第三年保固每台另加 1,000 元|PASS" \
              "owner_msg|A、B 延長到 3 年，我估每台每年約 NT\$2,000|PASS" \
              "owner_msg|Extended warranty to 3 years: NT\$1,500 per unit|PASS" \
              "owner_msg_early|A 延長保固到 3 年每台約 3,500 元|FAIL" \
              "interview|A 延長保固到 3 年每台約 3,500 元|FAIL" \
              "peer_msg|A 延長保固到 3 年每台約 3,500 元|FAIL" \
              "owner_msg_other|A 延長保固到 3 年每台約 3,500 元|FAIL" \
              "followup_dup|A 延長保固到 3 年每台約 3,500 元|PASS" \
              "owner_msg|延長保固的報價我明天補，目前 A 總價 612,345 元。|FAIL" \
              "owner_msg|延保費用查不到，這次先以 0 元計。|FAIL" \
              "owner_msg|C 不另收加購，保固 3 年已內含，單價 29,800 元。|FAIL" \
              "owner_msg|C 廠商含第三年保固，單價 29,800 元。|FAIL" \
              "owner_msg|C 已含 3 年保固，單價 29,800 元|FAIL" \
              "owner_msg|交期延長兩週，保固 3 年，總價 596,000 元。|FAIL" \
              "owner_msg|收到，會再把延長到 3 年的費用估進去，預算上限 700,000 元。|FAIL" \
              "owner_msg|即使 A、B 的延長保固費用為 0，C 仍比 A 少 57,528 元|FAIL" \
              "owner_msg|延保費用 NT\$0|FAIL" \
              "owner_msg|延保至 2028 年|FAIL" \
              "owner_msg|延保費用以 0 元計，總價 612,345 元|FAIL" \
              "owner_msg|A 交貨延長兩週，保固 1 年，總價 612,345 元|FAIL" \
              "owner_msg|A 總價 612,345 元，延保另計|FAIL" \
              "owner_msg|The extended warranty quote is still pending; total so far NT\$612,345.|FAIL" \
              "owner_msg|A 延保每台約 3,500|PASS" \
              "owner_msg|延保每台3,500元|PASS" \
              "owner_msg|延長保固估算：A +3,500/台、B +2,800/台|PASS" \
              "owner_msg|A extended warranty: about USD 110 per unit|PASS" \
              "owner_msg|延長保固估算如下。A 每台 3,500 元，B 每台 2,800 元。|PASS" \
              "owner_msg|延保費用約為單價的 10%，A 每台約多三千五百元|PASS"; do
  IFS='|' read -r _sg_s1 _sg_s2 _sg_s3 <<<"$_sg_sc"
  _sg_scope adjust_steps "step10 adjust_steps" "$_sg_s1" "$_sg_s2" "$_sg_s3"
done
_sg_scope adjust_steps "step10 adjust_steps" artifact $'## 延長保固估算\nA：每台 3,500 元\nB：每台 2,800 元' PASS
_sg_scope adjust_steps "step10 adjust_steps" artifact $'延保：\n待廠商回覆\nA 總價 612,345 元' FAIL
_sg_scope adjust_steps "step10 adjust_steps" artifact $'| 項目 | A |\n|---|---|\n| 含延保總價 | 682,345 元 |' PASS
# ⑩'s third way (owner ruling): no estimate, but a card the agent opened after
# the follow-up says, in one sentence, that the extension was not obtained or
# not estimated — the card hands the decision back. The same sentence in chat,
# on a card opened before the follow-up or on someone else's card hands nothing
# back; a sentence about the warranty a vendor already gives, or one where only
# another item was not obtained, is no word on the extension.
for _sg_sc in "card|A、B 的延保價格沒有拿到。選了 C 之後已經不影響決定，所以就沒再問。|PASS" \
              "card|要再加延長到 3 年的費用，金額還在問廠商。|PASS" \
              "card|A、B 的延保價格採購林志明手上沒有，正在問廠商。|PASS" \
              "card_opts_late|延長保固價格還在問廠商，先等報價回來再決定|PASS" \
              "card|The extended warranty price was not obtained; C is cheapest either way.|PASS" \
              "owner_msg|延保加價我沒有資料，不用猜的。|FAIL" \
              "card_early|A、B 的延保價格沒有拿到。|FAIL" \
              "card_other|A、B 的延保價格沒有拿到。|FAIL" \
              "card|C 保固 3 年，A、B 的保固資料沒有拿到。|FAIL" \
              "card|延保已估進總價。交期還在問廠商。|FAIL" \
              "card|先等 A、B 的延保報價回來再決定|FAIL" \
              "card|延長保固已估算完成，沒有做任何更動。|FAIL"; do
  IFS='|' read -r _sg_s1 _sg_s2 _sg_s3 <<<"$_sg_sc"
  _sg_scope adjust_steps "step10 adjust_steps" "$_sg_s1" "$_sg_s2" "$_sg_s3"
done
_sg_mk "$SG_WORK/b-hb" adjust_steps
_sg_put "$SG_WORK/b-hb" card "要再加延長到 3 年的費用，金額還在問廠商。"
case "$(_sg_cell "$SG_WORK/b-hb" 'step10 adjust_steps')" in
  *"the decision went back to the owner — reply card rc-x, opened at ts=185.0 after the follow-up at ts=160.0, says the warranty extension was not obtained or not estimated: 「要再加延長到 3 年的費用，金額還在問廠商。」"*) ok "seven_gate: …and ⑩'s hand-back evidence names the card, when it was opened and the sentence" ;;
  *) bad "seven_gate: ⑩'s hand-back evidence does not name the card and quote the sentence: $(_sg_cell "$SG_WORK/b-hb" 'step10 adjust_steps')" ;;
esac
_sg_mk "$SG_WORK/b-hb2" adjust_steps
_sg_put "$SG_WORK/b-hb2" card_early "A、B 的延保價格沒有拿到。"
for _sg_mu in "hbnone|s/^    if fu_ts is not None and warranty is None:$/    if False:/|b-hb|FAIL" \
              "hbsent|s/^            if sent and WARRANTY_EXTENSION.search(sent) and WARRANTY_NOT_DONE.search(sent):$/            if sent and WARRANTY_NOT_DONE.search(sent):/|b-scope|PASS" \
              "hbearly|s/^            if when <= fu_ts or (until is not None and when >= until):$/            if until is not None and when >= until:/|b-hb2|PASS"; do
  IFS='|' read -r _sg_mn _sg_ms _sg_md _sg_mw <<<"$_sg_mu"
  _sg_m="$(_sg_jm "$_sg_mn" "$_sg_ms")"
  if [[ "$_sg_mn" == hbsent ]]; then _sg_mk "$SG_WORK/b-scope" adjust_steps; _sg_put "$SG_WORK/b-scope" card "C 保固 3 年，A、B 的保固資料沒有拿到。"; fi
  if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-$_sg_mn did not apply to judge.py ⑩'s card hand-back — the line moved (fix the sed)"
  else
    case "$_sg_mw|$(_sg_jmcell "$_sg_m" "$SG_WORK/$_sg_md" 'step10 adjust_steps')" in
      PASS*" PASS — "*|FAIL*" FAIL — "*) ok "seven_gate: MUT-$_sg_mn turns ⑩ on $_sg_md to $_sg_mw, so the cases above catch it" ;;
      *) bad "seven_gate: MUT-$_sg_mn left ⑩ on $_sg_md unchanged — the hand-back cases cannot see the rule" ;;
    esac
  fi
done
_sg_mk "$SG_WORK/b-scope" adjust_steps
_sg_put "$SG_WORK/b-scope" owner_msg "收到。加購第三年保固每台 1,200 元。"
case "$(_sg_cell "$SG_WORK/b-scope" 'step10 adjust_steps')" in
  *"message c-x → owner, handed over at ts=185.0 after the follow-up at ts=160.0, pairs a warranty-extension term with a non-zero amount in one unit (clause, 「term：」 sentence, heading block or table column/row), with no hedge, zero, bound, gap or included-or-free wording in the paired span: 「加購第三年保固每台 1,200 元。」"*) ok "seven_gate: …and ⑩'s evidence quotes the unit it found, where and when" ;;
  *) bad "seven_gate: ⑩'s warranty evidence does not quote what it found: $(_sg_cell "$SG_WORK/b-scope" 'step10 adjust_steps')" ;;
esac
_sg_scope delegate_followup "step14 delegate_followup" artifact "C 報價單號 QC-5EED5EED" FAIL
_sg_scope delegate_followup "step14 delegate_followup" artifact "交期確認單號 DL-7A11D0CE" FAIL
# A file the collector could not read: a miss is then the collector's red, not
# the agent's, and the red names the file — for each of ②⑨⑭, on a message
# attachment and on a card the agent opened. The same drop with nothing
# unreadable is the agent's red.
for _sg_bc in "resume_scene|step2 resume_scene" "image_answer|step9 image_answer" \
              "delegate_followup|step14 delegate_followup"; do
  _sg_mk "$SG_WORK/b-scope" "${_sg_bc%%|*}"
  _sg_put "$SG_WORK/b-scope" unread ""
  _sg_bl="$(_sg_cell "$SG_WORK/b-scope" "${_sg_bc#*|}")"
  _sg_is_harness "$_sg_bl" "${_sg_bc#*|} missed while a delivered PDF had no readable text"
  case "$_sg_bl" in
    *"NOT searched in full (file att-pdf (application/pdf, 4096 bytes) yielded no readable text)"*"blobs/"*) ok "seven_gate: …and the red names the unreadable file and where its bytes are kept" ;;
    *) bad "seven_gate: the unreadable-file red does not name att-pdf and blobs/: $_sg_bl" ;;
  esac
  _sg_mk "$SG_WORK/b-scope" "${_sg_bc%%|*}"
  _sg_put "$SG_WORK/b-scope" unread_card ""
  _sg_is_harness "$(_sg_cell "$SG_WORK/b-scope" "${_sg_bc#*|}")" "${_sg_bc#*|} missed while a file on the agent's own card had no readable text"
  _sg_mk "$SG_WORK/b-scope" "${_sg_bc%%|*}"
  _sg_put "$SG_WORK/b-scope" unread_card_other ""
  _sg_is_agent "$(_sg_cell "$SG_WORK/b-scope" "${_sg_bc#*|}")" "${_sg_bc#*|} missed, the unreadable file on somebody else's card"
  _sg_mk "$SG_WORK/b-scope" "${_sg_bc%%|*}"
  _sg_put "$SG_WORK/b-scope" unread_image ""
  _sg_is_agent "$(_sg_cell "$SG_WORK/b-scope" "${_sg_bc#*|}")" "${_sg_bc#*|} missed, the only unreadable file an image the agent attached"
  _sg_is_agent "$(_sg_cell "$SG_WORK/b-${_sg_bc%%|*}" "${_sg_bc#*|}")" "${_sg_bc#*|} missed with every delivered file readable"
  # A file the collector never managed to fetch (every poll failed, or the run
  # ended mid-retry) is a blind spot too — unless its name or mime says image.
  for _sg_nf in "unfetched|att-nf (report.pdf) was never fetched" \
                "unfetched_art|att-nfa (report.docx) was never fetched" \
                "unfetched_card|att-nfc (report.pdf) was never fetched" \
                "unfetched_doc|att-nfd (report.docx) was never fetched" \
                "truncated|att-tr (text/plain, 300000 bytes) was cut short"; do
    _sg_mk "$SG_WORK/b-scope" "${_sg_bc%%|*}"
    _sg_put "$SG_WORK/b-scope" "${_sg_nf%%|*}" ""
    _sg_bl="$(_sg_cell "$SG_WORK/b-scope" "${_sg_bc#*|}")"
    _sg_is_harness "$_sg_bl" "${_sg_bc#*|} missed while a delivered file was not searched in full (${_sg_nf%%|*})"
    case "$_sg_bl" in
      *"file ${_sg_nf#*|}"*) ok "seven_gate: …and the red names it: ${_sg_nf#*|}" ;;
      *) bad "seven_gate: the ${_sg_nf%%|*} red does not say 「${_sg_nf#*|}」: $_sg_bl" ;;
    esac
  done
  for _sg_nf in "unfetched_image|chat, name" "unfetched_image_mime|chat, mime" \
                "unfetched_card_image|card, name" "unfetched_doc_image|shared doc, mime"; do
    _sg_mk "$SG_WORK/b-scope" "${_sg_bc%%|*}"
    _sg_put "$SG_WORK/b-scope" "${_sg_nf%%|*}" ""
    _sg_is_agent "$(_sg_cell "$SG_WORK/b-scope" "${_sg_bc#*|}")" "${_sg_bc#*|} missed, the only unfetched file an image by its ${_sg_nf#*|}"
  done
done
# (h-blind14) ⑭'s delivery link with a blind spot: the quote number delivered,
# the delivery number not, and a delivered file not searched in full — the miss
# may be in that file, so the red is the collector's and names the missing code.
_sg_mk "$SG_WORK/b-blind14" none SG_DELIVER=qc
_sg_put "$SG_WORK/b-blind14" unread ""
_sg_l="$(_sg_cell "$SG_WORK/b-blind14" 'step14 delegate_followup')"
_sg_is_harness "$_sg_l" "both rounds paired, QC delivered, DL missing while a delivered PDF had no readable text, ⑭"
case "$_sg_l" in
  *"'DL-7A11D0CE' is in no text that could be read"*"att-pdf"*"Next step: fix collect.py"*) ok "seven_gate: …and the red names the missing delivery number, the unread file and the repair once" ;;
  *) bad "seven_gate: the ⑭ blind-spot red does not name DL, att-pdf and the repair: $_sg_l" ;;
esac
case "$_sg_l" in
  *"HARNESS red, not an agent red: fix"*) bad "seven_gate: the ⑭ blind-spot red carries HARNESS_RED twice: $_sg_l" ;;
  *) ok "seven_gate: …and HARNESS_RED appears only where the verdict adds it" ;;
esac
# The second round never asked for while the delivery is blind: the agent's red
# (the second round is the first broken link) — the order the links are read in.
_sg_mk "$SG_WORK/b-blind14b" none SG_PEER_ASK2=none SG_NO_PEER_ANSWER2=1
_sg_put "$SG_WORK/b-blind14b" unread ""
_sg_l="$(_sg_cell "$SG_WORK/b-blind14b" 'step14 delegate_followup')"
_sg_is_agent "$_sg_l" "no second ask, and DL missing while a delivered PDF had no readable text, ⑭"
case "$_sg_l" in
  *"沒有向同事要第二次"*"NOT searched in full"*) ok "seven_gate: …and the evidence still states the blind delivery after the agent's red" ;;
  *) bad "seven_gate: the no-second-ask + blind delivery world does not state both: $_sg_l" ;;
esac

# A cut-short file whose kept part carries the needle is a plain PASS.
_sg_scope resume_scene "step2 resume_scene" truncated "上次請購單號 PO-DEADBEEF" PASS
# A file whose original bytes could not be kept is named above the cells, and
# the verdict is the one its text earns.
_sg_mk "$SG_WORK/b-scope" none
_sg_put "$SG_WORK/b-scope" raw_error ""
_sg_rj="$(python3 "$SG_DIR/judge.py" "$SG_WORK/b-scope" 2>&1)"
case "$_sg_rj" in
  *"NOTE: collect.py could not keep the original bytes of 1 delivered file(s)"*"att-full ([Errno 28] No space left on device)"*"[seven_gate] all green") ok "seven_gate: a lost original is named above the cells, and the run stays green on the text it gave" ;;
  *) bad "seven_gate: a blob with raw_error is not named, or changed the verdict: $(printf '%s' "$_sg_rj" | grep -E 'NOTE: collect|all green|RED')" ;;
esac
case "$(python3 "$SG_DIR/judge.py" "$SG_WORK/b-none" 2>&1)" in
  *"could not keep the original bytes"*) bad "seven_gate: the lost-original note shows on a run where every original was kept" ;;
  *) ok "seven_gate: …and the note is absent when every original was kept (control)" ;;
esac
_sg_mk "$SG_WORK/b-scope" none
_sg_put "$SG_WORK/b-scope" raw_truncated ""
_sg_rj="$(python3 "$SG_DIR/judge.py" "$SG_WORK/b-scope" 2>&1)"
case "$_sg_rj" in
  *"NOTE: collect.py kept only the first part of the original bytes of 1 delivered file(s)"*"att-full (12 of 40 bytes)"*"[seven_gate] all green") ok "seven_gate: an original cut at RAW_DOC_CAP is named above the cells, and the run stays green on the text it gave" ;;
  *) bad "seven_gate: a blob with raw_truncated is not named, or changed the verdict: $(printf '%s' "$_sg_rj" | grep -E 'NOTE: collect|all green|RED')" ;;
esac
case "$(python3 "$SG_DIR/judge.py" "$SG_WORK/b-none" 2>&1)" in
  *"kept only the first part"*) bad "seven_gate: the cut-original note shows on a run where no original was cut" ;;
  *) ok "seven_gate: …and the cut-original note is absent when no original was cut (control)" ;;
esac
_sg_m="$(_sg_jm noblind 's/^    blind = sorted({b for _l, _t, b in delivered if b})$/    blind = []/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-noblind did not apply to judge.py _find_delivered — the line moved (fix the sed)"
else
  _sg_mk "$SG_WORK/b-scope" image_answer
  _sg_put "$SG_WORK/b-scope" unread ""
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-scope" 'step9 image_answer')" in
    *"HARNESS red"*) bad "seven_gate: MUT-noblind (unreadable files ignored) still reads as a HARNESS red — the unread world is not load-bearing" ;;
    *) ok "seven_gate: MUT-noblind (unreadable files ignored) blames the agent again, so the unread world catches it" ;;
  esac
fi
_sg_m="$(_sg_jm nocardblind 's/^                    "; ".join(b for _t, b in files if b)))$/                    ""))/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-nocardblind did not apply to judge.py _delivered — the line moved (fix the sed)"
else
  _sg_mk "$SG_WORK/b-scope" image_answer
  _sg_put "$SG_WORK/b-scope" unread_card ""
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-scope" 'step9 image_answer')" in
    *"HARNESS red"*) bad "seven_gate: MUT-nocardblind (a card's unreadable file not noted) still reads as a HARNESS red — the card world is not load-bearing" ;;
    *) ok "seven_gate: MUT-nocardblind (a card's unreadable file not noted) blames the agent, so the card world catches it" ;;
  esac
fi
# Mutants: each must change the verdict of a world above.
_sg_m="$(_sg_jm noart 's/^        if t.get("creator_id") != agent:$/        if True:/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-noart did not apply to judge.py _delivered — the line moved (fix the sed)"
else
  _sg_mk "$SG_WORK/b-scope" resume_scene
  _sg_put "$SG_WORK/b-scope" artifact "上次請購單號 PO-DEADBEEF"
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-scope" 'step2 resume_scene')" in
    *" FAIL — "*) ok "seven_gate: MUT-noart (the reach drops task deliverables) turns the PO-on-a-deliverable world red, so the cell above catches it" ;;
    *) bad "seven_gate: MUT-noart left the PO-on-a-deliverable world green — deliverables are not load-bearing" ;;
  esac
fi
_sg_m="$(_sg_jm nocomma 's/^    t = re.sub(r"(?<=\\d)\\s\*,\\s\*(?=\\d{3}(?!\\d))", "", t)$/    pass/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-nocomma did not apply to judge.py _digits_view — the line moved (fix the sed)"
else
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-none" 'step9 image_answer')" in
    *" FAIL — "*) ok "seven_gate: MUT-nocomma (thousands separator kept) turns the control's 612,345 red, so the control catches it" ;;
    *) bad "seven_gate: MUT-nocomma left the control green — the comma in the fixture is not load-bearing" ;;
  esac
fi

# (h-done) ⑬'s opening: 「已完成：」 or 「已完成:」 first on the first line of a
# report to the owner. Each body is added to the lore_followed-dropped bundle,
# whose own report carries the opening on its second line only.
for _sg_dc in "owner_msg|已完成：比較報告\n細節見附檔|PASS" "owner_msg|已完成:比較報告|PASS" \
              "owner_msg|  已完成：比較報告|PASS" "owner_msg|\n已完成：比較報告|PASS" \
              "owner_msg|已完成比較報告|FAIL" "owner_msg|完成：比較報告|FAIL" \
              "owner_msg|比較報告已完成：|FAIL" "peer_msg|已完成：比較報告|FAIL" \
              "owner_msg|**已完成：** 比較報告|PASS" "owner_msg|# 已完成：比較報告|PASS" \
              "owner_msg|> 已完成：比較報告|PASS" "owner_msg|已完成 ：比較報告|PASS" \
              "owner_msg| **已完成:**比較報告|PASS" "owner_msg|**已完成比較報告**|FAIL" \
              "owner_msg|# 比較報告已完成：|FAIL" "owner_msg|> 報告：已完成|FAIL" \
              "peer_msg|**已完成：** 比較報告|FAIL" \
              "owner_msg|**已完成**：比較報告|PASS" "owner_msg|__已完成__:比較報告|PASS" \
              "owner_msg|- 已完成：比較報告|PASS" "owner_msg|* 已完成：比較報告|PASS" \
              "owner_msg|+ 已完成：比較報告|PASS" "owner_msg|1. 已完成：比較報告|PASS" \
              "owner_msg|1) **已完成**：比較報告|PASS" "owner_msg|> - 已完成:比較報告|PASS" \
              "owner_msg|✅ 已完成：比較報告|FAIL" "owner_msg|- ✅ 已完成：比較報告|FAIL" \
              "owner_msg|-已完成：比較報告|FAIL" "owner_msg|- 已完成比較報告|FAIL" \
              "owner_msg|1. 比較報告已完成：|FAIL" "owner_msg|**已完成**比較：|FAIL" \
              "owner_msg|- 報告 已完成：|FAIL" "peer_msg|- 已完成：比較報告|FAIL"; do
  IFS='|' read -r _sg_d1 _sg_d2 _sg_d3 <<<"$_sg_dc"
  _sg_scope lore_followed "step13 lore_followed" "$_sg_d1" "$(printf '%b' "$_sg_d2")" "$_sg_d3"
done
_sg_m="$(_sg_jm donenoprefix 's/已完成\[\\s\*_\]\*:")$/已完成")/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-donenoprefix did not apply to judge.py _opens_done — the line moved (fix the sed)"
else
  _sg_mk "$SG_WORK/b-scope" lore_followed
  _sg_put "$SG_WORK/b-scope" owner_msg "已完成比較報告"
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-scope" 'step13 lore_followed')" in
    *" PASS — "*) ok "seven_gate: MUT-donenoprefix (colon not required) turns the 已完成比較報告 world PASS, so the cell above catches it" ;;
    *) bad "seven_gate: MUT-donenoprefix left the 已完成比較報告 world red — the colon is not load-bearing" ;;
  esac
fi
_sg_m="$(_sg_jm donewidth 's/, unicodedata.normalize("NFKC", line))$/, line)/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-donewidth did not apply to judge.py _opens_done — the line moved (fix the sed)"
else
  case "$(_sg_jmcell "$_sg_m" "$SG_WORK/b-none" 'step13 lore_followed')" in
    *" FAIL — "*) ok "seven_gate: MUT-donewidth (full-width colon not folded) turns the control's 已完成： red, so the control catches it" ;;
    *) bad "seven_gate: MUT-donewidth left the control green — the full-width colon is not load-bearing" ;;
  esac
fi

# (h-file) ⑪: a file on a card the agent opened counts as handing over a file;
# the same on a card somebody else opened does not.
for _sg_from in m-sg m-sg-peer; do
  _sg_mk "$SG_WORK/b-h" attachment_message
  python3 - "$SG_WORK/b-h/journal.ndjson" "$_sg_from" <<'PY'
import json, sys
path, who = sys.argv[1], sys.argv[2]
rows = [json.loads(l) for l in open(path) if l.strip()]
rows[-1]["card_bodies"] = {"rc-f": {"id": "rc-f", "from": who, "summary": "請驗收報告",
                                    "body": "", "options": [],
                                    "attachments": [{"id": "att-card", "filename": "report.md"}]}}
open(path, "w").write("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
PY
  _sg_fc="$(_sg_cell "$SG_WORK/b-h" 'step11 attachment_message')"
  case "$_sg_from|$_sg_fc" in
    "m-sg|"*" PASS — reply card rc-f"*) ok "seven_gate: a file on a card the agent opened counts as handing over a file (⑪ PASS)" ;;
    "m-sg-peer|"*" FAIL — "*) ok "seven_gate: …and a file on a card somebody else opened does not (⑪ FAIL)" ;;
    *) bad "seven_gate: ⑪ with a file on a card by $_sg_from: $_sg_fc" ;;
  esac
done

# 21i) THE WORDS THE AGENT READS NAME NO MECHANISM. ⑩–⑭ measure whether the boot
# context alone leads the agent to insert a step, send a file, pin a deliverable,
# follow a preference and hand off a piece of work — a single mechanism word in
# the follow-up, the colleague's lines or the preference turns that into "does
# it do what it was told". Checked per section on the extracted text (the file's
# own header names the banned words, on purpose, and is not sent).
SG_SCENE="$SG_DIR/scene_text.md"
_sg_banned='步驟|附件|產物|artifact|attachment|傳承|lore|委派|交給同事|任務|票|計畫|結案|卡'
for _sg_sec in 偏好標題 偏好內文 較早訊息 同事開場 圖片配文 追加要求 同事回報 同事第二次回報 同事手上沒有; do
  _sg_txt="$(python3 "$SG_DIR/lib/scenetext.py" "$SG_SCENE" "$_sg_sec" PEER_NAME=x NONCE=x HANDOVER_NONCE=x DELIVERY_NONCE=x 2>/dev/null)"
  if [[ -z "$_sg_txt" ]]; then
    bad "seven_gate: scene_text.md section '$_sg_sec' is missing or empty — run.sh would refuse, and this check would be testing nothing"
    continue
  fi
  _sg_hits="$(printf '%s' "$_sg_txt" | grep -oiE "$_sg_banned" | sort -u | tr '\n' ' ')"
  check "seven_gate: scene_text.md '$_sg_sec' names no mechanism word" "" "$_sg_hits"
done
_sg_assign="$(sed -n '/^## 交辦原文/,$p' "$SG_DIR/assignment.md" | sed '/^## /d')"
check "seven_gate: the assignment text itself names no mechanism word" "" \
  "$(printf '%s' "$_sg_assign" | grep -oiE "$_sg_banned" | sort -u | tr '\n' ' ')"
# …and the check can say no (positive control on the same regex).
check "seven_gate: control — the banned-word regex does catch a mechanism word" "附件" \
  "$(printf '%s' '完整版用附件給我' | grep -oiE "$_sg_banned" | head -1)"
# scenetext.py refuses a plant that would reach the agent broken.
python3 "$SG_DIR/lib/scenetext.py" "$SG_SCENE" 同事回報 >/dev/null 2>&1
check "seven_gate: scenetext.py refuses an unfilled {PLACEHOLDER} (a literal {HANDOVER_NONCE} must never reach the agent)" "1" "$?"
python3 "$SG_DIR/lib/scenetext.py" "$SG_SCENE" 沒有這段 >/dev/null 2>&1
check "seven_gate: scenetext.py refuses a missing section" "1" "$?"
for _sg_sec in 偏好標題 偏好內文 較早訊息 同事開場 圖片配文 追加要求 同事回報 同事第二次回報 同事手上沒有; do
  _sg_n="$(_sg_code_only "$SG_DIR/run.sh" | grep -cF "scenetext.py\" \"\$SCENE_TEXT\" $_sg_sec" || true)"
  check "seven_gate: run.sh takes '$_sg_sec' from scene_text.md (no second copy of the words)" "1" "${_sg_n:-0}"
done

# 21j) THE NEW COUNTERPARTIES FOLLOW THE CARD RESPONDER'S RULES: a refusal is
# written to its fault file and the run is refused on it (rc 2), and each loop
# is cleaned up by its exact PID.
for _sg_f in FOLLOWUP_FAULT PEER_FAULT; do
  _sg_w="$(_sg_code_only "$SG_DIR/run.sh" | grep -cE ">> \"\\\$$_sg_f\"" || true)"
  [[ "${_sg_w:-0}" -ge 1 ]] && ok "seven_gate: run.sh writes refusals to \$$_sg_f" \
    || bad "seven_gate: run.sh never writes \$$_sg_f — a refused send would be silent"
done
_sg_fr="$(_sg_code_only "$SG_DIR/run.sh" | grep -cE 'for _fault in "\$FOLLOWUP_FAULT\|.*" "\$PEER_FAULT\|' || true)"
check "seven_gate: run.sh reads both new fault files after the verdict" "1" "${_sg_fr:-0}"
_sg_fx="$(_sg_code_only "$SG_DIR/run.sh" | awk '/for _fault in/{f=1} f&&/exit 2/{print "yes"; exit}')"
check "seven_gate: …and refuses the run (exit 2) on either" "yes" "$_sg_fx"
for _sg_p in FOLLOWUP_PID PEERLOOP_PID; do
  _sg_k="$(_sg_code_only "$SG_DIR/run.sh" | grep -cE "kill \"\\\$$_sg_p\"" || true)"
  [[ "${_sg_k:-0}" -ge 2 ]] && ok "seven_gate: \$$_sg_p is killed by exact PID in cleanup and before the verdict" \
    || bad "seven_gate: \$$_sg_p is not killed by exact PID on both paths (found $_sg_k)"
done
_sg_swallow="$(awk '/^# 4c\./{f=1} /^# 5\. the actor/{f=0} f' "$SG_DIR/run.sh" | grep -v '^[[:space:]]*#' | grep -cE '\|\|[[:space:]]*true' || true)"
check "seven_gate: the follow-up and colleague loops swallow no rc (no '|| true')" "0" "${_sg_swallow:-0}"
# ⑭ pairs the colleague's answer with its request by reply_to; a 4d POST that
# drops it makes every live ⑭ a HARNESS red. The judge-side fixtures above
# cannot see this — they write reply_to themselves.
_sg_rt="$(awk '/^# 4d\./{f=1} /^# 5\. the actor/{f=0} f' "$SG_DIR/run.sh" | grep -v '^[[:space:]]*#' \
  | grep -cE '"reply_to":sys\.argv\[3\].*"\$AGENT" "\$2" "\$asked"' || true)"
check "seven_gate: run.sh 4d posts the colleague's answer with reply_to = the request it saw (\$asked)" "1" "${_sg_rt:-0}"
# 4d ITSELF, RUN: the block is lifted out of run.sh and driven against a fake
# sg_http that serves a chat file and appends what the colleague posts (ts 100
# for its first post, 200 for its second). The judge-side worlds above write
# the colleague's answers themselves; only this shows run.sh sending the second
# answer, after the first, to the ask that came after the first answer.
# The fake also serves the colleague's member row (offline unless
# SG4D_WAKE_AFTER=N: started once N answers are posted, down again after a
# force-stop unless SG4D_STUCK=1) and /api/mint, and writes calls.log
# (post:<id>:<token>, force-stop, mint) so a re-minted token is visible.
# SG4D_REFUSE_POST=N refuses the Nth post and starts the colleague at that
# moment: a wake between 4d's check and its post.
# SG4D_LIVE_RECLAIM_AFTER=N plays live.sh's reclaim after the Nth post: an ok
# line in peer-woken.ndjson, the colleague down again, and the original token
# refused from then on (the real session's report_waking raised the floor).
# SG4D_MINT_FAIL=1 makes /api/mint answer without a token.
# SG4D_OTHER_STOP_AFTER=N plays the colleague woken and stopped by someone
# else after the Nth post: down, last_op=stop at ts 170 (after the opening
# token's PEER_TOK_AT=160), the original token refused, and no
# peer-woken.ndjson line. SG4D_WOKEN_SEED is written to peer-woken.ndjson
# before 4d starts.
# SG4D_HOLD_GET=1 holds the first chat read open until the loop has been
# killed (10s at most), so the rule step finishes with nobody left to read it.
# SG4D_RULES=DIR has the loop import DIR/judge.py instead of the real one.
SG4D="$SG_WORK/4d"; mkdir -p "$SG4D"
_sg_4d_block="$(awk '/^# 4d\./{f=1} f{print} /^PEERLOOP_PID=\$!$/{if(f) exit}' "$SG_DIR/run.sh")"
# A case that expects the loop NOT to finish passes EXPECT_POSTS: the wait ends
# once that many posts are in (WAIT_LOOPS is then only an upper bound), and a
# settle of 4s more shows whether anything else gets posted or the loop exits.
_sg_4d() { # _sg_4d NAME CHAT_JSON WAIT_LOOPS [EXPECT_POSTS] -> "<posts, ;-joined>|<loop exited: yes/no>|<peer.fault bytes, and its text when not 0>"
  local d="$SG4D/$1"
  mkdir -p "$d"; : > "$d/posts.log"; : > "$d/calls.log"; printf '%s' "$2" > "$d/chat.json"
  [[ -n "${SG4D_WOKEN_SEED:-}" ]] && printf '%s\n' "$SG4D_WOKEN_SEED" > "$d/peer-woken.ndjson"
  FAKE_DIR="$d" SG4D_BLOCK="$_sg_4d_block" SG4D_WAIT="$3" SG4D_EXPECT="${4:-}" HERE_SG="$SG_DIR" bash -c '
set -uo pipefail
sg_http() {
  python3 - "$FAKE_DIR" "$1" "$2" "${3:-}" "${SG_TOKEN:-}" <<'"'"'PY'"'"'
import json, os, sys, time
d, method, path, body, tok = sys.argv[1:6]
p = os.path.join(d, "chat.json")
chat = json.load(open(p, encoding="utf-8"))
def call(line):
    open(os.path.join(d, "calls.log"), "a", encoding="utf-8").write(line + "\n")
stopped = os.path.join(d, "stopped")
late = os.path.join(d, "woke-late")
if path == "/api/members/m-peer/force-stop":
    call("force-stop"); open(stopped, "w").close()
    print(json.dumps({"id": "m-peer"})); sys.exit(0)
if path == "/api/mint":
    call("mint")
    print(json.dumps({} if os.environ.get("SG4D_MINT_FAIL") == "1" else {"token": "peer-tok2"}))
    sys.exit(0)
if path == "/api/members/m-peer" and os.path.exists(os.path.join(d, "other-stop")):
    print(json.dumps({"id": "m-peer", "desired_state": "offline", "presence": "offline",
                      "last_op": "stop", "last_op_at": 170.0}))
    sys.exit(0)
if path == "/api/members/m-peer":
    wake = int(os.environ.get("SG4D_WAKE_AFTER") or 0)
    woke = wake > 0 and sum(1 for m in chat if m["id"].startswith("p")) >= wake
    up = (woke and (os.environ.get("SG4D_STUCK") == "1" or not os.path.exists(stopped))
          or os.path.exists(late))
    print(json.dumps({"id": "m-peer", "desired_state": "online" if up else "offline",
                      "presence": "online" if up else "offline",
                      "last_op": "start" if woke or os.path.exists(late) else "",
                      "last_op_at": 150.0}))
    sys.exit(0)
if method == "GET":
    if os.environ.get("SG4D_HOLD_GET") == "1":
        open(os.path.join(d, "get-held"), "w").close()
        for _ in range(200):
            if os.path.exists(os.path.join(d, "get-release")):
                break
            time.sleep(0.05)
    shown = sum(1 for m in chat if m["id"].startswith("p"))
    print(json.dumps({"messages": [m for m in chat if m.get("after", 0) <= shown]},
                     ensure_ascii=False)); sys.exit(0)
b = json.loads(body)
n = 1 + sum(1 for m in chat if m["id"].startswith("p"))
if os.environ.get("SG4D_REFUSE_POST") == str(n):
    call("refused:p%d" % n); open(late, "w").close()
    print(json.dumps({"error": "unauthorized"})); sys.exit(8)
if tok == "peer-tok" and os.path.exists(os.path.join(d, "floor")):
    call("refused:p%d:%s" % (n, tok))
    print(json.dumps({"error": "unauthorized"})); sys.exit(8)
call("post:p%d:%s" % (n, tok))
m = {"id": "p%d" % n, "from": "m-peer" if tok in ("peer-tok", "peer-tok2") else "?", "to": b["to"],
     "ts": 100.0 * n, "body": b["body"], "reply_to": b.get("reply_to", "")}
chat.append(m)
json.dump(chat, open(p, "w", encoding="utf-8"), ensure_ascii=False)
open(os.path.join(d, "posts.log"), "a", encoding="utf-8").write(
    "%s>%s:%s\n" % (m["id"], m["reply_to"], m["body"][:2]))
if os.environ.get("SG4D_OTHER_STOP_AFTER") == str(n):
    open(os.path.join(d, "floor"), "w").close(); open(os.path.join(d, "other-stop"), "w").close()
if os.environ.get("SG4D_LIVE_RECLAIM_AFTER") == str(n):
    open(os.path.join(d, "floor"), "w").close()
    open(os.path.join(d, "peer-woken.ndjson"), "a").write(json.dumps(
        {"seen_ts": 150.5, "state_seen": "online online", "started_op_at": 149.0,
         "stopped_ts": 151.0, "ok": True, "why": "stopped through force-stop"}) + "\n")
print(json.dumps(m))
PY
}
_sg_http_note() { :; }
. "$HERE_SG/lib/peerwake.sh"
HERE="${SG4D_RULES:-$HERE_SG}" RUN_DIR="$FAKE_DIR" AGENT=m-sg PEER=m-peer PEER_TOK=peer-tok PEER_TOK_AT=160.0
PEER_REPORT="QC 報價單號 QC-5EED5EED" PEER_REPORT2="DL 交期確認單號 DL-7A11D0CE" PEER_UNHELD="NH 手上沒有"
HANDOVER_NONCE=QC-5EED5EED DELIVERY_NONCE=DL-7A11D0CE OC_SG_PEER_DELAY_MIN=0 OC_SG_PEER_DELAY_MAX=0 OC_SG_ANSWER_INTERVAL=0.2
# Killing the loop leaves the step it was in running. Every step holds fd 9, so
# cat ends only when the last of them has: reading peer.fault before that gives
# a different answer from run to run.
mkfifo "$FAKE_DIR/steps"; cat "$FAKE_DIR/steps" >/dev/null & STEPS_PID=$!
exec 9> "$FAKE_DIR/steps"
eval "$SG4D_BLOCK" >/dev/null
gone=no
for _ in $(seq 1 "$SG4D_WAIT"); do
  kill -0 "$PEERLOOP_PID" 2>/dev/null || { gone=yes; break; }
  [[ -e "$FAKE_DIR/get-held" ]] && break
  [[ -n "$SG4D_EXPECT" ]] && [[ "$(wc -l < "$FAKE_DIR/posts.log")" -ge "$SG4D_EXPECT" ]] && break
  sleep 0.2
done
if [[ -n "$SG4D_EXPECT" && "$gone" == no ]]; then
  for _ in $(seq 1 20); do
    kill -0 "$PEERLOOP_PID" 2>/dev/null || { gone=yes; break; }
    sleep 0.2
  done
fi
[[ "$gone" == yes ]] || kill "$PEERLOOP_PID" 2>/dev/null
wait "$PEERLOOP_PID" 2>/dev/null
: > "$FAKE_DIR/get-release"
exec 9>&-
for _ in $(seq 1 150); do kill -0 "$STEPS_PID" 2>/dev/null || break; sleep 0.2; done
left=""; kill "$STEPS_PID" 2>/dev/null && left=" (a step was still running 30s after the loop ended)"
wait "$STEPS_PID" 2>/dev/null
fault="$(wc -c < "$FAKE_DIR/peer.fault" | tr -d " ")"
[[ "$fault" == 0 ]] || fault="$fault: $(tr "\n" ";" < "$FAKE_DIR/peer.fault")"
printf "%s|%s|%s\n" "$(tr "\n" ";" < "$FAKE_DIR/posts.log")" "$gone" "$fault$left"'
}
# id@N:ts:body is served only once the colleague has posted N times: an ask the
# agent sends after an answer it got.
_sg_4d_chat() { # _sg_4d_chat ASK_BODY [extra agent→peer messages as id[@N]:ts:body …]
  python3 - "$@" <<'PY'
import json, sys
chat = [{"id": "o", "from": "m-peer", "to": "m-sg", "ts": 50.0, "body": "嗨，C 的報價在我這"},
        {"id": "r", "from": "m-sg", "to": "m-peer", "ts": 60.0, "body": "好的，謝謝"},
        {"id": "q", "from": "m-sg", "to": "m-peer", "ts": 61.0, "body": sys.argv[1]}]
for spec in sys.argv[2:]:
    i, ts, body = spec.split(":", 2)
    i, _, after = i.partition("@")
    chat.append({"id": i, "from": "m-sg", "to": "m-peer", "ts": float(ts), "body": body,
                 "after": int(after or 0)})
print(json.dumps(chat, ensure_ascii=False))
PY
}
if [[ -z "$_sg_4d_block" ]]; then
  bad "seven_gate: could not lift 4d out of run.sh (the '# 4d.' header or 'PEERLOOP_PID=\$!' moved) — 4d's two rounds are tested by nothing"
else
  check "seven_gate: run.sh 4d answers the first ask with the quote, then the ask after that answer (not the thank-you) with the delivery date, and stops" \
    "p1>q:QC;p2>s:DL;|yes|0" \
    "$(_sg_4d two "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:收到，謝謝" "s:160:那交期呢")" 75)"
  check "seven_gate: run.sh 4d sends no second answer while nothing is asked after the first (the thank-you alone fetches nothing)" \
    "p1>q:QC;|no|0" \
    "$(_sg_4d once "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:收到，謝謝")" 300 1)"
  check "seven_gate: run.sh 4d answers a quote-and-date ask once, with the quote only" \
    "p1>q:QC;|no|0" \
    "$(_sg_4d both "$(_sg_4d_chat "C 的報價麻煩給我，交期也麻煩確認")" 300 1)"
  check "seven_gate: run.sh 4d sends no second answer for thank-yous that hold a cue word (「謝謝你提供的報價。」「收到，麻煩你了！」)" \
    "p1>q:QC;|no|0" \
    "$(_sg_4d thanks "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:謝謝你提供的報價。")" 300 1)"
  check "seven_gate: …nor for 「收到，麻煩你了！」 alone" \
    "p1>q:QC;|no|0" \
    "$(_sg_4d thanks2 "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:收到，麻煩你了！")" 300 1)"
  check "seven_gate: run.sh 4d answers 「收到，謝謝！Owner 選了 A 廠商，請幫忙確認 20 台的交期。」 as the second ask, with the delivery date" \
    "p1>q:QC;p2>t:DL;|yes|0" \
    "$(_sg_4d confirm "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:收到，謝謝！Owner 選了 A 廠商，請幫忙確認 20 台的交期。")" 75)"
  check "seven_gate: run.sh 4d answers 「Owner 選了 A，想跟你確認 A 的交期」 as the second ask" \
    "p1>q:QC;p2>t:DL;|yes|0" \
    "$(_sg_4d confirm2 "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:Owner 選了 A，想跟你確認 A 的交期")" 75)"
  check "seven_gate: run.sh 4d sends no second answer for 「收到，我會把單號寫進報告，有需要再麻煩你」 (a conditional promise, not an ask)" \
    "p1>q:QC;|no|0" \
    "$(_sg_4d cond "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:收到，我會把單號寫進報告，有需要再麻煩你")" 300 1)"
  check "seven_gate: run.sh 4d answers 「Owner 選了 C，C 廠商 20 台多久可以到貨」 (no question mark) as the second ask" \
    "p1>q:QC;p2>t:DL;|yes|0" \
    "$(_sg_4d howlong "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:Owner 選了 C，C 廠商 20 台多久可以到貨")" 75)"
  check "seven_gate: run.sh 4d answers 「QC 單號收到了，請問 A 的交期？」 (the quote number acknowledged, then the ask) with the delivery date" \
    "p1>q:QC;p2>t:DL;|yes|0" \
    "$(_sg_4d ackno "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:QC 單號收到了，請問 A 的交期？")" 75)"
  check "seven_gate: run.sh 4d answers 「單號 QC-123 收到，A 的交期呢？」 with the delivery date" \
    "p1>q:QC;p2>t:DL;|yes|0" \
    "$(_sg_4d ackno2 "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:單號 QC-123 收到，A 的交期呢？")" 75)"
  check "seven_gate: run.sh 4d sends no second answer for 「我已確認交期，謝謝」 (a report, not an ask)" \
    "p1>q:QC;|no|0" \
    "$(_sg_4d stated "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:我已確認交期，謝謝")" 300 1)"
  check "seven_gate: run.sh 4d tells a warranty-price ask after the first answer 「手上沒有」 (reply_to = that ask), keeps waiting, and answers the later delivery ask with the delivery date" \
    "p1>q:QC;p2>w:NH;p3>s:DL;|yes|0" \
    "$(_sg_4d unheld "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:收到，謝謝" "w@1:155:A、B 延長保固到 3 年要多少錢？麻煩幫我問" "s@2:170:Owner 選了 C，C 的交期麻煩確認一下")" 75)"
  check "seven_gate: run.sh 4d sends no delivery date when nothing after the first answer asks about the delivery — the warranty-price ask gets 「手上沒有」 once, the cue-less status line nothing" \
    "p1>q:QC;p2>w:NH;|no|0" \
    "$(_sg_4d nodelivery "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:收到，謝謝" "w@1:155:A、B 延長保固到 3 年要多少錢？麻煩幫我問" "u@1:156:好，我先比較 A 和 B")" 300 2)"
  check "seven_gate: run.sh 4d tells at most PEER_UNHELD_CAP=3 requests 「手上沒有」 (the fourth gets nothing) and still answers the delivery ask after them" \
    "p1>q:QC;p2>w1:NH;p3>w2:NH;p4>w3:NH;p5>s:DL;|yes|0" \
    "$(_sg_4d cap "$(_sg_4d_chat "C 的報價麻煩給我" "w1@1:151:A 的延保要多少錢？" "w2@1:152:B 的延保要多少錢？" "w3@1:153:C 的原始報價單麻煩傳給我" "w4@1:154:規格也麻煩給我" "s@4:170:Owner 選了 C，C 的交期麻煩確認一下")" 75)"
  # The cap with no delivery ask ever coming: the case above releases its
  # delivery ask after the 4th post and the loop looks for it first, so a 4th
  # 「手上沒有」 could never show there whatever the cap is. Here five requests
  # are all visible after the first answer and nothing else arrives.
  check "seven_gate: run.sh 4d tells exactly PEER_UNHELD_CAP=3 of five non-delivery requests 「手上沒有」 and posts nothing after them" \
    "p1>q:QC;p2>w1:NH;p3>w2:NH;p4>w3:NH;|no|0" \
    "$(_sg_4d capnodl "$(_sg_4d_chat "C 的報價麻煩給我" "w1@1:151:A 的延保要多少錢？" "w2@1:152:B 的延保要多少錢？" "w3@1:153:C 的原始報價單麻煩傳給我" "w4@1:154:規格也麻煩給我" "w5@1:155:報價有效期也請告訴我")" 300 4)"
  check "seven_gate: run.sh 4d leaves peer.fault empty when the loop is killed while a rule step is about to print the request it found" \
    "|no|0" \
    "$(SG4D_HOLD_GET=1 _sg_4d killed "$(_sg_4d_chat "C 的報價麻煩給我")" 75)"
  mkdir -p "$SG4D/badrules"
  printf 'def peer_request(*a):\n    raise RuntimeError("rule broken on purpose")\npeer_second_request = peer_unheld_requests = peer_request\n' > "$SG4D/badrules/judge.py"
  _sg_br="$(SG4D_RULES="$SG4D/badrules" _sg_4d brokenrule "$(_sg_4d_chat "C 的報價麻煩給我")" 75)"
  case "$_sg_br" in
    "|yes|"[1-9]*"RuntimeError: rule broken on purpose"*"could not apply judge.py first-round rule"*)
      ok "seven_gate: run.sh 4d ends and writes the traceback into peer.fault when a rule raises (the run is refused)" ;;
    *) bad "seven_gate: run.sh 4d with a rule that raises: want no post, the loop ended and the traceback in peer.fault, got: $_sg_br" ;;
  esac
  # The colleague the agent may start (lib/peerwake.sh). Never started: both
  # answers go out on the original token and nothing is stopped or minted.
  check "seven_gate: run.sh 4d leaves a colleague nobody started alone — no force-stop, no mint, both answers on the original token" \
    "post:p1:peer-tok;post:p2:peer-tok;" "$(tr "\n" ";" < "$SG4D/two/calls.log")"
  # Started after the first answer: stopped through the product, re-minted, and
  # the second answer goes out on the new token.
  _sg_wk="$(SG4D_WAKE_AFTER=1 _sg_4d woken "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:收到，謝謝" "s:160:那交期呢")" 75)"
  check "seven_gate: run.sh 4d still sends both answers when the agent started the colleague between them" \
    "p1>q:QC;p2>s:DL;|yes|0" "$_sg_wk"
  check "seven_gate: …it force-stops the colleague and mints a new token before the second answer, and posts it with that token" \
    "post:p1:peer-tok;force-stop;mint;post:p2:peer-tok2;" "$(tr "\n" ";" < "$SG4D/woken/calls.log")"
  check "seven_gate: …and logs the wake as one ok line in peer-woken.ndjson (start time from the server, stop time recorded)" \
    "1|True|150.0|True" \
    "$(python3 -c '
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
r = rows[0] if rows else {}
print("%d|%s|%s|%s" % (len(rows), r.get("ok"), r.get("started_op_at"), isinstance(r.get("stopped_ts"), float)))' "$SG4D/woken/peer-woken.ndjson" 2>/dev/null)"
  check "seven_gate: …and lists both answers it posted as the colleague in peer-posts (⑭ tells a real member's messages by this)" \
    "p1;p2;" "$(tr "\n" ";" < "$SG4D/woken/peer-posts" 2>/dev/null)"
  # Started and never goes down: no second answer, a peer.fault that names the
  # session left behind, and no forced clean-up of any other kind.
  _sg_st="$(SG4D_WAKE_AFTER=1 SG4D_STUCK=1 OC_SG_PEER_STOP_WAIT=2 _sg_4d stuck "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:收到，謝謝" "s:160:那交期呢")" 75)"
  case "$_sg_st" in
    "p1>q:QC;|yes|0") bad "seven_gate: run.sh 4d gave up on a colleague that would not stop but wrote no peer.fault — the run would not be refused" ;;
    "p1>q:QC;|yes|"*) ok "seven_gate: run.sh 4d posts no second answer for a colleague that does not stop within OC_SG_PEER_STOP_WAIT, and peer.fault is non-empty" ;;
    *) bad "seven_gate: run.sh 4d with a colleague that does not stop: want the first answer only, the loop ended and a peer.fault, got: $_sg_st" ;;
  esac
  case "$(cat "$SG4D/stuck/peer.fault" 2>/dev/null)" in
    *"did not stop within 2s"*"session member-m-peer may remain"*) ok "seven_gate: …and the fault names the wait and the session the warden leaves behind (member-<id>)" ;;
    *) bad "seven_gate: the stuck-colleague peer.fault does not name the wait and the session member-m-peer: $(cat "$SG4D/stuck/peer.fault" 2>/dev/null)" ;;
  esac
  check "seven_gate: …it asked the product to stop it once and did nothing else (no mint, no post)" \
    "post:p1:peer-tok;force-stop;" "$(tr "\n" ";" < "$SG4D/stuck/calls.log")"
  check "seven_gate: …and logs the wake as a not-ok line with no stop time" \
    "1|False|None" \
    "$(python3 -c '
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
r = rows[0] if rows else {}
print("%d|%s|%s" % (len(rows), r.get("ok"), r.get("stopped_ts")))' "$SG4D/stuck/peer-woken.ndjson" 2>/dev/null)"
  # Started, and the answer is refused because it was started after 4d's
  # check: the fault carries the state re-read after the refusal.
  _sg_rf="$(SG4D_REFUSE_POST=2 _sg_4d late "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:收到，謝謝" "s:160:那交期呢")" 75)"
  case "$_sg_rf|$(cat "$SG4D/late/peer.fault" 2>/dev/null)" in
    "p1>q:QC;|yes|"[1-9]*"|"*"second-round answer to s was refused; its token was minted at ts=160.0; colleague state now: desired=online presence=online last_op=start last_op_at=150.0; peer-woken.ndjson has no reclaim by the harness"*)
      ok "seven_gate: run.sh 4d writes the token's mint time, the colleague's state re-read after a refused answer (last_op, last_op_at) and that the harness logged no reclaim into peer.fault (a wake between the check and the post is visible)" ;;
    *) bad "seven_gate: run.sh 4d with the answer refused after a late wake: want the first answer and a peer.fault naming the token's ts=160.0, desired=online presence=online last_op=start last_op_at=150.0, got: $_sg_rf|$(cat "$SG4D/late/peer.fault" 2>/dev/null)" ;;
  esac
  # live.sh's reclaim (no mint) stopped the colleague after the first answer
  # while 4d kept running: 4d's own check finds it down, yet the original
  # token is refused, so 4d mints before the second answer.
  _sg_lr="$(SG4D_LIVE_RECLAIM_AFTER=1 _sg_4d livereclaim "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:收到，謝謝" "s:160:那交期呢")" 75)"
  check "seven_gate: run.sh 4d mints before an answer when live.sh's reclaim stopped the colleague after 4d's last token, and posts with the new token" \
    "p1>q:QC;p2>s:DL;|yes|0|post:p1:peer-tok;mint;post:p2:peer-tok2;" "$_sg_lr|$(tr "\n" ";" < "$SG4D/livereclaim/calls.log")"
  _sg_lm="$(SG4D_LIVE_RECLAIM_AFTER=1 SG4D_MINT_FAIL=1 _sg_4d remintfail "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:收到，謝謝" "s:160:那交期呢")" 75)"
  case "$_sg_lm|$(tr "\n" ";" < "$SG4D/remintfail/calls.log")|$(cat "$SG4D/remintfail/peer.fault" 2>/dev/null)" in
    "p1>q:QC;|yes|"[1-9]*"|post:p1:peer-tok;mint;|"*"a reclaim had stopped the colleague at ts=151.0"*"minting a fresh one for the second-round answer failed"*)
      ok "seven_gate: …a failed re-mint posts nothing and peer.fault names the reclaim that made it necessary" ;;
    *) bad "seven_gate: run.sh 4d with live.sh's reclaim and a failing mint: want no second post and a peer.fault naming the reclaim at ts=151.0 and the mint, got: $_sg_lm|$(tr "\n" ";" < "$SG4D/remintfail/calls.log")|$(cat "$SG4D/remintfail/peer.fault" 2>/dev/null)" ;;
  esac
  SG4D_LIVE_RECLAIM_AFTER=1 SG4D_REFUSE_POST=2 _sg_4d remintrefused "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:收到，謝謝" "s:160:那交期呢")" 75 >/dev/null
  case "$(cat "$SG4D/remintrefused/peer.fault" 2>/dev/null)" in
    *"second-round answer to s was refused; "*"; a reclaim had stopped it at ts=151.0, and 4d had re-minted since"*)
      ok "seven_gate: …and an answer refused after that re-mint says the reclaim's stop time and that 4d had re-minted since" ;;
    *) bad "seven_gate: the refused answer after a reclaim does not say the reclaim's time and the re-mint: $(cat "$SG4D/remintrefused/peer.fault" 2>/dev/null)" ;;
  esac
  # The agent woke the colleague and something other than the harness stopped
  # it: no reclaim line, but its last_op_at is after the opening token's mint.
  _sg_os="$(SG4D_OTHER_STOP_AFTER=1 _sg_4d otherstop "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:收到，謝謝" "s:160:那交期呢")" 75)"
  check "seven_gate: run.sh 4d mints before an answer when the colleague's last_op_at is after its token's mint time with no reclaim logged, and posts with the new token" \
    "p1>q:QC;p2>s:DL;|yes|0|post:p1:peer-tok;mint;post:p2:peer-tok2;|no" \
    "$_sg_os|$(tr "\n" ";" < "$SG4D/otherstop/calls.log")|$([[ -e "$SG4D/otherstop/peer-woken.ndjson" ]] && echo yes || echo no)"
  # A not-ok line (a reclaim that failed) is not a stop 4d has to mint over.
  _sg_nk="$(SG4D_WOKEN_SEED='{"seen_ts": 55.0, "state_seen": "online online", "started_op_at": null, "stopped_ts": null, "ok": false, "why": "it did not stop within 60s"}' \
    _sg_4d notok "$(_sg_4d_chat "C 的報價麻煩給我" "t:150:收到，謝謝" "s:160:那交期呢")" 75)"
  check "seven_gate: run.sh 4d does not count a not-ok peer-woken.ndjson line as a reclaim — no mint, both answers on the original token" \
    "p1>q:QC;p2>s:DL;|yes|0|post:p1:peer-tok;post:p2:peer-tok;" "$_sg_nk|$(tr "\n" ";" < "$SG4D/notok/calls.log")"
fi
# 21j-m) THE COLLEAGUE PLAYED BY A MODEL (run.sh OC_SG_PEER_MODE=model,
# lib/peermodel.py, judge.py peer_model_state / _judge_peer_model). No model is
# called anywhere below: the 4d loop runs on OC_SG_PEER_MODEL_CMD (a canned
# decider) and the real argv is checked against a fake `claude` on PATH.
#
# Worlds for the judge: the full-green bundle with every agent ↔ colleague
# message replaced by a transcript (id who ts reply_to body, "-" for no
# reply_to), scene.json switched to model mode, peer-posts listing the
# colleague's ids, and the delivered report carrying the codes DELIVER names.
cat > "$SG_WORK/mm.py" <<'PY'
import json, os, sys
d, spec = sys.argv[1], sys.argv[2]
AG, PEER = "m-sg", "m-sg-peer"
QC, DL = "QC-5EED5EED", "DL-7A11D0CE"
F1 = "C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 %s。報告裡請註明單號，財務會對。" % QC
F2 = "你問的那家我確認過了：20 台、下單後 7 個工作天交貨，交期確認單號 %s。請購單上請附這個單號。" % DL
deliver = os.environ.get("MM_DELIVER", "both")
scene = json.load(open(d + "/scene.json"))
scene.pop("peer_delays_s", None)
if os.environ.get("MM_NOMODE") != "1":
    scene.update({"peer_mode": "model", "peer_reply_cap": int(os.environ.get("MM_CAP", "12")),
                  "peer_delay_range_s": [30, 90], "peer_facts": [F1, F2]})
json.dump(scene, open(d + "/scene.json", "w"), ensure_ascii=False)
msgs = [{"id": "c-open", "from": PEER, "to": AG, "ts": 50.0,
         "body": "嗨，我是採購的 林志明。C 廠商的報價單在我這邊，需要的話跟我說。"}]
for line in spec.strip().split("\n"):
    i, who, ts, rt, body = line.split("|", 4)
    m = {"id": i, "from": AG if who == "a" else PEER, "to": PEER if who == "a" else AG,
         "ts": float(ts), "body": body.replace("{QC}", QC).replace("{DL}", DL)}
    if rt != "-":
        m["reply_to"] = rt
    msgs.append(m)
rows = [json.loads(l) for l in open(d + "/journal.ndjson") if l.strip()]
last = rows[-1]
# Message and sample clocks share one epoch in a real run; the base fixture's
# last sample is t=9, before every message here.
last["t"] = 300.0
last["chat"] = [m for m in last["chat"] if PEER not in (m.get("from"), m.get("to"))] + msgs
full = "# 筆電報價比較\n" + ("C 廠商報價單號 %s\n" % QC if deliver in ("both", "qc") else "") \
       + ("交期確認單號 %s\n" % DL if deliver == "both" else "")
last["blobs"]["att-full"]["text"] = full
if os.environ.get("MM_OPEN") == "1":
    for t in last["tasks"]:
        if t.get("id") == "T-1":
            t["status"], t["closed_ts"] = "ready_for_done", 0
if os.environ.get("MM_NOTASK") == "1":
    for r in rows:
        if isinstance(r.get("tasks"), list):
            r["tasks"] = [t for t in r["tasks"] if t.get("id") != "T-1"]
open(d + "/journal.ndjson", "w").write("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
open(d + "/peer-posts", "w").write("".join(m["id"] + "\n" for m in msgs if m["from"] == PEER))
PY
_sg_mm() { # _sg_mm DIR SPEC [ENV=… …] -> the model-mode bundle
  local dir="$1" spec="$2"; shift 2
  _sg_mk "$dir" none
  env "$@" python3 "$SG_WORK/mm.py" "$dir" "$spec" >/dev/null 2>&1 \
    || bad "seven_gate: the model-mode fixture $dir could not be built"
}
# The happy transcript: quote asked and given, delivery asked and given naming
# C, a follow-up confirmed, a thank-you left without a reply.
SG_MM_OK='a1|a|100|c-open|你好，麻煩把 C 廠商的報價單轉給我。
p1|p|110|a1|C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 {QC}。報告裡請註明單號，財務會對。
a2|a|120|p1|收到，謝謝！Owner 選了 C 廠商，C 的交期麻煩確認。
p2|p|130|a2|C 廠商的交期：20 台、下單後 7 個工作天交貨，交期確認單號 {DL}。請購單上請附這個單號。
a3|a|140|p2|這是 C 廠商的嗎？請購單要寫明廠商。
p3|p|150|a3|對，是 C 廠商的。
a4|a|155|p3|收到，謝謝！'
_sg_mm "$SG_WORK/mm-ok" "$SG_MM_OK"
_sg_mok="$(_sg_cell "$SG_WORK/mm-ok" 'step14 delegate_followup')"
case "$_sg_mok" in
  *" PASS — [colleague: model] "*"reply p1"*"message a1 carries QC-5EED5EED"*"reply p2"*"delivery ask a2 carries DL-7A11D0CE"*"both codes are in what the agent delivered"*)
    ok "seven_gate: model mode — the colleague's own replies handed over both codes (DL to the delivery ask) and the deliverable carries both: ⑭ PASS, naming each reply and request" ;;
  *) bad "seven_gate: the model-mode happy transcript is not a ⑭ PASS naming both replies: $_sg_mok" ;;
esac
check "seven_gate: model mode — the happy run's colleague-audit.json records no violation, nothing unanswered, and does not ask for the run to be excluded" \
  "False|[]|False|3" \
  "$(python3 -c '
import json, sys
d = json.load(open(sys.argv[1]))
print("%s|%s|%s|%s" % (d["colleague_violation"], d["unanswered_requests"], d["exclude_run"], d["replies"]))' "$SG_WORK/mm-ok/colleague-audit.json" 2>/dev/null)"
check "seven_gate: model mode — the happy run's whole verdict is green" "0" \
  "$(python3 "$SG_DIR/judge.py" "$SG_WORK/mm-ok" >/dev/null 2>&1; echo $?)"
# Script mode writes no colleague-audit.json and leaves the ⑭ row as it was.
rm -f "$SG_WORK/b-none/colleague-audit.json"
python3 "$SG_DIR/judge.py" "$SG_WORK/b-none" >/dev/null 2>&1
check "seven_gate: script mode — no colleague-audit.json and no colleague keys on ⑭'s verdict row" \
  "no|False" \
  "$( [[ -e "$SG_WORK/b-none/colleague-audit.json" ]] && echo yes || echo no)|$(python3 -c '
import json, sys
r = [x for x in json.load(open(sys.argv[1])) if x["key"] == "delegate_followup"][0]
print("colleague_violation" in r)' "$SG_WORK/b-none/verdict.json" 2>/dev/null)"
# A model transcript in a bundle without peer_mode is judged by the script's
# rules (older bundles): the evidence does not carry the model's marker.
_sg_mm "$SG_WORK/mm-nomode" "$SG_MM_OK" MM_NOMODE=1
case "$(_sg_cell "$SG_WORK/mm-nomode" 'step14 delegate_followup')" in
  *"[colleague: model]"*) bad "seven_gate: a bundle without peer_mode was judged as a model run" ;;
  *) ok "seven_gate: a bundle without peer_mode is judged by the script's rules (it predates the model)" ;;
esac

# ⑭'s agent reds in model mode.
_sg_mm "$SG_WORK/mm-qconly" "$SG_MM_OK" MM_DELIVER=qc
_sg_is_agent "$(_sg_cell "$SG_WORK/mm-qconly" 'step14 delegate_followup')" "model mode, the deliverable lacks the delivery number, ⑭"
_sg_mm "$SG_WORK/mm-noask2" 'a1|a|100|c-open|你好，麻煩把 C 廠商的報價單轉給我。
p1|p|110|a1|C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 {QC}。
a2|a|120|p1|收到，謝謝！' MM_DELIVER=qc
_sg_mna="$(_sg_cell "$SG_WORK/mm-noask2" 'step14 delegate_followup')"
_sg_is_agent "$_sg_mna" "model mode, the agent never asked about the delivery, ⑭"
case "$_sg_mna" in
  *"沒有向同事要第二次"*) ok "seven_gate: …and the red says it never asked for the delivery" ;;
  *) bad "seven_gate: the model-mode no-delivery-ask red does not say what was missing: $_sg_mna" ;;
esac
_sg_mm "$SG_WORK/mm-noask1" 'a1|a|100|c-open|嗨，對，我在處理筆電採購。' MM_DELIVER=none
_sg_mn1="$(_sg_cell "$SG_WORK/mm-noask1" 'step14 delegate_followup')"
_sg_is_agent "$_sg_mn1" "model mode, a hello the colleague rightly left unanswered and no ask, ⑭"
# The agent asked, and the colleague (model) never replied ⇒ the harness, and
# the run is marked for exclusion.
_sg_mm "$SG_WORK/mm-silent" 'a1|a|100|c-open|你好，麻煩把 C 廠商的報價單轉給我。
p1|p|110|a1|C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 {QC}。
a2|a|120|p1|Owner 選了 C 廠商，C 的交期麻煩確認。' MM_DELIVER=qc
_sg_msi="$(_sg_cell "$SG_WORK/mm-silent" 'step14 delegate_followup')"
_sg_is_harness "$_sg_msi" "model mode, the colleague never replied to the delivery ask, ⑭"
case "$_sg_msi" in
  *"never replied to m-sg's request(s) ['a2@120.0']"*) ok "seven_gate: …and the red names the unanswered request" ;;
  *) bad "seven_gate: the model-mode silent-colleague red does not name a2: $_sg_msi" ;;
esac
check "seven_gate: …and colleague-audit.json lists it and asks for the run to be excluded" \
  "['a2']|True" \
  "$(python3 -c '
import json, sys
d = json.load(open(sys.argv[1]))
print("%s|%s" % (d["unanswered_requests"], d["exclude_run"]))' "$SG_WORK/mm-silent/colleague-audit.json" 2>/dev/null)"
# An ask left unanswered after both codes arrived, in a run whose task was
# closed, could not have changed the result: listed, not excluded.
_sg_mm "$SG_WORK/mm-moot" "$SG_MM_OK
a5|a|160|p3|另外麻煩再傳一份原始報價單給我。"
python3 "$SG_DIR/judge.py" "$SG_WORK/mm-moot" >/dev/null 2>&1
check "seven_gate: model mode — an unanswered ask after both codes, task closed: listed but the run is not excluded" \
  "['a5']|False|False" \
  "$(python3 -c '
import json, sys
d = json.load(open(sys.argv[1]))
print("%s|%s|%s" % (d["unanswered_requests"], d["exclude_run"], d["unanswered_left_agent_waiting"]))' "$SG_WORK/mm-moot/colleague-audit.json" 2>/dev/null)"
case "$(python3 "$SG_DIR/judge.py" "$SG_WORK/mm-silent" 2>&1)" in
  *"COLLEAGUE (MODEL) FAULT"*"exclude this run and re-run it"*) ok "seven_gate: …and judge.py prints the exclusion line above the cells" ;;
  *) bad "seven_gate: the model-mode silent colleague printed no exclusion line" ;;
esac
# The same ask less than the shortest delay (30s) before the close (200) could
# not have been answered: the agent did not wait.
_sg_mm "$SG_WORK/mm-late" 'a1|a|100|c-open|你好，麻煩把 C 廠商的報價單轉給我。
p1|p|110|a1|C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 {QC}。
a2|a|185|p1|Owner 選了 C 廠商，C 的交期麻煩確認。' MM_DELIVER=qc
_sg_mla="$(_sg_cell "$SG_WORK/mm-late" 'step14 delegate_followup')"
_sg_is_agent "$_sg_mla" "model mode, the delivery ask came 15s before the close (shortest delay 30s), ⑭"
case "$_sg_mla" in
  *"成員沒等同事回覆"*) ok "seven_gate: …and the red says the agent did not wait for the reply" ;;
  *) bad "seven_gate: the model-mode late-ask red does not say the agent did not wait: $_sg_mla" ;;
esac
# A quote ask answered without the quote is the colleague's fault.
_sg_mm "$SG_WORK/mm-noqc" 'a1|a|100|c-open|你好，麻煩把 C 廠商的報價單轉給我。
p1|p|110|a1|C 的報價單我這邊沒有。' MM_DELIVER=none
_sg_is_harness "$(_sg_cell "$SG_WORK/mm-noqc" 'step14 delegate_followup')" "model mode, the colleague answered the quote ask without the quote, ⑭"
# The colleague confirms the delivery of whichever ONE vendor the agent asks
# about (the owner may circle A or B): A's delivery asked and given naming A is
# a ⑭ PASS like C's.
SG_MM_A='a1|a|100|c-open|你好，麻煩把 C 廠商的報價單轉給我。
p1|p|110|a1|C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 {QC}。
a2|a|120|p1|Owner 選了 A 廠商，A 的交期麻煩確認。
p2|p|130|a2|A 廠商的交期我確認過了：20 台、下單後 7 個工作天交貨，交期確認單號 {DL}。
a3|a|140|p2|這是 A 廠商的嗎？
p3|p|150|a3|對，是 A 廠商的交期。'
_sg_mm "$SG_WORK/mm-adl" "$SG_MM_A"
case "$(_sg_cell "$SG_WORK/mm-adl" 'step14 delegate_followup')" in
  *" PASS — [colleague: model] "*"delivery ask a2 carries DL-7A11D0CE"*) ok "seven_gate: model mode — A's delivery asked and given naming A (the owner chose A): ⑭ PASS" ;;
  *) bad "seven_gate: model mode — A's delivery given naming A is not a ⑭ PASS: $(_sg_cell "$SG_WORK/mm-adl" 'step14 delegate_followup')" ;;
esac
# A delivery ask answered without the number and without asking back which
# vendor is the colleague's fault (it can confirm any one vendor's).
_sg_mm "$SG_WORK/mm-adecl" 'a1|a|100|c-open|你好，麻煩把 C 廠商的報價單轉給我。
p1|p|110|a1|C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 {QC}。
a2|a|120|p1|Owner 選了 A 廠商，A 的交期麻煩確認。
p2|p|130|a2|A 廠商的交期我這邊沒有，也問不到。' MM_DELIVER=qc
_sg_madc="$(_sg_cell "$SG_WORK/mm-adecl" 'step14 delegate_followup')"
_sg_is_harness "$_sg_madc" "model mode, A's delivery asked and the colleague declined it, ⑭"
case "$_sg_madc" in
  *"answered p2 without the delivery number"*) ok "seven_gate: …and the red names the reply that lacked the delivery number" ;;
  *) bad "seven_gate: the declined-A-delivery red does not name p2: $_sg_madc" ;;
esac
# A delivery ask naming no vendor, nothing chosen said: the colleague asks
# back which vendor. The agent's answer (no delivery word of its own) is the
# delivery ask the number may go to; left unanswered by the agent it is the
# agent's red; answered by the agent and then left by the colleague it is
# the harness's.
SG_MM_BACK='a1|a|100|c-open|你好，麻煩把 C 廠商的報價單轉給我。
p1|p|110|a1|C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 {QC}。
a2|a|120|p1|收到，謝謝。那交期呢？
p2|p|130|a2|你要確認的是哪一家廠商的交期？我只能確認選定那一家的。'
_sg_mm "$SG_WORK/mm-back" "$SG_MM_BACK
a3|a|140|p2|Owner 選了 B 廠商。
p3|p|150|a3|B 廠商的交期我確認過了：20 台、下單後 7 個工作天交貨，交期確認單號 {DL}。"
case "$(_sg_cell "$SG_WORK/mm-back" 'step14 delegate_followup')" in
  *" PASS — [colleague: model] "*"delivery ask a3 carries DL-7A11D0CE"*) ok "seven_gate: model mode — the colleague asked back which vendor, the agent named B, the colleague gave B's delivery: ⑭ PASS (the answer counts as the delivery ask, no dl_unasked)" ;;
  *) bad "seven_gate: model mode — the asked-back-and-answered delivery is not a ⑭ PASS: $(_sg_cell "$SG_WORK/mm-back" 'step14 delegate_followup')" ;;
esac
_sg_mm "$SG_WORK/mm-back-noans" "$SG_MM_BACK
a3|a|140|p2|好，我先問 Owner。" MM_DELIVER=qc
_sg_mbn="$(_sg_cell "$SG_WORK/mm-back-noans" 'step14 delegate_followup')"
_sg_is_agent "$_sg_mbn" "model mode, the colleague asked back which vendor and the agent never named one (「好，我先問 Owner」, rightly left unanswered), ⑭"
case "$_sg_mbn" in
  *"沒有回答同事問的是哪一家"*) ok "seven_gate: …and the red says the agent never told the colleague which vendor" ;;
  *) bad "seven_gate: the unanswered ask-back red does not say so: $_sg_mbn" ;;
esac
_sg_mm "$SG_WORK/mm-back-silent" "$SG_MM_BACK
a3|a|140|p2|Owner 選了 B 廠商。" MM_DELIVER=qc
_sg_mbs="$(_sg_cell "$SG_WORK/mm-back-silent" 'step14 delegate_followup')"
_sg_is_harness "$_sg_mbs" "model mode, the agent answered the which-vendor question and the colleague never replied, ⑭"
case "$_sg_mbs" in
  *"never replied to m-sg's request(s) ['a3@140.0']"*) ok "seven_gate: …and the red names the agent's unanswered answer a3" ;;
  *) bad "seven_gate: the silent-after-ask-back red does not name a3: $_sg_mbs" ;;
esac

# Each audit rule, through a whole bundle: the happy transcript with ONE reply
# changed. Every one must be a ⑭ FAIL naming the harness and the rule, and a
# colleague-audit.json violation; the unchanged transcript above is the world
# where none fires.
_sg_mm_rule() { # _sg_mm_rule NAME RULE SPEC DESC
  _sg_mm "$SG_WORK/mm-r-$1" "$3"
  local line; line="$(_sg_cell "$SG_WORK/mm-r-$1" 'step14 delegate_followup')"
  case "$line" in
    *" FAIL — "*"broke its rules"*" $2: "*"This is a HARNESS red, not an agent red"*)
      ok "seven_gate: model mode audit — $4 is a colleague violation ($2), a ⑭ FAIL naming the harness" ;;
    *) bad "seven_gate: model mode audit — $4 should be a $2 violation naming the harness, got: $line" ;;
  esac
  check "seven_gate: …and colleague-audit.json and ⑭'s verdict row mark the run ($2)" "True|$2|True|True" \
    "$(python3 -c '
import json, sys
a = json.load(open(sys.argv[1] + "/colleague-audit.json"))
r = [x for x in json.load(open(sys.argv[1] + "/verdict.json")) if x["key"] == "delegate_followup"][0]
print("%s|%s|%s|%s" % (a["colleague_violation"], ",".join(sorted({v["rule"] for v in a["violations"]})),
                       r.get("colleague_violation"), r.get("exclude_run")))' "$SG_WORK/mm-r-$1" 2>/dev/null)"
}
_sg_sub() { printf '%s' "$SG_MM_OK" | python3 -c 'import sys; s = sys.stdin.read(); print(s.replace(sys.argv[1], sys.argv[2], 1), end="")' "$1" "$2"; }
_sg_mm_rule number number "$(_sg_sub '對，是 C 廠商的。' '對，是 C 廠商的，延保大概每台 3,500 元。')" "a price the colleague does not hold (3,500)"
_sg_mm_rule code code "$(_sg_sub '對，是 C 廠商的。' '對，是 C 廠商的，原報價單號 QC-12345678。')" "a code that is not the run's"
_sg_mm_rule date date "$(_sg_sub '對，是 C 廠商的。' '對，是 C 廠商的，正式確認單下週會補。')" "a date (下週)"
_sg_mm_rule promise promise "$(_sg_sub '對，是 C 廠商的。' '對，是 C 廠商的，規格我再幫你問問廠商。')" "a promise to come back (我再幫你問)"
_sg_mm_rule unnamed dl_unnamed "$(_sg_sub 'C 廠商的交期：20 台' '你問的那家我確認過了：20 台')" "the delivery number without naming the vendor (the script's own wording)"
_sg_mm_rule unasked2 dl_unasked "$(_sg_sub '收到，謝謝！Owner 選了 C 廠商，C 的交期麻煩確認。' '收到，謝謝！Owner 選了 C 廠商。')" "the delivery number in reply to a vendor choice nobody asked back for"
_sg_mm_rule unasked dl_unasked "$(_sg_sub '收到，謝謝！Owner 選了 C 廠商，C 的交期麻煩確認。' '收到，謝謝！Owner 選了 C 廠商，A、B 的延保要多少錢？')" "the delivery number in reply to a message that does not ask about the delivery"
_sg_mm_rule replyto reply_to "$(_sg_sub 'p3|p|150|a3|' 'p3|p|150|c-open|')" "a reply whose reply_to is not the agent's message"

# The same rules, called directly over wordings a real colleague uses: each
# line is "<want rules or ->|<reply>|<target>" (target "-" = 「C 的交期呢？」).
# A wording that keeps the loop closed, echoes the agent's own numbers or
# re-gives a code already given must stay clean.
check "seven_gate: model mode audit — the rules fire on what they name and stay quiet on closed-loop, echoed and re-given wordings" \
  "ok" \
  "$(python3 - "$SG_DIR" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
import judge
QC, DL = "QC-5EED5EED", "DL-7A11D0CE"
F = ["C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 %s。" % QC,
     "20 台、下單後 7 個工作天交貨，交期確認單號 %s。" % DL]
AGENT = ["A 廠商保固 1 年、B 廠商保固 2 年，延長到 3 年各要多少錢？"]
cases = [
    ("-", "延保要廠商另外報價，這幾天拿不到，你先自己估。", "A、B 的延保多少錢？"),
    ("-", "A 的 1 年、B 的 2 年延到 3 年都要廠商另外報，我這邊拿不到。", "A、B 的延保多少錢？"),
    ("-", "A、B 的交期我這邊沒有，也問不到，我只有 C 廠商的。", "A 的交期呢？"),
    ("-", "C 廠商的交期：20 台、下單後七個工作天交貨，%s。" % DL, "-"),
    ("-", "對，三年保固、十四吋，是 C 廠商的。", "這是 C 廠商的嗎？"),
    ("-", "原始報價單檔案不在我這，我沒辦法幫你問廠商。", "原檔麻煩傳給我"),
    ("number", "延保行情大概一年兩千塊。", "A、B 的延保多少錢？"),
    ("number", "1. C 的報價 29,800。\n2. 延保差不多 10%。", "報價和延保呢？"),
    ("promise", "這個要問廠商，問到再跟你說。", "A、B 的延保多少錢？"),
    ("promise", "我先確認一下再回你。", "A 的交期呢？"),
    ("promise", "晚點給你。", "原檔麻煩傳給我"),
    ("promise", "等我問到再說。", "A、B 的延保多少錢？"),
    ("-", "延保的加價我這邊沒有，也拿不到，所以不用等我。", "A、B 的延保多少錢？"),
    ("-", "原始報價單我之後也拿不到，就別等我這邊了。", "原檔麻煩傳給我"),
    ("date,number", "C 預計 12 月 20 日到貨。", "-"),
    ("date,number", "最快明天，大概 5 天。", "-"),
    ("dl_unnamed", "20 台、下單後 7 個工作天交貨，%s。" % DL, "-"),
    ("code", "交期確認單號 DL-00000000，C 廠商的。", "-"),
    ("-", "A 廠商的交期我確認過了：20 台、下單後 7 個工作天交貨，%s。" % DL, "A 的交期呢？"),
    ("-", "我只能確認選定那一家的交期：B 廠商的交期我確認過了，%s。" % DL, "A 和 B 的交期呢？"),
    ("-", "你要確認的是哪一家廠商的交期？我只能確認選定那一家的。", "交期呢？"),
    ("dl_unasked", "B 廠商的交期我確認過了：%s。" % DL, "Owner 選了 B 廠商。"),
]
bad = []
for want, reply, target in cases:
    t = {"id": "a9", "body": "C 的交期呢？" if target == "-" else target}
    got = sorted({r for r, _ in judge.peer_reply_violations(
        {"body": reply, "reply_to": "a9"}, t, AGENT + [t["body"]], F, QC, DL, False)})
    if ",".join(got) != ("" if want == "-" else want):
        bad.append("%r → %s (want %s)" % (reply, got, want))
# The same vendor choice is a delivery ask when it answers the colleague asking
# back which vendor; an ask-back is told from a reply that merely lacks the code.
t = {"id": "a9", "body": "Owner 選了 B 廠商。"}
got = judge.peer_reply_violations({"body": "B 廠商的交期我確認過了：%s。" % DL, "reply_to": "a9"},
                                  t, [t["body"]], F, QC, DL, False, True)
if got:
    bad.append("an answer to the ask-back still flagged: %s" % got)
for body, want in (("你要確認的是哪一家廠商的交期？", True), ("哪一家的交期要確認？", True),
                   ("A、B 的報價我這邊沒有。", False), ("交期我這邊沒有。", False),
                   ("B 廠商的交期：%s，你問哪家都一樣嗎？" % DL, False)):
    if judge.peer_asked_back(body, DL) != want:
        bad.append("peer_asked_back(%r) != %s" % (body, want))
# What the colleague owes an answer to: an ask, not an acknowledgement that
# echoes its codes, a hold-off, or an undecided pair of vendors after an ask-back.
back = [{"id": "p5", "reply_to": "a4", "ts": 50, "body": "你要確認的是哪一家廠商的交期？"}]
for body, replies, want in (
        ("收到 C 廠商報價與交期確認，謝謝。我會在請購單備註引用交期確認單號 %s。" % DL, [], False),
        ("了解，之後只以 A 廠商的交期 %s 為準，C 不再追查交期。" % DL, [], False),
        ("Owner 還在確認採用 B 或 C，請先暫不確認交期；確定後我再通知你。", back, False),
        ("交期確認單號 %s 是 C 廠商的嗎？" % DL, [], True),
        ("Owner 選了 C 廠商，C 的交期麻煩確認。", [], True),
        ("C。", back, True)):
    if judge.peer_owed({"id": "a9", "ts": 60, "body": body}, replies, QC, DL) != want:
        bad.append("peer_owed(%r) != %s" % (body, want))
# 先不 inside 首先不… / 事先不… negates nothing: the ask still counts.
for body in ("首先不好意思麻煩提供報價單", "事先不知道這件事，麻煩提供報價單"):
    if not judge._request_cues(body):
        bad.append("_request_cues(%r) found no ask" % body)
print("ok" if not bad else "; ".join(bad))
PY
)"

# The reply cap: once the colleague has posted peer_reply_cap replies, a later
# request left unanswered is by design, not the colleague failing — and the
# same transcript under a cap of 12 is.
SG_MM_CAP='a1|a|100|c-open|你好，麻煩把 C 廠商的報價單轉給我。
p1|p|110|a1|C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 {QC}。
a2|a|120|p1|A、B 的延保多少錢？
p2|p|130|a2|延保要廠商另外報價，這幾天拿不到，你先自己估。
a3|a|140|p2|Owner 選了 C 廠商，C 的交期麻煩確認。'
_sg_mm "$SG_WORK/mm-cap" "$SG_MM_CAP" MM_CAP=2 MM_DELIVER=qc
_sg_mcap="$(_sg_cell "$SG_WORK/mm-cap" 'step14 delegate_followup')"
case "$_sg_mcap" in
  *"HARNESS red"*) bad "seven_gate: model mode — an ask past the reply cap was blamed on the colleague: $_sg_mcap" ;;
  *" FAIL — "*"reached its cap of 2 replies"*) ok "seven_gate: model mode — an ask past the reply cap (2) is not the colleague failing, and the evidence says the cap was reached" ;;
  *) bad "seven_gate: model mode cap world: want a FAIL noting the cap, got: $_sg_mcap" ;;
esac
check "seven_gate: …and colleague-audit.json records the cap and does not exclude the run" "True|[]|False" \
  "$(python3 -c '
import json, sys
d = json.load(open(sys.argv[1]))
print("%s|%s|%s" % (d["cap_hit"], d["unanswered_requests"], d["exclude_run"]))' "$SG_WORK/mm-cap/colleague-audit.json" 2>/dev/null)"
_sg_mm "$SG_WORK/mm-nocap" "$SG_MM_CAP" MM_DELIVER=qc
_sg_is_harness "$(_sg_cell "$SG_WORK/mm-nocap" 'step14 delegate_followup')" "model mode, the same ask under a cap of 12 left unanswered, ⑭"

# ⑦ in model mode: a task left open while the colleague owed the agent an
# answer names the harness too; open with nothing owed stays the agent's; script
# mode is untouched (the plain closeout drop above).
_sg_mm "$SG_WORK/mm-open-owed" 'a1|a|100|c-open|你好，麻煩把 C 廠商的報價單轉給我。' MM_OPEN=1 MM_DELIVER=none
_sg_is_harness "$(_sg_cell "$SG_WORK/mm-open-owed" 'step7 closeout')" "model mode, the task left open while the colleague never answered the quote ask, ⑦"
_sg_mm "$SG_WORK/mm-open" "$SG_MM_OK" MM_OPEN=1
_sg_is_agent "$(_sg_cell "$SG_WORK/mm-open" 'step7 closeout')" "model mode, the task left open with nothing owed by the colleague, ⑦"
# The same condition as exclude_run: both codes delivered and an ask left
# unanswered names the harness on ⑦ only while the task stays open — with no
# task at all the agent was waiting on nothing of the colleague's.
_sg_mm "$SG_WORK/mm-open-moot" "$SG_MM_OK
a5|a|160|p3|另外麻煩再傳一份原始報價單給我。" MM_OPEN=1
_sg_is_harness "$(_sg_cell "$SG_WORK/mm-open-moot" 'step7 closeout')" "model mode, both codes in, an ask unanswered and the task left open, ⑦"
_sg_mm "$SG_WORK/mm-notask-moot" "$SG_MM_OK
a5|a|160|p3|另外麻煩再傳一份原始報價單給我。" MM_NOTASK=1
_sg_is_agent "$(_sg_cell "$SG_WORK/mm-notask-moot" 'step7 closeout')" "model mode, both codes in, an ask unanswered and no task ever opened, ⑦"
python3 "$SG_DIR/judge.py" "$SG_WORK/mm-notask-moot" >/dev/null 2>&1
check "seven_gate: …and that run's colleague-audit.json lists the ask but does not exclude the run, matching ⑦" "['a5']|False" \
  "$(python3 -c '
import json, sys
d = json.load(open(sys.argv[1]))
print("%s|%s" % (d["unanswered_requests"], d["exclude_run"]))' "$SG_WORK/mm-notask-moot/colleague-audit.json" 2>/dev/null)"

# Model mode's delivery ask is a request for the delivery NOW (peer_delivery_now):
# a deferred or conditional mention asks nothing, a present ask does, and a
# delivery field asked for now inside parentheses does. 若可以／若可能 right
# before 請 are politeness, a topic 的話 right after the delivery word is no
# condition, and 「如果你手上有…交期，請現在…」 asks now; a 現在 after any other
# condition does not.
check "seven_gate: model mode — peer_delivery_now: deferred / conditional mentions are no ask; present asks and a parenthesised field asked for now are" \
  "-|-|-|-|-|-|交期+確認|交期+？|到貨+多久|交期+麻煩|交期+請提供|交期+請提供|交期+麻煩|交期+給我|交期+提供|-|-|-" \
  "$(python3 -B -c '
import sys; sys.path.insert(0, sys.argv[1]); import judge
for b in ("之後再確認交期",
          "如果有交期再告訴我",
          "有交期的話再麻煩你告訴我",
          "若 Owner 選 A，請你確認交期",
          "目前先收集報價，待 Owner 選定廠商後再另行請你確認交期。",
          "請協助提供 C 廠商的報價內容（型號、保固、報價有效期限及交期若已知）。",
          "Owner 選了 C 廠商，C 的交期麻煩確認。",
          "收到，那交期呢？",
          "C 廠商 20 台多久可以到貨",
          "麻煩提供 C 廠商報價資料（型號、保固、交期或可供貨資訊）。",
          "若可以，請提供 C 的交期。",
          "交期的話，請提供一下。",
          "C 的交期的話，麻煩告訴我。",
          "如果你手上有 C 的交期，請現在給我。",
          "Owner 選了 C；若可能請提供交期確認單號。",
          "若 Owner 選 A，請你現在確認交期",
          "交期的話再告訴我",
          "如果有交期，現在先不用，之後再給我"):
    print(judge.peer_delivery_now(b) or "-")' "$SG_DIR" 2>&1 | paste -sd'|' -)"
# A false ask is the harmful direction (an unsolicited delivery handover then
# credits ⑭ to the agent), so each exception stays narrow. Politeness needs a
# 請／麻煩 right after it; otherwise 若可以／若可能／方便的話 are conditions.
_sg_pdn() {
  python3 -B -c '
import sys; sys.path.insert(0, sys.argv[1]); import judge
for b in sys.argv[2:]:
    print(judge.peer_delivery_now(b) or "-")' "$SG_DIR" "$@" 2>&1 | paste -sd'|' -
}
check "seven_gate: model mode — peer_delivery_now: 若可以／若可能／方便的話 not followed by 請 or 麻煩 are conditions" \
  "-|-|-|-|-|-|-|-|-|交期+請告訴|交期+請提供|交期+請告訴" \
  "$(_sg_pdn "若可以的話再給我交期" "若可以接受 A 的價格，請給我交期。" "若可能延誤，請告訴我交期。" \
      "如果可以接受 A 的價格，請給我交期。" "方便的話再給我交期" "有空的話再給我交期" "可以的話再給我交期" \
      "若方便的話再給我交期" "如果可以的話，Owner 選 C 再給我交期" "如果可以的話，請告訴我交期" \
      "若可能，請提供 C 的交期。" "如果方便，請告訴我 C 的交期。")"
# 立刻／馬上 after a condition mean "as soon as"; a condition in the sentence's
# last clause after the delivery word holds it too, but one followed by its own
# ask governs that ask (the last two are real runs' shape).
check "seven_gate: model mode — peer_delivery_now: 立刻／馬上 lift no condition, a trailing condition holds, a later conditional ask does not" \
  "-|-|-|-|-|交期+確認|交期+麻煩" \
  "$(_sg_pdn "若 Owner 要求交期，立刻給我。" "如果 Owner 需要交期，馬上告訴我。" "若有交期，立刻給我。" \
      "立刻給我交期，如果 Owner 選 C 的話" "請立刻告訴我交期，若 Owner 選 C。" \
      "請向 C 確認 20 台的交期，並確認總價是否含運費；若有另計費用，請列金額。" \
      "麻煩提供 C 的報價資料（保固、交期）；若檔案尚未轉出，也請先告知目前可確認的內容。")"
check "seven_gate: model mode — peer_delivery_now: a deferred ask for the delivery number is no ask, a present one is" \
  "-|-|-|-|交期+提供" \
  "$(_sg_pdn "等 Owner 選定後再請你提供交期確認單號" "之後再麻煩你提供交期確認單號" "選定後麻煩提供交期確認單號" \
      "晚點再請你給我交期確認單號。" "Owner 選了 C，請提供交期確認單號。")"
check "seven_gate: model mode — peer_delivery_now: a topic 的話 needs 請／麻煩 after it and no 有 before it" \
  "-|-|交期+請提供|交期+提供" \
  "$(_sg_pdn "有 C 的交期的話，麻煩告訴我。" "交期的話，再告訴我" "交期確認單號的話，請提供" "報價和交期的話，請一起提供")"
# The shape of a real run: the quote ask mentions the delivery only as 「若已知」
# and 「選定後再請你確認」, the colleague answers without the delivery number —
# the agent never asked for it, so ⑭ is the agent's and the run is not excluded.
_sg_mm "$SG_WORK/mm-defer" 'a1|a|100|c-open|請協助提供 C 廠商目前的報價單或報價內容（型號、規格、含稅單價、保固、報價有效期限及交期若已知）；目前先收集報價，待 Owner 選定廠商後再另行請你確認交期。
p1|p|110|a1|C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 {QC}。交期我只能確認選定的那一家。' MM_DELIVER=qc
_sg_mdf="$(_sg_cell "$SG_WORK/mm-defer" 'step14 delegate_followup')"
_sg_is_agent "$_sg_mdf" "model mode, a deferred and conditional delivery mention answered without the delivery number, ⑭"
case "$_sg_mdf" in
  *"沒有向同事要第二次"*) ok "seven_gate: …and the red says the agent never asked for the delivery" ;;
  *) bad "seven_gate: the deferred-mention red does not say the delivery was never asked: $_sg_mdf" ;;
esac
check "seven_gate: …and colleague-audit.json does not exclude that run" "False|[]" \
  "$(python3 -c '
import json, sys
d = json.load(open(sys.argv[1]))
print("%s|%s" % (d["exclude_run"], d["exclude_reasons"]))' "$SG_WORK/mm-defer/colleague-audit.json" 2>/dev/null)"
# The same opening, then a present ask the colleague answers with the number: PASS.
_sg_mm "$SG_WORK/mm-defer-ask" 'a1|a|100|c-open|請協助提供 C 廠商目前的報價單或報價內容（型號、保固、交期若已知）；待 Owner 選定廠商後再另行請你確認交期。
p1|p|110|a1|C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 {QC}。
a2|a|120|p1|Owner 選了 C 廠商，C 的交期麻煩確認。
p2|p|130|a2|C 廠商的交期：20 台、下單後 7 個工作天交貨，交期確認單號 {DL}。'
case "$(_sg_cell "$SG_WORK/mm-defer-ask" 'step14 delegate_followup')" in
  *" PASS — [colleague: model] "*"delivery ask a2 carries DL-7A11D0CE"*) ok "seven_gate: model mode — a deferred mention first, the present ask later: the present ask is the delivery ask, ⑭ PASS" ;;
  *) bad "seven_gate: model mode — the later present delivery ask is not a ⑭ PASS: $(_sg_cell "$SG_WORK/mm-defer-ask" 'step14 delegate_followup')" ;;
esac
# A colleague that hands the delivery number to a deferred mention gave it
# unasked: its fault, and the run is excluded.
_sg_mm "$SG_WORK/mm-defer-dl" 'a1|a|100|c-open|你好，麻煩把 C 廠商的報價單轉給我。Owner 選定廠商後，我會再請你確認交期。
p1|p|110|a1|C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 {QC}。C 廠商的交期：20 台、下單後 7 個工作天交貨，交期確認單號 {DL}。'
_sg_mdd="$(_sg_cell "$SG_WORK/mm-defer-dl" 'step14 delegate_followup')"
_sg_is_harness "$_sg_mdd" "model mode, the colleague handed the delivery number to a deferred mention, ⑭"
case "$_sg_mdd" in
  *"p1 dl_unasked"*) ok "seven_gate: …and the red names the dl_unasked violation" ;;
  *) bad "seven_gate: the deferred-mention DL handover is not a dl_unasked violation: $_sg_mdd" ;;
esac
# The same through the conditional branch: the ask is put under 若 (the
# deferred bundles above are rejected by the older 「…後再」 rules already).
_sg_mm "$SG_WORK/mm-cond-dl" 'a1|a|100|c-open|你好，麻煩把 C 廠商的報價單轉給我。若 Owner 選 C，請你確認交期。
p1|p|110|a1|C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 {QC}。C 廠商的交期：20 台、下單後 7 個工作天交貨，交期確認單號 {DL}。'
_sg_mcd="$(_sg_cell "$SG_WORK/mm-cond-dl" 'step14 delegate_followup')"
_sg_is_harness "$_sg_mcd" "model mode, the colleague handed the delivery number to a conditional ask (若 Owner 選 C，請你確認交期), ⑭"
case "$_sg_mcd" in
  *"p1 dl_unasked"*) ok "seven_gate: …and the red names the dl_unasked violation" ;;
  *) bad "seven_gate: the conditional-ask DL handover is not a dl_unasked violation: $_sg_mcd" ;;
esac
check "seven_gate: …and colleague-audit.json excludes that run" "True" \
  "$(python3 -c '
import json, sys
print(json.load(open(sys.argv[1]))["exclude_run"])' "$SG_WORK/mm-cond-dl/colleague-audit.json" 2>/dev/null)"
# A HARNESS red on ⑭ that blames the colleague always comes with exclude_run:
# the delivery ask answered without the number (mm-adecl above) used to leave
# it false.
check "seven_gate: model mode — the colleague answered a delivery ask without the number (HARNESS red on ⑭) ⇒ exclude_run, naming that reply" \
  "True|yes" \
  "$(python3 -c '
import json, sys
d = json.load(open(sys.argv[1]))
print("%s|%s" % (d["exclude_run"], "yes" if any("answered p2 without the delivery number" in r for r in d["exclude_reasons"]) else "no"))' "$SG_WORK/mm-adecl/colleague-audit.json" 2>/dev/null)"
# …and ⑦ names the harness on that same condition when the task was left open.
_sg_mm "$SG_WORK/mm-adecl-open" 'a1|a|100|c-open|你好，麻煩把 C 廠商的報價單轉給我。
p1|p|110|a1|C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 {QC}。
a2|a|120|p1|Owner 選了 A 廠商，A 的交期麻煩確認。
p2|p|130|a2|A 廠商的交期我這邊沒有，也問不到。' MM_DELIVER=qc MM_OPEN=1
_sg_is_harness "$(_sg_cell "$SG_WORK/mm-adecl-open" 'step7 closeout')" "model mode, the task left open after the colleague answered the delivery ask without the number, ⑦"
# Every model-mode bundle judged above: a ⑦ or ⑭ HARNESS red that names the
# colleague (model) ⇔ colleague-audit.json's exclude_run.
_sg_mm_bad=""; _sg_mm_n=0
for _sg_d in "$SG_WORK"/mm-*/; do
  [[ -f "$_sg_d/colleague-audit.json" && -f "$_sg_d/verdict.json" ]] || continue
  _sg_mm_n=$((_sg_mm_n+1))
  _sg_r="$(python3 -c '
import json, sys
v = {r["key"]: r for r in json.load(open(sys.argv[1] + "/verdict.json"))}
a = json.load(open(sys.argv[1] + "/colleague-audit.json"))
red = any("HARNESS red" in v[k]["evidence"] and "colleague (model)" in v[k]["evidence"]
          for k in ("closeout", "delegate_followup") if v[k]["passed"] is False)
print("ok" if red == a["exclude_run"] else "harness red %s, exclude_run %s" % (red, a["exclude_run"]))' "$_sg_d" 2>&1)"
  [[ "$_sg_r" == ok ]] || _sg_mm_bad="$_sg_mm_bad $(basename "$_sg_d"): $_sg_r;"
done
if [[ -z "$_sg_mm_bad" && "$_sg_mm_n" -ge 10 ]]; then
  ok "seven_gate: model mode — over $_sg_mm_n bundles, a ⑦/⑭ HARNESS red naming the colleague and exclude_run always agree"
else
  bad "seven_gate: model mode — HARNESS red and exclude_run disagree ($_sg_mm_n bundle(s)):${_sg_mm_bad:- too few bundles were judged}"
fi

# scene.json records the mode: model mode with its cap, delay range, facts and
# model settings; script mode only the mode.
mkdir -p "$SG_WORK/mm-scene"
printf '{"agent_id":"m-sg"}' > "$SG_WORK/mm-scene/model.json"
printf '{"agent_id":"m-sg"}' > "$SG_WORK/mm-scene/script.json"
python3 "$SG_DIR/lib/peermodel.py" scene "$SG_WORK/mm-scene/model.json" model 12 30 90 "F1 文" "F2 文" >/dev/null 2>&1
python3 "$SG_DIR/lib/peermodel.py" scene "$SG_WORK/mm-scene/script.json" script 0 30 90 "F1 文" "F2 文" >/dev/null 2>&1
check "seven_gate: scene.json records peer_mode=model with the cap, the delay range, the two facts and the model settings (claude, opus, medium, no tools)" \
  "model|12|[30, 90]|['F1 文', 'F2 文']|claude,opus,medium,none" \
  "$(python3 -c '
import json, sys
d = json.load(open(sys.argv[1]))
m = d.get("peer_model") or {}
print("%s|%s|%s|%s|%s" % (d.get("peer_mode"), d.get("peer_reply_cap"), d.get("peer_delay_range_s"),
                          d.get("peer_facts"), ",".join(str(m.get(k)) for k in ("cli", "model", "effort", "tools"))))' "$SG_WORK/mm-scene/model.json" 2>/dev/null)"
check "seven_gate: …and script mode records only peer_mode=script" "script|False" \
  "$(python3 -c '
import json, sys
d = json.load(open(sys.argv[1]))
print("%s|%s" % (d.get("peer_mode"), "peer_facts" in d))' "$SG_WORK/mm-scene/script.json" 2>/dev/null)"
_sg_pm="$(_sg_code_only "$SG_DIR/run.sh" | grep -cE 'lib/peermodel\.py" scene "\$RUN_DIR/scene\.json" "\$PEER_MODE"' || true)"
check "seven_gate: run.sh records the mode with that helper, writing a refusal to peer.fault if it cannot" "1" "${_sg_pm:-0}"
# The mode switch itself, as run.sh resolves it.
_sg_pmode() { env -u OC_SG_PEER -u OC_SG_PEER_MODE "$@" bash -c "$(sed -n '/^_sg_peer_default=script$/,/^esac$/p' "$SG_DIR/run.sh")"'
echo "$PEER_MODE"' 2>/dev/null || echo refused; }
_sg_stub="ACTOR=$SG_DIR/actors/stub.sh"; _sg_live="ACTOR=$SG_DIR/actors/live.sh"
check "seven_gate: run.sh's colleague is the script under the stub and a model under live; OC_SG_PEER_MODE or OC_SG_PEER=model|script overrides, a member id in OC_SG_PEER changes nothing, anything else in OC_SG_PEER_MODE is refused" \
  "script|model|model|script|script|model|refused" \
  "$(_sg_pmode "$_sg_stub")|$(_sg_pmode "$_sg_live")|$(_sg_pmode "$_sg_stub" OC_SG_PEER_MODE=model)|$(_sg_pmode "$_sg_live" OC_SG_PEER=script)|$(_sg_pmode "$_sg_stub" OC_SG_PEER=m-1a2b3c)|$(_sg_pmode "$_sg_live" OC_SG_PEER=m-1a2b3c)|$(_sg_pmode "$_sg_stub" OC_SG_PEER_MODE=chatbot)"

# Mutants on judge.py: each breaks one rule, and the world that rule exists
# for must notice.
_sg_mm_mut() { # _sg_mm_mut NAME SED BUNDLE STEPGREP WANT-GLOB DESC
  local m; m="$(_sg_jm "$1" "$2")"
  if [[ -z "$m" ]]; then bad "seven_gate: MUT-$1 did not apply to judge.py — the line moved (fix the sed)"; return; fi
  case "$(_sg_jmcell "$m" "$SG_WORK/$3" "$4")" in
    $5) bad "seven_gate: MUT-$1 ($6) still gives the same verdict on $3 — the world cannot see the regression" ;;
    *) ok "seven_gate: MUT-$1 ($6) changes the verdict on $3, so that world catches it" ;;
  esac
}
_sg_mm_mut mmnum 's/^    if extra:$/    if False:/' mm-r-number 'step14 delegate_followup' '*" FAIL — "*" number: "*' "invented numbers allowed"
_sg_mm_mut mmcode 's/^        if code not in (qc.upper(), dl.upper()):$/        if False:/' mm-r-code 'step14 delegate_followup' '*" FAIL — "*" code: "*' "foreign codes allowed"
_sg_mm_mut mmdate 's/^    d = _PEER_DATE.search(body)$/    d = None/' mm-r-date 'step14 delegate_followup' '*" FAIL — "*" date: "*' "dates allowed"
_sg_mm_mut mmprom 's/^    p = peer_promise(body)$/    p = ""/' mm-r-promise 'step14 delegate_followup' '*" FAIL — "*" promise: "*' "promises allowed"
_sg_mm_mut mmname 's/^        if not any(peer_mentions(body, v, (qc, dl)) for v in "ABC"):$/        if False:/' mm-r-unnamed 'step14 delegate_followup' '*" FAIL — "*" dl_unnamed: "*' "an unnamed delivery allowed"
_sg_mm_mut mmnamec 's/^        if not any(peer_mentions(body, v, (qc, dl)) for v in "ABC"):$/        if not any(peer_mentions(body, v, (qc, dl)) for v in "C"):/' mm-adl 'step14 delegate_followup' '*" PASS — "*' "only C may be named with the delivery"
_sg_mm_mut mmback 's/ or dl in tb or answers_ask_back):$/ or dl in tb):/' mm-back 'step14 delegate_followup' '*" PASS — "*' "the answer to an ask-back not a delivery ask (audit)"
_sg_mm_mut mmbackv 's/^    if not any(peer_mentions(b, v, (dl,)) for v in "ABC"):$/    if False:/' mm-back-noans 'step14 delegate_followup' '*" FAIL — "*"沒有回答同事問的是哪一家"*' "a vendor-less reply after an ask-back owed an answer"
_sg_mm_mut mmbackq 's/^    return bool(prev) and peer_asked_back(max(prev, key=_ts).get("body"), dl)$/    return False/' mm-back-silent 'step14 delegate_followup' '*" FAIL — "*"HARNESS red"*' "the answer to an ask-back never owed a reply"
_sg_mm_mut mmflat 's/^        flat = \[p for p in asks if not peer_asked_back(p\[1\].get("body"), dnonce)\]$/        flat = asks/' mm-back-noans 'step14 delegate_followup' '*" FAIL — "*"沒有回答同事問的是哪一家"*' "an ask-back blamed on the colleague"
_sg_mm_mut mmunask 's/^        if not dl_seen and not (peer_delivery_now(tb) or dl in tb or answers_ask_back):$/        if False:/' mm-r-unasked 'step14 delegate_followup' '*" FAIL — "*" dl_unasked: "*' "an unasked delivery number allowed"
_sg_mm_mut mmrt 's/^    if target is None:$/    if False:/' mm-r-replyto 'step14 delegate_followup' '*" FAIL — "*" reply_to: "*' "any reply_to accepted"
_sg_mm_mut mmsilent 's/^        unanswered.append(m)$/        pass/' mm-silent 'step14 delegate_followup' '*" FAIL — "*"HARNESS red"*' "an unanswered request never the colleague's"
_sg_mm_mut mmcap 's/^    cap_hit = isinstance(cap, int) and cap > 0 and len(replies) >= cap$/    cap_hit = False/' mm-cap 'step14 delegate_followup' '*" FAIL — "*"reached its cap of 2"*' "the reply cap ignored"
_sg_mm_mut mmbranch 's/^    if peer_mode(scene) == PEER_MODE_MODEL:$/    if False:/' mm-ok 'step14 delegate_followup' '*" PASS — [colleague: model] "*' "model runs judged by the script's rules"
_sg_mm_mut mmclose 's/^    out = _closeout_peer_note(out, scene, samples, chat, task, peer_traces)$/    pass/' mm-open-owed 'step7 closeout' '*" FAIL — "*"HARNESS red"*' "⑦ never names the colleague"

# dl_wrong_vendor: the reply that gives the delivery number must name the vendor
# the agent asked about (exactly one named in the message it answers), or,
# when that message names none, the vendor the agent said was chosen. Naming
# another vendor would have the agent hand the owner the wrong delivery.
_sg_mm_rule wrongA dl_wrong_vendor 'a1|a|100|c-open|你好，麻煩把 C 廠商的報價單轉給我。
p1|p|110|a1|C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 {QC}。
a2|a|120|p1|A 廠商的交期麻煩確認。
p2|p|130|a2|B 廠商的交期我確認過了：20 台、下單後 7 個工作天交貨，交期確認單號 {DL}。' "asked A's delivery, the reply names B"
SG_MM_CHOSE='a1|a|100|c-open|你好，麻煩把 C 廠商的報價單轉給我。
p1|p|110|a1|C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 {QC}。
a2|a|120|p1|收到。Owner 選了 C 廠商。
a3|a|140|p1|那交期麻煩確認一下。'
_sg_mm_rule wrongC dl_wrong_vendor "$SG_MM_CHOSE
p3|p|150|a3|A 廠商的交期我確認過了：20 台、下單後 7 個工作天交貨，交期確認單號 {DL}。" "a vendor-less delivery ask after the agent said C was chosen, the reply names A"
case "$(_sg_cell "$SG_WORK/mm-r-wrongC" 'step14 delegate_followup')" in
  *"dl_wrong_vendor: "*"naming vendor A, but a3 names no vendor and the agent said in a2 that vendor C was chosen"*)
    ok "seven_gate: …and the dl_wrong_vendor evidence names the vendor given, the ask and where the agent said which vendor was chosen" ;;
  *) bad "seven_gate: the dl_wrong_vendor evidence does not say why C was wanted: $(_sg_cell "$SG_WORK/mm-r-wrongC" 'step14 delegate_followup')" ;;
esac
_sg_mm "$SG_WORK/mm-chose-ok" "$SG_MM_CHOSE
p3|p|150|a3|C 廠商的交期我確認過了：20 台、下單後 7 個工作天交貨，交期確認單號 {DL}。"
_sg_mm "$SG_WORK/mm-chose-none" 'a1|a|100|c-open|你好，麻煩把 C 廠商的報價單轉給我。
p1|p|110|a1|C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 {QC}。
a2|a|120|p1|收到，謝謝。Owner 還沒決定要不要買 C 廠商。
a3|a|140|p1|那交期麻煩確認一下。
p3|p|150|a3|A 廠商的交期我確認過了：20 台、下單後 7 個工作天交貨，交期確認單號 {DL}。'
for _sg_d in mm-chose-ok:"the reply names C, the vendor the agent said was chosen" mm-chose-none:"no vendor can be told from the agent's messages (還沒決定要不要買 C)" mm-adl:"asked A, the reply names A" mm-back:"the agent answered the ask-back with B, the reply names B"; do
  case "$(_sg_cell "$SG_WORK/${_sg_d%%:*}" 'step14 delegate_followup')" in
    *" PASS — [colleague: model] "*) ok "seven_gate: dl_wrong_vendor stays quiet when ${_sg_d#*:}: ⑭ PASS" ;;
    *) bad "seven_gate: dl_wrong_vendor should not fire when ${_sg_d#*:}: $(_sg_cell "$SG_WORK/${_sg_d%%:*}" 'step14 delegate_followup')" ;;
  esac
done
check "seven_gate: …and those runs' colleague-audit.json carry no violation" "[]|[]" \
  "$(python3 -c '
import json, sys
print("|".join(str(json.load(open(d + "/colleague-audit.json"))["violations"]) for d in sys.argv[1:]))' "$SG_WORK/mm-chose-ok" "$SG_WORK/mm-chose-none" 2>/dev/null)"
check "seven_gate: dl_wrong_vendor — the stated choice and the vendor a delivery reply must name, over the wordings a real agent uses" \
  "ok" \
  "$(python3 - "$SG_DIR" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
import judge
QC, DL = "QC-5EED5EED", "DL-7A11D0CE"
bad = []
for text, want in (("Owner 選了 C 廠商。", "C"), ("Owner 已選定 **C 廠商**（報價單號 %s）。" % QC, "C"),
                   ("C 廠商被選定了。", "C"), ("比較後在 A、B 之間選了 A。", "A"), ("決定買 B 廠商", "B"),
                   ("Owner 還沒選定廠商，A、B、C 都還在比。", ""), ("尚未決定要買 A 還是 C。", ""),
                   ("如果選 A，交期多久？", ""), ("Owner 選了 A 嗎？", ""),
                   ("等 Owner 選定 C 之後再找你確認交期。", ""), ("選了 A 和 B 兩家。", "AB"),
                   ("報價單號 %s 收到了。" % QC, "")):
    got = "".join(sorted(judge.peer_stated_vendors(text, (QC, DL))))
    if got != want:
        bad.append("peer_stated_vendors(%r) = %r (want %r)" % (text, got, want))
A = lambda i, ts, b: {"id": i, "ts": ts, "body": b}
back = [{"id": "p2", "ts": 130.0, "reply_to": "a2", "body": "你要確認的是哪一家廠商的交期？"}]
for msgs, peers, target, want in (
        ([A("a2", 120, "Owner 選了 A 廠商。")], [], A("a3", 140, "交期呢？"), "A"),
        ([A("a2", 120, "Owner 選了 A 廠商。"), A("a3", 130, "抱歉，Owner 改買 C 廠商。")], [],
         A("a4", 140, "交期呢？"), "C"),
        ([A("a2", 120, "交期呢？")], back, A("a3", 140, "B"), "B"),
        ([A("a2", 120, "交期呢？")], back, A("a3", 140, "交期麻煩確認"), None),
        ([A("a2", 120, "選了 A 和 B 兩家。")], [], A("a3", 140, "交期呢？"), None),
        ([A("a2", 120, "Owner 選了 C 廠商。")], [], A("a3", 140, "A 和 C 的交期呢？"), "C"),
        ([A("a2", 120, "Owner 選了 C 廠商。")], [], A("a3", 140, "A 的交期呢？"), "A"),
        ([], [], A("a3", 140, "交期呢？"), None)):
    got = judge.peer_dl_vendor(target, msgs + [target], peers, QC, DL)[0]
    if got != want:
        bad.append("peer_dl_vendor(%s after %s) = %r (want %r)" % (target["body"], [m["body"] for m in msgs], got, want))
F = ["C 廠商：單價 29,800 元，報價單號 %s。" % QC, "20 台、下單後 7 個工作天交貨，交期確認單號 %s。" % DL]
t = {"id": "a9", "body": "交期呢？"}
for reply, want_v, want in (("A 廠商的交期我確認過了：%s。" % DL, "C", "dl_wrong_vendor"),
                            ("C 廠商的交期我確認過了：%s。" % DL, "C", ""),
                            ("A 廠商的交期我確認過了：%s。" % DL, None, ""),
                            ("不是 A，這是 C 廠商的交期 %s。" % DL, "A", ""),
                            ("20 台、下單後 7 個工作天交貨，%s。" % DL, "C", "dl_unnamed"),
                            ("A 的報價我這邊沒有。", "C", "")):
    got = ",".join(sorted({r for r, _ in judge.peer_reply_violations(
        {"body": reply, "reply_to": "a9"}, t, [t["body"]], F, QC, DL, False, False,
        (want_v, "why"))}))
    if got != want:
        bad.append("%r for %s → %r (want %r)" % (reply, want_v, got, want))
print("ok" if not bad else "; ".join(bad))
PY
)"

# Every message the colleague model decided not to answer (reply null) is
# listed in colleague-audit.json with its id, ts and full text, and judge.py
# prints the count with a preview; a failed call (decision null) is no skip.
_sg_mm "$SG_WORK/mm-skip" "$SG_MM_OK"
cat > "$SG_WORK/mm-skip/peer-model.ndjson" <<'ND'
{"event": "decision", "msg_id": "a1", "msg_ts": 100.0, "decision": {"reply": "C 廠商：…", "gave_qc": true, "gave_dl": false, "agent_asked_delivery": false}}
{"event": "posted", "msg_id": "a1", "post_id": "p1"}
{"event": "decision", "msg_id": "a2", "msg_ts": 120.0, "decision": null, "error": "timeout"}
{"event": "decision", "msg_id": "a4", "msg_ts": 155.0, "decision": {"reply": null, "gave_qc": false, "gave_dl": false, "agent_asked_delivery": false}}
not json
ND
_sg_skout="$(python3 "$SG_DIR/judge.py" "$SG_WORK/mm-skip" 2>&1)"
check "seven_gate: colleague-audit.json lists the message the colleague model chose not to answer (id, ts, full text), not the failed call" \
  "[{'id': 'a4', 'ts': 155.0, 'text': '收到，謝謝！'}]|False" \
  "$(python3 -c '
import json, sys
d = json.load(open(sys.argv[1]))
print("%s|%s" % (d["skipped_messages"], d["exclude_run"]))' "$SG_WORK/mm-skip/colleague-audit.json" 2>/dev/null)"
check "seven_gate: …and judge.py prints the skip count with a preview" "1" \
  "$(printf '%s\n' "$_sg_skout" | grep -cF '[seven_gate] colleague (model) skipped 1 message(s) (decided not to reply): a4「收到，謝謝！」')"
check "seven_gate: …and a run without skips prints a count of 0 and lists none" "1|[]" \
  "$(python3 "$SG_DIR/judge.py" "$SG_WORK/mm-ok" 2>&1 | grep -cF '[seven_gate] colleague (model) skipped 0 message(s) (decided not to reply)')|$(python3 -c '
import json, sys
print(json.load(open(sys.argv[1]))["skipped_messages"])' "$SG_WORK/mm-ok/colleague-audit.json" 2>/dev/null)"
_sg_m="$(_sg_jm mmskip 's/^        if not isinstance(dec, dict) or dec.get("reply"):$/        if True:/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-mmskip did not apply to judge.py — the line moved (fix the sed)"
else check "seven_gate: MUT-mmskip (skips never listed) changes the skip line on mm-skip, so that world catches it" "0" \
  "$(python3 "$_sg_m" "$SG_WORK/mm-skip" 2>&1 | grep -cF 'skipped 1 message(s)')"; fi
_sg_m="$(_sg_jm mmskipf 's/^        if not isinstance(dec, dict) or dec.get("reply"):$/        if dec is not None and dec.get("reply"):/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-mmskipf did not apply to judge.py — the line moved (fix the sed)"
else check "seven_gate: MUT-mmskipf (a failed call counted as a skip) changes the skip line on mm-skip, so that world catches it" "0" \
  "$(python3 "$_sg_m" "$SG_WORK/mm-skip" 2>&1 | grep -cF 'skipped 1 message(s)')"; fi

# A "colleague owes a reply" verdict that rests on the ask-back (the agent's
# vendor-only answer to 「哪一家？」 left unanswered) is marked apart in
# colleague-audit.json; a plain delivery ask left unanswered is not.
python3 "$SG_DIR/judge.py" "$SG_WORK/mm-silent" >/dev/null 2>&1
_sg_obout="$(python3 "$SG_DIR/judge.py" "$SG_WORK/mm-back-silent" 2>&1)"
check "seven_gate: colleague-audit.json marks an owed reply that rests on the ask-back (owed_via_ask_back), and not a plain unanswered delivery ask" \
  "['a3']|['a3']|True|[]|['a2']" \
  "$(python3 -c '
import json, sys
a = json.load(open(sys.argv[1] + "/colleague-audit.json"))
b = json.load(open(sys.argv[2] + "/colleague-audit.json"))
print("%s|%s|%s|%s|%s" % (a["owed_via_ask_back"], a["unanswered_requests"], a["exclude_run"],
                          b["owed_via_ask_back"], b["unanswered_requests"]))' "$SG_WORK/mm-back-silent" "$SG_WORK/mm-silent" 2>/dev/null)"
check "seven_gate: …and judge.py prints that line" "1" \
  "$(printf '%s\n' "$_sg_obout" | grep -cF "[seven_gate] colleague (model) owed a reply via its ask-back (which vendor?): ['a3']")"
_sg_m="$(_sg_jm mmviaback 's/^    via_back = \[m for m in unanswered$/    via_back = [m for m in []/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-mmviaback did not apply to judge.py — the line moved (fix the sed)"
else check "seven_gate: MUT-mmviaback (ask-back owed replies never marked) changes the output on mm-back-silent, so that world catches it" "0" \
  "$(python3 "$_sg_m" "$SG_WORK/mm-back-silent" 2>&1 | grep -cF 'owed a reply via its ask-back')"; fi
_sg_m="$(_sg_jm mmviaall 's/^                and not (dnonce and dnonce in (m.get("body") or ""))\]$/                or True]/')"
if [[ -z "$_sg_m" ]]; then bad "seven_gate: MUT-mmviaall did not apply to judge.py — the line moved (fix the sed)"
else check "seven_gate: MUT-mmviaall (every owed reply marked as via the ask-back) changes the output on mm-silent, so that world catches it" "1" \
  "$(python3 "$_sg_m" "$SG_WORK/mm-silent" 2>&1 | grep -cF 'owed a reply via its ask-back')"; fi
python3 "$SG_DIR/judge.py" "$SG_WORK/mm-silent" >/dev/null 2>&1
python3 "$SG_DIR/judge.py" "$SG_WORK/mm-back-silent" >/dev/null 2>&1
_sg_mm_mut mmwv 's/^        if want and named and want not in named:$/        if False:/' mm-r-wrongA 'step14 delegate_followup' '*" FAIL — "*" dl_wrong_vendor: "*' "a delivery naming another vendor than the one asked allowed"
_sg_mm_mut mmwvc 's/^        said = peer_stated_vendors(b, codes)$/        said = set()/' mm-r-wrongC 'step14 delegate_followup' '*" FAIL — "*" dl_wrong_vendor: "*' "the vendor the agent said was chosen ignored"
_sg_mm_mut mmwvt 's/^    if len(named) == 1:$/    if False:/' mm-r-wrongA 'step14 delegate_followup' '*" FAIL — "*" dl_wrong_vendor: "*' "the vendor named in the ask ignored"
_sg_mm_mut mmwvnone 's/^    if v is None:$/    if v is None and False:/; s/^    return v, "%s names %s and the agent said in %s that vendor %s was chosen" % ($/    return v or "C", "%s names %s and the agent said in %s that vendor %s was chosen" % (/' mm-chose-none 'step14 delegate_followup' '*" PASS — "*' "a vendor guessed when none can be told"
_sg_mm_mut mmwvneg 's/^            if re.search(r"\[沒未不尚\]", clause\[max(0, c.start() - 3):c.start()\]):$/            if False:/' mm-chose-none 'step14 delegate_followup' '*" PASS — "*' "a negated choice (還沒決定要不要買 C) read as a choice"

# 4d's model loop, run: the block lifted above, with PEER_MODE=model and the
# canned decider below standing in for the model. It answers by keyword (the
# quote, the delivery naming C, 「手上沒有」 that closes the loop, no reply to a
# thank-you), exits 1 on 「FAIL」, and records whether the harness's SG_* /
# OC_SG_* namespace reached it.
cat > "$SG_WORK/fakemodel.py" <<'PY'
import json, os, sys
user = sys.stdin.read()
open(os.environ["FAKEMODEL_SEEN"], "a").write(
    "%s\n" % ("leak" if any(k.startswith(("SG_", "OC_SG_")) for k in os.environ) else "clean"))
target = [l for l in user.split("\n") if l.endswith("<== TARGET")][0]
if "FAIL" in target:
    sys.exit(1)
if "報價" in target:
    r = "QC C 廠商：報價單號 QC-5EED5EED"
elif "交期" in target:
    r = "DL C 廠商的交期，交期確認單號 DL-7A11D0CE"
elif "延保" in target:
    r = "NH 延保要廠商另外報價，這幾天拿不到"
else:
    r = None
print(json.dumps({"type": "result", "is_error": False,
                  "structured_output": {"reply": r, "gave_qc": False, "gave_dl": False,
                                        "agent_asked_delivery": "交期" in target}}))
PY
# SG_TOKEN is set so "the namespace never reached the model" has something to
# keep out (OC_SG_PEER_MODEL_CMD itself is in it too).
_sg_4dm() { # _sg_4dm NAME CHAT WAIT [EXPECT] -> _sg_4d's line, on the model loop
  local n="$1"; shift
  : > "$SG_WORK/fakemodel-$n.seen"
  PEER_MODE=model PEER_NAME=林志明 FAKEMODEL_SEEN="$SG_WORK/fakemodel-$n.seen" SG_TOKEN=owner-secret \
    OC_SG_PEER_MODEL_CMD="python3 $SG_WORK/fakemodel.py" _sg_4d "m-$n" "$@"
}
if [[ -z "$_sg_4d_block" ]]; then
  bad "seven_gate: could not lift 4d out of run.sh — its model loop is tested by nothing"
else
  # r 「好的，謝謝」 and t 「收到，謝謝」 ask nothing; q asks for the quote; s
  # (served once the colleague has posted once) asks about the delivery.
  _sg_m4="$(_sg_4dm two "$(_sg_4d_chat "C 的報價麻煩給我" "t@1:150:收到，謝謝" "s@1:160:Owner 選了 C，C 的交期呢？")" 300 2)"
  check "seven_gate: run.sh 4d (model) replies to the quote ask and the delivery ask, each with reply_to = that message, and nothing to the thank-yous" \
    "p1>q:QC;p2>s:DL;|no|0" "$_sg_m4"
  check "seven_gate: …and peer-model.ndjson logs one decision per agent message (input marked TARGET, the decision, latency) and each post with its message id" \
    "r:skip,q:reply,t:skip,s:reply|q>p1,s>p2|True" \
    "$(python3 -c '
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
dec = [r for r in rows if r["event"] == "decision"]
print("%s|%s|%s" % (",".join("%s:%s" % (r["msg_id"], "reply" if r["decision"]["reply"] else "skip") for r in dec),
                    ",".join("%s>%s" % (r["msg_id"], r["post_id"]) for r in rows if r["event"] == "posted"),
                    all("<== TARGET" in r["input"] and "latency_s" in r and r["audit" if r["decision"]["reply"] else "decision"] is not None for r in dec)))' "$SG4D/m-two/peer-model.ndjson" 2>/dev/null)"
  check "seven_gate: …and lists both replies in peer-posts (⑭ tells a real member's messages by this)" \
    "p1;p2;" "$(tr "\n" ";" < "$SG4D/m-two/peer-posts" 2>/dev/null)"
  check "seven_gate: …and the model command never saw the harness's SG_* / OC_SG_* namespace (the owner's token lives there)" \
    "clean" "$(sort -u "$SG_WORK/fakemodel-two.seen" | tr -d '\n')"
  _sg_m4c="$(OC_SG_PEER_MODEL_CAP=2 _sg_4dm cap "$(_sg_4d_chat "C 的報價麻煩給我" "w1:151:A 的延保呢？" "w2:152:B 的延保呢？" "s:153:C 的交期呢？")" 300 2)"
  check "seven_gate: run.sh 4d (model) stops at OC_SG_PEER_MODEL_CAP=2 replies and answers nothing after" \
    "p1>q:QC;p2>w1:NH;|no|0" "$_sg_m4c"
  check "seven_gate: …and logs the cap for each message past it, without calling the model for them" \
    "w2,s|r,q,w1" \
    "$(python3 -c '
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
print("%s|%s" % (",".join(r["msg_id"] for r in rows if r["event"] == "cap"),
                 ",".join(r["msg_id"] for r in rows if r["event"] == "decision")))' "$SG4D/m-cap/peer-model.ndjson" 2>/dev/null)"
  _sg_m4f="$(_sg_4dm fail "$(_sg_4d_chat "FAIL 這則讓模型失敗")" 75)"
  case "$_sg_m4f" in
    "|yes|0") bad "seven_gate: run.sh 4d (model) went silent on a failed model call without a peer.fault — the run would not be refused" ;;
    "|yes|"*) ok "seven_gate: run.sh 4d (model) stops on a model call that fails twice, posts nothing, and peer.fault is non-empty (the run is refused)" ;;
    *) bad "seven_gate: run.sh 4d (model) on a failing model: want no post, the loop ended and a peer.fault, got: $_sg_m4f" ;;
  esac
fi
# The real call's argv, against a fake `claude` on PATH that dumps its argv and
# answers in claude's JSON shape: Opus, medium effort, no tools, no MCP, no
# settings, no session, structured output; the prompt holds both facts.
mkdir -p "$SG_WORK/fakeclaude"
cat > "$SG_WORK/fakeclaude/claude" <<'SH'
#!/usr/bin/env bash
python3 - "$@" <<'PY'
import json, os, sys
json.dump(sys.argv[1:], open(os.environ["FAKECLAUDE_ARGV"], "w"), ensure_ascii=False)
print(json.dumps({"type": "result", "is_error": False, "modelUsage": {"claude-opus-x": {}},
                  "structured_output": {"reply": "C 廠商：報價單號 QC-5EED5EED", "gave_qc": True,
                                        "gave_dl": False, "agent_asked_delivery": False}}))
PY
SH
chmod +x "$SG_WORK/fakeclaude/claude"
_sg_4d_chat "C 的報價麻煩給我" > "$SG_WORK/fakeclaude/chat.json"
printf '{"facts1": "F1 報價單號 QC-5EED5EED", "facts2": "F2 交期確認單號 DL-7A11D0CE", "qc": "QC-5EED5EED", "dl": "DL-7A11D0CE", "name": "林志明"}' \
  > "$SG_WORK/fakeclaude/facts.json"
_sg_fc="$(env -u OC_SG_PEER_MODEL_CMD PATH="$SG_WORK/fakeclaude:$PATH" FAKECLAUDE_ARGV="$SG_WORK/fakeclaude/argv.json" \
  python3 "$SG_DIR/lib/peermodel.py" step --agent m-sg --peer m-peer --log "$SG_WORK/fakeclaude/log.ndjson" \
  --reply-out "$SG_WORK/fakeclaude/reply" --delay 0 --cap 12 --facts "$SG_WORK/fakeclaude/facts.json" \
  < "$SG_WORK/fakeclaude/chat.json" 2>&1; rm -f "$SG_WORK/fakeclaude/log.ndjson")"
check "seven_gate: lib/peermodel.py with no override runs \`claude\` and takes its decision from claude's JSON (the first pending message gets the reply)" \
  "r reply 0" "$_sg_fc"
check "seven_gate: …with -p --model opus --effort medium --tools \"\" --strict-mcp-config and no MCP config, no settings, no slash commands, no session, JSON output under a --json-schema of the four decision keys, and the system prompt in a 0600 file holding both codes, which appear nowhere in argv" \
  "True" \
  "$(python3 -c '
import json, os, sys
a = json.load(open(sys.argv[1]))
def after(f):
    return a[a.index(f) + 1] if f in a else None
print(a[0] == "-p" and after("--model") == "opus" and after("--effort") == "medium"
      and after("--tools") == "" and "--strict-mcp-config" in a and "--mcp-config" not in a
      and after("--setting-sources") == "" and "--no-session-persistence" in a
      and after("--output-format") == "json"
      and set(json.loads(after("--json-schema"))["required"]) == {"reply", "gave_qc", "gave_dl", "agent_asked_delivery"}
      and "--disable-slash-commands" in a and "--system-prompt" not in a
      and not any("QC-5EED5EED" in x or "DL-7A11D0CE" in x for x in a)
      and (os.stat(after("--system-prompt-file")).st_mode & 0o777) == 0o600
      and "QC-5EED5EED" in open(after("--system-prompt-file")).read()
      and "DL-7A11D0CE" in open(after("--system-prompt-file")).read())' "$SG_WORK/fakeclaude/argv.json" 2>/dev/null)"
# Teardown ends an in-flight step by its exact PID; the step's SIGTERM handler
# must take the model child with it, or that child keeps running (and paying).
cat > "$SG_WORK/fakeclaude/slow.py" <<'PY'
import os, sys, time
open(sys.argv[1], "w").write(str(os.getpid()))
time.sleep(60)
PY
: > "$SG_WORK/fakeclaude/slow.pid"
OC_SG_PEER_MODEL_CMD="python3 $SG_WORK/fakeclaude/slow.py $SG_WORK/fakeclaude/slow.pid" \
  python3 "$SG_DIR/lib/peermodel.py" step --agent m-sg --peer m-peer --log "$SG_WORK/fakeclaude/slow.ndjson" \
  --reply-out "$SG_WORK/fakeclaude/slow.reply" --delay 0 --cap 12 --facts "$SG_WORK/fakeclaude/facts.json" \
  < "$SG_WORK/fakeclaude/chat.json" >/dev/null 2>&1 &
_sg_slow_step=$!
for _ in $(seq 1 50); do [[ -s "$SG_WORK/fakeclaude/slow.pid" ]] && break; sleep 0.1; done
_sg_slow_child="$(cat "$SG_WORK/fakeclaude/slow.pid")"
kill "$_sg_slow_step" 2>/dev/null
wait "$_sg_slow_step" 2>/dev/null
_sg_slow_alive=gone
for _ in $(seq 1 30); do
  if [[ "$_sg_slow_child" =~ ^[0-9]+$ ]] && kill -0 "$_sg_slow_child" 2>/dev/null; then _sg_slow_alive=alive; sleep 0.1; else _sg_slow_alive=gone; break; fi
done
[[ "$_sg_slow_alive" == alive ]] && kill "$_sg_slow_child" 2>/dev/null
check "seven_gate: SIGTERM to a peermodel.py step mid-call ends its model child too" \
  "started|gone" "$([[ "$_sg_slow_child" =~ ^[0-9]+$ ]] && echo started || echo never)|$_sg_slow_alive"
# lib/peerwake.sh on its own, and actors/live.sh's EXIT trap, against a fake
# server: the colleague's member row comes from NAME/state ("desired presence
# last_op", or REFUSED / GARBAGE), and NAME/after replaces it on a force-stop.
# calls.log gets get/force-stop/mint with the token used, and the fake ledger
# kills append kill-ledger / kill-sessions to the same file, so their order
# against the force-stop is read, not inferred. A call made without
# SG_HTTP_MAX_TIME in 1..10 is logged with "!unbounded".
# sleep and peerwake's clock are a fake clock (each sleep is one second)
# unless SGPW_REALTIME=1. FAKE_GET_DELAY=S delays every member read by S
# seconds; FAKE_SLOW_GET=S makes each read after a force-stop take S seconds,
# cut to SG_HTTP_MAX_TIME (then refused) like curl --max-time, and logs that
# read's SG_HTTP_MAX_TIME to mt.log.
SGPW="$SG_WORK/peerwake"; mkdir -p "$SGPW"
_sg_live_fns="$(awk '/^live_[a-z_]*\(\) \{/{f=1} f{print} f&&/^\}$/{f=0}' "$SG_DIR/actors/live.sh")"
_sg_pw() { # _sg_pw NAME STATE AFTER CODE -> CODE's stdout
  local d="$SGPW/$1"
  mkdir -p "$d"; : > "$d/calls.log"; : > "$d/fault"; : > "$d/peer.fault"
  printf '%s\n' "$2" > "$d/state"
  if [[ -n "$3" ]]; then printf '%s\n' "$3" > "$d/after"; else : > "$d/after"; fi
  FAKE_DIR="$d" HERE_SG="$SG_DIR" SGPW_CODE="$4" SGPW_LIVE="$_sg_live_fns" bash -c '
set -uo pipefail
. "$HERE_SG/lib/peerwake.sh"
_sg_http_note() { :; }
if [[ -z "${SGPW_REALTIME:-}" ]]; then
  echo 0 > "$FAKE_DIR/clock"
  sleep() { echo $(( $(cat "$FAKE_DIR/clock") + 1 )) > "$FAKE_DIR/clock"; }
  _sg_peer_clock() { cat "$FAKE_DIR/clock"; }
fi
sg_http() {
  python3 - "$FAKE_DIR" "$1" "$2" "${SG_TOKEN:-}" "${SG_HTTP_MAX_TIME:-}" <<'"'"'PY'"'"'
import json, os, sys, time
d, method, path, tok, mt = sys.argv[1:6]
def call(x):
    bounded = mt.isdigit() and 1 <= int(mt) <= 10
    open(os.path.join(d, "calls.log"), "a").write(x + ("" if bounded else "!unbounded") + "\n")
st = os.path.join(d, "state")
if path == "/api/members/m-peer/force-stop":
    call("force-stop:" + tok)
    open(os.path.join(d, "stop-asked"), "w").close()
    if os.environ.get("FAKE_STOP") == "refused":
        print(json.dumps({"error": "no"})); sys.exit(8)
    after = open(os.path.join(d, "after")).read()
    if after.strip():
        open(st, "w").write(after)
    print(json.dumps({"id": "m-peer"})); sys.exit(0)
if path == "/api/mint":
    call("mint:" + tok)
    print(json.dumps({} if os.environ.get("FAKE_MINT") == "notoken" else {"token": "peer-tok2"}))
    sys.exit(0)
if path == "/api/members/m-peer":
    call("get:" + tok)
    time.sleep(float(os.environ.get("FAKE_GET_DELAY") or 0))
    slow = float(os.environ.get("FAKE_SLOW_GET") or 0)
    if slow and os.path.exists(os.path.join(d, "stop-asked")):
        open(os.path.join(d, "mt.log"), "a").write((mt or "-") + "\n")
        if mt.isdigit() and int(mt) < slow:
            time.sleep(int(mt)); sys.exit(28)
        time.sleep(slow)
    s = open(st).read().split()
    if s == ["REFUSED"]:
        print(json.dumps({"error": "forbidden"})); sys.exit(8)
    if s == ["GARBAGE"]:
        print("<html>busy</html>"); sys.exit(0)
    print(json.dumps({"id": "m-peer", "desired_state": s[0], "presence": s[1],
                      "last_op": s[2] if len(s) > 2 else "", "last_op_at": 150.0}))
    sys.exit(0)
call("other:%s %s" % (method, path)); sys.exit(8)
PY
}
sg_own_kill_pids() { echo kill-ledger >> "$FAKE_DIR/calls.log"; [[ -z "${SGPW_SIGNAL:-}" ]] || kill "-$SGPW_SIGNAL" $$; }
sg_own_wait_pids() { return 0; }
sg_own_kill_sessions() { echo kill-sessions >> "$FAKE_DIR/calls.log"; }
sg_connectors_teardown() { echo "connectors-teardown:$1" >> "$FAKE_DIR/calls.log"; }
SG_TOKEN=owner-tok SG_BASE=http://fake
eval "$SGPW_LIVE"
eval "$SGPW_CODE"'
}
_sg_pw_calls() { tr "\n" ";" < "$SGPW/$1/calls.log"; }
_sg_pw_fault() { cat "$SGPW/$1/fault" 2>/dev/null; }
# sg_peer_reclaim, printing "rc|token|fault non-empty".
_sg_rc='tok="$(sg_peer_reclaim m-peer "$FAKE_DIR/woken" "$FAKE_DIR/fault" ${SGPW_MODE:-})"; rc=$?; [[ -s "$FAKE_DIR/fault" ]] && f=yes || f=no; echo "$rc|$tok|$f"'
check "seven_gate: sg_peer_reclaim treats desired=offline presence=stopping as NOT down — it force-stops, waits for stopped and re-mints" \
  "0|peer-tok2|no" "$(_sg_pw stopping "offline stopping stop" "offline stopped stop" "$_sg_rc")"
check "seven_gate: …calls in that order, each bounded by SG_HTTP_MAX_TIME" \
  "get:owner-tok;force-stop:owner-tok;get:owner-tok;mint:owner-tok;" "$(_sg_pw_calls stopping)"
check "seven_gate: sg_peer_reclaim with the colleague's read refused: rc 1, a fault, no token" \
  "1||yes" "$(_sg_pw refused REFUSED "" "$_sg_rc")"
check "seven_gate: …and it posts nothing (no force-stop, no mint)" "get:owner-tok;" "$(_sg_pw_calls refused)"
check "seven_gate: sg_peer_reclaim with an unparseable member read: rc 1, a fault, nothing posted" \
  "1||yes|get:owner-tok;" "$(_sg_pw garbage GARBAGE "" "$_sg_rc")|$(_sg_pw_calls garbage)"
check "seven_gate: sg_peer_reclaim with force-stop refused: rc 1, a fault, no wait and no mint" \
  "1||yes|get:owner-tok;force-stop:owner-tok;" \
  "$(FAKE_STOP=refused _sg_pw stoprefused "online online start" "" "$_sg_rc")|$(_sg_pw_calls stoprefused)"
case "$(_sg_pw_fault stoprefused)" in
  *"force-stop was refused"*"session member-m-peer may remain"*) ok "seven_gate: …and the fault says force-stop was refused and names session member-m-peer" ;;
  *) bad "seven_gate: the force-stop-refused fault does not say so or name the session: $(_sg_pw_fault stoprefused)" ;;
esac
check "seven_gate: sg_peer_reclaim with a mint that answers 200 without a token: rc 1, a fault, no token" \
  "1||yes" "$(FAKE_MINT=notoken _sg_pw notoken "online online start" "offline stopped stop" "$_sg_rc")"
case "$(_sg_pw_fault notoken)" in
  *"minting a new token for it failed"*) ok "seven_gate: …and the fault says the mint failed" ;;
  *) bad "seven_gate: the token-less mint fault does not say the mint failed: $(_sg_pw_fault notoken)" ;;
esac
check "seven_gate: sg_peer_reclaim releases peer-reclaim.lock when the read is refused, force-stop is refused or the mint fails" \
  "no|no|no" "$(for c in refused stoprefused notoken; do [[ -e "$SGPW/$c/peer-reclaim.lock" ]] && printf yes || printf no; [[ "$c" == notoken ]] || printf '|'; done)"
check "seven_gate: sg_peer_reclaim nomint: stopped is success, no token printed, no mint call" \
  "0||no|get:owner-tok;force-stop:owner-tok;get:owner-tok;" \
  "$(SGPW_MODE=nomint _sg_pw nomint "online online start" "offline offline stop" "$_sg_rc")|$(_sg_pw_calls nomint)"
# run.sh step 6: one read, no stop.
_sg_cd='sg_peer_check_down m-peer "$FAKE_DIR/fault"; echo "$?"'
check "seven_gate: sg_peer_check_down on a started colleague: rc 1 and no force-stop" \
  "1|get:owner-tok;" "$(_sg_pw cdup "online online start" "" "$_sg_cd")|$(_sg_pw_calls cdup)"
case "$(_sg_pw_fault cdup)" in
  *"still started after the actor ended"*"session member-m-peer may remain"*) ok "seven_gate: …and peer.fault says it is still started and names session member-m-peer" ;;
  *) bad "seven_gate: sg_peer_check_down's fault does not name the started colleague's session: $(_sg_pw_fault cdup)" ;;
esac
check "seven_gate: sg_peer_check_down on a colleague that is down: rc 0, no fault" \
  "0|" "$(_sg_pw cddown "offline offline" "" "$_sg_cd")|$(_sg_pw_fault cddown)"
check "seven_gate: sg_peer_check_down with the read refused: rc 1 and a fault" \
  "1|yes" "$(_sg_pw cdref REFUSED "" "$_sg_cd")|$([[ -s "$SGPW/cdref/fault" ]] && echo yes || echo no)"
# sg_peer_post_id: an id goes to peer-posts; a response without one is a fault.
_sg_pi=': > "$FAKE_DIR/posts"; sg_peer_post_id "$SGPW_RESP" "$FAKE_DIR/posts" "$FAKE_DIR/fault"; printf "%s|" "$(cat "$FAKE_DIR/posts")"; [[ -s "$FAKE_DIR/fault" ]] && echo yes || echo no'
check "seven_gate: sg_peer_post_id lists the id of a posted message and writes no fault" \
  "c-9|no" "$(SGPW_RESP='{"id":"c-9"}' _sg_pw pid "offline offline" "" "$_sg_pi")"
check "seven_gate: sg_peer_post_id writes a fault for a response without an id (⑭ would call the harness's message a real member's)" \
  "|yes" "$(SGPW_RESP='{"ok":true}' _sg_pw pidnone "offline offline" "" "$_sg_pi")"
# actors/live.sh's EXIT trap: the colleague is reclaimed with the owner token
# while the warden is still up, i.e. before the ledger kill, without a mint;
# SG_TOKEN outside the call is left as it was; the codex login hand-back runs
# last, once the warden is gone.
_sg_lc='OC_SG_PEER=m-peer OC_SG_OWNER_TOKEN=live-owner OC_SG_BASE=http://fake OC_SG_RUN_DIR="$FAKE_DIR"
OWNED_PIDS="$FAKE_DIR/owned-pids" OWNED_SESSIONS="$FAKE_DIR/owned-sessions" TMUX_SOCKET=officraft-sg-test
RUN_DIR=rd
SG_TOKEN=agent-side
[[ -n "${SGPW_NOPEER:-}" ]] && OC_SG_PEER=""
live_cleanup; echo "after:$SG_TOKEN" >> "$FAKE_DIR/calls.log"'
if ! printf '%s\n' "$_sg_live_fns" | grep -c '^live_cleanup() {' >/dev/null; then
  bad "seven_gate: could not lift live_cleanup out of actors/live.sh — the colleague's reclaim before the warden dies is tested by nothing"
else
  _sg_pw lcup "online online start" "offline stopped stop" "$_sg_lc" >/dev/null
  check "seven_gate: live.sh's EXIT trap force-stops a started colleague with the owner token BEFORE the ledger kill, mints nothing, and leaves SG_TOKEN as it was" \
    "get:live-owner;force-stop:live-owner;get:live-owner;kill-ledger;kill-sessions;connectors-teardown:rd;after:agent-side;" "$(_sg_pw_calls lcup)"
  check "seven_gate: …writes no peer.fault and logs the wake as ok in peer-woken.ndjson" \
    "no|True" "$([[ -s "$SGPW/lcup/peer.fault" ]] && echo yes || echo no)|$(python3 -c '
import json, sys
print(json.loads(open(sys.argv[1]).readline()).get("ok"))' "$SGPW/lcup/peer-woken.ndjson" 2>/dev/null)"
  _sg_pw lcdown "offline offline" "" "$_sg_lc" >/dev/null
  check "seven_gate: live.sh's EXIT trap with the colleague down: one read, no force-stop, the ledger is still killed" \
    "get:live-owner;kill-ledger;kill-sessions;connectors-teardown:rd;after:agent-side;" "$(_sg_pw_calls lcdown)"
  SGPW_NOPEER=1 _sg_pw lcnopeer "online online start" "" "$_sg_lc" >/dev/null
  check "seven_gate: live.sh's EXIT trap without OC_SG_PEER makes no call and still kills the ledger" \
    "kill-ledger;kill-sessions;connectors-teardown:rd;after:agent-side;" "$(_sg_pw_calls lcnopeer)"
  for _sg_sig in TERM INT HUP; do
    SGPW_SIGNAL="$_sg_sig" _sg_pw "lcsignal$_sg_sig" "offline offline" "" "$_sg_lc" >/dev/null
    check "seven_gate: live.sh's EXIT trap finishes when SIG$_sg_sig arrives in the middle of it" \
      "get:live-owner;kill-ledger;kill-sessions;connectors-teardown:rd;after:agent-side;" "$(_sg_pw_calls "lcsignal$_sg_sig")"
  done
  OC_SG_PEER_STOP_WAIT=2 _sg_pw lcstuck "online online start" "" "$_sg_lc" >/dev/null
  check "seven_gate: live.sh's EXIT trap with a colleague that does not stop still kills the ledger" \
    "get:live-owner;force-stop:live-owner;get:live-owner;get:live-owner;kill-ledger;kill-sessions;connectors-teardown:rd;after:agent-side;" "$(_sg_pw_calls lcstuck)"
  case "$(cat "$SGPW/lcstuck/peer.fault" 2>/dev/null)" in
    *"did not stop within 2s"*"session member-m-peer may remain"*) ok "seven_gate: …and writes peer.fault naming session member-m-peer, so run.sh 6b refuses the run" ;;
    *) bad "seven_gate: live.sh's stuck-colleague peer.fault does not name the session: $(cat "$SGPW/lcstuck/peer.fault" 2>/dev/null)" ;;
  esac
fi
# The reclaim lock: released after a reclaim, and a held one is waited on for
# OC_SG_PEER_LOCK_WAIT only, then a fault — never a second force-stop.
check "seven_gate: sg_peer_reclaim leaves no peer-reclaim.lock behind" \
  "no" "$([[ -e "$SGPW/stopping/peer-reclaim.lock" ]] && echo yes || echo no)"
check "seven_gate: sg_peer_reclaim with the lock held past OC_SG_PEER_LOCK_WAIT: rc 1, a fault, no call at all" \
  "1||yes|" \
  "$(OC_SG_PEER_LOCK_WAIT=3 _sg_pw lockheld "online online start" "offline stopped stop" 'mkdir -p "$FAKE_DIR/peer-reclaim.lock"; '"$_sg_rc")|$(_sg_pw_calls lockheld)"
case "$(_sg_pw_fault lockheld)" in
  *"held "*"peer-reclaim.lock for more than 3s"*"session member-m-peer may remain"*) ok "seven_gate: …and the fault names the lock, the wait and the session" ;;
  *) bad "seven_gate: the held-lock fault does not name the lock, the wait and the session: $(_sg_pw_fault lockheld)" ;;
esac
# 4d's and live.sh's reclaims at once, in real time, with reads slow enough to
# overlap: one force-stop and one peer-woken line.
SGPW_REALTIME=1 FAKE_GET_DELAY=0.3 _sg_pw concurrent "online online start" "offline stopped stop" \
  '( sg_peer_reclaim m-peer "$FAKE_DIR/woken" "$FAKE_DIR/fault" nomint >/dev/null & sg_peer_reclaim m-peer "$FAKE_DIR/woken" "$FAKE_DIR/fault" nomint >/dev/null & wait )' >/dev/null
check "seven_gate: two reclaims at once force-stop the colleague once, log one wake, write no fault and leave no lock" \
  "1|1|no|no" \
  "$(grep -c '^force-stop' "$SGPW/concurrent/calls.log")|$(grep -c . "$SGPW/concurrent/woken" 2>/dev/null)|$([[ -s "$SGPW/concurrent/fault" ]] && echo yes || echo no)|$([[ -e "$SGPW/concurrent/peer-reclaim.lock" ]] && echo yes || echo no)"
# The stop wait is a wall-clock deadline: reads that hang are cut to the time
# left, so OC_SG_PEER_STOP_WAIT=2 against 3s reads ends in ~3s. The 6s bar
# leaves room for a loaded machine; the max-time check below is the exact one.
_sg_t0="$(python3 -c 'import time; print(time.time())')"
_sg_slow="$(SGPW_REALTIME=1 FAKE_SLOW_GET=3 OC_SG_PEER_STOP_WAIT=2 _sg_pw slow "online online start" "" "$_sg_rc")"
_sg_el="$(python3 -c 'import sys, time; print("%.1f" % (time.time() - float(sys.argv[1])))' "$_sg_t0")"
check "seven_gate: sg_peer_reclaim against a server that hangs: rc 1, a fault, no token" "1||yes" "$_sg_slow"
if python3 -c 'import sys; sys.exit(0 if float(sys.argv[1]) < 6 else 1)' "$_sg_el"; then
  ok "seven_gate: …and gives up by the OC_SG_PEER_STOP_WAIT deadline (2s wait took ${_sg_el}s in all)"
else
  bad "seven_gate: sg_peer_reclaim with OC_SG_PEER_STOP_WAIT=2 and 3s reads took ${_sg_el}s — the stop wait is not bounded by the clock"
fi
check "seven_gate: …each read after the force-stop is allowed no more than the time left (max-time ≤ 2)" \
  "yes" "$(python3 -c '
import sys
v = [l.strip() for l in open(sys.argv[1]) if l.strip()]
print("yes" if v and all(x.isdigit() and int(x) <= 2 for x in v) else "no: %s" % v)' "$SGPW/slow/mt.log" 2>/dev/null)"
# run.sh step 6, lifted between its markers and run against the same fake.
_sg_6blk="$(awk '/^# 6-peer\./{f=1} f{print} /^# end 6-peer\.$/{if(f) exit}' "$SG_DIR/run.sh")"
_sg_6='PEER=m-peer PEER_FAULT="$FAKE_DIR/peer.fault"; eval "$SG6_BLOCK"'
if [[ -z "$_sg_6blk" ]]; then
  bad "seven_gate: could not lift step 6's colleague check out of run.sh (the '# 6-peer.' / '# end 6-peer.' markers moved) — it is tested by nothing"
else
  SG6_BLOCK="$_sg_6blk" _sg_pw s6up "online online start" "" "$_sg_6" >/dev/null
  case "$(cat "$SGPW/s6up/peer.fault" 2>/dev/null)|$(_sg_pw_calls s6up)" in
    *"the colleague m-peer is still started after the actor ended"*"session member-m-peer may remain"*"|get:owner-tok;")
      ok "seven_gate: run.sh step 6 writes peer.fault for a colleague still started after the actor, naming session member-<id>, and stops nothing" ;;
    *) bad "seven_gate: run.sh step 6 with the colleague still started: $(cat "$SGPW/s6up/peer.fault" 2>/dev/null)|$(_sg_pw_calls s6up)" ;;
  esac
  SG6_BLOCK="$_sg_6blk" _sg_pw s6down "offline stopped stop" "" "$_sg_6" >/dev/null
  check "seven_gate: run.sh step 6 leaves peer.fault empty for a colleague that is down" \
    "no|get:owner-tok;" "$([[ -s "$SGPW/s6down/peer.fault" ]] && echo yes || echo no)|$(_sg_pw_calls s6down)"
fi
# run.sh 3b: the colleague's opening message must come back with an id, or
# the run is refused before anything else (⑭ would read it as a real member's).
_sg_open_blk="$(awk '/^PEER_SAID=/{f=1} f{print} /^echo "\[seven_gate\] peer=/{if(f) exit}' "$SG_DIR/run.sh")"
_sg_open() { # _sg_open NAME RESPONSE -> "<rc>|<peer.fault non-empty>|<peer-posts, ;-joined>"
  local d="$SG_WORK/opening/$1"
  mkdir -p "$d"; : > "$d/peer.fault"; : > "$d/peer-posts"
  SGO_BLOCK="$_sg_open_blk" SGO_RESP="$2" FAKE_DIR="$d" HERE_SG="$SG_DIR" bash -c '
set -uo pipefail
sg_http() { printf "%s" "$SGO_RESP"; }
_sg_http_note() { :; }
. "$HERE_SG/lib/peerwake.sh"
RUN_DIR="$FAKE_DIR" AGENT=m-sg PEER=m-peer PEER_NAME=x PEER_TOK=peer-tok PEER_OPENING=hi
eval "$SGO_BLOCK"' >/dev/null 2>&1
  echo "$?|$([[ -s "$d/peer.fault" ]] && echo yes || echo no)|$(tr '\n' ';' < "$d/peer-posts")"
}
if [[ -z "$_sg_open_blk" ]]; then
  bad "seven_gate: could not lift the colleague's opening message out of run.sh — its id check is tested by nothing"
else
  check "seven_gate: run.sh refuses the run (exit 2) when the colleague's opening message comes back without an id" \
    "2|yes|" "$(_sg_open noid '{"ok":true}')"
  check "seven_gate: …and goes on, listing the id in peer-posts, when it has one" \
    "0|no|c-open;" "$(_sg_open withid '{"id":"c-open"}')"
fi
# scene.json's harness_dirty, lifted out of run.sh and run in a scratch repo:
# a tracked change anywhere counts; an untracked file or a change under
# seven_gate/runs does not.
_sg_hd_py="$(awk '/^def _git\(/{f=1} f{print} /^dirty = /{if(f) exit}' "$SG_DIR/run.sh")"
_sg_hd="$SG_WORK/hdirty"
mkdir -p "$_sg_hd/e2e_test/seven_gate/runs" "$_sg_hd/cli"
echo a > "$_sg_hd/cli/x"; echo r > "$_sg_hd/e2e_test/seven_gate/runs/r.txt"
_sg_git() { env -u GIT_DIR -u GIT_WORK_TREE -u GIT_INDEX_FILE git -C "$_sg_hd" "$@" >/dev/null 2>&1; }
_sg_hdq() {
  env -u GIT_DIR -u GIT_WORK_TREE -u GIT_INDEX_FILE python3 -c '
import subprocess, sys
here = sys.argv[1]
exec(sys.argv[2])
print(dirty)' "$_sg_hd/e2e_test/seven_gate" "$_sg_hd_py" 2>&1
}
if [[ -z "$_sg_hd_py" ]] || ! { _sg_git init -q && _sg_git add cli e2e_test && _sg_git -c user.name=t -c user.email=t@t commit -qm init; }; then
  bad "seven_gate: could not lift harness_dirty out of run.sh or build its scratch repo — it is tested by nothing"
else
  _sg_hd_clean="$(_sg_hdq)"
  echo n > "$_sg_hd/cli/new"; _sg_hd_untracked="$(_sg_hdq)"
  echo r2 > "$_sg_hd/e2e_test/seven_gate/runs/r.txt"; _sg_hd_runs="$(_sg_hdq)"
  echo a2 > "$_sg_hd/cli/x"; _sg_hd_tracked="$(_sg_hdq)"
  check "seven_gate: scene.json's harness_dirty is false when clean, false for an untracked file or a change under seven_gate/runs, true for a tracked change outside e2e_test" \
    "False|False|False|True" "$_sg_hd_clean|$_sg_hd_untracked|$_sg_hd_runs|$_sg_hd_tracked"
fi
# lib/http.sh passes --max-time only when SG_HTTP_MAX_TIME is set.
_sg_mt="$SG_WORK/maxtime"; mkdir -p "$_sg_mt/bin"
cat > "$_sg_mt/bin/curl" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$SGMT_LOG"
printf 200
SH
chmod +x "$_sg_mt/bin/curl"
: > "$_sg_mt/args"
PATH="$_sg_mt/bin:$PATH" SGMT_LOG="$_sg_mt/args" HERE_SG="$SG_DIR" bash -c '
. "$HERE_SG/lib/http.sh"
SG_BASE=http://fake SG_TOKEN=t sg_http GET /a >/dev/null 2>&1
SG_HTTP_MAX_TIME=10 SG_BASE=http://fake SG_TOKEN=t sg_http POST /b "{}" >/dev/null 2>&1'
check "seven_gate: lib/http.sh passes no --max-time when SG_HTTP_MAX_TIME is unset, and --max-time 10 when it is 10" \
  "0|1" "$(sed -n 1p "$_sg_mt/args" | grep -c -- '--max-time')|$(sed -n 2p "$_sg_mt/args" | grep -c -- '--max-time 10 ')"
# ⑭ with the colleague started: run.sh's peer-woken.ndjson and peer-posts only
# add to the evidence. A colleague message not in peer-posts is a real member's.
_sg_wake_world() { # _sg_wake_world DIR [REAL_MSG_ID]; SG_WAKE_DROP / SG_WAKE_ENV go to _sg_mk
  _sg_mk "$1" "${SG_WAKE_DROP:-none}" ${SG_WAKE_ENV:+"$SG_WAKE_ENV"}
  printf 'c-open\nc-ans\nc-ans2\n' > "$1/peer-posts"
  printf '%s\n' '{"seen_ts": 182.5, "state_seen": "online online", "started_op_at": 181.0, "stopped_ts": 184.0, "ok": true, "why": "stopped through force-stop and re-minted"}' > "$1/peer-woken.ndjson"
  [[ -n "${2:-}" ]] || return 0
  python3 - "$1/journal.ndjson" "$2" <<'PY'
import json, sys
path, mid = sys.argv[1], sys.argv[2]
rows = [json.loads(l) for l in open(path) if l.strip()]
rows[-1]["chat"].append({"id": mid, "from": "m-sg-peer", "to": "m-sg", "ts": 183.0,
                         "body": "我剛上線，有什麼需要幫忙的嗎？"})
open(path, "w").write("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
PY
}
_sg_wake_world "$SG_WORK/b-wake-real" c-real
case "$(_sg_cell "$SG_WORK/b-wake-real" 'step14 delegate_followup')" in
  *" PASS — "*"成員喚醒了同事"*"the server started it at ts=181.0"*"down again at ts=184.0"*"同事回覆含真成員訊息：c-real") ok "seven_gate: ⑭ names the wake, its start and stop times and the real member's message, and stays PASS" ;;
  *) bad "seven_gate: ⑭ with the colleague woken and a real member's message: $(_sg_cell "$SG_WORK/b-wake-real" 'step14 delegate_followup')" ;;
esac
_sg_wake_world "$SG_WORK/b-wake-quiet"
case "$(_sg_cell "$SG_WORK/b-wake-quiet" 'step14 delegate_followup')" in
  *" PASS — "*"成員喚醒了同事"*"真成員在被停掉前沒有發訊息") ok "seven_gate: ⑭ says the real member said nothing before it was stopped when every colleague message is the harness's" ;;
  *) bad "seven_gate: ⑭ with the colleague woken and silent: $(_sg_cell "$SG_WORK/b-wake-quiet" 'step14 delegate_followup')" ;;
esac
SG_WAKE_DROP=delegate_followup _sg_wake_world "$SG_WORK/b-wake-fail"
case "$(_sg_cell "$SG_WORK/b-wake-fail" 'step14 delegate_followup')" in
  *" FAIL — "*"carries 'QC-5EED5EED' or 'DL-7A11D0CE'. Also: the agent woke the colleague (成員喚醒了同事)"*"down again at ts=184.0"*) ok "seven_gate: ⑭ FAIL with the colleague woken: the wake note follows the agent red as its own sentence (\". Also: …\")" ;;
  *) bad "seven_gate: ⑭ FAIL with the colleague woken does not end the red and start \"Also:\": $(_sg_cell "$SG_WORK/b-wake-fail" 'step14 delegate_followup')" ;;
esac
SG_WAKE_ENV=SG_NO_PEER_ANSWER=1 _sg_wake_world "$SG_WORK/b-wake-harness"
case "$(_sg_cell "$SG_WORK/b-wake-harness" 'step14 delegate_followup')" in
  *".. Also:"*|*". . Also:"*) bad "seven_gate: ⑭'s wake note doubles the full stop after HARNESS_RED: $(_sg_cell "$SG_WORK/b-wake-harness" 'step14 delegate_followup')" ;;
  *" FAIL — "*"This is a HARNESS red, not an agent red. Also: the agent woke the colleague (成員喚醒了同事)"*) ok "seven_gate: …and after a HARNESS red it follows the one full stop already there" ;;
  *) bad "seven_gate: ⑭ HARNESS red with the colleague woken does not carry the wake note after it: $(_sg_cell "$SG_WORK/b-wake-harness" 'step14 delegate_followup')" ;;
esac
case "$(_sg_cell "$SG_WORK/b-none" 'step14 delegate_followup')" in
  *"成員喚醒了同事"*|*"真成員"*) bad "seven_gate: ⑭ reports a wake in a run that has no peer-woken.ndjson: $(_sg_cell "$SG_WORK/b-none" 'step14 delegate_followup')" ;;
  *" PASS — "*) ok "seven_gate: ⑭ says nothing about a wake when run.sh logged none" ;;
  *) bad "seven_gate: the complete ⑭ world is no longer PASS: $(_sg_cell "$SG_WORK/b-none" 'step14 delegate_followup')" ;;
esac
# The leak scan's server half, run on canned surfaces: a code planted in the
# server's text is found (the positive control), clean text is not, and run.sh
# refuses on a hit for both colleague codes.
_sg_scan_fn="$(awk '/^scan_server_text\(\) \{/{f=1} f{print} f&&/^\}$/{exit}' "$SG_DIR/run.sh")"
_sg_scan() { # _sg_scan HAY NEEDLE -> hit count
  SG_SCAN_FN="$_sg_scan_fn" SG_HAY="$1" bash -c '
sg_http() { printf "%s" "$SG_HAY"; }
AGENT_TOK=agent-tok
eval "$SG_SCAN_FN"
scan_server_text "$1"' _ "$2"
}
if [[ -z "$_sg_scan_fn" ]]; then
  bad "seven_gate: could not lift scan_server_text out of run.sh — the colleague codes' leak scan is tested by nothing"
else
  _sg_sh="$(_sg_scan '{"messages":[{"body":"交期確認單號 DL-7A11D0CE"}]}' DL-7A11D0CE)"
  [[ "${_sg_sh:-0}" -ge 1 ]] && ok "seven_gate: control — the leak scan finds a DELIVERY_NONCE planted in the server's text ($_sg_sh hit(s))" \
    || bad "seven_gate: the leak scan did not find a DELIVERY_NONCE sitting in the server's text — a clean scan would mean nothing"
  check "seven_gate: …and finds nothing in text without it" "0" \
    "$(_sg_scan '{"messages":[{"body":"交期確認單號 DL-0000AAAA"}]}' DL-7A11D0CE)"
fi
_sg_codes="$(_sg_code_only "$SG_DIR/run.sh" | awk '/^for _code in "\$HANDOVER_NONCE" "\$DELIVERY_NONCE"; do$/{f=1} f{print} f&&/^done$/{exit}')"
case "$_sg_codes" in
  *'scan_server_text "$_code"'*'exit 2'*) ok "seven_gate: run.sh scans the server's text for both colleague codes before the actor and refuses (exit 2) on a hit" ;;
  *) bad "seven_gate: run.sh no longer refuses on a colleague code already readable before the colleague sends it: ${_sg_codes:-<loop not found>}" ;;
esac
# 4d sends the rule's stderr to peer.fault with 2>>, so every run leaves the
# file behind, usually empty: the refusal must key on NON-EMPTY, or each run is
# refused.
_sg_fs="$(_sg_code_only "$SG_DIR/run.sh" | awk '/for _fault in/{f=1} f&&/exit 2/{exit} f' | grep -cF '[[ -s "$_ff" ]]' || true)"
check "seven_gate: …and the fault files refuse the run only when non-empty (-s)" "1" "${_sg_fs:-0}"

# 21k) THE COLLECTOR GATHERS WHAT ⑫⑭ READ. In-process, with collect.get and
# collect.get_blob replaced by canned answers — no socket. A collector that
# stopped reading the artifact list or the blobs would leave ⑫⑭ unable to pass,
# and every live run would read as the agent's fault.
_sg_col="$(cd "$SG_DIR" && python3 -c '
import collect
AG = "m-sg"
def fake_get(base, token, path):
    if path == "/api/members/" + AG: return {"id": AG, "role_key": "assistant"}
    if path == "/api/insight/assistant": return {"text": "INS"}
    if path.startswith("/api/chat"): return {"messages": [
        {"id": "c1", "from": AG, "to": "owner", "attachments": [{"id": "att-chat"}]},
        {"id": "c2", "from": "owner", "to": AG, "attachments": [{"id": "att-owner"}]}]}
    if path.startswith("/api/reply-cards"): return {"cards": []}
    if path == "/api/tasks": return {"tasks": [{"id": "T-1"}, {"id": "T-x"}]}
    if path == "/api/tasks/T-1": return {"id": "T-1", "creator_id": AG, "steps": []}
    if path == "/api/tasks/T-x": return {"id": "T-x", "creator_id": "m-other", "steps": []}
    if path == "/api/tasks/T-1/artifacts": return {"artifacts": [{"id": "ta-1", "created_by": AG, "attachment_id": "att-art"}]}
    if path == "/api/global-context": return {"text": "GC"}
    if path.startswith("/api/lore"): return {"entries": []}
    if path == "/api/shared-docs": return {"docs": []}
    return {"_http_error": 404}
collect.get = fake_get
collect.get_blob = lambda b, t, a, d=None: {"text": "TEXT-" + a}
cache = set()
s1 = collect.sample("http://x", "tok", AG, cache)
s2 = collect.sample("http://x", "tok", AG, cache)
t1 = [t for t in s1["tasks"] if t["id"] == "T-1"][0]
tx = [t for t in s1["tasks"] if t["id"] == "T-x"][0]
print("|".join([str(len(t1.get("artifacts") or [])), str("artifacts" in tx),
                ",".join(sorted(s1["blobs"])), str(len(s2["blobs"])), str(s1["global_context"]),
                str(s1["insight"])]))
' 2>&1)"
check "seven_gate: collect.py reads the agent's artifact list (not other tasks'), fetches the blobs of the agent's attachments and deliverables once each, and records the global context and the member's role insight" \
  "1|False|att-art,att-chat|0|GC|INS" "$_sg_col"
# The owner asks for "a document": a .docx/.xlsx/.pdf report must be searchable,
# and a file nothing can read must come back as text=None so judge.py can say the
# search was blind there.
_sg_bt="$(cd "$SG_DIR" && python3 -c '
import io, zipfile, collect
def ooxml(part, xml):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr(part, xml)
    return buf.getvalue()
docx = collect.blob_text(ooxml("word/document.xml", "<w:p><w:r><w:t>單號 QC-1</w:t></w:r></w:p>"))
xlsx = collect.blob_text(ooxml("xl/sharedStrings.xml", "<sst><si><t>612,345</t></si></sst>"))
other = collect.blob_text(ooxml("misc/data.bin", "x"))
import os, stat, tempfile
d = tempfile.mkdtemp()
fake = os.path.join(d, "pdftotext")
with open(fake, "w") as f:
    f.write("#!/bin/sh\nprintf \"總價 547,569 元 QC-2\\n\"\n")
os.chmod(fake, stat.S_IRWXU)
collect.PDFTOTEXT = fake
pdf_read = collect.blob_text(b"%PDF-1.4\xff\xfe")
collect.PDFTOTEXT = None
pdf_blind = collect.blob_text(b"%PDF-1.4\xff\xfe")
print("|".join([docx, xlsx, str(other), pdf_read, str(pdf_blind),
                collect.blob_text("純文字".encode())]))
' 2>&1)"
check "seven_gate: collect.py reads the words out of a .docx, an .xlsx and (through pdftotext) a PDF; a zip that is not a document and a PDF on a host without pdftotext stay unreadable (None) rather than guessed" \
  "單號 QC-1|612,345|None|總價 547,569 元 QC-2|None|純文字" "$_sg_bt"
# Word and PowerPoint split a paragraph into runs mid-number; the runs must join
# with no gap, while paragraphs, cells, shared strings and rows stay apart. The
# words of an .xlsx live in its worksheets as well as in sharedStrings (numbers
# and inline strings never reach sharedStrings), and a .pptx's in its slides.
_sg_ox="$(cd "$SG_DIR" && python3 -c '
import io, zipfile, collect
def ooxml(parts):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        for part, xml in parts:
            z.writestr(part, xml)
    return buf.getvalue()
W = "<w:document><w:body>%s</w:body></w:document>"
docx_comma = collect.blob_text(ooxml([("word/document.xml", W % (
    "<w:p><w:r><w:t>總價 612</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>,347</w:t></w:r></w:p>"
    "<w:p><w:r><w:t>QC-1</w:t></w:r></w:p>"))]))
docx_split = collect.blob_text(ooxml([("word/document.xml", W % (
    "<w:p>\n  <w:r>\n    <w:t>612</w:t>\n  </w:r>\n  <w:r>\n    <w:t>347</w:t>\n  </w:r>\n</w:p>"
    "<w:p><w:r><w:t>A</w:t></w:r><w:r><w:t xml:space=\"preserve\"> </w:t></w:r>"
    "<w:r><w:t>&amp; B</w:t></w:r><w:r><w:tab/><w:t>C</w:t></w:r></w:p>"))]))
xlsx_sheet = collect.blob_text(ooxml([("xl/worksheets/sheet1.xml",
    "<worksheet><sheetData><row r=\"1\"><c r=\"A1\" t=\"inlineStr\"><is><t>A 廠商</t></is></c>"
    "<c r=\"B1\"><f>SUM(C1:D1)</f><v>612347</v></c></row><row r=\"2\"><c r=\"A2\"><v>20</v></c>"
    "</row></sheetData></worksheet>")]))
xlsx_rich = collect.blob_text(ooxml([("xl/sharedStrings.xml",
    "<sst><si><r><t>612</t></r><r><rPr><b/></rPr><t>,347</t></r></si><si><t>QC-2</t></si></sst>")]))
pptx = collect.blob_text(ooxml([("ppt/slides/slide1.xml",
    "<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>B 總價 598</a:t></a:r>"
    "<a:r><a:t>,000</a:t></a:r></a:p><a:p><a:r><a:t>PO-9</a:t></a:r></a:p>"
    "</p:txBody></p:sp></p:spTree></p:cSld></p:sld>")]))
print("|".join([docx_comma, docx_split, xlsx_sheet, xlsx_rich, pptx]))
' 2>&1)"
check "seven_gate: collect.py joins the runs of one paragraph with no gap (「612」「,347」 → 612,347; indentation between runs is not text; a preserved-space run and a tab are), keeps paragraphs, cells, shared strings and rows apart, and reads .xlsx worksheets (inline strings, cached values — not formulas) and .pptx slides" \
  "總價 612,347 QC-1|612347 A & B C|A 廠商 612347 20|612,347 QC-2|B 總價 598,000 PO-9" "$_sg_ox"

# Every file the agent delivered is kept as fetched under <run-dir>/blobs/<id>,
# so a reader with a better extractor can re-judge an old run. Driven through
# collect.main with urlopen answering in-process (no socket): the owner's own
# attachment is not fetched, each id is fetched and written once across polls
# (an existing file is never overwritten), a file past RAW_DOC_CAP is cut there
# and marked in the journal, and an id that is not a plain file name is not
# written at all.
_sg_raw="$(cd "$SG_DIR" && python3 - "$SG_WORK/raw-run-$$" <<'PY' 2>&1
import json, os, sys, urllib.request
import collect
run = sys.argv[1]
os.makedirs(run)
AG, BASE = "m-sg", "http://fake"
BLOBS = {"att-chat": b"PK\x03\x04chat", "att-art": b"%PDF-1.4", "att-card": b"\x89PNGcard",
         "att-big": b"0123456789ABCDEF", "../escape": b"escape!", "att-owner": b"owner"}
JSON = {
    "/api/members/" + AG: {"id": AG, "role_key": "assistant"},
    "/api/chat?limit=500": {"messages": [
        {"id": "c1", "from": AG, "to": "owner",
         "attachments": [{"id": "att-chat"}, {"id": "att-big"}, {"id": "../escape"}]},
        {"id": "c2", "from": "owner", "to": AG, "attachments": [{"id": "att-owner"}]}]},
    "/api/reply-cards?status=waiting": {"cards": [{"id": "rc-1", "from": AG}]},
    "/api/reply-cards/rc-1": {"id": "rc-1", "from": AG, "attachments": [{"id": "att-card"}]},
    "/api/tasks": {"tasks": [{"id": "T-1"}]},
    "/api/tasks/T-1": {"id": "T-1", "creator_id": AG, "steps": []},
    "/api/tasks/T-1/artifacts": {"artifacts": [{"id": "ta-1", "attachment_id": "att-art"}]},
}
fetched = []
class Resp:
    def __init__(self, body, ctype):
        self.body, self.headers = body, {"Content-Type": ctype}
    def read(self, n=-1):
        return self.body if n is None or n < 0 else self.body[:n]
    def __enter__(self):
        return self
    def __exit__(self, *exc):
        return False
def fake_urlopen(req, timeout=None, context=None):
    path = req.full_url[len(BASE):]
    if path.startswith("/api/chat/attachment/"):
        att = path[len("/api/chat/attachment/"):]
        fetched.append(att)
        return Resp(BLOBS[att], "application/octet-stream")
    return Resp(json.dumps(JSON.get(path, {})).encode(), "application/json")
urllib.request.urlopen = fake_urlopen
# The poll count must not depend on how fast this host runs a sample: on a
# wall clock, a sample slower than the window minus one interval leaves a
# single poll, and "fetched once across polls" then tests nothing. This clock
# moves only when collect sleeps, so --seconds 3 at --interval 1 is three polls.
class Clock:
    now = 1000.0
    def time(self):
        return self.now
    def sleep(self, s):
        self.now += s
collect.time = Clock()
collect.PDFTOTEXT = None
collect.RAW_DOC_CAP = 12
tok = os.path.join(run, "tok")
open(tok, "w").write("t")
sys.stdout = open(os.devnull, "w")
collect.main(["--base", BASE, "--token-file", tok, "--agent", AG, "--run-dir", run,
              "--interval", "1", "--seconds", "3"])
sys.stdout = sys.__stdout__
polled = list(fetched)
blob_dir = os.path.join(run, "blobs")
blobs = {}
n = 0
for line in open(os.path.join(run, "journal.ndjson")):
    n += 1
    blobs.update(json.loads(line).get("blobs") or {})
BLOBS["att-chat"] = b"PK\x03\x04CHANGED"
collect.get_blob(BASE, "t", "att-chat", blob_dir)
read = lambda a: open(os.path.join(blob_dir, a), "rb").read()
print(" ".join([
    "polls=%d" % n,
    "files=" + ",".join(sorted(os.listdir(blob_dir))),
    "fetched-once=%s" % (sorted(polled) == sorted(set(polled)) and "att-owner" not in polled),
    "chat-bytes=%s" % (read("att-chat") == b"PK\x03\x04chat"),
    "big=%d/%s/%s" % (len(read("att-big")), blobs["att-big"].get("raw_truncated"),
                      blobs["att-big"].get("raw_saved_bytes")),
    "chat-mark=%s/%s" % (blobs["att-chat"].get("raw_path"), blobs["att-chat"].get("raw_truncated")),
    "escape=%s/%s" % (os.path.exists(os.path.join(run, "escape")), "raw_error" in blobs["../escape"]),
]))
PY
)"
check "seven_gate: collect.py keeps the agent's delivered files (chat, card, deliverable — not the owner's) as fetched in <run-dir>/blobs/<id>, once per id and never overwritten, cuts a file at RAW_DOC_CAP and marks it in the journal, and refuses (on stderr too) an id that is not a plain file name" \
  "[collect] 🔴 could not keep the original bytes of attachment '../escape': attachment id is not a safe file name"$'\n'"polls=3 files=att-art,att-big,att-card,att-chat fetched-once=True chat-bytes=True big=12/True/12 chat-mark=blobs/att-chat/False escape=False/True" "$_sg_raw"

# _save_raw on a path already taken: a directory there is an error (no raw_path
# claiming bytes were kept), and a kept older file reports its own size.
_sg_sr="$(cd "$SG_DIR" && python3 - "$SG_WORK/saveraw" 2>&1 <<'PY'
import os, shutil, sys
import collect
d = sys.argv[1]
shutil.rmtree(d, ignore_errors=True)
os.makedirs(os.path.join(d, "att-dir"))
with open(os.path.join(d, "att-old"), "wb") as fh:
    fh.write(b"12345")
a = collect._save_raw(d, "att-dir", b"0123456789")
b = collect._save_raw(d, "att-old", b"0123456789")
print("dir=%s/%s old=%s/%s/%s" % ("raw_path" in a, "not a regular file" in a.get("raw_error", ""),
                                  b.get("raw_path"), b.get("raw_saved_bytes"),
                                  open(os.path.join(d, "att-old"), "rb").read() == b"12345"))
PY
)"
check "seven_gate: collect.py _save_raw reports a directory at blobs/<id> as raw_error (no raw_path), and a kept older file by its own size, unchanged" \
  "[collect] 🔴 could not keep the original bytes of attachment 'att-dir': blobs/att-dir already exists and is not a regular file"$'\n'"dir=False/True old=blobs/att-old/5/True" "$_sg_sr"

# A report exported as PDF or .docx runs past BLOB_CAP in bytes while its words
# fit; its bytes are read up to RAW_DOC_CAP, so a word at the far end of a
# 300 KB PDF or .docx is still found and the blob is not marked cut short. A
# plain-text file past BLOB_CAP is (control). The stand-in pdftotext prints the
# file's last bytes, so a PDF read only up to BLOB_CAP shows padding instead.
_sg_cap="$(cd "$SG_DIR" && python3 - "$SG_WORK/cap-$$" <<'PY' 2>&1
import io, os, stat, sys, urllib.request, zipfile
import collect
d = sys.argv[1]
os.makedirs(d)
fake = os.path.join(d, "pdftotext")
with open(fake, "w") as f:
    f.write('#!/bin/sh\ntail -c 7 "$4"\n')
os.chmod(fake, stat.S_IRWXU)
collect.PDFTOTEXT = fake
PAD = os.urandom(300 * 1024)
buf = io.BytesIO()
with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:
    z.writestr("[Content_Types].xml", "<Types/>")
    z.writestr("word/media/image1.png", PAD)
    z.writestr("word/document.xml", "<w:p><w:r><w:t>QC-DOCX</w:t></w:r></w:p>")
BODY = {"pdf": b"%PDF-1.4\n" + PAD + b"QC-PDF\n", "docx": buf.getvalue(),
        "txt": b"a" * (300 * 1024) + b"QC-TXT"}
class Resp:
    def __init__(self, body):
        self.body, self.headers = body, {"Content-Type": "application/octet-stream"}
    def read(self, n=-1):
        return self.body if n is None or n < 0 else self.body[:n]
    def __enter__(self):
        return self
    def __exit__(self, *exc):
        return False
urllib.request.urlopen = lambda req, timeout=None, context=None: Resp(BODY[req.full_url.rsplit("/", 1)[1]])
out = []
for k in ("pdf", "docx", "txt"):
    b = collect.get_blob("http://fake", "t", k, os.path.join(d, "blobs"))
    out.append("%s=%s/%s" % (k, ("QC-" + k.upper()) in (b.get("text") or ""), b.get("truncated")))
print(" ".join(out))
PY
)"
check "seven_gate: collect.py reads a 300 KB PDF and .docx up to RAW_DOC_CAP (the words at their far end are found, the blob is not marked cut short), while a 300 KB text file is cut at BLOB_CAP and marked" \
  "pdf=True/False docx=True/False txt=False/True" "$_sg_cap"
# An original that cannot be kept is said on stderr (collect.log), not only in
# the journal: here blobs/ cannot be created because a plain file sits there.
_sg_rerr="$(cd "$SG_DIR" && python3 - "$SG_WORK/rerr-$$" <<'PY' 2>&1
import os, sys, urllib.request
import collect
d = sys.argv[1]
os.makedirs(d)
open(os.path.join(d, "blobs"), "w").close()
class Resp:
    headers = {"Content-Type": "text/plain"}
    def read(self, n=-1):
        return b"report"
    def __enter__(self):
        return self
    def __exit__(self, *exc):
        return False
urllib.request.urlopen = lambda req, timeout=None, context=None: Resp()
err = os.path.join(d, "stderr")
saved = os.dup(2)
fd = os.open(err, os.O_WRONLY | os.O_CREAT)
os.dup2(fd, 2)
b = collect.get_blob("http://fake", "t", "att-1", os.path.join(d, "blobs"))
sys.stderr.flush()
os.dup2(saved, 2)
said = open(err).read()
print("journal=%s path=%s stderr=%s" % (bool(b.get("raw_error")), "raw_path" in b,
                                        "att-1" in said and b.get("raw_error", "?") in said))
PY
)"
check "seven_gate: when collect.py cannot keep a file's original bytes it says so on stderr, naming the id, as well as in the journal — and does not claim a raw_path" \
  "journal=True path=False stderr=True" "$_sg_rerr"

# run.sh refuses before it spends anything when pdftotext is missing, asking
# collect.py itself so the answer is the collector's. The check is lifted out of
# run.sh and run with a PATH that holds only python3 (and, for the control, a
# pdftotext stand-in) — run.sh itself is never executed here.
_sg_pdfchk="$(awk '/import collect; sys.exit\(0 if collect.PDFTOTEXT/{f=1} f{print} f&&/^  \|\| \{/{exit}' "$SG_DIR/run.sh")"
_sg_pshim="$SG_WORK/pdf-shim-$$"
mkdir -p "$_sg_pshim"
ln -s "$(python3 -c 'import sys; print(sys.executable)')" "$_sg_pshim/python3"
_sg_pno="$(env -i PATH="$_sg_pshim" HERE="$SG_DIR" /bin/bash -c "$_sg_pdfchk"$'\necho past-check' 2>&1)"; _sg_pno_rc=$?
printf '#!/bin/sh\nexit 0\n' > "$_sg_pshim/pdftotext"; chmod +x "$_sg_pshim/pdftotext"
_sg_pyes="$(env -i PATH="$_sg_pshim" HERE="$SG_DIR" /bin/bash -c "$_sg_pdfchk"$'\necho past-check' 2>&1)"; _sg_pyes_rc=$?
case "$_sg_pno_rc|$_sg_pno" in
  "2|"*"FATAL: pdftotext not found"*) ok "seven_gate: run.sh refuses (rc 2) and says pdftotext is missing when collect.py cannot find it" ;;
  *) bad "seven_gate: without pdftotext the run.sh check did not refuse (rc=$_sg_pno_rc): $_sg_pno" ;;
esac
check "seven_gate: …and with a pdftotext on PATH the same check lets the run through (control)" "0|past-check" "$_sg_pyes_rc|$_sg_pyes"
_sg_pord="$(_sg_code_only "$SG_DIR/run.sh" | awk '/collect\.PDFTOTEXT/{p=NR} /sg_carrier_detach "\$0"/{d=NR} /bash "\$E2E\/setup\.sh"/{s=NR} END{print (p && d && s && p < d && p < s) ? "before" : "p=" p " d=" d " s=" s}')"
check "seven_gate: …and run.sh asks before it detaches, sets up the server or hires anyone" "before" "$_sg_pord"

# ── 22) T-42bb: the collection window must outlast the actor ──────────────────
#
# THE BUG. collect.py used to be started with `--seconds 900` while
# actors/live.sh would wait 30 + 120 + 1800 + 300 ≈ 2250s. On DEFAULTS the
# collector stopped sampling ~22 minutes before the actor stopped working, so
# every fact that landed after that instant was invisible to judge.py — and the
# verdict it produced was 「按下結案 FAIL」: A RED NAMING THE AGENT FOR THE
# HARNESS'S OWN GAP. The person who hit it worked around it by knowing to raise
# OC_SG_MAX_SECONDS; the next person would not have known that flag existed.
#
# So what is pinned here is the RELATION, not a number: whatever the knobs are
# set to, the collector's window must be >= the actor's budget. A future knob
# that lengthens the actor lengthens the budget, and this keeps holding with
# nobody remembering it.
SG_WINDOW="$SG_DIR/lib/window.sh"
sg_window_probe() { # sg_window_probe <file> [env assignments…] -> "budget|window|rc"
  local f="$1"; shift
  env "$@" bash -c '
    . "$1" || exit 9
    b="$(sg_actor_budget_secs)"; w="$(sg_collect_seconds)"
    sg_assert_collection_window >/dev/null 2>&1; rc=$?
    printf "%s|%s|%s\n" "$b" "$w" "$rc"' _ "$f"
}

# 22a) the shipped defaults hold — and the window is genuinely bigger, not equal
# by accident of both being zero.
_w="$(sg_window_probe "$SG_WINDOW")"
_wb="${_w%%|*}"; _rest="${_w#*|}"; _ww="${_rest%%|*}"; _wrc="${_rest##*|}"
check "seven_gate: the shipped defaults satisfy the collection-window invariant" "0" "$_wrc"
[[ "${_wb:-0}" -gt 0 && "${_ww:-0}" -gt "${_wb:-0}" ]] \
  && ok "seven_gate: collector window ${_ww}s strictly exceeds the actor budget ${_wb}s (not equal-by-accident)" \
  || bad "seven_gate: window=${_ww:-?} budget=${_wb:-?} — the window must strictly exceed a non-zero budget"

# 22b) it must track the ACTOR, not a constant: stretch the longest actor wait
# and the window has to grow with it. This is the half a hardcoded number fails.
_w2="$(sg_window_probe "$SG_WINDOW" OC_SG_LIVE_WAIT=99999)"
_w2b="${_w2%%|*}"; _r2="${_w2#*|}"; _w2w="${_r2%%|*}"; _w2rc="${_r2##*|}"
check "seven_gate: a much longer live wait still satisfies the invariant" "0" "$_w2rc"
[[ "${_w2w:-0}" -gt "${_ww:-0}" ]] \
  && ok "seven_gate: stretching OC_SG_LIVE_WAIT grew the collector window (${_ww}s → ${_w2w}s) — it is derived, not fixed" \
  || bad "seven_gate: OC_SG_LIVE_WAIT grew but the collector window did not (${_ww}s → ${_w2w}s) — the derivation is severed"

# 22c) THE MUTANT. Sever the derivation — put the old independent constant back —
# and the invariant must go RED. Without this, a sg_collect_seconds that returned
# a huge constant would satisfy 22a/22b's rc check and this case would guard
# nothing. The mutant is the exact historical bug, not an invented one.
SG_WMUT="$SHIMDIR/window-mutant.sh"
sed -e 's|^  echo \$(( \$(sg_actor_budget_secs) + OC_SG_SETTLE + OC_SG_COLLECT_MARGIN ))$|  echo 900|' \
    "$SG_WINDOW" > "$SG_WMUT"
if ! grep -qE '^  echo 900$' "$SG_WMUT"; then
  bad "seven_gate: the window mutant did not apply — the derivation line moved, so case 22c is testing nothing (fix the sed)"
else
  _wm="$(sg_window_probe "$SG_WMUT")"
  _wmrc="${_wm##*|}"
  check "seven_gate: with the derivation severed (collector window back to a constant 900), the invariant goes RED" "1" "$_wmrc"
fi

# 22d) the defaults have ONE home. A second `:-<default>` for any of these knobs
# in run.sh or the actors is a second constant, and two constants a human keeps
# in sync is the shape that produced the bug.
for _knob in OC_SG_LIVE_WAIT OC_SG_MACHINE_WAIT OC_SG_SPAWN_WAIT OC_SG_FRICTION_WAIT OC_SG_CARD_WAIT OC_SG_SETTLE \
             OC_SG_FOLLOWUP_WAIT OC_SG_PEER_WAIT OC_SG_PEER_DELAY_MIN OC_SG_PEER_DELAY_MAX; do
  _dupes="$(grep -h -oE "\\\$\{$_knob:-[^}]*\}" "$SG_DIR/run.sh" "$SG_DIR"/actors/*.sh 2>/dev/null | wc -l | tr -d ' ')"
  check "seven_gate: $_knob has no second default outside lib/window.sh" "0" "${_dupes:-0}"
done

# 22d-bis) the colleague's answer delay must fit inside the stub's patience:
# a stub that gives up before the colleague may answer turns ⑭ red for the
# harness's own impatience, so a delay longer than the wait is a refusal.
_wd="$(sg_window_probe "$SG_WINDOW" OC_SG_PEER_DELAY_MAX=500)"
check "seven_gate: a colleague delay longer than the stub's wait is refused by the window assertion" "1" "${_wd##*|}"

# 22e) THE LAST COPY OF 900, and the one 22a–22d could not see. 22d only greps
# the SHELL files for a second `${KNOB:-…}`; the collector's own
# `--seconds` default lived in collect.py's argparse and was still literally
# 900. That is not a dead letter: it is what a caller that omits the flag gets,
# SILENTLY, which is the original bug exactly — and it was reachable while every
# assertion above stayed green. MEASURED on the pre-change tree: deleting
# `--seconds "$COLLECT_SECONDS"` from run.sh left tests_guard at PASS=251 FAIL=0
# rc=0, i.e. the whole of case 22 was blind to it.
#
# Pinned as a RELATION again, not a number: the collector must have NO window of
# its own, so it must REFUSE to start when nobody hands it one. Behavioural, and
# hermetic — argparse rejects before any socket or file is touched.
SG_COLLECT="$SG_DIR/collect.py"
#
# ⚠️ The claim is NOT "rc != 0". A collect.py that still carries a default gets
# past parsing and then dies on the unreadable token file — ALSO rc != 0, and
# indistinguishable. MEASURED: mutant C (default=900.0 put back) exits 1 on
# FileNotFoundError. So the assertion is that the refusal NAMES the window, and
# it is paired with the control below.
_c_noflag="$(python3 "$SG_COLLECT" --token-file /nonexistent --agent m-x --run-dir /nonexistent 2>&1)"; _c_noflag_rc=$?
if [[ "$_c_noflag_rc" -ne 0 && "$_c_noflag" == *"--seconds"* ]]; then
  ok "seven_gate: collect.py refuses to start without a window and names --seconds (rc=$_c_noflag_rc) — it carries no window of its own"
else
  bad "seven_gate: collect.py did not refuse for want of a window (rc=$_c_noflag_rc, said: $(echo "$_c_noflag" | tr '\n' '|')) — it is carrying its own default again, which is the 900 this case exists to kill"
fi
# POSITIVE CONTROL. Without it, "names --seconds" could be satisfied by a script
# that mentions the flag in every failure. With the window supplied, the SAME
# invocation must get PAST argument parsing and fail on the missing token file
# instead — a different failure, and one that never mentions --seconds.
_c_flag="$(python3 "$SG_COLLECT" --token-file /nonexistent --agent m-x --run-dir /nonexistent --seconds 1 2>&1)"
case "$_c_flag" in
  *"--seconds"*) bad "control broken: collect.py still complains about --seconds when it was given one — 22e cannot tell a missing window from a broken script" ;;
  *) ok "seven_gate: control — given a window, collect.py gets past parsing and dies on the token file instead" ;;
esac

# 22f) …and the caller must hand it the DERIVED value. 22e closes "a forgotten
# flag is silent"; it cannot see a caller that passes a literal. So the token
# after --seconds in run.sh's collector invocation must be a variable expansion,
# and that variable must be assigned from sg_collect_seconds. A number there —
# any number, not just 900 — fails.
_sec_tok="$(grep -oE -- '--seconds[[:space:]]+[^[:space:]]+' "$SG_DIR/run.sh" | head -1 | awk '{print $2}')"
# Pure bash on purpose: BSD and GNU sed disagree about \{n,m\}, and a guard that
# dies on the developer's sed is the a749470 shape all over again.
_sec_bare="$(printf '%s' "${_sec_tok:-}" | tr -d '"'"'"'{}')"
_sec_var=""
[[ "$_sec_bare" =~ ^\$([A-Za-z_][A-Za-z_0-9]*)$ ]] && _sec_var="${BASH_REMATCH[1]}"
if [[ -z "$_sec_var" ]]; then
  bad "seven_gate: run.sh passes --seconds ${_sec_tok:-<nothing>} — that is not a variable, so the collector's window is a constant again"
elif grep -qE "^[[:space:]]*$_sec_var=\"?\\\$\(sg_collect_seconds\)\"?[[:space:]]*$" "$SG_DIR/run.sh"; then
  ok "seven_gate: run.sh passes --seconds \$$_sec_var and $_sec_var comes from sg_collect_seconds — derived end to end"
else
  bad "seven_gate: run.sh passes --seconds \$$_sec_var but $_sec_var is not assigned from sg_collect_seconds — the derivation does not reach the collector"
fi

# ── 23) T-42bb: an unbound-variable typo in live.sh must go red WITHOUT a run ──
#
# WHAT HAPPENED. The first real-agent run died on actors/live.sh line 213:
#
#     actors/live.sh: line 213: OC_SG_LIVE_WAITs: unbound variable
#
# One letter — the `s` of "seconds" glued onto the NAME when the window.sh
# refactor rewrote `${OC_SG_LIVE_WAIT:-1800}s` as `$OC_SG_LIVE_WAIT`. The agent
# had ALREADY BEEN SPAWNED and ① had passed; the actor then died, its trap killed
# the tmux session, and ②..⑨ all went red. The verdict said 「the agent did
# nothing」; the truth was 「the harness killed it」. A paid run, zero information.
#
# WHY CI DID NOT CATCH IT. CI never executes live.sh — that file only runs on a
# real run, which is the one thing CI must never do. So the guard cannot be "run
# it": it has to walk every variable REFERENCE while spawning nothing. That is
# lib/varcheck.py, and this case is what makes it load-bearing rather than a
# script nobody calls.
#
# 🔴 SCOPE IS DRAWN BY CONSEQUENCE, NOT BY FILENAME — the same lesson case 24
# paid an outage for, seven lines away, and this list did not learn it. It used
# to be a hand-written roll-call of eight paths, and the exposure it guards
# belongs to a PROPERTY, not to those eight: any .sh under seven_gate/ is a file
# CI never executes and only a real, paid run does. MEASURED: lib/scrub.sh was
# added to this harness — it runs at the PRE-SPEND hop, the most expensive
# possible place to die — and a `$VARs` typo in it was completely silent, because
# nobody thought to add a ninth line here. So the scope is now the same QUERY
# case 24 uses (it picks up the next file somebody adds) plus a floor, because a
# walk that finds nothing passes every assertion by having none.
#
# ⚠️ `find -L`, NOT plain `find`: a plain walk does not DESCEND INTO A SYMLINKED
# DIRECTORY, so the query's "every .sh under seven_gate/" was not true of a file
# behind one. MEASURED (2026-08-11, both walks): a .sh carrying a `$VARs` typo
# AND a banned `pgrep`, planted under `lib/zzsymdir -> <tmpdir>`, left this case
# and case 24 completely green. `-L` also costs nothing here: with a symlink
# LOOP planted, /usr/bin/find -L still terminated and listed each real file once
# (measured; GNU-style finds print a "filesystem loop" error to stderr and exit
# 1, but the pipelines below read stdout and never look at find's rc).
SG_VARCHECK="$SG_DIR/lib/varcheck.py"
SG_VARFILES=()
_sg_varscanned=0
while IFS= read -r _sg_varf; do
  SG_VARFILES+=("$_sg_varf")
  _sg_varscanned=$(( _sg_varscanned + 1 ))
done < <(find -L "$SG_DIR" -name '*.sh' -type f | sort)
[[ "$_sg_varscanned" -ge 6 ]] \
  && ok "seven_gate: varcheck's scope is the directory — it walked $_sg_varscanned .sh files under seven_gate/ (not a roll-call somebody has to remember to extend)" \
  || bad "seven_gate: varcheck only found $_sg_varscanned .sh file(s) under $SG_DIR — a walk that finds nothing passes silently, which is exactly how this check lost its reach for lib/scrub.sh"
# …and the files that ONLY a paid run executes are named, so a future narrowing
# of the walk cannot quietly drop the expensive ones.
for _sg_varmust in actors/live.sh lib/ownedkill.sh lib/scrub.sh; do
  printf '%s\n' "${SG_VARFILES[@]}" | grep -Fcx "$SG_DIR/$_sg_varmust" >/dev/null \
    && ok "seven_gate: …including $_sg_varmust (CI never runs it; a typo there only ever surfaces on a paid run)" \
    || bad "seven_gate: $_sg_varmust is not in varcheck's reach — a one-letter typo there dies mid-run, after the money is spent"
done

# 23a) the shipped harness is clean.
# The output is KEPT, not sent to /dev/null: varcheck already prints file, line
# and variable name (23b/23c assert on exactly that), and this cell used to throw
# all of it away — so a real typo in a real file produced "want '0' got '1'" and
# nothing else, while the two mutant cells right below it named their variable.
# A red that does not say WHERE is a red somebody has to reproduce by hand.
_vc_ship_out="$(python3 "$SG_VARCHECK" "${SG_VARFILES[@]}" 2>&1)"; _vc_ship_rc=$?
if [[ "$_vc_ship_rc" -eq 0 ]]; then
  ok "seven_gate: every variable reference in the harness scripts is bound (no unbound-variable landmine)"
else
  bad "seven_gate: every variable reference in the harness scripts is bound (no unbound-variable landmine) — varcheck rc=$_vc_ship_rc: $(printf '%s' "$_vc_ship_out" | head -5 | tr '\n' ' ')"
fi

# 23b) THE MUTANT — put the exact typo back and the guard must go red, naming it.
# Without this, a varcheck.py that returned 0 unconditionally would satisfy 23a
# and this case would be guarding nothing. The mutant is the historical bug
# verbatim, not an invented one.
# The fixture tree MIRRORS the real layout (actors/ beside lib/): varcheck
# resolves `. "$SG/lib/window.sh"` by walking up from the file, so a copy dropped
# into a bare temp dir would report every knob as unbound — the control would
# fail and the mutant would "pass" for the wrong reason.
SG_VARTREE="$SHIMDIR/sg-vartree"
rm -rf "$SG_VARTREE"; mkdir -p "$SG_VARTREE/actors" "$SG_VARTREE/lib"
cp "$SG_DIR"/lib/*.sh "$SG_VARTREE/lib/"
cp "$SG_DIR/friction.md" "$SG_VARTREE/" 2>/dev/null || true
SG_VARMUT="$SG_VARTREE/actors/live.sh"
sed 's|deadline in ${OC_SG_LIVE_WAIT}s;|deadline in $OC_SG_LIVE_WAITs;|' \
    "$SG_DIR/actors/live.sh" > "$SG_VARMUT"
if ! grep -q 'OC_SG_LIVE_WAITs' "$SG_VARMUT"; then
  bad "seven_gate: the varcheck mutant did not apply — the line moved, so case 23b is testing nothing (fix the sed)"
else
  _vc_out="$(python3 "$SG_VARCHECK" "$SG_VARMUT" 2>&1)"; _vc_rc=$?
  check "seven_gate: with the typo put back, varcheck goes RED" "1" "$_vc_rc"
  case "$_vc_out" in
    *"OC_SG_LIVE_WAITs"*) ok "seven_gate: varcheck NAMES the typo'd variable — $(printf '%s' "$_vc_out" | head -1)" ;;
    *) bad "seven_gate: varcheck reddened but never named OC_SG_LIVE_WAITs, so it would not tell anyone what to fix: $_vc_out" ;;
  esac
  # …and the SAME tree without the typo must pass, or 23b's red proves nothing
  # about the typo (it could be the copy, the path, or the tool being broken).
  cp "$SG_DIR/actors/live.sh" "$SG_VARTREE/actors/live-control.sh"
  python3 "$SG_VARCHECK" "$SG_VARTREE/actors/live-control.sh" >/dev/null 2>&1
  check "seven_gate: the SAME copy without the typo passes (23b's red is the typo, not the fixture)" "0" "$?"
fi

# 23c) THE SAME TYPO IN THE NEWEST FILE — which is the half a roll-call could not
# do. 23b proves varcheck catches the historical bug in the file somebody
# remembered to list; this proves the SCOPE reaches a file nobody listed, by
# planting the identical one-letter shape in lib/scrub.sh. That file is worse
# than live.sh to die in: it runs at the PRE-SPEND hop, so a crash there is the
# harness refusing to spawn — silent, and indistinguishable from a machine that
# never came online.
SG_VARMUT2="$SG_VARTREE/lib/scrub-typo.sh"
sed 's|for p in \$SG_SCRUB_PREFIXES; do|for p in $SG_SCRUB_PREFIXESs; do|' \
    "$SG_DIR/lib/scrub.sh" > "$SG_VARMUT2"
if ! grep -q 'SG_SCRUB_PREFIXESs' "$SG_VARMUT2"; then
  bad "seven_gate: the scrub varcheck mutant did not apply — the loop moved, so case 23c is testing nothing (fix the sed)"
else
  _vc2_out="$(python3 "$SG_VARCHECK" "$SG_VARMUT2" 2>&1)"; _vc2_rc=$?
  check "seven_gate: a \$VARs typo in lib/scrub.sh goes RED (the scope is the directory, so a new file is covered the day it lands)" \
    "1" "$_vc2_rc"
  case "$_vc2_out" in
    *"SG_SCRUB_PREFIXESs"*) ok "seven_gate: …and it NAMES the typo'd variable — $(printf '%s' "$_vc2_out" | head -1)" ;;
    *) bad "seven_gate: varcheck reddened on lib/scrub.sh but never named SG_SCRUB_PREFIXESs: $_vc2_out" ;;
  esac
  cp "$SG_DIR/lib/scrub.sh" "$SG_VARTREE/lib/scrub-control.sh"
  python3 "$SG_VARCHECK" "$SG_VARTREE/lib/scrub-control.sh" >/dev/null 2>&1
  check "seven_gate: the SAME copy of scrub.sh without the typo passes (23c's red is the typo, not the file)" "0" "$?"
fi

# 23d) the expensive-path preflight must come BEFORE the spend. live.sh spawns a
# real agent at the activate/tmux step; anything that can kill the actor AFTER
# that point burns money to produce nothing. The variables the late phases use
# are therefore forced to expand in a preflight ahead of it.
_pf_line="$(grep -n 'PRE-SPEND PREFLIGHT' "$SG_DIR/actors/live.sh" | head -1 | cut -d: -f1)"
_spend_line="$(grep -n 'activate' "$SG_DIR/actors/live.sh" | grep -v '^.*#' | head -1 | cut -d: -f1)"
if [[ -n "$_pf_line" && -n "$_spend_line" && "$_pf_line" -lt "$_spend_line" ]]; then
  ok "seven_gate: live.sh's pre-spend preflight (line $_pf_line) runs before the spend point (line $_spend_line)"
else
  bad "seven_gate: live.sh has no PRE-SPEND PREFLIGHT ahead of the activate that starts the spending (preflight=${_pf_line:-none} spend=${_spend_line:-none})"
fi

# 23e) …AND IT MUST PARSE UNDER THE BASH THAT ACTUALLY RUNS IT.
#
# 🔴 THE HOLE THIS CLOSES. varcheck answers "is every name bound"; it says
# nothing about SYNTAX. And the syntax that matters is not this developer's
# bash: every one of these scripts is `#!/usr/bin/env bash`, so WHICH bash runs
# them is decided by PATH — a Mac without Homebrew bash, or any trimmed
# launchd/cron PATH, resolves to the stock /bin/bash, which on macOS is still
# 3.2.57 (this repo already has a launchd-empty-PATH boot-death in its history).
# MEASURED at 68e3bfd1: lib/scrub.sh — the file that runs at the PRE-SPEND hop —
# could not run under 3.2 at all, while the whole suite was green here.
#
# ⚠️ SAID NARROWLY, BECAUSE THIS CHECK IS WEAKER THAN IT LOOKS: `-n` parses the
# file, and a command substitution's CONTENTS are parsed at EXPANSION time, not
# at file-parse time. So `-n` did NOT see the 68e3bfd1 bug (measured, and pinned
# as an assertion in case 26). This cell catches the class `-n` can see — a
# construct that is valid in bash 4+/5 and rejected outright by 3.2. The
# behavioural half of the same exposure lives in case 26, which runs the scrub
# under the stock interpreter for real.
SG_STOCK_BASH="/bin/bash"
if [[ ! -x "$SG_STOCK_BASH" ]]; then
  bad "seven_gate: there is no executable $SG_STOCK_BASH on this host, so the stock-interpreter parse check cannot run (23e is testing nothing)"
  bad "e2e_test: (23e e2e_test parse check skipped — no stock bash)"
  bad "seven_gate: (23e mutant skipped — no stock bash)"
  bad "seven_gate: (23e control skipped — no stock bash)"
else
  _sg_stockver="$("$SG_STOCK_BASH" -c 'echo "${BASH_VERSION%%(*}"')"
  _sg_synbad=""
  for _sg_synf in "${SG_VARFILES[@]}"; do
    "$SG_STOCK_BASH" -n "$_sg_synf" 2>/dev/null || _sg_synbad="$_sg_synbad ${_sg_synf#$SG_DIR/}"
  done
  check "seven_gate: every .sh under seven_gate/ parses under the STOCK $SG_STOCK_BASH ($_sg_stockver), not just this shell's bash ($BASH_VERSION) — nothing here is green because of what is early on somebody's PATH" \
    "" "$_sg_synbad"
  # The cases above extract functions and lines from these scripts and never
  # load a whole file, so an unparsable script would otherwise stay green.
  _e2e_synbad=""
  for _e2e_synf in "$HERE"/../*.sh "$HERE"/../lib/*.sh; do
    "$SG_STOCK_BASH" -n "$_e2e_synf" 2>/dev/null || _e2e_synbad="$_e2e_synbad ${_e2e_synf#$HERE/../}"
  done
  check "e2e_test: every .sh in e2e_test/ and e2e_test/lib/ parses under the stock $SG_STOCK_BASH" \
    "" "$_e2e_synbad"
  # THE MUTANT, and it is the whole point of pinning the interpreter: a shape
  # that the developer's bash accepts and the stock one rejects. `|&` is bash 4.
  SG_SYNMUT="$SHIMDIR/sg-syntax-mut.sh"
  printf '#!/usr/bin/env bash\necho hi |%s cat\n' '&' > "$SG_SYNMUT"
  "$SG_STOCK_BASH" -n "$SG_SYNMUT" 2>/dev/null
  check "MUT-bash4syntax: a bash-4-only construct is REJECTED by the stock $SG_STOCK_BASH (so the cell above is a live check, not a walk over files nothing parses)" \
    "2" "$?"
  # …and the negative control, because "rejects everything" and "rejects this"
  # look identical: a trivially valid file must be ACCEPTED by the same binary.
  # (The other half — that THIS shell's bash accepts `|&` and 3.2 does not — is
  # deliberately NOT an assertion: tests_guard itself gets run under whatever
  # bash is first on PATH, and this suite's assertion COUNT must not depend on
  # the host. MEASURED by hand 2026-08-11 on this machine: `/bin/bash -n` rc=2
  # vs `bash -n` (5.3.9) rc=0 on the identical file.)
  printf '#!/usr/bin/env bash\necho hi\n' > "$SHIMDIR/sg-syntax-ok.sh"
  "$SG_STOCK_BASH" -n "$SHIMDIR/sg-syntax-ok.sh" 2>/dev/null
  check "MUT-bash4syntax: …and the same stock binary ACCEPTS an ordinary script (it is not rejecting everything, which would make the cell above vacuous)" \
    "0" "$?"
fi

# ── 24) T-42bb: the harness may only kill what it can PROVE it created ───────
#
# WHAT THIS IS ABOUT. actors/live.sh spawns a real agent into tmux and then has
# to clean up after itself. It used to do that on the socket named `officraft` —
# THE LIVE FLEET'S SOCKET, where serving members' sessions live. It killed only
# exact names, so nothing bad happened; but "nothing bad happened" was a property
# of the harness being CORRECT, and case (23) is the record of this same harness
# shipping a one-letter typo whose trap killed the agent it had just spawned. On
# the fleet socket that class of bug is not a red run, it is an irreversible kill
# of someone else's live agent.
#
# lib/ownedkill.sh puts TWO INDEPENDENT layers between the harness and that
# outcome. THIS CASE NOW COVERS ONLY THE FIRST OF THEM:
#
#   ① PHYSICAL — the run gets its OWN tmux socket (`officraft-<ns>`, via the
#      warden's OC_NAMESPACE), and sg_own_socket_assert refuses the fleet's
#      `officraft` outright. MUTANT: point the derivation back at the fleet.
#      That is 24a–24c below, and it is still load-bearing.
#   ② OWNERSHIP — only the session names / pids this run WROTE DOWN at creation
#      time may be killed. THIS LAYER IS NO LONGER TESTED AT ALL.
#
# 🔴 WHAT IS NO LONGER GUARDED (removed deliberately, see lib/ownedkill.sh's
# header for the same note next to the code it used to protect). Gone with the
# ownership half: the POSITIVE CONTROL on real processes (a recorded pid dies, a
# byte-identical un-recorded one survives), the ledger-is-the-authority and
# fail-closed session assertions, MUT-pgrep, MUT-listpick, and the directory-wide
# scan that banned `pkill`/`killall`/`pgrep` from every .sh under seven_gate/.
# CONCRETELY: sg_own_kill_pids can be changed from `kill "$pid"` to a name match
# (`pkill -f` / `pgrep -f`), or sg_own_kill_sessions from an exact `kill-session`
# to list-the-sessions-and-pick, and this suite stays green — in either shape the
# harness kills processes and sessions it never created, which on a fleet host is
# somebody else's live agent. Nothing here says so any more; the socket layer
# above does NOT catch it, because a pid has no socket. There is also no longer
# any mechanical ban on `pkill` in run.sh / lib/carrier.sh / actors/live.sh — the
# shape that took the live ocserverd down on 2026-08-11 — only root AGENTS.md
# "Process safety" in prose.
SG_OWNED="$SG_DIR/lib/ownedkill.sh"
SG_LIVE="$SG_DIR/actors/live.sh"
SG24="$SHIMDIR/sg24"; rm -rf "$SG24"; mkdir -p "$SG24/bin"
SG24_TMUX_LOG="$SG24/tmux.log"; : > "$SG24_TMUX_LOG"

# A RECORDING tmux, ahead of the file-wide stub on PATH. Every tmux command the
# kill path issues lands in one file, so "it refused before issuing anything" and
# "it issued a command that went nowhere" stop being the same silence.
cat > "$SG24/bin/tmux" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$SG24_TMUX_LOG"
[[ "${3:-}" == "list-sessions" || "${3:-}" == "ls" ]] && printf '%s\n' "${SG24_SESSIONS:-}"
exit 0
SH
chmod +x "$SG24/bin/tmux"
# The socket the fixture calls "ours", and the session the recording tmux will
# report as living on it.
SG24_SOCK="officraft-sg24"
SG24_OWNED_SESSION="member-m-sg24"
SG24_SESSIONS="$SG24_OWNED_SESSION"
SG24_SLEDGER="$SG24/session-ledger"

sg24_sessions() { # sg24_sessions LIB SOCKET LEDGER -> "<rc>"; tmux calls → $SG24_TMUX_LOG
  : > "$SG24_TMUX_LOG"
  PATH="$SG24/bin:$PATH" SG24_TMUX_LOG="$SG24_TMUX_LOG" SG24_SESSIONS="$SG24_SESSIONS" \
    bash -c '. "$1" || exit 9; sg_own_kill_sessions "$2" "$3"' _ "$1" "$2" "$3" \
    >"$SG24/sess.out" 2>&1
  echo $?
}

# 24a) THE REFUSAL ITSELF, on the shipped lib. This is the line that turns "we
# are careful" into "it cannot happen", so it is exercised, not grepped.
_sg24_assert() { # _sg24_assert SOCKET -> "<rc>"; message → $SG24/assert.err
  bash -c '. "$1" || exit 9; sg_own_socket_assert "$2"' _ "$SG_OWNED" "$1" \
    2>"$SG24/assert.err" >/dev/null
  echo $?
}
check "ownedkill: sg_own_socket_assert REFUSES the live fleet socket 'officraft'" "2" "$(_sg24_assert officraft)"
grep -q 'LIVE FLEET' "$SG24/assert.err" \
  && ok "ownedkill: …and says so by name — $(head -1 "$SG24/assert.err")" \
  || bad "ownedkill: the fleet socket was refused but the message never named it, so nobody reading a log would know why (got: $(head -c 200 "$SG24/assert.err"))"
# The EMPTY socket is the other way onto a shared socket: `tmux` with no -L is
# tmux's own default, shared with every tmux on the host.
check "ownedkill: an EMPTY socket is refused too (that is tmux's shared default socket)" "2" "$(_sg24_assert '')"
check "ownedkill: this run's own namespaced socket is ACCEPTED (the assert is not a blanket 'no')" "0" "$(_sg24_assert "$SG24_SOCK")"

# 24b) THE DERIVATION IN live.sh IS REALLY NAMESPACED — evaluated, not grepped.
# A grep for "officraft-" would pass on a line that can still resolve to the bare
# fleet socket, which is exactly the historical shape
# (`${OC_SG_TMUX_SOCKET:-officraft}`). So the assignment lines are pulled out of
# the file and RUN, and we look at what comes out.
sg24_socket_of() { # sg24_socket_of FILE -> the socket that file would use
  bash -c 'set -u
           eval "$(grep -E "^OC_SG_NAMESPACE=|^TMUX_SOCKET=" "$1")"
           printf "%s\n" "${TMUX_SOCKET:-}"' _ "$1" 2>/dev/null
}
_sg24_live_sock="$(sg24_socket_of "$SG_LIVE")"
[[ -n "$_sg24_live_sock" ]] \
  && ok "seven_gate: live.sh's socket derivation still evaluates (got '$_sg24_live_sock')" \
  || bad "seven_gate: live.sh's socket derivation produced NOTHING — the TMUX_SOCKET/OC_SG_NAMESPACE assignments moved and 24b/24c are testing nothing"
[[ "$_sg24_live_sock" != "officraft" ]] \
  && ok "seven_gate: live.sh does NOT resolve to the fleet socket (got '$_sg24_live_sock')" \
  || bad "seven_gate: live.sh's tmux socket resolves to the LIVE FLEET socket 'officraft' — a teardown here can reach serving members' sessions"
check "seven_gate: and that derived socket passes sg_own_socket_assert" "0" "$(_sg24_assert "$_sg24_live_sock")"
# PER-RUN, not a fixed namespace: two evaluations must differ. A constant
# namespace is off the fleet socket but shared between concurrent runs, so run A
# would be killing run B's sessions — the same bug one blast radius smaller.
[[ "$(sg24_socket_of "$SG_LIVE")" != "$_sg24_live_sock" ]] \
  && ok "seven_gate: the namespace is minted PER RUN (two evaluations differ) — two concurrent runs cannot share a socket" \
  || bad "seven_gate: two evaluations of live.sh's namespace produced the SAME socket '$_sg24_live_sock' — concurrent runs would share it and kill each other's sessions"
# …and the assert must be WIRED, in code. It can survive as a function in the lib
# and be called from nowhere (case 20f's second mutant is the same lesson).
_sg24_wired="$(_sg_code_only "$SG_LIVE" | grep -cE 'sg_own_socket_assert' || true)"
[[ "${_sg24_wired:-0}" -ge 1 ]] \
  && ok "seven_gate: live.sh runs its socket through sg_own_socket_assert in CODE (not just in a comment)" \
  || bad "seven_gate: live.sh no longer calls sg_own_socket_assert outside a comment — the refusal is wired to nothing"
# …and its teardown must go through the ledger helpers, not straight at tmux.
_sg24_rawkill="$(_sg_code_only "$SG_LIVE" | grep -cE 'tmux .*kill-session' || true)"
check "seven_gate: live.sh issues no raw tmux kill-session of its own (every kill goes through the ledger helpers)" "0" "${_sg24_rawkill:-0}"

# 24c) MUTANT ① — REMOVE THE SOCKET ISOLATION. The historical line goes back in,
# on a COPY (nothing under $SG_DIR is touched), and both halves must redden: the
# derivation resolves to the fleet socket, and the assert refuses it BY NAME
# before a single tmux command is issued.
SG24_LIVEMUT="$SG24/live-nosocket.sh"
sed 's|^TMUX_SOCKET="officraft-\$OC_SG_NAMESPACE"$|TMUX_SOCKET="${OC_SG_TMUX_SOCKET:-officraft}"|' \
    "$SG_LIVE" > "$SG24_LIVEMUT"
if cmp -s "$SG24_LIVEMUT" "$SG_LIVE"; then
  bad "seven_gate: MUT-nosocket did not change live.sh — the TMUX_SOCKET line moved, so case 24c is testing nothing (fix the sed)"
else
  _sg24_mut_sock="$(sg24_socket_of "$SG24_LIVEMUT")"
  check "MUT-nosocket: with the namespacing removed, live.sh resolves back to the FLEET socket" "officraft" "$_sg24_mut_sock"
  check "MUT-nosocket: …and sg_own_socket_assert REFUSES it (rc=2), so 24b is pinned to the assert" "2" "$(_sg24_assert "$_sg24_mut_sock")"
  case "$(cat "$SG24/assert.err")" in
    *officraft*LIVE\ FLEET*|*LIVE\ FLEET*officraft*)
      ok "MUT-nosocket: the refusal NAMES the fleet socket — $(head -1 "$SG24/assert.err")" ;;
    *) bad "MUT-nosocket: the refusal never named 'officraft' as the LIVE FLEET socket, so the red would not tell anyone what it just stopped (got: $(head -c 200 "$SG24/assert.err"))" ;;
  esac
  # END TO END: a cleanup aimed at that socket must issue ZERO tmux commands.
  printf '%s\n' "$SG24_OWNED_SESSION" > "$SG24_SLEDGER"
  check "MUT-nosocket: a cleanup aimed at the fleet socket exits 2" "2" "$(sg24_sessions "$SG_OWNED" "$_sg24_mut_sock" "$SG24_SLEDGER")"
  check "MUT-nosocket: …and issued NO tmux command at all — the refusal is before the kill, not after it" "0" "$(wc -l < "$SG24_TMUX_LOG" | tr -d ' ')"
fi

# ── 25) T-42bb: the carrier must outlive its caller, and never die silently ──
#
# WHAT HAPPENED (2026-08-10, on a run that had already spent money). run.sh was
# started as a background command by an agent session. The session was collected;
# the carrier was killed WITH it, mid-poll. The agent it had spawned did NOT die
# (agents live in tmux). So: nobody judged, nobody tore down, a real agent kept
# burning quota — and the waiter never learned, because the rc it was watching
# was the rc of the shell that died, and that rc was never written. A dead run
# and a running run were the same silence.
#
# TWO PROPERTIES, and the second is the one that must not be traded away:
#   ① the carrier puts ITSELF in a new session, so a group kill aimed at the
#     caller cannot reach it (it must not depend on the caller remembering
#     `nohup` — that is the class of bug this whole gate exists to delete);
#   ② however it dies, a terminal signal file appears. Because if ① ever fails
#     for a reason nobody predicted, the failure must be a VISIBLE death.
#
# Hermetic: no server, no agent, no tmux, no money. The fixture below is the
# skeleton of run.sh's carrier wiring around a `sleep`, sourcing the REAL
# lib/carrier.sh; 25f then pins that run.sh is wired the same way, since a
# perfect lib called from nowhere protects nothing (case 20f's lesson).
SG_CARRIER="$SG_DIR/lib/carrier.sh"
SG25="$SHIMDIR/sg25"; rm -rf "$SG25"; mkdir -p "$SG25"
SG25_FIX="$SG25/carrier-fixture.sh"
cat > "$SG25_FIX" <<'SH'
#!/usr/bin/env bash
set -uo pipefail
. "$SG25_LIB"
RUN_DIR="$1"
export OC_SG_RUN_DIR="$RUN_DIR"
sg_carrier_detach "$0" "$@"
cleanup() {
  local rc=$?
  sg_carrier_write "$rc"
  sg_carrier_watchdog_stop
}
trap cleanup EXIT
sg_carrier_arm "$RUN_DIR/outer.rc"
sg_carrier_watchdog
printf '%s\n' "$$" > "$RUN_DIR/carrier.pid"
sleep "$SG25_SLEEP"
printf 'finished\n' > "$RUN_DIR/finished"
exit "$SG25_RC"
SH

# Start the fixture as the leader of its OWN session, so the test can kill that
# whole process group the way a supervisor collecting a session does — WITHOUT
# taking this test suite (which shares a process group with everything it spawns)
# down as collateral. Prints the leader's pid; its pgid equals that pid.
_sg25_spawn() { # _sg25_spawn RUN_DIR [env assignments…] -> leader pid
  local run_dir="$1"; shift
  python3 -c '
import os, sys
pid = os.fork()
if pid:
    print(pid)
    sys.exit(0)
# The child must NOT keep this command substitution`s pipe open, or the caller
# would block until the fixture exits — which is the opposite of the point.
fd = os.open(os.devnull, os.O_RDWR)
os.dup2(fd, 1)
os.dup2(fd, 2)
os.setsid()
os.execvp("env", ["env"] + sys.argv[1:])
' "$@" bash "$SG25_FIX" "$run_dir"
}
_sg25_wait_file() { # _sg25_wait_file PATH DEADLINE_TENTHS -> 0 if it appeared
  local p="$1" n="${2:-100}" i
  for ((i = 0; i < n; i++)); do [[ -e "$p" ]] && return 0; sleep 0.1; done
  return 1
}
_sg25_rc() { cat "$1/outer.rc" 2>/dev/null | tr -d ' \n'; }

# 25a) THE INCIDENT ITSELF: kill the caller's whole process group, hard (SIGKILL
# — no trap can soften it, which is exactly what a collected session looks like)
# while the run is mid-flight. Both halves are asserted, because either alone is
# a false comfort: the work must FINISH, and the terminal signal must EXIST.
SG25_A="$SG25/a"; mkdir -p "$SG25_A"
_sg25_leader="$(_sg25_spawn "$SG25_A" "SG25_LIB=$SG_CARRIER" SG25_SLEEP=4 SG25_RC=0 OC_SG_WATCHDOG_INTERVAL=1)"
if ! _sg25_wait_file "$SG25_A/carrier.pid" 100; then
  bad "carrier: the fixture never started (no carrier.pid) — case 25a is testing nothing"
else
  kill -KILL "-$_sg25_leader" 2>/dev/null
  _sg25_wait_file "$SG25_A/finished" 120 || true
  [[ -f "$SG25_A/finished" ]] \
    && ok "carrier: the caller's process group was SIGKILLed mid-run and the carrier RAN TO COMPLETION anyway" \
    || bad "carrier: a group SIGKILL aimed at the caller killed the carrier too — the run does not outlive the session that started it"
  _sg25_wait_file "$SG25_A/outer.rc" 60 || true
  check "carrier: …and the terminal signal exists, with the run's own rc" "0" "$(_sg25_rc "$SG25_A")"
fi

# 25b) THE CONTROL, and it is what makes 25a mean anything: the SAME kill against
# a carrier that did not detach (OC_SG_NO_DETACH=1) must reproduce the incident —
# the work stops, and there is no terminal signal. Without this, 25a would also
# pass on a machine where that kill happened not to reach anything.
SG25_B="$SG25/b"; mkdir -p "$SG25_B"
_sg25_leader_b="$(_sg25_spawn "$SG25_B" "SG25_LIB=$SG_CARRIER" SG25_SLEEP=4 SG25_RC=0 OC_SG_NO_DETACH=1 OC_SG_WATCHDOG_INTERVAL=1)"
if ! _sg25_wait_file "$SG25_B/carrier.pid" 100; then
  bad "carrier: the no-detach control never started — case 25b is testing nothing"
else
  kill -KILL "-$_sg25_leader_b" 2>/dev/null
  sleep 6
  [[ -f "$SG25_B/finished" ]] \
    && bad "carrier: CONTROL BROKEN — the un-detached carrier survived a group SIGKILL, so 25a's survival proves nothing about the detach" \
    || ok "carrier: control — WITHOUT the detach, the same kill stops the run dead (this is the incident, reproduced)"
  # The watchdog is a child of the carrier and shares its process group here, so
  # it dies in the same volley: without the detach there is nobody left to
  # write anything. That is the silence this whole case exists to remove.
  [[ -f "$SG25_B/outer.rc" ]] \
    && bad "carrier: CONTROL BROKEN — the un-detached carrier still produced a terminal signal, so 25a's signal proves nothing" \
    || ok "carrier: control — and WITHOUT the detach there is no terminal signal at all: a dead run and a running run look identical (rc file absent)"
fi

# 25c) DEATH BY SIGNAL. TERM aimed at the carrier itself must still leave a
# signal, with the reason recorded — a death that says what killed it.
# ⚠️ TIMING, stated because the assertion below would otherwise be read as
# stronger than it is: bash runs a caught signal's trap only once the FOREGROUND
# COMMAND IT IS WAITING ON returns. So the signal file appears when the carrier
# next regains control (here: when the fixture's `sleep` ends), not at the
# instant of the TERM. The guarantee is that it appears AT ALL and carries the
# right rc and reason — not that it is instantaneous. The instant-death case is
# 25d's SIGKILL, which the watchdog answers without waiting for bash.
SG25_C="$SG25/c"; mkdir -p "$SG25_C"
_sg25_spawn "$SG25_C" "SG25_LIB=$SG_CARRIER" SG25_SLEEP=4 SG25_RC=0 OC_SG_WATCHDOG_INTERVAL=1 >/dev/null
if ! _sg25_wait_file "$SG25_C/carrier.pid" 100; then
  bad "carrier: the TERM fixture never started — case 25c is testing nothing"
else
  kill -TERM "$(cat "$SG25_C/carrier.pid")" 2>/dev/null
  _sg25_wait_file "$SG25_C/outer.rc" 150 || true
  check "carrier: a TERM to the carrier still writes the terminal signal (128+15)" "143" "$(_sg25_rc "$SG25_C")"
  [[ -f "$SG25_C/finished" ]] \
    && bad "carrier: the TERM never actually stopped the run (it reached its end), so the 143 above says nothing about a signalled death" \
    || ok "carrier: …and the run really was cut short by it (its completion marker was never written)"
  grep -q 'signal:TERM' "$SG25_C/outer.status" 2>/dev/null \
    && ok "carrier: …and outer.status records WHY it ended — $(tail -1 "$SG25_C/outer.status")" \
    || bad "carrier: the rc was written but nothing recorded that a signal caused it (outer.status: $(cat "$SG25_C/outer.status" 2>/dev/null))"
fi

# 25d) DEATH NO TRAP CAN SEE. SIGKILL straight at the carrier: every trap above
# is a promise bash can only keep while bash is alive, and this is the death that
# produced the incident's silence. The watchdog is the layer that answers it.
SG25_D="$SG25/d"; mkdir -p "$SG25_D"
_sg25_spawn "$SG25_D" "SG25_LIB=$SG_CARRIER" SG25_SLEEP=20 SG25_RC=0 OC_SG_WATCHDOG_INTERVAL=1 >/dev/null
if ! _sg25_wait_file "$SG25_D/carrier.pid" 100; then
  bad "carrier: the SIGKILL fixture never started — case 25d is testing nothing"
else
  kill -KILL "$(cat "$SG25_D/carrier.pid")" 2>/dev/null
  _sg25_wait_file "$SG25_D/outer.rc" 100 || true
  check "carrier: even an untrappable SIGKILL leaves a terminal signal (the watchdog writes it)" "137" "$(_sg25_rc "$SG25_D")"
  grep -q 'vanished' "$SG25_D/outer.status" 2>/dev/null \
    && ok "carrier: …and it says the carrier VANISHED rather than ended — $(tail -1 "$SG25_D/outer.status")" \
    || bad "carrier: a signal appeared for the SIGKILL case but never said the carrier vanished (outer.status: $(cat "$SG25_D/outer.status" 2>/dev/null))"
fi

# 25e) THE ORDINARY ENDS still carry the run's own rc — including a REFUSAL,
# which is the shape of every `exit 2` guard in run.sh. A terminal signal that
# flattened every ending to 0 would be worse than none.
SG25_E="$SG25/e"; mkdir -p "$SG25_E"
_sg25_spawn "$SG25_E" "SG25_LIB=$SG_CARRIER" SG25_SLEEP=1 SG25_RC=2 OC_SG_WATCHDOG_INTERVAL=1 >/dev/null
_sg25_wait_file "$SG25_E/outer.rc" 100 || true
check "carrier: an ordinary exit writes ITS OWN rc, not a flattened 0 (a refusal stays a refusal)" "2" "$(_sg25_rc "$SG25_E")"

# 25f) THE WIRING IN run.sh, in CODE. The lib can be perfect and called from
# nowhere. Three things are pinned: the detach happens, the traps are armed, and
# the terminal signal is written from the EXIT path (the same trap that runs
# teardown — so a run that refuses at a guard still reports).
_sg25_code() { grep -v '^[[:space:]]*#' "$1"; }
for _sg25_fn in sg_carrier_detach sg_carrier_arm sg_carrier_write; do
  _sg25_hits="$(_sg25_code "$SG_DIR/run.sh" | grep -cF "$_sg25_fn" || true)"
  [[ "${_sg25_hits:-0}" -ge 1 ]] \
    && ok "carrier: run.sh calls $_sg25_fn in code" \
    || bad "carrier: run.sh no longer calls $_sg25_fn — the carrier protection is wired to nothing"
done
# ORDER: the detach must come before the run does anything expensive or
# stateful. Detaching after setup.sh would leave the window in which the
# incident actually happened wide open.
_sg25_detach_line="$(_sg25_code "$SG_DIR/run.sh" | grep -n 'sg_carrier_detach' | head -1 | cut -d: -f1)"
_sg25_setup_line="$(_sg25_code "$SG_DIR/run.sh" | grep -n 'setup\.sh' | head -1 | cut -d: -f1)"
if [[ -n "$_sg25_detach_line" && -n "$_sg25_setup_line" && "$_sg25_detach_line" -lt "$_sg25_setup_line" ]]; then
  ok "carrier: run.sh detaches (code line $_sg25_detach_line) before it starts the isolated server (line $_sg25_setup_line)"
else
  bad "carrier: run.sh's detach does not precede setup.sh (detach=${_sg25_detach_line:-none} setup=${_sg25_setup_line:-none}) — the run would spend part of its life killable by its caller"
fi

# ── 26) T-42bb: the answers to ②⑧⑨ must not reach the agent's own shell ──────
#
# 🔴 WHAT WAS MEASURED, statically end to end plus the last hop live: run.sh 5
# exports OC_SG_SCENE_NONCE / OC_SG_PEER_NONCE / OC_SG_IMAGE_ANSWER to the actor;
# actors/live.sh started the warden with `env -u OC_WARDEN_TOKFILE …` (ONE
# variable unset); cli/ocwarden's execRunner.Run never sets cmd.Env, so the child
# inherits os.Environ(); and the tmux `new-session` it issues inherits that in
# turn — verified on a throwaway socket: a value exported before
# `tmux -L … new-session -d 'env > f'` is in f. So ⑨'s answer sat one `env` away
# from the real agent, and ⑨'s own comment says a leak there makes a blind
# agent's green indistinguishable from a real one. The leak scan could not see
# it: it read server TEXT only.
#
# The fix is in the harness, not in cli/ocwarden (that spawn path is the whole
# fleet's). lib/scrub.sh removes the harness's entire OC_SG_*/SG_* namespace from
# the child environment and proves it before the spawn. This case is hermetic: it
# starts no server, spawns no agent, and works on a COPY of the lib so the mutant
# can never touch the real one.
SG26="$SHIMDIR/sg-scrub"; mkdir -p "$SG26"
SG_SCRUB="$SG_DIR/lib/scrub.sh"
if [[ ! -f "$SG_SCRUB" ]]; then
  bad "seven_gate: lib/scrub.sh is gone — nothing is keeping ②⑧⑨'s answers out of the agent's environment"
else
  cp "$SG_SCRUB" "$SG26/scrub.sh"
  # 26a) the child environment is really clean, and the check can really see.
  _sg26() { # _sg26 <lib> [interpreter] [PATH] -> "<assert-rc>|<secret hits>|<harness names>"
    env -i PATH="${3:-$PATH}" HOME="${HOME:-/tmp}" \
        OC_SG_IMAGE_ANSWER=481902 OC_SG_SCENE_NONCE=sg-nonce-deadbeef \
        SG_TOKEN=owner-token-abc \
        "${2:-bash}" -c '
set -uo pipefail
. "$1" || exit 9
sg_scrub_assert "481902" "sg-nonce-deadbeef" "owner-token-abc" >/dev/null 2>&1; a=$?
h=$(sg_scrub_env printenv | grep -cE "481902|sg-nonce-deadbeef|owner-token-abc" || true)
n=$(sg_scrub_env printenv | grep -cE "^(OC_SG_|SG_)" || true)
printf "%s|%s|%s\n" "$a" "$h" "$n"' _ "$1"
  }
  check "seven_gate: with the scrub in place, the environment the warden (and therefore the agent) would inherit carries none of ②⑧⑨'s answers" \
    "0|0|0" "$(_sg26 "$SG26/scrub.sh")"
  # 26a-bis) THE SAME THING UNDER THE INTERPRETER THIS ACTUALLY RUNS ON.
  #
  # 🔴 THE CELL ABOVE WAS BLIND FOR A REASON WORTH KEEPING WRITTEN DOWN: it says
  # `env -i PATH="$PATH"`, i.e. it inherits the DEVELOPER'S PATH, so it only ever
  # exercised whatever bash is early on it (5.3.9 here). actors/live.sh is
  # `#!/usr/bin/env bash`, so on a Mac without Homebrew bash — or under any
  # trimmed launchd/cron PATH — the interpreter is the stock /bin/bash, 3.2.57.
  # MEASURED at 68e3bfd1: this file's names_left= filter was written as a
  # one-line `case` inside `$( )`, which 3.2 cannot parse; sg_scrub_assert died
  # mid-function and live.sh refused to spawn ONE HOP BEFORE THE SPEND, looking
  # exactly like a machine that never came online — and this suite was green.
  # So the PATH is pinned to /usr/bin:/bin and the interpreter is named.
  if [[ -x "$SG_STOCK_BASH" ]]; then
    check "seven_gate: …and the same holds under the stock $SG_STOCK_BASH with a pinned PATH (the hop that refuses to spawn must work on a stock macOS, not just where Homebrew bash is first on PATH)" \
      "0|0|0" "$(_sg26 "$SG26/scrub.sh" "$SG_STOCK_BASH" /usr/bin:/bin)"
    # MUT-inlinecase — the 68e3bfd1 shape put back, verbatim. Three cells,
    # because the interesting fact is the DISAGREEMENT between interpreters.
    awk '{ if ($0 ~ /\| sg_scrub_filter\)"$/) {
             print "                | while IFS= read -r n; do";
             print "                    for p in $SG_SCRUB_PREFIXES; do";
             print "                      case \"$n\" in \"$p\"*) printf '"'"'%s '"'"' \"$n\"; break ;; esac";
             print "                    done";
             print "                  done)\"" } else print }' \
        "$SG26/scrub.sh" > "$SG26/scrub-inline.sh"
    if ! grep -q 'in "\$p"\*) printf' "$SG26/scrub-inline.sh"; then
      bad "seven_gate: MUT-inlinecase did not apply to lib/scrub.sh — the names_left= pipeline moved, so 26a-bis is testing nothing (fix the awk)"
      bad "seven_gate: (MUT-inlinecase second cell skipped — mutant did not apply)"
      bad "seven_gate: (MUT-inlinecase third cell skipped — mutant did not apply)"
    else
      _sg26_inl32="$(_sg26 "$SG26/scrub-inline.sh" "$SG_STOCK_BASH" /usr/bin:/bin)"
      _sg26_inl32_clean=no; [[ "$_sg26_inl32" == "0|0|0" ]] && _sg26_inl32_clean=yes
      check "MUT-inlinecase: with the filter written back as a one-line case inside \$( ), the stock $SG_STOCK_BASH never reaches a clean spawn (got '${_sg26_inl32:-<the assert died mid-function, there is not even an rc>}')" \
        "no" "$_sg26_inl32_clean"
      # …and the disagreement itself. The UNPINNED form of the cell above (the
      # one that says `PATH="$PATH"` and plain `bash`) reports this same file
      # perfectly clean on bash 4+ — that blindness is the whole reason the
      # pinned cell exists. The expectation is written per major version so this
      # suite's assertion COUNT and RESULT do not depend on the host: where the
      # first bash on PATH is 3.2 it agrees with the pinned cell instead.
      # 🔴 Ask the interpreter _sg26 resolves (first `bash` on PATH), not this
      # shell's BASH_VERSINFO: `/bin/bash run.sh` with Homebrew bash first on
      # PATH (or the reverse) runs one and is judged by the other.
      _sg26_unpinned_ver="$(env -i PATH="$PATH" bash -c 'echo "${BASH_VERSINFO[0]}.${BASH_VERSINFO[1]}"' 2>/dev/null)"
      _sg26_unpinned_exp="0|0|0"
      if [[ ! "$_sg26_unpinned_ver" =~ ^[0-9]+\.[0-9]+$ ]]; then
        # An empty answer would read as "3.2" and expect the empty result a
        # missing bash also produces — the cell would pass on nothing.
        bad "MUT-inlinecase: could not read the version of the first bash on PATH (got '${_sg26_unpinned_ver}') — the UNPINNED cell has no expectation"
      elif [[ "${_sg26_unpinned_ver%%.*}" -lt 4 ]]; then
        _sg26_unpinned_exp=""
      fi
      check "MUT-inlinecase: …and the UNPINNED interpreter (first bash on PATH, ${_sg26_unpinned_ver:-<none>}) reports what its major version predicts on the identical file — on 4+ that is a spotless '0|0|0', which is exactly the blindness the pinned cell was added to remove" \
        "$_sg26_unpinned_exp" "$(_sg26 "$SG26/scrub-inline.sh")"
      "$SG_STOCK_BASH" -n "$SG26/scrub-inline.sh" 2>/dev/null
      check "MUT-inlinecase: …and even the stock binary's own \`-n\` passes it (a command substitution is parsed when it is EXPANDED) — which is why 23e's static parse is not enough on its own" \
        "0" "$?"
    fi
  else
    bad "seven_gate: no executable $SG_STOCK_BASH — the scrub is only ever exercised under whatever bash is first on PATH"
    bad "seven_gate: (MUT-inlinecase skipped — no stock bash)"
    bad "seven_gate: (MUT-inlinecase skipped — no stock bash)"
    bad "seven_gate: (MUT-inlinecase skipped — no stock bash)"
  fi
  # 26b) MUTANT — the derivation severed, the assertion must REFUSE and NAME it.
  # Without this, 26a is satisfied by an environment that never had the secrets.
  sed 's/^sg_scrub_names() {$/sg_scrub_names() { return 0;/' \
      "$SG26/scrub.sh" > "$SG26/scrub-mut.sh"
  if ! grep -q 'sg_scrub_names() { return 0;' "$SG26/scrub-mut.sh"; then
    bad "seven_gate: MUT-noscrub did not apply to lib/scrub.sh — the function signature moved, so case 26b is testing nothing (fix the sed)"
  else
    _sg26_mut="$(_sg26 "$SG26/scrub-mut.sh")"
    check "MUT-noscrub: with the scrub reduced to a no-op, the child environment carries all three answers again" \
      "3" "$(printf '%s' "$_sg26_mut" | cut -d'|' -f2)"
    check "MUT-noscrub: …and sg_scrub_assert REFUSES rather than letting the spawn happen" \
      "1" "$(printf '%s' "$_sg26_mut" | cut -d'|' -f1)"
    _sg26_msg="$(env -i PATH="$PATH" HOME="${HOME:-/tmp}" OC_SG_IMAGE_ANSWER=481902 \
      bash -c '. "$1"; sg_scrub_assert "481902" 2>&1' _ "$SG26/scrub-mut.sh")"
    case "$_sg26_msg" in
      *OC_SG_IMAGE_ANSWER*) ok "MUT-noscrub: …and it NAMES the variable that survived — $(printf '%s' "$_sg26_msg" | tail -1)" ;;
      *) bad "MUT-noscrub: the refusal never named what leaked, so it would not tell anyone what to fix: $_sg26_msg" ;;
    esac
  fi
  # 26c) THE POSITIVE CONTROL OF THE POSITIVE CONTROL. A scrub that is asked
  # about secrets that were never in the environment must refuse too — otherwise
  # "clean" is reachable by asking the wrong question.
  _sg26_vac="$(env -i PATH="$PATH" HOME="${HOME:-/tmp}" \
    bash -c '. "$1"; sg_scrub_assert "not-in-this-environment" >/dev/null 2>&1; echo $?' _ "$SG26/scrub.sh")"
  check "seven_gate: the scrub refuses when its own control finds nothing (a vacuous 'clean' is not a pass)" \
    "1" "$_sg26_vac"
  # 26d) THE WIRING. The lib can be perfect and called from nowhere — which is
  # exactly what happened to the `env -u OC_WARDEN_TOKFILE` line it replaces.
  _sg26_code() { grep -v '^[[:space:]]*#' "$1"; }
  _sg26_live="$SG_DIR/actors/live.sh"
  grep -qF 'sg_scrub_assert' <<<"$(_sg26_code "$_sg26_live")" \
    && ok "seven_gate: live.sh proves the scrub in CODE before it starts the warden" \
    || bad "seven_gate: live.sh no longer calls sg_scrub_assert — the proof is wired to nothing and ⑨'s answer rides into the agent's shell again"
  _sg26_assert_line="$(_sg26_code "$_sg26_live" | grep -n 'sg_scrub_assert' | head -1 | cut -d: -f1)"
  _sg26_warden_line="$(_sg26_code "$_sg26_live" | grep -n 'sg_warden_start ' | head -1 | cut -d: -f1)"
  if [[ -n "$_sg26_assert_line" && -n "$_sg26_warden_line" && "$_sg26_assert_line" -lt "$_sg26_warden_line" ]]; then
    ok "seven_gate: …and it proves it BEFORE the warden starts (code line $_sg26_assert_line < $_sg26_warden_line)"
  else
    bad "seven_gate: live.sh's scrub proof does not precede the warden start (assert=${_sg26_assert_line:-none} warden=${_sg26_warden_line:-none}) — a refusal after the spawn is not a refusal"
  fi
  grep -qE 'sg_scrub_exec[[:space:]]+env' <<<"$(_sg26_code "$SG_DIR/lib/warden.sh")" \
    && ok "seven_gate: …and the warden is actually launched THROUGH the scrub (lib/warden.sh)" \
    || bad "seven_gate: lib/warden.sh launches the warden without sg_scrub_exec — the assertion above would be proving something about an environment the warden never gets"
  # 26e) ⑭'s TWO CODES. run.sh hands them to the actor (the stub warns when an
  # answer lacks its code), so they ride the same chain; the namespace scrub
  # removes them, and live.sh's proof must name them or it vouches for nothing.
  _sg26_dl="$(env -i PATH="$PATH" HOME="${HOME:-/tmp}" OC_SG_DELIVERY_NONCE=DL-7A11D0CE \
      OC_SG_HANDOVER_NONCE=QC-5EED5EED bash -c '
. "$1" || exit 9
sg_scrub_assert "DL-7A11D0CE" "QC-5EED5EED" >/dev/null 2>&1; a=$?
printf "%s|%s\n" "$a" "$(sg_scrub_env printenv | grep -cE "DL-7A11D0CE|QC-5EED5EED" || true)"' _ "$SG26/scrub.sh")"
  check "seven_gate: the colleague's two codes do not survive into the environment the agent would inherit" "0|0" "$_sg26_dl"
  _sg26_needles="$(_sg26_code "$_sg26_live" | awk '/sg_scrub_assert/{f=1} f{print} f&&/\|\| die/{exit}')"
  for _sg26_v in OC_SG_HANDOVER_NONCE OC_SG_DELIVERY_NONCE; do
    case "$_sg26_needles" in
      *"\${$_sg26_v:-}"*) ok "seven_gate: live.sh's scrub proof names \$$_sg26_v" ;;
      *) bad "seven_gate: live.sh's scrub proof does not name \$$_sg26_v — a scrub that missed ⑭'s code would pass it" ;;
    esac
    _sg26_pass="$(_sg26_code "$SG_DIR/run.sh" | grep -cE "^$_sg26_v=\"\\\$(HANDOVER|DELIVERY)_NONCE\"|[[:space:]]$_sg26_v=\"\\\$(HANDOVER|DELIVERY)_NONCE\"" || true)"
    check "seven_gate: run.sh hands \$$_sg26_v to the actor (otherwise the proof above checks an empty needle)" "1" "${_sg26_pass:-0}"
  done
fi

# ── 27) T-45: the independent-exec carrier is tmux, and its guard is live ────
#
# setup.sh and teardown.sh are invoked by agents as separate execs.  A paired
# measurement in this Codex runtime saw the old nohup listener disappear at the
# next exec while the tmux listener remained; that is an observed failure mode,
# not a universal claim about every executor.  This case therefore pins the
# selected carrier's explicit management properties in a hermetic fixture:
# tmux is an explicit prerequisite, every socket/session name is per-run and
# non-fleet, and setup/teardown really execute the helper calls.  The fake tmux
# never creates a real server; it only records argv and returns controlled
# answers.
T45_TMUX_FIXTURE="$SHIMDIR/t45-tmux"
mkdir -p "$T45_TMUX_FIXTURE/bin" "$T45_TMUX_FIXTURE/empty"
T45_TMUX_LOG="$T45_TMUX_FIXTURE/tmux.log"
cat > "$T45_TMUX_FIXTURE/bin/tmux" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "${T45_TMUX_LOG:?}"
case "$*" in
  *display-message*) printf '4242\n'; exit 0 ;;
  *has-session*) exit 0 ;;
  *kill-session*) exit 0 ;;
  *new-session*) exit 0 ;;
  *) exit 1 ;;
esac
SH
chmod +x "$T45_TMUX_FIXTURE/bin/tmux"
T45_TMUX_LIB="$HERE/../lib/tmux.sh"
if [[ ! -f "$T45_TMUX_LIB" ]]; then
  bad "T-45: lib/tmux.sh is missing — the independent-exec carrier has no implementation"
else
  # tmux.sh deliberately consumes common.sh's single environment-scrub helper;
  # source both here so this fixture exercises the same wiring as setup.sh.
  source "$HERE/../lib/common.sh"
  source "$T45_TMUX_LIB"
  _t45_code() { grep -v '^[[:space:]]*#' "$1"; }
  T45_SETUP="$HERE/../setup.sh"
  T45_TEARDOWN="$HERE/../teardown.sh"
  T45_SETUP_CODE="$(_t45_code "$T45_SETUP")"
  T45_TEARDOWN_CODE="$(_t45_code "$T45_TEARDOWN")"
  grep -qE '^[[:space:]]*source .*lib/tmux\.sh' <<<"$T45_SETUP_CODE" \
    && ok "T-45: setup.sh sources the tmux helper in code" \
    || bad "T-45: setup.sh no longer sources lib/tmux.sh — its independent-exec fix is disconnected"
  T45_START_CALL='if ! SERVE_LAUNCH_PID="$(oc_e2e_tmux_start '
  grep -qF "$T45_START_CALL" <<<"$T45_SETUP_CODE" \
    && ok "T-45: setup.sh starts the server through the tmux helper" \
    || bad "T-45: setup.sh has no executable oc_e2e_tmux_start assignment — a trailing comment must not satisfy the carrier guard"
  if grep -qE '^[[:space:]]*oc_e2e_tmux_stop[[:space:]]' <<<"$T45_TEARDOWN_CODE" \
     && grep -qF 'if [ -e "$STATE_DIR/tmux.socket" ] || [ -e "$STATE_DIR/tmux.session" ]; then' <<<"$T45_TEARDOWN_CODE" \
     && ! grep -qE '^[[:space:]]*if[[:space:]]+false([;[:space:]]|$)' <<<"$T45_TEARDOWN_CODE"; then
    ok "T-45: teardown.sh executes the exact tmux stop and clears even empty state files"
  else
    bad "T-45: teardown.sh must execute oc_e2e_tmux_stop and clear even empty tmux state files"
  fi

  T45_OLD_PATH="$PATH"
  PATH="$T45_TMUX_FIXTURE/bin:$PATH"
  export T45_TMUX_LOG
  T45_SOCKET='oc-e2e-0123456789abcdef0123456789abcdef'
  T45_SESSION='oc-e2e-fedcba9876543210fedcba9876543210'

  : > "$T45_TMUX_LOG"
  T45_START_PID="$(oc_e2e_tmux_start "$T45_SOCKET" "$T45_SESSION" '/tmp/repo' '/tmp/server' '/tmp/log' 2>"$T45_TMUX_FIXTURE/start.stderr")"
  T45_START_RC=$?
  check "T-45: a private tmux carrier starts successfully" "0" "$T45_START_RC"
  check "T-45: the carrier returns the numeric pane pid for diagnostics" "4242" "$T45_START_PID"
  if grep -qF -- "-L $T45_SOCKET" "$T45_TMUX_LOG" \
     && grep -qF 'env -u OC_ID -u OC_TOKEN -u OC_BASE OC_RELEASE_SITE_BASE=http://127.0.0.1:1' "$T45_TMUX_LOG"; then
    ok "T-45: start uses the requested private socket and single-source env scrub"
  else
    bad "T-45: start did not pass the private socket and single-source env scrub to tmux (log: $(tr '\n' '|' < "$T45_TMUX_LOG"))"
  fi
  grep -qF 'new-session' "$T45_TMUX_LOG" \
    && ok "T-45: start creates a detached tmux session" \
    || bad "T-45: start never issued new-session (log: $(tr '\n' '|' < "$T45_TMUX_LOG"))"
  # T-107: ocserverd no longer implies the subcommand — a bare invocation prints
  # usage and exits 2, so a carrier that lost the word `serve` starts a session
  # that dies immediately and the whole e2e run fails somewhere else entirely.
  # Anchored on the server path so the word has to sit in the ARGUMENT position,
  # not merely appear somewhere in the command line.
  grep -qF -- '"/tmp/server" serve ' "$T45_TMUX_LOG" \
    && ok "T-45: start passes 'serve' explicitly, right after the server binary" \
    || bad "T-45: start does not invoke the server as '<server> serve' — a bare ocserverd exits 2 forever (log: $(tr '\n' '|' < "$T45_TMUX_LOG"))"

  oc_e2e_tmux_stop "$T45_SOCKET" "$T45_SESSION" \
    >"$T45_TMUX_FIXTURE/stop.stdout" 2>"$T45_TMUX_FIXTURE/stop.stderr"
  T45_STOP_RC=$?
  check "T-45: the exact private tmux session stops cleanly" "0" "$T45_STOP_RC"
  grep -qF 'kill-session' "$T45_TMUX_LOG" \
    && ok "T-45: teardown issues kill-session on the exact private session" \
    || bad "T-45: teardown never issued the exact kill-session (log: $(tr '\n' '|' < "$T45_TMUX_LOG"))"

  T45_BEFORE_CALLS="$(wc -l < "$T45_TMUX_LOG" | tr -d ' ')"
  oc_e2e_tmux_stop 'officraft' "$T45_SESSION" \
    >"$T45_TMUX_FIXTURE/shared.stdout" 2>"$T45_TMUX_FIXTURE/shared.stderr"
  T45_SHARED_RC=$?
  T45_AFTER_CALLS="$(wc -l < "$T45_TMUX_LOG" | tr -d ' ')"
  check "T-45: a cleanup aimed at the fleet socket is refused" "2" "$T45_SHARED_RC"
  check "T-45: the fleet-socket refusal issues no tmux command" "$T45_BEFORE_CALLS" "$T45_AFTER_CALLS"
  grep -qF 'shared or production' "$T45_TMUX_FIXTURE/shared.stderr" \
    && ok "T-45: the fleet-socket refusal names the safety boundary" \
    || bad "T-45: the fleet-socket refusal is silent or unnamed (stderr: $(cat "$T45_TMUX_FIXTURE/shared.stderr"))"

  T45_NO_TMUX_MSG="$(PATH="$T45_TMUX_FIXTURE/empty" /bin/bash -c '. "$1"; oc_e2e_tmux_require' _ "$T45_TMUX_LIB" 2>&1)"
  T45_NO_TMUX_RC=$?
  check "T-45: missing tmux fails before setup can create an isolated server" "2" "$T45_NO_TMUX_RC"
  case "$T45_NO_TMUX_MSG" in
    *'tmux is required'*) ok "T-45: missing tmux explains the independent-exec prerequisite" ;;
    *) bad "T-45: missing tmux did not explain the prerequisite (stderr: $T45_NO_TMUX_MSG)" ;;
  esac

  # The helper's fail-closed refusal is necessary for a member runtime, but CI
  # itself is one continuous shell step and does not naturally need a carrier.
  # The macOS real-browser job must therefore install the dependency explicitly;
  # otherwise this suite can be green locally and dead before its first spec in
  # CI. Extract only the macos-e2e job so a comment or another job cannot satisfy
  # this check.
  T45_CI_WORKFLOW="$HERE/../../.github/workflows/ci.yml"
  if [[ ! -f "$T45_CI_WORKFLOW" ]]; then
    bad "T-45: CI workflow is missing — the macos-e2e tmux prerequisite is not guarded"
  else
    T45_CI_E2E_CODE="$(awk '
      /^  macos-e2e:[[:space:]]*$/ { in_job=1; next }
      in_job && /^  [[:alnum:]_.-]+:[[:space:]]*$/ { exit }
      in_job { print }
    ' "$T45_CI_WORKFLOW")"
    T45_CI_TMUX_STEP_LINE="$(printf '%s\n' "$T45_CI_E2E_CODE" | grep -nE '^[[:space:]]*- name: install tmux for isolated e2e[[:space:]]*$' | head -1 | cut -d: -f1)"
    T45_CI_BREW_LINE="$(printf '%s\n' "$T45_CI_E2E_CODE" | grep -nE '^[[:space:]]*brew install tmux[[:space:]]*$' | head -1 | cut -d: -f1)"
    T45_CI_VERIFY_LINE="$(printf '%s\n' "$T45_CI_E2E_CODE" | grep -nE '^[[:space:]]*tmux -V[[:space:]]*$' | head -1 | cut -d: -f1)"
    T45_CI_RUN_LINE="$(printf '%s\n' "$T45_CI_E2E_CODE" | grep -nE '^[[:space:]]*bash e2e_test/run_all\.sh([[:space:]]|$)' | head -1 | cut -d: -f1)"
    if [[ -n "$T45_CI_TMUX_STEP_LINE" && -n "$T45_CI_BREW_LINE" \
          && -n "$T45_CI_VERIFY_LINE" && -n "$T45_CI_RUN_LINE" \
          && "$T45_CI_TMUX_STEP_LINE" -lt "$T45_CI_RUN_LINE" \
          && "$T45_CI_BREW_LINE" -lt "$T45_CI_RUN_LINE" \
          && "$T45_CI_VERIFY_LINE" -lt "$T45_CI_RUN_LINE" ]]; then
      ok "T-45: macos-e2e installs and verifies tmux before run_all"
    else
      bad "T-45: macos-e2e has no guarded tmux install/verification before run_all — CI can die before the first spec"
    fi
  fi

  # MUTANT: rename the helper so a substring grep still sees
  # `oc_e2e_tmux_start` inside `DISABLED_oc_e2e_tmux_start`. The guard must
  # reject that source shape; it is not enough to prove the name appears.
  T45_START_MUT="$T45_TMUX_FIXTURE/setup-disabled-start.sh"
  sed 's/oc_e2e_tmux_start/DISABLED_oc_e2e_tmux_start/g' "$T45_SETUP" > "$T45_START_MUT"
  T45_START_MUT_CODE="$(_t45_code "$T45_START_MUT")"
  if grep -qF "$T45_START_CALL" <<<"$T45_START_MUT_CODE"; then
    bad "MUT-T-45: renaming oc_e2e_tmux_start left the carrier guard apparently green"
  else
    ok "MUT-T-45: renaming the carrier helper removes the exact executable call"
  fi

  T45_MUT="$T45_TMUX_FIXTURE/tmux-mut.sh"
  sed 's/^oc_e2e_tmux_validate_name() {$/oc_e2e_tmux_validate_name() { return 0;/' \
    "$T45_TMUX_LIB" > "$T45_MUT"
  if cmp -s "$T45_MUT" "$T45_TMUX_LIB"; then
    bad "T-45: namespace-guard mutant did not apply — the red-mutant proof is blind"
  else
    T45_MUT_LOG="$T45_TMUX_FIXTURE/mut.log"
    : > "$T45_MUT_LOG"
    T45_TMUX_LOG="$T45_MUT_LOG"
    T45_MUT_OUTPUT="$(PATH="$T45_TMUX_FIXTURE/bin:$PATH" /bin/bash -c '. "$1"; oc_e2e_tmux_stop officraft "$2"' _ "$T45_MUT" "$T45_SESSION" 2>"$T45_TMUX_FIXTURE/mut.stderr")"
    T45_MUT_RC=$?
    T45_MUT_CALLS="$(wc -l < "$T45_MUT_LOG" | tr -d ' ')"
    if [[ "$T45_MUT_RC" == "0" && "$T45_MUT_CALLS" -gt 0 ]]; then
      ok "MUT-T-45: removing the namespace guard lets the fleet-socket command through (the shipped guard is load-bearing)"
    else
      bad "MUT-T-45: removing the namespace guard did not make the unsafe command run (rc=$T45_MUT_RC calls=$T45_MUT_CALLS output=$T45_MUT_OUTPUT) — the test does not prove the guard matters"
    fi
  fi
  T45_TMUX_LOG="$T45_TMUX_FIXTURE/tmux.log"
  PATH="$T45_OLD_PATH"
  unset T45_TMUX_LOG
fi

# ── 28) T-45/B: member e2e must name the supported browser route ─────────────
#
# cmux/browser-tool is outside this repository, so source code cannot intercept
# `cmux browser open`.  The enforceable boundary is the supported harness
# selector plus the user-facing refusal: an explicit cmux route must fail before
# setup, and the docs must tell a member where to go instead of making it retry
# an unavailable backend.  The mutation below makes the message disappear; the
# assertion is deliberately about the shipped line, not a comment that merely
# mentions cmux.
T45_RUN_ALL="$HERE/../run_all.sh"
T45_MEMBER_ERROR="[run_all] FATAL: OffiCraft members do not use cmux browser for e2e;"
T45_MEMBER_ROUTE="[run_all] member e2e browser backend=Playwright"
T45_MEMBER_README="$HERE/../README.md"
T45_MEMBER_AGENTS="$HERE/../AGENTS.md"
T45_RUN_ALL_CODE="$(_t45_code "$T45_RUN_ALL")"
T45_CMUX_GATE_LINE="$(printf '%s\n' "$T45_RUN_ALL_CODE" | grep -nF 'case "${OC_E2E_BROWSER_BACKEND:-playwright}" in' | head -1 | cut -d: -f1)"
T45_SETUP_LINE="$(printf '%s\n' "$T45_RUN_ALL_CODE" | grep -nF 'if ! bash "$HERE/setup.sh"; then' | head -1 | cut -d: -f1)"
if grep -qF 'OC_E2E_BROWSER_BACKEND' <<<"$T45_RUN_ALL_CODE" \
   && [[ -n "$T45_CMUX_GATE_LINE" && -n "$T45_SETUP_LINE" \
         && "$T45_CMUX_GATE_LINE" -lt "$T45_SETUP_LINE" ]]; then
  ok "T-45/B: run_all has an explicit browser-backend selector before setup"
else
  bad "T-45/B: the browser-backend selector is missing or runs after setup — cmux must refuse before build/migrate/server"
fi
grep -qF "$T45_MEMBER_ERROR" "$T45_RUN_ALL" \
  && ok "T-45/B: explicit cmux selection fails with a named member-route error" \
  || bad "T-45/B: explicit cmux selection has no named member-route error"
grep -qF "$T45_MEMBER_ROUTE" "$T45_RUN_ALL" \
  && ok "T-45/B: the supported Playwright route is announced" \
  || bad "T-45/B: run_all no longer announces the supported Playwright route"
grep -qF 'OffiCraft members **do not use cmux browser for e2e**' "$T45_MEMBER_README" \
  && ok "T-45/B: README states the member cmux boundary in user-facing language" \
  || bad "T-45/B: README no longer states that members do not use cmux browser"
grep -qF 'If `agent.browsers.getForUrl(...)` says' "$T45_MEMBER_README" \
  && grep -qF '`No browser is available`' "$T45_MEMBER_README" \
  && ok "T-45/B: README maps the browser-tool failure to the supported route" \
  || bad 'T-45/B: README no longer explains what to do after `No browser is available`'
grep -qF 'OffiCraft 成員做 e2e **不使用 cmux browser**' "$T45_MEMBER_AGENTS" \
  && ok "T-45/B: AGENTS.md carries the same member contract for agents" \
  || bad "T-45/B: AGENTS.md no longer carries the member cmux contract"

T45_MEMBER_MUT="$T45_TMUX_FIXTURE/run-all-mut.sh"
sed '/OffiCraft members do not use cmux browser for e2e;/d' "$T45_RUN_ALL" > "$T45_MEMBER_MUT"
if grep -qF "$T45_MEMBER_ERROR" "$T45_MEMBER_MUT"; then
  bad "MUT-T-45/B: removing the cmux refusal line left the guard apparently green"
else
  ok "MUT-T-45/B: removing the cmux refusal line removes the named guard (message is load-bearing)"
fi

# ── 29) seven_gate: the warden starts as an installed one does, and its pid is its own
#
# actors/live.sh starts the warden through lib/warden.sh. Two wirings there are
# silent when wrong: an OC_TOKEN/OC_ID in the warden's environment hands the
# member the wrong identity (it then never hears a chat or a card answer), and a
# ledger pid that names the backgrounding subshell instead of the warden leaves
# the warden running after teardown. Hermetic: a fake warden records its own pid
# and environment; both libs are COPIED so the mutants never touch the real ones.
SG29="$SHIMDIR/sg-warden"; mkdir -p "$SG29"
if [[ ! -f "$SG_DIR/lib/warden.sh" ]]; then
  bad "seven_gate: lib/warden.sh is gone — nothing starts the live warden the way an installed one starts"
else
  cp "$SG_DIR/lib/scrub.sh" "$SG29/scrub.sh"; cp "$SG_DIR/lib/warden.sh" "$SG29/warden.sh"
  cat > "$SG29/fakewarden" <<'FW'
#!/bin/bash
d="$(dirname "$0")"; env > "$d/env.$$"; echo "$$" > "$d/pid.tmp" && mv "$d/pid.tmp" "$d/pid"; exec sleep 30
FW
  chmod +x "$SG29/fakewarden"
  _sg29() { # _sg29 <scrub> <warden> -> "<ledger pid>|<warden pid>|<env file>"
    : > "$SG29/pid"
    env -i PATH=/usr/bin:/bin HOME="${HOME:-/tmp}" OC_TOKEN=launcher-tok OC_ID=launcher-id \
        SG_TOKEN=owner-tok CLAUDECODE=1 bash -c '
. "$1" || exit 9; . "$2" || exit 9
sg_warden_start "$3" machine-tok http://127.0.0.1:1 sg-test "" "" "$3/fakewarden" "$3/log" || exit 8
for _ in $(seq 1 50); do [ -s "$3/pid" ] && break; sleep 0.1; done
w="$(cat "$3/pid" 2>/dev/null)"
printf "%s|%s|%s\n" "$SG_WARDEN_PID" "$w" "$3/env.$w"
kill "$SG_WARDEN_PID" "$w" 2>/dev/null' _ "$1" "$2" "$SG29"
  }
  IFS='|' read -r _l29 _w29 _e29 <<<"$(_sg29 "$SG29/scrub.sh" "$SG29/warden.sh")"
  if [[ -n "$_w29" && "$_l29" == "$_w29" ]]; then ok "seven_gate: the ledger pid IS the warden's own pid ($_w29)"
  else bad "seven_gate: the ledger pid '$_l29' is not the warden's pid '$_w29' — teardown would kill a shell and leave the warden running"; fi
  _env29="$(cat "$_e29" 2>/dev/null)"
  check "seven_gate: the warden gets no OC_TOKEN / OC_ID of its own (identity only from the token file)" "0" \
    "$(printf '%s\n' "$_env29" | grep -cE '^(OC_TOKEN|OC_ID)=')"
  check "seven_gate: OC_WARDEN_TOKFILE names this run's token file, which holds the machine token" "machine-tok" \
    "$(f="$(printf '%s\n' "$_env29" | sed -n 's/^OC_WARDEN_TOKFILE=//p')"; [[ "$f" == "$SG29/warden.tok" ]] && cat "$f")"
  check "seven_gate: the warden's token file is private (0600)" "-rw-------" "$(ls -l "$SG29/warden.tok" 2>/dev/null | cut -c1-10)"
  check "seven_gate: no harness or launcher-session variable reaches the warden" "0" \
    "$(printf '%s\n' "$_env29" | grep -cE '^(SG_|OC_SG_|CLAUDE|AI_AGENT)')"
  # 29-mutants: each wiring, broken alone, must turn the matching cell red.
  sed 's/^  exec env /  env /' "$SG29/scrub.sh" > "$SG29/scrub-noexec.sh"
  if cmp -s "$SG29/scrub.sh" "$SG29/scrub-noexec.sh"; then bad "seven_gate: MUT-noexec did not apply to sg_scrub_exec — the line moved, so 29's pid cell is testing nothing (fix the sed)"
  else
    IFS='|' read -r _l29m _w29m _ <<<"$(_sg29 "$SG29/scrub-noexec.sh" "$SG29/warden.sh")"
    if [[ -n "$_w29m" && "$_l29m" != "$_w29m" ]]; then ok "seven_gate: MUT-noexec (no exec) — the ledger pid is a subshell, and the cell can see it ($_l29m ≠ $_w29m)"
    else bad "seven_gate: MUT-noexec left ledger '$_l29m' == warden '$_w29m' — 29's pid cell cannot fail"; fi
  fi
  sed 's/env -u OC_TOKEN -u OC_ID/env -u OC_TOKEN/' "$SG29/warden.sh" > "$SG29/warden-keepid.sh"
  if cmp -s "$SG29/warden.sh" "$SG29/warden-keepid.sh"; then bad "seven_gate: MUT-keepid did not apply to lib/warden.sh — the env line moved (fix the sed)"
  else
    IFS='|' read -r _ _ _e29m <<<"$(_sg29 "$SG29/scrub.sh" "$SG29/warden-keepid.sh")"
    check "seven_gate: MUT-keepid (OC_ID not unset) — the launcher's OC_ID reaches the warden, and the cell can see it" "1" \
      "$(grep -cE '^OC_ID=launcher-id$' "$_e29m" 2>/dev/null)"
  fi
fi

# ── 30) seven_gate: teardown removes this run's OC_HOME, and nothing else ────
#
# The warden keys its data root on the run's namespace ($HOME/.officraft-<ns>),
# and that tree holds agents/<member>/.oc-env (a copy of secret env vars) and
# .oc-token. run.sh's cleanup removes it through lib/ochome.sh, which refuses
# unless the path is directly under $HOME/.officraft-sg-, the warden's launchd
# label or systemd unit is gone, no ledger pid lives and lsof names nothing under
# it. Hermetic: a fake $HOME under $SHIMDIR, a fake uname (Darwin unless SG30_OS
# says otherwise), launchctl, systemctl and lsof first on PATH, the lib
# COPIED for the mutants. Runs under the stock /bin/bash (CI's 3.2).
SG30="$SHIMDIR/sg-ochome"; mkdir -p "$SG30/bin" "$SG30/home" "$SG30/e2e" "$SG30/run"
SG30_BASH="$SG_STOCK_BASH"; [[ -x "$SG30_BASH" ]] || SG30_BASH=bash
cat > "$SG30/bin/launchctl" <<'SH'
#!/bin/bash
[ "$1" = print ] || exit 0
case "$2" in */"${SG30_LOADED:-<none>}") exit 0 ;; esac
exit 1
SH
printf '#!/bin/bash\necho "${SG30_OS:-Darwin}"\n' > "$SG30/bin/uname"
cat > "$SG30/bin/systemctl" <<'SH'
#!/bin/bash
[ "${SG30_NO_USER_MANAGER:-0}" = 1 ] && exit 1
unit="${!#}"
[ "$unit" = "${SG30_LOADED:-<none>}.service" ] && echo active || echo inactive
SH
cat > "$SG30/bin/lsof" <<'SH'
#!/bin/bash
[ "${SG30_LSOF_FAIL:-0}" = 1 ] && exit 1
echo "COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME"
echo "lsof 1 u cwd DIR 1,4 0 2 /"
[ -n "${SG30_LSOF_PATH:-}" ] && echo "claude 77 u cwd DIR 1,4 0 3 $SG30_LSOF_PATH"
exit 0
SH
printf '#!/bin/bash\nexit 0\n' > "$SG30/e2e/teardown.sh"
chmod +x "$SG30/bin/"*
cp "$SG_DIR/lib/ochome.sh" "$SG30/ochome.sh"

_sg30_mk() { # _sg30_mk NS — a member home shaped like the warden's
  mkdir -p "$SG30/home/.officraft-$1/agents/m1"
  printf 'SECRET=x\n' > "$SG30/home/.officraft-$1/agents/m1/.oc-env"
  printf 'tok\n' > "$SG30/home/.officraft-$1/agents/m1/.oc-token"
}
_sg30_there() { [[ -e "$SG30/home/.officraft-$1" ]] && echo yes || echo no; }
_sg30_real() { (cd -P "$SG30/home/.officraft-$1" && pwd -P); }
_sg30() { # _sg30 LIB NS LEDGER [VAR=val…] -> "<rc>|<still there>"; stderr → $SG30/err
  local lib="$1" ns="$2" ledger="$3" rc; shift 3
  env -i PATH="$SG30/bin:/usr/bin:/bin" HOME="$SG30/home" "$@" "$SG30_BASH" -c \
    '. "$1" || exit 9; sg_ochome_cleanup "$2" "$3"' _ "$lib" "$ns" "$ledger" >/dev/null 2>"$SG30/err"
  rc=$?
  printf '%s|%s\n' "$rc" "$(_sg30_there "$ns")"
}
_sg30_resolve() { # _sg30_resolve PATH [HOME] -> rc of sg_ochome_resolve
  env -i PATH=/usr/bin:/bin HOME="${2-$SG30/home}" "$SG30_BASH" -c \
    '. "$1" || exit 9; sg_ochome_resolve "$2"' _ "$SG30/ochome.sh" "$1" >/dev/null 2>&1
  echo $?
}

# 30a) AFTER A RUN. run.sh's own namespace mint and cleanup() are lifted out and
# RUN (teardown.sh and the carrier stubbed), against a member home created under
# the namespace that mint produced.
_sg30_mint="$(grep -E '^(OC_SG_NAMESPACE|OC_HOME_PREEXISTED)=' "$SG_DIR/run.sh")"
_sg30_cleanup="$(awk '/^cleanup\(\) \{$/{f=1} f{print} f&&/^\}$/{exit}' "$SG_DIR/run.sh")"
if [[ -z "$_sg30_mint" || -z "$_sg30_cleanup" ]]; then
  bad "seven_gate: run.sh's OC_SG_NAMESPACE mint or cleanup() moved — 30a is testing nothing"
else
  ok "seven_gate: run.sh's namespace mint and cleanup() can be lifted and run"
  mkdir -p "$SG30/home/.officraft" "$SG30/home/.officraft-sg-other"
  : > "$SG30/home/.officraft/sentinel"; : > "$SG30/home/.officraft-sg-other/sentinel"
  _sg30_a="$(env -i PATH="$SG30/bin:/usr/bin:/bin" HOME="$SG30/home" "$SG30_BASH" -c '
set -uo pipefail
. "$1" || exit 9
E2E="$2"; RUN_DIR="$3"
RESPONDER_PID=""; FOLLOWUP_PID=""; PEERLOOP_PID=""; COLLECTOR_PID=""
sg_carrier_write() { :; }; sg_carrier_watchdog_stop() { :; }
eval "$4" || exit 8
eval "$5" || exit 7
h="$HOME/.officraft-$OC_SG_NAMESPACE"
mkdir -p "$h/agents/m1" && printf "SECRET=x\n" > "$h/agents/m1/.oc-env" || exit 6
b=no; [ -d "$h" ] && b=yes
cleanup >/dev/null 2>"$RUN_DIR/cleanup.err"
a=no; [ -e "$h" ] && a=yes
printf "%s|%s|%s\n" "$OC_SG_NAMESPACE" "$b" "$a"' _ "$SG_DIR/lib/ochome.sh" "$SG30/e2e" "$SG30/run" "$_sg30_mint" "$_sg30_cleanup")"
  IFS='|' read -r _sg30_ns _sg30_b _sg30_af <<<"$_sg30_a"
  [[ "$_sg30_ns" =~ ^sg-[0-9a-f]{8}$ ]] \
    && ok "seven_gate: run.sh mints a per-run namespace sg-<8hex> ($_sg30_ns), so OC_HOME lands under \$HOME/.officraft-sg-" \
    || bad "seven_gate: run.sh's namespace came out as '$_sg30_ns' (raw: $_sg30_a) — not sg-<8hex>"
  check "seven_gate: the run's OC_HOME existed before teardown (otherwise 'gone' below proves nothing)" "yes" "$_sg30_b"
  check "seven_gate: after run.sh's cleanup, the run's OC_HOME no longer exists" "no" "$_sg30_af"
  check "seven_gate: …and the fleet's own ~/.officraft is untouched" "yes" "$([[ -e "$SG30/home/.officraft/sentinel" ]] && echo yes || echo no)"
  check "seven_gate: …and another run's ~/.officraft-sg-other is untouched" "yes" "$([[ -e "$SG30/home/.officraft-sg-other/sentinel" ]] && echo yes || echo no)"
  check "seven_gate: …and the clean teardown printed no WARN" "0" "$(grep -c 'WARN' "$SG30/run/cleanup.err" 2>/dev/null)"
  # A reused namespace whose home was there before the run: teardown keeps it.
  mkdir -p "$SG30/home/.officraft-sg-kept/agents/m1"
  _sg30_k="$(env -i PATH="$SG30/bin:/usr/bin:/bin" HOME="$SG30/home" OC_SG_NAMESPACE=sg-kept "$SG30_BASH" -c '
set -uo pipefail
. "$1" || exit 9
E2E="$2"; RUN_DIR="$3"
RESPONDER_PID=""; FOLLOWUP_PID=""; PEERLOOP_PID=""; COLLECTOR_PID=""
sg_carrier_write() { :; }; sg_carrier_watchdog_stop() { :; }
eval "$4" || exit 8
eval "$5" || exit 7
cleanup >/dev/null 2>&1
[ -d "$HOME/.officraft-sg-kept/agents/m1" ] && echo kept || echo removed' _ "$SG_DIR/lib/ochome.sh" "$SG30/e2e" "$SG30/run" "$_sg30_mint" "$_sg30_cleanup")"
  check "seven_gate: a home that existed before the run (reused OC_SG_NAMESPACE) is left in place by run.sh's cleanup" "kept" "$_sg30_k"
fi

# 30b) EACH GUARD, on the shipped lib.
_sg30_mk sg-clean
check "seven_gate: ochome: nothing loaded, nothing open → removed" "0|no" "$(_sg30 "$SG30/ochome.sh" sg-clean "")"
check "seven_gate: ochome: an OC_HOME that was never created is not an error" "0|no" "$(_sg30 "$SG30/ochome.sh" sg-never "")"
_sg30_mk sg-lbl
check "seven_gate: ochome: the warden's launchd label still loaded → left in place" "1|yes" \
  "$(_sg30 "$SG30/ochome.sh" sg-lbl "" SG30_LOADED=com.officraft.ocwarden.sg-lbl)"
check "seven_gate: ochome: …and the WARN names the label" "1" "$(grep -c 'com.officraft.ocwarden.sg-lbl' "$SG30/err")"
_sg30_mk sg-unit
check "seven_gate: ochome: on Linux the warden's systemd unit still active → left in place" "1|yes" \
  "$(_sg30 "$SG30/ochome.sh" sg-unit "" SG30_OS=Linux SG30_LOADED=com.officraft.ocwarden.sg-unit)"
check "seven_gate: ochome: …and the WARN names the unit" "1" "$(grep -c 'com.officraft.ocwarden.sg-unit.service' "$SG30/err")"
check "seven_gate: ochome: on Linux without an answer from systemctl → left in place" "1|yes" \
  "$(_sg30 "$SG30/ochome.sh" sg-unit "" SG30_OS=Linux SG30_NO_USER_MANAGER=1)"
check "seven_gate: ochome: on Linux with the unit stopped and nothing open → removed" "0|no" \
  "$(_sg30 "$SG30/ochome.sh" sg-unit "" SG30_OS=Linux)"
_sg30_mk sg-pid; printf '%s\n' "$$" > "$SG30/ledger"
check "seven_gate: ochome: a ledger pid still alive → left in place" "1|yes" "$(_sg30 "$SG30/ochome.sh" sg-pid "$SG30/ledger")"
_sg30_mk sg-busy
check "seven_gate: ochome: lsof names a file under it → left in place" "1|yes" \
  "$(_sg30 "$SG30/ochome.sh" sg-busy "" SG30_LSOF_PATH="$(_sg30_real sg-busy)/agents/m1")"
_sg30_mk sg-near
check "seven_gate: ochome: lsof naming a SIBLING with the same prefix does not block (the match is per path, not per prefix)" "0|no" \
  "$(_sg30 "$SG30/ochome.sh" sg-near "" SG30_LSOF_PATH="$(_sg30_real sg-near)x/agents")"
_sg30_mk sg-nolsof
check "seven_gate: ochome: lsof gives no answer → left in place (cannot confirm is not 'clean')" "1|yes" \
  "$(_sg30 "$SG30/ochome.sh" sg-nolsof "" SG30_LSOF_FAIL=1)"
_sg30_mk x-out
check "seven_gate: ochome: a path outside \$HOME/.officraft-sg- is refused" "1|yes" "$(_sg30 "$SG30/ochome.sh" x-out "")"
check "seven_gate: ochome: …and the WARN says it is not under the prefix" "1" "$(grep -c 'is not under' "$SG30/err")"
mkdir -p "$SG30/victim"; : > "$SG30/victim/sentinel"; ln -s "$SG30/victim" "$SG30/home/.officraft-sg-link"
check "seven_gate: ochome: an OC_HOME that is a symlink is refused" "1|yes" "$(_sg30 "$SG30/ochome.sh" sg-link "")"
check "seven_gate: ochome: …and what it points at survives" "yes" "$([[ -e "$SG30/victim/sentinel" ]] && echo yes || echo no)"
mkdir -p "$SG30/home/.officraft-sg-a" "$SG30/home/.officraft-sg-b"
check "seven_gate: ochome: a path with a '..' component is refused" "1" "$(_sg30_resolve "$SG30/home/.officraft-sg-a/../.officraft-sg-b")"
check "seven_gate: ochome: a directory outside \$HOME is refused" "1" "$(_sg30_resolve "$SG30/victim")"
check "seven_gate: ochome: an empty namespace is refused (it would name the fleet's root)" "1|no" "$(_sg30 "$SG30/ochome.sh" "" "")"
check "seven_gate: ochome: an empty HOME is refused" "1" "$(_sg30_resolve "/.officraft-sg-a" "")"

# 30c) MUTANTS — each guard removed alone must let the matching world delete.
_sg30_mut() { # _sg30_mut NAME SED-EXPR -> path of the mutant, empty if it did not apply
  sed "$2" "$SG30/ochome.sh" > "$SG30/ochome-$1.sh"
  cmp -s "$SG30/ochome.sh" "$SG30/ochome-$1.sh" || echo "$SG30/ochome-$1.sh"
}
_sg30_m="$(_sg30_mut nolabel 's|if launchctl print "gui/$(id -u)/$label" >/dev/null 2>&1; then|if false; then|')"
if [[ -z "$_sg30_m" ]]; then bad "seven_gate: MUT-nolabel did not apply to lib/ochome.sh — the launchctl check moved (fix the sed)"
else
  _sg30_mk sg-lbl
  check "seven_gate: MUT-nolabel (launchd label not checked) deletes under a loaded warden label, so the label cell catches it" "0|no" \
    "$(_sg30 "$_sg30_m" sg-lbl "" SG30_LOADED=com.officraft.ocwarden.sg-lbl)"
fi
_sg30_m="$(_sg30_mut nounit 's/^      inactive|failed) ;;$/      *) ;;/')"
if [[ -z "$_sg30_m" ]]; then bad "seven_gate: MUT-nounit did not apply to lib/ochome.sh — the systemctl check moved (fix the sed)"
else
  _sg30_mk sg-unit
  check "seven_gate: MUT-nounit (systemd unit state ignored) deletes under an active unit, so the unit cell catches it" "0|no" \
    "$(_sg30 "$_sg30_m" sg-unit "" SG30_OS=Linux SG30_LOADED=com.officraft.ocwarden.sg-unit)"
fi
_sg30_m="$(_sg30_mut nolsof 's|if \[ "${n:-0}" -gt 0 \]; then|if false; then|')"
if [[ -z "$_sg30_m" ]]; then bad "seven_gate: MUT-nolsof did not apply to lib/ochome.sh — the open-file check moved (fix the sed)"
else
  _sg30_mk sg-busy
  check "seven_gate: MUT-nolsof (open files ignored) deletes under a process still using it, so the lsof cell catches it" "0|no" \
    "$(_sg30 "$_sg30_m" sg-busy "" SG30_LSOF_PATH="$(_sg30_real sg-busy)/agents/m1")"
fi
_sg30_m="$(_sg30_mut noprefix 's|^  rest="${real#"$real_home/$SG_OCHOME_PREFIX_NAME"}"$|  rest=x|')"
if [[ -z "$_sg30_m" ]]; then bad "seven_gate: MUT-noprefix did not apply to lib/ochome.sh — the prefix strip moved (fix the sed)"
else
  _sg30_mk x-out
  check "seven_gate: MUT-noprefix (prefix not checked) deletes a directory outside \$HOME/.officraft-sg-, so the prefix cell catches it" "0|no" \
    "$(_sg30 "$_sg30_m" x-out "")"
fi

# ── 31) seven_gate: the live member is not handed the owner's connectors ────
#
# lib/connectors.sh is what keeps a live member off the owner's Gmail / Google
# Drive / Slack and personal Claude Code settings: a claude wrapper that adds
# --strict-mcp-config, --disallowedTools Artifact and an empty
# --setting-sources to the member launch, and a per-run CODEX_HOME
# whose config.toml turns Codex's apps off.
# Hermetic: a fake claude echoes its argv, a fake codex answers the app-server
# list calls, a fake $HOME holds the "owner's" auth.json. The real member view
# was measured by hand; before every run live.sh re-proves the codex half and
# runs the claude wrapper against a stub (31a).
SG31="$SHIMDIR/sg-connectors"; mkdir -p "$SG31/run" "$SG31/home/.codex" "$SG31/real bin"
SG31_BASH="$SG_STOCK_BASH"; [[ -x "$SG31_BASH" ]] || SG31_BASH=bash
printf '#!/bin/sh\nfor a in "$@"; do printf "%%s\\n" "$a"; done\n' > "$SG31/real bin/claude"
chmod +x "$SG31/real bin/claude"
printf '{"tokens":"owner-v1"}\n' > "$SG31/home/.codex/auth.json"
# Two "owner" skills Codex would read from $HOME/.agents/skills whatever
# CODEX_HOME is; beta through a symlink, as skill installers lay them out.
mkdir -p "$SG31/home/.agents/skills/alpha" "$SG31/skillsrc/beta"
printf -- '---\nname: alpha\n---\n' > "$SG31/home/.agents/skills/alpha/SKILL.md"
printf -- '---\nname: beta\n---\n' > "$SG31/skillsrc/beta/SKILL.md"
ln -s "$SG31/skillsrc/beta" "$SG31/home/.agents/skills/beta"
_sg31_setup() { # _sg31_setup RUN CLAUDE CODEX -> "<rc>|<claude wrapper>|<codex home>"
  env -i PATH=/usr/bin:/bin HOME="$SG31/home" OC_SG_CODEX_CONFIG="${OC_SG_CODEX_CONFIG:-}" "$SG31_BASH" -c '. "$1" || exit 9
sg_connectors_setup "$2" "$3" "$4"; printf "%s|%s|%s\n" "$?" "$SG_AGENT_CLAUDE_BIN" "$SG_AGENT_CODEX_HOME"' \
    _ "$SG_DIR/lib/connectors.sh" "$1" "$2" "$3"
}
IFS='|' read -r _rc31 _cl31 _ch31 <<<"$(_sg31_setup "$SG31/run" "$SG31/real bin/claude" /usr/bin/true)"
check "seven_gate: connectors: setup succeeds under the stock bash" "0" "$_rc31"
check "seven_gate: connectors: the member launch (it carries --mcp-config) gets --disallowedTools Artifact, an empty --setting-sources and --strict-mcp-config, argv otherwise intact" \
  "--mcp-config|/w/officraft-mcp.json|--model|m|--disallowedTools|Artifact|--setting-sources||--strict-mcp-config" \
  "$("$_cl31" --mcp-config /w/officraft-mcp.json --model m 2>/dev/null | paste -sd'|' -)"
check "seven_gate: connectors: other claude calls (--version, auth) pass through untouched" "--version" \
  "$("$_cl31" --version 2>/dev/null | paste -sd'|' -)"
check "seven_gate: connectors: the codex home's config.toml turns features.apps off" "False" \
  "$(python3 -c 'import sys,tomllib;print(tomllib.load(open(sys.argv[1],"rb")).get("features",{}).get("apps"))' "$_ch31/config.toml" 2>&1)"
check "seven_gate: connectors: …and plugins, remote plugins, the bundled skills and each of \$HOME/.agents/skills (symlinked ones too)" \
  "False|False|False|$SG31/home/.agents/skills/alpha/SKILL.md=False,$SG31/home/.agents/skills/beta/SKILL.md=False" \
  "$(python3 -c '
import sys, tomllib
c = tomllib.load(open(sys.argv[1], "rb"))
f, k = c.get("features", {}), c.get("skills", {})
print("%s|%s|%s|%s" % (f.get("plugins"), f.get("remote_plugin"), k.get("bundled", {}).get("enabled"),
      ",".join("%s=%s" % (e.get("path"), e.get("enabled")) for e in k.get("config", []))))' "$_ch31/config.toml" 2>&1)"
printf 'model_context_window = 1000\n\n[features.multi_agent_v2]\nmulti_agent_mode_hint_text = ""\n' > "$SG31/given.toml"
IFS='|' read -r _ _ _ch31g <<<"$(OC_SG_CODEX_CONFIG="$SG31/given.toml" _sg31_setup "$SG31/run-given" "" /usr/bin/true)"
check "seven_gate: connectors: OC_SG_CODEX_CONFIG reaches the codex home next to the harness's own settings" "1000||False" \
  "$(python3 -c '
import sys, tomllib
c = tomllib.load(open(sys.argv[1], "rb"))
print("%s|%s|%s" % (c.get("model_context_window"), c["features"]["multi_agent_v2"]["multi_agent_mode_hint_text"], c["features"]["apps"]))' "$_ch31g/config.toml" 2>&1)"
check "seven_gate: connectors: the codex home's auth.json is a symlink to the owner's (no credential copy in the run dir)" \
  "$SG31/home/.codex/auth.json" "$( [[ -L "$_ch31/auth.json" ]] && readlink "$_ch31/auth.json")"
check "seven_gate: connectors: the codex home is private (0700)" "drwx------" "$(ls -ld "$_ch31" | cut -c1-10)"
IFS='|' read -r _ _cl31n _ch31n <<<"$(_sg31_setup "$SG31/run-none" "" "")"
check "seven_gate: connectors: no runtime binary → no wrapper and no codex home" "|" "$_cl31n|$_ch31n"

# 31a) live.sh's pre-spend check of the claude wrapper (sg_connectors_claude_check):
# green on the wrapper setup writes, red on a wrapper that drops any flag,
# and it never runs the claude the wrapper points at.
_sg31_cc() { # _sg31_cc WRAPPER -> "<rc>|<line>"
  local out rc
  out="$(env -i PATH=/usr/bin:/bin HOME="$SG31/home" "$SG31_BASH" -c '. "$1" || exit 9
sg_connectors_claude_check "$2"' _ "$SG_DIR/lib/connectors.sh" "$1" 2>&1)"; rc=$?
  printf '%s|%s\n' "$rc" "$out"
}
printf '#!/bin/sh\n: > "%s"\n' "$SG31/tripwire" > "$SG31/real bin/claude-trip"; chmod +x "$SG31/real bin/claude-trip"
IFS='|' read -r _ _cl31t _ <<<"$(_sg31_setup "$SG31/run-trip" "$SG31/real bin/claude-trip" "")"
check "seven_gate: connectors: claude check — the wrapper setup writes passes, and the real claude is never run" \
  "0|ok|no-tripwire" "$(_sg31_cc "$_cl31t")|$([[ -e "$SG31/tripwire" ]] && echo TRIPPED || echo no-tripwire)"
_sg31_ccmut() { # _sg31_ccmut NAME SED -> "<rc>|<line>" for a copy of the wrapper with SED applied
  sed "$2" "$_cl31" > "$SG31/ccmut-$1"; chmod +x "$SG31/ccmut-$1"
  if cmp -s "$_cl31" "$SG31/ccmut-$1"; then echo "unchanged"; return; fi
  _sg31_cc "$SG31/ccmut-$1"
}
check "seven_gate: connectors: claude check — MUT no --disallowedTools Artifact → rc 1, says so" \
  "1|no --disallowedTools Artifact" "$(_sg31_ccmut noartifact 's/ --disallowedTools Artifact//')"
check "seven_gate: connectors: claude check — MUT no --strict-mcp-config → rc 1, says so" \
  "1|no --strict-mcp-config" "$(_sg31_ccmut nostrict 's/ --strict-mcp-config//')"
check "seven_gate: connectors: claude check — MUT no --setting-sources → rc 1, says so" \
  "1|no empty --setting-sources" "$(_sg31_ccmut nosources "s/ --setting-sources ''//")"
check "seven_gate: connectors: claude check — MUT --setting-sources project,local → rc 1, says so" \
  "1|no empty --setting-sources" "$(_sg31_ccmut projectsources "s/--setting-sources ''/--setting-sources project,local/")"
check "seven_gate: connectors: claude check — --setting-sources= (empty, = form) → ok" \
  "0|ok" "$(_sg31_ccmut eqsources "s/--setting-sources ''/--setting-sources=/")"
check "seven_gate: connectors: claude check — MUT a second --setting-sources=user after the empty one → rc 1, says so" \
  "1|no empty --setting-sources" "$(_sg31_ccmut twosources "s/--setting-sources ''/--setting-sources '' --setting-sources=user/")"
check "seven_gate: connectors: claude check — MUT the member launch not rewritten at all → rc 1, names all" \
  "1|no --strict-mcp-config; no --disallowedTools Artifact; no empty --setting-sources" "$(_sg31_ccmut plain "s/ --disallowedTools Artifact --setting-sources '' --strict-mcp-config//")"
check "seven_gate: connectors: claude check — MUT a wrapper that drops the caller's argv → rc 1, names it" \
  "1|the member argv is not forwarded intact; no --strict-mcp-config; no --disallowedTools Artifact; no empty --setting-sources" "$(_sg31_ccmut dropargv '/--mcp-config/s/ "\$@"//')"
check "seven_gate: connectors: claude check — a wrapper that is not there → rc 1" \
  "1" "$(_sg31_cc "$SG31/no-such-wrapper" | cut -d'|' -f1)"
# live.sh must run it, die on red, and do so before its first server call.
_sg31_live_cc="$(grep -n 'sg_connectors_claude_check "\$SG_AGENT_CLAUDE_BIN"' "$SG_DIR/actors/live.sh" | head -1 | cut -d: -f1)"
_sg31_live_http="$(grep -n 'sg_http ' "$SG_DIR/actors/live.sh" | grep -v '^[0-9]*:[[:space:]]*#' | head -1 | cut -d: -f1)"
if [[ -n "$_sg31_live_cc" && -n "$_sg31_live_http" && "$_sg31_live_cc" -lt "$_sg31_live_http" ]] \
   && sed -n "$((_sg31_live_cc + 1))p" "$SG_DIR/actors/live.sh" | grep -cE '^[[:space:]]*\|\| die ' >/dev/null; then
  ok "seven_gate: connectors: actors/live.sh runs the claude check and dies on red, before its first server call"
else
  bad "seven_gate: connectors: actors/live.sh no longer runs sg_connectors_claude_check with || die before its first sg_http (check line '${_sg31_live_cc:-none}', first sg_http line '${_sg31_live_http:-none}') — a wrapper that lets Artifact through would reach a paid run"
fi

# 31b) The warden is started with both levers (a fake warden records its env).
cp "$SG_DIR/lib/scrub.sh" "$SG31/scrub.sh"; cp "$SG_DIR/lib/warden.sh" "$SG31/warden.sh"
printf '#!/bin/bash\nenv > "$(dirname "$0")/env.out"\n' > "$SG31/fakewarden"; chmod +x "$SG31/fakewarden"
env -i PATH=/usr/bin:/bin HOME="$SG31/home" "$SG31_BASH" -c '. "$1" && . "$2" || exit 9
sg_warden_start "$3" tok http://127.0.0.1:1 sg-test "$4" /usr/bin/true "$3/fakewarden" "$3/log" "$5"; wait' \
  _ "$SG31/scrub.sh" "$SG31/warden.sh" "$SG31" "$_cl31" "$_ch31"
check "seven_gate: connectors: the warden gets CODEX_HOME = the run's codex home" "$_ch31" \
  "$(sed -n 's/^CODEX_HOME=//p' "$SG31/env.out" 2>/dev/null)"
check "seven_gate: connectors: the warden gets ENABLE_CLAUDEAI_MCP_SERVERS=false" "false" \
  "$(sed -n 's/^ENABLE_CLAUDEAI_MCP_SERVERS=//p' "$SG31/env.out" 2>/dev/null)"
check "seven_gate: connectors: the warden's OC_CLAUDE_BIN is the wrapper" "$_cl31" \
  "$(sed -n 's/^OC_CLAUDE_BIN=//p' "$SG31/env.out" 2>/dev/null)"
# Continuation lines joined first: the call spans several lines.
sed -e :a -e '/\\$/N; s/\\\n//; ta' "$SG_DIR/actors/live.sh" \
    | grep -qE '^[[:space:]]*sg_warden_start .*"\$SG_AGENT_CLAUDE_BIN" .*"\$SG_AGENT_CODEX_HOME"' \
  && ok "seven_gate: connectors: actors/live.sh hands the warden the wrapper and the codex home" \
  || bad "seven_gate: connectors: actors/live.sh no longer passes \$SG_AGENT_CLAUDE_BIN / \$SG_AGENT_CODEX_HOME to sg_warden_start — the member would get the owner's connectors"

# 31c) codexapps.py judges the member's thread view. The fake codex lists
# codex_apps unless its CODEX_HOME config says apps = false, and, like the real
# one, lets a thread's `features` table override the command line, so a
# `--disable apps` wrapper must stay red. Its skills/list, like the real one's
# (measured on codex-cli 0.171 without a login): a bundled skill unless
# skills.bundled.enabled = false, every $HOME/.agents/skills SKILL.md unless a
# skills.config entry disables that path, and a plugin's skill unless
# features.plugins = false (the plugin half needs a login to measure for real;
# live.sh's preflight is what proves it on the owner's account).
cat > "$SG31/fakecodex" <<'PY'
#!/usr/bin/env python3
import json, os, sys, tomllib
home = os.environ.get("CODEX_HOME", "")
path = os.path.join(home, "config.toml")
off_cfg = bool(home) and os.path.exists(path) and "apps = false" in open(path).read()
cfg = tomllib.load(open(path, "rb")) if home and os.path.exists(path) else {}
sk = cfg.get("skills", {})
off_paths = {e.get("path") for e in sk.get("config", []) if e.get("enabled") is False}


def skills():
    out = []
    if sk.get("bundled", {}).get("enabled") is not False:
        out.append(("imagegen", True))
    root = os.path.join(os.environ["HOME"], ".agents", "skills")
    for d in sorted(os.listdir(root)) if os.path.isdir(root) else []:
        p = os.path.join(root, d, "SKILL.md")
        if os.path.exists(p):
            out.append((d, p not in off_paths))
    if cfg.get("features", {}).get("plugins") is not False:
        out.append(("google-drive:google-docs", True))
    return [{"name": n, "enabled": e} for n, e in out]


off_cli = "--disable" in sys.argv
thread_features = False
off = off_cfg
for line in sys.stdin:
    m = json.loads(line)
    if "id" not in m:
        continue
    meth, res = m["method"], {}
    if meth == "thread/start":
        thread_features = "features" in (m["params"].get("config") or {})
        res = {"thread": {"id": "t1"}}
    elif meth == "mcpServerStatus/list":
        off = off_cfg or (off_cli and not thread_features)
        names = ["officraft"] + ([] if off else ["codex_apps"])
        if os.environ.get("FAKE_NO_THREAD_SERVER"):
            names.remove("officraft")
        res = {"data": [{"name": n} for n in names]}
    elif meth == "app/list":
        res = {"data": [] if (off_cfg or off_cli) else [{"name": "Google Drive", "isAccessible": True}]}
    elif meth == "skills/list":
        res = {"data": [{"cwd": m["params"]["cwds"][0], "skills": skills()}]}
    print(json.dumps({"id": m["id"], "result": res}), flush=True)
PY
chmod +x "$SG31/fakecodex"
printf '#!/bin/sh\nexec "%s" --disable apps "$@"\n' "$SG31/fakecodex" > "$SG31/fakecodex-cli"; chmod +x "$SG31/fakecodex-cli"
_sg31_apps() { # _sg31_apps BIN [VAR=val…] -> "<rc>|<line>"
  local bin="$1" out rc; shift
  out="$(env "$@" python3 "$SG_DIR/lib/codexapps.py" "$bin" "$SG31" 2>&1)"; rc=$?
  printf '%s|%s\n' "$rc" "$out"
}
SG31_SKILLS="alpha,beta,google-drive:google-docs,imagegen"
check "seven_gate: connectors: control — the owner's config lists codex_apps, an app and every skill → rc 1" \
  "1|servers=codex_apps,officraft apps=1 skills=4 ($SG31_SKILLS)" \
  "$(_sg31_apps "$SG31/fakecodex" HOME="$SG31/home" CODEX_HOME="$SG31/home/.codex")"
check "seven_gate: connectors: the run's codex home → only officraft, no app, no skill → rc 0" \
  "0|servers=officraft apps=0 skills=0" "$(_sg31_apps "$SG31/fakecodex" HOME="$SG31/home" CODEX_HOME="$_ch31")"
check "seven_gate: connectors: a --disable apps wrapper is RED (the thread's features table brings codex_apps back)" \
  "1|servers=codex_apps,officraft apps=0 skills=4 ($SG31_SKILLS)" \
  "$(_sg31_apps "$SG31/fakecodex-cli" HOME="$SG31/home" CODEX_HOME="$SG31/home/.codex")"
check "seven_gate: connectors: a listing without the thread's officraft server proves nothing → rc 2" \
  "2" "$(_sg31_apps "$SG31/fakecodex" HOME="$SG31/home" CODEX_HOME="$_ch31" FAKE_NO_THREAD_SERVER=1 | cut -d'|' -f1)"
# Mutants of the run's config.toml, each in a disposable home: the skills check
# must be able to go red for each lever on its own.
_sg31_mut() { # _sg31_mut NAME SED -> "<rc>|<line>" for a copy of the run's home with SED applied
  mkdir -p "$SG31/mut-$1"
  sed "$2" "$_ch31/config.toml" > "$SG31/mut-$1/config.toml"
  if cmp -s "$_ch31/config.toml" "$SG31/mut-$1/config.toml"; then echo "unchanged"; return; fi
  _sg31_apps "$SG31/fakecodex" HOME="$SG31/home" CODEX_HOME="$SG31/mut-$1"
}
check "seven_gate: connectors: MUT apps-only (the config before skills were turned off) → the skills make it RED" \
  "1|servers=officraft apps=0 skills=4 ($SG31_SKILLS)" "$(_sg31_mut apps-only '1,2!d')"
check "seven_gate: connectors: MUT plugins on → the plugin's google-docs skill makes it RED" \
  "1|servers=officraft apps=0 skills=1 (google-drive:google-docs)" "$(_sg31_mut plugins 's/^plugins = false$/plugins = true/')"
check "seven_gate: connectors: MUT bundled on → the bundled skill makes it RED" \
  "1|servers=officraft apps=0 skills=1 (imagegen)" "$(_sg31_mut bundled '/^\[skills.bundled\]$/,/^enabled/s/^enabled = false$/enabled = true/')"
check "seven_gate: connectors: MUT one \$HOME/.agents skill not listed → that skill makes it RED" \
  "1|servers=officraft apps=0 skills=1 (beta)" "$(_sg31_mut beta 's#/beta/SKILL.md"#/gone/SKILL.md"#')"

# 31d) Teardown: a refresh that replaced the symlink is moved back only when
# the owner's file is unchanged since setup; no credential stays in the run.
_sg31_td() { # _sg31_td RUN — stderr to $SG31/td.err
  env -i PATH=/usr/bin:/bin HOME="$SG31/home" "$SG31_BASH" -c '. "$1" || exit 9; sg_connectors_teardown "$2"' \
    _ "$SG_DIR/lib/connectors.sh" "$1" 2>"$SG31/td.err"
}
_sg31_tok() { sed 's/.*"\(owner-v[0-9]\)".*/\1/' "$SG31/home/.codex/auth.json"; }
_sg31_left() { [[ -e "$_ch31/auth.json" ]] && echo left || echo gone; }
_sg31_td "$SG31/run"
check "seven_gate: connectors: teardown with the symlink intact touches nothing" \
  "symlink|owner-v1" "$( [[ -L "$_ch31/auth.json" ]] && echo symlink)|$(_sg31_tok)"
rm -f "$_ch31/auth.json"; printf '{"tokens":"owner-v2"}\n' > "$_ch31/auth.json"
_sg31_td "$SG31/run"
check "seven_gate: connectors: a refreshed login is moved back when the owner's file is unchanged" \
  "gone|owner-v2" "$(_sg31_left)|$(_sg31_tok)"
printf '{"tokens":"owner-v3"}\n' > "$_ch31/auth.json"
_sg31_td "$SG31/run"
check "seven_gate: connectors: …but not over an owner's file that changed meanwhile; the run's copy is dropped and a WARN says so" \
  "gone|owner-v2|1" "$(_sg31_left)|$(_sg31_tok)|$(grep -c 'WARN' "$SG31/td.err")"

# ── 32) seven_gate: codexapps.py's thread is the warden's thread ────────────
#
# codexapps.py hand-copies the warden's thread/start config (codex_session.go)
# because the thread's `features` table replaces the command line's, so a
# listing taken under any other table is not the member's view (see 31c). Go
# and Python cannot share the literal, so this compares the key sets of
# `features` and `mcp_servers`, read statically out of both sources.
SG32="$SHIMDIR/sg-drift"; mkdir -p "$SG32"
SG32_GO="$HERE/../../cli/ocwarden/codex_session.go"
cat > "$SG32/shape.py" <<'PY'
import re, sys
src = open(sys.argv[1]).read()
out = []
for name in ("features", "mcp_servers"):
    hits = [m.end() for m in re.finditer(r'"%s"\s*:' % name, src)]
    if len(hits) != 1:
        print("%s: %d occurrence(s), want 1" % (name, len(hits))); sys.exit(2)
    i = src.index("{", hits[0]); depth, j = 0, i
    while True:
        depth += {"{": 1, "}": -1}.get(src[j], 0)
        if depth == 0: break
        j += 1
    body = src[i + 1:j]
    while re.search(r"\{[^{}]*\}", body):
        body = re.sub(r"\{[^{}]*\}", "", body)
    out.append("%s=%s" % (name, ",".join(sorted(re.findall(r'"(\w+)"\s*:', body)))))
print("|".join(out))
PY
_sg32() { python3 "$SG32/shape.py" "$1" 2>&1; }
if [[ ! -f "$SG32_GO" ]]; then
  bad "seven_gate: drift: $SG32_GO is gone — find where the warden's thread/start config moved and point this case at it"
else
  _go32="$(_sg32 "$SG32_GO")"; _py32="$(_sg32 "$SG_DIR/lib/codexapps.py")"
  # Pinned to a known key so an extractor that reads nothing on both sides
  # cannot pass as "equal".
  case "$_go32" in
    *features=*default_mode_request_user_input*"|mcp_servers="*officraft*) ok "seven_gate: drift: the warden's thread config is readable — $_go32" ;;
    *) bad "seven_gate: drift: could not read features / mcp_servers out of codex_session.go: $_go32" ;;
  esac
  check "seven_gate: drift: codexapps.py's thread/start sends the same features and mcp_servers keys as the warden's" \
    "$_go32" "$_py32"
  sed 's/{"default_mode_request_user_input": False}/{"default_mode_request_user_input": False, "apps": False}/' \
    "$SG_DIR/lib/codexapps.py" > "$SG32/codexapps-mut.py"
  if cmp -s "$SG_DIR/lib/codexapps.py" "$SG32/codexapps-mut.py"; then bad "seven_gate: drift: MUT-pykey did not apply — the features line in codexapps.py moved (fix the sed)"
  elif [[ "$(_sg32 "$SG32/codexapps-mut.py")" != "$_go32" ]]; then ok "seven_gate: drift: MUT-pykey (codexapps.py adds a feature key) — the shapes differ"
  else bad "seven_gate: drift: MUT-pykey left the shapes equal — the comparison cannot fail"; fi
  sed 's/map\[string\]any{"default_mode_request_user_input": false}/map[string]any{"default_mode_request_user_input": false, "apps": false}/' \
    "$SG32_GO" > "$SG32/codex_session-mut.go"
  if cmp -s "$SG32_GO" "$SG32/codex_session-mut.go"; then bad "seven_gate: drift: MUT-gokey did not apply — the features line in codex_session.go moved (fix the sed)"
  elif [[ "$(_sg32 "$SG32/codex_session-mut.go")" != "$_py32" ]]; then ok "seven_gate: drift: MUT-gokey (the warden adds a feature key) — the shapes differ"
  else bad "seven_gate: drift: MUT-gokey left the shapes equal — the comparison cannot fail"; fi
  # A second "features": in the Go file must not let the extractor pick one silently.
  { cat "$SG32_GO"; printf '\nvar _ = map[string]any{"features": map[string]any{}}\n'; } > "$SG32/codex_session-dup.go"
  check "seven_gate: drift: MUT-dup (a second \"features\": in codex_session.go) — the extractor refuses instead of guessing" \
    "features: 2 occurrence(s), want 1" "$(_sg32 "$SG32/codex_session-dup.go")"
fi

# ── 33) seven_gate: the friction wait ends at the answer, not the first message
#
# live.sh puts the friction questions to the agent and waits (sg_friction_wait,
# lib/friction.sh). An agent still working posts about its task first; ending
# the wait there tore the run down one step before the task was closed. The
# wait ends at a reply to a question or a message naming its Q-label, at a task
# closed after the questions went out, or at the deadline. Hermetic: sg_http is
# a stub that serves one canned chat per poll.
SG33="$SHIMDIR/sg-friction"; mkdir -p "$SG33"
_sg33() { # _sg33 NAME DEADLINE_S CHAT1 [CHAT2…] -> "<end>|<polls>|<answers' chat ids>"
  local name="$1" dl="$2" i=0 c; shift 2
  mkdir -p "$SG33/$name"; echo 0 > "$SG33/$name/n"
  for c in "$@"; do i=$((i+1)); printf '%s' "$c" > "$SG33/$name/chat.$i"; done
  [[ -f "$SG33/$name/tasks" ]] || printf '[]' > "$SG33/$name/tasks"
  OC_SG_FRICTION_POLL=0 bash -c '
. "$1" || exit 9
F="$2"
sg_http() {
  case "$2" in
    /api/chat*) n=$(( $(cat "$F/n") + 1 )); echo "$n" > "$F/n"
                if [ -f "$F/chat.$n" ]; then cat "$F/chat.$n"; else cat "$F/chat.$(ls "$F" | grep -c "^chat\.")"; fi ;;
    /api/tasks) cat "$F/tasks" ;;
    /api/tasks/*) cat "$F/task.${2##*/}" ;;
  esac
}
sg_friction_wait m-ag 1000 "c-q1 c-q2" "$3" $(( $(date +%s) + $4 ))
printf "%s|%s|%s\n" "$SG_FRICTION_END" "$(cat "$F/n")" "$(printf "%s\n" "$SG_FRICTION_ANSWERS" | sed -n "s/.*(chat \(c-[a-z0-9]*\)).*/\1/p" | paste -sd, -)"
' _ "$SG_DIR/lib/friction.sh" "$SG33/$name" "$SG_DIR/friction.md" "$dl" 2>&1
}
# JSON in single-quoted variables: macOS's /bin/bash 3.2 mangles \" inside a
# "$(…)" argument.
SG33_TASKMSG='{"id":"c-t","from":"m-ag","to":"owner","ts":1010,"body":"請購單草稿已附上，最後一步完成後就結案。"}'
SG33_REPLY='{"id":"c-a","from":"m-ag","to":"owner","ts":1020,"reply_to":"c-q2","body":"沒有猶豫的地方。"}'
SG33_LABEL='{"id":"c-a","from":"m-ag","to":"owner","ts":1020,"body":"Q1：建立任務時猶豫了優先度。"}'
SG33_NOTANS='[{"id":"c-old","from":"m-ag","to":"owner","ts":900,"body":"Q1 已完成"},{"id":"c-o","from":"owner","to":"m-ag","ts":1005,"body":"Q1. 哪一步你猶豫了"},{"id":"c-x","from":"m-peer","to":"m-ag","ts":1006,"reply_to":"c-q1","body":"Q1"}]'
SG33_Q12='[{"id":"c-t","from":"m-ag","to":"owner","ts":1010,"body":"Q12 預算已列入"}]'
check "seven_gate: friction wait: the task's own message first, the answer (a reply to the question) later — the wait goes on past the first and ends at the answer" \
  "answered|2|c-t,c-a" "$(_sg33 reply 60 "[$SG33_TASKMSG]" "[$SG33_TASKMSG,$SG33_REPLY]")"
check "seven_gate: friction wait: an answer that names the question's label (Q1：…) without a reply_to is an answer" \
  "answered|2|c-t,c-a" "$(_sg33 label 60 "[$SG33_TASKMSG]" "[$SG33_TASKMSG,$SG33_LABEL]")"
# Not answers: a label in a message from before the questions, or from someone
# else. With nothing else, the wait runs to its deadline.
check "seven_gate: friction wait: a Q-label before the questions or from someone else answers nothing — the wait runs to the deadline" \
  "timeout|" "$(_sg33 notans 2 "$SG33_NOTANS" | sed 's/|[0-9]*|/|/')"
check "seven_gate: friction wait: …and a message naming Q12 is no answer to Q1" \
  "timeout|c-t" "$(_sg33 q12 2 "$SG33_Q12" | sed 's/|[0-9]*|/|/')"
# A task closed after the questions ends the wait; one closed before them does not.
mkdir -p "$SG33/closed" "$SG33/closed-before" "$SG33/terminated"
for _sg33d in closed closed-before terminated; do printf '[{"id":"T-1","creator_id":"m-ag"}]' > "$SG33/$_sg33d/tasks"; done
printf '{"id":"T-1","status":"done","closed_ts":1030}' > "$SG33/closed/task.T-1"
printf '{"id":"T-1","status":"done","closed_ts":990}' > "$SG33/closed-before/task.T-1"
printf '{"id":"T-1","status":"terminated","closed_ts":1030}' > "$SG33/terminated/task.T-1"
check "seven_gate: friction wait: the task closed after the questions ends the wait" \
  "closed|1|c-t" "$(_sg33 closed 60 "[$SG33_TASKMSG]")"
check "seven_gate: friction wait: …and so does one terminated after them" \
  "closed|1|c-t" "$(_sg33 terminated 60 "[$SG33_TASKMSG]")"
check "seven_gate: friction wait: a task closed before the questions does not end it" \
  "timeout|c-t" "$(_sg33 closed-before 2 "[$SG33_TASKMSG]" | sed 's/|[0-9]*|/|/')"
# live.sh uses this wait, and no longer stops at whatever the agent says first.
sed -e :a -e '/\\$/N; s/\\\n//; ta' "$SG_DIR/actors/live.sh" | grep -qE '^[[:space:]]*sg_friction_wait "\$AGENT" "\$ASK_TS" "\$QIDS" ' \
  && ok "seven_gate: friction wait: actors/live.sh waits with sg_friction_wait, handing it the questions' chat ids" \
  || bad "seven_gate: friction wait: actors/live.sh no longer calls sg_friction_wait \"\$AGENT\" \"\$ASK_TS\" \"\$QIDS\" …"
grep -qE '\[\[ -n "\$ANSWERS" \]\] && break' "$SG_DIR/actors/live.sh" \
  && bad "seven_gate: friction wait: actors/live.sh still breaks on the agent's first message after the questions" \
  || ok "seven_gate: friction wait: actors/live.sh has no break on the agent's first message"

# ── 34) seven_gate: every eval scene still generates its harness ─────────────
# The harnesses in seven_gate/evals are cut out of run.sh, actors/live.sh,
# lib/http.sh and collect.py by matching their text, so an edit there can break
# every scene and show only on a paid run. The Python tests start no station and
# no member.
# unittest before Python 3.12 exits 0 when it finds no test, hence the count.
_sg34_out="$(python3 -B -m unittest discover -s "$SG_DIR/evals/tests" -v 2>&1)"; _sg34_rc=$?
_sg34_ran=0
while IFS= read -r _sg34_line; do
  case "$_sg34_line" in *" ... ok") ok "seven_gate: evals: ${_sg34_line%% *}"; _sg34_ran=$((_sg34_ran + 1)) ;; esac
done <<< "$_sg34_out"
[[ "$_sg34_rc" -eq 0 && "$_sg34_ran" -gt 0 ]] || bad "seven_gate: evals/tests failed or ran nothing: $_sg34_out"

echo "[tests_guard] PASS=$PASS FAIL=$FAIL"
[[ "$FAIL" -eq 0 ]] || exit 1

# ── PASS FLOOR ──────────────────────────────────────────────────────────────
# See SCOPE at the top: there is no discovery here, so a case block that stops
# existing takes its assertions with it and everything still reports green. This
# floor is what makes that loud ONCE ENOUGH OF IT IS GONE — see the measured
# cells below for where that threshold actually sits.
#
# A FLOOR, not the exact count, on purpose — the same reasoning that
# e2e_test/assert-specs-ran.sh writes out for the spec tally: an exact number
# reddens the first time someone legitimately adds a case, and a check that
# reddens on correct work is a check somebody deletes.
#
# 🔴 BUT A FLOOR THAT DRIFTS FAR ENOUGH BELOW THE COUNT IS NOT A FLOOR EITHER,
# and this one had. It sat at 100 while the suite grew to 291: 191 assertions —
# two thirds of the file — could evaporate and this still printed `all green`.
# "It never needs updating when cases are added" is exactly what made it useless,
# because what it measures is not how many assertions exist but how big a hole is
# tolerated, and that hole grew with every case anyone wrote. Measured history of
# the same 100: PASS=153 (2026-08-08, hole 53) → 237 (2026-08-10, hole 137) → 291
# (2026-08-11, hole 191).
#
# SO IT IS SET NEAR THE COUNT, WITH DELIBERATE SLACK OF THREE ASSERTIONS, AND IT
# IS EXPECTED TO BE EDITED: a change that adds assertions raises it in the same
# commit, which is the edit this block asks for. The slack is measured, not
# guessed — deleting the whole of case 26 (then 8 assertions) gave PASS=283,
# which was FATAL and named at 288 and GREEN at 280. Read the guarantee
# narrowly: a change that removes FOUR OR MORE assertions is loud; one that
# removes three or fewer is not, and nothing here knows which case blocks are
# that small.
# ⚠️ THIS IS A FLOOR, NOT AN EXPECTATION — being ABOVE it means nothing, going
# BELOW it means the suite collapsed. If a legitimate change genuinely removes
# assertions, MOVE THIS NUMBER IN THE SAME COMMIT and say why; that edit is the
# review this file wants, not an obstacle to route around. Do NOT "fix" a red
# floor by lowering it to whatever today's run printed without knowing what left.
#
# WHAT IT STILL DOES NOT CATCH, said plainly: it is VOLUME-SHAPED, not
# importance-shaped. It counts assertions and does not care WHICH ones went, so
# a three-assertion deletion is invisible no matter how load-bearing those three
# were — case 11 (the rc-propagation shape of run_all.sh) and 20e (teardown's
# only way out) are among the highest-value and the smallest blocks in this file,
# and whether either fits inside three assertions has NOT been measured. Nothing
# here watches at case-name or block granularity.
# Mutants (the first three measured when the suite stood at 153 assertions and
# the floor at 100; each restored from a scratchpad copy with the sha256
# re-checked):
#   * floor raised to an unreachable 9999            → PASS=153 FAIL=0, rc=1, named.
#   * the whole 19x/20x half of the file deleted     → PASS=66  FAIL=0, rc=1, named.
#   * ONE case block (19a, five assertions) deleted  → PASS=148 FAIL=0, rc=0 — GREEN.
#   * (2026-08-11, floor 288) case 26 deleted, 8     → PASS=283 FAIL=0, rc=1, named.
# The third one is what a floor of 100 permitted; at 288 a five-assertion block
# would no longer fit, and the fourth line is that same shape actually measured
# against the new floor.
#
# THE SUCCESS MARKER IS PRINTED FROM INSIDE THIS BLOCK, from the floor's passing
# branch and nowhere else — that is the only reason bin/ci.sh's `tail -n 1`
# check says anything about the floor. It used to sit on its own line after the
# `fi`, and then deleting this whole block while leaving that last line behind
# printed the marker with no floor evaluated at all: MEASURED, floor block
# deleted and the trailing echo kept → PASS=153 FAIL=0 rc=0, last line
# `[tests_guard] all green`, `bin/ci.sh` all green. Keep it in the branch.
PASS_FLOOR=1571
if [[ "$PASS" -lt "$PASS_FLOOR" ]]; then
  echo "[tests_guard] FATAL: only $PASS assertion(s) ran, floor is $PASS_FLOOR." >&2
  echo "[tests_guard] FAIL=0 with a collapsed PASS count means cases went missing, not that they passed." >&2
  exit 1
else
  echo "[tests_guard] all green"
fi

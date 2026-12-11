#!/usr/bin/env bash
# e2e_test/seven_gate/lib/warden.sh — how actors/live.sh starts the warden.
# Needs lib/scrub.sh sourced first.

# sg_warden_start RUN_DIR MACHINE_TOKEN BASE NAMESPACE CLAUDE_BIN CODEX_BIN OCWARDEN LOG [CODEX_HOME]
#   Starts `OCWARDEN run` in the background and sets SG_WARDEN_PID to the
#   warden's OWN pid. CODEX_HOME and ENABLE_CLAUDEAI_MCP_SERVERS=false keep the
#   member off the owner's connectors (lib/connectors.sh). Call it in the
#   current shell, never inside $( ): the warden must stay a child of the caller
#   that later kills it.
#
# 🔴 THE MACHINE'S IDENTITY GOES IN A TOKEN FILE, NEVER IN OC_TOKEN / OC_ID, as
# an installed warden gets it (launchd/systemd carry OC_WARDEN_TOKFILE only).
#   * OC_ID: a claude member's launch line re-exports OC_TOKEN but not OC_ID, so
#     an OC_ID here reaches the member's `ocagent listen` as the machine's id and
#     the member receives no chat and no reply-card answer after its boot backlog.
#   * OC_TOKEN: the warden reads the token file only while OC_TOKEN is empty, so
#     a launcher that is itself a member would start the warden as THAT member.
# 🔴 AND THE PID MUST BE THE WARDEN'S. A function backgrounded with `&` runs in
# a forked subshell; without the exec in sg_scrub_exec, $! names that subshell,
# the cleanup kills it, and the warden lives on as an orphan.
sg_warden_start() {
  local run_dir="${1:?}" token="${2:?}" base="${3:?}" ns="${4:?}"
  local claude_bin="${5:-}" codex_bin="${6:-}" ocwarden="${7:?}" log="${8:?}" codex_home="${9:-}"
  local -a extra=()
  local tokfile="$run_dir/warden.tok"
  SG_WARDEN_PID=""
  ( umask 077; printf '%s\n' "$token" > "$tokfile" ) || return 1
  [ -n "$codex_home" ] && extra=(CODEX_HOME="$codex_home")
  sg_scrub_exec env -u OC_TOKEN -u OC_ID \
      OC_BASE="$base" OC_WARDEN_TOKFILE="$tokfile" \
      OC_CLAUDE_BIN="$claude_bin" OC_CODEX_BIN="$codex_bin" \
      OC_NAMESPACE="$ns" ENABLE_CLAUDEAI_MCP_SERVERS=false ${extra[@]+"${extra[@]}"} \
      "$ocwarden" run >>"$log" 2>&1 &
  SG_WARDEN_PID=$!
}

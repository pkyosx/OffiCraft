#!/usr/bin/env bash
# e2e_test/seven_gate/lib/connectors.sh — keep the live member off the owner's
# external connectors and personal Claude Code settings.
#
# A member the warden spawns reads the owner's own runtime config, so it is
# handed every connector that account has: claude.ai connectors (Gmail, Google
# Drive, Slack, …), user and plugin MCP servers, and Codex's built-in apps
# (MCP server `codex_apps`, e.g. google_drive_create_file). A run once created
# real Google Docs that way. The production warden keeps them on purpose
# (spawn.go: "No --strict-mcp-config"), so the switch-off lives in what this
# harness hands the warden:
#   * claude: OC_CLAUDE_BIN is a wrapper that adds --strict-mcp-config to the
#     member launch (the one call carrying --mcp-config), so only the warden's
#     officraft server loads; ENABLE_CLAUDEAI_MCP_SERVERS=false is a second lock
#     on the claude.ai connectors. It is not CLAUDE_*-named, so the warden's
#     launch-line purge keeps it.
#     The same launch also gets --disallowedTools Artifact. Artifact is a
#     built-in tool, not MCP, so neither lock above reaches it, and it
#     publishes to claude.ai, outside the isolated station (Codex has no such
#     tool). Only an interactive session lists Artifact; `claude -p` never
#     does, so -p cannot show whether it is off.
#     It also gets --setting-sources '' (no user, project or local settings):
#     the owner's CLAUDE.md, language, plugins and skills would steer the
#     member, and another user's member has none of this owner's. The warden's
#     own --settings still load.
#     🔴 NOT `--setting-sources project,local`: the member works below $HOME, so
#     ~/.claude/CLAUDE.md then comes back as a project file of a parent folder.
#     A probe run outside $HOME does not show that.
#     Other calls through the wrapper (--version, auth, the warden's probes)
#     start no session with tools, so they pass through untouched.
#     sg_connectors_claude_check runs the wrapper against a stub claude before
#     anything is spent.
#   * codex: CODEX_HOME is a per-run home whose config.toml says
#     features.apps=false, and turns off what reaches the model as skills:
#     plugins (features.plugins / remote_plugin — logged in, Codex syncs the
#     account's curated plugins into the home, and google-drive's google-docs
#     skill came with them), Codex's bundled skills (skills.bundled), and each
#     skill under $HOME/.agents/skills, which Codex reads whatever CODEX_HOME
#     is (one skills.config entry per SKILL.md found at setup).
#     🔴 NOT `codex --disable apps` / `-c features.apps=false`: the warden's
#     thread/start sends its own `features` table, which replaces the command
#     line's whole `features` table, and codex_apps is back in the member's
#     thread. config.toml's layer survives it. lib/codexapps.py lists the
#     member's view to prove it before anything is spent.
#     The home's auth.json is a symlink to the owner's, so the member is logged
#     in as the owner is. Nothing else of the owner's ~/.codex comes along
#     (config, skills, plugins, user MCP servers). lib/codexapps.py also asks
#     skills/list and refuses when any skill is still enabled, so a skill from
#     a root this file does not know about stops the run instead of reaching
#     the member.
#     OC_SG_CODEX_CONFIG names a TOML file whose settings go in front of these,
#     to measure a member under another Codex configuration.

# sg_connectors_setup RUN_DIR CLAUDE_BIN CODEX_BIN
#   Sets SG_AGENT_CLAUDE_BIN (the wrapper; empty without CLAUDE_BIN) and
#   SG_AGENT_CODEX_HOME (empty without CODEX_BIN). rc 1 on any failure.
sg_connectors_setup() {
  local run_dir="${1:?}" claude_bin="${2:-}" codex_bin="${3:-}" wrap home real_auth
  SG_AGENT_CLAUDE_BIN=""; SG_AGENT_CODEX_HOME=""
  if [ -n "$claude_bin" ]; then
    case "$claude_bin" in
      *"'"*) echo "[connectors] claude path '$claude_bin' has a single quote; cannot write the wrapper" >&2; return 1 ;;
    esac
    wrap="$run_dir/agent-bin/claude"
    mkdir -p "$run_dir/agent-bin" || return 1
    cat > "$wrap" <<EOF || return 1
#!/bin/sh
for a in "\$@"; do
  case "\$a" in --mcp-config|--mcp-config=*) exec '$claude_bin' "\$@" --disallowedTools Artifact --setting-sources '' --strict-mcp-config ;; esac
done
exec '$claude_bin' "\$@"
EOF
    chmod 755 "$wrap" || return 1
    # The warden silently falls back to the claude on PATH when OC_CLAUDE_BIN is
    # not executable, and that claude loads every connector.
    [ -x "$wrap" ] || return 1
    SG_AGENT_CLAUDE_BIN="$wrap"
  fi
  if [ -n "$codex_bin" ]; then
    home="$run_dir/codex-home"
    real_auth="${CODEX_HOME:-$HOME/.codex}/auth.json"
    ( umask 077; mkdir -p "$home" ) || return 1
    python3 - "$HOME/.agents/skills" "${OC_SG_CODEX_CONFIG:-}" > "$home/config.toml" <<'PY' || return 1
import json, os, sys
root, given = sys.argv[1:]
# First, because a top-level key after a table would belong to that table.
if given:
    print(open(given, encoding="utf-8").read())
print("[features]\napps = false\nplugins = false\nremote_plugin = false\n")
print("[skills.bundled]\nenabled = false")
found = []
for dirpath, dirs, files in os.walk(root, followlinks=True):
    if dirpath[len(root):].count(os.sep) >= 3:
        dirs[:] = []
    if "SKILL.md" in files:
        found.append(os.path.join(dirpath, "SKILL.md"))
for path in sorted(found):
    # A JSON string is a valid TOML basic string.
    print("\n[[skills.config]]\npath = %s\nenabled = false" % json.dumps(path))
PY
    ln -sf "$real_auth" "$home/auth.json" || return 1
    sg_connectors_auth_sum "$real_auth" > "$run_dir/codex-auth.sum" || return 1
    printf '%s\n' "$real_auth" > "$run_dir/codex-auth.path" || return 1
    SG_AGENT_CODEX_HOME="$home"
  fi
  return 0
}

# sg_connectors_claude_check WRAPPER
#   Runs a copy of WRAPPER whose claude is a stub that prints its argv, with a
#   member argv shaped like the warden's launch (cli/ocwarden/spawn.go
#   buildLaunchCommandWithEnv). Prints "ok" or what is missing; rc 1 unless
#   the stub gets that argv intact plus --strict-mcp-config, an empty
#   --setting-sources and a --disallowedTools list naming Artifact. The real
#   claude is never run.
sg_connectors_claude_check() {
  local wrap="${1:?}"
  python3 - "$wrap" <<'PY'
import os, re, subprocess, sys, tempfile
wrap = sys.argv[1]
try:
    text = open(wrap).read()
except OSError as e:
    print("cannot read %s: %s" % (wrap, e)); sys.exit(1)
targets = set(re.findall(r"exec '([^']*)'", text))
if len(targets) != 1:
    print("the wrapper does not exec exactly one claude (%s)" % (sorted(targets) or "none")); sys.exit(1)
real = targets.pop()
member = ["--dangerously-skip-permissions", "--disallowedTools", "AskUserQuestion",
          "--mcp-config", "/w/officraft-mcp.json", "--effort", "medium",
          "--append-system-prompt-file", "/w/system.md", "--model", "m",
          "--settings", '{"statusLine":{}}']
with tempfile.TemporaryDirectory() as d:
    stub, copy = os.path.join(d, "claude"), os.path.join(d, "wrapper")
    with open(stub, "w") as f:
        f.write('#!/bin/sh\nfor a in "$@"; do printf "%s\\n" "$a"; done\n')
    with open(copy, "w") as f:
        f.write(text.replace("'%s'" % real, "'%s'" % stub))
    os.chmod(stub, 0o755); os.chmod(copy, 0o755)
    try:
        got = subprocess.run([copy] + member, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, text=True, timeout=15).stdout.splitlines()
    except (OSError, subprocess.TimeoutExpired) as e:
        print("could not run the wrapper: %s" % e); sys.exit(1)
bad = []
if got[:len(member)] != member:
    bad.append("the member argv is not forwarded intact")
added = got[len(member):]
if "--strict-mcp-config" not in added:
    bad.append("no --strict-mcp-config")
denied = []
for i, a in enumerate(added):
    if a == "--disallowedTools":
        for b in added[i + 1:]:
            if b.startswith("-"):
                break
            denied.append(b)
if "Artifact" not in denied:
    bad.append("no --disallowedTools Artifact")
sources = [b for a, b in zip(added, added[1:]) if a == "--setting-sources"]
sources += [a.split("=", 1)[1] for a in added if a.startswith("--setting-sources=")]
if sources != [""]:
    bad.append("no empty --setting-sources")
print("; ".join(bad) or "ok")
sys.exit(1 if bad else 0)
PY
}

sg_connectors_auth_sum() { # FILE -> sha256 of it, or "absent"
  if [ -f "$1" ]; then shasum -a 256 < "$1" | cut -d' ' -f1; else echo absent; fi
}

# sg_connectors_shell_check SHELL CODEX_HOME
#   The warden sources a dump of the owner's interactive shell over its own
#   environment (interactiveenv.go), so an rc file that sets CODEX_HOME or
#   ENABLE_CLAUDEAI_MCP_SERVERS would undo this file. Asks that shell, the way
#   the warden does, under a 15 s cap. rc 1 when either value does not survive.
sg_connectors_shell_check() {
  local shell="${1:?}" home="${2:-}"
  python3 - "$shell" "$home" <<'PY'
import os, subprocess, sys
shell, home = sys.argv[1], sys.argv[2]
env = dict(os.environ, ENABLE_CLAUDEAI_MCP_SERVERS="false")
if home:
    env["CODEX_HOME"] = home
try:
    out = subprocess.run([shell, "-i", "-c", 'printf "\\nSGCONN|%s|%s\\n" "${CODEX_HOME-}" "${ENABLE_CLAUDEAI_MCP_SERVERS-}"'],
                         env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                         stderr=subprocess.DEVNULL, text=True, timeout=15).stdout
except (OSError, subprocess.TimeoutExpired) as e:
    print("could not ask %s: %s" % (shell, e)); sys.exit(1)
got = [l for l in out.splitlines() if l.startswith("SGCONN|")]
if not got:
    print("%s printed no answer" % shell); sys.exit(1)
_, h, e = got[-1].split("|", 2)
bad = []
if home and h != home:
    bad.append("CODEX_HOME becomes '%s'" % h)
if e != "false":
    bad.append("ENABLE_CLAUDEAI_MCP_SERVERS becomes '%s'" % e)
print("; ".join(bad) or "ok")
sys.exit(1 if bad else 0)
PY
}

# sg_connectors_teardown RUN_DIR
#   Run after the warden is gone. If a token refresh replaced the symlinked
#   auth.json with a file of its own, the owner's copy may now hold a spent
#   refresh token: move the new login back when the owner's file is unchanged
#   since setup, otherwise leave the owner's alone and only drop ours. Either way
#   no credential stays in the run directory.
sg_connectors_teardown() {
  local run_dir="${1:?}" home="$1/codex-home" real_auth before now
  [ -f "$run_dir/codex-auth.path" ] || return 0
  [ -e "$home/auth.json" ] && [ ! -L "$home/auth.json" ] || return 0
  real_auth="$(cat "$run_dir/codex-auth.path")"
  before="$(cat "$run_dir/codex-auth.sum" 2>/dev/null)"
  now="$(sg_connectors_auth_sum "$real_auth")"
  if [ -n "$before" ] && [ "$before" = "$now" ] && mv -f "$home/auth.json" "$real_auth"; then
    echo "[connectors] codex refreshed its login in this run's CODEX_HOME; moved it back to $real_auth" >&2
    return 0
  fi
  rm -f "$home/auth.json"
  echo "[connectors] WARN: codex refreshed its login in this run's CODEX_HOME and $real_auth changed meanwhile; dropped the run's copy. If codex says it is logged out, run \`codex login\`." >&2
  return 0
}

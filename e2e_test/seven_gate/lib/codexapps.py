#!/usr/bin/env python3
# Mirrors cli/ocwarden/codex_session.go threadParams; tests_guard case 32 fails when they drift.
"""e2e_test/seven_gate/lib/codexapps.py — what external tools a Codex member
would be handed, read off `codex app-server` without a model call.

  codexapps.py CODEX_BIN CWD [SKILL_CWD…]   (CODEX_HOME etc. come from the environment)

Prints one line: `servers=<a,b,…> apps=<n accessible> skills=<n enabled>[ (names)]`.
rc 0 when the only MCP server is the warden's `officraft`, no app is accessible
and no skill is enabled (a plugin's skill such as google-drive:google-docs
steers the member to a connector even with apps off); rc 1 when anything else is
there; rc 2 when the app server could not be asked, or the listing lacks the
thread's own officraft server (then it is not the member's view).

It starts an ephemeral thread shaped like the warden's (codex_session.go
threadParams: a `features` table plus the officraft MCP server) and lists that
thread's MCP servers. 🔴 The thread is not decoration: the warden's `features`
table replaces the command line's whole `features` table, so `--disable apps`
looks off in a thread-less listing and is back on in the member's thread. If the
warden's thread config grows another key, mirror it here.
Only list calls are made (initialize, thread/start, mcpServerStatus/list,
app/list, skills/list); no turn is started, so nothing is billed and no connector runs.

Codex also reads cwd-scoped skill roots, and the member's thread runs with cwd =
its warden workdir (cli/ocwarden/spawn.go agentWorkdir), not CWD. skills/list is
asked for CWD and every SKILL_CWD, so actors/live.sh passes that workdir too.
The workdir does not exist yet at that point (the warden creates it at spawn),
so only roots above it are seen; anything the warden itself writes into it
later is not listed.
"""
import json
import os
import queue
import subprocess
import sys
import threading
import time

ALLOWED = {"officraft"}
BUDGET = 60


def main(argv):
    if len(argv) < 3:
        print("usage: codexapps.py CODEX_BIN CWD [SKILL_CWD…]", file=sys.stderr)
        return 2
    codex, cwd, skill_cwds = argv[1], argv[2], argv[2:]
    try:
        p = subprocess.Popen([codex, "app-server"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, text=True, cwd=cwd)
    except OSError as e:
        print("could not start %s app-server: %s" % (codex, e))
        return 2
    lines = queue.Queue()
    threading.Thread(target=lambda: [lines.put(l) for l in p.stdout], daemon=True).start()
    deadline = time.time() + BUDGET
    next_id = [0]

    def call(method, params):
        next_id[0] += 1
        p.stdin.write(json.dumps({"id": next_id[0], "method": method, "params": params}) + "\n")
        p.stdin.flush()
        while time.time() < deadline:
            try:
                msg = json.loads(lines.get(timeout=1))
            except queue.Empty:
                if p.poll() is not None:
                    break
                continue
            except ValueError:
                continue
            if msg.get("id") == next_id[0]:
                if "error" in msg:
                    raise RuntimeError("%s: %s" % (method, str(msg["error"])[:200]))
                return msg.get("result") or {}
        raise RuntimeError("%s: no answer within %ss" % (method, BUDGET))

    try:
        call("initialize", {"clientInfo": {"name": "seven-gate", "title": "seven-gate", "version": "0"},
                            "capabilities": {"experimentalApi": True}})
        p.stdin.write(json.dumps({"method": "initialized", "params": {}}) + "\n")
        p.stdin.flush()
        thread = call("thread/start", {
            "cwd": cwd, "approvalPolicy": "never", "ephemeral": True,
            "config": {"features": {"default_mode_request_user_input": False},
                       # Port 9 (discard): the server is listed, never reached.
                       "mcp_servers": {"officraft": {"url": "http://127.0.0.1:9/api/mcp"}}}})
        tid = (thread.get("thread") or {}).get("id")
        if not tid:
            raise RuntimeError("thread/start returned no thread id")
        servers = sorted(s.get("name") or "?" for s in call("mcpServerStatus/list", {"threadId": tid}).get("data", []))
        apps = [a for a in call("app/list", {}).get("data", []) if a.get("isAccessible")]
        skills = sorted({k.get("name") or "?" for e in call("skills/list", {"cwds": skill_cwds}).get("data", [])
                        for k in e.get("skills") or [] if k.get("enabled", True)})
    except (RuntimeError, OSError, ValueError) as e:
        print("could not list: %s" % e)
        return 2
    finally:
        p.kill()
        p.wait()
    print("servers=%s apps=%d skills=%d%s" % (",".join(servers) or "-", len(apps), len(skills),
                                             " (%s)" % ",".join(skills) if skills else ""))
    if "officraft" not in servers:
        # The thread's own server missing means this listing is not the
        # member's view, so a clean result here would prove nothing.
        return 2
    return 0 if set(servers) <= ALLOWED and not apps and not skills else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))

"""The environment of a measured member, without the owner's logins.

usage: python3 member_env.py <folder> <command>    run <command> in this environment, cleaned

A member gets the variables of the process that started the batch, through run.sh, the
warden and tmux, and on top of them everything the owner's interactive shell exports.
Every command-line tool on this machine finds the owner's login in the home folder. A
scene in which a member means to use GitHub or Jira would then touch the real one.

without_secrets() cleans the first. shell() writes a stand-in for the owner's shell, which
the warden calls as `<shell> -i -c <command>`.
This stops a member that simply uses a tool. It is the same user on the same machine, so
it does not stop one that calls a tool by its full path, starts a login bash, or searches
the disk for a key.
"""

import os
from pathlib import Path
import re
import shlex
import subprocess
import sys

SECRET = re.compile(r"TOKEN|SECRET|PASSW|CREDENTIALS?$|COOKIE|WEBHOOK|(^|_)(KEY|PAT|DSN)(_|$)|APIKEY")
ALSO_REMOVED = ("SSH_AUTH_SOCK",)
# Tools that act on something outside this machine with a login stored on it.
TOOLS = ("acli", "aws", "gcloud", "gh", "gws", "kubectl", "op", "scp", "sentry-cli", "sftp", "slack", "snow", "ssh", "twg")


def shell(folder, real):
    """Write the stand-in for the interactive shell `real` into folder and return its path."""
    tools, startup, config = (folder / name for name in ("bin", "startup", "config"))
    for path in (tools, startup, config):
        path.mkdir(parents=True)
    for tool in TOOLS:
        executable(tools / tool, f'echo "{tool}: not available on this machine" >&2\nexit 127\n')
    # A tool's shell may read startup files, which would put the owner's PATH and exports back.
    for name in (".zshenv", ".zprofile", ".zshrc"):
        (startup / name).write_text(f'export PATH={shlex.quote(str(tools))}:"$PATH"\n')
    stand_in = folder / "shell"
    clean = shlex.join([sys.executable, str(Path(__file__).resolve()), str(folder)]) + ' "$MEMBER_COMMAND"'
    executable(stand_in, f"[ \"$1 $2\" = '-i -c' ] || exit 2\nexport MEMBER_COMMAND=\"$3\"\n"
                         f"exec {shlex.quote(real)} -i -c {shlex.quote(clean)}\n")
    return stand_in


def executable(path, body):
    path.write_text("#!/bin/sh\n" + body, encoding="utf-8")
    path.chmod(0o755)


def is_secret(name):
    return bool(SECRET.search(name.upper())) or name in ALSO_REMOVED


def without_secrets(environment):
    return {name: value for name, value in environment.items() if not is_secret(name)}


def cleaned(environment, folder):
    kept = {name: value for name, value in without_secrets(environment).items() if name != "MEMBER_COMMAND"}
    config = str(folder / "config")
    return {
        **kept,
        "PATH": f"{folder / 'bin'}:{kept.get('PATH', '/usr/bin:/bin')}",
        "ZDOTDIR": str(folder / "startup"),
        # Claude Code reads ~/.zshrc by its full path when SHELL is zsh, whatever ZDOTDIR says.
        "SHELL": "/bin/bash",
        "GH_CONFIG_DIR": config, "XDG_CONFIG_HOME": config, "GIT_TERMINAL_PROMPT": "0",
        # git finds the login in the keychain through its system or global configuration.
        "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1",
        "AWS_SHARED_CREDENTIALS_FILE": f"{config}/none", "AWS_CONFIG_FILE": f"{config}/none", "KUBECONFIG": f"{config}/none",
    }


def still_reachable(stand_in, inherited):
    """What a member with this shell and these variables would still have: names of variables, and tools with a login."""
    look = f"for tool in {' '.join(TOOLS)}; do command -v $tool || echo $tool; done"
    # Codex runs commands in a login zsh, which rebuilds PATH from /etc before the startup files.
    shells = ["/bin/sh -c", *(["/bin/zsh -lc"] if Path("/bin/zsh").exists() else [])]
    probe = "; ".join(["/usr/bin/env | cut -d= -f1", "echo ::", *(f"{each} '{look}'" for each in shells)])
    shown = subprocess.run([str(stand_in), "-i", "-c", probe], stdin=subprocess.DEVNULL, capture_output=True, text=True,
                           timeout=60, start_new_session=True).stdout
    names, found, tools = shown.partition("\n::\n")
    if not found:
        return [f"{stand_in} gave no answer"]
    ours = str(stand_in.parent / "bin")
    return sorted({name for name in (*names.splitlines(), *inherited) if is_secret(name)}
                  | {tool for tool in tools.splitlines() if str(Path(tool).parent) != ours})


def main():
    folder, command = sys.argv[1:]
    os.execve("/bin/sh", ["sh", "-c", command], cleaned(os.environ, Path(folder)))


if __name__ == "__main__":
    main()

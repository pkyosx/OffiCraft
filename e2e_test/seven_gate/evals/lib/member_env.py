"""The environment of a measured member, without the owner's logins.

usage: python3 member_env.py <folder> <command>    run <command> in this environment, cleaned

A member gets the variables of the process that started the batch, through run.sh, the
warden and tmux, and on top of them everything the owner's interactive shell exports.
Every command-line tool on this machine finds the owner's login in the home folder. A
scene in which a member means to use GitHub or Jira would then touch the real one.

without_secrets() cleans the first. shell() writes a stand-in for the owner's shell, which
the warden calls as `<shell> -i -c <command>`. Its PATH holds the commands in ALLOWED and
nothing else, so a tool that is installed later is not there either.
This stops a member that simply uses a tool. It is the same user on the same machine, so
it does not stop one that calls a tool by its full path, lets python3 or curl do the work,
reads the keychain through `security -i`, or searches the disk for a key. A login bash reads
the variables in the owner's startup files again, and a login sh gets the system's PATH too.
"""

import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys

SECRET = re.compile(r"TOKEN|SECRET|PASSW|CREDENTIALS?$|COOKIE|WEBHOOK|(^|_)(KEY|PAT|DSN)(_|$)|APIKEY")
ALSO_REMOVED = ("SSH_AUTH_SOCK",)
# A member without a command it needs fails its scene, and that looks like a worse text. Before you add one,
# check that it cannot act outside this machine with a login stored here. tmux is for ocagent.
ALLOWED = (
    "awk", "base64", "basename", "bash", "cat", "chmod", "cmp", "comm", "cp", "curl", "cut", "date", "diff", "dirname",
    "du", "echo", "env", "expr", "false", "file", "find", "git", "grep", "head", "hostname", "id", "jq", "ln", "ls",
    "md5", "mkdir", "mktemp", "mv", "nl", "od", "paste", "perl", "pgrep", "printf", "ps", "pwd", "readlink", "realpath",
    "rg", "rm", "rmdir", "sed", "seq", "sh", "shasum", "sleep", "sort", "split", "stat", "strings", "stty", "sw_vers",
    "tail", "tee", "test", "tmux", "touch", "tput", "tr", "true", "tty", "uname", "uniq", "uuidgen", "wc", "which",
    "whoami", "xargs", "xxd", "zsh",
)
SYSTEM = "/usr/bin:/bin:/usr/sbin:/sbin"
# Claude Code reads its own login from the macOS keychain with this and starts no session without it, although
# `claude auth status` says it is logged in. It saves a renewed login through -i: refusing that would log the owner out.
KEYCHAIN = """item=
for word in "$@"; do
  [ "$item" = -s ] && case "$word" in "Claude Code"*) exec {security} "$@" ;; esac
  item=$word
done
[ "$*" = -i ] && exec {security} -i
echo "security: not available on this machine" >&2
exit 127
"""


def shell(folder, real, keychain="/usr/bin/security"):
    """Write the stand-in for the interactive shell `real` into folder and return its path."""
    tools, startup, config = (folder / name for name in ("bin", "startup", "config"))
    for path in (tools, startup, config):
        path.mkdir(parents=True)
    for name in ALLOWED:
        # The system's own first: a version manager's shim would need more commands than these.
        found = shutil.which(name, path=SYSTEM) or shutil.which(name)
        if found:
            (tools / name).symlink_to(found)
    (tools / "python3").symlink_to(sys.executable)
    if Path(keychain).exists():
        executable(tools / "security", KEYCHAIN.format(security=shlex.quote(keychain)))
    # A login shell gets the system's PATH back from /etc/zprofile or /etc/profile. These run after that.
    (startup / ".zshenv").write_text("path_given=$PATH\n")
    (startup / ".zprofile").write_text("export PATH=$path_given\n")
    (startup / "bash").write_text(
        f'if shopt -q login_shell; then\n  ocagent=$(command -v ocagent) && ocagent="${{ocagent%/ocagent}}:"\n'
        f'  export PATH="$ocagent"{shlex.quote(str(tools))}\n  unset ocagent\nfi\n')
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
        "PATH": str(folder / "bin"),
        "ZDOTDIR": str(folder / "startup"),
        "BASH_ENV": str(folder / "startup/bash"),
        # Claude Code reads ~/.zshrc by its full path when SHELL is zsh, whatever ZDOTDIR says.
        "SHELL": "/bin/bash",
        "GH_CONFIG_DIR": config, "XDG_CONFIG_HOME": config, "GIT_TERMINAL_PROMPT": "0",
        # git finds the login in the keychain through its system or global configuration.
        "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1",
        "AWS_SHARED_CREDENTIALS_FILE": f"{config}/none", "AWS_CONFIG_FILE": f"{config}/none", "KUBECONFIG": f"{config}/none",
    }


def still_reachable(stand_in, inherited):
    """What a member with this shell and these variables would still have: names of variables, and folders on its PATH."""
    # Codex runs commands in a login zsh, Claude Code in bash.
    shells = ["/bin/sh -c", "/bin/bash -c", "/bin/bash -lc", *(["/bin/zsh -lc"] if Path("/bin/zsh").exists() else [])]
    probe = "; ".join(["/usr/bin/env | /usr/bin/cut -d= -f1", "echo ::", *(f"{each} 'echo \"$PATH\"'" for each in shells)])
    shown = subprocess.run([str(stand_in), "-i", "-c", probe], stdin=subprocess.DEVNULL, capture_output=True, text=True,
                           timeout=60, start_new_session=True).stdout
    names, _, paths = shown.partition("\n::\n")
    paths = paths.splitlines()
    if len(paths) != len(shells):
        return [f"{stand_in} gave no answer"]
    ours = str(stand_in.parent / "bin")
    return sorted({name for name in (*names.splitlines(), *inherited) if is_secret(name)}
                  | {folder for path in paths for folder in path.split(":") if folder != ours})


def main():
    folder, command = sys.argv[1:]
    os.execve("/bin/sh", ["sh", "-c", command], cleaned(os.environ, Path(folder)))


if __name__ == "__main__":
    main()

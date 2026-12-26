#!/usr/bin/env python3
"""A pull request that changes a text members read says how that text was measured, or why it was not.

The rule is in docs/dev/development-rules.md, "Changing a text that members read". The description of the pull
request needs one of these lines:

    Member text measured: <fingerprint>
    Member text not measured: <reason>

The fingerprint covers only what the branch changes in these texts. Run this script in the checkout that you measured
to get it. When one of the changed texts is edited after that, the line no longer matches.

This checks that the pull request says it, not whether the result or the reason is good. A reviewer judges that.
"""

import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import urllib.request

SEEDS = "seeds"  # every .md file in it
CATALOG = "spec/mcp-catalog.json"  # compared tool by tool
SNAPSHOT = "server/ocserverd/resume_text.go"
LINE = re.compile(r"[ \t>*_`-]*member text (measured|not measured)[*_`]*:[ \t*_`]*(.*?)[ \t*_`]*", re.IGNORECASE)
HELP = """Put one of these lines into the description of the pull request, then run this job again:
    Member text measured: {fingerprint}
    Member text not measured: <reason>
Below the first one, give the result. How to measure: e2e_test/seven_gate/evals/AGENTS.md"""


class GuardError(Exception):
    pass


def git(*arguments):
    done = subprocess.run(["git", *arguments], capture_output=True, text=True)
    if done.returncode:
        raise GuardError(f"git {' '.join(arguments)}: {done.stderr.strip()}")
    return done.stdout


def texts(commit):
    """{name: content} of everything at that commit that members read."""
    files = git("ls-tree", "-r", "--name-only", commit, "--", SEEDS, CATALOG, SNAPSHOT).splitlines()
    if commit == "HEAD":
        for path in {CATALOG, SNAPSHOT}.difference(files):
            raise GuardError(f"{path} is gone: name the file that replaced it in bin/member-text-guard.py")
    found = {}
    for path in files:
        content = git("show", f"{commit}:{path}")
        if path == CATALOG:
            for tool in json.loads(content)["tools"]:
                found[f"tool {tool['name']}"] = json.dumps(tool, sort_keys=True)
        elif path == SNAPSHOT or path.endswith(".md"):
            found[path] = content
    return found


def changed(base):
    """{name: content at HEAD}, None for a text that HEAD no longer has."""
    before, after = texts(base), texts("HEAD")
    return {name: after.get(name) for name in sorted({*before, *after}) if before.get(name) != after.get(name)}


def fingerprint(changes):
    return hashlib.sha256(json.dumps(changes, sort_keys=True).encode()).hexdigest()[:16]


def problem_with(description, wanted):
    """What the description lacks, or None."""
    said = {"measured": [], "not measured": []}
    for line in re.sub(r"<!--.*?-->", "", description or "", flags=re.DOTALL).splitlines():
        if match := LINE.fullmatch(line):
            said[match[1].lower()].append(match[2])
    if any(reason and not re.fullmatch(r"<.*>", reason) for reason in said["not measured"]):
        return None
    if wanted in said["measured"]:
        return None
    if said["measured"]:
        return (f"The description gives {', '.join(said['measured'])}, but the texts of this commit are {wanted}: "
                "they changed after they were measured. Measure again, or add the second line with the reason why not.")
    return "The description does not say whether the changed texts were measured."


def ask_github(url):
    """Without a token, because no gate job has one. GitHub limits how often a runner may ask like this."""
    with urllib.request.urlopen(url, timeout=30) as answer:
        return json.load(answer)["body"]


def problem_with_pull_request(wanted, ask):
    pull_request = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))["pull_request"]
    if not problem_with(pull_request["body"], wanted):
        return None
    # The event keeps the description from before an edit, also when the job runs again.
    try:
        return problem_with(ask(pull_request["url"]), wanted)
    except (OSError, ValueError) as error:
        return (f"{problem_with(pull_request['body'], wanted)}\nThis is the description from when the run was started. "
                f"GitHub did not give the current one ({error}): if you have edited it, run this job again later.")


def main(ask=ask_github):
    try:
        changes = changed(git("merge-base", "HEAD", "origin/main").strip())
        if not changes:
            print("[member-text] no text that members read changed")
            return 0
        wanted = fingerprint(changes)
        print("[member-text] changed texts that members read:", *changes, sep="\n    ")
        if os.environ.get("GITHUB_EVENT_NAME") != "pull_request":
            print(f"[member-text] NOT CHECKED: this is no pull request job\n{HELP.format(fingerprint=wanted)}")
            return 0
        if problem := problem_with_pull_request(wanted, ask):
            print(f"[member-text] FAIL: {problem}\n{HELP.format(fingerprint=wanted)}", file=sys.stderr)
            return 1
    except (GuardError, OSError, KeyError, ValueError) as error:
        print(f"[member-text] FAIL: {type(error).__name__}: {error}", file=sys.stderr)
        return 1
    print("[member-text] the pull request says how these texts were measured, or why not")
    return 0


if __name__ == "__main__":
    sys.exit(main())

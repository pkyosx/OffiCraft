#!/usr/bin/env python3
"""attachment-schema-guard: the attachment database's schema never changes.

Owner ruling. officraft-attachments.db is in no backup, so a change that goes
wrong cannot be undone. And its tables are made with CREATE ... IF NOT EXISTS: a
changed table would reach new stations only, and nothing would report it.

Two rules:

  1. server/ocserverd/attachment_schema.sql has the content it was first
     committed with. Git history is the baseline because no pull request can
     change it: a recorded hash could be updated together with the schema.
  2. Nothing else the server is built from, outside the main database's
     migrations, creates, alters or drops a table, index, trigger or view. The main
     database changes only through migrations, so such a statement is aimed at
     this file.

TestOpenAttachmentStore also compares a new station's file, just opened, with this
schema.

It fails when it cannot read the baseline. In CI that needs actions/checkout with
`fetch-depth: 0`.

What gets past both: a statement this scan cannot see (put together from pieces,
kept in a migration's file, or in a file that is neither .go nor .sql) that runs
only after the attachment database was opened, or only on one that already existed.
"""

import argparse
import re
import subprocess
import sys
from pathlib import Path

SCANNED = ("server", "shared")  # server/ocserverd is built from both
SCHEMA = "server/ocserverd/attachment_schema.sql"
MIGRATIONS = re.compile(r"^server/ocserverd/(migrations/[^/]+\.sql|migration_\d+_[^/]+\.go)$")
DDL = re.compile(
    r"\b(?:CREATE|ALTER|DROP)\s+(?:UNIQUE\s+|VIRTUAL\s+)?(?:TABLE|INDEX|TRIGGER|VIEW)\b",
    re.IGNORECASE,
)
GO_COMMENT_LINE = re.compile(r"^[ \t]*//.*$", re.MULTILINE)

WHAT_TO_DO = """
不要改附件資料庫的結構。附件要多記的資料，請用新的 migration 存進主資料庫。
DO NOT CHANGE THE ATTACHMENT DATABASE'S SCHEMA. Keep what an attachment needs to
remember in the main database, with a new migration.

No backup holds officraft-attachments.db, and a changed table would reach new
stations only. If it really has to change, ask the owner first, plan how existing
stations get the change, and change this check in the same pull request.
"""


class Refusal(Exception):
    pass


def git(root, *args):
    done = subprocess.run(["git", "-C", str(root), *args], capture_output=True)
    if done.returncode != 0:
        raise Refusal(f"git {' '.join(args)}: {done.stderr.decode(errors='replace').strip()}")
    return done.stdout


def first_contents(root):
    """What every commit that added the schema file put in it, by commit."""
    if git(root, "rev-parse", "--is-shallow-repository").strip() != b"false":
        raise Refusal(
            "this is a shallow clone, so the schema's first version cannot be read; "
            "fetch the full history (in CI: fetch-depth: 0)"
        )
    commits = git(root, "log", "--full-history", "--diff-filter=A", "--format=%H", "--", SCHEMA).decode().split()
    if not commits:
        raise Refusal(f"no commit adds {SCHEMA}, so there is nothing to compare it with")
    return {c: git(root, "show", f"{c}:{SCHEMA}") for c in commits}


def problems_in(root):
    found = []
    first = first_contents(root)
    path = root / SCHEMA
    if not path.is_file():
        found.append(f"{SCHEMA} is gone")
    else:
        now = path.read_bytes()
        found += [f"{SCHEMA} differs from its first version, in {c[:12]}" for c, was in first.items() if was != now]

    scanned = 0
    for file in sorted(f for top in SCANNED for f in (root / top).rglob("*")):
        rel = file.relative_to(root).as_posix()
        if file.suffix not in (".go", ".sql") or rel.endswith("_test.go") or rel == SCHEMA or MIGRATIONS.match(rel):
            continue
        scanned += 1
        text = file.read_text(encoding="utf-8")
        if file.suffix == ".go":
            text = GO_COMMENT_LINE.sub("", text)
        for hit in DDL.finditer(text):
            line = text.count("\n", 0, hit.start()) + 1
            found.append(f"{rel}:{line}: {' '.join(hit.group().split())} outside a migration")
    if scanned == 0:
        raise Refusal(f"no Go file found under {'/, '.join(SCANNED)}/")
    return found, scanned


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent)
    root = parser.parse_args().root
    try:
        found, scanned = problems_in(root)
    except Refusal as why:
        print(f"FAIL — attachment-schema-guard could not check: {why}", file=sys.stderr)
        return 1
    if found:
        print("FAIL — attachment-schema-guard:", file=sys.stderr)
        for problem in found:
            print(f"  {problem}", file=sys.stderr)
        print(WHAT_TO_DO, file=sys.stderr)
        return 1
    print(f"[attachment-schema-guard] OK — the schema is unchanged; {scanned} other files change no schema")
    return 0


if __name__ == "__main__":
    sys.exit(main())

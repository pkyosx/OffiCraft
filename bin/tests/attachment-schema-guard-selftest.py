#!/usr/bin/env python3
"""Runs bin/attachment-schema-guard.py on small repositories, one change each."""

import subprocess
import sys
import tempfile
from pathlib import Path

GUARD = Path(__file__).resolve().parents[1] / "attachment-schema-guard.py"
SCHEMA = "server/ocserverd/attachment_schema.sql"
STORE = "server/ocserverd/attachment_store.go"
TABLE = "CREATE TABLE IF NOT EXISTS attachment (\n    id TEXT PRIMARY KEY,\n    mime TEXT\n);\n"
INDEX = "CREATE INDEX IF NOT EXISTS idx_mime ON attachment(mime);\n"


def git(root, *args):
    subprocess.run(
        ["git", "-C", str(root), "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", *args],
        check=True, capture_output=True,
    )


def put(root, rel, text):
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def commit(root):
    git(root, "add", "--all")
    git(root, "commit", "--quiet", "--allow-empty", "-m", "change")


def schema(text):
    return lambda root: put(root, SCHEMA, text)


def add(rel, text):
    return lambda root: put(root, rel, text)


def recreate(root):
    (root / SCHEMA).unlink()
    commit(root)
    put(root, SCHEMA, TABLE)


def branch_with_its_own(root):
    """A branch from before the file, which adds its own and keeps it when it merges."""
    git(root, "branch", "main-line")
    git(root, "checkout", "--quiet", "-b", "own", "HEAD~1")
    put(root, SCHEMA, TABLE)
    commit(root)
    git(root, "merge", "--quiet", "--strategy-option", "ours", "--strategy", "ort", "-m", "merge", "main-line")
    put(root, SCHEMA, TABLE)
    git(root, "add", "--all")
    git(root, "commit", "--quiet", "--amend", "--allow-empty", "--no-edit")


DIFFERS = "differs from its first version"

# (name, change, what the guard must say; None: it passes)
CASES = [
    ("nothing changed", lambda root: None, None),
    ("a column added", schema(TABLE.replace("mime TEXT", "mime TEXT,\n    note TEXT") + INDEX), DIFFERS),
    ("a column changed", schema(TABLE.replace("mime TEXT", "mime BLOB") + INDEX), DIFFERS),
    ("a column removed", schema(TABLE.replace(",\n    mime TEXT", "") + INDEX), DIFFERS),
    ("a table added", schema(TABLE + INDEX + "CREATE TABLE IF NOT EXISTS more (id TEXT);\n"), DIFFERS),
    ("a table removed", schema(INDEX), DIFFERS),
    ("an index added", schema(TABLE + INDEX + "CREATE INDEX IF NOT EXISTS idx_id ON attachment(id);\n"), DIFFERS),
    ("an index removed", schema(TABLE), DIFFERS),
    ("deleted, then added again with other content", recreate, DIFFERS),
    ("a branch keeps a version of its own", branch_with_its_own, DIFFERS),
    ("the file removed", lambda root: (root / SCHEMA).unlink(), "is gone"),
    ("ALTER in the store's code", add(STORE, "package main\n\nvar q = `ALTER TABLE attachment ADD COLUMN note TEXT`\n"),
     f"{STORE}:3: ALTER TABLE outside a migration"),
    ("a table created in another file", add("server/ocserverd/other.go", "package main\n\nvar q = `create\n\ttable more (id TEXT)`\n"),
     "server/ocserverd/other.go:3: create table outside a migration"),
    ("ALTER in the shared module", add("shared/columns.go", "package shared\n\nvar Q = `ALTER TABLE attachment ADD COLUMN note TEXT`\n"),
     "shared/columns.go:3: ALTER TABLE outside a migration"),
    ("an index dropped in another SQL file", add("server/ocserverd/other.sql", "DROP INDEX idx_mime;\n"),
     "server/ocserverd/other.sql:1: DROP INDEX outside a migration"),
    ("no code to read", lambda root: (root / STORE).unlink(), "could not check: no Go file found"),
    ("a main database migration, a test and a comment", lambda root: [
        put(root, "server/ocserverd/migrations/00002_b.sql", "CREATE TABLE b (id TEXT);\n"),
        put(root, "server/ocserverd/migration_00003_c.go", "package main\n\nvar c = `ALTER TABLE b ADD COLUMN x TEXT`\n"),
        put(root, "server/ocserverd/other_test.go", "package main\n\nvar d = `DROP TABLE b`\n"),
        put(root, "server/ocserverd/other.go", "package main\n\n// ALTER TABLE is for migrations.\n"),
    ], None),
]


def run(root):
    done = subprocess.run([sys.executable, str(GUARD), "--root", str(root)], capture_output=True, text=True)
    return done.returncode, done.stdout + done.stderr


def new_repo(root):
    git(root.parent, "init", "--quiet", str(root))
    put(root, STORE, "package main\n")
    commit(root)
    put(root, SCHEMA, TABLE + INDEX)
    commit(root)


def main():
    failed = []

    def judge(name, root, want):
        code, said = run(root)
        ok = code == 0 if want is None else code == 1 and want in said
        print(f"  {'ok  ' if ok else 'FAIL'} {name}")
        if not ok:
            failed.append(f"{name}: wanted {want or 'a pass'}, got exit {code}:\n{said}")

    with tempfile.TemporaryDirectory() as tmp:
        for i, (name, change, want) in enumerate(CASES):
            root = Path(tmp) / f"case{i}"
            new_repo(root)
            change(root)
            commit(root)
            judge(name, root, want)

        whole = Path(tmp) / "case0"
        shallow = Path(tmp) / "shallow"
        git(whole, "clone", "--quiet", "--depth", "1", whole.as_uri(), str(shallow))
        judge("a shallow clone", shallow, "could not check: this is a shallow clone")

        unborn = Path(tmp) / "unborn"
        git(whole.parent, "init", "--quiet", str(unborn))
        put(unborn, STORE, "package main\n")
        commit(unborn)
        judge("no commit has the schema", unborn, "could not check: no commit adds")

    for problem in failed:
        print(f"\nFAIL — {problem}", file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())

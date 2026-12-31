"""Codex runs that the service cut off. overloaded_runs.json holds real ones: only times and kinds, no text."""

import contextlib
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3

REAL = json.loads((Path(__file__).parent / "overloaded_runs.json").read_text(encoding="utf-8"))
START = 1798700000
TURN = {"model": "gpt-6.2-sol", "effort": "low"}


def plant(run, name):
    """Put a real case behind whatever the run already holds."""
    write(run, REAL[name]["sessions"], REAL[name]["retries"])


def write(run, sessions, errors):
    """sessions: one list of [seconds, type, kind] rows, or several of them. errors: [seconds, error kind] rows."""
    home = run / "codex-home"
    folder = home / "sessions/9999"  # sorts behind the session a test wrote before
    folder.mkdir(parents=True, exist_ok=True)
    for number, rows in enumerate(sessions if isinstance(sessions[0][0], list) else [sessions]):
        (folder / f"rollout-{number}.jsonl").write_text("".join(json.dumps({
            "timestamp": datetime.fromtimestamp(START + seconds, timezone.utc).isoformat().replace("+00:00", "Z"),
            "type": kind, "payload": {"type": detail, **(TURN if kind == "turn_context" else {})}}) + "\n" for seconds, kind, detail in rows), encoding="utf-8")
    with contextlib.closing(sqlite3.connect(home / "logs_2.sqlite")) as logs, logs:
        logs.execute("CREATE TABLE logs (ts INTEGER, ts_nanos INTEGER, level TEXT, target TEXT, feedback_log_body TEXT)")
        logs.executemany("INSERT INTO logs VALUES (?, ?, 'WARN', 'codex_core::responses_retry', ?)", [
            (int(START + seconds), int((START + seconds) % 1 * 1e9), f'retrying response stream retries=1 error_kind="{error}"')
            for seconds, error in errors])

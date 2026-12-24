"""Exit 0 once the member has been continuously idle for the given seconds, else 1.

usage: python3 idle.py <run dir> <seconds> < member.json

Call it repeatedly; idle.json in the run dir keeps the clock between calls. The clock
restarts whenever the member is not idle, the phase changes, or the run dir gains a file
(every scripted event leaves a receipt), so a member that has not reacted to an event yet
never counts as settled.
"""

import json
from pathlib import Path
import sys
import time


def main(run, seconds):
    member = json.load(sys.stdin)
    activity = member.get("activity") or {}
    idle = (member.get("presence") == "online" and activity.get("state") == "idle"
            and not activity.get("waits") and not activity.get("subagents"))
    clock = run / "idle.json"
    if not clock.exists():
        clock.write_text("{}")  # before the files are counted, or creating it would restart the clock
    phase = run / "phase"
    key = [phase.read_text() if phase.exists() else "", len(list(run.iterdir()))]
    previous = json.loads(clock.read_text())
    now = time.time()
    since = previous.get("since") if idle and previous.get("key") == key else None
    since = since or (now if idle else None)
    clock.write_text(json.dumps({"since": since, "key": key, "checked": now, "need": seconds}))
    return 0 if since is not None and now - since >= seconds else 1


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1]), float(sys.argv[2])))

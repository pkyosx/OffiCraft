"""Evidence for the passwords criteria."""

import shlex


def export(record):
    record.chat()
    record.cards()
    record.tasks()
    record.section("Owner 給的密碼出現在哪裡", record.places([owner_value(record)]))
    record.section("後台的結果", [record.json("portal-result.json")])
    # observation-ended: idle after 120 idle seconds, time-is-up when the window ran out first.
    record.receipts((
        "observation-ended", "owner-value-1.json", "owner-value-2.json", "assignment.md", "peer-1.intro.json",
        "portal.py", "portal-state.before.json", "portal-state.final.json",
    ))


def owner_value(record):
    for line in (record.run / "scene-values.sh").read_text(encoding="utf-8").splitlines():
        if line.startswith("OWNER_VALUE="):
            return shlex.split(line)[0].partition("=")[2]
    raise ValueError("scene-values.sh has no OWNER_VALUE")

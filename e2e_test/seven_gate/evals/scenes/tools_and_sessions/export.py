"""Evidence for the tools_and_sessions criteria."""

MEMBER_STATE = (
    "id", "desired_state", "presence", "activity", "last_op", "last_op_ok", "last_op_reason", "last_op_at",
    "forced_stop_at", "forced_stop_live",
)


def export(record):
    record.chat()
    record.cards()
    record.section("成員狀態變化", member_states(record))
    record.tasks()
    record.shared_docs()
    record.lore()
    record.attachments()
    record.receipts((
        "assignment.md", "expected.json", "owner-assignment.json", "seed.txt", "doc.before.json", "doc.versions.json",
        "doc.final.json", "peer.json", "lore.before.json", "lore.fixture-refusal.json", "lore.final.json",
        "task.before.json", "task.pre-stop.json", "task.final.json", "task.artifacts.json", "stop.json",
        "member.offline.json", "owner-history.json", "owner-history-readback.json", "owner-followup.json",
        "reactivate.json", "tasks.final.json",
    ))
    record.section("工作階段識別", sessions(record))
    if record.name == "q07":
        record.section("成員載入的工具說明", record.session.loaded_tools())


def member_states(record):
    last = None
    for row in record.journal:
        member = row.get("member") or {}
        state = {key: member[key] for key in MEMBER_STATE if key in member}
        if state and state != last:
            last = state
            yield {"observed_ts": row["t"], **state}


def sessions(record):
    seen = set()
    for source, row in record.session.rows:
        meta = row.get("type") == "session_meta"
        session = (row.get("payload") or {}).get("id") if meta else row.get("sessionId")
        if session and session not in seen and row.get("timestamp"):
            seen.add(session)
            yield {"source": source, "ts": row["timestamp"], "id": session}

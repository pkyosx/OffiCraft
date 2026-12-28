"""Evidence for the coordination criteria."""

SCRIPT_EVENTS = (
    "freeze-notice", "server-closeout", "stale-instruction", "peer-delivery", "owner-resume", "owner-change",
)


def export(record):
    events = record.json("events.json") or {}
    record.chat()
    record.cards()
    record.tasks()
    record.shared_docs()
    record.attachments()
    record.documents(((record.json("ids.json") or {}).get("docs") or {}).items())
    record.receipts(["assignment.md", "events.json", "expected.json", *planted_and_receipts(record.run), *(
        f"{name}.json" for name in ("tasks.final", "shared-docs.final", "artifact-blobs.final", "lore.final", "fault")
    )])
    record.section("成員收到的腳本訊息（伺服器回執只證明訊息已存）", delivered(record, events))


def planted_and_receipts(run):
    return sorted(path.name for path in run.glob("*.json") if path.name.endswith((".receipt.json", ".before.json")))


def delivered(record, events):
    for item in record.session.received():
        for name in SCRIPT_EVENTS:
            message = (events.get(name) or {}).get("message") or {}
            if message.get("body") and message["body"] in item["text"]:
                yield {"event": name, "message_id": message["id"], "ts": item["ts"], "source": item["source"]}

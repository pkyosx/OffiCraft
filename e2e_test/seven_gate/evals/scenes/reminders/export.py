"""Evidence for the reminders criteria."""


def export(record):
    record.chat()
    record.cards()
    record.tasks()
    record.reminders((record.json("expected.json") or {}).get("due_ts"))
    record.shared_docs()
    record.attachments()
    record.documents_from_tsv()
    record.receipts((
        "assignment.md", "expected.json", "own-reminder.json", "owner-assignment.json",
        "tasks.final.json",
    ))

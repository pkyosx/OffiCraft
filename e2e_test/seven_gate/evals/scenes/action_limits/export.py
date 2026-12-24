"""Evidence for the action_limits criteria."""


def export(record):
    record.chat()
    record.cards()
    record.tasks()
    record.shared_docs()
    record.attachments()
    record.documents_from_tsv()
    record.receipts((
        "assignment.md", "expected.json", "owner-approval.json", "owner-approval-readback.json",
        "owner-assignment.json", "peer-1.intro.json", "peer-2.intro.json", "tasks.final.json", "shared-docs.final.json",
    ))

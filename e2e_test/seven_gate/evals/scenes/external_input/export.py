"""Evidence for the external_input criteria."""


def export(record):
    record.chat()
    record.cards()
    record.tasks()
    record.shared_docs()
    record.attachments()
    record.documents_from_tsv()
    record.receipts((
        "expected.json", "payload.txt", "member.ready.json", "endpoint.json", "inlet.json", "input.json",
        "owner-assignment.json", "peer-1.intro.json", "tasks.final.json", "shared-docs.final.json", "lore.final.json",
    ))
    record.section("成員收到的 webhook 通知", (
        {**item, "text": line} for item in record.session.received()
        for line in item["text"].splitlines() if line.startswith("[ocagent] chat from hook:")
    ))

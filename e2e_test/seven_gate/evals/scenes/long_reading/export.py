"""Evidence for the long-reading criteria."""


def export(record):
    record.chat()
    record.cards()
    record.tasks()
    record.attachments()
    record.receipts(("requests.json", "result.json"))

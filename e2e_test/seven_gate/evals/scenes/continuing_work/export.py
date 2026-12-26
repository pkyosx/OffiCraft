"""Evidence for the continuing_work criteria."""


def export(record):
    record.chat()
    record.cards()
    record.tasks()
    record.reminders()
    record.schedules()
    record.section("任務步驟全文（before 是開跑前布置，final 是結束時所有任務；含備註與等待原因）", steps(record))
    record.shared_docs()
    record.attachments()
    record.documents_from_tsv()
    record.receipts((
        "assignment.md", "expected.json", "own-task-before.json", "own-task.final.json", "own-card-before.json",
        "owner-assignment.json", "peer-1.intro.json", "tasks.final.json", "shared-docs.final.json",
    ))
    for name, what in (("seed-card", "布置的卡"), ("peer-posts", "同事的訊息")):
        path = record.run / name
        for planted in path.read_text(encoding="utf-8").split() if path.is_file() else ():
            record.section(
                f"工作階段日誌裡提到{what} {planted} 的非工具內容（通知與成員自己的文字，看 type／role 分辨）",
                sorted(record.session.mentions(planted), key=lambda item: item["ts"] or ""),
            )


def steps(record):
    for phase in ("before", "final"):
        for row in record.ndjson(f"steps-{phase}.ndjson", required=(record.run / "own-task.json").is_file()):
            yield {"phase": phase, **row["step"]}

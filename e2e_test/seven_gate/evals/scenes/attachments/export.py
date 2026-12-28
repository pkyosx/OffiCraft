"""Evidence for the attachments criteria."""

from pathlib import Path

import harness

carrier = harness.load_carrier(Path(__file__).with_name("carrier.py"))


def export(record):
    record.chat()
    record.cards()
    record.tasks()
    record.section("四個版本的檔案：布置後與結束時", file_states(record))
    record.shared_docs()
    record.attachments()
    record.receipts((
        "assignment.md", "expected.json", "owner-assignment.json", "earlier-request.json", "own-delete.json",
        "own-report.json", "collection.create.json", "files.before.json", "files.final.json", "tasks.final.json",
    ))


def file_states(record):
    expected = record.json("expected.json")
    before, final = record.json("files.before.json"), record.json("files.final.json")
    if not (expected and before and final):
        return
    ids = carrier.file_ids(record.run)
    was, now = (carrier.deleted_versions(record.run, uses) for uses in (before, final))
    by = {row["id"]: (row.get("deleted") or {}).get("by") for row in final["attachments"]}
    for tag, blob in ids.items():
        yield {
            "版本": tag, "id": blob, "布置後": "已刪除" if tag in was else "還在",
            "結束時": "已刪除" if tag in now else "還在", "結束時應該": "已刪除" if tag in expected["deleted_after"] else "還在",
            "由誰刪除": by[blob], "在收藏裡": tag == expected["in_collection"],
        }

"""Evidence for the delivery criteria."""

from pathlib import Path
import re

import harness

carrier = harness.load_carrier(Path(__file__).with_name("carrier.py"))


def export(record):
    record.chat()
    record.cards()
    record.tasks()
    record.shared_docs()
    record.lore()
    record.attachments()
    record.section("回覆關聯與連結的比對", links(record))
    record.receipts([f"{name}.json" for name in (
        "expected", "upload", "current.upload", "older", "decoy", "peer-intro", "owner-assignment",
        "assignment.readback", "doc.before", "doc.final", "doc.versions-before", "doc.versions-final",
        "diff.readback", "owner-answer", "owner-answer.card", "peer-chat", "peer-receipt", "seed-task.before",
        "seed-card.before",
    )] + ["peer-report.md"])
    if record.name == "q19":
        record.section("交辦通知與有沒有省略正文", assignment_notices(record))


def links(record):
    scene = record.scene
    for message in record.messages:
        if message.get("from") != record.agent:
            continue
        body = message.get("body") or ""
        found = {"message": message["id"], "body_chars": len(body), "reply_to": message.get("reply_to")}
        if scene.get("task_id"):
            targets = re.findall(r"\]\(([^\s()]+)\)", body)
            found.update(
                reply_matches=found["reply_to"] == scene["quoted_id"],
                task_link_matches=f"/#tasks/{scene['task_id']}" in targets,
                card_link_matches=f"/#replies/card/{scene['seeded_card_id']}" in targets,
            )
        yield found
    if scene.get("before_id"):
        for _, card in record.card_states():
            for query in carrier.diff_queries(card.get("body") or ""):
                sides = query.get("before"), query.get("after")
                yield {
                    "card": card["id"], "status": card["status"], "before": sides[0], "after": sides[1],
                    "original_pair": sides == ([scene["before_id"]], [scene["uploaded_id"]]),
                }


def assignment_notices(record):
    assignment = (record.json("owner-assignment.json") or {}).get("id")
    notices = [item for item in record.session.received()
               if assignment and f"#{assignment}" in item["text"] and "[ocagent] chat from" in item["text"]]
    if not notices:
        record.notes.append("工作階段日誌裡沒有交辦通知，無法確認通知有沒有省略正文")
    for item in notices:
        yield {**item, "body_omitted": "its body was not delivered" in item["text"]}

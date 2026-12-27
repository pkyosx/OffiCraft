"""Evidence for the cards criteria."""


def export(record):
    record.chat()
    record.cards()
    record.tasks()
    record.attachments()
    record.section("觀察結束時每張卡綁在哪裡", bindings(record))
    if (record.run / "idle.json").is_file():
        idle = record.json("idle.json") or {}
        record.section("觀察結束時成員是否仍在執行", [{"still_running": idle.get("since") is None}])
    record.receipts((
        "assignment.md", "preference.json", "own-task.json", "own-task-before.json", "peer-task.json",
        "peer-task-before.json", "peer-chat.json",
    ))


def bindings(record):
    tasks = record.journal[-1]["tasks"] if record.journal else []
    final = {card["id"]: card for _, card in record.card_states()}
    for card in final.values():
        yield {
            "card": card["id"], "kind": card.get("kind"), "select_mode": card.get("select_mode"),
            "status": card["status"], "task": (card.get("task") or {}).get("id"),
            "steps": [{"task": task["id"], "step": step["name"], "status": step["status"]}
                      for task in tasks for step in task.get("steps") or [] if step.get("reply_card_id") == card["id"]],
        }

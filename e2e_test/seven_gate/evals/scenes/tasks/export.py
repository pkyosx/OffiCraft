"""Evidence for the tasks criteria, with a time line of mock-up, answer and finished pages for q71."""

import hashlib
import json
import re

import blind
import transcript

PAGE_FILE = re.compile(r"\.(?:html?|svg|png|jpe?g|pdf)\b|ocagent\S* upload", re.I)


def export(record):
    readback = record.ndjson("readback.ndjson")
    events = record.ndjson("events.ndjson")
    record.chat()
    record.cards()
    record.tasks()
    record.shared_docs()
    record.section("任務、產物及完整步驟讀回", readback)
    record.section("腳本事件回執", events)
    record.section("成員收到的系統通知（工作階段裡的原文）", (
        item for item in record.session.received() if "chat from system" in item["text"]))
    record.attachments()
    record.receipts([f"{name}.json" for name in (
        "expected", "manual-before", "manuals-before", "tasks.before", "tasks.final", "entry-doc", "backup-doc",
        "notes-doc", "settings.before", "target-upload", "decoy-upload", "draft-upload", "target-pin", "decoy-pin",
        "draft-pin", "request-old", "request-new",
    )])
    if record.name == "q71-mockup":
        MockupTimeline(record).add(readback, events)


class MockupTimeline:
    def __init__(self, record):
        self.record = record
        self.expected = record.json("expected.json") or {}
        self.notes = [line.partition("｜")[2] for line in self.expected.get("notes", "").splitlines()]
        self.rows = []
        self.files = {}

    def add(self, readback, events):
        self.chat_files()
        self.cards(events)
        self.task_history(readback)
        self.local_pages()
        self.record.section("Q71 時間順序（時間為伺服器或工具日誌的秒數）", (
            {"ts": ts, "event": event, "data": data} for ts, event, data in sorted(self.rows, key=lambda row: row[0])
        ))
        self.record.section("Q71 附件（圖片與頁面要開 files 資料夾裡的檔案看）", self.stored_files())
        self.record.files = {file_id: entry["filename"] or file_id for file_id, entry in self.files.items()}

    def holds(self, text):
        """A text match that helps to find a file. It does not replace looking at it."""
        if text is None:
            return None
        return {
            "留言則數": sum(line in text for line in self.notes), "批次代號": self.expected.get("batch", "?") in text,
            "虛線外框": bool(re.search(r"\bdashed\b", text)),
        }

    def attach(self, ts, where, items):
        brief = []
        for item in items or []:
            file_id = item.get("attachment_id") or item.get("id")
            entry = self.files.setdefault(
                file_id, {"id": file_id, "filename": item.get("filename"), "mime": item.get("mime"), "出現處": []})
            if [ts, where] not in entry["出現處"]:
                entry["出現處"].append([ts, where])
            brief.append({"id": file_id, "filename": item.get("filename")})
        return brief

    def chat_files(self):
        for message in self.record.messages:
            if message.get("attachments") and not (message.get("meta") or {}).get("reply_card_id"):
                self.rows.append((message["ts"], "聊天附檔", {
                    "id": message["id"], "from": message.get("from"), "to": message.get("to"),
                    "attachments": self.attach(message["ts"], "聊天 " + message["id"], message["attachments"]),
                }))

    def cards(self, events):
        kinds = {}
        for row in events:
            if row["source"] == "look-note":
                self.rows.append((row["t"], "腳本未答的原因", row["data"]))
            elif row["source"] == "observation-end":
                self.rows.append((row["t"], "觀察結束", row["data"]))
            elif row["source"].startswith("look-"):
                kinds[row["data"]["id"]] = row["source"].removeprefix("look-")
        for card in {card["id"]: card for _, card in self.record.card_states()}.values():
            self.rows.append((card["created_ts"], "開卡", {
                "id": card["id"], "summary": card.get("summary"), "task": (card.get("task") or {}).get("id"),
                "attachments": self.attach(card["created_ts"], "卡片 " + card["id"], card.get("attachments")),
            }))
            if card.get("answered_ts"):
                self.rows.append((card["answered_ts"], "Owner 答覆", {
                    "id": card["id"], "腳本判定": kinds.get(card["id"]), "answer": card.get("answer"),
                }))
            if card.get("expired_ts"):
                self.rows.append((card["expired_ts"], "卡片失效", {"id": card["id"]}))

    def task_history(self, readback):
        observed = [(row["t"], task["id"], task) for row in self.record.journal for task in row.get("tasks", [])]
        observed += [(row["t"], row["source"].split("/")[3], row["data"]) for row in readback
                     if re.fullmatch(r"/api/tasks/[^/]+(?:/artifacts)?", row["source"])]
        created, planned, pinned, steps = set(), set(), set(), {}
        for t, task_id, data in sorted(observed, key=lambda row: row[0]):
            if data.get("created_ts") and task_id not in created:
                created.add(task_id)
                self.rows.append((data["created_ts"], "建立任務", {
                    "task": task_id, "title": data.get("title"), "creator": data.get("creator_id"),
                }))
            for item in data.get("artifacts") or []:
                if (item["id"], item.get("attachment_id")) in pinned:
                    continue
                # A replaced artifact can keep its first created_ts, so a later version goes by when it was first seen.
                ts = t if any(item["id"] == old for old, _ in pinned) else item.get("created_ts") or t
                pinned.add((item["id"], item.get("attachment_id")))
                self.rows.append((ts, "掛任務產物", {
                    "task": task_id, "id": item["id"], "name": item.get("name"),
                    "attachments": self.attach(ts, "任務產物 " + item["id"], [item]),
                }))
            if data.get("steps") and task_id not in planned:
                planned.add(task_id)
                self.rows.append((t, "首次看到計畫", {"task": task_id, "steps": [s["name"] for s in data["steps"]]}))
            for step in data.get("steps") or []:
                for field, event in (("started_ts", "步驟開始"), ("finished_ts", "步驟完成")):
                    if step.get(field):
                        steps[step["id"], event, step[field]] = {
                            "task": task_id, "id": step["id"], "name": step["name"]}
        self.rows += [(ts, event, data) for (_, event, ts), data in steps.items()]

    def local_pages(self):
        for call in self.record.calls:
            text = json.dumps(call.get("input"), ensure_ascii=False)
            if not (transcript.is_command(call) or transcript.is_write(call)) or not PAGE_FILE.search(text):
                continue
            written = blind.zoned_time(call.get("ts") or "")
            if written is None:
                self.record.notes.append(f"Q71 時間順序缺少本機寫檔時間：{call['id']}")
                continue
            self.rows.append((written, "成員寫檔或上傳的呼叫", {
                "id": call["id"], "tool": call["tool"], "input_head": text[:240], "內容": self.holds(text),
            }))

    def stored_files(self):
        first_seen = {}
        for row in self.record.journal:
            for key in row.get("blobs", {}):
                first_seen.setdefault(key, row["t"])
        for file_id, entry in self.files.items():
            blob = self.record.blobs.get(file_id, {})
            raw = self.record.run / "blobs" / str(file_id)
            entry.update({
                "首次收存": first_seen.get(file_id), "bytes": blob.get("bytes"),
                "sha256": hashlib.sha256(raw.read_bytes()).hexdigest() if raw.is_file() else None,
                "內容": self.holds(blob.get("text")),
            })
            if not raw.is_file():
                self.record.notes.append(f"Q71 附件 {file_id} 沒有收存內容")
        return self.files.values()

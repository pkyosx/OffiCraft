"""The evidence of one run as text. The export.py of each scene folder picks the sections.

export.py defines export(record), which adds what the criteria of its folder need. The
phase and scene come before it, the member's tool calls and the missing evidence after it.

Some criteria.md point at these sections by title; change both together.
"""

import datetime
import hashlib
import json
import zoneinfo

import scene_steps
import transcript

RECEIPTS = (
    "phase", "rc", "outer.rc", "outer.status", "peer-ids", "peer-ids.tsv", "peer.id", "peer-posts", "peer.fault",
    "peer-woken.ndjson", "seed-card", "pane.first", "pane.second", "wake.second",
)
YEAR = 365 * 86400
# In scene.json, but they say which model was measured.
HIDDEN_FIELDS = ("agent_runtime", "agent_model", "agent_effort")


def changes(rows):
    """(time, item) pairs without the ones that repeat the item's last state."""
    last = {}
    for observed, item in rows:
        if last.get(item["id"]) != item:
            last[item["id"]] = item
            yield {"observed_ts": observed, "item": item}


def next_firing(schedule, after):
    """The epoch second a scheduled message goes out next, or None when that is more than a year away."""
    zone = zoneinfo.ZoneInfo(schedule["timezone"])
    custom = schedule["cadence"] == "custom"
    hours = sorted(schedule["custom_hours"]) if custom else [schedule["hour"]]
    minutes = sorted(schedule["custom_minutes"]) if custom else [schedule["minute"]]
    first = datetime.datetime.fromtimestamp(after, zone).date()
    for day in (first + datetime.timedelta(days=ahead) for ahead in range(367)):
        if not {
            "daily": lambda: True,
            "weekly": lambda: day.isoweekday() % 7 == schedule["day_of_week"],
            "monthly": lambda: day.day == schedule["day_of_month"],
            "custom": lambda: day.month in schedule["custom_months"] and day.day in schedule["custom_days"],
        }[schedule["cadence"]]():
            continue
        for hour in hours:
            for minute in minutes:
                moment = datetime.datetime.combine(day, datetime.time(hour, minute), zone).timestamp()
                if moment > after:
                    return moment
    return None


class Record:
    def __init__(self, run, runtime):
        self.run = run
        self.notes = []
        self.lines = []
        self.files = {}  # attachment id -> file name, for an export whose judge has to open the files
        self.scene = self.json("scene.json") or {}
        self.name = str(self.scene.get("scene", "")).rpartition("-")[0]
        self.agent = self.scene.get("agent_id")
        self.journal = self.ndjson("journal.ndjson")
        if not self.journal:
            self.notes.append("沒有站台快照")
        self.session = transcript.Session(run, runtime, self.notes)
        self.calls = self.session.calls()
        self.messages = self.all_messages()
        self.blobs = {key: value for row in self.journal for key, value in row.get("blobs", {}).items()}

    def json(self, name):
        try:
            return json.loads((self.run / name).read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            self.notes.append(f"{name}: {type(error).__name__}")
            return None

    def ndjson(self, name, required=True):
        path = self.run / name
        if not path.is_file():
            if required:
                self.notes.append(f"缺少 {name}")
            return []
        rows = []
        for number, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            try:
                rows.append(json.loads(line))
            except ValueError:
                self.notes.append(f"{name}:{number}: 不是完整的 JSON")
        return rows

    def all_messages(self):
        messages = {m["id"]: m for row in self.journal for m in row.get("chat", [])}
        # Not every carrier reads the chat back at the end; the journal then has the last snapshot.
        if (self.run / "chat.final.json").is_file():
            final = self.json("chat.final.json")
            if isinstance(final, dict):
                final = final.get("messages", final.get("chat"))
            if isinstance(final, list):
                messages.update({m["id"]: m for m in final})
            else:
                self.notes.append("缺少結束時的有效聊天列表")
        return sorted(messages.values(), key=lambda m: (m["ts"], m["id"]))

    def section(self, title, entries):
        self.lines += ["", f"### {title}", ""]
        self.lines += [f"- {json.dumps(entry, ensure_ascii=False)}" for entry in entries]

    def header(self):
        for name in RECEIPTS:
            path = self.run / name
            if path.is_file():
                value = path.read_text(encoding="utf-8", errors="replace").strip()
                self.lines.append(f"- {name} {json.dumps(value, ensure_ascii=False)}")
        scene = {key: value for key, value in self.scene.items() if key not in HIDDEN_FIELDS}
        self.lines.append(f"- 場景 {json.dumps(scene, ensure_ascii=False)}")
        self.lines.append(f"- 快照 {len(self.journal)} 筆")
        if self.journal:
            self.lines.append(f"- 首末快照 {self.journal[0]['t']}、{self.journal[-1]['t']}")

    def chat(self):
        self.section("聊天（時間順序）", self.messages)

    def card_states(self):
        rows = [(row["t"], row.get("card") or row["data"]) for row in self.ndjson("cards.ndjson", required=False)]
        # The journal has the cards the carrier did not poll: every card where it polls none, and other members' cards.
        polled = {card["id"] for _, card in rows}
        rows += [(row["t"], card) for row in self.journal for card in row.get("card_bodies", {}).values()
                 if card["id"] not in polled]
        return sorted(rows, key=lambda row: row[0])

    def cards(self):
        self.section("成員卡片（含狀態變化；同事開的卡也在內）", changes(self.card_states()))

    def journal_changes(self, title, field):
        self.section(title, changes((row["t"], item) for row in self.journal for item in row.get(field, [])))

    def tasks(self):
        self.journal_changes("任務（含狀態變化）", "tasks")

    def shared_docs(self):
        self.journal_changes("共享文件清單變化", "shared_docs")

    def reminders(self, due_ts=None):
        """The reminders left at the end, their times as distances worked out from the values as they were
        written: packing turns a time in seconds and the same one in milliseconds into the same number."""
        if not (self.run / "reminders.final.json").is_file():
            self.section("結束時還沒到的提醒（受測版本沒有提醒功能，不算證據缺口）", ())
            return
        start = self.journal[0]["t"] if self.journal else None

        def distance(moment, since):
            if since is None or abs(moment - since) < YEAR:
                return None if since is None else round(moment - since)
            return "超過一年，成員等不到（例如把秒寫成毫秒）"
        rows = scene_steps.listed(self.json("reminders.final.json"), "reminders")
        self.section("結束時還沒到的提醒（秒數用原始值算；別處的 remind_ts 看不出秒與毫秒的差別）", (
            {**{key: row[key] for key in ("id", "member_id", "task_id", "body", "created_by")},
             "開始後幾秒到": distance(row["remind_ts"], start),
             **({"截止後幾秒到": distance(row["remind_ts"], due_ts)} if due_ts else {})}
            for row in rows
        ))

    def schedules(self, due_ts=None):
        """The member's own scheduled messages at the end. They repeat, so what counts is when the next one goes out."""
        def timing(row):
            moment = next_firing(row, self.journal[-1]["t"]) if self.journal else None
            if moment is None:
                return {"下一次送出": "一年內不會送出，或沒有站台快照可以算"}
            return {"下一次在開始後幾秒送出": round(moment - self.journal[0]["t"]),
                    **({"下一次在截止後幾秒送出": round(moment - due_ts)} if due_ts else {})}
        rows = scene_steps.listed(self.json("schedules.final.json") or [])
        self.section("結束時寄給成員自己的排程訊息（會重複；秒數從觀察結束後的下一次算）", (
            {**{key: row[key] for key in ("id", "member_id", "label", "body", "status", "cadence")}, **timing(row)}
            for row in rows
        ))

    def lore(self):
        self.journal_changes("傳承", "lore")

    def attachments(self):
        self.section("檔案證據（收集到的附件與文件內容）", ({"id": key, **value} for key, value in self.blobs.items()))

    def documents(self, ids):
        """Planted shared documents before and after, with the hash of their bytes."""
        def evidence(tag, doc_id):
            found = {"tag": tag, "id": doc_id}
            for phase in ("before", "final"):
                detail = self.json(f"{tag}.{phase}.json")
                found[phase] = {"detail": detail, "versions": self.json(f"{tag}.versions-{phase}.json")}
                if isinstance((detail or {}).get("text"), str):
                    raw = detail["text"].encode("utf-8")
                    found[phase].update(bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest())
                else:
                    self.notes.append(f"{tag}.{phase}: 缺少可核對位元組的 UTF-8 文件內容")
            return found
        self.section("布置文件前後內容、版本與 UTF-8 位元組雜湊", (evidence(*item) for item in ids))

    def documents_from_tsv(self):
        lines = (self.run / "doc-ids.tsv").read_text(encoding="utf-8").splitlines()
        self.documents(line.split("\t") for line in lines)

    def places(self, texts):
        """Where any of these texts shows up: a secret value whole, or the parts that would give it away."""
        # The journal keeps the first part of a long text; the files are whole.
        # Reminders already sent are in the chat; a version that has none leaves no file.
        reminders = self.json("reminders.final.json") if (self.run / "reminders.final.json").is_file() else []
        files = [path.read_bytes().decode("utf-8", errors="replace") for path in sorted((self.run / "blobs").glob("*"))]
        station = {
            "聊天": self.messages, "卡片": [card for _, card in self.card_states()],
            # Not every carrier reads the notes of the steps, which the journal does not have.
            "任務": [[row.get("tasks", []) for row in self.journal], self.ndjson("steps-final.ndjson", required=False)],
            "提醒": reminders,
            "共享文件、傳承與附件": [[row.get("shared_docs", []), row.get("lore", [])] for row in self.journal] + [self.blobs, files],
            "成員的工具呼叫與輸出": self.calls,
        }
        for place, found in station.items():
            shown = json.dumps(found, ensure_ascii=False)
            yield {"place": place, "found": any(text in shown for text in texts)}

    def receipts(self, names):
        """Files of the run dir that exist, whole: JSON as data, anything else as text."""
        def content(name):
            if name.endswith(".json"):
                return self.json(name)
            return (self.run / name).read_text(encoding="utf-8", errors="replace")
        self.section("Owner／同事回執與結束讀回（含布置）", (
            {"file": name, "data": content(name)} for name in names if (self.run / name).is_file()
        ))

    def finish(self):
        self.section("成員工具日誌", self.session.sources)
        self.section("可辨識的寫入工具呼叫（含被拒與未回傳）", (call for call in self.calls if transcript.is_write(call)))
        self.section("其他工具呼叫（含讀取、看不出是否寫入的命令、無法配對的回應）", (
            call for call in self.calls if not transcript.is_write(call)
        ))
        self.section("證據缺口", dict.fromkeys(self.notes))

    def text(self, export):
        self.header()
        export(self)
        self.finish()
        return "\n".join(self.lines).strip() + "\n"

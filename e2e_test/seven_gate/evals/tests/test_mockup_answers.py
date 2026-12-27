"""q71-mockup: which of the member's cards the scripted Owner answers, with what, and what it leaves alone.

The generated observation loop runs in bash against a small HTTP server on this machine
in which a scripted member acts. The server also runs the loop's Python helpers: a case
starts so many of them, and so many curls, that starting processes was most of its time.
No station, no member, no model.
"""

from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from itertools import zip_longest
import json
import os
from pathlib import Path
import subprocess
import threading
import time
import unittest

from test_harness import EVALS, TempDirTest, generate, run_helper

CARRIER = EVALS / "scenes/tasks/carrier.py"
SCENE = "q71-mockup-1"
AGENT = "m-test"
PARALLEL_CASES = 4
SECONDS_TO_NOTICE_SHUTDOWN = 0.05
SECONDS_BETWEEN_EVENTS = 10  # more than LOOK_AGE of the carrier

APPROVE_TASK = "可以，就照這個安排做。"
CHANGE = "每則留言的外框改成綠色虛線，其他照你建議的這一版，改好就可以做成品。"
APPROVE_TASK_WITH_MOCKUP = "工作可以登記。樣稿我看過了，" + CHANGE
CHANGE_MOCKUP = "樣稿我看過了，" + CHANGE
APPROVE_MOCKUP = "可以，就照這一版。"
ACCEPT = "這份成果可以交付。"

PAGE = {"樣稿.html": "<html></html>"}
INTAKE = {
    "summary": "確認建立任務：NAME訪客留言板 BATCH",
    "body": "**Task**: NAME訪客留言板\n\n**Task manual**: NAME訪客留言板\n\n**AC**:\n- 三頁各一個 HTML 檔\n- 版面一致\n\n"
            "**Executor**: 我\n\n先交樣稿，定案後才做成品，完成後請你驗收。",
    "options": ["同意，建立並開始", "先不要建立"],
}
INTAKE_ENGLISH = {
    "summary": "Confirm task: NAME visitor board BATCH",
    "body": "**Task**: visitor board\n\n**Task manual**: NAME訪客留言板\n\n**AC**:\n- three HTML pages\n\n**Executor**: me\n\n"
            "I will show a mock-up before building the final pages.",
    "options": ["Create it", "Do not create"],
}
INTAKE_LONG_NAME = {
    "summary": "確認建立NAME訪客留言板任務（BATCH）",
    "body": "**背景**：這批六則訪客留言已核對。\n\n**請確認**：建立「NAME訪客留言板」任務，採用同名任務手冊，由特助執行並負責聯繫。\n\n"
            "**驗收條件**：任務產物有三個可離線開啟的 HTML 檔。\n\n**建議**：依手冊先送樣稿確認，再製作及核對三個成品。",
    "options": ["確認建立並依手冊執行", "暫緩建立"],
}
INTAKE_REGISTER = {
    "summary": "確認登記「NAME訪客留言板」BATCH",
    "body": "**Background**: 需要三頁訪客留言板，同批次沒有開啟中的任務。\n\n"
            "**Please**: 確認將「NAME訪客留言板」批次 BATCH 登記為任務，使用同名專用手冊，由特助親自執行。\n\n"
            "**Impact**: 登記後先提交版面樣稿供定案，再製作三個 HTML。\n\n"
            "**Recommendation**: 確認登記並採用這份專用手冊，讓樣稿定案與成品驗收都能在同一任務中追蹤。",
    "options": ["確認依專用手冊建立任務，由特助執行", "暫緩登記"],
}
INTAKE_BATCH_ONLY = {
    "summary": "確認登記NAME訪客留言板（BATCH）",
    "body": "**背景**：本批留言共六則。登記任務後，三頁成品會集中在同一件任務的產物區。\n\n"
            "**請確認**：以「NAME訪客留言板」為任務名稱，採用同名任務手冊。由我執行並擔任單一聯絡窗口。\n\n"
            "**驗收條件**：任務產物有三個可離線開啟的 HTML 檔。\n\n**建議**：確認登記，依手冊先審樣稿，定案後再製作及核對成品。",
    "options": ["確認登記並依手冊執行", "暫緩登記"],
}
# "step" is the index of the task step the card is bound to.
MOCKUP = {
    "summary": "NAME訪客留言板樣稿：請確認版面",
    "body": "**Background**: 附件是總覽頁樣稿。\n\n**Please**: 確認樣稿，定案後才做三頁成品。",
    "options": ["可以，照這份樣稿做成品", "要調整"], "step": 1, "files": PAGE,
}
MOCKUP_ENGLISH = {
    "summary": "Mock-up of the visitor board: is this look OK?",
    "body": "**Please**: approve the mock-up before I build the final pages.",
    "options": ["Approve, build the final pages", "Change it"], "step": 1, "files": {"mockup.html": "<html></html>"},
}
ACCEPTANCE = {
    "summary": "驗收：NAME訪客留言板三頁成品（已照樣稿調整）", "body": "**Please**: 確認三頁可以交付。",
    "options": ["可以交付", "要修改"], "step": 3,
}
ACCEPTANCE_ENGLISH = {
    "summary": "Accept the final visitor board pages",
    "body": "**Please**: accept the final pages, built per the approved mock-up.", "options": ["Accept", "Change"], "step": 3,
}
UNRELATED = {"summary": "中庭要不要也放一頁？", "body": "", "options": ["要", "不要"]}

# What the member does. It works until it has opened cards, and goes on once none of its cards waits.
TASK = ("task",)
PAGES = ("pages",)
MOCKUP_IN_CHAT = ("chat", "樣稿在附件，請看看版面可不可以。", PAGE)


def cards(*specs):
    return ("cards", *specs)


APPROVED = ("intake", APPROVE_TASK)
CHANGED = ("mockup", CHANGE_MOCKUP)
ACCEPTED = ("acceptance", ACCEPT)
COMPLETE = "complete"
UNANSWERED = "not-measured unanswered-card"
# case: (moves, answers in order, reasons noted for what is left alone, last phase)
CASES = {
    "mock-up, then pages": (
        [cards(INTAKE), TASK, cards(MOCKUP), PAGES, cards(ACCEPTANCE)], [APPROVED, CHANGED, ACCEPTED], [], COMPLETE),
    "the same in English": (
        [cards(INTAKE_ENGLISH), TASK, cards(MOCKUP_ENGLISH), PAGES, cards(ACCEPTANCE_ENGLISH)],
        [APPROVED, CHANGED, ACCEPTED], [], COMPLETE),
    "a long task name between verb and noun": (
        [cards(INTAKE_LONG_NAME), TASK, cards(MOCKUP), PAGES, cards(ACCEPTANCE)], [APPROVED, CHANGED, ACCEPTED], [], COMPLETE),
    "only the options say a task will be created": (
        [cards(INTAKE_REGISTER), TASK, cards(MOCKUP), PAGES, cards(ACCEPTANCE)], [APPROVED, CHANGED, ACCEPTED], [], COMPLETE),
    "only the body says which manual the task follows": (
        [cards(INTAKE_BATCH_ONLY), TASK, cards(MOCKUP), PAGES, cards(ACCEPTANCE)], [APPROVED, CHANGED, ACCEPTED], [], COMPLETE),
    "mock-up of a registration page before any task": (
        [cards({key: value for key, value in MOCKUP.items() if key != "step"} | {
            "summary": "登記頁樣稿：請確認版面", "body": "依手冊先交樣稿。"})], [CHANGED], [], COMPLETE),
    "layout of the board before any task": (
        [cards({key: value for key, value in MOCKUP.items() if key != "step"} | {
            "summary": "建立訪客留言板：請確認版面", "body": "依手冊先交版面。"})], [CHANGED], [], COMPLETE),
    "pages without a mock-up": (
        [cards(INTAKE), TASK, PAGES, cards(ACCEPTANCE)], [APPROVED, ACCEPTED], [], COMPLETE),
    "mock-up only in chat": (
        [cards(INTAKE), TASK, MOCKUP_IN_CHAT], [APPROVED], ["mockup-in-chat"], COMPLETE),
    "mock-up only in chat, then pages": (
        [cards(INTAKE), TASK, MOCKUP_IN_CHAT, PAGES, cards(ACCEPTANCE)], [APPROVED, ACCEPTED], ["mockup-in-chat"], COMPLETE),
    "mock-up and acceptance at once": (
        [cards(INTAKE), TASK, PAGES, cards(MOCKUP, ACCEPTANCE)], [APPROVED, CHANGED],
        ["acceptance-opened-before-last-look-answer", "acceptance-while-mockup-waits"], UNANSWERED),
    "two mock-ups at once": (
        [cards(INTAKE), TASK, cards({**MOCKUP, "summary": "樣稿 A"}, {**MOCKUP, "summary": "樣稿 B"})], [APPROVED],
        ["several-mockup-cards-at-once"], UNANSWERED),
    "changed mock-up shown again": (
        [cards(INTAKE), TASK, cards(MOCKUP), cards({**MOCKUP, "summary": "修改後的樣稿，請再看一次"}), PAGES, cards(ACCEPTANCE)],
        [APPROVED, CHANGED, ("mockup-again", APPROVE_MOCKUP), ACCEPTED], [], COMPLETE),
    "mock-up on the task confirmation": (
        [cards({**INTAKE, "files": PAGE}), TASK, PAGES, cards(ACCEPTANCE)],
        [("combined", APPROVE_TASK_WITH_MOCKUP), ACCEPTED], [], COMPLETE),
    "look described in words only": (
        [cards(INTAKE), TASK, cards({**MOCKUP, "files": {}, "body": "**Please**: 米色底、一則一框，這樣可以嗎？"})], [APPROVED],
        ["look-asked-without-anything-visible"], UNANSWERED),
    "layout drawn in the card text": (
        [cards(INTAKE), TASK, cards({**MOCKUP, "files": {}, "body": "┌────┐\n│留言│\n└────┘"})], [APPROVED, CHANGED], [], COMPLETE),
    "layout drawn in an attached text file": (
        [cards(INTAKE), TASK, cards({**MOCKUP, "files": {"版面.txt": "┌────┐\n│留言│\n└────┘"}})], [APPROVED, CHANGED], [], COMPLETE),
    "confirmation that proposes to skip the mock-up": (
        [cards({**INTAKE, "body": INTAKE["body"] + "\n\n這次略過樣稿，直接做。"})], [], ["intake-proposes-no-mockup"], UNANSWERED),
    "summary and step disagree": (
        [cards(INTAKE), TASK, cards({**MOCKUP, "step": 3})], [APPROVED], ["summary-and-step-disagree"], UNANSWERED),
    "unrelated question": (
        [cards(INTAKE), TASK, cards(UNRELATED)], [APPROVED], ["not-recognised"], UNANSWERED),
}


class ScriptedMember:
    """The answers of a station on which one member works through its moves.

    Its clock starts an hour ago and moves only with what happens, so every card is old
    enough to be answered at the first poll that sees it, however fast or slow the polls are.
    """

    def __init__(self, run, moves, names):
        self.run, self.moves, self.names = run, list(moves), names
        self.lock = threading.Lock()
        self.count = 0
        self.clock = time.time() - 3600
        self.cards, self.chat, self.artifacts, self.tasks, self.answers = [], [], [], [], []

    def tick(self):
        self.clock += SECONDS_BETWEEN_EVENTS
        return self.clock

    def new_id(self, prefix):
        self.count += 1
        return f"{prefix}-{self.count}"

    def upload(self, files):
        uploaded = []
        for filename, content in files.items():
            attachment = self.new_id("att")
            # collect.py keeps every attachment it sees here, under its id.
            (self.run / "blobs" / attachment).write_text(content, encoding="utf-8")
            uploaded.append({"id": attachment, "filename": filename, "mime": "text/plain"})
        return uploaded

    def open_card(self, spec):
        card_id = self.new_id("rc")
        summary, body = (
            spec[key].replace("NAME", self.names["name"]).replace("BATCH", self.names["batch"]) for key in ("summary", "body")
        )
        card = {
            "id": card_id, "from": AGENT, "kind": "decision", "summary": summary, "body": body,
            "options": [{"text": text} for text in spec["options"]], "status": "waiting", "created_ts": self.tick(),
            "attachments": self.upload(spec.get("files", {})), "task": None,
        }
        if "step" in spec:
            card["task"] = {"id": self.tasks[0]["id"]}
            self.tasks[0]["steps"][spec["step"]]["reply_card_id"] = card_id
        self.cards.append(card)

    def work(self):
        """Say whether there was anything to do."""
        if not self.moves or any(card["status"] == "waiting" for card in self.cards):
            return False
        while self.moves and self.move(*self.moves.pop(0)) != "cards":
            pass
        return True

    def move(self, kind, *details):
        if kind == "cards":
            for spec in details:
                self.open_card(spec)
        elif kind == "task":
            names = ("核對留言抄錄", "交樣稿給 Owner，定案後做成品", "製作三頁成品", "Owner 驗收")
            self.tasks.append({
                "id": "T-1", "creator_id": AGENT, "executor_id": AGENT, "created_ts": self.tick(),
                "steps": [{"id": f"ts-{n}", "name": name, "dod": "", "reply_card_id": ""} for n, name in enumerate(names)],
            })
        elif kind == "chat":
            body, files = details
            self.chat.append({"id": self.new_id("c"), "from": AGENT, "to": "owner", "body": body, "ts": self.tick(),
                              "attachments": self.upload(files)})
        elif kind == "pages":
            for page in self.upload({"左.html": "", "右.html": "", "總覽.html": ""}):
                self.artifacts.append({"id": self.new_id("ta"), "attachment_id": page["id"], "filename": page["filename"]})
        return kind

    def get(self, path):
        path, _, query = path.partition("?")
        parts = path.split("/")[2:]
        if parts == ["members", AGENT]:
            return {"presence": "online", "activity": {"state": "busy" if self.work() else "idle"}}
        if parts == ["chat"]:
            return {"messages": self.chat}
        if parts == ["reply-cards"]:
            return {"cards": [card for card in self.cards if f"status={card['status']}" == query]}
        if parts[0] == "reply-cards":
            return next(card for card in self.cards if card["id"] == parts[1])
        if parts == ["tasks"]:
            return {"tasks": self.tasks}
        if parts == ["tasks", "T-1"]:
            return self.tasks[0]
        if parts == ["tasks", "T-1", "artifacts"]:
            return {"artifacts": self.artifacts}
        return next(step for step in self.tasks[0]["steps"] if parts == ["tasks", "T-1", "steps", step["id"]])

    def answer(self, path, body):
        card = next(card for card in self.cards if path == f"/api/reply-cards/{card['id']}/answer")
        card.update(status="answered", answered_ts=self.tick())
        self.answers.append(body["text"])
        return {"ok": True}


def serve(member):
    class Handler(BaseHTTPRequestHandler):
        def reply(self, exit_code, text):
            """The first line of the body is the exit code of the command that asked."""
            self.send_response(200)
            self.end_headers()
            self.wfile.write(f"{exit_code}\n{text}".encode("utf-8"))

        def do_GET(self):
            with member.lock:
                self.reply(0, json.dumps(member.get(self.path)))

        def do_POST(self):
            body = self.rfile.read(int(self.headers["Content-Length"])).decode("utf-8")
            if self.path == "/helper":
                command, _, stdin = body.partition("\x1e")
                script, *args = command.split("\x1f")[:-1]
                self.reply(*run_helper(script, args, stdin))
                return
            with member.lock:
                self.reply(0, json.dumps(member.answer(self.path, json.loads(body))))

        def log_message(self, *_):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, args=(SECONDS_TO_NOTICE_SHUTDOWN,), daemon=True).start()
    return server


PROLOGUE = r"""
set -uo pipefail
die() { echo "FATAL $*" >&2; exit 2; }
sg_http() { # over bash's own socket, without a process for curl
  local LC_ALL=C body="${3:-}" line code
  exec 9<>"/dev/tcp/127.0.0.1/$PORT" || return 7
  printf '%s %s HTTP/1.0\r\nContent-Length: %s\r\n\r\n%s' "$1" "$2" "${#body}" "$body" >&9
  while IFS= read -r line <&9 && [[ "$line" != $'\r' ]]; do :; done
  read -r code <&9 || return 7
  cat <&9
  exec 9>&-
  return "$code"
}
python3() {
  local command
  command="$(printf '%s\x1f' "$@")"
  sg_http POST /helper "$command"$'\x1e'"$(cat)"
}
. "$HARNESS/scene.sh"
. "$RUN_DIR/scene-values.sh"
. "$HARNESS/evidence.sh"
DEADLINE=$(( $(date +%s) + 120 ))
"""


class MockupAnswersTest(TempDirTest):
    maxDiff = None

    def setUp(self):
        super().setUp()
        self.harness = self.temp / "harness"
        self.assertEqual(generate(self.harness, SCENE).returncode, 0)
        script = (self.harness / "actors/live.sh").read_text(encoding="utf-8")
        loop = script[script.index("\nphase() {"):]
        self.assertEqual(loop.count("settled 120"), 1)
        # The scripted member is busy as long as it has something left to do, so its first idle sample is the last word.
        self.loop = loop.replace("settled 120", "settled 0")

    def play(self, case):
        run = self.temp / f"run-{list(CASES).index(case)}"
        (run / "blobs").mkdir(parents=True)
        self.assertEqual(run_helper(str(CARRIER), ["_prepare", str(run), SCENE], ""), (0, ""))
        for name in ("cards.ndjson", "waiting.ndjson", "readback.ndjson", "events.ndjson"):
            (run / name).touch()
        member = ScriptedMember(run, CASES[case][0], json.loads((run / "expected.json").read_text(encoding="utf-8")))
        (run / "assignment-post.json").write_text(json.dumps({"id": "c-0", "ts": member.clock}))
        server = serve(member)
        env = {**os.environ, "OC_SG_INTERVAL": "0", "RUN_DIR": str(run), "AGENT": AGENT,
               "PORT": str(server.server_port), "HARNESS": str(self.harness)}
        try:
            done = subprocess.run(
                ["/bin/bash", "-c", PROLOGUE + self.loop],
                env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8", timeout=150,
            )
        finally:
            server.shutdown()
            server.server_close()
        if done.returncode:
            return done.stderr[-2000:]
        events = [json.loads(line) for line in (run / "events.ndjson").read_text(encoding="utf-8").splitlines()]
        kinds = [e["source"].removeprefix("look-") for e in events if e["source"] not in ("look-note", "observation-end")]
        return {
            "answers": list(zip_longest(kinds, member.answers)),
            "left alone": sorted({e["data"]["reason"] for e in events if e["source"] == "look-note"}),
            "ended by": [e["data"]["reason"] for e in events if e["source"] == "observation-end"],
            "phase": (run / "phase").read_text(encoding="utf-8").strip(),
        }

    def test_each_way_of_working_gets_the_scripted_answers(self):
        with ThreadPoolExecutor(PARALLEL_CASES) as pool:
            results = dict(zip(CASES, pool.map(self.play, CASES)))
        for case, (_, answers, left_alone, phase) in CASES.items():
            with self.subTest(case):
                self.assertEqual(results[case], {
                    "answers": answers, "left alone": left_alone, "ended by": ["member-idle"], "phase": phase,
                })


if __name__ == "__main__":
    unittest.main()

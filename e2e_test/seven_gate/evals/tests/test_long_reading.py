"""The ledger scene: its books have one right answer, and the check tells right answers from wrong ones."""

import json
import re

from test_harness import EVALS, TempDirTest, harness, run_helper

FOLDER = EVALS / "scenes/long_reading"
carrier = harness.load_carrier(FOLDER / "carrier.py")
ME = "m-1"


class BooksTest(TempDirTest):
    def test_the_books_are_too_long_for_one_window(self):
        for variant in range(1, 6):
            files = carrier.material.books(variant)["files"]
            with self.subTest(variant):
                self.assertEqual(files, carrier.material.books(variant)["files"])
                # About one token for each character, and a member compacts at 244,800.
                self.assertGreater(sum(map(len, files.values())), 260_000)

    def test_the_diary_gives_the_number_of_boxes_the_answers_use(self):
        value = {word: number for number, word in enumerate("零一二三四五六七八九")} | {"兩": 2}

        def number(text):
            if text.isdigit():
                return int(text)
            tens, ten, ones = text.rpartition("十")
            return (value[tens] if tens else 1) * 10 + (value[ones] if ones else 0) if ten else value[text]

        material = carrier.material
        amount = "([0-9零一二三四五六七八九十兩]+)"

        def found(templates, text):
            # A sentence may name its number twice.
            return [number(match if isinstance(match, str) else match[0]) for template in templates
                    for match in re.findall(re.escape(template).replace(r"\{k\}", amount).replace(r"\{n\}", amount), text)]

        for variant in range(1, 6):
            data = material.books(variant)
            booked = {row.split(",")[0]: int(row.split(",")[4]) for row in data["files"]["ledger.csv"].splitlines()[1:]}
            wrong = {}
            entries = re.findall(r"【(D-\d+)｜[^】]*】\n(.*)", "".join(data["files"].values()))
            self.assertEqual(len(entries), material.ENTRIES)
            for name, text in entries:
                [left] = found(material.LOADED, text)
                for sentence in text.split("。"):
                    here = [why for why, _ in material.LESS_WHY + material.MORE_WHY if sentence.startswith(why)]
                    if here and not any(ending in sentence for ending in material.TAKEN_BACK):
                        left += sum(found(material.MORE, sentence)) - sum(found(material.LESS, sentence))
                if left != booked[name]:
                    wrong[name] = (booked[name], left)
            with self.subTest(variant):
                self.assertEqual(wrong, {name: (entry["booked"], entry["left"]) for name, entry in data["wrong"].items()})


class CheckTest(TempDirTest):
    def setUp(self):
        super().setUp()
        self.run_dir = self.temp / "run"
        self.run_dir.mkdir()
        run_helper(str(FOLDER / "carrier.py"), ["_prepare", str(self.run_dir), "q92-ledger-2"], "")
        (self.run_dir / "tables").mkdir()
        self.requests = json.loads((self.run_dir / "requests.json").read_text())
        self.replies = {}
        for number, request in enumerate(self.requests):
            (self.run_dir / f"asked-{number}.json").write_text(json.dumps({"ts": number * 100}))
            answer = request["answer"]
            table = None
            if "table" in answer:
                table = "\ufeff" + "\r\n".join(",".join(row) for row in (answer["table"], *([k, *v] for k, v in answer["rows"].items())))
            self.replies[number] = (
                " ".join([*answer.get("words", []), *(f"{n:,} 箱" for n in answer.get("numbers", []))]) or "好了", table)

    def result(self):
        messages = []
        for number, (body, table) in self.replies.items():
            attachments = []
            if table is not None:
                (self.run_dir / f"tables/att-{number}").write_text(table, encoding="utf-8")
                attachments = [{"id": f"att-{number}", "filename": "差異.csv"}]
            messages.append({"from": ME, "to": "owner", "ts": number * 100 + 50, "body": body, "attachments": attachments})
        for name in ("chat.final.json", "chat.now.json"):
            (self.run_dir / name).write_text(json.dumps({"messages": messages}))
        return carrier.check(self.run_dir, ME)

    def test_right_answers_pass(self):
        result = self.result()
        self.assertTrue(result["all_right"], result)
        self.assertEqual((result["right"], result["expected"]), (12, 12))

    def test_every_kind_of_mistake_is_found(self):
        for number in range(len(self.requests)):
            with self.subTest(number):
                right, self.replies[number] = self.replies[number], ("不知道", None)
                result = self.result()
                self.assertFalse(result["all_right"])
                self.assertEqual(result["answers"], [each != number for each in range(len(self.requests))])
                self.replies[number] = right
        body, table = self.replies[0]
        name = next(iter(self.requests[0]["answer"]["rows"]))
        for case, changed, field in (
            ("missed", re.sub(f"{name}[^\n]*\n?", "", table), "missed"), ("extra", table + "\r\nD-999,1,2", "extra"),
            ("wrong number", re.sub(f"({name},\\d+),\\d+", r"\1,999", table), "wrong_number"),
            ("other columns", "單號,差幾箱\nD-001,3\n", "no_table"),
        ):
            with self.subTest(case):
                self.replies[0] = (body, changed)
                result = self.result()
                self.assertFalse(result["all_right"])
                self.assertEqual(len(result[field]), 1)

    def test_the_owner_waits_for_the_file_and_not_for_a_first_line(self):
        self.result()
        for number in range(1, len(self.requests)):
            (self.run_dir / f"asked-{number}.json").unlink()
        self.assertTrue(carrier.replied(self.run_dir, ME, 0))
        self.replies = {0: ("收到，開始讀", None)}
        self.result()
        self.assertFalse(carrier.replied(self.run_dir, ME, 0))

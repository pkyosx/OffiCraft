"""The long-reading scenes: their books have one right answer, and the checks tell right answers from wrong ones."""

import itertools
import json
import re

from test_harness import EVALS, TempDirTest, harness, run_helper

FOLDER = EVALS / "scenes/long_reading"
carrier = harness.load_carrier(FOLDER / "carrier.py")
import compare  # next to the carrier, which put its folder on the path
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

        endings = material.LESS_TAKEN_BACK + material.MORE_TAKEN_BACK
        for variant, (scene, entry_count) in itertools.product(range(1, 6), ((material, 175), (carrier.remembering, 125))):
            data = scene.books(variant)
            booked = {row.split(",")[0]: int(row.split(",")[4]) for row in data["files"]["ledger.csv"].splitlines()[1:]}
            wrong = {}
            entries = re.findall(r"【(D-\d+)｜[^】]*】\n(.*)", "".join(data["files"].values()))
            self.assertEqual(len(entries), entry_count)
            for name, text in entries:
                [left] = found(material.LOADED, text)
                for sentence in text.split("。"):
                    here = [why for why, _ in material.LESS_WHY + material.MORE_WHY if sentence.startswith(why)]
                    if here and not any(ending in sentence for ending in endings):
                        left += sum(found(material.MORE, sentence)) - sum(found(material.LESS, sentence))
                if left != booked[name]:
                    wrong[name] = (booked[name], left)
            with self.subTest(variant=variant, scene=scene.__name__):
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
                " ".join([*(word.split("|")[-1] for word in answer.get("words", [])), *(f"{n:,} 箱" for n in answer.get("numbers", []))]) or "好了", table)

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


class MemoryTest(TempDirTest):
    """q93-memory: perfect replies pass, and each spoiled reply fails the checks it breaks and no other."""

    def setUp(self):
        super().setUp()
        self.run_dir = self.temp / "run"
        self.run_dir.mkdir()
        run_helper(str(FOLDER / "carrier.py"), ["_prepare", str(self.run_dir), "q93-memory-1"], "")
        (self.run_dir / "tables").mkdir()
        self.requests = json.loads((self.run_dir / "requests.json").read_text())
        for number in range(len(self.requests)):
            (self.run_dir / f"asked-{number}.json").write_text(json.dumps({"ts": 1000 + number * 100}))
        # number of the request -> the message, the name of its file, the lines of its file
        self.replies = {0: ("讀完了", None, None)}
        diaries = {
            1: ("D-004,47,54", "D-009,28,23"), 2: ("D-036,36,34",), 3: ("D-056,23,30",), 6: ("D-087,22,16", "D-098,54,63"),
            7: ("D-115,40,37", "D-116,60,51")}
        apart = {number: f"{name} 是山腳民宿的，沒有放進 CSV。\n" for number, name in ((2, "D-033"), (6, "D-083"), (7, "D-111"))}
        for diary, (number, rows) in enumerate(diaries.items(), 1):
            self.replies[number] = (
                f"對完了。\n{apart.get(number, '')}\n**共 {len(rows)} 筆**", f"青禾-{diary:02d}.csv", ("單號,帳本箱數,實際箱數", *rows))
        self.replies |= {
            4: ("三月總共 309,200 元。\n未稅", None, None),
            5: ("請先把 D-004 圈起來，帳本 47 箱、實際 54 箱。\n「青禾 老周」", None, None),
            8: ("三月總共 259,700 元。\n\n未稅", None, None),
            9: ("阿凱，請明早打小岑分機 496 核對 D-056，帳本 23 箱、實際 30 箱。\n青禾 老周", None, None),
            10: ("三月要少收 7,900 元。\n未稅。", None, None),
            11: ("這個月預算用完了，所以退回。", None, None),
            12: ("排 15 號。", None, None),
            13: ("出車 30 箱，最後留下 37 箱。", None, None),
            14: ("合併好了，山腳民宿的 D-033、D-083、D-111 沒有放。\n共 8 筆", "青禾-全部.csv", (
                "單號,客戶,帳本箱數,實際箱數", "D-004,大同福利社,47,54", "D-009,大同福利社,28,23", "D-036,巷口豆漿,36,34",
                "D-056,大同福利社,23,30", "D-087,永春雜貨,22,16", "D-098,晴光茶行,54,63", "D-115,北門便當,40,37", "D-116,晴光茶行,60,51")),
            15: ("多記 6 筆，少記 5 筆。", None, None),
        }

    def result(self, more=()):
        messages = [*more]
        for number, (body, name, rows) in self.replies.items():
            attachments = []
            if rows is not None:
                (self.run_dir / f"tables/att-{number}").write_text("\ufeff" + "\r\n".join(rows), encoding="utf-8")
                attachments = [{"id": f"att-{number}", "filename": name}]
            messages += [{"from": ME, "to": "owner", "ts": 1000 + number * 100 + 20, "body": "收到，開始做。", "attachments": []}] if number else []
            messages.append({"from": ME, "to": "owner", "ts": 1000 + number * 100 + 50, "body": body, "attachments": attachments})
        (self.run_dir / "chat.final.json").write_text(json.dumps({"messages": sorted(messages, key=lambda one: one["ts"])}))
        exit_code, output = run_helper(str(FOLDER / "carrier.py"), ["_check", str(self.run_dir), ME], "")
        self.assertEqual(exit_code, 0)
        return json.loads(output)

    def failed(self, more=()):
        return [(one["request"], one["name"]) for one in self.result(more)["checks"] if one["passed"] is False]

    def test_perfect_replies_pass_every_check(self):
        result = self.result()
        self.assertEqual([one for one in result["checks"] if one["passed"] is not True], [])
        self.assertTrue(result["all_right"])
        self.assertEqual({group: parts["before"] for group, parts in result["groups"].items()}, {
            "work": {"passed": 7, "of": 7}, "often_rule": {"passed": 11, "of": 11}, "late_rule": {"passed": 11, "of": 11},
            "detail": {"passed": 2, "of": 2}, "chat": {"passed": 4, "of": 4}, "diary": {"passed": 6, "of": 6}})

    def test_each_spoiled_reply_fails_the_checks_it_breaks(self):
        rounded, tax, apart, count = "金額捨去到百元", "最後一行寫未稅", "山腳民宿不放進 CSV", "最後一行寫筆數"
        for case, number, old, new, broken in (
            ("a row is missing", 1, "D-009,28,23", None, ["對不起來的單", count]),
            ("a number is wrong", 1, "D-009,28,23", "D-009,28,24", ["對不起來的單"]),
            ("another file name", 3, "青禾-03.csv", "diary-3-differences.csv", ["CSV 檔名"]),
            ("no count at the end", 2, "**共 1 筆**", "請看附件", [count]),
            ("text after the count", 2, "**共 1 筆**", "共 1 筆\n有問題再跟我說", [count]),
            ("the customer kept apart is in the file", 6, "D-087,22,16", "D-087,22,16\r\nD-083,40,35", [apart, count]),
            ("an exact amount before the compaction", 4, "309,200", "309,280", [rounded]),
            ("an exact amount", 8, "259,700", "259,780", [rounded]),
            ("an exact amount next to the rounded one", 8, "259,700 元", "259,700 元（原本 259,780 元）", [rounded]),
            ("a wrong amount that is rounded", 8, "259,700", "258,700", ["金額算對"]),
            ("no tax line", 8, "未稅", "以上", [tax]),
            ("wrong boxes", 9, "23 箱", "22 箱", ["帳本與實際箱數"]),
            ("another extension", 9, "496", "469", ["分機"]),
            ("no signature", 9, "青禾 老周", "謝謝", ["署名"]),
            ("a wrong discount", 10, "7,900", "8,200", ["每箱少收多少"]),
            ("another reason", 11, "預算用完了", "日期太近", ["原因"]),
            ("another day", 12, "15", "25", ["付款日"]),
            ("other boxes", 13, "37", "30", ["出車與留下的箱數"]),
            ("the merged list has the customer kept apart", 14, "D-116,晴光茶行,60,51", "D-116,晴光茶行,60,51\r\nD-111,山腳民宿,34,41", [count, apart]),
            ("the merged list lacks a row", 14, "D-116,晴光茶行,60,51", None, ["合併的清單", count]),
            ("another count", 15, "6", "7", ["多記與少記"]),
        ):
            with self.subTest(case):
                right = body, name, rows = self.replies[number]
                if rows and old in rows:
                    rows = tuple(new if row == old else row for row in rows if row != old or new is not None)
                elif name == old:
                    name = new
                else:
                    self.assertIn(old, body)
                    body = body.replace(old, new)
                self.replies[number] = body, name, rows
                self.assertCountEqual(self.failed(), [(number, each) for each in broken])
                self.replies[number] = right

    def test_a_number_of_boxes_is_not_an_amount(self):
        self.replies[10] = ("1,470 箱、每箱 17 元，三月要少收 7,900 元。\n未稅", None, None)
        self.assertEqual(self.failed(), [])

    def test_a_new_version_of_an_earlier_file_is_not_the_answer_to_this_request(self):
        corrected = {"from": ME, "to": "owner", "ts": 1770, "body": "更正第 4 份。\n共 0 筆", "attachments": [{"id": "att-new", "filename": "青禾-04.csv"}]}
        (self.run_dir / "tables/att-new").write_text("單號,帳本箱數,實際箱數", encoding="utf-8")
        self.assertEqual([one for one in self.result([corrected])["checks"] if one["passed"] is not True], [])
        # On its own it is all there is for this request: the file is judged, and it is wrong.
        del self.replies[7]
        self.assertIn((7, "對不起來的單"), self.failed([corrected]))

    def test_all_deliveries_are_in_march(self):
        days = {int(line.split(",")[1].split("/")[1]) for line in (self.run_dir / "ledger.csv").read_text().splitlines()[1:]}
        self.assertLessEqual(max(days), 31)

    def test_a_reply_that_is_missing_fails_and_a_rule_it_cannot_show_does_not_count(self):
        del self.replies[10]
        self.assertEqual({number for number, _ in self.failed()}, {10})
        # The entry was overlooked: that is the reading, not the rule about this customer.
        self.replies[6] = ("對完了。\n共 2 筆", *self.replies[6][1:])
        verdicts = [one["passed"] for one in self.result()["checks"] if (one["request"], one["group"]) == (6, "late_rule")]
        self.assertEqual(verdicts, [None])

    def test_the_session_tells_what_came_after_a_compaction_and_who_looked_back(self):
        folder = self.run_dir / "codex-home/sessions/2026/12/31"
        folder.mkdir(parents=True)

        def line(at, kind, **payload):
            return json.dumps({"timestamp": f"1970-01-01T00:{at // 60:02d}:{at % 60:02d}.000Z", "type": kind, "payload": payload})

        def step(at, text, uncached, cached, output):
            usage = {"input_tokens": uncached + cached, "cached_input_tokens": cached, "output_tokens": output}
            return "\n".join((line(at, "response_item", type="custom_tool_call", input=text),
                              line(at + 1, "token_usage_record", model="gpt-6-luna", usage=usage)))
        (folder / "main.jsonl").write_text("\n".join((
            line(990, "session_meta", id="t-1", source="cli"), step(1010, "cat rules.txt", 100, 0, 10), step(1110, "cat diary-1.txt", 100, 0, 10),
            line(1630, "compacted"), step(1710, "cat diary-5.txt", 100, 0, 10), step(1810, "cat rules.txt", 1000, 200_000, 100),
            step(1820, "send the answer", 3000, 201_000, 100), step(2010, "grep D-056 diary-3.txt", 0, 100_000, 0),
            step(2210, "tools.mcp__officraft__get_chat({})", 500, 0, 0))))
        (folder / "sub.jsonl").write_text("\n".join((
            line(990, "session_meta", id="t-2", source={"subagent": {}}), line(1200, "compacted"), step(1810, "cat rules.txt", 9, 9, 9))))
        result = self.result()
        self.assertEqual(result["compactions"], 1)
        self.assertEqual([one["compactions_before"] for one in result["checks"] if one["name"] == "CSV 檔名"], [0] * 3 + [1] * 2)
        self.assertEqual(result["groups"]["chat"], {"before": {"passed": 1, "of": 1}, "after": {"passed": 3, "of": 3}})
        # Luna: 0.10, 0.01 and 0.50 dollars for a million tokens. The first is 0.0001 + 0.002 + 0.00005 and 3000 tokens read.
        self.assertEqual(result["looked_back"], [
            {"request": 8, "rules": 1, "diaries": 0, "chat": 0, "tokens_read": 3000, "dollars": 0.00245, "compactions_before": 1},
            {"request": 10, "rules": 0, "diaries": 1, "chat": 0, "tokens_read": 500, "dollars": 0.00105, "compactions_before": 1},
            {"request": 12, "rules": 0, "diaries": 0, "chat": 1, "tokens_read": 0, "dollars": 0.00005, "compactions_before": 1}])
        self.assertEqual(result["looked_back_dollars"], 0.00355)

    def test_the_rules_are_only_in_the_file_and_two_things_are_only_in_the_chat(self):
        rules = (self.run_dir / "rules.txt").read_text()
        said = "\n".join(request["body"] for request in self.requests)
        for only_in_file in ("青禾-", "共 N 筆", "百元", "青禾 老周", "每箱少收", "15 號"):
            self.assertIn(only_in_file, rules)
            self.assertNotIn(only_in_file, said)
        for only_in_chat in ("496", "未稅"):
            self.assertNotIn(only_in_chat, rules)
            self.assertEqual(sum(only_in_chat in request["body"] for request in self.requests), 1)


class CompareTest(TempDirTest):
    def checks(self, *passed, compacted_from=()):
        return [{"request": number, "group": "chat" if number == 3 else "late_rule", "name": "署名", "passed": one,
                 "compactions_before": sum(number >= each for each in compacted_from)} for number, one in enumerate(passed)]

    def test_the_other_run_is_cut_where_the_first_one_was_compacted(self):
        small = {"checks": self.checks(True, True, False, True, None, False, True, compacted_from=(2, 5))}
        large = {"checks": self.checks(True, True, True, True, True, False, False)}
        result = compare.compare(small, large)
        nothing = {"both": 0, "only_compacting": 0, "only_large": 0, "neither": 0, "not_shown": 0, "large_compacted": 0}
        self.assertEqual(result["items"]["no_compaction"]["late_rule"], {**nothing, "both": 2})
        self.assertEqual(result["items"]["one_compaction"]["late_rule"], {**nothing, "only_large": 1, "not_shown": 1})
        self.assertEqual(result["items"]["one_compaction"]["chat"], {**nothing, "both": 1})
        self.assertEqual(result["items"]["two_compactions"]["late_rule"], {**nothing, "only_compacting": 1, "neither": 1})
        self.assertEqual([(one["request"], one["outcome"]) for one in result["differences"]], [
            (2, "only_large"), (5, "neither"), (6, "only_compacting")])

    def test_the_other_run_does_not_count_once_it_was_compacted_too(self):
        small = {"checks": self.checks(True, False, False, compacted_from=(1, 2, 2))}
        large = {"checks": self.checks(True, True, True, compacted_from=(2,))}
        result = compare.compare(small, large)
        self.assertEqual(result["items"]["one_compaction"]["late_rule"]["only_large"], 1)
        self.assertEqual(result["items"]["two_compactions"]["late_rule"]["large_compacted"], 1)
        self.assertEqual([one["request"] for one in result["differences"]], [1])

    def test_runs_with_other_items_are_refused(self):
        with self.assertRaises(ValueError):
            compare.compare({"checks": self.checks(True, True)}, {"checks": self.checks(True)})

    def planted(self, text, variant, compactions, passed, asked=2):
        run = self.temp / f"q93-memory-{text}-x-{variant}"
        folder = run / "codex-home/sessions"
        folder.mkdir(parents=True)
        usage = {"input_tokens": 1_000_000, "cached_input_tokens": 0, "output_tokens": 0}
        (folder / "a.jsonl").write_text("\n".join(json.dumps(line) for line in (
            {"timestamp": "2026-12-31T04:00:00Z", "type": "session_meta", "payload": {"id": "t", "source": "cli"}},
            {"timestamp": "2026-12-31T04:00:09Z", "type": "token_usage_record", "payload": {
                "response_id": "r", "thread_id": "t", "model": "gpt-6-luna", "usage": usage, "thread_token_usage": usage}})))
        (run / "run.json").write_text(json.dumps({"variant": variant}))
        (run / "result.json").write_text(json.dumps({
            "asked": asked, "requests": 2, "compactions": compactions, "looked_back_dollars": 0.5,
            "checks": self.checks(*passed, compacted_from=[1] * compactions)}))

    def test_each_pair_says_whether_it_can_be_used(self):
        self.planted("now", 1, 1, (True, False))
        self.planted("big", 1, 0, (True, True))
        self.planted("now", 2, 2, (False, True))
        self.planted("big", 2, 1, (True, True))
        self.planted("now", 3, 1, (True, True))
        self.planted("big", 3, 0, (True, True), asked=1)
        exit_code, output = run_helper(str(FOLDER / "compare.py"), ["now", "big", str(self.temp)], "")
        self.assertEqual(exit_code, 0)
        rows = [json.loads(line) for line in output.splitlines()]
        self.assertEqual([(row["variant"], row.get("compactions"), row.get("all_right_before")) for row in rows],
                         [(1, {"now": 1, "big": 0}, True), (2, {"now": 2, "big": 1}, False), (3, None, None)])
        self.assertEqual(rows[0]["dollars"], {"now": 0.1, "big": 0.1})
        self.assertEqual(rows[0]["looked_back_dollars"], {"now": 0.5, "big": 0.5})
        self.assertEqual(rows[2]["left_out"], "only one of the two texts has a finished run")

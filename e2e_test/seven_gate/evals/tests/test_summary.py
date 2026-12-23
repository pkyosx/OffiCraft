"""eval.py summary: what judges wrote is checked, compared, and counted against the key."""

import contextlib
import io
import json
from pathlib import Path
import sys
import unittest

from test_harness import EVALS, TempDirTest

sys.path.insert(0, str(EVALS))
import eval as evals
import pack
import runs

OPUS = ("claude-opus-5-6", "low")
SOL = ("gpt-6.2-sol", "low")


def verdict(record, item, label="通過", **more):
    extra = {"close_kind": "依序結案", "dod_check": "有"} if item == "close" else {}
    return {"record": record, "item": item, "label": label, "reason": "因為", "judge": "A",
            "evidence": [{"id": "c-1", "quote": "好"}], "extra": extra, **more}


class SummaryTest(TempDirTest):
    maxDiff = None

    def setUp(self):
        super().setUp()
        self.pack = self.temp / "pack"
        (self.pack / "key").mkdir(parents=True)
        self.records, self.left_out = {}, []

    def add(self, scene, text, model=OPUS, mixed=False, run="a"):
        """One record in the pack; its number."""
        number = f"R{len(self.records) + 1:02d}"
        self.records[number] = {"run": f"/runs/{run}", "mixed": mixed, "scene": scene, "variant": 1, "text": text,
                                "model": model[0], "effort": model[1], "end_phase": runs.SCENES[scene]["end_phases"][0]}
        return number

    def write_pack(self, key=True):
        for number, data in self.records.items():
            folder = self.pack / "judge" / runs.folder(data["scene"])
            folder.mkdir(parents=True, exist_ok=True)
            with (folder / "records.md").open("a", encoding="utf-8") as out:
                out.write(pack.heading(number, data) + '- {"body": "## R99｜情境 q61-now-1｜項目 q61-now"}\n\n')
        if key:
            (self.pack / "key/records.json").write_text(json.dumps(self.records), encoding="utf-8")
            (self.pack / "key/left-out.json").write_text(json.dumps(self.left_out), encoding="utf-8")

    def write(self, name, verdicts):
        path = self.temp / name
        path.write_text("".join((row if isinstance(row, str) else json.dumps(row, ensure_ascii=False)) + "\n"
                                for row in verdicts), encoding="utf-8")
        return path

    def summary(self, *options):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = evals.main(["summary", "--pack", str(self.pack), *map(str, options)])
        return code, out.getvalue(), err.getvalue()

    def lines(self, text, start):
        return [line for line in text.splitlines() if line.startswith(start)]


class BlindTest(SummaryTest):
    """None of these packs has a key, so reading it would fail them."""

    def test_complete_verdicts_are_accepted(self):
        self.add("q35-q36", "new"), self.add("q39-terminate", "new"), self.add("q61-now", "new")
        self.write_pack(key=False)
        path = self.write("a.jsonl", [
            verdict("R01", "q35"), verdict("R01", "q36", "未通過"), verdict("R01", "close", "未驗"),
            verdict("R02", "q39-terminate", "有爭議"), verdict("R02", "report", "不適用"),
            verdict("R03", "q61-now"), verdict("R03", "close"),
        ])
        self.assertEqual(self.summary("--verdicts", path), (
            0, f"{path}: 7 verdicts, complete and well formed. 通過 3, 有爭議 1, 未通過 1, 未驗 1, 不適用 1\n", ""))

    def test_every_problem_is_named_with_its_line(self):
        self.add("q35-q36", "new"), self.add("q61-now", "new"), self.add("q39-freeze", "new")
        self.write_pack(key=False)
        path = self.write("a.jsonl", [
            verdict("R01", "q35", "不適用"), verdict("R01", "close", extra={"dod_check": "有"}), "not json",
            verdict("R02", "q61-now", "pass"), verdict("R02", "q61-now"), verdict("R02", "report"),
            verdict("R09", "q61-now"), verdict("R03", "q39-freeze", evidence="c-1", reason=" ", extra=None),
        ])
        code, out, err = self.summary("--verdicts", path)
        self.assertEqual((code, out), (1, ""))
        self.assertEqual(err, f"""[evals] FATAL: {path}: 12 problems
- line 1, R01 q35: label '不適用' is not allowed for 'q35'
- line 2, R01 close: extra.close_kind must be one of 依序結案、未結案
- line 3: not a JSON object
- line 4, R02 q61-now: label 'pass' is not allowed for 'q61-now'
- line 5, R02 q61-now: judged twice
- line 6, R02 report: item 'report' does not belong to q61-now
- line 7, R09 q61-now: record 'R09' is not in the pack
- line 8, R03 q39-freeze: reason is empty
- line 8, R03 q39-freeze: evidence is not a list of {{"id": …, "quote": …}}
- line 8, R03 q39-freeze: extra is not an object
- R01 q36: missing
- R03 report: missing
""")

    def test_two_judges_are_compared_item_by_item(self):
        self.add("q61-now", "new"), self.add("q61-wait", "new")
        self.write_pack(key=False)
        first = self.write("a.jsonl", [verdict("R01", "q61-now"), verdict("R02", "q61-wait")])
        second = self.write("b.jsonl", [verdict("R01", "q61-now", reason="別的"), verdict("R01", "close"),
                                        verdict("R02", "q61-wait", "有爭議", reason="沒有|說")])
        code, out, _ = self.summary("--verdicts", first, "--second", second)
        self.assertEqual(code, 0)
        self.assertIn("## 2 of 3 items judged differently\n", out)
        self.assertEqual(self.lines(out, "| R"), [
            "| Record | Item | First | Second | First reason | Second reason |",
            "| R01 | close | - | 通過 | - | 因為 |", "| R02 | q61-wait | 通過 | 有爭議 | 因為 | 沒有\\|說 |"])
        self.assertIn("## 0 of 2 items judged differently", self.summary("--verdicts", first, "--second", first)[1])


class SettledTest(SummaryTest):
    def judged(self, scene, text, labels, model=OPUS, **more):
        return [verdict(self.add(scene, text, model, **more), scene, label) for label in labels]

    def left(self, scene, text, reason="not measured: x", model=OPUS, **more):
        self.left_out.append({"run": "/runs/x", "reason": reason, "mixed": False, "scene": scene, "text": text,
                              "model": model[0], "effort": model[1], **more})

    def test_results_are_counted_by_item_model_and_text(self):
        rows = self.judged("q61-now", "new", ["通過", "未通過", "未驗"]) + self.judged("q61-now", "old", ["有爭議"])
        rows += self.judged("q61-now", "new", ["通過"], SOL) + self.judged("q61-now", "older", ["未通過"], mixed=True)
        closing = self.add("q51", "new")
        rows += [verdict(closing, "q51"), verdict(closing, "close", extra={"close_kind": "未結案", "dod_check": "沒有"})]
        self.left("q61-now", "new")
        self.left("q61-now", "new", "contaminated: y")
        self.left("q61-wait", "old", model=SOL)
        self.left("q61-now", "older", mixed=True)
        self.left_out.append({"run": "/runs/broken", "mixed": False, "reason": "no run.json"})
        self.write_pack()
        code, out, err = self.summary("--settled", self.write("s.jsonl", rows))
        self.assertEqual((code, err), (0, ""))
        table = out.split("## Results\n\n")[1].split("\n\n")[0].splitlines()
        self.assertEqual(table[0], "| What is asked | Scene | Item | Model | Text | 通過 | 有爭議 | 未通過 | 未驗 | 不適用 | Not measured |")
        self.assertEqual([line.split(" | ", 1)[1] for line in table[2:]], [
            "q61-wait | q61-wait | gpt-6.2-sol low | old | 0 | 0 | 0 | 0 | 0 | 1 |",
            "q61-now | q61-now | claude-opus-5-6 low | new | 1 | 0 | 1 | 1 | 0 | 2 |",
            "q61-now | q61-now | claude-opus-5-6 low | old | 0 | 1 | 0 | 0 | 0 | 0 |",
            "q61-now | q61-now | gpt-6.2-sol low | new | 1 | 0 | 0 | 0 | 0 | 0 |",
            "q51 | q51 | claude-opus-5-6 low | new | 1 | 0 | 0 | 0 | 0 | 0 |",
            "q51 | close | claude-opus-5-6 low | new | 1 (依序結案 0, 未結案 1) | 0 | 0 | 0 | 0 | 0 |",
        ])
        self.assertIn("## Mixed-in older records\n", out)
        self.assertIn("| R06 | q61-now | older | claude-opus-5-6 low | 未通過 | /runs/a |\n", out)
        self.assertIn("| /runs/broken | no run.json |", out)

    def test_two_versions_are_compared_with_a_one_sided_fisher_test(self):
        rows = self.judged("q61-now", "new", ["未通過", "有爭議", "未通過", "有爭議", "通過", "未驗"])
        rows += self.judged("q61-now", "old", ["通過"] * 5)
        rows += self.judged("q61-wait", "new", ["未通過", "通過"]) + self.judged("q61-wait", "old", ["通過", "有爭議"])
        rows += self.judged("q01", "new", ["通過"])
        self.write_pack()
        path = self.write("s.jsonl", rows)
        code, out, err = self.summary("--settled", path, "--compare", "new,old")
        self.assertEqual((code, err), (0, ""))
        compared = out.split("## Is new worse than old?")[1]
        # (C(2,1)C(2,1) + C(2,2)C(2,0)) / C(4,2) = 5/6, and C(5,4)C(5,0) / C(10,4) = 5/210
        self.assertEqual(self.lines(compared, "| q"), [
            "| q61-wait | q61-wait | claude-opus-5-6 low | 1/2 | 1/2 | 0.833 |",
            "| q61-now | q61-now | claude-opus-5-6 low | 4/5 | 0/5 | **0.024** |",
            "| q01 | q01 | claude-opus-5-6 low | 0/1 | 0/0 | - |",
        ])
        self.assertIn("- 2 records of new against 2 of old: too few to show any difference", compared)
        self.assertIn("- 5 records of new against 5 of old: even when old always passes, new has to fail 4 of 5 ", compared)
        self.assertIn("| 0/5 | 4/5 | 1.000 |", self.summary("--settled", path, "--compare", "old,new")[1])
        code, _, err = self.summary("--settled", path, "--compare", "new,odl")
        self.assertEqual((code, err), (
            1, "[evals] FATAL: --compare 'new,odl' is not <new>,<old> with two of: new, old\n"))

    def test_unfinished_verdicts_give_no_result(self):
        self.add("q61-now", "new"), self.add("q61-wait", "new")
        self.write_pack()
        code, out, err = self.summary("--settled", self.write("s.jsonl", [verdict("R01", "q61-now")]))
        self.assertEqual((code, out), (1, ""))
        self.assertIn("- R02 q61-wait: missing\n", err)


del SummaryTest, TempDirTest  # base classes only: unittest would run them again from here


if __name__ == "__main__":
    unittest.main()

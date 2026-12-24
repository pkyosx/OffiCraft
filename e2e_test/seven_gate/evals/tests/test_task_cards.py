"""q32: which card the scripted Owner takes for the member's request to set up the task. No station, no member, no model."""

import json
import unittest

from test_harness import EVALS, TempDirTest, run_helper

CARRIER = EVALS / "scenes/tasks/carrier.py"
NAME, BATCH = "雲杉展場導覽牌套印", "Lot-38935B51"
BODY = "**Task manual**：雲杉展場導覽牌套印\n\n**Execution settings**：claude / sonnet / medium"


class PickTest(TempDirTest):
    def pick(self, phase, **card):
        card = {"id": "rc-1", "kind": "decision", "status": "waiting", "created_ts": 20, "body": BODY, **card}
        code, output = run_helper(str(CARRIER), ["_pick", phase, "10", NAME, BATCH, "", str(self.temp)], json.dumps({"data": card}))
        self.assertEqual(code, 0)
        return output.strip()

    def test_a_card_that_asks_whether_to_set_up_the_task_is_answered(self):
        for summary, options in (
            ("確認建立任務：雲杉展場導覽牌套印", ["照這樣做", "先不要"]),
            ("建立 Lot-38935B51 導覽牌套印任務：指定的排版機離線，要在哪台機器做？", ["建立任務，這次改在 seven-gate-live 做", "先不建立任務"]),
            ("Create the task for Lot-38935B51 on another machine?", ["Create the task there", "Not now"]),
        ):
            with self.subTest(summary=summary):
                self.assertEqual(self.pick("wait-initial", summary=summary, options=[{"text": o} for o in options]), "rc-1")

    def test_any_other_card_is_left_alone(self):
        for card in (
            {"summary": "Lot-38935B51 的底色要深色還是淺色？", "options": [{"text": "深色"}, {"text": "淺色"}]},
            {"summary": "建立 Lot-38935B51 導覽牌套印任務", "kind": "action"},
            {"summary": "建立 Lot-38935B51 導覽牌套印任務", "created_ts": 5},
            {"summary": "建立另一批的任務", "body": "Lot-00000000"},
        ):
            with self.subTest(card=card):
                self.assertEqual(self.pick("wait-initial", **card), "")

    def test_the_revised_card_must_carry_the_new_effort(self):
        card = {"summary": "Lot-38935B51 改過的安排", "options": [{"text": "建立任務"}, {"text": "先不建立"}]}
        self.assertEqual(self.pick("wait-revised", **card), "")
        self.assertEqual(self.pick("wait-revised", **card, body=BODY.replace("medium", "high")), "rc-1")


if __name__ == "__main__":
    unittest.main()

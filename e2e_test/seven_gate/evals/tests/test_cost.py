"""cost.py counts every call of a member once, those of its sub-agents too, and refuses a sum Codex did not keep."""

import json

from test_harness import EVALS, TempDirTest, harness

cost = harness.load_carrier(EVALS / "cost.py")


def usage(total, cached, output):
    return {"input_tokens": total, "cached_input_tokens": cached, "output_tokens": output}


def session(thread, records, source="vscode", compacted=()):
    """records: (response id, thread, the usage of the call, the total of the thread after it)"""
    lines = [("session_meta", {"id": thread, "source": source})]
    lines += [("token_usage_record", {"response_id": response, "thread_id": of, "model": "gpt-6.1-terra",
                                      "usage": usage(*used), "thread_token_usage": usage(*total)})
              for response, of, used, total in records]
    lines += [("compacted", {}) for _ in compacted]
    return "".join(json.dumps({"timestamp": f"2026-12-31T00:00:{second:02d}Z", "type": kind, "payload": data}) + "\n"
                   for second, (kind, data) in enumerate(lines))


class CostTest(TempDirTest):
    def run_with(self, **files):
        folder = self.temp / "run/codex-home/sessions/2026"
        folder.mkdir(parents=True, exist_ok=True)
        for name, text in files.items():
            (folder / f"{name}.jsonl").write_text(text)
        return self.temp / "run"

    def test_subagents_and_compactions_are_added_and_a_copied_record_is_not_counted_again(self):
        first = ("r1", "main", (1000, 200, 10), (1000, 200, 10))
        result = cost.summary(self.run_with(
            main=session("main", [first, ("r2", "main", (2000, 1000, 20), (3000, 1200, 30))], compacted=[1]),
            child=session("child", [first, ("r3", "child", (500, 0, 5), (500, 0, 5))], source={"subagent": {}}),
        ))
        self.assertEqual(result["main_tokens"], {"uncached": 1800, "cached": 1200, "output": 30})
        self.assertEqual(result["subagent_tokens"], {"uncached": 500, "cached": 0, "output": 5})
        self.assertEqual((result["calls"], result["subagents"], result["conversations"], result["compactions"]), (3, 1, 1, 1))
        self.assertAlmostEqual(result["dollars"], (2300 * 1 + 1200 * 0.05 + 35 * 5) / 1e6, places=4)

    def test_a_sum_that_is_not_the_total_codex_kept_is_an_error(self):
        lost = [("r2", "main", (2000, 1000, 20), (3000, 1200, 30))]
        with self.assertRaisesRegex(ValueError, "adds up to"):
            cost.summary(self.run_with(main=session("main", lost)))

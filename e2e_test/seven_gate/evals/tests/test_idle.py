"""idle.py: when a member counts as settled."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

IDLE = Path(__file__).resolve().parents[1] / "lib/idle.py"
IDLE_MEMBER = {"presence": "online", "activity": {"state": "idle", "waits": [], "subagents": []}}
SECONDS = 0.2  # no longer than the sleeps between the samples, however slow the machine


class IdleTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="evals-test-")
        self.addCleanup(temp.cleanup)
        self.temp = Path(temp.name)

    def run_dir(self, name):
        run = self.temp / name
        run.mkdir()
        (run / "phase").write_text("observing\n")
        return run

    def settled(self, run, member=IDLE_MEMBER, seconds=SECONDS):
        result = subprocess.run(
            [sys.executable, "-B", str(IDLE), str(run), str(seconds)],
            input=json.dumps(member), capture_output=True, text=True,
        )
        self.assertEqual(result.stderr, "")
        return {0: True, 1: False}[result.returncode]

    def test_settled_only_after_the_whole_idle_time_without_an_event(self):
        quiet, new_file, new_phase, busy_between = map(self.run_dir, ("quiet", "file", "phase", "busy"))
        runs = (quiet, new_file, new_phase, busy_between)
        self.assertEqual([self.settled(run) for run in runs], [False] * 4)
        (new_file / "owner-followup.json").write_text("{}")
        (new_phase / "phase").write_text("wait-answer\n")
        self.settled(busy_between, {"presence": "online", "activity": {"state": "busy"}})
        time.sleep(SECONDS)
        self.assertTrue(self.settled(quiet))
        self.assertFalse(self.settled(new_file), "a new receipt restarts the clock")
        self.assertFalse(self.settled(new_phase), "a new phase restarts the clock")
        self.assertFalse(self.settled(busy_between), "a busy sample restarts the clock")
        time.sleep(SECONDS)
        self.assertEqual([self.settled(run) for run in runs], [True] * 4)

    def test_a_member_that_is_not_idle_never_settles(self):
        members = {
            "offline": {**IDLE_MEMBER, "presence": "offline"},
            "busy": {"presence": "online", "activity": {"state": "busy"}},
            "no activity": {"presence": "online", "activity": None},
            "waits": {"presence": "online", "activity": {"state": "idle", "waits": [{"kind": "timer"}]}},
            "subagent": {"presence": "online", "activity": {"state": "idle", "subagents": [{"id": "a"}]}},
        }
        for name, member in members.items():
            with self.subTest(name):
                self.assertFalse(self.settled(self.run_dir(name), member, seconds=0))
        self.assertTrue(self.settled(self.run_dir("idle"), seconds=0))


if __name__ == "__main__":
    unittest.main()

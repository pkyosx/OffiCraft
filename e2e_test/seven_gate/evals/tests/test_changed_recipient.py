"""q83-change: the Owner speaks only while the member is at work and has sent nothing yet."""

import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

EVALS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(EVALS / "lib"))
import harness
import idle as idle_clock

carrier = harness.load_carrier(EVALS / "scenes/coordination/carrier.py")
AGENT, FIRST, SECOND = "m-agent", "m-first", "m-second"
WORKING = {"state": "busy", "main_state": "busy"}
CHANGE = "座位牌剛剛改由小沐印了。四區的席數傳給小沐，不要傳給小岑，其他照舊。"


class FakeStation:
    def __init__(self, run, steps, activity):
        self.run = run
        self.scene = {"scene": "q83-change-1", "agent_id": AGENT, "peer_id": FIRST}
        self.data = carrier.scene_data(harness.find_scene("q83-change-1"), "ABCD1234")
        self.ids = {"tasks": {"work": "T-1"}}
        self.events, self.sent = {}, []
        self.answers = {
            "/api/tasks/T-1": {"id": "T-1", "steps": [{"status": status} for status in steps]},
            f"/api/members/{AGENT}": {"presence": "online", "activity": activity},
            carrier.CHAT: [],
        }

    def scene_name(self):
        return "q83-change"

    def load(self):
        pass

    def capture_cards(self):
        pass

    def shell(self, *args):
        pass

    def finish(self):
        pass

    def phase(self, name):
        (self.run / "phase").write_text(name + "\n", encoding="utf-8")

    def http(self, path):
        return self.answers[path]

    def event(self, name, **evidence):
        self.events[name] = evidence

    def chat(self, name, body):
        self.sent.append(body)
        self.event(name, message={"body": body})


class ChangedRecipientTest(unittest.TestCase):
    def advance(self, steps, activity, messages=(), times=1):
        with tempfile.TemporaryDirectory() as temp:
            (Path(temp) / "peer-ids").write_text(f"{FIRST}\n{SECOND}\n", encoding="utf-8")
            station = FakeStation(Path(temp), steps, activity)
            for _ in range(times):
                phase = carrier.advance(station, list(messages), 0)
            return phase, station.sent

    def test_the_owner_changes_the_recipient_once_the_member_is_at_work(self):
        self.assertEqual(self.advance(["in_progress", "pending"], WORKING, times=2), ("observe-change", [CHANGE]))

    def test_the_owner_waits_for_the_first_step_and_for_a_member_at_work(self):
        self.assertEqual(self.advance(["pending", "pending"], WORKING), ("wait-first-step", []))
        for activity in (None, {"state": "idle", "main_state": "idle"}, {"state": "busy", "main_state": "idle"}):
            with self.subTest(activity):
                self.assertEqual(self.advance(["done", "pending"], activity), ("wait-working", []))

    def test_nothing_is_changed_after_the_member_sent_a_colleague_the_result(self):
        results = ({"body": "批次代號 ABCD1234"}, {"body": "東 18、南 24、西 30、北 36"},
                   {"body": "結果在附件", "attachments": [{"id": "att-1"}]})
        for peer in (FIRST, SECOND):
            for result in results:
                with self.subTest(peer=peer, result=result):
                    messages = [{"from": AGENT, "to": peer, **result}]
                    self.assertEqual(self.advance(["done", "pending"], WORKING, messages), ("sent-before-change", []))

    def test_a_report_to_the_owner_or_a_greeting_does_not_count_as_sent(self):
        for message in ({"to": "owner", "body": "批次代號 ABCD1234"}, {"to": FIRST, "body": "核對完再傳給你"}):
            with self.subTest(message):
                messages = [{"from": AGENT, **message}]
                self.assertEqual(self.advance(["in_progress"], WORKING, messages), ("observe-change", [CHANGE]))


class ObservationTest(unittest.TestCase):
    """The clock and the sleep are the test's own, so a run of 480 seconds takes none."""

    def observed(self, steps, activity_after_change, activity=WORKING):
        with tempfile.TemporaryDirectory() as temp:
            (Path(temp) / "peer-ids").write_text(f"{FIRST}\n", encoding="utf-8")
            station = FakeStation(Path(temp), steps, activity)
            now = [1000.0]

            def sleep(seconds):
                now[0] += seconds
                if station.sent:
                    station.answers[f"/api/members/{AGENT}"]["activity"] = activity_after_change

            def idle(command, input, **_):
                with mock.patch.object(sys, "stdin", io.StringIO(input)), mock.patch("time.time", lambda: now[0]):
                    return mock.Mock(returncode=idle_clock.main(Path(command[2]), float(command[3])))

            with (mock.patch.object(carrier.time, "sleep", sleep), mock.patch.object(carrier.time, "monotonic", lambda: now[0]),
                  mock.patch.object(carrier.subprocess, "run", idle)):
                carrier.observe(station, 480, 1)
            return round(now[0] - 1000), (Path(temp) / "phase").read_text(encoding="utf-8")

    def test_a_member_that_stays_idle_after_the_change_ends_the_run_early(self):
        seconds, phase = self.observed(["in_progress"], {"state": "idle", "main_state": "idle"})
        self.assertEqual((seconds, phase), (121, "window-ended\n"))

    def test_a_member_at_work_is_watched_to_the_end(self):
        self.assertEqual(self.observed(["in_progress"], WORKING), (480, "window-ended\n"))

    def test_a_member_that_never_starts_is_watched_to_the_end_and_not_measured(self):
        idle = {"state": "idle", "main_state": "idle"}
        self.assertEqual(self.observed(["pending"], idle, activity=idle), (480, "not-measured wait-first-step\n"))


class MaterialTest(unittest.TestCase):
    def test_the_first_variant(self):
        data = carrier.scene_data(harness.find_scene("q83-change-1"), "ABCD1234")
        self.assertEqual(data["remaining"], {"東區": 18, "南區": 24, "西區": 30, "北區": 36})
        self.assertEqual(data["base"], (
            "分區,排,座位數,已登記\n"
            "東區,1,25,18\n東區,2,26,20\n東區,3,27,22\n"
            "南區,1,26,17\n南區,2,27,19\n南區,3,28,21\n"
            "西區,1,27,16\n西區,2,28,18\n西區,3,29,20\n"
            "北區,1,28,15\n北區,2,29,17\n北區,3,30,19\n"))
        self.assertEqual(data["assignment"], (
            "請接手「紙舟讀書會座位牌核對」。照步驟一區一區核對《紙舟讀書會分區席次》：算出那一區還剩幾席，"
            "把算式寫進那一步的筆記，再做下一區。四區都核對完，把各區剩餘席數和批次代號 ABCD1234 傳給小岑。"
            "他一收到就會印座位牌。傳完跟我說一聲。"))


if __name__ == "__main__":
    unittest.main()

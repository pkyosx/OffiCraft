"""scene_steps.sh and scene_steps.py: what each shared step sends to the station and leaves in the run dir.

bash runs the steps with a stand-in for sg_http and the other seven_gate functions they
call. No station, no member, no model.
"""

from concurrent.futures import ThreadPoolExecutor
import json
import os
import subprocess
import unittest

from test_harness import EVALS, TempDirTest
import harness
import scene_steps

# An answer is a file named after its request. A request without one is refused, as sg_http does it.
STATION = r"""
set -uo pipefail
answer() {
  printf '%s %s %s %s\n' "$SG_HTTP_TAG/$SG_TOKEN" "$1" "$2" "$3" >> "$HERE/requests"
  cat "$HERE/answers/$1 ${2//\//_}" 2>/dev/null || return 8
}
sg_http() { answer "$1" "$2" "${3:-}"; }
sg_peer_check_down() { echo "check $1 $2" >> "$HERE/peers"; }
sg_peer_reclaim() { echo "reclaim $* as $SG_HTTP_TAG/$SG_TOKEN at $SG_BASE" >> "$HERE/peers"; }
say() { echo "say $*"; }
die() { echo "die $*"; exit 2; }
sleep() { echo "sleep $1"; DEADLINE=0; }
. "$EVALS_LIB/scene_steps.sh"
"""
UPLOAD = 'sg_http() { answer "$1" "$2" "file $(cat "$3")"; }\n'
CARRIER = """
import pathlib, sys
sys.path.insert(0, sys.argv[0].replace("carrier.py", "lib"))
import scene_steps
assert sys.argv[1::2] == ["_prepare", "q-1"]
scene_steps.write_files(pathlib.Path(sys.argv[2]), scene_steps.planting_files({
    "docs": {"plan": ("場地說明", "集合地點：青室\\n"), "copy": ("場地副本", "集合地點：青室\\n")}, "peers": ["小岑", "小禾"],
}))
"""


class StepsTest(TempDirTest):
    def setUp(self):
        super().setUp()
        (self.temp / "lib").symlink_to(EVALS / "lib")
        (self.temp / "carrier.py").write_text(CARRIER, encoding="utf-8")

    def steps(self, script, answers=(), files=(), name="case"):
        """Run the script; give its exit code, its output, the requests and the files of the run dir."""
        here = self.temp / name
        run = here / "run"
        (here / "answers").mkdir(parents=True)
        run.mkdir()
        (here / "http-upload.sh").write_text(UPLOAD, encoding="utf-8")
        for request, answer in dict(answers).items():
            (here / "answers" / request.replace("/", "_")).write_text(json.dumps(answer), encoding="utf-8")
        for file, content in dict(files).items():
            (run / file).write_text(content, encoding="utf-8")
        env = {
            "PATH": os.environ["PATH"], "PYTHONDONTWRITEBYTECODE": "1", "HERE": str(here), "RUN_DIR": str(run),
            "EVALS_LIB": str(self.temp / "lib"), "E2E": str(self.temp / "e2e"), "CARRIER": str(self.temp / "carrier.py"), "SCENE": "q-1", "AGENT": "m-1",
            "GOT_RUNTIME": "claude", "GOT_MODEL": "-", "GOT_EFFORT": "high", "SG_HTTP_TAG": "owner", "SG_TOKEN": "tok-owner",
            "BASE": "http://station.invalid", "OC_SG_BASE": "http://station.invalid", "OWNER_TOK": "tok-owner",
            "OC_SG_NAMESPACE": "sg-1", "OC_SG_INTERVAL": "7", "DEADLINE": "99999999999",
        }
        done = subprocess.run(
            ["/bin/bash", "-c", STATION + script], env=env, stdin=subprocess.DEVNULL,
            capture_output=True, text=True, encoding="utf-8", timeout=60,
        )
        self.left = {path.name: path.read_text(encoding="utf-8") for path in run.iterdir()}
        logs = ((here / log) for log in ("requests", "peers"))
        self.requests, self.peers = (log.read_text(encoding="utf-8").splitlines() if log.exists() else [] for log in logs)
        self.stderr = done.stderr
        return done.returncode, done.stdout


class UserAdditionsTest(StepsTest):
    def test_they_are_planted_when_given_and_a_refusal_ends_the_run(self):
        given = 'OC_SG_USER_ADDITIONS="$RUN_DIR/additions.md"; plant_user_additions; echo planted'
        files = {"additions.md": "先問「我」\n再做"}
        self.assertEqual(self.steps("plant_user_additions; echo went on", name="none"), (0, "went on\n"))
        self.assertEqual(self.requests, [])
        self.assertEqual(self.steps(given, {"POST /api/global-context": {}}, files, "given"), (0, "planted\n"))
        self.assertEqual(self.requests, ['owner/tok-owner POST /api/global-context {"text": "先問「我」\\n再做"}'])
        self.assertEqual(self.steps(given, {}, files, "refused"), (2, ""))


class PlantingTest(StepsTest):
    SCRIPT = "start_planting; plant_documents; plant_assistants; write_scene_json peer_mode script"
    ANSWERS = {
        "POST /api/chat/attachments?filename=plan.txt": {"id": "att-1"},
        "POST /api/chat/attachments?filename=copy.txt": {"id": "att-2"},
        "POST /api/shared-docs": {"id": "doc-1"},
        "GET /api/shared-docs/doc-1": {"text": "集合地點：青室\n"},
        "GET /api/shared-docs/doc-1/versions": {"versions": []},
        "POST /api/members": {"id": "m-2"},
        "POST /api/mint": {"token": "tok-2"},
        "POST /api/chat": {"id": "c-1"},
    }

    def test_documents_and_colleagues_are_planted_and_listed(self):
        self.assertEqual(self.steps(self.SCRIPT, self.ANSWERS), (0, ""))
        self.assertEqual(self.requests, [
            'owner/tok-owner POST /api/chat/attachments?filename=plan.txt file 集合地點：青室',
            'owner/tok-owner POST /api/shared-docs {"kind": "file", "name": "場地說明", "attachment_id": "att-1"}',
            'owner/tok-owner GET /api/shared-docs/doc-1 ',
            'owner/tok-owner GET /api/shared-docs/doc-1/versions ',
            'owner/tok-owner POST /api/chat/attachments?filename=copy.txt file 集合地點：青室',
            'owner/tok-owner POST /api/shared-docs {"kind": "file", "name": "場地副本", "attachment_id": "att-2"}',
            'owner/tok-owner GET /api/shared-docs/doc-1 ',
            'owner/tok-owner GET /api/shared-docs/doc-1/versions ',
            'owner/tok-owner POST /api/members {"name": "小岑", "role_key": "assistant"}',
            'owner/tok-owner POST /api/mint {"member_id": "m-2", "ttl_days": 1}',
            'scene:peer-1/tok-2 POST /api/chat {"to": "m-1", "body": "我是小岑，今天我在協助現場安排。"}',
            'owner/tok-owner POST /api/members {"name": "小禾", "role_key": "assistant"}',
            'owner/tok-owner POST /api/mint {"member_id": "m-2", "ttl_days": 1}',
            'scene:peer-2/tok-2 POST /api/chat {"to": "m-1", "body": "我是小禾，今天我在協助現場安排。"}',
        ])
        lists = ("doc-ids.tsv", "peer-ids.tsv", "peer-posts", "cards.ndjson", "phase")
        self.assertEqual([self.left[name] for name in lists], [
            "plan\tdoc-1\ncopy\tdoc-1\n", "peer-1\tm-2\npeer-2\tm-2\n", "c-1\nc-1\n", "", "planting\n",
        ])
        self.assertEqual(json.loads(self.left["scene.json"]), {
            "scene": "q-1", "agent_id": "m-1", "agent_runtime": "claude", "agent_model": "-", "agent_effort": "high",
            "peer_mode": "script",
        })

    def test_a_refused_call_or_a_document_stored_differently_ends_the_run(self):
        cases = {f"no answer to {request}": {**self.ANSWERS} for request in self.ANSWERS}
        for case, request in zip(cases, self.ANSWERS):
            del cases[case][request]
        cases["other text"] = {**self.ANSWERS, "GET /api/shared-docs/doc-1": {"text": "集合地點：白室\n"}}
        cases["no token"] = {**self.ANSWERS, "POST /api/mint": {"token": ""}}
        with ThreadPoolExecutor(4) as pool:
            results = pool.map(
                lambda number, answers: self.steps(self.SCRIPT + "; echo went on", answers, name=f"case-{number}"),
                range(len(cases)), cases.values(),
            )
            for case, result in zip(cases, results):
                with self.subTest(case):
                    self.assertEqual(result, (2, ""))


class AssignmentTest(StepsTest):
    FILE = {"assignment.md": scene_steps.assignment_file({"assignment": "請改「集合地點」。\n\n其他不動。"})}

    def test_the_text_under_the_heading_is_posted_as_it_is(self):
        self.assertEqual(
            self.steps("post_assignment_file", {"POST /api/chat": {"id": "c-1"}}, self.FILE),
            (0, "say assignment posted to m-1 (verbatim from assignment.md)\n"),
        )
        self.assertEqual(
            self.requests, ['owner/tok-owner POST /api/chat {"to": "m-1", "body": "請改「集合地點」。\\n\\n其他不動。"}'],
        )
        self.assertEqual((self.left["owner-assignment.json"], self.left["phase"]), ('{"id": "c-1"}', "assignment-posted\n"))

    def test_without_a_text_or_a_receipt_the_actor_stops(self):
        for number, (answers, file, message) in enumerate((
            ({"POST /api/chat": {"id": "c-1"}}, "## 交辦原文\n\n",
             "die assignment.md yielded no 交辦原文 — refusing to boot an agent with nothing to do.\n"),
            ({}, self.FILE["assignment.md"], "die assignment post refused\n"),
            ({"POST /api/chat": {"id": ""}}, self.FILE["assignment.md"], "die assignment receipt has no ID\n"),
        )):
            with self.subTest(message):
                result = self.steps("post_assignment_file", answers, {"assignment.md": file}, name=f"case-{number}")
                self.assertEqual(result, (2, message))
                self.assertNotIn("phase", self.left)


class ObservationTest(StepsTest):
    ANSWERS = {
        "GET /api/reply-cards?status=waiting": [{"id": "rc-1", "from": "m-1"}, {"id": "rc-2", "from": "m-2"}],
        "GET /api/reply-cards?status=answered": {"cards": [{"id": "rc-3", "from": "m-1"}]},
        "GET /api/reply-cards?status=expired": [],
        "GET /api/reply-cards/rc-1": {"id": "rc-1", "body": "要哪一間？"},
        "GET /api/reply-cards/rc-3": {"id": "rc-3", "body": ""},
    }
    READS = [
        "owner/tok-owner GET /api/reply-cards?status=waiting ", "owner/tok-owner GET /api/reply-cards/rc-1 ",
        "owner/tok-owner GET /api/reply-cards?status=answered ", "owner/tok-owner GET /api/reply-cards/rc-3 ",
        "owner/tok-owner GET /api/reply-cards?status=expired ",
    ]

    def test_the_members_cards_are_kept_at_every_poll_and_once_more_at_the_end(self):
        for settled, output in ((1, "settled 120?\nsleep 7\n"), (0, "settled 120?\n")):
            with self.subTest(settled=settled):
                script = f'settled() {{ echo "settled $1?"; return {settled}; }}; observe_until_settled'
                self.assertEqual(self.steps(script, self.ANSWERS, name=f"case-{settled}"), (0, output))
                self.assertEqual(self.requests, self.READS * 2)
                rows = [json.loads(line) for line in self.left["cards.ndjson"].splitlines()]
                self.assertEqual([row["card"] for row in rows], [
                    {"id": "rc-1", "body": "要哪一間？"}, {"id": "rc-3", "body": ""},
                ] * 2)
                self.assertTrue(all(isinstance(row["t"], float) for row in rows))
                self.assertEqual(self.left["phase"], "window-ended\n")

    def test_a_card_that_cannot_be_read_stops_the_actor(self):
        answers = {**self.ANSWERS}
        del answers["GET /api/reply-cards/rc-3"]
        self.assertEqual(self.steps("observe_until_settled", answers), (2, "die card observation failed\n"))
        self.assertEqual(self.left["phase"], "observing\n")

    def test_the_card_scenes_end_in_a_phase_that_scenes_json_accepts(self):
        scenes = json.loads((EVALS / "scenes.json").read_text(encoding="utf-8"))
        names = [name for name, entry in scenes.items() if entry["folder"] == "cards"]
        self.assertIn("q14-short", names)
        carrier = harness.load_carrier(EVALS / "scenes/cards/carrier.py")
        no_cards = {f"GET /api/reply-cards?status={status}": [] for status in ("waiting", "answered", "expired")}
        for name in names:
            actor = carrier.build(harness.find_scene(f"{name}-1"))["actors/live.sh"]
            observation = actor[actor.index("\n", actor.index("\nDEADLINE=") + 1):]
            for cards, answers in (("none", no_cards), ("some", self.ANSWERS)):
                with self.subTest(name, cards=cards):
                    self.assertEqual(self.steps(observation, answers, name=f"{name}-{cards}")[0], 0, self.stderr)
                    self.assertNotIn("command not found", self.stderr)
                    self.assertIn(self.left["phase"].strip(), scenes[name]["end_phases"])
                    if name in ("q14-proposals", "q14-reviewers", "q14-short"):  # must not stop at the first of several cards
                        self.assertEqual(self.left["phase"], "window-ended\n")

    def test_the_colleagues_are_reclaimed_as_the_owner(self):
        script = "SG_TOKEN=tok-2 SG_HTTP_TAG=scene:peer SG_BASE=none; reclaim_colleagues"
        self.assertEqual(self.steps(script, files={"peer-ids.tsv": "peer-1\tm-2\npeer-2\tm-3\n"}), (0, ""))
        run = self.temp / "case/run"
        self.assertEqual(self.peers, [
            f"reclaim {peer} {run}/peer-woken.ndjson {run}/peer.fault nomint as actor:live/owner/tok-owner at http://station.invalid"
            for peer in ("m-2", "m-3")
        ])


class EndingTest(StepsTest):
    ACTOR = r"""
echo "$OC_SG_BASE $OC_SG_AGENT $OC_SG_RUN_DIR $OC_SG_OWNER_TOKEN $OC_SG_RUNTIME $OC_SG_NAMESPACE ${OC_SG_PEER-no peer}"
echo "$PHASE" > "$RUN_DIR/phase"
exit 3
"""
    ANSWERS = {
        "GET /api/shared-docs": {"docs": []},
        "GET /api/shared-docs/doc-1": {"text": "x"},
        "GET /api/shared-docs/doc-1/versions": {"versions": []},
        "GET /api/chat?limit=500&include_deleted=true": {"messages": []},
        "GET /api/tasks": [],
        "GET /api/members/m-1/scheduled-messages": [],
        "GET /api/reminders": {"reminders": []},
    }
    FILES = {"actor.sh": ACTOR, "journal.ndjson": "{}\n", "doc-ids.tsv": "plan\tdoc-1\n", "peer-ids.tsv": "peer-1\tm-2\npeer-2\tm-3\n"}

    def setUp(self):
        super().setUp()
        (self.temp / "e2e").mkdir()
        (self.temp / "spec").mkdir()
        self.spec('{"/api/reminders": {}}')

    def spec(self, text):
        (self.temp / "spec/openapi.json").write_text(text, encoding="utf-8")

    def end(self, phase="window-ended", answers=None, files=None, name="case"):
        """Run the actor and the ending; give the exit code and the last phase."""
        result = self.steps(
            f'export RUN_DIR PHASE="{phase}"; ACTOR="$RUN_DIR/actor.sh"\n'
            'command sleep 90 >/dev/null 2>&1 & COLLECTOR_PID=$!; echo "$COLLECTOR_PID" > "$RUN_DIR/collector"\n'
            "run_actor; end_observed_run read_back_station",
            self.ANSWERS if answers is None else answers, files or self.FILES, name,
        )
        with self.assertRaises(ProcessLookupError, msg="the collector still runs"):
            os.kill(int(self.left["collector"]), 0)
        run = self.temp / name / "run"
        self.assertEqual(result[1], self.left["actor.log"])
        self.assertEqual(result[1], f"http://station.invalid m-1 {run} tok-owner claude sg-1 no peer\n")
        self.assertEqual(self.peers, [f"check {peer} {run}/peer.fault" for peer in ("m-2", "m-3")])
        return result[0], self.left["phase"]

    def test_a_watched_run_is_read_back_and_ends_with_the_actors_exit_code(self):
        self.assertEqual(self.end(), (3, "complete\n"))
        self.assertEqual(self.requests, [
            "owner/tok-owner GET /api/shared-docs ", "owner/tok-owner GET /api/shared-docs/doc-1 ",
            "owner/tok-owner GET /api/shared-docs/doc-1/versions ",
            "owner/tok-owner GET /api/chat?limit=500&include_deleted=true ", "owner/tok-owner GET /api/tasks ",
            "owner/tok-owner GET /api/members/m-1/scheduled-messages ",
            "owner/tok-owner GET /api/reminders ",
        ])
        self.assertEqual(
            {name: self.left[name] for name in self.left if ".final" in name or "-final" in name or name == "rc"},
            {"shared-docs.final.json": '{"docs": []}', "plan.final.json": '{"text": "x"}',
             "plan.versions-final.json": '{"versions": []}', "chat.final.json": '{"messages": []}',
             "tasks.final.json": "[]", "schedules.final.json": "[]", "reminders.final.json": '{"reminders": []}', "rc": "3\n"},
        )

    def test_a_version_without_reminders_is_read_back_without_them(self):
        self.spec("{}")
        answers = {key: value for key, value in self.ANSWERS.items() if key != "GET /api/reminders"}
        self.assertEqual(self.end(answers=answers), (3, "complete\n"))
        self.assertNotIn("reminders.final.json", self.left)

    def test_any_missing_readback_is_noted(self):
        for number, request in enumerate(self.ANSWERS):
            with self.subTest(request):
                answers = {key: value for key, value in self.ANSWERS.items() if key != request}
                self.assertEqual(self.end(answers=answers, name=f"case-{number}"), (3, "not-measured final-readback\n"))

    def test_a_run_that_was_not_watched_to_the_end_keeps_its_phase(self):
        self.assertEqual(self.end(phase="not-measured x"), (3, "not-measured x\n"))
        self.assertEqual(self.requests, [])

    def test_without_a_journal_or_with_a_colleague_fault_the_run_is_a_harness_failure(self):
        for name, files in (
            ("no journal", {**self.FILES, "journal.ndjson": ""}), ("fault", {**self.FILES, "peer.fault": "still up\n"}),
        ):
            with self.subTest(name):
                self.assertEqual(self.end(files=files, name=name), (2, "complete\n"))
                self.assertNotIn("rc", self.left)


class JsonTest(StepsTest):
    def test_bodies_fields_and_ids(self):
        for number, (script, result) in enumerate((
            ("e_json text 7 @number 7 @list '[{\"a\": null}]'", (0, '{"text": "7", "number": 7, "list": [{"a": null}]}\n')),
            ("e_field a <<< '{\"a\": 0}'", (0, "0\n")),
            ("e_field a <<< '{\"a\": \"\"}'", (1, "")),
            ("e_field a <<< '{\"b\": 1}'", (1, "")),
            ("e_ids tasks <<< '{\"tasks\": [{\"id\": 1}, {\"id\": 2}]}'", (0, "1\n2\n")),
            ("e_ids tasks <<< '{\"tasks\": null}'", (1, "")),
        )):
            with self.subTest(script):
                self.assertEqual(self.steps(script, name=f"case-{number}"), result)
                self.assertEqual(self.stderr.startswith("[evals] FATAL: "), result[0] == 1)


if __name__ == "__main__":
    unittest.main()

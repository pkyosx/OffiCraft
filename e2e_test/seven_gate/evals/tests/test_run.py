"""eval.py run against a small copy of the repo whose run.sh is a stand-in.

No station, no member, no model. The stand-in stages the text with the real bin/build-seedsdist, leaves the
files of a finished run and ends the way FAKE_RUN says. The command line programs are stand-ins too.
"""

import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

from test_harness import EVALS, TempDirTest

sys.path.insert(0, str(EVALS))
import eval as evals
import batch
import harness
import overloaded
import runs

RUN_SH = r"""#!/usr/bin/env bash
set -uo pipefail
RUN="$OC_SG_RUN_DIR" DIST="$PWD/server/ocserverd/seedsdist"
echo "$OC_SG_SCENE $OC_SG_RUNTIME $OC_SG_MODEL $OC_SG_EFFORT $OC_E2E_PORT ${OC_SG_ACTOR:-unset}" >> "$FAKE_LOG"
trap 'echo "run.sh got TERM" >> "$FAKE_LOG"; exit 143' TERM
trap 'rc=$?; echo "run.sh cleaned up" >> "$FAKE_LOG"; echo $rc > "$RUN/outer.rc"' EXIT
[[ -z "${OC_SG_USER_ADDITIONS:-}" ]] || echo "additions $(cat "$OC_SG_USER_ADDITIONS")" >> "$FAKE_LOG"
[[ "$FAKE_RUN" == no-station ]] && exit 1
FROM="$OC_SEEDS_SRC"
[[ "$FAKE_RUN" == other-folder ]] && FROM="$PWD/seeds"
STAGED="$(OC_SEEDS_SRC="$FROM" bash bin/build-seedsdist)"
[[ "$FAKE_RUN" == other-content ]] && echo changed >> "$DIST/system_interaction.md"
[[ "$FAKE_RUN" == silent ]] || echo "$STAGED" > "$RUN/run.log"
[[ "$FAKE_RUN" == other-* ]] && for _ in {1..300}; do sleep 0.1; done
printf '{"scene":"%s","agent_id":"m-1","agent_runtime":"%s"}' "$OC_SG_SCENE" "$OC_SG_RUNTIME" > "$RUN/scene.json"
mkdir -p "$RUN/codex-home" && ln -s "$PWD/oc.toml" "$RUN/codex-home/auth.json"
if [[ "$FAKE_RUN" == slow ]]; then
  mkdir -p "$RUN/harness/actors" && cp "$FAKE_ACTOR" "$RUN/harness/actors/live.sh"
  bash "$RUN/harness/actors/live.sh" 2>&1 | tee "$RUN/actor.log"
  exit "${PIPESTATUS[0]}"
fi
[[ "$FAKE_RUN" == not-measured ]] && echo "not-measured final-readback" > "$RUN/phase" || echo complete > "$RUN/phase"
[[ "$FAKE_RUN" == crash ]] && exit 2
[[ "$FAKE_RUN" == overloaded ]] && cp -R "$FAKE_SESSION/codex-home/." "$RUN/codex-home/"
if [[ "$FAKE_RUN" == warden ]]; then  # the real way to start one, and a warden that shows what it was given
  . "$FAKE_LIB/scrub.sh" && . "$FAKE_LIB/warden.sh"
  sg_warden_start "$RUN" machine http://127.0.0.1:1 ns "" "" "$FAKE_WARDEN" "$RUN/warden.log" && wait "$SG_WARDEN_PID"
fi
exit 0
"""
# The shape of actors/live.sh: a warden in a ledger, a foreground child, and an exit trap that needs the warden alive.
ACTOR = r"""#!/usr/bin/env bash
clean() {
  trap '' TERM INT HUP
  sleep 0.3  # taking down the colleagues needs the warden
  kill -0 "$(cat "$OC_SG_RUN_DIR/owned-pids")" && echo "actor found its warden" >> "$FAKE_LOG"
  kill "$(cat "$OC_SG_RUN_DIR/owned-pids")"
}
trap clean EXIT
sleep 60 >/dev/null 2>&1 &
echo $! > "$OC_SG_RUN_DIR/owned-pids"
python3 -c 'import os, sys, time; open(sys.argv[1], "w").write(str(os.getpid())); time.sleep(60)' "$OC_SG_RUN_DIR/observer"
"""
PROGRAMS = {
    "claude": '[ "$1 $2" = "auth status" ] && echo "{\\"loggedIn\\": ${FAKE_LOGIN:-true}, \\"email\\": \\"jane@example.com\\"}"',
    "codex": '[ "$1 $2" = "login status" ] && [ "${FAKE_LOGIN:-true}" = true ]',
    "go": "", "tmux": "", "pdftotext": "", "file": "", "lsof": "", "uuidgen": "",
}
SEEDS = {"system_interaction.md": "rules\n", "boot_sequence.md": "boot\n", "boot_sequence_codex.md": "codex\n", "offboard.md": "bye\n"}


def executable(path, text):
    path.write_text(text, encoding="utf-8")
    path.chmod(0o755)


class RunTest(TempDirTest):
    maxDiff = None

    def setUp(self):
        super().setUp()
        self.temp = self.temp.resolve()
        self.repo, self.out, self.log = self.temp / "repo", self.temp / "batch", self.temp / "log"
        (self.temp / "actor").write_text(ACTOR, encoding="utf-8")
        programs = self.temp / "bin"
        programs.mkdir()
        for name, text in PROGRAMS.items():
            executable(programs / name, f"#!/bin/sh\n{text}\n")
        executable(self.temp / "shell", '#!/bin/sh\nexport ANTHROPIC_API_KEY="${FAKE_SHELL_KEY:-}"\nexec /bin/sh -c "$3"\n')
        member = self.temp / "home/projects/-x-agents-m-1"
        member.mkdir(parents=True)
        (member / "s.jsonl").write_text("{}\n")
        self.environment = {
            **self.kept, "PATH": f"{programs}:{os.environ['PATH']}", "CLAUDE_CONFIG_DIR": str(self.temp / "home"),
            "OC_AGENT_ENV_SHELL": str(self.temp / "shell"), "OC_SG_LIVE_AGENT": "1", "FAKE_RUN": "good",
            "FAKE_LOG": str(self.log), "FAKE_ACTOR": str(self.temp / "actor"),
        }
        shutil.copytree(self.template, self.repo)
        self.first_commit = self.git("rev-parse", "HEAD")

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.kept = {name: value for name, value in os.environ.items()
                    if not name.startswith(("OC_", "ANTHROPIC_", "FAKE_", "GIT_"))}
        temp = tempfile.TemporaryDirectory(prefix="evals-test-")
        cls.addClassCleanup(temp.cleanup)
        cls.template = cls.repo = Path(temp.name) / "repo"
        for folder in ("seeds", "bin", "e2e_test/seven_gate", "server/ocserverd"):
            (cls.repo / folder).mkdir(parents=True)
        shutil.copy(evals.REPO / "bin/build-seedsdist", cls.repo / "bin")
        cls.write_seeds(cls.repo / "seeds", SEEDS)
        (cls.repo / "oc.toml").write_text("[server]\nport = 59731\n")
        (cls.repo / "e2e_test/seven_gate/run.sh").write_text(RUN_SH, encoding="utf-8")
        cls.git("init", "-q")
        cls.commit()

    @staticmethod
    def write_seeds(folder, files):
        folder.mkdir(exist_ok=True)
        for name, text in files.items():
            (folder / name).write_text(text)

    @classmethod
    def git(cls, *arguments, repo=None):
        return subprocess.run(["git", "-C", str(repo or cls.repo), *arguments], env=cls.kept, check=True,
                              capture_output=True, text=True).stdout.strip()

    @classmethod
    def commit(cls, repo=None):
        cls.git("add", "seeds", "bin", "e2e_test", repo=repo)
        cls.git("-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "x",
                repo=repo)

    def arguments(self, *options, scenes=("q61-now",), models=("opus56",)):
        chosen = [part for scene in scenes for part in ("--scene", scene)] + [
            part for model in models for part in ("--model", model)]
        return ["run", *chosen, "--out", str(self.out), *options]

    def run_batch(self, *options, environment=(), **chosen):
        """(exit code, stdout, stderr) of eval.py run."""
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, {**self.environment, **dict(environment)}, clear=True), \
                mock.patch.object(evals.batch, "POLL_SECONDS", 0.02), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = evals.main(self.arguments(*options, **chosen), repo=self.repo)
        return code, out.getvalue(), err.getvalue()

    def started(self):
        return [line for line in self.log.read_text().splitlines() if line.startswith("q")] if self.log.exists() else []

    def directories(self):
        return sorted(path.name for path in self.out.iterdir())


class PlanTest(RunTest):
    def test_without_the_switch_the_runs_are_listed_and_nothing_happens(self):
        for value in ("", "true"):
            with self.subTest(value):
                code, out, err = self.run_batch(
                    "--text", "new=seeds", "--text", f"old={self.first_commit}", "--count", "2",
                    environment={"OC_SG_LIVE_AGENT": value, "FAKE_LOGIN": "false"}, scenes=("q61-now", "q39-resume"))
                self.assertEqual((code, err), (0, ""))
                self.assertEqual(out.count(": to run\n"), 8)
                self.assertIn("[evals] 8 runs, 8 of them still to run: at most 68 minutes of watching", out)
                self.assertIn("[evals] Nothing was started.", out)
                self.assertFalse(self.out.exists())
                self.assertFalse(self.log.exists())
                self.assertFalse((self.repo / "e2e_test/.state").exists())

    def test_all_means_every_scene(self):
        _, out, _ = self.run_batch(environment={"OC_SG_LIVE_AGENT": ""}, scenes=("all",))
        self.assertEqual(out.count(": to run\n"), len(runs.SCENES))

    def test_versions_alternate_and_get_the_same_names_and_numbers(self):
        texts = ("--text", "new=seeds", "--text", f"old={self.first_commit}")
        chosen = dict(models=("codex:gpt-6.2-sol:high",))
        _, out, _ = self.run_batch(*texts, "--count", "6", environment={"OC_SG_LIVE_AGENT": ""}, **chosen)
        listed = [line.split()[1:3] for line in out.splitlines() if line.endswith(": to run")]
        self.assertEqual(listed, [
            [f"q61-now-{text}-codex_gpt-6.2-sol_high-{number}", f"(q61-now-{variant}):"]
            for number, variant in enumerate((1, 2, 3, 4, 5, 1), 1) for text in ("new", "old")])

        code, out, err = self.run_batch(*texts, "--count", "2", environment={"OC_SG_ACTOR": "actors/stub.sh"}, **chosen)
        self.assertEqual((code, err), (0, ""), out)
        self.assertEqual(self.started(), [f"q61-now-{variant} codex gpt-6.2-sol high 59731 unset" for variant in (1, 1, 2, 2)])
        self.assertEqual([line.split()[-1] for line in out.splitlines() if "/4 " in line], [name for name, _ in listed[:4]])

    def test_wrong_options_are_refused_before_anything_starts(self):
        (self.temp / "typo").mkdir()
        (self.temp / "typo/boot_sequnce.md").write_text("x")
        (self.temp / "empty").mkdir()
        (self.temp / "nothing").write_text("\n")
        cases = {
            "unknown scene q61-now-1": dict(scenes=("q61-now-1",)),
            "unknown model 'opus'": dict(models=("opus",)),
            "'sol' is a model family: give the full id": dict(models=("codex:sol:low",)),
            "is neither a folder nor a commit": ("--text", "new=no-such-commit"),
            "is not <name>=<folder or commit>": ("--text", "seeds"),
            "typo has boot_sequnce.md": ("--text", f"new={self.temp / 'typo'}"),
            "empty has no .md file": ("--text", f"new={self.temp / 'empty'}"),
            "every --text needs its own name": ("--text", "a=seeds", "--text", "a=seeds"),
            "--count must be at least 1": ("--count", "0"),
            "is not <name of a --text>=<file>": ("--user-additions", f"new={self.temp / 'actor'}"),
            "is given twice for 'current'": ("--user-additions", f"current={self.temp / 'actor'}") * 2,
            "nothing is empty": ("--user-additions", f"current={self.temp / 'nothing'}"),
        }
        for message, case in cases.items():
            with self.subTest(message):
                code, _, err = self.run_batch(**case) if isinstance(case, dict) else self.run_batch(*case)
                self.assertEqual(code, 1)
                self.assertIn(message, err)
        self.assertFalse(self.out.exists())


class FinishedRunTest(RunTest):
    def test_user_additions_reach_only_the_station_of_their_text_and_cannot_change_in_a_batch(self):
        additions = self.temp / "additions.md"
        additions.write_text("ask first")
        options = ("--text", "with=seeds", "--text", "without=seeds", "--user-additions", f"with={additions}")
        code, out, err = self.run_batch(*options, environment={"OC_SG_USER_ADDITIONS": str(self.temp / "actor")})
        self.assertEqual((code, err), (0, ""), out)
        self.assertEqual([line for line in self.log.read_text().splitlines() if line.startswith("additions")], ["additions ask first"])
        recorded = {text: json.loads((self.out / f"q61-now-{text}-opus56-1/run.json").read_text())["user_additions"]
                    for text in ("with", "without")}
        self.assertEqual(recorded, {"with": hashlib.sha256(b"ask first").hexdigest(), "without": None})
        additions.write_text("never ask")
        for changed in (options, options[:4]):
            code, _, err = self.run_batch(*changed)
            self.assertEqual(code, 1)
            self.assertIn("text 'with' is not what", err)

    def test_each_source_of_a_text_gives_a_whole_set_of_seeds(self):
        self.write_seeds(self.repo / "seeds", {"boot_sequence.md": "boot 2\n", "offboard.md": "bye 2\n"})
        self.commit(self.repo)
        self.write_seeds(self.temp / "candidate", {"system_interaction.md": "rules 3\n"})
        elsewhere = self.temp / "other-clone"
        elsewhere.mkdir()
        self.write_seeds(elsewhere / "seeds", {"system_interaction.md": "another clone\n"})
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(elsewhere)
        code, out, err = self.run_batch("--text", "now=seeds", "--text", f"old={self.first_commit[:9]}",
                                        "--text", f"candidate={self.temp / 'candidate'}")
        self.assertEqual((code, err), (0, ""), out)
        now = {**SEEDS, "boot_sequence.md": "boot 2\n", "offboard.md": "bye 2\n"}
        for text, files in {"now": now, "old": SEEDS, "candidate": {**now, "system_interaction.md": "rules 3\n"}}.items():
            run = self.out / f"q61-now-{text}-opus56-1"
            with self.subTest(text):
                self.assertEqual({path.name: path.read_text() for path in (run / "seeds").iterdir()}, files)
                self.assertEqual(json.loads((run / "run.json").read_text())["seeds"], {
                    name: hashlib.sha256(files[name].encode()).hexdigest()
                    for name in ("system_interaction.md", "boot_sequence.md", "boot_sequence_codex.md")})
        self.assertIn("[evals] text now = seeds: the same as seeds/\n", out)
        self.assertIn(f"[evals] text old = {self.first_commit[:9]}: differs from seeds/ in boot_sequence.md, offboard.md\n", out)

    def test_a_finished_run_says_what_it_measured_and_keeps_the_transcript(self):
        code, out, _ = self.run_batch()
        self.assertEqual(code, 0, out)
        run = self.out / "q61-now-current-opus56-1"
        described = json.loads((run / "run.json").read_text())
        self.assertEqual({name: value for name, value in described.items() if name not in ("seeds", "criteria")}, {
            "scene": "q61-now", "variant": 1, "text": "current", "runtime": "claude", "model": "claude-opus-5-6",
            "effort": "low", "commit": self.first_commit, "user_additions": None, "end_phase": "complete"})
        self.assertEqual((run / "member-session/s.jsonl").read_text(), "{}\n")
        self.assertFalse((run / "codex-home/auth.json").is_symlink())
        self.assertEqual([path.stat().st_mode & 0o777 for path in (self.out, run)], [0o700, 0o700])
        self.assertTrue(out.endswith("[evals] 1 measured, 0 not measured, 0 failed, 0 not started\n"), out)

    def test_the_same_command_continues_and_never_repeats_or_overwrites(self):
        code, out, _ = self.run_batch(environment={"FAKE_RUN": "crash"})
        self.assertEqual(code, 1)
        failed = self.out / "q61-now-current-opus56-1"
        self.assertIn(f"[evals] failed attempt, kept: {failed}: run.sh ended with 2: read {failed / 'run.log'}\n", out)
        self.assertIn("[evals] 0 measured, 0 not measured, 1 failed, 0 not started\n", out)
        (failed / "mine").touch()

        code, out, _ = self.run_batch("--count", "2")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.directories(), [
            "q61-now-current-opus56-1", "q61-now-current-opus56-1-retry1", "q61-now-current-opus56-2"])
        self.assertEqual((failed / "outer.rc").read_text(), "2\n")
        self.assertTrue((failed / "mine").exists())
        self.assertIn("[evals] 2 measured, 0 not measured, 0 failed, 0 not started\n", out)

        code, out, _ = self.run_batch("--count", "2")
        self.assertEqual((code, len(self.started())), (0, 3), out)

    def test_a_run_that_the_service_cut_off_is_kept_and_runs_again(self):
        overloaded.plant(self.temp / "session", "hung-after-the-work")
        hung = {"FAKE_RUN": "overloaded", "FAKE_SESSION": str(self.temp / "session")}
        code, out, _ = self.run_batch(environment=hung, models=("sol62",))
        first = self.out / "q61-now-current-sol62-1"
        said = f"failed attempt, kept: {first}: the service cut the member off in its last turn (server_overloaded)\n"
        self.assertEqual(code, 1)
        self.assertIn(said, out)
        self.assertIn("[evals] 0 measured, 0 not measured, 1 failed, 0 not started\n", out)

        code, out, _ = self.run_batch(models=("sol62",))
        self.assertEqual(code, 0, out)
        self.assertEqual(self.directories(), ["q61-now-current-sol62-1", "q61-now-current-sol62-1-retry1"])
        self.assertIn(said, out)
        self.assertIn("[evals] 1 measured, 0 not measured, 0 failed, 0 not started\n", out)

        code, out, err = self.run_batch("--count", "4", environment=hung, models=("sol62",))
        self.assertEqual((code, len(self.started())), (1, 5), out)
        self.assertIn("3 runs failed in a row", err)

    def test_a_run_that_measured_nothing_is_counted_and_not_repeated(self):
        code, out, _ = self.run_batch(environment={"FAKE_RUN": "not-measured"})
        self.assertEqual(code, 0)
        self.assertIn("q61-now-current-opus56-1: ended in phase 'not-measured final-readback'\n", out)
        self.assertIn("[evals] 0 measured, 1 not measured, 0 failed, 0 not started\n", out)
        self.run_batch()
        self.assertEqual(len(self.started()), 1)

    def test_a_name_cannot_get_another_text_later(self):
        self.run_batch()
        self.write_seeds(self.repo / "seeds", {"offboard.md": "other\n"})
        code, _, err = self.run_batch("--count", "2")
        self.assertEqual(code, 1)
        self.assertIn("text 'current' is not what ", err)
        self.assertEqual(len(self.started()), 1)


class StopTest(RunTest):
    def test_a_station_with_another_text_is_taken_down_and_stops_the_batch(self):
        cases = {
            "other-folder": "the station was built from ", "other-content": " does not hold the text of ",
            "silent": " does not say which text the station was built from", "no-station": "no member could be set up: read ",
        }
        for behaviour, message in cases.items():
            with self.subTest(behaviour):
                self.out, self.log = self.temp / behaviour, self.temp / f"{behaviour}.log"
                before = time.monotonic()
                code, out, err = self.run_batch(
                    "--count", "2", environment={"FAKE_RUN": behaviour, "FAKE_LOG": str(self.log)})
                self.assertLess(time.monotonic() - before, 20)
                self.assertEqual(code, 1)
                self.assertIn(message, err)
                self.assertEqual(len(self.started()), 1)
                self.assertIn("run.sh cleaned up", self.log.read_text())
                self.assertEqual(list(self.out.glob("*/run.json")), [])
                self.assertIn("[evals] 0 measured, 0 not measured, 1 failed, 1 not started\n", out)

    def test_a_login_that_a_member_could_still_use_stops_the_batch_before_a_run(self):
        executable(self.temp / "shell", '#!/bin/sh\nexit 1\n')
        code, _, err = self.run_batch()
        self.assertEqual((code, len(self.started())), (1, 0))
        self.assertIn("lib/member_env.py", err)

    def test_what_the_shell_that_starts_the_batch_holds_does_not_reach_the_member(self):
        executable(self.temp / "warden", "#!/bin/sh\nenv\n")
        secret = dict.fromkeys(("GITHUB_TOKEN", "JIRA_BASIC_TOKEN", "SSH_AUTH_SOCK", "OC_LOCAL_SECRET"), "of-the-owner")
        station = dict.fromkeys(("OC_BASE", "OC_ID", "OC_TOKEN", "OC_WARDEN_TOKFILE", "OC_NAMESPACE", "OC_LOCAL_PORT"), "real-station")
        code, out, _ = self.run_batch(environment={
            **secret, **station, "MONKEY": "1", "FAKE_RUN": "warden", "FAKE_WARDEN": str(self.temp / "warden"),
            "FAKE_LIB": str(evals.REPO / "e2e_test/seven_gate/lib")})
        self.assertEqual(code, 0, out)
        given = (self.out / "q61-now-current-opus56-1/warden.log").read_text()
        self.assertIn("MONKEY=1\n", given)
        self.assertIn("OC_NAMESPACE=ns\n", given)
        self.assertEqual([line for line in given.splitlines() if "of-the-owner" in line or "real-station" in line], [])

    def test_a_secret_that_run_sh_would_be_given_stops_the_batch(self):
        with mock.patch.object(evals.batch, "environment", lambda *_: {"GITHUB_TOKEN": "x"}):
            code, _, err = self.run_batch()
        self.assertEqual((code, len(self.started())), (1, 0))
        self.assertIn("GITHUB_TOKEN", err)

    def test_three_failures_in_a_row_stop_the_batch(self):
        code, _, err = self.run_batch("--count", "5", environment={"FAKE_RUN": "crash"})
        self.assertEqual((code, len(self.started())), (1, 3))
        self.assertIn("3 runs failed in a row", err)

    def test_missing_requirements_are_all_named_and_nothing_starts(self):
        (self.repo / "oc.toml").unlink()
        (self.temp / "bin/codex").unlink()
        only_ours = self.temp / "tools"
        only_ours.mkdir()
        (only_ours / "git").symlink_to(subprocess.run(["which", "git"], capture_output=True, text=True).stdout.strip())
        (self.temp / "bin/pdftotext").unlink()
        code, _, err = self.run_batch(models=("opus56", "sol62"), environment={
            "ANTHROPIC_API_KEY": "x", "FAKE_LOGIN": "false", "PATH": f"{self.temp / 'bin'}:{only_ours}:/bin"})
        self.assertEqual(code, 1)
        for problem in ("ANTHROPIC_API_KEY is set", "oc.toml is missing", "pdftotext is not on PATH",
                        "claude is not logged in", "codex is not on PATH"):
            self.assertIn(problem, err)
        self.assertNotIn("jane@example.com", err)
        self.assertFalse(self.out.exists())

    def test_a_key_that_only_the_members_shell_sets_is_found(self):
        code, _, err = self.run_batch(environment={"FAKE_SHELL_KEY": "set"})
        self.assertEqual((code, self.started()), (1, []))
        self.assertIn("ANTHROPIC_API_KEY is set here or in your shell's startup files", err)

    def test_a_station_that_is_already_up_is_left_alone(self):
        state = self.repo / "e2e_test/.state"
        state.mkdir()
        (state / "tmux.socket").touch()
        code, _, err = self.run_batch()
        self.assertEqual((code, self.started()), (1, []))
        self.assertIn("an e2e station is already up", err)

    def test_an_interrupt_and_a_second_one_let_run_sh_clean_up(self):
        program = f"import sys, pathlib; sys.path.insert(0, {str(EVALS)!r}); import eval as e; " \
                  f"sys.exit(e.main(sys.argv[1:], repo=pathlib.Path({str(self.repo)!r})))"
        command = subprocess.Popen(
            [sys.executable, "-B", "-c", program, *self.arguments("--count", "2")], text=True,
            env={**self.environment, "FAKE_RUN": "slow"}, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.addCleanup(command.kill)
        run = self.out / "q61-now-current-opus56-1"
        self.wait_for(run / "observer")
        command.send_signal(signal.SIGTERM)
        command.send_signal(signal.SIGINT)
        out, err = command.communicate(timeout=20)
        self.assertEqual((command.returncode, err), (1, ""), out)
        self.assertEqual(self.log.read_text().splitlines()[1:], ["actor found its warden", "run.sh cleaned up"])
        self.assertEqual((run / "outer.rc").read_text(), "143\n")
        self.assertIn(f"failed attempt, kept: {run}: interrupted\n", out)
        self.assertIn("[evals] 0 measured, 0 not measured, 1 failed, 1 not started\n", out)
        for left in ("owned-pids", "observer"):
            with self.assertRaises(ProcessLookupError, msg=left):
                os.kill(int((run / left).read_text()), 0)

    def test_stop_requests_during_a_print_are_noted_and_announced_once(self):
        # stdout is a full pipe, so a print stays blocked until the thread reads: both signals arrive inside it.
        program = f"""if True:
            import os, signal, sys, threading, time
            sys.path.insert(0, {str(EVALS / "lib")!r})
            import batch
            shown = os.dup(1)
            reader, writer = os.pipe()
            os.dup2(writer, 1)
            os.close(writer)
            os.set_blocking(1, False)
            try:
                while True:
                    os.write(1, bytes(1))
            except BlockingIOError:
                os.set_blocking(1, True)
            main = threading.main_thread().ident
            def stop_twice_then_read():
                for number in (signal.SIGTERM, signal.SIGINT):
                    time.sleep(0.5)
                    signal.pthread_kill(main, number)
                time.sleep(0.5)
                while part := os.read(reader, 65536):
                    os.write(shown, part.replace(bytes(1), b""))
            thread = threading.Thread(target=stop_twice_then_read, daemon=True)
            try:
                with batch.Interrupt() as interrupt:
                    thread.start()
                    print("a run starts", flush=True)
            finally:
                os.close(1)
                thread.join()
            sys.exit(0 if interrupt.requested else 3)
        """
        ended = subprocess.run([sys.executable, "-B", "-c", program], capture_output=True, text=True, timeout=20)
        self.assertEqual((ended.returncode, ended.stderr), (0, ""))
        self.assertEqual(sorted(ended.stdout.splitlines()), [
            "[evals] stopping: waiting for run.sh to take down the member, the warden and the station", "a run starts"])

    def test_every_folder_starts_its_actor_the_way_an_interrupt_looks_for_it(self):
        # Without a match an interrupt waits until the actor has watched the member for its whole time.
        for scene in {entry["folder"]: name for name, entry in runs.SCENES.items()}.values():
            with self.subTest(scene):
                found = harness.find_scene(f"{scene}-1")
                files = harness.load_carrier(EVALS / "scenes" / found.folder / "carrier.py").build(found)
                self.assertIn('ACTOR="$HERE/actors/live.sh"\n', files["run.sh"])
                self.assertRegex(files["run.sh"], r"(?m)^(OC_SG_PEER=\S+ )?run_actor$")

    def test_an_interrupt_finds_the_actor_that_the_shared_step_starts(self):
        actor = self.temp / "actors/live.sh"
        actor.parent.mkdir()
        actor.write_text('trap "exit 7" TERM\necho up\nwhile :; do sleep 0.1; done\n', encoding="utf-8")
        carrier = subprocess.Popen(
            ["/bin/bash", "-c", 'set -uo pipefail; . "$EVALS_LIB/scene_steps.sh"; run_actor; exit "$actor_rc"'],
            env={"PATH": os.environ["PATH"], "EVALS_LIB": str(EVALS / "lib"), "RUN_DIR": str(self.temp), "AGENT": "m-1",
                 "ACTOR": str(actor), "BASE": "-", "OWNER_TOK": "-", "GOT_RUNTIME": "-", "OC_SG_NAMESPACE": "-"},
            stdout=subprocess.DEVNULL)
        self.addCleanup(carrier.kill)
        self.wait_for(self.temp / "actor.log")
        batch.Stopper(carrier.pid, self.temp).stop()
        self.assertEqual(carrier.wait(timeout=20), 7)

    def wait_for(self, path):
        deadline = time.monotonic() + 20
        while not (path.exists() and path.read_text()):
            self.assertLess(time.monotonic(), deadline, f"{path} never came")
            time.sleep(0.05)


del RunTest, TempDirTest  # base classes only: unittest would run them again from here


if __name__ == "__main__":
    unittest.main()

"""Every scene generates its harness from the current seven_gate scripts, and a lost cut point is an error.

Only files are generated: no station, no member, no model.
"""

from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stdout
from functools import cache
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock

EVALS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(EVALS / "lib"))
import harness

SEVEN_GATE = EVALS.parent
PARALLEL_SCENES = 4


def generate(out, scene, seven_gate=SEVEN_GATE):
    return subprocess.run(
        [sys.executable, "-B", str(seven_gate / "evals/lib/harness.py"), str(out), scene],
        capture_output=True, text=True, encoding="utf-8",
    )


@cache
def compiled(script):
    return compile(Path(script).read_bytes(), script, "exec")


HELPER_LOCK = threading.Lock()  # a helper gets the stdin, stdout and arguments of this whole process


def run_helper(script, args, stdin):
    """Run a Python script as python3 would, without starting one; give its exit code and its output."""
    with HELPER_LOCK, redirect_stdout(io.StringIO()) as output, mock.patch.multiple(
            sys, argv=[script, *args], stdin=io.StringIO(stdin), path=[str(Path(script).parent), *sys.path]):
        try:
            exec(compiled(script), {"__name__": "__main__", "__file__": script})
        except SystemExit as end:
            if isinstance(end.code, str):
                print(end.code, file=sys.stderr)
                return 1, ""
            return end.code or 0, output.getvalue()
        return 0, output.getvalue()


class TempDirTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="evals-test-")
        self.addCleanup(temp.cleanup)
        self.temp = Path(temp.name)


class GenerateTest(TempDirTest):
    def test_every_variant_of_every_scene_gives_a_harness_that_parses(self):
        names = json.loads((EVALS / "scenes.json").read_text(encoding="utf-8"))
        scenes = [f"{name}-{variant}" for name in names for variant in range(1, 6)]
        self.assertGreater(len(scenes), 0)
        # In this process, because a Python start per scene would be most of the time of the test.
        # generate itself runs bash -n on every script; CutPointTest holds it to that.
        with ThreadPoolExecutor(PARALLEL_SCENES) as pool:
            results = [(scene, pool.submit(harness.generate, self.temp / scene, scene)) for scene in scenes]
        for scene, result in results:
            with self.subTest(scene):
                result.result()
                out = self.temp / scene
                for linked in ("lib/window.sh", "collect.py", "friction.md"):
                    self.assertTrue((out / linked).is_file(), linked)
                self.assertIn(f"SCENE={scene}\n", (out / "scene.sh").read_text(encoding="utf-8"))

    def test_unknown_scene_or_variant_is_refused_and_writes_nothing(self):
        for scene in ("q61-wait", "q61-wait-0", "q61-wait-6", "no-such-scene-1"):
            with self.subTest(scene):
                result = generate(self.temp / "out", scene)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(
                    result.stderr,
                    f"[evals] FATAL: unknown scene {scene!r}: use a name from scenes.json followed by -1 to -5\n",
                )
                self.assertFalse((self.temp / "out").exists())

    def test_existing_harness_is_not_overwritten(self):
        (self.temp / "out").mkdir()
        self.assertEqual(generate(self.temp / "out", "q61-now-1").returncode, 1)
        self.assertEqual(list((self.temp / "out").iterdir()), [])


class CutPointTest(TempDirTest):
    """The harness is cut out of scripts that are edited for other reasons, comments included."""

    CUT_POINTS = (
        ("run.sh", "# 2a. A STANDING"),
        ("run.sh", "# 4. collector FIRST"),
        ("run.sh", "# 4b. THE OWNER"),
        ("run.sh", "set -uo pipefail"),
        ("run.sh", 'E2E="$HERE/.."'),
        ("run.sh", '. "$HERE/lib/window.sh"'),
        ("run.sh", 'ACTOR="${OC_SG_ACTOR:-$HERE/actors/stub.sh}"'),
        ("run.sh", 'bash "$E2E/setup.sh"'),
        ("actors/live.sh", 'REPO_ROOT="$(cd "$SG/../.." && pwd)"'),
        ("actors/live.sh", "  local peer="),
        ("actors/live.sh", 'ASSIGNMENT="$(sed'),
        ("actors/live.sh", "# ── 2. a machine"),
        ("actors/live.sh", 'say "waiting for the agent to walk the path'),
        ("lib/http.sh", "-H 'Content-Type: application/json' --data-binary \"$body\""),
    )

    def setUp(self):
        super().setUp()
        self.copy = self.temp / "seven_gate"
        shutil.copytree(SEVEN_GATE, self.copy, ignore=shutil.ignore_patterns("runs", "__pycache__"))

    def test_missing_cut_point_is_an_error_that_names_it(self):
        self.assertEqual(generate(self.temp / "untouched", "q61-now-1", self.copy).returncode, 0)
        for script, text in self.CUT_POINTS:
            with self.subTest(script=script, text=text):
                original = (self.copy / script).read_text(encoding="utf-8")
                (self.copy / script).write_text(original.replace(text, "REWORDED"), encoding="utf-8")
                result = generate(self.temp / "out", "q61-now-1", self.copy)
                (self.copy / script).write_text(original, encoding="utf-8")
                self.assertEqual(result.returncode, 1)
                self.assertIn("cut point", result.stderr)
                self.assertIn(repr(text), result.stderr)
                self.assertFalse((self.temp / "out").exists())

    def test_a_script_that_does_not_parse_is_an_error_that_names_it(self):
        for script, broken in (
            ("run.sh", "run.sh"), ("actors/live.sh", "actors/live.sh"), ("lib/http.sh", "http-upload.sh"),
        ):
            with self.subTest(script):
                original = (self.copy / script).read_text(encoding="utf-8")
                (self.copy / script).write_text(original.replace("\n", "\nif true; then\n", 1), encoding="utf-8")
                result = generate(self.temp / "out", "q61-now-1", self.copy)
                (self.copy / script).write_text(original, encoding="utf-8")
                shutil.rmtree(self.temp / "out")
                self.assertEqual(result.returncode, 1)
                self.assertIn(f"'-n', '{(self.temp / 'out').resolve() / broken}'", result.stderr)


class SceneVariableTest(TempDirTest):
    """run.sh up to the end of its OC_SG_SCENE block, with a stand-in generator: nothing real is started."""

    def setUp(self):
        super().setUp()
        source = (SEVEN_GATE / "run.sh").read_text(encoding="utf-8")
        head, end, _ = source.partition("# end OC_SG_SCENE.\n")
        self.assertTrue(end, "run.sh has no '# end OC_SG_SCENE.' line")
        (self.temp / "run.sh").write_text(head + "echo purchasing scene\n", encoding="utf-8")
        self.set_generator(
            "import pathlib, sys\n"
            "out = pathlib.Path(sys.argv[1]); out.mkdir()\n"
            "(out / 'run.sh').write_text('echo \"harness of ' + sys.argv[2] + ' in $OC_SG_RUN_DIR, "
            "scene variable ${OC_SG_SCENE-cleared}\"; exit 7')\n"
        )

    def set_generator(self, code):
        (self.temp / "evals/lib").mkdir(parents=True, exist_ok=True)
        (self.temp / "evals/lib/harness.py").write_text(code, encoding="utf-8")

    def run_head(self, **variables):
        env = {key: value for key, value in os.environ.items() if not key.startswith("OC_")}
        result = subprocess.run(
            ["/bin/bash", str(self.temp / "run.sh")], env={**env, **variables}, capture_output=True, text=True,
        )
        return result.returncode, result.stdout

    def test_without_the_variable_the_purchasing_scene_runs(self):
        self.assertEqual(self.run_head(), (0, "purchasing scene\n"))
        self.assertEqual(self.run_head(OC_SG_SCENE=""), (0, "purchasing scene\n"))
        self.assertFalse((self.temp / "runs").exists())

    def test_with_the_variable_the_harness_of_that_scene_runs_instead(self):
        run = self.temp.resolve() / "my-run"
        self.assertEqual(
            self.run_head(OC_SG_SCENE="q61-now-2", OC_SG_RUN_DIR=str(run)),
            (7, f"harness of q61-now-2 in {run}, scene variable cleared\n"),
        )

    def test_without_a_run_dir_a_new_one_is_made_under_runs(self):
        result = self.run_head(OC_SG_SCENE="q61-now-2")
        [run] = (self.temp / "runs").iterdir()
        self.assertEqual(result, (7, f"harness of q61-now-2 in {run}, scene variable cleared\n"))

    def test_a_failed_generation_starts_nothing(self):
        self.set_generator("raise SystemExit('no such scene')\n")
        self.assertEqual(self.run_head(OC_SG_SCENE="nope-1"), (2, ""))


if __name__ == "__main__":
    unittest.main()

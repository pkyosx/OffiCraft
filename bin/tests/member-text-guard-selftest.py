#!/usr/bin/env python3
"""bin/member-text-guard.py against a small git repository. GitHub is not asked: each test gives its answer."""

import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest import mock

SOURCE = Path(__file__).resolve().parents[1] / "member-text-guard.py"
spec = importlib.util.spec_from_file_location("member_text_guard", SOURCE)
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)

RULES, OTHER = "seeds/system_interaction.md", "seeds/offboard.md"


def catalog(parameter="Who gets it.", **descriptions):
    schema = {"type": "object", "properties": {"to": {"type": "string", "description": parameter}}}
    return json.dumps({"tools": [{"name": name, "description": text, "inputSchema": schema}
                                 for name, text in descriptions.items()]})


class MemberTextGuardTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(folder.name)
        self.git("init", "-q", "-b", "main")
        self.commit({RULES: "ask first\n", OTHER: "bye\n", guard.SNAPSHOT: "package main\n", "README.md": "hi\n",
                     guard.CATALOG: catalog(get_chat="Read chat.", post_chat="Send chat.")})
        self.main_moves_here()
        self.git("checkout", "-q", "-b", "work")

    def git(self, *arguments):
        subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@localhost", *arguments], check=True,
                       capture_output=True)

    def commit(self, files):
        for name, text in files.items():
            path = Path(name)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.unlink(missing_ok=True) if text is None else path.write_text(text, encoding="utf-8")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "change")

    def main_moves_here(self):
        self.git("update-ref", "refs/remotes/origin/main", "HEAD")

    def run_guard(self, description, now=None, event="pull_request"):
        """The run started with this description. `now` is what GitHub answers when asked, or the error."""
        started = Path(".git/event.json")
        started.write_text(json.dumps({"pull_request": {"body": description, "url": "https://api/pulls/1"}}))
        ask = mock.Mock(side_effect=[now if now is not None else description or ""])
        shown = io.StringIO()
        with mock.patch.dict(os.environ, {"GITHUB_EVENT_NAME": event, "GITHUB_EVENT_PATH": str(started)}), \
                contextlib.redirect_stdout(shown), contextlib.redirect_stderr(shown):
            code = guard.main(ask)
        self.asked = [call.args for call in ask.call_args_list]
        return code, shown.getvalue()

    def fingerprint(self):
        return guard.fingerprint(guard.changed("origin/main"))

    def test_other_changes_need_nothing(self):
        self.commit({"README.md": "hello\n", "server/ocserverd/main.go": "package main\n", "seeds/picture.txt": "x"})
        code, shown = self.run_guard("")
        self.assertEqual((code, self.asked, "no text that members read changed" in shown), (0, [], True), shown)

    def test_each_kind_of_text_needs_a_line(self):
        for name, files in {
            RULES: {RULES: "do it\n"},
            "seeds/new.md": {"seeds/new.md": "new\n"},
            OTHER: {OTHER: None},
            guard.SNAPSHOT: {guard.SNAPSHOT: "package other\n"},
            "tool post_chat": {guard.CATALOG: catalog(get_chat="Read chat.", post_chat="Send it.")},
            "tool get_chat": {guard.CATALOG: catalog(post_chat="Send chat.")},
        }.items():
            with self.subTest(name):
                self.git("checkout", "-q", "-B", "work", "origin/main")
                self.commit(files)
                code, shown = self.run_guard("## What\nBetter wording.")
                self.assertEqual((code, list(guard.changed("origin/main"))), (1, [name]), shown)
                self.assertIn(f"Member text measured: {self.fingerprint()}", shown)

    def test_the_description_of_a_parameter_needs_a_line(self):
        self.commit({guard.CATALOG: catalog("A member id.", get_chat="Read chat.", post_chat="Send chat.")})
        code, shown = self.run_guard("")
        self.assertEqual((code, list(guard.changed("origin/main"))), (1, ["tool get_chat", "tool post_chat"]), shown)

    def test_either_line_is_enough(self):
        self.commit({RULES: "do it\n"})
        for description in (f"Member text measured: {self.fingerprint()}\r\n\r\nq32: 5 of 5",
                            f"- **Member text measured:** `{self.fingerprint()}`",
                            "Results below.\nmember text not measured: only a typo"):
            with self.subTest(description):
                self.assertEqual((self.run_guard(description)[0], self.asked), (0, []))

    def test_a_line_without_content_does_not_count(self):
        self.commit({RULES: "do it\n"})
        for description in (None, "", "Member text not measured:\nonly a typo", "Member text not measured: <reason>",
                            "<!--\nMember text not measured: only a typo\n-->", "Member text measured:"):
            with self.subTest(description):
                self.assertEqual(self.run_guard(description)[0], 1)

    def test_a_text_that_changed_after_it_was_measured(self):
        self.commit({RULES: "do it\n"})
        measured = f"Member text measured: {self.fingerprint()}"
        self.commit({RULES: "do it now\n"})
        code, shown = self.run_guard(measured)
        self.assertEqual((code, "changed after they were measured" in shown), (1, True), shown)
        self.assertEqual(self.run_guard(f"{measured}\nMember text not measured: one word since then")[0], 0)

    def test_what_main_changes_meanwhile_counts_only_in_the_same_text(self):
        self.commit({RULES: "do it\n"})
        measured = f"Member text measured: {self.fingerprint()}"
        elsewhere = {OTHER: "see you\n", guard.CATALOG: catalog(get_chat="Look.", post_chat="Send chat.")}
        for files, expected in ((elsewhere, 0), ({RULES: "ask first, always\n"}, 1)):
            with self.subTest(files):
                self.git("checkout", "-q", "--detach", "origin/main")
                self.commit(files)
                self.main_moves_here()
                self.commit({RULES: "do it\n" if expected == 0 else "do it, always\n"})
                self.assertEqual(self.run_guard(measured)[0], expected)

    def test_a_branch_that_is_behind_main_answers_only_for_itself(self):
        self.commit({"README.md": "hello\n"})
        self.git("checkout", "-q", "--detach", "origin/main")
        self.commit({RULES: "do it\n"})
        self.main_moves_here()
        self.git("checkout", "-q", "work")
        code, shown = self.run_guard("")
        self.assertEqual(code, 0, shown)

    def test_a_text_that_moves_to_another_file(self):
        self.commit({guard.SNAPSHOT: None, "server/ocserverd/snapshot.go": "package main\n"})
        code, shown = self.run_guard("Member text not measured: moved")
        self.assertEqual((code, "name the file that replaced it" in shown), (1, True), shown)
        with mock.patch.object(guard, "SNAPSHOT", "server/ocserverd/snapshot.go"):
            self.assertEqual(self.run_guard("Member text not measured: moved")[0], 0)

    def test_outside_a_pull_request_it_only_shows_the_lines(self):
        self.commit({RULES: "do it\n"})
        code, shown = self.run_guard("", event="")
        self.assertEqual((code, self.asked, self.fingerprint() in shown), (0, [], True), shown)
        self.assertIn("NOT CHECKED", shown)

    def test_a_description_edited_after_the_run_started(self):
        self.commit({RULES: "do it\n"})
        self.assertEqual(self.run_guard("", now="Member text not measured: only a typo")[0], 0)
        self.assertEqual(self.asked, [("https://api/pulls/1",)])
        code, shown = self.run_guard("", now=OSError("HTTP 403"))
        self.assertEqual((code, "run this job again later" in shown), (1, True), shown)


if __name__ == "__main__":
    unittest.main()

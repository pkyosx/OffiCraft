"""What a measured member gets of the owner's logins. No station, no member, no model."""

from pathlib import Path
import subprocess
import unittest

from test_harness import TempDirTest

import member_env

OWNER = """#!/bin/sh
export GITHUB_TOKEN=x JIRA_BASIC_TOKEN=x ES_API_KEY_PROD=x DB_PASSWORD=x SENTRY_DSN=x SSH_AUTH_SOCK=/x
export PATH="$HERE/owner:$PATH" MONKEY=1 KEYBOARD=us EDITOR=vi
exec /bin/sh "$2" "$3"
"""


class MemberEnvTest(TempDirTest):
    def setUp(self):
        super().setUp()
        self.temp = self.temp.resolve()
        owner = self.temp / "owner"
        owner.mkdir()
        for tool in member_env.TOOLS:
            self.program(owner / tool, "#!/bin/sh\necho the real one\n")
        self.program(self.temp / "real shell", OWNER.replace("$HERE", str(self.temp)))
        self.shell = member_env.shell(self.temp / "member env", str(self.temp / "real shell"))

    @staticmethod
    def program(path, text):
        path.write_text(text, encoding="utf-8")
        path.chmod(0o755)

    def run_in(self, shell, command):
        return subprocess.run([str(shell), "-i", "-c", command], capture_output=True, text=True)

    def test_a_member_gets_the_environment_without_the_secrets(self):
        self.assertIn("GITHUB_TOKEN", self.run_in(self.temp / "real shell", "env").stdout)
        names = {line.partition("=")[0] for line in self.run_in(self.shell, "env").stdout.splitlines()}
        self.assertLessEqual({"MONKEY", "KEYBOARD", "EDITOR", "HOME"}, names)
        self.assertEqual([name for name in names if member_env.SECRET.search(name)] + sorted(names & {"SSH_AUTH_SOCK"}), [])

    def test_a_tool_with_a_stored_login_says_it_is_not_there(self):
        self.assertEqual(self.run_in(self.temp / "real shell", "gh").stdout, "the real one\n")
        result = self.run_in(self.shell, "gh auth status")
        self.assertEqual((result.returncode, result.stdout, result.stderr), (127, "", "gh: not available on this machine\n"))

    def test_the_command_arrives_whole(self):
        self.assertEqual(self.run_in(self.shell, """printf '%s|' "a b" '$HOME' "it's" """).stdout, "a b|$HOME|it's|")

    def test_the_check_finds_nothing_in_a_cleaned_shell(self):
        self.assertEqual(member_env.still_reachable(self.shell, {}), [])

    def test_the_check_names_a_tool_and_a_variable_that_come_through(self):
        (self.shell.parent / "bin/gh").unlink()
        self.assertIn(str(self.temp / "owner/gh"), member_env.still_reachable(self.shell, {}))
        self.assertIn("GITHUB_TOKEN", member_env.still_reachable(self.temp / "real shell", {}))
        self.assertIn("SSH_AUTH_SOCK", member_env.still_reachable(self.shell, {"SSH_AUTH_SOCK": "/x"}))

    def test_a_shell_that_does_not_start_is_not_taken_for_clean(self):
        self.program(self.shell, "#!/bin/sh\nexit 1\n")
        self.assertEqual(member_env.still_reachable(self.shell, {}), [f"{self.shell} gave no answer"])


if __name__ == "__main__":
    unittest.main()

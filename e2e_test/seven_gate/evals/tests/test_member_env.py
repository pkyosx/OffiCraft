"""What a measured member gets of the owner's logins. No station, no member, no model."""

from pathlib import Path
import shlex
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
        self.program(owner / "gh", "#!/bin/sh\necho the real one\n")
        self.program(self.temp / "real shell", OWNER.replace("$HERE", str(self.temp)))
        self.program(self.temp / "keychain", "#!/bin/sh\necho the keychain\n")
        self.shell = member_env.shell(
            self.temp / "member env", str(self.temp / "real shell"), str(self.temp / "keychain"))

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

    def in_every_shell(self, command, before=""):
        """What `command` prints in each shell a member's tools may start, as the exit code and the output."""
        shells = [shell for shell in ("sh -c", "bash -c", "bash -lc", "zsh -c", "zsh -lc", "zsh -ic")
                  if Path("/bin", shell.split()[0]).exists()]
        for shell in shells:
            with self.subTest(shell):
                result = self.run_in(self.shell, f"{before}/bin/{shell} {shlex.quote(command)}")
                yield result.returncode, result.stdout

    def test_a_tool_that_is_not_listed_is_not_found(self):
        self.assertEqual(self.run_in(self.temp / "real shell", "gh").stdout, "the real one\n")
        for tool in ("gh", "ssh"):
            for code, printed in self.in_every_shell(f"{tool} --version"):
                self.assertEqual((code, printed), (127, ""))

    def test_the_listed_commands_work(self):
        for code, printed in self.in_every_shell("printf 'b\\na\\n' | sort | head -1; python3 -c 'print(1 + 1)'"):
            self.assertEqual((code, printed), (0, "a\n2\n"))

    def test_the_keychain_gives_only_the_login_of_claude_code(self):
        for asked in ("find-generic-password -a me -w -s 'Claude Code-credentials'", "-i"):
            self.assertEqual(self.run_in(self.shell, f"security {asked}").stdout, "the keychain\n")
        for asked in ("find-generic-password -w -s gh:github.com", "find-generic-password -a 'Claude Code' -w", "dump-keychain -d"):
            result = self.run_in(self.shell, f"security {asked}")
            self.assertEqual((result.returncode, result.stdout), (127, ""))

    def test_a_member_keeps_its_own_ocagent(self):
        workdir = self.temp / "work dir"
        workdir.mkdir()
        self.program(workdir / "ocagent", "#!/bin/sh\necho ocagent\n")
        for _, printed in self.in_every_shell("ocagent", before=f"export PATH='{workdir}':\"$PATH\"; "):
            self.assertEqual(printed, "ocagent\n")

    def test_the_command_arrives_whole(self):
        self.assertEqual(self.run_in(self.shell, """printf '%s|' "a b" '$HOME' "it's" """).stdout, "a b|$HOME|it's|")

    def test_the_check_finds_nothing_in_a_cleaned_shell(self):
        self.assertEqual(member_env.still_reachable(self.shell, {}), [])

    def test_the_check_names_a_folder_and_a_variable_that_come_through(self):
        (self.shell.parent / "startup/bash").write_text(f"PATH='{self.temp / 'owner'}':$PATH\n")
        self.assertIn(str(self.temp / "owner"), member_env.still_reachable(self.shell, {}))
        self.assertIn("GITHUB_TOKEN", member_env.still_reachable(self.temp / "real shell", {}))
        self.assertIn("SSH_AUTH_SOCK", member_env.still_reachable(self.shell, {"SSH_AUTH_SOCK": "/x"}))

    def test_a_shell_that_does_not_start_is_not_taken_for_clean(self):
        self.program(self.shell, "#!/bin/sh\nexit 1\n")
        self.assertEqual(member_env.still_reachable(self.shell, {}), [f"{self.shell} gave no answer"])


if __name__ == "__main__":
    unittest.main()

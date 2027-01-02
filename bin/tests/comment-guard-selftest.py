#!/usr/bin/env python3
import contextlib
import importlib.util
import io
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parents[1] / "comment-guard.py"
spec = importlib.util.spec_from_file_location("comment_guard", SOURCE)
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)

FOUND_IN = {
    "a.go": ('package a // one\n/* two\n * three\n */\nvar u = "https://x" + `// no\n/* no */` + "\\"// no"\n'
             "var r = '\"' // four\nvar q = '\\'' // five\n",
             [(1, "one"), (2, "two"), (3, "three"), (7, "four"), (8, "five")]),
    "go.mod": ("module a\nrequire b v1 // indirect\nrequire c v1 // why\n", [(3, "why")]),
    "a.ts": ("const u = 'https://x'; // one\nconst r = /\\/\\//; // two\nconst c = /[/*]/; /* three */\n"
             "const t = `// no ${f(`/* no */`, /* four */ 1)} // no`;\nconst d = a / b; // five\n"
             "const g = <T,>(x: T) => x / 2; // six\nconst n = a! / b; // seven / eight\n"
             "if (x) /'/.test(y); // nine\nconst h = f(x) / 2; // ten\n",
             [(1, "one"), (2, "two"), (3, "three"), (4, "four"), (5, "five"), (6, "six"), (7, "seven / eight"),
              (8, "nine"), (9, "ten")]),
    "a.tsx": ("const a = (\n  <a href=\"https://x\" /* one */ title='//'>\n    https://no // no /* no */ it's\n"
              "    {/* two */}\n    {b ? <b>// no</b> : <></>} // no\n    <i.j k={1} // three\n    />\n  </a>\n); // four\n"
              "const f = <T extends X>(x: T) => x; // five\nconst less = a < b; // six\n"
              "type F = <T>(x: T) => void; // seven\n",
              [(2, "one"), (4, "two"), (6, "three"), (9, "four"), (10, "five"), (11, "six"), (12, "seven")]),
    "a.mjs": ("#!/usr/bin/env node\nconst a = 1; // one\n", [(2, "one")]),
    "a.css": ("/* one */\n.a { background: url(//x/*y*/z); content: '/* no */'; }\n.b { color: red; /* two\n   three */ }\n",
              [(1, "one"), (3, "two"), (4, "three")]),
    "a.sql": ("-- one\nSELECT '-- no', 'it''s -- no', \"-- no\", a - -1; -- two\n/* three */\n",
              [(1, "one"), (2, "two"), (3, "three")]),
    "a.py": ('"""One\n\ntwo."""\nDATA = """\n# no\n"""\n\ndef f():\n    "three"\n    return "# no"  # four\n\n'
             'class C:\n    x = 1\n    """five"""\n\ny = f"{x} # no"\n',
             [(1, "One"), (3, "two."), (9, "three"), (10, "four"), (14, "five")]),
    "printed.py": ('"""Usage: no\n"""\nprint(__doc__)\n\ndef f():\n    """one"""\n', [(6, "one")]),
    "a.sh": ("#!/usr/bin/env bash\n# one\nx=${y#z} n=$# m=${#y} k=a#b # two\necho \"# no $(ls # three\n) # no\" '# no'\n"
             "cat <<EOF # four\n# no\nEOF\ncat <<-'EOF'\n\t# no\n\tEOF\npython3 - \"$x\" <<'PY'\nx = '# no'  # five\nPY\n"
             "z=$(case $x in a) echo;; esac) # six\n(( x = 1 << 2 )) # seven\n[[ $x =~ ^(a)#b ]] # eight\n"
             "echo \"${x:-it's}\" $'it\\'s # no' \\# no # nine\na=( # ten\n)\ncat <<<x # eleven\n",
             [(2, "one"), (3, "two"), (4, "three"), (6, "four"), (13, "five"), (15, "six"), (16, "seven"), (17, "eight"),
              (18, "nine"), (19, "ten"), (21, "eleven")]),
    "b.sh": ("true && \\\n# one\ntrue a\\\n#b\n", [(2, "one")]),
    "tool": ("#!/bin/sh\n# one\n", [(2, "one")]),
    "Makefile": ("# one\nA := b\\#c # two \\\nthree\nall: # four\n\t@echo \"$$#\" '# no' $${x#y}; \\\n\techo # five\n",
                 [(1, "one"), (2, "two \\"), (3, "three"), (4, "four"), (6, "five")]),
    "a.yml": ("a: 'x # no' # one\nb: \"# no\"\nc: it's # two\nd: x#no\njobs:\n  - run: |\n      echo '# no' # three\n"
              "      echo ${{ github.sha }}\n  # four\n  - text: |\n      # no\n  - >- # five\n    # no\ne: 1\n",
              [(1, "one"), (3, "two"), (7, "three"), (9, "four"), (12, "five")]),
    "a.toml": ("# one\na = '# no' # two\nb = '''\n# no\n'''\nc = \"\\\"# no\"\n", [(1, "one"), (2, "two")]),
    "a.html": ("<!-- one -->\n<a title='<!-- no -->'>// no</a>\n<script>\nf('//no'); // two\n</script>\n"
               "<style>/* three */</style>\n", [(1, "one"), (4, "two"), (6, "three")]),
    ".gitignore": ("# one\na#no\n", [(1, "one")]),
    "requirements.txt": ("# one\na==1 # two\n", [(1, "one"), (2, "two")])}

MARKERS = {
    "m.go": "//go:build linux\n\npackage m\n\n//go:generate curl https://x/y\n//go:embed a.txt\nvar a string //nolint:errcheck,staticcheck\n"
            "var (\n\t//go:embed b.txt\n\tb string\n)\n",
    "m.ts": ("/// <reference types=\"vite/client\" />\n// @vitest-environment node\n// @ts-expect-error\n"
             "// eslint-disable-next-line react-hooks/exhaustive-deps, no-console\n// kind-vocab-guard:legacy\n"
             "// UOC_ASSERT id=UOC-RC-SINGLE-TAP screen=chat-page name=one_tap_sends\n"),
    "m.tsx": "const a = <p>{/* eslint-disable-next-line jsx-a11y/alt-text */}</p>;\n",
    "m.py": "#!/usr/bin/env python3\nimport a  # noqa: E402\nimport b  # type: ignore[import]\nx = 1  # pragma: no cover\n",
    "m.sh": "#!/bin/sh\n# shellcheck source=lib/a.sh\n# shellcheck disable=SC2046,SC2064\n",
    "m.sql": "-- +goose Up\n-- +goose StatementBegin\n-- +goose StatementEnd\n-- +goose Down\n",
    "m.yml": "jobs:\n  a:\n    # oc-job-role: not-a-gate\n",
    "m.html": "<!--oc-prepaint-->\n"}

WORDS_BESIDE_A_MARKER = {
    "w.go": ("a() //nolint:errcheck // why\n// go:embed is prose\n", [(1, "why"), (2, "go:embed is prose")]),
    "d.go": ("//go:noinline // why\nfunc a() {}\n//go:nosplit it is hot\nfunc b() {} //go:noinline\n//go:embed a // why\n",
             [(1, "why"), (3, "it is hot"), (4, "go:noinline"), (5, "why")]),
    "d.ts": ("//go:generate any words\n", [(1, "go:generate any words")]),
    "d.mod": ("module a\nrequire b v1 // indirect why\n", [(2, "indirect why")]),
    "d.sql": ("-- +goose Up why\n", [(1, "why")]),
    "d.sh": ("# shellcheck disable=SC2046 why\n", [(1, "why")]),
    "w.ts": ("// @ts-expect-error — why\n// eslint-disable-next-line no-console -- why\n"
             "// UOC_ASSERT id=UOC-A screen=chat-page name=sends why\n",
             [(1, "— why"), (2, "why"), (3, "UOC_ASSERT id=UOC-A screen=chat-page name=sends why")]),
    "w.py": ("import a  # noqa: E402 (why)\nb = 1  # type: ignore[keeps the old shape]\nc = 1  # type: ignore[a-b, c] why\n"
             "d = 1  # pragma: no cover why\n",
             [(1, "(why)"), (2, "[keeps the old shape]"), (3, "why"), (4, "why")])}

ONE_COMMENT = {
    "a.go": "package a\n\n// {}\n", "a.ts": "f();\n\n// {}\n", "a.tsx": "f();\n\nconst a = <p>{{/* {} */}}</p>;\n",
    "a.js": "f();\n\n/* {} */\n", "a.mjs": "f();\n\n// {}\n", "a.css": ".a {{}}\n\n/* {} */\n",
    "a.sql": "SELECT 1;\n\n-- {}\n", "a.py": "x = 1\n\n# {}\n", "a.sh": "ls\n\n# {}\n", "Makefile": "a:\n\n# {}\n",
    "a.yml": "a: 1\n\n# {}\n", "a.toml": "a = 1\n\n# {}\n", "a.html": "<p>\n</p>\n<!-- {} -->\n"}


class ReadingTest(unittest.TestCase):
    def assert_comments(self, files):
        for path, (text, expected) in files.items():
            with self.subTest(path):
                self.assertEqual([(comment.line, comment.text) for comment in guard.comments_in(path, text)], expected)

    def test_finds_comments_and_nothing_that_only_looks_like_one(self):
        self.assert_comments(FOUND_IN)

    def test_a_tool_marker_is_no_comment(self):
        self.assert_comments({path: (text, []) for path, text in MARKERS.items()})

    def test_words_beside_a_tool_marker_are_a_comment(self):
        self.assert_comments(WORDS_BESIDE_A_MARKER)

    def test_generated_files_and_text_hold_no_comments(self):
        for path in ("server/ocserverd/routes_gen.go", "frontend/src/lib/sharedValues.generated.ts",
                     "frontend/src/api/generated/schema.ts", "README.md", "a.json", "a.txt", "LICENSE", "x/.gitkeep"):
            with self.subTest(path):
                self.assertEqual(guard.comments_in(path, "// one\n"), [])

    def test_a_file_it_cannot_read_is_an_error(self):
        for path, (text, line, language) in {"a.py": ("x = 1\ndef\n", 2, "python"), "a.ts": ("x;\nf(`", 2, "typescript"),
                                             "a.sh": ("ls\necho \"", 2, "shell")}.items():
            with self.subTest(path):
                with self.assertRaises(guard.GuardError) as raised:
                    guard.comments_in(path, text)
                self.assertEqual(str(raised.exception), f"{path}:{line}: bin/comment-guard.py cannot read this as {language}")


class BranchTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(folder.name)
        self.git("init", "-q", "-b", "main")
        self.commit({path: text.format(f"old {path}") for path, text in ONE_COMMENT.items()})
        self.git("update-ref", "refs/remotes/origin/main", "HEAD")
        self.git("checkout", "-q", "-b", "work")

    def git(self, *arguments):
        subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@localhost", *arguments], check=True,
                       capture_output=True)

    def commit(self, files):
        for name, text in files.items():
            path = Path(name)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.unlink() if text is None else path.write_text(text, encoding="utf-8")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "change")

    def run_guard(self):
        shown = io.StringIO()
        with contextlib.redirect_stdout(shown), contextlib.redirect_stderr(shown):
            code = guard.main()
        return code, shown.getvalue()

    def assert_passes(self):
        self.assertEqual(self.run_guard(), (0, "[comments] no new comment\n"))

    def assert_fails_with(self, *lines):
        listed = "".join(f"    {line}\n" for line in lines)
        self.assertEqual(self.run_guard(), (1, f"[comments] FAIL: new comments:\n{listed}{guard.HELP}\n"))

    def test_a_reworded_comment_fails_in_every_language(self):
        self.commit({path: text.format("new words") for path, text in ONE_COMMENT.items()})
        self.assert_fails_with(*(f"{path}:3: new words" for path in sorted(ONE_COMMENT)))

    def test_an_added_comment_fails_in_a_new_file(self):
        self.commit({"b/ü.go": "package b\n\nvar x = 1 // why\n"})
        self.assert_fails_with("b/ü.go:3: why")

    def test_a_second_copy_of_a_comment_fails_at_the_added_line(self):
        self.commit({"a.go": "package a\n\n// old a.go\n\n// old a.go\n"})
        self.assert_fails_with("a.go:5: old a.go")

    def test_code_that_is_commented_out_fails(self):
        self.commit({"a.sql": "/*\nSELECT 1;\n\n*/\n-- old a.sql\n"})
        self.assert_fails_with("a.sql:2: SELECT 1;")

    def test_deleting_comments_passes(self):
        self.commit({"a.go": "package a\n", "a.py": None})
        self.assert_passes()

    def test_moving_a_comment_passes(self):
        self.commit({"a.go": "package a\n", "b.go": "package b\n\nfunc b() {\n\t/* old   a.go */\n}\n"})
        self.assert_passes()

    def test_renaming_a_file_passes(self):
        self.commit({"a.go": None, "z.go": ONE_COMMENT["a.go"].format("old a.go")})
        self.assert_passes()

    def test_code_without_comments_passes(self):
        self.commit({"a.go": 'package a\n\nvar u = "https://x"\n\n// old a.go\n', "b.md": "# Title\n", **MARKERS})
        self.assert_passes()

    def test_what_main_adds_or_deletes_meanwhile_does_not_count(self):
        self.commit({"b.go": "package b\n"})
        self.git("checkout", "-q", "--detach", "origin/main")
        self.commit({"a.go": "package a\n", "c.go": "package c // why\n"})
        self.git("update-ref", "refs/remotes/origin/main", "HEAD")
        self.git("checkout", "-q", "work")
        self.assert_passes()

    def test_windows_line_ends_change_no_comment(self):
        self.commit({"a.sql": "SELECT 1;\r\n\r\n-- old a.sql\r\n",
                     "b.yml": "a:\r\n  run: |\r\n    echo \"\r\n    # no\"\r\n"})
        self.assert_passes()

    def test_without_a_base_it_fails(self):
        self.git("update-ref", "-d", "refs/remotes/origin/main")
        self.git("branch", "origin/main")
        code, shown = self.run_guard()
        self.assertEqual((code, "[comments] FAIL: git merge-base HEAD refs/remotes/origin/main:" in shown), (1, True), shown)

    def test_a_new_kind_of_file_fails(self):
        self.commit({"a.vue": "<template/>\n"})
        self.assertEqual(self.run_guard(), (1, "[comments] FAIL: a.vue: this kind of file is new. Name its language, or "
                                               "that it is not code, at the top of bin/comment-guard.py\n"))


if __name__ == "__main__":
    unittest.main()

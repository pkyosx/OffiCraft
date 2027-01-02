#!/usr/bin/env python3
import ast
from bisect import bisect_right
from collections import Counter, namedtuple
import io
import re
import subprocess
import sys
import textwrap
import tokenize
import warnings

GENERATED = re.compile(
    r".*_gen\.go|.*\.generated\.ts|frontend/src/api/generated/.*|frontend/visual-guards/fonts/fonts\.css")
LANGUAGE_BY_EXTENSION = {
    "go": "go", "mod": "go", "work": "go",
    "ts": "typescript", "mts": "typescript", "cts": "typescript",
    "tsx": "jsx", "jsx": "jsx", "js": "jsx", "mjs": "jsx", "cjs": "jsx",
    "css": "css", "sql": "sql", "py": "python", "sh": "shell", "bash": "shell", "mk": "make",
    "yml": "yaml", "yaml": "yaml", "toml": "toml", "html": "html", "svg": "html", "gitignore": "ignore"}
LANGUAGE_BY_NAME = {"Makefile": "make", "requirements.txt": "requirements"}
LANGUAGE_BY_SHEBANG = {"bash": "shell", "sh": "shell", "python3": "python", "node": "jsx"}
NOT_CODE = {
    "md", "json", "jsonl", "txt", "tsv", "csv", "webmanifest", "mmd", "example", "LICENSE", "gitkeep",
    "sum", "lock", "signed", "sha256", "woff2", "png", "jpg", "jpeg", "gif", "webp", "ico"}

GO_DIRECTIVE = re.compile(r"^//go:(?:(?:noinline|nosplit)\b"
                          r"|(?:build|embed|generate|linkname|wasmimport|wasmexport|debug)\b(?:(?! //).)*)")
TOOL_MARKER = re.compile("|".join((
    r"(?<=//)nolint(?::\w+(?:,\w+)*)?",
    r"(?<=// )indirect$",
    r"eslint-(?:disable|enable)(?:-next-line|-line)?(?: [@\w/-]+(?:, ?[@\w/-]+)*)?",
    r"@ts-(?:expect-error|ignore|nocheck)",
    r"@vitest-environment [\w-]+",
    r"@vite-ignore|[@#]__PURE__",
    r'<reference (?:types|path|lib)="[^"]*" ?/>',
    r"noqa(?:: ?[A-Z]+\d+(?:, ?[A-Z]+\d+)*)?",
    r"type: ignore(?:\[[\w-]+(?:, ?[\w-]+)*\])?",
    r"pragma: no (?:cover|branch)",
    r"shellcheck(?: (?:disable|enable|source|source-path|shell)=\S+)+",
    r"\+goose (?:Up|Down|StatementBegin|StatementEnd|NO TRANSACTION)",
    r"kind-vocab-guard:legacy",
    r"UOC_ASSERT id=UOC-[A-Z0-9_-]+ screen=[a-z0-9-]+ name=[\w-]+$",
    r"oc-job-role: [\w-]+",
    r"oc-prepaint")))
COMMENT_SIGNS = re.compile(r"^\s*(?:/\*+|\*+/?|//+|#+|--+|<!--)?\s*|\s*(?:\*+/|-->)?\s*$")

HELP = """A change must not add a comment or reword one. Delete it and let the code say it:
    - give the variable, the function or the test a name that says it
    - extract a function, or turn a number into a named constant
    - write a test for what must not break
The reason for a change goes into the commit message or the pull request.
Markers that a tool reads are not comments: see TOOL_MARKER in bin/comment-guard.py."""

Comment = namedtuple("Comment", "path line text")


class GuardError(Exception):
    pass


class Unreadable(Exception):
    def __init__(self, position=0):
        super().__init__()
        self.position = position


def matches(pattern, text):
    return [(match.start(), match["comment"]) for match in pattern.finditer(text) if match["comment"]]


BLOCK_COMMENT = r"/\*[\s\S]*?(?:\*/|\Z)"
DOUBLE_QUOTED = r'"(?:\\[\s\S]|[^"\\\n])*"?'
SINGLE_QUOTED = r"'(?:\\[\s\S]|[^'\\\n])*'?"
GO = re.compile(rf"{DOUBLE_QUOTED}|`[^`]*`|{SINGLE_QUOTED}|(?P<comment>//[^\n]*|{BLOCK_COMMENT})")
CSS = re.compile(rf"{DOUBLE_QUOTED}|{SINGLE_QUOTED}|(?i:\burl)\(\s*[^\s\"')][^)]*\)|(?P<comment>{BLOCK_COMMENT})")
SQL = re.compile(rf"""'[^']*'|"[^"]*"|`[^`]*`|\[[^\]]*\]|(?P<comment>--[^\n]*|{BLOCK_COMMENT})""")
TOML = re.compile(rf'"""[\s\S]*?"""|\'\'\'[\s\S]*?\'\'\'|{DOUBLE_QUOTED}|\'[^\'\n]*\'|(?P<comment>#[^\n]*)')
IGNORE_FILE = re.compile(r"^(?P<comment>#[^\n]*)", re.MULTILINE)
REQUIREMENTS = re.compile(r"(?:^|(?<=\s))(?P<comment>#[^\n]*)", re.MULTILINE)
TAG_ATTRIBUTES = r"""(?:"[^"]*"|'[^']*'|[^>"'])*>"""
HTML = re.compile(r"(?P<comment><!--[\s\S]*?(?:-->|\Z))"
                  rf"|<(?P<tag>script|style)\b{TAG_ATTRIBUTES}(?P<body>[\s\S]*?)</(?P=tag)"
                  rf"|<[A-Za-z]{TAG_ATTRIBUTES}", re.IGNORECASE)


def html_comments(text):
    found = matches(HTML, text)
    for match in HTML.finditer(text):
        if match["tag"]:
            embedded = {"script": "jsx", "style": "css"}[match["tag"].lower()]
            found += shifted(LEXERS[embedded](match["body"]), match.start("body"))
    return found


def shifted(found, distance):
    return [(offset + distance, comment) for offset, comment in found]


class Script:
    TOKEN = re.compile(rf"(?P<space>\s+)|(?P<comment>//[^\n]*|{BLOCK_COMMENT})|(?P<string>{DOUBLE_QUOTED}|{SINGLE_QUOTED})"
                       r"|(?P<word>[\w$]+)|(?P<step>\+\+|--)|(?P<other>=>|[!=]==?|\?\.|[\s\S])")
    REGULAR_EXPRESSION = re.compile(r"/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\[\n])+/[a-z]*")
    TEMPLATE_TEXT = re.compile(r"(?:\\[\s\S]|\$(?!\{)|[^`\\$])*")
    ELEMENT = re.compile(r"<(?:(?P<fragment>\s*>)|[A-Za-z_$][\w$.:-]*(?!\s*,|\s+extends\b|\s*=)(?:<[^>()]*>)?)")
    ATTRIBUTE = re.compile(r"""\s+|[\w$:.-]+|=|"[^"]*"|'[^']*'""")
    CLOSING_TAG = re.compile(r"</\s*[\w$.:-]*\s*>")
    BEFORE_A_VALUE = {"return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do",
                      "else", "yield", "await", "default"}
    BEFORE_A_CONDITION = {"if", "while", "for", "with"}

    def __init__(self, text, elements):
        self.text, self.elements = text, elements
        self.position, self.found, self.no_element = 0, [], set()

    def comments(self):
        self.code(None)
        return self.found

    def take(self, pattern):
        match = pattern.match(self.text, self.position)
        if match:
            self.position = match.end()
        return match

    def code(self, closer):
        open_brackets, after_value, previous = [], False, ""
        while match := self.take(self.TOKEN):
            token, kind = match[0], match.lastgroup
            if kind == "comment":
                self.found.append((match.start(), token))
            if kind in ("comment", "space"):
                continue
            if kind == "string":
                after_value = True
            elif kind == "word":
                after_value = previous == "." or token not in self.BEFORE_A_VALUE
            elif kind == "step" or token == "!" and after_value:
                pass
            elif token == "`":
                self.template()
                after_value = True
            elif token in "([{":
                open_brackets.append(token == "(" and previous in self.BEFORE_A_CONDITION)
                after_value = False
            elif token in ")]}":
                if not open_brackets:
                    if token == closer:
                        return
                    raise Unreadable(match.start())
                after_value = not open_brackets.pop() and token != "}"
            elif not after_value and token == "/":
                self.position = match.start()
                after_value = bool(self.take(self.REGULAR_EXPRESSION))
                self.position = max(self.position, match.end())
            elif not after_value and token == "<" and self.elements:
                after_value = self.element_or_operator(match.start())
            else:
                after_value = False
            previous = token
        if closer or open_brackets:
            raise Unreadable(len(self.text))

    def template(self):
        while True:
            self.take(self.TEMPLATE_TEXT)
            end = self.text[self.position:self.position + 1]
            self.position += 1 if end == "`" else 2
            if end == "`":
                return
            if not end:
                raise Unreadable(len(self.text))
            self.code("}")

    def element_or_operator(self, start):
        found_before = len(self.found)
        if start not in self.no_element:
            try:
                self.position = start
                self.element()
                return True
            except Unreadable:
                self.no_element.add(start)
        del self.found[found_before:]
        self.position = start + 1
        return False

    def element(self):
        opening = self.take(self.ELEMENT)
        if not opening:
            raise Unreadable(self.position)
        if not opening["fragment"] and self.attributes_end_the_element():
            return
        while True:
            next_tag_or_code = re.compile("[<{]").search(self.text, self.position)
            if not next_tag_or_code:
                raise Unreadable(len(self.text))
            self.position = next_tag_or_code.start()
            if next_tag_or_code[0] == "{":
                self.position += 1
                self.code("}")
            elif self.take(self.CLOSING_TAG):
                return
            else:
                self.element()

    def attributes_end_the_element(self):
        while True:
            if self.take(self.ATTRIBUTE):
                continue
            if self.text.startswith("/>", self.position):
                self.position += 2
                return True
            token = self.take(self.TOKEN)
            if token and token["comment"]:
                self.found.append((token.start(), token[0]))
            elif token and token[0] == ">":
                return False
            elif token and token[0] == "{":
                self.code("}")
            elif token and token[0] == "<":
                self.position = token.start()
                self.element()
            else:
                raise Unreadable(self.position)


class Shell:
    WORD = re.compile(r"[^\s#'\"\\$`()<>;&|]+")
    HEREDOC = re.compile(r"""<<(?P<tabs>-?)[ \t]*(?P<tag>(?:\\.|'[^']*'|"[^"]*"|[^\s;&|<>()'"\\])+)""")
    RUNS_ITS_INPUT = re.compile(r"(?:^|[\s/(\"])(?P<program>python3?|node|bash|sh)"
                                r"(?:\s+-\w+)*(?:\s+-(?:\s[^|;&]*)?|\s*)$")
    BEFORE_A_COMMAND = {"if", "then", "else", "elif", "while", "until", "do", "!", "{", "time", "in"}

    def __init__(self, text):
        self.text, self.position, self.found, self.heredocs = text, 0, [], []

    def comments(self):
        while self.position < len(self.text):
            self.commands(None)
        return self.found

    def commands(self, closer):
        text = self.text
        word_starts = command_starts = True
        cases, in_test = 0, False
        while self.position < len(text):
            start, character = self.position, text[self.position]
            self.position += 1
            if character == "\n":
                self.heredoc_bodies()
                word_starts = command_starts = True
            elif character in " \t\r":
                word_starts = True
            elif character == "#" and word_starts and not in_test:
                self.comment(start, closer)
            elif character in ";&|":
                word_starts = command_starts = True
            elif character == ")":
                if cases:
                    word_starts = command_starts = True
                elif closer == ")" or closer is None:
                    return
            elif character == "`" and closer == "`":
                return
            elif character == "(":
                if text[self.position:self.position + 1] == "(" and command_starts:
                    self.position += 1
                    self.arithmetic(2)
                else:
                    self.commands(")")
                word_starts = True
            elif character in "<>":
                self.redirection(start)
                word_starts = True
            elif text.startswith("\\\n", start):
                self.position += 1
            elif character in "\\'\"$`":
                self.quoted_or_expanded(character, False)
                word_starts = command_starts = False
            elif match := self.WORD.match(text, start):
                self.position = match.end()
                word = match[0] if word_starts else ""
                if command_starts:
                    cases = max(0, cases + {"case": 1, "esac": -1}.get(word, 0))
                    in_test = in_test or word == "[["
                in_test = in_test and word != "]]"
                command_starts = word in self.BEFORE_A_COMMAND and (command_starts or word == "in")
                word_starts = False
            else:
                word_starts = False
        if closer:
            raise Unreadable(self.position)

    def comment(self, start, closer):
        end = re.compile(r"[\n`]|\Z" if closer == "`" else r"\n|\Z").search(self.text, start).start()
        self.found.append((start, self.text[start:end]))
        self.position = end

    def redirection(self, start):
        if self.text.startswith("<<<", start):
            self.position = start + 3
        elif match := self.HEREDOC.match(self.text, start):
            self.position = match.end()
            line_start = re.compile(r"(?:\\\n|[^\n])*\Z").search(self.text, self.command_start(start), start).start()
            self.heredocs.append((match, self.RUNS_ITS_INPUT.search(self.text[line_start:start])))

    def command_start(self, position):
        while (position := self.text.rfind("\n", 0, position)) > 0 and self.text[position - 1] == "\\":
            pass
        return position + 1

    def heredoc_bodies(self):
        waiting, self.heredocs = self.heredocs, []
        for opening, runs in waiting:
            tag = re.sub(r"[\\'\"]", "", opening["tag"])
            tabs = r"\t*" if opening["tabs"] else ""
            end = re.compile(rf"^{tabs}{re.escape(tag)}$|\Z", re.MULTILINE).search(self.text, self.position)
            body_start, body = self.position, self.text[self.position:end.start()]
            self.position = end.end()
            if runs:
                language = {"python": "python", "python3": "python", "node": "jsx"}.get(runs["program"], "shell")
                try:
                    self.found += shifted(LEXERS[language](body), body_start)
                except Unreadable:
                    if tag != opening["tag"]:
                        raise

    def quoted_or_expanded(self, character, in_double_quotes):
        text = self.text
        following = text[self.position:self.position + 1]
        if character == "\\":
            self.position += 1
        elif character == "'":
            self.skip_past(r"[^']*'")
        elif character == '"':
            self.double_quotes()
        elif character == "`":
            self.commands("`")
        elif text.startswith("((", self.position):
            self.position += 2
            self.arithmetic(2)
        elif following == "(":
            self.position += 1
            self.commands(")")
        elif following == "{":
            self.position += 1
            self.parameter(in_double_quotes)
        elif following == "'" and not in_double_quotes:
            self.position += 1
            self.skip_past(r"(?:\\[\s\S]|[^'\\])*'")
        elif following and following in "#?$!@*-":
            self.position += 1

    def skip_past(self, pattern):
        match = re.compile(pattern).match(self.text, self.position)
        if not match:
            raise Unreadable(self.position)
        self.position = match.end()

    def double_quotes(self):
        while self.position < len(self.text):
            character = self.text[self.position]
            self.position += 1
            if character == '"':
                return
            if character in "\\$`":
                self.quoted_or_expanded(character, True)
        raise Unreadable(self.position)

    def parameter(self, in_double_quotes):
        apostrophe_quotes = not in_double_quotes or re.compile(r"!?\w+(?:\[[^]]*\])?[#%/]").match(self.text, self.position)
        while self.position < len(self.text):
            character = self.text[self.position]
            self.position += 1
            if character == "}":
                return
            if character in "\\$`\"" or character == "'" and apostrophe_quotes:
                self.quoted_or_expanded(character, in_double_quotes)
        raise Unreadable(self.position)

    def arithmetic(self, depth):
        while depth:
            if self.position >= len(self.text):
                raise Unreadable(self.position)
            character = self.text[self.position]
            self.position += 1
            if character in "()":
                depth += 1 if character == "(" else -1
            elif character in "\\'\"$`":
                self.quoted_or_expanded(character, False)


def python_comments(text):
    lines = text.split("\n")
    starts = [0]
    for line in lines:
        starts.append(starts[-1] + len(line) + 1)
    found = []
    try:
        for token in tokenize.generate_tokens(io.StringIO(text, newline="").readline):
            if token.type == tokenize.COMMENT:
                found.append((starts[token.start[0] - 1] + token.start[1], token.string))
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            tree = ast.parse(text)
    except (SyntaxError, tokenize.TokenError, ValueError) as error:
        raise Unreadable(starts[min(getattr(error, "lineno", None) or 1, len(lines)) - 1]) from error
    nodes = list(ast.walk(tree))
    printed = tree.body[:1] if any(isinstance(node, ast.Name) and node.id == "__doc__" for node in nodes) else []
    for node in nodes:
        if isinstance(node, ast.Expr) and node not in printed and is_text(node.value):
            source = "\n".join(lines[node.lineno - 1:node.end_lineno])
            indent = len(source) - len(source.lstrip())
            found.append((starts[node.lineno - 1] + indent, re.sub(r"^[rRuUbBfF]*[\"']+|[\"']+\s*$", "", source[indent:])))
    return found


def is_text(node):
    return isinstance(node, ast.JoinedStr) or isinstance(node, ast.Constant) and isinstance(node.value, (str, bytes))


def make_comments(text):
    found = []
    for line in re.finditer(r"(?:\\[\s\S]|[^\\\n])+", text):
        if line[0].startswith("\t"):
            recipe = re.sub(r"^\t[@+-]*", lambda prefix: " " * len(prefix[0]), line[0]).replace("$$", " $")
            found += shifted(Shell(recipe).comments(), line.start())
        elif comment := re.search(r"(?<!\\)#[\s\S]*", line[0]):
            found.append((line.start() + comment.start(), comment[0]))
    return found


class Yaml:
    BLOCK = re.compile(r"(?P<key>^[ \t]*(?:- +)*)(?P<name>[^\s#'\"][^#\n]*?:[ \t]+|(?<=- ))[|>][-+\d]*(?=[ \t]*(?:#|$))")
    TOKEN = re.compile(r"(?P<comment>(?:^|(?<=\s))#[^\n]*)"
                       r"""|(?:^|(?<=[\[{,])|(?<=[:\-,\[{?] ))[ \t]*(?:"(?:\\[\s\S]|[^"\\])*"|'(?:''|[^'])*')"""
                       r"|\n|[^\n]", re.MULTILINE)

    def __init__(self, text):
        self.text = text

    def comments(self):
        found, position = [], 0
        at_line_start = True
        while position < len(self.text):
            if at_line_start and (block := self.BLOCK.match(self.text[position:self.line_end(position)])):
                header_end = position + block.end()
                found += shifted(matches(REQUIREMENTS, self.text[header_end:self.line_end(header_end)]), header_end)
                start = min(self.line_end(header_end) + 1, len(self.text))
                parent = len(block["key"]) if block["name"] else len(block["key"].rstrip()) - 1
                position = self.block_end(start, parent)
                if block["name"].strip() == "run:":
                    script = re.sub(r"\$\{\{.*?\}\}", lambda match: "x" * len(match[0]), self.text[start:position])
                    found += shifted(Shell(script).comments(), start)
                continue
            token = self.TOKEN.match(self.text, position)
            if token["comment"]:
                found.append((token.start(), token[0]))
            position = token.end()
            at_line_start = token[0] == "\n"
        return found

    def line_end(self, position):
        end = self.text.find("\n", position)
        return len(self.text) if end < 0 else end

    def block_end(self, position, parent):
        indent = None
        while position < len(self.text):
            line = self.text[position:self.line_end(position)]
            if line.strip():
                column = len(line) - len(line.lstrip(" "))
                indent = max(parent + 1, column) if indent is None else indent
                if column < indent:
                    break
            position = min(self.line_end(position) + 1, len(self.text))
        return position


LEXERS = {
    "go": lambda text: matches(GO, text),
    "typescript": lambda text: Script(text, elements=False).comments(),
    "jsx": lambda text: Script(text, elements=True).comments(),
    "css": lambda text: matches(CSS, text),
    "sql": lambda text: matches(SQL, text),
    "toml": lambda text: matches(TOML, text),
    "ignore": lambda text: matches(IGNORE_FILE, text),
    "requirements": lambda text: matches(REQUIREMENTS, text),
    "html": html_comments,
    "python": python_comments,
    "shell": lambda text: Shell(text).comments(),
    "make": make_comments,
    "yaml": lambda text: Yaml(text).comments()}


def language_of(path, text):
    name = path.rpartition("/")[2]
    extension = name.rpartition(".")[2]
    if GENERATED.fullmatch(path) or "\0" in text or name not in LANGUAGE_BY_NAME and extension in NOT_CODE:
        return None
    if language := LANGUAGE_BY_NAME.get(name) or LANGUAGE_BY_EXTENSION.get(extension):
        return language
    shebang = re.match(r"#!(?:\S*/)?(?:env (?:-S )?)?([\w.]+)", text)
    if shebang and shebang[1] in LANGUAGE_BY_SHEBANG:
        return LANGUAGE_BY_SHEBANG[shebang[1]]
    raise GuardError(f"{path}: this kind of file is new. Name its language, or that it is not code, "
                     "at the top of bin/comment-guard.py")


def words_of(line, go_directive_allowed):
    written = line.strip()
    unmarked = TOOL_MARKER.sub("", GO_DIRECTIVE.sub("", written) if go_directive_allowed else written)
    words = COMMENT_SIGNS.sub("", unmarked)
    if unmarked != written:
        words = COMMENT_SIGNS.sub("", words)
        if not re.search(r"\w", words):
            return ""
    return " ".join(words.split())


def comments_in(path, text):
    language = language_of(path, text)
    if not language:
        return []
    if text.startswith("#!"):
        text = re.sub(r"^.*", lambda shebang: " " * len(shebang[0]), text, count=1)
    newlines = [match.start() for match in re.finditer("\n", text)]
    try:
        found = LEXERS[language](text)
    except (Unreadable, RecursionError) as error:
        line = bisect_right(newlines, getattr(error, "position", 0) - 1) + 1
        raise GuardError(f"{path}:{line}: bin/comment-guard.py cannot read this as {language}") from error
    return [Comment(path, bisect_right(newlines, offset - 1) + 1 + distance, words)
            for offset, comment in sorted(found)
            for distance, line in enumerate(comment.split("\n"))
            if (words := words_of(line, language == "go" and not text[text.rfind("\n", 0, offset) + 1:offset].strip()))]


def git(*arguments, **options):
    done = subprocess.run(["git", "-c", "core.quotePath=false", *arguments], capture_output=True, **options)
    if done.returncode:
        raise GuardError(f"git {' '.join(arguments)}: {done.stderr.decode().strip()}")
    return done.stdout


def contents(commit, paths):
    asked = "".join(f"{commit}:{path}\n" for path in paths).encode()
    answer, found, position = git("cat-file", "--batch", input=asked), {}, 0
    for path in paths:
        header_end = answer.index(b"\n", position)
        header = answer[position:header_end].split()
        position = header_end + 1
        if header[-1] != b"missing":
            size = int(header[-1])
            found[path] = answer[position:position + size].decode("utf-8", "replace").replace("\r\n", "\n")
            position += size + 1
    return found


def changed_files(base):
    compared = ("diff", "--no-renames", "--no-ext-diff", "--no-color", "--ignore-submodules")
    paths = [path for path in git(*compared, "--name-only", "-z", base, "HEAD").decode().split("\0") if path]
    added, files = {path: set() for path in paths}, iter(paths)
    for line in git(*compared, "--text", "-U0", base, "HEAD").decode("utf-8", "replace").split("\n"):
        if line.startswith("diff --git "):
            path = next(files)
        elif hunk := re.match(r"@@ -\S+ \+(\d+)(?:,(\d+))? @@", line):
            added[path].update(range(int(hunk[1]), int(hunk[1]) + int(hunk[2] or 1)))
    return added


def base_comments(path, text):
    try:
        return comments_in(path, text)
    except GuardError:
        return []


def new_comments(base):
    added = changed_files(base)
    before = Counter(comment.text for path, text in contents(base, added).items() for comment in base_comments(path, text))
    after = [comment for path, text in contents("HEAD", added).items() for comment in comments_in(path, text)]
    surplus = Counter(comment.text for comment in after) - before
    new = []
    for comment in sorted(after, key=lambda comment: comment.line not in added[comment.path]):
        if surplus[comment.text] > 0:
            surplus[comment.text] -= 1
            new.append(comment)
    return sorted(new)


def main():
    try:
        new = new_comments(git("merge-base", "HEAD", "refs/remotes/origin/main").decode().strip())
    except (GuardError, OSError) as error:
        print(f"[comments] FAIL: {error}", file=sys.stderr)
        return 1
    if new:
        print("[comments] FAIL: new comments:", file=sys.stderr)
        for comment in new:
            print(f"    {comment.path}:{comment.line}: {comment.text}", file=sys.stderr)
        print(HELP, file=sys.stderr)
        return 1
    print("[comments] no new comment")
    return 0


if __name__ == "__main__":
    sys.exit(main())

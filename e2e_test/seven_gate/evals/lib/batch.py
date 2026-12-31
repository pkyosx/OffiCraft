"""eval.py run: every scene with every model and text version, one seven_gate/run.sh at a time.

A run directory is <out>/<scene>-<text>-<model>-<number>. It holds what run.sh wrote and

    seeds/         every file of the text under test; the station is built from it
    launcher.log   what run.sh printed, also before run.log existed
    run.json, member-session/    see runs.py. A directory without run.json is an attempt that failed.

A failed attempt stays. The next one gets the same name with -retry1, -retry2 and so on.
"""

import contextlib
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import subprocess
import sys
import tarfile
import time
from typing import NamedTuple

import member_env
import runs
import transcript

VARIANTS = 5
POLL_SECONDS = 0.2
# This many failures in a row have one cause, and every further attempt may be paid for.
FAILURES_IN_A_ROW = 3
RUN_SCRIPT = "e2e_test/seven_gate/run.sh"
STATE = "e2e_test/.state"
SEEDSDIST = "server/ocserverd/seedsdist"
ADDITIONS = "user-additions.md"  # in the run directory
CODEX_CONFIG = "codex-config.toml"  # in the run directory
MEMBER_ENV = "member-env"  # in the run directory
STAGED = re.compile(r"^\[build-seedsdist\] staged seeds → \S+ from (.+) \(\d+ files\)$", re.MULTILINE)
# The OC_ variables that are settings of the harness. A caller that is itself a member also has those of its own station.
SETTINGS = ("OC_SG_", "OC_E2E_", "OC_CANONICAL_", "OC_CLAUDE_BIN", "OC_CODEX_BIN")
# Left over in the caller's shell, each of these would make a run measure something else.
NOT_INHERITED = (
    "OC_E2E_LIVE_AGENT", "OC_SG_ACTOR", "OC_SG_CODEX_CONFIG", "OC_SG_DETACHED", "OC_SG_NAMESPACE", "OC_SG_OCWARDEN",
    "OC_SG_PEER", "OC_SG_SKIP_STEP", "OC_SG_USER_ADDITIONS",
)
INSTALLED = ("git", "go", "tmux", "pdftotext", "file", "lsof", "uuidgen")


class BatchError(Exception):
    """The next run would fail the same way, or measure the wrong thing."""


class Model(NamedTuple):
    name: str
    runtime: str
    model: str
    effort: str


class Text(NamedTuple):
    source: str
    files: dict  # file name -> bytes
    changed: list  # the names that are not the same in the repo's seeds/
    additions: bytes = None  # the station's User additions; a new station has none
    codex_config: bytes = None  # Codex settings on top of the harness's own


class Planned(NamedTuple):
    name: str
    scene: str
    variant: int
    text: str
    model: Model


# What to run


def find_scenes(names):
    if "all" in names:
        return list(runs.SCENES)
    unknown = [name for name in names if name not in runs.SCENES]
    if unknown:
        raise ValueError(f"unknown scene {', '.join(unknown)}: use a name from scenes.json, without the variant, or all")
    return list(dict.fromkeys(names))


def find_model(name):
    known = json.loads((runs.EVALS / "models.json").read_text(encoding="utf-8"))
    if name in known:
        return Model(name, **known[name])
    parts = name.split(":")
    if len(parts) != 3 or parts[0] not in ("claude", "codex") or not all(parts):
        raise ValueError(f"unknown model {name!r}: use a name from models.json or <claude|codex>:<model id>:<effort>")
    # The session reports the full id, so a run started with "opus" or "sol" would be thrown out as another model's.
    if not re.search(r"\d", parts[1]):
        raise ValueError(f"{parts[1]!r} is a model family: give the full id, such as gpt-6.2-sol")
    return Model(name.replace(":", "_"), *parts)


def git(repo, *arguments):
    return subprocess.run(["git", "-C", str(repo), *arguments], capture_output=True, check=True).stdout


def markdown_files(folder):
    return {path.name: path.read_bytes() for path in sorted(folder.glob("*.md"))}


def find_text(repo, given):
    """(name, Text) of a --text option. The repo's seeds/ fills in every file the source does not have."""
    name, _, source = given.partition("=")
    if not source or not re.fullmatch(r"\w[\w.-]*", name):
        raise ValueError(f"--text {given!r} is not <name>=<folder or commit>")
    current = markdown_files(repo / "seeds")
    # The repo first: "seeds" must not mean the seeds/ of another clone this was called from.
    folder = next((path for path in (repo / source, Path(source)) if path.is_dir()), None)
    if folder:
        files = markdown_files(folder)
        unknown = sorted(set(files) - set(current))
        if unknown or not files:
            raise ValueError(f"{folder} has {', '.join(unknown) or 'no .md file'}; "
                             "it may only hold files with the same names as in seeds/")
    else:
        try:
            commit = git(repo, "rev-parse", "--verify", "--quiet", f"{source}^{{commit}}").decode().strip()
            with tarfile.open(fileobj=io.BytesIO(git(repo, "archive", commit, "seeds"))) as archive:
                files = {Path(member.name).name: archive.extractfile(member).read()
                         for member in archive if member.isfile() and member.name.endswith(".md")}
        except subprocess.CalledProcessError:
            raise ValueError(f"--text {given!r}: {source!r} is neither a folder nor a commit") from None
    files = {**current, **files}
    return name, Text(source, files, sorted(file for file in files if files[file] != current.get(file)))


def with_files(texts, given, option_name, field):
    """texts with the file of each --user-additions or --codex-config option."""
    for option in given:
        name, _, source = option.partition("=")
        if name not in texts or not source:
            raise ValueError(f"{option_name} {option!r} is not <name of a --text>=<file>")
        if getattr(texts[name], field) is not None:
            raise ValueError(f"{option_name} is given twice for {name!r}")
        content = Path(source).read_bytes()
        if not content.strip():
            raise ValueError(f"{source} is empty: leave {option_name} out instead")
        texts = {**texts, name: texts[name]._replace(**{field: content})}
    return texts


def make_plan(scenes, models, texts, count):
    """Text versions are innermost: those to compare run right after each other, with the same names and numbers."""
    return [
        Planned(f"{scene}-{text}-{model.name}-{number}", scene, (number - 1) % VARIANTS + 1, text, model)
        for number in range(1, count + 1) for scene in scenes for model in models for text in texts
    ]


# What is there already


def attempts(out, planned):
    """The directories of this run so far, oldest first."""
    found = []
    while True:
        path = out / (planned.name + (f"-retry{len(found)}" if found else ""))
        if not path.exists():
            return found
        found.append(path)


def is_finished(run):
    return (run / "run.json").is_file()


def is_open(out, planned):
    return not any(map(is_finished, attempts(out, planned)))


def refuse_a_changed_text(out, plan, texts):
    for planned in plan:
        for run in attempts(out, planned):
            text = texts[planned.text]
            had = [path.read_bytes() if path.exists() else None for path in (run / ADDITIONS, run / CODEX_CONFIG)]
            if (run / "seeds").is_dir() and [markdown_files(run / "seeds"), *had] != [
                    text.files, text.additions, text.codex_config]:
                raise ValueError(f"text {planned.text!r} is not what {run} ran with: use another name or another --out")


# Before the first run


def station_port(repo):
    found = re.search(r"^\s*port\s*=\s*(\d+)", (repo / "oc.toml").read_text(encoding="utf-8"), re.MULTILINE)
    return found[1] if found else None


def is_logged_in(runtime, program):
    """Never prints the answer: claude's names the account."""
    arguments = ["auth", "status"] if runtime == "claude" else ["login", "status"]
    result = subprocess.run([program, *arguments], stdin=subprocess.DEVNULL, capture_output=True, text=True)
    if runtime == "codex":
        return result.returncode == 0
    try:
        return json.loads(result.stdout).get("loggedIn") is True
    except (ValueError, AttributeError):
        return False


def owners_shell():
    """The warden gives a member the environment of this shell, not of ours. actors/live.sh picks it the same way."""
    default = "/bin/zsh" if sys.platform == "darwin" else os.environ.get("SHELL", "/bin/bash")
    return os.environ.get("OC_AGENT_ENV_SHELL", default)


def shell_sets_api_key():
    try:
        shown = subprocess.run(
            [owners_shell(), "-i", "-c", 'printf "\\nAPI-KEY|%s|\\n" "${ANTHROPIC_API_KEY:+set}"'], start_new_session=True,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=15,
        ).stdout
    except (OSError, subprocess.TimeoutExpired):
        return False  # actors/live.sh asks the same shell and refuses when it gives no answer
    return "API-KEY|set|" in shown


def missing(repo, models):
    """Everything to put right before a run can start."""
    if os.environ.get("ANTHROPIC_API_KEY") or shell_sets_api_key():
        yield "ANTHROPIC_API_KEY is set here or in your shell's startup files: members would be billed to that key"
    if not (repo / "oc.toml").is_file():
        yield (f"{repo / 'oc.toml'} is missing: copy oc.toml.example, give [server] a port of its own, such as 8791, "
               'and [storage] dsn = "sqlite:///var/data/e2e.db"')
    elif not station_port(repo):
        yield f"{repo / 'oc.toml'} has no [server] port"
    for tool in INSTALLED:
        if not shutil.which(tool):
            yield f"{tool} is not on PATH"
    for runtime in sorted({model.runtime for model in models}):
        program = shutil.which(os.environ.get(f"OC_{runtime.upper()}_BIN") or runtime)
        if not program:
            yield f"{runtime} is not on PATH"
        elif not is_logged_in(runtime, program):
            yield f"{runtime} is not logged in"


@contextlib.contextmanager
def only_batch_in(repo):
    """The station's port, database and staged text belong to the clone, so two batches would mix."""
    state = repo / STATE
    state.mkdir(exist_ok=True)
    with (state / "evals.lock").open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise BatchError(f"another eval.py run is using {repo}: use a second clone with another port") from None
        yield


def refuse_a_busy_station(repo):
    """run.sh would refuse as well, but its teardown then takes down the station that was here first."""
    port = os.environ.get("OC_E2E_PORT") or station_port(repo)
    with socket.socket() as probe:
        listening = probe.connect_ex(("127.0.0.1", int(port))) == 0
    if listening or any((repo / STATE / name).exists() for name in ("tmux.socket", "tmux.session")):
        raise BatchError(f"an e2e station is already up in {repo} or on port {port}. When nobody uses it, "
                         "run e2e_test/teardown.sh")


# One run


class Interrupt:
    """Notes a request to stop instead of ending this process, because run.sh has to clean up first."""

    def __enter__(self):
        self.requested = False
        self.previous = {number: signal.signal(number, self.note)
                         for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)}
        return self

    def __exit__(self, *_):
        for number, handler in self.previous.items():
            signal.signal(number, handler)

    def note(self, *_):
        if self.requested:
            return
        self.requested = True
        # Not print(): a signal that arrives while a print is still writing makes the second print raise RuntimeError.
        with contextlib.suppress(OSError):  # the terminal may be gone
            os.write(1, b"[evals] stopping: waiting for run.sh to take down the member, the warden and the station\n")


class Stopper:
    """Ends a run so that its own cleanup does the work, however often stop() is called."""

    def __init__(self, carrier, run):
        self.carrier = carrier
        self.run = run
        self.told = set()

    def stop(self):
        processes = list_processes()
        actors = [pid for pid, parent, command in processes
                  if parent == self.carrier and command.endswith("/actors/live.sh")]
        for actor in actors:
            if actor not in self.told:
                # The actor's exit trap takes down the colleagues, the warden and the member, in that order. A warden
                # that got the signal from here would leave the colleagues running.
                children = {pid for pid, parent, _ in processes if parent == actor} - self.wardens()
                self.tell(actor)
                for child in children:
                    self.tell(child)
        # bash acts on a signal only after its foreground command, so while the actor runs it is the one to tell. Once
        # it has ended run.sh is already cleaning up, and a signal would cut that short.
        if not actors and not (self.run / "actor.log").exists():
            self.tell(self.carrier)

    def tell(self, pid):
        if pid not in self.told:
            self.told.add(pid)
            with contextlib.suppress(ProcessLookupError):
                os.kill(pid, signal.SIGTERM)

    def wardens(self):
        ledger = self.run / "owned-pids"
        return {int(pid) for pid in ledger.read_text().split()} if ledger.is_file() else set()


def list_processes():
    listed = subprocess.run(["ps", "-axwwo", "pid=,ppid=,command="], capture_output=True, text=True, errors="replace")
    rows = [line.split(None, 2) for line in listed.stdout.splitlines()]
    return [(int(row[0]), int(row[1]), row[2]) for row in rows if len(row) == 3]


def wrong_text(repo, run, text):
    """None until the station has staged its text, then "" or what is wrong with it."""
    log = run / "run.log"
    staged = STAGED.search(log.read_text(encoding="utf-8", errors="replace")) if log.is_file() else None
    if not staged:
        return None
    if staged[1] != str(run / "seeds"):
        return f"the station was built from {staged[1]}, not from {run / 'seeds'}"
    if markdown_files(repo / SEEDSDIST) != text.files:
        return f"{repo / SEEDSDIST} does not hold the text of {run / 'seeds'}"
    return ""


def environment(repo, run, planned):
    inherited = {name: value for name, value in member_env.without_secrets(os.environ).items()
                 if name not in NOT_INHERITED and (not name.startswith("OC_") or name.startswith(SETTINGS))}
    return {
        "OC_E2E_PORT": station_port(repo),
        **inherited,
        "OC_SG_SCENE": f"{planned.scene}-{planned.variant}",
        "OC_SG_RUN_DIR": str(run),
        "OC_SEEDS_SRC": str(run / "seeds"),
        "OC_SG_RUNTIME": planned.model.runtime,
        "OC_SG_MODEL": planned.model.model,
        "OC_SG_EFFORT": planned.model.effort,
        # No member opens the cockpit. Building it for every run would also fail from the second run in a clone on:
        # Go's wasm_exec.js is copied into frontend/public, read-only when Go downloaded its own toolchain.
        "OC_E2E_SKIP_BUILD": "1",
        # It would move to a session of its own under a pid nobody here knows. Popen gives it that session already.
        "OC_SG_NO_DETACH": "1",
        "OC_AGENT_ENV_SHELL": str(run / MEMBER_ENV / "shell"),
        **({"OC_SG_USER_ADDITIONS": str(run / ADDITIONS)} if (run / ADDITIONS).exists() else {}),
        **({"OC_SG_CODEX_CONFIG": str(run / CODEX_CONFIG)} if (run / CODEX_CONFIG).exists() else {}),
    }


def run_one(repo, run, planned, text, interrupt):
    """None when the run is finished and has its run.json, else why it failed."""
    run.mkdir(mode=0o700)
    (run / "seeds").mkdir()
    for name, content in text.files.items():
        (run / "seeds" / name).write_bytes(content)
    if text.additions is not None:
        (run / ADDITIONS).write_bytes(text.additions)
    if text.codex_config is not None:
        (run / CODEX_CONFIG).write_bytes(text.codex_config)
    given = environment(repo, run, planned)
    reachable = member_env.still_reachable(member_env.shell(run / MEMBER_ENV, owners_shell()), given)
    if reachable:
        raise BatchError(f"the member would still have the owner's {', '.join(reachable)}: extend lib/member_env.py")
    measured = {
        "scene": planned.scene, "variant": planned.variant, "text": planned.text,
        "seeds": {name: hashlib.sha256(text.files[name]).hexdigest() for name in runs.SEED_FILES},
        "runtime": planned.model.runtime, "model": planned.model.model, "effort": planned.model.effort,
        "commit": git(repo, "rev-parse", "HEAD").decode().strip(), "criteria": runs.criteria_hash(planned.scene),
        "user_additions": hashlib.sha256(text.additions).hexdigest() if text.additions is not None else None,
        "codex_config": hashlib.sha256(text.codex_config).hexdigest() if text.codex_config is not None else None,
    }
    with (run / "launcher.log").open("wb") as log:
        carrier = subprocess.Popen(
            ["bash", str(repo / RUN_SCRIPT)], cwd=repo, env=given, start_new_session=True,
            stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
        )
    stopper = Stopper(carrier.pid, run)
    wrong = None
    try:
        while carrier.poll() is None and not wrong and not interrupt.requested:
            time.sleep(POLL_SECONDS)
            if wrong is None:
                wrong = wrong_text(repo, run, text)
    finally:
        while carrier.poll() is None:
            stopper.stop()
            time.sleep(POLL_SECONDS)
    # A link to the login of whoever runs this; the directory is kept and may be copied.
    login = run / "codex-home/auth.json"
    if login.is_symlink():
        login.unlink()
    if wrong is None:
        wrong = wrong_text(repo, run, text)
    return describe(run, measured, wrong, interrupt)


def describe(run, measured, wrong, interrupt):
    if wrong:
        raise BatchError(wrong)
    ended = run / "outer.rc"
    code = ended.read_text(encoding="utf-8").strip() if ended.is_file() else "none"
    if code != "0":
        if interrupt.requested:
            return "interrupted"
        if not (run / "scene.json").is_file():
            raise BatchError(f"no member could be set up: read {run / 'launcher.log'}")
        return f"run.sh ended with {code}: read {run / 'run.log'}"
    if wrong is None:
        raise BatchError(f"{run / 'run.log'} does not say which text the station was built from")
    try:
        transcript.copy_member_session(run)
        runs.write(run, measured)
    except (OSError, ValueError, KeyError) as error:
        return f"cannot be described: {error}"
    return None


# The command


def print_plan(repo, out, plan, texts):
    for name, text in texts.items():
        print(f"[evals] text {name} = {text.source}: "
              f"{'differs from seeds/ in ' + ', '.join(text.changed) if text.changed else 'the same as seeds/'}"
              f"{', with User additions' if text.additions is not None else ''}"
              f"{', with Codex settings' if text.codex_config is not None else ''}")
    todo = [planned for planned in plan if is_open(out, planned)]
    for planned in plan:
        earlier = attempts(out, planned)
        state = "finished" if planned not in todo else "failed before, runs again" if earlier else "to run"
        print(f"[evals]   {planned.name} ({planned.scene}-{planned.variant}): {state}")
    minutes = sum(runs.SCENES[planned.scene]["observe_seconds"] for planned in todo) / 60
    print(f"[evals] {len(plan)} runs, {len(todo)} of them still to run: at most {minutes:.0f} minutes of watching, "
          "plus building a station for each")
    if git(repo, "status", "--porcelain", "--untracked-files=no", "--", ":(exclude)seeds"):
        print("[evals] WARNING: uncommitted changes outside seeds/. run.json will name a commit that does not have them")
    head = git(repo, "rev-parse", "HEAD").decode().strip()
    finished = [run for planned in plan for run in attempts(out, planned) if is_finished(run)]
    if any(json.loads((run / "run.json").read_text(encoding="utf-8")).get("commit") != head for run in finished):
        print("[evals] WARNING: some finished runs were built from another commit than the one checked out now")


def print_result(out, plan, reasons):
    """Counts over the whole plan, earlier calls included. True when every run is finished."""
    measured, not_measured, failed, not_started = [], [], [], []
    for planned in plan:
        directories = attempts(out, planned)
        finished = next(filter(is_finished, directories), None)
        if finished:
            why = runs.not_measured(finished, json.loads((finished / "run.json").read_text(encoding="utf-8")))
            (not_measured if why else measured).append(planned)
            if why:
                print(f"[evals] not measured: {finished}: {why}")
        else:
            (failed if directories else not_started).append(planned)
        for run in directories:
            if not is_finished(run):
                print(f"[evals] failed attempt, kept: {run}: {reasons.get(run, 'in an earlier call')}")
    print(f"[evals] {len(measured)} measured, {len(not_measured)} not measured, {len(failed)} failed, "
          f"{len(not_started)} not started")
    return not failed and not not_started


def run_all(repo, out, plan, texts, interrupt, reasons):
    in_a_row = 0
    todo = [planned for planned in plan if is_open(out, planned)]
    for number, planned in enumerate(todo, 1):
        if interrupt.requested:
            return
        refuse_a_busy_station(repo)
        earlier = attempts(out, planned)
        run = out / (planned.name + (f"-retry{len(earlier)}" if earlier else ""))
        print(f"[evals] {time.strftime('%H:%M:%S')} {number}/{len(todo)} {run.name}", flush=True)
        reasons[run] = "stopped the batch"
        reasons[run] = run_one(repo, run, planned, texts[planned.text], interrupt)
        in_a_row = in_a_row + 1 if reasons[run] else 0
        if in_a_row == FAILURES_IN_A_ROW and not interrupt.requested:
            raise BatchError(f"{in_a_row} runs failed in a row, the last one: {reasons[run]}")


def start(repo, scenes, models, texts, count, out, additions=(), codex_config=()):
    """The exit code of the command. Without OC_SG_LIVE_AGENT=1 it only prints what it would do."""
    out = Path(out).resolve()
    scenes, models = find_scenes(scenes), [find_model(name) for name in dict.fromkeys(models)]
    named = [find_text(repo, given) for given in texts]
    texts = dict(named)
    if count < 1 or len(texts) != len(named):
        raise ValueError("--count must be at least 1, and every --text needs its own name")
    texts = with_files(texts, additions, "--user-additions", "additions")
    texts = with_files(texts, codex_config, "--codex-config", "codex_config")
    plan = make_plan(scenes, models, texts, count)
    refuse_a_changed_text(out, plan, texts)
    print_plan(repo, out, plan, texts)
    if os.environ.get("OC_SG_LIVE_AGENT") != "1":
        print("[evals] Nothing was started. Every run starts a real member and uses paid quota. "
              "Once that is approved, set OC_SG_LIVE_AGENT=1")
        return 0
    problems = list(missing(repo, models))
    if problems:
        raise BatchError("; ".join(problems))
    reasons = {}
    stopped = None
    with only_batch_in(repo), Interrupt() as interrupt:
        out.mkdir(mode=0o700, parents=True, exist_ok=True)
        try:
            run_all(repo, out, plan, texts, interrupt, reasons)
        except BatchError as error:
            stopped = error
    complete = print_result(out, plan, reasons)
    if stopped:
        raise stopped
    return 0 if complete else 1

"""What a finished run directory must hold before `eval.py pack` can use it.

A run directory is the one seven_gate/run.sh wrote for one eval scene, plus two things
that `eval.py run` adds after it ended:

run.json, written with write(). It is the only place that says what was measured; no
directory name is ever read for it.

    scene      name in scenes.json, without the variant                    "q61-wait"
    variant    1 to 5                                                      3
    text       label of the text version under test                        "new"
    seeds      sha256 of each file in SEED_FILES, as the station served it {"boot_sequence.md": "9f…", …}
    runtime    "claude" or "codex"
    model      the exact id the session reports, never a family word       "gpt-6.2-sol"
    effort     "low"
    commit     git HEAD the station was built from, 40 hex digits
    criteria   criteria_hash(scene) when the run started
    end_phase  the content of the phase file when the run ended            "complete"

user_additions, the sha256 of the User additions the station had, is written but not used
yet. Other keys are allowed and ignored.

The member's own transcript. A codex member writes it into the run directory
(codex-home/sessions). A claude member writes it under the home of whoever ran it, so
transcript.copy_member_session(run) has to copy it to member-session/ once the run is over.
"""

import contextlib
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import sqlite3

EVALS = Path(__file__).resolve().parents[1]
SCENES = json.loads((EVALS / "scenes.json").read_text(encoding="utf-8"))
SEED_FILES = ("system_interaction.md", "boot_sequence.md", "boot_sequence_codex.md")
SHA256 = r"[0-9a-f]{64}"


def folder(scene):
    return SCENES[scene]["folder"]


def criteria_hash(scene):
    """One hash over every criteria file a judge of this scene reads."""
    files = [EVALS / "scenes" / folder(scene) / "criteria.md", *sorted((EVALS / "criteria").glob("*.md"))]
    return hashlib.sha256(b"".join(path.read_bytes() for path in files)).hexdigest()


def check(data):
    """Raise ValueError naming every field that is missing or malformed."""
    if not isinstance(data, dict):
        raise ValueError("not a JSON object")
    seeds = data.get("seeds")
    correct = {
        "scene": data.get("scene") in SCENES,
        "variant": type(data.get("variant")) is int and 1 <= data["variant"] <= 5,
        "seeds": isinstance(seeds, dict) and set(seeds) == set(SEED_FILES)
        and all(re.fullmatch(SHA256, str(value)) for value in seeds.values()),
        "runtime": data.get("runtime") in ("claude", "codex"),
        "commit": bool(re.fullmatch(r"[0-9a-f]{40}", str(data.get("commit")))),
        "criteria": bool(re.fullmatch(SHA256, str(data.get("criteria")))),
        **{name: isinstance(data.get(name), str) and bool(data[name].strip())
           for name in ("text", "model", "effort", "end_phase")},
    }
    wrong = [name for name, right in correct.items() if not right]
    if wrong:
        raise ValueError(f"missing or malformed: {', '.join(wrong)}")
    return data


def write(run, data):
    """The run.json of a run that has ended; data has every field but end_phase."""
    data = check({**data, "end_phase": (Path(run) / "phase").read_text(encoding="utf-8").strip()})
    (Path(run) / "run.json").write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def load(run):
    """run.json, refused when the files the run itself wrote say something else."""
    data = check(json.loads((run / "run.json").read_text(encoding="utf-8")))
    planted = json.loads((run / "scene.json").read_text(encoding="utf-8"))
    observed = {
        "scene and variant": planted.get("scene") == f"{data['scene']}-{data['variant']}",
        "runtime": planted.get("agent_runtime") == data["runtime"],
        "end_phase": (run / "phase").read_text(encoding="utf-8").strip() == data["end_phase"],
    }
    wrong = [name for name, same in observed.items() if not same]
    if wrong:
        raise ValueError(f"not what the run itself recorded: {', '.join(wrong)}")
    return data


def cut_off(run):
    """Why the service kept the member from finishing, or None. Only a codex member leaves the record this needs.

    Codex waits out an overload for minutes. The station sees a quiet member and ends the run
    as if the member were done. A member that did nothing, but ended its turn, is no such case.
    """
    sessions = sorted((run / "codex-home/sessions").rglob("*.jsonl"))
    if not sessions:
        return None
    rows = []
    for line in sessions[-1].read_text(encoding="utf-8", errors="replace").splitlines():
        with contextlib.suppress(ValueError):  # a member that was killed can leave half a line
            rows.append(json.loads(line))
    kinds = [(row.get("payload") or {}).get("type") for row in rows]
    turns = [kind for kind in kinds if kind in ("task_started", "task_complete", "turn_aborted")]
    if not turns or turns[-1] != "task_started":
        return None
    last_output = max((datetime.fromisoformat(row["timestamp"].replace("Z", "+00:00")).timestamp()
                       for row in rows if row["type"] == "response_item"), default=0)
    errors = set()
    for path in (run / "codex-home").glob("logs_*.sqlite"):
        with contextlib.closing(sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)) as logs:
            errors |= {found for body, in logs.execute(
                "SELECT feedback_log_body FROM logs WHERE target = 'codex_core::responses_retry' AND ts + ts_nanos / 1e9 > ?",
                (last_output,)) for found in re.findall(r'error_kind="(\w+)"', body or "")}
    return f"the service cut the member off in its last turn ({', '.join(sorted(errors))})" if errors else None


def not_measured(run, data):
    """Why this run cannot be judged, or None."""
    interrupted = cut_off(run)
    if interrupted:
        return interrupted
    scene = SCENES[data["scene"]]
    outer = run / "outer.rc"
    code = outer.read_text(encoding="utf-8").strip() if outer.is_file() else "none"
    if code != "0":
        return f"the harness did not finish cleanly (outer.rc {code})"
    if data["end_phase"] not in scene["end_phases"] + scene.get("also_judged_phases", []):
        return f"ended in phase {data['end_phase']!r}"
    return None

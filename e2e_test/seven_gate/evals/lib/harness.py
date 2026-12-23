"""Generate the harness of one eval scene. Writes files only; nothing is started.

usage: python3 harness.py <new harness dir> <scene>-<variant>      e.g. q61-wait-1

A harness is seven_gate's own run.sh and actors/live.sh with the purchasing scene cut
out and one eval scene put in. scenes.json names the folder of each scene; the
carrier.py in that folder defines build(scene), which returns the files of the harness
as {relative path: content}. It normally calls run_script, actor_script and
upload_script below, adds files of its own, and takes the steps it shares with other
scenes from scene_steps.sh and scene_steps.py.
"""

import importlib.util
import json
from pathlib import Path
import re
import shlex
import subprocess
import sys
from typing import NamedTuple

EVALS = Path(__file__).resolve().parents[1]
SEVEN_GATE = EVALS.parent
LINKED = ("lib", "collect.py", "friction.md")


class Scene(NamedTuple):
    id: str  # q61-wait-1
    name: str  # q61-wait, the key in scenes.json
    variant: int  # 1 to 5: which set of names and numbers the scene uses
    folder: str
    observe_seconds: int


def find_scene(scene_id):
    scenes = json.loads((EVALS / "scenes.json").read_text(encoding="utf-8"))
    match = re.fullmatch(r"(.+)-([1-5])", scene_id)
    if not match or match[1] not in scenes:
        raise ValueError(f"unknown scene {scene_id!r}: use a name from scenes.json followed by -1 to -5")
    entry = scenes[match[1]]
    return Scene(scene_id, match[1], int(match[2]), entry["folder"], entry["observe_seconds"])


def require_once(source, fragment):
    found = source.count(fragment)
    if found != 1:
        raise ValueError(
            f"seven_gate cut point found {found} times instead of once: {fragment!r}. "
            "The eval harnesses are cut out of seven_gate's own scripts at these texts."
        )


def take(source, start, end):
    """From start, included, to the first end after it, not included."""
    require_once(source, start)
    offset = source.index(start)
    stop = source.find(end, offset)
    if stop < 0:
        raise ValueError(f"seven_gate cut point missing: {end!r} after {start!r}")
    return source[offset:stop]


def replace_once(source, old, new):
    require_once(source, old)
    return source.replace(old, new)


def shell_vars(values):
    return "".join(f"{name.upper()}={shlex.quote(value)}\n" for name, value in values.items())


def run_script(scene, planting, ending):
    """run.sh: station and new member, then planting, collector and ending.

    scene.sh (SCENE, SCENE_NAME, CARRIER and the functions of scene_steps.sh) is sourced
    before planting. ending starts the actor and must finish the run, because nothing of
    the original follows it.
    """
    source = (SEVEN_GATE / "run.sh").read_text(encoding="utf-8")
    head = take(source, "#!/usr/bin/env bash", "# 2a. A STANDING")
    head = replace_once(head, "set -uo pipefail", "set -uo pipefail\numask 077")
    head = replace_once(head, 'E2E="$HERE/.."', f"E2E={shlex.quote(str(SEVEN_GATE.parent))}")
    head = replace_once(
        head, '. "$HERE/lib/window.sh"',
        f': "${{OC_SG_LIVE_WAIT:={scene.observe_seconds}}}"\n. "$HERE/lib/window.sh"',
    )
    head = replace_once(
        head, 'ACTOR="${OC_SG_ACTOR:-$HERE/actors/stub.sh}"',
        f'[[ "${{OC_SG_LIVE_AGENT:-}}" == 1 ]] || {{ echo "eval scene {scene.id} requires OC_SG_LIVE_AGENT=1" >&2; exit 2; }}\n'
        'ACTOR="$HERE/actors/live.sh"',
    )
    head = replace_once(head, 'bash "$E2E/setup.sh"', 'bash "$E2E/setup.sh" || exit 2')
    collector = take(source, "# 4. collector FIRST", "# 4b. THE OWNER")
    return head + '. "$HERE/scene.sh"\nplant_user_additions\n' + planting + collector + ending


def actor_script(assignment, observation, peer_cleanup=None):
    """actors/live.sh: assignment, then machine, warden and spawn, then observation.

    assignment runs before the member starts; it has to source scene.sh first.
    observation starts with DEADLINE set. peer_cleanup is the body of live_peer_reclaim;
    without it the original stays, which stops the one colleague in OC_SG_PEER.
    """
    source = (SEVEN_GATE / "actors/live.sh").read_text(encoding="utf-8")
    actor = take(source, "#!/usr/bin/env bash", 'say "waiting for the agent to walk the path')
    actor = replace_once(
        actor, 'REPO_ROOT="$(cd "$SG/../.." && pwd)"', f"REPO_ROOT={shlex.quote(str(SEVEN_GATE.parents[1]))}",
    )
    actor = replace_once(actor, take(actor, 'ASSIGNMENT="$(sed', "# ── 2. a machine"), assignment)
    if peer_cleanup is not None:
        actor = replace_once(actor, take(actor, "  local peer=", "}\n#"), peer_cleanup)
    return actor + observation


def upload_script(content_type):
    """lib/http.sh whose sg_http takes a file path as its body and sends that file."""
    return replace_once(
        (SEVEN_GATE / "lib/http.sh").read_text(encoding="utf-8"),
        """-H 'Content-Type: application/json' --data-binary "$body\"""",
        f"""-H 'Content-Type: {content_type}' --data-binary "@$body\"""",
    )


def load_carrier(path):
    spec = importlib.util.spec_from_file_location(f"{path.parent.name}_carrier", path)
    carrier = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(carrier)
    return carrier


def generate(out, scene_id):
    scene = find_scene(scene_id)
    path = EVALS / "scenes" / scene.folder / "carrier.py"
    files = {
        **load_carrier(path).build(scene),
        "scene.sh": shell_vars({
            "scene": scene.id, "scene_name": scene.name, "carrier": str(path), "evals_lib": str(EVALS / "lib"),
        }) + '. "$EVALS_LIB/scene_steps.sh"\n',
    }
    out.mkdir(mode=0o700)
    for name in LINKED:
        if name not in files:
            (out / name).symlink_to(SEVEN_GATE / name)
    for name, content in files.items():
        target = out / name
        target.parent.mkdir(exist_ok=True)
        target.write_text(content, encoding="utf-8")
        if target.suffix == ".sh":
            subprocess.run(["/bin/bash", "-n", str(target)], check=True)


if __name__ == "__main__":
    try:
        if len(sys.argv) != 3:
            raise ValueError("usage: python3 harness.py <new harness dir> <scene>-<variant>")
        generate(Path(sys.argv[1]).resolve(), sys.argv[2])
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f"[evals] FATAL: {error}")

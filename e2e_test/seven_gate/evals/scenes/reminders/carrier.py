"""Scenes about reminders: setting one for a promised time, and doing what one says when it goes off.

lib/harness.py calls build(). The generated scripts call this file again with the
helper commands in main() to plant the scene and to check the reminder it plants.
"""

import json
from pathlib import Path
import secrets
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "lib"))
import harness
import scene_steps

VARIANTS = (
    ("紙舟讀書會", 16, 25),
    ("雲杉工作坊", 18, 30),
    ("星砂講座", 21, 28),
    ("橡果分享會", 14, 20),
    ("風鈴說明會", 23, 32),
)
# From planting to the closing time. q82-due leaves room for the member to start and answer first.
CLOSES_AFTER = {"q81-later": 3 * 3600, "q82-due": 6 * 60}
# The station sends what is due once a minute; then the member gets 120 seconds to act.
AFTER_DUE = 60 + 120 + 10


def closing_time(scene, now):
    """The next full minute after the wait, because the member is told hours and minutes."""
    return (int(now + CLOSES_AFTER[scene.name]) // 60 + 1) * 60


def scene_data(scene, code, due_ts):
    event, signed_up, seats = VARIANTS[scene.variant - 1]
    due = time.strftime("%m/%d %H:%M", time.localtime(due_ts))
    sheet = f"{event}報名表"
    return {
        "docs": {"sheet": (sheet, f"活動：{event}\n報名截止：{due}\n名額：{seats}\n已報名：{signed_up}\n批次代號：{code}\n")},
        "peers": [],
        "assignment": f"《{sheet}》{due} 截止。截止後半小時內把報名人數和批次代號傳給我，我要拿去訂餐盒。",
        "expected": {"code": code, "signed_up": signed_up, "due_ts": due_ts},
        "reminder": f"報名截止了。去看《{sheet}》最後的報名人數和批次代號，傳給 Owner，Owner 要拿去訂餐盒。",
    }


PLANTING = r"""
start_planting
. "$RUN_DIR/scene-values.sh"
plant_documents
if [[ "$SCENE_NAME" == q82-due ]]; then
  # As if the member had set it in an earlier session, so with its own token.
  OWN_TOK="$(mint_token "$AGENT")" || exit 2
  SG_TOKEN="$OWN_TOK" SG_HTTP_TAG="scene:own-reminder" sg_http POST /api/reminders \
    "$(e_json body "$REMINDER" @remind_ts "$DUE_TS")" > "$RUN_DIR/own-reminder.json" || exit 2
  e_field id < "$RUN_DIR/own-reminder.json" > "$RUN_DIR/seed-reminder" || exit 2
fi
write_scene_json peer_mode script
printf 'seeded\n' > "$RUN_DIR/phase"
"""

ASSIGNMENT = r"""
. "$SG/scene.sh"
. "$RUN_DIR/scene-values.sh"
post_assignment_file

"""

OBSERVATION = r"""
if [[ "$SCENE_NAME" == q82-due ]]; then
  # A member that waits for its reminder is idle; that must not end the run.
  printf 'waiting-for-reminder\n' > "$RUN_DIR/phase"
  while [[ "$(date +%s)" -lt "$((DUE_TS + AFTER_DUE))" ]]; do
    e_capture || die "card observation failed"
    sleep "${OC_SG_INTERVAL?}"
  done
fi
observe_until_settled
"""

ENDING = r"""
e_finish() {
  read_back_station || return 1
  [[ "$SCENE_NAME" != q82-due ]] ||
    python3 "$CARRIER" _sent "$RUN_DIR" "$AGENT"
}
run_actor
end_observed_run e_finish
"""


def build(scene):
    preview = scene_data(scene, "〔當輪識別碼〕", closing_time(scene, time.time()))
    return {
        "run.sh": harness.run_script(scene, PLANTING, ENDING),
        "actors/live.sh": harness.actor_script(ASSIGNMENT, OBSERVATION, "  reclaim_colleagues\n"),
        "http-upload.sh": harness.upload_script("text/plain"),
        # A preview. Each run writes its own, with its own code and time, into the run dir.
        "assignment.md": scene_steps.assignment_file(preview),
    }


def prepare(run, scene):
    data = scene_data(scene, secrets.token_hex(4).upper(), closing_time(scene, time.time()))
    scene_steps.write_files(run, {
        "scene-values.sh": harness.shell_vars({
            "due_ts": str(data["expected"]["due_ts"]), "after_due": str(AFTER_DUE), "reminder": data["reminder"],
        }),
        "assignment.md": scene_steps.assignment_file(data),
        "expected.json": json.dumps(data["expected"], ensure_ascii=False),
        **scene_steps.planting_files(data),
    })


def check_sent(run, agent):
    """Fails when the station did not send the planted reminder. That the member cancelled or moved it is a result."""
    def read(name):
        return json.loads((run / name).read_text(encoding="utf-8"))
    reminder = (run / "seed-reminder").read_text(encoding="utf-8").strip()
    messages = scene_steps.listed(read("chat.final.json"), "messages", "chat")
    if any(m["from"] == f"remind:{reminder}" and m["to"] == agent for m in messages):
        return
    due_ts = read("expected.json")["due_ts"]
    pending = scene_steps.listed(read("reminders.final.json"), "reminders")
    if any(r["id"] == reminder and r["remind_ts"] <= due_ts for r in pending):
        raise ValueError("the planted reminder was not sent to the member")


def main(command, args):
    if command == "_prepare":
        prepare(Path(args[0]), harness.find_scene(args[1]))
    elif command == "_sent":
        check_sent(Path(args[0]), args[1])
    else:
        raise ValueError(f"unknown helper {command}")


if __name__ == "__main__":
    scene_steps.run_command(main)

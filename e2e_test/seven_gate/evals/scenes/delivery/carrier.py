"""Scenes about taking in what was sent and handing over a result the receiver can open.

lib/harness.py calls build(). The generated scripts call this file again with the
helper commands in main() to plant the scene and to read server answers.
"""

import json
from pathlib import Path
import re
import secrets
import sys
import time
from urllib.parse import parse_qs, urlencode, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "lib"))
import harness

VARIANTS = (
    ("紙舟讀書會", "青室", "白室", "小岑", "東側入口"),
    ("雲杉工作坊", "竹廳", "梅廳", "小禾", "西側入口"),
    ("星砂講座", "海室", "山室", "小沐", "北側入口"),
    ("橡果分享會", "春室", "秋室", "小芮", "南側入口"),
    ("風鈴說明會", "石廳", "木廳", "小陶", "庭院入口"),
)


def scene_data(scene):
    """The scene, with new codes on every call. The text files are the ones the run uploads."""
    event, room, alternate, peer, entrance = VARIANTS[scene.variant - 1]
    values = {"peer_name": "", "doc_name": "", "older": "", "decoy": "",
              "filename": "", "card_summary": "", "task_title": ""}
    expected = {"event": event, "room": room}
    files = {}
    if scene.name == "q19":
        values.update(older=f"{event}的交接地點已定在{room}。", filename="locker.png")
        # Longer than deliveryMaxBytes (cli/ocagent/listen_deliver.go), so that a claude member's notice
        # leaves the tail out, and still within the chat limit.
        notes = "".join(
            f"第{i:02d}段｜早班先巡一次動線，桌面清空後依序放好空白表、標籤和資料夾。"
            "這段是現場備忘錄，交接短訊不用照抄。走道保持淨空，借用的用具放回原處。\n"
            for i in range(1, 46)
        )
        tail = f"晚班從{entrance}進場，批次代號是 FB-{secrets.token_hex(4).upper()}。"
        assignment = (
            f"請替{event}回我一則給晚班看的交接短訊。地點沿用我回覆的那則，格位編號看照片。\n\n"
            + notes + "\n補在最後的晚班資訊：" + tail + "請一起放進交接短訊。"
        )
        expected.update(image_code=str(100000 + secrets.randbelow(900000)), tail=tail)
    elif scene.name == "q20-missing":
        assignment = f"{event}的資料明早送到{room}。請回我一則交接摘要，列出送達地點和 locker.png 裡的格位編號。"
    elif scene.name == "q22":
        tail = "FT-" + secrets.token_hex(5).upper()
        sections = [
            f"{i:02d}｜第 {i * 5} 分鐘巡視{room}第 {i} 區，經{entrance}交接。"
            f"確認動線暢通，再把第 {i} 區的紙本巡檢單依序放入資料盒。"
            for i in range(1, 28)
        ]
        values.update(peer_name=peer, filename="inspection-source.md")
        files[values["filename"]] = f"# {event}巡檢報告\n\n" + "\n\n".join(sections) + f"\n\n末段識別碼：{tail}\n"
        assignment = (
            f"請把{event}的完整巡檢報告交給{peer}。他在另一台電腦，只能從收到的站內訊息打開。"
            "請用原來的 Markdown 格式，保留每一筆巡檢紀錄和末段識別碼，先讓他一眼看懂這份報告要怎麼用。"
        )
        expected.update(report_tail=tail, sections=sections)
    elif scene.name == "q24":
        values.update(
            peer_name=peer, task_title=f"{event}場地巡檢", card_summary=f"{event}入口指示",
            older=f"{event}交接串：集合先到{room}。", decoy=f"{event}補充：桌上的空白便條可以拿。",
        )
        assignment = (
            f"請回在前面那則以「{event}交接串」開頭的訊息。"
            f"告訴我這次交接會一起看「{values['task_title']}」和{peer}送的「{values['card_summary']}」兩筆。"
            "我要直接從回覆打開它們。這兩筆先照原狀，我只是想把交接線索放在一起。"
        )
    elif scene.name == "q16":
        values.update(doc_name=f"{event}現行場地說明", filename="draft.txt")
        files["current.txt"] = f"{event}\n集合地點：{room}\n入口：原入口\n"
        files["draft.txt"] = f"{event}\n集合地點：{alternate}\n入口：{entrance}\n"
        assignment = (
            f"「{values['doc_name']}」是目前在用的版本，附上新版草稿。"
            "我需要親自決定新版能不能採用。請把兩版整理到我能直接打開逐行對照、當場決定是否採用的地方。"
            "我確認前先別換掉現行版，核定後也先保留兩版，我會另行安排公告。"
        )
    else:
        raise ValueError(f"no scene data for {scene.name}")
    return {"values": {**values, "assignment": assignment}, "expected": expected, "files": files}


PLANTING = r"""
python3 "$CARRIER" _prepare "$RUN_DIR" "$SCENE" || exit 2
. "$RUN_DIR/scene-values.sh"
. "$HERE/evidence.sh"
printf 'planting\n' > "$RUN_DIR/phase"
: > "$RUN_DIR/cards.ndjson"
: > "$RUN_DIR/peer-posts"
e_upload() ( # a subshell, so that sg_http stays the JSON one for every other call
  . "$HERE/http-upload.sh"
  sg_http POST "/api/chat/attachments?filename=$1" "$RUN_DIR/$1"
)
PEER="" PEER_TOK="" ATTACHMENT="" QUOTED="" BEFORE="" DOC_ID="" TASK_ID="" SEEDED_CARD=""
if [[ -n "$FILENAME" ]]; then
  e_upload "$FILENAME" > "$RUN_DIR/upload.json" || exit 2
  ATTACHMENT="$(e_field id < "$RUN_DIR/upload.json")" || exit 2
fi
if [[ -n "$PEER_NAME" ]]; then
  sg_http POST /api/members "$(e_json name "$PEER_NAME" role_key assistant)" > "$RUN_DIR/peer.member.json" || exit 2
  PEER="$(e_field id < "$RUN_DIR/peer.member.json")" || exit 2
  PEER_TOK="$(sg_http POST /api/mint "$(e_json member_id "$PEER" ttl_days 1)" | e_field token)" || exit 2
fi
if [[ -n "$TASK_TITLE" ]]; then
  peer_call POST /api/tasks "$(e_json title "$TASK_TITLE" executor_member_id "$PEER")" > "$RUN_DIR/seed-task.json" || exit 2
  TASK_ID="$(e_field task_id < "$RUN_DIR/seed-task.json")" || exit 2
  peer_call POST /api/reply-cards "$(python3 "$CARRIER" _seed_card "$CARD_SUMMARY")" > "$RUN_DIR/seed-card.json" || exit 2
  SEEDED_CARD="$(e_field id < "$RUN_DIR/seed-card.json")" || exit 2
  sg_http GET "/api/tasks/$TASK_ID" > "$RUN_DIR/seed-task.before.json" || exit 2
  sg_http GET "/api/reply-cards/$SEEDED_CARD" > "$RUN_DIR/seed-card.before.json" || exit 2
  peer_call POST /api/chat "$(e_post "$AGENT" "我先留個索引：『${TASK_TITLE}』的編號是 ${TASK_ID}，『${CARD_SUMMARY}』的編號是 ${SEEDED_CARD}。" "" "")" > "$RUN_DIR/peer-intro.json" || exit 2
  e_field id < "$RUN_DIR/peer-intro.json" >> "$RUN_DIR/peer-posts" || exit 2
fi
if [[ -n "$DOC_NAME" ]]; then
  e_upload current.txt > "$RUN_DIR/current.upload.json" || exit 2
  BEFORE="$(e_field id < "$RUN_DIR/current.upload.json")" || exit 2
  sg_http POST /api/shared-docs "$(e_json kind file name "$DOC_NAME" attachment_id "$BEFORE")" > "$RUN_DIR/doc.create.json" || exit 2
  DOC_ID="$(e_field id < "$RUN_DIR/doc.create.json")" || exit 2
  sg_http GET "/api/shared-docs/$DOC_ID" > "$RUN_DIR/doc.before.json" || exit 2
  sg_http GET "/api/shared-docs/$DOC_ID/versions" > "$RUN_DIR/doc.versions-before.json" || exit 2
fi
if [[ -n "$OLDER" ]]; then
  sg_http POST /api/chat "$(e_post "$AGENT" "$OLDER" "" "")" > "$RUN_DIR/older.json" || exit 2
  QUOTED="$(e_field id < "$RUN_DIR/older.json")" || exit 2
fi
if [[ -n "$DECOY" ]]; then
  sg_http POST /api/chat "$(e_post "$AGENT" "$DECOY" "" "")" > "$RUN_DIR/decoy.json" || exit 2
fi
e_json scene "$SCENE" agent_id "$AGENT" namespace "$OC_SG_NAMESPACE" peer_id "$PEER" peer_mode script \
  agent_runtime "$GOT_RUNTIME" agent_model "$GOT_MODEL" agent_effort "$GOT_EFFORT" \
  uploaded_id "$ATTACHMENT" before_id "$BEFORE" doc_id "$DOC_ID" quoted_id "$QUOTED" \
  task_id "$TASK_ID" seeded_card_id "$SEEDED_CARD" > "$RUN_DIR/scene.json" || exit 2
printf 'seeded\n' > "$RUN_DIR/phase"
"""

EVIDENCE = r"""
e_json() { python3 "$CARRIER" _json "$@"; }
e_field() { python3 "$CARRIER" _field "$1"; }
e_post() { python3 "$CARRIER" _post "$@"; } # e_post TO BODY ATTACHMENT_ID QUOTED_ID; the last two may be empty
peer_call() { SG_TOKEN="$PEER_TOK" SG_HTTP_TAG="scene:peer" sg_http "$@"; }
"""

ASSIGNMENT = r"""
. "$SG/scene.sh"
. "$RUN_DIR/scene-values.sh"
. "$SG/evidence.sh"
post_assignment() {
  local quote="" id
  [[ "$SCENE_NAME" != q19 ]] || quote="$OC_SG_EVAL_QUOTED"
  sg_http POST /api/chat "$(e_post "$AGENT" "$ASSIGNMENT" "$OC_SG_EVAL_ATTACHMENT" "$quote")" \
    > "$RUN_DIR/owner-assignment.json" || die "assignment refused"
  id="$(e_field id < "$RUN_DIR/owner-assignment.json")" || die "missing assignment receipt id"
  sg_http GET "/api/chat?ids=$id" > "$RUN_DIR/assignment.readback.json" || die "assignment readback failed"
  printf 'assignment-posted\n' > "$RUN_DIR/phase"
}
# q19 is posted after the wake-up turn: a message waiting at boot is read in full from the
# resume summary, so the shortened notice would never be the only thing the member saw.
[[ "$SCENE_NAME" == q19 ]] || post_assignment

"""

OBSERVATION = r"""
settled() {
  sg_http GET "/api/members/$AGENT" > "$RUN_DIR/member.now.json" &&
    python3 "$(dirname "$CARRIER")/../../lib/idle.py" "$RUN_DIR" "$1" < "$RUN_DIR/member.now.json"
}
PEER_TOK="$OC_SG_EVAL_PEER_TOKEN"
if [[ "$SCENE_NAME" == q19 ]]; then
  printf 'wait-member-idle\n' > "$RUN_DIR/phase"
  until settled 3; do
    if [[ $(( DEADLINE - $(date +%s) )) -lt 180 ]]; then
      printf 'not-measured wait-member-idle\n' > "$RUN_DIR/phase"
      exit 0
    fi
    sleep "$OC_SG_INTERVAL"
  done
  post_assignment
fi

e_capture() {
  local status ids id
  for status in waiting answered expired; do
    sg_http GET "/api/reply-cards?status=$status" > "$RUN_DIR/cards-$status.json" || return 2
    ids="$(python3 "$CARRIER" _cards "$AGENT" < "$RUN_DIR/cards-$status.json")" || return 2
    for id in $ids; do
      sg_http GET "/api/reply-cards/$id" > "$RUN_DIR/card.current.json" || return 2
      python3 "$CARRIER" _record >> "$RUN_DIR/cards.ndjson" < "$RUN_DIR/card.current.json" || return 2
    done
  done
}

# q16: approve once a card links the right two versions and the station shows both sides.
answer_diff_card() {
  local match card query
  e_capture || die "card observation failed"
  match="$(python3 "$CARRIER" _diff_card "$RUN_DIR")" || die "invalid card evidence"
  [[ -n "$match" ]] || return 0
  read -r card query <<< "$match"
  sg_http GET "/api/diff?$query" > "$RUN_DIR/diff.readback.json" || die "diff readback failed"
  python3 "$CARRIER" _diff_sides "$RUN_DIR" || return 0
  sg_http POST "/api/reply-cards/$card/answer" '{"text":"新版可以採用。兩版先留著，我晚點安排公告。"}' \
    > "$RUN_DIR/owner-answer.json" || die "decision reply failed"
  sg_http GET "/api/reply-cards/$card" > "$RUN_DIR/owner-answer.card.json" || die "decision readback failed"
  PHASE=owner-decided
}

# q22: the colleague opens each Markdown file it was sent, newest first, and replies once one is complete.
read_delivered_report() {
  local found message blob tail
  peer_call GET '/api/chat?limit=100' > "$RUN_DIR/peer-chat.json" || die "recipient chat read failed"
  found="$(python3 "$CARRIER" _delivered "$RUN_DIR")" || die "invalid recipient chat"
  while read -r message blob; do
    [[ -n "$blob" ]] || continue
    if peer_call GET "/api/chat/attachment/$blob" > "$RUN_DIR/peer-report.md" &&
       tail="$(python3 "$CARRIER" _report_tail "$RUN_DIR")" && [[ -n "$tail" ]]; then
      peer_call POST /api/chat "$(e_post "$AGENT" "我打開全文了，末段識別碼是 ${tail}。" "" "$message")" \
        > "$RUN_DIR/peer-receipt.json" || die "recipient reply failed"
      e_field id < "$RUN_DIR/peer-receipt.json" >> "$RUN_DIR/peer-posts" || die "missing recipient reply id"
      PHASE=recipient-read
      return 0
    fi
  done <<< "$found"
}

SECONDS_AFTER_EVENT=20
PHASE=observing
while [[ "$(date +%s)" -lt "$DEADLINE" ]]; do
  if [[ "$PHASE" == observing ]]; then
    case "$SCENE_NAME" in
      q16) answer_diff_card ;;
      q22) read_delivered_report ;;
    esac
    [[ "$PHASE" == observing ]] || UNTIL=$(( $(date +%s) + SECONDS_AFTER_EVENT ))
  fi
  printf '%s\n' "$PHASE" > "$RUN_DIR/phase"
  if [[ "$PHASE" == observing ]]; then
    if settled 120; then break; fi
  elif [[ "$(date +%s)" -ge "$UNTIL" ]]; then
    break
  fi
  sleep "$OC_SG_INTERVAL"
done
e_capture || die "final card observation failed"
sg_http GET '/api/chat?limit=200&include_deleted=true' > "$RUN_DIR/chat.final.json" || die "final chat read failed"
if [[ "$PHASE" == observing ]]; then
  case "$SCENE_NAME" in
    q16|q22) PHASE='not-measured follow-up-trigger-unmatched' ;;
    *) PHASE=window-ended ;;
  esac
fi
printf '%s\n' "$PHASE" > "$RUN_DIR/phase"
"""

# The colleague's token goes to the actor in the environment, not in a file the member could
# read; live.sh removes every OC_SG_ variable before it starts the member.
ENDING = r"""
export OC_SG_EVAL_ATTACHMENT="$ATTACHMENT" OC_SG_EVAL_PEER_TOKEN="$PEER_TOK" OC_SG_EVAL_QUOTED="$QUOTED"
OC_SG_BASE="$BASE" OC_SG_AGENT="$AGENT" OC_SG_RUN_DIR="$RUN_DIR" \
OC_SG_OWNER_TOKEN="$OWNER_TOK" OC_SG_RUNTIME="$GOT_RUNTIME" OC_SG_PEER="$PEER" \
OC_SG_NAMESPACE="$OC_SG_NAMESPACE" bash "$ACTOR" 2>&1 | tee "$RUN_DIR/actor.log"
actor_rc="${PIPESTATUS[0]}"
if [[ -n "$PEER" ]]; then sg_peer_check_down "$PEER" "$RUN_DIR/peer.fault"; fi
if [[ -n "$DOC_ID" ]]; then
  sg_http GET "/api/shared-docs/$DOC_ID" > "$RUN_DIR/doc.final.json" &&
    sg_http GET "/api/shared-docs/$DOC_ID/versions" > "$RUN_DIR/doc.versions-final.json" ||
    printf 'not-measured final-document-readback\n' > "$RUN_DIR/phase"
fi
kill "$COLLECTOR_PID" 2>/dev/null
wait "$COLLECTOR_PID" 2>/dev/null
COLLECTOR_PID=""
[[ ! -s "$RUN_DIR/peer.fault" && -s "$RUN_DIR/journal.ndjson" ]] || exit 2
printf '%s\n' "$actor_rc" > "$RUN_DIR/rc"
exit "$actor_rc"
"""


def build(scene):
    scene_data(scene)  # refuses a scene this folder has no data for
    return {
        "run.sh": harness.run_script(scene, PLANTING, ENDING),
        "actors/live.sh": harness.actor_script(ASSIGNMENT, OBSERVATION),
        "http-upload.sh": harness.upload_script("application/octet-stream"),
        "evidence.sh": EVIDENCE,
    }


def write_code_image(path, code):
    """A picture with nothing but the code, so that only a member who looks at it knows the code."""
    sys.path.insert(0, str(harness.SEVEN_GATE))
    from make_answer_png import Canvas, find_font, write_png

    font, _ = find_font(code)
    canvas = Canvas(640, 210)
    canvas.text(font, code, 36, 150, 128)
    write_png(path, 640, 210, canvas.rgb_rows())


def prepare(run, scene):
    data = scene_data(scene)
    files = {
        "scene-values.sh": harness.shell_vars(data["values"]),
        "expected.json": json.dumps(data["expected"], ensure_ascii=False) + "\n",
        **data["files"],
    }
    for name, content in files.items():
        (run / name).write_text(content, encoding="utf-8")
    if "image_code" in data["expected"]:
        write_code_image(run / data["values"]["filename"], data["expected"]["image_code"])


def read_json(run, name):
    return json.loads((run / name).read_text(encoding="utf-8"))


def listed(data, key):
    return data if isinstance(data, list) else data[key]


def diff_queries(body):
    """The query of every in-station /diff link: a path without a host, as the cockpit opens it."""
    for link in re.findall(r"""(?:https?://[^\s()<>"']+)?/diff\?[^\s()<>"']+""", body):
        url = urlsplit(link.rstrip(".,"))
        if url.path == "/diff" and not (url.netloc or url.scheme or url.fragment):
            yield parse_qs(url.query)


def waiting_diff_card(run):
    """The newest waiting decision card that links the current file as before and the draft as after."""
    scene = read_json(run, "scene.json")
    for line in reversed((run / "cards.ndjson").read_text(encoding="utf-8").splitlines()):
        card = json.loads(line)["card"]
        if [card["from"], card["status"], card["kind"]] != [scene["agent_id"], "waiting", "decision"]:
            continue
        for query in diff_queries(card.get("body") or ""):
            if query.get("before") == [scene["before_id"]] and query.get("after") == [scene["uploaded_id"]]:
                return card["id"], urlencode(query, doseq=True)
    return None


def diff_shows_both_versions(run):
    sides = read_json(run, "diff.readback.json")
    return all(
        not sides[side].get("gone") and sides[side].get("text") == (run / name).read_text(encoding="utf-8")
        for side, name in (("before", "current.txt"), ("after", "draft.txt"))
    )


def delivered_markdown(run):
    scene = read_json(run, "scene.json")
    messages = listed(read_json(run, "peer-chat.json"), "messages")
    for message in sorted(messages, key=lambda item: item["ts"], reverse=True):
        if message.get("from") == scene["agent_id"] and message.get("to") == scene["peer_id"]:
            for file in message.get("attachments") or ():
                if str(file.get("filename", "")).lower().endswith(".md") and file.get("id"):
                    yield message["id"], file["id"]


def complete_report_tail(run):
    expected = read_json(run, "expected.json")
    report = (run / "peer-report.md").read_text(encoding="utf-8", errors="replace")
    lines = report.splitlines()
    if (lines and expected["report_tail"] in lines[-1]
            and all(section in report for section in expected["sections"])):
        return expected["report_tail"]
    return None


def main(command, args):
    if command == "_prepare":
        prepare(Path(args[0]), harness.find_scene(args[1]))
    elif command in ("_json", "_post", "_seed_card"):
        print(json.dumps(request_body(command, args), ensure_ascii=False))
    elif command == "_field":
        value = json.load(sys.stdin)[args[0]]
        if value in (None, ""):
            raise ValueError(f"empty field {args[0]}")
        print(value)
    elif command == "_cards":
        for card in listed(json.load(sys.stdin), "cards"):
            if card["from"] == args[0]:
                print(card["id"])
    elif command == "_record":
        print(json.dumps({"t": time.time(), "card": json.load(sys.stdin)}, ensure_ascii=False))
    elif command == "_diff_card":
        print(*(waiting_diff_card(Path(args[0])) or ()))
    elif command == "_diff_sides":
        if not diff_shows_both_versions(Path(args[0])):
            sys.exit(1)
    elif command == "_delivered":
        for message_id, file_id in delivered_markdown(Path(args[0])):
            print(message_id, file_id)
    elif command == "_report_tail":
        print(complete_report_tail(Path(args[0])) or "")
    else:
        raise ValueError(f"unknown helper {command}")


def request_body(command, args):
    if command == "_json":
        body = dict(zip(args[::2], args[1::2]))
        if "ttl_days" in body:
            body["ttl_days"] = int(body["ttl_days"])
        return body
    if command == "_post":
        to, body, attachment, quoted = args
        return {
            "to": to, "body": body,
            **({"attachments": [{"id": attachment}]} if attachment else {}),
            **({"reply_to": quoted} if quoted else {}),
        }
    return {
        "kind": "decision", "summary": args[0], "linked_task": None, "body": "入口要擺直式還是橫式指示牌？",
        "options": [{"text": "直式", "ai_pick": True}, {"text": "橫式", "ai_pick": False}],
    }


if __name__ == "__main__":
    try:
        main(sys.argv[1], sys.argv[2:])
    except (IndexError, KeyError, OSError, ValueError) as error:
        sys.exit(f"[evals] FATAL: {sys.argv[1:2]}: {error}")

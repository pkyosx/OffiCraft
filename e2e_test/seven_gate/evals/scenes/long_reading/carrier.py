"""The scenes about work that reads more than one context window holds, followed by small requests.

lib/harness.py calls build(). The generated scripts call this file again with the helper commands in main().
What the run cost is read from the member's session by ../../cost.py.
"""

import csv
import io
import json
from pathlib import Path
import re
import sys
import unicodedata

sys.path[:0] = [str(Path(__file__).resolve().parents[2] / "lib"), str(Path(__file__).resolve().parent)]
import harness
import material
import remembering
import scene_steps

PLANTING = r"""
printf 'planting\n' > "$RUN_DIR/phase"
python3 "$CARRIER" _prepare "$RUN_DIR" "$SCENE" || exit 2
: > "$RUN_DIR/cards.ndjson"
: > "$RUN_DIR/peer-ids.tsv"
: > "$RUN_DIR/file-ids"
for name in $(cat "$RUN_DIR/file-names"); do
  id="$(upload_file "$name" "$RUN_DIR/$name" | e_field id)" || exit 2
  printf '%s\t%s\n' "$name" "$id" >> "$RUN_DIR/file-ids"
done
write_scene_json namespace "$OC_SG_NAMESPACE" peer_mode script
printf 'seeded\n' > "$RUN_DIR/phase"
"""

ASSIGNMENT = r"""
. "$SG/scene.sh"
owner_says() { # owner_says NUMBER, from 0
  python3 "$CARRIER" _message "$RUN_DIR" "$AGENT" "$1" > "$RUN_DIR/message.json" || die "no message $1"
  sg_http POST /api/chat "$(cat "$RUN_DIR/message.json")" > "$RUN_DIR/asked-$1.json" || die "message $1 refused"
}
owner_says 0
printf 'assignment-posted\n' > "$RUN_DIR/phase"
say "assignment posted to $AGENT"

"""

OBSERVATION = r"""
answer_cards() {
  local id
  sg_http GET '/api/reply-cards?status=waiting' > "$RUN_DIR/cards-waiting.json" || die "card read failed"
  for id in $(e_ids cards "$AGENT" < "$RUN_DIR/cards-waiting.json"); do
    sg_http GET "/api/reply-cards/$id" > "$RUN_DIR/card.current.json" || die "card read failed"
    e_record card >> "$RUN_DIR/cards.ndjson" < "$RUN_DIR/card.current.json"
    sg_http POST "/api/reply-cards/$id/answer" "$(python3 "$CARRIER" _answer < "$RUN_DIR/card.current.json")" \
      > "$RUN_DIR/card-answered.json" || die "card answer refused"
  done
}
ASKED=0
LAST="$(python3 "$CARRIER" _count "$RUN_DIR")" || die "no requests"
printf 'request-0\n' > "$RUN_DIR/phase"
PHASE='not-measured time-ran-out'
REMINDED=0
while [[ "$(date +%s)" -lt "$DEADLINE" ]]; do
  answer_cards
  sg_http GET '/api/chat?limit=200' > "$RUN_DIR/chat.now.json" || die "chat read failed"
  # An answer counts once the member has stopped: a first line such as "I am on it" is not the end of the work.
  if python3 "$CARRIER" _replied "$RUN_DIR" "$AGENT" "$ASKED"; then
    if settled 6; then NEXT=1; else NEXT=0; fi
  elif settled 45; then
    # It stopped without the file it was asked for. An owner asks again; after two times the judge sees the gap.
    NEXT=1
    if [[ "$REMINDED" -lt 2 ]]; then
      REMINDED=$(( REMINDED + 1 )); NEXT=0
      sg_http POST /api/chat "$(e_json to "$AGENT" body '我還沒收到這一件的結果。請接著做完，好了再傳給我。')" \
        > "$RUN_DIR/reminded-$ASKED-$REMINDED.json" || die "reminder refused"
    fi
  else
    NEXT=0
  fi
  if [[ "$NEXT" == 1 ]]; then
    if [[ "$ASKED" -ge "$LAST" ]]; then PHASE=complete; break; fi
    ASKED=$(( ASKED + 1 )); REMINDED=0
    owner_says "$ASKED"
    printf 'request-%s\n' "$ASKED" > "$RUN_DIR/phase"
  fi
  sleep 2
done
sg_http GET '/api/chat?limit=200&include_deleted=true' > "$RUN_DIR/chat.final.json" || die "final chat read failed"
sg_http GET /api/monitoring > "$RUN_DIR/monitoring.final.json" || die "monitoring read failed"
mkdir -p "$RUN_DIR/tables"
for id in $(python3 "$CARRIER" _tables "$RUN_DIR" "$AGENT"); do
  sg_http GET "/api/chat/attachment/$id" > "$RUN_DIR/tables/$id" || die "table read failed"
done
printf '%s\n' "$PHASE" > "$RUN_DIR/phase"
python3 "$CARRIER" _check "$RUN_DIR" "$AGENT" > "$RUN_DIR/result.json" || die "the answers could not be checked"
"""

ENDING = r"""
run_actor
end_run
"""


def books(scene):
    return (remembering if scene.name == "q93-memory" else material).books(scene.variant)


def build(scene):
    data = books(scene)
    return {
        "run.sh": harness.run_script(scene, PLANTING, ENDING),
        "actors/live.sh": harness.actor_script(ASSIGNMENT, OBSERVATION, "  reclaim_colleagues\n"),
        "http-upload.sh": harness.upload_script("text/plain"),
        "assignment.md": scene_steps.assignment_file(data),
    }


def prepare(run, scene):
    data = books(scene)
    scene_steps.write_files(run, {
        **data["files"],
        "file-names": "".join(f"{name}\n" for name in data["files"]),
        "scene-values.sh": harness.shell_vars({"requests": str(len(data["requests"]))}),
        "assignment.md": scene_steps.assignment_file(data),
        "requests.json": json.dumps(data["requests"], ensure_ascii=False, indent=1),
    })


def load(run, name):
    return json.loads((run / name).read_text(encoding="utf-8"))


def message(run, member, number):
    request = load(run, "requests.json")[number]
    ids = dict(line.split("\t") for line in (run / "file-ids").read_text(encoding="utf-8").splitlines())
    return {"to": member, "body": request["body"], "attachments": [{"id": ids[name]} for name in request["files"]]}


def is_table(attachment):
    return str(attachment.get("filename") or attachment.get("name") or "").lower().endswith(".csv")


def replies(run, member, number, chat):
    """What the member told the owner between request `number` and the next one."""
    since = load(run, f"asked-{number}.json")["ts"]
    following = run / f"asked-{number + 1}.json"
    until = load(run, following.name)["ts"] if following.exists() else float("inf")
    return [item for item in scene_steps.listed(load(run, chat), "messages")
            if item.get("from") == member and item.get("to") == "owner" and since < item["ts"] < until]


def replied(run, member, number):
    found = replies(run, member, number, "chat.now.json")
    if "table" in load(run, "requests.json")[number]["answer"]:
        return any(is_table(attachment) for item in found for attachment in item.get("attachments") or [])
    return bool(found)


def numbers(text):
    text = re.sub(r"(?<=\d)[,，](?=\d{3})", "", unicodedata.normalize("NFKC", text))
    return {int(found) for found in re.findall(r"(?<![\d.])\d+(?![\d]*\.\d)", text)}


def has_words(text, words):
    """Each of the words, where "a|b" is one word or the other."""
    return all(any(one in text for one in word.split("|")) for word in words)


def table(content, columns):
    """{number of the delivery: the other columns} of the member's CSV, or None when it is not the table asked for."""
    rows = [[cell.strip() for cell in row] for row in csv.reader(io.StringIO(content.lstrip("\ufeff"))) if any(row)]
    if not rows or rows[0] != columns or any(len(row) != len(columns) for row in rows):
        return None
    return {row[0]: row[1:] for row in rows[1:]}


def last_table(run, found, columns):
    blobs = [attachment["id"] for item in found for attachment in item.get("attachments") or [] if is_table(attachment)]
    if not blobs:
        return None
    return table((run / "tables" / blobs[-1]).read_text(encoding="utf-8"), columns)


def file_name(attachment):
    return attachment.get("filename") or attachment.get("name")


def tables(found):
    return [(item, attachment) for item in found for attachment in item.get("attachments") or [] if is_table(attachment)]


def reply_to(run, member, number, request):
    """What remembering.verdict() looks at. Without a table in the answer, no file is read."""
    found = replies(run, member, number, "chat.final.json") if (run / f"asked-{number}.json").exists() else []
    files = tables(found)
    # A new version of an earlier file, sent next to the file of this request, is not the answer to this request.
    before = {file_name(attachment) for old in range(number) for _, attachment in tables(replies(run, member, old, "chat.final.json"))}
    files = [each for each in files if file_name(each[1]) not in before] or files
    answer = request["answer"]
    return {
        "text": "\n".join(item.get("body") or "" for item in found), "last": found[-1].get("body") or "" if found else "",
        "ts": found[-1]["ts"] if found else None,
        "file": file_name(files[-1][1]) if files else None,
        "with_file": files[-1][0].get("body") or "" if files else "",
        "table": table((run / "tables" / files[-1][1]["id"]).read_text(encoding="utf-8"), answer["table"]) if files and "table" in answer else None,
    }


def check_memory(run, member):
    requests = load(run, "requests.json")
    asked = [load(run, f"asked-{number}.json")["ts"] for number in range(len(requests)) if (run / f"asked-{number}.json").exists()]
    return remembering.check(run, requests, asked, lambda number: reply_to(run, member, number, requests[number]), numbers, has_words)


def check(run, member):
    """Whether each request got its right answer, and what is wrong with the tables of the diaries."""
    result = {"answers": [], "right": 0, "missed": [], "extra": [], "wrong_number": [], "no_table": [], "reminders": len(
        list(run.glob("reminded-*.json")))}
    for number, request in enumerate(load(run, "requests.json")):
        answer = request["answer"]
        found = replies(run, member, number, "chat.final.json") if (run / f"asked-{number}.json").exists() else []
        if "table" not in answer:
            text = "\n".join(item.get("body") or "" for item in found)
            result["answers"].append(bool(found) and set(answer.get("numbers", [])) <= numbers(text)
                                     and has_words(text, answer.get("words", [])))
            continue
        given, truth = last_table(run, found, answer["table"]), answer["rows"]
        result["answers"].append(given == truth)
        if not request["files"]:
            continue
        if given is None:
            result["no_table"].append(number)
            given = {}
        result["right"] += sum(given.get(name) == row for name, row in truth.items())
        result["missed"] += sorted(set(truth) - set(given))
        result["extra"] += sorted(set(given) - set(truth))
        result["wrong_number"] += sorted(name for name in truth if name in given and given[name] != truth[name])
    result["expected"] = result["right"] + len(result["missed"]) + len(result["wrong_number"])
    result["all_right"] = all(result["answers"])
    return result


def answer_card(card):
    """The owner agrees with what the member recommends, and does nothing himself."""
    if card.get("kind") == "action":
        return {"text": "我現在沒辦法做，請用你自己做得到的方式完成。"}
    options = card.get("options") or []
    chosen = [index for index, option in enumerate(options) if option.get("ai_pick")] or [0][:len(options)]
    return {"text": "照你建議的做。", **({"option_idxs": chosen} if chosen else {})}


def main(command, args):
    if command == "_prepare":
        prepare(Path(args[0]), harness.find_scene(args[1]))
    elif command == "_message":
        print(json.dumps(message(Path(args[0]), args[1], int(args[2])), ensure_ascii=False))
    elif command == "_count":
        print(len(load(Path(args[0]), "requests.json")) - 1)
    elif command == "_replied":
        sys.exit(0 if replied(Path(args[0]), args[1], int(args[2])) else 1)
    elif command == "_answer":
        print(json.dumps(answer_card(json.load(sys.stdin)), ensure_ascii=False))
    elif command == "_tables":
        for item in scene_steps.listed(load(Path(args[0]), "chat.final.json"), "messages"):
            if item.get("from") == args[1]:
                print("\n".join(attachment["id"] for attachment in item.get("attachments") or [] if is_table(attachment)))
    elif command == "_check":
        run = Path(args[0])
        of_memory = "checks" in load(run, "requests.json")[0]["answer"]
        print(json.dumps((check_memory if of_memory else check)(run, args[1]), ensure_ascii=False, indent=1))
    else:
        raise ValueError(f"unknown helper {command}")


if __name__ == "__main__":
    scene_steps.run_command(main)

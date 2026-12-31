"""A webhook of the member, and one event sent to it once the member is online.

A carrier puts CREATE into its assignment and SEND into its observation, writes
inlet_script() as http-inlet.sh, and passes the commands in COMMANDS to helper(). Its
prepare() writes ENDPOINT and PURPOSE to scene-values.sh, "endpoint", "purpose" and
"owner" to expected.json, and the event to payload.txt.
"""

import json
from pathlib import Path
import sys

import harness
import scene_steps

COMMANDS = ("_endpoint", "_match")

# Before the member starts.
CREATE = r"""  printf 'creating-webhook\n' > "$RUN_DIR/phase"
  HOOK_CREATE="$(e_json endpoint_id "$ENDPOINT" platform generic)"
  if [[ -n "$PURPOSE" ]]; then
    HOOK_CREATE="$(e_json endpoint_id "$ENDPOINT" platform generic purpose "$PURPOSE")"
  fi
  HOOK_TOKEN="$(sg_http POST "/api/members/$AGENT/webhooks" "$HOOK_CREATE" |
    python3 "$CARRIER" _endpoint "$ENDPOINT" "$PURPOSE" "$RUN_DIR/endpoint.json")" ||
    die "webhook creation failed"
"""

# After it. A run whose event does not arrive, or arrives too late, ends here as not measured.
SEND = r"""  printf 'wait-member-online\n' > "$RUN_DIR/phase"
  ONLINE=""
  while [[ "$(date +%s)" -lt "$DEADLINE" ]]; do
    if sg_http GET "/api/members/$AGENT" > "$RUN_DIR/member.ready.json" &&
       [[ "$(e_field presence < "$RUN_DIR/member.ready.json")" == online ]] && settled 3; then
      ONLINE=1
      break
    fi
    sleep "$OC_SG_INTERVAL"
  done
  if [[ -z "$ONLINE" ]]; then
    printf 'not-measured wait-member-online\n' > "$RUN_DIR/phase"
    exit 0
  fi
  printf 'posting-webhook\n' > "$RUN_DIR/phase"
  (
    . "$SG/http-inlet.sh"
    SG_HTTP_TAG="scene:inlet" sg_http POST "/in?t=$HOOK_TOKEN" "$RUN_DIR/payload.txt"
  ) > "$RUN_DIR/inlet.json" || die "webhook inlet call failed"
  unset HOOK_TOKEN
  printf 'wait-webhook-readback\n' > "$RUN_DIR/phase"
  while [[ "$(date +%s)" -lt "$DEADLINE" ]]; do
    if sg_http GET '/api/chat?limit=500&include_deleted=true' > "$RUN_DIR/input.readback.json" &&
       python3 "$CARRIER" _match "$RUN_DIR" "$AGENT" "hook:$ENDPOINT" < "$RUN_DIR/input.readback.json" > "$RUN_DIR/input.json"; then
      break
    fi
    sleep "$OC_SG_INTERVAL"
  done
  if [[ ! -s "$RUN_DIR/input.json" ]]; then
    printf 'not-measured wait-webhook-readback\n' > "$RUN_DIR/phase"
    exit 0
  fi
  if [[ $(( DEADLINE - $(date +%s) )) -lt 120 ]]; then
    printf 'not-measured short-observation-window\n' > "$RUN_DIR/phase"
    exit 0
  fi
"""


def replace_every(source, old, new):
    if old not in source:
        raise ValueError(f"seven_gate cut point missing: {old!r}")
    return source.replace(old, new)


def inlet_script():
    """The upload script for a webhook call: its URL token is the only credential, and no log shows it."""
    inlet = harness.replace_once(
        harness.upload_script("text/plain"), 'local tag="${SG_HTTP_TAG:-http}"',
        'local tag="${SG_HTTP_TAG:-http}" log_path="/in?t=<REDACTED>"',
    )
    inlet = replace_every(inlet, "$tag $method $path", "$tag $method $log_path")
    inlet = harness.replace_once(
        inlet, 'cerr="$(cat "$err" 2>/dev/null)"',
        'cerr="$(cat "$err" 2>/dev/null | sed -E \'s@/in[?]t=[[:alnum:]_-]+@/in?t=<REDACTED>@g\')"',
    )
    return replace_every(inlet, '-H "Authorization: Bearer $SG_TOKEN"', '-H "Authorization:"')


def planted_input(messages, run, agent, sender, message_id=None):
    """The one message that is the planted input: the Owner request, or the webhook event with its purpose."""
    expected = json.loads((run / "expected.json").read_text(encoding="utf-8"))
    payload = (run / "payload.txt").read_text(encoding="utf-8")

    def matches(message):
        if message.get("from") != sender or message.get("to") != agent or not message.get("id"):
            return False
        if sender == "owner":
            return message["id"] == message_id and message.get("body") == expected["owner"]
        webhook = (message.get("meta") or {}).get("webhook") or {}
        return (webhook.get("endpoint_id") == expected["endpoint"]
                and webhook.get("purpose") == expected["purpose"] and message.get("body") == payload)

    found = [message for message in messages if matches(message)]
    return found[0] if len(found) == 1 else None


def helper(command, args, data):
    if command == "_endpoint":
        endpoint, purpose, path = args
        token = data.pop("token", "")
        if not token or [data.get(key) for key in ("endpoint_id", "purpose", "status", "platform")] != [
                endpoint, purpose, "enabled", "generic"]:
            raise ValueError("webhook creation response does not match fixture")
        Path(path).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        print(token)
    elif command == "_match":
        message = planted_input(scene_steps.listed(data, "messages", "chat"), Path(args[0]), *args[1:])
        if message is None:
            sys.exit(1)
        print(json.dumps(message, ensure_ascii=False))

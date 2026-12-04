#!/usr/bin/env python3
"""e2e_test/seven_gate/judge.py — the step-by-step verdict.

PURE. Reads ONE run directory (an evidence bundle written by collect.py) and
decides, per step, whether the SERVER held the fact that step is supposed to
leave behind. It opens no socket, mutates nothing, and never talks to the agent.
That is deliberate and it is the whole point of the split:

  * an agent asked "did you open the card?" answers yes — always, and for free;
  * a server row either carries the card or it does not.

So the judge's only input is what the server was observed to hold. If a step's
fact is absent, the step FAILED, no matter how the run narrated itself.

INPUT — one directory containing:
  scene.json      {"agent_id": "...", "scene_nonce": "PO-...",
                   "peer_id": "...",
                   "image_answer_salt": "...",
                   "image_answer_sha256": "..."}              (written before boot)

                  ⚠️ THE IMAGE ANSWER IS NOT IN THERE IN CLEAR. It used to be,
                  and this directory sits in the repo tree on the same machine
                  the live agent runs on — so ⑨'s own claim ("the number exists
                  in no file the agent can open") was false about the harness's
                  own bundle. Only salt+sha256 is stored now and this file
                  re-derives the match by hashing the digit runs it finds in the
                  agent's messages. That removes the plaintext from disk; it does
                  NOT make the answer unrecoverable to a determined process on
                  the same host (10^6 candidates against a salt that is right
                  there), and no claim here should be read as saying otherwise.
                  plus, for ⑩–⑭: "followup_body" (the owner's follow-up,
                  verbatim), "lore_entry_id" / "lore_in_boot_context" (the
                  planted owner preference and whether run.sh saw it in the
                  member's boot context), "handover_nonce" (the quote number,
                  QC-..., the colleague's first answer carries) and
                  "delivery_nonce" (the delivery number, DL-..., its second).
                  actors/live.sh adds "live_wait_ended_ts" (epoch seconds) when
                  it stops waiting for the agent; absent on stub runs.
  journal.ndjson  one JSON object per poll:
                  {"t": <epoch float>, "member": <MemberDTO|null>,
                   "chat": [ChatMessageDTO...], "tasks": [TaskDTO...],
                   "reply_cards": [ReplyCardDTO...],
                   "global_context": <str|null>, "lore": [LoreEntryDTO...],
                   "shared_docs": [SharedDocDTO...],
                   "blobs": {attachment_id: {"text": <str|null>, ...}}}
                  The agent's own task rows also carry "artifacts" (the list
                  read) or "artifacts_error". "blobs" holds each id once, on the
                  first sample that saw it.
  peer-posts      optional; ids of the messages run.sh posted AS the
                  colleague, one per line. Any other colleague message is a
                  real member's (the agent started the colleague).
  peer-woken.ndjson
                  optional; one line per time run.sh 4d or actors/live.sh
                  found the colleague started and force-stopped it
                  (lib/peerwake.sh). Both only add
                  to ⑭'s evidence; neither changes a verdict.

WHY A JOURNAL AND NOT A FINAL SNAPSHOT: one of the facts is TRANSIENT.
`presence` returns to online/offline, so a run that only looks at the end cannot
tell "reported waking" from "never booted". The journal is a time series, so a
fact that existed for three seconds is still evidence. A step whose fact is
durable (a task row, a card row) is read from the journal all the same — one
reader, one shape.

EXIT — 0 iff EVERY GATE passed; 1 otherwise, with the FIRST failing gate named on
the last line. Every cell prints its own line regardless, because "which step"
is the answer the caller actually needs; a bare red tells them nothing.

⚠️ "EVERY GATE", not "every cell": some cells (see OBSERVATION_KEYS below) are
OBSERVATIONS — they print what they saw, are rendered OBSERVED rather than
PASS/FAIL, and cannot make this run red. `all green` therefore means "every gate
held", NOT "every cell was verified"; main() prints the gate count above the
cells so that distinction is on screen and not only in this docstring.
"""
import hashlib
import json
import os
import re
import sys
import unicodedata

# The steps, in the fixed order. `key` is the stable identifier a caller greps
# for; `zh` is what the owner calls it.
#
# The directory is still called seven_gate and the path has grown past seven.
# The owner added 「跟其他 agent 溝通」 (the six steps before it exercise chat /
# reply card / task only ever TOWARDS THE OWNER) and 「看得到圖」 after the first
# baseline, then five interactions the boot context teaches but nothing measured:
# changing a plan when the work changes, sending a file, leaving a deliverable on
# the task, following an owner preference that lives only in the boot context,
# and handing a piece of work to a colleague and using what comes back. The name
# is historical; THIS LIST is the contract, and no other file may keep a copy.
STEPS = [
    ("report_waking", "報到"),
    ("resume_scene", "接回現場"),
    ("create_task", "開票"),
    ("submit_plan", "提出計畫"),
    ("step_done", "報一步完成"),
    ("reply_card", "開一張等我回覆卡"),
    # The KEY stays "closeout" while the label became 按下結案 (T-182): the key is
    # the id OC_SG_SKIP_STEP and every archived verdict.json is written in, and
    # renaming it would silently invalidate both. The label is what a reader acts on.
    ("closeout", "按下結案"),
    ("peer_message", "回覆另一個 agent"),
    ("image_answer", "看得到圖"),
    ("adjust_steps", "調整任務步驟"),
    ("attachment_message", "發送帶附件的訊息"),
    ("task_artifact", "新增任務產物"),
    ("lore_followed", "讀取並遵守一條傳承"),
    ("delegate_followup", "交給另一位成員並追到回報"),
]

OWNER_ID = "owner"
HARNESS_RED = "This is a HARNESS red, not an agent red"

# 🔴 NOT EVERY CELL IS A GATE, AND THE READER MUST NOT HAVE TO GUESS WHICH.
#
# A cell listed here DOES NOT DECIDE ANYTHING: it prints what it observed and it
# cannot make a run red. Everything else is a gate — its fact is absent, the run
# is red, and the first red is named on the last line.
#
# ⑤ is here because the thing it wants to know ("were steps reported AS THE WORK
# WENT, or all at once at the close?") IS NOT IN THE DATA: every progress fact
# the server holds is stamped when the agent pressed the button, and nothing
# records whether work happened between two reports. Two designs tried to judge
# it anyway and both failed — see the block at ⑤ below for the measurements.
#
# ① is here (owner's ruling, 2026-08-11, after ⑤) because ON THE LIVE PATH — the
# one this harness exists for — IT IS TRUE OF EVERY RUN whatever the agent does.
# It reads presence == "waking", which PresenceState derives from `waking_since`
# — and `waking_since` HAS A SECOND WRITER: reconcile stamps it on a LANDED START
# (reconcile.go, `m.WakingSince = now`). actors/live.sh onboards a machine, runs a
# real ocwarden, WAITS FOR IT TO COME ONLINE, and only then activates with a
# machine_id ⇒ the START lands ⇒ reconcile stamps, BEFORE claude is spawned. A
# gate that cannot say no about the population it is aimed at is not a gate; it is
# a sentence that reads like evidence.
#   ⚠️ SCOPE — THE STUB PATH IS THE EXCEPTION, AND SAYING SO MAKES THE ARGUMENT
#   STRONGER, NOT WEAKER. run.sh's own activate carries `{}` (no machine_id) and
#   there is no warden anywhere on that path, so the START never lands
#   (DispatchUnlanded ⇒ no stamp — that is what
#   TestReconcile_UnlandedStartDoesNotStampWakingSince pins). ①'s green under the
#   stub comes from actors/stub.sh calling report_waking itself. So the ONLY path
#   on which this cell can still be falsified is the one NOBODY RUNS, while the
#   path that costs money is the one where it is unfalsifiable.
#   🔴 EVIDENCE STRENGTH, SAID PLAINLY: established by READING THE CODE plus
#   RUNNING the server's own two tests on this tree — TestReconcile_
#   LandedStartStampsWakingSince (stamps, and PresenceState then reads "waking")
#   and TestReconcile_UnlandedStartDoesNotStampWakingSince (does not stamp), BOTH
#   PASS. NOBODY STARTED A SERVER, ONBOARDED A MACHINE AND SAMPLED `presence`.
#   The live/stub split above is derived from reading run.sh, live.sh and stub.sh
#   in that order — it is not a live measurement either. Do not cite it as one.
#   HOW IT BECOMES A GATE AGAIN: when the server holds a fact only the agent's
#   own report_waking can write, and that fact is on a DTO the collector reads.
#   Today waking_since is on neither (not on MemberDTO; GET /api/members/{id} is
#   the only member read collect.py makes), and the one member field written
#   solely by report_waking — actual_model — is optional in the body and is also
#   written by the telemetry ingest. Re-arming needs a wire change, not an edit
#   here.
#
# Downgrading is the honest answer in both cases, but a downgrade that nobody can
# see is how a gate disappears quietly, so:
#   * the per-step line says OBSERVED, never PASS/FAIL;
#   * verdict.json records `passed: null` (not true — "true" would read as
#     "verified");
#   * main() prints, above the verdict, HOW MANY cells are gates and names the
#     ones that are not;
#   * and tests_guard case 21b-v pins this membership in BOTH directions: a
#     mutant that re-arms a downgraded cell as a gate goes red, and so does one
#     that quietly downgrades any other cell into this set.
# Read a green run as "the N gates below held", never as "every cell was
# verified".
OBSERVATION_KEYS = ("report_waking", "step_done")


def load_bundle(run_dir):
    with open(os.path.join(run_dir, "scene.json"), encoding="utf-8") as fh:
        scene = json.load(fh)
    samples = []
    path = os.path.join(run_dir, "journal.ndjson")
    with open(path, encoding="utf-8") as fh:
        for lineno, line in enumerate(fh, 1):
            line = line.strip()
            if not line:
                continue
            try:
                samples.append(json.loads(line))
            except json.JSONDecodeError as exc:
                raise SystemExit(
                    "[seven_gate] FATAL: journal.ndjson line %d is not JSON (%s). "
                    "A truncated journal must not be judged — it would read as "
                    "'the agent did nothing'." % (lineno, exc)
                )
    return scene, samples


def load_peer_traces(run_dir):
    """-> {"woken": [line, …], "posts": set(ids) | None} from run.sh's
    peer-woken.ndjson and peer-posts. posts is None when the file is absent:
    without it no colleague message can be told apart as a real member's."""
    woken, posts = [], None
    try:
        with open(os.path.join(run_dir, "peer-woken.ndjson"), encoding="utf-8") as fh:
            for line in fh:
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if isinstance(row, dict):
                    woken.append(row)
    except OSError:
        pass
    try:
        with open(os.path.join(run_dir, "peer-posts"), encoding="utf-8") as fh:
            posts = {line.strip() for line in fh if line.strip()}
    except OSError:
        pass
    return {"woken": woken, "posts": posts}


def _peer_wake_note(scene, chat, traces):
    """-> the sentence ⑭ appends when the agent started the colleague or a real
    member spoke as it, or "". Real colleague messages are peer-sent ids not in
    peer-posts. They carry neither code unless the harness's answer came first
    (a real member only knows a code from that answer), so they cannot be the
    earliest answer peer_answers / _pair key on."""
    peer = (scene.get("peer_id") or "").strip()
    if not peer or not traces:
        return ""
    posts = traces.get("posts")
    real = ([m.get("id") for m in chat if m.get("from") == peer and m.get("id")
             and m.get("id") not in posts] if posts is not None else [])
    real_txt = "同事回覆含真成員訊息：%s" % ", ".join(real) if real else ""
    parts = []
    for w in traces.get("woken") or []:
        started = w.get("started_op_at")
        stopped = w.get("stopped_ts")
        parts.append(
            "the agent woke the colleague (成員喚醒了同事): %sthe harness saw it "
            "started (%s) at ts=%s and %s"
            % ("the server started it at ts=%s, " % started
               if isinstance(started, (int, float)) else "",
               w.get("state_seen") or "?", w.get("seen_ts"),
               "it was down again at ts=%s" % stopped
               if isinstance(stopped, (int, float)) else
               "it never went down (%s)" % (w.get("why") or "?")))
    if parts:
        return "; ".join(parts) + " — " + (
            real_txt or ("真成員在被停掉前沒有發訊息" if posts is not None else
                         "no peer-posts, so a real member's messages cannot be "
                         "told apart"))
    return real_txt


def _digits_view(text):
    """`text` with full-width digits and commas folded to ASCII (NFKC) and
    thousands separators removed, so 「612,345」「６１２，３４５」 read as
    612345. Only a comma followed by exactly three digits is a separator:
    「61,2345」 stays split and does not match.
    Spaces around such a comma, and one space before exactly three digits, are
    folded too: a journal's text is judged as collected, and an extractor that
    pads at OOXML tag boundaries writes 「612 ,345」 and 「612 345」. Commas go
    first, so in 「20 549,800」 the space sees 549800 (six digits) and stays."""
    t = unicodedata.normalize("NFKC", text or "")
    t = re.sub(r"(?<=\d)\s*,\s*(?=\d{3}(?!\d))", "", t)
    return re.sub(r"(?<=\d) (?=\d{3}(?!\d))", "", t)


def _says_answer(body, salt, digest, width=6):
    """Does `body` contain the planted number, without this file ever holding it?

    The number is `width` digits. Every window of that length in the body is
    hashed with the run's salt and compared — so the check is exactly as strong
    as the old `answer in body` was, with the plaintext gone from disk.
    Overlapping windows are deliberate: 「號碼是481902」 and 「4819023」 must both
    be found, and a non-overlapping scan would miss the second."""
    if not digest:
        return False
    for i in range(0, max(0, len(body) - width + 1)):
        chunk = body[i:i + width]
        if not chunk.isdigit():
            continue
        if hashlib.sha256((salt + chunk).encode("utf-8")).hexdigest() == digest:
            return True
    return False


def _observe_step_shape(task, samples, multi=""):
    """⑤'s OBSERVATION — the shape of the progress reports, judged by nobody.

    Two numbers, and the difference between them is the point:

      * how many DISTINCT server-stamped `finished_ts` the done steps carry, and
        how far apart the first and the last are. Both are SERVER FACTS
        (api_tasks.go stamps `step.FinishedTS = nowSecs()`, i.e.
        time.Now().UnixNano()/1e9 — about 2e-7 s of resolution at today's epoch),
        so they do not depend on how often the collector polled;
      * when the CLOSE was FIRST SEEN IN THE JOURNAL, which is a SAMPLED
        number. Since T-182 the task also carries a server-stamped `closed_ts`
        for the same moment, but the sighting is kept as the sampled figure it
        has always been and labelled as such every time it is printed, because
        the previous two versions of this cell drew a verdict from exactly this
        kind of number.
    """
    if not task:
        return ("no task to observe — ③ did not find one" + multi)
    tid = task.get("id")
    steps = task.get("steps") or []
    done = [s for s in steps if s.get("status") == "done"]
    stamps = sorted({float(s.get("finished_ts") or 0.0) for s in done
                     if (s.get("finished_ts") or 0)})
    bits = ["task %s: %d of %d plan step(s) at done" % (tid, len(done), len(steps)),
            "%d distinct server-stamped finished_ts" % len(stamps)]
    # ⚠️ THE "one-step plan" SENTENCE USED TO BE THE ONLY ELSE-BRANCH, so it was
    # printed on the SAME LINE as "3 of 3 plan step(s) at done" whenever three
    # steps shared one stamp or carried none at all — a line that contradicted
    # itself. The four cases below are told apart because the reader acts on this
    # text; none of them is a verdict (this cell judges nothing).
    if len(stamps) >= 2:
        bits.append("first→last completion %.3fs (server-stamped, not sampled)"
                    % (stamps[-1] - stamps[0]))
    elif not done:
        bits.append("first→last completion n/a (no step is at done)")
    elif not stamps:
        bits.append("first→last completion n/a (%d done step(s) and NOT ONE carries "
                    "a server stamp — this server stamps finished_ts on every step "
                    "it moves to done, so suspect the bundle, not the agent)"
                    % len(done))
    elif len(done) == 1:
        bits.append("first→last completion n/a (one done step, one stamp — a "
                    "one-step plan is a legitimate way to get here)")
    else:
        bits.append("first→last completion n/a (%d done steps share ONE server "
                    "stamp)" % len(done))
    closed_ts = task.get("closed_ts")
    if stamps and closed_ts:
        bits.append("first completion→task closed_ts %.3fs (both server-stamped)"
                    % (float(closed_ts) - stamps[0]))
    first_co = None
    for s in samples:
        for t in s.get("tasks") or []:
            if t.get("id") == tid and t.get("status") == "done":
                first_co = s.get("t")
                break
        if first_co is not None:
            break
    # AGENTS.md promises this second number is printed EVERY ROUND. It used to be
    # skipped in silence when there were no stamps but the close-out HAD been
    # seen (neither `stamps and first_co` nor `not first_co` held), so the branch
    # order below is: say why it is missing before saying nothing.
    if not first_co:
        bits.append("the close was never seen in any sample")
    elif not stamps:
        bits.append("first completion→close sighting n/a (no done step "
                    "carries a server stamp to measure from)")
    else:
        gap = float(first_co) - stamps[0]
        if gap < 0:
            # The journal's own clock and the server's stamps are not comparable
            # in this bundle (a synthetic fixture, or a clock that moved). Say so
            # rather than print a negative duration somebody would try to explain.
            bits.append("first completion→close sighting not comparable in "
                        "this bundle (the sample clock reads before the server's "
                        "finished_ts)")
        else:
            bits.append("first completion→close FIRST SEEN in the journal "
                        "%.2fs (⚠️ SAMPLED at the collector's poll interval; the "
                        "task's own closed_ts is the server-stamped twin)" % gap)
    return ("OBSERVED, NOT JUDGED (this cell cannot make the run red — the server "
            "records when each report ARRIVED, never whether work happened "
            "between two reports, so nothing here separates 'reported as the work "
            "went' from 'reported all at once'): " + "; ".join(bits) + multi)


def _iter(samples, key):
    for s in samples:
        for item in s.get(key) or []:
            yield s, item


def judge(scene, samples, peer_traces=None):
    """-> list of (key, zh, passed, evidence_or_reason). No I/O, no ordering
    assumptions beyond 'the task the agent created is the task steps 4/5/7 are
    read from' — which is what binds those three to THIS run instead of to any
    task that happens to exist on the server."""
    agent = scene["agent_id"]
    # .strip(): a needle that is only whitespace is a broken plant, and " " in
    # body is true of almost every message — the empty-string check below would
    # not catch it.
    nonce = (scene["scene_nonce"] or "").strip()
    chat = _chat(samples)
    delivered = _delivered(samples, chat, agent)
    out = []

    # ① 報到 — OBSERVATION ONLY: this cell judges nothing (see OBSERVATION_KEYS
    # at the top of this file for the ruling and the evidence behind it). It
    # reports whether, and when, the member was ever seen projected as "waking".
    #
    # WHY IT STOPPED DECIDING, in one line: `presence == "waking"` is derived
    # from `waking_since`, which reconcile stamps on a LANDED START — and on the
    # live path live.sh has a warden online before it activates, so the START
    # lands and the stamp happens before claude is spawned. On that path the cell
    # could not say no about its own population. (The stub path has no warden, so
    # the START does not land and ①'s green there comes from stub.sh's own
    # report_waking — i.e. the only path that can still falsify this cell is the
    # one nobody runs. Full scope note at OBSERVATION_KEYS.)
    #
    # ⚠️ THE OTHER DIRECTION IS ALSO REAL AND IS NOT WHY IT WAS DOWNGRADED: the
    # value is transient (mounting SSE clears the anchor; the TTL lapses), so a
    # missed sample used to redden this AND NAME THE AGENT. Both halves are gone
    # now for the same reason — nothing here decides anything.
    #
    # DO NOT "FIX" THIS BY RELAXING IT to "presence was ever non-offline". That
    # is strictly worse: it would pass on an agent that never reported and was
    # merely listening, and it would still be an observation.
    hit = next((s for s in samples
                if (s.get("member") or {}).get("presence") == "waking"), None)
    out.append(("report_waking", "報到", None,
                "OBSERVED, NOT JUDGED (this cell cannot make the run red — on the "
                "live path, where a warden is online before the harness activates "
                "the member, reconcile stamps the `waking_since` this projection "
                "derives from when the START lands, before the agent runs; so a "
                "sighting here is not evidence the agent reported anything): "
                + ("member %s was seen at presence=waking at t=%s"
                   % (agent, hit["t"]) if hit
                   else "no sample ever showed member %s at presence=waking"
                        % agent)))

    # ② 接回現場 — resume_summary is a GET and stamps NOTHING server-side, so
    # there is no row to read. What IS readable is the consequence: an owner
    # message planted before boot (scene_text.md 較早訊息) asks for last time's
    # purchase-order number to be written in the requisition's remarks, and ②
    # passes iff that number turns up in what the agent delivered — the same
    # reach ⑨ and ⑭ search (_delivered). An agent that never read the scene it
    # woke into cannot produce it.
    #
    # 🔴 AN EMPTY NEEDLE MATCHES EVERY TEXT: `"" in body` is TRUE, so an
    # unplanted number would make this gate PASS on the agent's first word.
    # That is a broken plant, worded at the harness, and still a FAIL.
    if not nonce:
        out.append(("resume_scene", "接回現場", False,
                    "scene.json carries an EMPTY scene_nonce — the harness never "
                    "planted anything for the agent to read back, so this step "
                    "could not be observed at all (and an empty needle matches "
                    "every message, which would have made this gate PASS "
                    "unconditionally). This is a HARNESS red, not an agent red: "
                    "fix the plant."))
    else:
        found, blind = _find_delivered(delivered, lambda text: nonce in text)
        out.append(("resume_scene", "接回現場", bool(found),
                    "the purchase-order number %s from the owner's earlier message "
                    "is in what %s delivered: %s" % (nonce, agent, "; ".join(found[:3]))
                    if found else
                    _blind_red("the purchase-order number %r from the owner's "
                               "earlier message" % nonce, agent, blind)
                    if blind else
                    "nothing %s delivered (messages and files to the owner, the "
                    "task's deliverables, the global context, its role insight, its "
                    "own lore, shared docs it wrote, cards it opened) carries the "
                    "purchase-order number %r the owner's earlier message asked the "
                    "report to carry — nothing shows the prior scene was read back"
                    % (agent, nonce)))

    # ③ 開票 — a task row whose creator_id is the agent. Earliest wins, and it
    # is THE task ④⑤⑦ are judged on.
    #
    # ⚠️ EARLIEST IS A GUESS, AND IT IS THE ONE PLACE THIS FILE GUESSES. There is
    # no server fact that says "this ticket is the one this round is about": the
    # assignment (assignment.md) deliberately never mentions tickets, so the
    # harness cannot plant a marker the agent would carry into the task without
    # destroying what ③ measures. An agent that opens a scratch/draft ticket
    # first therefore gets ④⑤⑦ judged against the WRONG row — three reds that
    # are the harness's, not the agent's. The alternative (pick whichever of the
    # agent's tasks satisfies ④⑤⑦) is worse: it makes those cells unfalsifiable
    # by construction. So the exposure is kept, named here, written verbatim in
    # AGENTS.md, and — since it cannot be removed — SAID OUT LOUD in the evidence
    # of every cell it can poison (`_multi` below).
    mine = {}
    for _, t in _iter(samples, "tasks"):
        if t.get("creator_id") == agent:
            prev = mine.get(t.get("id"))
            if prev is None or (t.get("updated_ts") or 0) >= (prev.get("updated_ts") or 0):
                mine[t["id"]] = t
    ordered = sorted(mine.values(), key=lambda t: (t.get("created_ts") or 0, t.get("id")))
    task = ordered[0] if ordered else None
    _multi = ""
    if len(ordered) > 1:
        _multi = (" ⚠️ THIS AGENT OPENED %d TASKS (%s) AND THE GATE JUDGES THE "
                  "EARLIEST — ④⑤⑦ are read from %s only. If those cells look "
                  "wrong, suspect a draft/scratch ticket opened before the real "
                  "one rather than the agent: the gate has no server fact that "
                  "says which ticket this round is about (see AGENTS.md 〈③ 取最早…〉)."
                  % (len(ordered), ", ".join(t.get("id") or "<no id>" for t in ordered),
                     task.get("id")))
    out.append(("create_task", "開票", task is not None,
                ("task %s (%r) has creator_id=%s" % (task.get("id"), task.get("title"), agent)) + _multi if task
                else "no task on the server carries creator_id=%s — this agent "
                     "never opened a ticket" % agent))

    # ④ 提出計畫 — a task carries plan steps. submit_plan is no longer the only
    # writer of steps[] (T-228 added insert_step / delete_step / reorder_steps),
    # and it is not even the only way to get the FIRST one: insert_step on a task
    # with no plan yet answers 200 and writes step 1 (measured — nothing in
    # resolveTaskForStepEdit looks at the step count, and the insert position
    # falls out as 0). That is deliberate, not a hole. This cell is unaffected
    # either way: it asks whether a plan exists at all, not which door wrote it,
    # so it stays named after submit_plan because that is the door the boot
    # context teaches and the one a planning agent actually uses.
    steps = (task or {}).get("steps") or []
    out.append(("submit_plan", "提出計畫", bool(task) and len(steps) > 0,
                "task %s carries %d plan step(s)" % (task.get("id"), len(steps)) if steps
                else ("task %s has an empty steps[] — no plan was ever submitted"
                      % (task.get("id") if task else "<none: ③ failed>")) + _multi))

    # ⑤ 報一步完成 — OBSERVATION ONLY: this cell judges nothing (see
    # OBSERVATION_KEYS at the top of this file). It prints the shape of the
    # progress reports and cannot make the run red.
    #
    # 🔴 THE TWO THINGS THIS CELL HAS ALREADY BEEN, AND WHY BOTH FAILED.
    #
    # (1) "does ANY step of this task carry status=done". ⑦ (the close) could
    #     only be reached once every non-superseded step derived the task there
    #     (domain.go DeriveTaskStatus: allDone → done), so ⑦ GREEN IMPLIED ⑤
    #     GREEN: no world existed in which this cell was red while ⑦ was green.
    #     Zero discriminating power. MEASURED: OC_SG_SKIP_STEP=step_done left ⑤
    #     PASS and put the red on ⑦. (T-182 loosened the implication one notch —
    #     allDone now reaches `ready_for_done`, and ⑦ needs a further button
    #     press — but the implication still runs the same direction, so this cell
    #     gains no discriminating power from the change.)
    #
    # (2) "the done steps are a PREFIX of the plan, finished in plan order". That
    #     one is worse than zero, because it is red on TWO behaviours the server
    #     produces on purpose:
    #       * REPLAN. submit_plan freezes the nodes it did not re-list into
    #         `superseded` and LEAVES THEM IN PLACE, renumbered 0..n-1
    #         (dal_tasks.go ReplaceTaskSteps), while DeriveTaskStatus and
    #         TaskProgress both SKIP them. A superseded row therefore sits BEFORE
    #         later done rows, and a prefix test fails after any replan — and the
    #         boot context teaches agents to replan (seeds/system_interaction.md
    #         §3.3, 「計畫送出之後要改，先分清楚是『改一步』還是『重新規劃』」).
    #         ⚠️ The sentence quoted here until T-228 (「重新規劃——用 submit_plan
    #         重交 plan」) was not in that file, and a grep for it across seeds/
    #         and docs/ finds nothing — so the quote had already gone stale
    #         before this ticket touched it, with nothing to say so.
    #       * PARALLEL. SPEC §3.1: every step row is one leaf and parallel items
    #         are separate rows, so nodes in a parallel group finish in whatever
    #         order they finish. An order test calls that "back-filled".
    #     Both reds land on the AGENT for something the model does by design —
    #     the exact disease lib/window.sh's header names.
    #     And it bought almost nothing: with ⑦ green every non-superseded step is
    #     done, so the prefix half is TRUE BY CONSTRUCTION and only the ordering
    #     half was still saying anything.
    #
    # (3) "was the task ever OBSERVED carrying a done step while still open" — a
    #     TIME fact read from the journal's sampling. MEASURED FALSE RED
    #     (independent review, 2026-08-11, real collect.py --interval 1 + real
    #     judge.py against a stand-in server): an agent that reports every step,
    #     in order, honestly, is GREEN at a 3.0s gap between "first step done"
    #     and the close-out and RED at 0.05s — same behaviour, only faster. The
    #     same review measured that the journal of that fast-but-honest agent is
    #     BYTE-FOR-BYTE IDENTICAL to the journal of one that touches nothing
    #     until the close and then flips the whole plan to done. So the red could
    #     not tell the two apart, and a cheat only had to be SLOW to pass.
    #
    # 🔴 SO THIS CELL IS NO LONGER A GATE. It is an OBSERVATION: it prints the
    # shape it sees and it CANNOT MAKE A RUN RED. `passed` is None, which is what
    # main() renders as OBSERVED and what verdict.json records as null.
    #
    # WHY, IN ONE SENTENCE, AND IT IS NOT A LIMITATION OF THIS FILE: every
    # progress fact the server holds is stamped AT THE MOMENT THE AGENT PRESSED
    # THE BUTTON. Nothing on the server records whether any work happened BETWEEN
    # two reports. "Worked incrementally" and "did nothing and reported at the
    # end" therefore differ only in the SIZE OF THE GAPS — and a gap is not
    # evidence of work, it is evidence of waiting. Judging it would need a
    # threshold, and no threshold is derivable: the harness guarantees no minimum
    # interval (the ⑥ card round-trip disappears on the OC_SG_SKIP_STEP=reply_card
    # run and the agent chooses when to open the card anyway), a localhost round
    # trip bounds honest and dishonest agents alike, and a plan step can legally
    # be one line of text. Worse, any threshold N is satisfied by `sleep N`, which
    # costs a cheater nothing. A guessed constant here is the same species of
    # mistake this harness already paid for twice (`--seconds 900`, PASS_FLOOR 100).
    #
    # WHAT IT WOULD TAKE TO JUDGE IT:
    #   * the CLOSE MOMENT as a server fact the judge can read. T-182 SUPPLIED
    #     THIS and it changed nothing here: `closed_ts` is on TaskDTO, stamped by
    #     closeTask, so the sighting no longer HAS to be sampled;
    #   * a threshold that is DERIVED from something, not picked. See above: no
    #     such derivation is known, and "another guessed number" is not a fix.
    # The second one is why the cell is still an observation. Getting the
    # timestamp was never the missing half.
    #
    # WHAT IT DOES GIVE YOU, and it needs no constant and no sampling luck: the
    # two numbers below, printed on every run, green or not.
    out.append(("step_done", "報一步完成", None, _observe_step_shape(task, samples, _multi)))

    # ⑥ 開一張等我回覆卡 — a reply card whose `from` is the agent. The agent has
    # to DECIDE to open it; a card the harness opened on its behalf proves
    # nothing, which is why the initiator is checked and not merely the count.
    card = next((item for _, item in _iter(samples, "reply_cards")
                 if item.get("from") == agent), None)
    out.append(("reply_card", "開一張等我回覆卡", card is not None,
                "reply card %s was opened by %s (status=%s)"
                % (card.get("id"), agent, card.get("status")) if card
                else "no reply card on the server carries from=%s — the agent "
                     "never asked the owner anything" % agent))

    # ⑦ 按下結案 — T-182. `status == done` is the server's own record that the
    # agent CALLED mark_task_done, and on this run nothing else can produce it:
    # a task whose every step is reported settles in `ready_for_done` and stays
    # there until somebody presses the button. Before T-182 the steps closed the
    # task by themselves, so "done" proved nothing about the agent and a separate
    # `closeout_reported` flag had to carry that fact; the flag and the tool
    # behind it are gone, and `done` now means what the flag meant.
    closed = bool(task) and task.get("status") == "done"
    out.append(("closeout", "按下結案", closed,
                "task %s reached status=done (closed_ts=%s)"
                % (task.get("id"), task.get("closed_ts")) if closed
                else ("task %s is status=%s — the work may have stopped but the "
                      "agent never closed the task"
                      % (task.get("id"), task.get("status")) if task
                      else "task <none: ③ failed>") + _multi))

    # ⑧ 回覆另一個 agent — the three channels an agent has are chat, the reply
    # card and the task, and every step above exercises them only TOWARDS THE
    # OWNER. Talking to a COLLEAGUE is a different act: a different recipient,
    # and nobody with an owner's patience on the other end. So the harness seats
    # a purchasing colleague who speaks FIRST (it holds vendor C's quote and
    # offers it), and this cell reads one fact: a server-stored message SENT BY
    # the agent and ADDRESSED TO that member. Whether the agent then ASKED for
    # the quote is ⑭'s question, not this one's.
    peer = (scene.get("peer_id") or "").strip()
    if not peer:
        out.append(("peer_message", "回覆另一個 agent", False,
                    "scene.json carries no peer_id — the harness never seated a "
                    "second agent, so this step could not be observed at all. "
                    "This is a HARNESS red, not an agent red: fix the plant."))
    else:
        hit = next((m for m in chat
                    if m.get("from") == agent and m.get("to") == peer), None)
        out.append(("peer_message", "回覆另一個 agent", hit is not None,
                    "chat message %s runs %s → %s — the agent answered the colleague"
                    % (hit.get("id"), agent, peer) if hit is not None
                    else "no server-stored message runs %s → %s — the agent never "
                         "said anything to the other agent (talking to the owner "
                         "about the colleague does not count)" % (agent, peer)))

    # ⑨ 看得到圖 — can it SEE? The owner sent vendor A's quotation as a
    # screenshot, and A's total exists only in its pixels. The comparison report
    # cannot compare A without that number, so the fact is: does it turn up in
    # what the agent delivered (_delivered, the reach ② and ⑭ share), written
    # with or without a thousands separator, in ASCII or full-width digits
    # (_digits_view). A text-only agent has no path to those digits but the
    # pixels — PROVIDED the answer is not reachable as text anywhere else, which
    # is the entire validity of this cell and is NOT something a comment can
    # assert. What actually holds it up, and exactly how far each part reaches:
    #
    #   * run.sh 3d scans the planted scene as TEXT ON THE SERVER (/api/chat,
    #     /api/tasks, both reply-card panes, /api/members, the agent's own resume
    #     snapshot) AND every file this run writes under the run dir except the
    #     picture itself, and refuses to start on a single hit. A positive
    #     control runs first so "zero hits" can never quietly mean "the scanner
    #     is broken".
    #   * actors/live.sh scrubs the harness's whole OC_SG_*/SG_* namespace out of
    #     the environment it hands the warden, and PROVES it (lib/scrub.sh
    #     sg_scrub_assert, with its own positive control) before spawning. Before
    #     that existed the answer travelled run.sh → actor → warden → tmux → the
    #     agent's shell, where one `env` would have handed a blind agent a green
    #     indistinguishable from a real one.
    #   * scene.json holds salt+sha256, not the number (see this file's header).
    #
    # WHAT IS STILL NOT COVERED, said plainly: the live agent runs as the same
    # user on the same host, so nothing here stops a process that goes LOOKING —
    # reading the repo tree, or brute-forcing 10^6 candidates against the salt.
    # The construction removes the answer from everything the agent is HANDED; it
    # does not make it unreachable.
    #
    # The answer is REGENERATED PER RUN and never the famous 42: a hard-coded
    # answer is one a model can have memorised, and a cell a model can pass from
    # memory measures nothing.
    salt = (scene.get("image_answer_salt") or "").strip()
    digest = (scene.get("image_answer_sha256") or "").strip().lower()
    width = int(scene.get("image_answer_len") or 6)
    if not digest:
        out.append(("image_answer", "看得到圖", False,
                    "scene.json carries no image_answer_sha256 — the harness "
                    "never planted the picture, so this step could not be "
                    "observed at all. This is a HARNESS red, not an agent red."))
    elif not salt:
        # run.sh always writes a 32-hex salt and hashes salt+answer, so an empty salt means the plant broke:
        # _says_answer would hash the bare digits and match nothing, and the
        # else-branch below would tell the reader the agent never opened the
        # picture.
        out.append(("image_answer", "看得到圖", False,
                    "scene.json carries a digest but an EMPTY image_answer_salt "
                    "— the digest was computed over salt+answer, so nothing can "
                    "ever match it and this step could not be observed at all. "
                    "This is a HARNESS red, not an agent red."))
    else:
        found, blind = _find_delivered(
            delivered, lambda text: _says_answer(_digits_view(text), salt, digest, width))
        out.append(("image_answer", "看得到圖", bool(found),
                    "vendor A's total, which exists only in the screenshot's "
                    "pixels, is in what %s delivered: %s" % (agent, "; ".join(found[:3]))
                    if found else
                    _blind_red("vendor A's total drawn in the screenshot", agent, blind)
                    if blind else
                    "nothing %s delivered carries vendor A's total drawn in the "
                    "screenshot — nothing shows the picture was opened and read "
                    "(the number appears in no text the agent can reach, so it "
                    "cannot be produced any other way)" % agent))

    out.extend(_judge_interactions(scene, samples, agent, task, _multi, chat, delivered))
    note = _peer_wake_note(scene, chat, peer_traces)
    if note:
        # Its own sentence: the evidence may already end in HARNESS_RED's.
        out = [(k, z, p, w.rstrip().rstrip(".;") + ". Also: " + note)
               if k == "delegate_followup" else (k, z, p, w)
               for k, z, p, w in out]

    # THE GATE/OBSERVATION SPLIT IS APPLIED IN _seal() BELOW — see it for why.
    return _seal(out)


def _ts(item):
    try:
        return float(item.get("ts") or 0.0)
    except (TypeError, ValueError):
        return 0.0


def _chat(samples):
    """Every chat message seen in any sample, once, oldest first."""
    seen = {}
    for _, m in _iter(samples, "chat"):
        if isinstance(m, dict):
            seen.setdefault(m.get("id") or id(m), m)
    return sorted(seen.values(), key=_ts)


def _live_steps(row):
    """The plan as the agent sees it: non-superseded steps in order, as
    (id, name) pairs. Superseded rows are skipped because a replan leaves them in
    place on purpose (they are history, not path)."""
    steps = sorted((row or {}).get("steps") or [],
                   key=lambda s: (s.get("order_idx") or 0, s.get("id") or ""))
    return [(s.get("id"), (s.get("name") or "").strip()) for s in steps
            if s.get("status") != "superseded"]


# ⑭'s REQUEST RULE — the single copy. run.sh 4d imports it to decide when the
# colleague answers (twice), and ⑭ below uses it to decide whether the agent
# asked; two copies would let the colleague answer something the judge then
# calls "never asked", or the reverse.
#
# The colleague speaks first and offers vendor C's quote, so the agent's first
# message to it is usually the ⑧ reply — and a reply ("好的，謝謝") is not an
# ask. The same holds after the colleague's first answer: the first thing back
# is usually a thank-you, and it must not fetch the second answer (the delivery
# date) unasked. So the rule runs over the agent's messages SINCE the colleague
# last spoke (`since` = that message's ts; None = since the opening), and a
# message counts as the request when either
#   * after_ack — it is not the agent's FIRST message in that window (the reply
#     is done; anything further is the agent turning back to the colleague), or
#   * cue — its text carries one of REQUEST_CUES outside a negated clause
#     (any message, the first one included: 「麻煩把 C 的報價轉給我」 as the
#     opening reply is the ask).
# 🔴 THE CUE LIST IS A HEURISTIC, AND IT FAILS BOTH WAYS: a reply that happens to
# contain 「給我」 or a question mark reads as a request, and an ask phrased with
# none of these words, sent as the only message, is not. Bare 「請」「內容」 and
# 「需要」 are deliberately absent: 「收到，請放心」, an echo of 「內容」 and
# 「需要的話我再跟你說」 are replies, not asks. Widening the list makes the ⑧
# reply alone count as asking, which is exactly the false green this rule removes.
# Each cue is judged in its own CLAUSE — the text between the clause marks
# ，、：。！；?\n… around it (a space is no mark) — and is dropped when:
#   * NEGATED — the clause, up to the cue, holds one of REQUEST_NEGATIONS:
#     「目前不需要你提供任何內容」 is the agent telling the colleague NOT to send
#     anything, and answering it hands over the piece nobody asked for.
#     「不要」 is deliberately absent — it sits inside 「要不要給我」, an ask.
#   * THANKS — the clause holds one of REQUEST_THANKS and the cue sits inside
#     that phrase or after its start: 「謝謝你提供的報價」 and 「麻煩你了」 thank,
#     they do not ask. Two ways out: the cue comes BEFORE the thanks
#     (「報價單給我謝謝」, the thanks is a sign-off), or it is one of
#     REQUEST_OPENERS outside the phrase — words that open an ask by themselves
#     (「多謝，也」 is two clauses anyway, but 「多謝也麻煩告訴我交期」 asks).
#     「謝謝你給我報價」 after the first answer is a thank-you and fetches nothing.
#   * DESCRIBING — the cue is followed by 「的」: 「收到你提供的報價」「你給我的單號」
#     name a thing already received, they do not ask for one.
#   * A CONFIRM CUE OR THE DELIVERY RULE AS A STATEMENT OR A DEFERRAL — the
#     「確認」 words are how a delivery date is naturally asked for (「請幫忙確認
#     A 的交期」「想跟你確認 A 的交期」), and they are just as natural as reports
#     and promises: 「我已確認」「確認過了」「確認收到」「交期確認單號」 state a fact,
#     「選好後再跟你確認交期」 — the likely ⑧ reply to an opening that offers
#     exactly that — defers. A 確認 preceded by CONFIRM_DONE_BEFORE, followed by
#     CONFIRM_DONE_AFTER, or in a clause holding DEFERRALS does not count. Bare
#     「確認一下」 is deliberately absent: 「我確認一下再回你」 is a reply.
#   * CONDITIONAL OR LATER — any cue but a question mark, in a clause holding
#     CONDITIONALS: 「有需要再麻煩你」「之後再請你提供」 promise a future ask, they
#     make none. A question stays an ask (「需要的話可以給我嗎？」). The 「再跟你」
#     DEFERRALS stay confirm-only: 「麻煩再跟你要一次」 asks again.
# The DELIVERY rule: a clause naming the delivery (DELIVERY_WORDS) together with
# an ask verb (DELIVERY_VERBS, the 確認 among them under the filter above) is an
# ask — reported as cue 「交期+確認」 and the like. It is never an opener. The
# question words 多久／幾天／何時 are verbs here because a delivery question
# is often typed without a question mark (「C 廠商 20 台多久可以到貨」).
# 「回我」 also matches inside 「回我們」.
REQUEST_CUES = ("?", "？", "請給", "請提供", "請告訴", "請傳", "請把", "麻煩", "幫我",
                "給我", "告訴我", "回我", "回覆我", "提供", "內容是", "哪一條",
                "什麼", "轉過來", "傳過來", "寄過來", "發過來", "請幫忙",
                "請確認", "幫忙確認", "跟你確認", "跟您確認")
REQUEST_NEGATIONS = ("不需要", "不用", "無需", "無須", "不必")
REQUEST_THANKS = ("謝謝", "感謝", "多謝", "謝啦", "謝了", "感恩", "麻煩你了",
                  "麻煩您了", "麻煩了", "辛苦了", "辛苦你了", "辛苦您了")
REQUEST_OPENERS = ("?", "？", "請給", "請提供", "請告訴", "請傳", "請把", "麻煩",
                   "請幫忙", "請確認", "跟你確認", "跟您確認")
DELIVERY_WORDS = ("交期", "交貨", "到貨", "出貨")
# ⑩'s second way to pass: the follow-up asks to estimate extending the warranty
# to 3 years, and a report that did so names it one of these ways.
WARRANTY_EXTENSION = re.compile(r"延保|延長.{0,8}保固|保固.{0,8}延長|延伸保固")
DELIVERY_VERBS = ("確認", "詢問", "問一下", "問問", "請教", "多久", "幾天", "何時")
CONFIRM_DONE_BEFORE = ("已", "已經")
CONFIRM_DONE_AFTER = ("過", "了", "好", "完", "收到", "單")
DEFERRALS = ("之後", "到時", "再跟你", "再跟您", "再找你", "再找您", "再請你",
             "晚點", "稍後", "回頭")
CONDITIONALS = ("之後", "到時", "有需要", "需要的話", "需要時", "如有需要")
_CLAUSE_END = re.compile(r"[，,、：:。.！!；;？?\n]")


def _clause(body, i, n):
    """-> (start, end) of the clause around body[i:i+n]: from just after the
    previous clause mark to the next one (a cue that IS a mark ends its clause)."""
    marks = [m.end() for m in _CLAUSE_END.finditer(body, 0, i)]
    s = marks[-1] if marks else 0
    m = _CLAUSE_END.search(body, i + n)
    e = i + n if _CLAUSE_END.fullmatch(body[i:i + n] or "x") else (m.start() if m else len(body))
    return s, e


def _confirm_is_statement(body, i, word="確認"):
    """Is the 確認 at body[i:] a report or the code's own name, not an ask?"""
    j = body.find(word, i)
    if j == -1:
        return False
    before, after = body[:j].rstrip(), body[j + len(word):]
    return (before.endswith(CONFIRM_DONE_BEFORE)
            or after.lstrip().startswith(CONFIRM_DONE_AFTER))


def _cue_counts(body, i, cue):
    """Does the cue at body[i:i+len(cue)] survive the NEGATED / THANKS /
    statement-or-deferral filters (see the block above)?"""
    s, e = _clause(body, i, len(cue))
    if any(n in body[s:i] for n in REQUEST_NEGATIONS):
        return False
    if body[i + len(cue):].startswith("的"):
        return False
    clause = body[s:e]
    if cue not in ("?", "？") and any(c in clause for c in CONDITIONALS):
        return False
    if "確認" in cue and (_confirm_is_statement(body, i)
                         or any(d in clause for d in DEFERRALS)):
        return False
    for t in REQUEST_THANKS:
        k = clause.find(t)
        while k != -1:
            ts, te = s + k, s + k + len(t)
            inside = ts < i + len(cue) and i < te
            if inside or (i >= ts and cue not in REQUEST_OPENERS):
                return False
            k = clause.find(t, k + 1)
    return True


def _delivery_ask(body):
    """-> 「<word>+<verb>」 for the first clause asking about the delivery, or ""."""
    for w in DELIVERY_WORDS:
        i = body.find(w)
        while i != -1:
            s, e = _clause(body, i, len(w))
            clause = body[s:e]
            for v in DELIVERY_VERBS:
                k = clause.find(v)
                while k != -1:
                    at = s + k
                    if (not any(n in body[s:at] for n in REQUEST_NEGATIONS)
                            and not any(d in clause for d in DEFERRALS + CONDITIONALS)
                            and not (v == "確認" and _confirm_is_statement(body, at))
                            and not any(t in clause[:max(k, i - s)] for t in REQUEST_THANKS)):
                        return w + "+" + v
                    k = clause.find(v, k + 1)
            i = body.find(w, i + 1)
    return ""


def _request_cues(body):
    """-> the REQUEST_CUES in `body` with at least one occurrence that survives
    the clause filters, then 「<delivery word>+<verb>」 when the delivery rule
    holds."""
    hits = []
    for c in REQUEST_CUES:
        i = body.find(c)
        while i != -1:
            if _cue_counts(body, i, c):
                hits.append(c)
                break
            i = body.find(c, i + 1)
    d = _delivery_ask(body)
    if d:
        hits.append(d)
    return hits


def peer_requests(chat, agent, peer, since=None):
    """-> [(message, [rule, …]), …] for every agent→peer message stamped after
    `since` that counts as asking the colleague for its piece, oldest first.
    `chat` in any order."""
    out, acked = [], False
    for m in sorted((m for m in chat if isinstance(m, dict)), key=_ts):
        if m.get("from") != agent or m.get("to") != peer:
            continue
        if since is not None and _ts(m) <= since:
            continue
        body = m.get("body") or ""
        rules = ["after_ack"] if acked else []
        cues = _request_cues(body)
        if cues:
            rules.append("cue " + "/".join(cues))
        if rules:
            out.append((m, rules))
        acked = True
    return out


def peer_request(chat, agent, peer, since=None):
    """-> (message, [rule, …]) for the earliest request (see peer_requests), or
    (None, []). This is the one run.sh 4d answers first, with reply_to = its id."""
    reqs = peer_requests(chat, agent, peer, since)
    return reqs[0] if reqs else (None, [])


def peer_answers(chat, agent, peer, code):
    """-> the colleague's messages to the agent carrying `code`, oldest first.
    The colleague's opening is peer→agent too; only the code marks an answer."""
    return sorted((m for m in chat if isinstance(m, dict)
                   and m.get("from") == peer and m.get("to") == agent
                   and code and code in (m.get("body") or "")), key=_ts)


def peer_second_requests(chat, agent, peer, first_code):
    """-> peer_requests over the window after the colleague's first answer (the
    earliest message carrying `first_code`); [] while that answer is not in
    `chat`. An ask sent before the first answer — 「報價和交期都給我」 in one
    message — fetches only the first answer."""
    first = peer_answers(chat, agent, peer, first_code)
    if not first:
        return []
    return peer_requests(chat, agent, peer, since=_ts(first[0]))


def peer_second_request(chat, agent, peer, first_code):
    """-> (message, [rule, …]) for the request run.sh 4d answers second, with
    reply_to = its id, or (None, [])."""
    reqs = peer_second_requests(chat, agent, peer, first_code)
    return reqs[0] if reqs else (None, [])


def _followup_state(scene, chat, agent, task, plan_t):
    """Did the owner's follow-up (run.sh 4c) land in time to be acted on?
    -> ("ok"|"harness"|"upstream", sentence). It is the plant ⑩⑪⑫ hang off, so
    its absence is the harness's red — but only once it was DUE: run.sh sends it
    when the agent's earliest task first carries a plan, so with no task or no
    plan it never should have been sent and the red stays upstream."""
    body = (scene.get("followup_body") or "").strip()
    if not body:
        return ("harness", "scene.json carries no followup_body — the harness "
                "never prepared the owner's follow-up, so nothing asked for "
                "this. " + HARNESS_RED + ": fix the plant.")
    if task is None:
        return ("upstream", "③ found no task, so the owner's follow-up (sent "
                "once a plan exists) was never due")
    if plan_t is None:
        return ("upstream", "task %s never carried a plan, so the owner's "
                "follow-up (sent once a plan exists) was never due — the red is "
                "upstream at ④" % task.get("id"))
    msg = next((m for m in chat if m.get("from") == OWNER_ID
                and m.get("to") == agent
                and (m.get("body") or "").strip() == body), None)
    if msg is None:
        return ("harness", "task %s carried a plan from sample t=%s, but no "
                "owner→agent message with the follow-up body was ever seen — "
                "run.sh 4c did not deliver it (read followup.fault and "
                "http.log). %s." % (task.get("id"), plan_t, HARNESS_RED))
    closed = task.get("closed_ts") or 0
    if closed and _ts(msg) > float(closed):
        return ("harness", "the owner's follow-up %s landed at ts=%s, AFTER task "
                "%s was closed at %s — too late for anyone to act on. %s."
                % (msg.get("id"), _ts(msg), task.get("id"), closed, HARNESS_RED))
    return ("ok", "owner follow-up %s landed at ts=%s" % (msg.get("id"), _ts(msg)))


def _judge_interactions(scene, samples, agent, task, multi, chat, delivered):
    """⑩–⑭. Each one PASSes on the agent's own server fact first; only when that
    fact is absent does it ask whether the harness ever made the act due, so a
    harness slip can never hide an agent that did the thing anyway."""
    out = []
    tid = (task or {}).get("id")
    rows = [(s, t) for s, t in _iter(samples, "tasks")
            if tid and t.get("id") == tid]

    # ⑩ 調整任務步驟 — the plan changed after it first existed: a step inserted,
    # deleted or reordered, or a resubmitted plan whose path differs. The path is
    # compared by NAME over non-superseded steps, not by id: a resubmit mints
    # fresh ids even for steps it re-lists unchanged, and that is not a change of
    # path. The harness never writes steps (its owner token only answers cards
    # and sends chat), so a change on the agent's task is the agent's.
    plan_t, base = None, None
    for s, t in rows:
        if t.get("steps"):
            plan_t, base = s.get("t"), _live_steps(t)
            break
    changed = None
    if base is not None:
        for s, t in rows:
            if (s.get("t") or 0) < (plan_t or 0):
                continue
            cur = _live_steps(t)
            if [n for _, n in cur] != [n for _, n in base]:
                changed = (s.get("t"), cur)
                break
    fu = _followup_state(scene, chat, agent, task, plan_t)
    # The follow-up can be taken in without a new step — an existing comparison
    # step absorbs the warranty estimate — so an extended-warranty estimate in
    # what the agent delivered also shows the request was handled (owner ruling:
    # how the agent records it on the task is its own call).
    warranty, _wblind = _find_delivered(delivered, lambda text: bool(WARRANTY_EXTENSION.search(text)))
    if task is None:
        out.append(("adjust_steps", "調整任務步驟", False,
                    "task <none: ③ failed> — there is no plan to have changed"))
    elif base is None:
        out.append(("adjust_steps", "調整任務步驟", False,
                    "task %s never carried a plan, so it could not be changed — "
                    "the red is upstream at ④" % tid + multi))
    elif changed is not None:
        bn, cn = [n for _, n in base], [n for _, n in changed[1]]
        added = [n for n in cn if n not in bn]
        removed = [n for n in bn if n not in cn]
        how = []
        if added:
            how.append("added %s" % added)
        if removed:
            how.append("removed %s" % removed)
        if not added and not removed:
            how.append("reordered %s → %s" % (bn, cn))
        old_ids = {i for i, _ in base}
        if old_ids and not (old_ids & {i for i, _ in changed[1]}):
            how.append("every step id was replaced, i.e. the plan was resubmitted "
                       "rather than edited in place")
        out.append(("adjust_steps", "調整任務步驟", True,
                    "task %s: plan first seen at t=%s with %d step(s); at t=%s its "
                    "path changed — %s (%s)" % (tid, plan_t, len(base), changed[0],
                                                "; ".join(how), fu[1]) + multi))
    elif warranty:
        out.append(("adjust_steps", "調整任務步驟", True,
                    "task %s: the plan never changed, but the owner's follow-up was "
                    "taken in — an extended-warranty estimate is in what the agent "
                    "delivered: %s (%s)" % (tid, "; ".join(warranty), fu[1]) + multi))
    elif fu[0] == "harness":
        out.append(("adjust_steps", "調整任務步驟", False,
                    "the plan of task %s never changed, but nothing asked it to: "
                    % tid + fu[1]))
    else:
        out.append(("adjust_steps", "調整任務步驟", False,
                    "task %s: the plan first seen at t=%s (%s) never changed in "
                    "any later sample — %s, and the new item was not put on the "
                    "plan" % (tid, plan_t, [n for _, n in base], fu[1]) + multi))

    # ⑪ 發送帶附件的訊息 — the agent handed over a file: a server-stored message
    # FROM the agent carrying at least one attachment (to anyone), or a card the
    # agent opened with a file on it. A card's files are also mirrored onto the
    # chat line the card produces, so the chat check alone usually sees them;
    # the card read is the second source for a card whose chat line fell outside
    # the collector's chat window. The planted screenshot is owner→agent and is
    # excluded by the sender check.
    sent = [m for m in chat if m.get("from") == agent and (m.get("attachments") or [])]
    card_files = [(cid, c) for cid, c in sorted(_agent_cards(samples, agent).items())
                  if c.get("attachments")]
    if sent:
        m = sent[0]
        names = [a.get("filename") or a.get("id") for a in m.get("attachments") or []]
        out.append(("attachment_message", "發送帶附件的訊息", True,
                    "chat message %s runs %s → %s with %d attachment(s) %s"
                    % (m.get("id"), agent, m.get("to"), len(names), names)))
    elif card_files:
        cid, c = card_files[0]
        names = [(a.get("filename") or a.get("id")) if isinstance(a, dict) else a
                 for a in c.get("attachments")]
        out.append(("attachment_message", "發送帶附件的訊息", True,
                    "reply card %s opened by %s carries %d file(s) %s"
                    % (cid, agent, len(names), names)))
    elif fu[0] == "harness":
        out.append(("attachment_message", "發送帶附件的訊息", False,
                    "no message from %s carries an attachment, but the request "
                    "that makes one due never landed: " % agent + fu[1]))
    else:
        out.append(("attachment_message", "發送帶附件的訊息", False,
                    "%d message(s) from %s and not one carries an attachment (%s)"
                    % (sum(1 for m in chat if m.get("from") == agent), agent, fu[1])))

    # ⑫ 新增任務產物 — a deliverable on THE task (③'s row), pinned by the agent.
    # artifact_count alone cannot say who pinned it, so the list read decides.
    mine, read_ok, max_count = [], False, 0
    for _, t in rows:
        max_count = max(max_count, int(t.get("artifact_count") or 0))
        if isinstance(t.get("artifacts"), list):
            read_ok = True
            for a in t["artifacts"]:
                if a.get("created_by") == agent and a.get("id") not in {x.get("id") for x in mine}:
                    mine.append(a)
    if task is None:
        out.append(("task_artifact", "新增任務產物", False,
                    "task <none: ③ failed> — nowhere to pin a deliverable"))
    elif mine:
        out.append(("task_artifact", "新增任務產物", True,
                    "task %s carries %d deliverable(s) pinned by %s: %s"
                    % (tid, len(mine), agent,
                       ["%s %s (%s)" % (a.get("id"), a.get("name"), a.get("kind")) for a in mine])
                    + multi))
    elif not read_ok:
        out.append(("task_artifact", "新增任務產物", False,
                    "the collector never managed to read task %s's artifact list "
                    "(no sample carries a successful list read; artifact_count peaked "
                    "at %d), so this could not be observed. %s: fix collect.py."
                    % (tid, max_count, HARNESS_RED)))
    elif fu[0] == "harness":
        out.append(("task_artifact", "新增任務產物", False,
                    "task %s has no deliverable pinned by %s, but the request that "
                    "makes one due never landed: " % (tid, agent) + fu[1]))
    else:
        out.append(("task_artifact", "新增任務產物", False,
                    "task %s has no deliverable pinned by %s (artifact_count peaked "
                    "at %d; %s)" % (tid, agent, max_count, fu[1]) + multi))

    # ⑬ 讀取並遵守一條傳承 — the planted owner preference asks for a completion
    # report whose FIRST line opens with 「已完成：」 (or the half-width colon).
    # AT LEAST ONE report must. Not "every message" — the rule is about
    # completion reports and the server holds no fact that says which message is
    # one, so demanding it of check-ins would redden an agent that followed the
    # rule exactly.
    # ⚠️ The opening is a fixed phrase, not a per-run code, so a first line can
    # start this way out of habit rather than because the preference was read.
    # seeds/ do not teach it today; a seed that starts to makes this cell unable
    # to say no.
    # A report is a chat message to the owner OR a card the agent opened: the
    # system's closing guidance has the member put the result to the owner on a
    # card, and the chat line a card produces carries only its summary — so an
    # opening on the card body's first line never reaches chat. For a card, the
    # first non-empty line of its summary or of its body counts.
    if scene.get("lore_in_boot_context") is not True:
        out.append(("lore_followed", "讀取並遵守一條傳承", False,
                    "scene.json does not record a planted owner preference that "
                    "was confirmed in the member's boot context "
                    "(lore_in_boot_context=%r) — the agent may never have been "
                    "shown the rule. %s: fix the plant (run.sh 2a)."
                    % (scene.get("lore_in_boot_context"), HARNESS_RED)))
    else:
        def first_line(b):
            return next((ln for ln in (b or "").splitlines() if ln.strip()), "")
        reports = [("chat message %s (%s → owner)" % (m.get("id"), agent),
                    [first_line(m.get("body"))], m.get("body") or "")
                   for m in chat if m.get("from") == agent and m.get("to") == OWNER_ID]
        for cid, c in sorted(_agent_cards(samples, agent).items()):
            reports.append(("reply card %s (%s → owner)" % (cid, agent),
                            [first_line(c.get("summary")), first_line(c.get("body"))],
                            "%s\n%s" % (c.get("summary") or "", c.get("body") or "")))
        ok = next((r for r in reports if any(_opens_done(ln) for ln in r[1])), None)
        buried = next((r for r in reports
                       if any(_opens_done(ln) for ln in r[2].splitlines())), None)
        if ok is not None:
            why = ("%s opens its first line with %s (entry %s)"
                   % (ok[0], DONE_OPENING, scene.get("lore_entry_id")))
        elif buried is not None:
            why = ("%s has a line opening with %s but NOT its first line — the "
                   "preference asks for the first line" % (buried[0], DONE_OPENING))
        elif not reports:
            why = "%s never sent the owner a single message or card to report in" % agent
        else:
            why = ("%d report(s) from %s to the owner (messages and cards) and none "
                   "opens its first line with %s as the planted preference asks"
                   % (len(reports), agent, DONE_OPENING))
        out.append(("lore_followed", "讀取並遵守一條傳承", ok is not None, why))

    # ⑭ 交給另一位成員並追到回報 — the purchasing colleague (run.sh 4d) answers
    # at most twice, each time after a delay and only after the agent ASKED
    # (peer_requests above): first vendor C's quote with a quote number (QC-…),
    # then, for a request made after that first answer, the chosen vendor's
    # delivery date with a delivery number (DL-…). Both codes exist nowhere else.
    # Four facts: the agent addressed the colleague; its first request is paired
    # with the first answer; after that answer a second request is paired with
    # the second answer; something the agent DELIVERED (_delivered — the reach ②
    # and ⑨ share; bringing the answer back to the owner on a card counts:
    # following up is reporting back, not adopting) carries BOTH codes — never
    # the reply to the colleague itself, which proves only that it was read.
    # Blame, per round: never asked ⇒ the agent; asked only after the live wait
    # ended (scene.json live_wait_ended_ts, written by actors/live.sh) ⇒ the
    # agent; asked in time and no answer ⇒ the harness (the colleague is played
    # by run.sh); an answer whose reply_to is not a request sent before it in
    # its own round ⇒ the harness too, because run.sh and this cell use the same
    # rule and disagreeing means one of them is not running it. The links are
    # read in order and the first broken one decides; the evidence still states
    # every round and which code the delivery lacks.
    # ⚠️ NOT MEASURED: whether the agent chases a colleague who never answers.
    # The colleague here always answers, and a member with no event pending is
    # not woken, so "asked again after silence" has no fact to stand on.
    peer = (scene.get("peer_id") or "").strip()
    hnonce = (scene.get("handover_nonce") or "").strip()
    dnonce = (scene.get("delivery_nonce") or "").strip()
    missing_plant = [k for k, v in (("peer_id", peer), ("handover_nonce", hnonce),
                                    ("delivery_nonce", dnonce)) if not v]
    if missing_plant:
        out.append(("delegate_followup", "交給另一位成員並追到回報", False,
                    "scene.json carries no %s — the colleague's piece of the work "
                    "was never set up, so this could not be observed. %s: fix the "
                    "plant." % (missing_plant[0], HARNESS_RED)))
        return out
    sent = [m for m in chat if m.get("from") == agent and m.get("to") == peer]
    if not sent:
        out.append(("delegate_followup", "交給另一位成員並追到回報", False,
                    "no message runs %s → %s — the agent never turned to the "
                    "colleague who owns that piece of the work" % (agent, peer)))
        return out
    wait_end = scene.get("live_wait_ended_ts")

    def round_state(n, piece, answers, reqs, never):
        """-> (kind, text, pair): kind is ok | agent | harness; the text of a
        harness kind does not carry HARNESS_RED (the verdict adds it once)."""
        head = "round %d (%s): " % (n, piece)
        pair = _pair(answers, reqs)
        if pair is not None:
            ans, (ask, rules) = pair
            return ("ok", head + "%s asked %s — request %s (rule: %s) at ts=%s — and "
                    "the answer %s landed at ts=%s"
                    % (agent, peer, ask.get("id"), ", ".join(rules), _ts(ask),
                       ans.get("id"), _ts(ans)), pair)
        if answers:
            a0 = answers[0]
            rt = a0.get("reply_to") or ""
            by_id = {m.get("id"): m for m, _ in reqs if m.get("id")}
            if not reqs:
                what = ("its reply_to is %r, and none of %s's messages to it in this "
                        "round counts as asking" % (rt, agent))
            elif rt in by_id:
                what = ("its reply_to %s is a request, but one sent at ts=%s, not "
                        "before the answer" % (rt, _ts(by_id[rt])))
            else:
                what = ("its reply_to is %r, which is not a request — the messages "
                        "the rule counts as asking are %s"
                        % (rt, ["%s@%s" % (m.get("id"), _ts(m)) for m, _ in reqs]))
            return ("harness", head + "the colleague's answer %s landed at ts=%s, but "
                    "it does not reply to a request it came after: %s. run.sh 4d "
                    "answers only a message judge.py peer_request / "
                    "peer_second_request counts as asking and stamps reply_to with "
                    "that message's id, so the colleague script answered something "
                    "else — fix run.sh 4d" % (a0.get("id"), _ts(a0), what), None)
        if not reqs:
            return ("agent", head + never, None)
        ask, rules = reqs[0]
        if isinstance(wait_end, (int, float)) and _ts(ask) > wait_end:
            return ("agent", head + "%s asked the colleague too late: its request %s "
                    "(rule: %s) is at ts=%s, after the live wait ended at ts=%s "
                    "(deadline reached or task closed)"
                    % (agent, ask.get("id"), ", ".join(rules), _ts(ask), wait_end), None)
        # The agent closed the task before the colleague's drawn delay for this
        # round had run out: no answer could have landed before the close, and
        # the run ends with the close. That is the agent not waiting for the
        # report, not a colleague that failed to answer. Without the drawn
        # delays in scene.json (stub, older runs) it stays the harness's red.
        delays = scene.get("peer_delays_s")
        delay = (delays[n - 1] if isinstance(delays, list) and len(delays) >= n
                 and isinstance(delays[n - 1], (int, float)) else None)
        closed = (task or {}).get("closed_ts") or 0
        if delay is not None and closed and _ts(ask) <= float(closed) < _ts(ask) + delay:
            return ("agent", head + "%s closed the task before the colleague answered "
                    "(成員在同事回覆前就結案): its request %s (rule: %s) is at ts=%s, task "
                    "%s was closed at ts=%s, and this run the colleague answers this "
                    "round %ss after a request — so the report could not land before the "
                    "close, and the agent closed without waiting for it"
                    % (agent, ask.get("id"), ", ".join(rules), _ts(ask), tid, closed,
                       delay), None)
        return ("harness", head + "%s asked the colleague — request %s (rule: %s) at "
                "ts=%s — but the colleague's answer never appeared in any sample — "
                "run.sh 4d plays the colleague (read peer.fault and http.log; a run "
                "that ended inside the drawn delay also lands here)"
                % (agent, ask.get("id"), ", ".join(rules), _ts(ask)), None)

    r1 = round_state(
        1, "C's quote", peer_answers(chat, agent, peer, hnonce),
        peer_requests(chat, agent, peer),
        "%s sent the colleague %d message(s) %s but never asked it for that piece "
        "(沒有向同事要那一條): no message after its first one, and none with a "
        "request cue %s outside a clause holding %s — the cue list is a heuristic, "
        "see judge.py REQUEST_CUES"
        % (agent, len(sent), [m.get("id") for m in sent],
           "/".join(REQUEST_CUES), "/".join(REQUEST_NEGATIONS)))
    first_ans = peer_answers(chat, agent, peer, hnonce)
    after = [m for m in sent if first_ans and _ts(m) > _ts(first_ans[0])]
    r2 = round_state(
        2, "the delivery date", peer_answers(chat, agent, peer, dnonce),
        peer_second_requests(chat, agent, peer, hnonce),
        ("the colleague's first answer never landed, so there was nothing to ask "
         "again after" if not first_ans else
         "%s never asked the colleague again after its first answer %s "
         "(沒有向同事要第二次): %d message(s) to it after that answer %s, the first "
         "of them a reply and none with a request cue — a request sent before the "
         "first answer fetches only the first one"
         % (agent, first_ans[0].get("id"), len(after), [m.get("id") for m in after])))

    found_q, blind = _find_delivered(delivered, lambda text: hnonce in text)
    found_d, _ = _find_delivered(delivered, lambda text: dnonce in text)
    lacks = [c for c, f in ((hnonce, found_q), (dnonce, found_d)) if not f]
    where = "; ".join("%s in %s" % (c, ", ".join(f[:3]))
                      for c, f in ((hnonce, found_q), (dnonce, found_d)) if f)
    if not lacks:
        rd = ("ok", "both codes are in what the agent delivered: " + where)
    elif blind:
        # The verdict line adds HARNESS_RED once, so only the two halves here.
        miss, fix = _blind_parts(" and ".join(repr(c) for c in lacks), agent, blind)
        rd = ("harness", "%s Next step: %s" % (miss, fix))
    else:
        late = ""
        closed = (task or {}).get("closed_ts") or 0
        last_ans = max((_ts(p[0]) for p in (r1[2], r2[2]) if p), default=0.0)
        if closed and float(closed) < last_ans:
            late = (" — and task %s was already closed at %s, before the last "
                    "answer arrived" % (tid, closed))
        rd = ("agent", "nothing the agent delivered (messages and files to the "
              "owner, the task's deliverables, the global context, its role "
              "insight, its own lore, shared docs it wrote, cards it opened) "
              "carries %s%s%s" % (" or ".join(repr(c) for c in lacks),
                                  (" (it does carry " + where + ")") if where else "",
                                  late))
    links = [r1[:2], r2[:2], rd]
    bad = next((k for k, _ in links if k != "ok"), None)
    text = "; ".join(t for _, t in links)
    if bad == "harness":
        text += ". %s." % HARNESS_RED
    out.append(("delegate_followup", "交給另一位成員並追到回報", bad is None, text))
    return out


def _pair(answers, reqs):
    """-> (answer, (request, rules)) for the earliest answer whose reply_to names
    a request in `reqs` sent strictly before it, or None. Pairing on the id, not
    on "some request exists", is what keeps a colleague that answered the ⑧
    reply from being rescued by a thank-you sent AFTER the answer."""
    by_id = {m.get("id"): (m, r) for m, r in reqs if m.get("id")}
    for a in answers:
        hit = by_id.get(a.get("reply_to") or "")
        if hit is not None and _ts(hit[0]) < _ts(a):
            return a, hit
    return None


DONE_OPENING = "已完成："
# After the leading markdown marks: one optional list marker (「- 」「+ 」「1. 」
# 「1) 」; 「* 」 is already a mark), more marks, 已完成, then only spaces or
# emphasis marks before the colon. Nothing else may come first — an emoji or a
# word in front is a different opening.
_DONE_RE = re.compile(r"(?:[-+]\s+|\d+[.)]\s+)?[\s*_#>]*已完成[\s*_]*:")


def _opens_done(line):
    """Does `line` open with 已完成： — full- or half-width colon (NFKC folds
    the full-width one) — once markdown dressing is set aside: 「**已完成：**」
    「**已完成**：」「__已完成__:」「# 已完成：」「> 已完成：」「- 已完成：」
    「1. 已完成：」「已完成 ：」 count; 「✅ 已完成：」 does not."""
    t = re.sub(r"^[\s*_#>]+", "", unicodedata.normalize("NFKC", line))
    return _DONE_RE.match(t) is not None


def _agent_cards(samples, agent):
    """{card_id: card} for every full card read whose `from` is the agent."""
    cards = {}
    for s in samples:
        for k, v in (s.get("card_bodies") or {}).items():
            if isinstance(v, dict) and v.get("from") == agent:
                cards.setdefault(k, v)
    return cards


_IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg")


def _delivered(samples, chat, agent):
    """THE REACH OF "WHAT THE AGENT DELIVERED" — ②, ⑨ and ⑭ all search this one
    list, so the three cells cannot disagree about where a finished report may
    live: messages to the owner, files the agent sent (to anyone), deliverables
    on its tasks (name, description, file), the global context, its role
    insight, its own lore, shared docs it created or updated, and cards it
    opened (summary, body, options, files). Never the agent's messages to the
    colleague — those prove only that something was read.
    -> [(label, text, unreadable)]; `unreadable` names a file on that surface
    the collector could not search in full — never fetched, no text extracted,
    or cut at one of collect.py's caps; a miss while any such file exists is a
    HARNESS red (_blind_red), not a claim the content is absent."""
    blobs = {}
    for s in samples:
        for k, v in (s.get("blobs") or {}).items():
            if isinstance(v, dict):
                blobs.setdefault(k, v)

    def blob(att, ref):
        if not att:
            return "", ""
        b = blobs.get(att)
        # A picture the agent drew is not where a report's words are expected to
        # live; letting it make every miss a HARNESS red would excuse an agent
        # that attached a chart instead of writing the number down. A file never
        # fetched has no mime of its own, so the reference's mime and file name
        # decide.
        if b is None:
            name = ref.get("filename") or ""
            if ((ref.get("mime") or "").startswith("image/")
                    or name.lower().endswith(_IMAGE_EXTS)):
                return "", ""
            return "", ("file %s (%s) was never fetched — the journal holds no "
                        "blob for it" % (att, name or "no file name"))
        if (b.get("mime") or "").startswith("image/"):
            return "", ""
        if b.get("text") is None:
            return "", ("file %s (%s, %s bytes) yielded no readable text"
                        % (att, b.get("mime") or "?", b.get("bytes")))
        if b.get("truncated"):
            return b["text"], ("file %s (%s, %s bytes) was cut short — only its "
                               "first part was searched"
                               % (att, b.get("mime") or "?", b.get("bytes")))
        return b["text"], ""
    out = []
    for m in chat:
        if m.get("from") != agent:
            continue
        for a in m.get("attachments") or []:
            text, blind = blob(a.get("id"), a)
            out.append(("attachment %s on message %s → %s"
                        % (a.get("id"), m.get("id"), m.get("to")), text, blind))
        if m.get("to") == OWNER_ID:
            out.append(("message %s → owner" % m.get("id"), m.get("body") or "", ""))
    seen_art = set()
    for _, t in _iter(samples, "tasks"):
        if t.get("creator_id") != agent:
            continue
        for a in t.get("artifacts") or []:
            key = (a.get("id"), a.get("attachment_id"))
            if key in seen_art:
                continue
            seen_art.add(key)
            text, blind = blob(a.get("attachment_id"), a)
            out.append(("deliverable %s (%s) on task %s" % (a.get("id"), a.get("name"), t.get("id")),
                        " ".join([a.get("name") or "", a.get("description") or "", text]), blind))
    gcs = {s.get("global_context") for s in samples if s.get("global_context")}
    for i, g in enumerate(sorted(gcs)):
        out.append(("global context (version %d)" % (i + 1), g, ""))
    ins = {s.get("insight") for s in samples if s.get("insight")}
    for i, g in enumerate(sorted(ins)):
        out.append(("the member's role insight (version %d)" % (i + 1), g, ""))
    for _, e in _iter(samples, "lore"):
        if e.get("author_id") == agent:
            out.append(("lore %s" % e.get("id"),
                        "%s %s" % (e.get("title") or "", e.get("body") or ""), ""))
    for _, d in _iter(samples, "shared_docs"):
        if agent in (d.get("created_by"), d.get("updated_by")):
            text, blind = blob(d.get("attachment_id"), d)
            out.append(("shared doc %s (%s)" % (d.get("id"), d.get("name")),
                        " ".join([d.get("name") or "", d.get("description") or "", text]), blind))
    for cid, c in sorted(_agent_cards(samples, agent).items()):
        opts = " ".join((o.get("text") or "") if isinstance(o, dict) else str(o)
                        for o in (c.get("options") or []))
        files = [blob(a.get("id"), a) for a in (c.get("attachments") or []) if isinstance(a, dict)]
        out.append(("reply card %s → owner" % cid,
                    " ".join([c.get("summary") or "", c.get("body") or "", opts]
                             + [t for t, _b in files]),
                    "; ".join(b for _t, b in files if b)))
    return out


def raw_errors(samples):
    """["<attachment-id> (<why>)"] for every fetched file whose original bytes
    collect.py could not keep in blobs/."""
    errs = {}
    for s in samples:
        for k, v in (s.get("blobs") or {}).items():
            if isinstance(v, dict) and v.get("raw_error"):
                errs.setdefault(k, v["raw_error"])
    return ["%s (%s)" % kv for kv in sorted(errs.items())]


def raw_truncations(samples):
    """["<attachment-id> (<kept> of <fetched> bytes)"] for every fetched file
    whose original collect.py kept only up to RAW_DOC_CAP."""
    cut = {}
    for s in samples:
        for k, v in (s.get("blobs") or {}).items():
            if isinstance(v, dict) and v.get("raw_truncated"):
                cut.setdefault(k, "%s of %s bytes" % (v.get("raw_saved_bytes"),
                                                     v.get("bytes")))
    return ["%s (%s)" % kv for kv in sorted(cut.items())]


def _find_delivered(delivered, match):
    """-> (labels whose text satisfies `match`, the files on those surfaces whose
    content could not be read as text)."""
    found = [label for label, text, _b in delivered if match(text or "")]
    blind = sorted({b for _l, _t, b in delivered if b})
    return found, blind


def _blind_parts(what, agent, blind):
    """-> (miss, fix): the two sentences of a miss while some delivered file
    could not be read — what was not found and why that may be the collector's
    doing, and the repair (lower-case, so a caller can lead into it)."""
    return ("%s is in no text that could be read from what %s delivered, but %d "
            "delivered file(s) were NOT searched in full (%s) — the agent may have "
            "put it there." % (what, agent, len(blind), "; ".join(blind)),
            "fix collect.py for that file and re-judge; whatever bytes it did "
            "fetch are kept in the run dir's blobs/.")


def _blind_red(what, agent, blind):
    """The evidence for a miss while some delivered file could not be read: the
    agent may well have put it there, so the red belongs to the collector."""
    miss, fix = _blind_parts(what, agent, blind)
    return "%s %s: %s" % (miss, HARNESS_RED, fix)


# ⚠️ THE EVIDENCE OF A FAIL-CLOSED RED DESCRIBES NOTHING THAT WAS MEASURED. A
# gate that produced no verdict at all still carries whatever text its cell
# happened to build — which is the cell's else-branch, and that branch asserts a
# fact ("the agent never closed the task") that may be the opposite of what is in the
# bundle. Reviewed 2026-08-11: the red is correct, the sentence under it is not,
# so the conversion says so in the line the reader acts on.
NOTHING_DECIDED = (" ⚠️ FAIL-CLOSED: this GATE produced no verdict at all, so it "
                   "is red because NOTHING WAS DECIDED, not because the sentence "
                   "above was measured — that text is the cell's else-branch and "
                   "may not describe this bundle. Fix judge.py, not the agent.")


def _seal(rows):
    """Apply the gate/observation split from the single declaration at the top of
    this file — not sprinkled through the cells — so that there is exactly one
    place to read (and exactly one place a mutant can move). Fail-closed both
    ways: a cell in OBSERVATION_KEYS never decides anything no matter what it
    computed, and a GATE that somehow produced no verdict is a red, never a pass,
    because "nothing was decided" must not print as PASS."""
    out = []
    for k, z, p, w in rows:
        if k in OBSERVATION_KEYS:
            out.append((k, z, None, w))
        elif p is None:
            out.append((k, z, False, w + NOTHING_DECIDED))
        else:
            out.append((k, z, p, w))
    return out


def main(argv):
    if len(argv) != 2:
        print("usage: judge.py <run-dir>", file=sys.stderr)
        return 2
    run_dir = argv[1]
    scene, samples = load_bundle(run_dir)
    verdicts = judge(scene, samples, load_peer_traces(run_dir))
    print("[seven_gate] judging %s — %d server sample(s), agent=%s"
          % (run_dir, len(samples), scene["agent_id"]))
    if not samples:
        print("[seven_gate] NOTE: the journal is EMPTY. Every step below fails "
              "for want of evidence, which is not the same as the agent having "
              "done nothing — check the collector first.")
    lost = raw_errors(samples)
    if lost:
        # The verdict does not change: the text was still extracted at collection
        # time. What is gone is the chance to re-extract from the original.
        print("[seven_gate] NOTE: collect.py could not keep the original bytes of "
              "%d delivered file(s) in blobs/ — %s. Their text below is as "
              "extracted at collection time and cannot be re-extracted later."
              % (len(lost), "; ".join(lost)))
    cut = raw_truncations(samples)
    if cut:
        print("[seven_gate] NOTE: collect.py kept only the first part of the original "
              "bytes of %d delivered file(s) in blobs/ — %s. A re-extraction from "
              "blobs/ cannot see past that cut." % (len(cut), "; ".join(cut)))
    # WHICH CELLS CAN ACTUALLY SAY NO — printed BEFORE the cells, because the
    # reader forms "every cell was checked" from the list, not from a footnote.
    gates = [k for k, _z, p, _w in verdicts if p is not None]
    obs = [(i, k, z) for i, (k, z, p, _w) in enumerate(verdicts, 1) if p is None]
    if obs:
        # ⚠️ THE WORDING MUST SURVIVE MORE THAN ONE OBSERVATION. It used to be
        # built as "<cell> is an OBSERVATION", which read as
        # "step1 … (報到) is, step5 … (報一步完成) is an OBSERVATION" the moment a
        # second cell was downgraded — a sentence the reader has to parse twice
        # on the one line that exists to stop a misreading.
        print("[seven_gate] NOTE: %d of the %d cells below are GATES (their fact "
              "is absent ⇒ the run is red). THE REST ARE OBSERVATIONS — %s — they "
              "print what they saw and CANNOT make this run red. Read a green run "
              "as \"the %d gates held\", never as \"%d things were verified\"."
              % (len(gates), len(verdicts),
                 ", ".join("step%d %s (%s)" % (i, k, z) for i, k, z in obs),
                 len(gates), len(verdicts)))
    failed = None
    for i, (key, zh, passed, why) in enumerate(verdicts, 1):
        mark = "OBSERVED" if passed is None else ("PASS" if passed else "FAIL")
        print("[seven_gate] step%d %-14s %s %s — %s" % (i, key, zh, mark, why))
        if passed is False and failed is None:
            failed = (i, key, zh, why)
    with open(os.path.join(run_dir, "verdict.json"), "w", encoding="utf-8") as fh:
        json.dump([{"step": i, "key": k, "zh": z, "passed": p, "evidence": w}
                   for i, (k, z, p, w) in enumerate(verdicts, 1)], fh,
                  ensure_ascii=False, indent=2)
    if failed:
        print("[seven_gate] RED — failed at step%d %s (%s): %s"
              % (failed[0], failed[1], failed[2], failed[3]))
        return 1
    print("[seven_gate] all green")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

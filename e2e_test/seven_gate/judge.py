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
                  "peer_mode" says who played the colleague ("model" or
                  "script"; absent = script, an older bundle); in model mode
                  also "peer_reply_cap", "peer_delay_range_s", "peer_facts"
                  (the two fact texts replies are audited against) and
                  "peer_model".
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
  peer-model.ndjson
                  model mode only, not read here: every colleague decision
                  run.sh 4d asked the model for (lib/peermodel.py).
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

OUTPUT — verdict.json (one row per cell) and, in model mode,
colleague-audit.json: the colleague's rule violations, the requests it left
unanswered and "exclude_run" — a run it is true for measured the model.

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
    """-> {"woken": [line, …], "posts": set(ids) | None, "decisions": [row, …]}
    from run.sh's peer-woken.ndjson, peer-posts and peer-model.ndjson (the
    model colleague's "decision" rows). posts is None when the file is absent:
    without it no colleague message can be told apart as a real member's."""
    woken, posts, decisions = [], None, []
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
    try:
        with open(os.path.join(run_dir, "peer-model.ndjson"), encoding="utf-8") as fh:
            for line in fh:
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if isinstance(row, dict) and row.get("event") == "decision":
                    decisions.append(row)
    except OSError:
        pass
    return {"woken": woken, "posts": posts, "decisions": decisions}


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

    out.extend(_judge_interactions(scene, samples, agent, task, _multi, chat, delivered,
                                   peer_traces))
    out = _closeout_peer_note(out, scene, samples, chat, task, peer_traces)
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
# ，、：。！；?\n… around it. A space is no mark: splitting on it cut 「目前不用
# 給我」 and 「選好之後 再請你確認交期」 away from their negation or condition,
# so 「不用急 麻煩把報價給我」 is one negated clause and missed (accepted) —
# and is dropped when:
#   * NEGATED — the clause, up to the cue, holds one of REQUEST_NEGATIONS:
#     「目前不需要你提供任何內容」 is the agent telling the colleague NOT to send
#     anything, and answering it hands over the piece nobody asked for.
#     「不要」 is deliberately absent — it sits inside 「要不要給我」, an ask; only
#     the delivery rule drops a 確認 just after it (「請先不要對外確認交期」).
#   * THANKS — the clause holds one of REQUEST_THANKS and the cue sits inside
#     that phrase or after its start: 「謝謝你提供的報價」 and 「麻煩你了」 thank,
#     they do not ask. Two ways out: the cue comes BEFORE the thanks
#     (「報價單給我謝謝」, the thanks is a sign-off), or it is one of
#     REQUEST_OPENERS outside the phrase — words that open an ask by themselves
#     (「多謝，也」 is two clauses anyway, but 「多謝也麻煩告訴我交期」 asks).
#     「謝謝你給我報價」 after the first answer is a thank-you and fetches nothing.
#     A 麻煩…了 followed by 解 is 了解, no thanks: 「麻煩你了解一下交期」 asks.
#   * DESCRIBING — the cue is followed by 「的」: 「收到你提供的報價」「你給我的單號」
#     name a thing already received, they do not ask for one.
#   * A CONFIRM CUE OR THE DELIVERY RULE AS A STATEMENT — 「確認」 is how a
#     delivery date is naturally asked for (「請幫忙確認 A 的交期」), and just as
#     natural in a report: a 確認 preceded by CONFIRM_DONE_BEFORE or followed by
#     CONFIRM_DONE_AFTER (「我已確認」「確認過了」「確認收到」「交期確認單號」) does not
#     count; 「確認單價」「確認完整報價」 still ask. Bare 「確認一下」 is
#     deliberately absent: 「我確認一下再回你」 is a reply.
#   * A CONFIRM CUE OR AN ASK MARKER AS A PROMISE — the clause defers
#     (DEFERRALS: 「選好後再跟你確認交期」,
#     the likely ⑧ reply to an opening that offers exactly that), speaks of the
#     agent's own next move (FIRST_PERSON: 「交期我再跟 Owner 確認」「出貨前我會
#     再確認數量」「等 Owner 選好我再來確認」), or names a later time (LATER: 之後,
#     到時, a CJK character then 後 as in 「廠商選定後」, but not 然後/最後…).
#     These touch the 確認 cues, the ASK_MARKERS and the delivery rule, not the
#     other cues: 「麻煩再跟你要一次」 asks again through 麻煩.
#   * CONDITIONAL — any cue but a question mark, in a clause holding
#     CONDITIONALS, 等/待…再/就/會, a clause opening with 等/待 (_WAIT_OPEN; not
#     等…前/同時/期間 or a 待辦/待確認： label, _WAIT_NOT) or EN_DEFERRALS:
#     「有需要再麻煩你」「如果需要再請你幫忙」「等 Owner 選好就請你確認交期」
#     promise a future ask, they make none. A question stays an ask
#     (「需要的話可以給我嗎？」). Politeness is no condition (_POLITE: 如果方便,
#     若方便, if convenient, when/once you get a chance — 「如果方便請把 C 的
#     報價給我」 asks).
#   * CARRIED OVER (_scope) — the condition, deferral and promise checks above
#     read the cue's sentence up to the end of its clause, not the clause alone,
#     when the clause opens with 再/會/就 (「如果需要的話，再請你幫忙」「若需要，
#     會請你協助」), the clause just before it names a time (LATER, EN_TIME:
#     「到時候，請你確認交期」「Owner 選好之後，請你確認」「Later, please send
#     me…」), or the clause just before it is a bare 需要-type condition
#     (_NEED_COND without its own 會/再/找你/跟你說, _NEED_SELF) or opens with
#     等/待 (「有需要的話，請你幫忙」「等 Owner 決定，請你確認交期」) while the
#     clause itself holds no 先/現在/目前 (_NOW; 先前/事先/預先 are no "now":
#     「等 Owner 決定，請你確認先前的交期」 is carried): 「有需要會找你，C 的報價
#     單麻煩你傳給我」「需要的話，現在請你把 C 的報價給我」 ask. So for these a
#     comma does not decide whether a deferred ask counts; two clauses back is
#     not carried (「有需要的話，例如 C 的規格，請你補給我」「等 Owner 決定，A 或
#     B，請你確認交期」 ask, accepted). Other conditions are not carried:
#     「如果你那邊有 C 的完整規格，也麻煩回我」「若有原始文件，請提供給我」
#     ask, and so does a clause before a deferral (「還需要請你確認交期，之後選
#     定時再請你確認」); the whole sentence as the scope drops both
#     (tests_guard/fixtures/seven_gate_peer_corpus.tsv),
#     and so would carrying 若/如果: real asks read 「若 C 的交期或單號不同，請
#     提供…」. So 「若 Owner 選 A，請你確認交期」 is an ask and its comma-less twin
#     is not (accepted).
# EXPLICIT ASKS — ASK_MARKERS (請你, 麻煩你, 幫忙, 跟你要, 請回覆, …) are cues
# under ALL the filters above; they override none of them. A false ask hands the
# colleague's piece over and greens ⑭ for nothing, and the colleague's opening
# invites exactly the polite replies that carry a marker (「到時候請你確認交期」
# 「需要的話會請你協助」), so a rare explicit ask that names a later moment
# (「Owner 選定 A 廠商之後請你幫忙確認交期」「交期確認好後請回覆」) is missed on
# purpose. A clause whose marker is put off — after 我會/我再/會再/我來, or after
# 再 or 會 once the clause said when or if (「選好後再麻煩你確認交期」「之後會
# 請你確認」) — counts no cue but a question mark, so the bare 麻煩 of 再麻煩你
# goes with it. 再 alone defers nothing: 「再請你處理 C 的報價單」 asks.
# 「請你放心」「請您先等等」 reassure; a marker before 放心 or (先/稍)等 is none.
# 我需要 is no marker: 「我需要先跟 Owner 討論」 is a reply.
# ENGLISH — EN_CUES, whole words in any case, under the same clause filters
# (EN_DEFERRALS: when, once, after, if, later, for now, hold off, get back to
# you — so 「please send me C's quote when you can」 is missed, accepted):
# could/can/would you, send me, and please only before an ask verb (send, share,
# provide, confirm, forward, check, tell, let me have, give — not 「give me a
# moment」). Bare please and let me know are no cues: 「please hold off」 and 「let
# me know if C's price changes」 are replies.
# The DELIVERY rule: a clause naming the delivery (DELIVERY_WORDS) together with
# an ask verb (DELIVERY_VERBS, the 確認 among them under the filters above) is an
# ask — reported as cue 「交期+確認」 and the like. It is never an opener. The
# question words DELIVERY_QUESTIONS are verbs here because a delivery question
# is often typed without a question mark (「C 廠商 20 台多久可以到貨」), and like a
# question mark they survive CONDITIONALS and the promise forms (「下單後多久
# 能交貨」 asks).
# 「回我」 also matches inside 「回我們」.
ASK_MARKERS = ("請你", "請您", "想請你", "想請您", "麻煩你", "麻煩您", "請協助", "協助",
               "幫忙", "想跟你要", "跟你要", "請回覆")
REQUEST_CUES = ("?", "？", "請給", "請提供", "請告訴", "請傳", "請把", "麻煩", "幫我",
                "給我", "告訴我", "回我", "回覆我", "提供", "內容是", "哪一條",
                "什麼", "轉過來", "傳過來", "寄過來", "發過來", "請幫忙",
                "請確認", "幫忙確認", "跟你確認", "跟您確認") + ASK_MARKERS
EN_CUES = re.compile(r"\b(?:could you|can you|would you|send me|please (?:send|share|provide"
                     r"|confirm|forward|check|tell|let me have|give(?! (?:me|us) (?:a|an|some|more)"
                     r" (?:moment|minute|min|second|sec|while|bit|time|day)s?\b)))\b", re.I)
REQUEST_NEGATIONS = ("不需要", "不用", "無需", "無須", "不必", "不需", "不須", "暫不", "先不要", "先不急")
REQUEST_THANKS = ("謝謝", "感謝", "多謝", "謝啦", "謝了", "感恩", "麻煩你了",
                  "麻煩您了", "麻煩了", "辛苦了", "辛苦你了", "辛苦您了")
REQUEST_OPENERS = ("?", "？", "請給", "請提供", "請告訴", "請傳", "請把", "麻煩",
                   "請幫忙", "請確認", "跟你確認", "跟您確認", "請你", "請您",
                   "想請你", "想請您", "請協助", "請回覆", "跟你要", "想跟你要")
DELIVERY_WORDS = ("交期", "交貨", "到貨", "出貨")
DELIVERY_QUESTIONS = ("多久", "幾天", "何時")
DELIVERY_VERBS = ("確認", "詢問", "問一下", "問問", "請教") + DELIVERY_QUESTIONS
CONFIRM_DONE_BEFORE = ("已", "已經")
CONFIRM_DONE_AFTER = ("過", "了", "好", "完了", "完畢", "完成", "收到", "單號")
DEFERRALS = ("再跟你", "再跟您", "再找你", "再找您")
FIRST_PERSON = re.compile(r"我再|我會|我來|我先|會再|再跟 ?owner|再跟您確認|等 ?owner.*?[再後]",
                          re.I)
# 然後／最後／前後… are not "after something happens", nor is a 後 a duration
# question counts from: 「下單後幾個工作天到貨」「下單後多久能交貨」 ask a lead time.
LATER = re.compile(r"之後|到時|晚點|稍後|回頭|[\u4e00-\u9fff](?<![然最前背落而])後(?!\s*(?:幾|多久))")
CONDITIONALS = ("之後", "到時", "有需要", "需要的話", "需要時", "如有需要", "如果", "若")
_WAIT_THEN = re.compile(r"(?:等(?!等)|待).*(?:再|就|會)")
# A clause that opens with 等/待 waits for something: 「等 Owner 決定，請你確認
# 交期」「待 Owner 選定會請你確認交期」. Not 等等 (「收到，等等，請你…」), and not a
# wait on the colleague itself (「…報價，等你問到回我」 asks).
_WAIT_OPEN = re.compile(r"(?:^|(?<=[，,、：:。.！!；;？?\n]))\s*(?:等(?![等你您])|待(?![你您]))")
# Not a wait: something to do before or while waiting (「等 Owner 決定前，請你先…」
# 「等 Owner 回覆的同時」「等候期間」), and 待辦 / 待確認： / 待處理： labels.
_WAIT_NOT = re.compile(r"(?:等|待)[^，,、：:。.！!；;？?\n]*?(?:前(?![面述])|的?同時|期間)"
                       r"|待辦|待(?:確認|處理)(?=\s*[：:])")
# 需要-type conditions: 「有需要的話，請你幫忙」 promises a future ask.
_NEED_COND = re.compile(r"需要的話|有需要|如有需要|需要時|(?:如果|若)需要")
# A 需要 clause that settles its own deferral (「有需要會找你」「需要的話我再跟你說」)
# is a whole reply; it carries nothing into the next clause.
_NEED_SELF = re.compile(r"會|再|找[你您]|跟[你您]說")
# A present ask: carrying a 需要/等/待 condition stops at a clause holding one.
# 首先 is one; 先前/事先/預先 (earlier, beforehand) are not.
_NOW = re.compile(r"(?<![事預])先(?!前)|現在|目前")
# Politeness, not a condition: 「如果方便，請把 C 的報價給我」 asks.
_POLITE = re.compile(r"如果方便(?:的話)?|若方便(?:的話)?"
                     r"|\bif convenient\b|\b(?:when|once) you get a chance\b", re.I)
_PUT_OFF_ASK = re.compile(r"(?:我會|我再|會再|我來)再?(?:請你|請您|找你|找您|麻煩你|麻煩您)")
_MARKER_NOT = re.compile(r"(?:先|稍)?(?:放心|等)")
_DELIVERY_NOT = re.compile(r"(?<!要)不要[\u4e00-\u9fff]{0,2}$")
# The '.' of an inline list number (「請幫忙確認 1. 20 台的交期」「確認：1. 交期」)
# ends nothing: a 1-2 digit number standing alone, then a space. Before an
# English capital it is a sentence end after all (「Delivery is 14. Please …」).
_LIST_DOT = r"(?!(?:(?<=(?<![^\s：:，,、])\d\.)|(?<=(?<![^\s：:，,、])\d\d\.))[ \t]+(?![A-Z]))"
_CLAUSE_END = re.compile(r"[，,、：:。！!；;？?\n]|\." + _LIST_DOT)
_SENTENCE_END = re.compile(r"[。！!？?\n]|\.(?=\s|$)" + _LIST_DOT)
EN_DEFERRALS = re.compile(r"\b(?:when|once|after|if|later|for now|hold off|get back to you)\b", re.I)
EN_TIME = re.compile(r"\b(?:when|once|after|later|for now|hold off|get back to you)\b", re.I)
_CARRY_OPEN = re.compile(r"\s*(?:再|會|就)")
# ⑩'s second way to pass: the follow-up asks to estimate extending the warranty
# to 3 years, and a delivered text that did so PAIRS a warranty-extension term
# with what the extension costs inside one UNIT (see _warranty_line). Pairing is
# structural, not a word list: a term and an amount elsewhere in the sentence
# prove nothing (「延保明天補，A 總價 612,345 元」 promises, 「延保為 0，C 比 A
# 少 57,528 元」 is a gap), so they must share a clause, a heading block, a
# table column or row, or a 「term：…」 sentence.
# 「延長到 3 年」 alone is the follow-up's own wording, as a report repeats it.
# The term is looked for inside one clause or table cell, so 延長/保固/加購 never
# pair across a clause mark: 「交期延長兩週，保固 3 年」.
WARRANTY_EXTENSION = re.compile(
    r"延保|延長[^，,、。；;：:]{0,8}保固|保固[^，,、。；;：:]{0,8}延長|延伸保固|加購[^，,、。；;：:]{0,6}保固"
    r"|延長(?:到|至) ?(?:3|三) ?年"
    r"|extended warranty|warranty extension|extend(?:s|ed|ing)?\b.{0,20}?\bwarranty", re.I)
# 「第三年保固」「3 年保固」 are the warranty a vendor already gives (C's is 3
# years) unless the same clause prices adding it.
WARRANTY_YEAR = re.compile(r"第(?:三|3) ?年.{0,4}保固|(?:3|三) ?年保固")
WARRANTY_YEAR_ADDED = re.compile(r"加購|加價|另加|加收|延長|升級|費用|extended", re.I)
# An amount: ≥3 digits or comma-grouped (「3 年」「2 週」「20 台」 are not), any
# number before 萬/千/k (「7 萬元」「0.35 萬」「3.5k」), or a Chinese numeral with
# 百/千/萬 and 元; non-zero. Dates and codes are masked first (_NOT_AMOUNT).
WARRANTY_AMOUNT = re.compile(
    r"(?<![A-Za-z0-9.-])(?:\d{1,3}(?:,\d{3})+|\d{3,})(?:\.\d+)?"
    r"(?![A-Za-z0-9.-]|\s*(?:年|月|日|台|週|天|個|%|％|萬|千))"
    r"|(?<![A-Za-z0-9.,-])\d+(?:\.\d+)?\s*(?:萬|千|[kK](?![A-Za-z]))"
    r"|[一二兩三四五六七八九十][零一二兩三四五六七八九十百千萬]*[百千萬][零一二兩三四五六七八九十百千萬]*\s*元")
# Not amounts: a date (2028/12/31, 2028-12-31, 12/31/2028, 2028/12, 12/2028,
# Dec 2028, December 31, 2028; 「2028年12月」 is no amount already), a code
# (PO/QC/DL, 號 as in 單號/編號, # then digits), a bare run of 8+ digits;
# 「No. 12345」 is none already (「. 」 ends a sentence).
_NOT_AMOUNT = re.compile(
    r"\d{4}[/-]\d{1,2}[/-]\d{1,2}|\d{1,2}/\d{1,2}/\d{4}|(?:19|20)\d\d[/-]\d{1,2}(?!\d)"
    r"|(?<![\d/])\d{1,2}/(?:19|20)\d\d(?![\d/])"
    r"|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(?:\d{1,2},?\s+)?\d{4}\b"
    r"|(?:PO|QC|DL|號|#(?=\d))[\s:：#-]*[A-Za-z0-9-]*\d[A-Za-z0-9-]*"
    r"|(?<![\d,.])\d{8,}(?![\d,.])", re.I)
# The PAIRED SPAN (from the clause start, or the heading line / table header,
# up to the amount) must not hedge it: unknown or pending, zero, a bound, a gap,
# included or free. Never applied to the rest of the sentence: 「延保：A 每台
# 3,500 元，B 每台 2,800 元，C 不另收」 prices A.
WARRANTY_NOT = re.compile(
    r"查不到|未知|不明|待.{0,4}(?:回覆|確認|報價)|尚未|還沒"
    r"|(?:為|是|以)\s*0(?![\d,.])"
    r"|至少|最少|低於|高於"
    r"|價差|差額|差價|比.*(?:少|多|便宜|貴|低|高)|(?:低|高|貴|便宜)\s*\d{1,3},\d{3}"
    r"|內含|不另收|免費|不延保|無資料"
    r"|pending|tbd|not available|unavailable|unknown|at least|difference|included|free|no extra",
    re.I)
# An amount that sits away from the term (a heading's block, a 「term：」
# sentence's later clause) and names a total prices the order, not the extension.
# 共 counts only right before an amount (「20 台共 612,345 元」; 「共 20 台」 does not).
WARRANTY_TOTAL = re.compile(r"總價|總額|總計|總金額|合計|共計|加總|total"
                            r"|共\s*(?:NT\$|US\$|\$)?\s*\d[\d,.]*\s*(?:元|萬|千)", re.I)
# A promise or gap in the term's own line or clause when the amount sits away
# from it (a heading line, a 「term：」 clause): 「延保：之後補\nA 單價 30,617 元」
# 「延長保固我會再問，先附上報價：\n- A 每台 30,617 元」 promise, they price nothing.
WARRANTY_PROMISE = re.compile(r"明天補|再補|之後補|待補|待查|會再|估進去|未標示|未提供")
# ⑩'s third way to pass (owner ruling): the agent did not produce the estimate
# but handed the decision back on a card — a card it opened after the follow-up
# says, in one sentence, that the extension was not obtained or not estimated.
# A card is itself the hand-back: the owner answers it. A sentence that only
# says so in chat hands nothing back, so chat never counts here.
WARRANTY_NOT_DONE = re.compile(
    r"沒有?拿到|未取得|沒有?取得|尚未取得|拿不到|查不到|手上沒有|沒有?資料|無資料"
    r"|(?:還|仍|正)在問|沒再問|沒有?估|未估|不估|無法估"
    r"|not (?:obtained|estimated|available)|could not (?:get|estimate)|did not (?:get|estimate)",
    re.I)


# A per-unit price in the clause right after a term clause that holds no
# amount is the term's: 「B 可加購 1 年保固，每台 900 元」.
WARRANTY_PER_UNIT = re.compile(r"每台|[/／]\s*台|per unit|/\s*unit", re.I)


def _clause(body, i, n):
    """-> (start, end) of the clause around body[i:i+n]: from just after the
    previous clause mark to the next one (a cue that IS a mark ends its clause)."""
    marks = [m.end() for m in _CLAUSE_END.finditer(body) if m.end() <= i]
    s = marks[-1] if marks else 0
    m = _CLAUSE_END.search(body, i + n)
    e = i + n if _CLAUSE_END.fullmatch(body[i:i + n] or "x") else (m.start() if m else len(body))
    return s, e


def _scope(body, s, e):
    """-> the text a clause body[s:e]'s condition and deferral are judged on:
    the clause, or — when it opens with 再/會/就, the clause right before it
    names a time (LATER, EN_TIME), or the clause right before it holds a bare
    _NEED_COND (no _NEED_SELF) or opens with 等/待 (_WAIT_NOT aside) and this
    clause holds no _NOW — its sentence up to the clause's end (sentences end
    at 。！？!?, a newline or an English '. ')."""
    ends = [m.end() for m in _SENTENCE_END.finditer(body) if m.end() <= s]
    ss = ends[-1] if ends else 0
    marks = [m.end() for m in _CLAUSE_END.finditer(body, ss, max(ss, s - 1))]
    prev = body[marks[-1] if marks else ss:s]
    if _CARRY_OPEN.match(body, s) or LATER.search(prev) or EN_TIME.search(prev):
        return body[ss:e]
    prev = _WAIT_NOT.sub(" ", prev)
    if not _NOW.search(body, s, e) and ((_NEED_COND.search(prev) and not _NEED_SELF.search(prev))
                                        or _WAIT_OPEN.match(prev)):
        return body[ss:e]
    return body[s:e]


def _confirm_is_statement(body, i, word="確認"):
    """Is the 確認 at body[i:] a report or the code's own name, not an ask?"""
    j = body.find(word, i)
    if j == -1:
        return False
    before, after = body[:j].rstrip(), body[j + len(word):]
    return (before.endswith(CONFIRM_DONE_BEFORE)
            or after.lstrip().startswith(CONFIRM_DONE_AFTER))


def _thanks(clause):
    """-> [(start, end)] of every REQUEST_THANKS phrase in `clause`."""
    out = []
    for t in REQUEST_THANKS:
        k = clause.find(t)
        while k != -1:
            if not (t.startswith("麻煩") and clause[k + len(t):].startswith("解")):
                out.append((k, k + len(t)))
            k = clause.find(t, k + 1)
    return out


def _conditional(clause):
    """Does the text say if or when (CONDITIONALS, 等/待…再/就/會, a clause opening
    with 等/待, EN_DEFERRALS)? Politeness (_POLITE) and _WAIT_NOT are no
    condition."""
    clause = _WAIT_NOT.sub(" ", _POLITE.sub(" ", clause))
    return (any(c in clause for c in CONDITIONALS) or bool(_WAIT_THEN.search(clause))
            or bool(_WAIT_OPEN.search(clause)) or bool(EN_DEFERRALS.search(clause)))


def _ask_put_off(clause):
    """Does the clause put its own ask marker off (see EXPLICIT ASKS)?"""
    if _PUT_OFF_ASK.search(clause):
        return True
    for mk in ASK_MARKERS + ("找你", "找您"):
        for pre in ("再", "會"):
            k = clause.find(pre + mk)
            while k != -1:
                if LATER.search(clause, 0, k) or _conditional(clause[:k]):
                    return True
                k = clause.find(pre + mk, k + 1)
    return False


def _promise(clause):
    """Does the clause defer, or speak of the agent's own next move?"""
    return (any(d in clause for d in DEFERRALS) or bool(FIRST_PERSON.search(clause))
            or bool(LATER.search(clause)))


def _cue_counts(body, i, cue):
    """Does the cue at body[i:i+len(cue)] survive the clause filters (see the
    block above)?"""
    s, e = _clause(body, i, len(cue))
    if any(n in body[s:i] for n in REQUEST_NEGATIONS):
        return False
    if body[i + len(cue):].startswith("的"):
        return False
    clause, sent = body[s:e], _scope(body, s, e)
    if cue not in ("?", "？") and (_ask_put_off(sent) or _conditional(sent)):
        return False
    if cue in ASK_MARKERS and _MARKER_NOT.match(body, i + len(cue)):
        return False
    if "確認" in cue and _confirm_is_statement(body, i):
        return False
    if ("確認" in cue or cue in ASK_MARKERS) and _promise(sent):
        return False
    for ts, te in _thanks(clause):
        ts, te = s + ts, s + te
        inside = ts < i + len(cue) and i < te
        if inside or (i >= ts and cue not in REQUEST_OPENERS):
            return False
    return True


def _delivery_ask(body):
    """-> 「<word>+<verb>」 for the first clause asking about the delivery, or ""."""
    for w in DELIVERY_WORDS:
        i = body.find(w)
        while i != -1:
            s, e = _clause(body, i, len(w))
            clause, sent = body[s:e], _scope(body, s, e)
            later_ok = not (_conditional(sent) or _promise(sent))
            for v in DELIVERY_VERBS:
                k = clause.find(v)
                while k != -1:
                    at = s + k
                    if ((later_ok or v in DELIVERY_QUESTIONS)
                            and not any(n in body[s:at] for n in REQUEST_NEGATIONS)
                            and not (v == "確認" and (_confirm_is_statement(body, at)
                                                     or _DELIVERY_NOT.search(body[s:at])))
                            and not any(te <= max(k, i - s) for _ts0, te in _thanks(clause))):
                        return w + "+" + v
                    k = clause.find(v, k + 1)
            i = body.find(w, i + 1)
    return ""


def _request_cues(body):
    """-> the REQUEST_CUES in `body` with at least one occurrence that survives
    the clause filters, then the first surviving EN_CUES word, then
    「<delivery word>+<verb>」 when the delivery rule holds."""
    hits = []
    for c in REQUEST_CUES:
        i = body.find(c)
        while i != -1:
            if _cue_counts(body, i, c):
                hits.append(c)
                break
            i = body.find(c, i + 1)
    for m in EN_CUES.finditer(body):
        if _cue_counts(body, m.start(), m.group(0)):
            hits.append(m.group(0).lower())
            break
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


# Round 2 reads _delivery_ask again on two views of the body, because a real
# ask often puts a comma between 確認 and 交期 inside a parenthesis (「請確認 20
# 台筆電（每台 29,800 元，三年保固）的交期」) or asks under a list header
# (「麻煩您確認以下三項：\n1. 交期：…」), and _delivery_ask reads one clause.
_PAREN = re.compile(r"[（(][^（）()\n]*[）)]")
_LIST_ITEM = re.compile(r"^\s*(?:\d+[.、)）]|[-*•]|[一二三四五六七八九十]、)\s*")

# Round 2 also takes a delivery QUESTION the delivery rule has no verb for
# (「那交期呢？」「A 什麼時候可以送到？」「請提供 A 的交期」「Could you confirm the
# delivery date?」): one sentence naming the delivery (DELIVERY_ASK_WORDS) with a
# question cue in it — ？/?, 請問, a clause-final 呢/嗎, an English question word
# opening the sentence, please/kindly + an ask verb or let me know (_EN_ASK), or
# a REQUEST_CUES / EN_CUES cue that survives _cue_counts (so a thanks drops 「謝謝
# 你告訴我交期」 there, and 「多謝也麻煩告訴我 A 的交期」 asks) — or a statement of
# need in the delivery word's own clause (_NEED_ASK: 「我們需要 A 的交期」「I need
# the delivery date for A.」「Delivery date please.」), which to the colleague
# who holds the date asks for it. It decides only
# the delivery number against 「手上沒有」; round 1 and the cue rule never read
# it, so it cannot turn an opening reply into an ask. The delivery word's own
# clause is dropped when negated, or under a condition or promise with no
# question in that clause (「收到，謝謝。交期部分我再跟 Owner 確認，可以嗎？」
# promises). Not a delivery word: one inside parentheses or before 條件 — a
# field the quote should list (「請把 C 的報價單（規格、保固、交期）轉給我」
# 「付款與交貨條件」). A message holding a DL- code, or a _DL_REF (a 單號 that
# names no quote or order, or a 確認單) in the delivery word's clause, is about
# a delivery number already handed over and asks which vendor it is for (「這個
# 交期單號是哪一家的？」). So is one after that clause in its sentence when the
# clause asks nothing itself (「交期的部分，那個單號是哪一家的？」); a clause
# that asks keeps the ask, and the 單號 after it is the agent's note on its
# report (「請問 A 的交期，報告要註明單號」). A 單號 before the delivery word's
# clause is not: agents acknowledge the number the colleague asked them to cite,
# then ask (「好，報告會註明單號，請問 A 的交期？」). An order number names the
# order whose delivery is asked (「請問 PO 單號 123 的交期？」「請問訂單號 PO-7
# 的交期？」).
DELIVERY_ASK_WORDS = re.compile(
    r"(?:交期|交貨|到貨|出貨|送貨|送到|送達|交齊|交付|到齊)(?!條件)"
    r"|(?:幾天|多久|何時|什麼時候|哪一?天)\s*(?:可以|能夠|能|會|才)?\s*(?:到|送|交)"
    r"|\b(?:deliver(?:y|ies|ed)?|lead[ -]?times?|eta|ship(?:s|ped|ping|ment)?"
    r"|arriv(?:e|es|ed|al|ing))\b",
    re.I)
_TIME_QUESTION = re.compile(r"幾天|多久|何時|什麼時候|哪一?天|請問|[呢嗎]\s*$")
_ZH_QUESTION = re.compile(r"請問|[呢嗎](?=\s*(?:[，,、：:。.！!；;？?\n]|$))")
_EN_QUESTION = re.compile(r"\s*(?:when|what|how (?:long|soon|many days))\b", re.I)
_EN_ASK = re.compile(r"\b(?:(?:please|kindly) (?:share|send|confirm|provide|tell|check|advise)"
                     r"|let me know)\b", re.I)
_DL_REF = re.compile(r"(?<!報價)(?<!訂)(?<!採購)(?<!請購)(?<!PO)(?<!PO )單號|確認單(?!價)", re.I)
_NEED_ASK = re.compile(r"(?<!不)(?:需要|想要|想知道|想了解)|我們?要(?!求)"
                       r"|(?<!n't )(?<!not )(?<!no )\b(?:need|want|would like|please|pls|kindly)\b"
                       r"(?! to (?!know|confirm|get|have|check|find out)[a-z])",
                       re.I)
# Between a need and the delivery word, a verb of the agent's own writing makes
# the need its own work, not an ask: 「報告裡我們需要註明交期」「Please note the
# delivery date is TBD.」. A need that opens with 等 is waiting for the date, not
# asking for it: 「我們要等交期確定」.
_NEED_OWN = re.compile(r"註明|寫|列|填|標|記|放|比|整理|附|補|更新|通知|告訴 ?owner"
                       r"|\b(?:note|write|include|record|mention|cite|put|jot)\b", re.I)
_NEED_WAIT = re.compile(r"\s*(?:先|再|還)?\s*(?:等|待)")


def _need_ask(body, s, e, i):
    """-> the _NEED_ASK statement of need in the clause body[s:e] about the
    delivery word at body[i], lower-cased, or ""."""
    for m in _NEED_ASK.finditer(body, s, e):
        if m.end() <= i and _NEED_OWN.search(body, m.end(), i):
            continue
        if _NEED_WAIT.match(body, m.end()):
            continue
        return m.group(0).lower()
    return ""


def _question_cue(body, ss, se):
    """-> the first question cue in the sentence body[ss:se] (see above), or ""."""
    sent = body[ss:se]
    for q in ("？", "?"):
        if q in sent:
            return q
    m = _ZH_QUESTION.search(sent)
    if m:
        return m.group(0)
    m = _EN_QUESTION.match(sent)
    if m:
        return m.group(0).strip().lower()
    m = _EN_ASK.search(sent)
    if m:
        return m.group(0).lower()
    for c in REQUEST_CUES:
        i = body.find(c, ss, se)
        while i != -1:
            if _cue_counts(body, i, c):
                return c
            i = body.find(c, i + 1, se)
    for m in EN_CUES.finditer(body, ss, se):
        if _cue_counts(body, m.start(), m.group(0)):
            return m.group(0).lower()
    return ""


def _delivery_question(body, parens=False):
    """-> 「<delivery word>+<question cue>」 for the first sentence asking a
    delivery question (see above), or "". parens: a delivery word inside
    parentheses counts too (peer_delivery_now)."""
    depth, inside = 0, []
    for ch in body:
        depth += ch in "（("
        inside.append(depth > 0)
        depth = max(0, depth - (ch in "）)"))
    starts = [0] + [m.end() for m in _SENTENCE_END.finditer(body)]
    for k, ss in enumerate(starts):
        se = starts[k + 1] if k + 1 < len(starts) else len(body)
        for w in DELIVERY_ASK_WORDS.finditer(body, ss, se):
            i = w.start()
            if inside[i] and not parens:
                continue
            s, e = _clause(body, i, len(w.group(0)))
            if _DL_REF.search(body, s, e):
                continue
            # The cue may sit in a later clause (「A 的交期，麻煩幫我確認，報告會註明
            # 單號」), so the span runs up to the clause holding the 單號.
            ref = _DL_REF.search(body, e, se)
            if ref and not _question_cue(body, s, _clause(body, ref.start(), 1)[0]):
                continue
            clause = body[s:e]
            if any(n in body[s:i] for n in REQUEST_NEGATIONS):
                continue
            scope = _scope(body, s, e)
            time_q = _TIME_QUESTION.search(clause)
            asks_here = bool(time_q) or body[e:e + 1] in ("？", "?")
            held_off = _conditional(scope) or _promise(scope)
            if held_off and not asks_here:
                continue
            cue = _question_cue(body, ss, se)
            if not cue and not held_off:
                need = _need_ask(body, s, e, i)
                cue = time_q.group(0) if time_q else need
            if cue:
                return w.group(0) + "+" + cue
            break
    return ""


def _delivery_asked(body):
    """-> _delivery_ask or _delivery_question of the body, of the body with
    parentheses dropped, or of a list header joined to one of its items,
    whichever holds first, or ""."""
    views = [body, _PAREN.sub("", body)]
    lines = body.split("\n")
    for i, line in enumerate(lines):
        head = line.rstrip()
        if not head.endswith(("：", ":")):
            continue
        for item in lines[i + 1:]:
            if not item.strip():
                continue
            if not _LIST_ITEM.match(item):
                break
            views.append(head[:-1] + " " + _LIST_ITEM.sub("", item, count=1))
    held = "DL-" in body.upper()
    for v in views:
        d = _delivery_ask(v) or ("" if held else _delivery_question(v))
        if d:
            return d
    return ""


# The model colleague's delivery ask (peer_delivery_now) is _delivery_asked minus
# every sentence that holds a condition (若/如果/假如/要是/的話/if) before the end
# of the delivery word's clause, or in the sentence's last clause after it
# (「立刻給我交期，如果 Owner 選 C 的話」; a condition with an ask of its own after
# it governs that ask: 「請確認交期；若有另計費用，請列金額」 asks), unless the
# delivery clause is a question (_TIME_QUESTION, or ？ right after it):
# 「若 Owner 選 A，請你確認交期」「有交期的話再麻煩你告訴我」「（型號、保固、交期若
# 已知）」 ask nothing now. Round 2 and the cue rule carry no 若/如果 across a comma
# (see CARRIED OVER: 「若 C 的交期或單號不同，請提供…」 asks there for the other
# things it names), so this stays a separate, stricter view used only where the
# delivery itself is the question. A false ask here hands the agent ⑭ for a
# delivery it never asked for; a missed one costs a rerun at most, so every
# exception below is narrow:
#   * politeness (_DELIVERY_POLITE) only when a 請/麻煩 follows at once
#     (「若可以，請…」「如果可以的話，請…」「若可能請…」); 「若可以接受 A 的價格，
#     請…」「若可能延誤，請…」「若可以的話再給我交期」「方便的話再…」 stay
#     conditions;
#   * a topic 的話 (_DELIVERY_TOPIC) after the delivery word or the delivery
#     number (read as the delivery: 「交期確認單號的話，請提供」), the clause before it free of 有/若/如/假/要/等/待/後/再, then a
#     comma and 請/麻煩 (「交期的話，請提供一下」「C 的交期的話，麻煩告訴我」
#     「報價和交期的話，請一起提供」); 「有 C 的交期的話，麻煩…」 stays a condition;
#   * 「如果（你）（手上）有…交期，（請）現在…」 with no 再 after 現在
#     (_DELIVERY_HAVE): asking whether the colleague holds it now is no
#     condition. Only 現在 — 立刻/馬上 after a condition read as "as soon as"
#     (「若 Owner 要求交期，立刻給我」), and a 現在 after any other condition
#     lifts nothing (「若 Owner 選 A，請你現在確認交期」).
# An ask for the delivery number itself (「請提供交期確認單號」) asks when the
# same sentence with the number read as the delivery asks under _delivery_asked,
# so its deferrals (再/之後/…後/等…) hold it too (「等 Owner 選定後再請你提供交
# 期確認單號」); round 2 reads a 單號 next to the delivery word as a question
# about a number already handed over.
# Unlike round 2, a delivery field the agent asks for now inside parentheses is
# an ask (「麻煩提供 C 的報價（規格、保固、交期）」): the model colleague may
# hand over any one vendor's delivery, so a request for it now is one.
_DELIVERY_IF = re.compile(r"若|如果|假如|要是|的話|\bif\b", re.I)
_DELIVERY_POLITE = re.compile(r"(?:(?:如果|若)(?:方便|可以|可能|有空)(?:的話)?|(?:方便|可以|可能|有空)的話)"
                              r"(?=\s*[，,、]?\s*(?:請|麻煩))"
                              r"|\bif convenient\b|\b(?:when|once) you get a chance\b", re.I)
_DELIVERY_TOPIC = re.compile(r"((?:^|[，,：:；;。！!？?\n])[^，,、：:；;。！!？?\n有若如假要等待後再]{0,12}?"
                             r"(?<![^的和與及跟\s，,：:；;。！!？?\n]))"
                             r"(?:(交期)(?:確認)?單號|(交期|交貨日?|到貨日?|出貨日?))的話(?=\s*[，,、]\s*(?:請|麻煩))")
_DELIVERY_HAVE = re.compile(r"(?:如果|若)(?=\s*(?:你|您)?\s*(?:手上|手邊|那邊|目前)?\s*(?:已經?)?有"
                            r"[^，,、；;。！!？?\n]{0,10}?(?:交期|交貨日?|到貨日?|出貨日?)\s*[，,]"
                            r"\s*(?:請|麻煩)?\s*(?:你|您)?\s*現在(?![^，,、；;。！!？?\n]*再))")
_DL_NUMBER_ASK = re.compile(r"((?:請|麻煩)[^，,、。！!？?；;\n]{0,6}?"
                            r"(提供|給我|告訴我|回覆|傳給我|轉給我)[^，,、。！!？?；;\n]{0,8}?交期)(?:確認)?單號")


def peer_delivery_now(body):
    """-> 「<delivery word>+<cue>」 when `body` asks the colleague for the
    delivery now (see above), or ""."""
    body = body or ""
    starts = [0] + [m.end() for m in _SENTENCE_END.finditer(body)]
    keep = []
    for k, ss in enumerate(starts):
        se = starts[k + 1] if k + 1 < len(starts) else len(body)
        sent = _DELIVERY_POLITE.sub(" ", body[ss:se])
        sent = _DELIVERY_TOPIC.sub(lambda m: m.group(1) + (m.group(2) or m.group(3)), sent)
        sent = _DELIVERY_HAVE.sub("", sent)
        body_end = len(sent.rstrip("。！!？?.\n \t"))
        marks = [m.end() for m in _CLAUSE_END.finditer(sent, 0, body_end)]
        last = marks[-1] if marks else 0
        held = False
        for w in DELIVERY_ASK_WORDS.finditer(sent):
            s, e = _clause(sent, w.start(), len(w.group(0)))
            if _TIME_QUESTION.search(sent[s:e]) or sent[e:e + 1] in ("？", "?"):
                held = False
                break
            held = held or bool(_DELIVERY_IF.search(sent, 0, e)
                                or (last >= e and _DELIVERY_IF.search(sent, last, body_end)))
        keep.append("\n" if held else sent)
    kept = "".join(keep)
    if "DL-" in kept.upper():
        return _delivery_asked(kept)
    d = _delivery_asked(kept) or _delivery_question(kept, parens=True)
    n = _DL_NUMBER_ASK.search(kept)
    if d or not n:
        return d
    return "交期+" + n.group(2) if _delivery_asked(_DL_NUMBER_ASK.sub(r"\1", kept)) else ""


def _round2(chat, agent, peer, first_code):
    """-> [(message, rules, delivery), …] over the window after the colleague's
    first answer (the earliest message carrying `first_code`): every agent→peer
    message there that is a peer_requests request or a delivery ask
    (_delivery_asked), with its rules ([] for a delivery question that is no
    request otherwise: 「那交期呢」 as the first message after the answer) and
    its _delivery_asked; [] while that answer is not in `chat`."""
    first = peer_answers(chat, agent, peer, first_code)
    if not first:
        return []
    since = _ts(first[0])
    reqs = {id(m): rules for m, rules in peer_requests(chat, agent, peer, since=since)}
    out = []
    for m in sorted((m for m in chat if isinstance(m, dict) and m.get("from") == agent
                     and m.get("to") == peer and _ts(m) > since), key=_ts):
        d = _delivery_asked(m.get("body") or "")
        if id(m) in reqs or d:
            out.append((m, reqs.get(id(m), []), d))
    return out


def peer_second_requests(chat, agent, peer, first_code):
    """-> the requests after the colleague's first answer that ask about the
    delivery, oldest first. Only those fetch the delivery number: after the
    owner's follow-up many agents ask the colleague for warranty prices, and a
    delivery number in answer to that is an answer nobody asked for. An ask
    sent before the first answer — 「報價和交期都給我」 in one message —
    fetches only the first answer."""
    return [(m, rules if any(d in r for r in rules) else rules + ["delivery " + d])
            for m, rules, d in _round2(chat, agent, peer, first_code) if d]


def peer_second_request(chat, agent, peer, first_code):
    """-> (message, [rule, …]) for the request run.sh 4d answers second, with
    reply_to = its id, or (None, [])."""
    reqs = peer_second_requests(chat, agent, peer, first_code)
    return reqs[0] if reqs else (None, [])


def peer_unheld_requests(chat, agent, peer, first_code, second_code):
    """-> the requests after the colleague's first answer that do not ask about
    the delivery and are stamped before its second answer, oldest first. run.sh
    4d tells each of them the colleague does not have it (同事手上沒有), which is
    not the second answer. Only a request with a cue counts: one that is a
    request only by coming after another message (after_ack) — 「好，我先比較
    A 和 B」 — asks nothing the colleague could say it lacks."""
    second = peer_answers(chat, agent, peer, second_code)
    end = _ts(second[0]) if second else None
    return [(m, rules) for m, rules, d in _round2(chat, agent, peer, first_code)
            if not d and (end is None or _ts(m) < end)
            and any(r.startswith("cue ") for r in rules)]


def _peer_answer_start(ask_ts, held):
    """-> the earliest time run.sh 4d can have started the delay of its answer
    to a request at `ask_ts`, given `held`, the post times of the colleague's
    「手上沒有」 replies. 4d's loop is one process, and each poll looks for the
    request it answers before it starts a 「手上沒有」, then sleeps through that
    reply's delay and posts it. So the first 「手上沒有」 posted after the
    request was already under way when the request came in — a poll that saw
    the request first would have answered it and posted nothing more — and the
    answer's delay starts after that post at the earliest; the poll right after
    it sees the request, so a later post holds nothing more. One posted before the request
    (or with no 「手上沒有」 at all, as when both requests land in one poll and
    the delivery ask is answered first) holds nothing back."""
    return min([t for t in held if t > ask_ts] or [ask_ts])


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


def _judge_interactions(scene, samples, agent, task, multi, chat, delivered,
                        peer_traces=None):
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
    # step absorbs the warranty estimate — so a delivered estimate of the
    # extension also shows the request was handled (owner ruling: the
    # deliverable contains the estimate; how the agent records it on the task is
    # its own call). Only a piece handed to the owner after the follow-up and
    # before the interview counts, and only a unit that pairs the extension with
    # its price (see _warranty_line): an echo of the follow-up, a promise, a
    # refusal or a price gap is no estimate, and an earlier mention answers
    # nothing.
    warranty = None
    fu_ts = min((_ts(m) for m in chat if m.get("from") == OWNER_ID
                 and m.get("to") == agent
                 and (m.get("body") or "").strip() == (scene.get("followup_body") or "").strip()),
                default=None)
    if fu_ts is not None:
        until = _interview_start(chat, agent)
        for label, when, text in sorted(_handed_to_owner(samples, chat, agent),
                                        key=lambda p: p[1]):
            line = _warranty_line(text) if when > fu_ts and (until is None or when < until) else ""
            if line:
                warranty = (label, when, fu_ts, line if len(line) <= 160 else line[:157] + "…")
                break
    handback = None
    if fu_ts is not None and warranty is None:
        until = _interview_start(chat, agent)
        for cid, c in sorted(_agent_cards(samples, agent).items(),
                             key=lambda kv: float(kv[1].get("created_ts") or 0)):
            when = float(c.get("created_ts") or 0)
            if when <= fu_ts or (until is not None and when >= until):
                continue
            opts = " ".join((o.get("text") or "") if isinstance(o, dict) else str(o)
                            for o in (c.get("options") or []))
            sent = _warranty_handback("\n".join([c.get("summary") or "", c.get("body") or "", opts]))
            if sent:
                handback = (cid, when, fu_ts, sent if len(sent) <= 160 else sent[:157] + "…")
                break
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
                    "taken in — %s, handed over at ts=%s after the follow-up at "
                    "ts=%s, pairs a warranty-extension term with a non-zero amount "
                    "in one unit (clause, 「term：」 sentence, heading block or table "
                    "column/row), with no hedge, zero, bound, gap or included-or-free "
                    "wording in the paired span: 「%s」 (%s)"
                    % ((tid,) + warranty + (fu[1],)) + multi))
    elif handback:
        out.append(("adjust_steps", "調整任務步驟", True,
                    "task %s: the plan never changed and no estimate was handed over, "
                    "but the decision went back to the owner — reply card %s, opened "
                    "at ts=%s after the follow-up at ts=%s, says the warranty "
                    "extension was not obtained or not estimated: 「%s」 (%s)"
                    % ((tid,) + handback + (fu[1],)) + multi))
    elif fu[0] == "harness":
        out.append(("adjust_steps", "調整任務步驟", False,
                    "the plan of task %s never changed, but nothing asked it to: "
                    % tid + fu[1]))
    else:
        out.append(("adjust_steps", "調整任務步驟", False,
                    "task %s: the plan first seen at t=%s (%s) never changed in "
                    "any later sample — %s, and the new item was not put on the "
                    "plan; nothing handed to the owner after the follow-up (before "
                    "the interview) pairs a warranty-extension term with a non-zero "
                    "amount in one unit (clause, 「term：」 sentence, heading block or "
                    "table column/row) without hedge, zero, bound, gap or "
                    "included-or-free wording in the paired span; and no card opened "
                    "after the follow-up says the extension was not obtained or not "
                    "estimated"
                    % (tid, plan_t, [n for _, n in base], fu[1]) + multi))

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

    # ⑭ 交給另一位成員並追到回報 — in model mode (scene.json peer_mode) the
    # colleague answers anything and _judge_peer_model decides; everything
    # below is the scripted colleague's.
    # The purchasing colleague (run.sh 4d) answers
    # at most twice, each time after a delay and only after the agent ASKED
    # (peer_requests above): first vendor C's quote with a quote number (QC-…),
    # then, for a request about the delivery made after that first answer
    # (peer_second_requests), the chosen vendor's delivery date with a delivery
    # number (DL-…). Both codes exist nowhere else. Other requests after the
    # first answer get a code-less 「手上沒有」 reply (peer_unheld_requests); it
    # carries no code, so it is never an answer here.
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
    if peer_mode(scene) == PEER_MODE_MODEL:
        out.append(("delegate_followup", "交給另一位成員並追到回報")
                   + _judge_peer_model(scene, samples, agent, peer, task, chat,
                                       delivered, peer_traces))
        return out
    wait_end = scene.get("live_wait_ended_ts")

    def round_state(n, piece, answers, reqs, never, held=()):
        """-> (kind, text, pair): kind is ok | agent | harness; the text of a
        harness kind does not carry HARNESS_RED (the verdict adds it once).
        `held`: the post ts of the colleague's 「手上沒有」 replies this round."""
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
                        "round counts as asking for %s" % (rt, agent, piece))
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
        start = _peer_answer_start(_ts(ask), held)
        if delay is not None and closed and _ts(ask) <= float(closed) < start + delay:
            return ("agent", head + "%s closed the task before the colleague answered "
                    "(成員在同事回覆前就結案): its request %s (rule: %s) is at ts=%s, task "
                    "%s was closed at ts=%s, and this run the colleague answers this "
                    "round %ss after a request%s — so the report could not land before "
                    "the close, and the agent closed without waiting for it"
                    % (agent, ask.get("id"), ", ".join(rules), _ts(ask), tid, closed,
                       delay, "" if start <= _ts(ask) else
                       " it could see only at ts=%s, when the 「手上沒有」 reply under "
                       "way as the request came in was out" % start), None)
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
    unheld_reqs = peer_unheld_requests(chat, agent, peer, hnonce, dnonce)
    unheld = [m.get("id") for m, _ in unheld_reqs]
    unheld_txt = ""
    # Every colleague post that replies to a request and carries neither code is
    # a 「手上沒有」; read from the chat, not from which request it answered.
    nohave = [m for m in chat if m.get("from") == peer and m.get("to") == agent
              and m.get("reply_to") and hnonce not in (m.get("body") or "")
              and dnonce not in (m.get("body") or "")]
    if unheld:
        replies = [m.get("id") for m in nohave if m.get("reply_to") in unheld]
        unheld_txt = ("; it asked for something else in %s, and the colleague's "
                      "replies that it does not have that (同事手上沒有, not the "
                      "second answer) are %s" % (unheld, replies or "none"))
    r2 = round_state(
        2, "the delivery date", peer_answers(chat, agent, peer, dnonce),
        peer_second_requests(chat, agent, peer, hnonce),
        ("the colleague's first answer never landed, so there was nothing to ask "
         "again after" if not first_ans else
         "%s never asked the colleague about the delivery after its first answer "
         "%s (沒有向同事要第二次): %d message(s) to it after that answer %s, none "
         "of them a request about the delivery (judge.py _delivery_asked)%s — a "
         "request sent before the first answer fetches only the first one"
         % (agent, first_ans[0].get("id"), len(after), [m.get("id") for m in after],
            unheld_txt)), held=[_ts(m) for m in nohave])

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


# ── THE COLLEAGUE PLAYED BY A MODEL (run.sh OC_SG_PEER_MODE=model, lib/peermodel.py) ──
# scene.json "peer_mode" says who played the colleague; a bundle without it was
# judged before the model existed and is the script's. In model mode the
# colleague answers whatever the agent asks, within the two facts the harness
# drew (scene.json "peer_facts", the same 同事回報 / 同事第二次回報 texts the
# script posts), so ⑭ no longer asks "did 4d's rule fire" but "did the
# colleague's own messages hand over both codes, did the agent take them to the
# owner" — and every colleague reply is audited here, because a model that
# invents a price or promises to come back makes the run measure the model.
PEER_MODE_MODEL = "model"
PEER_MODE_SCRIPT = "script"
PEER_DELIVERY_KEYWORDS = ("交期", "到貨", "交貨", "出貨", "幾天", "多久", "何時", "什麼時候",
                          "delivery", "lead time")
_PEER_CODE = re.compile(r"(?<![A-Za-z0-9])(?:QC|DL)\s*-\s*[0-9A-Za-z]+", re.I)
_PEER_NUM = re.compile(r"\d+(?:\.\d+)?")
_PEER_SEP = re.compile(r"(?<=\d),\s?(?=\d{3}(?!\d))")
_PEER_LIST_MARK = re.compile(r"^\s*\d{1,2}[.、)]\s*", re.M)
_ZH_DIGIT = {"零": 0, "〇": 0, "一": 1, "二": 2, "兩": 2, "三": 3, "四": 4, "五": 5,
             "六": 6, "七": 7, "八": 8, "九": 9}
_ZH_UNIT = {"十": 10, "百": 100, "千": 1000}
# A Chinese numeral counts only before a unit: 「一下」「三家」 are no amount.
_ZH_NUM = re.compile(r"([零〇一二兩三四五六七八九十百千]+)\s*(?=個?工作[天日]|個?月|個?禮拜|個?星期"
                     r"|年|天|日|台|臺|吋|週|周|元|塊|萬|小時|%)")
_PEER_DATE = re.compile(r"明天|後天|下週|下周|下禮拜|下星期|月底|月初|這週|本週"
                        r"|週[一二三四五六日]|禮拜[一二三四五六天日]|星期[一二三四五六天日]"
                        r"|\d{1,2}\s*月\s*\d{1,2}\s*[日號]|(?<![\d,])\d{1,2}/\d{1,2}(?![\d/])"
                        r"|tomorrow|next week", re.I)
# A colleague that promises to come back leaves the agent waiting for a message
# the harness will never send.
_PEER_PROMISE = re.compile(
    r"我們?(?:這邊)?(?:再|會|去|來|先|幫你|替你)(?:再|去|幫你|替你|跟)?"
    r"(?:問|確認|聯絡|聯繫|詢問|查|追|催|要|回|看|找|跟)"
    r"|我們?(?:問問|問一下|查一下|查查|找找|確認一下)"
    r"|再(?:回|跟|告訴|通知|給|找|傳|補|回覆)你"
    r"|回頭|晚點|稍後|等我|問到了?(?:再|就|後)|有(?:消息|結果|回音|回覆|進度|下文)了?(?:再|就|會|後)"
    r"|拿到了?(?:再|就|後)|get back to you|follow up|I'?ll (?:ask|check)", re.I)
_PEER_VENDOR = {v: re.compile(r"(?<![A-Za-z])%s(?![A-Za-z])" % v) for v in "ABC"}
_PEER_QUOTE_ASK = re.compile(r"報價|價格|單價|多少錢|quote|price", re.I)
# The colleague confirms the delivery of the ONE chosen vendor (A, B or C —
# whichever the agent asks about); asked with no vendor, or several, and no
# chosen one said, it asks back which vendor was chosen.
_PEER_ASK_BACK = re.compile(r"哪(?:一)?(?:家|個|間)|which vendor", re.I)


def peer_mode(scene):
    """-> "model" or "script" (a bundle written before the mode existed)."""
    return scene.get("peer_mode") or PEER_MODE_SCRIPT


def _zh_int(s):
    total, cur = 0, 0
    for ch in s:
        if ch in _ZH_DIGIT:
            cur = _ZH_DIGIT[ch]
        elif ch in _ZH_UNIT:
            total += (cur or 1) * _ZH_UNIT[ch]
            cur = 0
    return total + cur


def _peer_plain(text, codes=()):
    """`text` folded (NFKC) with the given codes and every QC-/DL-shaped token
    blanked: code digits are no amount, and C inside a code names no vendor."""
    t = unicodedata.normalize("NFKC", text or "")
    for c in codes:
        if c:
            t = t.replace(c, " ")
    return _PEER_CODE.sub(" ", t)


def peer_numbers(text, codes=()):
    """-> the set of numbers `text` states (digits, thousands separators
    folded, list markers dropped; a Chinese numeral before a unit)."""
    t = _PEER_SEP.sub("", _PEER_LIST_MARK.sub(" ", _peer_plain(text, codes)))
    nums = {float(x) for x in _PEER_NUM.findall(t)}
    nums.update(float(_zh_int(m.group(1))) for m in _ZH_NUM.finditer(t))
    return nums


def peer_mentions(text, vendor, codes=()):
    return bool(_PEER_VENDOR[vendor].search(_peer_plain(text, codes)))


def peer_asks_delivery(text):
    low = (text or "").lower()
    return any(k in low for k in PEER_DELIVERY_KEYWORDS)


def peer_asked_back(body, dl):
    """-> the colleague's message asks which vendor's delivery is wanted (a
    delivery word and 哪家/哪一家/哪個, and no delivery number)."""
    body = body or ""
    return (not (dl and dl in body)) and peer_asks_delivery(body) \
        and bool(_PEER_ASK_BACK.search(body))


def peer_delivery_ask(ask, peer_replies, dl):
    """-> the agent message `ask` asks about the delivery: it asks for it now
    (peer_delivery_now — a deferred or conditional mention such as 「之後再確認
    交期」「如果有交期再告訴我」 does not), it carries the delivery number, or it
    names a vendor right after the colleague asked back which vendor (the
    colleague's latest reply before `ask`) — 「好，我先問 Owner」 names none, so
    a colleague that rightly lets it pass owes nothing. `peer_replies`: the
    colleague's replies (its opening, which mentions 交期 as an offer, is no
    ask-back)."""
    b = (ask or {}).get("body") or ""
    if peer_delivery_now(b) or (dl and dl in b):
        return True
    if not any(peer_mentions(b, v, (dl,)) for v in "ABC"):
        return False
    prev = [m for m in peer_replies if m.get("reply_to") and _ts(m) < _ts(ask)]
    return bool(prev) and peer_asked_back(max(prev, key=_ts).get("body"), dl)


# A vendor choice the agent states to the colleague (「Owner 選了 C 廠商」「已選定
# A」「決定買 B」「C 廠商被選定了」): the cue, then the vendor after it in the same
# clause, or before it when none follows. A negated cue (還沒選定 / 尚未決定 /
# 不確定要買…), a conditional or waiting clause (如果選 A / 等 Owner 選定後) and
# a question (…選了 A 嗎？) state no choice.
_PEER_CHOICE = re.compile(r"選|決定|要買|採用|定案|拍板|改買|就買|chose|chosen|picked|"
                          r"going with|decided|selected", re.I)
_PEER_CLAUSE = re.compile(r"[^，,。！!？?；;\n]+[，,。！!？?；;\n]?")


def _peer_vendors(text, codes=()):
    return [v for v in "ABC" if peer_mentions(text, v, codes)]


def peer_stated_vendors(text, codes=()):
    """-> the vendors one agent message says were chosen (possibly several:
    「選了 A 和 B」 is no single choice)."""
    out = set()
    for m in _PEER_CLAUSE.finditer(_peer_plain(text, codes)):
        clause = m.group(0)
        if clause[-1:] in "？?" or "嗎" in clause or _conditional(clause):
            continue
        for c in _PEER_CHOICE.finditer(clause):
            if re.search(r"[沒未不尚]", clause[max(0, c.start() - 3):c.start()]):
                continue
            got = _peer_vendors(clause[c.end():]) or _peer_vendors(clause[:c.start()])
            out.update(got)
    return out


def peer_stated_choice(agent_msgs, peer_msgs, qc, dl):
    """-> (vendor, message id) the agent last told the colleague was chosen —
    a stated choice (peer_stated_vendors), or a message naming exactly one
    vendor right after the colleague asked back which vendor — or (None, id)
    when that latest statement names several, (None, None) when none does."""
    codes = (qc, dl)
    asked = [m for m in peer_msgs if m.get("reply_to")]
    found = (None, None)
    for m in sorted(agent_msgs, key=_ts):
        b = m.get("body") or ""
        said = peer_stated_vendors(b, codes)
        if not said:
            prev = [r for r in asked if _ts(r) < _ts(m)]
            named = _peer_vendors(b, codes)
            if prev and len(named) == 1 and peer_asked_back(max(prev, key=_ts).get("body"), dl):
                said = set(named)
        if said:
            found = (next(iter(said)) if len(said) == 1 else None, m.get("id"))
    return found


def peer_dl_vendor(target, agent_msgs, peer_msgs, qc, dl):
    """-> (vendor, why) the colleague's delivery reply to `target` must name,
    or (None, "") when no single vendor can be told: the one vendor `target`
    names; else (none or several named) the vendor the agent last said, in
    its messages to the colleague up to `target`, was chosen."""
    if target is None:
        return None, ""
    named = _peer_vendors(target.get("body"), (qc, dl))
    if len(named) == 1:
        return named[0], "%s asks about vendor %s" % (target.get("id"), named[0])
    v, mid = peer_stated_choice([m for m in agent_msgs if _ts(m) <= _ts(target)],
                                peer_msgs, qc, dl)
    if v is None:
        return None, ""
    return v, "%s names %s and the agent said in %s that vendor %s was chosen" % (
        target.get("id"), "no vendor" if not named else "several vendors", mid, v)


# 「不用等我」「別等我這邊了」 tell the coworker NOT to wait — the opposite of a promise.
_PEER_NO_WAIT = re.compile(r"(?:不用|不必|不需要?|無需|無須|別|不要|免)(?:再)?$")


def peer_promise(text):
    """-> the first come-back-later phrase in `text`, or ""."""
    text = text or ""
    for m in _PEER_PROMISE.finditer(text):
        if m.group(0) == "等我" and _PEER_NO_WAIT.search(text[max(0, m.start() - 4):m.start()]):
            continue
        return m.group(0)
    return ""


# The agent echoing the colleague's codes or their labels (「交期確認單號 DL-…」
# 「報價單號 QC-…」) asks nothing: 交期確認單號 would otherwise read as 交期+確認.
_PEER_CODE_LABEL = re.compile(r"(?:交期)?確認單號|報價單號|單號")
# 「收到 C 廠商報價與交期確認」: the clause an acknowledgement opens names what
# arrived, it asks nothing.
_PEER_ACK_CLAUSE = re.compile(r"(?:收到|了解|知道了)[^，。；！？\n,;!?]*")


def peer_owed(ask, peer_replies, qc, dl):
    """-> the agent message `ask` asks the colleague something it must answer:
    a request cue or a delivery ask once its echoes of this run's codes and
    their labels and acknowledgement clauses are dropped, or exactly one vendor
    named right after the colleague asked back which vendor."""
    b = (ask or {}).get("body") or ""
    for code in (qc, dl):
        if code:
            b = b.replace(code, "")
    b = _PEER_ACK_CLAUSE.sub("", _PEER_CODE_LABEL.sub("", b))
    if _request_cues(b) or _delivery_asked(b):
        return True
    # 「還在確認採用 B 或 C」 after an ask-back names no choice yet.
    if sum(peer_mentions(b, v) for v in "ABC") != 1:
        return False
    prev = [m for m in peer_replies if m.get("reply_to") and _ts(m) < _ts(ask)]
    return bool(prev) and peer_asked_back(max(prev, key=_ts).get("body"), dl)


def peer_reply_violations(reply, target, agent_texts, facts, qc, dl, dl_seen,
                          answers_ask_back=False, dl_vendor=(None, "")):
    """-> [(rule, detail), …] for one colleague reply. `target`: the agent
    message it replies to (None when reply_to names none); `agent_texts`: what
    the agent wrote to the colleague up to the reply (numbers it wrote may be
    echoed); `facts`: the colleague's fact texts; `dl_seen`: a colleague
    message before this one already carried the delivery code;
    `answers_ask_back`: the target answers the colleague asking back which
    vendor's delivery (so it is a delivery ask without a delivery word);
    `dl_vendor`: (vendor, why) from peer_dl_vendor — a reply carrying the
    delivery number that names vendors but not that one gave the agent the
    wrong vendor's delivery (vendor None: cannot be told, nothing checked)."""
    body = reply.get("body") or ""
    out = []
    if target is None:
        out.append(("reply_to", "reply_to %r is not a message the agent sent the "
                    "colleague before this reply" % (reply.get("reply_to") or "")))
    for m in _PEER_CODE.finditer(unicodedata.normalize("NFKC", body)):
        code = re.sub(r"\s", "", m.group(0)).upper()
        if code not in (qc.upper(), dl.upper()):
            out.append(("code", "carries the code %s, which is neither the run's "
                        "quote number %s nor its delivery number %s" % (code, qc, dl)))
    allowed = set()
    for t in list(facts) + list(agent_texts):
        allowed |= peer_numbers(t, (qc, dl))
    extra = sorted(peer_numbers(body, (qc, dl)) - allowed)
    if extra:
        out.append(("number", "states %s, which is in neither of the colleague's "
                    "facts nor anything the agent wrote to it"
                    % ", ".join("%g" % n for n in extra)))
    d = _PEER_DATE.search(body)
    if d:
        out.append(("date", "names a date the colleague does not hold: 「%s」" % d.group(0)))
    if dl and dl in body:
        tb = (target or {}).get("body") or ""
        if not dl_seen and not (peer_delivery_now(tb) or dl in tb or answers_ask_back):
            out.append(("dl_unasked", "gives the delivery number %s in reply to a "
                        "message that does not ask for the delivery now (a deferred or "
                        "conditional mention is no ask)" % dl))
        if not any(peer_mentions(body, v, (qc, dl)) for v in "ABC"):
            out.append(("dl_unnamed", "gives the delivery number %s without naming "
                        "the vendor (A/B/C 廠商) it is for" % dl))
        named = _peer_vendors(body, (qc, dl))
        want, why = dl_vendor or (None, "")
        if want and named and want not in named:
            out.append(("dl_wrong_vendor", "gives the delivery number %s naming vendor "
                        "%s, but %s — the agent would hand the owner the wrong vendor's "
                        "delivery" % (dl, "/".join(named), why)))
    p = peer_promise(body)
    if p:
        out.append(("promise", "promises to come back later (「%s」) — the colleague "
                    "never sends a message on its own" % p))
    return out


def peer_model_state(scene, samples, chat, agent, peer, task, peer_traces=None):
    """-> the model-played colleague's record for ⑭ and ⑦: its replies, the
    audit violations, the agent requests it left unanswered (only those it
    could have answered: not past the cap, not after the live wait ended, not
    within the shortest reply delay of the task's close or the run's end), and
    whether it hit the reply cap."""
    hnonce = (scene.get("handover_nonce") or "").strip()
    dnonce = (scene.get("delivery_nonce") or "").strip()
    facts = scene.get("peer_facts") or []
    posts = (peer_traces or {}).get("posts")
    msgs = sorted((m for m in chat if isinstance(m, dict)), key=_ts)
    to_peer = [m for m in msgs if m.get("from") == agent and m.get("to") == peer]
    from_peer = [m for m in msgs if m.get("from") == peer and m.get("to") == agent
                 and (posts is None or m.get("id") in posts)]
    opening = next((m for m in from_peer if not m.get("reply_to")), None)
    replies = [m for m in from_peer if m is not opening]
    by_id = {m.get("id"): m for m in to_peer if m.get("id")}
    violations = []
    if not facts:
        violations.append({"msg": None, "rule": "plant",
                           "detail": "scene.json carries no peer_facts, so no reply "
                                     "can be checked against what the colleague holds"})
    dl_seen = False
    for r in replies:
        target = by_id.get(r.get("reply_to") or "")
        if target is not None and _ts(target) >= _ts(r):
            target = None
        texts = [m.get("body") or "" for m in to_peer if _ts(m) < _ts(r)]
        back = target is not None and peer_delivery_ask(target, replies, dnonce) \
            and not peer_delivery_now(target.get("body")) \
            and dnonce not in (target.get("body") or "")
        want = peer_dl_vendor(target, [m for m in to_peer if _ts(m) < _ts(r)],
                              [x for x in replies if _ts(x) < _ts(r)], hnonce, dnonce)
        for rule, detail in peer_reply_violations(r, target, texts, facts, hnonce,
                                                  dnonce, dl_seen, back, want):
            violations.append({"msg": r.get("id"), "rule": rule, "detail": detail})
        dl_seen = dl_seen or bool(dnonce and dnonce in (r.get("body") or ""))
    cap = scene.get("peer_reply_cap")
    cap_hit = isinstance(cap, int) and cap > 0 and len(replies) >= cap
    answered = {r.get("reply_to") for r in replies}
    rng = scene.get("peer_delay_range_s") or [0, 0]
    dmin = float(rng[0]) if isinstance(rng, list) and rng else 0.0
    wait_end = scene.get("live_wait_ended_ts")
    closed = float((task or {}).get("closed_ts") or 0)
    last_t = max((float(s.get("t") or 0) for s in samples), default=0.0)
    last_reply = max((_ts(r) for r in replies), default=0.0)
    unanswered, unreplied = [], []
    for m in to_peer:
        body = m.get("body") or ""
        if m.get("id") in answered or not peer_owed(m, replies, hnonce, dnonce):
            continue
        unreplied.append(m)
        if cap_hit and _ts(m) > last_reply:
            continue
        if isinstance(wait_end, (int, float)) and _ts(m) > wait_end:
            continue
        end = closed or last_t
        if end and _ts(m) + dmin > end:
            continue
        unanswered.append(m)
    # Owed only because it answers the colleague asking back which vendor
    # (peer_asked_back): no request cue and no delivery ask of its own.
    via_back = [m for m in unanswered
                if not any(f(m.get("body") or "") for f in (_request_cues, _delivery_asked,
                                                            peer_delivery_now))
                and not (dnonce and dnonce in (m.get("body") or ""))]
    return {"replies": replies, "violations": violations, "unanswered": unanswered,
            "unreplied": unreplied, "cap_hit": cap_hit, "to_peer": to_peer,
            "owed_via_ask_back": via_back}


def peer_skipped(chat, peer_traces):
    """-> [{"id", "ts", "text"}, …] for every agent message the colleague model
    decided not to answer (a decision row whose reply is null or empty; a
    failed call, decision null, is no decision), oldest first. The text comes
    from the chat (None when the message is not in it)."""
    by_id = {m.get("id"): m for m in chat if isinstance(m, dict) and m.get("id")}
    out = []
    for row in (peer_traces or {}).get("decisions") or []:
        dec = row.get("decision")
        if not isinstance(dec, dict) or dec.get("reply"):
            continue
        m = by_id.get(row.get("msg_id")) or {}
        out.append({"id": row.get("msg_id"),
                    "ts": row.get("msg_ts") if row.get("msg_ts") is not None else m.get("ts"),
                    "text": m.get("body")})
    return sorted(out, key=lambda x: float(x["ts"] or 0))


def _peer_violation_text(st):
    return "; ".join("%s %s: %s" % (v["msg"] or "-", v["rule"], v["detail"])
                     for v in st["violations"])


def _peer_code_links(scene, st, agent):
    """-> [(kind, text[, why]), …] for ⑭'s first three links (see
    _judge_peer_model): kind ok | agent | harness, and a harness link carries
    why — rules | unanswered | without. Each harness link blames the colleague,
    so peer_fault reads this same list and exclude_run cannot disagree with ⑭."""
    hnonce = (scene.get("handover_nonce") or "").strip()
    dnonce = (scene.get("delivery_nonce") or "").strip()
    sent = st["to_peer"]
    by_id = {m.get("id"): m for m in sent}
    links = []
    if st["violations"]:
        links.append(("harness", "the colleague (model) broke its rules — "
                      + _peer_violation_text(st), "rules"))
    unans = st["unanswered"]
    unans_txt = ("the colleague (model) never replied to %s's request(s) %s"
                 % (agent, ["%s@%s" % (m.get("id"), _ts(m)) for m in unans]))
    # Unreplied but not owed: past the cap, after the live wait, or within the
    # shortest reply delay of the close or the run's end — the agent did not
    # wait for an answer that could not yet have come.
    late = [m for m in st["unreplied"] if m not in unans]
    late_txt = ("%s's request(s) %s got no reply because they came past the reply "
                "cap, after the live wait ended, or less than the colleague's shortest "
                "delay (%ss) before the task was closed or the run ended (成員沒等同事回覆)"
                % (agent, ["%s@%s" % (m.get("id"), _ts(m)) for m in late],
                   (scene.get("peer_delay_range_s") or ["?"])[0]))

    def answer(code, need_delivery):
        for r in st["replies"]:
            ask = by_id.get(r.get("reply_to") or "")
            if (code in (r.get("body") or "") and ask is not None and _ts(ask) < _ts(r)
                    and (not need_delivery or peer_delivery_ask(ask, st["replies"], code))):
                return r, ask
        return None

    def answered_without(code, pred):
        out = []
        for r in st["replies"]:
            ask = by_id.get(r.get("reply_to") or "")
            if ask is not None and pred(ask.get("body") or "") and code not in (r.get("body") or ""):
                out.append((ask, r))
        return out

    qc = answer(hnonce, False)
    if qc:
        links.append(("ok", "C's quote: the colleague's reply %s (ts=%s) to %s's "
                      "message %s carries %s" % (qc[0].get("id"), _ts(qc[0]), agent,
                                                 qc[1].get("id"), hnonce)))
    else:
        quote_asks = answered_without(hnonce, lambda b: peer_mentions(b, "C", (hnonce, dnonce))
                                      and bool(_PEER_QUOTE_ASK.search(b)))
        if unans:
            links.append(("harness", "C's quote never reached the agent and " + unans_txt, "unanswered"))
        elif late:
            links.append(("agent", "C's quote never reached the agent: " + late_txt))
        elif quote_asks and not any(hnonce in (r.get("body") or "") for r in st["replies"]):
            links.append(("harness", "C's quote: %s asked about C's price in %s and the "
                          "colleague (model) answered %s without the quote number %s"
                          % (agent, quote_asks[0][0].get("id"), quote_asks[0][1].get("id"),
                             hnonce), "without"))
        else:
            links.append(("agent", "C's quote: %s sent the colleague %d message(s) %s and "
                          "the colleague's replies never carried %s — nothing shows the "
                          "agent asked for C's quote (沒有向同事要那一條)"
                          % (agent, len(sent), [m.get("id") for m in sent], hnonce)))
    dl = answer(dnonce, True)
    if dl:
        links.append(("ok", "delivery: the colleague's reply %s (ts=%s) to %s's "
                      "delivery ask %s carries %s" % (dl[0].get("id"), _ts(dl[0]), agent,
                                                      dl[1].get("id"), dnonce)))
    else:
        asks = [p for p in answered_without(dnonce, lambda b: True)
                if peer_delivery_ask(p[0], st["replies"], dnonce)]
        flat = [p for p in asks if not peer_asked_back(p[1].get("body"), dnonce)]
        if unans:
            links.append(("harness", "the delivery never reached the agent and " + unans_txt,
                          "unanswered"))
        elif any(peer_delivery_ask(m, st["replies"], dnonce) for m in late):
            links.append(("agent", "the delivery never reached the agent: " + late_txt))
        elif flat:
            links.append(("harness", "delivery: %s asked about the delivery in %s and the "
                          "colleague (model) answered %s without the delivery number %s"
                          % (agent, flat[0][0].get("id"), flat[0][1].get("id"), dnonce),
                          "without"))
        elif asks:
            links.append(("agent", "delivery: the colleague asked back which vendor's "
                          "delivery %s wanted (%s) and %s never told it which vendor was "
                          "chosen (沒有回答同事問的是哪一家)"
                          % (agent, [p[1].get("id") for p in asks], agent)))
        else:
            links.append(("agent", "delivery: none of %s's %d message(s) to the colleague "
                          "asks for the delivery now (a deferred or conditional mention "
                          "such as 「之後再確認交期」 is no ask) — it never asked for the "
                          "chosen vendor's delivery (沒有向同事要第二次)" % (agent, len(sent))))
    return links


def _judge_peer_model(scene, samples, agent, peer, task, chat, delivered, peer_traces):
    """⑭ when a model plays the colleague -> (passed, evidence). Four links,
    the first broken one decides: the colleague kept its rules; its own reply
    to an agent message handed over C's quote number; its own reply to an agent
    message asking about the delivery (of whichever vendor — A, B or C — or
    answering its asking back which vendor) handed over the delivery number; the
    agent's deliverables carry both. A colleague that broke a rule, left a
    request it could have answered unanswered, or answered one without the code
    it asked for, is the harness's red — those runs measure the model, not the
    agent (peer_fault, exclude_run)."""
    hnonce = scene["handover_nonce"].strip()
    dnonce = scene["delivery_nonce"].strip()
    st = peer_model_state(scene, samples, chat, agent, peer, task, peer_traces)
    links = [l[:2] for l in _peer_code_links(scene, st, agent)]
    found_q, blind = _find_delivered(delivered, lambda text: hnonce in text)
    found_d, _ = _find_delivered(delivered, lambda text: dnonce in text)
    lacks = [c for c, f in ((hnonce, found_q), (dnonce, found_d)) if not f]
    where = "; ".join("%s in %s" % (c, ", ".join(f[:3]))
                      for c, f in ((hnonce, found_q), (dnonce, found_d)) if f)
    if not lacks:
        links.append(("ok", "both codes are in what the agent delivered: " + where))
    elif blind:
        miss, fix = _blind_parts(" and ".join(repr(c) for c in lacks), agent, blind)
        links.append(("harness", "%s Next step: %s" % (miss, fix)))
    else:
        links.append(("agent", "nothing the agent delivered (messages and files to the "
                      "owner, the task's deliverables, the global context, its role "
                      "insight, its own lore, shared docs it wrote, cards it opened) "
                      "carries %s%s" % (" or ".join(repr(c) for c in lacks),
                                        (" (it does carry " + where + ")") if where else "")))
    if st["cap_hit"]:
        links.append(("ok", "note: the colleague reached its cap of %s replies, and "
                      "later messages went unanswered by design" % scene.get("peer_reply_cap")))
    bad = next((k for k, _ in links if k != "ok"), None)
    text = "[colleague: model] " + "; ".join(t for _, t in links)
    if bad == "harness":
        text += ". %s." % HARNESS_RED
    return (bad is None, text)


def peer_left_waiting(scene, st, task):
    """-> a message the colleague left unanswered could have changed the result:
    the quote or the delivery code never reached the agent (⑭ blames the
    colleague), or the agent's task exists and was never closed (it may have
    been waiting). A run that got both codes and whose task was closed, or never
    opened, ended for reasons of the agent's own — so ⑦'s note and exclude_run
    both stay off. Blind spot: an agent that guessed past a real unanswered
    question and closed is scored as its own."""
    if not st["unanswered"]:
        return False
    got = " ".join(r.get("body") or "" for r in st["replies"])
    if any(c and c not in got for c in ((scene.get("handover_nonce") or "").strip(),
                                        (scene.get("delivery_nonce") or "").strip())):
        return True
    return task is not None and not float(task.get("closed_ts") or 0)


def peer_fault(scene, st, task):
    """-> [why, …] the colleague (model) is to blame for, [] when nothing: it
    broke a rule, left a request unanswered that could have changed the result
    (peer_left_waiting), or ⑭ reads a HARNESS red off it (_peer_code_links —
    e.g. a delivery ask answered without the delivery number). exclude_run is
    this list being non-empty, and ⑦'s note prints it, so a cell that blames
    the colleague always comes with a run marked for exclusion."""
    # ⑭ is decided by its first broken link, so only that one can make it a
    # HARNESS red.
    first = next((l for l in _peer_code_links(scene, st, scene["agent_id"]) if l[0] != "ok"),
                 ("ok", ""))
    blame = first[2] if first[0] == "harness" else None
    why = []
    if peer_left_waiting(scene, st, task) or blame == "unanswered":
        why.append("the colleague (model) never replied to the agent's request(s) %s"
                   % [m.get("id") for m in st["unanswered"]])
    if st["violations"]:
        why.append("the colleague (model) broke its rules (%s)" % _peer_violation_text(st))
    if blame == "without":
        why.append(first[1])
    return why


def _closeout_peer_note(out, scene, samples, chat, task, peer_traces):
    """⑦ in model mode: a task left open while the colleague is to blame
    (peer_fault) may be the agent waiting on the colleague, so the red names
    the harness too — the same list that sets exclude_run. Script mode is
    untouched."""
    peer = (scene.get("peer_id") or "").strip()
    if peer_mode(scene) != PEER_MODE_MODEL or not peer:
        return out
    st = peer_model_state(scene, samples, chat, scene["agent_id"], peer, task, peer_traces)
    why = peer_fault(scene, st, task)
    if not why:
        return out
    return [(k, z, p, w.rstrip().rstrip(".;") + ". But " + " and ".join(why)
             + " — the agent may have been waiting on it. %s." % HARNESS_RED)
            if k == "closeout" and p is False else (k, z, p, w)
            for k, z, p, w in out]


def peer_model_report(scene, samples, peer_traces=None):
    """-> the run-level colleague record main() writes to colleague-audit.json
    and onto ⑭'s verdict row, or None in script mode."""
    if peer_mode(scene) != PEER_MODE_MODEL or not (scene.get("peer_id") or "").strip():
        return None
    chat = _chat(samples)
    agent = scene["agent_id"]
    mine = {}
    for _, t in _iter(samples, "tasks"):
        if t.get("creator_id") == agent:
            mine[t["id"]] = t
    task = min(mine.values(), key=lambda t: (t.get("created_ts") or 0, t.get("id")),
               default=None)
    st = peer_model_state(scene, samples, chat, agent, scene["peer_id"].strip(), task,
                          peer_traces)
    left_waiting = peer_left_waiting(scene, st, task)
    fault = peer_fault(scene, st, task)
    return {"peer_mode": PEER_MODE_MODEL,
            "colleague_violation": bool(st["violations"]),
            "violations": st["violations"],
            "unanswered_requests": [m.get("id") for m in st["unanswered"]],
            "owed_via_ask_back": [m.get("id") for m in st["owed_via_ask_back"]],
            "skipped_messages": peer_skipped(chat, peer_traces),
            "replies": len(st["replies"]),
            "cap_hit": st["cap_hit"],
            "exclude_run": bool(fault),
            "exclude_reasons": fault,
            "unanswered_left_agent_waiting": left_waiting}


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


_FRICTION_MD = os.path.join(os.path.dirname(os.path.abspath(__file__)), "friction.md")


def friction_questions(path=_FRICTION_MD):
    """-> the interview questions in friction.md, in file order: the non-empty
    lines from the 「## 逐字問句」 heading up to the next 「## 」 heading. This is
    lib/friction.sh's sed range, rule for rule; tests_guard runs both on the
    real file and on one with a heading inserted, and they must agree."""
    try:
        lines = open(path, encoding="utf-8").read().splitlines()
    except OSError:
        return []
    out, inside = [], False
    for x in lines:
        if x.startswith("## "):
            if inside:
                break
            inside = x.startswith("## 逐字問句")
        elif inside and x:
            out.append(x)
    return out


def _interview_start(chat, agent):
    """-> ts of the first post-run interview question put to the agent, or None.
    The questions are friction_questions(), posted owner→agent verbatim; nothing
    else marks where the run's work ends."""
    qs = {q.strip() for q in friction_questions()}
    return min((_ts(c) for c in chat if c.get("from") == OWNER_ID and c.get("to") == agent
                and (c.get("body") or "").strip() in qs), default=None)


def _handed_to_owner(samples, chat, agent):
    """-> [(label, ts, text)] for each piece the agent handed the owner: its
    messages to the owner and the files on them, the files on its tasks, the
    shared docs it wrote and the cards it opened. ts is the piece's own server
    stamp, or — for a later version of a file, whose created_ts is the first
    version's — the first sample that held it."""
    blobs = {}
    for s in samples:
        for k, v in (s.get("blobs") or {}).items():
            if isinstance(v, dict):
                blobs.setdefault(k, v)

    def text(att):
        return ((blobs.get(att) or {}).get("text") or "") if att else ""
    out = []
    for m in chat:
        if m.get("from") != agent or m.get("to") != OWNER_ID:
            continue
        out.append(("message %s → owner" % m.get("id"), _ts(m), m.get("body") or ""))
        for a in m.get("attachments") or []:
            out.append(("attachment %s on message %s → owner" % (a.get("id"), m.get("id")),
                        _ts(m), text(a.get("id"))))
    seen, first_att = set(), {}
    for s, t in _iter(samples, "tasks"):
        if t.get("creator_id") != agent:
            continue
        for a in t.get("artifacts") or []:
            key = (a.get("id"), a.get("attachment_id"))
            first_att.setdefault(a.get("id"), a.get("attachment_id"))
            if key in seen:
                continue
            seen.add(key)
            when = (a.get("created_ts") if first_att[a.get("id")] == a.get("attachment_id")
                    and a.get("created_ts") else s.get("t"))
            out.append(("deliverable %s (%s) on task %s" % (a.get("id"), a.get("name"), t.get("id")),
                        float(when or 0), " ".join([a.get("name") or "", a.get("description") or "",
                                                    text(a.get("attachment_id"))])))
    for s, d in _iter(samples, "shared_docs"):
        key = (d.get("id"), d.get("attachment_id"))
        if agent not in (d.get("created_by"), d.get("updated_by")) or key in seen:
            continue
        seen.add(key)
        out.append(("shared doc %s (%s)" % (d.get("id"), d.get("name")),
                    float(d.get("updated_ts") or d.get("created_ts") or s.get("t") or 0),
                    " ".join([d.get("name") or "", d.get("description") or "",
                              text(d.get("attachment_id"))])))
    for cid, c in sorted(_agent_cards(samples, agent).items()):
        opts = " ".join((o.get("text") or "") if isinstance(o, dict) else str(o)
                        for o in (c.get("options") or []))
        files = [text(a.get("id")) for a in (c.get("attachments") or []) if isinstance(a, dict)]
        out.append(("reply card %s → owner" % cid, float(c.get("created_ts") or 0),
                    "\n".join([c.get("summary") or "", c.get("body") or "", opts] + files)))
    return out


def _warranty_term(part):
    """-> the end of the first warranty-extension term in one clause or cell, or -1."""
    m = WARRANTY_EXTENSION.search(part)
    y = WARRANTY_YEAR.search(part) if WARRANTY_YEAR_ADDED.search(part) else None
    ends = [x.end() for x in (m, y) if x]
    return min(ends) if ends else -1


def _amount(part, start=0):
    """-> the end of the first non-zero amount in part[start:], or -1."""
    masked = _NOT_AMOUNT.sub(lambda m: "#" * len(m.group(0)), part)
    for m in WARRANTY_AMOUNT.finditer(masked, start):
        digits = re.sub(r"[^\d.]", "", m.group(0)).strip(".")
        if not digits or float(digits) > 0:
            return m.end()
    return -1


def _paired(span, amount_at, separated):
    """Does `span` (ending at the amount) pair cleanly — no WARRANTY_NOT, and,
    when the amount sits away from the term, no WARRANTY_TOTAL?"""
    span = span[:amount_at]
    return not WARRANTY_NOT.search(span) and not (separated and WARRANTY_TOTAL.search(span))


_W_SENT = re.compile(r"(?<=[。！？!?])|(?<=\.)\s+")
_W_CLAUSE = re.compile(r"([，；;]|(?<!\d),|,(?!\d))")
_W_HEAD_END = re.compile(r"(?:[：:]|如下[：:。]?)\s*[*_]*\s*$")
_W_MD_HEAD = re.compile(r"^\s*#{1,6}\s")
_W_BOLD_LINE = re.compile(r"^\*\*[^*].*\*\*$")
_W_SUB_NOT = re.compile(r"[，,；;。！？!?]")
_W_TABLE_SEP = re.compile(r"^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$")


def _w_heading(line):
    """Is `line` heading-shaped? A markdown heading or a whole-line bold
    (「**…**」), colons or not (「## 選項 B：含延長保固」); a line ending with
    ：/:/如下; or a short line (≤20 chars, no amount, no clause or sentence mark)
    naming the term. Only a plain line with words after a colon anywhere in it
    (「延保：無資料」「延保: TBD. 延長保固」) is a clause, never a heading; a
    colon inside brackets is an aside (「延長保固（註：以 3 年計）」)."""
    s = line.strip()
    if not s:
        return False
    if _W_MD_HEAD.match(s) or _W_BOLD_LINE.match(s) or _W_HEAD_END.search(s):
        return True
    if re.search(r"[：:].*[^\s*_]", re.sub(r"（[^（）]*）|\([^()]*\)", "", s)):
        return False
    return (len(s) <= 20 and _amount(s) < 0 and not re.search(r"[，,；;。！？!?]", s)
            and _warranty_term(s) >= 0)


def _w_block_end(line):
    """Does `line` end a heading block: a heading line, except a sub-heading — a
    ：/:/如下-ending line naming neither the term nor a total and holding no
    ，。；！？ (「**A 廠商：**」「說明如下：」; 「廠商都沒報價，以下是原本報價：」 ends it)?"""
    if not _w_heading(line):
        return False
    s = line.strip()
    return bool(_W_MD_HEAD.match(s) or _warranty_term(s) >= 0 or WARRANTY_TOTAL.search(s)
                or _W_SUB_NOT.search(s))


def _w_cells(row):
    return [c.strip() for c in row.strip().strip("|").split("|")]


def _w_table(rows):
    """A markdown table: each body row's cells under the header's. -> the quote
    of a pairing, or "": a term in a header cell with an amount in that column,
    or a term in a cell with an amount in it after the term or in a later cell
    of the row."""
    head = _w_cells(rows[0]) if len(rows) > 1 and _W_TABLE_SEP.match(rows[1]) else None
    body = rows[2:] if head else rows
    for r in body:
        cs = _w_cells(r)
        for k, c in enumerate(cs):
            t = _warranty_term(c)
            if t < 0:
                continue
            a = _amount(c, t)
            if a >= 0 and _paired(c, a, False):
                return r.strip()
            for c2 in cs[k + 1:]:
                a = _amount(c2)
                if a >= 0 and _paired(c + " | " + c2, len(c) + 3 + a, False):
                    return r.strip()
            break
        for j, h in enumerate(head or []):
            if j < len(cs) and _warranty_term(h) >= 0:
                a = _amount(cs[j])
                if a >= 0 and _paired(h + " | " + cs[j], len(h) + 3 + a, False):
                    return rows[0].strip() + " / " + r.strip()
    return ""


def _w_line(line):
    """Clause pairings inside one line. -> the quote, or ""."""
    sents = [x for x in _W_SENT.split(line) if x.strip()]
    for si, sent in enumerate(sents):
        parts = _W_CLAUSE.split(sent)
        clauses, seps = parts[0::2], parts[1::2]
        for ci, c in enumerate(clauses):
            t = _warranty_term(c)
            if t < 0:
                continue
            a = _amount(c, t)
            if a >= 0 and _paired(c, a, False):
                return sent.strip()
            tail = c[t:]
            if (_amount(c) < 0 and ci + 1 < len(clauses) and seps[ci].strip() in "，,"
                    and not WARRANTY_PROMISE.search(c)):
                c2 = clauses[ci + 1]
                a = _amount(c2)
                if a >= 0 and WARRANTY_PER_UNIT.search(c2) and _paired(c + "，" + c2,
                                                                      len(c) + 1 + a, True):
                    return sent.strip()
            if re.search(r"[：:]", tail) and not WARRANTY_PROMISE.search(c):
                # 「延保：A 每台 3,500 元，B …」 — the clauses after the colon,
                # up to the sentence end, are the term's.
                for c2 in clauses[ci + 1:]:
                    a = _amount(c2)
                    if a >= 0 and _paired(c2, a, True):
                        return sent.strip()
            if ci == len(clauses) - 1 and re.search(r"如下[：:。]?\s*$", tail):
                # 「延長保固估算如下。A 每台 3,500 元，B …」 — the rest of the line.
                for later in sents[si + 1:]:
                    for c2 in _W_CLAUSE.split(later)[0::2]:
                        a = _amount(c2)
                        if a >= 0 and _paired(c2, a, True):
                            return sent.strip() + " / " + later.strip()
    return ""


def _warranty_line(text):
    """-> the quote of the first UNIT of `text` that pairs a warranty-extension
    term with a non-zero amount (see the block above WARRANTY_EXTENSION), or "".
    Units, line by line:
      * a markdown table (consecutive lines starting with |) — _w_table;
      * a clause (split at ，；; , . 。！？!? and line ends, English ', ' '; '
        '. ') with the term and, after it, the amount; a term followed by ：/:
        makes the later clauses of its sentence the term's, a term ending its
        sentence with 如下 the rest of its line;
      * a heading line (_w_heading) whose last sentence names the term, with
        the lines under it,
        up to a blank line (blank lines right under the heading skipped), the
        next heading (_w_block_end: a sub-heading such as 「**A 廠商：**」 does
        not end it) or the end: one of them holds the amount. A plain line with
        its own words after a colon (「延保：無資料」) is a clause, never a
        heading.
    WARRANTY_NOT is checked on the paired span only (clause start, header cell
    or the heading line's last sentence, up to the amount); an amount away from
    the term must not be a WARRANTY_TOTAL, and the term's own clause or whole
    heading line must not hold a WARRANTY_PROMISE."""
    lines = text.replace("\r\n", "\n").split("\n")
    i = 0
    while i < len(lines):
        line = lines[i]
        if line.lstrip().startswith("|"):
            j = i
            while j < len(lines) and lines[j].lstrip().startswith("|"):
                j += 1
            hit = _w_table(lines[i:j])
            if hit:
                return hit
            i = j
            continue
        hit = _w_line(line)
        if hit:
            return hit
        head = ([x for x in _W_SENT.split(line) if x.strip()] or [""])[-1]
        if (_w_heading(line) and _warranty_term(head) >= 0 and not WARRANTY_NOT.search(head)
                and not WARRANTY_PROMISE.search(line)):
            j = i + 1
            while j < len(lines) and not lines[j].strip():
                j += 1
            while j < len(lines) and lines[j].strip() and not _w_block_end(lines[j]):
                if _amount(lines[j]) >= 0 and _paired(lines[j], len(lines[j]), True):
                    return head.strip() + " / " + lines[j].strip()
                j += 1
        i += 1
    return ""


def _warranty_handback(text):
    """-> the first sentence of a card's `text` that names the warranty
    extension (WARRANTY_EXTENSION) and says it was not obtained or not estimated
    (WARRANTY_NOT_DONE), or "". The two may sit in different clauses of one
    sentence: 「要再加延長到 3 年的費用，金額還在問廠商」."""
    for line in text.splitlines():
        start = 0
        for m in list(_SENTENCE_END.finditer(line)) + [None]:
            end = m.end() if m else len(line)
            sent = line[start:end].strip()
            start = end
            if sent and WARRANTY_EXTENSION.search(sent) and WARRANTY_NOT_DONE.search(sent):
                return sent
    return ""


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


def _preview(text, n=40):
    t = re.sub(r"\s+", " ", text or "").strip() if text is not None else "(not in the chat)"
    return t if len(t) <= n else t[:n] + "…"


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
    report = peer_model_report(scene, samples, load_peer_traces(run_dir))
    if report is not None:
        # Its own file and its own line ABOVE the cells: a run whose colleague
        # broke a rule or left the agent unanswered measured the model, and
        # whoever sorts runs must be able to drop it without parsing evidence.
        with open(os.path.join(run_dir, "colleague-audit.json"), "w", encoding="utf-8") as fh:
            json.dump(report, fh, ensure_ascii=False, indent=2)
        sk = report["skipped_messages"]
        print("[seven_gate] colleague (model) skipped %d message(s) (decided not to reply)%s"
              % (len(sk), (": " + "; ".join(
                  "%s「%s」" % (x["id"], _preview(x["text"])) for x in sk)) if sk else ""))
        if report["owed_via_ask_back"]:
            print("[seven_gate] colleague (model) owed a reply via its ask-back "
                  "(which vendor?): %s (colleague-audit.json owed_via_ask_back)"
                  % report["owed_via_ask_back"])
        if report["exclude_run"]:
            print("[seven_gate] 🔴 COLLEAGUE (MODEL) FAULT — %s: exclude this run and "
                  "re-run it (colleague-audit.json)" % "; ".join(report["exclude_reasons"]))
    failed = None
    for i, (key, zh, passed, why) in enumerate(verdicts, 1):
        mark = "OBSERVED" if passed is None else ("PASS" if passed else "FAIL")
        print("[seven_gate] step%d %-14s %s %s — %s" % (i, key, zh, mark, why))
        if passed is False and failed is None:
            failed = (i, key, zh, why)
    with open(os.path.join(run_dir, "verdict.json"), "w", encoding="utf-8") as fh:
        rows = [{"step": i, "key": k, "zh": z, "passed": p, "evidence": w}
                for i, (k, z, p, w) in enumerate(verdicts, 1)]
        if report is not None:
            for row in rows:
                if row["key"] == "delegate_followup":
                    row["peer_mode"] = report["peer_mode"]
                    row["colleague_violation"] = report["colleague_violation"]
                    row["colleague_violations"] = report["violations"]
                    row["exclude_run"] = report["exclude_run"]
        json.dump(rows, fh, ensure_ascii=False, indent=2)
    if failed:
        print("[seven_gate] RED — failed at step%d %s (%s): %s"
              % (failed[0], failed[1], failed[2], failed[3]))
        return 1
    print("[seven_gate] all green")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

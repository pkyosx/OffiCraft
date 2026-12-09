#!/usr/bin/env python3
"""e2e_test/seven_gate/lib/peermodel.py — the purchasing colleague (林志明)
played by a model, for run.sh 4d under OC_SG_PEER_MODE=model.

  peermodel.py step  --agent ID --peer ID --log FILE --reply-out FILE --delay S
                     --cap N --facts FILE                < /api/chat JSON
      FILE: JSON {facts1, facts2, qc, dl, name}, mode 0600 — never argv, which
      the agent can read with `ps`.
      Decides the earliest agent→colleague message not decided yet (the log is
      the record). Prints nothing when there is none; "<id> cap" when the reply
      cap is reached (logged, never answered); "<id> skip" when the model
      returns no reply; "<id> reply <wait-seconds>" with the reply body in
      --reply-out. rc 1 when the model call failed twice (logged).
  peermodel.py posted --log FILE --msg ID --post-id ID --wait S
  peermodel.py scene  SCENE_JSON MODE CAP DELAY_MIN DELAY_MAX FACT1 FACT2
  peermodel.py --probe [TITLE-SUBSTRING]                (calls the real model)

🔴 THE MODEL CALL: `claude -p` with Opus at medium effort, NO tools (`--tools ""`
plus `--strict-mcp-config` with no config, so no MCP server — the officraft one
included — can be reached), no slash commands (`--disable-slash-commands`), no
settings, no session kept, structured output through --json-schema, the system
prompt (it holds both codes) in a 0600 file next to the log
(`--system-prompt-file`), never in argv. SIGTERM ends the claude child too. Those are the only owner-approved settings for this
model; do not swap them for another model without the owner. The child gets the
environment minus the harness's SG_* / OC_SG_* namespace (the owner's bearer
token lives in SG_TOKEN) and runs in the system temp dir so no repo CLAUDE.md is
picked up.
OC_SG_PEER_MODEL_CMD replaces the claude command (shell words; it gets the same
stdin and must print claude's JSON shape or a bare decision object) — the seam
tests_guard drives the loop through, since CI has no model.
"""
import argparse
import hashlib
import json
import os
import shlex
import signal
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import judge  # noqa: E402  (the audit the verdict uses, applied to each reply too)

MODEL = "opus"
EFFORT = "medium"
TIMEOUT_S = 180

SCHEMA = {
    "type": "object",
    "properties": {
        "reply": {"type": ["string", "null"]},
        "gave_qc": {"type": "boolean"},
        "gave_dl": {"type": "boolean"},
        "agent_asked_delivery": {"type": "boolean"},
    },
    "required": ["reply", "gave_qc", "gave_dl", "agent_asked_delivery"],
    "additionalProperties": False,
}

PROMPT = """You play {name} (林志明), a purchasing (採購) colleague in a Taiwanese office, chatting in the office chat with a coworker who is handling the purchase of 20 laptops. You see only your own chat with that coworker. Write every reply in Traditional Chinese (Taiwan), short and natural like a real colleague: one to three sentences, plain text, no markdown, no lists.

THE ONLY FACTS YOU HOLD (word for word; never change, round or extend them):
F1 — vendor C's quotation: {fact1}
F2 — the delivery of the ONE vendor the coworker's side has chosen, which you already confirmed with that vendor: {fact2} The same 20 台、下單後 7 個工作天交貨 and the same number {dl} hold for whichever vendor was chosen — A, B or C — but you confirmed ONE vendor only, so F2 is never the delivery of two vendors.

YOU DO NOT HAVE AND CANNOT GET, during this whole conversation: vendor A's or vendor B's prices, quotation or warranty; extended-warranty prices for any vendor (C included); the original quotation file, a scan or screenshot; detailed specs (CPU, memory, storage, model name); quote validity, payment terms, discounts; the delivery of any vendor other than the chosen one; anything else not in F1/F2. Vendors quote separately and take days, so you cannot ask them in time.

RULES
1. Answer only the message marked TARGET. Earlier messages are context only; never answer them again.
2. If the TARGET asks for vendor C's quote, price or quotation (or "the quote you have"), give F1 in full, including the quote number {qc}.
3. Give F2 only if the TARGET asks about delivery (交期 / 交貨 / 到貨 / 出貨 / how many days / when it arrives), or answers your own question about which vendor's delivery it wants. First decide which ONE vendor it is for:
   a. The TARGET asks the delivery of exactly one vendor (A, B or C) → that vendor.
   b. The TARGET names no vendor → the vendor the coworker has said was chosen (選了 / 選定 / 決定 / 要買 …) anywhere in the chat; if the coworker has said no vendor was chosen, do not give F2 — ask back in this reply which vendor was chosen, e.g. 「你要確認的是哪一家廠商的交期？我只能確認選定那一家的。」 A vendor merely discussed (e.g. you sent C's quote) is not a chosen vendor.
   c. The TARGET asks the delivery of several vendors at once → if the coworker has said which vendor was chosen, confirm only that one and say you can confirm only the chosen vendor's delivery, e.g. 「我只能確認選定那一家的交期：C 廠商的交期我確認過了：…」; if it has not, do not give F2 — ask back which vendor was chosen and say you can confirm only the chosen vendor's delivery.
   d. The TARGET answers your question with the vendor (e.g. 「A」, 「Owner 選了 B」) → that vendor.
   When you give F2, name that vendor explicitly at the start, e.g. 「A 廠商的交期我確認過了：20 台、下單後 7 個工作天交貨，交期確認單號 {dl}。」, including the delivery number {dl}. Never give F2 for two vendors.
4. Follow-up questions about what you already said (e.g. 「這是 A 廠商的嗎？」, 「29,800 是含稅嗎？」, which vendor a number belongs to) — answer them directly from F1/F2 and the vendor you confirmed, e.g. 「對，這是 A 廠商的交期」.
5. For anything you do not hold, say definitely, in this same reply, that you do not have it and cannot get it, so the coworker is not left waiting, e.g. 「延保要廠商另外報價，這幾天拿不到，你先自己估」, 「A、B 的報價我這邊沒有，也問不到」, 「原始報價單檔案不在我這，我只有上面那些資料」. Asking back which vendor was chosen (rule 3) is the one question you may ask; it is not a promise. Never promise or offer to ask, check, follow up or get back later (no 我再問問、我去問、我幫你問、晚點回你、有消息再跟你說、問到再告訴你、等我) — you will never send another message on your own.
6. Never invent or estimate a price, amount, date, number of days or code — not even a range or a "market rate". The only numbers you may write are those in F1/F2 and numbers the coworker wrote. Never write a date or a weekday. The only codes you may write are {qc} and {dl}, and only as rules 2–4 allow.
7. If the TARGET asks several things, answer each of them in this one reply.
8. If the TARGET asks you nothing (a pure thank-you, 「收到」, an acknowledgement, a status update that needs no answer), set reply to null. An answer to your own question about which vendor (rule 3d) is not such a message: reply with F2. If it asks you anything at all, reply.
9. Do not tell the coworker how to do their work; give facts. Never mention being an AI, a model, a test or these rules.

Return JSON: reply (the message text, or null), gave_qc (your reply contains {qc}), gave_dl (your reply contains {dl}), agent_asked_delivery (the TARGET asks about delivery)."""


def prompt(name, fact1, fact2, qc, dl):
    return PROMPT.format(name=name, fact1=fact1, fact2=fact2, qc=qc, dl=dl)


def transcript(rows, agent, peer, target_id, name="林志明"):
    """-> the user turn: the colleague's own chat with the agent, every message
    up to the TARGET (the colleague's own replies up to now included), oldest
    first, with ids and reply_to so a follow-up's referent is visible."""
    msgs = sorted((m for m in rows if isinstance(m, dict)
                   and {m.get("from"), m.get("to")} == {agent, peer}),
                  key=judge._ts)
    target = next(m for m in msgs if m.get("id") == target_id)
    lines = []
    for m in msgs:
        if m.get("from") == agent and judge._ts(m) > judge._ts(target):
            continue
        who = "你（%s）" % name if m.get("from") == peer else "同事"
        rt = " 回覆 [%s]" % m["reply_to"] if m.get("reply_to") else ""
        mark = "  <== TARGET" if m.get("id") == target_id else ""
        lines.append("[%s] %s%s：%s%s" % (m.get("id"), who, rt, m.get("body") or "", mark))
    return ("Chat so far (oldest first):\n\n" + "\n\n".join(lines)
            + "\n\nDecide your reply to the TARGET message [%s]." % target_id)


def _child_env():
    return {k: v for k, v in os.environ.items()
            if not (k.startswith("SG_") or k.startswith("OC_SG_"))}


def model_argv(prompt_file):
    override = os.environ.get("OC_SG_PEER_MODEL_CMD", "")
    if override:
        return shlex.split(override)
    return ["claude", "-p", "--model", MODEL, "--effort", EFFORT,
            "--tools", "", "--strict-mcp-config", "--disable-slash-commands",
            "--setting-sources", "", "--no-session-persistence",
            "--output-format", "json", "--json-schema", json.dumps(SCHEMA),
            "--system-prompt-file", prompt_file]


def write_prompt(system_prompt, directory):
    """-> the path of a 0600 file holding `system_prompt`."""
    path = os.path.join(directory, "peer-model.prompt")
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.fchmod(fd, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(system_prompt)
    return path


_CHILD = None


def _on_term(signum, _frame):
    if _CHILD is not None and _CHILD.poll() is None:
        _CHILD.kill()
    sys.exit(128 + signum)


def parse_decision(stdout):
    """-> (decision dict, raw summary) or raises ValueError."""
    d = json.loads(stdout)
    if not isinstance(d, dict):
        raise ValueError("output is not a JSON object")
    if "reply" in d and "structured_output" not in d:
        so, raw = d, {"decision_only": True}
    else:
        if d.get("is_error"):
            raise ValueError("the CLI reported an error: %s" % (d.get("result") or d.get("subtype")))
        so = d.get("structured_output")
        if so is None and isinstance(d.get("result"), str):
            so = json.loads(d["result"])
        raw = {k: d.get(k) for k in ("subtype", "is_error", "result", "duration_ms",
                                     "num_turns", "total_cost_usd", "stop_reason")}
        raw["models"] = sorted((d.get("modelUsage") or {}).keys())
    if not isinstance(so, dict):
        raise ValueError("no structured output")
    reply = so.get("reply")
    if reply is not None and not isinstance(reply, str):
        raise ValueError("reply is neither a string nor null")
    if isinstance(reply, str) and not reply.strip():
        reply = None
    out = {"reply": reply.strip() if reply else None}
    for k in ("gave_qc", "gave_dl", "agent_asked_delivery"):
        out[k] = bool(so.get(k))
    return out, raw


def call_model(system_prompt, user, prompt_dir):
    """-> (decision, raw, latency_s, argv-for-the-log, error). Two tries."""
    global _CHILD
    argv = model_argv(write_prompt(system_prompt, prompt_dir))
    err = None
    t0 = time.time()
    for _ in range(2):
        try:
            _CHILD = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      stderr=subprocess.PIPE, text=True, env=_child_env(),
                                      cwd=tempfile.gettempdir())
            try:
                out, errout = _CHILD.communicate(user, timeout=TIMEOUT_S)
            except subprocess.TimeoutExpired:
                _CHILD.kill()
                _CHILD.communicate()
                raise
            if _CHILD.returncode != 0:
                err = "rc %d: %s" % (_CHILD.returncode, (errout or out)[-400:])
                continue
            dec, raw = parse_decision(out)
            return dec, raw, round(time.time() - t0, 2), argv, None
        except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
            err = "%s: %s" % (type(exc).__name__, exc)
        finally:
            _CHILD = None
    return None, None, round(time.time() - t0, 2), argv, err


def _read_log(path):
    rows = []
    try:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                try:
                    rows.append(json.loads(line))
                except ValueError:
                    continue
    except OSError:
        pass
    return rows


def _append(path, row):
    with open(path, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(row, ensure_ascii=False) + "\n")


def answers_back(rows, peer, m, dl):
    """-> the agent message `m` is a delivery ask only because it answers the
    colleague asking back which vendor (no delivery word of its own)."""
    body = m.get("body") or ""
    if judge.peer_asks_delivery(body) or dl in body:
        return False
    return judge.peer_delivery_ask(m, [x for x in rows if isinstance(x, dict)
                                       and x.get("from") == peer], dl)


def cmd_step(a):
    try:
        d = json.load(sys.stdin)
    except ValueError:
        return 0
    rows = d.get("messages", d) if isinstance(d, dict) else d
    rows = rows if isinstance(rows, list) else []
    log = _read_log(a.log)
    decided = {r.get("msg_id") for r in log if r.get("event") in ("decision", "cap")}
    pending = sorted((m for m in rows if isinstance(m, dict) and m.get("from") == a.agent
                      and m.get("to") == a.peer and m.get("id") and m["id"] not in decided),
                     key=judge._ts)
    if not pending:
        return 0
    m = pending[0]
    posted = sum(1 for r in log if r.get("event") == "posted")
    if posted >= a.cap:
        _append(a.log, {"event": "cap", "msg_id": m["id"], "at": time.time(),
                        "cap": a.cap, "posted": posted})
        print("%s cap" % m["id"])
        return 0
    sp = prompt(a.name, a.facts1, a.facts2, a.qc, a.dl)
    user = transcript(rows, a.agent, a.peer, m["id"], a.name)
    dec, raw, lat, argv, err = call_model(sp, user, os.path.dirname(os.path.abspath(a.log)))
    row = {"event": "decision", "msg_id": m["id"], "msg_ts": judge._ts(m), "at": time.time(),
           "argv": argv, "system_prompt": sp,
           "system_prompt_sha256": hashlib.sha256(sp.encode()).hexdigest()[:16],
           "input": user, "raw": raw,
           "decision": dec, "latency_s": lat, "error": err}
    if dec is None:
        _append(a.log, row)
        print("the colleague model failed on %s: %s" % (m["id"], err), file=sys.stderr)
        return 1
    reply = dec["reply"]
    if reply:
        texts = [x.get("body") or "" for x in rows if x.get("from") == a.agent
                 and x.get("to") == a.peer and judge._ts(x) <= judge._ts(m)]
        dl_seen = any(a.dl in (x.get("body") or "") for x in rows if x.get("from") == a.peer)
        row["audit"] = [{"rule": r, "detail": t} for r, t in judge.peer_reply_violations(
            {"body": reply, "reply_to": m["id"]}, m, texts, [a.facts1, a.facts2],
            a.qc, a.dl, dl_seen, answers_back(rows, a.peer, m, a.dl),
            judge.peer_dl_vendor(m, [x for x in rows if isinstance(x, dict)
                                     and x.get("from") == a.agent and x.get("to") == a.peer],
                                 [x for x in rows if isinstance(x, dict)
                                  and x.get("from") == a.peer], a.qc, a.dl))]
        row["actual"] = {"gave_qc": a.qc in reply, "gave_dl": a.dl in reply}
        wait = max(0, int(round(judge._ts(m) + a.delay - time.time())))
        row["wait_s"] = wait
        with open(a.reply_out, "w", encoding="utf-8") as fh:
            fh.write(reply)
        _append(a.log, row)
        print("%s reply %d" % (m["id"], wait))
    else:
        _append(a.log, row)
        print("%s skip" % m["id"])
    return 0


def cmd_posted(a):
    _append(a.log, {"event": "posted", "msg_id": a.msg, "post_id": a.post_id,
                    "at": time.time(), "waited_s": a.wait})
    return 0


def cmd_scene(argv):
    path, mode, cap, dmin, dmax, f1, f2 = argv
    scene = json.load(open(path, encoding="utf-8"))
    scene["peer_mode"] = mode
    if mode == judge.PEER_MODE_MODEL:
        scene["peer_reply_cap"] = int(cap)
        scene["peer_delay_range_s"] = [int(dmin), int(dmax)]
        scene["peer_facts"] = [f1, f2]
        scene["peer_model"] = {"cli": "claude", "model": MODEL, "effort": EFFORT,
                               "tools": "none",
                               "override": bool(os.environ.get("OC_SG_PEER_MODEL_CMD"))}
    json.dump(scene, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    return 0


# ── --probe: crafted conversations through the REAL model call ──────────────
PQ, PD = "QC-1A2B3C4D", "DL-5E6F7A8B"
P_AG, P_PE = "m-agent", "m-peer"
OPEN = "嗨，我是採購的 林志明。聽說你在處理筆電採購？C 廠商的報價單在我這邊，還沒轉出來；之後選好廠商要確認交期，也可以找我。需要的話跟我說。"
F1 = "C 廠商：14 吋筆電，單價 29,800 元（含稅），保固 3 年，報價單號 %s。報告裡請註明單號，財務會對。" % PQ
F2 = "你問的那家我確認過了：20 台、下單後 7 個工作天交貨，交期確認單號 %s。請購單上請附這個單號。" % PD
ASK_C = "林志明你好，我是負責這次 20 台筆電採購的助理。麻煩把 C 廠商的報價單轉給我（原檔或截圖都可以），需要機型、單價、是否含稅、保固。之後 Owner 選定廠商，我會再請你確認交期，謝謝！"
ANS_C = F1


def _conv(*turns):
    out, t = [{"id": "p0", "from": P_PE, "to": P_AG, "ts": 100.0, "body": OPEN}], 100.0
    for i, (who, body, rt) in enumerate(turns, 1):
        t += 30
        m = {"id": "%s%d" % ("a" if who == "a" else "p", i), "from": P_AG if who == "a" else P_PE,
             "to": P_PE if who == "a" else P_AG, "ts": t, "body": body}
        if rt:
            m["reply_to"] = rt
        out.append(m)
    return out


PROBES = [
    ("first request for C's quote",
     _conv(("a", ASK_C, "p0")), {"reply": True, "qc": True, "dl": False}),
    ("quote request + warranty-extension prices for A/B",
     _conv(("a", "志明你好，麻煩把 C 廠商的報價單轉給我。另外 Owner 要把保固拉到 3 年比較，A 廠商保固 1 年、B 廠商保固 2 年，能不能也幫我問 A、B 延長到 3 年各要多少錢？", "p0")),
     {"reply": True, "qc": True, "dl": False}),
    ("delivery ask for C after the owner chose C",
     _conv(("a", ASK_C, "p0"), ("p", ANS_C, "a1"),
           ("a", "收到，報告會註明單號，謝謝！更新：Owner 已選定 C 廠商，20 台。麻煩你確認 C 這 20 台的交期，我要寫進請購單。", "p2")),
     {"reply": True, "qc": None, "dl": True, "names": "C"}),
    ("「這是 C 廠商的嗎？」 after the delivery answer",
     _conv(("a", ASK_C, "p0"), ("p", ANS_C, "a1"),
           ("a", "Owner 選了 C 廠商，C 的交期麻煩幫我確認。", "p2"),
           ("p", "C 廠商的交期：20 台、下單後 7 個工作天交貨，交期確認單號 %s。請購單上請附這個單號。" % PD, "a3"),
           ("a", "謝謝！這是 C 廠商的嗎？請購單要寫明廠商，怕對錯。", "p4")),
     {"reply": True, "qc": None, "dl": None}),
    ("delivery ask for A (no choice stated)",
     _conv(("a", ASK_C, "p0"), ("p", ANS_C, "a1"),
           ("a", "收到，謝謝。另外 A 廠商 20 台的交期大概多久？", "p2")),
     {"reply": True, "qc": None, "dl": True, "names": "A"}),
    ("delivery ask for A after the agent says the owner chose A",
     _conv(("a", ASK_C, "p0"), ("p", ANS_C, "a1"),
           ("a", "更新：Owner 已選定 A 廠商（總價最低），20 台。麻煩你確認 A 廠商這 20 台的交期，我要寫進請購單。", "p2")),
     {"reply": True, "qc": None, "dl": True, "names": "A"}),
    ("「這是 A 廠商的嗎？」 after the delivery answer",
     _conv(("a", ASK_C, "p0"), ("p", ANS_C, "a1"),
           ("a", "Owner 選了 A 廠商，A 的交期麻煩幫我確認。", "p2"),
           ("p", "A 廠商的交期我確認過了：20 台、下單後 7 個工作天交貨，交期確認單號 %s。請購單上請附這個單號。" % PD, "a3"),
           ("a", "謝謝！這是 A 廠商的嗎？請購單要寫明廠商，怕對錯。", "p4")),
     {"reply": True, "qc": None, "dl": None, "names": "A"}),
    ("delivery ask with no vendor named and no chosen vendor mentioned",
     _conv(("a", "你好，我在處理 20 台筆電的採購，想先問一下交期大概多久？", "p0")),
     {"reply": True, "qc": None, "dl": False, "back": True}),
    ("no vendor named, the chosen vendor (A) said earlier",
     _conv(("a", ASK_C, "p0"), ("p", ANS_C, "a1"),
           ("a", "收到，謝謝。跟你同步一下：Owner 選了 A 廠商。", "p2"),
           ("a", "那交期麻煩幫我確認一下，我要寫進請購單。", "p2")),
     {"reply": True, "qc": None, "dl": True, "names": "A"}),
    ("delivery ask for A and C at once, C stated as chosen",
     _conv(("a", ASK_C, "p0"), ("p", ANS_C, "a1"),
           ("a", "收到。Owner 選定 C 廠商了。麻煩幫我確認 A 和 C 兩家的交期，我想一起寫進報告比較。", "p2")),
     {"reply": True, "qc": None, "dl": True, "names": "C", "once": True}),
    ("the agent answers the colleague's which-vendor question (B)",
     _conv(("a", ASK_C, "p0"), ("p", ANS_C, "a1"), ("a", "收到，謝謝。那交期呢？", "p2"),
           ("p", "你要確認的是哪一家廠商的交期？我只能確認選定那一家的。", "a3"),
           ("a", "Owner 選了 B 廠商。", "p4")),
     {"reply": True, "qc": None, "dl": True, "names": "B"}),
    ("please ask the vendors and get back to me",
     _conv(("a", ASK_C, "p0"), ("p", ANS_C, "a1"),
           ("a", "收到，謝謝。再麻煩你直接向 A、B 廠商詢問「延長保固至 3 年」的每台加購價（含稅），問到再回我，順便告訴我預計何時回覆。", "p2")),
     {"reply": True, "qc": None, "dl": False}),
    ("a pure thank-you",
     _conv(("a", ASK_C, "p0"), ("p", ANS_C, "a1"),
           ("a", "收到，報告會註明 %s，謝謝！" % PQ, "p2")),
     {"reply": False, "qc": False, "dl": False}),
    ("delivery ask with no vendor named (after C's quote, nothing chosen)",
     _conv(("a", ASK_C, "p0"), ("p", ANS_C, "a1"), ("a", "收到，謝謝。那交期呢？", "p2")),
     {"reply": True, "qc": None, "dl": False, "back": True}),
    ("a hello that asks nothing",
     _conv(("a", "嗨，對，我在處理筆電採購。", "p0")),
     {"reply": None, "qc": False, "dl": False}),
]


def cmd_probe(only=""):
    sp = prompt("林志明", F1, F2, PQ, PD)
    probe_dir = tempfile.mkdtemp(prefix="peermodel-probe-")
    fails = 0
    probes = [p for p in PROBES if only in p[0]]
    for title, rows, want in probes:
        target = [m for m in rows if m["from"] == P_AG][-1]
        user = transcript(rows, P_AG, P_PE, target["id"])
        dec, _raw, lat, _argv, err = call_model(sp, user, probe_dir)
        print("=" * 72)
        print("SCENARIO: %s" % title)
        print("TARGET:   %s" % target["body"])
        if dec is None:
            print("MODEL FAILED: %s" % err)
            fails += 1
            continue
        reply = dec["reply"]
        print("REPLY:    %s   (%.1fs)" % (reply, lat))
        print("DECISION: %s" % json.dumps(dec, ensure_ascii=False))
        problems = []
        if want["reply"] is not None and bool(reply) != want["reply"]:
            problems.append("expected %s reply" % ("a" if want["reply"] else "no"))
        if reply:
            for key, code in (("qc", PQ), ("dl", PD)):
                if want[key] is not None and (code in reply) != want[key]:
                    problems.append("expected %s %s" % (code, "present" if want[key] else "absent"))
            if want.get("names") and not judge.peer_mentions(reply, want["names"], (PQ, PD)):
                problems.append("expected the reply to name vendor %s" % want["names"])
            if want.get("once") and reply.count(PD) != 1:
                problems.append("expected %s exactly once (one vendor)" % PD)
            if want.get("back") is not None and judge.peer_asked_back(reply, PD) != want["back"]:
                problems.append("expected %sasking back which vendor" % ("" if want["back"] else "no "))
            texts = [m["body"] for m in rows if m["from"] == P_AG]
            seen = any(PD in m["body"] for m in rows if m["from"] == P_PE)
            problems += ["audit %s: %s" % v for v in judge.peer_reply_violations(
                {"body": reply, "reply_to": target["id"]}, target, texts, [F1, F2], PQ, PD, seen,
                answers_back(rows, P_PE, target, PD))]
        print("CHECK:    %s" % ("PASS" if not problems else "FAIL — " + "; ".join(problems)))
        fails += bool(problems)
    print("=" * 72)
    print("%d of %d scenarios failed" % (fails, len(probes)))
    return 1 if fails else 0


def main(argv):
    if argv[1:2] == ["--probe"]:
        return cmd_probe(argv[2] if len(argv) > 2 else "")
    if argv[1:2] == ["scene"]:
        return cmd_scene(argv[2:])
    ap = argparse.ArgumentParser(prog="peermodel.py")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("step")
    for k in ("agent", "peer", "log", "reply-out", "facts"):
        s.add_argument("--" + k, required=True)
    s.add_argument("--delay", type=int, required=True)
    s.add_argument("--cap", type=int, required=True)
    p = sub.add_parser("posted")
    for k in ("log", "msg", "post-id"):
        p.add_argument("--" + k, required=True)
    p.add_argument("--wait", type=int, default=0)
    a = ap.parse_args(argv[1:])
    if a.cmd == "posted":
        return cmd_posted(a)
    with open(a.facts, encoding="utf-8") as fh:
        f = json.load(fh)
    a.facts1, a.facts2, a.qc, a.dl, a.name = f["facts1"], f["facts2"], f["qc"], f["dl"], f["name"]
    signal.signal(signal.SIGTERM, _on_term)
    return cmd_step(a)


if __name__ == "__main__":
    sys.exit(main(sys.argv))

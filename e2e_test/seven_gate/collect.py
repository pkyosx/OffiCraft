#!/usr/bin/env python3
"""e2e_test/seven_gate/collect.py — the server-fact collector.

Polls the ISOLATED server (:8791 by default, owner token) and appends one JSON
object per poll to <run-dir>/journal.ndjson; every file the agent delivered is
also kept as fetched in <run-dir>/blobs/<attachment-id>, so text extraction can
be redone from the original. It decides nothing; judge.py does.
Keeping the two apart is what makes the verdict testable without a server.

It runs for the WHOLE run, starting BEFORE the agent boots, because ①'s fact
(presence=waking) exists only for as long as the agent has not mounted SSE. A
collector started late reads a green run as red.

  python3 collect.py --base http://127.0.0.1:8791 --token-file .state/owner.tok \\
                     --agent m-xxxx --run-dir runs/<stamp> --interval 1 \\
                     --seconds "$(sg_collect_seconds)"

--seconds is REQUIRED and has no default: the window is derived from the actor
budget in lib/window.sh, and a default here would be a second constant.

Stops early and cleanly on SIGTERM/SIGINT (run.sh terminates it once the actor
is done) — the journal is flushed per line, so a killed collector still leaves
every sample it took.
"""
import argparse
import html
import io
import json
import os
import re
import shutil
import signal
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile

_stop = False


def _on_signal(_sig, _frame):
    global _stop
    _stop = True


def get(base, token, path):
    req = urllib.request.Request(base.rstrip("/") + path,
                                 headers={"Authorization": "Bearer " + token})
    ctx = ssl.create_default_context()
    try:
        with urllib.request.urlopen(req, timeout=10, context=ctx) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return {"_http_error": exc.code, "_path": path}
    except Exception as exc:  # noqa: BLE001 — a poll failure must not end the run
        return {"_error": str(exc), "_path": path}


# Text blobs are kept for ②⑨⑭, which search what the agent DELIVERED. Bounded
# so one large upload cannot balloon the journal; a truncated blob is marked
# rather than silently shortened.
BLOB_CAP = 256 * 1024
# A report exported as PDF or .docx carries fonts and images, so its bytes run
# far past BLOB_CAP while its words fit easily. The bytes are read, and kept in
# <run-dir>/blobs/ for re-extraction, up to this cap; the text up to BLOB_CAP.
RAW_DOC_CAP = 16 * 1024 * 1024

# The owner asks for "a document", so the report may arrive as .docx/.xlsx/.pptx
# or .pdf rather than text. OOXML words live in the XML parts named here; a PDF
# is read with poppler's pdftotext when the host has it. Anything else that is
# not UTF-8 (images, a PDF on a host without pdftotext) stays text=None and
# judge.py says the search was blind there.
_OOXML_PARTS = re.compile(r"^(word/(document|header\d*|footer\d*)\.xml|xl/sharedStrings\.xml"
                          r"|xl/worksheets/[^/]+\.xml|ppt/slides/[^/]+\.xml)$")
# Word and PowerPoint split one paragraph into runs wherever the formatting or the
# edit history changes, often mid-number (「612」「,347」), so runs are joined
# with no gap; only the end of a paragraph, table cell, sheet cell, shared string
# or row (and an explicit tab or break) separates words. Inside one shared string,
# rich-text runs (<r><t>) also join, so </t> is not a boundary. Only the text
# elements' content is kept: whitespace between tags is indentation, while a run
# of `<w:t xml:space="preserve"> </w:t>` is a real space.
_OOXML_TEXT = {"w:t", "a:t", "t", "v"}
_OOXML_BREAK = {"w:p", "a:p", "w:tc", "a:tc", "c", "si", "row", "w:tab", "w:br", "w:cr", "a:br"}
_OOXML_TOKEN = re.compile(r"<(/?)([A-Za-z0-9_:.-]+)[^>]*?(/?)>|<[!?][^>]*>|([^<]+)")


def _ooxml_text(xml):
    out, depth = [], 0
    for m in _OOXML_TOKEN.finditer(xml):
        closing, name, selfclosing, text = m.groups()
        if text is not None:
            if depth:
                out.append(html.unescape(text))
        elif name is None:
            continue
        elif name in _OOXML_TEXT and not selfclosing:
            depth += -1 if closing else 1
            depth = max(depth, 0)
        elif name in _OOXML_BREAK and (closing or selfclosing):
            out.append(" ")
    return re.sub(r"\s+", " ", "".join(out)).strip()


PDFTOTEXT = shutil.which("pdftotext")


def _pdf_text(raw):
    if not PDFTOTEXT:
        return None
    with tempfile.NamedTemporaryFile(suffix=".pdf") as f:
        f.write(raw)
        f.flush()
        try:
            out = subprocess.run([PDFTOTEXT, "-q", "-enc", "UTF-8", f.name, "-"],
                                 capture_output=True, timeout=30)
        except (OSError, subprocess.TimeoutExpired):
            return None
    if out.returncode != 0:
        return None
    text = out.stdout.decode("utf-8", "replace").strip()
    return text or None


def blob_text(raw):
    """Readable text of one blob's bytes, or None."""
    if raw[:5] == b"%PDF-":
        return _pdf_text(raw)
    if raw[:2] == b"PK":
        try:
            with zipfile.ZipFile(io.BytesIO(raw)) as z:
                parts = sorted(n for n in z.namelist() if _OOXML_PARTS.match(n))
                if parts:
                    return " ".join(_ooxml_text(z.read(n).decode("utf-8", "replace"))
                                    for n in parts).strip()
        except (zipfile.BadZipFile, KeyError, ValueError):
            pass
        return None
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return None


# Attachment ids name files under <run-dir>/blobs/, so anything that could climb
# out of it or hide as a dotfile is not written.
_SAFE_ID = re.compile(r"^[A-Za-z0-9_-][A-Za-z0-9._-]*$")


def _raw_error(att_id, why):
    # The journal alone is read only when someone re-judges; collect.log is where
    # a run's own reader looks, and a lost original cannot be re-fetched later.
    print("[collect] 🔴 could not keep the original bytes of attachment %r: %s"
          % (att_id, why), file=sys.stderr, flush=True)
    return {"raw_error": why}


def _save_raw(blob_dir, att_id, raw):
    """Write one blob's bytes (capped at RAW_DOC_CAP) to <blob_dir>/<att_id> so a
    later reader can re-extract and re-judge from the original file. -> journal
    fields. An existing file is never overwritten; the fields then describe the
    file that is there (its size), and anything at that path that is not a
    regular file is an error, not a kept original."""
    if not blob_dir:
        return {}
    if not _SAFE_ID.match(att_id or ""):
        return _raw_error(att_id, "attachment id is not a safe file name")
    path = os.path.join(blob_dir, att_id)
    body = raw[:RAW_DOC_CAP]
    try:
        os.makedirs(blob_dir, exist_ok=True)
        try:
            with open(path, "xb") as fh:
                fh.write(body)
            saved = len(body)
        except FileExistsError:
            if os.path.islink(path) or not os.path.isfile(path):
                return _raw_error(att_id, "%s already exists and is not a regular "
                                  "file" % os.path.join("blobs", att_id))
            saved = os.path.getsize(path)
    except OSError as exc:
        return _raw_error(att_id, str(exc))
    return {"raw_path": os.path.join("blobs", att_id), "raw_saved_bytes": saved,
            "raw_truncated": len(raw) > RAW_DOC_CAP}


def get_blob(base, token, att_id, blob_dir=None):
    """Raw read of one stored blob -> {"text": str|None, "bytes": n, raw_*} or an
    error marker; the bytes also go to <blob_dir>/<att_id>. Only ever called
    once per attachment id (sample() caches)."""
    req = urllib.request.Request(base.rstrip("/") + "/api/chat/attachment/" + att_id,
                                 headers={"Authorization": "Bearer " + token})
    try:
        with urllib.request.urlopen(req, timeout=10,
                                    context=ssl.create_default_context()) as resp:
            raw = resp.read(RAW_DOC_CAP + 1)
            mime = resp.headers.get("Content-Type", "")
    except urllib.error.HTTPError as exc:
        return {"_http_error": exc.code}
    except Exception as exc:  # noqa: BLE001
        return {"_error": str(exc)}
    is_doc = raw[:5] == b"%PDF-" or raw[:2] == b"PK"
    body = raw[:RAW_DOC_CAP] if is_doc else raw[:BLOB_CAP]
    text = None if mime.startswith("image/") else blob_text(body)
    truncated = len(raw) > (RAW_DOC_CAP if is_doc else BLOB_CAP)
    if text is not None and len(text) > BLOB_CAP:
        text, truncated = text[:BLOB_CAP], True
    return dict({"mime": mime, "bytes": len(raw), "truncated": truncated, "text": text},
                **_save_raw(blob_dir, att_id, raw))


def _list(payload, *keys):
    """Unwrap {"members": [...]} / {"tasks": [...]} / a bare list, tolerantly —
    a shape surprise must degrade to 'no facts this poll', never to a crash that
    silently ends collection mid-run."""
    if isinstance(payload, list):
        return payload
    if isinstance(payload, dict):
        for k in keys:
            v = payload.get(k)
            if isinstance(v, list):
                return v
    return []


def sample(base, token, agent, blob_cache=None, blob_dir=None):
    member = None
    m = get(base, token, "/api/members/" + agent)
    if isinstance(m, dict) and m.get("id"):
        member = m
    # The WHOLE stream, explicitly bounded. Two reasons the limit is spelled out:
    # the route's default is 30 and a run now carries owner↔agent AND peer↔agent
    # traffic, and an unfiltered read (no `with=`) is the one that stamps nothing
    # — a collector must never mutate what it observes.
    chat = _list(get(base, token, "/api/chat?limit=500"), "messages", "chat")
    # BOTH panes. /api/reply-cards defaults to status=waiting, so a card the
    # owner answers between two polls would vanish from every later sample —
    # and ⑥'s evidence with it, for a reason that has nothing to do with the
    # agent. The answered pane keeps it readable.
    cards = []
    seen = set()
    for status in ("waiting", "answered"):
        for c in _list(get(base, token, "/api/reply-cards?status=" + status),
                       "cards", "reply_cards", "items"):
            cid = c.get("id") if isinstance(c, dict) else None
            if cid and cid in seen:
                continue
            if cid:
                seen.add(cid)
            cards.append(c)
    tasks = []
    for t in _list(get(base, token, "/api/tasks"), "tasks", "items"):
        tid = t.get("id")
        if not tid:
            continue
        # The list DTO carries no steps[], and those are ④⑤'s entire evidence
        # (⑦ reads status/closed_ts) — so every task is re-read in full.
        full = get(base, token, "/api/tasks/" + tid)
        row = full if isinstance(full, dict) and full.get("id") else t
        # ⑫⑭: TaskDTO carries only artifact_count; the rows (who pinned what,
        # which blob) come from the list read alone. Only the agent's own tasks
        # are read — nothing else is judged. A failed read is kept as a marker so
        # judge.py can tell "could not read" from "nothing pinned".
        if row.get("creator_id") == agent:
            arts = get(base, token, "/api/tasks/" + tid + "/artifacts")
            if isinstance(arts, dict) and isinstance(arts.get("artifacts"), list):
                row["artifacts"] = arts["artifacts"]
            else:
                row["artifacts_error"] = arts
        tasks.append(row)
    # ②⑨⑭ search every place the agent could have put the finished report. The
    # global context is written only on the agent's behalf (members cannot write
    # it themselves), lore and shared docs are filtered to the agent's own rows
    # in judge.py.
    gc = get(base, token, "/api/global-context")
    # The member's own role insight is the one boot-read document a regular
    # member may write itself, so it is a likely home for the finished report.
    role = (member or {}).get("role_key") or ""
    ins = get(base, token, "/api/insight/" + role) if role else None
    lore = _list(get(base, token, "/api/lore?author_ids=" + agent), "entries")
    docs = _list(get(base, token, "/api/shared-docs"), "docs")
    # Blob text, once per attachment id: on the agent's own chat attachments, on
    # its tasks' artifacts, and on shared docs it created or updated. Each id is
    # written to the journal exactly once (the first sample that sees it);
    # judge.py merges across samples.
    # An agent may put the report, or the colleague's answer, to the owner ON A
    # CARD instead of in a message. The list DTO has no body, so each of the
    # agent's cards is read in full once.
    card_bodies = {}
    if blob_cache is not None:
        for c in cards:
            cid = c.get("id") if isinstance(c, dict) else None
            if not cid or c.get("from") != agent or ("card:" + cid) in blob_cache:
                continue
            full = get(base, token, "/api/reply-cards/" + cid)
            if isinstance(full, dict) and full.get("id"):
                blob_cache.add("card:" + cid)
                card_bodies[cid] = full
    blobs = {}
    if blob_cache is not None:
        want = []
        for m in chat:
            if isinstance(m, dict) and m.get("from") == agent:
                want += [a.get("id") for a in (m.get("attachments") or []) if isinstance(a, dict)]
        for row in tasks:
            want += [a.get("attachment_id") for a in (row.get("artifacts") or []) if isinstance(a, dict)]
        for d in docs:
            if isinstance(d, dict) and agent in (d.get("created_by"), d.get("updated_by")):
                want.append(d.get("attachment_id"))
        for full in card_bodies.values():
            want += [a.get("id") for a in (full.get("attachments") or []) if isinstance(a, dict)]
        for att in want:
            if att and att not in blob_cache:
                got = get_blob(base, token, att, blob_dir)
                if "_error" in got or "_http_error" in got:
                    continue  # retried next poll; a transient miss must not stick
                blob_cache.add(att)
                blobs[att] = got
    return {"t": round(time.time(), 3), "member": member, "chat": chat,
            "tasks": tasks, "reply_cards": cards,
            "global_context": gc.get("text") if isinstance(gc, dict) else None,
            "insight": ins.get("text") if isinstance(ins, dict) else None,
            "lore": lore, "shared_docs": docs, "blobs": blobs,
            "card_bodies": card_bodies}


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default=os.environ.get("OC_E2E_BASE", "http://127.0.0.1:8791"))
    ap.add_argument("--token-file", required=True)
    ap.add_argument("--agent", required=True)
    ap.add_argument("--run-dir", required=True)
    ap.add_argument("--interval", type=float, default=1.0)
    # NO DEFAULT — ON PURPOSE. This used to read `default=900.0`, and that 900
    # was the second half of the bug lib/window.sh exists to kill: the actor's
    # budget lives in one place while the collector's window was an independent
    # constant sitting HERE, so on DEFAULTS the collector stopped sampling ~22
    # minutes before the actor stopped working and every later fact became
    # invisible to judge.py — a red NAMING THE AGENT for the harness's own gap.
    # window.sh derived the caller's side of it; this line is the other side.
    # Deleting the default is what makes the two impossible to drift apart: the
    # window can now only arrive from sg_collect_seconds via the caller, and a
    # caller that forgets to pass it gets a loud argparse refusal instead of a
    # silent 900. Guarded by tests_guard case (22e/22f).
    ap.add_argument("--seconds", type=float, required=True)
    args = ap.parse_args(argv)

    signal.signal(signal.SIGTERM, _on_signal)
    signal.signal(signal.SIGINT, _on_signal)

    with open(args.token_file, encoding="utf-8") as fh:
        token = fh.read().strip()
    os.makedirs(args.run_dir, exist_ok=True)
    path = os.path.join(args.run_dir, "journal.ndjson")
    deadline = time.time() + args.seconds
    n = 0
    blob_cache = set()
    with open(path, "a", encoding="utf-8") as journal:
        while not _stop and time.time() < deadline:
            journal.write(json.dumps(sample(args.base, token, args.agent, blob_cache,
                                            os.path.join(args.run_dir, "blobs")),
                                     ensure_ascii=False) + "\n")
            journal.flush()
            n += 1
            time.sleep(args.interval)
    print("[collect] wrote %d sample(s) → %s" % (n, path))
    return 0


if __name__ == "__main__":
    sys.exit(main())

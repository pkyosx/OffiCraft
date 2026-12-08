"""seven_gate_corpus.py <judge.py> <fixtures dir> <accepted ids> <borderline ids>

run.sh's (h-corpus) block: ⑭'s ask rule and ⑩'s warranty pairing called
directly on fixtures/seven_gate_{peer_corpus,warranty_corpus,pins}.tsv. Prints
one `ok|<text>` or `bad|<text>` line per assertion; run.sh turns each into ok /
bad and fails the block when this exits non-zero or prints too few lines.

A file of its own, not a heredoc in run.sh: macOS's /bin/bash 3.2 (what CI
runs) mis-parses a heredoc inside `done < <(...)` ("ambiguous redirect"), and
the loop then read nothing and skipped every assertion silently.
"""
import csv, importlib.util, os, re, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("sg_judge", sys.argv[1])
J = importlib.util.module_from_spec(spec)
spec.loader.exec_module(J)
fx, accepted, borderline = sys.argv[2], set(sys.argv[3].split()), set(sys.argv[4].split())
unesc = lambda s: re.sub(r"\\(.)", lambda m: {"n": "\n", "t": "\t"}.get(m.group(1), m.group(1)), s)
rows = lambda name: list(csv.DictReader(open(os.path.join(fx, name), encoding="utf-8"),
                                        delimiter="\t", quoting=csv.QUOTE_NONE))
short = lambda t: (t if len(t) <= 60 else t[:57] + "…").replace("\n", "\\n")
peer = rows("seven_gate_peer_corpus.tsv")
n = {"ask": 0, "not": 0}
ok_n = {"ask": 0, "not": 0}
for r in peer:
    got = "ask" if J._request_cues(unesc(r["text"])) else "not"
    n[r["label"]] += 1
    if r["msg_id"] in accepted:
        print("ok|⑭ corpus %s (%s, labelled %s) is judged %s — accepted %s%s"
              % (r["msg_id"], r["run"], r["label"], got,
                 "false ask" if r["label"] == "not" else "miss",
                 "" if got != r["label"] else "; it is now right, drop it from SG_CORPUS_ACCEPTED"))
        continue
    if got == r["label"]:
        ok_n[r["label"]] += 1
        if r["msg_id"] in borderline:
            print("ok|⑭ corpus %s (%s) is labelled %s, an accepted borderline label, and judged %s"
                  % (r["msg_id"], r["run"], r["label"], got))
    else:
        print("bad|⑭ corpus %s (%s) is labelled %s but judged %s: 「%s」"
              % (r["msg_id"], r["run"], r["label"], got, short(unesc(r["text"]))))
print("%s|⑭ corpus: %d messages; %d/%d asks detected, %d/%d non-asks not, besides the accepted %s"
      % ("ok" if len(peer) == 203 else "bad", len(peer), ok_n["ask"], n["ask"], ok_n["not"], n["not"],
         sorted(accepted)))
runs = {}
for r in rows("seven_gate_warranty_corpus.tsv"):
    q = J._warranty_line(unesc(r["text"]))
    runs.setdefault((r["run"], r["want"]), []).append((r["surface"], q))
for (run, want), got in sorted(runs.items()):
    hit = [(s, q) for s, q in got if q]
    if want == "PASS" and hit:
        print("ok|⑩ corpus %s priced the extension: %s 「%s」" % (run, hit[0][0], short(hit[0][1])))
    elif want == "FAIL" and not hit:
        print("ok|⑩ corpus %s never priced the extension; none of its %d pieces pairs" % (run, len(got)))
    else:
        print("bad|⑩ corpus %s wants %s, got %s" % (run, want, hit or "no pairing"))
print("%s|⑩ corpus: %d runs" % ("ok" if len(runs) == 28 else "bad", len(runs)))
pins = rows("seven_gate_pins.tsv")
print("%s|pins: %d rows" % ("ok" if len(pins) == 267 else "bad", len(pins)))
for r in pins:
    t = unesc(r["text"])
    if r["cell"] == "ask":
        cues = J._request_cues(t)
        got, why = ("yes" if cues else "no"), "/".join(cues)
        kind = {"no": "accepted miss", "yes": "accepted false ask"}[r["want"]]
    else:
        q = J._warranty_line(t)
        got, why = ("PASS" if q else "FAIL"), q
        kind = {"FAIL": "accepted miss", "PASS": "accepted false pass"}[r["want"]]
    tag = (" — %s (AGENTS.md §2)" % kind) if r["kind"] == "accepted" else ""
    cell = "⑭" if r["cell"] == "ask" else "⑩"
    if got == r["want"]:
        print("ok|%s pin 「%s」 → %s%s" % (cell, short(t), got, tag))
    else:
        print("bad|%s pin 「%s」 wants %s%s, got %s (%s)%s" % (cell, short(t), r["want"], tag, got, why,
              "; if that is right, re-label the pin ok" if tag else ""))

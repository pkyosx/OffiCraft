#!/usr/bin/env python3
"""e2e_test/seven_gate/lib/scenetext.py — pull one verbatim section out of
scene_text.md and fill its {PLACEHOLDERS}.

  python3 scenetext.py <scene_text.md> <section> [NAME=value …]

Prints the section body (inner whitespace untouched, outer blank lines
stripped). rc 1 — and nothing on stdout — when the section is missing or empty,
or when a {PLACEHOLDER} is left unfilled: a message that reaches the agent
carrying a literal `{HANDOVER_NONCE}` is a broken plant that would read, in the
verdict, as the agent not doing its part.
"""
import re
import sys


def sections(text):
    out, cur = {}, None
    for line in text.splitlines():
        m = re.match(r"^## (.+?)\s*$", line)
        if m:
            cur = m.group(1)
            out[cur] = []
        elif cur is not None:
            out[cur].append(line)
    return {k: "\n".join(v).strip("\n").strip() for k, v in out.items()}


def main(argv):
    if len(argv) < 3:
        print("usage: scenetext.py <file> <section> [NAME=value …]", file=sys.stderr)
        return 2
    with open(argv[1], encoding="utf-8") as fh:
        secs = sections(fh.read())
    body = secs.get(argv[2], "")
    if not body:
        print("[scenetext] FATAL: no section '## %s' (or it is empty) in %s"
              % (argv[2], argv[1]), file=sys.stderr)
        return 1
    for kv in argv[3:]:
        name, _, value = kv.partition("=")
        body = body.replace("{" + name + "}", value)
    left = re.findall(r"\{[A-Z_]+\}", body)
    if left:
        print("[scenetext] FATAL: section '%s' still carries %s after filling"
              % (argv[2], ", ".join(sorted(set(left)))), file=sys.stderr)
        return 1
    sys.stdout.write(body)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

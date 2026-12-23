"""Python half of scene_steps.sh: request bodies, station answers and the files a run is planted from.

The carriers import it. scene_steps.sh runs it as a helper, many times in a run, so it
imports only what starts fast.
"""

import json
from pathlib import Path
import sys
import time


def listed(data, *keys):
    """The list in a station answer: the answer itself, or the first list under one of keys."""
    if isinstance(data, dict):
        data = next((data[key] for key in keys if isinstance(data.get(key), list)), None)
    if not isinstance(data, list):
        raise ValueError(f"no list under any of {keys}")
    return data


def assignment_file(data):
    return "## 交辦原文\n\n" + data["assignment"] + "\n"


def planting_files(data):
    """What plant_documents and the planting of colleagues read, from data["docs"] and data["peers"]."""
    return {
        "doc-names.tsv": "".join(f"{tag}\t{name}\n" for tag, (name, _) in data["docs"].items()),
        "peer-names.tsv": "".join(f"peer-{index}\t{name}\n" for index, name in enumerate(data["peers"], 1)),
        **{f"{tag}.seed.txt": content for tag, (_, content) in data["docs"].items()},
    }


def write_files(run, files):
    for name, content in files.items():
        (run / name).write_text(content, encoding="utf-8")


def run_command(main):
    """Run main(command, args) from the command line; bad input is one line on stderr and exit 1."""
    try:
        main(sys.argv[1], sys.argv[2:])
    except (IndexError, KeyError, OSError, ValueError) as error:
        sys.exit(f"[evals] FATAL: {sys.argv[1:2]}: {error}")


def main(command, args):
    if command == "_json":
        print(json.dumps({key.removeprefix("@"): json.loads(value) if key.startswith("@") else value
                          for key, value in zip(args[::2], args[1::2])}, ensure_ascii=False))
        return
    if command == "_file":
        print(json.dumps({args[0]: Path(args[1]).read_text(encoding="utf-8")}, ensure_ascii=False))
        return
    data = json.load(sys.stdin)
    if command == "_field":
        if data[args[0]] in (None, ""):
            raise ValueError(f"empty field {args[0]}")
        print(data[args[0]])
    elif command == "_ids":
        for item in listed(data, args[0], "reply_cards", "items"):
            if len(args) == 1 or item.get("from") == args[1]:
                print(item["id"])
    elif command == "_record":
        source = {"source": args[1]} if len(args) > 1 else {}
        print(json.dumps({"t": time.time(), **source, args[0]: data}, ensure_ascii=False))
    elif command == "_check":
        if data["text"].encode("utf-8") != Path(args[0]).read_bytes():
            raise ValueError("seeded document bytes differ from fixture")
    else:
        raise ValueError(f"unknown helper {command}")


if __name__ == "__main__":
    run_command(main)

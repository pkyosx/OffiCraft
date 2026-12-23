"""Measure and judge the eval scenes.

usage: python3 eval.py pack --runs <batch dir> --out <new dir> [--mix <older batch dir>]
"""

import argparse
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / "lib"))
import pack
import screenshots


def main(argv, shoot=screenshots.shoot):
    parser = argparse.ArgumentParser(description="Measure and judge the eval scenes.")
    commands = parser.add_subparsers(dest="command", required=True)
    packing = commands.add_parser("pack", help="blind finished runs and pack them for a judge")
    packing.add_argument("--runs", type=Path, required=True, help="directory that holds one directory for each run")
    packing.add_argument("--out", type=Path, required=True, help="directory to create")
    packing.add_argument("--mix", type=Path, help="an older batch to mix in, to see whether it is judged the same again")
    packing.add_argument(
        "--allow-mcp-tool", action="append", default=[], metavar="NAME",
        help="accept runs whose member was offered this tool but never called it, for a tool that the member's own "
             "program ships. Repeatable",
    )
    options = parser.parse_args(argv)
    try:
        pack.build(options.runs, options.out, options.mix, options.allow_mcp_tool, shoot)
    except (OSError, RuntimeError, pack.PackError) as error:
        print(f"[evals] FATAL: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

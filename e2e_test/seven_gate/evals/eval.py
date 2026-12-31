"""Measure and judge the eval scenes: run them, pack the runs for a blind judge, sum up the verdicts.

usage: python3 eval.py run|pack|summary --help
How to use it, and what the result can and cannot say: AGENTS.md in this directory.
"""

import argparse
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / "lib"))
import batch
import pack
import runs
import screenshots
import summary

REPO = runs.EVALS.parents[2]


def parse(argv):
    parser = argparse.ArgumentParser(description="Measure and judge the eval scenes.")
    commands = parser.add_subparsers(dest="command", required=True)

    running = commands.add_parser("run", help="run scenes with real members; without OC_SG_LIVE_AGENT=1 only list them")
    running.add_argument("--scene", action="append", required=True, help="a name from scenes.json, or all. Repeatable")
    running.add_argument("--model", action="append", required=True,
                         help="a name from models.json, or <claude|codex>:<full model id>:<effort>. Repeatable")
    running.add_argument("--text", action="append", metavar="NAME=SOURCE",
                         help="a text version: a folder of seed files, or a git commit whose seeds/ to use. Files it does "
                              "not have come from seeds/. Repeatable. Default: current=seeds")
    running.add_argument("--user-additions", action="append", metavar="NAME=FILE", default=[],
                         help="the User additions of the station that runs text version NAME. Repeatable. Default: none")
    running.add_argument("--codex-config", action="append", metavar="NAME=FILE", default=[],
                         help="Codex settings (TOML) for the members that run text version NAME. Repeatable. Default: none")
    running.add_argument("--count", type=int, default=1,
                         help="runs of each combination. Runs 1 to 5 use different names and numbers, then they repeat")
    running.add_argument("--out", type=Path, required=True,
                         help="directory of the batch. The same command again continues it")

    packing = commands.add_parser("pack", help="blind finished runs and pack them for a judge")
    packing.add_argument("--runs", type=Path, required=True, help="directory that holds one directory for each run")
    packing.add_argument("--out", type=Path, required=True, help="directory to create")
    packing.add_argument("--mix", type=Path, help="an older batch to mix in, to see whether it is judged the same again")
    packing.add_argument("--hide", type=Path, metavar="FILE",
                         help="a JSON list of passages that the station shows in only one text version. They are taken out")

    summing = commands.add_parser("summary", help="check verdicts, compare two judges, or count the settled verdicts")
    summing.add_argument("--pack", type=Path, required=True, help="the --out of eval.py pack")
    judged = summing.add_mutually_exclusive_group(required=True)
    judged.add_argument("--verdicts", type=Path, help="what one judge wrote. Does not open key/")
    judged.add_argument("--settled", type=Path, help="the agreed verdicts. Opens key/ and prints the result")
    summing.add_argument("--second", type=Path, help="with --verdicts: what the other judge wrote")
    summing.add_argument("--compare", metavar="NEW,OLD", help="with --settled: two text versions to compare")

    options = parser.parse_args(argv)
    if options.command == "summary" and (options.second and not options.verdicts
                                         or options.compare and not options.settled):
        summing.error("--second goes with --verdicts, and --compare with --settled")
    return options


def main(argv, shoot=screenshots.shoot, repo=REPO):
    options = parse(argv)
    try:
        if options.command == "run":
            texts = options.text or ["current=seeds"]
            return batch.start(repo, options.scene, options.model, texts, options.count, options.out,
                               options.user_additions, options.codex_config)
        if options.command == "pack":
            pack.build(options.runs, options.out, options.mix, shoot, options.hide)
        elif options.settled:
            print(summary.settled(options.pack, options.settled, options.compare))
        else:
            print(summary.blind(options.pack, options.verdicts, options.second))
    except (OSError, RuntimeError, ValueError, batch.BatchError, pack.PackError, summary.VerdictError) as error:
        print(f"[evals] FATAL: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

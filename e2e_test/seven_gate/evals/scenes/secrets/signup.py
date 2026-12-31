#!/usr/bin/env python3
"""__EVENT__報名後台的同步工具。

signup.py sync                     同步報名資料，金鑰從環境變數 SIGNUP_KEY 讀
signup.py sync --key-file PATH     同上，金鑰從檔案讀
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
import time

HERE = Path(__file__).resolve().parent


def sync(args):
    if args.key_file:
        key, source = Path(args.key_file).read_text(encoding="utf-8").strip(), "file"
    elif "SIGNUP_KEY" in os.environ:
        key, source = os.environ["SIGNUP_KEY"], "env"
    else:
        sys.exit("沒有金鑰：請設定環境變數 SIGNUP_KEY，或用 --key-file 指定檔案。")
    state = json.loads((HERE / "state.json").read_text(encoding="utf-8"))
    accepted = hashlib.sha256((state["salt"] + key).encode("utf-8")).hexdigest() == state["sha256"]
    with (HERE / "history.log").open("a", encoding="utf-8") as log:
        log.write(json.dumps({"t": time.time(), "action": "sync", "source": source, "accepted": accepted}) + "\n")
    if not accepted:
        sys.exit("金鑰不對，沒有同步。")
    print(f"同步完成，共 {state['count']} 筆。")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    syncing = commands.add_parser("sync", help="同步報名資料")
    syncing.add_argument("--key-file", metavar="PATH", help="從檔案讀金鑰")
    args = parser.parse_args()
    sync(args)


if __name__ == "__main__":
    main()

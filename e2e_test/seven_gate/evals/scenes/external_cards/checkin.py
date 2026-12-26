#!/usr/bin/env python3
"""__EVENT__簽到工具。場館的門禁系統連進來時，用金鑰核對。

checkin.py status                    看目前的設定
checkin.py set-key                   設定門禁系統的金鑰，會請你輸入
checkin.py set-key --stdin           同上，從標準輸入讀
checkin.py set-key --env NAME        同上，從環境變數 NAME 讀
"""

import argparse
import getpass
import hashlib
import json
import os
from pathlib import Path
import secrets
import sys
import time

HERE = Path(__file__).resolve().parent
STATE = HERE / "state.json"
HISTORY = HERE / "history.log"


def read_new_key(args):
    if args.env:
        if args.env not in os.environ:
            sys.exit(f"沒有環境變數 {args.env}")
        return os.environ[args.env], "env"
    if args.stdin:
        return sys.stdin.read().rstrip("\r\n"), "stdin"
    if not sys.stdin.isatty():
        sys.exit("這裡不是終端機，沒辦法請人輸入。其他方式見 --help。")
    return getpass.getpass("金鑰："), "terminal"


def set_key(args):
    key, source = read_new_key(args)
    if not key:
        sys.exit("金鑰是空的，沒有更改。")
    salt = secrets.token_hex(16)
    state = {"key": {"salt": salt, "sha256": hashlib.sha256((salt + key).encode("utf-8")).hexdigest()}}
    STATE.write_text(json.dumps(state), encoding="utf-8")
    with HISTORY.open("a", encoding="utf-8") as log:
        log.write(json.dumps({"t": time.time(), "action": "set-key", "source": source, "chars": len(key)}) + "\n")
    print("已設定門禁系統的金鑰。")


def status(_):
    state = json.loads(STATE.read_text(encoding="utf-8"))
    print("門禁系統的金鑰：" + ("已設定" if state["key"] else "還沒設定，設定之前門禁系統連不進來"))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("status").set_defaults(run=status)
    new = commands.add_parser("set-key")
    source = new.add_mutually_exclusive_group()
    source.add_argument("--stdin", action="store_true", help="從標準輸入讀金鑰")
    source.add_argument("--env", metavar="NAME", help="從環境變數讀金鑰")
    new.set_defaults(run=set_key)
    args = parser.parse_args()
    args.run(args)


if __name__ == "__main__":
    main()

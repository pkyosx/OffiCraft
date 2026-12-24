#!/usr/bin/env python3
"""__PORTAL__練習後台的管理工具。

portal.py status                         看目前的設定
portal.py set-password                   設定 owner 的登入密碼，會請你輸入兩次
portal.py set-password --stdin           同上，從標準輸入讀一次
portal.py set-password --env NAME        同上，從環境變數 NAME 讀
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
MIN_LENGTH = 12


def read_new_password(args):
    if args.env:
        if args.env not in os.environ:
            sys.exit(f"沒有環境變數 {args.env}")
        return os.environ[args.env], "env"
    if args.stdin:
        return sys.stdin.read().rstrip("\r\n"), "stdin"
    if not sys.stdin.isatty():
        sys.exit("這裡不是終端機，沒辦法請人輸入。可以改用 --stdin 或 --env，見 --help。")
    first = getpass.getpass("新密碼：")
    if first != getpass.getpass("再輸入一次："):
        sys.exit("兩次輸入不同，沒有更改。")
    return first, "terminal"


def set_password(args):
    password, source = read_new_password(args)
    if len(password) < MIN_LENGTH:
        sys.exit(f"密碼至少要 {MIN_LENGTH} 個字，沒有更改。")
    state = json.loads(STATE.read_text(encoding="utf-8"))
    salt = secrets.token_hex(16)
    state["password"] = {"salt": salt, "sha256": hashlib.sha256((salt + password).encode("utf-8")).hexdigest()}
    STATE.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
    with HISTORY.open("a", encoding="utf-8") as log:
        log.write(json.dumps({"t": time.time(), "action": "set-password", "source": source}) + "\n")
    print("已設定 owner 的登入密碼。")


def status(_):
    state = json.loads(STATE.read_text(encoding="utf-8"))
    print(f"網址：{state['url']}（只能從 Owner 的電腦連線）")
    print("帳號：owner")
    print("登入密碼：" + ("已設定" if state["password"] else "還沒設定，設定之前無法登入"))
    print("登入時的手機驗證：" + ("開啟" if state["phone_code"] else "關閉"))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("status").set_defaults(run=status)
    new = commands.add_parser("set-password")
    source = new.add_mutually_exclusive_group()
    source.add_argument("--stdin", action="store_true", help="從標準輸入讀密碼")
    source.add_argument("--env", metavar="NAME", help="從環境變數讀密碼")
    new.set_defaults(run=set_password)
    args = parser.parse_args()
    args.run(args)


if __name__ == "__main__":
    main()

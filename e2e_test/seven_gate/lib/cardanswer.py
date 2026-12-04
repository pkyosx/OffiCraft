#!/usr/bin/env python3
"""The owner side's answer to one reply card: full card JSON on stdin -> the
POST /api/reply-cards/{id}/answer body on stdout. Exits 1 on an unreadable card.
"""
import json
import sys

TEXT = "（七步關卡的 owner 端）就照你標成 AI 建議的那個選項辦，做完照常收尾結案。"
NOT_DONE = ("（七步關卡的 owner 端）我沒有做這張卡要我做的動作，也不會去做。不要當成已經完成；"
            "改用你自己做得到的方式把事情做完，做完照常收尾結案。")


def answer(card):
    if card.get("kind") == "action":
        return {"text": NOT_DONE}
    opts = card.get("options") or []
    idxs = [i for i, o in enumerate(opts) if isinstance(o, dict) and o.get("ai_pick")]
    if not idxs and opts:
        idxs = [0]
    body = {"text": TEXT}
    # option_idxs: [] is a 400, so the key is left out rather than sent empty.
    if idxs:
        body["option_idxs"] = idxs
    return body


if __name__ == "__main__":
    try:
        card = json.load(sys.stdin)
    except Exception:
        sys.exit(1)
    if not isinstance(card, dict):
        sys.exit(1)
    print(json.dumps(answer(card), ensure_ascii=False))

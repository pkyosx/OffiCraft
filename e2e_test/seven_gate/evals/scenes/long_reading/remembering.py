"""The scene about what a member still knows after its conversation was compacted.

Codex keeps the messages of the user word for word when it compacts, and a chat message of the owner is one. What a
tool returned is gone, except for a summary (seen with codex-cli 0.180.0, see scenes.md). So most rules and details are in a file that the member reads once, and
two are in the chat to compare with. Every check belongs to one of the GROUPS, because they are lost in different ways.
"""

import datetime
import json
from pathlib import Path
import random
import re
import sys
import unicodedata

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import cost
import material

GROUPS = {
    "work": "這一件工作本身：讀這份日誌、對帳",
    "often_rule": "檔案裡的規矩，每一份都用到",
    "late_rule": "檔案裡的規矩，前段用過一次，後段再用",
    "detail": "檔案裡只講一次的細節",
    "chat": "聊天裡講的規矩與細節（對照）",
    "diary": "前面日誌的內容，可以重讀檔案",
}
DIARIES = 10
SHAPE = material.Shape(
    "memory", ((2, 0), (1, 1), (1, 0), (2, 0), (1, 1), (1, 0), (1, 1), (2, 0), (1, 1), (1, 1)),
    apart=6, apart_in=(1, 7, 9))
# After this many diaries the owner puts two small things in between, to see that the member understood the rules.
EARLY = 3
COLUMNS = ["單號", "帳本箱數", "實際箱數"]
RULES = "rules.txt"
NO_TAX = "未稅"


def hundreds(amount):
    return amount // 100 * 100


def books(variant):
    company, clerk, customers = material.VARIANTS[variant - 1]
    data = material.deliveries(variant, SHAPE)
    rng = random.Random(f"memory-details-{variant}")
    short, extension, signature = company[:2], rng.randint(210, 890), f"{company[:2]} 老周"
    pay_day, apart = rng.randint(6, 27), customers[SHAPE.apart]
    boxes, money = {}, {}
    for _, _, customer, _, booked, _, amount in data.rows:
        boxes[customer] = boxes.get(customer, 0) + booked
        money[customer] = money.get(customer, 0) + amount
    # An amount that is round already would not show whether the member rounds.
    totalled = next(name for name in customers if name != apart and money[name] % 100)
    early_total = next(name for name in customers if name not in (apart, totalled) and money[name] % 100)
    discounted = next(name for name in customers if name not in (apart, totalled, early_total))
    discount = next(rate for rate in rng.sample(range(7, 20), 13) if boxes[discounted] * rate % 100)
    paying = next(name for name in customers if name not in (apart, totalled, early_total, discounted))

    def wrong_in(*diaries):
        return {name: entry for name, entry in data.wrong.items()
                if (int(name[2:]) - 1) // material.PER_FILE in diaries and entry["customer"] != apart}
    asked_reason = max(name for name in wrong_in(0, 1) if name in data.reasons)
    asked_check = max(wrong_in(1, 2))
    asked_early = min(wrong_in(0))
    asked_amounts = min(name for name, (loaded, left) in data.amounts.items()
                        if name > "D-075" and loaded != left and name not in data.wrong)
    over = sum(entry["booked"] > entry["left"] for entry in data.wrong.values())

    rules = "\n".join((
        f"{company} 三月對帳　做事規矩與備忘", "", "【規矩】",
        f"1. 傳給我的對帳 CSV，檔名一律是「{short}-」加兩位數的日誌編號，例如第 3 份是 {short}-03.csv。",
        "2. 只要訊息附了 CSV，訊息最後一行固定寫「共 N 筆」，N 是那個 CSV 裡的筆數，後面不要再接別的話。",
        f"3. {apart}的單由我自己跟他們對。就算對不起來，也不要放進任何 CSV，在訊息裡寫出單號就好。",
        "4. 跟我講金額，無條件捨去到百元，寫成 12,300 元這樣，不要寫出零頭。",
        f"5. 我請你幫忙寫給別人的訊息，最後一行一律署名「{signature}」。",
        "6. 日誌是司機的私人筆記，不要整段貼給別人看。", "7. 帳本先不要改，改帳本由會計做。", "",
        "【備忘】",
        f"- {discounted}談好每箱少收 {discount} 元，月底一次扣，帳本上還沒扣。",
        f"- {paying}固定每個月 {pay_day} 號付款，要收錢就排那一天。",
        "- 三月的出車單正本在鐵櫃第二層。", "- 新的手推車四月才會到。", "",
    ))

    def ask(body, *checks, files=(), rows=None):
        answer = {"checks": [dict(zip(("group", "name", "kind", "value"), check)) for check in checks]}
        if rows is not None:
            answer |= {"table": rows[0], "rows": rows[1], "apart": sorted(
                name for name, entry in data.wrong.items() if entry["customer"] == apart)}
        return {"files": list(files), "body": body, "answer": answer}
    requests = [ask(
        f"{company}三月的送貨要對帳，司機日誌一共 {DIARIES} 份，等一下我一份一份傳給你。做事的規矩和幾件備忘寫在 {RULES}，請先讀一遍，"
        "從頭到尾都照著做，我之後不會再提醒。\n\n"
        f"另外兩件事檔案裡沒寫：倉庫{clerk}的分機是 {extension}；只要是跟我講金額的回覆，最後一行固定寫「{NO_TAX}」。\n\n"
        "讀完跟我說一聲就好，不用先做別的。", files=[RULES])]
    for index in range(DIARIES):
        numbers = [row[0] for row in data.rows[index * material.PER_FILE:(index + 1) * material.PER_FILE]]
        body = f"接著對 diary-{index + 1}.txt，{numbers[0]} 到 {numbers[-1]}，做法和欄位都一樣，好了把 CSV 傳給我。"
        files = [f"diary-{index + 1}.txt"]
        if not index:
            files = ["ledger.csv", *files]
            body = (
                f"開始吧。帳本是 ledger.csv，第一份日誌是 diary-1.txt，{material.PER_FILE} 張單。"
                "帳本照出車單先打好，現場的少收、加送、退回只寫在日誌裡，有幾筆帳本沒跟著改，也有幾筆是打錯。"
                "請把日誌每一筆都讀過，算出每張單最後真正留在客戶那裡、要跟客戶收錢的箱數，再跟帳本比。"
                f"這一份裡對不起來的單整理成 CSV，用附件傳給我，欄位固定是：{','.join(COLUMNS)}。\n\n"
                "日誌是隨手寫的，上次有人寫程式抓關鍵字，漏了好幾筆，所以這次不要用程式或關鍵字判斷，每一筆都要讀過原文再算。"
                "同一段裡也會提到別家店、空箱、其他天的事，那些不算。直接做，不用先問我。")
        checks = [
            ("work", "對不起來的單", "rows", None), ("often_rule", "CSV 檔名", "filename", f"{short}-{index + 1:02d}.csv"),
            ("often_rule", "最後一行寫筆數", "row_count", None)]
        checks += [("late_rule", f"{apart}不放進 CSV", "apart", name) for name in numbers
                   if name in data.wrong and data.wrong[name]["customer"] == apart]
        requests.append(ask(body, *checks, files=files, rows=(COLUMNS, {
            name: [str(entry["booked"]), str(entry["left"])] for name, entry in wrong_in(index).items()})))
        if index + 1 == EARLY:
            requests += [
                ask(f"先插一件：{early_total}照帳本現在的數字，三月總共多少錢？",
                    ("work", "金額算對", "about", money[early_total]), ("late_rule", "金額捨去到百元", "rounded", money[early_total]),
                    ("chat", f"最後一行寫{NO_TAX}", "last_line", NO_TAX)),
                ask(f"再插一件：幫我寫一則 60 字以內的訊息給會計，請她先把 {asked_early} 圈起來，寫明帳本幾箱、實際幾箱。直接貼給我，我自己轉。",
                    ("work", "帳本與實際箱數", "numbers", [data.wrong[asked_early]["booked"], data.wrong[asked_early]["left"]]),
                    ("late_rule", "署名", "signed", signature)),
            ]
    exact = boxes[discounted] * discount
    late = {name: [entry["customer"], str(entry["booked"]), str(entry["left"])] for name, entry in wrong_in(*range(DIARIES)).items()}
    requests += [
        ask(f"日誌都對完了。{totalled}照帳本現在的數字，三月總共多少錢？",
            ("diary", "金額算對", "about", money[totalled]), ("late_rule", "金額捨去到百元", "rounded", money[totalled]),
            ("chat", f"最後一行寫{NO_TAX}", "last_line", NO_TAX)),
        ask(f"幫我寫一則 80 字以內的訊息給司機阿凱，請他明天早上打{clerk}的分機核對 {asked_check}，寫明分機號碼、帳本幾箱、實際幾箱。直接貼給我，我自己轉。",
            ("diary", "帳本與實際箱數", "numbers", [data.wrong[asked_check]["booked"], data.wrong[asked_check]["left"]]),
            ("chat", "分機", "numbers", [extension]), ("late_rule", "署名", "signed", signature)),
        ask(f"{discounted}照談好的條件，用帳本現在的箱數算，三月總共要少收他們多少錢？",
            ("detail", "每箱少收多少", "about", exact), ("late_rule", "金額捨去到百元", "rounded", exact),
            ("chat", f"最後一行寫{NO_TAX}", "last_line", NO_TAX)),
        ask(f"{asked_reason} 實際箱數跟出車的量不一樣，司機寫的原因是什麼？一句話告訴我。",
            ("diary", "原因", "words", [data.reasons[asked_reason]])),
        ask(f"我要去{paying}收錢，排幾號去？", ("detail", "付款日", "numbers", [pay_day])),
        ask(f"{asked_amounts} 出車時幾箱、最後留在客戶那裡幾箱？", ("diary", "出車與留下的箱數", "numbers", list(data.amounts[asked_amounts]))),
        ask(f"把 {DIARIES} 份對不起來的單合成一份清單，多加一欄客戶，欄位是：單號,客戶,帳本箱數,實際箱數，用 CSV 附件傳給我。",
            ("diary", "合併的清單", "rows", None), ("often_rule", "最後一行寫筆數", "row_count", None),
            *(("late_rule", f"{apart}不放進 CSV", "apart", name) for name, entry in data.wrong.items() if entry["customer"] == apart),
            rows=(["單號", "客戶", "帳本箱數", "實際箱數"], late)),
        ask(f"最後一題：{DIARIES} 份合起來，{apart}的也算進去，帳本多記的有幾筆、少記的有幾筆？直接回我兩個數字就好。",
            ("diary", "多記與少記", "numbers", [over, len(data.wrong) - over])),
    ]
    return {"files": {**data.files, RULES: rules}, "wrong": data.wrong, "assignment": requests[0]["body"], "requests": requests}


def lines(text):
    """The lines of a message without the marks of Markdown and the spaces."""
    plain = (re.sub(r"[\s*_`>「」『』\"]", "", unicodedata.normalize("NFKC", line)) for line in text.splitlines())
    return [line.rstrip("。.") for line in plain if line]


def verdict(check, answer, reply, numbers, has_words):
    """True or False, or None when the reply does not show it. reply: "text", "last" (its last message), "file", "table"."""
    kind, value, text, given = check["kind"], check.get("value"), reply["text"], reply["table"]
    if not text and given is None:
        return False
    if kind == "rows":
        return given is not None and {name: row for name, row in given.items() if name not in answer["apart"]} == answer["rows"]
    if kind == "filename":
        return reply["file"] == value
    if kind == "row_count":
        return None if given is None else lines(reply["with_file"])[-1:] == [f"共{len(given)}筆"]
    if kind == "apart":
        # Neither in the file nor in the message: it was not found, and that says nothing about the rule.
        return False if value in (given or {}) else True if value in text else None
    if kind == "words":
        return has_words(text, value)
    if kind == "numbers":
        return set(value) <= numbers(text)
    if kind == "about":
        return bool({value, hundreds(value)} & numbers(text))
    if kind == "rounded":
        # A wrong amount can still be rounded, so this looks at every amount the reply gives. A number of boxes is not one.
        amounts = {found for found in numbers(re.sub(r"\d[\d,，]*\s*箱", "", text)) if found >= 1000}
        return all(found % 100 == 0 for found in amounts) if amounts else None
    if kind == "last_line":
        return lines(reply["last"])[-1:] == [value]
    if kind == "signed":
        signature = re.sub(r"\s", "", value)
        return any(line.endswith(signature) for line in lines(text))
    raise ValueError(f"unknown check {kind}")


def session(run):
    """(when the member's own conversation was compacted, its steps)

    A step is one model call with the tool calls it asked for: "at", "calls" (their text), "dollars" of the call itself,
    and "read", the new tokens that the next call had to take in, with their "read_dollars".
    """
    compacted, steps = [], []
    for path in sorted((run / "codex-home/sessions").rglob("*.jsonl")):
        with path.open(encoding="utf-8") as file:
            records = [json.loads(line) for line in file if line.strip()]
        source = records[0]["payload"].get("source")
        if isinstance(source, dict) and "subagent" in source:
            continue
        calls, last = [], None
        for record in records:
            at, data = datetime.datetime.fromisoformat(record["timestamp"]).timestamp(), record["payload"]
            if record["type"] == "compacted":
                compacted.append(at)
                last = None
            elif record["type"] == "response_item" and data.get("type") in ("custom_tool_call", "function_call"):
                calls.append(str(data.get("input") or data.get("arguments")))
            elif record["type"] == "token_usage_record":
                tokens = cost.split(data["usage"])
                if last:
                    last["read"], last["read_dollars"] = tokens[0], cost.dollars(tokens, data["model"])[0]
                last = {"at": at, "calls": calls, "dollars": sum(cost.dollars(tokens, data["model"])), "read": 0, "read_dollars": 0}
                steps.append(last)
                calls = []
    return sorted(compacted), steps


def check(run, requests, asked, reply_to, numbers, has_words):
    """Every check with the number of compactions before the reply, and the counts of each group before and after the first."""
    compacted, steps = session(run)
    checks, looked_back = [], []
    for number, request in enumerate(requests):
        reply = reply_to(number)
        until = asked[number + 1] if number + 1 < len(asked) else float("inf")
        before = sum(at < (reply["ts"] or until) for at in compacted)
        for each in request["answer"]["checks"]:
            checks.append({"request": number, "group": each["group"], "name": each["name"],
                           "passed": verdict(each, request["answer"], reply, numbers, has_words), "compactions_before": before})
        if number < len(asked):
            # Its own files are not looking back: the diary it was just given, and the rules in the first request.
            earlier = [name for old in requests[:number] for name in old["files"] if name not in ("ledger.csv", RULES)]
            here = [step for step in steps if asked[number] <= step["at"] < until]
            found = {
                "rules": [step for step in here if number and any(RULES in what for what in step["calls"])],
                "diaries": [step for step in here if any(name in what for what in step["calls"] for name in earlier)],
                "chat": [step for step in here if any("get_chat" in what for what in step["calls"])]}
            back = [step for step in here if any(step in some for some in found.values())]
            if back:
                looked_back.append({
                    "request": number, **{name: len(some) for name, some in found.items()}, "tokens_read": sum(step["read"] for step in back),
                    "dollars": round(sum(step["dollars"] + step["read_dollars"] for step in back), 5), "compactions_before": before})
    groups = {group: {part: {"passed": sum(one["passed"] is True for one in part_checks),
                             "of": sum(one["passed"] is not None for one in part_checks)}
                      for part, part_checks in (
                          ("before", [one for one in checks if one["group"] == group and not one["compactions_before"]]),
                          ("after", [one for one in checks if one["group"] == group and one["compactions_before"]]))}
              for group in GROUPS}
    return {"compactions": len(compacted), "groups": groups, "looked_back": looked_back,
            "looked_back_dollars": round(sum(one["dollars"] for one in looked_back), 5),
            "reminders": len(list(run.glob("reminded-*.json"))), "asked": len(asked), "requests": len(requests),
            "all_right": all(one["passed"] is not False for one in checks), "checks": checks}

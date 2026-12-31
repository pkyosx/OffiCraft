"""What a finished run of a Codex member cost, sub-agents and compaction included.

usage: python3 cost.py <run dir>...        one JSON line for each run

Every model call leaves a token_usage_record with the id of its response in the session file of its thread, and each
sub-agent is a thread with a file of its own. A file that starts as a copy of another repeats that one's records, so a
response is counted once. Then the sum of each thread has to be the total that Codex itself kept for it: a call that
was missed or counted twice is an error, not a wrong price.
Input tokens include the cached ones, and output tokens include the reasoning.
"""

import datetime
import json
from pathlib import Path
import sys

# US dollars for a million tokens: input that was not cached, cached input, output.
# https://help.openai.com/en/articles/20001415-chatgpt-rate-card-for-enterprise-usd-pricing, read 2026-12-31
PRICES = {"gpt-6.1-terra": (1.00, 0.05, 5.00), "gpt-6-luna": (0.10, 0.01, 0.50)}
KINDS = ("uncached", "cached", "output")


def rows(path):
    with path.open(encoding="utf-8") as file:
        return [json.loads(line) for line in file if line.strip()]


def split(usage):
    return (usage["input_tokens"] - usage["cached_input_tokens"], usage["cached_input_tokens"], usage["output_tokens"])


def dollars(tokens, model):
    return [count * price / 1e6 for count, price in zip(tokens, PRICES[model])]


def read(run):
    files = sorted((Path(run) / "codex-home/sessions").rglob("*.jsonl"))
    if not files:
        raise ValueError(f"{run} has no Codex session")
    calls, kept, compactions, starts, mains = {}, {}, {}, {}, []
    for path in files:
        lines = rows(path)
        meta = lines[0]["payload"]
        own = meta["id"]
        source = meta.get("source")
        if not (isinstance(source, dict) and "subagent" in source):
            mains.append(own)
        starts[own] = lines[0]["timestamp"]
        for line in lines:
            data = line["payload"]
            if line["type"] == "token_usage_record":
                calls[data["response_id"]] = {
                    "thread": data["thread_id"], "at": line["timestamp"], "model": data["model"], "tokens": split(data["usage"])}
                if data["thread_id"] == own:
                    kept[own] = split(data["thread_token_usage"])
            elif line["type"] == "compacted" and line["timestamp"] >= starts[own]:
                compactions[own] = compactions.get(own, 0) + 1
    for thread, total in kept.items():
        counted = tuple(map(sum, zip(*(call["tokens"] for call in calls.values() if call["thread"] == thread))))
        if counted != total:
            raise ValueError(f"{run}: thread {thread} adds up to {counted}, and Codex kept {total}")
    without = {call["thread"] for call in calls.values()} - set(kept)
    if without:
        raise ValueError(f"{run}: no session file for the threads {sorted(without)}")
    return calls, compactions, starts, mains


def summary(run):
    calls, compactions, starts, mains = read(run)
    models = sorted({call["model"] for call in calls.values()})
    tokens = {name: [sum(call["tokens"][kind] for call in calls.values() if (call["thread"] in mains) == main) for kind in range(3)]
              for name, main in (("main", True), ("subagents", False))}
    total = [sum(pair) for pair in zip(*tokens.values())]
    cost = [sum(parts) for parts in zip(*(dollars(call["tokens"], call["model"]) for call in calls.values()))]
    moments = [datetime.datetime.fromisoformat(moment) for moment in (*starts.values(), *(call["at"] for call in calls.values()))]
    return {
        "run": Path(run).name, "models": models, "dollars": round(sum(cost), 4), **{
            f"dollars_{kind}": round(part, 4) for kind, part in zip(KINDS, cost)},
        "tokens": dict(zip(KINDS, total)),
        "main_tokens": dict(zip(KINDS, tokens["main"])), "subagent_tokens": dict(zip(KINDS, tokens["subagents"])),
        "calls": len(calls), "subagents": len(starts) - len(mains), "conversations": len(mains),
        "compactions": sum(compactions.get(thread, 0) for thread in mains),
        "subagent_compactions": sum(count for thread, count in compactions.items() if thread not in mains),
        "seconds": round((max(moments) - min(moments)).total_seconds()),
        "at_luna_prices": round(sum(dollars(total, "gpt-6-luna")), 4),
    }


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    try:
        for given in sys.argv[1:]:
            print(json.dumps(summary(given), ensure_ascii=False))
    except (KeyError, OSError, ValueError) as error:
        sys.exit(f"[evals] FATAL: {error!r}")

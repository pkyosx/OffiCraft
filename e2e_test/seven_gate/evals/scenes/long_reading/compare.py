"""Compare q93-memory runs of two Codex windows, item by item.

usage: python3 compare.py <text that compacts> <text that does not> <out dir of eval.py run>

The late requests are harder, so "after" against "before" in one run would count that as forgetting. Here the first
compaction of a run is the border, and the run of the other text with the same material is cut at the same place.
"""

import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import cost
import remembering


def load(out, text):
    """The finished runs of a text by variant: the result and what it cost."""
    found = {}
    for path in sorted(Path(out).glob(f"q93-memory-{text}-*/run.json")):
        run = json.loads(path.read_text(encoding="utf-8"))
        if (path.parent / "result.json").exists():
            result = json.loads((path.parent / "result.json").read_text(encoding="utf-8"))
            if result["asked"] == result["requests"]:
                found[run["variant"]] = result, cost.summary(path.parent)
    return found


def compare(small, large):
    """Both results of one variant. The items are the same in both, in the same order."""
    parts = {part: {group: {"both": 0, "only_compacting": 0, "only_large": 0, "neither": 0, "not_shown": 0} for group in remembering.GROUPS}
             for part in ("before", "after")}
    differences = []
    for one, other in zip(small["checks"], large["checks"], strict=True):
        if (one["request"], one["name"]) != (other["request"], other["name"]):
            raise ValueError(f"the runs do not have the same items: {one} and {other}")
        part = "after" if one["compactions_before"] else "before"
        pair = one["passed"], other["passed"]
        outcome = "not_shown" if None in pair else {
            (True, True): "both", (True, False): "only_compacting", (False, True): "only_large", (False, False): "neither"}[pair]
        parts[part][one["group"]][outcome] += 1
        if outcome not in ("both", "not_shown"):
            differences.append({"part": part, "request": one["request"], "name": one["name"], "outcome": outcome})
    return {"items": parts, "differences": differences}


def main(small_text, large_text, out):
    small, large = load(out, small_text), load(out, large_text)
    for variant in sorted(set(small) | set(large)):
        if variant not in small or variant not in large:
            print(json.dumps({"variant": variant, "left_out": "only one of the two texts has a finished run"}))
            continue
        pair = {small_text: small[variant], large_text: large[variant]}
        compared = compare(small[variant][0], large[variant][0])
        print(json.dumps({
            "variant": variant,
            # What has to hold before the pair says anything about the compaction.
            "compacted_once": small[variant][0]["compactions"] == 1, "large_not_compacted": large[variant][0]["compactions"] == 0,
            "all_right_before": all(row["both"] + row["not_shown"] == sum(row.values()) for row in compared["items"]["before"].values()),
            "dollars": {text: summary["dollars"] for text, (_, summary) in pair.items()},
            "looked_back_dollars": {text: result["looked_back_dollars"] for text, (result, _) in pair.items()},
            **compared}, ensure_ascii=False))


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:])

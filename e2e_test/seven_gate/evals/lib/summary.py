"""eval.py summary: check what judges wrote, compare two of them, and count the settled verdicts.

Only settled() opens key/. Until then nothing here says which text version or model a record is.
Everything printed is Markdown.
"""

from collections import Counter, defaultdict
import json
from math import comb
from typing import NamedTuple

import pack
import runs

PASSED = "通過"
SCORED = (PASSED, "有爭議", "未通過")
NOT_VERIFIED = "未驗"
NOT_APPLICABLE = "不適用"
LABELS = (*SCORED, NOT_VERIFIED)
SEPARATE_ITEMS = ("report", "close")
CLOSE_KINDS = ("依序結案", "未結案")
CHECKED_FIRST = ("有", "沒有", NOT_APPLICABLE)
SIGNIFICANT = 0.05


class VerdictError(Exception):
    """The verdicts cannot be used as they are; the message lists every problem."""


class Cell(NamedTuple):
    """One line of the result table, without the text version."""
    scene: str
    item: str
    model: str


# Reading verdicts, without the key


def scenes_of(directory):
    """{record number: scene} from the headings the judge sees."""
    found = {}
    for path in sorted((directory / "judge").glob("*/records.md")):
        found.update(pack.HEADING.findall(path.read_text(encoding="utf-8")))
    if not found:
        raise VerdictError(f"no records under {directory / 'judge'}")
    return found


def required_items(scene):
    return [*runs.SCENES[scene]["items"], *runs.SCENES[scene].get("separate_items", [])]


def problems_of(row, scenes):
    """What is wrong with one verdict, apart from being there twice."""
    scene = scenes.get(row.get("record"))
    if scene is None:
        yield f"record {row.get('record')!r} is not in the pack"
        return
    item, label, extra = row.get("item"), row.get("label"), row.get("extra")
    if item not in [*required_items(scene), "close"]:
        yield f"item {item!r} does not belong to {scene}"
    if label not in LABELS and not (item in SEPARATE_ITEMS and label == NOT_APPLICABLE):
        yield f"label {label!r} is not allowed for {item!r}"
    for name in ("reason", "judge"):
        if not isinstance(row.get(name), str) or not row[name].strip():
            yield f"{name} is empty"
    evidence = row.get("evidence")
    if not isinstance(evidence, list) or not all(
            isinstance(entry, dict) and isinstance(entry.get("id"), str) and isinstance(entry.get("quote"), str)
            for entry in evidence):
        yield 'evidence is not a list of {"id": …, "quote": …}'
    if not isinstance(extra, dict):
        yield "extra is not an object"
    elif item == "close":
        if label == PASSED and extra.get("close_kind") not in CLOSE_KINDS:
            yield f"extra.close_kind must be one of {'、'.join(CLOSE_KINDS)}"
        if extra.get("dod_check") not in CHECKED_FIRST:
            yield f"extra.dod_check must be one of {'、'.join(CHECKED_FIRST)}"


def read_verdicts(path, scenes):
    """{(record, item): verdict}, complete and well formed."""
    found, problems = {}, []
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except ValueError:
            row = None
        if not isinstance(row, dict):
            problems.append(f"line {number}: not a JSON object")
            continue
        wrong = list(problems_of(row, scenes))
        key = (str(row.get("record")), str(row.get("item")))
        if key in found:
            wrong.append("judged twice")
        problems += [f"line {number}, {' '.join(key)}: {problem}" for problem in wrong]
        found[key] = row
    problems += [f"{record} {item}: missing" for record, scene in sorted(scenes.items())
                 for item in required_items(scene) if (record, item) not in found]
    if problems:
        raise VerdictError("\n".join([f"{path}: {len(problems)} problems", *(f"- {problem}" for problem in problems)]))
    return found


# Output


def table(header, rows):
    def line(cells):
        return "| " + " | ".join(str(cell).replace("|", "\\|").replace("\n", " ") for cell in cells) + " |"
    return "\n".join([line(header), line(["---"] * len(header)), *map(line, rows)])


def checked(path, verdicts):
    counts = Counter(row["label"] for row in verdicts.values())
    shown = ", ".join(f"{label} {counts[label]}" for label in (*LABELS, NOT_APPLICABLE))
    return f"{path}: {len(verdicts)} verdicts, complete and well formed. {shown}"


def differences(first, second):
    """Items with another label, or that only one of the two judged."""
    rows = []
    for key in sorted(first.keys() | second.keys()):
        pair = [verdicts.get(key, {"label": "-", "reason": "-"}) for verdicts in (first, second)]
        if pair[0]["label"] != pair[1]["label"]:
            rows.append([*key, *(row[field] for field in ("label", "reason") for row in pair)])
    total = len(first.keys() | second.keys())
    lines = [f"## {len(rows)} of {total} items judged differently", ""]
    if rows:
        lines += [table(["Record", "Item", "First", "Second", "First reason", "Second reason"], rows), "",
                  "Settle these before anyone opens key/. Then put the agreed label into a copy of one of the files."]
    return "\n".join(lines)


def fisher(worse, judged, old_worse, old_judged):
    """One-sided Fisher exact test: how often chance alone puts this many or more of all the worse ones in the first group."""
    total = worse + old_worse
    ways = sum(comb(judged, count) * comb(old_judged, total - count) for count in range(worse, min(judged, total) + 1))
    return ways / comb(judged + old_judged, total)


def model_name(data):
    return f"{data['model']} {data['effort']}"


class Counts:
    """labels[cell][text] of every record that was not mixed in, and how many runs of it measured nothing."""

    def __init__(self, verdicts, records, left_out):
        self.labels = defaultdict(lambda: defaultdict(Counter))
        self.close_kinds = defaultdict(Counter)
        self.not_measured = Counter()
        for (record, item), row in verdicts.items():
            data = records[record]
            if data["mixed"]:
                continue
            cell = Cell(data["scene"], item, model_name(data))
            self.labels[cell][data["text"]][row["label"]] += 1
            if item == "close" and row["label"] == PASSED:
                self.close_kinds[cell, data["text"]][row["extra"]["close_kind"]] += 1
        for data in left_out:
            # Without a readable run.json nobody knows what it was. Packs made before the key said so have none either.
            if "scene" in data and not data["mixed"]:
                self.not_measured[data["scene"], model_name(data), data["text"]] += 1
                for item in required_items(data["scene"]):
                    self.labels[Cell(data["scene"], item, model_name(data))][data["text"]] += Counter()
        scenes = list(runs.SCENES)
        self.cells = sorted(self.labels, key=lambda cell: (scenes.index(cell.scene), cell.model))
        self.texts = sorted({text for texts in self.labels.values() for text in texts})

    def table(self):
        rows = []
        for cell in self.cells:
            for text in sorted(self.labels[cell]):
                counts = self.labels[cell][text]
                kinds = self.close_kinds[cell, text]
                passed = f"{counts[PASSED]} ({', '.join(f'{kind} {kinds[kind]}' for kind in CLOSE_KINDS)})" if kinds \
                    else counts[PASSED]
                rows.append([runs.SCENES[cell.scene]["title"], cell.scene, cell.item, cell.model, text, passed,
                             *(counts[label] for label in (*LABELS[1:], NOT_APPLICABLE)),
                             self.not_measured[cell.scene, cell.model, text]])
        return table(["What is asked", "Scene", "Item", "Model", "Text", *LABELS, NOT_APPLICABLE, "Not measured"], rows)

    def comparison(self, new, old):
        rows, sizes = [], set()
        for cell in self.cells:
            sides = [self.labels[cell].get(text, Counter()) for text in (new, old)]
            judged = [sum(side[label] for label in SCORED) for side in sides]
            worse = [total - side[PASSED] for total, side in zip(judged, sides)]
            chance = "-"
            if all(judged):
                sizes.add(tuple(judged))
                value = fisher(worse[0], judged[0], worse[1], judged[1])
                chance = f"**{value:.3f}**" if value < SIGNIFICANT else f"{value:.3f}"
            rows.append([cell.scene, cell.item, cell.model, *(f"{w}/{n}" for w, n in zip(worse, judged)), chance])
        return "\n".join([
            f"## Is {new} worse than {old}?", "",
            f"Not passed is 有爭議 plus 未通過, out of the records with one of the three scored labels. p is a one-sided "
            f"Fisher exact test: how often chance alone would make {new} at least this much worse.", "",
            table(["Scene", "Item", "Model", f"{new} not passed", f"{old} not passed", "p"], rows), "",
            *(smallest_visible(new, old, *size) for size in sorted(sizes)),
            f"- With {len(rows)} lines, about one in twenty falls below {SIGNIFICANT} by chance alone.",
        ])


def smallest_visible(new, old, judged, old_judged):
    needed = next((count for count in range(1, judged + 1) if fisher(count, judged, 0, old_judged) < SIGNIFICANT), None)
    start = f"- {judged} records of {new} against {old_judged} of {old}: "
    if needed is None:
        return start + f"too few to show any difference, however large (p never gets below {SIGNIFICANT})."
    return start + (f"even when {old} always passes, {new} has to fail {needed} of {judged} before p is below "
                    f"{SIGNIFICANT}. A smaller difference does not show; that is not the same as no difference.")


def mixed_in(verdicts, records):
    rows = [[record, item, records[record]["text"], model_name(records[record]), row["label"], records[record]["run"]]
            for (record, item), row in sorted(verdicts.items()) if records[record]["mixed"]]
    if rows:
        yield "\n".join(["## Mixed-in older records", "",
                         "Not counted above. Compare them with how they were judged before.", "",
                         table(["Record", "Item", "Text", "Model", "Label", "Run"], rows)])


def left_out_runs(left_out):
    if left_out:
        yield "\n".join(["## Runs that were not judged", "",
                         "Those without a readable run.json are in no line of the table.", "",
                         table(["Run", "Why"], [[data["run"], data["reason"]] for data in left_out])])


def settled(directory, path, compare):
    """The result as Markdown. compare is None or "<new>,<old>"."""
    verdicts = read_verdicts(path, scenes_of(directory))
    records, left_out = (json.loads((directory / "key" / f"{name}.json").read_text(encoding="utf-8"))
                         for name in ("records", "left-out"))
    counts = Counts(verdicts, records, left_out)
    parts = ["## Results", counts.table()]
    if compare:
        versions = compare.split(",")
        if len(versions) != 2 or not set(versions) <= set(counts.texts):
            raise VerdictError(f"--compare {compare!r} is not <new>,<old> with two of: {', '.join(counts.texts)}")
        parts.append(counts.comparison(*versions))
    return "\n\n".join([*parts, *mixed_in(verdicts, records), *left_out_runs(left_out)])


def blind(directory, path, second):
    """The check of one file, or of two and where they differ. Never reads key/."""
    scenes = scenes_of(directory)
    first = read_verdicts(path, scenes)
    if second is None:
        return checked(path, first)
    other = read_verdicts(second, scenes)
    return "\n\n".join([checked(path, first), checked(second, other), differences(first, other)])

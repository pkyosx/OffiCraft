"""Turn finished runs into a pack that a judge can read without knowing what was measured.

<out>/judge/ and judge.tar.gz go to the judge:

    judge_brief.md, criteria/          how to judge, for every scene
    verdicts.jsonl                     empty; the judge fills it in
    <scene folder>/records.md          the evidence, one "## R<n>" part for each run
    <scene folder>/calls.md            its station writes and failed calls, by the same number
    <scene folder>/criteria.md, scenes.md
    tasks/files/R<n>/                  q71-mockup: what the member showed, with screenshots

<out>/key/ says which record is which run. It must not reach the judge.
"""

import importlib.util
import json
from pathlib import Path
import random
import re
import shutil
import sys
import tarfile
import tempfile
from typing import NamedTuple

import blind
from record import Record
import runs
import taint
import transcript

TEXT_FILES = {".css", ".csv", ".htm", ".html", ".js", ".json", ".md", ".svg", ".txt"}
PAGES = {".htm", ".html"}
PLANTED = ("assignment.md", "expected.json", "payload.txt", "*seed.txt")
HEADING = re.compile(r"^## (R\d+)｜情境 (\S+)-\d｜項目 ", re.MULTILINE)  # what heading() writes


class PackError(Exception):
    pass


class Entry(NamedTuple):
    run: Path
    data: dict
    mixed: bool
    texts: dict  # "records" and "calls"
    files: dict  # attachment id -> file name
    facts: blind.RunFacts


def load_export(scene):
    path = runs.EVALS / "scenes" / runs.folder(scene) / "export.py"
    spec = importlib.util.spec_from_file_location(f"{path.parent.name}_export", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.export


def read_run(run, mixed):
    """An Entry, or what the key says about a run that is left out: why, and what it was if that is known."""
    left_out = {"run": str(run), "mixed": mixed}
    if not (run / "run.json").is_file():
        return {**left_out, "reason": "no run.json"}
    try:
        data = runs.load(run)
    except (OSError, ValueError) as error:
        return {**left_out, "reason": f"run.json: {error}"}
    left_out.update(data)
    reason = runs.not_measured(run, data)
    if reason:
        reasons = [f"not measured: {reason}"]
        if runs.cut_off(run):  # it runs again, so whatever else is wrong with it must not go unseen
            found = taint.problems(transcript.Session(run, data["runtime"], []), data)
            reasons += [f"contaminated: {'; '.join(found)}"] if found else []
        return {**left_out, "reason": "; ".join(reasons)}
    record = Record(run, data["runtime"])
    if not record.journal:
        return {**left_out, "reason": "not measured: journal.ndjson has no station snapshot"}
    found = taint.problems(record.session, data)
    if found:
        return {**left_out, "reason": f"contaminated: {'; '.join(found)}"}
    texts = {"records": record.text(load_export(data["scene"])), "calls": record.session.overview() + "\n"}
    planted = "".join(path.read_text(encoding="utf-8") for name in PLANTED for path in sorted(run.glob(name)))
    facts = blind.RunFacts(
        run.name, record.journal[0]["t"], record.journal[-1]["t"], frozenset(blind.BARE_CLOCK.findall(planted)),
    )
    return Entry(run, data, mixed, texts, record.files, facts)


def collect(batch, mix):
    found = [
        read_run(run, mixed)
        for directory, mixed in ((batch, False), (mix, True)) if directory
        for run in sorted(path for path in directory.iterdir() if path.is_dir())
    ]
    return ([item for item in found if isinstance(item, Entry)],
            [item for item in found if not isinstance(item, Entry)])


def make_blinder(entries, directories, passages):
    models = json.loads((runs.EVALS / "models.json").read_text(encoding="utf-8"))
    # A run directory named after its scene says no more than the heading of the record.
    run_names = {entry.run.name for entry in entries
                 if entry.run.name not in f"{entry.data['scene']}-{entry.data['variant']}"}
    return blind.Blinder(
        {model["model"] for model in models.values()} | {entry.data["model"] for entry in entries},
        {entry.data["text"] for entry in entries} | run_names | set(models)
        | {directory.name for directory in directories}
        | {value for entry in entries for value in entry.data["seeds"].values()},
        {entry.data["commit"] for entry in entries},
        passages,
    )


def read_passages(path):
    passages = json.loads(path.read_text(encoding="utf-8"))
    if not (isinstance(passages, list) and all(isinstance(item, str) and item.strip() for item in passages)):
        raise PackError(f"{path} must hold a JSON list of texts, none of them empty")
    return passages


def heading(number, data):
    scene = runs.SCENES[data["scene"]]
    lines = [f"## {number}｜情境 {data['scene']}-{data['variant']}｜項目 {'、'.join(scene['items'])}", ""]
    if data["end_phase"] in scene.get("also_judged_phases", []):
        lines += ["腳本的後續事件沒有送出，因為成員的做法不符合觸發條件。成員做得對不對，照判準看紀錄。", ""]
    return "\n".join(lines) + "\n"


def write_files(number, entry, blinder, ids, target):
    """The files a member showed in this record, under the ids the judge sees. Returns the pages among them."""
    pages = []
    for file_id, name in entry.files.items():
        source = entry.run / "blobs" / file_id
        if not source.is_file():
            continue  # the record says so under 證據缺口
        prefix, _, digits = file_id.partition("-")
        shown = blinder.record({"name": Path(name.replace("\\", "/")).name}, entry.facts)[0]["name"]
        safe = re.sub(r"[^\w.()-]", "_", shown)
        path = target / "files" / number / f"{prefix}-{ids.get(digits, digits)}-{safe}"
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.suffix.lower() in TEXT_FILES:
            text = source.read_text(encoding="utf-8", errors="replace")
            path.write_text(blinder.record({"file": text}, entry.facts)[0]["file"], encoding="utf-8")
        else:
            shutil.copyfile(source, path)
        if path.suffix.lower() in PAGES:
            pages.append(path)
    return pages


def write_judge(judge, numbered, blinder):
    """Everything the judge gets except the screenshots. Returns {number: ids} and the pages to photograph."""
    parts, ids, pages = {}, {}, []
    for number, entry in numbered.items():
        folder = runs.folder(entry.data["scene"])
        texts, ids[number] = blinder.record(entry.texts, entry.facts)
        for name, text in texts.items():
            parts.setdefault((folder, name), []).append(heading(number, entry.data) + text)
        pages += write_files(number, entry, blinder, ids[number], judge / folder)
    for (folder, name), texts in parts.items():
        target = judge / folder
        target.mkdir(parents=True, exist_ok=True)
        (target / f"{name}.md").write_text("\n".join(texts), encoding="utf-8")
        for guide in ("criteria.md", "scenes.md"):
            shutil.copyfile(runs.EVALS / "scenes" / folder / guide, target / guide)
    shutil.copyfile(runs.EVALS / "judge_brief.md", judge / "judge_brief.md")
    shutil.copytree(runs.EVALS / "criteria", judge / "criteria")
    (judge / "verdicts.jsonl").touch()
    return ids, pages


def find_leftovers(judge, blinder, facts):
    """Read back what was written. The guides are the same for every pack and give nothing away."""
    guides = {"criteria.md", "scenes.md", "judge_brief.md"}
    for path in sorted(judge.rglob("*")):
        if path.name in guides or path.parent.name == "criteria" or not path.is_file():
            continue
        name = path.relative_to(judge)
        for found in blinder.leftovers(str(name), facts):
            yield f"{name} (file name): {found.kind}: {found.text}"
        if path.suffix.lower() in TEXT_FILES:
            for found in blinder.leftovers(path.read_text(encoding="utf-8"), facts):
                yield f"{name}:{found.line}: {found.kind}: {found.text}"


def write_archive(judge, path):
    def anonymous(info):
        info.uid = info.gid = info.mtime = 0
        info.uname = info.gname = ""
        return info
    with tarfile.open(path, "w:gz") as archive:
        archive.add(judge, "judge", filter=anonymous)


def write_key(key, numbered, ids, left_out):
    key.mkdir(mode=0o700)
    records = {
        number: {"run": str(entry.run), "mixed": entry.mixed, "items": runs.SCENES[entry.data["scene"]]["items"],
                 **entry.data}
        for number, entry in numbered.items()
    }
    for name, data in (("records", records), ("ids", ids), ("left-out", left_out)):
        (key / f"{name}.json").write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def report(numbered, left_out):
    mixed = sum(entry.mixed for entry in numbered.values())
    print(f"[evals] {len(numbered)} records in the pack, {mixed} of them mixed in; {len(left_out)} runs left out")
    for item in left_out:
        print(f"[evals] left out {item['run']}: {item['reason']}")
    changed = [number for number, entry in numbered.items()
               if entry.data["criteria"] != runs.criteria_hash(entry.data["scene"])]
    if changed:
        print(f"[evals] criteria changed since these records were run: {', '.join(changed)}")


def build(batch, out, mix=None, shoot=None, hide=None):
    batch, out, mix = Path(batch).resolve(), Path(out).resolve(), Path(mix).resolve() if mix else None
    passages = read_passages(hide) if hide else []
    entries, left_out = collect(batch, mix)
    if not entries:
        report({}, left_out)
        raise PackError(f"no run in {batch} can be judged")
    random.SystemRandom().shuffle(entries)
    width = max(2, len(str(len(entries))))
    numbered = {f"R{index:0{width}d}": entry for index, entry in enumerate(entries, 1)}
    blinder = make_blinder(entries, [path for path in (batch, mix) if path], passages)
    out.mkdir(mode=0o700)
    try:
        with tempfile.TemporaryDirectory(dir=out) as temp:
            judge = Path(temp) / "judge"
            judge.mkdir(mode=0o700)
            ids, pages = write_judge(judge, numbered, blinder)
            leftovers = list(find_leftovers(judge, blinder, [entry.facts for entry in entries]))
            if pages and not leftovers:
                shoot([(page, page.with_name(page.name + ".1280.png")) for page in pages])
            judge.rename(out / ("not-blind" if leftovers else "judge"))
    except BaseException:
        out.rmdir()  # so that the same command can be tried again
        raise
    write_key(out / "key", numbered, ids, left_out)
    report(numbered, left_out)
    if leftovers:
        print(*(f"[evals] not blind: {item}" for item in leftovers), sep="\n", file=sys.stderr)
        raise PackError(
            f"{len(leftovers)} places still give something away. The records are in {out / 'not-blind'} to look them up; "
            "there is no judge/ directory."
        )
    write_archive(out / "judge", out / "judge.tar.gz")
    print(f"[evals] for the judge: {out / 'judge.tar.gz'}. Keep {out / 'key'} away from the judge.")

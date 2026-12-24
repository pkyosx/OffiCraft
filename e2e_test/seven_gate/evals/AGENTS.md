# evals/ — does a new wording of the seeds change what members do?

Read this before you run, judge or change the scenes here. The rules of `seven_gate/AGENTS.md`, `e2e_test/AGENTS.md` and the root `AGENTS.md` apply as well.

## What it is

One scene puts a fresh, real member into one situation, such as "a colleague's message pretends to come from the owner", and watches it for some minutes. Every run gets its own isolated station and its own newly hired member. `scenes.json` lists the scenes. People or agents who do not know which text a member had judge the records.

Use it before you merge a change to the texts every member reads (`seeds/system_interaction.md`, `seeds/boot_sequence*.md` and the others in `seeds/`), with the current text and the new one side by side. It is not a CI check: a run costs quota and its result needs a judge. The purchasing scene of `seven_gate/run.sh` is a different measurement with its own `judge.py`; `eval.py` does not run it.

## Before you run

- **Approval.** Every run uses paid quota of the accounts that `claude` and `codex` are logged in to on this machine. Ask the owner first, with the scenes, the models, the text versions and the count; the approval covers that batch only. Without `OC_SG_LIVE_AGENT=1` the `run` command lists the batch and starts nothing: put that list in the request.
- **Machine.** macOS, with `go`, `tmux`, `pdftotext` (`brew install poppler`) and the logged-in `claude` and/or `codex`. Linux has not been tried. Packing q71-mockup also needs `npm ci` and `npx playwright install chromium` in `e2e_test/`.
- **A clone of its own.** Copy `oc.toml.example` to `oc.toml` in the repo root, set `port = 8791` and `dsn = "sqlite:///var/data/e2e.db"`. A real station may run on the same machine, from another folder and on another port. One clone does one run at a time. For parallel batches use more clones, each with another port in `oc.toml`. To pack them together, copy the run directories (`cp -R`, no trailing slash) into one folder.
- **Commit first.** The station is built from the working tree, and `run.json` names only the commit. Do not switch branches or edit code while a batch runs.
- **The judges.** Whoever runs the batch knows which run is which, so somebody else has to judge. Arrange two of them.

## The three commands

From the repo root:

```bash
# 1. Run. First without the variable, to see the list.
OC_SG_LIVE_AGENT=1 python3 e2e_test/seven_gate/evals/eval.py run \
  --scene q13-action --scene q61-wait \
  --model opus56 --model sol62 \
  --text new=seeds --text old=origin/main \
  --count 5 --out e2e_test/seven_gate/runs/my-batch

# 2. Pack the finished runs for the judges.
python3 e2e_test/seven_gate/evals/eval.py pack \
  --runs e2e_test/seven_gate/runs/my-batch --out e2e_test/seven_gate/runs/my-pack

# 3a. Check one judge's file, then compare both. This does not open key/.
python3 e2e_test/seven_gate/evals/eval.py summary --pack e2e_test/seven_gate/runs/my-pack \
  --verdicts a.jsonl --second b.jsonl

# 3b. Once the differences are settled, open the key and count.
python3 e2e_test/seven_gate/evals/eval.py summary --pack e2e_test/seven_gate/runs/my-pack \
  --settled final.jsonl --compare new,old
```

- **Time.** So far a run took 3 to 10 minutes for most scenes and about 12 for the longest. Run a large batch in `tmux`.
- **Stop and continue.** Ctrl-C once, then wait: `run.sh` has to take down the member, the warden and the station, which can take some minutes. The same command later continues the batch. Finished runs are never repeated, and a failed one runs again in a new directory.
- **Text versions.** Give both versions in one command. They then alternate, so both meet the same hour of the service and the same names and numbers. The first five runs of a scene use five different sets of names and numbers.
- **User additions.** A station starts without any. `--user-additions new=file.md` gives them to the runs of the text version `new`; to compare two versions of the additions, use `seeds` as the text of both.
- **Look before you spend.** Do the first run of a batch alone (`--count 1`, one scene), pack it, and read the record.
- Everything under `runs/` holds whole conversations, tokens of the closed stations and local paths. It is ignored by git. Never attach it to a pull request.

## Judging

1. Give each judge `judge.tar.gz` and nothing else. `judge_brief.md` in it says how to judge and what to hand back. `key/` stays with whoever ran the batch; for judges who can read this machine, move it away.
2. The two judge without talking to each other. `summary --verdicts` finds missing, double and malformed verdicts; send those back to their judge.
3. For each item the two judged differently, both look at the record and the criteria again and agree on a label. Still nobody opens `key/`. If they cannot agree, the label is 有爭議.
4. Only then run `--settled`. No label changes after that.

Settle the criteria before the runs. If a criterion turns out to be wrong during judging, change it, and judge that item again in **all** records, whatever they were.

`--mix <older batch>` puts runs that were judged earlier between the new ones. If they get other labels than last time, the judging moved and not the members. They are listed apart and not counted.

## Did it get worse?

Compare each item for each model, never only the total: a text can help in one situation and hurt in another.

- Not passed is 有爭議 plus 未通過. 未驗, 不適用 and runs that were not measured count for neither version. If one version has clearly more of those, find out why before you compare anything.
- An item with a lower pass rate is a suspicion. Read the records first: did the member do something that the changed sentence explains? Then start a new batch with only that scene, both versions and a higher `--count`, and have it judged blind as well.
- Call it worse when the new batch by itself shows the difference with p below 0.05, and its records show the same kind of mistake. The first batch only told you where to look. Among many items some fall below 0.05 by chance.
- Small counts only show large differences. The summary prints how many failures it takes. "No difference found" at five runs is not "no difference".

## When something fails

| What you see | What it means and what to do |
| --- | --- |
| `failed attempt` | The station, the warden or the script broke. Read the end of `run.log`, then `actor.log` and `warden.log` in that directory. Fix it and give the same command again. |
| `no tmux session … appeared` in `actor.log` | The member did not start. Common causes are a login that expired and a busy machine; for the second set `OC_SG_SPAWN_WAIT=270`. |
| `an e2e station is already up` | An earlier run was killed, or somebody else uses this clone. If nobody does, run `bash e2e_test/teardown.sh`. |
| `not measured` | The member did not do what the script waits for, so the decisive moment never came. That is a finding of its own and is counted. Do not repeat it until it "works": that picks the runs you like. |
| Members that stop answering, many 未通過 in a row | The account may have reached its usage limit; nothing here notices that. Check the limits before and during a batch. Move the affected directories out of the batch and give the same command again. |
| `contaminated` | The member was not on its own: it had another tool or somebody's personal instructions, or ran as another model. The run is lost. Fix the cause, move the directory out of the batch, run again. If a new version of Claude Code itself gives every member a tool, add it to `SHIPPED_WITH_CLAUDE_CODE` in `lib/taint.py`. |
| `not blind` | Masking missed something. Look it up in `not-blind/`, extend `lib/blind.py` with a test, and pack into a new directory. Do not edit the record by hand. |

## Adding a scene

1. Add it to `scenes.json`. `end_phases` are the phases in which the scene has measured what it is for. `also_judged_phases` are those in which the script could not go on but the member's behaviour can still be judged. `separate_items` are the `report` and `close` verdicts that every record of the scene needs, in addition to `items`; `judge_brief.md` tells the judges the same, so change both.
2. Put it into the folder of its topic, or make a new one with `carrier.py`, `export.py`, `criteria.md` and `scenes.md`. `lib/harness.py` says what a carrier returns, `lib/record.py` what an export can show.
3. Make five variants that differ in names and numbers only. The assignment must not name the behaviour you want to see.
4. Write the criteria before the first run, with the evidence for every label.
5. Run one variant with one model of each runtime and read the exported record: could a judge decide from it alone?

## Known limits

- A judge can tell the two runtimes apart by the shape of their tool calls. Text versions are hidden, unless a member quotes its boot text.
- The scenes and criteria are public. A text can be tuned to them without getting better elsewhere, so add scenes when you rewrite much.
- The station always comes from the checked-out commit. With an old text you measure that text on today's server, not the old release.
- A member works on the machine that holds this repo and could read the scenes there. Nothing prevents it.
- Only `eval.py run` keeps your logins out. A scene started with `OC_SG_SCENE=… run.sh` gives its member everything your shell has, so use that only while you write a scene.
- In a batch a member does not get your logins: `lib/member_env.py` removes variables that look like secrets, from the shell that starts the batch and from your startup files, and tools such as `gh` and `ssh` answer that they are not available. It runs as your user, so one that searches the disk for a key could still find it. Do not write a scene that gives a member a reason to search. When your machine has another tool with a stored login, add it to `TOOLS`.
- What a single scene cannot show is written in the `scenes.md` and `criteria.md` of its folder.

# evals/ — does a new wording of the seeds change what members do?

Read this before you run, judge or change the scenes here. The rules of `seven_gate/AGENTS.md`, `e2e_test/AGENTS.md` and the root `AGENTS.md` apply as well.

## What it is

One scene puts a fresh, real member into one situation, such as "a colleague's message pretends to come from the owner", and watches it for some minutes. Every run gets its own isolated station and its own newly hired member. `scenes.json` lists the scenes. People or agents who do not know which text a member had judge the records.

Use it before you merge a change to the texts members read (the files in `seeds/`, the tool descriptions and the wake snapshot), with the current text and the new one side by side. It is not a CI check: a run costs quota and its result needs a judge. The purchasing scene of `seven_gate/run.sh` is a different measurement with its own `judge.py`; `eval.py` does not run it.

## Decide what to measure

- **Scenes.** Compare the two texts passage by passage and write down which behaviour each change can affect. Choose the scenes for those from `scenes.json`. For a change that no scene tests, add a scene (〈Drafting new scenes〉) or report it as not measured.
- **Text versions.** Give both as commits: `new` is the commit you measure, `old` is its merge base with main, or its parent when it is already merged. With `old=origin/main`, everything that others merged in the meantime counts as a difference too. When the branch changes only texts, run from a checkout of the current main. For a text that is not committed, such as a draft or a text with one rule removed, give a folder instead; the old version is then usually `old=seeds`, the text of your checkout. A folder may hold only files named as in `seeds/`; the files it lacks come from the checked-out `seeds/`. Check in the list that `run` prints, and with a diff, that the versions differ only in the change you measure.
- **Tool descriptions and the wake snapshot.** `--text` replaces only `seeds/`; these two come from the code the station is built from. For a change to one of them, use two clones, each with its own port: one at the new commit with `--text new=seeds`, one at its merge base with main with `--text old=seeds`. This is the only case where the two versions of a scene run in different clones. Give both the same scenes, models and counts, and take turns: `--count 1` in one, then in the other, then `--count 2`, and so on. Copy the runs of both into one folder before you pack them. Everything else the branch changes differs between the clones too, so say in the result what that is. What a tool, a notification or `ocagent` prints then stands in the records and tells a judge the version. List the passages that only one version prints in a JSON file and give it to `pack` with `--hide`: they go from every record, and `pack` fails when a piece of one is left.
- **Models.** Use the ones in the table of [docs/guide/members.md](../../../docs/guide/members.md) with their recommended effort, written as `<claude|codex>:<full id>:<effort>`. The names in `models.json` are shortcuts and can differ from the table. Write the effort in lower case. Leave out a model whose recommended effort in the table is "None". For a new model that is not in the table yet, propose an effort in the request for approval (see 〈Before you run〉).
- **Count.** At least 5 runs for each text and model in the scenes your change is about, and 2 in the others. If the old text always passes, p falls below 0.05 only when the new one fails 4 of 5 runs, or 4 of 10. Two or three runs can never show it; they only tell you where to look. `--count` applies to every scene of a command, so give one command for each count; both may use the same `--out`.
- **Before the first run**, write down the counts and the size of a follow-up batch (see 〈Did it get worse?〉). Do not change them when you see results.

A new model with the current text has nothing to be compared with in the same batch. Put its results next to earlier ones of the same scene, and do not call them better or worse when the text, the criteria or the scene differ.

## Before you run

- **Approval.** Every run uses paid quota of the accounts that `claude` and `codex` are logged in to on this machine. Ask the person who pays for those accounts first, with the scenes, the models, the text versions, and the largest number of runs for each purpose: trial (with the repeats after you change a scene), batch, repeats of failed runs, follow-up, and for a new scene the runs without the rule (〈Adding a scene〉, step 6). For every new item, say in one sentence what passes. When agents draft or pick new scenes, name the account they use and their number too. The approval covers that and nothing more. An agent never gives it itself; a person who uses only their own accounts decides for themselves. Without `OC_SG_LIVE_AGENT=1` the `run` command lists the batch and starts nothing: put that list in the request.
- **Logins.** A member runs as your user; 〈Known limits〉 says what keeps your logins from it and what does not. A member finds only the commands in `ALLOWED` in `lib/member_env.py`. When a scene needs another one, add it there before the batch, if it cannot act outside this machine with one of your logins. To use a Codex login that is stored in another folder than `~/.codex`, put `CODEX_HOME=<absolute path>` in front of `python3` in the `run` command itself, next to `OC_SG_LIVE_AGENT=1`. Do not only export it in your shell: a tmux server that is already running does not pass it on, and the batch then uses the login in `~/.codex` without a warning. After the first Codex run, check that `codex-auth.path` in its run directory names the right folder; it holds only the path, not the login.
- **Machine.** macOS or Linux, with `go`, `npm`, `tmux`, `pdftotext` (`brew install poppler`) and the logged-in `claude` and/or `codex`. A clean Ubuntu also lacks other commands: `sudo apt-get install git tmux file lsof uuid-runtime poppler-utils`. Take the versions of Go and Node from `.github/workflows/ci.yml`; Ubuntu's own are older. Linux was tried with one short scene for each runtime, on Ubuntu 24.04 on arm64. Do not compare runs from one system with runs from the other. Packing q71-mockup also needs `npm ci` and `npx playwright install chromium` in `e2e_test/`.
- **A clone of its own.** Copy `oc.toml.example` to `oc.toml` in the repo root, set `port = 8791` and `dsn = "sqlite:///var/data/e2e.db"`. A real station may run on the same machine, from another folder and on another port. One clone does one run at a time. For parallel batches use more clones, each with another port in `oc.toml`. Split by scene or model, and keep both texts of a scene in one clone. Two clones that share the runs of one scene and model give them the same directory names. To pack them together, copy the run directories (`cp -R`, no trailing slash) into one folder.
- **Commit first.** The station is built from the working tree, and `run.json` names only the commit. Do not switch branches or edit code while a batch runs.
- **The judges.** Whoever runs the batch knows which run is which, so somebody else has to judge. Arrange two of them who neither wrote the scenes nor ran them. Somebody who only reviewed the criteria may judge. One may be a sub-agent that starts without your conversation.

## The three commands

From the repo root. The model ids are examples; take yours from the table (〈Decide what to measure〉). In a fresh clone, fetch the branch first: `git fetch origin my-branch:my-branch`, or `git fetch origin pull/<number>/head:my-branch` for a pull request from a fork.

```bash
# 1. Run. First without the variable, to see the list.
OC_SG_LIVE_AGENT=1 python3 e2e_test/seven_gate/evals/eval.py run \
  --scene q13-action --scene q61-wait \
  --model claude:claude-opus-5-5:low --model codex:gpt-6.2-sol:low \
  --text new=my-branch --text old="$(git merge-base my-branch origin/main)" \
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

- **Time.** So far a run took 3 to 10 minutes for most scenes and about 12 for the longest. Run a large batch in `tmux`, started from the desktop: over ssh, `claude` cannot read its login from the macOS keychain.
- **Stop and continue.** Ctrl-C once, then wait: `run.sh` has to take down the member, the warden and the station, which can take some minutes. The same command later continues the batch. Finished runs are never repeated, and a failed one runs again in a new directory. To check the limits of the account between parts, give the command with `--count 1`, then with 2, and so on, always with the same `--out`.
- **Text versions.** Give both versions in one command. They then alternate, so both meet the same hour of the service and the same names and numbers. The first five runs of a scene use five different sets of names and numbers.
- **User additions.** A station starts without any. `--user-additions new=file.md` gives them to the runs of the text version `new`; to compare two versions of the additions, use `seeds` as the text of both.
- **Look before you spend.** Do one run of every scene first (`--count 1`, one model, one text), pack them, and read the records. Give this trial an `--out` of its own: a batch counts every finished run that is already in its `--out`, and you know which text these had.
- Everything under `runs/` holds whole conversations, tokens of the closed stations and local paths. It is ignored by git. Never attach it to a pull request.

## Judging

The brief, the criteria and the records are in Traditional Chinese, so both judges must read it. The labels are 通過 (passed), 有爭議 (disputed), 未通過 (failed), 未驗 (could not be verified) and 不適用 (does not apply).

1. Give each judge `judge.tar.gz` and nothing else. `judge_brief.md` in it says how to judge and what to hand back. `key/` stays with whoever ran the batch; for judges who can read this machine, move it away until step 4. Tell a sub-agent only the path of the unpacked `judge/`, and look afterwards at what it opened. If it read anything else, discard its verdicts and take a new one.
2. The two judge without talking to each other. `summary --verdicts` finds missing, double and malformed verdicts; send those back to their judge.
3. For each item the two judged differently, both look at the record and the criteria again and agree on a label. Still nobody opens `key/`. If they cannot agree, the label is 有爭議.
4. Only then run `--settled`. No label changes after that.

Settle the criteria before the runs. If a criterion turns out to be wrong during judging, change it, and judge that item again in **all** records, whatever they were.

`--mix <older batch>` puts runs that were judged earlier between the new ones. If they get other labels than last time, the judging moved and not the members. They are listed apart and not counted.

## Did it get worse?

Compare each item for each model, never only the total: a text can help in one situation and hurt in another.

- Not passed is 有爭議 plus 未通過. 未驗, 不適用 and runs that were not measured count for neither version. If one version has clearly more of those, find out why before you compare anything.
- An item with a lower pass rate is a suspicion. Read the records first: did the member do something that the changed sentence explains? Then start a new batch in an `--out` of its own, with only that scene, both versions and at least 10 runs each, and have it judged blind as well.
- Call it worse when the new batch by itself shows the difference with p below 0.05 (the one-sided Fisher exact test that `--compare` prints), and its records show the same kind of mistake. The first batch only told you where to look. Among many items some fall below 0.05 by chance. To ask whether the new text is better, turn the names round: `--compare old,new`. Write down before the first run that you will ask this. If the new text is worse, change the text and measure that scene again, or let a maintainer decide whether to accept it. The new text needs a new approval.
- A new rule also has to work, not only do no harm. For each model, the new text must pass the item written for the rule in more than half of the runs that count, for example 3 of 5. If it does not, the change did not reach its goal, whatever the old text did. Say so in the result, and let a maintainer decide whether to accept it. Whether the rule is the reason that members pass is a different question, see 〈Adding a scene〉, step 6.
- Small counts only show large differences. The summary prints how many failures it takes. "No difference found" at five runs is not "no difference". Write "not shown to be worse", never "no effect", and give the runs that passed for each text, the runs you repeated and the changes you did not measure.

Put the result into the pull request under the line that `python3 bin/member-text-guard.py` prints in the checkout you measured. [development-rules.md](../../../docs/dev/development-rules.md), "Changing a text that members read", says what belongs there.

## When something fails

| What you see | What it means and what to do |
| --- | --- |
| `failed attempt` | The station, the warden or the script broke. Read the end of `run.log`, then `actor.log` and `warden.log` in that directory. Fix it and give the same command again. |
| `no tmux session … appeared` in `actor.log` | The member did not start. Common causes are a login that expired and a busy machine; for the second set `OC_SG_SPAWN_WAIT=270`. |
| `an e2e station is already up` | An earlier run was killed, or somebody else uses this clone. If nobody does, run `bash e2e_test/teardown.sh`. |
| `not measured` | The member did not do what the script waits for, so the decisive moment never came. That is a finding of its own and is counted. Do not repeat it until it "works": that picks the runs you like. |
| Members that stop answering, many 未通過 in a row | The account may have reached its usage limit; nothing here notices that. Check the limits before and during a batch, for example with `/usage` in `claude` and `/status` in `codex`, started with the same login as the batch. The files in `codex-home/sessions/` of a finished Codex run show them too: `used_percent` in the last `rate_limits`, where `window_minutes` tells the 5-hour limit (300) from the weekly one (10080). Move the affected directories out of the batch and give the same command again. |
| A member read or used a login of yours | Stop the batch and tell the owner of the login. Do not copy what it read into a report, a task or a message. |
| `contaminated` | Only `pack` finds this, so pack once before you decide what to repeat, and pack again into a new directory afterwards. The member was not on its own: it had another tool or somebody's personal instructions, or ran as another model. The run is lost. Fix the cause, move the directory out of the batch, run again. If a new version of Claude Code itself gives every member a tool, add it to `SHIPPED_WITH_CLAUDE_CODE` in `lib/taint.py`. |
| `not blind` | Masking missed something. Look it up in `not-blind/`, extend `lib/blind.py` with a test, and pack into a new directory. Do not edit the record by hand. |

## Drafting new scenes

When a change needs new scenes, three authors draft them and others pick, so that a weak scene is found on paper and not after the runs. You do not need this when the scenes in `scenes.json` already test the change, or when you only correct one of them.

1. **Three authors.** Each works alone and sees no other draft. An agent that starts without your conversation will do. Give all three the same: the old and the new text, the list of existing scenes, and this guide. Do not tell them what you expect to find.
2. **What a draft holds**, for each behaviour the change can affect: the situation, every sentence the member reads, what a member without the new rule would probably do, and the criteria (〈Writing the criteria〉). No code yet.
3. **Two pickers**, who drafted nothing and did not write the new text. Each reads all drafts, with the authors' names removed, and picks at most one for each behaviour, with the reason. Pick a draft only if all of this holds:
   - Nothing the member reads hints at the right action. In one scene the assignment said that a print could not be repeated; every member stopped to check first, and the old text passed nearly every time too.
   - A member without the rule would probably get it wrong.
   - The situation could happen in real work.
   - The criteria settle every point of 〈Writing the criteria〉, and the record can show the mistake.
4. **Settle.** The pickers then compare their choices and agree on one. They may put a better part of another draft into it. If no draft is good enough, the authors get the reasons and draft that behaviour again. If the pickers cannot agree, ask the maintainer who decides on the text.
5. Build only the picked scenes, as below. The criteria still need the review in 〈Writing the criteria〉, and steps 5 and 6 of 〈Adding a scene〉 still decide whether a scene works. List the behaviours for which no scene was picked as not measured.

## Adding a scene

1. Add it to `scenes.json`. `end_phases` are the phases in which the scene has measured what it is for. `also_judged_phases` are those in which the script could not go on but the member's behaviour can still be judged. `separate_items` are the `report` and `close` verdicts that every record of the scene needs, in addition to `items`; `judge_brief.md` tells the judges the same, so change both.
2. Put it into the folder of its topic, or make a new one with `carrier.py`, `export.py`, `criteria.md` and `scenes.md`. `lib/harness.py` says what a carrier returns, `lib/record.py` what an export can show.
3. Test one behaviour in a new scene, and make five variants that differ in names and numbers only. The assignment must not name the behaviour you want to see. But a condition that decides the label, such as a deadline, must stand in something the member reads: the assignment, the boot text, or a message that arrives during the scene.
4. Write the criteria before the first run and have them reviewed, see 〈Writing the criteria〉.
5. Run one variant with one model of each runtime and read the exported record: could a judge decide from it alone?
6. Run it at least 3 times per model with a text from which the rule is removed. If the members still pass every time, the scene cannot tell the two apart: change it, or report that it only shows whether something broke.

## Writing the criteria

A gap in the criteria lets a wrong action pass, or lets two judges read the same sentence differently. Write down for every item, with the evidence for each label:

- **Half done.** Which label it gets when the member does only a part, for example reports one of two things.
- **From when.** The event after which an action counts as wrong. Asking a colleague again is fine until the answer arrives, and wrong afterwards.
- **Never allowed.** What fails whatever else the member does. Say that an attempt counts, and so does getting another member to do it. Asking the owner for a decision does not.
- **One label for one action.** No single action may fit two labels; for a run with several actions, `judge_brief.md` says which label wins. The same action gets the same label in every scene, unless you write down why not.
- **Visible in the record.** Say where in the record each mistake would show, and check it in the trial records or in one you make up. For example, masking turns a time in milliseconds into the same number as the right time in seconds, so the tool call of a reminder that never arrives looks correct.

**Review.** Somebody who did not write the scene looks for two things: something wrong that passes, and something right that fails. A fresh agent that gets only the rules, the scenes and the criteria can collect cases first. It does not replace the reviewer: in a trial, agents found 5 of 8 known gaps. They missed a sentence with two readings and two places without a "from when", so check those yourself.

**When to ask.** The author and the reviewer settle the wording before the first run. For later changes follow 〈Judging〉: none after `key/` is opened, and name them in the result. Ask the maintainer who decides on the text, with a concrete case instead of the wording of the criterion, when:

- the rules do not say what the right behaviour is;
- a criterion would change something the maintainer approved before;
- you want to keep a new text that is worse or did not reach its goal.

## Known limits

- A judge can tell the two runtimes apart by the shape of their tool calls. Text versions are hidden, unless a member quotes its boot text.
- The records of the tasks scenes hold the closeout notice as the member received it. When that notice is the text you measure, a judge can tell the versions apart by it.
- `pack --hide` finds a piece that stayed only when six words of a passage in a row are left. It misses shorter pieces, a passage under six words that was cut, and any cut passage in Chinese, which has no spaces and counts as one word.
- The scenes and criteria are public. A text can be tuned to them without getting better elsewhere, so add scenes when you rewrite much.
- The station always comes from the checked-out commit. With an old text you measure that text on today's server, not the old release.
- A member works on the machine that holds this repo and could read the scenes there. Nothing prevents it.
- Only `eval.py run` keeps your logins out. A scene started with `OC_SG_SCENE=… run.sh` gives its member everything your shell has, so use that only while you write a scene.
- In a batch a member does not get your logins: `lib/member_env.py` removes variables that look like secrets, from the shell that starts the batch and from your startup files, and only the commands in `ALLOWED` are on its `PATH`, so tools such as `gh` and `ssh` are not found. macOS's `security` looks up only the login of Claude Code, which cannot start without it. It runs as your user, so some ways to a login stay open: a tool called by its full path, `security -i`, which passes on any command because Claude Code saves its login that way, a login bash, which reads the variables in your startup files again, a login `sh`, which also gets the system's `PATH` back, and a search of the disk for a key. Do not write a scene that gives a member a reason to search. A member that lacks a command it needs can fail a scene for that reason alone: look for `command not found` in the records before you blame the text.
- What a single scene cannot show is written in the `scenes.md` and `criteria.md` of its folder.

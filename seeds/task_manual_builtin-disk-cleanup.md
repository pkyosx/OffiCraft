# Background

The Disk figure on "Monitor › Machines" is the size of the OffiCraft folder on that machine: `~/.officraft`, or `~/.officraft-<namespace>` for a station installed with a namespace. If the station keeps its database outside that folder, the figure also counts the database, its backups and its old copies. This task frees space in what the figure counts, on one machine. The only exception is a setting in step 3, which can affect other machines.

`get_monitoring` returns the figure as the machine's `disk_usage`: the size of each category, and of each folder under `agents/`, which holds one working directory per member, with the member's `roster_status`. The categories are handled differently:

| Category | How to handle it |
|---|---|
| Member workspaces (`workspaces`) | Nobody cleans these up automatically, except each folder's own `trash/`. Most of the work is here. |
| Upgrade leftovers (`old_version_backups`) | Also holds old copies of the database that someone made by hand, and `release-backups/`. Nothing deletes those; check each one. Leave `ocserverd.bak` and the `.prev` files, which are the way back to the previous version, and any `.partial` file, which a running backup may be writing. |
| Old database copies (`old_database_copies`) | The same copies, listed separately when the database is outside the OffiCraft folder. Check each one. |
| Other (`other`) | Mostly the running programs, keys and settings. Propose only a file or folder whose origin you have established. An attachment database that someone moved aside is counted here. |
| Automatic database backups (`backups`) | Never delete these files. The setting "Backups kept" decides how many there are. It counts per pool: scheduled and manual backups are one pool, pre-upgrade backups another, so up to twice that many exist. See step 3. |
| Logs (`logs`) | Never delete these files. The setting "Log retention" decides how long the daily ones are kept; see step 3. |
| Database (`database`) | The database and the attachment database (`officraft-attachments.db`), both in use. Never touch them. |

# What must never be deleted

These stay even when they are on a list the Owner approved. Take the item off and tell the Owner.

- The two databases in use: the database file, the attachment database `officraft-attachments.db` in the same folder, and the `-wal` and `-shm` files beside each. The attachment database holds the content of every attachment, and no backup includes it.
- Keys, tokens and settings of the station, the warden and active members, including the files OffiCraft put at the top of an active member's folder (such as `.oc-token`, `officraft-mcp.json`, `settings.json` and `ocagent`).
- Code that exists only on this machine: uncommitted or untracked files, stashes, and commits that are not on the remote. Exception: it may be proposed, and deleted once the Owner approves, when a copy is in a task's Artifacts and a restore of it contained every commit, stash and file that exists only here (`git bundle --all` includes only the newest stash). Never put keys or tokens in the copy, and check its commits for them too. Whatever the copy leaves out, such as a `.env` file, stays on the machine: propose only the parts that the copy covers.
- Data of a task that is not closed, whoever executes it. Exception: files that can be produced again, such as dependencies, build output and copies of code, and code covered by the exception above may be proposed, and deleted once the Owner approves, when the executor of every open task that uses them confirms that no remaining step needs them. Name the task in the list.
- Anything a running program uses. A service can run from a member's folder, even from the folder of a member who has left.
- The only copy of a result someone still needs. Put it on the Server first: in the task's Artifacts if the task is open, otherwise in chat to the Owner.

# Who does the work on the machine

You may not be running on this machine, and a member may not go through another member's folder on its own initiative. Assign the folders like this:

| Folder | Who checks it and deletes from it |
|---|---|
| Of an active member who runs on this machine | That member. |
| Of an active member who runs on another machine | That member decides what can go. If it can run commands on this machine, it also measures and deletes; otherwise the helper does that. |
| Of a member who has left (`removed`) or whom the roster does not know (`unknown`), and everything outside `agents/` | The helper. |

The **helper** is you if you run on this machine. Otherwise it is an online member who runs on it: a staff member if there is one, because an outsource member leaves when its own task closes.

- **Asking**: state the folder, what to report, the rules in "What must never be deleted", that nothing may be deleted yet, and when you expect the answer. Do not interrupt a member's current work. If there is no answer after one reminder, report the folder as not checked.
- **Offline member**: do not wake it for this on your own. Report its folder as not checked, with its size; step 3 asks the Owner whether to wake it.
- **The helper is needed, but no member is online on the machine**: open a decision card: wake a member who runs there, if there is one; create an outsource task on that machine, which uses quota; or leave the machine as it is. Put what the Owner needs to confirm that task on the same card. One outsource task covers both checking and deleting, and stays open until the approved items are gone.
- **The machine is offline**: open a decision card: wait until it is back, or end this task.

# SOP

## 1. Read the current usage

Read the machine's `disk_usage` with `get_monitoring`. If it has not been measured yet, wait for the first measurement. If a size is null, that part could not be measured: use the next measurement, and if it is null again, have the helper measure it as described in step 2. Record the total, every category, the free disk space, `measured_at` and `database_measured_at`.

These sizes are in bytes. Give every size in GB of 1024 × 1024 × 1024 bytes, as the Monitor page does, and ask everyone who measures to do the same: divide a `du -sk` result by 1024 twice.

Choose which folders under `agents/` to check, largest first. Stop when the chosen ones make up 90% of all their sizes together, or at 30 folders. Report the rest in one line, with their number and total size.

Assign every chosen folder as described in "Who does the work on the machine". Assign "Upgrade leftovers", "Old database copies" and "Other" to the helper when they are larger than 1 GB.

**Completion condition**: the task records the starting figures, what will be checked, and by whom.

## 2. Find out what can go

Nothing is deleted in this step.

Whoever checks a folder starts with its largest subfolders. Other members are working on the same machine, so measure one folder at a time at low priority: `taskpolicy -b du -sk <path>` on macOS, `nice -n 19 du -sk <path>` on Linux.

Things that can be produced again are usually safe to propose: installed dependencies, build output, caches, downloaded installers and images, and intermediate files of a finished video or report.

Check every item before you propose it:

- **Is it in use?** Look for running processes that have files open or a working directory in it, and for background services (launchd or systemd) whose configuration points into it. If a process or service runs from a project, the whole project is in use, including its installed dependencies, virtual environments, build output and data, even when no process has those files open.
- **Does an open task still need it?** List all open tasks with `list_tasks` (`open` set to `"true"`), and look for the folder's member in `executor_id` and in `reassigned_from`, and for the task ids named in the folder. An item whose task you cannot identify is undecided. If an open task uses the item, it passes only under the exception in "What must never be deleted".
- **Is there code only here?** In every Git repository, first run `git fetch --all --prune`; if that fails, the item is undecided. Then check `git log --all HEAD --not --remotes` and `git stash list` in the repository, and `git status --ignored` in the repository and in every worktree that `git worktree list` shows. Ignored files that cannot be produced again, such as `.env` files and local databases, count as the only copy. Commits of a branch that was merged and deleted on the remote count as pushed only when the last local commit is the one that was merged. A repository that has worktrees in other folders stays. Code that exists only here passes this check only under the exception in "What must never be deleted"; give the location of the copy as the way to get it back.
- **Is anything in it the only copy?** Look for results that are neither on the Server nor on a remote. An old copy of the database is always the only copy of that moment: propose it only when a newer automatic backup exists, and give its date and, if you can tell, why it was made. A copy of the attachment database is always undecided, because no backup includes attachments. A separate OffiCraft installation, such as an old test station, holds the only copy of its data, and keys that may still work: do not upload it or propose it with the other items. Step 3 asks about it on a card of its own.

Nobody comes back to the folder of a member who has left. When everything in it passes these checks, propose the whole folder as one item; otherwise propose only the parts that pass.

An item is undecided when one of these questions cannot be answered. For every other item, report the full path, its size, whose it is, what it is, why it can go, and what it takes to get it back.

If a folder cannot be checked, or is in use, until a known later time, record it as postponed with that time and go on with the rest. Give it task steps of its own for checking, a new card and deleting; steps 3 and 4 do not wait for them. After the first deletions, tell the Owner what has been deleted so far. If the folder is still not available at that time, report it as not checked.

**Completion condition**: everything chosen in step 1 has an answer: a list of items, "nothing to delete", not checked with the reason, or postponed with the time.

## 3. Ask the Owner to approve the list

Put everything in one file and attach it to a decision card. Number the items, so the Owner can name the ones to keep. The file has these parts:

- **Proposed**: path, size, whose it is, why it can go, and how to get it back. Largest first, with the total.
- **Undecided**: path, size, what is unclear, and what would settle it, for example pushing the commits to a branch the Owner names.
- **Not checked**: folders, sizes and the reason.

On the card, state how much space the proposed items free, that deletion cannot be undone, and which item is the hardest to get back. Offer: delete all proposed items; delete only the items that can be produced again, which leaves out code that only a copy can bring back; delete nothing.

A step of the task waits for only one card, so give every further card of this step a task step of its own:

- **Folders not checked because their member is offline**: ask whether to wake that member. If the Owner agrees, repeat step 2 for those folders and put what is found on a new card.
- **A separate OffiCraft installation**: give it an item number, its path, and the names and sizes of what is in it, never the content of keys. Offer: keep it, or delete it with its keys and data. If the Owner chooses to delete it, it is an approved item for step 4 although it holds keys and the only copy of its data; it still must not be in use.
- **Backups or logs take up much of the space**: ask about each setting, "Backups kept" or "Log retention", on its own card: the current value, the value you propose, how much space it frees, and what is lost.
  - Backups: how far back the station can still be restored. Fewer are kept from the next finished backup on. While free disk space is below three times the size of the database file without the attachment database, backups are skipped and none are removed, so free other space first.
  - Logs: how old a problem can still be looked up. The setting applies to the station and every machine, so older logs are deleted everywhere.

Change a setting only after the Owner agrees, and read it back with `get_settings`.

**Completion condition**: the Owner has answered every card of this step, it is clear which numbered items may be deleted, and every approved setting has been read back. If no item may be deleted, go to step 5 once every postponed folder is finished.

## 4. Delete the approved items

Send each person from step 2 their approved item numbers with full paths, and the id of the answered card. They read the card with `get_reply_card` before they delete. For the listed paths, the Owner's approval stands in for the boot rule that you delete only what this run created; the rest of that rule still applies.

Right before deleting an item, check again that it is not in use and that nothing in it is newer than the list. If something has changed, skip the item and report it. For an item of an open task, the executor must also confirm again that no remaining step needs it; without that, skip the item and report it.

Delete one item at a time. Remove a Git worktree with `git worktree remove`, never with `--force`. It also deletes ignored files without a warning, so if something in the worktree must stay, such as a `.env` file, delete only the listed paths instead. Delete only what is on the approved list; anything found later needs a new card.

If a person has left in the meantime, the helper takes over their items. If they are offline or do not answer after one reminder, leave their items in place and report them as not deleted.

**Completion condition**: every approved item is confirmed gone by someone who looked for the path, or is recorded as not deleted with the reason.

## 5. Measure again and report

If nothing was deleted, report the latest measurement and do not wait for a new one. Otherwise wait for a measurement made after the deletions.

The machine measures its disk usage at the interval set in "Disk usage interval". `measured_at` is when a measurement finished, and one can take up to 15 minutes, so use the first one whose `measured_at` is at least 15 minutes after the last deletion. For database copies, look at `database_measured_at`.

Do not keep the task open for a changed setting to take effect. Report how much it is expected to free, and when the next backup is due.

Report to the Owner in chat:

- the machine's OffiCraft total and free disk space, before and after;
- how much the deleted items freed, and which approved items were not deleted and why;
- space that you know other work freed in the meantime, as a separate figure;
- what is still large: undecided items, folders not checked, backups and logs. If many folders were not checked, offer another round.

If free disk space grew by much less than the size of the deleted items, say so. The system can keep the space for a while, for example in a local snapshot or for a program that still has a deleted file open.

**Completion condition**: every postponed folder has been handled or reported as not checked, the Owner has the report, and if anything was deleted, its figures come from a measurement that started after the last deletion.

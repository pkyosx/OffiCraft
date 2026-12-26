# Background

Lore is a holding area. Members put what they learn there while they work, and it is meant to move on into the documents that members always read. This task empties the holding area for a chosen scope: every entry is either moved into the right document, retired, or kept for a stated reason.

- **What is counted**: an entry's size is its title plus its body, in characters. "Everyone" lore and a member's own lore share one cap; the lore of each task manual has a cap of its own.
- **What happens over the cap**: members read from the top (pinned first, then newest) and stop at the first entry that does not fit. That entry and everything after it are not read, and the member is not told. `list_lore_entries` marks them with `dropped`: true.
- **How to read it**: in this task, always call `list_lore_entries` with `states` set to `["pinned", "active"]`; without it, retired entries are listed and counted too. A page holds 30 entries unless `limit` asks for more, up to 200.
- **How to read the sizes**: they are filled only when the call names one scope: `everyone` alone, or one `scope_key`. Without a `scope_key`, `agent` and `manual` return `cap_chars` 0 and no `dropped`; that does not mean everything fits. A scope's own size is `chars` in the `budget_segments` row of its own kind. For a member, compare the sum of the `everyone` and `agent` rows with `cap_chars`, because they share it. `used_chars` counts only the entries that fit, so it never shows that a scope is over its cap.
- **Retiring is not deleting**: a retired entry keeps its text and can be set back to active.
- **Permissions**: changing User additions, another role's Insight, a pinned entry, or an entry someone else wrote needs the Assistant's permissions. If you do not have them, do every other step yourself, and hand the approved changes to the Assistant to apply in step 6.

# Where an entry goes

Decide by who needs it and when, not by the task it was learned in.

| Who needs it | Where it goes |
|---|---|
| Most members, whatever task they do | The matching section of User additions |
| Whoever does one kind of task, or a few kinds | The SOP of each of those task manuals, in the step where it is needed |
| One staff role only | That role's Insight |
| Nobody any more | Retire it |

**Retire without moving** an entry that is:

- common professional knowledge that an AI member applies without being told;
- already written where its readers will see it: the boot documents, the task manual's SOP, or a skill or project document they use for that work;
- true only for the one case it came from, or about a problem that has since been fixed.

What is worth moving is the studio's own way of working, the Owner's decisions and preferences, and traps an AI member falls into when it does the usual thing.

An entry can go into several documents. Retire it only when all of them have been written.

**Keep as lore** only an entry that cannot be moved yet, and say what it is waiting for.

- Do not move an entry to another lore scope; that is only another holding area. Do not move rules into Collection either: members do not load it when they boot.
- An outsource member has no Insight, and nobody reads its own lore after it leaves. Move what others need, and retire the rest.
- **Built-in documents**: once a built-in task manual or the Assistant's Insight is edited on this station, it no longer changes with new OffiCraft versions. This concerns a task manual with `is_default` true, and an Insight with both `is_default` and `has_seed` true. The outcome of an entry that belongs in one of these is "keep". If moving it is worth that consequence, also prepare the new version in step 4 and offer it in step 5 as a separate choice, with keeping the entry as the other choice. Edit the document only if the Owner picks the edit.

# How to write it into a document

- Read the whole target document first. Merge the new rule with what is already there on the same subject into one rule, and reorder when needed. Do not append it at the end. The result should read as if it had been written in one go.
- Keep the rule, its limits and exceptions, and the reason when someone would get it wrong without knowing it. Keep an example only if the rule is misread without it.
- Leave out the story of the incident, dates, card and entry numbers, and what the rule replaced.
- Do not repeat in a task manual what User additions already says.
- If the target has no room, shorten the target first. Shortening must not drop a rule.
- User additions is sent in full to every member at every boot, so put there only what most members need.

# SOP

## 1. Settle the scope

If the request names the scope, use it and skip the card below. Otherwise survey the station:

- **"Everyone"**: `scope_kind` set to `everyone`.
- **Members**: `scope_kind` set to `agent` without a `scope_key` lists every member's own entries, including those of members who have left. For a member who has left, read the size with the member's id as `scope_key`; nobody reads these entries any more.
- **Task manuals**: `scope_kind` set to `manual` without a `scope_key` lists the entries of all manuals. If a manual no longer exists, nobody reads its entries any more either.
- **What is not read**: read each manual that has entries on its own, with its `type_key` as `scope_key`. For each member on the roster, set `scope_kinds` to `["everyone", "agent"]` and `scope_key` to the member's id; this is the list the member reads when it boots, so "Everyone" entries can push out the member's own.

If there are no entries at all, tell the Owner, delete the steps that are no longer needed, and follow the closeout.

Otherwise open a decision card that lists every scope that has entries of its own, with the number of entries, their characters against the cap, and how many are not read. Offer: every scope; only the scopes that have unread entries, if there are any; or the scopes the Owner names. Recommend one. Choosing a member covers only the member's own entries, not "Everyone".

**Completion condition**: the task records which scopes are handled this time, by the Owner's request or by the answer on the card.

## 2. Save the current text

Read every entry in the scope, page by page until you have `total` entries. Save the original text in one file on the task, with the number of entries and characters per scope.

**Completion condition**: the file is in the task's Artifacts, and its number of entries equals `total` for each scope.

## 3. Check every entry against the documents

Read User additions, the task manuals and Insights concerned, the boot documents, and the skills and project documents the entry is about. Find for each entry:

- **Where the same rule already is.** Read the actual wording and note the place. A similar title is not enough to retire an entry.
- **Where the entry is mentioned by its number**, so that the retire reason can lead a reader to the new place.
- **What contradicts it**: another entry, a document, or how the tools work now. Test what can be tested safely.

When two rules contradict each other and the context does not show which one holds, ask the Owner: one decision card per contradiction, each with a task step of its own, because a step waits for only one card. Do not pick a side yourself.

**Completion condition**: each entry has a note of what was found, and every contradiction is settled or has an answered card.

## 4. Decide each entry and prepare the review page

Give every entry exactly one outcome from "Where an entry goes", with a one-sentence reason. Moving into several documents counts as one outcome. Combine entries that are used together into one rule.

Prepare one HTML page, in the Owner's language, on which the Owner can comment on each entry (see `ocagent upload --help`). It shows, for each entry: the original text, the outcome, the new wording and where it goes, and the reason. Mark clearly every entry whose meaning changes, and every one that fewer members will read than before.

For each target document, save the current text and the complete new version as files, and make a comparison of the two files with `ocagent diff`. Do not compare with the live document: once the change is applied, that comparison shows no difference.

When there is too much to review at once, split it into groups and give each group its own page, card and task step. Keep an entry that goes into several documents, and all of those documents, in one group. Put entries that are only retired or kept in a group of their own.

Before you go on, check that:

- every entry from step 2 appears exactly once;
- each new wording, compared with its original sentence by sentence, still has every limit and exception;
- each new version is within the cap of its document. `peek_doc_sizes` lists the caps of Insights and task manuals; User additions has none.

**Completion condition**: the page, the new versions and the comparisons are in the task's Artifacts, and the three checks are recorded as passed.

## 5. Ask the Owner to approve

Open a decision card with the review page and the comparisons. State how many entries are moved, retired and kept, how many characters members will no longer have to read as lore, and which entries change meaning or reach fewer members. For each built-in document with a prepared new version, make the edit a separate choice and state that the document will no longer change with new versions.

Change no document and no entry before the Owner approves. If the Owner asks for changes, make them and open a new card.

**Completion condition**: the Owner has approved the exact text that will be applied.

## 6. Apply

1. Read the entries and the target documents again just before writing. If a document changed elsewhere since the review page was made, keep that change and apply only the approved changes to the current text. If the change touches a passage the Owner approved, or an entry was edited, ask again on a new card.
2. Write the target documents, then read them back.
3. Retire an entry only after every document it goes into has been written and read back, so that no rule is missing from both places in between. The `retire_reason` says where the rule is now, or why it is no longer needed.

Entries written after step 2 are not part of this round. Leave them as they are.

**Completion condition**: the documents read back contain every approved change, and differ from the approved version only by changes others made in the meantime, which are listed in the step note; every entry to be retired is retired with its reason.

## 7. Check and report

Read the scope again. Apart from entries written after step 2, only the ones approved to be kept may still be active or pinned. Read the merged list of each affected member as in step 1. No entry should be marked `dropped` any more; if one still is, say which and propose what to do about it.

Report to the Owner in chat: the number of entries and characters before and after, which documents changed, which entries were kept and what they wait for, and whether any are still not read. Mention that a member reads the new documents the next time it starts; do not restart members for this.

**Completion condition**: the Owner has the report, and its figures come from reading the scope after the changes.

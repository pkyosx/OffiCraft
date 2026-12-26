# Background

Lore is a holding area. Members put what they learn there while they work, and it is meant to move on into the documents that members always read. This task empties the holding area for a chosen scope: every entry is moved into the right document, retired, or kept for a stated reason.

It matters because lore has a cap. "Everyone" lore and a member's own lore share one; the lore of each task manual has its own. Members read pinned entries first, then the newest, and stop at the first one that does not fit. They are not told that the rest is missing.

# Whether to move an entry

The core question is: **without this entry, would an AI member get it wrong, and would the mistake go all the way to delivery without the Owner stepping in?** If so, move the entry into a document. If the member would notice and correct it along the way, retire the entry.

This is the default standard. Where this station's Owner has said something different, follow the Owner and state the basis on the review page.

If an entry describes a single case but there is a general practice behind it, rewrite it as the general practice first. Then ask these questions in order and **act on the first one that applies**:

1. **Is something else already taking care of it?** Retire it if a program or an existing feature checks for it or prevents it, the problem has been fixed, the people or the work that needed it are gone, or those who need it already read the same rule in full (in the boot documents, the task manual's SOP, or a skill or project document they use for that work).
   - A check counts only if it really catches this mistake, not if it passes while the result is still wrong.
   - Compare who the rule is for, when it applies, what to do and its limits. When the other text only implies the entry, or does not reach everyone who needs it, the entry is covered only in part: go on with the rest. A preference or decision of the Owner is covered only where the other text states it outright.
2. **Is it a preference or decision of the Owner that an AI member could not guess?** For example lines that must not be crossed, taste, writing style, or how the Owner wants members to work together: move it, even if the Owner said it only once, the effect is small, or the mistake is visible at a glance. Go by what the entry says, not by its type: an alternative the Owner chose, or a fact the Owner had to correct, counts too. What current models would think of anyway does not count.
3. **Does the mistake give no signal, so that wrong work is delivered as if it were right; or is it noticed only when the data or the environment cannot be recovered?** For example, a test passes but never tested the thing, a report used old data, or a file is overwritten and there was no backup: move it.
   - Move it even if it is common knowledge or happened only once. An AI member really did get it wrong, so do not assume that it will get it right unaided.
   - Only a check or review that the regular process always performs, and that would show this mistake, counts as a signal. An extra check by the Owner or someone else, or someone happening to see it, does not.
   - For anything that makes untested or wrongly tested work look as if it passed, move it when in doubt.
   - These do not count: a false alarm, such as a test that fails although nothing is broken; looking for a cause in the wrong place first, which only takes longer; and an entry in which nothing went wrong, unless it is about untested work that looks as if it passed.
   - Exception: retire it if it happened only once, the consequence is small, and it does not affect anything the Owner relies on to follow the work and move it forward.
4. **Do AI members keep doing it badly on their own?** The same mistake recurs, it often takes many rounds to meet the Owner's expectations, or members finish the task at hand at the expense of long-term maintenance: move it, even if the Owner never said it outright.
5. **None of the above: retire it.** For example, the mistake shows an error message or is visible in a normal review, the entry only makes the work faster, it was only inferred, never happened and a normal review would find it, current models think of it themselves and nothing shows that they get it wrong silently, or it applies only to the case it came from.

**Before you move an entry, ask whether a fix can take its place.** If changing a tool, a program or a system feature would stop the mistake, you can say what to change, and your station can change it, propose the fix and keep the entry as lore until the fix is confirmed to work. If it cannot be changed, the Owner decides not to, or it is only a feeling that "a check might help", move the entry. Do not keep an entry for a fix when question 1 or 5 retires it.

# Where an entry goes

Decide by who needs it and when, not by the task it was learned in.

| Who needs it | Where it goes |
|---|---|
| Most members, whatever task they do | The matching section of User additions |
| Whoever does one kind of task, or a few kinds | The SOP of each of those task manuals, in the step where it is needed |
| One staff role only | That role's Insight |

An entry can go into several documents.

**Keep as lore** only an entry that waits for a fix, one whose target document cannot be changed yet, and one that belongs in a built-in document that the Owner did not choose to edit. Say which kind it is and what it is waiting for.

- Do not move an entry to another lore scope or into Collection: the first is only another holding area, and members do not load the second when they boot.
- An outsource member has no Insight, and nobody reads its own lore after it leaves. Move what others need, and retire the rest.
- **Built-in documents**: a task manual with `is_default` true, or an Insight with both `is_default` and `has_seed` true, stops changing with new OffiCraft versions once it is edited on this station. First check whether this station has already edited it; if so, treat it like any other document. If not, keep an entry that belongs in one as lore by default. If moving it is worth that consequence, also prepare the new version in step 4 and offer it in step 5 as a separate choice.

# How to write it into a document

- Read the whole target document first. Merge the new rule with what is there on the same subject, and reorder when needed, so that the result reads as if written in one go. Do not append it at the end.
- Keep the rule, its limits and exceptions, and the reason if someone would get it wrong without it. Keep an example only if the rule is misread without it.
- Write for someone who was not involved: who does what, in which situation. Spell out a term that could mean two things; for example, say whether "colleague" means a person or another AI member.
- Leave out the story of the incident, dates, card and entry numbers, and what the rule replaced.
- Do not repeat in a task manual what User additions already says.
- If the target has no room, shorten it first without dropping a rule.

# SOP

## 1. Settle the scope

If the request names the scope, use it and skip the card. Otherwise survey the station with `list_lore_entries`. In this task, always set `states` to `["pinned", "active"]`, and read on until you have `total` entries; a page holds up to 200.

- **What exists**: `scope_kind` `everyone`; then `agent` and `manual` without a `scope_key`, which list the entries of all members and all manuals but show no sizes. Nobody reads the entries of a member who has left or of a deleted manual any more; say so on the card.
- **Sizes and what is not read**: each manual that has entries, with its `type_key` as `scope_key`; each member who has left, with the member's id as `scope_key`; and for each member on the roster with entries of its own, `scope_kinds` `["everyone", "agent"]` with the member's id as `scope_key`. That last list is what the member reads when it boots, so "Everyone" entries can push out the member's own.
- **How to count**: a scope's own size is `chars` in its `budget_segments` row, not `used_chars`, which counts only what fits. A member is over the cap when its `everyone` and `agent` rows together exceed `cap_chars`. An entry that is not read is marked `dropped`.

If there are no entries at all, tell the Owner, delete the steps that are no longer needed, and follow the closeout.

Otherwise open a decision card that lists every scope with entries of its own: how many, their characters against the cap, and how many are not read. Offer every scope, only the scopes with unread entries if there are any, or the scopes the Owner names, and recommend one. Choosing a member covers only the member's own entries, not "Everyone".

**Completion condition**: the task records the scopes, by the Owner's request or by the answer on the card.

## 2. Save the current text

Save the original text of every entry in the scope, including those that are not read, in one file in the task's Artifacts, with the number of entries and characters per scope.

**Completion condition**: for each scope, the number of entries in the file equals `total`.

## 3. Check every entry against the documents

Read User additions, the task manuals and Insights concerned, the boot documents, and the skills and project documents the entries are about. Note for each entry:

- **Where the same rule already is.** Read the actual wording; a similar title is not enough to retire an entry.
- **Where the entry is mentioned by its number**, so that the retire reason can lead a reader to the new place.
- **What contradicts it**: another entry, a document, or how the tools work now. Test what can be tested safely.
- **The facts the questions need**: whether a check really catches the mistake, whether the mistake gives a signal, how often it has happened, and whether the people or the work that need it still exist. If you cannot find out, write that down instead of guessing.

When two rules contradict each other, the context does not show which one holds, and at least one of them would be kept or moved, do not pick a side: ask the Owner with one decision card per contradiction, each with a task step of its own, because a step waits for only one card.

**Completion condition**: each entry has its notes, every contradiction that needs the Owner has an answered card, and every other one has a note of how it was settled or why it needs no card.

## 4. Decide each entry and prepare the review page

Give every entry exactly one outcome: move, retire or keep, with the number of the question that decided it and a one-sentence reason. An entry that waits for a fix counts as kept; state what to change, and prepare its new wording and document version too, because it is moved if the Owner decides against the fix. Combine entries that are used together into one rule.

Prepare one HTML page, in the Owner's language, on which the Owner can comment on each entry (see `ocagent upload --help`). For each entry, first explain in plain words what the situation is and what happens when it goes wrong; then show the original text, the outcome, the new wording and where it goes, and the reason. Mark every entry whose meaning changes, that fewer members will read than before, or that you were unsure about; for the last kind, describe both possibilities.

For each target document, save the current text and the complete new version as files, and compare the two files with `ocagent diff`. Do not compare with the live document: once the change is applied, that shows no difference.

When there is too much to review at once, split it into groups, each with its own page, card and task step. Keep an entry that goes into several documents, and all of those documents, in one group. Put entries that are only retired or kept in a group of their own.

**Completion condition**: the page, the new versions and the comparisons are in the task's Artifacts, and the step note records that

- every entry from step 2 appears exactly once;
- each new wording, compared with its original sentence by sentence, still has every limit and exception;
- each new version is within the cap of its document (`peek_doc_sizes` lists the caps of Insights and task manuals; User additions has none).

## 5. Ask the Owner to approve

Open a decision card with the review page and the comparisons. State how many entries are moved, retired and kept, how many characters members will no longer have to read as lore, and which entries are marked. For each proposed fix, say what would change and ask whether to make it; if the Owner decides against it, the entry is moved as shown on the page. Make each edit of a built-in document a separate choice, and state that the document will no longer change with new versions.

Change no document and no entry before the Owner approves. If the Owner asks for changes, make them and open a new card.

**Completion condition**: the Owner has approved the exact text that will be applied.

## 6. Apply

1. Read the entries and the target documents again just before writing. If a document changed since the review page was made, keep that change and apply only the approved changes to the current text. If a passage the Owner approved or an entry has changed, ask again on a new card.
2. Write the target documents, then read them back.
3. Retire an entry only after every document it goes into has been read back, so that the rule is never missing from both places. The `retire_reason` says where the rule is now, or why it is no longer needed.
4. For each fix the Owner approved, propose a separate task on a card, each card with a task step of its own. Its acceptance criteria say that the entry is retired once the fix is confirmed to work. Record the task's number next to the entry in the step note. This task does not wait for the fix.

Leave entries written after step 2 as they are.

**Completion condition**: the documents read back contain every approved change, and any other difference from the approved version was made by others and is listed in the step note; every entry to be retired is retired with its reason; every approved fix has its task number in the step note.

## 7. Check and report

Read the scope again. Apart from entries written after step 2, only the ones approved to be kept may still be active or pinned. Read the list of each affected member as in step 1. If an entry is still marked `dropped`, say which and propose what to do about it.

Report to the Owner in chat: the number of entries and characters before and after, which documents changed, which entries were kept and what they wait for, and whether any are still not read. Mention that a member reads the new documents the next time it starts; do not restart members for this.

**Completion condition**: the Owner has the report, and its figures come from reading the scope after the changes.

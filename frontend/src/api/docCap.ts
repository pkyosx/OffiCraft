// api/docCap.ts — the frontend's ONE copy of the server's document size cap.
//
// ⚠️ THE AUTHORITY FOR THIS RULE IS THE SERVER, NOT THIS FILE.
// `DocCapBlocked` in server/ocserverd/domain.go decides whether a write is
// refused, against the live `doc.cap_chars.*` setting for that document
// (T-3aeb made it a setting, T-ae38 split it four ways — the cap is no
// longer a constant on either side, so this module takes it as a parameter); this module exists only so the cockpit can MARK a
// revision as un-restorable BEFORE the owner clicks, instead of letting them
// click and collect an HTTP 400 that reads like a broken system.
//
// It is a TEMPORARY STAND-IN. The right shape is the server returning a
// per-revision `restorable` + `reason` on DocumentHistoryDTO, at which point
// this whole module is deleted and the card reads the flag. That is a wire
// change (spec-first — see root AGENTS.md, "Wire changes are spec-first") and is
// currently blocked on owner approval, so until then two implementations of one
// rule exist. Only this one is pinned against a fixture:
//   bin/tests/fixtures/doc-cap-cases.tsv   — the table
//   src/api/docCap.test.ts                 — reads it
// Nothing in Go reads that table. DocCapBlocked has its own literal cases in
// Go, but nothing checks that the two implementations agree.
//
// Guessing was not an option for WHICH FIELD each kind caps, so it is
// transcribed from restoreDocumentHistory (api_document_history.go), not from
// the shape of the DTO: global_context is NOT capped at all (its restore calls
// DocCapBlocked nowhere), insight caps `text`, role_definition caps
// `definition_md` (T-ae38 — it was uncapped on BOTH doors until then, so
// restoring an old long revision was the way around the edit door), and
// task_manual_sop caps `sop_md`.
//
// T-ae38 also made the cap PER SEGMENT: which number applies is a property of
// the kind, transcribed here from the same switch. Judging a Duty revision
// against the Insight cap would mark a 4,000-char role definition as
// restorable when the server refuses it at 1,000.

import type { BootDocKind, DocumentKind } from "../types";

/** One live number per CAPPED SEGMENT — the set `capForKind` routes a kind to.
 * Total over every segment the server caps: the role/manual ones
 * (server/ocserverd/domain.go: dutyCapCharsDefault + contextDocMaxCharsDefault)
 * and, since T-791e, the two boot-context blocks. Since T-3aeb the live values
 * are the `doc.cap_chars.*` settings, so callers pass them in; the constants
 * below are only the fallback for a caller with no server value yet, and the
 * shared fixture's anchor. Do not inline these numbers anywhere else. */
export interface DocCaps {
  duty: number;
  insight: number;
  manualSop: number;
  systemInteraction: number;
  bootSequence: number;
  offboard: number;
  /** The ceiling on each of the four task-event procedures (T-3201). NOT a
   * `doc.cap_chars.*` setting: the server reads it straight off
   * `taskEventCapCharsDefault` (api_stub.go), so there is no knob to move and
   * callers pass the constant below. Kept as a field all the same, so the one
   * predicate that judges a restore keeps taking every cap the same way. */
  taskEvent: number;
}

/**
 * The SHIPPED DEFAULT cap of each boot-context block, in the same rune unit
 * (T-791e). Sized off the seeds actually in the tree, measured rather than
 * guessed: the system-interaction seed is the largest block, while the two
 * boot sequences are much smaller — so 150000 leaves the system block real room
 * to grow while a boot SOP has always been far below its 37500 (raised 2.5x
 * from 15000 with every other document cap).
 *
 * 🔴 A DEFAULT, not the cap: the number in force arrives on the document's own
 * read (`BootDocView.capChars`), and every enforcement point reads THAT. This
 * constant exists for the mock adapter (which has to answer with something) and
 * as the anchor these numbers are stated once. Do not inline them elsewhere.
 *
 * Keyed by `BootDocKind` rather than folded into `DOC_CAP_CHARS_DEFAULTS`
 * because the page and the mock address these by WIRE kind, not by the
 * view-model field name.
 */
/** `taskEventCapCharsDefault` (server/ocserverd/domain.go), transcribed. It is
 * the ceiling on EACH of the four task-event procedures, and unlike the four
 * `doc.cap_chars.*` blocks it is a constant on the server too — there is no
 * setting for it, so this is the live value rather than a fallback. */
export const TASK_EVENT_CAP_CHARS_DEFAULT = 37500;

export const BOOT_DOC_CAP_CHARS_DEFAULTS: Record<BootDocKind, number> = {
  system_interaction: 150000,
  // Constants on the server too (userLanguageCapCharsDefault,
  // termGlossaryCapCharsDefault).
  user_language: 37500,
  term_glossary: 37500,
  boot_sequence: 37500,
  // T-c9c0. Sized with the boot sequences rather than the handbook: the
  // 〈停止〉 seed is a short ordered checklist an agent works under time
  // pressure (a recycle gives it a bounded window; an offboard gives it none
  // but the owner is waiting), not a reference text.
  offboard: 37500,
  // T-3201. 加速停止 SHARES the offboard cap on purpose (the server's registry
  // row calls `offboardCap()` for it): it is the same procedure under a shorter
  // clock, and a second ceiling would be a second number to keep in step
  // without a second thing to say about it.
  accelerated_stop: 37500,
  // The four task-event procedures answer to `taskEventCapCharsDefault`
  // (server/ocserverd/domain.go), one number for all four. Read from the server
  // rather than chosen here.
  task_closeout: TASK_EVENT_CAP_CHARS_DEFAULT,
  task_reassign_predecessor: TASK_EVENT_CAP_CHARS_DEFAULT,
  task_takeover_with_predecessor: TASK_EVENT_CAP_CHARS_DEFAULT,
  task_unblocked: TASK_EVENT_CAP_CHARS_DEFAULT,
  task_ready_for_done: TASK_EVENT_CAP_CHARS_DEFAULT,
};

export const DOC_CAP_CHARS_DEFAULTS: DocCaps = {
  duty: 2500,
  insight: 37500,
  manualSop: 37500,
  // Not restated: the boot blocks' numbers are stated once, above.
  systemInteraction: BOOT_DOC_CAP_CHARS_DEFAULTS.system_interaction,
  bootSequence: BOOT_DOC_CAP_CHARS_DEFAULTS.boot_sequence,
  offboard: BOOT_DOC_CAP_CHARS_DEFAULTS.offboard,
  taskEvent: TASK_EVENT_CAP_CHARS_DEFAULT,
};

/** The floor every adjustable `doc.cap_chars.*` knob shares, mirroring
 * `minDocCapChars` in server/ocserverd/domain.go (owner 2026-09-07, card
 * rc-5b66ba099e28 option [1]). Until then each knob's floor was its OWN shipped
 * default, which made all eight raise-only; they now move in both directions,
 * because a lowered cap binds only the write in front of it — stored content is
 * never truncated and still reads back, and an over-cap document can still be
 * saved while it is getting shorter. It is 100 rather than 0 because a cap of
 * zero switches a document off entirely, a state the settings page cannot
 * explain. */
export const DOC_CAP_CHARS_MIN = 100;

/**
 * How many retained revisions a boot-context block keeps (T-791e). TEN, where
 * every other document keeps three — the owner's ruling, for the workflow this
 * surface is for: proposals land one section at a time, so an afternoon is a
 * dozen small saves and three slots would lose the version the afternoon
 * started from before it ended.
 *
 * 🔴 Counted in WRITES, not in time, and the cockpit has to SAY so — an owner
 * who reads it as "the last ten days" reads a normal editing session as the
 * cockpit throwing his work away. The page's own note is composed from this
 * constant (i18n/compose.ts `bootDocNoteHistory`) rather than restating the
 * number, so the sentence cannot end up describing a retention nobody applies.
 */
export const BOOT_DOC_HISTORY_KEPT = 10;

/** The single number the shared fixture (bin/tests/fixtures/doc-cap-cases.tsv)
 * anchors its rows to. That table tests the PREDICATE, which takes the cap as a
 * parameter and is unchanged by any of the splits, so it keeps one anchor. */
export const DOC_CAP_CHARS_DEFAULT = DOC_CAP_CHARS_DEFAULTS.insight;

/** Length in UNICODE CODE POINTS — the unit the server measures in
 * (utf8.RuneCountInString). `String.length` is UTF-16 units and would count an
 * astral character (emoji) TWICE; a byte count would count CJK prose 3× and
 * would shrink the owner's cap to roughly a third of the number he signed off
 * on. Both are the exact mistakes the fixture's multi-byte rows exist to
 * catch. */
export function runeLength(s: string): number {
  return [...s].length;
}

/**
 * The number a 「已用 / 上限」 readout must SHOW for a capped document — the one
 * piece of arithmetic every such readout in the cockpit shares.
 *
 * 🔴 WHILE EDITING IT MEASURES THE DRAFT, NOT THE STORED DOCUMENT, and that is
 * the whole reason this function exists. A readout fed `storedSize` alone is
 * frozen at what was last SAVED: it moves only after the write the owner was
 * trying to decide about, which is the wrong order — he asked for it so he
 * could pull back BEFORE being refused. `InsightCard` was that frozen kind
 * before T-100.
 *
 * 🔴 WHAT THE DRAFT DOES NOT COUNT. `storedSize` is the size of the STORED
 * document; where the editor holds only PART of it (a read-only head), the
 * difference between `storedSize` and the stored text the editor does hold is
 * exactly that head, and it has to be added back — the cap the server enforces
 * is on the document it STORES, so a readout measuring the body alone against a
 * whole-document cap promises room that is not there. Where the editor holds
 * the whole document (both task-manual documents: the server sizes them with
 * `utf8.RuneCountInString` over exactly the editable text) the term is 0 and
 * this reduces to the draft's own length.
 *
 * `draft` is `null` when NOT editing, which is a state and not a missing value:
 * there is no draft to measure, so the stored size is the honest answer.
 */
export function shownDocSize(
  storedSize: number,
  storedText: string,
  draft: string | null
): number {
  if (draft === null) return storedSize;
  const storedOverhead = Math.max(0, storedSize - runeLength(storedText));
  return runeLength(draft) + storedOverhead;
}

/**
 * Mirrors WholeDocWipeBlocked: emptying a document that had content is refused.
 * A whole-doc replace legitimately shrinks a lot, so only the WIPE is guarded;
 * the server bypasses it on an explicit allow_shrink=true, which no cockpit
 * gesture sends.
 *
 * 🔴 IT EXISTS BECAUSE THE MOCK ADAPTER DID NOT HAVE IT. The real server has
 * refused this since T-2d99; `mock.saveBootDoc` mirrored the cap and not the
 * wipe, so demo mode would happily blank a boot document that the server would
 * have refused — the two faces disagreeing about the one gesture nobody reaches
 * by accident.
 */
export function wholeDocWipeBlocked(before: string, after: string): boolean {
  return before.trim() !== "" && after.trim() === "";
}

/**
 * Mirrors DocCapBlocked: replacing `before` with `after` is refused when the
 * proposal is over the cap AND is not getting shorter. The three branches,
 * boundaries included:
 *   - after ≤ cap                    → allowed (the ordinary case);
 *   - after > cap AND after < before → allowed (an over-cap doc may converge
 *     downward — the escape hatch that keeps existing over-cap docs editable);
 *   - after > cap AND after ≥ before → REFUSED, EQUAL LENGTH INCLUDED.
 */
export function docCapBlocked(
  cap: number,
  before: string,
  after: string
): boolean {
  return docCapBlockedBySize(cap, runeLength(before), runeLength(after));
}

/** The same predicate over SIZES rather than texts — the shape the version
 * list has since T-1170 (the directory carries each field's char count, never
 * its text). `docCapBlocked` is the text-taking face and is what the shared
 * fixture (bin/tests/fixtures/doc-cap-cases.tsv) drives, so the rule stays
 * measured against that table in exactly one place; this is the same three
 * branches with the measuring already done. */
export function docCapBlockedBySize(
  cap: number,
  beforeChars: number,
  afterChars: number
): boolean {
  if (afterChars <= cap) return false;
  return afterChars >= beforeChars;
}

/** The wire field names each kind's restore runs the cap over. Empty = this
 * kind's restore is never refused on size (global_context / task_description /
 * task_title). */
export const CAPPED_FIELDS: Record<DocumentKind, readonly string[]> = {
  global_context: [],
  // T-ae38: Duty is capped now, on BOTH doors. It was capped on neither, and
  // one door alone would have been decorative — edit the definition down to
  // 999 and restore a 4,000-char earlier revision and the cap is gone.
  role_definition: ["definition_md"],
  // T-3809: insight's restore runs the cap over `text` too, and deliberately —
  // an older, larger revision is still a write, so letting history walk the doc
  // back over the limit would make the cap a suggestion
  // (api_document_history.go, case "insight").
  insight: ["text"],
  // The retired bundle has no restore path left at all (both routes 400 since
  // T-1f39); its entry is kept only because this table is total over
  // DocumentKind. The split kind writes back exactly ONE field, and
  // restoreTaskManualField judges the cap on that field alone.
  task_manual: ["sop_md"],
  task_manual_sop: ["sop_md"],
  // EMPTY on purpose (T-e271): the description has never had a length cap on
  // the create side either, so the server runs no cap on this restore. A cap
  // listed here would mark revisions as unrestorable that the server would
  // happily accept — the cockpit inventing a refusal is worse than not having
  // one, because there is no way for the owner to tell it is imaginary.
  task_description: [],
  // EMPTY on purpose (T-2ebe): create_task has never capped a title, and the
  // edit route deliberately declines to introduce a ceiling only the edit door
  // would enforce — so its restore runs no cap either.
  task_title: [],
  // Title and body have two different caps and this table can name only one
  // number per kind, so the cockpit abstains rather than invent a refusal.
  lore_entry: [],
  // T-791e. Both boot-context blocks are capped on their restore, on `text`,
  // against their own `doc.cap_chars.*` setting — so `capForKind` answers for
  // them and this pair marks for real.
  system_interaction: ["text"],
  user_language: ["text"],
  term_glossary: ["text"],
  boot_sequence: ["text"],
  // T-c9c0, same rule: capped on restore, on `text`, against
  // `doc.cap_chars.offboard`.
  offboard: ["text"],
  // T-3201. The six lifecycle documents are the same overlay shape as the
  // blocks above — one `text` field, capped on restore. The two READ-ONLY ones
  // are listed too and that is not a contradiction: the table is total over
  // DocumentKind, and a restore of a document nobody may write never gets far
  // enough to be judged on size.
  accelerated_stop: ["text"],
  task_closeout: ["text"],
  task_reassign_predecessor: ["text"],
  task_takeover_with_predecessor: ["text"],
  task_unblocked: ["text"],
  task_ready_for_done: ["text"],
};

/**
 * Which of a revision's fields would make the server refuse this restore.
 *
 * `sizes` is the revision's per-field CHARACTER COUNT — since T-1170 that is
 * what the version list holds (the text is one read deeper), and it is all this
 * verdict ever needed: the rule compares lengths. A field the revision does not
 * carry is absent, and weighs nothing.
 *
 * `current` holds the LIVE document's values under the SAME wire field names.
 * Pass `undefined` (or omit a field) while the live doc has not loaded: the
 * verdict then abstains rather than judging the revision against an empty
 * string, which would mark a perfectly restorable revision as blocked. An
 * abstention is the honest degraded state — the owner can still click, and the
 * server's own 400 surfaces in the dialog exactly as it did before.
 *
 * `cap` abstains the same way and for the same reason (T-3aeb). Falling back to
 * the shipped default while the setting is still loading would be judging by a
 * number nobody is enforcing: since owner 2026-09-07 a cap moves in BOTH
 * directions, so the default can sit either side of the live value, and the
 * failure that follows is the one this module's header calls the worse of the
 * two — a revision greyed out with a reason that is not true.
 */
export function docCapBlockedFields(
  kind: DocumentKind,
  sizes: Record<string, number>,
  current: Record<string, string> | undefined,
  caps: DocCaps | undefined
): string[] {
  const cap = caps && capForKind(kind, caps);
  if (!current || cap === undefined) return [];
  return CAPPED_FIELDS[kind].filter(
    (field) =>
      current[field] !== undefined &&
      docCapBlockedBySize(
        cap,
        runeLength(current[field]),
        // A field the revision does not carry weighs nothing — the same
        // reading `content[field] ?? ""` had.
        sizes[field] ?? 0
      )
  );
}

/** A document's own field sizes, for a caller holding the TEXT rather than a
 * directory row (the reader, once it has fetched the revision it is showing).
 * One measuring rule for both faces of `docCapBlockedFields`. */
export function contentSizes(
  content: Record<string, string>
): Record<string, number> {
  const sizes: Record<string, number> = {};
  for (const [field, value] of Object.entries(content)) {
    if (field !== "tombstoned") sizes[field] = runeLength(value);
  }
  return sizes;
}

/** WHICH cap judges this kind — transcribed from the same switch
 * in restoreDocumentHistory as CAPPED_FIELDS. `undefined` for the kinds that
 * are never refused on size, so a caller cannot accidentally judge them by
 * whichever number happened to be nearest.
 *
 * The task manual's SOP answers to `manualSop`, NOT to any role-journal
 * segment: it is keyed by type_key, so it is an asset of a task TYPE rather
 * than an entry in a role's journal. */
export function capForKind(
  kind: DocumentKind,
  caps: DocCaps
): number | undefined {
  switch (kind) {
    case "role_definition":
      return caps.duty;
    case "insight":
      return caps.insight;
    // The retired bundle kind has no restore path left at all, so nothing
    // reaches its arm today; it answers to the SOP's number — the one document
    // the bundle still had when T-1f39 split it.
    case "task_manual":
    case "task_manual_sop":
      return caps.manualSop;
    case "global_context":
    case "task_description":
    case "task_title":
    case "lore_entry":
      return undefined;
    // T-791e. These abstained while the two blocks' caps existed only as the
    // number the server reports on the document's OWN read — there was no live
    // value to hand this table, and inventing one (the shipped 150000/37500)
    // could only ever grey out a revision the server would accept. The same
    // change made them `doc.cap_chars.system_interaction` /
    // `doc.cap_chars.boot_sequence` settings, so the live value now arrives the
    // way every other segment's does and abstaining would leave the one
    // revision the server WILL refuse looking restorable.
    case "system_interaction":
      return caps.systemInteraction;
    // ONE number across both runtimes: the setting is per BLOCK, and claude and
    // codex are two documents of the same block, each measured on its own text.
    case "boot_sequence":
      return caps.bootSequence;
    // T-3201: 加速停止 answers to the SAME setting as 〈停止〉. Two documents,
    // one number — mirrored from the server's registry row, which calls
    // `offboardCap()` for both.
    case "offboard":
    case "accelerated_stop":
      return caps.offboard;
    // The four task-event procedures share `taskEventCapCharsDefault`.
    case "task_closeout":
    case "task_reassign_predecessor":
    case "task_takeover_with_predecessor":
    case "task_unblocked":
    case "task_ready_for_done":
      return caps.taskEvent;
    case "user_language":
    case "term_glossary":
      return BOOT_DOC_CAP_CHARS_DEFAULTS.user_language;
  }
}

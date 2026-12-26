// api/seeds.ts — role-journal file seeds for the mock adapter, imported DIRECTLY
// from the single source of truth (seeds/*.md at the repo root — the very files
// ocserverd go:embeds and serves) so the cockpit preview can NEVER drift from
// what a real agent boots with. There is no hand-maintained copy to re-sync.
//
// Source of truth: seeds/*.md (repo root; read by ocserverd at runtime)
//   * SEED_SYSTEM_INTERACTION_MD ← seeds/system_interaction.md
//   * SEED_ROLE_ASSISTANT_MD     ← seeds/role_def_assistant.md
//   * SEED_INSIGHT_ASSISTANT_MD  ← seeds/insight_assistant.md
//   * SEED_BOOT_SEQUENCE_MD      ← seeds/boot_sequence.md
//   * SEED_BOOT_SEQUENCE_CODEX_MD ← seeds/boot_sequence_codex.md
//
// One transform is applied at read time so the text matches the REAL folded
// GlobalContextDTO.text a client sees: the `{OWNER_ID}` placeholder is
// substituted to MOCK_OWNER_ID ("owner") — the same ReplaceAll the server does
// in readSeedFileFrom (server/ocserverd/assets.go). Importing the files as raw
// text (`?raw`) means no TS template-literal escaping and, crucially, no second
// copy that can go stale.

import SEED_SYSTEM_INTERACTION_RAW from "../../../seeds/system_interaction.md?raw";
import SEED_ROLE_ASSISTANT_RAW from "../../../seeds/role_def_assistant.md?raw";
import SEED_INSIGHT_ASSISTANT_RAW from "../../../seeds/insight_assistant.md?raw";
import SEED_BOOT_SEQUENCE_RAW from "../../../seeds/boot_sequence.md?raw";
import SEED_BOOT_SEQUENCE_CODEX_RAW from "../../../seeds/boot_sequence_codex.md?raw";
import SEED_OFFBOARD_RAW from "../../../seeds/offboard.md?raw";
import SEED_ACCELERATED_STOP_RAW from "../../../seeds/accelerated_stop.md?raw";
import SEED_TASK_CLOSEOUT_RAW from "../../../seeds/task_closeout.md?raw";
import SEED_TASK_REASSIGN_PREDECESSOR_RAW from "../../../seeds/task_reassign_predecessor.md?raw";
import SEED_TASK_TAKEOVER_WITH_PREDECESSOR_RAW from "../../../seeds/task_takeover_with_predecessor.md?raw";
import SEED_TASK_UNBLOCKED_RAW from "../../../seeds/task_unblocked.md?raw";
import SEED_TASK_READY_FOR_DONE_RAW from "../../../seeds/task_ready_for_done.md?raw";
import SEED_USER_LANGUAGE_ZH_RAW from "../../../seeds/user_language_zh.md?raw";
import SEED_USER_LANGUAGE_EN_RAW from "../../../seeds/user_language_en.md?raw";
import SEED_TERM_GLOSSARY_RAW from "../../../seeds/term_glossary.md?raw";
import SEED_MCP_USER_ADDITIONS_RAW from "../../../seeds/mcp_user_additions.md?raw";
import SEED_MCP_SYSTEM_INSTRUCTIONS_RAW from "../../../seeds/mcp_system_instructions.md?raw";

/** The out-of-box owner id (mirrors the server seed). */
export const MOCK_OWNER_ID = "owner";

/** Substitute the `{OWNER_ID}` placeholder exactly as ocserverd does at read
 * time (server/ocserverd/assets.go readSeedFileFrom). Global replace; a no-op
 * for seed files that carry no placeholder. */
const foldOwnerId = (raw: string): string =>
  raw.replace(/\{OWNER_ID\}/g, MOCK_OWNER_ID);

/** seeds/system_interaction.md — the FACTORY text of the 系統互動 block,
 * `{OWNER_ID}` substituted to owner. It is what the block folds to when the
 * owner has not edited it (the block itself is owner-editable — T-791e), and
 * what 還原出廠版 restores. */
export const SEED_SYSTEM_INTERACTION_MD = foldOwnerId(SEED_SYSTEM_INTERACTION_RAW);

/** seeds/role_def_assistant.md — the REAL Mira persona. */
export const SEED_ROLE_ASSISTANT_MD = foldOwnerId(SEED_ROLE_ASSISTANT_RAW);

/** seeds/boot_sequence.md — the standalone 啟動步驟 section appended LAST (after
 * Global → Role → Insight) so the concrete boot steps are the recency-
 * authoritative tail an agent reads. */
export const SEED_BOOT_SEQUENCE_MD = foldOwnerId(SEED_BOOT_SEQUENCE_RAW);

/** seeds/boot_sequence_codex.md — the Codex App Server counterpart selected
 * when a member's runtime is codex. */
export const SEED_BOOT_SEQUENCE_CODEX_MD = foldOwnerId(SEED_BOOT_SEQUENCE_CODEX_RAW);

/** seeds/offboard.md — the 〈停止〉 checklist the server hands an agent at the
 * moment it is about to collect that session (T-c9c0). One document for every
 * agent and every runtime; it is NOT part of the boot fold. */
export const SEED_OFFBOARD_MD = foldOwnerId(SEED_OFFBOARD_RAW);

/** The six lifecycle procedures T-3201 turned from Go string literals into
 * documents. They are NOT part of the boot fold either: each is the text the
 * server hands an agent at the moment the event it names happens.
 *
 * ⚠️ T-6f44 (owner's decision 2): ALL OF THEM ARE EDITABLE. This used to say
 * "the last two ship as READ-ONLY documents"; the owner ruled on 2026-08-24
 * that every one of them is editable, and BOOT_DOC_READ_ONLY in mock.ts — which this note points at — has
 * been the EMPTY set since. The refusal machinery is kept there rather than
 * deleted, for the day a document ships read-only again. */
export const SEED_ACCELERATED_STOP_MD = foldOwnerId(SEED_ACCELERATED_STOP_RAW);
export const SEED_TASK_CLOSEOUT_MD = foldOwnerId(SEED_TASK_CLOSEOUT_RAW);
export const SEED_TASK_REASSIGN_PREDECESSOR_MD = foldOwnerId(
  SEED_TASK_REASSIGN_PREDECESSOR_RAW
);
export const SEED_TASK_TAKEOVER_WITH_PREDECESSOR_MD = foldOwnerId(
  SEED_TASK_TAKEOVER_WITH_PREDECESSOR_RAW
);
export const SEED_TASK_UNBLOCKED_MD = foldOwnerId(SEED_TASK_UNBLOCKED_RAW);
export const SEED_TASK_READY_FOR_DONE_MD = foldOwnerId(SEED_TASK_READY_FOR_DONE_RAW);

/** The User Language document's two shipped defaults (display_language picks
 * one while it is unedited), and the glossary's shipped default that
 * scripts/gen-term-aliases.mjs generates. */
export const SEED_USER_LANGUAGE_ZH_MD = foldOwnerId(SEED_USER_LANGUAGE_ZH_RAW);
export const SEED_USER_LANGUAGE_EN_MD = foldOwnerId(SEED_USER_LANGUAGE_EN_RAW);
export const SEED_TERM_GLOSSARY_MD = foldOwnerId(SEED_TERM_GLOSSARY_RAW);

/** seeds/insight_assistant.md — the assistant's FACTORY judgement calls (T-e1e3).
 * 🔴 PER-ROLE, and there is deliberately no `SEED_INSIGHT_MD`: one shared file
 * for every role would ship the assistant's judgement calls to every role out
 * of the box. Every OTHER role has no insight seed and reads "" until it
 * writes. is_default=true → the folded GET returns exactly this, and the card
 * labels it 「與預設內容同步」 rather than 「已修改」. */
export const SEED_INSIGHT_ASSISTANT_MD = foldOwnerId(SEED_INSIGHT_ASSISTANT_RAW);

/** What an AI tool connected over MCP reads; the user additions ship empty. */
export const SEED_MCP_USER_ADDITIONS_MD = foldOwnerId(SEED_MCP_USER_ADDITIONS_RAW);
export const SEED_MCP_SYSTEM_INSTRUCTIONS_MD = foldOwnerId(SEED_MCP_SYSTEM_INSTRUCTIONS_RAW);

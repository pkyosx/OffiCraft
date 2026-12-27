// The OffiCraft feature names a member's boot context maps between the Chinese
// names people use (mostly screen labels) and its English documents (the
// term_glossary document). Each concept names dictionary KEYS, never strings:
// scripts/gen-term-aliases.mjs resolves them in zh.ts and en.ts and writes
// seeds/term_glossary.md and spec/term-aliases.json. Regenerate with
// `npm run gen:termaliases`.
//
// A name is a key whose string is the label itself, or — for a concept the
// screen only shows inside a longer label — the name plus the key whose zh and
// en strings contain it (`foundIn`); the generator fails if either does not.
// `spokenZh` is a Chinese name people use that no screen shows; it only adds to
// the Chinese cell of a concept that also has a screen name.
//
// Only OffiCraft's own terms and terms the Global Context uses get a row;
// generic labels such as Settings or Theme are left out.

export type TermName = string | { zh: string; en: string; foundIn: string } | { spokenZh: string };

export const TERM_ALIASES: readonly (readonly TermName[])[] = [
  ["nav.office"],
  [{ zh: "請示卡", en: "Reply card", foundIn: "replies.tabsLabel" }, "nav.replies"],
  ["nav.tasks"],
  ["tasks.terminate"],
  ["tasks.forceDone"],
  ["tasks.progressLabel"],
  [{ zh: "提醒", en: "Reminder", foundIn: "reminders.title" }],
  ["settings.manuals"],
  ["nav.sharedDocs", { spokenZh: "共享文件" }],
  ["nav.secrets"],
  ["nav.lore"],
  [{ zh: "成員傳承", en: "Member lore", foundIn: "settings.loreCapRole" }],
  [{ zh: "任務傳承", en: "Task lore", foundIn: "settings.loreCapManualSub" }],
  ["lore.loreTypeInstructionConflict"],
  ["lore.loreTypeInstructionSupplement"],
  ["lore.loreTypeOwnerDecision"],
  ["lore.loreTypeOwnerPreference"],
  ["settings.globalContext"],
  ["settings.systemName"],
  ["settings.customName"],
  ["settings.bootName"],
  ["settings.roles"],
  ["mp.resumeSummary.rosterDutyLabel"],
  [{ zh: "判準", en: "Insight", foundIn: "mp.insight" }],
  ["settings.assigneeKindMember"],
  ["office.staffTitle"],
  ["office.outsource.title"],
  ["office.role.assistant"],
  ["lifecycle.action.spawn"],
  ["mp.refocus"],
  ["lifecycle.action.stop"],
  ["lifecycle.action.accelerated-stop"],
  ["mp.resumeSummary.machinesSection"],
  [{ zh: "回呼端點", en: "Webhook endpoints", foundIn: "mp.webhook.empty" }],
];

import { useEffect, useId, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { taskTypeLabel } from "../lib/taskTypeLabel";
import type { Dict } from "../i18n/locales/zh";
import type {
  BootDocKind,
  RoleSummaryView,
  VersionView,
  ReleaseCheckView,
  BackupFileInventoryView,
  BackupPoolInventoryView,
} from "../types";
import { api, type ServerSettingsView, type ServerSettingsPatch } from "../api";
import { ApiError } from "../api/errors";
import { useVersion } from "../hooks/useVersion";
import { useBackupHealth } from "../hooks/useBackupHealth";
import { SigningKeysCard } from "./SigningKeysCard";
import {
  backupIndicatorState,
  backupStatusLabel,
  backupReasonText,
} from "../lib/backupHealth";
import { formatDuration } from "../lib/duration";
import { formatAbsolute } from "../lib/dateFormat";
import {
  DUE_SOON_LEAD_MINUTES_MAX,
  DUE_SOON_LEAD_MINUTES_MIN,
  LEAD_UNIT_MINUTES,
  LEAD_UNITS,
  type LeadUnit,
  leadMinutesFromDraft,
  splitLeadMinutes,
} from "../lib/dueDate";
import { formatBuildVersion } from "../lib/versionFormat";
import { useGlobalContext } from "../hooks/useGlobalContext";
import { useRole, useRoles } from "../hooks/useRoles";
import { useServerSettings } from "../hooks/useServerSettings";
import { refreshServerSettings } from "../hooks/sharedServerSettings";
import { useTaskManual, useTaskManuals } from "../hooks/useTaskManuals";
import { useMembers } from "../hooks/useMembers";
import {
  TaskManualsList,
  TaskManualHub,
  TaskManualDefinitionPage,
} from "./TaskManualsPage";
import type { TaskManualPatch } from "../api/adapter";
import { isHttpStatus } from "../api/errors";
import { BootDocPage } from "./BootDocPage";
import { DocCard } from "./DocCard";
import { InsightCard } from "./InsightCard";
import { navigateHash, useHashRoute } from "../lib/hashRoute";
import { DOC_CAP_CHARS_MIN, DOC_CAP_CHARS_MAX, runeLength } from "../api/docCap";
import { BOOT_DOCS } from "../lib/sharedValues.generated";
import {
  CHAT_BUDGET_CHARS_MAX,
  CHAT_BUDGET_CHARS_MIN,
} from "../api/chatBudget";
import {
  STEP_NOTE_CAP_CHARS_MAX,
  STEP_NOTE_CAP_CHARS_MIN,
} from "../api/stepNoteCap";
import {
  LORE_FOLD_CAP_CHARS_MIN,
  LORE_FOLD_CAP_CHARS_MAX,
  LORE_ENTRY_CAP_CHARS_MIN,
  LORE_ENTRY_CAP_CHARS_MAX,
} from "../api/loreCap";
import { BACKUP_RETAIN_MAX, BACKUP_RETAIN_MIN } from "../api/backupRetain";
import { BACKUP_INTERVAL_SECS_MAX, BACKUP_INTERVAL_SECS_MIN } from "../api/backupInterval";
import { LOG_KEEP_DAYS_MAX, LOG_KEEP_DAYS_MIN } from "../api/logKeepDays";
import {
  DURATION_UNITS,
  durationSecsFromDraft,
  splitDurationSecs,
  SECRET_CARD_RETRIEVED_RETENTION_SECS_MAX,
  SECRET_CARD_RETRIEVED_RETENTION_SECS_MIN,
  SECRET_CARD_UNRETRIEVED_TTL_SECS_MAX,
  SECRET_CARD_UNRETRIEVED_TTL_SECS_MIN,
  type DurationUnit,
} from "../api/secretCardSettings";
import { SuggestedRepliesEditor } from "./SuggestedRepliesEditor";

/** The adjustable document caps (T-ae38, widened by T-30f1), in the order the
 * parameters card lists them: the two role-journal segments in journal order
 * (Duty → Insight), then the task manual's SOP. The key IS the ServerSettingsView /
 * ServerSettingsPatch field, so the row cannot read one setting and write
 * another.
 *
 * `min` is ONE SHARED FLOOR since owner 2026-09-07 (card rc-5b66ba099e28,
 * option [1]): every row is `DOC_CAP_CHARS_MIN`, so each knob moves in BOTH
 * directions instead of raising only. It was per-row before, each row carrying
 * its own shipped default, on the reasoning that lowering a cap stranded
 * existing legal documents; it does not — a lowered cap binds the next write,
 * nothing stored is truncated, and an over-cap document still saves while it is
 * getting shorter. The floor and the shared ceiling come from docCap.ts
 * (generated from server/ocserverd/domain.go) and are never restated here. */
type DocCapField =
  | "docCapCharsDuty"
  | "docCapCharsInsight"
  | "docCapCharsManualSop";

const DOC_CAP_FIELDS: Record<
  DocCapField,
  { min: number; inputId: string; labelKey: "docCapDuty" | "docCapInsight" | "docCapManualSop"; subKey: "docCapDutySub" | "docCapInsightSub" | "docCapManualSopSub" }
> = {
  docCapCharsDuty: { min: DOC_CAP_CHARS_MIN, inputId: "param-doc-cap-duty", labelKey: "docCapDuty", subKey: "docCapDutySub" },
  docCapCharsInsight: { min: DOC_CAP_CHARS_MIN, inputId: "param-doc-cap-insight", labelKey: "docCapInsight", subKey: "docCapInsightSub" },
  docCapCharsManualSop: { min: DOC_CAP_CHARS_MIN, inputId: "param-doc-cap-manual-sop", labelKey: "docCapManualSop", subKey: "docCapManualSopSub" },
};

const DOC_CAP_ORDER: DocCapField[] = [
  "docCapCharsDuty",
  "docCapCharsInsight",
  "docCapCharsManualSop",
];

/** The four 傳承 knobs (T-33), in the order the parameters card lists them: the
 * two FOLD budgets first (how much 傳承 a boot document / a manual read
 * carries), then the two ENTRY bounds (the longest title and body one write may
 * store). Like `DOC_CAP_FIELDS` the key IS the ServerSettingsView /
 * ServerSettingsPatch field, so a row cannot read one setting and write another.
 *
 * 🔴 A SEPARATE TABLE FROM `DOC_CAP_FIELDS`, AND THE RANGES ARE WHY — the same
 * ruling that gave the chat budget and the step-note cap their own rows. That
 * table carries one shared floor of `DOC_CAP_CHARS_MIN` and `DOC_CAP_CHARS_MAX`;
 * these four sit in two ranges of their own, neither of them that one. Both
 * tables go DOWN as well as up: a doc cap binds the next write against a STORED
 * document (owner 2026-09-07), and an over-cap 傳承 field stays as stored and
 * can still be edited as long as the edit shortens it. The owner lowered two of
 * these himself the day they shipped (title 140 → 80, body 1000 → 500).
 *
 * They are a TABLE rather than four hand-written rows because, unlike the chat
 * budget and the step-note cap, these four are the same shape as each other —
 * two pairs sharing two ranges. `min`/`max` are per row for that reason: the
 * fold budgets and the entry bounds do not share a range. */
type LoreCapField =
  | "loreCapCharsRole"
  | "loreCapCharsManual"
  | "loreCapCharsTitle"
  | "loreCapCharsBody";

const LORE_CAP_FIELDS: Record<
  LoreCapField,
  {
    min: number;
    max: number;
    inputId: string;
    labelKey:
      | "loreCapRole"
      | "loreCapManual"
      | "loreCapTitle"
      | "loreCapBody";
    subKey:
      | "loreCapRoleSub"
      | "loreCapManualSub"
      | "loreCapTitleSub"
      | "loreCapBodySub";
  }
> = {
  loreCapCharsRole: {
    min: LORE_FOLD_CAP_CHARS_MIN,
    max: LORE_FOLD_CAP_CHARS_MAX,
    inputId: "param-lore-cap-role",
    labelKey: "loreCapRole",
    subKey: "loreCapRoleSub",
  },
  loreCapCharsManual: {
    min: LORE_FOLD_CAP_CHARS_MIN,
    max: LORE_FOLD_CAP_CHARS_MAX,
    inputId: "param-lore-cap-manual",
    labelKey: "loreCapManual",
    subKey: "loreCapManualSub",
  },
  loreCapCharsTitle: {
    min: LORE_ENTRY_CAP_CHARS_MIN,
    max: LORE_ENTRY_CAP_CHARS_MAX,
    inputId: "param-lore-cap-title",
    labelKey: "loreCapTitle",
    subKey: "loreCapTitleSub",
  },
  loreCapCharsBody: {
    min: LORE_ENTRY_CAP_CHARS_MIN,
    max: LORE_ENTRY_CAP_CHARS_MAX,
    inputId: "param-lore-cap-body",
    labelKey: "loreCapBody",
    subKey: "loreCapBodySub",
  },
};

const LORE_CAP_ORDER: LoreCapField[] = [
  "loreCapCharsRole",
  "loreCapCharsManual",
  "loreCapCharsTitle",
  "loreCapCharsBody",
];
import { McpIntegrationPage } from "./McpIntegrationPage";
import { Breadcrumbs, type Crumb } from "./Breadcrumbs";
import {
  ChevronRightIcon,
  DownloadIcon,
  ShieldIcon,
  FileTextIcon,
  UsersIcon,
  GlobeIcon,
  UserIcon,
  PencilIcon,
  BoltIcon,
  LogOutIcon,
  MonitorIcon,
  GearIcon,
  LinkIcon,
  TrashIcon,
  RefreshIcon,
  MoonIcon,
  ClockIcon,
  SwapIcon,
  PersonPlusIcon,
  CheckIcon,
  BellIcon,
  UnknownIcon,
  BriefcaseIcon,
  ChatBubbleIcon,
  BookIcon,
} from "./icons";

/** WHICH GROUP a boot document's list row sits in — the owner's own reading of
 * these documents (定稿 2026-08-24): an agent's life from the top
 * (上線 → 下線), then the things that happen to a TASK.
 *
 * ⚠️ THREE GROUPS, not four. The old 唯讀 group is gone and task_unblocked is
 * back with the other task events, where it always belonged by subject. A group was never the right place to
 * say "you may not edit this": whether a document may be edited is the
 * SERVER's answer, arrives on the document's own read (`readOnly`), and is what
 * BootDocPage acts on. A row's group only decides where it is printed.
 *
 * `user` is not one of the three: its rows sit under 使用者偏好 at the top beside
 * 使用者自訂, outside the developer-mode lock (owner: 「可以改的放使用者自訂」), and
 * carry no 可編輯 tag because they are always editable.
 *
 * `mcp` rows sit on their own page, MCP agent 情境: connected AI tools read
 * them, members never do. */
type BootDocGroup = "user" | "launch" | "stop" | "task" | "mcp";

type BootDocLockedGroup = Exclude<BootDocGroup, "user" | "mcp">;

const BOOT_DOC_GROUP_ORDER: BootDocLockedGroup[] = ["launch", "stop", "task"];

const BOOT_DOC_GROUP_LABEL: Record<BootDocLockedGroup, SettingsTextKey> = {
  launch: "globalSection",
  stop: "stopSection",
  task: "taskEventSection",
};

/** The keys of the settings dictionary this table addresses. Typed rather than
 * `string` so a row cannot name wording that does not exist. */
type SettingsTextKey = {
  [K in keyof Dict["settings"]]: Dict["settings"][K] extends string ? K : never;
}[keyof Dict["settings"]];

interface BootDocRowIcon {
  Icon: (props: { size?: number; className?: string }) => ReactNode;
  tone: "violet" | "blue" | "purple" | "neutral";
}

/** The cockpit's own half of a boot-document row: where it is printed and in
 * what words. Which documents exist, under which keys, and whether they may be
 * edited is the server's registry, generated into `BOOT_DOCS`. */
type IndexRowWords = BootDocRowIcon & {
  group: BootDocGroup;
  nameKey: SettingsTextKey;
  subKey?: SettingsTextKey;
};

/** A row that opens one document also titles its history and its save
 * confirmation. */
type DocumentRowWords = IndexRowWords & {
  historyKey: SettingsTextKey;
  confirmKey: SettingsTextKey;
  noteKey?: SettingsTextKey;
  emptyDefault?: true;
};

/** The kinds the generated registry serves under more than one key. Their row
 * opens an index, so only they may leave out the document-page words; a
 * single-key row without them does not compile. */
type IndexBootDocKind = Extract<
  (typeof BOOT_DOCS)[number],
  { keys: readonly [string, string, ...string[]] }
>["kind"];

type BootDocRowUi<K extends BootDocKind> = K extends IndexBootDocKind
  ? IndexRowWords
  : DocumentRowWords;

function isDocumentRowWords(
  ui: IndexRowWords | DocumentRowWords
): ui is DocumentRowWords {
  return "historyKey" in ui && "confirmKey" in ui;
}

type BootDocRow =
  | (IndexRowWords & {
      /** 啟動步驟 is TWO documents (claude / codex), so its row opens an
       * INDEX rather than a document. Only the codex one hands control back
       * to the sidecar, so their steps are numbered one apart and nothing may
       * address "the" boot sequence. */
      index: true;
    })
  | (DocumentRowWords & {
      index: false;
      /** The server's `read_only`, so the list row does not offer an edit;
       * the document page still acts on the server's answer. */
      readOnly: boolean;
      docKey: string;
    });

/**
 * The words and icon of each boot/lifecycle document's row. It is a
 * `Record<BootDocKind, …>` on purpose: a kind added to the wire enum without a
 * row here does not compile, and docCap.ts fails to compile when the server's
 * registry and that enum name different kinds.
 *
 * Declaration order IS display order within a group; the groups themselves are
 * ordered by BOOT_DOC_GROUP_ORDER.
 */
const BOOT_DOC_UI: { [K in BootDocKind]: BootDocRowUi<K> } = {
  user_language: {
    group: "user",
    nameKey: "userLanguageName",
    subKey: "userLanguageSub",
    Icon: ChatBubbleIcon,
    tone: "violet",
    historyKey: "historyUserLanguageTitle",
    confirmKey: "bootDocSaveConfirmUserLanguage",
  },
  system_interaction: {
    group: "launch",
    nameKey: "systemName",
    subKey: "systemSub",
    Icon: GlobeIcon,
    tone: "violet",
    historyKey: "historyBootSystemTitle",
    confirmKey: "bootDocSaveConfirmSystem",
  },
  term_glossary: {
    group: "launch",
    nameKey: "termGlossaryName",
    Icon: BookIcon,
    tone: "blue",
    historyKey: "historyTermGlossaryTitle",
    confirmKey: "bootDocSaveConfirmTermGlossary",
  },
  boot_sequence: {
    group: "launch",
    nameKey: "bootName",
    Icon: BoltIcon,
    tone: "violet",
  },
  offboard: {
    group: "stop",
    nameKey: "offboardName",
    Icon: LogOutIcon,
    tone: "blue",
    historyKey: "historyBootOffboardTitle",
    confirmKey: "bootDocSaveConfirmOffboard",
  },
  accelerated_stop: {
    group: "stop",
    nameKey: "acceleratedStopName",
    Icon: ClockIcon,
    tone: "blue",
    historyKey: "historyAcceleratedStopTitle",
    confirmKey: "bootDocSaveConfirmAcceleratedStop",
  },
  task_closeout: {
    group: "task",
    nameKey: "taskCloseoutName",
    Icon: CheckIcon,
    tone: "purple",
    historyKey: "historyTaskCloseoutTitle",
    confirmKey: "bootDocSaveConfirmTaskEvent",
  },
  task_reassign_predecessor: {
    group: "task",
    nameKey: "taskReassignPredecessorName",
    Icon: SwapIcon,
    tone: "purple",
    historyKey: "historyTaskReassignPredecessorTitle",
    confirmKey: "bootDocSaveConfirmTaskEvent",
  },
  task_takeover_with_predecessor: {
    group: "task",
    nameKey: "taskTakeoverWithPredecessorName",
    subKey: "taskTakeoverWithPredecessorSub",
    Icon: PersonPlusIcon,
    tone: "purple",
    historyKey: "historyTaskTakeoverWithPredecessorTitle",
    confirmKey: "bootDocSaveConfirmTaskEvent",
  },
  task_unblocked: {
    group: "task",
    nameKey: "taskUnblockedName",
    Icon: BellIcon,
    tone: "neutral",
    historyKey: "historyTaskUnblockedTitle",
    confirmKey: "bootDocSaveConfirmTaskEvent",
  },
  task_ready_for_done: {
    group: "task",
    nameKey: "taskReadyForDoneName",
    Icon: CheckIcon,
    tone: "neutral",
    historyKey: "historyTaskReadyForDoneTitle",
    confirmKey: "bootDocSaveConfirmTaskEvent",
  },
  mcp_user_additions: {
    group: "mcp",
    nameKey: "mcpUserAdditionsName",
    subKey: "mcpUserAdditionsSub",
    Icon: PencilIcon,
    tone: "violet",
    historyKey: "historyMcpUserAdditionsTitle",
    confirmKey: "bootDocSaveConfirmMcpUserAdditions",
    noteKey: "mcpUserAdditionsNote",
    emptyDefault: true,
  },
  mcp_system_instructions: {
    group: "mcp",
    nameKey: "mcpSystemInstructionsName",
    subKey: "mcpSystemInstructionsSub",
    Icon: GlobeIcon,
    tone: "blue",
    historyKey: "historyMcpSystemInstructionsTitle",
    confirmKey: "bootDocSaveConfirmMcpSystemInstructions",
  },
};

/** The settings rows: the cockpit's words over the server's registry, in
 * BOOT_DOC_UI's order. */
export const BOOT_DOC_ROWS = Object.fromEntries(
  (
    Object.entries(BOOT_DOC_UI) as [
      BootDocKind,
      IndexRowWords | DocumentRowWords,
    ][]
  ).map(([kind, ui]): [BootDocKind, BootDocRow] => {
    const doc = BOOT_DOCS.find((d) => d.kind === kind);
    if (!doc) throw new Error(`boot document kind ${kind} is not in the generated registry`);
    const keys: readonly string[] = doc.keys;
    if (keys.length > 1) return [kind, { ...ui, index: true }];
    if (!isDocumentRowWords(ui)) {
      throw new Error(`boot document row ${kind} lacks its history/confirm wording`);
    }
    return [kind, { ...ui, index: false, readOnly: doc.readOnly, docKey: keys[0] }];
  })
) as Record<BootDocKind, BootDocRow>;

/** ONE settings-list row for a boot/lifecycle document. The row takes its
 * accessible name from its own visible title — do NOT give it a shared
 * aria-label: T-6278's review sent a build back precisely for that, because two
 * rows announcing the same name is "two documents you cannot tell apart"
 * rebuilt in the accessibility tree. */
function BootDocEntry({
  kind,
  row,
  editableTag,
  onOpen,
}: {
  kind: BootDocKind;
  row: (typeof BOOT_DOC_ROWS)[BootDocKind];
  editableTag: boolean;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  const { Icon } = row;
  const id = useId();
  const tag = editableTag
    ? t.settings.bootDocEditableTag
    : "readOnly" in row && row.readOnly
      ? t.settings.bootDocReadOnlyTag
      : undefined;
  const hint = row.subKey && t.settings[row.subKey];
  return (
    <button
      type="button"
      className="set-entry"
      data-testid={`boot-doc-entry-${kind}`}
      aria-labelledby={setEntryLabelledBy(id, tag)}
      aria-describedby={hint ? `${id}-hint` : undefined}
      onClick={onOpen}
    >
      <span className={`set-entry__icon set-entry__icon--${row.tone}`}>
        <Icon size={18} />
      </span>
      <SetEntryText id={id} name={t.settings[row.nameKey]} hint={hint} tag={tag} />
      <ChevronRightIcon size={18} className="set-entry__chev" />
    </button>
  );
}

/** A settings-list row's title with its explanation (if any) behind ⓘ and its
 * state as a visible tag. The row button names itself from the title and the tag
 * (`setEntryLabelledBy`) and, when there is a hint, is described by `${id}-hint`. */
function SetEntryText({
  id,
  name,
  hint,
  tag,
}: {
  id: string;
  name: string;
  hint?: string;
  tag?: string;
}) {
  return (
    <span className="set-entry__body">
      <span className="set-entry__name">
        <span id={`${id}-name`}>{name}</span>
        {hint && <InfoHint about={name} hint={hint} descriptionId={`${id}-hint`} />}
        {tag && (
          <span id={`${id}-tag`} className="set-badge" data-testid="set-entry-tag">
            {tag}
          </span>
        )}
      </span>
    </span>
  );
}

/** A small heading over a list of settings rows (設定首頁, 全域情境). */
function SetEntryGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="set-group-label">{label}</div>
      <div className="set-entries">{children}</div>
    </div>
  );
}

function setEntryLabelledBy(id: string, tag: string | undefined): string {
  return tag ? `${id}-name ${id}-tag` : `${id}-name`;
}

/** The rows of one group, in declaration order. */
function bootDocRowsIn(
  group: BootDocGroup
): [BootDocKind, (typeof BOOT_DOC_ROWS)[BootDocKind]][] {
  return (
    Object.entries(BOOT_DOC_ROWS) as [
      BootDocKind,
      (typeof BOOT_DOC_ROWS)[BootDocKind],
    ][]
  ).filter(([, row]) => row.group === group);
}
import { ThemeSettings } from "./ThemeSettings";
import { GuidePage } from "./UserGuidePage";
import { ConfirmModal } from "./ConfirmModal";
import { InfoHint, TitleWithInfo } from "./InfoHint";
import "./settings.css";

// Which settings sub-view is showing. Navigation is internal to the page; the
// user leaves Settings entirely by clicking a nav tab (App owns that).
// The old single "global" doc is the blocks of the assembled boot context
// (global-context-3block-restructure): "system" (系統互動) / "custom"
// (使用者自訂, the additive block behind /api/global-context) / "boot"
// (啟動步驟, ONE VIEW PER RUNTIME — see the boot view below). T-791e: all of
// them are owner-editable now; "read-only seed" no longer describes any of
// them, and the two boot sequences are separate documents.
type View =
  | { kind: "landing" }
  | { kind: "software" }
  | { kind: "security" }
  | { kind: "mcp" }
  | { kind: "roles" }
  // 全域情境 (T-a241) — the boot/lifecycle documents' OWN settings section.
  // They were never role definitions; 角色誌 merely happened to exist first, so
  // the list of them was printed there. This view is that list's own page, and
  // 角色誌 is left with roles.
  | { kind: "globalContext" }
  | { kind: "mcpContext" }
  | { kind: "params" }
  | { kind: "advanced" }
  | { kind: "theme" }
  | { kind: "custom" }
  // 啟動步驟 is TWO documents. `boot` is the INDEX — two nav rows, one per
  // runtime — and `bootRuntime` is one runtime's own page (T-bac4, owner:「可以
  // 改成像任務手冊那樣嗎」). The index carries no document of its own, which is
  // why it may be keyless; every document still has its own page.
  | { kind: "boot" }
  | { kind: "bootRuntime"; runtime: "claude" | "codex" }
  // Every OTHER boot/lifecycle document opens through ONE view (T-3201). It
  // carries the address rather than a name per document, so the tenth document
  // adds a row to BOOT_DOC_ROWS and nothing here.
  | { kind: "bootDoc"; docKind: BootDocKind; docKey: string }
  | { kind: "role"; key: string }
  | { kind: "manuals" }
  // 任務手冊詳情 = hub (摘要卡 + 任務規劃入口卡): the 任務規劃 card
  // (任務定義) PUSHES its own sub-page (owner 2026-07-20).
  | { kind: "manual"; key: string }
  | { kind: "manualDef"; key: string };

export function SettingsPage({
  initialManualKey,
  initialRoles,
  initialRolesCreate,
  initialRoleKey,
}: {
  /** #settings/manuals/<key> deep-link (T-e987 任務類型 label 跳轉): open
   * straight on that manual's hub. Read once as the initial view — an
   * unknown/deleted key self-heals to the manuals list (the {kind:"manual"}
   * render below). App keys SettingsPage on the manual key so a fresh
   * deep-link re-mounts here. */
  initialManualKey?: string;
  /** #settings/roles deep-link (T-f074 正職 header ➕👤): open straight on the
   * 角色誌 list so the owner can add a role. Same one-shot initial-view read
   * as initialManualKey; App keys SettingsPage on it so a fresh deep-link
   * re-mounts here. */
  initialRoles?: boolean;
  /** #settings/roles/new deep-link (T-25b7 roster ➕👤): open the 角色誌 list
   * with the inline 新增角色 create row already expanded. Implies the roles
   * view; a one-shot initial read (App keys SettingsPage on it), consumed the
   * moment the user navigates away from the roles view. */
  initialRolesCreate?: boolean;
  /** #settings/roles/<roleKey> deep-link (roster role-line gear): open
   * straight on that role's definition page. Same one-shot initial-view read
   * as initialManualKey (App keys SettingsPage on it); an unknown/deleted key
   * self-heals to the roles list once roles have loaded. */
  initialRoleKey?: string;
} = {}) {
  const { t } = useI18n();
  const bootRowsId = useId();
  const [route] = useHashRoute();
  const [view, setView] = useState<View>(
    initialManualKey
      ? { kind: "manual", key: initialManualKey }
      : initialRoleKey
        ? { kind: "role", key: initialRoleKey }
        : initialRoles || initialRolesCreate
          ? { kind: "roles" }
          : { kind: "landing" }
  );
  // One-shot create-mode intent from the #settings/roles/new deep-link. Seeds
  // the roles list's inline create row on the initial landing, then clears the
  // moment we leave the roles view — so navigating role detail ⇄ back to the
  // list does NOT force the create row open again.
  const [rolesCreatePending, setRolesCreatePending] = useState(
    !!initialRolesCreate
  );
  useEffect(() => {
    if (view.kind !== "roles") setRolesCreatePending(false);
  }, [view.kind]);

  // Lifted so edits/resets stay coherent across the list ⇄ detail navigation
  // (a single source of truth per resource).
  const version = useVersion();
  const gc = useGlobalContext();
  const rolesH = useRoles();
  const params = useServerSettings();
  // 任務手冊 (SPEC §5) — lifted like the others so list ⇄ detail stay coherent;
  // the roster feeds the manual detail's 負責成員 member picker.
  const manualsH = useTaskManuals();
  const { members } = useMembers({ showsUnread: false });
  // T-1170: neither list answer carries its long documents any more, so the
  // pages that RENDER one read it themselves — named, and only while that page
  // is on screen (`""` requests nothing). Called unconditionally here because
  // hooks must be; the branches below just consume the result.
  const roleDoc = useRole(view.kind === "role" ? view.key : "");
  const manualDoc = useTaskManual(view.kind === "manualDef" ? view.key : "");

  // ── unified breadcrumb navigation (T-8f6e) ──
  // Crumb jumps move the internal view via setView; where the target segment
  // has a hash route (#settings / #settings/roles) the hash is written too —
  // through lib/hashRoute, the single routing seam — so App (which keys
  // SettingsPage on the route) re-mounts deep-linked sessions onto the same
  // view and the URL never lies about where the owner is.
  const goLanding = () => {
    setView({ kind: "landing" });
    navigateHash({ page: "settings" });
  };
  const goRoles = () => {
    setView({ kind: "roles" });
    navigateHash({ page: "settings", settingsRoles: true });
  };
  // 全域情境 has no hash route of its own — none of the ten documents ever had
  // one (see lib/hashRoute), so this jump moves the internal view and writes
  // nothing. Inventing a route here would put an address in the URL that a
  // reload could not honour.
  const goGlobalContext = () => setView({ kind: "globalContext" });
  const crumbRoot: Crumb = { label: t.settings.title, onClick: goLanding };
  const crumbRoles: Crumb = { label: t.settings.roles, onClick: goRoles };
  /** The middle segment of every boot/lifecycle document's trail — 全域情境
   * since T-a241, because that is the page those documents are listed on. */
  const crumbGlobalContext: Crumb = {
    label: t.settings.globalContext,
    onClick: goGlobalContext,
  };

  const crumbMcpContext: Crumb = {
    label: t.settings.mcpContext,
    onClick: () => setView({ kind: "mcpContext" }),
  };

  if (route.page === "settings" && route.settingsGuide) {
    return <GuidePage crumbRoot={crumbRoot} />;
  }

  if (view.kind === "software") {
    return (
      <SoftwareUpdate
        version={version.version}
        onRefreshVersion={version.refresh}
        settings={params.settings}
        settingsError={params.error}
        saveError={params.saveError}
        onSave={params.save}
        onClearSaveError={params.clearSaveError}
        onOpenRetentionSettings={() => setView({ kind: "advanced" })}
        crumbs={[crumbRoot, { label: t.settings.software }]}
      />
    );
  }

  if (view.kind === "mcp") {
    return <McpIntegrationPage crumbs={[crumbRoot, { label: t.aiTools.title }]} />;
  }

  if (view.kind === "security") {
    return (
      <ServerParams
        scope="security"
        settings={params.settings}
        error={params.error}
        saveError={params.saveError}
        onSave={params.save}
        onClearSaveError={params.clearSaveError}
        crumbs={[crumbRoot, { label: t.settings.security }]}
      >
        {params.settings?.developerMode && <SigningKeysCard />}
      </ServerParams>
    );
  }

  // A #settings/roles/<roleKey> deep-link whose key no longer resolves
  // self-heals to the roles list once loading settled (manual-hub precedent)
  // — never render a fabricated role. While roles are still loading the role
  // view below renders its own honest loading state.
  const roleViewStale =
    view.kind === "role" &&
    !rolesH.loading &&
    !rolesH.roles.some((r) => r.key === view.key);

  if (view.kind === "roles" || roleViewStale) {
    return (
      <RolesLog
        roles={rolesH.roles}
        // Honest: a failed role load must not read as "no roles". The
        // global-context load is not this page's concern any more (T-a241) —
        // it is reported on 全域情境, where its documents are listed.
        error={rolesH.error}
        crumbs={[crumbRoot, { label: t.settings.roles }]}
        onOpenRole={(key) => setView({ kind: "role", key })}
        onCreate={rolesH.create}
        onDelete={rolesH.remove}
        autoCreate={rolesCreatePending}
      />
    );
  }

  if (view.kind === "globalContext") {
    return (
      <GlobalContextSection
        // A failed /api/global-context read is reported HERE now — it is the
        // 使用者自訂 row's own document, and this is the page that prints it.
        error={gc.error}
        crumbs={[crumbRoot, { label: t.settings.globalContext }]}
        onOpenCustom={() => setView({ kind: "custom" })}
        onOpenBootIndex={() => setView({ kind: "boot" })}
        onOpenBootDoc={(docKind, docKey) =>
          setView({ kind: "bootDoc", docKind, docKey })
        }
        developerMode={params.settings?.developerMode}
      />
    );
  }

  if (view.kind === "mcpContext") {
    return (
      <McpContextSection
        crumbs={[crumbRoot, { label: t.settings.mcpContext }]}
        onOpenBootDoc={(docKind, docKey) =>
          setView({ kind: "bootDoc", docKind, docKey })
        }
        developerMode={params.settings?.developerMode}
      />
    );
  }

  const manualsCrumbs: Crumb[] = [crumbRoot, { label: t.settings.manuals }];

  if (view.kind === "manuals") {
    return (
      <TaskManualsList
        manuals={manualsH.manuals}
        loading={manualsH.loading}
        error={manualsH.error}
        crumbs={manualsCrumbs}
        onOpen={(key) => setView({ kind: "manual", key })}
        onCreate={manualsH.create}
        onDelete={manualsH.remove}
      />
    );
  }

  if (view.kind === "manual") {
    const key = view.key;
    const manual = manualsH.manuals.find((m) => m.typeKey === key);
    // A deleted/unknown key self-heals to the list (same rule as stale hash
    // ids elsewhere) — never render a fabricated manual.
    if (!manual) {
      return (
        <TaskManualsList
          manuals={manualsH.manuals}
          loading={manualsH.loading}
          error={manualsH.error}
          crumbs={manualsCrumbs}
          onOpen={(k) => setView({ kind: "manual", key: k })}
          onCreate={manualsH.create}
          onDelete={manualsH.remove}
        />
      );
    }
    return (
      <TaskManualHub
        manual={manual}
        members={members}
        crumbs={[
          crumbRoot,
          {
            label: t.settings.manuals,
            onClick: () => setView({ kind: "manuals" }),
          },
          // T-fa76: the crumb shows the human label (mono only when falling
          // back to the raw type_key).
          {
            label: taskTypeLabel(t, manual.typeKey, manual.displayName),
            mono: !manual.displayName,
          },
        ]}
        onSave={(patch) => manualsH.update(key, patch)}
        onOpenDefinition={() => setView({ kind: "manualDef", key })}
      />
    );
  }

  // 任務定義 sub-page (owner 2026-07-20) — pushed from the hub. It
  // self-heals to the manuals list on an unknown/deleted key (the hub's rule),
  // and its breadcrumb's <type> segment jumps back to the hub.
  if (view.kind === "manualDef") {
    const key = view.key;
    const manual = manualsH.manuals.find((m) => m.typeKey === key);
    if (!manual) {
      return (
        <TaskManualsList
          manuals={manualsH.manuals}
          loading={manualsH.loading}
          error={manualsH.error}
          crumbs={manualsCrumbs}
          onOpen={(k) => setView({ kind: "manual", key: k })}
          onCreate={manualsH.create}
          onDelete={manualsH.remove}
        />
      );
    }
    const subCrumbs: Crumb[] = [
      crumbRoot,
      { label: t.settings.manuals, onClick: () => setView({ kind: "manuals" }) },
      {
        label: taskTypeLabel(t, manual.typeKey, manual.displayName),
        mono: !manual.displayName,
        onClick: () => setView({ kind: "manual", key }),
      },
      { label: t.settings.manualTabDefinition },
    ];
    // WRITE THEN RE-READ (T-91). This page used to adopt the update's echo —
    // the manual AFTER the edit — but the receipt that write is moving to
    // reports only the SIZES of the documents it touched, so adopting it would
    // put a blank SOP on screen with nothing thrown. The list refetch inside
    // `update` does not cover this page either (the directory carries neither
    // document), so the page re-reads its own manual rather than waiting for an
    // SSE frame.
    const onSave = async (patch: TaskManualPatch) => {
      await manualsH.update(key, patch);
      // But the RE-READ is its own promise. TaskManualsPage maps a rejection here
      // to 儲存失敗 — for an edit the server already has — and the owner's natural
      // retry writes it a second time. The page can be stale; it must not lie.
      try {
        await manualDoc.refetch();
      } catch (e) {
        console.warn(
          "SettingsPage: manual re-read after save failed (the manual was saved)",
          e
        );
      }
    };
    // A restore rewrites ONE of the manual's documents server-side, so this
    // page re-reads its own manual; the list follows for the row it shows.
    const onRestored = async () => {
      await manualDoc.refetch();
      await manualsH.refetch();
    };
    const onReset = manual.isSeed
      ? async () => {
          await manualsH.reset(key);
          try {
            await manualDoc.refetch();
          } catch (e) {
            console.warn(
              "SettingsPage: manual re-read after reset failed (the manual was reset)",
              e
            );
          }
        }
      : undefined;
    return (
      <TaskManualDefinitionPage
        manual={manualDoc.manual}
        loadError={manualDoc.error}
        crumbs={subCrumbs}
        onSave={onSave}
        onRestored={onRestored}
        onReset={onReset}
      />
    );
  }

  if (view.kind === "params" || view.kind === "advanced") {
    const scope = view.kind === "params" ? "general" : "advanced";
    return (
      <ServerParams
        scope={scope}
        settings={params.settings}
        error={params.error}
        saveError={params.saveError}
        onSave={params.save}
        onClearSaveError={params.clearSaveError}
        crumbs={[
          crumbRoot,
          { label: scope === "general" ? t.settings.params : t.settings.advanced },
        ]}
      />
    );
  }

  if (view.kind === "theme") {
    // 主題 — the theme MANAGEMENT surface (T-16a1 P3b). Add / import / export /
    // edit (friendly colours + 用詞 overlay) / delete. The ProfileDropdown keeps
    // only the theme SELECTOR + language (owner IA: 偏好=選擇, 設定=管理).
    return (
      <ThemeSettings crumbs={[crumbRoot, { label: t.settings.themeManage }]} />
    );
  }

  if (view.kind === "bootDoc") {
    // ONE branch for every boot/lifecycle document but the two boot sequences
    // (which are reached through their index below). Its words come from
    // BOOT_DOC_ROWS and its behaviour comes from the document — whether it may
    // be edited at all is the server's `read_only`, which BootDocPage reads.
    // Nothing here knows or asks which document it is opening.
    const row = BOOT_DOC_ROWS[view.docKind];
    if (row.index) {
      // Unreachable by construction — only a non-index row opens this view, and
      // an index row opens `boot` instead. Narrowing rather than asserting: the
      // alternative is a cast, and a cast here would render a document page
      // with no document the day a second kind grows a second key.
      return null;
    }
    return (
      <BootDocPage
        kind={view.docKind}
        docKey={view.docKey}
        title={t.settings[row.nameKey]}
        historyTitle={row.readOnly ? "" : t.settings[row.historyKey]}
        confirmSaveBody={row.readOnly ? "" : t.settings[row.confirmKey]}
        note={row.noteKey && t.settings[row.noteKey]}
        emptyDefault={row.emptyDefault}
        crumbs={[
          crumbRoot,
          row.group === "mcp" ? crumbMcpContext : crumbGlobalContext,
          { label: t.settings[row.nameKey] },
        ]}
      />
    );
  }

  if (view.kind === "custom") {
    // 使用者自訂 — the owner-editable ADDITIVE block (/api/global-context).
    // Empty text + isDefault=true = never written; the assembled boot context
    // skips the block entirely. Save = whole-block replace, reset = tombstone.
    return (
      <DocCard
        title={t.settings.customName}
        doc={gc.ctx}
        // Its default content is the empty document, which still counts as a
        // default: the badge follows whether an overlay exists.
        hasSeed
        crumbs={[
          crumbRoot,
          crumbGlobalContext,
          { label: t.settings.customName },
        ]}
        // The server sets no cap on this document, so only its size is shown.
        usage={gc.ctx ? { size: runeLength(gc.ctx.text) } : undefined}
        onSave={gc.save}
        onReset={gc.reset}
        // Restoring rewrites the live block, so the visible doc is re-read
        // from the server rather than assumed.
        history={{
          kind: "global_context",
          docKey: "global",
          title: t.settings.historyGlobalTitle,
          // The live block under its WIRE field name — the modal's diff
          // compares a revision against what the server currently stores,
          // which is exactly the text this page is rendering. `undefined`
          // while it loads, so the diff never compares against a blank.
          currentContent: gc.ctx ? { text: gc.ctx.text } : undefined,
          onRestored: gc.refetch,
        }}
      />
    );
  }

  if (view.kind === "boot") {
    const bootRuntimeTag = params.settings?.developerMode ? t.settings.bootDocEditableTag : undefined;
    // 🔴 AN INDEX OF TWO, NOT TWO DOCUMENTS STACKED (T-bac4, owner 2026-08-15
    // on rc-08e1e073c293:「我覺得呈現方式不好，可以改成像任務手冊那樣嗎」, with
    // the 任務手冊 hub as the reference picture). Same `.set-entry` rows the
    // 任務規劃 cards use — icon, title, one-line sub, right chevron — and each
    // one PUSHES its runtime's own page.
    //
    // WHAT THIS REPLACED, AND WHY THE HISTORY MATTERS. The page used to render
    // BOTH documents stacked, then both stacked-and-collapsed (T-6278). Both
    // shapes were answers to the same complaint: he met this page on a phone,
    // scrolled the first document to its end, and read that as the end of the
    // PAGE — 啟動步驟 (Codex CLI) sat below the fold and might as well not have
    // existed. Collapsing put both headings on one screen; an index does it
    // without an expand/collapse mechanism at all, so the identity of each
    // document is carried by a permanent row rather than by a heading whose
    // position moves when its neighbour opens.
    //
    // ⚠️ THE INVARIANT THAT SURVIVES EVERY SHAPE: the two remain two SEPARATE
    // documents with separate editors, save buttons and version histories, and
    // nothing writes both. They are not interchangeable (only the codex one ends
    // its boot turn by handing control back to the sidecar that holds its
    // connection), so copying one runtime's text over the other stops that
    // runtime's agents ever booting properly, silently. Separate PAGES make that copy harder than
    // the stacked shape did, not easier.
    //
    // 🔴 EACH ROW NAMES ITS OWN DOCUMENT. T-6278's review sent that build back
    // precisely here: its collapse toggles carried an aria-label that covered
    // both documents' identity, so the very defect being fixed was reproduced
    // in the accessibility tree. The rows below take their accessible name from
    // their own visible title (bootClaudeName / bootCodexName), which is the
    // runtime — do not replace that with a shared label.
    return (
      <div className="settings">
        <Breadcrumbs
          items={[
            crumbRoot,
            crumbGlobalContext,
            { label: t.settings.bootName },
          ]}
        />
        <h1 className="settings__title">{t.settings.bootName}</h1>
        <div className="set-entries">
          <button
            type="button"
            className="set-entry"
            data-testid="boot-entry-claude"
            aria-labelledby={setEntryLabelledBy(`${bootRowsId}-claude`, bootRuntimeTag)}
            onClick={() => setView({ kind: "bootRuntime", runtime: "claude" })}
          >
            <span className="set-entry__icon set-entry__icon--violet">
              <BoltIcon size={18} />
            </span>
            <SetEntryText
              id={`${bootRowsId}-claude`}
              name={t.settings.bootClaudeName}
              tag={bootRuntimeTag}
            />
            <ChevronRightIcon size={18} className="set-entry__chev" />
          </button>
          <button
            type="button"
            className="set-entry"
            data-testid="boot-entry-codex"
            aria-labelledby={setEntryLabelledBy(`${bootRowsId}-codex`, bootRuntimeTag)}
            onClick={() => setView({ kind: "bootRuntime", runtime: "codex" })}
          >
            <span className="set-entry__icon set-entry__icon--blue">
              <MonitorIcon size={18} />
            </span>
            <SetEntryText
              id={`${bootRowsId}-codex`}
              name={t.settings.bootCodexName}
              tag={bootRuntimeTag}
            />
            <ChevronRightIcon size={18} className="set-entry__chev" />
          </button>
        </div>
      </div>
    );
  }

  if (view.kind === "bootRuntime") {
    // One runtime, one page, its own editor / save / version history / restore
    // — all of it BootDocPage's, untouched by T-bac4. `collapsible` is
    // deliberately NOT passed: a page that holds one document has nothing to
    // collapse, and the fold it existed to solve is gone with the stack.
    const claude = view.runtime === "claude";
    return (
      <BootDocPage
        kind="boot_sequence"
        docKey={view.runtime}
        title={claude ? t.settings.bootClaudeName : t.settings.bootCodexName}
        historyTitle={
          claude
            ? t.settings.historyBootClaudeTitle
            : t.settings.historyBootCodexTitle
        }
        // Both runtimes get the sentence about the SILENT failure: a mangled
        // boot sequence stops that runtime's agents attaching to SSE, so they
        // never come online and nobody is left to fix it.
        confirmSaveBody={t.settings.bootDocSaveConfirmBoot}
        // The runtime's own name is the TERMINAL crumb, so 啟動步驟 sits one
        // step up and stays clickable — Breadcrumbs renders the last segment as
        // plain text on purpose, so a trail ending at 啟動步驟 would leave the
        // reader unable to reach the other runtime without going out to 角色誌
        // and back in.
        crumbs={[
          crumbRoot,
          crumbGlobalContext,
          { label: t.settings.bootName, onClick: () => setView({ kind: "boot" }) },
          {
            label: claude
              ? t.settings.bootClaudeName
              : t.settings.bootCodexName,
          },
        ]}
      />
    );
  }

  if (view.kind === "role") {
    const role = rolesH.roles.find((r) => r.key === view.key);
    // The persona page: role definition (top) + this role's OWN insight,
    // scoped to view.key. `extra` renders inside DocCard's
    // <div className="settings"> so the card inherits page width/gutters and
    // sits directly under the role_def card.
    //
    // Localized role label (matches the office/monitor roster + mockup 助理),
    // NOT the raw seed DTO.name ("Assistant"): the whole app localizes role
    // names by key. Falls back to the DTO name / key for an unknown role.
    const roleTitle =
      (t.office.role as Record<string, string>)[view.key] ??
      role?.name ??
      view.key;
    return (
      <DocCard
        title={roleTitle}
        hasSeed={role?.isSeed}
        // 角色名 rename — CUSTOM roles only (seed titles are i18n-localized by
        // key AND server-side name-locked). Same pencil inline-edit pattern as
        // the machine row; the save rides the existing role PATCH choke, and
        // the roster's role display names follow (single truth: role.name).
        onRenameTitle={
          role && !role.isSeed
            ? async (name) => {
                await rolesH.save(view.key, { name });
                // The rename is stored; only the doc re-read below can still fail, and
                // DocCard would print that as the rename's own failure.
                try {
                  await roleDoc.refetch();
                } catch (e) {
                  console.warn(
                    "SettingsPage: role re-read after rename failed (the name was saved)",
                    e
                  );
                }
              }
            : undefined
        }
        // T-1170: the persona body is NOT on the roster row any more, so the
        // page's own read supplies it. `null` until it lands — DocCard already
        // treats that as "not loaded" (edit stays disabled) rather than as an
        // empty document, which is what stops 完成編輯 writing a blank over a
        // real definition.
        doc={
          roleDoc.role
            ? {
                text: roleDoc.role.definitionMd,
                isDefault: roleDoc.role.isDefault,
              }
            : null
        }
        // 預設 comes off the ROSTER ROW, not off the document. The roster has
        // carried `is_default` all along and it answers on its own request, so
        // this stays true through the window where `getRole` is in flight or
        // has failed — which is exactly the window in which reading it off the
        // (absent) document labelled an owner-edited role as synced.
        isDefault={role?.isDefault}
        // The roster answering while THIS read failed is a new state (they are
        // two requests now), and it has to say so instead of showing an empty
        // card under a real role's title.
        errorNote={
          roleDoc.error ? (
            <div className="set-error" data-testid="role-doc-load-error">
              {t.settings.loadError}
            </div>
          ) : roleDoc.loading ? (
            // Loading and "this document is empty" are different screens, and
            // an empty <Markdown> is indistinguishable from the second. The
            // manuals page draws no card at all until the body lands
            // (TaskManualsPage's `{manual && …}`); this page keeps its card
            // because the title, the breadcrumb and 版本紀錄 are all readable
            // without the body — so it says which state it is in instead.
            <div className="doc-card__note" data-testid="role-doc-loading">
              {t.settings.historyLoading}
            </div>
          ) : undefined
        }
        crumbs={[crumbRoot, crumbRoles, { label: roleTitle }]}
        heading={{
          label: t.settings.dutyHeading,
          icon: <BriefcaseIcon size={15} />,
          info: t.settings.dutyNote,
        }}
        // The Duty doc has had a cap since T-ae38, and this is the only place
        // an owner or an agent sees how close it is to it. Omitted while the
        // role has not loaded — an invented 0/0 would read as a real budget.
        //
        // ⚠️ ALSO omitted while the DOCUMENT has not landed, even though the
        // roster row (which carries both numbers) has. The two facts come from
        // two requests now, and printing 「310 / 1000」 above a body that is
        // blank because its own read failed puts two statements on screen that
        // contradict each other — and the reader has no way to tell which one
        // is the broken half.
        usage={
          role && roleDoc.role
            ? { size: role.sizeChars, cap: role.capChars }
            : undefined
        }
        // WRITE THEN RE-READ (T-91). This page is no longer the roster's
        // array, so nothing else would put the saved text back on screen until
        // an SSE frame arrived — and a save must not depend on the stream being
        // up. It used to adopt the write's echo; the role receipt keeps the
        // name and the size numbers and drops `definition_md`, so the re-read
        // is now the only thing that can supply the text.
        onSave={async (text) => {
          await rolesH.save(view.key, { definitionMd: text });
          // …and it is a SEPARATE promise. DocCard prints a rejection as 儲存失敗 and
          // reopens the editor, which is exactly wrong once the PATCH has returned.
          try {
            await roleDoc.refetch();
          } catch (e) {
            console.warn(
              "SettingsPage: role re-read after save failed (the definition was saved)",
              e
            );
          }
        }}
        // 重置 = "restore the FILE SEED" — only a seed role has one. A custom
        // role's doc IS its only truth (the server refuses its reset as not
        // applicable), so the affordance is omitted rather than left half-dead: on a
        // seed role it becomes the list's 預設內容 row, on a custom one there
        // is no such row at all.
        onReset={
          role?.isSeed
            ? async () => {
                await rolesH.reset(view.key);
                // The seed is back server-side; the re-read only fetches it for display.
                try {
                  await roleDoc.refetch();
                } catch (e) {
                  console.warn(
                    "SettingsPage: role re-read after reset failed (the role was reset)",
                    e
                  );
                }
              }
            : undefined
        }
        history={{
          kind: "role_definition",
          docKey: view.key,
          // This page carries TWO versioned documents (the definition and,
          // below it, the insight), so a list headed plain 「版本紀錄」 cannot
          // say which one it holds.
          title: t.settings.historyRoleDefTitle,
          // The definition text alone: the role's name is not versioned
          // (owner ruling 2026-07-31), so putting it on this side would make a
          // rename show up as a difference nothing can restore.
          currentContent: roleDoc.role
            ? { definition_md: roleDoc.role.definitionMd }
            : undefined,
          // Only a CUSTOM role has a delete affordance (seed roles are
          // server-refused), so only there is the scope note true.
          docDeletable: role ? !role.isSeed : false,
          onRestored: async () => {
            // A restore rewrites the LIVE document, so the page re-reads its
            // own doc; the roster follows for the size it shows.
            await roleDoc.refetch();
            await rolesH.refetch();
          },
        }}
        // Duty (the role_def card above) → Insight: the two blocks of the role
        // journal, in the order the owner ruled on 2026-08-03 — Insight is what
        // the role decided it believes, so it sits directly under the duty it
        // interprets.
        extra={<InsightCard roleKey={view.key} />}
      />
    );
  }

  // ── landing ──
  return (
    <div className="settings">
      <h1 className="settings__title">{t.settings.title}</h1>
      <SetEntryGroup label={t.settings.homeGroupContext}>
        <button
          type="button"
          className="set-entry"
          data-testid="settings-global-context-entry"
          onClick={() => setView({ kind: "globalContext" })}
        >
          <span className="set-entry__icon set-entry__icon--violet">
            <GlobeIcon size={18} />
          </span>
          <span className="set-entry__name">{t.settings.globalContext}</span>
          <ChevronRightIcon size={18} className="set-entry__chev" />
        </button>
        <button
          type="button"
          className="set-entry"
          data-testid="settings-mcp-context-entry"
          onClick={() => setView({ kind: "mcpContext" })}
        >
          <span className="set-entry__icon set-entry__icon--violet">
            <LinkIcon size={18} />
          </span>
          <span className="set-entry__name">{t.settings.mcpContext}</span>
          <ChevronRightIcon size={18} className="set-entry__chev" />
        </button>
        <button
          type="button"
          className="set-entry"
          onClick={() => setView({ kind: "roles" })}
        >
          <span className="set-entry__icon set-entry__icon--violet">
            <UsersIcon size={18} />
          </span>
          <span className="set-entry__name">{t.settings.roles}</span>
          <ChevronRightIcon size={18} className="set-entry__chev" />
        </button>
        <button
          type="button"
          className="set-entry"
          data-testid="settings-manuals-entry"
          onClick={() => setView({ kind: "manuals" })}
        >
          <span className="set-entry__icon set-entry__icon--blue">
            <FileTextIcon size={18} />
          </span>
          <span className="set-entry__name">{t.settings.manuals}</span>
          <ChevronRightIcon size={18} className="set-entry__chev" />
        </button>
      </SetEntryGroup>
      <SetEntryGroup label={t.settings.homeGroupSystem}>
        <button
          type="button"
          className="set-entry"
          onClick={() => setView({ kind: "software" })}
        >
          <span className="set-entry__icon set-entry__icon--neutral">
            <DownloadIcon size={18} />
          </span>
          <span className="set-entry__name">{t.settings.software}</span>
          <ChevronRightIcon size={18} className="set-entry__chev" />
        </button>
        <button
          type="button"
          className="set-entry"
          data-testid="settings-security-entry"
          onClick={() => setView({ kind: "security" })}
        >
          <span className="set-entry__icon set-entry__icon--neutral">
            <ShieldIcon size={18} />
          </span>
          <span className="set-entry__name">{t.settings.security}</span>
          <ChevronRightIcon size={18} className="set-entry__chev" />
        </button>
        <button
          type="button"
          className="set-entry"
          data-testid="settings-params-entry"
          onClick={() => setView({ kind: "params" })}
        >
          <span className="set-entry__icon set-entry__icon--blue">
            <GearIcon size={18} />
          </span>
          <span className="set-entry__name">{t.settings.params}</span>
          <ChevronRightIcon size={18} className="set-entry__chev" />
        </button>
        <button
          type="button"
          className="set-entry"
          data-testid="settings-advanced-entry"
          onClick={() => setView({ kind: "advanced" })}
        >
          <span className="set-entry__icon set-entry__icon--neutral">
            <GearIcon size={18} />
          </span>
          <span className="set-entry__name">{t.settings.advanced}</span>
          <ChevronRightIcon size={18} className="set-entry__chev" />
        </button>
      </SetEntryGroup>
      <SetEntryGroup label={t.aiTools.group}>
        <button
          type="button"
          className="set-entry"
          data-testid="settings-mcp-entry"
          onClick={() => setView({ kind: "mcp" })}
        >
          <span className="set-entry__icon set-entry__icon--blue">
            <LinkIcon size={18} />
          </span>
          <span className="set-entry__name">{t.aiTools.title}</span>
          <ChevronRightIcon size={18} className="set-entry__chev" />
        </button>
      </SetEntryGroup>
      <SetEntryGroup label={t.settings.homeGroupAppearance}>
        <button
          type="button"
          className="set-entry"
          data-testid="settings-theme-entry"
          onClick={() => setView({ kind: "theme" })}
        >
          <span className="set-entry__icon set-entry__icon--violet">
            <MoonIcon size={18} />
          </span>
          <span className="set-entry__name">{t.settings.themeManage}</span>
          <ChevronRightIcon size={18} className="set-entry__chev" />
        </button>
      </SetEntryGroup>
      <SetEntryGroup label={t.settings.homeGroupHelp}>
        <button
          type="button"
          className="set-entry"
          data-testid="settings-guide-entry"
          onClick={() => navigateHash({ page: "settings", settingsGuide: true })}
        >
          <span className="set-entry__icon set-entry__icon--neutral">
            <UnknownIcon size={18} />
          </span>
          <span className="set-entry__name">{t.guide.title}</span>
          <ChevronRightIcon size={18} className="set-entry__chev" />
        </button>
      </SetEntryGroup>
    </div>
  );
}

// ── 參數調整 ────────────────────────────────────────────────────────────────
/** The login-TTL choices — the server-side whitelist verbatim
 * (SettingsUpdateDTO: 12h / 24h / 7d / 30d). */
const TTL_CHOICES = [43200, 86400, 604800, 2592000] as const;
const WARDEN_CREDENTIAL_LIFETIME_SECS_PER_DAY = 86400;
const WARDEN_CREDENTIAL_LIFETIME_SECS_MIN = WARDEN_CREDENTIAL_LIFETIME_SECS_PER_DAY;
const WARDEN_CREDENTIAL_LIFETIME_SECS_MAX = 400 * WARDEN_CREDENTIAL_LIFETIME_SECS_PER_DAY;

/**
 * 參數調整 — the owner-tunable server knobs, shown as three pages: `general`
 * carries only the suggested replies and the due-soon lead (owner's ruling),
 * `security` the login lifetimes and the machine login lifetime, and
 * `advanced` every other knob. Durable
 * and live immediately (PATCH echoes the effective values back). The knobs are
 * NOT enumerated in this comment: the rows below are the list, and a prose copy
 * of it goes stale the first time one is added, silently (T-122 added two).
 * Honest states:
 * a REJECTED load renders the error line instead of a fabricated form, and an
 * out-of-range / rejected write snaps the field back to the last server-confirmed
 * value rather than leaving a lie on screen.
 */
/** ONE editable 建議回覆 list (T-122) — the 參數設定 face of
 * `suggested_replies.reply_card` / `suggested_replies.task_message` /
 * `suggested_replies.lore_message` / `suggested_replies.chat`.
 *
 * One of these is mounted per list, and they share nothing but the editor: the
 * owner ruled the boxes get separate settings, so each holds its own draft and
 * saves its own field. A save
 * sends ONE field, which is what keeps "edit one list" from rewriting another. */
function SuggestedRepliesRow({
  label,
  idPrefix,
  value,
  onCommit,
  onTouch,
}: {
  label: string;
  idPrefix: string;
  value: string[];
  /** Save this list wholesale. Called only when it differs from `value`. */
  onCommit: (next: string[]) => void;
  /** Clear the card's error banners as soon as the owner types. */
  onTouch: () => void;
}) {
  return (
    <div className="param-row param-row--stacked">
      <div className="param-row__body">
        <div className="param-row__name">
          {label}
        </div>
      </div>
      <SuggestedRepliesEditor
        label={label}
        idPrefix={idPrefix}
        value={value}
        onCommit={onCommit}
        onTouch={onTouch}
      />
    </div>
  );
}

function ServerParams({
  scope,
  settings,
  error,
  saveError,
  onSave,
  onClearSaveError,
  crumbs,
  children,
}: {
  scope: "general" | "advanced" | "security";
  settings: ServerSettingsView | null;
  error: boolean;
  saveError: boolean;
  onSave: (patch: ServerSettingsPatch) => Promise<void>;
  onClearSaveError: () => void;
  crumbs: Crumb[];
  children?: ReactNode;
}) {
  const { t } = useI18n();

  // The % field is a free-text draft until blur/Enter — committing on every
  // keystroke would PATCH the server mid-typing ("5" on the way to "50").
  const [handoverDraft, setHandoverDraft] = useState<string | null>(null);
  const [codexHandoverDraft, setCodexHandoverDraft] = useState<string | null>(null);
  const [noticeDraft, setNoticeDraft] = useState<string | null>(null);
  const [codexNoticeDraft, setCodexNoticeDraft] = useState<string | null>(null);
  const [monitoringRefreshDraft, setMonitoringRefreshDraft] = useState<string | null>(null);
  const [acceleratedGraceDraft, setAcceleratedGraceDraft] = useState<string | null>(null);
  const [reassignHandoverTimeoutDraft, setReassignHandoverTimeoutDraft] = useState<string | null>(null);
  const [runtimeLoginCheckDraft, setRuntimeLoginCheckDraft] = useState<string | null>(null);
  const [runtimeLoginRecheckDraft, setRuntimeLoginRecheckDraft] = useState<string | null>(null);
  const [diskUsageIntervalDraft, setDiskUsageIntervalDraft] = useState<string | null>(null);
  const [logKeepDaysDraft, setLogKeepDaysDraft] = useState<string | null>(null);
  // T-ae38, widened by T-30f1: five independent caps, so five independent
  // drafts. A shared draft would make typing in one field snap the others back.
  const [docCapDrafts, setDocCapDrafts] = useState<
    Partial<Record<DocCapField, string>>
  >({});
  const [chatBudgetDraft, setChatBudgetDraft] = useState<string | null>(null);
  const [stepNoteCapDraft, setStepNoteCapDraft] = useState<string | null>(null);
  const [dueSoonLeadDraft, setDueSoonLeadDraft] = useState<string | null>(null);
  const [dueSoonLeadUnitDraft, setDueSoonLeadUnitDraft] = useState<LeadUnit | null>(null);
  const [durationRangeError, setDurationRangeError] = useState<string | null>(null);
  const dueSoonLeadPairRef = useRef<HTMLDivElement>(null);
  // T-33: four independent 傳承 caps, so four independent drafts — a shared
  // draft would make typing in one field snap the other three back.
  const [loreCapDrafts, setLoreCapDrafts] = useState<
    Partial<Record<LoreCapField, string>>
  >({});
  const [backupRetainDraft, setBackupRetainDraft] = useState<string | null>(
    null
  );
  const [rangeError, setRangeError] = useState(false);

  const ttlLabel: Record<number, string> = {
    43200: t.settings.ttl12h,
    86400: t.settings.ttl24h,
    604800: t.settings.ttl7d,
    2592000: t.settings.ttl30d,
  };

  function commitHandover() {
    if (!settings) return;
    if (handoverDraft === null) return;
    const n = Number(handoverDraft);
    if (!Number.isInteger(n) || n < 40 || n > 90 || n <= settings.noticePct) {
      // Local guard mirrors the server's 422 range AND the pair order — snap
      // back, mark it.
      setRangeError(true);
      setHandoverDraft(null);
      return;
    }
    setHandoverDraft(null);
    if (n === settings.handoverPct) return;
    void onSave({ handoverPct: n });
  }

  // The two offboard points are a PAIR, so each local guard checks the ORDER as
  // well as the range — the server refuses a crossing pair with a 422, and
  // letting the input accept it here would show a saved value the server never
  // took. Checked against the OTHER field's live value, so either box can be
  // edited on its own.
  function commitNotice() {
    if (!settings || noticeDraft === null) return;
    const n = Number(noticeDraft);
    if (!Number.isInteger(n) || n < 1 || n > 89 || n >= settings.handoverPct) {
      setRangeError(true);
      setNoticeDraft(null);
      return;
    }
    setNoticeDraft(null);
    if (n !== settings.noticePct) void onSave({ noticePct: n });
  }

  function commitCodexNotice() {
    if (!settings || codexNoticeDraft === null) return;
    const n = Number(codexNoticeDraft);
    if (!Number.isInteger(n) || n < 1 || n > 10 || n >= settings.codexCompactionThreshold) {
      setRangeError(true);
      setCodexNoticeDraft(null);
      return;
    }
    setCodexNoticeDraft(null);
    if (n !== settings.codexNoticeRound) void onSave({ codexNoticeRound: n });
  }

  function commitCodexHandover() {
    if (!settings || codexHandoverDraft === null) return;
    const n = Number(codexHandoverDraft);
    if (!Number.isInteger(n) || n < 1 || n > 10 || n <= settings.codexNoticeRound) {
      setRangeError(true); setCodexHandoverDraft(null); return;
    }
    setCodexHandoverDraft(null);
    if (n !== settings.codexCompactionThreshold) void onSave({ codexCompactionThreshold: n });
  }

  // 加速停止 的秒數 (T-ed79). ONE key for both clocked causes — the second
  // context threshold and the owner's own press — so the countdown quoted to the
  // agent can never differ from the one the tick collects on. Range mirrors the
  // server's 422 exactly (settings.go: 10..3600).
  function commitAcceleratedGrace() {
    if (!settings || acceleratedGraceDraft === null) return;
    const n = Number(acceleratedGraceDraft);
    if (!Number.isInteger(n) || n < 10 || n > 3600) { setRangeError(true); setAcceleratedGraceDraft(null); return; }
    setAcceleratedGraceDraft(null);
    if (n !== settings.acceleratedGraceSecs) void onSave({ acceleratedGraceSecs: n });
  }

  // Range mirrors the server's 422 (settings.go: 60..86400).
  function commitReassignHandoverTimeout() {
    if (!settings || reassignHandoverTimeoutDraft === null) return;
    const n = Number(reassignHandoverTimeoutDraft);
    if (!Number.isInteger(n) || n < 60 || n > 86400) { setRangeError(true); setReassignHandoverTimeoutDraft(null); return; }
    setReassignHandoverTimeoutDraft(null);
    if (n !== settings.reassignHandoverTimeoutSecs) void onSave({ reassignHandoverTimeoutSecs: n });
  }

  // Range mirrors the server's 422 (settings.go: 30..3600).
  function commitRuntimeLoginCheck() {
    if (!settings || runtimeLoginCheckDraft === null) return;
    const n = Number(runtimeLoginCheckDraft);
    if (!Number.isInteger(n) || n < 30 || n > 3600) { setRangeError(true); setRuntimeLoginCheckDraft(null); return; }
    setRuntimeLoginCheckDraft(null);
    if (n !== settings.runtimeLoginCheckIntervalSecs) void onSave({ runtimeLoginCheckIntervalSecs: n });
  }

  function commitRuntimeLoginRecheck() {
    if (!settings || runtimeLoginRecheckDraft === null) return;
    const n = Number(runtimeLoginRecheckDraft);
    if (!Number.isInteger(n) || n < 30 || n > 3600) { setRangeError(true); setRuntimeLoginRecheckDraft(null); return; }
    setRuntimeLoginRecheckDraft(null);
    if (n !== settings.runtimeLoginRecheckIntervalSecs) void onSave({ runtimeLoginRecheckIntervalSecs: n });
  }

  function commitDiskUsageInterval() {
    if (!settings || diskUsageIntervalDraft === null) return;
    const n = Number(diskUsageIntervalDraft);
    if (!Number.isInteger(n) || n < 600 || n > 86400) { setRangeError(true); setDiskUsageIntervalDraft(null); return; }
    setDiskUsageIntervalDraft(null);
    if (n !== settings.diskUsageIntervalSecs) void onSave({ diskUsageIntervalSecs: n });
  }

  function commitLogKeepDays() {
    if (!settings || logKeepDaysDraft === null) return;
    const n = Number(logKeepDaysDraft);
    if (!Number.isInteger(n) || n < LOG_KEEP_DAYS_MIN || n > LOG_KEEP_DAYS_MAX) { setRangeError(true); setLogKeepDaysDraft(null); return; }
    setLogKeepDaysDraft(null);
    if (n !== settings.logKeepDays) void onSave({ logKeepDays: n });
  }

  function commitWardenCredLifetime(amount: string, unit: DurationUnit) {
    if (!settings) return;
    // The one-day floor leaves the final third of the lifetime for renewal retries.
    // Keep this range aligned with the server's 422 validation.
    const n = durationSecsFromDraft(amount, unit,
      WARDEN_CREDENTIAL_LIFETIME_SECS_MIN, WARDEN_CREDENTIAL_LIFETIME_SECS_MAX);
    if (n === null) { setRangeError(true); return; }
    if (n !== settings.wardenCredentialLifetimeSecs) void onSave({ wardenCredentialLifetimeSecs: n });
  }

  function commitMonitoringRefresh() {
    if (!settings || monitoringRefreshDraft === null) return;
    const n = Number(monitoringRefreshDraft);
    if (!Number.isInteger(n) || n < 1 || n > 60) { setRangeError(true); setMonitoringRefreshDraft(null); return; }
    setMonitoringRefreshDraft(null);
    if (n !== settings.monitoringRefreshSeconds) void onSave({ monitoringRefreshSeconds: n });
  }

  // One shared floor since owner 2026-09-07 (card rc-5b66ba099e28, option [1]),
  // so each of these knobs goes DOWN as well as up — the local guard mirrors the
  // server's 422 range exactly, which is now DOC_CAP_CHARS_MIN..MAX for all
  // of them. It was each segment's own shipped default until that ruling.
  // T-c9b4: the wake snapshot's chat budget. Deliberately its OWN row and its
  // own commit rather than a sixth entry in DOC_CAP_FIELDS — that table's range
  // is DOC_CAP_CHARS_MIN..MAX and neither bound is true here. Both tables now
  // go DOWN as well as up (owner 2026-09-07), but for different reasons: a doc
  // cap binds the next write against a STORED document, while this block is
  // repacked on every read, so a smaller budget just returns fewer messages. Its
  // ceiling is pinned to how many messages the server reads before packing.
  function commitChatBudget() {
    if (!settings || chatBudgetDraft === null) return;
    const n = Number(chatBudgetDraft);
    if (
      !Number.isInteger(n) ||
      n < CHAT_BUDGET_CHARS_MIN ||
      n > CHAT_BUDGET_CHARS_MAX
    ) {
      setRangeError(true);
      setChatBudgetDraft(null);
      return;
    }
    setChatBudgetDraft(null);
    if (n !== settings.chatBudgetChars) void onSave({ chatBudgetChars: n });
  }

  // T-119: the step-note cap. Its own row and its own commit for the same
  // reason as the chat budget — its range is its own (STEP_NOTE_CAP_CHARS_MIN..
  // MAX), not DOC_CAP_FIELDS' DOC_CAP_CHARS_MIN..MAX. Lowering it costs
  // nothing already stored: the cap is checked only on write.
  function commitStepNoteCap() {
    if (!settings || stepNoteCapDraft === null) return;
    const n = Number(stepNoteCapDraft);
    if (
      !Number.isInteger(n) ||
      n < STEP_NOTE_CAP_CHARS_MIN ||
      n > STEP_NOTE_CAP_CHARS_MAX
    ) {
      setRangeError(true);
      setStepNoteCapDraft(null);
      return;
    }
    setStepNoteCapDraft(null);
    if (n !== settings.stepNoteCapChars) void onSave({ stepNoteCapChars: n });
  }

  // The number and its unit are one value, so moving between the two is not
  // leaving the field: only focus leaving the pair (or Enter) commits it.
  function commitDueSoonLead(e?: FocusEvent<HTMLElement>) {
    if (e && dueSoonLeadPairRef.current?.contains(e.relatedTarget as Node)) return;
    if (!settings || (dueSoonLeadDraft === null && dueSoonLeadUnitDraft === null)) return;
    const shown = splitLeadMinutes(settings.taskDueSoonLeadMinutes);
    const n = leadMinutesFromDraft(
      (dueSoonLeadDraft ?? String(shown.amount)).trim(),
      dueSoonLeadUnitDraft ?? shown.unit
    );
    setDueSoonLeadDraft(null);
    setDueSoonLeadUnitDraft(null);
    if (n == null) { setRangeError(true); return; }
    if (n !== settings.taskDueSoonLeadMinutes) void onSave({ taskDueSoonLeadMinutes: n });
  }

  function commitSecretDuration(field: "ttl" | "retention", secs: number | null) {
    if (!settings) return;
    if (secs === null) {
      setDurationRangeError(
        field === "ttl"
          ? t.settings.secretCardUnretrievedTtlRange
          : t.settings.secretCardRetentionRange,
      );
      return;
    }
    setDurationRangeError(null);
    if (field === "ttl") {
      if (secs !== settings.secretCardUnretrievedTtlSecs) void onSave({ secretCardUnretrievedTtlSecs: secs });
    } else if (secs !== settings.secretCardRetrievedRetentionSecs) {
      void onSave({ secretCardRetrievedRetentionSecs: secs });
    }
  }

  // T-33: the four 傳承 caps. One commit for all four because the row that is
  // being committed carries its own range — unlike commitDocCap, whose ceiling
  // is DOC_CAP_CHARS_MAX, shared by every row it serves.
  function commitLoreCap(field: LoreCapField) {
    const draft = loreCapDrafts[field];
    if (!settings || draft === undefined) return;
    const n = Number(draft);
    const spec = LORE_CAP_FIELDS[field];
    const clear = () =>
      setLoreCapDrafts((d) => {
        const next = { ...d };
        delete next[field];
        return next;
      });
    if (!Number.isInteger(n) || n < spec.min || n > spec.max) {
      setRangeError(true);
      clear();
      return;
    }
    clear();
    if (n !== settings[field]) void onSave({ [field]: n });
  }

  // T-8: backup retention N. Its own row and its own commit for the same reason
  // as the chat budget — its unit is FILES, not characters, and its range is its
  // own — plus one this page has no other example of: LOWERING this number
  // DELETES files on the next backup. That is why the sub-label spells out what
  // N is and is not, rather than leaving the reader to infer a time depth or a
  // per-directory count from a bare integer.
  function commitBackupRetain() {
    if (!settings || backupRetainDraft === null) return;
    const n = Number(backupRetainDraft);
    if (
      !Number.isInteger(n) ||
      n < BACKUP_RETAIN_MIN ||
      n > BACKUP_RETAIN_MAX
    ) {
      setRangeError(true);
      setBackupRetainDraft(null);
      return;
    }
    setBackupRetainDraft(null);
    if (n !== settings.backupRetain) void onSave({ backupRetain: n });
  }

  function commitBackupInterval(amount: string, unit: DurationUnit) {
    if (!settings) return;
    const secs = durationSecsFromDraft(amount, unit, BACKUP_INTERVAL_SECS_MIN, BACKUP_INTERVAL_SECS_MAX);
    if (secs === null) { setDurationRangeError(t.settings.backupIntervalRange); return; }
    setDurationRangeError(null);
    if (secs !== settings.backupIntervalSecs) void onSave({ backupIntervalSecs: secs });
  }

  function commitDocCap(field: DocCapField) {
    const draft = docCapDrafts[field];
    if (!settings || draft === undefined) return;
    const n = Number(draft);
    const clear = () =>
      setDocCapDrafts((d) => {
        const next = { ...d };
        delete next[field];
        return next;
      });
    if (!Number.isInteger(n) || n < DOC_CAP_FIELDS[field].min || n > DOC_CAP_CHARS_MAX) {
      setRangeError(true);
      clear();
      return;
    }
    clear();
    if (n !== settings[field]) void onSave({ [field]: n });
  }

  const shownDueSoonLead = splitLeadMinutes(settings?.taskDueSoonLeadMinutes ?? 0);
  const dueLeadUnitText: Record<LeadUnit, string> = {
    day: t.tasks.dueLeadDayMany,
    hour: t.tasks.dueLeadHourMany,
    minute: t.tasks.dueLeadMinuteMany,
  };
  const durationUnitText: Record<DurationUnit, { one: string; many: string }> = {
    day: { one: t.tasks.dueLeadDayOne, many: t.tasks.dueLeadDayMany },
    hour: { one: t.tasks.dueLeadHourOne, many: t.tasks.dueLeadHourMany },
    minute: { one: t.tasks.dueLeadMinuteOne, many: t.tasks.dueLeadMinuteMany },
    second: { one: t.settings.secondOne, many: t.settings.seconds },
  };

  return (
    <div className="settings">
      <Breadcrumbs items={crumbs} />
      <h1 className="settings__title settings__title--doc">
        {{ general: t.settings.params, advanced: t.settings.advanced, security: t.settings.security }[scope]}
      </h1>

      {/* Honest load-failure notice — never a fabricated form over a dead fetch. */}
      {error && <div className="set-error">{t.settings.paramsLoadError}</div>}

      {settings && (
        <div className="param-card param-card--knobs" data-testid="param-card-knobs">
          {scope === "general" && (
            <>
            {/* T-122: ONE list, ONE row, per message box. The owner ruled 「任務跟
                請示卡要是不同的參數設定」 (c-85c28e708b81), and T-33 added the 傳承
                box on the same ruling, so each row saves its OWN field and a save
                never carries another one. */}
            <SuggestedRepliesRow
              label={t.settings.suggestedRepliesReplyCard}
              idPrefix="param-suggested-reply-card"
              value={settings.suggestedRepliesReplyCard}
              onTouch={() => { setRangeError(false); onClearSaveError(); }}
              onCommit={(next) => { void onSave({ suggestedRepliesReplyCard: next }); }}
            />

            <SuggestedRepliesRow
              label={t.settings.suggestedRepliesTaskMessage}
              idPrefix="param-suggested-task-message"
              value={settings.suggestedRepliesTaskMessage}
              onTouch={() => { setRangeError(false); onClearSaveError(); }}
              onCommit={(next) => { void onSave({ suggestedRepliesTaskMessage: next }); }}
            />

            <SuggestedRepliesRow
              label={t.settings.suggestedRepliesLoreMessage}
              idPrefix="param-suggested-lore-message"
              value={settings.suggestedRepliesLoreMessage}
              onTouch={() => { setRangeError(false); onClearSaveError(); }}
              onCommit={(next) => { void onSave({ suggestedRepliesLoreMessage: next }); }}
            />
            <SuggestedRepliesRow
              label={t.settings.suggestedRepliesChat}
              idPrefix="param-suggested-chat"
              value={settings.suggestedRepliesChat}
              onTouch={() => { setRangeError(false); onClearSaveError(); }}
              onCommit={(next) => { void onSave({ suggestedRepliesChat: next }); }}
            />

            <div className="param-row">
              <div className="param-row__body">
                <div className="param-row__name">
                  <TitleWithInfo title={t.settings.dueSoonLead} hint={t.settings.dueSoonLeadSub} />
                </div>
              </div>
              <div className="param-pct" ref={dueSoonLeadPairRef}>
                <input id="param-due-soon-lead" className="param-input" type="number"
                  min={DUE_SOON_LEAD_MINUTES_MIN}
                  max={DUE_SOON_LEAD_MINUTES_MAX / LEAD_UNIT_MINUTES[dueSoonLeadUnitDraft ?? shownDueSoonLead.unit]}
                  aria-label={t.settings.dueSoonLead}
                  value={dueSoonLeadDraft ?? String(shownDueSoonLead.amount)}
                  onChange={(e) => { setRangeError(false); onClearSaveError(); setDueSoonLeadDraft(e.target.value); }}
                  onBlur={commitDueSoonLead} onKeyDown={(e) => { if (e.key === "Enter") commitDueSoonLead(); }} />
                <select id="param-due-soon-lead-unit" className="param-select param-select--unit"
                  aria-label={t.tasks.dueLeadUnitLabel}
                  value={dueSoonLeadUnitDraft ?? shownDueSoonLead.unit}
                  onChange={(e) => { setRangeError(false); onClearSaveError(); setDueSoonLeadUnitDraft(e.target.value as LeadUnit); }}
                  onBlur={commitDueSoonLead} onKeyDown={(e) => { if (e.key === "Enter") commitDueSoonLead(); }}>
                  {LEAD_UNITS.map((unit) => (
                    <option key={unit} value={unit}>{dueLeadUnitText[unit]}</option>
                  ))}
                </select>
                <span className="param-pct__sign">{t.tasks.dueLeadBefore}</span>
              </div>
            </div>
            </>
          )}

          {scope === "advanced" && (
            <>
            <div className="param-row">
              <div className="param-row__body">
                <label className="param-row__name" htmlFor="param-notice">
                  <TitleWithInfo title={t.settings.notice} hint={t.settings.noticeSub} />
                </label>
              </div>
              <div className="param-pct">
                <input
                  id="param-notice"
                  className="param-input"
                  type="number"
                  min={1}
                  max={89}
                  aria-label={t.settings.notice}
                  value={noticeDraft ?? String(settings.noticePct)}
                  onChange={(e) => {
                    setRangeError(false);
                    onClearSaveError();
                    setNoticeDraft(e.target.value);
                  }}
                  onBlur={commitNotice}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitNotice();
                  }}
                />
                <span className="param-pct__sign">%</span>
              </div>
            </div>

            <div className="param-row">
              <div className="param-row__body">
                <label className="param-row__name" htmlFor="param-handover">
                  <TitleWithInfo title={t.settings.handover} hint={t.settings.handoverSub} />
                </label>
              </div>
              <div className="param-pct">
                <input
                  id="param-handover"
                  className="param-input"
                  type="number"
                  min={40}
                  max={90}
                  aria-label={t.settings.handover}
                  value={handoverDraft ?? String(settings.handoverPct)}
                  onChange={(e) => {
                    setRangeError(false);
                    onClearSaveError();
                    setHandoverDraft(e.target.value);
                  }}
                  onBlur={commitHandover}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitHandover();
                  }}
                />
                <span className="param-pct__sign">%</span>
              </div>
            </div>

            <div className="param-row">
              <div className="param-row__body">
                <label className="param-row__name" htmlFor="param-codex-notice">
                  <TitleWithInfo title={t.settings.codexNotice} hint={t.settings.codexNoticeSub} />
                </label>
              </div>
              <div className="param-pct">
                <input
                  id="param-codex-notice"
                  className="param-input"
                  type="number"
                  min={1}
                  max={10}
                  aria-label={t.settings.codexNotice}
                  value={codexNoticeDraft ?? String(settings.codexNoticeRound)}
                  onChange={(e) => { setRangeError(false); onClearSaveError(); setCodexNoticeDraft(e.target.value); }}
                  onBlur={commitCodexNotice}
                  onKeyDown={(e) => { if (e.key === "Enter") commitCodexNotice(); }}
                />
                <span className="param-pct__sign">{t.settings.rounds}</span>
              </div>
            </div>

            <div className="param-row">
              <div className="param-row__body">
                <div className="param-row__name">
                  <TitleWithInfo title={t.settings.codexHandover} hint={t.settings.codexHandoverSub} />
                </div>
              </div>
              <div className="param-pct">
                <input
                  id="param-codex-handover"
                  className="param-input"
                  type="number"
                  min={1}
                  max={10}
                  aria-label={t.settings.codexHandover}
                  value={codexHandoverDraft ?? String(settings.codexCompactionThreshold)}
                  onChange={(e) => { setRangeError(false); onClearSaveError(); setCodexHandoverDraft(e.target.value); }}
                  onBlur={commitCodexHandover}
                  onKeyDown={(e) => { if (e.key === "Enter") commitCodexHandover(); }}
                />
                <span className="param-pct__sign">{t.settings.rounds}</span>
              </div>
            </div>

            <div className="param-row">
              <div className="param-row__body">
                <div className="param-row__name">
                  <TitleWithInfo title={t.settings.acceleratedGrace} hint={t.settings.acceleratedGraceSub} />
                </div>
              </div>
              <div className="param-pct">
                <input id="param-accelerated-grace" className="param-input" type="number" min={10} max={3600}
                  aria-label={t.settings.acceleratedGrace}
                  value={acceleratedGraceDraft ?? String(settings.acceleratedGraceSecs)}
                  onChange={(e) => { setRangeError(false); onClearSaveError(); setAcceleratedGraceDraft(e.target.value); }}
                  onBlur={commitAcceleratedGrace} onKeyDown={(e) => { if (e.key === "Enter") commitAcceleratedGrace(); }} />
                <span className="param-pct__sign">{t.settings.seconds}</span>
              </div>
            </div>

            <div className="param-row">
              <div className="param-row__body">
                <div className="param-row__name">
                  <TitleWithInfo title={t.settings.reassignHandoverTimeout} hint={t.settings.reassignHandoverTimeoutSub} />
                </div>
              </div>
              <div className="param-pct">
                <input id="param-reassign-handover-timeout" className="param-input" type="number" min={60} max={86400}
                  aria-label={t.settings.reassignHandoverTimeout}
                  value={reassignHandoverTimeoutDraft ?? String(settings.reassignHandoverTimeoutSecs)}
                  onChange={(e) => { setRangeError(false); onClearSaveError(); setReassignHandoverTimeoutDraft(e.target.value); }}
                  onBlur={commitReassignHandoverTimeout} onKeyDown={(e) => { if (e.key === "Enter") commitReassignHandoverTimeout(); }} />
                <span className="param-pct__sign">{t.settings.seconds}</span>
              </div>
            </div>

            <div className="param-row">
              <div className="param-row__body">
                <div className="param-row__name">
                  <TitleWithInfo title={t.settings.runtimeLoginCheckInterval} hint={t.settings.runtimeLoginCheckIntervalSub} />
                </div>
              </div>
              <div className="param-pct">
                <input id="param-runtime-login-check-interval" className="param-input" type="number" min={30} max={3600}
                  aria-label={t.settings.runtimeLoginCheckInterval}
                  value={runtimeLoginCheckDraft ?? String(settings.runtimeLoginCheckIntervalSecs)}
                  onChange={(e) => { setRangeError(false); onClearSaveError(); setRuntimeLoginCheckDraft(e.target.value); }}
                  onBlur={commitRuntimeLoginCheck} onKeyDown={(e) => { if (e.key === "Enter") commitRuntimeLoginCheck(); }} />
                <span className="param-pct__sign">{t.settings.seconds}</span>
              </div>
            </div>

            <div className="param-row">
              <div className="param-row__body">
                <div className="param-row__name">
                  <TitleWithInfo title={t.settings.runtimeLoginRecheckInterval} hint={t.settings.runtimeLoginRecheckIntervalSub} />
                </div>
              </div>
              <div className="param-pct">
                <input id="param-runtime-login-recheck-interval" className="param-input" type="number" min={30} max={3600}
                  aria-label={t.settings.runtimeLoginRecheckInterval}
                  value={runtimeLoginRecheckDraft ?? String(settings.runtimeLoginRecheckIntervalSecs)}
                  onChange={(e) => { setRangeError(false); onClearSaveError(); setRuntimeLoginRecheckDraft(e.target.value); }}
                  onBlur={commitRuntimeLoginRecheck} onKeyDown={(e) => { if (e.key === "Enter") commitRuntimeLoginRecheck(); }} />
                <span className="param-pct__sign">{t.settings.seconds}</span>
              </div>
            </div>

            <div className="param-row">
              <div className="param-row__body">
                <div className="param-row__name">
                  <TitleWithInfo title={t.settings.diskUsageInterval} hint={t.settings.diskUsageIntervalSub} />
                </div>
              </div>
              <div className="param-pct">
                <input id="param-disk-usage-interval" className="param-input" type="number" min={600} max={86400}
                  aria-label={t.settings.diskUsageInterval}
                  value={diskUsageIntervalDraft ?? String(settings.diskUsageIntervalSecs)}
                  onChange={(e) => { setRangeError(false); onClearSaveError(); setDiskUsageIntervalDraft(e.target.value); }}
                  onBlur={commitDiskUsageInterval} onKeyDown={(e) => { if (e.key === "Enter") commitDiskUsageInterval(); }} />
                <span className="param-pct__sign">{t.settings.seconds}</span>
              </div>
            </div>

            <div className="param-row">
              <div className="param-row__body">
                <div className="param-row__name">
                  <TitleWithInfo title={t.settings.logKeepDays} hint={t.settings.logKeepDaysSub} />
                </div>
              </div>
              <div className="param-pct">
                <input id="param-log-keep-days" className="param-input" type="number" min={LOG_KEEP_DAYS_MIN} max={LOG_KEEP_DAYS_MAX}
                  aria-label={t.settings.logKeepDays}
                  value={logKeepDaysDraft ?? String(settings.logKeepDays)}
                  onChange={(e) => { setRangeError(false); onClearSaveError(); setLogKeepDaysDraft(e.target.value); }}
                  onBlur={commitLogKeepDays} onKeyDown={(e) => { if (e.key === "Enter") commitLogKeepDays(); }} />
                <span className="param-pct__sign">{t.settings.logKeepDaysUnit}</span>
              </div>
            </div>

            <div className="param-row">
              <div className="param-row__body">
                <div className="param-row__name">
                  <TitleWithInfo title={t.settings.monitoringRefresh} hint={t.settings.monitoringRefreshSub} />
                </div>
              </div>
              <div className="param-pct">
                <input id="param-monitoring-refresh" className="param-input" type="number" min={1} max={60}
                  aria-label={t.settings.monitoringRefresh}
                  value={monitoringRefreshDraft ?? String(settings.monitoringRefreshSeconds)}
                  onChange={(e) => { setRangeError(false); onClearSaveError(); setMonitoringRefreshDraft(e.target.value); }}
                  onBlur={commitMonitoringRefresh} onKeyDown={(e) => { if (e.key === "Enter") commitMonitoringRefresh(); }} />
                <span className="param-pct__sign">{t.settings.seconds}</span>
              </div>
            </div>

            {DOC_CAP_ORDER.map((field) => {
              const spec = DOC_CAP_FIELDS[field];
              const label = t.settings[spec.labelKey];
              return (
                <div className="param-row" key={field}>
                  <div className="param-row__body">
                    <div className="param-row__name">
                      <TitleWithInfo title={label} hint={t.settings[spec.subKey]} />
                    </div>
                  </div>
                  <div className="param-pct">
                    <input id={spec.inputId} className="param-input" type="number" min={spec.min} max={DOC_CAP_CHARS_MAX}
                      aria-label={label}
                      value={docCapDrafts[field] ?? String(settings[field])}
                      onChange={(e) => { setRangeError(false); onClearSaveError(); setDocCapDrafts((d) => ({ ...d, [field]: e.target.value })); }}
                      onBlur={() => commitDocCap(field)} onKeyDown={(e) => { if (e.key === "Enter") commitDocCap(field); }} />
                    <span className="param-pct__sign">{t.settings.chars}</span>
                  </div>
                </div>
              );
            })}

            <div className="param-row">
              <div className="param-row__body">
                <div className="param-row__name">
                  <TitleWithInfo title={t.settings.stepNoteCap} hint={t.settings.stepNoteCapSub} />
                </div>
              </div>
              <div className="param-pct">
                <input id="param-step-note-cap" className="param-input" type="number"
                  min={STEP_NOTE_CAP_CHARS_MIN} max={STEP_NOTE_CAP_CHARS_MAX}
                  aria-label={t.settings.stepNoteCap}
                  value={stepNoteCapDraft ?? String(settings.stepNoteCapChars)}
                  onChange={(e) => { setRangeError(false); onClearSaveError(); setStepNoteCapDraft(e.target.value); }}
                  onBlur={commitStepNoteCap} onKeyDown={(e) => { if (e.key === "Enter") commitStepNoteCap(); }} />
                <span className="param-pct__sign">{t.settings.chars}</span>
              </div>
            </div>

            {settings && (
              <>
                <DurationRow
                  id="param-secret-card-ttl"
                  label={t.settings.secretCardUnretrievedTtl}
                  sub={t.settings.secretCardUnretrievedTtlSub}
                  unitLabel={t.settings.durationUnit}
                  unitText={durationUnitText}
                  secs={settings.secretCardUnretrievedTtlSecs}
                  onTouch={() => { setDurationRangeError(null); setRangeError(false); onClearSaveError(); }}
                  onCommit={(amount, unit) =>
                    commitSecretDuration("ttl", durationSecsFromDraft(amount, unit,
                      SECRET_CARD_UNRETRIEVED_TTL_SECS_MIN, SECRET_CARD_UNRETRIEVED_TTL_SECS_MAX))}
                />
                <DurationRow
                  id="param-secret-card-retention"
                  label={t.settings.secretCardRetention}
                  sub={t.settings.secretCardRetentionSub}
                  unitLabel={t.settings.durationUnit}
                  unitText={durationUnitText}
                  secs={settings.secretCardRetrievedRetentionSecs}
                  onTouch={() => { setDurationRangeError(null); setRangeError(false); onClearSaveError(); }}
                  onCommit={(amount, unit) =>
                    commitSecretDuration("retention", durationSecsFromDraft(amount, unit,
                      SECRET_CARD_RETRIEVED_RETENTION_SECS_MIN, SECRET_CARD_RETRIEVED_RETENTION_SECS_MAX))}
                />
              </>
            )}

            <div className="param-row">
              <div className="param-row__body">
                <div className="param-row__name">
                  <TitleWithInfo title={t.settings.chatBudget} hint={t.settings.chatBudgetSub} />
                </div>
              </div>
              <div className="param-pct">
                <input id="param-chat-budget" className="param-input" type="number"
                  min={CHAT_BUDGET_CHARS_MIN} max={CHAT_BUDGET_CHARS_MAX}
                  aria-label={t.settings.chatBudget}
                  value={chatBudgetDraft ?? String(settings.chatBudgetChars)}
                  onChange={(e) => { setRangeError(false); onClearSaveError(); setChatBudgetDraft(e.target.value); }}
                  onBlur={commitChatBudget} onKeyDown={(e) => { if (e.key === "Enter") commitChatBudget(); }} />
                <span className="param-pct__sign">{t.settings.chars}</span>
              </div>
            </div>

            {/* T-33 傳承 caps — LAST of the character caps, immediately before the
                backup row, and NOT up with the doc caps where they started.
                🔴 SettingsPage.step-note-cap-t119.test.tsx asserts that the
                step-note row is the IMMEDIATE next sibling of the last document
                cap row, and its comment records why: the owner reviewed the
                shipped page and asked for that position by name, so it is an
                acceptance condition rather than styling. Four rows inserted above
                it broke that adjacency, and the cheap fix — editing the assertion
                — would have quietly spent a decision the owner had already made.
                Sitting here, these four keep every character cap contiguous and
                leave 備份保留份數 (whose unit is FILES, not characters) last. */}
            {LORE_CAP_ORDER.map((field) => {
              const spec = LORE_CAP_FIELDS[field];
              const label = t.settings[spec.labelKey];
              return (
                <div className="param-row" key={field}>
                  <div className="param-row__body">
                    <div className="param-row__name">
                      <TitleWithInfo title={label} hint={t.settings[spec.subKey]} />
                    </div>
                  </div>
                  <div className="param-pct">
                    <input id={spec.inputId} className="param-input" type="number"
                      min={spec.min} max={spec.max}
                      aria-label={label}
                      value={loreCapDrafts[field] ?? String(settings[field])}
                      onChange={(e) => { setRangeError(false); onClearSaveError(); setLoreCapDrafts((d) => ({ ...d, [field]: e.target.value })); }}
                      onBlur={() => commitLoreCap(field)} onKeyDown={(e) => { if (e.key === "Enter") commitLoreCap(field); }} />
                    <span className="param-pct__sign">{t.settings.chars}</span>
                  </div>
                </div>
              );
            })}

            <div className="param-row">
              <div className="param-row__body">
                <div className="param-row__name">
                  <TitleWithInfo title={t.settings.backupRetain} hint={t.settings.backupRetainSub} />
                </div>
              </div>
              <div className="param-pct">
                <input id="param-backup-retain" className="param-input" type="number"
                  min={BACKUP_RETAIN_MIN} max={BACKUP_RETAIN_MAX}
                  aria-label={t.settings.backupRetain}
                  value={backupRetainDraft ?? String(settings.backupRetain)}
                  onChange={(e) => { setRangeError(false); onClearSaveError(); setBackupRetainDraft(e.target.value); }}
                  onBlur={commitBackupRetain} onKeyDown={(e) => { if (e.key === "Enter") commitBackupRetain(); }} />
                <span className="param-pct__sign">{t.settings.backupRetainUnit}</span>
              </div>
            </div>

            <DurationRow
              id="param-backup-interval"
              label={t.settings.backupInterval}
              sub={t.settings.backupIntervalSub}
              unitLabel={t.settings.durationUnit}
              unitText={durationUnitText}
              secs={settings.backupIntervalSecs}
              onTouch={() => { setDurationRangeError(null); setRangeError(false); onClearSaveError(); }}
              onCommit={commitBackupInterval}
            />

            <div className="param-row">
              <div className="param-row__body">
                <span className="param-row__name">
                  <TitleWithInfo title={t.settings.developerMode} hint={t.settings.developerModeSub} />
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.developerMode}
                aria-label={t.settings.developerMode}
                className={`set-toggle${settings.developerMode ? " set-toggle--on" : ""}`}
                onClick={() => {
                  setRangeError(false);
                  onClearSaveError();
                  void onSave({ developerMode: !settings.developerMode });
                }}
                data-testid="settings-developer-mode"
              >
                <span className="set-toggle__knob" />
              </button>
            </div>
            </>
          )}

          {scope === "security" && (
            <>
            <div className="param-row">
              <div className="param-row__body">
                <div className="param-row__name">
                  <TitleWithInfo title={t.settings.sessionTtl} hint={t.settings.sessionTtlSub} />
                </div>
              </div>
              <select
                id="param-ttl"
                className="param-select"
                aria-label={t.settings.sessionTtl}
                value={settings.ownerTokenTtl}
                onChange={(e) => {
                  setRangeError(false);
                  void onSave({ ownerTokenTtl: Number(e.target.value) });
                }}
              >
                {TTL_CHOICES.map((secs) => (
                  <option key={secs} value={secs}>
                    {ttlLabel[secs]}
                  </option>
                ))}
              </select>
            </div>

            <div className="param-row">
              <div className="param-row__body">
                <label className="param-row__name" htmlFor="param-agent-ttl">
                  <TitleWithInfo title={t.settings.agentTokenTtl} hint={t.settings.agentTokenTtlSub} />
                </label>
              </div>
              <select id="param-agent-ttl" className="param-select" aria-label={t.settings.agentTokenTtl}
                value={settings.agentTokenTtl}
                onChange={(e) => { setRangeError(false); void onSave({ agentTokenTtl: Number(e.target.value) }); }}>
                {TTL_CHOICES.map((secs) => <option key={secs} value={secs}>{ttlLabel[secs]}</option>)}
              </select>
            </div>

            <DurationRow
              id="param-warden-cred-lifetime"
              label={t.settings.wardenCredentialLifetime}
              sub={t.settings.wardenCredentialLifetimeSub}
              unitLabel={t.settings.durationUnit}
              unitText={durationUnitText}
              secs={settings.wardenCredentialLifetimeSecs}
              onTouch={() => { setRangeError(false); onClearSaveError(); }}
              onCommit={commitWardenCredLifetime}
            />
            </>
          )}

          {durationRangeError && (
            <div className="set-error param-error" data-testid="duration-range-error">
              {durationRangeError}
            </div>
          )}
          {(saveError || rangeError) && (
            <div className="set-error param-error">
              {t.settings.paramsSaveError}
            </div>
          )}
        </div>
      )}
      {children}
    </div>
  );
}

/** A duration knob: the number and its unit are one value, so moving between the
 * two is not leaving the field. */
function DurationRow({
  id,
  label,
  sub,
  unitLabel,
  unitText,
  secs,
  onTouch,
  onCommit,
}: {
  id: string;
  label: string;
  sub: string;
  unitLabel: string;
  unitText: Record<DurationUnit, { one: string; many: string }>;
  secs: number;
  onTouch: () => void;
  onCommit: (amount: string, unit: DurationUnit) => void;
}) {
  const shown = splitDurationSecs(secs);
  const [amountDraft, setAmountDraft] = useState<string | null>(null);
  const [unitDraft, setUnitDraft] = useState<DurationUnit | null>(null);
  const pairRef = useRef<HTMLDivElement>(null);
  const amount = amountDraft ?? String(shown.amount);
  function commit(e?: FocusEvent<HTMLElement>) {
    if (e && pairRef.current?.contains(e.relatedTarget as Node)) return;
    if (amountDraft === null && unitDraft === null) return;
    const unit = unitDraft ?? shown.unit;
    setAmountDraft(null);
    setUnitDraft(null);
    onCommit(amount, unit);
  }
  return (
    <div className="param-row">
      <div className="param-row__body">
        <div className="param-row__name">
          <TitleWithInfo title={label} hint={sub} />
        </div>
      </div>
      <div className="param-pct" ref={pairRef}>
        <input id={id} className="param-input" type="number" min={0}
          aria-label={label}
          value={amount}
          onChange={(e) => { onTouch(); setAmountDraft(e.target.value); }}
          onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />
        <select id={`${id}-unit`} className="param-select param-select--unit"
          aria-label={`${label} · ${unitLabel}`}
          value={unitDraft ?? shown.unit}
          onChange={(e) => { onTouch(); setUnitDraft(e.target.value as DurationUnit); }}
          onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }}>
          {DURATION_UNITS.map((unit) => (
            <option key={unit} value={unit}>{unitText[unit][Number(amount) === 1 ? "one" : "many"]}</option>
          ))}
        </select>
      </div>
    </div>
  );
}

// ── 系統更新與備份 ────────────────────────────────────────────────────────────────

/**
 * HONEST software-update card (GitHub Releases, t-dc68). The version headline
 * is the single human-facing identity: an OFFICIAL package carries its GitHub
 * Release tag in `version`; a self-build keeps the honest "0.0.0" and only
 * then does the composed build label v<yymmdd>-<hhmm>-<shortsha> (git sha +
 * commit time) stand in. `update_available` / `latest_version` mirror the
 * server's cached GitHub Releases check; the 升級 button renders ONLY when a
 * real newer release exists. 檢查更新 is the owner's explicit fresh check
 * (GET /api/release/check): up_to_date / update_available (tag + release
 * link) / unknown (GitHub unreachable — the honest degraded verdict).
 * Clicking 升級 is the owner's EXPLICIT trigger (POST /api/update/upgrade);
 * a rejection surfaces the server's own message (409 preconditions / 502
 * download-verify-swap failures — the old build keeps serving). A 200 means
 * the verified swap already landed and the server is re-exec'ing: the card
 * shows the restart notice and polls /api/version until git_sha advances,
 * then reloads the page.
 *
 * Below the card sit the update settings (/api/settings knobs):
 * 接收 Beta (follow GitHub prereleases too), 自動更新
 * (unattended background self-upgrade running the same verified body), the
 * check interval, and the assistant's new-release announcements.
 */
function SoftwareUpdate({
  version,
  onRefreshVersion,
  settings,
  settingsError,
  saveError,
  onSave,
  onClearSaveError,
  onOpenRetentionSettings,
  crumbs,
}: {
  version: VersionView | null;
  onRefreshVersion: () => void;
  settings: ServerSettingsView | null;
  settingsError: boolean;
  saveError: boolean;
  onSave: (patch: ServerSettingsPatch) => Promise<void>;
  onClearSaveError: () => void;
  onOpenRetentionSettings: () => void;
  crumbs: Crumb[];
}) {
  const { t } = useI18n();

  // Explicit 檢查更新: idle → checking → the server's fresh verdict (kept
  // until the next click) / "failed" (transport/gate error — NOT the server's
  // honest "unknown", which arrives as a verdict).
  const [checkState, setCheckState] = useState<
    { kind: "idle" } | { kind: "checking" } | { kind: "failed" } | { kind: "done"; verdict: ReleaseCheckView }
  >({ kind: "idle" });
  // Read-back verdict for the verified auto_update commit (存檔測連通,
  // T-1c2e): idle → saving → ok/fail — "ok" means the write was read BACK and
  // matched, never a local echo.
  const [verifyStatus, setVerifyStatus] = useState<
    "idle" | "saving" | "ok" | "fail"
  >("idle");
  const [upgradeBusy, setUpgradeBusy] = useState(false);
  const [checkIntervalDraft, setCheckIntervalDraft] = useState<string | null>(null);
  const [checkIntervalRangeError, setCheckIntervalRangeError] = useState(false);
  // The server's own message from a rejected upgrade (409 preconditions /
  // 502 download-or-verify failures) — honest, verbatim; "" = no error.
  const [upgradeError, setUpgradeError] = useState("");
  // True between a 200 {status:"restarting"} and the new build answering:
  // the swap already LANDED server-side and the process is re-exec'ing —
  // poll /api/version until git_sha moves, then reload the page (the SPA
  // ships inside the binary, so only a reload shows the new frontend).
  const [upgradeRestarting, setUpgradeRestarting] = useState(false);
  const preUpgradeSha = useRef<string | null>(null);
  const restartPoll = useRef<number | null>(null);
  const restartDeadline = useRef<number | null>(null);
  const refreshTimer = useRef<number | null>(null);

  // After an updater-settings save the server kicks its update check in the
  // background — re-read /api/version shortly after so the badge reflects the
  // new updater without a reload (best-effort; the TTL cadence self-heals).
  function scheduleVersionRefresh() {
    if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(onRefreshVersion, 1500);
  }
  useEffect(
    () => () => {
      if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current);
      stopRestartWatch();
    },
    []
  );

  function stopRestartWatch() {
    if (restartPoll.current !== null) window.clearInterval(restartPoll.current);
    if (restartDeadline.current !== null) window.clearTimeout(restartDeadline.current);
    restartPoll.current = null;
    restartDeadline.current = null;
  }

  // The restart watch's exit: the polled /api/version answers with a NEW
  // git_sha → the upgraded build is serving; reload to load its SPA.
  useEffect(() => {
    if (!upgradeRestarting || !version) return;
    if (preUpgradeSha.current !== null && version.gitSha !== preUpgradeSha.current) {
      window.location.reload();
    }
  }, [upgradeRestarting, version]);

  function runCheck() {
    setCheckState({ kind: "checking" });
    api
      .checkRelease()
      .then((verdict) => {
        setCheckState({ kind: "done", verdict });
        // The synchronous check also refreshed the server-side cache — re-read
        // /api/version so the badge follows without waiting out the TTL.
        scheduleVersionRefresh();
      })
      .catch(() => setCheckState({ kind: "failed" }));
  }

  /** The card's ONE status line. A live explicit check (checking / failed /
   * done) wins over the cached /api/version verdict; once it settles it just
   * REPLACES the badge's content. All three post-click states — 檢查中 /
   * 有新版 / 錯誤 — resolve here, so none of them can spawn a second line.
   * Only ever called with `version` non-null (the caller's guard). */
  function renderStatus(): ReactNode {
    if (checkState.kind === "checking")
      return (
        <span className="sw-badge sw-badge--busy">
          {t.settings.checkingUpdate}
        </span>
      );
    if (checkState.kind === "failed")
      return (
        <span className="sw-badge sw-badge--bad">{t.settings.checkFailed}</span>
      );
    if (checkState.kind === "done") {
      const v = checkState.verdict;
      // GitHub unreachable — the server's HONEST degraded verdict, not a
      // fabricated "up to date".
      if (v.status === "unknown")
        return (
          <span className="sw-badge sw-badge--bad">
            {t.settings.checkUnknown}
          </span>
        );
      if (v.status === "update_available")
        return (
          <span className="sw-badge sw-badge--new">
            {t.settings.updateAvailable}
            {v.latestTag ? ` ${v.latestTag}` : ""}
            {v.releaseUrl && (
              <>
                {" · "}
                <a href={v.releaseUrl} target="_blank" rel="noreferrer">
                  {t.settings.viewRelease}
                </a>
              </>
            )}
          </span>
        );
      return (
        <span className="sw-badge sw-badge--ok">{t.settings.upToDate}</span>
      );
    }
    // idle: the cached verdict that came with /api/version. A false flag from
    // a check that never succeeded is no evidence of being up to date.
    if (version?.updateAvailable)
      return (
        <span className="sw-badge sw-badge--new">
          {t.settings.updateAvailable}
          {version.latestVersion ? ` ${version.latestVersion}` : ""}
        </span>
      );
    if (!version?.updateCheckedOkAt)
      return (
        <span className="sw-badge sw-badge--muted">
          {t.settings.updateNotConfirmed}
        </span>
      );
    return (
      <span className="sw-badge sw-badge--ok">{t.settings.upToDate}</span>
    );
  }

  /** Does a REAL newer release exist right now? The single source both the
   * status badge and the 升級 button answer to. Precedence mirrors
   * renderStatus() exactly: a settled explicit check is FRESHER than the
   * cached /api/version flag, so it wins outright — including when it says
   * "no" (a stale-positive cache must not offer an upgrade the server would
   * reject with 409). While a check is in flight, or when it failed / came
   * back `unknown`, there is no fresh answer to trust, so the cached flag
   * stands: an unreachable GitHub must not retract a known-good offer. */
  const upgradeOffered =
    checkState.kind === "done" && checkState.verdict.status !== "unknown"
      ? checkState.verdict.status === "update_available"
      : !!version?.updateAvailable;

  // Toggle writes go straight through (no draft: a switch IS its commit);
  // flipping the channel re-kicks the server-side check, so re-read the
  // version shortly after — same best-effort refresh as the URL/code saves.
  function commitToggle(patch: ServerSettingsPatch) {
    onClearSaveError();
    setVerifyStatus("idle");
    void onSave(patch).then(scheduleVersionRefresh);
  }

  // Edited in minutes; the server's 422 range is 60..3600 seconds.
  function commitCheckInterval() {
    if (!settings || checkIntervalDraft === null) return;
    const n = Number(checkIntervalDraft);
    setCheckIntervalDraft(null);
    if (!Number.isInteger(n) || n < 1 || n > 60) { setCheckIntervalRangeError(true); return; }
    if (n * 60 !== settings.updaterCheckIntervalSecs) void onSave({ updaterCheckIntervalSecs: n * 60 });
  }

  /** Commit a patch, then verify it landed by reading the settings BACK and
   * comparing (存檔測連通 — T-1c2e's core honesty rule, migrated here from
   * the retired 伺服器設定 view). `onSave` never rejects (the hook folds
   * failures into saveError), so the fresh GET is the single truth test: an
   * unreachable server OR a rejected write both read back as "not what I
   * wrote" → fail, and the switch stays on the server-confirmed value. */
  async function commitVerified(
    patch: ServerSettingsPatch,
    landed: (echo: ServerSettingsView) => boolean
  ) {
    setVerifyStatus("saving");
    await onSave(patch);
    // The verdict line below is this commit's single feedback — clear the
    // hook's generic saveError so a rejected write isn't double-reported.
    onClearSaveError();
    try {
      // A REAL read, never the shared cache: proving the server agrees is the
      // entire point of 存檔測連通 (T-8115).
      const echo = await refreshServerSettings();
      setVerifyStatus(landed(echo) ? "ok" : "fail");
    } catch {
      setVerifyStatus("fail");
    }
    scheduleVersionRefresh();
  }

  function triggerUpgrade() {
    setUpgradeBusy(true);
    setUpgradeError("");
    api
      .triggerUpgrade()
      .then(() => {
        // 200 {status:"restarting"}: the verified binary swap has already
        // landed and the server is re-exec'ing itself. Watch /api/version
        // until git_sha advances (reload then), bounded by a deadline so a
        // restart that never comes back reads as an honest failure.
        preUpgradeSha.current = version?.gitSha ?? null;
        setUpgradeRestarting(true);
        restartPoll.current = window.setInterval(onRefreshVersion, 2000);
        restartDeadline.current = window.setTimeout(() => {
          stopRestartWatch();
          setUpgradeRestarting(false);
          setUpgradeBusy(false);
          setUpgradeError(t.settings.upgradeTimeout);
        }, 90_000);
      })
      .catch((e) => {
        // Surface the server's own honest message (409 preconditions / 502
        // download-verify-swap failures — the old build keeps serving);
        // fall back to the generic line.
        const msg =
          e instanceof ApiError && e.serverMessage
            ? e.serverMessage
            : t.settings.upgradeFailed;
        setUpgradeError(msg);
        setUpgradeBusy(false);
      });
  }

  return (
    <div className="settings">
      <Breadcrumbs items={crumbs} />
      <h1 className="settings__title settings__title--doc">
        {t.settings.software}
      </h1>
      <div className="sw-card">
        <div className="sw-card__main">
          <div className="sw-card__label">{t.settings.currentVersion}</div>
          {version ? (
            <>
              {/* ONE unified version label (t-dc68): the GitHub Release tag
               * when this is an official package (version ≠ "0.0.0"); a
               * self-build falls back to the composed build label
               * v<yymmdd>-<hhmm>-<shortsha> from git sha + commit time. */}
              <div className="sw-build">
                {/* ── the version row (owner round-2, 2026-07-20) ──
                 * The refresh control is PINNED to the version-number line,
                 * not to the status chip's line. Why: the status text is
                 * variable-length (已是最新版 / 有可用的新版本 vX · 查看
                 * release / the two-clause error sentences), so anchoring the
                 * icon to it let a long verdict wrap the icon down to a second
                 * row, orphaned at the bottom-left. The version number is a
                 * short, bounded string, so this row's geometry is stable
                 * across every state.
                 *
                 * MEASURED on the pre-fix layout (real Chromium), so the next
                 * reader inherits the numbers rather than a guess: the state
                 * that actually orphans the icon is `update_available` with a
                 * long release tag (v0.9.9-rc.4+build.20260720.arm64) —
                 * WRAPPED=true at 320/360/375/390/414px alike, icon landing at
                 * x=21. `unknown` does NOT wrap at 375px (badge width 262.2,
                 * icon still inline at x=291.2); it only wraps at 320px. */}
                <div className="sw-build__headline">
                  <code className="sw-build__version">
                    {version.version !== "0.0.0"
                      ? version.version
                      : formatBuildVersion(version.gitSha, version.gitTime)}
                  </code>
                  <button
                    type="button"
                    className="sw-refresh"
                    disabled={checkState.kind === "checking"}
                    onClick={runCheck}
                    data-testid="settings-check-release"
                  >
                    {/* Icon-only button: the accessible name comes from real
                     * (visually clipped) text content, NOT aria-label — this
                     * repo has been bitten by aria-label REPLACING an element's
                     * name. The svg is hidden so the name is exactly the text. */}
                    <span className="sw-refresh__icon" aria-hidden="true">
                      <RefreshIcon size={15} />
                    </span>
                    <span className="sw-refresh__label">
                      {t.settings.checkUpdate}
                    </span>
                  </button>
                </div>
              </div>
              {/* ── THE status line (owner 2026-07-20 verdict on T-dc68) ──
               * One row, one truth. The cached /api/version verdict and the
               * explicit fresh check share this single node: clicking the
               * refresh icon mutates THIS badge in place (checking → verdict)
               * instead of appending a second result line below the card,
               * which is what put "已是最新版" on screen twice. */}
              <div className="sw-status">
                <span className="sw-status__badge" data-testid="settings-update-status">
                  {renderStatus()}
                </span>
              </div>
            </>
          ) : (
            <div className="sw-build__time">{t.mp.dash}</div>
          )}
        </div>
        {/* Upgrade button appears ONLY when a real newer version exists —
         * and only ever fires on the owner's click (no auto-upgrade).
         * SAME SOURCE as the status badge (owner round-2 item ③): once an
         * explicit check has answered, ITS fresh verdict decides, exactly as
         * renderStatus() does. Gating on the cached /api/version flag alone
         * produced the split screen owner saw — the badge saying 有可用的新版本
         * while no 升級 button existed, because the cache had not yet caught
         * up (the frontend only re-reads /api/version 1.5s later, and that
         * re-read can silently fail). The fresh verdict also correctly HIDES
         * the button when the cache is stale-positive but GitHub now says up
         * to date — a button that would only ever 409. */}
        {upgradeOffered && (
          <button
            type="button"
            className="btn btn--accent sw-upgrade"
            disabled={upgradeBusy}
            onClick={triggerUpgrade}
          >
            {t.settings.upgrade}
          </button>
        )}
      </div>
      {upgradeRestarting && (
        <div className="sw-restarting">{t.settings.upgradeRestarting}</div>
      )}
      {upgradeError && (
        <div className="set-error param-error">{upgradeError}</div>
      )}

      {/* NOTE (T-dc68 fixup): there is deliberately NO separate 檢查更新 row
       * here any more. The check's result is rendered by renderStatus() into
       * the card's single status line above — no second result element is
       * ever created. */}

      {/* ── the update settings (/api/settings) ── */}
      <h2 className="settings__title settings__title--doc">
        {t.settings.updateSettings}
      </h2>
      {settingsError && (
        <div className="set-error">{t.settings.paramsLoadError}</div>
      )}
      {settings && (
        <div className="param-card">
          {/* ── the two dual-channel toggles ── */}
          <div className="param-row">
            <div className="param-row__body">
              <span className="param-row__name">
                {t.settings.receiveBeta}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.updaterReceiveBeta}
              aria-label={t.settings.receiveBeta}
              className={`set-toggle${settings.updaterReceiveBeta ? " set-toggle--on" : ""}`}
              onClick={() =>
                commitToggle({ updaterReceiveBeta: !settings.updaterReceiveBeta })
              }
              data-testid="settings-receive-beta"
            >
              <span className="set-toggle__knob" />
            </button>
          </div>
          <div className="param-row">
            <div className="param-row__body">
              <span className="param-row__name">
                <TitleWithInfo title={t.settings.autoUpdate} hint={t.settings.autoUpdateSub} />
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.updaterAutoUpdate}
              aria-label={t.settings.autoUpdate}
              className={`set-toggle${settings.updaterAutoUpdate ? " set-toggle--on" : ""}`}
              onClick={() => {
                // Verified commit (存檔測連通): PATCH, then re-GET and compare
                // — the verdict reports what the server actually stored.
                onClearSaveError();
                const next = !settings.updaterAutoUpdate;
                void commitVerified(
                  { updaterAutoUpdate: next },
                  (echo) => echo.updaterAutoUpdate === next
                );
              }}
              data-testid="settings-auto-update"
            >
              <span className="set-toggle__knob" />
            </button>
          </div>
          <div className="param-row">
            <div className="param-row__body">
              <div className="param-row__name">
                <TitleWithInfo title={t.settings.updateCheckInterval} hint={t.settings.updateCheckIntervalSub} />
              </div>
            </div>
            <div className="param-pct">
              <input id="param-update-check-interval" className="param-input" type="number" min={1} max={60}
                aria-label={t.settings.updateCheckInterval}
                value={checkIntervalDraft ?? String(settings.updaterCheckIntervalSecs / 60)}
                onChange={(e) => { setCheckIntervalRangeError(false); onClearSaveError(); setVerifyStatus("idle"); setCheckIntervalDraft(e.target.value); }}
                onBlur={commitCheckInterval} onKeyDown={(e) => { if (e.key === "Enter") commitCheckInterval(); }} />
              <span className="param-pct__sign">{t.settings.minutes}</span>
            </div>
          </div>
          <div className="param-row">
            <div className="param-row__body">
              <span className="param-row__name">
                {t.settings.announceFeatures}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.updaterAnnounceFeatures}
              aria-label={t.settings.announceFeatures}
              className={`set-toggle${settings.updaterAnnounceFeatures ? " set-toggle--on" : ""}`}
              onClick={() => {
                onClearSaveError();
                setVerifyStatus("idle");
                void onSave({ updaterAnnounceFeatures: !settings.updaterAnnounceFeatures });
              }}
              data-testid="settings-announce-features"
            >
              <span className="set-toggle__knob" />
            </button>
          </div>
          {(saveError || checkIntervalRangeError) && (
            <div className="set-error param-error">
              {t.settings.paramsSaveError}
            </div>
          )}
          {/* the read-back verdict for the verified commit, one line, honest */}
          {verifyStatus === "saving" && (
            <div className="config-status config-status--saving">
              {t.settings.configSaving}
            </div>
          )}
          {verifyStatus === "ok" && (
            <div className="config-status config-status--ok">
              {t.settings.configSaved}
            </div>
          )}
          {verifyStatus === "fail" && (
            <div className="set-error param-error">
              {t.settings.configSaveFailed}
            </div>
          )}
        </div>
      )}

      {/* ── 備份健康 (T-5e71, owner 2026-08-02) ── the backup verdict lives
          HERE, under 系統更新與備份, and nowhere else: it used to sit on the
          monitor page plus a topbar light, which the owner did not want. */}
      <BackupHealthCard
        backupRetain={settings?.backupRetain ?? null}
        onOpenRetentionSettings={onOpenRetentionSettings}
      />
    </div>
  );
}

/**
 * 備份健康 block inside 系統更新與備份 (T-5e71) — the only surface that says
 * whether the scheduled backup is still producing retreat points, and the only
 * place that explains WHY it is not.
 *
 * Wording rules carried over from the monitor-page card it replaces:
 *  - The primary sentence comes from the closed `code` vocabulary via i18n
 *    (`backupReasonText`), never from the server's `detail`.
 *  - `detail` IS shown — clearly labelled as the server's own diagnostic. It is
 *    English engineer-facing text, so it is secondary, never the headline.
 *  - `unknown` (and a failed load, and a load still in flight) renders muted,
 *    never green. A retreat point we cannot see must not look like one we have.
 */
function BackupHealthCard({
  backupRetain,
  onOpenRetentionSettings,
}: {
  backupRetain: number | null;
  onOpenRetentionSettings: () => void;
}) {
  const { t } = useI18n();
  const { health, loading, error } = useBackupHealth();
  const d = t.backupHealth;
  const state = backupIndicatorState(health, error);
  const reason = backupReasonText(d, health, error);
  const [expandedPools, setExpandedPools] = useState<
    Record<BackupPoolInventoryView["pool"], boolean>
  >({ routine: false, premigration: false });

  // Elapsed since the incident opened, read off the render clock. The incident
  // outlives a server restart (the server keeps `since_ts`), so a backup broken
  // for three days still says three days on day three.
  const nowSecs = Math.floor(Date.now() / 1000);
  const sinceSecs =
    health?.sinceTs != null ? Math.max(0, nowSecs - health.sinceTs) : null;
  const retentionText =
    backupRetain == null
      ? d.retentionUnavailable
      : d.retentionSummary(backupRetain);
  const poolInventory = (pool: BackupPoolInventoryView["pool"]) =>
    health?.backupPools?.find((item) => item.pool === pool);
  const backupTypeText: Record<BackupFileInventoryView["backupType"], string> = {
    scheduled: d.backupTypeScheduled,
    manual: d.backupTypeManual,
    premigration: d.backupTypePremigration,
  };
  const poolBackups = (pool: BackupPoolInventoryView["pool"]) => {
    const inventory = poolInventory(pool);
    if (
      !inventory ||
      inventory.backupCount == null ||
      inventory.backupCount === 0
    ) {
      return null;
    }
    if (!inventory.backups?.length) {
      return (
        <div className="sw-backup__hint" data-testid={`set-backup-files-${pool}`}>
          {d.poolInventoryUnavailable}
        </div>
      );
    }
    return (
      <ul
        className="sw-backup__pool-backups"
        data-testid={`set-backup-files-${pool}`}
      >
        {inventory.backups.map((backup, index) => (
          <li
            key={`${pool}-${index}`}
            className="sw-backup__file"
            data-testid={`set-backup-file-${pool}-${index}`}
          >
            <div className="sw-backup__file-head">
              <div className="sw-backup__file-time">
                <span className="sw-backup__label">{d.backupTimeLabel}</span>
                <span className="sw-backup__file-date">
                  {backup.backupTs == null
                    ? d.backupTimeUnavailable
                    : formatAbsolute(backup.backupTs, nowSecs)}
                </span>
              </div>
              <span className="sw-backup__file-type">
                <span className="sw-backup__file-type-label">
                  {d.backupTypeLabel}
                </span>
                {backupTypeText[backup.backupType]}
              </span>
            </div>
            <div className="sw-backup__file-version-row">
              <span className="sw-backup__label">{d.serverVersionLabel}</span>
              {backup.serverGitSha == null ? (
                <span className="sw-backup__file-unrecorded">
                  {d.serverVersionUnrecorded}
                </span>
              ) : (
                <code className="sw-backup__file-version">
                  {backup.serverGitSha}
                </code>
              )}
            </div>
          </li>
        ))}
      </ul>
    );
  };

  const poolCard = (
    pool: BackupPoolInventoryView["pool"],
    label: string,
  ) => {
    const inventory = poolInventory(pool);
    const count = inventory?.backupCount;
    const countText =
      count == null
        ? d.poolInventoryUnavailable
        : count === 0
          ? d.poolEmpty
          : d.poolCount(count);
    const oldestText =
      inventory?.oldestBackupTs == null
        ? d.oldestUnavailable
        : formatAbsolute(inventory.oldestBackupTs, nowSecs);
    const expanded = expandedPools[pool];
    const toggleId = `set-backup-pool-toggle-${pool}`;
    const detailsId = `set-backup-pool-details-${pool}`;

    return (
      <section
        className="sw-backup__pool"
        data-testid={`set-backup-pool-${pool}`}
        aria-labelledby={`set-backup-pool-title-${pool}`}
      >
        <div className="sw-backup__pool-head">
          <h3
            className="sw-backup__pool-title"
            id={`set-backup-pool-title-${pool}`}
          >
            {label}
          </h3>
          <span className="sw-backup__pool-count">{countText}</span>
        </div>
        {count != null && count > 0 && (
          <div className="sw-backup__pool-oldest">
            <span className="sw-backup__label">{d.oldestLabel}</span>
            <span>{oldestText}</span>
          </div>
        )}
        {count != null && count > 0 && (
          <>
            <button
              type="button"
              id={toggleId}
              className="sw-backup__pool-toggle"
              aria-expanded={expanded}
              aria-controls={detailsId}
              data-testid={`set-backup-pool-toggle-${pool}`}
              onClick={() =>
                setExpandedPools((current) => ({
                  ...current,
                  [pool]: !current[pool],
                }))
              }
            >
              <ChevronRightIcon
                size={14}
                className={`sw-backup__pool-toggle-caret${
                  expanded ? " sw-backup__pool-toggle-caret--open" : ""
                }`}
              />
              {expanded ? d.hideBackupList : d.showBackupList}
            </button>
            <div
              id={detailsId}
              className="sw-backup__pool-details"
              role="region"
              aria-labelledby={toggleId}
              data-testid={`set-backup-pool-details-${pool}`}
              hidden={!expanded}
            >
              {poolBackups(pool)}
            </div>
          </>
        )}
      </section>
    );
  };

  return (
    <>
      <h2 className="settings__title settings__title--doc">{d.title}</h2>
      <div className="param-card" data-testid="set-backup-health">
        {loading && !health && !error ? (
          <div className="sw-backup sw-backup__reason">{d.loading}</div>
        ) : (
          <div className="sw-backup">
            <div
              className={`sw-backup__status sw-backup__status--${state}`}
              data-testid="set-backup-status"
              data-backup-state={state}
            >
              {backupStatusLabel(d, state)}
            </div>
            {/* Empty only when healthy — a healthy backup has no failure to
                explain, and filler text there would dilute the red case. */}
            {reason !== "" && (
              <div className="sw-backup__reason" data-testid="set-backup-reason">
                {reason}
              </div>
            )}
            <div className="sw-backup__facts">
              <div className="sw-backup__overview">
                {health && (
                  <>
                    <div
                      className="sw-backup__metric"
                      data-testid="set-backup-interval"
                    >
                      <span className="sw-backup__metric-label">
                        {d.scheduleIntervalLabel}
                      </span>
                      <strong className="sw-backup__metric-value">
                        {health.backupIntervalSecs == null
                          ? d.scheduleUnavailable
                          : formatDuration(health.backupIntervalSecs)}
                      </strong>
                    </div>
                    <div
                      className="sw-backup__metric"
                      data-testid="set-backup-next"
                    >
                      <span className="sw-backup__metric-label">
                        {d.nextScheduledLabel}
                      </span>
                      <strong className="sw-backup__metric-value">
                        {health.nextScheduledBackupTs == null
                          ? d.nextScheduledUnavailable
                          : formatAbsolute(health.nextScheduledBackupTs, nowSecs)}
                      </strong>
                    </div>
                  </>
                )}
                <div
                  className="sw-backup__metric sw-backup__metric--retention"
                  data-testid="set-backup-retention"
                >
                  <span className="sw-backup__metric-label">
                    {d.retentionLabel}
                  </span>
                  <strong className="sw-backup__metric-value">
                    {retentionText}
                  </strong>
                  <button
                    type="button"
                    className="crumbs__link sw-backup__settings-link"
                    data-testid="set-backup-retention-settings"
                    onClick={onOpenRetentionSettings}
                  >
                    {t.settings.backupRetain}
                  </button>
                </div>
              </div>
              {health && (
                <>
                  <div className="sw-backup__hint">{d.retentionCleanupHint}</div>
                  <div className="sw-backup__pools">
                    {poolCard("routine", d.routinePoolLabel)}
                    {poolCard("premigration", d.preMigrationPoolLabel)}
                  </div>
                </>
              )}
              <div className="sw-backup__diagnostics">
                <div className="sw-backup__row">
                  <span className="sw-backup__label">{d.newestLabel}</span>
                  <span className="sw-backup__value" data-testid="set-backup-newest">
                    {/* "Never" is a fact, not a missing value — it is precisely
                        the never_ran alarm, so it gets words rather than a
                        dash. */}
                    {health && health.newestBackupAgeSecs != null
                      ? `${formatDuration(health.newestBackupAgeSecs)} ${d.ago}`
                      : health
                        ? d.newestNever
                        : "—"}
                  </span>
                </div>
                {sinceSecs != null && (
                  <div className="sw-backup__row">
                    <span className="sw-backup__label">{d.sinceLabel}</span>
                    <span
                      className="sw-backup__value"
                      data-testid="set-backup-since"
                    >
                      {formatDuration(sinceSecs)}
                    </span>
                  </div>
                )}
                {health && (
                  <>
                    <div
                      className="sw-backup__row"
                      data-testid="set-backup-threshold"
                    >
                      <span className="sw-backup__label">
                        {d.failureThresholdLabel}
                      </span>
                      <span className="sw-backup__value">
                        {formatDuration(health.staleAfterSecs)}
                      </span>
                    </div>
                    <div className="sw-backup__hint">
                      {d.failureThresholdHint}
                    </div>
                  </>
                )}
                {health && health.detail !== "" && (
                  <div className="sw-backup__row sw-backup__row--wide">
                    <span className="sw-backup__label">{d.detailLabel}</span>
                    <span
                      className="sw-backup__value sw-backup__value--code"
                      data-testid="set-backup-detail"
                    >
                      {health.detail}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}


// ── 全域情境 (T-a241) ───────────────────────────────────────────────────────
/**
 * 全域情境 — the boot / lifecycle documents, as their OWN 〈設定〉 section.
 *
 * WHAT MOVED, AND WHAT DID NOT. This page is the list that used to head 角色誌,
 * carried across whole: the same BOOT_DOC_ROWS table, the same three group
 * headings in the same order, the same rows opening the same documents. Not one
 * document's content, kind, route or wire identifier changed — the ONLY thing
 * T-a241 changed is which page prints the list, so a reader who knew where a
 * document was finds the same document with the same name one level up.
 *
 * 🔴 使用者自訂 CAME ALONG, AND IT IS STILL NOT A BOOT DOCUMENT. It is the
 * additive block behind /api/global-context — its own route, no cap, its own
 * allow_shrink — and it is deliberately absent from BOOT_DOC_ROWS. Folding it
 * into the table as an eleventh row would give it a cap and a document kind it
 * does not have. It heads the page on its own because it is the one document
 * here that developer mode does not lock.
 */
function GlobalContextSection({
  error,
  crumbs,
  onOpenCustom,
  onOpenBootIndex,
  onOpenBootDoc,
  developerMode,
}: {
  /** A rejected /api/global-context read — reported honestly rather than
   * rendered as an empty 使用者自訂. */
  error: boolean;
  crumbs: Crumb[];
  /** 使用者自訂 is NOT a boot document: it is the additive block behind
   * /api/global-context, with no cap and an allow_shrink of its own. It has its
   * own opener for that reason and is deliberately absent from BOOT_DOC_ROWS. */
  onOpenCustom: () => void;
  /** 啟動步驟's index. 🔴 The index, not a document: a no-argument opener that
   * picked one runtime would be the wrong document half the time, with no way
   * for the reader to tell, because the two pages look identical. */
  onOpenBootIndex: () => void;
  /** Every other boot/lifecycle document, addressed rather than named. */
  onOpenBootDoc: (kind: BootDocKind, docKey: string) => void;
  /** `undefined` while settings are loading or failed to load: the "editable"
   * suffix is not shown then. */
  developerMode: boolean | undefined;
}) {
  const { t } = useI18n();
  const customRowId = useId();
  return (
    <div className="settings">
      <Breadcrumbs items={crumbs} />
      <h1 className="settings__title settings__title--doc">
        {t.settings.globalContext}
      </h1>

      {error && <div className="set-error">{t.settings.loadError}</div>}

      <SetEntryGroup label={t.settings.userPrefsSection}>
        {/* Boot assembly order: User Language is read before 使用者自訂. */}
        {bootDocRowsIn("user").map(([kind, row]) => (
          <BootDocEntry
            key={kind}
            kind={kind}
            row={row}
            editableTag={false}
            onOpen={() => !row.index && onOpenBootDoc(kind, row.docKey)}
          />
        ))}
        <button
          type="button"
          className="set-entry"
          data-testid="boot-doc-entry-custom"
          aria-labelledby={setEntryLabelledBy(customRowId, undefined)}
          aria-describedby={`${customRowId}-hint`}
          onClick={onOpenCustom}
        >
          <span className="set-entry__icon set-entry__icon--violet">
            <PencilIcon size={18} />
          </span>
          <SetEntryText
            id={customRowId}
            name={t.settings.customName}
            hint={t.settings.customSub}
          />
          <ChevronRightIcon size={18} className="set-entry__chev" />
        </button>
      </SetEntryGroup>

      {/* The boot / lifecycle documents, printed from BOOT_DOC_ROWS — the one
       * table that says which of them the cockpit shows. Groups run in the
       * owner's own reading order (定稿 2026-08-24): 上線 → 下線 → 任務. */}
      {BOOT_DOC_GROUP_ORDER.map((group) => (
        <SetEntryGroup key={group} label={t.settings[BOOT_DOC_GROUP_LABEL[group]]}>
          {bootDocRowsIn(group).map(([kind, row]) => (
            <BootDocEntry
              key={kind}
              kind={kind}
              row={row}
              editableTag={developerMode === true && (row.index || !row.readOnly)}
              onOpen={() =>
                row.index ? onOpenBootIndex() : onOpenBootDoc(kind, row.docKey)
              }
            />
          ))}
        </SetEntryGroup>
      ))}
    </div>
  );
}

/** MCP agent 情境: what a connected AI tool reads when it connects. */
function McpContextSection({
  crumbs,
  onOpenBootDoc,
  developerMode,
}: {
  crumbs: Crumb[];
  onOpenBootDoc: (kind: BootDocKind, docKey: string) => void;
  /** `undefined` while settings are loading or failed to load. */
  developerMode: boolean | undefined;
}) {
  const { t } = useI18n();
  return (
    <div className="settings">
      <Breadcrumbs items={crumbs} />
      <h1 className="settings__title settings__title--doc">
        {t.settings.mcpContext}
      </h1>
      <div className="set-entries">
        {bootDocRowsIn("mcp").map(([kind, row]) => (
          <BootDocEntry
            key={kind}
            kind={kind}
            row={row}
            editableTag={developerMode === true && kind !== "mcp_user_additions"}
            onOpen={() => !row.index && onOpenBootDoc(kind, row.docKey)}
          />
        ))}
      </div>
    </div>
  );
}

// ── 角色誌 (list) ───────────────────────────────────────────────────────────
// `firstBodyLine` lived here — the roster row's one-line persona preview. It
// went with T-1170: the roster answer no longer carries `definition_md`, so
// there is no text to take a first line from, and the only way to keep the
// preview would be one document fetch per row, which is the download the
// directory exists to stop. Deleted rather than left dead: a helper with no
// caller reads exactly like a live one.

function RolesLog({
  roles,
  error,
  crumbs,
  onOpenRole,
  onCreate,
  onDelete,
  autoCreate,
}: {
  roles: RoleSummaryView[];
  error: boolean;
  crumbs: Crumb[];
  onOpenRole: (key: string) => void;
  onCreate: (input: { name: string }) => Promise<unknown>;
  onDelete: (key: string) => Promise<void>;
  /** #settings/roles/new deep-link: land with the inline 新增角色 create row
   * already open (T-25b7). One-shot — seeds the initial state only. */
  autoCreate?: boolean;
}) {
  const { t, msg } = useI18n();

  // ── 新增角色定義 — the INLINE create row (owner-aligned pattern): clicking
  // the add entry grows ONE editable row in the list with a single
  // 角色名 field (Enter/確認 creates, Esc/取消 collapses). The founding
  // member's name + model/effort are SERVER defaults now (隨機成員名 +
  // model=CLI default / effort=medium) — the create flow sends only {name}.
  const [adding, setAdding] = useState(!!autoCreate);
  const [roleName, setRoleName] = useState("");
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState(false);
  // IME composition guard (same rule as InlineEdit): an Enter that confirms a
  // CJK candidate must not submit the row.
  const composingRef = useRef(false);

  // T-25b7 owner feedback: the inline 新增角色 row sits at the BOTTOM of the
  // list, so on a #settings/roles/new deep-link (or the roster ➕👤) a long
  // role journal leaves the create row below the fold — autoFocus alone lands
  // an invisible field. Scroll the row into view whenever create mode is open.
  // Depending on roles.length re-fires the scroll AFTER the async role load
  // lands: the first mount renders an empty list (row in view), then the roles
  // arrive and push the row down, so the initial scroll must be redone once the
  // real list height exists — otherwise the load "eats" the scroll.
  const createRowRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!adding) return;
    createRowRef.current?.scrollIntoView?.({
      block: "center",
      behavior: "smooth",
    });
  }, [adding, roles.length]);

  // ── 刪除 (custom roles only): centered confirm MODAL + honest error line ──
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  function resetForm() {
    setAdding(false);
    setRoleName("");
    setCreateError(false);
  }

  async function submitCreate() {
    if (!roleName.trim()) {
      setCreateError(true);
      return;
    }
    setCreateBusy(true);
    setCreateError(false);
    try {
      await onCreate({ name: roleName.trim() });
      resetForm();
    } catch {
      setCreateError(true);
    } finally {
      setCreateBusy(false);
    }
  }

  async function confirmDelete(key: string) {
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await onDelete(key);
      setConfirmKey(null);
    } catch (e) {
      // 409 = a member of the role is still ONLINE (server-side 防線) — the
      // honest, actionable message; anything else is a generic failure.
      setDeleteError(
        isHttpStatus(e, 409) ? t.settings.deleteRoleOnline : t.settings.deleteRoleError
      );
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div className="settings">
      <Breadcrumbs items={crumbs} />
      <h1 className="settings__title settings__title--doc">
        {t.settings.roles}
      </h1>

      {/* Honest load-failure notice: a rejected fetch (500/network; 401 already
       * bounced to login) never masquerades as an empty role journal. */}
      {error && <div className="set-error">{t.settings.loadError}</div>}

      <div className="set-entries">
        {roles.map((r) => {
          return (
            <div className="set-entry-row" key={r.key}>
              {/* __main is the visual role card: the open-detail button fills
               * it. Row action layout (owner feedback): the chevron stays
               * pinned at the row's RIGHT EDGE, and the CUSTOM-role trash
               * button overlays INSIDE the card just LEFT of the chevron. */}
              <div className="set-entry-row__main">
              <button
                type="button"
                className="set-entry"
                onClick={() => onOpenRole(r.key)}
              >
                <span className="set-entry__icon set-entry__icon--blue">
                  <UserIcon size={18} />
                </span>
                <span className="set-entry__body">
                  <span className="set-entry__name">
                    {(t.office.role as Record<string, string>)[r.key] ?? r.name}
                    {!r.isSeed && (
                      <span className="set-badge">{t.settings.customBadge}</span>
                    )}
                  </span>
                  {/* NO body preview any more (T-1170). The roster answer
                    * carries no `definition_md`, so the first line of a
                    * persona is not something this list has — and fetching
                    * every role's document to print one line each is exactly
                    * what the directory exists to stop. The row keeps the
                    * name and its badges; the text is one click away. */}
                </span>
                <ChevronRightIcon size={18} className="set-entry__chev" />
              </button>
              {/* 刪除: CUSTOM roles only (seed roles are server-refused anyway —
               * the UI simply offers no affordance). Icon-only trash button;
               * click opens the centered confirm MODAL (the row itself stays
               * untouched); 409 (member online) surfaces honestly in it. */}
              {!r.isSeed && (
                <button
                  type="button"
                  className="set-entry-row__delete"
                  data-testid={`role-delete-${r.key}`}
                  aria-label={t.settings.deleteRole}
                  title={t.settings.deleteRole}
                  onClick={() => {
                    setConfirmKey(r.key);
                    setDeleteError(null);
                  }}
                >
                  <TrashIcon size={16} />
                </button>
              )}
              </div>
            </div>
          );
        })}

        {/* 新增角色定義 — the BOTTOM of the role list. The add entry grows an
         * INLINE editable row (owner-aligned pattern): one 角色名 field only —
         * Enter/確認 creates, Esc/取消 collapses the row back. The founding
         * member (server-named), model and effort ride server defaults;
         * everything is editable afterwards on the detail pages.
         * Owner feedback (M2 acceptance + 修仙 batch 1): the button shows a
         * "+" — never an avatar icon tile — and uses the SHARED `.add-entry`
         * silhouette (centered "+ label", solid low-key neutral frame, no
         * accent green), identical to 監控's 新增機器. */}
        {!adding ? (
          <button
            type="button"
            className="add-entry"
            onClick={() => setAdding(true)}
          >
            + {t.settings.addRole}
          </button>
        ) : (
          <div
            ref={createRowRef}
            className="set-entry set-add-inline"
            data-testid="role-create-row"
          >
            <span className="set-entry__icon set-entry__icon--violet">
              <UserIcon size={18} />
            </span>
            <input
              className="set-add-inline__input"
              value={roleName}
              autoFocus
              placeholder={t.settings.addRoleName}
              aria-label={t.settings.addRoleName}
              onChange={(e) => setRoleName(e.target.value)}
              onCompositionStart={() => {
                composingRef.current = true;
              }}
              onCompositionEnd={(e) => {
                composingRef.current = false;
                setRoleName(e.currentTarget.value);
              }}
              onKeyDown={(e) => {
                if (
                  e.nativeEvent.isComposing ||
                  e.keyCode === 229 ||
                  composingRef.current
                ) {
                  return;
                }
                if (e.key === "Enter" && !createBusy) void submitCreate();
                if (e.key === "Escape") {
                  // Spent here — see InlineEdit: the shared Esc dispatcher
                  // must not also close the surface around this field.
                  e.preventDefault();
                  resetForm();
                }
              }}
              data-testid="role-create-name"
            />
            <button
              type="button"
              className="doc-btn"
              disabled={createBusy}
              onClick={resetForm}
            >
              {t.settings.addRoleCancel}
            </button>
            <button
              type="button"
              className="doc-btn doc-btn--accent"
              disabled={createBusy}
              onClick={() => void submitCreate()}
              data-testid="role-create-submit"
            >
              {t.settings.addRoleSubmit}
            </button>
          </div>
        )}
        {adding && createError && (
          <div className="set-error">{t.settings.addRoleError}</div>
        )}
      </div>

      {/* 刪除確認 MODAL (owner feedback: centered dialog, not an inline block
       * under the row). Same copy as before; Esc / 取消 closes; a failed
       * delete keeps it open with the honest error line. */}
      {(() => {
        const target = roles.find((r) => r.key === confirmKey);
        if (!target) return null;
        return (
          <ConfirmModal
            testId="role-delete-confirm"
            confirmTestId="role-delete-confirm-btn"
            danger
            body={msg.deleteRoleConfirm(target.name || target.key)}
            error={deleteError}
            busy={deleteBusy}
            cancelLabel={t.settings.addRoleCancel}
            confirmLabel={t.settings.deleteRoleConfirmAction}
            onCancel={() => {
              setConfirmKey(null);
              setDeleteError(null);
            }}
            onConfirm={() => void confirmDelete(target.key)}
          />
        );
      })()}
    </div>
  );
}

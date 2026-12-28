// api/mock.ts — the mock adapter (wired in M1 via index.ts).
//
// Members come from an in-module WIRE-shape fixture (moved here from the old
// data/members.ts) so the mock exercises the SAME wire→view mapper the real
// HTTP adapter will use. Honesty is preserved end-to-end: no telemetry, no fake
// online, no fabricated timestamps.

import {
  DEFAULT_DUE_SOON_LEAD_MINUTES,
  DUE_SOON_LEAD_MINUTES_MAX,
  DUE_SOON_LEAD_MINUTES_MIN,
  dueBucketOf,
  effectiveLeadMinutes,
} from "../lib/dueDate";
import { REPLY_SNOOZE_MAX_SECONDS } from "../lib/replySnooze";
import type {
  Member,
  MonitoringView,
  VersionView,
  ReleaseCheckView,
  BackupHealthView,
  SigningKeyView,
  ChannelStatusView,
  ChannelMigrationAskOutcome,
  DiskCleanupAskOutcome,
  LoreCleanupAskOutcome,
  BrowserChannelKeyView,
  SecretView,
  PasskeyView,
  PasskeyCeremonyView,
  SecretCreateInput,
  SecretUpdateInput,
  SharedDocView,
  SharedDocDetailView,
  SharedDocVersionView,
  SharedDocCreateInput,
  SharedDocReplaceInput,
  AuthStatusView,
  MfaEnrollView,
  MfaStateView,
  GlobalContextView,
  BootDocKind,
  BootDocView,
  DocumentKind,
  InsightView,
  DocumentHistoryEntryView,
  DocumentHistoryView,
  DocumentRevisionView,
  DocumentSeedView,
  DiffPairView,
  RoleSummaryView,
  RoleDefView,
  OnboardResultView,
  DeleteResultView,
  UninstallResultView,
  RuntimeLoginView,
  RuntimeLoginRuntime,
  RuntimeUpgradeView,
  RuntimeUpgradeRuntime,
  BootstrapResultView,
  TeardownHereResultView,
  MachineView,
  MemberActivateResult,
  MemberRelocateResult,
  ReminderView,
} from "../types";
import type {
  Api,
  ChatCursor,
  ChatSearchPage,
  ChatAnchor,
  ChatMessage,
  ChatReplyQuote,
  ChatReadReceipt,
  ChatMarkReadReceipt,
  ChatAttachmentInput,
  PushSubscriptionInput,
  ChatAttachmentView,
  GalleryAttachment,
  MemberPatch,
  WebhookEndpoint,
  McpConnection,
  McpConsent,
  McpConnectionChange,
  McpConsentDecision,
  WebhookCreateInput,
  WebhookUpdate,
  WebhookRequestLog,
  ScheduledMessage,
  ScheduleCadence,
  ScheduledMessageCreateInput,
  ScheduledMessageUpdate,
  ReplyCard,
  ReplyCardRow,
  ReplyCardWriteReceipt,
  ReplyCardSnoozeReceipt,
  ReplyCardExternalReceipt,
  ReplyCardExternalPatch,
  ReplyCardExternalWrite,
  ExternalCardLook,
  ExternalCardLookView,
  ReplyCardExternalAnswerView,
  ExternalCardView,
  ExternalCardAnswerInput,
  ExternalCardAnswerView,
  ReplyCardAdditionInput,
  ReplyCardAnswerInput,
  ReplyCardCounts,
  RolePatch,
  RoleCreateInput,
  RoleCreateResult,
  AliasPatch,
  OnboardOptions,
  ServerSettingsView,
  ServerSettingsPatch,
  TaskView,
  TaskMessageInput,
  TaskReassignInput,
  OutsourceWorkerView,
  TaskTypeView,
  TaskCountView,
  TaskPageCountView,
  TaskPageQuery,
  TaskStepDetailView,
  TaskStepView,
  TaskArtifactView,
  TaskManualSummaryView,
  TaskManualView,
  TaskManualPatch,
  DocSummaryView,
  DocView,
  MemberResumeSummaryView,
  ResumeRosterMemberView,
  ResumeMachinesView,
  ResumeAnsweredCardStepView,
  ResumeTaskView,
  ThemeListItem,
  ThemeWriteReceipt,
  ThemeDeleteResult,
  ThemeSetDeleteResult,
  ThemeSetWriteReceipt,
  SseConnectionState,
  AccountCostResetReceipt,
  CostResetReceipt,
  TaskArtifactVersionView,
  LoreEntryView,
  LoreEntryPageView,
  LoreEntryState,
  LoreEntryWrite,
  LoreEntryEdit,
  LoreBudgetSegmentView,
  LoreBudgetTargetView,
  LoreType,
  LoreListOptions,
  LoreScopeKind,
  ChatGroupView,
  ChatGroupWrite,
  BootCommandView,
  ReminderCreate,
  ReminderFilter,
  ReminderUpdate,
} from "./adapter";
import type {
  WireMember,
  WireMonitoring,
  WireMachineDiskUsage,
  WireMonSession,
  WireVersion,
  WireBackupHealth,
  WireSigningKeys,
  WireChannelStatus,
  WireSecret,
  WirePasskey,
  WireSharedDoc,
  WireSharedDocVersion,
  WireGlobalContext,
  WireBootDoc,
  WireDocumentHistory,
  WireDocumentSeed,
  WireRoleDef,
  WireInsight,
  WireOnboardResult,
  WireDeleteResult,
  WireUninstallResult,
  WireRuntimeLogin,
  WireRuntimeUpgrade,
  WireMachine,
  WireServerSettings,
} from "./wire";
import {
  toMember,
  toOutsourceWorker,
  toMonitoring,
  toVersion,
  toReleaseCheck,
  toBackupHealth,
  toSigningKeys,
  toChannelStatus,
  toSecret,
  toSecrets,
  toSharedDoc,
  toSharedDocDetail,
  toSharedDocVersion,
  toPasskey,
  toGlobalContext,
  toBootDoc,
  toDocumentHistory,
  toDocumentHistoryEntry,
  toDocumentSeed,
  toRoleDef,
  toRoleSummary,
  toInsight,
  toOnboardResult,
  toDeleteResult,
  toUninstallResult,
  toRuntimeLogin,
  toRuntimeUpgrade,
  toMachine,
  toServerSettings,
} from "./mappers";
import {
  DOC_CAP_CHARS_DEFAULTS,
  DOC_CAP_CHARS_MIN,
  DOC_CAP_CHARS_MAX,
  BOOT_DOC_CAP_CHARS_DEFAULTS,
  BOOT_DOC_HISTORY_KEPT,
  TASK_EVENT_CAP_CHARS_DEFAULT,
  contentSizes,
  docCapBlocked,
  wholeDocWipeBlocked,
} from "./docCap";
import { docJoinHeadBody, docSplitHeadBody } from "./docSplit";
import {
  CHAT_ATTACHMENTS_MAX_COUNT,
  BOOT_DOCS,
  // How much of a quoted message a quote line carries: the server's
  // chatReplyQuoteMaxChars, generated from server/ocserverd/wire.go.
  REPLY_QUOTE_MAX_CHARS,
} from "../lib/sharedValues.generated";
import {
  CHAT_BUDGET_CHARS_DEFAULT,
  CHAT_BUDGET_CHARS_MAX,
  CHAT_BUDGET_CHARS_MIN,
} from "./chatBudget";
import {
  STEP_NOTE_CAP_CHARS_DEFAULT,
  STEP_NOTE_CAP_CHARS_MAX,
  STEP_NOTE_CAP_CHARS_MIN,
} from "./stepNoteCap";
import {
  SECRET_CARD_RETRIEVED_RETENTION_SECS_DEFAULT,
  SECRET_CARD_RETRIEVED_RETENTION_SECS_MAX,
  SECRET_CARD_RETRIEVED_RETENTION_SECS_MIN,
  SECRET_CARD_UNRETRIEVED_TTL_SECS_DEFAULT,
  SECRET_CARD_UNRETRIEVED_TTL_SECS_MAX,
  SECRET_CARD_UNRETRIEVED_TTL_SECS_MIN,
} from "./secretCardSettings";
import {
  LORE_CAP_CHARS_DEFAULTS,
  LORE_FOLD_CAP_CHARS_MIN,
  LORE_FOLD_CAP_CHARS_MAX,
  LORE_ENTRY_CAP_CHARS_MIN,
  LORE_ENTRY_CAP_CHARS_MAX,
} from "./loreCap";
import {
  BACKUP_RETAIN_DEFAULT,
  BACKUP_RETAIN_MAX,
  BACKUP_RETAIN_MIN,
} from "./backupRetain";
import {
  BACKUP_INTERVAL_SECS_DEFAULT,
  BACKUP_INTERVAL_SECS_MAX,
  BACKUP_INTERVAL_SECS_MIN,
} from "./backupInterval";
import { LOG_KEEP_DAYS_DEFAULT, LOG_KEEP_DAYS_MAX, LOG_KEEP_DAYS_MIN } from "./logKeepDays";
import {
  SUGGESTED_REPLIES_LORE_MESSAGE_FIELD,
  SUGGESTED_REPLIES_CHAT_FIELD,
  SUGGESTED_REPLIES_MAX_ENTRIES,
  SUGGESTED_REPLIES_REPLY_CARD_FIELD,
  SUGGESTED_REPLIES_TASK_MESSAGE_FIELD,
  SUGGESTED_REPLY_MAX_LEN,
  withSuggestedRepliesLoreMessage,
  withSuggestedRepliesChat,
  withSuggestedRepliesReplyCard,
  withSuggestedRepliesTaskMessage,
} from "./suggestedReplies";
import {
  MOCK_OWNER_ID,
  SEED_SYSTEM_INTERACTION_MD,
  SEED_ROLE_ASSISTANT_MD,
  SEED_INSIGHT_ASSISTANT_MD,
  SEED_BOOT_SEQUENCE_MD,
  SEED_BOOT_SEQUENCE_CODEX_MD,
  SEED_OFFBOARD_MD,
  SEED_ACCELERATED_STOP_MD,
  SEED_TASK_CLOSEOUT_MD,
  SEED_TASK_REASSIGN_PREDECESSOR_MD,
  SEED_TASK_TAKEOVER_WITH_PREDECESSOR_MD,
  SEED_TASK_UNBLOCKED_MD,
  SEED_TASK_READY_FOR_DONE_MD,
  SEED_USER_LANGUAGE_ZH_MD,
  SEED_USER_LANGUAGE_EN_MD,
  SEED_TERM_GLOSSARY_MD,
} from "./seeds";
import { mockApiError } from "./errorCodes";
import { CHAT_SEARCH_PAGE_SIZE } from "./adapter";
import { chatBodyMatches } from "../lib/chatSearch";
import { isIpHost } from "../lib/webauthn";
import { isLoopbackHost } from "../lib/httpsRedirect";
import { isLoreType } from "./loreType";
import { formatDiffUrl, type DiffParams } from "../lib/diffLink";
import { attachmentMimeForName } from "../lib/attachmentMime";
import {
  REPLY_EXCERPT_MAX_CHARS,
  normalizeReplyExcerpt,
  replyExcerptTooLong,
} from "../lib/replyExcerpt";

/** The offline cockpit's compare fixture — two texts that differ by one edited
 * line and one added line, so both the line-level rows and the character-level
 * tint have something real to draw. */
const MOCK_DIFF_BEFORE = [
  "# 專案說明",
  "",
  "第一段沒有改。",
  "這一行的用字改過了。",
  "最後一段沒有改。",
].join("\n");
const MOCK_DIFF_AFTER = [
  "# 專案說明",
  "",
  "第一段沒有改。",
  "這一行的措辭改過了。",
  "新增的一行。",
  "最後一段沒有改。",
].join("\n");
import {
  validateThemeBundle,
  withoutRetiredThemeColors,
  isValidDisplayTheme,
  MAX_CUSTOM_THEMES,
} from "../lib/themeBundle";
import type { AvatarState, ThemeBundle } from "../lib/themeBundle";
import { DEFAULT_BACKGROUND_MODE, isBuiltinTheme, isBundledBuiltinTheme } from "../lib/themeBundleCore";
import {
  DEFAULT_DISPLAY_THEME,
  DEFAULT_THEME_SET,
  MIN_SCHEDULE_ENTRIES,
  themeScheduleProblem,
} from "../lib/themeSchedule";
import {
  BUILTIN_THEME_SETS,
  DEFAULT_THEME_SCHEDULE,
  MAX_CUSTOM_THEME_SETS,
  availableThemeSets,
  canonicalThemeSet,
  themeSetProblem,
  type ThemeSet,
  type ThemeSetItem,
} from "../lib/themeSets";
import { TERMINAL_TASK_STATUSES } from "../lib/taskStatus";

// The always-present server-self machine id (mirrors the server seed):
// the warden for the host running the server itself — listed FIRST, is_self, NOT
// deletable, in-place Install.
const MOCK_SERVER_SELF_ID = "m-server-self";

// 🔴 THE ONE PLACE IN THE FRONTEND TREE THAT COMPOSES THIS STRING, and it is
// here because this file IS the stand-in server (T-139). The real station
// composes terminal_attach_command from its own [server].namespace; the mock
// has no namespace, so it models the main instance. Nothing under
// src/components or src/lib may do this — there the whole point is that the
// command arrives finished. The frontend guard test names this function as the
// single exception.
function mockTerminalAttachCommand(agentID: string): string {
  return `tmux -L officraft attach -t member-${agentID.toLowerCase()}`;
}

// ── Fixture: out-of-box Mira, in WIRE shape (mirrors what /api/members returns).
// Offline, never online (last_alive 0 → honest "尚未上線"), no telemetry.
const MOCK_WIRE_MEMBERS: WireMember[] = [
  // The server-self warden — the host running the officraft server itself. It
  // ALWAYS exists (mirrors the backend seed), surfaces FIRST in the machine panel
  // (is_self=true via listMachines), and is NOT deletable. Offline until it reports.
  {
    id: MOCK_SERVER_SELF_ID,
    terminal_attach_command: mockTerminalAttachCommand(MOCK_SERVER_SELF_ID),
    name: "This server",
    kind: "warden",
    role_key: "",
    role_name: "",
    runtime: "claude",
    model: "",
    actual_model: "",
    actual_runtime: "",
    actual_effort: "",
    activity: null,
    actual_machine: "",
    runtime_login_warnings: [],
    model_call_warnings: [],
    model_call_last_success_ts: 0,
    refocus_op: "",
    refocus_deadline: 0,
    effort: "medium",
    desired_state: "offline",
    desired_machine_id: MOCK_SERVER_SELF_ID,
    machine: "", // OBSERVED position: offline → nothing observed → honest "—"
    presence: "offline",
    refocus_since: 0,
    last_op: "",
    last_op_ok: null,
    last_op_log: "",
    last_op_reason: "",
    last_op_at: 0,
    forced_stop_at: 0,
    forced_stop_live: false,
    roster_status: "active",
    owner_id: "",
    unread_count: 0,
    schema_version: 2,
  },
  {
    id: "mira",
    terminal_attach_command: mockTerminalAttachCommand("mira"),
    name: "Mira",
    kind: "staff", // mirror the real seed (dbseed.go: Mira kind=KindStaff)
    role_key: "assistant",
    role_name: "",
    runtime: "claude",
    model: "claude-sonnet-4.5",
    actual_model: "",
    actual_runtime: "",
    actual_effort: "",
    activity: null,
    actual_machine: "",
    runtime_login_warnings: [],
    model_call_warnings: [],
    model_call_last_success_ts: 0,
    refocus_op: "",
    refocus_deadline: 0,
    effort: "medium",
    desired_state: "offline",
    // `desired_machine_id` carries the machine BINDING id (the machine_id an activate
    // binds to; the server renamed the activate field host → machine_id). We bind Mira
    // to the seed warden's id below so the machine picker can default to her
    // currently-bound machine (shown disabled/offline until that warden reports).
    desired_machine_id: "warden-mbp5",
    machine: "", // OBSERVED position: offline → nothing observed → honest "—"
    presence: "offline",
    refocus_since: 0,
    last_op: "",
    last_op_ok: null,
    last_op_log: "",
    last_op_reason: "",
    last_op_at: 0,
    forced_stop_at: 0,
    forced_stop_live: false,
    roster_status: "active",
    owner_id: "",
    unread_count: 0,
    schema_version: 2,
  },
  // A warden member bound to mbp5 (kind="warden") — the machine-layer telemetry
  // daemon that runs ON the host. It is filtered out of the office roster and the
  // "AI 會話" list (warden≠LLM), but it is what a machine-row TEARDOWN targets:
  // the monitoring machine DTO carries no member_id, so a teardown resolves the
  // warden member for that host (kind==="warden" + desired_machine_id===machine) and DELETEs by
  // its id. Offline / never-online — no fabricated telemetry.
  {
    id: "warden-mbp5",
    terminal_attach_command: mockTerminalAttachCommand("warden-mbp5"),
    name: "Warden · mbp5",
    kind: "warden",
    role_key: "assistant",
    role_name: "",
    runtime: "claude",
    model: "",
    actual_model: "",
    actual_runtime: "",
    actual_effort: "",
    activity: null,
    actual_machine: "",
    runtime_login_warnings: [],
    model_call_warnings: [],
    model_call_last_success_ts: 0,
    refocus_op: "",
    refocus_deadline: 0,
    effort: "medium",
    desired_state: "offline",
    desired_machine_id: "mbp5",
    machine: "", // OBSERVED position: offline → nothing observed → honest "—"
    presence: "offline",
    refocus_since: 0,
    last_op: "",
    last_op_ok: null,
    last_op_log: "",
    last_op_reason: "",
    last_op_at: 0,
    forced_stop_at: 0,
    forced_stop_live: false,
    roster_status: "active",
    owner_id: "",
    unread_count: 0,
    schema_version: 2,
  },
  // A LIVE outsource worker, carried in the roster fixture because the roster
  // ENDPOINT carries one: GET /api/members answers over the WHOLE member table,
  // contractors included (the P7 convergence; since T-14 項目 6 that is the only
  // roster query there is — `dal.ListMembers`, with no kind clause), so a
  // cockpit that runs against a mock with no `ow-` row is running against a
  // roster the server never serves.
  //
  // 🔴 WHAT ITS ABSENCE COST (T-26): the roster hands an `ow-` id to the
  // held-id mirror, a chat delta naming that one id takes the per-item fast
  // path, and GET /api/members/{ow-} answered 404 until 2026-08-28 — one
  // guaranteed failed request plus a whole-roster refetch on every contractor
  // chat line. The offline mock could not reproduce ANY of that, so the whole
  // path was invisible to every frontend test. The item door is open now, and
  // this row is what keeps a future re-narrowing from being silent here.
  //
  // The office roster, the task assignee picker and the reassign dialog all
  // filter `kind === "staff"`, so this row changes no panel — it changes
  // what the DATA looks like, which is the point.
  {
    id: "ow-7d8ad859dd9b",
    terminal_attach_command: mockTerminalAttachCommand("ow-7d8ad859dd9b"),
    name: "O-179", // a worker reads by its codename, never a personal name
    kind: "outsource",
    role_key: "", // contractors carry no role — their duty is the bound task
    role_name: "",
    runtime: "claude",
    model: "claude-sonnet-4.5",
    actual_model: "",
    actual_runtime: "",
    actual_effort: "",
    activity: null,
    actual_machine: "",
    runtime_login_warnings: [],
    model_call_warnings: [],
    model_call_last_success_ts: 0,
    refocus_op: "",
    refocus_deadline: 0,
    effort: "medium",
    desired_state: "online",
    desired_machine_id: "warden-mbp5",
    machine: "warden-mbp5",
    presence: "online",
    refocus_since: 0,
    last_op: "",
    last_op_ok: null,
    last_op_log: "",
    last_op_reason: "",
    last_op_at: 0,
    forced_stop_at: 0,
    forced_stop_live: false,
    roster_status: "active",
    owner_id: "",
    unread_count: 0,
    schema_version: 2,
  },
];

// ── Fixture: per-machine binary-freshness verdicts (bin_status). Mirrors the
// server comparing warden-heartbeat fingerprints against its embedded
// prebuilts: the seed remote warden last reported OLD fingerprints before it
// went offline (→ "stale"); server-self never reported any (→ absent = honest
// null "—"). Nothing on the client converges this any more: the one-click
// upgrade affordance is gone, and a machine self-updates on its own.
const mockBinStatus = new Map<string, "current" | "stale">([
  ["warden-mbp5", "stale"],
]);

// ── Fixture: per-machine reported launchd shape (warden_shape). Unlike
// bin_status this is REPORTED, not computed, so the mock stores what a warden
// said rather than deriving it: server-self runs the cutover build and reports
// "anchor"; the seed remote warden is on an old build that says nothing at all
// (→ absent, which is the "not reported" face — NOT "unknown"). Display-only,
// nothing mutates it, so no __resetMock entry.
const mockWardenShape = new Map<string, "anchor" | "legacy" | "unknown">([
  [MOCK_SERVER_SELF_ID, "anchor"],
]);

// ── Fixture: per-machine cutover-effect verdict (cutover_effect). Reported like
// the shape above, and deliberately NOT derived from it — the pair being able to
// disagree ("anchor" + "not_effective") is the whole reason the second field
// exists, and it is the state the incident actually had. server-self therefore
// carries that pair; the seed remote warden reports nothing (→ absent).
const mockCutoverEffect = new Map<
  string,
  "effective" | "not_effective" | "unproven"
>([[MOCK_SERVER_SELF_ID, "not_effective"]]);

// ── Fixture: per-machine claude CLI probe columns (T-97ee). Mirrors the
// server synthesizing the warden heartbeat's `claude` probe into the machine
// registry rows: the seed remote warden last probed a version (→ the claude
// column's populated face); server-self never probed (→ absent = honest
// all-null, the column shows "—"). Display-only — nothing mutates it, so no
// __resetMock entry.
const mockClaudeInfo = new Map<
  string,
  {
    version: string | null;
    cred_source: "file" | "keychain" | "both" | "none";
    sub_readable: boolean;
  }
>([
  [
    "warden-mbp5",
    { version: "2.1.211", cred_source: "keychain", sub_readable: false },
  ],
]);


// ── Fixture: monitoring telemetry, in WIRE shape (mirrors /api/monitoring).
// HONEST: one real session (Mira, offline) + one real machine (mbp5, 1 agent);
// EVERY telemetry field is null (context/cost/tokens/hardware) and accounts is
// empty — NOT the mockup's illustrative numbers ($13.93 / 18.4% / 28% / …).
// The mock always constructs and mutates ALL THREE sections; the wire type marks
// them optional (defaulted-empty on the BE), so we pin the mock's internal
// fixture to a fully-populated shape. This keeps the mock mutations
// (patchAccount / rename / delete) type-safe without `!` at every use site.
type MockMonitoring = Required<WireMonitoring>;

// Sizes are a real station's `du -sk` readings (KiB), so the panel shows
// proportions an owner would actually see.
function mockServerSelfDiskUsage(): WireMachineDiskUsage {
  const kib = (n: number) => n * 1024;
  const now = Math.floor(Date.now() / 1000);
  const cat = (key: string, bytes: number) => ({ key, parent_key: null, bytes, in_root: true });
  return {
    measured_at: now - 12 * 60,
    total_bytes: kib(23980392),
    database_measured_at: now - 5 * 60,
    categories: [
      cat("database", kib(1462748)),
      cat("backups", kib(13679296)),
      cat("workspaces", kib(4192256)),
      cat("logs", kib(360532)),
      cat("old_version_backups", kib(4199656)),
      cat("other", kib(85904)),
    ],
    members: [
      { member_id: "mira", name: "Mira", roster_status: "active", workspace_bytes: kib(1600000) },
      { member_id: "ow-7d8ad859dd9b", name: "O-179", roster_status: "active", workspace_bytes: kib(1000000) },
      { member_id: "ow-2f0c1a9e44b1", name: "O-151", roster_status: "removed", workspace_bytes: kib(700000) },
      { member_id: "ow-91c4e2b07a3d", name: null, roster_status: "unknown", workspace_bytes: kib(400000) },
      { member_id: "ow-5be03d7a10c2", name: "O-163", roster_status: "removed", workspace_bytes: kib(250000) },
      { member_id: "ow-0a6e1f3c9d27", name: "O-170", roster_status: "removed", workspace_bytes: kib(142256) },
      { member_id: "ow-c3d2b1a09f88", name: "O-172", roster_status: "removed", workspace_bytes: kib(100000) },
    ],
    disk_free_bytes: 412316860416,
    disk_total_bytes: 1000240963584,
  };
}
const MOCK_WIRE_MONITORING: MockMonitoring = {
  sessions: [
    {
      id: "mira",
      name: "Mira",
      role: "assistant",
      runtime: "claude",
      // honest-empty, for the SAME reason as effort/account below: this column
      // serves the REPORTED model (the roster row's actual_model) for staff and
      // outsource rows alike, and mock Mira has reported nothing. It used to
      // carry "claude-sonnet-4.5" here while her member row's actual_model was
      // "" — that is the configured value, which the server no longer falls back
      // to for either kind, so leaving it would make the mock the only place the
      // old two-meanings-per-column behaviour still existed.
      model: "",
      effort: "", // honest-empty — mock Mira has no telemetry
      machine: "mbp5",
      account: "", // honest-empty — mock Mira has no telemetry
      presence: "offline",
      context_pct: null,
      cost: null,
      banked_cost: null,
      tokens: null,
    },
  ],
  machines: [
    {
      machine: "mbp5",
      display_name: "mbp5", // BE fallback = id; owner may rename inline
      agents: 1,
      accounts: [],
      cpu_pct: null,
      ram_pct: null,
      battery_pct: null,
      ac_power: null,
      disk_usage: null,
    },
    {
      machine: MOCK_SERVER_SELF_ID,
      display_name: MOCK_SERVER_SELF_ID,
      agents: 0,
      accounts: [],
      cpu_pct: null,
      ram_pct: null,
      battery_pct: null,
      ac_power: null,
      disk_usage: mockServerSelfDiskUsage(),
    },
  ],
  // One demo account so the AccountCard renders in the mock (lets the owner
  // exercise inline-rename). HONEST: cost/window telemetry stays null — a real
  // value needs the warden telemetry slice; this fixture is display-only.
  accounts: [
    {
      account: "acct-demo",
      // HONEST: acct-demo reports no telemetry, so there is no reporter label —
      // the detail modal must render its email/org rows as "—", never invent.
      account_label: null,
      display_name: "acct-demo", // BE fallback = id; owner may rename inline
      machine: "mbp5",
      cost: null,
      five_hour: null,
      seven_day: null,
      limit_reached: null,
    },
  ],
};

// ── Fixture: build identity, in WIRE shape (mirrors /api/version).
// HONEST (VersionDTO contract): `version` stays "0.0.0" (no stable release yet);
// the UI composes its unified label v<yymmdd>-<hhmm>-<shortsha> from git_sha +
// git_time (T-e9d1 round 3 — this fixture renders v260704-0854-f6f5e1c), so both
// fields must stay REAL and parity with the Go wire. `update_available` is static
// false — the running build IS the latest ("已是最新版", so latest_version null /
// no phantom newer version), confirmed by a check that succeeded
// (update_checked_ok_at present; absent would read 尚未確認最新版本). These are
// the running build's REAL identity (git HEAD f6f5e1c, committed 2026-07-04) —
// NOT the mockup's v1.2.0.
const MOCK_WIRE_VERSION: WireVersion = {
  version: "0.0.0",
  git_sha: "f6f5e1c",
  git_time: "2026-07-04T08:54:28+08:00",
  catalog_hash: "mock",
  update_available: false,
  latest_version: null,
  update_checked_ok_at: "2026-07-04T01:00:00Z",
};

// ── Fixture: backup health, in WIRE shape (T-da06). The mock world's scheduled
// backup is HEALTHY and recent — the cockpit's default demo state is a studio
// that HAS a retreat point. Deliberately a wire-shaped literal run through the
// same `toBackupHealth` mapper as http: mock and http can then never disagree
// about how a wire value is read.
const MOCK_WIRE_BACKUP_HEALTH: WireBackupHealth = {
  status: "healthy",
  code: "",
  // A healthy server sends an EMPTY detail (it has no failure to explain) and
  // a window of backupStaleFactor(2) x the backup_interval_secs setting.
  // getBackupHealth replaces both numbers with the ones the mock settings
  // imply, as the server reports the live setting. Inventing other numbers
  // would make the mock world teach a shape production cannot produce — the
  // mock exists to be indistinguishable, not decorative.
  detail: "",
  newest_backup_ts: 1785600000,
  newest_backup_age_secs: 720,
  stale_after_secs: 172800,
  backup_interval_secs: 86400,
  next_scheduled_backup_ts: null,
  backup_pools: [
    {
      pool: "routine",
      backup_count: 2,
      oldest_backup_ts: 1785513600,
      backups: [
        {
          backup_ts: 1785600000,
          backup_type: "scheduled",
          server_git_sha: "f6f5e1c",
        },
        {
          backup_ts: 1785513600,
          backup_type: "manual",
          server_git_sha: "a34cd01",
        },
      ],
    },
    {
      pool: "premigration",
      backup_count: 2,
      oldest_backup_ts: 1785254400,
      backups: [
        {
          backup_ts: 1785600000,
          backup_type: "premigration",
          server_git_sha: "f6f5e1c",
        },
        { backup_ts: 1785254400, backup_type: "premigration", server_git_sha: null },
      ],
    },
  ],
  since_ts: null,
  checked_ts: 1785600720,
};

// ── Fixture: role-journal seeds, in WIRE shape (mirrors the folded GETs).
// is_default=true → the response IS the seed (UI labels it "預設"). The text is
// the REAL seed content (imported verbatim), never the mockup's illustrative
// copy. owner_id mirrors the out-of-box owner.

// /api/global-context now carries ONLY the 使用者自訂 (user-custom) ADDITIVE
// block of the 3-block boot context (global-context-3block-restructure) — its
// seed is EMPTY (never written → text=""/is_default=true, mirrors
// fold_user_context). The system-interaction text is NOT served here anymore:
// it is its own document behind /api/system-interaction. "Not served here" is
// not "not editable" — it has been owner-editable since T-791e.
const MOCK_WIRE_USER_CONTEXT_EMPTY: WireGlobalContext = {
  text: "",
  owner_id: MOCK_OWNER_ID,
  schema_version: 3,
  is_default: true,
};

const MOCK_WIRE_ROLES_SEED: WireRoleDef[] = [
  {
    key: "assistant",
    // The seed role name is "Assistant" (the server seed roster) — the honest
    // DTO.name. (The office roster shows the i18n label 助理; the role-journal
    // surfaces the real doc name.)
    name: "Assistant",
    definition_md: SEED_ROLE_ASSISTANT_MD,
    // T-ae38 Duty budget. Spelled out rather than via docSizeFields because
    // this literal is evaluated at MODULE LOAD, before `mockServerSettings`
    // exists — and `foldRole` re-derives both numbers from the live setting on
    // every read anyway, so these two are only here to satisfy the wire type.
    //
    // The structural exemption stands, but it has NO instance today: a factory
    // doc is something no cap can catch (reset_role folds back to the file
    // seed, a path with no cap check on it), yet the shipped Duty seed sits far
    // BELOW the default cap, so the mock shows the same within-budget reading a
    // fresh install shows.
    // ⚠️ This block used to say the seed was deliberately OVER the 1000-char
    // default. That was retired with the oversized seed (T-e1e3, then T-795e
    // replaced it again) and this copy was missed — the server-side copies of
    // the same paragraph (domain.go, api_doc_caps_tae38_test.go, server
    // AGENTS.md) were all corrected then. Deliberately no rune count here: read
    // seeds/role_def_assistant.md if you need its size.
    size_chars: [...SEED_ROLE_ASSISTANT_MD].length,
    cap_chars: DOC_CAP_CHARS_DEFAULTS.duty,
    owner_id: MOCK_OWNER_ID,
    schema_version: 2,
    is_default: true,
    is_seed: true, // out-of-box seed role — resettable, NOT deletable
  },
];

// Mutable in-memory state, seeded from the fixture (structuredClone so mutations
// like activate/patch don't bleed into the frozen seed).
let wireMembers: WireMember[] = structuredClone(MOCK_WIRE_MEMBERS);

// Mutable monitoring state so inline-rename (patchAccount/patchMachine) persists
// across getMonitoring calls (the frozen fixture stays untouched).
let wireMonitoring: MockMonitoring = structuredClone(MOCK_WIRE_MONITORING);

// Role-journal OVERLAY state (§6.2: owner overlay ⊕ seed). Each entry, when
// present, is the owner's self-contained edit; absent → the folded read falls
// back to the seed (is_default=true). Reset deletes the overlay (idempotent).
// For the user-custom block the "seed" is the EMPTY block above.
let globalContextOverlay: WireGlobalContext | null = null;

// ── the three boot-context blocks (T-791e) ─────────────────────────────────
// Three INDEPENDENT overlay streams, keyed "<kind>/<key>" — the same slot
// spelling the history uses, so one document never reaches another's storage.
// Absent overlay = the block is following its factory seed (is_default=true).
//
// 🔴 `boot_sequence/claude` and `boot_sequence/codex` are two DOCUMENTS, not
// two renderings of one. Only the codex one hands control back to the sidecar,
// so their steps are numbered one apart, and there is deliberately no shared cell
// here for anything to fall back into: a lookup miss on one key resolves to that
// key's OWN seed, never to the other's text.
const BOOT_DOC_SEEDS: Record<string, string> = {
  "system_interaction/global": SEED_SYSTEM_INTERACTION_MD.trim(),
  // The English default; bootDocSeed swaps in the Chinese one for "zh".
  "user_language/global": SEED_USER_LANGUAGE_EN_MD.trim(),
  "term_glossary/global": SEED_TERM_GLOSSARY_MD.trim(),
  "boot_sequence/claude": SEED_BOOT_SEQUENCE_MD.trim(),
  "boot_sequence/codex": SEED_BOOT_SEQUENCE_CODEX_MD.trim(),
  // T-c9c0 — a singleton keyed "global", like system_interaction.
  "offboard/global": SEED_OFFBOARD_MD.trim(),
  // T-3201 — the six lifecycle procedures, every one a singleton keyed
  // "global".
  "accelerated_stop/global": SEED_ACCELERATED_STOP_MD.trim(),
  "task_closeout/global": SEED_TASK_CLOSEOUT_MD.trim(),
  "task_reassign_predecessor/global": SEED_TASK_REASSIGN_PREDECESSOR_MD.trim(),
  "task_takeover_with_predecessor/global":
    SEED_TASK_TAKEOVER_WITH_PREDECESSOR_MD.trim(),
  "task_unblocked/global": SEED_TASK_UNBLOCKED_MD.trim(),
  "task_ready_for_done/global": SEED_TASK_READY_FOR_DONE_MD.trim(),
};

/** The documents the server serves, as "<kind>/<key>", in its registry order
 * (generated from bootDocRegistry). The seed table above only supplies text:
 * an address it has no seed for would 404 here as it would nowhere else. */
const SERVED_BOOT_DOCS: readonly string[] = BOOT_DOCS.flatMap((doc) =>
  doc.keys.map((key) => `${doc.kind}/${key}`)
);

/** The documents the server SHOWS but refuses every write to — its registry's
 * ReadOnly, so demo mode cannot validate a screen the real server refuses. */
const SHIPPED_BOOT_DOC_READ_ONLY: ReadonlySet<string> = new Set(
  BOOT_DOCS.filter((doc) => doc.readOnly).flatMap((doc) =>
    doc.keys.map((key) => `${doc.kind}/${key}`)
  )
);
let BOOT_DOC_READ_ONLY: ReadonlySet<string> = SHIPPED_BOOT_DOC_READ_ONLY;

/** Writable with developer mode off, like 使用者自訂 (bootDocRegistry's
 * NoDeveloperModeLock). */
const BOOT_DOC_UNLOCKED: ReadonlySet<string> = new Set(["user_language/global"]);

/** TEST-ONLY: replace the read-only set for one test, so a test can drive the
 * read-only rendering on a document of its choosing. Reset to the shipped set
 * by __resetMock, so a test that forgets to clean up cannot leak into the next
 * one. */
export function __setBootDocReadOnly(keys: readonly string[]): void {
  BOOT_DOC_READ_ONLY = new Set(keys);
}

/** The server's own name for a document, as its refusals spell it
 * (bootDocRegistry's DocName). The listing carries it, so a caller reading a
 * rejection and a caller reading the listing see the same words. */
const BOOT_DOC_NAMES: Record<string, string> = {
  "system_interaction/global": "system interaction block",
  "user_language/global": "User Language document",
  "term_glossary/global": "Term glossary",
  "boot_sequence/claude": "boot steps (claude)",
  "boot_sequence/codex": "boot steps (codex)",
  "offboard/global": "Stop document",
  "accelerated_stop/global": "accelerated stop sequence",
  "task_closeout/global": "task close-out procedure",
  "task_reassign_predecessor/global":
    "task reassignment document (to the predecessor)",
  "task_takeover_with_predecessor/global":
    "task reassignment document (to the successor)",
  "task_unblocked/global": "dependency-released notice",
  "task_ready_for_done/global": "ready-for-done notice",
};
const bootDocOverlays = new Map<string, string>();

/** The SSE topic a boot-block write fans. `global_context`, NOT a topic named
 * after the block: spec/sse.md §3.1 is a CLOSED set and the server drops
 * anything outside it at the publish seam, so an invented topic would fan
 * nothing while looking entirely correct here. Kept in step with TOPIC_OF in
 * hooks/useDocumentHistory.ts — the mock fanning a different topic than the
 * hook listens on is the one way this stays silent under test too. */
const BOOT_DOC_TOPIC = "global_context";

/** The seed text for one block, or null when (kind, key) names no such
 * document — which is what makes an unknown runtime key a 404 rather than a
 * silently empty page. */
function bootDocSeed(kind: BootDocKind, key: string): string | null {
  if (
    `${kind}/${key}` === "user_language/global" &&
    mockServerSettings.display_language === "zh"
  ) {
    return SEED_USER_LANGUAGE_ZH_MD.trim();
  }
  if (!SERVED_BOOT_DOCS.includes(`${kind}/${key}`)) return null;
  return BOOT_DOC_SEEDS[`${kind}/${key}`] ?? null;
}

/** True when a write of `text` returns the document to its default: the User
 * Language document's default follows display_language, so either shipped
 * default counts (the server's bootDocRowFor). */
function isUserLanguageDefaultText(kind: string, key: string, text: string): boolean {
  if (`${kind}/${key}` !== "user_language/global") return false;
  const trimmed = text.trim();
  return (
    trimmed === SEED_USER_LANGUAGE_ZH_MD.trim() ||
    trimmed === SEED_USER_LANGUAGE_EN_MD.trim()
  );
}

function foldBootDoc(kind: BootDocKind, key: string): WireBootDoc {
  const seed = bootDocSeed(kind, key);
  if (seed === null) {
    throw mockApiError(
      `http 404 for GET /api/boot-docs/${kind}/${key}`,
      404,
      `boot document '${kind}/${key}' does not exist`
    );
  }
  const overlay = bootDocOverlays.get(`${kind}/${key}`);
  const text = overlay ?? seed;
  // The two halves the READ face names (T-3201). The mock splits because it is
  // standing in for the server here; the cockpit never does — it is handed
  // these. A stored text with no marker is all body, the same lenient reading
  // the server's bootDocBodyOf takes.
  const { head, body, split } = docSplitHeadBody(text);
  return {
    kind,
    key,
    text,
    read_only_head: split ? head : "",
    body: split ? body : text,
    owner_id: MOCK_OWNER_ID,
    schema_version: 3,
    size_chars: [...text].length,
    // The LIVE setting, not the shipped default: the server enforces this
    // read's `cap_chars` against `doc.cap_chars.<kind>`, so a mock pinned to
    // the default would keep answering 150000/37500 after the owner moved the
    // knob — and the page sizes its edits against exactly this number.
    cap_chars: bootDocCap(kind),
    is_default: overlay === undefined,
    // Every one of the ten ships a seed, so the 還原出廠版 path is always
    // real here. The field is still reported rather than hardcoded true at the
    // call site: it is the flag the cockpit gates that affordance on, and a
    // block added later without a seed must be able to say so.
    has_seed: true,
    read_only: BOOT_DOC_READ_ONLY.has(`${kind}/${key}`),
    developer_mode_required:
      !BOOT_DOC_READ_ONLY.has(`${kind}/${key}`) &&
      !BOOT_DOC_UNLOCKED.has(`${kind}/${key}`) &&
      !mockServerSettings.developer_mode,
  };
}

/** Which cap judges this document — the LIVE setting where the server reads
 * one, and `taskEventCapCharsDefault` for the four task events, which is a
 * constant on the server too. 加速停止 shares 〈停止〉's setting, mirroring the
 * registry row that calls `offboardCap()` for both. */
function bootDocCap(kind: BootDocKind): number {
  switch (kind) {
    case "system_interaction":
      return mockServerSettings.doc_cap_chars_system_interaction;
    case "boot_sequence":
      return mockServerSettings.doc_cap_chars_boot_sequence;
    case "offboard":
    case "accelerated_stop":
      return mockServerSettings.doc_cap_chars_offboard;
    case "task_closeout":
    case "task_reassign_predecessor":
    case "task_takeover_with_predecessor":
    case "task_unblocked":
    case "task_ready_for_done":
      return TASK_EVENT_CAP_CHARS_DEFAULT;
    case "user_language":
    case "term_glossary":
      return BOOT_DOC_CAP_CHARS_DEFAULTS.user_language;
  }
}

/** The 405 both write faces answer for a read-only document. `suffix` is the
 * route tail so the thrown message names the call that was refused. */
function refuseReadOnlyBootDoc(
  kind: BootDocKind,
  key: string,
  suffix: string
): void {
  if (!BOOT_DOC_READ_ONLY.has(`${kind}/${key}`)) return;
  throw mockApiError(
    `http 405 for POST /api/boot-docs/${kind}/${key}${suffix}`,
    405,
    `the ${BOOT_DOC_NAMES[`${kind}/${key}`] ?? kind} is a read-only document — ` +
      "it is shown so you can see what agents are told, but no caller may edit " +
      "it and there is no version of it other than the shipped one; nothing was written"
  );
}

/** The 409 every boot-document write face answers while developer mode is off. */
function refuseLockedBootDoc(kind: string, key: string, call: string): void {
  if (mockServerSettings.developer_mode) return;
  if (!SERVED_BOOT_DOCS.includes(`${kind}/${key}`)) return;
  if (BOOT_DOC_UNLOCKED.has(`${kind}/${key}`)) return;
  throw mockApiError(
    `http 409 for ${call}`,
    409,
    `the ${BOOT_DOC_NAMES[`${kind}/${key}`] ?? kind} is locked while developer mode is off — ` +
      "turn on developer mode in system settings first; nothing was written"
  );
}

/** The (kind, key) pairs this mock serves — the server's registry.
 *
 * 🔴 EXPORTED FOR ONE TEST, not for the cockpit (T-3201). `GET /api/boot-docs`
 * is gone: which documents exist is the frozen spec's `BootDocKind` enum and
 * the server's registry, and the cockpit's row table is indexed by them.
 * api/mock.boot-doc-registry.test.ts is the only caller. */
export function __mockBootDocAddresses(): { kind: BootDocKind; key: string }[] {
  return SERVED_BOOT_DOCS.map((slot) => {
    const cut = slot.lastIndexOf("/");
    return {
      kind: slot.slice(0, cut) as BootDocKind,
      key: slot.slice(cut + 1),
    };
  });
}
const roleOverlays = new Map<string, WireRoleDef>();
// Owner-created CUSTOM roles (M2-2): a wire doc per minted key (is_seed=false).
// Distinct from roleOverlays (edits over a seed) — a custom role IS its doc.
const customRoles = new Map<string, WireRoleDef>();

// Mirrors the server name pool (server/ocserverd/domain.go; M2 隨機成員名 mock parity):
// the server-side pool a no-name role create draws the founding member's name
// from. Never "Mira" (the seed identity stays unmistakable).
const MOCK_MEMBER_NAME_POOL = [
  "Nova", "Kai", "Ravi", "Luna", "Iris", "Milo", "Zara", "Theo",
  "Aria", "Ezra", "Vera", "Nico", "Suki", "Remy", "Isla", "Otis",
  "Faye", "Juno", "Cleo", "Enzo", "Mika", "Wren", "Lyra", "Dax",
] as const;

/** Pick a fresh pool name, excluding every current roster name (case-
 * insensitive) — mock parity with the server name picker (domain.go). Exhausted
 * pool falls back to a numeric-suffix candidate, always returning fresh. */
function pickMockMemberName(): string {
  const taken = new Set(wireMembers.map((m) => m.name.trim().toLowerCase()));
  const available = MOCK_MEMBER_NAME_POOL.filter(
    (n) => !taken.has(n.toLowerCase())
  );
  if (available.length > 0) {
    return available[Math.floor(Math.random() * available.length)];
  }
  for (;;) {
    const base =
      MOCK_MEMBER_NAME_POOL[
        Math.floor(Math.random() * MOCK_MEMBER_NAME_POOL.length)
      ];
    const candidate = `${base}-${2 + Math.floor(Math.random() * 998)}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}
// Mirrors the server custom-role template (server/ocserverd/domain.go
// CustomRoleTemplateMD, byte for byte; the two-section "To fill in" scaffold a
// fresh custom role starts from).
const CUSTOM_ROLE_TEMPLATE_MD = `# Duty

## Who you are

(To fill in: this role's identity and position — in one or two sentences, say "who you are", where you stand in the office, and from what point of view you speak to the owner and the other members.)

## What you do

(To fill in: this role's duties and way of working — what it is responsible for, how it works, what its output looks like, how it works with the owner and the other members, and what is not its business.)
`;
// Insight OVERLAY (T-3809), keyed by the BARE `role_key`. An absent entry folds
// against INSIGHT_SEEDS below (T-e1e3).
const insightOverlays = new Map<string, WireInsight>();

// The PER-ROLE insight file seeds (T-e1e3) — the mock's mirror of the server's
// `seeds/insight_<roleKey>.md` lookup. 🔴 A MAP, not a single constant: one
// shared seed for every role would ship the assistant's judgement calls to
// every role out of the box.
// A role absent from this map has NO seed and folds to "" — that is the
// intended reading for every role but `assistant` today.
const INSIGHT_SEEDS: Record<string, string> = {
  assistant: SEED_INSIGHT_ASSISTANT_MD,
};

// In-memory chat log. HONEST HARD LINE: this stores ONLY messages the owner
// actually sends (postChat). The mock NEVER fabricates a reply from Mira (or any
// member) — an offline member does not answer, and real replies arrive
// asynchronously from a spawned agent over SSE. So after sending, the thread
// shows only the owner's own message. Fabricating an assistant reply here would
// be as dishonest as a fake lastSeen for a never-online member.
let chatLog: ChatMessage[] = [];
// Ids of the delete notices (the server's meta.delete_notice). The owner's
// thread reads send hide_delete_notices=true and the resume summary leaves them
// out by default, so every read the mock twins here hides them.
let mockDeleteNoticeIds = new Set<string>();
const notDeleteNotice = (m: ChatMessage) => !mockDeleteNoticeIds.has(m.id);
// The server keeps a reply's excerpt in the message's meta, which the mock's
// ChatMessage view does not carry; keyed by the REPLYING message's id.
let chatReplyExcerpts = new Map<string, string>();
// T-4e95: chat message ids used to be `mock-${Date.now()}` alone, and two posts
// inside the same millisecond therefore got the SAME id — reproduced, not
// theorised. That was survivable while nothing pointed AT a message; a reply
// names the quoted message by its id alone, so an ambiguous id makes
// the quote resolve to whichever row happens to be first (and collides React's
// keys besides). The real server mints `c-` + 12 random hex; this counter is the
// mock's cheapest way to keep the same promise — one id, one message.
//
// Deliberately NOT reset by __resetMock: a counter that restarted could hand a
// fresh message the id of one a test still holds a reference to, which is the
// very ambiguity it exists to remove.
let mockChatSeq = 0;

// In-memory read receipts, keyed `{reader}::{peer}` → the monotonic last-read
// watermark. Mirrors the BE chat_read table. In mock mode the OWNER marks its own
// messages read through markChatRead, and — since the mock never fabricates a
// member reply — a message the owner sends to a member is never marked read by
// that member at all. So the mock's "read ✓" is honest: it reflects only real
// recorded watermarks, never a fabricated peer read.
const chatReads = new Map<string, ChatReadReceipt>();

// In-memory reply cards (請示卡). HONEST HARD LINE (same as chatLog): the
// mock NEVER fabricates an agent's ask — a real card is opened by a live agent
// through the MCP tool, so out of the box this is empty (the page shows its
// honest ✓ empty state). Tests inject cards via __injectMockReplyCard to
// exercise the answer / re-answer seam.
let replyCards: ReplyCard[] = [];

// In-memory tasks (M3 任務卡) + live outsource workers + task manuals. SAME
// honest hard line as chatLog / replyCards: a real task is created by an agent
// through MCP, so tasks/workers start empty (the tasks page shows its honest
// 目前沒有任務 state); manuals start with only the built-in ones OffiCraft
// ships, and every other type is one somebody created. Tests inject via __injectMockTask /
// __injectMockOutsourceWorker / __injectMockTaskType to exercise the
// list / filter / terminate / priority / message / manual seams.
// 🔴 THE STORE HOLDS EACH ARTIFACT WHOLE, which is why the row type EXTENDS
// `TaskView` rather than being it. T-66 narrowed a task read to an id+label
// index and T-92 narrowed it again to a bare count, but a read shape is not
// what a store keeps: the server's store holds the full deliverable and its
// reads project from it (`get_task` → the count, `list_task_artifacts` → the
// full rows). A mock whose store held only the projection could not answer the
// second read at all — which is exactly how it came to `return []` and tell a
// reader 「還沒有產物」 about a task whose badge had just said N.
//
// ⚠️ THE COST OF EXTENDING RATHER THAN REPLACING: every read that spreads a
// store row has to peel `artifacts` off by hand, and TypeScript cannot catch a
// miss (excess-property checking does not apply to spreads). Both task reads
// destructure it out in their parameter list for that reason. A third reader
// that spreads a row must do the same.
export type MockTaskRow = TaskView & { artifacts?: TaskArtifactView[] };
let tasks: MockTaskRow[] = [];

// The retained PREVIOUS versions of a pinned deliverable (T-60), keyed by
// artifact id — the mock's stand-in for `task_artifact_history`. Nothing in the
// cockpit WRITES here (replace is the executing agent's MCP verb, not an owner
// action), so the only producer is __injectMockArtifactVersions; un-pinning an
// artifact drops its versions the way the server's transaction does.
let artifactVersions = new Map<string, TaskArtifactVersionView[]>();
let outsourceWorkers: OutsourceWorkerView[] = [];
// The owner's chat-list groups; none on a fresh station.
let chatGroups: ChatGroupView[] = [];
let chatGroupSeq = 0;
let chatSuggestedReplies = new Map<string, string[]>();
let taskManualSuggestedReplies = new Map<string, string[]>();
/** Server parity (hasChatSuggestedReplies): anyone on the roster but a warden. */
function hasChatSuggestedReplies(id: string): boolean {
  if (outsourceWorkers.some((w) => w.id === id && w.status !== "released")) return true;
  return wireMembers.some((m) => m.id === id && m.kind !== "warden" && m.roster_status !== "removed");
}
/** Server parity (belongsOnChatGroupTab): an active member of the tab's kind. */
function onChatGroupTab(id: string, tab: ChatGroupView["tab"]): boolean {
  if (tab === "outsource") return outsourceWorkers.some((w) => w.id === id && w.status !== "released");
  return wireMembers.some((m) => m.id === id && m.kind === "staff" && m.roster_status !== "removed");
}
/** Server parity (listChatGroups): members who left and types whose manual is
 * gone are left out of the answer. */
function readChatGroups(): ChatGroupView[] {
  const manuals = new Set(taskManuals.map((m) => m.typeKey));
  return chatGroups.map((g) => ({
    ...g,
    memberIds: g.memberIds.filter((id) => onChatGroupTab(id, g.tab)),
    taskTypeKeys: g.taskTypeKeys.filter((k) => manuals.has(k)),
  }));
}
/** What the mock STORES for a manual: the whole view MINUS the four size/cap
 * fields (T-100). They are DERIVED on every read, which is what the server
 * does — `newTaskManualDTO` measures the stored row with
 * `utf8.RuneCountInString` and asks the settings for the caps; it keeps no
 * counter. Storing them instead would let the mock hand back a size that the
 * last edit had already made false, and the readout that reads it is the one
 * thing that must not lie about how full the document is. */
type StoredTaskManual = Omit<
  TaskManualView,
  "sopMdChars" | "sopMdCapChars"
>;

// Names and purposes mirror the server's builtinTaskManuals. The seed order
// here does not matter: listing goes through
// `sortedTaskManuals`, which sorts the way the server's ListTaskManuals does.
const MOCK_TASK_MANUAL_SEEDS: readonly StoredTaskManual[] = [
  {
    typeKey: "builtin-remote-access",
    displayName: "Allow remote connections",
    purpose:
      "Help the Owner turn on or adjust remote connections so a phone or another computer can reach the console at an HTTPS URL — including turning it on for the first time, and later changing the forwarding method or the URL.",
    fields: [],
    sopMd: "# 開放遠端連線\n\n（mock 內建手冊）\n",
    assignee: { kind: "staff", memberId: "mira" },
    updatedTs: 0,
    isSeed: true,
    isDefault: true,
  },
  {
    typeKey: "builtin-disk-cleanup",
    displayName: "Clean up disk space",
    purpose: "Free disk space that OffiCraft uses on one machine by deleting data that is no longer needed.",
    fields: [{ name: "machine", required: true, isKey: true }],
    sopMd: "# 清理磁碟\n\n（mock 內建手冊）\n",
    assignee: { kind: "staff", memberId: "mira" },
    updatedTs: 0,
    isSeed: true,
    isDefault: true,
  },
  {
    typeKey: "builtin-role-design",
    displayName: "Create / edit role",
    purpose: "Create a new role, or adjust an existing role's Duty and Insight.",
    fields: [],
    sopMd: "# 角色基本定義\n\n（mock 內建手冊）\n",
    assignee: { kind: "staff", memberId: "mira" },
    updatedTs: 0,
    isSeed: true,
    isDefault: true,
  },
  {
    typeKey: "builtin-task-manual-design",
    displayName: "Create / edit task manual",
    purpose: "Create a new task manual, or adjust an existing task manual's content and assigned member.",
    fields: [{ name: "manual_name", required: true, isKey: true }],
    sopMd: "# 任務手冊基本定義\n\n（mock 內建手冊）\n",
    assignee: null,
    updatedTs: 0,
    isSeed: true,
    isDefault: true,
  },
  {
    typeKey: "builtin-lore-cleanup",
    displayName: "Tidy up lore",
    purpose: "Move the lore that members have collected for a scope (everyone, a member or a task manual) into the documents they always read, and retire what is no longer needed. One at a time: if a task of this kind is open, continue it instead of creating another.",
    fields: [],
    sopMd: "# 整理傳承\n\n（mock 內建手冊）\n",
    assignee: { kind: "staff", memberId: "mira" },
    updatedTs: 0,
    isSeed: true,
    isDefault: true,
  },
];

function taskManualSeed(typeKey: string): StoredTaskManual | undefined {
  return MOCK_TASK_MANUAL_SEEDS.find((m) => m.typeKey === typeKey);
}

let taskManuals: StoredTaskManual[] = structuredClone([...MOCK_TASK_MANUAL_SEEDS]);

/** SQLite's NOCASE: folds ASCII A-Z only; everything else compares by code
 * point (UTF-8 byte order), not by JS's UTF-16 code-unit order. */
function compareNoCase(a: string, b: string): number {
  const fold = (s: string) =>
    Array.from(s, (ch) => {
      const c = ch.codePointAt(0)!;
      return c >= 65 && c <= 90 ? c + 32 : c;
    });
  const x = fold(a);
  const y = fold(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) return x[i] - y[i];
  }
  return x.length - y.length;
}

/** The manuals in the server's list order — DAL.ListTaskManuals:
 * `ORDER BY (CASE WHEN display_name = '' THEN type_key ELSE display_name END)
 * COLLATE NOCASE, type_key`. Created and renamed manuals land where the server
 * would put them, not at the end of the store. */
function sortedTaskManuals(): StoredTaskManual[] {
  const sortName = (m: StoredTaskManual) => m.displayName || m.typeKey;
  return [...taskManuals].sort(
    (a, b) =>
      compareNoCase(sortName(a), sortName(b)) ||
      (a.typeKey < b.typeKey ? -1 : a.typeKey > b.typeKey ? 1 : 0),
  );
}

/** Stored manual → the shape the wire answers with, size and cap measured NOW.
 * The SOP is measured against its OWN cap, so mock mode cannot disagree with
 * the server about how much room is left — the exact disagreement
 * `docSizeFields` exists to prevent. */
function withManualSizes(m: StoredTaskManual): TaskManualView {
  const sop = docSizeFields(m.sopMd, "manualSop");
  return {
    ...m,
    sopMdChars: sop.size_chars,
    sopMdCapChars: sop.cap_chars,
  };
}

// Product-guide docs (設定 › 使用說明) — a representative fixture so mock-mode
// (dev screenshots / vitest) renders the same list→doc flow the real embed
// serves. NOT the authoritative content (that is docs/guide/, embedded
// server-side); real-SHAPED docs keep the mock honest about the shape.
//
// T-68f1 widened this from one link-free doc to three, because the shape the
// page must now handle is CROSS-DOC LINKS, and a single doc with no links can
// neither exercise nor regress them. The slugs mirror real embedded ones, the
// list is slug-sorted like listDocsFrom, and the link targets deliberately
// cover all four classes the renderer distinguishes:
//   • `interface.md` / `why.md`  — embedded → an in-app doc button
//   • `../dev/agent-env.md`      — a real repo path that is NOT shipped → the
//                                  literal-text fallback (the 404 that isn't)
//   • an https:// target         — the external anchor, unchanged
//   • `javascript:`              — the scheme that must never become clickable
//   • `interface.md` FROM interface — a link to the doc you are already on, so
//                                  the page's `next === slug` self-link guard
//                                  has a fixture with discriminating power
//                                  (before this, removing that guard left the
//                                  whole suite green — review3 §2.5)
// plus a `> [!NOTE]` alert AND a plain blockquote in the same doc, so both the
// marker-stripping and "an alert must not look like an ordinary quote" have a
// fixture (the latter is only decidable in a real browser — see the CT spec).
/** 傳承 fixture (T-33). Enough rows, and enough LENGTH, that the default
 * 25,000-character member budget is not trivially satisfied — a fixture whose
 * every row fits can never show a greyed-out row that cannot be read, so the
 * cockpit would be built against a case that never occurs.
 *
 * 🔴 THREE KINDS OF ROW, AND THE THIRD IS THE ONE PEOPLE WILL WANT TO DELETE.
 * Since the scopes collapsed to two (owner 2026-09-07, card rc-a43100fd0486
 * [0]) the live rows are `agent` (keyed by a member id — staff and outsource
 * alike) and `manual` (keyed by a type_key). L-6 is neither: it is an ORPHAN,
 * a row the server's migration deliberately left at the retired `role` value
 * because it could not determine which member it belonged to. The wire still
 * sends those, `toLoreEntry` maps them to "unknown", and the page must render
 * them — so the fixture carries one. Without it the "unknown" arm has no
 * fixture at all and could be deleted with the whole suite staying green.
 *
 * L-7 is an `everyone` (所有人) row (T-236). L-4 / L-5 / L-2 are the three
 * scope-menu cases: task-bound, outsource without a task, staff without one. */
const MOCK_LORE_SEEDS: readonly LoreEntryView[] = [
  {
    id: "L-1",
    seq: 1,
    scopeKind: "agent",
    scopeKey: "mira",
    taskTypeKey: "",
    scopeOptions: ["agent", "everyone"],
    title: "成功回應不代表資料完整",
    // 🔴 THE ONLY SEEDED BODY THAT IS MARKDOWN, AND IT IS SEEDED ON PURPOSE.
    // 傳承本體是 markdown 算繪的（T-33），而在這一筆之前六筆種子沒有任何一筆
    // 帶標記語法或換行 —— 所以 scripts/shots.mjs 拍出來的畫面**不會顯示**
    // markdown 有沒有在運作，看的人會把「純文字看起來正常」讀成「markdown 好了」。
    // 它同時夠長，能讓摺疊（只有本體會摺）在畫面上真的摺起來。
    body:
      "驗證外部整合時，**不能只以 request 成功作為驗收依據**，還要確認關鍵資料真的產生了。\n\n" +
      "常見的三種假綠燈：\n\n" +
      "- 對方回 `200`，但 body 裡的 `errors` 是非空陣列\n" +
      "- 寫入成功，但寫進了另一個租戶的表\n" +
      "- 非同步任務只回「已排入」，真正失敗發生在十分鐘後，沒有人在看\n\n" +
      "驗收條件要寫成「那一筆資料查得到」，而不是「那個呼叫沒有丟例外」。",
    authorId: "mira",
    sourceTaskId: "",
    state: "pinned",
    retireReason: "",
    effectiveTs: 1788600000,
    createdTs: 1788500000,
    updatedTs: 1788600000,
    loreType: "owner_decision",
  },
  {
    id: "L-2",
    seq: 2,
    scopeKind: "agent",
    scopeKey: "mira",
    taskTypeKey: "",
    scopeOptions: ["agent", "everyone"],
    title: "零命中的預設解讀是查法寫錯了",
    body: "掃描回空的時候先跑一次陽性對照，確認量具本身還會命中，再去解釋那個零。",
    authorId: "mira",
    sourceTaskId: "",
    state: "active",
    retireReason: "",
    effectiveTs: 1788400000,
    createdTs: 1788400000,
    updatedTs: 1788400000,
    loreType: "instruction_supplement",
  },
  {
    id: "L-3",
    seq: 3,
    scopeKind: "agent",
    scopeKey: "mira",
    taskTypeKey: "",
    scopeOptions: ["agent", "everyone"],
    title: "退出碼要落檔再讀",
    body: "cmd 後面接 echo 的話，回報的退出碼是那一行 echo 的，紅的會跑成綠的。",
    authorId: "m-gone",
    sourceTaskId: "",
    state: "retired",
    retireReason: "已經寫進 SOP，這一筆不再需要單獨佔一格。",
    retiredTs: 1788700000,
    effectiveTs: 1788300000,
    createdTs: 1788300000,
    updatedTs: 1788700000,
    loreType: "instruction_conflict",
  },
  {
    id: "L-4",
    seq: 4,
    scopeKind: "manual",
    scopeKey: "tm-mock",
    taskTypeKey: "tm-mock",
    scopeOptions: ["manual", "agent", "everyone"],
    title: "手冊傳承不進任何人的開機檔",
    body: "這一類條目只在讀那本手冊的時候拿得到，正職與外包一視同仁。",
    authorId: "mira",
    sourceTaskId: "T-1",
    state: "active",
    retireReason: "",
    effectiveTs: 1788450000,
    createdTs: 1788450000,
    updatedTs: 1788450000,
    loreType: "owner_preference",
  },
  // A SECOND member's rows, so that "keyed by a member id" has a fixture where
  // the two members are actually different people. L-1..L-3 are Mira's (staff);
  // this one is the outsource worker ow-7d8ad859dd9b's. Its author is that same
  // worker: member lore is written by the member it loads into. Two distinct
  // member keys under ONE scope kind is what gives the 屬於 filter something to
  // discriminate with — with only one member on file, a filter that ignored the
  // key entirely would look identical to one that honoured it. It has no source
  // task, yet its taskTypeKey is set: the server derives it from the task the
  // outsource author is bound to.
  {
    id: "L-5",
    seq: 5,
    scopeKind: "agent",
    scopeKey: "ow-7d8ad859dd9b",
    taskTypeKey: "tm-mock",
    scopeOptions: ["manual", "agent", "everyone"],
    title: "交接路徑要寫絕對路徑",
    body: "留給下一個人的路徑一律寫絕對路徑——對方在別的工作目錄下撲空，得到的訊息跟那一輪根本沒跑一模一樣。",
    authorId: "ow-7d8ad859dd9b",
    sourceTaskId: "",
    state: "active",
    retireReason: "",
    effectiveTs: 1788460000,
    createdTs: 1788460000,
    updatedTs: 1788460000,
    loreType: "other",
  },
  // 🔴 THE ORPHAN. On the wire this row's scope_kind is the retired literal
  // "role"; `toLoreEntry` maps every unrecognised kind to "unknown", which is
  // what it is stored as here because that is the only thing this type can
  // hold. It exists because the server's migration REFUSED to guess: this role
  // had no single active member under it, so rekeying it onto one would have
  // filed somebody's 傳承 under a stranger with no way to undo it. The page has
  // to show it — an orphan nobody can see is the same as a deleted one.
  {
    id: "L-6",
    seq: 6,
    scopeKind: "unknown",
    scopeKey: "r-legacy-orphan",
    taskTypeKey: "",
    scopeOptions: ["agent", "everyone"],
    title: "留下來的孤兒不是壞掉的資料",
    body: "這一筆原本掛在一個角色底下，而那個角色現在沒有唯一一位在職成員，所以搬遷沒有動它。它讀得到、改得動，等有人決定它屬於誰。",
    authorId: "m-gone",
    sourceTaskId: "",
    state: "active",
    retireReason: "",
    effectiveTs: 1788440000,
    createdTs: 1788440000,
    updatedTs: 1788440000,
    loreType: "other",
  },
  {
    id: "L-7",
    seq: 7,
    scopeKind: "everyone",
    scopeKey: "",
    taskTypeKey: "",
    scopeOptions: ["agent", "everyone"],
    title: "回報前先讀一次自己寫的東西",
    body: "送出前從頭讀一遍：錯字、漏掉的編號、貼錯的路徑，都是讀的人要多花一輪來回的地方。",
    authorId: "mira",
    sourceTaskId: "",
    state: "active",
    retireReason: "",
    effectiveTs: 1788470000,
    createdTs: 1788470000,
    updatedTs: 1788470000,
    loreType: "other",
  },
];

let mockLoreEntries: LoreEntryView[] = structuredClone([...MOCK_LORE_SEEDS]);

const LORE_TYPE_LIST =
  "instruction_conflict, instruction_supplement, owner_decision, owner_preference or other";
const LORE_TYPE_MISSING =
  "lore_type is required — nothing was written. Set it to the entry's type: " +
  "instruction_conflict (instruction conflict), instruction_supplement (instruction supplement), owner_decision (owner decision), " +
  "owner_preference (owner preference) or other. Put the type in lore_type, not as a prefix in the title.";

/** The FIXED display order (spec §6): 置頂 → 生效中 → 已失效, newest effective
 * first inside each group, `seq` as the tie-break so two entries sharing an
 * effective timestamp still order the same way on every read. It is not
 * configurable — the filter is. */
function mockLoreOrder(a: LoreEntryView, b: LoreEntryView): number {
  const rank = (s: LoreEntryView["state"]) =>
    s === "pinned" ? 0 : s === "active" ? 1 : 2;
  if (rank(a.state) !== rank(b.state)) return rank(a.state) - rank(b.state);
  if (a.effectiveTs !== b.effectiveTs) return b.effectiveTs - a.effectiveTs;
  return b.seq - a.seq;
}

function mockLoreChars(e: LoreEntryView): number {
  return [...e.title].length + [...e.body].length;
}

interface MockLoreDrop {
  id: string;
  chars: number;
}

interface MockLoreWalk {
  capChars: number;
  usedChars: number;
  /** The walked target's own first drop (a member: its own agent entries). */
  firstDroppedId: string;
  firstDroppedChars: number;
  /** The first drop of the whole list, whichever scope it belongs to. */
  overall: MockLoreDrop;
  droppedCount: number;
  segments: LoreBudgetSegmentView[];
  fitted: LoreEntryView[];
  /** Every entry the walk reached, true when it was not loaded. */
  dropped: Map<string, boolean>;
}

/** The mock's one copy of the server's selection (lore_select.go): a member
 * walks `everyone` and its own entries merged into ONE list in live order
 * under one budget, every other target walks itself, and the walk STOPS at the
 * first entry that does not fit. Segments stay one per scope, `everyone` then
 * `agent`. The list's numbers and each row's `dropped`, the budgets and the
 * boot document all read this.
 * It always covers the whole scope, never the filtered rows. */
function mockLoreWalk(scopeKind: LoreScopeKind, scopeKey: string): MockLoreWalk {
  const capChars =
    scopeKind === "manual"
      ? mockServerSettings.lore_cap_chars_manual
      : mockServerSettings.lore_cap_chars_role;
  const walked: LoreScopeKind[] = scopeKind === "agent" ? ["everyone", "agent"] : [scopeKind];
  const keyOf = (kind: LoreScopeKind) => (kind === "everyone" ? "" : scopeKey);
  const list = mockLoreEntries
    .filter(
      (e) =>
        walked.some((k) => e.scopeKind === k && e.scopeKey === keyOf(k)) && e.state !== "retired"
    )
    .sort(mockLoreOrder);
  const segs = new Map(
    walked.map((kind): [LoreScopeKind, LoreBudgetSegmentView] => [
      kind,
      { scopeKind: kind, entryCount: 0, chars: 0, fittedCount: 0, fittedChars: 0 },
    ])
  );
  const walk: MockLoreWalk = {
    capChars,
    usedChars: 0,
    firstDroppedId: "",
    firstDroppedChars: 0,
    overall: { id: "", chars: 0 },
    droppedCount: 0,
    segments: [],
    fitted: [],
    dropped: new Map(),
  };
  if (capChars <= 0) return walk;
  let stopped = false;
  for (const e of list) {
    const seg = segs.get(e.scopeKind as LoreScopeKind)!;
    const cost = mockLoreChars(e);
    seg.entryCount += 1;
    seg.chars += cost;
    if (!stopped && walk.usedChars + cost <= capChars) {
      walk.usedChars += cost;
      walk.fitted.push(e);
      seg.fittedCount += 1;
      seg.fittedChars += cost;
      walk.dropped.set(e.id, false);
      continue;
    }
    stopped = true;
    walk.dropped.set(e.id, true);
    walk.droppedCount += 1;
    if (walk.overall.id === "") walk.overall = { id: e.id, chars: cost };
    if (e.scopeKind === scopeKind && walk.firstDroppedId === "") {
      walk.firstDroppedId = e.id;
      walk.firstDroppedChars = cost;
    }
  }
  walk.segments = [...segs.values()];
  return walk;
}

const mockDocs: DocView[] = [
  {
    slug: "install",
    title: "安裝、升級與移除",
    markdownMd:
      "# 安裝、升級與移除\n\n" +
      "一行指令裝好,服務常駐在背景。\n\n" +
      "> [!NOTE]\n" +
      "> 控制台只綁 loopback(`127.0.0.1`)。\n\n" +
      "下載頁 → [GitHub Releases](https://github.com/pkyosx/OffiCraft/releases)\n\n" +
      "**agent 的環境變數怎麼設** → [../dev/agent-env.md](../dev/agent-env.md)\n\n" +
      "> 一般引言,沒有 alert marker。\n" +
      "> 它和上面那個提示框必須看起來不一樣。\n",
  },
  {
    slug: "interface",
    title: "介面說明",
    markdownMd:
      "# 介面說明\n\n" +
      "控制台的主導覽有辦公室、請示、任務、密鑰、收藏、傳承、監控七個分頁,設定與使用說明在右上角的齒輪裡。\n\n" +
      "想知道為什麼這樣設計 → [為什麼是 OffiCraft](why.md)\n\n" +
      "你正在看的就是這一份 → [介面說明(本頁)](interface.md)\n\n" +
      "專案首頁 → [GitHub](https://github.com/pkyosx/OffiCraft)\n",
  },
  {
    slug: "why",
    title: "為什麼是 OffiCraft",
    markdownMd:
      "# 為什麼是 OffiCraft\n\n" +
      "OffiCraft 是一間跑在你自己 Mac 上的 AI 工作室。\n\n" +
      "## 使用說明\n\n" +
      "在「設定 › 使用說明」裡閱讀各項功能的說明。\n\n" +
      "- 介面上的欄位是什麼意思 → [介面說明](interface.md)\n" +
      "- 同一份、從 repo root 看的路徑 → [介面說明(長路徑)](docs/guide/interface.md)\n" +
      "- 完整安裝、升級與移除 → [安裝、升級與移除](install.md)\n" +
      "- 不該點的東西 → [別點我](javascript:alert(1))\n",
  },
];

// Mock topic fan-out. The mock has no real SSE stream, but the reply-card
// surface has TWO independent live consumers (the nav badge's count hook and
// the page's list hook) that reconcile on the "reply_card" topic — without a
// local fan-out the badge would go stale the moment the page answers a card
// in mock mode (the http adapter gets this for free from the server's SSE).
// Scope: mutations whose mounted hooks reconcile from SSE (reply cards, tasks and
// the roster) emit the matching production topic.
// The mock deliberately passes NO SseDelta (the second argument stays absent):
// it has no wire frame to project, and an absent delta is the honest "something
// in this topic changed, refetch the lot" — the mock's behaviour is unchanged by
// the one-item refetch the http adapter can now name (T-8115).
const topicSubscribers = new Set<(topic: string) => void>();
let reminders: ReminderView[] = [];

function withTask(r: ReminderView): ReminderView {
  const task = tasks.find((t) => t.id === r.taskId);
  const holder = task?.lock === "reassigning" ? task.reassignedFrom : task?.executorId;
  return { ...r, taskTitle: task?.title ?? null, recipientId: r.memberId ?? (holder || null) };
}

/** Test/story seam: replace every pending reminder. */
export function __setMockReminders(rows: ReminderView[]): void {
  reminders = rows.map((r) => ({ ...r }));
  emitTopic("reminder");
}

function reminderRefusal(verb: string, body: string, remindTs: number): void {
  const refuse = (message: string): never => {
    throw mockApiError(`http 422 for ${verb}`, 422, message);
  };
  if (body.trim() === "") refuse("body cannot be blank");
  if (remindTs <= Date.now() / 1000) refuse("remind_ts must be in the future");
}

function findReminder(verb: string, id: string): ReminderView {
  const found = reminders.find((r) => r.id === id);
  if (!found) {
    throw mockApiError(
      `http 404 for ${verb}`,
      404,
      `reminder '${id}' not found: it was sent, cancelled or never existed`,
    );
  }
  return found;
}

function emitTopic(topic: string): void {
  for (const cb of [...topicSubscribers]) cb(topic);
}

// The mock stands in for both the server and the warden: a start moves to
// awaiting_code shortly after, a code moves to succeeded.
const mockRuntimeLogins = new Map<string, WireRuntimeLogin>();

function mockRuntimeLoginNotFound(path: string, loginId: string): never {
  throw mockApiError(`http 404 for ${path}`, 404, `runtime login '${loginId}' not found`);
}

function mockRuntimeLoginUpdate(id: string, patch: Partial<WireRuntimeLogin>): void {
  const cur = mockRuntimeLogins.get(id);
  if (!cur || ["succeeded", "failed", "expired", "cancelled"].includes(cur.state)) return;
  mockRuntimeLogins.set(id, { ...cur, ...patch, updated_ts: Date.now() / 1000 });
  emitTopic("runtime_login");
}

// Stands in for the server and the warden: a start reports running shortly
// after, then succeeded with the version before and after.
const mockRuntimeUpgrades = new Map<string, WireRuntimeUpgrade>();

function mockRuntimeUpgradeUpdate(id: string, patch: Partial<WireRuntimeUpgrade>): void {
  const cur = mockRuntimeUpgrades.get(id);
  if (!cur || ["succeeded", "failed", "expired"].includes(cur.state)) return;
  mockRuntimeUpgrades.set(id, { ...cur, ...patch, updated_ts: Date.now() / 1000 });
  emitTopic("runtime_upgrade");
}

/** The circled indices as the SERVER stores them: deduped + ascending, so
 * `[2,0]` and `[0,2]` are the same stored answer. */
function storedOptionIdxs(idxs: number[]): number[] {
  return [...new Set(idxs)].sort((a, b) => a - b);
}

/** Answer-input validation shared by answer/re-answer — mirrors the server's
 * 400s: an empty answer (no option, no text, no attachments) is rejected, and
 * an EMPTY `optionIdxs` list counts as empty rather than as an answer (the
 * server's len() guard — a nil check would let `[]` through and close the card
 * on nothing); an out-of-range index is rejected; and a `single` card given
 * more than one index is rejected. */
function validateReplyAnswer(card: ReplyCard, answer: ReplyCardAnswerInput) {
  validateOwnerWords(answer, `answer /api/reply-cards/${card.id}/answer`);
  const idxs = answer.optionIdxs ?? [];
  const hasOption = idxs.length > 0;
  const hasText = (answer.text ?? "").trim().length > 0;
  const hasAtts = (answer.attachments ?? []).length > 0;
  if (!hasOption && !hasText && !hasAtts) {
    throw mockApiError(
      `http 400 for answer /api/reply-cards/${card.id}/answer`,
      400,
      "an answer needs an option, text, or attachments"
    );
  }
  for (const idx of idxs) {
    if (idx < 0 || idx >= card.options.length) {
      throw mockApiError(
        `http 400 for answer /api/reply-cards/${card.id}/answer`,
        400,
        `option_idxs out of range: ${idx}`
      );
    }
  }
  if (card.selectMode !== "multi" && storedOptionIdxs(idxs).length > 1) {
    throw mockApiError(
      `http 400 for answer /api/reply-cards/${card.id}/answer`,
      400,
      "this card takes at most one option"
    );
  }
}

/** The refusals an answer and an addition to an external answer share. */
function validateOwnerWords(words: ReplyCardAdditionInput, where: string) {
  if ((words.attachments ?? []).length > CHAT_ATTACHMENTS_MAX_COUNT) {
    throw mockApiError(`http 400 for ${where}`, 400, "an answer may carry at most 10 attachments");
  }
  const excerpt = normalizeReplyExcerpt(words.replyExcerpt ?? "");
  if (replyExcerptTooLong(excerpt)) {
    throw mockApiError(
      `http 400 for ${where}`,
      400,
      `reply_excerpt is ${[...excerpt].length} chars, over the ` +
        `${REPLY_EXCERPT_MAX_CHARS}-char limit — it is refused rather than ` +
        "shortened; quote a shorter piece of the card"
    );
  }
}

/** Build the stored answer view from the input — attachments are the uploaded
 * blobs the answer names, the SAME rule as postChat. */
function toStoredReplyAnswer(
  answer: ReplyCardAnswerInput,
  where: string,
): NonNullable<ReplyCard["answer"]> {
  const attachments = mockReferencedAttachments(answer.attachments, where);
  const idxs = answer.optionIdxs ?? [];
  const replyExcerpt = normalizeReplyExcerpt(answer.replyExcerpt ?? "");
  return {
    optionIdxs: idxs.length > 0 ? storedOptionIdxs(idxs) : null,
    text: (answer.text ?? "").trim(),
    ...(replyExcerpt ? { replyExcerpt } : {}),
    attachments,
  };
}

/** What the owner adds to the external answer he confirms; null when it is nothing. */
function mockOwnerAddition(
  addition: ReplyCardAdditionInput | undefined,
  where: string,
): ReplyCard["answer"] {
  validateOwnerWords(addition ?? {}, where);
  const { text, replyExcerpt, attachments } = addition ?? {};
  const stored = toStoredReplyAnswer({ text, replyExcerpt, attachments }, where);
  if (stored.text || stored.attachments.length > 0) return stored;
  if (stored.replyExcerpt) {
    throw mockApiError(`http 400 for ${where}`, 400, "reply_excerpt adds nothing on its own");
  }
  return null;
}

/** The owner's own answer settled the card, not one from outside that he confirmed. */
function mockOwnerAnswered(card: ReplyCard): boolean {
  return card.answer !== null && !card.external?.ownerAdded;
}

function findReplyCard(id: string): ReplyCard {
  const card = replyCards.find((c) => c.id === id);
  if (!card) {
    throw mockApiError(
      `http 404 for /api/reply-cards/${id}`,
      404,
      `reply card '${id}' not found`
    );
  }
  return card;
}

/** Read-time join mirroring the server: a card's snooze shows only while the
 * card waits and the time is still ahead. */
function mockSnoozeOf(card: ReplyCard): number | null {
  const until = card.snoozedUntilTs ?? null;
  return card.status === "waiting" && until !== null && until > Date.now() / 1000
    ? until
    : null;
}

/** Mirrors the server's caps on an external card. */
const MOCK_EXTERNAL_TEXT_MAX_CHARS = 2000;
const MOCK_EXTERNAL_MAX_FILES = 5;
const MOCK_EXTERNAL_FILE_MAX_BYTES = 20 * 1024 * 1024;
const MOCK_EXTERNAL_READS_PER_MINUTE = 60;
const MOCK_WAITING_FOR_MAX_CHARS = 200;
let mockExternalReads = new Map<string, number[]>();
/** Mock mode runs on localhost, whose address the console never reports. */
const MOCK_EXTERNAL_BASE_URL = "https://officraft.example.com";
let mockExternalBaseUrl: string | null = MOCK_EXTERNAL_BASE_URL;

/** Test-only: the public address the station knows, or null for none yet. */
export function __setMockExternalBaseUrl(url: string | null): void {
  mockExternalBaseUrl = url;
}

/** The text as the server stores it. */
function mockWaitingFor(path: string, sent: string): string {
  const waitingFor = sent.replace(/[\s\p{Cc}]+/gu, " ").trim();
  if (!waitingFor) throw mockApiError(`http 400 for ${path}`, 400, "waiting_for is required");
  if ([...waitingFor].length > MOCK_WAITING_FOR_MAX_CHARS) {
    throw mockApiError(`http 400 for ${path}`, 400, "waiting_for is over its limit");
  }
  return waitingFor;
}

function mockAwaitsExternal(card: ReplyCard): boolean {
  return card.status === "waiting" && card.external != null && !card.externalAnswer;
}

/** The store keeps a card's link for good, so its token still finds the card once
 * it stopped working; a read shows it only while it works. */
let mockRevokedLinks = new Set<string>();

function mockLinkWorks(card: ReplyCard): boolean {
  // As on the server, a secret that lapsed after the answer keeps its link.
  const ended = card.status === "expired" && card.answeredTs === null;
  return Boolean(card.external?.link) && !ended && !mockRevokedLinks.has(card.id);
}

/** Stands in for the server's signature: a card always gets the same link. */
function mockExternalToken(cardId: string): string {
  const signature = Array.from(cardId, (c) => c.charCodeAt(0).toString(36)).join("");
  return `${cardId}.${signature}`;
}

/** Closing a task voids its cards that still wait, for the owner or someone outside. */
function mockVoidWaitingCardsOf(taskId: string): void {
  for (const card of replyCards) {
    if (card.status !== "waiting" || card.task?.id !== taskId) continue;
    card.status = "expired";
    card.expiredTs = Date.now() / 1000;
    emitTopic("reply_card");
  }
}

function mockExternalOf(card: ReplyCard): ReplyCard["external"] {
  const ext = card.external ?? null;
  if (!ext) return null;
  return { ...ext, link: mockLinkWorks(card) ? ext.link : null };
}

function mockExternalCardByToken(token: string, path: string): ReplyCard {
  const card = replyCards.find((c) => c.external?.link?.split("#")[1] === token);
  if (!card) throw mockApiError(`http 404 for ${path}`, 404, "unknown link");
  return card;
}

/** Cards whose external answer the owner's own took the place of; only the page of the
 * link says so. */
const overruledCards = new WeakSet<ReplyCard>();

/** The owner's own answer deletes the external one it takes the place of. */
function dropMockExternalAnswer(card: ReplyCard) {
  if (!card.externalAnswer) return;
  card.externalAnswer = null;
  card.external = { ...card.external!, answeredTs: null };
  overruledCards.add(card);
}

function mockExternalState(card: ReplyCard): ExternalCardView["state"] {
  if (!mockLinkWorks(card)) return "closed";
  if (card.status !== "waiting")
    return card.externalAnswer ? "handled" : overruledCards.has(card) ? "replaced" : "taken";
  return card.externalAnswer ? "review" : "open";
}

/** The custom themes the station's display theme can show, in the order
 * `look.customThemes` lists them. */
function mockLookCustomThemes(): ThemeBundle[] {
  const { display_theme, display_theme_schedule } = mockServerSettings;
  const ids = [display_theme, ...display_theme_schedule.map((e) => e.theme)];
  return [...mockThemes.values()].filter((theme) => ids.includes(theme.id));
}

function mockExternalLook(): ExternalCardLookView | null {
  if (mockServerSettings.external_card_look === "pastel") return null;
  const custom = mockLookCustomThemes();
  const publicId = (id: string) => {
    const at = custom.findIndex((theme) => theme.id === id);
    return at < 0 ? id : `custom-${at}`;
  };
  return {
    theme: publicId(mockServerSettings.display_theme),
    schedule: mockServerSettings.display_theme_schedule.map((e) => ({ ...e, theme: publicId(e.theme) })),
    seasonal: mockServerSettings.display_seasonal_theme,
    customThemes: custom.map((theme) => ({
      colors: theme.colors,
      hasBackground: Boolean(theme.backgrounds?.canvas),
      backgroundMode: theme.backgroundModes?.canvas ?? DEFAULT_BACKGROUND_MODE,
    })),
  };
}

/** What every provided external secret reads as: the mock never keeps a real value. */
const MOCK_EXTERNAL_SECRET = "mock-not-a-real-secret";

/** Refuses unless the card has no answer yet, or `replaces` is the one it has. */
function mockTakesExternalAnswer(card: ReplyCard, replaces: number | undefined, path: string): void {
  const state = mockExternalState(card);
  const current = state === "review" ? (card.external!.answeredTs ?? 0) : undefined;
  if ((state !== "open" && state !== "review") || replaces !== current) {
    throw mockApiError(`http 409 for ${path}`, 409, "this question has already been answered");
  }
}

/** Stores what a link's holder sent, whole, for the owner to confirm. */
function mockStoreExternalAnswer(card: ReplyCard, answer: ReplyCardExternalAnswerView): ExternalCardAnswerView {
  const before = card.external!.answeredTs;
  card.external = { ...card.external!, answeredTs: Math.max(Date.now() / 1000, (before ?? 0) + 0.001) };
  card.externalAnswer = answer;
  if (before === null) {
    card.snoozedUntilTs = null;
    mockHoldOnOwner(card.id);
  }
  emitTopic("reply_card");
  return mockAnswerOfItsWriter(card)!;
}

function mockAnswerOfItsWriter(card: ReplyCard): ExternalCardAnswerView | null {
  if (!card.externalAnswer) return null;
  const { optionIdxs, text, secretProvided, attachments } = card.externalAnswer;
  return {
    answeredTs: card.external!.answeredTs ?? 0,
    optionIdxs,
    text,
    secretProvided,
    attachments: attachments.map(({ id, filename }) => ({ filename, size: mockBlobs[id]?.size ?? 0 })),
  };
}

/** Read-time join mirroring the server's TaskRefDTO: the named task's CURRENT
 * title, status, priority and due date, so a task edit shows on the next card read. A
 * ref whose task is not in the mock store keeps what it was injected with. */
function mockTaskRefOf(card: ReplyCard): ReplyCard["task"] {
  const ref = card.task ?? null;
  if (!ref) return null;
  const live = tasks.find((x) => x.id === ref.id);
  if (!live) {
    return {
      ...ref,
      status: ref.status ?? "",
      priority: ref.priority ?? "",
      dueTs: ref.dueTs ?? null,
      dueSoonLeadMinutes: ref.dueSoonLeadMinutes ?? null,
    };
  }
  return {
    ...ref,
    title: live.title,
    status: live.status,
    priority: live.priority,
    dueTs: live.dueTs ?? null,
    dueSoonLeadMinutes: live.dueSoonLeadMinutes ?? null,
  };
}

/** Project a stored mock card down to what the three WRITES answer (T-91,
 * mirroring `ReplyCardReceiptDTO` through `toReplyCardWriteReceipt`). The mock
 * holds a whole card and could echo it — the point of narrowing here anyway is
 * that mock mode must not be able to render a field http mode will not have.
 * The wire receipt also carries `task_id` / `step_id`; the view type drops both
 * (nothing reads them), so there is nothing to build here for them. */
function mockReleaseCardHold(id: string): void {
  for (const task of tasks) {
    const step = task.steps.find((st) => st.replyCardId === id);
    if (!step) continue;
    if (TERMINAL_TASK_STATUSES.has(task.status)) break; // orphan: closed task untouched
    if (step.status === "waiting_owner" || step.status === "waiting_external") {
      step.status = "in_progress";
    }
    const anotherWaiting = replyCards.some(
      (c) =>
        c.id !== id &&
        c.status === "waiting" &&
        task.steps.some((st) => st.replyCardId === c.id)
    );
    if (
      (task.status === "waiting_owner" || task.status === "waiting_external") &&
      !anotherWaiting
    ) {
      task.status = "in_progress";
    }
    emitTopic("task");
    break;
  }
}

/** A card handed to someone outside no longer waits on the owner, and neither do
 * the step and task it holds; once answered, all three wait on the owner again. */
function mockHoldOnOwner(id: string): void {
  for (const task of tasks) {
    const step = task.steps.find((st) => st.replyCardId === id);
    if (!step) continue;
    if (step.status === "waiting_external") {
      step.status = "waiting_owner";
      task.status = "waiting_owner";
    }
    emitTopic("task");
    break;
  }
}

function mockHoldOnExternal(id: string): void {
  for (const task of tasks) {
    const step = task.steps.find((st) => st.replyCardId === id);
    if (!step) continue;
    if (step.status === "waiting_owner") step.status = "waiting_external";
    if (
      task.status === "waiting_owner" &&
      !task.steps.some((st) => st.status === "waiting_owner")
    ) {
      task.status = "waiting_external";
    }
    emitTopic("task");
    break;
  }
}

function mockReplyCardRowOf(c: ReplyCard): ReplyCardRow {
  return {
    id: c.id,
    from: c.from,
    kind: c.kind,
    summary: c.summary,
    status: c.status,
    createdTs: c.createdTs,
    answeredTs: c.answeredTs,
    expiredTs: c.expiredTs ?? null,
    task: mockTaskRefOf(c),
    snoozedUntilTs: mockSnoozeOf(c),
    secret: c.secret ?? null,
    external: mockExternalOf(c),
    ownerAnswered: mockOwnerAnswered(c),
  };
}

function mockReplyCardWriteReceipt(card: ReplyCard): ReplyCardWriteReceipt {
  return structuredClone({
    id: card.id,
    status: card.status,
    answer: card.answer,
    answeredTs: card.answeredTs,
    expiredTs: card.expiredTs ?? null,
    ...(card.external?.ownerAdded ? { ownerAdded: true as const } : {}),
  });
}

/** Read-time join mirroring the server's `reply_card_status` and
 * `reply_card_external`: the CURRENT status of the card a chat message / task
 * step carries, or null when it carries none (or the card is missing). Computed at read time — the mock,
 * like the server, never stores this on the message/step. */
function mockReplyCardFactsOf(
  replyCardId: string | null
): Pick<ChatMessage, "replyCardStatus" | "replyCardExternal"> {
  const card = replyCardId ? replyCards.find((c) => c.id === replyCardId) : undefined;
  return { replyCardStatus: card?.status ?? null, replyCardExternal: card?.external != null };
}


/** Read-time join mirroring the server's `reply_to_chat`: the message a reply
 * quotes, snapshotted as the read happens.
 *
 * 🔴 UNCONDITIONAL, exactly like the server (T-4e95, owner ruling 2026-08-21).
 * No "is it already in this window" check, no cache. null when the message
 * replies to nothing AND null when it replies to something the log no longer
 * carries — the caller tells the two apart by `replyTo`, which never
 * disappears. Mock mode exists so an offline preview behaves like the real
 * thing; a mock that only sometimes attached the quote would preview a bug the
 * server does not have. */
function mockReplyToChatOf(
  replyTo: string | null | undefined,
  replyExcerpt?: string,
): ChatReplyQuote | null {
  if (!replyTo) return null;
  const quoted = chatLog.find((m) => m.id === replyTo);
  if (!quoted) return null;
  if ((quoted.deletedTs ?? 0) > 0) {
    return {
      id: quoted.id,
      from: quoted.from,
      fromName: "",
      to: quoted.to,
      toName: "",
      content: "",
      deleted: true,
    };
  }
  const oneLine = quoted.body.split(/\s+/).filter(Boolean).join(" ");
  // Cut by CODE POINT, not by `.length`. The server counts runes, and
  // String.prototype.length counts UTF-16 units — they agree on the CJK this
  // studio is mostly written in and disagree on anything above the BMP (an
  // emoji is two units and one rune), which is exactly the kind of quiet
  // divergence a mock exists not to have.
  const runes = [...oneLine];
  return {
    id: quoted.id,
    from: quoted.from,
    // "" like the server on every read that resolves no display names — which
    // is every read the browser makes.
    fromName: "",
    // The QUOTED message's own recipient — the mock joins it off the same log
    // row the server joins it off, so an offline preview draws the same
    // 「寄件者 → 收件者」 a live one does, cross-conversation quotes included.
    to: quoted.to,
    toName: "",
    content:
      runes.length > REPLY_QUOTE_MAX_CHARS
        ? runes.slice(0, REPLY_QUOTE_MAX_CHARS).join("") + "\u2026"
        : oneLine,
    ...(replyExcerpt ? { replyExcerpt } : {}),
    deleted: false,
  };
}

/** One logged message as a READ serves it: a copy (so callers never mutate the
 * log) carrying both read-time joins. Every mock chat read goes through this,
 * for the same reason every server read goes through servedChatMessageDTO. */
function mockServedChatMessage(m: ChatMessage): ChatMessage {
  return {
    ...m,
    ...mockReplyCardFactsOf(m.replyCardId),
    replyToChat: mockReplyToChatOf(m.replyTo, chatReplyExcerpts.get(m.id)),
    deletedTs: m.deletedTs ?? 0,
    taskId: m.taskId ?? null,
  };
}

/** Mirrors the server's `chatDeleteWindowSecs`. */
const MOCK_CHAT_DELETE_WINDOW_SECS = 24 * 60 * 60;


// The server's task_no for an id (domain.go TaskNo) — the mock needs it for a
// dep whose task row is absent, exactly where the server fills the number
// rather than leaving it blank (T-a3e4). The number IS the id (T-5291), so
// there is nothing to derive; the old `slice(2, 6)` here was a THIRD copy of a
// projection that no longer exists.
function deriveMockTaskNo(taskId: string): string {
  return taskId;
}

// ── the 任務 page's server-side filter (mirrors api_tasks.go taskPageQuery) ──
// The list and the count read the same predicate, lane key and order, so a
// mock-backed page sees the rows and numbers a real server would answer.

const MOCK_TASK_PAGE_MAX_LIMIT = 200;
const MOCK_DUE_LANES = ["overdue", "soon", "later", "nodue"];
const MOCK_PRIORITY_LANES = ["high", "mid", "low", "frozen"];
const MOCK_STATUS_LANES = [
  "not_started",
  "in_progress",
  "waiting_owner",
  "waiting_external",
  "ready_for_done",
  "done",
  "terminated",
  "duplicated",
];
const MOCK_GROUP_BYS = new Set(["none", "due", "priority", "executor", "type", "status"]);
const MOCK_PAGE_RANK: Record<string, number> = { high: 0, mid: 1, low: 2, frozen: 3 };

interface MockPageAxes {
  skipExecutors?: boolean;
  skipIds?: boolean;
  skipDue?: boolean;
}

function mockPageNow(): { now: number; lead: number } {
  return {
    now: Date.now() / 1000,
    lead: mockServerSettings.task_due_soon_lead_minutes ?? DEFAULT_DUE_SOON_LEAD_MINUTES,
  };
}

function mockDueBucket(t: TaskView, now: number, lead: number): string {
  return dueBucketOf(t.dueTs ?? null, now, effectiveLeadMinutes(t.dueSoonLeadMinutes, lead));
}

function mockExecutorKey(t: TaskView): string {
  if (t.executorKind === "staff") return t.executorId;
  return t.executorId === "" ? "unassigned" : "outsource";
}

function mockStatusSetMatch(t: TaskView, wanted: Set<string>): boolean {
  if (wanted.has(t.status)) return true;
  return (
    wanted.has("reassigning") &&
    t.lock === "reassigning" &&
    !TERMINAL_TASK_STATUSES.has(t.status)
  );
}

function mockPageRefusal(q: TaskPageQuery & { limit?: number; offset?: number }): string | null {
  for (const v of q.due ?? []) {
    if (v !== "overdue" && v !== "soon") return `due must each be one of overdue, soon — got '${v}'`;
  }
  if (q.groupBy !== undefined && !MOCK_GROUP_BYS.has(q.groupBy)) {
    return `group_by must be one of none, due, priority, executor, type, status — got '${q.groupBy}'`;
  }
  if (q.lane !== undefined && (q.groupBy ?? "none") === "none") {
    return "lane needs a group_by other than none";
  }
  if (q.limit !== undefined && (q.limit < 1 || q.limit > MOCK_TASK_PAGE_MAX_LIMIT)) {
    return `limit must be between 1 and ${MOCK_TASK_PAGE_MAX_LIMIT} — got ${q.limit}`;
  }
  if (q.offset !== undefined && q.offset < 0) return `offset must be 0 or more — got ${q.offset}`;
  const ids = new Set(q.ids ?? []);
  if (ids.size > 200) return `ids may name at most 200 tasks — got ${ids.size}`;
  return null;
}

function mockPageMatch(
  t: TaskView,
  q: TaskPageQuery,
  clock: { now: number; lead: number },
  skip: MockPageAxes = {}
): boolean {
  const statuses = new Set(q.statuses ?? []);
  if (statuses.size > 0 && !mockStatusSetMatch(t, statuses)) return false;
  const ids = new Set(q.ids ?? []);
  if (!skip.skipIds && ids.size > 0 && !ids.has(t.id)) return false;
  const executors = new Set(q.executors ?? []);
  if (!skip.skipExecutors && executors.size > 0 && !executors.has(mockExecutorKey(t))) {
    return false;
  }
  const types = new Set(q.types ?? []);
  if (types.size > 0 && !types.has(t.typeKey === "" ? "adhoc" : t.typeKey)) return false;
  const due = new Set(q.due ?? []);
  if (
    !skip.skipDue &&
    due.size > 0 &&
    (TERMINAL_TASK_STATUSES.has(t.status) || !due.has(mockDueBucket(t, clock.now, clock.lead)))
  ) {
    return false;
  }
  const needle = (q.q ?? "").trim().toLowerCase();
  if (
    needle !== "" &&
    !t.id.toLowerCase().includes(needle) &&
    !t.title.toLowerCase().includes(needle)
  ) {
    return false;
  }
  return true;
}

function mockLaneKey(t: TaskView, groupBy: string, clock: { now: number; lead: number }): string {
  switch (groupBy) {
    case "due":
      return mockDueBucket(t, clock.now, clock.lead);
    case "priority":
      return t.priority;
    case "executor":
      return mockExecutorKey(t);
    case "type":
      return t.typeKey === "" ? "adhoc" : t.typeKey;
    case "status":
      return t.status;
  }
  return "";
}

function mockLanes(
  rows: TaskView[],
  groupBy: string,
  clock: { now: number; lead: number }
): { key: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const t of rows) {
    const key = mockLaneKey(t, groupBy, clock);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const head =
    groupBy === "due"
      ? MOCK_DUE_LANES
      : groupBy === "priority"
        ? MOCK_PRIORITY_LANES
        : groupBy === "status"
          ? MOCK_STATUS_LANES
          : groupBy === "executor"
            ? [
                "outsource",
                "unassigned",
                ...wireMembers.filter((m) => m.roster_status !== "removed").map((m) => m.id),
              ]
            : [];
  const out: { key: string; count: number }[] = [];
  for (const key of head) {
    const n = counts.get(key);
    if (n) {
      out.push({ key, count: n });
      counts.delete(key);
    }
  }
  const adhoc = groupBy === "type" ? counts.get("adhoc") : undefined;
  if (groupBy === "type") counts.delete("adhoc");
  for (const key of [...counts.keys()].sort()) out.push({ key, count: counts.get(key)! });
  if (adhoc) out.push({ key: "adhoc", count: adhoc });
  return out;
}

function mockPageOrder(groupBy: string, clock: { now: number; lead: number }) {
  return (a: TaskView, b: TaskView): number => {
    if (groupBy === "due") {
      const lane = mockDueBucket(a, clock.now, clock.lead);
      if (lane !== "nodue" && lane === mockDueBucket(b, clock.now, clock.lead)) {
        const d = (a.dueTs ?? 0) - (b.dueTs ?? 0);
        if (d !== 0) return d;
      }
    }
    const aClosed = TERMINAL_TASK_STATUSES.has(a.status);
    const bClosed = TERMINAL_TASK_STATUSES.has(b.status);
    if (aClosed !== bClosed) return aClosed ? 1 : -1;
    if (!aClosed) {
      const r = (MOCK_PAGE_RANK[a.priority] ?? 2) - (MOCK_PAGE_RANK[b.priority] ?? 2);
      if (r !== 0) return r;
      if (a.createdTs !== b.createdTs) return b.createdTs - a.createdTs;
    } else if ((a.closedTs ?? 0) !== (b.closedTs ?? 0)) {
      return (b.closedTs ?? 0) - (a.closedTs ?? 0);
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };
}

// withWorkerTaskJoin fills the bound-task fields the SERVER now folds into the
// worker DTO (T-a3e4: task_no / task_created_ts / task_type_key /
// task_type_name). Mock parity matters here in a specific way: the panel used
// to compute these itself from a full task-list download, so if the mock kept
// leaving them blank, the hook change would look correct in tests while the
// real panel lost its labels. Honest ""/0 when the task cannot be resolved.
function withWorkerTaskJoin(w: OutsourceWorkerView): OutsourceWorkerView {
  const task = tasks.find((t) => t.id === w.taskId);
  const typeKey = task?.typeKey ?? "";
  return {
    ...w,
    taskNo: task?.taskNo ?? "",
    taskCreatedTs: task?.createdTs ?? 0,
    taskTypeKey: typeKey,
    taskTypeName:
      taskManuals.find((m) => m.typeKey === typeKey)?.displayName ?? "",
    // The station composes the attach command in projectWorker — the SAME
    // shared read projection this function is the mock's copy of (T-139). A
    // mock that left it blank would put every mock-mode panel on the
    // old-server fallback while the real one showed a command.
    //
    // 🔴 `??`, NOT `||`: an injected value WINS, including an injected "".
    // That is what lets a fixture model a station this mock cannot be — a
    // NAMESPACED one, or a pre-T-139 one that serves no command at all. With
    // the mock's own value forced, every worker-panel assertion would be
    // measuring a main-instance string that a client-side re-derivation
    // reproduces exactly, and the test could not tell the two apart.
    terminalAttachCommand:
      w.terminalAttachCommand ?? mockTerminalAttachCommand(w.id),
  };
}

/** Terminal STEP statuses (done = finished, superseded = re-plan history) — a
 * reassign rewinds every OTHER step to pending, mirroring the server. */
const TERMINAL_STEP_STATUSES = new Set(["done", "superseded"]);

/** Mirrors the server's OutsourceCodename. */
function outsourceCodename(taskId: string, earlierWorkers: number): string {
  return earlierWorkers === 0 ? taskId : `${taskId}-${earlierWorkers + 1}`;
}

function findTaskManual(typeKey: string): StoredTaskManual {
  const m = taskManuals.find((x) => x.typeKey === typeKey);
  if (!m) {
    throw mockApiError(
      `http 404 for /api/task-manuals/${typeKey}`,
      404,
      `task type '${typeKey}' not found`
    );
  }
  return m;
}

/** What the server computes on every step read (server/ocserverd/task_step_times.go). */
function mockStepTimes(
  task: MockTaskRow,
  step: TaskStepView
): { waitedBeforeStartSecs: number | null; workedSecs: number | null } {
  const now = Date.now() / 1000;
  const startOf = (s: TaskStepView) => s.startedTs || (s.status === "done" ? s.finishedTs : 0);
  const endOf = (s: TaskStepView) => s.finishedTs || (task.closedTs ?? now);
  const start = startOf(step);
  if (start === 0) return { waitedBeforeStartSecs: null, workedSecs: null };
  const earlierEnds = task.steps
    .filter((s) => startOf(s) > 0 && startOf(s) < start)
    .map(endOf);
  const idleSince = earlierEnds.length > 0 ? Math.max(...earlierEnds) : task.createdTs;
  return {
    waitedBeforeStartSecs: Math.max(0, start - idleSince),
    workedSecs: step.startedTs > 0 ? Math.max(0, endOf(step) - start) : null,
  };
}

function findTask(id: string): MockTaskRow {
  const t = tasks.find((x) => x.id === id);
  if (!t) {
    throw mockApiError(
      `http 404 for /api/tasks/${id}`,
      404,
      `task '${id}' not found`
    );
  }
  return t;
}

/** The stored watermark for one conversation, 0 when none was ever recorded. */
function readWatermark(reader: string, peer: string): number {
  return chatReads.get(`${reader}::${peer}`)?.lastReadTs ?? 0;
}

function markRead(reader: string, peer: string, lastReadTs: number): ChatReadReceipt {
  const key = `${reader}::${peer}`;
  const prior = chatReads.get(key);
  // Monotonic: keep the higher watermark (a stale report never rewinds it).
  if (prior && prior.lastReadTs >= lastReadTs) return prior;
  const receipt: ChatReadReceipt = { readerId: reader, peerId: peer, lastReadTs };
  chatReads.set(key, receipt);
  return receipt;
}

/** The OWNER's live unread COUNT for `peer` — the SAME rule the backend applies
 * (the server unread fold, domain.go): how many messages ADDRESSED TO the owner
 * from `peer` carry a ts newer than the owner's watermark for that
 * conversation. Agent↔agent messages never count (recipient ≠ owner) and the
 * count is independent of the member's presence. HONEST: the mock never
 * fabricates a member reply, so this is 0 in normal mock use — it counts only
 * when a member→owner message really lands in the log (tests inject one via
 * __injectMockChat). */
function unreadCountOf(peer: string): number {
  return unreadFrom(peer).length;
}

/** The messages behind {@link unreadCountOf}, oldest first in the server's
 * (ts, id) order — what `GET /api/chat?unread=true&with=<peer>` pages through. */
function unreadFrom(peer: string): ChatMessage[] {
  const watermark =
    chatReads.get(`${MOCK_OWNER_ID}::${peer}`)?.lastReadTs ?? 0;
  return chatLog
    .filter(
      (m) => m.to === MOCK_OWNER_ID && m.from === peer && m.ts > watermark
    )
    .sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Fold the user-custom block: overlay ⊕ the EMPTY seed (a structuredClone so
 * the caller can never mutate our state). Mirrors fold_user_context. */
function foldGlobalContext(): WireGlobalContext {
  return structuredClone(globalContextOverlay ?? MOCK_WIRE_USER_CONTEXT_EMPTY);
}

/** The seed role for `key`, or throw (mirrors a 404 for an unknown role). */
function roleSeed(key: string): WireRoleDef {
  const seed = MOCK_WIRE_ROLES_SEED.find((r) => r.key === key);
  if (!seed) throw new Error(`mock: role not found: ${key}`);
  return seed;
}

/** Fold one role's overlay ⊕ custom doc ⊕ seed (structuredClone; never leaks
 * state). A custom role IS its stored doc; an edit rides roleOverlays like a
 * seed edit does. */
function foldRole(key: string): WireRoleDef {
  const folded = structuredClone(
    roleOverlays.get(key) ?? customRoles.get(key) ?? roleSeed(key)
  );
  // T-ae38: size/cap are DERIVED from the folded text and the live setting, the
  // way the server derives them in foldRoleDefDTO — never carried along on the
  // stored overlay. An overlay written before the owner raised the Duty cap
  // would otherwise keep reporting the old ceiling forever.
  return { ...folded, ...docSizeFields(folded.definition_md ?? "", "duty") };
}

// ── retained document revisions (T-7d33) ───────────────────────────────────
// Mirrors server/ocserverd/api_document_history.go: every write to an editable
// long-form doc first RETAINS the state it replaced, newest first, capped at
// DOCUMENT_HISTORY_CAP. The retained `content` uses the kind's OWN field names
// (the wire contract). A document following its default retains nothing: the
// 預設內容 row already stands for that state.
const DOCUMENT_HISTORY_CAP = 3;

/** T-791e: the three boot-context blocks keep TEN revisions, not three.
 *
 * The owner's ruling, and the reason is the workflow this surface is for: these
 * blocks are where pasted proposals land, one section at a time, so a single
 * afternoon can be a dozen small saves. Three slots would mean the version
 * before the afternoon started is gone before it ends. Retention is counted in
 * WRITES, not in time — ten saves is ten saves whether they took a minute or a
 * month — which is exactly why the surface has to say so on screen: nothing
 * else would tell an owner that tapping save five times just consumed half of
 * what he could go back to. 還原出廠版 is never consumed by any of this. */
const BOOT_DOC_HISTORY_CAP = BOOT_DOC_HISTORY_KEPT;

/** How many revisions this kind retains. One place, so the two numbers cannot
 * end up meaning different things at the write door and the read door. */
function historyCapFor(kind: DocumentKind): number {
  return kind === "system_interaction" ||
    kind === "boot_sequence" ||
    kind === "offboard"
    ? BOOT_DOC_HISTORY_CAP
    : DOCUMENT_HISTORY_CAP;
}
/** ONE retained revision as the mock STORES it — the whole snapshot, because a
 * restore has to be able to write the text back. The three reads project it:
 * the list through `directoryRow` (no text), the named read and the restore
 * receipt through their own mappers. Deliberately NOT `WireDocumentHistory`:
 * since T-1170 that DTO is the catalogue row and carries no `content`, so
 * typing the store as it would make the store unable to hold what it is for. */
interface StoredRevision {
  id: number;
  content: Record<string, string>;
  created_ts: number;
  actor_id: string;
}

/** The stored revision as the CATALOGUE ROW the server serves — `field_chars`
 * measured off the snapshot in code points, `tombstoned` lifted out as its own
 * boolean. Going through the wire shape (rather than building the view row
 * directly) is what keeps the mock honest: it exercises the same mapper the
 * http adapter does, so a rename on either side of that seam breaks both. */
function directoryRow(h: StoredRevision): WireDocumentHistory {
  return {
    id: h.id,
    created_ts: h.created_ts,
    actor_id: h.actor_id,
    tombstoned: h.content["tombstoned"] === "true",
    field_chars: contentSizes(h.content),
  };
}

const documentHistories = new Map<string, StoredRevision[]>();
let nextDocumentHistoryId = 1;

const historySlot = (kind: DocumentKind, key: string) => `${kind}/${key}`;

/** The RETIRED four-field bundle. `documentHistoryAllowed` (api_document_history.go)
 * answers 400 for it on BOTH routes, naming the replacement — and the mock
 * is the adapter every frontend test runs against, so a mock that answered 200
 * here would hide exactly the class of bug the server refusal exists to catch:
 * a surface still addressing the dead kind looks alive under test and 400s in
 * production. Message kept verbatim in step with `legacyTaskManualKindMsg`. */
const RETIRED_DOCUMENT_KIND_MSG =
  'document history kind "task_manual" was retired: ' +
  'use "task_manual_sop"';

function refuseRetiredDocumentKind(kind: DocumentKind, call: string): void {
  if (kind !== "task_manual") return;
  throw mockApiError(
    `http 400 for ${call}`,
    400,
    RETIRED_DOCUMENT_KIND_MSG
  );
}

// The overlay kinds whose document ROW exists only once something has been
// written: dal.go's SaveWithDocumentHistory retains a revision only when the
// in-transaction snapshot is non-empty, and the snapshot readers return "{}"
// when the row is absent. So the FIRST customization of a seed/default document
// replaces nothing and retains NOTHING — history starts at the second write.
// A reset puts the document back on its default, so the next write retains
// nothing either. task_manual is not tracked here — its row is the manual
// itself, created by createTaskManual.
const documentRows = new Set<string>();

const markDocumentRow = (kind: DocumentKind, key: string) =>
  documentRows.add(historySlot(kind, key));

const MANUAL_KINDS: readonly DocumentKind[] = ["task_manual", "task_manual_sop"];

function hasDocumentRow(kind: DocumentKind, key: string): boolean {
  if (MANUAL_KINDS.includes(kind)) {
    return taskManuals.some((m) => m.typeKey === key);
  }
  // T-e271: a task description's "row" is the TASK row — it exists from the
  // moment the task is created, so the very first correction already replaces
  // something. Whether that something is worth keeping is snapshotDocument's
  // call (an empty description retains nothing), exactly as on the server.
  // T-2ebe: the title's row is the same TASK row, for the same reason.
  if (kind === "task_description" || kind === "task_title") {
    return tasks.some((t) => t.id === key);
  }
  if (kind === "lore_entry") return mockLoreEntries.some((e) => e.id === key);
  return documentRows.has(historySlot(kind, key));
}

/** Drop one document's retained revisions along with the document itself — the
 * server does this in the SAME transaction as the delete (dal.go DeleteRoleDef
 * / DeleteTaskManual), so a deleted document leaves no readable echo behind. */
function dropDocumentHistory(kind: DocumentKind, key: string): void {
  documentHistories.delete(historySlot(kind, key));
  documentRows.delete(historySlot(kind, key));
}

/** The one insight document of one role (T-3809). EXACT EQUALITY: the key is
 * the bare role_key with no "::" terminator, so a prefix match would delete
 * r-abcdef's retained versions while deleting r-abc.
 *
 * 🔴 WHY THIS FUNCTION EXISTS AT ALL rather than a line added above: adding
 * "insight" to DocumentKind produces NO error anywhere in this file — the type
 * is used as a parameter type here, never in an exhaustive switch, so the
 * compiler cannot notice a missing branch. Before this, deleting a role left the
 * mock still serving that role's insight history while the server had dropped
 * it, and no test in the repo would have gone red. */
function dropRoleInsightHistory(roleKey: string): void {
  documentHistories.delete(historySlot("insight", roleKey));
  documentRows.delete(historySlot("insight", roleKey));
  insightOverlays.delete(roleKey);
}

/** The document's CURRENT persisted state as a history content map, or null
 * when there is no such document or it is following its default (the server's
 * snapshot answers "{}" there and retains nothing). */
function snapshotDocument(
  kind: DocumentKind,
  key: string
): Record<string, string> | null {
  switch (kind) {
    case "global_context": {
      const overlay = globalContextOverlay;
      if (!overlay) return null;
      return { text: overlay.text, tombstoned: "false" };
    }
    case "role_definition": {
      const overlay = roleOverlays.get(key) ?? customRoles.get(key);
      if (overlay) {
        return {
          name: overlay.name,
          definition_md: overlay.definition_md,
          tombstoned: "false",
        };
      }
      return null;
    }
    case "insight": {
      const overlay = insightOverlays.get(key);
      if (overlay === undefined) return null;
      return { text: overlay.text, tombstoned: "false" };
    }
    case "task_manual": {
      const manual = taskManuals.find((m) => m.typeKey === key);
      if (!manual) return null;
      return {
        purpose: manual.purpose,
        fields: JSON.stringify(manual.fields),
        sop_md: manual.sopMd,
      };
    }
    // The SPLIT series (T-1f39): one field, and an EMPTY field is
    // "nothing worth retaining" — taskManualSopHistorySnapshot answers "{}"
    // there, which SaveWithDocumentHistories drops. Without that, the first SOP
    // a blank manual is ever given would burn a version slot on emptiness.
    case "task_manual_sop": {
      const manual = taskManuals.find((m) => m.typeKey === key);
      if (!manual || manual.isDefault || manual.sopMd === "") return null;
      return { sop_md: manual.sopMd };
    }
    // T-e271. Same "empty is nothing worth retaining" rule as the split
    // manual series above, and for the same reason — most tasks are created
    // with no description at all, so the first correction would otherwise spend
    // one of the three kept slots recording emptiness. Server twin:
    // taskDescriptionHistorySnapshot answers "{}" for "".
    case "task_description": {
      const task = tasks.find((t) => t.id === key);
      if (!task || task.description === "") return null;
      return { description: task.description };
    }
    // T-2ebe. NO empty-string branch, and its absence is load-bearing rather
    // than a copy-paste slip: a task cannot have a blank title (create_task
    // refuses one and so does this route), so "" would mean the row vanished —
    // which the not-found arm above reports, not a snapshot claiming there was
    // no document here. Server twin: taskTitleHistorySnapshot.
    case "task_title": {
      const task = tasks.find((t) => t.id === key);
      if (!task) return null;
      return { title: task.title };
    }
    case "lore_entry": {
      const e = mockLoreEntries.find((x) => x.id === key);
      if (!e) return null;
      return { title: e.title, body: e.body };
    }
    case "system_interaction":
    case "user_language":
    case "term_glossary":
    case "boot_sequence":
    case "offboard":
    // T-3201: the six lifecycle documents are the SAME overlay shape. The two
    // read-only ones never reach here in practice (nothing writes them, so no
    // version is ever recorded), and they are listed rather than special-cased
    // because this switch is total over DocumentKind and an arm that refuses
    // them would be a second answer to "may this be edited" living where the
    // wire's own `read_only` already answers.
    case "accelerated_stop":
    case "task_closeout":
    case "task_reassign_predecessor":
    case "task_takeover_with_predecessor":
    case "task_unblocked":
    case "task_ready_for_done": {
      if (bootDocSeed(kind, key) === null) return null;
      const overlay = bootDocOverlays.get(`${kind}/${key}`);
      if (overlay === undefined) return null;
      return { text: overlay, tombstoned: "false" };
    }
  }
}

/** Retain the state a write is about to replace. Called BEFORE the mutation,
 * exactly like SaveWithDocumentHistory's in-transaction snapshot. */
function recordDocumentHistory(kind: DocumentKind, key: string): void {
  // This write persists the document's row; whether it retains anything depends
  // on a row having been there ALREADY (see documentRows).
  const replacesARow = hasDocumentRow(kind, key);
  markDocumentRow(kind, key);
  if (!replacesARow) return;
  const content = snapshotDocument(kind, key);
  if (content === null) return;
  const slot = historySlot(kind, key);
  const kept = documentHistories.get(slot) ?? [];
  kept.unshift({
    id: nextDocumentHistoryId++,
    content,
    created_ts: Date.now() / 1000,
    actor_id: MOCK_OWNER_ID,
  });
  documentHistories.set(slot, kept.slice(0, historyCapFor(kind)));
}

/** Write a retained revision back over the live document + fan the doc's own
 * SSE topic, so every surface reading it reconciles by refetch. */
function applyDocumentHistory(
  kind: DocumentKind,
  key: string,
  content: Record<string, string>
): void {
  switch (kind) {
    case "global_context":
      globalContextOverlay = {
        text: content.text ?? "",
        owner_id: MOCK_OWNER_ID,
        schema_version: 3,
        is_default: false,
      };
      emitTopic("global_context");
      return;
    case "role_definition": {
      const current = foldRole(key);
      roleOverlays.set(key, {
        ...current,
        name: content.name ?? current.name,
        definition_md: content.definition_md ?? current.definition_md,
        is_default: false,
      });
      emitTopic("role_def");
      return;
    }
    case "insight": {
      // The key IS the role_key — nothing to split out of it.
      insightOverlays.set(key, {
        ...docSizeFields(content.text ?? "", "insight"),
        role_key: key,
        text: content.text ?? "",
        has_seed: key in INSIGHT_SEEDS,
        owner_id: MOCK_OWNER_ID,
        schema_version: 3,
        is_default: false,
      });
      // 🔴 The topic the server's publishDocumentHistoryRestore fans for this
      // kind. Getting it wrong here is silent in exactly the way it is silent
      // there: the restore still lands, and every other open surface just never
      // hears about it.
      emitTopic("insight");
      return;
    }
    case "task_manual": {
      const manual = taskManuals.find((m) => m.typeKey === key);
      if (!manual) return;
      manual.purpose = content.purpose ?? manual.purpose;
      manual.sopMd = content.sop_md ?? manual.sopMd;
      if (content.fields !== undefined) {
        // The retained value is the serialised field list; a value this mock
        // cannot parse leaves the live fields alone rather than wiping them.
        try {
          manual.fields = JSON.parse(content.fields);
        } catch {
          /* keep the live fields */
        }
      }
      manual.updatedTs = Date.now() / 1000;
      emitTopic("task_manual");
      return;
    }
    // restoreTaskManualField (T-1f39): exactly the one field this series
    // versions goes back, and every other field of the manual is left as it
    // stands — restoring a SOP must not resurrect the 用途 it was written under.
    case "task_manual_sop": {
      const manual = taskManuals.find((m) => m.typeKey === key);
      if (!manual) return;
      manual.sopMd = content.sop_md ?? "";
      manual.isDefault = false;
      manual.updatedTs = Date.now() / 1000;
      emitTopic("task_manual");
      return;
    }
    // T-e271: the restore writes back the ONE field this series versions and
    // touches nothing else on the task — restoring a description must not drag
    // back the status or priority the task had when it was written.
    case "task_description": {
      const task = tasks.find((t) => t.id === key);
      if (!task) return;
      task.description = content.description ?? "";
      task.updatedTs = Date.now() / 1000;
      emitTopic("task");
      return;
    }
    // T-2ebe: the title's own single-column write. Separate series over the
    // same key, so restoring a title leaves the description exactly as it is.
    case "task_title": {
      const task = tasks.find((t) => t.id === key);
      if (!task) return;
      task.title = content.title ?? "";
      task.updatedTs = Date.now() / 1000;
      emitTopic("task");
      return;
    }
    // Title and body go back together; type, state, scope and effective date
    // stay as they are. 傳承 has no SSE topic to fan.
    case "lore_entry": {
      const e = mockLoreEntries.find((x) => x.id === key);
      if (!e) return;
      e.title = content.title ?? e.title;
      e.body = content.body ?? e.body;
      e.updatedTs = Date.now() / 1000;
      return;
    }
    case "system_interaction":
    case "user_language":
    case "boot_sequence":
    case "offboard": {
      if (bootDocSeed(kind, key) === null) return;
      if (isUserLanguageDefaultText(kind, key, content.text ?? "")) {
        bootDocOverlays.delete(`${kind}/${key}`);
        emitTopic(BOOT_DOC_TOPIC);
        return;
      }
      bootDocOverlays.set(`${kind}/${key}`, content.text ?? "");
      emitTopic(BOOT_DOC_TOPIC);
      return;
    }
  }
}

/** Map a wire member → view Member, folding in the M1-only view extras. */
function mapWithExtras(w: WireMember): Member {
  return toMember(w);
}

/** An outsource row among the wire fixtures is bound to no task here, so it stays
 * off the 外包 surfaces; those show `outsourceWorkers`. */
function fixtureRosterRow(w: WireMember): Member {
  const { outsource: _unbound, ...row } = mapWithExtras({
    ...w,
    unread_count: unreadCountOf(w.id),
  });
  return row;
}

/** The server lists an outsource member with the same row as everyone else. */
function rosterRowOfWorker(w: OutsourceWorkerView): Member {
  const unreadCount = unreadCountOf(w.id);
  return {
    ...toMember({
      ...structuredClone(MOCK_WIRE_MEMBERS[1]),
      id: w.id,
      kind: "outsource",
      name: w.codename,
      role_key: "",
      role_name: "",
      avatar_url: w.avatarUrl ?? "",
      avatar_state_urls: { idle: "", waiting: "", busy: "", ...w.avatarStateUrls },
      presence: w.presence ?? "offline",
      unread_count: unreadCount,
    }),
    outsource: { ...withWorkerTaskJoin(structuredClone(w)), unreadCount },
  };
}

/** 加速停止 stamps the SAME two-armed clock on a member and on an outsource
 * worker, so the two mocks must not drift apart either — server-side both DTOs
 * now read the ONE `winddownDeadlineOf` (T-14 item 3), and before that fix the
 * worker mock's silence about `refocus_deadline` was accidentally right because
 * the server also answered 0. It is this change that made it a divergence, on
 * exactly the field the change is about, in the file a cockpit developer reads
 * first — so the arithmetic lives in one place here rather than being spelled
 * twice.
 *
 * `since === null` means "leave the existing stamp alone": the 下線 arm is
 * anchored on the stop that is ALREADY open (`desired_state=offline`), so it
 * only adds the ceiling. The 換手 arm opens the window here and stamps both.
 * The grace mirrors the server's shipped default (StoppingTimeoutSecs), the
 * same literal both arms used before this helper existed. */
function acceleratedStopStamps(windingDownToOffline: boolean): {
  since: number | null;
  deadline: number;
} {
  const graceSecs = 120;
  const now = Date.now() / 1000;
  return windingDownToOffline
    ? { since: null, deadline: now + graceSecs }
    : { since: now, deadline: now + graceSecs };
}

const MOCK_SESSION_ALIVE_RECEIPT =
  "session_alive: it was already running — Wake left that session alone and " +
  "dispatched nothing. Its work, and any Accelerated stop or Refocus already under way on " +
  "it, are untouched. To end the current session and start a fresh one, press " +
  "Force stop first, then Wake";

function findWire(id: string): WireMember {
  const w = wireMembers.find((m) => m.id === id);
  if (!w) throw new Error(`mock: member not found: ${id}`);
  return w;
}

/** GET /api/members/{id} serves removed rows too (released outsource,
 * dismissed staff) — all but a removed warden. */
function isReadableByMemberId(w: WireMember): boolean {
  return !(w.roster_status === "removed" && w.kind === "warden");
}

/** Resume-summary target parity with the server (T-4595): the ONE member verb
 * the owner released to workers resolves member ∪ outsource — the server's
 * `resolveResumeSummaryTarget` is deliberately `resolveMember` WITHOUT the
 * kind='outsource' fold, so an `ow-` id is a 200 here, not a 404.
 *
 * Same shape as `findScheduleRecipient` (the other verb with this resolver) on
 * purpose: two resolvers for one rule already invites drift; a third spelling
 * would guarantee it.
 *
 * 🔴 A NARROWER RESOLVER IS NOT THE ONLY THING THIS PARITY NEEDS. Letting the
 * id through is worth nothing while the snapshot's own task filter still
 * excludes the worker's rows — the card would just trade "讀取喚醒快照失敗" for
 * an empty task list, which is a second wrong picture wearing the first one's
 * clothes. See the executor filter in getMemberResumeSummary. */
function findResumeSummaryTarget(memberId: string): void {
  if (wireMembers.some((m) => m.id === memberId)) return;
  if (outsourceWorkers.some((w) => w.id === memberId)) return;
  throw mockApiError(
    `http 404 for /api/members/${memberId}/resume-summary`,
    404,
    `member '${memberId}' not found`
  );
}

/** Render an epoch second the way the SERVER renders `ts_display` /
 * `generated_at`: `YYYY-MM-DD HH:MM:SS ±HH:MM`, date ALWAYS written (a reader
 * of a hand-off must be able to tell 昨天 from 上週 without knowing what day
 * the snapshot was taken), and the zone offset carried IN the string because
 * the studio has no configured timezone setting.
 *
 * 🔴 This lives in the mock — the API seam — precisely so the COMPONENT never
 * grows one. The panel prints the string it is given; the only formatter in
 * the cockpit is the one that stands in for the server. */
function mockTsDisplay(ts: number): string {
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  const offMin = -d.getTimezoneOffset();
  const sign = offMin < 0 ? "-" : "+";
  const abs = Math.abs(offMin);
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ` +
    `${sign}${p(Math.floor(abs / 60))}:${p(abs % 60)}`
  );
}

/** Resolve a chat participant id to its DISPLAY name the way the server's
 * `from_name` / `to_name` do: through the roster, ANY status (a dismissed
 * member still reads by name). Returns "" when the id resolves to nothing —
 * the HONEST empty. It deliberately does NOT fall back to the id: a reader
 * could then not tell "no name on file" from "the name really is that id". */
function resumeDisplayNameOf(id: string): string {
  const m = wireMembers.find((w) => w.id === id);
  if (m) return m.name;
  const w = outsourceWorkers.find((o) => o.id === id);
  if (w) return w.codename;
  return "";
}

// ── mock owner credential + settings state (B3) ─────────────────────────────
// The mock boots "installed": password set (AuthGate's mock mode never shows
// the first-run page anyway), default settings. Same validation rules as the
// server so the UI's error paths are exercisable offline.
let mockPasswordSet = true;
let mockPassword = "mock-password";
// The mock's TOTP state, mirroring the server's three settings keys. It boots
// with NO factor armed, which is what a fresh install looks like.
//
// The mock cannot compute real TOTP codes (no crypto here, and a test that had
// to generate one would be testing HMAC, not the UI). It accepts one fixed
// code instead — the same substitution the mock already makes for the claim
// token. What the UI needs to be exercisable offline is the STATE MACHINE
// (pending → armed → off) and the refusals, and those are faithful.
// The ship-dark feature flag. Boots OFF, exactly like a real install that has
// never opted in — so the mock cockpit shows what an untouched studio shows.
let mockMfaOffered = false;
let mockMfaActive = false;
let mockMfaPending = false;
const MOCK_TOTP_CODE = "123456";
// Passkeys: the mock cannot verify a WebAuthn signature, so finish accepts any
// credential JSON for the ceremony it was begun with. The state machine and
// the refusals (wrong password, unknown ceremony, blank name, unknown id) are
// the server's.
let mockPasskeys: WirePasskey[] = [];
let mockPasskeyCeremony: string | null = null;
let mockPasskeySeq = 0;
const MOCK_PASSKEY_LIMIT = 20;
const MOCK_TOTP_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const DEFAULT_MOCK_SETTINGS = {
  owner_token_ttl: 86400,
  agent_token_ttl: 604800,
  handover_pct: 50,
  notice_pct: 40,
  codex_compaction_threshold: 3,
  codex_notice_round: 2,
  monitoring_refresh_seconds: 5,
  // 加速停止 grace — mirrors the server's shipped default (StoppingTimeoutSecs).
  accelerated_grace_secs: 120,
  // Mirrors the server's shipped reassign handover timeout.
  reassign_handover_timeout_secs: 1800,
  runtime_login_check_interval_secs: 300,
  runtime_login_recheck_interval_secs: 30,
  disk_usage_interval_secs: 3600,
  log_keep_days: LOG_KEEP_DAYS_DEFAULT,
  // T-fc53 warden credential lifetime — mirrors the server's shipped default
  // (30 days). Hard-coded rather than derived so the mock still shows the fleet
  // default the day someone changes the constant on only one side.
  warden_credential_lifetime_secs: 2592000,
  // M3 global outsource cap — mirrors the server's code-side default (3).
  outsource_max_parallel: 3,
  task_due_soon_lead_minutes: DEFAULT_DUE_SOON_LEAD_MINUTES,
  // T-ae38 document size caps — mirror the server's shipped defaults, which
  // this module already imports rather than restating (Duty has its own,
  // smaller one; the other three share).
  doc_cap_chars_duty: DOC_CAP_CHARS_DEFAULTS.duty,
  doc_cap_chars_insight: DOC_CAP_CHARS_DEFAULTS.insight,
  doc_cap_chars_manual_sop: DOC_CAP_CHARS_DEFAULTS.manualSop,
  // T-791e added the two boot-context caps to the SAME settings surface, so the
  // mock has to serve them or it is answering a settings DTO the server does
  // not send. They mirror the same shipped defaults foldBootDoc reports as
  // `cap_chars` — one number per kind, and the boot-sequence one is ONE cap
  // across both runtimes. `capForKind` routes to them, so the version list's
  // un-restorable marking is judged against these.
  doc_cap_chars_system_interaction:
    BOOT_DOC_CAP_CHARS_DEFAULTS.system_interaction,
  doc_cap_chars_boot_sequence: BOOT_DOC_CAP_CHARS_DEFAULTS.boot_sequence,
  doc_cap_chars_offboard: BOOT_DOC_CAP_CHARS_DEFAULTS.offboard,
  // T-c9b4 wake-snapshot chat budget. Served here for the same reason as the
  // caps above — a settings DTO missing a field the server always sends is a
  // mock the page can go green against while the real one breaks.
  chat_budget_chars: CHAT_BUDGET_CHARS_DEFAULT,
  // T-119 step-note cap, served for the same reason as everything above.
  step_note_cap_chars: STEP_NOTE_CAP_CHARS_DEFAULT,
  secret_card_unretrieved_ttl_secs: SECRET_CARD_UNRETRIEVED_TTL_SECS_DEFAULT,
  secret_card_retrieved_retention_secs: SECRET_CARD_RETRIEVED_RETENTION_SECS_DEFAULT,
  lore_cap_chars_role: LORE_CAP_CHARS_DEFAULTS.role,
  lore_cap_chars_manual: LORE_CAP_CHARS_DEFAULTS.manual,
  lore_cap_chars_title: LORE_CAP_CHARS_DEFAULTS.title,
  lore_cap_chars_body: LORE_CAP_CHARS_DEFAULTS.body,
  // T-8 backup retention N, served for the same reason as everything above: a
  // settings DTO missing a field the server always sends is a mock the page can
  // go green against while the real one breaks.
  backup_retain: BACKUP_RETAIN_DEFAULT,
  backup_interval_secs: BACKUP_INTERVAL_SECS_DEFAULT,
  // The two software-update toggles — both OFF out of the box, like a
  // never-set server (a release build's first claim turns auto-update on;
  // the mock does not model that). Updates come from GitHub Releases; there is
  // no updater server to configure any more.
  updater_receive_beta: false,
  updater_auto_update: false,
  updater_check_interval_secs: 300,
  // ON out of the box, like a never-set server.
  updater_announce_features: true,
  // OFF out of the box, like a never-set server: the boot documents are locked.
  developer_mode: false,
  // Owner nickname (T-0b41) — "" out of the box, mirroring the server (the
  // profile pill shows the localized default until the owner sets a nickname).
  owner_name: "",
  owner_avatar_url: "",
  // 建議回覆 (T-122; the 傳承 list T-33) — EVERY list empty out of the box,
  // mirroring the server. Empty means the box shows no chips at all, which is
  // the state a fresh install is in. Written through api/suggestedReplies.ts so
  // the field names still live in exactly one module.
  [SUGGESTED_REPLIES_REPLY_CARD_FIELD]: [] as string[],
  [SUGGESTED_REPLIES_TASK_MESSAGE_FIELD]: [] as string[],
  [SUGGESTED_REPLIES_LORE_MESSAGE_FIELD]: [] as string[],
  [SUGGESTED_REPLIES_CHAT_FIELD]: [] as string[],
  push_contact_email: "",
  // Cockpit display prefs — mirroring a newly claimed server: the default
  // theme set, its schedule and display theme, seasonal on; the language is
  // "" (the frontend keeps its localStorage cache / default English).
  display_theme: DEFAULT_DISPLAY_THEME as string,
  display_language: "",
  // Layout width (T-756f) — OFF out of the box, mirroring the server (the
  // cockpit ships with the narrow centred column).
  display_wide: false,
  display_seasonal_theme: true,
  display_theme_schedule: DEFAULT_THEME_SCHEDULE.map((e) => ({ ...e })) as {
    start: string;
    theme: string;
  }[],
  display_theme_set: DEFAULT_THEME_SET as string,
  external_card_look: "theme" as ExternalCardLook,
  // The first-run onboarding report (T-ba62). Null in the mock and staying
  // that way: mock mode is a healthy studio, and a seeded FAILED report would
  // hang the "your studio is broken" banner over every mock page. Declared
  // rather than omitted so `onboarding_dismissed` below has something real to
  // write to when a caller does seed one.
  onboarding: null as WireServerSettings["onboarding"],
};

// ── Themes (T-83ef): their OWN store, keyed by id ────────────────────────────
//
// A Map, not an array: the endpoints are all per-id, and Map keeps INSERTION
// order — which is what makes "a replace keeps the theme's position in the
// list, a create appends" fall out for free instead of being re-implemented
// (and re-broken) here. `order_idx` on the write receipt is the key's index in
// that order. Themes no longer ride on settings at all: `custom_themes` is
// gone from SettingsDTO, so the mock must not keep a second copy of them
// there either — one store, or the two would disagree.
const mockThemes = new Map<string, ThemeBundle>();
let mockCustomThemeSets: ThemeSet[] = [];

/** The saved theme ids, for the `display_theme` check ("" | office | a saved
 * id). Reads the theme STORE, never a settings field — after T-83ef there is
 * no settings field left to read. */
function mockThemeIds(): Set<string> {
  return new Set(mockThemes.keys());
}

/** Mirror of the server's per-document size/cap reporting (T-3aeb). Runes, not
 * UTF-16 units — same reason docCap.ts spells it [...s].length.
 *
 * T-ae38: the cap is per SEGMENT, so the caller names which one it is judged
 * by. Passing the wrong one here would make the mock disagree with the server
 * about a doc's remaining budget — the one thing this helper exists to keep
 * honest. */
function docSizeFields(text: string, cap: "duty" | "insight" | "manualSop") {
  return {
    size_chars: [...text].length,
    cap_chars: {
      duty: mockServerSettings.doc_cap_chars_duty,
      insight: mockServerSettings.doc_cap_chars_insight,
      manualSop: mockServerSettings.doc_cap_chars_manual_sop,
    }[cap],
  };
}
let mockServerSettings = { ...DEFAULT_MOCK_SETTINGS };

/** The User Language block both boot folds staple between 系統互動 and User
 * additions — mirrors the server's userLanguageBlock (assets.go): the folded
 * user_language document, then the glossary; "" when both are blank. */
function mockUserLanguageBlock(): string {
  const parts = (["user_language", "term_glossary"] as const)
    .map((kind) => foldBootDoc(kind, "global").text.trim())
    .filter((text) => text !== "");
  return parts.length === 0 ? "" : `# User Language\n\n${parts.join("\n\n")}`;
}

const MOCK_CLAIM_TOKEN = "mock-claim-token";
const TOKEN_TTL_CHOICES = new Set([43200, 86400, 604800, 2592000]);

// M4 回呼端點 — an in-memory store keyed by member id. Seeded with one endpoint
// on mira (the mockup's `pr-event`) so the panel renders a populated section.
const mockWebhooks = new Map<string, WebhookEndpoint[]>([
  [
    "mira",
    [
      {
        endpointId: "pr-event",
        purpose: "回報 PR 結果",
        status: "enabled",
        createdTs: Date.now() / 1000 - 3600,
        token: "mock-webhook-token-pr-event-000000000000",
        platform: "generic",
        hasSigningSecret: false,
        // Simulated observability counters so the panel's per-row stats line
        // renders a populated state in mock mode (server parity: /in counts).
        lastReceivedTs: Date.now() / 1000 - 300,
        deliveredCount: 12,
        droppedCount: 2,
        lastDropReason: "sig_failed",
      },
    ],
  ],
]);

/** Write-only signing-secret vault, keyed `${memberId}\u0000${endpointId}`. The
 * plaintext lives HERE only — it is NEVER placed on a returned WebhookEndpoint
 * (mirrors the server, which exposes only `has_signing_secret`).
 *
 * The separator is written as the ESCAPE `\u0000`, never as a literal NUL
 * byte in this file. Identical at runtime, but a literal NUL makes grep treat
 * the whole 118 KB file as binary and report ZERO matches with exit 1 — no
 * "Binary file matches" line, no warning. That silent false negative has
 * already cost two people a search each. Keep it escaped. */
const mockWebhookSecrets = new Map<string, string>();
function secretKey(memberId: string, endpointId: string): string {
  return `${memberId}\u0000${endpointId}`;
}

/** Simulated /in debug ring buffer, keyed `"<memberId> <endpointId>"` (server
 * parity: last 5 raw requests, newest first). Only the seeded endpoint carries
 * traffic; fresh endpoints honestly read empty. */
const mockWebhookRequests = new Map<string, WebhookRequestLog[]>([
  [
    "mira pr-event",
    [
      {
        ts: Date.now() / 1000 - 300,
        outcome: "delivered",
        headers: JSON.stringify({
          "Content-Type": ["application/json"],
          "User-Agent": ["GitHub-Hookshot/8d2e6a1"],
          "X-Github-Event": ["pull_request"],
        }),
        body: '{"action":"closed","number":42,"pull_request":{"merged":true,"title":"Fix login redirect"}}',
        truncated: false,
      },
      {
        ts: Date.now() / 1000 - 2100,
        outcome: "dropped:sig_failed",
        headers: JSON.stringify({
          "Content-Type": ["application/json"],
          "User-Agent": ["curl/8.6.0"],
        }),
        body: '{"probe":true}',
        truncated: false,
      },
      {
        ts: Date.now() / 1000 - 5400,
        outcome: "delivered",
        headers: JSON.stringify({
          "Content-Type": ["application/json"],
          "User-Agent": ["GitHub-Hookshot/8d2e6a1"],
          "X-Github-Event": ["pull_request"],
        }),
        body:
          '{"action":"opened","number":42,"pull_request":{"title":"Fix login redirect","body":"' +
          "Long description ".repeat(40) +
          '"}}',
        truncated: true,
      },
      {
        ts: Date.now() / 1000 - 9000,
        outcome: "dropped:disabled",
        headers: JSON.stringify({
          "Content-Type": ["application/json"],
          "User-Agent": ["GitHub-Hookshot/8d2e6a1"],
        }),
        body: '{"action":"synchronize","number":41}',
        truncated: false,
      },
      {
        ts: Date.now() / 1000 - 12600,
        outcome: "ping",
        headers: JSON.stringify({
          "Content-Type": ["application/json"],
          "User-Agent": ["GitHub-Hookshot/8d2e6a1"],
          "X-Github-Event": ["ping"],
        }),
        body: '{"zen":"Keep it logically awesome.","hook_id":512001}',
        truncated: false,
      },
    ],
  ],
]);

function mockWebhookToken(): string {
  return (
    "mock-" +
    Array.from({ length: 32 }, () =>
      Math.floor(Math.random() * 36).toString(36)
    ).join("")
  );
}

// T-f059 定期訊息 — an in-memory store keyed by member id, the webhook store's
// clock-driven twin. Seeded with one schedule on mira so the panel's section
// renders populated offline.
const mockScheduledMessages = new Map<string, ScheduledMessage[]>([
  [
    "mira",
    [
      {
        id: "sch-0a1b2c3d4e5f",
        memberId: "mira",
        label: "每日巡檢",
        body: "早安,請看一下昨天的 CI 有沒有紅的,有的話開一張票。",
        cadence: "daily",
        dayOfWeek: 0,
        dayOfMonth: 1,
        hour: 9,
        minute: 0,
        // Empty for every non-custom cadence (server parity, T-49e7).
        customMonths: [],
        customDays: [],
        customHours: [],
        customMinutes: [],
        timezone: "Asia/Taipei",
        status: "enabled",
        lastFiredSlot: "2026-08-10T09:00+08:00",
        lastFiredTs: Date.now() / 1000 - 7200,
        createdTs: Date.now() / 1000 - 86400,
      },
    ],
  ],
]);

function mockScheduleId(): string {
  return (
    "sch-" +
    Array.from({ length: 12 }, () =>
      Math.floor(Math.random() * 16).toString(16)
    ).join("")
  );
}

/** The delivery cursor a freshly created mock schedule carries.
 *
 * ⚠️ The mock runs NO tick loop, so this value is never compared against
 * anything and cannot decide a delivery — it exists only so the row's shape is
 * populated the way the server's is (the DTO says the cursor is never empty for
 * a live schedule). It is deliberately NOT the server's "most recently elapsed
 * slot" computation: reproducing that here would imply a fidelity the mock does
 * not have. */
function mockScheduleSlot(s: {
  hour?: number;
  minute?: number;
  timezone: string;
}): string {
  const hh = String(s.hour ?? 0).padStart(2, "0");
  const mm = String(s.minute ?? 0).padStart(2, "0");
  let day = new Date().toISOString().slice(0, 10);
  try {
    // sv-SE renders as YYYY-MM-DD, so the zone's own calendar day comes out
    // without any hand-rolled formatting.
    day = new Intl.DateTimeFormat("sv-SE", { timeZone: s.timezone }).format(
      new Date()
    );
  } catch {
    // unknown zone — the create path below already rejects it; fall back to the
    // UTC day rather than inventing an offset
  }
  return `${day}T${hh}:${mm}`;
}

/** Server parity for all four `custom` sets: duplicates collapse and the set
 * is stored sorted, so two orderings of the same choice compare equal — which
 * is what stops a caller that sends the whole form back on every save from
 * re-aiming the delivery cursor. */
function sortedSet(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

/** The whole year, listed — mock twin of the server's `allCustomMonths`. It is
 * a LISTED set and never a nil "means everything" sentinel, for the same reason
 * the server refuses to have one: every other set reads emptiness as "the
 * caller said nothing". */
function allMockMonths(): number[] {
  return Array.from({ length: 12 }, (_, i) => i + 1);
}

/** Mock twin of the server's `resolveCustomMonths` — the ONE place in this file
 * where an ABSENT field carries a meaning, and the three questions are asked in
 * the same order as there:
 *
 *   sent given        honour it VERBATIM, `[]` included — validation refuses
 *                     that, and substituting all twelve for it would erase the
 *                     difference the 422 exists to state.
 *   not custom        no months are read; keep whatever is stored (nothing on a
 *                     create, the parked set on a PATCH that left `custom`).
 *   stored non-empty  an existing choice the caller did not touch.
 *
 * Only when all three fall through does the all-twelve default apply: a
 * `custom` create, or a PATCH that switches a never-custom row to `custom`.
 * That is what keeps a client written before round 2 working — it never sends
 * the field, and its schedules always did mean every month. */
function resolveMockMonths(
  cadence: string,
  stored: number[],
  sent: number[] | undefined
): number[] {
  if (sent !== undefined) return sent;
  if (cadence !== "custom") return stored;
  if (stored.length > 0) return stored;
  return allMockMonths();
}

/** Recipient parity with the server (T-f059): a schedule may bind to an
 * assistant OR an `ow-` outsource worker — the recipient rule ordinary chat
 * uses, NOT `resolveMember`, which excludes outsource. */
function findScheduleRecipient(memberId: string): void {
  if (wireMembers.some((m) => m.id === memberId)) return;
  if (outsourceWorkers.some((w) => w.id === memberId)) return;
  throw mockApiError(
    `http 404 for /api/members/${memberId}/scheduled-messages`,
    404,
    `member '${memberId}' not found`
  );
}

/** Webhook owner parity with the server: the endpoints resolve `anyMember`, so
 * an `ow-` worker owns them like a member does, until it is released. */
function findWebhookOwner(memberId: string): void {
  if (wireMembers.some((m) => m.id === memberId)) return;
  if (outsourceWorkers.some((w) => w.id === memberId && w.status !== "released")) return;
  throw mockApiError(
    `http 404 for /api/members/${memberId}/webhooks`,
    404,
    `member '${memberId}' not found`
  );
}

/** Server 422 parity for the create/patch slot fields. */
function validateSchedulePart(
  memberId: string,
  part: {
    body?: string;
    cadence?: string;
    dayOfWeek?: number;
    dayOfMonth?: number;
    hour?: number;
    minute?: number;
    customMonths?: number[];
    customDays?: number[];
    customHours?: number[];
    customMinutes?: number[];
    timezone?: string;
  },
  // The cadence the row ends up on. On create that is `part.cadence`; on patch
  // the stored one unless this request changes it. It matters because the
  // empty-set rule is cadence-scoped on the server — see below.
  cadenceInEffect?: string
): void {
  const bad = (detail: string) => {
    throw mockApiError(
      `http 422 for /api/members/${memberId}/scheduled-messages`,
      422,
      detail
    );
  };
  if (part.body !== undefined && part.body.trim() === "")
    bad("body must not be blank");
  if (
    part.cadence !== undefined &&
    !["daily", "weekly", "monthly", "custom"].includes(part.cadence)
  )
    bad("cadence must be one of daily / weekly / monthly / custom");
  // All four `custom` sets are EXPLICIT: an empty set is a 422 rather than a
  // silent "all" or a silent "never", because a schedule that always fires and
  // one that never fires must not be one keystroke apart.
  //
  // 🔴 That refusal is CADENCE-SCOPED, and the mock must scope it the same way
  // or it is stricter than the server it stands in for. The server folds an
  // empty array to nil on the way in (intSliceOrNil) and only judges the sets
  // when the cadence is `custom`, so `{"cadence":"daily","custom_days":[]}` is
  // accepted there. A mock that refuses it teaches the caller a rule the wire
  // does not have.
  const cadence = cadenceInEffect ?? part.cadence;
  const set = (
    name: string,
    values: number[] | undefined,
    lo: number,
    hi: number,
    hint = ""
  ) => {
    if (values === undefined) return;
    if (values.length === 0 && cadence === "custom")
      bad(`${name} must not be empty${hint}`);
    for (const v of values) {
      if (!Number.isInteger(v) || v < lo || v > hi)
        bad(`${name} must be ${lo}-${hi}`);
    }
  };
  // 🔴 By the time a set reaches here the absent-months rule has already been
  // applied (resolveMockMonths), so an empty months array can only mean the
  // caller really sent `[]` — which is the 422 the server states, hint and all.
  set(
    "custom_months",
    part.customMonths,
    1,
    12,
    " (to mean every month, OMIT the field entirely rather than sending [])"
  );
  set("custom_days", part.customDays, 1, 31);
  set("custom_hours", part.customHours, 0, 23);
  set("custom_minutes", part.customMinutes, 0, 59);
  if (part.hour !== undefined && (part.hour < 0 || part.hour > 23))
    bad("hour must be 0-23");
  if (part.minute !== undefined && (part.minute < 0 || part.minute > 59))
    bad("minute must be 0-59");
  if (
    part.dayOfWeek !== undefined &&
    (part.dayOfWeek < 0 || part.dayOfWeek > 6)
  )
    bad("day_of_week must be 0-6");
  if (
    part.dayOfMonth !== undefined &&
    (part.dayOfMonth < 1 || part.dayOfMonth > 31)
  )
    bad("day_of_month must be 1-31");
  if (part.timezone !== undefined) {
    if (part.timezone.trim() === "") bad("timezone must not be blank");
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: part.timezone });
    } catch {
      bad(`unknown timezone '${part.timezone}'`);
    }
  }
}

/** Server parity for the round-2 half of "a schedule must be able to fire"
 * (T-49e7): four non-empty, in-range sets can still name a date no calendar
 * ever has. months {2} × days {31} passes every other check, renders as a
 * perfectly ordinary card, and delivers nothing for the rest of time — the same
 * failure the empty-set 422 exists to refuse, reached through the month set.
 *
 * 🔴 February counts as 29, so months {2} × days {29} — a deliberate leap-year
 * schedule — stays legal. The refusal fires only when NO (month, day) pair is
 * possible in any year at all. Mirrors `scheduledMessageMonthDayFeasible`. */
function requireAPossibleDate(
  memberId: string,
  months: number[],
  days: number[]
): void {
  if (months.length === 0 || days.length === 0) return;
  const longest = Math.max(
    ...months.map((m) => (m === 2 ? 29 : [4, 6, 9, 11].includes(m) ? 30 : 31))
  );
  const earliest = Math.min(...days);
  if (earliest <= longest) return;
  throw mockApiError(
    `http 422 for /api/members/${memberId}/scheduled-messages`,
    422,
    `custom_months [${months.join(", ")}] and custom_days [${days.join(", ")}] never occur ` +
      `together, so this schedule could never fire: the longest of the chosen months has ` +
      `${longest} days, and the earliest day chosen is the ${earliest}. Pick a day one of ` +
      `these months actually has, or add a month that has this day. (February counts as 29 ` +
      `days, so February with the 29th is allowed and fires in leap years only.)`
  );
}

/** The CONDITIONAL half of the create/patch 422 (T-49e7): which fields a
 * cadence cannot do without. `daily`/`weekly`/`monthly` fire at the single
 * reading `hour`/`minute` names, so omitting either is a 422 and never a silent
 * midnight; `custom` fires where the four sets intersect, so it needs
 * `custom_days`/`custom_hours`/`custom_minutes` (from the request, or already
 * stored on the row being patched).
 *
 * 🔴 Months are NOT among them, and this function does not check them at all.
 * They arrive already resolved (resolveMockMonths), so an omitted
 * `custom_months` is the whole year and an explicit `[]` has already been
 * refused by validateSchedulePart — a months branch here could not be reached
 * from either caller. A guard with no discriminating power reads like a second
 * layer of protection that is not there. */
function requireCadenceFields(
  memberId: string,
  cadence: ScheduleCadence,
  have: {
    hour?: number;
    minute?: number;
    customDays?: number[];
    customHours?: number[];
    customMinutes?: number[];
  }
): void {
  const bad = (detail: string) => {
    throw mockApiError(
      `http 422 for /api/members/${memberId}/scheduled-messages`,
      422,
      detail
    );
  };
  if (cadence === "custom") {
    if (!have.customDays?.length) bad("custom_days is required for cadence custom");
    if (!have.customHours?.length)
      bad("custom_hours is required for cadence custom");
    if (!have.customMinutes?.length)
      bad("custom_minutes is required for cadence custom");
    return;
  }
  if (have.hour === undefined) bad(`hour is required for cadence ${cadence}`);
  if (have.minute === undefined) bad(`minute is required for cadence ${cadence}`);
}

// T-7fa1 staged *_pending responses. The mock has no wardens, so it can never
// PRODUCE a real undelivered dispatch — but the UI branch that consumes one has
// to be reachable, both from vitest and from a dev-server screenshot run. These
// two flags are the honest seam: OFF by default (the mock's normal, landing
// behaviour), flipped only by an explicit test/dev hook.
let activationPendingNext = false;
let relocationPendingNext = false;
// Mock parity for the wind-down half of the relocate verdict (T-927a). The mock
// has no live agent to wind down, so this is staged rather than derived — same
// shape as relocationPendingNext, and equally sticky.
let relocationDeferredNext = false;

// The id shape is PRODUCTION'S, not a short stand-in: the server mints
// "k-" + 16 hex (keyring.go newKeyID). A mock that models a narrower row than
// the real one is a mock that hides layout defects from every guard mounted on
// it — which is exactly what happened the first time this fixture was written
// with "k-mock0". `created_ts: 0` is likewise the real convention, not a
// placeholder: it is how an install that predates the ring reports a key whose
// creation time was never recorded, so the card's "unknown" branch is exercised
// by default.
const MOCK_WIRE_CHANNEL_STATUS: WireChannelStatus = {
  enforce: false,
  channel_available: true,
  migration_complete: true,
  unmigrated_machines: [],
  unmigrated_members: [],
  machines: [],
};
let mockChannelStatus = structuredClone(MOCK_WIRE_CHANNEL_STATUS);
let mockChannelAskSent = false;
/** The measurement each machine's last disk-cleanup message named. */
let mockDiskCleanupAsked = new Map<string, number>();
/** The pinned and active entries as the last lore-cleanup message found them. */
let mockLoreCleanupAsked = "";

const MOCK_WIRE_SIGNING_KEYS: WireSigningKeys["keys"] = [
  { key_id: "k-a1b2c3d4e5f60718", created_ts: 0, is_signing: true },
];
let mockSigningKeys: WireSigningKeys["keys"] = structuredClone(
  MOCK_WIRE_SIGNING_KEYS,
);

// Mock rows never hold a value: no route shows the owner a stored secret, and
// keeping one nobody can read would only invite a component to start showing it.
const MOCK_WIRE_SECRETS: WireSecret[] = [
  {
    id: "sec-00000000000a",
    name: "GitHub deploy token",
    note: "Only for pushing release tags.",
    created_ts: 1760000000,
    updated_ts: 1760000000,
    last_accessed_ts: 1760000600,
  },
];
let mockSecrets: WireSecret[] = structuredClone(MOCK_WIRE_SECRETS);

interface MockBlob {
  filename: string;
  mime: string;
  text: string | null;
  /** A `data:` URI of the bytes, so a message carrying this blob can show it
   * (the mock has no served blob endpoint). */
  url?: string;
  /** In bytes. */
  size?: number;
}

/** The stored attachment views a write's `{id}` references name — an unknown
 * id is the server's 400. */
function mockReferencedAttachments(
  inputs: ChatAttachmentInput[] | undefined,
  where: string,
): ChatAttachmentView[] {
  return (inputs ?? []).map((att) => {
    const blob = mockBlobs[att.id];
    if (!blob) {
      throw mockApiError(`http 400 for ${where}`, 400, `attachment '${att.id}' not found`);
    }
    return {
      id: att.id,
      url: blob.url ?? `/api/chat/attachment/${att.id}`,
      filename: blob.filename,
      mime: blob.mime,
      isImage: blob.mime.startsWith("image/"),
    };
  });
}

const MOCK_SHARED_DOC_KEEP = 3;
const MOCK_WIRE_SHARED_DOCS: WireSharedDoc[] = [
  {
    id: "sd-3f9a2c71b0e4",
    kind: "file",
    attachment_id: "att-5d0c11a2b3c4",
    name: "Review Rule",
    description: "PR 審查時逐項核對的規則與退件標準",
    filename: "review-rule.md",
    mime: "text/markdown",
    url: "/api/chat/attachment/att-5d0c11a2b3c4",
    created_ts: 1762900000,
    created_by: "mira",
    updated_ts: 1763366700,
    updated_by: "mira",
    version_count: 2,
  },
  {
    id: "sd-0c41e97a2b58",
    kind: "link",
    attachment_id: "att-9e8d7c6b5a40",
    name: "API 規格",
    description: "GitHub 上的 spec/openapi.json，改 wire 前先讀",
    filename: "",
    mime: "text/uri-list",
    url: "https://github.com/example/officraft/blob/main/spec/openapi.json",
    created_ts: 1761600000,
    created_by: "mira",
    updated_ts: 1761648240,
    updated_by: "mira",
    version_count: 1,
  },
];
const MOCK_SHARED_DOC_BLOBS: Record<string, MockBlob> = {
  "att-5d0c11a2b3c4": {
    filename: "review-rule.md",
    mime: "text/markdown",
    text: "# Review Rule\n\n1. 範圍：變更檔案逐一說得出必要性。\n2. 測試：新行為有測試。\n",
  },
  "att-5d0c11a2b3b0": {
    filename: "review-rule.md",
    mime: "text/markdown",
    text: "# Review Rule\n\n1. 範圍：變更檔案逐一說得出必要性。\n",
  },
};
const MOCK_WIRE_SHARED_DOC_VERSIONS: Record<string, WireSharedDocVersion[]> = {
  "sd-3f9a2c71b0e4": [
    {
      id: 1,
      kind: "file",
      attachment_id: "att-5d0c11a2b3b0",
      name: "Review Rule",
      description: "PR 審查時逐項核對的規則與退件標準",
      filename: "review-rule.md",
      mime: "text/markdown",
      url: "/api/chat/attachment/att-5d0c11a2b3b0",
      created_ts: 1762900000,
      created_by: "mira",
    },
  ],
};
let mockSharedDocs: WireSharedDoc[] = structuredClone(MOCK_WIRE_SHARED_DOCS);
let mockSharedDocVersions: Record<string, WireSharedDocVersion[]> =
  structuredClone(MOCK_WIRE_SHARED_DOC_VERSIONS);
let mockBlobs: Record<string, MockBlob> = structuredClone(MOCK_SHARED_DOC_BLOBS);
let mockSharedDocVersionSeq = 100;
// Who wrote each doc's current content, and when: the server keeps this off the
// wire and stamps a retained version with it, so a rename never re-attributes it.
let mockSharedDocContentStamps: Record<string, { ts: number; by: string }> = {};

function mockSharedDocContentStamp(row: WireSharedDoc): { ts: number; by: string } {
  return mockSharedDocContentStamps[row.id] ?? { ts: row.updated_ts, by: row.updated_by };
}

function mockHex12(): string {
  return Math.random().toString(16).slice(2, 14).padEnd(12, "0");
}

function mockSharedDocOrThrow(method: string, path: string, id: string): WireSharedDoc {
  const row = mockSharedDocs.find((d) => d.id === id);
  if (!row) {
    throw mockApiError(`http 404 for ${method} ${path}`, 404, `file '${id}' not found`);
  }
  return row;
}

function mockSharedDocNameOrThrow(method: string, path: string, name: string) {
  const n = Array.from(name).length;
  if (n > 128) {
    throw mockApiError(
      `http 400 for ${method} ${path}`,
      400,
      `file name is ${n} chars, over the 128-char limit`,
    );
  }
}

function mockSharedDocContent(
  kind: string,
  attachmentId: string | undefined,
  url: string | undefined,
): Pick<WireSharedDoc, "attachment_id" | "filename" | "mime" | "url"> {
  if (kind === "link") {
    const id = `att-${mockHex12()}`;
    mockBlobs[id] = { filename: "", mime: "text/uri-list", text: url ?? "" };
    return { attachment_id: id, filename: "", mime: "text/uri-list", url: url ?? "" };
  }
  const id = attachmentId ?? "";
  const blob = mockBlobs[id];
  return {
    attachment_id: id,
    filename: blob?.filename ?? "",
    mime: blob?.mime ?? "",
    url: `/api/chat/attachment/${id}`,
  };
}

function mockSharedDocVersionOf(row: WireSharedDoc): WireSharedDocVersion {
  const stamp = mockSharedDocContentStamp(row);
  return {
    id: ++mockSharedDocVersionSeq,
    kind: row.kind,
    attachment_id: row.attachment_id,
    name: row.name,
    description: row.description,
    filename: row.filename,
    mime: row.mime,
    url: row.url,
    created_ts: stamp.ts,
    created_by: stamp.by,
  };
}

function mockSecretOrThrow(method: string, id: string): WireSecret {
  const row = mockSecrets.find((s) => s.id === id);
  if (!row) {
    throw mockApiError(
      `http 404 for ${method} /api/secrets/${id}`,
      404,
      `no secret '${id}'`,
    );
  }
  return row;
}

/** Server parity for PUT/DELETE /api/members/{id}/avatar: one slot per
 * (member, state), the replaced blob URL revoked, and an emptied state map
 * dropped like the wire omits `avatar_state_urls`. */
function setMockAvatar(id: string, state: AvatarState | undefined, url: string): void {
  const worker = outsourceWorkers.find((item) => item.id === id);
  if (worker) {
    if (state === undefined) {
      revokeBlobUrl(worker.avatarUrl);
      worker.avatarUrl = url;
      return;
    }
    const urls = { ...worker.avatarStateUrls };
    revokeBlobUrl(urls[state]);
    if (url) urls[state] = url;
    else delete urls[state];
    worker.avatarStateUrls = Object.keys(urls).length > 0 ? urls : undefined;
    return;
  }
  const member = findWire(id);
  if (state === undefined) {
    revokeBlobUrl(member.avatar_url);
    member.avatar_url = url;
    return;
  }
  const urls = { idle: "", waiting: "", busy: "", ...member.avatar_state_urls };
  revokeBlobUrl(urls[state]);
  urls[state] = url;
  member.avatar_state_urls = Object.values(urls).some(Boolean) ? urls : undefined;
}

function revokeBlobUrl(url: string | undefined): void {
  if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
}

const mockApiImpl = {
  async listMembers(): Promise<Member[]> {
    // Mirror the backend roster: dismissed (status="removed") rows are excluded.
    // `unread_count` is COMPUTED live per member (the same watermark-inverse
    // rule as handle_list_members), overriding the fixture's static 0 — so the
    // mock and http adapters agree by construction.
    return [
      ...wireMembers
        .filter((m) => m.roster_status !== "removed")
        .map((m) => fixtureRosterRow(m)),
      ...outsourceWorkers.map(rosterRowOfWorker),
    ];
  },

  async getMember(id: string): Promise<Member> {
    const worker = outsourceWorkers.find((x) => x.id === id);
    if (worker) return rosterRowOfWorker(worker);
    const w = findWire(id);
    if (!isReadableByMemberId(w)) {
      throw new Error(`mock: member removed: ${id}`);
    }
    // unread_count is COMPUTED here exactly as listMembers computes it — the Go
    // single-member handler runs the same `unreadCountsForRequest` as the list
    // (T-8115 review). Serving the static fixture value instead would make the
    // mock DISAGREE with the server, which is what let a badge regression ship.
    return fixtureRosterRow(w);
  },

  async updateMemberAvatar(
    id: string,
    file: File,
    state?: AvatarState,
  ): Promise<string> {
    const url = URL.createObjectURL(file);
    setMockAvatar(id, state, url);
    emitTopic("member");
    return url;
  },

  async removeMemberAvatar(id: string, state?: AvatarState): Promise<void> {
    setMockAvatar(id, state, "");
    emitTopic("member");
  },

  async updateOwnerAvatar(file: File): Promise<string> {
    const url = URL.createObjectURL(file);
    revokeBlobUrl(mockServerSettings.owner_avatar_url);
    mockServerSettings.owner_avatar_url = url;
    emitTopic("settings");
    return url;
  },

  async removeOwnerAvatar(): Promise<void> {
    if (!mockServerSettings.owner_avatar_url) return;
    revokeBlobUrl(mockServerSettings.owner_avatar_url);
    mockServerSettings.owner_avatar_url = "";
    emitTopic("settings");
  },

  async activateMember(
    id: string,
    machineId?: string,
  ): Promise<MemberActivateResult> {
    if (outsourceWorkers.some((worker) => worker.id === id)) {
      await mockApiImpl.activateOutsourceMember(id, machineId);
      return { activationPending: false };
    }
    // Presence contract: write desired_state=online INTENT and enter WAKING. When a
    // machineId is given, BIND the agent to that machine (persist it on
    // `desired_machine_id`, which carries the machine binding id) — the spawn/wake path
    // and the "move agent" rebind both land here. Without a real agent there is nothing
    // to report presence back, so the mock stays waking (honest) — it never
    // fabricates an online session.
    //
    // T-7fa1: the mock has no wardens, so it can never observe a real undelivered
    // START — the honest default is `activationPending: false` (which is exactly
    // what today's mock behaviour, presence→waking, asserts). `__setMockActivationPending`
    // stages the OTHER branch so the failure UI is reachable without a broken
    // machine.
    const w = findWire(id);
    if (w.presence === "online") {
      w.desired_state = "online";
      w.forced_stop_live = false;
      w.last_op = "start";
      w.last_op_ok = true;
      w.last_op_log = "";
      w.last_op_reason = MOCK_SESSION_ALIVE_RECEIPT;
      w.last_op_at = Date.now() / 1000;
      return { activationPending: false };
    }
    if (activationPendingNext) {
      // Nothing was dispatched: do NOT move presence. A mock that flipped to
      // waking here would reproduce the very lie this ticket removes.
      if (machineId !== undefined) w.desired_machine_id = machineId;
      return { activationPending: true };
    }
    w.desired_state = "online";
    w.forced_stop_live = false;
    w.presence = "waking"; // never optimistic-green — honest waking, not online
    if (machineId !== undefined) w.desired_machine_id = machineId; // permanent rebind
    return { activationPending: false };
  },

  async relocateMember(
    id: string,
    machineId: string,
  ): Promise<MemberRelocateResult> {
    if (outsourceWorkers.some((worker) => worker.id === id)) {
      await mockApiImpl.relocateOutsourceMember(id, machineId);
      return { relocationPending: false, relocationDeferred: false };
    }
    // 改機器 (mirror handle_relocate_member): PLACEMENT ONLY — re-pin
    // `desired_machine_id` and NOTHING else. Unlike activateMember it never
    // touches `desired_state`/presence (a relocate is not a wake). The real
    // backend then reconciles a live member onto the pin; the mock has no live
    // session to migrate, so the re-pin is the whole honest effect.
    const w = findWire(id);
    w.desired_machine_id = machineId;
    // T-7fa1: same honest default as activateMember — the mock has no warden to
    // fail to reach, so the re-pin always "lands" unless a test stages otherwise.
    return {
      relocationPending: relocationPendingNext,
      relocationDeferred: relocationDeferredNext,
    };
  },

  async deactivateMember(id: string): Promise<void> {
    if (outsourceWorkers.some((worker) => worker.id === id)) {
      await mockApiImpl.stopOutsourceMember(id);
      return;
    }
    // Graceful STOP intent: write desired_state=offline. The mock has no live agent to
    // wind down (it is never online), so there is no honest `stopping`/
    // `stopped` phase to enter — a stop / wake-cancel simply falls back to
    // offline. The real backend derives stopping→stopped from a live session's
    // shutdown; the mock never fabricates one.
    const w = findWire(id);
    w.desired_state = "offline";
    w.presence = "offline";
  },

  async resetMemberCost(id: string): Promise<CostResetReceipt> {
    // 成本歸零 (mirror handle_reset_cost): clear BOTH halves of the actor's spend
    // and answer with what was destroyed. Cost lives on the monitoring session
    // row here — MemberDTO carries none — which is also where the real backend's
    // two halves surface, so the mutation lands where the cockpit reads it.
    // An id with no session row — a member that has left, as the server accepts
    // too — clears nothing and honestly reports nulls.
    const row = wireMonitoring.sessions.find((s) => s.id === id);
    const clearedCost = row?.cost ?? null;
    const clearedBankedCost = row?.banked_cost ?? null;
    if (row) {
      row.cost = null;
      row.banked_cost = null;
    }
    // The figure is rendered from TWO stores here — the monitoring row and, for
    // an outsource actor, its worker row — so clearing one and not the other
    // leaves the panel showing the number the reset just destroyed (found by
    // independent review, T-56). The real server has one figure per actor and
    // fans a delta on both topics; the mock has to keep its two copies in step
    // by hand or it stops being a rehearsal of that.
    const worker = outsourceWorkers.find((w) => w.id === id);
    if (worker) {
      worker.cost = null;
      worker.bankedCost = null;
      emitTopic("member");
    }
    // The production route fans a `monitoring` signal so the cockpit refetches.
    // Without it here the mock reports success and nothing on screen moves.
    emitTopic("monitoring");
    return { memberId: id, clearedCost, clearedBankedCost };
  },

  async resetAccountCost(account: string): Promise<AccountCostResetReceipt> {
    // 帳號歸零 (mirror handle_reset_account_cost): zero the ACCOUNT's own
    // accumulated figure and touch NO member — the separation owner ruling
    // rc-5c5d7c7c6dcd asked for. The account row is where the cockpit reads it,
    // so the mutation lands there and the session rows are left alone.
    // An account nobody reports under clears nothing and honestly answers null.
    const row = wireMonitoring.accounts.find((a) => a.account === account);
    const clearedCost = row?.cost ?? null;
    if (row) {
      row.cost = null;
    }
    // NO member or worker store is touched — that separation is the ruling this
    // route exists for. Only the monitoring signal fans, the same one the
    // production route publishes so the cockpit refetches the card.
    emitTopic("monitoring");
    return { account, clearedCost };
  },

  async forceStopMember(id: string): Promise<void> {
    if (outsourceWorkers.some((worker) => worker.id === id)) {
      await mockApiImpl.forceStopOutsourceMember(id);
      return;
    }
    // Immediate kill escalation (mirror handle_force_stop_member): a row with a
    // live session stays `stopping` until the session drops, as on the server;
    // one without lands offline at once, like deactivate.
    const w = findWire(id);
    w.desired_state = "offline";
    w.refocus_since = 0;
    w.refocus_op = "";
    w.forced_stop_live = true;
    if (w.presence !== "online" && w.presence !== "stopping") {
      w.presence = "offline";
      return;
    }
    w.presence = "stopping";
    afterMockForcedDisconnect(
      () => w.desired_state === "offline",
      () => {
        w.presence = "offline";
      },
    );
  },

  async acceleratedStopMember(id: string): Promise<void> {
    if (outsourceWorkers.some((worker) => worker.id === id)) {
      await mockApiImpl.acceleratedStopOutsourceMember(id);
      return;
    }
    // 加速停止 (mirror handle_accelerated_stop_member): the MIDDLE rung. It
    // ESCALATES a wind-down that is already open — the mock reproduces the 409
    // gate rather than the clock, because the gate is the part a cockpit can get
    // wrong (offering the button where the server would refuse it) and the clock
    // is server-side arithmetic the mock has no session to run.
    const w = findWire(id);
    // `stopping_since` is deliberately NOT on the wire, so the mock reads the
    // projection the server derives from it — which is also the only thing the
    // cockpit itself can see, and therefore the right basis for a mock whose job
    // is to catch a cockpit offering a button the server would refuse.
    if (w.forced_stop_live) {
      throw mockApiError(
        "http 409 for POST /api/members/{id}/accelerated-stop",
        409,
        MOCK_ACCELERATED_STOP_ALREADY_FORCED,
      );
    }
    const windingDown = w.presence === "stopping" || (w.refocus_since ?? 0) > 0;
    if (!windingDown) {
      throw mockApiError(
        "http 409 for POST /api/members/{id}/accelerated-stop",
        409,
        MOCK_ACCELERATED_STOP_NEEDS_OPEN_WIND_DOWN,
      );
    }
    w.refocus_op = "accelerated_stop";
    const stamps = acceleratedStopStamps(w.desired_state === "offline");
    if (stamps.since !== null) w.refocus_since = stamps.since;
    w.refocus_deadline = stamps.deadline;
  },

  async dismissMember(id: string): Promise<void> {
    // Soft delete (mirror handle_dismiss_member): flip status=removed + intent
    // desired_state=offline, and retire the asks nobody is left to act on.
    // listMembers drops the row; getMember still reads it.
    const w = findWire(id);
    w.roster_status = "removed";
    w.desired_state = "offline";
    for (const c of replyCards) {
      if (c.from === id && c.status === "waiting") {
        await mockApiImpl.expireReplyCard(c.id);
      }
    }
  },

  async patchMember(id: string, patch: MemberPatch): Promise<void> {
    const outsourceWorker = outsourceWorkers.find((worker) => worker.id === id);
    if (outsourceWorker) {
      if (patch.name !== undefined) {
        throw mockApiError(
          `http 422 for PATCH /api/members/${id}`,
          422,
          "an outsource member's codename is task-bound and cannot be renamed",
        );
      }
      await mockApiImpl.patchOutsourceMember(id, {
        runtime: patch.runtime,
        model: patch.model ?? outsourceWorker.model,
        effort: patch.effort,
      });
      return;
    }
    // T-91: the write answers a RECEIPT (`{id}`), not the member row. The mock's
    // own store is still the one that changed below, so a read-back sees the
    // write; the response just stops carrying what nobody may render from it.
    const w = findWire(id);
    if (patch.name !== undefined) w.name = patch.name;
    // model/effort launch intents (M2-2) — same closed effort vocabulary the
    // server enforces (422 → throw), model stays a free string.
    if (patch.effort !== undefined) {
      if (!["low", "medium", "high", "xhigh", "max"].includes(patch.effort)) {
        throw mockApiError(
          `http 422 for PATCH /api/members/${id}`,
          422,
          "effort must be one of ['high', 'low', 'max', 'medium', 'xhigh']"
        );
      }
      w.effort = patch.effort;
    }
    if (patch.model !== undefined) w.model = patch.model;
  },

  async refocusMember(id: string): Promise<void> {
    if (outsourceWorkers.some((worker) => worker.id === id)) {
      await mockApiImpl.refocusOutsourceMember(id);
      return;
    }
    // Server-side refocus is online-only; the mock member is never online, so
    // this is a no-op that simply records the intent timestamp.
    const w = findWire(id);
    w.refocus_since = Date.now() / 1000;
  },

  async listWebhooks(memberId: string): Promise<WebhookEndpoint[]> {
    findWebhookOwner(memberId);
    return (mockWebhooks.get(memberId) ?? []).map((e) => ({ ...e }));
  },

  async createWebhook(
    memberId: string,
    input: WebhookCreateInput
  ): Promise<WebhookEndpoint> {
    findWebhookOwner(memberId);
    const endpointId = input.endpointId.trim();
    // Same closed charset the server enforces (422 → throw).
    if (!/^[A-Za-z0-9_-]+$/.test(endpointId)) {
      throw mockApiError(
        `http 422 for POST /api/members/${memberId}/webhooks`,
        422,
        "endpoint id may contain only letters, digits, '_' and '-'"
      );
    }
    const list = mockWebhooks.get(memberId) ?? [];
    if (list.some((e) => e.endpointId === endpointId)) {
      throw mockApiError(
        `http 409 for POST /api/members/${memberId}/webhooks`,
        409,
        `a webhook endpoint '${endpointId}' already exists for this member`
      );
    }
    const platform = input.platform ?? "generic";
    const secret = input.signingSecret?.trim() ?? "";
    // slack/github require a signing secret (server 422 parity); generic ignores it.
    if ((platform === "slack" || platform === "github") && !secret) {
      throw mockApiError(
        `http 422 for POST /api/members/${memberId}/webhooks`,
        422,
        `signing_secret is required when platform is '${platform}'`
      );
    }
    const hasSecret = platform !== "generic" && secret !== "";
    if (hasSecret) {
      mockWebhookSecrets.set(secretKey(memberId, endpointId), secret);
    }
    const created: WebhookEndpoint = {
      endpointId,
      purpose: input.purpose ?? "",
      status: "enabled",
      createdTs: Date.now() / 1000,
      token: mockWebhookToken(),
      platform,
      hasSigningSecret: hasSecret,
      // A fresh endpoint has never been called (server parity: all-zero).
      lastReceivedTs: 0,
      deliveredCount: 0,
      droppedCount: 0,
      lastDropReason: "",
    };
    mockWebhooks.set(memberId, [...list, created]);
    // Never echo the secret — return the view model only (has_signing_secret).
    return { ...created };
  },

  async updateWebhook(
    memberId: string,
    endpointId: string,
    patch: WebhookUpdate
  ): Promise<WebhookEndpoint> {
    const list = mockWebhooks.get(memberId) ?? [];
    const e = list.find((x) => x.endpointId === endpointId);
    if (!e) {
      throw mockApiError(
        `http 404 for PATCH /api/members/${memberId}/webhooks/${endpointId}`,
        404,
        `webhook endpoint '${endpointId}' not found`
      );
    }
    if (patch.status !== undefined) e.status = patch.status;
    if (patch.purpose !== undefined) e.purpose = patch.purpose;
    // Signing-secret rotation: store the new plaintext in the vault (never on
    // the view model) and flip has_signing_secret. `platform` is immutable here.
    if (patch.signingSecret !== undefined) {
      const secret = patch.signingSecret.trim();
      if (secret) {
        mockWebhookSecrets.set(secretKey(memberId, endpointId), secret);
        e.hasSigningSecret = true;
      } else {
        mockWebhookSecrets.delete(secretKey(memberId, endpointId));
        e.hasSigningSecret = false;
      }
    }
    return { ...e };
  },

  async listMcpConnections(): Promise<McpConnection[]> {
    return mockMcpConnections;
  },

  async updateMcpConnection(
    connectionId: string,
    change: McpConnectionChange,
  ): Promise<McpConnection> {
    const { memberIds, ...access } = change;
    mockMcpConnections = mockMcpConnections.map((c) =>
      c.id !== connectionId
        ? c
        : {
            ...c,
            ...access,
            members: memberIds ? mockMcpMembers().filter((m) => memberIds.includes(m.id)) : c.members,
          },
    );
    return mockMcpConnections.find((c) => c.id === connectionId)!;
  },

  async disconnectMcpTool(connectionId: string): Promise<McpConnection[]> {
    mockMcpConnections = mockMcpConnections.filter((c) => c.id !== connectionId);
    return mockMcpConnections;
  },

  async answerMcpConsent(_query: string, decision?: McpConsentDecision): Promise<McpConsent> {
    return {
      clientName: "Claude",
      redirectHost: "claude.ai",
      redirectUrl: decision ? "/" : "",
      ...mockMcpAccess,
    };
  },

  async deleteWebhook(memberId: string, endpointId: string): Promise<void> {
    const list = mockWebhooks.get(memberId) ?? [];
    if (!list.some((x) => x.endpointId === endpointId)) {
      throw mockApiError(
        `http 404 for DELETE /api/members/${memberId}/webhooks/${endpointId}`,
        404,
        `webhook endpoint '${endpointId}' not found`
      );
    }
    mockWebhooks.set(
      memberId,
      list.filter((x) => x.endpointId !== endpointId)
    );
    mockWebhookSecrets.delete(secretKey(memberId, endpointId));
  },

  async listWebhookRequests(
    memberId: string,
    endpointId: string
  ): Promise<WebhookRequestLog[]> {
    // Server parity: the last 5 raw /in requests, newest first. Endpoints
    // without simulated traffic honestly read empty.
    const rows = mockWebhookRequests.get(`${memberId} ${endpointId}`) ?? [];
    return rows.map((r) => ({ ...r }));
  },

  async listScheduledMessages(memberId: string): Promise<ScheduledMessage[]> {
    findScheduleRecipient(memberId); // 404 parity
    return (mockScheduledMessages.get(memberId) ?? []).map((s) => ({ ...s }));
  },

  async createScheduledMessage(
    memberId: string,
    input: ScheduledMessageCreateInput
  ): Promise<{ id: string }> {
    findScheduleRecipient(memberId);
    // Months are resolved BEFORE anything judges them — a create has no prior
    // row, so `stored` is empty and an omitted field becomes the whole year.
    const months = resolveMockMonths(input.cadence, [], input.customMonths);
    validateSchedulePart(memberId, {
      body: input.body,
      cadence: input.cadence,
      dayOfWeek: input.dayOfWeek,
      dayOfMonth: input.dayOfMonth,
      hour: input.hour,
      minute: input.minute,
      customMonths: months,
      customDays: input.customDays,
      customHours: input.customHours,
      customMinutes: input.customMinutes,
      timezone: input.timezone,
    });
    requireCadenceFields(memberId, input.cadence, input);
    if (input.cadence === "custom")
      requireAPossibleDate(memberId, months, input.customDays ?? []);
    const created: ScheduledMessage = {
      id: mockScheduleId(),
      memberId,
      label: input.label?.trim() ?? "",
      body: input.body,
      cadence: input.cadence,
      // The DTO's stated omitted-value behaviour: day_of_week → 0 (Sunday),
      // day_of_month → 1.
      dayOfWeek: input.dayOfWeek ?? 0,
      dayOfMonth: input.dayOfMonth ?? 1,
      hour: input.hour ?? 0,
      minute: input.minute ?? 0,
      // Months come from the resolver, not from this ternary: a `custom` row
      // always LISTS its months (the whole year when the caller named none),
      // and a non-custom row keeps whatever the caller stated — which the
      // resolver has already reduced to the empty set when that was nothing.
      customMonths: sortedSet(months),
      // Empty for every cadence but `custom` — the sets are that cadence's
      // whole schedule, and a non-custom row must not carry a stale one.
      customDays:
        input.cadence === "custom" ? sortedSet(input.customDays ?? []) : [],
      customHours:
        input.cadence === "custom" ? sortedSet(input.customHours ?? []) : [],
      customMinutes:
        input.cadence === "custom" ? sortedSet(input.customMinutes ?? []) : [],
      timezone: input.timezone,
      status: "enabled",
      lastFiredSlot: mockScheduleSlot(input),
      // A fresh schedule has never actually delivered (server parity: 0).
      lastFiredTs: 0,
      createdTs: Date.now() / 1000,
    };
    mockScheduledMessages.set(memberId, [
      ...(mockScheduledMessages.get(memberId) ?? []),
      created,
    ]);
    return { id: created.id };
  },

  async updateScheduledMessage(
    memberId: string,
    scheduleId: string,
    patch: ScheduledMessageUpdate
  ): Promise<{ id: string }> {
    const list = mockScheduledMessages.get(memberId) ?? [];
    const s = list.find((x) => x.id === scheduleId);
    if (!s) {
      throw mockApiError(
        `http 404 for PATCH /api/members/${memberId}/scheduled-messages/${scheduleId}`,
        404,
        `scheduled message '${scheduleId}' not found`
      );
    }
    // 🔴 Resolved against the cadence this row will HAVE, not the one it had:
    // that is what lets a PATCH switch a never-custom row to `custom` without
    // naming months and still land the all-twelve meaning it has always had.
    const cadenceAfter = patch.cadence ?? s.cadence;
    const months = resolveMockMonths(
      cadenceAfter,
      s.customMonths,
      patch.customMonths
    );
    validateSchedulePart(
      memberId,
      { ...patch, customMonths: months },
      cadenceAfter
    );
    // Switching TO custom must arrive with the four sets in the SAME request
    // unless the stored row already carries them — a cadence with no times for
    // it is exactly what the conditional 422 exists to refuse.
    if (patch.cadence !== undefined) {
      requireCadenceFields(memberId, patch.cadence, {
        hour: patch.hour ?? s.hour,
        minute: patch.minute ?? s.minute,
        customDays: patch.customDays ?? s.customDays,
        customHours: patch.customHours ?? s.customHours,
        customMinutes: patch.customMinutes ?? s.customMinutes,
      });
    }
    // Judged on the WHOLE row the way the server judges it, not on what this
    // request happened to state: narrowing the months alone is how an ordinary
    // schedule becomes one that can never fire again.
    if (cadenceAfter === "custom")
      requireAPossibleDate(memberId, months, patch.customDays ?? s.customDays);
    if (patch.label !== undefined) s.label = patch.label;
    if (patch.body !== undefined) s.body = patch.body;
    if (patch.cadence !== undefined) s.cadence = patch.cadence;
    if (patch.dayOfWeek !== undefined) s.dayOfWeek = patch.dayOfWeek;
    if (patch.dayOfMonth !== undefined) s.dayOfMonth = patch.dayOfMonth;
    if (patch.hour !== undefined) s.hour = patch.hour;
    if (patch.minute !== undefined) s.minute = patch.minute;
    // Switching AWAY from custom leaves the stored sets in place, unread, so
    // switching back does not lose the choice.
    // Months are assigned unconditionally because the resolver has already
    // answered "absent means unchanged" for them — assigning only on
    // `!== undefined` would drop the all-twelve default a switch-to-custom
    // depends on.
    s.customMonths = sortedSet(months);
    if (patch.customDays !== undefined) s.customDays = sortedSet(patch.customDays);
    if (patch.customHours !== undefined)
      s.customHours = sortedSet(patch.customHours);
    if (patch.customMinutes !== undefined)
      s.customMinutes = sortedSet(patch.customMinutes);
    if (patch.timezone !== undefined) s.timezone = patch.timezone;
    if (patch.status !== undefined) s.status = patch.status;
    // Re-aim the cursor only when a CADENCE/SLOT field moved (design §實作時才
    // 浮出來的三個決定 #1): editing label/body/status must leave it alone, or
    // disable-then-enable would silently swallow the next delivery.
    const reAimed =
      patch.cadence !== undefined ||
      patch.dayOfWeek !== undefined ||
      patch.dayOfMonth !== undefined ||
      patch.hour !== undefined ||
      patch.minute !== undefined ||
      patch.customMonths !== undefined ||
      patch.customDays !== undefined ||
      patch.customHours !== undefined ||
      patch.customMinutes !== undefined ||
      patch.timezone !== undefined;
    if (reAimed) s.lastFiredSlot = mockScheduleSlot(s);
    return { id: s.id };
  },

  async deleteScheduledMessage(
    memberId: string,
    scheduleId: string
  ): Promise<void> {
    const list = mockScheduledMessages.get(memberId) ?? [];
    if (!list.some((x) => x.id === scheduleId)) {
      throw mockApiError(
        `http 404 for DELETE /api/members/${memberId}/scheduled-messages/${scheduleId}`,
        404,
        `scheduled message '${scheduleId}' not found`
      );
    }
    mockScheduledMessages.set(
      memberId,
      list.filter((x) => x.id !== scheduleId)
    );
  },

  async getMemberResumeSummary(
    memberId: string
  ): Promise<MemberResumeSummaryView> {
    // 404 parity: an unknown id throws — but an `ow-` id is NOT unknown here
    // (this is the one member verb released to workers). See
    // findResumeSummaryTarget.
    findResumeSummaryTarget(memberId);

    // Mirrors the CHAT/TASKS/OVERVIEW SUBSET of the server's
    // resumeSnapshotParts(actor=memberId): a BOUNDED recent-chat window
    // involving the member, the member's NON-TERMINAL executed tasks (LIGHT
    // rows, most recently updated first), and an overview computed FROM those
    // two lists — never a separately-fabricated count, so it cannot drift from
    // what the lists actually carry (same honesty contract the real endpoint's
    // shared assembly gives). READ-ONLY: this never advances a read watermark —
    // true of every read door here since T-48, listChat included.
    //
    // The T-1b09 studio-floor blocks (roster / machines) ARE mocked now, and
    // so are their roster_chars / machines_chars sizes — see below. They used
    // to be the admitted gap in this comment; the panel now renders them, and
    // a mock that does not carry a section the panel draws would make the
    // offline cockpit disagree with the real one exactly where this section's
    // whole purpose is that the two agree.
    const RESUME_CHAT_N = 5;
    const RESUME_TASKS_N = 5;

    const chatAll = chatLog
      .filter(
        (m) =>
          (m.from === memberId || m.to === memberId) &&
          !((m.deletedTs ?? 0) > 0) &&
          notDeleteNotice(m),
      )
      .sort((a, b) => a.ts - b.ts);
    // The cut point: whole messages this payload does NOT carry. TRUNCATION —
    // a different thing from a message that IS here with its body folded, and
    // the hint is the SERVER's own recovery instruction, carried verbatim.
    const chatCut = chatAll.slice(0, Math.max(0, chatAll.length - RESUME_CHAT_N));
    const chatWindow = chatAll.slice(-RESUME_CHAT_N);
    const oldestCarried = chatWindow[0];
    const chatEarlierOmitted = {
      omitted: chatCut.length > 0,
      hint:
        chatCut.length > 0 && oldestCarried
          ? `call get_chat with with='${oldestCarried.from === memberId ? oldestCarried.to : oldestCarried.from}' and BOTH before_ts=${oldestCarried.ts} and before_id='${oldestCarried.id}' (sending only one is a 422)`
          : "",
    };

    // Display names beside the ids, and a rendered timestamp beside the epoch
    // one — the same two-fields-not-one shape the server serves. `fromName` /
    // `toName` resolve through the roster; an id that resolves to nothing keeps
    // the HONEST "" (the panel then shows the id alone rather than a name it
    // invented).
    //
    // The QUOTE rides along too, and it is the ONE read that carries display
    // names inside it. The server's snapshot path joins `reply_to_chat` through
    // the same helper every other read uses but hands it the roster, so the wake
    // payload's quote says 「名字 → 名字」 where a browser read says 「"" → ""」
    // (api_chat.go resumeChatMessageDTO). The snapshot is ALSO the read that
    // BILLS those characters against the chat budget, so a mock that dropped the
    // quote here would preview a card cheaper and emptier than the real one.
    const chat = chatWindow.map((m) => {
      const quote = mockReplyToChatOf(m.replyTo, chatReplyExcerpts.get(m.id));
      return {
        ...m,
        fromName: resumeDisplayNameOf(m.from),
        toName: resumeDisplayNameOf(m.to),
        tsDisplay: mockTsDisplay(m.ts),
        bodyOmittedChars: m.bodyOmittedChars ?? 0,
        card: m.card ?? null,
        replyToChat: quote
          ? {
              ...quote,
              fromName: resumeDisplayNameOf(quote.from),
              toName: resumeDisplayNameOf(quote.to),
            }
          : null,
      };
    });

    // EXECUTOR MATCH IS BY ID ALONE — no executorKind gate. That mirrors the
    // server exactly: `resumeTasksFor` → `ListOpenTasksByExecutor` filters on
    // `executor_id = ?` and nothing else (dal_tasks.go), because a task's
    // executorKind and executorId always move together (assignment and
    // reassign write both), so the kind adds no discrimination for a member —
    // it only ever SUBTRACTS the rows of an `ow-` worker. With the id now let
    // through above, keeping it would hand every worker an empty task list
    // while claiming to mirror the server.
    const openTasksAll = tasks.filter(
      (t) =>
        t.executorId === memberId && !TERMINAL_TASK_STATUSES.has(t.status)
    );
    const openTasksSorted = [...openTasksAll].sort(
      (a, b) => b.updatedTs - a.updatedTs
    );
    const tasksOut: ResumeTaskView[] = openTasksSorted
      .slice(0, RESUME_TASKS_N)
      .map((t) => {
        // First non-terminal step (superseded skipped like done — same rule
        // the workflow timeline uses); "" when the plan is empty/complete.
        const step = t.steps.find((s) => !TERMINAL_STEP_STATUSES.has(s.status));
        const detailChars = t.steps.reduce(
          (sum, s) => sum + s.name.length + s.dod.length,
          0
        );
        const answeredCardSteps: ResumeAnsweredCardStepView[] = t.steps
          .filter(
            (s) =>
              s.status === "in_progress" &&
              s.replyCardId !== "" &&
              mockReplyCardFactsOf(s.replyCardId).replyCardStatus === "answered"
          )
          .map((s) => ({
            stepId: s.id,
            stepName: s.name,
            cardId: s.replyCardId,
            answeredExternally: replyCards.some(
              (c) => c.id === s.replyCardId && c.externalAnswer != null && !mockOwnerAnswered(c)
            ),
          }));
        return {
          id: t.id,
          taskNo: t.taskNo,
          title: t.title,
          typeKey: t.typeKey,
          status: t.status,
          priority: t.priority,
          waitingReason: t.waitingReason,
          currentStepId: step?.id ?? "",
          currentStepName: step?.name ?? "",
          progressDone: t.progressDone,
          progressTotal: t.progressTotal,
          updatedTs: t.updatedTs,
          detailChars,
          answeredCardSteps,
          // T-91 — the mock mirrors the server's own projection: the hold is
          // copied off the task row, and `blocking` is the REVERSE dependency
          // edge computed the same way the server computes it (every
          // non-terminal task that names this one in its blockedBy).
          lock: t.lock ?? "",
          reassignedFrom: t.reassignedFrom ?? "",
          reassignedFromKind: t.reassignedFromKind ?? "",
          blocking: tasks
            .filter(
              (o) =>
                !["completed", "terminated", "duplicated"].includes(o.status) &&
                (o.deps ?? []).includes(t.id)
            )
            .map((o) => o.id),
        };
      });

    const answeredCardSteps = tasksOut.flatMap((t) => t.answeredCardSteps);

    const cardsForMember = replyCards.filter((c) => c.from === memberId);
    const dayAgoTs = Date.now() / 1000 - 86400;
    const cardsWaiting = cardsForMember.filter(
      (c) => c.status === "waiting"
    ).length;
    const cardsAnsweredRecent = cardsForMember.filter(
      (c) => c.status === "answered" && (c.answeredTs ?? 0) >= dayAgoTs
    ).length;

    // ── studio-floor blocks (T-1b09) ────────────────────────────────────────
    // roster: every member AND every contractor, with the presence the ruling
    // rc-4e98c0481852 asks for. Members carry `duty` and leave `currentTask`
    // empty; contractors carry the bound task's TITLE and its progress and
    // leave `duty` empty (正職給職責、外包給任務標題) — the same asymmetry the
    // server serves, so a reader that learns the rule here reads the real one.
    const roster: ResumeRosterMemberView[] = [
      ...wireMembers
        .filter((m) => m.kind !== "warden")
        .map((m) => ({
          id: m.id,
          name: m.name,
          kind: "staff",
          roleName: m.role_name ?? "",
          duty: m.role_key ? `職責定義：${m.role_key}` : "",
          currentTask: "",
          taskStatus: "",
          waitingReason: "",
          progressDone: 0,
          progressTotal: 0,
          machine: m.machine ?? "",
          presence: m.presence ?? "offline",
        })),
      ...outsourceWorkers.map((w) => {
        const bound = tasks.find((t) => t.executorId === w.id);
        return {
          id: w.id,
          name: w.codename,
          kind: "outsource",
          roleName: "",
          duty: "",
          currentTask: bound?.title ?? "",
          taskStatus: bound?.status ?? "",
          waitingReason: bound?.waitingReason ?? "",
          progressDone: bound?.progressDone ?? 0,
          progressTotal: bound?.progressTotal ?? 0,
          machine: w.machine ?? "",
          presence: w.presence ?? "offline",
        };
      }),
    ];

    // machines: the fleet, keyed by the STABLE machine id (never the name a
    // host reports for itself). `youAreOn` is the subject's SERVER-RECORDED
    // binding — "" when it has none, never guessed from anything else.
    const machineRows = wireMembers.filter(
      (m) => m.kind === "warden" && m.roster_status !== "removed"
    );
    const machines: ResumeMachinesView = {
      list: machineRows.map((m) => ({
        machineId: m.id,
        displayName: m.name,
        online: m.presence === "online",
      })),
      youAreOn:
        wireMembers.find((m) => m.id === memberId)?.machine ??
        outsourceWorkers.find((w) => w.id === memberId)?.machine ??
        "",
    };

    return {
      identity: memberId,
      chat,
      tasks: tasksOut,
      overview: {
        chatCount: chat.length,
        chatChars: chat.reduce((sum, m) => sum + m.body.length, 0),
        tasksReturned: tasksOut.length,
        tasksOpenTotal: openTasksAll.length,
        tasksDetailChars: tasksOut.reduce((sum, t) => sum + t.detailChars, 0),
        cardsWaiting,
        cardsAnsweredRecent,
        // Sized FROM the blocks actually returned, never fabricated — the same
        // honesty contract the counts above already keep.
        rosterChars: roster.reduce(
          (sum, r) =>
            sum + r.id.length + r.name.length + r.duty.length +
            r.currentTask.length + r.roleName.length,
          0
        ),
        machinesChars: machines.list.reduce(
          (sum: number, m) => sum + m.machineId.length + m.displayName.length,
          0
        ),
        stepsOnAnsweredCard: answeredCardSteps.length,
        stepsOnAnsweredCardChars: answeredCardSteps.reduce(
          (sum, s) =>
            sum +
            [...s.stepId].length +
            [...s.stepName].length +
            [...s.cardId].length,
          0
        ),
      },
      generatedAt: mockTsDisplay(Math.floor(Date.now() / 1000)),
      chatEarlierOmitted,
      roster,
      machines,
      note:
        "BOUNDED snapshot — recent chat + open tasks only; page the rest with list_chat / list_tasks / get_task.",
    };
  },

  async listChat(
    withId: string,
    limit?: number,
    before?: ChatCursor
  ): Promise<ChatMessage[]> {
    // The conversation with `withId`: messages to or from that member, ascending
    // by (ts, id) — the same total order the BE pages by, so equal-ts messages
    // never straddle a page boundary. Only ever the owner's own sent messages
    // (see chatLog note) — the mock never fabricates a member reply. `limit`
    // mirrors the BE param's semantics where it matters: a POSITIVE limit
    // keeps the most recent N, a NEGATIVE limit (-1, the M2-3 gallery
    // full-history path) returns all. Omitted stays "all" (the mock log is
    // tiny — no 30-cap needed). `before` (T-bf82 scrollback) applies the BE's
    // keyset predicate (ts < beforeTs OR (ts == beforeTs AND id < beforeId))
    // BEFORE the recent-window cap — the history page.
    let msgs = chatLog
      .filter((m) => (m.from === withId || m.to === withId) && notDeleteNotice(m))
      .sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (before) {
      msgs = msgs.filter(
        (m) =>
          m.ts < before.beforeTs ||
          (m.ts === before.beforeTs && m.id < before.beforeId)
      );
    }
    if (limit !== undefined && limit >= 0) {
      msgs = limit === 0 ? [] : msgs.slice(-limit);
    }
    // NO READ RECEIPT (T-48, BE parity): listing a conversation is NOT reading
    // it. GET /api/chat used to advance the owner's watermark on a cursorless
    // list; the owner ruled that marking read must be an explicit intent, so
    // the write moved out of this door entirely. The mock mirrors that — the
    // only thing that marks anything read here is markChatRead().
    // Read-time joins (server parity) — a copy per message so callers never
    // mutate the log.
    return msgs.map(mockServedChatMessage);
  },

  async listChatWindow(
    withId: string,
    anchor: ChatAnchor,
    limit: number,
  ): Promise<ChatMessage[]> {
    // Mock twin of the T-48 anchor window (`?start_id=` / `?end_id=`). Same
    // total order the BE pages by, both ends INCLUSIVE, answered oldest→newest.
    //
    // THROWS on an id this conversation does not carry, matching the server's
    // 404 — an unknown anchor must never look like "a real window that happens
    // to be empty", which is the exact confusion the whole feature exists to
    // remove.
    const msgs = chatLog
      .filter((m) => m.from === withId || m.to === withId)
      .sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const indexOf = (id: string) => {
      const i = msgs.findIndex((m) => m.id === id);
      // A REAL 404, not a bare Error (T-48): the cockpit now tells "no such
      // message" apart from "the read failed" by the status, and a statusless
      // throw here would make the offline cockpit say 「現在讀不到,可以再試」 about
      // an id that genuinely does not exist.
      if (i < 0)
        throw mockApiError(
          `http 404 for GET /api/chat?with=${withId}`,
          404,
          `no message carries id ${id}`,
        );
      return i;
    };
    let lo = 0;
    let hi = msgs.length - 1;
    if (anchor.startId !== undefined) lo = indexOf(anchor.startId);
    if (anchor.endId !== undefined) hi = indexOf(anchor.endId);
    if (lo > hi)
      throw mockApiError(
        `http 422 for GET /api/chat?with=${withId}`,
        422,
        "start_id is newer than end_id",
      );
    let window = msgs.slice(lo, hi + 1).filter(notDeleteNotice);
    // Truncate at the START (older) end when both anchors are given — the
    // window stays anchored on `end_id`. With only `start_id` the anchor is the
    // OLD end, so the cap keeps the FIRST `limit`.
    window =
      anchor.endId !== undefined
        ? window.slice(-limit)
        : window.slice(0, limit);
    return window.map(mockServedChatMessage);
  },

  async getChatMessage(id: string): Promise<ChatMessage> {
    // Mock twin of GET /api/chat?ids=<id> — ONE named message in full, no
    // read-watermark side effect. Caller-blind, exactly like the server: the
    // by-ids door reaches as far as the ordinary listing does.
    //
    // THROWS on an unknown id, matching the server's all-or-nothing 404. That is
    // not pedantry here: the quote row's whole design rests on a failure being
    // said out loud instead of drawn as a plausible-looking blank, and a mock
    // that resolved to `null` would let an offline session build a UI branch the
    // real adapter can never reach.
    const found = chatLog.find((m) => m.id === id);
    if (!found) throw new Error(`no message carries id ${id}`);
    return mockServedChatMessage(found);
  },

  async searchChat(
    withId: string,
    q: string,
    cursor?: string,
  ): Promise<ChatSearchPage> {
    const cardMatches = (cardId: string | null) => {
      const card = cardId ? replyCards.find((c) => c.id === cardId) : undefined;
      return (
        card !== undefined &&
        (chatBodyMatches(card.body, q) || chatBodyMatches(card.answer?.text ?? "", q))
      );
    };
    let msgs = chatLog
      .filter(
        (m) =>
          (m.from === withId || m.to === withId) &&
          (m.from === MOCK_OWNER_ID || m.to === MOCK_OWNER_ID) &&
          notDeleteNotice(m) &&
          !((m.deletedTs ?? 0) > 0) &&
          (chatBodyMatches(m.body, q) || cardMatches(m.replyCardId)),
      )
      .sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const matchCount = msgs.length;
    if (cursor !== undefined) {
      const sep = cursor.indexOf("|");
      const beforeTs = Number(cursor.slice(0, sep));
      const beforeId = cursor.slice(sep + 1);
      if (sep < 0 || !Number.isFinite(beforeTs))
        throw mockApiError(
          `http 422 for GET /api/chat?with=${withId}`,
          422,
          "cursor is not a token this route minted",
        );
      msgs = msgs.filter(
        (m) => m.ts < beforeTs || (m.ts === beforeTs && m.id < beforeId),
      );
    }
    const page = msgs.slice(-CHAT_SEARCH_PAGE_SIZE);
    const oldest = page[0];
    return {
      messages: page.map(mockServedChatMessage),
      matchCount,
      ...(msgs.length > page.length && oldest
        ? { nextCursor: `${oldest.ts}|${oldest.id}` }
        : {}),
    };
  },

  async getFirstUnreadChat(withId: string): Promise<ChatMessage | null> {
    const first = unreadFrom(withId)[0];
    return first ? mockServedChatMessage(first) : null;
  },

  async listChatAttachments(withId: string): Promise<GalleryAttachment[]> {
    // Mirrors the BE gallery query (handle_list_chat_attachments): flatten the
    // attachments of EVERY logged message the member participates in
    // (owner↔member both directions + inter-agent threads), newest→oldest,
    // each row carrying the sender id + the roster-resolved display name
    // ("" for the owner — the UI renders its own 「我」 label). READ-ONLY: this
    // never advances a read watermark, as no read door here has since T-48.
    // HONEST: derived
    // solely from real logged messages — never a fabricated entry.
    const involved = chatLog
      .filter(
        (m) =>
          (m.from === withId || m.to === withId) && !((m.deletedTs ?? 0) > 0),
      )
      .sort((a, b) => b.ts - a.ts);
    return involved.flatMap((m) =>
      m.attachments.map((att) => ({
        ...att,
        messageId: m.id,
        from: m.from,
        fromName:
          m.from === MOCK_OWNER_ID
            ? ""
            : wireMembers.find((w) => w.id === m.from)?.name ?? "",
        to: m.to,
        ts: m.ts,
      }))
    );
  },

  async getChatAttachmentShareLink(attachmentId: string): Promise<string> {
    // Mock face: the same URL SHAPE as the BE (serve path + ?sig=) with a
    // deterministic fake sig — never a verifiable credential (no secret in
    // mock mode; the copy-share-link UI just needs a resolvable string).
    return `/api/chat/attachment/${attachmentId}?sig=mock-share-sig`;
  },

  async postChat(msg: {
    to: string;
    body: string;
    attachments?: ChatAttachmentInput[];
    replyTo?: string;
    replyExcerpt?: string;
    // Accepted and DROPPED, on purpose. `meta` is read by an AGENT off the
    // stored row, and the mock has no agent and no meta on its ChatMessage
    // view — there is no screen in offline preview whose appearance depends on
    // it. Taking the parameter keeps the mock a faithful stand-in for the
    // adapter's signature (a caller that sends meta must not fail to compile
    // against the mock); pretending to store it would be the dishonest half.
    meta?: Record<string, unknown>;
  }): Promise<string> {
    // Record the owner's message into the in-memory log and echo it back. The
    // sender is MOCK_OWNER_ID ("owner") — matching the real backend, which
    // stamps `from` from the owner JWT sub (the fixed owner id "owner"), so the
    // owner's message reads as "me" in the UI in both modes. HONEST: we store
    // ONLY this message — no auto-generated reply. Every attachment is a blob
    // `uploadAttachment` stored, served back as its data-URI `url` (the mock
    // has no served blob endpoint), so previews/downloads still render in
    // mock mode.
    const stamp = Date.now();
    const attachments = mockReferencedAttachments(msg.attachments, "/api/chat");
    const replyExcerpt = normalizeReplyExcerpt(msg.replyExcerpt ?? "");
    if (replyExcerpt && !msg.replyTo) {
      throw mockApiError(
        "http 400 for /api/chat",
        400,
        "reply_excerpt needs reply_to — an excerpt is a piece of the message you are " +
          "replying to; name that message in reply_to, or drop the excerpt",
      );
    }
    if (replyExcerptTooLong(replyExcerpt)) {
      throw mockApiError(
        "http 400 for /api/chat",
        400,
        `reply_excerpt is ${[...replyExcerpt].length} chars, over the ` +
          `${REPLY_EXCERPT_MAX_CHARS}-char limit — it is refused rather than ` +
          "shortened; quote a shorter piece of the message",
      );
    }
    // The quote link (T-4e95). The mock enforces the SAME refusal the server
    // does for the link, and only that one: the target must EXIST. The
    // same-conversation refusal that used to sit here went with the server's
    // on 2026-08-21 — quoting a line out of another conversation is the use
    // case now, and a mock that still refused it would make offline preview
    // disagree with the real thing about the very behaviour this change exists
    // to add.
    if (msg.replyTo && !chatLog.some((m) => m.id === msg.replyTo)) {
      throw new Error(`reply_to names no message (${msg.replyTo})`);
    }
    const sent: ChatMessage = {
      id: `mock-${stamp}-${++mockChatSeq}`,
      from: MOCK_OWNER_ID,
      to: msg.to,
      body: msg.body,
      ts: stamp / 1000,
      attachments,
      // Only an agent's create_reply_card ever stamps a card link — an
      // owner-posted message never carries one (mirrors the server).
      replyCardId: null,
      replyCardStatus: null,
      replyTo: msg.replyTo ?? null,
    };
    chatLog.push(sent);
    if (replyExcerpt) chatReplyExcerpts.set(sent.id, replyExcerpt);
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
    // (This used to echo through `mockServedChatMessage`, the same read
    // projection the listing uses, so a reply's quote rode the POST response
    // too. `ChatPostReceiptDTO` carries id, ts, to and attachments — nothing
    // in the cockpit reads even those, since useChat.ts has always refetched.
    // `to` was left off this list while a draft kept it on the task route only;
    // the owner overruled that at rc-f1c0fd3cf124 and both chat writes now
    // answer the same four keys. This list is HAND-WRITTEN and nothing asserts
    // it against the DTO — check `ChatPostReceiptDTO` in api/generated/schema.ts
    // before trusting it.)
    return sent.id;
  },

  async markChatRead(mark: {
    peer: string;
    lastReadTs: number;
  }): Promise<ChatMarkReadReceipt> {
    // Record the OWNER's read watermark for this peer conversation (reader =
    // MOCK_OWNER_ID, matching the BE's verified-sub stamp). Monotonic, and the
    // receipt says whether THIS call moved it — same bounded shape the server
    // answers (T-133).
    const before = readWatermark(MOCK_OWNER_ID, mark.peer);
    const receipt = markRead(MOCK_OWNER_ID, mark.peer, mark.lastReadTs);
    return {
      peerId: receipt.peerId,
      lastReadTs: receipt.lastReadTs,
      advanced: receipt.lastReadTs > before,
    };
  },

  async deleteChatMessage(id: string): Promise<ChatMessage> {
    // Mirrors HandleDeleteChatMessageApiChatMessageIdDeletePost: same refusals
    // in the same order, an already deleted message answers unchanged, and a
    // fresh delete leaves the recipient a system notice replying to it.
    const path = `http 409 for DELETE /api/chat/${id}`;
    const m = chatLog.find((x) => x.id === id);
    if (!m) {
      throw mockApiError(
        `http 404 for DELETE /api/chat/${id}`,
        404,
        `chat message '${id}' not found`,
      );
    }
    if ((m.deletedTs ?? 0) > 0) return mockServedChatMessage(m);
    if (m.from !== MOCK_OWNER_ID) {
      throw mockApiError(
        path,
        409,
        `chat message '${id}' was sent by '${m.from}' — only the owner's own messages can be deleted`,
      );
    }
    if (m.taskId) {
      throw mockApiError(
        path,
        409,
        `chat message '${id}' is a message on task ${m.taskId} — task messages cannot be deleted`,
      );
    }
    if (m.replyCardId) {
      throw mockApiError(
        path,
        409,
        `chat message '${id}' carries a reply card — expire the card instead; a card message cannot be deleted`,
      );
    }
    const now = Date.now() / 1000;
    if (now - m.ts >= MOCK_CHAT_DELETE_WINDOW_SECS) {
      throw mockApiError(
        path,
        409,
        `chat message '${id}' was sent more than 24 hours ago — only messages younger than 24 hours can be deleted`,
      );
    }
    m.deletedTs = now;
    const noticeId = `mock-delete-${Date.now()}-${++mockChatSeq}`;
    mockDeleteNoticeIds.add(noticeId);
    chatLog.push({
      id: noticeId,
      from: "system",
      to: m.to,
      body: `Owner deleted message #${id} (void). If unread, ignore it. Need the original? Use get_chat ids=${id}.`,
      ts: now,
      attachments: [],
      replyCardId: null,
      replyCardStatus: null,
      replyTo: id,
    });
    return mockServedChatMessage(m);
  },

  async listChatReads(peer: string): Promise<ChatReadReceipt[]> {
    // Receipts for this peer conversation (peer_id === peer). HONEST: the mock
    // only ever records the OWNER's own watermark (no fabricated member reply →
    // no fabricated member read), so a member's "read ✓" appears only if a real
    // watermark was recorded for it — which the single-owner mock never is.
    return [...chatReads.values()].filter((r) => r.peerId === peer);
  },

  async getChatGroups(): Promise<ChatGroupView[]> {
    return readChatGroups();
  },

  async getChatSuggestedReplies(): Promise<Record<string, string[]>> {
    return Object.fromEntries(
      [...chatSuggestedReplies]
        .filter(([id, replies]) => replies.length > 0 && hasChatSuggestedReplies(id))
        .map(([id, replies]) => [id, [...replies]]),
    );
  },

  async listReminders(filter: ReminderFilter): Promise<ReminderView[]> {
    return reminders
      .map(withTask)
      .filter((r) =>
        "recipientId" in filter
          ? r.recipientId === filter.recipientId
          : r.taskId !== null && filter.taskIds.includes(r.taskId),
      )
      .sort((a, b) => a.remindTs - b.remindTs || a.id.localeCompare(b.id));
  },

  async createReminder(reminder: ReminderCreate): Promise<ReminderView> {
    reminderRefusal("POST /api/reminders", reminder.body, reminder.remindTs);
    const created: ReminderView = {
      id: `rm-${crypto.randomUUID().slice(0, 12)}`,
      memberId: "memberId" in reminder ? reminder.memberId : null,
      taskId: "taskId" in reminder ? reminder.taskId : null,
      taskTitle: null,
      recipientId: null,
      body: reminder.body,
      remindTs: reminder.remindTs,
      createdBy: "owner",
      createdTs: Date.now() / 1000,
    };
    reminders.push(created);
    emitTopic("reminder");
    return withTask(created);
  },

  async updateReminder(id: string, change: ReminderUpdate): Promise<ReminderView> {
    const verb = `PATCH /api/reminders/${id}`;
    const found = findReminder(verb, id);
    const next = { ...found, body: change.body ?? found.body, remindTs: change.remindTs ?? found.remindTs };
    reminderRefusal(verb, next.body, next.remindTs);
    Object.assign(found, next);
    emitTopic("reminder");
    return withTask(found);
  },

  async deleteReminder(id: string): Promise<void> {
    findReminder(`DELETE /api/reminders/${id}`, id);
    reminders = reminders.filter((r) => r.id !== id);
    emitTopic("reminder");
  },

  async getTaskManualSuggestedReplies(): Promise<Record<string, string[]>> {
    return Object.fromEntries(
      [...taskManualSuggestedReplies].map(([typeKey, replies]) => [typeKey, [...replies]]),
    );
  },

  async putTaskManualSuggestedReplies(typeKey: string, replies: string[]): Promise<string[]> {
    const refuse = (message: string): never => {
      throw mockApiError(`http 422 for PUT /api/task-manual-suggested-replies/${typeKey}`, 422, message);
    };
    const stored = replies.map((v, i) => {
      const text = v.trim();
      if (text === "") refuse(`replies[${i}] is blank`);
      if ([...text].length > SUGGESTED_REPLY_MAX_LEN) {
        refuse(`replies must be at most ${SUGGESTED_REPLY_MAX_LEN} characters per entry`);
      }
      return text;
    });
    if (stored.length > SUGGESTED_REPLIES_MAX_ENTRIES) {
      refuse(`replies must be at most ${SUGGESTED_REPLIES_MAX_ENTRIES} entries`);
    }
    if (!taskManuals.some((m) => m.typeKey === typeKey)) {
      throw mockApiError(
        `http 404 for PUT /api/task-manual-suggested-replies/${typeKey}`,
        404,
        `task manual '${typeKey}' not found`,
      );
    }
    if (stored.length > 0) taskManualSuggestedReplies.set(typeKey, stored);
    else taskManualSuggestedReplies.delete(typeKey);
    emitTopic("task_manual_suggested_reply");
    return [...stored];
  },

  async putChatSuggestedReplies(memberId: string, replies: string[]): Promise<string[]> {
    // Server parity: the request-only checks in order, then the member.
    const refuse = (message: string): never => {
      throw mockApiError(`http 422 for PUT /api/chat/suggested-replies/${memberId}`, 422, message);
    };
    const stored = replies.map((v, i) => {
      const text = v.trim();
      if (text === "") refuse(`replies[${i}] is blank`);
      if ([...text].length > SUGGESTED_REPLY_MAX_LEN) {
        refuse(`replies must be at most ${SUGGESTED_REPLY_MAX_LEN} characters per entry`);
      }
      return text;
    });
    if (stored.length > SUGGESTED_REPLIES_MAX_ENTRIES) {
      refuse(`replies must be at most ${SUGGESTED_REPLIES_MAX_ENTRIES} entries`);
    }
    if (!hasChatSuggestedReplies(memberId)) refuse(`member '${memberId}' is not an active member`);
    chatSuggestedReplies.set(memberId, stored);
    emitTopic("chat_suggested_reply");
    return [...stored];
  },

  async putChatGroups(groups: ChatGroupWrite[]): Promise<ChatGroupView[]> {
    // Server parity: the request-only checks in order (chatGroupsWriteRefusal),
    // then the ones that need the store (checkChatGroupsAgainstStore).
    const refuse = (message: string): never => {
      throw mockApiError("http 422 for PUT /api/chat/groups", 422, message);
    };
    const perTab = { staff: 0, outsource: 0 };
    const names = { staff: new Set<string>(), outsource: new Set<string>() };
    const ids = new Set<string>();
    const members = new Set<string>();
    const types = new Set<string>();
    groups.forEach((g, i) => {
      const at = `groups[${i}]`;
      if (g.tab !== "staff" && g.tab !== "outsource") refuse(`${at}.tab must be 'staff' or 'outsource'`);
      if (++perTab[g.tab] > 50) refuse(`the ${g.tab} tab has more than 50 groups`);
      const name = g.name.trim();
      if (name === "") refuse(`${at}.name is blank`);
      if ([...name].length > 40) refuse(`${at}.name is longer than 40 characters`);
      if (names[g.tab].has(name)) refuse(`the ${g.tab} tab has two groups named '${name}'`);
      names[g.tab].add(name);
      if (g.id !== null) {
        if (ids.has(g.id)) refuse(`group '${g.id}' is listed more than once`);
        ids.add(g.id);
      }
      for (const id of g.memberIds) {
        if (members.has(id)) refuse(`member '${id}' is listed more than once`);
        members.add(id);
      }
      if (g.tab === "staff" && g.taskTypeKeys.length > 0) {
        refuse(`${at} is a staff group; task_type_keys must be empty`);
      }
      for (const key of g.taskTypeKeys) {
        if (types.has(key)) refuse(`task type '${key}' is listed more than once`);
        types.add(key);
      }
    });
    const manuals = new Set(taskManuals.map((m) => m.typeKey));
    for (const g of groups) {
      if (g.id !== null) {
        const stored = chatGroups.find((s) => s.id === g.id);
        if (!stored) refuse(`group '${g.id}' does not exist`);
        if (stored!.tab !== g.tab) {
          refuse(`group '${g.id}' is on the ${stored!.tab} tab and cannot move to the ${g.tab} tab`);
        }
      }
      for (const id of g.memberIds) {
        if (!onChatGroupTab(id, g.tab)) refuse(`member '${id}' is not an active member of the ${g.tab} tab`);
      }
      for (const key of g.taskTypeKeys) {
        if (!manuals.has(key)) refuse(`task type '${key}' names no task manual`);
      }
    }
    const stored = groups.map((g) => ({
      id: g.id ?? `cg-${(++chatGroupSeq).toString(16).padStart(12, "0")}`,
      tab: g.tab,
      name: g.name.trim(),
      memberIds: [...g.memberIds],
      taskTypeKeys: [...g.taskTypeKeys],
    }));
    chatGroups = [...stored.filter((g) => g.tab === "staff"), ...stored.filter((g) => g.tab === "outsource")];
    emitTopic("chat_group");
    return readChatGroups();
  },

  async listReplyCards(
    status: "waiting" | "answered" | "expired"
  ): Promise<ReplyCardRow[]> {
    // Mirror the server's list contract: waiting = longest-waiting first
    // (created asc); answered = last-24h window, newest answer first; expired
    // = last-24h window keyed off expiredTs, newest first.
    //
    // 🔴 PROJECTED TO THE LIGHT ROW, exactly as the wire is. The mock holds
    // whole cards, so returning them here would hand mock-mode a body and an
    // options list the real list has not carried since `?view=full` was removed
    // — and the cockpit would render against fields that are only ever there in
    // the mock. `mockReplyCardRowOf` is the parity seam; keep it.
    const rowOf = mockReplyCardRowOf;
    const cutoff = Date.now() / 1000 - 24 * 3600;
    if (status === "waiting") {
      return replyCards
        .filter((c) => c.status === "waiting")
        .sort((a, b) => a.createdTs - b.createdTs)
        .map(rowOf);
    }
    if (status === "expired") {
      return replyCards
        .filter((c) => c.status === "expired" && (c.expiredTs ?? 0) >= cutoff)
        .sort((a, b) => (b.expiredTs ?? 0) - (a.expiredTs ?? 0))
        .map(rowOf);
    }
    return replyCards
      .filter(
        (c) =>
          c.status === "answered" &&
          c.answeredTs !== null &&
          c.answeredTs >= cutoff
      )
      .sort((a, b) => (b.answeredTs ?? 0) - (a.answeredTs ?? 0))
      .map(rowOf);
  },

  async listExternalReplyCards(
    status: "answered" | "expired",
    page: { limit: number; beforeId?: string },
  ): Promise<ReplyCardRow[]> {
    const stamp = (c: ReplyCard) => (status === "expired" ? c.expiredTs : c.answeredTs) ?? 0;
    const pane = replyCards
      .filter((c) => c.status === status && c.external && (status === "expired" || !mockOwnerAnswered(c)))
      .sort((a, b) => stamp(b) - stamp(a));
    let from = 0;
    if (page.beforeId) {
      const at = pane.findIndex((c) => c.id === page.beforeId);
      if (at < 0) throw mockApiError("http 404 for GET /api/reply-cards", 404, "before_id is not in this list");
      from = at + 1;
    }
    return pane.slice(from, from + page.limit).map(mockReplyCardRowOf);
  },

  async getReplyCard(id: string): Promise<ReplyCard> {
    // The single-card read behind B3's inline chat card (mirrors
    // handle_get_reply_card): unknown id → 404. Clone so callers never mutate
    // mock state.
    const card = findReplyCard(id);
    return structuredClone({
      ...card,
      task: mockTaskRefOf(card),
      snoozedUntilTs: mockSnoozeOf(card),
      external: mockExternalOf(card),
    });
  },

  async makeReplyCardExternal(id: string, write: ReplyCardExternalWrite): Promise<ReplyCardExternalReceipt> {
    const path = `POST /api/reply-cards/${id}/external`;
    const card = findReplyCard(id);
    const waitingFor = mockWaitingFor(path, write.waitingFor);
    if (card.external || card.status !== "waiting" || !mockExternalBaseUrl) {
      throw mockApiError(`http 409 for ${path}`, 409, `reply card '${id}' cannot be handed to someone outside`);
    }
    const link = `${mockExternalBaseUrl}/ask#${mockExternalToken(id)}`;
    card.external = { waitingFor, allowAttachments: write.allowAttachments, answeredTs: null, link };
    mockRevokedLinks.delete(id);
    card.snoozedUntilTs = null;
    mockHoldOnExternal(id);
    emitTopic("reply_card");
    return { id, link };
  },

  async updateReplyCardExternal(id: string, change: ReplyCardExternalPatch): Promise<ReplyCardExternalReceipt> {
    const path = `PATCH /api/reply-cards/${id}/external`;
    const card = findReplyCard(id);
    if (change.waitingFor === undefined && change.allowAttachments === undefined) {
      throw mockApiError(`http 400 for ${path}`, 400, "send waiting_for, allow_attachments or both");
    }
    const waitingFor = change.waitingFor === undefined ? undefined : mockWaitingFor(path, change.waitingFor);
    if (!card.external) {
      throw mockApiError(`http 409 for ${path}`, 409, `reply card '${id}' is not an external reply card`);
    }
    if (change.allowAttachments !== undefined && card.status !== "waiting") {
      throw mockApiError(
        `http 409 for ${path}`,
        409,
        `whether reply card '${id}' allows attachments can change only until the card is settled`,
      );
    }
    card.external = {
      ...card.external,
      waitingFor: waitingFor ?? card.external.waitingFor,
      allowAttachments: change.allowAttachments ?? card.external.allowAttachments,
    };
    emitTopic("reply_card");
    return { id, link: mockExternalOf(card)!.link };
  },

  async turnBackExternalReplyCard(id: string): Promise<ReplyCardWriteReceipt> {
    const path = `DELETE /api/reply-cards/${id}/external`;
    const card = findReplyCard(id);
    if (!mockAwaitsExternal(card)) {
      throw mockApiError(`http 409 for ${path}`, 409, `reply card '${id}' is not waiting for someone outside`);
    }
    card.external = null;
    card.snoozedUntilTs = null;
    mockHoldOnOwner(id);
    emitTopic("reply_card");
    return mockReplyCardWriteReceipt(card);
  },

  async revokeExternalLink(id: string): Promise<ReplyCardWriteReceipt> {
    const path = `DELETE /api/reply-cards/${id}/external-link`;
    const card = findReplyCard(id);
    if (mockAwaitsExternal(card) || !mockLinkWorks(card)) {
      throw mockApiError(`http 409 for ${path}`, 409, `reply card '${id}' has no working link to stop`);
    }
    mockRevokedLinks.add(id);
    emitTopic("reply_card");
    return mockReplyCardWriteReceipt(card);
  },

  async putExternalBaseUrl(baseUrl: string): Promise<void> {
    const url = new URL(baseUrl);
    if (url.protocol !== "https:" || isLoopbackHost(url.host)) {
      throw mockApiError("http 400 for PUT /api/external-base-url", 400, "base_url must be a public https origin");
    }
    mockExternalBaseUrl = url.origin;
  },

  async getExternalCard(token: string): Promise<ExternalCardView> {
    const path = "GET /api/external-cards/{token}";
    const card = mockExternalCardByToken(token, path);
    const now = Date.now();
    const recent = (mockExternalReads.get(token) ?? []).filter((ts) => ts > now - 60_000);
    if (recent.length >= MOCK_EXTERNAL_READS_PER_MINUTE) {
      throw mockApiError(`http 429 for ${path}`, 429, "this link is read too often");
    }
    mockExternalReads.set(token, [...recent, now]);
    const state = mockExternalState(card);
    const content = {
      state,
      kind: card.kind as ExternalCardView["kind"],
      message: "",
      summary: "",
      body: "",
      options: [],
      selectMode: "single" as const,
      attachments: [],
      textMaxChars: 0,
      attachmentLimits: null,
      externalAnswer: null,
      look: state === "closed" ? null : mockExternalLook(),
    };
    if (state === "closed") return structuredClone(content);
    return structuredClone({
      ...content,
      summary: card.summary,
      body: card.body,
      options: card.options,
      selectMode: card.selectMode,
      attachments: card.attachments.map(({ id, filename, mime, isImage, url }) => ({
        id,
        filename,
        mime,
        isImage,
        url,
      })),
      textMaxChars: MOCK_EXTERNAL_TEXT_MAX_CHARS,
      attachmentLimits:
        (state === "open" || state === "review") && card.external?.allowAttachments
          ? { maxCount: MOCK_EXTERNAL_MAX_FILES, maxBytes: MOCK_EXTERNAL_FILE_MAX_BYTES }
          : null,
      externalAnswer: mockAnswerOfItsWriter(card),
    });
  },

  async getExternalCardBackground(token: string, index: number): Promise<Blob> {
    const path = "GET /api/external-cards/{token}/backgrounds/{index}";
    const card = mockExternalCardByToken(token, path);
    const image =
      mockExternalState(card) === "closed" || mockExternalLook() === null
        ? undefined
        : mockLookCustomThemes()[index]?.backgrounds?.canvas;
    if (!image) throw mockApiError(`http 404 for ${path}`, 404, "no such background");
    return (await fetch(image)).blob();
  },

  async answerExternalCard(token: string, answer: ExternalCardAnswerInput): Promise<ExternalCardAnswerView> {
    const path = "POST /api/external-cards/{token}/answer";
    const card = mockExternalCardByToken(token, path);
    mockTakesExternalAnswer(card, answer.replaces, path);
    const idxs = storedOptionIdxs(answer.optionIdxs ?? []);
    const text = (answer.text ?? "").trim();
    const files = answer.files ?? [];
    const keepIdxs = answer.keepAttachmentIdxs ?? [];
    const kept = (card.externalAnswer?.attachments ?? []).filter((_, i) => keepIdxs.includes(i));
    if (files.length > 0 && !card.external!.allowAttachments) {
      throw mockApiError(`http 409 for ${path}`, 409, "this question does not take attachments");
    }
    if (
      (idxs.length === 0 && !text && kept.length + files.length === 0) ||
      kept.length + files.length > MOCK_EXTERNAL_MAX_FILES ||
      kept.length !== new Set(keepIdxs).size ||
      files.some(({ file }) => file.size === 0 || file.size > MOCK_EXTERNAL_FILE_MAX_BYTES) ||
      idxs.some((i) => !card.options[i]) ||
      (card.selectMode !== "multi" && idxs.length > 1) ||
      [...text].length > MOCK_EXTERNAL_TEXT_MAX_CHARS
    ) {
      throw mockApiError(`http 400 for ${path}`, 400, "not an answer this card takes");
    }
    const ids = await Promise.all(files.map(({ file, filename }) => mockApi.uploadAttachment(file, filename)));
    const attachments = [...kept, ...mockReferencedAttachments(ids.map((id) => ({ id })), path)];
    return mockStoreExternalAnswer(card, {
      optionIdxs: idxs.length > 0 ? idxs : null,
      text,
      attachments,
      secretProvided: false,
    });
  },

  async provideExternalCardSecret(token: string, value: string, replaces?: number): Promise<ExternalCardAnswerView> {
    // 🔴 As in provideReplyCardSecret, the value is dropped here;
    // revealExternalSecret shows a fixed fake one instead.
    const path = "POST /api/external-cards/{token}/secret";
    const card = mockExternalCardByToken(token, path);
    if (card.kind !== "secret") throw mockApiError(`http 409 for ${path}`, 409, "this card takes no value");
    mockTakesExternalAnswer(card, replaces, path);
    if (value === "") throw mockApiError(`http 400 for ${path}`, 400, "value must not be empty");
    return mockStoreExternalAnswer(card, { optionIdxs: null, text: "", attachments: [], secretProvided: true });
  },

  async confirmExternalAnswer(
    id: string,
    answeredTs: number,
    addition?: ReplyCardAdditionInput,
  ): Promise<ReplyCardWriteReceipt> {
    const path = `POST /api/reply-cards/${id}/external-answer/confirm`;
    const card = findReplyCard(id);
    const added = mockOwnerAddition(addition, path);
    if (card.status !== "waiting" || !card.externalAnswer) {
      throw mockApiError(`http 409 for ${path}`, 409, `reply card '${id}' has no external answer to confirm`);
    }
    if (card.external?.answeredTs !== answeredTs) {
      throw mockApiError(`http 409 for ${path}`, 409, `the answer on reply card '${id}' has changed`);
    }
    card.status = "answered";
    card.answeredTs = Date.now() / 1000;
    card.answer = added;
    if (added) card.external = { ...card.external, ownerAdded: true };
    card.snoozedUntilTs = null;
    if (card.secret) {
      card.secret = card.externalAnswer.secretProvided
        ? {
            state: "provided",
            providedTs: card.answeredTs,
            retrievedTs: null,
            expiresTs:
              card.answeredTs +
              (mockServerSettings.secret_card_unretrieved_ttl_secs ?? SECRET_CARD_UNRETRIEVED_TTL_SECS_DEFAULT),
          }
        : { ...card.secret, state: "replied" };
    }
    mockReleaseCardHold(card.id);
    emitTopic("reply_card");
    return mockReplyCardWriteReceipt(card);
  },

  async revealExternalSecret(id: string): Promise<string> {
    const card = findReplyCard(id);
    if (card.status !== "waiting" || !card.externalAnswer?.secretProvided) {
      throw mockApiError(
        `http 409 for POST /api/reply-cards/${id}/external-answer/secret/reveal`,
        409,
        `reply card '${id}' has no external secret under review`,
      );
    }
    return MOCK_EXTERNAL_SECRET;
  },

  async getReplyCardCount(): Promise<ReplyCardCounts> {
    // Same rule as the server's count endpoint: `waiting` is the nav badge
    // (answered never counts it); `answered` is the recently-answered (24h)
    // count the 請示 page uses for its collapsed header, matching the
    // listReplyCards("answered") window.
    const cutoff = Date.now() / 1000 - 24 * 3600;
    const snoozes = replyCards
      .map(mockSnoozeOf)
      .filter((ts): ts is number => ts !== null);
    return {
      waiting: replyCards.filter(
        (c) => c.status === "waiting" && mockSnoozeOf(c) === null && !mockAwaitsExternal(c)
      ).length,
      waitingNextChangeTs: snoozes.length ? Math.min(...snoozes) : null,
      answered: replyCards.filter(
        (c) =>
          c.status === "answered" &&
          c.answeredTs !== null &&
          c.answeredTs >= cutoff
      ).length,
      expired: replyCards.filter(
        (c) => c.status === "expired" && (c.expiredTs ?? 0) >= cutoff
      ).length,
    };
  },

  async getChatUnreadCount(): Promise<number> {
    // The owner's TOTAL unread across every peer — computed live, same
    // watermark inverse unreadCountOf / the roster's unread_count uses (a
    // message counts when it is addressed to the owner and newer than the
    // owner's read watermark for that peer).
    return chatLog.filter(
      (m) =>
        m.to === MOCK_OWNER_ID &&
        m.ts >
          (chatReads.get(`${MOCK_OWNER_ID}::${m.from}`)?.lastReadTs ?? 0)
    ).length;
  },

  async answerReplyCard(
    id: string,
    answer: ReplyCardAnswerInput
  ): Promise<ReplyCardWriteReceipt> {
    // The one-shot close (mirrors handle_answer_reply_card): only a WAITING
    // card is answerable — already answered → 409 (revise via re-answer);
    // empty / out-of-range → 400. Any real answer — including a typed
    // counter-question — closes the card.
    const card = findReplyCard(id);
    if (card.status !== "waiting") {
      throw mockApiError(
        `http 409 for POST /api/reply-cards/${id}/answer`,
        409,
        `reply card '${id}' is already answered`
      );
    }
    validateReplyAnswer(card, answer);
    const stored = toStoredReplyAnswer(answer, `answer /api/reply-cards/${id}/answer`);
    const stamp = Date.now();
    card.status = "answered";
    card.answeredTs = stamp / 1000;
    card.answer = stored;
    dropMockExternalAnswer(card);
    card.snoozedUntilTs = null;
    if (card.secret) card.secret = { ...card.secret, state: "replied" };
    emitTopic("reply_card");
    return mockReplyCardWriteReceipt(card);
  },

  async reanswerReplyCard(
    id: string,
    answer: ReplyCardAnswerInput
  ): Promise<ReplyCardWriteReceipt> {
    // 重新決定 (mirrors handle_reanswer_reply_card): only an ANSWERED card is
    // revisable (waiting → 409 — answer it first); the answer is replaced
    // wholesale, answeredTs re-stamps, status STAYS answered (a revision never
    // reopens the card or re-counts the badge).
    const card = findReplyCard(id);
    if (card.status !== "answered") {
      throw mockApiError(
        `http 409 for PUT /api/reply-cards/${id}/answer`,
        409,
        `reply card '${id}' is not answered yet`
      );
    }
    if (card.secret && card.secret.state !== "replied") {
      throw mockApiError(
        `http 409 for PUT /api/reply-cards/${id}/answer`,
        409,
        `reply card '${id}' holds a value the owner provided — it has no answer to re-decide`
      );
    }
    validateReplyAnswer(card, answer);
    const stored = toStoredReplyAnswer(answer, `answer /api/reply-cards/${id}/answer`);
    card.answeredTs = Date.now() / 1000;
    card.answer = stored;
    delete card.external?.ownerAdded;
    dropMockExternalAnswer(card);
    emitTopic("reply_card");
    return mockReplyCardWriteReceipt(card);
  },

  async expireReplyCard(id: string): Promise<ReplyCardWriteReceipt> {
    // 作廢 (mirrors handle_expire_reply_card): only a WAITING card can
    // expire — answered/expired → 409; terminal, NOT an answer (the answer
    // stays null). ⚠️ The server has one rung this mock does not: since T-1b88
    // it refuses a caller who is not the card's author with 403 BEFORE it looks
    // at the status. It is not mirrored because the rung is unreachable from
    // here — the cockpit is always the owner, and this mock has no caller
    // identity to refuse. Adding an identity concept to express it would be
    // inventing behaviour the cockpit does not have; the 403 is pinned
    // server-side instead. Releasing the task/step hold mirrors the server's
    // card-hold release: the bound step returns to in_progress, and the task
    // follows unless another waiting card still holds it; a terminal task is
    // left untouched (the orphan exit).
    const card = findReplyCard(id);
    const secret = card.secret;
    const valueLive =
      card.status === "answered" &&
      !!secret &&
      (secret.state === "provided" || (secret.state === "retrieved" && secret.expiresTs !== null));
    if (card.status !== "waiting" && !valueLive) {
      throw mockApiError(
        `http 409 for POST /api/reply-cards/${id}/expire`,
        409,
        `reply card '${id}' is already ${card.status} — only a waiting card can expire`
      );
    }
    if (valueLive && secret!.state === "retrieved") {
      card.secret = { ...secret!, expiresTs: null };
      emitTopic("reply_card");
      return mockReplyCardWriteReceipt(card);
    }
    const wasWaiting = card.status === "waiting";
    card.status = "expired";
    card.expiredTs = Date.now() / 1000;
    card.snoozedUntilTs = null;
    if (secret) card.secret = { ...secret, state: "expired", expiresTs: null };
    if (wasWaiting) mockReleaseCardHold(id);
    emitTopic("reply_card");
    return mockReplyCardWriteReceipt(card);
  },

  async provideReplyCardSecret(id: string, value: string): Promise<ReplyCardWriteReceipt> {
    // Mirrors handle_provide_reply_card_secret. 🔴 The mock keeps only the state:
    // the value is dropped here, and nothing in mock mode can read it back.
    const card = findReplyCard(id);
    if (card.kind !== "secret") {
      throw mockApiError(
        `http 409 for POST /api/reply-cards/${id}/secret`,
        409,
        `reply card '${id}' is not a secret card`
      );
    }
    if (card.status !== "waiting") {
      throw mockApiError(
        `http 409 for POST /api/reply-cards/${id}/secret`,
        409,
        `reply card '${id}' is ${card.status} — only a waiting secret card takes a value`
      );
    }
    if (value === "") {
      throw mockApiError(`http 400 for POST /api/reply-cards/${id}/secret`, 400, "value must not be empty");
    }
    if ([...value].length > 65536) {
      throw mockApiError(
        `http 400 for POST /api/reply-cards/${id}/secret`,
        400,
        "value is over the 65536-char limit"
      );
    }
    const now = Date.now() / 1000;
    card.status = "answered";
    card.answeredTs = now;
    card.answer = { optionIdxs: null, text: "", attachments: [] };
    card.snoozedUntilTs = null;
    dropMockExternalAnswer(card);
    card.secret = {
      state: "provided",
      providedTs: now,
      retrievedTs: null,
      expiresTs: now + (mockServerSettings.secret_card_unretrieved_ttl_secs ?? SECRET_CARD_UNRETRIEVED_TTL_SECS_DEFAULT),
    };
    mockReleaseCardHold(id);
    emitTopic("reply_card");
    return mockReplyCardWriteReceipt(card);
  },

  async snoozeReplyCard(
    id: string,
    untilTs: number | null
  ): Promise<ReplyCardSnoozeReceipt> {
    // Mirrors the server's snooze refusals, in its order: 404 → 409 → 422.
    const path = `PUT /api/reply-cards/${id}/snooze`;
    const card = findReplyCard(id);
    if (card.status !== "waiting") {
      throw mockApiError(
        `http 409 for ${path}`,
        409,
        `reply card '${id}' is already ${card.status}`
      );
    }
    const now = Date.now() / 1000;
    if (untilTs !== null && (untilTs <= now || untilTs > now + REPLY_SNOOZE_MAX_SECONDS)) {
      throw mockApiError(
        `http 422 for ${path}`,
        422,
        "snoozed_until_ts must be later than now and at most 90 days ahead"
      );
    }
    card.snoozedUntilTs = untilTs;
    emitTopic("reply_card");
    return { id, snoozedUntilTs: untilTs };
  },

  async listTasks(
    opts?: TaskPageQuery & { open?: boolean; limit?: number; offset?: number }
  ): Promise<TaskView[]> {
    // The LIGHT list (mirrors GET /api/tasks), the page's filter, lanes and
    // order applied the server's way. Strip the heavy steps/description the
    // real light projection omits, so the mock exercises the same "hydrate on
    // expand via getTask" path as the server. Clone so callers never mutate.
    const q = opts ?? {};
    const refusal = mockPageRefusal(q);
    if (refusal !== null) throw mockApiError("http 400 for /api/tasks", 400, refusal);
    const clock = mockPageNow();
    let rows = tasks.filter(
      (t) =>
        !(q.open && TERMINAL_TASK_STATUSES.has(t.status)) && mockPageMatch(t, q, clock)
    );
    const groupBy = q.groupBy ?? "none";
    if (groupBy !== "none") {
      const lane = q.lane ?? mockLanes(rows, groupBy, clock)[0]?.key;
      rows = rows.filter((t) => lane !== undefined && mockLaneKey(t, groupBy, clock) === lane);
    }
    if (q.limit !== undefined || q.offset !== undefined || q.groupBy !== undefined) {
      const offset = q.offset ?? 0;
      rows = [...rows]
        .sort(mockPageOrder(groupBy, clock))
        .slice(offset, q.limit === undefined ? undefined : offset + q.limit);
    }
    // dep_tasks (T-a3e4): resolved against the WHOLE mock population, like the
    // server's single-query join — so a filtered list still names a dep the
    // filter excluded. A dep with no task keeps its derived number and stays
    // title/status-less (the card's 查無此任務 row).
    const byId = new Map(tasks.map((t) => [t.id, t]));
    return structuredClone(rows).map(({ artifacts: stored, ...t }) => ({
      ...t,
      steps: [],
      description: "",
      depTasks: (t.deps ?? []).map((id) => {
        const dep = byId.get(id);
        return {
          id,
          taskNo: dep?.taskNo ?? deriveMockTaskNo(id),
          title: dep?.title ?? "",
          status: dep?.status ?? "",
        };
      }),
      // Light list parity (T-3dc5): no artifact rows, only the count (the
      // server's grouped COUNT) — the collapsed card's 「產物 N」 badge.
      //
      // 🔴 `stored` is PEELED OFF in the parameter list, exactly as getTask does
      // it, and for the same reason: the store row keeps each artifact whole,
      // and `...t` would hand every one of them back on the LIGHT list. This
      // leaked for real between two T-92 commits — the explicit `artifacts: []`
      // that used to sit here was removed once TaskView stopped declaring the
      // field, and the spread quietly kept serving the rows. The type checker
      // could not see it (excess properties are only checked on object
      // literals, and these arrive through a spread), so destructuring is what
      // makes the type system enforce this instead of a comment.
      artifactCount: (stored ?? []).length,
      // forced_done_by / forced_done_reason are declared on TaskDTO and NOT on
      // TaskListItemDTO (spec/openapi.json), so the light list must not carry
      // them — same rule, same reason, as depTasks being dropped in getTask
      // below. Undefined rather than "": "" would be the server DENYING a
      // forced close, and this projection cannot deny anything. A card that
      // rendered 強制結案 from a list row would be reading a field the real
      // wire never sends.
      forcedDoneBy: undefined,
      forcedDoneReason: undefined,
    }));
  },

  async getTask(id: string): Promise<TaskView> {
    // Mirrors GET /api/tasks/{id}: the FULL task (steps + description) the
    // light list omits — the per-card expand hydration path. reply_card_status
    // is a read-time join per step (server parity), never stored.
    // 🔴 `stored` is PEELED OFF rather than spread. The mock's store row keeps
    // each artifact whole; the wire has had NO artifact field on a task read
    // since T-92, so spreading the row would make mock mode the one place a
    // task read hands back artifact rows — the cockpit could render from it here
    // and 404 against a real server. Peeling it is the narrowing the mapper does
    // for real, and it is done by DESTRUCTURING rather than by assigning
    // undefined so the type system, not a comment, is what enforces it.
    const { artifacts: stored, ...task } = structuredClone(findTask(id));
    return {
      ...task,
      // TaskDTO carries no dep_tasks (T-a3e4 put the dep join on the LIGHT list
      // only) — drop it so a mock-mode detail cannot be richer than the wire's.
      depTasks: undefined,
      steps: task.steps.map((st) => ({
        ...st,
        ...mockStepTimes(task, st),
        ...mockReplyCardFactsOf(st.replyCardId || null),
      })),
      // A COUNT and nothing else (T-92) — server parity.
      artifactCount: (stored ?? []).length,
    };
  },

  async getTaskStep(taskId: string, stepId: string): Promise<TaskStepDetailView> {
    // Mirrors GET /api/tasks/{task_id}/steps/{step_id} (T-66): ONE step, note
    // text included, and NOTHING of the task.
    //
    // 🔴 A step that is not on the named task is a NOT-FOUND here too, not the
    // other task's step. The server answers 404 for it, and a mock that happily
    // resolved a step id against the whole store would let a cockpit bug that
    // mixes task and step ids look correct in mock mode and 404 only in front
    // of a real server.
    //
    // The mock task fixtures carry no step notes (they never have), so `note`
    // is "" and `noteSizeChars` 0 — which is why no 備註 entry renders in mock
    // mode. That is the honest projection of the fixtures, not a stub: a mock
    // that invented note text would make the fetch-on-open path look exercised
    // when the fixtures say there is nothing to open.
    const task = findTask(taskId);
    const step = task.steps.find((s) => s.id === stepId);
    if (!step) {
      throw mockApiError(
        `http 404 for /api/tasks/${taskId}/steps/${stepId}`,
        404,
        `step '${stepId}' not found`
      );
    }
    return {
      ...structuredClone(step),
      ...mockStepTimes(task, step),
      ...mockReplyCardFactsOf(step.replyCardId || null),
      detailLevel: "full",
      note: "",
      noteSizeChars: 0,
      noteCapChars: 4000,
    };
  },

  async listTaskArtifacts(taskId: string): Promise<TaskArtifactView[]> {
    // Mirrors GET /api/tasks/{task_id}/artifacts (T-66): the WHOLE ticket's
    // deliverables, each in full, in one call.
    //
    // 🔴 THE ROWS COME OFF THE TASK, and a `[]` here would be a lie the reader
    // can see. This used to `return []` under a comment claiming the mock
    // fixtures never carry artifacts — false in this very file: `getTask`
    // reads `task.artifacts`, `removeTaskArtifact` writes it, and
    // `__injectMockTask` lands whole sets. The visible effect of the lie was
    // the one thing TaskArtifactsPopover says it must never do: the badge
    // saying 「產物 N」 over a panel saying 「還沒有產物」.
    //
    // Deliberately UNFILTERED and unpaged: the server's handler answers the
    // whole ticket's set in one call, which is the shape the panel opens onto.
    // Cloned so a caller mutating a row cannot reach into the store.
    //
    // `findTask` still runs, so an unknown task id is a not-found here exactly
    // as it is against a real server — never a silent [].
    const task = findTask(taskId);
    return structuredClone(task.artifacts ?? []);
  },

  async getTaskPageCount(q: TaskPageQuery): Promise<TaskPageCountView> {
    const refusal = mockPageRefusal(q);
    if (refusal !== null) throw mockApiError("http 400 for /api/tasks/count", 400, refusal);
    const badge = await mockApiImpl.getTaskCount();
    const clock = mockPageNow();
    const groupBy = q.groupBy ?? "none";
    const executorCounts: Record<string, number> = {};
    let listDueNextChangeTs: number | null = null;
    const watchDue = (q.due ?? []).length > 0 || groupBy === "due";
    const matched: TaskView[] = [];
    for (const t of tasks) {
      if (mockPageMatch(t, q, clock, { skipExecutors: true, skipIds: true })) {
        const key = mockExecutorKey(t);
        if (key !== "") executorCounts[key] = (executorCounts[key] ?? 0) + 1;
      }
      if (
        watchDue &&
        t.dueTs != null &&
        (groupBy === "due" || !TERMINAL_TASK_STATUSES.has(t.status)) &&
        mockPageMatch(t, q, clock, { skipExecutors: true, skipIds: true, skipDue: true })
      ) {
        const lead = effectiveLeadMinutes(t.dueSoonLeadMinutes, clock.lead);
        for (const edge of [t.dueTs - lead * 60, t.dueTs]) {
          if (edge > clock.now && (listDueNextChangeTs === null || edge < listDueNextChangeTs)) {
            listDueNextChangeTs = edge;
          }
        }
      }
      if (mockPageMatch(t, q, clock)) matched.push(t);
    }
    const lanes = groupBy === "none" ? [] : mockLanes(matched, groupBy, clock);
    const lane = q.lane ?? lanes[0]?.key;
    const listTotal =
      groupBy === "none" ? matched.length : (lanes.find((l) => l.key === lane)?.count ?? 0);
    return {
      ...badge,
      executorCounts,
      lanes,
      listTotal,
      now: clock.now,
      listDueNextChangeTs,
    };
  },

  async getTaskCount(): Promise<TaskCountView> {
    // Open (non-terminal) count — computed live, same rule as the server's
    // count endpoint (done/terminated never count) — plus the unfiltered total
    // (T-a3e4), which is every task INCLUDING the terminal ones.
    const now = Date.now() / 1000;
    const openTasks = tasks.filter((t) => !TERMINAL_TASK_STATUSES.has(t.status));
    let overdue = 0;
    let dueSoon = 0;
    let dueNextChangeTs: number | null = null;
    for (const t of openTasks) {
      const due = t.dueTs ?? null;
      if (due === null) continue;
      if (due <= now) {
        overdue += 1;
        continue;
      }
      const soonAt =
        due -
        effectiveLeadMinutes(
          t.dueSoonLeadMinutes,
          mockServerSettings.task_due_soon_lead_minutes ?? DEFAULT_DUE_SOON_LEAD_MINUTES
        ) *
          60;
      if (soonAt <= now) dueSoon += 1;
      const change = soonAt > now ? soonAt : due;
      if (dueNextChangeTs === null || change < dueNextChangeTs) {
        dueNextChangeTs = change;
      }
    }
    return {
      open: openTasks.length,
      total: tasks.length,
      overdue,
      dueSoon,
      dueNextChangeTs,
    };
  },

  async terminateTask(id: string): Promise<void> {
    // Mirrors HandleMarkTaskTerminated: the only status change that does not go
    // through the task's own step reports; non-terminal only (done/terminated →
    // 409). Stamps closedTs and releases any bound outsource worker (the live
    // list drops it — the card's 外包 display honestly falls back to the bare
    // label).
    //
    // ⚠️ NOT owner-only since T-b56e (owner 2026-08-20, card rc-b896e3f641e7):
    // the task's own executor may terminate it too, unless that executor is an
    // outsource worker. This mock has no caller identity, so it cannot model
    // the gate — it answers as the cockpit's owner token always did.
    const t = findTask(id);
    if (TERMINAL_TASK_STATUSES.has(t.status)) {
      throw mockApiError(
        `http 409 for POST /api/tasks/${id}/mark-terminated`,
        409,
        `task '${id}' is already closed`
      );
    }
    t.status = "terminated";
    t.closedTs = Date.now() / 1000;
    t.updatedTs = t.closedTs;
    mockVoidWaitingCardsOf(id);
    outsourceWorkers = outsourceWorkers.filter((w) => w.taskId !== id);
    emitTopic("task");
      emitTopic("member");
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
  },

  async markTaskDone(id: string): Promise<void> {
    // Mirrors HandleMarkTaskDone: the action ready_for_done waits for. The
    // PRECONDITION is the whole point — anything other than ready_for_done is a
    // 409 that NAMES the status the task is actually in, so the cockpit can say
    // where the task went instead of "the action failed".
    //
    // ⚠️ THE AUTHZ IS NOT MODELLED, and it is the one that would 403 THIS
    // caller: the server admits the task's OWN executor here and refuses the
    // owner. The mock has no caller identity (the same limitation terminateTask
    // documents), so it answers as the cockpit's token — do NOT read a green
    // mock-backed test as evidence that the owner may mark_task_done.
    const t = findTask(id);
    if (t.status !== "ready_for_done") {
      throw mockApiError(
        `http 409 for POST /api/tasks/${id}/mark-done`,
        409,
        `task '${id}' is not ready for done (${t.status})`
      );
    }
    t.status = "done";
    t.closedTs = Date.now() / 1000;
    t.updatedTs = t.closedTs;
    mockVoidWaitingCardsOf(id);
    outsourceWorkers = outsourceWorkers.filter((w) => w.taskId !== id);
    emitTopic("task");
    emitTopic("outsource_worker");
  },

  async forceTaskDone(id: string, reason: string): Promise<void> {
    // Mirrors HandleForceTaskDone: closes ANY non-terminal task as done, over
    // the ready_for_done precondition. An already-terminal task is a 409 —
    // this forces the precondition, not the terminal wall.
    //
    // `reason` is OPTIONAL (owner ruling rc-a92a6252c3bd): blank closes the task
    // and leaves forcedDoneReason "". What does NOT depend on the reason is the
    // forcedDoneBy stamp — it is written on every forced close, which is what
    // makes a forced close distinguishable from a self-closed one at all.
    //
    // ⚠️ THE OWNER/ADMIN-ONLY FLOOR IS NOT MODELLED HERE either (no caller
    // identity). The route floor is the real gate; the cockpit's menu gate is
    // only about not offering an impossible button.
    const t = findTask(id);
    if (TERMINAL_TASK_STATUSES.has(t.status)) {
      throw mockApiError(
        `http 409 for POST /api/tasks/${id}/force-done`,
        409,
        `task '${id}' is already closed (${t.status})`
      );
    }
    t.status = "done";
    t.closedTs = Date.now() / 1000;
    t.updatedTs = t.closedTs;
    mockVoidWaitingCardsOf(id);
    t.forcedDoneBy = MOCK_OWNER_ID;
    t.forcedDoneReason = reason.trim();
    outsourceWorkers = outsourceWorkers.filter((w) => w.taskId !== id);
    emitTopic("task");
    emitTopic("outsource_worker");
  },

  async markTaskDuplicate(id: string, duplicateOf: string): Promise<void> {
    // Mirrors handle_mark_task_duplicate (T-02c9): mark the task a duplicate of
    // the original and close it. Keeps the depth-1 graph — the target must
    // exist, not be itself, not be itself duplicated, and this task must not
    // already be an original of another duplicate. Non-terminal only.
    const t = findTask(id);
    const conflict = (detail: string) =>
      mockApiError(
        `http 409 for POST /api/tasks/${id}/duplicate`,
        409,
        detail
      );
    if (!duplicateOf.trim()) {
      throw mockApiError(
        `http 422 for POST /api/tasks/${id}/duplicate`,
        422,
        "duplicate_of must not be blank"
      );
    }
    if (TERMINAL_TASK_STATUSES.has(t.status)) {
      throw conflict(`task '${id}' is already closed (${t.status})`);
    }
    if (duplicateOf === id) {
      throw conflict("a task cannot be marked a duplicate of itself");
    }
    const original = tasks.find((x) => x.id === duplicateOf);
    if (!original) {
      throw mockApiError(
        `http 404 for POST /api/tasks/${id}/duplicate`,
        404,
        `duplicate_of task '${duplicateOf}' not found`
      );
    }
    if (original.status === "duplicated") {
      throw conflict(
        `duplicate_of task '${duplicateOf}' is itself a duplicate; point at the ` +
          `final original it duplicates (${original.duplicateOf})`
      );
    }
    if (tasks.some((x) => x.duplicateOf === id)) {
      throw conflict(
        `task '${id}' is already the original of another duplicate; it cannot ` +
          `itself be marked duplicated`
      );
    }
    t.status = "duplicated";
    t.duplicateOf = duplicateOf;
    t.waitingReason = "";
    t.closedTs = Date.now() / 1000;
    t.updatedTs = t.closedTs;
    mockVoidWaitingCardsOf(id);
    outsourceWorkers = outsourceWorkers.filter((w) => w.taskId !== id);
    emitTopic("task");
      emitTopic("member");
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
  },

  async updateTaskDescription(
    id: string,
    description: string
  ): Promise<void> {
    // Mirrors HandleUpdateTaskDescription... (T-e271) rule for rule, because a
    // mock that is more permissive than the server lets a component pass here
    // and fail in production — and one that is stricter invents a refusal the
    // owner will never actually meet:
    //
    //   * unknown task -> 404 (findTask);
    //   * NO terminal check, deliberately. A closed task is editable and this
    //     is the one place the asymmetry with the artifact set is easy to
    //     "tidy up" by accident. Adding a 409 here would make the cockpit's
    //     tests agree with each other and disagree with the server.
    //   * an unchanged text is a no-op: nothing versioned, no `task` delta.
    //     The server compares before writing for the same reason.
    //
    //   * the value is TRIMMED before it is stored, and the unchanged
    //     comparison runs AFTER the trim — so re-sending a description with a
    //     stray trailing space is no change: nothing versioned, no `task`
    //     delta. 🔴 T-646a (owner card rc-0fb94a25a8a8, option ①) added this;
    //     before it, this field was stored raw and the title's twin trimmed,
    //     which is the drift that ticket existed to remove. A CONSEQUENCE worth
    //     knowing before you "simplify" it: a description of only whitespace
    //     trims to "" and therefore CLEARS.
    //
    // The absent-vs-empty distinction lives one layer up (the wire's optional
    // `description`); this seam's argument is always a concrete string, so ""
    // means clear, exactly as the http twin sends it.
    const t = findTask(id);
    const trimmed = description.trim();
    if (t.description === trimmed) return;
    recordDocumentHistory("task_description", id);
    t.description = trimmed;
    t.updatedTs = Date.now() / 1000;
    emitTopic("task");
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
  },

  async updateTaskTitle(id: string, title: string): Promise<void> {
    // Mirrors HandleUpdateTaskTitle... (T-2ebe) rule for rule, in the same
    // guard ORDER the server uses — 404 → (403, which never arises in the
    // owner's cockpit) → 400 blank → write:
    //
    //   * unknown task -> 404 (findTask);
    //   * NO terminal check, deliberately — a closed task is editable, exactly
    //     as on the description twin;
    //   * a BLANK title (empty or whitespace-only) -> 400 `title must not be
    //     blank`. 🔴 This is the one rule that parts company with the twin, in
    //     which "" CLEARS the field. A mock that cleared here would let the
    //     cockpit ship a wipe the server refuses;
    //   * the value is TRIMMED before it is stored, matching create_task, and
    //     the unchanged comparison runs AFTER the trim — so re-sending a title
    //     with a stray trailing space is no change: nothing versioned, no
    //     `task` delta.
    const t = findTask(id);
    const trimmed = title.trim();
    if (trimmed === "") {
      throw mockApiError(
        `http 400 for POST /api/tasks/${id}/title`,
        400,
        "title must not be blank"
      );
    }
    if (t.title === trimmed) return;
    recordDocumentHistory("task_title", id);
    t.title = trimmed;
    t.updatedTs = Date.now() / 1000;
    emitTopic("task");
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
  },

  async setTaskPriority(id: string, priority: string): Promise<void> {
    // Mirrors handle_set_task_priority: closed → 409; the closed high|mid|
    // low|frozen vocabulary → 422 otherwise (freeze/unfreeze ride this knob).
    // T-0786: the server also enforces executor/frozen authz rules for
    // non-owner callers — the mock is the owner's cockpit view, so those
    // 403 faces never arise here.
    const t = findTask(id);
    if (TERMINAL_TASK_STATUSES.has(t.status)) {
      throw mockApiError(
        `http 409 for POST /api/tasks/${id}/priority`,
        409,
        `task '${id}' is closed`
      );
    }
    if (!["high", "mid", "low", "frozen"].includes(priority)) {
      throw mockApiError(
        `http 422 for POST /api/tasks/${id}/priority`,
        422,
        "priority must be one of ['frozen', 'high', 'low', 'mid']"
      );
    }
    t.priority = priority;
    t.updatedTs = Date.now() / 1000;
    emitTopic("task");
  },

  async setTaskDue(
    id: string,
    dueTs: number | null,
    leadMinutes?: number | null
  ): Promise<void> {
    const t = findTask(id);
    if (TERMINAL_TASK_STATUSES.has(t.status)) {
      throw mockApiError(
        `http 409 for POST /api/tasks/${id}/due`,
        409,
        `task '${id}' is closed`
      );
    }
    if (dueTs !== null && !(dueTs > 0)) {
      throw mockApiError(
        `http 422 for POST /api/tasks/${id}/due`,
        422,
        "due_ts must be greater than 0"
      );
    }
    if (
      leadMinutes != null &&
      (leadMinutes < DUE_SOON_LEAD_MINUTES_MIN || leadMinutes > DUE_SOON_LEAD_MINUTES_MAX)
    ) {
      throw mockApiError(
        `http 422 for POST /api/tasks/${id}/due`,
        422,
        "due_soon_lead_minutes must be between 1 and 43200 minutes (30 days), or null to follow the Due-soon lead time setting (Settings › General)"
      );
    }
    if (dueTs === null && leadMinutes != null) {
      throw mockApiError(
        `http 422 for POST /api/tasks/${id}/due`,
        422,
        "due_soon_lead_minutes needs a due_ts: a task without a due date has no lead"
      );
    }
    t.dueTs = dueTs;
    if (dueTs === null) t.dueSoonLeadMinutes = null;
    else if (leadMinutes !== undefined) t.dueSoonLeadMinutes = leadMinutes;
    t.updatedTs = Date.now() / 1000;
    emitTopic("task");
  },

  async reassignTask(id: string, input: TaskReassignInput): Promise<void> {
    // Approximates the server's reassign: expire the task's waiting cards,
    // rewind non-terminal steps to pending, mint the new worker inline when the
    // target is 外包 (the server leaves that to the scheduler), move the task to
    // `reassigning` and notify the member sides. Not modelled: the
    // predecessor's write rights during the hold and the handover timeout.
    const t = findTask(id);
    const badRequest = (detail: string) =>
      mockApiError(
        `http 400 for POST /api/tasks/${id}/reassign`,
        400,
        detail
      );
    if (TERMINAL_TASK_STATUSES.has(t.status)) {
      throw mockApiError(
        `http 409 for POST /api/tasks/${id}/reassign`,
        409,
        `task '${id}' is already closed (${t.status})`
      );
    }
    // 🔴 NO frozen guard here, mirroring the server (owner ruling 2026-08-11,
    // T-b9f6). The mock used to 400 with 「is frozen; unfreeze it before
    // reassigning」 exactly as the handler did; both were removed together —
    // a mock that keeps a refusal the server dropped makes the cockpit's tests
    // green against a server that no longer exists.

    const target = input.target;
    let newMember: WireMember | undefined;
    let newWorker: OutsourceWorkerView | undefined;
    if (target.kind === "staff") {
      if (!target.memberId.trim()) {
        throw badRequest("target.member_id is required for kind 'staff'");
      }
      const m = wireMembers.find((x) => x.id === target.memberId);
      if (!m || m.roster_status !== "active") {
        throw badRequest(
          `target member '${target.memberId}' is not an active roster member`
        );
      }
      if (m.kind === "warden") {
        throw badRequest(
          `target member '${target.memberId}' is a machine (warden) — machines never execute tasks`
        );
      }
      if (t.executorKind === "staff" && t.executorId === target.memberId) {
        throw mockApiError(
          `http 409 for POST /api/tasks/${id}/reassign`,
          409,
          `member '${target.memberId}' is already the task's executor`
        );
      }
      newMember = m;
    } else {
      const effort = target.effort.trim() || "medium";
      if (!["low", "medium", "high", "xhigh", "max"].includes(effort)) {
        throw badRequest("target.effort must be one of low, medium, high, xhigh, max");
      }
      // The machine preference is a SPAWN-time knob with no mock surface (no
      // scheduler here) — validated by the server, dropped honestly here.
      newWorker = {
        id: `ow-mock-${Date.now().toString(16)}`,
        codename: outsourceCodename(
          t.id,
          outsourceWorkers.filter((w) => w.taskId === t.id).length,
        ),
        model: target.model.trim(),
        effort,
        status: "assigned",
        taskId: t.id,
        taskTitle: t.title,
        // The worker's task-status echo is the DERIVED status (T-9ca5); the
        // reassigning handover rides task.lock, not this field.
        taskStatus: "in_progress",
        createdTs: Date.now() / 1000,
      };
    }

    const stamp = Date.now();
    const oldKind = t.executorKind;
    const oldExecutor = t.executorId;

    // The question was addressed to the OLD executor, so its eventual answer is
    // no longer reliable: expire every waiting card the task holds (the new
    // executor re-opens one if it still matters). The mock's card→task linkage
    // rides the steps' replyCardId.
    for (const c of replyCards) {
      if (c.status !== "waiting") continue;
      if (!t.steps.some((st) => st.replyCardId === c.id)) continue;
      c.status = "expired";
      c.expiredTs = stamp / 1000;
      emitTopic("reply_card");
    }
    for (const st of t.steps) {
      if (TERMINAL_STEP_STATUSES.has(st.status)) continue;
      st.status = "pending";
      st.startedTs = 0;
      st.finishedTs = 0;
    }
    // The previous outsource worker is not dismissed here: on the server it
    // stays live through the `reassigning` hold and is fired when the successor
    // calls claim_task or the handover timeout reclaims it. The cockpit has no
    // claim action, so the mock keeps the predecessor as-is.
    if (newWorker) {
      outsourceWorkers.push(newWorker);
      t.executorKind = "outsource";
      t.executorId = newWorker.id;
    } else if (newMember) {
      t.executorKind = "staff";
      t.executorId = newMember.id;
    }
    // T-9ca5: `reassigning` is now an ORTHOGONAL LOCK, not a status. The task
    // keeps an honest DERIVED status (every live step just rewound to pending →
    // the task is in flight through the handover = in_progress) and carries the
    // reassigning lock until the new executor claims it (no cockpit surface for
    // that claim, so the mock leaves the lock standing — the reassigning-window
    // state). Leaving waiting_external clears its reason.
    t.lock = "reassigning";
    t.status = "in_progress";
    t.waitingReason = "";
    // Stamp the PREDECESSOR (T-ba04) so the 任務卡 can render the 前任 row and the
    // successor knows who to hand over with. Only when there WAS a prior executor.
    if (oldExecutor) {
      t.reassignedFrom = oldExecutor;
      t.reassignedFromKind = oldKind;
    }
    t.updatedTs = stamp / 1000;

    // Handover PAIRING notices (T-ba04): SERVER-authored (from="system", not the
    // owner), pairing predecessor and successor into a handover DIALOGUE. The
    // predecessor notice fires for a member OR outsource predecessor (the
    // outsource one is now kept live), the successor notice for a member only:
    // as on the server, a worker finds the task through its boot sequence's
    // reassigning-lock check.
    // 🔴 THE SUCCESSOR'S LABEL IS GONE (T-6f44). The predecessor notice no longer
    // names who took the task, so there is nothing left to label — and that is
    // what killed the fabricated 「外包（待排程指派）」 placeholder: an outsource
    // successor is minted by the scheduler LATER, so at reassign time there was
    // nobody to name and a hardcoded status string sat in a person's grammatical
    // slot. Only the id survives, and only to address the message.
    if (oldExecutor) {
      chatLog.push({
        id: `mock-reassign-old-${stamp}`,
        from: "system",
        to: oldExecutor,
        // 本體取自〈轉派・給前任〉文件（含 owner 的修改），首行與本體之間空一行，
        // 同 server 的 taskNoticeText。
        body: (
          `[${t.taskNo}] This task has been reassigned to a new assignee.` +
          "\n\n" +
          foldBootDoc("task_reassign_predecessor", "global").body
        ).trim(),
        ts: stamp / 1000,
        attachments: [],
        replyCardId: null,
      });
    }
    // `input.note` is deliberately NOT read here any more (T-6f44 / rc-0c36d8739b8f):
    // the handover note lives on the TASK and rides its DTO; stapling a copy under
    // the notice was the second one, and it was that copy which made these two
    // documents unsplittable.
    if (newMember) {
      let predecessor = "";
      if (oldExecutor) {
        const label =
          oldKind === "outsource"
            ? `Outsource ${outsourceWorkers.find((w) => w.id === oldExecutor)?.codename ?? oldExecutor}`
            : wireMembers.find((m) => m.id === oldExecutor)?.name || oldExecutor;
        predecessor = label === oldExecutor ? label : `"${label}" (${oldExecutor})`;
      }
      chatLog.push({
        id: `mock-reassign-new-${stamp}`,
        from: "system",
        to: newMember.id,
        // 本體取自〈轉派・給接手人〉文件（含 owner 的修改）；唯讀首行在沒有前任時
        // 換成 server 的 takeoverNoPredecessorHead。
        body: (
          (predecessor
            ? `[${t.taskNo}] You are taking over this task; your predecessor is ${predecessor}.`
            : `[${t.taskNo}] You are taking over this task; it has no predecessor.`) +
          "\n\n" +
          foldBootDoc("task_takeover_with_predecessor", "global").body
        ).trim(),
        ts: stamp / 1000,
        attachments: [],
        replyCardId: null,
      });
    }
    emitTopic("task");
      emitTopic("member");
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
  },

  async removeTaskArtifact(taskId: string, artifactId: string): Promise<void> {
    // Mirrors handle_remove_task_artifact (T-3dc5): the owner/admin un-pin.
    // Closed task → 409 (T-2654: the deliverable set is frozen in EVERY
    // direction, so un-pin is refused exactly like add and replace). Unknown artifact →
    // 404, wrong-task ownership → 400. The blob is left intact (the mock has no
    // blob store to touch). The 409 must come BEFORE the artifact lookup, same
    // as the server — a mock that deletes where production refuses is worse
    // than no mock at all, since the mock cockpit is how UI changes get checked.
    const t = findTask(taskId);
    if (TERMINAL_TASK_STATUSES.has(t.status)) {
      throw mockApiError(
        `http 409 for DELETE /api/tasks/${taskId}/artifact/${artifactId}`,
        409,
        `task '${taskId}' is closed (${t.status}) — its deliverables are frozen`
      );
    }
    const arts = t.artifacts ?? [];
    const art = arts.find((a) => a.id === artifactId);
    if (!art) {
      throw mockApiError(
        `http 404 for DELETE /api/tasks/${taskId}/artifact/${artifactId}`,
        404,
        `artifact '${artifactId}' not found`
      );
    }
    t.artifacts = arts.filter((a) => a.id !== artifactId);
    t.artifactCount = t.artifacts.length;
    // Server parity (T-60): un-pinning deletes the artifact's retained versions
    // in the SAME transaction. A mock that kept them would let a version list
    // outlive the artifact it belongs to — a state production cannot reach.
    artifactVersions.delete(artifactId);
    emitTopic("task");
  },

  async listTaskArtifactVersions(
    taskId: string,
    artifactId: string,
  ): Promise<TaskArtifactVersionView[]> {
    // Mirrors handle_list_task_artifact_history (T-60): the retained PREVIOUS
    // versions, newest first. An artifact that has never been replaced answers
    // [] (the honest "nothing has been replaced here"), never a 404. Read-only:
    // there is no restore verb to pair with it.
    //
    // KNOWN DIVERGENCE from the server's guard ladder: the server answers
    // unknown task 404 → unknown artifact 404 → artifact-on-a-different-task
    // 400, while this mock only ever looks inside the named task's own
    // artifacts, so a real artifact id belonging to ANOTHER task comes back 404
    // here and 400 there. No mock artifact verb models that 400, so do not
    // build a test of the 400 branch on this stub.
    const t = findTask(taskId);
    const art = (t.artifacts ?? []).find((a) => a.id === artifactId);
    if (!art) {
      throw mockApiError(
        `http 404 for GET /api/tasks/${taskId}/artifact/${artifactId}/history`,
        404,
        `artifact '${artifactId}' not found`,
      );
    }
    return structuredClone(artifactVersions.get(artifactId) ?? []);
  },

  async postTaskMessage(id: string, msg: TaskMessageInput): Promise<void> {
    // Mirrors handle_post_task_message: ONE ordinary chat message owner →
    // the task's executor (the mock pushes it into the shared chatLog, so the
    // executor's thread shows it exactly like a hand-typed message). An
    // unassigned executor is a 409; an empty message a 400.
    const t = findTask(id);
    if (!t.executorId) {
      throw mockApiError(
        `http 409 for POST /api/tasks/${id}/message`,
        409,
        `task '${id}' has no executor yet`
      );
    }
    const trimmed = msg.body.trim();
    const hasBody = trimmed.length > 0;
    const hasAtts = (msg.attachments ?? []).length > 0;
    if (!hasBody && !hasAtts) {
      throw mockApiError(
        `http 400 for POST /api/tasks/${id}/message`,
        400,
        "a message needs a body or attachments"
      );
    }
    const attachments = mockReferencedAttachments(msg.attachments, `POST /api/tasks/${id}/message`);
    const stamp = Date.now();
    // Server parity: the stored body is the TRIMMED text prefixed with the
    // task's display number so the executor sees which task the ruling is
    // about (an attachment-only message keeps the empty body — no prefix).
    //
    // 🔴 THE PREFIX NAMES THE KIND — `[TaskID=…]`, not a bare `[T-1]` (owner
    // 2026-09-08, rc-379631993586「ok. B.」). Kept in step with api_tasks.go
    // because the comment above says "Server parity" and NOTHING CHECKS IT:
    // no drift gate compares this mock against the Go handler, so the only
    // thing holding the two shapes together is that whoever changes one reads
    // this line. The four NOTICE heads below (轉派／接手／解除阻擋) still carry
    // the bare shape — that is deliberate, they are a separate ruling.
    const body = hasBody ? `[TaskID=${t.taskNo}] ${trimmed}` : trimmed;
    chatLog.push({
      id: `mock-task-msg-${stamp}`,
      from: MOCK_OWNER_ID,
      to: t.executorId,
      body,
      ts: stamp / 1000,
      attachments,
      replyCardId: null,
      taskId: t.id,
    });
  },

  async getOutsourceWorker(id: string): Promise<OutsourceWorkerView> {
    // The unified member read — the SAME projection the list serves.
    // Unknown → 404, matching the http adapter (the panel self-heals to the
    // roster). Live unread is computed the same way as the list.
    const w = outsourceWorkers.find((x) => x.id === id);
    if (!w) {
      const member = wireMembers.find((m) => m.id === id);
      if (member && isReadableByMemberId(member)) {
        return { ...toOutsourceWorker(member), unreadCount: unreadCountOf(id) };
      }
      throw mockApiError(
        `http 404 for GET /api/members/${id}`,
        404,
        `outsource worker ${id} not found`
      );
    }
    return {
      ...withWorkerTaskJoin(structuredClone(w)),
      unreadCount: unreadCountOf(w.id),
    };
  },

  async relocateOutsourceMember(id: string, machineId: string): Promise<void> {
    // 改機器 (T-f190). The mock has no scheduler, so it models the SERVER's
    // observable outcome honestly: write the owner-pinned desired_machine_id and,
    // for a CONCRETE machine id, reflect it as the new `machine` (the dispatch
    // the server would perform), resolving the id to its display name from the
    // machine registry. "" carries no target → `machine` is left untouched (never
    // fabricated). A released / unknown worker → 404, matching
    // the owner-only server handler.
    const w = outsourceWorkers.find((x) => x.id === id);
    if (!w || w.status === "released") {
      throw mockApiError(
        `http 404 for POST /api/members/${id}/relocate`,
        404,
        `outsource worker ${id} not found`
      );
    }
    w.desiredMachineId = machineId;
    if (machineId !== "") {
      const m = wireMembers.find(
        (x) => x.id === machineId && x.kind === "warden"
      );
      // A concrete pin the server would reject (unknown id) still 404s there;
      // here the picker only offers real online machines, so resolve honestly.
      w.machine = m ? m.name : machineId;
    }
      emitTopic("member");
    // T-91: the write answers a RECEIPT, not the worker. The receipt DOES carry
    // relocation_pending / relocation_deferred (it is the member arm's shape),
    // but the worker adapter reads neither, so the mock has nothing left to
    // stage: what used to be modelled here — Mock ↔ http parity (T-ed79 #5), a
    // LIVE worker's move deferred to its 收口 — was only ever readable through a
    // return value no caller took. The store above is what changed.
  },

  async refocusOutsourceMember(id: string): Promise<void> {
    // 換手 (T-32e1). The mock models the server's observable outcome: online-only
    // (409 unless presence "online"), stopped → 409, unknown/released → 404. On
    // success stamp refocus_since (the panel's 換手中 acknowledgement); the actual
    // kill+respawn is server-side, invisible here, so lifecycle is left untouched.
    const w = outsourceWorkers.find((x) => x.id === id);
    if (!w || w.status === "released") {
      throw mockApiError(
        `http 404 for POST /api/members/${id}/refocus`,
        404, `outsource worker ${id} not found`
      );
    }
    if (w.desiredState === "offline") {
      throw mockApiError(
        `http 409 for POST /api/members/${id}/refocus`,
        409, "refocus requires the outsource member to be online; this outsource member is stopping or stopped — press Wake to bring it back"
      );
    }
    if (w.presence !== "online") {
      throw mockApiError(
        `http 409 for POST /api/members/${id}/refocus`,
        409, "refocus requires the outsource member to be online"
      );
    }
    w.refocusSince = Date.now() / 1000;
      emitTopic("member");
    // T-91: the write answers a RECEIPT, not the worker; the store above is what
    // changed and the panel refetches.
  },

  async stopOutsourceMember(id: string): Promise<void> {
    // 停止 (T-f190; a GRACEFUL close-out since T-ed79). Held down: desired_state
    // offline (member parity) and the in-flight refocus cleared — but NO kill.
    // The worker is shown its 〈停止〉 and keeps its session until it reports
    // stopped, so a worker that was online projects "stopping" here, not
    // "stopped". unknown/released → 404. Idempotent.
    const w = outsourceWorkers.find((x) => x.id === id);
    if (!w || w.status === "released") {
      throw mockApiError(
        `http 404 for POST /api/members/${id}/deactivate`,
        404, `outsource worker ${id} not found`
      );
    }
    w.desiredState = "offline";
    w.refocusSince = null;
    w.refocusOp = undefined;
    w.presence = w.presence === "online" ? "stopping" : "stopped";
      emitTopic("member");
    // T-91: the write answers a RECEIPT, not the worker; the store above is what
    // changed and the panel refetches.
  },

  async acceleratedStopOutsourceMember(id: string): Promise<void> {
    // 加速停止 (T-ed79) — the MIDDLE rung. It escalates a wind-down that is
    // ALREADY open, so its refusal is what makes it an escalation rather than a
    // second stop button; the message names the rungs below it, mirroring the
    // server's acceleratedStopNeedsAnOpenWindDownMsg.
    const w = outsourceWorkers.find((x) => x.id === id);
    if (!w || w.status === "released") {
      throw mockApiError(
        `http 404 for POST /api/members/${id}/accelerated-stop`,
        404, `outsource worker ${id} not found`
      );
    }
    if (w.forcedStopLive) {
      throw mockApiError(
        `http 409 for POST /api/members/${id}/accelerated-stop`,
        409,
        MOCK_ACCELERATED_STOP_ALREADY_FORCED
      );
    }
    const windingDown =
      (w.desiredState === "offline" && w.presence === "stopping") ||
      (w.refocusSince ?? 0) > 0;
    if (w.presence !== "online" && w.presence !== "stopping") {
      throw mockApiError(
        `http 409 for POST /api/members/${id}/accelerated-stop`,
        409,
        MOCK_ACCELERATED_STOP_NEEDS_LIVE_SESSION
      );
    }
    if (!windingDown) {
      throw mockApiError(
        `http 409 for POST /api/members/${id}/accelerated-stop`,
        409,
        MOCK_ACCELERATED_STOP_NEEDS_OPEN_WIND_DOWN
      );
    }
    w.refocusOp = "accelerated_stop";
    // The SAME two arms as the member mock, through the same helper — the
    // server's worker DTO reads the shared `winddownDeadlineOf` since T-14
    // item 3, so a mock that stayed silent here would show the cockpit no
    // countdown where the real wire now carries one.
    const stamps = acceleratedStopStamps(w.desiredState === "offline");
    if (stamps.since !== null) w.refocusSince = stamps.since;
    w.refocusDeadline = stamps.deadline;
      emitTopic("member");
    // T-91: the write answers a RECEIPT, not the worker; the store above is what
    // changed and the panel refetches.
  },

  async forceStopOutsourceMember(id: string): Promise<void> {
    // 強制停止 — the THIRD rung. A live session is killed, but it stays
    // `stopping` until it actually drops, as on the server.
    const w = outsourceWorkers.find((x) => x.id === id);
    if (!w || w.status === "released") {
      throw mockApiError(
        `http 404 for POST /api/members/${id}/force-stop`,
        404, `outsource worker ${id} not found`
      );
    }
    w.desiredState = "offline";
    w.refocusSince = null;
    w.refocusOp = undefined;
    w.forcedStopLive = true;
    if (w.presence !== "online" && w.presence !== "stopping") {
      w.presence = "stopped";
      emitTopic("member");
      return;
    }
    w.presence = "stopping";
    afterMockForcedDisconnect(
      () => w.desiredState === "offline",
      () => {
        w.presence = "stopped";
      },
    );
      emitTopic("member");
    // T-91: the write answers a RECEIPT, not the worker; the store above is what
    // changed and the panel refetches.
  },

  async activateOutsourceMember(id: string, machineId?: string): Promise<void> {
    // 喚醒 (T-f190; the word since T-7526 — the path stays /restart). Inverse of stop: set desired_state back online + re-dispatch.
    // 409 only when the worker is actually ALIVE (T-7526 — see the guard below);
    // unknown/released → 404. The mock reflects the observable re-spawn as presence
    // "waking" (the server re-dispatches; boots afresh).
    const w = outsourceWorkers.find((x) => x.id === id);
    if (!w || w.status === "released") {
      throw mockApiError(
        `http 404 for POST /api/members/${id}/activate`,
        404, `outsource worker ${id} not found`
      );
    }
    // The activate stores the pin and nothing else, on both arms below, as the
    // server does. `machine` is NOT moved: a running session stays where it is,
    // and a fresh dispatch is reported by the warden, which the mock does not have.
    if (machineId !== undefined) w.desiredMachineId = machineId;
    // Mock ↔ http parity: a live session is left alone and the press leaves the
    // server's session_alive receipt, on both kinds (see activateMember).
    if (w.presence === "online") {
      w.lastOp = "start";
      w.lastOpOk = true;
      w.lastOpLog = "";
      w.lastOpReason = MOCK_SESSION_ALIVE_RECEIPT;
      w.lastOpAt = Date.now() / 1000;
      w.desiredState = "online";
      w.forcedStopLive = false;
      emitTopic("member");
      return;
    }
    w.desiredState = "online";
    w.forcedStopLive = false;
    w.presence = "waking";
      emitTopic("member");
    // Mock ↔ http parity (T-ed79 #12): the mock always "dispatches", so it never
    // reports activation_pending. The flag is deliberately NOT faked here — a
    // mock that invents a pending state teaches the panel a story the server
    // only tells in a condition this mock cannot reach (no kill target /
    // unreachable warden).
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
  },

  async patchOutsourceMember(
    id: string,
    patch: { runtime?: "claude" | "codex"; model: string; effort?: string }
  ): Promise<void> {
    // 換 model (T-f190). Persist model/effort; the respawn-to-take-effect-now is
    // server-side (invisible here). unknown/released → 404.
    const w = outsourceWorkers.find((x) => x.id === id);
    if (!w || w.status === "released") {
      throw mockApiError(
        `http 404 for POST /api/members/${id}`,
        404, `outsource worker ${id} not found`
      );
    }
    if (patch.runtime !== undefined) w.runtime = patch.runtime;
    w.model = patch.model;
    if (patch.effort !== undefined && patch.effort !== "") w.effort = patch.effort;
      emitTopic("member");
    // T-91: the write answers a RECEIPT, not the worker; the store above is what
    // changed and the panel refetches.
  },

  async getWorkerBootContext(id: string): Promise<string> {
    // Honest preview mirroring the backend buildWorkerBootContext (T-ba6b),
    // never a stored spawn-time text and never a token.
    //
    // 🔴 T-4595 rewrote this. It used to assemble 外包工作守則 → 你的身分 →
    // 你的任務 → 任務手冊, and NONE of those exist any more: a worker's boot
    // context is the STAFF fold (getMemberBootContext) MINUS the persona slot —
    // 系統互動 + User Language + 使用者自訂 + the boot sequence for the
    // worker's OWN runtime,
    // with not one word written for outsource readers. A mock that keeps the
    // old shape is worse than no mock: the cockpit's tests go green against a
    // fake server that still ships a document the real one deleted.
    const w = outsourceWorkers.find((x) => x.id === id);
    if (!w) {
      throw mockApiError(
        `http 404 for GET /api/outsource-workers/${id}/boot-context`,
        404, `outsource worker ${id} not found`
      );
    }
    const task = tasks.find((x) => x.id === w.taskId);
    if (!task) {
      throw mockApiError(
        `http 404 for GET /api/outsource-workers/${id}/boot-context`,
        404, `task ${w.taskId} not found`
      );
    }
    // The worker and its bound task are still resolved above, because the two
    // 404s are the contract that tells the panel the row is stale — but the
    // assembled text does not depend on either of them.
    const userText = foldGlobalContext().text;
    // FOLDED, like the staff preview and like the server, and for the
    // worker's OWN runtime: buildWorkerBootContext branches on it, so this does
    // too.
    const parts = [foldBootDoc("system_interaction", "global").text.trim()];
    const userLanguage = mockUserLanguageBlock();
    if (userLanguage) parts.push(userLanguage);
    if (userText.trim()) {
      parts.push(`# User additions\n\n${userText.trim()}`);
    }
    parts.push(
      foldBootDoc(
        "boot_sequence",
        w.runtime === "codex" ? "codex" : "claude",
      ).text.trim(),
    );
    return parts.join("\n\n") + "\n";
  },

  async listTaskTypes(): Promise<TaskTypeView[]> {
    // The LIGHT narrowing of the manuals store (same source of truth as the
    // manual editor — mirrors the http adapter reading the same endpoint).
    return sortedTaskManuals().map((m) => ({
      typeKey: m.typeKey,
      displayName: m.displayName,
      purpose: m.purpose,
    }));
  },

  async listTaskManuals(): Promise<TaskManualSummaryView[]> {
    // T-1170: the DIRECTORY. The long document is DROPPED here, the way
    // the server drops it — a mock that kept serving it would let the
    // manual sub-page keep reading a list row and stay green.
    return sortedTaskManuals().map((m) => {
      const { sopMd: _sop, ...row } = withManualSizes(m);
      return structuredClone(row);
    });
  },

  async getTaskManual(typeKey: string): Promise<TaskManualView> {
    return structuredClone(withManualSizes(findTaskManual(typeKey)));
  },

  async createTaskManual(displayName: string): Promise<{ typeKey: string }> {
    // Mirrors HandleCreateTaskManualApiTaskManualsPost's T-fa76 system-key
    // path: blank display name → 400; the type_key is MINTED server-side
    // ("tm-"+hex12 — never the user's text), and the created manual is BLANK
    // (spec §5.1). Display names are deliberately NOT unique (role-name
    // parity), so there is no duplicate 409 on this path.
    const name = displayName.trim();
    if (name === "") {
      throw mockApiError(
        "http 400 for POST /api/task-manuals",
        400,
        "display_name must not be blank"
      );
    }
    const manual: StoredTaskManual = {
      typeKey: `tm-${Array.from({ length: 12 }, () =>
        "0123456789abcdef".charAt(Math.floor(Math.random() * 16))
      ).join("")}`,
      displayName: name,
      purpose: "",
      fields: [],
      sopMd: "",
      assignee: null,
      updatedTs: Date.now() / 1000,
      isSeed: false,
      isDefault: false,
    };
    taskManuals.push(manual);
    emitTopic("task_manual");
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
    return { typeKey: manual.typeKey };
  },

  async updateTaskManual(
    typeKey: string,
    patch: TaskManualPatch
  ): Promise<void> {
    // Mirrors handle_update_task_manual: partial — only supplied fields
    // change; assignee is three-valued (omitted = unchanged, null = unset).
    const manual = findTaskManual(typeKey);
    // T-1f39 — the SOP is versioned on its own, and only when this write
    // actually changes it; 用途／識別鍵／display_name／assignee are not versioned
    // at all, so a write touching only those retains nothing anywhere
    // (taskManualHistoryStreams). The legacy `task_manual` bundle is retired:
    // nothing writes it, migration 00044 deleted its rows, and both
    // document-history routes now refuse it with 400 (server and mock alike).
    if (patch.sopMd !== undefined && patch.sopMd !== manual.sopMd) {
      recordDocumentHistory("task_manual_sop", typeKey);
    }
    if (patch.displayName !== undefined) manual.displayName = patch.displayName;
    if (patch.purpose !== undefined) manual.purpose = patch.purpose;
    if (patch.sopMd !== undefined) manual.sopMd = patch.sopMd;
    if (patch.fields !== undefined) {
      manual.fields = structuredClone(patch.fields);
    }
    if (patch.assignee !== undefined) {
      manual.assignee = structuredClone(patch.assignee);
    }
    manual.isDefault = false;
    manual.updatedTs = Date.now() / 1000;
    emitTopic("task_manual");
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
  },

  async deleteTaskManual(typeKey: string): Promise<void> {
    // Mirrors handle_delete_task_manual: OPEN (non-terminal) tasks of the
    // type block the delete with a 409 (spec §5.1 需先讓那些任務結束).
    if (findTaskManual(typeKey).isSeed) {
      throw mockApiError(
        `http 403 for DELETE /api/task-manuals/${typeKey}`,
        403,
        `task manual '${typeKey}' is built-in and cannot be deleted — reset it instead`
      );
    }
    const open = tasks.some(
      (t) => t.typeKey === typeKey && !TERMINAL_TASK_STATUSES.has(t.status)
    );
    if (open) {
      throw mockApiError(
        `http 409 for DELETE /api/task-manuals/${typeKey}`,
        409,
        `task type '${typeKey}' still has open tasks`
      );
    }
    taskManuals = taskManuals.filter((m) => m.typeKey !== typeKey);
    // All THREE series go with the manual, the legacy bundle included: a
    // readable revision of a deleted document makes 「永久移除」 false.
    for (const kind of MANUAL_KINDS) dropDocumentHistory(kind, typeKey);
    emitTopic("task_manual");
    if (taskManualSuggestedReplies.delete(typeKey)) emitTopic("task_manual_suggested_reply");
  },

  async resetTaskManual(typeKey: string): Promise<void> {
    const current = findTaskManual(typeKey);
    const seed = taskManualSeed(typeKey);
    if (!seed) {
      throw mockApiError(
        `http 409 for POST /api/task-manuals/${typeKey}/reset`,
        409,
        `reset is not applicable to task manual '${current.typeKey}': it was created on this station and has no shipped version — only built-in task manuals can be reset`
      );
    }
    recordDocumentHistory("task_manual_sop", typeKey);
    taskManuals = taskManuals.map((m) =>
      m.typeKey === typeKey ? structuredClone(seed) : m
    );
    emitTopic("task_manual");
  },

  // ── 傳承 (T-33) ──────────────────────────────────────────────────────────
  //
  // 🔴 THE MOCK APPLIES THE FILTER AND THE CAP THE SAME WAY THE SERVER DOES,
  // in the same order — filter, then sort, then spend the budget, then cut the
  // page. A mock that pages first would let a page-then-filter bug pass every
  // mock-mode test and only appear against the real server, which is the one
  // place nobody is looking when the cockpit is being built.

  async listLoreEntries(opts?: LoreListOptions): Promise<LoreEntryPageView> {
    // 🔴 THE PRECEDENCE IS MIRRORED, NOT REINVENTED. Each axis has a plural set
    // and a singular scalar; when both are given the SET wins and the scalar is
    // ignored — never ANDed, never unioned. A mock that ANDed them would let a
    // cockpit bug (sending both, meaning the set) pass every mock-mode test and
    // appear only against the real server, which is the one place nobody is
    // looking while the page is being built. An empty/absent set falls back to
    // the scalar; both empty means this axis does not narrow at all.
    const axis = <T extends string>(plural: T[] | undefined, single: T | undefined): T[] =>
      plural && plural.length > 0 ? plural : single ? [single] : [];
    const kinds = axis(opts?.scopeKinds, opts?.scopeKind);
    const keys = axis(opts?.scopeKeys, opts?.scopeKey);
    const states = axis(opts?.states, opts?.state);
    const authors = axis(opts?.authorIds, opts?.authorId);
    const loreTypes = opts?.loreTypes ?? [];
    const entryIds = (opts?.entryIds ?? []).filter((id) => id.trim() !== "");
    const titleQ = (opts?.q ?? "").trim().toLowerCase();
    for (const lt of loreTypes) {
      if (!isLoreType(lt)) {
        throw mockApiError(
          "http 400 for GET /api/lore",
          400,
          `lore_types must be one of ${LORE_TYPE_LIST} — got ${JSON.stringify(lt)}`
        );
      }
    }
    // `everyone` rows carry no key, so a key set narrows only the keyed kinds
    // asked beside `everyone`: everyone + agent + one member is that member's
    // boot list.
    const keyless = kinds.includes("everyone");
    const matches = mockLoreEntries.filter(
      (e) =>
        (kinds.length === 0 || kinds.includes(e.scopeKind as (typeof kinds)[number])) &&
        (keys.length === 0 ||
          keys.includes(e.scopeKey) ||
          (keyless && e.scopeKind === "everyone")) &&
        (states.length === 0 || states.includes(e.state)) &&
        (authors.length === 0 || authors.includes(e.authorId)) &&
        (loreTypes.length === 0 || loreTypes.includes(e.loreType)) &&
        (entryIds.length === 0 || entryIds.includes(e.id)) &&
        (titleQ === "" || e.title.toLowerCase().includes(titleQ))
    );
    const ordered = [...matches].sort(mockLoreOrder);

    // CONVERGED MEANS EXACTLY ONE kind and ONE key, `everyone` alone, or one
    // member's whole list (`everyone` + `agent` + its key), whose line is the
    // whole list's first drop.
    const everyoneOnly = kinds.length === 1 && kinds[0] === "everyone" && keys.length === 0;
    const memberList =
      kinds.length === 2 && kinds.includes("everyone") && kinds.includes("agent") && keys.length === 1;
    const walk = memberList
      ? mockLoreWalk("agent", keys[0])
      : (kinds.length === 1 && keys.length === 1 && kinds[0] !== "everyone") || everyoneOnly
        ? mockLoreWalk(kinds[0], keys[0] ?? "")
        : null;
    const line: MockLoreDrop = !walk
      ? { id: "", chars: 0 }
      : memberList
        ? walk.overall
        : { id: walk.firstDroppedId, chars: walk.firstDroppedChars };

    const limit = opts?.limit ?? 30;
    const offset = opts?.offset ?? 0;
    return {
      entries: structuredClone(ordered.slice(offset, offset + limit)).map((e) =>
        walk?.dropped.has(e.id) ? { ...e, dropped: walk.dropped.get(e.id) } : e
      ),
      limit,
      total: ordered.length,
      offset,
      capChars: walk?.capChars ?? 0,
      firstDroppedId: line.id,
      usedChars: walk?.usedChars ?? 0,
      firstDroppedChars: line.chars,
      budgetSegments: walk ? structuredClone(walk.segments) : [],
    };
  },

  async listLoreBudgets(): Promise<LoreBudgetTargetView[]> {
    const target = (scopeKind: LoreScopeKind, scopeKey: string): LoreBudgetTargetView => {
      const walk = mockLoreWalk(scopeKind, scopeKey);
      return {
        scopeKind,
        scopeKey,
        capChars: walk.capChars,
        usedChars: walk.usedChars,
        entryCount: walk.segments.reduce((n, s) => n + s.entryCount, 0),
        droppedCount: walk.droppedCount,
      };
    };
    return [
      target("everyone", ""),
      ...wireMembers
        .filter(
          (m) => m.roster_status !== "removed" && (m.kind === "staff" || m.kind === "outsource")
        )
        .map((m) => target("agent", m.id)),
      ...taskManuals.map((m) => target("manual", m.typeKey)),
    ];
  },

  async editLoreEntry(entryId: string, patch: LoreEntryEdit): Promise<void> {
    const path = `PATCH /api/lore/${entryId}`;
    const e = mockLoreEntries.find((x) => x.id === entryId);
    if (!e) throw mockApiError(`http 404 for ${path}`, 404, "no such 傳承 entry");
    if (patch.title === undefined && patch.body === undefined && patch.loreType === undefined) {
      throw mockApiError(`http 400 for ${path}`, 400, "nothing to change: send title, body or lore_type");
    }
    if (patch.title !== undefined && patch.title.trim() === "") {
      throw mockApiError(`http 400 for ${path}`, 400, "title must not be blank");
    }
    const titleCap = mockServerSettings.lore_cap_chars_title;
    if (patch.title !== undefined && [...patch.title].length > titleCap) {
      throw mockApiError(`http 400 for ${path}`, 400, `title is over the ${titleCap}-character cap`);
    }
    const bodyCap = mockServerSettings.lore_cap_chars_body;
    if (patch.body !== undefined && [...patch.body].length > bodyCap) {
      throw mockApiError(`http 400 for ${path}`, 400, `body is over the ${bodyCap}-character cap`);
    }
    if (patch.loreType !== undefined && !isLoreType(patch.loreType)) {
      throw mockApiError(
        `http 400 for ${path}`,
        400,
        `lore_type must be one of ${LORE_TYPE_LIST} — got ${JSON.stringify(patch.loreType)}`
      );
    }
    const textChanges =
      (patch.title !== undefined && patch.title !== e.title) ||
      (patch.body !== undefined && patch.body !== e.body);
    if (textChanges) recordDocumentHistory("lore_entry", entryId);
    if (patch.title !== undefined) e.title = patch.title;
    if (patch.body !== undefined) e.body = patch.body;
    if (patch.loreType !== undefined) e.loreType = patch.loreType;
    e.updatedTs = Date.now() / 1000;
  },

  // 🔴 THE THREE WRITES RESOLVE TO NOTHING, matching the http seam: the routes
  // answer bounded receipts (T-33) and the cockpit reconciles by refetching.
  // The mock still MUTATES its store, which is the part any caller can observe
  // — through listLoreEntries, exactly as against a real server.
  async writeLoreEntry(entry: LoreEntryWrite): Promise<void> {
    const loreType = (entry.loreType ?? "").trim();
    if (loreType === "") {
      throw mockApiError("http 400 for POST /api/lore", 400, LORE_TYPE_MISSING);
    }
    if (!isLoreType(loreType)) {
      throw mockApiError(
        "http 400 for POST /api/lore",
        400,
        `lore_type must be one of ${LORE_TYPE_LIST} — got ${JSON.stringify(loreType)}; nothing was written`
      );
    }
    const now = Date.now() / 1000;
    const seq = mockLoreEntries.length + 1;
    const made: LoreEntryView = {
      id: `L-${seq}`,
      seq,
      // The mock's writer is `mira`. Since the collapse a non-task write files
      // under the WRITER'S OWN member id whether the writer is staff or
      // outsource, so the key here is her id and not her `assistant` role key —
      // which is exactly the difference this line used to get wrong.
      scopeKind: entry.taskId ? "manual" : "agent",
      scopeKey: entry.taskId ? "tm-mock" : "mira",
      taskTypeKey: entry.taskId ? "tm-mock" : "",
      scopeOptions: entry.taskId
        ? ["manual", "agent", "everyone"]
        : ["agent", "everyone"],
      title: entry.title,
      body: entry.body,
      authorId: "mira",
      sourceTaskId: entry.taskId ?? "",
      state: "active",
      retireReason: "",
      effectiveTs: now,
      createdTs: now,
      updatedTs: now,
      loreType: loreType as LoreType,
    };
    mockLoreEntries.push(made);
  },

  async setLoreEntryState(
    entryId: string,
    state: LoreEntryState,
    retireReason?: string
  ): Promise<void> {
    const e = mockLoreEntries.find((x) => x.id === entryId);
    if (!e) {
      throw mockApiError(
        `http 404 for POST /api/lore/${entryId}/state`,
        404,
        "no such 傳承 entry"
      );
    }
    const now = Date.now() / 1000;
    if (state !== "retired") delete e.retiredTs;
    else if (e.state !== "retired") e.retiredTs = now;
    e.state = state;
    // Cleared by the two live states, exactly as the server does: a live entry
    // must not keep showing the explanation for a retirement that was undone.
    e.retireReason = state === "retired" ? (retireReason ?? "") : "";
    e.updatedTs = now;
  },

  async bumpLoreEntry(entryId: string): Promise<void> {
    const e = mockLoreEntries.find((x) => x.id === entryId);
    if (!e) {
      throw mockApiError(
        `http 404 for POST /api/lore/${entryId}/bump`,
        404,
        "no such 傳承 entry"
      );
    }
    // createdTs is NOT touched — that is what makes a bump reversible.
    e.effectiveTs = Date.now() / 1000;
    e.updatedTs = e.effectiveTs;
  },

  async setLoreEntryScope(entryId: string, scopeKind: LoreScopeKind): Promise<void> {
    const e = mockLoreEntries.find((x) => x.id === entryId);
    if (!e) {
      throw mockApiError(
        `http 404 for POST /api/lore/${entryId}/scope`,
        404,
        `no such lore entry: ${entryId}`
      );
    }
    if (scopeKind === "manual" && e.taskTypeKey === "") {
      throw mockApiError(
        `http 400 for POST /api/lore/${entryId}/scope`,
        400,
        `lore entry ${entryId} has no task type to key a manual scope to — its ` +
          "source task carries no type, or it has no source task and its author " +
          "is not an outsource member bound to a typed task"
      );
    }
    if (scopeKind === "agent" && !e.scopeOptions.includes("agent")) {
      throw mockApiError(
        `http 400 for POST /api/lore/${entryId}/scope`,
        400,
        `lore entry ${entryId} has no author on the roster (author_id ` +
          `${JSON.stringify(e.authorId)}), so an agent scope would ride no boot ` +
          "document; choose everyone or, if it has a task type, manual"
      );
    }
    const key =
      scopeKind === "agent" ? e.authorId : scopeKind === "manual" ? e.taskTypeKey : "";
    if (e.scopeKind === scopeKind && e.scopeKey === key) return;
    e.scopeKind = scopeKind;
    e.scopeKey = key;
    e.updatedTs = Date.now() / 1000;
  },

  async listDocs(): Promise<DocSummaryView[]> {
    return mockDocs.map((d) => ({ slug: d.slug, title: d.title }));
  },

  async getDoc(slug: string): Promise<DocView> {
    const doc = mockDocs.find((d) => d.slug === slug);
    if (!doc) {
      throw mockApiError(
        `http 404 for GET /api/docs/${slug}`,
        404,
        `doc '${slug}' not found`
      );
    }
    return structuredClone(doc);
  },

  async getMonitoring(): Promise<MonitoringView> {
    // Same seam as members: go through the wire→view mapper so the mock and the
    // real HTTP adapter map identically. Honest null/empty passes through.
    return toMonitoring(structuredClone(wireMonitoring));
  },

  async listMachines(): Promise<MachineView[]> {
    // (bin_status parity: see mockBinStatus below — the registry row carries
    // the same server-computed freshness verdict the real /api/machines does.)
    // The machine registry, DERIVED from the warden members in the roster so it
    // stays consistent with the mock members: each active warden IS a machine.
    // machine_id = the warden member id (the activate/rebind + teardown target);
    // display_name = the warden's display name; online = derived from the warden
    // member's presence. HONEST: it mirrors the member — the mock never fabricates
    // a reachable machine (the seed warden is offline → the picker's 0-online path).
    return wireMembers
      .filter((m) => m.kind === "warden" && m.roster_status !== "removed")
      .map(
        (m): WireMachine => ({
          machine_id: m.id,
          display_name: m.name,
          online: m.presence === "online",
          is_self: m.id === MOCK_SERVER_SELF_ID,
          bin_status: mockBinStatus.get(m.id) ?? null,
          warden_shape: mockWardenShape.get(m.id) ?? null,
          cutover_effect: mockCutoverEffect.get(m.id) ?? null,
          // claude probe columns (T-97ee): same honest-null contract as
          // bin_status — no probe fixture reads as the all-null unknown.
          claude_version: mockClaudeInfo.get(m.id)?.version ?? null,
          claude_cred_source: mockClaudeInfo.get(m.id)?.cred_source ?? null,
          claude_sub_readable: mockClaudeInfo.get(m.id)?.sub_readable ?? null,
        })
      )
      // The server-self row is ALWAYS first (stable sort keeps the rest in order).
      .sort((a, b) => Number(b.is_self) - Number(a.is_self))
      .map(toMachine);
  },

  async patchAccount(id: string, patch: AliasPatch): Promise<void> {
    // Mutate the demo fixture's display_name so a subsequent refetch shows the
    // new label (mirrors the BE AliasDTO rename; return void, caller refetches).
    if (patch.displayName !== undefined) {
      const a = wireMonitoring.accounts.find((x) => x.account === id);
      if (a) a.display_name = patch.displayName;
    }
  },

  async patchMachine(id: string, patch: AliasPatch): Promise<void> {
    // Rename a machine by machine_id (== the warden member id). The machine
    // registry derives its display name from the warden member, so we update that
    // member's name; a subsequent listMachines reflects the new label. We also
    // keep any monitoring row keyed by this machine's host in sync (harmless if
    // absent). Mirrors the BE AliasDTO rename; return void, caller refetches.
    if (patch.displayName !== undefined) {
      const w = wireMembers.find((m) => m.id === id);
      if (w) w.name = patch.displayName;
      const m = wireMonitoring.machines.find(
        (x) => x.machine === (w?.desired_machine_id ?? id)
      );
      if (m) m.display_name = patch.displayName;
    }
  },

  async onboardMachine(
    displayName: string,
    _opts?: OnboardOptions
  ): Promise<OnboardResultView> {
    // Fake onboard: the machine is created by DISPLAY NAME ONLY (no host) — the
    // server owns the opaque machine_id. We mint a stable id and push a warden
    // member under it (id === machine_id) so the machine surfaces via listMachines
    // and a later teardown/rename can address it by machine_id. The warden is
    // offline until it reports in (honest — never a fabricated online machine).
    // SECURITY: the token lives only in the returned string; we NEVER console.log
    // it or stash it anywhere the UI would leak.
    const name = displayName.trim();
    const machineId = `m-${Math.random().toString(36).slice(2, 10)}`;
    const token = `mock-warden-token-${Math.random().toString(36).slice(2, 14)}`;
    // Warden exec credentials expire on the org setting since T-fc53 (they were
    // PERMANENT, answering expires_in=0, until then). The mock answers the same
    // number its own settings face reports, because that is the invariant the
    // real server holds: expires_in IS auth.warden_credential_lifetime_secs.
    // The legacy ttlDays request option stays in the adapter signature for wire
    // compatibility and must not reach this number — on the real server it does
    // not either.
    // The boot command embeds a short-lived single-use claim code, never the
    // token (mirrors the real POST /api/machines onboard shape).
    const claimCode = `mock-claim-code-${Math.random().toString(36).slice(2, 14)}`;
    const bootCommand = `curl -fsSL 'https://officraft.local/install.sh?code=${claimCode}' | bash`;

    wireMembers.push({
      id: machineId,
      terminal_attach_command: mockTerminalAttachCommand(machineId),
      name: name || machineId,
      kind: "warden",
      role_key: "assistant",
      role_name: "",
      runtime: "claude",
      model: "",
      actual_model: "",
      actual_runtime: "",
      actual_effort: "",
      activity: null,
      actual_machine: "",
      runtime_login_warnings: [],
      model_call_warnings: [],
      model_call_last_success_ts: 0,
      refocus_op: "",
      refocus_deadline: 0,
      effort: "medium",
      desired_state: "offline",
      desired_machine_id: machineId,
      machine: "", // OBSERVED position: freshly onboarded warden, offline → "—"
      presence: "offline",
      refocus_since: 0,
      last_op: "",
      last_op_ok: null,
      last_op_log: "",
      last_op_reason: "",
      last_op_at: 0,
      forced_stop_at: 0,
      forced_stop_live: false,
      roster_status: "active",
      owner_id: MOCK_OWNER_ID,
      unread_count: 0,
      schema_version: 2,
    });

    const wire: WireOnboardResult = {
      member_id: machineId,
      machine_id: machineId,
      token,
      expires_in: mockServerSettings.warden_credential_lifetime_secs,
      boot_command: bootCommand,
      claim_code: claimCode,
      claim_expires_in: 600,
    };
    return toOnboardResult(wire);
  },

  async deleteMachine(memberId: string): Promise<DeleteResultView> {
    // Fake DELETE — a PURE roster soft-delete (delete ≠ uninstall ≠ stop): drop
    // the warden member + its machine row so a refetch reflects the removal. No
    // warden command is dispatched and there is NO teardown_command anymore
    // (mirrors the real MachineDeleteResultDTO {member_id, machine_id, removed}).
    const w = wireMembers.find((m) => m.id === memberId);
    const machineId = w?.desired_machine_id ?? "";
    wireMembers = wireMembers.filter((m) => m.id !== memberId);
    if (machineId) {
      wireMonitoring.machines = wireMonitoring.machines.filter(
        (m) => m.machine !== machineId
      );
    }
    const wire: WireDeleteResult = {
      member_id: memberId,
      machine_id: machineId,
      removed: true,
    };
    return toDeleteResult(wire);
  },

  async uninstallMachine(memberId: string): Promise<UninstallResultView> {
    // Fake uninstall — write the intent + report `dispatched` honestly by the
    // warden's live online flag (TRUE when online → the real reconcile arm would
    // drive the uninstall RPC; FALSE when already offline → nothing to command).
    // The record is KEPT (re-installable): we do NOT drop the member row. On a
    // dispatched uninstall we flip the warden offline so a refetch shows the
    // machine going offline (mirrors the fold converging to offline on the ok
    // receipt). Mirrors MachineUninstallResultDTO {member_id, machine_id, dispatched}.
    const w = wireMembers.find((m) => m.id === memberId);
    const machineId = w?.desired_machine_id ?? "";
    const dispatched = w?.presence === "online";
    if (w && dispatched) {
      w.presence = "offline";
    }
    const wire: WireUninstallResult = {
      member_id: memberId,
      machine_id: machineId,
      dispatched,
    };
    return toUninstallResult(wire);
  },

  async startRuntimeLogin(machineId: string, runtime: RuntimeLoginRuntime): Promise<RuntimeLoginView> {
    const path = `POST /api/machines/${machineId}/runtime-login`;
    for (const login of mockRuntimeLogins.values()) {
      if (
        login.machine_id === machineId &&
        login.runtime === runtime &&
        !["succeeded", "failed", "expired", "cancelled"].includes(login.state)
      ) {
        return toRuntimeLogin(login);
      }
    }
    const warden = wireMembers.find((m) => m.id === machineId && m.kind === "warden");
    if (!warden) {
      throw mockApiError(`http 404 for ${path}`, 404, `machine '${machineId}' not found`);
    }
    if (warden.presence !== "online") {
      throw mockApiError(
        `http 409 for ${path}`,
        409,
        "machine is offline; its warden cannot run a login"
      );
    }
    const id = `rl-mock-${Math.random().toString(36).slice(2, 10)}`;
    const login: WireRuntimeLogin = {
      login_id: id,
      machine_id: machineId,
      runtime,
      state: "starting",
      auth_url: null,
      user_code: null,
      expires_ts: null,
      account: null,
      reason: null,
      updated_ts: Date.now() / 1000,
    };
    mockRuntimeLogins.set(id, login);
    if (runtime === "codex") {
      setTimeout(() => {
        mockRuntimeLoginUpdate(id, {
          state: "awaiting_authorization",
          auth_url: "https://auth.openai.com/codex/device",
          user_code: "MOCK-CODE1",
          expires_ts: Date.now() / 1000 + 15 * 60,
        });
      }, 800);
      setTimeout(() => {
        mockRuntimeLoginUpdate(id, {
          state: "succeeded",
          account: { email: "owner@example.test", org_name: null, plan: "plus" },
        });
      }, 8000);
    } else {
      setTimeout(() => {
        mockRuntimeLoginUpdate(id, {
          state: "awaiting_code",
          auth_url: "https://claude.ai/oauth/authorize?mock=1",
        });
      }, 800);
    }
    return toRuntimeLogin(login);
  },

  async getRuntimeLogin(machineId: string, loginId: string): Promise<RuntimeLoginView> {
    const login = mockRuntimeLogins.get(loginId);
    if (!login || login.machine_id !== machineId) {
      mockRuntimeLoginNotFound(`GET /api/machines/${machineId}/runtime-login/${loginId}`, loginId);
    }
    return toRuntimeLogin(login);
  },

  async submitRuntimeLoginCode(
    machineId: string,
    loginId: string,
    _code: string
  ): Promise<RuntimeLoginView> {
    const path = `POST /api/machines/${machineId}/runtime-login/${loginId}/code`;
    const login = mockRuntimeLogins.get(loginId);
    if (!login || login.machine_id !== machineId) mockRuntimeLoginNotFound(path, loginId);
    if (login.state !== "awaiting_code") {
      throw mockApiError(
        `http 409 for ${path}`,
        409,
        `runtime login '${loginId}' is ${login.state}, not awaiting_code`
      );
    }
    mockRuntimeLoginUpdate(loginId, { state: "verifying" });
    setTimeout(() => {
      mockRuntimeLoginUpdate(loginId, {
        state: "succeeded",
        account: { email: "owner@example.test", org_name: "Mock Org" },
      });
    }, 800);
    return toRuntimeLogin(mockRuntimeLogins.get(loginId)!);
  },

  async cancelRuntimeLogin(machineId: string, loginId: string): Promise<RuntimeLoginView> {
    const login = mockRuntimeLogins.get(loginId);
    if (!login || login.machine_id !== machineId) {
      mockRuntimeLoginNotFound(
        `POST /api/machines/${machineId}/runtime-login/${loginId}/cancel`,
        loginId
      );
    }
    mockRuntimeLoginUpdate(loginId, { state: "cancelled", reason: "cancelled by the owner" });
    return toRuntimeLogin(mockRuntimeLogins.get(loginId)!);
  },

  async startRuntimeUpgrade(machineId: string, runtime: RuntimeUpgradeRuntime): Promise<RuntimeUpgradeView> {
    const path = `POST /api/machines/${machineId}/runtime-upgrade`;
    for (const upgrade of mockRuntimeUpgrades.values()) {
      if (
        upgrade.machine_id === machineId &&
        upgrade.runtime === runtime &&
        !["succeeded", "failed", "expired"].includes(upgrade.state)
      ) {
        return toRuntimeUpgrade(upgrade);
      }
    }
    const warden = wireMembers.find((m) => m.id === machineId && m.kind === "warden");
    if (!warden) {
      throw mockApiError(`http 404 for ${path}`, 404, `machine '${machineId}' not found`);
    }
    if (warden.presence !== "online") {
      throw mockApiError(`http 409 for ${path}`, 409, "machine is offline; its warden cannot run an upgrade");
    }
    const now = Date.now() / 1000;
    const id = `ru-mock-${Math.random().toString(36).slice(2, 10)}`;
    const upgrade: WireRuntimeUpgrade = {
      upgrade_id: id,
      machine_id: machineId,
      runtime,
      state: "starting",
      from_version: null,
      to_version: null,
      reason: null,
      started_ts: now,
      updated_ts: now,
    };
    mockRuntimeUpgrades.set(id, upgrade);
    const [from, to] = runtime === "codex" ? ["0.171.0", "0.179.0"] : ["2.1.200", "2.1.300"];
    setTimeout(() => mockRuntimeUpgradeUpdate(id, { state: "running", from_version: from }), 800);
    setTimeout(() => mockRuntimeUpgradeUpdate(id, { state: "succeeded", to_version: to }), 4000);
    return toRuntimeUpgrade(upgrade);
  },

  async getRuntimeUpgrade(machineId: string, upgradeId: string): Promise<RuntimeUpgradeView> {
    const upgrade = mockRuntimeUpgrades.get(upgradeId);
    if (!upgrade || upgrade.machine_id !== machineId) {
      throw mockApiError(
        `http 404 for GET /api/machines/${machineId}/runtime-upgrade/${upgradeId}`,
        404,
        `runtime upgrade '${upgradeId}' not found`
      );
    }
    return toRuntimeUpgrade(upgrade);
  },

  async getMachineBootCommand(_machineId: string): Promise<BootCommandView> {
    // Fake re-fetch of a machine's boot command: mint a FRESH one-time claim
    // code and return the same operator string format the onboard mock produces
    // (mirrors the real GET /api/machines/{id}/boot-command re-minting a claim
    // code). No machine is created — this re-issues the command for an existing
    // machine. The one-liner carries only the short-lived code, never a token.
    const claimCode = `mock-claim-code-${Math.random().toString(36).slice(2, 14)}`;
    return {
      command: `curl -fsSL 'https://officraft.local/install.sh?code=${claimCode}' | bash`,
      expiresInSecs: 600,
    };
  },

  async getMachineInstallCommand(_machineId: string): Promise<BootCommandView> {
    const joinCode = `mock-join-code-${Math.random().toString(36).slice(2, 14)}`;
    return {
      command: `curl -fsSL 'https://officraft.local/install-machine.sh' | sh -s -- --server-key ${"0".repeat(64)} --join-code ${joinCode}`,
      expiresInSecs: 600,
    };
  },

  async bootstrapOnServer(_machineId: string): Promise<BootstrapResultView> {
    // Fake one-click server install: the mock host has no real installer to run,
    // so it reports an honest fixed success (never a fabricated failure). The real
    // backend returns ok=false + the reason in `log` (e.g. the one-warden guard)
    // when the install is refused; the UI surfaces that path unchanged.
    return { ok: true, exitCode: 0, log: "(mock) warden installed on server" };
  },

  async teardownOnServer(machineId: string): Promise<TeardownHereResultView> {
    // Fake one-click server teardown: the mock host has no real launchd to bootout,
    // so it reports an honest fixed success (never a fabricated failure). CONFIRM-
    // THEN-REMOVE: only on ok do we drop the warden member + its machine row (the
    // real backend soft-deletes server-side only when the daemon is confirmed torn
    // down). The real backend returns ok=false + the reason in `log` + removed=false
    // when the local teardown fails; the UI surfaces that path unchanged.
    const w = wireMembers.find((m) => m.id === machineId);
    const host = w?.desired_machine_id ?? "";
    wireMembers = wireMembers.filter((m) => m.id !== machineId);
    if (host) {
      wireMonitoring.machines = wireMonitoring.machines.filter(
        (m) => m.machine !== host
      );
    }
    return {
      ok: true,
      exitCode: 0,
      log: "(mock) warden torn down on server",
      removed: true,
    };
  },

  async getVersion(): Promise<VersionView> {
    // Honest build identity — the same seam (wire→mapper) as everything else.
    return toVersion(structuredClone(MOCK_WIRE_VERSION));
  },

  async getBackupHealth(): Promise<BackupHealthView> {
    // Same seam (wire fixture → shared mapper) as everything else. The two
    // timestamps are anchored to the CALLING clock so the card's "landed N
    // ago" reads sanely in a long-lived mock session instead of counting up
    // from the epoch.
    const now = Math.floor(Date.now() / 1000);
    const wire = structuredClone(MOCK_WIRE_BACKUP_HEALTH);
    const interval =
      mockServerSettings.backup_interval_secs ?? BACKUP_INTERVAL_SECS_DEFAULT;
    wire.backup_interval_secs = interval;
    wire.stale_after_secs = 2 * interval;
    wire.newest_backup_ts = now - (wire.newest_backup_age_secs ?? 0);
    wire.checked_ts = now;
    const nextDue =
      (wire.newest_backup_ts ?? now) + (wire.backup_interval_secs ?? 0);
    wire.next_scheduled_backup_ts = Math.max(nextDue, now) + 450;
    wire.backup_pools?.forEach((pool) => {
      const age = pool.pool === "routine" ? 259200 : 518400;
      pool.oldest_backup_ts = now - age;
      const backups = pool.backups ?? [];
      backups.forEach((backup, index) => {
        backup.backup_ts =
          now - Math.round((age * index) / Math.max(1, backups.length - 1));
      });
    });
    return toBackupHealth(wire);
  },

  async getChannelStatus(): Promise<ChannelStatusView> {
    return toChannelStatus(mockChannelStatus);
  },

  async enableChannelEnforce(currentPassword: string): Promise<void> {
    if (mockChannelStatus.enforce) return;
    if (!mockChannelStatus.migration_complete) {
      throw mockApiError("http 409 for POST /api/channel/enforce", 409, "enforce mode can be turned on once everything has moved to the encrypted channel");
    }
    if (currentPassword !== mockPassword) {
      throw mockApiError("http 401 for POST /api/channel/enforce", 401, "invalid password");
    }
    mockChannelStatus.enforce = true;
  },

  async askLoreCleanupAssistant(): Promise<LoreCleanupAskOutcome> {
    const refuse = (message: string) => mockApiError("http 409 for POST /api/lore/cleanup/ask-assistant", 409, message);
    const live = mockLoreEntries.filter((e) => e.state !== "retired");
    if (live.length === 0) throw refuse("there is no lore to tidy up");
    const asked = JSON.stringify(live);
    if (asked === mockLoreCleanupAsked) return "already_sent";
    if (!wireMembers.some((m) => m.id === "mira" && m.roster_status !== "removed")) {
      throw refuse("there is no assistant (mira) on the roster to ask");
    }
    mockLoreCleanupAsked = asked;
    return "sent";
  },

  async askChannelMigrationAssistant(): Promise<ChannelMigrationAskOutcome> {
    if (mockChannelStatus.migration_complete) return "not_needed";
    if (mockChannelAskSent) return "already_sent";
    mockChannelAskSent = true;
    return "sent";
  },

  async askDiskCleanupAssistant(machineId: string): Promise<DiskCleanupAskOutcome> {
    const refuse = (status: number, message: string) =>
      mockApiError(`http ${status} for POST /api/machines/{machine_id}/disk-cleanup/ask-assistant`, status, message);
    const machine = (await mockApi.listMachines()).find((m) => m.machineId === machineId);
    if (!machine) throw refuse(404, `machine '${machineId}' not found`);
    if (!machine.online) throw refuse(409, "the machine is offline, so its disk cannot be cleaned up");
    const usage = wireMonitoring.machines.find((m) => m.machine === machineId)?.disk_usage;
    if (usage?.measured_at == null || usage.total_bytes == null) {
      throw refuse(409, "the machine's disk usage has not been measured yet");
    }
    if (mockDiskCleanupAsked.get(machineId) === usage.measured_at) return "already_sent";
    if (!wireMembers.some((m) => m.id === "mira" && m.roster_status !== "removed")) {
      throw refuse(409, "there is no assistant (mira) on the roster to ask");
    }
    mockDiskCleanupAsked.set(machineId, usage.measured_at);
    return "sent";
  },

  async registerBrowserChannelKey(): Promise<BrowserChannelKeyView> {
    // The mock has no channel: the browser layer only runs against a server.
    throw mockApiError("http 503 for POST /api/channel/browser-key", 503, "no encrypted channel in the mock");
  },

  async getSigningKeys(): Promise<SigningKeyView[]> {
    return toSigningKeys({ keys: mockSigningKeys });
  },

  async rotateSigningKey(): Promise<SigningKeyView[]> {
    // A real rotation: ADD a key, move the signing mark, drop nothing — so the
    // mock cannot make the card look right while the server behaviour it
    // stands in for would be wrong.
    for (const k of mockSigningKeys) k.is_signing = false;
    mockSigningKeys.push({
      key_id: `k-${mockSigningKeys.length}${"0123456789abcdef".repeat(2).slice(0, 15)}`,
      created_ts: Math.floor(Date.now() / 1000),
      is_signing: true,
    });
    return toSigningKeys({ keys: mockSigningKeys });
  },

  async removeSigningKey(keyId: string): Promise<SigningKeyView[]> {
    const target = mockSigningKeys.find((k) => k.key_id === keyId);
    // 🔴 THE SAME ENVELOPE THE WIRE RETURNS, not a plain Error. A mock that
    // throws bare prose makes `e.message` carry the reason, so a caller reading
    // the wrong field looks correct in mock mode and shows `http 409 for POST …`
    // against the real server. That is exactly what happened here, and
    // frontend/.claude/rules/data-layer.md requires this envelope for the reason
    // this comment exists.
    if (!target) {
      throw mockApiError(
        `http 404 for POST /api/auth/signing-keys/${keyId}/remove`,
        404,
        `no signing key '${keyId}'`,
      );
    }
    if (target.is_signing) {
      throw mockApiError(
        `http 409 for POST /api/auth/signing-keys/${keyId}/remove`,
        409,
        `key '${keyId}' is the one currently signing and cannot be removed — rotate first, then remove it`,
      );
    }
    mockSigningKeys = mockSigningKeys.filter((k) => k.key_id !== keyId);
    return toSigningKeys({ keys: mockSigningKeys });
  },

  async listSecrets(): Promise<SecretView[]> {
    return toSecrets({ secrets: mockSecrets });
  },

  async createSecret(input: SecretCreateInput): Promise<SecretView> {
    if (input.name.trim() === "" || input.value === "") {
      throw mockApiError(
        "http 400 for POST /api/secrets",
        400,
        input.name.trim() === "" ? "name must not be blank" : "value must not be empty",
      );
    }
    const now = Date.now() / 1000;
    const row: WireSecret = {
      id: `sec-${Math.random().toString(16).slice(2, 14).padEnd(12, "0")}`,
      name: input.name.trim(),
      note: input.note,
      created_ts: now,
      updated_ts: now,
      last_accessed_ts: null,
    };
    mockSecrets.push(row);
    return toSecret(row);
  },

  async updateSecret(id: string, patch: SecretUpdateInput): Promise<SecretView> {
    const row = mockSecretOrThrow("PATCH", id);
    if (patch.name !== undefined) row.name = patch.name.trim();
    if (patch.note !== undefined) row.note = patch.note;
    row.updated_ts = Date.now() / 1000;
    return toSecret(row);
  },

  async deleteSecret(id: string): Promise<SecretView> {
    const row = mockSecretOrThrow("DELETE", id);
    mockSecrets = mockSecrets.filter((s) => s.id !== id);
    return toSecret(row);
  },

  async uploadAttachment(
    file: Blob,
    filename: string,
    onProgress?: (sentBytes: number) => void,
  ): Promise<string> {
    const id = `att-${mockHex12()}`;
    const mime = attachmentMimeForName(filename);
    const textual = mime.startsWith("text/") || mime === "application/json";
    const read = (how: "text" | "url") =>
      new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(reader.error ?? new Error("read failed"));
        reader.onload = () => resolve(reader.result as string);
        if (how === "text") reader.readAsText(file);
        else reader.readAsDataURL(file);
      });
    const text = textual ? await read("text") : null;
    mockBlobs[id] = { filename, mime, text, url: await read("url"), size: file.size };
    onProgress?.(file.size);
    return id;
  },

  async listSharedDocs(): Promise<SharedDocView[]> {
    return [...mockSharedDocs]
      .sort((a, b) => (a.name === b.name ? (a.id < b.id ? -1 : 1) : a.name < b.name ? -1 : 1))
      .map(toSharedDoc);
  },

  async getSharedDoc(id: string): Promise<SharedDocDetailView> {
    const row = mockSharedDocOrThrow("GET", `/api/shared-docs/${id}`, id);
    const text = row.kind === "link" ? row.url : (mockBlobs[row.attachment_id]?.text ?? null);
    return toSharedDocDetail({
      ...row,
      text,
      text_omitted: text === null ? "binary" : null,
    });
  },

  async createSharedDoc(input: SharedDocCreateInput): Promise<string> {
    mockSharedDocNameOrThrow("POST", "/api/shared-docs", input.name.trim());
    const now = Date.now() / 1000;
    const row: WireSharedDoc = {
      id: `sd-${mockHex12()}`,
      kind: input.kind,
      name: input.name.trim(),
      description: input.description.trim(),
      ...mockSharedDocContent(input.kind, input.attachmentId, input.url),
      created_ts: now,
      created_by: "owner",
      updated_ts: now,
      updated_by: "owner",
      version_count: 1,
    };
    mockSharedDocs.push(row);
    emitTopic("shared_doc");
    return row.id;
  },

  async replaceSharedDoc(id: string, input: SharedDocReplaceInput): Promise<void> {
    const path = `/api/shared-docs/${id}/replace`;
    const row = mockSharedDocOrThrow("POST", path, id);
    mockSharedDocContentStamps[id] = mockSharedDocContentStamp(row);
    const name = input.name?.trim() ?? row.name;
    const description = input.description?.trim() ?? row.description;
    const newContent = Boolean(input.attachmentId?.trim() || input.url?.trim());
    mockSharedDocNameOrThrow("POST", path, name);
    if (input.name !== undefined && !name) {
      throw mockApiError(
        `http 400 for POST ${path}`,
        400,
        "name cannot be blank: omit it to keep the current name",
      );
    }
    if (!newContent && input.name === undefined && input.description === undefined) {
      const field = row.kind === "link" ? "url" : "attachment_id";
      throw mockApiError(
        `http 400 for POST ${path}`,
        400,
        `nothing to replace: send ${field} for a file of kind '${row.kind}', a name, or a description`,
      );
    }
    if (!newContent && name === row.name && description === row.description) {
      throw mockApiError(
        `http 400 for POST ${path}`,
        400,
        "nothing to replace: the name and description sent are the current ones",
      );
    }
    if (newContent) {
      const history = [mockSharedDocVersionOf(row), ...(mockSharedDocVersions[id] ?? [])];
      mockSharedDocVersions[id] = history.slice(0, MOCK_SHARED_DOC_KEEP);
      Object.assign(row, mockSharedDocContent(row.kind, input.attachmentId, input.url));
    }
    const now = Date.now() / 1000;
    if (newContent) mockSharedDocContentStamps[id] = { ts: now, by: "owner" };
    row.name = name;
    row.description = description;
    row.updated_ts = now;
    row.updated_by = "owner";
    row.version_count = (mockSharedDocVersions[id]?.length ?? 0) + 1;
    emitTopic("shared_doc");
  },

  async listSharedDocVersions(id: string): Promise<SharedDocVersionView[]> {
    mockSharedDocOrThrow("GET", `/api/shared-docs/${id}/versions`, id);
    return (mockSharedDocVersions[id] ?? []).map(toSharedDocVersion);
  },

  async restoreSharedDocVersion(id: string, versionId: number): Promise<void> {
    const path = `/api/shared-docs/${id}/versions/${versionId}/restore`;
    const row = mockSharedDocOrThrow("POST", path, id);
    const history = mockSharedDocVersions[id] ?? [];
    const version = history.find((v) => v.id === versionId);
    if (!version) {
      throw mockApiError(
        `http 404 for POST ${path}`,
        404,
        `version ${versionId} is not a retained version of file '${id}'`,
      );
    }
    mockSharedDocVersions[id] = [
      mockSharedDocVersionOf(row),
      ...history.filter((v) => v.id !== versionId),
    ];
    Object.assign(row, {
      attachment_id: version.attachment_id,
      filename: version.filename,
      mime: version.mime,
      url: version.url,
      updated_ts: Date.now() / 1000,
      updated_by: "owner",
    });
    mockSharedDocContentStamps[id] = { ts: row.updated_ts, by: "owner" };
    emitTopic("shared_doc");
  },

  async deleteSharedDoc(id: string): Promise<void> {
    mockSharedDocOrThrow("DELETE", `/api/shared-docs/${id}`, id);
    mockSharedDocs = mockSharedDocs.filter((d) => d.id !== id);
    delete mockSharedDocVersions[id];
    emitTopic("shared_doc");
  },

  async getAuthStatus(): Promise<AuthStatusView> {
    return {
      passwordSet: mockPasswordSet,
      mfaRequired: mockMfaActive,
      passkeyLoginAvailable: !isIpHost(window.location.hostname),
      displayLanguage: mockServerSettings.display_language,
      passwordJoinDisabled: false,
    };
  },

  async listPasskeys(): Promise<PasskeyView[]> {
    const here = window.location.hostname;
    return mockPasskeys.map((p) => toPasskey({ ...p, usable_here: p.rp_id === here }));
  },

  async beginPasskeyRegistration(currentPassword: string): Promise<PasskeyCeremonyView> {
    const host = window.location.hostname;
    if (isIpHost(host)) {
      throw mockApiError(
        "http 400 for POST /api/auth/passkeys/register/begin",
        400,
        `passkeys cannot be used on an IP address; open this site at http://localhost${window.location.port ? `:${window.location.port}` : ""} instead`,
      );
    }
    if (currentPassword !== mockPassword) {
      throw mockApiError("http 401 for POST /api/auth/passkeys/register/begin", 401, "invalid password");
    }
    if (mockPasskeys.length >= MOCK_PASSKEY_LIMIT) {
      throw mockApiError(
        "http 409 for POST /api/auth/passkeys/register/begin",
        409,
        `the owner already has ${MOCK_PASSKEY_LIMIT} passkeys, the limit; delete one first`,
      );
    }
    mockPasskeySeq += 1;
    mockPasskeyCeremony = `pkc-mock-${mockPasskeySeq}`;
    return {
      ceremonyId: mockPasskeyCeremony,
      options: {
        rp: { id: host, name: "OffiCraft" },
        user: { id: "b3duZXI", name: "owner", displayName: "owner" },
        challenge: "bW9jay1jaGFsbGVuZ2U",
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        timeout: 300000,
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
        attestation: "none",
      },
    };
  },

  async finishPasskeyRegistration(
    ceremonyId: string,
    _credential: Record<string, unknown>,
    name: string,
  ): Promise<PasskeyView> {
    const path = "/api/auth/passkeys/register/finish";
    if (ceremonyId !== mockPasskeyCeremony) {
      mockPasskeyCeremony = null;
      throw mockApiError(`http 400 for POST ${path}`, 400, "ceremony_id is unknown, expired, or already used");
    }
    mockPasskeyCeremony = null;
    if (!name.trim()) throw mockApiError(`http 400 for POST ${path}`, 400, "name must not be blank");
    const row: WirePasskey = {
      id: `pk-${mockPasskeySeq.toString(16).padStart(12, "0")}`,
      name: name.trim(),
      rp_id: window.location.hostname,
      origin: window.location.origin,
      created_ts: Date.now() / 1000,
      last_used_ts: null,
      usable_here: true,
      clone_warning_ts: null,
    };
    mockPasskeys.push(row);
    return toPasskey(row);
  },

  async deletePasskey(id: string): Promise<PasskeyView> {
    const row = mockPasskeys.find((p) => p.id === id);
    if (!row) {
      throw mockApiError(`http 404 for DELETE /api/auth/passkeys/${id}`, 404, `passkey '${id}' not found`);
    }
    mockPasskeys = mockPasskeys.filter((p) => p.id !== id);
    return toPasskey({ ...row, usable_here: row.rp_id === window.location.hostname });
  },

  async getMfaState(): Promise<MfaStateView> {
    return { offered: mockMfaOffered, enrolled: mockMfaActive };
  },

  async setMfaOffered(offered: boolean): Promise<MfaStateView> {
    // A rollout switch: it never touches mockMfaActive, mirroring the server.
    mockMfaOffered = offered;
    return { offered: mockMfaOffered, enrolled: mockMfaActive };
  },

  async enrollMfa(): Promise<MfaEnrollView> {
    // Same check order as the server: the feature gate first, then an active
    // factor is a 409 before any secret is minted (rotation must disable first).
    if (!mockMfaOffered) {
      throw mockApiError(
        "http 403 for POST /api/auth/mfa/enroll",
        403,
        "the second factor is not enabled on this server"
      );
    }
    if (mockMfaActive) {
      throw mockApiError(
        "http 409 for POST /api/auth/mfa/enroll",
        409,
        "a second factor is already active; disable it first"
      );
    }
    mockMfaPending = true;
    return {
      secret: MOCK_TOTP_SECRET,
      otpauthUri: `otpauth://totp/OffiCraft:owner?secret=${MOCK_TOTP_SECRET}&issuer=OffiCraft&algorithm=SHA1&digits=6&period=30`,
    };
  },

  async activateMfa(password: string, code: string): Promise<void> {
    if (!mockMfaOffered) {
      throw mockApiError(
        "http 403 for POST /api/auth/mfa/activate",
        403,
        "the second factor is not enabled on this server"
      );
    }
    if (mockMfaActive) {
      throw mockApiError(
        "http 409 for POST /api/auth/mfa/activate",
        409,
        "a second factor is already active"
      );
    }
    if (!mockMfaPending) {
      throw mockApiError(
        "http 409 for POST /api/auth/mfa/activate",
        409,
        "no pending enrolment; call /api/auth/mfa/enroll first"
      );
    }
    // BOTH factors, ONE indistinguishable refusal — the server's shape. The
    // pending secret SURVIVES either way: a typo must not force a fresh QR scan.
    if (
      password !== mockPassword ||
      code.replace(/[\s-]/g, "") !== MOCK_TOTP_CODE
    ) {
      throw mockApiError(
        "http 401 for POST /api/auth/mfa/activate",
        401,
        "invalid password or code"
      );
    }
    mockMfaPending = false;
    mockMfaActive = true;
  },

  async disableMfa(password: string, code: string): Promise<void> {
    if (!mockMfaActive) {
      throw mockApiError(
        "http 409 for POST /api/auth/mfa/disable",
        409,
        "no second factor is active"
      );
    }
    // BOTH factors, ONE indistinguishable refusal — the server's shape.
    if (
      password !== mockPassword ||
      code.replace(/[\s-]/g, "") !== MOCK_TOTP_CODE
    ) {
      throw mockApiError(
        "http 401 for POST /api/auth/mfa/disable",
        401,
        "invalid password or code"
      );
    }
    mockMfaActive = false;
    mockMfaPending = false;
  },

  async activate(
    claimToken: string,
    password: string,
    displayLanguage: "zh" | "en"
  ): Promise<void> {
    // Same check order as the server: already set → 409; claim → 401; then
    // the length rule.
    if (mockPasswordSet) {
      throw mockApiError(
        "http 409 for POST /api/auth/activate",
        409,
        "a password is already set"
      );
    }
    if (claimToken !== MOCK_CLAIM_TOKEN) {
      throw mockApiError(
        "http 401 for POST /api/auth/activate",
        401,
        "invalid claim token"
      );
    }
    if (password.length < 8) {
      throw mockApiError(
        "http 422 for POST /api/auth/activate",
        422,
        "password must be at least 8 characters"
      );
    }
    mockPasswordSet = true;
    mockPassword = password;
    mockServerSettings.display_language = displayLanguage;
  },

  async changePassword(
    currentPassword: string,
    newPassword: string
  ): Promise<void> {
    if (newPassword.length < 8) {
      throw mockApiError(
        "http 422 for POST /api/auth/change-password",
        422,
        "new_password must be at least 8 characters"
      );
    }
    if (!mockPasswordSet || currentPassword !== mockPassword) {
      throw mockApiError(
        "http 401 for POST /api/auth/change-password",
        401,
        "invalid password"
      );
    }
    mockPassword = newPassword;
  },

  async fetchThemeFromLink(url: string): Promise<string> {
    // Mirrors HandleFetchThemeApiThemeFetchPost (T-29c7) on the only half a
    // mock CAN mirror: the FORMAT refusal. There is no network here, so a
    // well-formed link answers with a canned bundle — a mock that failed every
    // link would make the import box untestable offline, and one that accepted
    // a malformed link would let a component pass here and 422 in production.
    //
    // Like the server, this checks format ONLY and says nothing about where
    // the link points (owner ruling 2026-08-03). The trimmed-and-parsed shape
    // is the same rule: absolute, http/https.
    let parsed: URL;
    try {
      parsed = new URL(url.trim());
    } catch {
      throw mockApiError(
        "http 422 for POST /api/theme/fetch",
        422,
        "url must be an absolute http:// or https:// link"
      );
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw mockApiError(
        "http 422 for POST /api/theme/fetch",
        422,
        "url must be an absolute http:// or https:// link"
      );
    }
    return JSON.stringify(
      {
        id: "custom-linked",
        name: "連結匯入的主題",
        colors: { "--color-bg": "#101018", "--color-accent": "#785af0" },
      },
      null,
      2
    );
  },

  async listThemes(): Promise<ThemeListItem[]> {
    // GET /api/themes -> id + name ONLY (T-83ef). The mock answers the same
    // narrow row the server does: a mock that handed back whole bundles here
    // would let a component read `colors` off a list row and still pass, then
    // find it undefined in production.
    return [...mockThemes.values()].map((t) => ({ id: t.id, name: t.name }));
  },

  async listThemeSets(): Promise<ThemeSetItem[]> {
    return structuredClone(mockListedThemeSets());
  },

  async putThemeSet(raw: ThemeSet): Promise<ThemeSetWriteReceipt> {
    const where = `http 422 for PUT /api/theme-sets/${raw.id}`;
    if (BUILTIN_THEME_SETS.some((b) => b.id === raw.id)) {
      throw mockApiError(where, 422, `"${raw.id}" is a built-in theme set id; a custom set needs its own id`);
    }
    const problem = themeSetProblem(raw);
    if (problem) throw mockApiError(where, 422, problem);
    const set = canonicalThemeSet(raw);
    const missing = set.dayParts.find((p) => !mockThemeExists(p.theme));
    if (missing) {
      throw mockApiError(
        where,
        422,
        `theme set "${set.id}": day_parts theme must be a built-in theme id or an existing custom theme id: "${missing.theme}"`
      );
    }
    const at = mockCustomThemeSets.findIndex((s) => s.id === set.id);
    if (at < 0 && mockCustomThemeSets.length >= MAX_CUSTOM_THEME_SETS) {
      throw mockApiError(
        where,
        422,
        `at most ${MAX_CUSTOM_THEME_SETS} custom theme sets may be saved — delete one first`
      );
    }
    if (at < 0) mockCustomThemeSets = [...mockCustomThemeSets, set];
    else mockCustomThemeSets = mockCustomThemeSets.map((s, i) => (i === at ? set : s));
    if (mockServerSettings.display_theme_set === set.id) {
      const changed =
        JSON.stringify(mockServerSettings.display_theme_schedule) !== JSON.stringify(set.dayParts);
      mockServerSettings.display_theme_schedule = structuredClone(set.dayParts);
      if (changed) emitTopic("settings");
    }
    return {
      created: at < 0,
      set: { ...structuredClone(set), builtin: false },
      displayThemeSet: mockServerSettings.display_theme_set,
      displayThemeSchedule: structuredClone(mockServerSettings.display_theme_schedule),
    };
  },

  async deleteThemeSet(id: string): Promise<ThemeSetDeleteResult> {
    if (BUILTIN_THEME_SETS.some((b) => b.id === id)) {
      throw mockApiError(
        `http 422 for DELETE /api/theme-sets/${id}`,
        422,
        `"${id}" is a built-in theme set and cannot be deleted`
      );
    }
    if (!mockCustomThemeSets.some((s) => s.id === id)) {
      throw mockApiError(`http 404 for DELETE /api/theme-sets/${id}`, 404, `theme set '${id}' not found`);
    }
    mockCustomThemeSets = mockCustomThemeSets.filter((s) => s.id !== id);
    if (mockServerSettings.display_theme_set === id) {
      mockServerSettings.display_theme_set = "";
      emitTopic("settings");
    }
    return { id, deleted: true, displayThemeSet: mockServerSettings.display_theme_set };
  },

  async getTheme(id: string): Promise<ThemeBundle> {
    const found = mockThemes.get(id);
    if (!found) {
      throw mockApiError(
        `http 404 for GET /api/themes/${id}`,
        404,
        "theme not found"
      );
    }
    return structuredClone(found);
  },

  async putTheme(bundle: ThemeBundle): Promise<ThemeWriteReceipt> {
    // Server parity, in the server's order: the path key is the bundle's own
    // id here (the adapter takes only the bundle), so the mismatch 422 is
    // checked against that same identity — it can only fire on a bundle whose
    // id is missing/not a string, which the validator names anyway.
    const err = validateThemeBundle(bundle, "theme");
    if (err) {
      throw mockApiError(
        `http 422 for PUT /api/themes/${bundle?.id}`,
        422,
        err
      );
    }
    const existing = mockThemes.has(bundle.id);
    if (!existing && mockThemes.size >= MAX_CUSTOM_THEMES) {
      // Creating past the cap is a 422; REPLACING is not capped (server parity).
      //
      // 🔴 The WORDING is parity too, and it is not the array validator's line.
      // `custom_themes must hold at most N themes` is what the whole-array
      // validator says — still reachable through link import, which hands it an
      // array. The per-theme endpoint counts rows instead and speaks to a person
      // (api_themes.go), naming no field: the row it would have to name does not
      // exist on the wire any more. This message is the one the cockpit actually
      // renders when the cap is hit on a device that did not know it was full
      // (the local pre-check catches the ordinary case), so a mock that made up
      // its own phrasing would put words on screen in a test that the owner can
      // never be shown.
      throw mockApiError(
        `http 422 for PUT /api/themes/${bundle.id}`,
        422,
        `at most ${MAX_CUSTOM_THEMES} custom themes may be saved — delete one first`
      );
    }
    // Map.set on an EXISTING key keeps its insertion position — which is
    // exactly the "a replace does not move the theme to the bottom" rule, so
    // nothing here has to re-implement it.
    const { logo: _logo, ...kept } = bundle as ThemeBundle & { logo?: unknown };
    mockThemes.set(
      bundle.id,
      structuredClone({ ...kept, colors: withoutRetiredThemeColors(bundle.colors) })
    );
    return {
      id: bundle.id,
      created: !existing,
      orderIdx: [...mockThemes.keys()].indexOf(bundle.id),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },

  async deleteTheme(id: string): Promise<ThemeDeleteResult> {
    if (!mockThemes.has(id)) {
      throw mockApiError(
        `http 404 for DELETE /api/themes/${id}`,
        404,
        "theme not found"
      );
    }
    mockThemes.delete(id);
    // The coupling the old whole-array settings write used to perform: the
    // ACTIVE theme just stopped existing, so display_theme goes back to "" in
    // this same call and the receipt SAYS so — that flag is the only way the
    // caller learns its theme changed without re-reading settings.
    const displayThemeReset = mockServerSettings.display_theme === id;
    if (displayThemeReset) mockServerSettings.display_theme = "";
    const without = (parts: readonly { start: string; theme: string }[]) => {
      const left = parts.filter((e) => e.theme !== id);
      return left.length < MIN_SCHEDULE_ENTRIES ? [] : left;
    };
    const followed = mockServerSettings.display_theme_set;
    const scheduleBefore = mockServerSettings.display_theme_schedule;
    const schedule = without(scheduleBefore);
    let setReset = false;
    const themeSetsUpdated: string[] = [];
    const themeSetsDeleted: string[] = [];
    const followedCustom = mockCustomThemeSets.some((set) => set.id === followed);
    mockCustomThemeSets = mockCustomThemeSets.flatMap((set) => {
      const parts = without(set.dayParts);
      if (parts.length === set.dayParts.length) return [set];
      if (parts.length === 0) {
        themeSetsDeleted.push(set.id);
        if (set.id === followed) setReset = true;
        return [];
      }
      themeSetsUpdated.push(set.id);
      return [{ ...set, dayParts: parts }];
    });
    const scheduleChanged = JSON.stringify(schedule) !== JSON.stringify(scheduleBefore);
    if (followed !== "" && !followedCustom && scheduleChanged) setReset = true;
    mockServerSettings.display_theme_schedule = schedule;
    if (setReset) mockServerSettings.display_theme_set = "";
    if (displayThemeReset || scheduleChanged || setReset) {
      emitTopic("settings");
    }
    return {
      id,
      deleted: true,
      displayThemeReset,
      displayThemeSchedule: structuredClone(mockServerSettings.display_theme_schedule),
      displayThemeSet: mockServerSettings.display_theme_set,
      themeSetsUpdated,
      themeSetsDeleted,
    };
  },

  async getServerSettings(): Promise<ServerSettingsView> {
    return toServerSettings(structuredClone(mockServerSettings));
  },

  async patchServerSettings(
    patch: ServerSettingsPatch
  ): Promise<ServerSettingsView> {
    // Validate BOTH fields before writing anything (server parity).
    if (patch.displayThemeSet !== undefined) {
      if (patch.displayThemeSchedule !== undefined) {
        throw mockApiError(
          "http 422 for PATCH /api/settings",
          422,
          "display_theme_set and display_theme_schedule cannot be sent together: a theme set brings its own schedule"
        );
      }
      const id = patch.displayThemeSet.trim();
      if (id !== "" && !mockListedThemeSets().some((s) => s.id === id)) {
        throw mockApiError(
          "http 422 for PATCH /api/settings",
          422,
          `display_theme_set must be "" or a theme set id list_theme_sets lists: "${id}"`
        );
      }
    }
    if (patch.ownerTokenTtl !== undefined && !TOKEN_TTL_CHOICES.has(patch.ownerTokenTtl)) {
      throw mockApiError(
        "http 422 for PATCH /api/settings",
        422,
        "owner_token_ttl must be one of 43200, 86400, 604800, 2592000 seconds"
      );
    }
    if (patch.agentTokenTtl !== undefined && !TOKEN_TTL_CHOICES.has(patch.agentTokenTtl)) {
      throw mockApiError("http 422 for PATCH /api/settings", 422, "agent_token_ttl must be one of 43200, 86400, 604800, 2592000 seconds");
    }
    if (
      patch.handoverPct !== undefined &&
      (patch.handoverPct < 40 || patch.handoverPct > 90)
    ) {
      throw mockApiError(
        "http 422 for PATCH /api/settings",
        422,
        "handover_pct must be between 40 and 90"
      );
    }
    if (patch.codexCompactionThreshold !== undefined && (patch.codexCompactionThreshold < 1 || patch.codexCompactionThreshold > 10)) {
      throw mockApiError("http 422 for PATCH /api/settings", 422, "codex_compaction_threshold must be between 1 and 10");
    }
    if (patch.noticePct !== undefined && (patch.noticePct < 1 || patch.noticePct > 89)) {
      throw mockApiError("http 422 for PATCH /api/settings", 422, "notice_pct must be between 1 and 89");
    }
    if (patch.codexNoticeRound !== undefined && (patch.codexNoticeRound < 1 || patch.codexNoticeRound > 10)) {
      throw mockApiError("http 422 for PATCH /api/settings", 422, "codex_notice_round must be between 1 and 10");
    }
    // The pair is checked against the POST-PATCH values, exactly like the
    // server: either number may be sent on its own, and what must hold is that
    // the soft notice still lands strictly before the final one.
    {
      const notice = patch.noticePct ?? mockServerSettings.notice_pct;
      const final = patch.handoverPct ?? mockServerSettings.handover_pct;
      if (notice >= final) {
        throw mockApiError("http 422 for PATCH /api/settings", 422, "notice_pct must be strictly below handover_pct");
      }
      const noticeRound = patch.codexNoticeRound ?? mockServerSettings.codex_notice_round;
      const finalRound = patch.codexCompactionThreshold ?? mockServerSettings.codex_compaction_threshold;
      if (noticeRound >= finalRound) {
        throw mockApiError("http 422 for PATCH /api/settings", 422, "codex_notice_round must be strictly below codex_compaction_threshold");
      }
    }
    if (
      patch.acceleratedGraceSecs !== undefined &&
      (patch.acceleratedGraceSecs < 10 || patch.acceleratedGraceSecs > 3600)
    ) {
      throw mockApiError("http 422 for PATCH /api/settings", 422, "accelerated_grace_secs must be between 10 and 3600 seconds");
    }
    if (
      patch.reassignHandoverTimeoutSecs !== undefined &&
      (patch.reassignHandoverTimeoutSecs < 60 || patch.reassignHandoverTimeoutSecs > 86400)
    ) {
      throw mockApiError("http 422 for PATCH /api/settings", 422, "reassign_handover_timeout_secs must be between 60 and 86400 seconds");
    }
    if (
      patch.runtimeLoginCheckIntervalSecs !== undefined &&
      (patch.runtimeLoginCheckIntervalSecs < 30 || patch.runtimeLoginCheckIntervalSecs > 3600)
    ) {
      throw mockApiError("http 422 for PATCH /api/settings", 422, "runtime_login_check_interval_secs must be between 30 and 3600 seconds");
    }
    if (
      patch.runtimeLoginRecheckIntervalSecs !== undefined &&
      (patch.runtimeLoginRecheckIntervalSecs < 30 || patch.runtimeLoginRecheckIntervalSecs > 3600)
    ) {
      throw mockApiError("http 422 for PATCH /api/settings", 422, "runtime_login_recheck_interval_secs must be between 30 and 3600 seconds");
    }
    if (
      patch.diskUsageIntervalSecs !== undefined &&
      (patch.diskUsageIntervalSecs < 600 || patch.diskUsageIntervalSecs > 86400)
    ) {
      throw mockApiError("http 422 for PATCH /api/settings", 422, "disk_usage_interval_secs must be between 600 and 86400 seconds");
    }
    if (
      patch.logKeepDays !== undefined &&
      (patch.logKeepDays < LOG_KEEP_DAYS_MIN || patch.logKeepDays > LOG_KEEP_DAYS_MAX)
    ) {
      throw mockApiError(
        "http 422 for PATCH /api/settings",
        422,
        `log_keep_days must be between ${LOG_KEEP_DAYS_MIN} and ${LOG_KEEP_DAYS_MAX} days`
      );
    }
    if (
      patch.updaterCheckIntervalSecs !== undefined &&
      (patch.updaterCheckIntervalSecs < 60 || patch.updaterCheckIntervalSecs > 3600)
    ) {
      throw mockApiError("http 422 for PATCH /api/settings", 422, "updater_check_interval_secs must be between 60 and 3600 seconds");
    }
    // T-fc53: the mock refuses exactly what the server refuses, so a UI that
    // only ever runs against the mock cannot ship a field that offers the owner
    // a number he would get a 422 for on a real install.
    if (
      patch.wardenCredentialLifetimeSecs !== undefined &&
      (patch.wardenCredentialLifetimeSecs < 86400 ||
        patch.wardenCredentialLifetimeSecs > 34560000)
    ) {
      // The sentence is copied VERBATIM from wardenCredLifetimeRangeMsg
      // (server/ocserverd/api_settings.go), which is where it is derived from the
      // bounds. It carries its own reasoning because the floor is otherwise
      // unguessable to whoever typed the number, and the mock has to show the owner
      // the same sentence the real station would — a shorter one here would make the
      // demo mode read as a different, gentler product.
      throw mockApiError("http 422 for PATCH /api/settings", 422, "warden_credential_lifetime_secs must be between 86400 and 34560000 seconds (one day through 400 days) — a warden renews at two thirds of the lifetime, so the remaining third is the window an offline machine has to get a replacement, and below a day that window stops surviving a working day of downtime");
    }
    if (patch.monitoringRefreshSeconds !== undefined && (patch.monitoringRefreshSeconds < 1 || patch.monitoringRefreshSeconds > 60)) {
      throw mockApiError("http 422 for PATCH /api/settings", 422, "monitoring_refresh_seconds must be between 1 and 60");
    }
    if (
      patch.taskDueSoonLeadMinutes !== undefined &&
      (patch.taskDueSoonLeadMinutes < DUE_SOON_LEAD_MINUTES_MIN ||
        patch.taskDueSoonLeadMinutes > DUE_SOON_LEAD_MINUTES_MAX)
    ) {
      throw mockApiError(
        "http 422 for PATCH /api/settings",
        422,
        "task_due_soon_lead_minutes must be between 1 and 43200 minutes (30 days)"
      );
    }
    if (
      patch.outsourceMaxParallel !== undefined &&
      (patch.outsourceMaxParallel < -1 || patch.outsourceMaxParallel > 20)
    ) {
      // Server parity: -1 = 無限 (unlimited), 0 = paused, 20 = ceiling.
      throw mockApiError(
        "http 422 for PATCH /api/settings",
        422,
        "outsource_max_parallel must be between -1 and 20 (-1 = unlimited)"
      );
    }
    // Server parity (T-3aeb / T-ae38 / T-30f1; floor rewritten by the owner's
    // 2026-09-07 ruling on card rc-5b66ba099e28, option [1]): all eight caps
    // share ONE floor, `DOC_CAP_CHARS_MIN`, so each moves in both directions.
    // They were raise-only, each floored at its own shipped default, on the
    // reasoning that lowering one stranded existing legal documents; it does
    // not — DocCapBlocked judges only the write in front of it, stored content
    // is never truncated and still reads back, and an over-cap document still
    // saves while it is getting shorter.
    for (const [field, wire] of [
      [patch.docCapCharsDuty, "doc_cap_chars_duty"],
      [patch.docCapCharsInsight, "doc_cap_chars_insight"],
      [patch.docCapCharsManualSop, "doc_cap_chars_manual_sop"],
      [patch.docCapCharsSystemInteraction, "doc_cap_chars_system_interaction"],
      [patch.docCapCharsBootSequence, "doc_cap_chars_boot_sequence"],
      [patch.docCapCharsOffboard, "doc_cap_chars_offboard"],
    ] as const) {
      if (
        field !== undefined &&
        (field < DOC_CAP_CHARS_MIN || field > DOC_CAP_CHARS_MAX)
      ) {
        throw mockApiError(
          "http 422 for PATCH /api/settings",
          422,
          `${wire} must be between ${DOC_CAP_CHARS_MIN} and ${DOC_CAP_CHARS_MAX} characters — a lowered cap binds the next write only; stored content over it is never truncated and still reads back`
        );
      }
    }
    // T-8: its own check. Its unit is FILES, not characters, and it is the only
    // knob on this endpoint whose value causes DELETION — so it cannot sit in a
    // table whose shared message talks about characters and floors.
    if (
      patch.backupRetain !== undefined &&
      (patch.backupRetain < BACKUP_RETAIN_MIN ||
        patch.backupRetain > BACKUP_RETAIN_MAX)
    ) {
      throw mockApiError(
        "http 422 for PATCH /api/settings",
        422,
        `backup_retain must be between ${BACKUP_RETAIN_MIN} and ${BACKUP_RETAIN_MAX} backups per pool`
      );
    }
    if (
      patch.backupIntervalSecs !== undefined &&
      (patch.backupIntervalSecs < BACKUP_INTERVAL_SECS_MIN ||
        patch.backupIntervalSecs > BACKUP_INTERVAL_SECS_MAX)
    ) {
      throw mockApiError(
        "http 422 for PATCH /api/settings",
        422,
        `backup_interval_secs must be between ${BACKUP_INTERVAL_SECS_MIN} and ${BACKUP_INTERVAL_SECS_MAX} seconds (1 hour to 7 days)`
      );
    }
    // T-c9b4: checked on its own, NOT as a row above — its floor and ceiling
    // are both its own, so the message above would quote a range that does not
    // apply to it.
    if (
      patch.chatBudgetChars !== undefined &&
      (patch.chatBudgetChars < CHAT_BUDGET_CHARS_MIN ||
        patch.chatBudgetChars > CHAT_BUDGET_CHARS_MAX)
    ) {
      throw mockApiError(
        "http 422 for PATCH /api/settings",
        422,
        `chat_budget_chars must be between ${CHAT_BUDGET_CHARS_MIN} and ${CHAT_BUDGET_CHARS_MAX} characters`
      );
    }
    // T-119: checked on its own for the same reason — its range is its own, so
    // the doc caps' message would quote the wrong numbers at it.
    if (
      patch.stepNoteCapChars !== undefined &&
      (patch.stepNoteCapChars < STEP_NOTE_CAP_CHARS_MIN ||
        patch.stepNoteCapChars > STEP_NOTE_CAP_CHARS_MAX)
    ) {
      throw mockApiError(
        "http 422 for PATCH /api/settings",
        422,
        `step_note_cap_chars must be between ${STEP_NOTE_CAP_CHARS_MIN} and ${STEP_NOTE_CAP_CHARS_MAX} characters`
      );
    }
    if (
      patch.secretCardUnretrievedTtlSecs !== undefined &&
      (patch.secretCardUnretrievedTtlSecs < SECRET_CARD_UNRETRIEVED_TTL_SECS_MIN ||
        patch.secretCardUnretrievedTtlSecs > SECRET_CARD_UNRETRIEVED_TTL_SECS_MAX)
    ) {
      throw mockApiError(
        "http 422 for PATCH /api/settings",
        422,
        `secret_card_unretrieved_ttl_secs must be between ${SECRET_CARD_UNRETRIEVED_TTL_SECS_MIN} and ${SECRET_CARD_UNRETRIEVED_TTL_SECS_MAX} seconds`
      );
    }
    if (
      patch.secretCardRetrievedRetentionSecs !== undefined &&
      (patch.secretCardRetrievedRetentionSecs < SECRET_CARD_RETRIEVED_RETENTION_SECS_MIN ||
        patch.secretCardRetrievedRetentionSecs > SECRET_CARD_RETRIEVED_RETENTION_SECS_MAX)
    ) {
      throw mockApiError(
        "http 422 for PATCH /api/settings",
        422,
        `secret_card_retrieved_retention_secs must be between ${SECRET_CARD_RETRIEVED_RETENTION_SECS_MIN} and ${SECRET_CARD_RETRIEVED_RETENTION_SECS_MAX} seconds`
      );
    }
    // T-33 傳承 knobs. TWO ranges, not one: the fold budgets are
    // document-sized and the entry bounds are sentence-sized, so a shared range
    // would either let a title grow into a document or stop a fold from holding
    // more than a paragraph. None of the four floors is its shipped default.
    for (const [field, value, min, max] of [
      [
        "lore_cap_chars_role",
        patch.loreCapCharsRole,
        LORE_FOLD_CAP_CHARS_MIN,
        LORE_FOLD_CAP_CHARS_MAX,
      ],
      [
        "lore_cap_chars_manual",
        patch.loreCapCharsManual,
        LORE_FOLD_CAP_CHARS_MIN,
        LORE_FOLD_CAP_CHARS_MAX,
      ],
      [
        "lore_cap_chars_title",
        patch.loreCapCharsTitle,
        LORE_ENTRY_CAP_CHARS_MIN,
        LORE_ENTRY_CAP_CHARS_MAX,
      ],
      [
        "lore_cap_chars_body",
        patch.loreCapCharsBody,
        LORE_ENTRY_CAP_CHARS_MIN,
        LORE_ENTRY_CAP_CHARS_MAX,
      ],
    ] as [string, number | undefined, number, number][]) {
      if (value !== undefined && (value < min || value > max)) {
        throw mockApiError(
          "http 422 for PATCH /api/settings",
          422,
          `${field} must be between ${min} and ${max} characters`
        );
      }
    }
    if (
      patch.ownerName !== undefined &&
      [...patch.ownerName.trim()].length > 80
    ) {
      // Server parity: trimmed, capped at 80 runes (T-0b41).
      throw mockApiError(
        "http 422 for PATCH /api/settings",
        422,
        "owner_name must be at most 80 characters"
      );
    }
    // 建議回覆 (T-122). Server parity, and the messages below are a HAND COPY of
    // server/ocserverd/api_settings.go — nothing compares the two files, so a
    // reworded refusal has to be changed in both.
    //
    // 🔴 [] IS LEGAL and clears the list. Over either bound is a REFUSAL, never
    // a truncation: a shortened sentence is one the owner never wrote, offered
    // to him one tap from being sent.
    for (const [wire, list] of [
      [SUGGESTED_REPLIES_REPLY_CARD_FIELD, patch.suggestedRepliesReplyCard],
      [SUGGESTED_REPLIES_TASK_MESSAGE_FIELD, patch.suggestedRepliesTaskMessage],
      [SUGGESTED_REPLIES_LORE_MESSAGE_FIELD, patch.suggestedRepliesLoreMessage],
      [SUGGESTED_REPLIES_CHAT_FIELD, patch.suggestedRepliesChat],
    ] as const) {
      if (list === undefined) continue;
      const entries = list.map((v) => v.trim()).filter((v) => v.length > 0);
      if (entries.some((v) => [...v].length > SUGGESTED_REPLY_MAX_LEN)) {
        throw mockApiError(
          "http 422 for PATCH /api/settings",
          422,
          `${wire} must be at most ${SUGGESTED_REPLY_MAX_LEN} characters per entry`
        );
      }
      if (entries.length > SUGGESTED_REPLIES_MAX_ENTRIES) {
        throw mockApiError(
          "http 422 for PATCH /api/settings",
          422,
          `${wire} must be at most ${SUGGESTED_REPLIES_MAX_ENTRIES} entries`
        );
      }
    }
    // display_theme is validated against the THEME STORE: "" | a built-in | an
    // id that exists in /api/themes (server parity). T-83ef: settings no
    // longer carries the bundles, so there is no "post-patch custom set" to
    // resolve against — the store IS the set.
    if (
      patch.displayTheme !== undefined &&
      !isValidDisplayTheme(patch.displayTheme.trim(), mockThemeIds())
    ) {
      throw mockApiError(
        "http 422 for PATCH /api/settings",
        422,
        'display_theme must be "", a built-in theme id, or an existing custom theme id'
      );
    }
    if (
      patch.displayLanguage !== undefined &&
      patch.displayLanguage.trim() !== "" &&
      !["zh", "en"].includes(patch.displayLanguage.trim())
    ) {
      // Server parity: enum-checked, "" clears (T-0b41-p2).
      throw mockApiError(
        "http 422 for PATCH /api/settings",
        422,
        "display_language must be one of zh, en"
      );
    }
    if (patch.ownerTokenTtl !== undefined) {
      mockServerSettings.owner_token_ttl = patch.ownerTokenTtl;
    }
    if (patch.agentTokenTtl !== undefined) {
      mockServerSettings.agent_token_ttl = patch.agentTokenTtl;
    }
    if (patch.handoverPct !== undefined) {
      mockServerSettings.handover_pct = patch.handoverPct;
    }
    if (patch.codexCompactionThreshold !== undefined) {
      mockServerSettings.codex_compaction_threshold = patch.codexCompactionThreshold;
    }
    if (patch.noticePct !== undefined) {
      mockServerSettings.notice_pct = patch.noticePct;
    }
    if (patch.codexNoticeRound !== undefined) {
      mockServerSettings.codex_notice_round = patch.codexNoticeRound;
    }
    if (patch.acceleratedGraceSecs !== undefined) {
      mockServerSettings.accelerated_grace_secs = patch.acceleratedGraceSecs;
    }
    if (patch.reassignHandoverTimeoutSecs !== undefined) {
      mockServerSettings.reassign_handover_timeout_secs = patch.reassignHandoverTimeoutSecs;
    }
    if (patch.runtimeLoginCheckIntervalSecs !== undefined) {
      mockServerSettings.runtime_login_check_interval_secs = patch.runtimeLoginCheckIntervalSecs;
    }
    if (patch.runtimeLoginRecheckIntervalSecs !== undefined) {
      mockServerSettings.runtime_login_recheck_interval_secs = patch.runtimeLoginRecheckIntervalSecs;
    }
    if (patch.diskUsageIntervalSecs !== undefined) {
      mockServerSettings.disk_usage_interval_secs = patch.diskUsageIntervalSecs;
    }
    if (patch.logKeepDays !== undefined) {
      mockServerSettings.log_keep_days = patch.logKeepDays;
    }
    if (patch.wardenCredentialLifetimeSecs !== undefined) {
      mockServerSettings.warden_credential_lifetime_secs = patch.wardenCredentialLifetimeSecs;
    }
    if (patch.monitoringRefreshSeconds !== undefined) {
      mockServerSettings.monitoring_refresh_seconds = patch.monitoringRefreshSeconds;
    }
    if (patch.outsourceMaxParallel !== undefined) {
      mockServerSettings.outsource_max_parallel = patch.outsourceMaxParallel;
    }
    if (
      patch.taskDueSoonLeadMinutes !== undefined &&
      patch.taskDueSoonLeadMinutes !== mockServerSettings.task_due_soon_lead_minutes
    ) {
      mockServerSettings.task_due_soon_lead_minutes = patch.taskDueSoonLeadMinutes;
      emitTopic("task");
    }
    if (patch.docCapCharsDuty !== undefined) {
      mockServerSettings.doc_cap_chars_duty = patch.docCapCharsDuty;
    }
    if (patch.docCapCharsInsight !== undefined) {
      mockServerSettings.doc_cap_chars_insight = patch.docCapCharsInsight;
    }
    if (patch.docCapCharsManualSop !== undefined) {
      mockServerSettings.doc_cap_chars_manual_sop = patch.docCapCharsManualSop;
    }
    if (patch.docCapCharsSystemInteraction !== undefined) {
      mockServerSettings.doc_cap_chars_system_interaction =
        patch.docCapCharsSystemInteraction;
    }
    if (patch.docCapCharsBootSequence !== undefined) {
      mockServerSettings.doc_cap_chars_boot_sequence =
        patch.docCapCharsBootSequence;
    }
    if (patch.docCapCharsOffboard !== undefined) {
      mockServerSettings.doc_cap_chars_offboard = patch.docCapCharsOffboard;
    }
    if (patch.chatBudgetChars !== undefined) {
      mockServerSettings.chat_budget_chars = patch.chatBudgetChars;
    }
    if (patch.stepNoteCapChars !== undefined) {
      mockServerSettings.step_note_cap_chars = patch.stepNoteCapChars;
    }
    if (patch.secretCardUnretrievedTtlSecs !== undefined) {
      mockServerSettings.secret_card_unretrieved_ttl_secs = patch.secretCardUnretrievedTtlSecs;
    }
    if (patch.secretCardRetrievedRetentionSecs !== undefined) {
      mockServerSettings.secret_card_retrieved_retention_secs = patch.secretCardRetrievedRetentionSecs;
    }
    if (patch.loreCapCharsRole !== undefined) {
      mockServerSettings.lore_cap_chars_role = patch.loreCapCharsRole;
    }
    if (patch.loreCapCharsManual !== undefined) {
      mockServerSettings.lore_cap_chars_manual = patch.loreCapCharsManual;
    }
    if (patch.loreCapCharsTitle !== undefined) {
      mockServerSettings.lore_cap_chars_title = patch.loreCapCharsTitle;
    }
    if (patch.loreCapCharsBody !== undefined) {
      mockServerSettings.lore_cap_chars_body = patch.loreCapCharsBody;
    }
    if (patch.backupRetain !== undefined) {
      mockServerSettings.backup_retain = patch.backupRetain;
    }
    if (patch.backupIntervalSecs !== undefined) {
      mockServerSettings.backup_interval_secs = patch.backupIntervalSecs;
    }
    if (patch.updaterReceiveBeta !== undefined) {
      mockServerSettings.updater_receive_beta = patch.updaterReceiveBeta;
    }
    if (patch.updaterAutoUpdate !== undefined) {
      mockServerSettings.updater_auto_update = patch.updaterAutoUpdate;
    }
    if (patch.developerMode !== undefined) {
      mockServerSettings.developer_mode = patch.developerMode;
    }
    if (patch.updaterCheckIntervalSecs !== undefined) {
      mockServerSettings.updater_check_interval_secs = patch.updaterCheckIntervalSecs;
    }
    if (patch.updaterAnnounceFeatures !== undefined) {
      mockServerSettings.updater_announce_features = patch.updaterAnnounceFeatures;
    }
    if (patch.ownerName !== undefined) {
      mockServerSettings.owner_name = patch.ownerName.trim();
    }
    // 建議回覆 (T-122; the 傳承 list T-33): each list is REPLACED wholesale and
    // independently — the rows are separate rows for exactly this reason.
    if (patch.suggestedRepliesReplyCard !== undefined) {
      mockServerSettings = withSuggestedRepliesReplyCard(
        mockServerSettings,
        patch.suggestedRepliesReplyCard
          .map((v) => v.trim())
          .filter((v) => v.length > 0),
      );
    }
    if (patch.suggestedRepliesTaskMessage !== undefined) {
      mockServerSettings = withSuggestedRepliesTaskMessage(
        mockServerSettings,
        patch.suggestedRepliesTaskMessage
          .map((v) => v.trim())
          .filter((v) => v.length > 0),
      );
    }
    if (patch.suggestedRepliesChat !== undefined) {
      mockServerSettings = withSuggestedRepliesChat(
        mockServerSettings,
        patch.suggestedRepliesChat
          .map((v) => v.trim())
          .filter((v) => v.length > 0),
      );
    }
    if (patch.suggestedRepliesLoreMessage !== undefined) {
      mockServerSettings = withSuggestedRepliesLoreMessage(
        mockServerSettings,
        patch.suggestedRepliesLoreMessage
          .map((v) => v.trim())
          .filter((v) => v.length > 0),
      );
    }
    if (patch.pushContactEmail !== undefined) {
      const email = patch.pushContactEmail.trim();
      if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || /\.(local|localhost|internal|test|invalid|example)$/i.test(email))) {
        throw mockApiError("http 422 for PATCH /api/settings", 422, "push_contact_email must be a public email address");
      }
      mockServerSettings.push_contact_email = email;
    }
    // display_theme (T-83ef): an explicit value wins, and an omitted one changes
    // NOTHING — no sweep of a now-dangling active theme.
    //
    // 🔴 THE ABSENCE IS THE PARITY. Both sides used to sweep here, back when
    // this endpoint also wrote the bundles and could therefore orphan the active
    // theme itself. It cannot any more: DELETE /api/themes/{id} performs the
    // reset and reports it in its receipt. api_settings.go says exactly why it
    // dropped its sweep — "a second opinion about a fact that endpoint already
    // settled, and the two would drift" — and this mock kept sweeping, so the
    // two that drifted were the server and this file. That comment predicted its
    // own situation and nothing noticed.
    //
    // What it cost: a settings row naming a theme with no row heals ITSELF here
    // on the next unrelated PATCH, and never heals in production. A mock that is
    // kinder than the server lets a test go green on a state the owner would
    // still be sitting in.
    if (patch.displayTheme !== undefined) {
      mockServerSettings.display_theme = patch.displayTheme.trim();
    }
    if (patch.displayLanguage !== undefined) {
      mockServerSettings.display_language = patch.displayLanguage.trim();
    }
    // display_wide (T-756f) is a plain bool — nothing to validate, and an
    // omitted field never changes it (PATCH semantics, server parity).
    if (patch.displayWide !== undefined) {
      mockServerSettings.display_wide = patch.displayWide;
    }
    if (patch.externalCardLook !== undefined) {
      mockServerSettings.external_card_look = patch.externalCardLook;
    }
    if (patch.displaySeasonalTheme !== undefined) {
      mockServerSettings.display_seasonal_theme = patch.displaySeasonalTheme;
    }
    if (patch.displayThemeSchedule !== undefined) {
      const list = patch.displayThemeSchedule.map((e) => ({ start: e.start, theme: e.theme }));
      if (themeScheduleProblem(list) !== null) {
        throw mockApiError("http 422 for PATCH /api/settings", 422, "display_theme_schedule breaks a rule");
      }
      const missing = list.find(
        (e) => !isBuiltinTheme(e.theme) && !isBundledBuiltinTheme(e.theme) && !mockThemes.has(e.theme)
      );
      if (missing) {
        throw mockApiError(
          "http 422 for PATCH /api/settings",
          422,
          `display_theme_schedule theme must be a built-in theme id or an existing custom theme id: "${missing.theme}"`
        );
      }
      mockServerSettings.display_theme_schedule = list.sort((a, b) => (a.start < b.start ? -1 : 1));
      mockServerSettings.display_theme_set = "";
    }
    if (patch.displayThemeSet !== undefined) {
      const id = patch.displayThemeSet.trim();
      if (id !== "") {
        const set = mockListedThemeSets().find((s) => s.id === id);
        mockServerSettings.display_theme_schedule = set!.dayParts.map((e) => ({ ...e }));
      }
      mockServerSettings.display_theme_set = id;
    }
    // onboarding_dismissed (T-0648) — server parity: the stamp lives ON the
    // report row, and only a `failed` report has a banner up to close. Every
    // other state is refused with 409, exactly as setOnboardingDismissed does:
    // no report at all (mock mode's standing state until a test seeds one via
    // __injectMockOnboardingReport), or a run still `running`. What the
    // `running` refusal buys server-side is not the stamp's visibility — a
    // stamp there is wiped by whichever terminal path lands next — but the
    // WRITE: the server's dismissal is an unlocked read-modify-write of the
    // whole report row and the only writer that can run CONCURRENTLY with the
    // run, so writing back a pre-verdict copy ERASES the failure and strands
    // the report in `running`, where no banner draws and onboarding never
    // re-runs. The mock has no concurrent writer to reproduce that, so it
    // copies the REFUSAL, which is the part callers can observe. Like the
    // server, this runs LAST — the settings fields above are already applied
    // when the refusal is thrown.
    if (patch.onboardingDismissed !== undefined) {
      if (mockServerSettings.onboarding?.state !== "failed") {
        // This sentence is a SECOND hand copy of errNoOnboardingBanner's, and
        // it stays one: NOT ONE cross-language string contract in this repo
        // reaches error-envelope text. Every `drift-*` gate in the Makefile
        // regenerates from a source that carries something else — schema
        // descriptions (spec/openapi.json), UI wording (locales/en.ts),
        // --color-* names (styles/theme.css), --font-* names and safe-family
        // stacks (themeFonts.source.json). Binding these two copies would mean
        // inventing a generator for one string. Nothing depends on the wording
        // either: the tests on both sides assert the STATUS (and the code
        // derived from it), and the banner's only caller discards the rejection
        // entirely — it puts itself back up rather than showing the server's
        // sentence.
        throw mockApiError(
          "http 409 for PATCH /api/settings",
          409,
          "no onboarding banner is up to dismiss — the first-run report is absent or not in a failed state"
        );
      }
      mockServerSettings.onboarding = {
        ...mockServerSettings.onboarding,
        dismissed_at: patch.onboardingDismissed ? Date.now() / 1000 : 0,
      };
    }
    if (Object.values(patch).some((v) => v !== undefined)) emitTopic("settings");
    return toServerSettings(structuredClone(mockServerSettings));
  },

  async getPushPublicKey(): Promise<string> {
    // A valid-size P-256 public-key-shaped value keeps mock-mode consumers
    // deterministic; real browser subscriptions always use the server key.
    return "B" + "A".repeat(86);
  },

  async savePushSubscription(_subscription: PushSubscriptionInput): Promise<void> {
    // Mock mode intentionally has no push gateway or durable browser targets.
  },

  async removePushSubscription(_endpoint: string): Promise<void> {
    // Idempotent, matching the production DELETE endpoint.
  },

  async checkRelease(): Promise<ReleaseCheckView> {
    // Server parity: the mock world has no GitHub to ask, so the honest fresh
    // verdict is "up to date at the running version" (never a phantom newer
    // release, never a fabricated failure).
    return toReleaseCheck({
      status: "up_to_date",
      current_version: MOCK_WIRE_VERSION.version,
      latest_tag: null,
      release_url: null,
    });
  },

  async triggerUpgrade(): Promise<void> {
    // Server parity: no newer GitHub release is ever known in mock mode → the
    // honest 409 precondition answer.
    throw mockApiError(
      "http 409 for POST /api/update/upgrade",
      409,
      "no newer release is known — the running build is the latest published on GitHub"
    );
  },

  async getGlobalContext(): Promise<GlobalContextView> {
    return toGlobalContext(foldGlobalContext());
  },

  async saveGlobalContext(text: string): Promise<void> {
    recordDocumentHistory("global_context", "global");
    // Whole-BLOCK replace of the user-custom additive block → store the overlay;
    // the folded read is now owner-edited (is_default=false).
    globalContextOverlay = {
      text,
      owner_id: MOCK_OWNER_ID,
      schema_version: 3,
      is_default: false,
    };
    emitTopic("global_context");
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
  },

  async resetGlobalContext(): Promise<void> {
    recordDocumentHistory("global_context", "global");
    // Idempotent tombstone: drop the overlay → the folded read is EMPTY again
    // (text=""/is_default=true; the assembled boot context skips the block).
    globalContextOverlay = null;
    emitTopic("global_context");
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
  },

  async getBootDoc(kind: BootDocKind, key: string): Promise<BootDocView> {
    return toBootDoc(foldBootDoc(kind, key));
  },

  async saveBootDoc(
    kind: BootDocKind,
    key: string,
    body: string
  ): Promise<void> {
    // 404 BEFORE anything is written: foldBootDoc is the one place that knows
    // whether (kind, key) names a document, and a save that created a fourth
    // stream out of a typo'd runtime key would be the mock inventing a
    // document the server has no route for.
    const before = foldBootDoc(kind, key);
    // 405, not 403: no principal may edit a read-only document, so pointing at
    // authz would send an owner looking for a role to grant. The message is the
    // server's own bootDocReadOnlyRefusal, shortened to the same claim.
    refuseReadOnlyBootDoc(kind, key, "");
    refuseLockedBootDoc(kind, key, `POST /api/boot-docs/${kind}/${key}`);
    // 🔴 THE HEAD IS PUT BACK HERE, exactly as replaceBootDoc does it. The mock
    // takes a BODY because the wire does; storing the body alone would make the
    // demo mode the one place a headless document can still be created — the
    // hazard the body-only wire exists to remove.
    const text = before.read_only_head
      ? docJoinHeadBody(before.read_only_head, body)
      : body;
    // The wipe guard the server has carried since T-2d99, on the unit the
    // server judges it on: the BODY. The head survives every write, so a guard
    // measured on the stored document would never see an emptying again.
    if (wholeDocWipeBlocked(before.body, body)) {
      throw mockApiError(
        `http 400 for POST /api/boot-docs/${kind}/${key}`,
        400,
        "this would replace the existing document with an empty one"
      );
    }
    // The server's floor, mirrored — and on the STORED document, which is what
    // size_chars/cap_chars describe. The cockpit blocks first (it has the
    // numbers on screen), so reaching this is a stale page or a non-cockpit
    // caller.
    if (docCapBlocked(before.cap_chars, before.text, text)) {
      throw mockApiError(
        `http 400 for POST /api/boot-docs/${kind}/${key}`,
        400,
        `document is ${[...text].length} characters, over the ${before.cap_chars} character limit`
      );
    }
    // 🔴 Identical content retains NO version (owner ruling). Ten slots sound
    // generous until the surface is used the way it is meant to be — paste,
    // look, paste again — and a save that changed nothing spending one of them
    // is how the version worth going back to disappears. Nothing is written at
    // all in that case, so `is_default` is not flipped either: re-saving a
    // document that is still the factory text must not make it stop saying so.
    if (isUserLanguageDefaultText(kind, key, text)) {
      if (before.is_default) return;
      recordDocumentHistory(kind, key);
      bootDocOverlays.delete(`${kind}/${key}`);
      emitTopic(BOOT_DOC_TOPIC);
      return;
    }
    if (before.text === text) return;
    recordDocumentHistory(kind, key);
    bootDocOverlays.set(`${kind}/${key}`, text);
    emitTopic(BOOT_DOC_TOPIC);
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
  },

  async resetBootDoc(kind: BootDocKind, key: string): Promise<void> {
    // Existence check first, same as the save — and NO cap check: going back to
    // the factory version can only ever be the shipped size, and refusing it on
    // length would take away the recovery path exactly when the document is at
    // its worst.
    foldBootDoc(kind, key);
    refuseReadOnlyBootDoc(kind, key, "/reset");
    refuseLockedBootDoc(kind, key, `POST /api/boot-docs/${kind}/${key}/reset`);
    recordDocumentHistory(kind, key);
    bootDocOverlays.delete(`${kind}/${key}`);
    emitTopic(BOOT_DOC_TOPIC);
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
  },

  async listRoles(): Promise<RoleSummaryView[]> {
    // Seeds first (stable), then the owner-created custom roles — mirrors
    // handle_list_roles. T-1170: the DIRECTORY — `toRoleSummary` is what makes
    // the mock stop handing out `definition_md` on this route, which is the
    // half that keeps the tests honest about the new server.
    return [
      ...MOCK_WIRE_ROLES_SEED.map((seed) => toRoleSummary(foldRole(seed.key))),
      ...[...customRoles.keys()].map((key) => toRoleSummary(foldRole(key))),
    ];
  },

  async getRole(key: string): Promise<RoleDefView> {
    return toRoleDef(foldRole(key));
  },

  async saveRole(key: string, patch: RolePatch): Promise<void> {
    // Self-contained overlay (§6.1): merge the patch onto the current folded doc
    // so the stored overlay carries the FULL effective name + definition_md.
    // Name-lock parity with handle_update_role (owner M2 定案): ONLY a CUSTOM
    // role's name applies — a seed role IGNORES a supplied name (ignore, not
    // reject). A custom rename also updates its members' resolved role_name
    // (the server re-folds it per list; the mock stores it on the wire row).
    recordDocumentHistory("role_definition", key);
    const current = foldRole(key);
    const nameEditable = customRoles.has(key);
    const nextName =
      nameEditable && patch.name !== undefined ? patch.name : current.name;
    roleOverlays.set(key, {
      ...current,
      name: nextName,
      definition_md:
        patch.definitionMd !== undefined
          ? patch.definitionMd
          : current.definition_md,
      is_default: false,
    });
    if (nameEditable && patch.name !== undefined) {
      for (const m of wireMembers) {
        if (m.role_key === key) m.role_name = nextName;
      }
    }
    emitTopic("role_def");
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
  },

  async resetRole(key: string): Promise<void> {
    // Reset restores the FILE SEED — only a seed role has one. A custom role
    // is refused as not applicable (409) and an unknown key 404s, matching
    // HandleResetRoleApiRolesRoleResetPost.
    if (!MOCK_WIRE_ROLES_SEED.some((r) => r.key === key)) {
      if (customRoles.has(key)) {
        throw mockApiError(
          `http 409 for POST /api/roles/${key}/reset`,
          409,
          `reset is not applicable to role '${key}': it was created on this station and has no shipped version — only shipped roles can be reset`
        );
      }
      throw mockApiError(
        `http 404 for POST /api/roles/${key}/reset`,
        404,
        `role '${key}' not found`
      );
    }
    // Idempotent tombstone: drop the overlay → the folded read is the seed again.
    recordDocumentHistory("role_definition", key);
    roleOverlays.delete(key);
    emitTopic("role_def");
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
  },

  async createRole(input: RoleCreateInput): Promise<RoleCreateResult> {
    // Mirrors handle_create_role: mint both ids, template doc, member OFFLINE.
    // memberName omitted/blank ⇒ pick a fresh pool name (server 隨機成員名 parity):
    // the pool mirrors the server name pool (domain.go); existing roster names are
    // excluded case-insensitively.
    const name = input.name.trim();
    if (!name) {
      throw mockApiError(
        "http 422 for POST /api/roles",
        422,
        "role requires a name"
      );
    }
    const memberName =
      (input.memberName ?? "").trim() || pickMockMemberName();
    const effort = input.effort ?? "medium";
    if (!["low", "medium", "high", "xhigh", "max"].includes(effort)) {
      // Byte-for-byte the server's message (ocserverd/api_roles.go:128-129):
      // the offending value rides along in `; got '<value>'`.
      throw mockApiError(
        "http 422 for POST /api/roles",
        422,
        `effort must be one of [high low max medium xhigh]; got '${effort}'`
      );
    }
    const hex = () =>
      Math.random().toString(16).slice(2, 8) +
      Math.random().toString(16).slice(2, 8);
    const roleKey = `r-${hex()}`;
    // A custom role IS its own document row from the moment it is created, so
    // its first EDIT already has a previous version to retain (server parity:
    // handle_create_role writes the role_def row).
    markDocumentRow("role_definition", roleKey);
    customRoles.set(roleKey, {
      key: roleKey,
      name,
      definition_md: CUSTOM_ROLE_TEMPLATE_MD,
      ...docSizeFields(CUSTOM_ROLE_TEMPLATE_MD, "duty"),
      owner_id: MOCK_OWNER_ID,
      schema_version: 3,
      is_default: false,
      is_seed: false,
    });
    const memberId = `m-${hex()}`;
    const wireMember: WireMember = {
      id: memberId,
      terminal_attach_command: mockTerminalAttachCommand(memberId),
      name: memberName,
      kind: "",
      role_key: roleKey,
      role_name: name,
      runtime: input.runtime ?? "claude",
      model: (input.model ?? "").trim(),
      actual_model: "",
      actual_runtime: "",
      actual_effort: "",
      activity: null,
      actual_machine: "",
      runtime_login_warnings: [],
      model_call_warnings: [],
      model_call_last_success_ts: 0,
      refocus_op: "",
      refocus_deadline: 0,
      effort,
      desired_state: "offline",
      desired_machine_id: MOCK_SERVER_SELF_ID,
      machine: "",
      presence: "offline",
      refocus_since: 0,
      last_op: "",
      last_op_ok: null,
      last_op_log: "",
      last_op_reason: "",
      last_op_at: 0,
      forced_stop_at: 0,
      forced_stop_live: false,
      roster_status: "active",
      owner_id: MOCK_OWNER_ID,
      unread_count: 0,
      schema_version: 3,
    };
    wireMembers.push(wireMember);
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
    return {
      roleKey,
      memberId: wireMember.id,
      memberName: wireMember.name,
    };
  },

  async deleteRole(key: string): Promise<void> {
    // Mirrors handle_delete_role's 防線 — thrown as the SAME
    // ApiError the http client throws (status/code off the unified error
    // envelope, docs/design/api-error-envelope.md), so a caller branching on
    // e.status (SettingsPage's isHttpStatus) behaves identically on mock.
    // Seed role → 403.
    if (MOCK_WIRE_ROLES_SEED.some((r) => r.key === key)) {
      throw mockApiError(
        `http 403 for DELETE /api/roles/${key}`,
        403,
        `role '${key}' is a built-in seed role and cannot be deleted`
      );
    }
    if (!customRoles.has(key)) {
      throw mockApiError(
        `http 404 for DELETE /api/roles/${key}`,
        404,
        `role '${key}' not found`
      );
    }
    const members = wireMembers.filter((m) => m.role_key === key);
    const live = members
      .filter((m) => m.roster_status === "active" && m.presence !== "offline")
      .map((m) => m.id)
      .sort();
    if (live.length > 0) {
      throw mockApiError(
        `http 409 for DELETE /api/roles/${key}`,
        409,
        `role '${key}' has online member(s): ${live.join(", ")} — stop them before deleting`
      );
    }
    for (const m of members) await mockApiImpl.dismissMember(m.id);
    // The role's documents go with it, retained revisions included.
    dropRoleInsightHistory(key);
    dropDocumentHistory("role_definition", key);
    roleOverlays.delete(key);
    customRoles.delete(key);
  },

  async getMemberBootContext(memberId: string): Promise<string> {
    // Mirrors the server's buildBootContext slot order (spec/lifecycle.md
    // §2.2): 系統互動 (FOLDED) → `# User Language` (display_language) →
    // 使用者自訂 (skipped when blank) → `# Role:` →
    // `# Insight (role)` (skipped when the folded TEXT is blank — never gate on
    // is_default/has_seed, which would emit an orphan header) → that member's
    // 傳承 → 啟動步驟 for its OWN runtime (FOLDED, recency-authoritative tail).
    // The server's worker boot context is this list minus the persona slot.
    // No token.
    const path = `/api/members/${memberId}/boot-context`;
    const member = wireMembers.find((m) => m.id === memberId);
    if (!member || member.kind !== "staff" || member.roster_status === "removed") {
      throw mockApiError(
        `http 404 for GET ${path}`,
        404,
        `member '${memberId}' not found`,
      );
    }
    const role = member.role_key || "assistant";
    let roleDef: WireRoleDef;
    try {
      roleDef = foldRole(role);
    } catch {
      throw mockApiError(`http 404 for GET ${path}`, 404, `role '${role}' not found`);
    }
    const userText = foldGlobalContext().text;
    const parts = [foldBootDoc("system_interaction", "global").text.trim()];
    const userLanguage = mockUserLanguageBlock();
    if (userLanguage) parts.push(userLanguage);
    if (userText.trim()) {
      parts.push(`# User additions\n\n${userText.trim()}`);
    }
    parts.push(
      `# Role: ${roleDef.name || roleDef.key}\n\n${roleDef.definition_md.trim()}`,
    );
    const insightText =
      insightOverlays.get(role)?.text ?? INSIGHT_SEEDS[role] ?? "";
    if (insightText.trim()) {
      parts.push(`# Insight (${role})\n\n${insightText.trim()}`);
    }
    const selected = mockLoreWalk("agent", member.id).fitted;
    if (selected.length > 0) {
      const lines = selected.map((entry) => {
        const pinned = entry.state === "pinned" ? " (pinned)" : "";
        const body = entry.body.trim();
        return `## ${entry.id} ${entry.title.trim()}${pinned}${body ? `\n\n${body}` : ""}`;
      });
      parts.push(`# Lore\n\n${lines.join("\n\n")}`);
    }
    parts.push(
      foldBootDoc(
        "boot_sequence",
        member.runtime === "codex" ? "codex" : "claude",
      ).text.trim(),
    );
    return parts.join("\n\n") + "\n";
  },

  async getInsight(roleKey: string): Promise<InsightView> {
    // The folded PER-ROLE insight doc: overlay ⊕ this role's OWN file seed
    // (T-e1e3). 🔴 PER-ROLE, mirroring seedInsightMD on the server — `assistant`
    // folds against seeds/insight_assistant.md, EVERY OTHER ROLE STILL READS "".
    // One shared seed for all roles here would hide the exact defect the server
    // test is guarding against, because the cockpit would then look correct
    // against a mock that is wrong in the same way.
    //
    // is_default stays "this role has never written" in both branches; it is no
    // longer the same statement as text === "".
    const seed = INSIGHT_SEEDS[roleKey];
    const wire: WireInsight = insightOverlays.get(roleKey) ?? {
      ...docSizeFields(seed ?? "", "insight"),
      role_key: roleKey,
      text: seed ?? "",
      has_seed: roleKey in INSIGHT_SEEDS,
      owner_id: MOCK_OWNER_ID,
      schema_version: 3,
      is_default: true,
    };
    // 🔴 has_seed is a fact about the SEED ROSTER, not about the stored
    // overlay, so BOTH branches above carry it — a written overlay must still
    // report true (T-6501). Baking it into only the default branch would make
    // the cockpit hide the reset row the moment a role saved an edit.
    return toInsight(wire);
  },

  async saveInsight(roleKey: string, text: string): Promise<void> {
    // Whole-doc replace → store the per-role overlay. Keyed on the bare
    // role_key; a sibling role's insight is untouched.
    recordDocumentHistory("insight", roleKey);
    const wire: WireInsight = {
      ...docSizeFields(text, "insight"),
      role_key: roleKey,
      text,
      has_seed: roleKey in INSIGHT_SEEDS,
      owner_id: MOCK_OWNER_ID,
      schema_version: 3,
      is_default: false,
    };
    insightOverlays.set(roleKey, wire);
    emitTopic("insight");
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
  },

  async resetInsight(roleKey: string): Promise<void> {
    // Reset restores the PER-ROLE FILE SEED — only a role that ships one has
    // anything to reset TO, mirroring
    // HandleResetInsightApiInsightRoleKeyResetPost. 🔴 The membership test is
    // INSIGHT_SEEDS, not the seed-role roster: on the server the presence of
    // `seeds/insight_<role_key>.md` IS the roster, and a role can have a Duty
    // seed without an Insight one. A role that exists but ships no insight is
    // refused as not applicable (409); a role that does not exist 404s.
    if (!(roleKey in INSIGHT_SEEDS)) {
      if (
        customRoles.has(roleKey) ||
        MOCK_WIRE_ROLES_SEED.some((r) => r.key === roleKey)
      ) {
        throw mockApiError(
          `http 409 for POST /api/insight/${roleKey}/reset`,
          409,
          `reset is not applicable to the insight of role '${roleKey}': it has no shipped version — only roles that ship an insight can be reset`
        );
      }
      throw mockApiError(
        `http 404 for POST /api/insight/${roleKey}/reset`,
        404,
        `role '${roleKey}' not found`
      );
    }
    // The discarded overlay is retained as a revision BEFORE it is dropped —
    // the server does the same inside the write transaction, and a reset that
    // kept no history would be the one destructive write with no way back.
    recordDocumentHistory("insight", roleKey);
    insightOverlays.delete(roleKey);
    emitTopic("insight");
    // T-91: the write answers a RECEIPT, not the object. The mock's own store
    // is still the one that changed above, so a read-back sees the write; the
    // response just stops carrying what nobody may render from it.
  },

  async listDocumentHistory(
    kind: DocumentKind,
    key: string
  ): Promise<DocumentHistoryEntryView[]> {
    refuseRetiredDocumentKind(kind, `GET /api/document-history/${kind}/${key}`);
    // Newest first, at most DOCUMENT_HISTORY_CAP — the retention the server
    // applies, so an offline cockpit sees the same bounded list.
    //
    // 🔴 T-1170: the DIRECTORY, and the mock serves it as the new server does
    // — `sizes` + `tombstoned`, and the text NOT on the answer. That is the
    // point of changing the mock at all: a mock that kept handing the text back
    // would let every test in this repo pass against a fake server the real one
    // no longer resembles, and the surfaces that read a revision off the list
    // would stay green while being broken.
    const kept = documentHistories.get(historySlot(kind, key)) ?? [];
    return kept.map((h) => toDocumentHistoryEntry(directoryRow(h)));
  },

  async getDocumentRevision(
    kind: DocumentKind,
    key: string,
    id: number
  ): Promise<DocumentRevisionView> {
    const route = `GET /api/document-history/${kind}/${key}/${id}`;
    refuseRetiredDocumentKind(kind, route);
    // Named revision → its content, the only read that carries text (T-1170).
    // A pruned or unknown id 404s exactly where the restore of that id would:
    // the reader must be able to say "this version could not be read" instead
    // of drawing an empty document next to a destructive button.
    const kept = documentHistories.get(historySlot(kind, key)) ?? [];
    const found = kept.find((h) => h.id === id);
    if (!found) {
      throw mockApiError(
        `http 404 for ${route}`,
        404,
        `document revision ${id} is no longer retained`
      );
    }
    return { id: found.id, content: structuredClone(found.content) };
  },

  async getDiff(params: DiffParams): Promise<DiffPairView> {
    // A FIXTURE, and it says so: the mock cockpit has no blob store to read a
    // side out of and no signature to check, so it answers a small, obviously
    // synthetic pair rather than pretending to resolve an address. What it DOES
    // reproduce faithfully is the shape the screen branches on — a heading per
    // side, and the `missing` marker, which is the one state a fixture that
    // always succeeds would leave permanently unreachable offline.
    //
    // The reserved address `att-000000000000` is how the offline cockpit
    // reaches that state; every other address resolves.
    //
    // The labels are ECHOED, never invented: a side the url gave no heading
    // comes back with none, exactly as the server answers it, so the reader's
    // own 「目前存檔內容」/「預設內容」/「版本 #12」 path is reachable offline too.
    const side = (address: string, label: string | undefined, text: string) =>
      address === "att-000000000000"
        ? { address, text: "", label, gone: true, goneReason: "mock: reserved gone address" }
        : { address, text, label, gone: false };
    return {
      before: side(params.before, params.labelBefore, MOCK_DIFF_BEFORE),
      after: side(params.after, params.labelAfter, MOCK_DIFF_AFTER),
    };
  },

  async getDiffShareLink(params: DiffParams): Promise<string> {
    // Mock face: the same URL SHAPE as the BE (the /diff page path + ?sig=)
    // with a deterministic fake sig — never a verifiable credential (no secret
    // in mock mode; the copy-link UI just needs a resolvable string). Any sig
    // the caller happened to be holding is dropped, exactly as the real route
    // drops it: the signature is what this call MINTS.
    return formatDiffUrl({
      before: params.before,
      after: params.after,
      labelBefore: params.labelBefore,
      labelAfter: params.labelAfter,
      sig: "mock-diff-share-sig",
    });
  },

  async getDocumentSeed(
    kind: DocumentKind,
    key: string
  ): Promise<DocumentSeedView> {
    const route = `GET /api/document-history/${kind}/${key}/seed`;
    refuseRetiredDocumentKind(kind, route);
    // Mirrors api_document_history.go's documentSeedContent, INCLUDING which
    // documents have no default at all: the global block's default is the empty
    // document, a seed role's is its file seed, a role with an INSIGHT seed
    // file gets that, a built-in manual's SOP gets its shipped SOP, and
    // everything else 404s — exactly where resetGlobalContext / resetRole /
    // resetInsight / resetTaskManual would also refuse. Reading
    // writes nothing here either: no recordDocumentHistory, no overlay touched.
    //
    // 🔴 THE `insight` BRANCH WAS MISSING and it mattered (T-40f0 node 11). The
    // server has had `case "insight"` since T-6501 and `POST
    // /api/insight/{role_key}/reset` sits right there in the route table, so
    // 404ing here was the mock being STINGIER than the server — the direction
    // frontend/AGENTS.md warns about, just less famous than the generous one.
    // Its cost was concrete: the InsightCard's 預設內容 row could not be read
    // offline, and a tombstoned insight revision could only ever swap one wrong
    // screen for a differently wrong one. 🔴 The roster is INSIGHT_SEEDS (the
    // set of seeds/insight_<role_key>.md files), never the seed-ROLE roster —
    // a role can carry a Duty seed and no Insight one, which is the same
    // distinction resetInsight above is careful about.
    const content: Record<string, string> | null =
      kind === "global_context"
        ? { text: "", tombstoned: "true" }
        : kind === "role_definition" &&
            MOCK_WIRE_ROLES_SEED.some((r) => r.key === key)
          ? { definition_md: roleSeed(key).definition_md, tombstoned: "true" }
          : kind === "insight" && key in INSIGHT_SEEDS
            ? { text: INSIGHT_SEEDS[key], tombstoned: "true" }
            : kind === "task_manual_sop" && taskManualSeed(key)
            ? { sop_md: taskManualSeed(key)!.sopMd, tombstoned: "true" }
            : // T-791e: all three boot-context blocks ship a factory version,
              // and it is the SEED TEXT (unlike global_context, whose default
              // is the empty document) — so 預設內容 can be read and diffed
              // before anyone decides to go back to it. `tombstoned` marks it
              // as "follow the seed", which is what restoring it must do.
              (kind === "system_interaction" || kind === "boot_sequence") &&
                bootDocSeed(kind, key) !== null
              ? { text: bootDocSeed(kind, key)!, tombstoned: "true" }
              : null;
    if (content === null) {
      throw mockApiError(`http 404 for ${route}`, 404, `document '${kind}/${key}' has no shipped default to compare against`);
    }
    const wire: WireDocumentSeed = { kind, key, content };
    return toDocumentSeed(structuredClone(wire));
  },

  async restoreDocumentHistory(
    kind: DocumentKind,
    key: string,
    id: number
  ): Promise<DocumentHistoryView> {
    refuseRetiredDocumentKind(
      kind,
      `POST /api/document-history/${kind}/${key}/${id}/restore`
    );
    refuseLockedBootDoc(
      kind,
      key,
      `POST /api/document-history/${kind}/${key}/${id}/restore`
    );
    const slot = historySlot(kind, key);
    const found = (documentHistories.get(slot) ?? []).find((h) => h.id === id);
    if (!found) {
      throw mockApiError(
        `http 404 for POST /api/document-history/${kind}/${key}/${id}/restore`,
        404,
        "document history version not found"
      );
    }
    // The restore is itself a write: the state it overwrites becomes the
    // newest retained revision (server parity — SaveWithDocumentHistory).
    recordDocumentHistory(kind, key);
    applyDocumentHistory(kind, key, found.content);
    return toDocumentHistory(structuredClone(found));
  },

  subscribeEvents(onTopic: (topic: string) => void): () => void {
    // No live stream in the mock — emitTopic provides the matching local
    // reconciliation signal for the mutation faces that use SSE in production.
    topicSubscribers.add(onTopic);
    return () => {
      topicSubscribers.delete(onTopic);
    };
  },

  subscribeConnection(
    onState: (state: SseConnectionState) => void
  ): () => void {
    // The mock has no transport, so it has no transport to lose: report "live"
    // once and never call back. This is the honest answer, not a stub — there
    // is nothing here that can go stale behind the owner's back, so the
    // connection banner must stay off in mock mode. Anything else (starting at
    // "connecting", say) would put a permanent "reconnecting" bar on a demo
    // that is not reconnecting to anything.
    onState("live");
    return () => {};
  },
};

// The server publishes `member` for every roster write; the pages keep one copy of
// the roster and re-read it only when told.
for (const write of [
  "activateMember",
  "relocateMember",
  "deactivateMember",
  "forceStopMember",
  "acceleratedStopMember",
  "dismissMember",
  "patchMember",
  "refocusMember",
  "markTaskDone",
  "forceTaskDone",
  "onboardMachine",
  "deleteMachine",
  "uninstallMachine",
  "teardownOnServer",
  "saveRole",
  "createRole",
] as const) {
  const run = mockApiImpl[write] as (...args: unknown[]) => Promise<unknown>;
  (mockApiImpl as Record<string, unknown>)[write] = async (...args: unknown[]) => {
    const receipt = await run(...args);
    emitTopic("member");
    return receipt;
  };
}

const mockMcpMembers = () => wireMembers.filter((m) => m.kind === "staff").map(({ id, name }) => ({ id, name }));

const mockMcpAccess: Pick<McpConnection, "readable" | "writable"> = {
  readable: ["chat", "reply_cards", "files", "tasks"],
  writable: ["chat", "reply_cards"],
};

let mockMcpConnections: McpConnection[] = [
  {
    id: "mc-000000000001",
    clientName: "Claude",
    canRead: true,
    canWrite: true,
    allMembers: true,
    allOutsource: false,
    members: [{ id: "mira", name: "Mira" }],
    createdTs: Date.now() / 1000 - 7000,
    lastUsedTs: Date.now() / 1000 - 120,
    ...mockMcpAccess,
  },
];

export const mockApi: Api = mockApiImpl;

// Reset hook for tests / hot-reload determinism (not used by the UI).
/** How long a force-stopped session in the mock stays connected before it drops.
 * The real server publishes the force-stop BEFORE the session is gone; a mock
 * that skipped straight to stopped would hide the window the stop ladder must
 * survive. */
export const MOCK_FORCED_STOP_DISCONNECT_MS = 3000;

/** `stillDown` guards a wake pressed inside the window: the timer must not
 * overwrite the new waking session with the old one's disconnect. */
function afterMockForcedDisconnect(stillDown: () => boolean, land: () => void): void {
  setTimeout(() => {
    if (!stillDown()) return;
    land();
    emitTopic("member");
  }, MOCK_FORCED_STOP_DISCONNECT_MS);
}

/** Verbatim the server's acceleratedStopAlreadyForcedMsg (member_stop.go). */
const MOCK_ACCELERATED_STOP_ALREADY_FORCED =
  "Accelerated stop has nothing to escalate — this member was already force-stopped (Force stop): its session was cut off and no wind-down is open";
/** Verbatim the server's acceleratedStopNeedsAnOpenWindDownMsg (member_stop.go). */
const MOCK_ACCELERATED_STOP_NEEDS_OPEN_WIND_DOWN =
  "Accelerated stop escalates a wind-down that is already open — this member has not been asked to stop. Press Stop (deactivate) or Refocus first";
/** Verbatim the server's acceleratedStopNeedsALiveSessionMsg (member_stop.go). */
const MOCK_ACCELERATED_STOP_NEEDS_LIVE_SESSION =
  "Accelerated stop requires a live session — there is nothing to accelerate on a member that is not connected";

/** Test seam: a server whose owner never chose a theme and has no schedule —
 * what a station looked like before the desk default. */
export function __setMockNoAppearance(): void {
  mockServerSettings.display_theme = "";
  mockServerSettings.display_theme_schedule = [];
  mockServerSettings.display_theme_set = "";
}

function mockThemeExists(id: string): boolean {
  return isBuiltinTheme(id) || isBundledBuiltinTheme(id) || mockThemes.has(id);
}

function mockListedThemeSets(): ThemeSetItem[] {
  return [
    ...availableThemeSets(BUILTIN_THEME_SETS, mockThemeExists).map((s) => ({ ...s, builtin: true })),
    ...mockCustomThemeSets.map((s) => ({ ...s, builtin: false })),
  ];
}

export function __resetMock(): void {
  // The ring is MUTATED by rotate/remove, so it belongs here: without this a
  // test that rotates leaves a two-key ring for whatever runs next, and the
  // failure lands on the innocent test.
  mockSigningKeys = structuredClone(MOCK_WIRE_SIGNING_KEYS);
  mockChannelStatus = structuredClone(MOCK_WIRE_CHANNEL_STATUS);
  mockChannelAskSent = false;
  mockDiskCleanupAsked = new Map();
  mockLoreCleanupAsked = "";
  mockSecrets = structuredClone(MOCK_WIRE_SECRETS);
  mockSharedDocs = structuredClone(MOCK_WIRE_SHARED_DOCS);
  mockSharedDocVersions = structuredClone(MOCK_WIRE_SHARED_DOC_VERSIONS);
  mockBlobs = structuredClone(MOCK_SHARED_DOC_BLOBS);
  mockSharedDocVersionSeq = 100;
  mockSharedDocContentStamps = {};
  wireMembers = structuredClone(MOCK_WIRE_MEMBERS);
  mockLoreEntries = structuredClone([...MOCK_LORE_SEEDS]);
  wireMonitoring = structuredClone(MOCK_WIRE_MONITORING);
  mockBinStatus.clear();
  mockBinStatus.set("warden-mbp5", "stale");
  globalContextOverlay = null;
  BOOT_DOC_READ_ONLY = SHIPPED_BOOT_DOC_READ_ONLY;
  bootDocOverlays.clear();
  roleOverlays.clear();
  customRoles.clear();
  insightOverlays.clear();
  documentHistories.clear();
  documentRows.clear();
  nextDocumentHistoryId = 1;
  chatLog = [];
  mockDeleteNoticeIds = new Set();
  chatReplyExcerpts = new Map();
  chatReads.clear();
  replyCards = [];
  mockExternalReads = new Map();
  mockRevokedLinks = new Set();
  mockExternalBaseUrl = MOCK_EXTERNAL_BASE_URL;
  tasks = [];
  artifactVersions = new Map();
  outsourceWorkers = [];
  chatGroups = [];
  chatGroupSeq = 0;
  chatSuggestedReplies = new Map();
  reminders = [];
  taskManualSuggestedReplies = new Map();
  taskManuals = structuredClone([...MOCK_TASK_MANUAL_SEEDS]);
  mockPasswordSet = true;
  mockPassword = "mock-password";
  mockMfaOffered = false;
  mockMfaActive = false;
  mockMfaPending = false;
  mockPasskeys = [];
  mockPasskeyCeremony = null;
  mockPasskeySeq = 0;
  mockServerSettings = { ...DEFAULT_MOCK_SETTINGS };
  // T-83ef: themes are their own store now, so resetting settings no longer
  // clears them — the reset hook has to name the store explicitly or a theme
  // saved in one test leaks into the next.
  mockThemes.clear();
  mockCustomThemeSets = [];
  activationPendingNext = false;
  relocationPendingNext = false;
  relocationDeferredNext = false;
}

// Test-only hook: land a passkey row as the server would hold it — including
// ones bound to another host or flagged as possibly cloned, which the mock's own
// registration path cannot produce.
export function __injectMockPasskey(row: WirePasskey): void {
  mockPasskeys.push(structuredClone(row));
}

// Test-only hook: put the mock into the FIRST-RUN shape (no password set), the
// way a fresh install boots — so tests can exercise the first-run setup page
// against the same adapter the UI uses. Returns the claim token the mock
// accepts.
export function __setMockFirstRun(): string {
  mockPasswordSet = false;
  mockPassword = "";
  return MOCK_CLAIM_TOKEN;
}

// Test-only hook: land an INBOUND message (e.g. member → owner) in the mock log,
// the way a real agent reply would arrive server-side. The mock UI itself never
// fabricates one (see the chatLog note) — this exists so tests can exercise the
// unread/read seam (unreadCountOf ↔ markChatRead) against real log entries.
export function __injectMockChat(msg: ChatMessage): void {
  chatLog.push(msg);
}

// Test-only hook: the delete notices the mock stored. No owner read lists them
// (they are hidden on every one), so this is how a test sees they were sent.
export function __mockDeleteNotices(): ChatMessage[] {
  return chatLog.filter((m) => !notDeleteNotice(m)).map(mockServedChatMessage);
}

// Test-only hook: land a reply card in the mock store, the way a live agent's
// create_reply_card would arrive server-side. The mock UI itself never
// fabricates an agent's ask (see the replyCards note) — this exists so tests
// can exercise the answer / re-answer / badge seam against real store entries.
// Test-only hook: the author retrieving a secret card's value, which in production
// happens through `ocagent secret`, a door the cockpit does not have.
export function __mockRetrieveSecretCard(id: string): void {
  const card = findReplyCard(id);
  if (!card.secret || card.secret.state !== "provided") return;
  const now = Date.now() / 1000;
  const retention =
    mockServerSettings.secret_card_retrieved_retention_secs ?? SECRET_CARD_RETRIEVED_RETENTION_SECS_DEFAULT;
  card.secret = {
    ...card.secret,
    state: "retrieved",
    retrievedTs: now,
    expiresTs: retention === 0 ? null : now + retention,
  };
  emitTopic("reply_card");
}

export function __injectMockReplyCard(card: ReplyCard): void {
  replyCards.push(card);
  emitTopic("reply_card");
}

// Test-only hook: land a task in the mock store, the way a live agent's MCP
// create_task would arrive server-side. The mock UI itself never fabricates a
// task (see the tasks note) — this exists so tests can exercise the tasks
// page's list / filter / terminate / priority / message seams.
export function __injectMockTask(task: TaskView | MockTaskRow): void {
  // A plain `TaskView` is accepted because most callers only care about the
  // list / filter / terminate seams and pass no artifacts at all. The cast is
  // the one place the two artifact shapes meet: a caller that DOES pass rows is
  // passing STORE rows (whole deliverables), which is what `listTaskArtifacts`
  // hands back — pass index-only rows here and that read answers index-only
  // rows, which is the honest consequence of what was put in.
  tasks.push(task as MockTaskRow);
  emitTopic("task");
}

// Test-only hooks: seed the owner's two 建議回覆 lists (T-122). Separate hooks
// for separate lists — a test that seeds one and asserts the OTHER box stays
// bare is exactly the assertion that pins them as independent. Passing an empty
// list restores the shipped state (no chips at all).
export function __setMockSuggestedRepliesReplyCard(
  replies: readonly string[],
): void {
  mockServerSettings = withSuggestedRepliesReplyCard(
    mockServerSettings,
    replies,
  );
}

export function __setMockSuggestedRepliesTaskMessage(
  replies: readonly string[],
): void {
  mockServerSettings = withSuggestedRepliesTaskMessage(
    mockServerSettings,
    replies,
  );
}

// Test-only hook: land the retained PREVIOUS versions of one pinned deliverable
// (T-60), newest first — what a sequence of `replace_task_artifact` calls would
// have left behind. There is no cockpit write that can produce them.
export function __injectMockArtifactVersions(
  artifactId: string,
  versions: TaskArtifactVersionView[],
): void {
  artifactVersions.set(artifactId, structuredClone(versions));
  emitTopic("task");
}

// Test-only hook: retain one revision of a document directly, the way a row
// written by an older server would sit in document_history. Answers its id.
export function __injectMockDocumentRevision(
  kind: DocumentKind,
  key: string,
  content: Record<string, string>,
): number {
  const slot = historySlot(kind, key);
  const id = nextDocumentHistoryId++;
  documentHistories.set(slot, [
    { id, content, created_ts: Date.now() / 1000, actor_id: MOCK_OWNER_ID },
    ...(documentHistories.get(slot) ?? []),
  ]);
  return id;
}

// Test-only hook: land one live telemetry session row, the way an agent's
// statusLine report would surface it under /api/monitoring. Members AND
// outsource workers (`ow-` id) ride the same array — this is what lets a test
// give a worker a REPORTED model/effort distinct from its configured one.
export function __injectMockMonitoringSession(s: WireMonSession): void {
  wireMonitoring.sessions = [
    ...wireMonitoring.sessions.filter((x) => x.id !== s.id),
    s,
  ];
  emitTopic("monitoring");
}

// Test-only hook: land a LIVE outsource worker (codename/model/effort bound to
// one task), the way the server's assignment would surface it.
export function __injectMockOutsourceWorker(w: OutsourceWorkerView): void {
  outsourceWorkers.push(w);
      emitTopic("member");
  // Server parity (joinChatGroupByTaskTypeOn): a new worker whose task type a
  // group's auto-join rule names joins the end of that group.
  const rule = chatGroups.find((g) => w.taskTypeKey && g.taskTypeKeys.includes(w.taskTypeKey));
  if (rule) {
    rule.memberIds.push(w.id);
    emitTopic("chat_group");
  }
}

// Test-only hook: inject a row as GET /api/members would return it.  Keeping
// this separate from __injectMockOutsourceWorker lets roster consumers test an
// outsource worker arriving through the newly-inclusive member-list contract.
export function __injectMockMember(
  over: Partial<WireMember> & Pick<WireMember, "id" | "kind">
): void {
  wireMembers.push({
    ...structuredClone(MOCK_WIRE_MEMBERS[1]),
    name: over.id,
    ...over,
  });
  emitTopic("member");
}

// Test-only hook: register a task type (任務手冊) so the type filter offers it.
// Grows a full (blank-bodied) manual in the store — the type filter reads the
// light narrowing, the manual editor the full shape, one source of truth.
export function __injectMockTaskType(t: TaskTypeView): void {
  taskManuals.push({
    typeKey: t.typeKey,
    displayName: t.displayName,
    purpose: t.purpose,
    fields: [],
    sopMd: "",
    assignee: null,
    updatedTs: Date.now() / 1000,
    isSeed: false,
    isDefault: false,
  });
  emitTopic("task_manual");
}

// Test-only hook: land a FULL manual (fields/SOP/assignee) so tests
// can exercise the 設定 › 任務手冊 editor against a populated store entry.
export function __injectMockTaskManual(
  m: Omit<StoredTaskManual, "isSeed" | "isDefault">
): void {
  taskManuals.push({ ...structuredClone(m), isSeed: false, isDefault: false });
  emitTopic("task_manual");
}

// Test-only hook: seed the ONE first-run onboarding report, the way the server's
// own kick / finish / recover would have left the row on disk. Mock mode ships
// with no report at all (see the `onboarding: null` note on
// DEFAULT_MOCK_SETTINGS) — this is the seeding caller that note is waiting for.
// Without it the only reachable `onboarding_dismissed` branch is "no report",
// so the half of the guard that REFUSES a stamp on a run still `running` — the
// half the server comment calls the whole point — has nothing standing on it.
// Cleared by __resetMock along with the rest of the settings blob.
export function __injectMockOnboardingReport(
  report: NonNullable<WireServerSettings["onboarding"]>
): void {
  mockServerSettings.onboarding = structuredClone(report);
}

// Test-only hook: flip a mock member's presence projection, the way the real
// hub's SSE connect/disconnect would. Exists so tests can exercise the M2-2
// delete-role 409 防線 (「有成員在線上，無法刪除」) — the mock UI itself never
// fabricates an online member.
export function __setMockMemberOnline(id: string, online: boolean): void {
  const w = wireMembers.find((m) => m.id === id);
  if (!w) throw new Error(`mock: no member ${id}`);
  w.presence = online ? "online" : "offline";
  emitTopic("member");
}

// Test-only hook: change a mock member the way a member SSE delta would, and
// tell subscribers (the sidebar's live presence, activity and unread).
export function __updateMockMember(id: string, patch: Partial<WireMember>): void {
  const w = wireMembers.find((m) => m.id === id);
  if (!w) throw new Error(`mock: no member ${id}`);
  Object.assign(w, patch);
  emitTopic("member");
}

// Test/dev-only hook (T-7fa1): stage the "nothing was dispatched" answer so the
// wake-failure UI is reachable without an actually-unreachable warden. Sticky
// until flipped back or __resetMock — the condition it models (a machine whose
// warden is not listening) is itself sticky.
export function __setMockActivationPending(pending: boolean): void {
  activationPendingNext = pending;
}

// The relocate twin of __setMockActivationPending (T-7fa1).
export function __setMockRelocationPending(pending: boolean): void {
  relocationPendingNext = pending;
}

// Stage the DEFERRED half: pending says "not landed", this says "on purpose".
export function __setMockRelocationDeferred(deferred: boolean): void {
  relocationDeferredNext = deferred;
}

// Dev-only browser seam (T-160e UI screenshots). The __inject* hooks above are
// module-scoped, so a Playwright session driving the RUNNING dev app can't seed
// a task the way vitest does. Under Vite dev ONLY (import.meta.env.DEV), mirror
// the task-seeding hooks onto window so an automated 390px screenshot run can
// stage the exact fixtures the owner reviewed (a 轉派中 card, the reassign
// dialog) against real store entries. Stripped from any production build — the
// guard is a compile-time constant, so the whole block dead-code-eliminates.
if (import.meta.env.DEV) {
  (window as unknown as { __mockSeed?: unknown }).__mockSeed = {
    injectTask: __injectMockTask,
    injectOutsourceWorker: __injectMockOutsourceWorker,
    injectChat: __injectMockChat,
    setMemberOnline: __setMockMemberOnline,
    setActivationPending: __setMockActivationPending,
    setRelocationPending: __setMockRelocationPending,
    setRelocationDeferred: __setMockRelocationDeferred,
    reset: __resetMock,
  };
}

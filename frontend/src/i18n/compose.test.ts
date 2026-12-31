// compose.test.ts — T-081b lane B guard: the parameterised messages now assemble
// themselves from OVERRIDABLE static fragments, and the words on screen must not
// have moved a single byte while doing it.
//
// EXPECTED is the exact rendering each message produced BEFORE the split, in
// both languages (lifted from the pre-change interpolation templates). It is the
// only thing standing between a fragment-and-join refactor and a silent copy
// change, so it is written out verbatim rather than derived.

import { describe, it, expect } from "vitest";
import { zh, type Dict } from "./locales/zh";
import { en } from "./locales/en";
import { makeMessages, effortText } from "./compose";
import { applyWording } from "./wording";
import { MESSAGE_KEYS } from "./messageKeys.generated";
import type { ActivityWait, Effort, MemberActivity } from "../types";
import type { DueRemaining } from "../lib/dueDate";

type Lang = "zh" | "en";
const DICTS: Record<Lang, Dict> = { zh, en };

/** The FULL sets, spelled out rather than abbreviated: "every day" on this wire
 * IS the list of every day, and the summary's whole job is to say so in one
 * phrase instead of 31 numbers. */
const ALL_MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);
const ALL_DAYS = Array.from({ length: 31 }, (_, i) => i + 1);
const ALL_HOURS = Array.from({ length: 24 }, (_, i) => i);
const ALL_MINUTES = Array.from({ length: 60 }, (_, i) => i);
/** What the minute group's 全選 now hands over: the twelve cells it offers. */
const EVERY_FIVE = Array.from({ length: 12 }, (_, i) => i * 5);

/** Local-time epoch seconds (month 1-based), so the pins hold in any timezone. */
const at = (y: number, mo: number, d: number, h: number, mi: number): number =>
  new Date(y, mo - 1, d, h, mi, 0, 0).getTime() / 1000;
/** The reader's clock for the reset-time rows: 2026-10-04 10:00. */
const NOW = at(2026, 10, 4, 10, 0);

/** The reader's clock for the activity rows. */
const T = 1_800_000_000;
const act = (over: Partial<MemberActivity>): MemberActivity => ({
  state: "busy",
  busySince: null,
  subagents: [],
  waits: [],
  ...over,
});
const sub = (name: string, description: string, startedTs: number) => ({
  id: `${name}-${startedTs}`,
  parentId: null,
  name,
  description,
  startedTs,
});
const SUBS_4 = [sub("a", "", T), sub("b", "", T), sub("c", "", T), sub("d", "", T)];
const WAIT_BG = { kind: "shell" as const, description: "npm test", nextTs: null, recurring: false };
const WAIT_MON = { kind: "monitor" as const, description: "watch the deploy log", nextTs: null, recurring: false };
const WAIT_CRON = { kind: "schedule" as const, description: "每小時看 CI", nextTs: null, recurring: false };
const NEXT = at(2026, 10, 4, 12, 15);
const cron = (nextTs: number | null, recurring: boolean) => ({ ...WAIT_CRON, nextTs, recurring });
const waitOf = (kind: string) => ({ kind, description: "", nextTs: null, recurring: false });

type Arg =
  | string
  | boolean
  | number
  | string[]
  | number[]
  | null
  | MemberActivity
  | ActivityWait
  | DueRemaining
  | { id: string; reason: string }[]
  | { a: string; b: string; at: string; messageDeleted: boolean }
  | { taskId: string; title: string; version: "current" | "earlier" };
/** [language, message, arguments, the text that must appear on screen]. */
const EXPECTED: [Lang, string, Arg[], string | string[]][] = [
    ["zh", "memberActivitySummary", [act({ busySince: T - 180 })], "主代理工作中"],
    ["en", "memberActivitySummary", [act({ busySince: T - 180 })], "Main agent working"],
    ["zh", "memberActivitySummary", [act({ busySince: T - 180, subagents: SUBS_4, waits: [WAIT_BG, WAIT_CRON] })], "主代理工作中，另有 4 個子代理工作中，正在等 2 個背景檢查或排程"],
    ["en", "memberActivitySummary", [act({ busySince: T - 180, subagents: SUBS_4, waits: [WAIT_BG, WAIT_CRON] })], "Main agent working, plus 4 sub-agents working, waiting on 2 background checks or schedules"],
    ["zh", "memberActivityDialogTitle", ["Mira"], "Mira · 運行狀況"],
    ["en", "memberActivityDialogTitle", ["Mira"], "Mira · Runtime"],
    ["zh", "shareTitle", ["報告.md"], "分享「報告.md」"],
    ["en", "shareTitle", ["report.md"], 'Share "report.md"'],
    ["zh", "memberActivityOpenLabel", ["busy"], "工作中，查看運行狀況"],
    ["en", "memberActivityOpenLabel", ["waiting"], "Waiting, see runtime details"],
    ["zh", "memberActivitySummary", [act({ busySince: T - 180, subagents: SUBS_4.slice(0, 1) })], "主代理工作中，另有 1 個子代理工作中"],
    ["en", "memberActivitySummary", [act({ busySince: T - 180, subagents: SUBS_4.slice(0, 1) })], "Main agent working, plus 1 sub-agent working"],
    ["zh", "memberActivitySummary", [act({ busySince: T - 180, waits: [WAIT_BG] })], "主代理工作中，正在等 1 個背景檢查或排程"],
    ["en", "memberActivitySummary", [act({ busySince: T - 180, waits: [WAIT_BG] })], "Main agent working, waiting on 1 background check or schedule"],
    ["zh", "memberActivitySummary", [act({ subagents: SUBS_4.slice(0, 2) })], "2 個子代理工作中"],
    ["zh", "memberActivitySummary", [act({ busySince: T - 180, subagents: [SUBS_4[0], { ...SUBS_4[1], state: "standing_by" }] })], "主代理工作中，另有 1 個子代理工作中"],
    ["en", "memberActivitySummary", [act({ subagents: [{ ...SUBS_4[0], state: "standing_by" }], waits: [WAIT_BG] })], "Waiting on 1 background check or schedule"],
    ["zh", "memberActivitySummary", [act({ state: "idle", subagents: [{ ...SUBS_4[0], state: "standing_by" }] })], "閒置"],
    ["en", "memberActivitySummary", [act({ subagents: SUBS_4.slice(0, 2) })], "2 sub-agents working"],
    ["en", "memberActivitySummary", [act({ subagents: SUBS_4.slice(0, 1) })], "1 sub-agent working"],
    ["zh", "memberActivitySummary", [act({ subagents: SUBS_4.slice(0, 1) })], "1 個子代理工作中"],
    ["zh", "memberActivitySummary", [act({ subagents: SUBS_4.slice(0, 2), waits: [WAIT_CRON] })], "2 個子代理工作中，正在等 1 個背景檢查或排程"],
    ["en", "memberActivitySummary", [act({ subagents: SUBS_4.slice(0, 2), waits: [WAIT_CRON] })], "2 sub-agents working, waiting on 1 background check or schedule"],
    ["zh", "memberActivitySummary", [act({ state: "waiting", waits: [WAIT_BG, WAIT_CRON, WAIT_MON] })], "正在等 3 個背景檢查或排程"],
    ["en", "memberActivitySummary", [act({ state: "waiting", waits: [WAIT_BG, WAIT_CRON, WAIT_MON] })], "Waiting on 3 background checks or schedules"],
    ["zh", "memberActivitySummary", [act({ state: "idle" })], "閒置"],
    ["zh", "memberActivitySince", [T - 180, T], "已 3 分鐘"],
    ["zh", "memberActivitySince", [T - 40, T], "已 40 秒"],
    ["en", "memberActivitySince", [T - 180, T], "for 3 min"],
    ["zh", "memberActivityDuration", [T - 40, T], "40 秒"],
    ["zh", "memberActivityDuration", [T - 125, T], "2 分鐘"],
    ["en", "memberActivityDuration", [T - 40, T], "40 sec"],
    ["zh", "memberActivityWaitKind", [WAIT_BG], "shell"],
    ["en", "memberActivityWaitKind", [WAIT_BG], "shell"],
    ["zh", "memberActivityWaitKind", [WAIT_MON], "monitor"],
    ["zh", "memberActivityWaitKind", [waitOf("MCP task")], "MCP task"],
    ["zh", "memberActivityWaitKind", [cron(NEXT, true)], "排程"],
    ["en", "memberActivityWaitKind", [cron(NEXT, true)], "schedule"],
    ["zh", "memberActivityWaitWhen", [WAIT_BG, NOW], ""],
    ["zh", "memberActivityWaitWhen", [cron(null, false), NOW], ""],
    ["zh", "memberActivityWaitWhen", [cron(NEXT, false), NOW], "下次 12:15"],
    ["zh", "memberActivityWaitWhen", [cron(NEXT, true), NOW], "下次 12:15 · 重複"],
    ["zh", "memberActivityWaitWhen", [cron(at(2026, 10, 4, 23, 59), false), NOW], "下次 23:59"],
    ["zh", "memberActivityWaitWhen", [cron(at(2026, 10, 5, 0, 0), false), NOW], "下次 10/5 00:00"],
    ["zh", "memberActivityWaitWhen", [cron(at(2026, 10, 11, 9, 5), true), NOW], "下次 10/11 09:05 · 重複"],
    ["zh", "memberActivityWaitWhen", [cron(at(2027, 1, 2, 9, 5), true), NOW], "下次 2027/1/2 09:05 · 重複"],
    ["zh", "memberActivityWaitWhen", [cron(null, true), NOW], "重複"],
    ["en", "memberActivityWaitWhen", [cron(NEXT, true), NOW], "next 12:15 · repeats"],
    ["en", "memberActivityWaitWhen", [cron(at(2026, 10, 5, 9, 5), true), NOW], "next 10/5 09:05 · repeats"],
    ["en", "memberActivitySummary", [act({ state: "idle" })], "Idle"],
    // The 429 credential brake. Pinned in BOTH languages because the space
    // after the number is language-specific and is the opposite of `sp`: zh
    // wants it, en does not. Getting that backwards yields "請於 42秒後再試。"
    // or "in 42 s." — which typecheck and the drift gate both accept happily.
    ["zh", "loginThrottled", [42], "目前同時處理的登入太多，請於 42 秒後再試。"],
    ["en", "loginThrottled", [42], "Too many logins in flight. Try again in 42s."],
    ["zh", "passkeyIpHint", ["http://localhost:8787"], "要用通行密鑰，請改用 http://localhost:8787 開啟"],
    ["en", "passkeyIpHint", ["http://localhost:8787"], "To use a passkey, open http://localhost:8787 instead"],
    ["zh", "taskProgress", [3,7], "步驟 3/7"],
    ["zh", "taskElapsed", ["2 小時"], "已歷時 2 小時"],
    ["zh", "taskStepWaited", [12 * 60], "開始前等了 12 分鐘"],
    ["zh", "taskStepWorked", [3 * 3600 + 5 * 60], "工作了 3 小時 5 分鐘"],
    ["zh", "taskStepWorked", [0], "工作了 1 分鐘"],
    ["zh", "taskPlanningBy", ["Mira"], "等待 Mira 建立 Steps"],
    ["zh", "taskBlockedBy", ["T-1234"], "等 T-1234"],
    ["zh", "taskBlockedByMissing", ["T-dead"], "等 T-dead(查無此任務)"],
    ["zh", "taskCopyTaskNo", ["T-1234"], "複製任務編號 T-1234"],
    ["zh", "taskTerminateConfirmTitle", ["修理電梯"], "放棄「修理電梯」？"],
    ["zh", "taskMarkDuplicateBody", ["T-1234"], "把「T-1234」標記為某張原票的重複?任務將結案為重複、無法恢復。請選擇原票:"],
    ["zh", "taskDuplicateOf", ["T-9999"], "重複於 T-9999"],
    ["zh", "taskReassignTitle", ["T-1234"], "轉派 T-1234"],
    ["zh", "taskDueDate", [1793375999], "2026/10/30（五）"],
    ["zh", "taskDueDateTime", [1792650600], "2026/10/22（四） 14:30"],
    ["zh", "taskOverdueDays", [1], "已逾期 1 天"],
    ["zh", "taskOverdueDays", [2], "已逾期 2 天"],
    ["zh", "taskDueRemaining", [{ overdue: false, amount: 5, unit: "day" }], "還有 5 天"],
    ["zh", "taskDueRemaining", [{ overdue: false, amount: 19, unit: "hour" }], "還有 19 小時"],
    ["zh", "taskDueRemaining", [{ overdue: false, amount: 25, unit: "minute" }], "還有 25 分鐘"],
    ["zh", "taskDueRemaining", [{ overdue: true, amount: 2, unit: "day" }], "已逾期 2 天"],
    ["zh", "taskDueRemaining", [{ overdue: true, amount: 3, unit: "hour" }], "已逾期 3 小時"],
    ["zh", "taskDueLead", [1440], "1 天"],
    ["zh", "taskDueLead", [120], "2 小時"],
    ["zh", "taskDueLead", [90], "90 分鐘"],
    ["zh", "reminderLeft", [1030, 1000], "即將提醒"],
    ["zh", "reminderLeft", [3400, 1000], "40 分鐘後"],
    ["zh", "reminderLeft", [7900, 1000], "1 小時 55 分後"],
    ["zh", "reminderLeft", [8200, 1000], "2 小時後"],
    ["zh", "reminderLeft", [66400, 1000], "18 小時後"],
    ["zh", "reminderLeft", [260200, 1000], "3 天後"],
    ["zh", "remindersCounted", ["查看這位成員的提醒", 4], "查看這位成員的提醒 · 共 4 個"],
    ["zh", "taskDueLeadWorkspace", [1440], "全站設定 1 天"],
    ["zh", "taskDueLeadWorkspace", [120], "全站設定 2 小時"],
    ["zh", "taskCountSummary", [2, 1, 12], "已逾期 2 · 即將到期 1 · 進行中 12"],
    ["zh", "taskCountSummary", [3, 0, 4], "已逾期 3 · 進行中 4"],
    ["zh", "taskCountSummary", [0, 0, 4], "進行中 4"],
    ["zh", "taskListedCount", [5], "5 個任務"],
    ["zh", "taskListedCount", [1234], "1,234 個任務"],
    // T-60 — the artifact version reader's four. The count is the `sp` case
    // again (zh runs the characters together, en needs the space), and it is
    // only ever printed for n > 1, so there is no singular rendering to pin.
    ["zh", "taskArtifactVersionCount", [3], "3版"],
    ["en", "taskArtifactVersionCount", [3], "3 versions"],
    ["zh", "taskArtifactVersionLabel", ["7/13 09:05"], "版本 7/13 09:05"],
    ["en", "taskArtifactVersionLabel", ["7/13 09:05"], "Version 7/13 09:05"],
    ["zh", "taskArtifactVersionBy", ["mira"], "修改者 mira"],
    ["en", "taskArtifactVersionBy", ["mira"], "by mira"],
    ["zh", "taskArtifactOpaque", ["image/png"], "這不是文字檔(image/png),只能切換前後各看一次。"],
    ["en", "taskArtifactOpaque", ["image/png"], "Not a text file (image/png) — look at the two versions one at a time instead."],
    ["zh", "replyWaited", ["3 小時"], "已等你 3 小時"],
    ["zh", "replyWaitedFull", [23 * 3600 + 59 * 60], "已等你 23 小時 59 分"],
    ["zh", "replyWaitedFull", [3 * 86400 + 4 * 3600 + 5 * 60 + 59], "已等你 3 天 4 小時 5 分"],
    ["zh", "replyWaitedFull", [10], "已等你 1 分"],
    ["zh", "replyOpenedAt", ["7/13 09:05"], "開卡 7/13 09:05"],
    ["zh", "replyCopyId", ["rc-83935a1b2c3d"], "複製完整請示卡 ID rc-83935a1b2c3d"],
    ["zh", "replyExpireConfirmTitle", ["要不要買新的"], "將「要不要買新的」標為過期？"],
    ["zh", "filterAppliedCount", [1], "已套用 1 個條件"],
    ["zh", "filterAppliedCount", [3], "已套用 3 個條件"],
    ["zh", "displayOptionsChanged", ["負責人"], "顯示方式：已改為負責人"],
    ["zh", "replySelectedCount", [0], "已選 0 項"],
    ["zh", "replySelectedCount", [1], "已選 1 項"],
    ["zh", "replySelectedCount", [2], "已選 2 項"],
    ["zh", "replyPickedOptions", [["寄出"]], "寄出"],
    ["zh", "replyPickedOptions", [["寄出", "先不要"]], "寄出、先不要"],
    ["zh", "replySnoozeIn", [1, "hour"], "1 小時後"],
    ["zh", "replySnoozeIn", [3, "day"], "3 天後"],
    ["zh", "replySnoozeBack", [1792650600], "2026/10/22（四） 14:30 回來"],
    ["zh", "loreCopyEntryId", ["L-7"], "複製條目編號 L-7"],
    ["zh", "loreOpenManual", ["PR 審查"], "開啟任務手冊 PR 審查"],
    ["zh", "loreScopeManual", ["PR 審查"], "任務：PR 審查"],
    ["zh", "loreScopeAgent", ["Mira"], "建立者：Mira"],
    ["zh", "loreEntryCount", [14], "14 筆"],
    ["zh", "loreListedCount", [5], "5 筆傳承"],
    ["zh", "replyListedCount", [1200], "1,200 張請示卡"],
    ["zh", "loreListedCount", [1200], "1,200 筆傳承"],
    ["zh", "loreChars", [6240], "6,240 字"],
    ["zh", "loreDropped", [4], "4 筆讀不到"],
    ["zh", "loreLegendFit", [7, 12], "7/12"],
    ["zh", "loreLegendFit", [1200, 1500], "1,200/1,500"],
    ["zh", "loreCleanupAbout", ["Mira"], "把累積的傳承整理進大家固定會讀的文件，並停用不再需要的。Mira 會先請你核可，才會修改。"],
    ["zh", "loreCleanupNext", ["Mira"], "Mira 會先請你決定範圍，修改前也會再請你核可。"],
    ["zh", "loreScopeChanged", ["L-12", "所有人"], "L-12 的適用範圍改成「所有人」"],
    ["zh", "loreDirUsage", [9640, 10000], "9,640 / 10,000 字"],
    ["zh", "loreEveryoneUsed", [6240], "6,240 字・每位成員都會讀"],
    ["zh", "loreDirectoryNotFound", ["L-212"], "找不到 L-212"],
    ["zh", "loreDirectorySectionGone", ["L-212"], "L-212 所在的段落已經不在了（成員已離開或手冊已刪除）"],
    ["zh", "loreHighlightMissing", ["L-212"], "L-212 不在目前的篩選結果裡（已失效的條目要勾「已失效」才會列出）"],
    ["zh", "loreHighlightLoadFailed", ["L-212"], "載入更多條目失敗，還沒找到 L-212；往下捲可以再試一次"],
    ["zh", "loreStagedChanges", [3], "3 項變更還沒儲存"],
    ["zh", "loreStagedRevertTo", ["生效中"], "還原為「生效中」"],
    ["zh", "loreStagedFailed", [[{ id: "L-2", reason: "你沒有權限做這個動作" }, { id: "L-4", reason: "" }]], "沒有成功：L-2（你沒有權限做這個動作）、L-4"],
    ["zh", "secretCopyId", ["sec-00000000000a"], "複製密鑰 ID sec-00000000000a"],
    ["zh", "secretDeleteConfirmBody", ["部署權杖"], "要刪除「部署權杖」嗎？刪除後無法復原。"],
    ["zh", "fileDeleteSelected", [3], "已選 3 個"],
    ["zh", "fileDeleteLimit", [100], "一次最多 100 個"],
    ["zh", "fileDeleteTitleOne", ["計畫.md"], "刪除「計畫.md」？"],
    ["zh", "fileDeleteTitleMany", [2], "刪除這 2 個檔案？"],
    ["zh", "fileDeleteReplyCard", ["可以收下嗎？", "question"], "請示卡：可以收下嗎？"],
    ["zh", "fileDeleteReplyCard", ["可以收下嗎？", "answer"], "請示卡：可以收下嗎？（回覆）"],
    ["zh", "fileDeleteChat", [{ a: "你", b: "Mira", at: "12/26 22:05", messageDeleted: false }], "聊天：你和 Mira，12/26 22:05"],
    ["zh", "fileDeleteChat", [{ a: "你", b: "Mira", at: "12/26 22:05", messageDeleted: true }], "聊天：你和 Mira，12/26 22:05（訊息已刪除）"],
    ["zh", "fileDeleteChat", [{ a: "Mira", b: "Nova", at: "12/26 22:05", messageDeleted: false }], "聊天：Mira 和 Nova，12/26 22:05"],
    ["zh", "fileDeleteTask", [{ taskId: "T-400", title: "關卡", version: "current" }], "任務：T-400「關卡」的產物"],
    ["zh", "fileDeleteTask", [{ taskId: "T-400", title: "關卡", version: "earlier" }], "任務：T-400「關卡」的產物（舊版本）"],
    ["zh", "fileDeleteKept", ["計畫.md"], "不會刪除：計畫.md"],
    ["zh", "fileDeleteFailed", [""], "刪除失敗，檔案沒有變動。請再試一次。"],
    ["zh", "fileDeleteFailed", ["nothing was deleted"], "刪除失敗，檔案沒有變動。nothing was deleted"],
    ["zh", "fileDeleted", ["1/4"], "檔案已刪除 · 1/4 前可復原"],
    ["zh", "fileDeleted", [null], "檔案已刪除"],
    ["zh", "fileRestore", ["計畫.md"], "復原 計畫.md"],
    ["zh", "sharedDocCopyId", ["sd-0c41e97a2b58"], "複製完整檔案 ID sd-0c41e97a2b58"],
    ["zh", "sharedDocListedCount", [4], "4 個項目"],
    ["zh", "sharedDocListedCount", [1200], "1,200 個項目"],
    ["zh", "secretListedCount", [3], "3 把密鑰"],
    ["zh", "sharedDocDeleteConfirmBody", ["Review Rule"], "要永久刪除「Review Rule」嗎？檔案與所有版本都會刪除，無法復原。"],
    ["zh", "sharedDocEditHint", [], "下載後在電腦上修改，再用「上傳新版本」換上去。"],
    ["zh", "sharedDocUpdated", ["Mira", "11/17 16:05"], "Mira · 11/17 16:05"],
    ["zh", "groupHeading", ["前端", 3], "前端 · 3"],
    ["zh", "groupDeleteConfirm", ["前端"], "刪除「前端」？成員會回到未分組。"],
    ["zh", "groupCurrentlyIn", ["審查"], "目前在「審查」"],
    ["zh", "groupOptions", ["核心"], "群組選項：核心"],
    ["zh", "groupAutoJoinTitle", ["前端外包"], "自動加入 · 前端外包"],
    ["zh", "groupBringInTitle", ["PR 審查", "審查"], "要把目前的「PR 審查」外包搬進「審查」嗎？"],
    ["zh", "groupDragPickedUp", ["Mira"], "已拿起 Mira。"],
    ["zh", "groupDragOverGroup", ["Mira", "前端"], "Mira 會移到「前端」。"],
    ["zh", "groupDragDroppedGroup", ["Mira", "前端"], "Mira 已移到「前端」。"],
    ["zh", "groupDragOverPosition", ["前端", 2], "前端 會移到第 2 個群組。"],
    ["zh", "groupDragDroppedPosition", ["前端", 2], "前端 已移到第 2 個群組。"],
    ["zh", "groupDragCancelled", ["Mira"], "已取消拖曳，Mira 回到原位。"],
    // 🔴 折疊,不是截斷。這一句只可以講「這則還在、只是折起來了」;
    // 「更早的訊息沒有被帶進來」是另一件事,而且刻意沒有 composer——
    // 共用一個組裝器正是兩者會開始共用詞彙的那條路。
    ["zh", "resumeBodyOmitted", [1284], "折起 1284"],
    ["zh", "chatOfflineTitle", ["Mira"], "Mira 目前離線"],
    ["zh", "chatOfflineQueueHint", ["Mira"], "你仍可在下方留言，Mira 上線後就會讀到。"],
    ["zh", "chatWakeQueueHint", ["Mira"], "Mira 目前離線中 — 訊息會排隊，或立即喚醒上線"],
    ["zh", "chatStoppingQueueHint", ["Mira"], "Mira 正在停止 — 訊息會排隊"],
    ["zh", "chatInterAgentExpand", [0], "0 則成員間對話 · 展開"],
    ["zh", "chatInterAgentExpand", [1], "1 則成員間對話 · 展開"],
    ["zh", "chatInterAgentExpand", [2], "2 則成員間對話 · 展開"],
    ["zh", "chatInterAgentExpand", [17], "17 則成員間對話 · 展開"],
    ["zh", "chatTasksLinkCounted", [3], "查看這位成員未完成的任務 · 3 個任務"],
    ["zh", "chatSearchEmpty", ["deploy"], "找不到含「deploy」的訊息"],
    ["zh", "chatSearchCount", [7, 7], "7/7"],
    ["zh", "memberForceStopConfirmBody", ["Mira"], "立即強制停止 Mira——跳過正常收尾，進行中未存的工作會遺失。"],
    ["zh", "memberRefocusSince", ["2 天"], "上次重新聚焦 2 天"],
    ["zh", "memberMachineMovingTo", ["Alpha"], "→ 要換到 Alpha"],
    ["zh", "workerMachineMovingTo", ["Alpha"], "→ 要換到 Alpha"],
    ["zh", "runtimeLoginWarning", ["host-m1", "claude"], "host-m1 未登入 Claude"],
    ["zh", "runtimeLoginWarning", ["host-m1", "codex"], "host-m1 未登入 Codex"],
    ["zh", "modelCallAuthWarning", ["claude"], "Claude 登入失效"],
    ["zh", "modelCallAuthWarning", ["codex"], "Codex 登入失效"],
    ["zh", "modelCallOtherWarning", ["claude", "invalid_request"], "Claude 模型呼叫失敗（invalid_request）"],
    ["zh", "modelCallRateLimitWarning", ["claude", at(2026, 10, 4, 16, 39), NOW], "Claude 已達用量上限 · 今天 16:39 重置"],
    ["zh", "modelCallRateLimitWarning", ["claude", at(2026, 10, 5, 16, 39), NOW], "Claude 已達用量上限 · 明天 16:39 重置"],
    ["zh", "modelCallRateLimitWarning", ["claude", at(2026, 10, 7, 16, 39), NOW], "Claude 已達用量上限 · 10/7 16:39 重置"],
    ["zh", "modelCallRateLimitWarning", ["claude", at(2027, 1, 2, 16, 39), NOW], "Claude 已達用量上限 · 2027/1/2 16:39 重置"],
    ["zh", "modelCallRateLimitWarning", ["claude", null, NOW], "Claude 已達用量上限"],
    ["zh", "modelCallRateLimitWarning", ["codex", at(2026, 10, 4, 16, 39), NOW], "Codex 已達用量上限 · 今天 16:39 重置"],
    ["zh", "modelCallRateLimitWarning", ["codex", null, NOW], "Codex 已達用量上限"],
    ["zh", "runtimeSignInHint", ["claude"], "可到「監控」頁的機器資訊，在 Claude 欄按版本號 →「登入」"],
    ["zh", "runtimeSignInHint", ["codex"], "可到「監控」頁的機器資訊，在 Codex 欄按版本號 →「登入」"],
    ["zh", "modelCallServerWarning", ["claude"], "Claude 伺服器異常"],
    ["zh", "modelCallServerWarning", ["codex"], "Codex 伺服器異常"],
    ["zh", "memberModelCallLastSuccess", ["3m"], "3m 前"],
    ["zh", "monitorLimitReached", [at(2026, 10, 4, 16, 39), NOW], "已達上限 · 今天 16:39 重置"],
    ["zh", "monitorLimitReached", [at(2026, 10, 5, 16, 39), NOW], "已達上限 · 明天 16:39 重置"],
    ["zh", "monitorLimitReached", [at(2026, 10, 7, 16, 39), NOW], "已達上限 · 10/7 16:39 重置"],
    ["zh", "monitorLimitReached", [at(2027, 1, 2, 16, 39), NOW], "已達上限 · 2027/1/2 16:39 重置"],
    ["zh", "monitorLimitReached", [null, NOW], "已達上限"],
    ["zh", "agentPendingChange", ["Codex"], "→ 要換成 Codex"],
    [
      "zh",
      "agentWindDownForChange",
      ["14:32"],
      "正在收尾以套用你的改動·最晚 14:32 生效",
    ],
    [
      "zh",
      "agentWindDownOnDeadline",
      ["14:32"],
      "正在收尾，已給死線·最晚 14:32 生效",
    ],
    ["zh", "machineOfflineOption", ["Alpha"], "Alpha（離線）"],
    ["zh", "machineBootstrapErrorDetail", ["ocwarden binary missing"], "安裝請求失敗:ocwarden binary missing"],
    ["zh", "machineBootstrapFailed", [3], "安裝失敗(結束碼 3),原因如下:"],
    ["zh", "machineBootstrapConfirmBody", ["Alpha"], "「Alpha」目前在線上。重新安裝會覆蓋這台機器上已安裝的 warden（無法復原）並重新啟動它，這台機器上的成員可能短暫斷線；應該在線上的成員稍後會自己回來（重新連上，或由 server 重新啟動）。"],
    ["zh", "machineUninstallConfirmBody", ["Alpha"], "確定要解除安裝「Alpha」嗎？成功後機器會變成離線，但紀錄會保留，之後可以再安裝。"],
    ["zh", "machineUninstallWarnBody", ["Alpha",1], "「Alpha」上還有 1 位成員在線上。現在解除安裝會讓他們斷線——建議先讓相關成員下線。仍要繼續嗎？"],
    ["zh", "machineUninstallWarnBody", ["Alpha",4], "「Alpha」上還有 4 位成員在線上。現在解除安裝會讓他們斷線——建議先讓相關成員下線。仍要繼續嗎？"],
    ["zh", "machineDeleteConfirmBody", ["Alpha"], "確定要刪除「Alpha」嗎？這台機器會立刻無法連線，還在上面的成員也會一起斷線。機器上安裝的程式不會被移除（那是「解除安裝」）。此動作無法復原，要恢復只能重新安裝。"],
    ["zh", "costResetConfirmBody", ["$37"], "這會把目前累計的 $37 歸零，從 0 重新開始累積。這個數字沒有留在任何其他地方，清掉就回不來了。"],
    ["zh", "accountCostResetConfirmBody", ["$37"], "這會把這個帳號累計的 $37 歸零，從 0 重新開始累積。底下成員各自的數字不會被動到。這個數字沒有留在任何其他地方，清掉就回不來了。"],
    ["zh", "themeImportSkipped", [2, ["nav.tasks", "profile.themeOffice"]], "已匯入,但有2個用詞代碼不認得、已略過:nav.tasks、profile.themeOffice"],
    ["zh", "themeImportSkipped", [30, ["a.b", "c.d", "e.f"]], "已匯入,但有30個用詞代碼不認得、已略過:a.b、c.d、e.f等"],
    ["zh", "themeDeleteConfirm", ["精靈村"], "刪除主題「精靈村」?此動作無法復原。"],
    ["zh", "themeSetDeleteConfirm", ["晚班"], "刪除套組「晚班」?此動作無法復原。"],
    ["zh", "themeSetUpdateNamed", ["傍晚"], "更新「傍晚」"],
    ["zh", "themeSetImportMissing", [["custom-3", "custom-4"]], "缺少主題：custom-3、custom-4。"],
    ["zh", "themeSetImportThemeInvalid", ["custom-2", "不是有效的 JSON"], "檔案裡的主題「custom-2」無法匯入：不是有效的 JSON"],
    ["zh", "themeSetImportThemeLimit", [3], "匯入要新增3個主題，會超過自訂主題 100 個的上限。沒有匯入任何東西。"],
    ["zh", "themeSetImportPartial", ["boom", ["黃昏", "清晨"]], "匯入沒有完成：boom。已經新增的主題：黃昏、清晨。"],
    ["zh", "themeEntryLabel", ["精靈村"], "主題：精靈村，開啟主題設定"],
    ["zh", "themeEntryLabel", ["精靈村", "依時段"], "主題：精靈村（依時段），開啟主題設定"],
    ["zh", "deleteRoleConfirm", ["研究員"], "確定刪除角色「研究員」？該角色的正職成員會標記為已離開，聊天紀錄保留為唯讀歷史；職責與判準會永久刪除，無法復原。"],
    ["zh", "docHistoryRestoreConfirm", ["7/29 14:03"], "確定還原「7/29 14:03」這個版本？目前的內容會被覆蓋，但會存成新的版本紀錄。"],
    ["zh", "docHistoryBlockedReason", [["判準", "SOP"], 10000], "「判準、SOP」超過 10000 字上限，而且沒有比目前的內容短，所以無法還原。"],
    ["zh", "deleteManualConfirm", ["review-pr"], "確定刪除任務手冊「review-pr」？其定義與 SOP 將一併移除，無法復原。"],
    ["zh", "manualEditSection", ["這是什麼任務？"], "編輯「這是什麼任務？」"],
    ["zh", "docHistoryVersionLabel", ["7/29 14:03"], "此版本（7/29 14:03）"],
    // T-791e. Both numbers, both sentences: the retention line has to say the
    // count is in SAVES, and the over-cap line has to carry the current size
    // AND the limit — an owner cannot act on "too long".
    [
      "zh",
      "bootDocNoteHistory",
      [10],
      "版本紀錄只保留最近 10 版，而且是以「存檔次數」計、不是以時間計——連按幾次小修就會把較舊的版本沖掉。「同步預設內容」不受影響，永遠在。",
    ],
    ["zh", "docOverCap", [61234, 60000], "現在 61234 字，超過上限 60000 字，請先刪掉一些再儲存。"],
    ["zh", "docSize", [9550], "9,550 字"],
    ["zh", "docHistoryActor", ["Kyle", "m-f663"], "Kyle（m-f663）"],
    ["zh", "docHistoryActor", ["", "ow-c975"], "ow-c975"],
    ["zh", "diffTooLarge", [2400], "內容太長，無法逐行比對（2400 行）。"],
    ["zh", "assistantAskSent", ["Mira", "清理 alpha", "Mira 會先列出可以刪的項目，請你核可。"], "已交由 Mira 處理：清理 alpha。Mira 會先列出可以刪的項目，請你核可。"],
    ["zh", "assistantAskAlreadySent", ["Mira", "清理 alpha", "用量還沒有重新量過"], "清理 alpha 已經交由 Mira 處理了。用量還沒有重新量過，沒有再送一次。"],
    ["zh", "assistantAskAlreadySent", ["Mira", "整理傳承", "傳承沒有變動"], "整理傳承已經交由 Mira 處理了。傳承沒有變動，沒有再送一次。"],
    ["zh", "assistantAskFailed", ["機器離線"], "沒有送出：機器離線"],
    ["zh", "channelAskNext", ["Mira"], "全部加入後，Mira 會在聊天室告訴你。"],
    // ── 定期訊息 · 自訂頻率 (T-49e7) ──
    // 每一組的三態各釘一次:整組選滿、部分、空的。空的那一態是可被拒絕的狀態,
    // 說出來才不會與「全選」看起來一樣。
    ["zh", "schedCustomMonths", [ALL_MONTHS], "每個月"],
    ["zh", "schedCustomMonths", [[3, 6, 9, 12]], "每年 3、6、9、12 月"],
    ["zh", "schedCustomMonths", [[]], "尚未選擇"],
    ["zh", "schedCustomDays", [ALL_DAYS], "每天"],
    ["zh", "schedCustomDays", [[1, 15, 31]], "每月 1、15、31 號"],
    // Scattered past the cap: four numbers, then how many were left unsaid.
    // 另 makes the 2 a REMAINDER; a bare 等 2 個 would read as the total and
    // contradict the four numbers standing right before it.
    ["zh", "schedCustomDays", [[1, 3, 5, 7, 9, 11]], "每月 1、3、5、7 號等,另 2 個"],
    ["zh", "schedCustomDays", [[]], "尚未選擇"],
    ["zh", "schedCustomHours", [ALL_HOURS], "每小時"],
    ["zh", "schedCustomHours", [[9, 17]], "第 9、17 點"],
    ["zh", "schedCustomHours", [[]], "尚未選擇"],
    ["zh", "schedCustomMinutes", [ALL_MINUTES], "每分鐘"],
    // Evenly spaced from 0 IS an interval, and that is how the owner reads it
    // back — this is the case that made him think the control only did intervals.
    ["zh", "schedCustomMinutes", [[0, 20, 40]], "每 20 分鐘"],
    ["zh", "schedCustomMinutes", [EVERY_FIVE], "每 5 分鐘"],
    ["zh", "schedCustomMinutes", [[0, 30]], "每 30 分鐘"],
    // …but an offset run is NOT: 「每 20 分鐘」 would not say WHICH minutes.
    ["zh", "schedCustomMinutes", [[15, 35, 55]], "第 15、35、55 分"],
    ["zh", "schedCustomMinutes", [[0, 20, 45]], "第 0、20、45 分"],
    ["zh", "schedCustomMinutes", [[7]], "第 7 分"],
    ["zh", "schedCustomMinutes", [[]], "尚未選擇"],
    // 全年 carries no information on a row (00053 backfilled every existing row
    // with all twelve), so the row summary — and ONLY the row summary — leaves
    // the month phrase out. The other three groups are byte-for-byte unchanged.
    ["zh", "schedCustomSummary", [ALL_MONTHS, ALL_DAYS, ALL_HOURS, [0, 20, 40]], "每天 · 每小時 · 每 20 分鐘"],
    // Anything short of the whole year still names the months.
    ["zh", "schedCustomSummary", [[3], [1, 15], [9], [30]], "每年 3 月 · 每月 1、15 號 · 第 9 點 · 第 30 分"],
    ["zh", "schedCustomSummary", [[3, 6, 9, 12], ALL_DAYS, ALL_HOURS, [0]], "每年 3、6、9、12 月 · 每天 · 每小時 · 第 0 分"],
    // 🔴 An empty month set is a 422 and must never render as the omitted 全年.
    // It is named because the leading slot is no longer the months slot.
    ["zh", "schedCustomSummary", [[], ALL_DAYS, ALL_HOURS, [0, 20, 40]], "幾月:尚未選擇 · 每天 · 每小時 · 每 20 分鐘"],
    ["zh", "schedMinuteStep", [20], "每 20 分鐘"],
    ["en", "taskProgress", [3,7], "Step 3/7"],
    ["en", "taskElapsed", ["2h"], "Elapsed 2h"],
    ["en", "taskStepWaited", [12 * 60], "Waited 12 minutes before starting"],
    ["en", "taskStepWorked", [3 * 3600 + 5 * 60], "Worked 3 hours 5 minutes"],
    ["en", "taskStepWorked", [86400 + 4 * 3600 + 60], "Worked 1 day 4 hours 1 minute"],
    ["en", "taskPlanningBy", ["Mira"], "Waiting for Mira to create steps"],
    ["en", "taskBlockedBy", ["T-1234"], "Waiting on T-1234"],
    ["en", "taskBlockedByMissing", ["T-dead"], "Waiting on T-dead (task not found)"],
    ["en", "taskCopyTaskNo", ["T-1234"], "Copy task number T-1234"],
    ["en", "taskTerminateConfirmTitle", ["修理電梯"], "Drop \"修理電梯\"?"],
    ["en", "taskMarkDuplicateBody", ["T-1234"], "Mark “T-1234” a duplicate of another task? It moves to Duplicate and cannot be resumed. Pick the original:"],
    ["en", "taskDuplicateOf", ["T-9999"], "Duplicate of T-9999"],
    ["en", "taskReassignTitle", ["T-1234"], "Reassign T-1234"],
    ["en", "taskDueDate", [1793375999], "Fri, Oct 30, 2026"],
    ["en", "taskDueDateTime", [1792631100], "Thu, Oct 22, 2026 09:05"],
    ["en", "taskOverdueDays", [1], "Overdue 1 day"],
    ["en", "taskOverdueDays", [2], "Overdue 2 days"],
    ["en", "taskDueRemaining", [{ overdue: false, amount: 1, unit: "day" }], "1 day left"],
    ["en", "taskDueRemaining", [{ overdue: false, amount: 19, unit: "hour" }], "19 hours left"],
    ["en", "taskDueRemaining", [{ overdue: true, amount: 2, unit: "day" }], "Overdue 2 days"],
    ["en", "taskDueRemaining", [{ overdue: true, amount: 1, unit: "minute" }], "Overdue 1 minute"],
    ["en", "taskDueLead", [1440], "1 day"],
    ["en", "taskDueLead", [2880], "2 days"],
    ["en", "taskDueLead", [60], "1 hour"],
    ["en", "taskDueLead", [1], "1 minute"],
    ["en", "taskDueLead", [90], "90 minutes"],
    ["en", "reminderLeft", [1030, 1000], "Due now"],
    ["en", "reminderLeft", [3400, 1000], "in 40 min"],
    ["en", "reminderLeft", [7900, 1000], "in 1 hr 55 min"],
    ["en", "reminderLeft", [260200, 1000], "in 3 days"],
    ["en", "remindersCounted", ["See this member's reminders", 4], "See this member's reminders · 4 in total"],
    ["en", "taskDueLeadWorkspace", [1440], "Workspace 1 day"],
    ["en", "taskDueLeadWorkspace", [120], "Workspace 2 hours"],
    ["en", "taskCountSummary", [2, 1, 12], "2 overdue · 1 due soon · 12 open"],
    ["en", "taskCountSummary", [3, 0, 4], "3 overdue · 4 open"],
    ["en", "taskCountSummary", [0, 0, 4], "4 open"],
    ["en", "taskListedCount", [1], "1 task"],
    ["en", "replyListedCount", [1], "1 card"],
    ["en", "replyListedCount", [3], "3 cards"],
    ["en", "taskListedCount", [5], "5 tasks"],
    ["en", "taskListedCount", [1234], "1,234 tasks"],
    ["en", "replyWaited", ["3 小時"], "Waiting 3 小時"],
    ["en", "replyWaitedFull", [23 * 3600 + 59 * 60], "Waiting 23 hours 59 minutes"],
    ["en", "replyWaitedFull", [86400 + 3600 + 60], "Waiting 1 day 1 hour 1 minute"],
    ["en", "replyWaitedFull", [2 * 86400], "Waiting 2 days"],
    ["en", "replyOpenedAt", ["7/13 09:05"], "Opened 7/13 09:05"],
    ["en", "replyCopyId", ["rc-83935a1b2c3d"], "Copy the full reply card ID rc-83935a1b2c3d"],
    ["en", "replyExpireConfirmTitle", ["要不要買新的"], "Mark \"要不要買新的\" as expired?"],
    ["en", "filterAppliedCount", [1], "1 filter applied"],
    ["en", "filterAppliedCount", [3], "3 filters applied"],
    ["en", "displayOptionsChanged", ["Assignee"], "Display: changed to Assignee"],
    ["en", "replySelectedCount", [0], "Selected 0 options"],
    // n=1 is its own row: en inflects and the other two rows cannot see it.
    ["en", "replySelectedCount", [1], "Selected 1 option"],
    ["en", "replySelectedCount", [2], "Selected 2 options"],
    ["en", "replyPickedOptions", [["Send it"]], "Send it"],
    ["en", "replyPickedOptions", [["Send it", "Not yet"]], "Send it, Not yet"],
    ["en", "replySnoozeIn", [1, "hour"], "In 1 hour"],
    ["en", "replySnoozeIn", [3, "day"], "In 3 days"],
    ["en", "replySnoozeBack", [1792650600], "Back Thu, Oct 22, 2026 14:30"],
    ["en", "loreCopyEntryId", ["L-7"], "Copy entry id L-7"],
    ["en", "loreOpenManual", ["PR review"], "Open task manual PR review"],
    ["en", "loreScopeManual", ["PR review"], "Task: PR review"],
    ["en", "loreScopeAgent", ["Mira"], "Author: Mira"],
    ["en", "loreEntryCount", [1], "1 entry"],
    ["en", "loreEntryCount", [14], "14 entries"],
    ["en", "loreListedCount", [1], "1 entry"],
    ["en", "loreListedCount", [5], "5 entries"],
    ["en", "loreListedCount", [1200], "1,200 entries"],
    ["en", "loreChars", [6240], "6,240 chars"],
    ["en", "loreDropped", [4], "4 not read"],
    ["en", "loreLegendFit", [7, 12], "7/12"],
    ["en", "loreCleanupAbout", ["Mira"], "Moves the lore that has piled up into the documents members always read, and retires what is no longer needed. Mira asks for your approval before changing anything."],
    ["en", "loreCleanupNext", ["Mira"], "Mira will first ask you which lore to cover, and will ask for your approval before changing anything."],
    ["en", "loreScopeChanged", ["L-12", "Everyone"], "L-12 now applies to Everyone"],
    ["en", "loreDirUsage", [9640, 10000], "9,640 / 10,000 chars"],
    ["en", "loreEveryoneUsed", [6240], "6,240 chars · read by every member"],
    ["en", "loreDirectoryNotFound", ["L-212"], "No entry L-212"],
    ["en", "loreDirectorySectionGone", ["L-212"], "L-212's section is gone (the member left or the manual was deleted)"],
    ["en", "loreHighlightMissing", ["L-212"], "L-212 is not in the current results (tick Retired to list retired entries)"],
    ["en", "loreHighlightLoadFailed", ["L-212"], "Loading more entries failed before L-212 was found; scroll down to try again"],
    ["en", "loreStagedChanges", [1], "1 unsaved change"],
    ["en", "loreStagedChanges", [3], "3 unsaved changes"],
    ["en", "loreStagedRevertTo", ["Active"], "Revert to “Active”"],
    ["en", "loreStagedFailed", [[{ id: "L-2", reason: "admin only" }, { id: "L-4", reason: "" }]], "Did not go through: L-2 (admin only), L-4"],
    ["en", "secretCopyId", ["sec-00000000000a"], "Copy secret ID sec-00000000000a"],
    ["en", "secretDeleteConfirmBody", ["Deploy token"], "Delete \u201cDeploy token\u201d? This cannot be undone."],
    ["en", "fileDeleteSelected", [3], "3 selected"],
    ["en", "fileDeleteLimit", [100], "Up to 100 at a time"],
    ["en", "fileDeleteTitleOne", ["plan.md"], "Delete “plan.md”?"],
    ["en", "fileDeleteTitleMany", [2], "Delete these 2 files?"],
    ["en", "fileDeleteReplyCard", ["OK to keep?", "question"], "Reply card: OK to keep?"],
    ["en", "fileDeleteReplyCard", ["OK to keep?", "answer"], "Reply card: OK to keep? (answer)"],
    ["en", "fileDeleteChat", [{ a: "you", b: "Mira", at: "12/26 22:05", messageDeleted: false }], "Chat: you and Mira, 12/26 22:05"],
    ["en", "fileDeleteChat", [{ a: "you", b: "Mira", at: "12/26 22:05", messageDeleted: true }], "Chat: you and Mira, 12/26 22:05 (message deleted)"],
    ["en", "fileDeleteTask", [{ taskId: "T-400", title: "Levels", version: "current" }], "Task: T-400 “Levels”, artifact"],
    ["en", "fileDeleteTask", [{ taskId: "T-400", title: "Levels", version: "earlier" }], "Task: T-400 “Levels”, artifact (earlier version)"],
    ["en", "fileDeleteKept", ["plan.md"], "Not deleted: plan.md"],
    ["en", "fileDeleteFailed", [""], "Delete failed. No file was changed. Please try again."],
    ["en", "fileDeleted", ["1/4"], "File deleted · restore before 1/4"],
    ["en", "fileDeleted", [null], "File deleted"],
    ["en", "fileRestore", ["plan.md"], "Restore plan.md"],
    ["en", "sharedDocCopyId", ["sd-0c41e97a2b58"], "Copy the full file ID sd-0c41e97a2b58"],
    ["en", "sharedDocListedCount", [1], "1 item"],
    ["en", "sharedDocListedCount", [4], "4 items"],
    ["en", "sharedDocListedCount", [1200], "1,200 items"],
    ["en", "secretListedCount", [1], "1 secret"],
    ["en", "secretListedCount", [3], "3 secrets"],
    ["en", "sharedDocDeleteConfirmBody", ["Review Rule"], "Permanently delete \u201cReview Rule\u201d? The file and every version are deleted. This cannot be undone."],
    ["en", "sharedDocEditHint", [], "Download it, edit it on your computer, then put it back with \u201cUpload new version\u201d."],
    ["en", "sharedDocUpdated", ["Mira", "11/17 16:05"], "Mira · 11/17 16:05"],
    ["en", "groupHeading", ["Frontend", 3], "Frontend · 3"],
    ["en", "groupDeleteConfirm", ["Frontend"], "Delete \u201cFrontend\u201d? Its members go back to Ungrouped."],
    ["en", "groupCurrentlyIn", ["Review"], "Now in \u201cReview\u201d"],
    ["en", "groupOptions", ["Frontend"], "Group options: Frontend"],
    ["en", "groupAutoJoinTitle", ["Frontend"], "Auto-join · Frontend"],
    ["en", "groupBringInTitle", ["PR review", "Review"], "Move the current \u201cPR review\u201d outsource members into \u201cReview\u201d?"],
    ["en", "groupDragPickedUp", ["Mira"], "Picked up Mira."],
    ["en", "groupDragOverGroup", ["Mira", "Frontend"], "Mira will move to \u201cFrontend\u201d."],
    ["en", "groupDragDroppedGroup", ["Mira", "Frontend"], "Mira moved to \u201cFrontend\u201d."],
    ["en", "groupDragOverPosition", ["Frontend", 2], "Frontend will move to group position 2."],
    ["en", "groupDragDroppedPosition", ["Frontend", 2], "Frontend moved to group position 2."],
    ["en", "groupDragCancelled", ["Mira"], "Drag cancelled. Mira is back in place."],
    ["en", "resumeBodyOmitted", [1284], "folded 1284"],
    ["en", "chatOfflineTitle", ["Mira"], "Mira is offline"],
    ["en", "chatOfflineQueueHint", ["Mira"], "You can still leave a message — Mira will read it once back online."],
    ["en", "chatWakeQueueHint", ["Mira"], "Mira is offline — your message will queue, or wake them now"],
    ["en", "chatStoppingQueueHint", ["Mira"], "Mira is stopping — your message will queue"],
    // T-3b90 — the usage snapshot's age, printed beside the number on the
    // account card. zh runs the characters together around the duration and
    // puts 前 after it; en needs a space on both sides.
    ["zh", "monitorMeasuredAgo", ["3d"], "量於 3d 前"],
    ["zh", "monitorDiskCleanAction", ["seth-m5"], "清理 seth-m5"],
    ["zh", "monitorDiskCleanNext", ["Mira"], "Mira 會先列出可以刪的項目，請你核可。"],
    ["en", "monitorDiskCleanAction", ["seth-m5"], "clean up seth-m5"],
    ["en", "monitorDiskCleanNext", ["Mira"], "Mira will first list what can be deleted for you to approve."],
    ["zh", "monitorMeasuredAgo", ["2h 15m"], "量於 2h 15m 前"],
    ["en", "monitorMeasuredAgo", ["3d"], "measured 3d ago"],
    ["zh", "monitorDiskOtherMembers", [1], "其餘 1 位合計"],
    ["zh", "monitorDiskOtherMembers", [12], "其餘 12 位合計"],
    ["en", "monitorDiskOtherMembers", [1], "Remaining 1 member"],
    ["en", "monitorDiskOtherMembers", [12], "Remaining 12 members"],
    ["zh", "monitorAutoCompactWindowHint", [456_789, 1_000_000], "記憶壓縮上限約 46 萬 token，預期 100 萬 token。"],
    ["zh", "monitorAutoCompactWindowHint", [1_234_567, 1_000_000], "記憶壓縮上限約 123 萬 token，預期 100 萬 token。"],
    ["en", "monitorAutoCompactWindowHint", [456_789, 1_000_000], "Memory compaction limit is about 457K tokens; expected 1M tokens."],
    ["en", "monitorAutoCompactWindowHint", [1_234_567, 1_000_000], "Memory compaction limit is about 1.2M tokens; expected 1M tokens."],
    ["zh", "monitorContextLimit", [828_400], "上限 83 萬"],
    ["en", "monitorContextLimit", [828_400], "limit 828K"],
    ["en", "chatInterAgentExpand", [0], "0 messages between agents · expand"],
    ["en", "chatInterAgentExpand", [1], "1 message between agents · expand"],
    ["en", "chatInterAgentExpand", [2], "2 messages between agents · expand"],
    ["en", "chatInterAgentExpand", [17], "17 messages between agents · expand"],
    ["en", "chatTasksLinkCounted", [1], "See this member's unfinished tasks · 1 task"],
    ["en", "chatTasksLinkCounted", [3], "See this member's unfinished tasks · 3 tasks"],
    ["en", "chatSearchEmpty", ["deploy"], "No messages containing “deploy”"],
    ["en", "chatSearchCount", [2, 3], "2/3"],
    ["en", "memberForceStopConfirmBody", ["Mira"], "Force-stop Mira immediately — skipping the graceful shutdown. Any unsaved work in progress is lost."],
    ["en", "memberRefocusSince", ["2 天"], "Last refocus 2 天"],
    ["en", "memberMachineMovingTo", ["Alpha"], "→ Moving to Alpha"],
    ["en", "workerMachineMovingTo", ["Alpha"], "→ Moving to Alpha"],
    ["en", "runtimeLoginWarning", ["host-m1", "claude"], "host-m1 signed out of Claude"],
    ["en", "runtimeLoginWarning", ["host-m1", "codex"], "host-m1 signed out of Codex"],
    ["en", "modelCallAuthWarning", ["claude"], "Claude sign-in expired"],
    ["en", "modelCallAuthWarning", ["codex"], "Codex sign-in expired"],
    ["en", "modelCallOtherWarning", ["codex", "contextWindowExceeded"], "Codex model call failed (contextWindowExceeded)"],
    ["en", "modelCallRateLimitWarning", ["claude", at(2026, 10, 4, 16, 39), NOW], "Claude usage limit reached · resets today 16:39"],
    ["en", "modelCallRateLimitWarning", ["claude", at(2026, 10, 5, 16, 39), NOW], "Claude usage limit reached · resets tomorrow 16:39"],
    ["en", "modelCallRateLimitWarning", ["claude", at(2026, 10, 7, 16, 39), NOW], "Claude usage limit reached · resets 10/7 16:39"],
    ["en", "modelCallRateLimitWarning", ["claude", at(2027, 1, 2, 16, 39), NOW], "Claude usage limit reached · resets 2027/1/2 16:39"],
    ["en", "modelCallRateLimitWarning", ["claude", null, NOW], "Claude usage limit reached"],
    ["en", "modelCallRateLimitWarning", ["codex", at(2026, 10, 4, 16, 39), NOW], "Codex usage limit reached · resets today 16:39"],
    ["en", "modelCallRateLimitWarning", ["codex", null, NOW], "Codex usage limit reached"],
    ["en", "runtimeSignInHint", ["claude"], "To sign in: Monitor → Machines, click the version in the Claude column → Sign in"],
    ["en", "runtimeSignInHint", ["codex"], "To sign in: Monitor → Machines, click the version in the Codex column → Sign in"],
    ["en", "modelCallServerWarning", ["claude"], "Claude server error"],
    ["en", "modelCallServerWarning", ["codex"], "Codex server error"],
    ["en", "memberModelCallLastSuccess", ["2h 15m"], "2h 15m ago"],
    ["en", "monitorLimitReached", [at(2026, 10, 4, 16, 39), NOW], "Limit reached · resets today 16:39"],
    ["en", "monitorLimitReached", [at(2026, 10, 5, 16, 39), NOW], "Limit reached · resets tomorrow 16:39"],
    ["en", "monitorLimitReached", [at(2027, 1, 2, 16, 39), NOW], "Limit reached · resets 2027/1/2 16:39"],
    ["en", "monitorLimitReached", [null, NOW], "Limit reached"],
    ["en", "agentPendingChange", ["Codex"], "→ Changing to Codex"],
    [
      "en",
      "agentWindDownForChange",
      ["14:32"],
      "Winding down to apply your change · by 14:32 at the latest",
    ],
    [
      "en",
      "agentWindDownOnDeadline",
      ["14:32"],
      "Winding down on a deadline · by 14:32 at the latest",
    ],
    ["en", "machineOfflineOption", ["Alpha"], "Alpha (offline)"],
    ["en", "machineBootstrapErrorDetail", ["ocwarden binary missing"], "Install request failed: ocwarden binary missing"],
    ["en", "machineBootstrapFailed", [3], "Install failed (exit code 3). Reason:"],
    ["en", "machineBootstrapConfirmBody", ["Alpha"], "“Alpha” is online. Installing again overwrites the warden installed on this machine, which CANNOT be undone, and restarts it, so members on this machine can lose their connection for a moment. Members that should be online come back by themselves shortly: they reconnect, or the server starts them again."],
    ["en", "machineUninstallConfirmBody", ["Alpha"], "Uninstall “Alpha”? On success the machine goes offline, but its record is kept and it can be installed again."],
    ["en", "machineUninstallWarnBody", ["Alpha",1], "“Alpha” still has 1 member(s) online on it. Uninstalling now disconnects them — take the related members offline first. Proceed anyway?"],
    ["en", "machineUninstallWarnBody", ["Alpha",4], "“Alpha” still has 4 member(s) online on it. Uninstalling now disconnects them — take the related members offline first. Proceed anyway?"],
    ["en", "machineDeleteConfirmBody", ["Alpha"], "Delete “Alpha”? The machine can no longer connect, effective immediately, and any member still on it is disconnected too. Nothing installed on the machine is removed (that is “Uninstall”), and this cannot be undone — bringing it back means installing it again."],
    ["en", "costResetConfirmBody", ["$37"], "This resets the accumulated $37 to zero and starts counting again from 0. The figure is not kept anywhere else, so it cannot be recovered."],
    ["en", "accountCostResetConfirmBody", ["$37"], "This resets the account's accumulated $37 to zero and starts counting again from 0. No member's own figure is touched. The figure is not kept anywhere else, so it cannot be recovered."],
    ["en", "themeImportSkipped", [2, ["nav.tasks", "profile.themeOffice"]], "Imported, but 2 wording code(s) were not recognised and were skipped: nav.tasks, profile.themeOffice"],
    ["en", "themeImportSkipped", [30, ["a.b", "c.d", "e.f"]], "Imported, but 30 wording code(s) were not recognised and were skipped: a.b, c.d, e.f …"],
    ["en", "themeDeleteConfirm", ["精靈村"], "Delete theme \"精靈村\"? This cannot be undone."],
    ["en", "themeSetDeleteConfirm", ["Late"], "Delete set \"Late\"? This cannot be undone."],
    ["en", "themeSetUpdateNamed", ["Evening"], "Update \"Evening\""],
    ["en", "themeSetImportMissing", [["custom-3", "custom-4"]], "Missing themes: custom-3, custom-4."],
    ["en", "themeSetImportThemeInvalid", ["custom-2", "bad colour"], "The theme \"custom-2\" in the file cannot be imported: bad colour"],
    ["en", "themeSetImportThemeLimit", [3], "Importing would add 3 themes and go over the limit of 100 custom themes. Nothing was imported."],
    ["en", "themeSetImportPartial", ["boom", ["Dusk", "Dawn"]], "The import did not finish: boom. Themes already added: Dusk, Dawn."],
    ["en", "themeEntryLabel", ["Elf Village"], "Theme: Elf Village, open theme settings"],
    ["en", "themeEntryLabel", ["Elf Village", "Scheduled"], "Theme: Elf Village (Scheduled), open theme settings"],
    ["en", "deleteRoleConfirm", ["研究員"], "Delete role \"研究員\"? Its staff members will be marked as departed and their chats kept as read-only history; its Duty and Insight will be deleted permanently."],
    ["en", "docHistoryRestoreConfirm", ["7/29 14:03"], "Restore the version from \"7/29 14:03\"? The current content is overwritten, but is kept as a new revision."],
    ["en", "docHistoryBlockedReason", [["Insight", "SOP"], 10000], "\"Insight, SOP\" is over the 10000-character limit and no shorter than what is stored now, so it cannot be restored."],
    ["en", "deleteManualConfirm", ["review-pr"], "Delete the task manual “review-pr”? Its definition and SOP are removed with it and cannot be restored."],
    ["en", "manualEditSection", ["What is this task?"], "Edit “What is this task?”"],
    ["en", "docHistoryVersionLabel", ["7/29 14:03"], "This version (7/29 14:03)"],
    [
      "en",
      "bootDocNoteHistory",
      [10],
      "Version history keeps the last 10 versions, counted in SAVES rather than in time — a run of small saves pushes the older ones out. Sync to default is never affected and is always available.",
    ],
    [
      "en",
      "docOverCap",
      [61234, 60000],
      "Now 61234 characters, over the limit of 60000 — remove some before saving.",
    ],
    ["en", "docSize", [9550], "9,550 chars"],
    ["en", "docHistoryActor", ["Kyle", "m-f663"], "Kyle (m-f663)"],
    ["en", "docHistoryActor", ["", "ow-c975"], "ow-c975"],
    ["en", "diffTooLarge", [2400], "Too long to compare line by line (2400 lines)."],
    ["en", "assistantAskSent", ["Mira", "clean up alpha", "Mira will first list what can be deleted for you to approve."], "Handed over to Mira: clean up alpha. Mira will first list what can be deleted for you to approve."],
    ["en", "assistantAskAlreadySent", ["Mira", "clean up alpha", "The usage has not been measured again since"], "Mira is already handling this: clean up alpha. The usage has not been measured again since, so nothing more was sent."],
    ["en", "assistantAskFailed", ["the machine is offline"], "Not sent: the machine is offline"],
    ["en", "channelAskNext", ["Mira"], "When all of them have joined, Mira will tell you in chat."],
    ["en", "schedCustomMonths", [ALL_MONTHS], "Every month"],
    ["en", "schedCustomMonths", [[3, 6, 9, 12]], "Months 3, 6, 9, 12 of the year"],
    ["en", "schedCustomMonths", [[]], "Nothing selected"],
    ["en", "schedCustomDays", [ALL_DAYS], "Daily"],
    ["en", "schedCustomDays", [[1, 15, 31]], "Days 1, 15, 31 of the month"],
    ["en", "schedCustomDays", [[1, 3, 5, 7, 9, 11]], "Days 1, 3, 5, 7 of the month and 2 more"],
    ["en", "schedCustomDays", [[]], "Nothing selected"],
    ["en", "schedCustomHours", [ALL_HOURS], "Every hour"],
    ["en", "schedCustomHours", [[9, 17]], "Hours 9, 17 of the day"],
    ["en", "schedCustomHours", [[]], "Nothing selected"],
    ["en", "schedCustomMinutes", [ALL_MINUTES], "Every minute"],
    ["en", "schedCustomMinutes", [[0, 20, 40]], "Every 20 minutes"],
    ["en", "schedCustomMinutes", [EVERY_FIVE], "Every 5 minutes"],
    ["en", "schedCustomMinutes", [[0, 30]], "Every 30 minutes"],
    ["en", "schedCustomMinutes", [[15, 35, 55]], "Minutes 15, 35, 55 of the hour"],
    ["en", "schedCustomMinutes", [[0, 20, 45]], "Minutes 0, 20, 45 of the hour"],
    ["en", "schedCustomMinutes", [[7]], "Minutes 7 of the hour"],
    ["en", "schedCustomMinutes", [[]], "Nothing selected"],
    ["en", "schedCustomSummary", [ALL_MONTHS, ALL_DAYS, ALL_HOURS, [0, 20, 40]], "Daily · Every hour · Every 20 minutes"],
    ["en", "schedCustomSummary", [[3], [1, 15], [9], [30]], "Months 3 of the year · Days 1, 15 of the month · Hours 9 of the day · Minutes 30 of the hour"],
    ["en", "schedCustomSummary", [[3, 6, 9, 12], ALL_DAYS, ALL_HOURS, [0]], "Months 3, 6, 9, 12 of the year · Daily · Every hour · Minutes 0 of the hour"],
    ["en", "schedCustomSummary", [[], ALL_DAYS, ALL_HOURS, [0, 20, 40]], "Which months: Nothing selected · Daily · Every hour · Every 20 minutes"],
    ["en", "schedMinuteStep", [20], "Every 20 minutes"],
];

describe("makeMessages", () => {
  it.each(EXPECTED)(
    "%s %s renders the same text it did before the fragment split",
    (lang, name, args, want) => {
      const composed = makeMessages(DICTS[lang], lang) as unknown as Record<
        string,
        (...a: Arg[]) => string | string[]
      >;
      expect(composed[name](...args)).toEqual(want);
    }
  );

  it("covers every composed message", () => {
    const named = new Set(EXPECTED.map(([, name]) => name));
    const all = Object.keys(makeMessages(zh, "zh"));
    expect([...all].sort()).toEqual([...named].sort());
  });

  it("re-words the task-terminate confirmation title from a theme overlay", () => {
    // The symptom that motivated T-081b: a theme pack could re-word the 終止
    // menu item and the 確認終止 button (plain string leaves) while the dialog
    // BODY — an interpolation function — kept the product's own vocabulary.
    const overlay = {
      "tasks.terminate": "封印",
      "tasks.terminateConfirmTitleLead": "封印「",
      "tasks.terminateConfirmTitleTail": "」入卷宗庫？",
    };
    const themed = applyWording(zh, overlay);
    expect(themed.tasks.terminate).toBe("封印");
    expect(makeMessages(themed, "zh").taskTerminateConfirmTitle("修理電梯")).toBe(
      "封印「修理電梯」入卷宗庫？"
    );
    // …and the un-overlaid base is untouched (the overlay copies, never mutates).
    expect(makeMessages(zh, "zh").taskTerminateConfirmTitle("修理電梯")).toBe(
      "放棄「修理電梯」？"
    );
  });

  it("lets a theme re-word both 步驟 … and 已歷時 … on the progress line", () => {
    const themed = applyWording(zh, {
      "tasks.progressLabel": "關卡",
      "tasks.elapsedLabel": "耗費",
    });
    const m = makeMessages(themed, "zh");
    expect(`${m.taskProgress(3, 7)} · ${m.taskElapsed("2 小時")}`).toBe(
      "關卡 3/7 · 耗費 2 小時"
    );
  });

  it("re-words every part of the activity sentence and the tree's time and wait labels from a theme overlay", () => {
    const themed = applyWording(zh, {
      "activity.mainBusy": "主幽靈施法中",
      "activity.elapsedLead": "已過",
      "activity.elapsedMinutes": "刻",
      "activity.subagentsAlsoLead": "，還有",
      "activity.subagentsAlsoTailMany": "個分身在施法",
      "activity.waitsLead": "，正在守候",
      "activity.waitsOnlyLead": "正在守候",
      "activity.waitsTailOne": "個背景咒語或排程鐘聲",
      "activity.waitKind.schedule": "排程鐘聲",
      "activity.nextLead": "下次鐘響",
      "activity.recurring": "輪迴",
      "activity.state.idle": "飄盪中",
    });
    const m = makeMessages(themed, "zh");
    expect(m.memberActivitySummary(act({ state: "waiting", waits: [WAIT_BG] }))).toBe("正在守候 1 個背景咒語或排程鐘聲");
    expect(m.memberActivitySummary(act({ state: "idle" }))).toBe("飄盪中");
    const a = act({
      busySince: T - 180,
      subagents: [sub("Explore", "", T - 120), sub("Plan", "", T - 60)],
      waits: [WAIT_CRON],
    });
    expect(m.memberActivitySummary(a)).toBe(
      "主幽靈施法中，還有 2 個分身在施法，正在守候 1 個背景咒語或排程鐘聲",
    );
    expect(m.memberActivitySince(T - 180, T)).toBe("已過 3 刻");
    expect(m.memberActivityDuration(T - 120, T)).toBe("2 刻");
    expect(m.memberActivityWaitKind(cron(NEXT, true))).toBe("排程鐘聲");
    expect(m.memberActivityWaitWhen(cron(NEXT, true), NOW)).toBe("下次鐘響 12:15 · 輪迴");
  });

  it("names the monitor's own labels in the sign-in hint, so re-wording them reaches it", () => {
    const themed = applyWording(zh, {
      "nav.monitor": "瞭望台",
      "monitor.machinesTitle": "機房",
      "monitor.runtimeLogin.login": "簽到",
    });
    expect(makeMessages(themed, "zh").runtimeSignInHint("claude")).toBe(
      "可到「瞭望台」頁的機房，在 Claude 欄按版本號 →「簽到」"
    );
  });

  it("exposes every fragment it composes from as an overridable message key", () => {
    // A fragment missing from the whitelist is a word no theme can reach — the
    // exact defect this ticket removed, so it must not creep back in.
    const keys = new Set(MESSAGE_KEYS);
    for (const code of [
      "tasks.progressLabel",
      "tasks.elapsedLabel",
      "tasks.stepWaitedLead",
      "tasks.stepWaitedTail",
      "tasks.stepWorkedLead",
      "tasks.stepWorkedTail",
      "tasks.planningByLead",
      "tasks.planningByTail",
      "tasks.blockedByLabel",
      "tasks.blockedByMissingSuffix",
      "tasks.copyTaskNoLabel",
      "tasks.terminateConfirmTitleLead",
      "tasks.terminateConfirmTitleTail",
      "tasks.markDuplicateBodyLead",
      "tasks.markDuplicateBodyTail",
      "tasks.duplicateOfLabel",
      "tasks.reassignTitleLabel",
      "mp.machineMovingToLabel",
      "replies.waitedLabel",
      "replies.openedAtLabel",
      "replies.handledAtLabel",
      "replies.expireConfirmTitleLead",
      "replies.expireConfirmTitleTail",
      "office.outsource.title",
      "office.groups.pickedUpLead",
      "office.groups.countSep",
      "office.groups.bringInTitleMid",
      "office.groups.overGroupMid",
      "office.groups.droppedPositionMid",
      "office.groups.cancelledLead",
      "chat.offlineTitleSuffix",
      "chat.offlineQueueHintLead",
      "chat.offlineQueueHintTail",
      "chat.wakeQueueHintSuffix",
      "chat.interAgentExpandOne",
      "chat.interAgentExpandMany",
      "mp.forceStopConfirmBodyLead",
      "mp.forceStopConfirmBodyTail",
      "mp.effortOf.low",
      "mp.effortOf.medium",
      "mp.effortOf.high",
      "mp.refocusSinceLabel",
      "machine.picker.offlineOptionSuffix",
      "monitor.machine.bootstrapError",
      "monitor.machine.bootstrapFailedLead",
      "monitor.machine.bootstrapFailedTail",
      "monitor.machine.bootstrapConfirmBodyLead",
      "monitor.machine.bootstrapConfirmBodyTail",
      "monitor.machine.uninstallConfirmBodyLead",
      "monitor.machine.uninstallConfirmBodyTail",
      "monitor.machine.uninstallWarnBody1",
      "monitor.machine.uninstallWarnBody2",
      "monitor.machine.uninstallWarnBody3",
      "monitor.machine.deleteConfirmBodyLead",
      "monitor.machine.deleteConfirmBodyTail",
      "profile.themeImportSkippedLead",
      "profile.themeImportSkippedMid",
      "profile.themeImportSkippedMore",
      "settings.themeDeleteConfirmLead",
      "settings.themeDeleteConfirmTail",
      "settings.themeSetDeleteConfirmLead",
      "settings.themeSetDeleteConfirmTail",
      "settings.themeSetUpdateNamedLead",
      "settings.themeSetUpdateNamedTail",
      "settings.themeSetImportMissingLead",
      "settings.themeSetImportMissingTail",
      "settings.themeSetImportThemeInvalidLead",
      "settings.themeSetImportThemeInvalidMid",
      "settings.themeSetImportThemeLimitLead",
      "settings.themeSetImportThemeLimitTail",
      "settings.themeSetImportPartialLead",
      "settings.themeSetImportPartialMid",
      "settings.themeSetImportPartialTail",
      "profile.themeEntryLabelLead",
      "profile.themeEntryLabelTail",
      "profile.themeEntryLabelTagLead",
      "profile.themeEntryLabelTagTail",
      "settings.deleteRoleConfirmLead",
      "settings.deleteRoleConfirmTail",
      "settings.historyRestoreConfirmLead",
      "settings.historyRestoreConfirmTail",
      "settings.historyBlockedReasonLead",
      "settings.historyBlockedReasonMid",
      "settings.historyBlockedReasonTail",
      "settings.deleteManualConfirmLead",
      "settings.deleteManualConfirmTail",
      "settings.historyVersionLabelLead",
      "settings.historyVersionLabelTail",
      "diff.tooLargeLead",
      "diff.tooLargeTail",
      "mp.schedmsg.cadenceDaily",
      "mp.schedmsg.customEveryMonth",
      "mp.schedmsg.customMonthsLabel",
      "mp.schedmsg.customMonthsLead",
      "mp.schedmsg.customMonthsTail",
      "mp.schedmsg.customMoreLead",
      "mp.schedmsg.customMoreTail",
      "mp.schedmsg.customDaysLead",
      "mp.schedmsg.customDaysTail",
      "mp.schedmsg.customEveryHour",
      "mp.schedmsg.customHoursLead",
      "mp.schedmsg.customHoursTail",
      "mp.schedmsg.customEveryMinute",
      "mp.schedmsg.customMinutesLead",
      "mp.schedmsg.customMinutesTail",
      "mp.schedmsg.customNone",
      "mp.schedmsg.customStepLead",
      "mp.schedmsg.customStepTail",
      "lifecycle.modelCallWarning.resetsToday",
      "lifecycle.modelCallWarning.resetsTomorrow",
      "lifecycle.signInHint.lead",
      "lifecycle.signInHint.pageTail",
      "lifecycle.signInHint.sectionTail",
      "lifecycle.signInHint.columnTail",
      "lifecycle.signInHint.tail",
      "activity.state.busy",
      "activity.state.waiting",
      "activity.state.idle",
      "activity.mainBusy",
      "activity.elapsedLead",
      "activity.elapsedSeconds",
      "activity.elapsedMinutes",
      "activity.subagentsAlsoLead",
      "activity.subagentsAlsoTailOne",
      "activity.subagentsAlsoTailMany",
      "activity.waitsLead",
      "activity.waitsOnlyLead",
      "activity.waitsTailOne",
      "activity.waitsTailMany",
      "activity.mainAgent",
      "activity.nextLead",
      "activity.recurring",
      "activity.waitKind.schedule",
      "activity.dialogTitleSep",
      "activity.currentState",
      "activity.openLabelSep",
      "activity.openLabel",
      "activity.close",
    ]) {
      expect(keys.has(code), `${code} must be overridable`).toBe(true);
    }
  });
});

describe("effortText", () => {
  it.each([
    ["zh", "low", "低"],
    ["zh", "medium", "中"],
    ["zh", "high", "高"],
    ["en", "low", "Low"],
    ["en", "medium", "Medium"],
    ["en", "high", "High"],
  ] as [Lang, Effort, string][])(
    "%s %s reads the same as the lookup template did",
    (lang, effort, want) => {
      expect(effortText(DICTS[lang], effort)).toBe(want);
    }
  );
});

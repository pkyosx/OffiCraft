import { useEffect } from "react";
import { I18nProvider, useI18n } from "../../src/i18n";
import { TaskCard } from "../../src/components/TaskCard";
import { __injectMockReplyCard } from "../../src/api/mock";
import type { TaskStepView } from "../../src/api/adapter";
import { mkTask, mkStep, MIRA, NOOP, WORKERS } from "./taskFixtures";

const LONG_DESC = [
  "## 背景",
  "Owner 在試站看過第一輪後回饋三件事：請示頁標籤旁的排序文字太突兀、桌面篩選跟「顯示方式」開法不一致、展開任務卡後描述直接貼成一段文字，跟周圍的字混在一起。這張卡把三件事收斂成可以實作的範圍。",
  "",
  "## 範圍",
  "- **請示頁標題**：拿掉「開卡時間（新到舊）」文字，排序只在一個地方表達。",
  "- **篩選**：桌面改成錨定在漏斗下方的下拉面板；手機維持底部抽屜。",
  "- **任務卡**：任務描述與工作流程各自成一個可收合的區塊，和步驟卡、請示卡分得開。",
  "",
  "## 驗收條件（AC）",
  "1. 390px 寬度下沒有水平捲動（`scrollWidth === 390`）。",
  "2. 每一個事實在畫面上只出現一次（排序不重複顯示）。",
  "3. 篩選面板與「顯示方式」用同一組圓角、陰影、邊框 token。",
  "4. 描述預設只顯示前幾行，可展開全文；兩個區塊都能從標題列收合。",
  "",
  "## 不做",
  "- 不改篩選條件本身，也不動 API。",
  "- 描述維持唯讀。",
].join("\n");

const DESCRIPTIONS = {
  long: LONG_DESC,
  short: "只有一行的描述。",
  paragraph: "這張卡要把週報的彙整流程整理成可以重複執行的步驟。".repeat(24),
  joined: "第一行\n第二行\n第三行",
};

export type StoryDescription = keyof typeof DESCRIPTIONS;

const NOW = 1000 + 4 * 3600 + 59 * 60;

const STEPS = [
  mkStep({ name: "收集本週各任務進度", status: "done", dod: "每位成員的進度都有一句話摘要", startedTs: 1000, finishedTs: 1060, workedSecs: 60 }),
  mkStep({ name: "草擬週報", status: "in_progress", dod: "週報草稿放進共享文件", startedTs: 1060, workedSecs: NOW - 1060 }),
  mkStep({ name: "請 Owner 過目", status: "pending", dod: "Owner 看過且沒有修改意見" }),
  mkStep({ name: "發佈週報", status: "pending", dod: "週報發佈到共享文件區" }),
];

const GATE_STEPS = [
  mkStep({ name: "整理三個文案方案", status: "done", isGate: true, dod: "三個方案各附一張示意圖", startedTs: 1000, finishedTs: 1060, workedSecs: 60 }),
  mkStep({ name: "請 Owner 選定文案", status: "waiting_owner", isGate: true, dod: "Owner 選定其中一個方案", startedTs: 1000, workedSecs: NOW - 1000 }),
  mkStep({ name: "依選定方案出稿", status: "pending", dod: "交付 1920x600 與手機版兩種尺寸" }),
  mkStep({ name: "發佈週報", status: "pending", dod: "週報發佈到共享文件區" }),
];

const ALL_NOW = 400_000;

__injectMockReplyCard({
  id: "rc-sections-gate",
  from: "mira",
  kind: "decision",
  summary: "示意圖選哪一版？",
  body: "",
  options: [{ text: "A 版", aiPick: true }, { text: "B 版", aiPick: false }],
  selectMode: "single",
  status: "waiting",
  attachments: [],
  createdTs: ALL_NOW - 5 * 3600,
  answeredTs: null,
  chatMessageId: "msg-sections-gate",
  answer: null,
});

/** Every step status, a parallel stage, four approval steps (one inside the stage) and two done
 * steps with no recorded start (one inside it too); the ids address each step for the guards. */
function allSteps(language: "zh" | "en") {
  const zh = language === "zh";
  return [
    mkStep({ id: "s-done", name: zh ? "Recon：讀現況程式與前例" : "Recon: read the current code and prior cases", status: "done", startedTs: 1000, finishedTs: 1000 + 7 * 60, waitedBeforeStartSecs: 0, workedSecs: 7 * 60 }),
    mkStep({ id: "s-progress", name: zh ? "實作四項改動並在本機 dev 畫面確認每一項都可以操作" : "Implement the four changes and confirm each works in the local dev screen", status: "in_progress", startedTs: ALL_NOW - 2 * 3600, waitedBeforeStartSecs: 12 * 60, workedSecs: 2 * 3600 }),
    mkStep({ id: "s-par-1", name: zh ? "撰寫後端 API 測試" : "Write backend API tests", status: "in_progress", parallelGroup: "pg", startedTs: ALL_NOW - 40 * 60, waitedBeforeStartSecs: 14 * 60, workedSecs: 40 * 60 }),
    mkStep({ id: "s-par-2", name: zh ? "更新 i18n 字串與截圖" : "Update i18n strings and screenshots", status: "pending", isGate: true, parallelGroup: "pg" }),
    mkStep({ id: "s-par-3", name: zh ? "補上操作手冊" : "Update the user guide", status: "done", parallelGroup: "pg", finishedTs: ALL_NOW - 30 * 60 }),
    mkStep({ id: "s-gate-pending", name: zh ? "上試用站並請 Owner 確認畫面" : "Deploy to staging and ask the Owner to check the screen", status: "pending", isGate: true }),
    mkStep({ id: "s-gate-waiting", name: zh ? "示意圖：任務卡狀態圖示與「更多」" : "Mockup: task card status icons and “More”", status: "waiting_owner", isGate: true, replyCardId: "rc-sections-gate", replyCardStatus: "waiting", startedTs: ALL_NOW - 5 * 3600, waitedBeforeStartSecs: 999 * 86400, workedSecs: 5 * 3600 }),
    mkStep({ id: "s-gate-done", name: zh ? "CI 與交回合併" : "CI and hand back for merge", status: "done", isGate: true, finishedTs: 1000 + 86400 }),
    mkStep({ id: "s-external", name: zh ? "等 SILOG 下一次操作發票" : "Wait for SILOG's next invoice operation", status: "waiting_external", waitingReason: zh ? "等 SILOG 下一次操作發票" : "SILOG's next invoice action", startedTs: ALL_NOW - 3 * 86400, waitedBeforeStartSecs: 59, workedSecs: 3 * 86400 }),
    mkStep({ id: "s-superseded", name: zh ? "（舊計畫）示意圖第一版" : "(old plan) Mockup v1", status: "superseded", startedTs: 1000, finishedTs: 1000 + 40 * 60, waitedBeforeStartSecs: 25 * 60, workedSecs: 40 * 60 }),
  ];
}

// In the past: a running step adds the time since the card read the task.
const DAY_START = new Date(2026, 0, 20, 9).getTime() / 1000;
const DAY_NOW = DAY_START + 9 * 3600 + 51 * 60;

/** One working day with gaps, two steps that overlap, one done with no recorded start and one
 * still running. */
function daySteps(language: "zh" | "en") {
  const zh = language === "zh";
  const step = (zhName: string, enName: string, from: number, to: number | null, gapMins: number) =>
    mkStep({
      name: zh ? zhName : enName,
      dod: zh ? "結果寫進共享文件" : "The result is in the shared document",
      status: to === null ? "in_progress" : "done",
      startedTs: DAY_START + from * 60,
      finishedTs: to === null ? 0 : DAY_START + to * 60,
      waitedBeforeStartSecs: gapMins * 60,
      workedSecs: ((to ?? 591) - from) * 60,
    });
  return [
    step("收集過去一季的客服問題", "Collect last quarter's support questions", 12, 192, 12),
    step("整理成二十則常見問答", "Condense them into twenty questions and answers", 192, 217, 0),
    mkStep({
      name: zh ? "請客服確認問答內容" : "Have support check the answers",
      dod: zh ? "結果寫進共享文件" : "The result is in the shared document",
      status: "done",
      finishedTs: DAY_START + 232 * 60,
    }),
    step("撰寫退換貨說明", "Write the returns guide", 247, 367, 15),
    step("製作操作示意圖", "Draw the how-to pictures", 307, 487, 0),
    step("以新版版型排版", "Lay it out in the new template", 547, null, 60),
    mkStep({ name: zh ? "請 Owner 過目" : "Ask the Owner to review", status: "pending" }),
  ];
}

const HOURS_START = DAY_START;
const HOURS_NOW = HOURS_START + 100 * 3600;

/** A task open for 100 hours, so an hour is 1% of the timeline: one step for each place the
 * figures of a bar can take, and one bar for each status. */
function placementSteps() {
  const step = (id: string, gap: number, from: number, to: number, status: TaskStepView["status"] = "done") =>
    mkStep({
      id,
      name: id,
      status,
      startedTs: HOURS_START + from * 3600,
      finishedTs: status === "done" || status === "superseded" ? HOURS_START + to * 3600 : 0,
      waitedBeforeStartSecs: gap * 3600,
      workedSecs: (to - from) * 3600,
    });
  return [
    step("both-fit", 45, 45, 90),
    step("work-fits", 0, 20, 55),
    step("short-at-start", 1, 6, 7),
    step("short-at-end", 1, 99, 100, "waiting_owner"),
    step("work-short", 40, 50, 52),
    step("work-short-at-end", 40, 98, 100, "in_progress"),
    step("gap-short-no-room-beside", 14, 22, 92),
    step("work-short-no-room-beside", 98, 98, 100, "waiting_external"),
    step("running", 45, 45, 100, "in_progress"),
    step("on-owner", 45, 45, 100, "waiting_owner"),
    step("on-external", 45, 45, 100, "waiting_external"),
    step("replaced", 45, 45, 100, "superseded"),
    step("back-to-pending", 45, 45, 100, "pending"),
  ];
}

export type StorySteps = "weekly" | "gates" | "all" | "day" | "placements";

function LanguageSwitch({ language }: { language: "zh" | "en" }) {
  const { language: current, setLanguage } = useI18n();
  useEffect(() => {
    if (language !== current) setLanguage(language);
  }, [language, current, setLanguage]);
  return null;
}

export function TaskCardSectionsStory({
  description,
  steps = "weekly",
  language = "zh",
  readyForDone = false,
  hoursLater = 0,
}: {
  description: StoryDescription;
  steps?: StorySteps;
  language?: "zh" | "en";
  readyForDone?: boolean;
  /** Moves the clock on in the "placements" story. */
  hoursLater?: number;
}) {
  const stepList = { all: allSteps(language), day: daySteps(language), placements: placementSteps(), gates: GATE_STEPS, weekly: STEPS }[steps];
  const task = mkTask({
    id: "t-0048a0000002",
    taskNo: "t-0048a0000002",
    title: "第 48 週週報彙整與發佈",
    description: DESCRIPTIONS[description],
    ...(steps === "day" ? { createdTs: DAY_START } : steps === "placements" ? { createdTs: HOURS_START } : {}),
    ...(readyForDone
      ? {
          status: "ready_for_done",
          progressDone: 4,
          progressTotal: 4,
          steps: stepList.map((s) => ({ ...s, status: "done", startedTs: 1000, finishedTs: 1060, workedSecs: 60 })),
        }
      : {
          progressDone: steps === "day" ? 5 : 1,
          progressTotal: steps === "day" ? 7 : 4,
          steps: stepList,
        }),
  });
  return (
    <I18nProvider>
      <LanguageSwitch language={language} />
      <div className="app">
        <main className="app__main">
          <div className="tasks">
            <section className="tasks__section">
              <div className="tasks__list">
                <TaskCard
                  task={task}
                  members={[MIRA]}
                  workers={WORKERS}
                  nowTs={{ all: ALL_NOW, day: DAY_NOW, placements: HOURS_NOW + hoursLater * 3600, gates: NOW, weekly: NOW }[steps]}
                  onTerminate={NOOP as never}
                  onMarkDuplicate={NOOP as never}
                  onSetPriority={NOOP as never}
                  onSendMessage={NOOP as never}
                  onReassign={NOOP as never}
                  onHydrate={(async () => task) as never}
                />
              </div>
            </section>
          </div>
        </main>
      </div>
    </I18nProvider>
  );
}

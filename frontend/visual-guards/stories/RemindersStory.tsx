import { useEffect } from "react";
import { I18nProvider, useI18n } from "../../src/i18n";
import { RemindersProvider, type UseReminders } from "../../src/hooks/useReminders";
import { RemindersPanel } from "../../src/components/RemindersPanel";
import { TaskCard } from "../../src/components/TaskCard";
import type { ReminderView } from "../../src/types";
import { mkTask, MIRA, NOOP, WORKERS } from "./taskFixtures";

const written = async () => {};
const HOUR_S = 3600;
const BODIES = [
  "看倉庫有沒有回覆缺貨清單，有就轉給 Leo",
  "https://example.com/" + "a".repeat(120),
  "展場進度，回來時請依序確認：\n1. 水電申請有沒有核准，沒有就打給主辦單位\n2. 攤位配置圖是不是最新版，跟廠商手上的對一次，不一樣就請廠商改用新的\n3. 進出場時間表寄給所有廠商\n\n都好了就把結果整理成一則訊息給 Eva",
];

function sourceFor(...targets: Pick<ReminderView, "memberId" | "taskId">[]): UseReminders {
  const now = Date.now() / 1000;
  return {
    reminders: [9.98, 20, 24 * 400, 24 * 500].map((hours, i) => ({
      ...targets[i % targets.length]!,
      taskTitle: "提醒：成員與任務設一個時間，到了由系統通知，換負責人也通知新的那位",
      recipientId: "mira",
      id: `rm-${i}`,
      body: BODIES[i] ?? BODIES[0]!,
      remindTs: now + hours * HOUR_S,
      createdBy: "owner",
      createdTs: now,
    })),
    create: written,
    update: written,
    remove: written,
  };
}

function LanguageSwitch({ language }: { language: "zh" | "en" }) {
  const { language: current, setLanguage } = useI18n();
  useEffect(() => {
    if (language !== current) setLanguage(language);
  }, [language, current, setLanguage]);
  return null;
}

export function RemindersPanelStory({ language }: { language: "zh" | "en" }) {
  return (
    <I18nProvider>
      <LanguageSwitch language={language} />
      {/* The page leaves 22px on both sides of the chat. */}
      <div data-testid="host" style={{ position: "relative", height: 600, margin: "0 22px" }}>
        <RemindersPanel
          memberId="mira"
          showTask
          source={sourceFor({ memberId: "mira", taskId: null }, { memberId: null, taskId: "T-1070" })}
          onClose={() => {}}
        />
      </div>
    </I18nProvider>
  );
}

const TASK = mkTask({ id: "t-rem", taskNo: "T-rem", title: "登入頁改版", status: "in_progress" });

export function TaskRemindersStory({ language }: { language: "zh" | "en" }) {
  return (
    <I18nProvider>
      <LanguageSwitch language={language} />
      <RemindersProvider value={sourceFor({ memberId: null, taskId: "t-rem" })}>
        <div className="app">
          <main className="app__main">
            <div className="tasks" data-testid="host">
              <TaskCard
                task={TASK}
                members={[MIRA]}
                workers={WORKERS}
                nowTs={Date.now() / 1000}
                onTerminate={NOOP as never}
                onMarkDuplicate={NOOP as never}
                onSetPriority={NOOP as never}
                onSetDue={NOOP as never}
                onSendMessage={NOOP as never}
                onReassign={NOOP as never}
                onHydrate={(async () => TASK) as never}
              />
            </div>
          </main>
        </div>
      </RemindersProvider>
    </I18nProvider>
  );
}

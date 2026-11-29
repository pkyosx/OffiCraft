// The 請示 page itself, in the app's content column (`.app > .app__main` with
// chrome.css — the real width cap and gutters), over mock cards that carry the
// longest things a card head and its task row hold: an outsource asker, a high
// priority overdue task with a long title, a timed due date, waited stamps from
// the shortest (5m) to the longest (12d 23h) shape, and a snoozed card whose
// stamp is a full return date. `questions` adds the newest waiting card, whose
// question has a body with a mention and a link and runs taller than a phone's
// room above the selection bar, a waiting secret card, and an answered card. `longAskers` adds waiting cards from askers whose name or
// (an outsource worker's) current task — number, type and title — is longer
// than a phone's head line, and one whose task row (number, priority, no due
// date) has a title longer than the row.
// `waits` adds plain waiting cards that have waited those many seconds.
// `lastYearDue` moves rc-desk-2's due date to 11/27 07:58 of last year, the
// longest date the task box writes (year, date and time).
import { I18nProvider } from "../../src/i18n";
import { RepliesPage } from "../../src/components/RepliesPage";
import { ReplyCardsProvider } from "../../src/hooks/useReplyCards";
import {
  __injectMockReplyCard,
  __injectMockMember,
  __injectMockOutsourceWorker,
  __injectMockTask,
  __injectMockTaskType,
} from "../../src/api/mock";
import { api } from "../../src/api";
import { QUESTION_BODY, QUESTION_SUMMARY } from "./replyDeskQuestion";
import type { ReplyCard, TaskView } from "../../src/api/adapter";
import "../../src/components/chrome.css";

const NOW = Date.now() / 1000;

function card(over: Partial<ReplyCard>): ReplyCard {
  return {
    id: "rc-1",
    from: "mira",
    kind: "decision",
    summary: "要現在把這批更新同步到 Jira 嗎？",
    body: "",
    options: [{ text: "好", aiPick: true }],
    selectMode: "single",
    status: "waiting",
    attachments: [],
    createdTs: NOW - 25 * 60,
    answeredTs: null,
    chatMessageId: "msg-1",
    answer: null,
    ...over,
  };
}

let seeded = false;
function seed(questions: boolean, longAskers: boolean, waits: readonly number[], lastYearDue: boolean) {
  if (seeded) return;
  seeded = true;
  for (const [i, ago] of waits.entries()) {
    __injectMockReplyCard(card({ id: `rc-desk-wait-${i}`, createdTs: NOW - ago, task: null }));
  }
  if (longAskers) {
    __injectMockMember({ id: "gf-eva", kind: "staff", name: "GF Eva Rhapsody Inbox" });
    __injectMockReplyCard(
      card({ id: "rc-desk-long-name", from: "gf-eva", createdTs: NOW - 40 * 60, task: null })
    );
    __injectMockReplyCard(
      card({
        id: "rc-desk-long-task-row",
        createdTs: NOW - 45 * 60,
        task: {
          id: "T-2",
          typeKey: "",
          title: "整理晴光烘焙坊冬季新品的合作廠商比較表與付款條件",
          priority: "medium",
        },
      })
    );
    __injectMockTaskType({
      typeKey: "long-type",
      displayName: "多語系入門影片的旁白錄製、字幕校對、封面設計、章節切分、配樂授權確認、各平台上架前的最終品質檢查與上線後數據回報流程",
      purpose: "",
    });
    __injectMockTask({
      id: "t-long",
      taskNo: "T-9021034",
      typeKey: "long-type",
      title: "OffiCraft 入門介紹影片（繁中，4 章＋完整版）的旁白、字幕與封面，另含英文與日文版本的字幕翻譯、章節縮圖、配樂授權確認、各平台上架描述撰寫，以及上線後第一週的觀看數據整理與回報，並把觀眾留言中的常見問題整理成下一版的修改清單、附上每一章的平均觀看秒數與跳出點分析",
      status: "in_progress",
      steps: [],
      deps: [],
    } as unknown as TaskView);
    __injectMockOutsourceWorker({
      id: "ow-long-task",
      codename: "O-162",
      model: "opus",
      effort: "medium",
      status: "active",
      taskId: "t-long",
      taskTitle: "OffiCraft 入門介紹影片（繁中，4 章＋完整版）的旁白、字幕與封面，另含英文與日文版本的字幕翻譯、章節縮圖、配樂授權確認、各平台上架描述撰寫，以及上線後第一週的觀看數據整理與回報，並把觀眾留言中的常見問題整理成下一版的修改清單、附上每一章的平均觀看秒數與跳出點分析",
    });
    __injectMockReplyCard(
      card({ id: "rc-desk-long-task", from: "ow-long-task", createdTs: NOW - 55 * 60, task: null })
    );
  }
  if (questions) {
    __injectMockReplyCard(
      card({
        id: "rc-desk-q",
        createdTs: NOW - 60,
        summary: QUESTION_SUMMARY,
        body: QUESTION_BODY,
        task: { id: "T-77", typeKey: "", title: "部署", priority: "high" },
      })
    );
    __injectMockReplyCard(
      card({
        id: "rc-desk-secret",
        kind: "secret",
        createdTs: NOW - 30 * 86_400,
        summary: "部署金鑰",
        body: "放到 deploy 主機",
        options: [],
        task: null,
        secret: { state: "waiting", providedTs: null, retrievedTs: null, expiresTs: null },
      })
    );
    __injectMockReplyCard(
      card({
        id: "rc-desk-done",
        createdTs: NOW - 3600,
        summary: "週報要附上監控截圖嗎？",
        body: "附上的話我會放在第二節。",
        status: "answered",
        answeredTs: NOW - 600,
        answer: { optionIdxs: [0], text: "", attachments: [] },
        task: null,
      })
    );
  }
  __injectMockMember({ id: "ow-desk", kind: "outsource", name: "O-161" });
  __injectMockReplyCard(
    card({
      id: "rc-desk-1",
      from: "ow-desk",
      createdTs: NOW - 5 * 60 - 30,
      summary: "這個版本的設定頁要不要先上線，還是等下一輪一起？",
      task: {
        id: "T-58412",
        typeKey: "",
        title: "請示頁改版：任務列、稍後再看、優先序與期限篩選，以及手機版的排版修正、卡頭等待時間膠囊與長名字的截斷規則",
        priority: "high",
        dueTs: NOW - 2 * 86_400,
      },
    })
  );
  __injectMockReplyCard(
    card({
      id: "rc-desk-2",
      createdTs: NOW - (2 * 3600 + 57 * 60 + 30),
      task: {
        id: "T-9",
        typeKey: "",
        title: "短標題",
        priority: "frozen",
        dueTs: lastYearDue
          ? new Date(new Date().getFullYear() - 1, 10, 27, 7, 58).getTime() / 1000
          : NOW + 3 * 3600 + 17 * 60,
      },
    })
  );
  __injectMockReplyCard(
    card({ id: "rc-desk-3", createdTs: NOW - (12 * 86_400 + 23 * 3600 + 30 * 60), task: null })
  );
  __injectMockReplyCard(
    card({
      id: "rc-desk-snoozed",
      createdTs: NOW - 86_400,
      snoozedUntilTs: NOW + 40 * 86_400,
      task: null,
    })
  );
}

const failRead = () => Promise.reject(new Error("read failed"));
const hangRead = () => new Promise<never>(() => {});

export function ReplyDeskStory({
  questions = false,
  cardReadFails = false,
  cardReadHangs = false,
  longAskers = false,
  waits = [],
  lastYearDue = false,
}: {
  questions?: boolean;
  longAskers?: boolean;
  waits?: readonly number[];
  lastYearDue?: boolean;
  /** Every one-card read fails: opening a card and 複製 alike. */
  cardReadFails?: boolean;
  /** Every one-card read stays in flight. */
  cardReadHangs?: boolean;
}) {
  seed(questions, longAskers, waits, lastYearDue);
  if (cardReadFails) api.getReplyCard = failRead;
  if (cardReadHangs) api.getReplyCard = hangRead;
  // Another window's 稍後再看, for a guard that needs a card to change panes
  // under the page.
  (window as unknown as { __ocSnooze?: (id: string, untilTs: number) => void }).__ocSnooze = (
    id,
    untilTs,
  ) => void api.snoozeReplyCard(id, untilTs);
  return (
    <I18nProvider>
      <div className="app" style={{ width: "100vw", maxWidth: "100vw" }}>
        <main className="app__main">
          <ReplyCardsProvider>
            <RepliesPage />
          </ReplyCardsProvider>
        </main>
      </div>
    </I18nProvider>
  );
}

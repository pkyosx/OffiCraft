// CT story: the office rail's 外包 worker LIST rows in their REAL layout.
//
// The rows live in the SAME fixed-width rail as the roster (.office__members, a
// 264px grid track; the full page width on a phone). jsdom resolves no grid, so
// a name that runs under the unread badge, or a row that spills past the rail,
// is invisible to the unit suite — this story reproduces the real rail skeleton
// (the classes OfficePage emits) and fills it with the REAL <OutsourcePanel>.
// What a tap opened is recorded on body[data-opened].
import { I18nProvider } from "../../src/i18n";
import { OutsourcePanel } from "../../src/components/OutsourcePanel";
import type { OutsourceWorkerView } from "../../src/api/adapter";

function mkWorker(id: string, codename: string, taskNo: string): OutsourceWorkerView {
  return {
    id,
    codename,
    model: "Opus 4.6",
    effort: "high",
    status: "active",
    taskId: taskNo,
    taskTitle: "聊天寄件者標籤顯示外包代號",
    taskStatus: "in_progress",
    taskNo,
    taskTypeName: "OffiCraft · 量測文字改動對成員行為的影響",
    presence: "online",
    unreadCount: 128,
    runtimeLoginWarnings: [
      { machineId: "mac-1", machineName: "Mac Studio", runtime: "codex", pending: false },
    ],
  };
}

const workers: OutsourceWorkerView[] = [
  mkWorker("ow-first", "T-1002", "T-1002"),
  mkWorker("ow-second", "T-1002-2", "T-1002"),
  mkWorker("ow-old", "O-691", "T-1002"),
  mkWorker("ow-legacy", "t-bcd87ef68a3e", "t-bcd87ef68a3e"),
  { ...mkWorker("ow-legacy-read", "t-bcd87ef68a3e", "t-bcd87ef68a3e"), unreadCount: 0 },
];

const opened = (what: string) => (id: string) =>
  document.body.setAttribute("data-opened", `${what} ${id}`);

export function OutsourceRowLabelStory({ mobile = false }: { mobile?: boolean }) {
  return (
    <I18nProvider>
      <div className="app">
        <main className="app__main">
          <div className={mobile ? "office office--mobile" : "office"} style={{ height: 640 }}>
            <aside className="office__members">
              <OutsourcePanel
                workers={workers}
                error={false}
                maxParallel={10}
                selectedId=""
                onOpenChat={opened("chat")}
                onOpenDetail={opened("detail")}
                onOpenTask={opened("task")}
              />
            </aside>
            {!mobile && <section className="office__chat" />}
          </div>
        </main>
      </div>
    </I18nProvider>
  );
}

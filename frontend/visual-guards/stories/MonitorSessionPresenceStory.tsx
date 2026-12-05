// CT story: Monitor §3 AI 會話 member cells (the real SessionRow and
// OutsourceSessionRow inside the real ancestor chain) next to the Office
// roster rows (real MemberCard and OutsourcePanel) for the same members, so the
// spec can compare the presence dot on both pages.
import { I18nProvider } from "../../src/i18n";
import { MemberCard } from "../../src/components/MemberCard";
import { OutsourcePanel } from "../../src/components/OutsourcePanel";
import {
  OutsourceSessionRow,
  SessionRow,
  SessionsTableHead,
} from "../../src/components/MonitorPage";
import type { SessionCells } from "../../src/components/MonitorPage";
import type { OutsourceWorkerView } from "../../src/api/adapter";
import type { Member, MemberLifecycle, MonSessionView } from "../../src/types";
import "../../src/components/chrome.css";
import "../../src/components/monitor.css";
import "../../src/components/member-detail.css";

function mkMember(id: string, name: string, lifecycle: MemberLifecycle): Member {
  return {
    id,
    name,
    role: "assistant",
    roleName: "",
    status: lifecycle === "online" ? "online" : "offline",
    lifecycle,
    model: "opus",
    effort: "medium",
    kind: "staff",
    desiredMachineId: "",
    machine: null,
    account: null,
    contextPct: null,
    estimatedCost: null,
    bankedCost: null,
    terminalAttachCommand: "",
    refocusSince: null,
    lastOp: "",
    lastOpOk: null,
    lastOpLog: "",
    lastOpAt: null,
    unreadCount: 0,
    activity: null,
  };
}

function mkWorker(id: string, codename: string, presence: MemberLifecycle): OutsourceWorkerView {
  return {
    id,
    codename,
    model: "opus",
    effort: "high",
    taskId: "t-1",
    taskNo: "T-492",
    taskTypeName: "OffiCraft 開發",
    taskTitle: "修正監控頁的在線圓點位置",
    presence,
    unreadCount: 0,
    activity: null,
  };
}

function mkSession(id: string, name: string): MonSessionView {
  return {
    id,
    name,
    role: "assistant",
    model: "opus-4.8",
    effort: "high",
    machine: "mbp5",
    account: "eva@example.test",
    runtime: "claude",
    status: "online",
    contextPct: 42,
    compactionCount: null,
    autoCompactWindow: null,
    cost: 3.5,
    bankedCost: null,
  };
}

const cells = (member: string): SessionCells => ({
  member,
  machine: "mbp5",
  account: "eva@example.test",
  model: "opus-4.8",
  context: 42,
  estCost: 3.5,
});

const MEMBERS = [mkMember("seth", "Seth", "online"), mkMember("mira", "Mira", "offline")];
const WORKERS = [mkWorker("ow-581", "O-581", "online"), mkWorker("ow-582", "O-582", "waking")];
const noop = () => {};

export function MonitorSessionPresenceStory() {
  return (
    <I18nProvider>
      <div className="app">
        <main className="app__main">
          <div className="mon-table-wrap" data-surface="sessions">
            <table className="mon-table mon-table--sessions">
              <SessionsTableHead sort={null} onSort={noop} />
              <tbody>
                {MEMBERS.map((m) => (
                  <SessionRow
                    key={m.id}
                    session={mkSession(m.id, m.name)}
                    roster={m}
                    cells={cells(m.name)}
                    dash="—"
                    onOpen={noop}
                  />
                ))}
                <SessionRow
                  session={mkSession("ghost", "Ghost")}
                  roster={undefined}
                  cells={cells("Ghost")}
                  dash="—"
                  onOpen={noop}
                />
                {WORKERS.map((w) => (
                  <OutsourceSessionRow
                    key={w.id}
                    worker={w}
                    session={mkSession(w.id, w.codename)}
                    cells={cells(w.codename)}
                    dash="—"
                    onOpen={noop}
                  />
                ))}
              </tbody>
            </table>
          </div>
          <aside data-surface="office-roster">
            {MEMBERS.map((m) => (
              <div key={m.id} data-office-member={m.id}>
                <MemberCard member={m} selected={false} onOpenDetail={noop} onChat={noop} />
              </div>
            ))}
            <OutsourcePanel
              workers={WORKERS}
              error={false}
              maxParallel={3}
              selectedId=""
              onOpenChat={noop}
              onOpenDetail={noop}
              onOpenTask={noop}
            />
          </aside>
        </main>
      </div>
    </I18nProvider>
  );
}
